/**
 * @file 本人の受信トレイに届いたメールを、会社の問い合わせの記録に残す（仕様書 第9.5.1.1.4節 ①、ADR-0235）。
 *
 * 窓口のアカウントを持たない会社でも、`inquiry@` に届いた問い合わせが記録に残るようにする。本人が会話で頼んだ宛先だけを扱い、
 * メールの見回りの後に、窓口のメールと同じ見分けで問い合わせかを見る。会社の側に入るのは、問い合わせと見分けたものの要約と項目だけ。
 *
 * - 問い合わせでないと見分けたもの・AI が読めなかったものは、会社の側に何も残さない。AI が読めなかったものは、次の見回りで見る
 * - 返事は、本人が自分のメールの画面（か Gmail）から送る。送ったものは次の見回りで会話の履歴に入る。ここから返事は送らない
 * - 宛先の欄は送る人が書ける。残す手がかりにだけ使い、相手を信じる根拠にはしない（不変則 I-6）
 */

import { randomUUID } from 'node:crypto';
import { INQUIRIES_EXTENSION_ID, MAIL_LIMITS, canUseAgent, type User } from '@m2office/shared';
import type { MailConnector, MailHead, MailMessage } from '../connectors/types.js';
import type { MailItem as InquiryMail } from '../inquiries/mailbox.js';
import type { InquiryService } from '../inquiries/service.js';
import type { Repository } from '../repository/types.js';
import { arrivalLabel, arrivalOf, companyDomainOf, isCompanyGroup, resolveArrival } from './arrival.js';
import { domainOfAddress } from './learning.js';
import type { MailOwner, MailStore } from './store.js';
import { addressOf, sentByMe } from './watch.js';

/** 処理が使うもの。 */
export interface MailFilingDeps {
  repo: Repository;
  store: MailStore;
  mail: Pick<MailConnector, 'thread' | 'threadHeads'>;
  inquiries: Pick<InquiryService, 'store' | 'takeInboxMail' | 'takeInboxSent' | 'mailboxAddresses' | 'auditInbox'>;
}

/** 見回りをしていないわけ（`MailWatch.reasonNotToWatch` の答え）。 */
type NotWatching = 'inactive' | 'low' | 'paused' | 'not-connected' | null;

const DAY = 86_400_000;
/** 表示名（「山田 <a@b>」→「山田」）。 */
const displayName = (from: string) => from.replace(/\s*<[^>]*>\s*$/, '').replace(/^"|"$/g, '').trim();
const quoted = (addresses: string[]) => addresses.map((a) => `「${arrivalLabel(a)}」`).join('');

/** 会社の問い合わせに残す係。 */
export class MailFiling {
  constructor(private readonly deps: MailFilingDeps) {}

  private get inquiries() {
    return this.deps.inquiries.store;
  }

  /**
   * 問い合わせの記録を使える人（利用者のうち、有効な人だけ）。
   *
   * @returns 拡張機能が切なら `null`
   */
  private async members(tenantId: string): Promise<User[] | null> {
    const { repo } = this.deps;
    const settings = await repo.getTenantSettings(tenantId);
    if (!settings.inquiries.enabled) return null;
    const out: User[] = [];
    for (const u of await repo.listUsers(tenantId)) {
      if (u.status === 'active' && canUseAgent(settings.access, INQUIRIES_EXTENSION_ID, u.id, await repo.listUserGroupIds(tenantId, u.id))) out.push(u);
    }
    return out;
  }

  /** 残している宛先（`inquiry@` の形）。 */
  async kept(o: MailOwner): Promise<string[]> {
    return (await this.inquiries.inboxes(o.tenantId, o.userId)).map((b) => arrivalLabel(b.address));
  }

  /** 使えない人への答え。使えるなら `null`。 */
  private refusal(o: MailOwner, members: User[] | null): string | null {
    if (!members) return 'この会社では「問い合わせの記録」を使っていないため、残せません。使うには、管理者に「拡張機能」で入れてもらってください。';
    return members.some((u) => u.id === o.userId) ? null : 'あなたは「問い合わせの記録」を使えないため、残せません。使えるようにするには、管理者に頼んでください。';
  }

