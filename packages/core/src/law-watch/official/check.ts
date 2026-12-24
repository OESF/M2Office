/**
 * @file 読み取った給与の表の確かめと、前の版との比べ（仕様書 第59.12.5節、ADR-0180・ADR-0198・ADR-0200）。
 *
 * 計算の確かめは、給与の計算と同じ部品（{@link Law}）で行う。表を引く作りの違いで、確かめだけが通ることを無くすため。
 */

import type { LawTableCheck, LawTableDiff } from '@m2office/shared';
import { Law } from '../../hr/law/lookup.js';
import type { LawBook, LawMeta } from '../../hr/law/types.js';
import type { Comparison } from './grid.js';
import type { BonusValue, MonthlyValue, OfficialExample } from './withholding.js';

/** 確かめの間だけ使う、仮の出どころ。 */
const META: LawMeta = { version: '案', source: '', checkedOn: '', review: { status: 'unverified' } };
/** 画面に並べる違いの上限。 */
export const LAW_DIFF_SHOWN = 12;

const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
const pct = (n: number) => `${n}%`;

/** 問題の並びを、確かめの 1 行にする。 */
export function problemCheck(label: string, problems: string[], ok: string): LawTableCheck {
  return problems.length ? { state: 'ng', label, detail: `${problems.slice(0, 5).join('。')}${problems.length > 5 ? `。ほか ${problems.length - 5} 件` : ''}` } : { state: 'ok', label, detail: ok };
}

/** 2 つの公式のファイルの突き合わせ。 */
export function compareCheck(c: Comparison, names: string): LawTableCheck {
  return problemCheck('2 つの公式のファイルの突き合わせ', c.differences.map((d) => `違うところ ${d}`), `${names}で ${c.count.toLocaleString('ja-JP')} 個の数がすべて同じ`);
}

/** 効き始めが、要る日と同じか。 */
export function dateCheck(from: string, dueOn: string): LawTableCheck {
  return problemCheck('効き始め', from === dueOn ? [] : [`公式のファイルは ${from} から、要るのは ${dueOn} から`], `${from} から`);
}

/** 月額表を、公式の設例で確かめる（甲欄と乙欄の両方が要る）。 */
export function monthlyExampleCheck(book: LawBook, v: MonthlyValue, examples: OfficialExample[]): LawTableCheck {
  const law = new Law({ ...book, withholding: [{ ...META, ...v }] });
  const bad = examples.flatMap((e) => {
    const got = law.withholding(e.amount, e.column, e.dependents, `${v.year}-06-01`)?.value.tax;
    return got === e.answer ? [] : [`${e.label}: 公式は ${yen(e.answer)}、計算は ${got === undefined ? '求められない' : yen(got)}`];
  });
  if (examples.length < 2) bad.push('公式の設例を読めませんでした');
  return problemCheck('公式の計算例', bad, examples.map((e) => `${e.label} ${yen(e.amount)} → ${yen(e.answer)}`).join('・'));
}

/** 賞与の表を、公式の設例で確かめる。 */
export function bonusExampleCheck(book: LawBook, v: BonusValue, examples: OfficialExample[]): LawTableCheck {
  const law = new Law({ ...book, bonus: [{ ...META, ...v }] });
  const bad = examples.flatMap((e) => {
    const rate = law.bonusRate(e.previous ?? 0, e.column, e.dependents, `${v.year}-06-01`)?.value.rate;
    const got = rate === undefined ? undefined : Math.floor(Math.round(e.amount * rate * 1000) / 100_000);
    return rate === e.rate && got === e.answer ? [] : [`${e.label}: 公式は ${pct(e.rate ?? 0)}・${yen(e.answer)}、計算は ${rate === undefined ? '求められない' : `${pct(rate)}・${yen(got!)}`}`];
  });
  if (examples.length < 1) bad.push('公式の設例を読めませんでした');
  return problemCheck('公式の計算例', bad, examples.map((e) => `${e.label} ${yen(e.amount)} × ${pct(e.rate ?? 0)} → ${yen(e.answer)}`).join('・'));
}

/** 比べた結果。 */
export interface TableDiff { changed: { count: number; of: number }; diff: LawTableDiff[] }

