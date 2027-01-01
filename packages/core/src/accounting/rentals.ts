/**
 * @file 個人事業会計の「不動産」の計算のもと（仕様書 第61.22.5節、ADR-0240）。物件の読み取り・家賃・規模・土地の利息・仕訳の印の決め方。副作用を持たない。
 *
 * - 帳簿は事業と同じ 1 つ。家賃の科目の行は、印が無くてもいつも不動産の分になる
 * - 印は「どの物件の分か」と「何 % が不動産か」を決める。額の計算はここと `sole-property.ts` だけが行い、推論に計算させない
 */

import { randomUUID } from 'node:crypto';
import {
  BK_RENTAL_ACCOUNTS, BK_RENTAL_ALL, BK_RENTAL_KINDS, BK_RENTAL_LIMITS, BK_RENTAL_USES, bkIsBalance, bkShiftMonth,
  type BkAccount, type BkEntry, type BkLease, type BkLine, type BkRental, type BkRentalMark, type BkRentalRule, type BkRentCheck, type BkRentalUse, type BkTaxDefault,
} from '@m2office/shared';
import { obj, str } from './returns/common.js';
import { partyKey, sameParty } from './statement.js';

const isMonth = (v: unknown): v is string => typeof v === 'string' && /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(v);
const whole = (v: unknown, max = 10_000_000_000): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max ? v : null);
const idOf = (v: unknown): string => (typeof v === 'string' && /^[\w-]{1,60}$/.test(v) ? v : randomUUID());
const kin = (a: Pick<BkAccount, 'id' | 'kin'>): string => a.kin ?? a.id;

/** 家賃の科目（売上）の、標準の ID。 */
export const RENTAL_SALES: ReadonlySet<string> = new Set(BK_RENTAL_ACCOUNTS.filter((a) => a.section === 'sales').map((a) => a.id));
/** 家賃の科目か。 */
export const isRentalSales = (a: Pick<BkAccount, 'id' | 'kin'>): boolean => RENTAL_SALES.has(kin(a));
/** 預かった敷金の科目か。 */
export const isDepositHeld = (a: Pick<BkAccount, 'id' | 'kin'>): boolean => kin(a) === 'deposit-held';

// ---- 物件を読む ------------------------------------------------------------------------------------

/** 契約 1 つを、読める形だけ受け取る。 */
function readLease(v: unknown, use: BkRentalUse): BkLease | string {
  const p = obj(v);
  const tenant = str(p['tenant'], BK_RENTAL_LIMITS.tenantChars);
  const from = isMonth(p['from']) ? p['from'] : null;
  const to = isMonth(p['to']) ? p['to'] : null;
  if (from && to && from > to) return `${tenant || '借りている人'}の契約の、始まりと終わりの月を確かめてください`;
  const rents = (Array.isArray(p['rents']) ? p['rents'] : []).map(obj).flatMap((r) => { const amount = whole(r['amount']); return amount === null ? [] : [{ from: isMonth(r['from']) ? r['from'] : '', amount }]; }).slice(0, BK_RENTAL_LIMITS.rents);
  // 初めの家賃は、契約の始まりから。始まりが分からなければ、いちばん古い月から続くものとして扱う
  const sorted = rents.map((r, n) => ({ ...r, from: r.from || (n === 0 ? from ?? '1900-01' : '') })).filter((r) => r.from).sort((a, b) => a.from.localeCompare(b.from));
  const area = typeof p['area'] === 'number' && p['area'] > 0 && p['area'] < 10_000_000 ? Math.round(p['area'] * 100) / 100 : null;
  return {
    id: idOf(p['id']), tenant, room: str(p['room'], BK_RENTAL_LIMITS.roomChars), use: Object.hasOwn(BK_RENTAL_USES, String(p['use'])) ? p['use'] as BkRentalUse : use,
    area, from, to, rents: sorted, keyMoney: whole(p['keyMoney']) ?? 0, deposit: whole(p['deposit']) ?? 0,
  };
}

