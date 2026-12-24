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
export const BK_INCOME_FORMATS = { xtx: 'e-Tax に読み込むファイル（.xtx）', pdf: '控え（PDF）', csv: 'CSV に書き出す' } as const;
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

/** 小規模企業共済等の掛金の種類。 */
export const BK_INCOME_SMALL = { mutual: '小規模企業共済', ideco: 'iDeCo・企業型の確定拠出年金', disabled: '心身障害者扶養共済' } as const;
/** 掛金の種類の名前。 */
export type BkIncomeSmallKind = keyof typeof BK_INCOME_SMALL;

/** 生命保険料の種類。新しい制度と古い制度は、証明書に「新」「旧」と書いてある。 */
export const BK_INCOME_LIFE = { newGeneral: '一般（新制度）', care: '介護医療', newPension: '個人年金（新制度）', oldGeneral: '一般（旧制度）', oldPension: '個人年金（旧制度）' } as const;
/** 生命保険料の種類の名前。 */
export type BkIncomeLifeKind = keyof typeof BK_INCOME_LIFE;

/** 地震保険料の種類。 */
export const BK_INCOME_QUAKE = { quake: '地震保険', oldLong: '旧長期損害保険' } as const;
/** 地震保険料の種類の名前。 */
export type BkIncomeQuakeKind = keyof typeof BK_INCOME_QUAKE;

/** 医療費の区分。 */
export const BK_INCOME_BILLS = { care: '診療・治療', drug: '医薬品', nursing: '介護保険サービス', other: '交通費など、そのほか' } as const;
/** 医療費の区分の名前。 */
export type BkIncomeBillKind = keyof typeof BK_INCOME_BILLS;

/** セルフメディケーション税制に要る、健康のための取組。 */
export const BK_INCOME_EFFORTS = { checkup: '健康診査（人間ドックなど）', vaccine: '予防接種', workplace: '勤務先の定期健康診断', specific: '特定健康診査（メタボ健診）', cancer: 'がん検診' } as const;
/** 取組の名前。 */
export type BkIncomeEffort = keyof typeof BK_INCOME_EFFORTS;

/** 寡婦になったわけ。申告書の区分の番号の順。 */
export const BK_INCOME_WIDOW = { death: '死別', divorce: '離婚', unknown: '生死不明', missing: '未帰還' } as const;
/** 寡婦になったわけの名前。 */
export type BkIncomeWidow = keyof typeof BK_INCOME_WIDOW;

/** 確定申告の答えの決まり。 */
export const BK_INCOME_LIMITS = { slips: 10, family: 10, lines: 10, policies: 40, bills: 300, gifts: 50, workers: 10, allowed: 20 } as const;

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

/** 払った掛金の 1 行。 */
export interface BkIncomeSmall { kind: BkIncomeSmallKind; amount: number | null }

/** 保険の契約 1 つ（証明書 1 枚）。会社の名前まで持つのは、e-Tax で中身を送れば証明書の添付を省けるため。 */
export interface BkIncomePolicy<K extends string> { kind: K; company: string; amount: number | null }

/** 寄附 1 つ。 */
export interface BkIncomeGift { to: string; kind: BkIncomeGiftKind; amount: number; on: string | null; /** 寄附先の所在地 */ address: string }

/** 医療費の明細の 1 行。同じ人と支払先は、1 行にまとめてよい。 */
export interface BkIncomeBill {
  /** 医療を受けた人（セルフメディケーション税制では空） */
  person: string;
  /** 病院・薬局などの名前 */
  payee: string;
  kind: BkIncomeBillKind;
  /** 医薬品の名前（セルフメディケーション税制だけ） */
  item: string;
  paid: number;
  /** 保険金や高額療養費などで戻った額 */
  covered: number;
}

/** 医療費控除の答え。 */
export interface BkIncomeMedical {
  kind: 'none' | 'medical' | 'self';
  /** 「医療費のお知らせ」の合計。書いてある額・この年に実際に払った額・戻った額 */
  notice: { listed: number; paid: number; covered: number };
  bills: BkIncomeBill[];
  /** セルフメディケーション税制の取組と、結果の書類を出したところ */
  effort: BkIncomeEffort | null;
  effortBy: string;
}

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
  disability: BkIncomeDisability;
  widow: 'none' | 'widow' | 'single-parent';
  /** 寡婦になったわけ */
  widowBy: BkIncomeWidow | null;
  student: boolean;
  spouse: BkIncomeRelative | null;
  relatives: BkIncomeRelative[];
  slips: BkIncomeSlip[];
  payers: BkIncomePayer[];
  workers: BkIncomeWorker[];
  social: BkIncomeLine[];
  small: BkIncomeSmall[];
  life: BkIncomePolicy<BkIncomeLifeKind>[];
  earthquake: BkIncomePolicy<BkIncomeQuakeKind>[];
  /** 医療費控除か、セルフメディケーション税制のどちらか */
  medical: BkIncomeMedical;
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
  birthDate: null, job: '', shop: '', disability: 'none', widow: 'none', widowBy: null, student: false, spouse: null, relatives: [], slips: [], payers: [], workers: [], social: [], small: [],
  life: [], earthquake: [], medical: { kind: 'none', notice: { listed: 0, paid: 0, covered: 0 }, bills: [], effort: null, effortBy: '' }, gifts: [], prepaid: 0, resident: 'self',
  openedOn: null, closedOn: null, otherOffice: false, specials: [], checked: false,
};

/** 出した日と、出したときの欄の値。 */
export interface BkIncomeFiled { on: string; boxes: Record<string, number> }

/** 書類の読み取りで、答えに入れたもの・確かめてほしいこと・入れなかったものとわけ（ADR-0205）。 */
export interface BkIncomeRead { done: string[]; check: string[]; skipped: string[] }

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

/** 種類ごとの、払った額の合計。 */
export function bkPolicyTotals<K extends string>(kinds: Record<K, string>, list: readonly { kind: K; amount: number | null }[]): Record<K, number> {
  return Object.fromEntries((Object.keys(kinds) as K[]).map((k) => [k, list.reduce((n, x) => n + (x.kind === k ? x.amount ?? 0 : 0), 0)])) as Record<K, number>;
}

/** 医療費（セルフメディケーション税制では医薬品）の、払った額と戻った額の合計。 */
export function bkMedicalTotals(m: BkIncomeMedical): { paid: number; covered: number } {
  const from = m.kind === 'medical' ? m.notice : { paid: 0, covered: 0 };
  return m.kind === 'none' ? { paid: 0, covered: 0 } : { paid: m.bills.reduce((n, b) => n + b.paid, from.paid), covered: m.bills.reduce((n, b) => n + b.covered, from.covered) };
}
