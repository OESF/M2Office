/**
 * @file 問い合わせの記録（内蔵の拡張）の API。一覧・残す（1 行の欄）・1 件・続きを足す・別の問い合わせに分ける・直す・次にやること・削除・
 * 窓口のアカウントのメール（問い合わせでないもの・戻す・メールを開く）・返事（下書き・直す・承認へ進む）・月の振り返り・サイトのチャットの履歴と、会話を問い合わせとして残す口（第51.7.2節・第51.13.1節）。
 *
 * 会社が問い合わせの記録を切っているときと、利用範囲の外の人には、どの口も使わせない。問い合わせは会社で共有する。
 *
 * @see 仕様書 第33.17節 段 1 の実装の決まり
 */

import { Hono, type Context } from 'hono';
import { AI_NOT_CONFIGURED_MESSAGE, INQUIRY_REPLY_SEND, aiAvailable, enqueueJob, monthStats, previousMonth, reviewText, type InquiryViewer, type RecordResult } from '@m2office/core';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';
import { PAGE, offsetOf } from '../paging.js';
import { INQUIRY_CHANNEL_LABELS, type InquiryChannel } from '@m2office/shared';

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

/** 窓口のメールを今すぐ確かめる間隔の下限（会社ごと。押し続けても Gmail を叩きすぎない）。 */
const MAIL_CHECK_MIN_MS = 30_000;
const lastMailCheck = new Map<string, number>();

/**
 * 問い合わせの記録の API（仕様書 第33章）。
 *
 * @remarks 監査ログは処理（InquiryService）が残す（残す・続き・直す・次にやること・削除）
 */
