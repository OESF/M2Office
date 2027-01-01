/**
 * @file 個人事業の「期限」のうち、事業主のもの（仕様書 第61.12節、ADR-0206）。所得税にかかわる期限の一覧・出した日・知らせ。
 *
 * **見られるのは、確定申告の区画と同じ人（事業主本人と、本人が許した人）だけ。** 残すものも区画の中に置き、帳簿の操作の記録には、変えたことと年だけを残す。
 * 残す期間が過ぎて答えを消す前の知らせ（第61.13節、ADR-0208）も、ここから出す。
 * 見回りは、事業主として区画を読む（データベースの行ごとの決まりを外さない）。
 */

import { bkSoleOf, type BkDeadlineSaved } from '@m2office/shared';
import type { ClosingBooks } from './closing-service.js';
import { NO_DEADLINE, addDays, markOf, noticeOf, stageOf, type DeadlineNotice, type DeadlineRow } from './deadlines.js';
import { INCOME_KEEP } from './law/deadlines.js';
import { incomeKeptUntil } from './returns/income-keep.js';
import { returnToday, type Fail, type Who } from './returns/common.js';
import type { IncomeReturns } from './returns/income-service.js';
import type { AccountingSole } from './sole.js';
import { buildIncomeDeadlines } from './sole-deadlines.js';
import type { AccountingStore } from './store.js';
import type { OwnerOutlook } from './owner-outlook-service.js';

/** `AccountingService` から借りる処理。 */
export interface OwnerDeadlineDeps {
  store: AccountingStore;
  income: IncomeReturns;
  sole: AccountingSole;
  /** 10 月と 12 月の、見込みの知らせ（第61.22.6節） */
  outlook: OwnerOutlook;
  /** 会社の管理者（事業主がまだ決まっていないときに知らせる相手） */
  admins: (tenantId: string) => Promise<string[]>;
  record: (who: Who, action: string, detail: Record<string, unknown>) => Promise<void>;
  now: () => Date;
}

interface Made { rows: DeadlineRow[]; /** 事業主。まだ決まっていなければ `null` */ owner: { userId: string; allowed: string[] } | null; saved: Map<string, BkDeadlineSaved>; notified: Map<string, string[]>; questions: string[] }

/**
 * 事業主の期限の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）。どの口も、初めに `IncomeReturns.forDeadlines` で区画を見られる人かを確かめる
 */
export class OwnerDeadlines {
  /** その日の見回りを終えた会社（同じ日に何度も計算しない。知らせた印はデータベースにある） */
  private readonly seen = new Map<string, string>();

  constructor(private readonly deps: OwnerDeadlineDeps) {}

  /** その人が見てよい、事業主の期限。見られない人と、個人事業でない会社では `null`。 */
  async make(who: Who): Promise<Made | null> {
    const g = await this.deps.income.forDeadlines(who);
    if (!g) return null;
    const { filing } = bkSoleOf(g.c.settings);
    const today = returnToday(this.deps);
    if (!g.owner) {
      // 事業主が決まるまでは、だれにも知られてよい確定申告の期限だけを、会社の管理者に出す
      const rows = buildIncomeDeadlines({ today, returns: g.returns, priorTax: null, filing, openedOn: null, family: { undeclared: false, over: false }, saved: new Map() }).filter((r) => r.item.kind === 'income-return');
      for (const { item } of rows) Object.assign(item, { marks: false, why: `${item.why}。「確定申告」で、申告をする事業主を決めてください` });
      return { rows, owner: null, saved: new Map(), notified: new Map((await this.deps.store.listDeadlines(who.tenantId)).map((x) => [x.key, x.notified])), questions: [] };
    }
    const [books, list] = await Promise.all([this.deps.sole.forDeadlines(g.c), this.deps.store.listIncomeDeadlines(who.tenantId, who.userId, g.owner.userId)]);
    const saved = new Map(list.map((x) => [x.key, { ...NO_DEADLINE, ...x.data }]));
    return {
      rows: buildIncomeDeadlines({ today, returns: g.returns, priorTax: g.priorTax, filing, openedOn: g.openedOn, family: books, saved }), owner: g.owner, saved, notified: new Map(list.map((x) => [x.key, x.notified])),
      questions: books.founded && !g.openedOn ? ['事業を始めた日（「確定申告」の「予定納税・住民税・開業」）'] : [],
    };
  }

