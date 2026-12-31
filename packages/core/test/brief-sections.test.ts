/**
 * @file ブリーフに載せる項目を選ぶ仕組みの単体テスト（仕様書 第9.5.5.1.1節・第9.5.5.1.5節、ADR-0214）。
 *
 * 外した項目の道具を推論に渡さないこと、書き上がった文からも除くこと、項目の順がいつも同じになること、
 * 秘書に頼んで外せること、一覧と作り手の見出しがそろっていることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BRIEF_SECTIONS, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, WEEKLY_SECTIONS, briefParts, briefSectionOf, tidyBrief,
  type Job, type Notification, type Run,
} from '@m2office/shared';
import {
  AG05_WEEKLY_BRIEF, MORNING_BRIEF, MemoryFileStore, MockWorkspaceConnector, RunEngine, ToolRegistry, accountingDeadlines, answerBriefSettings, briefStepTools, emptySections,
  type LlmProvider, type LlmRequest, type Repository, type Tool,
} from '../src/index.js';

const titles = (body: string) => briefParts(body).parts.map((p) => p.title);
/** 作り手の指示に書いた見出し。 */
const headings = (def: typeof MORNING_BRIEF) => {
  const write = def.steps.at(-1)!;
  assert.ok(write.type === 'agent');
  return [...write.instruction.matchAll(/^- `## ([^`]+)`/gm)].map((m) => m[1]!);
};

test('一覧と作り手の見出しがそろっている: どの見出しも選べる項目に当たり、並びも同じ', () => {
  for (const [def, list] of [[MORNING_BRIEF, BRIEF_SECTIONS], [AG05_WEEKLY_BRIEF, WEEKLY_SECTIONS]] as const) {
    const ids = headings(def).filter((h) => h !== '社内のお知らせ' && h !== 'ひとこと').map((h) => {
      const id = briefSectionOf(briefParts(`## ${h}\n\n- a\n\n## ひとこと`).parts[0]!);
      assert.ok(id, `「${h}」が、選べる項目に当たらない`);
      return id;
    });
    // 会社の数字は、推論ではなくプログラムが書く（第9.5.5.1.6節）
    assert.deepEqual(ids, list.map((s) => s.id).filter((id) => id !== 'numbers'), `${def.id} の並び`);
  }
});

test('外した項目の道具を渡さない。何も外していなければ、すべて渡す', () => {
  const collect = MORNING_BRIEF.steps[0]!;
  assert.ok(collect.type === 'agent' && collect.tools);
  assert.deepEqual(briefStepTools('morning-brief', 'collect', collect.tools, { omit: [], weeklyOmit: ['inventory'] }), collect.tools, '週次で外しても、朝は変わらない');
  const less = briefStepTools('morning-brief', 'collect', collect.tools, { omit: ['inventory', 'tax', 'mail', 'memo'], weeklyOmit: [] });
  assert.deepEqual(collect.tools.filter((t) => !less.includes(t)), ['memo.list', 'mail.brief', 'gmail.unread', 'inventory.forecast', 'accounting.deadlines']);
  assert.ok(less.includes('hr.deadlines') && less.includes('notices.list') && less.includes('brief.settings'));
  // すべて外しても、本人の情報とお知らせは読む
  const none = briefStepTools('morning-brief', 'collect', collect.tools, { omit: BRIEF_SECTIONS.map((s) => s.id), weeklyOmit: [] });
  assert.deepEqual(none, ['profile.read', 'brief.settings', 'notices.list']);
});

test('調べる道具は、それを使う項目をすべて外したときだけ渡さない', () => {
  const tools = ['weather.forecast', 'web.research'];
  assert.deepEqual(briefStepTools('morning-brief', 'outside', tools, { omit: ['news'] }), tools, '関心の分野でまだ使う');
  assert.deepEqual(briefStepTools('morning-brief', 'outside', tools, { omit: ['news', 'topics'] }), ['weather.forecast']);
  assert.deepEqual(briefStepTools('weekly-brief', 'outside', tools, { weeklyOmit: ['topics'] }), ['weather.forecast'], 'イベントは別の段で調べる');
  assert.deepEqual(briefStepTools('weekly-brief', 'events', ['web.research'], { weeklyOmit: ['topics'] }), ['web.research']);
  assert.deepEqual(briefStepTools('weekly-brief', 'events', ['web.research'], { weeklyOmit: ['events'] }), []);
  assert.deepEqual(briefStepTools('another', 'x', ['web.research'], { omit: ['news', 'topics'] }), ['web.research'], 'ほかの業務には効かせない');
});

