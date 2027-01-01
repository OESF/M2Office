/**
 * @file 欠損金の繰戻しによる還付請求書のデータ（`.xtx`）を作る（仕様書 第58.31.19節、ADR-0239）。申告書とは別の手続で、e-Tax のソフトに読み込み、会社の代表者が署名して送る。**署名は付けない。**
 *
 * 手続は「欠損金の繰戻しによる還付請求」（PHO0092）、様式は HOZ092。形は国税庁の仕様書（2026 年 9 月の版）のスキーマで確かめてある（2027-01-01）。
 */

import type { BkCarryback, BkCorpAnswers, BkFiler } from '@m2office/shared';
import type { CorpInput } from './corporate.js';
import { aboutFiler, cut, day, own, wrapReturn, writeForms } from './etax.js';

/** 手続。 */
export const CARRYBACK_PROCEDURE = { procedure: 'PHO0092', version: '26.0.0', name: '欠損金の繰戻しによる還付請求' } as const;

const FORM = `HOZ092/2.0(JJA00000(JJA00020=@ZEIMUSHO JJA00030(JJA00040=@NOZEISHA_ZIP JJA00050=@NOZEISHA_ADR JJA00060=@NOZEISHA_TEL) JJA00070(JJA00080=@NOZEISHA_NM_KN JJA00090=@NOZEISHA_NM)
  JJA00100=@NOZEISHA_BANGO JJA00110(JJA00120=@DAIHYO_NM_KN JJA00130=@DAIHYO_NM) JJA00140(JJA00160=@DAIHYO_ADR) JJA00170=@JIGYO_NAIYO JJA00180=@KANPU_KINYUKIKAN)
  JJB00000(JJB00010(JJB00020=from JJB00030=to) JJB00040(JJB00050=backFrom JJB00060=backTo) JJB00070(JJB00080=1 JJB00090=2) JJB00100(JJB00110=3 JJB00130=5)
  JJB00140(JJB00150=6 JJB00170=8 JJB00210=12 JJB00230=14) JJB00240=15 JJB00250=due JJB00260=filedOn) JJC00000=notice)`;

/** e-Tax に読み込む還付請求書のデータを作る。`due` は確定申告書の期限、`filedOn` は出す日。 */
export function buildCarrybackXtx(i: { filer: BkFiler; officeName: string; today: string; answers: BkCorpAnswers; input: CorpInput; back: BkCarryback; due: string; filedOn: string }): string {
  const { back: b, input } = i;
  const n = (v: number) => (v > 0 ? String(v) : undefined);
  const values: Record<string, string | undefined> = {
    from: day(input.from), to: day(input.to), backFrom: day(b.from), backTo: day(b.to), 1: n(b.loss), 2: n(b.used), 3: n(b.income), 5: n(b.income), 6: n(b.tax), 8: n(b.withheld), 12: n(b.paid), 14: n(b.paid), 15: n(b.refund),
    due: day(i.due), filedOn: day(i.filedOn), notice: own('kubun_CD', 2),
  };
  const it = aboutFiler(i.filer, i.officeName, true, CARRYBACK_PROCEDURE, [['JIGYO_NAIYO', cut(i.answers.business, 20) ?? ''], ['DAIHYO_ADR', cut(i.answers.representativeAddress, 60) ?? '']]);
  return wrapReturn('hojin', CARRYBACK_PROCEDURE, it, writeForms(FORM, { it, today: i.today, name: i.filer.name, value: (ref) => values[ref] }));
}
