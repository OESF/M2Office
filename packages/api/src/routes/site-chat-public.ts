/**
 * @file サイトのチャットの公開の口（仕様書 第51.8節）。会社のサイトに貼られ、ログインの無いお客様が開いて質問する。
 *
 * 会社の判定とログインより前に置き、URL の鍵から会社を引く（Web のフォームと同じ。第54.5.5節）。
 * 枠のページは、登録したドメインのページの中でだけ開ける（`frame-ancestors`）。スクリプトは同じ場所のものだけを読み、外のものは読まない。
 * 鍵が違う・始めていない・会社を止めたものは、区別せずに同じ 404 にする。発信元の IP アドレスは、会社ごとの秘密で混ぜた印で回数を数えるだけで残さない。
 */

import { Hono, type Context } from 'hono';
import {
  SITE_CHAT_APP_SCRIPT, SITE_CHAT_BUSY, SiteChatRateLimiter, renderSiteChatMissing, renderSiteChatPage, siteChatFrameAncestors, siteChatWidgetScript,
} from '@m2office/core';
import { clientAddress } from '../client-address.js';
import type { AppDeps } from '../context.js';

/** 質問などの JSON の大きさの上限（400 字の質問に十分な大きさ）。 */
export const SITE_CHAT_BODY_MAX = 4096;
/** 発信元ごとに、1 時間に始められる会話の数。 */
const OPENS_PER_HOUR = 30;

/** 枠のページの見出し。スクリプトは同じ場所のものだけ、送り先も同じ場所だけ。 */
const pageCsp = (ancestors: string) =>
  `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors ${ancestors}`;

type Deps = Pick<AppDeps, 'siteChat' | 'log'>;

const common = (c: Context) => {
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
};

