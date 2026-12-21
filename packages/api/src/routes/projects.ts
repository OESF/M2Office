/**
 * @file プロジェクト管理（内蔵の拡張）の API（仕様書 第62.10節）。一覧・1 件の中身・自分の作業と、ゴールから計画の案・書く欄・手で直す口。
 *
 * - 計画の案と書く欄の読み取りは AI が行い、日付と遅れはプログラムが計算する（第62.5節・第62.7節）
 * - 期日・終わりの姿・メンバー・見られる人を変えられるのは責任者だけ（処理が確かめる）
 * - 人ごとの数（作業の数・遅れの数）は返さない（第62.12節）
 * - 協力者（社外の人と、アカウントの無い社内の人）・表の取り込み・CSV の書き出し（第62.19節）
 */

import { Hono, type Context } from 'hono';
import { AI_NOT_CONFIGURED_MESSAGE, aiAvailable, readSheet, withAiUsage } from '@m2office/core';
import { PROJECT_STATUS_LABELS, PROJECT_TASK_STATUS_LABELS, type ProjectStatus, type ProjectTaskStatus, type ProjectVisibility } from '@m2office/shared';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const UNAVAILABLE = 'プロジェクト管理は使えません（会社で切っているか、利用範囲の外です）';
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const day = (v: unknown): string | null | undefined =>
  v === null || v === '' ? null : typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined;
const strings = (v: unknown, n: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean).slice(0, n) : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** 取り込む表の大きさの上限（5 MB） */
const IMPORT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * プロジェクト管理の API（ログインの後）。
 *
 * @remarks 足す・直す・消すは、処理（ProjectService）が監査ログと記録に残す
 */
