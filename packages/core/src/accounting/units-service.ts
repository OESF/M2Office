/**
 * @file 会計の「部門」の窓口（仕様書 第58.31.6節、ADR-0238）。部門を足す・やめる、仕訳に部門を付ける、覚えから自動で付ける、部門ごとの損益を出す。
 *
 * - **部門を足して付けるのは経理の担当だけ。** 部門ごとの損益は、帳簿を見られる人が見られる
 * - 部門の給与の合計を受け取るかは、**人事の担当だけ**が決める（第58.5節、第30.4節 H-3）
 * - 仕訳の行は変えない。締めた月の仕訳にも、部門だけは付けられる
 */

import { randomUUID } from 'node:crypto';
import { BK_COMMON_NAME, BK_UNIT_BY, BK_UNIT_LIMITS, bkFiscalYear, bkMonthEnd, bkShiftMonth, type BkEntry, type BkUnit, type BkUnitMark, type BkUnitResult, type BkUnitRule, type BkUnitShare, type PayRun, type PaySlip } from '@m2office/shared';
import { accountOf } from './calc.js';
import type { ClosingBooks, ClosingDeps } from './closing-service.js';
import { str } from './returns/common.js';
import { partyKey, sameParty } from './statement.js';
import type { AccountingStore } from './store.js';
import { accountRuleKey, canMark, departmentKey, guessUnit, isLoose, lineShape, payrollParts, readShares, resultIds, splitByUnit, unitMoves, unitOfDepartment, unitResult, type UnitMove } from './units.js';

type Fail = { error: string };
type Who = { tenantId: string; userId: string };

/** 人事の台帳から使うもの（所属だけ。額は {@link UnitsDeps.payroll} の中で部門の合計にする）。 */
export interface UnitPerson { id: string; userId: string | null; department: string; category: string; active: boolean }

/** `AccountingService` から借りる処理。 */
export interface UnitsDeps {
  store: AccountingStore;
  officerOpen: (who: Who) => Promise<ClosingBooks | Fail>;
  viewerOpen: (who: Who) => Promise<ClosingBooks | Fail>;
  people: (tenantId: string) => Promise<UnitPerson[]>;
  /** 請求書の ID → 受注と請求書を作った人（利用者の ID。先に確かめる順） */
  sellers: (c: ClosingBooks) => Promise<Map<string, string[]>>;
  /** 給与の回と明細。人事の担当が許していなければ `null` */
  payroll: (c: ClosingBooks) => Promise<{ run: PayRun; slips: () => Promise<PaySlip[]> }[] | null>;
  record: ClosingDeps['record'];
  /** 仕訳の記録に残す */
  noted: (who: Who, entryId: string, detail: Record<string, unknown>) => Promise<void>;
}

const isMonth = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const sameShares = (a: BkUnitShare[], b: BkUnitShare[]): boolean => JSON.stringify(a) === JSON.stringify(b);
/** 分け方の言葉（「本店 6・駅前店 4」）。 */
export const sharesText = (shares: BkUnitShare[], names: ReadonlyMap<string, string>): string =>
  shares.map((s) => `${names.get(s.unit) ?? BK_COMMON_NAME}${shares.length > 1 ? ` ${s.weight}` : ''}`).join('・') || BK_COMMON_NAME;

/**
 * 「部門」の処理。
 *
 * @remarks テナント境界: すべての読み書きは会社の ID で絞る（不変則 I-2）
 */
export class AccountingUnits {
  constructor(private readonly deps: UnitsDeps) {}

  private marks(list: BkUnitMark[]): Map<string, BkUnitMark> { return new Map(list.map((m) => [m.entryId, m])); }

  /** 使っている部門。1 つも無ければ、画面にも答えにも部門を出さない。 */
  async active(tenantId: string): Promise<BkUnit[]> { return (await this.deps.store.listUnits(tenantId)).filter((u) => u.active); }

  // ---- 部門を決める --------------------------------------------------------------------------------

