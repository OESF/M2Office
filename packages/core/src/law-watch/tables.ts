/**
 * @file 法令の表の更新待ち（仕様書 第59.7節・第30.18.1節）。毎年変わる表は、見張りが見つけなくても時期の 45 日前から示す。
 *
 * 会社の画面に出す更新待ち（`Law.staleAt`）とは別に、運営者が「どの表の・いつの版が要るか」を先に知るための一覧。
 */

import { TAX_CATEGORY_LABELS, type LawTableState, type TaxRateEntry } from '@m2office/shared';
import type { LawBook, LawMeta } from '../hr/law/types.js';

/** 時期の何日前から「更新待ち」を出すか。 */
export const LAW_TABLE_SOON_DAYS = 45;

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** 表の版（効き始めの日と出典）。 */
interface Version extends LawMeta { from: string }

/**
 * 法令の表の様子を並べる。
 *
 * @param today 今日（YYYY-MM-DD）
 * @returns 遅れているものを先に、次に時期の近いもの
 */
export function lawTableStates(book: LawBook, taxRates: (TaxRateEntry & { sourceUrl?: string; checkedOn?: string | null })[], today: string): LawTableState[] {
  const full = (s: string) => (s.length === 7 ? `${s}-01` : s);
  const versions = <T extends LawMeta>(list: T[], from: (t: T) => string): Version[] => list.map((t) => ({ ...t, from: full(from(t)) }));
  // 毎年の、版が変わる月日。年末調整は年末に間に合うよう 11 月を期限にする
  const yearly: { label: string; monthDay: string; list: Version[] }[] = [
    { label: '源泉徴収税額表（月額表）', monthDay: '01-01', list: versions(book.withholding, (t) => `${t.year}-01`) },
    { label: '賞与の算出率の表', monthDay: '01-01', list: versions(book.bonus, (t) => `${t.year}-01`) },
    { label: '協会けんぽの健康保険料率', monthDay: '03-01', list: versions(book.health, (t) => t.effectiveFrom) },
    { label: '介護保険料率', monthDay: '03-01', list: versions(book.care, (t) => t.effectiveFrom) },
    { label: '子ども・子育て支援金率', monthDay: '04-01', list: versions(book.childSupport, (t) => t.effectiveFrom) },
    { label: '雇用保険料率', monthDay: '04-01', list: versions(book.employment, (t) => t.effectiveFrom) },
    { label: '地域別最低賃金', monthDay: '10-01', list: versions(book.minimumWage, (t) => Object.values(t.prefectures).flat().map((p) => p.from).sort().at(-1) ?? '') },
    { label: '年末調整の控除と税率', monthDay: '11-01', list: versions(book.yea, (t) => `${t.year}-11`) },
  ];
  const limit = addDays(today, LAW_TABLE_SOON_DAYS);
  const year = Number(today.slice(0, 4));
  const out: LawTableState[] = [];
  for (const y of yearly) {
    const newest = [...y.list].sort((a, b) => b.from.localeCompare(a.from))[0];
    if (!newest) continue;
    // 45 日先までに来る、いちばん新しい変わり目
    const due = [year + 1, year, year - 1].map((n) => `${n}-${y.monthDay}`).find((d) => d <= limit)!;
    const has = newest.from >= due;
    out.push({ label: y.label, version: newest.version, from: newest.from, source: newest.source, checkedOn: newest.checkedOn, state: has ? 'ok' : due <= today ? 'late' : 'soon', dueOn: has ? null : due });
  }
  for (const r of taxRates) {
    if (!r.planned || r.from > limit) continue;
    out.push({
      label: `消費税の税率（${TAX_CATEGORY_LABELS[r.category]} ${r.rate}%）`, version: '予定のまま', from: r.from, source: r.sourceUrl ?? '', checkedOn: r.checkedOn ?? '',
      state: r.from <= today ? 'late' : 'soon', dueOn: r.from,
    });
  }
  const order = { late: 0, soon: 1, ok: 2 } as const;
  return out.sort((a, b) => order[a.state] - order[b.state] || (a.dueOn ?? '9').localeCompare(b.dueOn ?? '9'));
}
