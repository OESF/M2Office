/**
 * @file 個人事業主の所得税の確定申告（仕様書 第61.11節・第61.13節）の型。
 *
 * - 答えは**暮らしの言葉**で持つ（配偶者の「所得」でなく「給与の年収」）。所得と控除の額は、決まった計算だけが作る
 * - 中身は事業主本人と、本人が許した人だけが見る区画に置く。帳簿・操作の記録・監査の記録には、中身を写さない
 * - **マイナンバーの欄は持たない**（Q-135）。申告書の番号の欄は空けて作る
 */

import type { BkFiler, BkReturnSheet } from './accounting-return.js';
import type { BkFiling } from './accounting-sole.js';

/** 確定申告で作れるファイル。 */
export const BK_INCOME_FORMATS = { pdf: '控え（PDF）', csv: 'CSV に書き出す' } as const;
/** 確定申告のファイルの形。 */
export type BkIncomeFormat = keyof typeof BK_INCOME_FORMATS;

/** まだ計算できないこと（第61.11節）。1 つでもあれば、申告書を作らず、早く伝える。 */
export const BK_INCOME_SPECIALS = {
  property: '家賃や駐車場の収入がある（不動産所得）',
  stocks: '株・投資信託・FX・配当で、申告するものがある',
  sale: '土地・建物・金などを売った',
  lump: '退職金か、保険の満期金などの一時金を受け取った',
  side: '事業・給与・年金のほかに、副業や個人年金などの収入がある',
  farm: '農業の収入がある',
  second: '帳簿を付けていない、別の事業がある',
  housing: '住宅ローン控除か、住宅の改修の控除を受ける',
  loss: '前の年までの赤字を、今年の所得から引く',
  damage: '災害・盗難で、家や家財に損害があった',
  party: '政党や認定 NPO 法人などへの寄附で、税額から引く方を選ぶ',
  abroad: '海外に住む家族を扶養しているか、外国に納めた税金がある',
} as const;
/** まだ計算できないことの名前。 */
export type BkIncomeSpecial = keyof typeof BK_INCOME_SPECIALS;

/** 寄附先の種類。住民税の欄（第二表）の書き分けにも使う。 */
export const BK_INCOME_GIFTS = {
  furusato: 'ふるさと納税（都道府県・市区町村）',
  relief: '住所地の共同募金会・日本赤十字社の支部',
  prefecture: '都道府県が条例で指定した団体',
  city: '市区町村が条例で指定した団体',
  both: '都道府県と市区町村の両方が条例で指定した団体',
  other: 'そのほか（国・学校法人など、寄附金控除の対象になるもの）',
} as const;
/** 寄附先の種類の名前。 */
export type BkIncomeGiftKind = keyof typeof BK_INCOME_GIFTS;

/** 障害者の区分。同居しているかは家族の欄から決める。 */
export const BK_INCOME_DISABILITY = { none: 'なし', general: '障害者', special: '特別障害者' } as const;
/** 障害者の区分の名前。 */
export type BkIncomeDisability = keyof typeof BK_INCOME_DISABILITY;

/** 確定申告の答えの決まり。 */
export const BK_INCOME_LIMITS = { slips: 10, family: 10, lines: 10, gifts: 50, workers: 10, allowed: 20 } as const;

/** 源泉徴収票 1 枚（給与か公的年金）。 */
export interface BkIncomeSlip {
  kind: 'salary' | 'pension';
  /** 支払者の名前 */
  payer: string;
  /** 支払者の所在地か法人番号 */
  address: string;
  /** 支払金額 */
  pay: number;
  /** 源泉徴収税額 */
  tax: number;
  /** 社会保険料等の金額（小規模企業共済等の内書きを除く） */
  social: number;
  /** 生命保険料の控除額・地震保険料の控除額（年末調整で引かれた額） */
  life: number;
  earthquake: number;
}

/** 配偶者か、扶養している家族。 */
export interface BkIncomeRelative {
  name: string;
  relation: string;
  birthDate: string | null;
  /** 給与の年収。聞いていなければ `null`（無ければ 0） */
  pay: number | null;
  /** 公的年金の年額 */
  pension: number;
  /** そのほかの所得（もうけ） */
  other: number;
  disability: BkIncomeDisability;
  cohabiting: boolean;
  /** 別に住んでいるときの住所 */
  address: string;
}

/** 払った保険料などの 1 行。額が `null` なら、まだ聞いていない。 */
export interface BkIncomeLine { label: string; amount: number | null }

/** 寄附 1 つ。 */
export interface BkIncomeGift { to: string; kind: BkIncomeGiftKind; amount: number }

