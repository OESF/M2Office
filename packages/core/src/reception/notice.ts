/**
 * @file 受付に貼る掲示の PDF（仕様書 第56.12節・第56.30.6節）。A4 の 1 枚。いまの設定から決まったプログラムが作り、推論は使わない。
 *
 * カメラとマイクで何をし、何を残すかを、来訪者に正しく伝えるための紙なので、使っていないこと（声の受付を切っている会社のマイクと AI）は書かない。
 */

import { PDFDocument, rgb, type PDFImage } from 'pdf-lib';
import { RECEPTION_LIMITS } from '@m2office/shared';
import { embedJapaneseFonts } from '../files/pdf-render.js';

/** 掲示に載せること。 */
export interface ReceptionNoticeInput {
  company: string;
  phone: string;
  /** 会社のロゴ（無ければ null） */
  logo: { bytes: Uint8Array; type: 'image/png' | 'image/jpeg' } | null;
  /** 声の受付を使っているか */
  voice: boolean;
  /** 来訪の記録を残す日数 */
  retentionDays: number;
  /** 内線の番号（無ければ空） */
  extension: string;
}

/** 掲示の文（見出しと中身）。 */
export interface ReceptionNoticeText {
  title: string;
  howTo: string[];
  items: { label: string; text: string }[];
  contact: string;
  english: string[];
}

/** 掲示の文を作る。 */
export function receptionNoticeText(x: ReceptionNoticeInput): ReceptionNoticeText {
  const days = RECEPTION_LIMITS.transcriptDays;
  return {
    title: x.voice ? 'AI の受付係がご用件を伺います' : '受付',
    howTo: [
      x.voice ? '画面の受付係に、そのままお話しください。' : '画面の「担当者を呼ぶ」を押してください。',
      'QR コードをお持ちの方は、画面の上のカメラにかざしてください。',
      ...(x.voice ? ['声を使わない方は、画面の「担当者を呼ぶ」を押してください。'] : []),
      ...(x.extension ? [`お電話は、内線 ${x.extension}`] : []),
    ],
    items: [
      { label: 'カメラ', text: '人が来られたことに気づくためと、QR コードを読むためだけに使います。映像は送らず、残しません。' },
      ...(x.voice ? [{ label: 'マイク', text: 'お話しになった声は、応対のために AI（Google の Gemini）へ送ります。声そのものは残しません。' }] : []),
      {
        label: '残すもの',
        text: `来訪の記録（会社名・お名前・ご用件・日時）を ${x.retentionDays} 日残し、その後に消します。${x.voice ? `会話の文は ${days} 日で消します。` : ''}`,
      },
    ],
    contact: [x.company, x.phone ? `電話 ${x.phone}` : ''].filter(Boolean).join('　'),
    english: [
      x.voice ? 'An AI receptionist will assist you. Please speak to the screen, or show your QR code to the camera above it.' : 'Please tap the call button on the screen, or show your QR code to the camera above it.',
      'The camera only detects visitors and reads QR codes. Video is never sent or stored.',
      ...(x.voice ? [`Your voice is sent to an AI service (Google Gemini) to respond to you, and the audio is not stored. Conversation text is deleted after ${days} days.`] : []),
      `Visit records (company, name, purpose, time) are deleted after ${x.retentionDays} days.`,
    ],
  };
}

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = 56;

/**
 * 掲示の PDF を作る。
 *
 * @returns PDF の中身
 *
 * @remarks ロゴが読めない形なら、ロゴを載せずに会社の名前だけを出す
 */
export async function renderReceptionNotice(input: ReceptionNoticeInput): Promise<Uint8Array> {
  const t = receptionNoticeText(input);
  const pdf = await PDFDocument.create();
  pdf.setTitle('受付の掲示');
  const { font, fit } = await embedJapaneseFonts(pdf, 'regular');
  const { font: bold } = await embedJapaneseFonts(pdf, 'bold');
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  const ink = rgb(0.12, 0.12, 0.12);
  const soft = rgb(0.38, 0.38, 0.38);
  const width = PAGE.width - MARGIN * 2;
  let y = PAGE.height - MARGIN;

  /** 幅に収まるように折り返す。英語は語の切れ目で、日本語は字ごとに折る（行の頭に句読点を置かない）。 */
  const wrap = (text: string, max: number, size: number, f = font): string[] => {
    const out: string[] = [];
    let line = '';
    for (const part of fit(text).match(/[A-Za-z0-9(),.'’-]+ ?|./gu) ?? []) {
      if (line && f.widthOfTextAtSize((line + part).trimEnd(), size) > max && !/^[、。）」]/.test(part)) { out.push(line.trimEnd()); line = ''; }
      line += part;
    }
    if (line) out.push(line.trimEnd());
    return out;
  };
  /** 中央にそろえて書く。会社の名前のように長さの決まらないものは、収まるまで字を小さくする。 */
  const center = (text: string, size: number, color = ink, f = font) => {
    let s = size;
    const shown = fit(text);
    while (s > 9 && f.widthOfTextAtSize(shown, s) > width) s -= 0.5;
    y -= s * 1.1;
    page.drawText(shown, { x: (PAGE.width - f.widthOfTextAtSize(shown, s)) / 2, y, size: s, font: f, color });
  };

  let logo: PDFImage | null = null;
  if (input.logo) {
    try { logo = input.logo.type === 'image/png' ? await pdf.embedPng(input.logo.bytes) : await pdf.embedJpg(input.logo.bytes); } catch { logo = null; }
  }
  if (logo) {
    const scale = Math.min(240 / logo.width, 80 / logo.height, 1);
    page.drawImage(logo, { x: (PAGE.width - logo.width * scale) / 2, y: y - logo.height * scale, width: logo.width * scale, height: logo.height * scale });
    y -= logo.height * scale + 14;
  }
  if (input.company) center(input.company, 18, ink, bold);
  y -= 26;
  center(t.title, 30, ink, bold);
  y -= 26;
  for (const h of t.howTo) {
    for (const l of wrap(h, width, 16)) center(l, 16);
    y -= 9;
  }
  y -= 18;
  for (const it of t.items) {
    page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE.width - MARGIN, y }, thickness: 0.7, color: rgb(0.78, 0.78, 0.78) });
    y -= 22;
    page.drawText(fit(it.label), { x: MARGIN, y, size: 13, font: bold, color: ink });
    for (const l of wrap(it.text, width - 90, 13)) {
      page.drawText(l, { x: MARGIN + 90, y, size: 13, font, color: ink });
      y -= 20;
    }
    y -= 2;
  }
  page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE.width - MARGIN, y }, thickness: 0.7, color: rgb(0.78, 0.78, 0.78) });
  y -= 24;
  for (const e of t.english) {
    for (const l of wrap(e, width, 10.5)) { page.drawText(l, { x: MARGIN, y, size: 10.5, font, color: soft }); y -= 15; }
    y -= 3;
  }
  if (t.contact) {
    y = MARGIN + 14;
    center(`お問い合わせ　${t.contact}`, 11, soft);
  }
  return pdf.save();
}
