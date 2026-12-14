/**
 * @file Web のフォームの公開のページ（仕様書 第54.5.5節）。会社のサイトに貼られ、ログインの無い人が開いて送る。
 *
 * 会社の判定とログインより前に置き、URL の鍵から会社を引く（在庫の公開と同じ。第29.12.1節）。
 * ページはスクリプトを持たず、外のものを読まず、送り先は同じページだけ。どのサイトの iframe にも入れてよい。
 * 鍵が違う・外した・会社を止めたものは、区別せずに同じ 404 にする。発信元の IP アドレスは回数を数えるだけで残さない。
 */

import { Hono } from 'hono';
import { FORM_BODY_MAX, FormRateLimiter, renderFormDone, renderFormExpired, renderFormMissing, renderFormPage } from '@m2office/core';
import { clientAddress } from '../client-address.js';
import type { AppDeps } from '../context.js';

/** ページの見出し。スクリプトと外の読み込みを許さず、送り先は同じページだけ。どのサイトの iframe にも入れてよい。 */
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors *; base-uri 'none'; form-action 'self'";

/**
 * フォームのページ（`GET /v1/public/forms/:key`）と、送られたものを受ける口（`POST /v1/public/forms/:key`）。
 *
 * @remarks 送るのは `application/x-www-form-urlencoded`（ページのフォームのまま）。{@link FORM_BODY_MAX} を超えるものは 413。
 * ロボットとみなしたもの・回数の上限を超えたものにも、見た目は同じ「送りました」を返す
 */
export function formsPublicRoute(deps: AppDeps) {
  const app = new Hono();
  const limiter = new FormRateLimiter();

  const headers = (c: { header: (k: string, v: string) => void }) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Content-Security-Policy', PAGE_CSP);
  };

  app.get('/:key', async (c) => {
    headers(c);
    try {
      const view = await deps.formEntrance.page(c.req.param('key'));
      return view ? c.html(renderFormPage(view)) : c.html(renderFormMissing(), 404);
    } catch (err) {
      deps.log.warn('フォームのページを出せませんでした', { error: String(err) });
      return c.html(renderFormMissing(), 500);
    }
  });

  app.post('/:key', async (c) => {
    headers(c);
    const key = c.req.param('key');
    const length = Number(c.req.header('content-length') ?? '0');
    if (length > FORM_BODY_MAX) return c.html(renderFormMissing(), 413);
    const type = (c.req.header('content-type') ?? '').toLowerCase();
    if (!type.startsWith('application/x-www-form-urlencoded')) return c.html(renderFormMissing(), 415);
    const raw = await c.req.text();
    if (Buffer.byteLength(raw) > FORM_BODY_MAX) return c.html(renderFormMissing(), 413);
    const form: Record<string, string> = {};
    for (const [k, v] of new URLSearchParams(raw)) if (!(k in form)) form[k] = v;
    try {
      const allowed = limiter.allow(clientAddress(c), key);
      const r = await deps.formEntrance.submit(key, form, allowed);
      switch (r.kind) {
        case 'not_found': return c.html(renderFormMissing(), 404);
        case 'closed': return c.html(renderFormPage(r.view));
        case 'invalid': return c.html(renderFormPage(r.view, r.errors, r.values), 400);
        case 'expired': return c.html(renderFormExpired(r.view));
        case 'done': return c.html(renderFormDone(r.view, r.at));
      }
    } catch (err) {
      deps.log.warn('フォームで送られたものを受けられませんでした', { error: String(err) });
      return c.html(renderFormMissing(), 500);
    }
  });

  return app;
}
