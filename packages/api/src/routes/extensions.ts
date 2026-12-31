/**
 * @file 拡張機能の API（管理者向け）。一覧、ファイルからの取り込み、同意して導入、スイッチ、名前を変える（`PUT /{ID}/name`。第54.8.2節）、接続の確認、削除。
 *
 * M4（仕様書 第50.19.10節）: 公式のひな形の一覧と写す（`GET /templates`・`POST /templates/{ID}/copy`）、
 * GitHub の公開のスキルのフォルダからの取り込み（`POST /import-url`）と当て直し、
 * コミュニティに公開する形を作る（`POST /{ID}/share-template`）・見る（`GET /share-drafts/{ID}`）・承認して出す（`POST /share-drafts/{ID}/submit`）・取りやめる（`DELETE /share-drafts/{ID}`）。
 *
 * 導入の前に必要な権限を構成要素ごとに平易な言葉で示し、管理者の同意を得て、同意した権限を記録する（不変則 I-8）。
 * スイッチの切り替えに同意のやり直しは要らない。ただし権限が増えた版では再同意を求める。
 * ファイルから取り込んだ拡張機能（自社専用）は、取り込んだ会社にだけ見える。
 *
 * @see 仕様書 第12.10節 持ち運べる拡張機能
 * @see 仕様書 第12.11節 コネクタ（L2）の実装
 */

import { randomUUID } from 'node:crypto';
import { bodyLimit } from 'hono/body-limit';
import { Hono, type Context } from 'hono';
import { SOLE_ACCOUNTING_EXTENSION_ID, maskClientId,
  CARDS_EXTENSION_ID, HR_EXTENSION_ID, INVENTORY_EXTENSION_ID, INVENTORY_FEATURES, SIGNAGE_EXTENSION_ID, SIGNAGE_JINGLES, WEB_COLUMNS_EXTENSION_ID, INQUIRIES_EXTENSION_ID, COMPETITORS_EXTENSION_ID, ANNOUNCEMENTS_EXTENSION_ID, WEB_REVIEW_EXTENSION_ID, CONTRACTS_EXTENSION_ID, SALES_DOCS_EXTENSION_ID, CRM_EXTENSION_ID, DECISIONS_EXTENSION_ID, MEDIA_STUDIO_EXTENSION_ID, MEDIA_LIMITS, SUBSIDIES_EXTENSION_ID, SITE_UPDATES_EXTENSION_ID, MEMBERS_EXTENSION_ID, WEB_REVIEW_SCOPES, COLUMN_INDUSTRIES, type WebColumnSettings, type HrSettings, type InventorySettings, type RiskLevel, type SignageSettings,
} from '@m2office/shared';
import { type BookingSourceRecord, type ReimportLoss,
  builtinSection, decodeFiles, isBuiltExtension, isDemoTenantId, unpackExtension, EXTENSION_FILE_MAX_BYTES, type AdaptSignals, type ExtensionFiles,
  detectKind, MAX_FILE_BYTES, LAW_BOOK, itemRule, createPkce, buildGoogleAuthUrl, revokeGoogleToken, MAILBOX_SCOPES, type ExtensionEntry, type ExtensionPackage, type TenantExtensions,
  fetchGithubFolder, parseGithubFolderUrl, tableTools,
  backupConfigFromEnv, deploymentFromEnv,
} from '@m2office/core';
import { siteOptions, type AppDeps } from '../context.js';
import { tenantOrigin } from '../tenant-origin.js';
import { requireRole, type AppEnv } from '../middleware/tenant.js';
import { parseScope, saveScope } from './access.js';
import { installExtensionPackage, setBuiltinEnabled } from '../extension-switch.js';
import { googleClient, returnTo } from './connections.js';

/** 危険度を利用者向けの言葉にする。 */
const RISK_WORDS: Record<RiskLevel, string> = {
  read: '読むだけ（書き込みも送信もしない）',
  draft: '下書きや資料を作る（送信はしない）',
  'write-internal': '社内に書き込む（ToDo の登録など）',
  'external-send': '社外や他の人へ送る（必ず承認のあと）',
  financial: 'お金に関わる処理をする（必ず承認のあと）',
};

/** 認証の方式を利用者向けの言葉にする。 */
const AUTH_WORDS: Record<string, string> = {
  none: '認証なし（公開されている情報だけを扱います）',
  oauth: '利用者ごとの認可',
  api_key: '管理者が登録する鍵',
};