/**
 * 画面・秘書・契約書の読み取りから来た物件を、読める形だけ受け取って重ねる。
 *
 * @param assets 固定資産の台帳にある資産の ID
 * @returns 物件か、直してもらうことの言葉
 */
export function readRental(input: unknown, cur: BkRental | undefined, assets: ReadonlySet<string>, sort: number): BkRental | string {
  const p = obj(input);
  const has = (k: string) => Object.hasOwn(p, k);
  const kind = Object.hasOwn(BK_RENTAL_KINDS, String(p['kind'])) ? p['kind'] as BkRental['kind'] : cur?.kind;
  if (!kind) return '物件の種類（貸家・アパート・駐車場など）を選んでください';
  const address = has('address') ? str(p['address'], BK_RENTAL_LIMITS.addressChars) : cur?.address ?? '';
  const name = (has('name') ? str(p['name'], BK_RENTAL_LIMITS.nameChars) : cur?.name ?? '') || address.slice(0, BK_RENTAL_LIMITS.nameChars);
  if (!name) return '物件の名前か、所在地を入れてください';
  const use: BkRentalUse = kind === 'shop' || kind === 'parking' ? 'other' : 'home';
  let leases = cur?.leases ?? [];
  if (has('leases')) {
    const list = Array.isArray(p['leases']) ? p['leases'] : [];
    if (list.length > BK_RENTAL_LIMITS.leases) return `1 つの物件の契約は ${BK_RENTAL_LIMITS.leases} 件までです`;
    const read = list.map((x) => readLease(x, use));
    const bad = read.find((x): x is string => typeof x === 'string');
    if (bad) return bad;
    leases = read as BkLease[];
    if (new Set(leases.map((l) => l.id)).size < leases.length) return '契約が重なっています。読み込み直してください';
  }
  const rooms = new Set(leases.map((l) => l.room || l.id)).size;
  const count = has('count') ? whole(p['count'], BK_RENTAL_LIMITS.count) : cur?.count ?? null;
  let loan = cur?.loan ?? null;
  if (has('loan')) {
    const l = obj(p['loan']);
    const [total, building] = [whole(l['total']), whole(l['building'])];
    if (p['loan'] !== null && (total === null || building === null || total === 0)) return 'ローンは、借りた額と、そのうち建物の代金を入れてください（土地だけを買ったなら、建物は 0）';
    loan = p['loan'] === null ? null : { total: total!, building: building! };
  }
  return {
    id: cur?.id ?? randomUUID(), name, kind, address, count: Math.max(1, count ?? (kind === 'house' ? 1 : rooms)), leases, loan,
    assetIds: has('assetIds') ? [...new Set((Array.isArray(p['assetIds']) ? p['assetIds'] : []).filter((x): x is string => typeof x === 'string' && assets.has(x)))].slice(0, BK_RENTAL_LIMITS.assets) : cur?.assetIds ?? [],
    active: has('active') ? p['active'] !== false : cur?.active ?? true, sort: cur?.sort ?? sort,
  };
}

// ---- 家賃 ------------------------------------------------------------------------------------------

/** その月の家賃。契約の前と後は 0。 */
export function rentAt(l: BkLease, month: string): number {
  if ((l.from && month < l.from) || (l.to && month > l.to)) return 0;
  return l.rents.filter((r) => r.from <= month).at(-1)?.amount ?? 0;
}

/** その年の末に、まだ預かっている敷金。 */
export const depositAt = (l: BkLease, month: string): number => ((l.from && l.from > month) || (l.to && l.to < month) ? 0 : l.deposit);

/** 期間の月の並び。 */
const span = (from: string, to: string): string[] => { const out: string[] = []; for (let m = from; m <= to && out.length < 24; m = bkShiftMonth(m, 1)) out.push(m); return out; };

