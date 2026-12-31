/**
 * @file ブリーフの会社の数字（仕様書 第9.5.5.1.6節、ADR-0236）の確かめ。額と差の書き方、決まった場所への差し込み、
 * 額が推論と実行の記録に入らないこと、外した人・前のブリーフの後に締めた月が無い人には載らないこと、読めなかったときの伝え方。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, briefParts, type BkMonthResult, type Brief, type Job, type Notification, type Run } from '@m2office/shared';
import { MORNING_BRIEF, MemoryFileStore, MockWorkspaceConnector, RunEngine, ToolRegistry, type AccountingService, type LlmProvider, type LlmRequest, type Repository } from '../src/index.js';
import { briefNumbersOf, numbersNotice, putNumbers, type BriefNumbers } from '../src/accounting/brief-numbers.js';

const month = (m: string, sales: number, gross: number, operating: number, cash: number) => ({ month: m, closed: true, sales, gross, operating, cash }) as BkMonthResult;
const RESULTS = [month('2025-12', 800_000, 400_000, 100_000, 900_000), month('2026-11', 1_000_000, 500_000, -50_000, 1_000_000), month('2026-12', 1_100_000, 500_000, 20_000, 950_000)];
const titles = (t: string) => briefParts(t).parts.map((p) => p.title);

test('額と、前の月・前の年の同じ月との差を書く。決算の前の数字だと必ず添える。比べる月が無ければ書かない', () => {
  const n = briefNumbersOf(RESULTS, '2026-12', 'corporation', '売上が増えた')!;
  assert.match(n.body, /^2026 年 12 月を締めた、法人会計（ベータ版・評価用）の数字です。.*決算の前の数字/);
  assert.match(n.body, /\*\*売上\*\* 1,100,000 円\n  - 前の月より 100,000 円（10%）多い、前の年の同じ月より 300,000 円（37\.5%）多い/);
  assert.match(n.body, /\*\*粗利\*\* 500,000 円\n  - 前の月と同じ、/);
  assert.match(n.body, /\*\*営業の利益\*\* 20,000 円\n  - 前の月より 70,000 円多い、/, 'もとが赤字なら率は書かない');
  assert.match(n.body, /\*\*月末の現金と預金\*\* 950,000 円\n  - 前の月より 50,000 円（5%）少ない/);
  assert.match(n.body, /\*\*大事な変化\*\* 売上が増えた\n\n\[経営の相談を開く\]\(\/accounting\/advice\)$/);
  const first = briefNumbersOf(RESULTS.slice(2), '2026-12', 'sole', '')!;
  assert.match(first.body, /個人事業会計（ベータ版・評価用）/);
  assert.doesNotMatch(first.body, /より|大事な変化/);
  assert.equal(briefNumbersOf(RESULTS, '2027-01', 'corporation', ''), null);
});

test('案内には額を書かない。差し込むと、承認待ちの次に並び、前にあった同じ見出しは置き換わる', () => {
  const n = briefNumbersOf(RESULTS, '2026-12', 'corporation', '')!;
  assert.doesNotMatch(numbersNotice(n).body, /円/);
  assert.match(numbersNotice(n).body, /^12 月の会社の数字が出ています。/);
  const text = '要点\n\n## 天気\n\n- 晴れ\n\n## 承認待ち\n\n- なし\n\n## 会社の数字\n\n- 売上 999 円\n\n## 主なニュース\n\n- a\n\n## ひとこと\n\n- z';
  const put = putNumbers(text, 'morning', n);
  assert.deepEqual(titles(put), ['天気', '承認待ち', '会社の数字', '主なニュース', 'ひとこと']);
  assert.ok(put.startsWith('要点\n\n## 天気') && !put.includes('999'));
  assert.deepEqual(titles(putNumbers(text, 'morning', null)), ['天気', '承認待ち', '主なニュース', 'ひとこと'], '推論が書いた会社の数字は残さない');
  assert.deepEqual(titles(putNumbers('要点だけ', 'weekly', n)), ['会社の数字']);
});

/** 書く段だけの朝のブリーフを 1 度動かす。 */
async function brief(o: { numbers: (since: string) => Promise<BriefNumbers | null>; omit?: 'numbers'[]; last?: string; canView?: boolean }) {
  const now = new Date().toISOString();
  const [prompts, notices, briefs, steps]: [string[], Notification[], Brief[], Record<string, unknown>[]] = [[], [], [], []];
  const asked: string[] = [];
  const llm = {
    name: 'fake',
    async complete(req: LlmRequest) {
      prompts.push(req.messages.map((m) => m.content).join('\n'));
      return { text: '今朝のこと\n\n## ToDo\n\n- 見積\n\n## 天気\n\n- 晴れ', usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake' };
    },
  } as unknown as LlmProvider;
  const prefs = structuredClone(DEFAULT_USER_SETTINGS);
  prefs.brief.omit = o.omit ?? [];
  const job: Job = { id: 'j', tenantId: 't', agentId: 'morning-brief', agentVersion: 1, requestedBy: 'u', origin: 'schedule', input: {}, createdAt: now };
  let current: Run = { id: 'r', jobId: 'j', tenantId: 't', status: 'running', cursor: 0, startedAt: now, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
  const repo = {
    getJob: async () => job, getRun: async () => current, updateRun: async (r: Run) => { current = r; },
    listRunSteps: async () => steps, appendRunStep: async (_t: string, s: Record<string, unknown>) => { steps.push(s); },
    updateRunStep: async (_t: string, s: Record<string, unknown>) => { steps[steps.findIndex((x) => x['id'] === s['id'])] = s; },
    appendAudit: async () => undefined, createNotification: async (n: Notification) => { notices.push(n); },
    listNotifications: async () => notices, listArtifacts: async () => [],
    findUserById: async () => ({ id: 'u', tenantId: 't', displayName: '見本', roles: ['member'] }),
    getTenantSettings: async () => DEFAULT_TENANT_SETTINGS, getUserSettings: async () => prefs,
    listUserCompartments: async () => [], listUserGroupIds: async () => [], saveBrief: async (_t: string, _u: string, b: Brief) => { briefs.push(b); },
    listBriefs: async () => (o.last ? [{ runId: 'before', agentId: 'morning-brief', title: '', createdAt: o.last }] : []),
  } as unknown as Repository;
  const accounting = { service: { canView: async () => o.canView ?? true, briefNumbers: async (_w: object, since: string) => { asked.push(since); return o.numbers(since); } } as unknown as AccountingService };
  const def = { ...MORNING_BRIEF, tools: [], steps: [{ id: 'write', type: 'agent' as const, instruction: 'まとめる', tools: [] }] };
  const engine = new RunEngine({ repo, llm, registry: new ToolRegistry(), connector: new MockWorkspaceConnector(), files: new MemoryFileStore(), resolveDefinition: () => def, accounting });
  for (let i = 0; i < 4 && current.status === 'running'; i++) await engine.advance(current);
  assert.equal(current.status, 'completed', current.failureReason ?? '');
  assert.equal(notices.length, 1);
  assert.equal(briefs[0]!.body, notices[0]!.body, '本文と通知は同じ');
  return { prompts: prompts.join('\n'), record: JSON.stringify(steps), body: notices[0]!.body, asked };
}

test('実行エンジン: 額は本人の本文と通知にだけ入り、推論と実行の記録には入らない', async () => {
  const n = briefNumbersOf(RESULTS, '2026-12', 'corporation', '')!;
  const r = await brief({ numbers: async () => n, last: '2026-12-28T22:30:00.000Z' });
  assert.deepEqual(titles(r.body), ['天気', 'ToDo', '会社の数字']);
  assert.match(r.body, /1,100,000 円/);
  assert.doesNotMatch(r.prompts, /1,100,000|会社の数字/);
  assert.doesNotMatch(r.record, /1,100,000/);
  assert.match(r.record, /12 月の会社の数字が出ています/);
  assert.deepEqual([...new Set(r.asked)], ['2026-12-28T22:30:00.000Z'], '前のブリーフの日時から後だけを尋ねる');
});

test('実行エンジン: 外した人・新しく締めた月の無い人には載せない。はじめての人は 7 日前から。読めなければ、見られる人にだけ伝える', async () => {
  const off = await brief({ numbers: async () => { throw new Error('尋ねない'); }, omit: ['numbers'] });
  assert.deepEqual([titles(off.body), off.asked], [['天気', 'ToDo'], []]);
  const none = await brief({ numbers: async () => null });
  assert.deepEqual(titles(none.body), ['天気', 'ToDo']);
  const days = (Date.now() - Date.parse(none.asked[0]!)) / 86_400_000;
  assert.ok(days > 6.9 && days < 7.1, String(days));
  const failed = await brief({ numbers: async () => { throw new Error('落ちました'); } });
  assert.match(failed.body, /## 会社の数字\n\n取得できませんでした/);
  const hidden = await brief({ numbers: async () => { throw new Error('落ちました'); }, canView: false });
  assert.deepEqual(titles(hidden.body), ['天気', 'ToDo']);
});
