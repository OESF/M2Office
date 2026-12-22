/**
 * @file 会社の決まりの文書を Word と PDF にする（仕様書 第63.8節）。Google につないでいない会社でも渡せるよう、M2Office の中で作る。
 */

import { PDFDocument, rgb } from 'pdf-lib';
import type { CompanyRuleDoc } from '@m2office/shared';
import { renderDocx, type DocBlock } from '../files/docx.js';
import { embedJapaneseFonts } from '../files/pdf-render.js';

/** 本文を、見出しと段落に分ける。見出しは「第○条（…）」「附則」「## …」の行。 */
export function ruleBlocks(body: string): DocBlock[] {
  const out: DocBlock[] = [];
  for (const line of body.split('\n')) {
    if (!line.trim()) continue;
    if (line.startsWith('## ')) out.push({ heading: line.slice(3), level: 2 });
    else if (/^第\d+条（[^）]*）$/.test(line) || line === '附則') out.push({ heading: line, level: 2 });
    else out.push({ text: line });
  }
  return out;
}

/** Word にする。下書きは、まだ決めていないことが分かるように題名へ「（下書き）」を付ける。 */
export const ruleDocx = (doc: CompanyRuleDoc, draft: boolean): Promise<Uint8Array> =>
  renderDocx(`${doc.title}${draft ? '（下書き）' : ''}`, ruleBlocks(doc.body));

const PAGE = { width: 595.28, height: 841.89 };
/** 行の頭に来てはいけない字（前の行に続ける）。 */
const NO_HEAD = '、。）」』，．・ー々ぁぃぅぇぉっゃゅょァィゥェォッャュョ';

/**
 * PDF にする。貼り出す知らせは字を大きくし、1 枚に収める。
 *
 * @returns PDF の中身
 */
export async function rulePdf(doc: CompanyRuleDoc, opts: { company: string; draft: boolean }): Promise<Uint8Array> {
  const poster = doc.kind === 'poster';
  // 1 枚に収まるまで字を小さくする（貼り出す知らせだけ）
  for (let size = poster ? 20 : 10.5; ; size -= 1) {
    const r = await draw(doc, opts, size, poster);
    if (!poster || r.pages <= 1 || size <= 11) return r.bytes;
  }
}

async function draw(doc: CompanyRuleDoc, opts: { company: string; draft: boolean }, size: number, poster: boolean): Promise<{ bytes: Uint8Array; pages: number }> {
  const pdf = await PDFDocument.create();
  const { font, fit } = await embedJapaneseFonts(pdf, 'regular');
  const { font: bold } = await embedJapaneseFonts(pdf, 'bold');
  const title = `${doc.title}${opts.draft ? '（下書き）' : ''}`;
  pdf.setTitle(title);
  const margin = poster ? 56 : 62;
  const width = PAGE.width - margin * 2;
  const ink = rgb(0.1, 0.1, 0.1);
  let page = pdf.addPage([PAGE.width, PAGE.height]);
  let y = PAGE.height - margin;
  const wrap = (text: string, f: typeof font, s: number, w: number): string[] => {
    const lines: string[] = [];
    let line = '';
    for (const ch of fit(text)) {
      if (line && f.widthOfTextAtSize(line + ch, s) > w && !NO_HEAD.includes(ch)) { lines.push(line); line = ''; }
      line += ch;
    }
    return line ? [...lines, line] : lines;
  };
  const put = (text: string, f: typeof font, s: number, o: { x?: number; lead?: number; center?: boolean } = {}) => {
    const x = o.x ?? 0;
    for (const l of wrap(text, f, s, width - x)) {
      const step = s * (o.lead ?? 1.65);
      if (y - step < margin) { page = pdf.addPage([PAGE.width, PAGE.height]); y = PAGE.height - margin; }
      y -= step;
      page.drawText(l, { x: o.center ? (PAGE.width - f.widthOfTextAtSize(l, s)) / 2 : margin + x, y, size: s, font: f, color: ink });
    }
  };
  put(title, bold, poster ? size * 1.7 : 17, { center: true });
  y -= poster ? size : 6;
  if (opts.company && !poster) put(opts.company, font, 10.5, { center: true });
  y -= size * 0.8;
  for (const b of ruleBlocks(doc.body)) {
    if ('heading' in b) {
      y -= size * 0.7;
      // 見出しだけがページの下に残らないようにする
      if (y - size * 5 < margin) { page = pdf.addPage([PAGE.width, PAGE.height]); y = PAGE.height - margin; }
      put(b.heading, bold, size * (poster ? 1.15 : 1.05));
      continue;
    }
    // 「（1）」「・」で始まる行は、少し下げる。意見書の書く欄は、手で書けるように行を空ける
    if (/^＿+$/.test(b.text)) { put(b.text, font, size, { lead: 2.6 }); continue; }
    const item = /^(（\d+）|・)/.test(b.text);
    put(b.text, font, size, { x: item ? size : 0 });
    if (poster) y -= size * 0.35;
  }
  if (poster && opts.company) { y -= size; put(opts.company, bold, size, { center: true }); }
  return { bytes: await pdf.save(), pages: pdf.getPageCount() };
}
