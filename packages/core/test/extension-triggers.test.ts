/**
 * @file 拡張機能の時刻の入口の単体テスト（仕様書 第54.5.1節）。
 *
 * - `triggers/*.json` を読み、規則と始める業務を確かめる（同じ拡張機能の業務だけ・5 まで）
 * - `SKILL.md` の拡張機能に入口を置くと、読み込んだ箱に入る
 * - 入れた人の定時実行にそろえる。使えなくなれば止め、戻れば動かし、入口が無くなれば消す。人が変えた時刻と、人が止めたものは上書きしない
 * - AI が作るときに入口を書けば、表を持たない業務も作れる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Schedule } from '@m2office/shared';
import {
  BUILTIN_TOOLS, ToolRegistry, decodeFiles, loadExtensionFiles, readTriggers, syncExtensionTriggers,
  type ExtensionEntry, type ExtensionFiles, type ExtensionPackage,
} from '../src/index.js';
import { DRAFT, fakeLlm, setup } from './builder-fixtures.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const enc = (s: string) => new TextEncoder().encode(s);

/** 入口を 1 つ持つ、SKILL.md だけの拡張機能。 */
function withTrigger(trigger: object): ExtensionFiles {
  const skill = '---\nname: weekly-plan\ndescription: 週の段取りをまとめる\nallowed-tools: calendar.list tasks.list\nmetadata:\n  m2office-id: skill.weekly-plan\n---\n# 週の段取り\n今週の予定と ToDo をまとめる。\n';
  return new Map([['SKILL.md', enc(skill)], ['triggers/monday.json', enc(JSON.stringify(trigger))]]);
}

test('入口のファイルを読み、規則と始める業務を確かめる', () => {
  const files = (o: Record<string, object>) => new Map(Object.entries(o).map(([k, v]) => [k, JSON.stringify(v)]));
  const ok = readTriggers(files({ 'triggers/monday.json': { name: '週の段取り', when: { every: 'weekly', weekday: 1, time: '09:00' }, request: '今週をまとめて' } }), 'skill.x', ['x']);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.triggers, [{ key: 'monday', name: '週の段取り', kind: 'time', rule: { kind: 'weekly', weekday: 1, hour: 9, minute: 0 }, agent: 'skill.x:x', request: '今週をまとめて' }]);
  assert.deepEqual(readTriggers(files({ 'triggers/a.json': { name: '朝', when: { every: 'business', time: '08:30' } } }), 'e', ['x']).triggers[0]!.rule, { kind: 'business', hour: 8, minute: 30 });

  const bad = readTriggers(files({
    'triggers/b.json': { name: '朝', when: { every: 'hourly', time: '9:00' } },
    'triggers/c.json': { name: '別', when: { every: 'daily', time: '09:00' }, agent: 'other' },
    'triggers/d.json': { name: '曜日なし', when: { every: 'weekly', time: '09:00' } },
  }), 'e', ['x', 'y']);
  assert.equal(bad.triggers.length, 0);
  assert.ok(bad.problems.some((p) => p.includes('when.time')));
  assert.ok(bad.problems.some((p) => p.includes('この拡張機能の業務ではありません')), 'ほかの業務は始めない');
  assert.ok(bad.problems.some((p) => p.includes('weekday')));
  const many = readTriggers(files(Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [`triggers/t${i}.json`, { name: `入口${i}`, when: { every: 'daily', time: '09:00' } }]))), 'e', ['x']);
  assert.ok(many.problems.some((p) => p.includes('5 まで')));
});

test('SKILL.md の拡張機能に置いた入口が、読み込んだ箱に入る', () => {
  const res = loadExtensionFiles(withTrigger({ name: '週の段取り', when: { every: 'weekly', weekday: 1, time: '09:00' }, request: '今週をまとめて' }), registry);
  assert.deepEqual(res.problems, []);
  assert.equal(res.pkg!.triggers?.[0]?.agent, res.pkg!.agents[0]!.id);
  assert.match(res.pkg!.agents[0]!.id, /^skill\.weekly-plan:/);
  const broken = loadExtensionFiles(withTrigger({ name: '週の段取り', when: { every: 'weekly', time: '09:00' } }), registry);
  assert.ok(broken.problems.some((p) => p.includes('weekday')), '入口が読めなければ取り込まない');
});

