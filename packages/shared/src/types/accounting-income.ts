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
  stocks: '株・投資信託・FX・配当で、申告するものがある',
  sale: '土地・建物・金などを売った',
  lump: '退職金か、保険の満期金などの一時金を受け取った',
  side: '事業・給与・年金のほかに、副業や個人年金などの収入がある',
  farm: '農業の収入がある',
  second: '帳簿を付けていない、別の事業がある',
  housing: '住宅ローン控除が今年で 1 年目か、連帯債務・増改築・家の改修・2 つの控除の重なりがある',
  damage: '災害・盗難で、家や家財に損害があった（前の年から繰り越した分も）',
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

/** 税額から引く方も選べる寄附先。どちらが得かは計算で決める（第61.22.2節）。 */
export const BK_INCOME_CREDITS = { party: '政党・政治資金団体', npo: '認定 NPO 法人', public: '公益社団法人・公益財団法人・学校法人・社会福祉法人など（税額控除の証明がある）' } as const;
/** 税額から引く方も選べる寄附先の名前。 */
export type BkIncomeCredit = keyof typeof BK_INCOME_CREDITS;
/** 寄附の引き方。`auto` は、税金が少なくなる方を計算で選ぶ。 */
export const BK_INCOME_GIFT_WAYS = { auto: '得な方に任せる', deduct: '所得から引く', credit: '税額から引く' } as const;
/** 寄附の引き方の名前。 */
export type BkIncomeGiftWay = keyof typeof BK_INCOME_GIFT_WAYS;

/** 住宅ローン控除の、家の種類。 */
export const BK_HOUSING_TYPES = { certified: '認定住宅（長期優良・低炭素）', zeh: 'ZEH 水準省エネ住宅', energy: '省エネ基準適合住宅', other: 'そのほかの住宅' } as const;
/** 家の種類の名前。 */
export type BkHousingType = keyof typeof BK_HOUSING_TYPES;
/** 家の手に入れ方。 */
export const BK_HOUSING_DEALS = { build: '建てた（注文住宅）', new: '新築を買った', resale: '業者が直した中古を買った（買取再販）', used: '中古を買った' } as const;
/** 家の手に入れ方の名前。 */
export type BkHousingDeal = keyof typeof BK_HOUSING_DEALS;
/** 家の代金にかかった消費税。 */
export const BK_HOUSING_TAXES = { ten: '10%', eight: '8%', none: '無い・5%' } as const;
/** 家の代金にかかった消費税の名前。 */
export type BkHousingTax = keyof typeof BK_HOUSING_TAXES;
/** ローンで買ったもの。 */
export const BK_HOUSING_SCOPES = { both: '家と土地', house: '家だけ', land: '土地だけ' } as const;
/** ローンで買ったものの名前。 */
export type BkHousingScope = keyof typeof BK_HOUSING_SCOPES;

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
export const BK_INCOME_LIMITS = { slips: 10, family: 10, lines: 10, policies: 40, bills: 300, gifts: 50, workers: 10, allowed: 20, loans: 5, owners: 2, losses: 3 } as const;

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
  /** 年末調整で引かれた住宅ローン控除の額（引ききれない額が書いてあれば、「控除可能額」）と、住み始めた日 */
  housing: number;
  housingOn: string | null;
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
export interface BkIncomeGift {
  to: string;
  kind: BkIncomeGiftKind;
  amount: number;
  on: string | null;
  /** 寄附先の所在地 */
  address: string;
  /** 税額から引く方も選べる寄附先か。認定 NPO 法人が条例の指定も受けていることがあるので、`kind` と分けて持つ */
  credit: BkIncomeCredit | null;
}

/** 家か土地の、買った額と広さ。共有なら、額は家全体の額で持つ。 */
export interface BkHousingPart {
  /** 代金（消費税込み。補助金を引く前） */
  price: number;
  /** 国や市区町村から受けた補助金 */
  subsidy: number;
  /** 親などから贈られ、贈与税の特例を受けた住宅資金（本人の分） */
  gift: number;
  /** 広さと、そのうち住まいに使う広さ（平方メートル） */
  area: number;
  living: number;
  /** 本人の持分（共有でなければ 1/1） */
  share: [number, number];
}

