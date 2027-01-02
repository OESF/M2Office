/**
 * @file 画面の URL（仕様書 第6.1.6節）。URL と画面の対応を 1 か所に置く。
 *
 * URL には画面の種類と、意味を持たない ID（業務・実行・記事・区分）だけを載せる。
 * 入力した内容・名前・メールアドレスは載せない（ブラウザの履歴や共有したリンクから漏れるため）。
 * 見てよいかは API が決める。URL は開く画面を選ぶだけである。
 */

/** ワークスペースの画面。業務は ID だけを持つ（一覧を読んでから業務を引く）。 */
export type Route =
  | { kind: 'home' }
  | { kind: 'agent'; agentId: string }
  | { kind: 'run'; runId: string }
  | { kind: 'approvals' }
  | { kind: 'history' }
  | { kind: 'notifications' }
  | { kind: 'schedules' }
  /** 名刺（仕様書 第27.8節）。`contactId` があれば詳細。 */
  | { kind: 'cards'; contactId: string | null }
  /** 在庫（仕様書 第29章）。`itemId` があれば品目の詳細。 */
  | { kind: 'inventory'; itemId: string | null }
  /** 人事・給与の担当者（仕様書 第30.25節）。`employeeId` があれば 1 人の台帳。 */
  | { kind: 'hr'; employeeId: string | null }
  /** 本人の「給与・勤怠」（仕様書 第30.25節）。 */
  | { kind: 'attendance' }
  /** サイネージの管理の画面（仕様書 第31.9.4節）。 */
  | { kind: 'signage' }
  /** Web のコラム（仕様書 第32.18.1節）。`columnId` があれば 1 つのコラム。 */
  | { kind: 'columns'; columnId: string | null }
  /** 問い合わせの記録（仕様書 第33.17節）。`inquiryId` があれば 1 件。 */
  | { kind: 'inquiries'; inquiryId: string | null }
  /** 競合の分析（仕様書 第36.18節）。 */
  | { kind: 'competitors' }
  /** お知らせの作成（仕様書 第35.17節）。`announcementId` があれば 1 件。 */
  | { kind: 'announcements'; announcementId: string | null }
  /** 契約の管理（仕様書 第38章）。`contractId` があれば 1 件。 */
  | { kind: 'contracts'; contractId: string | null }
  /** 販売の書類と受注（仕様書 第42章）。`itemId` があれば受注（`so-…`）か書類（`sd-…`）の 1 件。 */
  | { kind: 'sales'; itemId: string | null }
  /** 会議室・社用車・備品の予約（仕様書 第37章）。 */
  | { kind: 'reservations' }
  /** AI の受付（仕様書 第56章）。`tab` は記録（records）・振り返り（summary）・設定（settings）。`checkinId` があれば返事の画面。 */
  | { kind: 'reception'; tab: 'records' | 'summary' | 'settings' | null; checkinId: string | null }
  | { kind: 'expenses'; tab: 'review' | 'people' | 'export' | 'settings' | null }
  /** お客様との関係（仕様書 第60章）。`tab` は商談（deals）・フォロー（followups）・営業の振り返り（review。`month` が無ければいちばん新しい月）。`accountId` があればお客様 1 件。 */
  | { kind: 'crm'; tab: 'deals' | 'followups' | 'followups-all' | 'review' | 'expired' | null; accountId: string | null; month?: string }
  /** プロジェクト管理（仕様書 第62章）。`mine` は自分の作業。`projectId` があればプロジェクト 1 件。 */
  | { kind: 'projects'; mine: boolean; projectId: string | null }
  /** 決めた会社の決まりを読むページ（仕様書 第63.8節）。`/rules/{社内規程の ID}`。 */
  | { kind: 'rule'; knowledgeId: string }
  | { kind: 'accounting'; tab: 'slip' | 'review' | 'close' | 'closing' | 'return' | 'books' | 'outlook' | 'advice' | 'export' | 'settings' | null }
  /** 個人事業会計（仕様書 第61章）。帳簿は会計と同じで、法人だけの部分（決算・申告・見込み）の代わりに按分（shares）がある。 */
  | { kind: 'soleAccounting'; tab: SoleAccountingTab | null }
  /** 補助金・助成金の案内（仕様書 第39章）。 */
  | { kind: 'subsidies' }
  | { kind: 'siteUpdates' }
  | { kind: 'decisions'; decisionId: string | null }
  /** 会員とポイント（仕様書 第40章）。`memberId` があれば 1 人。 */
  | { kind: 'members'; memberId: string | null }
  /** 販促物の作成（仕様書 第41章）。`designId` があれば 1 つ。 */
  | { kind: 'printDesigns'; designId: string | null }
  | { kind: 'media'; workId: string | null }
  | { kind: 'library'; itemId: string | null }
  /** メール（仕様書 第9.5.1.1節）。`threadId` があれば 1 件を開く。 */
  | { kind: 'mail'; threadId: string | null; categoryId?: string }
  /** Webの分析（仕様書 第34.18節）。`month`（YYYY-MM）があればその月の便り。 */
  | { kind: 'webReview'; month: string | null }
  /** 宣言で作る拡張機能の表（仕様書 第50.5節）。`/x/{拡張機能}/{表}/{記録}`。表と記録は省ける。 */
  | { kind: 'extApp'; extensionId: string; table: string | null; recordId: string | null }
  | { kind: 'settings'; section: string | null }
  | { kind: 'help'; articleId: string | null }
  | { kind: 'unknown' };