  /**
   * 宛先に届いたものを残す頼みに答える。残せるなら、だれに見えるようになるかを添えて、本人に確かめる。
   *
   * @param said 本人が言った宛先（`inquiry@` など）
   * @param request 本人の頼みの全文
   * @returns 答え。`confirm` があれば、本人の「はい」で {@link start} を呼ぶ
   */
  async ask(o: MailOwner, said: string, request: string, notWatching: NotWatching): Promise<{ text: string; confirm?: string }> {
    const members = await this.members(o.tenantId);
    const refused = this.refusal(o, members);
    if (refused) return { text: refused };
    const me = ((await this.deps.repo.findUserById(o.tenantId, o.userId))?.email ?? '').toLowerCase();
    const [local = '', domain = ''] = said.split('@');
    if (`${local}@${domain || domainOfAddress(me)}` === me) {
      return { text: 'あなたのふだんのアドレスに届いたものは残せません。受信トレイの全部が、会社の人に見えてしまうためです。1 通だけなら、メールを開いて「このメールも問い合わせに残して」と言ってください。' };
    }
    const address = resolveArrival(said, request, me);
    if (!address) return { text: `「${said}」は会社のドメインのアドレスではないため、残せません。` };
    const label = arrivalLabel(address);
    const held = await this.holder(o.tenantId, address, members!);
    if (held?.id === o.userId) return { text: `「${label}」に届いたものは、すでに会社の問い合わせにも残しています。やめるときは「問い合わせに残すのをやめて」と言ってください。` };
    if (held) return { text: `「${label}」に届いたものは、${held.displayName || held.email}さんがすでに会社の問い合わせに残しています。` };
    if ((await this.deps.inquiries.mailboxAddresses(o.tenantId)).includes(address)) return { text: `「${label}」に届いたものは、窓口のアカウントがすでに会社の問い合わせに残しています。` };
    if (notWatching === 'not-connected') return { text: 'Google につながっていないため、メールを見られません。個人設定の「Google 連携」でつないでから、もう一度言ってください。' };
    if (notWatching) return { text: 'いまはメールの見回りを止めているため、残せません。「またメールを見て」と言ってから、もう一度頼んでください。' };
    if (!await this.arrived(o, address)) return { text: `「${label}」に届いたメールを、まだ見たことがありません。1 通届いてから、もう一度言ってください。` };
    return {
      confirm: address,
      text: `「${label}」に届いたメールの要約が、問い合わせの記録を使える人（${members!.length} 人）みんなに見えるようになります。よいですか。`,
    };
  }

  /** その宛先に届いたメールを、一覧で見たことがあるか（片付いてから 7 日で消えるものは、見回りが覚えた宛先で見る）。 */
  private async arrived(o: MailOwner, address: string): Promise<boolean> {
    if ((await this.deps.store.watch(o))?.prefs.arrivals?.[address]) return true;
    const rows = [...await this.deps.store.openThreads(o), ...await this.deps.store.threadsSince(o, new Date(Date.now() - 30 * DAY).toISOString())];
    return rows.some((t) => t.arrivedTo === address);
  }

  /** その宛先を残している人。辞めた人・問い合わせの記録を使えなくなった人なら、その人の分を終えて `null`。 */
  private async holder(tenantId: string, address: string, members: User[]): Promise<User | null> {
    const row = (await this.inquiries.inboxes(tenantId)).find((b) => b.address === address);
    if (!row) return null;
    const user = members.find((u) => u.id === row.userId);
    if (!user) await this.inquiries.dropInboxes(tenantId, row.userId);
    return user ?? null;
  }

  /** 残し始める（本人が「はい」と答えた）。いま並んでいるものも、次の見回りで入れる。 */
  async start(o: MailOwner, address: string): Promise<string> {
    const refused = this.refusal(o, await this.members(o.tenantId));
    if (refused) return refused;
    const label = arrivalLabel(address);
    if (!await this.inquiries.takeInbox(o.tenantId, address, o.userId)) return `「${label}」に届いたものは、すでに会社の問い合わせに残しています。`;
    await this.deps.inquiries.auditInbox(o, 'start');
    const listed = (await this.deps.store.openThreads(o)).filter((t) => t.group !== 'waiting' && t.arrivedTo === address).length;
    return [
      `わかりました。これから「${label}」に届いた問い合わせは、会社の問い合わせにも残します。${listed ? `いま一覧にある ${listed} 件も、次にメールを見るときに確かめて入れます。` : ''}`,
      '返事は、いままでどおりメールの画面から送ってください。送ったことも記録に残ります。',
    ].join('\n');
  }

