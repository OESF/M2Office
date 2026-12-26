/**
 * @file 宣言で作る拡張機能の表の API（画面が使う。仕様書 第50.4節・第50.5節、ADR-0154）。
 *
 * - `GET /v1/extension-apps` 使える拡張機能のうち、表か閉じた箱の計算を持つものと、その表・項目・画面（宣言が無ければ M2Office が決めたもの）・計算。
 *   使っていないので片付けたもの（`tidied`）は、画面が左のメニューに出さない（第50.19.6節）
 * - 閉じた箱の計算（第50.19.8節）: `GET …/{拡張機能}/calcs/{計算}/frame` 計算を動かす囲いの文書（外と通信できない見出しを付ける）・
 *   `POST …/{拡張機能}/calcs/{計算}/checks` 画面が見本を通した結果を残す（合わなければ AI が作ったものは自動で直す。2 回まで）
 * - 箱に入れた画面（第54.6.1節）: `GET …/{拡張機能}/views/{画面}/frame` 画面の囲いの文書（外と通信できない見出しを付ける）・
 *   `GET …/views/{画面}/data` 宣言した表の、その人が見てよい記録（1 つの表で 1,000 件まで）・
 *   `POST …/views/{画面}/actions/{操作}` 画面から頼まれた宣言した操作を、その人の表の操作（足す・直す・削除）に直す
 * - `GET /v1/extension-apps/{拡張機能}/tables/{表}/records` 見える範囲の記録を探す（検索・絞り込み・並べ替え・ページ送り・合計）
 * - `POST …/records` 足す・`GET …/records/{ID}` 1 件と参照・`PATCH …/records/{ID}` 直す・`DELETE …/records/{ID}` 削除（30 日は戻せる）
 * - `POST …/records/{ID}/restore` 戻す・`GET …/records/{ID}/history` 変えた記録
 * - `POST …/import` 表計算のファイルから取り込む・`GET …/export` 書き出す（CSV・Excel）
 * - 地図と帳票（第50.19.9節）: `GET …/tables/{表}/places` 地図に並べる、位置のある記録（見出しと位置だけ。500 件まで）・
 *   `GET …/records/{ID}/print.pdf` 記録の票・`GET …/tables/{表}/print.pdf?kind=list|labels` 一覧・ラベル（検索と絞り込みは一覧と同じ）。
 *   帳票は、書体に無い字を置き換えたとき、その字を見出し `X-M2O-Replaced-Characters`（URL の形に符号化）で返す
 * - `GET /v1/extension-apps/people` 人の項目で選べる利用者
 * - `GET /v1/extension-apps/own` その人が直せる、作った拡張機能と版・`POST /v1/extension-apps/{拡張機能}/share` 全員に出す（管理者）・
 *   `POST /v1/extension-apps/{拡張機能}/rollback` 前の版に戻す（作る・直すは業務「拡張機能を作る」に頼む。第50.8節）・
 *   `GET /v1/extension-apps/{拡張機能}/export` ファイル（`.m2ext`）に書き出す（直せる人。記録は入れない。第50.19.10節）・
 *   `GET`・`PUT /v1/extension-apps/{拡張機能}/files` 画面で直す（直せる人。開いたときの版と違えば断る。第54.8.2節）
 * - スマホのページ（第50.5.1節）: `GET …/tables/{表}/scan?code=` 読んだ値で記録を引き、使えるボタンを添える・
 *   `POST …/records/{ID}/actions/{番号}` ボタンを押す・`GET /v1/extension-apps/{拡張機能}/manifest.webmanifest` ホーム画面に置くときの manifest・
 *   `GET /v1/extension-apps/{拡張機能}/mobile-qr.svg` スマホで開く QR
 *
 * 足す・直すを書き終えたあとに、変わったときの決まり（第50.6節）が動く（表の処理に結び付けてある）。
 *
 * 秘書と業務の道具も同じ処理（ExtTableService）を使う（仕様書 第13.1節 A-2）。
 */

import { Hono, type Context } from 'hono';
import QRCode from 'qrcode';
import { canUseAgent } from '@m2office/shared';
import {
  autoRevisionsSincePass, CALC_FRAME_CSP, calcFrameHtml, VIEW_FRAME_CSP, VIEW_LIMITS, viewFrameHtml, type ViewDeclaration, isBuiltExtension, decodeFiles, type CalcCheck, type CalcCheckFailure, type CalcDeclaration,
  exportRows, importRows, mobileFor, packExtension, printFor, printTable, readSheet, renderSheet, runMobileAction, scanRecords, screenFor, viewsFor, withoutFormulas, type Actor, type ExtensionEntry,
  type PrintRequest, type TableRef, EXTENSION_FILE_MAX_BYTES,
} from '@m2office/core';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';
import { tenantOrigin } from '../tenant-origin.js';

/**
 * 画面から届いた、合わなかった見本を整える（数と長さを絞る。中身はデータとして扱う）。
 *
 * @param count 見本の数（番号がこの中のものだけを受け取る）
 */
