/**
 * @file 余力の判断（仕様書 第23.8.7節「業務の待ちと余力」）。直近 7 日の業務の待ちとサーバーの資源から、
 * 「同時に動かす数を増やす」「サーバーを大きくする」のどちらが要るかを、理由の数を添えて決める。
 *
 * 待ちが多いだけならサーバーは足りていて、同時に動かす数の設定が狭い。資源が足りないまま数を増やすと、全体が遅くなる。
 * この 2 つを人が見分けなくて済むよう、決まりで判断する（AI に作らせない。毎回同じ答えにする）。
 * 1 度だけ混んだ日で騒がないよう、続いているかを日の数で見る。
 */

import type { CapacityKind, CapacityView, CapacityWeek, RunQueueNow, RunQueuePoint } from '@m2office/shared';

/** 判断の決まりの数（第23.8.7節「業務の待ちと余力」の表）。 */
export const CAPACITY_RULES = {
  /** 混んだ日（1 分以上の待ちが、合わせて 10 分以上あった日）が、7 日のうちこの数以上なら、待ちが続いているとする。 */
  busyDays: 3,
  /** 判断を始めるまでの記録の長さ（3 日）。 */
  recordMs: 3 * 86_400_000,
  /** メモリーの使用の、7 日の平均（%）。 */
  memory: 75,
  /** Swap を平均 10% 以上使った日の数。 */
  swapDays: 5,
  /** CPU の負荷が、1 時間の平均でコアの数以上だった時間の数。 */
  cpuHours: 3,
  /** ディスクの使用（%。いちばん新しい値）。80% からは、サーバーの資源の注意が受け持つ。 */
  disk: 70, diskHandled: 80,
  /** 同時に動かす数を、1 度に増やす数。 */
  step: 2,
  /** ワーカーの記録がこれより古ければ、いまの様子とみなさない（記録は 1 分ごと）。 */
  freshMs: 3 * 60_000,
} as const;

const pct = (v: number) => `${Math.round(v)}%`;
/** 待った長さ（1 分未満は秒）。 */
const span = (s: number) => (s < 60 ? `${Math.round(s)} 秒` : `${Math.round(s / 60).toLocaleString('ja-JP')} 分`);

/** いまの待ちの様子。ワーカーの記録が無いか古ければ `null`（止まっているかもしれない。推測しない）。 */
export function queueNow(week: CapacityWeek | null | undefined, now: number = Date.now()): RunQueueNow | null {
  const q = week?.now;
  return q && now - Date.parse(q.at) <= CAPACITY_RULES.freshMs ? q : null;
}

/** サーバーの資源が足りないと言える理由（無ければ空）。ディスクは分けて返す（足すのはサーバーの大きさではなく容量のことがあるため）。 */
function shortage(w: CapacityWeek, now: number): { machine: string[]; disk: string | null } {
  const machine: string[] = [];
  const long = w.machineSince !== null && now - Date.parse(w.machineSince) >= CAPACITY_RULES.recordMs;
  if (long && w.memory !== null && w.memory > CAPACITY_RULES.memory) machine.push(`メモリーの使用が平均 ${pct(w.memory)}`);
  if (w.swapDays !== null && w.swapDays >= CAPACITY_RULES.swapDays) machine.push(`Swap を使った日が ${w.swapDays} 日`);
  if (w.cpuHours >= CAPACITY_RULES.cpuHours) machine.push(`CPU の負荷が 100% 以上の時間が ${w.cpuHours} 時間`);
  return { machine, disk: w.disk !== null && w.disk > CAPACITY_RULES.disk ? `ディスクの使用が ${pct(w.disk)}` : null };
}

/**
 * 余力を判断する。
 *
 * @param week 直近 7 日のまとめ（`capacity_week()`）
 * @param o.onsite ローカルの形か。会社が 1 つなので、1 社の上限で待つことも、サーバー全体の待ちとして扱う
 * @returns 判断。`action` があるもの（`lanes`・`server`・`both`・`disk`）だけが、することのある判断
 *
 * @example
 * ```ts
 * const v = capacityView(await store.capacityWeek(), { onsite: false });
 * if (v.action) console.log(v.title, v.detail, v.action);
 * ```
 */
