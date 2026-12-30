/**
 * @file お客様の側の人 1 人の記録を集める・まとめる・削除する（仕様書 第60.18.10節・第60.18.18節、ADR-0229）。
 *
 * 本人から「自分の記録を見せて」「消して」と求められたときに、会社の管理者が使う。
 *
 * - 同じ人の見分けは、メールアドレス・携帯電話・氏名と会社名（第33.21節と同じ考え方）。推論は使わない
 * - **迷うものは出したうえで、初めは選ばない**（別の人の記録を、本人に渡したり消したりしないため）。決めるのは管理者
 * - 見せる人を決めたお客様は、依頼者が入っているものだけを出す。入っていないものは、お客様の名前だけを示す（第60.18.2節）
 * - 帳簿の保存の決まりがある書類（第42.6節）は残し、残した数を示す
 * - 記録に書かれた文はデータとして扱う（不変則 I-6）
 */

import {
  CRM_EVENT_KIND_LABELS, INQUIRY_CHANNEL_LABELS, type Contact, type CrmLink, type CrmPerson, type CrmPersonItem, type CrmPersonRecord,
  type Inquiry, type InquiryEvent, type InquiryReply,
} from '@m2office/shared';
import type { CardService } from '../cards/service.js';
import type { ContactStore } from '../cards/store.js';
import type { DocBlock } from '../files/docx.js';
import type { InquiryStore } from '../inquiries/store.js';
import type { Repository } from '../repository/types.js';
import { partyKey, type SalesDocStore } from '../sales-docs/store.js';
import { nameKeyOf, personKeyOf } from './match.js';
import type { CrmSourceDoc, CrmSourceOrder, CrmSources } from './sources.js';
import { ALL_DEALS } from './store.js';
import type { StoredSurvey } from './survey-store.js';
import type { CrmErasure, CrmStore, StoredAccount, StoredDeal, StoredEvent, StoredFollowup } from './store.js';

/** 問い合わせ 1 件と、その中のやり取り。 */
export interface CrmPersonInquiry {
  inquiry: Inquiry;
  events: InquiryEvent[];
  replies: InquiryReply[];
}

/** 問い合わせの相手を探す手がかり。 */
export interface CrmPersonKey {
  names: string[];
  company: string;
  emails: string[];
  phones: string[];
  contactIds: string[];
}

/** 名刺と問い合わせを読み、削除する口（顧客管理は記録の元を書き換えないので、ここだけを別に渡す）。 */
export interface CrmPersonPort {
  /** 会社で共有の名刺の連絡先のすべて。 */
  cards(tenantId: string): Promise<Contact[]>;
  /** 会社で共有の名刺を、画像ごと消す。 @returns 消せたか */
  removeCard(who: { tenantId: string; userId: string }, id: string): Promise<boolean>;
  /** 「自分だけ」の名刺に同じ人がいる利用者（知らせを送るためだけに使う）。 */
  privateHolders(tenantId: string, p: { emails: string[]; name: string; company: string }): Promise<{ userId: string; contactId: string }[]>;
  inquiries(tenantId: string, key: CrmPersonKey): Promise<CrmPersonInquiry[]>;
  /** 問い合わせを、やり取り・次にやること・返事ごと消す。 @returns 消した数 */
  removeInquiries(tenantId: string, ids: string[]): Promise<number>;
  /** 宛先に当たる販売の書類（種類を問わない）と受注の数。 */
  papers(tenantId: string, hit: (party: { name: string; person: string; email: string }) => boolean): Promise<{ docs: number; orders: number }>;
}

const digits = (s: string) => s.replace(/\D/g, '');
const flat = (s: string) => s.normalize('NFKC').replace(/[\s　・]/g, '');
const lower = (s: string) => s.trim().toLowerCase();

