/**
 * @file 帳簿の仕訳から、消費税の申告書のもとになる額を集める（仕様書 第58.19.1節）。
 *
 * 仕訳の行が持つ税込の額・税率・控除の割合をそのまま足す（割戻し計算）。値引きや返品は、科目の名前に「値引」「返品」などがあるときと、売上でない科目（入金から差し引かれた支払手数料）のときだけ「返還」の欄に入れ、ほかは売上や仕入れから直接引く（続けて同じ形にしていれば認められる）。
 * **まだ対応していない形を見つけたら、`stop` か `form` に理由を入れる。** 近い額を出して申告書にはしない。
 */

import { bkMonthEnd, bkShiftMonth, bkNamed, bkIs, type AccountingSettings, type BkAccount, type BkClosingAnswers, type BkEntry, type BkLine, type BkReturnSource } from '@m2office/shared';
import { isJapaneseHoliday } from '../../hr/holidays.js';
import { isRentalSales } from '../rentals.js';
import { RETURNED, isSalesReturn } from './common.js';
import { ZERO, consumptionReturn, part, type CtInput, type CtResult, type Rates } from './consumption.js';

/** 集めた額と、どの科目から来たか。 */
export interface CtBooks {
  input: CtInput;
  sources: BkReturnSource[];
  /** 簡易課税の、売上の科目ごとの事業の種類 */
  kinds: { accountId: string; kind: number }[];
  stop: string;
  /** 申告書の様式がまだ無いわけ（決算の計上は、帳簿の差で続けられる） */
  form: string;
  notes: string[];
}

/** 申告書の様式がそろっている課税期間（始まりと終わりの月）。食料品の税率が 8% に戻る 2029 年 4 月からの様式は、まだ分からない。 */
export const CT_FORM_RANGE = { from: '2023-10', to: '2029-03' } as const;
/** 食料品が 1% になる日と、0.78% の列がある様式を使い始める課税期間の終わりの月（第58.30.2節）。 */
export const CT_FOOD = { from: '2027-04-01', formTo: '2027-04' } as const;

const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
const colOf = (rate: number): keyof Rates => (rate === 1 ? 'y' : rate === 8 ? 'a' : 'b');
const add = (p: Rates, rate: number, n: number): Rates => ({ ...p, [colOf(rate)]: p[colOf(rate)] + n });
/** マイナスになった税率の分は、返還の側に移す。 */
const turn = (p: Rates, back: Rates): [Rates, Rates] => {
  const f = (g: (k: keyof Rates) => number): Rates => ({ y: g('y'), a: g('a'), b: g('b') });
  return [f((k) => Math.max(0, p[k])), f((k) => back[k] + Math.max(0, -p[k]))];
};

/**
 * 中間に納めた額を、国の分と地方の分に分ける。
 *
 * @returns 分けられなければ `null`（何回かに分けて納めていて、1 回の計算では合わないとき）
 */
export function splitInterim(total: number, local?: number): { national: number; local: number } | null {
  if (total === 0) return { national: 0, local: 0 };
  if (local !== undefined) return local <= total ? { national: total - local, local } : null;
  if (total % 100 !== 0) return null;
  const near = Math.floor((total * 78) / 10_000) * 100;
  for (let n = near - 300; n <= near + 300; n += 100) if (n >= 0 && n + Math.floor((n * 22) / 78 / 100) * 100 === total) return { national: n, local: total - n };
  return null;
}

/** 受け取った利息の科目か（消費税の区分が無くても、非課税の売上に数える）。 */
const interest = (a: BkAccount | undefined): boolean => (!!a && bkIs(a, 'interest-income')) || (a?.section === 'other-income' && bkNamed(a, /受取利息/));