/** URL に載せてよい ID の形。これ以外は無いものとして扱う（URL を手で書き換えた場合など）。 */
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/** 道を区切って、読める形にする。読めない区切りは空にする。 */
export function segments(pathname: string): string[] {
  return pathname.split('/').filter(Boolean).map((s) => {
    try { return decodeURIComponent(s); } catch { return ''; }
  });
}

/** URL の区切りを ID として読む。載せてよい形でなければ `null`。 */
export const id = (v: string | undefined) => (v !== undefined && ID.test(v) ? v : null);

/** 個人事業会計のタブ（第61.3節）。 */
export const SOLE_ACCOUNTING_TABS = ['slip', 'review', 'close', 'closing', 'statement', 'income', 'forecast', 'return', 'books', 'rentals', 'shares', 'outlook', 'advice', 'export', 'settings'] as const;
/** 個人事業会計のタブの名前。 */
export type SoleAccountingTab = typeof SOLE_ACCOUNTING_TABS[number];

/**
 * ワークスペースの URL を読む。
 *
 * @returns 画面。知らない URL は `unknown`（呼ぶ側が最初の画面に戻す）
 */
export function parseRoute(pathname: string): Route {
  const [head, second, ...rest] = segments(pathname);
  if (head === 'x') {
    const [table, recordId, ...more] = rest;
    const ext = id(second);
    if (!ext || more.length > 0 || (table !== undefined && !id(table)) || (recordId !== undefined && !id(recordId))) return { kind: 'unknown' };
    return { kind: 'extApp', extensionId: ext, table: table ?? null, recordId: recordId ?? null };
  }
  // 受付の返事の画面（知らせのリンク。`/reception/checkins/{記録}`）
  if (head === 'reception' && second === 'checkins') {
    const c = id(rest[0]);
    return c && rest.length === 1 ? { kind: 'reception', tab: null, checkinId: c } : { kind: 'unknown' };
  }
  // お客様 1 件（`/crm/accounts/{お客様}`）
  if (head === 'crm' && second === 'accounts') {
    const a = id(rest[0]);
    return a && rest.length === 1 ? { kind: 'crm', tab: null, accountId: a } : { kind: 'unknown' };
  }
  // カテゴリーで絞ったメールの一覧（ブリーフの「ほか N 件」から開く。仕様書 第9.5.1.1.4節）
  if (head === 'mail' && second === 'category') {
    const c = id(rest[0]);
    return c && rest.length === 1 ? { kind: 'mail', threadId: null, categoryId: c } : { kind: 'unknown' };
  }
  // その月の営業の振り返り（`/crm/review/2026-11`。仕様書 第60.18.4節）
  if (head === 'crm' && second === 'review' && rest.length === 1) return /^\d{4}-(0[1-9]|1[0-2])$/.test(rest[0]!) ? { kind: 'crm', tab: 'review', accountId: null, month: rest[0]! } : { kind: 'unknown' };
  // 全員のフォロー（営業の責任者への知らせから開く。仕様書 第60.18.8節）
  if (head === 'crm' && second === 'followups' && rest.length === 1 && rest[0] === 'all') return { kind: 'crm', tab: 'followups-all', accountId: null };
  if (rest.length > 0) return { kind: 'unknown' };
  switch (head) {
    case undefined: return { kind: 'home' };
    case 'agents': { const a = id(second); return a ? { kind: 'agent', agentId: a } : { kind: 'unknown' }; }
    case 'runs': { const r = id(second); return r ? { kind: 'run', runId: r } : { kind: 'unknown' }; }
    case 'approvals': return second === undefined ? { kind: 'approvals' } : { kind: 'unknown' };
    case 'history': return second === undefined ? { kind: 'history' } : { kind: 'unknown' };
    case 'notifications': return second === undefined ? { kind: 'notifications' } : { kind: 'unknown' };
    case 'schedules': return second === undefined ? { kind: 'schedules' } : { kind: 'unknown' };
    case 'cards': return second === undefined ? { kind: 'cards', contactId: null } : id(second) ? { kind: 'cards', contactId: id(second) } : { kind: 'unknown' };
    case 'inventory': return second === undefined ? { kind: 'inventory', itemId: null } : id(second) ? { kind: 'inventory', itemId: id(second) } : { kind: 'unknown' };
    case 'attendance': return second === undefined ? { kind: 'attendance' } : { kind: 'unknown' };
    case 'signage': return second === undefined ? { kind: 'signage' } : { kind: 'unknown' };
    case 'competitors': return second === undefined ? { kind: 'competitors' } : { kind: 'unknown' };
    case 'announcements': return second === undefined ? { kind: 'announcements', announcementId: null } : id(second) ? { kind: 'announcements', announcementId: id(second) } : { kind: 'unknown' };
    case 'contracts': return second === undefined ? { kind: 'contracts', contractId: null } : id(second) ? { kind: 'contracts', contractId: id(second) } : { kind: 'unknown' };
    case 'sales': return second === undefined ? { kind: 'sales', itemId: null } : id(second) ? { kind: 'sales', itemId: id(second) } : { kind: 'unknown' };
    case 'reservations': return second === undefined ? { kind: 'reservations' } : { kind: 'unknown' };
    case 'subsidies': return second === undefined ? { kind: 'subsidies' } : { kind: 'unknown' };
    case 'reception': return second === undefined ? { kind: 'reception', tab: null, checkinId: null }
      : second === 'records' || second === 'summary' || second === 'settings' ? { kind: 'reception', tab: second, checkinId: null } : { kind: 'unknown' };
    case 'sole-accounting': return second === undefined ? { kind: 'soleAccounting', tab: null }
      : (SOLE_ACCOUNTING_TABS as readonly string[]).includes(second) ? { kind: 'soleAccounting', tab: second as SoleAccountingTab } : { kind: 'unknown' };
    case 'accounting': return second === undefined ? { kind: 'accounting', tab: null }
      : second === 'slip' || second === 'review' || second === 'close' || second === 'closing' || second === 'return' || second === 'books' || second === 'outlook' || second === 'advice' || second === 'export' || second === 'settings' ? { kind: 'accounting', tab: second } : { kind: 'unknown' };
    case 'rules': { const k = id(second); return k ? { kind: 'rule', knowledgeId: k } : { kind: 'unknown' }; }
    case 'projects': return second === undefined ? { kind: 'projects', mine: false, projectId: null }
      : second === 'mine' ? { kind: 'projects', mine: true, projectId: null } : id(second) ? { kind: 'projects', mine: false, projectId: id(second) } : { kind: 'unknown' };
    case 'crm': return second === undefined ? { kind: 'crm', tab: null, accountId: null }
      : second === 'deals' || second === 'followups' || second === 'review' || second === 'expired' ? { kind: 'crm', tab: second, accountId: null } : { kind: 'unknown' };
    case 'expenses': return second === undefined ? { kind: 'expenses', tab: null }
      : second === 'review' || second === 'people' || second === 'export' || second === 'settings' ? { kind: 'expenses', tab: second } : { kind: 'unknown' };
    case 'site-updates': return second === undefined ? { kind: 'siteUpdates' } : { kind: 'unknown' };
    case 'decisions': return second === undefined ? { kind: 'decisions', decisionId: null } : id(second) ? { kind: 'decisions', decisionId: id(second) } : { kind: 'unknown' };
    case 'members': return second === undefined ? { kind: 'members', memberId: null } : id(second) ? { kind: 'members', memberId: id(second) } : { kind: 'unknown' };
    case 'library': return second === undefined ? { kind: 'library', itemId: null } : id(second) ? { kind: 'library', itemId: id(second) } : { kind: 'unknown' };
    case 'mail': return second === undefined ? { kind: 'mail', threadId: null } : id(second) ? { kind: 'mail', threadId: id(second) } : { kind: 'unknown' };
    case 'media': return second === undefined ? { kind: 'media', workId: null } : id(second) ? { kind: 'media', workId: id(second) } : { kind: 'unknown' };
    case 'print-designs': return second === undefined ? { kind: 'printDesigns', designId: null } : id(second) ? { kind: 'printDesigns', designId: id(second) } : { kind: 'unknown' };
    case 'web-review': return second === undefined ? { kind: 'webReview', month: null } : /^\d{4}-(0[1-9]|1[0-2])$/.test(second) ? { kind: 'webReview', month: second } : { kind: 'unknown' };
    case 'columns': return second === undefined ? { kind: 'columns', columnId: null } : id(second) ? { kind: 'columns', columnId: id(second) } : { kind: 'unknown' };
    case 'inquiries': return second === undefined ? { kind: 'inquiries', inquiryId: null } : id(second) ? { kind: 'inquiries', inquiryId: id(second) } : { kind: 'unknown' };
    case 'hr': return second === undefined ? { kind: 'hr', employeeId: null } : id(second) ? { kind: 'hr', employeeId: id(second) } : { kind: 'unknown' };
    case 'settings': return { kind: 'settings', section: id(second) };
    case 'help': return { kind: 'help', articleId: id(second) };
    default: return { kind: 'unknown' };
  }
}

