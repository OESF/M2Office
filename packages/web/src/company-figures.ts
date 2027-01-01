/**
 * @file 「法人にしたら」の図の目盛りと、初めに見せる 1 文（仕様書 第61.22.8節）。画面の部品から切り離して、計算だけを確かめられるようにする。
 */

import type { BkCompanyView } from '@m2office/shared';

const man = (n: number): string => `${Math.round(Math.abs(n) / 10_000).toLocaleString('ja-JP')} 万円`;

/** 縦の目盛り。5 本ほどの、切りのよい幅にする。 */
export function companyScale(line: BkCompanyView['line']): { min: number; max: number; ticks: number[] } {
  const values = line.flatMap((p) => [p.sole, ...(p.company === null ? [] : [p.company])]);
  const [low, high] = [Math.min(0, ...values), Math.max(1, ...values)];
  const raw = (high - low) / 4;
  const ten = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((n) => n * ten).find((n) => n >= raw)!;
  const [min, max] = [Math.floor(low / step) * step, Math.ceil(high / step) * step];
  return { min, max, ticks: Array.from({ length: Math.round((max - min) / step) + 1 }, (_, n) => max - n * step) };
}

/** 初めに見せる 1 文。数字と分かれ目だけを言い、勧めない。 */
export function companyLead(c: BkCompanyView): string {
  const mid = c.scenes[1]!;
  const now = Math.abs(mid.three) < 50_000 ? '3 年の手元のお金は、ほとんど変わりません'
    : `3 年の手元のお金は、${mid.three > 0 ? '法人のほうが' : '個人のままのほうが'} ${man(mid.three)}ほど多くなります`;
  const line = c.crossing === null ? `利益が ${man(c.line.at(-1)!.profit)}までの範囲では、法人のほうが多くなる分かれ目はありません` : `分かれ目は、1 年の利益 ${man(c.crossing)}ほどです`;
  return `1 年の利益が ${man(mid.profit)}なら、${now}。${line}。`;
}
