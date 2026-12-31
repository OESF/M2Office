/**
 * @file 拡張機能の要るもの（内蔵の業務と会社の接続）を組み立てる（仕様書 第54.4.6節）。
 *
 * `SKILL.md` の `metadata.m2office-requires` に書いたものと、`allowed-tools` の道具から分かるものを合わせて、
 * 組み立てた `manifest.json` の `requires` にする。会社で満たせるかの確かめは、内蔵の業務の入り切りを知る
 * 会社ごとの見え方（`hub.ts` の `unmetRequirements`）で行う。
 *
 * @see 仕様書 第54.4.6節 要るものの業務と接続
 * @see 仕様書 第12.12.3節 `metadata` の `m2office-*`
 */

import {
  ANNOUNCEMENTS_EXTENSION_ID, CARDS_EXTENSION_ID, COMPETITORS_EXTENSION_ID, CONTRACTS_EXTENSION_ID, DECISIONS_EXTENSION_ID,
  HR_EXTENSION_ID, INQUIRIES_EXTENSION_ID, INVENTORY_EXTENSION_ID, LIBRARY_EXTENSION_ID, MEMBERS_EXTENSION_ID,
  PRINT_DESIGNS_EXTENSION_ID, MEDIA_STUDIO_EXTENSION_ID, SOLE_ACCOUNTING_EXTENSION_ID, RESERVATIONS_EXTENSION_ID, SALES_DOCS_EXTENSION_ID, SIGNAGE_EXTENSION_ID, SITE_UPDATES_EXTENSION_ID, RECEPTION_EXTENSION_ID, EXPENSES_EXTENSION_ID, ACCOUNTING_EXTENSION_ID, CRM_EXTENSION_ID, PROJECTS_EXTENSION_ID,
  SUBSIDIES_EXTENSION_ID, WEB_COLUMNS_EXTENSION_ID, WEB_REVIEW_EXTENSION_ID, type TenantSettings,
} from '@m2office/shared';

/** 拡張機能が前提にできる会社の接続の種類。 */
export type RequiredConnection = 'wordpress' | 'line';

/** 前提にできる会社の接続の種類（`metadata.m2office-requires` に書く名前）。 */
export const REQUIRABLE_CONNECTIONS: readonly RequiredConnection[] = ['wordpress', 'line'];

/** 接続の種類の、管理者に見せる名前。 */
export const REQUIRED_CONNECTION_LABELS: Record<RequiredConnection, string> = {
  wordpress: 'WordPress（更新サイト）の接続',
  line: 'LINE 公式アカウントの接続',
};

/**
 * 要るもの（組み立てた `manifest.json` の `requires`）。
 *
 * @remarks 名前は、内蔵の業務の ID（第12.13節）と接続の種類。知らない名前も残す（満たせないものとして扱う）
 */
export interface ExtensionRequires {
  /** 内蔵の業務の ID（`site-updates` など）。 */
  businesses?: string[];
  /** 会社の接続の種類（`wordpress`・`line`）。 */
  connections?: string[];
}

/**
 * 内蔵の業務の ID（第12.13節）。
 *
 * @remarks 会社ごとの見え方の `BUILTIN_EXTENSIONS` と同じ並び（自動テストで確かめる）。ここに置くのは、
 * `SKILL.md` を組み立てる処理から、内蔵の業務のパッケージを読み込まずに名前を確かめるため
 */
export const BUILTIN_BUSINESS_IDS: readonly string[] = [
  CARDS_EXTENSION_ID, INVENTORY_EXTENSION_ID, HR_EXTENSION_ID, SIGNAGE_EXTENSION_ID, WEB_COLUMNS_EXTENSION_ID, INQUIRIES_EXTENSION_ID,
  COMPETITORS_EXTENSION_ID, ANNOUNCEMENTS_EXTENSION_ID, WEB_REVIEW_EXTENSION_ID, CONTRACTS_EXTENSION_ID, SALES_DOCS_EXTENSION_ID,
  RESERVATIONS_EXTENSION_ID, SUBSIDIES_EXTENSION_ID, DECISIONS_EXTENSION_ID, MEMBERS_EXTENSION_ID, PRINT_DESIGNS_EXTENSION_ID, MEDIA_STUDIO_EXTENSION_ID,
  LIBRARY_EXTENSION_ID, SITE_UPDATES_EXTENSION_ID, RECEPTION_EXTENSION_ID, EXPENSES_EXTENSION_ID, ACCOUNTING_EXTENSION_ID, SOLE_ACCOUNTING_EXTENSION_ID, CRM_EXTENSION_ID, PROJECTS_EXTENSION_ID,
];