/** ワークスペースの画面の URL。`unknown` は最初の画面にする。 */
export function routePath(route: Route): string {
  const enc = encodeURIComponent;
  switch (route.kind) {
    case 'home': case 'unknown': return '/';
    case 'agent': return `/agents/${enc(route.agentId)}`;
    case 'run': return `/runs/${enc(route.runId)}`;
    case 'approvals': case 'history': case 'notifications': case 'schedules': case 'attendance': case 'signage': case 'competitors': return `/${route.kind}`;
    case 'cards': return route.contactId ? `/cards/${enc(route.contactId)}` : '/cards';
    case 'inventory': return route.itemId ? `/inventory/${enc(route.itemId)}` : '/inventory';
    case 'hr': return route.employeeId ? `/hr/${enc(route.employeeId)}` : '/hr';
    case 'columns': return route.columnId ? `/columns/${enc(route.columnId)}` : '/columns';
    case 'inquiries': return route.inquiryId ? `/inquiries/${enc(route.inquiryId)}` : '/inquiries';
    case 'announcements': return route.announcementId ? `/announcements/${enc(route.announcementId)}` : '/announcements';
    case 'contracts': return route.contractId ? `/contracts/${enc(route.contractId)}` : '/contracts';
    case 'sales': return route.itemId ? `/sales/${enc(route.itemId)}` : '/sales';
    case 'reservations': return '/reservations';
    case 'subsidies': return '/subsidies';
    case 'accounting': return route.tab ? `/accounting/${route.tab}` : '/accounting';
    case 'soleAccounting': return route.tab ? `/sole-accounting/${route.tab}` : '/sole-accounting';
    case 'expenses': return route.tab ? `/expenses/${route.tab}` : '/expenses';
    case 'rule': return `/rules/${enc(route.knowledgeId)}`;
    case 'projects': return route.projectId ? `/projects/${enc(route.projectId)}` : route.mine ? '/projects/mine' : '/projects';
    case 'crm': return route.accountId ? `/crm/accounts/${enc(route.accountId)}` : route.tab === 'followups-all' ? '/crm/followups/all' : route.tab === 'review' && route.month ? `/crm/review/${route.month}` : route.tab ? `/crm/${route.tab}` : '/crm';
    case 'reception': return route.checkinId ? `/reception/checkins/${enc(route.checkinId)}` : route.tab ? `/reception/${route.tab}` : '/reception';
    case 'siteUpdates': return '/site-updates';
    case 'decisions': return route.decisionId ? `/decisions/${enc(route.decisionId)}` : '/decisions';
    case 'members': return route.memberId ? `/members/${enc(route.memberId)}` : '/members';
    case 'library': return route.itemId ? `/library/${enc(route.itemId)}` : '/library';
    case 'mail': return route.categoryId ? `/mail/category/${enc(route.categoryId)}` : route.threadId ? `/mail/${enc(route.threadId)}` : '/mail';
    case 'media': return route.workId ? `/media/${enc(route.workId)}` : '/media';
    case 'printDesigns': return route.designId ? `/print-designs/${enc(route.designId)}` : '/print-designs';
    case 'webReview': return route.month ? `/web-review/${enc(route.month)}` : '/web-review';
    case 'extApp': return `/x/${enc(route.extensionId)}${route.table ? `/${enc(route.table)}${route.recordId ? `/${enc(route.recordId)}` : ''}` : ''}`;
    case 'settings': return route.section ? `/settings/${enc(route.section)}` : '/settings';
    case 'help': return route.articleId ? `/help/${enc(route.articleId)}` : '/help';
  }
}