/** 会社の置き場から、名刺と問い合わせの口を作る。 */
export function crmPersonPortFrom(deps: { contacts: ContactStore; cards: CardService; inquiries: InquiryStore; salesDocs: SalesDocStore; repo: Repository }): CrmPersonPort {
  return {
    cards: async (tenantId) => (await deps.contacts.listCompanyContacts({ tenantId, userId: 'system:crm' })).map((c) => c.contact),
    async removeCard(who, id) {
      const user = await deps.repo.findUserById(who.tenantId, who.userId);
      if (!user || (await deps.cards.trash(who, user, id)) !== null) return false;
      return (await deps.cards.purgeNow(who, user, id)) === null;
    },
    privateHolders: (tenantId, p) => deps.contacts.privateHolders(tenantId, p),
    async inquiries(tenantId, key) {
      const none = { contactId: null, email: '', phone: '', lineUserId: null, name: '', company: '' };
      const ids = new Set<string>();
      const add = async (k: Partial<typeof none> | { contactId: string } | { lineUserId: string }) => { for (const id of await deps.inquiries.personInquiries(tenantId, { ...none, ...k })) ids.add(id); };
      for (const email of key.emails) await add({ email });
      for (const phone of key.phones) await add({ phone });
      for (const contactId of key.contactIds) await add({ contactId });
      for (const name of key.names) await add({ name, company: key.company });
      for (const id of [...ids]) { const lineUserId = await deps.inquiries.lineUserIdOf(tenantId, id); if (lineUserId) await add({ lineUserId }); }
      const out: CrmPersonInquiry[] = [];
      for (const id of ids) {
        const inquiry = await deps.inquiries.get(tenantId, id);
        if (inquiry) out.push({ inquiry, events: await deps.inquiries.events(tenantId, id), replies: await deps.inquiries.replies(tenantId, id) });
      }
      return out;
    },
    removeInquiries: (tenantId, ids) => deps.inquiries.erase(tenantId, ids),
    async papers(tenantId, hit) {
      const [docs, orders] = await Promise.all([
        deps.salesDocs.listDocs(tenantId, { withSuperseded: true, limit: 20_000 }), deps.salesDocs.listOrders(tenantId, { limit: 20_000 }),
      ]);
      return { docs: docs.filter((d) => hit(d.party)).length, orders: orders.filter((o) => hit(o.party)).length };
    },
  };
}

// ───────────────────────── 名前の見分け ─────────────────────────

const HONORIFIC = '(?:様|さま|さん|氏|殿|君|くん|先生|社長|会長|専務|常務|部長|次長|課長|係長|主任|店長|院長|所長|代表|担当)';
const KANJI = /^[\p{Script=Han}々ヶ]+$/u;
const quote = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
/** 字の間に空白があっても当たる形（「山田 太郎」と「山田太郎」）。 */
const spaced = (s: string) => [...s].map(quote).join('[\\s　]*');

/** 名字になりうる頭の部分。空白で分かれていればその前、漢字だけなら長さから。 */
function familiesOf(name: string): string[] {
  const parts = name.normalize('NFKC').trim().split(/[\s　]+/);
  if (parts.length > 1) return parts[0]! ? [parts[0]!] : [];
  const w = parts[0] ?? '';
  if (!KANJI.test(w)) return [];
  if (w.length <= 2) return [w];
  return w.length === 3 ? [w.slice(0, 2), w.slice(0, 1)] : w.length === 4 ? [w.slice(0, 2)] : [w.slice(0, 2), w.slice(0, 3)];
}

/** 語の切れ目（空白・改行・会社名）を「／」にする。「見本商事山田様」と「小山田様」を分けるために、名字の前の字を見る。 */
function apart(text: string, companies: string[]): string {
  let t = text.normalize('NFKC');
  for (const c of companies) { const k = c.normalize('NFKC').trim(); if (k.length >= 2) t = t.split(k).join('／'); }
  return t.replace(/\s/g, '／');
}