/** 住宅ローン 1 つ。年末の残高だけは、毎年聞く。 */
export interface BkHousingLoan {
  scope: BkHousingScope;
  lender: string;
  address: string;
  /** はじめに借りた額と日 */
  original: number;
  borrowedOn: string | null;
  /** 返す期間（YYYY-MM） */
  from: string;
  to: string;
  /** この年の年末の残高。まだ聞いていなければ `null` */
  balance: number | null;
  /** 残高の証明書の日付 */
  certifiedOn: string | null;
  /** 借り換えたときの、前のローンの最後の残高。借り換えていなければ `null` */
  refinanced: number | null;
  /** 銀行が残高を税務署に直接知らせる形（調書方式）か。証明書は要らない */
  direct: boolean;
}

/** 住宅ローン控除の答え（2 年目から）。残高のほかは、1 度だけ聞いて次の年に引き継ぐ。 */
export interface BkIncomeHousing {
  movedIn: string | null;
  type: BkHousingType | null;
  deal: BkHousingDeal | null;
  tax: BkHousingTax | null;
  /** 契約の日（2021・2022 年に住み始めたときだけ要る） */
  contractedOn: string | null;
  /** 住み始めた年に、夫婦のどちらかが 40 歳未満か、19 歳未満の子がいた（2024 年から） */
  young: boolean;
  /** 感染症の影響で、2021 年に住み始めるのが遅れた特例を受けている */
  delayed: boolean;
  house: BkHousingPart;
  /** 土地も一緒に買ったとき */
  land: BkHousingPart | null;
  /** 一緒に持っている人 */
  owners: { name: string; kana: string }[];
  loans: BkHousingLoan[];
}

/** 前の年から繰り越した赤字。 */
export interface BkIncomeLoss { year: number; amount: number }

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
  /** 寄附の引き方。言われなければ、税金が少なくなる方 */
  giftWays: Record<BkIncomeCredit, BkIncomeGiftWay>;
  /** 住宅ローン控除（2 年目から）。受けていないか、年末調整で済んでいれば `null` */
  housing: BkIncomeHousing | null;
  /** 前の 3 年から繰り越した、青色申告の赤字。前の年の申告を M2Office に残していれば、それが優先する */
  losses: BkIncomeLoss[];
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
  /** 読み込んだ前の年の申告書の、欄の値（第61.22.4節）。前の年の申告を M2Office に残していれば、そちらが優先する */
  prior: BkPriorBoxes | null;
  /** 当てはまるものが無く、入れ忘れも無いことを確かめたか */
  checked: boolean;
}

/** 確定申告への答えの既定。 */
export const DEFAULT_INCOME_ANSWERS: BkIncomeAnswers = {
  birthDate: null, job: '', shop: '', disability: 'none', widow: 'none', widowBy: null, student: false, spouse: null, relatives: [], slips: [], payers: [], workers: [], social: [], small: [],
  life: [], earthquake: [], medical: { kind: 'none', notice: { listed: 0, paid: 0, covered: 0 }, bills: [], effort: null, effortBy: '' }, gifts: [], giftWays: { party: 'auto', npo: 'auto', public: 'auto' }, housing: null, losses: [], prepaid: 0, resident: 'self',
  openedOn: null, closedOn: null, otherOffice: false, specials: [], prior: null, checked: false,
};

/** 出した日と、出したときの欄の値。 */
export interface BkIncomeFiled { on: string; boxes: Record<string, number> }

/** 書類の読み取りで、答えに入れたもの・確かめてほしいこと・入れなかったものとわけ（ADR-0205）。 */
export interface BkIncomeRead { done: string[]; check: string[]; skipped: string[] }

/** 読み込んだ前の年の申告書から残す、欄の値（課税所得・税額・申告納税額・青色申告特別控除）。予定納税と、赤字を前の年に戻すときの目安に使う。 */
export interface BkPriorBoxes { year: number; boxes: Record<string, number> }

/** 前の年の申告書から入れたものを、まとめて元に戻すための控え（第61.22.4節）。画面が持ち、そのまま送り返す。 */
export interface BkPriorUndo {
  /** 答えを入れた申告の年。帳簿だけに入れたときは `null` */
  year: number | null;
  /** 変えた答えの、読み込む前の値 */
  answers: Partial<BkIncomeAnswers>;
  /** 空だったところに入れた、申告書に書く情報の項目 */
  filer: (keyof BkFiler)[];
  /** 台帳に足した資産・入れた始めの残高の仕訳・残した月ごとの売上の年 */
  assets: string[];
  opening: string | null;
  history: number | null;
}

