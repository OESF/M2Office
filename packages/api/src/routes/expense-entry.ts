/**
 * @file アカウントの無い人が、自分のスマホで経費を入れるページの API（仕様書 第57.3.1節）。
 *
 * **ログインを使わない。** 会社はアドレスで決まり、本人は社員が渡した登録の QR（1 回だけ・7 日）で名乗る。登録すると、スクリプトから読めない
 * クッキーに鍵を置き、次からはその鍵で本人と分かる。鍵でできるのは、登録してから自分の名前で入った経費を見ることと、入れる・直す・出すことだけ。
 * 人事・給与・ほかの人・社内の情報の口は、この鍵では開かない。
 *
 * 書き込みには決まった見出し（`x-m2o-expense`）を求め、ほかのサイトから送らせる攻撃（CSRF）を止める。
 * 鍵が違う・切れた・会社が使っていないの違いは返さず、どれも「開けません」とする。
 */

import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { FormRateLimiter, withAiUsage, type ExpensePhoneActor } from '@m2office/core';
import { EXPENSE_LIMITS } from '@m2office/shared';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';
import { clientAddress } from '../client-address.js';
import { EXPENSE_ID, receiptKind, receiptLimit, receiptResponse } from './expenses.js';

const COOKIE = 'm2o_expense';
const PATH = '/v1/expense-entry';
/** 登録を試せる回数（同じ接続元から 1 時間に）。 */
const REGISTER_PER_HOUR = 30;
const CLOSED = 'このページは開けません。会社の人に、もう一度 QR を出してもらってください';

type Env = AppEnv & { Variables: { actor: ExpensePhoneActor } };

/**
 * アカウントの無い人の経費の入力のページの API（`/v1/expense-entry`）。
 *
 * @remarks テナント境界: 会社はアドレスで決まり、鍵はその会社の中でだけ引く（不変則 I-2）
 */
export function expenseEntryRoute(deps: AppDeps) {
  const app = new Hono<Env>();
  const service = deps.expenses;
  const registering = new FormRateLimiter(REGISTER_PER_HOUR);
  const aiUse = new FormRateLimiter(EXPENSE_LIMITS.phoneAiPerHour);
  const body = (c: Context<Env>) => c.req.json<Record<string, unknown>>().then((b) => (b && typeof b === 'object' ? b : {})).catch(() => ({} as Record<string, unknown>));
  const send = (c: Context<Env>, r: object, ok: 200 | 201 = 200) => ('error' in r ? c.json(r, r.error === '経費が見つかりません' ? 404 : 400) : c.json(r, ok));
  const keep = (c: Context<Env>, key: string) => setCookie(c, COOKIE, key, {
    httpOnly: true, sameSite: 'Strict', secure: deps.auth.cookieSecure, path: PATH, maxAge: EXPENSE_LIMITS.phoneIdleDays * 86_400,
  });

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (c.req.method !== 'GET' && c.req.header('x-m2o-expense') !== '1') return c.json({ error: CLOSED }, 403);
    if (c.req.path === `${PATH}/register`) return next();
    const key = getCookie(c, COOKIE) ?? '';
    const actor = await service.phoneActor(c.get('tenant').id, key);
    if (!actor) return c.json({ error: CLOSED }, 401);
    c.set('actor', actor);
    // ページを開くたびに、使わないと切れるまでの日数を数え直す
    if (c.req.path === PATH || c.req.path === `${PATH}/`) keep(c, key);
    await next();
  });

  /** 登録の QR の印でスマホを登録する（本文 `{ token }`）。 */
  app.post('/register', async (c) => {
    if (!registering.allow(clientAddress(c), 'register')) return c.json({ error: '試した回数が多すぎます。しばらく待ってからお試しください' }, 429);
    const r = await service.registerPhone(c.get('tenant').id, String((await body(c))['token'] ?? ''));
    if (!r) return c.json({ error: CLOSED }, 401);
    keep(c, r.key);
    return c.json({ ok: true }, 201);
  });

  /** ページの初めに出すもの（名前・会社の名前・費目）と、自分の経費。 */
  app.get('/', async (c) => {
    const a = c.get('actor');
    const [home, mine] = [await service.phoneHome(a), await service.myItems(a, { limit: 200 })];
    return home && mine ? c.json({ ...home, ...mine }) : c.json({ error: CLOSED }, 401);
  });

  app.post('/items', async (c) => send(c, await service.add(c.get('actor'), await body(c)), 201));
  app.patch('/items/:id', async (c) => (EXPENSE_ID.test(c.req.param('id')) ? send(c, await service.update(c.get('actor'), c.req.param('id'), await body(c))) : c.json({ error: '経費が見つかりません' }, 404)));
  app.delete('/items/:id', async (c) => (EXPENSE_ID.test(c.req.param('id')) ? send(c, await service.remove(c.get('actor'), c.req.param('id'))) : c.json({ error: '経費が見つかりません' }, 404)));
  app.post('/submit', async (c) => {
    const b = await body(c);
    return send(c, await service.submit(c.get('actor'), Array.isArray(b['ids']) ? b['ids'].map(String) : [], { matched: b['matched'] === true }));
  });

  /** 領収書を保管して読み取る（本文は画像か PDF の中身）。 */
  app.post('/receipts', receiptLimit, async (c) => {
    const a = c.get('actor');
    if (!aiUse.allow(a.phoneId, 'ai')) return c.json({ error: '短い時間に送りすぎました。しばらく待ってからお試しください' }, 429);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const kind = receiptKind(bytes);
    if (!kind) return c.json({ error: '画像（JPEG・PNG・WebP）か PDF を選んでください' }, 415);
    const item = c.req.query('item');
    if (item && !EXPENSE_ID.test(item)) return c.json({ error: '経費が見つかりません' }, 404);
    return send(c, await withAiUsage({ userId: null, purpose: 'expense-entry' }, () => service.addReceipt(a, { bytes, kind }, item ? { itemId: item } : {})), 201);
  });

  app.get('/receipts/:id', async (c) => {
    const f = EXPENSE_ID.test(c.req.param('id')) ? await service.receiptFile(c.get('actor'), c.req.param('id')) : null;
    return f ? receiptResponse(f) : c.json({ error: '領収書が見つかりません' }, 404);
  });

  app.post('/fare', async (c) => {
    const a = c.get('actor');
    if (!aiUse.allow(a.phoneId, 'ai')) return c.json({ error: '短い時間に調べすぎました。しばらく待ってからお試しください' }, 429);
    const input = await body(c);
    return send(c, await withAiUsage({ userId: null, purpose: 'expense-entry' }, () => service.fare(a, input)));
  });

  /** 本人の定期の区間を入れ替える（本文 `{ passes }`）。間の駅を推論に並べてもらうので、回数を読み取りと合わせて数える。 */
  app.put('/passes', async (c) => {
    const a = c.get('actor');
    if (!aiUse.allow(a.phoneId, 'ai')) return c.json({ error: '短い時間に送りすぎました。しばらく待ってからお試しください' }, 429);
    const input = (await body(c))['passes'];
    return send(c, await withAiUsage({ userId: null, purpose: 'expense-entry' }, () => service.savePasses(a, input)));
  });

  /** このスマホでの入力をやめる（クッキーを消す）。 */
  app.post('/leave', (c) => { deleteCookie(c, COOKIE, { path: PATH }); return c.json({ ok: true }); });

  return app;
}
