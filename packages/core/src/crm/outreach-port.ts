/**
 * @file 配った案内を読む口（仕様書 第60.19.4節、ADR-0230）。まとめてのメール・お知らせ・LINE・Web の分析の側の記録から、
 * 効果を数えるのに要るものだけを読む。写さずに読むだけにし、本文は AI に見せるためだけに渡す（置き場に残さない）。
 *
 * - 本人のまとめてのメールは、本人として読む（ほかの人のものは、データベースの行単位の分離で読めない）
 * - 返事は、送った口（本人の Gmail か、窓口のアカウント）に届いたものだけを、送ったメールのスレッドか題名で見分ける
 * - 読めないときは `null` を返す。0 件とは言わない
 */

import type { CrmLineStats, CrmOutreachChannel, CrmOutreachSource } from '@m2office/shared';
import type { AnnouncementStore } from '../announcements/store.js';
import { renderBulk, type BulkMail, type BulkMailStore } from '../cards/bulk.js';
import type { WorkspaceConnector } from '../connectors/types.js';
import type { GooglePatrol } from '../google/agent/patrol.js';
import { openLine, type LineDeps } from '../inquiries/line.js';
import type { InquiryStore } from '../inquiries/store.js';
import type { Repository } from '../repository/types.js';
import { openWebData, type WebDataDeps } from '../web-review/data.js';
import { emailsIn } from './match.js';

const DAY = 86_400_000;

/** 案内のメールを受け取った 1 人。 */
export interface OutreachRecipient {
  contactId: string | null;
  email: string;
  sentAt: string;
  threadId: string | null;
  /** 宛名を差し込んだ後の題名（返信の題名と比べる）。 */
  subject: string;
}

/** 配った案内 1 つ（読んだ直後の形）。 */
export interface SentOutreach {
  source: CrmOutreachSource;
  sourceId: string;
  title: string;
  /** AI に見せるための本文（置き場には残さない）。 */
  body: string;
  sentAt: string;
  channels: CrmOutreachChannel[];
  advertising: boolean;
  /** 会社として出したもの（お知らせ）か。 */
  company: boolean;
  /** 送った人（メールなら、メールの持ち主）。 */
  senderId: string;
  recipients: OutreachRecipient[];
  /** メールを送った口。 */
  mailFrom: 'gmail' | 'mailbox' | null;
  line: { sent: number | null; requestId: string | null } | null;
  /** 公開した記事の URL（下書き・URL の分からないものは `null`）。 */
  webLink: string | null;
}

/** 届いた返事 1 つ。 */
export interface OutreachReply {
  email: string;
  at: string;
  /** 窓口に届いて、問い合わせにもなっているとき、その ID（問い合わせとしては数えない）。 */
  inquiryId: string | null;
}

/** 配った案内を読む口。 */
export interface CrmOutreachPort {
  /** この日時より後に配ったもの（お知らせと、人ごとのまとめてのメール）。 */
  sent(tenantId: string, since: string): Promise<SentOutreach[]>;
  /** この日時より後に届いた返事。読む許しが無ければ `null`、いまは読む番でなければ `'later'`（次の見回りで読む）。 */
  replies(tenantId: string, o: SentOutreach, since: string, now: Date): Promise<OutreachReply[] | null | 'later'>;
  /** 配信を停止した人（ほかの CRM から取り込んだものは除く）。 */
  optOuts(tenantId: string): Promise<{ email: string; at: string }[]>;
  lineStats(tenantId: string, requestId: string): Promise<CrmLineStats | null>;
  /** 記事が見られた数。Webの分析を使っていない・ページを見分けられない・読めないときは `null`。 */
  webViews(tenantId: string, link: string, from: string, to: string): Promise<number | null>;
}

/** 返信・転送の印を除いた題名（比べるため）。 */
export function plainSubject(subject: string): string {
  let s = subject.normalize('NFKC').trim();
  for (;;) {
    const next = s.replace(/^(?:re|fw|fwd|aw|返信|転送)\s?:/i, '').trimStart();
    if (next === s) return s.replace(/\s+/g, ' ').trim();
    s = next;
  }
}

/** 人が書いた返事でないもの（自動の返信・不在・届かなかった知らせ）と、配信を止めるだけの返信。 */
const NOT_REPLY = /自動返信|自動応答|不在(?:の|通知|連絡)|out of office|automatic reply|auto-?reply|undeliver|delivery status|配信停止|配信を停止|配信不要|unsubscribe/i;

