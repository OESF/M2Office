/**
 * @file 会社ごとの拡張機能の見え方をまとめる。公式の配布元と、その会社が取り込んだファイルを合わせる。
 *
 * 会社で使えるのは、公式の業務エージェントと、**導入済み・有効・再同意が不要**な拡張機能の業務エージェント（仕様書 第12.10.4節）。
 * ツールは、内蔵のツールと**会社の接続**（コネクタ。MCP）のツールである（第12.11.0節、ADR-0037）。
 * 拡張機能に同梱した接続は、導入したときに会社の接続として登録する。
 * ファイルから取り込んだ拡張機能（自社専用）は、取り込んだ会社にだけ見える（第12.10.3節）。
 *
 * @see 仕様書 第12.10節 持ち運べる拡張機能
 */

import { randomUUID } from 'node:crypto';
import { withTemplateEffect } from '../effect/works.js';
import { missingSettings } from './settings.js';
import { toRoleFiles } from './skill.js';
import { RISK_ORDER, SITE_UPDATES_EXTENSION_ID, isCrewIcon, routeText, type AgentDefinition, type CrewGuide, type RiskLevel, type TenantSettings } from '@m2office/shared';
import type { InstalledExtension, PrivateExtensionSource, Repository, TenantConnection } from '../repository/types.js';
import type { ToolRegistry } from '../tools/registry.js';
import type { McpClient, McpToolInfo } from '../connectors/mcp.js';
import { silentLogger, type Logger } from '../log/logger.js';
import { connectorToolName, connectorTools, type ConnectionAuthProvider, type ConnectorDeclaration } from './connectors.js';
import { SITE_CONNECTION_AGENT_PREFIX, connectionAgent, siteConnectionAgentId } from '../connectors/connection-agent.js';
import { loadExtensionFiles, type ExtensionFiles, type ExtensionPackage } from './loader.js';
import { REQUIRED_CONNECTION_LABELS, REQUIRABLE_CONNECTIONS, hasConnection, type ExtensionRequires, type RequiredConnection } from './requires.js';
import { CARDS_PACKAGE } from '../cards/agents.js';
import { INVENTORY_PACKAGE } from '../inventory/agents.js';
import { HR_PACKAGE } from '../hr/package.js';
import { SIGNAGE_PACKAGE } from '../signage/package.js';
import { WEB_COLUMNS_PACKAGE } from '../columns/agents.js';
import { INQUIRIES_PACKAGE } from '../inquiries/agents.js';
import { COMPETITORS_PACKAGE } from '../competitors/agents.js';
import { ANNOUNCEMENTS_PACKAGE } from '../announcements/agents.js';
import { WEB_REVIEW_PACKAGE } from '../web-review/agents.js';
import { CONTRACTS_PACKAGE } from '../contracts/agents.js';
import { SALES_DOCS_PACKAGE } from '../sales-docs/agents.js';
import { RESERVATIONS_PACKAGE } from '../reservations/package.js';
import { SUBSIDIES_PACKAGE } from '../subsidies/agents.js';
import { DECISIONS_PACKAGE } from '../decisions/agents.js';
import { MEMBERS_PACKAGE } from '../members/agents.js';
import { PRINT_DESIGNS_PACKAGE } from '../print-designs/agents.js';
import { MEDIA_STUDIO_PACKAGE } from '../media-studio/agents.js';
import { LIBRARY_PACKAGE } from '../library/agents.js';
import { RECEPTION_PACKAGE } from '../reception/agents.js';
import { EXPENSES_PACKAGE } from '../expenses/agents.js';
import { ACCOUNTING_PACKAGE, SOLE_ACCOUNTING_PACKAGE } from '../accounting/agents.js';
import { CRM_PACKAGE } from '../crm/agents.js';
import { PROJECTS_PACKAGE } from '../projects/agents.js';
import { SITE_UPDATES_PACKAGE } from '../site-updates/agents.js';
import { tableTools } from '../extension-tables/tools.js';

/**
 * 内蔵の拡張（第12.13節）と、入り切りを持つ会社の設定の区分。導入の手順は無く、この区分の `enabled` だけで決まる。
 *
 * @remarks 名刺管理は既定で入、在庫管理と人事・給与とサイネージとコラムの作成と問い合わせの記録と競合の分析とお知らせの作成と Webの分析と契約の管理と販売の書類と受注と予約と補助金・助成金の案内と会員とポイントと資料とサイトの更新と受付は既定で切り（第45.2節・第27.2節・第29.2節・第30.2節・第31.2節・第32.18.1節・第33.2節・第34.2節・第35.2節・第36.2節）
 */