/** 文の中に、その人が書かれているか。`sure` は氏名かアドレス、`maybe` は名字に別の字が続いていて、別の人かもしれない。 */
export function mentionOf(text: string, p: { names: string[]; emails?: string[] }, companies: string[] = []): 'sure' | 'family' | 'maybe' | null {
  const low = text.toLowerCase();
  if (p.emails?.some((e) => e && low.includes(e))) return 'sure';
  const all = flat(text);
  if (p.names.some((n) => { const k = flat(n); return k.length >= 3 || (k.length === 2 && !familiesOf(n).includes(k)) ? all.includes(k) : false; })) return 'sure';
  const t = apart(text, companies);
  let found: 'family' | 'maybe' | null = null;
  for (const f of new Set(p.names.flatMap(familiesOf))) {
    for (const m of t.matchAll(new RegExp(`${quote(f)}／?${HONORIFIC}`, 'gu'))) {
      if (/[\p{Script=Han}]$/u.test(t.slice(0, m.index))) found ??= 'maybe';
      else return 'family';
    }
  }
  return found;
}

/** 消した人の名前の代わりに置く言葉。 */
const REDACTED = '（削除した人）';

/** 文から、その人の氏名・名字と敬称・メールアドレスを消す（商談は残し、名前だけを消すため）。 */
export function withoutPerson(text: string, p: { names: string[]; emails: string[]; company?: string }): string {
  let t = text;
  for (const e of p.emails) t = t.replace(new RegExp(quote(e), 'gi'), REDACTED);
  for (const n of [...p.names].sort((a, b) => b.length - a.length)) {
    const k = flat(n);
    // 名字だけの名前は、下で敬称の付いたものだけを消す（「山田町」を消さない）
    if (k.length >= 3 || (k.length === 2 && !familiesOf(n).includes(k))) t = t.replace(new RegExp(`${spaced(k)}(?:${HONORIFIC})?`, 'gu'), REDACTED);
  }
  for (const f of new Set(p.names.flatMap(familiesOf))) {
    t = t.replace(new RegExp(`${spaced(f)}[\\s　]?${HONORIFIC}`, 'gu'), (hit: string, at: number, whole: string) => {
      const before = apart(whole.slice(0, at), [p.company ?? '', (p.company ?? '').replace(/^(?:株式会社|有限会社|合同会社)|(?:株式会社|有限会社|合同会社)$/g, '')]);
      // 前に漢字が続くもの（「小山田様」）は、別の人の名前かもしれないので残す
      return /\p{Script=Han}$/u.test(before) ? hit : REDACTED;
    });
  }
  return t;
}

const TITLED = /([\p{Script=Han}ァ-ヶー]{2,8})(?:様|さん|氏)/gu;

/** 文に書かれている、ほかの人の名前（知っている人と、「〇〇様」の形）。会社の名前は数えない。 */
function othersIn(text: string, self: { names: string[] }, known: string[], companies: string[]): string[] {
  const out = new Set<string>();
  const mine = self.names.map(flat);
  for (const n of known) {
    const k = flat(n);
    if (k.length < 2 || mine.some((x) => x.startsWith(k) || k.startsWith(x))) continue;
    const hit = mentionOf(text, { names: [n] }, companies);
    if (hit === 'sure' || hit === 'family') out.add(n.trim());
  }
  const t = apart(text, companies);
  for (const m of t.matchAll(TITLED)) {
    const w = m[1]!;
    if (/(?:会社|商事|商店|工業|客|皆)$/.test(w) || mentionOf(m[0], self) || [...out].some((n) => flat(n).startsWith(w) || w.endsWith(familiesOf(n)[0] ?? '\0'))) continue;
    out.add(w);
  }
  return [...out].slice(0, 10);
}

// ───────────────────────── 集める ─────────────────────────

