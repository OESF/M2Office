/**
 * @file プロジェクト管理の置き場（仕様書 第62.13節）。PostgreSQL（行単位の制限つき）と、テスト用のメモリ。
 *
 * プロジェクト・メンバー・作業と節目・つながり・記録・遅れ・聞き取りの日・結んだもの・本人のカレンダーに入れた予定・協力者と問い合わせを持つ。
 * 文書・会議・お客様は写さず、記録の一言と ID で結ぶだけにする（第62.3節の考え方 7）。
 */

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type {
  Project, ProjectAlert, ProjectCalendarChoice, ProjectEvent, ProjectLink, ProjectMember, ProjectPartner, ProjectPartnerMail, ProjectRole, ProjectStatus, ProjectTask, ProjectTaskRef,
} from '@m2office/shared';
import { createPool } from '../repository/pool.js';

/** 新しく入れるプロジェクト。 */
export type NewProject = Omit<Project, 'id' | 'createdAt' | 'updatedAt' | 'summary' | 'summaryAt' | 'weeklyOff' | 'chatSpace' | 'weeklyOn' | 'weeklyProgress' | 'retroAt' | 'lessonId' | 'sourceKind' | 'sourceId' | 'sourceTitle' | 'consultId' | 'consultDone'>
  & Partial<Pick<Project, 'sourceKind' | 'sourceId' | 'sourceTitle'>>;

/** 直せるプロジェクトの項目。 */
export type ProjectPatch = Partial<Omit<Project, 'id' | 'createdAt' | 'updatedAt' | 'createdBy'>>;

/** 新しく入れる作業。 */
export type NewProjectTask = Omit<ProjectTask, 'id' | 'createdAt' | 'updatedAt' | 'movedAt' | 'doneAt' | 'toldAt' | 'partnerId'> & { doneAt?: string | null; partnerId?: string };

/** 新しく入れる協力者。 */
export type NewProjectPartner = Omit<ProjectPartner, 'id' | 'createdAt' | 'updatedAt' | 'leftToldAt'>;

/** 直せる協力者の項目。 */
export type ProjectPartnerPatch = Partial<Pick<ProjectPartner, 'name' | 'company' | 'email' | 'cardId' | 'hrEmployeeId' | 'contactId' | 'leftToldAt'>>;

/** 送った問い合わせ。 */
export type NewProjectPartnerMail = Omit<ProjectPartnerMail, 'id' | 'sentAt' | 'readUntil' | 'closed'> & { sentAt?: string };

/** 直せる作業の項目。 */
/** M2Office が本人のカレンダーに入れた予定 1 つ（第62.18.6節）。`itemId` は作業か節目の ID。 */
export interface ProjectCalendarEvent {
  itemId: string;
  eventId: string;
  day: string;
  title: string;
}

/** 作業に結ぶもの。 */
export type NewProjectTaskRef = Omit<ProjectTaskRef, 'id' | 'createdAt' | 'seenAt'>;

export type ProjectTaskPatch = Partial<Omit<ProjectTask, 'id' | 'projectId' | 'createdAt' | 'updatedAt'>>;

/** 新しく入れる記録。 */
export type NewProjectEvent = Omit<ProjectEvent, 'id' | 'at'> & { at?: string; sourceId?: string };

/** 新しく入れる遅れ。 */
export type NewProjectAlert = Omit<ProjectAlert, 'id' | 'createdAt' | 'resolvedAt' | 'askedAt' | 'escalatedAt'>;

/** 直せる遅れの項目。 */
export type ProjectAlertPatch = Partial<Pick<ProjectAlert, 'impact' | 'slipDays' | 'remedies' | 'askedAt' | 'escalatedAt' | 'resolvedAt'>>;

/** プロジェクト管理の置き場。 */
export interface ProjectStore {
  listProjects(tenantId: string, q?: { statuses?: ProjectStatus[] }): Promise<Project[]>;
  getProject(tenantId: string, id: string): Promise<Project | null>;
  createProject(tenantId: string, p: NewProject): Promise<string>;
  updateProject(tenantId: string, id: string, patch: ProjectPatch): Promise<void>;
  deleteProject(tenantId: string, id: string): Promise<void>;

  members(tenantId: string, projectId: string): Promise<ProjectMember[]>;
  /** その人がメンバーのプロジェクトの ID。 */
  projectsOf(tenantId: string, userId: string): Promise<string[]>;
  setMember(tenantId: string, m: ProjectMember): Promise<void>;
  removeMember(tenantId: string, projectId: string, userId: string): Promise<void>;

  tasks(tenantId: string, projectId: string): Promise<ProjectTask[]>;
  getTask(tenantId: string, id: string): Promise<ProjectTask | null>;
  /** その人が担当の、終わっていない作業（すべてのプロジェクト）。 */
  openTasksOf(tenantId: string, userId: string): Promise<ProjectTask[]>;
  createTask(tenantId: string, t: NewProjectTask): Promise<string>;
  updateTask(tenantId: string, id: string, patch: ProjectTaskPatch): Promise<void>;
  deleteTask(tenantId: string, id: string): Promise<void>;

  links(tenantId: string, projectId: string): Promise<ProjectLink[]>;
  addLink(tenantId: string, projectId: string, l: ProjectLink): Promise<void>;
  removeLink(tenantId: string, l: ProjectLink): Promise<void>;

  /** 記録を足す。同じ元の ID の記録がすでにあれば足さない。 @returns 足したか */
  addEvent(tenantId: string, e: NewProjectEvent): Promise<boolean>;
  events(tenantId: string, projectId: string, limit?: number): Promise<ProjectEvent[]>;
  /** その元の ID の記録がすでにあるか。 */
  hasSource(tenantId: string, projectId: string, sourceId: string): Promise<boolean>;

  openAlerts(tenantId: string, projectId?: string): Promise<ProjectAlert[]>;
  /** 遅れを足す。同じ作業・同じ種類の解けていない遅れがあれば足さず、その ID を返す。 */
  upsertAlert(tenantId: string, a: NewProjectAlert): Promise<{ id: string; created: boolean }>;
  updateAlert(tenantId: string, id: string, patch: ProjectAlertPatch): Promise<void>;

  /** その人にその日に聞いたことを覚える。 @returns 初めてなら `true`（その日にまだ聞いていない） */
  markAsked(tenantId: string, userId: string, day: string): Promise<boolean>;