export const BUILTIN_EXTENSIONS: {
  pkg: ExtensionPackage; section: BuiltinSection;
  /** 評価のためのベータ版。どの会社でも使えるが、体験版の会社にははじめから入れない（第58.28節） */ beta?: true;
  /** 同じ区分を使う拡張のうち、この事業の形態の会社でだけ入っているとみなすもの（会計と個人事業会計。第61.3節） */ form?: 'corporation' | 'sole';
}[] = [
  { pkg: CARDS_PACKAGE, section: 'cards' },
  { pkg: INVENTORY_PACKAGE, section: 'inventory' },
  { pkg: HR_PACKAGE, section: 'hr' },
  { pkg: SIGNAGE_PACKAGE, section: 'signage' },
  { pkg: WEB_COLUMNS_PACKAGE, section: 'webColumns' },
  { pkg: INQUIRIES_PACKAGE, section: 'inquiries' },
  { pkg: COMPETITORS_PACKAGE, section: 'competitors' },
  { pkg: ANNOUNCEMENTS_PACKAGE, section: 'announcements' },
  { pkg: WEB_REVIEW_PACKAGE, section: 'webReview' },
  { pkg: CONTRACTS_PACKAGE, section: 'contracts' },
  { pkg: SALES_DOCS_PACKAGE, section: 'salesDocs' },
  { pkg: RESERVATIONS_PACKAGE, section: 'reservations' },
  { pkg: SUBSIDIES_PACKAGE, section: 'subsidies' },
  { pkg: DECISIONS_PACKAGE, section: 'decisions' },
  { pkg: MEMBERS_PACKAGE, section: 'members' },
  { pkg: PRINT_DESIGNS_PACKAGE, section: 'printDesigns' },
  { pkg: MEDIA_STUDIO_PACKAGE, section: 'mediaStudio' },
  { pkg: LIBRARY_PACKAGE, section: 'library' },
  { pkg: SITE_UPDATES_PACKAGE, section: 'siteUpdates' },
  { pkg: RECEPTION_PACKAGE, section: 'reception' },
  { pkg: EXPENSES_PACKAGE, section: 'expenses' },
  // 第58.15節の条件がそろうまでは、評価のためのベータ版
  { pkg: ACCOUNTING_PACKAGE, section: 'accounting', beta: true, form: 'corporation' },
  // 個人事業会計は、会計と同じ設定と帳簿を使い、会社の事業の形態で分かれる（第61.3節、ADR-0194）
  { pkg: SOLE_ACCOUNTING_PACKAGE, section: 'accounting', beta: true, form: 'sole' },
  { pkg: CRM_PACKAGE, section: 'crm' },
  { pkg: PROJECTS_PACKAGE, section: 'projects' },
];

/** その会社で、その内蔵の拡張が入っているか。会計と個人事業会計は、入り切りに加えて事業の形態で分かれる（第61.3節）。 */
export function builtinOn(settings: TenantSettings, b: Pick<(typeof BUILTIN_EXTENSIONS)[number], 'section' | 'form'>): boolean {
  return settings[b.section].enabled === true && (!b.form || settings.company.businessForm === b.form);
}

/** その会社で切っている内蔵の拡張の ID。 */
export function disabledBuiltinIds(settings: TenantSettings): string[] {
  return BUILTIN_EXTENSIONS.filter((b) => !builtinOn(settings, b)).map((b) => b.pkg.manifest.id);
}

/** 内蔵の拡張の入り切りを持つ会社の設定の区分。 */
export type BuiltinSection = 'cards' | 'inventory' | 'hr' | 'signage' | 'webColumns' | 'inquiries' | 'competitors' | 'announcements' | 'webReview' | 'contracts' | 'salesDocs' | 'reservations' | 'subsidies' | 'decisions' | 'members' | 'printDesigns' | 'mediaStudio' | 'library' | 'siteUpdates' | 'reception' | 'expenses' | 'accounting' | 'crm' | 'projects';

/** 内蔵の拡張なら、入り切りを持つ会社の設定の区分を返す。 */
export function builtinSection(extensionId: string): BuiltinSection | null {
  return BUILTIN_EXTENSIONS.find((b) => b.pkg.manifest.id === extensionId)?.section ?? null;
}

/**
 * クルーの要るもの（運営が組み込んだ拡張機能と会社の接続）のうち、この会社に無いもの（仕様書 第54.4.6節）。
 *
 * @returns 管理者に見せる名前（「サイトの更新（拡張機能）」「WordPress（更新サイト）の接続」など）。満たしていれば空
 */
export function unmetRequirements(requires: ExtensionRequires | undefined, settings: TenantSettings): string[] {
  const out: string[] = [];
  for (const id of requires?.businesses ?? []) {
    const b = BUILTIN_EXTENSIONS.find((x) => x.pkg.manifest.id === id);
    if (!b) out.push(`この M2Office に無い拡張機能（${id}）`);
    // 会計の道具は、個人事業会計でも同じに動く。会計を前提にするクルーは、どちらの会計でも使える（第61.3節）
    else if (!(b.form === 'corporation' ? settings[b.section].enabled : builtinOn(settings, b))) out.push(`${b.pkg.manifest.name}（拡張機能）`);
  }
  for (const kind of requires?.connections ?? []) {
    if (!(REQUIRABLE_CONNECTIONS as readonly string[]).includes(kind)) out.push(`この M2Office に無い接続（${kind}）`);
    else if (!hasConnection(settings, kind)) out.push(REQUIRED_CONNECTION_LABELS[kind as RequiredConnection]);
  }
  return out;
}

