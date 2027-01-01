/**
 * @file 法令の表の更新待ち（仕様書 第59.7節・第30.18.1節）。毎年変わる表は、見張りが見つけなくても時期の 45 日前から示す。
 *
 * 会社の画面に出す更新待ち（`Law.staleAt`）とは別に、運営者が「どの表の・いつの版が要るか」を先に知るための一覧。
 */

import { INCOME_TAX_TABLES } from '../accounting/law/income-tax-2026.js';
import { CHILD_LEVY } from '../accounting/law/company-setup.js';
import { PENSION, RESIDENT_TAX } from '../accounting/law/owner-taxes.js';
import { TAX_CATEGORY_LABELS, type LawTableState, type TaxRateEntry } from '@m2office/shared';
import type { LawBook, LawMeta } from '../hr/law/types.js';

/** 時期の何日前から「更新待ち」を出すか。 */
export const LAW_TABLE_SOON_DAYS = 45;

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** 表の版（効き始めの日と出典）。 */
interface Version extends LawMeta { from: string }

/** 毎年変わる表 1 つ。 */
export interface YearlyTable {
  id: string;
  label: string;
  /** 毎年の、版が変わる月日。 */
  monthDay: string;
  list: Version[];
}

/** 毎年変わる表のひとそろい。年末調整は、年末に間に合うよう 11 月を期限にする。 */
export function yearlyTables(book: LawBook): YearlyTable[] {
  const full = (s: string) => (s.length === 7 ? `${s}-01` : s);
  const versions = <T extends LawMeta>(list: T[], from: (t: T) => string): Version[] => list.map((t) => ({ ...t, from: full(from(t)) })).sort((x, y) => y.from.localeCompare(x.from));
  return [
    { id: 'withholding', label: '源泉徴収税額表（月額表）', monthDay: '01-01', list: versions(book.withholding, (t) => `${t.year}-01`) },
    { id: 'bonus', label: '賞与の算出率の表', monthDay: '01-01', list: versions(book.bonus, (t) => `${t.year}-01`) },
    { id: 'health', label: '協会けんぽの健康保険料率', monthDay: '03-01', list: versions(book.health, (t) => t.effectiveFrom) },
    { id: 'care', label: '介護保険料率', monthDay: '03-01', list: versions(book.care, (t) => t.effectiveFrom) },
    { id: 'child', label: '子ども・子育て支援金率', monthDay: '04-01', list: versions(book.childSupport, (t) => t.effectiveFrom) },
    { id: 'employment', label: '雇用保険料率', monthDay: '04-01', list: versions(book.employment, (t) => t.effectiveFrom) },
    { id: 'wage', label: '地域別最低賃金', monthDay: '10-01', list: versions(book.minimumWage, (t) => Object.values(t.prefectures).flat().map((p) => p.from).sort().at(-1) ?? '') },
    { id: 'yea', label: '年末調整の控除と税率', monthDay: '11-01', list: versions(book.yea, (t) => `${t.year}-11`) },
    // 前の年分の申告は、年が明けると始められる（e-Tax の受付は 1 月から）
    { id: 'income-tax', label: '所得税の確定申告の控除と税率', monthDay: '01-01', list: versions(INCOME_TAX_TABLES, (t) => `${t.year + 1}-01`) },
    // 個人事業主の見込みに使う表（第61.22.6節）。住民税は、次の年度の控除と率
    { id: 'resident-tax', label: '住民税・個人事業税・国民健康保険の上限', monthDay: '04-01', list: versions([RESIDENT_TAX], () => '2027-04') },
    { id: 'child-levy', label: '子ども・子育て拠出金の率（会社だけが納める分）', monthDay: '04-01', list: versions([CHILD_LEVY], (t) => t.effectiveFrom) },
    { id: 'pension', label: '国民年金の保険料', monthDay: '04-01', list: PENSION.monthly.map((x) => ({ version: `月 ${x.amount.toLocaleString('ja-JP')} 円`, source: PENSION.source, checkedOn: PENSION.checkedOn, review: PENSION.review, from: `${x.from}-01` })).reverse() },
  ];
}

/**
 * 法令の表の様子を並べる。
 *
 * @param today 今日（YYYY-MM-DD）
 * @returns 遅れているものを先に、次に時期の近いもの
 */
export function lawTableStates(book: LawBook, taxRates: (TaxRateEntry & { sourceUrl?: string; checkedOn?: string | null })[], today: string): LawTableState[] {
  const limit = addDays(today, LAW_TABLE_SOON_DAYS);
  const year = Number(today.slice(0, 4));
  const out: LawTableState[] = [];
  for (const y of yearlyTables(book)) {
    const newest = y.list[0];
    if (!newest) continue;
    // 45 日先までに来る、いちばん新しい変わり目
    const due = [year + 1, year, year - 1].map((n) => `${n}-${y.monthDay}`).find((d) => d <= limit)!;
    const has = newest.from >= due;
    out.push({ id: y.id, label: y.label, version: newest.version, from: newest.from, source: newest.source, checkedOn: newest.checkedOn, state: has ? 'ok' : due <= today ? 'late' : 'soon', dueOn: has ? null : due });
  }
  for (const r of taxRates) {
    if (!r.planned || r.from > limit) continue;
    out.push({
      id: `tax:${r.category}:${r.from}`, label: `消費税の税率（${TAX_CATEGORY_LABELS[r.category]} ${r.rate}%）`, version: '予定のまま', from: r.from, source: r.sourceUrl ?? '', checkedOn: r.checkedOn ?? '',
      state: r.from <= today ? 'late' : 'soon', dueOn: r.from,
    });
  }
  const order = { late: 0, soon: 1, ok: 2 } as const;
  return out.sort((a, b) => order[a.state] - order[b.state] || (a.dueOn ?? '9').localeCompare(b.dueOn ?? '9'));
}
