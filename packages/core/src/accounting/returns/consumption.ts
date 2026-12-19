/**
 * @file 消費税と地方消費税の確定申告書の計算（仕様書 第58.19.1節）。原則課税（付表1-3・2-3）と簡易課税（付表4-3・5-3）。
 *
 * 国税庁の「申告書の書き方」（法人用）の順に、欄ごとに 1 円未満を切り捨てて計算する。書き方の設例と 1 円まで同じになることを、自動テストで確かめている。
 * 対応しているのは、税率が 6.24%（軽減 8%）と 7.8%（標準 10%）だけの課税期間。**当てはまらないときは、額を出さずに呼ぶ側で止める。**
 */

import { BK_SIMPLE_KINDS, type BkReturnRow, type BkReturnSheet } from '@m2office/shared';

/** 税率ごとの税込の額。A は軽減（8%）、B は標準（10%）。 */
export interface Pair { a: number; b: number }
/** 何も無い額。 */
export const ZERO: Pair = { a: 0, b: 0 };

/** 計算のもと。額はすべて税込の円（免税と非課税の売上は、そのままの額）。 */
export interface CtInput {
  rule: 'general' | 'simple';
  /** 課税売上（返還を引く前） */
  sales: Pair;
  /** 売上の値引き・返品・割戻し */
  returns: Pair;
  badDebts: Pair;
  exportSales: number;
  exemptSales: number;
  /** 適格請求書のある仕入れと、その値引きなど */
  purchases: Pair;
  purchaseReturns: Pair;
  /** 適格請求書の無い仕入れの経過措置（控除できる割合ごと） */
  transitional: { percent: number; amount: Pair; returns: Pair }[];
  /** 簡易課税の、事業の種類ごとの売上 */
  kinds: { kind: number; sales: Pair; returns: Pair }[];
  /** 中間に納めた額（100 円未満は無い） */
  interim: { national: number; local: number };
  /** 基準期間の課税売上高。無ければ `null` */
  baseSales: number | null;
}

/** 欄の値。鍵は「付表:欄の番号と列」（`1-3:5-1A` など）。 */
export type Boxes = Record<string, number>;

/** 計算の結果。 */
export interface CtResult {
  boxes: Boxes;
  sheets: BkReturnSheet[];
  /** 中間の納付を引く前の、年の税額（マイナスは戻る額） */
  year: number;
  total: { national: number; local: number; sum: number };
}

/** `x × n ÷ d` の 1 円未満を切り捨てる。`x` が 0 以上のときだけ使う。 */
export const part = (x: number, n: number, d: number): number => Number((BigInt(x) * BigInt(n)) / BigInt(d));
const hundreds = (n: number) => Math.floor(Math.max(0, n) / 100) * 100;
/** 税込の額から、税抜の額と、国の消費税（6.24% と 7.8%）を出す。 */
const net = (p: Pair): Pair => ({ a: part(p.a, 100, 108), b: part(p.b, 100, 110) });
const tax = (p: Pair): Pair => ({ a: part(p.a, 624, 10800), b: part(p.b, 780, 11000) });
const minus = (x: Pair, y: Pair): Pair => ({ a: x.a - y.a, b: x.b - y.b });
const plus = (...l: Pair[]): Pair => l.reduce((s, x) => ({ a: s.a + x.a, b: s.b + x.b }), ZERO);
const each = (p: Pair, f: (n: number) => number): Pair => ({ a: f(p.a), b: f(p.b) });
const sum = (p: Pair) => p.a + p.b;

/** 1 枚の付表を組み立てる。 */
class Sheet {
  readonly rows: BkReturnRow[] = [];
  constructor(private readonly boxes: Boxes, readonly id: string, readonly title: string, readonly split = true) {}

  /** 税率ごとの行。 */
  pair(no: string, label: string, p: Pair, how: string, text?: string): Pair {
    const c = sum(p);
    Object.assign(this.boxes, { [`${this.id}:${no}A`]: p.a, [`${this.id}:${no}B`]: p.b, [`${this.id}:${no}C`]: c });
    this.rows.push({ no, label, a: p.a, b: p.b, c, how, ...(text ? { text } : {}) });
    return p;
  }