/**
 * 道具の名前の頭の部分から、その道具が前提にする内蔵の業務。
 *
 * @remarks 見積書の道具（`quote.*`）は入れない。販売の書類を入れていない会社でも見積書を作れる（第54.4.4節「そのままにしたもの」）
 */
const TOOL_BUSINESS: Readonly<Record<string, string>> = {
  contacts: CARDS_EXTENSION_ID, card: CARDS_EXTENSION_ID, inventory: INVENTORY_EXTENSION_ID, inquiries: INQUIRIES_EXTENSION_ID,
  contracts: CONTRACTS_EXTENSION_ID, members: MEMBERS_EXTENSION_ID, sales: SALES_DOCS_EXTENSION_ID, library: LIBRARY_EXTENSION_ID,
  subsidies: SUBSIDIES_EXTENSION_ID, announcements: ANNOUNCEMENTS_EXTENSION_ID, print: PRINT_DESIGNS_EXTENSION_ID, media: MEDIA_STUDIO_EXTENSION_ID,
  competitors: COMPETITORS_EXTENSION_ID, web_review: WEB_REVIEW_EXTENSION_ID, columns: WEB_COLUMNS_EXTENSION_ID,
  site_updates: SITE_UPDATES_EXTENSION_ID, decisions: DECISIONS_EXTENSION_ID, hr: HR_EXTENSION_ID,
  reception: RECEPTION_EXTENSION_ID, expenses: EXPENSES_EXTENSION_ID, accounting: ACCOUNTING_EXTENSION_ID,
  crm: CRM_EXTENSION_ID, project: PROJECTS_EXTENSION_ID,
};

/** 道具から分かる、会社の接続。 */
function toolConnections(name: string): RequiredConnection[] {
  // サイトの更新は会社の WordPress を直す。コラムをサイトに入れるのも同じ WordPress（第45.2節・第32.18.1節）
  if (name.startsWith('site_updates.') || name === 'columns.place') return ['wordpress'];
  // 会員への LINE の知らせは、会社の LINE 公式アカウントで送る（第40章）
  if (name === 'members.send_line') return ['line'];
  return [];
}

/**
 * `metadata.m2office-requires` を読む（カンマ・読点・空白で区切る）。
 *
 * @returns 接続の種類は `connections`、ほかは業務の ID として `businesses`。知らない名前は `unknown` にも入れる
 */
export function parseRequires(value: string | undefined): { businesses: string[]; connections: string[]; unknown: string[] } {
  const names = [...new Set((value ?? '').split(/[\s,、]+/).map((x) => x.trim()).filter(Boolean))];
  const connections = names.filter((n) => (REQUIRABLE_CONNECTIONS as readonly string[]).includes(n));
  const businesses = names.filter((n) => !connections.includes(n));
  return { businesses, connections, unknown: businesses.filter((n) => !BUILTIN_BUSINESS_IDS.includes(n)) };
}

/**
 * 書いた要るものに、道具から分かるものを足す（人に書かせない。ADR-0028）。
 *
 * @param tools 拡張機能が使う道具（`permissions.tools`）
 * @param declared `metadata.m2office-requires` に書いたもの
 * @returns 何も要らなければ `undefined`
 */
export function inferRequires(tools: readonly string[], declared: { businesses: string[]; connections: string[] }): ExtensionRequires | undefined {
  const businesses = new Set(declared.businesses);
  const connections = new Set(declared.connections);
  for (const t of tools) {
    const b = TOOL_BUSINESS[t.split('.')[0]!];
    if (b) businesses.add(b);
    for (const c of toolConnections(t)) connections.add(c);
  }
  if (businesses.size === 0 && connections.size === 0) return undefined;
  return {
    ...(businesses.size > 0 ? { businesses: [...businesses].sort() } : {}),
    ...(connections.size > 0 ? { connections: [...connections].sort() } : {}),
  };
}

/**
 * 会社に、その種類の接続があるか（会社の設定に接続先があるか。鍵の中身は読まない）。
 *
 * @returns 知らない種類なら `false`
 */
export function hasConnection(settings: TenantSettings, kind: string): boolean {
  if (kind === 'wordpress') return !!settings.webColumns.wordpress;
  if (kind === 'line') return !!settings.inquiries.line;
  return false;
}
