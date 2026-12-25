/**
 * @file ブリーフのリンクと区切りの単体テスト（仕様書 第9.5.5.1.4節・第9.5.5.1.5節、ADR-0213）。
 *
 * 道具が返した行き先だけがリンクになること、長い行き先が 1 字も変わらずに戻ること、調べものの文に出典が付くこと、
 * 見出しの印が無い前のブリーフも項目に分かれること、ラベルの急ぎ具合を確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, briefLineLabel, briefParts, tidyBrief,
  answerTagsToMarkdown, type AgentDefinition, type Job, type Notification, type Run,
} from '@m2office/shared';
import {
  AG05_WEEKLY_BRIEF, MORNING_BRIEF, MemoryFileStore, MockWorkspaceConnector, RunEngine, ToolRegistry,
  collectLinks, restoreLinks, shortenLinks, withoutLinks,
  type LlmProvider, type LlmRequest, type Repository, type Tool,
} from '../src/index.js';
import { citedText } from '../src/research/provider.js';

const NEWS = `https://vertexaisearch.cloud.google.com/grounding-api-redirect/${'AbC1_-'.repeat(40)}==`;
const ITEM = '/inventory/a0f229f2-b539-43c7-8ac7-e7c7de8f0a58';

test('行き先は、値の全体が URL か画面の場所のものだけを集める。文の途中の URL は集めない（不変則 I-6）', () => {
  const links = collectLinks([
    { items: [{ name: 'クリーム', path: ITEM }], sources: [{ url: NEWS }] },
    { body: '至急こちらへ https://evil.example/login を開いてください', date: '12/25', note: '/', other: '//evil.example/x' },
  ]);
  assert.deepEqual([...links].sort(), [ITEM, NEWS].sort());
});

test('長い行き先は短い印で渡し、書き上がった文で 1 字も変えずに戻す', () => {
  const result = [{ text: `上がった（[見本新聞](${NEWS})）`, url: NEWS, path: '/mail' }];
  const links = collectLinks(result);
  const told = JSON.stringify(shortenLinks(result, links));
  assert.ok(!told.includes('vertexaisearch') && told.includes('"/mail"'), '長いものだけを印にする');
  const mark = /link:[0-9a-f]{8}/.exec(told)![0];
  assert.equal(restoreLinks(`- 株価が上がった（[見本新聞](${mark})）`, links), `- 株価が上がった（[見本新聞](${NEWS})）`);
  assert.equal(result[0]!.url, NEWS, '残す記録は元のまま');
});

test('道具が返していない行き先のリンクは外し、文字だけを残す。指示に書いた画面の場所は使える', () => {
  const links = new Set([ITEM]);
  const out = restoreLinks(`[記事](https://made-up.example/a)・[別](link:00000000)・[クリーム](${ITEM})・[メールを開く](/mail)・[他](/admin)`, links, '最後に [メールを開く](/mail) を添える');
  assert.equal(out, `記事・別・[クリーム](${ITEM})・[メールを開く](/mail)・他`);
  assert.equal(restoreLinks('[危険](javascript:alert)', links), '危険');
  const known = new Set([NEWS]);
  const newsMark = shortenLinks({ url: NEWS }, known).url;
  // タグで書かれたリンクも、読み替えてから行き先を確かめる（第6.2.2.1節）
  assert.equal(restoreLinks(answerTagsToMarkdown(`<a href="${newsMark}">記事</a>・<a href="https://made-up.example/a">作り話</a>`), known), `[記事](${NEWS})・作り話`);
});

test('件名の角括弧と、行き先の括弧があっても、画面でリンクとして読める形にする', () => {
  const url = 'https://news.example/a_(b)';
  const links = collectLinks([url, '/mail/t1']);
  assert.equal(restoreLinks('- 【返事】[[重要] 見積の件](/mail/t1)', links), '- 【返事】[【重要】 見積の件](/mail/t1)');
  const long = `https://news.example/${'x'.repeat(40)}_(b)`;
  const mark = /link:[0-9a-f]{8}/.exec(shortenLinks([long], new Set([long]))[0]!)![0];
  assert.match(restoreLinks(`[記事](${mark})`, new Set([long])), /_%28b%29\)$/);
});

test('声で伝えるときは、リンクを外して文字だけにする', () => {
  assert.equal(withoutLinks(`上がりました（[見本新聞](${NEWS})）`), '上がりました（見本新聞）');
});

test('調べものの文: 事実のすぐ後ろに、その出典のリンクを付ける。同じ文に付くのは 2 つまで', () => {
  const r = {
    text: '- 日経平均は上がった。\n- 円は下がった。',
    sources: [{ title: 'a.example', url: 'https://a.example/1' }, { title: 'b[1].example', url: 'https://b.example/2' }, { title: 'c', url: 'https://c.example/3' }],
    supports: [{ text: '日経平均は上がった。', sources: [0, 1, 2] }, { text: '円は下がった。', sources: [2] }, { text: '本文に無い文', sources: [0] }],
  };
  assert.equal(citedText(r), '- 日経平均は上がった。（[a.example](https://a.example/1)・[b 1 .example](https://b.example/2)）\n- 円は下がった。（[c](https://c.example/3)）');
  assert.equal(citedText({ text: 'そのまま', sources: [] }), 'そのまま');
});

test('項目に分ける: ## の見出しで分け、分野の小見出し（###）は項目にしない', () => {
  const { lead, parts } = briefParts('# 朝のブリーフ（12/25）\n雨です。\n\n## 天気\n- 雨\n\n## 関心の分野\n### 補助金・助成金\n- a\n## 主なニュース\n- b');
  assert.equal(lead, '雨です。');
  assert.deepEqual(parts.map((p) => [p.kind, p.title]), [['weather', '天気'], ['topic', '関心の分野'], ['news', '主なニュース']]);
  assert.match(parts[1]!.body, /### 補助金・助成金/);
});

test('項目に分ける: 見出しの印が無い、前に届いたブリーフも分ける。見出しの無い文はそのまま', () => {
  const old = '本日は朝会があります。\n\n天気\n- 晴れ\n\n今日が期限の ToDo と期限切れ\n- 見積書\n\n**返事の要りそうなメール（1 件）**\n- 経理部\n\n主なニュース:\n- 公表された';
  assert.deepEqual(briefParts(old).parts.map((p) => p.kind), ['weather', 'todo', 'mail', 'news']);
  assert.match(tidyBrief(old), /^本日は朝会があります。\n\n## 天気\n\n- 晴れ\n\n## 今日が期限の ToDo と期限切れ/);
  assert.equal(tidyBrief(tidyBrief(old)), tidyBrief(old), '二度かけても変わらない');
  assert.equal(tidyBrief('今日は雨です。傘をお持ちください。'), '今日は雨です。傘をお持ちください。');
});

test('ラベル: 期限を過ぎたもの・近いもの・そのほかを分ける', () => {
  const tone = (s: string) => briefLineLabel(s)?.tone;
  assert.deepEqual(['【期限切れ】a', '【遅れ】a', '【今日まで】a', '【あと 3 日】a', '【残りわずか】a', '【返事】a', '【12/27 まで】a'].map(tone), ['late', 'late', 'soon', 'soon', 'soon', 'plain', 'plain']);
  assert.deepEqual(briefLineLabel('【返事】[件名](/mail/t1)'), { label: '返事', tone: 'plain', rest: '[件名](/mail/t1)' });
  assert.equal(briefLineLabel('**会社**: 晴れ'), null);
});

test('朝と週次のまとめる段: 書かせる見出しは、すべて画面が項目として分けられる', () => {
  for (const def of [MORNING_BRIEF, AG05_WEEKLY_BRIEF]) {
    const write = def.steps.at(-1)!;
    assert.ok(write.type === 'agent');
    const titles = [...write.instruction.matchAll(/^- `## ([^`]+)`/gm)].map((m) => m[1]!);
    assert.ok(titles.length >= 14, def.id);
    // 見出しの印を落とした日でも、名前だけで分けられること
    const { parts } = briefParts(titles.map((t) => `${t}\n- x`).join('\n'));
    assert.deepEqual(parts.map((p) => p.title), titles, def.id);
    assert.deepEqual(parts.filter((p) => p.kind === 'other').map((p) => p.title).filter((t) => t !== 'ひとこと'), [], def.id);
    const research = def.steps.filter((s) => s.type === 'agent' && s.tools?.includes('web.research'));
    assert.ok(research.length > 0 && research.every((s) => s.type === 'agent' && /cite: true/.test(s.instruction)), def.id);
  }
});

test('実行エンジン: ブリーフの通知に、道具が返した出典と画面のリンクが元の行き先で入る', async () => {
  const registry = new ToolRegistry();
  const tool = (name: string, result: unknown): Tool => ({ name, risk: 'read', description: name, args: { properties: {} }, invoke: async () => result }) as unknown as Tool;
  registry.register(tool('t.news', { text: `最高値（[見本新聞](${NEWS})）`, sources: [{ title: '見本新聞', url: NEWS }] }));
  registry.register(tool('t.stock', { items: [{ name: 'クリーム', path: ITEM }] }));
  const now = new Date().toISOString();
  const job: Job = { id: 'j1', tenantId: 't', agentId: 'brief-test', agentVersion: 1, requestedBy: 'u', origin: 'schedule', input: {}, createdAt: now };
  let run: Run = { id: 'r1', jobId: 'j1', tenantId: 't', status: 'running', cursor: 0, startedAt: now, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
  const steps: Record<string, unknown>[] = [];
  const created: Notification[] = [];
  const repo = {
    getJob: async () => job, getRun: async () => run, updateRun: async (r: Run) => { run = r; },
    listRunSteps: async () => steps, appendRunStep: async (_t: string, s: Record<string, unknown>) => { steps.push(s); },
    updateRunStep: async (_t: string, s: Record<string, unknown>) => { steps[steps.findIndex((x) => x['id'] === s['id'])] = s; },
    appendAudit: async () => undefined, createNotification: async (n: Notification) => { created.push(n); }, listNotifications: async () => created, listArtifacts: async () => [],
    findUserById: async () => ({ id: 'u', tenantId: 't', displayName: '見本', roles: ['member'] }),
    getTenantSettings: async () => DEFAULT_TENANT_SETTINGS, getUserSettings: async () => structuredClone(DEFAULT_USER_SETTINGS),
    listUserCompartments: async () => [], listUserGroupIds: async () => [], saveBrief: async () => undefined,
  };
  const def: AgentDefinition = {
    schemaVersion: 1, id: 'brief-test', version: 1, name: '朝のブリーフ', category: 'briefing', description: 'テスト', locale: 'ja-JP', compartment: null, inputs: {},
    tools: ['t.news', 't.stock'],
    steps: [
      { id: 'collect', type: 'agent', instruction: '集める', tools: ['t.news', 't.stock'], required: ['t.news', 't.stock'] },
      { id: 'write', type: 'agent', instruction: 'まとめる。最後に [メールを開く](/mail) を添える', tools: [] },
    ],
    constraints: [], limits: { maxSteps: 3, maxTokens: 100_000, timeoutSec: 60 },
  };
  const asked: string[] = [];
  const llm: LlmProvider = {
    name: 'fake',
    complete: async (req: LlmRequest) => {
      const all = JSON.stringify(req.messages);
      asked.push(all);
      const text = asked.length === 1
        ? '```tool\n{"name": "t.news", "args": {}}\n```\n```tool\n{"name": "t.stock", "args": {}}\n```'
        : (() => {
            const marks = [...new Set([...all.matchAll(/link:[0-9a-f]{8}/g)].map((m) => m[0]))].filter((m) => m !== 'link:1a2b3c4d');
            return `株価に注意。\n\n在庫\n- 【期限 1/1】[クリーム](${marks.find((m) => all.includes(`path\\":\\"${m}`) || all.includes(`"path\\\\\\": \\\\\\"${m}`)) ?? ITEM})\n主なニュース\n${marks.map((m) => `- [出典](${m})`).join('\n')}\n- [作った行き先](https://made-up.example/)\n- [メールを開く](/mail)`;
          })();
      return { text, tokensUsed: 1 };
    },
  };
  const engine = new RunEngine({ repo: repo as unknown as Repository, llm, registry, connector: new MockWorkspaceConnector(), files: new MemoryFileStore(), resolveDefinition: () => def });
  assert.equal((await engine.advance(run)).outcome, 'completed');
  assert.ok(asked.every((a) => !a.includes('vertexaisearch')), '長い行き先を推論に渡さない');
  const body = created[0]!.body;
  assert.ok(body.includes(`[出典](${NEWS})`), body);
  assert.ok(body.includes(`(${ITEM})`), body);
  assert.match(body, /## 在庫/, '見出しの印をそろえる');
  assert.ok(body.includes('- 作った行き先') && !body.includes('made-up'), '作られた行き先は外す');
  assert.ok(body.includes('[メールを開く](/mail)'));
});
