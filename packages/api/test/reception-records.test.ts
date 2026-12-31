/**
 * @file AI の受付の小さな残りの口（仕様書 第56.30節）の確かめ。書き出しと振り返りは受付を使える人だけ、掲示は受付の担当だけ、
 * 端末の設定に足した項目、帰るときの声の受付（渡す道具・見つかったかを受付係に言わない・会話を残さない・だれにも知らせない）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Hono } from 'hono';
import WebSocket from 'ws';
import { DEFAULT_TENANT_SETTINGS, type TenantSettings } from '@m2office/shared';
import type { AppDeps } from '../src/context.js';
import { receptionRoute } from '../src/routes/reception.js';
import { receptionKioskRoute } from '../src/routes/reception-kiosk.js';
import { attachReceptionRelay, RECEPTION_VOICE_PATH } from '../src/voice/reception-relay.js';

const settingsWith = (reception: Partial<TenantSettings['reception']>): TenantSettings =>
  ({ ...DEFAULT_TENANT_SETTINGS, company: { ...DEFAULT_TENANT_SETTINGS.company, legalName: '見本商事株式会社' }, reception: { ...DEFAULT_TENANT_SETTINGS.reception, enabled: true, ...reception } });

/** 受付の口（`user` は boss＝担当・u1＝使える人・out＝利用範囲の外）。 */
function app(user: string) {
  const queries: Record<string, unknown>[] = [];
  const lefts: unknown[] = [];
  const can = user !== 'out';
  const deps = {
    reception: {
      access: async () => (can ? {} : null),
      isDesk: async () => user === 'boss',
      exportCheckins: async (_w: unknown, q: Record<string, unknown>) => { queries.push(q); return can ? { csv: new TextEncoder().encode('\uFEFFa\r\n'), count: 1 } : null; },
      summary: async (_w: unknown, month?: string) => (can ? { month: month ?? 'latest' } : null),
      setLeft: async (_w: unknown, id: string, left: boolean) => { lefts.push([id, left]); return id === 'old' ? { error: 'お帰りの時刻は、来られた日のうちだけ残せます' } : { checkin: { id } }; },
      checkin: async () => null,
    },
    repo: { getTenantSettings: async () => settingsWith({}), getFile: async () => null },
    files: { get: async () => null },
    ai: { voiceFor: async () => ({}) },
  } as unknown as AppDeps;
  const a = new Hono<{ Variables: { ctx: unknown } }>();
  a.use('*', async (c, next) => { c.set('ctx', { tenant: { id: 't1', name: '見本' }, user: { id: user } }); await next(); });
  a.route('/v1/reception', receptionRoute(deps) as never);
  return { a, queries, lefts };
}

