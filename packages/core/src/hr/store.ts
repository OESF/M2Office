/**
 * @file 人事の台帳の置き場（仕様書 第30.24節）。従業員・雇用条件の履歴・入退社の手続きを PostgreSQL に持つ。
 *
 * すべての問い合わせを会社（テナント）を設定したトランザクションで行い、行の絞り込み（RLS）を効かせる（不変則 I-2）。
 * 雇用条件は足すだけで書き換えない（履歴）。台帳は消さない（法定の保存の期間。Q-134）。
 */

import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createPool } from '../repository/pool.js';
import { HR_STOP_LOGIN, isHrSchedule, type HrEmployee, type HrTask, type HrTerms } from '@m2office/shared';

/** 従業員を保存するときの値（ID と更新の日時は置き場が持つ）。 */
export type EmployeeRecord = Omit<HrEmployee, 'updatedAt'>;
/** 雇用条件を足すときの値。 */
export type TermsRecord = Omit<HrTerms, 'createdAt'> & { createdBy: string };

/** 人事の台帳の置き場。 */
export interface HrStore {
  listEmployees(tenantId: string): Promise<HrEmployee[]>;
  getEmployee(tenantId: string, id: string): Promise<HrEmployee | null>;
  findEmployeeByCode(tenantId: string, code: string): Promise<HrEmployee | null>;
  findEmployeeByUser(tenantId: string, userId: string): Promise<HrEmployee | null>;
  insertEmployee(tenantId: string, e: EmployeeRecord, by: string): Promise<void>;
  updateEmployee(tenantId: string, e: EmployeeRecord, by: string): Promise<void>;
  addTerms(tenantId: string, t: TermsRecord): Promise<void>;
  /** 雇用条件の履歴（新しい順）。 */
  listTerms(tenantId: string, employeeId: string): Promise<HrTerms[]>;
  /** 従業員ごとのいまの雇用条件（適用日が今日以前で最も新しいもの。無ければ最も古いもの）。 */
  currentTerms(tenantId: string, today: string): Promise<Map<string, HrTerms>>;
  /** 手続きを作るか、済んでいなければ期限と名前を直す（同じ従業員・同じ手続きは 1 つ）。 */
  upsertTask(tenantId: string, t: Omit<HrTask, 'doneAt' | 'doneBy' | 'employeeName'>): Promise<void>;
  listTasks(tenantId: string, q: { employeeId?: string; openOnly?: boolean }): Promise<HrTask[]>;
  /** 労務カレンダーの知らせを送ったことを残す（初めてなら `true`）。 */
  markCalendarAlert(tenantId: string, key: string): Promise<boolean>;
  setTaskDone(tenantId: string, id: string, done: boolean, by: string): Promise<HrTask | null>;
  getTask(tenantId: string, id: string): Promise<HrTask | null>;
  /** 「M2Office の利用を止める」を作るか、止める日を直す（第11.14.1節）。`dueOn` が空なら自動では止めない。 */
  planStopLogin(tenantId: string, employeeId: string, dueOn: string | null): Promise<void>;
  /** 「止めない」を選ぶ・取り消す。取り消すときは、止める日を `dueOn` にする。 */
  skipStopLogin(tenantId: string, id: string, skip: boolean, dueOn: string | null, by: string): Promise<HrTask | null>;
  /** 止める日が来た、済んでいない「M2Office の利用を止める」。 */
  dueStopLogins(tenantId: string, today: string): Promise<{ taskId: string; employeeId: string; userId: string }[]>;
  /** 顔写真（1 人 1 枚。無ければ `null`）。 */
  getPhoto(tenantId: string, employeeId: string): Promise<HrPhoto | null>;
  /** 顔写真を入れる（前の写真は残さない）。 */
  setPhoto(tenantId: string, employeeId: string, photo: Omit<HrPhoto, 'updatedAt'>, by: string): Promise<void>;
  /** 顔写真を外す（外したら `true`）。 */
  deletePhoto(tenantId: string, employeeId: string): Promise<boolean>;
}