/** 返事として数えてよいか。 */
export const isRealReply = (subject: string, snippet = ''): boolean => !NOT_REPLY.test(`${subject}\n${snippet.slice(0, 200)}`);

/** 記事のページのパス。トップや `?p=` の仮の URL のように、記事を見分けられなければ `null`。 */
export function articlePath(link: string): string | null {
  try {
    const u = new URL(link);
    return u.pathname === '/' || !u.pathname ? null : decodeURI(u.pathname);
  } catch {
    return null;
  }
}

const chunks = <T>(list: readonly T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));
const day = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);

/** 会社の置き場から、配った案内を読む口を作る。使っていない業務は省いてよい。 */
export function crmOutreachPortFrom(deps: {
  repo: Repository;
  bulkMail: Pick<BulkMailStore, 'sentMails' | 'listRecipients' | 'listOptOuts'>;
  announcements: Pick<AnnouncementStore, 'list' | 'outputs'>;
  inquiries: Pick<InquiryStore, 'arrivedOn'>;
  mail: WorkspaceConnector['mail'];
  /** その会社の出どころ（`mock` なら、許可を確かめずに見本を読む）。 */
  sourceFor(tenantId: string): string;
  patrol?: Pick<GooglePatrol, 'connection' | 'turn'>;
  line?: LineDeps;
  web?: WebDataDeps;
}): CrmOutreachPort {
  const { repo, bulkMail } = deps;

  /** 本人のメールを読む許しがあるか。 */
  const canRead = async (tenantId: string, userId: string): Promise<boolean> => {
    if (deps.sourceFor(tenantId) !== 'google') return true;
    const p = { tenantId, userId };
    const c = await (deps.patrol ? deps.patrol.connection(p) : repo.getGoogleConnection(tenantId, userId)).catch(() => null);
    return !!c?.scopes.includes('gmail.readonly');
  };

  const mailOf = async (tenantId: string, m: BulkMail): Promise<OutreachRecipient[]> => (await bulkMail.listRecipients({ tenantId, userId: m.ownerUserId }, m.id))
    .filter((r) => r.status === 'sent' && r.sentAt)
    .map((r) => ({ contactId: r.contactId, email: r.email.toLowerCase(), sentAt: r.sentAt!, threadId: r.threadId ?? null, subject: renderBulk(m.subject, r) }));

  return {
    async sent(tenantId, since) {
      const mails = new Map<string, BulkMail>();
      // 送り終えるまで日をまたぐことがあるので、承認した日時では少し前から見る
      const from = new Date(Date.parse(since) - 7 * DAY).toISOString();
      for (const u of await repo.listUsers(tenantId)) for (const m of await bulkMail.sentMails({ tenantId, userId: u.id }, from)) mails.set(m.id, m);
      const out: SentOutreach[] = [];
      const firstOf = (list: OutreachRecipient[]) => list.map((r) => r.sentAt).sort()[0] ?? null;

      for (const a of await deps.announcements.list(tenantId, 1000)) {
        if (!a.publishedAt || a.publishedAt < from) continue;
        const done = (await deps.announcements.outputs(tenantId, a.id)).filter((o) => o.status === 'done' || o.status === 'ended');
        const of = (c: CrmOutreachChannel) => done.find((o) => o.channel === c) ?? null;
        const [mail, line, web] = [of('mail'), of('line'), of('web')];
        const bulk = mail?.result.bulkMailId ? mails.get(mail.result.bulkMailId) ?? null : null;
        if (bulk) mails.delete(bulk.id);
        const recipients = bulk ? await mailOf(tenantId, bulk) : [];
        const webOut = !!web && !web.result.draft;
        const channels: CrmOutreachChannel[] = [...(recipients.length ? ['mail' as const] : []), ...(webOut ? ['web' as const] : []), ...(line ? ['line' as const] : [])];
        const sentAt = [firstOf(recipients), line?.doneAt, webOut ? web.doneAt : null].filter((x): x is string => !!x).sort()[0] ?? a.publishedAt;
        // サイネージだけのお知らせは、相手も反応も分からないので数えない
        if (!channels.length || sentAt < since) continue;
        out.push({
          source: 'announcement', sourceId: a.id, title: a.title, body: a.body, sentAt, channels, advertising: bulk?.advertising !== false, company: true,
          senderId: bulk?.ownerUserId ?? a.createdBy, recipients, mailFrom: bulk ? (bulk.fromMailbox ? 'mailbox' : 'gmail') : null,
          line: line ? { sent: line.result.sent ?? null, requestId: line.result.requestId ?? null } : null, webLink: webOut ? web.result.link ?? null : null,
        });
      }
      for (const m of mails.values()) {
        const recipients = await mailOf(tenantId, m);
        const sentAt = firstOf(recipients);
        if (!sentAt || sentAt < since) continue;
        out.push({
          source: 'bulk', sourceId: m.id, title: renderBulk(m.subject, { name: '〇〇', company: '〇〇' }).trim() || 'まとめてのメール', body: m.body, sentAt, channels: ['mail'], advertising: m.advertising !== false,
          company: false, senderId: m.ownerUserId, recipients, mailFrom: m.fromMailbox ? 'mailbox' : 'gmail', line: null, webLink: null,
        });
      }
      return out;
    },

    async replies(tenantId, o, since, now) {
      const byThread = new Map(o.recipients.flatMap((r) => (r.threadId ? [[r.threadId, r] as const] : [])));
      if (o.mailFrom === 'mailbox') {
        // 窓口のアカウントに届いたメールは、問い合わせの記録がもう読んでいる
        if (!byThread.size) return null;
        return (await deps.inquiries.arrivedOn(tenantId, [...byThread.keys()])).filter((m) => m.receivedAt > since && isRealReply(m.subject))
          .map((m) => ({ email: byThread.get(m.threadId)!.email, at: m.receivedAt, inquiryId: m.inquiryId }));
      }
      const who = { tenantId, userId: o.senderId };
      if (!o.recipients.length || !(await canRead(tenantId, o.senderId))) return null;
      if (deps.patrol && !await deps.patrol.turn(who, 'light', `outreach:${o.sourceId}`, now)) return 'later';
      const byEmail = new Map(o.recipients.map((r) => [r.email, r]));
      const out: OutreachReply[] = [];
      for (const part of chunks([...byEmail.keys()].filter((e) => /^[^\s"(){}]+@[^\s"(){}]+$/.test(e)), 10)) {
        const found = await deps.mail.search(who, { query: `from:(${part.join(' OR ')}) after:${Math.floor(Date.parse(since) / 1000)}`, limit: 50 });
        for (const m of found) {
          // スレッドのいちばん新しい 1 通だけが返る口では、差出人がこちらのこともある。送ったメールのスレッドに相手の 1 通があると分かれば、その人の返事とみなす
          const from = byEmail.get(emailsIn(m.from)[0] ?? '') ?? byThread.get(m.threadId ?? '');
          if (from && m.receivedAt > from.sentAt && m.receivedAt > since && isRealReply(m.subject, m.snippet)
            && (m.threadId && m.threadId === from.threadId || plainSubject(m.subject) === plainSubject(from.subject))) out.push({ email: from.email, at: m.receivedAt, inquiryId: null });
        }
      }
      return out;
    },

    optOuts: async (tenantId) => (await bulkMail.listOptOuts(tenantId, '', 100_000)).filter((x) => x.source !== 'import').map((x) => ({ email: x.email.toLowerCase(), at: x.createdAt })),

    async lineStats(tenantId, requestId) {
      const opened = deps.line ? await openLine(deps.line, tenantId).catch(() => null) : null;
      return opened ? opened.client.broadcastStats(requestId) : null;
    },

    async webViews(tenantId, link, from, to) {
      const path = articlePath(link);
      const w = (await repo.getTenantSettings(tenantId)).webReview;
      if (!deps.web || !path || !w?.enabled || !w.property) return null;
      try {
        const data = await openWebData(deps.web, tenantId);
        if (!data) return null;
        const key = (p: string) => { try { return decodeURI(p).replace(/\/+$/, ''); } catch { return p; } };
        const rows = await data.report(w.property.id, {
          start: day(from), end: day(to), metrics: ['screenPageViews'], dimensions: ['pagePath'], limit: 100, filter: { dimension: 'pagePath', contains: encodeURI(path).replace(/\/$/, '') },
        });
        return rows.filter((r) => key(r.dims[0] ?? '') === key(path)).reduce((n, r) => n + (r.values[0] ?? 0), 0);
      } catch {
        return null;
      }
    },
  };
}
