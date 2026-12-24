/**
 * @file 源泉徴収税額表（月額表）と、賞与の算出率の表を、国税庁の Excel と PDF から読む（仕様書 第59.12.5節、ADR-0200）。
 *
 * Excel と PDF は別々に読み、呼ぶ側が全部の数を突き合わせる。どちらも、読めない行があれば推測で埋めずに例外にする。
 * 令和 9 年分の本物のファイルで、本体の表と全部の数が一致することを確かめた（2026-12-24）。
 */

import { plainText } from '@m2office/shared';
import type { BonusRateRow, BonusRates, LawMeta, WithholdingMonthly } from '../../hr/law/types.js';
import { cleanText, columnTexts, numbersIn, reiwa, toNumber, type Cell, type Grid } from './grid.js';

/** 出どころを除いた、月額表の中身。 */
export type MonthlyValue = Omit<WithholdingMonthly, keyof LawMeta>;
/** 出どころを除いた、賞与の表の中身。 */
export type BonusValue = Omit<BonusRates, keyof LawMeta>;

const uniq = <T>(list: T[]): T[] => [...new Set(list)];
/** 行の中の半角の数字と空白をそろえる（空白は残す）。 */
const tidyLine = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();

/** 74 万円以上の段の率と、乙欄の式と、7 人を超えるときに引く額（文に書かれているところ）。 */
function monthlyRules(text: string): Pick<MonthlyValue, 'otsuAbove' | 'extraDependentDeduction'> & { koRates: Map<number, number> } {
  const koRates = new Map<number, number>();
  for (const m of text.matchAll(/([\d,]{1,12})円の場合の税額に、その月の社会保険料等控除後の給与等の金額のうち([\d,]{1,12})円を超える金額の([\d.]{1,8})%/g)) {
    if (m[1] !== m[2]) throw new Error('税額の式を読めませんでした');
    koRates.set(toNumber(m[1]!), Number(m[3]));
  }
  const otsu = new Map<number, { min: number; base: number; rate: number }>();
  for (const m of text.matchAll(/([\d,]{1,12})円に、その月の社会保険料等控除後の給与等の金額のうち([\d,]{1,12})円を超える金額の([\d.]{1,8})%/g)) {
    const row = { min: toNumber(m[2]!), base: toNumber(m[1]!), rate: Number(m[3]) };
    const old = otsu.get(row.min);
    if (old && (old.base !== row.base || old.rate !== row.rate)) throw new Error('乙欄の式が、同じファイルの中で食い違っています');
    otsu.set(row.min, row);
  }
  const extra = uniq([...text.matchAll(/1人ごとに([\d,]{1,12})円を控除した金額/g)].map((m) => toNumber(m[1]!)));
  if (extra.length !== 1) throw new Error('扶養親族等が 7 人を超えるときに引く額を読めませんでした');
  return { koRates, otsuAbove: [...otsu.values()].sort((a, b) => a.min - b.min), extraDependentDeduction: extra[0]! };
}

function monthly(year: string | undefined, below: { max: number; otsuRate: number } | null, rows: number[][], above: number[][], text: string): MonthlyValue {
  if (!year) throw new Error('何年分の表かを読めませんでした');
  if (!below || !Number.isFinite(below.otsuRate)) throw new Error('表の始まりの行を読めませんでした');
  if (rows.length < 50) throw new Error('税額の行を読めませんでした');
  const r = monthlyRules(text);
  return {
    year: reiwa(year), below,
    rows: rows.map((n) => ({ min: n[0]!, max: n[1]!, ko: n.slice(2, 10), otsu: n[10]! })),
    above: above.map((n) => {
      const koRate = r.koRates.get(n[0]!);
      if (koRate === undefined) throw new Error(`${n[0]!.toLocaleString('ja-JP')} 円を超える金額の率を読めませんでした`);
      return { min: n[0]!, ko: n.slice(1, 9), koRate };
    }),
    otsuAbove: r.otsuAbove, extraDependentDeduction: r.extraDependentDeduction,
  };
}