/** 会社から見た拡張機能 1 つ分。 */
export interface ExtensionEntry {
  pkg: ExtensionPackage;
  /** 公式の配布元か、その会社がファイルから取り込んだもの（自社専用）か、中核に組み込んだ内蔵の拡張（第12.13節）か。 */
  origin: 'official' | 'private' | 'builtin';
  /** 導入の記録。未導入なら `null`。 */
  installed: InstalledExtension | null;
  /** 導入したときより権限が増えている。スイッチを入れる前に再同意が要る（第12.6節）。 */
  needsReconsent: boolean;
  /** その会社で使える（導入済み・有効・再同意が不要・要るものがそろっている）。 */
  active: boolean;
  /** 要るもの（内蔵の業務と会社の接続）のうち、この会社に無いもの（第54.4.6節）。内蔵の拡張は空。 */
  unmet: string[];
  /** コミュニティの配布元から入れたものなら、その出どころ（第54.7.2節）。 */
  community?: PrivateExtensionSource;
  /**
   * 会社の呼び名があるときの、クルーのファイルの名前（第54.8.2節）。
   *
   * @remarks 呼び名があると `pkg.manifest.name` は呼び名になる（画面・秘書・知らせはそのまま呼び名を使う）。
   * クルーのファイルに書き戻すとき（直す・写す・コミュニティに公開する）は {@link withOriginalName} で元の名前に戻す
   */
  originalName?: string;
  /**
   * 会社で選んだアイコン（線のアイコンの名前。第54.8.3節）。頼まれて変えたものと、アイコンの無いクルーに AI が選んだもの。
   *
   * @remarks クルーのファイルのアイコン（`icon.png`・`m2office-icon`）より先に出す。クルーのファイルには書かない
   */
  companyIcon?: string;
  /** AI が、いまの中身の使い方をもう見たか（足りていると見たときも真。第6.10.5.2節）。 */
  guideFresh?: boolean;
}

/**
 * AI が書いた使い方が、いまの中身から書いたものか（第6.10.5.2節）。版が違うか、書いた後に取り込み直していれば古い。
 *
 * @param importedAt いまの中身を取り込んだ日時
 */
export function isFreshGuide(guide: CrewGuide | null | undefined, version: string, importedAt: string | Date): boolean {
  return !!guide?.madeAt && guide.version === version && new Date(guide.madeAt).getTime() >= new Date(importedAt).getTime();
}

/**
 * 呼び名を外し、クルーのファイルの名前に戻した拡張機能（第54.8.2節）。
 *
 * @remarks 呼び名は会社のもので、クルーのファイル・書き出したファイル・コミュニティに公開する形には入れない
 */
export function withOriginalName<T extends { pkg: ExtensionPackage; originalName?: string }>(entry: T): T {
  if (!entry.originalName) return entry;
  const { originalName, ...rest } = entry;
  return { ...rest, pkg: { ...entry.pkg, manifest: { ...entry.pkg.manifest, name: originalName } } } as T;
}

/** 呼び名と元の名前を並べた、秘書や AI に見せるクルーの名前（呼び名が無ければ名前だけ）。 */
export function crewLabel(entry: { pkg: ExtensionPackage; originalName?: string }): string {
  return entry.originalName ? `${entry.pkg.manifest.name}（元の名前「${entry.originalName}」）` : entry.pkg.manifest.name;
}

/** 会社から見た拡張機能の全体。 */
export interface TenantExtensions {
  entries: ExtensionEntry[];
  /** その会社で使える業務エージェント（公式と、使える拡張機能）。 */
  agents: AgentDefinition[];
  /** 名前を引くための、知っているすべての業務エージェント（使えないものを含む）。 */
  allAgents: AgentDefinition[];
  /** その会社で使えるツール（内蔵と、使える拡張機能のコネクタのツール）。 */
  registry: ToolRegistry;
  /** ID と版で業務エージェントを引く。使えるかどうかは {@link isAvailable} で確かめる。 */
  resolve(agentId: string, version: number): AgentDefinition | undefined;
  isAvailable(agentId: string): boolean;
  /** 業務エージェントがどの拡張機能のものか。公式なら `null`。 */
  entryOf(agentId: string): ExtensionEntry | null;
  /** 管理者が個別に止めたコネクタのツール（`<コネクタの ID>.<ツールの名前>`。第6.6.3.1節）。 */
  disabledTools: Set<string>;
  /** 会社の接続（第12.11.0節）。 */
  connections: TenantConnection[];
  /**
   * その業務が使うツールのうち、この会社に無いもの（会社の接続が登録されていないツール。第12.11.0節）。
   *
   * @remarks 1 つでもあれば、その業務は使えない（「接続が要ります」）
   */
  missingToolsOf(def: AgentDefinition): string[];
}

/**
 * 会社のサイト（REST API の WordPress）を直す業務の ID の頭（第47.6節）。
 *
 * @remarks コラムの作成とお知らせの作成は入れるサイトを設定で決めるので、ここには入れない（第 0.589.0 版）
 */
const SITE_AGENT_PREFIXES = ['site-updates:'];

/** サイトの URL の名前の部分（読めなければそのまま）。 */
function siteHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/**
 * 秘書の調べもの（第10.11.4節）の ID。会社の接続の**読むだけのツール**を足して使わせる（第12.11.0節）。
 */
const CONNECTION_READER_IDS = new Set(['secretary-lookup']);

/**
 * その業務エージェントが、止められたツールを使うか（仕様書 第6.6.3.1節）。
 *
 * @remarks
 * 業務の定義はツールを名前で指しており、1 つ欠けると最後まで進めない。
 * そのため、1 つでも止まっていれば、その業務は使えないものとして扱う。
 */
export function blockedByDisabledTool(def: AgentDefinition, disabled: ReadonlySet<string>): boolean {
  return def.tools.some((name) => disabled.has(name));
}

/** 導入の同意で記録する権限（仕様書 第12.10.5節、第12.11.2節）。 */
export interface ConsentSnapshot {
  tools: string[];
  max_risk_level: RiskLevel;
  connectors: { id: string; url: string; auth: string; tools: { name: string; risk: RiskLevel }[] }[];
  /**
   * 社外の人のメールも受けるメールの窓口の鍵（`"external": true`。第54.5.3節）。受け取りの連絡を自動で返すので、同意に含める。
   * 無ければ省く（社外の人を受けない拡張機能の、これまでの同意をそのまま通すため）。
   */
  external_mail?: string[];
}