/** 契約の月数と月の家賃から出した額と、入金を比べる。足りない人だけを返す。 */
export function rentChecks(rentals: readonly BkRental[], received: ReadonlyMap<string, number>, from: string, to: string): BkRentCheck[] {
  return rentals.flatMap((r) => r.leases.flatMap((l) => {
    const expected = span(from, to).reduce((n, m) => n + rentAt(l, m), 0);
    const got = received.get(l.id) ?? 0;
    return expected > got ? [{ rentalId: r.id, rental: r.name, tenant: l.tenant || l.room || '借りている人', expected, received: got }] : [];
  }));
}

/**
 * 家賃の消費税（No.6226・No.6213・No.6201）。住まいと土地は非課税、店舗・事務所・駐車場は課税。
 *
 * @returns 店舗併用住宅は 1 つに決まらないので `null`
 */
export function rentTax(r: Pick<BkRental, 'kind'>, l: Pick<BkLease, 'use'> | undefined): Extract<BkTaxDefault, 'exempt' | 'standard'> | null {
  if (r.kind === 'land') return 'exempt';
  if (r.kind === 'parking') return 'standard';
  const use = l?.use ?? (r.kind === 'shop' ? 'other' : 'home');
  return use === 'home' ? 'exempt' : use === 'other' ? 'standard' : null;
}

/**
 * 1 回の入金を、家賃・返さない礼金・預かる敷金に分ける。契約の額の組み合わせと 1 円まで同じときだけ。
 *
 * @returns 合わなければ `null`（推測で分けない）
 */
export function splitRent(l: BkLease, amount: number, month: string): { rent: number; keyMoney: number; deposit: number } | null {
  const monthly = rentAt(l, month) || rentAt(l, bkShiftMonth(month, 1));
  const start = l.from !== null && month >= bkShiftMonth(l.from, -2) && month <= bkShiftMonth(l.from, 1);
  const options: { rent: number; keyMoney: number; deposit: number }[] = [];
  for (let n = 0; n <= 12; n += 1) {
    if (n > 0 && monthly === 0) break;
    options.push({ rent: monthly * n, keyMoney: 0, deposit: 0 });
    if (start && n <= 3) for (const [k, d] of [[l.keyMoney, l.deposit], [l.keyMoney, 0], [0, l.deposit]] as const) if (k + d > 0) options.push({ rent: monthly * n, keyMoney: k, deposit: d });
  }
  const hits = options.filter((o) => o.rent + o.keyMoney + o.deposit === amount && amount > 0);
  const kinds = new Map(hits.map((h) => [`${h.rent}|${h.keyMoney}|${h.deposit}`, h]));
  // 家賃だけで合うなら家賃とみる。分け方がいくつもあれば決めない
  const plain = hits.find((h) => h.keyMoney + h.deposit === 0);
  // 入居の時期に、契約の礼金と敷金をすべて入れてぴったり合うなら、それ（「家賃 4 か月分」とも読める額でも、敷金を収入に入れない）
  const whole = start && l.keyMoney + l.deposit > 0 ? hits.find((h) => h.keyMoney === l.keyMoney && h.deposit === l.deposit) : undefined;
  if (whole) return whole;
  return !start && plain ? plain : kinds.size === 1 ? [...kinds.values()][0]! : null;
}

// ---- 規模と、土地の利息 ------------------------------------------------------------------------------

/** 事業としての規模か（おおむね 10 室か 5 棟。所基通 26-9）。答えがあれば、それに従う。 */
export function rentalScale(rentals: readonly BkRental[], answer: 'auto' | 'business' | 'small'): { business: boolean; houses: number; rooms: number; near: boolean; why: string } {
  const live = rentals.filter((r) => r.active);
  const sum = (kinds: BkRental['kind'][]) => live.filter((r) => kinds.includes(r.kind)).reduce((n, r) => n + r.count, 0);
  const houses = sum(['house']);
  const rooms = sum(['apartment', 'mansion', 'room', 'shop']);
  const size = `貸家 ${houses} 棟・部屋 ${rooms} 室`;
  if (answer !== 'auto') return { business: answer === 'business', houses, rooms, near: false, why: `${size}。${answer === 'business' ? '事業としての規模' : '事業としての規模ではない'}と答えました` };
  const business = houses >= 5 || rooms >= 10;
  // 棟と部屋の両方や、土地と駐車場がある人は、数だけでは決まらない
  const near = !business && (houses * 2 + rooms >= 10 || live.some((r) => (r.kind === 'parking' || r.kind === 'land') && r.count >= 10));
  return { business, houses, rooms, near, why: `${size}なので、${business ? '事業としての規模です' : '事業としての規模（おおむね 5 棟か 10 室）ではありません'}` };
}

