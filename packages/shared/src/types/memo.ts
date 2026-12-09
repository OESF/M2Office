/**
 * @file 秘書のメモの型（仕様書 第10.17節、ADR-0155）。
 *
 * 秘書に話すか打つだけで残せる、本人だけのメモ。秘書が本文・種類・知らせる時刻・期限を読み取り、時刻に知らせ、期限に催促する。
 */

/** メモの種類。やること（終わらせる用事）か、覚え書き（覚えておくだけのこと）。 */
export type MemoKind = 'todo' | 'note';

/** メモの状態。残っている・済み・やめた。 */
export type MemoState = 'open' | 'done' | 'cancelled';

/** どこから残したか（第10.17.1節）。`capture` は秘書が会話から拾った本人の用事（第10.12節）。 */
export type MemoSource = 'secretary' | 'chat' | 'mobile' | 'capture';

/** 本人のメモ 1 件。 */
export interface SecretaryMemo {
  id: string;
  tenantId: string;
  userId: string;
  /** 本文（言いよどみを除いたもの）。 */
  text: string;
  kind: MemoKind;
  /** 知らせる時刻（ISO 8601）。無ければ時刻では知らせない。 */
  remindAt: string | null;
  /** 期限（ISO 8601）。やることだけが持つ。 */
  dueAt: string | null;
  /** 期限の前に 1 度知らせる時刻（ISO 8601。推論が決める）。 */
  nudgeAt: string | null;
  state: MemoState;
  source: MemoSource;
  createdAt: string;
  updatedAt: string;
  /** 済んだ・やめた日時。 */
  closedAt: string | null;
  /** 知らせる時刻の知らせを送った日時（同じ知らせを 2 度送らない）。 */
  remindedAt: string | null;
  /** 期限の前の知らせを送った日時。 */
  nudgedAt: string | null;
  /** 期限に「終わりましたか」と聞いた日時。 */
  dueAskedAt: string | null;
}

/** メモの本文の長さの上限。 */
export const MEMO_TEXT_MAX = 500;

/** 済んだメモ・やめたメモを残す日数（Q-400）。 */
export const MEMO_KEEP_DAYS = 90;

/** スマホのメモのページで録り続けられる秒数（第10.17.7節）。 */
export const MEMO_RECORD_MAX_SEC = 180;
