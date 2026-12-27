/**
 * @file 会社の解約・解約の取りやめ・データの書き出しの口。
 *
 * 解約済みの会社で受け付けるのは、ログインとこの口だけである（{@link allowedWhileCancelled}）。
 *
 * @see 仕様書 第23.3.3節
 */

import { Readable } from 'node:stream';
import { Hono } from 'hono';
import { ClosingError, CLOSING_DAYS, isDemoTenantId } from '@m2office/core';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';

/** 同時に流す書き出しの数（全体）。数 GB を読み続けるため、サーバーの余力を残す。 */
const MAX_EXPORTS = 3;

/** 解約と書き出しの口。体験用の会社には出さない（期限で消えるため）。 */
export function closingRoute(deps: AppDeps): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  /** 書き出している最中の人（`会社:人`）。 */
  const running = new Set<string>();
  /** いま書き出しを始められないわけ。始められるなら `null`。 */
  const refusal = (key: string) => running.has(key) ? 'いま書き出しています。終わってから、もう一度お試しください'
    : running.size >= MAX_EXPORTS ? 'ほかの書き出しが続いています。しばらくしてから、もう一度お試しください' : null;
  /** この配備で、管理者が解約できるか。ローカルの形は自分のサーバーなので、解約が無い。 */
  const offered = () => deps.ai.deployment() !== 'onsite';

  app.use('*', async (c, next) => (isDemoTenantId(c.get('ctx').tenant.id) ? c.json({ error: '体験版では使えません' }, 404) : next()));

  /** いまの様子（解約したか・いつ消すか・だれが何を書き出せるか）。 */
  app.get('/', async (c) => {
    const { tenant, user } = c.get('ctx');
    const auth = c.get('auth');
    const admin = user.roles.includes('admin');
    const closing = tenant.status === 'cancelled' ? await deps.closing.store.get(tenant.id) : null;
    return c.json({
      tenantName: tenant.name, userName: user.displayName, admin, days: CLOSING_DAYS,
      canCancel: admin && offered() && tenant.status !== 'cancelled', canUncancel: admin && tenant.status === 'cancelled',
      closing: closing && {
        cancelledAt: closing.cancelledAt, purgeAt: closing.purgeAt,
        by: closing.cancelledBy ? (await deps.repo.findUserById(tenant.id, closing.cancelledBy))?.displayName ?? '管理者' : null,
        ...(admin ? { reason: closing.reason } : {}),
      },
      parts: await deps.closing.parts(tenant.id, user),
      busy: refusal(`${tenant.id}:${user.id}`),
      csrfToken: auth.method === 'session' ? auth.csrfToken : null,
    });
  });

  /**
   * 本人が見られる範囲のデータを、1 つの ZIP で受け取る。
   *
   * @remarks 数 GB になりうるので、作りながら流す。ブラウザがそのまま保存できるよう `GET` にしている（会社のデータは変えない。監査ログに残す）
   */
  app.get('/export', async (c) => {
    const { tenant, user } = c.get('ctx');
    const key = `${tenant.id}:${user.id}`;
    const busy = refusal(key);
    if (busy) return c.json({ error: busy }, 429);
    running.add(key);
    try {
      const { name, body } = await deps.closing.export(tenant, user);
      const source = Readable.from(body, { objectMode: false });
      // 読み終わり・途中の取りやめ・読み始める前の取りやめの、どれでも 1 度だけ来る
      source.once('close', () => running.delete(key));
      source.on('error', (err) => deps.log.error('データの書き出しが途中で止まりました', { tenantId: tenant.id, err }));
      const stream = Readable.toWeb(source);
      return new Response(stream as unknown as ReadableStream, {
        headers: { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
      });
    } catch (err) {
      running.delete(key);
      throw err;
    }
  });

  /** 解約する（管理者だけ）。取り違えを防ぐため、会社の名前を打ってもらう。 */
  app.post('/cancel', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!offered()) return c.json({ error: 'この会社には解約がありません' }, 404);
    if (!user.roles.includes('admin')) return c.json({ error: '解約できるのは会社の管理者だけです' }, 403);
    const body = await c.req.json<{ name?: unknown; reason?: unknown }>().catch(() => ({} as { name?: unknown; reason?: unknown }));
    if (typeof body.name !== 'string' || body.name.normalize('NFKC').trim() !== tenant.name.normalize('NFKC').trim()) return c.json({ error: '会社の名前が違います' }, 400);
    try {
      const purgeAt = await deps.closing.store.cancel(tenant.id, user.id, typeof body.reason === 'string' ? body.reason.trim().slice(0, 1000) : '');
      return c.json({ purgeAt });
    } catch (err) {
      if (err instanceof ClosingError) return c.json({ error: err.message }, 409);
      throw err;
    }
  });

  /** 解約を取りやめる（管理者だけ。消すまでの間）。 */
  app.post('/uncancel', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!user.roles.includes('admin')) return c.json({ error: '解約を取りやめられるのは会社の管理者だけです' }, 403);
    try {
      return c.json({ status: await deps.closing.store.uncancel(tenant.id, user.id) });
    } catch (err) {
      if (err instanceof ClosingError) return c.json({ error: err.message }, 409);
      throw err;
    }
  });

  return app;
}
