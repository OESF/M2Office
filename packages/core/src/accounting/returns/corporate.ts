/**
 * @file 法人税・地方法人税・防衛特別法人税の申告書の計算（仕様書 第58.19.3節、ADR-0183）。別表の欄を、決まった計算だけで埋める。**推論に計算させない。**
 *
 * 対象は、資本金 1 億円以下の普通法人（株式会社・有限会社）の、青色申告の確定申告。2026 年版の様式（2026-04-01 から後に終わる年度）に合わせる。
 * 欄の名前は `別表:欄.列`。別表四は a 総額・b 留保・c 配当・x 外書（※）・y その他、別表五(一)は a 期首・b 減・c 増（中間）・e 増（確定）・d 翌期首、別表五(二)は 1〜6（x は外書）。
 * 国税庁の「申告書の書き方」の設例と 1 円まで同じになることと、別表四と別表五(一)の検算が合うことを、単体テストで確かめる。
 */

import { BK_NO_LEVIES, type BkCarryback, type BkCorpAnswers, type BkCorpInterim, type BkCorpOpening, type BkDonation, type BkEquipmentCredit, type BkLevies, type BkReturnRow, type BkReturnSheet, type BkShareholder, type BkWageCredit } from '@m2office/shared';
import type { CorporateTaxRates } from '../law/corporate-tax.js';
import { nationalTaxes } from '../tax-estimate.js';
import { carryback, carryLosses, type CarrybackInput } from './carryback.js';
import { equipmentCredit, type EquipmentInput } from '../equipment.js';
import { usableWages, wageCredit, type WageInput } from '../wage-credit.js';
import type { AssetForms } from './corporate-assets.js';
import { creditCodes, equipmentSheets, specialCodes } from './corporate-equipment.js';

