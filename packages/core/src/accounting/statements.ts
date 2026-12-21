/**
 * @file 決算書を作る（仕様書 第58.8.2節）。貸借対照表・損益計算書・株主資本等変動計算書・キャッシュフロー計算書（間接法）。
 *
 * もとは試算表だけで、**額はここの足し引きだけで決まる**（推論に計算させない）。どの期間でも、左右の合計と、お金の増減が帳簿と一致する。
 * 一致しなければ {@link BkStatements.problems} に入れて、画面と書き出しで必ず知らせる。
 */

import { bkActsAs, bkIs, bkIsBalance, bkNamed, type BkAccount, type BkStatementLine, type BkStatements } from '@m2office/shared';
import { accountOf, trialBalance, type Books } from './calc.js';

const line = (label: string, amount: number | null, level: BkStatementLine['level'] = 1, strong = false): BkStatementLine => ({ label, amount: amount === 0 ? 0 : amount, level, strong });

/** お金の動きの区分（間接法）。科目の区分と名前だけで決める。 */
type Flow = 'depreciation' | 'receivable' | 'inventory' | 'payable' | 'consumption' | 'tax' | 'other' | 'fixed' | 'lend' | 'loan' | 'officer' | 'capital' | 'retained' | 'owner';

/** 貸借対照表の科目を、お金の動きの区分に分ける。会社が足した科目は、名前と区分から決める。 */
export function flowOf(a: BkAccount): Flow {
  if (a.role === 'retained') return 'retained';
  // 個人事業の事業主貸と事業主借（第61.5節）
  if (bkActsAs(a, 'owner-draw') || bkActsAs(a, 'owner-loan')) return 'owner';
  if (a.section === 'equity') return 'capital';
  if (bkNamed(a, /貸付/)) return 'lend';
  if (bkNamed(a, /借入|社債/)) return bkNamed(a, /役員/) ? 'officer' : 'loan';
  if (a.section === 'fixed-asset') return 'fixed';
  if (a.section === 'fixed-liability') return 'loan';
  if (bkIs(a, 'corporate-tax-payable') || bkNamed(a, /未払法人税/)) return 'tax';
  if (bkActsAs(a, 'receivable') || bkNamed(a, /売掛|受取手形|契約資産/)) return 'receivable';
  if (bkIs(a, 'inventory') || bkNamed(a, /商品|製品|棚卸|材料|仕掛|貯蔵/)) return 'inventory';
  if (bkActsAs(a, 'payable') || bkNamed(a, /買掛|支払手形/)) return 'payable';
  if (a.role === 'tax-paid' || a.role === 'tax-received' || bkNamed(a, /消費税/)) return 'consumption';
  return 'other';
}

/** 減価償却費の科目か（お金の出ない費用として足し戻す）。 */
const isDepreciation = (a: BkAccount): boolean => bkIs(a, 'depreciation') || bkNamed(a, /償却/);

/** 固定資産を手放した利益と損の科目か（お金の動きは、投資活動に入れる）。 */
const isAssetSale = (a: BkAccount): boolean => /^asset-(sale|retire)-/.test(a.id) || bkNamed(a, /固定資産(売却|除却)/);

/**
 * 決算書を作る。
 *
 * @param from 始めの月。貸借対照表のほかは、この月からの動きを出す
 * @param to 終わりの月。貸借対照表は、この月の終わりの残り
 * @param cashIds 現金と預金の科目（カードは入れない）
 */