function cleanFailures(raw: unknown, count: number): CalcCheckFailure[] {
  if (!Array.isArray(raw)) return [];
  const small = (v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const s = JSON.stringify(v);
    return s.length <= 2000 ? JSON.parse(s) as Record<string, unknown> : null;
  };
  return raw.flatMap((f) => {
    if (!f || typeof f !== 'object') return [];
    const o = f as Record<string, unknown>;
    const example = Number(o['example']);
    if (!Number.isInteger(example) || example < 1 || example > count) return [];
    return [{
      example, expect: small(o['expect']) ?? {}, ...(o['got'] !== undefined ? { got: small(o['got']) } : {}),
      ...(typeof o['error'] === 'string' ? { error: o['error'].slice(0, 300) } : {}),
    }];
  }).slice(0, 20);
}

/** 取り込むファイルの大きさの上限。 */
const IMPORT_MAX_BYTES = 5 * 1024 * 1024;

/** 取り込みで読む行の上限（見出しを含む）。 */
const IMPORT_MAX_ROWS = 5_001;

/**
 * 宣言で作る拡張機能の表の API。
 *
 * @remarks
 * 使えるのは、導入済み・有効で、利用範囲の中の拡張機能だけ（範囲の外は「見つからない」。第16.7.4節）。
 * 見える範囲は表ごとに 1 つ（第50.4.2節）。ほかの会社の記録は返さない（不変則 I-2）。
 */
