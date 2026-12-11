/**
 * @file 宣言で作る拡張機能の表の帳票（記録の票・一覧・ラベルの PDF。仕様書 第50.19.9節、Q-415）。
 *
 * 体裁は M2Office が決め、拡張機能は題名と項目を選ぶだけ（ADR-0104 の「型を選ぶだけで、配置は作らない」と同じ）。
 * 書体は帳票と同じ同梱の日本語の書体を使い、書体に無い字は「〓」に置き換えて、どの字だったかを返す（第9.4.1節）。
 * 見える範囲の記録だけを出し、出したことを監査ログに残す（書き出しと同じ）。お金の書類は作らない（第42章）。印影は押さない。
 * 画面（API）と秘書・業務の道具（`x.{拡張機能}.{表}.print`）の両方がここを通る。記録の中身はデータとして文字のまま載せる（不変則 I-6）。
 */

import QRCode from 'qrcode';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { embedJapaneseFonts, missingCharacters } from '../files/pdf-render.js';
import { fieldOf, type FieldDeclaration, type PrintPlan } from './declaration.js';
import { locationText } from './location.js';
import type { Actor, ExtTableService, RecordView, SearchInput, TableRef } from './service.js';

/** 帳票の種類。record: 記録の票・list: 一覧・labels: ラベル。 */
export const PRINT_KINDS = ['record', 'list', 'labels'] as const;
export type PrintKind = typeof PRINT_KINDS[number];

/** 帳票の種類の言い方。 */
export const PRINT_KIND_LABELS: Record<PrintKind, string> = { record: '記録の票', list: '一覧', labels: 'ラベル' };

/** 一覧とラベルに出せる記録の上限（超えたら絞り込むか書き出しを使う。第50.19.9節）。 */
export const PRINT_MAX_RECORDS = 500;

/** A4（ポイント）。 */
const A4 = { width: 595.28, height: 841.89 };
const INK = rgb(0.1, 0.1, 0.1);
const MUTED = rgb(0.45, 0.45, 0.45);
const RULE = rgb(0.82, 0.82, 0.82);
const HEAD_BG = rgb(0.94, 0.94, 0.94);

/** 日本時間の「2026/12/11 14:05」。 */
function jstDateTime(iso: string | Date): string {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(d);
}

/** 「2026-12-11」を「2026/12/11」にする。 */
const dateText = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? v.replace(/-/g, '/') : v);

/**
 * 記録の 1 つの値を帳票の文字にする（人・参照・ファイルは名前、場所は住所）。
 */
export function printText(f: FieldDeclaration, v: unknown, labels: Record<string, string>): string {
  if (v === null || v === undefined || v === '') return '';
  if (f.type === 'location') return locationText(v);
  if (typeof v === 'string' && labels[v] && ['person', 'ref', 'file'].includes(f.type)) return labels[v]!;
  if (Array.isArray(v)) return v.map(String).join('・');
  if (typeof v === 'boolean') return v ? 'はい' : 'いいえ';
  const kind = f.type === 'formula' ? f.result ?? 'number' : f.type;
  if (typeof v === 'number') {
    const n = v.toLocaleString('ja-JP', { maximumFractionDigits: f.decimals ?? (f.type === 'formula' ? 6 : 0) });
    return f.unit ? `${n} ${f.unit}` : n;
  }
  if (kind === 'date' && typeof v === 'string') return dateText(v);
  if (kind === 'datetime' && typeof v === 'string') return jstDateTime(v);
  return String(v);
}

/**
 * 文字を幅に収まるように折り返す（日本語は字ごと。改行はそのまま）。
 *
 * @param max 行の上限。超えた分は最後の行の末尾を「…」にする
 */
function wrap(font: PDFFont, text: string, size: number, width: number, max = Infinity): string[] {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    let line = '';
    for (const ch of para) {
      if (line && font.widthOfTextAtSize(line + ch, size) > width) { lines.push(line); line = ch; } else line += ch;
    }
    lines.push(line);
  }
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  let last = kept[max - 1]!;
  while (last && font.widthOfTextAtSize(`${last}…`, size) > width) last = last.slice(0, -1);
  kept[max - 1] = `${last}…`;
  return kept;
}

