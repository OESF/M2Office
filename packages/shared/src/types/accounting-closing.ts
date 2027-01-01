/**
 * @file 決算（仕様書 第58.18節）の型と決まり。固定資産の台帳・減価償却の方法・決算の 9 つの項目・税額の見込み。
 *
 * **額は決まった計算だけが作る。** AI が受け持つのは、資産の種類（耐用年数の一覧のどれか）を選ぶことだけ。
 */

import type { BkLevies } from './accounting-corporate.js';
import type { BkChosen } from './accounting-outlook.js';
import { BK_LIMITS } from './accounting.js';

/** 資産の種類。既定の科目の ID と同じ（`land` は償却しない）。 */
export type BkAssetKind = 'building' | 'building-fixture' | 'structure' | 'machinery' | 'vehicle' | 'equipment' | 'software' | 'land';

/** 資産の種類の呼び方。 */
export const BK_ASSET_KIND_LABELS: Record<BkAssetKind, string> = {
  building: '建物', 'building-fixture': '建物附属設備（電気・給排水・空調など）', structure: '構築物（舗装・看板塔など）', machinery: '機械装置', vehicle: '車両運搬具', equipment: '工具器具備品', software: 'ソフトウェア', land: '土地',
};

/** 償却の方法。`expense` は 10 万円未満、`lump3` は一括償却資産、`special` は少額の特例、`manual` は年度ごとに手で入れる。 */
export type BkDepMethod = 'straight' | 'declining' | 'lump3' | 'special' | 'expense' | 'manual' | 'none';

/** 償却の方法の呼び方。 */
export const BK_DEP_LABELS: Record<BkDepMethod, string> = {
  straight: '定額法', declining: '定率法', lump3: '3 年で均等（一括償却資産）', special: '全額をその年度の費用に（少額の特例）', expense: '全額をその年度の費用に（10 万円未満）', manual: '手で入れる', none: '償却しない',
};

/** 設備の特例の法律。`invest` は中小企業投資促進税制、`strengthen` は中小企業経営強化税制（第58.31.19節）。 */
export type BkIncentiveLaw = 'invest' | 'strengthen';

/** 設備の特例の呼び方。 */
export const BK_INCENTIVE_LABELS: Record<`${BkIncentiveLaw}:${'special' | 'credit'}`, string> = {
  'invest:special': '中小企業投資促進税制（30% を早く費用に）', 'invest:credit': '中小企業投資促進税制（7% を法人税から引く）', 'strengthen:special': '経営強化税制（全額をその年度の費用に）', 'strengthen:credit': '経営強化税制（10% か 7% を法人税から引く）',
};

/** 特例ごとの、使える資産の種類。 */
export const BK_INCENTIVE_KINDS: Record<BkIncentiveLaw, readonly BkAssetKind[]> = { invest: ['machinery', 'equipment', 'software', 'vehicle'], strengthen: ['machinery', 'equipment', 'building-fixture', 'software'] };

/** 経営強化税制の設備の区分（建物のある経営規模拡大設備は扱わない）。 */
export const BK_INCENTIVE_PLANS = { productivity: '生産性向上設備（工業会などの証明書）', profit: '収益力強化設備（経済産業大臣の確認）', merger: '経営資源集約化設備（経済産業大臣の確認）' } as const;

/** 経営強化税制の設備の区分の名前。 */
export type BkIncentivePlan = keyof typeof BK_INCENTIVE_PLANS;

/** 固定資産に使う設備の特例。使い始めた年度に 1 度だけ効く。 */
export interface BkAssetIncentive {
  law: BkIncentiveLaw;
  /** 特別償却（早く費用にする）か、税額控除か */
  way: 'special' | 'credit';
  plan: BkIncentivePlan | null;
  /** 何に使う設備か（申告書の「設備の種類又は区分」と概要） */
  use: string;
  /** 経営力向上計画の認定の日と、経済産業大臣の確認の日と番号 */
  certifiedOn: string | null;
  confirmedOn: string | null;
  number: string;
  /** 業種や使い方の条件を確かめたか */
  checked: boolean;
}

/** 固定資産の 1 つ。 */
export interface BkAsset {
  id: string;
  name: string;
  kind: BkAssetKind;
  /** 資産の科目 */
  accountId: string;
  /** 買ったときの仕訳と、そのとき入った科目（帳簿から拾ったものだけ） */
  entryId: string | null;
  bookedAccountId: string | null;
  acquiredOn: string;
  /** 使い始めた日 */
  serviceOn: string;
  /** 取得価額（円。会社の記帳の仕方に合わせた額） */
  cost: number;
  method: BkDepMethod;
  /** 法定の耐用年数 */
  legalYears: number | null;
  /** 計算に使う耐用年数（中古は、簡便法で出した年数）。償却しないものと手で入れるものは `null` */
  lifeYears: number | null;
  /** 耐用年数の一覧の番号。手で入れた年数なら空 */
  lifeCode: string;
  /** 中古で買ったときの、それまでに経過した月数。新品は `null` */
  usedMonths: number | null;
  /** 前の帳簿から引き継いだとき: その年度の始まりの月と、そのときの帳簿の価額 */
  openingMonth: string | null;
  openingBook: number | null;
  /** 手で入れた年度ごとの償却費（鍵は年度の終わりの月） */
  manual: Record<string, number>;
  /** 除却か売却。`amount` は売った額（税込）、`accountId` はその入金がいま入っている科目 */
  disposal: { on: string; kind: 'scrap' | 'sale'; amount: number; accountId: string | null } | null;
  note: string;
  /** 事業に使う割合（%。個人事業だけ。第61.10節）。`null` は全部を事業に使う。残りは償却費にせず事業主貸にする */
  businessPct: number | null;
  /** 設備の特例（法人だけ）。無ければ使わない */
  incentive?: BkAssetIncentive | null;
  createdAt: string;
  updatedAt: string;
}

