/**
 * @file 個人事業会計（仕様書 第61章）の、決算書と確かめの型。
 *
 * 決算書の欄は、国税庁の様式（令和 5 年分以降用。青色申告決算書（一般用）は様式 ID NTA0K0A21001〜4、
 * 収支内訳書（一般用）は NTA0K0A11001〜2）の番号と名前に合わせる。**額は決まった計算だけが作り、推論に計算させない。**
 */

import type { BkPropertyStatement } from './accounting-rental.js';

/** 青色申告か白色申告か（第61.20節 Q-614）。帳簿はどちらも複式で付け、出す書類だけが違う。 */
export type BkFiling = 'blue' | 'white';

/** 青色申告特別控除の額（万円。No.2072）。令和 9 年分から要件と額が変わる（制度の見張りで確かめる） */
export type BkBlueDeduction = 65 | 55 | 10;

/** 届け出た、青色事業専従者の給与（第61.9節）。月の給与と、1 回の賞与の上限。 */
export interface BkFamilyDeclared {
  name: string;
  /** 続柄（妻・子など） */
  relation: string;
  /** 月の給与（円） */
  monthly: number;
  /** 賞与 1 回の額（円）。無ければ 0 */
  bonus: number;
}

/** 個人事業会計の、年をまたいで使う設定。 */
export interface BkSoleSettings {
  filing: BkFiling;
  /** 届け出た専従者給与。空なら、届けた額による上限をかけない（確かめの一覧に出す） */
  family: BkFamilyDeclared[];
  /** 帳簿を付け始める前の年の、月ごとの売上と仕入（前の年の決算書から。第61.22.4節） */
  history?: BkSoleHistory | null;
}

/** 1 年分の、月ごとの売上と仕入。どちらも 1 月から順に 12 個。 */
export interface BkSoleHistory {
  year: number;
  sales: number[];
  purchase: number[];
  /** 家事消費と雑収入の、1 年の合計 */
  misc: number;
}

/** 個人事業の設定の既定。 */
export const DEFAULT_SOLE_SETTINGS: BkSoleSettings = { filing: 'blue', family: [] };

/** 個人事業の設定の決まり。 */
export const BK_SOLE_LIMITS = { familyMax: 10, nameChars: 40, relationChars: 20, notesChars: 1000 } as const;

/** 年ごとの、決算書への答え（申告の答えの表に `sole` として残す）。 */
export interface BkSoleAnswers {
  /** e-Tax で送るか（65 万円の控除の条件）。送らなければ 55 万円。令和 9 年分からは 10 万円 */
  etax: boolean;
  /** 優良な電子帳簿の届出をしたか（e-Tax で送らなくても 65 万円になる）。令和 9 年分からは、優良な電子帳簿かデジタルシームレス保存の届出で、e-Tax と合わせて 75 万円になる */
  goodBooks: boolean;
  /** 本年中における特殊事情 */
  notes: string;
  /** 不動産（第61.22.5節）: 事業としての規模で貸しているか。`auto` は物件の数から決める */
  rentalScale: 'auto' | 'business' | 'small';
  /** 不動産だけの人か。`auto` は、帳簿に事業の売上があるかで決める */
  rentalOnly: 'auto' | 'only' | 'both';
}

/** 決算書への答えの既定。 */
export const DEFAULT_SOLE_ANSWERS: BkSoleAnswers = { etax: true, goodBooks: false, notes: '', rentalScale: 'auto', rentalOnly: 'auto' };

/** 決算書の 1 つの欄。 */
export interface BkSoleField {
  /** 欄の番号（①・㊸・㋑ など） */
  no: string;
  label: string;
  amount: number;
  /** どの科目から出したか */
  from: string[];
}

/** 決算書の表の 1 行（減価償却・地代家賃・給料賃金など）。 */
export type BkSoleRow = Record<string, string | number | null>;

/** 決算書の表。 */
export interface BkSoleTable {
  id: string;
  title: string;
  columns: { key: string; label: string; money?: boolean }[];
  rows: BkSoleRow[];
  /** 計の行（無ければ `null`） */
  total: BkSoleRow | null;
}

/** 決算書の 1 ページ。 */
export interface BkSolePage {
  no: number;
  title: string;
  fields: BkSoleField[];
  tables: BkSoleTable[];
}

/** 個人事業の決算書（青色申告決算書か収支内訳書）。 */
export interface BkSoleStatementView {
  year: number;
  from: string;
  to: string;
  filing: BkFiling;
  /** 書類の名前と様式 ID */
  title: string;
  formIds: string[];
  /** 年の帳簿を締めて、決算の仕訳を入れ終えたか。終わっていなければ、まだ下書き */
  ready: boolean;
  /** 終わっていない決算の項目と、締めていない月 */
  left: string[];
  answers: BkSoleAnswers;
  /** 青色申告特別控除の額（円）と、その理由 */
  deduction: { amount: number; /** 枠（65・55・10 万円） */ max: number; why: string };
  /** 所得金額（青色は ㊺、白色は ㉑） */
  income: number;
  pages: BkSolePage[];
  notes: string[];
  /** 事業の決算書があるか。不動産だけの人は `false` で、`pages` は空 */
  business: boolean;
  /** 不動産用の決算書（第61.22.5節）。貸している物件が無ければ `null` */
  property: BkPropertyStatement | null;
}

/** 按分が要りそうな支払い（第61.7節）。AI が事業主に根拠を 1 度だけ聞く。 */
export interface BkShareHint {
  accountId: string;
  accountName: string;
  /** 相手（空なら科目のすべて） */
  party: string;
  /** その年の支払いの合計（円） */
  amount: number;
  /** 何の按分か（家賃・電気・車・電話など） */
  topic: 'home' | 'utility' | 'car' | 'phone' | 'insurance' | 'tax';
  /** 事業主に聞くこと（暮らしの言葉） */
  question: string;
}

/** 個人事業の確かめの一覧（第61.7〜61.9節）。 */
export interface BkSoleChecks {
  year: number;
  /** 按分が要りそうで、まだ決めていない支払い */
  hints: BkShareHint[];
  /** 前の年に決めた按分で、変わりそうな出来事があったもの */
  recheck: { shareId: string; label: string; reason: string }[];
  /** 報酬から引かれた源泉所得税の、相手ごとの年の合計（支払調書と見比べる） */
  withholding: { party: string; received: number; withheld: number; count: number }[];
  /** 給与を払っていて、報酬から源泉徴収が要りそうな支払い（払う側。第61.8節） */
  payer: { entryId: string; date: string; party: string; amount: number }[];
  /** 専従者給与が、届け出た額を超えた月（超えた分は事業主貸にした） */
  family: { month: string; paid: number; declared: number; over: number }[];
  /** 専従者給与を払っているのに、届け出た額が設定に無い */
  familyUndeclared: boolean;
}

/** 白色申告の事業専従者控除（No.2075）。配偶者は 86 万円、ほかの家族は 1 人 50 万円まで。 */
export const BK_WHITE_FAMILY_DEDUCTION = { spouse: 860_000, other: 500_000 } as const;