  /** 作業に結ぶ。同じものがすでに結ばれていれば、その ID を返す。 */
  addRef(tenantId: string, r: NewProjectTaskRef): Promise<{ id: string; created: boolean }>;
  removeRef(tenantId: string, id: string): Promise<void>;
  /** プロジェクトの作業に結んだもの（作った順）。 */
  refs(tenantId: string, projectId: string): Promise<ProjectTaskRef[]>;
  /** 出来事を写す先（Google のファイルを除く、動いているプロジェクトのもの）。 */
  watchedRefs(tenantId: string): Promise<ProjectTaskRef[]>;
  /** ここまでの出来事を写した時刻を進める。 */
  setRefSeen(tenantId: string, id: string, at: string): Promise<void>;
  /** 自分の作業の期日と節目をカレンダーに入れるかの答え（まだ聞いていなければ `null`。第62.18.6節）。 */
  calendarChoice(tenantId: string, userId: string): Promise<ProjectCalendarChoice>;
  setCalendarChoice(tenantId: string, userId: string, choice: 'yes' | 'no'): Promise<void>;
  /** 「入れる」と答えた人と、M2Office が入れた予定が残っている人（直す・消す先）。 */
  calendarUsers(tenantId: string): Promise<{ userId: string; choice: ProjectCalendarChoice }[]>;
  calendarEvents(tenantId: string, userId: string): Promise<ProjectCalendarEvent[]>;
  saveCalendarEvent(tenantId: string, userId: string, e: ProjectCalendarEvent): Promise<void>;
  removeCalendarEvent(tenantId: string, userId: string, itemId: string): Promise<void>;

  /** プロジェクトの協力者（足した順。第62.19.1節）。 */
  partners(tenantId: string, projectId: string): Promise<ProjectPartner[]>;
  getPartner(tenantId: string, id: string): Promise<ProjectPartner | null>;
  /** 人事の台帳に結んだ協力者（すべてのプロジェクト。`hrEmployeeId` を渡せば、その人だけ）。 */
  hrPartners(tenantId: string, hrEmployeeId?: string): Promise<ProjectPartner[]>;
  createPartner(tenantId: string, p: NewProjectPartner): Promise<string>;
  updatePartner(tenantId: string, id: string, patch: ProjectPartnerPatch): Promise<void>;
  /** 協力者を消す（担当だった作業は、担当が空になる）。 */
  deletePartner(tenantId: string, id: string): Promise<void>;
  /** 問い合わせを送ったことを残す（第62.19.2節）。 */
  addPartnerMail(tenantId: string, m: NewProjectPartnerMail): Promise<string>;
  /** 協力者への問い合わせ（新しい順。`partnerId` を渡せば、その人だけ）。 */
  partnerMails(tenantId: string, q: { partnerId?: string; open?: boolean }): Promise<ProjectPartnerMail[]>;
  updatePartnerMail(tenantId: string, id: string, patch: Partial<Pick<ProjectPartnerMail, 'readUntil' | 'closed'>>): Promise<void>;
}

const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null);
const dayOf = (v: unknown): string | null => {
  if (v instanceof Date) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
  return typeof v === 'string' ? v.slice(0, 10) : null;
};

function projectOf(r: Record<string, unknown>): Project {
  return {
    id: String(r['id']), name: String(r['name']), purpose: String(r['purpose'] ?? ''), doneWhen: (r['done_when'] as string[]) ?? [],
    dueOn: dayOf(r['due_on']), priorities: String(r['priorities'] ?? ''), ownerId: String(r['owner_id']),
    status: r['status'] as ProjectStatus, visibility: r['visibility'] as Project['visibility'], meetingKeys: (r['meeting_keys'] as string[]) ?? [],
    summary: String(r['summary'] ?? ''), summaryAt: iso(r['summary_at']), weeklyOff: !!r['weekly_off'], chatSpace: String(r['chat_space'] ?? ''),
    weeklyOn: dayOf(r['weekly_on']), weeklyProgress: r['weekly_progress'] === null || r['weekly_progress'] === undefined ? null : Number(r['weekly_progress']),
    retroAt: iso(r['retro_at']), lessonId: (r['lesson_id'] as string | null) ?? null,
    sourceKind: (String(r['source_kind'] ?? '') as Project['sourceKind']), sourceId: String(r['source_id'] ?? ''), sourceTitle: String(r['source_title'] ?? ''),
    consultId: (r['consult_id'] as string | null) ?? null, consultDone: !!r['consult_done'], createdBy: String(r['created_by']),
    createdAt: iso(r['created_at'])!, updatedAt: iso(r['updated_at'])!,
  };
}

function taskOf(r: Record<string, unknown>): ProjectTask {
  return {
    id: String(r['id']), projectId: String(r['project_id']), parentId: (r['parent_id'] as string | null) ?? null,
    kind: r['kind'] as ProjectTask['kind'], title: String(r['title']), detail: String(r['detail'] ?? ''), assigneeId: String(r['assignee_id'] ?? ''), partnerId: String(r['partner_id'] ?? ''),
    startOn: dayOf(r['start_on']), startByPerson: !!r['start_by_person'], dueOn: dayOf(r['due_on']), dueByPerson: !!r['due_by_person'],
    estimateDays: Number(r['estimate_days'] ?? 1), estimated: !!r['estimated'], status: r['status'] as ProjectTask['status'],
    blockedReason: String(r['blocked_reason'] ?? ''), remainingDays: r['remaining_days'] === null || r['remaining_days'] === undefined ? null : Number(r['remaining_days']),
    doneAt: iso(r['done_at']), movedAt: iso(r['moved_at'])!, toldAt: iso(r['told_at']), sort: Number(r['sort'] ?? 0), origin: r['origin'] as ProjectTask['origin'],
    createdAt: iso(r['created_at'])!, updatedAt: iso(r['updated_at'])!,
  };
}

function partnerOf(r: Record<string, unknown>): ProjectPartner {
  return {
    id: String(r['id']), projectId: String(r['project_id']), name: String(r['name']), company: String(r['company'] ?? ''), email: String(r['email'] ?? ''),
    cardId: (r['card_id'] as string | null) ?? null, hrEmployeeId: (r['hr_employee_id'] as string | null) ?? null, contactId: String(r['contact_id'] ?? ''),
    leftToldAt: iso(r['left_told_at']), createdBy: String(r['created_by']), createdAt: iso(r['created_at'])!, updatedAt: iso(r['updated_at'])!,
  };
}

