/**
 * @file 「消費税の還付申告に関する明細書」（仕様書 第58.30.12節）の中身を、帳簿から作る。
 *
 * 仕入れの税額が多くて戻る、原則課税の申告に付ける。書く件数・まとめ方・単位は、国税庁の「記載要領」に従う（法人は千円、個人は円）。
 * **AI は使わない。** 帳簿に無いもの（税関・通関業者・分からない住所）は推測で埋めず、空けて知らせる。
 */

import {
  DEFAULT_CT_REFUND, bkNamed, type AccountingSettings, type BkAccount, type BkCtRefund, type BkEntry, type BkLine, type BkRefundParty, type BkReturnSheet,
} from '@m2office/shared';
import { bookLines, isExcluded } from '../calc.js';
import { obj, str } from './common.js';
import { partyId } from './corporate-details.js';
import type { Boxes } from './consumption.js';

/** 取引の 1 行。`on` が `null` なら、期間の分をまとめた「継続」。 */
export interface RefundRow { what: string; on: string | null; amount: number; party: string; address: string; number: string }
/** 仕入れの明細の 1 行（円）。 */
interface Cost { book: number; taxed: number }
type CostKind = 'goods' | 'sga' | 'other' | 'rest' | 'fixed' | 'deferred' | 'misc';

/** 明細書の中身。額はすべて円で持ち、書くときに単位を直す。 */
export interface RefundForm {
  sole: boolean;
  /** 税抜きで記帳しているか */
  excluded: boolean;
  reasons: { export: boolean; invest: boolean; other: string };
  sales: RefundRow[];
  exports: RefundRow[];
  stock: RefundRow[];
  assets: RefundRow[];
  costs: Record<CostKind, Cost>;
  /** 付表2-3 の ⑰ */
  tax: number;
  answers: BkCtRefund;
  /** 住所か登録番号を入れられる相手 */
  parties: BkRefundParty[];
  notes: string[];
}

/** 1 件か 1 相手の、書き始める額（税抜き）。 */
const LEAST = 1_000_000;
const RETURNED = /値引|返品|割戻|割り戻し|返還|戻し|戻り|リベート/;
const STOCK = /商品|製品|仕掛|原材料|材料|貯蔵|棚卸|未成工事支出/;
const DEFERRED = /創立費|開業費|開発費|株式交付費|社債発行費|繰延資産/;
/** 取得価額に入れない、有価証券や預け金の科目（課税の行だけは「その他」に入れる）。 */
const NOT_ASSET = /有価証券|出資金|投資|敷金|保証金|差入|貸付|長期前払|積立|繰延税金/;
const yen = (n: number) => `${n.toLocaleString('ja-JP')} 円`;
const clip = (s: string, n: number) => [...s.trim()].slice(0, n).join('');

/** 会社の答えを、読める形だけ受け取って重ねる。 */
export function mergeRefund(cur: BkCtRefund | undefined, p: Record<string, unknown>): BkCtRefund {
  const next = structuredClone({ ...DEFAULT_CT_REFUND, ...cur });
  for (const k of ['export', 'invest'] as const) if (Object.hasOwn(p, k)) next[k] = typeof p[k] === 'boolean' ? p[k] : null;
  if (Object.hasOwn(p, 'other')) next.other = p['other'] === null ? null : str(p['other'], 60);
  for (const [k, max] of [['note', 200], ['customs', 20], ['broker', 30], ['brokerAddress', 60]] as const) if (Object.hasOwn(p, k)) next[k] = str(p[k], max);
  for (const [k, v] of Object.entries(obj(p['parties'])).slice(0, 40)) {
    const id = partyId(k);
    if (!id) continue;
    const x = obj(v);
    const number = str(x['number'], 20).normalize('NFKC').replace(/\D/g, '');
    next.parties[id] = { ...next.parties[id], ...(Object.hasOwn(x, 'address') ? { address: str(x['address'], 100) } : {}), ...(Object.hasOwn(x, 'number') ? { number: number.length === 13 ? number : '' } : {}) };
  }
  return next;
}

