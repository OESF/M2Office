/**
 * @file 経費の精算（内蔵の拡張）の API（仕様書 第57章）。自分の経費・領収書・運賃の調べ・代わりに入れる・アカウントの無い人の登録・
 * 経費の担当の確かめと確定・会計への書き出し・設定。
 *
 * - 自分の経費は本人と代わりに入れた人だけ、会社の経費は経費の担当だけ（どちらも処理が絞る）
 * - 確定・差し戻し・精算済みは、この画面の口からだけ行える。秘書と業務のツールは持たない（第57.7節）
 *
 * アカウントの無い人のスマホの口は `expense-entry.ts`。
 */

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import QRCode from 'qrcode';
import { EXPENSE_LIMITS, EXPENSE_STATUS_LABELS, type ExpenseReceipt, type ExpenseStatus } from '@m2office/shared';
import { scanRuleDocx } from '@m2office/core';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';
import { tenantOrigin } from '../tenant-origin.js';

/** 経費の ID・領収書の ID の形。 */
export const EXPENSE_ID = /^[A-Za-z0-9-]{1,80}$/;
const UNAVAILABLE = '経費の精算は使えません（会社で切っているか、利用範囲の外です）';
const PAGE = 100;
const MIME: Record<ExpenseReceipt['kind'], string> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', pdf: 'application/pdf' };

/** 中身の初めのバイトから、領収書にできる種類を見分ける（名前や申告の種類は信じない）。 */
export function receiptKind(b: Uint8Array): ExpenseReceipt['kind'] | null {
  const ascii = (at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b[0] === 0x89 && ascii(1, 3) === 'PNG') return 'png';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'webp';
  return ascii(0, 5) === '%PDF-' ? 'pdf' : null;
}

/** 領収書の送信の大きさを止める（本文は画像か PDF の中身そのまま）。 */
export const receiptLimit = bodyLimit({ maxSize: EXPENSE_LIMITS.receiptBytes, onError: (c) => c.json({ error: 'ファイルが大きすぎます（10 MB まで）' }, 413) });