  /**
   * 残すのをやめる。残した問い合わせは消さない。
   *
   * @param said 本人が言った宛先。`null` なら全部
   */
  async stop(o: MailOwner, said: string | null): Promise<string> {
    const mine = await this.inquiries.inboxes(o.tenantId, o.userId);
    const address = said ? mine.find((b) => b.address === said || (said.endsWith('@') && arrivalLabel(b.address) === said))?.address : undefined;
    if (said && !address) return `「${said}」に届いたものは、会社の問い合わせに残していません。`;
    const dropped = await this.inquiries.dropInboxes(o.tenantId, o.userId, address);
    if (dropped.length) await this.deps.inquiries.auditInbox(o, 'stop');
    return dropped.length ? `わかりました。${quoted(dropped)}に届いたものを、会社の問い合わせに残すのをやめました。いままでに残したものは、そのままです。`
      : 'わかりました。いま、会社の問い合わせに残している宛先はありません。';
  }

  /**
   * 開いているメール 1 通を残す（見分けの見落としを、本人が足す。どの宛先に届いたものでもよい）。
   *
   * @param threadId 「このメール」が指すスレッド。分からなければ `null`
   */
  async add(o: MailOwner, threadId: string | null): Promise<string> {
    const refused = this.refusal(o, await this.members(o.tenantId));
    if (refused) return refused;
    const row = threadId ? await this.deps.store.thread(o, threadId) : null;
    if (!row) return 'どのメールのことか分かりませんでした。メールを開いてから、もう一度言ってください。';
    const me = await this.me(o);
    const heads = await this.deps.mail.threadHeads?.(o, row.threadId).catch(() => []) ?? [];
    const last = [...heads].reverse().find((h) => !sentByMe(h, me));
    const items = last ? await this.items(o, row.threadId, heads, row.arrivedTo) : null;
    const item = last ? items?.get(last.id) : null;
    if (!last || !item) return 'メールを Gmail から読めなかったため、残せませんでした。';
    const res = await this.deps.inquiries.takeInboxMail(o, { ...item, bulk: false }, row.arrivedTo || me, { asked: true });
    if (!res.inquiryId) return '問い合わせに残せませんでした。';
    await this.seen(o, row.threadId, last.id);
    const link = `[問い合わせを開く](/inquiries/${encodeURIComponent(res.inquiryId)})`;
    if (res.r === 'known') return `このメールは、すでに会社の問い合わせに残っています。\n\n${link}`;
    await this.answered(o, heads, last.id, items!, res.inquiryId, me);
    return `「${row.subject}」を会社の問い合わせに残しました。${res.r === 'appended' ? '同じお客様の、対応中の問い合わせに足しています。' : ''}\n\n${link}`;
  }

