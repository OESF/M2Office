/**
 * @file 申告書の控え（PDF）。欄ごとの額と計算のわけ、帳簿のどの科目から来たかを並べる（仕様書 第58.19.2節）。
 *
 * 税務署の様式ではないので、提出には使えない。法人税の控えには、別表ごとの額と、地方税の見込みの額を並べる。
 */

import { PDFDocument } from 'pdf-lib';
import { BK_LEVY_LABELS, bkBoxNo, type BkAccount, type BkCorpView, type BkIncomeView, type BkLevies, type BkReturnSheet, type BkReturnView, type BkSoleStatementView } from '@m2office/shared';
import { embedJapaneseFonts } from '../../files/pdf-render.js';
import { TablePdf } from '../export.js';
import { detailSheets } from './corporate-details.js';
import { overviewSheets, type OverviewResult } from './corporate-overview.js';

const num = (n: number | null): string => (n === null ? '' : n < 0 ? `△${Math.abs(n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));

/** PDF の字体に無い、21 からの丸囲みの数字と丸囲みのカナを、かっこの字にする。 */
export const plain = (s: string): string => s.replace(/[㋐-㋚]/g, (c) => `(${'アイウエオカキクケコサ'[c.codePointAt(0)! - 0x32d0]})`).replace(/[㉑-㉟㊱-㊿]/g, (c) => { const p = c.codePointAt(0)!; return `(${p < 0x3260 ? p - 0x3250 + 20 : p - 0x32b0 + 35})`; });

/** 控えの PDF を作る。 */
export async function returnPdf(v: BkReturnView, accounts: BkAccount[], now: Date): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const { font, fit } = await embedJapaneseFonts(pdf);
  const { font: bold } = await embedJapaneseFonts(pdf, 'bold');
  const made = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const doc = new TablePdf(pdf, font, bold, fit, [595, 842], `申告書の控えです。この紙は提出に使えません。${made} に M2Office で作成`);
  const sub = `${v.filer.name ? `${v.filer.name}　` : ''}${v.from} から ${v.to} まで　${v.rule === 'simple' ? '簡易課税' : '原則課税'}　単位: 円`;
  const title = '消費税及び地方消費税の確定申告書';
  if (v.todo.length > 0) { doc.start(`${title}（作りかけ）`, sub); doc.text(title, sub, ['まだ終わっていないこと', ...v.todo.map((t) => `・${t}`)], 10); }
  for (const s of v.sheets.filter((x) => !x.id.startsWith('R:'))) {
    // 付表の名前は長く、ベータ版の印に重なるので、題は番号だけにし、名前は表の上の行に置く
    const [t = '', name] = s.title.split('　');
    doc.start(t, sub);
    if (name) doc.text(t, sub, [name], 9);
    const no = (n: string) => plain(bkBoxNo(n));
    if (s.cols) doc.table(t, sub, ['', '欄', ...s.cols], s.rows.map((r) => ({ cells: [no(r.no), r.label, ...(r.cells ?? []).map((x) => (typeof x === 'string' ? x : num(x)))] })), [30, 229, 66, 66, 66, 66], 2, 8);
    else if (s.split) doc.table(t, sub, ['', '欄', '軽減 6.24%', '標準 7.8%', '合計'], s.rows.map((r) => ({ cells: [no(r.no), r.label, num(r.a), num(r.b), r.text && r.a === null && r.c === 0 ? r.text : num(r.c)] })), [34, 264, 75, 75, 75], 2, 8);
    else doc.table(t, sub, ['', '欄', '額'], s.rows.map((r) => ({ cells: [no(r.no), r.label, num(r.c)], strong: r.no === '26' })), [34, 379, 110], 2, 9);
    doc.text(t, sub, ['', '計算のしかた', ...s.rows.map((r) => `${no(r.no)} ${r.label}${r.text ? `（${r.text}）` : ''}: ${plain(r.how)}`)], 7.5);
  }
  refundPages(doc, v.sheets.filter((x) => x.id.startsWith('R:')), sub.replace(/　単位.*$/, ''));
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  doc.start('帳簿から集めた額', sub);
  doc.table('帳簿から集めた額', sub, ['', '科目', '税率', '税込の額', '行の数'], v.sources.map((s) => ({ cells: [s.label, names.get(s.accountId) ?? '', s.rate ? `${s.rate}%` : '', num(s.amount), String(s.count)] })), [150, 173, 50, 100, 50], 2, 8);
  if (v.notes.length > 0) doc.text('帳簿から集めた額', sub, ['', ...v.notes.map((n) => `・${n}`)], 8.5);
  return pdf.save();
}

/** 還付の明細書の控え。小さな表が多いので続けて置き、所在地は長いので表の下に書く。 */
function refundPages(doc: TablePdf, sheets: BkReturnSheet[], sub: string): void {
  if (sheets.length === 0) return;
  const title = '還付の明細書';
  const text = (x: number | string | null | undefined) => (typeof x === 'string' ? x : num(x ?? null));
  doc.start(title, sub);
  sheets.forEach((s, i) => {
    doc.text(title, sub, [...(i > 0 ? [''] : []), s.title.split('　')[1] ?? ''], 9.5);
    const no = (n: string) => plain(bkBoxNo(n));
    const place = s.cols!.indexOf('所在地');
    if (s.id === 'R:reason') doc.text(title, sub, s.rows.map((r) => `${no(r.no)} ${r.label}: ${text(r.cells?.[0]) || '—'}`), 8.5);
    else if (place < 0) doc.table(title, sub, ['', '区分', ...s.cols!], s.rows.map((r) => ({ cells: [no(r.no), r.label, ...(r.cells ?? []).map(text)] })), [24, 179, 100, 130, 90], 2, 8);
    else {
      const cut = <T,>(list: T[]) => list.filter((_, k) => k !== place);
      doc.table(title, sub, ['', '種類', ...cut(s.cols!)], s.rows.map((r) => ({ cells: [no(r.no), r.label, ...cut(r.cells ?? []).map(text)] })), s.cols!.length === 5 ? [20, 120, 181, 56, 76, 70] : [20, 150, 227, 56, 70], s.cols!.length, 8);
      doc.text(title, sub, s.rows.filter((r) => r.cells?.[place]).map((r) => `${no(r.no)} の所在地: ${text(r.cells![place])}`), 7.5);
    }
  });
}

/**
 * 個人事業の決算書（青色申告決算書か収支内訳書）の控えの PDF を作る（仕様書 第61.11節）。
 *
 * 欄の番号は税務署の様式と同じにし、作成コーナーへ写すときに横に置いて読めるようにする。税務署の様式ではないので、提出には使えない。
 */
export async function soleStatementPdf(v: BkSoleStatementView, now: Date): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const { font, fit } = await embedJapaneseFonts(pdf);
  const { font: bold } = await embedJapaneseFonts(pdf, 'bold');
  const made = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const doc = new TablePdf(pdf, font, bold, fit, [595, 842], `決算書の控えです。この紙は提出に使えません。欄の番号は税務署の様式と同じです。${made} に M2Office で作成`);
  const sub = `${v.from} から ${v.to} まで　単位: 円`;
  const title = `${v.title}${v.ready ? '' : '（下書き）'}`;
  doc.start(title, sub);
  const rent = v.property;
  const head = [
    ...(v.business ? [`${rent ? '事業の' : ''}所得金額: ${num(v.income)} 円`] : []), ...(rent ? [`不動産の所得金額: ${num(rent.income)} 円${rent.declared !== rent.income ? `（申告書に書く額: ${num(rent.declared)} 円）` : ''}`, `貸している規模: ${rent.scale.why}`] : []),
    ...(v.filing === 'blue' ? [`青色申告特別控除: ${num(v.deduction.amount + (rent?.deduction ?? 0))} 円（${v.deduction.why}）`] : []),
  ];
  doc.text(title, sub, head, 10);
  const notes = [...v.notes, ...(rent?.notes ?? [])];
  if (v.left.length > 0) doc.text(title, sub, ['', 'まだ終わっていないこと', ...v.left.map((t) => `・${t}`)], 9);
  if (notes.length > 0) doc.text(title, sub, ['', ...notes.map((n) => `・${n}`)], 8.5);
  for (const p of [...v.pages.map((x) => ({ ...x, head: rent ? '事業 ' : '' })), ...(rent?.pages ?? []).map((x) => ({ ...x, head: '不動産 ' }))]) {
    // ページの名前は長いので、題は番号だけにし、名前は小さい字の行に置く（ベータ版の印と重ならないように）
    const t = `${p.head}${p.no} ページ`;
    const ps = `${p.title}　${sub}`;
    doc.start(t, ps);
    // 様式の空いた欄（科目を書き足すところ）は、額が無ければ載せない
    const fields = p.fields.filter((f) => f.label || f.amount !== 0);
    if (fields.length > 0) doc.table(t, ps, ['欄', '項目', '金額'], fields.map((f) => ({ cells: [plain(f.no), plain(f.label), f.no ? num(f.amount) : ''] })), [40, 373, 110], 2, 9);
    for (const tb of p.tables) {
      if (tb.rows.length === 0 && !tb.total) continue;
      doc.text(t, ps, ['', tb.title], 9.5);
      // 名前の列を左に寄せ、金額の列を右に並べる。金額の列は狭く、名前の列は残りの幅を分ける
      const text = tb.columns.filter((c) => !c.money);
      const money = tb.columns.filter((c) => c.money);
      const order = [...text, ...money];
      const rest = Math.max(60, (523 - money.length * 72) / Math.max(1, text.length));
      const w = [...text.map(() => rest), ...money.map(() => 72)];
      const cell = (x: string | number | null | undefined, m?: boolean) => (x === null || x === undefined ? '' : m && typeof x === 'number' ? num(x) : plain(String(x)));
      doc.table(t, ps, order.map((c) => c.label), [...tb.rows.map((r) => ({ cells: order.map((c) => cell(r[c.key], c.money)) })), ...(tb.total ? [{ cells: order.map((c) => cell(tb.total![c.key], c.money)), strong: true }] : [])], w, text.length, 7.5);
    }
  }
  return pdf.save();
}

/** 所得税の確定申告書の控えの PDF を作る（仕様書 第61.11節）。マイナンバーの欄は載せない。 */
export async function incomePdf(name: string, v: BkIncomeView, now: Date): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const { font, fit } = await embedJapaneseFonts(pdf);
  const { font: bold } = await embedJapaneseFonts(pdf, 'bold');
  const made = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const doc = new TablePdf(pdf, font, bold, fit, [595, 842], `申告書の控えです。この紙は提出に使えません。欄の番号は税務署の様式と同じです。${made} に M2Office で作成`);
  const sub = `${name}${v.todo.length > 0 ? '（下書き）' : ''}　${v.filer.name}　単位: 円`;
  const top = '確定申告書の控え';
  const t = v.total!;
  doc.start(top, sub);
  doc.text(top, sub, [t.sum >= 0 ? `納める税金: ${num(t.sum)} 円` : `戻る税金: ${num(-t.sum)} 円`], 11);
  if (v.todo.length > 0) doc.text(top, sub, ['', 'まだ終わっていないこと', ...v.todo.map((x) => `・${x}`)], 9);
  if (v.notes.length > 0) doc.text(top, sub, ['', ...v.notes.map((x) => `・${x}`)], 9);
  doc.text(top, sub, ['', 'マイナンバーは M2Office では預かりません。申告するときに、本人と家族の番号を本人が入れてください。'], 9);
  const table = (page: string, s: BkIncomeView['sheets'][number]) => {
    doc.text(page, sub, ['', plain(s.title.replace('第二表　', ''))], 9.5);
    // 字の列を左に、額の列（空の列を含む）を右に寄せる。額の列は狭く、見出しの列は字の長さに合わせ、残りを字の列で分ける
    const cols = s.cols!;
    const money = cols.map((_, i) => s.rows.every((r) => typeof r.cells?.[i] !== 'string'));
    const texts = money.filter((m) => !m).length;
    const room = 523 - (cols.length - texts) * 80;
    const longest = Math.max(...s.rows.map((r) => font.widthOfTextAtSize(plain(r.label), 8))) + 12;
    const head = texts === 0 ? room : Math.min(Math.max(longest, room / (1 + texts)), room - texts * 60);
    const each = texts === 0 ? 0 : (room - head) / texts;
    const cell = (x: string | number | null | undefined) => (typeof x === 'number' ? num(x) : plain(x ?? ''));
    doc.table(page, sub, ['', ...cols], s.rows.map((r) => ({ cells: [plain(r.label), ...cols.map((_, i) => cell(r.cells?.[i]))] })), [head, ...money.map((m) => (m ? 80 : each))], 1 + texts, 8);
  };
  for (const s of v.sheets.filter((x) => x.id === '1-head')) table(top, s);
  for (const s of v.sheets.filter((x) => !x.cols)) {
    doc.text(top, sub, ['', plain(s.title)], 9.5);
    doc.table(top, sub, ['欄', '項目', '計算のしかた', '金額'], s.rows.map((r) => ({ cells: [plain(r.no), plain(r.label), plain(r.how), num(r.c)] })), [34, 180, 219, 90], 3, 8);
  }
  const second = '第二表';
  doc.start(second, sub);
  for (const s of v.sheets.filter((x) => x.cols && x.id !== '1-head')) table(second, s);
  return pdf.save();
}

/** 法人税の申告書の控えの PDF を作る。別表は列が多いので、横向きの紙にする。 */
export async function corporatePdf(v: BkCorpView, overview: OverviewResult, now: Date): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const { font, fit } = await embedJapaneseFonts(pdf);
  const { font: bold } = await embedJapaneseFonts(pdf, 'bold');
  const made = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const doc = new TablePdf(pdf, font, bold, fit, [842, 595], `申告書の控えです。この紙は提出に使えません。${made} に M2Office で作成`);
  const sub = `${v.filer.name ? `${v.filer.name}　` : ''}${v.from} から ${v.to} まで　単位: 円`;
  const title = `法人税・地方法人税・防衛特別法人税の確定申告書${v.todo.length > 0 ? '（作りかけ）' : ''}`;
  doc.start(title, sub);
  const t = v.total;
  const rows = [...(t ? [['法人税', t.corporate], ['地方法人税', t.local], ['防衛特別法人税', t.defense], ['国に納める額の合計（△は戻る額）', t.sum]] as [string, number][] : []), ...(v.levies ? (['prefecture', 'city', 'business'] as (keyof BkLevies)[]).map((k): [string, number] => [`${BK_LEVY_LABELS[k]}（年の額。申告は eLTAX）`, v.levies![k]]) : [])];
  doc.table(title, sub, ['', '額'], rows.map(([a, n]) => ({ cells: [a, num(n)] })), [450, 140], 1, 10);
  if (v.todo.length > 0) doc.text(title, sub, ['', 'まだ終わっていないこと', ...v.todo.map((x) => `・${x}`)], 9);
  if (v.notes.length > 0) doc.text(title, sub, ['', ...v.notes.map((n) => `・${n}`)], 8.5);
  const width = 770;
  const cell = (x: number | string | null): string => (typeof x === 'number' || x === null ? num(x) : plain(x));
  for (const s of [...v.sheets, ...detailSheets(v.details), ...overviewSheets(overview)]) {
    // 概況説明書は千円の額が混じるので、単位は題に書いてある
    const under = s.id.startsWith('O:') ? sub.replace('　単位: 円', '') : sub;
    doc.start(s.title, under);
    const cols = s.cols ?? ['額'];
    const size = cols.length > 5 ? 7.5 : 8.5;
    const each = s.id === 'O:3' ? 400 : Math.min(110, Math.floor((width - 200) / cols.length));
    // 欄に入りきらない文は、表の下に全文を出す
    const long = s.rows.flatMap((r) => cols.flatMap((c, i) => { const x = r.cells?.[i]; return typeof x === 'string' && font.widthOfTextAtSize(plain(x), size) > each - 8 ? [`${[r.no, r.label].filter(Boolean).join(' ')}（${c}）: ${plain(x)}`] : []; }));
    doc.table(s.title, under, ['', '欄', ...cols], s.rows.map((r) => ({ cells: [r.no, r.label, ...(r.cells ? cols.map((_, i) => cell(r.cells![i] ?? null)) : [...cols.slice(1).map(() => ''), r.text && r.c === 0 ? r.text : num(r.c)])] })), [40, width - 40 - each * cols.length, ...cols.map(() => each)], 2, size);
    if (long.length > 0) doc.text(s.title, under, ['', '欄に入りきらない文', ...long], 8.5);
    const how = s.rows.filter((r) => r.how).map((r) => `${r.no ? `${r.no} ` : ''}${r.label}${r.text ? `（${r.text}）` : ''}: ${plain(r.how)}`);
    if (how.length > 0) doc.text(s.title, under, ['', '計算のしかた', ...how], 7.5);
  }
  return pdf.save();
}
