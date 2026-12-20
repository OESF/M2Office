/**
 * @file 決算書を、e-Tax のソフトで申告のデータに足せる CSV にする（仕様書 第58.19.3節）。貸借対照表・損益計算書・株主資本等変動計算書・個別注記表を 1 つに入れる。
 *
 * 国税庁の「財務諸表 CSV ファイルのレコードの内容及び記録要領」の形（Shift_JIS・8 列）。会社の科目の名前が標準の科目にあれば標準の科目として、無ければ会社だけの科目（要素名・型・名前空間を付ける）として出す。
 */

import { bkMonthEnd, bkNamed, bkStandard, type BkAccount } from '@m2office/shared';
import { encodeShiftJis } from '../../expenses/export.js';
import { trialBalance } from '../calc.js';
import type { ClosingBuilt } from '../closing-service.js';
import { notesText } from '../closing-docs.js';
import { ETAX_ACCOUNTS, type EtaxSection } from '../law/etax-accounts.js';
import { buildStatements } from '../statements.js';

/** 会社だけの科目の名前空間。中身に意味は無く、標準の科目と分かれていればよい。 */
const OWN_SPACE = 'http://m2office.example/accounts';

/** M2Office の既定の科目のうち、標準の名前と言い方の違うもの。 */
const ALIAS: Record<string, string> = {
  '期首商品棚卸高': '商品期首たな卸高', '期末商品棚卸高': '商品期末たな卸高', '仕入高': '当期商品仕入高', '荷造運賃': '運賃及び荷造費', '寄附金': '寄付金、販売費及び一般管理費', '貸付金': '短期貸付金',
  '役員借入金': '株主、役員又は従業員からの長期借入金', '資本剰余金': '資本準備金',
};

/** 標準の名前に付く、区分の言い方。 */
const SUFFIX: Partial<Record<EtaxSection, string>> = {
  current: '流動資産', intangible: '無形固定資産', deferred: '繰延資産', 'current-liability': '流動負債', 'fixed-liability': '固定負債', cogs: '売上原価', sga: '販売費及び一般管理費',
  'other-income': '営業外収益', 'other-expense': '営業外費用', 'special-income': '特別利益', 'special-loss': '特別損失',
};

/** 固定資産の科目を、有形・無形・投資その他・繰延に分ける。 */
function fixedKind(name: string): EtaxSection {
  for (const k of ['tangible', 'intangible', 'deferred', 'investment'] as const) if (ETAX_ACCOUNTS[k].has(name)) return k;
  return /ソフト|権$|のれん|無形/.test(name) ? 'intangible' : /敷金|保証金|出資|投資|株式|長期|保険|預託|会員/.test(name) ? 'investment' : /繰延|創立|開業|開発費/.test(name) ? 'deferred' : 'tangible';
}

/** 標準の科目の名前。無ければ `null`。 */
export function etaxName(name: string, section: EtaxSection): string | null {
  const list = ETAX_ACCOUNTS[section];
  const suffix = SUFFIX[section];
  return [ALIAS[name], suffix ? `${name}、${suffix}` : undefined, name].find((x): x is string => !!x && list.has(x)) ?? null;
}

type Cell = string | number | null;

/** 1 つの様式の行を積む。科目の ID は、様式の中の番号で作る。 */
class Form {
  readonly lines: string[] = [];
  private readonly path: { id: string; kids: number }[] = [];
  private readonly used = new Set<string>();
  private tops = 0;
  private owns = 0;
  constructor(private readonly code: string) { this.lines.push(row(['A', code, '財務諸表種別'])); }

  /** 事業年度などの行（1 つ目の様式だけ）。 */
  about(company: string, from: string, to: string): void {
    this.lines.push(row(['B', `${this.code}-NAME`, '名称等', '', company]), row(['C1', `${this.code}-FROM`, '事業年度（自）', '', from]), row(['C2', `${this.code}-TO`, '事業年度（至）', '', to]));
  }

  /** 1 行。`level` は 1 から。上の行より深ければ、その行が親になる。 */
  add(level: number, name: string, value: Cell = null, own = false): void {
    this.path.length = level - 1;
    const parent = this.path.at(-1);
    const n = parent ? (parent.kids += 1) : (this.tops += 1);
    const id = parent ? `${parent.id}_${n}` : `${this.code}-${n}`;
    this.path.push({ id, kids: 0 });
    this.lines.push(row([String(level), id, name, parent?.id ?? '', value ?? '', ...(own ? [`account${(this.owns += 1)}`, '1', OWN_SPACE] : [])]));
  }