test('仕上げ: 推論の書いた順が違っても、決まった順に並べる。お知らせは朝ではメモの次、週次では先頭', () => {
  const body = '気をつけること\n\n## 在庫\n\n- a\n\n## 天気\n\n- b\n\n## ひとこと\n\n- z\n\n## 社内のお知らせ\n\n- c\n\n## 返事の要りそうなメール（3 件）\n\n- d\n\n## 今日のメモ\n\n- e';
  const out = tidyBrief(body, 'morning');
  assert.deepEqual(titles(out), ['今日のメモ', '社内のお知らせ', '天気', '返事の要りそうなメール（3 件）', '在庫', 'ひとこと']);
  assert.ok(out.startsWith('気をつけること\n\n## 今日のメモ\n\n- e'), '最初の文と中身は変えない');
  assert.deepEqual(titles(tidyBrief('## 今週の天気予報\n\na\n\n## 今週の期限\n\nb\n\n## 社内のお知らせ\n\nc\n\n## 今週の予定\n\nd', 'weekly')), ['社内のお知らせ', '今週の予定', '今週の期限', '今週の天気予報']);
});

test('仕上げ: 外した項目を除く。名前の違う項目は、取り違えて除かず、前の項目に付けておく', () => {
  const body = '## 関心の分野\n\n- a\n\n## 在庫管理の最新ニュース\n\n- b\n\n## 在庫\n\n- c\n\n## 労務の期限\n\n- d\n\n## 税の申告と届出の期限\n\n- e';
  assert.deepEqual(titles(tidyBrief(body, 'morning', ['inventory', 'labor'])), ['税の申告と届出の期限', '関心の分野', '在庫管理の最新ニュース']);
  assert.deepEqual(titles(tidyBrief('## 承認待ちとメール\n\n- a\n\n## 今週の予定\n\n- b', 'weekly', ['approvals'])), ['承認待ちとメール', '今週の予定'], '2 つをまとめた前の見出しは、片方だけ外しても残す');
  assert.equal(tidyBrief(body), body, '朝でも週次でもなければ、順番も中身も変えない');
});

