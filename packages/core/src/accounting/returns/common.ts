/**
 * @file 申告の処理の、消費税と法人税で同じところ（仕様書 第58.19節）。借りる処理・会社の情報・日付の決まり。
 */

import { bkShiftMonth, type BkAccount, type BkFiler, type BkRefundAccount } from '@m2office/shared';
import type { AccountingClosing, ClosingBooks } from '../closing-service.js';
import { TAX_OFFICES } from '../law/tax-offices.js';
import type { AccountingStore } from '../store.js';
import { badLetters, splitPhone } from './etax.js';

/** 呼んだ人。 */
export type Who = { tenantId: string; userId: string };
/** できなかったわけ。 */
export type Fail = { error: string };

/** `AccountingService` から借りる処理。 */
export interface ReturnDeps {
  store: AccountingStore;
  closing: AccountingClosing;
  open: (who: Who) => Promise<ClosingBooks | Fail>;
  /** 会社の情報から作った、申告書に書く会社の情報の初めの値 */
  company: (tenantId: string) => Promise<BkFiler>;
  /** 屋号のはじめの値（会社の情報の名前）。個人事業の申告書で使う */
  shop: (tenantId: string) => Promise<string>;
  /** 現金と預金の科目 */
  cashAccounts: (c: ClosingBooks) => ReadonlySet<string>;
  /** 請求書の宛先と、受け取った書類から分かった、相手の所在地と登録番号（第58.19.3.1節） */
  parties: (tenantId: string) => Promise<Map<string, { address?: string; number?: string }>>;
  /** 仕訳の月ごとの、給与を払った人数（会社の合計だけ。給与をつないでいなければ空） */
  headcounts: (tenantId: string) => Promise<Map<string, number>>;
  record: (who: Who, action: string, detail: Record<string, unknown>) => Promise<void>;
  now: () => Date;
}

const JST = 9 * 3_600_000;
/** 外から来た値を、読める形にする小さな関数。 */
export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
/** 1 行の文字。 */
export const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const digits = (v: unknown, max: number): string => str(v, 60).normalize('NFKC').replace(/\D/g, '').slice(0, max);
/** 実際にある日付か。 */
export const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
/** 会社の情報を、読める形だけ受け取って重ねる。 */
export function mergeFiler(cur: BkFiler, p: Record<string, unknown>): BkFiler {
  const next = { ...cur };
  for (const [k, max] of [['name', 30], ['nameKana', 60], ['address', 100], ['phone', 20], ['representative', 30], ['representativeKana', 60], ['postalCode', 8]] as const) if (Object.hasOwn(p, k)) next[k] = str(p[k], max);
  if (Object.hasOwn(p, 'taxOffice')) next.taxOffice = TAX_OFFICES.find((x) => x.code === p['taxOffice'])?.code ?? '';
  if (Object.hasOwn(p, 'etaxId')) next.etaxId = digits(p['etaxId'], 16);
  if (Object.hasOwn(p, 'corporateNumber')) next.corporateNumber = digits(p['corporateNumber'], 13);
  if (Object.hasOwn(p, 'refund')) {
    const r = obj(p['refund']);
    const one = <T extends number>(v: unknown, max: T): number => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= max ? n : 1; };
    next.refund = p['refund'] === null ? null : {
      kind: r['kind'] === 'post' ? 'post' : 'bank', bank: str(r['bank'], 30), bankKind: one(r['bankKind'], 5) as BkRefundAccount['bankKind'], branch: str(r['branch'], 30), branchKind: one(r['branchKind'], 5) as BkRefundAccount['branchKind'],
      deposit: one(r['deposit'], 2) as BkRefundAccount['deposit'], number: digits(r['number'], r['kind'] === 'post' ? 8 : 7), symbol: digits(r['symbol'], 5),
    };
  }
  return next;
}

/** 申告書に書くのに、足りない会社の情報。 */
export function filerGaps(f: BkFiler, refund: boolean): string[] {
  const out: string[] = [];
  if (!f.taxOffice) out.push('税務署');
  if (f.etaxId.length !== 16) out.push('利用者識別番号（16 桁）');
  if (f.corporateNumber.length !== 13) out.push('法人番号（13 桁）');
  if (!f.name) out.push('会社の名前');
  if (f.postalCode.replace(/\D/g, '').length !== 7) out.push('郵便番号');
  if (!f.address) out.push('会社の所在地');
  if (!splitPhone(f.phone)) out.push('電話番号');
  if (!f.representative) out.push('代表者の名前');
  const r = f.refund;
  if (refund && !(r && r.number && (r.kind === 'post' ? r.symbol.length === 5 : r.bank && r.branch))) out.push('還付を受ける口座');
  const odd = badLetters([f.name, f.nameKana, f.address, f.representative, f.representativeKana, r?.bank ?? '', r?.branch ?? ''].join(''));
  if (odd.length > 0) out.push(`申告のデータに書けない字（${odd.join('')}）の置き換え`);
  return out;
}

/** 個人事業の申告書に書くのに、足りない情報。法人番号・代表者・利用者識別番号は聞かない。呼び方も個人のものにする。 */
export const soleFilerGaps = (f: BkFiler, refund: boolean): string[] => filerGaps(f, refund).filter((g) => !/法人番号|代表者|利用者識別番号/.test(g)).map((g) => g.replace('会社の名前', '名前').replace('会社の所在地', '納税地'));

/** 今日（日本の日付）。 */
export const returnToday = (d: Pick<ReturnDeps, 'now'>): string => new Date(d.now().getTime() + JST).toISOString().slice(0, 10);

/** 申告書に書く会社の情報。残してあるものを、会社の設定に重ねる。 */
export const savedFiler = async (d: Pick<ReturnDeps, 'company' | 'store'>, tenantId: string): Promise<BkFiler> => ({ ...(await d.company(tenantId)), ...((await d.store.getFiler(tenantId)) ?? {}) });

/** もう終わった、いちばん新しい年度の終わりの月。 */
export function lastEndedYear(d: Pick<ReturnDeps, 'now'>, fiscalStartMonth: number): string {
  const now = returnToday(d).slice(0, 7);
  let to = bkShiftMonth(`${now.slice(0, 4)}-${String(fiscalStartMonth).padStart(2, '0')}`, -1);
  while (to >= now) to = bkShiftMonth(to, -12);
  return to;
}

/** 値引き・返品・割戻しの科目の名前。 */
export const RETURNED = /値引|返品|割戻|割り戻し|返還|戻し|戻り|リベート/;

/**
 * 売上の消費税の付いた借方の行が、売上の対価の返還か。値引きや返品の科目と、売上でない科目（入金から差し引かれた支払手数料。第58.31.9節）。
 * 売上の科目の借方は、取り消しや直しなので、売上のマイナスとする。
 */
export const isSalesReturn = (a: Pick<BkAccount, 'name' | 'section'> | undefined): boolean => !!a && (RETURNED.test(a.name) || !['sales', 'other-income', 'special-income'].includes(a.section));