test('入れた人の定時実行にそろえる。止める・戻す・消す。人が変えた時刻と人が止めたものは上書きしない', async () => {
  const pkg = loadExtensionFiles(withTrigger({ name: '週の段取り', when: { every: 'weekly', weekday: 1, time: '09:00' }, request: '今週をまとめて' }), registry).pkg!;
  let schedules: Schedule[] = [];
  const repo = {
    listSchedules: async (t: string) => schedules.filter((s) => s.tenantId === t),
    createSchedule: async (s: Schedule) => { schedules.push(structuredClone(s)); },
    updateSchedule: async (s: Schedule) => { schedules = schedules.map((x) => (x.id === s.id ? structuredClone(s) : x)); },
    deleteSchedule: async (_t: string, id: string) => { const n = schedules.length; schedules = schedules.filter((s) => s.id !== id); return schedules.length < n; },
    findUserById: async (_t: string, id: string) => (id === 'u-admin' ? { id } : null) as never,
  };
  const entry = (p: ExtensionPackage, active: boolean, installedBy = 'u-admin'): ExtensionEntry => ({
    pkg: p, origin: 'private', needsReconsent: false, unmet: [], active,
    installed: { tenantId: 't', extensionId: p.manifest.id, version: p.manifest.version, consentedPermissions: { tools: [], max_risk_level: 'read' }, installedBy, installedAt: '', enabled: active },
  });
  const now = new Date('2026-12-13T03:00:00.000Z');

  assert.equal((await syncExtensionTriggers(repo, 't', [entry(pkg, true)], now)).created, 1);
  const s = schedules[0]!;
  assert.equal(s.userId, 'u-admin', '入れた人の定時実行');
  assert.equal(s.agentId, pkg.agents[0]!.id);
  assert.deepEqual(s.input, { request: '今週をまとめて' });
  assert.deepEqual(s.rule, { kind: 'weekly', weekday: 1, hour: 9, minute: 0 });
  assert.equal(s.enabled, true);
  assert.equal(s.nextRunAt, '2026-12-14T00:00:00.000Z', '次の月曜の 9 時（日本時間）');
  assert.deepEqual(await syncExtensionTriggers(repo, 't', [entry(pkg, true)], now), { created: 0, updated: 0, paused: 0, resumed: 0, removed: 0 }, '変わらなければ何もしない');
  // データベースから読むと規則の項目の順が変わる。それでも変わったとはみなさない
  const sorted = { hour: 9, kind: 'weekly', minute: 0, weekday: 1 } as unknown as Schedule['rule'];
  schedules[0] = { ...schedules[0]!, rule: sorted, trigger: { ...schedules[0]!.trigger!, rule: sorted } };
  assert.deepEqual(await syncExtensionTriggers(repo, 't', [entry(pkg, true)], now), { created: 0, updated: 0, paused: 0, resumed: 0, removed: 0 }, '項目の順の違いは変わったとみなさない');

  // 切ったら止め（消さない）、戻したら動かす
  assert.equal((await syncExtensionTriggers(repo, 't', [entry(pkg, false)], now)).paused, 1);
  assert.equal(schedules[0]!.enabled, false);
  assert.equal((await syncExtensionTriggers(repo, 't', [entry(pkg, true)], now)).resumed, 1);
  assert.equal(schedules[0]!.enabled, true);

  // 人が止めたものは戻さない
  schedules[0] = { ...schedules[0]!, enabled: false };
  await syncExtensionTriggers(repo, 't', [entry(pkg, true)], now);
  assert.equal(schedules[0]!.enabled, false, '人が止めたものは止めたまま');
  schedules[0] = { ...schedules[0]!, enabled: true };

  // 版を上げて規則が変わったら合わせる。人が時刻を変えていたら上書きしない
  const v2 = loadExtensionFiles(withTrigger({ name: '週の段取り', when: { every: 'weekly', weekday: 1, time: '08:00' }, request: '今週をまとめて' }), registry).pkg!;
  assert.equal((await syncExtensionTriggers(repo, 't', [entry(v2, true)], now)).updated, 1);
  assert.deepEqual(schedules[0]!.rule, { kind: 'weekly', weekday: 1, hour: 8, minute: 0 });
  schedules[0] = { ...schedules[0]!, rule: { kind: 'weekly', weekday: 2, hour: 10, minute: 0 } };
  const v3 = loadExtensionFiles(withTrigger({ name: '週の段取り', when: { every: 'daily', time: '07:00' }, request: '今週をまとめて' }), registry).pkg!;
  await syncExtensionTriggers(repo, 't', [entry(v3, true)], now);
  assert.deepEqual(schedules[0]!.rule, { kind: 'weekly', weekday: 2, hour: 10, minute: 0 }, '人が変えた時刻はそのまま');
  assert.deepEqual(schedules[0]!.trigger!.rule, { kind: 'daily', hour: 7, minute: 0 }, '宣言の規則は覚え直す');

  // 外したら消す。入れた人がいなければ作らない。内蔵のものは作らない
  assert.equal((await syncExtensionTriggers(repo, 't', [], now)).removed, 1);
  assert.equal(schedules.length, 0);
  assert.equal((await syncExtensionTriggers(repo, 't', [entry(pkg, true, 'u-gone')], now)).created, 0);
  assert.equal((await syncExtensionTriggers(repo, 't', [{ ...entry(pkg, true), origin: 'builtin' }], now)).created, 0);
});

test('AI が作るときに時刻の入口を書けば、表を持たない業務も作れる', async () => {
  const s = setup();
  const answer = {
    ...DRAFT, name: 'weekly-plan', title: '週の段取り', tables: [], screens: [], rules: [], tools: ['calendar.list', 'tasks.list'],
    instructions: '今週の予定と期限の近い ToDo をまとめる。',
    triggers: [{ key: 'monday', name: '週の段取り', when: { every: 'weekly', weekday: 1, time: '09:00' }, request: '今週の予定と ToDo をまとめて' }],
  };
  const made = await s.builder.build('t1', { userId: 'u-admin', admin: true }, '毎週月曜の朝に、今週の予定と ToDo をまとめて', fakeLlm([JSON.stringify(answer)]));
  assert.ok(made.ok, JSON.stringify(made));
  const files = s.privates.find((p) => p.extensionId === 'skill.weekly-plan')!;
  const pkg = loadExtensionFiles(decodeFiles(files.files), registry).pkg;
  assert.equal(pkg?.triggers?.[0]?.key, 'monday');
  assert.deepEqual(pkg?.triggers?.[0]?.rule, { kind: 'weekly', weekday: 1, hour: 9, minute: 0 });
});