/** 集めるときに要るもの。 */
export interface GatherInput {
  store: CrmStore;
  port: CrmPersonPort;
  sources: CrmSources;
  tenantId: string;
  /** 依頼者に見せてよいお客様か。 */
  sees: (accountId: string) => boolean;
  /** 会社の利用者の名前（ほかの人として印を付ける）。 */
  staff: string[];
  /** 会社の満足度の 1 通ずつ（この人に聞いたものを見分けるため。第60.19.6節）。 */
  surveys?: readonly Pick<StoredSurvey, 'id' | 'email' | 'contactId' | 'trigger' | 'triggerId' | 'question' | 'comment'>[];
}

/** 集めた記録と、削除するときに使うもの。 */
export interface Gathered {
  record: CrmPersonRecord;
  person: { names: string[]; emails: string[]; company: string };
  cards: Contact[];
  inquiries: CrmPersonInquiry[];
  events: StoredEvent[];
  followups: StoredFollowup[];
  deals: StoredDeal[];
  /** この人に満足度を聞いた 1 通の ID。 */
  surveys: string[];
  /** この人がお客様そのもの（個人のお客様）なら、そのお客様。 */
  whole: StoredAccount | null;
}

const REF = /^(contact|inquiry):([A-Za-z0-9_-]{1,80})$/;
const sameName = (a: string, b: string) => { const x = flat(a); const y = flat(b); return !x || !y || x.startsWith(y) || y.startsWith(x); };
/** その人だけの電話（会社の代表の番号は、ほかの人と同じになるので使わない）。 */
const mobiles = (c: Pick<Contact, 'phones'>) => c.phones.filter((p) => p.kind === 'mobile' || p.kind === 'direct').map((p) => digits(p.number)).filter((p) => p.length >= 9);

/** お客様に結んだ名刺と問い合わせの相手（同じ人は 1 人にまとめる）。 */
export async function crmPeopleOf(port: CrmPersonPort, sources: CrmSources, tenantId: string, links: CrmLink[]): Promise<CrmPerson[]> {
  const of = (kind: string) => new Set(links.filter((l) => l.kind === kind).map((l) => l.refId));
  const [contactIds, inquiryIds] = [of('contact'), of('inquiry')];
  const out: (CrmPerson & { emails: string[] })[] = [];
  if (contactIds.size) {
    for (const c of await port.cards(tenantId)) {
      if (!contactIds.has(c.id)) continue;
      const emails = c.emails.map(lower);
      if (out.some((p) => flat(p.name) === flat(c.name) && (p.emails.some((e) => emails.includes(e)) || !emails.length))) continue;
      out.push({ of: `contact:${c.id}`, name: c.name || c.emails[0] || '名前なし', detail: [c.department, c.title].filter(Boolean).join(' ') || c.emails[0] || '', emails });
    }
  }
  if (inquiryIds.size) {
    for (const i of await sources.inquiries?.(tenantId) ?? []) {
      if (!inquiryIds.has(i.id) || (!i.name && !i.email)) continue;
      if (out.some((p) => (i.email && p.emails.includes(i.email) && sameName(p.name, i.name)) || (i.name && flat(p.name) === flat(i.name)))) continue;
      out.push({ of: `inquiry:${i.id}`, name: i.name || i.email, detail: i.name ? i.email : '', emails: i.email ? [i.email] : [] });
    }
  }
  return out.map(({ emails: _e, ...p }) => p);
}

/**
 * 選んだ人の記録を集める。
 *
 * @param of {@link CrmPerson.of}。そのお客様に結んだものだけを受け付ける
 * @returns 見つからなければ `null`
 */