/** 違いを、大きいものから並べる。 */
function rank(rows: { label: string; before: number; after: number; show: (n: number) => string; big: boolean }[], of: number): TableDiff {
  const list = rows.sort((a, b) => Number(b.big) - Number(a.big) || Math.abs(b.after - b.before) - Math.abs(a.after - a.before));
  return { changed: { count: rows.length, of }, diff: list.slice(0, LAW_DIFF_SHOWN).map((r) => ({ label: r.label, before: r.show(r.before), after: r.show(r.after), big: r.big })) };
}

/** 月額表を前の年と比べる。新しい表の行の始まりの額で、税額を引き比べる（行の切れ目が変わっても比べられるように）。 */
export function monthlyDiff(book: LawBook, v: MonthlyValue): TableDiff {
  const before = new Law(book);
  const after = new Law({ ...book, withholding: [{ ...META, ...v }] });
  const rows: Parameters<typeof rank>[0] = [];
  let of = 0;
  for (const amount of [v.below.max - 1, ...v.rows.map((r) => r.min), ...v.above.map((r) => r.min)]) {
    for (const [column, dep] of [...Array.from({ length: 8 }, (_, d) => ['ko', d] as const), ['otsu', 0] as const]) {
      const a = before.withholding(amount, column, dep, `${v.year - 1}-06-01`)?.value.tax;
      const b = after.withholding(amount, column, dep, `${v.year}-06-01`)?.value.tax;
      if (a === undefined || b === undefined) continue;
      of += 1;
      // 3,000 円を超えて、給与の 1% より大きく動いたものを「大きく変わった」とする
      if (a !== b) rows.push({ label: `${yen(amount)}・${column === 'ko' ? `甲欄 ${dep} 人` : '乙欄'}`, before: a, after: b, show: yen, big: Math.abs(a - b) > Math.max(3_000, amount * 0.01) });
    }
  }
  return rank(rows, of);
}

/** 賞与の表を前の年と比べる（前月の給与と扶養の人数ごとの率）。 */
export function bonusDiff(book: LawBook, v: BonusValue): TableDiff {
  const before = new Law(book);
  const after = new Law({ ...book, bonus: [{ ...META, ...v }] });
  const rows: Parameters<typeof rank>[0] = [];
  let of = 0;
  for (const [column, dep] of [...Array.from({ length: 8 }, (_, d) => ['ko', d] as const), ['otsu', 0] as const]) {
    for (const r of v.rows) {
      const at = (column === 'ko' ? r.ko[dep] : r.otsu)?.[0];
      if (at === undefined) continue;
      const a = before.bonusRate(at, column, dep, `${v.year - 1}-06-01`)?.value.rate;
      if (a === undefined) continue;
      const b = after.bonusRate(at, column, dep, `${v.year}-06-01`)!.value.rate;
      of += 1;
      if (a !== b) rows.push({ label: `前月の給与 ${yen(at)}・${column === 'ko' ? `甲欄 ${dep} 人` : '乙欄'}`, before: a, after: b, show: pct, big: Math.abs(a - b) > 4.2 });
    }
  }
  return rank(rows, of);
}

/** 率の並びを前の版と比べる。`limit` を超えて動いたものを「大きく変わった」とする。 */
export function rateDiff(before: Record<string, number> | null, after: Record<string, number>, limit: number, show: (n: number) => string = pct): TableDiff {
  const names = Object.keys(after);
  if (!before) return { changed: { count: names.length, of: names.length }, diff: names.slice(0, LAW_DIFF_SHOWN).map((n) => ({ label: n, before: '—', after: show(after[n]!), big: false })) };
  return rank(names.filter((n) => before[n] !== after[n]).map((n) => ({ label: n, before: before[n] ?? 0, after: after[n]!, show, big: Math.abs((before[n] ?? 0) - after[n]!) > limit })), names.length);
}

/** 大きく変わったものがあれば、入れる前に見てもらう。 */
export function bigCheck(d: TableDiff): LawTableCheck[] {
  const big = d.diff.filter((x) => x.big).length;
  return big ? [{ state: 'warn', label: '前の版との違い', detail: `大きく変わったところがあります（下の表の先頭の ${big} 件）` }] : [];
}
