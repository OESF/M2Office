/**
 * @file 動画の場面の時間を決める（仕様書 第64.6節の段 5）。読み上げの長さと読める時間を守り、場面の変わり目を曲の拍に合わせる。
 */

import { MEDIA_BEATS, MEDIA_SCRIPT_LIMITS, solidSettled, type MediaScene, type MediaScript } from '@m2office/shared';

/** 場面ごとの時間（秒）。 */
export interface MediaTimeline {
  starts: number[];
  durations: number[];
  /** 読み上げの始まり（場面ごと。読まない場面は `null`） */
  speech: (number | null)[];
  total: number;
  /** 1 拍の長さ */
  beat: number;
}

/** 読み上げの前と後の間（秒）。 */
const LEAD = 0.25;
const TAIL = 0.35;

/** 場面に出る字。 */
export function sceneText(s: MediaScene): string {
  return [s.head, ...s.lines, s.sub, s.number, s.unit].join('');
}

/** 字を読むのに要る時間（秒）。1 秒に 5 字まで。立体の字は、正面を向いてから数える。 */
export function readingTime(s: MediaScene): number {
  const chars = [...sceneText(s).replace(/\s/g, '')].length;
  const read = chars / MEDIA_SCRIPT_LIMITS.charsPerSecond;
  // 動画の場面は、動きが分かるだけの長さを取る（1 か所 3 秒から。第64.8節）
  if (s.kind === 'movie') return Math.max(2.8, read + 0.6);
  if (!s.solid) return Math.max(1.6, read + 0.5);
  const big = s.kind === 'count' ? `${s.number}${s.unit}` : s.head;
  return Math.max(2.4, read + solidSettled({ lines: [{ text: big, strong: [] }] }) * 0.7) + (s.solid.move === 'fly' ? 0.65 : 0);
}

/**
 * 場面の時間を決める。
 *
 * @param speechMs 場面ごとの読み上げの長さ（ミリ秒。読まなければ 0）
 * @returns 時間と、長さに入りきらず外した場面の番号。最初と最後の場面は外さない
 * @remarks 全体の長さは、台本の秒数ちょうどにする（最後の場面を、余りの分だけ延ばす）
 */
export function mediaTimeline(script: Pick<MediaScript, 'seconds' | 'beat' | 'scenes'>, speechMs: number[]): { timeline: MediaTimeline; kept: number[]; dropped: number[] } {
  const beat = 60 / (script.beat ? MEDIA_BEATS[script.beat].bpm : 120);
  const budget = Math.floor(script.seconds / beat + 1e-6);
  const need = script.scenes.map((s, i) => {
    const ms = speechMs[i] ?? 0;
    return Math.max(2, Math.ceil(Math.max(readingTime(s), ms ? LEAD + ms / 1000 + TAIL : 0) / beat - 0.15));
  });
  const kept = script.scenes.map((_, i) => i);
  const dropped: number[] = [];
  const sum = () => kept.reduce((n, i) => n + need[i]!, 0);
  // 入りきらなければ、真ん中のいちばん長い場面から外す
  while (sum() > budget && kept.length > 2) {
    const middle = kept.slice(1, -1);
    const longest = middle.reduce((a, b) => (need[b]! > need[a]! ? b : a));
    kept.splice(kept.indexOf(longest), 1);
    dropped.push(longest);
  }
  const beats = kept.map((i) => need[i]!);
  // 余った拍は、短い場面から順に配る。締めには多めに残す
  for (let spare = budget - beats.reduce((a, b) => a + b, 0), turn = 0; spare > 0; spare--, turn++) {
    if (turn % 4 === 3) { beats[beats.length - 1]! += 1; continue; }
    const ratio = beats.map((b, k) => b / need[kept[k]!]!);
    beats[ratio.indexOf(Math.min(...ratio))]! += 1;
  }
  const starts: number[] = [];
  let at = 0;
  for (const b of beats) { starts.push(at * beat); at += b; }
  const durations = starts.map((x, i) => (i < starts.length - 1 ? starts[i + 1]! : script.seconds) - x);
  // 読み上げが全体の長さに入らないとき（2 場面だけになっても長いとき）は、場面の終わりで切れる
  const speech = kept.map((i, k) => (speechMs[i] ? starts[k]! + LEAD : null));
  return { timeline: { starts, durations, speech, total: script.seconds, beat }, kept, dropped: dropped.sort((a, b) => a - b) };
}