export async function gatherPerson(d: GatherInput, account: StoredAccount, of: string): Promise<Gathered | null> {
  const m = REF.exec(of);
  const links = await d.store.allLinks(d.tenantId);
  if (!m || !links.some((l) => l.accountId === account.id && l.kind === m[1] && l.refId === m[2])) return null;
  const all = await d.port.cards(d.tenantId);

  const names = new Set<string>();
  const emails = new Set<string>();
  const phones = new Set<string>();
  let company = '';
  const learn = (p: { name: string; company: string; emails: string[]; phones: string[] }) => {
    if (p.name.trim()) names.add(p.name.trim());
    company ||= p.company.trim();
    for (const e of p.emails) if (e.trim()) emails.add(lower(e));
    for (const x of p.phones) if (x.length >= 9) phones.add(x);
  };
  const seedCard = m[1] === 'contact' ? all.find((c) => c.id === m[2]) : null;
  if (seedCard) learn({ ...seedCard, phones: mobiles(seedCard) });
  if (m[1] === 'inquiry') {
    const i = (await d.sources.inquiries?.(d.tenantId) ?? []).find((x) => x.id === m[2]);
    if (i) learn({ name: i.name, company: i.company, emails: [i.email], phones: [] });
  }
  if (!names.size && !emails.size) return null;

  // 同じ人の名刺と問い合わせを、増えなくなるまで集める。名前が違うものは、手がかりを増やさずに「迷うもの」にする
  const cards = new Map<string, { c: Contact; doubt: string }>();
  const inquiries = new Map<string, { q: CrmPersonInquiry; doubt: string }>();
  const DIFFERENT = '名前が違います';
  const isMe = (name: string) => [...names].every((n) => sameName(n, name));
  for (let round = 0; round < 4; round += 1) {
    const before = `${cards.size}|${inquiries.size}|${emails.size}|${phones.size}`;
    for (const c of all) {
      const known = c.emails.some((e) => emails.has(lower(e))) || mobiles(c).some((p) => phones.has(p));
      const named = !!c.name.trim() && [...names].some((n) => flat(n) === flat(c.name)) && nameKeyOf(c.company) === nameKeyOf(company);
      if (!known && !named) continue;
      const ok = named || isMe(c.name);
      if (ok) learn({ ...c, phones: mobiles(c) });
      cards.set(c.id, { c, doubt: ok ? '' : DIFFERENT });
    }
    const mine = [...cards.values()].filter((x) => !x.doubt).map((x) => x.c.id);
    for (const q of await d.port.inquiries(d.tenantId, { names: [...names], company, emails: [...emails], phones: [...phones], contactIds: mine })) {
      const from = q.inquiry.from;
      // 会社の代表の番号からかかってきただけの、名乗らなかった問い合わせは、この人とは限らない
      const sure = emails.has(lower(from.email)) || (!!q.inquiry.contactId && mine.includes(q.inquiry.contactId)) || !!from.name.trim();
      const ok = sure && isMe(from.name);
      if (ok) learn({ name: from.name, company: from.company, emails: [from.email], phones: [digits(from.phone)] });
      inquiries.set(q.inquiry.id, { q, doubt: ok ? '' : sure ? DIFFERENT : '名前が書かれていません' });
    }
    if (before === `${cards.size}|${inquiries.size}|${emails.size}|${phones.size}`) break;
  }

  // 記録を見るお客様: 選んだお客様と、集めた名刺・問い合わせを結んだお客様
  const accounts = new Map((await d.store.allAccounts(d.tenantId)).map((a) => [a.id, a]));
  accounts.set(account.id, account);
  const reached = new Set([account.id, ...links.filter((l) => (l.kind === 'contact' && cards.has(l.refId) && !cards.get(l.refId)!.doubt) || (l.kind === 'inquiry' && inquiries.has(l.refId) && !inquiries.get(l.refId)!.doubt)).map((l) => l.accountId)]);
  const seen = [...reached].filter((id) => accounts.has(id) && d.sees(id)).map((id) => accounts.get(id)!);
  const elsewhere = [...reached].filter((id) => accounts.has(id) && !d.sees(id)).map((id) => accounts.get(id)!.name);

  const person = { names: [...names], emails: [...emails], company };
  const longest = [...names].sort((a, b) => flat(b).length - flat(a).length)[0] ?? [...emails][0]!;
  // 長い名前から外す（「株式会社見本商事」を「見本商事」より先に）
  const companies = [...new Set([company, ...seen.filter((a) => a.kind === 'company').map((a) => a.name)].flatMap((n) => [n, n.replace(/株式会社|有限会社|合同会社/g, '')]).map((n) => n.trim()))]
    .filter(Boolean).sort((x, y) => y.length - x.length);
  const seenIds = new Set(seen.map((a) => a.id));
  const linkedCards = new Set(links.filter((l) => l.kind === 'contact' && seenIds.has(l.accountId)).map((l) => l.refId));
  const known = [...new Set([...all.filter((c) => linkedCards.has(c.id) && !(cards.has(c.id) && !cards.get(c.id)!.doubt)).map((c) => c.name), ...d.staff])].filter((n) => n.trim());
  // 同じ名字のほかの人がいれば、名字だけで書かれたものは迷うものにする
  const sharedFamily = known.some((n) => familiesOf(n).some((f) => person.names.flatMap(familiesOf).includes(f)));
  const SAME_FAMILY = '同じ名字の別の人かもしれません';
  const doubtOf = (text: string): string | null => {
    const hit = mentionOf(text, person, companies);
    return hit === null ? null : hit === 'maybe' || (hit === 'family' && sharedFamily) ? SAME_FAMILY : '';
  };
  const others = (text: string) => othersIn(text, person, known, companies);
  const day = (iso: string) => (iso ? new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10) : '');

  const items: CrmPersonItem[] = [];
  for (const { c, doubt } of cards.values()) {
    const lines = [
      [c.company, c.department, c.title].filter(Boolean).join(' '), ...c.phones.map((p) => p.number), ...c.emails, [c.postalCode, c.address].filter(Boolean).join(' '),
      c.website, c.extra, c.note && `メモ: ${c.note}`,
    ].filter(Boolean);
    items.push({ key: `card:${c.id}`, kind: 'card', on: day(c.createdAt), account: '', text: c.name || c.emails[0] || '名前なし', lines, others: others(`${c.extra}\n${c.note}`), doubt });
  }
  for (const { q: { inquiry: i, events, replies }, doubt } of inquiries.values()) {
    const said = new Set(events.map((e) => e.summary));
    const lines = [
      [i.from.name, i.from.company, i.from.email, i.from.phone].filter(Boolean).join('・'),
      ...[...events].sort((a, b) => a.at.localeCompare(b.at)).map((e) => `${day(e.at)} ${e.direction === 'in' ? '届いた' : 'こちらから'}: ${e.body?.trim() || e.summary}`),
      ...replies.filter((r) => r.status === 'sent' && !said.has(r.body)).map((r) => `${day(r.sentAt ?? r.createdAt)} 送った返事: ${r.body.trim()}`),
    ].filter(Boolean);
    items.push({ key: `inquiry:${i.id}`, kind: 'inquiry', on: day(i.firstAt), account: '', text: `${INQUIRY_CHANNEL_LABELS[i.channel]}: ${i.summary || '問い合わせ'}`, lines, others: others([i.summary, ...lines].join('\n')), doubt });
  }

  const whole = seen.find((a) => a.kind === 'person' && person.names.some((n) => personKeyOf(n) === a.nameKey || nameKeyOf(n) === a.nameKey.replace(/^p:/, ''))) ?? null;
  const inquiryIds = new Set([...inquiries.values()].filter((x) => !x.doubt).flatMap(({ q }) => [q.inquiry.id, ...q.events.map((e) => e.id), ...q.replies.map((r) => r.id)]));
  const visitIds = new Set((await d.sources.visits?.(d.tenantId).catch(() => []) ?? [])
    .filter((v) => (v.email && emails.has(v.email)) || (!!v.name && person.names.some((n) => flat(n) === flat(v.name)) && nameKeyOf(v.company) === nameKeyOf(company))).map((v) => v.id));
  const asked = new Map((d.surveys ?? []).filter((s) => emails.has(s.email) || (!!s.contactId && !!cards.get(s.contactId) && !cards.get(s.contactId)!.doubt) || (s.trigger === 'inquiry' && inquiryIds.has(s.triggerId))).map((s) => [s.id, s]));
  /** この人の名刺・問い合わせ・来訪・満足度の調べから付いた出来事か。 */
  const own = (e: StoredEvent) => {
    const id = e.sourceId.slice(0, e.sourceId.lastIndexOf(':'));
    // 案内を送った出来事は、案内の ID の後に、受け取った人の名刺の ID を持つ（第60.19.4節）
    const to = e.source === 'outreach' ? e.sourceId.slice(e.sourceId.lastIndexOf(':') + 1) : '';
    return (cards.has(to) && !cards.get(to)!.doubt) || (e.source === 'cards' && cards.has(id) && !cards.get(id)!.doubt) || (e.source === 'inquiries' && inquiryIds.has(id)) || (e.source === 'reception' && visitIds.has(id)) || (e.source === 'survey' && asked.has(id));
  };
  /** 満足度の答えの、問いと一言の全部（出来事の一言は短くしてあるため）。 */
  const answerOf = (e: StoredEvent): string[] => {
    const s = e.kind === 'survey_answer' && e.source === 'survey' ? d.surveys?.find((x) => e.sourceId === `${x.id}:answer`) : undefined;
    return s ? [`問い: ${s.question}`, ...(s.comment ? [`一言: ${s.comment}`] : [])] : [];
  };
  const events: StoredEvent[] = [];
  const followups: StoredFollowup[] = [];
  const deals: StoredDeal[] = [];
  for (const a of seen) {
    const mine = whole?.id === a.id;
    for (const e of await d.store.eventsOf(d.tenantId, a.id, 20_000)) {
      const doubt = mine || own(e) ? '' : doubtOf(e.summary);
      if (doubt === null) continue;
      events.push(e);
      items.push({ key: `event:${e.id}`, kind: 'event', on: day(e.at), account: a.name, text: `${CRM_EVENT_KIND_LABELS[e.kind]}: ${e.summary}`, lines: answerOf(e), others: others([e.summary, ...answerOf(e)].join('\n')), doubt });
    }
    for (const f of await d.store.listFollowups(d.tenantId, { accountId: a.id, open: false, limit: 20_000 })) {
      const draft = f.draft ? [`宛先: ${f.draft.to.join('、')}`, `件名: ${f.draft.subject}`, f.draft.body] : [];
      const doubt = mine ? '' : doubtOf([f.title, f.reason, ...draft].join('\n'));
      if (doubt === null) continue;
      followups.push(f);
      items.push({ key: `followup:${f.id}`, kind: 'followup', on: f.dueOn, account: a.name, text: `${f.title}${f.reason ? `（${f.reason}）` : ''}`, lines: draft, others: others([f.title, f.reason, ...draft].join('\n')), doubt });
    }
    if (!mine) deals.push(...(await d.store.listDeals(d.tenantId, { accountId: a.id, limit: ALL_DEALS })).filter((x) => doubtOf(dealText(x)) === ''));
  }

  const party = (p: { name: string; person: string; email: string }) => (!!p.email && emails.has(lower(p.email)))
    || (!!p.person && person.names.some((n) => flat(n) === flat(p.person)) && (!company || nameKeyOf(p.name) === nameKeyOf(company)))
    || person.names.some((n) => partyKey(p.name) === partyKey(n));
  const papers = await d.port.papers(d.tenantId, party);
  const contracts = (await d.sources.contracts?.(d.tenantId).catch(() => []) ?? []).filter((c) => person.names.some((n) => nameKeyOf(n) === nameKeyOf(c.party))).length;
  const linkedMinutes = new Set(events.filter((e) => e.source === 'minutes').map((e) => e.sourceId.split('|')[0]));
  const minutes = (await d.sources.minutes?.(d.tenantId).catch(() => []) ?? []).filter((x) => linkedMinutes.has(x.id) || mentionOf(`${x.title}\n${x.body}`, person, companies) === 'sure').length;
  const kept = [
    { label: '販売の書類', count: papers.docs }, { label: '受注', count: papers.orders }, { label: '契約', count: contracts },
    { label: '来訪の記録', count: visitIds.size }, { label: '会社の知識の議事録', count: minutes },
  ].filter((x) => x.count > 0);

  items.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || b.on.localeCompare(a.on));
  return {
    record: { name: longest, company, items, deals: deals.length, kept, elsewhere, whole: whole?.name ?? null },
    person, cards: [...cards.values()].map((x) => x.c), inquiries: [...inquiries.values()].map((x) => x.q), events, followups, deals, surveys: [...asked.keys()], whole,
  };
}