/** 書体に無い字を置き換える関数を、改行を残すようにする（改行は折り返しで使う）。 */
const keepLines = (fit: (s: string) => string) => (s: string) => s.split(/\r?\n/).map(fit).join('\n');

/** QR を描く（左下の点と一辺）。 */
function drawQr(page: PDFPage, text: string, x: number, y: number, size: number): void {
  const qr = QRCode.create(text, { errorCorrectionLevel: 'M' });
  const n = qr.modules.size;
  const unit = size / n;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.modules.get(r, c)) page.drawRectangle({ x: x + c * unit, y: y + (n - 1 - r) * unit, width: unit, height: unit, color: rgb(0, 0, 0) });
    }
  }
}

/** 各ページの下にページ番号を入れる。 */
function pageNumbers(pdf: PDFDocument, font: PDFFont): void {
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    const t = `${i + 1} / ${pages.length}`;
    p.drawText(t, { x: (p.getWidth() - font.widthOfTextAtSize(t, 8)) / 2, y: 20, size: 8, font, color: MUTED });
  });
}

/** 帳票の頭（題名・会社名・出した日時）。描いたあとの y を返す。 */
function header(page: PDFPage, font: PDFFont, fit: (s: string) => string, title: string, company: string, at: string, margin: number): number {
  const top = page.getHeight() - margin;
  page.drawText(fit(title), { x: margin, y: top - 16, size: 16, font, color: INK });
  const right = page.getWidth() - margin;
  const lines = [company, `出力 ${at}`].filter(Boolean).map(fit);
  lines.forEach((l, i) => page.drawText(l, { x: right - font.widthOfTextAtSize(l, 8.5), y: top - 6 - i * 12, size: 8.5, font, color: MUTED }));
  page.drawLine({ start: { x: margin, y: top - 26 }, end: { x: right, y: top - 26 }, thickness: 0.8, color: INK });
  return top - 40;
}

/** 記録の票の 1 行。 */
export interface SheetRow {
  label: string;
  value: string;
  /** バーコードの項目なら、値の QR を添える。 */
  qr?: boolean;
}

/**
 * 記録の票（1 件を A4 縦に。入らなければ続きのページ）を作る。
 */
