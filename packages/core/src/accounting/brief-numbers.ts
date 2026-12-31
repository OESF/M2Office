/**
 * @file ブリーフに載せる、締めた月の会社の数字（仕様書 第9.5.5.1.6節、ADR-0236）。
 *
 * - **数字は決まったプログラムが書き、推論に渡さない。** 写し間違いと、ほかの項目の文への混ざりを起こさないため。
 * - 額を入れるのは、本人のブリーフの本文と本人宛ての通知だけ。実行の記録（管理者も読める）と、秘書が声で伝える材料には
 *   {@link numbersNotice} の「出ています」だけを入れる。
 */

import { bkNameOf, bkShiftMonth, tidyBrief, type BkForm, type BkMonthResult } from '@m2office/shared';
import { diffText, yen } from './advice.js';

/** ブリーフの見出し。`@m2office/shared` の項目「会社の数字」に当たる。 */
const TITLE = '会社の数字';
const OPEN = '[経営の相談を開く](/accounting/advice)';

/** まだブリーフが 1 度も無い人に、さかのぼって伝える日数。 */
export const BRIEF_NUMBERS_FIRST_DAYS = 7;

/** ブリーフに載せる、締めた月の数字。 */
export interface BriefNumbers {
  /** 締めた月（`YYYY-MM`）。数字を読めなかったときは `null` */
  month: string | null;
  /** 見出しを除いた中身（Markdown） */
  body: string;
}

/** 数字を読めなかったとき。空として扱わず、取れなかったと伝える。 */
export const BRIEF_NUMBERS_FAILED: BriefNumbers = { month: null, body: `取得できませんでした。${OPEN}` };

const LINES: readonly [string, (r: BkMonthResult) => number][] = [
  ['売上', (r) => r.sales], ['粗利', (r) => r.gross], ['営業の利益', (r) => r.operating], ['月末の現金と預金', (r) => r.cash],
];

/**
 * 締めた月の数字を、ブリーフの文にする。
 *
 * @param results 月ごとの損益（締めた月と、比べる月を含む）
 * @param change 「今月の読み」の、いちばん大事な変化の題名。無ければ空
 * @returns その月の数字が無ければ `null`
 */
export function briefNumbersOf(results: readonly BkMonthResult[], month: string, form: BkForm, change: string): BriefNumbers | null {
  const of = (m: string) => results.find((r) => r.month === m);
  const now = of(month);
  if (!now) return null;
  const [prev, last] = [of(bkShiftMonth(month, -1)), of(bkShiftMonth(month, -12))];
  const lines = LINES.map(([name, f]) => {
    const than = [prev ? `前の月より ${diffText(f(now), f(prev))}` : '', last ? `前の年の同じ月より ${diffText(f(now), f(last))}` : '']
      .map((t) => t.replace(/より 同じ$/, 'と同じ')).filter(Boolean);
    return `- **${name}** ${yen(f(now))}${than.length ? `\n  - ${than.join('、')}` : ''}`;
  });
  return {
    month,
    body: [
      `${Number(month.slice(0, 4))} 年 ${Number(month.slice(5))} 月を締めた、${bkNameOf(form)}の数字です。減価償却と税金が入っていない、**決算の前の数字**です。`,
      [...lines, ...(change ? [`- **大事な変化** ${change}`] : [])].join('\n'), OPEN,
    ].join('\n\n'),
  };
}

/** 額を書かない案内。実行の記録と、秘書が声や会話で伝える材料に使う。 */
export function numbersNotice(n: BriefNumbers): BriefNumbers {
  return n.month ? { month: n.month, body: `${Number(n.month.slice(5))} 月の会社の数字が出ています。${OPEN}` } : n;
}

/**
 * ブリーフの本文の、決まった場所に差し込む。
 *
 * @param text ブリーフの本文。同じ見出しの項目があれば（額を書かない案内・推論が書いたもの）置き換える
 */
export function putNumbers(text: string, kind: 'morning' | 'weekly', n: BriefNumbers | null): string {
  const rest = tidyBrief(text, kind, ['numbers']);
  return n ? tidyBrief(`${rest}\n\n## ${TITLE}\n\n${n.body}`, kind) : rest;
}