/** 管理者ページの画面（区分と小分け）。どちらも無ければ最初の区分。 */
export interface AdminRoute {
  tab: string | null;
  page: string | null;
}

/** 管理者ページの URL（`/admin/{区分}/{小分け}`）を読む。`/admin` 以外は `null`。 */
export function parseAdminRoute(pathname: string): AdminRoute | null {
  const [head, tab, page, ...rest] = segments(pathname);
  if (head !== 'admin' || rest.length > 0) return head === 'admin' ? { tab: null, page: null } : null;
  return { tab: id(tab), page: id(page) };
}

/** 管理者ページの URL。 */
export function adminPath(tab: string, page: string): string {
  const enc = encodeURIComponent;
  return `/admin/${enc(tab)}${page ? `/${enc(page)}` : ''}`;
}

/**
 * 画面を切り替えたときに URL を合わせる。**同じなら何もしない**。
 *
 * @param replace 履歴に積まず、今の URL を置き換える（最初に開いたとき、戻る・進むのあと、見つからずに戻すとき）
 *
 * @remarks 開発で会社を選ぶ `?tenant=` などの問い合わせの部分は保つ
 */
export function syncUrl(path: string, replace: boolean): void {
  if (location.pathname === path) return;
  const url = `${path}${location.search}`;
  if (replace) history.replaceState(null, '', url);
  else history.pushState(null, '', url);
}
