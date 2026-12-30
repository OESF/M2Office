/**
 * @file 顧客管理（内蔵の拡張）の API（仕様書 第60.10節）。お客様の一覧と詳しい中身・商談・フォロー・メールと予定を使うかの答えと、手で入れる口。
 *
 * - 記録はプログラムと AI が付ける。人は、お客様・出来事・商談を足すことと、名前・状態・担当・商談の値・同じ会社か別の会社かを直すことができる。
 *   「書く」欄に打った一言は AI が振り分ける（第60.10節）
 * - 見せる人を決めたお客様は、見られる人にだけ返す（確かめは処理 CrmService の側。第60.18.2節）
 * - フォローのメールは、業務「フォローのメール」を始めるだけ。送るのは承認の後（第9.4.0節）
 * - 本人の求めでまとめる・削除する口と、5 年たったお客様を削除する口は、会社の管理者だけ（確かめは処理の側。第60.18.10節）。秘書からは呼ばせない
 * - ほかの CRM からの取り込み・取り消しと書き出しも、会社の管理者だけ（第60.19.2節・第60.19.3節）。取り込みは受け付けるだけで、ワーカーが進める
 * - 担当ごとの数は、商談の数・見込み・まとまった数だけ。活動の量は返さない（第60.12節）
 */

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { AI_NOT_CONFIGURED_MESSAGE, CRM_FOLLOWUP_MAIL, CRM_HIDDEN_MESSAGE, aiAvailable, enqueueJob, importLines, reviewMarkdown, reviewTitle, withAiUsage } from '@m2office/core';
import { CRM_ACCOUNT_STATUS_LABELS, CRM_IMPORT_LIMITS, CRM_LOST_REASON_LABELS, CRM_MANUAL_EVENT_KINDS, type CrmAccountStatus, type CrmLostReason, type CrmManualEventKind, type ProjectLinkedInfo } from '@m2office/shared';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const UNAVAILABLE = '顧客管理は使えません（会社で切っているか、利用範囲の外です）';
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const PERSON = /^(?:contact|inquiry):[A-Za-z0-9_-]{1,80}$/;
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 50_000) : []);
const day = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
/** 取り込みの要求の大きさ（ファイルの合計に、区切りの分を足す）。 */
const IMPORT_BODY_MAX = CRM_IMPORT_LIMITS.totalBytes + 1024 * 1024;
const ADMIN_ONLY = '使えるのは、会社の管理者だけです';

/**
 * お客様との関係の API（ログインの後）。
 *
 * @remarks 直す・まとめる・分ける・答えを変えるは、処理（CrmService）が監査ログに残す
 */