/** 領収書の中身を返す。画像と PDF のほかとして開かれないようにする。 */
export function receiptResponse(f: { bytes: Uint8Array; kind: ExpenseReceipt['kind'] }): Response {
  return new Response(Buffer.from(f.bytes), {
    headers: {
      'content-type': MIME[f.kind], 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
      'content-disposition': `inline; filename="receipt.${f.kind === 'jpeg' ? 'jpg' : f.kind}"`, 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}

const statusesOf = (v: string | undefined): ExpenseStatus[] | undefined => {
  const list = (v ?? '').split(',').filter((s): s is ExpenseStatus => Object.hasOwn(EXPENSE_STATUS_LABELS, s));
  return list.length > 0 ? list : undefined;
};
const dayOf = (v: string | undefined) => (/^\d{4}-\d{2}-\d{2}$/.test(v ?? '') && !Number.isNaN(Date.parse(v!)) ? v : undefined);
const numberOf = (v: string | undefined) => (v && Number.isFinite(Number(v)) ? Math.round(Number(v)) : undefined);
const idsOf = (v: unknown) => (Array.isArray(v) ? v.map(String).filter((x) => EXPENSE_ID.test(x)).slice(0, 1000) : []);

/**
 * 経費の精算の API（ログインの後）。
 *
 * @remarks 確定・差し戻し・精算済み・書き出し・設定・スマホの許可と取り消しは、処理（ExpenseService）が監査ログに残す
 */
export function expensesRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const service = deps.expenses;
  const who = (c: Context<AppEnv>) => {
    const { tenant, user } = c.get('ctx');
    return { tenantId: tenant.id, userId: user.id };
  };
  const body = (c: Context<AppEnv>) => c.req.json<Record<string, unknown>>().then((b) => (b && typeof b === 'object' ? b : {})).catch(() => ({} as Record<string, unknown>));
  const send = (c: Context<AppEnv>, r: object, ok: 200 | 201 = 200) => ('error' in r ? c.json(r, r.error === '経費が見つかりません' ? 404 : 400) : c.json(r, ok));

  app.use('*', async (c, next) => {
    const w = who(c);
    if (!(await service.access(w.tenantId, w.userId))) return c.json({ error: UNAVAILABLE }, 403);
    await next();
  });

  /** 画面の初めに読むもの（費目・経費の担当か・代わりに入れられる人）。 */
  app.get('/', async (c) => {
    const w = who(c);
    const settings = (await service.access(w.tenantId, w.userId))!;
    const [officer, admin, people] = [await service.isOfficer(w), await service.isAdmin(w), await service.people(w)];
    return c.json({
      officer, admin, people, me: w.userId, categories: settings.categories, carRate: settings.carRate,
      scan: service.scanning(settings), closing: await service.closing(w.tenantId), passes: (await service.passes(w)) ?? [],
      ...(officer || admin ? {
        settings, scanAvailable: service.scanAvailable, rules: await service.rules(w), payroll: (await service.payoutOf(w.tenantId, []))?.label ?? null, officers: (await service.officers(w.tenantId)).map((u) => ({ id: u.id, name: u.displayName })),
        users: (await deps.repo.listUsers(w.tenantId)).filter((u) => u.status === 'active').map((u) => ({ id: u.id, name: u.displayName })),
      } : {}),
    });
  });

  /** 自分の経費（代わりに入れたものを含む）。 */
  app.get('/items', async (c) => {
    const statuses = statusesOf(c.req.query('status'));
    const r = await service.myItems(who(c), { ...(statuses ? { statuses } : {}), limit: PAGE, offset: Math.max(0, numberOf(c.req.query('offset')) ?? 0) });
    return r ? c.json(r) : c.json({ error: UNAVAILABLE }, 403);
  });

  /** 経費を 1 件、下書きで入れる。 */
  app.post('/items', async (c) => send(c, await service.add(who(c), await body(c)), 201));

  /** 下書きか差し戻しの経費を直す。 */
  app.patch('/items/:id', async (c) => {
    if (!EXPENSE_ID.test(c.req.param('id'))) return c.json({ error: '経費が見つかりません' }, 404);
    return send(c, await service.update(who(c), c.req.param('id'), await body(c)));
  });

  /** 下書きを削除する。一度出したものは取り下げる。 */
  app.delete('/items/:id', async (c) => {
    if (!EXPENSE_ID.test(c.req.param('id'))) return c.json({ error: '経費が見つかりません' }, 404);
    return send(c, await service.remove(who(c), c.req.param('id')));
  });

  /** 操作の記録（本人・代わりに入れた人・経費の担当）。 */
  app.get('/items/:id/history', async (c) => {
    const events = EXPENSE_ID.test(c.req.param('id')) ? await service.history(who(c), c.req.param('id')) : null;
    return events ? c.json({ events }) : c.json({ error: '経費が見つかりません' }, 404);
  });

  /** 経費を出す（本文 `{ ids, matched }`。`matched` は「紙と同じに写っています」と確かめたか）。 */
  app.post('/submit', async (c) => {
    const b = await body(c);
    return send(c, await service.submit(who(c), idsOf(b['ids']), { matched: b['matched'] === true }));
  });

  /** 領収書を保管して読み取る（本文は画像か PDF の中身。`item` に付ける経費、`personKind`・`personId` に立て替えた人）。 */
  app.post('/receipts', receiptLimit, async (c) => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const kind = receiptKind(bytes);
    if (!kind) return c.json({ error: '画像（JPEG・PNG・WebP）か PDF を選んでください' }, 415);
    const item = c.req.query('item');
    if (item && !EXPENSE_ID.test(item)) return c.json({ error: '経費が見つかりません' }, 404);
    const personId = c.req.query('personId');
    return send(c, await service.addReceipt(who(c), { bytes, kind }, { ...(item ? { itemId: item } : {}), ...(personId ? { person: { kind: c.req.query('personKind'), id: personId } } : {}) }), 201);
  });

  /** 領収書の画像・PDF。 */
  app.get('/receipts/:id', async (c) => {
    const f = EXPENSE_ID.test(c.req.param('id')) ? await service.receiptFile(who(c), c.req.param('id')) : null;
    return f ? receiptResponse(f) : c.json({ error: '領収書が見つかりません' }, 404);
  });

  /** 区間の運賃を調べる（本文 `{ mode, from, to, via, date, fresh }`。`mode` が `car` なら、前と同じ区間の距離）。 */
  app.post('/fare', async (c) => send(c, await service.fare(who(c), await body(c))));

  /** 本人の定期の区間を入れ替える（本文 `{ passes }`。第57.6.4節）。 */
  app.put('/passes', async (c) => send(c, await service.savePasses(who(c), (await body(c))['passes'])));

  // ---- アカウントの無い人（第57.3.1節） ---------------------------------------------------------------

  app.get('/outside', async (c) => c.json({ people: (await service.outsidePeople(who(c))) ?? [] }));

  /** 本人の入力を許し、登録の QR（1 回だけ・7 日）を返す。印はアドレスの `#` の後ろに置き、サーバーの記録に残さない。 */
  app.post('/outside/:id/allow', async (c) => {
    if (!EXPENSE_ID.test(c.req.param('id'))) return c.json({ error: '人が見つかりません' }, 404);
    const r = await service.allowPhone(who(c), c.req.param('id'));
    if ('error' in r) return c.json(r, 400);
    const url = `${tenantOrigin(c.req.header('origin'), c.req.header('host'))}/expense-entry#${r.token}`;
    c.header('Cache-Control', 'no-store');
    return c.json({ name: r.name, qr: await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 }) }, 201);
  });

  app.delete('/outside/:id', async (c) => {
    if (!EXPENSE_ID.test(c.req.param('id'))) return c.json({ error: '人が見つかりません' }, 404);
    return send(c, await service.revokePhone(who(c), c.req.param('id')));
  });

  // ---- 経費の担当（第57.7節・第57.8.1節） ---------------------------------------------------------------

  /** 会社の経費を探す（日付と額の範囲・言葉・人・状態）。 */
  app.get('/review', async (c) => {
    const q = (k: string) => c.req.query(k);
    const statuses = statusesOf(q('status'));
    const [from, to, min, max] = [dayOf(q('from')), dayOf(q('to')), numberOf(q('min')), numberOf(q('max'))];
    const kind = q('personKind');
    const personId = q('personId');
    const r = await service.search(who(c), {
      ...(statuses ? { statuses } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}),
      ...(q('q')?.trim() ? { q: q('q')!.trim().slice(0, 80) } : {}), ...(personId && (kind === 'user' || kind === 'employee') ? { person: { kind, id: personId } } : {}),
      limit: 500, offset: Math.max(0, numberOf(q('offset')) ?? 0),
    });
    return r ? c.json({ ...r, payroll: await service.payoutOf(who(c).tenantId, r.items) }) : c.json({ error: '経費の担当だけが開けます' }, 403);
  });

  app.post('/review/confirm', async (c) => send(c, await service.confirm(who(c), idsOf((await body(c))['ids']))));
  app.post('/review/unconfirm', async (c) => send(c, await service.unconfirm(who(c), idsOf((await body(c))['ids']))));
  app.post('/review/paid', async (c) => send(c, await service.markPaid(who(c), idsOf((await body(c))['ids']))));
  app.post('/review/return', async (c) => {
    const b = await body(c);
    return send(c, await service.giveBack(who(c), idsOf(b['ids']), b['reason']));
  });

  /** 会計への書き出し（本文 `{ format, from, to, again }`）。会計の形では渡した印を付けるので POST にする。 */
  app.post('/export', async (c) => {
    const r = await service.exportFile(who(c), await body(c));
    if ('error' in r) return c.json(r, 400);
    return new Response(Buffer.from(r.bytes), {
      headers: { 'content-type': r.mime, 'cache-control': 'no-store', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}`,
        // 渡す前に確かめてほしいこと（画面が書き出しの結果に並べる）
        ...(r.notes?.length ? { 'x-export-notes': encodeURIComponent(r.notes.join('\n')) } : {}) },
    });
  });

  /** 規程から決まりを読み直す（経費の担当と管理者。第57.5.1節）。 */
  app.post('/rules/refresh', async (c) => {
    const w = who(c);
    if (!(await service.rules(w))) return c.json({ error: '経費の担当だけが読み直せます' }, 403);
    await service.refreshRules(w.tenantId, true);
    return c.json(await service.rules(w));
  });

  /** スキャナ保存の社内の規程のひな形（Word。経費の担当と管理者。第57.9.1節）。 */
  app.get('/scan/rules.docx', async (c) => {
    const w = who(c);
    if (!(await service.isOfficer(w)) && !(await service.isAdmin(w))) return c.json({ error: '経費の担当だけが開けます' }, 403);
    const { company } = await deps.repo.getTenantSettings(w.tenantId);
    return new Response(Buffer.from(await scanRuleDocx(company.legalName || company.shortName || '')), {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'cache-control': 'no-store',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent('紙の領収書のスキャナ保存に関する規程（ひな形）.docx')}`,
      },
    });
  });

  app.put('/settings', async (c) => send(c, await service.updateSettings(who(c), await body(c))));

  return app;
}