export async function renderRecordSheet(doc: { title: string; company: string; heading: string; rows: SheetRow[]; at: Date }): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${doc.title} ${doc.heading}`);
  const { font, fit: fitChars } = await embedJapaneseFonts(pdf, 'regular');
  const fit = keepLines(fitChars);
  const margin = 48;
  const labelW = 150;
  const qrSize = 54;
  const size = 10;
  const lineH = 14;
  const at = jstDateTime(doc.at);
  let page = pdf.addPage([A4.width, A4.height]);
  let y = header(page, font, fit, doc.title, doc.company, at, margin);
  for (const line of wrap(font, fit(doc.heading), 13, A4.width - margin * 2, 3)) {
    page.drawText(line, { x: margin, y: y - 13, size: 13, font, color: INK });
    y -= 18;
  }
  y -= 8;
  const valueX = margin + labelW;
  const valueW = A4.width - margin - valueX;
  for (const row of doc.rows) {
    const qr = row.qr && row.value ? qrSize + 8 : 0;
    const lines = wrap(font, fit(row.value || '—'), size, valueW - qr);
    const labelLines = wrap(font, fit(row.label), size, labelW - 10, 3);
    const need = Math.max(Math.max(lines.length, labelLines.length) * lineH + 10, qr ? qrSize + 10 : 0);
    const bottom = margin + 30;
    // 1 ページに収まる行は、入らなければ次のページから始める。収まらない長い文は、ページをまたいで続ける
    if (y - need < bottom && need <= A4.height - margin - bottom) {
      page = pdf.addPage([A4.width, A4.height]);
      y = A4.height - margin;
    }
    let rest = lines;
    let first = true;
    while (rest.length > 0) {
      if (y - bottom < lineH + 10 || (first && qr && y - bottom < qrSize + 10)) {
        page = pdf.addPage([A4.width, A4.height]);
        y = A4.height - margin;
      }
      const room = Math.max(1, Math.floor((y - bottom - 10) / lineH));
      const part = rest.slice(0, room);
      rest = rest.slice(room);
      const rowH = Math.max(part.length * lineH + 10, first && qr ? qrSize + 10 : 0);
      if (first) labelLines.forEach((l, i) => page.drawText(l, { x: margin, y: y - 12 - i * lineH, size, font, color: MUTED }));
      part.forEach((l, i) => page.drawText(l, { x: valueX, y: y - 12 - i * lineH, size, font, color: INK }));
      if (first && qr) drawQr(page, row.value, A4.width - margin - qrSize, y - 4 - qrSize, qrSize);
      y -= rowH;
      page.drawLine({ start: { x: margin, y: y + 2 }, end: { x: A4.width - margin, y: y + 2 }, thickness: 0.4, color: RULE });
      first = false;
    }
  }
  pageNumbers(pdf, font);
  return pdf.save();
}

/** 一覧の列。 */
export interface ListColumn {
  name: string;
  /** 数（右に寄せる）。 */
  numeric?: boolean;
}

/**
 * 一覧（A4 横の表。見出しの行はページごとに繰り返す）を作る。
 *
 * @param doc.sums 合計の行（列ごとの文字。合計の無い列は空）。無ければ出さない
 */
export async function renderRecordList(doc: { title: string; company: string; columns: ListColumn[]; rows: string[][]; sums?: string[] | null; note: string; at: Date }): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${doc.title} 一覧`);
  const { font, fit: fitChars } = await embedJapaneseFonts(pdf, 'regular');
  const fit = keepLines(fitChars);
  const W = A4.height;
  const H = A4.width;
  const margin = 36;
  const size = 8.5;
  const lineH = 11;
  const pad = 4;
  const avail = W - margin * 2;
  // 列の幅は、見出しと中身の幅から決めて、紙の幅に合わせる
  const natural = doc.columns.map((c, i) => {
    const widths = [c.name, ...doc.rows.slice(0, 200).map((r) => r[i] ?? '')].map((t) => font.widthOfTextAtSize(fit(t), size));
    return Math.min(260, Math.max(40, ...widths) + pad * 2);
  });
  const total = natural.reduce((a, b) => a + b, 0);
  const widths = natural.map((w) => (w / total) * avail);
  const at = jstDateTime(doc.at);
  let page!: PDFPage;
  let y = 0;
  let pageCount = 0;
  const drawRow = (cells: string[], opts: { head?: boolean; bold?: boolean } = {}) => {
    const lines = cells.map((c, i) => wrap(font, fit(c), size, widths[i]! - pad * 2, opts.head ? 2 : 3));
    const h = Math.max(1, ...lines.map((l) => l.length)) * lineH + pad * 2 - 2;
    if (y - h < margin + 16) { newPage(); }
    if (opts.head || opts.bold) page.drawRectangle({ x: margin, y: y - h, width: avail, height: h, color: HEAD_BG });
    let x = margin;
    lines.forEach((ls, i) => {
      const numeric = !opts.head && doc.columns[i]?.numeric;
      ls.forEach((l, j) => {
        const tx = numeric ? x + widths[i]! - pad - font.widthOfTextAtSize(l, size) : x + pad;
        page.drawText(l, { x: tx, y: y - pad - 8 - j * lineH, size, font, color: opts.head ? MUTED : INK });
      });
      x += widths[i]!;
    });
    y -= h;
    page.drawLine({ start: { x: margin, y }, end: { x: margin + avail, y }, thickness: 0.4, color: RULE });
  };
  const newPage = () => {
    page = pdf.addPage([W, H]);
    pageCount++;
    y = pageCount === 1 ? header(page, font, fit, doc.title, doc.company, at, margin) : H - margin;
    if (pageCount === 1) {
      page.drawText(fit(doc.note), { x: margin, y: y + 2, size: 8.5, font, color: MUTED });
      y -= 10;
    }
    drawRow(doc.columns.map((c) => c.name), { head: true });
  };
  newPage();
  for (const r of doc.rows) drawRow(r);
  if (doc.sums && doc.sums.some(Boolean)) drawRow(doc.sums, { bold: true });
  pageNumbers(pdf, font);
  return pdf.save();
}