test('書き出しと振り返り: 絞り込みをそのまま渡し、名前を付けて保存させる。受付を使えない人には出さない', async () => {
  const { a, queries } = app('u1');
  const r = await a.request('/v1/reception/checkins/export.csv?q=%E8%A6%8B%E6%9C%AC&from=2026-12-01T00:00:00Z&to=x&inside=1');
  assert.equal(r.status, 200);
  assert.deepEqual([r.headers.get('content-type'), r.headers.get('cache-control'), r.headers.get('x-content-type-options')], ['text/csv; charset=utf-8', 'no-store', 'nosniff']);
  assert.match(decodeURIComponent(r.headers.get('content-disposition')!), /^attachment; filename\*=UTF-8''来訪の記録-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.deepEqual(queries, [{ q: '見本', from: '2026-12-01T00:00:00.000Z', to: undefined, inside: true }]);
  assert.equal(((await (await a.request('/v1/reception/summary?month=2026-11')).json()) as { summary: { month: string } }).summary.month, '2026-11');
  assert.equal(((await (await a.request('/v1/reception/summary?month=x')).json()) as { summary: { month: string } }).summary.month, 'latest');
  for (const p of ['checkins/export.csv', 'summary', 'notice.pdf']) assert.equal((await app('out').a.request(`/v1/reception/${p}`)).status, 403, p);
});

test('掲示の PDF は受付の担当だけ。帰った時刻は、来た日を過ぎたら 409', async () => {
  assert.equal((await app('u1').a.request('/v1/reception/notice.pdf')).status, 403);
  const r = await app('boss').a.request('/v1/reception/notice.pdf');
  assert.equal(r.headers.get('content-type'), 'application/pdf');
  assert.equal(Buffer.from(await r.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  const { a, lefts } = app('u1');
  const put = (id: string, left: boolean) => a.request(`/v1/reception/checkins/${id}/left`, { method: 'PUT', body: JSON.stringify({ left }), headers: { 'content-type': 'application/json' } });
  assert.deepEqual([(await put('c1', true)).status, (await put('c1', false)).status, (await put('old', true)).status], [200, 200, 409]);
  assert.deepEqual(lefts, [['c1', true], ['c1', false], ['old', true]]);
});

test('端末の設定: 内線の番号・はじめの言葉・帰るときの受付を渡し、お帰りの QR は受付の記録を返さない', async () => {
  const passed: unknown[][] = [];
  const deps = {
    receptionKiosk: {
      devices: { enabled: async () => true, byKey: async () => ({ id: 'd1', name: '入口' }), effectiveRole: async () => 'visitor' },
      kiosk: { pass: async (...x: unknown[]) => { passed.push(x.slice(2)); return { left: true }; } },
    },
    repo: { getTenantSettings: async () => settingsWith({ language: 'en', farewell: true, guidance: { waiting: '', directions: '', fallback: '', extension: '100 番' } }), getFile: async () => null },
    files: { get: async () => null }, companyDesign: { current: async () => null }, ai: { voiceFor: async () => ({}) },
  } as unknown as AppDeps;
  const a = new Hono<{ Variables: { tenant: unknown } }>();
  a.use('*', async (c, next) => { c.set('tenant', { id: 't1', name: '見本' }); await next(); });
  a.route('/', receptionKioskRoute(deps) as never);
  const state = (await (await a.request('/state')).json()) as Record<string, unknown>;
  assert.deepEqual([state['extension'], state['language'], state['farewell']], ['100 番', 'en', true]);
  const r = await a.request('/pass', { method: 'POST', body: JSON.stringify({ text: 'x', leaving: true }), headers: { 'content-type': 'application/json' } });
  assert.deepEqual([r.status, await r.json()], [200, { left: true }]);
  assert.deepEqual(passed, [['x', true]]);
});

interface Opened { instructions: string; tools: { name: string; run(a: Record<string, string>): Promise<Record<string, unknown>> }[]; notes: string[]; onEvent(e: unknown): void }

/** 声の受付の中継を立てて 1 回つなぎ、受付係に渡したものと、残した記録を返す。 */
async function talk(reception: Partial<TenantSettings['reception']>, auth: Record<string, unknown>, act: (o: Opened) => Promise<void>) {
  const calls = { leave: [] as unknown[], notify: 0, saved: 0 };
  let opened: Opened | null = null;
  const log = { info() {}, warn() {}, child() { return log; } };
  const deps = {
    onsiteTenant: 'a', auth: { devHeaders: false }, log,
    repo: { findTenantBySubdomain: async () => ({ id: 't1', status: 'active' }), getTenantSettings: async () => settingsWith(reception) },
    ai: {
      voiceFor: async () => ({
        open: async (o: Omit<Opened, 'notes'>) => { const notes: string[] = []; opened = { ...o, notes }; return { sendAudio() {}, sendSystemNote: (n: string) => { notes.push(n); }, close() {} }; },
      }),
    },
    receptionKiosk: {
      devices: { enabled: async () => true, byKey: async () => ({ id: 'd1', name: '入口' }), effectiveRole: async () => 'visitor', takeVoice: async () => true },
      kiosk: {
        hints: async () => ({ staff: ['佐藤 花子'], visitors: ['見本電機 伊藤'], inside: ['見本食品 小林'] }), briefing: async () => ({ moment: '', company: [], approved: '' }),
        leave: async (_t: string, q: unknown) => { calls.leave.push(q); return false; },
        notify: async () => { calls.notify++; return { checkinId: 'c1', host: '', escalated: true }; },
        saveTranscript: async () => { calls.saved++; }, view: async () => null, checkinFacts: async () => '',
      },
    },
  } as unknown as AppDeps;
  const server = createServer();
  attachReceptionRelay(deps, server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}${RECEPTION_VOICE_PATH}`);
  try {
    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', key: 'k', ...auth })));
      ws.on('message', (d) => { if (JSON.parse(String(d)).type === 'ready') resolve(); });
      ws.on('error', reject);
    });
    await act(opened!);
  } finally {
    await new Promise<void>((r) => { ws.on('close', () => r()); ws.close(); });
    // 中継の側が閉じ終える（会話を残す所まで進む）のを待つ
    await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => server.close(r));
  }
  return { ...calls, opened: opened! as Opened };
}

test('お帰りの声: 知らせる道具を渡さず、見つかったかを受付係に言わず、会話を残さない', async () => {
  const r = await talk({ farewell: true }, { leaving: true }, async (o) => {
    assert.deepEqual(o.tools.map((t) => t.name), ['record_leaving', 'end_reception']);
    const got = await o.tools[0]!.run({ company: '見本食品', name: '小林' });
    assert.ok(!JSON.stringify(got).includes('false') && got['received'] === true, '見つからなくても同じ答え');
    o.onEvent({ type: 'heard', text: '見本食品の小林です' });
  });
  assert.deepEqual([r.leave, r.notify, r.saved], [[{ company: '見本食品', name: '小林' }], 0, 0]);
  assert.match(r.opened.instructions, /record_leaving/);
  assert.ok(r.opened.instructions.includes('見本食品 小林') && !r.opened.instructions.includes('佐藤 花子'), '手がかりは、まだいる人だけ');
  assert.match(r.opened.notes[0]!, /お帰り/);
});

test('来たときの声: 途中で「帰ります」と言われたら会話を残さない。帰るときの受付を使わない会社では、道具も指示も渡さない', async () => {
  const said = async (o: Opened) => { o.onEvent({ type: 'heard', text: '帰ります' }); await o.tools.find((t) => t.name === 'record_leaving')!.run({ name: '小林' }); };
  const r = await talk({ farewell: true }, {}, said);
  assert.deepEqual([r.leave.length, r.saved], [1, 0]);
  const off = await talk({}, { leaving: true }, async (o) => {
    assert.ok(o.tools.some((t) => t.name === 'notify') && !o.tools.some((t) => t.name === 'record_leaving'));
    o.onEvent({ type: 'heard', text: 'こんにちは' });
  });
  assert.equal(off.saved, 1, 'ふつうの受付として残す');
  assert.ok(!off.opened.instructions.includes('record_leaving'));
});

test('はじめの言葉と内線の番号: 会社の決めた言葉で迎え、お客様がボタンで選べばその言葉が先。内線は登録があるときだけ伝える', async () => {
  const guidance = { waiting: '', directions: '', fallback: '', extension: '100 番' };
  const quiet = async () => {};
  const en = (await talk({ language: 'en', guidance }, {}, quiet)).opened.instructions;
  assert.match(en, /英語で迎え、お客様が別の言葉で話したら/);
  assert.match(en, /100 番/);
  assert.match((await talk({ language: 'en' }, { language: 'zh' }, quiet)).opened.instructions, /お客様は中国語を選びました/);
  const ja = (await talk({ language: 'en' }, { language: 'ja' }, quiet)).opened.instructions;
  assert.match(ja, /日本語で迎え/);
  assert.ok(!ja.includes('内線'));
});