/** 明細書を作る。控除不足還付税額（付表1-3 の ⑧）が無ければ `null`。 */
export function refundForm(i: {
  entries: BkEntry[]; accounts: BkAccount[]; settings: Pick<AccountingSettings, 'taxpayer' | 'taxMethod'>; boxes: Boxes; sole: boolean;
  known: ReadonlyMap<string, { address?: string; number?: string }>; answers?: BkCtRefund | undefined;
}): RefundForm | null {
  const at = (k: string) => i.boxes[k] ?? 0;
  const back = at('1-3:8C');
  if (back <= 0) return null;
  const a = { ...DEFAULT_CT_REFUND, ...i.answers };
  const byId = new Map(i.accounts.map((x) => [x.id, x]));
  const costs = Object.fromEntries((['goods', 'sga', 'other', 'rest', 'fixed', 'deferred', 'misc'] satisfies CostKind[]).map((k) => [k, { book: 0, taxed: 0 }])) as Record<CostKind, Cost>;
  const isStock = (x: BkAccount | undefined) => !!x && x.section === 'current-asset' && bkNamed(x, STOCK);
  const kindOf = (x: BkAccount | undefined): CostKind => {
    if (!x) return 'rest';
    if (x.section === 'cogs' || isStock(x)) return 'goods';
    if (x.section === 'sga') return 'sga';
    if (x.section === 'other-expense') return 'other';
    if (x.section === 'fixed-asset') return bkNamed(x, DEFERRED) ? 'deferred' : bkNamed(x, NOT_ASSET) ? 'misc' : 'fixed';
    return 'rest';
  };
  const taxedLine = (l: BkLine) => l.tax.kind === 'purchase' && l.tax.deduct > 0;

  // 相手ごとの取引。経費の精算と給与の相手は従業員なので、取引先として書かない
  interface Deal { what: string; top: number; amount: number; net: number; dates: Set<string>; first: string; party: string }
  const groups = { sales: new Map<string, Deal>(), exports: new Map<string, Deal>(), stock: new Map<string, Deal>() };
  const assets: (RefundRow & { net: number })[] = [];
  let nameless = 0;
  let assetTax = 0;
  const wordOf = (e: BkEntry, x: BkAccount | undefined) => {
    const memo = e.source === 'invoice' ? e.memo.replace(/^請求書\s*[\w-]*\s*(（第 \d+ 版）)?\s*/, '') : e.source === 'voucher' || e.source === 'manual' ? e.memo : '';
    return clip(memo || x?.name || '', 40);
  };
  const deal = (map: Map<string, Deal>, key: string, e: BkEntry, what: string, amount: number, net: number) => {
    const d = map.get(key) ?? { what, top: 0, amount: 0, net: 0, dates: new Set<string>(), first: e.date, party: e.party.trim() };
    if (net > d.top) { d.top = net; d.what = what; }
    d.amount += amount; d.net += net; d.dates.add(e.id);
    map.set(key, d);
  };
  for (const e of i.entries) {
    const stocky = e.lines.some((l) => isStock(byId.get(l.accountId)));
    const person = e.source === 'expense' || e.source === 'payroll';
    let bought = 0;
    for (const { line: l, ...b } of bookLines(e.lines, i.settings, i.accounts)) {
      // 税抜きで記帳する会社の、仮払・仮受の消費税の行は数えない
      if (b.accountId !== l.accountId) continue;
      const x = byId.get(l.accountId);
      const debit = b.side === 'debit' ? b.amount : -b.amount;
      const net = Math.round((Math.abs(l.amount) * 100) / (100 + l.tax.rate)) * (l.side === 'debit' ? 1 : -1);
      if (taxedLine(l)) {
        const kind = kindOf(x);
        costs[kind].book += debit;
        costs[kind].taxed += debit;
        const asset = kind === 'fixed' || kind === 'deferred' || kind === 'misc';
        // 控除した国の消費税（税率の 78/100）。理由を決めるための目安で、申告の額には使わない
        if (asset) assetTax += Math.floor((l.amount * l.tax.rate * 0.78 * l.tax.deduct) / (100 + l.tax.rate) / 100) * (l.side === 'debit' ? 1 : -1);
        if (asset && net >= LEAST) assets.push({ what: x?.name ?? '', on: e.date, amount: debit, net, party: person ? '' : e.party.trim(), address: '', number: '' });
        else if (!asset && !person && e.party.trim()) deal(groups.stock, partyId(e.party), e, wordOf(e, x), debit, net);
      } else if (l.tax.kind === 'sales') {
        const bad = l.accountId === 'bad-debt' || (!!x && bkNamed(x, /貸倒/));
        const sign = bad || (net > 0 && !!x && bkNamed(x, RETURNED)) ? 1 : -1;
        const label = bad ? '貸倒れ' : sign === 1 ? '対価の返還' : '';
        if (e.party.trim() && !person) deal(groups.sales, `${label}|${partyId(e.party)}`, e, label || wordOf(e, x), debit * sign, net * sign);
        else if (!label) nameless += debit * sign;
      } else if (l.tax.kind === 'sales-export') { if (e.party.trim()) deal(groups.exports, partyId(e.party), e, wordOf(e, x), -debit, -net); }
      // 科目どうしの振り替え（建設仮勘定から建物など）は、仕訳の中で打ち消し合う。売った分と償却は、取得に入れない
      else if (x?.section === 'fixed-asset') { if (e.source !== 'closing' && !bkNamed(x, NOT_ASSET)) bought += debit; }
      else if (x && ['cogs', 'sga', 'other-expense', 'special-loss'].includes(x.section) && !(x.section === 'cogs' && (stocky || bkNamed(x, /棚卸/)))) costs[kindOf(x)].book += debit;
    }
    if (bought > 0) costs.fixed.book += bought;
  }

  const most = i.sole ? 5 : 10;
  const told = (party: string) => {
    const id = partyId(party);
    const k = i.known.get(id);
    return { address: a.parties[id]?.address || k?.address || '', number: a.parties[id]?.number || (k?.number ?? '').replace(/\D/g, '') };
  };
  const pick = (map: Map<string, Deal>, n: number, least: number): RefundRow[] => [...map.values()].filter((d) => d.net >= least && d.amount > 0).sort((x, y) => y.amount - x.amount).slice(0, n)
    .map((d) => ({ what: d.what, on: d.dates.size === 1 ? d.first : null, amount: d.amount, party: d.party, ...told(d.party) }));
  const [sales, exports, stock] = [pick(groups.sales, most, LEAST), pick(groups.exports, most, 1), pick(groups.stock, 5, LEAST)];
  const bigAssets = assets.sort((x, y) => y.amount - x.amount).slice(0, most).map(({ net: _, ...r }) => ({ ...r, ...told(r.party) }));

  // 主な理由: それだけで、戻る額の半分以上になるもの。税率の差が理由の会社は「その他」に書く
  const main = (tax: number) => tax > 0 && tax * 2 >= back;
  const byExport = main(Math.floor(at('h:export') * 0.078));
  const byInvest = main(assetTax);
  const auto = main(Math.floor((at('1-3:1-1Y') * 546) / 10_000)) ? '食料品の売上の税率が 1% で、仕入れや経費の税率 10% より低いため'
    : byExport || byInvest ? '' : '仕入れと経費の消費税額が、売上の消費税額を上回ったため';
  const parties = new Map<string, BkRefundParty>();
  for (const [list, both] of [[sales, false], [exports, false], [stock, true], [bigAssets, true]] as const) for (const r of list) {
    if (!r.party) continue;
    const id = partyId(r.party);
    // 仕入れの相手は、登録番号があれば住所を省ける
    parties.set(id, { id, name: r.party, address: r.address, number: r.number, buys: both || (parties.get(id)?.buys ?? false), needs: (parties.get(id)?.needs ?? false) || (!r.address && !(both && r.number)) });
  }
  const needs = [...parties.values()].filter((p) => p.needs).length;
  const bare = bigAssets.filter((r) => !r.party).length;
  return {
    sole: i.sole, excluded: isExcluded(i.settings), reasons: { export: a.export ?? byExport, invest: a.invest ?? byInvest, other: a.other ?? auto }, sales, exports, stock, assets: bigAssets, costs, tax: at('2-3:17C'), answers: a, parties: [...parties.values()],
    notes: [
      ...(needs > 0 ? [`還付の明細書に、住所の分からない相手が ${needs} 件あります。下の「還付の明細書」に入れてください`] : []),
      ...(bare > 0 ? [`相手の名前の無い固定資産が ${bare} 件あります。仕訳に相手の名前を入れてください`] : []),
      ...(nameless >= LEAST ? [`相手の名前の無い課税売上 ${yen(nameless)}は、還付の明細書の「主な課税資産の譲渡等」に載せていません。1 件か 1 つの相手で 100 万円以上のものがあれば、仕訳に相手の名前を入れてください`] : []),
      ...(exports.length > 0 && !a.customs ? ['輸出で使った税関の名前を、下の「還付の明細書」に入れてください。サービスの輸出など、税関を通さないものは空けたままで構いません'] : []),
    ],
  };
}

