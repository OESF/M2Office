/**
 * @file ブリーフの天気に、海外の予報の出どころを添える（仕様書 第9.5.5.1.7節、ADR-0236）。
 *
 * 出どころと利用条件を書くことは、予報を使う条件（CC BY 4.0）になっている。推論が書き忘れることがあるので、プログラムが添える。
 */

import { briefParts, briefSectionOf } from '@m2office/shared';

/**
 * 海外の予報を使ったブリーフの、天気の項目の最後に出どころを添える。
 *
 * @param results 呼んだ道具の記録（`{ name, result }`）。`weather.forecast` が出どころを返したときだけ添える
 * @returns 天気の項目が無ければ（海外の天気を載せていない）そのまま
 */
export function withWeatherCredit(text: string, results: readonly unknown[]): string {
  const credit = results.map((x) => x as { name?: unknown; result?: { credit?: unknown } } | null)
    .find((x) => x?.name === 'weather.forecast' && typeof x.result?.credit === 'string')?.result?.credit as string | undefined;
  if (!credit) return text;
  const { lead, parts } = briefParts(text);
  const at = parts.findIndex((p) => briefSectionOf(p) === 'weather');
  if (at < 0 || !parts[at]!.body.includes('出張先')) return text;
  parts[at] = { ...parts[at]!, body: `${parts[at]!.body}\n\n${credit}` };
  return [lead, ...parts.map((p) => `## ${p.title}\n\n${p.body}`.trim())].filter(Boolean).join('\n\n');
}
