/**
 * @file 前の年の申告書と決算書から読んだことを、1 つの形にそろえる（仕様書 第61.22.4節、ADR-0240）。e-Tax のデータ（`prior-xtx.ts`）も、写真と PDF（`prior-scan.ts`）も、ここの形にしてから入れる。
 *
 * - 合計が合うかは、どちらの読み方でも、ここで同じに確かめる。**合わない表は入れずに、わけを伝える**
 * - 額は、今年の答えには引き継がない（毎年の証明書で入れる）。残すのは、税金の目安に使う 4 つの欄だけ
 * - 副作用を持たない
 */

import { BK_INCOME_LIMITS, type BkFiler, type BkFiling, type BkIncomeAnswers, type BkIncomeSmallKind, type BkSoleHistory } from '@m2office/shared';

/** 減価償却費の計算の 1 行。 */
export interface PriorAsset { name: string; /** 取得した年月（`2024-04`） */ acquired: string | null; cost: number; method: string; life: number | null; /** 事業専用割合（%） */ pct: number | null; /** 未償却残高 */ left: number; note: string }
/** 貸借対照表の、期末の額。 */
export interface PriorBalance { assets: { name: string; amount: number }[]; debts: { name: string; amount: number }[]; /** 次の年の元入金（元入金 ＋ 事業主借 ＋ 控除前の所得 − 事業主貸） */ capital: number }
/** 決算書。読めなかった表は `null`。 */
export interface PriorStatement { filing: BkFiling | null; history: BkSoleHistory | null; assets: PriorAsset[] | null; balance: PriorBalance | null }

/** 読んだ前の年の申告書。 */
export interface PriorReturn {
  /** 申告した人の名前（読めなければ空） */
  name: string;
  /** 前の年のまま引き継げる答え。額は `null` か 0 にしてある */
  answers: Partial<BkIncomeAnswers>;
  filer: Partial<Pick<BkFiler, 'name' | 'nameKana' | 'postalCode' | 'address' | 'phone' | 'taxOffice'>>;
  statement: PriorStatement;
  check: string[];
  skipped: string[];
}

/** 何も読んでいない形。 */
export const emptyPrior = (): PriorReturn => ({ name: '', answers: {}, filer: {}, statement: { filing: null, history: null, assets: null, balance: null }, check: [], skipped: [] });

const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;
const add = (l: readonly number[]): number => l.reduce((n, x) => n + x, 0);

/** 月ごとの売上と仕入の表。合計が合わなければ、わけを残して `null`。 */
export function monthsOf(out: PriorReturn, year: number, m: { sales: number[]; purchase: number[]; /** 家事消費と雑収入 */ misc: number; salesTotal: number | null; purchaseTotal: number | null }): BkSoleHistory | null {
  const no = (why: string): null => { out.skipped.push(`月ごとの売上: ${why}`); return null; };
  if (m.sales.length !== 12 || m.purchase.length !== 12 || m.salesTotal === null) return no('12 か月の額か合計を読めませんでした');
  const sum = add(m.sales) + m.misc;
  if (sum !== m.salesTotal) return no(`足した額 ${yen(sum)}が、書いてある合計 ${yen(m.salesTotal)}と合いません`);
  if (m.purchaseTotal !== null && add(m.purchase) !== m.purchaseTotal) return no(`仕入を足した額 ${yen(add(m.purchase))}が、書いてある合計 ${yen(m.purchaseTotal)}と合いません`);
  return sum === 0 ? null : { year, sales: m.sales, purchase: m.purchase, misc: m.misc };
}

/** 減価償却費の計算。未償却残高の合計が合わなければ、わけを残して `null`。 */
export function assetsOf(out: PriorReturn, rows: readonly PriorAsset[], leftTotal: number | null): PriorAsset[] | null {
  const kept = rows.filter((r) => r.name && r.cost > 0);
  if (kept.length === 0) return null;
  const sum = add(kept.map((r) => r.left));
  if (leftTotal === null ? kept.length > 1 || kept.length < rows.length : sum !== leftTotal) {
    out.skipped.push(`固定資産: ${leftTotal === null ? '残りの額の合計を読めませんでした' : `残りを足した額 ${yen(sum)}が、書いてある合計 ${yen(leftTotal)}と合いません`}`);
    return null;
  }
  return kept;
}

/** 貸借対照表。左右の合計が合わなければ、わけを残して `null`。 */
export function balanceOf(out: PriorReturn, b: { assets: PriorBalance['assets']; debts: PriorBalance['debts']; draw: number; loan: number; capital: number; before: number; assetTotal: number | null; debtTotal: number | null }): PriorBalance | null {
  const [left, right] = [add(b.assets.map((x) => x.amount)) + b.draw, add(b.debts.map((x) => x.amount)) + b.loan + b.capital + b.before];
  if (left === 0 && right === 0 && !b.assetTotal) return null;
  const why = b.assetTotal === null || b.debtTotal === null ? '合計を読めませんでした'
    : left !== b.assetTotal ? `資産を足した額 ${yen(left)}が、書いてある合計 ${yen(b.assetTotal)}と合いません`
      : right !== b.debtTotal ? `負債と資本を足した額 ${yen(right)}が、書いてある合計 ${yen(b.debtTotal)}と合いません`
        : left !== right ? `資産の合計 ${yen(left)}と、負債と資本の合計 ${yen(right)}が合いません` : '';
  if (why) { out.skipped.push(`貸借対照表: ${why}`); return null; }
  return { assets: b.assets.filter((x) => x.amount !== 0), debts: b.debts.filter((x) => x.amount !== 0), capital: b.capital + b.loan + b.before - b.draw };
}