export interface ExtensionHubDeps {
  repo: Repository;
  /** 内蔵のツールの登録簿。 */
  registry: ToolRegistry;
  /** 公式の業務エージェント。 */
  official: AgentDefinition[];
  /** 公式の配布元から読み込んだ拡張機能。 */
  packages: ExtensionPackage[];
  /** 公式の配布元のひな形（`extensions/templates/`。AI が作るときに写して直す出発点。第50.19.10節）。 */
  templates?: ExtensionPackage[];
  /** コネクタの MCP サーバへの接続口。省略するとコネクタのツールは「接続されていません」を返す。 */
  mcp?: McpClient;
  /**
   * 認証の要る接続の認可を用意する口（仕様書 第12.11.6.4節）。無ければ、認証の要る接続のツールは「準備がありません」を返す
   */
  connectionAuth?: ConnectionAuthProvider;
  logger?: Logger;
}

/** 引数の定義を問い合わせ直すまでの時間。 */
const ARGS_RETRY_MS = 10 * 60_000;

export class ExtensionHub {
  private readonly log: Logger;

  constructor(private readonly deps: ExtensionHubDeps) {
    this.log = deps.logger ?? silentLogger;
  }

  /** 公式の配布元の拡張機能。 */
  officialPackages(): ExtensionPackage[] {
    return this.deps.packages;
  }

  /**
   * 公式の配布元のひな形（第50.19.10節、Q-416）。会社に入れるものではなく、AI が作るとき・管理者が選んだときに写す出発点。
   */
  templatePackages(): ExtensionPackage[] {
    return this.deps.templates ?? [];
  }

  /**
   * クルーのアイコンの名前（画面の線のアイコン。仕様書 第54.8.3節）。
   *
   * @remarks
   * ロールの `m2office-icon` を先に、無ければ写しの元（公式のひな形・公式のクルー）のものを借りる。
   * ひな形の版が上がっても写したクルーは変えないが（第50.19.10節）、アイコンは見た目だけなので元のものを出す。
   * `icon.png` を持つクルーは、画面がそちらを先に出す
   * @returns 名前。どれも無ければ `null`（画面は名前の頭の 1 文字を出す）
   */
  iconNameOf(pkg: ExtensionPackage): string | null {
    if (pkg.manifest.icon_name) return pkg.manifest.icon_name;
    const from = pkg.manifest.copied_from?.id;
    if (!from) return null;
    const upstream = [...this.templatePackages(), ...this.officialPackages()].find((p) => p.manifest.id === from);
    return upstream?.manifest.icon_name ?? null;
  }

  /** 公式の業務エージェントと、公式の配布元の拡張機能の業務エージェント（見本の応答を引くなどに使う）。 */
  officialAgents(): AgentDefinition[] {
    return [...this.deps.official, ...this.deps.packages.flatMap((p) => p.agents)];
  }