export function projectsRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const service = deps.projects;
  const who = (c: Context<AppEnv>) => {
    const { tenant, user } = c.get('ctx');
    return { tenantId: tenant.id, userId: user.id };
  };
  const body = (c: Context<AppEnv>) => c.req.json<Record<string, unknown>>().then((b) => (b && typeof b === 'object' ? b : {})).catch(() => ({} as Record<string, unknown>));
  const notFound = (c: Context<AppEnv>) => c.json({ error: '見つかりません' }, 404);
  const refused = (c: Context<AppEnv>) => c.json({ error: 'このプロジェクトの責任者だけが変えられます' }, 403);
  const aiReady = async (c: Context<AppEnv>) => aiAvailable(await deps.ai.llmFor(who(c).tenantId));

  app.use('*', async (c, next) => {
    const w = who(c);
    if (!(await service.access(w.tenantId, w.userId))) return c.json({ error: UNAVAILABLE }, 403);
    await next();
  });

  /** 画面の初めに読むもの（担当の候補）。 */
  app.get('/', async (c) => {
    const w = who(c);
    const users = (await deps.repo.listUsers(w.tenantId)).filter((u) => u.status === 'active').map((u) => ({ id: u.id, name: u.displayName || u.email }));
    return c.json({ users });
  });

  /** 見られるプロジェクトの一覧（気にするべき順）。`closed=1` で終わったものも。 */
  app.get('/list', async (c) => c.json({ items: await service.list(who(c), { includeClosed: c.req.query('closed') === '1' }) }));

  /** 自分の作業（すべてのプロジェクト）と、期日と節目をカレンダーに入れるかの答え（まだ聞いていなければ `null`。第62.18.6節）。 */
  app.get('/mine', async (c) => c.json({ items: await service.myTasks(who(c)), calendar: await service.calendarChoice(who(c)) }));

  /** 自分の作業の期日と節目を、自分のカレンダーに入れるか決める（`choice` は `yes`・`no`。第62.18.6節）。 */
  app.put('/calendar', async (c) => {
    const choice = (await body(c))['choice'];
    if (choice !== 'yes' && choice !== 'no') return c.json({ error: 'yes か no を選んでください' }, 400);
    return c.json(await service.setCalendar(who(c), choice));
  });

  /**
   * プロジェクトを足す。`request` があれば AI がゴールから計画の案を作り（足りなければ `questions` を返す）、
   * 無ければ名前・目的・終わりの姿・期日・メンバーで空のプロジェクトを作る。
   */
  app.post('/', async (c) => {
    const b = await body(c);
    const visibility: ProjectVisibility = b['visibility'] === 'members' ? 'members' : 'company';
    const request = str(b['request']);
    if (request) {
      if (!(await aiReady(c))) return c.json({ error: AI_NOT_CONFIGURED_MESSAGE }, 409);
      const r = await withAiUsage({ userId: who(c).userId, purpose: 'api:projects' }, () =>
        service.planFromGoal(who(c), { request, answers: str(b['answers']), visibility }));
      if (r.status === 'error') return c.json({ error: r.reason }, 422);
      return c.json(r);
    }
    const name = str(b['name']);
    if (!name) return c.json({ error: '名前を入れてください' }, 400);
    const id = await service.create(who(c), {
      name, purpose: str(b['purpose']), doneWhen: strings(b['doneWhen'], 10) ?? [], dueOn: day(b['dueOn']) ?? null, visibility,
      memberIds: strings(b['memberIds'], 30) ?? [],
    });
    return id ? c.json({ status: 'created', projectId: id }) : c.json({ error: '作れませんでした' }, 400);
  });

  /** 書く欄（どのプロジェクトか決めずに。自分の作業の画面から）。 */
  app.post('/write', async (c) => {
    const text = str((await body(c))['text']);
    if (!text) return c.json({ error: '書くことを入れてください' }, 400);
    if (!(await aiReady(c))) return c.json({ error: AI_NOT_CONFIGURED_MESSAGE }, 409);
    return c.json(await withAiUsage({ userId: who(c).userId, purpose: 'api:projects' }, () => service.report(who(c), text)));
  });

  /** 作業を直す（状態・担当・日付・見込み・止まっている理由）。 */
  app.patch('/tasks/:taskId', async (c) => {
    const id = c.req.param('taskId');
    if (!ID.test(id)) return notFound(c);
    const b = await body(c);
    const status = str(b['status']);
    const r = await service.updateTask(who(c), id, {
      ...(typeof b['title'] === 'string' ? { title: b['title'] } : {}),
      ...(typeof b['detail'] === 'string' ? { detail: b['detail'] } : {}),
      ...(typeof b['assigneeId'] === 'string' ? { assigneeId: b['assigneeId'] } : {}),
      ...(typeof b['partnerId'] === 'string' && (b['partnerId'] === '' || ID.test(b['partnerId'])) ? { partnerId: b['partnerId'] } : {}),
      ...(day(b['startOn']) !== undefined && 'startOn' in b ? { startOn: day(b['startOn'])! } : {}),
      ...(day(b['dueOn']) !== undefined && 'dueOn' in b ? { dueOn: day(b['dueOn'])! } : {}),
      ...(num(b['estimateDays']) !== undefined ? { estimateDays: num(b['estimateDays'])! } : {}),
      ...(Object.hasOwn(PROJECT_TASK_STATUS_LABELS, status) ? { status: status as ProjectTaskStatus } : {}),
      ...(typeof b['blockedReason'] === 'string' ? { blockedReason: b['blockedReason'] } : {}),
    });
    return r.ok ? c.json(r) : c.json({ error: r.reason ?? '直せませんでした' }, 400);
  });

  /** 作業に、M2Office の画面のものか Google のファイルを結ぶ（メンバーだけ。第62.6節）。 */
  app.post('/tasks/:taskId/refs', async (c) => {
    const id = c.req.param('taskId');
    if (!ID.test(id)) return notFound(c);
    const b = await body(c);
    const r = await service.addRef(who(c), id, str(b['url']), str(b['title']));
    return r.ok ? c.json(r) : c.json({ error: r.reason }, 400);
  });

  /** 作業を消す。 */
  app.delete('/tasks/:taskId', async (c) => {
    const id = c.req.param('taskId');
    if (!ID.test(id)) return notFound(c);
    return (await service.removeTask(who(c), id)) ? c.json({ ok: true }) : notFound(c);
  });

  /** プロジェクト 1 件の中身（ゴール・メンバー・作業・つながり・記録・遅れ）。 */
  /** ほかの道具の表（CSV・Excel）を取り込む（第62.19.4節）。`projectId` があればそこに足し、無ければ新しいプロジェクトにする。 */
  app.post('/import', async (c) => {
    const form = await c.req.parseBody();
    const f = form['file'];
    if (!(f instanceof File)) return c.json({ error: 'ファイルを選んでください' }, 400);
    if (f.size > IMPORT_MAX_BYTES) return c.json({ error: 'ファイルが大きすぎます（5 MB まで）' }, 413);
    const projectId = str(form['projectId']);
    if (projectId && !ID.test(projectId)) return notFound(c);
    const bytes = new Uint8Array(await f.arrayBuffer());
    const kind = (bytes[0] === 0x50 && bytes[1] === 0x4b) || /\.xlsx$/i.test(f.name) ? 'xlsx' : 'csv';
    let rows;
    try {
      rows = (await readSheet(bytes, kind, { maxRows: 2000 })).rows;
    } catch {
      return c.json({ error: '表として読めませんでした（CSV か Excel のファイルを選んでください）' }, 400);
    }
    const r = await withAiUsage({ purpose: 'projects:import' }, () => service.importTable(who(c), { rows, fileName: f.name, ...(projectId ? { projectId } : {}) }));
    return r.ok ? c.json(r) : c.json({ error: r.reason }, 400);
  });

  /** 協力者を直す（メンバー。第62.19.1節）。 */
  app.patch('/partners/:partnerId', async (c) => {
    const id = c.req.param('partnerId');
    if (!ID.test(id)) return notFound(c);
    const b = await body(c);
    const r = await service.updatePartner(who(c), id, {
      ...(typeof b['name'] === 'string' ? { name: b['name'] } : {}), ...(typeof b['company'] === 'string' ? { company: b['company'] } : {}),
      ...(typeof b['email'] === 'string' ? { email: b['email'] } : {}), ...(typeof b['contactId'] === 'string' ? { contactId: b['contactId'] } : {}),
    });
    return r === 'ok' ? c.json({ ok: true }) : r === 'bad-email' ? c.json({ error: 'メールアドレスの形が正しくありません' }, 400)
      : r === 'refused' ? c.json({ error: 'このプロジェクトのメンバーだけが直せます' }, 403) : notFound(c);
  });

  /** 協力者を外す（メンバー。担当だった作業は担当が空になる）。 */
  app.delete('/partners/:partnerId', async (c) => {
    const id = c.req.param('partnerId');
    if (!ID.test(id)) return notFound(c);
    const r = await service.removePartner(who(c), id);
    return r === 'ok' ? c.json({ ok: true }) : r === 'refused' ? c.json({ error: 'このプロジェクトのメンバーだけが外せます' }, 403) : notFound(c);
  });

  /** 作業の表を CSV で書き出す（BOM 付きの UTF-8。第62.19.5節）。 */
  app.get('/:id/export.csv', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return notFound(c);
    const r = await service.csv(who(c), id);
    if (!r) return notFound(c);
    return new Response(Buffer.from(r.bytes), {
      headers: {
        'content-type': 'text/csv; charset=utf-8', 'x-content-type-options': 'nosniff',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}`, 'cache-control': 'no-store',
      },
    });
  });

  /** 協力者を足す（メンバー。人事の台帳と会社の名刺に当たれば結ぶ）。 */
  app.post('/:id/partners', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return notFound(c);
    const b = await body(c);
    const r = await service.addPartner(who(c), id, { name: str(b['name']), company: str(b['company']), email: str(b['email']), ...(ID.test(str(b['contactId'])) ? { contactId: str(b['contactId']) } : {}) });
    return r.ok ? c.json({ partner: r.partner, created: r.created, linked: r.linked }) : c.json({ error: r.reason, ...(r.userId ? { userId: r.userId } : {}) }, 400);
  });

  /** 協力者に問い合わせのメールを下書きする（窓口か責任者。送るのは承認の後。第62.19.2節）。 */
  app.post('/:id/partners/:partnerId/ask', async (c) => {
    const id = c.req.param('id');
    const partnerId = c.req.param('partnerId');
    if (!ID.test(id) || !ID.test(partnerId)) return notFound(c);
    const b = await body(c);
    const r = await service.askPartner(who(c), id, partnerId, (strings(b['taskIds'], 20) ?? []).filter((x) => ID.test(x)));
    return r.ok ? c.json({ ok: true }) : c.json({ error: r.reason }, 400);
  });

  app.get('/:id', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return notFound(c);
    const d = await service.detail(who(c), id);
    return d ? c.json(d) : notFound(c);
  });

  /** ゴールと設定を直す（責任者だけ）。 */
  app.patch('/:id', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return notFound(c);
    const b = await body(c);
    const status = str(b['status']);
    const r = await service.updateProject(who(c), id, {
      ...(typeof b['name'] === 'string' ? { name: b['name'] } : {}),
      ...(typeof b['purpose'] === 'string' ? { purpose: b['purpose'] } : {}),
      ...(strings(b['doneWhen'], 10) ? { doneWhen: strings(b['doneWhen'], 10)! } : {}),
      ...('dueOn' in b && day(b['dueOn']) !== undefined ? { dueOn: day(b['dueOn'])! } : {}),
      ...(typeof b['priorities'] === 'string' ? { priorities: b['priorities'] } : {}),
      ...(b['visibility'] === 'members' || b['visibility'] === 'company' ? { visibility: b['visibility'] } : {}),
      ...(Object.hasOwn(PROJECT_STATUS_LABELS, status) ? { status: status as ProjectStatus } : {}),
      ...(typeof b['ownerId'] === 'string' && ID.test(b['ownerId']) ? { ownerId: b['ownerId'] } : {}),
      ...(strings(b['meetingKeys'], 20) ? { meetingKeys: strings(b['meetingKeys'], 20)! } : {}),
      ...(typeof b['weeklyOff'] === 'boolean' ? { weeklyOff: b['weeklyOff'] } : {}),
      ...(typeof b['chatSpace'] === 'string' ? { chatSpace: b['chatSpace'].slice(0, 300) } : {}),
    });
    return r === 'ok' ? c.json({ ok: true }) : r === 'refused' ? refused(c) : notFound(c);
  });

  /** プロジェクトを消す（責任者だけ）。 */
  app.delete('/:id', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return notFound(c);
    const r = await service.remove(who(c), id);
    return r === 'ok' ? c.json({ ok: true }) : r === 'refused' ? refused(c) : notFound(c);
  });

  /** メンバーを足す・役目を直す（責任者だけ）。 */
  app.post('/:id/members', async (c) => {
    const id = c.req.param('id');
    const b = await body(c);
    const userId = str(b['userId']);
    if (!ID.test(id) || !ID.test(userId)) return notFound(c);
    const r = await service.setMember(who(c), id, userId, str(b['note']).slice(0, 200));
    return r === 'ok' ? c.json({ ok: true }) : r === 'refused' ? refused(c) : r === 'full' ? c.json({ error: 'メンバーが上限に達しています' }, 400) : notFound(c);
  });

  /** メンバーから外す（責任者だけ）。 */
  app.delete('/:id/members/:userId', async (c) => {
    const id = c.req.param('id');
    const userId = c.req.param('userId');
    if (!ID.test(id) || !ID.test(userId)) return notFound(c);
    const r = await service.removeMember(who(c), id, userId);
    return r === 'ok' ? c.json({ ok: true }) : r === 'refused' ? c.json({ error: '責任者だけが外せます（責任者は外せません）' }, 403) : notFound(c);
  });

  /** 作業か節目を足す（メンバー）。 */
  app.post('/:id/tasks', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return notFound(c);
    const b = await body(c);
    const title = str(b['title']);
    if (!title) return c.json({ error: '題名を入れてください' }, 400);
    const taskId = await service.addTask(who(c), id, {
      title, kind: b['kind'] === 'milestone' ? 'milestone' : 'task', assigneeId: str(b['assigneeId']), ...(ID.test(str(b['partnerId'])) ? { partnerId: str(b['partnerId']) } : {}),
      startOn: day(b['startOn']) ?? null, dueOn: day(b['dueOn']) ?? null,
      ...(num(b['estimateDays']) !== undefined ? { estimateDays: num(b['estimateDays'])! } : {}),
      parentId: str(b['parentId']) || null, after: (strings(b['after'], 20) ?? []).filter((x) => ID.test(x)), detail: str(b['detail']),
    });
    return taskId ? c.json({ id: taskId }) : c.json({ error: '足せませんでした（メンバーでないか、作業が上限に達しています）' }, 400);
  });

  /** つながりを足す（輪になるなら断る）。 */
  app.post('/:id/links', async (c) => {
    const id = c.req.param('id');
    const b = await body(c);
    const fromId = str(b['fromId']);
    const toId = str(b['toId']);
    if (!ID.test(id) || !ID.test(fromId) || !ID.test(toId)) return notFound(c);
    const r = await service.link(who(c), id, fromId, toId);
    return r === 'ok' ? c.json({ ok: true }) : r === 'cycle' ? c.json({ error: '輪になるため、つなげません' }, 400) : notFound(c);
  });

  /** つながりを外す。 */
  app.delete('/:id/links', async (c) => {
    const id = c.req.param('id');
    const fromId = c.req.query('from') ?? '';
    const toId = c.req.query('to') ?? '';
    if (!ID.test(id) || !ID.test(fromId) || !ID.test(toId)) return notFound(c);
    return (await service.unlink(who(c), id, fromId, toId)) ? c.json({ ok: true }) : notFound(c);
  });

  /** 結んだものを外す（メンバーだけ）。 */
  app.delete('/:id/refs/:refId', async (c) => {
    const id = c.req.param('id');
    const refId = c.req.param('refId');
    if (!ID.test(id) || !ID.test(refId)) return notFound(c);
    return (await service.removeRef(who(c), id, refId)) ? c.json({ ok: true }) : notFound(c);
  });

  /** 書く欄（このプロジェクトの作業に振り分ける）。 */
  app.post('/:id/write', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return notFound(c);
    const text = str((await body(c))['text']);
    if (!text) return c.json({ error: '書くことを入れてください' }, 400);
    if (!(await aiReady(c))) return c.json({ error: AI_NOT_CONFIGURED_MESSAGE }, 409);
    return c.json(await withAiUsage({ userId: who(c).userId, purpose: 'api:projects' }, () => service.report(who(c), text, id)));
  });

  return app;
}