/** 従業員の顔写真（仕様書 第30.5.4節）。 */
export interface HrPhoto {
  mime: 'image/png' | 'image/jpeg';
  bytes: Uint8Array;
  updatedAt: string;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ''));
/** date の列を YYYY-MM-DD にする（pg は日付を Date にするため、時差でずれないよう文字で受け取る）。 */
const day = (v: unknown): string | null => (v === null || v === undefined ? null : String(v).slice(0, 10));
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

interface EmployeeRow {
  id: string; code: string; name: string; kana: string; birth_date: unknown; gender: HrEmployee['gender']; address: string;
  phone: string; email: string; hired_on: unknown; left_on: unknown; leave_reason: string; employment: HrEmployee['employment'];
  category: HrEmployee['category']; department: string; title: string; user_id: string | null; status: HrEmployee['status'];
  note: string; updated_at: unknown; photo_at: unknown; call_name: string | null;
}

const EMPLOYEE_SELECT = `select id, code, name, kana, birth_date::text, gender, address, phone, email, hired_on::text, left_on::text,
  leave_reason, employment, category, department, title, user_id, status, note, updated_at, call_name,
  (select p.updated_at from hr_employee_photos p where p.employee_id = hr_employees.id) as photo_at from hr_employees`;

const toEmployee = (r: EmployeeRow): HrEmployee => ({
  id: r.id, code: r.code, name: r.name, kana: r.kana, birthDate: day(r.birth_date), gender: r.gender, address: r.address,
  phone: r.phone, email: r.email, hiredOn: day(r.hired_on), leftOn: day(r.left_on), leaveReason: r.leave_reason,
  employment: r.employment, category: r.category, department: r.department, title: r.title, userId: r.user_id,
  status: r.status, note: r.note, callName: r.call_name ?? '', updatedAt: iso(r.updated_at), photoAt: r.photo_at ? iso(r.photo_at) : null,
});

interface TermsRow {
  id: string; employee_id: string; effective_on: unknown; contract_start: unknown; contract_end: unknown; renewal: string; renewal_limit: string;
  probation_until: unknown; weekly_hours: unknown; weekly_days: unknown; start_time: string; end_time: string; break_minutes: unknown;
  wage_type: HrTerms['wageType']; wage_amount: unknown; allowances: HrTerms['allowances']; workplace: string; work: string;
  workplace_scope: string; work_scope: string; social_insurance: boolean; employment_insurance: boolean; created_at: unknown; schedule?: string;
}

const TERMS_SELECT = `select id, employee_id, effective_on::text, contract_start::text, contract_end::text, renewal, renewal_limit, probation_until::text,
  weekly_hours, weekly_days, start_time, end_time, break_minutes, wage_type, wage_amount, allowances, workplace, work,
  workplace_scope, work_scope, social_insurance, employment_insurance, created_at, schedule from hr_terms`;

const toTerms = (r: TermsRow): HrTerms => ({
  id: r.id, employeeId: r.employee_id, effectiveOn: day(r.effective_on)!, contractStart: day(r.contract_start),
  contractEnd: day(r.contract_end), renewal: r.renewal, renewalLimit: r.renewal_limit ?? '', probationUntil: day(r.probation_until), weeklyHours: num(r.weekly_hours),
  weeklyDays: num(r.weekly_days), startTime: r.start_time, endTime: r.end_time, breakMinutes: num(r.break_minutes),
  wageType: r.wage_type, wageAmount: num(r.wage_amount), allowances: Array.isArray(r.allowances) ? r.allowances : [],
  workplace: r.workplace, work: r.work, workplaceScope: r.workplace_scope, workScope: r.work_scope,
  socialInsurance: r.social_insurance, employmentInsurance: r.employment_insurance, schedule: isHrSchedule(r.schedule) ? r.schedule : 'fixed', createdAt: iso(r.created_at),
});

interface TaskRow {
  id: string; employee_id: string; employee_name?: string; kind: HrTask['kind']; code: string; title: string;
  due_on: unknown; done_at: unknown; done_by: string | null; skipped: boolean;
}

