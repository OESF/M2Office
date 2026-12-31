/**
 * @file ブリーフの本文を、項目ごとに分ける（仕様書 第9.5.5.1.5節、ADR-0213）。画面とエンジンが共通で使う。
 *
 * 推論は、見出しを見出しの印（`##`）なしの、ただの行で書くことがある。そのままだと画面で本文と区別が付かないため、
 * 決まった見出しの名前の行を見つけて `##` を付ける。前に届いたブリーフも、同じやり方で分けて出せる。
 */

import { answerTagsToMarkdown } from './text/answer-tags.js';
import { BRIEF_SECTIONS, WEEKLY_SECTIONS, type BriefSection, type BriefSettings, type WeeklySection } from './types/settings.js';

/** 項目の種類。画面のアイコンを決める。 */
export type BriefPartKind =
  | 'memo' | 'notice' | 'weather' | 'calendar' | 'todo' | 'mail' | 'approval' | 'inventory' | 'deadline' | 'inquiry'
  | 'subsidy' | 'sales' | 'customer' | 'project' | 'decision' | 'topic' | 'news' | 'event' | 'contact' | 'web' | 'learning' | 'numbers' | 'other';

/** ブリーフの項目 1 つ。 */
export interface BriefPart {
  kind: BriefPartKind;
  title: string;
  /** 見出しを除いた中身（Markdown）。 */
  body: string;
}

/** 見出しの言葉から種類を決める。上から順に見る（「承認待ちとメール」は承認待ち）。 */
const KINDS: readonly [RegExp, BriefPartKind][] = [
  [/^会社の数字/, 'numbers'], [/承認/, 'approval'], [/メモ/, 'memo'], [/お知らせ/, 'notice'], [/天気/, 'weather'], [/在庫/, 'inventory'],
  [/労務|申告|届出/, 'deadline'], [/問い合わせ/, 'inquiry'], [/補助金|助成金/, 'subsidy'], [/受注|請求/, 'sales'], [/フォロー/, 'customer'],
  [/プロジェクト/, 'project'], [/意思決定/, 'decision'], [/メール/, 'mail'], [/分野/, 'topic'], [/ニュース/, 'news'], [/イベント/, 'event'],
  [/名刺/, 'contact'], [/ToDo|期限/i, 'todo'], [/予定/, 'calendar'], [/Web/i, 'web'], [/秘書の学び/, 'learning'],
];

/** 見出しの印が無くても見出しとみなす行。朝と週のブリーフの見出しの名前（前の版の言い方を含む）。 */
const KNOWN: ReadonlySet<string> = new Set([
  '今日のメモ', '社内のお知らせ', '天気', '今日の天気', '今日の予定', 'ToDo', '今日のToDo', '今日が期限のToDo', '今日が期限のToDoと期限切れ',
  '返事の要りそうなメール', '承認待ち', '会社の数字', '在庫', '労務の期限', '税の申告と届出の期限', '問い合わせ', '補助金・助成金', '補助金・助成金の締め切り',
  '受注と請求書', 'お客様のフォロー', 'プロジェクトの作業', '意思決定支援', '関心の分野', '主なニュース', 'ひとこと',
  '今週の予定', '今週の期限', '今週の天気予報', '関心の分野の先週の動き', '今週のイベント', '承認待ちとメール', '名刺が新しくなった人', 'Webの便り', '秘書の学び',
]);

/** 決まった見出しの名前か。件数などの添え書き（「返事の要りそうなメール（3 件）」）を除いて比べる。 */
const isKnown = (title: string): boolean => KNOWN.has(title.replace(/（[^（）]*）$/, '').replace(/\s/g, ''));

/** `#` か `##` で始まる見出しの行か。 */
const HASHED = /^#{1,2}\s+\S/;

/**
 * 見出しの行なら題名を返す。
 *
 * @param marked 本文が `##` の見出しで書かれているか。書かれていれば `##` だけを見出しとし、`###` の小見出し（関心の分野の名前）を項目に分けない
 */