/** 年度の償却の計算。 */
export interface BkAssetYear {
  /** 始めの帳簿の価額（年度の中で買ったものは 0） */
  opening: number;
  /** 年度の中で増えた額（買った額） */
  added: number;
  /** 償却費（特別償却を含む） */
  amount: number;
  /** そのうち、特別償却の分 */
  special?: number;
  /** 除却と売却で減った帳簿の価額 */
  removed: number;
  closing: number;
  /** 償却した月の数 */
  months: number;
  /** どう計算したか */
  how: string;
}

/** 選べる処理の 1 つ（第58.18.1節）。 */
export interface BkAssetOption {
  method: BkDepMethod;
  label: string;
  /** その年度に費用になる額 */
  thisYear: number;
  note: string;
}

/** 帳簿から拾った、資産かもしれない買い物。 */
export interface BkAssetCandidate {
  entryId: string;
  no: number;
  accountId: string;
  date: string;
  party: string;
  memo: string;
  cost: number;
}

/** 決算の項目（第58.18節の 9 つ）。並びの順に出す。 */
export type BkClosingKind = 'assets' | 'inventory' | 'accruals' | 'prepaids' | 'bad-debts' | 'officer' | 'entertainment' | 'consumption' | 'corporate';

/** 項目の呼び方。 */
export const BK_CLOSING_LABELS: Record<BkClosingKind, string> = {
  assets: '固定資産と減価償却', inventory: '棚卸', accruals: 'まだ払っていない費用', prepaids: '先に払った費用', 'bad-debts': '回収できない売掛金', officer: '役員の報酬', entertainment: '交際費', consumption: '消費税', corporate: '法人税など',
};

/** 項目の並び。 */
export const BK_CLOSING_KINDS = Object.keys(BK_CLOSING_LABELS) as BkClosingKind[];

/** 個人事業の決算の項目（第61.10節）。役員の報酬・交際費の上限・法人税は、個人事業には無い。 */
export const BK_SOLE_CLOSING_KINDS: BkClosingKind[] = ['assets', 'inventory', 'accruals', 'prepaids', 'bad-debts', 'consumption'];

/** 貸倒れのわけ（No.5320）。 */
export type BkBadDebtWay = 'waived' | 'uncollectible' | 'stopped';

/** 貸倒れのわけの呼び方と、要る書類。 */
export const BK_BAD_DEBT_LABELS: Record<BkBadDebtWay, { label: string; papers: string }> = {
  waived: { label: '法律の決まりか、書面で免除した', papers: '裁判所などの決定の写しか、免除を伝えた書面（届いた日の分かるもの）の控え' },
  uncollectible: { label: '相手の様子から、全額を回収できない', papers: '相手の財産の様子を調べた記録（登記・訪ねた記録・倒産の知らせ）。担保があれば、処分した後でないと使えない' },
  stopped: { label: '取引を止めて 1 年以上たった（1 円を残す）', papers: '最後の取引と入金の日・請求した記録。続けて取引していた相手の売掛金だけ' },
};

/** 中間に納めた額と、それがいま入っている科目。 */
export interface BkInterim {
  amount: number;
  accountId: string;
  /** そのうち地方消費税の額（消費税だけ。申告書では分けて書く） */
  local?: number;
}