  /** 部門の一覧と覚え。所属の候補も返す（経理の担当だけ）。 */
  async list(who: Who): Promise<Fail | { units: BkUnit[]; rules: (BkUnitRule & { text: string })[]; departments: string[] }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const [units, rules, people] = await Promise.all([this.deps.store.listUnits(c.tenantId), this.deps.store.listUnitRules(c.tenantId), this.deps.people(c.tenantId)]);
    const names = new Map(units.map((u) => [u.id, u.name]));
    return { units, rules: units.length > 0 ? rules.map((r) => ({ ...r, text: sharesText(r.shares, names) })) : [], departments: [...new Set(people.filter((p) => p.active && p.department.trim()).map((p) => p.department.trim()))].sort() };
  }

  /**
   * 部門を足すか直す。足すと、始める前の仕訳にも記録と覚えから部門を付ける。
   *
   * @param input `id` が無ければ足す。同じ名前のやめた部門があれば、もう一度使い始める
   */
  async save(who: Who, input: { id?: unknown; name?: unknown; departments?: unknown; bankIds?: unknown; active?: unknown }): Promise<Fail | { unit: BkUnit; marked: number }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const units = await this.deps.store.listUnits(c.tenantId);
    const name = input.name === undefined ? '' : str(input.name, 200);
    const cur = input.id === undefined || input.id === null || input.id === '' ? units.find((u) => departmentKey(u.name) === departmentKey(name) && !u.active) : units.find((u) => u.id === input.id);
    if (input.id && !cur) return { error: '部門が見つかりません' };
    if (input.name !== undefined || !cur) {
      if (!name) return { error: '部門の名前を入れてください' };
      if (name.length > BK_UNIT_LIMITS.nameChars) return { error: `部門の名前は ${BK_UNIT_LIMITS.nameChars} 字までです` };
      if (departmentKey(name) === departmentKey(BK_COMMON_NAME)) return { error: `「${BK_COMMON_NAME}」は、部門の決まっていない分の呼び方なので使えません` };
      if (units.some((u) => u.id !== cur?.id && departmentKey(u.name) === departmentKey(name))) return { error: `「${name}」は、もうあります` };
    }
    if (!cur && units.length >= BK_UNIT_LIMITS.units) return { error: `部門は ${BK_UNIT_LIMITS.units} までです` };
    const words = (v: unknown, had: string[]) => (Array.isArray(v) ? [...new Set(v.map((x) => str(x, BK_UNIT_LIMITS.departmentChars)).filter(Boolean))].slice(0, BK_UNIT_LIMITS.departments) : had);
    const banks = new Set(c.banks.map((b) => b.id));
    const unit: BkUnit = {
      id: cur?.id ?? randomUUID(), name: name || cur!.name, departments: words(input.departments, cur?.departments ?? []), bankIds: words(input.bankIds, cur?.bankIds ?? []).filter((id) => banks.has(id)),
      active: input.active === undefined ? true : input.active === true, sort: cur?.sort ?? Math.max(0, ...units.map((u) => u.sort)) + 1,
    };
    if (!(await this.deps.store.saveUnit(c.tenantId, unit))) return { error: `「${unit.name}」は、もうあります` };
    await this.deps.record(who, 'unit', { id: unit.id, name: unit.name, active: unit.active });
    return { unit, marked: await this.apply(c) };
  }

  /** 部門をやめる。付けた仕訳の部門は、前の月の数字が変わらないように残す。1 度も使っていなければ削除する。 */
  async stop(who: Who, id: string): Promise<Fail | { ok: true }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const { store } = this.deps;
    const unit = (await store.listUnits(c.tenantId)).find((u) => u.id === id);
    if (!unit) return { error: '部門が見つかりません' };
    const has = (s: BkUnitShare[]) => s.some((x) => x.unit === id);
    const [marks, budgets, rules] = await Promise.all([store.listUnitMarks(c.tenantId), store.listBudgets(c.tenantId), store.listUnitRules(c.tenantId)]);
    for (const r of rules.filter((x) => has(x.shares))) await store.deleteUnitRule(c.tenantId, r.key);
    const used = marks.some((m) => has(m.shares) || m.rows?.includes(id) || m.parts?.some((p) => p.unit === id)) || budgets.some((b) => b.base.some((r) => r.unit === id) || b.changes.some((x) => x.unit === id));
    if (used) await store.saveUnit(c.tenantId, { ...unit, active: false }); else await store.deleteUnit(c.tenantId, id);
    await this.deps.record(who, 'unit', { id, name: unit.name, active: false });
    await this.apply(c);
    return { ok: true };
  }

  // ---- 仕訳に付ける --------------------------------------------------------------------------------

  /** 仕訳 1 つの部門（画面の仕訳の中身に添える）。部門を使っていなければ `null`。 */
  async ofEntry(tenantId: string, e: BkEntry, accounts: ClosingBooks['accounts']): Promise<{ units: { id: string; name: string }[]; mark: Pick<BkUnitMark, 'shares' | 'rows'> | null; text: string; by: string; rule: boolean } | null> {
    const units = await this.deps.store.listUnits(tenantId);
    if (!units.some((u) => u.active) || !canMark(e, resultIds(accounts))) return null;
    const mark = (await this.deps.store.listUnitMarks(tenantId, { entryId: e.id }))[0];
    const names = new Map(units.map((u) => [u.id, u.name]));
    const rows = mark?.rows && mark.shape === lineShape(e.lines) ? mark.rows : null;
    return {
      units: units.filter((u) => u.active).map(({ id, name }) => ({ id, name })), mark: mark && !mark.parts ? { shares: mark.shares, rows } : null,
      text: mark?.parts ? [...new Set(mark.parts.map((p) => names.get(p.unit) ?? BK_COMMON_NAME))].join('・') || BK_COMMON_NAME : rows ? [...new Set(rows.filter((u, n) => resultIds(accounts).has(e.lines[n]!.accountId)).map((u) => names.get(u) ?? BK_COMMON_NAME))].join('・') : sharesText(mark?.shares ?? [], names),
      by: mark ? BK_UNIT_BY[mark.by] : '', rule: partyKey(e.party).length >= 2,
    };
  }

  /**
   * 仕訳 1 つに部門を付ける。**締めた月の仕訳にも付けられる。** 額・科目・日付は変えない。
   *
   * @param input `shares` は全体の分け方（空の並びなら共通）、`rows` は行ごとの部門。`remember` が `false` でなければ、次から同じ相手に使う
   * @returns `more` は、同じ相手で部門の無かったほかの仕訳に付けた数
   */
  async mark(who: Who, entryId: string, input: { shares?: unknown; rows?: unknown; remember?: unknown }): Promise<Fail | { text: string; more: number }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const { store } = this.deps;
    const [e, units] = await Promise.all([store.getEntry(c.tenantId, entryId), store.listUnits(c.tenantId)]);
    if (!e || e.voidedAt) return { error: '仕訳が見つかりません' };
    if (!canMark(e, resultIds(c.accounts))) return { error: '売上か費用の行のある仕訳だけに、部門を付けられます' };
    const active = new Set(units.filter((u) => u.active).map((u) => u.id));
    const rows = Array.isArray(input.rows) ? input.rows.map(String) : null;
    if (rows && (rows.length !== e.lines.length || rows.some((u) => u !== '' && !active.has(u)))) return { error: '行ごとの部門を選び直してください' };
    const shares = rows ? [] : Array.isArray(input.shares) && input.shares.length === 0 ? [{ unit: '', weight: 1 }] : readShares(input.shares, active);
    if (!shares) return { error: '部門と割合を選び直してください' };
    const before = (await store.listUnitMarks(c.tenantId, { entryId }))[0];
    await store.saveUnitMarks(c.tenantId, [{ entryId, by: 'user', shares, rows, parts: null, shape: lineShape(e.lines), updatedBy: who.userId }]);
    const names = new Map(units.map((u) => [u.id, u.name]));
    const text = rows ? [...new Set(rows)].map((u) => names.get(u) ?? BK_COMMON_NAME).join('・') : sharesText(shares, names);
    await this.deps.noted(who, entryId, { before: before ? { by: before.by, shares: before.shares, rows: before.rows } : null, after: { shares, rows } });
    const key = partyKey(e.party);
    if (rows || input.remember === false || key.length < 2) return { text, more: 0 };
    return { text, more: await this.learn(who, c, { key, name: e.party, shares }) };
  }

  /** 覚えて、ほかの仕訳にも付ける。 */
  private async learn(who: Who, c: ClosingBooks, rule: BkUnitRule): Promise<number> {
    const { store } = this.deps;
    if ((await store.listUnitRules(c.tenantId)).filter((r) => r.key !== rule.key).length >= BK_UNIT_LIMITS.rules) return 0;
    await store.saveUnitRule(c.tenantId, rule, who.userId);
    return this.apply(c);
  }

  /**
   * 相手か科目の分け方を決める（「家賃は本店 6・支店 4 で」。秘書と画面から）。次からも、同じ割合で分ける。
   *
   * @param input `party` は相手の名前、`account` は科目の名前か ID。科目だけを言われて、その科目の相手が 1 つなら相手の覚えにする
   * @returns 決められなければ、わけと候補
   */
  async assign(who: Who, input: { party?: unknown; account?: unknown; shares: unknown }): Promise<Fail | { error: string; candidates: string[] } | { what: string; text: string; marked: number }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    const units = (await this.deps.store.listUnits(c.tenantId)).filter((u) => u.active);
    if (units.length === 0) return { error: '部門がまだありません。先に部門を決めてください' };
    const shares = readShares(input.shares, new Set(units.map((u) => u.id)));
    if (!shares) return { error: '部門と割合を、もう一度言ってください' };
    const party = str(input.party, 80);
    const words = departmentKey(str(input.account, 80));
    const result = resultIds(c.accounts);
    const near = c.accounts.filter((a) => a.active && result.has(a.id) && words.length >= 2 && departmentKey(a.name).includes(words));
    const account = words ? c.accounts.find((a) => result.has(a.id) && (a.id === input.account || departmentKey(a.name) === words)) ?? (near.length === 1 ? near[0] : undefined) : undefined;
    if (words && !account) return { error: `「${str(input.account, 80)}」という売上か費用の科目が 1 つに決まりません`, candidates: (near.length > 0 ? near : c.accounts.filter((a) => a.active && result.has(a.id))).slice(0, 80).map((a) => a.name) };
    const today = bkMonthEnd(c.open);
    const entries = (await this.deps.store.listEntries(c.tenantId, { from: `${bkShiftMonth(c.open, -13)}-01`, to: today })).filter((e) => canMark(e, result));
    const names = new Map(units.map((u) => [u.id, u.name]));
    const save = async (rule: BkUnitRule) => {
      const marked = await this.learn(who, c, rule);
      await this.deps.record(who, 'unit_rule', { id: rule.key, name: rule.name });
      return { what: rule.name, text: sharesText(shares, names), marked };
    };
    if (party) {
      const hit = entries.find((e) => partyKey(e.party) === partyKey(party)) ?? entries.find((e) => e.party && sameParty(e.party, party));
      if (!hit) return { error: `「${party}」という相手の、売上か費用の仕訳が見つかりません`, candidates: [...new Set(entries.map((e) => e.party).filter(Boolean))].slice(0, 30) };
      const key = partyKey(hit.party);
      return key.length >= 2 ? save({ key, name: hit.party, shares }) : { error: '相手の名前が短すぎて覚えられません。帳簿の画面で、仕訳ごとに付けてください' };
    }
    if (!account) return { error: '相手の名前か、科目の名前を言ってください' };
    return save({ key: accountRuleKey(account.id), name: account.name, shares });
  }

  /** 覚えを削除する。付けた部門は残る。 */
  async forget(who: Who, key: string): Promise<Fail | { ok: true }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    if (!(await this.deps.store.deleteUnitRule(c.tenantId, key))) return { error: '覚えが見つかりません' };
    await this.deps.record(who, 'unit_rule', { id: key });
    return { ok: true };
  }

  /**
   * 記録と覚えから、部門を付ける（取り込みのたびに呼ぶ）。
   *
   * 前の年度の始めからの仕訳が対象。人が決めたものは変えない。**締めた月の仕訳で、もう付いているものは変えない**（月の数字が後から動かないようにする）。
   *
   * @returns 新しく付けた数
   */
  async apply(c: ClosingBooks): Promise<number> {
    const { store } = this.deps;
    const units = await store.listUnits(c.tenantId);
    if (!units.some((u) => u.active)) return 0;
    const past = bkShiftMonth(bkFiscalYear(c.open, c.fiscalStartMonth).from, -12);
    const from = `${past < c.start ? c.start : past}-01`;
    const [entries, marks, rules, people, sellers, runs] = await Promise.all([
      store.listEntries(c.tenantId, { from, asc: true }), store.listUnitMarks(c.tenantId, { from }), store.listUnitRules(c.tenantId), this.deps.people(c.tenantId), this.deps.sellers(c), this.deps.payroll(c),
    ]);
    const ofDepartment = unitOfDepartment(units);
    const byId = new Map(people.map((p) => [`employee:${p.id}`, ofDepartment(p.department)]));
    const byUser = new Map(people.filter((p) => p.userId).map((p) => [`user:${p.userId}`, ofDepartment(p.department)]));
    const personUnit = (ref: string) => byId.get(ref) ?? byUser.get(ref) ?? null;
    const banks = new Map(c.banks.flatMap((b) => { const mine = units.filter((u) => u.active && u.bankIds.includes(b.id)); return mine.length === 1 ? [[b.accountId, mine[0]!.id] as const] : []; }));
    const result = resultIds(c.accounts);
    const clues = {
      rules: new Map(rules.map((r) => [r.key, r])), active: new Set(units.filter((u) => u.active).map((u) => u.id)), banks, result,
      person: (e: BkEntry): string | null => {
        if (e.source === 'expense') { const ref = e.lines.find((l) => l.ref.startsWith('person:'))?.ref.slice('person:'.length); return ref ? personUnit(ref) : null; }
        if (e.source === 'invoice') return (sellers.get(e.sourceId.split(/[#!]/)[0]!) ?? []).map((id) => personUnit(`user:${id}`)).find((u) => u) ?? null;
        return null;
      },
    };
    const had = this.marks(marks);
    const pay = new Map((runs ?? []).map((r) => [r.run.id, r]));
    const apart = new Set(people.filter((p) => p.category === (c.form === 'sole' ? 'family' : 'officer')).map((p) => p.id));
    const put: Omit<BkUnitMark, 'updatedAt'>[] = [];
    const drop: string[] = [];
    let fresh = 0;
    for (const e of entries) {
      if (!canMark(e, result)) continue;
      const cur = had.get(e.id);
      if (cur?.by === 'user' || (cur && e.date.slice(0, 7) < c.open)) continue;
      const base = { entryId: e.id, rows: null, shape: lineShape(e.lines), updatedBy: 'system' };
      let next: Omit<BkUnitMark, 'updatedAt'> | null = null;
      if (e.source === 'payroll') {
        const r = pay.get(e.sourceId);
        const parts = r ? payrollParts(r.run, await r.slips(), apart, (id) => byId.get(`employee:${id}`) ?? null, accountOf(c.accounts, r.run.kind === 'bonus' ? 'bonus' : 'salary')) : [];
        if (parts.length > 0) next = { ...base, by: 'payroll', shares: [], parts };
      } else {
        const g = guessUnit(e, clues);
        if (g) next = { ...base, by: g.by, shares: g.shares, parts: null };
      }
      if (!next) { if (cur) drop.push(e.id); continue; }
      if (cur && cur.by === next.by && sameShares(cur.shares, next.shares) && JSON.stringify(cur.parts) === JSON.stringify(next.parts) && cur.shape === next.shape) continue;
      put.push(next);
      if (!cur) fresh += 1;
    }
    if (drop.length > 0) await store.deleteUnitMarks(c.tenantId, { entryIds: drop });
    await store.saveUnitMarks(c.tenantId, put);
    return fresh;
  }

  /** 部門の給与をやめたとき、届いていた部門の合計を消す。 */
  async dropPayroll(tenantId: string): Promise<void> { await this.deps.store.deleteUnitMarks(tenantId, { by: 'payroll' }); }

  // ---- 部門ごとの損益 ------------------------------------------------------------------------------

  private async input(c: ClosingBooks, from: string, to: string) {
    const q = { from: `${from}-01`, to: bkMonthEnd(to) };
    const [units, entries, marks] = await Promise.all([this.deps.store.listUnits(c.tenantId), this.deps.store.listEntries(c.tenantId, { ...q, asc: true }), this.deps.store.listUnitMarks(c.tenantId, q)]);
    return { units, entries, marks: this.marks(marks), accounts: c.accounts, settings: { ...c.settings, fiscalStartMonth: c.fiscalStartMonth } };
  }

  /** 月・科目・部門ごとの額（予算が使う）。部門を使っていなければ、すべて「共通」。 */
  async moves(c: ClosingBooks, from: string, to: string): Promise<UnitMove[]> { return unitMoves(await this.input(c, from, to)); }

  /** その月の、科目ごと・相手ごとの額（予算との差のわけに使う）。相手の無い仕訳は、摘要を使わずに除く。 */
  async partyMoves(c: ClosingBooks, month: string): Promise<Map<string, Map<string, number>>> {
    const i = await this.input(c, month, month);
    const out = new Map<string, Map<string, number>>();
    const groups = new Map<string, BkEntry[]>();
    for (const e of i.entries) if (e.party && e.source !== 'payroll') groups.set(e.party, [...(groups.get(e.party) ?? []), e]);
    for (const [party, entries] of groups) {
      for (const m of unitMoves({ ...i, entries })) { const of = out.get(m.accountId) ?? new Map<string, number>(); of.set(party, (of.get(party) ?? 0) + m.amount); out.set(m.accountId, of); }
    }
    return out;
  }

  /** 部門ごとの損益。部門を使っていなければ `null`。 */
  async resultOf(c: ClosingBooks, from: string, to: string): Promise<BkUnitResult | null> {
    if ((await this.active(c.tenantId)).length === 0) return null;
    const first = from < c.start ? c.start : from;
    return unitResult(await this.input(c, first, to), first, to, to < c.open);
  }

  /** 部門ごとの損益（帳簿を見られる人）。 */
  async result(who: Who, from: unknown, to: unknown): Promise<Fail | { result: BkUnitResult | null }> {
    const c = await this.deps.viewerOpen(who);
    if ('error' in c) return c;
    if (!isMonth(from) || !isMonth(to) || from > to || to < c.start) return { error: '期間を正しく選んでください' };
    return { result: await this.resultOf(c, from, to) };
  }

  /** 「共通」のままの仕訳（人が共通と決めたものを除く。新しい順に 100 件まで。経理の担当だけ）。 */
  async loose(who: Who, from: unknown, to: unknown): Promise<Fail | { entries: BkEntry[] }> {
    const c = await this.deps.officerOpen(who);
    if ('error' in c) return c;
    if (!isMonth(from) || !isMonth(to) || from > to) return { error: '期間を正しく選んでください' };
    if ((await this.active(c.tenantId)).length === 0) return { entries: [] };
    const i = await this.input(c, from, to);
    const result = resultIds(c.accounts);
    return { entries: i.entries.filter((e) => e.source !== 'payroll' && canMark(e, result) && isLoose(e, i.marks)).reverse().slice(0, 100) };
  }

  /** 帳簿の書き出しに添えるもの。部門を使っていなければ `null`。権限は呼ぶ側が確かめる。 */
  async forExport(c: ClosingBooks, from: string, to: string): Promise<{ result: BkUnitResult; split: (e: BkEntry) => ReturnType<typeof splitByUnit>; names: Map<string, string> } | null> {
    const result = await this.resultOf(c, from, to);
    if (!result) return null;
    const i = await this.input(c, from, to);
    const [known, accounts] = [new Set(i.units.map((u) => u.id)), resultIds(c.accounts)];
    return { result, names: new Map(i.units.map((u) => [u.id, u.name])), split: (e) => splitByUnit(e, i.marks.get(e.id), known, accounts) };
  }

  /** 経営の相談の材料（第58.8.1節）。読む月の部門ごとの利益と、前の月との差。 */
  async facts(c: ClosingBooks, month: string): Promise<{ angle: string; text: string }[]> {
    const now = await this.resultOf(c, month, month);
    if (!now) return [];
    const prev = month > c.start ? await this.resultOf(c, bkShiftMonth(month, -1), bkShiftMonth(month, -1)) : null;
    const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
    const at = (id: string) => prev?.units.findIndex((u) => u.id === id) ?? -1;
    return [
      ...now.units.slice(0, -1).map((u, k) => {
        const was = at(u.id) < 0 ? null : prev!.profit[at(u.id)]!;
        const d = was === null ? 0 : now.profit[k]! - was;
        return `部門「${u.name}」の売上は ${yen(now.sales[k]!)}、その部門だけの費用は ${yen(now.costs[k]!)}、部門の利益は ${yen(now.profit[k]!)}${was === null ? '' : `（前の月は ${yen(was)}${d === 0 ? '' : `で、${yen(Math.abs(d))}${d > 0 ? '多い' : '少ない'}`}）`}`;
      }),
      `どの部門にも分けていない「共通」の費用は ${yen(now.costs.at(-1)!)}`,
    ].map((text) => ({ angle: '部門', text }));
  }
}