/**
 * ローンの利息のうち、土地を買った分（措令 第26条の6、措通 41の4-3）。借りたお金は、まず建物の代金に充てたものとして割合を出す。
 *
 * @returns 割合が分からなければ `null`。土地だけを貸していれば、全額が土地の分
 */
export function landInterest(r: Pick<BkRental, 'loan' | 'kind'>, interest: number): number | null {
  if (interest <= 0) return 0;
  if (!r.loan) return r.kind === 'land' ? interest : null;
  const land = Math.max(0, r.loan.total - r.loan.building);
  return Number((BigInt(interest) * BigInt(land)) / BigInt(r.loan.total));
}

// ---- 仕訳の印 --------------------------------------------------------------------------------------

/** 印を付ける仕訳か。売上と費用の行か、預かった敷金の行のあるもの。始めの残高・按分・決算の自動の仕訳は、もとの仕訳から決まるので付けない。 */
export function canMarkRental(e: BkEntry, accounts: ReadonlyMap<string, BkAccount>): boolean {
  if (e.voidedAt || e.source === 'opening' || e.source === 'share' || (e.source === 'closing' && e.sourceId !== '')) return false;
  return e.lines.some((l) => { const a = accounts.get(l.accountId); return !!a && (!bkIsBalance(a.section) || isDepositHeld(a)); });
}

/** 自動で見分ける仕訳か。給与と、発行した請求書の売上は、事業の分として扱う（人は印を付けられる）。 */
export const asksRental = (e: BkEntry, accounts: ReadonlyMap<string, BkAccount>): boolean => e.source !== 'payroll' && e.source !== 'invoice' && canMarkRental(e, accounts);

/** 家賃の科目の行だけの仕訳か（事業の分ではありえない）。 */
export const isRentalOnly = (e: BkEntry, accounts: ReadonlyMap<string, BkAccount>): boolean =>
  e.lines.some((l) => { const a = accounts.get(l.accountId); return !!a && (isRentalSales(a) || isDepositHeld(a)); })
  && e.lines.every((l) => { const a = accounts.get(l.accountId); return !a || bkIsBalance(a.section) || isRentalSales(a); });

/** 印の相手が、いまの物件にあるか。 */
export const knownTarget = (target: string, rentals: readonly BkRental[]): boolean => target === '' || target === BK_RENTAL_ALL || rentals.some((r) => r.id === target);

/** 印を決める手がかり。 */
export interface RentalClues {
  rentals: readonly BkRental[];
  rules: ReadonlyMap<string, BkRentalRule>;
  /** 前に決まったもの（相手の鍵と科目 → 印） */
  past: ReadonlyMap<string, Pick<BkRentalMark, 'target' | 'leaseId' | 'pct' | 'by'>>;
  accounts: ReadonlyMap<string, BkAccount>;
}

/** 前に決めたものを探す鍵。相手の名前が無い・短いものは使わない。 */
export function pastKey(e: BkEntry, accounts: ReadonlyMap<string, BkAccount>): string {
  const key = partyKey(e.party || e.memo);
  const ids = [...new Set(e.lines.filter((l) => { const a = accounts.get(l.accountId); return !!a && (!bkIsBalance(a.section) || isDepositHeld(a)); }).map((l) => (isRentalSales(accounts.get(l.accountId)!) ? 'rental' : l.accountId)))].sort();
  return key.length >= 3 ? `${key}|${ids.join(',')}` : '';
}

