/**
 * @file 個人事業会計の「不動産」の型（仕様書 第61.22.5節、ADR-0240）。貸している物件の一覧と、仕訳に付ける「不動産の分」の印。
 *
 * 帳簿は事業と同じ 1 つのまま。印は仕訳の行とは別に持つので、締めた月の額・科目・日付に触れずに付けられる。
 */

import type { BkAccount } from './accounting.js';
import type { BkSolePage } from './accounting-sole.js';

/** 物件の種類。呼び方は決算書の「貸家、貸地等の別」にそのまま書く（10 字まで）。 */
export const BK_RENTAL_KINDS = {
  house: '貸家', apartment: 'アパート', mansion: '貸マンション', shop: '貸店舗', room: '貸間', land: '貸地', parking: '駐車場',
} as const;
export type BkRentalKind = keyof typeof BK_RENTAL_KINDS;

/** 用途。消費税がかかるかを決める。呼び方は決算書の「用途」にそのまま書く（10 字まで）。 */
export const BK_RENTAL_USES = { home: '住宅用', other: '住宅用以外', mixed: '店舗併用住宅' } as const;
export type BkRentalUse = keyof typeof BK_RENTAL_USES;

/** 上限。 */
export const BK_RENTAL_LIMITS = {
  rentals: 200, leases: 300, rents: 30, count: 1_000, rules: 2_000,
  nameChars: 60, addressChars: 100, tenantChars: 60, roomChars: 30, assets: 50,
} as const;

/** 借りている人との契約 1 つ。 */
export interface BkLease {
  id: string;
  tenant: string;
  /** 部屋や区画の番号（1 棟を丸ごと貸すときは空） */
  room: string;
  use: BkRentalUse;
  /** 貸している広さ（平方メートル） */
  area: number | null;
  /** 契約（更新したらその時から）の始まりと終わりの月（`YYYY-MM`）。分からなければ `null` */
  from: string | null;
  to: string | null;
  /** 月の家賃（共益費を含む、受け取る額）。変えたら、変えた月を足す。古い順 */
  rents: { from: string; amount: number }[];
  /** 始めに受け取る、返さないお金（礼金・権利金） */
  keyMoney: number;
  /** 預かっていて、返すお金（敷金・保証金） */
  deposit: number;
}

/** 貸している物件。 */
export interface BkRental {
  id: string;
  name: string;
  kind: BkRentalKind;
  address: string;
  /** 貸せる数（空いている分も入れる）。貸家は棟、ほかは部屋か区画 */
  count: number;
  leases: BkLease[];
  /** 固定資産の台帳の資産（貸している建物など） */
  assetIds: string[];
  /** 買ったときのローン。`total` は借りた額、`building` は建物の代金。土地を買った分の利息を分けるのに使う */
  loan: { total: number; building: number } | null;
  active: boolean;
  sort: number;
}

/** 不動産の、どの物件とも決めない分（印の相手）。 */
export const BK_RENTAL_ALL = 'all';

/** 印の決め方。 */
export type BkRentalBy = 'user' | 'party' | 'tenant' | 'ai';
/** 決め方の呼び方。 */
export const BK_RENTAL_BY: Record<BkRentalBy, string> = { user: '人が決めた', party: '相手の覚え', tenant: '借りている人の名前', ai: '秘書が決めた' };

/** 仕訳 1 つの、不動産の印。 */
export interface BkRentalMark {
  entryId: string;
  by: BkRentalBy;
  /** 空は事業の分、物件の ID、{@link BK_RENTAL_ALL} は不動産の共通。`null` は、どちらの分か分からなかったもの */
  target: string | null;
  /** 借りている人の契約（家賃の入金など）。決まらなければ空 */
  leaseId: string;
  /** 不動産の分の割合（%）。残りは事業の分 */
  pct: number;
  why: string;
  updatedBy: string;
  updatedAt: string;
}

/** 次から同じ相手に使う覚え。 */
export interface BkRentalRule { key: string; name: string; target: string; leaseId: string; pct: number }

/** 不動産の科目。物件を初めて入れたときに足す。この 3 つの売上は、印が無くても不動産の収入になる。 */
export const BK_RENTAL_ACCOUNTS: Omit<BkAccount, 'active' | 'sort'>[] = [
  { id: 'rental-income', name: '家賃収入', section: 'sales', role: null, tax: 'exempt', variable: false },
  { id: 'rental-key-money', name: '礼金・更新料', section: 'sales', role: null, tax: 'exempt', variable: false },
  { id: 'rental-other', name: 'その他の賃貸収入', section: 'sales', role: null, tax: 'exempt', variable: false },
  { id: 'deposit-held', name: '預り敷金', section: 'fixed-liability', role: null, tax: 'none', variable: false },
];

/** 不動産用の決算書（青色申告決算書か収支内訳書）。 */
export interface BkPropertyStatement {
  title: string;
  formIds: string[];
  /** 事業の収入が無く、不動産だけの人か */
  only: boolean;
  /** 事業としての規模で貸しているか（おおむね 5 棟か 10 室）と、そのわけ */
  scale: { business: boolean; houses: number; rooms: number; why: string };
  /** 収入の計（④）・青色申告特別控除か専従者控除を引く前の所得・引いた額・所得金額 */
  revenue: number;
  before: number;
  deduction: number;
  family: number;
  income: number;
  /** 赤字のときに、ほかの所得から引けない分（土地を買ったローンの利息） */
  landInterest: number;
  /** 申告書の所得の欄（③）に書く額。赤字は、引けない分を除いた後 */
  declared: number;
  /** 申告の前に入れてもらうこと（ローンの内訳など） */
  lacks: string[];
  pages: BkSolePage[];
  notes: string[];
}

/** 物件ごとの 1 年の収支。 */
export interface BkRentalResult { id: string; name: string; revenue: number; costs: number; profit: number }

/** 借りている人ごとの、その年の家賃の確かめ。 */
export interface BkRentCheck { rentalId: string; rental: string; tenant: string; expected: number; received: number }