  /** 出した・今年は出さない・取り消しを残す（区画を見られる人だけ）。 */
  async mark(who: Who, key: string, action: unknown, on: unknown): Promise<Fail | null> {
    const m = await this.make(who);
    const item = m?.rows.find((r) => r.item.key === key)?.item;
    if (!m?.owner || !item) return { error: 'この期限は、いまの一覧にありません。画面を読み込み直してください' };
    const r = markOf(item, action, on, returnToday(this.deps));
    if ('error' in r) return r;
    this.seen.delete(who.tenantId);
    await this.deps.store.saveIncomeDeadline(who.tenantId, who.userId, m.owner.userId, key, { ...(m.saved.get(key) ?? NO_DEADLINE), ...r });
    // 期限の名前は書かない（予定納税があることだけでも、税額のおよそが、帳簿の担当に分かるため）
    await this.deps.record(who, 'income', { year: Number(key.slice(key.indexOf(':') + 1).slice(0, 4)) });
    return null;
  }

  /** もうすぐ消える年の知らせ。年ごとに 1 度だけ。 */
  private async expiring(tenantId: string, ownerId: string, today: string): Promise<DeadlineNotice[]> {
    const { store } = this.deps;
    const out: DeadlineNotice[] = [];
    for (const { year, filedOn } of await store.incomeYears(tenantId, ownerId, ownerId)) {
      const until = incomeKeptUntil(year, filedOn);
      if (today > until || addDays(today, INCOME_KEEP.noticeDays) <= until || !(await store.claimIncomeDeadline(tenantId, ownerId, `keep:${year}-12`, '1'))) continue;
      const day = addDays(until, 1);
      const when = `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8))} 日`;
      out.push({ managers: false, title: `${year} 年分の確定申告の答えを、${when}に消します`, line: `**${year} 年分の確定申告の答えは、${when}に消します。** 申告の期限から ${INCOME_KEEP.years} 年が過ぎるためです。残しておきたいときは、それまでに「確定申告」で ${year} 年を開き、控え（PDF）を保存してください。帳簿は消えません` });
    }
    return out;
  }

  /** 知らせるものと相手を返す（見回りから、9 時より後に 1 日 1 度）。同じ段は 1 度だけ。 */
  async notices(c: Pick<ClosingBooks, 'tenantId'>): Promise<{ userIds: string[]; list: DeadlineNotice[] }> {
    const { store } = this.deps;
    const today = returnToday(this.deps);
    if (this.seen.get(c.tenantId) === today) return { userIds: [], list: [] };
    const owner = await store.getOwner(c.tenantId);
    let m = owner ? await this.make({ tenantId: c.tenantId, userId: owner.userId }) : null;
    const admins = m ? [] : await this.deps.admins(c.tenantId);
    if (!m && admins[0]) m = await this.make({ tenantId: c.tenantId, userId: admins[0] });
    if (!m) return { userIds: [], list: [] };
    const list: DeadlineNotice[] = [];
    for (const r of m.rows) {
      const stage = stageOf(r, today);
      const { key } = r.item;
      if (stage === null || (m.notified.get(key) ?? []).some((x) => x >= String(stage))) continue;
      if (await (m.owner ? store.claimIncomeDeadline(c.tenantId, m.owner.userId, key, String(stage)) : store.claimDeadline(c.tenantId, key, String(stage)))) list.push(noticeOf(r.item));
    }
    if (m.owner) {
      list.push(...await this.expiring(c.tenantId, m.owner.userId, today));
      const o = await this.deps.outlook.notice(c.tenantId, m.owner.userId);
      if (o) list.push({ ...o, managers: false });
    }
    this.seen.set(c.tenantId, today);
    return { userIds: m.owner ? [m.owner.userId, ...m.owner.allowed] : admins, list };
  }
}