  /** 1 つの額の行。 */
  one(no: string, label: string, n: number, how: string, text?: string): number {
    this.boxes[`${this.id}:${no}C`] = n;
    this.rows.push({ no, label, a: null, b: null, c: n, how, ...(text ? { text } : {}) });
    return n;
  }

  done(): BkReturnSheet { return { id: this.id, title: this.title, split: this.split, rows: this.rows }; }
}

/** 割合を、小数点より下の決まった桁で切り捨てた文字にする。 */
export function ratioText(n: number, d: number, digits: number): string {
  if (d <= 0) return '0';
  const k = 10 ** digits;
  const v = Number((BigInt(n) * BigInt(100 * k)) / BigInt(d));
  return `${Math.floor(v / k)}${digits > 0 ? `.${String(v % k).padStart(digits, '0')}` : ''}`;
}

/** 付表2-3 と 5-3 の、控除する仕入れの税額。 */
interface Credit { sheet: BkReturnSheet; credit: Pair; salesNet: number }

/** 付表2-3（課税売上割合・控除対象仕入税額等の計算表）。全額を控除できる会社だけ。 */
function general(i: CtInput, boxes: Boxes): Credit {
  const s = new Sheet(boxes, '2-3', '付表2-3　課税売上割合・控除対象仕入税額等の計算表');
  const sales = s.pair('1', '課税売上額（税抜き）', minus(net(i.sales), net(i.returns)), '課税売上を税抜きにし、値引きや返品を税抜きにして引く');
  const free = s.one('2', '免税売上額', i.exportSales, '輸出などの免税の売上');
  const four = s.one('4', '課税資産の譲渡等の対価の額', sum(sales) + free, '① ＋ ②');
  const exempt = s.one('6', '非課税売上額', i.exemptSales, '非課税の売上と受取利息');
  const seven = s.one('7', '資産の譲渡等の対価の額', four + exempt, '④ ＋ ⑥');
  s.one('8', '課税売上割合', 0, '④ ÷ ⑦', `${ratioText(four, seven, 2)}%`);
  s.pair('9', '課税仕入れに係る支払対価の額（税込み）', minus(i.purchases, i.purchaseReturns), '適格請求書のある仕入れから、値引きや返品を引く');
  const bought = s.pair('10', '課税仕入れに係る消費税額', minus(tax(i.purchases), tax(i.purchaseReturns)), '税込の額 × 6.24/108（標準は 7.8/110）');
  s.pair('11', '経過措置の適用を受ける課税仕入れに係る支払対価の額（税込み）', plus(...i.transitional.map((t) => minus(t.amount, t.returns))), '適格請求書の無い仕入れのうち、一部を控除できるもの');
  const old = s.pair('12', '経過措置により課税仕入れに係る消費税額とみなされる額', plus(...i.transitional.map((t) => each(minus(tax(t.amount), tax(t.returns)), (n) => part(n, t.percent, 100)))),
    i.transitional.length > 0 ? i.transitional.map((t) => `${t.percent}%`).join('と') + 'を掛ける' : '当てはまる仕入れは無い');
  const all = s.pair('17', '課税仕入れ等の税額の合計額', plus(bought, old), '⑩ ＋ ⑫');
  s.pair('18', '課税売上高が 5 億円以下、かつ、課税売上割合が 95% 以上の場合', all, '⑰ と同じ（全額を控除できる）');
  const credit = s.pair('26', '控除対象仕入税額', all, '⑱ と同じ');
  return { sheet: s.done(), credit, salesNet: sum(sales) };
}

const KIND_NO = (kind: number) => String(6 + kind);
const KIND_TAX_NO = (kind: number) => String(13 + kind);
const PAIRS: [number, number][] = [1, 2, 3, 4, 5].flatMap((x) => [2, 3, 4, 5, 6].filter((y) => y > x).map((y): [number, number] => [x, y]));
const KANJI = ['', '第一種', '第二種', '第三種', '第四種', '第五種', '第六種'];
const rateOf = (kind: number): number => BK_SIMPLE_KINDS.find((k) => k.kind === kind)!.rate;

