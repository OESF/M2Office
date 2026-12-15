/**
 * @file 宣言で作る拡張機能の決まり（`rules/*.json`）の形・確かめ・条件の判定（仕様書 第50.6節、ADR-0154）。
 *
 * 決まりは「きっかけ・条件・すること」の宣言で、M2Office が読んで動かす。式と「または」は書かせない（読み違えにくく、確かめやすくするため）。
 * できることは社内の知らせ・きっかけの記録の値を変える・同じ拡張機能の業務を始めるの 3 つだけで、社外へは送らない（第9.4節）。
 * ここは宣言を読んで確かめ、記録が条件に合うかを判定する純粋な関数だけを持つ（動かすのは rule-runner.ts）。
 */

import { checkValue, fieldOf, type FieldDeclaration, type TableDeclaration } from './declaration.js';
import { locationText } from './location.js';

/** きっかけ（第50.6.1節）。 */
export type RuleTrigger =
  /** 日付・日時の項目の何日（何時間）前・当日・後。`time` は日付の項目のときの時刻（既定 9:00。Q-403）。 */
  | { kind: 'date'; field: string; days?: number; hours?: number; time?: string }
  /** 記録が足された。 */
  | { kind: 'created' }
  /** 項目が変わった。`to` があれば、その値になったときだけ。 */
  | { kind: 'changed'; field: string; to?: unknown }
  /** 毎日・営業日・毎週の決まった時刻。 */
  | { kind: 'schedule'; every: 'daily' | 'business' | 'weekly'; weekday?: number; time?: string };

/** 条件の比べ方。 */
export const CONDITION_OPS = ['eq', 'ne', 'in', 'empty', 'filled', 'before', 'after', 'within'] as const;
export type ConditionOp = typeof CONDITION_OPS[number];

/** 条件 1 つ（項目の比べ）。条件どうしは「かつ」でつなぐ。 */
export interface RuleCondition {
  field: string;
  op: ConditionOp;
  /**
   * `in` は値の一覧。`before`・`after` は日付（`$today` は今日、`$today+30`・`$today-180` は今日から n 日後・前）。
   * `empty`・`filled`・`within` は書かない。
   */
  value?: unknown;
  /** `within` だけ。今日から何日以内か（正は今日から n 日後まで、負は n 日前から今日まで。両端を含む。第50.19.11節）。 */
  days?: number;
}

/** 日数の相手と「以内」の日数の上限（第50.19.11節）。 */
export const RULE_DAY_OFFSET_MAX = 366;

/** `$today`・`$today+n`・`$today-n` を読む。今日からの日数を返し、形が違えば `null`。 */
function todayOffset(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = /^\$today(?:([+-])(\d{1,3}))?$/.exec(v.replace(/\s/g, ''));
  if (!m) return null;
  return m[1] ? (m[1] === '-' ? -1 : 1) * Number(m[2]) : 0;
}

/** 日付（YYYY-MM-DD）に日数を足す。 */
function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** すること（第50.6.2節）。 */
export type RuleAction =
  /** 社内の知らせ。宛先は `creator`（記録を作った人）・`field:{人の項目}`・`group:{グループの名前}`・`everyone`（使える全員）。 */
  | { type: 'notify'; to: string[]; text?: string }
  /** きっかけの記録の項目の値を変える。値は決まった値・`$today`・`$now`・空（null）。 */
  | { type: 'set'; values: Record<string, unknown> }
  /** 同じ拡張機能の業務（スキル）を始める。`agent` は拡張機能の中の業務の ID。 */
  | { type: 'start'; agent: string };

/** 1 つの決まり（`rules/{鍵}.json`）。項目は鍵で持つ（読むときに名前を鍵に直す）。 */
export interface RuleDeclaration {
  key: string;
  name: string;
  table: string;
  when: RuleTrigger;
  if?: RuleCondition[];
  do: RuleAction[];
}

/** 決まりの上限。 */
export const RULE_LIMITS = { rules: 20, actions: 3, conditions: 10, days: 60, hours: 72, text: 300 };