export function crmRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const service = deps.crm;
  const who = (c: Context<AppEnv>) => {
    const { tenant, user } = c.get('ctx');
    return { tenantId: tenant.id, userId: user.id };
  };
  const body = (c: Context<AppEnv>) => c.req.json<Record<string, unknown>>().then((b) => (b && typeof b === 'object' ? b : {})).catch(() => ({} as Record<string, unknown>));
  const badId = (c: Context<AppEnv>) => c.json({ error: '見つかりません' }, 404);
  /** 商談に結んだプロジェクトの進み具合（プロジェクト管理を使えて、見られるものだけ。第62.18.8節）。 */
  const linked = async (c: Context<AppEnv>, dealIds: string[]): Promise<Record<string, ProjectLinkedInfo>> => {
    const w = who(c);
    if (!dealIds.length || !(await deps.projects.access(w.tenantId, w.userId).catch(() => null))) return {};
    return Object.fromEntries(await deps.projects.linkedTo(w, 'crm-deal', dealIds).catch(() => new Map<string, ProjectLinkedInfo>()));
  };

  app.use('*', async (c, next) => {
    const w = who(c);
    if (!(await service.access(w.tenantId, w.userId))) return c.json({ error: UNAVAILABLE }, 403);
    await next();
  });

  /** 画面の初めに読むもの（メールと予定を使うかの答え・段階の並び・担当の候補）。 */
  app.get('/', async (c) => {
    const w = who(c);
    const users = (await deps.repo.listUsers(w.tenantId)).filter((u) => u.status === 'active').map((u) => ({ id: u.id, name: u.displayName || u.email }));
    return c.json({ me: w.userId, consent: await service.consent(w), stages: await service.stages(w.tenantId), users, expired: await service.expiredCount(w) });
  });

  /** お客様の一覧（今動くべき順）。 */
  app.get('/accounts', async (c) => {
    const status = c.req.query('status');
    const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0);
    const r = await service.listAccounts(who(c), {
      ...(c.req.query('q') ? { search: c.req.query('q')!.slice(0, 100) } : {}),
      ...(status && Object.hasOwn(CRM_ACCOUNT_STATUS_LABELS, status) ? { status: status as CrmAccountStatus } : {}),
      ...(c.req.query('owner') ? { ownerId: c.req.query('owner')! } : {}), offset, limit: 50,
    });
    return c.json(r);
  });

  /** お客様 1 件の詳しい中身（経緯・商談・フォロー・会った人・まとめたお客様）。 */
  app.get('/accounts/:id', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const d = await service.detail(who(c), id);
    if (!d) return badId(c);
    return c.json({ ...d, merged: await service.mergedInto(who(c), d.account.id), projects: await linked(c, d.deals.map((x) => x.id)) });
  });

  /** お客様を直す（名前・状態・担当）。 */
  app.patch('/accounts/:id', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const b = await body(c);
    const status = str(b['status']);
    const ok = await service.updateAccount(who(c), id, {
      ...(str(b['name']) ? { name: str(b['name']) } : {}),
      ...(Object.hasOwn(CRM_ACCOUNT_STATUS_LABELS, status) ? { status: status as CrmAccountStatus } : {}),
      ...(typeof b['ownerId'] === 'string' ? { ownerId: b['ownerId'] } : {}),
      ...(b['kind'] === 'company' || b['kind'] === 'person' ? { kind: b['kind'] } : {}),
    });
    return ok ? c.json({ ok: true }) : badId(c);
  });

  /** お客様に結んだ人（会社の管理者だけ。ほかの人には空。第60.18.10節）。 */
  app.get('/accounts/:id/people', async (c) => {
    const id = c.req.param('id');
    return ID.test(id) ? c.json({ people: await service.people(who(c), id) }) : badId(c);
  });

  /** 選んだ人の記録（`of` は人。会社の管理者だけ）。 */
  app.get('/accounts/:id/person', async (c) => {
    const id = c.req.param('id');
    const of = c.req.query('of') ?? '';
    const r = ID.test(id) && PERSON.test(of) ? await service.personRecord(who(c), id, of) : null;
    return r ? c.json(r) : badId(c);
  });

  /** 選んだ記録を 1 つの Word にする（保存はしない。本人に送るのは人）。 */
  app.post('/accounts/:id/person/file', async (c) => {
    const id = c.req.param('id');
    const b = await body(c);
    const r = ID.test(id) && PERSON.test(str(b['of'])) ? await service.personFile(who(c), id, str(b['of']), strings(b['keys'])) : null;
    if (!r) return badId(c);
    return new Response(Buffer.from(r.bytes), {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}`,
      },
    });
  });

  /** 選んだ記録を削除する（元に戻せない）。 */
  app.post('/accounts/:id/person/erase', async (c) => {
    const id = c.req.param('id');
    const b = await body(c);
    const r = ID.test(id) && PERSON.test(str(b['of'])) ? await service.erasePerson(who(c), id, str(b['of']), strings(b['keys'])) : null;
    return r ? c.json(r) : badId(c);
  });

  /** 取引なしで、最後の出来事から 5 年たったお客様（会社の管理者だけ。ほかの人には空）。 */
  app.get('/expired', async (c) => c.json({ accounts: await service.expiredAccounts(who(c)) }));

  /** 5 年たったお客様を削除する（元に戻せない）。 */
  app.post('/expired/erase', async (c) => {
    const r = await service.eraseExpired(who(c), strings((await body(c))['ids']));
    return r ? c.json(r) : badId(c);
  });

  /** 見せる人を選ぶときに読むもの（選べるグループと、元の業務では見える記録の数）。主な担当と会社の管理者だけ。 */
  app.get('/accounts/:id/audience', async (c) => {
    const id = c.req.param('id');
    const d = ID.test(id) ? await service.detail(who(c), id) : null;
    if (!d) return badId(c);
    if (!d.audience.canDecide) return c.json({ error: '見せる人を決められるのは、主な担当と会社の管理者だけです' }, 403);
    const groups = (await deps.repo.listGroups(who(c).tenantId)).map((g) => ({ id: g.id, name: g.name, memberCount: g.memberIds.length }));
    return c.json({ groups, elsewhere: await service.outsideRecords(who(c), d.account.id) });
  });

  /** 見せる人を決める（`audience` が `null` なら会社で共有）。 */
  app.put('/accounts/:id/audience', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const given = (await body(c))['audience'] as { groups?: unknown; users?: unknown } | null | undefined;
    if (given === undefined || (given !== null && typeof given !== 'object')) return c.json({ error: '見せる人が読めません' }, 400);
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 1000) : []);
    const r = await service.setVisibility(who(c), id, given ? { groups: ids(given.groups), users: ids(given.users) } : null);
    return r.ok ? c.json({ names: r.names, included: r.included, moved: r.moved }) : c.json({ error: r.reason }, 403);
  });

  /** お客様を手で足す（同じ名前のお客様がいれば、それを返す。見せない人には、いることだけを伝える）。 */
  app.post('/accounts', async (c) => {
    const b = await body(c);
    const r = await service.addAccount(who(c), { name: str(b['name']), kind: b['kind'] === 'person' ? 'person' : 'company' });
    if (r === 'hidden') return c.json({ error: CRM_HIDDEN_MESSAGE }, 409);
    return r ? c.json(r) : c.json({ error: 'お客様の名前を入れてください' }, 400);
  });

  /** 画面の「書く」欄。打った一言を AI が出来事・商談・次にやることに振り分ける。 */
  app.post('/accounts/:id/write', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const b = await body(c);
    const text = typeof b['text'] === 'string' ? b['text'] : '';
    if (!text.trim()) return c.json({ error: '書くことを入れてください' }, 400);
    const r = await withAiUsage({ userId: who(c).userId, purpose: 'api:crm' }, () => service.write(who(c), id, text));
    return r ? c.json(r) : badId(c);
  });

  /** 出来事を手で足す（訪問した・電話した・打ち合わせ・話した・メモ）。 */
  app.post('/accounts/:id/events', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const b = await body(c);
    const kind = str(b['kind']);
    if (!(CRM_MANUAL_EVENT_KINDS as readonly string[]).includes(kind) || !str(b['summary'])) return c.json({ error: '種類と一言を入れてください' }, 400);
    const ok = await service.addManualEvent(who(c), id, { kind: kind as CrmManualEventKind, on: day(b['on']), summary: str(b['summary']) });
    return ok ? c.json({ ok: true }) : badId(c);
  });

  /** 商談を手で足す。 */
  app.post('/accounts/:id/deals', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const b = await body(c);
    if (!str(b['title'])) return c.json({ error: '商談の題名を入れてください' }, 400);
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
    const dealId = await service.addDeal(who(c), id, { title: str(b['title']), amount: n(b['amount']), expectedOn: day(b['expectedOn']), probability: n(b['probability']) });
    return dealId ? c.json({ id: dealId }) : badId(c);
  });

  /** 「この 2 つは同じ会社」。 */
  app.post('/accounts/:id/merge', async (c) => {
    const id = c.req.param('id');
    const into = str((await body(c))['intoId']);
    if (!ID.test(id) || !ID.test(into)) return badId(c);
    const r = await service.merge(who(c), id, into);
    return r.ok ? c.json({ ok: true }) : c.json({ error: r.reason }, 400);
  });

  /** 「別の会社」（まとめたのを戻す）。`id` はまとめられた側。 */
  app.post('/accounts/:id/separate', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    return (await service.separate(who(c), id)) ? c.json({ ok: true }) : c.json({ error: '分けられません' }, 400);
  });

  /** 商談の一覧（段階の並びと一緒に）と、担当ごとの数。 */
  app.get('/deals', async (c) => {
    const open = c.req.query('open');
    const r = await service.deals(who(c), open === undefined ? {} : { open: open !== 'false' });
    return c.json({ ...r, owners: await service.ownerTotals(who(c)), projects: await linked(c, r.deals.map((x) => x.id)) });
  });

  /** 売上の見込みと、数えた商談（第60.18.3節）。見られない商談は入れず、除いたことだけを `partial` で返す。 */
  app.get('/forecast', async (c) => c.json(await service.forecast(who(c))));

  /** 案内の効果（まとめてのメールとお知らせ。新しい順。第60.19.4節）。`source` と `id` で 1 つに絞る。 */
  app.get('/outreach', async (c) => {
    const source = c.req.query('source');
    const id = c.req.query('id');
    if ((source !== undefined && source !== 'bulk' && source !== 'announcement') || (id !== undefined && (!source || !ID.test(id)))) return badId(c);
    return c.json({ outreaches: await service.outreach(who(c), { ...(source ? { source } : {}), ...(id ? { sourceId: id } : {}), limit: 100 }) });
  });

  /** 営業の振り返りのある月（新しい順。第60.18.4節）。 */
  app.get('/reviews', async (c) => c.json({ months: await service.reviewMonths(who(c).tenantId) }));

  /** その月の営業の振り返り（`latest` はいちばん新しい月）。 */
  app.get('/reviews/:month', async (c) => {
    const month = c.req.param('month');
    if (month !== 'latest' && !MONTH.test(month)) return badId(c);
    const r = await service.review(who(c).tenantId, month === 'latest' ? undefined : month);
    return r ? c.json({ review: r, title: reviewTitle(r.month), body: reviewMarkdown(r) }) : badId(c);
  });

  /** 商談を直す（段階・額・時期・確度・次の一手・結び）。 */
  app.patch('/deals/:id', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const b = await body(c);
    const lost = str(b['lostReason']);
    const ok = await service.updateDeal(who(c), id, {
      ...(str(b['title']) ? { title: str(b['title']) } : {}), ...(str(b['stage']) ? { stage: str(b['stage']) } : {}),
      ...(b['amount'] === null || typeof b['amount'] === 'number' ? { amount: b['amount'] as number | null } : {}),
      ...(b['expectedOn'] !== undefined ? { expectedOn: day(b['expectedOn']) } : {}),
      ...(typeof b['probability'] === 'number' ? { probability: b['probability'], probabilityBasis: str(b['probabilityBasis']) || '人が入れた' } : {}),
      ...(typeof b['nextStep'] === 'string' ? { nextStep: b['nextStep'] } : {}),
      ...(b['outcome'] === 'won' || b['outcome'] === 'lost' ? { outcome: b['outcome'] } : {}),
      ...(Object.hasOwn(CRM_LOST_REASON_LABELS, lost) ? { lostReason: lost as CrmLostReason } : {}),
      ...(typeof b['note'] === 'string' ? { note: b['note'] } : {}), ...(typeof b['ownerId'] === 'string' ? { ownerId: b['ownerId'] } : {}),
    });
    return ok ? c.json({ ok: true }) : badId(c);
  });

  /** フォローの一覧（自分のもの。`all=1` で全員の、`done=1` で済んだもの）。 */
  app.get('/followups', async (c) => {
    const list = await service.followups(who(c), { all: c.req.query('all') === '1', done: c.req.query('done') === '1' });
    return c.json({ followups: list });
  });

  /** フォローを済ませる（`drop: true` なら要らない）。 */
  app.post('/followups/:id/done', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const b = await body(c);
    const ok = await service.finishFollowup(who(c), id, b['drop'] === true ? 'dropped' : 'person', str(b['note']));
    return ok ? c.json({ ok: true }) : c.json({ error: 'フォローが見つからないか、済んでいます' }, 404);
  });

  /** フォローの担当を替える（`ownerId` を省けば「自分がやる」。第60.18.8節）。 */
  app.post('/followups/:id/owner', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const given = str((await body(c))['ownerId']);
    if (given && !ID.test(given)) return c.json({ error: '担当が読めません' }, 400);
    const r = await service.assignFollowup(who(c), id, given || who(c).userId);
    return r.ok ? c.json({ ok: true }) : c.json({ error: r.reason }, 409);
  });

  /** お客様に結んだ議事録を読む（いまも会社で共有しているものだけ。第60.18.6節）。 */
  app.get('/events/:id/minutes', async (c) => {
    const id = c.req.param('id');
    const m = ID.test(id) ? await service.minutes(who(c), id) : null;
    return m ? c.json(m) : c.json({ error: '議事録が見つからないか、会社での共有をやめています' }, 404);
  });

  /** フォローを足す。 */
  app.post('/accounts/:id/followups', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const b = await body(c);
    const dueOn = day(b['dueOn']);
    if (!str(b['title']) || !dueOn) return c.json({ error: '何をするかと期限が要ります' }, 400);
    const fid = await service.addFollowup(who(c), id, { title: str(b['title']), dueOn });
    return fid ? c.json({ id: fid }, 201) : badId(c);
  });

  /** フォローのメールを書く（業務「フォローのメール」を始める。送るのは承認の後）。 */
  app.post('/followups/:id/mail', async (c) => {
    const { tenant, user } = c.get('ctx');
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const f = await service.followup(who(c), id);
    if (!f || f.doneAt) return c.json({ error: 'フォローが見つからないか、済んでいます' }, 404);
    if (f.runId) {
      const run = await deps.repo.getRun(tenant.id, f.runId).catch(() => null);
      if (run && ['queued', 'running', 'awaiting_approval'].includes(run.status)) return c.json({ runId: f.runId }, 200);
    }
    const def = (await deps.tenantView(tenant.id)).resolve(CRM_FOLLOWUP_MAIL.id, CRM_FOLLOWUP_MAIL.version);
    if (!def) return c.json({ error: 'フォローのメールの業務が見つかりません' }, 404);
    if (!aiAvailable(await deps.ai.llmFor(tenant.id))) return c.json({ error: AI_NOT_CONFIGURED_MESSAGE }, 409);
    const { runId } = await enqueueJob(deps.repo, {
      tenantId: tenant.id, requestedBy: user.id, def, input: { followupId: id }, origin: 'menu', actor: { type: 'user', id: user.id },
    });
    await service.markDraftRun(who(c), id, runId);
    return c.json({ runId }, 201);
  });

  /** メールと予定をお客様の記録に使うかの答え（`forget` なら、これまで残した分も消す）。 */
  app.put('/consent', async (c) => {
    const b = await body(c);
    if (b['choice'] !== 'yes' && b['choice'] !== 'no') return c.json({ error: '答えが読めません' }, 400);
    const removed = await service.setConsent(who(c), b['choice'], b['forget'] === true);
    return c.json({ choice: b['choice'], removed });
  });

  /** 承認を待つ、満足度を聞くメールの送る相手（承認する本人だけ。第60.19.5節）。 */
  app.get('/surveys/:id', async (c) => {
    const id = c.req.param('id');
    const items = ID.test(id) ? await service.surveys?.recipients(who(c), id) : null;
    return items ? c.json({ items }) : badId(c);
  });

  /** 送る相手を 1 人外す・戻す（送り始める前だけ）。 */
  app.put('/surveys/:id/recipients/:rid', async (c) => {
    const [id, rid] = [c.req.param('id'), c.req.param('rid')];
    const removed = (await body(c))['removed'];
    if (typeof removed !== 'boolean') return c.json({ error: 'removed に true か false を指定してください' }, 400);
    const ok = ID.test(id) && ID.test(rid) && await service.surveys?.setRemoved(who(c), id, rid, removed);
    return ok ? c.json({ ok: true }) : c.json({ error: 'もう送り始めているか、見つかりません' }, 404);
  });

  /** ほかの CRM からの取り込みの一覧（新しい順）。`lines` は結果の文。 */
  app.get('/imports', async (c) => {
    const items = await service.imports(who(c));
    return items ? c.json({ items: items.map((i) => ({ ...i, lines: importLines(i) })) }) : c.json({ error: ADMIN_ONLY }, 403);
  });

  /** ほかの CRM の表を受け付ける（本文: `file` をいくつでも。CSV・Excel・ZIP）。 */
  app.post('/imports',
    bodyLimit({ maxSize: IMPORT_BODY_MAX, onError: (c) => c.json({ error: `合わせて ${CRM_IMPORT_LIMITS.totalBytes / 1024 / 1024} MB までです。何回かに分けてください` }, 413) }),
    async (c) => {
      const form = await c.req.parseBody({ all: true });
      const files = [form['file']].flat().filter((f): f is File => f instanceof File);
      const r = await service.startImport(who(c), await Promise.all(files.map(async (f) => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }))));
      return r.ok ? c.json({ id: r.id }, 201) : c.json({ error: r.reason }, 400);
    });

  /** 取り込みを取り消す（30 日のうち）。 */
  app.post('/imports/:id/undo', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return badId(c);
    const r = await service.undoImport(who(c), id);
    return r.ok ? c.json({ ok: true }) : c.json({ error: r.reason }, 400);
  });

  /** お客様の記録を書き出す（`format` は csv（ZIP）か xlsx）。見られないため除いたお客様の数を `x-m2o-left-out` で返す。 */
  app.get('/export', async (c) => {
    const r = await service.exportTables(who(c), c.req.query('format') === 'csv' ? 'csv' : 'xlsx');
    if (!r) return c.json({ error: ADMIN_ONLY }, 403);
    const f = r.files[0]!;
    return new Response(f.bytes as Uint8Array<ArrayBuffer>, {
      headers: { 'content-type': r.mime, 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}`, 'cache-control': 'no-store', 'x-m2o-left-out': String(r.leftOut) },
    });
  });

  /** いま見回る（画面を開いたとき。記録の元から束ね直す）。会社ごとに 1 分に 1 回まで（続けて開いても読み直さない）。 */
  const lastSync = new Map<string, number>();
  app.post('/sync', async (c) => {
    const { tenantId } = who(c);
    if (Date.now() - (lastSync.get(tenantId) ?? 0) < 60_000) return c.json({ accounts: 0, events: 0, deals: 0, skipped: true });
    lastSync.set(tenantId, Date.now());
    return c.json(await service.sync(tenantId));
  });

  return app;
}