const toTask = (r: TaskRow): HrTask => ({
  id: r.id, employeeId: r.employee_id, ...(r.employee_name ? { employeeName: r.employee_name } : {}), kind: r.kind, code: r.code,
  title: r.title, dueOn: day(r.due_on), doneAt: r.done_at ? iso(r.done_at) : null, doneBy: r.done_by,
  ...(r.skipped ? { skipped: true } : {}),
});

/** PostgreSQL の人事の台帳の置き場。 */
export class PostgresHrStore implements HrStore {
  private readonly pool: pg.Pool;

  constructor(connectionString: string) {
    this.pool = createPool(connectionString, { max: 4, name: 'hr' });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  /** 会社を設定したトランザクションの中で問い合わせる。 */
  private async q<T extends pg.QueryResultRow>(tenantId: string, text: string, params: unknown[] = []): Promise<T[]> {
    const client = await this.pool.connect();
    try {
      await client.query('begin');
      await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
      const rows = (await client.query<T>(text, params as never[])).rows;
      await client.query('commit');
      return rows;
    } catch (err) {
      await client.query('rollback').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async listEmployees(tenantId: string): Promise<HrEmployee[]> {
    const rows = await this.q<EmployeeRow>(tenantId, `${EMPLOYEE_SELECT} where tenant_id = $1 order by status, nullif(kana, ''), name`, [tenantId]);
    return rows.map(toEmployee);
  }

  async getEmployee(tenantId: string, id: string): Promise<HrEmployee | null> {
    const rows = await this.q<EmployeeRow>(tenantId, `${EMPLOYEE_SELECT} where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ? toEmployee(rows[0]) : null;
  }

  async findEmployeeByCode(tenantId: string, code: string): Promise<HrEmployee | null> {
    const rows = await this.q<EmployeeRow>(tenantId, `${EMPLOYEE_SELECT} where tenant_id = $1 and code = $2 and code <> ''`, [tenantId, code]);
    return rows[0] ? toEmployee(rows[0]) : null;
  }

  async findEmployeeByUser(tenantId: string, userId: string): Promise<HrEmployee | null> {
    const rows = await this.q<EmployeeRow>(tenantId, `${EMPLOYEE_SELECT} where tenant_id = $1 and user_id = $2`, [tenantId, userId]);
    return rows[0] ? toEmployee(rows[0]) : null;
  }

  private values(tenantId: string, e: EmployeeRecord, by: string): unknown[] {
    return [e.id, tenantId, e.code, e.name, e.kana, e.birthDate, e.gender, e.address, e.phone, e.email, e.hiredOn, e.leftOn,
      e.leaveReason, e.employment, e.category, e.department, e.title, e.userId, e.status, e.note, by, e.callName ?? ''];
  }

  async insertEmployee(tenantId: string, e: EmployeeRecord, by: string): Promise<void> {
    await this.q(tenantId, `insert into hr_employees (id, tenant_id, code, name, kana, birth_date, gender, address, phone, email,
      hired_on, left_on, leave_reason, employment, category, department, title, user_id, status, note, updated_by, call_name)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`, this.values(tenantId, e, by));
  }

  async updateEmployee(tenantId: string, e: EmployeeRecord, by: string): Promise<void> {
    await this.q(tenantId, `update hr_employees set code=$3, name=$4, kana=$5, birth_date=$6, gender=$7, address=$8, phone=$9, email=$10,
      hired_on=$11, left_on=$12, leave_reason=$13, employment=$14, category=$15, department=$16, title=$17, user_id=$18, status=$19,
      note=$20, updated_by=$21, call_name=$22, updated_at=now() where id=$1 and tenant_id=$2`, this.values(tenantId, e, by));
  }

  async addTerms(tenantId: string, t: TermsRecord): Promise<void> {
    await this.q(tenantId, `insert into hr_terms (id, tenant_id, employee_id, effective_on, contract_start, contract_end, renewal,
      probation_until, weekly_hours, weekly_days, start_time, end_time, break_minutes, wage_type, wage_amount, allowances, workplace,
      work, workplace_scope, work_scope, social_insurance, employment_insurance, created_by, renewal_limit, schedule)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
    [t.id, tenantId, t.employeeId, t.effectiveOn, t.contractStart, t.contractEnd, t.renewal, t.probationUntil, t.weeklyHours,
      t.weeklyDays, t.startTime, t.endTime, t.breakMinutes, t.wageType, t.wageAmount, JSON.stringify(t.allowances), t.workplace,
      t.work, t.workplaceScope, t.workScope, t.socialInsurance, t.employmentInsurance, t.createdBy, t.renewalLimit ?? '', isHrSchedule(t.schedule) ? t.schedule : 'fixed']);
  }

  async listTerms(tenantId: string, employeeId: string): Promise<HrTerms[]> {
    const rows = await this.q<TermsRow>(tenantId, `${TERMS_SELECT} where tenant_id = $1 and employee_id = $2
      order by effective_on desc, created_at desc`, [tenantId, employeeId]);
    return rows.map(toTerms);
  }

  async currentTerms(tenantId: string, today: string): Promise<Map<string, HrTerms>> {
    // 今日までに効いている最も新しいもの。まだ効いていないもの（入社前）しか無ければ、最も早いもの。日付は YYYY-MM-DD の文字でくらべる
    const rows = await this.q<TermsRow>(tenantId, `select distinct on (employee_id) * from (${TERMS_SELECT} where tenant_id = $1) t
      order by employee_id, (effective_on <= $2::text) desc,
        case when effective_on <= $2::text then effective_on end desc nulls last, effective_on asc, created_at desc`, [tenantId, today]);
    return new Map(rows.map((r) => [r.employee_id, toTerms(r)]));
  }

  async upsertTask(tenantId: string, t: Omit<HrTask, 'doneAt' | 'doneBy' | 'employeeName'>): Promise<void> {
    await this.q(tenantId, `insert into hr_tasks (id, tenant_id, employee_id, kind, code, title, due_on) values ($1,$2,$3,$4,$5,$6,$7)
      on conflict (tenant_id, employee_id, kind, code) do update set title = excluded.title, due_on = excluded.due_on
      where hr_tasks.done_at is null`, [t.id, tenantId, t.employeeId, t.kind, t.code, t.title, t.dueOn]);
  }

  async markCalendarAlert(tenantId: string, key: string): Promise<boolean> {
    const rows = await this.q<{ key: string }>(tenantId, `insert into hr_calendar_alerts (tenant_id, key) values ($1, $2) on conflict do nothing returning key`, [tenantId, key]);
    return rows.length > 0;
  }

  async listTasks(tenantId: string, q: { employeeId?: string; openOnly?: boolean }): Promise<HrTask[]> {
    const params: unknown[] = [tenantId];
    let where = 't.tenant_id = $1';
    if (q.employeeId) { params.push(q.employeeId); where += ` and t.employee_id = $${params.length}`; }
    if (q.openOnly) where += ' and t.done_at is null';
    const rows = await this.q<TaskRow>(tenantId, `select t.id, t.employee_id, e.name as employee_name, t.kind, t.code, t.title,
      t.due_on::text, t.done_at, t.done_by, t.skipped from hr_tasks t join hr_employees e on e.id = t.employee_id
      where ${where} order by t.done_at is not null, t.due_on nulls last, t.created_at`, params);
    return rows.map(toTask);
  }

  async setTaskDone(tenantId: string, id: string, done: boolean, by: string): Promise<HrTask | null> {
    const rows = await this.q<TaskRow>(tenantId, `update hr_tasks set done_at = case when $3 then now() else null end,
      done_by = case when $3 then $4 else null end where tenant_id = $1 and id = $2
      returning id, employee_id, kind, code, title, due_on::text, done_at, done_by, skipped`, [tenantId, id, done, by]);
    return rows[0] ? toTask(rows[0]) : null;
  }

  async getTask(tenantId: string, id: string): Promise<HrTask | null> {
    const rows = await this.q<TaskRow>(tenantId, `select id, employee_id, kind, code, title, due_on::text, done_at, done_by, skipped from hr_tasks
      where tenant_id = $1 and id = $2`, [tenantId, id]);
    return rows[0] ? toTask(rows[0]) : null;
  }

  async planStopLogin(tenantId: string, employeeId: string, dueOn: string | null): Promise<void> {
    // 日が変わったら、止めた後でもやり直す（誤った退職日で止めて直したとき）。「止めない」は、日を直しても変えない
    await this.q(tenantId, `insert into hr_tasks (id, tenant_id, employee_id, kind, code, title, due_on) values ($1,$2,$3,'leave',$4,$5,$6)
      on conflict (tenant_id, employee_id, kind, code) do update set due_on = excluded.due_on,
        done_at = case when hr_tasks.skipped then hr_tasks.done_at else null end, done_by = case when hr_tasks.skipped then hr_tasks.done_by else null end
      where hr_tasks.due_on is distinct from excluded.due_on`, [randomUUID(), tenantId, employeeId, HR_STOP_LOGIN, 'M2Office の利用を止める', dueOn]);
  }

  async skipStopLogin(tenantId: string, id: string, skip: boolean, dueOn: string | null, by: string): Promise<HrTask | null> {
    const rows = await this.q<TaskRow>(tenantId, `update hr_tasks set skipped = $3, done_at = case when $3 then now() else null end, done_by = case when $3 then $5 else null end,
        due_on = case when $3 then due_on else $4::date end
      where tenant_id = $1 and id = $2 and code = $6
      returning id, employee_id, kind, code, title, due_on::text, done_at, done_by, skipped`, [tenantId, id, skip, dueOn, by, HR_STOP_LOGIN]);
    return rows[0] ? toTask(rows[0]) : null;
  }

  async dueStopLogins(tenantId: string, today: string): Promise<{ taskId: string; employeeId: string; userId: string }[]> {
    return this.q(tenantId, `select t.id as "taskId", e.id as "employeeId", e.user_id as "userId" from hr_tasks t join hr_employees e on e.id = t.employee_id and e.tenant_id = t.tenant_id
      where t.tenant_id = $1 and t.code = $2 and t.done_at is null and t.due_on <= $3::date and e.user_id is not null and e.status = 'left'
      order by t.due_on, t.id`, [tenantId, HR_STOP_LOGIN, today]);
  }

  async getPhoto(tenantId: string, employeeId: string): Promise<HrPhoto | null> {
    const rows = await this.q<{ mime: HrPhoto['mime']; bytes: Buffer; updated_at: unknown }>(tenantId,
      `select mime, bytes, updated_at from hr_employee_photos where tenant_id = $1 and employee_id = $2`, [tenantId, employeeId]);
    return rows[0] ? { mime: rows[0].mime, bytes: new Uint8Array(rows[0].bytes), updatedAt: iso(rows[0].updated_at) } : null;
  }

  async setPhoto(tenantId: string, employeeId: string, photo: Omit<HrPhoto, 'updatedAt'>, by: string): Promise<void> {
    await this.q(tenantId, `insert into hr_employee_photos (tenant_id, employee_id, mime, bytes, updated_by) values ($1, $2, $3, $4, $5)
      on conflict (tenant_id, employee_id) do update set mime = excluded.mime, bytes = excluded.bytes, updated_by = excluded.updated_by, updated_at = now()`,
    [tenantId, employeeId, photo.mime, Buffer.from(photo.bytes), by]);
  }

  async deletePhoto(tenantId: string, employeeId: string): Promise<boolean> {
    const rows = await this.q<{ employee_id: string }>(tenantId, `delete from hr_employee_photos where tenant_id = $1 and employee_id = $2 returning employee_id`, [tenantId, employeeId]);
    return rows.length > 0;
  }
}