const down = (n: number, unit: number): number => Math.floor(Math.max(0, n) / unit) * unit;
const sum = (l: number[]): number => l.reduce((n, x) => n + x, 0);
const yen = (n: number): string => (n < 0 ? `△${(-n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));
/** 1 円未満を切り捨てる割合の計算（1,000 分の・10,000 分の）。 */
const ratio = (n: number, a: number, b: number): number => Math.floor((Math.max(0, n) * a) / b);

/** 交際費の科目ごとの額。`small` は 1 人 1 万円以下の飲食費。 */
export interface Entertainment { name: string; amount: number; small: number }

/** 申告書の材料。額は円。 */
export interface CorpInput {
  /** 年度の始まりと終わりの日・月の数 */
  from: string;
  to: string;
  months: number;
  /** その年度の率 */
  rates: CorporateTaxRates;
  /** 税引後の当期純利益 */
  net: number;
  /** 帳簿で減った繰越利益のうち、配当の分 */
  dividend: number;
  sales: number;
  capital: { open: number; close: number };
  surplus: { open: number; close: number };
  /** 帳簿の利益準備金・積立金と、繰越利益剰余金 */
  legal: { open: number; close: number };
  funds: { name: string; open: number; close: number }[];
  retained: { open: number; close: number };
  /** 納税充当金（未払法人税等）の、始めの残り・納付で減った額・この年度に足した額 */
  reserve: { open: number; paid: number; added: number };
  /** 中間に納めた額 */
  interim: BkCorpInterim;
  /** 地方税の年の額（中間を引く前）と、次の年度にかかる事業税 */
  levies: Omit<BkLevies, 'corporate'>;
  opening: BkCorpOpening;
  /** 前の年度の税金を、未払ではなく、納めたときの費用にしたか */
  paidAsCost: boolean;
  /** 役員の報酬のうち、損金にならない額 */
  officerExcess: number;
  entertainment: Entertainment[];
  late: BkCorpAnswers['late'];
  /** 罰金など（延滞税などを除く） */
  fines: number;
  adjustments: BkCorpAnswers['adjustments'];
  donations: BkDonation[];
  withheld: BkCorpAnswers['withheld'];
  losses: BkCorpAnswers['losses'];
  totalShares: number;
  shareholders: BkShareholder[];
  assets: AssetForms;
  /** 賃上げの控除の材料。使わず、繰り越した額も無ければ `null` */
  wages: WageInput | null;
  /** 設備の税額控除の材料。使わず、続く額も無ければ `null` */
  equipment: EquipmentInput | null;
  employees: number;
  /** 経営セーフティ共済の、費用にした掛金 */
  fund: number;
  /** 赤字を前の年度に戻すときの材料。使わなければ `null` */
  carryback: CarrybackInput | null;
}

/** 欄の値。 */
export type CorpBoxes = Record<string, number>;

/** 申告書の計算の結果。 */
export interface CorpResult {
  boxes: CorpBoxes;
  sheets: BkReturnSheet[];
  /** 納める額（マイナスは戻る額）。国の税だけ */
  total: { corporate: number; local: number; defense: number; sum: number };
  /** 次の年度に引き継ぐもの */
  carry: BkCorpOpening;
  losses: BkCorpAnswers['losses'];
  /** 別表四の、名前の無い欄に書いた行 */
  adds: Extra[];
  subs: Extra[];
  /** 別表五(一)の 3〜21 の行（1 行目は積立金の欄） */
  items: ReserveRow[];
  lossRows: LossRow[];
  groups: BkShareholder[][];
  /** 賃上げの控除。別表六(二十四)を付けるときだけ */
  wage: BkWageCredit | null;
  /** 設備の税額控除の計算（無ければ `null`） */
  equipment: BkEquipmentCredit | null;
  /** この年度の赤字と、前の年度に戻す計算（使わなければ `null`） */
  loss: number;
  carryback: BkCarryback | null;
  /** 同族会社なら 2、非同族会社なら 3 */
  family: 2 | 3;
  /** 検算が合わないわけ。空なら合っている */
  problem: string;
}

/** 別表四の、名前の無い欄の 1 行。 */
export interface Extra { label: string; amount: number; keep: boolean }
/** 別表五(一)の 1 行。 */
export interface ReserveRow { label: string; a: number; b: number; c: number; d: number }
/** 別表七(一)の 1 行。`first` は、この年度で期限が切れる分（翌期に繰り越せない）。 */
export interface LossRow { from: string; to: string; left: number; used: number; next: number; first: boolean }

/** 寄附金の損金にならない額の計算（別表十四(二)）。 */
export function donationLimit(donations: BkDonation[], before: number, capital: number, months: number) {
  const of = (...k: BkDonation['kind'][]) => sum(donations.filter((d) => k.includes(d.kind)).map((d) => d.amount));
  const [designated, special, other] = [of('designated'), of('public', 'npo'), of('other')];
  const total = designated + special + other;
  const income = Math.max(0, before + total);
  const byMonths = Math.floor((capital * months) / 12);
  const [i10, c13, i15, c16] = [ratio(income, 25, 1000), ratio(byMonths, 25, 10_000), ratio(income, 625, 10_000), ratio(byMonths, 375, 100_000)];
  const general = Math.floor((i10 + c13) / 4);
  const extra = Math.floor((i15 + c16) / 2);
  const specialOk = Math.min(special, extra);
  return { designated, special, other, total, income, i10, byMonths, c13, general, i15, c16, extra, specialOk, over: Math.max(0, total - general - specialOk - designated) };
}

/** 欠損金がまだ使えるか。使えるのは 10 年（2018 年 3 月までに始まった年度の分は 9 年）。`first` は、この年度が最後。 */
function lossAge(from: string, start: string): 'old' | 'first' | 'ok' {
  const years = from < '2018-04-01' ? 9 : 10;
  const limit = `${Number(start.slice(0, 4)) - years}${start.slice(4)}`;
  const next = `${Number(start.slice(0, 4)) - years + 1}${start.slice(4)}`;
  return from < limit ? 'old' : from < next ? 'first' : 'ok';
}

/** この年度にまだ使える欠損金（古い順）。 */
export const usableLosses = (losses: BkCorpAnswers['losses'], start: string): BkCorpAnswers['losses'] =>
  losses.filter((x) => x.amount + (x.local ?? 0) + (x.back ?? 0) > 0 && lossAge(x.from, start) !== 'old').sort((a, b) => a.from.localeCompare(b.from));

/** 申告書の欄と、画面に出す行を、一緒に積む。 */
class Page {
  readonly rows: BkReturnRow[] = [];
  constructor(private readonly boxes: CorpBoxes, private readonly form: string) {}
  /** 1 つの額の欄。 */
  put(key: string, label: string, n: number, how: string, text?: string, no = key): number {
    this.boxes[`${this.form}:${key}`] = n;
    this.rows.push({ no, label, a: null, b: null, c: n, how, ...(text ? { text } : {}) });
    return n;
  }
  /** 列のある欄。 */
  cols(no: string, label: string, values: Record<string, number | null>, shown: (number | string | null)[], how: string, key = no): void {
    for (const [k, v] of Object.entries(values)) if (v !== null) this.boxes[`${this.form}:${key}.${k}`] = v;
    this.rows.push({ no, label, a: null, b: null, c: null, how, cells: shown });
  }
}

/** 共済の基金の、法律で決まっている名前（租税特別措置法 66 条の 11 の 1 項 2 号）。 */
export const FUND = { owner: '独立行政法人中小企業基盤整備機構', name: '中小企業倒産防止共済' } as const;
/** この日から始まる年度は、賃上げの控除の項の番号と、別表六(二十四)の書く欄が変わる。 */
export const NEW_WAGE = '2026-04-01';

/** 控除の合計の別表（六(六)と、前の年度からの分の付表）。賃上げと設備の控除が、同じ 1 枚に並ぶ。 */
function creditSheets(page: (id: string, title: string, cols?: string[]) => Page, i: CorpInput, gross: number, w: BkWageCredit | null, e: BkEquipmentCredit | null, carried: BkCorpAnswers['losses']): void {
  const total = (w?.total ?? 0) + (e?.total ?? 0);
  const all = page('6-6', '別表六(六)　法人税の額から控除される特別控除額');
  all.put('1', '当期税額控除可能額', total, '7 の合計');
  all.put('2', '調整前法人税額', gross, '別表一の 2');
  all.put('4', '当期税額基準額', Math.floor((gross * 90) / 100), '2 × 90%');
  all.put('5', '法人税額の特別控除額', total, '1 と 4 の少ないほう');
  all.put('6', '調整前法人税額超過額', 0, '1 − 5');
  const line = (key: string, no: string, label: string, n: number, how: string) => { if (n > 0) all.put(key, label, n, how, undefined, no); };
  line('ip', '', '機械等を取得した場合　前期繰越分', e?.invest.carriedUsed ?? 0, '別表六(十五)の 19');
  line('in', '', '機械等を取得した場合　当期分', e?.invest.used ?? 0, '別表六(十五)の 14');
  line('sp', '', '特定経営力向上設備等を取得した場合　前期繰越分', e?.strengthen.carriedUsed ?? 0, '別表六(二十三)の 23');
  line('sn', '', '特定経営力向上設備等を取得した場合　当期分', e?.strengthen.used ?? 0, '別表六(二十三)の 18');
  line('18', '18', '給与等の支給額が増加した場合　前期繰越分', w?.carriedUsed ?? 0, '別表六(二十四)の 50');
  line('19', '19', '給与等の支給額が増加した場合　当期分', w?.used ?? 0, '別表六(二十四)の 45');
  const old = (w?.carriedUsed ?? 0) + (e ? e.invest.carriedUsed + e.strengthen.carriedUsed : 0);
  if (old === 0) return;
  const part = page('6-6f', '別表六(六)付表　前期繰越分の明細', ['当期税額控除可能額']);
  const before = `${Number(i.from.slice(0, 4)) - 1}${i.from.slice(4)}`;
  const row = (label: string, n: number, how: string) => part.rows.push({ no: '', label, a: null, b: null, c: null, how, cells: [n] });
  if (e && e.invest.carriedUsed > 0) row(`機械等　${before} からの年度`, e.invest.carriedUsed, '別表六(十五)の 24');
  if (e && e.strengthen.carriedUsed > 0) row(`特定経営力向上設備等　${before} からの年度`, e.strengthen.carriedUsed, '別表六(二十三)の 28');
  // 前の年度からの分を、古い順に使った額
  let left = w?.carriedUsed ?? 0;
  for (const x of carried) { const used = Math.min(left, x.amount); left -= used; if (used > 0) row(`給与等　${x.from} から ${x.to}`, used, '別表六(二十四)付表一の 26'); }
  if (w && w.carriedUsed > 0) part.put('sum', '給与等の計', w.carriedUsed, '縦の計');
}

/** 賃上げの控除の別表（六(二十四)・六(二十四)付表一）。 */
function wageSheets(page: (id: string, title: string, cols?: string[]) => Page, i: CorpInput, w: BkWageCredit, gross: number, carried: BkCorpAnswers['losses']): void {
  const { now, before } = i.wages!;
  const same = before.months === i.months ? before : null;
  const fit = (n: number) => (same ? n : Math.floor((n * i.months) / before.months));
  const strict = fit(before.total - before.filled);
  // 前の年度からの分を、古い順に使った額
  let left = w.carriedUsed;
  const rows = carried.map((x) => { const used = Math.min(left, x.amount); left -= used; return { ...x, used }; });
  const up = Math.max(0, now.total - now.filled - strict);
  const six = page('6-24', '別表六(二十四)　給与等の支給額が増加した場合の特別控除');
  six.put('1', '期末現在の資本金の額', i.capital.close, '貸借対照表');
  six.put('2', '期末現在の常時使用する従業員の数', i.employees, '決算の「法人税など」の答え');
  six.put('3', '適用可否', 1, '資本金 1 億円以下の中小企業者', '可');
  six.put('4', '雇用者給与等支給額', w.pay, '付表一の 4');
  six.put('5', '比較雇用者給与等支給額', w.base, '付表一の 11');
  six.put('6', '雇用者給与等支給増加額', w.up, '4 − 5（マイナスなら 0）');
  six.put('7', '雇用者給与等支給増加割合', w.ratio, '6 ÷ 5（小数 3 位まで）', w.ratio.toFixed(3));
  six.put('8', '調整雇用者給与等支給額', now.total - now.filled, '付表一の 5');
  six.put('9', '調整比較雇用者給与等支給額', strict, '付表一の 12');
  six.put('10', '調整雇用者給与等支給増加額', up, '8 − 9（マイナスなら 0）');
  six.put('20', '控除対象雇用者給与等支給増加額', Math.min(w.up, up), '6 と 10 の少ないほう');
  six.put('22', '差引控除対象雇用者給与等支給増加額', Math.min(w.up, up), '20 と同じ（重なる控除は無い）');
  const [high, sure, limit] = i.from < NEW_WAGE ? ['31', '33', '34'] : ['38', '39', '40'];
  if (w.rate >= 30) six.put(high!, '7 が 2.5％以上', 0.15, '上乗せ 15%', '0.15');
  if (w.rate > 0 && i.wages!.certified) six.put(sure!, 'くるみん・えるぼしなどの認定', 0.05, '上乗せ 5%', '0.05');
  six.put(limit!, '中小企業者等税額控除限度額', w.limit, w.rate > 0 ? `22 × ${w.rate}%` : '7 が 1.5％に届かないので 0');
  six.put('41', '調整前法人税額', gross, '別表一の 2');
  six.put('42', '当期税額基準額', w.cap, '41 × 20%');
  six.put('43', '当期税額控除可能額', w.used, `${limit} と 42 の少ないほう`);
  six.put('45', '当期税額控除額', w.used, '43 と同じ');
  const open = sum(rows.map((r) => r.amount));
  six.put('46', '差引当期税額基準額残額', w.cap - w.used, '42 − 43');
  six.put('47', '繰越税額控除限度超過額', open, '付表一の 25 の計');
  six.put('48', '同上のうち当期繰越税額控除可能額', w.carriedUsed, w.up > 0 ? '46 と 47 の少ないほう' : '4 が 5 を超えないので 0');
  six.put('50', '当期繰越税額控除額', w.carriedUsed, '48 と同じ');
  six.put('51', '法人税額の特別控除額', w.total, '45 ＋ 50');
  const f = page('6-24f', '別表六(二十四)付表一　給与等支給額と、繰り越す額');
  f.put('1', '国内雇用者に対する給与等の支給額', now.total, '帳簿の給料と賞与（役員と役員の家族の分を除く）');
  f.put('2', '1 の給与等に充てるため他の者から支払を受ける金額', now.filled, '「確かめること」の答え');
  f.put('3', '2 のうち雇用安定助成金額', now.kept, '「確かめること」の答え');
  f.put('4', '雇用者給与等支給額', w.pay, '1 − 2 ＋ 3');
  f.put('5', '調整雇用者給与等支給額', now.total - now.filled, '1 − 2');
  f.put('7', '前の年度の給与等の支給額', before.total, '帳簿か、前の年度の申告書の付表一の 1');
  f.put('8', '前の年度の、他の者から支払を受ける金額', before.filled, '「確かめること」の答え');
  f.put('9', '前の年度の、雇用安定助成金額', before.kept, '「確かめること」の答え');
  f.put('11', '比較雇用者給与等支給額', w.base, same ? '7 − 8 ＋ 9' : `（7 − 8 ＋ 9）× ${i.months}/${before.months}`);
  f.put('12', '調整比較雇用者給与等支給額', strict, same ? '7 − 8' : `（7 − 8）× ${i.months}/${before.months}`);
  const nextOf = (from: string) => w.next.find((x) => x.from === from)?.amount ?? 0;
  for (const r of rows) f.rows.push({ no: '', label: `${r.from} から ${r.to}（25・26・27）`, a: null, b: null, c: null, how: '古い順に引く', text: `${yen(r.amount)}／${yen(r.used)}／${yen(nextOf(r.from))}` });
  f.put('25', '前期繰越額の計', open, '縦の計');
  f.put('26', '当期控除可能額の計', w.carriedUsed, '縦の計');
  const kept = sum(w.next.filter((x) => x.from !== i.from).map((x) => x.amount));
  f.put('27', '翌期繰越額の計', kept, '25 − 26（今年で期限の切れる分を除く）');
  f.put('25n', '当期分　限度額', w.limit, `別表六(二十四)の ${limit}`);
  f.put('26n', '当期分　控除可能額', w.used, '別表六(二十四)の 43');
  f.put('27n', '当期分　翌期繰越額', w.limit - w.used, '25 − 26');
  f.put('27a', '翌期繰越額の合計', kept + w.limit - w.used, '縦の計');
}

/** 法人税の申告書を計算する。 */
export function corporateReturn(i: CorpInput): CorpResult {
  const boxes: CorpBoxes = {};
  const sheets: BkReturnSheet[] = [];
  const page = (id: string, title: string, cols?: string[]): Page => { const p = new Page(boxes, id); sheets.push({ id, title, split: false, ...(cols ? { cols } : {}), rows: p.rows }); return p; };
  const { opening: o, interim: m } = i;
  const paidNational = m.national + m.local + m.defense;
  const paid: BkLevies = { corporate: paidNational, prefecture: m.prefecture, city: m.city, business: m.business };

  // ---- 交際費（別表十五） ----
  const spent = i.entertainment.map((x) => ({ ...x, small: Math.min(x.small, x.amount), left: x.amount - Math.min(x.small, x.amount) }));
  const entTotal = sum(spent.map((x) => x.left));
  const entLimit = Math.min(entTotal, Math.floor((i.rates.entertainmentLimit * i.months) / 12));
  const entOver = entTotal - entLimit;
  // ---- 所得税（別表六(一)） ----
  const withheld = i.withheld.tax;

  // ---- 所得の計算（別表四）。寄附金は、その前の所得から計算する ----
  const lateTotal = i.late.additional + i.late.overdue + i.late.localOverdue + i.late.stamp;
  const cost = i.paidAsCost ? o.unpaid : BK_NO_LEVIES;
  const refundTax = o.refund.corporate + o.refund.prefecture + o.refund.city;
  const assetBefore = refundTax + o.refund.business;
  // 税額は所得で決まり、所得は寄附金で決まるので、順に求める。戻る税金（中間の納めすぎ）は、税額が決まってから減算に入る（仮払と未収で、所得は変わらない事業税の分だけ動く）
  const fixed = i.adjustments.map((x) => ({ label: x.label, amount: x.amount, keep: x.keep, sign: x.sign }));
  const businessBack = Math.max(0, m.business - i.levies.business);
  const addFixed: Extra[] = [...(assetBefore > 0 ? [{ label: '仮払税金消却', amount: assetBefore, keep: true }] : []), ...(i.fines > 0 ? [{ label: '罰金等の損金不算入額', amount: i.fines, keep: false }] : []), ...fixed.filter((x) => x.sign === 'add')];
  const sumAdd = (cost.corporate + paid.corporate) + (cost.prefecture + cost.city + paid.prefecture + paid.city) + i.reserve.added + lateTotal + i.officerExcess + entOver + sum(addFixed.map((x) => x.amount));
  const businessBefore = i.paidAsCost ? 0 : o.unpaid.business;

  const capitalBase = i.capital.close + i.surplus.close;
  /** 戻る国と地方の税金が決まったときの、申告書の所得と税額。 */
  const solve = (taxBack: number) => {
    const subs: Extra[] = [...(taxBack + businessBack > 0 ? [{ label: businessBack > 0 && taxBack === 0 ? '仮払事業税認定損' : '仮払税金', amount: taxBack + businessBack, keep: true }] : []), ...fixed.filter((x) => x.sign === 'sub')];
    const sumSub = businessBefore + refundTax + o.incomeTaxRefund + sum(subs.map((x) => x.amount));
    const provisional = i.net + sumAdd - sumSub;
    const gift = donationLimit(i.donations, provisional, capitalBase, i.months);
    const beforeLoss = provisional + gift.over + withheld;
    return { subs, sumSub, provisional, gift, beforeLoss };
  };
  const usable = usableLosses(i.losses, i.from);
  const rows = usable.filter((x) => x.amount > 0);
  const taxes = (beforeLoss: number) => {
    let left = Math.max(0, beforeLoss);
    const lossRows = rows.map((x): LossRow => { const used = Math.min(x.amount, left); left -= used; const first = lossAge(x.from, i.from) === 'first'; return { from: x.from, to: x.to, left: x.amount, used, next: first ? 0 : x.amount - used, first }; });
    const used = sum(lossRows.map((x) => x.used));
    const income = beforeLoss - used;
    const t = nationalTaxes(down(income, 1000), i.months, i.rates, (gross) => (i.wages ? wageCredit(i.wages, gross).total : 0) + (i.equipment ? equipmentCredit(i.equipment, gross).total : 0));
    const credit = Math.min(t.corporate, withheld);
    const due = { national: down(t.corporate - credit, 100), local: down(t.local, 100), defense: down(t.defense, 100) };
    return { lossRows, used, income, t, credit, due, corporate: due.national + due.local + due.defense };
  };
  // 帳簿で戻る税金を未収に立てた分だけ、減算と加算が同じ額になる。所得は変わらないので、2 回で決まる
  const backOf = (corporate: number) => Math.max(0, paid.corporate - corporate) + Math.max(0, m.prefecture - i.levies.prefecture) + Math.max(0, m.city - i.levies.city);
  const open0 = solve(0);
  // 中間の税金は総額で足し戻すので、戻る分（帳簿では資産）を引いたところが本当の所得になる
  let back = 0;
  let s = open0;
  let x = taxes(open0.beforeLoss);
  for (let n = 0; n < 8; n += 1) {
    const next = backOf(x.corporate);
    if (next === back && n > 0) break;
    back = next;
    s = solve(back);
    x = taxes(s.beforeLoss);
  }
  const { t, due } = x;
  const refund: BkLevies = { corporate: Math.max(0, paid.corporate - x.corporate), prefecture: Math.max(0, m.prefecture - i.levies.prefecture), city: Math.max(0, m.city - i.levies.city), business: businessBack };
  const unpaid: BkLevies = { corporate: Math.max(0, x.corporate - paid.corporate), prefecture: Math.max(0, i.levies.prefecture - m.prefecture), city: Math.max(0, i.levies.city - m.city), business: Math.max(0, i.levies.business - m.business) };

  // ==== 別表一（次葉一・次葉二） ====
  const one = page('1', '別表一　各事業年度の所得に係る申告書');
  const cover = (no: string, label: string, n: number, how: string) => one.put(no, label, n, how);
  cover('1', x.income >= 0 ? '所得金額' : '欠損金額', x.income, '別表四の 52 の①');
  cover('2', '法人税額', t.gross, '77 ＋ 79');
  if (t.special > 0) cover('3', '法人税額の特別控除額', t.special, '別表六(六)の 5');
  cover('9', '法人税額計', t.corporate, t.special > 0 ? '2 − 3（留保金課税は無い）' : '2 と同じ（特別控除・留保金課税は無い）');
  cover('12', '控除税額', x.credit, '9 と 18 の少ないほう');
  cover('13', '差引所得に対する法人税額', due.national, '9 − 12（百円未満切り捨て）');
  cover('14', '中間申告分の法人税額', m.national, '「確かめること」の答え');
  const pay = (a: number, b: number) => Math.max(0, a - b);
  cover('15', '差引確定法人税額', pay(due.national, m.national), '13 − 14');
  cover('16', '所得税の額', withheld, '別表六(一)の 6 の③');
  cover('18', '計', withheld, '16 と同じ');
  cover('19', '控除した金額', x.credit, '12 と同じ');
  cover('20', '控除しきれなかった金額', withheld - x.credit, '18 − 19');
  cover('21', '所得税額等の還付金額', withheld - x.credit, '20 と同じ');
  cover('22', '中間納付額の還付', pay(m.national, due.national), '14 − 13');
  const current = Math.max(0, -x.income);
  const cb = i.carryback && current > 0 ? carryback(current, i.carryback, { local: i.rates.local, defense: i.rates.defense?.rate ?? 0 }) : null;
  if (cb) cover('23', '欠損金の繰戻しによる還付請求税額（外書き）', cb.refund, '還付請求書の 15。24 の計には入れない');
  cover('24', '還付金額の計', withheld - x.credit + pay(m.national, due.national), '21 ＋ 22');
  cover('26', '欠損金等の当期控除額', x.used, '別表七(一)の 4 の計');
  const lossNext = sum(x.lossRows.map((r) => r.next)) + current - (cb?.used ?? 0);
  cover('27', '翌期へ繰り越す欠損金額', lossNext, '別表七(一)の 5 の合計');
  cover('28', '所得の金額に対する法人税額', t.corporate, t.special > 0 ? '2 − 3' : '2 と同じ');
  cover('30', '課税標準法人税額', t.base, '28（千円未満切り捨て）');
  cover('31', '地方法人税額', t.local, '82');
  cover('34', '所得地方法人税額', t.local, '31 と同じ');
  cover('38', '差引地方法人税額', due.local, '34（百円未満切り捨て）');
  cover('39', '中間申告分の地方法人税額', m.local, '「確かめること」の答え');
  cover('40', '差引確定地方法人税額', pay(due.local, m.local), '38 − 39');
  cover('42', '中間納付額の還付', pay(m.local, due.local), '39 − 38');
  cover('43', '還付金額の計', pay(m.local, due.local), '42 と同じ');
  if (cb && cb.local > 0) cover('43外', '繰戻しで一緒に戻る地方法人税（外書き）', cb.local, `23 × ${i.rates.local}%（前の年度の 38 まで）`);
  const d = i.rates.defense;
  const second = page('1-1', '別表一 次葉一　防衛特別法人税');
  if (d) {
    second.put('45', '所得の金額に対する法人税額', t.corporate, t.special > 0 ? '2 − 3' : '2 と同じ');
    second.put('47', '基礎控除額', t.deduction, `500 万円 × ${i.months}/12`);
    second.put('48', '基礎控除残額', Math.max(0, t.deduction - t.corporate), '47 − 45');
    second.put('49', '課税標準法人税額', t.defenseBase, '45 − 47（千円未満切り捨て）');
    second.put('50', '防衛特別法人税額', t.defense, `49 × ${d.rate}%`);
    second.put('53', '防衛特別法人税額計', t.defense, '50 と同じ');
    second.put('57', '差引防衛特別法人税額', due.defense, '53（百円未満切り捨て）');
    second.put('58', '中間申告分の防衛特別法人税額', m.defense, '「確かめること」の答え');
    second.put('59', '差引確定防衛特別法人税額', pay(due.defense, m.defense), '57 − 58');
    second.put('61', '中間納付額の還付', pay(m.defense, due.defense), '58 − 57');
    second.put('62', '還付金額の計', pay(m.defense, due.defense), '61 と同じ');
    if (cb && cb.defense > 0) second.put('62外', '繰戻しで一緒に戻る防衛特別法人税（外書き）', cb.defense, `別表一の 23 × ${d.rate}%（前の年度の 57 まで）`);
    second.put('67', '課税標準法人税額', t.defenseBase, '49 と同じ');
    second.put('68', '同上の 4％相当額', t.defense, '67 × 4%');
  } else second.put('45', 'この年度は、かからない', 0, '2026 年 4 月 1 日から後に始まる年度からの税');
  const third = page('1-2', '別表一 次葉二　税額の計算');
  third.put('74', '年 800 万円相当額以下の金額', t.low, `1 と 800 万円 × ${i.months}/12 の少ないほう（千円未満切り捨て）`);
  third.put('76', 'その他の所得金額', t.rest, '1 − 74');
  third.put('77', `74 の ${i.rates.low}％相当額`, t.lowTax, `74 × ${i.rates.low}%`);
  third.put('79', `76 の ${i.rates.high}％相当額`, t.restTax, `76 × ${i.rates.high}%`);
  third.put('80', '所得の金額に対する法人税額', t.base, '28（千円未満切り捨て）');
  third.put('82', `80 の ${i.rates.local}％相当額`, t.local, `80 × ${i.rates.local}%`);

  // ==== 別表二 ====
  const byGroup = new Map<number, BkShareholder[]>();
  for (const h of i.shareholders) byGroup.set(h.group, [...(byGroup.get(h.group) ?? []), h]);
  const size = (g: BkShareholder[]) => sum(g.map((h) => h.shares));
  const groups = [...byGroup.values()].sort((a, b) => size(b) - size(a)).slice(0, 3).map((g) => [...g].sort((a, b) => Number(b.relation === '01') - Number(a.relation === '01') || b.shares - a.shares));
  const top = sum(groups.map(size));
  const family: 2 | 3 = top * 2 > i.totalShares ? 2 : 3;
  const two = page('2', '別表二　同族会社等の判定');
  two.put('1', '期末の発行済株式の総数', i.totalShares, '「確かめること」の答え');
  two.put('2', '上位 3 順位の株式数', top, '株主のうち、同じグループを合わせて多い順に 3 つ');
  const share = i.totalShares > 0 ? Math.floor((top * 1000) / i.totalShares) / 10 : 0;
  two.put('3', '株式数等による判定（％）', share, '2 ÷ 1');
  two.put('10', '判定割合（％）', share, '3 と同じ（議決権の無い株は無い）');
  two.put('18', '判定結果', family, family === 2 ? '10 が 50％を超えるので、同族会社（資本金 1 億円以下なので、特定同族会社ではない）' : '10 が 50％以下なので、非同族会社', family === 2 ? '同族会社' : '非同族会社');
  groups.forEach((g, n) => g.forEach((h) => two.rows.push({ no: '', label: `${n + 1} 番目　${h.name}`, a: null, b: null, c: h.shares, how: `グループ ${h.group}` })));

  // ==== 別表四 ====
  const four = page('4', '別表四（簡易様式）　所得の金額の計算', ['総額', '留保', '社外流出']);
  /** `keep` は留保、`out` は社外流出（その他）、`star` は課税外の収入（※） */
  const line = (no: string, label: string, n: number, where: 'keep' | 'out' | 'star', how: string) => four.cols(no, label, { a: n, b: where === 'keep' ? n : null, y: where === 'out' ? n : null, x: where === 'star' ? n : null }, [n, where === 'keep' ? n : null, where === 'out' ? n : where === 'star' ? `※${yen(n)}` : null], how);
  four.cols('1', '当期利益又は当期欠損の額', { a: i.net, b: i.net - i.dividend, c: i.dividend, y: null }, [i.net, i.net - i.dividend, i.dividend], '損益計算書の当期純利益。配当は社外流出');
  const two4 = cost.corporate + paid.corporate;
  const three4 = cost.prefecture + cost.city + paid.prefecture + paid.city;
  line('2', '損金経理をした法人税・地方法人税・防衛特別法人税', two4, 'keep', '別表五(二)の 5 の④＋⑤');
  line('3', '損金経理をした道府県民税及び市町村民税', three4, 'keep', '別表五(二)の 10 と 15 の④＋⑤');
  line('4', '損金経理をした納税充当金', i.reserve.added, 'keep', '決算で「未払法人税等」に立てた額');
  line('5', '損金経理をした附帯税・加算金・延滞金・過怠税', lateTotal, 'out', '「確かめること」の答え');
  line('7', '役員給与の損金不算入額', i.officerExcess, 'out', '決算の「役員の報酬」');
  line('8', '交際費等の損金不算入額', entOver, 'out', '別表十五の 5');
  const adds = addFixed;
  adds.forEach((e, n) => line(n === 0 ? '10' : '', e.label, e.amount, e.keep ? 'keep' : 'out', e.label === '仮払税金消却' ? '前の年度に戻ると計算した税金（未収に立てた分）を、戻す' : '「確かめること」の答え'));
  const keepAdd = two4 + three4 + i.reserve.added + sum(adds.filter((e) => e.keep).map((e) => e.amount));
  const outAdd = lateTotal + i.officerExcess + entOver + sum(adds.filter((e) => !e.keep).map((e) => e.amount));
  const total = (no: string, label: string, a: number, b: number, star: number, y: number, how: string) => four.cols(no, label, { a, b, x: star, y }, [a, b, star !== 0 ? `${yen(y)}　※${yen(star)}` : y], how);
  total('11', '加算の小計', sumAdd, keepAdd, 0, outAdd, '2 から 10 までの計');
  line('13', '納税充当金から支出した事業税等の金額', businessBefore, 'keep', '別表五(二)の 19 の③');
  line('18', '法人税等の中間納付額及び過誤納に係る還付金額', refundTax, 'keep', '前の年度に戻ると計算した法人税・住民税');
  line('19', '所得税額等及び欠損金の繰戻しによる還付金額等', o.incomeTaxRefund, 'star', '前の年度の別表一の 21 と、23・43・62 の外書き');
  s.subs.forEach((e, n) => line(n === 0 ? '21' : '', e.label, e.amount, e.keep ? 'keep' : 'out', /^仮払/.test(e.label) ? '中間に納めすぎて戻る税金。帳簿では未収に立ててある' : '「確かめること」の答え'));
  const keepSub = businessBefore + refundTax + sum(s.subs.filter((e) => e.keep).map((e) => e.amount));
  const outSub = sum(s.subs.filter((e) => !e.keep).map((e) => e.amount));
  total('22', '減算の小計', s.sumSub, keepSub, o.incomeTaxRefund, outSub, '13 から 21 までの計');
  const [kept, star, out] = [i.net - i.dividend + keepAdd - keepSub, -o.incomeTaxRefund, i.dividend + outAdd - outSub];
  total('23', '仮計', s.provisional, kept, star, out, '1 ＋ 11 − 22');
  total('26', '仮計', s.provisional, kept, star, out, '23 と同じ');
  line('27', '寄附金の損金不算入額', s.gift.over, 'out', '別表十四(二)の 26');
  line('29', '法人税額から控除される所得税額', withheld, 'out', '別表六(一)の 6 の③');
  const out2 = out + s.gift.over + withheld;
  for (const [no, label, how] of [['34', '合計', '26 ＋ 27 ＋ 29'], ['39', '差引計', '34 と同じ'], ['43', '差引計', '39 と同じ']] as const) total(no, label, s.beforeLoss, kept, star, out2, how);
  line('44', '欠損金等の当期控除額', x.used, 'star', '別表七(一)の 4 の計（引く）');
  for (const [no, label, how] of [['45', '総計', '43 − 44'], ['52', '所得金額又は欠損金額', '45 と同じ']] as const) total(no, label, x.income, kept, star - x.used, out2, how);

  // ==== 別表五(一) ====
  const five = page('5-1', '別表五(一)　利益積立金額及び資本金等の額の計算', ['期首', '減', '増', '翌期首']);
  const reserveLine = (no: string, label: string, a: number, b: number, c: number, how: string, minus = false, e: number | null = null): number => {
    const left = a - b + c + (e ?? 0);
    // 未納の税金の行は、様式が引く額として持つので、書く値は正の数のまま
    five.cols(no, label, { a, b, c, d: left, ...(e === null ? {} : { e }) }, minus ? [-a, -b, e === null ? -c : `中間 ${yen(-c)}／確定 ${yen(-e)}`, -left] : [a, b, c, left], how);
    return minus ? -left : left;
  };
  const book = (f: { open: number; close: number }) => [f.open, Math.max(0, f.open - f.close), Math.max(0, f.close - f.open)] as const;
  const opened: number[] = [];
  const closed: number[] = [];
  const add = (no: string, label: string, a: number, b: number, c: number, how: string) => { opened.push(a); closed.push(reserveLine(no, label, a, b, c, how)); };
  add('1', '利益準備金', ...book(i.legal), '貸借対照表');
  const map = new Map<string, ReserveRow>();
  const item = (label: string): ReserveRow => { const r = map.get(label) ?? { label, a: 0, b: 0, c: 0, d: 0 }; map.set(label, r); return r; };
  for (const f of i.funds) { const [a, b, c] = book(f); Object.assign(item(f.name), { a, b, c }); }
  for (const e of o.items) item(e.label).a += e.amount;
  if (assetBefore > 0) { const r = item('仮払税金'); r.a -= assetBefore; r.b -= assetBefore; }
  if (back + businessBack > 0) item('仮払税金').c -= back + businessBack;
  for (const e of fixed.filter((f) => f.keep)) { const r = item(e.label); if (e.sign === 'add') r.c += e.amount; else r.b += e.amount; }
  const items = [...map.values()].map((r) => ({ ...r, d: r.a - r.b + r.c }));
  items.forEach((r, n) => add(String(n + (i.funds.length > 0 ? 2 : 3)), r.label, r.a, r.b, r.c, r.label === '仮払税金' ? '戻る税金のうち、帳簿で未収に立てた額' : '前の年度の残りと、別表四の留保'));
  add('22', '未収還付法人税等', o.refund.corporate, o.refund.corporate, refund.corporate, '中間に納めすぎて戻る税金');
  add('23', '未収還付道府県民税', o.refund.prefecture, o.refund.prefecture, refund.prefecture, '同じ');
  add('24', '未収還付市町村民税', o.refund.city, o.refund.city, refund.city, '同じ');
  add('25', '繰越損益金', i.retained.open, i.retained.open, i.retained.close, '貸借対照表の繰越利益剰余金');
  add('26', '納税充当金', i.reserve.open, i.reserve.paid, i.reserve.added, '貸借対照表の未払法人税等');
  const taxLine = (no: string, label: string, k: 'corporate' | 'prefecture' | 'city') => { opened.push(-o.unpaid[k]); closed.push(reserveLine(no, label, o.unpaid[k], o.unpaid[k] + paid[k], paid[k], '別表五(二)', true, unpaid[k])); };
  taxLine('27', '未納法人税・未納地方法人税・未納防衛特別法人税', 'corporate');
  taxLine('29', '未納道府県民税', 'prefecture');
  taxLine('30', '未納市町村民税', 'city');
  const [open31, close31] = [sum(opened), sum(closed)];
  const down31 = i.legal.open - Math.min(i.legal.open, i.legal.close) + sum(items.map((r) => r.b)) + refundTax + i.retained.open + i.reserve.paid - (['corporate', 'prefecture', 'city'] as const).reduce((n, k) => n + o.unpaid[k] + paid[k], 0);
  five.cols('31', '差引合計額', { a: open31, b: down31, c: close31 - open31 + down31, d: close31 }, [open31, down31, close31 - open31 + down31, close31], '1 から 30 までの計');
  const stock = (no: string, label: string, f: { open: number; close: number }) => { const [a, b, c] = book(f); five.cols(no, label, { a, b, c, d: f.close }, [a, b, c, f.close], '貸借対照表'); };
  stock('32', '資本金', i.capital);
  stock('33', '資本準備金', i.surplus);
  stock('36', '資本金等の額の差引合計額', { open: i.capital.open + i.surplus.open, close: i.capital.close + i.surplus.close });

  // ==== 別表五(二) ====
  const pay52 = page('5-2', '別表五(二)　租税公課の納付状況', ['期首の未納', '当期の発生', '充当金から', '仮払で', '損金で', '期末の未納']);
  const taxPaid = (no: string, label: string, v: { 1?: number; 2?: number; 3?: number; 4?: number; 5?: number; 6?: number; '6x'?: number }, how: string) => {
    const cell = (k: 1 | 2 | 3 | 4 | 5 | 6) => v[k] ?? null;
    pay52.cols(no, label, Object.fromEntries(Object.entries(v)), [cell(1), cell(2), cell(3), cell(4), cell(5), v['6x'] ? `${yen(v[6] ?? 0)}　外 ${yen(v['6x'])}` : cell(6)], how);
  };
  const block = (k: 'corporate' | 'prefecture' | 'city', label: string, [prev, mid, last, all]: [string, string, string, string]) => {
    const [u, p, r, f] = [o.unpaid[k], paid[k], refund[k], unpaid[k]];
    const [three, five5] = i.paidAsCost ? [0, u] : [u, 0];
    taxPaid(prev, `${label}　前の年度`, { 1: u, 3: three, 5: five5, 6: 0 }, '前の年度の申告書');
    taxPaid(mid, `${label}　中間`, { 2: p, 3: 0, 4: r, 5: p - r, 6: 0 }, '「確かめること」の答え');
    taxPaid(last, `${label}　確定`, { 2: f - r, 6: f, ...(r > 0 ? { '6x': -r } : {}) }, k === 'corporate' ? '別表一の 15 ＋ 40 ＋ 次葉一の 59' : '地方税の計算');
    taxPaid(all, `${label}　計`, { 1: u, 2: p + f - r, 3: three, 4: r, 5: five5 + p - r, 6: f, ...(r > 0 ? { '6x': -r } : {}) }, '縦の計');
  };
  block('corporate', '法人税等', ['1', '3', '4', '5']);
  block('prefecture', '道府県民税', ['6', '8', '9', '10']);
  block('city', '市町村民税', ['11', '13', '14', '15']);
  const bu = o.unpaid.business;
  const [b3, b5] = i.paidAsCost ? [0, bu] : [bu, 0];
  taxPaid('16', '事業税等　前の年度', { 1: 0, 2: bu, 3: b3, 4: 0, 5: b5, 6: 0 }, '前の年度の確定申告の分は、この年度に発生する');
  taxPaid('18', '事業税等　中間', { 2: m.business, 3: 0, 4: refund.business, 5: m.business - refund.business, 6: 0 }, '「確かめること」の答え');
  taxPaid('19', '事業税等　計', { 1: 0, 2: bu + m.business, 3: b3, 4: refund.business, 5: b5 + m.business - refund.business, 6: 0 }, '縦の計');
  const single = (no: string, label: string, n: number) => taxPaid(no, label, { 2: n, 5: n, 6: 0 }, '「確かめること」の答え');
  single('24', '加算税・加算金', i.late.additional);
  single('25', '延滞税', i.late.overdue);
  single('26', '延滞金（延納分を除く）', i.late.localOverdue);
  single('27', '過怠税', i.late.stamp);
  if (withheld > 0) single('28', '源泉所得税', withheld);
  const reserve = page('5-2b', '別表五(二)　納税充当金の計算');
  const fromReserve = i.paidAsCost ? 0 : o.unpaid.corporate + o.unpaid.prefecture + o.unpaid.city;
  const reserveEnd = i.reserve.open + i.reserve.added - i.reserve.paid;
  reserve.put('30', '期首納税充当金', i.reserve.open, '年度の始めの「未払法人税等」');
  reserve.put('31', '損金経理をした納税充当金', i.reserve.added, '別表四の 4');
  reserve.put('33', '繰入額の計', i.reserve.added, '31 と同じ');
  reserve.put('34', '取崩額　法人税額等', fromReserve, '5・10・15 の③の計');
  reserve.put('35', '取崩額　事業税及び特別法人事業税', b3, '19 の③');
  reserve.put('40', '取崩額の計', fromReserve + b3, '34 ＋ 35');
  reserve.put('41', '期末納税充当金', reserveEnd, '30 ＋ 33 − 40');

  // ==== 別表六(一)・七(一)・十四(二)・十五 ====
  if (withheld > 0) {
    const six = page('6-1', '別表六(一)　所得税額の控除', ['収入金額', '所得税額', '控除を受ける額']);
    const w = [i.withheld.income, withheld, withheld];
    six.cols('1', '預貯金の利子など', { a: w[0]!, b: withheld, c: withheld }, w, '「確かめること」の答え');
    six.cols('6', '計', { a: w[0]!, b: withheld, c: withheld }, w, '1 と同じ');
  }
  const wage = i.wages ? wageCredit(i.wages, t.gross) : null;
  const carriedWages = i.wages ? usableWages(i.wages.carried, i.from) : [];
  const withWage = !!wage && !wage.stop && (wage.limit > 0 || carriedWages.length > 0);
  const equipment = i.equipment ? equipmentCredit(i.equipment, t.gross) : null;
  if (withWage || equipment) creditSheets(page, i, t.gross, withWage ? wage : null, equipment, carriedWages);
  if (equipment) equipmentSheets(page, i.equipment!, equipment, t.gross);
  if (withWage) wageSheets(page, i, wage, t.gross, carriedWages);
  if (x.lossRows.length > 0 || current > 0) {
    const seven = page('7-1', '別表七(一)　欠損金の損金算入等', ['3 控除未済欠損金額', '4 当期控除額', '5 翌期繰越額']);
    const basis = Math.max(0, s.beforeLoss);
    seven.cols('1', '控除前所得金額', { a: basis }, [basis, null, null], '別表四の 43 の①');
    seven.cols('2', '損金算入限度額（100％）', { a: basis }, [basis, null, null], '中小法人は、所得の全額まで');
    for (const r of x.lossRows) seven.rows.push({ no: '', label: `${r.from} から ${r.to}`, a: null, b: null, c: null, how: '古い順に引く', cells: [r.left, r.used, r.first ? null : r.next] });
    const t3 = sum(x.lossRows.map((r) => r.left));
    seven.cols('', '計', { a: t3, b: x.used, c: sum(x.lossRows.map((r) => r.next)) }, [t3, x.used, sum(x.lossRows.map((r) => r.next))], '縦の計', 'sum');
    seven.cols('', '当期分の青色欠損金額', { a: current, c: current - (cb?.used ?? 0) }, [current, null, current - (cb?.used ?? 0)], '別表四の 52 の①が赤字のとき', 'now');
    if (cb) seven.cols('', '欠損金の繰戻し額', { b: cb.used }, [null, cb.used, null], '還付請求書の 2。法人税では繰り越せない', 'now');
    seven.cols('', '合計', { c: lossNext }, [null, null, lossNext], '翌期に繰り越す額', 'all');
  }
  if (i.fund > 0) {
    const ten = page('10-8', '別表十(八)　特定の基金に対する負担金等の損金算入');
    ten.put('23', '基金に係る法人名', 0, '法律で決まっている名前', FUND.owner);
    ten.put('24', '基金の名称', 0, '同じ', FUND.name);
    ten.put('26', '当期に支出した負担金等の額', i.fund, '「確かめること」の答え');
    ten.put('27', '同上のうち損金の額に算入した金額', i.fund, '26 と同じ（払った年度の費用にした）');
  }
  const g = s.gift;
  if (g.total > 0) {
    const p = page('14-2', '別表十四(二)　寄附金の損金算入');
    const r = (no: string, label: string, n: number, how: string) => p.put(no, label, n, how);
    r('1', '指定寄附金等の金額', g.designated, '寄附の一覧');
    r('2', '特定公益増進法人等に対する寄附金額', g.special, '寄附の一覧');
    r('4', 'その他の寄附金額', g.other, '寄附の一覧');
    r('5', '計', g.total, '1 ＋ 2 ＋ 4');
    r('7', '計', g.total, '5 と同じ');
    r('8', '所得金額仮計', s.provisional, '別表四の 26 の①');
    r('9', '寄附金支出前所得金額', g.income, '7 ＋ 8（マイナスなら 0）');
    r('10', '同上の 2.5％相当額', g.i10, '9 × 2.5%');
    r('11', '期末の資本金と資本準備金の合計額', capitalBase, '貸借対照表');
    r('12', '同上の月数換算額', g.byMonths, `11 × ${i.months}/12`);
    r('13', '同上の 2.5／1,000 相当額', g.c13, '12 × 0.25%');
    r('14', '一般寄附金の損金算入限度額', g.general, '（10 ＋ 13）÷ 4');
    r('15', '寄附金支出前所得金額の 6.25％相当額', g.i15, '9 × 6.25%');
    r('16', '月数換算額の 3.75／1,000 相当額', g.c16, '12 × 0.375%');
    r('17', '特別損金算入限度額', g.extra, '（15 ＋ 16）÷ 2');
    r('18', '特定公益増進法人等に対する寄附金の損金算入額', g.specialOk, '2 と 17 の少ないほう');
    r('20', '指定寄附金等の金額', g.designated, '1 と同じ');
    r('22', '国外関連者などへの寄附を除いた額', g.total, '5 と同じ');
    r('23', '同上のうち損金の額に算入されない金額', g.over, '22 − 14 − 18 − 20（マイナスなら 0）');
    r('26', '損金不算入額の計', g.over, '23 と同じ');
  }
  if (spent.length > 0) {
    const p = page('15', '別表十五　交際費等の損金算入');
    p.put('1', '支出交際費等の額', entTotal, '8 の計');
    p.put('2', '接待飲食費の 50％', 0, '3 のほうが多く引けるので、使わない');
    p.put('3', '定額控除限度額', entLimit, `1 と 800 万円 × ${i.months}/12 の少ないほう`);
    p.put('4', '損金算入限度額', entLimit, '3 と同じ');
    p.put('5', '損金不算入額', entOver, '1 − 4');
    p.put('6', '支出額の計', sum(spent.map((e) => e.amount)), spent.map((e) => `${e.name} ${yen(e.amount)}`).join('・'));
    p.put('7', '控除額の計', sum(spent.map((e) => e.small)), '1 人 1 万円以下の飲食費');
    p.put('8', '差引交際費等の額', entTotal, '6 − 7');
  }
  sheets.push(...i.assets.sheets);
  Object.assign(boxes, i.assets.boxes);
  if (i.assets.specials.length > 0) {
    const p = page('S', '特別償却の付表', ['取得価額', '普通償却限度額', '特別償却限度額']);
    for (const x of i.assets.specials) p.rows.push({ no: '', label: x.asset.name, a: null, b: null, c: null, how: x.asset.incentive.law === 'invest' ? '第 42 条の 6 第 1 項。取得価額 × 30%' : '第 42 条の 12 の 4 第 1 項。取得価額 − 普通償却限度額', cells: [x.asset.cost, x.ordinary, x.limit] });
  }

  // ==== 欠損金の繰戻しによる還付請求書（申告書とは別に出す） ====
  if (cb) {
    const p = page('R', '欠損金の繰戻しによる還付請求書');
    p.put('1', '欠損金額', cb.loss, '別表一の 1');
    p.put('2', '同上のうち還付所得事業年度に繰り戻す欠損金額', cb.used, '1 と 5 の少ないほうまで');
    p.put('3', `還付所得事業年度（${cb.from} から ${cb.to}）の所得金額`, cb.income, '前の年度の別表一の 1');
    p.put('5', '差引所得金額', cb.income, '3 − 4（前に戻した分は無い）');
    p.put('6', '納付の確定した法人税額', cb.tax, '前の年度の別表一の 13');
    p.put('8', '控除税額', cb.withheld, '前の年度の別表一の 12');
    p.put('12', '法人税額', cb.paid, '6 ＋ 8');
    p.put('14', '差引法人税額', cb.paid, '12 − 13（前に戻った分は無い）');
    p.put('15', '還付金額', cb.refund, '14 × 2 ÷ 5（1 円未満切り捨て）');
  }

  // ==== 適用額明細書 ====
  const special = page('T', '適用額明細書');
  if (t.low > 0) special.put('00380', '中小企業者等の法人税率の特例（第 42 条の 3 の 2）', t.low, '次葉二の 74');
  if (i.assets.small > 0) special.put('00277', '少額減価償却資産の特例（第 67 条の 5）', i.assets.small, '別表十六(七)の 8');
  if (equipment && equipment.invest.used > 0) special.put('00043', '中小企業投資促進税制の税額控除（第 42 条の 6 第 2 項）', equipment.invest.used, '別表六(十五)の 16');
  if (equipment && equipment.invest.carriedUsed > 0) special.put('00044', '中小企業投資促進税制の控除の繰り越し（第 42 条の 6 第 3 項）', equipment.invest.carriedUsed, '別表六(十五)の 21');
  for (const x of specialCodes(i.assets.specials)) special.put(x.code, x.label, x.amount, '別表十六の特別償却限度額の計');
  if (equipment) for (const x of creditCodes(i.equipment!, equipment)) special.put(x.code, '経営強化税制の税額控除（第 42 条の 12 の 4 第 2 項）', x.amount, '別表六(二十三)の 20');
  if (equipment && equipment.strengthen.carriedUsed > 0) special.put('00604', '経営強化税制の控除の繰り越し（第 42 条の 12 の 4 第 3 項）', equipment.strengthen.carriedUsed, '別表六(二十三)の 25');
  if (withWage && wage.used > 0) special.put('00701', i.from < NEW_WAGE ? '賃上げの税額控除（旧第 42 条の 12 の 5 第 3 項）' : '賃上げの税額控除（第 42 条の 12 の 5 第 2 項）', wage.used, '別表六(二十四)の 45');
  if (withWage && wage.carriedUsed > 0) special.put('00702', i.from < NEW_WAGE ? '賃上げの控除の繰り越し（旧第 42 条の 12 の 5 第 4 項）' : '賃上げの控除の繰り越し（第 42 条の 12 の 5 第 3 項）', wage.carriedUsed, '別表六(二十四)の 50');
  if (i.fund > 0) special.put('00374', '経営セーフティ共済の掛金（第 66 条の 11 第 1 項）', i.fund, '別表十(八)の 27');
  const npo = Math.min(sum(i.donations.filter((e) => e.kind === 'npo').map((e) => e.amount)), g.specialOk);
  if (npo > 0) special.put('00394', '認定 NPO 法人等に対する寄附金の特例（第 66 条の 11 の 3）', sum(i.donations.filter((e) => e.kind === 'npo').map((e) => e.amount)), '別表十四(二)の 44 のうちの額');
  if (special.rows.length === 0) sheets.splice(sheets.findIndex((q) => q.id === 'T'), 1);

  // ---- 検算（別表四と別表五(一)） ----
  const problems: string[] = [];
  const accrued = (['corporate', 'prefecture', 'city'] as const).reduce((n, k) => n + paid[k] + unpaid[k] - refund[k], 0);
  if (open31 + kept - accrued !== close31) problems.push(`別表四と別表五(一)の検算が ${yen(close31 - open31 - kept + accrued)} 円合いません`);
  if (i.reserve.paid !== fromReserve + b3) problems.push(`「未払法人税等」から納めた額（${yen(i.reserve.paid)} 円）と、前の年度のまだ納めていない税金（${yen(fromReserve + b3)} 円）が違います`);
  const corporate = { corporate: due.national - m.national - (withheld - x.credit), local: due.local - m.local, defense: due.defense - m.defense };
  return {
    boxes, sheets, total: { ...corporate, sum: corporate.corporate + corporate.local + corporate.defense }, problem: problems.join('。'), adds, subs: s.subs, items, lossRows: x.lossRows, groups, family, wage: withWage ? wage : null, equipment, loss: current, carryback: cb,
    carry: { unpaid, refund, incomeTaxRefund: withheld - x.credit + (cb ? cb.refund + cb.local + cb.defense : 0), items: items.filter((r) => r.d !== 0 && r.label !== '仮払税金' && !i.funds.some((f) => f.name === r.label)).map((r) => ({ label: r.label, amount: r.d })) },
    losses: [
      ...carryLosses(usable, (l) => x.lossRows.find((r) => r.from === l.from)?.next ?? 0, s.beforeLoss, t.corporate, (l) => lossAge(l.from, i.from) === 'first'),
      ...(current > 0 ? [{ from: i.from, to: i.to, amount: current - (cb?.used ?? 0), ...(cb ? { local: current, back: cb.refund } : {}) }] : []),
    ],
  };
}
