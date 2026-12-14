/**
 * @file 外からの呼び出しの受け口（仕様書 第54.5.6節）。外のシステム（kintone・ネットショップなど）の Webhook が、ログインの無いまま呼ぶ。
 *
 * 会社の判定とログインより前に置き、URL の鍵から会社を引く（在庫・LINE の受け口と同じ）。
 * 受け付けたことと受付の番号だけを返し、業務の結果は返さない（承認なしに会社の情報を外へ出さないため。第9.4.0節）。
 * 鍵が違う・止めた・外した・会社が止まっているは、区別せずに同じ 404。発信元の IP アドレスは残さない。
 */

import { Hono } from 'hono';
import { CALL_BODY_MAX } from '@m2office/core';
import type { AppDeps } from '../context.js';

/**
 * 呼び出しを受ける（`POST /v1/hooks/calls/:key`）。
 *
 * @remarks 中身は JSON・フォームの形・文のどれでもよい（{@link CALL_BODY_MAX} まで。超えれば 413）。
 * `Idempotency-Key` の見出しか JSON の `eventId` が同じものは、7 日のうちなら業務を始めずに前と同じ受付の番号を返す
 */
export function callHooksRoute(deps: AppDeps) {
  const app = new Hono();

  app.post('/:key', async (c) => {
    c.header('Cache-Control', 'no-store');
    const length = Number(c.req.header('content-length') ?? '0');
    if (length > CALL_BODY_MAX) return c.json({ error: 'payload too large' }, 413);
    const body = await c.req.text();
    if (Buffer.byteLength(body) > CALL_BODY_MAX) return c.json({ error: 'payload too large' }, 413);
    try {
      const idempotencyKey = c.req.header('idempotency-key');
      const r = await deps.callEntrance.take(c.req.param('key'), {
        contentType: c.req.header('content-type') ?? '', body, ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (r.retryAfter) c.header('Retry-After', String(r.retryAfter));
      return c.json(r.body, r.status);
    } catch (err) {
      deps.log.warn('外からの呼び出しを受けられませんでした', { error: String(err) });
      return c.json({ error: 'unavailable' }, 503);
    }
  });

  return app;
}