/** 画面と控えに出す、明細書の表。 */
export function refundSheets(f: RefundForm): BkReturnSheet[] {
  const unit = (n: number) => (f.sole ? n : Math.trunc(n / 1000));
  const label = `（${f.sole ? '円' : '千円'}・${f.excluded ? '税抜き' : '税込み'}）`;
  const how = '';
  const head = '還付の明細書';
  const deals = (id: string, title: string, rows: RefundRow[], number: boolean): BkReturnSheet[] => (rows.length === 0 ? [] : [{
    id, title: `${head}　${title}${label}`, split: false, cols: ['相手', '年月日', ...(number ? ['登録番号'] : []), '所在地', '額'],
    rows: rows.map((r, n) => ({ no: String(n + 1), label: r.what, a: null, b: null, c: null, how, cells: [r.party, r.on ?? '継続', ...(number ? [r.number] : []), r.address, unit(r.amount)] })),
  }]);
  const lines = costRows(f);
  return [
    { id: 'R:reason', title: `${head}　還付申告となった主な理由`, split: false, cols: ['内容'], rows: [
      { no: '1', label: '輸出等の免税取引の割合が高い', a: null, b: null, c: null, how, cells: [f.reasons.export ? '該当' : ''] }, { no: '2', label: '設備投資', a: null, b: null, c: null, how, cells: [f.reasons.invest ? '該当' : ''] },
      { no: '3', label: 'その他', a: null, b: null, c: null, how, cells: [f.reasons.other] }, ...(f.answers.note ? [{ no: '', label: '特殊事情', a: null, b: null, c: null, how, cells: [f.answers.note] }] : []),
    ] },
    ...deals('R:sales', '主な課税資産の譲渡等', f.sales, false), ...deals('R:exports', '主な輸出取引等の明細', f.exports, false),
    { id: 'R:costs', title: `${head}　仕入金額等の明細${label}`, split: false, cols: ['決算額', '課税仕入れにならないもの', '課税仕入高'], rows: [
      ...lines.map((r) => ({ no: r.no, label: r.label, a: null, b: null, c: null, how, cells: [r.book, r.off, r.taxed] })),
      { no: f.sole ? '13' : '10', label: '課税仕入れ等の税額の合計額', a: null, b: null, c: null, how, cells: [null, null, unit(f.tax)] },
    ] },
    ...deals('R:stock', '主な棚卸資産・原材料等の取得', f.stock, true), ...deals('R:assets', '主な固定資産等の取得', f.assets, true),
  ];
}