/** 日付の決まりの既定の時刻（Q-403）。 */
export const RULE_DEFAULT_TIME = '09:00';

const RULE_KEY = /^[a-z][a-z0-9_-]{0,39}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const AGENT = /^[a-z0-9][a-z0-9-]*$/;

/**
 * 決まりのファイル（`rules/*.json`）を読み、表に合わせて確かめる。項目の名前で書かれていても鍵に直す。
 *
 * @param files パス → 中身（文字）。`rules/` の下だけを見る
 * @returns 読めた決まりと見つかった問題。問題があれば使ってはならない
 */
export function readRules(files: Map<string, string>, tables: TableDeclaration[]): { rules: RuleDeclaration[]; problems: string[] } {
  const problems: string[] = [];
  const rules: RuleDeclaration[] = [];
  const paths = [...files.keys()].filter((p) => /^rules\/[^/]+\.json$/.test(p)).sort();
  if (paths.length > RULE_LIMITS.rules) problems.push(`決まりは ${RULE_LIMITS.rules} までです（${paths.length} あります）`);
  for (const path of paths) {
    const key = path.slice('rules/'.length, -'.json'.length);
    let raw: unknown;
    try {
      raw = JSON.parse(files.get(path) ?? '');
    } catch (err) {
      problems.push(`${path}: JSON として読めません: ${(err as Error).message}`);
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { problems.push(`${path}: JSON のオブジェクトで書いてください`); continue; }
    if (!RULE_KEY.test(key)) { problems.push(`${path}: ファイルの名前（決まりの鍵）は英小文字・数字・下線・ハイフンで書いてください（40 字まで）`); continue; }
    const r = normalizeRule(key, raw as Record<string, unknown>, tables);
    problems.push(...r.problems.map((p) => `${path}: ${p}`));
    if (r.rule && r.problems.length === 0) rules.push(r.rule);
  }
  return { rules, problems };
}

/**
 * 1 つの決まりを確かめ、項目を鍵に直した形にする。
 *
 * @returns 直した決まり（問題があっても、読めたところまで）と問題
 */
export function normalizeRule(key: string, raw: Record<string, unknown>, tables: TableDeclaration[]): { rule: RuleDeclaration | null; problems: string[] } {
  const p: string[] = [];
  const name = typeof raw['name'] === 'string' ? raw['name'].trim() : '';
  if (!name || name.length > 40) p.push('name（決まりの名前）を 40 字までで書いてください');
  const t = tables.find((x) => x.key === raw['table']) ?? tables.find((x) => x.name === raw['table']);
  if (!t) return { rule: null, problems: [...p, `table（${String(raw['table'] ?? '書かれていません')}）の表がありません`] };
  const field = (k: unknown, label: string): FieldDeclaration | null => {
    const f = typeof k === 'string' ? fieldOf(t, k) : undefined;
    if (!f) p.push(`${label} の項目（${String(k ?? '書かれていません')}）は表「${t.name}」にありません`);
    return f ?? null;
  };
  const when = normalizeTrigger(raw['when'], t, field, p);
  const conds: RuleCondition[] = [];
  const rawIf = raw['if'] ?? [];
  if (!Array.isArray(rawIf)) p.push('if（条件）は一覧で書きます');
  else {
    if (rawIf.length > RULE_LIMITS.conditions) p.push(`条件は ${RULE_LIMITS.conditions} までです`);
    for (const [i, c] of rawIf.entries()) {
      const n = normalizeCondition(c, t, field, `if ${i + 1}`, p);
      if (n) conds.push(n);
    }
  }
  const actions: RuleAction[] = [];
  const rawDo = raw['do'];
  if (!Array.isArray(rawDo) || rawDo.length === 0 || rawDo.length > RULE_LIMITS.actions) p.push(`do（すること）を 1〜${RULE_LIMITS.actions} 個書いてください`);
  else {
    for (const [i, a] of rawDo.entries()) {
      const n = normalizeAction(a, t, field, `do ${i + 1}`, p);
      if (n) actions.push(n);
    }
  }
  if (when?.kind === 'changed' && actions.some((a) => a.type === 'set' && when.field in a.values)) {
    p.push('変わったときの決まりで、きっかけの項目そのものを変えることはできません');
  }
  return { rule: when ? { key, name, table: t.key, when, ...(conds.length > 0 ? { if: conds } : {}), do: actions } : null, problems: p };
}

function normalizeTrigger(raw: unknown, t: TableDeclaration, field: (k: unknown, label: string) => FieldDeclaration | null, p: string[]): RuleTrigger | null {
  if (!raw || typeof raw !== 'object') { p.push('when（きっかけ）を書いてください'); return null; }
  const w = raw as Record<string, unknown>;
  const time = (v: unknown): string | undefined => {
    if (v === undefined) return undefined;
    if (typeof v !== 'string' || !TIME.test(v)) { p.push('time は「09:00」の形で書きます'); return undefined; }
    return v;
  };
  switch (w['kind']) {
    case 'date': {
      const f = field(w['field'], 'when.field');
      if (!f) return null;
      if (f.type !== 'date' && f.type !== 'datetime') { p.push(`when.field の「${f.name}」は日付・日時の項目ではありません`); return null; }
      const days = w['days'] === undefined ? undefined : Number(w['days']);
      const hours = w['hours'] === undefined ? undefined : Number(w['hours']);
      if (days !== undefined && (!Number.isInteger(days) || Math.abs(days) > RULE_LIMITS.days)) p.push(`days は -${RULE_LIMITS.days}〜${RULE_LIMITS.days} の整数で書きます（前は負の数）`);
      if (hours !== undefined && (f.type !== 'datetime' || !Number.isInteger(hours) || Math.abs(hours) > RULE_LIMITS.hours)) p.push(`hours は日時の項目にだけ、-${RULE_LIMITS.hours}〜${RULE_LIMITS.hours} の整数で書けます`);
      if (days !== undefined && hours !== undefined) p.push('days と hours はどちらか 1 つにします');
      const at = f.type === 'date' ? time(w['time']) : undefined;
      if (f.type === 'datetime' && w['time'] !== undefined) p.push('日時の項目の決まりには time を書きません（その日時から数えます）');
      return { kind: 'date', field: f.key, ...(days !== undefined ? { days } : {}), ...(hours !== undefined ? { hours } : {}), ...(at ? { time: at } : {}) };
    }
    case 'created':
      return { kind: 'created' };
    case 'changed': {
      const f = field(w['field'], 'when.field');
      if (!f) return null;
      if (w['to'] === undefined) return { kind: 'changed', field: f.key };
      const v = checkValue(f, w['to']);
      if (!v.ok) { p.push(`when.to が「${f.name}」に合いません（${v.problem}）`); return null; }
      return { kind: 'changed', field: f.key, to: v.value ?? null };
    }
    case 'schedule': {
      const every = w['every'];
      if (every !== 'daily' && every !== 'business' && every !== 'weekly') { p.push('when.every は daily・business・weekly のどれかです'); return null; }
      const weekday = w['weekday'] === undefined ? undefined : Number(w['weekday']);
      if (every === 'weekly' && (weekday === undefined || !Number.isInteger(weekday) || weekday < 0 || weekday > 6)) p.push('毎週の決まりには weekday（0 が日曜〜6 が土曜）を書きます');
      const at = time(w['time']);
      return { kind: 'schedule', every, ...(every === 'weekly' && weekday !== undefined ? { weekday } : {}), ...(at ? { time: at } : {}) };
    }
    default:
      p.push('when.kind は date・created・changed・schedule のどれかです');
      void t;
      return null;
  }
}

function normalizeCondition(raw: unknown, t: TableDeclaration, field: (k: unknown, label: string) => FieldDeclaration | null, label: string, p: string[]): RuleCondition | null {
  if (!raw || typeof raw !== 'object') { p.push(`${label}: オブジェクトで書いてください`); return null; }
  const c = raw as Record<string, unknown>;
  const f = field(c['field'], `${label}.field`);
  if (!f) return null;
  const op = c['op'] as ConditionOp;
  if (!CONDITION_OPS.includes(op)) { p.push(`${label}: op は ${CONDITION_OPS.join('・')} のどれかです`); return null; }
  if (op === 'empty' || op === 'filled') return { field: f.key, op };
  if (op === 'within') {
    if (f.type !== 'date' && f.type !== 'datetime') { p.push(`${label}: within は日付・日時の項目に使います`); return null; }
    const d = c['days'];
    if (typeof d !== 'number' || !Number.isInteger(d) || d === 0 || Math.abs(d) > RULE_DAY_OFFSET_MAX) {
      p.push(`${label}: within の days は 0 でない整数（-${RULE_DAY_OFFSET_MAX}〜${RULE_DAY_OFFSET_MAX}）で書きます`); return null;
    }
    return { field: f.key, op, days: d };
  }
  if (op === 'before' || op === 'after') {
    if (!['date', 'datetime', 'number'].includes(f.type)) { p.push(`${label}: before・after は日付・日時・数の項目に使います`); return null; }
    if (c['value'] === '$today') return { field: f.key, op, value: '$today' };
    if (typeof c['value'] === 'string' && c['value'].trim().startsWith('$today')) {
      const n = todayOffset(c['value']);
      if (n === null || Math.abs(n) > RULE_DAY_OFFSET_MAX || n === 0) {
        p.push(`${label}: value は $today・$today+n・$today-n（n は 1〜${RULE_DAY_OFFSET_MAX}）で書きます`); return null;
      }
      if (f.type !== 'date' && f.type !== 'datetime') { p.push(`${label}: $today+n・$today-n は日付・日時の項目に使います`); return null; }
      return { field: f.key, op, value: `$today${n > 0 ? '+' : '-'}${Math.abs(n)}` };
    }
    const v = checkValue(f, c['value']);
    if (!v.ok || v.value === null) { p.push(`${label}: value が「${f.name}」に合いません`); return null; }
    return { field: f.key, op, value: v.value };
  }
  if (f.type === 'person' || f.type === 'ref' || f.type === 'file' || f.type === 'location') { p.push(`${label}: 人・参照・ファイル・場所の項目は empty か filled で比べます`); return null; }
  if (op === 'in') {
    if (!Array.isArray(c['value']) || c['value'].length === 0) { p.push(`${label}: in の value は値の一覧で書きます`); return null; }
    const vals: unknown[] = [];
    for (const x of c['value'] as unknown[]) {
      const v = checkValue({ ...f, multiple: false }, x);
      if (!v.ok) p.push(`${label}: value の ${String(x)} が「${f.name}」に合いません（${v.problem}）`);
      else vals.push(v.value);
    }
    return { field: f.key, op, value: vals };
  }
  const v = checkValue({ ...f, multiple: false }, c['value']);
  if (!v.ok) { p.push(`${label}: value が「${f.name}」に合いません（${v.problem}）`); return null; }
  return { field: f.key, op, value: v.value ?? null };
}

function normalizeAction(raw: unknown, t: TableDeclaration, field: (k: unknown, label: string) => FieldDeclaration | null, label: string, p: string[]): RuleAction | null {
  if (!raw || typeof raw !== 'object') { p.push(`${label}: オブジェクトで書いてください`); return null; }
  const a = raw as Record<string, unknown>;
  switch (a['type']) {
    case 'notify': {
      const to = Array.isArray(a['to']) ? (a['to'] as unknown[]).map(String) : [];
      if (to.length === 0) { p.push(`${label}: to（知らせる相手）を書いてください`); return null; }
      const out: string[] = [];
      for (const x of to) {
        if (x === 'creator' || x === 'everyone') { out.push(x); continue; }
        if (x.startsWith('group:') && x.length > 6) { out.push(x); continue; }
        if (x.startsWith('field:')) {
          const f = field(x.slice(6), `${label}.to`);
          if (f && f.type !== 'person') p.push(`${label}: to の「${f.name}」は人の項目ではありません`);
          else if (f) out.push(`field:${f.key}`);
          continue;
        }
        p.push(`${label}: to は creator・field:{人の項目}・group:{グループの名前}・everyone で書きます（${x}）`);
      }
      const text = typeof a['text'] === 'string' ? a['text'].trim() : undefined;
      if (text !== undefined && text.length > RULE_LIMITS.text) p.push(`${label}: text は ${RULE_LIMITS.text} 字までです`);
      return { type: 'notify', to: [...new Set(out)], ...(text ? { text } : {}) };
    }
    case 'set': {
      const values = a['values'];
      if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).length === 0) { p.push(`${label}: values（変える項目と値）を書いてください`); return null; }
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(values as Record<string, unknown>)) {
        const f = field(k, `${label}.values`);
        if (!f) continue;
        const special = specialProblem(f, v, false);
        if (special === null) { out[f.key] = v; continue; }
        if (special) { p.push(`${label}: ${special}`); continue; }
        if (['person', 'ref', 'file'].includes(f.type) && v !== null) { p.push(`${label}: ${f.name} は人・参照・ファイルの項目なので、決まりでは空（null）にすることだけができます`); continue; }
        const c = checkValue(f, v);
        if (!c.ok) p.push(`${label}: 「${f.name}」の値が合いません（${c.problem}）`);
        else out[f.key] = c.value ?? null;
      }
      return { type: 'set', values: out };
    }
    case 'start': {
      const agent = typeof a['agent'] === 'string' ? a['agent'].trim() : '';
      if (!AGENT.test(agent)) { p.push(`${label}: agent（始める業務の ID）を英小文字・数字・ハイフンで書いてください`); return null; }
      return { type: 'start', agent };
    }
    default:
      p.push(`${label}: type は notify・set・start のどれかです`);
      void t;
      return null;
  }
}

