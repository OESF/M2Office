/**
 * @file 満足度の答えのページ（仕様書 第60.19.5節）。お客様が、メールのリンクからログイン無しで開いて答える。
 *
 * 会社の判定とログインより前に置き、URL の鍵（会社とその 1 通を暗号にしたもの）から会社を引く（配信の停止と同じ。第27.9.1節）。
 * 開いただけでは何も記録しない。偽の鍵・消した会社・消した 1 通は、区別せずに同じ 404 にする。
 * 発信元の IP アドレスは回数を数えるだけで残さない。ここから推論は呼ばない。
 */

import { Hono } from 'hono';
import { FORM_BODY_MAX, FormRateLimiter, renderFormMissing, renderSurveyBusy, renderSurveyDone, renderSurveyPage } from '@m2office/core';
import type { CrmSurveyScore } from '@m2office/shared';
import { clientAddress } from '../client-address.js';
import type { AppDeps } from '../context.js';

/** ページの見出し。スクリプトと外の読み込みを許さず、送り先は同じページだけ。ほかのサイトの中には入れさせない。 */
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const KEY = /^[A-Za-z0-9_-]{16,2048}$/;

/** 満足度の答えのページ（`GET /v1/public/survey/:key`）と、答えを受ける口（`POST /v1/public/survey/:key`）。 */
export function surveyPublicRoute(deps: AppDeps) {
  const app = new Hono();
  const limiter = new FormRateLimiter();

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Content-Security-Policy', PAGE_CSP);
    await next();
  });

  app.get('/:key', async (c) => {
    const key = c.req.param('key');
    try {
      const view = KEY.test(key) ? await deps.crm.surveys?.open(key) : null;
      return view ? c.html(renderSurveyPage(view)) : c.html(renderFormMissing(), 404);
    } catch (err) {
      deps.log.warn('満足度のページを出せませんでした', { err });
      return c.html(renderFormMissing(), 500);
    }
  });

  app.post('/:key', async (c) => {
    const key = c.req.param('key');
    if (Number(c.req.header('content-length') ?? '0') > FORM_BODY_MAX) return c.html(renderFormMissing(), 413);
    if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/x-www-form-urlencoded')) return c.html(renderFormMissing(), 415);
    const raw = await c.req.text();
    if (Buffer.byteLength(raw) > FORM_BODY_MAX) return c.html(renderFormMissing(), 413);
    const form = new URLSearchParams(raw);
    try {
      const view = KEY.test(key) ? await deps.crm.surveys?.open(key) : null;
      if (!view) return c.html(renderFormMissing(), 404);
      if (view.closed) return c.html(renderSurveyPage(view));
      const score = /^[1-5]$/.test(form.get('score') ?? '') ? Number(form.get('score')) as CrmSurveyScore : null;
      if (!score) return c.html(renderSurveyPage(view, true), 400);
      if (!limiter.allow(clientAddress(c), key)) return c.html(renderSurveyBusy(view), 429);
      const done = await deps.crm.surveys!.answer(key, score, form.get('comment') ?? '');
      if (!done) return c.html(renderFormMissing(), 404);
      return c.html(done.closed ? renderSurveyPage(done) : renderSurveyDone(done));
    } catch (err) {
      deps.log.warn('満足度の答えを受けられませんでした', { err });
      return c.html(renderFormMissing(), 500);
    }
  });

  return app;
}