function partnerMailOf(r: Record<string, unknown>): ProjectPartnerMail {
  return {
    id: String(r['id']), projectId: String(r['project_id']), partnerId: String(r['partner_id']), senderId: String(r['sender_id']), subject: String(r['subject'] ?? ''),
    threadId: (r['thread_id'] as string | null) ?? null, taskIds: (r['task_ids'] as string[]) ?? [], sentAt: iso(r['sent_at'])!, readUntil: iso(r['read_until']), closed: !!r['closed'],
  };
}

const PARTNER_COLUMNS: Record<keyof ProjectPartnerPatch, string> = {
  name: 'name', company: 'company', email: 'email', cardId: 'card_id', hrEmployeeId: 'hr_employee_id', contactId: 'contact_id', leftToldAt: 'left_told_at',
};

function refOf(r: Record<string, unknown>): ProjectTaskRef {
  return {
    id: String(r['id']), projectId: String(r['project_id']), taskId: String(r['task_id']), kind: String(r['kind']), refId: String(r['ref_id']),
    url: String(r['url']), title: String(r['title'] ?? ''), createdBy: String(r['created_by']), createdAt: iso(r['created_at'])!, seenAt: iso(r['seen_at'])!,
  };
}

function eventOf(r: Record<string, unknown>): ProjectEvent {
  return {
    id: String(r['id']), projectId: String(r['project_id']), taskId: (r['task_id'] as string | null) ?? null,
    kind: r['kind'] as ProjectEvent['kind'], text: String(r['text']), userId: String(r['user_id']), at: iso(r['at'])!,
  };
}

function alertOf(r: Record<string, unknown>): ProjectAlert {
  return {
    id: String(r['id']), projectId: String(r['project_id']), taskId: String(r['task_id']), kind: r['kind'] as ProjectAlert['kind'],
    impact: r['impact'] as ProjectAlert['impact'], slipDays: Number(r['slip_days'] ?? 0), remedies: (r['remedies'] as string[]) ?? [],
    askedAt: iso(r['asked_at']), escalatedAt: iso(r['escalated_at']), createdAt: iso(r['created_at'])!, resolvedAt: iso(r['resolved_at']),
  };
}

/** 列の名前（作業の直しで使う）。 */
const TASK_COLUMNS: Record<keyof ProjectTaskPatch, string> = {
  parentId: 'parent_id', kind: 'kind', title: 'title', detail: 'detail', assigneeId: 'assignee_id', partnerId: 'partner_id', startOn: 'start_on', startByPerson: 'start_by_person',
  dueOn: 'due_on', dueByPerson: 'due_by_person', estimateDays: 'estimate_days', estimated: 'estimated', status: 'status', blockedReason: 'blocked_reason',
  remainingDays: 'remaining_days', doneAt: 'done_at', movedAt: 'moved_at', toldAt: 'told_at', sort: 'sort', origin: 'origin',
};

const PROJECT_COLUMNS: Record<keyof ProjectPatch, string> = {
  name: 'name', purpose: 'purpose', doneWhen: 'done_when', dueOn: 'due_on', priorities: 'priorities', ownerId: 'owner_id', status: 'status',
  visibility: 'visibility', meetingKeys: 'meeting_keys', summary: 'summary', summaryAt: 'summary_at',
  weeklyOff: 'weekly_off', chatSpace: 'chat_space', weeklyOn: 'weekly_on', weeklyProgress: 'weekly_progress', retroAt: 'retro_at', lessonId: 'lesson_id',
  sourceKind: 'source_kind', sourceId: 'source_id', sourceTitle: 'source_title', consultId: 'consult_id', consultDone: 'consult_done',
};