  /**
   * 会社から見た拡張機能の全体を組み立てる。
   *
   * @remarks
   * テナント境界: 自社専用の拡張機能と導入の記録は、その会社の分だけを読む（不変則 I-2）。
   * 取り込んだファイルは読み込むたびに検証し直す。通らなくなったものは使わない。
   */
  async forTenant(tenantId: string): Promise<TenantExtensions> {
    const { repo, registry, official, mcp, connectionAuth } = this.deps;
    const [installed, privates, disabledRows, settings] = await Promise.all([
      repo.listInstalledExtensions(tenantId), repo.listPrivateExtensions(tenantId),
      repo.listDisabledConnectorTools(tenantId), repo.getTenantSettings(tenantId),
    ]);
    const disabledTools = new Set(disabledRows.map((d) => connectorToolName(d.connectorId, d.toolName)));
    const packages: { pkg: ExtensionPackage; origin: 'official' | 'private'; community?: PrivateExtensionSource; importedAt?: string }[] =
      this.deps.packages.map((pkg) => ({ pkg, origin: 'official' }));
    const takenAgents = new Set(this.officialAgents().map((a) => a.id));
    for (const rec of privates) {
      if (this.deps.packages.some((p) => p.manifest.id === rec.extensionId)) continue;
      // 接続の ID は拡張機能どうしで重なってよい（同じ会社の接続を使う。第12.11.0節）
      const { pkg, problems } = loadExtensionFiles(decodeFiles(rec.files), registry, { takenAgents });
      if (!pkg || problems.length > 0) {
        this.log.warn('取り込んだ拡張機能が検証を通りません', { tenantId, extensionId: rec.extensionId, problems });
        continue;
      }
      for (const a of pkg.agents) takenAgents.add(a.id);
      // 会社やコミュニティの拡張機能の点検の観点（REVIEW.md）は、段 4（開発キット）までは効かせない（第55.13.1節、Q-487）
      const own = { ...pkg, agents: pkg.agents.map(withoutReview) };
      packages.push({ pkg: own, origin: 'private', importedAt: rec.importedAt, ...(rec.source?.kind === 'community' ? { community: rec.source } : {}) });
    }

    const entries: ExtensionEntry[] = packages.map(({ pkg: filed, origin, community, importedAt }) => {
      const rec = installed.find((i) => i.extensionId === filed.manifest.id) ?? null;
      // 会社の呼び名（第54.8.2節）。メニュー・管理者ページ・秘書・知らせは呼び名を使い、元の名前は originalName に残す
      const alias = rec?.displayName?.trim() && rec.displayName.trim() !== filed.manifest.name ? rec.displayName.trim() : null;
      const named = alias ? { ...filed, manifest: { ...filed.manifest, name: alias } } : filed;
      // 説明の足りないクルーに AI が書いた使い方（第6.10.5.2節）。いまの中身から書いたものだけを出す
      const guideFresh = importedAt !== undefined && isFreshGuide(rec?.guide, filed.manifest.version, importedAt);
      const guide = guideFresh && !rec?.guide?.hidden ? rec?.guide?.text : '';
      const pkg = guide ? { ...named, agents: named.agents.map((a) => (a.help ? { ...a, help: { ...a.help, aiBody: guide } } : a)) } : named;
      const needsReconsent = rec !== null && !covers(rec.consentedPermissions, consentSnapshot(pkg));
      // 要るもの（第54.4.6節）。入れた後に業務を切った・接続を外したら、使えないものにする（表のデータは消さない）
      const unmet = [
        ...unmetRequirements(pkg.manifest.requires, settings),
        // 必須の会社ごとの設定が空なら、入るまで動かさない（第54.7.1節）
        ...(rec ? missingSettings(pkg.settings ?? [], settings.extensionSettings[pkg.manifest.id]).map((n) => `会社の設定（${n}）`) : []),
      ];
      return {
        pkg, origin, installed: rec, needsReconsent, unmet, active: rec !== null && rec.enabled && !needsReconsent && unmet.length === 0,
        ...(community ? { community } : {}), ...(alias ? { originalName: filed.manifest.name } : {}),
        ...(isCrewIcon(rec?.iconName) ? { companyIcon: rec.iconName } : {}), ...(guideFresh ? { guideFresh } : {}),
      };
    });
    // 内蔵の拡張（名刺管理・在庫管理・人事・給与・サイネージ。第12.13節）。導入の手順は無く、会社の設定の入り切りだけで決まる
    for (const b of BUILTIN_EXTENSIONS) {
      const { pkg } = b;
      const enabled = builtinOn(settings, b);
      entries.push({
        pkg, origin: 'builtin', needsReconsent: false, active: enabled, unmet: [],
        installed: {
          tenantId, extensionId: pkg.manifest.id, version: pkg.manifest.version,
          consentedPermissions: { tools: pkg.manifest.permissions.tools, max_risk_level: pkg.manifest.permissions.max_risk_level },
          installedBy: 'system', installedAt: '', enabled,
        },
      });
    }
    const active = entries.filter((e) => e.active);
    // 導入済みの拡張機能が同梱する接続で、まだ会社に無いものを登録する（第 0.132.0 版より前に導入した会社のため）
    let connections = await repo.listConnections(tenantId);
    const missing = active.flatMap((e) => e.pkg.connectors.map((c) => ({ c, e }))).filter(({ c }) => !connections.some((x) => x.id === c.id));
    if (missing.length > 0) {
      for (const { c, e } of missing) await repo.saveConnection(bundledConnection(tenantId, c, e.pkg.manifest.id, e.installed?.installedBy ?? 'system'));
      connections = await repo.listConnections(tenantId);
    }
    // 止めたツールは、その会社のツールの一覧から外す。業務からも接続の確認からも見えない
    // 使える拡張機能の表の道具（第50.7節）。同じ拡張機能のスキルだけが allowed-tools に書いて使う
    // 道具の説明には呼び名と元の名前を並べ、秘書がどちらで頼まれても分かるようにする（第54.8.2節）
    const ownTableTools = active.flatMap((e) => (e.pkg.tables?.length ? tableTools(e.pkg.manifest.id, e.pkg.manifest.name, e.pkg.tables, e.pkg.rules, e.pkg.data, e.pkg.screens, crewLabel(e)) : []));
    const tenantRegistry = registry.extend([
      ...connections.flatMap((c) => connectorTools(c, mcp, connectionAuth)).filter((t) => !disabledTools.has(t.name)),
      ...ownTableTools,
    ]);
    // 読むだけとして使う会社の接続の道具（第54.4.7節）は、会社で危険度が「読む」のときだけ使える（承認の段を置いていないため）
    const missingToolsOf = (def: AgentDefinition) => def.tools.filter((name) => {
      const t = tenantRegistry.get(name);
      return !t || (def.connectionReads?.includes(name) === true && t.risk !== 'read');
    });
    // 秘書の調べものは、会社の接続の読むだけのツールを使える（第12.11.0節）
    // 見直しの道具（予定の中身を返す。第47.4.1節）は、準備と組で使うものなので渡さない
    const readTools = connections.flatMap((c) => connectorTools(c)).filter((t) => t.risk === 'read' && t.connection?.role !== 'review' && tenantRegistry.get(t.name)).map((t) => t.name);
    // 名刺管理を使う会社では、秘書の調べものが名刺を探せる（第27.9節）。利用範囲はツールを呼ぶときに確かめる
    if (settings.cards.enabled) readTools.push('contacts.search', 'contacts.get', 'contacts.changes');
    // 在庫管理を使う会社では、秘書の調べものが在庫と入出庫の記録を探せる（第29.15節）
    if (settings.inventory.enabled) readTools.push('inventory.search', 'inventory.history');
    const withReaders = (a: AgentDefinition) => (CONNECTION_READER_IDS.has(a.id) && readTools.length > 0
      ? { ...a, tools: [...new Set([...a.tools, ...readTools])] } : a);
    // 会社の接続ごとに、その接続の道具を使う汎用の業務（第47.7節）。説明と役割を管理者が見た接続だけ
    const enabledConnectionTools = new Set(connections.flatMap((c) => c.tools.map((t) => connectorToolName(c.id, t.name))).filter((n) => tenantRegistry.get(n)));
    // 会社のサイトを扱う接続は、サイトの更新の付属の業務にする（サイトの更新を入れている会社だけ。第47.7節）。ほかの接続は汎用の業務
    const siteUpdatesOn = active.some((e) => e.pkg.manifest.id === SITE_UPDATES_EXTENSION_ID);
    const connectionAgents = connections
      .filter((c) => !c.profile?.site || siteUpdatesOn)
      .map((c) => connectionAgent(c, enabledConnectionTools, { site: c.profile?.site === true }))
      .filter((a): a is AgentDefinition => a !== null);
    // サイトが 2 つ以上あれば（REST API の WordPress と MCP のサイト）、サイトを使う業務の説明にどのサイトかを添える。
    // 秘書が頼みと話の流れから対象のサイトを選べるように（第47.6節）
    const restSite = settings.webColumns.wordpress?.siteUrl ?? null;
    const hasMcpSite = connections.some((c) => c.profile?.site && connectionAgents.some((a) => a.id === siteConnectionAgentId(c.id)));
    const withSite = (a: AgentDefinition) => (restSite && hasMcpSite && SITE_AGENT_PREFIXES.some((p) => a.id.startsWith(p)) && !a.id.startsWith(SITE_CONNECTION_AGENT_PREFIX)
      ? {
        ...a, routeHint: `${a.routeHint ?? a.description} 入れ先・直す先は、REST API でつないだ会社のサイト（${siteHost(restSite)}）。`,
        // 承認の画面の 1 行目に、どのサイトかを出す（取り違えに気づけるように）。お知らせの作成は LINE やメールも承認するので、サイトの更新だけ
        ...(a.id.startsWith('site-updates:') ? { steps: a.steps.map((s) => (s.type === 'approval' ? { ...s, present: `「${siteHost(restSite)}」のサイト: ${s.present}` } : s)) } : {}),
      } : a);
    // 表を持つクルーの説明に、表の名前を添える（第10.7.4.2節）。1 文の説明に無い表への頼みも、秘書が選べるように
    const withTables = (a: AgentDefinition, tables: { name: string }[] | undefined) => (tables?.length
      ? { ...a, routeHint: `${routeText(a)}。記録する表: ${tables.map((t) => t.name).join('・')}` } : a);
    const allAgents = [...official, ...entries.flatMap((e) => e.pkg.agents.map((a) => withTables(withTemplateEffect(a, e.pkg.manifest.copied_from?.id), e.pkg.tables))), ...connectionAgents].map(withReaders).map(withSite);
    // 止めたツール・会社に無い接続のツールを使う業務は、メニュー・秘書・定時実行・API から消す（第6.6.3.1節・第12.11.0節）
    const activeIds = new Set([...official.map((a) => a.id), ...active.flatMap((e) => e.pkg.agents.map((a) => a.id)), ...connectionAgents.map((a) => a.id)]);
    const agents = allAgents.filter((a) => activeIds.has(a.id) && !blockedByDisabledTool(a, disabledTools) && missingToolsOf(a).length === 0);
    const entryOf = (agentId: string) => {
      if (!agentId.includes(':')) return null;
      const extId = agentId.slice(0, agentId.indexOf(':'));
      return entries.find((e) => e.pkg.manifest.id === extId) ?? null;
    };
    return {
      entries, agents, allAgents, registry: tenantRegistry, disabledTools, connections, missingToolsOf,
      resolve: (agentId, version) => allAgents.find((a) => a.id === agentId && a.version === version),
      isAvailable: (agentId) => agents.some((a) => a.id === agentId),
      entryOf,
    };
  }

