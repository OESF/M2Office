/**
 * @file 帳簿の書き出し（仕様書 第58.9節）。決算書（PDF）・仕訳（弥生会計・マネーフォワード クラウド会計の形）・帳簿（Excel）・試算表（PDF）・
 * 証憑と「見直しておくこと」を付けたまとめ（ZIP）・はじめからの持ち出し（ZIP）。
 *
 * 項目の並びと税区分の名前は、各社の公式の説明による（付録 B.11）。**名前が発表されていない税率は、推測の名前で渡さず、入れなかったことを知らせる。**
 */

import JSZip from 'jszip';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import {
  ACCOUNTING_BETA_MARK, ACCOUNTING_BETA_NOTE, BK_ACTION_LABELS, BK_DECIDED_LABELS, BK_DEP_LABELS, BK_LIMITS, BK_SECTION_LABELS, BK_SOURCE_LABELS, bkEntryNumber, bkIsBalance, bkIsDebit,
  type BkAccount, type BkAsset, type BkBudget, type BkMove, type BkUnit, type BkRental, type BkRentalMark, type BkRentalRule, type BkUnitMark, type BkUnitResult, type BkUnitRule, type BkBankAccount, type BkBankRow, type BkBreakdown, type BkOpeningPart, type BkPartyName, type BkRepeat, type BkClosingAnswers, type BkClosingView, type BkCorpAnswers, type BkCtAnswers, type BkFiler, type BkEntry, type BkExportFormat, type BkLine, type BkLoan, type BkMonthResult, type BkOutlookSaved, type BkDeadlineSaved, type BkTaxRecord, type BkPeriod, type BkRule, type BkStatementLine, type BkStatements, type BkTrial, type BkVoucher,
} from '@m2office/shared';
import { encodeShiftJis } from '../expenses/export.js';
import { renderDocx } from '../files/docx.js';
import { embedJapaneseFonts } from '../files/pdf-render.js';
import { renderSheet, renderWorkbook } from '../files/sheet.js';
import { accountOf, bookLines, isExcluded, trialBalance, type Books } from './calc.js';
import type { SubNames } from './parties.js';
import { closingTables, minutesBlocks, type DocTable } from './closing-docs.js';
import { ledgerRows } from './ledger.js';
import type { BkEvent } from './store.js';

/** 書き出しの材料。 */
export interface ExportInput {
  format: BkExportFormat;
  from: string;
  to: string;
  /** 期間の終わりまで締めてあるか */
  closed: boolean;
  company: string;
  books: Books;
  /** 古い順。持ち出しでは、取り消した仕訳も入る */
  entries: BkEntry[];
  banks: BkBankAccount[];
  bankRows: BkBankRow[];
  /** 相手（口座・借入）ごとの内訳と、会計ソフトの「補助科目」に入れる名前（第58.31.7節） */
  parties?: { breakdowns: BkBreakdown[]; subs: SubNames };
  /** 部門ごとの損益と、仕訳の行の分け方（第58.31.6節）。部門を使っていなければ `null` */
  units?: { result: BkUnitResult; split: (e: BkEntry) => { line: BkLine; unit: string }[]; names: Map<string, string> } | null;
  results: BkMonthResult[];
  statements: BkStatements;
  vouchers: BkVoucher[];
  fileOf: (v: BkVoucher) => Promise<Uint8Array | null>;
  /** 月ごとの点検で見つかったこと */
  questions: { month: string; text: string }[];
  taxQuestions: string[];
  events: (BkEvent & { by: string })[];
  periods: BkPeriod[];
  rules: BkRule[];
  /** 決算の書類と議事録のときの、年度の決算の様子と、現金と預金の科目 */
  closing?: { view: BkClosingView; cashIds: ReadonlySet<string> };
  /** 持ち出しのときの、固定資産の台帳と、年度ごとの決算の答え */
  assets?: BkAsset[];
  answers?: { to: string; answers: Partial<BkClosingAnswers> }[];
  /** 申告書に書く会社の情報と、年度ごとの申告の答え（持ち出しだけ） */
  filer?: Partial<BkFiler> | null;
  /** 「年度の見込み」の、年度ごとの会社の答え */
  outlooks?: { to: string; answers: Partial<BkOutlookSaved> }[];
  /** 税の質問と答え（第58.22.7節） */
  taxAnswers?: BkTaxRecord[];
  /** 届出と申告の期限に、会社が入れたこと（第58.23.7節） */
  deadlines?: ({ key: string } & Partial<BkDeadlineSaved>)[];
  /** 借入の契約と返済の予定表（第58.31.8節）と、お金の予定に残したこと */
  loans?: { loan: BkLoan; file: Uint8Array | null }[];
  cash?: Record<string, unknown>;
  /** 毎月の仕訳・相手の名前のまとめ・始めの残高の内訳（第58.31.7節・第58.31.8節） */
  more?: { repeats: BkRepeat[]; names: BkPartyName[]; openingParts: BkOpeningPart[]; rentals: BkRental[]; rentalMarks: BkRentalMark[]; rentalRules: BkRentalRule[]; units: BkUnit[]; unitMarks: BkUnitMark[]; unitRules: BkUnitRule[]; budgets: BkBudget[]; moves: BkMove[] };
  returns?: { consumption: { to: string; answers: Partial<BkCtAnswers> }[]; corporate: { to: string; answers: Partial<BkCorpAnswers> }[] };
  now: Date;
}