/** 付表5-3（控除対象仕入税額等の計算表）。いくつかの計算のうち、控除がいちばん多いものを選ぶ。 */
function simple(i: CtInput, boxes: Boxes, base: Pair, back: Pair): Credit {
  const s = new Sheet(boxes, '5-3', '付表5-3　控除対象仕入税額等の計算表');
  s.pair('1', '課税標準額に対する消費税額', base, '付表4-3 の ②');
  s.pair('3', '売上対価の返還等に係る消費税額', back, '付表4-3 の ⑤');
  const four = s.pair('4', '控除対象仕入税額の計算の基礎となる消費税額', each(minus(base, back), (n) => Math.max(0, n)), '① − ③');
  const kinds = i.kinds.filter((k) => sum(k.sales) !== 0 || sum(k.returns) !== 0).sort((x, y) => x.kind - y.kind);
  const netOf = (k: CtInput['kinds'][number]) => minus(net(k.sales), net(k.returns));
  if (kinds.length <= 1) {
    const kind = kinds[0]?.kind ?? 5;
    boxes['5-3:kind'] = kind;
    const credit = s.pair('5', '1 種類の事業だけの場合の控除対象仕入税額', each(four, (n) => part(n, rateOf(kind), 100)), `④ × ${rateOf(kind)}%`, `${rateOf(kind)}%`);
    return { sheet: s.done(), credit, salesNet: sum(minus(net(i.sales), net(i.returns))) };
  }
  const nets = new Map(kinds.map((k) => [k.kind, netOf(k)]));
  const taxes = new Map(kinds.map((k) => [k.kind, minus(tax(k.sales), tax(k.returns))]));
  const all = plus(...nets.values());
  s.pair('6', '事業の種類ごとの課税売上高（税抜き）の合計', all, '⑦ から ⑫ の合計');
  for (const [k, n] of nets) s.pair(KIND_NO(k), `${KANJI[k]}事業の課税売上高`, n, '税抜きの売上から、値引きや返品を引く', `${ratioText(Math.max(0, sum(n)), sum(all), 1)}%`);
  const allTax = plus(...taxes.values());
  s.pair('13', '課税売上高に係る消費税額の合計', allTax, '⑭ から ⑲ の合計');
  for (const [k, n] of taxes) s.pair(KIND_TAX_NO(k), `${KANJI[k]}事業の消費税額`, n, '税込の売上 × 6.24/108（標準は 7.8/110）から、値引きや返品の分を引く');
  /** 事業ごとの税額に率を掛けた合計で、④ を割り振る。 */
  const share = (f: (of: (kind: number) => number, total: number) => number): Pair => {
    const one = (col: 'a' | 'b') => (allTax[col] <= 0 ? 0 : part(four[col], f((k) => taxes.get(k)?.[col] ?? 0, allTax[col]), allTax[col]));
    return { a: one('a'), b: one('b') };
  };
  const ways: { no: string; credit: Pair }[] = [];
  ways.push({ no: '20', credit: s.pair('20', '原則の計算', share((of) => kinds.reduce((n, k) => n + part(of(k.kind), rateOf(k.kind), 100), 0)), '④ ×（事業ごとの税額 × みなし仕入率の合計）÷ ⑬') });
  const total = sum(all);
  const big = (n: number) => n * 4 >= total * 3;
  const one = kinds.filter((k) => big(sum(nets.get(k.kind)!)))[0];
  if (one) {
    boxes['5-3:kind75'] = one.kind;
    ways.push({ no: '21', credit: s.pair('21', '1 種類の事業で 75% 以上', each(four, (n) => part(n, rateOf(one.kind), 100)), `④ × ${rateOf(one.kind)}%（${KANJI[one.kind]}事業が 75% 以上）`, `${rateOf(one.kind)}%`) });
  }
  PAIRS.forEach(([x, y], n) => {
    if (!nets.has(x) || !nets.has(y) || !big(sum(nets.get(x)!) + sum(nets.get(y)!))) return;
    const no = String(22 + n);
    ways.push({ no, credit: s.pair(no, `2 種類の事業で 75% 以上（${KANJI[x]}と${KANJI[y]}）`, share((of, t) => part(of(x), rateOf(x), 100) + part(t - of(x), rateOf(y), 100)), `④ ×（${KANJI[x]}の税額 × ${rateOf(x)}% ＋ 残り × ${rateOf(y)}%）÷ ⑬`) });
  });
  const best = ways.reduce((m, w) => (sum(w.credit) > sum(m.credit) ? w : m));
  const credit = s.pair('37', '選んだ控除対象仕入税額', best.credit, `いちばん多い「${s.rows.find((r) => r.no === best.no)!.label}」`);
  return { sheet: s.done(), credit, salesNet: total };
}