/** 設定だけを持つ保存先。 */
function memoryRepo() {
  let settings = structuredClone(DEFAULT_USER_SETTINGS);
  return {
    getUserSettings: async () => structuredClone(settings),
    saveUserSettings: async (_t: string, _u: string, section: string, value: unknown) => { settings = { ...settings, [section]: value }; },
  } as unknown as Repository;
}
const answering = (o: object): LlmProvider => ({
  name: 'fake',
  async complete() { return { text: JSON.stringify({ about: true, target: 'morning', add: [], set: [], remove: [], omit: [], restore: [], ask: false, ...o }), usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake' }; },
} as unknown as LlmProvider);

test('秘書に頼む: 在庫や税も外せる。短い言い方は 1 つに決まるときだけ当て、戻すこともできる', async () => {
  const repo = memoryRepo();
  const a = await answerBriefSettings(repo, answering({ omit: ['在庫', '税', '補助金', '期限'] }), 't', 'u', '朝のブリーフに在庫と税と補助金はいらない');
  assert.match(a!.text, /在庫・税の申告と届出の期限・補助金・助成金の締め切りを外しています/);
  assert.deepEqual((await repo.getUserSettings('t', 'u')).brief.omit, ['inventory', 'tax', 'subsidies'], '「期限」は労務と税のどちらか決まらないので当てない');
  await answerBriefSettings(repo, answering({ restore: ['在庫', '補助金・助成金の締め切り'] }), 't', 'u', '朝のブリーフの在庫と補助金を戻して');
  assert.deepEqual((await repo.getUserSettings('t', 'u')).brief.omit, ['tax']);
  await answerBriefSettings(repo, answering({ target: 'weekly', omit: ['秘書の学び', 'Web の便り'] }), 't', 'u', '週のブリーフに秘書の学びとWebの便りはいらない');
  assert.deepEqual((await repo.getUserSettings('t', 'u')).brief.weeklyOmit, ['learning', 'web']);
  assert.ok(await answerBriefSettings(repo, answering({ omit: ['天気'] }), 't', 'u', '朝のブリーフは予定とメールだけにして'), '「だけにして」も受ける');
  assert.match((await answerBriefSettings(repo, answering({ ask: true }), 't', 'u', 'ブリーフの項目を選びたい'))!.text, /項目を選ぶ/);
});

test('道具が答えて伝えることの無い項目を、記録から決める。失敗・呼んでいない・一部だけ読めたものは入れない', () => {
  const call = (name: string, result: unknown) => ({ name, risk: 'read', result });
  assert.deepEqual(emptySections([
    call('accounting.deadlines', { available: false, reason: '会計は使えません' }),
    call('subsidies.brief', { available: true, path: '/subsidies', items: [] }),
    call('project.brief', { available: true, today: [], late: [], waiting: [], owned: [] }),
    call('memo.list', { available: true, overdue: [], today: [], upcoming: [], untimed: [], past: [] }),
    call('learning.progress', { available: false, note: '比べられません' }),
  ]).sort(), ['learning', 'memo', 'projects', 'subsidies', 'tax']);
  assert.deepEqual(emptySections([
    call('hr.deadlines', { available: true, items: [{ title: '年末調整' }] }),
    call('inquiries.brief', { available: true, mine: [], waitingReply: { count: 2, items: [] } }),
    call('inventory.forecast', { available: true, items: [], notRead: '読めていないものがあります' }),
    call('crm.followups', { source: 'google', available: false, reason: '取得できませんでした: 断られました' }),
    { name: 'sales.brief', error: '落ちました' },
    call('memo.list', { available: false, reason: 'メモを読めませんでした' }),
    call('web_review.report', { available: true, summary: '伸びました', highlights: [] }),
    call('approvals.pending', { count: 0, items: [] }), call('calendar.list', { items: [] }),
    call('project.mine', { available: true, late: [] }), call('project.brief', { available: true, owned: ['遅れ'] }),
  ]), []);
});

test('ブリーフの税の期限は、会計を始めていない会社に始め方の案内を返さない。秘書には理由を返す', async () => {
  const ctx = { tenantId: 't', userId: 'u', accounting: { service: { deadlines: { view: async () => ({ error: '先に「設定」で、帳簿を付け始める月を決めてください' }) } } } } as unknown as Parameters<Tool['invoke']>[1];
  assert.doesNotMatch(JSON.stringify(await accountingDeadlines.invoke({ days: 7, brief: true }, ctx)), /設定/);
  assert.match(JSON.stringify(await accountingDeadlines.invoke({}, ctx)), /帳簿を付け始める月/);
});

test('実行エンジン: 外した項目の道具を推論に見せず、推論が書いてしまっても届けない', async () => {
  const now = new Date().toISOString();
  const prompts: string[] = [];
  const seenTools: string[][] = [];
  const created: Notification[] = [];
  const steps: Record<string, unknown>[] = [];
  const tool = (name: string): Tool => ({ name, risk: 'read', activityLabel: name, description: name, args: { properties: {} }, async invoke() { return { available: true, items: [] }; } });
  const registry = new ToolRegistry();
  for (const n of ['inventory.forecast', 'tasks.list', 'subsidies.brief']) registry.register(tool(n));
  const llm = {
    name: 'fake',
    async completeTools(req: { tools: { name: string }[]; messages: { content: string }[] }) {
      seenTools.push(req.tools.map((t) => t.name));
      return { text: '集めた', toolCalls: seenTools.length === 1 ? [{ id: 'c1', name: 'subsidies.brief', args: {} }] : [], usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake' };
    },
    async complete(req: LlmRequest) {
      prompts.push(req.messages.map((m) => m.content).join('\n'));
      return { text: '今朝のこと\n\n## 在庫\n\n- 【あと 3 日】トナー\n\n## 補助金・助成金の締め切り\n\n- 取得できませんでした\n\n## ToDo\n\n- 見積', usage: { inputTokens: 1, outputTokens: 1 }, model: 'fake' };
    },
  } as unknown as LlmProvider;
  const prefs = structuredClone(DEFAULT_USER_SETTINGS);
  prefs.brief.omit = ['inventory'];
  const job: Job = { id: 'j', tenantId: 't', agentId: 'morning-brief', agentVersion: 1, requestedBy: 'u', origin: 'schedule', input: {}, createdAt: now };
  const run: Run = { id: 'r', jobId: 'j', tenantId: 't', status: 'running', cursor: 0, startedAt: now, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
  let current = run;
  const repo = {
    getJob: async () => job, getRun: async () => current, updateRun: async (r: Run) => { current = r; },
    listRunSteps: async () => steps, appendRunStep: async (_t: string, s: Record<string, unknown>) => { steps.push(s); },
    updateRunStep: async (_t: string, s: Record<string, unknown>) => { steps[steps.findIndex((x) => x['id'] === s['id'])] = s; },
    appendAudit: async () => undefined, createNotification: async (n: Notification) => { created.push(n); },
    listNotifications: async () => created, listArtifacts: async () => [],
    findUserById: async () => ({ id: 'u', tenantId: 't', displayName: '見本', roles: ['member'] }),
    getTenantSettings: async () => DEFAULT_TENANT_SETTINGS, getUserSettings: async () => prefs,
    listUserCompartments: async () => [], listUserGroupIds: async () => [], saveBrief: async () => undefined,
  } as unknown as Repository;
  const def = {
    ...MORNING_BRIEF, tools: ['inventory.forecast', 'tasks.list', 'subsidies.brief'],
    steps: [
      { id: 'collect', type: 'agent' as const, instruction: '集める', tools: ['inventory.forecast', 'tasks.list', 'subsidies.brief'], required: ['inventory.forecast'] },
      { id: 'write', type: 'agent' as const, instruction: 'まとめる', tools: [] },
    ],
  };
  const engine = new RunEngine({ repo, llm, registry, connector: new MockWorkspaceConnector(), files: new MemoryFileStore(), resolveDefinition: () => def });
  for (let i = 0; i < 4 && current.status === 'running'; i++) await engine.advance(current);
  assert.ok(seenTools.length > 0 && seenTools.every((t) => !t.includes('inventory.forecast') && t.includes('tasks.list')), JSON.stringify(seenTools));
  assert.equal(created.length, 1);
  assert.equal(created[0]!.body, '今朝のこと\n\n## ToDo\n\n- 見積');
});