/** ラベル 1 枚。 */
export interface LabelItem {
  /** QR に入れる値（バーコードの値）。 */
  code: string;
  title: string;
  /** 見出しの下に添える行（2 まで）。 */
  lines: string[];
}

/**
 * ラベル（A4 に 3 列 × 7 段。在庫の棚のラベルと同じ割り付け。第29.7節）を作る。
 * QR にはバーコードの値を入れる。スマホのページで読めば、その記録を引ける（第50.5.1節）。
 */
export async function renderRecordLabels(doc: { title: string; items: LabelItem[] }): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${doc.title} ラベル`);
  const { font, fit: fitChars } = await embedJapaneseFonts(pdf, 'bold');
  const fit = keepLines(fitChars);
  const margin = 28;
  const cols = 3;
  const rows = 7;
  const qrSize = 64;
  const cellW = (A4.width - margin * 2) / cols;
  const cellH = (A4.height - margin * 2) / rows;
  const perPage = cols * rows;
  const pages = Math.max(1, Math.ceil(doc.items.length / perPage));
  const fitted = (text: string, max: number, start: number) => {
    const t = fit(text);
    let size = start;
    while (size > 5.5 && font.widthOfTextAtSize(t, size) > max) size -= 0.5;
    return { t: wrap(font, t, size, max, 1)[0] ?? '', size };
  };
  for (let p = 0; p < pages; p++) {
    const page = pdf.addPage([A4.width, A4.height]);
    doc.items.slice(p * perPage, (p + 1) * perPage).forEach((item, i) => {
      const x = margin + (i % cols) * cellW;
      const top = A4.height - margin - Math.floor(i / cols) * cellH;
      // 切り取りの目安の枠（薄い灰色）
      page.drawRectangle({ x, y: top - cellH, width: cellW, height: cellH, borderColor: RULE, borderWidth: 0.5 });
      const qx = x + 8;
      const qy = top - 8 - qrSize;
      drawQr(page, item.code, qx, qy, qrSize);
      const tx = qx + qrSize + 8;
      const tw = x + cellW - 8 - tx;
      const head = fitted(item.title, tw, 10);
      page.drawText(head.t, { x: tx, y: top - 22, size: head.size, font, color: INK });
      item.lines.slice(0, 2).forEach((l, j) => {
        const s = fitted(l, tw, 8);
        page.drawText(s.t, { x: tx, y: top - 38 - j * 13, size: s.size, font, color: MUTED });
      });
      const code = fitted(item.code, cellW - 16, 7);
      page.drawText(code.t, { x: x + 8, y: top - cellH + 8, size: code.size, font, color: MUTED });
    });
  }
  return pdf.save();
}

/** 帳票を作る頼み。 */
export interface PrintRequest {
  kind: PrintKind;
  /** 記録の票の記録の ID。 */
  id?: string;
  /** 一覧・ラベル: 一覧と同じ検索と絞り込み・並べ替え。 */
  search?: Pick<SearchInput, 'text' | 'filters' | 'sort'>;
}

/** 帳票を作るのに要る、画面の決まりと会社の名前。 */
export interface PrintContext {
  plan: PrintPlan;
  /** 一覧に並べる列（画面の一覧の列）。 */
  columns: string[];
  /** 一覧で合計を出す数の項目。 */
  sums: string[];
  /** 会社の名前（帳票の右上）。 */
  company: string;
  now?: Date;
}

/** 作った帳票。 */
export type PrintResult =
  | { ok: true; bytes: Uint8Array; name: string; missing: string[]; count: number }
  | { ok: false; problem: string };

/** ファイルの名前に使えない字を除く。 */
const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 60) || '帳票';

/**
 * 表の帳票を作る（第50.19.9節）。見える範囲の記録だけを出し、出したことを監査ログに残す。
 *
 * @remarks 一覧とラベルは {@link PRINT_MAX_RECORDS} 件まで。超えたら作らず、絞り込むか書き出しを使うよう返す
 */
export async function printTable(service: ExtTableService, tenantId: string, who: Actor, ref: TableRef, req: PrintRequest, ctx: PrintContext): Promise<PrintResult> {
  const t = ref.table;
  const now = ctx.now ?? new Date();
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(now);
  const field = (k: string) => fieldOf(t, k);
  let bytes: Uint8Array;
  let name: string;
  let texts: string[];
  let count: number;
  if (req.kind === 'record') {
    const got = req.id ? await service.get(tenantId, who, ref, req.id) : null;
    if (!got) return { ok: false, problem: '記録が見つかりません' };
    const r = got.record;
    const rows: SheetRow[] = ctx.plan.fields.map(field).filter((f): f is FieldDeclaration => !!f)
      .map((f) => ({ label: f.name, value: printText(f, r.values[f.key], r.labels), ...(f.type === 'barcode' ? { qr: true } : {}) }));
    const heading = r.title || '（見出しなし）';
    bytes = await renderRecordSheet({ title: ctx.plan.title, company: ctx.company, heading, rows, at: now });
    name = `${safeName(ctx.plan.title)}_${safeName(heading)}_${day}.pdf`;
    texts = [ctx.plan.title, ctx.company, heading, ...rows.flatMap((x) => [x.label, x.value])];
    count = 1;
  } else {
    if (req.kind === 'labels' && !ctx.plan.labels) return { ok: false, problem: 'この表にはバーコードの項目が無いので、ラベルを作れません' };
    const page = await service.search(tenantId, who, ref, {
      ...req.search, limit: PRINT_MAX_RECORDS, offset: 0, ...(req.kind === 'list' ? { sums: ctx.sums } : {}),
    });
    if (page.total > PRINT_MAX_RECORDS) return { ok: false, problem: `${page.total.toLocaleString('ja-JP')} 件あります。帳票は ${PRINT_MAX_RECORDS} 件までです。絞り込むか、書き出し（CSV・Excel）を使ってください` };
    const records: RecordView[] = page.records;
    if (req.kind === 'list') {
      const cols = ctx.columns.map(field).filter((f): f is FieldDeclaration => !!f);
      const rows = records.map((r) => cols.map((f) => printText(f, r.values[f.key], r.labels)));
      const sums = Object.keys(page.sums).length > 0
        ? cols.map((f, i) => (page.sums[f.key] !== undefined ? printText(f, page.sums[f.key], {}) : i === 0 ? '合計' : ''))
        : null;
      const note = `${page.total.toLocaleString('ja-JP')} 件${req.search?.text || Object.keys(req.search?.filters ?? {}).length > 0 ? '（絞り込んだもの）' : ''}`;
      bytes = await renderRecordList({
        title: ctx.plan.title, company: ctx.company, columns: cols.map((f) => ({ name: f.name, numeric: f.type === 'number' || (f.type === 'formula' && (f.result ?? 'number') === 'number') })),
        rows, sums, note, at: now,
      });
      name = `${safeName(ctx.plan.title)}_一覧_${day}.pdf`;
      texts = [ctx.plan.title, ctx.company, ...cols.map((f) => f.name), ...rows.flat(), ...(sums ?? [])];
      count = records.length;
    } else {
      const plan = ctx.plan.labels!;
      const extra = plan.fields.map(field).filter((f): f is FieldDeclaration => !!f);
      const items: LabelItem[] = records.flatMap((r) => {
        const code = r.values[plan.barcode];
        if (typeof code !== 'string' || !code) return [];
        return [{ code, title: r.title || '（見出しなし）', lines: extra.map((f) => printText(f, r.values[f.key], r.labels)).filter(Boolean) }];
      });
      if (items.length === 0) return { ok: false, problem: 'バーコードの値のある記録がありません' };
      bytes = await renderRecordLabels({ title: ctx.plan.title, items });
      name = `${safeName(ctx.plan.title)}_ラベル_${day}.pdf`;
      texts = [ctx.plan.title, ...items.flatMap((x) => [x.title, x.code, ...x.lines])];
      count = items.length;
    }
  }
  await service.recordPrint(tenantId, who, ref, req.kind, count, now);
  return { ok: true, bytes, name, missing: await missingCharacters(texts), count };
}
