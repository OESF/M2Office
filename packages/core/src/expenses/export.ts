/**
 * @file 経費を会計システムに渡す形にする（仕様書 第57.8.1節）。弥生会計・マネーフォワード クラウド会計・汎用の一覧・人ごとの合計。
 *
 * 出すのは仕訳の**下書き**である。勘定科目と税区分の最後の判断は、会計システムの側で会社と税理士が行う。
 * 項目の並びと書き方は、各社の公式の説明による（付録 B.10）。額は決まった計算で出し、推論に計算させない。
 */

import { EXPENSE_ACTION_LABELS, expenseNumber, type ExpenseItem, type ExpenseReceipt, type ExpensesSettings, type ExpenseTaxLine } from '@m2office/shared';
import type { ExpenseEvent, ExpenseReceiptRecord } from './store.js';

/** 仕入税額控除の扱い（第57.8.1節「税区分」）。 */
export type InvoiceTreatment = { kind: 'qualified'; reason: string } | { kind: 'transitional'; percent: 80 | 70 | 50 | 30 } | { kind: 'none' };

/**
 * 1 件の仕入税額控除の扱いを決める。
 *
 * 登録番号がある・帳簿だけで足りる（3 万円未満の公共交通・出張旅費等・少額特例）なら「適格」。それ以外は取引の日の経過措置の割合。
 */
export function invoiceTreatment(i: ExpenseItem, s: ExpensesSettings): InvoiceTreatment {
  const date = i.date ?? '';
  const amount = Math.abs(i.amount ?? 0);
  const kind = s.categories.find((c) => c.id === i.categoryId)?.kind;
  if (i.invoiceNumber) return { kind: 'qualified', reason: '' };
  if (kind === 'transport' && i.route?.mode === 'transit' && amount < 30_000) return { kind: 'qualified', reason: '3万円未満の公共交通の料金' };
  if (kind === 'transport' || kind === 'lodging') return { kind: 'qualified', reason: '出張旅費等' };
  if (s.smallAmountRule && amount < 10_000 && date <= '2029-09-30') return { kind: 'qualified', reason: '少額特例' };
  if (date <= '2026-09-30') return { kind: 'transitional', percent: 80 };
  if (date <= '2028-09-30') return { kind: 'transitional', percent: 70 };
  if (date <= '2030-09-30') return { kind: 'transitional', percent: 50 };
  if (date <= '2031-09-30') return { kind: 'transitional', percent: 30 };
  return { kind: 'none' };
}

/** 税率ごとの額が分かれているか（領収書から読めたか）。分かれていなければ {@link taxLinesOf} は全額を 10% とみなす。 */
export const hasTaxLines = (i: ExpenseItem): boolean => i.taxLines.length > 0 && i.taxLines.reduce((n, l) => n + l.amount, 0) === (i.amount ?? 0);

/**
 * 会計システムの形の、税率の書き方。**各社が公式に示したものだけ**を入れる。
 *
 * @remarks 食料品の 1%（2027-04-01〜）は、2026-12-19 の時点でどちらの会社も書き方を示していない（弥生は 2027 年 3 月までに順次対応の予定）。
 * 推測の名前で渡すと、取り込みで 10% や 5% になるおそれがあるため、分かるまで入れない（{@link accountingGap}）
 */
const RATE_NAMES: Record<'yayoi' | 'moneyforward', Record<number, string>> = {
  yayoi: { 10: '10%', 8: '軽減8%' },
  moneyforward: { 10: '課税仕入 10%', 8: '課税仕入 (軽)8%' },
};

/** この会計システムの形では書けない税率を含む経費か（含めば、その経費は書き出しに入れない。第15.1.1.2節）。 */
export const accountingGap = (i: ExpenseItem, format: 'yayoi' | 'moneyforward'): boolean =>
  taxLinesOf(i).some((l) => l.rate !== 0 && l.amount !== 0 && !(l.rate in RATE_NAMES[format]));

