/**
 * @file マスター管理画面（仕様書 第23.8.15節）の決まり。データベースに触れない純粋な関数だけを置く。
 *
 * サブドメインの規則・運営者のロールでできること・運営者に許す Google のドメイン・会社を作る入力の確かめ・稼働の知らせの中身の確かめと、機械に付ける印。
 */

/**
 * 運営が使う名前は払い出さない（第20.4.3節）。データベースの `ops.create_tenant` と同じもの。
 * `demo` は体験版の入口（第23.3.2節）。新しい会社には払い出さない
 */
export const RESERVED_SUBDOMAINS = ['www', 'api', 'app', 'admin', 'ops', 'signup', 'demo', 'mail', 'docs', 'status', 'help', 'localhost'] as const;

/** サブドメインの規則（第20.4.3節）。英小文字・数字・ハイフン。先頭と末尾のハイフンは不可。3 文字以上。 */
const SUBDOMAIN = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

/** 運営者のロール（第23.8.15節）。 */
export type OperatorRole = 'admin' | 'support' | 'monitor';
export const OPERATOR_ROLES: readonly OperatorRole[] = ['admin', 'support', 'monitor'];

/**
 * 運営者に許す Google のドメイン（`OPS_GOOGLE_DOMAIN`。第23.8.9節「提携会社の運営者」）を読む。
 * カンマか空白で区切って複数並べられる（運営主体と提携会社。例 `ops.example.co.jp,partner.example.co.jp`）。小文字にそろえ、重ねない。
 *
 * @returns 許すドメイン。空なら制限しない（開発だけ。クラウドの形の setup.sh は 1 つ以上を求める）
 */