/** 帳簿から集める。 */
export function consumptionFromBooks(i: {
  from: string; to: string; months: number; entries: BkEntry[]; accounts: BkAccount[]; settings: Pick<AccountingSettings, 'taxpayer' | 'taxRule'>; answers: Pick<BkClosingAnswers, 'simpleRate' | 'simpleKinds' | 'interimConsumption'>;
  baseSales: number | null;
}): CtBooks {
  const byId = new Map(i.accounts.map((a) => [a.id, a]));
  const sources = new Map<string, BkReturnSource>();
  const input: CtInput = {
    rule: i.settings.taxRule ?? 'general', food: i.to >= CT_FOOD.formTo, sales: ZERO, returns: ZERO, badDebts: ZERO, exportSales: 0, exemptSales: 0, purchases: ZERO, purchaseReturns: ZERO, transitional: [], kinds: [],
    interim: splitInterim(i.answers.interimConsumption?.amount ?? 0, i.answers.interimConsumption?.local) ?? { national: i.answers.interimConsumption?.amount ?? 0, local: 0 }, baseSales: i.baseSales,
  };
  const note = (label: string, l: BkLine, amount: number) => {
    const key = `${label}|${l.accountId}|${l.tax.rate}`;
    const s = sources.get(key) ?? { label, accountId: l.accountId, rate: l.tax.rate, amount: 0, count: 0 };
    sources.set(key, { ...s, amount: s.amount + amount, count: s.count + 1 });
  };
  const odd = new Set<number>();
  const kinds = new Map<number, { sales: Rates; returns: Rates }>();
  const own = new Map<string, number>();
  const basic = [90, 80, 70, 60, 50, 40].indexOf(i.answers.simpleRate ?? 0) + 1;
  /** 固定資産の売却は第四種、貸している物件の家賃は第六種（不動産業）。ほかは、会社が選んだ事業の種類。 */
  const kindOf = (a: BkAccount | undefined) => (a ? i.answers.simpleKinds[a.id] ?? (a.section === 'fixed-asset' || a.section === 'special-income' ? 4 : isRentalSales(a) ? 6 : basic) : basic);
  const groups = new Map<number, { amount: Rates; returns: Rates }>();
  const parties = new Map<string, number>();
  let unknown = { count: 0, amount: 0 };
  /** 食料品が 1% になった後の、8% の売上と仕入れ。新聞や前からの契約なら正しいので、止めずに件数を示す */
  const kept = { sales: { count: 0, amount: 0 }, bought: { count: 0, amount: 0 } };
  const keep = (k: 'sales' | 'bought', date: string, l: BkLine, n: number) => { if (l.tax.rate === 8 && date >= CT_FOOD.from && n > 0) kept[k] = { count: kept[k].count + 1, amount: kept[k].amount + n }; };
  for (const e of i.entries) {
    for (const l of e.lines) {
      const a = byId.get(l.accountId);
      const n = l.side === 'credit' ? l.amount : -l.amount;
      if ((l.tax.kind === 'sales' || l.tax.kind === 'purchase') && l.tax.rate !== 8 && l.tax.rate !== 10 && !(l.tax.rate === 1 && e.date >= CT_FOOD.from)) { odd.add(l.tax.rate); continue; }
      if (l.tax.kind === 'sales') {
        if (l.accountId === 'bad-debt' || (a && bkNamed(a, /貸倒/))) { input.badDebts = add(input.badDebts, l.tax.rate, -n); note('貸倒れ', l, -n); continue; }
        const back = n < 0 && isSalesReturn(a);
        keep('sales', e.date, l, n);
        const kind = kindOf(a);
        const k = kinds.get(kind) ?? { sales: ZERO, returns: ZERO };
        if (back) { input.returns = add(input.returns, l.tax.rate, -n); k.returns = add(k.returns, l.tax.rate, -n); } else { input.sales = add(input.sales, l.tax.rate, n); k.sales = add(k.sales, l.tax.rate, n); }
        kinds.set(kind, k);
        own.set(l.accountId, kind);
        note(back ? '売上の値引き・返品' : '課税売上', l, back ? -n : n);
      } else if (l.tax.kind === 'sales-export') { input.exportSales += n; note('輸出などの免税の売上', l, n); }
      else if (l.tax.kind === 'sales-exempt' || (l.tax.kind === 'none' && interest(a))) { input.exemptSales += n; note('非課税の売上', l, n); }
      else if (l.tax.kind === 'purchase') {
        const m = -n;
        if (l.tax.deduct === 0) { note('控除できない仕入れ', l, m); continue; }
        keep('bought', e.date, l, m);
        if (!l.tax.verified) unknown = { count: unknown.count + 1, amount: unknown.amount + m };
        const back = m < 0 && RETURNED.test(a?.name ?? '');
        if (l.tax.deduct === 100) {
          if (back) input.purchaseReturns = add(input.purchaseReturns, l.tax.rate, -m); else input.purchases = add(input.purchases, l.tax.rate, m);
          note(back ? '仕入れの値引き・返品' : '控除できる仕入れ', l, back ? -m : m);
        } else {
          const g = groups.get(l.tax.deduct) ?? { amount: ZERO, returns: ZERO };
          if (back) g.returns = add(g.returns, l.tax.rate, -m); else g.amount = add(g.amount, l.tax.rate, m);
          groups.set(l.tax.deduct, g);
          parties.set(e.party, (parties.get(e.party) ?? 0) + m);
          note(`${l.tax.deduct}% を控除できる仕入れ`, l, m);
        }
      }
    }
  }
  [input.purchases, input.purchaseReturns] = turn(input.purchases, input.purchaseReturns);
  input.transitional = [...groups].sort((x, y) => y[0] - x[0]).map(([percent, g]) => { const [amount, returns] = turn(g.amount, g.returns); return { percent, amount, returns }; });
  input.kinds = [...kinds].map(([kind, k]) => ({ kind, ...k }));

  const simple = input.rule === 'simple';
  const net = part(Math.max(0, input.sales.y - input.returns.y), 100, 101) + part(Math.max(0, input.sales.a - input.returns.a), 100, 108) + part(Math.max(0, input.sales.b - input.returns.b), 100, 110);
  const taxed = net + input.exportSales;
  const cap = i.from >= '2026-10' ? 100_000_000 : 1_000_000_000;
  const large = [...parties].find(([p, n]) => p && n > cap);
  const form = i.to > CT_FORM_RANGE.to ? '食料品の税率が 8% に戻る 2029 年 4 月からの期間を含む申告書には、まだ対応していません。様式が公開されたら、M2Office の更新で使えるようになります'
    : i.from < CT_FORM_RANGE.from ? '2023 年 10 月より前に始まる期間の申告書には、対応していません'
      : odd.size > 0 ? `この期間に使えない税率（${[...odd].join('%・')}%）の仕訳があります。税率を直してください`
        : '';
  const stop = simple && basic === 0 ? '事業の種類（みなし仕入率）を選んでください'
    : simple && i.baseSales !== null && i.baseSales > 50_000_000 ? `2 つ前の年度の課税売上高が 5,000 万円を超えるため（${yen(i.baseSales)}）、この年度は簡易課税を使えません。「設定」で原則に変えてください`
    : [input, ...kinds.values()].some((k) => k.sales.y < 0 || k.sales.a < 0 || k.sales.b < 0) ? '売上の合計がマイナスの税率があります。仕訳を直してください'
    : !simple && input.exemptSales > 0 && input.exemptSales * 20 > taxed + input.exemptSales ? '非課税の売上が 5% を超えるため、仕入れの消費税の全額は控除できません。この計算（個別対応か一括比例配分）には、まだ対応していません'
    : !simple && (taxed * 12) / i.months > 500_000_000 ? '課税売上が 5 億円を超えるため、仕入れの消費税の全額は控除できません。この計算（個別対応か一括比例配分）には、まだ対応していません'
    : !simple && large ? `登録番号の無い「${large[0]}」からの仕入れが、1 つの相手の上限（税込 ${yen(cap)}）を超えています。超えた分の計算には、まだ対応していません` : '';
  return {
    input, stop, form, sources: [...sources.values()].sort((x, y) => ORDER.indexOf(x.label.replace(/^\d+/, '')) - ORDER.indexOf(y.label.replace(/^\d+/, '')) || y.amount - x.amount),
    kinds: [...own].map(([accountId, kind]) => ({ accountId, kind })),
    notes: [...keptNotes(kept, simple), ...(!simple && unknown.count > 0 ? [`登録番号を確かめていない仕入れが ${unknown.count} 件（税込 ${yen(unknown.amount)}）あり、すべて控除できるものとして計算しています`] : [])],
  };
}