export function buildStatements(b: Books, from: string, to: string, cashIds: ReadonlySet<string>): Omit<BkStatements, 'closed' | 'locked' | 'company'> {
  const trial = trialBalance(b, from, to, true);
  const byId = new Map(b.accounts.map((a) => [a.id, a]));
  const rows = trial.rows.map((r) => ({ ...r, a: byId.get(r.accountId)! }));
  const of = (...s: BkAccount['section'][]) => rows.filter((r) => s.includes(r.section));
  const sum = (list: { closing: number }[]) => list.reduce((n, r) => n + r.closing, 0);
  const problems: string[] = [];

  // ---- 貸借対照表。年度の途中の利益は、まだ繰越利益剰余金に入っていないので、ここで足す ----
  const earned = rows.filter((r) => !bkIsBalance(r.section)).reduce((n, r) => n + (r.a.section === 'sales' || r.a.section === 'other-income' || r.a.section === 'special-income' ? r.closing : -r.closing), 0);
  const before = rows.filter((r) => !bkIsBalance(r.section)).reduce((n, r) => n + (r.a.section === 'sales' || r.a.section === 'other-income' || r.a.section === 'special-income' ? r.opening : -r.opening), 0);
  const cash = rows.filter((r) => cashIds.has(r.accountId));
  const plain = (list: typeof rows) => list.filter((r) => r.closing !== 0).map((r) => line(r.name, r.closing, 2));
  const [current, fixed, curLiab, fixLiab] = [of('current-asset'), of('fixed-asset'), of('current-liability'), of('fixed-liability')];
  const assets = sum(current) + sum(fixed);
  const liabilities = sum(curLiab) + sum(fixLiab);
  const retainedId = accountOf(b.accounts, 'retained');
  const equityRows = [...of('equity').filter((r) => r.accountId !== retainedId)];
  const retained = rows.find((r) => r.accountId === retainedId);
  const retainedNow = (retained?.closing ?? 0) + earned;
  const equity = sum(equityRows) + retainedNow;
  if (assets !== liabilities + equity) problems.push('貸借対照表の左右の合計が合いません');
  const balance = {
    assets: [
      line('流動資産', null, 0, true), ...(cash.length > 0 ? [line('現金及び預金', sum(cash), 2)] : []), ...plain(current.filter((r) => !cashIds.has(r.accountId))), line('流動資産 合計', sum(current), 1, true),
      line('固定資産', null, 0, true), ...plain(fixed), line('固定資産 合計', sum(fixed), 1, true), line('資産 合計', assets, 0, true),
    ],
    liabilities: [
      line('流動負債', null, 0, true), ...plain(curLiab), line('流動負債 合計', sum(curLiab), 1, true),
      line('固定負債', null, 0, true), ...plain(fixLiab), line('固定負債 合計', sum(fixLiab), 1, true), line('負債 合計', liabilities, 0, true),
      line('純資産', null, 0, true), ...plain(equityRows), line(retained?.name ?? byId.get(retainedId)?.name ?? '繰越利益剰余金', retainedNow, 2), line('純資産 合計', equity, 0, true), line('負債と純資産 合計', liabilities + equity, 0, true),
    ],
  };

  // ---- 損益計算書（期間の動き） ----
  const moved = (r: (typeof rows)[number]) => r.closing - r.opening;
  const part = (s: BkAccount['section']) => { const list = of(s).filter((r) => moved(r) !== 0); return { total: list.reduce((n, r) => n + moved(r), 0), lines: list.map((r) => line(r.name, moved(r), 2)) }; };
  const [sales, cogs, sga, oi, oe, si, sl, tax] = (['sales', 'cogs', 'sga', 'other-income', 'other-expense', 'special-income', 'special-loss', 'corporate-tax'] as const).map(part) as [ReturnType<typeof part>, ...ReturnType<typeof part>[]] as ReturnType<typeof part>[];
  const gross = sales!.total - cogs!.total;
  const operating = gross - sga!.total;
  const ordinary = operating + oi!.total - oe!.total;
  const pretax = ordinary + si!.total - sl!.total;
  const net = pretax - tax!.total;
  const group = (label: string, p: ReturnType<typeof part>) => (p.lines.length > 0 ? [...p.lines, line(`${label} 合計`, p.total, 1, true)] : [line(label, 0, 1)]);
  const income = [
    ...group('売上高', sales!), ...group('売上原価', cogs!), line('売上総利益', gross, 0, true), ...group('販売費及び一般管理費', sga!), line('営業利益', operating, 0, true),
    ...group('営業外収益', oi!), ...group('営業外費用', oe!), line('経常利益', ordinary, 0, true),
    ...(si!.lines.length > 0 ? group('特別利益', si!) : []), ...(sl!.lines.length > 0 ? group('特別損失', sl!) : []),
    line('税引前当期純利益', pretax, 0, true), line('法人税、住民税及び事業税', tax!.total, 1), line('当期純利益', net, 0, true),
  ];
  if (net !== earned - before || net !== trial.profit) problems.push('損益計算書の利益が、試算表と合いません');

  // ---- 株主資本等変動計算書 ----
  const equityMoves = [
    ...equityRows.map((r) => ({ name: r.name, opening: r.opening, profit: 0, other: moved(r), closing: r.closing })),
    { name: retained?.name ?? byId.get(retainedId)?.name ?? '繰越利益剰余金', opening: (retained?.opening ?? 0) + before, profit: net, other: retained ? moved(retained) : 0, closing: retainedNow },
  ];

  // ---- キャッシュフロー計算書（間接法）。現金と預金のほかの科目の動きを、すべてどこか 1 つに入れる ----
  const flows = new Map<Flow, number>();
  for (const r of rows) {
    if (!bkIsBalance(r.section) || cashIds.has(r.accountId)) continue;
    // 資産が増えるとお金は減り、負債と純資産が増えるとお金は増える
    const n = (r.section === 'current-asset' || r.section === 'fixed-asset' ? -1 : 1) * moved(r);
    flows.set(flowOf(r.a), (flows.get(flowOf(r.a)) ?? 0) + n);
  }
  const f = (k: Flow) => flows.get(k) ?? 0;
  const dep = rows.filter((r) => !bkIsBalance(r.section) && isDepreciation(r.a)).reduce((n, r) => n + moved(r), 0);
  const sold = rows.filter((r) => !bkIsBalance(r.section) && isAssetSale(r.a)).reduce((n, r) => n + (r.section === 'special-income' || r.section === 'other-income' ? moved(r) : -moved(r)), 0);
  const work = pretax + dep - sold + f('receivable') + f('inventory') + f('payable') + f('consumption') + f('other');
  const paidTax = f('tax') - tax!.total;
  const operatingCash = work + paidTax;
  const investing = f('fixed') - dep + sold + f('lend');
  const financing = f('loan') + f('officer') + f('capital') + f('retained') + f('owner');
  const change = operatingCash + investing + financing;
  const [cashOpening, cashClosing] = [cash.reduce((n, r) => n + r.opening, 0), sum(cash)];
  if (change !== cashClosing - cashOpening) problems.push('キャッシュフロー計算書の増減が、現金と預金の増減と合いません');
  const some = (label: string, n: number) => (n === 0 ? [] : [line(label, n, 2)]);
  const cashflow = [
    line('営業活動', null, 0, true), line('税引前当期純利益', pretax, 2), ...some('減価償却費', dep), ...some('固定資産の売却と除却の損益', -sold), ...some('売上債権の増減', f('receivable')), ...some('棚卸資産の増減', f('inventory')), ...some('仕入債務の増減', f('payable')),
    ...some('消費税の増減', f('consumption')), ...some('その他の資産と負債の増減', f('other')), ...some('法人税等の支払', paidTax), line('営業活動によるキャッシュフロー', operatingCash, 1, true),
    line('投資活動', null, 0, true), ...some('固定資産の取得と売却', f('fixed') - dep + sold), ...some('貸付と回収', f('lend')), line('投資活動によるキャッシュフロー', investing, 1, true),
    line('財務活動', null, 0, true), ...some('借入と返済', f('loan')), ...some('役員からの借入と返済', f('officer')), ...some('増資など', f('capital')), ...some('配当など', f('retained')), ...some('事業主との出し入れ', f('owner')), line('財務活動によるキャッシュフロー', financing, 1, true),
    line('現金及び預金の増減', change, 0, true), line('始めの残高', cashOpening, 1), line('終わりの残高', cashClosing, 0, true),
  ];
  return { from, to, balance, income, equity: equityMoves, cashflow, net, problems, notes: [] };
}
