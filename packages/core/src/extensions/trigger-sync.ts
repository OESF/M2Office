/**
 * @file 拡張機能の時刻の入口を、入れた人の定時実行にそろえる（仕様書 第54.5.1節）。
 *
 * ワーカーが会社ごとに 1 分ごとに呼ぶ。入口のある拡張機能が入っていれば定時実行を作り、使えなくなれば止め（消さない）、
 * 戻れば動かし、入口が無くなれば消す。版を上げて規則が変わっても、人が時刻を変えたものは上書きしない。
 */

import { randomUUID } from 'node:crypto';
import type { Schedule, ScheduleRule } from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import { nextRunAt } from '../scheduler/rule.js';
import type { ExtensionEntry } from './hub.js';
import type { TimeTrigger } from './triggers.js';

/** そろえた結果（記録と自動テストのため）。 */
export interface TriggerSyncResult {
  created: number;
  updated: number;
  paused: number;
  resumed: number;
  removed: number;
}

/** 入口の定時実行の既定の時間帯（会社ごとの時間帯は持たない。第6.5.1節）。 */
const TIMEZONE = 'Asia/Tokyo';

/** 規則が同じか。データベース（jsonb）から読むと項目の順が変わるので、順によらず比べる。 */
const same = (a: ScheduleRule, b: ScheduleRule) => {
  const x = a as unknown as Record<string, unknown>;
  const y = b as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
  return [...keys].every((k) => x[k] === y[k]);
};

/**
 * 会社の拡張機能の時刻の入口を、定時実行にそろえる。
 *
 * @param entries 会社から見た拡張機能（`hub.forTenant(...).entries`）
 * @remarks
 * テナント境界: 読み書きするのはその会社の定時実行だけ（不変則 I-2）。実行の主は、拡張機能を入れた人（`installedBy`）。
 * 入れた人の記録が無いもの（内蔵の拡張）は作らない。実行するときの確かめ（使えるか・利用範囲・接続）は、ふつうの定時実行と同じく起動役が行う
 */
export async function syncExtensionTriggers(
  repo: Pick<Repository, 'listSchedules' | 'createSchedule' | 'updateSchedule' | 'deleteSchedule' | 'findUserById'>,
  tenantId: string, entries: readonly ExtensionEntry[], now: Date = new Date(),
): Promise<TriggerSyncResult> {
  const out: TriggerSyncResult = { created: 0, updated: 0, paused: 0, resumed: 0, removed: 0 };
  const existing = (await repo.listSchedules(tenantId, null)).filter((s) => s.trigger);
  const wanted = new Set<string>();
  for (const e of entries) {
    const triggers = (e.pkg.triggers ?? []).filter((t): t is TimeTrigger => t.kind === 'time');
    const installedBy = e.installed?.installedBy;
    if (triggers.length === 0 || !installedBy || installedBy === 'system' || e.origin === 'builtin') continue;
    for (const t of triggers) {
      const id = `${e.pkg.manifest.id}\u0000${t.key}`;
      wanted.add(id);
      const def = e.pkg.agents.find((a) => a.id === t.agent);
      if (!def) continue;
      const cur = existing.find((s) => s.trigger!.extensionId === e.pkg.manifest.id && s.trigger!.key === t.key);
      const input = t.request ? { request: t.request } : {};
      if (!cur) {
        // 入れた人がいなければ作らない（退職して消えた人など）
        if (!(await repo.findUserById(tenantId, installedBy))) continue;
        const s: Schedule = {
          id: randomUUID(), tenantId, userId: installedBy, agentId: t.agent, agentVersion: def.version, input,
          rule: t.rule, timezone: TIMEZONE, enabled: e.active, nextRunAt: nextRunAt(t.rule, TIMEZONE, now), lastRunAt: null,
          createdBy: installedBy, createdAt: now.toISOString(),
          trigger: { extensionId: e.pkg.manifest.id, key: t.key, rule: t.rule, ...(e.active ? {} : { paused: true }) },
        };
        try {
          await repo.createSchedule(s);
          out.created++;
        } catch (err) {
          // ほかのワーカーが先に作った（入口 1 つに 1 つの一意の索引）。次の回でそろえる
          if ((err as { code?: string }).code !== '23505') throw err;
        }
        continue;
      }
      const trig = cur.trigger!;
      // 人が時刻を変えていなければ（いまの規則が前の宣言のまま）、新しい宣言に合わせる
      const edited = !same(cur.rule, trig.rule);
      const rule = edited ? cur.rule : t.rule;
      let enabled = cur.enabled;
      let paused = trig.paused === true;
      // M2Office が止めたものだけを戻す（人が止めたものは止めたまま）
      if (!e.active && cur.enabled) { enabled = false; paused = true; out.paused++; }
      else if (e.active && !cur.enabled && paused) { enabled = true; paused = false; out.resumed++; }
      const changed = !same(rule, cur.rule) || !same(t.rule, trig.rule) || enabled !== cur.enabled || paused !== (trig.paused === true)
        || cur.agentVersion !== def.version || JSON.stringify(cur.input) !== JSON.stringify(input);
      if (!changed) continue;
      await repo.updateSchedule({
        ...cur, rule, enabled, agentVersion: def.version, input,
        nextRunAt: !same(rule, cur.rule) || (enabled && !cur.enabled) ? nextRunAt(rule, cur.timezone, now) : cur.nextRunAt,
        trigger: { extensionId: trig.extensionId, key: trig.key, rule: t.rule, ...(paused ? { paused: true } : {}) },
      });
      if (!same(rule, cur.rule) || !same(t.rule, trig.rule) || cur.agentVersion !== def.version || JSON.stringify(cur.input) !== JSON.stringify(input)) out.updated++;
    }
  }
  // 入口が無くなった（拡張機能を外した・消した・入口を除いた）ものは消す
  for (const s of existing) {
    if (wanted.has(`${s.trigger!.extensionId}\u0000${s.trigger!.key}`)) continue;
    if (await repo.deleteSchedule(tenantId, s.id)) out.removed++;
  }
  return out;
}