/** 年度の、会社の答え。額はすべて円の 0 以上の整数。 */
export interface BkClosingAnswers {
  /** 付け始めた月に設立した会社か（年度が 12 か月に満たない） */
  founded: boolean;
  /** 年度末の在庫の額 */
  inventory: number | null;
  /** 翌年度に払った、この年度の費用（仕訳の行ごと） */
  accruals: { entryId: string; accountId: string; amount: number }[];
  /** 期間のある費用（月は `YYYY-MM`） */
  prepaids: { entryId: string; accountId: string; from: string; to: string }[];
  badDebts: { ref: string; way: BkBadDebtWay }[];
  /** 役員の報酬のうち、損金にならない額。会社が決めるまで `null`（計算した候補を使う） */
  officerExcess: number | null;
  /** 交際費のうち、1 人 1 万円以下の飲食費 */
  smallDining: number;
  /** 罰金・延滞税など、損金にならないもの */
  fines: number;
  /** この年度に納めた事業税と特別法人事業税 */
  businessTaxPaid: number;
  /** 繰り越した欠損金 */
  carriedLoss: number;
  interimConsumption: BkInterim | null;
  interimCorporate: BkInterim | null;
  /** 簡易課税のみなし仕入率（%） */
  simpleRate: number | null;
  /** 簡易課税で、`simpleRate` と違う事業の科目（科目の ID → 事業の種類 1〜6） */
  simpleKinds: Record<string, number>;
  /** 資本金等の額・従業員の数 */
  capital: number | null;
  employees: number | null;
  /** 会社の所在地の率（標準と違うときだけ）。%、均等割は年額 */
  local: { business: [number, number, number] | null; inhabitants: number | null; perCapita: number | null };
  /** 資産ではないと外した仕訳 */
  notAssets: string[];
  /** 該当なし・確かめた、と答えた項目 */
  skipped: BkClosingKind[];
  confirmed: BkClosingKind[];
}

/** 答えの既定。 */
export const DEFAULT_CLOSING_ANSWERS: BkClosingAnswers = {
  founded: false, inventory: null, accruals: [], prepaids: [], badDebts: [], officerExcess: null, smallDining: 0, fines: 0, businessTaxPaid: 0, carriedLoss: 0, interimConsumption: null, interimCorporate: null, simpleRate: null, simpleKinds: {},
  capital: null, employees: null, local: { business: null, inhabitants: null, perCapita: null }, notAssets: [], skipped: [], confirmed: [],
};

/** 決算の項目の様子。 */
export interface BkClosingStep {
  kind: BkClosingKind;
  /** `stale` は、入れた後に元の数字が変わった */
  state: 'todo' | 'posted' | 'stale' | 'confirmed' | 'none';
  /** 入れる仕訳の案（借方と貸方の額は同じ）。仕訳の無い項目は空 */
  lines: { side: 'debit' | 'credit'; accountId: string; amount: number }[];
  /** 計算できないわけ。空でなければ入れられない */
  stop: string;
  notes: string[];
  /** 入れた仕訳 */
  entryIds: string[];
}

/** 税額の見込みの 1 行。 */
export interface BkTaxLine { label: string; base: number; rate: string; amount: number }

/** 法人の税額の見込み（第58.18.4節）。 */
export interface BkTaxEstimate {
  /** 税引前の利益 */
  pretax: number;
  /** 足す額と引く額 */
  adjustments: { label: string; amount: number }[];
  /** 所得（千円未満切り捨て） */
  income: number;
  lines: BkTaxLine[];
  total: number;
  /** 税の種類ごとの年の額（中間を引く前）。地方税の率を直した会社は、都道府県と市区町村を分けられないので、合計を `city` に入れる */
  levies: BkLevies;
  /** 計算できないわけ */
  stop: string;
  notes: string[];
}

/** 決算の画面に出すもの。 */
export interface BkClosingView {
  from: string;
  to: string;
  /** 選べる年度（終わりの月） */
  years: string[];
  locked: boolean;
  /** 帳簿を年度の途中から付け始めたか */
  partial: boolean;
  /** 仕訳を入れられないわけ（まだ締めていない、など） */
  why: string;
  steps: BkClosingStep[];
  answers: BkClosingAnswers;
  assets: (BkAsset & { year: BkAssetYear })[];
  /** 台帳の帳簿の価額と、帳簿の残りが違う科目 */
  assetGaps: { accountId: string; register: number; books: number }[];
  candidates: BkAssetCandidate[];
  /** 少額の特例の、この年度の残りの枠 */
  specialLeft: number;
  inventory: { before: number; stock: { value: number; missing: number } | null };
  accrualRows: { entryId: string; accountId: string; date: string; party: string; memo: string; amount: number; likely: boolean }[];
  prepaidRows: { entryId: string; accountId: string; date: string; party: string; memo: string; amount: number }[];
  receivables: { ref: string; party: string; date: string; amount: number; months: number }[];
  officer: { months: { month: string; amount: number }[]; excess: number };
  entertainment: { total: number; limit: number; over: number };
  consumption: { received: number; paid: number; due: number };
  tax: BkTaxEstimate;
  /** 「年度の見込み」で選んだ特例（第58.21.5節） */
  chosen: BkChosen[];
  /** 耐用年数の一覧 */
  lives: { code: string; kind: BkAssetKind; label: string; years: number }[];
}

/** AI が選んだ資産の種類（第58.18.1節）。分からなければ `code` が空。 */
export interface BkAssetGuess { name: string; kind: BkAssetKind; code: string; note: string }

/** 決算の決まり。 */
export const BK_CLOSING_LIMITS = {
  /** 帳簿から拾う買い物の額（円） */
  asset: BK_LIMITS.large,
  assetsMax: 2000,
  rowsMax: 100,
  /** 売掛金が古いとみなす月の数 */
  oldMonths: 6,
} as const;