type Out = { name: string; mime: string; bytes: Uint8Array; notes: string[] };
type Row = (string | number)[];
export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const csvCell = (v: string | number): string => { const s = String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = (rows: Row[]): string => rows.map((r) => `${r.map(csvCell).join(',')}\r\n`).join('');
const jst = (at: string | null): string => (at ? new Date(Date.parse(at) + 9 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ') : '');
const yen = (n: number): string => `${n.toLocaleString('ja-JP')} 円`;
const monthText = (m: string): string => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
const total = (e: BkEntry): number => e.lines.filter((l) => l.side === 'debit').reduce((n, l) => n + l.amount, 0);

/** 借方と貸方を 1 行ずつの組にする（会計ソフトの 1 行は、借方と貸方の額が同じ）。額の同じ行を先に組み、残りは多いほうを分ける。 */
export function pairLines(lines: BkLine[]): { debit: BkLine; credit: BkLine; amount: number; debitTax: number; creditTax: number }[] {
  const of = (side: BkLine['side']) => lines.filter((l) => l.side === side).map((l) => ({ l, left: l.amount, taxLeft: l.taxAmount }));
  const [ds, cs] = [of('debit'), of('credit')];
  const out: ReturnType<typeof pairLines> = [];
  const join = (d: typeof ds[number], c: typeof ds[number]) => {
    const amount = Math.min(d.left, c.left);
    // 行を分けるときの消費税は額の割合で分け、端数は最後の行に寄せる
    const part = (x: typeof d) => { const t = x.left === amount ? x.taxLeft : Math.floor((x.l.taxAmount * amount) / x.l.amount); x.left -= amount; x.taxLeft -= t; return t; };
    out.push({ debit: d.l, credit: c.l, amount, debitTax: part(d), creditTax: part(c) });
  };
  for (const d of ds) { const c = cs.find((x) => x.left === x.l.amount && x.left === d.left); if (c) join(d, c); }
  for (const d of ds) while (d.left > 0) { const c = cs.find((x) => x.left > 0); if (!c) break; join(d, c); }
  return out;
}

const YAYOI_RATES: Record<number, string> = { 10: '10%', 8: '軽減8%' };
const MF_RATES: Record<number, string> = { 10: '課税仕入 10%', 8: '課税仕入 (軽)8%' };

/** 会計ソフトの形では書けない税率を含む仕訳か。売上の税区分の名前は、マネーフォワードが発表していないため、標準の税率のほかは書けない。 */
export function exportGap(e: BkEntry, format: 'yayoi' | 'moneyforward', exempt: boolean): boolean {
  if (exempt) return false;
  return e.lines.some((l) => (l.tax.kind === 'purchase' || l.tax.kind === 'sales') && !(l.tax.rate in (format === 'yayoi' ? YAYOI_RATES : l.tax.kind === 'sales' ? { 10: '' } : MF_RATES)))
    || e.lines.some((l) => l.tax.kind === 'sales-export' || (format === 'moneyforward' && l.tax.kind === 'sales-exempt'));
}

/** 弥生会計の税区分（税抜は「内」、税込は「込」）。登録番号を確かめていないものは区分を書かず、弥生会計の自動の判定に任せる。 */
export function yayoiTaxName(l: BkLine, excluded: boolean, exempt: boolean): string {
  if (exempt || l.tax.kind === 'none') return '対象外';
  if (l.tax.kind === 'sales-exempt') return '非課売上';
  const rate = YAYOI_RATES[l.tax.rate]!;
  const way = excluded ? '内' : '込';
  if (l.tax.kind === 'sales') return `${l.side === 'debit' ? '課税売返' : '課税売上'}${way}${rate}`;
  return `課対仕入${way}${rate}${!l.tax.verified ? '' : l.tax.deduct === 100 ? '適格' : l.tax.deduct === 0 ? '控不' : `区分${l.tax.deduct}%`}`;
}

const text = (e: BkEntry, max: number): string => [e.party, e.memo].map((v) => v.replace(/[,"\s]+/g, ' ').trim()).filter((v, i, a) => v && a.indexOf(v) === i).join(' ').slice(0, max - 8) + ` ${bkEntryNumber(e.no)}`;

/** 補助科目を入れない名前。 */
const plainNames = (books: Books): SubNames => { const names = new Map(books.accounts.map((a) => [a.id, a.name])); return (_e, l) => ({ account: names.get(l.accountId) ?? '', sub: '' }); };
/** 補助科目の名前（会計ソフトの取り込みを壊す記号と、長すぎる分を除く）。 */
const subText = (v: string, max: number): string => v.replace(/[,"\s]+/g, ' ').trim().slice(0, max);

/** 会計ソフトの「部門」の欄の名前。上限は、弥生会計が半角 24 桁（全角 12 字）、マネーフォワードが 20 字。短くして同じになる名前には、番号を付ける。 */
export function unitNames(names: ReadonlyMap<string, string>, width: number): Map<string, string> {
  const size = (s: string) => [...s].reduce((n, ch) => n + (/[\u0020-\u007e\uff61-\uff9f]/.test(ch) ? 1 : 2), 0);
  const cut = (s: string, max: number) => { let t = s; while (size(t) > max) t = [...t].slice(0, -1).join(''); return t; };
  const used = new Set<string>();
  return new Map([...names].map(([id, name]) => {
    const clean = name.replace(/[,"\s]+/g, ' ').trim();
    let out = cut(clean, width);
    for (let n = 2; used.has(out); n += 1) out = `${cut(clean, width - String(n).length)}${n}`;
    used.add(out);
    return [id, out];
  }));
}

/** 部門ごとに行を分けた仕訳と、行から部門の名前を引く関数。 */
function withUnits(entries: BkEntry[], units: NonNullable<ExportInput['units']>, width: number): { entries: BkEntry[]; unitOf: (l: BkLine) => string } {
  const names = unitNames(units.names, width);
  const of = new Map<BkLine, string>();
  return {
    entries: entries.map((e) => ({ ...e, lines: units.split(e).map(({ line, unit }) => { if (unit) of.set(line, names.get(unit) ?? ''); return line; }) })),
    unitOf: (l) => of.get(l) ?? '',
  };
}

/** 弥生インポート形式（25 項目・見出しなし）。複合の仕訳は、借方と貸方の同じ額の行に分ける。 */
export function yayoiJournal(entries: BkEntry[], books: Books, subs: SubNames = plainNames(books), unitOf: (l: BkLine) => string = () => ''): string {
  const [excluded, exempt] = [isExcluded(books.settings), books.settings.taxpayer === 'exempt'];
  const side = (e: BkEntry, l: BkLine, amount: number, tax: number): Row => { const n = subs(e, l); return [n.account.slice(0, 24), subText(n.sub, 24), unitOf(l), yayoiTaxName(l, excluded, exempt), amount,
    excluded && (l.tax.kind === 'sales' || (l.tax.kind === 'purchase' && l.tax.deduct === 100)) ? tax : '']; };
  return toCsv(entries.flatMap((e) => pairLines(e.lines).map((p): Row => ['2000', '', '', e.date.replace(/-/g, '/'), ...side(e, p.debit, p.amount, p.debitTax), ...side(e, p.credit, p.amount, p.creditTax), text(e, 64), '', '', '0', '', '', '', '', 'no'])));
}

const MF_HEAD = ['取引No', '取引日', '借方勘定科目', '借方補助科目', '借方部門', '借方取引先', '借方税区分', '借方インボイス', '借方金額(円)', '借方税額',
  '貸方勘定科目', '貸方補助科目', '貸方部門', '貸方取引先', '貸方税区分', '貸方インボイス', '貸方金額(円)', '貸方税額',
  '摘要', '仕訳メモ', 'タグ', 'MF仕訳タイプ', '決算整理仕訳', '作成日時', '作成者', '最終更新日時', '最終更新者'];

/** マネーフォワード クラウド会計の仕訳帳のインポートの形。同じ仕訳の行は、同じ取引 No にする。売上の税区分は書かず、マネーフォワードの科目の既定に任せる。 */
export function moneyForwardJournal(entries: BkEntry[], books: Books, subs: SubNames = plainNames(books), unitOf: (l: BkLine) => string = () => ''): string {
  const exempt = books.settings.taxpayer === 'exempt';
  // 「取引先」の欄は、マネーフォワードに無い名前を足せないので空けておき、名前は補助科目に入れる
  const side = (e: BkEntry, l: BkLine, amount: number): Row => { const n = subs(e, l); return [n.account, subText(n.sub, 40), unitOf(l), '', exempt || l.tax.kind === 'none' ? '対象外' : l.tax.kind === 'purchase' ? MF_RATES[l.tax.rate]! : '',
    exempt || l.tax.kind !== 'purchase' || !l.tax.verified ? '' : l.tax.deduct === 100 ? '適格' : l.tax.deduct === 0 ? '控除なし' : `${l.tax.deduct}％控除`, amount, '']; };
  return toCsv([MF_HEAD, ...entries.flatMap((e, n) => pairLines(e.lines).map((p): Row => [n + 1, e.date.replace(/-/g, '/'), ...side(e, p.debit, p.amount), ...side(e, p.credit, p.amount), text(e, 200), '', '', '', '', '', '', '', '']))]);
}

const taxText = (l: BkLine): string => (l.tax.kind === 'none' ? '対象外' : l.tax.kind === 'sales-exempt' ? '非課税の売上' : l.tax.kind === 'sales-export' ? '輸出などの免税の売上' : l.tax.kind === 'sales' ? `売上 ${l.tax.rate}%`
  : `仕入 ${l.tax.rate}%${l.tax.deduct === 100 ? '' : l.tax.deduct === 0 ? '・控除なし' : `・${l.tax.deduct}% 控除`}${l.tax.verified ? '' : '・登録番号は未確認'}`);

const JOURNAL_COLUMNS = ['番号', '日付', '相手', '摘要', '借方・貸方', '科目', '額', '税の区分', '額に含まれる消費税', 'もと', '決め方', 'わけ', '証憑', '取り消した日時'];

/** 仕訳帳の行。 */
function journalRows(entries: BkEntry[], accounts: BkAccount[], files: Map<string, string>): Row[] {
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  return entries.flatMap((e) => e.lines.map((l) => [bkEntryNumber(e.no), e.date, e.party, e.memo, l.side === 'debit' ? '借方' : '貸方', names.get(l.accountId) ?? '', l.amount, taxText(l), l.tax.kind === 'none' ? '' : l.taxAmount,
    BK_SOURCE_LABELS[e.source], BK_DECIDED_LABELS[e.decided], e.reason, e.voucherId ? files.get(e.voucherId) ?? '' : '', jst(e.voidedAt)]));
}

/** 相手ごとの内訳の行。科目ごとに合計を付ける（試算表のその科目と同じ額）。 */
const breakdownRows = (list: BkBreakdown[]): Row[] => list.flatMap((b) => [
  ...[...b.rows, ...(b.rest ? [b.rest] : [])].map((r): Row => [b.name, r.name, r.opening, r.debit, r.credit, r.closing]), [b.name, '合計', b.total.opening, b.total.debit, b.total.credit, b.total.closing] as Row]);

export const TRIAL_COLUMNS = ['区分', '科目', '前からの残高', '借方', '貸方', '終わりの残高'];
export const trialRows = (t: BkTrial): Row[] => [...t.rows.map((r): Row => [BK_SECTION_LABELS[r.section], r.name, r.opening, r.debit, r.credit, r.closing]), ['', '合計', '', t.debit, t.credit, ''], ['', '期間の利益（決算の前）', '', '', '', t.profit]];

/** 月の推移の行（画面と PDF と Excel で同じ並びにする）。 */
export const RESULT_LINES: [keyof BkMonthResult, string][] = [['sales', '売上高'], ['cogs', '売上原価'], ['gross', '粗利'], ['sga', '販売費と管理費'], ['operating', '営業の利益'], ['ordinary', '経常の利益'], ['profit', '利益（決算の前）'],
  ['cash', '月末の現金と預金'], ['receivable', '月末の売掛'], ['payable', '月末の買掛と未払']];
export const resultRows = (list: BkMonthResult[]): Row[] => RESULT_LINES.map(([k, label], i) => [label, ...list.map((r) => r[k] as number), i < 7 ? list.reduce((n, r) => n + (r[k] as number), 0) : '']);

/** 部門ごとの損益の行。 */
const unitRows = (r: BkUnitResult): Row[] => [
  ...r.rows.map((x): Row => [x.name, ...x.amounts, x.total]), ['売上の合計', ...r.sales, r.total.sales], ['費用の合計', ...r.costs, r.total.costs], ['部門の利益', ...r.profit, r.total.profit],
];

async function workbook(i: ExportInput, files: Map<string, string>): Promise<Uint8Array> {
  const { accounts } = i.books;
  const live = i.entries.filter((e) => !e.voidedAt && e.source !== 'opening');
  const used = new Set(live.flatMap((e) => bookLines(e.lines, i.books.settings, accounts).map((l) => l.accountId)));
  const trial = trialBalance(i.books, i.from, i.to, true);
  for (const r of trial.rows) used.add(r.accountId);
  const money = new Set([accountOf(accounts, 'cash'), ...i.banks.map((b) => b.accountId)]);
  const ledger = (list: BkAccount[]): Row[] => list.flatMap((a) => {
    const l = ledgerRows(a, live, i.books, i.from, i.to);
    return [[a.name, '', '', '', '前からの残高', '', '', '', l.opening] as Row, ...l.rows.map((r): Row => [a.name, r.date, bkEntryNumber(r.no), r.party, r.memo, r.other, r.debit || '', r.credit || '', r.balance])];
  });
  const LEDGER = ['科目', '日付', '番号', '相手', '摘要', '相手の科目', '借方', '貸方', '残高'];
  const s = i.statements;
  return renderWorkbook([
    { title: '貸借対照表', columns: ['科目', '額'], rows: statementRows([...s.balance.assets, ...s.balance.liabilities]) },
    { title: '損益計算書', columns: ['科目', '額'], rows: statementRows(s.income) },
    { title: '株主資本等変動計算書', columns: EQUITY_COLUMNS, rows: s.equity.map((e) => [e.name, e.opening, e.profit, e.other, e.closing]) },
    { title: 'キャッシュフロー計算書', columns: ['', '額'], rows: statementRows(s.cashflow) },
    { title: '試算表', columns: TRIAL_COLUMNS, rows: trialRows(trial) },
    ...(i.parties ? [{ title: '相手ごとの内訳', columns: ['科目', '相手・口座・借入', '始めの残り', '借方', '貸方', '終わりの残り'], rows: breakdownRows(i.parties.breakdowns) }] : []),
    ...(i.units ? [{ title: '部門ごと', columns: ['科目', ...i.units.result.units.map((u) => u.name), '会社'], rows: unitRows(i.units.result) }] : []),
    { title: '月の推移', columns: ['', ...i.results.map((r) => `${r.month}${r.closed ? '' : '（締め前）'}`), '合計'], rows: resultRows(i.results) },
    { title: '仕訳帳', columns: JOURNAL_COLUMNS.slice(0, -1), rows: journalRows(live, accounts, files).map((r) => r.slice(0, -1)) },
    { title: '総勘定元帳', columns: LEDGER, rows: ledger(accounts.filter((a) => used.has(a.id))) },
    { title: '出納帳', columns: LEDGER, rows: ledger(accounts.filter((a) => money.has(a.id) && used.has(a.id))) },
  ]);
}

const INK = rgb(0.1, 0.1, 0.12);
const GREY = rgb(0.45, 0.45, 0.5);
const MARK = rgb(0.75, 0.2, 0.1);

/** 表を、ページをまたいで描く。 */
export class TablePdf {
  private page!: PDFPage;
  private y = 0;
  constructor(private readonly pdf: PDFDocument, private readonly font: PDFFont, private readonly bold: PDFFont, private readonly fit: (t: string) => string, private readonly size: [number, number], private readonly foot: string) {}

  start(title: string, sub: string): void {
    this.page = this.pdf.addPage(this.size);
    this.y = this.size[1] - 44;
    this.put(title, 36, 15, this.bold);
    // 画面から離れた紙でも、評価用の数字だと分かるようにする（第58.28節）
    this.put(ACCOUNTING_BETA_MARK, 0, 9, this.bold, MARK, this.size[0] - 36);
    this.y -= 16;
    this.put(sub, 36, 8.5, this.font, GREY);
    this.page.drawText(this.fit(this.foot), { x: 36, y: 22, size: 7.5, font: this.font, color: GREY });
    this.y -= 18;
  }

  private put(t: string, x: number, size: number, font: PDFFont, color = INK, right?: number): void {
    const shown = this.fit(t);
    this.page.drawText(shown, { x: right === undefined ? x : right - font.widthOfTextAtSize(shown, size), y: this.y, size, font, color });
  }

  /** @param widths 列の幅。2 列目からは右にそろえる（`left` の列を除く） */
  table(title: string, sub: string, head: string[], rows: { cells: string[]; strong?: boolean; band?: boolean }[], widths: number[], left: number, size = 8): void {
    const header = () => { this.row(head, widths, left, size, true, true); };
    header();
    for (const r of rows) {
      if (this.y < 48) { this.start(title, sub); header(); }
      this.row(r.cells, widths, left, size, !!r.strong, !!r.band);
    }
  }

  /** 文の見出しを描く。ページの終わりに見出しだけが残らないよう、2 行分の場所を取る。 */
  head(title: string, sub: string, label: string): void {
    if (this.y < 84) this.start(title, sub);
    this.put(label, 36, 11, this.bold);
    this.y -= 19;
  }

  /** 文を、幅で折り返して描く。 */
  text(title: string, sub: string, lines: string[], size = 9): void {
    for (const l of lines) {
      let rest = this.fit(l);
      do {
        let n = rest.length;
        while (n > 1 && this.font.widthOfTextAtSize(rest.slice(0, n), size) > this.size[0] - 72) n -= 1;
        // 句読点と閉じる括弧は、行の初めに置かない（余白に 2 文字まで出す）
        for (let k = 0; k < 2 && n < rest.length && '、。，．）」』】％%'.includes(rest[n]!); k++) n += 1;
        if (this.y < 48) this.start(title, sub);
        if (n > 0) this.put(rest.slice(0, n), 36, size, this.font);
        this.y -= size + 7;
        rest = rest.slice(n).trimStart();
      } while (rest);
    }
  }

  private row(cells: string[], widths: number[], left: number, size: number, strong: boolean, band: boolean): void {
    const font = strong ? this.bold : this.font;
    const h = size + 6;
    const wide = widths.reduce((n, w) => n + w, 0);
    if (band) this.page.drawRectangle({ x: 36, y: this.y - 4, width: wide, height: h, color: rgb(0.94, 0.95, 0.97) });
    let x = 36;
    cells.forEach((c, i) => {
      const w = widths[i]!;
      let t = this.fit(c);
      while (t.length > 1 && font.widthOfTextAtSize(t, size) > w - 6) t = t.slice(0, -1);
      if (i < left) this.put(t, x + 3, size, font); else this.put(t, 0, size, font, INK, x + w - 3);
      x += w;
    });
    this.page.drawLine({ start: { x: 36, y: this.y - 4 }, end: { x: 36 + wide, y: this.y - 4 }, thickness: 0.4, color: rgb(0.85, 0.86, 0.9) });
    this.y -= h;
  }
}

/** 表を描く PDF。書体は 1 つで約 1.5 MB あるので、いくつもの書類を続けるときも 1 回だけ埋め込む。 */
export interface PdfKit {
  pdf: PDFDocument;
  /** 新しい書類を始める。`size` は紙の大きさ、`foot` は足の注記 */
  table: (size: [number, number], foot: string) => TablePdf;
}

/** 空の PDF を開く。 */
export async function openPdf(): Promise<PdfKit> {
  const pdf = await PDFDocument.create();
  const { font, fit } = await embedJapaneseFonts(pdf);
  const { font: bold } = await embedJapaneseFonts(pdf, 'bold');
  return { pdf, table: (size, foot) => new TablePdf(pdf, font, bold, fit, size, foot) };
}

/** 試算表と月の推移の材料。 */
type TrialInput = Pick<ExportInput, 'books' | 'from' | 'to' | 'results' | 'company' | 'closed' | 'now'>;

/** 試算表と月の推移の PDF。 */
export async function trialPdf(i: TrialInput): Promise<Uint8Array> {
  const kit = await openPdf();
  drawTrial(kit, i);
  return kit.pdf.save();
}

/** 試算表と月の推移を描く。 */
export function drawTrial(kit: PdfKit, i: TrialInput): void {
  const num = (n: number) => (n === 0 ? '' : n < 0 ? `△${Math.abs(n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));
  const foot = `決算の前の数字です（減価償却と税金の計算が入っていないことがあります）。${isExcluded(i.books.settings) ? '税抜' : '税込'}で記帳。${jst(i.now.toISOString()).slice(0, 10)} に M2Office で作成`;
  const period = `${i.company ? `${i.company}　` : ''}${monthText(i.from)} から ${monthText(i.to)}${i.closed ? '' : '（まだ締めていない月を含みます）'}　単位: 円`;
  const t = trialBalance(i.books, i.from, i.to, true);
  const tall = kit.table([595, 842], foot);
  tall.start('試算表', period);
  const rows = t.rows.flatMap((r, n): { cells: string[]; strong?: boolean; band?: boolean }[] => [
    ...(n === 0 || t.rows[n - 1]!.section !== r.section ? [{ cells: [`${bkIsBalance(r.section) ? '貸借対照表' : '損益計算書'}・${BK_SECTION_LABELS[r.section]}（${bkIsDebit(r.section) ? '借方' : '貸方'}の科目）`], strong: true }] : []),
    { cells: [r.name, num(r.opening), num(r.debit), num(r.credit), num(r.closing)] },
  ]);
  tall.table('試算表', period, ['科目', '前からの残高', '借方', '貸方', '終わりの残高'], [...rows, { cells: ['合計', '', num(t.debit), num(t.credit), ''], strong: true, band: true }, { cells: ['期間の利益（決算の前）', '', '', '', num(t.profit)], strong: true, band: true }], [203, 80, 80, 80, 80], 1);
  for (let n = 0; n < i.results.length; n += 12) {
    const list = i.results.slice(n, n + 12);
    const side = kit.table([842, 595], foot);
    side.start('月の推移', period);
    const w = Math.min(90, (770 - 100) / (list.length + 1));
    side.table('月の推移', period, ['', ...list.map((r) => `${Number(r.month.slice(5))} 月${r.closed ? '' : '*'}`), '合計'],
      resultRows(list).map((r, k) => ({ cells: r.map((c) => (typeof c === 'number' ? num(c) : c)), strong: ['粗利', '営業の利益', '利益（決算の前）'].includes(String(r[0])), band: k === 7 })), [100, ...Array<number>(list.length + 1).fill(w)], 1, 7.5);
  }
}

/** 決算書の行を、表の行にする（字下げは全角の空白）。 */
export const statementRows = (list: BkStatementLine[]): Row[] => list.map((l) => [`${'　'.repeat(l.level)}${l.label}`, l.amount ?? '']);
export const EQUITY_COLUMNS = ['', '始めの残高', '当期純利益', 'そのほかの動き', '終わりの残高'];

/** 決算書の PDF（貸借対照表・損益計算書・株主資本等変動計算書・キャッシュフロー計算書）。`more` の表を、その後に続ける。 */
export async function statementsPdf(s: BkStatements, excluded: boolean, now: Date, more: DocTable[] = []): Promise<Uint8Array> {
  const kit = await openPdf();
  drawStatements(kit, s, excluded, now, more);
  return kit.pdf.save();
}

/** 決算書を描く。 */
export function drawStatements(kit: PdfKit, s: BkStatements, excluded: boolean, now: Date, more: DocTable[] = []): void {
  const num = (n: number | null) => (n === null ? '' : n < 0 ? `△${Math.abs(n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));
  const state = s.locked ? '' : s.closed ? '（年度を閉じる前）' : '（締める前の月を含みます）';
  const foot = `${s.locked ? '' : '年度を閉じる前の数字です。'}${excluded ? '税抜' : '税込'}で記帳。${[...s.problems, ...s.notes].map((p) => `${p}。`).join('')}${jst(now.toISOString()).slice(0, 10)} に M2Office で作成`;
  const period = `${s.company ? `${s.company}　` : ''}${monthText(s.from)} から ${monthText(s.to)}${state}　単位: 円`;
  const doc = kit.table([595, 842], foot);
  const rows = (list: BkStatementLine[]) => list.map((l) => ({ cells: [`${'　'.repeat(l.level)}${l.label}`, num(l.amount)], strong: l.strong, band: l.strong && l.level === 0 && l.amount !== null }));
  const page = (title: string, sub: string, head: string[], body: Parameters<TablePdf['table']>[3], widths: number[]) => { doc.start(title, sub); doc.table(title, sub, head, body, widths, 1, 9); };
  const at = `${s.company ? `${s.company}　` : ''}${monthText(s.to)}末${state}　単位: 円`;
  page('貸借対照表', at, ['資産の部', '額'], rows(s.balance.assets), [383, 140]);
  page('貸借対照表', at, ['負債と純資産の部', '額'], rows(s.balance.liabilities), [383, 140]);
  page('損益計算書', period, ['', '額'], rows(s.income), [383, 140]);
  page('株主資本等変動計算書', period, EQUITY_COLUMNS, s.equity.map((e) => ({ cells: [e.name, num(e.opening), num(e.profit), num(e.other), num(e.closing)] })), [143, 95, 95, 95, 95]);
  page('キャッシュフロー計算書（間接法）', period, ['', '額'], rows(s.cashflow), [383, 140]);
  for (const t of more) {
    doc.start(t.title, t.sub);
    if (t.head.length > 0 && t.rows.length > 0) { doc.table(t.title, t.sub, t.head, t.rows, t.widths, t.left, 7.5); doc.text(t.title, t.sub, [''], 4); }
    doc.text(t.title, t.sub, t.notes ?? [], 9);
  }
}

/** 「見直しておくこと」の文。 */
export function questionsText(i: Pick<ExportInput, 'books' | 'entries' | 'statements' | 'questions' | 'taxQuestions' | 'company' | 'from' | 'to' | 'closed'>): string {
  const { accounts } = i.books;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const live = i.entries.filter((e) => !e.voidedAt && e.source !== 'opening');
  const one = (e: BkEntry) => `- ${bkEntryNumber(e.no)} ${e.date} ${[e.party, e.memo].filter(Boolean).join(' ')} ${yen(total(e))}${e.reason ? `（${e.reason}）` : ''}`;
  const part = (title: string, list: BkEntry[]) => (list.length > 0 ? [`■ ${title}（${list.length} 件）`, ...list.slice(0, 200).map(one), ''] : []);
  const uses = (...ids: string[]) => (e: BkEntry) => e.lines.some((l) => ids.includes(l.accountId));
  const suspense = [accountOf(accounts, 'suspense-paid'), accountOf(accounts, 'suspense-received')];
  // 資産にするかどうかで迷うのは、物と修理・ソフトウェアの買い物
  const goods = (l: BkLine) => l.side === 'debit' && l.amount >= BK_LIMITS.large && (['supplies', 'repair', 'misc', 'books', 'advertising'].includes(l.accountId) || byId.get(l.accountId)?.section === 'fixed-asset');
  return [
    `${i.company} 帳簿で見直しておくこと`, `${monthText(i.from)} から ${monthText(i.to)}${i.closed ? '' : '（まだ締めていない月を含みます）'}`,
    ACCOUNTING_BETA_NOTE,
    '番号（B00001 など）は、仕訳の摘要の終わりと、書類のファイルの名前に付けた番号と同じです。', '',
    ...(i.taxQuestions.length > 0 ? ['■ 税金のことで確かめること', ...i.taxQuestions.map((q) => `- ${q}`), ''] : []),
    ...(i.books.settings.taxpayer === null ? ['■ 会社の設定', '- 消費税の扱い（課税か免税か・原則か簡易か・税込か税抜か）が決まっていません。「設定」で選んでください', ''] : []),
    ...part('何のお金か決まっていないもの（仮払金・仮受金）', live.filter(uses(...suspense))),
    ...part('AI が科目を決め、まだ人が見ていないもの', live.filter((e) => e.decided === 'ai' && !e.reviewedAt)),
    ...part('額に差のあるまま請求書につないだもの（手数料・一部の入金・まとめた振込）', live.filter((e) => e.decided === 'near' && !e.reviewedAt)),
    ...part(`${yen(BK_LIMITS.large)}以上の買い物（資産にするかどうか）`, live.filter((e) => e.lines.some(goods))),
    ...part('役員や会社の貸し借り', live.filter(uses('officer-loan', 'loan-receivable'))),
    ...part('消費税のかからない売上（非課税か不課税か）', live.filter((e) => e.source === 'invoice' && e.lines.some((l) => l.accountId === accountOf(accounts, 'sales') && l.tax.kind === 'none'))),
    ...(i.questions.length > 0 ? ['■ 月ごとの点検で見つかったこと', ...i.questions.map((q) => `- ${monthText(q.month)}: ${q.text}`), ''] : []),
    ...(i.statements.locked ? [] : ['年度を閉じる前の数字です。減価償却・棚卸・税金などの決算の仕訳が、まだ入っていないことがあります。']),
  ].join('\r\n');
}

/** 証憑のファイルの名前（仕訳の番号・日付・相手・額）。 */
export function voucherFileName(v: BkVoucher, e: BkEntry | undefined): string {
  const safe = (s: string) => s.replace(/[\\/:*?"<>|\s.\u0000-\u001f]+/g, '_').slice(0, 30);
  return `${e ? bkEntryNumber(e.no) : '仕訳なし'}_${v.date ?? '日付なし'}_${safe(v.party) || '相手なし'}_${v.amount ?? 0}円_${v.id.slice(0, 6)}.${v.kind === 'jpeg' ? 'jpg' : v.kind}`;
}

/** まとめの ZIP に入れる証憑の合計の上限（バイト）。 */
const ZIP_BYTES = 800 * 1024 * 1024;

/** ファイルを作る。会計ソフトの形に入れられなかったものは `notes` で知らせる。 */
export async function buildExport(i: ExportInput): Promise<Out | { error: string }> {
  const period = `${i.from.replace('-', '')}-${i.to.replace('-', '')}`;
  const { settings } = i.books;
  const exempt = settings.taxpayer === 'exempt';
  // 始めの残高は、会計ソフトの側にあるので渡さない（二重になるため）
  const live = i.entries.filter((e) => !e.voidedAt && e.source !== 'opening');
  const journal = (format: 'yayoi' | 'moneyforward'): { bytes: Uint8Array; notes: string[] } => {
    const held = live.filter((e) => exportGap(e, format, exempt));
    const list = live.filter((e) => !held.includes(e));
    const notes = [
      ...(held.length > 0 ? [`${format === 'yayoi' ? '弥生会計' : 'マネーフォワード'}の仕訳に入れていないものが ${held.length} 件あります（${held.slice(0, 5).map((e) => bkEntryNumber(e.no)).join('・')}${held.length > 5 ? ' ほか' : ''}）。会計ソフトの税区分の名前が発表されていない税率のためです。会計ソフトに手で入れてください`] : []),
    ];
    const u = i.units ? withUnits(list, i.units, format === 'yayoi' ? 24 : 40) : { entries: list, unitOf: undefined };
    return { bytes: encodeShiftJis((format === 'yayoi' ? yayoiJournal : moneyForwardJournal)(u.entries, i.books, i.parties?.subs, u.unitOf)), notes };
  };
  const common = ['科目の名前が会計ソフトと違うと取り込めません。会計ソフトの科目の名前に、そろえてください', '補助科目の欄に、相手と口座の名前が入っています。会計ソフトに無い名前は、取り込むときの画面で、作るか、いまの補助科目に合わせるかを選んでください', ...(i.closed ? [] : ['まだ締めていない月が入っています。数字は変わることがあります'])];
  const unitNote = i.units ? ['部門の欄に、M2Office の部門の名前が入っています。会計ソフトに無い部門は、取り込むときの画面で作ってください。弥生会計のスタンダードと、やよいの青色申告では、部門は取り込めません'] : [];
  if (i.format === 'yayoi' || i.format === 'moneyforward') {
    const j = journal(i.format);
    return { name: `仕訳_${i.format === 'yayoi' ? '弥生' : 'マネーフォワード'}_${period}.csv`, mime: 'text/csv; charset=Shift_JIS', bytes: j.bytes, notes: [...j.notes, ...unitNote, ...common] };
  }
  if (i.format === 'xlsx') return { name: `帳簿_${period}.xlsx`, mime: XLSX, bytes: await workbook(i, new Map()), notes: common.slice(2) };
  if (i.format === 'statements') return { name: `決算書_${period}.pdf`, mime: 'application/pdf', bytes: await statementsPdf(i.statements, isExcluded(settings), i.now), notes: [...i.statements.problems, ...common.slice(2)] };
  if (i.format === 'closing' || i.format === 'minutes') {
    if (!i.closing) return { error: '年度を選んでください' };
    const { view, cashIds } = i.closing;
    const left = view.steps.filter((x) => x.state === 'todo' || x.state === 'stale').length;
    const notes = [...i.statements.problems, ...(left > 0 ? [`「決算」に、まだ終わっていない項目が ${left} つあります。数字は変わることがあります`] : []), '（　）のところは、会社で書き足してください'];
    if (i.format === 'minutes') {
      const m = minutesBlocks(i.statements, i.books, view);
      return { name: `株主総会議事録_${period}.docx`, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', bytes: await renderDocx(m.title, m.blocks), notes };
    }
    return { name: `決算の書類_${period}.pdf`, mime: 'application/pdf', bytes: await statementsPdf(i.statements, isExcluded(settings), i.now, closingTables(view, i.books, i.entries, cashIds, i.company)), notes };
  }
  if (i.format === 'pdf') return { name: `試算表_${period}.pdf`, mime: 'application/pdf', bytes: await trialPdf(i), notes: common.slice(2) };
  if (i.format !== 'zip' && i.format !== 'archive') return { error: '書き出しの形を選んでください' };

  if (i.vouchers.reduce((n, v) => n + v.bytes, 0) > ZIP_BYTES) return { error: '書類が多すぎます。期間を短くしてください' };
  const zip = new JSZip();
  const owner = new Map(i.entries.filter((e) => e.voucherId && !e.voidedAt).map((e) => [e.voucherId!, e]));
  const names = new Map(i.vouchers.map((v) => [v.id, voucherFileName(v, owner.get(v.id))]));
  const lost: string[] = [];
  for (const v of i.vouchers) {
    const bytes = await i.fileOf(v);
    if (bytes) zip.file(`書類/${names.get(v.id)!}`, bytes, { compression: 'STORE' }); else lost.push(names.get(v.id)!);
  }
  if (lost.length > 0) zip.file('見つからなかった書類.txt', lost.join('\r\n'));
  zip.file(`帳簿_${period}.xlsx`, await workbook(i, names));
  zip.file(`試算表_${period}.pdf`, await trialPdf(i));
  zip.file(`決算書_${period}.pdf`, await statementsPdf(i.statements, isExcluded(settings), i.now));
  const [y, m] = [journal('yayoi'), journal('moneyforward')];
  zip.file(`仕訳_弥生_${period}.csv`, y.bytes);
  zip.file(`仕訳_マネーフォワード_${period}.csv`, m.bytes);
  const banks = new Map(i.banks.map((b) => [b.id, b.name]));
  const entryNo = new Map(i.entries.map((e) => [e.id, bkEntryNumber(e.no)]));
  zip.file(`明細_${period}.csv`, await renderSheet('明細', ['口座', '日付', '摘要', '増減', '残高', '仕訳の番号'], i.bankRows.map((r) => [banks.get(r.bankAccountId) ?? '', r.date, r.description, r.amount, r.balance ?? '', r.entryId ? entryNo.get(r.entryId) ?? '' : '']), 'csv'));
  const notes = [...y.notes, ...m.notes, ...unitNote, ...common];
  if (i.format === 'zip') {
    zip.file('見直しておくこと.txt', `\ufeff${questionsText(i)}${notes.length > 0 ? `\r\n\r\n■ ファイルについて\r\n${notes.map((n) => `- ${n}`).join('\r\n')}` : ''}`);
    return { name: `帳簿のまとめ_${period}.zip`, mime: 'application/zip', bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), notes };
  }
  zip.file('仕訳のすべて.csv', await renderSheet('仕訳', JOURNAL_COLUMNS, journalRows(i.entries, i.books.accounts, names), 'csv'));
  zip.file('科目.csv', await renderSheet('科目', ['ID', '名前', '区分', '使っているか'], i.books.accounts.map((a) => [a.id, a.name, BK_SECTION_LABELS[a.section], a.active ? 'はい' : 'いいえ']), 'csv'));
  zip.file('書類の記録.csv', await renderSheet('書類', ['ファイル', 'ハッシュ（SHA-256）', '日付', '相手', '額', '登録番号', '支払期限', '入れた日時'], i.vouchers.map((v) => [names.get(v.id)!, v.sha256, v.date ?? '', v.party, v.amount ?? '', v.invoiceNumber, v.dueOn ?? '', jst(v.uploadedAt)]), 'csv'));
  zip.file('操作の記録.csv', await renderSheet('操作の記録', ['日時', '操作', '人', '仕訳の番号', '中身'], i.events.map((e) => [jst(e.at), BK_ACTION_LABELS[e.action] ?? e.action, e.by, entryNo.get(e.entryId) ?? '', Object.keys(e.detail).length > 0 ? JSON.stringify(e.detail) : '']), 'csv'));
  zip.file('締めの記録.csv', await renderSheet('締め', ['月', '状態', '日時'], i.periods.map((p) => [p.month, p.status === 'locked' ? '年度を閉じた' : '締めた', jst(p.closedAt)]), 'csv'));
  const name = (id: string | null) => i.books.accounts.find((a) => a.id === id)?.name ?? '';
  zip.file('固定資産の台帳.csv', await renderSheet('固定資産', ['名前', '科目', '買った日', '使い始めた日', '取得価額', '方法', '法定の耐用年数', '使う耐用年数', '中古の月数', '引き継いだ年度', '引き継いだ価額', '手で入れた償却費', '除却か売却', 'その額', 'もとの仕訳', 'メモ'],
    (i.assets ?? []).map((a) => [a.name, name(a.accountId), a.acquiredOn, a.serviceOn, a.cost, BK_DEP_LABELS[a.method], a.legalYears ?? '', a.lifeYears ?? '', a.usedMonths ?? '', a.openingMonth ?? '', a.openingBook ?? '', Object.entries(a.manual).map(([k, v]) => `${k}: ${v}`).join(' / '),
      a.disposal ? `${a.disposal.on} ${a.disposal.kind === 'sale' ? '売却' : '除却'}` : '', a.disposal?.amount ?? '', a.entryId ? entryNo.get(a.entryId) ?? '' : '', a.note]), 'csv'));
  zip.file('決算の答え.json', JSON.stringify(i.answers ?? [], null, 2));
  zip.file('税の質問と答え.json', JSON.stringify(i.taxAnswers ?? [], null, 2));
  zip.file('期限の記録.json', JSON.stringify(i.deadlines ?? [], null, 2));
  zip.file('年度の見込み.json', JSON.stringify(i.outlooks ?? [], null, 2));
  zip.file('お金の予定.json', JSON.stringify(i.cash ?? {}, null, 2));
  if (i.more) { zip.file('毎月の仕訳.json', JSON.stringify(i.more.repeats, null, 2)); zip.file('相手の名前のまとめ.json', JSON.stringify(i.more.names, null, 2)); zip.file('始めの残高の内訳.json', JSON.stringify(i.more.openingParts, null, 2));
    if (i.more.rentals.length > 0) zip.file('不動産.json', JSON.stringify({ rentals: i.more.rentals, rules: i.more.rentalRules, marks: i.more.rentalMarks }, null, 2));
    zip.file('部門.json', JSON.stringify({ units: i.more.units, rules: i.more.unitRules, marks: i.more.unitMarks }, null, 2)); zip.file('予算.json', JSON.stringify(i.more.budgets, null, 2)); zip.file('選んだ打ち手.json', JSON.stringify(i.more.moves, null, 2)); }
  for (const [n, { loan, file }] of (i.loans ?? []).entries()) {
    const head = `借入/${String(n + 1).padStart(2, '0')}_${loan.lender.replace(/[\\/:*?"<>|\s]/g, '_')}`;
    zip.file(`${head}.csv`, await renderSheet('返済の予定', ['返す日', '元金', '利息', '残り'], loan.rows.map((r) => [r.on, r.principal, r.interest, r.balance ?? '']), 'csv'));
    if (file) zip.file(`${head}.${loan.kind === 'jpeg' ? 'jpg' : loan.kind}`, file);
  }
  zip.file('申告.json', JSON.stringify({ filer: i.filer ?? null, consumption: i.returns?.consumption ?? [], corporate: i.returns?.corporate ?? [] }, null, 2));
  zip.file('覚え.csv', await renderSheet('覚え', ['相手の言葉', '向き', '相手', '科目'], i.rules.map((r) => [r.key, r.direction === 'in' ? '入金' : '出金', r.party, i.books.accounts.find((a) => a.id === r.accountId)?.name ?? '']), 'csv'));
  return { name: `帳簿の持ち出し_${period}.zip`, mime: 'application/zip', bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), notes: [] };
}