/** 名前と覚えから決める。決められなければ `null`（推論に聞く）。 */
export function guessRental(e: BkEntry, c: RentalClues): Omit<BkRentalMark, 'entryId' | 'updatedBy' | 'updatedAt'> | null {
  const rule = c.rules.get(partyKey(e.party));
  const only = isRentalOnly(e, c.accounts);
  if (rule && knownTarget(rule.target, c.rentals) && !(only && rule.target === '')) return { by: 'party', target: rule.target, leaseId: rule.leaseId, pct: rule.pct, why: '前に決めたものと同じ相手' };
  if (only) {
    const text = [e.party, e.memo].filter(Boolean);
    const hits = c.rentals.flatMap((r) => r.leases.filter((l) => l.tenant && text.some((t) => sameParty(l.tenant, t))).map((l) => ({ r, l })));
    const month = e.date.slice(0, 7);
    const live = hits.length > 1 ? hits.filter(({ l }) => (!l.from || l.from <= bkShiftMonth(month, 2)) && (!l.to || l.to >= bkShiftMonth(month, -2))) : hits;
    if (live.length === 1) return { by: 'tenant', target: live[0]!.r.id, leaseId: live[0]!.l.id, pct: 100, why: `「${live[0]!.l.tenant}」からの入金` };
  }
  const past = c.past.get(pastKey(e, c.accounts));
  if (past && past.target !== null && knownTarget(past.target, c.rentals) && !(only && past.target === '')) return { by: past.by === 'user' ? 'party' : past.by, target: past.target, leaseId: past.leaseId, pct: past.pct, why: '前と同じ相手' };
  // 物件も契約も 1 つなら、家賃はその人のもの
  const [r, ...more] = c.rentals.filter((x) => x.active);
  if (only && r && more.length === 0 && r.leases.length <= 1) return { by: 'tenant', target: r.id, leaseId: r.leases[0]?.id ?? '', pct: 100, why: '貸している物件が 1 つ' };
  return null;
}

/** 家賃の入金の行を、契約の額に合わせて分けた行。直さなくてよければ `null`。 */
export function rentLines(e: BkEntry, r: BkRental, l: BkLease | undefined, accounts: ReadonlyMap<string, BkAccount>, build: (accountId: string, amount: number, tax: BkTaxDefault) => BkLine[]): BkLine[] | null {
  const mine = e.lines.filter((x) => { const a = accounts.get(x.accountId); return !!a && x.side === 'credit' && (isRentalSales(a) || isDepositHeld(a)); });
  if (mine.length === 0) return null;
  const idOfKin = (id: string) => [...accounts.values()].find((a) => kin(a) === id)?.id ?? id;
  const tax = rentTax(r, l);
  const total = mine.reduce((n, x) => n + x.amount, 0);
  const parts = l && mine.length === 1 ? splitRent(l, total, e.date.slice(0, 7)) : null;
  const next = parts
    ? ([['rental-income', parts.rent], ['rental-key-money', parts.keyMoney], ['deposit-held', parts.deposit]] as const).filter(([, n]) => n > 0).flatMap(([id, n]) => build(idOfKin(id), n, id === 'deposit-held' ? 'none' : tax ?? 'exempt'))
    : tax === null ? mine : mine.flatMap((x) => (isDepositHeld(accounts.get(x.accountId)!) || (kin(accounts.get(x.accountId)!) === 'rental-other' && tax === 'exempt') ? [x] : build(x.accountId, x.amount, tax)));
  const at = e.lines.indexOf(mine[0]!);
  const lines = [...e.lines.slice(0, at).filter((x) => !mine.includes(x)), ...next, ...e.lines.slice(at).filter((x) => !mine.includes(x))];
  const shape = (list: BkLine[]) => JSON.stringify(list.map((x) => [x.side, x.accountId, x.amount, x.tax.kind, x.tax.rate]));
  return shape(lines) === shape(e.lines) ? null : lines;
}
