/**
 * @file プロジェクトの日付の計算（仕様書 第62.5節・第62.7節）。推論を使わない、プログラムの計算だけを置く。
 *
 * - **日付を置く**: つながり（前の作業が終わってから始める）と会社の営業日から、作業の始める日と期日を置く。
 *   人が決めた日付は動かさず、前の作業と重なれば「重なり」として返す
 * - **見込み**: 進み具合（状態・残り）から、作業ごとの終わる見込みを出す
 * - **遅れ**: 期日を過ぎた・始める日を過ぎても始まっていない・期日に間に合わない見込み、の 3 つと、
 *   後ろの作業・節目・プロジェクトの期日への響き（小・中・大）と、はみ出す営業日の数
 * - **クリティカルパス**: 余裕の無い作業（遅れればそのまま期日が遅れる道筋）
 *
 * 日付は `YYYY-MM-DD`（日本時間の日付）で持つ。見込みの日数は営業日で数え、始める日を 1 日目とする。
 */

import type { ProjectImpact, ProjectTaskKind, ProjectTaskStatus } from '@m2office/shared';

/** その日が会社の営業日か。 */
export type BusinessDay = (day: string) => boolean;

/** 計算に使う作業 1 つ。 */
export interface PlanTask {
  id: string;
  kind: ProjectTaskKind;
  parentId: string | null;
  startOn: string | null;
  startByPerson: boolean;
  dueOn: string | null;
  dueByPerson: boolean;
  estimateDays: number;
  status: ProjectTaskStatus;
  remainingDays: number | null;
  /** 終わった日（日本時間。終わっていなければ `null`）。 */
  doneOn: string | null;
}

/** つながり 1 つ。 */
export interface PlanLink {
  fromId: string;
  toId: string;
}

/** 回りすぎを止める上限（日）。どんな計画でも届かない大きさにする。 */
const MAX_DAYS = 5000;

/** 日付に日を足す。 */
export function addCalendarDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/** その日か、その後のいちばん近い営業日。 */
export function onOrAfter(day: string, biz: BusinessDay): string {
  let d = day;
  for (let i = 0; i < MAX_DAYS && !biz(d); i++) d = addCalendarDays(d, 1);
  return d;
}

/** その日か、その前のいちばん近い営業日。 */
export function onOrBefore(day: string, biz: BusinessDay): string {
  let d = day;
  for (let i = 0; i < MAX_DAYS && !biz(d); i++) d = addCalendarDays(d, -1);
  return d;
}

/** 営業日で n 日進める（n が負なら戻る）。営業日でない日から始めたときは、まず近い営業日に寄せる。 */
export function addBusinessDays(day: string, n: number, biz: BusinessDay): string {
  let d = n >= 0 ? onOrAfter(day, biz) : onOrBefore(day, biz);
  const step = n >= 0 ? 1 : -1;
  for (let left = Math.abs(n), i = 0; left > 0 && i < MAX_DAYS; i++) {
    d = addCalendarDays(d, step);
    if (biz(d)) left -= 1;
  }
  return d;
}

/** a から b までの営業日の数（a は数えず b は数える。b が前なら負）。 */
export function businessDaysBetween(a: string, b: string, biz: BusinessDay): number {
  if (a === b) return 0;
  const [from, to, sign] = a < b ? [a, b, 1] : [b, a, -1];
  let n = 0;
  let d = from;
  for (let i = 0; i < MAX_DAYS && d < to; i++) {
    d = addCalendarDays(d, 1);
    if (biz(d)) n += 1;
  }
  return n * sign;
}

/** 見込みの日数から期日を出す（始める日を 1 日目とする。0 日なら始める日）。 */
export function finishFrom(start: string, days: number, biz: BusinessDay): string {
  return addBusinessDays(start, Math.max(0, days - 1), biz);
}

/**
 * つながりを、前から後ろへの順に並べる。輪があれば、輪に入る作業の ID を返す。
 */
