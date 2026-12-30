/**
 * @file お客様に満足度を聞く（仕様書 第60.19.5節、ADR-0230）。聞く相手を選ぶ・1 週間分を承認に回す・送る・答えを受ける・低い答えを知らせる・まとめる。
 *
 * - **会社が始めるまで動かない**。始めた後は週に 1 回、納めて 2 週間ほどのお客様と、問い合わせの済んだお客様から AI が選ぶ
 * - **承認なしに送らない**（第9.4.0節）。1 週間分をまとめて 1 回承認し、1 人ずつ外せる。送るのは承認の後の `crm.survey_send` だけ
 * - 同じ人には半年に 1 回まで。催促しない。配信を停止した人・社内の人・見せる人に入っていないお客様には、送らない
 * - 答えのページを**開いただけでは答えにしない**。答えの口（{@link CrmSurveys.answer}）では推論を呼ばない（外から費用を使わせないため）。一言は見回りが読む
 * - 答えは社内の対応にだけ使う。担当ごとの点は数えない（人を比べない。第60.18.1節の 3）
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  CRM_SURVEY_AGAIN_DAYS, CRM_SURVEY_COMMENT_MAX, CRM_SURVEY_LOW, CRM_SURVEY_OPEN_DAYS, surveyFigures,
  type CrmSettings, type CrmSurveyFigures, type CrmSurveyMonth, type CrmSurveyRecipient, type CrmSurveyScore, type CrmSurveyTrigger,
  bkShiftMonth,
} from '@m2office/shared';
import { unsubscribeKey } from '../cards/bulk.js';
import type { MailConnector } from '../connectors/types.js';
import type { FormLook } from '../extensions/form-entrance.js';
import { isGoogleBlocked } from '../google/agent/patrol.js';
import { MailboxUnavailableError, openMailbox, type MailboxDeps } from '../inquiries/mailbox.js';
import type { LlmProvider } from '../llm/provider.js';
import { aiAvailable } from '../llm/unconfigured.js';
import type { Logger } from '../log/logger.js';
import type { Repository } from '../repository/types.js';
import { closedReason } from '../scheduler/business-days.js';
import type { SecretBox } from '../secrets/box.js';
import { crmMonth } from './forecast.js';
import { nameKeyOf } from './match.js';
import type { CrmSources } from './sources.js';
import { ALL_DEALS, type CrmStore, type StoredAccount } from './store.js';
import { chooseSurveys, readSurveyComment, surveyVoices, writeSurveys, type SurveyCase } from './survey-ai.js';
import type { CrmSurveyStore, NewSurvey, StoredSurvey, StoredSurveyBatch } from './survey-store.js';
import type { CrmGate, CrmViewers } from './visibility.js';

/** 満足度の調べのために、会社の配線で渡すもの。 */
export interface CrmSurveyDeps {
  store: CrmSurveyStore;
  /** 答えのページと、配信の停止の URL の鍵を作る箱。 */
  box: Pick<SecretBox, 'encrypt' | 'decrypt'>;
  /** 窓口のアカウント（あれば、ここから送る。第33.6節）。 */
  mailbox: MailboxDeps;
  /** 主な担当の Gmail（窓口のアカウントが無い会社）。 */
  mail: Pick<MailConnector, 'send'>;
  /** 会社の画面のアドレス。 */
  appUrl(tenantId: string): Promise<string>;
  /** 会社の見た目（答えのページ。第46章）。 */
  look?(tenantId: string): Promise<FormLook | null>;
  /** 1 週間分を、承認する人の頼みとして業務「満足度を聞く」に回す。 @returns 実行の ID */
  submitBatch?(tenantId: string, userId: string, batchId: string): Promise<string>;
  /** 低い答えへの返事を、担当の頼みとして業務「フォローのメール」に下書きさせる（送るのは承認の後）。 @returns 実行の ID */
  submitReply?(tenantId: string, userId: string, followupId: string): Promise<string>;
}

/** 顧客管理の処理から借りるもの（見せる人・担当・知らせの決まりを、1 か所に保つため）。 */
export interface CrmSurveyHost {
  store: CrmStore;
  repo: Repository;
  sources: CrmSources;
  llmFor(tenantId: string): Promise<LlmProvider | null>;
  closedOn?(tenantId: string, day: string): Promise<boolean>;
  gate(who: { tenantId: string; userId: string }): Promise<CrmGate>;
  viewers(tenantId: string): Promise<CrmViewers>;
  managers(tenantId: string): Promise<string[]>;
  able(tenantId: string, userId: string): Promise<boolean>;
  isAdmin(who: { tenantId: string; userId: string }): Promise<boolean>;
  notify(tenantId: string, userId: string, title: string, body: string): Promise<boolean>;
  audit(who: { tenantId: string; userId: string }, action: string, targetId: string, detail?: Record<string, unknown>): Promise<void>;
  accountOfLink(tenantId: string, kind: 'party' | 'inquiry', refId: string): Promise<string | null>;
  live(tenantId: string, id: string): Promise<StoredAccount | null>;
  now(): Date;
  log: Logger;
}

type Who = { tenantId: string; userId: string };

/** 答えを受けるページに要るもの。 */
export interface SurveyOpening {
  company: string;
  look: FormLook | null;
  question: string;
  score: CrmSurveyScore | null;
  closed: boolean;
}

/** 答えの 1 件（社内で見せる）。 */
export interface CrmSurveyAnswer {
  accountId: string;
  account: string;
  name: string;
  question: string;
  score: CrmSurveyScore;
  comment: string;
  on: string;
}

