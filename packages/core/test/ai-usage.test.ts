/**
 * @file AI の利用の記録と上限の単体テスト（仕様書 第6.6.2節「AI の利用の記録と上限」、ADR-0079）。
 * 実際に効く上限の決め方、月の区切り、上限の確かめ（会社と 1 人）、8 割・10 割・1 人の上限の知らせ（月に 1 度）、
 * 暴走の見張り、AI の呼び出しの包み（記録・業務の実行の中とローカル AI は止めない）、用途と持ち主の受け渡し、
 * 月ごとの比較、用途の名前の付け忘れ。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import type { AiLimitSettings, Notification } from '@m2office/shared';
import {
  AiUsageMeter, AiLimitError, effectiveMonthlyLimit, fillMonths, jstMonth, meterLlm, monthStart, previousRange, purposeGroup, purposeLabel, shiftMonth, withAiUsage,
  type AiUsageEntry, type AiUsageStore, type AiUsageTotals, type LlmProvider,
} from '../src/index.js';
import { usdJpy } from '../src/llm/models.js';

/** 手元の記録の置き場。 */
function memoryStore() {
  const rows: (AiUsageEntry & { at: Date })[] = [];
  const alerts = new Set<string>();
  let clock = new Date('2026-10-15T03:00:00Z');
  const store: AiUsageStore = {
    insert: async (_t, e) => { rows.push({ ...e, at: clock }); },
    totals: async (_t, since, until): Promise<AiUsageTotals> => {
      const xs = rows.filter((r) => r.at >= since && (!until || r.at < until));
      const byUser = new Map<string | null, { userId: string | null; costJpy: number; calls: number }>();
      const byPurpose = new Map<string, { purpose: string; costJpy: number; calls: number }>();
      for (const r of xs) {
        const u = byUser.get(r.userId) ?? { userId: r.userId, costJpy: 0, calls: 0 }; u.costJpy += r.costJpy; u.calls++; byUser.set(r.userId, u);
        const p = byPurpose.get(r.purpose) ?? { purpose: r.purpose, costJpy: 0, calls: 0 }; p.costJpy += r.costJpy; p.calls++; byPurpose.set(r.purpose, p);
      }
      return { costJpy: xs.reduce((a, r) => a + r.costJpy, 0), calls: xs.length, byUser: [...byUser.values()], byPurpose: [...byPurpose.values()] };
    },
    searches: async (_t, since) => rows.filter((r) => r.at >= since).reduce((a, r) => a + (r.searches ?? 0), 0),
    monthly: async (_t, since) => {
      const m = new Map<string, { month: string; costJpy: number; calls: number; firstAt: Date }>();
      for (const r of rows.filter((x) => x.at >= since)) {
        const { month } = jstMonth(r.at);
        const x = m.get(month) ?? { month, costJpy: 0, calls: 0, firstAt: r.at };
        x.costJpy += r.costJpy; x.calls++; if (r.at < x.firstAt) x.firstAt = r.at; m.set(month, x);
      }
      return [...m.values()].sort((a, b) => a.month.localeCompare(b.month));
    },
    daily: async (_t, since) => {
      const m = new Map<string, number>();
      for (const r of rows.filter((x) => x.at >= since)) {
        const day = new Date(r.at.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
        m.set(day, (m.get(day) ?? 0) + r.costJpy);
      }
      return [...m.entries()].sort().map(([day, costJpy]) => ({ day, costJpy }));
    },
    markAlert: async (_t, month, level, userId) => { const k = `${month}/${level}/${userId}`; if (alerts.has(k)) return false; alerts.add(k); return true; },
    prune: async () => 0,
  };
  return { store, rows, setClock: (d: Date) => { clock = d; }, now: () => clock };
}

function setup(limits: AiLimitSettings, source: 'platform' | 'tenant' = 'platform', cap: number | null = null) {
  const mem = memoryStore();
  const sent: Notification[] = [];
  const meter = new AiUsageMeter({
    store: mem.store, platformCap: cap, now: mem.now,
    limits: { limits: async () => limits, source: async () => source },
    notify: async (n) => { sent.push(n); },
    admins: async () => ['admin1'],
  });
  return { ...mem, meter, sent };
}

const entry = (userId: string | null, costJpy: number, purpose = 'secretary'): AiUsageEntry => ({
  userId, purpose, model: 'gemini-3.1-flash-lite', inputTokens: 100, outputTokens: 10, units: 0, costJpy, local: false, runId: null,
});

test('実際に効く上限: 自社の鍵は会社の設定どおり。運営一括は運営の上限を超えない（未設定なら運営の上限）', () => {
  assert.equal(effectiveMonthlyLimit({ monthlyJpy: null, perUserShare: 0.4 }, 'tenant', 5000), null);
  assert.equal(effectiveMonthlyLimit({ monthlyJpy: 9000, perUserShare: 0.4 }, 'tenant', 5000), 9000);
  assert.equal(effectiveMonthlyLimit({ monthlyJpy: null, perUserShare: 0.4 }, 'platform', 5000), 5000);
  assert.equal(effectiveMonthlyLimit({ monthlyJpy: 9000, perUserShare: 0.4 }, 'platform', 5000), 5000);
  assert.equal(effectiveMonthlyLimit({ monthlyJpy: 3000, perUserShare: 0.4 }, 'platform', 5000), 3000);
  assert.equal(effectiveMonthlyLimit({ monthlyJpy: null, perUserShare: 0.4 }, 'platform', null), null);
});

test('月の区切り: 日本の時刻の 1 日 0 時から', () => {
  assert.deepEqual(jstMonth(new Date('2026-09-30T15:30:00Z')), { month: '2026-10', start: new Date('2026-09-30T15:00:00Z') });
  assert.equal(jstMonth(new Date('2026-09-30T14:59:00Z')).month, '2026-09');
  assert.equal(purposeGroup('api:columns/abc'), 'api:columns');
  assert.equal(purposeGroup('agent:minutes'), 'agent:minutes');
});

test('上限: 会社の上限と 1 人の上限（4 割）で止める。上限なしなら止めない', async () => {
  const s = setup({ monthlyJpy: 1000, perUserShare: 0.4 });
  assert.equal((await s.meter.check('t1', 'u1')).blocked, null);
  await s.meter.record('t1', entry('u1', 400));
  const mine = (await s.meter.check('t1', 'u1')).blocked;
  assert.ok(mine instanceof AiLimitError && mine.scope === 'user');
  assert.equal((await s.meter.check('t1', 'u2')).blocked, null, 'ほかの人は止めない');
  await s.meter.record('t1', entry('u2', 300));
  await s.meter.record('t1', entry(null, 300, 'worker'));
  const all = (await s.meter.check('t1', 'u3')).blocked;
  assert.ok(all instanceof AiLimitError && all.scope === 'company');
  const none = setup({ monthlyJpy: null, perUserShare: 0.4 }, 'tenant');
  await none.meter.record('t1', entry('u1', 99_999));
  assert.equal((await none.meter.check('t1', 'u1')).blocked, null);
});

test('知らせ: 8 割と 10 割で管理者に、1 人の上限で本人に。月に 1 度だけ', async () => {
  const s = setup({ monthlyJpy: 1000, perUserShare: 0.5 });
  await s.meter.record('t1', entry('u1', 500));
  assert.deepEqual(s.sent.map((n) => [n.userId, n.kind]), [['u1', 'usageSelf']]);
  await s.meter.record('t1', entry('u2', 350));
  assert.deepEqual(s.sent.slice(1).map((n) => [n.userId, n.kind, n.title]), [['admin1', 'usage', '今月の AI の利用が上限の 8 割を超えました']]);
  await s.meter.record('t1', entry('u2', 10));
  assert.equal(s.sent.length, 2, '同じ知らせは繰り返さない');
  await s.meter.record('t1', entry('u3', 200));
  assert.equal(s.sent[2]!.title, '今月の AI の利用が上限に達しました');
  assert.match(s.sent[2]!.body, /今月 1,060 円 \/ 上限 1,000 円/);
});

test('暴走の見張り: 前の 14 日の平均の 3 倍を超えた日を、止めずに 1 度だけ知らせる', async () => {
  const s = setup({ monthlyJpy: null, perUserShare: 0.4 }, 'tenant');
  for (let d = 1; d <= 14; d++) {
    s.setClock(new Date(Date.UTC(2026, 9, d, 3)));
    await s.meter.record('t1', entry('u1', 50));
  }
  s.setClock(new Date(Date.UTC(2026, 9, 15, 3)));
  await s.meter.record('t1', entry('u1', 400));
  s.setClock(new Date(Date.UTC(2026, 9, 16, 1)));
  assert.equal(await s.meter.watchSpike('t1'), true);
  assert.match(s.sent[0]!.title, /2026-10-15 の AI の利用がふだんより多く/);
  assert.equal(await s.meter.watchSpike('t1'), false, '同じ日は 1 度だけ');
});

test('包み: 呼び出しごとに用途と人と費用を残す。上限なら新しい呼び出しを止め（スタブも止める）、業務の実行の中とローカル AI は止めない', async () => {
  const s = setup({ monthlyJpy: 100, perUserShare: 1 });
  const inner: LlmProvider = {
    name: 'fake',
    complete: async () => ({ text: 'ok', tokensUsed: 1100, inputTokens: 1000, outputTokens: 100, model: 'gemini-3.1-flash-lite' }),
  };
  const llm = meterLlm('t1', inner, s.meter);
  await withAiUsage({ userId: 'u1', purpose: 'api:columns' }, () => llm.complete({ tier: 'fast', messages: [] }));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(s.rows.length, 1);
  assert.equal(s.rows[0]!.purpose, 'api:columns');
  assert.equal(s.rows[0]!.userId, 'u1');
  assert.ok(s.rows[0]!.costJpy > 0);
  await s.meter.record('t1', entry('u1', 200));
  await assert.rejects(() => withAiUsage({ userId: 'u1', purpose: 'secretary' }, () => llm.complete({ tier: 'fast', messages: [] })), AiLimitError);
  // 始まっている業務の実行は止めない
  await withAiUsage({ userId: 'u1', purpose: 'agent:minutes', runId: 'r1' }, () => llm.complete({ tier: 'fast', messages: [] }));
  // ローカル AI は止めず、0 円で残す
  const local = meterLlm('t1', inner, s.meter, true);
  await withAiUsage({ userId: 'u1', purpose: 'secretary' }, () => local.complete({ tier: 'fast', messages: [] }));
  await new Promise((r) => setTimeout(r, 0));
  const last = s.rows[s.rows.length - 1]!;
  assert.equal(last.local, true);
  assert.equal(last.costJpy, 0);
  // 自動テスト用のスタブは推論しないので、0 円で残して運営の鍵の費用に数えない。上限では、クラウドの推論と同じく止める
  const stub = meterLlm('t1', { ...inner, name: 'stub' }, s.meter);
  await assert.rejects(() => withAiUsage({ userId: 'u1', purpose: 'secretary' }, () => stub.complete({ tier: 'fast', messages: [] })), AiLimitError);
  await withAiUsage({ userId: 'u1', purpose: 'agent:minutes', runId: 'r2' }, () => stub.complete({ tier: 'fast', messages: [] }));
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual([s.rows.at(-1)!.local, s.rows.at(-1)!.costJpy], [true, 0]);
});

test('画像と動画の費用: 画像はモデルごとの 1 枚の値段、動画はできた秒数で数える。動画ができなければ 0 円', async () => {
  const s = setup({ monthlyJpy: null, perUserShare: 1 });
  let made = true;
  const llm = meterLlm('t1', {
    name: 'fake',
    complete: async () => ({ text: '', tokensUsed: 0 }),
    generateImage: async () => ({ bytes: new Uint8Array([1]), mimeType: 'image/png' }),
    generateVideo: async () => (made ? { bytes: new Uint8Array([1]), mimeType: 'video/mp4' as const } : null),
  }, s.meter);
  const video = { model: 'gemini-omni-1.2-flash', prompt: 'p', seconds: 15, aspectRatio: '16:9' as const };
  await llm.generateImage!({ model: 'gemini-nano-banana-2.1', prompt: 'p', aspectRatio: '16:9' });
  await llm.generateVideo!(video);
  made = false;
  await llm.generateVideo!(video);
  await new Promise((r) => setTimeout(r, 0));
  const yen = (usd: number) => Math.round(usd * usdJpy() * 10_000) / 10_000;
  assert.deepEqual(s.rows.map((r) => [r.units, r.costJpy]), [[1, yen(0.0336)], [15, yen(15 * 0.07)], [0, 0]]);
});

test('運営の鍵の全体の上限: 運営の鍵の会社だけを止め、管理者に月に 1 度知らせる。記録に運営の鍵の印を付ける（第23.8.14節）', async () => {
  let total = 900;
  const added: number[] = [];
  const platform = { platformCapJpy: () => 1000, platformTotal: async () => total, addPlatformUsage: (v: number) => { added.push(v); }, platformSearches: async () => 0, markBalance: async () => undefined };
  const make = (source: 'platform' | 'tenant') => {
    const mem = memoryStore();
    const sent: Notification[] = [];
    const meter = new AiUsageMeter({
      store: mem.store, platformCap: () => null, platform, now: mem.now,
      limits: { limits: async () => ({ monthlyJpy: null, perUserShare: 0.4 }), source: async () => source },
      notify: async (n) => { sent.push(n); }, admins: async () => ['admin1'],
    });
    return { ...mem, meter, sent };
  };
  const p = make('platform');
  assert.equal((await p.meter.check('t1', 'u1')).blocked, null, '上限の手前は止めない');
  await p.meter.record('t1', entry('u1', 30));
  assert.equal(p.rows[0]?.platformKey, true, '運営の鍵で使った印');
  assert.deepEqual(added, [30], '覚えている全体の合計に足す');
  total = 1000;
  const blocked = (await p.meter.check('t1', 'u1')).blocked;
  assert.equal(blocked?.scope, 'platform');
  await p.meter.check('t1', null);
  assert.equal(p.sent.filter((n) => n.title.includes('運営の側')).length, 1, '管理者に月に 1 度だけ知らせる');
  // 自社の鍵の会社は止めず、印も付けない
  const t = make('tenant');
  assert.equal((await t.meter.check('t2', 'u1')).blocked, null);
  await t.meter.record('t2', entry('u1', 5));
  assert.equal(t.rows[0]?.platformKey, false);
  // ローカル AI は運営の鍵に数えない
  await p.meter.record('t1', { ...entry('u1', 0), local: true });
  assert.equal(p.rows[1]?.platformKey, false);
});

test('会社ごとの上限の既定: マスター管理画面で変えると、その場で効く（関数で渡す）', async () => {
  let cap: number | null = 3000;
  const mem = memoryStore();
  const meter = new AiUsageMeter({
    store: mem.store, platformCap: () => cap, now: mem.now,
    limits: { limits: async () => ({ monthlyJpy: null, perUserShare: 0.4 }), source: async () => 'platform' },
    notify: async () => undefined, admins: async () => [],
  });
  assert.equal(await meter.monthlyLimit('t1'), 3000);
  cap = 5000;
  assert.equal(await meter.monthlyLimit('t1'), 5000);
  assert.equal(meter.platformCap(), 5000);
});

test('月ごとの比較: 今月は前の月の同じ日の同じ時刻までと比べ、前の月にだけあった用途も 0 円で残す', async () => {
  const s = setup({ monthlyJpy: null, perUserShare: 0.4 }, 'tenant');
  const at = async (iso: string, e: AiUsageEntry) => { s.setClock(new Date(iso)); await s.meter.record('t1', e); };
  await at('2026-10-07T03:00:00Z', entry('u1', 30));
  await at('2026-11-10T03:00:00Z', entry('u1', 40));
  await at('2026-11-10T03:00:00Z', entry(null, 25, 'worker:cards'));
  await at('2026-11-26T04:00:00Z', entry('u2', 500)); // 前の月の、いまより後の時刻
  await at('2026-12-26T03:00:00Z', entry('u1', 60));
  const now = (await s.meter.monthView('t1'))!;
  assert.deepEqual(now.months.map((m) => [m.month, m.costJpy]), [['2026-10', 30], ['2026-11', 565], ['2026-12', 60]]);
  assert.deepEqual(now.prev, { month: '2026-11', costJpy: 65, calls: 2, untilDay: 26, fromDay: null });
  assert.deepEqual(now.byPurpose.map((p) => [p.purpose, p.costJpy, p.prevJpy]), [['secretary', 60, 40], ['worker:cards', 0, 25]]);
  assert.deepEqual(now.byUser.map((u) => [u.userId, u.costJpy, u.prevJpy]), [['u1', 60, 40], [null, 0, 25]]);
  // 終わった月は 1 か月分どうし。記録が途中から始まる月は、その日を添える
  const nov = (await s.meter.monthView('t1', '2026-11'))!;
  assert.deepEqual([nov.costJpy, nov.prev], [565, { month: '2026-10', costJpy: 30, calls: 1, untilDay: null, fromDay: 7 }]);
  // 記録の始まった月は比べない（0 円だったとは言えない）。並びに無い月は出さない
  const oct = (await s.meter.monthView('t1', '2026-10'))!;
  assert.deepEqual([oct.prev, oct.byPurpose[0]!.prevJpy], [null, null]);
  assert.equal(await s.meter.monthView('t1', '2026-09'), null);
  assert.equal(await s.meter.monthView('t1', 'abc'), null);
});

test('月ごとの比較: 使わなかった月を 0 円で埋め、12 か月まで。前の月が短ければその終わりまで', () => {
  const m = (month: string) => ({ month, costJpy: 1, calls: 1 });
  assert.deepEqual(fillMonths([m('2026-10'), m('2026-12')], '2026-12').map((x) => x.costJpy), [1, 0, 1]);
  assert.equal(fillMonths([m('2025-11'), m('2025-12')], '2026-12').length, 1, '12 か月より前の月は数えない');
  assert.equal(fillMonths([m('2026-01')], '2026-12').length, 12);
  assert.deepEqual(fillMonths([], '2026-12'), [{ month: '2026-12', costJpy: 0, calls: 0 }], '使っていなくても今月は出す');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  const mar = previousRange('2026-03', new Date('2026-03-31T03:00:00Z'), new Date('2026-01-01T00:00:00Z'))!;
  assert.deepEqual([mar.until, mar.untilDay], [monthStart('2026-03'), null]);
  // 記録が、比べる範囲より後に始まったなら比べない
  assert.equal(previousRange('2026-12', new Date('2026-12-05T03:00:00Z'), new Date('2026-11-20T00:00:00Z')), null);
});

test('用途の名前: コードにある用途のすべてに日本語の名前があり、重ならない', async () => {
  const root = new URL('../../', import.meta.url);
  const found = new Set<string>(['eval']);
  for (const p of ['core', 'api', 'worker']) {
    const src = new URL(`${p}/src/`, root);
    for (const f of await readdir(src, { recursive: true })) {
      if (!f.endsWith('.ts')) continue;
      const text = await readFile(new URL(f, src), 'utf8');
      for (const m of text.matchAll(/(?:withAiUsage|enterAiUsage)\(\{[^}]*purpose: '([^']+)'/g)) found.add(purposeGroup(m[1]!));
    }
  }
  // API の口は、名前の最初の段が用途になる（ログインの後の口だけ）
  const index = await readFile(new URL('api/src/index.ts', root), 'utf8');
  for (const m of index.slice(index.indexOf('withAiUsage({ userId: user.id')).matchAll(/app\.route\('\/v1\/([^/']+)/g)) if (m[1] !== 'secretary') found.add(`api:${m[1]}`);
  assert.ok(found.size > 60, `用途を拾えていない（${found.size} 件）`);
  const labels = [...found].map((p) => [p, purposeLabel(p, [])] as const);
  assert.deepEqual(labels.filter(([, l]) => /[a-z]{3,}/.test(l.replace(/Web|QR/g, ''))), [], '名前の無い用途（purpose-labels.ts に足す）');
  const names = labels.map(([, l]) => l);
  assert.deepEqual(names.filter((l, i) => names.indexOf(l) !== i), [], '同じ名前の用途');
});