/**
 * 特別な値（`$today`・`$now`・`$me`・`$record`）を確かめる。
 *
 * @param mobile スマホのページのボタンなら `$me`（押した人）と `$record`（読んだ記録）も使える
 * @returns 特別な値で問題が無ければ `null`、問題があれば理由、特別な値でなければ空文字
 */
export function specialProblem(f: FieldDeclaration, v: unknown, mobile: boolean): string | null {
  if (v === '$today') return f.type === 'date' ? null : `$today は日付の項目（${f.name}）にだけ使えます`;
  if (v === '$now') return f.type === 'datetime' ? null : `$now は日時の項目（${f.name}）にだけ使えます`;
  if (v === '$me') return !mobile ? '$me はスマホのページのボタンにだけ使えます' : f.type === 'person' ? null : `$me は人の項目（${f.name}）にだけ使えます`;
  if (v === '$record') return !mobile ? '$record はスマホのページのボタンにだけ使えます' : f.type === 'ref' ? null : `$record は参照の項目（${f.name}）にだけ使えます`;
  return '';
}

/**
 * 特別な値を、いまの値に置き換える。
 *
 * @param ctx 今日（YYYY-MM-DD・日本時間）・今・押した人・読んだ記録
 */
export function resolveSpecial(values: Record<string, unknown>, ctx: { today: string; now: Date; me?: string; record?: string }): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(values)) {
    out[k] = v === '$today' ? ctx.today : v === '$now' ? ctx.now.toISOString() : v === '$me' ? (ctx.me ?? null) : v === '$record' ? (ctx.record ?? null) : v;
  }
  return out;
}