const DAY = 86_400_000;
/** 納めてから、または問い合わせが済んでから、聞くまでの日数（この間のものを、週に 1 回選ぶ）。 */
const WINDOW: Record<CrmSurveyTrigger, [number, number]> = { delivery: [14, 35], inquiry: [2, 21] };
/** 次に選ぶまでの時間（週に 1 回。見回りの時刻のずれを見込んで、少し短くする）。 */
const EVERY_MS = 6.5 * DAY;
/** 承認を待っている 1 通を、聞いたものとして数える日数（承認されないまま残ったものに、いつまでも縛られないため）。 */
const WAITING_DAYS = 30;
/** 1 回に承認する数の上限（1 通ずつ送り終えるまで、業務を待たせるため）。残りは次の週に選ぶ。 */
const PER_BATCH = 100;
/** 読めなかった一言を、読み直す日数。 */
const READ_DAYS = 7;
const TITLES = { cancel: '解約・取りやめの話に応える', low: '満足度の低い答えに応える', unhappy: '不満の声に応える', fresh: '満足度の答えに書かれた相談に応える' } as const;

const jstDay = (d: Date | string): string => new Date(new Date(d).getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
const daysSince = (iso: string, now: Date): number => Math.floor((now.getTime() - Date.parse(iso)) / DAY);
const lower = (s: string) => s.trim().toLowerCase();
const flat = (s: string) => s.normalize('NFKC').replace(/[\s　・]/g, '');
const mailLike = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/** 聞く相手の候補。 */
interface Candidate {
  account: StoredAccount;
  trigger: CrmSurveyTrigger;
  triggerId: string;
  topic: string;
  on: string;
  /** `contactId` は、アドレスを取った名刺（書類と問い合わせのアドレスなら `null`）。 */
  people: { name: string; title: string; email: string; contactId: string | null; company: string }[];
  /** 承認する人。 */
  approver: string;
}

/** 満足度の調べ。 */
export class CrmSurveys {
  constructor(private readonly host: CrmSurveyHost, private readonly deps: CrmSurveyDeps) {}

  private async settings(tenantId: string): Promise<CrmSettings | null> {
    const s = (await this.host.repo.getTenantSettings(tenantId)).crm;
    return s?.enabled ? s : null;
  }

  /** 会社が満足度を聞くことにしているか（顧客管理を使っていなければ `false`）。 */
  async enabled(tenantId: string): Promise<boolean> {
    return (await this.settings(tenantId))?.survey === true;
  }

  /** 満足度を聞く・聞かないを決める（会社の管理者だけ）。 */
  async setEnabled(who: Who, on: boolean): Promise<{ ok: true; on: boolean } | { ok: false; reason: string }> {
    if (!(await this.host.isAdmin(who))) return { ok: false, reason: 'お客様に満足度を聞くかを決められるのは、会社の管理者だけです' };
    const current = (await this.host.repo.getTenantSettings(who.tenantId)).crm;
    if ((current?.survey === true) !== on) {
      await this.host.repo.saveTenantSettings(who.tenantId, 'crm', { ...current, survey: on }, who.userId);
      await this.host.audit(who, on ? 'crm.survey_on' : 'crm.survey_off', 'survey');
    }
    return { ok: true, on };
  }

  // ───────────────────────── 選んで承認に回す ─────────────────────────

  /**
   * 1 週間分を選び、承認に回す（1 日 1 回の見回りから。営業日で、前に選んでから 1 週間たったときだけ動く）。
   *
   * @returns 承認に回した数。AI が使えないとき・承認に回せなかったときは、次の日にもう一度選ぶ
   */
  async weekly(tenantId: string): Promise<number> {
    const { store, submitBatch } = this.deps;
    if (!submitBatch || !(await this.enabled(tenantId))) return 0;
    const now = this.host.now();
    const today = jstDay(now);
    const company = (await this.host.repo.getTenantSettings(tenantId)).company;
    if (closedReason(company ?? {}, today, await this.host.closedOn?.(tenantId, today).catch(() => false) ?? false) !== null) return 0;
    const last = await store.lastMark(tenantId);
    if (last && now.getTime() - Date.parse(last) < EVERY_MS) return 0;
    const made = await this.make(tenantId);
    if (!made) return 0;
    let sent = 0;
    let failed = false;
    for (const b of made) {
      try {
        await store.updateBatch(tenantId, b.id, { runId: await submitBatch(tenantId, b.userId, b.id) });
        sent += b.count;
      } catch (err) {
        failed = true;
        await store.removeBatch(tenantId, b.id);
        this.host.log.warn('満足度の調べを承認に回せませんでした', { tenantId, err });
      }
    }
    if (!failed) await store.createBatch(tenantId, { id: randomUUID(), kind: 'mark', userId: '', fromMailbox: false, createdAt: now.toISOString() }, []);
    return sent;
  }

  /**
   * いま聞ける相手を選んで、承認する人ごとのまとまりを作る。
   *
   * @param only この人が承認する分だけを作る（秘書に「いま聞いて」と頼まれたとき）
   * @returns 作ったまとまり。AI が使えない・読めない答えなら `null`
   */
  private async make(tenantId: string, only?: string): Promise<{ id: string; userId: string; count: number }[] | null> {
    const llm = await this.host.llmFor(tenantId).catch(() => null);
    if (!llm || !aiAvailable(llm)) return null;
    const fromMailbox = await this.hasMailbox(tenantId);
    const found = (await this.candidates(tenantId, fromMailbox)).filter((c) => !only || c.approver === only).slice(0, PER_BATCH);
    const picked: { c: Candidate; p: Candidate['people'][number] }[] = [];
    if (found.length) {
      const choices = await chooseSurveys(llm, await this.cases(tenantId, found)).catch((err: unknown) => { this.host.log.warn('満足度を聞く相手を選べませんでした', { tenantId, err }); return null; });
      if (!choices) return null;
      const mails = new Set<string>();
      found.forEach((c, i) => {
        const { ask, person } = choices[i]!;
        const p = ask && person !== null ? c.people[person] : undefined;
        if (!p || mails.has(p.email)) return;
        mails.add(p.email);
        picked.push({ c, p });
      });
    }
    const texts = picked.length ? await writeSurveys(llm, picked.map(({ c }) => ({ trigger: c.trigger, topic: c.topic })), (i, why) => { this.host.log.warn('満足度を聞く文を、決まった文に替えました', { tenantId, triggerId: picked[i]!.c.triggerId, why }); }) : [];
    const groups = new Map<string, NewSurvey[]>();
    picked.forEach(({ c, p }, i) => groups.set(c.approver, [...(groups.get(c.approver) ?? []), {
      id: randomUUID(), accountId: c.account.id, contactId: p.contactId, trigger: c.trigger, triggerId: c.triggerId, name: p.name.slice(0, 200), company: p.company.slice(0, 200), email: p.email, ...texts[i]!,
    }]));
    const out: { id: string; userId: string; count: number }[] = [];
    for (const [userId, rows] of groups) {
      const id = randomUUID();
      const count = await this.deps.store.createBatch(tenantId, { id, kind: 'ask', userId, fromMailbox, createdAt: this.host.now().toISOString() }, rows);
      if (count) out.push({ id, userId, count });
      else await this.deps.store.removeBatch(tenantId, id);
    }
    return out;
  }

  private async hasMailbox(tenantId: string): Promise<boolean> {
    const cred = await this.host.repo.getTenantCredential(tenantId, 'inquiry_mailbox');
    return typeof cred?.meta['email'] === 'string' && !!cred.meta['email'];
  }

  /** お客様ごとに、承認する人を決める（窓口から送るなら営業の責任者、担当の Gmail から送るなら主な担当）。いなければ聞かない。 */
  private async approvers(tenantId: string, fromMailbox: boolean): Promise<(a: StoredAccount) => Promise<string>> {
    const viewers = await this.host.viewers(tenantId);
    if (fromMailbox) {
      const managers = await this.host.managers(tenantId);
      return async (a) => managers.find((u) => viewers.sees(a.id, u)) ?? '';
    }
    const ok = new Map<string, boolean>();
    return async (a) => {
      if (!a.ownerId || !viewers.sees(a.id, a.ownerId)) return '';
      if (!ok.has(a.ownerId)) ok.set(a.ownerId, await this.host.able(tenantId, a.ownerId) && await this.canSend(tenantId, a.ownerId));
      return ok.get(a.ownerId) ? a.ownerId : '';
    };
  }

  /** 本人の Gmail から送れるか（見本の会社では、つないでいなくても送れたことになる）。 */
  private async canSend(tenantId: string, userId: string): Promise<boolean> {
    return this.deps.mailbox.sourceFor(tenantId) === 'mock' || (await this.host.repo.getGoogleConnection(tenantId, userId)) !== null;
  }

  /** 納めたか問い合わせが済んだお客様から、聞いてよい相手がいるものを集める。1 社に 1 つだけ（新しいほう）。 */
  private async candidates(tenantId: string, fromMailbox: boolean): Promise<Candidate[]> {
    const { sources, store } = this.host;
    const now = this.host.now();
    const rows = await this.deps.store.list(tenantId);
    const taken = new Set(rows.map((r) => `${r.trigger}:${r.triggerId}`));
    const [docs, inquiries, contacts, links, users] = await Promise.all([
      sources.docs?.(tenantId) ?? [], sources.inquiries?.(tenantId) ?? [], sources.contacts?.(tenantId) ?? [], store.allLinks(tenantId), this.host.repo.listUsers(tenantId),
    ]);
    const inside = new Set(users.map((u) => lower(u.email).split('@')[1] ?? '').filter(Boolean));
    const byId = new Map(contacts.map((c) => [c.id, c]));
    const byMail = new Map(contacts.flatMap((c) => c.emails.map((e) => [lower(e), c] as const)));
    const approver = await this.approvers(tenantId, fromMailbox);
    const cardsOf = new Map<string, string[]>();
    for (const l of links) if (l.kind === 'contact') { const a = await this.host.live(tenantId, l.accountId); if (a) cardsOf.set(a.id, [...(cardsOf.get(a.id) ?? []), l.refId]); }

    const found: Candidate[] = [];
    const add = async (accountId: string | null, c: Pick<Candidate, 'trigger' | 'triggerId' | 'topic' | 'on'>, people: Candidate['people']) => {
      const account = accountId ? await this.host.live(tenantId, accountId) : null;
      const by = account && people.length ? await approver(account) : '';
      if (account && by) found.push({ ...c, account, people, approver: by });
    };
    const inWindow = (trigger: CrmSurveyTrigger, at: string) => { const d = daysSince(at, now); return d >= WINDOW[trigger][0] && d <= WINDOW[trigger][1]; };
    const card = (c: (typeof contacts)[number]) => c.emails.filter(mailLike).slice(0, 1).map((e) => ({ name: c.name, title: '', email: lower(e), contactId: c.id, company: c.company }));

    for (const d of docs) {
      if (d.kind !== 'delivery' || taken.has(`delivery:${d.id}`) || !inWindow('delivery', `${d.issuedOn}T00:00:00.000Z`)) continue;
      const accountId = await this.host.accountOfLink(tenantId, 'party', nameKeyOf(d.partyName) || d.partyName);
      const email = lower(d.partyEmail);
      const mine = (accountId ? cardsOf.get(accountId) ?? [] : []).flatMap((id) => byId.get(id) ?? []);
      const same = d.partyPerson ? mine.filter((c) => flat(c.name) === flat(d.partyPerson)) : [];
      const people = mailLike(email)
        ? [{ name: d.partyPerson || byMail.get(email)?.name || '', title: '', email, contactId: null, company: d.partyName }]
        : (same.length ? same : mine).flatMap(card).slice(0, 30);
      await add(accountId, { trigger: 'delivery', triggerId: d.id, topic: d.subject || d.goods || '', on: d.issuedOn }, people);
    }
    for (const i of inquiries) {
      if (i.status !== 'done' || taken.has(`inquiry:${i.id}`) || !inWindow('inquiry', i.lastAt)) continue;
      const email = lower(i.email);
      const c = i.contactId ? byId.get(i.contactId) : undefined;
      const people = mailLike(email) ? [{ name: i.name, title: '', email, contactId: null, company: i.company }] : c ? card(c) : [];
      await add(await this.host.accountOfLink(tenantId, 'inquiry', i.id), { trigger: 'inquiry', triggerId: i.id, topic: i.summary, on: jstDay(i.lastAt) }, people);
    }

    const refused = await this.refused(tenantId, found.flatMap((c) => c.people.map((p) => p.email)), rows);
    const seen = new Set<string>();
    return found.sort((x, y) => y.on.localeCompare(x.on)).flatMap((c) => {
      const people = c.people.filter((p) => !refused.has(p.email) && !inside.has(p.email.split('@')[1] ?? ''));
      if (!people.length || seen.has(c.account.id)) return [];
      seen.add(c.account.id);
      return [{ ...c, people }];
    });
  }

  /** 送ってはいけないアドレスと、その理由（配信を停止した・半年のうちに聞いた・承認を待っている）。 @param except この ID の 1 通は、自分なので数えない */
  private async refused(tenantId: string, emails: string[], rows: readonly StoredSurvey[], except: ReadonlySet<string> = new Set()): Promise<Map<string, string>> {
    const now = this.host.now();
    const out = new Map<string, string>();
    for (const r of rows) {
      if (except.has(r.id)) continue;
      // 「送っている」のまま止まったものは、送れたか分からないので、聞いたものとして数える
      if ((r.state === 'sent' || r.state === 'sending') && daysSince(r.sentAt ?? r.createdAt, now) < CRM_SURVEY_AGAIN_DAYS) out.set(r.email, '半年のうちに、満足度を聞いています');
      else if (r.state === 'draft' && daysSince(r.createdAt, now) < WAITING_DAYS && !out.has(r.email)) out.set(r.email, 'ほかの分で、承認を待っています');
    }
    // 配信の停止を確かめられなければ、送らない（呼ぶ側に投げる）
    const wanted = [...new Set(emails)];
    if (wanted.length) for (const e of await this.host.sources.optedOut?.(tenantId, wanted) ?? new Set<string>()) out.set(e, '配信を停止しています');
    return out;
  }

  /** AI が聞いてよいかを決めるための、社内の記録。 */
  private async cases(tenantId: string, list: readonly Candidate[]): Promise<SurveyCase[]> {
    const { store } = this.host;
    const stages = new Map((await store.getStages(tenantId))?.stages.map((s) => [s.key, s.name]) ?? []);
    const deals = await store.listDeals(tenantId, { open: true, limit: ALL_DEALS });
    return Promise.all(list.map(async (c) => ({
      account: c.account.name, trigger: c.trigger, topic: c.topic.slice(0, 200), on: c.on, people: c.people.map((p) => ({ name: p.name, title: p.title })),
      // 納めた後の様子うかがいは、この調べがその役目をするので、待たせていることに数えない
      followups: (await store.listFollowups(tenantId, { accountId: c.account.id, open: true })).filter((f) => !f.signal.startsWith('after_delivery:')).slice(0, 10).map((f) => `${f.dueOn}まで ${f.title}（${f.reason.slice(0, 150)}）`),
      deals: deals.filter((d) => d.accountId === c.account.id).slice(0, 10).map((d) => `${d.title.slice(0, 80)}（${stages.get(d.stage) ?? '段階不明'}・確度 ${d.probability}%・${d.expectedOn ? `${d.expectedOn} にまとまる見込み` : '時期は未定'}）`),
      events: (await store.eventsOf(tenantId, c.account.id, 10)).map((e) => `${jstDay(e.at)} ${e.summary.slice(0, 150)}`),
    })));
  }

  /**
   * 承認に回すまとまりを用意する（業務「満足度を聞く」の下書きの段）。
   *
   * @param batchId 見回りが選んだまとまり。省くと、いま聞ける相手をその場で選ぶ
   */
  async draft(who: Who, batchId: string, runId: string | null): Promise<{ batchId: string; shown: string; count: number } | { reason: string }> {
    let id = batchId;
    if (!id) {
      if (!(await this.enabled(who.tenantId))) return { reason: 'お客様に満足度を聞くことにしていません。会社の管理者が「お客様に満足度を聞いて」と頼むか、「拡張機能」の「顧客管理」で入れると始まります' };
      const made = await this.make(who.tenantId, who.userId);
      if (!made) return { reason: 'AI が使えないため、聞く相手を選べませんでした' };
      if (!made[0]) {
        const mine = await this.hasMailbox(who.tenantId) && !(await this.host.managers(who.tenantId)).includes(who.userId);
        return { reason: mine ? '窓口のアカウントから送るので、承認するのは営業の責任者です。営業の責任者から頼んでください' : 'いま満足度を聞くのによいお客様はいません' };
      }
      id = made[0].id;
    }
    const p = await this.prepare(who, id);
    if ('reason' in p) return p;
    if (runId) await this.deps.store.updateBatch(who.tenantId, id, { runId });
    return { batchId: id, shown: p.shown, count: p.count };
  }

  // ───────────────────────── 承認と送信 ─────────────────────────

  /** 承認する本人のまとまり（ほかの人には無いものとして扱う）。 */
  private async mine(who: Who, batchId: string): Promise<StoredSurveyBatch | null> {
    const b = batchId ? await this.deps.store.getBatch(who.tenantId, batchId) : null;
    return b && b.userId === who.userId ? b : null;
  }

  /** 承認を待つまとまりの、送る相手（承認する本人だけ。ほかの人と、もう送ったものは `null`）。 */
  async recipients(who: Who, batchId: string): Promise<CrmSurveyRecipient[] | null> {
    const b = await this.mine(who, batchId);
    if (!b || b.status !== 'draft') return null;
    const gate = await this.host.gate(who);
    const out: CrmSurveyRecipient[] = [];
    for (const r of await this.deps.store.ofBatch(who.tenantId, b.id)) {
      const a = await this.host.live(who.tenantId, r.accountId);
      if (a && gate.sees(a.id)) out.push({ id: r.id, account: a.name, name: r.name, email: r.email, trigger: r.trigger, question: r.question, removed: r.state !== 'draft' });
    }
    return out;
  }

  /** その実行で承認を待つまとまりの ID（承認する本人だけ。送り始めていれば `null`）。 */
  async waitingOf(who: Who, runId: string): Promise<string | null> {
    const b = await this.deps.store.batchOfRun(who.tenantId, runId);
    return b && b.userId === who.userId && b.status === 'draft' ? b.id : null;
  }

  /** 1 人を外す・戻す（承認する本人が、送り始める前だけ）。 */
  async setRemoved(who: Who, batchId: string, id: string, removed: boolean): Promise<boolean> {
    return (await this.mine(who, batchId)) !== null && this.deps.store.setRemoved(who.tenantId, batchId, id, removed);
  }

  /** 送るメールの本文。 */
  private body(r: StoredSurvey, o: { company: string; url: string; until: string; stop: string }): string {
    return [
      ...(r.company && flat(r.company) !== flat(r.name) ? [r.company] : []), ...(r.name ? [`${r.name}様`] : r.company ? [] : ['ご担当者様']), '',
      r.lead, '', r.question, '', '次のページで、5 段階でお答えいただけます。', o.url, '',
      'お答えは、当社の担当が今後の対応に使います。', `お答えいただける期間: ${o.until}まで`, '', o.company, '',
      'このようなお伺いが不要な方は、次の URL から止められます。', o.stop,
    ].join('\n');
  }

  private async company(tenantId: string): Promise<string> {
    const c = (await this.host.repo.getTenantSettings(tenantId)).company;
    return c?.legalName?.trim() || c?.shortName?.trim() || (await this.host.repo.findTenantById(tenantId))?.name || '';
  }

  /**
   * 承認の前の確かめ。宛先と文面を並べ、承認した中身の照合の印を返す（承認の後に外したものは、送らないだけなので印に入れない）。
   */
  async prepare(who: Who, batchId: string): Promise<{ digest: string; shown: string; count: number } | { reason: string }> {
    const b = await this.mine(who, batchId);
    if (!b) return { reason: '承認する満足度の調べが見つかりません' };
    if (!(await this.enabled(who.tenantId))) return { reason: 'お客様に満足度を聞くのを止めています' };
    if (b.status === 'done') return { reason: 'この分は、もう送ってあります' };
    const rows = await this.deps.store.ofBatch(who.tenantId, b.id);
    const live = rows.filter((r) => r.state === 'draft');
    if (!live.length) return { reason: '送る相手が残っていません' };
    const from = b.fromMailbox ? (await this.openWindow(who.tenantId)).address : '';
    if (b.fromMailbox && !from) return { reason: '窓口のアカウントを開けないため、送れません。管理者ページの「接続」を確かめてください' };
    const blank = { company: await this.company(who.tenantId), url: '〔お答えのページの URL〕', until: `送ってから ${CRM_SURVEY_OPEN_DAYS} 日`, stop: '〔配信の停止の URL〕' };
    const names = new Map<string, string>();
    for (const r of live) names.set(r.id, (await this.host.live(who.tenantId, r.accountId))?.name ?? r.company);
    const shown = [
      `差出人: ${from || 'あなたの Gmail'}`, `宛先: ${live.length} 人（1 人に 1 通ずつ）`, '',
      ...live.flatMap((r, i) => [`**${i + 1}. ${names.get(r.id)}${r.name && flat(r.name) !== flat(names.get(r.id) ?? '') ? ` ${r.name}様` : ''}**（${r.email}）`, `件名: ${r.subject}`, `> ${r.lead}`, `> ${r.question}`, '']),
      '送るメールの形（1 人目の例）:', ...this.body(live[0]!, blank).split('\n').map((l) => `> ${l}`),
    ].join('\n');
    return { digest: this.digest(b, rows), shown, count: live.length };
  }

  private digest(b: StoredSurveyBatch, rows: readonly StoredSurvey[]): string {
    return createHash('sha256').update(JSON.stringify([b.id, b.fromMailbox, rows.map((r) => [r.id, r.email, r.name, r.company, r.subject, r.lead, r.question])])).digest('hex');
  }

  private async openWindow(tenantId: string): Promise<{ address: string; send(to: string, subject: string, body: string, stop: string): Promise<void> }> {
    const mb = await openMailbox(this.deps.mailbox, tenantId).catch(() => null);
    return {
      address: mb?.address ?? '',
      send: async (to, subject, body, stop) => {
        if (!mb) throw new MailboxUnavailableError('窓口のアカウントを開けません');
        await mb.send({ from: mb.address, to, subject, body, inReplyTo: null, references: null, threadId: null, listUnsubscribe: stop });
      },
    };
  }

  /**
   * 承認されたまとまりを、1 人に 1 通ずつ送る（`crm.survey_send` が承認の後に呼ぶ）。
   *
   * @param digest 承認したときの照合の印。中身が違えば送らない
   * @remarks 送る直前に、配信の停止・半年に 1 回・見せる人を確かめ直す。1 通ずつ「送っている」にしてから送り、途中で止まっても同じ人に 2 通送らない
   */
  async send(who: Who, batchId: string, digest: string): Promise<{ sent: number; skipped: number; failed: number; reason: string } | { reason: string }> {
    const { store } = this.deps;
    const { tenantId } = who;
    const b = await this.mine(who, batchId);
    if (!b) return { reason: '承認された満足度の調べが見つかりません' };
    if (b.status === 'done') return { reason: 'この分は、もう送ってあります' };
    if (!(await this.enabled(tenantId))) return { reason: 'お客様に満足度を聞くのを止めているため、送りませんでした' };
    const rows = await store.ofBatch(tenantId, b.id);
    if (this.digest(b, rows) !== digest) return { reason: '承認した後に中身が変わったため、送りませんでした' };
    await store.updateBatch(tenantId, b.id, { status: 'sending' });
    const window = b.fromMailbox ? await this.openWindow(tenantId) : null;
    const [company, appUrl, gate] = [await this.company(tenantId), (await this.deps.appUrl(tenantId)).replace(/\/$/, ''), await this.host.gate(who)];
    const own = new Set(rows.map((r) => r.id));
    const contacts = new Map((await this.host.sources.contacts?.(tenantId) ?? []).map((c) => [c.id, c.emails.map(lower)]));
    const n = { sent: 0, skipped: 0, failed: 0 };
    let stopped = '';
    for (const r of rows.filter((x) => x.state === 'draft')) {
      if (stopped) { await store.update(tenantId, r.id, { state: 'failed', reason: stopped }); n.failed += 1; continue; }
      const a = await this.host.live(tenantId, r.accountId);
      const refused = await this.refused(tenantId, [r.email], await store.list(tenantId), own);
      const why = !a || !gate.sees(a.id) ? 'お客様の記録が無いか、見られなくなりました'
        : r.contactId && !contacts.get(r.contactId)?.includes(r.email) ? '名刺が無くなったか、アドレスが変わりました'
          : refused.get(r.email);
      if (why) { await store.update(tenantId, r.id, { state: 'skipped', reason: why }); n.skipped += 1; continue; }
      if (!(await store.claim(tenantId, r.id))) continue;
      const now = this.host.now();
      const stop = `${appUrl}/v1/unsubscribe/${unsubscribeKey(this.deps.box, tenantId, r.email)}`;
      const body = this.body(r, { company, url: `${appUrl}/v1/public/survey/${this.token(tenantId, r.id)}`, until: jstDay(new Date(now.getTime() + (CRM_SURVEY_OPEN_DAYS - 1) * DAY)), stop });
      try {
        if (window) await window.send(r.email, r.subject, body, stop);
        else await this.deps.mail.send(who, { to: [r.email], cc: [], subject: r.subject, body, replyTo: null, listUnsubscribe: stop });
      } catch (err) {
        const reason = isGoogleBlocked(err) || (err instanceof MailboxUnavailableError && err.blocked)
          ? '会社の Google の設定で、AI からの社外への送信に 1 通ずつ本人の確かめが要るため、送れません。管理者に Google の管理コンソールの設定を相談してください' : (err instanceof Error ? err.message : String(err)).slice(0, 200);
        await store.update(tenantId, r.id, { state: 'failed', reason });
        n.failed += 1;
        // 残りの人も同じわけで送れない。1 人ずつ試さない
        if (isGoogleBlocked(err) || err instanceof MailboxUnavailableError) stopped = reason;
        this.host.log.warn('満足度を聞くメールを送れませんでした', { tenantId, surveyId: r.id, err });
        continue;
      }
      await store.update(tenantId, r.id, { state: 'sent', sentAt: now.toISOString() });
      n.sent += 1;
      await this.noteSent(tenantId, a!.id, { ...r, sentAt: now.toISOString() }, who.userId);
    }
    await store.updateBatch(tenantId, b.id, { status: 'done' });
    await this.host.audit(who, 'crm.survey_send', b.id, n);
    return { ...n, reason: stopped };
  }

  /** 聞いたことをお客様の出来事に残し、同じ納品の「様子をうかがう」フォローを済ませる。 */
  private async noteSent(tenantId: string, accountId: string, r: StoredSurvey, userId: string): Promise<void> {
    const { store } = this.host;
    await store.addEvent(tenantId, {
      accountId, dealId: null, kind: 'survey_sent', at: r.sentAt!, direction: 'none', source: 'survey', sourceId: `${r.id}:sent`, userId,
      summary: `「${r.question}」とたずねた${r.name ? `（${r.name}様）` : ''}`,
    });
    if (r.trigger !== 'delivery') return;
    const f = (await store.listFollowups(tenantId, { accountId, open: true })).find((x) => x.signal === `after_delivery:${r.triggerId}`);
    if (f) await store.updateFollowup(tenantId, f.id, { doneAt: r.sentAt, doneBy: 'event' });
  }

  /** 満足度を聞いた納品の ID（納めた後の様子うかがいを、重ねて作らないため）。 */
  async askedDeliveries(tenantId: string): Promise<Set<string>> {
    return new Set((await this.deps.store.list(tenantId)).filter((r) => r.trigger === 'delivery' && (r.state === 'sent' || r.state === 'sending')).map((r) => r.triggerId));
  }

  // ───────────────────────── 答えを受ける（公開のページ） ─────────────────────────

  private token(tenantId: string, id: string): string {
    return Buffer.from(this.deps.box.encrypt(JSON.stringify({ t: tenantId, s: id })), 'utf8').toString('base64url');
  }

  /** 鍵が指す 1 通。偽の鍵・消した会社・消した 1 通・送っていないものは、どれも同じく `null`。 */
  private async byToken(token: string): Promise<{ tenantId: string; r: StoredSurvey } | null> {
    let k: { t?: unknown; s?: unknown };
    try { k = JSON.parse(this.deps.box.decrypt(Buffer.from(token, 'base64url').toString('utf8'))) as typeof k; } catch { return null; }
    if (typeof k?.t !== 'string' || typeof k.s !== 'string' || !(await this.host.repo.findTenantById(k.t))) return null;
    const r = await this.deps.store.get(k.t, k.s);
    return r?.state === 'sent' && r.sentAt ? { tenantId: k.t, r } : null;
  }

  private async opening(tenantId: string, r: StoredSurvey): Promise<SurveyOpening> {
    const closed = daysSince(r.sentAt!, this.host.now()) >= CRM_SURVEY_OPEN_DAYS || !(await this.settings(tenantId));
    return { company: await this.company(tenantId), look: await this.deps.look?.(tenantId).catch(() => null) ?? null, question: r.question, score: r.score, closed };
  }

  /** 答えのページを開く。**何も記録しない**（メールの点検の仕組みが、先に開くことがあるため）。 */
  async open(token: string): Promise<SurveyOpening | null> {
    const hit = await this.byToken(token);
    return hit && this.opening(hit.tenantId, hit.r);
  }

  /**
   * 答えを受ける。期限のうちは答え直せる（前の答えは置き換える）。
   *
   * @returns ページに出すもの。期限を過ぎていれば `closed` のまま、答えは入れない
   */
  async answer(token: string, score: CrmSurveyScore, comment: string): Promise<SurveyOpening | null> {
    const hit = await this.byToken(token);
    if (!hit) return null;
    const { tenantId, r } = hit;
    const view = await this.opening(tenantId, r);
    if (view.closed) return view;
    const { store } = this.host;
    const now = this.host.now().toISOString();
    // 制御文字は改行のほかを落とす（置き場と一覧で崩れないように）
    // eslint-disable-next-line no-control-regex
    const said = comment.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, CRM_SURVEY_COMMENT_MAX);
    if (r.score === score && r.comment === said) return { ...view, score };
    await this.deps.store.update(tenantId, r.id, { score, comment: said, answeredAt: now, readAt: null });
    const a = await this.host.live(tenantId, r.accountId);
    if (!a) return { ...view, score };
    const sourceId = `${r.id}:answer`;
    const old = (await store.eventsOf(tenantId, a.id, 20_000)).filter((e) => e.source === 'survey' && e.sourceId === sourceId);
    if (old.length) await store.removeEvents(tenantId, old.map((e) => e.id));
    const line = said.replace(/\s+/g, ' ');
    await store.addEvent(tenantId, {
      accountId: a.id, dealId: null, kind: 'survey_answer', at: now, direction: 'in', source: 'survey', sourceId, userId: '',
      summary: `満足度: ${score}${line ? `（${line.slice(0, 300)}${line.length > 300 ? '…' : ''}）` : ''}`,
    });
    if (score <= CRM_SURVEY_LOW) await this.tell(tenantId, a, r.id, 'low', `${a.name}様の満足度は ${score} でした（5 がいちばんよい）`, line ? `「${line.slice(0, 200)}」` : `「${r.question}」への答えです`);
    return { ...view, score };
  }

  /** 応えることをフォローにして、主な担当と営業の責任者にすぐ知らせる。同じ 1 通のフォローがあれば、理由だけを新しくする。 */
  private async tell(tenantId: string, a: StoredAccount, surveyId: string, kind: keyof typeof TITLES, title: string, reason: string): Promise<void> {
    const { store } = this.host;
    const signal = `${kind === 'fresh' ? 'survey_new' : 'survey'}:${surveyId}`;
    const had = (await store.listFollowups(tenantId, { accountId: a.id, open: false, limit: 5000 })).find((f) => f.signal === signal);
    if (had) {
      if (!had.doneAt) await store.updateFollowup(tenantId, had.id, { reason, ...(kind === 'cancel' ? { title: TITLES.cancel } : {}) });
      return;
    }
    const viewers = await this.host.viewers(tenantId);
    const ownerId = a.ownerId && viewers.sees(a.id, a.ownerId) && await this.host.able(tenantId, a.ownerId) ? a.ownerId : '';
    const id = await store.createFollowup(tenantId, {
      accountId: a.id, dealId: null, title: TITLES[kind], reason, signal, dueOn: jstDay(this.host.now()), ownerId, origin: 'ai', needsContact: true, draft: null,
    });
    if (!id) return;
    // 追加の相談は担当だけに。低い答えと不満・解約の話は、営業の責任者にも知らせる
    const managers = kind === 'fresh' && ownerId ? [] : (await this.host.managers(tenantId)).filter((u) => viewers.sees(a.id, u));
    const to = [...new Set([ownerId, ...managers].filter(Boolean))];
    for (const u of to) await this.host.notify(tenantId, u, title, `${reason.slice(0, 250)}。[お客様を開く](/crm/accounts/${a.id})`);
    if (to.length) await store.updateFollowup(tenantId, id, { notifiedAt: this.host.now().toISOString() });
  }

  // ───────────────────────── 一言を読む・返事の下書き（見回り） ─────────────────────────

  /**
   * 新しい答えの一言を AI が読み、不満・解約の話・追加の相談をフォローにする。低い答えには、返事を下書きして承認に回す（30 分ごとの見回りから）。
   *
   * @returns 読んだ数。AI が使えなければ読まずに残し、{@link READ_DAYS} 日のうちは読み直す
   */
  async readAnswers(tenantId: string): Promise<number> {
    if (!(await this.settings(tenantId))) return 0;
    const now = this.host.now();
    const rows = (await this.deps.store.list(tenantId)).filter((r) => r.answeredAt && !r.readAt);
    if (!rows.length) return 0;
    const llm = await this.host.llmFor(tenantId).catch(() => null);
    let n = 0;
    for (const r of rows) {
      const a = await this.host.live(tenantId, r.accountId);
      const old = daysSince(r.answeredAt!, now) >= READ_DAYS;
      if (a && !old) {
        if (!llm || !aiAvailable(llm)) continue;
        try {
          const reading = r.comment ? await readSurveyComment(llm, { question: r.question, score: r.score!, comment: r.comment }) : null;
          if (r.comment && !reading) continue;
          const said = `満足度の答えに「${r.comment.replace(/\s+/g, ' ').slice(0, 200)}」とありました`;
          if (reading?.signal) await this.tell(tenantId, a, r.id, reading.signal, reading.signal === 'cancel' ? `${a.name}様から、解約か取りやめの話が届きました` : `${a.name}様から、強い不満の声が届きました`, said);
          if (reading?.fresh) await this.tell(tenantId, a, r.id, 'fresh', `${a.name}様から、新しい相談が届きました`, said);
          await this.draftReply(tenantId, a.id, r.id);
        } catch (err) {
          this.host.log.warn('満足度の答えを読めませんでした', { tenantId, surveyId: r.id, err });
          continue;
        }
      }
      // 読んでいる間に答え直していれば、次の見回りで読み直す
      if ((await this.deps.store.get(tenantId, r.id))?.answeredAt === r.answeredAt) await this.deps.store.update(tenantId, r.id, { readAt: now.toISOString() });
      n += 1;
    }
    return n;
  }

  /** 低い答え・不満・解約の話のフォローに、返事の下書きを作らせる（送るのは、担当が承認した後）。担当がいなければ作らない。 */
  private async draftReply(tenantId: string, accountId: string, surveyId: string): Promise<void> {
    const f = (await this.host.store.listFollowups(tenantId, { accountId, open: true })).find((x) => x.signal === `survey:${surveyId}`);
    if (!this.deps.submitReply || !f?.ownerId || f.runId || f.draft || !(await this.canSend(tenantId, f.ownerId))) return;
    await this.host.store.updateFollowup(tenantId, f.id, { runId: await this.deps.submitReply(tenantId, f.ownerId, f.id) });
  }

  // ───────────────────────── まとめる ─────────────────────────

  /** 満足度の答え（「お客様の満足度はどう？」）。依頼者に見せないお客様の分は、数からも一覧からも除き、`partial` で断る。 */
  async answers(who: Who, days: number): Promise<{ on: boolean; figures: CrmSurveyFigures; answers: CrmSurveyAnswer[]; partial: boolean }> {
    const since = new Date(this.host.now().getTime() - days * DAY).toISOString();
    const gate = await this.host.gate(who);
    let partial = false;
    let sent = 0;
    const out: CrmSurveyAnswer[] = [];
    for (const r of await this.deps.store.list(who.tenantId)) {
      const asked = r.state === 'sent' && r.sentAt! >= since;
      const answered = r.score !== null && r.answeredAt! >= since;
      if (!asked && !answered) continue;
      const a = await this.host.live(who.tenantId, r.accountId);
      if (!a || !gate.sees(a.id) || !gate.sees(r.accountId)) { partial = true; continue; }
      if (asked) sent += 1;
      if (answered) out.push({ accountId: a.id, account: a.name, name: r.name, question: r.question, score: r.score!, comment: r.comment, on: jstDay(r.answeredAt!) });
    }
    return { on: await this.enabled(who.tenantId), figures: surveyFigures(sent, out.map((x) => x.score)), answers: out.sort((x, y) => y.on.localeCompare(x.on)), partial };
  }

  /** その月までの 3 か月の満足度の平均（意思決定支援の振り返りで見る。第43.20.5節）。見せる人を決めたお客様の分は入れず、答えが少なければ `null`。 */
  async averageUntil(tenantId: string, month: string): Promise<number | null> {
    const viewers = await this.host.viewers(tenantId);
    const scores: number[] = [];
    for (const r of await this.deps.store.list(tenantId)) {
      if (r.score === null || crmMonth(r.answeredAt!) <= bkShiftMonth(month, -3) || crmMonth(r.answeredAt!) > month) continue;
      const a = await this.host.live(tenantId, r.accountId);
      if (a && viewers.of(a.id) === null && viewers.of(r.accountId) === null) scores.push(r.score);
    }
    return surveyFigures(0, scores).average;
  }

  /**
   * その月（`YYYY-MM`）の満足度（営業の振り返りに載せる）。見せる人を決めたお客様の分は入れない。
   *
   * @param before 前の月（比べるのは、両方の月で平均を出せるときだけ）
   * @param names 声に入れない名前（お客様と社内の人）
   * @returns 聞いても答えられてもいなければ `null`
   */
  async ofMonth(tenantId: string, month: string, before: string, viewers: CrmViewers, names: readonly string[]): Promise<CrmSurveyMonth | null> {
    const rows: StoredSurvey[] = [];
    for (const r of await this.deps.store.list(tenantId)) {
      const a = await this.host.live(tenantId, r.accountId);
      if (a && viewers.of(a.id) === null && viewers.of(r.accountId) === null) rows.push(r);
    }
    const answered = (m: string) => rows.filter((r) => r.score !== null && crmMonth(r.answeredAt!) === m);
    const list = answered(month);
    const sent = rows.filter((r) => r.state === 'sent' && crmMonth(r.sentAt!) === month).length;
    if (!sent && !list.length) return null;
    const f = surveyFigures(sent, list.map((r) => r.score!));
    const comments = list.map((r) => r.comment).filter(Boolean);
    const llm = comments.length ? await this.host.llmFor(tenantId).catch(() => null) : null;
    const voices = llm && aiAvailable(llm) ? await surveyVoices(llm, comments, [...names, ...list.flatMap((r) => [r.name, r.name.split(/[\s　]+/)[0] ?? '', r.company])])
      .catch((err: unknown) => { this.host.log.warn('満足度の声をまとめられませんでした', { tenantId, err }); return []; }) : [];
    return { ...f, before: f.average === null ? null : surveyFigures(0, answered(before).map((r) => r.score!)).average, voices };
  }

  // ───────────────────────── 本人の記録と削除（第60.19.6節） ─────────────────────────

  /** 会社の満足度の 1 通ずつ（本人の求めで、その人の分を集めるため）。 */
  rows(tenantId: string): Promise<StoredSurvey[]> {
    return this.deps.store.list(tenantId);
  }

  remove(tenantId: string, ids: string[]): Promise<void> {
    return this.deps.store.remove(tenantId, ids);
  }

  /** お客様ごと消えた 1 通を片付ける（PostgreSQL では、お客様を消したときに一緒に消える）。 */
  async sweep(tenantId: string): Promise<void> {
    const gone: string[] = [];
    for (const r of await this.deps.store.list(tenantId)) if (!(await this.host.store.getAccount(tenantId, r.accountId))) gone.push(r.id);
    if (gone.length) await this.deps.store.remove(tenantId, gone);
  }
}