/** JSON の本文を読む（形と大きさを確かめる）。読めなければ応答。 */
async function body(c: Context): Promise<Record<string, unknown> | Response> {
  const type = (c.req.header('content-type') ?? '').toLowerCase();
  if (!type.startsWith('application/json')) return c.json({ kind: 'error' }, 415);
  if (Number(c.req.header('content-length') ?? '0') > SITE_CHAT_BODY_MAX) return c.json({ kind: 'error' }, 413);
  const raw = await c.req.text();
  if (Buffer.byteLength(raw) > SITE_CHAT_BODY_MAX) return c.json({ kind: 'error' }, 413);
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : c.json({ kind: 'error' }, 400);
  } catch {
    return c.json({ kind: 'error' }, 400);
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * 貼るスクリプト（`GET /v1/public/site-chat/:key/widget.js`）・枠のページ（`GET /:key/`）・動きのスクリプト（`GET /app.js`）・ボタンのロゴ（`GET /:key/icon`）と、
 * 会話を始める（`POST /:key/open`）・質問する（`POST /:key/ask`）・「解決した」を残す（`POST /:key/feedback`）口。
 *
 * @remarks 質問などは `application/json` だけを受ける（ほかのサイトのフォームから直接送らせない）。{@link SITE_CHAT_BODY_MAX} を超えるものは 413。
 * 発信元ごとの回数を超えたものは「混み合っています」の答えにする（第51.9節）
 */
export function siteChatPublicRoute(deps: Deps) {
  const app = new Hono();
  const asks = new SiteChatRateLimiter();
  const opens = new SiteChatRateLimiter(OPENS_PER_HOUR);

  app.get('/app.js', (c) => {
    common(c);
    c.header('Cache-Control', 'public, max-age=300');
    c.header('Content-Type', 'text/javascript; charset=utf-8');
    return c.body(SITE_CHAT_APP_SCRIPT);
  });

  app.get('/:key/widget.js', async (c) => {
    common(c);
    c.header('Content-Type', 'text/javascript; charset=utf-8');
    // 会社のサイトのページから読まれる（ほかの場所からの読み込みを断る見出しを付けない）
    c.header('Cross-Origin-Resource-Policy', 'cross-origin');
    try {
      const key = c.req.param('key');
      const view = await deps.siteChat.view(key);
      if (!view) {
        c.header('Cache-Control', 'no-store');
        return c.body('/* このチャットは、いまはご利用いただけません */\n', 404);
      }
      c.header('Cache-Control', 'public, max-age=300');
      return c.body(siteChatWidgetScript(key, view));
    } catch (err) {
      deps.log.warn('サイトのチャットのスクリプトを出せませんでした', { error: String(err) });
      c.header('Cache-Control', 'no-store');
      return c.body('/* */\n', 500);
    }
  });

  // ボタンのロゴ（第51.8.1節）。会社のサイトのページから読まれる。PNG・JPEG だけで、中のスクリプトは動かさない
  app.get('/:key/icon', async (c) => {
    common(c);
    c.header('Cross-Origin-Resource-Policy', 'cross-origin');
    c.header('Content-Security-Policy', "default-src 'none'; sandbox");
    try {
      const icon = await deps.siteChat.publicIcon(c.req.param('key'));
      if (!icon) {
        c.header('Cache-Control', 'no-store');
        return c.body(null, 404);
      }
      // ロゴを替えると URL の v= が変わる
      c.header('Cache-Control', 'public, max-age=86400');
      c.header('Content-Type', icon.type);
      return c.body(Buffer.from(icon.bytes));
    } catch (err) {
      deps.log.warn('サイトのチャットのロゴを出せませんでした', { error: String(err) });
      c.header('Cache-Control', 'no-store');
      return c.body(null, 500);
    }
  });

  app.get('/:key/', async (c) => {
    common(c);
    c.header('Cache-Control', 'no-store');
    try {
      const key = c.req.param('key');
      const view = await deps.siteChat.view(key);
      if (!view) {
        c.header('Content-Security-Policy', pageCsp("'none'"));
        return c.html(renderSiteChatMissing(), 404);
      }
      c.header('Content-Security-Policy', pageCsp(siteChatFrameAncestors(view.domains)));
      return c.html(renderSiteChatPage(key, view));
    } catch (err) {
      deps.log.warn('サイトのチャットのページを出せませんでした', { error: String(err) });
      c.header('Content-Security-Policy', pageCsp("'none'"));
      return c.html(renderSiteChatMissing(), 500);
    }
  });
  // 末尾の「/」が無い道は、ある道へ送る（枠のページの中の相対の道をそろえるため）
  app.get('/:key', (c) => c.redirect(`${c.req.path}/`, 301));

  app.post('/:key/open', async (c) => {
    common(c);
    c.header('Cache-Control', 'no-store');
    const b = await body(c);
    if (b instanceof Response) return b;
    try {
      const address = clientAddress(c);
      const r = await deps.siteChat.open(c.req.param('key'), {
        termsVersion: Number(b['termsVersion']), pagePath: str(b['pagePath']), allowed: (secret) => opens.allow(address, secret),
      });
      switch (r.kind) {
        case 'not_found': return c.json({ kind: 'not_found' }, 404);
        case 'ok': return c.json({ kind: 'ok', conversationId: r.conversationId });
        case 'terms': return c.json({ kind: 'terms', termsVersion: r.view.termsVersion });
        case 'closed': return c.json({ kind: 'closed', links: r.view.links });
        case 'busy': return c.json({ kind: 'busy', text: SITE_CHAT_BUSY, links: r.view.links });
      }
    } catch (err) {
      deps.log.warn('サイトのチャットの会話を始められませんでした', { error: String(err) });
      return c.json({ kind: 'error' }, 500);
    }
  });

  app.post('/:key/ask', async (c) => {
    common(c);
    c.header('Cache-Control', 'no-store');
    const b = await body(c);
    if (b instanceof Response) return b;
    try {
      const address = clientAddress(c);
      const r = await deps.siteChat.ask(c.req.param('key'), str(b['conversationId']), str(b['question']), (secret) => asks.allow(address, secret));
      return r.kind === 'not_found' ? c.json({ kind: 'not_found' }, 404) : c.json(r);
    } catch (err) {
      // 質問の文はログに書かない（伏せる前の文を残さない。第51.6節）
      deps.log.warn('サイトのチャットの質問に答えられませんでした', { error: String(err) });
      return c.json({ kind: 'error' }, 500);
    }
  });

  app.post('/:key/feedback', async (c) => {
    common(c);
    c.header('Cache-Control', 'no-store');
    const b = await body(c);
    if (b instanceof Response) return b;
    try {
      const ok = await deps.siteChat.feedback(c.req.param('key'), str(b['conversationId']), str(b['turnId']), b['resolved'] === true);
      return ok ? c.body(null, 204) : c.json({ kind: 'not_found' }, 404);
    } catch (err) {
      deps.log.warn('サイトのチャットの「解決した」を残せませんでした', { error: String(err) });
      return c.json({ kind: 'error' }, 500);
    }
  });

  return app;
}
