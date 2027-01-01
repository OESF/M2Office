/**
 * @file 欠損金の繰戻しによる還付（法人税法 80 条。仕様書 第58.31.19節、ADR-0239）の計算。**推論に計算させない。**
 *
 * 赤字を 1 つ前の年度の所得に戻し、納めた法人税を返してもらう。地方法人税と防衛特別法人税は、手続をしなくても一緒に戻る。
 * **事業税には繰戻しが無い。** 住民税の法人税割では、戻った法人税の額を次の年度からの法人税額から引く。そのため、繰り越す欠損金の行に、事業税と法人税割で使う残りを別に持たせる。
 */

import { type BkCarryback, type BkCarrybackYear, type BkCorpAnswers, type BkCorpLoss } from '@m2office/shared';

/** 中小企業の欠損金が対象になる期間の終わり（租税特別措置法 66 条の 12。2027-01-01 に国税庁の記載要領で確かめた）。 */
export const CARRYBACK_UNTIL = '2028-03-31';

/** 計算の材料。 */
export interface CarrybackInput {
  /** 戻す額。`null` はいっぱいまで */
  amount: number | null;
  before: BkCarrybackYear;
}

/** 割合を掛ける（1 円未満切り捨て）。額が大きくても、桁を落とさない。 */
const share = (n: number, a: number, b: number): number => (b > 0 ? Number((BigInt(n) * BigInt(a)) / BigInt(b)) : 0);

/**
 * 還付請求書の欄を計算する。
 *
 * @param loss この年度の欠損金額
 * @param rates 地方法人税と防衛特別法人税の率（%）
 */
export function carryback(loss: number, i: CarrybackInput, rates: { local: number; defense: number }): BkCarryback {
  const { before: b } = i;
  const most = Math.min(loss, b.income);
  const used = Math.max(0, Math.min(i.amount ?? most, most));
  const paid = b.tax + b.withheld;
  const refund = share(paid, used, b.income);
  // 一緒に戻る 2 つの税は、前の年度に納めた額まで
  const part = (rate: number, cap: number) => Math.min(share(refund, Math.round(rate * 1000), 100_000), cap);
  return { from: b.from, to: b.to, loss, used, income: b.income, tax: b.tax, withheld: b.withheld, paid, refund, local: part(rates.local, b.local), defense: part(rates.defense, b.defense) };
}

/** 繰戻しを使うときに、残っていること。`loss` はこの年度の欠損金額。 */
export function carrybackTodo(a: BkCorpAnswers, loss: number, year: { from: string; to: string; founded: boolean }): string[] {
  const c = a.carryback;
  if (!c.use) return [];
  const no = (why: string) => [`赤字を前の年度に戻す: ${why}。「使う」を外してください`];
  if (loss <= 0) return no('この年度は赤字ではありません');
  if (year.founded) return no('設立した年度なので、前の年度がありません');
  if (year.to > CARRYBACK_UNTIL) return no('2028 年 3 月までに終わる年度だけの特例です');
  const b = c.before;
  if (!b || b.income + b.tax + b.withheld === 0) return ['赤字を前の年度に戻す: 前の年度の申告書の額を入れてください'];
  if (b.income <= 0) return no('前の年度に所得がありません');
  if (b.tax + b.withheld <= 0) return no('前の年度に納めた法人税がありません');
  const out: string[] = [];
  const oldest = `${Number(year.from.slice(0, 4)) - 1}${year.from.slice(4)}`;
  if (b.from < oldest || b.from >= year.from) out.push('赤字を前の年度に戻す: 前の年度の始まりの日を、正しく入れてください（この年度の始まる日から 1 年以内に始まった年度だけです）');
  if (!c.checked) out.push('赤字を前の年度に戻す: 条件を確かめてください');
  return out;
}

/** 前の年度の申告書の控えから、還付請求書に写す額を作る。 */
export const carrybackYear = (boxes: Record<string, number>, from: string, to: string): BkCarrybackYear => ({
  from, to, income: Math.max(0, boxes['1:1'] ?? 0), tax: boxes['1:13'] ?? 0, withheld: boxes['1:12'] ?? 0, local: boxes['1:38'] ?? 0, defense: boxes['1-1:57'] ?? 0,
});

/** 事業税で使える欠損金の合計。繰戻しをしていなければ、法人税と同じ額。 */
export const businessLoss = (losses: BkCorpLoss[]): number => losses.reduce((n, x) => n + (x.local ?? x.amount), 0);

/** 法人税割の計算で、法人税額からまだ引いていない、戻った法人税の合計。 */
export const refundedTax = (losses: BkCorpLoss[]): number => losses.reduce((n, x) => n + (x.back ?? 0), 0);

/**
 * この年度で使った後の、事業税と法人税割の残りを、古い順に引いて付ける。
 *
 * @param rows まだ使える欠損金（古い順）
 * @param left 法人税で使った後の残り（期限が切れる分は 0）
 * @param income 欠損金を引く前の所得
 * @param tax 控除の後の法人税額
 * @param ends この年度で期限が切れるか
 */
export function carryLosses(rows: BkCorpLoss[], left: (x: BkCorpLoss) => number, income: number, tax: number, ends: (x: BkCorpLoss) => boolean): BkCorpLoss[] {
  let [gain, paid] = [Math.max(0, income), Math.max(0, tax)];
  return rows.flatMap((x) => {
    const own = x.local ?? x.amount;
    const local = Math.min(own, gain);
    const back = Math.min(x.back ?? 0, paid);
    gain -= local;
    paid -= back;
    if (ends(x)) return [];
    // 古い行の事業税の残りを先に使うと、ほかの行の残りも、法人税とずれる
    const amount = left(x);
    const next: BkCorpLoss = { from: x.from, to: x.to, amount, ...(x.local === undefined && own - local === amount ? {} : { local: own - local }), ...(x.back === undefined ? {} : { back: x.back - back }) };
    return next.amount + (next.local ?? 0) + (next.back ?? 0) > 0 ? [next] : [];
  });
}
