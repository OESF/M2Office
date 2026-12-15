/**
 * @file 開発者マニュアルの見本（examples/）の単体テスト（開発者マニュアル 第12章、仕様書 第12.1.2節 段 4）。
 *
 * - examples/extensions/ の下のクルーと、公開スキルを移した例（examples/skill-migration/migrated・examples/public-skill-to-crew/team-3p）が、取り込みと同じ確かめを通る
 * - 入口の見本が、それぞれの入口の種類を持つ。業種の見本が、表・決まり・画面・基準のデータ・スマホのページを持つ
 * - 公開スキルの元の形（original）は、手元の道具とプログラムを除いた注意つきで読める
 * - 見本の MCP サーバー（examples/mcp-servers/parts-catalog）が、M2Office の MCP の接続の口と話せる
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { BUILTIN_TOOLS, HttpMcpClient, ToolRegistry, loadExtension } from '../src/index.js';

const ROOT = new URL('../../../examples/', import.meta.url).pathname;
const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

const load = (dir: string) => loadExtension(`${ROOT}${dir}`, registry, {});

test('examples/extensions の見本と、移したロールは、どれも確かめを通る', () => {
  const dirs = readdirSync(`${ROOT}extensions`, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => `extensions/${d.name}`);
  assert.ok(dirs.length >= 12, `見本が足りません（${dirs.length}）`);
  for (const dir of [...dirs, 'skill-migration/migrated', 'public-skill-to-crew/team-3p']) {
    const { pkg, problems } = load(dir);
    assert.deepEqual(problems, [], dir);
    assert.ok(pkg!.manifest.id.startsWith('jp.example.'), `${dir}: ID は jp.example. で始める`);
    // 色の計算は、画面の計算だけを見せる見本で、評価のケースを持たない
    if (dir !== 'extensions/color-lab') assert.ok(pkg!.agents.every((a) => (a.evals?.length ?? 0) > 0), `${dir}: 評価のケースが要ります`);
  }
});

test('入口の見本は、それぞれの入口を 1 つ持つ', () => {
  const kinds: Record<string, string> = {
    'entrance-time': 'time', 'entrance-mail': 'mail', 'entrance-chat': 'chat', 'entrance-form': 'form', 'entrance-call': 'call',
  };
  for (const [dir, kind] of Object.entries(kinds)) {
    const { pkg } = load(`extensions/${dir}`);
    assert.deepEqual(pkg!.triggers!.map((t) => t.kind ?? 'time'), [kind], dir);
  }
});

test('業種の見本は、表・決まり・画面・基準のデータ・スマホのページを見せる', () => {
  const law = load('extensions/law-matters').pkg!;
  assert.deepEqual(law.tables!.map((t) => t.scope), ['people', 'people']);
  assert.equal(law.rules!.length, 1);
  const craft = load('extensions/craft-orders').pkg!;
  const orders = craft.tables!.find((t) => t.key === 'orders')!;
  assert.ok(orders.fields.find((f) => f.key === 'item')!.choices!.includes('革の名刺入れ'), '品物の選択肢は基準のデータから作る');
  assert.deepEqual(orders.fields.filter((f) => f.type === 'formula').map((f) => f.key), ['amount', 'ready_on']);
  const school = load('extensions/school-attendance').pkg!;
  assert.deepEqual(school.screens!.find((s) => s.table === 'students')!.mobile!.actions.map((a) => a.name), ['出席', '遅刻']);
});

test('公開スキルの元の形は、手元の道具とプログラムを除いた注意つきで読める', () => {
  const { problems, notices } = load('skill-migration/original');
  assert.deepEqual(problems, []);
  const text = (notices ?? []).join('\n');
  assert.match(text, /scripts\/tidy_transcript\.py/);
  assert.match(text, /model は使いません/);
});

test('見本の MCP サーバーは、M2Office の MCP の接続の口と話せる', async (t) => {
  const { start, callTool } = await import(`${ROOT}mcp-servers/parts-catalog/server.mjs`) as {
    start: (port: number) => import('node:http').Server;
    callTool: (name: string, args: Record<string, unknown>) => { isError?: boolean };
  };
  const server = start(0);
  t.after(() => server.close());
  await new Promise((r) => server.once('listening', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const client = new HttpMcpClient();

  const listed = await client.listTools(url);
  assert.ok(listed.ok, listed.ok ? '' : listed.error);
  assert.deepEqual(listed.tools.map((x) => x.name).sort(), ['get_stock', 'search_parts']);

  const found = await client.callTool(url, 'search_parts', { query: 'M3' });
  assert.ok(found.ok);
  assert.match(found.ok ? found.text : '', /P-1002/);
  const stock = await client.callTool(url, 'get_stock', { part_no: 'p-1002' });
  assert.match(stock.ok ? stock.text : '', /在庫 35 個/);
  const missing = await client.callTool(url, 'get_stock', { part_no: 'Z-9999' });
  assert.match(missing.ok ? missing.text : '', /台帳にありません/);
  // 引数の誤りは isError で返り、接続の口は失敗として扱う
  assert.equal(callTool('search_parts', {}).isError, true);
  const bad = await client.callTool(url, 'search_parts', {});
  assert.equal(bad.ok, false);
});
