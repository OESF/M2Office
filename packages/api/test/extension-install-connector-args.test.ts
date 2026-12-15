/**
 * @file クルーを入れて同梱の接続を登録するときに、MCP サーバのツールの一覧から引数の定義を写すことの確かめ（仕様書 第12.11.3節「引数の定義」）。
 *
 * 写すのは引数の定義だけで、説明と危険度は同意した宣言のままにすること、
 * つながらないとき・認証の要る接続・すでにある接続では宣言のまま（または触らず）にすることを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withListedArgs, type ExtensionPackage, type McpClient, type TenantConnection } from '@m2office/core';
import { installExtensionPackage } from '../src/extension-switch.js';

/** 見本の部品の台帳のコネクタを同梱したクルー。 */
function pkg(auth: 'none' | 'api_key' = 'none'): ExtensionPackage {
  return {
    manifest: { id: 'jp.example.parts-lookup', name: '部品の在庫', version: '1.0.0', permissions: { tools: ['parts-catalog.get_stock'], max_risk_level: 'read' } },
    agents: [],
    connectors: [{
      id: 'parts-catalog', name: '部品の台帳', transport: 'http', url: 'http://localhost:3990/mcp', auth: { type: auth },
      tools: [{ name: 'get_stock', description: '在庫を返します', risk: 'read' }],
    }],
  } as never;
}

/** 登録された接続を覚える見本のデータベース。 */
function repo(existing: TenantConnection[] = []) {
  const saved: TenantConnection[] = [];
  return {
    saved,
    repo: {
      installExtension: async () => {},
      listConnections: async () => existing,
      saveConnection: async (c: TenantConnection) => { saved.push(c); },
      appendAudit: async () => {},
    } as never,
  };
}

const LISTED: Awaited<ReturnType<McpClient['listTools']>> = {
  ok: true,
  tools: [{
    name: 'get_stock', description: '部品の番号（例: P-1002）から在庫を返します。取り置きはしません',
    args: { properties: { part_no: { type: 'string', description: '部品の番号' } }, required: ['part_no'] },
    inputSchema: { type: 'object', properties: { part_no: { type: 'string', description: '部品の番号' } }, required: ['part_no'] },
  }],
};

test('同梱の接続を登録するとき、ツールの一覧から引数の定義を写し、説明と危険度は宣言のままにする', async () => {
  const r = repo();
  const asked: string[] = [];
  await installExtensionPackage(r.repo, 't1', 'u1', pkg(), 'private', async (url) => { asked.push(url); return LISTED; });
  assert.deepEqual(asked, ['http://localhost:3990/mcp']);
  const tool = r.saved[0]!.tools[0]!;
  assert.deepEqual(tool.args?.required, ['part_no']);
  assert.equal((tool.inputSchema as { type: string }).type, 'object');
  assert.equal(tool.description, '在庫を返します');
  assert.equal(tool.risk, 'read');
});

test('つながらないときは、宣言のまま登録する', async () => {
  const r = repo();
  await installExtensionPackage(r.repo, 't1', 'u1', pkg(), 'private', async () => ({ ok: false, error: 'fetch failed' }));
  assert.equal(r.saved[0]!.tools[0]!.args, undefined);
  const thrown = repo();
  await installExtensionPackage(thrown.repo, 't1', 'u1', pkg(), 'private', async () => { throw new Error('boom'); });
  assert.equal(thrown.saved.length, 1);
  assert.equal(thrown.saved[0]!.tools[0]!.args, undefined);
});

test('認証の要る接続は、許可を得るまで一覧を読まない。すでにある接続は触らない', async () => {
  const keyed = repo();
  let calls = 0;
  await installExtensionPackage(keyed.repo, 't1', 'u1', pkg('api_key'), 'private', async () => { calls++; return LISTED; });
  assert.equal(calls, 0);
  assert.equal(keyed.saved[0]!.tools[0]!.args, undefined);

  const have = repo([{ id: 'parts-catalog', url: 'http://localhost:3990/mcp' } as TenantConnection]);
  await installExtensionPackage(have.repo, 't1', 'u1', pkg(), 'private', async () => { calls++; return LISTED; });
  assert.equal(calls, 0);
  assert.deepEqual(have.saved, []);
});

test('宣言に引数の定義があるツールと、一覧に無いツールは、そのままにする', () => {
  const own = { properties: { no: { type: 'string' } }, required: ['no'] };
  const conn = {
    id: 'parts-catalog', tools: [{ name: 'get_stock', description: '在庫', risk: 'read', args: own }, { name: 'gone', description: '無い', risk: 'read' }],
  } as unknown as TenantConnection;
  const out = withListedArgs(conn, LISTED.ok ? LISTED.tools : []);
  assert.deepEqual(out.tools[0]!.args, own);
  assert.equal(out.tools[1]!.args, undefined);
});