export function topoOrder(ids: string[], links: PlanLink[]): { order: string[]; cycle: string[] } {
  const inDeg = new Map(ids.map((id) => [id, 0]));
  const next = new Map<string, string[]>();
  for (const l of links) {
    if (!inDeg.has(l.fromId) || !inDeg.has(l.toId)) continue;
    inDeg.set(l.toId, (inDeg.get(l.toId) ?? 0) + 1);
    next.set(l.fromId, [...(next.get(l.fromId) ?? []), l.toId]);
  }
  const queue = ids.filter((id) => inDeg.get(id) === 0);
  const order: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const t of next.get(id) ?? []) {
      inDeg.set(t, inDeg.get(t)! - 1);
      if (inDeg.get(t) === 0) queue.push(t);
    }
  }
  return { order, cycle: ids.filter((id) => !order.includes(id)) };
}

/** 足すと輪になるつながりか。 */
export function makesCycle(ids: string[], links: PlanLink[], add: PlanLink): boolean {
  return add.fromId === add.toId || topoOrder(ids, [...links, add]).cycle.length > 0;
}

/** 日付を置いた結果。 */
export interface Placement {
  /** 置き直した作業（日付が変わったものだけ）。 */
  changed: { id: string; startOn: string; dueOn: string }[];
  /** 人が決めた日付が、前の作業の終わりより前にあるもの（重なり）。 */
  conflicts: { id: string; earliest: string }[];
  /** いちばん遅い期日（作業が無ければ `null`）。 */
  finish: string | null;
}

/**
 * つながりと営業日から、作業の日付を置く（第62.5節）。
 *
 * - 前の作業が無い作業は、いまの始める日（無ければ `base`）のまま
 * - 前の作業がある作業は、前の作業の期日の次の営業日より前には始めない（後ろへずらす。前へは引き寄せない）
 * - 人が決めた日付は動かさない。前の作業と重なれば `conflicts` に入れる
 * - 節目は、前の作業の期日のうちいちばん遅い日（前の作業が無ければ、いまの日付）
 * - 終わった作業は動かさない
 */
export function placeDates(tasks: PlanTask[], links: PlanLink[], base: string, biz: BusinessDay): Placement {
  const byId = new Map(tasks.map((t) => [t.id, { ...t }]));
  const { order } = topoOrder(tasks.map((t) => t.id), links);
  const prev = new Map<string, string[]>();
  for (const l of links) if (byId.has(l.fromId) && byId.has(l.toId)) prev.set(l.toId, [...(prev.get(l.toId) ?? []), l.fromId]);
  const changed: Placement['changed'] = [];
  const conflicts: Placement['conflicts'] = [];
  for (const id of order) {
    const t = byId.get(id)!;
    if (t.status === 'done') continue;
    const preds = (prev.get(id) ?? []).map((p) => byId.get(p)!).filter((p) => p.dueOn);
    const after = preds.length ? preds.map((p) => p.dueOn!).sort().at(-1)! : null;
    const before = { start: t.startOn, due: t.dueOn };
    if (t.kind === 'milestone') {
      if (!t.dueByPerson && after) t.dueOn = after;
      if (!t.dueOn) t.dueOn = onOrAfter(base, biz);
      if (t.dueByPerson && after && after > t.dueOn) conflicts.push({ id, earliest: after });
      t.startOn = t.dueOn;
    } else {
      const earliest = after ? addBusinessDays(after, 1, biz) : null;
      if (t.startByPerson) {
        if (!t.startOn) t.startOn = onOrAfter(earliest ?? base, biz);
        if (earliest && earliest > t.startOn) conflicts.push({ id, earliest });
      } else {
        const own = t.startOn ? onOrAfter(t.startOn, biz) : onOrAfter(base, biz);
        t.startOn = earliest && earliest > own ? earliest : own;
      }
      if (!t.dueByPerson || !t.dueOn) t.dueOn = finishFrom(t.startOn, Math.max(1, t.estimateDays), biz);
      else if (t.dueOn < t.startOn) conflicts.push({ id, earliest: t.startOn });
    }
    if (before.start !== t.startOn || before.due !== t.dueOn) changed.push({ id, startOn: t.startOn!, dueOn: t.dueOn! });
  }
  const dues = [...byId.values()].map((t) => t.dueOn).filter((d): d is string => !!d).sort();
  return { changed, conflicts, finish: dues.at(-1) ?? null };
}