const ORDER = ['card', 'inquiry', 'event', 'followup'];
const DEAL_TEXTS = ['title', 'nextStep', 'probabilityBasis', 'outcomeNote'] as const;
const dealText = (d: StoredDeal) => DEAL_TEXTS.map((k) => d[k]).join('\n');

/** 商談の文から、その人の名前を消した直し。 */
export function dealWithoutPerson(d: StoredDeal, person: { names: string[]; emails: string[]; company?: string }): Partial<Pick<StoredDeal, (typeof DEAL_TEXTS)[number]>> {
  return Object.fromEntries(DEAL_TEXTS.map((k) => [k, withoutPerson(d[k], person)] as const).filter(([k, v]) => v !== d[k]));
}

// ───────────────────────── まとめる・消す ─────────────────────────

/** 集めた記録を、本人に渡す文書の形にする。ほかの人のことが書かれたものには印を付ける（渡す前に管理者が確かめて消す）。 */
export function personBlocks(r: CrmPersonRecord, keys: ReadonlySet<string>, labels: Record<CrmPersonItem['kind'], string>, company: string, on: string): DocBlock[] {
  const picked = r.items.filter((i) => keys.has(i.key));
  const out: DocBlock[] = [{ text: [company, `${on} に作成`].filter(Boolean).join('\n') }];
  for (const kind of ORDER as CrmPersonItem['kind'][]) {
    const list = picked.filter((i) => i.kind === kind);
    if (!list.length) continue;
    out.push({ heading: labels[kind] });
    for (const i of list) {
      out.push({ text: [[i.on, i.text].filter(Boolean).join('　'), ...i.lines, ...(i.others.length ? [`※ ほかの人のことが書かれています（${i.others.join('、')}）`] : [])].join('\n') });
    }
  }
  if (!picked.length) out.push({ text: '選んだ記録はありません。' });
  return out;
}

/** 残す書類（見積書・納品書・受注・契約・来訪）から付く出来事の元。お客様ごと消すときに、束ね直しで戻さないために覚える。 */
export function paperSources(links: Pick<CrmLink, 'kind' | 'refId'>[], docs: CrmSourceDoc[], orders: CrmSourceOrder[]): CrmErasure['forget'] {
  const of = (kind: CrmLink['kind']) => links.filter((l) => l.kind === kind).map((l) => l.refId);
  const parties = new Set(of('party'));
  const mine = (name: string) => parties.has(nameKeyOf(name) || name);
  return [
    ...docs.filter((d) => mine(d.partyName)).flatMap((d) => (d.kind === 'delivery' ? [`${d.id}:delivery`] : [`${d.id}:quote`, `${d.id}:lost`])).map((sourceId) => ({ source: 'sales' as const, sourceId })),
    ...orders.filter((o) => mine(o.partyName)).map((o) => ({ source: 'sales' as const, sourceId: `${o.id}:order` })),
    ...of('contract').map((id) => ({ source: 'contracts' as const, sourceId: `${id}:signed` })),
    ...of('visit').map((id) => ({ source: 'reception' as const, sourceId: `${id}:arrived` })),
  ];
}
