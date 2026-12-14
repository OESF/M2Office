/**
 * @file 拡張機能の開発キットの部品の単体テスト（仕様書 第54.8.1節、Q-455）。
 *
 * - 書き始めのファイルは、そのまま取り込みと同じ確かめを通る（業務だけ・台帳）。名前と ID の形を確かめる
 * - 試す相手は手元の開発サーバーだけ
 * - 評価のケースを並べ、評価のケースの無い業務を見つける。実行の結果から答えの文を取り出す
 * - 全部入りの見本（予約の受付）が、表・決まり・入口・箱に入れた画面・会社ごとの設定・評価のケースを持って確かめを通る
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_TOOLS, ToolRegistry, agentsWithoutEvals, evalCasesOf, isLocalApiUrl, loadExtension, loadExtensionFiles, runAnswerText, scaffoldExtension,
} from '../src/index.js';

const SAMPLE = new URL('../../../examples/extensions/reservation-desk', import.meta.url).pathname;
const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);
const enc = (s: string) => new TextEncoder().encode(s);

test('書き始めのファイルは、そのまま確かめを通る（業務だけ・台帳）', () => {
  const skill = scaffoldExtension({ name: 'visitor-desk' });
  assert.ok(skill.ok);
  assert.equal(skill.id, 'skill.visitor-desk');
  assert.deepEqual([...skill.files.keys()].sort(), ['HELP.md', 'SKILL.md', 'evals/cases.json']);
  const a = loadExtensionFiles(new Map([...skill.files].map(([p, b]) => [p, enc(b)])), registry, {});
  assert.deepEqual(a.problems, []);
  assert.equal(a.pkg!.agents[0]!.evals!.length, 2);

  const ledger = scaffoldExtension({ name: 'lending-desk', kind: 'ledger', id: 'jp.example.lending-desk' });
  assert.ok(ledger.ok);
  assert.ok(ledger.files.has('tables/items.json'));
  const b = loadExtensionFiles(new Map([...ledger.files].map(([p, s]) => [p, enc(s)])), registry, {});
  assert.deepEqual(b.problems, []);
  assert.equal(b.pkg!.manifest.id, 'jp.example.lending-desk');
  assert.equal(b.pkg!.tables!.length, 1);
  assert.ok(b.pkg!.agents[0]!.tools.includes('x.jp.example.lending-desk.items.create'));
});

test('名前・形・ID が合わなければ作らない', () => {
  for (const name of ['Bad', 'a', '1abc', 'with_underscore', 'x'.repeat(41)]) {
    assert.equal(scaffoldExtension({ name }).ok, false, name);
  }
  assert.equal(scaffoldExtension({ name: 'ok-name', kind: 'nope' as never }).ok, false);
  assert.equal(scaffoldExtension({ name: 'ok-name', id: 'NoDots' }).ok, false);
  assert.equal(scaffoldExtension({ name: 'ok-name', id: 'jp.example.ok-name' }).ok, true);
});

test('試す相手は手元の開発サーバーだけ', () => {
  for (const u of ['http://localhost:3101', 'http://127.0.0.1:3101', 'http://[::1]:3101', 'https://a.localhost']) assert.equal(isLocalApiUrl(u), true, u);
  for (const u of ['https://m2office.example', 'http://localhost.example', 'http://10.0.0.5:3101', 'ftp://localhost', 'not a url']) assert.equal(isLocalApiUrl(u), false, u);
});

test('評価のケースを並べ、無い業務を見つけ、実行の結果から答えの文を取り出す', () => {
  const pkg = {
    agents: [
      { id: 'jp.example.x:a', name: '業務 A', evals: [{ name: '電話', input: { request: '電話' }, expect: '足す', checks: { mention: [['電話']] } }, { name: '来客', input: {}, expect: '足す' }] },
      { id: 'jp.example.x:b', name: '業務 B', evals: [] },
    ],
  } as never;
  assert.equal(evalCasesOf(pkg).length, 2);
  assert.deepEqual(evalCasesOf(pkg, '電話').map((c) => [c.agentId, c.name, !!c.checks]), [['jp.example.x:a', '電話', true]]);
  assert.deepEqual(agentsWithoutEvals(pkg), ['jp.example.x:b']);
  assert.equal(runAnswerText({ steps: [{ output: { text: '答え 1', tools: [] } }, { output: '答え 2' }, { output: null }], artifacts: [{ body: '本文' }, { body: 3 }] }), '答え 1\n答え 2\n本文');
  assert.equal(runAnswerText({}), '');
});

test('全部入りの見本（予約の受付）は、入れられるものをひととおり持って確かめを通る', () => {
  const { pkg, problems } = loadExtension(SAMPLE, registry, {});
  assert.deepEqual(problems, []);
  assert.equal(pkg!.manifest.id, 'jp.example.reservation-desk');
  assert.equal(pkg!.tables!.length, 1);
  assert.equal(pkg!.rules!.length, 1);
  assert.deepEqual(pkg!.triggers!.map((t) => t.kind ?? 'time').sort(), ['form', 'time']);
  assert.equal(pkg!.views!.length, 1);
  assert.ok(pkg!.settings!.some((s) => s.required));
  assert.equal(evalCasesOf(pkg!).length, 3);
  assert.deepEqual(agentsWithoutEvals(pkg!), []);
});
