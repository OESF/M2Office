/**
 * @file 決めたことの記録・確かめること・読んだ値・振り返りの置き場（仕様書 第43.20.10節「データ」）。PostgreSQL（行単位の制限つき）と、テスト用のメモリ。
 *
 * 画面へ流す差分は相談の行の通し番号（`rev`）で知らせるので、ここで書き換えたら相談の行の番号を振り直す。一覧の並び（更新日時）は、本人が記録したときだけ変える。
 */

import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type {
  DecisionCheck, DecisionCheckValue, DecisionChoice, DecisionFollowState, DecisionLookback, DecisionLookbackRow, DecisionOutcome, DecisionReport,
} from '@m2office/shared';

/** 振り返りの進み（相談の行に持つ欄）。 */
export interface StoredFollowState {
  sessionId: string;
  createdBy: string;
  state: DecisionFollowState;
  lookOn: string | null;
  /** 確かめることへの直しの言葉（作り直しを待っているとき） */
  fix: string;
  problem: string;
  /** 1 度延ばした理由（空なら、まだ延ばしていない） */
  delayed: string;
  /** 読めない数字を本人に聞いた日時 */
  askedAt: string | null;
  /** 目安の見張りで最後に読んだ日時 */
  watchedAt: string | null;
  /** 推論の要る処理を最後に試した日時と、続けて失敗した回数 */
  triedAt: string | null;
  tries: number;
  projectId: string | null;
}

/** 書き換えられる欄。 */
export type FollowPatch = Partial<Omit<StoredFollowState, 'sessionId' | 'createdBy'>>;

/** 確かめることの、書き換えられる欄。 */
export interface CheckPatch { crossed?: boolean; crossedAt?: string | null; answer?: string | null; due?: string }

/** 相談 1 つの、決めたことと振り返り。 */
export interface StoredFollow extends StoredFollowState {
  outcomes: DecisionOutcome[];
  checks: DecisionCheck[];
  lookbacks: DecisionLookback[];
}

/** 朝のブリーフに載せるもの（討論の終わりのほか。第43.20.3節）。 */
export interface FollowBrief {
  crossed: { sessionId: string; title: string; what: string }[];
  lookbacks: { sessionId: string; title: string }[];
  undecided: { sessionId: string; title: string }[];
}

/** 続けて作り直したブリーフに、同じものをもう一度載せてよい時間（ミリ秒）。 */
export const BRIEF_AGAIN_MS = 10 * 60_000;
/** ブリーフに載せる、古すぎないもの（ミリ秒。長い休みの後でも載る長さ）。 */
export const BRIEF_FRESH_MS = 14 * 86_400_000;
/** 1 回のブリーフに載せる数。 */
export const BRIEF_MAX = 10;