/** 月額表を Excel から読む。 */
export function monthlyFromGrids(grids: Grid[]): MonthlyValue {
  const g = grids.find((x) => { const head = x.rows.slice(0, 4).flat().filter((c) => typeof c === 'string').map(plainText).join(''); return head.includes('源泉徴収税額表') && head.includes('月額表'); });
  if (!g) throw new Error('月額表のシートがありません');
  const head = plainText(g.rows.slice(0, 4).flat().filter((c) => typeof c === 'string').join(''));
  let below: { max: number; otsuRate: number } | null = null;
  const rows: number[][] = [];
  const above: number[][] = [];
  for (const row of g.rows) {
    const nums = numbersIn(row);
    const texts = row.map((c) => (typeof c === 'string' ? plainText(c) : ''));
    const under = texts.indexOf('円未満');
    if (!below && under > 0 && typeof row[under - 1] === 'number') {
      below = { max: row[under - 1] as number, otsuRate: Number(/([\d.]{1,8})%に相当する金額/.exec(texts.join(''))?.[1]) };
      continue;
    }
    const start = texts.map((t) => /^([\d,]{1,12})円$/.exec(t)?.[1]).find(Boolean);
    if (start && nums.length >= 8) above.push([toNumber(start), ...nums.slice(0, 8)]);
    // 先頭に行の番号が付くことがある
    else if (nums.length === 11 || nums.length === 12) rows.push(nums.slice(-11));
  }
  return monthly(/令和(\d{1,2}|元)年分/.exec(head)?.[1], below, rows, above, columnTexts(g));
}

/** 月額表を PDF の文字から読む。 */
export function monthlyFromText(raw: string): MonthlyValue {
  const text = cleanText(raw);
  const flat = plainText(text);
  const lines = text.split('\n').map(tidyLine);
  const b = /([\d,]{1,12})円未満0{8}その月の社会保険料等控除後の給与等の金額の([\d.]{1,8})%/.exec(flat);
  const rows = lines.filter((l) => /^[\d,]+(?: [\d,]+){10}$/.test(l)).map((l) => l.split(' ').map(toNumber));
  const above = lines.filter((l) => /^[\d,]+円(?: [\d,]+){8,9}$/.test(l)).map((l) => l.replace('円', '').split(' ').map(toNumber).slice(0, 9));
  return monthly(/源泉徴収税額表\(令和(\d{1,2}|元)年分\)/.exec(flat)?.[1], b ? { max: toNumber(b[1]!), otsuRate: Number(b[2]) } : null, rows, above, flat);
}

/** 月額表の形のおかしなところ（行の抜けと重なり・税額の並び）。 @returns 無ければ空 */
export function monthlyProblems(v: MonthlyValue): string[] {
  const out: string[] = [];
  const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
  let at = v.below.max;
  for (const r of v.rows) {
    if (r.min !== at || r.max <= r.min) out.push(`${yen(r.min)}の行の前が続いていません`);
    at = r.max;
  }
  if (v.above[0]?.min !== at || v.otsuAbove[0]?.min !== at) out.push(`${yen(at)}から上の段が続いていません`);
  const steps = [...v.rows.map((r) => ({ min: r.min, ko: r.ko })), ...v.above];
  for (const [i, r] of steps.entries()) {
    const prev = steps[i - 1];
    if (r.ko.length !== 8 || r.ko.some((n) => !Number.isInteger(n) || n < 0)) out.push(`${yen(r.min)}の行の税額を読めていません`);
    if (r.ko.some((n, d) => d > 0 && n > r.ko[d - 1]!)) out.push(`${yen(r.min)}の行で、扶養親族等が多いほうの税額が大きくなっています`);
    if (prev && r.ko.some((n, d) => n < prev.ko[d]!)) out.push(`${yen(r.min)}の行の税額が、上の行より小さくなっています`);
    if (prev && r.min <= prev.min) out.push(`${yen(r.min)}の段の並びが逆です`);
  }
  for (const [i, r] of v.rows.entries()) if (i > 0 && r.otsu < v.rows[i - 1]!.otsu) out.push(`${yen(r.min)}の行の乙欄が、上の行より小さくなっています`);
  // 上の段の税額は、1 つ下の段の式で求めた額より小さくならない。基礎控除が減る段（令和 9 年分では 213 万円から）では、少し大きくなる
  for (const [i, a] of v.above.entries()) {
    const p = v.above[i - 1];
    const over = (n: number, d: number) => n - (p!.ko[d]! + ((a.min - p!.min) * p!.koRate) / 100);
    if (p && a.ko.some((n, d) => over(n, d) < -20 || over(n, d) > a.min * 0.01)) out.push(`${yen(a.min)}の税額が、1 つ下の段の式と合いません`);
  }
  for (const [i, o] of v.otsuAbove.entries()) {
    const p = v.otsuAbove[i - 1];
    if (p && Math.abs(p.base + ((o.min - p.min) * p.rate) / 100 - o.base) > 200) out.push(`乙欄の ${yen(o.min)}の額が、1 つ下の段の式と合いません`);
  }
  return uniq(out);
}