export function extensionsRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  app.use('*', requireRole('admin'));

  /** 拡張機能の中身と、必要な権限を構成要素ごとに説明する（第12.10.5節）。 */
  /**
   * @param operatorName 運営主体の法人名（第23.8.14節）。入れてあれば、内蔵の拡張（提供が製品名「M2Office」のもの）の提供の表記にする
   */
  function describe(pkg: ExtensionPackage, view: TenantExtensions | null, operatorName: string | null = null) {
    const { tools, max_risk_level } = pkg.manifest.permissions;
    const connectorTools = pkg.connectors.flatMap((c) => c.tools.map((t) => ({ connector: c, tool: t })));
    // クルー自身の表の道具は、入れて動いているあいだしか道具の一覧に載らない。同意の前（入れる前）や、
    // 会社の設定が空で止まっているあいだも正しく示せるよう、表の宣言から作って引く（不変則 I-8）
    const ownTableTools = pkg.tables?.length ? tableTools(pkg.manifest.id, pkg.manifest.name, pkg.tables, pkg.rules, pkg.data, pkg.screens) : [];
    return {
      id: pkg.manifest.id,
      name: pkg.manifest.name,
      version: pkg.manifest.version,
      description: pkg.manifest.description ?? '',
      publisher: operatorName && pkg.manifest.publisher.name === 'M2Office' ? { ...pkg.manifest.publisher, name: operatorName } : pkg.manifest.publisher,
      icon: pkg.icon,
      // 線のアイコンの名前（第54.8.3節）。icon.png が無いときに出す。写しは元のひな形のものを借りる
      iconName: deps.hub.iconNameOf(pkg),
      readme: pkg.readme,
      counts: { agents: pkg.agents.length, connectors: pkg.connectors.length, tools: connectorTools.length },
      agents: pkg.agents.map((a) => ({ id: a.id, name: a.name, summary: a.help?.summary ?? a.description })),
      // メールの窓口（第54.5.2節・第54.5.3節）。社外の人を受ける窓口は、受け取りの連絡を自動で返すので同意の画面に出す
      // 会社の決まり（第63.19.6節）。題名と、何のための決まりか
      companyRules: (pkg.companyRules ?? []).map((r) => ({ title: r.title, reason: r.reason })),
      mailWindows: (pkg.triggers ?? []).filter((t) => t.kind === 'mail').map((t) => ({ name: t.name, address: t.address, external: t.external === true })),
      connectors: pkg.connectors.map((c) => ({
        id: c.id, name: c.name, description: c.description ?? '', url: c.url,
        auth: c.auth.type, authText: AUTH_WORDS[c.auth.type] ?? c.auth.type,
        tools: c.tools.map((t) => ({
          name: `${c.id}.${t.name}`, description: t.description, risk: t.risk, riskText: RISK_WORDS[t.risk],
          // 管理者が個別に止めたか（第6.6.3.1節）。止めていなければ有効である
          enabled: !view?.disabledTools.has(`${c.id}.${t.name}`),
        })),
      })),
      permissions: {
        maxRisk: max_risk_level,
        maxRiskText: RISK_WORDS[max_risk_level],
        tools: tools.map((t) => {
          const tool = view?.registry.get(t) ?? deps.registry.get(t) ?? ownTableTools.find((x) => x.name === t);
          const fromConnector = connectorTools.find(({ connector, tool: ct }) => `${connector.id}.${ct.name}` === t);
          return {
            name: t,
            does: tool?.helpText ?? (fromConnector ? `${fromConnector.tool.description}（外部のサービス「${fromConnector.connector.name}」を使います）` : '（不明なツール）'),
            risk: tool?.risk ?? fromConnector?.tool.risk ?? null,
          };
        }),
      },
    };
  }

  /**
   * 会社から見た状態（区分・導入・有効・再同意）。
   *
   * @param view 渡せば、公式のスキルの写しの元と、元の版が上がったか（`copiedFrom`。第50.19.5節）も返す
   * @param tidied 使っていないので左のメニューから外した拡張機能（`tidied`。第50.19.6節）
   */
  function stateOf(e: ExtensionEntry, view?: TenantExtensions, tidied?: Map<string, string>) {
    const from = e.pkg.manifest.copied_from;
    const upstream = from && view ? view.entries.find((x) => x.origin === 'official' && x.pkg.manifest.id === from.id) : undefined;
    // ひな形の写し（第50.19.10節）。ひな形の版が上がっても写したものは変えず、新しい版があることだけを出す
    const template = from ? deps.hub.templatePackages().find((t) => t.manifest.id === from.id) : undefined;
    return {
      ...(from ? {
        copiedFrom: {
          id: from.id, name: template?.manifest.name ?? upstream?.originalName ?? upstream?.pkg.manifest.name ?? from.id, version: from.version,
          latest: template?.manifest.version ?? upstream?.pkg.manifest.version ?? null, kind: template ? 'template' as const : 'official' as const,
        },
      } : {}),
      origin: e.origin,
      // 会社で選んだアイコン（第54.8.3節）。クルーのファイルの画像（icon.png）より先に出す
      ...(e.companyIcon ? { icon: null, iconName: e.companyIcon } : {}),
      // AI が書いた使い方（第6.10.5.2節）。出さないことにしたものも、戻せるように返す
      ...(e.guideFresh && e.installed?.guide?.text ? { aiGuide: { text: e.installed.guide.text, hidden: e.installed.guide.hidden === true } } : {}),
      // 会社の呼び名があるときの元の名前（第54.8.2節）。呼び名は name に入っている
      originalName: e.originalName ?? null,
      // 名前を変えられる（入れたクルー。内蔵の拡張は除く）・画面で直せる（自社のクルー。コミュニティは除く）
      renamable: e.installed !== null && e.origin !== 'builtin',
      editable: e.origin === 'private' && !e.community,
      // クルーの出どころの印（仕様書 第12.1.2節）。運営が組み込んだ拡張機能は印を出さない
      originText: e.origin === 'official' ? '公式' : e.origin === 'builtin' ? '' : e.community ? 'コミュニティ' : '自社',
      // コミュニティの配布元から入れたもの（第54.7.2節）。目録の新しい版は「配布元から追加」の一覧で見る
      ...(e.community ? { community: { id: e.community.id, version: e.community.version, author: e.community.author, license: e.community.license, commit: e.community.commit } } : {}),
      installed: e.installed ? { version: e.installed.version, installedAt: e.installed.installedAt } : null,
      enabled: e.installed?.enabled ?? false,
      needsReconsent: e.needsReconsent,
      // 要るもの（内蔵の業務と会社の接続）のうち、この会社に無いもの（第54.4.6節）
      unmet: e.unmet,
      // 会社ごとの設定の項目を持つか（第54.7.1節）。中身は /:id/company-settings で返す
      hasSettings: (e.pkg.settings?.length ?? 0) > 0,
      active: e.active,
      tidied: tidied?.has(e.pkg.manifest.id) ?? false,
    };
  }

  const find = (view: TenantExtensions, id: string) => view.entries.find((e) => e.pkg.manifest.id === id);

  /** 要るものが足りないときの言葉（第54.4.6節）。 */
  const unmetMessage = (unmet: string[]) => unmet.every((u) => u.startsWith('会社の設定（'))
    // 会社ごとの設定が空（第54.7.1節）
    ? `このクルーは、会社ごとの設定が入るまで動きません: ${unmet.join('・')}。クルーの詳細の「会社ごとの設定」か、秘書から入れてください`
    : `この会社には、このクルーに要るものがありません: ${unmet.join('・')}。管理者ページの「拡張機能」で入れるか、「接続」でつないでから入れてください`;

  app.get('/', async (c) => {
    const { tenant } = c.get('ctx');
    const [view, settings, optOuts, columnAiUsage, tidied, privates] = await Promise.all([
      deps.tenantView(tenant.id), deps.repo.getTenantSettings(tenant.id), deps.cards.bulk.store.countOptOuts(tenant.id),
      deps.columns.service.aiUsage(tenant.id), deps.extensionUsage.tidied(tenant.id), deps.repo.listPrivateExtensions(tenant.id),
    ]);
    const operatorName = (await deps.opsSide.operatorProfile().catch(() => null))?.nameJa ?? null;
    // AI が作ったもの（ひな形として出せるもの。第50.19.10節）
    const built = new Set(privates.filter((p) => isBuiltExtension(decodeFiles(p.files))).map((p) => p.extensionId));
    return c.json({
      // ひな形として出せる配備の形か（クラウド版だけ。第50.19.10節）
      canShareTemplates: deps.ai.deployment() !== 'onsite',
      items: view.entries.map((e) => ({
        ...describe(e.pkg, view, operatorName), ...stateOf(e, view, tidied),
        ...(built.has(e.pkg.manifest.id) && e.origin === 'private' ? { built: true } : {}),
        // 利用できる人（第16.7節）。設定が無ければ全員
        scope: settings.access.scopes[e.pkg.manifest.id] ?? 'all',
        // 内蔵の拡張の会社の設定（名刺管理: 取り込んだ名刺の既定の範囲。第27.7節）
        // メールの署名からの更新の入り切り（第27.6.1節）
        // 配信を停止したアドレスの数（まとめてのメール。第27.9.1節）。アドレスそのものは返さない
        ...(e.pkg.manifest.id === CARDS_EXTENSION_ID ? {
          cards: { defaultScope: settings.cards.defaultScope, mailSignature: settings.cards.mailSignature, bulkMailAdminApproval: settings.cards.bulkMailAdminApproval, optOuts },
        } : {}),
        // 在庫管理: 機能の入り切りと既定の目安（第29.4.1節）
        // Client ID は末尾だけを出す（第29.11.3節）
        ...(e.pkg.manifest.id === INVENTORY_EXTENSION_ID ? { inventory: { ...settings.inventory, yahooClientId: maskClientId(settings.inventory.yahooClientId) } } : {}),
        // 人事・給与: 事業所・保険・締めと支払・手続きを行う人（第30.8.1節）
        ...(e.pkg.manifest.id === HR_EXTENSION_ID ? { hr: settings.hr } : {}),
        // サイネージ: 画像の秒数・背景色（第31.4節）
        ...(e.pkg.manifest.id === SIGNAGE_EXTENSION_ID ? { signage: settings.signage } : {}),
        // Web のコラム: 分野・読み手・業種・監修者・AI の表示・WordPress の入れ先（第32.18.1節）。パスワードは返さない
        ...(e.pkg.manifest.id === WEB_COLUMNS_EXTENSION_ID ? { webColumns: settings.webColumns, columnAiUsage } : {}),
        // 問い合わせの記録: 窓口のアカウント（第33.18節）。アドレスだけを返す
        ...(e.pkg.manifest.id === INQUIRIES_EXTENSION_ID ? { inquiries: settings.inquiries } : {}),
        // 競合の分析: 地図の鍵を預けたか（第36.18節）。鍵そのものは返さない
        ...(e.pkg.manifest.id === COMPETITORS_EXTENSION_ID ? { competitors: settings.competitors } : {}),
        // お知らせの作成: Web を公開まで行うか・カテゴリー・流す画面（第35.4節）
        ...(e.pkg.manifest.id === ANNOUNCEMENTS_EXTENSION_ID ? { announcements: settings.announcements } : {}),
        // サイトの更新: 管理者の承認も加えるか（第45.6節）
        ...(e.pkg.manifest.id === SITE_UPDATES_EXTENSION_ID ? { siteUpdates: settings.siteUpdates } : {}),
        // Webの分析: 担当の許可・選んだプロパティとサイト（第34.18節。トークンは返さない）
        ...(e.pkg.manifest.id === WEB_REVIEW_EXTENSION_ID ? { webReview: settings.webReview } : {}),
        // 契約の管理: 契約書の置き場（第38.7節）
        ...(e.pkg.manifest.id === CONTRACTS_EXTENSION_ID ? { contracts: settings.contracts } : {}),
        // 販売の書類と受注: メールに届いた注文書を受注に入れるか（第42.13.1節）
        ...(e.pkg.manifest.id === SALES_DOCS_EXTENSION_ID ? { salesDocs: settings.salesDocs } : {}),
        // 顧客管理: 営業の責任者（第60.18.8節）と、満足度を聞くか（第60.19.5節）
        ...(e.pkg.manifest.id === CRM_EXTENSION_ID ? { crm: { managers: settings.crm.managers, survey: settings.crm.survey === true } } : {}),
        // 意思決定支援: 公開の統計とページを使うか（第43.20.9節）
        ...(e.pkg.manifest.id === DECISIONS_EXTENSION_ID ? { decisions: { publicData: settings.decisions.publicData } } : {}),
        // 補助金・助成金の案内: 会社の関心と業種（第39.3節）
        // 会員とポイント: 来店のポイント・購入の率・有効期限・LINE の会員証（第40.4節）
        ...(e.pkg.manifest.id === MEMBERS_EXTENSION_ID ? { members: settings.members } : {}),
        // 画像と動画の作成: 月に描ける絵の数（第64.10節）
        ...(e.pkg.manifest.id === MEDIA_STUDIO_EXTENSION_ID ? { mediaStudio: { monthlyImages: settings.mediaStudio.monthlyImages, monthlyVideoSeconds: settings.mediaStudio.monthlyVideoSeconds } } : {}),
        ...(e.pkg.manifest.id === SUBSIDIES_EXTENSION_ID ? { subsidies: { interest: settings.subsidies.interest, industry: settings.subsidies.industry, profile: settings.subsidies.profile } } : {}),
      })),
    });
  });

  /**
   * 名刺管理の会社の設定を変える。取り込んだ名刺の既定の範囲（第27.7節「会社は自分だけを既定にできる」）と、
   * メールの署名からの更新の入り切り（第27.6.1節）。渡した項目だけを変え、すぐに反映する。
   */
  app.put(`/${CARDS_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    type Body = { defaultScope?: unknown; mailSignature?: unknown; bulkMailAdminApproval?: unknown };
    const body = await c.req.json<Body>().catch(() => ({} as Body));
    if (body.defaultScope !== undefined && body.defaultScope !== 'company' && body.defaultScope !== 'personal') return c.json({ error: 'defaultScope は company か personal です' }, 400);
    if (body.mailSignature !== undefined && typeof body.mailSignature !== 'boolean') return c.json({ error: 'mailSignature は true か false です' }, 400);
    if (body.bulkMailAdminApproval !== undefined && typeof body.bulkMailAdminApproval !== 'boolean') return c.json({ error: 'bulkMailAdminApproval は true か false です' }, 400);
    if (body.defaultScope === undefined && body.mailSignature === undefined && body.bulkMailAdminApproval === undefined) return c.json({ error: '変える項目がありません' }, 400);
    const current = (await deps.repo.getTenantSettings(tenant.id)).cards;
    const next = {
      ...current,
      ...(body.defaultScope !== undefined ? { defaultScope: body.defaultScope as 'company' | 'personal' } : {}),
      ...(body.mailSignature !== undefined ? { mailSignature: body.mailSignature as boolean } : {}),
      // まとめてのメールで、本人の承認のあとに管理者の承認を加えるか（第27.9.1節）
      ...(body.bulkMailAdminApproval !== undefined ? { bulkMailAdminApproval: body.bulkMailAdminApproval as boolean } : {}),
    };
    await deps.repo.saveTenantSettings(tenant.id, 'cards', next, user.id);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'settings.update',
      targetType: 'settings', targetId: 'cards',
      detail: {
        ...(body.defaultScope !== undefined ? { defaultScope: next.defaultScope } : {}),
        ...(body.mailSignature !== undefined ? { mailSignature: next.mailSignature } : {}),
        ...(body.bulkMailAdminApproval !== undefined ? { bulkMailAdminApproval: next.bulkMailAdminApproval } : {}),
      },
      occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true, defaultScope: next.defaultScope, mailSignature: next.mailSignature, bulkMailAdminApproval: next.bulkMailAdminApproval });
  });

  /** 一人ひとりの WordPress の接続をしている人（第45.16節、Q-337）。WordPress の利用者名と役割だけで、パスワードは返さない。 */
  app.get(`/${SITE_UPDATES_EXTENSION_ID}/wordpress-users`, async (c) => {
    const { tenant } = c.get('ctx');
    const users = await deps.repo.listUsers(tenant.id);
    const name = (id: string) => users.find((u) => u.id === id)?.displayName ?? id;
    return c.json({ items: (await deps.siteUpdates.service.wordpressUsers(tenant.id)).map((u) => ({ ...u, name: name(u.userId) })) });
  });

  /**
   * サイトの更新の会社の設定を変える。依頼した本人の承認のあとに、管理者の承認も加えるか（第45.6節、Q-331）。
   */
  app.put(`/${SITE_UPDATES_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ adminApproval?: unknown }>().catch(() => ({} as { adminApproval?: unknown }));
    if (typeof body.adminApproval !== 'boolean') return c.json({ error: 'adminApproval は true か false です' }, 400);
    const next = { ...(await deps.repo.getTenantSettings(tenant.id)).siteUpdates, adminApproval: body.adminApproval };
    await deps.repo.saveTenantSettings(tenant.id, 'siteUpdates', next, user.id);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'settings.update',
      targetType: 'settings', targetId: 'siteUpdates', detail: { adminApproval: next.adminApproval }, occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true, adminApproval: next.adminApproval });
  });

  /** 配信を停止したアドレスの一覧（新しい順。`q` でアドレスの一部を探す。第27.9.1節「停止を外す」）。 */
  app.get(`/${CARDS_EXTENSION_ID}/opt-outs`, async (c) => {
    const { tenant } = c.get('ctx');
    return c.json({ items: await deps.cards.bulk.optOuts(tenant.id, (c.req.query('q') ?? '').slice(0, 200)) });
  });

  /** 配信の停止を外す（本人から「また送ってほしい」と求められたとき）。外したことは監査ログに残す。 */
  app.post(`/${CARDS_EXTENSION_ID}/opt-outs/remove`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ email?: unknown }>().catch(() => ({} as { email?: unknown }));
    if (typeof body.email !== 'string' || !body.email.includes('@')) return c.json({ error: 'メールアドレスを渡してください' }, 400);
    const removed = await deps.cards.bulk.removeOptOut(tenant.id, user.id, body.email);
    return removed ? c.json({ ok: true }) : c.json({ error: 'このアドレスは停止されていません' }, 404);
  });

  /**
   * 在庫管理の、機能の入り切りと既定の目安を変える（第29.4節・第29.4.1節）。すぐに反映し、監査ログに残す。
   *
   * @remarks 送られた項目だけを変える。切った機能の記録は消さない
   */
  /**
   * サイネージの会社の設定を変える（送った項目だけ。第31.4節）。すぐ画面に届く。
   * 画像の秒数 3〜120・背景色 `#RRGGBB` か `null`・割り込みの秒数 5〜60・ジングルの入り切りと既定の音・呼び出しの言い回し（`{番号}` を含む 60 字まで）・
   * 在庫の入荷と品切れの案内の入り切り（`stockNotices`。第31.6.7節）。
   */
  app.put(`/${SIGNAGE_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const current = (await deps.repo.getTenantSettings(tenant.id)).signage;
    const next: SignageSettings = { ...current };
    const changed: string[] = [];
    if (body['imageSeconds'] !== undefined) {
      const n = body['imageSeconds'];
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 3 || n > 120) return c.json({ error: '画像表示時間は 3〜120 秒にしてください' }, 400);
      next.imageSeconds = n;
      changed.push('imageSeconds');
    }
    if (body['color'] !== undefined) {
      const v = body['color'];
      if (v !== null && (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v))) return c.json({ error: '背景色は #RRGGBB の形にしてください' }, 400);
      next.color = v === null ? null : (v as string).toLowerCase();
      changed.push('color');
    }
    if (body['interruptSeconds'] !== undefined) {
      const n = body['interruptSeconds'];
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 5 || n > 60) return c.json({ error: '割り込み表示時間は 5〜60 秒にしてください' }, 400);
      next.interruptSeconds = n;
      changed.push('interruptSeconds');
    }
    if (body['stockNotices'] !== undefined) {
      if (typeof body['stockNotices'] !== 'boolean') return c.json({ error: '在庫の案内の入り切りは真偽で送ってください' }, 400);
      next.stockNotices = body['stockNotices'];
      changed.push('stockNotices');
    }
    if (body['chime'] !== undefined) {
      if (typeof body['chime'] !== 'boolean') return c.json({ error: 'ジングルの入り切りは真偽で送ってください' }, 400);
      next.chime = body['chime'];
      changed.push('chime');
    }
    if (body['jingle'] !== undefined) {
      const j = String(body['jingle'] ?? '');
      const sounds = await deps.signage.service.deps.store.listSounds(tenant.id);
      if (!SIGNAGE_JINGLES.some((x) => x.id === j) && !sounds.some((s) => s.id === j)) return c.json({ error: '知らない音です' }, 400);
      next.jingle = j;
      changed.push('jingle');
    }
    for (const k of ['callTemplate', 'callTemplateNoPlace'] as const) {
      if (body[k] === undefined) continue;
      const t = String(body[k] ?? '').trim();
      if (!t.includes('{番号}') || [...t].length > 60) return c.json({ error: '呼び出しの言い回しは {番号} を含む 60 字までにしてください' }, 400);
      if (k === 'callTemplate' && !t.includes('{場所}')) return c.json({ error: '番号と場所の言い回しには {場所} も入れてください' }, 400);
      next[k] = t;
      changed.push(k);
    }
    await deps.repo.saveTenantSettings(tenant.id, 'signage', next, user.id);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'settings.update',
      targetType: 'settings', targetId: 'signage', detail: { fields: changed }, occurredAt: new Date().toISOString(),
    });
    deps.signage.service.settingsChanged(tenant.id);
    return c.json({ ok: true, signage: next });
  });

  /** 番号でサイネージの画面を登録する（管理者だけ。第31.5.1節）。名前と向きは尋ねずに決める。 */
  app.post(`/${SIGNAGE_EXTENSION_ID}/pairings/claim`, async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!(await deps.repo.getTenantSettings(tenant.id)).signage.enabled) return c.json({ error: 'サイネージを入れていません' }, 404);
    const b = await c.req.json<{ code?: unknown }>().catch(() => ({} as { code?: unknown }));
    const r = await deps.signage.service.claim(tenant.id, user.id, b.code);
    return 'error' in r ? c.json({ error: r.error, ...(r.screens ? { screens: r.screens } : {}) }, r.status as 404) : c.json(r, 201);
  });

  /** 会社のジングルの音の一覧。 */
  app.get(`/${SIGNAGE_EXTENSION_ID}/sounds`, async (c) => {
    const { tenant } = c.get('ctx');
    return c.json({ sounds: await deps.signage.service.deps.store.listSounds(tenant.id) });
  });

  /** 会社のジングルの音の中身（設定の欄の再生のボタンで、入れた音を確かめるため）。 */
  app.get(`/${SIGNAGE_EXTENSION_ID}/sounds/:id`, async (c) => {
    const { tenant } = c.get('ctx');
    const s = await deps.signage.service.deps.store.getSound(tenant.id, c.req.param('id'));
    if (!s) return c.json({ error: '音が見つかりません' }, 404);
    return new Response(Buffer.from(s.data), { headers: { 'content-type': s.mime, 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=86400' } });
  });

  /** 会社のジングルの音を入れる（本文は MP3・WAV そのもの。名前は `x-sound-name`、画面で調べた長さは `x-duration-ms`）。 */
  app.post(`/${SIGNAGE_EXTENSION_ID}/sounds`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const data = new Uint8Array(await c.req.arrayBuffer());
    let name = '';
    try { name = decodeURIComponent(c.req.header('x-sound-name') ?? ''); } catch { name = ''; }
    const r = await deps.signage.interrupts.addSound(tenant.id, user.id, name, data, c.req.header('x-duration-ms'));
    if ('error' in r) return c.json(r, 400);
    deps.signage.service.settingsChanged(tenant.id);
    return c.json(r, 201);
  });

  /** 会社のジングルの音を消す（既定の音に選んでいれば「ピンポーン」に戻す）。 */
  app.delete(`/${SIGNAGE_EXTENSION_ID}/sounds/:id`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const settings = (await deps.repo.getTenantSettings(tenant.id)).signage;
    const r = await deps.signage.interrupts.deleteSound(tenant.id, user.id, c.req.param('id'), settings);
    if (!r) return c.json({ error: '音が見つかりません' }, 404);
    deps.signage.service.settingsChanged(tenant.id);
    return c.json({ ok: true, ...r });
  });

  /** サイネージの画面を外す（管理者だけ。確認を挟まない。第31.5.1節）。鍵はその場で効かなくなる。 */
  app.delete(`/${SIGNAGE_EXTENSION_ID}/screens/:id`, async (c) => {
    const { tenant, user } = c.get('ctx');
    return (await deps.signage.service.removeScreen(tenant.id, user.id, c.req.param('id'))) ? c.json({ ok: true }) : c.json({ error: '画面が見つかりません' }, 404);
  });

  /**
   * 会社がつないでいるサイト（仕様書 第47.3節）。REST API の WordPress（`rest`）と、MCP でつないだサイト（`mcp:<接続の ID>`）。
   * 「接続 › 更新サイト」でサイトの名前を出すのに使う
   */
  app.get('/sites', async (c) => {
    const { tenant } = c.get('ctx');
    const [view, settings] = await Promise.all([deps.tenantView(tenant.id), deps.repo.getTenantSettings(tenant.id)]);
    const sites = await siteOptions(view, settings.webColumns.wordpress?.siteUrl ?? null, { anyRest: true });
    return c.json({ sites: sites.map((s) => ({ key: s.key, name: s.name })) });
  });

  /**
   * Web のコラムの会社の設定を変える（第32.18.1節）。分野・読み手・業種・監修者・AI が書いたことの表示。
   * 渡した項目だけを変え、すぐに反映する。WordPress の入れ先は下の口で、つながるかを確かめてから預ける。
   */
  app.put(`/${WEB_COLUMNS_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const current = (await deps.repo.getTenantSettings(tenant.id)).webColumns;
    const next: WebColumnSettings = { ...current };
    if (Array.isArray(body['topics'])) {
      next.topics = [...new Set(body['topics'].filter((t): t is string => typeof t === 'string').map((t) => t.trim().slice(0, 60)).filter(Boolean))].slice(0, 30);
    }
    if (typeof body['audience'] === 'string') next.audience = body['audience'].trim().slice(0, 200);
    if (body['industry'] !== undefined) {
      if (typeof body['industry'] !== 'string' || !COLUMN_INDUSTRIES.some((i) => i.code === body['industry'])) return c.json({ error: '業種が正しくありません' }, 400);
      next.industry = body['industry'];
    }
    if (body['supervisor'] === null) next.supervisor = null;
    else if (body['supervisor'] && typeof body['supervisor'] === 'object') {
      const sv = body['supervisor'] as Record<string, unknown>;
      const name = typeof sv['name'] === 'string' ? sv['name'].trim().slice(0, 60) : '';
      const title = typeof sv['title'] === 'string' ? sv['title'].trim().slice(0, 60) : '';
      next.supervisor = name ? { name, title } : null;
    }
    if (body['aiNotice'] !== undefined) {
      if (typeof body['aiNotice'] !== 'boolean') return c.json({ error: 'aiNotice は true か false です' }, 400);
      next.aiNotice = body['aiNotice'];
    }
    // コラムを入れる WordPress のカテゴリーと記事の種類（第45.20.2節。カテゴリーが空なら付けない。種類が空なら M2Office が選ぶ）
    if (body['wpCategory'] !== undefined) next.wpCategory = String(body['wpCategory']).trim().slice(0, 40);
    if (body['wpPostType'] !== undefined) {
      const v = String(body['wpPostType'] ?? '').trim();
      if (v && !/^[a-z0-9_-]{1,40}$/i.test(v)) return c.json({ error: '記事の種類の名前が正しくありません' }, 400);
      next.wpPostType = v;
    }
    // カバー画像の背景を生成 AI で描くか（第32.7.1節。既定は切り）
    if (body['aiIllustration'] !== undefined) {
      if (typeof body['aiIllustration'] !== 'boolean') return c.json({ error: 'aiIllustration は true か false です' }, 400);
      next.aiIllustration = body['aiIllustration'];
    }
    // 予定表（月の本数と曜日。第32.18.4節）。null で予定を作らない
    if (body['plan'] !== undefined) {
      const p = body['plan'] as Record<string, unknown> | null;
      if (p === null) next.plan = null;
      else if (p && [1, 2, 4].includes(Number(p['perMonth'])) && Number.isInteger(Number(p['weekday'])) && Number(p['weekday']) >= 0 && Number(p['weekday']) <= 6) {
        next.plan = { perMonth: Number(p['perMonth']) as 1 | 2 | 4, weekday: Number(p['weekday']) };
      } else return c.json({ error: '予定表は、本数（1・2・4）と曜日（0〜6）です' }, 400);
    }
    await deps.repo.saveTenantSettings(tenant.id, 'webColumns', next, user.id);
    // 業種・分野・読み手・監修者が変わったら、当てる表現の決まりを AI が選び直す（第32.18.3節。秘書で直した後は選び直さない）
    const clues = (w: WebColumnSettings) => JSON.stringify([w.industry, w.topics, w.audience, w.supervisor?.title ?? '']);
    const saved = clues(next) !== clues(current) ? await deps.columns.service.refreshRules(tenant.id, user.id) : next;
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'settings.update',
      targetType: 'settings', targetId: 'webColumns',
      detail: { topics: next.topics.length, industry: next.industry, supervisor: !!next.supervisor, aiNotice: next.aiNotice, aiIllustration: next.aiIllustration },
      occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true, webColumns: saved });
  });

  /**
   * WordPress の入れ先とアプリケーションパスワードを預ける（第32.18.1節）。つながるかを確かめてから、暗号化して預ける。
   *
   * @returns 預けた入れ先（パスワードは返さない）。つながらなければ 400
   */
  /** 会社の曲（ナレーション付きスライドの BGM。第32.18.6節 段 3）の一覧。 */
  app.get(`/${WEB_COLUMNS_EXTENSION_ID}/bgm`, async (c) => {
    const { tenant } = c.get('ctx');
    const s = deps.columns.signage;
    return c.json({ tracks: s ? await s.listBgm(tenant.id) : [] });
  });

  /** 会社の曲を入れる（本文は MP3・WAV そのもの。名前は `x-track-name`、画面で調べた長さは `x-duration-ms`。5 MB・5 分・10 曲まで）。 */
  app.post(`/${WEB_COLUMNS_EXTENSION_ID}/bgm`, bodyLimit({ maxSize: 6 * 1024 * 1024, onError: (c) => c.json({ error: '曲が大きすぎます（5 MB まで）' }, 413) }), async (c) => {
    const { tenant, user } = c.get('ctx');
    const s = deps.columns.signage;
    if (!s) return c.json({ error: 'サイネージ用の動画は使えません' }, 409);
    let name = '';
    try { name = decodeURIComponent(c.req.header('x-track-name') ?? ''); } catch { name = ''; }
    const r = await s.addBgm({ tenantId: tenant.id, userId: user.id }, name, new Uint8Array(await c.req.arrayBuffer()), c.req.header('x-duration-ms'));
    return 'error' in r ? c.json(r, 400) : c.json(r, 201);
  });

  /** 会社の曲を消す。 */
  app.delete(`/${WEB_COLUMNS_EXTENSION_ID}/bgm/:id`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const s = deps.columns.signage;
    return s && (await s.deleteBgm({ tenantId: tenant.id, userId: user.id }, c.req.param('id'))) ? c.json({ ok: true }) : c.json({ error: '曲が見つかりません' }, 404);
  });

  app.put(`/${WEB_COLUMNS_EXTENSION_ID}/wordpress`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const s = (v: unknown) => (typeof v === 'string' ? v : '');
    const before = (await deps.repo.getTenantSettings(tenant.id)).webColumns.wordpress;
    const res = await deps.columns.service.saveWordPress({ tenantId: tenant.id, userId: user.id }, {
      siteUrl: s(body['siteUrl']), username: s(body['username']), password: s(body['password']),
    });
    if ('error' in res) return c.json({ error: res.error }, 400);
    // サイトを変えたら、一人ひとりの WordPress の接続は前のサイトのものなので消す（第45.16節、Q-338）
    if (before && before.siteUrl !== res.wordpress.siteUrl) await deps.siteUpdates.service.removeAllWordPressUsers(tenant.id);
    return c.json({ ok: true, wordpress: res.wordpress });
  });

  /**
   * 問い合わせの窓口のアカウントをつなぐ（第33.18節）。Google の認可の画面の URL を返す（アカウントを選ばせる）。
   * 開発の見本の会社では、認可を経ずに見本の箱（`info@` 会社のドメイン）をつなぐ。
   *
   * @returns `{ url }` か、見本なら `{ connected: true }`。会社の Google のクライアントが無ければ 409
   */
  app.post(`/${INQUIRIES_EXTENSION_ID}/mailbox/connect`, async (c) => {
    const { tenant, user } = c.get('ctx');
    if (deps.connector.sourceFor(tenant.id) === 'mock') {
      const err = await deps.inquiries.service.connectMailbox({ tenantId: tenant.id, userId: user.id }, { email: `info@${user.email.split('@')[1] ?? 'example.jp'}`, refreshToken: null });
      return err ? c.json({ error: err.error, code: err.code }, 400) : c.json({ connected: true });
    }
    const client = await googleClient(deps, tenant.id);
    if (!client) return c.json({ error: '会社の Google 接続の設定がありません。「接続」の「Google Workspace」で登録してください' }, 409);
    const { verifier, challenge } = createPkce();
    // 戻り先は管理者ページの「接続 › 窓口のメール」（第6.6.2.1節。第 0.361.0 版で拡張機能の設定から移した）
    const back = returnTo(c).replace(/\/(\?|$)/, '/admin/connectors/mailbox$1');
    const state = deps.oauth.states.issue({ tenantId: tenant.id, userId: user.id, codeVerifier: verifier, returnTo: back, purpose: 'inquiry-mailbox' });
    const url = buildGoogleAuthUrl({ clientId: client.clientId, redirectUri: deps.oauth.redirectUri, scopes: MAILBOX_SCOPES, state, codeChallenge: challenge, selectAccount: true });
    return c.json({ url });
  });

  /**
   * LINE 公式アカウントをつなぐ（第33.19節）。チャネルのシークレットとアクセストークンを確かめて預け、受け口の URL を返す（1 度だけ）。
   * ローカルの形では使えない（社外から届く受け口が要るため。Q-176）。開発の見本の会社では、鍵を確かめず外に送らない口にする。
   *
   * @returns 受け口の URL（LINE の管理画面の Webhook に入れる）
   */
  app.put(`/${INQUIRIES_EXTENSION_ID}/line`, async (c) => {
    const { tenant, user } = c.get('ctx');
    if (deps.onsiteTenant) return c.json({ error: '社内のサーバーだけで動かす形（ローカルの形）では、LINE を使えません。社外から届く受け口が要るためです' }, 409);
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const s = (v: unknown) => (typeof v === 'string' ? v : '');
    const res = await deps.inquiries.service.connectLine({ tenantId: tenant.id, userId: user.id }, {
      secret: s(body['secret']), token: s(body['token']), mock: deps.connector.sourceFor(tenant.id) === 'mock',
    });
    if ('error' in res) return c.json({ error: res.error }, 400);
    return c.json({ ok: true, webhookUrl: `${tenantOrigin(c.req.header('origin'), c.req.header('host'))}/v1/hooks/line/${res.key}` });
  });

  /**
   * 競合の分析の地図の鍵を預ける（第36.18節）。Google Cloud コンソールで作った API キーで、Places API を使えるかを確かめてから預ける。
   * 開発の見本の会社では確かめない。
   */
  app.put(`/${COMPETITORS_EXTENSION_ID}/map-key`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ key?: unknown }>().catch(() => ({} as { key?: unknown }));
    const problem = await deps.competitors.service.setMapKey({ tenantId: tenant.id, userId: user.id }, typeof body.key === 'string' ? body.key.slice(0, 200) : '',
      deps.connector.sourceFor(tenant.id) === 'mock');
    if (problem) return c.json({ error: problem }, 400);
    return c.json({ ok: true });
  });

  /** 競合の分析の設定（自動で覚える数 `autoMax`・定期の見回りの間隔 `watch`・結果を届ける人 `notifyUsers`。第 0.239.0 版・第36.19節・第36.22節）。 */
  app.put(`/${COMPETITORS_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ autoMax?: unknown; watch?: unknown; notifyUsers?: unknown }>().catch(() => ({} as { autoMax?: unknown; watch?: unknown; notifyUsers?: unknown }));
    const problem = await deps.competitors.service.setSettings({ tenantId: tenant.id, userId: user.id }, {
      ...(body.autoMax !== undefined ? { autoMax: Number(body.autoMax) } : {}),
      ...(body.watch !== undefined ? { watch: String(body.watch) } : {}),
      // 見回りの結果を、管理者のほかに届ける人（第36.22節）
      ...(body.notifyUsers !== undefined ? { notifyUsers: body.notifyUsers } : {}),
    });
    if (problem) return c.json({ error: problem }, 400);
    return c.json({ ok: true });
  });

  /** お知らせの作成: 流す画面の選び先（サイネージの画面）と、いま選んでいる画面（`null` ならすべて）。 */
  app.get(`/${ANNOUNCEMENTS_EXTENSION_ID}/screens`, async (c) => c.json(await deps.announcements.service.screenChoices(c.get('ctx').tenant.id)));

  /** お知らせの作成の設定（第35.4節）: Web を公開まで行うか（`webPublish`）・WordPress のカテゴリー（`webCategory`）・流す画面（`screens`。`null` ならすべて）。 */
  app.put(`/${ANNOUNCEMENTS_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const settings = await deps.repo.getTenantSettings(tenant.id);
    const next = { ...settings.announcements };
    if (body['webPublish'] !== undefined) {
      if (body['webPublish'] !== 'publish' && body['webPublish'] !== 'draft') return c.json({ error: 'Web の出し方は 公開 か 下書き です' }, 400);
      next.webPublish = body['webPublish'];
    }
    if (body['webCategory'] !== undefined) next.webCategory = String(body['webCategory']).trim().slice(0, 40);
    // お知らせを入れる記事の種類（第45.20.2節）。空なら M2Office が選ぶ
    if (body['webPostType'] !== undefined) {
      const v = String(body['webPostType'] ?? '').trim();
      if (v && !/^[a-z0-9_-]{1,40}$/i.test(v)) return c.json({ error: '記事の種類の名前が正しくありません' }, 400);
      next.webPostType = v;
    }
    if (body['screens'] !== undefined) {
      if (body['screens'] === null) next.screens = null;
      else if (Array.isArray(body['screens'])) next.screens = (body['screens'] as unknown[]).map(String).slice(0, 50);
      else return c.json({ error: '流す画面の形が違います' }, 400);
    }
    await deps.repo.saveTenantSettings(tenant.id, 'announcements', next, user.id);
    return c.json({ ok: true, settings: next });
  });

  /** コラムを入れられる WordPress の記事の種類と、いまの入れ先（第45.20節）。 */
  app.get(`/${WEB_COLUMNS_EXTENSION_ID}/web-types`, async (c) => {
    const r = await deps.columns.service.webTypes(c.get('ctx').tenant.id);
    return 'error' in r ? c.json({ error: r.error }, 400) : c.json(r);
  });

  /**
   * お知らせを入れられる WordPress の記事の種類（第45.20節）。種類の一覧・お知らせらしい候補・いまの入れ先（自動で選んだものを含む）。
   */
  app.get(`/${ANNOUNCEMENTS_EXTENSION_ID}/web-types`, async (c) => {
    const { tenant } = c.get('ctx');
    const r = await deps.announcements.service.webTypes(tenant.id);
    return 'error' in r ? c.json({ error: r.error }, 400) : c.json(r);
  });

  /** 競合の分析の地図の鍵を外す。 */
  app.delete(`/${COMPETITORS_EXTENSION_ID}/map-key`, async (c) => {
    const { tenant, user } = c.get('ctx');
    await deps.competitors.service.removeMapKey({ tenantId: tenant.id, userId: user.id });
    return c.json({ ok: true });
  });

  /** LINE 公式アカウントを外す。受け口も止める（問い合わせは消さない）。 */
  app.delete(`/${INQUIRIES_EXTENSION_ID}/line`, async (c) => {
    const { tenant, user } = c.get('ctx');
    await deps.inquiries.service.disconnectLine({ tenantId: tenant.id, userId: user.id });
    return c.json({ ok: true });
  });

  /** 問い合わせの窓口のアカウントを外す。Google の許可も取り消す（問い合わせは消さない）。 */
  app.delete(`/${INQUIRIES_EXTENSION_ID}/mailbox`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const { refreshToken } = await deps.inquiries.service.disconnectMailbox({ tenantId: tenant.id, userId: user.id });
    if (refreshToken) await revokeGoogleToken(refreshToken).catch(() => false);
    // AI のための許可（第14.3.6.7節）も、窓口と一緒に外す
    await deps.googleAgent.service.disconnectMailbox(tenant.id);
    return c.json({ ok: true });
  });

  /**
   * Webの分析の担当の許可をつなぐ（第34.18節）。Google の認可の画面の URL を返す（アカウントを選ばせ、読み取りの 2 つだけを求める。
   * 前に許した権限は引き継がない）。開発の見本の会社では、認可を経ずに見本の口をつなぐ。
   *
   * @returns `{ url }` か、見本なら `{ connected: true, status }`。会社の Google のクライアントが無ければ 409
   */
  app.post(`/${WEB_REVIEW_EXTENSION_ID}/connect`, async (c) => {
    const { tenant, user } = c.get('ctx');
    if (deps.connector.sourceFor(tenant.id) === 'mock') {
      const status = await deps.webReview.service.connect({ tenantId: tenant.id, userId: user.id }, { email: user.email, refreshToken: null });
      return c.json({ connected: true, status });
    }
    const client = await googleClient(deps, tenant.id);
    if (!client) return c.json({ error: '会社の Google 接続の設定がありません。「接続」の「Google Workspace」で登録してください' }, 409);
    const { verifier, challenge } = createPkce();
    const back = returnTo(c).replace(/\/(\?|$)/, '/admin/extensions$1');
    const state = deps.oauth.states.issue({ tenantId: tenant.id, userId: user.id, codeVerifier: verifier, returnTo: back, purpose: 'web-review' });
    const url = buildGoogleAuthUrl({ clientId: client.clientId, redirectUri: deps.oauth.redirectUri, scopes: WEB_REVIEW_SCOPES, state, codeChallenge: challenge, selectAccount: true, onlyTheseScopes: true });
    return c.json({ url });
  });

  /** Webの分析の担当の許可を外す。Google の許可も取り消す（月の便りは消さない）。 */
  app.delete(`/${WEB_REVIEW_EXTENSION_ID}/connection`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const { refreshToken } = await deps.webReview.service.disconnect({ tenantId: tenant.id, userId: user.id });
    if (refreshToken) await revokeGoogleToken(refreshToken).catch(() => false);
    return c.json({ ok: true });
  });

  /** Webの分析の設定の画面に出すもの（見られるプロパティとサイト・いまの状態・有効になっていない API と、有効にする画面の URL）。 */
  const webReviewView = async (tenantId: string) => {
    const [candidates, status, apis] = await Promise.all([
      deps.webReview.service.candidates(tenantId), deps.webReview.service.status(tenantId), deps.webReview.service.apis(tenantId),
    ]);
    return { candidates: 'error' in candidates ? null : candidates, error: 'error' in candidates ? candidates.error : null, status, apis };
  };

  /** Webの分析: 担当が見られるプロパティとサイトと、いまの状態と、API の用意（設定の画面で選ぶ）。 */
  app.get(`/${WEB_REVIEW_EXTENSION_ID}/candidates`, async (c) => c.json(await webReviewView(c.get('ctx').tenant.id)));

  /** Webの分析: API を有効にした後の確かめ直し。まだ選んでいないプロパティとサイトを選び直す（第34.22節）。 */
  app.post(`/${WEB_REVIEW_EXTENSION_ID}/recheck`, async (c) => {
    const { tenant, user } = c.get('ctx');
    await deps.webReview.service.recheck({ tenantId: tenant.id, userId: user.id });
    return c.json(await webReviewView(tenant.id));
  });

  /** Webの分析: 制作会社の宛先（`email`・`name`。`null` で外す。第34.21節）。 */
  app.put(`/${WEB_REVIEW_EXTENSION_ID}/agency`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const agency = body['email'] === null || body['email'] === '' ? null : { email: String(body['email'] ?? ''), name: String(body['name'] ?? '') };
    const err = await deps.webReview.service.setAgency({ tenantId: tenant.id, userId: user.id }, agency);
    return err ? c.json({ error: err }, 400) : c.json({ ok: true });
  });

  /** Webの分析: プロパティとサイトを選ぶ（`propertyId`・`siteUrl`。`null` で選ばない）。 */
  app.put(`/${WEB_REVIEW_EXTENSION_ID}/selection`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const pick = (v: unknown) => (v === undefined ? undefined : v === null ? null : String(v));
    const err = await deps.webReview.service.select({ tenantId: tenant.id, userId: user.id }, { propertyId: pick(body['propertyId']), siteUrl: pick(body['siteUrl']) });
    if (err) return c.json({ error: err }, 400);
    return c.json({ ok: true, status: await deps.webReview.service.status(tenant.id) });
  });

  /** コラムの貼るだけのページを入れる（鍵の URL を作る。第32.18.4節）。 */
  app.post(`/${WEB_COLUMNS_EXTENSION_ID}/page`, async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!deps.columns.planner) return c.json({ error: '貼るだけのページは使えません' }, 409);
    const { key } = await deps.columns.planner.enablePage({ tenantId: tenant.id, userId: user.id });
    const page = `${tenantOrigin(c.req.header('origin'), c.req.header('host'))}/v1/public/columns/${key}`;
    return c.json({ ok: true, urls: { page, data: `${page}.json`, rss: `${page}.rss` } });
  });

  /** コラムの貼るだけのページを止める（鍵を捨てる。すぐ 404 になる）。 */
  app.delete(`/${WEB_COLUMNS_EXTENSION_ID}/page`, async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!deps.columns.planner) return c.json({ error: '貼るだけのページは使えません' }, 409);
    await deps.columns.planner.disablePage({ tenantId: tenant.id, userId: user.id });
    return c.json({ ok: true });
  });

  /** WordPress の入れ先と鍵を外す（コラムは消さない）。 */
  app.delete(`/${WEB_COLUMNS_EXTENSION_ID}/wordpress`, async (c) => {
    const { tenant, user } = c.get('ctx');
    await deps.columns.service.removeWordPress({ tenantId: tenant.id, userId: user.id });
    // 会社のサイトが無くなるので、一人ひとりの WordPress の接続も消す（第45.16節、Q-338）
    await deps.siteUpdates.service.removeAllWordPressUsers(tenant.id);
    return c.json({ ok: true });
  });

  app.put(`/${INVENTORY_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const current = (await deps.repo.getTenantSettings(tenant.id)).inventory;
    const next: InventorySettings = { ...current, features: { ...current.features } };
    const f = body['features'];
    if (f && typeof f === 'object') {
      for (const { id } of INVENTORY_FEATURES) {
        const v = (f as Record<string, unknown>)[id];
        if (typeof v === 'boolean') next.features[id] = v;
      }
    }
    const count = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : undefined);
    if (count(body['lowDefault'], 1_000_000) !== undefined) next.lowDefault = count(body['lowDefault'], 1_000_000)!;
    if (count(body['leadDaysDefault'], 365) !== undefined) next.leadDaysDefault = Math.round(count(body['leadDaysDefault'], 365)!);
    // Yahoo!ショッピングの Client ID（第29.11.3節）。空で外す。英数字と記号（- _ .）だけを受ける
    if (typeof body['yahooClientId'] === 'string') {
      const id = body['yahooClientId'].trim();
      if (id && !/^[A-Za-z0-9._-]{8,200}$/.test(id)) return c.json({ error: 'Client ID の形が正しくありません（英数字と - _ . だけ）' }, 400);
      next.yahooClientId = id;
    }
    if (body['countEveryDays'] === null) next.countEveryDays = null;
    else if (count(body['countEveryDays'], 366)) next.countEveryDays = Math.round(count(body['countEveryDays'], 366)!);
    await deps.repo.saveTenantSettings(tenant.id, 'inventory', next, user.id);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'settings.update',
      targetType: 'settings', targetId: 'inventory',
      detail: { features: next.features, lowDefault: next.lowDefault, leadDaysDefault: next.leadDaysDefault, countEveryDays: next.countEveryDays, yahooClientId: !!next.yahooClientId },
      occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true, inventory: { ...next, yahooClientId: maskClientId(next.yahooClientId) } });
  });

  /**
   * 人事・給与の会社の設定を変える（第30.8.1節のうち段 1 の項目）。すぐに反映し、監査ログに残す。
   *
   * @remarks 送られた項目だけを変える。変えた日から効き、作った手続きの期限は変えない
   */
  /**
   * 就業規則・賃金規程（PDF・Word・文字・写真）から会社の設定の案を作る（第30.8.2節）。保存はしない（管理者が選んで設定に入れる）。
   * ファイルは残さない。JSON で `knowledgeId` を送ると、知識に登録した社内規程から作る（第11.11.2節。第 0.193.0 版）。
   */
  app.post(`/${HR_EXTENSION_ID}/proposal`, async (c) => {
    const { tenant, user } = c.get('ctx');
    if ((c.req.header('content-type') ?? '').startsWith('application/json')) {
      const b = await c.req.json<{ knowledgeId?: unknown }>().catch(() => ({} as { knowledgeId?: unknown }));
      const rule = (await deps.repo.listKnowledge(tenant.id)).find((k) => k.id === b.knowledgeId && k.category === 'rule');
      if (!rule) return c.json({ error: '会社の決まりが見つかりません' }, 404);
      const r = await deps.hr.service.proposeFromText(tenant.id, user.id, rule.body);
      return 'error' in r ? c.json(r, 422) : c.json({ fields: r.fields });
    }
    const form = await c.req.parseBody();
    const f = form['file'];
    if (!(f instanceof File)) return c.json({ error: '就業規則か賃金規程のファイルを選んでください' }, 400);
    if (f.size > MAX_FILE_BYTES) return c.json({ error: 'ファイルが大きすぎます（10 MB まで）' }, 413);
    const bytes = new Uint8Array(await f.arrayBuffer());
    const detected = detectKind(f.name || 'rules.pdf', bytes);
    const kind = detected === 'pdf' || detected === 'docx' || detected === 'png' || detected === 'jpeg' || detected === 'webp' ? detected
      : /\.(txt|md)$/i.test(f.name) ? 'txt' : null;
    if (!kind) return c.json({ error: 'PDF・Word・文字のファイルか、写真を選んでください' }, 400);
    const r = await deps.hr.service.proposeSettings(tenant.id, user.id, bytes, kind);
    return 'error' in r ? c.json(r, 422) : c.json({ fields: r.fields });
  });

  /**
   * 社内規程の登録・改定で見つかった、人事・給与の今の設定と食い違う項目（第11.11.2節・第30.8.2節）。
   * 残した答えを、いまの設定と並べ直して返す（直した項目は出さない）。食い違いが無くなった版は返さない。
   */
  app.get(`/${HR_EXTENSION_ID}/rule-checks`, async (c) => {
    const { tenant } = c.get('ctx');
    const checks = [];
    for (const v of await deps.repo.listRuleHrChecks(tenant.id)) {
      const raw = (v.hrCheck as { raw?: unknown } | null)?.raw;
      if (typeof raw !== 'string') continue;
      const fields = await deps.hr.service.ruleDiffs(tenant.id, raw);
      if (fields.length) checks.push({ itemId: v.itemId, version: v.version, title: v.title, effectiveFrom: v.effectiveFrom, fields });
    }
    return c.json({ checks });
  });

  /** 規程の改定で見つかった食い違いを見終えた（直さないと決めたときにも使う）。 */
  app.post(`/${HR_EXTENSION_ID}/rule-checks/:itemId/:version/dismiss`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const ok = await deps.repo.dismissRuleHrCheck(tenant.id, c.req.param('itemId'), Number(c.req.param('version')), new Date().toISOString());
    if (!ok) return c.json({ error: '見つかりません' }, 404);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'hr.rule_check.dismiss',
      targetType: 'knowledge', targetId: c.req.param('itemId'), detail: { version: Number(c.req.param('version')) }, occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true });
  });

  /** 労災保険率表の事業の種類（いまの表。会社の設定で選ぶ。第30.13.1節）。 */
  const industries = () => [...LAW_BOOK.workersComp].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0]?.rows ?? [];
  app.get(`/${HR_EXTENSION_ID}/labor-industries`, (c) => c.json({ industries: industries() }));

  /**
   * 手当の扱い（第30.10.1節）。雇用条件に入っている手当の名前と会社の設定の手当を並べ、それぞれの扱い（設定があればそれ、無ければ名前から決めたもの）を返す。
   * 人に手当の一覧を作らせない（ADR-0028）。名前だけを返し、額や人は返さない。
   */
  app.get(`/${HR_EXTENSION_ID}/allowances`, async (c) => {
    const { tenant } = c.get('ctx');
    const store = deps.hr.service.deps.store;
    const rules = (await deps.repo.getTenantSettings(tenant.id)).hr.payroll.items;
    const names = new Set(rules.map((r) => r.name));
    for (const e of await store.listEmployees(tenant.id)) for (const t of await store.listTerms(tenant.id, e.id)) for (const a of t.allowances) names.add(a.name);
    const items = [...names].sort((a, b) => a.localeCompare(b, 'ja')).map((name) => ({ ...itemRule(name, rules), set: rules.some((r) => r.name === name) }));
    return c.json({ items });
  });

  app.put(`/${HR_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const cur = (await deps.repo.getTenantSettings(tenant.id)).hr;
    const next: HrSettings = { ...cur, office: { ...cur.office }, health: { ...cur.health }, pay: { ...cur.pay }, work: { ...cur.work }, agreement: { ...cur.agreement }, leave: { ...cur.leave }, payroll: { ...cur.payroll }, transfer: { ...cur.transfer }, duties: { ...cur.duties }, notice: { ...cur.notice }, insurance: { ...cur.insurance }, labor: { ...cur.labor } };
    const obj = (v: unknown) => (v && typeof v === 'object' ? v as Record<string, unknown> : null);
    const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);
    const day = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 31 ? v : undefined);
    const office = obj(b['office']);
    if (office) {
      if (text(office['name'], 200) !== undefined) next.office.name = text(office['name'], 200)!;
      if (text(office['address'], 300) !== undefined) next.office.address = text(office['address'], 300)!;
      if (office['form'] === 'corporation' || office['form'] === 'sole') next.office.form = office['form'];
    }
    const health = obj(b['health']);
    if (health) {
      if (['kyokai', 'kumiai', 'kokuho-kumiai', 'none'].includes(String(health['kind']))) next.health.kind = health['kind'] as HrSettings['health']['kind'];
      if (text(health['prefecture'], 10) !== undefined) next.health.prefecture = text(health['prefecture'], 10)!;
    }
    if (['mandatory', 'voluntary', 'none'].includes(String(b['socialApply']))) next.socialApply = b['socialApply'] as HrSettings['socialApply'];
    const pay = obj(b['pay']);
    if (pay) {
      if (day(pay['closingDay'])) next.pay.closingDay = day(pay['closingDay'])!;
      if (day(pay['payDay'])) next.pay.payDay = day(pay['payDay'])!;
      if (pay['payMonth'] === 'same' || pay['payMonth'] === 'next') next.pay.payMonth = pay['payMonth'];
    }
    if (b['procedures'] === 'self' || b['procedures'] === 'sharoushi') next.procedures = b['procedures'];
    // 労働日と休日（第30.6.1節）。曜日は 0=日曜〜6=土曜
    const work = obj(b['work']);
    const wd = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 6 ? v : undefined);
    if (work) {
      if (Array.isArray(work['weekdays'])) next.work = { ...next.work, weekdays: [...new Set(work['weekdays'].map(wd).filter((x): x is number => x !== undefined))].sort() };
      if (wd(work['legalHoliday']) !== undefined) next.work = { ...next.work, legalHoliday: wd(work['legalHoliday'])! };
      if (wd(work['weekStart']) !== undefined) next.work = { ...next.work, weekStart: wd(work['weekStart'])! };
      if (typeof work['nationalHolidays'] === 'boolean') next.work = { ...next.work, nationalHolidays: work['nationalHolidays'] };
    }
    // 36 協定（第30.6.1節）
    const ag = obj(b['agreement']);
    const hours = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? Math.round(v) : undefined);
    if (ag) {
      next.agreement = {
        enabled: typeof ag['enabled'] === 'boolean' ? ag['enabled'] : next.agreement.enabled,
        monthly: hours(ag['monthly'], 100) ?? next.agreement.monthly,
        yearly: hours(ag['yearly'], 720) ?? next.agreement.yearly,
        special: typeof ag['special'] === 'boolean' ? ag['special'] : next.agreement.special,
        startMonth: hours(ag['startMonth'], 12) ?? next.agreement.startMonth,
      };
    }
    // 休暇（第30.7.1節）
    const lv = obj(b['leave']);
    if (lv && typeof lv['halfDay'] === 'boolean') next.leave = { ...next.leave, halfDay: lv['halfDay'] };
    // 給与の計算（第30.10.1節）。割増率は法定の下限を下回らせない
    const py = obj(b['payroll']);
    if (py) {
      const p = { ...next.payroll, premiums: { ...next.payroll.premiums }, kumiai: { ...next.payroll.kumiai } };
      if (py['collect'] === 'next' || py['collect'] === 'current') p.collect = py['collect'];
      const pm = obj(py['premiums']);
      const floor = { overtime: 25, over60: 50, night: 25, holiday: 35 } as const;
      if (pm) {
        for (const k of Object.keys(floor) as (keyof typeof floor)[]) {
          const v = pm[k];
          if (v === undefined) continue;
          if (typeof v !== 'number' || !Number.isFinite(v) || v < floor[k] || v > 200) return c.json({ error: `割増率は法定の下限（${floor[k]}%）以上で入れてください` }, 400);
          p.premiums[k] = v;
        }
      }
      if (py['avgMonthlyHours'] === null) p.avgMonthlyHours = null;
      else if (typeof py['avgMonthlyHours'] === 'number' && py['avgMonthlyHours'] > 0 && py['avgMonthlyHours'] <= 250) p.avgMonthlyHours = py['avgMonthlyHours'];
      if (typeof py['deductAbsence'] === 'boolean') p.deductAbsence = py['deductAbsence'];
      const km = obj(py['kumiai']);
      const pct = (v: unknown) => (v === null ? null : typeof v === 'number' && v >= 0 && v < 30 ? v : undefined);
      if (km) {
        if (pct(km['health']) !== undefined) p.kumiai.health = pct(km['health'])!;
        if (pct(km['care']) !== undefined) p.kumiai.care = pct(km['care'])!;
      }
      if (Array.isArray(py['items'])) {
        p.items = py['items'].slice(0, 50).map((x) => x as Record<string, unknown>)
          .filter((x) => typeof x['name'] === 'string' && x['name'].trim())
          .map((x) => ({ name: String(x['name']).trim().slice(0, 50), premiumBase: x['premiumBase'] !== false, taxable: x['taxable'] !== false }));
      }
      next.payroll = p;
    }
    // 振込データの振込元（第30.10.3節）。番号は桁を確かめ、名前はそのまま持つ（作るときに半角のカナに直す）
    const tr = obj(b['transfer']);
    if (tr) {
      const t = { ...next.transfer };
      const digits = (k: 'clientCode' | 'bankCode' | 'branchCode' | 'accountNumber', re: RegExp, label: string): string | null => {
        const v = tr[k];
        if (v === undefined) return null;
        const s = String(v).normalize('NFKC').trim();
        if (s && !re.test(s)) return label;
        t[k] = s;
        return null;
      };
      const bad = digits('clientCode', /^\d{10}$/, '委託者コードは 10 桁の数字です') ?? digits('bankCode', /^\d{4}$/, '銀行コードは 4 桁の数字です')
        ?? digits('branchCode', /^\d{3}$/, '支店コードは 3 桁の数字です') ?? digits('accountNumber', /^\d{1,7}$/, '口座番号は 7 桁までの数字です');
      if (bad) return c.json({ error: bad }, 400);
      for (const k of ['clientName', 'bankName', 'branchName'] as const) if (text(tr[k], 40) !== undefined) t[k] = text(tr[k], 40)!;
      if (tr['format'] === 'sogo' || tr['format'] === 'kyuyo') t.format = tr['format'];
      if (tr['accountType'] === '普通' || tr['accountType'] === '当座') t.accountType = tr['accountType'];
      next.transfer = t;
    }
    // 労務カレンダーに使う決まり（第30.19.1節）と、労働条件通知書の会社の定め（第30.5.3節）
    const du = obj(b['duties']);
    if (du) {
      const d = { ...next.duties };
      if (typeof du['withholdingSpecial'] === 'boolean') d.withholdingSpecial = du['withholdingSpecial'];
      if (typeof du['residentSpecial'] === 'boolean') d.residentSpecial = du['residentSpecial'];
      if (du['healthCheckMonth'] === null) d.healthCheckMonth = null;
      else if (Number.isInteger(du['healthCheckMonth']) && Number(du['healthCheckMonth']) >= 1 && Number(du['healthCheckMonth']) <= 12) d.healthCheckMonth = Number(du['healthCheckMonth']);
      next.duties = d;
    }
    const no = obj(b['notice']);
    if (no) {
      const n = { ...next.notice };
      for (const k of ['raise', 'bonus', 'severance', 'retirement', 'consultation', 'other'] as const) if (text(no[k], 1000) !== undefined) n[k] = text(no[k], 1000)!;
      next.notice = n;
    }
    // 社会保険の届出と加入の判定（第30.12.1節）
    const ins = obj(b['insurance']);
    if (ins) {
      const i = { ...next.insurance };
      if (text(ins['officeSymbol'], 20) !== undefined) i.officeSymbol = text(ins['officeSymbol'], 20)!;
      if (text(ins['officeNumber'], 10) !== undefined) i.officeNumber = text(ins['officeNumber'], 10)!;
      if (ins['specificOffice'] === 'auto' || ins['specificOffice'] === 'yes' || ins['specificOffice'] === 'no') i.specificOffice = ins['specificOffice'];
      if (ins['fullTimeWeeklyHours'] !== undefined) {
        const h = ins['fullTimeWeeklyHours'];
        if (typeof h !== 'number' || !Number.isFinite(h) || h < 10 || h > 60) return c.json({ error: '通常の労働者の週の所定労働時間は 10〜60 時間で入れてください' }, 400);
        i.fullTimeWeeklyHours = Math.round(h * 100) / 100;
      }
      next.insurance = i;
    }
    // 労働保険の事業の種類と労働保険番号（第30.13.1節）
    const lb = obj(b['labor']);
    if (lb) {
      const l = { ...next.labor };
      if (lb['business'] === 'general' || lb['business'] === 'agriculture' || lb['business'] === 'construction') l.business = lb['business'];
      if (lb['industry'] !== undefined) {
        if (!industries().some((r) => r.code === lb['industry'])) return c.json({ error: '労災保険の事業の種類が労災保険率表にありません' }, 400);
        l.industry = String(lb['industry']);
      }
      if (text(lb['number'], 20) !== undefined) l.number = text(lb['number'], 20)!;
      next.labor = l;
    }
    // 事業の形態は会社の情報に 1 か所で持つ（第61.3節）。会計を使っている間は、どちらの会計かで決まっているので変えない
    const all = await deps.repo.getTenantSettings(tenant.id);
    if (next.office.form !== all.company.businessForm) {
      if (all.accounting.enabled) return c.json({ error: '事業の形態は、使っている会計で決まっています。変えるには、いまの会計を切ってから、もう一方の会計を有効にしてください' }, 409);
      await deps.repo.saveTenantSettings(tenant.id, 'company', { ...all.company, businessForm: next.office.form }, user.id);
    }
    await deps.repo.saveTenantSettings(tenant.id, 'hr', next, user.id);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'settings.update',
      targetType: 'settings', targetId: 'hr', detail: { fields: Object.keys(b) }, occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true, hr: next });
  });

  /** 在庫管理の予約の受け口（第29.13.1節）。URL の鍵は返さない（作ったときに一度だけ返す）。 */
  app.get(`/${INVENTORY_EXTENSION_ID}/booking-sources`, async (c) => {
    const { tenant } = c.get('ctx');
    return c.json({ sources: await deps.inventory.bookings.sources(tenant.id) });
  });

  /** 予約の受け口を作る。URL（鍵を含む）は、この応答で一度だけ返す。 */
  app.post(`/${INVENTORY_EXTENSION_ID}/booking-sources`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ name?: unknown }>().catch(() => ({ name: undefined }));
    const res = await deps.inventory.bookings.createSource(tenant.id, user.id, typeof body.name === 'string' ? body.name : '');
    if ('error' in res) return c.json({ error: res.error }, 400);
    const url = `${tenantOrigin(c.req.header('origin'), c.req.header('host'))}/v1/hooks/inventory/${res.key}`;
    return c.json({ source: res.source, url }, 201);
  });

  /** 予約の受け口を止める・動かす。 */
  app.put(`/${INVENTORY_EXTENSION_ID}/booking-sources/:id/status`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ status?: unknown }>().catch(() => ({ status: undefined }));
    if (body.status !== 'active' && body.status !== 'stopped') return c.json({ error: 'status は active か stopped です' }, 400);
    await deps.inventory.bookings.setSourceStatus(tenant.id, user.id, c.req.param('id'), body.status);
    return c.json({ ok: true });
  });

  /** 削除した直後の予約の受け口（「取り消す」を受けるため。削除した人と時刻・消した行。1 時間で忘れる）。 */
  const removedSources = new Map<string, { tenantId: string; userId: string; at: number; row: BookingSourceRecord }>();
  const SOURCE_UNDO_MS = 60 * 60_000;

  /** 予約の受け口を削除する（その URL への通知は受け取らない。届いた予約と取り置きは残す。第29.13.1節）。 */
  app.delete(`/${INVENTORY_EXTENSION_ID}/booking-sources/:id`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const row = await deps.inventory.bookings.deleteSource(tenant.id, user.id, c.req.param('id'));
    if (!row) return c.json({ error: '受け口が見つかりません' }, 404);
    const cutoff = Date.now() - SOURCE_UNDO_MS;
    for (const [k, v] of removedSources) if (v.at < cutoff) removedSources.delete(k);
    removedSources.set(row.id, { tenantId: tenant.id, userId: user.id, at: Date.now(), row });
    return c.json({ ok: true, name: row.name });
  });

  /** 削除した直後の予約の受け口を、同じ URL のまま元に戻す（削除した本人が 1 時間のうち）。 */
  app.post(`/${INVENTORY_EXTENSION_ID}/booking-sources/:id/restore`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const rec = removedSources.get(c.req.param('id'));
    if (!rec || rec.tenantId !== tenant.id || rec.userId !== user.id || Date.now() - rec.at > SOURCE_UNDO_MS) {
      return c.json({ error: '取り消せるのは、自分が削除した直後（1 時間のうち）の受け口だけです' }, 400);
    }
    removedSources.delete(rec.row.id);
    await deps.inventory.bookings.restoreSource(tenant.id, user.id, rec.row);
    return c.json({ ok: true });
  });

  /** 予約の受け口の型（項目の対応）を直す。`null` なら、次の通知から AI が推測し直す。 */
  app.put(`/${INVENTORY_EXTENSION_ID}/booking-sources/:id/mapping`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ mapping?: unknown }>().catch(() => ({ mapping: undefined }));
    const m = body.mapping as Record<string, unknown> | null | undefined;
    if (m === undefined) return c.json({ error: 'mapping を入れてください（推測し直すなら null）' }, 400);
    const s = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 200) : '');
    const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim().toLowerCase()).filter(Boolean).slice(0, 10) : []);
    const mapping = m === null ? null : {
      id: s(m['id']), startsAt: s(m['startsAt']), ...(s(m['startTime']) ? { startTime: s(m['startTime']) } : {}), menu: s(m['menu']), status: s(m['status']),
      cancelledValues: list(m['cancelledValues']), visitedValues: list(m['visitedValues']),
    };
    if (mapping && (!mapping.id || !mapping.startsAt)) return c.json({ error: '予約番号と日時の項目は必ず入れてください' }, 400);
    await deps.inventory.bookings.setSourceMapping(tenant.id, user.id, c.req.param('id'), mapping);
    return c.json({ ok: true });
  });

  /**
   * ファイル（`.m2ext`）から取り込む（第12.10.2節）。本文は ZIP のバイト列。
   *
   * @remarks
   * 取り込むだけで、導入（権限への同意）は別に行う。検証を通らなければ、問題の一覧を返して保存しない。
   * 同じ ID の自社専用の拡張機能があれば置き換える。権限が増えていれば、使う前に再同意が要る。
   * 会社で直した内容や値のある項目が消えるときは、409 と `loss` を返して入れない。`?replace=1` で置き換える（第12.10.2.1節、ADR-0228）
   */
  app.post('/import', async (c) => {
    const { tenant, user } = c.get('ctx');
    const declared = Number(c.req.header('content-length') ?? 0);
    if (declared > EXTENSION_FILE_MAX_BYTES) return c.json({ error: 'ファイルが大きすぎます（5 MB まで）' }, 413);
    const data = new Uint8Array(await c.req.arrayBuffer());
    if (data.length === 0) return c.json({ error: 'ファイルが空です' }, 400);

    const unpacked = await unpackExtension(data);
    if (unpacked.problems.length > 0) {
      return c.json({ error: '取り込めませんでした', problems: unpacked.problems }, 400);
    }
    const who = { userId: user.id, admin: true };
    const r = await deps.extensionBuilder.importPackage(tenant.id, who, unpacked.files, data.length, { kind: 'file' }, await importOptions(tenant.id, c.req.query('replace') === '1'));
    if (!r.ok) return notImported(c, r);
    const adapting = await adaptLater(tenant.id, who, r.extensionId, unpacked.files, r.signals, r.adaptable);
    return c.json({ ok: true, notices: [...r.notices, ...adapting], item: await itemOf(tenant.id, r.extensionId) });
  });

  /**
   * GitHub の公開のリポジトリの、スキルのフォルダの URL から取り込む（第50.19.10節 M4-2、Q-418）。
   *
   * @remarks GitHub から読むだけで、会社のデータは送らない。取り込んだあと、働かないところがあれば後ろで当て直して知らせる
   */
  app.post('/import-url', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ url?: unknown; replace?: unknown }>().catch(() => ({} as { url?: unknown; replace?: unknown }));
    const url = typeof body.url === 'string' ? body.url.trim() : '';
    const folder = url ? parseGithubFolderUrl(url) : null;
    if (!folder) return c.json({ error: 'GitHub の公開のリポジトリの、スキルのフォルダの URL（https://github.com/{持ち主}/{リポジトリ}/tree/{版}/{フォルダ}）を入れてください' }, 400);
    const read = await fetchGithubFolder(folder);
    if (read.problems.length > 0) return c.json({ error: '取り込めませんでした', problems: read.problems }, 400);
    const who = { userId: user.id, admin: true };
    const size = [...read.files.values()].reduce((n, b) => n + b.length, 0);
    const r = await deps.extensionBuilder.importPackage(tenant.id, who, read.files, size, { kind: 'github', url }, await importOptions(tenant.id, body.replace === true));
    if (!r.ok) return notImported(c, r);
    const adapting = await adaptLater(tenant.id, who, r.extensionId, read.files, r.signals, r.adaptable);
    return c.json({ ok: true, notices: [...r.notices, ...adapting], item: await itemOf(tenant.id, r.extensionId) });
  });

  /**
   * 取り込んだスキルに働かないところがあれば、後ろで M2Office の道具に当て直し、終わったら知らせる（第50.19.10節 M4-2）。
   *
   * @returns 画面に添える知らせ
   */
  async function adaptLater(tenantId: string, who: { userId: string; admin: boolean }, extensionId: string, original: ExtensionFiles, signals: AdaptSignals | null, adaptable: boolean): Promise<string[]> {
    if (!signals) return [];
    if (!adaptable) return [`ライセンス（${signals.license}）が改変を認めるか分からないので、M2Office の道具への当て直しはしません。働かないところはそのままです`];
    const llm = await deps.ai.llmFor(tenantId).catch(() => undefined);
    if (!llm) return ['AI が使えないので、M2Office の道具への当て直しはしていません'];
    void deps.extensionBuilder.adapt(tenantId, who, extensionId, original, signals, llm, { notify: true })
      .then(async (res) => {
        if (res.ok) return;
        await deps.repo.createNotification({
          id: randomUUID(), tenantId, userId: who.userId, kind: 'extension', title: '取り込んだスキルを当て直せませんでした',
          body: [res.reason, ...(res.problems ?? []).slice(0, 5).map((p) => `- ${p}`)].join('\n'), runId: null, readAt: null, createdAt: new Date().toISOString(),
        });
      })
      .catch((err) => deps.log.warn('スキルの当て直しに失敗しました', { tenantId, extensionId, error: (err as Error).message }));
    return ['そのままでは働かないところがあるので、AI が M2Office の道具に当て直しています。終わったら知らせます（入れるのはそのあとでも、いまでもかまいません）'];
  }

  /** 取り込みに渡すもの。推論は、減らした選択肢の値の移し先を決めるときにだけ使う（使えなければ既定値に移す）。 */
  async function importOptions(tenantId: string, replace: boolean) {
    const llm = await deps.ai.llmFor(tenantId).catch(() => undefined);
    return { replace, ...(llm ? { llm } : {}) };
  }

  /** 取り込めなかったときの答え。消えるものがあるだけなら 409 で、画面が確かめて `replace` を付けて送り直す（第12.10.2.1節）。 */
  function notImported(c: Context, r: { reason: string; problems: string[]; loss?: ReimportLoss }) {
    return r.loss ? c.json({ error: r.reason, problems: [], loss: r.loss }, 409) : c.json({ error: r.reason, problems: r.problems }, 400);
  }

  /** 一覧の 1 件（取り込んだあとに画面へ返す）。 */
  async function itemOf(tenantId: string, extensionId: string) {
    const view = await deps.tenantView(tenantId);
    const entry = find(view, extensionId);
    const operatorName = (await deps.opsSide.operatorProfile().catch(() => null))?.nameJa ?? null;
    return entry ? { ...describe(entry.pkg, view, operatorName), ...stateOf(entry, view) } : null;
  }

  /**
   * コミュニティの配布元の目録（第54.7.2節）。入れている版と、新しい版があるかを添える。運営は載せる前に読むが、動きは保証しない（第54.7.3節）。
   *
   * @remarks 「入れている」（`installed`）は導入まで済んだものだけ。取り込んで導入の前のものは `pending` にする（取り込んだだけで「入れています」と出さない）。
   * 取り込んだ版は `extensionId` の行のクルーの版で、目録と違えば `newer`
   */
  app.get('/community', async (c) => {
    const { tenant } = c.get('ctx');
    if (!deps.communityCatalog.enabled) return c.json({ enabled: false, items: [] });
    const r = await deps.communityCatalog.catalog();
    if (!r.ok) return c.json({ enabled: true, url: deps.communityCatalog.url, items: [], error: r.reason });
    const view = await deps.tenantView(tenant.id);
    const held = new Map(view.entries.flatMap((x) => (x.origin === 'private' && x.community?.kind === 'community'
      ? [[x.community.id, { extensionId: x.pkg.manifest.id, version: x.community.version, installed: x.installed !== null }] as const] : [])));
    return c.json({
      enabled: true, url: deps.communityCatalog.url,
      items: r.catalog.entries.map((e) => {
        const h = held.get(e.id);
        return {
          id: e.id, name: e.name, description: e.description, author: e.author, license: e.license, version: e.version, iconName: e.icon ?? null,
          installed: h?.installed ? h.version : null, pending: !!h && !h.installed, extensionId: h?.extensionId ?? null,
          newer: !!h && h.version !== e.version,
        };
      }),
    });
  });

  /**
   * コミュニティの拡張機能を取り込む（新しい版への更新も同じ。第54.7.2節）。目録に書いたコミットのフォルダだけを読み、ファイルからの取り込みと同じに確かめる。
   * 導入（作った人・ライセンス・使う道具を見て同意する）は、いまの導入の手順で行う。
   *
   * @remarks GitHub から読むだけで、会社のデータは送らない。会社が自分で入れた同じ ID の拡張機能は上書きしない
   */
  app.post('/community/:id/import', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!deps.communityCatalog.enabled) return c.json({ error: 'この M2Office ではコミュニティの配布元を使っていません' }, 404);
    const body = await c.req.json<{ replace?: unknown }>().catch(() => ({} as { replace?: unknown }));
    const read = await deps.communityCatalog.read(c.req.param('id'));
    if (!read.ok) return c.json({ error: read.reason, problems: read.problems ?? [] }, read.reason === 'コミュニティの目録にありません' ? 404 : 400);
    const { entry, files } = read;
    const who = { userId: user.id, admin: true };
    const size = [...files.values()].reduce((n, b) => n + b.length, 0);
    const r = await deps.extensionBuilder.importPackage(tenant.id, who, files, size, {
      kind: 'community', url: `${deps.communityCatalog.url}/tree/${entry.commit}/${entry.path}`,
      from: { kind: 'community', id: entry.id, version: entry.version, commit: entry.commit, author: entry.author, license: entry.license },
    }, await importOptions(tenant.id, body.replace === true));
    if (!r.ok) return notImported(c, r);
    const adapting = await adaptLater(tenant.id, who, r.extensionId, files, r.signals, r.adaptable);
    return c.json({ ok: true, notices: [...r.notices, ...adapting], item: await itemOf(tenant.id, r.extensionId) });
  });

  /** 公式のひな形（第50.19.10節）。「配布元から追加」に並べる。 */
  app.get('/templates', (c) => c.json({ templates: deps.extensionBuilder.listTemplates() }));

  /** ひな形を直さずに写して入れる（第50.19.10節）。推論は使わない。 */
  app.post('/templates/:id/copy', async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await deps.extensionBuilder.copyTemplate(tenant.id, { userId: user.id, admin: true }, c.req.param('id'));
    return r.ok ? c.json(r) : c.json({ error: r.reason, problems: r.problems }, 400);
  });

  /**
   * コミュニティに公開する形を作る（第54.7.3節・第50.19.10節 会社が出す 1〜2、Q-416・Q-498）。クラウド版だけ。まだ送らない。
   *
   * @remarks 本文の `ownWork: true` は、ファイルから取り込んだクルーを管理者が「自分たちで書いたもので、公開してよい」と確かめたこと。
   * 送るのは、管理者が中身と除いたものを見て `POST /share-drafts/{ID}/submit` で承認したときだけ
   */
  app.post('/:id/share-template', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ ownWork?: unknown }>().catch(() => ({} as { ownWork?: unknown }));
    const llm = await deps.ai.llmFor(tenant.id).catch(() => undefined);
    if (!llm) return c.json({ error: 'AI が使えないので、公開する形を作れません' }, 409);
    const r = await deps.extensionBuilder.prepareShare(tenant.id, { userId: user.id, admin: true }, c.req.param('id'), llm, { ownWork: body.ownWork === true });
    return r.ok ? c.json(r) : c.json({ error: r.reason, problems: r.problems, needsOwnWork: r.needsOwnWork ?? false }, 400);
  });

  /** 出す形の下書き（承認する前に見る）。 */
  app.get('/share-drafts/:id', async (c) => {
    const { tenant, user } = c.get('ctx');
    const d = await deps.extensionBuilder.shareDraft(tenant.id, { userId: user.id, admin: true }, c.req.param('id'));
    return d ? c.json(d) : c.json({ error: '公開する形が見つかりません（7 日を過ぎたものは消えます）' }, 404);
  });

  /**
   * 管理者が承認して、出す形をマスター管理画面の受け付けに置く（第50.19.10節 会社が出す 3〜4）。
   *
   * @remarks 社外に出るもの（第9.4.0節）。管理者がこの画面で「出す」を押すことが承認になる。本文に `approve: true` が無ければ出さない
   */
  app.post('/share-drafts/:id/submit', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ approve?: unknown; author?: unknown }>().catch(() => ({} as { approve?: unknown; author?: unknown }));
    if (body.approve !== true) return c.json({ error: '中身と除いたものを確かめて、承認してから出してください' }, 400);
    const r = await deps.extensionBuilder.submitShare(tenant.id, { userId: user.id, admin: true }, c.req.param('id'), {
      ...(typeof body.author === 'string' ? { author: body.author } : {}),
    });
    return r.ok ? c.json(r) : c.json({ error: r.reason }, 400);
  });

  /** 出す形の下書きを取りやめる（出さない）。 */
  app.delete('/share-drafts/:id', async (c) => {
    const { tenant, user } = c.get('ctx');
    await deps.extensionBuilder.cancelShare(tenant.id, { userId: user.id, admin: true }, c.req.param('id'));
    return c.json({ ok: true });
  });

  /**
   * 同意して導入する。導入すると有効（スイッチが入った状態）になる。
   *
   * @remarks 本文に `consent: true` が無ければ導入しない。同意した権限（コネクタの接続先と危険度を含む）を記録する。
   */
  app.post('/:id/install', async (c) => {
    const { tenant, user } = c.get('ctx');
    const entry = find(await deps.tenantView(tenant.id), c.req.param('id'));
    if (!entry) return c.json({ error: '拡張機能が見つかりません' }, 404);
    // 内蔵の拡張は導入の手順を持たない。入り切りだけで使う（第12.13節）
    if (entry.origin === 'builtin') return c.json({ error: '内蔵の拡張は導入済みです。スイッチで入り切りしてください' }, 409);
    const body = await c.req.json<{ consent?: boolean; scope?: unknown }>().catch(() => ({ consent: false, scope: undefined }));
    if (body.consent !== true) {
      return c.json({ error: '必要な権限を確認し、同意してから導入してください' }, 400);
    }
    // 利用できる人（第16.7節）。省略時は全員
    const parsed = body.scope === undefined ? null : await parseScope(deps, tenant.id, body.scope);
    if (parsed && 'error' in parsed) return c.json({ error: parsed.error }, 400);
    const { pkg } = entry;
    // 要るもの（内蔵の業務と会社の接続）が足りなければ、何が足りないかを示して入れない（第54.4.6節）
    if (entry.unmet.length > 0) return c.json({ error: unmetMessage(entry.unmet), unmet: entry.unmet }, 409);
    // 体験用の会社では会社の接続を作れない（データベースの仕掛けで断る）。同梱の接続を持つものは、導入の記録を残す前に断る（第23.3.2節）
    if (isDemoTenantId(tenant.id) && pkg.connectors.length > 0) {
      return c.json({ error: '体験版では、会社の接続が要る拡張機能は導入できません' }, 403);
    }
    const notices = await installExtensionPackage(deps.repo, tenant.id, user.id, pkg, entry.origin, (url) => deps.hub.listMcpTools(url));
    if (parsed) await saveScope(deps, tenant.id, user.id, pkg.manifest.id, parsed.scope);
    // 公式のスキルの写しを入れたら、元の公式のスキルを切る（同じ頼みを 2 つの業務が取り合わないため。第50.19.5節）
    const from = pkg.manifest.copied_from;
    if (entry.origin === 'private' && from) {
      const official = find(await deps.tenantView(tenant.id), from.id);
      if (official?.origin === 'official' && official.installed?.enabled) {
        await deps.repo.setExtensionEnabled(tenant.id, from.id, false);
        await deps.repo.appendAudit({
          id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'extension.disable',
          targetType: 'extension', targetId: from.id, detail: { reason: 'copied', copy: pkg.manifest.id }, occurredAt: new Date().toISOString(),
        });
        notices.push(`元の公式のスキル「${official.pkg.manifest.name}」を切りました（同じ頼みを写しが受けます）`);
      }
    }
    return c.json({ ok: true, notices });
  });

  /** 会員とポイントの、来店のポイント・購入の率・有効期限・LINE の会員証を直す（管理者だけ。第40.4節）。 */
  app.put(`/${MEMBERS_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const problem = await deps.members.service.saveSettings({ tenantId: tenant.id, userId: user.id }, body);
    return problem ? c.json({ error: problem }, problem.includes('管理者だけ') ? 403 : 400) : c.json({ ok: true });
  });

  /** 販売の書類と受注の設定（メールに届いた注文書を受注に入れるか。第42.13.1節）。 */
  app.put(`/${SALES_DOCS_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ mailIntake?: unknown }>().catch(() => ({} as { mailIntake?: unknown }));
    if (typeof body.mailIntake !== 'boolean') return c.json({ error: 'mailIntake に true か false を指定してください' }, 400);
    const settings = await deps.repo.getTenantSettings(tenant.id);
    await deps.repo.saveTenantSettings(tenant.id, 'salesDocs', { ...settings.salesDocs, mailIntake: body.mailIntake }, user.id);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'sales_docs.mail_intake', targetType: 'settings', targetId: 'salesDocs',
      detail: { mailIntake: body.mailIntake }, occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true });
  });

  /** 顧客管理の設定（営業の責任者。空なら会社の管理者が受け持つ。第60.18.8節）と、お客様に満足度を聞くか（第60.19.5節）。渡した項目だけを変える。 */
  app.put(`/${CRM_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ managers?: unknown; survey?: unknown }>().catch(() => ({} as { managers?: unknown; survey?: unknown }));
    if (typeof body.survey === 'boolean' && deps.crm.surveys) {
      const s = await deps.crm.surveys.setEnabled({ tenantId: tenant.id, userId: user.id }, body.survey);
      if (!s.ok) return c.json({ error: s.reason }, 403);
      if (body.managers === undefined) return c.json({ ok: true });
    }
    if (!Array.isArray(body.managers) || body.managers.some((x) => typeof x !== 'string')) return c.json({ error: 'managers に利用者の ID の並びを指定してください' }, 400);
    const r = await deps.crm.setManagers({ tenantId: tenant.id, userId: user.id }, body.managers as string[]);
    return r.ok ? c.json({ ok: true }) : c.json({ error: r.reason }, 400);
  });

  /** 意思決定支援で、公開の統計とページを使うか（管理者だけ。第43.20.9節）。 */
  app.put(`/${DECISIONS_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ publicData?: unknown }>().catch(() => ({} as { publicData?: unknown }));
    if (typeof body.publicData !== 'boolean') return c.json({ error: 'publicData に、使うかどうかを指定してください' }, 400);
    const { decisions } = await deps.repo.getTenantSettings(tenant.id);
    await deps.repo.saveTenantSettings(tenant.id, 'decisions', { ...decisions, publicData: body.publicData }, user.id);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'extension.settings', targetType: 'extension', targetId: DECISIONS_EXTENSION_ID,
      detail: { publicData: body.publicData }, occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true });
  });

  /** 画像と動画の作成で、月に描ける絵の数（`monthlyImages`）と AI の動画の秒数（`monthlyVideoSeconds`）を変える（管理者だけ。第64.10節）。 */
  app.put(`/${MEDIA_STUDIO_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const next: { monthlyImages?: number; monthlyVideoSeconds?: number } = {};
    for (const [k, max] of [['monthlyImages', MEDIA_LIMITS.monthlyImagesMax], ['monthlyVideoSeconds', MEDIA_LIMITS.monthlyVideoSecondsMax]] as const) {
      const n = body[k];
      if (n === undefined) continue;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > max) return c.json({ error: `${k} は 0 から ${max} までの整数にしてください` }, 400);
      next[k] = n;
    }
    if (!Object.keys(next).length) return c.json({ error: '変えるものがありません' }, 400);
    const { mediaStudio } = await deps.repo.getTenantSettings(tenant.id);
    await deps.repo.saveTenantSettings(tenant.id, 'mediaStudio', { ...mediaStudio, ...next }, user.id);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'extension.settings', targetType: 'extension', targetId: MEDIA_STUDIO_EXTENSION_ID,
      detail: next, occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true });
  });

  /** 補助金・助成金の案内の、会社の関心と業種を直す（管理者だけ。第39.12節）。 */
  app.put(`/${SUBSIDIES_EXTENSION_ID}/settings`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ interest?: unknown; industry?: unknown }>().catch(() => ({} as { interest?: unknown; industry?: unknown }));
    const problem = await deps.subsidies.service.saveSettings({ tenantId: tenant.id, userId: user.id }, body);
    return problem ? c.json({ error: problem }, 403) : c.json({ ok: true });
  });

  /** 契約の管理の、契約書の置き場をつなぐ・つなぎ直す（会社の Google ドライブにフォルダを作る。管理者だけ。第38.7節）。 */
  app.put(`/${CONTRACTS_EXTENSION_ID}/storage`, async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await deps.contracts.service.connectStorage({ tenantId: tenant.id, userId: user.id });
    if ('error' in r) return c.json({ error: r.error }, 400);
    return c.json({ ok: true, folderName: r.folderName });
  });

  /**
   * 会社ごとの設定の項目と値（第54.7.1節）。人・グループは選べるように、会社の人とグループの候補も返す。
   */
  app.get('/:id/company-settings', async (c) => {
    const { tenant } = c.get('ctx');
    const r = await deps.extensionSettings.view(tenant.id, c.req.param('id'));
    if (!r.ok) return c.json({ error: r.reason }, 404);
    const [users, groups] = await Promise.all([deps.repo.listUsers(tenant.id), deps.repo.listGroups(tenant.id)]);
    return c.json({
      items: r.items, missing: r.missing,
      choices: {
        people: users.filter((u) => u.status === 'active').map((u) => ({ id: u.id, name: u.displayName, email: u.email })),
        groups: groups.map((g) => ({ id: g.id, name: g.name })),
      },
    });
  });

  /**
   * 会社ごとの設定を入れる（第54.7.1節）。値は確かめてから入れ、1 つでも合わなければ何も入れない。監査ログには項目の鍵だけを残す。
   */
  app.put('/:id/company-settings', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ values?: unknown }>().catch(() => ({ values: undefined }));
    if (!body.values || typeof body.values !== 'object' || Array.isArray(body.values)) return c.json({ error: 'values に項目と値を指定してください' }, 400);
    const r = await deps.extensionSettings.set(tenant.id, { userId: user.id, admin: true }, c.req.param('id'), body.values as Record<string, unknown>);
    if (!r.ok) return c.json({ error: [r.reason, ...(r.problems ?? [])].join('。') , problems: r.problems ?? [] }, r.reason === 'クルーが見つかりません' || r.reason.includes('入っていません') ? 404 : 400);
    return c.json({ items: r.items, missing: r.missing });
  });

  /**
   * 入れたクルーの名前を、会社の呼び名に変える（第54.8.2節「名前を変える」）。管理者だけ。
   *
   * @remarks 本文 `{ name }`。空にすると元の名前に戻す。クルーのファイルと働きには触らず、版も上げない。監査ログに残す（`extension.rename`）
   */
  app.put('/:id/name', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ name?: unknown }>().catch(() => ({ name: undefined }));
    if (typeof body.name !== 'string') return c.json({ error: 'name に新しい名前を指定してください（空なら元の名前に戻します）' }, 400);
    const r = await deps.extensionBuilder.rename(tenant.id, { userId: user.id, admin: true }, c.req.param('id'), body.name);
    return r.ok ? c.json(r) : c.json({ error: r.reason }, r.reason.includes('見つかりません') ? 404 : 400);
  });

  /**
   * AI が書いた使い方を、出さない・また出す（第6.10.5.2節）。監査ログに残す。
   *
   * @remarks 出さない間は書き直しもしない。クルーのファイルには触らない
   */
  app.put('/:id/guide', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ hidden?: unknown }>().catch(() => ({ hidden: undefined }));
    if (typeof body.hidden !== 'boolean') return c.json({ error: 'hidden に true か false を指定してください' }, 400);
    const id = c.req.param('id');
    if (!await deps.repo.patchExtensionGuide(tenant.id, id, { hidden: body.hidden })) return c.json({ error: 'クルーが見つかりません' }, 404);
    await deps.repo.appendAudit({
      id: crypto.randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'extension.guide',
      targetType: 'extension', targetId: id, detail: { hidden: body.hidden }, occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true });
  });

  /**
   * 有効・無効を切り替える（スイッチ。第12.10.4節）。すぐに反映し、監査ログに残す。
   *
   * @remarks 権限が増えた版を有効にするときは、先に再同意（導入）を求める。
   */
  app.put('/:id/enabled', async (c) => {
    const { tenant, user } = c.get('ctx');
    const id = c.req.param('id');
    const body = await c.req.json<{ enabled?: unknown; confirmed?: unknown }>().catch((): { enabled?: unknown; confirmed?: unknown } => ({}));
    if (typeof body.enabled !== 'boolean') return c.json({ error: 'enabled に true か false を指定してください' }, 400);
    const entry = find(await deps.tenantView(tenant.id), id);
    if (!entry?.installed) return c.json({ error: '導入されていません' }, 404);
    // 内蔵の拡張は会社の設定で入り切りする。切ってもデータは消さない（第12.13節）
    const section = entry.origin === 'builtin' ? builtinSection(id) : null;
    if (section) {
      if (section === 'accounting') {
        // 帳簿は法定の年数を残すものなので、控えを取っていないローカルの形では入れられない（第58.11節）
        if (body.enabled && deploymentFromEnv(process.env) === 'onsite' && !backupConfigFromEnv(process.env)) return c.json({ error: '会計を入れる前に、バックアップを設定してください（帳簿と書類は、法律で 7 年から 10 年残すことになっています）' }, 409);
        // 会計と個人事業会計は同じ帳簿を使い、事業の形態で分ける。1 つの会社で 2 つの会計は使わない（第61.3節）
        const form = id === SOLE_ACCOUNTING_EXTENSION_ID ? 'sole' : 'corporation';
        const current = await deps.accounting.form(tenant.id);
        if (!body.enabled && form !== current) return c.json({ ok: true, enabled: false });
        if (body.enabled) {
          const refused = await deps.accounting.switchForm(tenant.id, form);
          if (refused) return c.json({ error: refused }, 409);
        }
        const warning = body.enabled || body.confirmed === true ? '' : await deps.accounting.leaveWarning(tenant.id);
        if (warning) return c.json({ error: warning, confirm: true }, 409);
      }
      await setBuiltinEnabled(deps, tenant.id, user.id, id, section, body.enabled);
      return c.json({ ok: true, enabled: body.enabled });
    }
    if (body.enabled && entry.needsReconsent) {
      return c.json({ error: '新しい版で必要な権限が増えています。内容を確認して、もう一度同意してください' }, 409);
    }
    // 要るものが足りなければ、スイッチを入れない（第54.4.6節）
    if (body.enabled && entry.unmet.length > 0) return c.json({ error: unmetMessage(entry.unmet), unmet: entry.unmet }, 409);
    await deps.repo.setExtensionEnabled(tenant.id, id, body.enabled);
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id,
      action: body.enabled ? 'extension.enable' : 'extension.disable',
      targetType: 'extension', targetId: id, detail: {}, occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true, enabled: body.enabled });
  });

  /**
   * 削除する。業務エージェントは使えなくなるが、実行の記録は残る。
   *
   * @remarks 自社専用の拡張機能は、取り込んだファイルも消す。使うには取り込み直す。
   */
  app.delete('/:id', async (c) => {
    const { tenant, user } = c.get('ctx');
    const id = c.req.param('id');
    if (builtinSection(id)) return c.json({ error: '内蔵の拡張は削除できません。スイッチで切ってください（データは消えません）' }, 409);
    const uninstalled = await deps.repo.uninstallExtension(tenant.id, id);
    const removed = await deps.repo.deletePrivateExtension(tenant.id, id);
    if (!uninstalled && !removed) return c.json({ error: '導入されていません' }, 404);
    // 表のデータは 30 日残し、そのうちに戻せばデータも戻る（第50.4.3節、Q-394）
    if (removed) await deps.extensionRecords.markRemoved(tenant.id, id, true, user.id);
    // 利用範囲の設定も消す（第16.7.9節）
    if ((await deps.repo.getTenantSettings(tenant.id)).access.scopes[id]) await saveScope(deps, tenant.id, user.id, id, null);
    // 片付けの印も消す（取り込み直したらメニューに出す。第50.19.6節）
    await deps.extensionUsage.restore(tenant.id, id).catch(() => false);
    // 会社ごとの設定の値も消す（第54.7.1節）
    const tenantSettings = await deps.repo.getTenantSettings(tenant.id);
    if (tenantSettings.extensionSettings[id]) {
      const { [id]: _dropped, ...kept } = tenantSettings.extensionSettings;
      await deps.repo.saveTenantSettings(tenant.id, 'extensionSettings', kept, user.id);
    }
    await deps.repo.appendAudit({
      id: randomUUID(), tenantId: tenant.id, actorType: 'user', actorId: user.id, action: 'extension.uninstall',
      targetType: 'extension', targetId: id, detail: { removedPackage: removed }, occurredAt: new Date().toISOString(),
    });
    return c.json({ ok: true });
  });

  return app;
}