export function extensionAppsRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  /** その人が使える、表か閉じた箱の計算を持つ拡張機能。 */
  const appsFor = async (tenantId: string, userId: string): Promise<ExtensionEntry[]> => {
    const [view, settings, groups] = await Promise.all([
      deps.tenantView(tenantId), deps.repo.getTenantSettings(tenantId), deps.repo.listUserGroupIds(tenantId, userId),
    ]);
    return view.entries.filter((e) => e.active && ((e.pkg.tables?.length ?? 0) > 0 || (e.pkg.calcs?.length ?? 0) > 0)
      && canUseAgent(settings.access, `${e.pkg.manifest.id}:tables`, userId, groups));
  };

  /**
   * 計算の状態（第50.19.8節）。見本の無いものは「確かめられていない計算」で使える。
   * 見本のあるものは、いまの中身で見本を通るまで「確かめ中」で使えない。
   */
  const calcState = (calc: CalcDeclaration, checks: CalcCheck[]): { state: 'unverified' | 'checking' | 'passed' | 'failed'; failures?: CalcCheckFailure[] } => {
    if ((calc.examples?.length ?? 0) === 0) return { state: 'unverified' };
    const mine = checks.find((x) => x.calcKey === calc.key && x.hash === calc.hash);
    if (!mine) return { state: 'checking' };
    return mine.passed ? { state: 'passed' } : { state: 'failed', failures: mine.failures };
  };

  /** 道の拡張機能と表を引く。使えなければ `null`。 */
  const resolve = async (c: Context<AppEnv>): Promise<{ ref: TableRef; who: Actor; tenantId: string; entry: ExtensionEntry } | null> => {
    const { tenant, user } = c.get('ctx');
    const entry = (await appsFor(tenant.id, user.id)).find((e) => e.pkg.manifest.id === c.req.param('ext'));
    const tables = entry?.pkg.tables ?? [];
    const table = tables.find((t) => t.key === c.req.param('table'));
    if (!entry || !table) return null;
    return {
      tenantId: tenant.id, who: { userId: user.id, admin: user.roles.includes('admin') }, entry,
      ref: {
        extensionId: entry.pkg.manifest.id, extensionName: entry.pkg.manifest.name, table, tables,
        ...(entry.pkg.rules?.length ? { rules: entry.pkg.rules } : {}), ...(entry.pkg.data?.length ? { data: entry.pkg.data } : {}),
      },
    };
  };
  /** 表のスマホのページの宣言（ボタン）。 */
  const actionsOf = (entry: ExtensionEntry, table: string) => entry.pkg.screens?.find((s) => s.table === table)?.mobile?.actions ?? [];
  const notFound = (c: Context<AppEnv>) => c.json({ error: '見つかりません' }, 404);

  app.get('/', async (c) => {
    const { tenant, user } = c.get('ctx');
    const [apps, tidied] = await Promise.all([appsFor(tenant.id, user.id), deps.extensionUsage.tidied(tenant.id)]);
    const checks = new Map(await Promise.all(apps.filter((e) => (e.pkg.calcs?.length ?? 0) > 0)
      .map(async (e) => [e.pkg.manifest.id, await deps.extensionCalcChecks.list(tenant.id, e.pkg.manifest.id)] as const)));
    return c.json({
      apps: apps.map((e) => ({
        id: e.pkg.manifest.id, name: e.pkg.manifest.name, description: e.pkg.manifest.description ?? '', icon: e.pkg.icon, origin: e.origin,
        // 左のメニューの絵（作った人が選んだ名前。画像の icon とは別）
        iconName: deps.hub.iconNameOf(e.pkg),
        tidied: tidied.has(e.pkg.manifest.id), version: e.pkg.manifest.version,
        // 題名の「？」で説明を出す業務（第6.10.5.2節）。クルーのロールは 1 つなので、その業務の説明がクルーの説明になる
        agentId: e.pkg.agents[0]?.id ?? null, publisher: e.pkg.manifest.publisher.name,
        // 計算の本体は返さない（囲いの文書だけが持つ）。見本は画面が使うたびに囲いの中で通す
        // 画面の HTML は返さない（囲いの文書だけが持つ）
        views: (e.pkg.views ?? []).map((v) => ({
          key: v.key, name: v.name, hash: v.hash, tables: v.tables, actions: v.actions,
        })),
        calcs: (e.pkg.calcs ?? []).map((k) => ({
          key: k.key, name: k.name, description: k.description ?? '', inputs: k.inputs, outputs: k.outputs, note: k.note ?? '',
          examples: k.examples ?? [], hash: k.hash, ...calcState(k, checks.get(e.pkg.manifest.id) ?? []),
        })),
        tables: (e.pkg.tables ?? []).map((t) => {
          const declared = e.pkg.screens?.find((s) => s.table === t.key);
          const screen = screenFor(t, declared);
          return {
            key: t.key, name: t.name, scope: t.scope, fields: t.fields, screen: { ...screen, views: viewsFor(t, declared) }, print: printFor(t, declared),
            mobile: mobileFor(withoutFormulas(t), declared, (e.pkg.tables ?? []).map(withoutFormulas), screen.list.columns.filter((k) => t.fields.find((f) => f.key === k)?.type !== 'formula')),
          };
        }),
      })),
    });
  });

  /**
   * ホーム画面に置くときの manifest（第50.5.1節・第6.1.1.3節）。起動先はその拡張機能のスマホのページ。
   * 画面は Cookie を付けて読む（`crossorigin="use-credentials"`）。
   */
  app.get('/:ext/manifest.webmanifest', async (c) => {
    const { tenant, user } = c.get('ctx');
    const entry = (await appsFor(tenant.id, user.id)).find((e) => e.pkg.manifest.id === c.req.param('ext'));
    if (!entry) return c.json({ error: '見つかりません' }, 404);
    const name = entry.pkg.manifest.name;
    const start = `/m/x/${encodeURIComponent(entry.pkg.manifest.id)}`;
    c.header('Content-Type', 'application/manifest+json; charset=utf-8');
    return c.body(JSON.stringify({
      name: `M2Office ${name}`, short_name: [...name].slice(0, 12).join(''), id: start, start_url: start, scope: '/', display: 'browser',
      icons: [
        { src: '/icon-ext-192.png?v=2', sizes: '192x192', type: 'image/png' },
        { src: '/icon-ext-512.png?v=2', sizes: '512x512', type: 'image/png' },
        { src: '/icon-ext-maskable-512.png?v=2', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    }));
  });

  /** スマホのページ（/m/x/{拡張機能}）を開く QR（パソコンの画面の「スマホで開く」。第50.5.1節）。 */
  app.get('/:ext/mobile-qr.svg', async (c) => {
    const { tenant, user } = c.get('ctx');
    const entry = (await appsFor(tenant.id, user.id)).find((e) => e.pkg.manifest.id === c.req.param('ext'));
    if (!entry) return c.json({ error: '見つかりません' }, 404);
    const url = `${tenantOrigin(c.req.header('origin'), c.req.header('host'))}/m/x/${encodeURIComponent(entry.pkg.manifest.id)}`;
    const svg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
    return c.body(svg, 200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' });
  });

  /** 人の項目で選べる、会社の利用者（名前だけ。第50.5節「入力」）。 */
  app.get('/people', async (c) => {
    const { tenant } = c.get('ctx');
    const users = (await deps.repo.listUsers(tenant.id)).filter((u) => u.status === 'active');
    return c.json({ items: users.map((u) => ({ id: u.id, name: u.displayName })) });
  });

  app.get('/own', async (c) => {
    const { tenant, user } = c.get('ctx');
    return c.json({ extensions: await deps.extensionBuilder.listOwn(tenant.id, { userId: user.id, admin: user.roles.includes('admin') }) });
  });

  /** 会社の全員に出す・本人だけに戻す（管理者だけ。Q-393）。 */
  app.post('/:ext/share', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ to?: unknown }>().catch(() => ({}) as { to?: unknown });
    if (body.to !== 'all' && body.to !== 'me') return c.json({ error: 'to に all か me を指定してください' }, 400);
    const r = await deps.extensionBuilder.share(tenant.id, { userId: user.id, admin: user.roles.includes('admin') }, c.req.param('ext'), body.to);
    return r.ok ? c.json(r) : c.json({ error: r.reason }, user.roles.includes('admin') ? 404 : 403);
  });

  /**
   * ファイル（`.m2ext`）に書き出す（第50.19.10節 M4-1）。その拡張機能を直せる人（作った本人と管理者）だけ。
   *
   * @remarks 本人の手元にファイルを作るだけで、送ることではないので承認は要らない。書き出したことは監査ログに残す（`extension.export`）
   */
  app.get('/:ext/export', async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await deps.extensionBuilder.exportFiles(tenant.id, { userId: user.id, admin: user.roles.includes('admin') }, c.req.param('ext'));
    if (!r.ok) return c.json({ error: r.reason }, 404);
    const { data } = await packExtension(r.files);
    const ascii = c.req.param('ext').replace(/^skill\./, '').replace(/[^A-Za-z0-9._-]+/g, '-') || 'extension';
    return new Response(data as unknown as ArrayBuffer, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${ascii}.m2ext"; filename*=UTF-8''${encodeURIComponent(`${r.name}.m2ext`)}`,
        'Cache-Control': 'no-store',
      },
    });
  });

  /**
   * 画面で直すために、自社のクルーのいまの版のファイルを返す（第54.8.2節「編集」）。直せる人（管理者・自分だけが使う自作のものは作った人）だけ。
   */
  app.get('/:ext/files', async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await deps.extensionBuilder.editableFiles(tenant.id, { userId: user.id, admin: user.roles.includes('admin') }, c.req.param('ext'));
    return r.ok ? c.json(r) : c.json({ error: r.reason }, 404);
  });

  /**
   * 画面で直したファイルを確かめ、新しい版として入れ直す（第54.8.2節「編集」）。
   *
   * @remarks
   * 本文: `{ base: 開いたときの版, files: { パス: 中身 }, remove?: [パス], check?: true }`。`files` には直したファイルと足すファイル、
   * `remove` には消すファイルを入れる（第54.8.2節「ファイルを足す・消す」、Q-496）。`check` なら確かめだけ。
   * 開いたときの版がいまの版と違えば 409（秘書やほかの人が先に直していたら上書きしない）。確かめ・同意・記録の移し方は取り込みと同じ
   */
  app.put('/:ext/files', async (c) => {
    const { tenant, user } = c.get('ctx');
    type Body = { base?: unknown; files?: unknown; remove?: unknown; check?: unknown };
    const body = await c.req.json<Body>().catch(() => ({}) as Body);
    if (typeof body.base !== 'string' || !body.base) return c.json({ error: '開いたときの版（base）を指定してください' }, 400);
    if (!body.files || typeof body.files !== 'object' || Array.isArray(body.files)) return c.json({ error: '直したファイル（files）を指定してください' }, 400);
    const files = body.files as Record<string, unknown>;
    if (Object.values(files).some((v) => typeof v !== 'string')) return c.json({ error: 'ファイルの中身は文で指定してください' }, 400);
    const remove = body.remove ?? [];
    if (!Array.isArray(remove) || remove.some((p) => typeof p !== 'string')) return c.json({ error: '消すファイル（remove）はパスの並びで指定してください' }, 400);
    const size = Object.values(files).reduce<number>((n, v) => n + Buffer.byteLength(v as string), 0);
    if (size > EXTENSION_FILE_MAX_BYTES) return c.json({ error: 'ファイルが大きすぎます（5 MB まで）' }, 413);
    const llm = await deps.ai.llmFor(tenant.id).catch(() => undefined);
    const r = await deps.extensionBuilder.edit(tenant.id, { userId: user.id, admin: user.roles.includes('admin') }, c.req.param('ext'),
      body.base, files as Record<string, string>, { check: body.check === true, remove: remove as string[] }, llm);
    if (r.ok) return c.json(r);
    const stale = r.reason.startsWith('開いたあとに');
    return c.json({ error: r.reason, problems: r.problems ?? [] }, stale ? 409 : 400);
  });

  /** 道の拡張機能と閉じた箱の計算を引く。使えなければ `null`。 */
  const resolveCalc = async (c: Context<AppEnv>): Promise<{ entry: ExtensionEntry; calc: CalcDeclaration } | null> => {
    const { tenant, user } = c.get('ctx');
    const entry = (await appsFor(tenant.id, user.id)).find((e) => e.pkg.manifest.id === c.req.param('ext'));
    const calc = entry?.pkg.calcs?.find((k) => k.key === c.req.param('calc'));
    return entry && calc ? { entry, calc } : null;
  };

  /** 道の拡張機能と箱に入れた画面を引く。使えなければ `null`。 */
  const resolveView = async (c: Context<AppEnv>): Promise<{ entry: ExtensionEntry; view: ViewDeclaration; tenantId: string; who: Actor } | null> => {
    const { tenant, user } = c.get('ctx');
    const entry = (await appsFor(tenant.id, user.id)).find((e) => e.pkg.manifest.id === c.req.param('ext'));
    const view = entry?.pkg.views?.find((v) => v.key === c.req.param('view'));
    return entry && view ? { entry, view, tenantId: tenant.id, who: { userId: user.id, admin: user.roles.includes('admin') } } : null;
  };
  /** 拡張機能の表の参照。 */
  const refOf = (entry: ExtensionEntry, key: string): TableRef | null => {
    const tables = entry.pkg.tables ?? [];
    const table = tables.find((t) => t.key === key);
    if (!table) return null;
    return {
      extensionId: entry.pkg.manifest.id, extensionName: entry.pkg.manifest.name, table, tables,
      ...(entry.pkg.rules?.length ? { rules: entry.pkg.rules } : {}), ...(entry.pkg.data?.length ? { data: entry.pkg.data } : {}),
    };
  };

  /**
   * 箱に入れた画面の囲いの文書（第54.6.1節）。使える人だけが読める。
   * 画面は `<iframe sandbox="allow-scripts">` で開き、見出し（CSP）でも外と通信できなくする（不変則 I-7）。
   */
  app.get('/:ext/views/:view/frame', async (c) => {
    const r = await resolveView(c);
    if (!r) return notFound(c);
    return c.body(viewFrameHtml(r.view), 200, {
      'content-type': 'text/html; charset=utf-8', 'content-security-policy': VIEW_FRAME_CSP, 'x-content-type-options': 'nosniff',
      'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    });
  });

  /**
   * 箱に入れた画面に渡す記録（第54.6.1節）。宣言した表の、その人が見てよい記録だけ（新しい順に 1 つの表で 1,000 件まで）。
   * 項目の名前と種類も添える。会社のほかのデータ・ほかの拡張機能の表は渡さない。
   */
  app.get('/:ext/views/:view/data', async (c) => {
    const r = await resolveView(c);
    if (!r) return notFound(c);
    const tables: Record<string, unknown> = {};
    for (const key of r.view.tables) {
      const ref = refOf(r.entry, key);
      if (!ref) continue;
      const records: unknown[] = [];
      let total = 0;
      for (let offset = 0; offset < VIEW_LIMITS.records; offset += 500) {
        const page = await deps.extensionTables.search(r.tenantId, r.who, ref, { limit: Math.min(500, VIEW_LIMITS.records - offset), offset });
        total = page.total;
        records.push(...page.records.map((x) => ({ id: x.id, title: x.title, values: x.values, labels: x.labels, createdAt: x.createdAt, updatedAt: x.updatedAt })));
        if (page.records.length < 500) break;
      }
      tables[key] = {
        name: ref.table.name,
        fields: ref.table.fields.map((f) => ({ key: f.key, name: f.name, type: f.type, ...(f.choices ? { choices: f.choices } : {}) })),
        records, more: total > records.length,
      };
    }
    return c.json({ hash: r.view.hash, tables });
  });

  /**
   * 箱に入れた画面から頼まれた操作（第54.6.1節）。宣言した操作だけを、その人の表の操作（宣言の画面と同じ道）に直す。
   * 権限・項目の確かめ・決まり・記録はそのまま通る。削除は、画面が M2Office の画面で確かめてから呼ぶ。
   */
  app.post('/:ext/views/:view/actions/:action', async (c) => {
    const r = await resolveView(c);
    if (!r) return notFound(c);
    const action = r.view.actions.find((a) => a.key === c.req.param('action'));
    const ref = action ? refOf(r.entry, action.table) : null;
    if (!action || !ref) return c.json({ error: '宣言に無い操作です' }, 400);
    const body = await c.req.json<{ values?: unknown; recordId?: unknown }>().catch(() => ({}) as { values?: unknown; recordId?: unknown });
    const values = body.values && typeof body.values === 'object' && !Array.isArray(body.values) ? body.values as Record<string, unknown> : {};
    const recordId = typeof body.recordId === 'string' && body.recordId ? body.recordId : null;
    if (action.op !== 'create' && !recordId) return c.json({ error: '直す・削除する記録を指定してください' }, 400);
    const res = action.op === 'create' ? await deps.extensionTables.create(r.tenantId, r.who, ref, values)
      : action.op === 'update' ? await deps.extensionTables.update(r.tenantId, r.who, ref, recordId!, values)
        : await deps.extensionTables.setDeleted(r.tenantId, r.who, ref, recordId!, true);
    if (!res.ok) return c.json({ error: res.problems.join('\n'), problems: res.problems }, res.problems[0] === '記録が見つかりません' ? 404 : 400);
    return c.json({ ok: true, recordId: res.record.id, ...(res.notes ? { notes: res.notes } : {}) });
  });

  /**
   * 計算を動かす囲いの文書（第50.19.8節）。使える人だけが読める。
   * 画面は `<iframe sandbox="allow-scripts">` で開き、見出し（CSP）でも外と通信できなくする（不変則 I-7）。
   */
  app.get('/:ext/calcs/:calc/frame', async (c) => {
    const r = await resolveCalc(c);
    if (!r) return notFound(c);
    return c.body(calcFrameHtml(r.calc, r.entry.pkg.data ?? []), 200, {
      'content-type': 'text/html; charset=utf-8', 'content-security-policy': CALC_FRAME_CSP, 'x-content-type-options': 'nosniff',
      'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
    });
  });

  /**
   * 画面が見本を通した結果を残す（第50.19.8節、Q-396）。版と中身の指紋が、いまのものと同じときだけ残す。
   * 同じ中身の結果がもうあれば書き直さない。合わず、AI が作ったものなら、通るまでの流れの中で 2 回まで自動で直す（Q-412）。
   */
  app.post('/:ext/calcs/:calc/checks', async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await resolveCalc(c);
    if (!r) return notFound(c);
    const body = await c.req.json<{ version?: unknown; hash?: unknown; passed?: unknown; failures?: unknown }>().catch(() => ({}) as Record<string, unknown>);
    if (body.version !== r.entry.pkg.manifest.version || body.hash !== r.calc.hash) return c.json({ error: '計算が新しくなりました。開き直してください' }, 409);
    if (typeof body.passed !== 'boolean') return c.json({ error: 'passed を指定してください' }, 400);
    if ((r.calc.examples?.length ?? 0) === 0) return c.json({ error: 'この計算には見本がありません' }, 400);
    const failures = cleanFailures(body.failures, r.calc.examples!.length);
    if (!body.passed && failures.length === 0) return c.json({ error: '合わなかった見本を指定してください' }, 400);
    const extensionId = r.entry.pkg.manifest.id;
    const recorded = await deps.extensionCalcChecks.record(tenant.id, {
      extensionId, version: r.entry.pkg.manifest.version, calcKey: r.calc.key, hash: r.calc.hash, passed: body.passed, failures: body.passed ? [] : failures, checkedBy: user.id,
    });
    if (!recorded || body.passed) return c.json({ recorded });
    // 合わなかった。AI が作ったものなら直す（通るまでの流れの中で 2 回まで）。直せなければ作った人に知らせる
    const why = failures.map((f) => (f.error ? `見本 ${f.example}: ${f.error}` : `見本 ${f.example}: 期待 ${JSON.stringify(f.expect)}、計算の答え ${JSON.stringify(f.got ?? null)}`));
    const history = (await deps.extensionCalcChecks.list(tenant.id, extensionId)).filter((x) => x.calcKey === r.calc.key);
    const rec = (await deps.repo.listPrivateExtensions(tenant.id)).find((p) => p.extensionId === extensionId);
    const built = !!rec && isBuiltExtension(decodeFiles(rec.files));
    const llm = built && autoRevisionsSincePass(history) < 2 ? await deps.ai.llmFor(tenant.id).catch(() => undefined) : undefined;
    if (!llm) {
      if (rec) await deps.extensionBuilder.notifyCalcUnusable(tenant.id, extensionId, r.calc.name, why);
      return c.json({ recorded, revising: false });
    }
    await deps.extensionCalcChecks.markAutoRevised(tenant.id, extensionId, r.calc.key, r.calc.hash);
    // 直すのには時間がかかるので、待たずに返す（直した版は、次に開いた画面が見本を通す）
    void deps.extensionBuilder.reviseCalc(tenant.id, extensionId, r.calc.key, failures, llm)
      .then((res) => (res.ok ? undefined : deps.extensionBuilder.notifyCalcUnusable(tenant.id, extensionId, r.calc.name, [...why, `AI が直せませんでした: ${res.reason}`])))
      .catch((err: unknown) => deps.extensionBuilder.notifyCalcUnusable(tenant.id, extensionId, r.calc.name, [...why, `AI が直せませんでした: ${String((err as Error)?.message ?? err).slice(0, 200)}`]).catch(() => undefined));
    return c.json({ recorded, revising: true });
  });

  /** 前の版に戻す（戻した中身で新しい版を作る。第50.9節）。 */
  app.post('/:ext/rollback', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ version?: unknown }>().catch(() => ({}) as { version?: unknown });
    if (typeof body.version !== 'string' || !body.version) return c.json({ error: '戻す版を指定してください' }, 400);
    const llm = await deps.ai.llmFor(tenant.id).catch(() => undefined);
    const r = await deps.extensionBuilder.rollback(tenant.id, { userId: user.id, admin: user.roles.includes('admin') }, c.req.param('ext'), body.version, llm);
    return r.ok ? c.json(r) : c.json({ error: r.reason, problems: r.problems ?? [] }, 400);
  });

  app.get('/:ext/tables/:table/records', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    let filters: Record<string, unknown> = {};
    try {
      const raw = c.req.query('filters');
      if (raw) filters = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return c.json({ error: '絞り込みの形が読めません' }, 400);
    }
    const sortField = c.req.query('sort');
    const res = await deps.extensionTables.search(r.tenantId, r.who, r.ref, {
      ...(c.req.query('q') ? { text: c.req.query('q')! } : {}), filters,
      ...(sortField ? { sort: { field: sortField, dir: c.req.query('dir') === 'desc' ? 'desc' : 'asc' } } : {}),
      limit: Number(c.req.query('limit')) || 50, offset: Number(c.req.query('offset')) || 0,
      sums: (c.req.query('sums') ?? '').split(',').filter(Boolean), deleted: c.req.query('deleted') === '1',
    });
    return c.json(res);
  });

  /** 項目の値ごとの件数と合計（グラフ・かんばんの件数。第50.19.7節）。検索と絞り込みは一覧と同じに効く。 */
  app.get('/:ext/tables/:table/groups', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    let filters: Record<string, unknown> = {};
    try {
      const raw = c.req.query('filters');
      if (raw) filters = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return c.json({ error: '絞り込みの形が読めません' }, 400);
    }
    const group = c.req.query('group');
    if (!group) return c.json({ error: 'group（まとめる項目）を指定してください' }, 400);
    const sum = c.req.query('sum');
    const res = await deps.extensionTables.group(r.tenantId, r.who, r.ref, {
      group, ...(c.req.query('q') ? { text: c.req.query('q')! } : {}), filters,
      ...(c.req.query('by') === 'day' ? { by: 'day' as const } : {}), ...(sum ? { sum } : {}),
    });
    return c.json(res);
  });

  app.post('/:ext/tables/:table/records', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const body = await c.req.json<{ values?: Record<string, unknown> }>().catch(() => ({}) as { values?: Record<string, unknown> });
    const res = await deps.extensionTables.create(r.tenantId, r.who, r.ref, body.values ?? {});
    if (!res.ok) return c.json({ error: res.problems.join('\n'), problems: res.problems }, 400);
    const [view] = await deps.extensionTables.views(r.tenantId, r.who, r.ref, [res.record]);
    return c.json({ record: view, ...(res.notes ? { notes: res.notes } : {}) }, 201);
  });

  app.get('/:ext/tables/:table/records/:id', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const res = await deps.extensionTables.get(r.tenantId, r.who, r.ref, c.req.param('id'));
    return res ? c.json(res) : notFound(c);
  });

  app.patch('/:ext/tables/:table/records/:id', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const body = await c.req.json<{ values?: Record<string, unknown> }>().catch(() => ({}) as { values?: Record<string, unknown> });
    const res = await deps.extensionTables.update(r.tenantId, r.who, r.ref, c.req.param('id'), body.values ?? {});
    if (!res.ok) return c.json({ error: res.problems.join('\n'), problems: res.problems }, res.problems[0] === '記録が見つかりません' ? 404 : 400);
    const [view] = await deps.extensionTables.views(r.tenantId, r.who, r.ref, [res.record]);
    return c.json({ record: view, ...(res.notes ? { notes: res.notes } : {}) });
  });

  app.delete('/:ext/tables/:table/records/:id', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const res = await deps.extensionTables.setDeleted(r.tenantId, r.who, r.ref, c.req.param('id'), true);
    return res.ok ? c.json({ deleted: true }) : c.json({ error: res.problems.join('\n') }, 404);
  });

  app.post('/:ext/tables/:table/records/:id/restore', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const res = await deps.extensionTables.setDeleted(r.tenantId, r.who, r.ref, c.req.param('id'), false);
    return res.ok ? c.json({ restored: true }) : c.json({ error: res.problems.join('\n') }, 404);
  });

  app.get('/:ext/tables/:table/records/:id/history', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const changes = await deps.extensionTables.history(r.tenantId, r.who, r.ref, c.req.param('id'));
    if (!changes) return notFound(c);
    // 変えた人の名前を添える（決まりが変えたものは「決まり『{名前}』」。第50.6.3節）
    const users = await deps.repo.listUsers(r.tenantId);
    return c.json({
      changes: changes.map((h) => ({
        ...h, byName: h.by.startsWith('rule:') ? `決まり「${h.by.slice(5)}」` : users.find((u) => u.id === h.by)?.displayName ?? '（いない人）',
      })),
    });
  });

  /** 読んだ値（バーコード）で記録を引き、使えるボタンを添える（第50.5.1節）。 */
  app.get('/:ext/tables/:table/scan', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    if (!r.ref.table.fields.some((f) => f.type === 'barcode')) return c.json({ error: 'この表にはバーコードの項目がありません' }, 400);
    const code = (c.req.query('code') ?? '').slice(0, 200);
    return c.json({ hits: await scanRecords(deps.extensionTables, r.tenantId, r.who, r.ref, actionsOf(r.entry, r.ref.table.key), code) });
  });

  /** ボタンを押す（第50.5.1節）。その場で尋ねた項目の値を values に入れる。 */
  app.post('/:ext/tables/:table/records/:id/actions/:index', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const body = await c.req.json<{ values?: Record<string, unknown> }>().catch(() => ({}) as { values?: Record<string, unknown> });
    const res = await runMobileAction(deps.extensionTables, r.tenantId, r.who, r.ref, actionsOf(r.entry, r.ref.table.key), c.req.param('id'), Number(c.req.param('index')), body.values ?? {});
    if (!res.ok) return c.json({ error: res.problems.join('\n'), problems: res.problems }, 400);
    const table = r.ref.tables.find((t) => t.key === res.table)!;
    const [view] = await deps.extensionTables.views(r.tenantId, r.who, { ...r.ref, table }, [res.record]);
    return c.json({ table: res.table, record: view });
  });

  /** 一覧の検索と絞り込みの引数を読む。読めなければ `null`。 */
  const searchOf = (c: Context<AppEnv>): Pick<NonNullable<PrintRequest['search']>, 'text' | 'filters' | 'sort'> | null => {
    let filters: Record<string, unknown> = {};
    try {
      const raw = c.req.query('filters');
      if (raw) filters = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return null;
    }
    const sortField = c.req.query('sort');
    return {
      ...(c.req.query('q') ? { text: c.req.query('q')! } : {}), filters,
      ...(sortField ? { sort: { field: sortField, dir: c.req.query('dir') === 'desc' ? 'desc' as const : 'asc' as const } } : {}),
    };
  };

  /** 地図に並べる、位置のある記録（第50.19.9節）。`field` を省けば画面の地図の項目。 */
  app.get('/:ext/tables/:table/places', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const search = searchOf(c);
    if (!search) return c.json({ error: '絞り込みの形が読めません' }, 400);
    const field = c.req.query('field') ?? viewsFor(r.ref.table, r.entry.pkg.screens?.find((s) => s.table === r.ref.table.key)).map?.field;
    if (!field) return c.json({ error: 'この表には場所の項目がありません' }, 400);
    return c.json(await deps.extensionTables.places(r.tenantId, r.who, r.ref, field, { ...(search.text ? { text: search.text } : {}), filters: search.filters ?? {} }));
  });

  /**
   * 帳票を作って返す（第50.19.9節）。書体に無い字を置き換えたら、その字を見出しで返す（画面が知らせる）。
   */
  const sendPrint = async (c: Context<AppEnv>, r: NonNullable<Awaited<ReturnType<typeof resolve>>>, req: PrintRequest) => {
    const declared = r.entry.pkg.screens?.find((s) => s.table === r.ref.table.key);
    const plan = printFor(r.ref.table, declared);
    if (!plan) return c.json({ error: 'この表では帳票を出しません' }, 404);
    const screen = screenFor(r.ref.table, declared);
    const settings = await deps.repo.getTenantSettings(r.tenantId);
    const res = await printTable(deps.extensionTables, r.tenantId, r.who, r.ref, req, {
      plan, columns: screen.list.columns, sums: screen.list.sums, company: settings.company.legalName,
    });
    if (!res.ok) return c.json({ error: res.problem }, res.problem === '記録が見つかりません' ? 404 : 400);
    return c.body(res.bytes as unknown as ArrayBuffer, 200, {
      'content-type': 'application/pdf',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(res.name)}`,
      'cache-control': 'no-store',
      ...(res.missing.length > 0 ? { 'x-m2o-replaced-characters': encodeURIComponent(res.missing.join('')) } : {}),
    });
  };

  app.get('/:ext/tables/:table/records/:id/print.pdf', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    return sendPrint(c, r, { kind: 'record', id: c.req.param('id') });
  });

  app.get('/:ext/tables/:table/print.pdf', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const kind = c.req.query('kind');
    if (kind !== 'list' && kind !== 'labels') return c.json({ error: 'kind に list か labels を指定してください' }, 400);
    const search = searchOf(c);
    if (!search) return c.json({ error: '絞り込みの形が読めません' }, 400);
    return sendPrint(c, r, { kind, search });
  });

  /** 表計算のファイル（CSV・Excel）から取り込む。列は AI が項目に当てる（第50.4.3節）。 */
  app.post('/:ext/tables/:table/import', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const f = form['file'];
    if (!(f instanceof File)) return c.json({ error: 'ファイルを選んでください' }, 400);
    if (f.size > IMPORT_MAX_BYTES) return c.json({ error: 'ファイルが大きすぎます（5 MB まで）' }, 413);
    const bytes = new Uint8Array(await f.arrayBuffer());
    const kind = (bytes[0] === 0x50 && bytes[1] === 0x4b) || /\.xlsx$/i.test(f.name) ? 'xlsx' : 'csv';
    let rows;
    try {
      rows = (await readSheet(bytes, kind, { maxRows: IMPORT_MAX_ROWS })).rows;
    } catch {
      return c.json({ error: '表として読めませんでした（CSV か Excel のファイルを選んでください）' }, 400);
    }
    if (rows.length < 2) return c.json({ error: '見出しの行と、記録の行が要ります' }, 400);
    const llm = await deps.ai.llmFor(r.tenantId).catch(() => undefined);
    return c.json(await importRows(deps.extensionTables, r.tenantId, r.who, r.ref, rows, llm));
  });

  /** 見える範囲の記録を書き出す（CSV・Excel）。データは削除の前にいつでも書き出せる（Q-394）。 */
  app.get('/:ext/tables/:table/export', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const format = c.req.query('format') === 'xlsx' ? 'xlsx' : 'csv';
    const [header = [], ...rows] = await exportRows(deps.extensionTables, r.tenantId, r.who, r.ref);
    const bytes = await renderSheet(r.ref.table.name, header.map(String), rows, format);
    await deps.repo.appendAudit({
      id: crypto.randomUUID(), tenantId: r.tenantId, actorType: 'user', actorId: r.who.userId, action: 'extension.records.export',
      targetType: 'extension-table', targetId: `${r.ref.extensionId}/${r.ref.table.key}`, detail: { rows: rows.length, format }, occurredAt: new Date().toISOString(),
    });
    c.header('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    c.header('Content-Disposition', `attachment; filename="${encodeURIComponent(r.ref.table.key)}-${new Date().toISOString().slice(0, 10)}.${format}"`);
    return c.body(bytes as unknown as ArrayBuffer);
  });

  return app;
}