/** 4 月から後の 8% の件数と額。簡易課税では、仕入れの税率は計算に関わらない。 */
function keptNotes(k: Record<'sales' | 'bought', { count: number; amount: number }>, simple: boolean): string[] {
  const one = (label: string, x: { count: number; amount: number }) => (x.count > 0 ? [`${label} ${x.count} 件（税込 ${yen(x.amount)}）`] : []);
  const list = [...one('売上', k.sales), ...(simple ? [] : one('仕入れ', k.bought))];
  return list.length > 0 ? [`2027 年 4 月から後の日付で、8% のままの${list.join('と')}があります。新聞の定期購読か、前からの契約の食料品でなければ、1% に直してください`] : [];
}

const ORDER = ['課税売上', '売上の値引き・返品', '輸出などの免税の売上', '非課税の売上', '貸倒れ', '控除できる仕入れ', '仕入れの値引き・返品', '% を控除できる仕入れ', '控除できない仕入れ'];

/** 2 つ前の年度の、税抜きの課税売上高（免税の売上を含む）。 */
export function taxableSales(b: CtBooks): number {
  const { sales, returns, exportSales } = b.input;
  const one = (x: number, y: number, rate: number) => part(Math.max(0, x), 100, rate) - part(Math.max(0, y), 100, rate);
  return Math.max(0, one(sales.y, returns.y, 101) + one(sales.a, returns.a, 108) + one(sales.b, returns.b, 110) + exportSales);
}

/** 決算で使う、申告書と同じ計算の結果。止まっていれば `null`。 */
export const consumptionResult = (b: CtBooks): CtResult | null => (b.stop || b.form ? null : consumptionReturn(b.input));

/** 申告と納付の期限。年度の終わりから 2 か月（延長の届出があれば 3 か月）で、休みの日なら次の日に延びる。 */
export function returnDue(to: string, extended: boolean): string {
  return nextOpenDay(bkMonthEnd(bkShiftMonth(to, extended ? 3 : 2)));
}

/** その日が土日・祝日・年末年始（12 月 29 日〜1 月 3 日）なら、次の開いている日。 */
export function nextOpenDay(day: string): string {
  let d = day;
  const off = (s: string) => { const w = new Date(`${s}T00:00:00Z`).getUTCDay(); return w === 0 || w === 6 || isJapaneseHoliday(s) || /-(12-29|12-30|12-31|01-02|01-03)$/.test(s); };
  while (off(d)) d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return d;
}

