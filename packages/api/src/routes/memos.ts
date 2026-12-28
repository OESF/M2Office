/**
 * @file 秘書のメモの API（スマホのメモのページが使う）。本人のメモの一覧・打って残す・声で残す・済み・あとで・やめる。
 *
 * 秘書も同じ処理（MemoService）を使う（仕様書 第13.1節 A-2）。見られるのは本人のメモだけ。承認は挟まない（本人だけのもの）。
 *
 * @see 仕様書 第10.17節 メモと催促
 */

import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { MEMO_RECORD_MAX_SEC, MEMO_TEXT_MAX, type SecretaryMemo } from '@m2office/shared';
import { LIVE_SAMPLE_RATE, TranscribeError, memoTimeText, transcribeRecording, wavHeader, withAiUsage, type MemoAction } from '@m2office/core';
import type { AppDeps } from '../context.js';
import { recordingUnavailable } from '../recording-check.js';
import type { AppEnv } from '../middleware/tenant.js';

/** 声のメモの大きさの上限（16 kHz・モノラル・16 ビットの 3 分と少し）。 */
const AUDIO_MAX_BYTES = Math.ceil(LIVE_SAMPLE_RATE * 2 * (MEMO_RECORD_MAX_SEC + 5));

/** 画面に返すメモの形（時刻の言い方を添える）。 */
function view(m: SecretaryMemo, now: Date, tz: string) {
  return {
    id: m.id, text: m.text, kind: m.kind, state: m.state, source: m.source, createdAt: m.createdAt, closedAt: m.closedAt,
    remindAt: m.remindAt, remindText: m.remindAt ? memoTimeText(m.remindAt, now, tz) : null,
    dueAt: m.dueAt, dueText: m.dueAt ? memoTimeText(m.dueAt, now, tz) : null,
    overdue: !!m.dueAt && m.state === 'open' && Date.parse(m.dueAt) < now.getTime(),
  };
}

/** 文字起こしの行の頭（`[00:03] 話者 1:`）を外し、メモの本文にする。 */
export function transcriptToMemoText(text: string): string {
  return text.split('\n')
    .map((l) => l.replace(/^\[[\d:]+\]\s*/, '').replace(/^話者 ?\d+(（[^）]{1,20}）)?\s*[:：]\s*/, '').trim())
    .filter(Boolean)
    .join(' ');
}

/**
 * 秘書のメモの API（仕様書 第10.17節）。
 *
 * @remarks
 * どの操作も本人のメモだけ（ほかの人のメモ・ほかの会社のメモは「見つからない」。不変則 I-2）。
 * 声のメモは、録音を置き場に残さず、その場で文字にしてから捨てる（第10.5.3節）。録音を文字にできない会社では受け取らない（第9.4.5節）。
 */
export function memosRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  app.get('/', async (c) => {
    const { tenant, user } = c.get('ctx');
    const now = new Date();
    const o = await deps.memos.overview(tenant.id, user.id, now);
    const v = (list: SecretaryMemo[]) => list.map((m) => view(m, now, o.timeZone));
    const recordRefusal = await recordingUnavailable(deps, tenant.id);
    return c.json({
      overdue: v(o.overdue), today: v(o.today), upcoming: v(o.upcoming), untimed: v(o.untimed), past: v(o.past), closed: v(o.closed),
      // 録る押し釦を出すか（録音を文字にできない会社では、打つ欄だけにする。第10.17.7節）
      canRecord: recordRefusal === null,
    });
  });

  /** 打ったメモを残す。秘書が読み取る（第10.17.2節）。 */
  app.post('/', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ text?: unknown }>().catch(() => ({} as { text?: unknown }));
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    if (!text) return c.json({ error: 'メモの中身がありません' }, 400);
    if (text.length > MEMO_TEXT_MAX * 2) return c.json({ error: `メモは ${MEMO_TEXT_MAX} 字までです` }, 400);
    const now = new Date();
    const llm = await deps.ai.llmFor(tenant.id).catch(() => null);
    const m = await withAiUsage({ userId: user.id, purpose: 'secretary' }, () => deps.memos.addFromText(tenant.id, user.id, text, 'mobile', llm, now));
    const { timeZone } = await deps.memos.overview(tenant.id, user.id, now);
    return c.json({ memo: view(m, now, timeZone) }, 201);
  });

  /** 声のメモ（16 kHz・モノラル・16 ビットの PCM。本文はそのままのバイト）を文字にして残す。録音は残さない。 */
  app.post('/audio',
    bodyLimit({ maxSize: AUDIO_MAX_BYTES, onError: (c) => c.json({ error: `声のメモは ${MEMO_RECORD_MAX_SEC / 60} 分までです` }, 413) }),
    async (c) => {
      const { tenant, user } = c.get('ctx');
      const refusal = await recordingUnavailable(deps, tenant.id);
      if (refusal) return c.json({ error: refusal }, 400);
      const pcm = new Uint8Array(await c.req.arrayBuffer());
      if (pcm.byteLength < LIVE_SAMPLE_RATE / 2) return c.json({ error: '声が短すぎて聞き取れませんでした' }, 400);
      const llm = await deps.ai.llmFor(tenant.id);
      const wav = new Uint8Array(44 + pcm.byteLength);
      wav.set(wavHeader(pcm.byteLength), 0);
      wav.set(pcm, 44);
      let heard: string;
      try {
        const t = await withAiUsage({ userId: user.id, purpose: 'transcribe' }, () => transcribeRecording(wav, 'wav', { llm, hints: [] }));
        heard = transcriptToMemoText(t.text);
      } catch (err) {
        return c.json({ error: err instanceof TranscribeError ? err.message : '声を文字にできませんでした' }, 400);
      }
      if (!heard) return c.json({ error: '声を聞き取れませんでした' }, 400);
      const now = new Date();
      const m = await withAiUsage({ userId: user.id, purpose: 'secretary' }, () => deps.memos.addFromText(tenant.id, user.id, heard, 'mobile', llm, now));
      const { timeZone } = await deps.memos.overview(tenant.id, user.id, now);
      return c.json({ memo: view(m, now, timeZone), heard }, 201);
    });

  /** 済み・やめる・戻す・あとで（`minutes` 分後。省けば 30 分後）。 */
  app.post('/:id/:action', async (c) => {
    const { tenant, user } = c.get('ctx');
    const kind = c.req.param('action');
    const body = await c.req.json<{ minutes?: unknown }>().catch(() => ({} as { minutes?: unknown }));
    const minutes = typeof body.minutes === 'number' && body.minutes > 0 ? Math.min(body.minutes, 7 * 24 * 60) : undefined;
    const action: MemoAction | null = kind === 'done' || kind === 'cancel' || kind === 'reopen' ? { kind }
      : kind === 'snooze' ? { kind, ...(minutes ? { minutes } : {}) } : null;
    if (!action) return c.json({ error: '分からない操作です' }, 400);
    const now = new Date();
    const m = await deps.memos.act(tenant.id, user.id, c.req.param('id'), action, now);
    if (!m) return c.json({ error: 'メモが見つかりません' }, 404);
    const { timeZone } = await deps.memos.overview(tenant.id, user.id, now);
    return c.json({ memo: view(m, now, timeZone) });
  });

  return app;
}
