/**
 * @file Google の MCP のメールの道具が返す形と、前回からの分の探し方（仕様書 第14.3.6.5節・第14.3.6.7節）。
 *
 * 本人のメールの接続口（`mcp.ts`）と、問い合わせの窓口のアカウント（`inquiries/mailbox-mcp.ts`）が同じものを使う。
 */

import type { GoogleMcpClient } from '../../google/agent/client.js';
import { noteGoogleGap } from '../../google/agent/scope.js';
import type { ConnectorPrincipal, MailHead, MailSummary } from '../types.js';
import { decodeEntities } from './mime.js';

/** 1 回の検索で受け取るスレッドの数の上限（Google の決まり）。 */
export const THREADS_MAX = 50;
/** 見回りで、前回からの分を探す頁の上限。 */
const SINCE_PAGES = 4;

/** 仕事のやり取りになりうるスレッド（第44.18節）。配信と自動の振り分けの先は、推論を呼ばずに Gmail の側で除く。REST 版も同じものを使う。 */
export const CONVERSATION_MAIL = '-in:drafts -in:chats -category:promotions -category:social -category:updates -category:forums';

/** Google が検索の結果から省いたわけ。迷惑メールは、もともと見ない範囲なので知らせない。 */
const OMITTED_LABELS: Record<string, string> = {
  CONFIDENTIAL: '情報保護モード', ENCRYPTED: '暗号化', SUSPICIOUS_SENDER: '送信元が疑わしい', SUSPICIOUS_CONTENT: '中身が疑わしい',
  PROMPT_INJECTION_SUSPECTED: 'AI への指示が混ざっている疑い', DATA_PROTECTION_POLICY: '会社のデータの保護の決まり',
};

export interface McpMessage {
  id?: string; threadId?: string; sender?: string; subject?: string; snippet?: string; date?: string; internalDate?: string;
  toRecipients?: string[]; ccRecipients?: string[]; attachments?: { filename?: string }[];
  labelIds?: string[]; plaintextBody?: string; htmlBody?: string; addressDisplayNames?: { emailAddress?: string; displayName?: string }[];
}
export interface McpThread { id?: string; messages?: McpMessage[]; messageCount?: number }

/** 検索の日付（`YYYY/MM/DD`）。時差で漏れないよう 1 日前からにし、細かい時刻は受け取ってから絞る。 */
export function searchDay(ms: number): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date(ms - 86_400_000)).replaceAll('-', '/');
}

export function receivedMs(m: McpMessage): number {
  const n = Number(m.internalDate);
  return m.internalDate && Number.isFinite(n) ? n : Date.parse(m.date ?? '');
}

export function toSummary(m: McpMessage, threadId: string | undefined): MailSummary {
  const labels = m.labelIds ?? [];
  const sender = m.sender ?? '';
  const name = m.addressDisplayNames?.find((a) => a.emailAddress === sender)?.displayName;
  const at = receivedMs(m);
  const thread = m.threadId ?? threadId;
  return {
    id: m.id ?? '', ...(thread ? { threadId: thread } : {}),
    from: name ? `${name} <${sender}>` : sender,
    subject: m.subject || '（件名なし）', snippet: decodeEntities(m.snippet ?? ''),
    receivedAt: Number.isFinite(at) ? new Date(at).toISOString() : '', unread: labels.includes('UNREAD'), labels,
  };
}

/** 見出しだけの形。配信のメールの印（`List-Unsubscribe` など）は道具が返さないので、プロモーションのラベルだけで見分ける。 */
export function toHead(m: McpMessage, threadId: string): MailHead {
  const s = toSummary(m, threadId);
  const named = (v: string) => {
    const name = m.addressDisplayNames?.find((a) => a.emailAddress === v)?.displayName;
    return name ? `${name} <${v}>` : v;
  };
  return {
    id: s.id, threadId, from: s.from, to: (m.toRecipients ?? []).map(named), cc: (m.ccRecipients ?? []).map(named),
    subject: s.subject, snippet: s.snippet, receivedAt: s.receivedAt, labels: s.labels, bulk: s.labels.includes('CATEGORY_PROMOTIONS'),
  };
}

/** 省かれたメールがあれば控える（黙って捨てると、すべて読めたように見える）。 */
export function noteOmitted(res: Record<string, unknown>): void {
  const counts = ((res['omittedContent'] as { omittedReasonCounts?: { reason?: string; omittedCount?: number }[] } | undefined)?.omittedReasonCounts ?? [])
    .filter((c) => c.reason !== 'SPAM' && (c.omittedCount ?? 0) > 0);
  if (!counts.length) return;
  const why = counts.map((c) => `${OMITTED_LABELS[c.reason ?? ''] ?? '理由は分かりません'} ${c.omittedCount} 件`).join('・');
  noteGoogleGap(`Google が安全のために省いたメールがあります（${why}。ほかにもあるかもしれません）。AI からは読めないので、本人に Gmail で確かめてもらってください`);
}

/**
 * `since`（ミリ秒）から後に、条件 `scope` に合うメールが増えたスレッド。ふつうは検索 1 回（10 回ぶん）で済む。
 *
 * @remarks 検索は 1 スレッドに 5 通までしか返さない。すべて返っていれば `heads` に入れ、足りなければ読む側に取り直させる
 */
export async function threadsSince(client: Pick<GoogleMcpClient, 'call'>, p: ConnectorPrincipal, scope: string, since: number): Promise<{ threadIds: string[]; heads: Map<string, MailHead[]> }> {
  const query = `(${scope}) after:${searchDay(since)}`;
  const found: { id: string; heads: MailHead[]; whole: boolean; fresh: boolean }[] = [];
  let pageToken = '';
  for (let i = 0; i < SINCE_PAGES; i++) {
    const res = await client.call(p, 'gmail', 'search_threads', { query, pageSize: THREADS_MAX, view: 'THREAD_VIEW_MINIMAL', ...(pageToken ? { pageToken } : {}) });
    noteOmitted(res);
    const page = ((res['threads'] ?? []) as McpThread[]).filter((t) => t.id).map((t) => {
      const heads = (t.messages ?? []).map((m) => toHead(m, t.id!)).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
      return { id: t.id!, heads, whole: heads.length > 0 && (t.messageCount ?? heads.length) <= heads.length, fresh: heads.some((h) => Date.parse(h.receivedAt) >= since) };
    });
    found.push(...page);
    pageToken = String(res['nextPageToken'] ?? '');
    // 新しい順に返るので、前に見た分まで来ていれば、続きは要らない
    if (!pageToken || page.some((t) => t.whole && !t.fresh)) break;
  }
  // 5 通を超えるスレッドは、新しい 1 通が返っていないことがある。前に見た分より上に並んでいれば、変わったかもしれないので取り直させる
  const firstOld = found.findIndex((t) => t.whole && !t.fresh);
  const edge = Math.max(firstOld < 0 ? found.length : firstOld, found.findLastIndex((t) => t.fresh));
  const changed = found.filter((t, i) => t.fresh || (!t.whole && i < edge));
  return { threadIds: [...new Set(changed.map((t) => t.id))], heads: new Map(changed.filter((t) => t.whole).map((t) => [t.id, t.heads])) };
}