/** 置き場。どの操作も会社で絞る（不変則 I-2）。 */
export interface DecisionFollowStore {
  addOutcome(tenantId: string, sessionId: string, o: { choice: DecisionChoice; note: string; until: string | null; by: string; at: string }): Promise<DecisionOutcome>;
  get(tenantId: string, sessionId: string): Promise<StoredFollow | null>;
  /** 進みを書き換え、画面に知らせる。 */
  set(tenantId: string, sessionId: string, patch: FollowPatch): Promise<void>;
  /** 確かめることを入れ替える（同じ ID は読んだ値ごと残し、ここに無いものは消す）。 */
  replaceChecks(tenantId: string, sessionId: string, checks: DecisionCheck[]): Promise<void>;
  setCheck(tenantId: string, checkId: string, patch: CheckPatch): Promise<void>;
  /** 読んだ値を残す（同じ月・同じ日の値は置き換える）。 */
  addValue(tenantId: string, checkId: string, v: DecisionCheckValue): Promise<void>;
  addLookback(tenantId: string, sessionId: string, l: Omit<DecisionLookback, 'id'>, at: Date): Promise<string>;
  /** ワーカーが見る相談（ゴミ箱のものを除く）。 */
  active(tenantId: string, states: DecisionFollowState[]): Promise<StoredFollowState[]>;
  /** 本人の相談のうち、ブリーフに載せるもの。返したものには印を付ける。 */
  forBrief(tenantId: string, userId: string, now: Date, undecidedBefore: Date): Promise<FollowBrief>;
}

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : new Date(String(v ?? '')).toISOString());
const isoOrNull = (v: unknown): string | null => (v ? iso(v) : null);
/** 日付の列（`pg` は日付を、動かしている所の 0 時として返す）。 */
const day = (v: unknown): string | null => {
  if (!v) return null;
  if (v instanceof Date) return new Date(v.getTime() - v.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  return String(v).slice(0, 10);
};
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

interface StateRow {
  id: string; created_by: string; follow_state: DecisionFollowState; look_on: unknown; follow_fix: string; follow_problem: string; look_delayed: string;
  asked_at: unknown; watched_at: unknown; follow_tried_at: unknown; follow_tries: number; project_id: string | null;
}
const STATE_COLS = 'id, created_by, follow_state, look_on, follow_fix, follow_problem, look_delayed, asked_at, watched_at, follow_tried_at, follow_tries, project_id';
const toState = (r: StateRow): StoredFollowState => ({
  sessionId: r.id, createdBy: r.created_by, state: r.follow_state, lookOn: day(r.look_on), fix: r.follow_fix, problem: r.follow_problem, delayed: r.look_delayed,
  askedAt: isoOrNull(r.asked_at), watchedAt: isoOrNull(r.watched_at), triedAt: isoOrNull(r.follow_tried_at), tries: r.follow_tries, projectId: r.project_id,
});

interface OutcomeRow { id: string; choice: DecisionChoice; note: string; until: unknown; created_by: string; created_at: unknown }
interface CheckRow {
  id: string; what: string; source: DecisionCheck['source']; param: string; param_name: string; unit: DecisionCheck['unit']; baseline: unknown; baseline_period: string; baseline_missing: string;
  stop_when: 'below' | 'above' | null; stop_value: unknown; stop_months: number; stop_text: string; due: unknown; crossed: boolean; question: string; answer: string | null;
}
interface ValueRow { check_id: string; period: string; value: unknown; missing: string; crossed: boolean; read_at: unknown }
interface LookbackRow { id: string; day: unknown; kind: DecisionLookback['kind']; gist: string; figures: unknown; sections: unknown; changed: boolean }

const toCheck = (r: CheckRow, values: ValueRow[]): DecisionCheck => ({
  id: r.id, what: r.what, source: r.source, param: r.param, paramName: r.param_name, unit: r.unit,
  baseline: { period: r.baseline_period, value: numOrNull(r.baseline), missing: r.baseline_missing },
  stop: r.stop_when && r.stop_value !== null ? { when: r.stop_when, value: Number(r.stop_value), months: r.stop_months } : null, stopText: r.stop_text, due: day(r.due)!, crossed: r.crossed,
  question: r.question, answer: r.answer,
  values: values.filter((v) => v.check_id === r.id).map((v) => ({ period: v.period, value: numOrNull(v.value), missing: v.missing, crossed: v.crossed, readAt: iso(v.read_at) })),
});

/** 欄の名前と列の対応（渡された名前を、そのまま列に使わない）。 */
const STATE_COLUMN: Record<keyof FollowPatch, string> = {
  state: 'follow_state', lookOn: 'look_on', fix: 'follow_fix', problem: 'follow_problem', delayed: 'look_delayed', askedAt: 'asked_at', watchedAt: 'watched_at',
  triedAt: 'follow_tried_at', tries: 'follow_tries', projectId: 'project_id',
};
const CHECK_COLUMN: Record<keyof CheckPatch, string> = { crossed: 'crossed', crossedAt: 'crossed_at', answer: 'answer', due: 'due' };

/** 書き換えの式と値を作る（`$1` は会社、`$2` は ID）。 */
function sets(columns: Record<string, string>, patch: object): { text: string; values: unknown[] } | null {
  const e = Object.entries(patch).filter(([k, v]) => v !== undefined && columns[k]);
  return e.length ? { text: e.map(([k], i) => `${columns[k]} = $${i + 3}`).join(', '), values: e.map(([, v]) => v) } : null;
}

/** 会社を入れて問い合わせる口（相談の置き場のつなぎを使う）。 */
export type DecisionQuery = <T extends pg.QueryResultRow>(tenantId: string, text: string, params?: unknown[]) => Promise<T[]>;

/** PostgreSQL の置き場。 */
export class PostgresDecisionFollowStore implements DecisionFollowStore {
  constructor(private readonly q: DecisionQuery) {}

  async addOutcome(tenantId: string, sessionId: string, o: { choice: DecisionChoice; note: string; until: string | null; by: string; at: string }): Promise<DecisionOutcome> {
    const rows = await this.q<OutcomeRow>(tenantId,
      'insert into decision_outcomes (id, tenant_id, session_id, choice, note, until, created_by, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8) returning *',
      [`dco-${randomUUID()}`, tenantId, sessionId, o.choice, o.note, o.until, o.by, o.at]);
    await this.q(tenantId, `update decision_sessions set updated_at = now(), rev = nextval('decision_rev') where tenant_id = $1 and id = $2`, [tenantId, sessionId]);
    return toOutcome(rows[0]!);
  }

  async get(tenantId: string, sessionId: string): Promise<StoredFollow | null> {
    const [state] = await this.q<StateRow>(tenantId, `select ${STATE_COLS} from decision_sessions where tenant_id = $1 and id = $2`, [tenantId, sessionId]);
    if (!state) return null;
    const p = [tenantId, sessionId];
    const [outcomes, checks, values, lookbacks] = await Promise.all([
      this.q<OutcomeRow>(tenantId, 'select * from decision_outcomes where tenant_id = $1 and session_id = $2 order by created_at desc, id desc', p),
      this.q<CheckRow>(tenantId, 'select * from decision_checks where tenant_id = $1 and session_id = $2 order by sort, id', p),
      this.q<ValueRow>(tenantId, 'select v.* from decision_check_values v join decision_checks c on c.id = v.check_id where v.tenant_id = $1 and c.session_id = $2 order by v.period desc', p),
      this.q<LookbackRow>(tenantId, 'select * from decision_lookbacks where tenant_id = $1 and session_id = $2 order by created_at desc, id desc', p),
    ]);
    return {
      ...toState(state), outcomes: outcomes.map(toOutcome), checks: checks.map((c) => toCheck(c, values)),
      lookbacks: lookbacks.map((l) => ({
        id: l.id, on: day(l.day)!, kind: l.kind, gist: l.gist, changed: l.changed,
        table: Array.isArray(l.figures) ? l.figures as DecisionLookbackRow[] : [], sections: Array.isArray(l.sections) ? l.sections as DecisionReport['sections'] : [],
      })),
    };
  }

  async set(tenantId: string, sessionId: string, patch: FollowPatch): Promise<void> {
    const s = sets(STATE_COLUMN, patch);
    if (s) await this.q(tenantId, `update decision_sessions set ${s.text}, rev = nextval('decision_rev') where tenant_id = $1 and id = $2`, [tenantId, sessionId, ...s.values]);
  }

  async replaceChecks(tenantId: string, sessionId: string, checks: DecisionCheck[]): Promise<void> {
    await this.q(tenantId, 'delete from decision_checks where tenant_id = $1 and session_id = $2 and not (id = any($3))', [tenantId, sessionId, checks.map((c) => c.id)]);
    for (const [i, c] of checks.entries()) {
      await this.q(tenantId,
        `insert into decision_checks (id, tenant_id, session_id, sort, what, source, param, param_name, unit, baseline, baseline_period, baseline_missing, stop_when, stop_value, stop_text, due, crossed, question, answer, stop_months)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
         on conflict (id) do update set sort = excluded.sort, what = excluded.what, stop_when = excluded.stop_when, stop_value = excluded.stop_value, stop_months = excluded.stop_months, stop_text = excluded.stop_text,
           due = excluded.due, crossed = excluded.crossed, question = excluded.question, answer = excluded.answer`,
        [c.id, tenantId, sessionId, i, c.what, c.source, c.param, c.paramName, c.unit, c.baseline.value, c.baseline.period, c.baseline.missing, c.stop?.when ?? null, c.stop?.value ?? null, c.stopText,
          c.due, c.crossed, c.question, c.answer, c.stop?.months ?? 1]);
    }
  }

  async setCheck(tenantId: string, checkId: string, patch: CheckPatch): Promise<void> {
    const s = sets(CHECK_COLUMN, patch);
    if (s) await this.q(tenantId, `update decision_checks set ${s.text} where tenant_id = $1 and id = $2`, [tenantId, checkId, ...s.values]);
  }

  async addValue(tenantId: string, checkId: string, v: DecisionCheckValue): Promise<void> {
    await this.q(tenantId,
      `insert into decision_check_values (tenant_id, check_id, period, value, missing, crossed, read_at) values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (check_id, period) do update set value = excluded.value, missing = excluded.missing, crossed = excluded.crossed, read_at = excluded.read_at`,
      [tenantId, checkId, v.period, v.value, v.missing, v.crossed, v.readAt]);
  }

  async addLookback(tenantId: string, sessionId: string, l: Omit<DecisionLookback, 'id'>, at: Date): Promise<string> {
    const id = `dcl-${randomUUID()}`;
    await this.q(tenantId, 'insert into decision_lookbacks (id, tenant_id, session_id, day, kind, gist, figures, sections, changed, created_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
      [id, tenantId, sessionId, l.on, l.kind, l.gist, JSON.stringify(l.table), JSON.stringify(l.sections), l.changed, at]);
    return id;
  }

  async active(tenantId: string, states: DecisionFollowState[]): Promise<StoredFollowState[]> {
    return (await this.q<StateRow>(tenantId, `select ${STATE_COLS} from decision_sessions where tenant_id = $1 and trashed_at is null and follow_state = any($2) order by created_at`, [tenantId, states])).map(toState);
  }

  async forBrief(tenantId: string, userId: string, now: Date, undecidedBefore: Date): Promise<FollowBrief> {
    const again = new Date(now.getTime() - BRIEF_AGAIN_MS);
    const fresh = new Date(now.getTime() - BRIEF_FRESH_MS);
    const title = `coalesce(nullif(s.question, ''), left(s.topic, 80)) as title`;
    const mine = 's.tenant_id = $1 and s.created_by = $2 and s.trashed_at is null';
    const crossed = await this.q<{ id: string; session_id: string; title: string; what: string }>(tenantId,
      `select c.id, c.session_id, ${title}, c.what from decision_checks c join decision_sessions s on s.id = c.session_id
        where ${mine} and c.crossed_at > $3 and (c.briefed_at is null or c.briefed_at < c.crossed_at or c.briefed_at > $4) order by c.crossed_at desc limit ${BRIEF_MAX}`, [tenantId, userId, fresh, again]);
    await this.q(tenantId, 'update decision_checks set briefed_at = $3 where tenant_id = $1 and id = any($2) and (briefed_at is null or briefed_at < crossed_at)', [tenantId, crossed.map((r) => r.id), now]);
    // 見送った理由の前提が変わっていないものは、知らせない（第43.20.6節）
    const looked = await this.q<{ id: string; session_id: string; title: string }>(tenantId,
      `select l.id, l.session_id, ${title} from decision_lookbacks l join decision_sessions s on s.id = l.session_id
        where ${mine} and l.changed and l.created_at > $3 and (l.briefed_at is null or l.briefed_at > $4) order by l.created_at desc limit ${BRIEF_MAX}`, [tenantId, userId, fresh, again]);
    await this.q(tenantId, 'update decision_lookbacks set briefed_at = $3 where tenant_id = $1 and id = any($2) and briefed_at is null', [tenantId, looked.map((r) => r.id), now]);
    const undecided = await this.q<{ session_id: string; title: string }>(tenantId,
      `select s.id as session_id, ${title} from decision_sessions s
        where ${mine} and s.status in ('done', 'stopped') and s.report is not null and s.reported_at < $3 and (s.nudged_at is null or s.nudged_at > $4)
          and not exists (select 1 from decision_outcomes o where o.session_id = s.id) order by s.reported_at desc limit ${BRIEF_MAX}`, [tenantId, userId, undecidedBefore, again]);
    await this.q(tenantId, 'update decision_sessions set nudged_at = $3 where tenant_id = $1 and id = any($2) and nudged_at is null', [tenantId, undecided.map((r) => r.session_id), now]);
    return {
      crossed: crossed.map((r) => ({ sessionId: r.session_id, title: r.title, what: r.what })),
      lookbacks: looked.map((r) => ({ sessionId: r.session_id, title: r.title })), undecided: undecided.map((r) => ({ sessionId: r.session_id, title: r.title })),
    };
  }
}

const toOutcome = (r: OutcomeRow): DecisionOutcome => ({ id: r.id, choice: r.choice, note: r.note, until: day(r.until), by: r.created_by, at: iso(r.created_at) });

/** メモリの置き場が、相談の行から読むもの。 */
export interface FollowSessions {
  /** 相談の行（ほかの会社のものは返さない） */
  row(tenantId: string, sessionId: string): { createdBy: string; topic: string; question: string; trashedAt: string | null; reportedAt: string | null; finished: boolean } | null;
  ids(tenantId: string): string[];
  /** 通し番号を振り直す。`reorder` なら更新日時も変える */
  touch(tenantId: string, sessionId: string, reorder: boolean): void;
}

/** テスト用のメモリの置き場。 */
export class MemoryDecisionFollowStore implements DecisionFollowStore {
  private readonly rows = new Map<string, FollowPatch & { nudgedAt?: string }>();
  private readonly outcomes = new Map<string, DecisionOutcome[]>();
  private readonly checks = new Map<string, (DecisionCheck & { crossedAt?: string | null; briefedAt?: string })[]>();
  private readonly lookbacks = new Map<string, (DecisionLookback & { at: string; briefedAt?: string })[]>();

  constructor(private readonly sessions: FollowSessions) {}

  /** いちばん新しい、決めたこと。 */
  choiceOf(sessionId: string): DecisionChoice | null { return this.outcomes.get(sessionId)?.[0]?.choice ?? null; }

  private stateOf(tenantId: string, sessionId: string): StoredFollowState | null {
    const s = this.sessions.row(tenantId, sessionId);
    return s ? {
      sessionId, createdBy: s.createdBy, state: 'none', lookOn: null, fix: '', problem: '', delayed: '', askedAt: null, watchedAt: null, triedAt: null, tries: 0, projectId: null,
      ...Object.fromEntries(Object.entries(this.rows.get(sessionId) ?? {}).filter(([k]) => k !== 'nudgedAt')),
    } : null;
  }

  async addOutcome(tenantId: string, sessionId: string, o: { choice: DecisionChoice; note: string; until: string | null; by: string; at: string }): Promise<DecisionOutcome> {
    const row = { id: `dco-${randomUUID()}`, ...o };
    this.outcomes.set(sessionId, [row, ...(this.outcomes.get(sessionId) ?? [])]);
    this.sessions.touch(tenantId, sessionId, true);
    return row;
  }

  async get(tenantId: string, sessionId: string): Promise<StoredFollow | null> {
    const s = this.stateOf(tenantId, sessionId);
    return s ? structuredClone({
      ...s, outcomes: this.outcomes.get(sessionId) ?? [],
      checks: (this.checks.get(sessionId) ?? []).map(({ crossedAt: _c, briefedAt: _b, ...c }) => c), lookbacks: (this.lookbacks.get(sessionId) ?? []).map(({ at: _a, briefedAt: _b, ...l }) => l),
    }) : null;
  }

  async set(tenantId: string, sessionId: string, patch: FollowPatch): Promise<void> {
    if (!this.sessions.row(tenantId, sessionId)) return;
    this.rows.set(sessionId, { ...this.rows.get(sessionId), ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) });
    this.sessions.touch(tenantId, sessionId, false);
  }

  async replaceChecks(tenantId: string, sessionId: string, checks: DecisionCheck[]): Promise<void> {
    if (!this.sessions.row(tenantId, sessionId)) return;
    const old = this.checks.get(sessionId) ?? [];
    this.checks.set(sessionId, checks.map((c) => { const o = old.find((x) => x.id === c.id); return structuredClone({ ...o, ...c, values: o?.values ?? [], ...(o ? { baseline: o.baseline } : {}) }); }));
  }

  private check(tenantId: string, checkId: string) {
    for (const [id, list] of this.checks) { const c = list.find((x) => x.id === checkId); if (c && this.sessions.row(tenantId, id)) return c; }
    return null;
  }

  async setCheck(tenantId: string, checkId: string, patch: CheckPatch): Promise<void> {
    const c = this.check(tenantId, checkId);
    if (c) Object.assign(c, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
  }

  async addValue(tenantId: string, checkId: string, v: DecisionCheckValue): Promise<void> {
    const c = this.check(tenantId, checkId);
    if (c) c.values = [v, ...c.values.filter((x) => x.period !== v.period)].sort((a, b) => b.period.localeCompare(a.period));
  }

  async addLookback(tenantId: string, sessionId: string, l: Omit<DecisionLookback, 'id'>, at: Date): Promise<string> {
    const id = `dcl-${randomUUID()}`;
    if (this.sessions.row(tenantId, sessionId)) this.lookbacks.set(sessionId, [{ ...structuredClone(l), id, at: at.toISOString() }, ...(this.lookbacks.get(sessionId) ?? [])]);
    return id;
  }

  async active(tenantId: string, states: DecisionFollowState[]): Promise<StoredFollowState[]> {
    return this.sessions.ids(tenantId).filter((id) => !this.sessions.row(tenantId, id)!.trashedAt).map((id) => this.stateOf(tenantId, id)!).filter((s) => states.includes(s.state));
  }

  async forBrief(tenantId: string, userId: string, now: Date, undecidedBefore: Date): Promise<FollowBrief> {
    const out: FollowBrief = { crossed: [], lookbacks: [], undecided: [] };
    const again = new Date(now.getTime() - BRIEF_AGAIN_MS).toISOString();
    for (const id of this.sessions.ids(tenantId)) {
      const s = this.sessions.row(tenantId, id)!;
      if (s.createdBy !== userId || s.trashedAt) continue;
      const title = s.question || s.topic.slice(0, 80);
      for (const c of this.checks.get(id) ?? []) {
        if (!c.crossedAt || (c.briefedAt && c.briefedAt >= c.crossedAt && c.briefedAt <= again)) continue;
        out.crossed.push({ sessionId: id, title, what: c.what });
        if (!c.briefedAt || c.briefedAt < c.crossedAt) c.briefedAt = now.toISOString();
      }
      for (const l of this.lookbacks.get(id) ?? []) {
        if (!l.changed || (l.briefedAt && l.briefedAt <= again)) continue;
        out.lookbacks.push({ sessionId: id, title });
        l.briefedAt ??= now.toISOString();
      }
      const row = this.rows.get(id) ?? {};
      if (s.finished && s.reportedAt && s.reportedAt < undecidedBefore.toISOString() && !this.outcomes.get(id)?.length && (!row.nudgedAt || row.nudgedAt > again)) {
        out.undecided.push({ sessionId: id, title });
        this.rows.set(id, { ...row, nudgedAt: row.nudgedAt ?? now.toISOString() });
      }
    }
    return out;
  }
}