export function parseOpsDomains(value: string | undefined | null): string[] {
  return [...new Set((value ?? '').split(/[,\s]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];
}

/**
 * そのメールアドレスが、運営者に許すドメインのものか。許すドメインが空なら、どのアドレスも許す。
 *
 * @remarks サブドメインは別のドメインとして扱う（`ops.example.co.jp` を許しても `x.ops.example.co.jp` は許さない）
 */
export function opsDomainAllowed(email: string, domains: readonly string[]): boolean {
  if (domains.length === 0) return true;
  const at = email.lastIndexOf('@');
  return at > 0 && domains.includes(email.slice(at + 1).toLowerCase());
}

/** 運営者の操作。 */
export type OpsAction = 'view' | 'incident.manage' | 'tenant.create' | 'tenant.status' | 'tenant.suspend' | 'tenant.lock' | 'operator.manage' | 'settings.manage' | 'evidence.create' | 'evidence.delete' | 'demo.manage' | 'template.manage';

/**
 * 運営者のロールで、その操作ができるか。
 *
 * @remarks 運営管理者はすべて（運営主体の設定を含む）。サポートは見ることと、会社を作る・切り替える・停止と再開の申請と承認まで。
 * 監視は見ることと、緊急停止の発動だけ（緊急停止は運営者なら誰でも発動できる。Q-63）。
 * 証拠保全は急ぐため、緊急停止と同じく運営者なら誰でも始められる。保全したものを消すのは運営管理者だけ（第16.10.5節）。
 * 障害・計画停止の知らせも急ぐため、運営者なら誰でも出せる（第16.11.3節 G-9）。
 * 体験版を出す・延ばす・出し直す・終えるは、運営管理者とサポート（第23.3.2節「マスター管理画面」）。
 * ひな形の受け付けを受ける・断る（`template.manage`）は、運営管理者だけ（公式の配布元に置くものを決めるため。第50.19.10節）
 */
export function operatorCan(role: OperatorRole, action: OpsAction): boolean {
  if (role === 'admin') return true;
  // 障害の知らせ（第16.11.3節 G-9）は、見つけた運営者が急いで出せるよう、誰でも出せる
  if (action === 'view' || action === 'tenant.lock' || action === 'evidence.create' || action === 'incident.manage') return true;
  return role === 'support' && (action === 'tenant.create' || action === 'tenant.status' || action === 'tenant.suspend' || action === 'demo.manage');
}

/**
 * そのドメインで、ほかの会社と重ねて会社を作ってよいか（運営者のドメインだけ。仕様書 第23.8.15節、第 0.608.0 版）。
 * 運営が試しや見せる用の会社をいくつも作るため。マスター管理画面から作るときだけ使い、申し込みのページでは使わない。
 *
 * @param domains 運営者に許すドメイン（{@link parseOpsDomains}）。空なら、どのドメインも重ねられない（{@link opsDomainAllowed} と違い、空を「制限しない」と読まない）
 */
export function opsSharedDomain(domain: string, domains: readonly string[]): boolean {
  return domains.includes(domain.trim().toLowerCase());
}

/** 停止の理由の種類（第23.8.6節）。 */
export const SUSPEND_REASONS = { unpaid: '未入金', violation: '規約違反', other: 'そのほか' } as const;
/** 緊急停止の理由の種類（第23.8.6節）。 */
export const LOCK_REASONS = { abuse: '不正利用', takeover: 'アカウントの乗っ取り', leak: '情報漏洩の疑い', other: 'そのほか' } as const;

/** 会社を作る入力。 */
export interface NewTenantInput {
  subdomain: string;
  name: string;
  domain: string;
  admin: string;
  status: 'trial' | 'active';
}

/**
 * 会社を作る入力を整え、確かめる。
 *
 * @returns 整えた入力か、利用者に見せる理由
 */
export function checkNewTenant(raw: Partial<Record<keyof NewTenantInput, unknown>>): { ok: true; value: NewTenantInput } | { ok: false; error: string } {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const subdomain = str(raw.subdomain).toLowerCase();
  const name = str(raw.name);
  const domain = str(raw.domain).toLowerCase().replace(/^@/, '');
  const admin = str(raw.admin).toLowerCase();
  const status = raw.status === 'active' ? 'active' : raw.status === 'trial' || raw.status === undefined ? 'trial' : null;
  if (!subdomain || !name || !domain || !admin) return { ok: false, error: 'サブドメイン・会社名・ドメイン・最初の管理者のメールアドレスを入れてください' };
  if (!SUBDOMAIN.test(subdomain)) return { ok: false, error: 'サブドメインは英小文字・数字・ハイフンで、3 文字以上にしてください（先頭と末尾はハイフンにできません）' };
  if ((RESERVED_SUBDOMAINS as readonly string[]).includes(subdomain)) return { ok: false, error: `「${subdomain}」は運営が使う名前のため、払い出せません` };
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return { ok: false, error: 'Google Workspace のドメインの形が違います' };
  if (!/^[^@\s]+@[^@\s]+$/.test(admin) || admin.split('@')[1] !== domain) return { ok: false, error: `最初の管理者のメールアドレスは ${domain} のものにしてください` };
  if (!status) return { ok: false, error: '状態は試用か稼働中にしてください' };
  if (name.length > 200) return { ok: false, error: '会社名が長すぎます' };
  return { ok: true, value: { subdomain, name, domain, admin, status } };
}

/** データベースの関数が返す理由を、利用者に見せる文にする。 */
export function tenantErrorText(code: string): string {
  switch (code) {
    case 'subdomain_invalid': return 'このサブドメインは使えません';
    case 'subdomain_taken': return 'このサブドメインはすでに使われています（解約した会社のものも再利用しません）';
    case 'domain_taken': return 'この Google Workspace のドメインは、ほかの会社で使われています';
    case 'admin_domain': return '最初の管理者のメールアドレスは、会社のドメインのものにしてください';
    case 'status_invalid': return '状態は試用か稼働中にしてください';
    case 'status_locked': return '停止中・解約済みの会社は、ここでは切り替えられません';
    case 'not_found': return '見つかりません';
    case 'reason_required': return '理由を書いてください';
    case 'already_requested': return 'この会社には、すでに同じ申請があります';
    case 'not_stopped': return 'この会社は止まっていません';
    case 'not_pending': return 'この申請は、もう扱えません（承認・取り下げ済みなど）';
    case 'same_operator': return '申請した人とは別の運営者が行ってください';
    case 'solo_note_required': return 'ほかに運営者がいないため、1 人で行う理由を書いてください';
    case 'kind_invalid': return '操作の種類が違います';
    case 'time_invalid': return '終わりの時刻は、始まりより後で、いまより前にしてください';
    case 'login_invalid': return 'ゲストの ID の形が違います';
    case 'login_taken': return 'このゲストの ID はすでに使われています。もう一度お試しください';
    case 'days_invalid': return '日数が範囲の外です';
    case 'cap_invalid': return 'AI の上限は 1 円以上にしてください';
    case 'daily_invalid': return '1 日の数は 0〜1,000 件で入れてください';
    default: return '処理できませんでした';
  }
}

/**
 * 最初の管理者に渡す案内の文（運営者が自分のメールなどで渡す。運営の画面からは送らない。Q-213）。
 *
 * @param loginUrl 会社のログインの URL
 */
export function welcomeText(p: { name: string; loginUrl: string; admin: string; domain: string }): string {
  return [
    `${p.name} の M2Office をご用意しました。`,
    '',
    `次の URL を開き、「Google でログイン」から ${p.admin} でログインしてください。`,
    p.loginUrl,
    '',
    `ログインできるのは ${p.domain} の Google アカウントです。ほかの方は、ログインしたあとに管理者ページの「ユーザーと権限」で招待してください。`,
  ].join('\n');
}

/** CSV の 1 つの値（カンマ・改行・引用符を含めば引用符で囲む。表計算で式として読まれないよう、= + - @ で始まる文字は先頭に ' を付ける）。 */
function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (typeof v === 'string' && /^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * 会社一覧の数を CSV にする（第23.8.15節。表計算で開けるよう、先頭に BOM を付ける）。
 *
 * @param rows 会社ごとの数（`OpsStore.tenantOverview`）
 */
export function tenantsCsv(rows: {
  name: string; subdomain: string; workspaceDomain: string | null; status: string; createdAt: string; usersActive: number; usersInvited: number;
  users30d: number; lastUsedAt: string | null; runsToday: number; runs30d: number; runsFailed30d: number; conversations30d: number;
  aiCostMonth: number; filesBytes: number; extensions: number; googleConnections: number; securitySignals24h?: number;
}[]): string {
  const head = ['会社名', 'サブドメイン', 'Workspace のドメイン', '状態', '作った日時', '利用中の利用者', '未ログインの利用者', '30 日に使った人', '最後に使った日時',
    '今日の実行', '30 日の実行', '30 日の失敗', '30 日の会話', '今月の AI の費用（円）', '保存の量（バイト）', '拡張機能', 'Google の接続', '24 時間の不正の兆し'];
  const lines = rows.map((r) => [r.name, r.subdomain, r.workspaceDomain, r.status, r.createdAt, r.usersActive, r.usersInvited, r.users30d, r.lastUsedAt,
    r.runsToday, r.runs30d, r.runsFailed30d, r.conversations30d, Math.round(r.aiCostMonth), r.filesBytes, r.extensions, r.googleConnections, r.securitySignals24h ?? 0].map(csvCell).join(','));
  return `\ufeff${[head.join(','), ...lines].join('\r\n')}\r\n`;
}

/**
 * 停止・緊急停止・再開のあとに、運営者が会社の管理者へ自分で渡す案内の文（運営の画面からは送らない）。
 *
 * @param kind 何を伝えるか
 */
export function statusNoticeText(kind: 'suspend_scheduled' | 'lock' | 'resume', p: { name: string; effectiveAt?: string | null; reasonLabel: string }): string {
  const date = p.effectiveAt ? new Date(p.effectiveAt).toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'long', day: 'numeric' }) : '';
  if (kind === 'suspend_scheduled') {
    return [`${p.name} ご担当者様`, '', `M2Office のご利用を、${date}に停止いたします（理由: ${p.reasonLabel}）。`, '停止のあとも、これまでのデータの閲覧はできます。',
      '解除をご希望の場合は、このメールにご返信ください。'].join('\n');
  }
  if (kind === 'lock') {
    return [`${p.name} ご担当者様`, '', `M2Office のご利用を、安全のため一時的に停止いたしました（理由: ${p.reasonLabel}）。`, '停止の間はログインできません。データは保たれています。',
      '詳しくはあらためてご連絡いたします。'].join('\n');
  }
  return [`${p.name} ご担当者様`, '', 'M2Office のご利用を再開いたしました。これまでどおりお使いいただけます。'].join('\n');
}
