/**
 * @file 食料品の消費税が 1% になるときの、簡易課税をやめる特例の比べと、中間申告の特例の額（仕様書 第58.30.6節・第58.30.7節、ADR-0212）。
 *
 * 根拠は令和 8 年法律第 102 号 第 3 条・第 5 条と、国税庁「飲食料品に係る 2 年間の消費税率引下げに関するＱ＆Ａ」問 3-5・3-8・3-9。
 * 計算は申告書と同じ部品（`books.ts`・`consumption.ts`）を通す。計算できない形なら `null` を返し、近い額を出さない。
 */

import type { BkEntry, BkLine } from '@m2office/shared';
import { CT_FOOD, consumptionFromBooks, consumptionResult } from './books.js';

/** 帳簿から申告書の額を集めるときの材料。 */
export type FoodBooks = Parameters<typeof consumptionFromBooks>[0];

/**
 * 1% の対象になる食料品の行か。税率が変わる前の 8% のうち、定期購読の新聞は除く。変わった後の 8% は、新聞か前からの契約なので入れない。
 *
 * @remarks 帳簿に「新聞」という区分は残らないので、科目・相手・メモの「新聞」で見分ける。違っていれば、会社が額を入れて直す
 */
function isFood(e: BkEntry, l: BkLine, names: ReadonlyMap<string, string>): boolean {
  if (l.tax.kind !== 'sales' && l.tax.kind !== 'purchase') return false;
  return l.tax.rate === 1 || (l.tax.rate === 8 && e.date < CT_FOOD.from && !/新聞/.test(`${names.get(l.accountId) ?? ''} ${e.party} ${e.memo}`));
}
const namesOf = (i: FoodBooks) => new Map(i.accounts.map((a) => [a.id, a.name]));

/** 食料品を売っているか。 */
export function sellsFood(i: FoodBooks): boolean {
  const names = namesOf(i);
  return i.entries.some((e) => e.lines.some((l) => l.tax.kind === 'sales' && l.side === 'credit' && l.amount > 0 && isFood(e, l, names)));
}

/** 同じ帳簿を、原則と簡易の両方で計算した年の税額（国と地方の合計。マイナスは戻る額）。どちらかが計算できなければ `null`。 */
export function compareRules(i: FoodBooks): { general: number; simple: number } | null {
  const of = (taxRule: 'general' | 'simple') => consumptionResult(consumptionFromBooks({ ...i, settings: { ...i.settings, taxRule } }));
  const [general, simple] = [of('general'), of('simple')];
  return general && simple ? { general: general.year, simple: simple.year } : null;
}

/** 前の年度の国の消費税額と、食料品が 1% だったとして計算し直した額。どちらもマイナスは戻る額。 */
export interface FoodInterim {
  books: number;
  special: number;
  /** 8% のままの仕入れ（新聞など）として除いた、税込の額。簡易課税では仕入れが関わらないので `null` */
  kept: number | null;
}

/**
 * 中間申告の特例の額のもと。
 *
 * 原則の会社は、国税庁の簡単な計算（問 3-9）: 付表1-3 の 6.24% の列の ② と ⑦ から、食料品でない分を除いて 7/8 を掛け、第一表の ② と ⑦ から引く。
 * 簡易課税の会社は、食料品の売上の税額が全額控除されるので、食料品の行を除いて計算し直す（問 3-8 の注 3）。
 *
 * @param kept 8% のままの仕入れの、税込の額を会社が入れたもの。無ければ帳簿から見分ける
 */
export function foodInterim(i: FoodBooks, kept: number | null): FoodInterim | null {
  const r = consumptionResult(consumptionFromBooks(i));
  if (!r) return null;
  const names = namesOf(i);
  const at = (boxes: Record<string, number>, k: string) => boxes[k] ?? 0;
  const books = at(r.boxes, 'h1:9C') - at(r.boxes, 'h1:8C');
  if (i.settings.taxRule === 'simple') {
    const rest = consumptionResult(consumptionFromBooks({ ...i, entries: i.entries.map((e) => ({ ...e, lines: e.lines.filter((l) => !isFood(e, l, names)) })) }));
    return rest ? { books, special: at(rest.boxes, 'h1:9C') - at(rest.boxes, 'h1:8C'), kept: null } : null;
  }
  const other = { sales: 0, bought: 0, credited: 0 };
  for (const e of i.entries) {
    for (const l of e.lines) {
      if (l.tax.rate !== 8 || isFood(e, l, names)) continue;
      const n = l.side === 'credit' ? l.amount : -l.amount;
      if (l.tax.kind === 'sales') other.sales += n;
      else if (l.tax.kind === 'purchase' && l.tax.deduct > 0) { other.bought -= n; other.credited -= (n * l.tax.deduct) / 100; }
    }
  }
  const national = (n: number) => (n * 624) / 10_800;
  // 国の分が 6.24% から 0.78% になるので、減るのは 7/8
  const cut = (box: number, keep: number) => Math.floor((Math.max(0, box - keep) * 7) / 8);
  const sales = at(r.boxes, 'h1:2C') - cut(at(r.boxes, '1-3:2A'), national(other.sales));
  const credit = at(r.boxes, 'h1:7C') - cut(at(r.boxes, '1-3:7A'), national(kept ?? other.credited));
  return { books, special: sales - credit, kept: Math.round(other.bought) };
}