/** 値が空か（空の一覧も空とみなす）。 */
function empty(v: unknown): boolean {
  return v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
}

/**
 * 記録が条件にすべて合うか（「かつ」）。
 *
 * @param today 今日（YYYY-MM-DD・日本時間）。`$today`・`$today+n`・`$today-n`・`within` に使う
 * @remarks 複数を選べる選択肢は、選んだ中に値があれば「等しい」とみなす
 */
export function matchesConditions(t: TableDeclaration, conds: RuleCondition[] | undefined, data: Record<string, unknown>, today: string): boolean {
  for (const c of conds ?? []) {
    const f = t.fields.find((x) => x.key === c.field);
    if (!f) return false;
    const v = data[c.field];
    const has = (x: unknown) => (Array.isArray(v) ? v.includes(x) : v === x);
    switch (c.op) {
      case 'empty': if (!empty(v)) return false; break;
      case 'filled': if (empty(v)) return false; break;
      case 'eq': if (!has(c.value)) return false; break;
      case 'ne': if (has(c.value)) return false; break;
      case 'in': if (!(c.value as unknown[]).some((x) => has(x))) return false; break;
      case 'within': {
        if (empty(v)) return false;
        const end = shiftDay(today, c.days ?? 0);
        const [lo, hi] = (c.days ?? 0) >= 0 ? [today, end] : [end, today];
        const a = compareValues(f, v, lo); const b = compareValues(f, v, hi);
        if (a === null || b === null || a < 0 || b > 0) return false;
        break;
      }
      case 'before':
      case 'after': {
        if (empty(v)) return false;
        const n = todayOffset(c.value);
        const target = n === null ? c.value : shiftDay(today, n);
        const cmp = compareValues(f, v, target);
        if (cmp === null || (c.op === 'before' ? cmp >= 0 : cmp <= 0)) return false;
        break;
      }
    }
  }
  return true;
}

