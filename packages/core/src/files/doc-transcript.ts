/**
 * @file 録音から作った文書に、文字起こしの全文を付ける（仕様書 第9.5.5.3節、ADR-0221）。
 *
 * まとめた本文は推論が書き、**文字起こしはプログラムがそのまま付ける**。推論に書き写させると、長い録音で時間がかかり、
 * 作り直すたびに元の言葉が変わりうるため。話した人の名前を足すときも、名札だけを決まった形で替える。
 */

/** 文書の中の、文字起こしの見出し。 */
export const TRANSCRIPT_HEADING = '文字起こし';

/** 本文の終わりに書かれた文字起こしの節。推論が指示に反して書いたときに、二重に付けないために外す。 */
const WRITTEN = new RegExp(`(^|\\n)#{1,4}\\s*${TRANSCRIPT_HEADING}(の全文)?\\s*\\n[\\s\\S]*$`);

/** 本文から、文字起こしの節（とその後ろ）を外す。 */
export const withoutTranscript = (body: string): string => body.replace(WRITTEN, '').trimEnd();

/**
 * 文書に入れる文にする（本文の後ろに文字起こし）。
 *
 * @param body まとめた本文（Markdown）。空なら、文字起こしだけの文書
 * @remarks 1 つの発言を 1 つの段落にする。空の行を挟まないと、テンプレートの文書では前の発言とつながって 1 行になる
 */
export function composeWithTranscript(body: string, transcript: string): string {
  const lines = transcript.split('\n').map((x) => x.trim()).filter(Boolean).join('\n\n');
  return body ? `${body}\n\n## ${TRANSCRIPT_HEADING}\n\n${lines}` : lines;
}

/**
 * 話した人の名前を、文字起こしの名札（行の始めの「話者 1」）に添える。前に添えた名前は入れ替える。
 *
 * @param names 「話者 1=鈴木 美咲」の並び
 * @returns 替えた文字起こしと、形が違うか文字起こしに居なくて替えられなかったもの
 * @remarks 話の中身の言葉は変えない（元の言葉を確かめるためのものなので）
 */
export function nameSpeakers(transcript: string, names: string[]): { text: string; missed: string[] } {
  const missed: string[] = [];
  let text = transcript;
  for (const n of names) {
    const m = /^\s*話者\s*(\d+)\s*[=＝:：]\s*(.{1,20}?)\s*$/.exec(n);
    const label = m ? new RegExp(`^(\\[[\\d:]+\\]\\s*)話者 ?${m[1]}(（[^）]{1,20}）)?(?=\\s*[:：])`, 'gm') : null;
    if (!m || !label || !label.test(text)) { missed.push(n); continue; }
    label.lastIndex = 0;
    const name = m[2]!.replace(/[（）]/g, '');
    text = text.replace(label, (_all, time: string) => `${time}話者 ${m[1]}（${name}）`);
  }
  return { text, missed };
}