  /**
   * 見回りの後に、残す宛先に届いたものと、残した問い合わせの続きを入れる。
   *
   * @param touched この見回りで見出しを読んだスレッド（古い順の見出し）
   * @param arrivals 別名かグループか（見出しを読めない接続口のため）
   * @returns 問い合わせに入れたメールの数（送ったものを含む）
   */
  async follow(o: MailOwner, touched: ReadonlyMap<string, MailHead[]>, arrivals: Record<string, 'alias' | 'group'>, now: Date): Promise<number> {
    const boxes = new Map((await this.inquiries.inboxes(o.tenantId, o.userId)).map((b) => [b.address, b]));
    // まだ見分けていないもの（並んでいて、最後のメールに印が無い）。始めたときの分と、前の見回りで AI が読めなかった分が入る
    const pending = (await this.deps.store.openThreads(o)).filter((t) => t.group !== 'waiting' && t.inquirySeen !== t.lastMessageId);
    const followed = await this.inquiries.followedThreads(o.tenantId, o.userId, [...new Set([...touched.keys(), ...pending.map((t) => t.threadId)])]);
    if (!boxes.size && !followed.size) return 0;
    if (this.refusal(o, await this.members(o.tenantId))) {
      await this.lostAccess(o, now);
      return 0;
    }
    const me = await this.me(o);
    let n = 0;
    for (const [threadId, { inquiryId, to }] of followed) {
      const heads = await this.headsOf(o, threadId, touched);
      if (heads.length) n += await this.continue(o, heads, inquiryId, to, me);
    }

    // 残す宛先に届いたもの。並んでいるものと、並ぶ前に返事をしたもの
    const colleagues = new Set((await this.deps.repo.listUsers(o.tenantId)).map((u) => u.email.toLowerCase()).filter((a) => a !== me));
    const listed = new Map(pending.filter((t) => boxes.has(t.arrivedTo)).map((t) => [t.threadId, t]));
    const oldest = now.getTime() - MAIL_LIMITS.doneKeepDays * DAY;
    let looked = 0;
    for (const threadId of new Set([...touched.keys(), ...listed.keys()])) {
      if (followed.has(threadId) || looked >= MAIL_LIMITS.classifyPerTick) continue;
      const heads = await this.headsOf(o, threadId, touched);
      const last = [...heads].reverse().find((h) => !sentByMe(h, me));
      if (!last || last.labels.includes('SPAM') || last.labels.includes('TRASH')) continue;
      const row = listed.get(threadId);
      const to = row?.arrivedTo || arrivalOf(last, me, colleagues)?.address || '';
      const box = boxes.get(to);
      if (!box) continue;
      if (!row) {
        // 一覧に並んでいないものは、頼まれた後に届いたものだけ（古いメールは、ラベルが変わっただけでも見回りに出てくる）
        if (last.receivedAt < box.createdAt || Date.parse(last.receivedAt) < oldest) continue;
        if ((await this.deps.store.thread(o, threadId))?.inquirySeen === last.id) continue;
      }
      const group = last.listId === undefined ? arrivals[to] === 'group' : isCompanyGroup(last.listId, companyDomainOf(me));
      // 配信のメールと、社内の人からのものは、推論を呼ばずに問い合わせでないとする
      if ((last.bulk && !group) || colleagues.has(addressOf(last.from)) || addressOf(last.from) === me) {
        await this.seen(o, threadId, last.id);
        continue;
      }
      const items = await this.items(o, threadId, heads, to);
      const item = items?.get(last.id);
      if (!item) continue;
      looked += 1;
      const res = await this.deps.inquiries.takeInboxMail(o, item, to);
      // AI が読めなかったものは印を付けず、次の見回りで見る
      if (res.r === 'unread') continue;
      await this.seen(o, threadId, last.id);
      if ((res.r === 'created' || res.r === 'appended') && res.inquiryId) n += 1 + await this.answered(o, heads, last.id, items!, res.inquiryId, me);
    }
    return n;
  }

  /** 残した問い合わせの続き（お客様の返事と、本人の返事）を足す。残したメールより前のものは足さない。 */
  private async continue(o: MailOwner, heads: MailHead[], inquiryId: string, to: string, me: string): Promise<number> {
    const known: boolean[] = [];
    for (const h of heads) known.push(await this.inquiries.inboxSeen(o.tenantId, o.userId, { id: h.id, date: h.receivedAt, direction: sentByMe(h, me) ? 'out' : 'in' }));
    const first = known.indexOf(true);
    const fresh = heads.filter((h, i) => first >= 0 && i > first && !known[i] && !h.labels.includes('SPAM') && !h.labels.includes('TRASH') && !h.labels.includes('DRAFT'));
    const threadId = heads[0]!.threadId;
    const last = [...heads].reverse().find((h) => !sentByMe(h, me));
    if (!fresh.length) {
      if (last) await this.seen(o, threadId, last.id);
      return 0;
    }
    const items = await this.items(o, threadId, heads, to);
    if (!items) return 0;
    let n = 0;
    for (const h of fresh) {
      const item = items.get(h.id);
      if (!item) continue;
      if (sentByMe(h, me)) n += await this.deps.inquiries.takeInboxSent(o, item, inquiryId) ? 1 : 0;
      else {
        const res = await this.deps.inquiries.takeInboxMail(o, item, to);
        // AI が読めなかったら、印を付けずに止める（次の見回りで、ここから順に見る）
        if (res.r === 'unread') return n;
        n += res.r === 'appended' || res.r === 'created' ? 1 : 0;
      }
    }
    if (last) await this.seen(o, threadId, last.id);
    return n;
  }