export function inquiriesRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const { service } = deps.inquiries;
  const who = (c: Context<AppEnv>): InquiryViewer => {
    const { tenant, user } = c.get('ctx');
    return { tenantId: tenant.id, userId: user.id };
  };

  // 問い合わせの記録を使えない会社・人には、どの口も使わせない（第12.13節・第16.7.3節）
  app.use('*', async (c, next) => {
    const { tenant, user } = c.get('ctx');
    if (!(await deps.inquiries.access(tenant.id, user.id))) {
      return c.json({ error: '問い合わせの記録は使えません（会社で切っているか、利用範囲の外です）' }, 403);
    }
    await next();
  });

  /**
   * サイトのチャットの履歴（第51.7.2節）。`filter`: all・unanswered（答えられなかった）・unresolved（「解決しない」）。`before`: 続きを読むとき。
   * `started` は、チャットを一度でも始めたか（画面のタブを出すかに使う）。
   */
  app.get('/chat', async (c) => {
    const { tenant } = c.get('ctx');
    const filter = c.req.query('filter');
    const [state, page] = await Promise.all([
      deps.siteChat.state(tenant.id),
      deps.siteChat.history(tenant.id, {
        filter: filter === 'unanswered' || filter === 'unresolved' ? filter : 'all', before: c.req.query('before') ?? null,
      }),
    ]);
    return c.json({ started: state.startedAt !== null, status: state.status, ...page });
  });

  /** サイトのチャットの会話 1 つ（伏せた形）。 */
  app.get('/chat/:id', async (c) => {
    const d = await deps.siteChat.conversationDetail(c.get('ctx').tenant.id, c.req.param('id'));
    return d ? c.json(d) : c.json({ error: '会話が見つかりません' }, 404);
  });

  /**
   * サイトのチャットの会話を、経路「チャット」の問い合わせとして残す（第51.13.1節。Q-501・Q-502）。押せるのは問い合わせの記録を使える人。
   * 同じ会話は 1 件の問い合わせにしかしない（2 度目は前に作った問い合わせを返す。`created` が偽）。
   */
  app.post('/chat/:id/inquiry', async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await deps.siteChat.saveAsInquiry(tenant.id, user.id, c.req.param('id'));
    return r.ok ? c.json({ inquiryId: r.inquiryId, created: r.created }, r.created ? 201 : 200) : c.json({ error: r.reason }, 400);
  });

  /** 残した結果を画面に返す形。 */
  const recorded = (c: Context<AppEnv>, res: RecordResult) => {
    if (res.kind === 'error') return c.json({ error: res.error }, 400);
    if (res.kind === 'ambiguous') return c.json({ ambiguous: true, candidates: res.candidates }, 200);
    return c.json({
      kind: res.kind, inquiry: res.inquiry, task: res.task, closedTask: res.closedTask, sensitive: res.sensitive, contactCreated: res.contactCreated,
    }, res.kind === 'created' ? 201 : 200);
  };

  /**
   * 一覧（`status`: open・done・dropped・all。`q`: 検索の言葉。`contactId`: 名刺管理の連絡先の問い合わせ。
   * `channel`: 経路。`category`: 分類。`assignee`: 担当（`me` か利用者の ID。第33.21節）。答えに絞り込みの選択肢を添える）。
   */
  app.get('/', async (c) => {
    const status = c.req.query('status');
    const channel = c.req.query('channel');
    const assignee = c.req.query('assignee');
    const w = who(c);
    const filter = {
      status: (status === 'open' || status === 'done' || status === 'dropped' ? status : 'all') as 'open' | 'done' | 'dropped' | 'all',
      ...(c.req.query('q') ? { search: c.req.query('q')! } : {}),
      ...(c.req.query('contactId') ? { contactId: c.req.query('contactId')! } : {}),
      ...(channel && channel in INQUIRY_CHANNEL_LABELS ? { channel: channel as InquiryChannel } : {}),
      ...(c.req.query('category') ? { category: c.req.query('category')!.slice(0, 60) } : {}),
      ...(assignee ? { assignee: assignee === 'me' ? w.userId : assignee.slice(0, 100) } : {}),
    };
    // 50 件ずつのページで送る。`total` は同じ絞り込みでのすべての数（仕様書 第6.8節 原則 u14）
    const [items, total, facets] = await Promise.all([
      service.list(w, { ...filter, limit: PAGE, offset: offsetOf(c.req.query('offset')) }),
      service.count(w, filter),
      service.facets(w),
    ]);
    return c.json({ items, total, facets });
  });

  /**
   * 1 行の欄に書いた文から残す。前の問い合わせの続きなら、同じ問い合わせに足す。
   *
   * @returns 新しく残したら 201、続きに足したら 200。どの続きか決まらなければ候補
   */
  app.post('/', async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    return recorded(c, await service.record(who(c), str(body['text']) ?? ''));
  });

  /** 月の振り返り（`month`: YYYY-MM。無ければ先月）。数はプログラムが数える。 */
  app.get('/review', async (c) => {
    const { tenant } = c.get('ctx');
    const q = c.req.query('month') ?? '';
    const month = /^\d{4}-\d{2}$/.test(q) ? q : previousMonth(new Date());
    const stats = await monthStats(service.store, tenant.id, month);
    return c.json({ stats, text: reviewText(stats) });
  });

  /**
   * 窓口のアカウントの新しいメールを今すぐ読む（画面の「更新」。ふだんはワーカーが 5 分ごとに読む）。30 秒に 1 回まで。
   *
   * @returns 新しい問い合わせ・続き・問い合わせでないもの・送ったメールの数。つないでいなければ 0
   */
  app.post('/mail/check', async (c) => {
    const { tenant } = c.get('ctx');
    const last = lastMailCheck.get(tenant.id) ?? 0;
    if (Date.now() - last < MAIL_CHECK_MIN_MS) return c.json({ created: 0, appended: 0, skipped: 0, sent: 0, throttled: true });
    lastMailCheck.set(tenant.id, Date.now());
    try {
      return c.json(await service.ingest(tenant.id, new Date(), { asked: true }));
    } catch (err) {
      deps.log.warn('問い合わせの窓口のメールを読めませんでした', { tenantId: tenant.id, err: err instanceof Error ? err.message : String(err) });
      return c.json({ error: err instanceof Error ? err.message : '窓口のメールを読めませんでした' }, 502);
    }
  });

  /** よくある質問の話題（`days`。既定 90 日。誰が聞いたかは返さない）。コラムのテーマ案にする。 */
  app.get('/faq', async (c) => {
    const days = Number(c.req.query('days') ?? '90');
    return c.json({ topics: await service.faq(who(c), Number.isFinite(days) && days > 0 ? Math.min(days, 366) : 90) });
  });

  /** 窓口のアカウントのメールのうち、問い合わせでないと見分けたもの（新しい順）。 */
  app.get('/mail/skipped', async (c) => c.json(await service.skippedMails(who(c), offsetOf(c.req.query('offset')))));

  /** 問い合わせでないと見分けたメールを、問い合わせにする。 */
  app.post('/mail/:messageId/promote', async (c) => {
    const res = await service.promoteMail(who(c), c.req.param('messageId'));
    return 'error' in res ? c.json({ error: res.error }, 400) : c.json(res, 201);
  });

  /** 会話の履歴のメールの中身（窓口のアカウントから読む。本文は M2Office に写していない）。 */
  app.get('/events/:eventId/mail', async (c) => {
    const res = await service.mailOf(who(c), c.req.param('eventId'));
    return 'error' in res ? c.json({ error: res.error }, 404) : c.json(res);
  });

  /** 返事の下書きを直す（宛先・件名・本文。下書きのときだけ）。 */
  app.put('/replies/:replyId', async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const err = await service.updateReply(who(c), c.req.param('replyId'), {
      ...(str(body['to']) !== undefined ? { to: str(body['to'])! } : {}),
      ...(str(body['subject']) !== undefined ? { subject: str(body['subject'])! } : {}),
      ...(str(body['body']) !== undefined ? { body: str(body['body'])! } : {}),
    });
    return err ? c.json({ error: err }, err.includes('見つかりません') ? 404 : 409) : c.json({ ok: true });
  });

  /** 返事の下書きを削除する。 */
  app.delete('/replies/:replyId', async (c) => {
    const err = await service.deleteReply(who(c), c.req.param('replyId'));
    return err ? c.json({ error: err }, err.includes('見つかりません') ? 404 : 409) : c.json({ ok: true });
  });

  /**
   * 返事を承認へ進める（業務「問い合わせの返事を送る」を始め、管理者か承認者の承認を待つ。承認の後に窓口のアカウントから送る）。
   *
   * @returns 実行の ID。送れない理由があれば 400
   */
  app.post('/replies/:replyId/submit', async (c) => {
    const { tenant, user } = c.get('ctx');
    const v = who(c);
    const id = c.req.param('replyId');
    await service.syncReply(v, id);
    const p = await service.previewReply(v, id);
    if (!p) return c.json({ error: '返事が見つかりません' }, 404);
    if (p.reply.status === 'awaiting') return c.json({ error: 'すでに承認へ進めています' }, 409);
    if (p.problems.length > 0) return c.json({ error: p.problems.join('／') }, 400);
    const def = (await deps.tenantView(tenant.id)).resolve(INQUIRY_REPLY_SEND.id, INQUIRY_REPLY_SEND.version);
    if (!def) return c.json({ error: '問い合わせの返事を送る業務が見つかりません' }, 404);
    if (!aiAvailable(await deps.ai.llmFor(tenant.id))) return c.json({ error: AI_NOT_CONFIGURED_MESSAGE }, 409);
    const { runId } = await enqueueJob(deps.repo, {
      tenantId: tenant.id, requestedBy: user.id, def, input: { replyId: id }, origin: 'menu', actor: { type: 'user', id: user.id },
    });
    await service.markReplyAwaiting(v, id, runId);
    return c.json({ runId }, 201);
  });

  /** 1 件と、会話の履歴と、次にやること。 */
  app.get('/:id', async (c) => {
    const w = who(c);
    const detail = await service.detail(w, c.req.param('id'));
    if (!detail) return c.json({ error: '問い合わせが見つかりません' }, 404);
    // 開いた数を数える（不正の兆しの見張りの段 2。人と 1 時間ごとの件数だけ。第16.8.4節）
    void deps.security.recordView(w.tenantId, w.userId, 'inquiry');
    return c.json(detail);
  });

  /** 1 件の画面から続きを足す（その問い合わせに足す）。 */
  app.post('/:id/events', async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    return recorded(c, await service.record(who(c), str(body['text']) ?? '', { inquiryId: c.req.param('id') }));
  });

  /** 項目を直す（誰から・経路・分類・用件・どこで知ったか・温度感・状態）。 */
  app.patch('/:id', async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const from = body['from'] && typeof body['from'] === 'object' ? body['from'] as Record<string, unknown> : null;
    const err = await service.update(who(c), c.req.param('id'), {
      ...(from ? { from: { name: str(from['name']), company: str(from['company']), phone: str(from['phone']), email: str(from['email']) } as Record<string, string> } : {}),
      ...(str(body['channel']) !== undefined ? { channel: str(body['channel'])! } : {}),
      ...(str(body['category']) !== undefined ? { category: str(body['category'])! } : {}),
      ...(str(body['summary']) !== undefined ? { summary: str(body['summary'])! } : {}),
      ...(str(body['source']) !== undefined ? { source: str(body['source'])! } : {}),
      ...(str(body['temperature']) !== undefined ? { temperature: str(body['temperature'])! } : {}),
      ...(str(body['status']) !== undefined ? { status: str(body['status'])! } : {}),
    });
    if (err) return c.json({ error: err }, err.includes('見つかりません') ? 404 : 400);
    return c.json({ ok: true });
  });

  /** 返事の下書きを書く（AI が書く。下書きがあれば書き直す。`instruction` は書き方の頼み）。 */
  app.post('/:id/replies', async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const res = await service.draftReply(who(c), c.req.param('id'), str(body['instruction']) ?? '');
    return 'error' in res ? c.json({ error: res.error }, 400) : c.json(res, 201);
  });

  /** 次にやることを足す。 */
  app.post('/:id/tasks', async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const err = await service.addTask(who(c), c.req.param('id'), {
      what: str(body['what']) ?? '', due: str(body['due']) ?? null, ...(str(body['assignee']) ? { assignee: str(body['assignee'])! } : {}),
    });
    if (err) return c.json({ error: err }, err.includes('見つかりません') ? 404 : 400);
    return c.json({ ok: true }, 201);
  });

  /** 次にやることを直す・済みにする。 */
  app.patch('/tasks/:taskId', async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const err = await service.updateTask(who(c), c.req.param('taskId'), {
      ...(str(body['what']) !== undefined ? { what: str(body['what'])! } : {}),
      ...('due' in body ? { due: str(body['due']) || null } : {}),
      ...(str(body['assignee']) !== undefined ? { assignee: str(body['assignee'])! } : {}),
      ...(typeof body['done'] === 'boolean' ? { done: body['done'] } : {}),
    });
    if (err) return c.json({ error: err }, err.includes('見つかりません') ? 404 : 400);
    return c.json({ ok: true });
  });

  /** 会話の履歴 1 つを、別の問い合わせに分ける（続きとして入ったのが別の用件だったとき）。 */
  app.post('/events/:eventId/split', async (c) => {
    const res = await service.split(who(c), c.req.param('eventId'));
    if ('error' in res) return c.json({ error: res.error }, res.error.includes('見つかりません') ? 404 : 400);
    return c.json(res, 201);
  });

  /** 削除する（残した本人と管理者だけ）。 */
  /** 本人から求められたときにまとめて削除する、同じ人の問い合わせと連絡先の数（管理者だけ。第33.21節）。 */
  app.get('/:id/person', async (c) => {
    const r = await service.personToErase(who(c), c.req.param('id'));
    if ('error' in r) return c.json({ error: r.error }, r.error.includes('見つかりません') ? 404 : 403);
    return c.json(r);
  });

  /** 同じ人の問い合わせと、問い合わせから作った連絡先をまとめて削除する（管理者だけ。第33.21節）。 */
  app.delete('/:id/person', async (c) => {
    const r = await service.erasePerson(who(c), c.req.param('id'));
    if ('error' in r) return c.json({ error: r.error }, r.error.includes('見つかりません') ? 404 : 403);
    return c.json(r);
  });

  app.delete('/:id', async (c) => {
    const err = await service.remove(who(c), c.req.param('id'));
    if (err) return c.json({ error: err }, err.includes('見つかりません') ? 404 : 403);
    return c.json({ ok: true });
  });

  return app;
}