  /**
   * コネクタの接続を確かめる（仕様書 第12.11.3節「接続の確認」）。
   *
   * @returns 宣言したツールごとに、MCP サーバが提供しているか。接続できなければ理由
   */
  async checkConnector(c: ConnectorDeclaration, headers?: Record<string, string>): Promise<
    { ok: true; tools: { name: string; provided: boolean }[] } | { ok: false; error: string }
  > {
    if (!this.deps.mcp) return { ok: false, error: '外部のサービスへの接続口が用意されていません' };
    const res = await this.deps.mcp.listTools(c.url, headers);
    if (!res.ok) return res;
    return { ok: true, tools: c.tools.map((t) => ({ name: t.name, provided: res.tools.some((x) => x.name === t.name) })) };
  }

  /**
   * MCP サーバにツールの一覧を問い合わせる（会社の接続を登録するとき。仕様書 第12.11.0節）。
   *
   * @returns ツールの一覧（名前・説明・読むだけの目印）。接続できなければ理由
   */
  async listMcpTools(url: string, headers?: Record<string, string>): ReturnType<McpClient['listTools']> {
    if (!this.deps.mcp) return { ok: false, error: '外部のサービスへの接続口が用意されていません' };
    return this.deps.mcp.listTools(url, headers);
  }

  /**
   * MCP サーバのツールを 1 つ呼ぶ（読む道具だけに使う。サイトの情報を読むときなど。仕様書 第47.3節）。
   *
   * @remarks 危険度: read（呼ぶ側が読む道具だけを渡す）
   */
  async callMcpTool(url: string, name: string, args: Record<string, unknown>, headers?: Record<string, string>): ReturnType<McpClient['callTool']> {
    if (!this.deps.mcp) return { ok: false, error: '外部のサービスへの接続口が用意されていません' };
    return this.deps.mcp.callTool(url, name, args, headers);
  }

