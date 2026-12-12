/**
 * @file Google を呼ぶ回数を減らす直しと、回数の数え方の単体テスト（仕様書 第14.3.5.5節、Q-448）。
 *
 * 製品の見分け、受け口の足し込みと流し直し、`fetch` で数えること、ログインの記録がトークンを使い回すことを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  BufferedGoogleUsageSink, HttpGoogleLoginSource, countGoogleCall, countingFetch, googleUsageProductOf, installGoogleUsageSink, usageDayOf,
  type GoogleOAuthEndpoints, type GoogleUsageRow, type GoogleUsageStore,
} from '../src/index.js';

/** 足し込まれた回数を覚える置き場。`failOnce` なら 1 度だけ断る。 */
function memoryStore(failOnce = false): GoogleUsageStore & { rows: GoogleUsageRow[] } {
  let fail = failOnce;
  const rows: GoogleUsageRow[] = [];
  return {
    rows,
    add: async (r) => {
      if (fail) { fail = false; throw new Error('落ちた'); }
      const hit = rows.find((x) => x.tenantId === r.tenantId && x.day === r.day && x.product === r.product);
      if (hit) hit.calls += r.calls;
      else rows.push({ ...r });
    },
    list: async (tenantId, since) => rows.filter((r) => r.tenantId === tenantId && r.day >= since),
    prune: async () => 0,
  };
}

test('製品の見分け: Workspace の製品だけ数え、OAuth・Pub/Sub・手元の呼び先は数えない', () => {
  assert.equal(googleUsageProductOf('https://gmail.googleapis.com/gmail/v1/users/me/messages'), 'gmail');
  assert.equal(googleUsageProductOf('https://www.googleapis.com/calendar/v3/calendars/primary/events'), 'calendar');
  assert.equal(googleUsageProductOf('https://www.googleapis.com/upload/drive/v3/files'), 'drive');
  assert.equal(googleUsageProductOf('https://docs.google.com/spreadsheets/d/x/export'), 'drive');
  assert.equal(googleUsageProductOf('https://sheets.googleapis.com/v4/spreadsheets/x'), 'sheets');
  assert.equal(googleUsageProductOf('https://admin.googleapis.com/admin/reports/v1/activity'), 'admin');
  assert.equal(googleUsageProductOf('https://oauth2.googleapis.com/token'), null);
  assert.equal(googleUsageProductOf('https://pubsub.googleapis.com/v1/projects/p/subscriptions/s:pull'), null);
  assert.equal(googleUsageProductOf('http://127.0.0.1:3000/gmail/v1'), null);
  assert.equal(usageDayOf(Date.parse('2026-12-13T15:30:00Z')), '2026-12-14', '日本時間で区切る');
});

test('受け口: 会社・日・製品ごとに足し込み、流せなかった分は次に流す', async () => {
  const store = memoryStore(true);
  const sink = new BufferedGoogleUsageSink(store);
  installGoogleUsageSink(sink);
  try {
    countGoogleCall('t1', 'https://gmail.googleapis.com/gmail/v1/users/me/messages');
    countGoogleCall('t1', 'https://gmail.googleapis.com/gmail/v1/users/me/threads/a');
    countGoogleCall('t2', 'https://www.googleapis.com/calendar/v3/x');
    countGoogleCall('t1', 'https://oauth2.googleapis.com/token');
    await sink.flush();
    assert.equal(store.rows.length, 1, '1 行目は断られ、残りは流れた');
    countGoogleCall('t1', 'https://gmail.googleapis.com/gmail/v1/users/me/messages');
    await sink.flush();
    const day = usageDayOf(Date.now());
    assert.deepEqual(store.rows.map((r) => [r.tenantId, r.day, r.product, r.calls]).sort(), [
      ['t1', day, 'gmail', 3], ['t2', day, 'calendar', 1],
    ].sort());
  } finally {
    installGoogleUsageSink(null);
  }
});

test('数える fetch: 呼ぶたびに数え、もとの fetch に渡す', async () => {
  const store = memoryStore();
  const sink = new BufferedGoogleUsageSink(store);
  installGoogleUsageSink(sink);
  try {
    const seen: string[] = [];
    const f = countingFetch('t1', (async (input: string | URL | Request) => { seen.push(String(input)); return new Response('{}'); }) as typeof fetch);
    await f('https://admin.googleapis.com/admin/reports/v1/a');
    await f(new URL('https://admin.googleapis.com/admin/reports/v1/b'));
    await sink.flush();
    assert.equal(seen.length, 2);
    assert.equal(store.rows[0]!.calls, 2);
  } finally {
    installGoogleUsageSink(null);
  }
});

test('ログインの記録: トークンは見回りのたびに取り直さず使い回し、断られたら 1 回だけ取り直す', async () => {
  let refreshes = 0;
  const server = createServer((req, res) => {
    refreshes++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ access_token: `tok${refreshes}`, expires_in: 3600 }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const endpoints = { token: `${base}/token` } as GoogleOAuthEndpoints;
    const used: string[] = [];
    let reject = false;
    const fetchStub = (async (_url: string, init?: RequestInit) => {
      const auth = String((init?.headers as Record<string, string>)['authorization']);
      used.push(auth);
      if (reject) { reject = false; return new Response('{}', { status: 401 }); }
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    let now = 1_000_000;
    const source = new HttpGoogleLoginSource({ clientId: 'c', clientSecret: 's', refreshToken: 'r', endpoints, fetch: fetchStub, now: () => now });
    await source.list('a', 'b');
    now += 5 * 60_000;
    await source.list('a', 'b');
    assert.equal(refreshes, 1, '5 分後の見回りでは取り直さない');
    now += 60 * 60_000;
    await source.list('a', 'b');
    assert.equal(refreshes, 2, '期限が近づいたら取り直す');
    reject = true;
    await source.list('a', 'b');
    assert.equal(refreshes, 3, '期限の前に断られたら 1 回だけ取り直す');
    assert.deepEqual(used.slice(-2), ['Bearer tok2', 'Bearer tok3']);
  } finally {
    server.close();
  }
});