type Range = [number, number | null];

/** 「87 千円未満」「3,495 千円以上」「100 263」の並びを、[以上, 未満]（円）にする。 */
function ranges(cells: (number | string)[]): Range[] {
  const out: Range[] = [];
  for (let i = 0; i + 1 < cells.length; i += 2) {
    const [a, b] = [cells[i], cells[i + 1]];
    if (typeof a !== 'number') throw new Error('賞与の表の範囲を読めませんでした');
    if (typeof b === 'number') out.push([a * 1000, b * 1000]);
    else if (b === '千円未満') out.push([0, a * 1000]);
    else if (b === '千円以上') out.push([a * 1000, null]);
    else throw new Error('賞与の表の範囲を読めませんでした');
  }
  if (cells.length % 2) throw new Error('賞与の表の範囲を読めませんでした');
  return out;
}

function bonus(year: string | undefined, rows: { rate: number; list: Range[] }[]): BonusValue {
  if (!year) throw new Error('何年分の表かを読めませんでした');
  if (rows.length < 10) throw new Error('賞与の表の行を読めませんでした');
  return {
    year: reiwa(year),
    rows: rows.map((r): BonusRateRow => {
      if (r.list.length !== 8 && r.list.length !== 9) throw new Error(`率 ${r.rate}% の行のマスの数が違います`);
      return { rate: r.rate, ko: r.list.slice(0, 8), otsu: r.list[8] ?? null };
    }),
  };
}

const unit = (c: Cell): c is string => typeof c === 'string' && /^千円(未満|以上)$/.test(plainText(c));

/** 賞与の表を Excel から読む。 */
export function bonusFromGrids(grids: Grid[]): BonusValue {
  const g = grids.find((x) => plainText(x.rows.slice(0, 5).flat().filter((c) => typeof c === 'string').join('')).includes('賞与に対する源泉徴収税額の算出率の表'));
  if (!g) throw new Error('賞与の表のシートがありません');
  const rows: { rate: number; list: Range[] }[] = [];
  for (const row of g.rows) {
    const cells = row.filter((c): c is number | string => typeof c === 'number' || unit(c)).map((c) => (typeof c === 'string' ? plainText(c) : c));
    if (cells.length < 17 || typeof cells[0] !== 'number') continue;
    rows.push({ rate: cells[0], list: ranges(cells.slice(1)) });
  }
  return bonus(/算出率の表\(令和(\d{1,2}|元)年分\)/.exec(columnTexts(g))?.[1], rows);
}

/** 賞与の表を PDF の文字から読む。左のページ（率と 0〜3 人）と右のページ（4〜7 人と乙欄）を、行の順でつなぐ。 */
export function bonusFromText(raw: string): BonusValue {
  const text = cleanText(raw);
  const cells = (l: string) => l.split(' ').map((t) => (/^[\d,.]+$/.test(t) ? toNumber(t) : t));
  const pair = '[\\d,]+ (?:千円未満|千円以上|[\\d,]+)';
  const left: { rate: number; list: Range[] }[] = [];
  const right: Range[][] = [];
  for (const l of text.split('\n').map(tidyLine)) {
    if (new RegExp(`^\\d+\\.\\d+(?: ${pair}){4}$`).test(l)) left.push({ rate: cells(l)[0] as number, list: ranges(cells(l).slice(1)) });
    else if (new RegExp(`^${pair}(?: ${pair}){3,4}$`).test(l)) right.push(ranges(cells(l)));
  }
  if (left.length !== right.length) throw new Error('賞与の表の左右のページの行の数が違います');
  return bonus(/算出率の表\(令和(\d{1,2}|元)年分\)/.exec(plainText(text))?.[1], left.map((r, i) => ({ rate: r.rate, list: [...r.list, ...right[i]!] })));
}