/** PostgreSQL の置き場。会社ごとに `app.tenant_id` を入れて行単位の制限を効かせる。 */
export class PostgresProjectStore implements ProjectStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 4, name: 'projects' });
  }

  /** つなぎを閉じる（テストの後片付け）。 */
  async close(): Promise<void> { await this.pool.end(); }

  private async tx<T>(tenantId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    try {
      await c.query('begin');
      await c.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const r = await fn(c);
      await c.query('commit');
      return r;
    } catch (err) {
      await c.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }

  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<T[]> {
    return this.tx(tenantId, async (c) => (await c.query<T>(text, params)).rows);
  }

  async listProjects(tenantId: string, q: { statuses?: ProjectStatus[] } = {}): Promise<Project[]> {
    const rows = q.statuses?.length
      ? await this.q(tenantId, `select * from projects where tenant_id = $1 and status = any($2) order by updated_at desc limit 2000`, [tenantId, q.statuses])
      : await this.q(tenantId, `select * from projects where tenant_id = $1 order by updated_at desc limit 2000`, [tenantId]);
    return rows.map(projectOf);
  }

  async getProject(tenantId: string, id: string): Promise<Project | null> {
    const [r] = await this.q(tenantId, `select * from projects where tenant_id = $1 and id = $2`, [tenantId, id]);
    return r ? projectOf(r) : null;
  }

  async createProject(tenantId: string, p: NewProject): Promise<string> {
    const id = `prj-${randomUUID()}`;
    await this.q(tenantId,
      `insert into projects (id, tenant_id, name, purpose, done_when, due_on, priorities, owner_id, status, visibility, meeting_keys, created_by, source_kind, source_id, source_title)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [id, tenantId, p.name, p.purpose, p.doneWhen, p.dueOn, p.priorities, p.ownerId, p.status, p.visibility, p.meetingKeys, p.createdBy,
        p.sourceKind ?? '', (p.sourceId ?? '').slice(0, 200), (p.sourceTitle ?? '').slice(0, 300)]);
    return id;
  }

  async updateProject(tenantId: string, id: string, patch: ProjectPatch): Promise<void> {
    const keys = Object.keys(patch) as (keyof ProjectPatch)[];
    if (!keys.length) return;
    const sets = keys.map((k, i) => `${PROJECT_COLUMNS[k]} = $${i + 3}`);
    await this.q(tenantId, `update projects set ${sets.join(', ')}, updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, id, ...keys.map((k) => patch[k])]);
  }

  async deleteProject(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `delete from projects where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async members(tenantId: string, projectId: string): Promise<ProjectMember[]> {
    const rows = await this.q(tenantId, `select * from project_members where tenant_id = $1 and project_id = $2 order by role desc, created_at`, [tenantId, projectId]);
    return rows.map((r) => ({ projectId: String(r['project_id']), userId: String(r['user_id']), role: r['role'] as ProjectRole, note: String(r['note'] ?? '') }));
  }

  async projectsOf(tenantId: string, userId: string): Promise<string[]> {
    return (await this.q<{ project_id: string }>(tenantId, `select project_id from project_members where tenant_id = $1 and user_id = $2`, [tenantId, userId])).map((r) => r.project_id);
  }

  async setMember(tenantId: string, m: ProjectMember): Promise<void> {
    await this.q(tenantId,
      `insert into project_members (tenant_id, project_id, user_id, role, note) values ($1, $2, $3, $4, $5)
       on conflict (tenant_id, project_id, user_id) do update set role = excluded.role, note = case when excluded.note = '' then project_members.note else excluded.note end`,
      [tenantId, m.projectId, m.userId, m.role, m.note.slice(0, 200)]);
  }

  async removeMember(tenantId: string, projectId: string, userId: string): Promise<void> {
    await this.q(tenantId, `delete from project_members where tenant_id = $1 and project_id = $2 and user_id = $3`, [tenantId, projectId, userId]);
  }

  async tasks(tenantId: string, projectId: string): Promise<ProjectTask[]> {
    return (await this.q(tenantId, `select * from project_tasks where tenant_id = $1 and project_id = $2 order by sort, created_at`, [tenantId, projectId])).map(taskOf);
  }

  async getTask(tenantId: string, id: string): Promise<ProjectTask | null> {
    const [r] = await this.q(tenantId, `select * from project_tasks where tenant_id = $1 and id = $2`, [tenantId, id]);
    return r ? taskOf(r) : null;
  }

  async openTasksOf(tenantId: string, userId: string): Promise<ProjectTask[]> {
    return (await this.q(tenantId,
      `select t.* from project_tasks t join projects p on p.tenant_id = t.tenant_id and p.id = t.project_id
       where t.tenant_id = $1 and t.assignee_id = $2 and t.status <> 'done' and p.status in ('planning', 'active') order by t.due_on nulls last limit 1000`,
      [tenantId, userId])).map(taskOf);
  }

  async createTask(tenantId: string, t: NewProjectTask): Promise<string> {
    const id = `pjt-${randomUUID()}`;
    await this.q(tenantId,
      `insert into project_tasks (id, tenant_id, project_id, parent_id, kind, title, detail, assignee_id, start_on, start_by_person, due_on, due_by_person,
         estimate_days, estimated, status, blocked_reason, remaining_days, done_at, sort, origin, partner_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`,
      [id, tenantId, t.projectId, t.parentId, t.kind, t.title, t.detail, t.assigneeId, t.startOn, t.startByPerson, t.dueOn, t.dueByPerson,
        t.estimateDays, t.estimated, t.status, t.blockedReason, t.remainingDays, t.doneAt ?? null, t.sort, t.origin, t.partnerId ?? '']);
    return id;
  }

  async updateTask(tenantId: string, id: string, patch: ProjectTaskPatch): Promise<void> {
    const keys = Object.keys(patch) as (keyof ProjectTaskPatch)[];
    if (!keys.length) return;
    const sets = keys.map((k, i) => `${TASK_COLUMNS[k]} = $${i + 3}`);
    await this.q(tenantId, `update project_tasks set ${sets.join(', ')}, updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, id, ...keys.map((k) => patch[k])]);
  }

  async deleteTask(tenantId: string, id: string): Promise<void> {
    await this.tx(tenantId, async (c) => {
      await c.query(`update project_tasks set parent_id = null where tenant_id = $1 and parent_id = $2`, [tenantId, id]);
      await c.query(`delete from project_tasks where tenant_id = $1 and id = $2`, [tenantId, id]);
    });
  }

  async links(tenantId: string, projectId: string): Promise<ProjectLink[]> {
    return (await this.q<{ from_id: string; to_id: string }>(tenantId, `select from_id, to_id from project_links where tenant_id = $1 and project_id = $2`, [tenantId, projectId]))
      .map((r) => ({ fromId: r.from_id, toId: r.to_id }));
  }

  async addLink(tenantId: string, projectId: string, l: ProjectLink): Promise<void> {
    await this.q(tenantId, `insert into project_links (tenant_id, project_id, from_id, to_id) values ($1, $2, $3, $4) on conflict do nothing`, [tenantId, projectId, l.fromId, l.toId]);
  }

  async removeLink(tenantId: string, l: ProjectLink): Promise<void> {
    await this.q(tenantId, `delete from project_links where tenant_id = $1 and from_id = $2 and to_id = $3`, [tenantId, l.fromId, l.toId]);
  }

  async addEvent(tenantId: string, e: NewProjectEvent): Promise<boolean> {
    const rows = await this.q(tenantId,
      `insert into project_events (id, tenant_id, project_id, task_id, kind, text, user_id, at, source_id)
       values ($1, $2, $3, $4, $5, $6, $7, coalesce($8::timestamptz, now()), $9) on conflict do nothing returning id`,
      [`pje-${randomUUID()}`, tenantId, e.projectId, e.taskId, e.kind, e.text.slice(0, 4000), e.userId, e.at ?? null, (e.sourceId ?? '').slice(0, 300)]);
    return rows.length > 0;
  }

  async events(tenantId: string, projectId: string, limit = 300): Promise<ProjectEvent[]> {
    return (await this.q(tenantId, `select * from project_events where tenant_id = $1 and project_id = $2 order by at desc limit $3`, [tenantId, projectId, limit])).map(eventOf);
  }

  async hasSource(tenantId: string, projectId: string, sourceId: string): Promise<boolean> {
    return (await this.q(tenantId, `select 1 from project_events where tenant_id = $1 and project_id = $2 and source_id = $3`, [tenantId, projectId, sourceId])).length > 0;
  }

  async openAlerts(tenantId: string, projectId?: string): Promise<ProjectAlert[]> {
    const rows = projectId
      ? await this.q(tenantId, `select * from project_alerts where tenant_id = $1 and project_id = $2 and resolved_at is null order by created_at`, [tenantId, projectId])
      : await this.q(tenantId, `select * from project_alerts where tenant_id = $1 and resolved_at is null order by created_at limit 5000`, [tenantId]);
    return rows.map(alertOf);
  }

  async upsertAlert(tenantId: string, a: NewProjectAlert): Promise<{ id: string; created: boolean }> {
    return this.tx(tenantId, async (c) => {
      const found = await c.query<{ id: string }>(`select id from project_alerts where tenant_id = $1 and task_id = $2 and kind = $3 and resolved_at is null`, [tenantId, a.taskId, a.kind]);
      if (found.rows[0]) return { id: found.rows[0].id, created: false };
      const id = `pja-${randomUUID()}`;
      await c.query(`insert into project_alerts (id, tenant_id, project_id, task_id, kind, impact, slip_days, remedies) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, tenantId, a.projectId, a.taskId, a.kind, a.impact, a.slipDays, a.remedies]);
      return { id, created: true };
    });
  }

  async updateAlert(tenantId: string, id: string, patch: ProjectAlertPatch): Promise<void> {
    const cols: Record<keyof ProjectAlertPatch, string> = { impact: 'impact', slipDays: 'slip_days', remedies: 'remedies', askedAt: 'asked_at', escalatedAt: 'escalated_at', resolvedAt: 'resolved_at' };
    const keys = Object.keys(patch) as (keyof ProjectAlertPatch)[];
    if (!keys.length) return;
    await this.q(tenantId, `update project_alerts set ${keys.map((k, i) => `${cols[k]} = $${i + 3}`).join(', ')} where tenant_id = $1 and id = $2`, [tenantId, id, ...keys.map((k) => patch[k])]);
  }

  async markAsked(tenantId: string, userId: string, day: string): Promise<boolean> {
    return (await this.q(tenantId, `insert into project_asks (tenant_id, user_id, day) values ($1, $2, $3) on conflict do nothing returning user_id`, [tenantId, userId, day])).length > 0;
  }

  async addRef(tenantId: string, r: NewProjectTaskRef): Promise<{ id: string; created: boolean }> {
    const id = `pjr-${randomUUID()}`;
    const rows = await this.q<{ id: string }>(tenantId,
      `insert into project_task_refs (id, tenant_id, project_id, task_id, kind, ref_id, url, title, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (tenant_id, task_id, kind, ref_id) do nothing returning id`,
      [id, tenantId, r.projectId, r.taskId, r.kind, r.refId, r.url.slice(0, 2000), r.title.slice(0, 200), r.createdBy]);
    if (rows[0]) return { id: rows[0].id, created: true };
    const found = await this.q<{ id: string }>(tenantId, `select id from project_task_refs where tenant_id = $1 and task_id = $2 and kind = $3 and ref_id = $4`, [tenantId, r.taskId, r.kind, r.refId]);
    return { id: found[0]?.id ?? '', created: false };
  }

  async removeRef(tenantId: string, id: string): Promise<void> {
    await this.q(tenantId, `delete from project_task_refs where tenant_id = $1 and id = $2`, [tenantId, id]);
  }

  async refs(tenantId: string, projectId: string): Promise<ProjectTaskRef[]> {
    return (await this.q(tenantId, `select * from project_task_refs where tenant_id = $1 and project_id = $2 order by created_at`, [tenantId, projectId])).map(refOf);
  }

  async watchedRefs(tenantId: string): Promise<ProjectTaskRef[]> {
    return (await this.q(tenantId,
      `select r.* from project_task_refs r join projects p on p.id = r.project_id and p.tenant_id = r.tenant_id
        where r.tenant_id = $1 and r.kind <> 'google' and p.status in ('planning', 'active') order by r.seen_at limit 2000`, [tenantId])).map(refOf);
  }

  async setRefSeen(tenantId: string, id: string, at: string): Promise<void> {
    await this.q(tenantId, `update project_task_refs set seen_at = $3 where tenant_id = $1 and id = $2`, [tenantId, id, at]);
  }

  async calendarChoice(tenantId: string, userId: string): Promise<ProjectCalendarChoice> {
    const [r] = await this.q(tenantId, `select choice from project_calendar_prefs where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    return r ? (r['choice'] as 'yes' | 'no') : null;
  }

  async setCalendarChoice(tenantId: string, userId: string, choice: 'yes' | 'no'): Promise<void> {
    await this.q(tenantId,
      `insert into project_calendar_prefs (tenant_id, user_id, choice) values ($1, $2, $3)
       on conflict (tenant_id, user_id) do update set choice = excluded.choice, decided_at = now()`, [tenantId, userId, choice]);
  }

  async calendarUsers(tenantId: string): Promise<{ userId: string; choice: ProjectCalendarChoice }[]> {
    const rows = await this.q(tenantId,
      `select u.user_id, p.choice from (
         select user_id from project_calendar_prefs where tenant_id = $1 and choice = 'yes'
         union select distinct user_id from project_calendar_events where tenant_id = $1) u
       left join project_calendar_prefs p on p.tenant_id = $1 and p.user_id = u.user_id
       order by u.user_id limit 5000`, [tenantId]);
    return rows.map((r) => ({ userId: String(r['user_id']), choice: (r['choice'] as 'yes' | 'no' | null) ?? null }));
  }

  async calendarEvents(tenantId: string, userId: string): Promise<ProjectCalendarEvent[]> {
    return (await this.q(tenantId, `select * from project_calendar_events where tenant_id = $1 and user_id = $2 order by day limit 5000`, [tenantId, userId]))
      .map((r) => ({ itemId: String(r['item_id']), eventId: String(r['event_id']), day: dayOf(r['day'])!, title: String(r['title']) }));
  }

  async saveCalendarEvent(tenantId: string, userId: string, e: ProjectCalendarEvent): Promise<void> {
    await this.q(tenantId,
      `insert into project_calendar_events (tenant_id, user_id, item_id, event_id, day, title) values ($1, $2, $3, $4, $5, $6)
       on conflict (tenant_id, user_id, item_id) do update set event_id = excluded.event_id, day = excluded.day, title = excluded.title, updated_at = now()`,
      [tenantId, userId, e.itemId, e.eventId.slice(0, 300), e.day, e.title.slice(0, 300)]);
  }

  async removeCalendarEvent(tenantId: string, userId: string, itemId: string): Promise<void> {
    await this.q(tenantId, `delete from project_calendar_events where tenant_id = $1 and user_id = $2 and item_id = $3`, [tenantId, userId, itemId]);
  }

  async partners(tenantId: string, projectId: string): Promise<ProjectPartner[]> {
    return (await this.q(tenantId, `select * from project_partners where tenant_id = $1 and project_id = $2 order by created_at limit 200`, [tenantId, projectId])).map(partnerOf);
  }

  async getPartner(tenantId: string, id: string): Promise<ProjectPartner | null> {
    const [r] = await this.q(tenantId, `select * from project_partners where tenant_id = $1 and id = $2`, [tenantId, id]);
    return r ? partnerOf(r) : null;
  }

  async hrPartners(tenantId: string, hrEmployeeId?: string): Promise<ProjectPartner[]> {
    const rows = hrEmployeeId
      ? await this.q(tenantId, `select * from project_partners where tenant_id = $1 and hr_employee_id = $2 order by created_at limit 500`, [tenantId, hrEmployeeId])
      : await this.q(tenantId, `select * from project_partners where tenant_id = $1 and hr_employee_id is not null order by created_at limit 5000`, [tenantId]);
    return rows.map(partnerOf);
  }

  async createPartner(tenantId: string, p: NewProjectPartner): Promise<string> {
    const id = `pjp-${randomUUID()}`;
    await this.q(tenantId,
      `insert into project_partners (id, tenant_id, project_id, name, company, email, card_id, hr_employee_id, contact_id, created_by) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, tenantId, p.projectId, p.name.slice(0, 100), p.company.slice(0, 200), p.email.slice(0, 320), p.cardId, p.hrEmployeeId, p.contactId, p.createdBy]);
    return id;
  }

  async updatePartner(tenantId: string, id: string, patch: ProjectPartnerPatch): Promise<void> {
    const keys = Object.keys(patch) as (keyof ProjectPartnerPatch)[];
    if (!keys.length) return;
    const sets = keys.map((k, i) => `${PARTNER_COLUMNS[k]} = $${i + 3}`);
    await this.q(tenantId, `update project_partners set ${sets.join(', ')}, updated_at = now() where tenant_id = $1 and id = $2`, [tenantId, id, ...keys.map((k) => patch[k])]);
  }

  async deletePartner(tenantId: string, id: string): Promise<void> {
    await this.tx(tenantId, async (c) => {
      await c.query(`update project_tasks set partner_id = '', updated_at = now() where tenant_id = $1 and partner_id = $2`, [tenantId, id]);
      await c.query(`delete from project_partners where tenant_id = $1 and id = $2`, [tenantId, id]);
    });
  }

  async addPartnerMail(tenantId: string, m: NewProjectPartnerMail): Promise<string> {
    const id = `pjm-${randomUUID()}`;
    await this.q(tenantId,
      `insert into project_partner_mails (id, tenant_id, project_id, partner_id, sender_id, subject, thread_id, task_ids, sent_at) values ($1, $2, $3, $4, $5, $6, $7, $8, coalesce($9::timestamptz, now()))`,
      [id, tenantId, m.projectId, m.partnerId, m.senderId, m.subject.slice(0, 300), m.threadId ? m.threadId.slice(0, 300) : null, m.taskIds, m.sentAt ?? null]);
    return id;
  }

  async partnerMails(tenantId: string, q: { partnerId?: string; open?: boolean }): Promise<ProjectPartnerMail[]> {
    const where = ['tenant_id = $1'];
    const params: unknown[] = [tenantId];
    if (q.partnerId) { params.push(q.partnerId); where.push(`partner_id = $${params.length}`); }
    if (q.open) where.push('closed = false');
    return (await this.q(tenantId, `select * from project_partner_mails where ${where.join(' and ')} order by sent_at desc limit 500`, params)).map(partnerMailOf);
  }

  async updatePartnerMail(tenantId: string, id: string, patch: Partial<Pick<ProjectPartnerMail, 'readUntil' | 'closed'>>): Promise<void> {
    if (patch.readUntil !== undefined) await this.q(tenantId, `update project_partner_mails set read_until = $3 where tenant_id = $1 and id = $2`, [tenantId, id, patch.readUntil]);
    if (patch.closed !== undefined) await this.q(tenantId, `update project_partner_mails set closed = $3 where tenant_id = $1 and id = $2`, [tenantId, id, patch.closed]);
  }
}

/** テスト用のメモリの置き場。 */
export class MemoryProjectStore implements ProjectStore {
  readonly projects = new Map<string, Project & { tenantId: string }>();
  readonly memberRows: (ProjectMember & { tenantId: string })[] = [];
  readonly taskRows = new Map<string, ProjectTask & { tenantId: string }>();
  readonly linkRows: (ProjectLink & { tenantId: string; projectId: string })[] = [];
  readonly eventRows: (ProjectEvent & { tenantId: string; sourceId: string })[] = [];
  readonly alertRows = new Map<string, ProjectAlert & { tenantId: string }>();
  readonly asks = new Set<string>();
  readonly refRows = new Map<string, ProjectTaskRef & { tenantId: string }>();
  private seq = 0;
  private readonly clock: () => Date;

  /** @param clock 今の時刻（テストで処理と同じ時計にそろえる） */
  constructor(clock: () => Date = () => new Date()) {
    this.clock = clock;
  }

  private now() { return this.clock().toISOString(); }
  private id(prefix: string) { this.seq += 1; return `${prefix}-${this.seq}`; }

  async listProjects(tenantId: string, q: { statuses?: ProjectStatus[] } = {}): Promise<Project[]> {
    return [...this.projects.values()].filter((p) => p.tenantId === tenantId && (!q.statuses?.length || q.statuses.includes(p.status)))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(({ tenantId: _t, ...p }) => p);
  }

  async getProject(tenantId: string, id: string): Promise<Project | null> {
    const p = this.projects.get(id);
    if (!p || p.tenantId !== tenantId) return null;
    const { tenantId: _t, ...rest } = p;
    return rest;
  }

  async createProject(tenantId: string, p: NewProject): Promise<string> {
    const id = this.id('prj');
    this.projects.set(id, {
      summary: '', summaryAt: null, weeklyOff: false, chatSpace: '', weeklyOn: null, weeklyProgress: null, retroAt: null, lessonId: null,
      sourceKind: '', sourceId: '', sourceTitle: '', consultId: null, consultDone: false, ...p, id, tenantId,
      createdAt: this.now(), updatedAt: this.now(),
    });
    return id;
  }

  async updateProject(tenantId: string, id: string, patch: ProjectPatch): Promise<void> {
    const p = this.projects.get(id);
    if (p && p.tenantId === tenantId) this.projects.set(id, { ...p, ...patch, updatedAt: this.now() });
  }

  async deleteProject(tenantId: string, id: string): Promise<void> {
    if (this.projects.get(id)?.tenantId !== tenantId) return;
    this.projects.delete(id);
    for (const [k, t] of this.taskRows) if (t.projectId === id) this.taskRows.delete(k);
  }

  async members(tenantId: string, projectId: string): Promise<ProjectMember[]> {
    return this.memberRows.filter((m) => m.tenantId === tenantId && m.projectId === projectId)
      .sort((a, b) => (a.role === b.role ? 0 : a.role === 'owner' ? -1 : 1)).map(({ tenantId: _t, ...m }) => m);
  }

  async projectsOf(tenantId: string, userId: string): Promise<string[]> {
    return this.memberRows.filter((m) => m.tenantId === tenantId && m.userId === userId).map((m) => m.projectId);
  }

  async setMember(tenantId: string, m: ProjectMember): Promise<void> {
    const i = this.memberRows.findIndex((x) => x.tenantId === tenantId && x.projectId === m.projectId && x.userId === m.userId);
    if (i >= 0) this.memberRows[i] = { ...this.memberRows[i]!, role: m.role, note: m.note || this.memberRows[i]!.note };
    else this.memberRows.push({ ...m, tenantId });
  }

  async removeMember(tenantId: string, projectId: string, userId: string): Promise<void> {
    const i = this.memberRows.findIndex((x) => x.tenantId === tenantId && x.projectId === projectId && x.userId === userId);
    if (i >= 0) this.memberRows.splice(i, 1);
  }

  async tasks(tenantId: string, projectId: string): Promise<ProjectTask[]> {
    return [...this.taskRows.values()].filter((t) => t.tenantId === tenantId && t.projectId === projectId)
      .sort((a, b) => a.sort - b.sort || a.createdAt.localeCompare(b.createdAt)).map(({ tenantId: _t, ...t }) => t);
  }

  async getTask(tenantId: string, id: string): Promise<ProjectTask | null> {
    const t = this.taskRows.get(id);
    if (!t || t.tenantId !== tenantId) return null;
    const { tenantId: _t, ...rest } = t;
    return rest;
  }

  async openTasksOf(tenantId: string, userId: string): Promise<ProjectTask[]> {
    return [...this.taskRows.values()].filter((t) => {
      const p = this.projects.get(t.projectId);
      return t.tenantId === tenantId && t.assigneeId === userId && t.status !== 'done' && p && (p.status === 'active' || p.status === 'planning');
    }).map(({ tenantId: _t, ...t }) => t);
  }

  async createTask(tenantId: string, t: NewProjectTask): Promise<string> {
    const id = this.id('pjt');
    this.taskRows.set(id, { ...t, partnerId: t.partnerId ?? '', doneAt: t.doneAt ?? null, toldAt: null, id, tenantId, movedAt: this.now(), createdAt: this.now(), updatedAt: this.now() });
    return id;
  }

  async updateTask(tenantId: string, id: string, patch: ProjectTaskPatch): Promise<void> {
    const t = this.taskRows.get(id);
    if (t && t.tenantId === tenantId) this.taskRows.set(id, { ...t, ...patch, updatedAt: this.now() });
  }

  async deleteTask(tenantId: string, id: string): Promise<void> {
    if (this.taskRows.get(id)?.tenantId !== tenantId) return;
    this.taskRows.delete(id);
    for (const t of this.taskRows.values()) if (t.parentId === id) t.parentId = null;
    for (let i = this.linkRows.length - 1; i >= 0; i--) if (this.linkRows[i]!.fromId === id || this.linkRows[i]!.toId === id) this.linkRows.splice(i, 1);
  }

  async links(tenantId: string, projectId: string): Promise<ProjectLink[]> {
    return this.linkRows.filter((l) => l.tenantId === tenantId && l.projectId === projectId).map((l) => ({ fromId: l.fromId, toId: l.toId }));
  }

  async addLink(tenantId: string, projectId: string, l: ProjectLink): Promise<void> {
    if (!this.linkRows.some((x) => x.tenantId === tenantId && x.fromId === l.fromId && x.toId === l.toId)) this.linkRows.push({ ...l, tenantId, projectId });
  }

  async removeLink(tenantId: string, l: ProjectLink): Promise<void> {
    const i = this.linkRows.findIndex((x) => x.tenantId === tenantId && x.fromId === l.fromId && x.toId === l.toId);
    if (i >= 0) this.linkRows.splice(i, 1);
  }

  async addEvent(tenantId: string, e: NewProjectEvent): Promise<boolean> {
    const sourceId = e.sourceId ?? '';
    if (sourceId && this.eventRows.some((x) => x.tenantId === tenantId && x.projectId === e.projectId && x.sourceId === sourceId)) return false;
    const { sourceId: _s, at, ...rest } = e;
    this.eventRows.push({ ...rest, id: this.id('pje'), at: at ?? this.now(), tenantId, sourceId });
    return true;
  }

  async events(tenantId: string, projectId: string, limit = 300): Promise<ProjectEvent[]> {
    return this.eventRows.filter((e) => e.tenantId === tenantId && e.projectId === projectId).sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit)
      .map(({ tenantId: _t, sourceId: _s, ...e }) => e);
  }

  async hasSource(tenantId: string, projectId: string, sourceId: string): Promise<boolean> {
    return this.eventRows.some((e) => e.tenantId === tenantId && e.projectId === projectId && e.sourceId === sourceId);
  }

  async openAlerts(tenantId: string, projectId?: string): Promise<ProjectAlert[]> {
    return [...this.alertRows.values()].filter((a) => a.tenantId === tenantId && !a.resolvedAt && (!projectId || a.projectId === projectId)).map(({ tenantId: _t, ...a }) => a);
  }

  async upsertAlert(tenantId: string, a: NewProjectAlert): Promise<{ id: string; created: boolean }> {
    const found = [...this.alertRows.values()].find((x) => x.tenantId === tenantId && x.taskId === a.taskId && x.kind === a.kind && !x.resolvedAt);
    if (found) return { id: found.id, created: false };
    const id = this.id('pja');
    this.alertRows.set(id, { ...a, id, tenantId, askedAt: null, escalatedAt: null, createdAt: this.now(), resolvedAt: null });
    return { id, created: true };
  }

  async updateAlert(tenantId: string, id: string, patch: ProjectAlertPatch): Promise<void> {
    const a = this.alertRows.get(id);
    if (a && a.tenantId === tenantId) this.alertRows.set(id, { ...a, ...patch });
  }

  async markAsked(tenantId: string, userId: string, day: string): Promise<boolean> {
    const k = `${tenantId}|${userId}|${day}`;
    if (this.asks.has(k)) return false;
    this.asks.add(k);
    return true;
  }

  async addRef(tenantId: string, r: NewProjectTaskRef): Promise<{ id: string; created: boolean }> {
    const found = [...this.refRows.values()].find((x) => x.tenantId === tenantId && x.taskId === r.taskId && x.kind === r.kind && x.refId === r.refId);
    if (found) return { id: found.id, created: false };
    const id = this.id('pjr');
    this.refRows.set(id, { ...r, id, tenantId, createdAt: this.now(), seenAt: this.now() });
    return { id, created: true };
  }

  async removeRef(tenantId: string, id: string): Promise<void> {
    if (this.refRows.get(id)?.tenantId === tenantId) this.refRows.delete(id);
  }

  async refs(tenantId: string, projectId: string): Promise<ProjectTaskRef[]> {
    return [...this.refRows.values()].filter((r) => r.tenantId === tenantId && r.projectId === projectId && this.taskRows.has(r.taskId))
      .map(({ tenantId: _t, ...r }) => r);
  }

  async watchedRefs(tenantId: string): Promise<ProjectTaskRef[]> {
    return [...this.refRows.values()].filter((r) => {
      const p = this.projects.get(r.projectId);
      return r.tenantId === tenantId && r.kind !== 'google' && this.taskRows.has(r.taskId) && !!p && (p.status === 'active' || p.status === 'planning');
    }).map(({ tenantId: _t, ...r }) => r);
  }

  async setRefSeen(tenantId: string, id: string, at: string): Promise<void> {
    const r = this.refRows.get(id);
    if (r && r.tenantId === tenantId) this.refRows.set(id, { ...r, seenAt: at });
  }

  /** 答え（会社と人の鍵）と、入れた予定（会社と人と作業の鍵）。 */
  readonly calendarPrefs = new Map<string, 'yes' | 'no'>();
  readonly calendarRows = new Map<string, ProjectCalendarEvent & { tenantId: string; userId: string }>();

  async calendarChoice(tenantId: string, userId: string): Promise<ProjectCalendarChoice> {
    return this.calendarPrefs.get(`${tenantId}|${userId}`) ?? null;
  }

  async setCalendarChoice(tenantId: string, userId: string, choice: 'yes' | 'no'): Promise<void> {
    this.calendarPrefs.set(`${tenantId}|${userId}`, choice);
  }

  async calendarUsers(tenantId: string): Promise<{ userId: string; choice: ProjectCalendarChoice }[]> {
    const ids = new Set<string>();
    for (const [k, v] of this.calendarPrefs) if (k.startsWith(`${tenantId}|`) && v === 'yes') ids.add(k.slice(tenantId.length + 1));
    for (const r of this.calendarRows.values()) if (r.tenantId === tenantId) ids.add(r.userId);
    return [...ids].sort().map((userId) => ({ userId, choice: this.calendarPrefs.get(`${tenantId}|${userId}`) ?? null }));
  }

  async calendarEvents(tenantId: string, userId: string): Promise<ProjectCalendarEvent[]> {
    return [...this.calendarRows.values()].filter((r) => r.tenantId === tenantId && r.userId === userId)
      .map(({ tenantId: _t, userId: _u, ...r }) => r).sort((a, b) => a.day.localeCompare(b.day));
  }

  async saveCalendarEvent(tenantId: string, userId: string, e: ProjectCalendarEvent): Promise<void> {
    this.calendarRows.set(`${tenantId}|${userId}|${e.itemId}`, { ...e, tenantId, userId });
  }

  async removeCalendarEvent(tenantId: string, userId: string, itemId: string): Promise<void> {
    this.calendarRows.delete(`${tenantId}|${userId}|${itemId}`);
  }

  readonly partnerRows = new Map<string, ProjectPartner & { tenantId: string }>();
  readonly partnerMailRows = new Map<string, ProjectPartnerMail & { tenantId: string }>();

  async partners(tenantId: string, projectId: string): Promise<ProjectPartner[]> {
    return [...this.partnerRows.values()].filter((p) => p.tenantId === tenantId && p.projectId === projectId && this.projects.has(p.projectId))
      .map(({ tenantId: _t, ...p }) => p);
  }

  async getPartner(tenantId: string, id: string): Promise<ProjectPartner | null> {
    const p = this.partnerRows.get(id);
    if (!p || p.tenantId !== tenantId || !this.projects.has(p.projectId)) return null;
    const { tenantId: _t, ...rest } = p;
    return rest;
  }

  async hrPartners(tenantId: string, hrEmployeeId?: string): Promise<ProjectPartner[]> {
    return [...this.partnerRows.values()].filter((p) => p.tenantId === tenantId && p.hrEmployeeId && (!hrEmployeeId || p.hrEmployeeId === hrEmployeeId) && this.projects.has(p.projectId))
      .map(({ tenantId: _t, ...p }) => p);
  }

  async createPartner(tenantId: string, p: NewProjectPartner): Promise<string> {
    const id = this.id('pjp');
    this.partnerRows.set(id, { ...p, id, tenantId, leftToldAt: null, createdAt: this.now(), updatedAt: this.now() });
    return id;
  }

  async updatePartner(tenantId: string, id: string, patch: ProjectPartnerPatch): Promise<void> {
    const p = this.partnerRows.get(id);
    if (p && p.tenantId === tenantId) this.partnerRows.set(id, { ...p, ...patch, updatedAt: this.now() });
  }

  async deletePartner(tenantId: string, id: string): Promise<void> {
    if (this.partnerRows.get(id)?.tenantId !== tenantId) return;
    for (const [k, t] of this.taskRows) if (t.tenantId === tenantId && t.partnerId === id) this.taskRows.set(k, { ...t, partnerId: '' });
    this.partnerRows.delete(id);
  }

  async addPartnerMail(tenantId: string, m: NewProjectPartnerMail): Promise<string> {
    const id = this.id('pjm');
    this.partnerMailRows.set(id, { ...m, sentAt: m.sentAt ?? this.now(), id, tenantId, readUntil: null, closed: false });
    return id;
  }

  async partnerMails(tenantId: string, q: { partnerId?: string; open?: boolean }): Promise<ProjectPartnerMail[]> {
    return [...this.partnerMailRows.values()].filter((m) => m.tenantId === tenantId && (!q.partnerId || m.partnerId === q.partnerId) && (!q.open || !m.closed) && this.partnerRows.has(m.partnerId))
      .sort((a, b) => b.sentAt.localeCompare(a.sentAt)).map(({ tenantId: _t, ...m }) => m);
  }

  async updatePartnerMail(tenantId: string, id: string, patch: Partial<Pick<ProjectPartnerMail, 'readUntil' | 'closed'>>): Promise<void> {
    const m = this.partnerMailRows.get(id);
    if (m && m.tenantId === tenantId) this.partnerMailRows.set(id, { ...m, ...patch });
  }
}