  /** 引数の定義を最後に問い合わせた時刻（会社と接続ごと）。つながらない相手を、実行のたびに待たないため。 */
  private readonly askedArgs = new Map<string, number>();

  /**
   * 業務が使う接続のツールに引数の定義が無ければ、相手に問い合わせて写す（仕様書 第12.11.3節「引数の定義」）。実行を進める前に呼ぶ。
   *
   * @param toolNames 業務が使うツールの名前
   * @returns 定義を写したツールの名前（写すものが無ければ空）
   * @remarks
   * 定義を写すようになる前（第 0.690.0 版より前）に登録した接続と、つながらないまま登録した接続のため。定義が無いと、推論は渡す値を知らずに空で呼ぶ。
   * 認証の要る接続は、本人の許可が要るので問い合わせない（管理者の取り直しで入る）。
   * 失敗しても実行は止めない。同じ接続には {@link ARGS_RETRY_MS} の間、問い合わせ直さない。
   * 危険度: write-internal（会社の接続の記録に、相手の定義を写す。説明と危険度は変えない）
   */
  async fillMissingArgs(tenantId: string, toolNames: readonly string[], now = Date.now()): Promise<string[]> {
    const { repo, mcp } = this.deps;
    if (!mcp || !toolNames.some((n) => n.includes('.'))) return [];
    const used = new Set(toolNames);
    const lacks = (c: TenantConnection) => c.tools.filter((t) => !t.args && !t.inputSchema && used.has(connectorToolName(c.id, t.name)));
    const filled: string[] = [];
    for (const conn of (await repo.listConnections(tenantId)).filter((c) => c.auth.type === 'none' && lacks(c).length > 0)) {
      const key = `${tenantId}:${conn.id}`;
      if (now - (this.askedArgs.get(key) ?? -Infinity) < ARGS_RETRY_MS) continue;
      this.askedArgs.set(key, now);
      const listed = await mcp.listTools(conn.url).catch((err: unknown) => ({ ok: false as const, error: String(err) }));
      if (!listed.ok) {
        this.log.warn('接続のツールの引数の定義を取得できませんでした', { tenantId, connectionId: conn.id, error: listed.error });
        continue;
      }
      // 問い合わせている間に管理者が直していることがあるので、読み直してから写す
      const latest = (await repo.listConnections(tenantId)).find((c) => c.id === conn.id && c.url === conn.url);
      if (!latest) continue;
      const before = new Set(lacks(latest).map((t) => t.name));
      const next = withListedArgs(latest, listed.tools);
      const names = next.tools.filter((t) => before.has(t.name) && (t.args || t.inputSchema)).map((t) => t.name);
      if (names.length === 0) continue;
      const at = new Date(now).toISOString();
      await repo.saveConnection({ ...next, updatedAt: at });
      await repo.appendAudit({
        id: randomUUID(), tenantId, actorType: 'system', actorId: 'connector-args', action: 'connection.mcp.refresh',
        targetType: 'connection', targetId: conn.id, detail: { auto: true, args: names }, occurredAt: at,
      });
      filled.push(...names.map((n) => connectorToolName(conn.id, n)));
    }
    return filled;
  }

  /** 内蔵のツールの名前の頭の部分（`gmail` など）。会社の接続の ID に使えない。 */
  builtinPrefixes(): Set<string> {
    return new Set(this.deps.registry.names().map((n) => n.split('.')[0]!));
  }

  /**
   * 取り込もうとするファイルを検証する（仕様書 第12.10.2節）。
   *
   * @remarks
   * 公式の拡張機能と同じ ID は取り込めない。同じ ID の自社専用の拡張機能があれば、それを置き換える前提で検証する。
   */
  async validateImport(tenantId: string, files: ExtensionFiles): Promise<ReturnType<typeof loadExtensionFiles>> {
    const { repo, registry } = this.deps;
    const first = loadExtensionFiles(files, registry, {});
    const extId = first.pkg?.manifest.id;
    if (!first.pkg || !extId) return first;
    if (this.deps.packages.some((p) => p.manifest.id === extId)) {
      return { pkg: first.pkg, problems: [`公式のクルーと同じ ID（${extId}）です。ID を変えてください`] };
    }
    const others = (await repo.listPrivateExtensions(tenantId)).filter((r) => r.extensionId !== extId);
    const takenAgents = new Set(this.officialAgents().map((a) => a.id));
    for (const rec of others) {
      const { pkg } = loadExtensionFiles(decodeFiles(rec.files), registry, {});
      for (const a of pkg?.agents ?? []) takenAgents.add(a.id);
    }
    return loadExtensionFiles(files, registry, { takenAgents });
  }
}

/**
 * 拡張機能に同梱した接続を、会社の接続の形にする（第12.11.0節）。危険度は同梱の宣言の推奨のまま。
 *
 * @param extensionId 同梱していた拡張機能（登録の由来に残す）
 */
export function bundledConnection(tenantId: string, c: ConnectorDeclaration, extensionId: string, by: string): TenantConnection {
  const now = new Date().toISOString();
  return {
    tenantId, id: c.id, name: c.name, description: c.description ?? '', transport: c.transport, url: c.url, auth: c.auth,
    tools: c.tools.map((t) => ({ ...t })), origin: `extension:${extensionId}`, createdBy: by, createdAt: now, updatedAt: now,
  };
}

