/**
 * @file 紙の原本を捨てられるスキャナ保存（仕様書 第57.9.1節）の、期限・画像の細かさ・紙を捨ててよいかの決まり。
 *
 * **決めるのは決まったプログラムで、推論は使わない。確かめられないものは必ず「紙も残す」にする。**
 * 満たしているかの最後の判断は会社と税理士が行う。ここは、国税庁の一問一答で確かめた条件を数えるだけである。
 */

import { EXPENSE_LIMITS, type ExpenseReceipt, type ExpensesSettings } from '@m2office/shared';
import { imageSize } from '../signage/image-size.js';

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/**
 * 画像の縦横と、色つきかを中身から読む。JPEG と PNG だけ。読めなければどれも `null`。
 *
 * @remarks 名乗った値は信じない。色つきは「赤・緑・青が 256 階調ずつ」（JPEG は 3 成分・8 ビット、PNG は色の種類 2 か 6）
 */
export function receiptPixels(bytes: Uint8Array): { width: number | null; height: number | null; color: boolean | null } {
  const size = imageSize(bytes);
  if (!size) return { width: null, height: null, color: null };
  if (size.mime === 'image/png') return { width: size.width, height: size.height, color: bytes[24]! >= 8 && (bytes[25] === 2 || bytes[25] === 6) };
  let color: boolean | null = null;
  for (let at = 2; at + 9 < bytes.length && color === null;) {
    if (bytes[at] !== 0xff || bytes[at + 1] === 0xff) { at++; continue; }
    const marker = bytes[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) color = bytes[at + 4]! >= 8 && bytes[at + 9]! >= 3;
    else if (marker === 0xda) break;
    at += 2 + (bytes[at + 2]! << 8) + bytes[at + 3]!;
  }
  return { width: size.width, height: size.height, color };
}

/** 画像が、A4 の紙を 200 dpi で読み取ったのと同じ細かさ（2,338 × 1,654 画素）に足りるか。紙の大きさは分からないので、いつも A4 とみなす。 */
export function enoughPixels(r: Pick<ExpenseReceipt, 'width' | 'height'>): boolean {
  if (!r.width || !r.height) return false;
  return Math.max(r.width, r.height) >= EXPENSE_LIMITS.scanLongSide && Math.min(r.width, r.height) >= EXPENSE_LIMITS.scanShortSide;
}

/**
 * 入力の期限。領収書の日付から 2 か月と、そのあとの 7 営業日（Q-538）。
 *
 * @param date 領収書の日付（YYYY-MM-DD）
 * @param isBusinessDay その日が会社の営業日か
 * @returns 期限の日
 * @example 4 月 21 日の領収書なら、2 か月の終わりは 6 月 20 日。そこから 7 営業日めの日
 */
export async function scanDeadline(date: string, isBusinessDay: (day: string) => Promise<boolean>): Promise<string> {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  // 同じ日が無い月は、月の終わりで数える
  const last = new Date(Date.UTC(y, m - 1 + EXPENSE_LIMITS.scanMonths + 1, 0)).getUTCDate();
  const end = addDays(new Date(Date.UTC(y, m - 1 + EXPENSE_LIMITS.scanMonths, Math.min(d, last))).toISOString().slice(0, 10), -1);
  let day = end;
  let left: number = EXPENSE_LIMITS.scanBusinessDays;
  for (let n = 1; n <= 60 && left > 0; n++) {
    const next = addDays(end, n);
    if (await isBusinessDay(next)) { left -= 1; day = next; }
  }
  // 営業日が見つからない会社では、延ばさない
  return left > 0 ? end : day;
}

/** 紙を捨ててよいかの答え。 */
export interface PaperVerdict {
  paper: 'discard' | 'keep';
  reason: string;
}

/**
 * 紙の原本を捨ててよいかを決める（会社がスキャナ保存を使っているときだけ呼ぶ）。
 *
 * @param r 領収書（縦横と色は {@link receiptPixels} で読んだもの）
 * @param input.date 経費の日付（領収書の日付）。無ければ `null`
 * @param input.matched 紙を持っている人が「紙と同じに写っています」と確かめたか
 * @param input.since スキャナ保存を使い始めた日時
 */
export async function paperVerdict(
  r: Pick<ExpenseReceipt, 'kind' | 'width' | 'height' | 'color' | 'uploadedAt'>,
  input: { date: string | null; matched: boolean; since: string; isBusinessDay: (day: string) => Promise<boolean> },
): Promise<PaperVerdict> {
  const keep = (reason: string): PaperVerdict => ({ paper: 'keep', reason });
  const jstDay = (at: string) => new Date(Date.parse(at) + 9 * 3_600_000).toISOString().slice(0, 10);
  if (r.kind === 'pdf') return keep('PDF は画像の細かさを確かめられません');
  if (!input.date) return keep('領収書の日付がありません');
  if (r.uploadedAt < input.since || input.date < jstDay(input.since)) return keep('スキャナ保存を使い始める前の領収書です');
  if (r.width === null || r.height === null || r.color === null) return keep('画像の細かさを確かめられません');
  if (!enoughPixels(r)) return keep(`画像が小さすぎます（${r.width}×${r.height} 画素）`);
  if (!r.color) return keep('色の付いていない画像です');
  const deadline = await scanDeadline(input.date, input.isBusinessDay);
  if (jstDay(r.uploadedAt) > deadline) return keep(`入れる期限（${deadline}）を過ぎています`);
  if (!input.matched) return keep('紙と見比べたかを確かめていません');
  return { paper: 'discard', reason: '' };
}

/** 会社の設定を変える前の確かめ。3 つの印がそろわなければ、足りないことを返す。 */
export function scanMarksMissing(marks: unknown): string {
  const m = (marks && typeof marks === 'object' ? marks : {}) as Record<string, unknown>;
  return (['rule', 'readable', 'advisor'] as const).every((k) => m[k] === true) ? '' : '使い始めるには、3 つとも確かめて印を付けてください';
}

/** スキャナ保存がいま働いているか（クラウド版で、会社が使い始めている）。働いていれば使い始めた日時。 */
export function scanSince(s: ExpensesSettings, available: boolean): string | null {
  return available && s.scan.enabled ? s.scan.since : null;
}
