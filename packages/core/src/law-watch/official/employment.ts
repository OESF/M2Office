/**
 * @file 雇用保険料率を、厚生労働省の案内の PDF から読む（仕様書 第59.12.5節、ADR-0200）。
 *
 * 公開されるのは PDF 1 つだけなので、2 つのファイルでの突き合わせはできない。数は 15 個なので、
 * 足し算（労働者 + 事業主 = 合計）と前の年度の行を確かめたうえで、運営者がすべての数を見比べる。
 */

import { plainText } from '@m2office/shared';
import type { EmploymentRates, LawMeta } from '../../hr/law/types.js';
import { cleanText, reiwa, tidyRate, toNumber } from './grid.js';

/** 出どころを除いた、雇用保険料率の中身。 */
export type EmploymentValue = Omit<EmploymentRates, keyof LawMeta>;

const KINDS = [
  { key: 'general', name: '一般の事業' },
  { key: 'agriculture', name: '清酒製造の事業' },
  { key: 'construction', name: '建設の事業' },
] as const;

/** 1 行の 5 つの率（1,000 分の。労働者・事業主・うち給付・うち二事業・合計）。 */
type Row = [number, number, number, number, number];

/** 行の中身を読み、足し算が合うことを確かめる。 */
function rates(line: string, name: string): Row {
  const n = [...line.matchAll(/(\d{1,3}(?:\.\d{1,3})?)\/1,000/g)].map((m) => toNumber(m[1]!));
  if (n.length !== 5) throw new Error(`${name}の率を読めませんでした`);
  const [worker, employer, benefit, services, total] = n as Row;
  if (tidyRate(benefit + services) !== employer || tidyRate(worker + employer) !== total) throw new Error(`${name}の率の足し算が合いません`);
  return n as Row;
}

const valueOf = (rows: Row[], effectiveFrom: string): EmploymentValue => ({
  effectiveFrom,
  general: tidyRate(rows[0]![0] / 1000), agriculture: tidyRate(rows[1]![0] / 1000), construction: tidyRate(rows[2]![0] / 1000),
  totalPerMille: { general: rows[0]![4], agriculture: rows[1]![4], construction: rows[2]![4] },
});

/**
 * 雇用保険料率の案内を読む。
 *
 * @returns 新しい率と、同じ紙にある前の年度の率（本体の表との突き合わせに使う）、運営者が見比べる行（公式の表の並びのまま）
 */
export function employmentFromText(raw: string): { value: EmploymentValue; previous: { year: number; value: EmploymentValue }; rows: { label: string; perMille: Row }[] } {
  const text = cleanText(raw).normalize('NFKC');
  const from = /令和(\d{1,2})\(\d{4}\)年(\d{1,2})月(\d{1,2})日から令和\d{1,2}\(\d{4}\)年\d{1,2}月\d{1,2}日までの雇用保険料率/.exec(plainText(text));
  if (!from) throw new Error('いつからの率かを読めませんでした');
  const year = reiwa(from[1]!);
  const lines = text.split('\n').map((l) => l.trim());
  const now: Row[] = [];
  const before: Row[] = [];
  for (const k of KINDS) {
    const at = lines.findIndex((l) => plainText(l).startsWith(k.name) && l.includes('/1,000'));
    if (at < 0) throw new Error(`${k.name}の行が見つかりません`);
    const prev = lines[at + 1] ?? '';
    if (/^\(令和(\d{1,2})年度\)/.exec(plainText(prev))?.[1] !== String(year - 1 - 2018)) throw new Error(`${k.name}の、前の年度の行を読めませんでした`);
    now.push(rates(lines[at]!, k.name));
    before.push(rates(prev, `${k.name}の前の年度`));
  }
  const day = `${year}-${from[2]!.padStart(2, '0')}-${from[3]!.padStart(2, '0')}`;
  return {
    value: valueOf(now, day), previous: { year: year - 1, value: valueOf(before, `${year - 1}-${day.slice(5)}`) },
    rows: KINDS.map((k, i) => ({ label: k.key === 'agriculture' ? '農林水産・清酒製造の事業' : k.name, perMille: now[i]! })),
  };
}