/** 賞与の表の形のおかしなところ。 @returns 無ければ空 */
export function bonusProblems(v: BonusValue): string[] {
  const out: string[] = [];
  if (v.rows.some((r, i) => i > 0 && r.rate <= v.rows[i - 1]!.rate)) out.push('率の並びが逆です');
  const columns: [string, (Range | null)[]][] = [...Array.from({ length: 8 }, (_, d): [string, (Range | null)[]] => [`扶養親族等 ${d} 人`, v.rows.map((r) => r.ko[d] ?? null)]), ['乙欄', v.rows.map((r) => r.otsu)]];
  for (const [name, col] of columns) {
    const list = col.filter((x): x is Range => !!x);
    if (list[0]?.[0] !== 0 || list.at(-1)?.[1] !== null) out.push(`${name}の範囲の始まりか終わりを読めていません`);
    if (list.some((x, i) => i > 0 && list[i - 1]![1] !== x[0])) out.push(`${name}の範囲に、切れ目か重なりがあります`);
  }
  for (const r of v.rows) if (r.ko.some((x, d) => d > 0 && !!x && !!r.ko[d - 1] && x[0] < r.ko[d - 1]![0])) out.push(`率 ${r.rate}% の行で、扶養親族等が多いほうの範囲が低くなっています`);
  return out;
}

/** 国税庁の設例 1 つ（問題と答え）。 */
export interface OfficialExample { label: string; amount: number; dependents: number; column: 'ko' | 'otsu'; answer: number; previous?: number; rate?: number }

/**
 * 「源泉徴収税額の求め方」の設例を読む。読めた設例だけを返す（呼ぶ側は、読めた数が足りなければ通さない）。
 *
 * @param text PDF の文字
 */
export function officialExamples(text: string): { monthly: OfficialExample[]; bonus: OfficialExample[] } {
  const t = plainText(cleanText(text));
  const n = (re: RegExp, k = 1) => { const m = re.exec(t); return m?.[k] === undefined ? NaN : toNumber(m[k]!); };
  const pays = [...t.matchAll(/イ給与等の支給額\(月額\)([\d,]{1,12})円/g)].map((m) => toNumber(m[1]!));
  const monthly: OfficialExample[] = [
    { label: '月額表の甲欄', column: 'ko', amount: (pays[0] ?? NaN) - n(/ロ給与等から控除する社会保険料等([\d,]{1,12})円/), dependents: n(/ハ扶養親族等の数(\d{1,2})人/), answer: n(/記載されている金額([\d,]{1,12})円を求めます/) },
    { label: '月額表の乙欄', column: 'otsu', amount: pays[1] ?? NaN, dependents: 0, answer: n(/したがって、([\d,]{1,12})円\([\d,]{1,12}円×/) },
  ];
  const bonusList: OfficialExample[] = [{
    label: '賞与の表の甲欄', column: 'ko', amount: n(/イ賞与の支給額([\d,]{1,12})円/) - n(/ロ賞与から控除する社会保険料等([\d,]{1,12})円/), dependents: n(/ニ扶養親族等の数(\d{1,2})人/),
    previous: n(/ハ前月中の普通給与\(社会保険料等控除後\)の金額([\d,]{1,12})円/), rate: n(/記載されている率([\d.]{1,8})%/), answer: n(/を乗じた金額([\d,]{1,12})円/),
  }];
  const whole = (e: OfficialExample) => [e.amount, e.dependents, e.answer, e.previous ?? 0, e.rate ?? 0].every(Number.isFinite);
  return { monthly: monthly.filter(whole), bonus: bonusList.filter(whole) };
}