export function capacityView(week: CapacityWeek, o: { onsite: boolean }, now: number = Date.now()): CapacityView {
  const { machine, disk } = shortage(week, now);
  const q = week.now;
  const lanesBusy = week.wait.days >= CAPACITY_RULES.busyDays;
  const heldBusy = o.onsite && week.held.days >= CAPACITY_RULES.busyDays;
  const busy = lanesBusy || heldBusy ? (lanesBusy ? week.wait : week.held) : null;
  const waits = busy ? `混んだ日が ${busy.days} 日・待ちのあった時間 ${busy.minutes.toLocaleString('ja-JP')} 分・最長 ${span(busy.maxS)}` : null;
  // ローカルの形で 1 社の上限が先に効いていれば、そちらを広げる（全体の数より大きくしても効かない）
  const lanesAction = !q ? '同時に動かす数を増やす'
    : heldBusy && !lanesBusy && q.perTenant < q.lanes ? `1 社で同時に動かす数（RUN_LANES_PER_TENANT）を ${q.perTenant} から ${Math.min(q.lanes, q.perTenant + CAPACITY_RULES.step)} に増やす`
      : `同時に動かす数（RUN_LANES）を ${q.lanes} から ${q.lanes + CAPACITY_RULES.step} に増やす`;
  const make = (kind: CapacityKind, title: string, detail: (string | null)[], action: string | null): CapacityView =>
    ({ kind, title, detail: `直近 7 日: ${detail.filter(Boolean).join('・')}`, action });

  if (waits && machine.length) {
    return make('both', 'サーバーを大きくしてから、同時に動かす数を増やす時期です', [waits, ...machine],
      `技術者と、サーバーの大きさを上げる相談をする。上げてから、${lanesAction}`);
  }
  if (machine.length) return make('server', 'サーバーを大きくする時期です', [...machine, disk], '技術者と、サーバーの大きさを上げる相談をする。急に増えたなら、先に処理の暴走や攻撃を疑う');
  if (waits) {
    return make('lanes', '同時に動かす数を増やす時期です', [waits, week.memory !== null ? `メモリーの使用は平均 ${pct(week.memory)} で余裕があります` : null],
      `サーバーは上げなくてよい。技術者に頼み、${lanesAction}。その後の 7 日で、メモリーを見る`);
  }
  if (disk && week.disk! < CAPACITY_RULES.diskHandled) return make('disk', 'ディスクを増やす時期です', [disk], '技術者と、容量を足す相談を始める');
  const calm = [
    `1 分以上の待ち ${week.wait.minutes ? `${week.wait.minutes.toLocaleString('ja-JP')} 分（最長 ${span(week.wait.maxS)}）` : 'なし'}`,
    week.held.minutes ? `1 社の上限での待ち ${week.held.minutes.toLocaleString('ja-JP')} 分` : null,
    week.memory !== null ? `メモリーの使用 平均 ${pct(week.memory)}` : null,
  ];
  const left = week.queueSince === null ? CAPACITY_RULES.recordMs : CAPACITY_RULES.recordMs - (now - Date.parse(week.queueSince));
  if (left > 0) return make('recording', `記録中です（あと ${Math.ceil(left / 86_400_000)} 日で判断します）`, calm, null);
  return make('ok', '足りています', calm, null);
}

type Num = string | number | null | undefined;
/** 推移の行から点へ（待ちは分にする。運営の置き場からも使う）。 */
export function queuePointFromRow(r: { at: Date | string; wait_s: Num; held_s: Num; running: Num; lanes: Num }): RunQueuePoint {
  const minutes = (v: Num) => Math.round(Number(v ?? 0) / 6) / 10;
  return { at: new Date(r.at).toISOString(), waitMin: minutes(r.wait_s), heldMin: minutes(r.held_s), running: Number(r.running ?? 0), lanes: Number(r.lanes ?? 0) };
}