/** 前の年の申告書を読み込んだ結果。何も入れなければ `undo` は `null`。 */
export interface BkPriorRead extends BkIncomeRead { undo: BkPriorUndo | null }

/** 帳簿から取った、申告書のもとになる額。 */
export interface BkIncomeBooks {
  filing: BkFiling;
  /** 事業の収入（㋐）と所得（①） */
  sales: number;
  income: number;
  /** 専従者給与（控除）の合計と、青色申告特別控除 */
  family: number;
  blueDeduction: number;
  /**
   * 貸している物件の分（第61.22.5節）。無ければ書かない。`income` は申告書に書く所得（赤字は、ほかの所得から引けない分を除いた後）、`deduction` は不動産から引いた青色申告特別控除、
   * `special` は土地を買ったローンの利息で赤字を減らしたときの、減らす前の所得（減らしていなければ 0）、`only` は事業が無く不動産だけか
   */
  property?: { sales: number; income: number; deduction: number; special: number; only: boolean };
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
  /** 前の年から繰り越した赤字。`filed` は、前の年に M2Office で作った申告から引き継いだもので、画面では直せない */
  losses: { list: BkIncomeLoss[]; filed: boolean };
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

/** 共有でない 1 つの家か土地の、まだ何も入れていない形。 */
export const BK_HOUSING_PART: BkHousingPart = { price: 0, subsidy: 0, gift: 0, area: 0, living: 0, share: [1, 1] };
/** まだ何も入れていないローン。 */
export const BK_HOUSING_LOAN: BkHousingLoan = { scope: 'both', lender: '', address: '', original: 0, borrowedOn: null, from: '', to: '', balance: null, certifiedOn: null, refinanced: null, direct: false };
/** まだ何も入れていない住宅ローン控除の答え。 */
export const BK_HOUSING_BLANK: BkIncomeHousing = { movedIn: null, type: null, deal: null, tax: null, contractedOn: null, young: false, delayed: false, house: BK_HOUSING_PART, land: null, owners: [], loans: [BK_HOUSING_LOAN] };

/** 契約の日を聞くか（2021・2022 年に住み始めた家は、契約の日で控除の大きさが変わる）。 */
export const bkHousingAsksContract = (h: Pick<BkIncomeHousing, 'movedIn'>): boolean => /^202[12]-/.test(h.movedIn ?? '');
/** 代金の消費税を聞くか（2023 年からは、消費税で変わらない）。 */
export const bkHousingAsksTax = (h: Pick<BkIncomeHousing, 'movedIn'>): boolean => !!h.movedIn && h.movedIn < '2023-01-01';
/** 若い夫婦か子育ての世帯かを聞くか（2024・2025 年に、新築か買取再販の、省エネ基準より上の家に住み始めたとき）。 */
export const bkHousingAsksYoung = (h: Pick<BkIncomeHousing, 'movedIn' | 'deal' | 'type'>): boolean => /^202[45]-/.test(h.movedIn ?? '') && h.deal !== 'used' && h.type !== 'other';

/** 種類ごとの、払った額の合計。 */
export function bkPolicyTotals<K extends string>(kinds: Record<K, string>, list: readonly { kind: K; amount: number | null }[]): Record<K, number> {
  return Object.fromEntries((Object.keys(kinds) as K[]).map((k) => [k, list.reduce((n, x) => n + (x.kind === k ? x.amount ?? 0 : 0), 0)])) as Record<K, number>;
}

/** 医療費（セルフメディケーション税制では医薬品）の、払った額と戻った額の合計。 */
export function bkMedicalTotals(m: BkIncomeMedical): { paid: number; covered: number } {
  const from = m.kind === 'medical' ? m.notice : { paid: 0, covered: 0 };
  return m.kind === 'none' ? { paid: 0, covered: 0 } : { paid: m.bills.reduce((n, b) => n + b.paid, from.paid), covered: m.bills.reduce((n, b) => n + b.covered, from.covered) };
}