/** 日付・日時・数を比べる。日付と日時は、日時を日本時間の日付にして比べる。 */
function compareValues(f: FieldDeclaration, a: unknown, b: unknown): number | null {
  if (f.type === 'number') return Number(a) - Number(b);
  const day = (x: unknown) => {
    const s = String(x);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : new Date(Date.parse(s) + 9 * 3_600_000).toISOString().slice(0, 10);
  };
  if (f.type === 'date' || /^\d{4}-\d{2}-\d{2}$/.test(String(b))) return day(a).localeCompare(day(b));
  const x = Date.parse(String(a)); const y = Date.parse(String(b));
  return Number.isNaN(x) || Number.isNaN(y) ? null : x - y;
}

/**
 * 変わったときの決まりが、この書き込みで動くか（第50.6.1節）。
 *
 * @param before 書く前の値（足したときは `null`）
 */
export function changeTriggers(when: RuleTrigger, before: Record<string, unknown> | null, after: Record<string, unknown>): boolean {
  if (when.kind === 'created') return before === null;
  if (when.kind !== 'changed' || before === null) return false;
  const was = JSON.stringify(before[when.field] ?? null);
  const now = JSON.stringify(after[when.field] ?? null);
  if (was === now) return false;
  if (when.to === undefined) return true;
  const v = after[when.field];
  return Array.isArray(v) ? v.includes(when.to) && !(Array.isArray(before[when.field]) && (before[when.field] as unknown[]).includes(when.to)) : v === when.to;
}

/** 知らせの文の `{項目の名前}` に、記録の見せる値を入れる。値はデータとして入れる（不変則 I-6）。 */
export function renderRuleText(t: TableDeclaration, text: string, values: Record<string, unknown>, labels: Record<string, string>): string {
  return text.replace(/\{([^{}]{1,40})\}/g, (whole, name: string) => {
    const f = fieldOf(t, name);
    if (!f) return whole;
    const v = values[f.key];
    if (v === null || v === undefined || v === '') return '（なし）';
    if (typeof v === 'string' && labels[v]) return labels[v]!;
    if (f.type === 'datetime' && typeof v === 'string') return new Date(v).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', dateStyle: 'short', timeStyle: 'short' });
    if (typeof v === 'boolean') return v ? 'はい' : 'いいえ';
    if (Array.isArray(v)) return v.join('・');
    if (f.type === 'location') return locationText(v) || '（なし）';
    return f.unit && typeof v === 'number' ? `${v} ${f.unit}` : String(v);
  }).replace(/[\r\n]+/g, ' ');
}