/** 仕入れの明細の行（様式の単位に直した額）。小計は、単位に直した額から足す（e-Tax の仕様の計算と同じ順）。 */
export function costRows(f: RefundForm): { id: string; no: string; label: string; book: number; off: number; taxed: number }[] {
  const unit = (n: number) => (f.sole ? n : Math.trunc(n / 1000));
  const row = (id: string, no: string, label: string, ...kinds: CostKind[]) => {
    const book = unit(kinds.reduce((n, k) => n + f.costs[k].book, 0));
    const off = unit(kinds.reduce((n, k) => n + f.costs[k].book - f.costs[k].taxed, 0));
    return { id, no, label, book, off, taxed: book - off };
  };
  const add = (id: string, no: string, label: string, list: ReturnType<typeof row>[]) => list.reduce((s, r) => ({ ...s, book: s.book + r.book, off: s.off + r.off, taxed: s.taxed + r.taxed }), { id, no, label, book: 0, off: 0, taxed: 0 });
  if (f.sole) {
    const list = [row('goods', '1', '仕入金額', 'goods'), row('sga', '2', '必要経費', 'sga', 'other', 'rest'), row('fixed', '3', '固定資産等の取得価額', 'fixed', 'deferred', 'misc')];
    return [...list, add('sum', '4', '小計', list)];
  }
  const cost = [row('goods', '1', '商品仕入高等', 'goods'), row('sga', '2', '販売費・一般管理費', 'sga'), row('other', '3', '営業外費用', 'other'), row('rest', '4', 'その他', 'rest')];
  const asset = [row('fixed', '6', '固定資産', 'fixed'), row('deferred', '7', '繰延資産', 'deferred'), row('misc', '8', 'その他の資産', 'misc')];
  return [...cost, add('sum', '5', '小計', cost), ...asset, add('assets', '9', '資産の小計', asset)];
}