  /** 残したメールの後に、本人がもう送っていた返事を足す。 */
  private async answered(o: MailOwner, heads: MailHead[], after: string, items: Map<string, InquiryMail>, inquiryId: string, me: string): Promise<number> {
    let n = 0;
    for (const h of heads.slice(heads.findIndex((x) => x.id === after) + 1)) {
      const item = items.get(h.id);
      if (item && sentByMe(h, me) && !h.labels.includes('DRAFT') && await this.deps.inquiries.takeInboxSent(o, item, inquiryId)) n += 1;
    }
    return n;
  }

  /** 使えなくなった人の分を終え、本人に 1 度だけ知らせる（使えるように戻っても、勝手に再開しない）。 */
  private async lostAccess(o: MailOwner, now: Date): Promise<void> {
    const dropped = await this.inquiries.dropInboxes(o.tenantId, o.userId);
    if (!dropped.length) return;
    await this.deps.inquiries.auditInbox(o, 'stop', 'no-access');
    await this.deps.repo.createNotification({
      id: randomUUID(), tenantId: o.tenantId, userId: o.userId, kind: 'inquiry', title: 'メールを問い合わせに残すのを止めました',
      body: `「問い合わせの記録」を使えなくなったため、${quoted(dropped)}に届いたものを会社の問い合わせに残すのを止めました。使えるようになったら、秘書にもう一度頼んでください。`,
      runId: null, readAt: null, createdAt: now.toISOString(),
    });
  }

  private async me(o: MailOwner): Promise<string> {
    return ((await this.deps.repo.findUserById(o.tenantId, o.userId))?.email ?? '').toLowerCase();
  }

  /** 見分け終えた印を、一覧の行に付ける（行が無ければ何もしない）。 */
  private async seen(o: MailOwner, threadId: string, messageId: string): Promise<void> {
    const row = await this.deps.store.thread(o, threadId);
    if (row && row.inquirySeen !== messageId) await this.deps.store.saveThread(o, { ...row, inquirySeen: messageId });
  }

  /** スレッドの見出し（この見回りで読んだものがあれば、それを使う）。読めなければ空。 */
  private async headsOf(o: MailOwner, threadId: string, touched: ReadonlyMap<string, MailHead[]>): Promise<MailHead[]> {
    return touched.get(threadId) ?? await this.deps.mail.threadHeads?.(o, threadId).catch(() => []) ?? [];
  }

  /** スレッドのメールを、問い合わせの取り込みに渡す形にする。本文は渡すだけで、残さない。読めなければ `null`。 */
  private async items(o: MailOwner, threadId: string, heads: MailHead[], to: string): Promise<Map<string, InquiryMail> | null> {
    const got = await this.deps.mail.thread?.(o, threadId).catch(() => null);
    if (!got?.length) return null;
    const byId = new Map(heads.map((h) => [h.id, h]));
    return new Map(got.map((m) => [m.id, inquiryMail(m, byId.get(m.id), threadId, to)]));
  }
}

/** 1 通を、窓口のメールと同じ形にする。 */
function inquiryMail(m: MailMessage, head: MailHead | undefined, threadId: string, to: string): InquiryMail {
  const from = addressOf(m.from);
  // Google グループは、差出人をグループの名前に書き換えることがある。そのときは Reply-To を見て、無ければ分からないままにする
  const reply = m.replyTo ? addressOf(m.replyTo) : from;
  return {
    id: m.id, threadId, from: m.from, fromName: displayName(m.from).replace(/^'(.+)' via .+$/, '$1'), fromAddress: from, replyAddress: reply === to ? '' : reply,
    to: [...(head?.to ?? []), ...(head?.cc ?? [])].map(addressOf), subject: m.subject, date: m.receivedAt, messageIdHeader: '', references: '', body: m.body, bulk: false,
  };
}