/** 税金の目安に使う欄。源泉徴収税額まで読めたときは、足し引きが合うかを確かめ、合わなければ残さない。 */
export function boxesOf(out: PriorReturn, year: number, x: { taxable: number | null; base: number | null; surtax: number | null; total: number | null; due: number | null; blue: number | null }): void {
  if (x.base === null || x.total === null || x.due === null || x.taxable === null) { out.skipped.push('前の年の税額: 読めませんでした'); return; }
  const surtax = x.surtax ?? x.total - x.base;
  if (surtax !== Math.floor((x.base * 21) / 1000) || x.base + surtax !== x.total || x.due > x.total) { out.skipped.push('前の年の税額: 欄の足し引きが合いません'); return; }
  out.answers.prior = { year, boxes: { 31: x.taxable, 44: x.base, 50: x.due, 59: x.blue ?? 0 } };
}

const SMALL: [RegExp, BkIncomeSmallKind][] = [[/拠出年金|個人型年金|ideco|イデコ/i, 'ideco'], [/心身障害/, 'disabled'], [/小規模|中小企業基盤整備機構/, 'mutual']];
/** 区分の見出し。掛金の区分には iDeCo も入るので、種類は決められない。 */
// @wordlist 形を読む（第49.4節）
const HEADING = /^(社会保険料|小規模企業共済等掛金)(等?控除|の計)?$/;
const UNNAMED = '社会保険料と掛金: 名前を読めないものがありました。証明書を読み込むか、手で入れてください';
/** 社会保険料と掛金の名前から、答えの行を作る。年末調整で済んだ分（源泉徴収票のとおり）は、証明書が要らないので入れない。 */
export function paidNames(out: PriorReturn, names: readonly string[]): void {
  const social = (out.answers.social ??= []);
  const small = (out.answers.small ??= []);
  for (const label of names.map((n) => n.trim()).filter((n) => n && !/源泉徴収|次葉|合計/.test(n))) {
    if (HEADING.test(label)) { if (!out.skipped.includes(UNNAMED)) out.skipped.push(UNNAMED); continue; }
    const kind = SMALL.find(([re]) => re.test(label))?.[1];
    if (kind) { if (!small.some((s) => s.kind === kind)) small.push({ kind, amount: null }); } else if (social.length < BK_INCOME_LIMITS.lines && !social.some((s) => s.label === label)) social.push({ label: label.slice(0, 20), amount: null });
  }
}

/** 保険の種類と会社から、答えの行を作る。`kind` は、答えの種類の名前であることを確かめてから渡す。 */
export function policyNames(out: PriorReturn, list: readonly { kind: string; company: string }[]): void {
  for (const { kind, company } of list) {
    if (!company || /源泉徴収|次葉|合計/.test(company)) continue;
    const quake = kind === 'quake' || kind === 'oldLong';
    const rows: { kind: string; company: string; amount: null | number }[] = quake ? (out.answers.earthquake ??= []) : (out.answers.life ??= []);
    if (rows.length < BK_INCOME_LIMITS.policies && !rows.some((r) => r.kind === kind && r.company === company)) rows.push({ kind, company, amount: null });
  }
}

/** 名前を 3 つまで並べる。 */
const few = (l: readonly string[]): string => { const u = [...new Set(l.filter(Boolean))]; return `${u.slice(0, 3).join('・')}${u.length > 3 ? 'ほか' : ''}`; };

/** 今年も要るかもしれない書類と、前の年にあったほかの収入を伝える。 */
export function remind(out: PriorReturn, x: { salaries: string[]; pensions: string[]; gifts: string[]; medical: boolean; /** 会社の名前が分からない保険 */ insured: boolean; /** 明細の無い住宅ローン控除 */ housing: boolean; incomes: string[] }): void {
  const say = (what: string, paper: string) => out.check.push(`前の年は、${what}。今年もあれば、${paper}を読み込んでください`);
  if (x.salaries.length > 0) say(`${few(x.salaries) || '勤め先'}から給与を受け取っています`, '源泉徴収票');
  if (x.pensions.length > 0) say(`${few(x.pensions) || '年金の機構'}から年金を受け取っています`, '年金の源泉徴収票');
  if (x.insured) say('生命保険か地震保険の控除を受けています', '保険会社の控除証明書');
  if (x.gifts.length > 0) say(`寄附の控除を受けています${few(x.gifts) ? `（${few(x.gifts)}）` : ''}`, '寄附金の証明書');
  if (x.medical) out.check.push('前の年は、医療費の控除を受けています。今年の医療費も、「医療費」に入れてください');
  if (x.housing) say('住宅ローン控除を受けています', '税務署の控除証明書と、銀行の残高の証明書');
  const rents = x.incomes.filter((k) => k.startsWith('不動産'));
  const others = x.incomes.filter((k) => !k.startsWith('不動産'));
  if (rents.length > 0) out.check.push('前の年の申告には、不動産の収入があります。今年も貸しているなら、「不動産」に物件を入れてください（前の年の、不動産所得用の決算書は読みません）');
  if (others.length > 0) out.check.push(`前の年の申告には、${few(others)}があります。今年もあるなら、「当てはまるもの」を確かめてください`);
}