/** 税率ごとの額。分かれていなければ、全額を 10% とみなす。 */
export function taxLinesOf(i: ExpenseItem): ExpenseTaxLine[] {
  const total = i.amount ?? 0;
  return hasTaxLines(i) ? i.taxLines : [{ rate: 10, amount: total }];
}

const categoryOf = (i: ExpenseItem, s: ExpensesSettings) => s.categories.find((c) => c.id === i.categoryId) ?? { label: 'その他', account: '雑費' };

/** 区間の言葉（「新宿→横浜 往復」）。 */
export function routeText(i: ExpenseItem): string {
  const r = i.route;
  return r && (r.from || r.to) ? `${r.from}→${r.to}${r.via ? `（${r.via}経由）` : ''}${r.roundTrip ? ' 往復' : ''}${r.mode === 'car' ? ` 車${r.distanceKm ?? ''}km` : ''}` : '';
}

/** 摘要。人の名前は補助科目にせず、ここに書く（補助科目の登録が要らないように）。終わりに経費の番号を入れ、仕訳から領収書をたどれるようにする（第57.9.1節）。 */
function memo(i: ExpenseItem, s: ExpensesSettings, max: number): string {
  const t = invoiceTreatment(i, s);
  return [categoryOf(i, s).label, routeText(i), i.payee, i.person.name, t.kind === 'qualified' ? t.reason : '', i.note]
    // 会計システムの読み込みを乱す字（カンマ・引用符・改行）は入れない
    .map((v) => v.replace(/[,"\s]+/g, ' ').trim()).filter(Boolean).join(' ').slice(0, max - 10) + ` ${expenseNumber(i.id)}`;
}

/** 税込の額に含まれる消費税（1 円未満は切り捨て）。 */
const taxIn = (amount: number, rate: number) => Math.floor((amount * rate) / (100 + rate));
const csvCell = (v: string | number) => { const s = String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const toCsv = (rows: (string | number)[][]) => rows.map((r) => `${r.map(csvCell).join(',')}\r\n`).join('');

/** 仕訳 1 行のもと（マイナスの額は、借方と貸方を入れ替えて正の額にする）。 */
function entries(items: ExpenseItem[], s: ExpensesSettings) {
  return items.flatMap((i) => taxLinesOf(i).filter((l) => l.amount !== 0).map((l) => ({
    item: i, rate: l.rate, amount: Math.abs(l.amount), reversed: l.amount < 0, account: categoryOf(i, s).account, treatment: invoiceTreatment(i, s),
  })));
}

/** 弥生会計の税区分。 */
function yayoiTax(rate: number, t: InvoiceTreatment): string {
  if (rate === 0) return '対象外';
  return `課対仕入内${RATE_NAMES.yayoi[rate]}${t.kind === 'qualified' ? '適格' : t.kind === 'transitional' ? `区分${t.percent}%` : '控不'}`;
}

/**
 * 弥生インポート形式（25 項目・見出しなし）の CSV。**Shift_JIS で書き出す**（{@link encodeShiftJis}）。
 *
 * @remarks freee会計も「弥生会計仕訳インポート」でこの形を取り込める
 */
export function yayoiCsv(items: ExpenseItem[], s: ExpensesSettings): string {
  return toCsv(entries(items, s).map((e) => {
    const expense = [e.account.slice(0, 24), '', '', yayoiTax(e.rate, e.treatment), e.amount, e.rate > 0 && e.treatment.kind === 'qualified' ? taxIn(e.amount, e.rate) : ''];
    const credit = [s.creditAccount.slice(0, 24), '', '', '対象外', e.amount, ''];
    const [debit, other] = e.reversed ? [credit, expense] : [expense, credit];
    return ['2000', '', '', (e.item.date ?? '').replace(/-/g, '/'), ...debit, ...other, memo(e.item, s, 64), '', '', '0', '', '', '', '', 'no'];
  }));
}

/** マネーフォワードの仕訳帳の見出し（27 列）。 */
const MF_HEAD = ['取引No', '取引日', '借方勘定科目', '借方補助科目', '借方部門', '借方取引先', '借方税区分', '借方インボイス', '借方金額(円)', '借方税額',
  '貸方勘定科目', '貸方補助科目', '貸方部門', '貸方取引先', '貸方税区分', '貸方インボイス', '貸方金額(円)', '貸方税額',
  '摘要', '仕訳メモ', 'タグ', 'MF仕訳タイプ', '決算整理仕訳', '作成日時', '作成者', '最終更新日時', '最終更新者'];

/** マネーフォワード クラウド会計の仕訳帳のインポートの形（見出しの行つき）。 */
export function moneyForwardCsv(items: ExpenseItem[], s: ExpensesSettings): string {
  const rows = entries(items, s).map((e, n) => {
    const invoice = e.rate === 0 ? '' : e.treatment.kind === 'qualified' ? '適格' : e.treatment.kind === 'transitional' ? `${e.treatment.percent}％控除` : '控除なし';
    const expense = [e.account, '', '', '', e.rate === 0 ? '対象外' : RATE_NAMES.moneyforward[e.rate]!, invoice, e.amount, ''];
    const credit = [s.creditAccount, '', '', '', '対象外', '', e.amount, ''];
    const [debit, other] = e.reversed ? [credit, expense] : [expense, credit];
    return [n + 1, (e.item.date ?? '').replace(/-/g, '/'), ...debit, ...other, memo(e.item, s, 200), '', '', '', '', '', '', '', ''];
  });
  return toCsv([MF_HEAD, ...rows]);
}

/** 汎用の一覧の見出し。 */
export const EXPENSE_LIST_COLUMNS = ['番号', '日付', '名前', '費目', '勘定科目', '支払先', '区間', '金額', '10%対象(税込)', '8%対象(税込)', '1%対象(税込)', '対象外', '登録番号', '税の扱い', '相手と人数', '摘要', '額の出どころ', '状態', '確定日', '領収書のファイル'];

/** 汎用の一覧の行。 */
export function listRows(items: ExpenseItem[], s: ExpensesSettings, label: { status: (i: ExpenseItem) => string; source: (i: ExpenseItem) => string }): (string | number)[][] {
  return items.map((i) => {
    const lines = taxLinesOf(i);
    const at = (rate: number) => lines.find((l) => l.rate === rate)?.amount ?? '';
    const t = invoiceTreatment(i, s);
    return [expenseNumber(i.id), i.date ?? '', i.person.name, categoryOf(i, s).label, categoryOf(i, s).account, i.payee, routeText(i), i.amount ?? '', at(10), at(8), at(1), at(0), i.invoiceNumber,
      t.kind === 'qualified' ? t.reason || '適格請求書' : t.kind === 'transitional' ? `登録番号なし（${t.percent}%控除）` : '登録番号なし（控除なし）',
      i.attendees, i.note, label.source(i), label.status(i), i.confirmedAt ? new Date(Date.parse(i.confirmedAt) + 9 * 3_600_000).toISOString().slice(0, 10) : '',
      i.receipt ? receiptFileName(i) : ''];
  });
}

/** 領収書のファイルの名前（日付・支払先・額・番号の頭）。一覧の行と対応させる。 */
export function receiptFileName(i: ExpenseItem, r: Pick<ExpenseReceipt, 'kind'> | null = i.receipt): string {
  const ext = r?.kind === 'jpeg' ? 'jpg' : r?.kind ?? 'bin';
  const payee = (i.payee || categoryFallback(i)).replace(/[\\/:*?"<>|\s.\u0000-\u001f]+/g, '_').slice(0, 30);
  return `${i.date ?? '日付なし'}_${payee}_${i.amount ?? 0}円_${expenseNumber(i.id)}.${ext}`;
}

const jst = (at: string | null) => (at ? new Date(Date.parse(at) + 9 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ') : '');

/** 領収書の記録の見出し（第57.9.1節の持ち出し）。日時は日本時間。 */
export const RECEIPT_RECORD_COLUMNS = ['番号', 'ファイル', 'ハッシュ（SHA-256）', '大きさ（バイト）', '横（画素）', '縦（画素）', '入れた日時', 'データベースに記録した日時', '撮り直しで替えた日時', '入れた人', '紙と見比べた日時', '見比べた人', '紙の原本', '紙も残すわけ'];

/** 領収書の記録の行。 */
export function receiptRecordRow(r: ExpenseReceiptRecord, file: string, nameOf: (id: string) => string): (string | number)[] {
  return [expenseNumber(r.itemId), file, r.sha256, r.bytes, r.width ?? '', r.height ?? '', jst(r.uploadedAt), jst(r.recordedAt), jst(r.replacedAt), nameOf(r.uploadedBy), jst(r.matchedAt), r.matchedBy ? nameOf(r.matchedBy) : '',
    r.paper === 'discard' ? '捨てられる' : '残す', r.paperReason];
}

/** 操作の記録の見出し（持ち出し）。 */
export const EVENT_COLUMNS = ['番号', '日時', '操作', '人', '中身'];

/** 操作の記録の行。直した前と後は、そのまま残す。 */
export const eventRow = (e: ExpenseEvent, by: string): string[] => [expenseNumber(e.itemId), jst(e.at), EXPENSE_ACTION_LABELS[e.action] ?? e.action, by, Object.keys(e.detail).length > 0 ? JSON.stringify(e.detail) : ''];
const categoryFallback = (i: ExpenseItem) => routeText(i).replace(/→/g, '-') || '支払先なし';

/** 人ごとの合計（名前・件数・合計）。同じ名前でも別の人は分ける。 */
export function totalsByPerson(items: ExpenseItem[]): { name: string; count: number; total: number }[] {
  const map = new Map<string, { name: string; count: number; total: number }>();
  for (const i of items) {
    const k = `${i.person.kind}:${i.person.id}`;
    const t = map.get(k) ?? { name: i.person.name, count: 0, total: 0 };
    t.count += 1;
    t.total += i.amount ?? 0;
    map.set(k, t);
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, 'ja'));
}

let sjis: Map<string, [number, number?]> | null = null;

/** Shift_JIS の字の表（読む側の表を逆にして作る）。 */
function sjisTable(): Map<string, [number, number?]> {
  if (sjis) return sjis;
  const map = new Map<string, [number, number?]>();
  const dec = new TextDecoder('shift_jis');
  for (let b = 0xa1; b <= 0xdf; b++) map.set(dec.decode(Uint8Array.of(b)), [b]);
  for (let hi = 0x81; hi <= 0xfc; hi++) {
    if (hi > 0x9f && hi < 0xe0) continue;
    for (let lo = 0x40; lo <= 0xfc; lo++) {
      if (lo === 0x7f) continue;
      const ch = dec.decode(Uint8Array.of(hi, lo));
      // 同じ字が 2 か所にあるときは、先に出る方を使う
      if ([...ch].length === 1 && ch !== '\ufffd' && !map.has(ch)) map.set(ch, [hi, lo]);
    }
  }
  // 見た目の同じ、別の番号の字
  for (const [a, b] of [['〜', '～'], ['−', '－'], ['—', '―'], ['‖', '∥']] as const) if (!map.has(a) && map.has(b)) map.set(a, map.get(b)!);
  sjis = map;
  return map;
}

/** Shift_JIS にする。表に無い字（絵文字など）は「〓」にする（消すと、字が落ちたことに気づけないため）。 */
export function encodeShiftJis(textValue: string): Uint8Array {
  const table = sjisTable();
  const out: number[] = [];
  for (const ch of textValue) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) { out.push(c); continue; }
    const b = table.get(ch) ?? table.get('〓')!;
    out.push(b[0]);
    if (b[1] !== undefined) out.push(b[1]);
  }
  return Uint8Array.from(out);
}