/** 作業ごとの終わる見込み。 */
export interface Forecast {
  /** 作業の ID → 終わる見込みの日。 */
  finish: Map<string, string>;
  /** プロジェクトが終わる見込みの日。 */
  end: string | null;
}

/**
 * 進み具合から、作業ごとの終わる見込みを出す（第62.7節）。
 *
 * - 終わった作業は、終わった日
 * - 未着手は、始める日と今日と前の作業の見込みのうち遅い日から、見込みの日数（残りが分かれば残り）
 * - 進行中・確認待ち・止まっているは、残りが分かれば今日から残り。分からなければ期日どおり（期日を過ぎていれば今日）
 */
export function forecast(tasks: PlanTask[], links: PlanLink[], today: string, biz: BusinessDay): Forecast {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const prev = new Map<string, string[]>();
  for (const l of links) if (byId.has(l.fromId) && byId.has(l.toId)) prev.set(l.toId, [...(prev.get(l.toId) ?? []), l.fromId]);
  const finish = new Map<string, string>();
  const todayBiz = onOrAfter(today, biz);
  for (const id of topoOrder(tasks.map((t) => t.id), links).order) {
    const t = byId.get(id)!;
    const predEnd = (prev.get(id) ?? []).map((p) => finish.get(p)).filter((d): d is string => !!d).sort().at(-1) ?? null;
    let f: string;
    if (t.status === 'done') f = t.doneOn ?? t.dueOn ?? today;
    else if (t.kind === 'milestone') f = [t.dueOn ?? todayBiz, predEnd ?? ''].sort().at(-1)!;
    else if (t.status === 'todo') {
      const starts = [t.startOn ?? todayBiz, todayBiz, predEnd ? addBusinessDays(predEnd, 1, biz) : ''].sort();
      f = finishFrom(starts.at(-1)!, Math.max(1, t.remainingDays ?? t.estimateDays), biz);
    } else if (t.remainingDays !== null) f = finishFrom(todayBiz, Math.max(1, t.remainingDays), biz);
    else f = t.dueOn && t.dueOn >= todayBiz ? t.dueOn : todayBiz;
    finish.set(id, f);
  }
  const all = [...finish.values()].sort();
  return { finish, end: all.at(-1) ?? null };
}

/** 余裕の無い作業（クリティカルパス）。計画の日付で見る。 */
export function criticalPath(tasks: PlanTask[], links: PlanLink[], projectDue: string | null, biz: BusinessDay): Set<string> {
  const byId = new Map(tasks.filter((t) => t.dueOn).map((t) => [t.id, t]));
  if (!byId.size) return new Set();
  const next = new Map<string, string[]>();
  for (const l of links) if (byId.has(l.fromId) && byId.has(l.toId)) next.set(l.fromId, [...(next.get(l.fromId) ?? []), l.toId]);
  // 計画の終わりと期日のうち早いほうに対して余裕を見る（期日に余裕があっても、いちばん長い道筋を返す）
  const planEnd = [...byId.values()].map((t) => t.dueOn!).sort().at(-1)!;
  const end = projectDue && projectDue < planEnd ? projectDue : planEnd;
  const latestFinish = new Map<string, string>();
  const order = topoOrder([...byId.keys()], links.filter((l) => byId.has(l.fromId) && byId.has(l.toId))).order.reverse();
  for (const id of order) {
    const t = byId.get(id)!;
    const succ = next.get(id) ?? [];
    let lf = end;
    for (const s of succ) {
      const st = byId.get(s)!;
      const lfS = latestFinish.get(s)!;
      const lsS = st.kind === 'milestone' ? lfS : addBusinessDays(lfS, -(Math.max(1, st.estimateDays) - 1), biz);
      const candidate = st.kind === 'milestone' ? lsS : addBusinessDays(lsS, -1, biz);
      if (candidate < lf) lf = candidate;
    }
    latestFinish.set(id, lf);
  }
  const out = new Set<string>();
  for (const [id, t] of byId) {
    if (t.status === 'done') continue;
    if (businessDaysBetween(t.dueOn!, latestFinish.get(id)!, biz) <= 0) out.add(id);
  }
  return out;
}

