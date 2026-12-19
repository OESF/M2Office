/**
 * @file 申告書の控え（PDF）。欄ごとの額と計算のわけ、帳簿のどの科目から来たかを並べる（仕様書 第58.19.2節）。
 *
 * 税務署の様式ではないので、提出には使えない。
 */

import { PDFDocument } from 'pdf-lib';
import { bkBoxNo, type BkAccount, type BkReturnView } from '@m2office/shared';
import { embedJapaneseFonts } from '../../files/pdf-render.js';
import { TablePdf } from '../export.js';

const num = (n: number | null): string => (n === null ? '' : n < 0 ? `△${Math.abs(n).toLocaleString('ja-JP')}` : n.toLocaleString('ja-JP'));

/** PDF の字体に無い、21 からの丸囲みの数字を、かっこの数字にする。 */
const plain = (s: string): string => s.replace(/[㉑-㉟㊱-㊿]/g, (c) => { const p = c.codePointAt(0)!; return `(${p < 0x3260 ? p - 0x3250 + 20 : p - 0x32b0 + 35})`; });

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
  for (const s of v.sheets) {
    doc.start(s.title, sub);
    const no = (n: string, t?: string) => plain(`${bkBoxNo(n)}${t ? ` ${t}` : ''}`);
    if (s.split) doc.table(s.title, sub, ['', '欄', '軽減 6.24%', '標準 7.8%', '合計'], s.rows.map((r) => ({ cells: [no(r.no), r.label, num(r.a), num(r.b), r.text && r.a === null && r.c === 0 ? r.text : num(r.c)] })), [34, 264, 75, 75, 75], 2, 8);
    else doc.table(s.title, sub, ['', '欄', '額'], s.rows.map((r) => ({ cells: [no(r.no), r.label, num(r.c)], strong: r.no === '26' })), [34, 379, 110], 2, 9);
    doc.text(s.title, sub, ['', '計算のしかた', ...s.rows.map((r) => `${no(r.no)} ${r.label}${r.text ? `（${r.text}）` : ''}: ${plain(r.how)}`)], 7.5);
  }
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  doc.start('帳簿から集めた額', sub);
  doc.table('帳簿から集めた額', sub, ['', '科目', '税率', '税込の額', '行の数'], v.sources.map((s) => ({ cells: [s.label, names.get(s.accountId) ?? '', s.rate ? `${s.rate}%` : '', num(s.amount), String(s.count)] })), [150, 173, 50, 100, 50], 2, 8);
  if (v.notes.length > 0) doc.text('帳簿から集めた額', sub, ['', ...v.notes.map((n) => `・${n}`)], 8.5);
  return pdf.save();
}
