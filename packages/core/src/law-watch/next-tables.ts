/**
 * @file 毎年変わる表の、次の版が公開されたかを見に行く（仕様書 第59.12.4節）。
 *
 * お知らせのページの見回りは、初めての回に 60 日より前の発表を見たことにする。令和 9 年分の税額表（2026-08-31 に公開）は
 * このために知らせられなかった。ここでは表ごとに「次の版の置き場」を決めておき、年の書かれた題名があるかを決まったプログラムで見る。
 */

import { plainText, type LawArea } from '@m2office/shared';
import type { LawBook } from '../hr/law/types.js';
import { yearlyTables } from './tables.js';

/** 効き始めの何日前から見に行くか。税額表は 8 月末に公開された年がある。 */
export const LAW_NEXT_FROM_DAYS = 160;

/** 次の版の置き場 1 つ。`year` は効き始めの年（西暦）。 */
interface NextPlace {
  url: (year: number) => string;
  /** 詰めた文（全角の数字をそろえ、空白を除いたもの）に、この言葉がすべてあれば公開済みとする。 */
  found: (year: number) => RegExp[];
  areas: LawArea[];
}

const era = (y: number) => y - 2018;
const NTA = (y: number) => `https://www.nta.go.jp/publication/pamph/gensen/zeigakuhyo${y}/01.htm`;
const KENPO = (y: number) => `https://www.kyoukaikenpo.or.jp/about/business/insurance_rate/rate_prefectures/r${String(era(y)).padStart(2, '0')}/`;

/** 表ごとの置き場（2026-12-23 に、いまの版のページで言葉が当たることを確かめた）。 */
export const LAW_NEXT_PLACES: Record<string, NextPlace> = {
  withholding: { url: NTA, found: (y) => [new RegExp(`令和${era(y)}年分源泉徴収税額表`)], areas: ['payroll'] },
  bonus: { url: NTA, found: (y) => [new RegExp(`令和${era(y)}年分源泉徴収税額表`), /賞与に対する源泉徴収税額の算出率の表/], areas: ['payroll'] },
  health: { url: KENPO, found: (y) => [new RegExp(`令和${era(y)}年度の協会けんぽの(?:健康)?保険料率`)], areas: ['payroll', 'social'] },
  care: { url: KENPO, found: (y) => [new RegExp(`令和${era(y)}年度の協会けんぽの(?:健康)?保険料率`), /介護保険料率/], areas: ['payroll', 'social'] },
  child: { url: KENPO, found: (y) => [new RegExp(`令和${era(y)}年度の協会けんぽの(?:健康)?保険料率`), new RegExp(`令和${era(y)}年4月分.{0,60}子ども・子育て支援金`)], areas: ['payroll', 'social'] },
  employment: { url: () => 'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/0000108634.html', found: (y) => [new RegExp(`令和${era(y)}年度の雇用保険料率`)], areas: ['payroll', 'labor'] },
  wage: { url: () => 'https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/roudoukijun/minimumichiran/index.html', found: (y) => [new RegExp(`令和${era(y)}年度地域別最低賃金(?:額|の全国一覧|全国一覧)`)], areas: ['payroll', 'labor'] },
  yea: { url: (y) => `https://www.nta.go.jp/publication/pamph/gensen/nencho${y}/01.htm`, found: (y) => [new RegExp(`令和${era(y)}年分年末調整のしかた`)], areas: ['yearend'] },
  'income-tax': { url: (y) => `https://www.nta.go.jp/taxes/shiraberu/shinkoku/tebiki/${y - 1}/pdf/001.pdf`, found: (y) => [new RegExp(`令和${era(y - 1)}年分`), /確定申告の手引き/], areas: ['accounting'] },
};

/** これから要る版 1 つ。 */
export interface NextDue {
  id: string;
  label: string;
  /** 次の版が効き始める日。 */
  dueOn: string;
  url: string;
  areas: LawArea[];
  /** 文に次の版の題名があるか。 @returns 当たった言葉。無ければ `null` */
  match: (text: string) => string | null;
}

/**
 * 見に行く時期に入った、次の版を並べる。もう本体に入っている版は出さない。
 *
 * @param today 今日（YYYY-MM-DD）
 */
export function nextDues(book: LawBook, today: string): NextDue[] {
  const limit = new Date(Date.parse(`${today}T00:00:00Z`) + LAW_NEXT_FROM_DAYS * 86_400_000).toISOString().slice(0, 10);
  return yearlyTables(book).flatMap((t): NextDue[] => {
    const place = LAW_NEXT_PLACES[t.id];
    const have = t.list[0]?.from;
    if (!place || !have) return [];
    let year = Number(have.slice(0, 4));
    if (`${year}-${t.monthDay}` <= have) year += 1;
    const dueOn = `${year}-${t.monthDay}`;
    if (dueOn > limit) return [];
    const matchAll = (text: string) => {
      const page = plainText(text);
      const hits = place.found(year).map((re) => re.exec(page)?.[0]);
      return hits.every(Boolean) ? hits[0]!.slice(0, 80) : null;
    };
    return [{ id: t.id, label: t.label, dueOn, url: place.url(year), areas: place.areas, match: matchAll }];
  });
}