/** 見つけた遅れ 1 つ。 */
export interface FoundDelay {
  taskId: string;
  kind: 'overdue' | 'not_started' | 'late_forecast';
  impact: ProjectImpact;
  /** 作業の期日から、終わる見込みまでの営業日。 */
  lateDays: number;
  /** 節目かプロジェクトの期日からはみ出す営業日（はみ出さなければ 0）。 */
  slipDays: number;
  /** 響く節目の ID（無ければ `null`）。プロジェクトの期日に響くなら `'project'`。 */
  hits: string | null;
}

/**
 * 遅れを見つけ、後ろへの響きを決める（第62.7節）。
 *
 * - 大: 後ろにつながる節目か、プロジェクトの期日に間に合わない
 * - 中: 後ろの作業の始める日が、計画より遅れる
 * - 小: どちらにも響かない
 */
export function findDelays(tasks: PlanTask[], links: PlanLink[], projectDue: string | null, today: string, biz: BusinessDay): FoundDelay[] {
  const fc = forecast(tasks, links, today, biz);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const next = new Map<string, string[]>();
  for (const l of links) if (byId.has(l.fromId) && byId.has(l.toId)) next.set(l.fromId, [...(next.get(l.fromId) ?? []), l.toId]);
  const descendants = (id: string): string[] => {
    const seen = new Set<string>();
    const stack = [...(next.get(id) ?? [])];
    while (stack.length) {
      const d = stack.pop()!;
      if (seen.has(d)) continue;
      seen.add(d);
      stack.push(...(next.get(d) ?? []));
    }
    return [...seen];
  };
  const out: FoundDelay[] = [];
  for (const t of tasks) {
    if (t.kind !== 'task' || t.status === 'done' || !t.dueOn) continue;
    // 親の作業は、小さな作業の遅れで見る
    if (tasks.some((c) => c.parentId === t.id)) continue;
    const f = fc.finish.get(t.id)!;
    const kind = t.dueOn < today ? 'overdue' : t.status === 'todo' && t.startOn && t.startOn < today ? 'not_started' : f > t.dueOn ? 'late_forecast' : null;
    if (!kind) continue;
    const lateDays = Math.max(0, businessDaysBetween(t.dueOn, f > today ? f : onOrAfter(today, biz), biz));
    const desc = descendants(t.id);
    let impact: ProjectImpact = 'small';
    let slipDays = 0;
    let hits: string | null = null;
    for (const d of desc) {
      const dt = byId.get(d)!;
      const df = fc.finish.get(d)!;
      if (dt.kind === 'milestone' && dt.dueOn && df > dt.dueOn) {
        const s = businessDaysBetween(dt.dueOn, df, biz);
        if (s > slipDays) { slipDays = s; hits = d; }
        impact = 'large';
      } else if (impact === 'small' && dt.kind === 'task' && dt.status === 'todo' && dt.startOn) {
        const predEnd = fc.finish.get(t.id)!;
        if (addBusinessDays(predEnd, 1, biz) > dt.startOn) impact = 'medium';
      }
    }
    // プロジェクトの期日: この作業か、後ろの作業の見込みが期日を越える
    if (projectDue) {
      const ends = [f, ...desc.map((d) => fc.finish.get(d)!)].sort();
      const last = ends.at(-1)!;
      if (last > projectDue) {
        const s = businessDaysBetween(projectDue, last, biz);
        if (s >= slipDays) { slipDays = s; hits = 'project'; }
        impact = 'large';
      }
    }
    out.push({ taskId: t.id, kind, impact, lateDays, slipDays, hits });
  }
  return out;
}