  /** 会社の科目の行。標準に無い名前と、同じ様式で 2 度目の名前は、会社だけの科目にする。 */
  account(level: number, name: string, section: EtaxSection, value: number): void {
    const std = etaxName(name, section);
    if (std && !this.used.has(std)) { this.used.add(std); this.add(level, std, value); return; }
    // ほかの区分の標準の科目と同じ名前なら、区分を付けて分ける
    const clash = std !== null || Object.values(ETAX_ACCOUNTS).some((x) => x.has(name));
    this.add(level, clash ? `${name}（${SUFFIX[section] ?? '会社の科目'}）` : name, value, true);
  }
}

/** CSV の 1 行（8 列）。カンマは使えないので、桁の区切りは外し、ほかは読点にする。改行のあるものは引用符で囲む。 */
function row(cells: Cell[]): string {
  return Array.from({ length: 8 }, (_, i) => { const v = String(cells[i] ?? '').replace(/(\d),(?=\d{3})/g, '$1').replace(/,/g, '、').replace(/"/g, '”'); return v.includes('\n') ? `"${v}"` : v; }).join(',');
}

/**
 * 決算書の CSV を作る。
 *
 * @param company 会社の名前（50 文字まで）
 * @param from 事業年度の始めの日
 */
export function statementsCsv(b: ClosingBuilt, company: string, from: string, cashIds: ReadonlySet<string>, shares: number | null): { bytes: Uint8Array; notes: string[] } {
  const { to } = b.view;
  const s = buildStatements(b.ledger, b.began, to, cashIds);
  const byId = new Map(b.books.accounts.map((a) => [a.id, a]));
  const rows = trialBalance(b.ledger, b.began, to, true).rows.map((r) => ({ ...r, a: byId.get(r.accountId)! }));
  const left = (list: BkAccount['section'], cash = false) => rows.filter((r) => r.section === list && r.closing !== 0 && cashIds.has(r.accountId) === cash);
  const sum = (list: { closing: number }[]) => list.reduce((n, r) => n + r.closing, 0);

  // ---- 貸借対照表 ----
  const bs = new Form('BS');
  bs.about(company.slice(0, 50), from, bkMonthEnd(to));
  const [current, cash, fixed, curLiab, fixLiab] = [left('current-asset'), left('current-asset', true), left('fixed-asset'), left('current-liability'), left('fixed-liability')];
  bs.add(1, '資産の部');
  bs.add(2, '流動資産');
  if (cash.length > 0) bs.account(3, '現金及び預金', 'current', sum(cash));
  for (const r of current) bs.account(3, r.name, 'current', r.closing);
  bs.add(3, '流動資産合計', sum(current) + sum(cash));
  const kinds = new Map<EtaxSection, typeof fixed>();
  for (const r of fixed) { const k = fixedKind(bkStandard(r.a.kin)?.name ?? r.name); kinds.set(k, [...(kinds.get(k) ?? []), r]); }
  const deferred = kinds.get('deferred') ?? [];
  if (fixed.length > deferred.length) {
    bs.add(2, '固定資産');
    for (const [k, title] of [['tangible', '有形固定資産'], ['intangible', '無形固定資産'], ['investment', '投資その他の資産']] as const) {
      const list = kinds.get(k) ?? [];
      if (list.length === 0) continue;
      bs.add(3, `${title}、タイトル項目`);
      for (const r of list) bs.account(4, r.name, k, r.closing);
      bs.add(4, `${title}合計`, sum(list));
    }
    bs.add(3, '固定資産合計', sum(fixed) - sum(deferred));
  }
  if (deferred.length > 0) { bs.add(2, '繰延資産'); for (const r of deferred) bs.account(3, r.name, 'deferred', r.closing); bs.add(3, '繰延資産合計', sum(deferred)); }
  const assets = sum(current) + sum(cash) + sum(fixed);
  bs.add(2, '資産合計', assets);
  bs.add(1, '負債の部');
  for (const [list, title, k] of [[curLiab, '流動負債', 'current-liability'], [fixLiab, '固定負債', 'fixed-liability']] as const) {
    if (list.length === 0) continue;
    bs.add(2, title);
    for (const r of list) bs.account(3, r.name, k, r.closing);
    bs.add(3, `${title}合計`, sum(list));
  }
  const liabilities = sum(curLiab) + sum(fixLiab);
  bs.add(2, '負債合計', liabilities);
  const retained = s.equity.at(-1)!;
  const others = s.equity.slice(0, -1).filter((x) => x.opening !== 0 || x.other !== 0 || x.closing !== 0);
  const [capital, surplus, legal] = [others.filter((x) => /^資本金/.test(x.name)), others.filter((x) => /資本剰余金|資本準備金/.test(x.name)), others.filter((x) => /利益準備金/.test(x.name))];
  const funds = others.filter((x) => !capital.includes(x) && !surplus.includes(x) && !legal.includes(x));
  const equity = s.equity.reduce((n, x) => n + x.closing, 0);
  bs.add(1, '純資産の部');
  bs.add(2, '株主資本');
  for (const x of capital) bs.account(3, x.name, 'equity', x.closing);
  if (surplus.length > 0) { bs.add(3, '資本剰余金'); for (const x of surplus) bs.account(4, x.name, 'equity', x.closing); bs.add(4, '資本剰余金合計', sum(surplus)); }
  bs.add(3, '利益剰余金');
  for (const x of legal) bs.account(4, x.name, 'equity', x.closing);
  bs.add(4, 'その他利益剰余金、タイトル項目');
  for (const x of funds) bs.account(5, x.name, 'equity', x.closing);
  bs.add(5, '繰越利益剰余金', retained.closing);
  bs.add(4, '利益剰余金合計', sum(legal) + sum(funds) + retained.closing);
  bs.add(3, '株主資本合計', equity);
  bs.add(2, '純資産合計', equity);
  bs.add(1, '負債純資産合計', liabilities + equity);

  // ---- 損益計算書 ----
  const pl = new Form('PL');
  const moved = (k: BkAccount['section']) => rows.filter((r) => r.section === k && r.closing !== r.opening).map((r) => ({ name: r.name, n: r.closing - r.opening, end: bkNamed(r.a, /期末/) && bkNamed(r.a, /棚卸|たな卸/) }));
  const add = (l: { n: number }[]) => l.reduce((n, x) => n + x.n, 0);
  const [sales, cogs, sga, oi, oe, si, sl, tax] = (['sales', 'cogs', 'sga', 'other-income', 'other-expense', 'special-income', 'special-loss', 'corporate-tax'] as const).map(moved) as [ReturnType<typeof moved>, ...ReturnType<typeof moved>[]] as ReturnType<typeof moved>[];
  pl.add(1, '売上高、タイトル項目');
  // 「売上高」は合計の名前なので、内訳があるときの同じ名前の科目は、会社だけの科目にする
  if (sales!.length > 1) for (const x of sales!) if (x.name === '売上高') pl.add(2, '売上高（主なもの）', x.n, true); else pl.account(2, x.name, 'sales', x.n);
  pl.add(2, '売上高', add(sales!));
  if (cogs!.length > 0) {
    pl.add(1, '売上原価、タイトル項目');
    // 期末の棚卸高は、引く額を正の数で書く
    for (const x of cogs!) pl.account(2, x.name, 'cogs', x.end ? -x.n : x.n);
    pl.add(2, '売上原価', add(cogs!));
  }
  const gross = add(sales!) - add(cogs!);
  pl.add(1, '売上総利益', gross);
  const group = (title: string, k: EtaxSection, l: ReturnType<typeof moved>) => { if (l.length === 0) return; pl.add(1, title); for (const x of l) pl.account(2, x.name, k, x.n); pl.add(2, `${title}合計`, add(l)); };
  group('販売費及び一般管理費', 'sga', sga!);
  const operating = gross - add(sga!);
  pl.add(1, '営業利益', operating);
  group('営業外収益', 'other-income', oi!);
  group('営業外費用', 'other-expense', oe!);
  const ordinary = operating + add(oi!) - add(oe!);
  pl.add(1, '経常利益', ordinary);
  group('特別利益', 'special-income', si!);
  group('特別損失', 'special-loss', sl!);
  const pretax = ordinary + add(si!) - add(sl!);
  pl.add(1, '税引前当期純利益', pretax);
  pl.add(1, '法人税、住民税及び事業税', add(tax!));
  pl.add(1, '当期純利益', pretax - add(tax!));

  // ---- 株主資本等変動計算書 ----
  const ss = new Form('SS');
  const moveName = (name: string, n: number) => `${name}の${n < 0 ? '取崩' : '積立'}`;
  ss.add(1, '株主資本');
  const part = (level: number, title: string, name: string, x: { opening: number; closing: number; profit: number; other: number }, moves: [string, number][], own = false) => {
    ss.add(level, title, null, own);
    ss.add(level + 1, `当期首残高、${name}`, x.opening, own);
    ss.add(level + 1, `当期変動額、${name}、タイトル項目`, null, own);
    for (const [label, n] of moves) if (n !== 0) ss.add(level + 2, `${label}、${name}`, n, own);
    ss.add(level + 2, `当期変動額合計、${name}`, x.closing - x.opening, own);
    ss.add(level + 1, `当期末残高、${name}`, x.closing, own);
  };
  const join = (l: typeof s.equity) => l.reduce((n, x) => ({ opening: n.opening + x.opening, closing: n.closing + x.closing, profit: n.profit + x.profit, other: n.other + x.other }), { opening: 0, closing: 0, profit: 0, other: 0 });
  if (capital.length > 0) { const x = join(capital); part(2, '資本金', '資本金', x, [['新株の発行', Math.max(0, x.other)]]); }
  if (surplus.length > 0) { const x = join(surplus); ss.add(2, '資本剰余金'); part(3, '資本準備金', '資本準備金', x, [['新株の発行', Math.max(0, x.other)]]); }
  ss.add(2, '利益剰余金');
  if (legal.length > 0) part(3, '利益準備金', '利益準備金', join(legal), [[moveName('利益準備金', join(legal).other), join(legal).other]]);
  ss.add(3, 'その他利益剰余金、株主資本等変動計算書、タイトル項目');
  const moves = join([...legal, ...funds]);
  // 標準の表に、別途積立金の始めと終わりの残高の行が無いので、その 2 行だけは会社の科目にする
  for (const x of funds) {
    if (x.name === '別途積立金') { ss.add(4, '別途積立金、株主資本等変動計算書、タイトル項目'); ss.add(5, '当期首残高、別途積立金', x.opening, true); ss.add(5, '当期変動額、別途積立金、タイトル項目'); if (x.other !== 0) ss.add(6, `${moveName('別途積立金', x.other)}、別途積立金`, x.other); ss.add(6, '当期変動額合計、別途積立金', x.closing - x.opening); ss.add(5, '当期末残高、別途積立金', x.closing, true); } else part(4, x.name, x.name, x, [], true);
  }
  const separate = join(funds.filter((x) => x.name === '別途積立金')).other;
  const paid = retained.other + moves.other;
  part(4, '繰越利益剰余金', '繰越利益剰余金', retained, [['剰余金の配当', paid], [moveName('利益準備金', join(legal).other), -join(legal).other], [moveName('別途積立金', separate), -separate], ['当期純利益', retained.profit]]);
  ss.add(2, '株主資本合計');
  const whole = join(s.equity);
  const issued = Math.max(0, join([...capital, ...surplus]).other);
  ss.add(3, '当期首残高、株主資本', whole.opening);
  ss.add(3, '当期変動額、株主資本、タイトル項目');
  for (const [label, n] of [['新株の発行', issued], ['剰余金の配当', paid], ['当期純利益', retained.profit]] as const) if (n !== 0) ss.add(4, `${label}、株主資本`, n);
  ss.add(4, '当期変動額合計、株主資本', whole.closing - whole.opening);
  ss.add(3, '当期末残高、株主資本', whole.closing);
  ss.add(1, '純資産合計');
  ss.add(2, '当期首残高、純資産', whole.opening);
  ss.add(2, '当期変動額、純資産、タイトル項目');
  ss.add(3, '当期変動額合計、純資産', whole.closing - whole.opening);
  ss.add(2, '当期末残高、純資産', whole.closing);

  // ---- 個別注記表 ----
  const nt = new Form('NT');
  const paras = notesText(b.view, b.ledger, { shares, dividend: Math.max(0, -paid) }).join('\n').split(/\n\n+/);
  const text = (n: number) => (paras.find((p) => p.startsWith(`${n}. `)) ?? '').split('\n').slice(1).map((x) => x.trim()).filter(Boolean).join('\n');
  nt.add(1, '重要な会計方針に係る事項に関する注記', text(1));
  nt.add(1, '貸借対照表に関する注記', text(2));
  nt.add(1, '株主資本等変動計算書に関する注記', text(3));

  const notes = [...s.problems];
  if (assets !== liabilities + equity) notes.push('貸借対照表の左右の合計が合いません');
  const csv = [bs, pl, ss, nt].flatMap((f) => f.lines).map((x) => `${x}\r\n`).join('');
  const bytes = encodeShiftJis(csv);
  if (!csv.includes('〓') && new TextDecoder('shift_jis').decode(bytes).includes('〓')) notes.push('決算書に書けない字があったので「〓」にしました。科目か会社の名前を直してください');
  if (/（　+）/.test(csv)) notes.push('個別注記表に、空けてあるところがあります。e-Tax のソフトに読み込んだ後に埋めてください');
  return { bytes, notes };
}