/** 申告書の欄を、すべて計算する。 */
export function consumptionReturn(i: CtInput): CtResult {
  const boxes: Boxes = { 'h:export': i.exportSales, ...(i.baseSales !== null ? { 'h:base': i.baseSales } : {}) };
  const isSimple = i.rule === 'simple';
  const id = isSimple ? '4-3' : '1-3';
  const f = new Sheet(boxes, id, `付表${id}　税率別消費税額計算表 兼 地方消費税の課税標準となる消費税額計算表`);
  const sales = net(i.sales);
  const base = f.pair('1', '課税標準額', each(sales, (n) => Math.floor(n / 1000) * 1000), '①-1 の千円未満を切り捨てる');
  f.pair('1-1', '課税資産の譲渡等の対価の額', sales, '課税売上（税込）× 100/108（標準は 100/110）');
  const two = f.pair('2', '消費税額', { a: part(base.a, 624, 10_000), b: part(base.b, 780, 10_000) }, '① × 6.24%（標準は 7.8%）');
  const back = tax(i.returns);
  const credit = isSimple ? simple(i, boxes, two, back) : general(i, boxes);
  const four = f.pair('4', '控除対象仕入税額', credit.credit, isSimple ? `付表5-3 の ${credit.sheet.rows.at(-1)!.no === '5' ? '⑤' : '㊲'}` : '付表2-3 の ㉖');
  const five = f.pair('5', '返還等対価に係る税額', back, '売上の値引き・返品・割戻しの税額');
  if (!isSimple) f.pair('5-1', '売上げの返還等対価に係る税額', back, '⑤ と同じ');
  const six = f.pair('6', '貸倒れに係る税額', tax(i.badDebts), '決算で貸倒れにした売掛金の税額');
  const seven = f.pair('7', '控除税額小計', plus(four, five, six), '④ ＋ ⑤ ＋ ⑥');
  const diff = sum(two) - sum(seven);
  const eight = f.one('8', '控除不足還付税額', Math.max(0, -diff), '⑦ − ②（マイナスなら 0）');
  const nine = f.one('9', '差引税額', hundreds(diff), '② − ⑦（百円未満切り捨て）');
  f.one('10', '地方消費税の課税標準となる消費税額（控除不足還付税額）', eight, '⑧ と同じ');
  f.one('11', '地方消費税の課税標準となる消費税額（差引税額）', nine, '⑨ と同じ');
  const localBack = f.one('12', '譲渡割額（還付額）', part(eight, 22, 78), '⑩ × 22/78');
  const local = f.one('13', '譲渡割額（納税額）', hundreds(part(nine, 22, 78)), '⑪ × 22/78（百円未満切り捨て）');

  const h1 = new Sheet(boxes, 'h1', '申告書 第一表', false);
  h1.one('1', '課税標準額', sum(base), `付表${id} の ①`);
  h1.one('2', '消費税額', sum(two), `付表${id} の ②`);
  h1.one('4', '控除対象仕入税額', sum(four), `付表${id} の ④`);
  h1.one('5', '返還等対価に係る税額', sum(five), `付表${id} の ⑤`);
  h1.one('6', '貸倒れに係る税額', sum(six), `付表${id} の ⑥`);
  h1.one('7', '控除税額小計', sum(seven), '④ ＋ ⑤ ＋ ⑥');
  h1.one('8', '控除不足還付税額', eight, '⑦ − ②');
  h1.one('9', '差引税額', nine, '② − ⑦（百円未満切り捨て）');
  const ten = h1.one('10', '中間納付税額', i.interim.national, '中間に納めた消費税');
  const eleven = h1.one('11', '納付税額', Math.max(0, nine - ten), '⑨ − ⑩');
  const twelve = h1.one('12', '中間納付還付税額', Math.max(0, ten - nine), '⑩ − ⑨');
  if (isSimple) {
    h1.one('15', 'この課税期間の課税売上高', credit.salesNet + i.exportSales, '税抜きの課税売上（値引きを引いた額）＋ 免税の売上');
    if (i.baseSales !== null) h1.one('16', '基準期間の課税売上高', i.baseSales, '2 つ前の年度の課税売上高');
  } else {
    h1.one('15', '課税資産の譲渡等の対価の額', boxes['2-3:4C']!, '付表2-3 の ④');
    h1.one('16', '資産の譲渡等の対価の額', boxes['2-3:7C']!, '付表2-3 の ⑦');
  }
  h1.one('17', '地方消費税の課税標準となる消費税額（控除不足還付税額）', eight, `付表${id} の ⑩`);
  h1.one('18', '地方消費税の課税標準となる消費税額（差引税額）', nine, `付表${id} の ⑪`);
  h1.one('19', '譲渡割額（還付額）', localBack, `付表${id} の ⑫`);
  h1.one('20', '譲渡割額（納税額）', local, `付表${id} の ⑬`);
  const mid = h1.one('21', '中間納付譲渡割額', i.interim.local, '中間に納めた地方消費税');
  const pay = h1.one('22', '納付譲渡割額', Math.max(0, local - mid), '⑳ − ㉑');
  const rest = h1.one('23', '中間納付還付譲渡割額', Math.max(0, mid - local), '㉑ − ⑳');
  const all = h1.one('26', '消費税及び地方消費税の合計（納付又は還付）税額', eleven + pay - (eight + twelve + localBack + rest), '（⑪ ＋ ㉒）−（⑧ ＋ ⑫ ＋ ⑲ ＋ ㉓）');

  const h2 = new Sheet(boxes, 'h2', '申告書 第二表', false);
  h2.one('1', '課税標準額', sum(base), '第一表の ①');
  h2.one('5', '課税資産の譲渡等の対価の額（6.24% 適用分）', sales.a, `付表${id} の ①-1`);
  h2.one('6', '課税資産の譲渡等の対価の額（7.8% 適用分）', sales.b, `付表${id} の ①-1`);
  h2.one('7', '課税資産の譲渡等の対価の額の合計額', sum(sales), '⑤ ＋ ⑥');
  h2.one('11', '消費税額', sum(two), '第一表の ②');
  h2.one('15', '消費税額（6.24% 適用分）', two.a, `付表${id} の ②`);
  h2.one('16', '消費税額（7.8% 適用分）', two.b, `付表${id} の ②`);
  h2.one('17', '返還等対価に係る税額', sum(five), '第一表の ⑤');
  h2.one('18', '売上げの返還等対価に係る税額', sum(five), '⑰ と同じ');
  const localBase = eight > 0 ? -eight : nine;
  h2.one('20', '地方消費税の課税標準となる消費税額', localBase, `付表${id} の ⑪（戻るときは ⑩ をマイナスで）`);
  h2.one('23', '地方消費税の課税標準となる消費税額（6.24% と 7.8% 適用分）', localBase, '⑳ と同じ');

  return {
    boxes, sheets: [h1.done(), h2.done(), f.done(), credit.sheet], year: nine + local - eight - localBack,
    total: { national: eleven - eight - twelve, local: pay - localBack - rest, sum: all },
  };
}

/** インボイスの登録で課税になった小さな会社の特例（いわゆる 2 割特例）で計算した、年の税額。 */
export function twentyPercent(r: CtResult, id: '1-3' | '4-3'): number {
  const at = (no: string, col: 'A' | 'B') => r.boxes[`${id}:${no}${col}`] ?? 0;
  const credit = (['A', 'B'] as const).reduce((n, c) => n + part(Math.max(0, at('2', c) - at('5', c)), 80, 100), 0);
  const national = hundreds(r.boxes[`${id}:2C`]! - credit - r.boxes[`${id}:5C`]! - r.boxes[`${id}:6C`]!);
  return national + hundreds(part(national, 22, 78));
}