/**
 * 接続の登録の由来を、管理者に見せる言葉にする（第6.6.3.0節）。
 *
 * クルーに同梱の接続は、ID ではなくクルーの名前（会社の呼び名があれば呼び名）で出す。
 *
 * @param origin 登録の由来（`manual`、または `extension:<拡張機能の ID>`）
 * @param entries 会社から見た拡張機能。もう無いクルーは名前が分からないので ID を出す
 */
export function connectionOriginText(origin: string, entries: Pick<ExtensionEntry, 'pkg' | 'origin'>[]): string {
  if (!origin.startsWith('extension:')) return '管理者が登録';
  const id = origin.slice('extension:'.length);
  const from = entries.find((e) => e.pkg.manifest.id === id);
  if (!from) return `クルーに同梱（${id}）`;
  return `${from.origin === 'builtin' ? '拡張機能' : 'クルー'}「${from.pkg.manifest.name}」に同梱`;
}

/**
 * 同梱の接続に、MCP サーバのツールの一覧から引数の定義を写す（仕様書 第12.11.3節「引数の定義」）。
 *
 * 同梱の宣言は名前・説明・危険度だけで、引数の名前を持たないことが多い。写さないと、推論は引数の名前を推して呼ぶ。
 * 写すのは引数の定義（`args`・`inputSchema`）だけで、説明と危険度は管理者が同意した宣言のまま変えない。
 * 宣言にすでに引数の定義があるツールと、一覧に無いツールはそのままにする。
 *
 * @param listed MCP サーバの `tools/list` の答え（`McpClient.listTools` の `tools`）
 * @returns 引数の定義を写した接続（写すものが無ければ同じ中身）
 */
export function withListedArgs(conn: TenantConnection, listed: readonly McpToolInfo[]): TenantConnection {
  return {
    ...conn,
    tools: conn.tools.map((t) => {
      if (t.args || t.inputSchema) return t;
      const l = listed.find((x) => x.name === t.name);
      if (!l) return t;
      return { ...t, ...(l.args ? { args: l.args } : {}), ...(l.inputSchema ? { inputSchema: l.inputSchema } : {}) };
    }),
  };
}

/** 拡張機能が求める権限を、同意の記録の形にする。 */
export function consentSnapshot(pkg: ExtensionPackage): ConsentSnapshot {
  return {
    tools: [...pkg.manifest.permissions.tools],
    max_risk_level: pkg.manifest.permissions.max_risk_level,
    connectors: pkg.connectors.map((c) => ({
      id: c.id, url: c.url, auth: c.auth.type, tools: c.tools.map((t) => ({ name: t.name, risk: t.risk })),
    })),
    ...externalMailOf(pkg),
  };
}

/** 社外の人を受けるメールの窓口の鍵（無ければ空の形）。 */
function externalMailOf(pkg: ExtensionPackage): { external_mail?: string[] } {
  const keys = (pkg.triggers ?? []).filter((t) => t.kind === 'mail' && t.external === true).map((t) => t.key).sort();
  return keys.length > 0 ? { external_mail: keys } : {};
}

/** 同意した権限が、求める権限をすべて含むか。含まなければ再同意が要る。 */
export function consentCovers(consented: InstalledExtension['consentedPermissions'], wanted: ConsentSnapshot): boolean {
  return covers(consented, wanted);
}

function covers(consented: InstalledExtension['consentedPermissions'], wanted: ConsentSnapshot): boolean {
  const had = consented as Partial<ConsentSnapshot>;
  if (!wanted.tools.every((t) => had.tools?.includes(t))) return false;
  if (RISK_ORDER[wanted.max_risk_level] > (RISK_ORDER[had.max_risk_level as RiskLevel] ?? -1)) return false;
  return wanted.connectors.every((w) => {
    const c = had.connectors?.find((x) => x.id === w.id);
    return !!c && c.url === w.url && c.auth === w.auth &&
      w.tools.every((t) => c.tools.some((x) => x.name === t.name && RISK_ORDER[x.risk] >= RISK_ORDER[t.risk]));
  }) && (wanted.external_mail ?? []).every((k) => had.external_mail?.includes(k) ?? false);
}

/** 保存の形（パス→Base64）から、ファイルの集まりに戻す。 */
export function decodeFiles(files: Record<string, string>): ExtensionFiles {
  // 前に SKILL.md で取り込んだものも、ROLE.md として読む（次に保存するときに ROLE.md になる。第12.1.2節）
  return toRoleFiles(new Map(Object.entries(files).map(([k, v]) => [k, new Uint8Array(Buffer.from(v, 'base64'))])));
}

/** ファイルの集まりを、保存の形（パス→Base64）にする。 */
export function encodeFiles(files: ExtensionFiles): Record<string, string> {
  return Object.fromEntries([...files.entries()].map(([k, v]) => [k, Buffer.from(v).toString('base64')]));
}

/** 業務の定義から点検の観点を外す（公式でない拡張機能。仕様書 第55.13.1節、Q-487）。 */
function withoutReview(def: AgentDefinition): AgentDefinition {
  if (!def.steps.some((s) => s.type === 'agent' && s.review)) return def;
  return { ...def, steps: def.steps.map((s) => (s.type === 'agent' && s.review ? (({ review: _r, ...rest }) => rest)(s) : s)) };
}