function headingOf(line: string, marked: boolean): string | null {
  const t = line.trim();
  const bare = t.replace(/^#{1,6}\s+/, '').replace(/^\*\*(.+)\*\*$/, '$1').replace(/^\d{1,2}(-\d){0,2}\.\s+/, '').replace(/[:：]$/, '').trim();
  if (HASHED.test(t)) return bare;
  if (marked) return null;
  return bare.length <= 40 && isKnown(bare) ? bare : null;
}

/**
 * ブリーフの本文を、最初の文と項目に分ける。
 *
 * @returns `lead` は最初の見出しより前の文（いちばん気をつけること）。見出しが 1 つも無ければ、全体が `lead` になる
 */
export function briefParts(body: string): { lead: string; parts: BriefPart[] } {
  // 見出しをタグ（<h3>天気</h3>）で書くことがある。先に読み替えないと、項目に分けられない
  const lines = answerTagsToMarkdown(body).split('\n');
  const marked = lines.filter((l) => HASHED.test(l.trim())).length >= 2;
  const lead: string[] = [];
  const parts: { kind: BriefPartKind; title: string; lines: string[] }[] = [];
  for (const line of lines) {
    const title = headingOf(line, marked);
    // ブリーフの題名は画面と通知が持つ
    if (title && /^(朝の|週次)ブリーフ/.test(title)) continue;
    if (title) parts.push({ kind: KINDS.find(([re]) => re.test(title))?.[1] ?? 'other', title, lines: [] });
    else (parts.at(-1)?.lines ?? lead).push(line);
  }
  return { lead: lead.join('\n').trim(), parts: parts.map((s) => ({ kind: s.kind, title: s.title, body: s.lines.join('\n').trim() })) };
}

/** 種類から、選べる項目を決める。労務と税の期限は種類が同じなので、名前で分ける。 */
const SECTION_OF: Partial<Record<BriefPartKind, BriefSection | WeeklySection>> = {
  memo: 'memo', weather: 'weather', calendar: 'schedule', todo: 'tasks', mail: 'mail', approval: 'approvals', inventory: 'inventory',
  inquiry: 'inquiries', subsidy: 'subsidies', sales: 'sales', customer: 'customers', project: 'projects', decision: 'decisions', topic: 'topics', news: 'news',
  event: 'events', contact: 'contacts', web: 'web', learning: 'learning', numbers: 'numbers',
};

/**
 * 項目が、選べる項目のどれに当たるか。
 *
 * @returns 決まった見出しの名前でなければ `null`（推論が付けた別の名前の項目を、取り違えて外さないため）
 */
export function briefSectionOf(part: Pick<BriefPart, 'kind' | 'title'>): BriefSection | WeeklySection | null {
  if (!isKnown(part.title) || part.title.includes('承認待ちとメール')) return null;
  if (part.kind === 'deadline') return part.title.includes('労務') ? 'labor' : 'tax';
  return SECTION_OF[part.kind] ?? null;
}

/** ブリーフの業務の ID から、朝か週かを決める。どちらでもなければ `null`。 */
export const briefKindOf = (agentId: string): 'morning' | 'weekly' | null =>
  agentId === 'morning-brief' ? 'morning' : agentId === 'weekly-brief' ? 'weekly' : null;

/** 本人が、そのブリーフから外した項目。 */
export const omittedSections = (brief: Partial<Pick<BriefSettings, 'omit' | 'weeklyOmit'>> | undefined, kind: 'morning' | 'weekly'): readonly (BriefSection | WeeklySection)[] =>
  (kind === 'weekly' ? brief?.weeklyOmit : brief?.omit) ?? [];

/**
 * 届ける本文を整える。見出しの印をそろえ（通知・秘書の答え・書き出しでも、見出しが見出しとして出るように）、
 * 項目を決まった順に並べ、本人が外した項目を除く。
 *
 * @param kind 朝か週か。省くと、並べ替えも除くこともしない
 * @remarks 順番と外した項目を推論に任せると、日によって変わったり、残ったりする
 */
export function tidyBrief(body: string, kind: 'morning' | 'weekly' | null = null, omit: readonly string[] = []): string {
  const { lead, parts } = briefParts(body);
  let kept = parts;
  if (kind) {
    const order: string[] = (kind === 'weekly' ? WEEKLY_SECTIONS : BRIEF_SECTIONS).map((s) => s.id);
    // お知らせは、週次では先頭、朝では今日のメモの次
    order.splice(kind === 'weekly' ? 0 : 1, 0, 'notice');
    let last = -1;
    const ranked = parts.map((p) => {
      const id = p.title === 'ひとこと' ? 'last' : p.kind === 'notice' && isKnown(p.title) ? 'notice' : briefSectionOf(p);
      const at = id === 'last' ? order.length : id ? order.indexOf(id) : -1;
      // 決まった名前でない項目は、すぐ前の項目に付いたまま動かす
      if (at >= 0) last = at;
      return { p, id, at: at >= 0 ? at : last };
    });
    kept = ranked.filter((r) => !r.id || !omit.includes(r.id)).sort((a, b) => a.at - b.at).map((r) => r.p);
  }
  return [lead, ...kept.map((s) => `## ${s.title}\n\n${s.body}`.trim())].filter(Boolean).join('\n\n');
}

/** ラベルの急ぎ具合。`late` は過ぎたもの、`soon` は今日・明日や残りの少ないもの、`plain` はそのほか。 */
export type BriefLabelTone = 'late' | 'soon' | 'plain';

/** 行の先頭の【…】を、ラベルと残りの文に分ける。ラベルが無ければ `null`。 */
export function briefLineLabel(line: string): { label: string; tone: BriefLabelTone; rest: string } | null {
  const m = /^【([^【】]{1,14})】\s*/.exec(line);
  if (!m) return null;
  const label = m[1]!.trim();
  const tone = /過ぎ|切れ|遅れ/.test(label) ? 'late' : /今日|明日|あと|残り/.test(label) ? 'soon' : 'plain';
  return { label, tone, rest: line.slice(m[0].length) };
}