/** 事業専従者（家族の従業員）の、申告書に書くこと。名前と続柄は会計の設定から取る。 */
export interface BkIncomeWorker { name: string; birthDate: string | null; months: number; amount: number | null }

/** 報酬から源泉所得税を引いた相手の、申告書に書くこと。 */
export interface BkIncomePayer { party: string; address: string; /** 支払調書の額。帳簿の額と同じなら `null` */ withheld: number | null }

/** 確定申告への、1 年分の答え。 */
export interface BkIncomeAnswers {
  birthDate: string | null;
  /** 職業 */
  job: string;
  /** 屋号 */
  shop: string;
  /** 世帯主の名前と、世帯主から見た続柄 */
  head: string;
  headRelation: string;
  disability: BkIncomeDisability;
  widow: 'none' | 'widow' | 'single-parent';
  student: boolean;
  spouse: BkIncomeRelative | null;
  relatives: BkIncomeRelative[];
  slips: BkIncomeSlip[];
  payers: BkIncomePayer[];
  workers: BkIncomeWorker[];
  social: BkIncomeLine[];
  small: BkIncomeLine[];
  life: { newGeneral: number; oldGeneral: number; care: number; newPension: number; oldPension: number };
  earthquake: { quake: number; oldLong: number };
  /** 医療費控除か、セルフメディケーション税制のどちらか */
  medical: { kind: 'none' | 'medical' | 'self'; paid: number; covered: number };
  gifts: BkIncomeGift[];
  /** 予定納税の額（第 1 期と第 2 期の合計） */
  prepaid: number;
  /** 給与から引く分を除いた住民税の納め方 */
  resident: 'self' | 'salary';
  /** この年に事業を始めた日・やめた日 */
  openedOn: string | null;
  closedOn: string | null;
  /** 住所と別の都道府県に、事務所や店がある */
  otherOffice: boolean;
  specials: BkIncomeSpecial[];
  /** 当てはまるものが無く、入れ忘れも無いことを確かめたか */
  checked: boolean;
}

/** 確定申告への答えの既定。 */
export const DEFAULT_INCOME_ANSWERS: BkIncomeAnswers = {
  birthDate: null, job: '', shop: '', head: '', headRelation: '', disability: 'none', widow: 'none', student: false, spouse: null, relatives: [], slips: [], payers: [], workers: [], social: [], small: [],
  life: { newGeneral: 0, oldGeneral: 0, care: 0, newPension: 0, oldPension: 0 }, earthquake: { quake: 0, oldLong: 0 }, medical: { kind: 'none', paid: 0, covered: 0 }, gifts: [], prepaid: 0, resident: 'self',
  openedOn: null, closedOn: null, otherOffice: false, specials: [], checked: false,
};

/** 出した日と、出したときの欄の値。 */
export interface BkIncomeFiled { on: string; boxes: Record<string, number> }

/** 帳簿から取った、申告書のもとになる額。 */
export interface BkIncomeBooks {
  filing: BkFiling;
  /** 事業の収入（㋐）と所得（①） */
  sales: number;
  income: number;
  /** 専従者給与（控除）の合計と、青色申告特別控除 */
  family: number;
  blueDeduction: number;
  /** 報酬から引かれた源泉所得税の、相手ごとの合計 */
  withheld: { party: string; received: number; withheld: number }[];
  /** 会計の設定にある、家族の従業員 */
  workers: { name: string; relation: string }[];
}

/** 確定申告の画面に出すもの。 */
export interface BkIncomeView {
  year: number;
  to: string;
  /** 選べる年（終わりの月） */
  years: string[];
  due: string;
  /** 振替納税の引き落としの日 */
  transferOn: string;
  answers: BkIncomeAnswers & { filed: { on: string } | null };
  books: BkIncomeBooks;
  /** 計算できないわけ。空でなければ、申告書を作らない */
  stop: string;
  todo: string[];
  notes: string[];
  /** 納める額（マイナスは戻る額）と、そのもと */
  total: { tax: number; withheld: number; prepaid: number; sum: number } | null;
  sheets: BkReturnSheet[];
  changed: boolean;
  filer: BkFiler;
  filerGaps: string[];
  offices: { code: string; name: string }[];
  /** この区画の事業主。`mine` は見ている人が本人か */
  owner: { id: string; name: string; mine: boolean };
  allowed: string[];
  /** 許す相手に選べる人（本人だけに返す） */
  users: { id: string; name: string }[];
}

/** 事業主がまだ決まっていないか、見られないとき。 */
export interface BkIncomeClosed {
  /** `unset` は事業主が決まっていない。`denied` は見ている人が許されていない */
  state: 'unset' | 'denied';
  /** 事業主を決められる人か（会社の管理者） */
  canSet: boolean;
  me: string;
  users: { id: string; name: string }[];
}
