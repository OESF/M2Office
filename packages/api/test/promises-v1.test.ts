/**
 * @file 1.x の間に壊さないと約束したものの確かめ（リリース規定 第3.2節、ADR-0224）。
 *
 * `docs/promises/v1/` の写しと、いまの形を比べる。落ちたら、約束を壊している。写しを書き換えて通すのではなく、足す形に直す。
 * 本当にやめるときの手順は、リリース規定 第9章。データの引き継ぎは `npm run smoke:upgrade` で確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { BUILTIN_TOOLS, ToolRegistry, loadExtensionFiles, unpackExtension } from '@m2office/core';
import type { AppDeps } from '../src/context.js';
import { CHAT_HOOK_PATH } from '../src/routes/chat-hooks.js';
import { columnsPublicRoute } from '../src/routes/columns-public.js';
import { formsPublicRoute } from '../src/routes/forms-public.js';
import { inventoryPublicRoute } from '../src/routes/inventory-public.js';
import { siteChatPublicRoute } from '../src/routes/site-chat-public.js';
import { brokenApi, brokenTools, readYaml, toolShapes } from '../../../scripts/promises-lib.mjs';

const at = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const text = (path: string) => readFileSync(at(path), 'utf8');
const WHY = '約束を壊しています（docs/release-process.md 第3.2節・第9章）';

test('外部のアプリの API は、写しにある口・指定・項目を、いまも同じように使える', () => {
  assert.deepEqual(brokenApi(readYaml(text('docs/promises/v1/m2office-apps.openapi.yaml')), readYaml(text('docs/api/m2office-apps.openapi.yaml'))), [], WHY);
});

test('クルーに開いている道具は、写しにある名前・引数・返すものを、いまも同じように使える', () => {
  const was = JSON.parse(text('docs/promises/v1/tools.json')) as Record<string, unknown>;
  assert.ok(Object.keys(was).length > 200);
  assert.ok(!Object.keys(was).some((k) => k.startsWith('accounting.')), 'ベータ版の会計は約束に入れない');
  assert.deepEqual(brokenTools(was, toolShapes(BUILTIN_TOOLS)), [], WHY);
});

test('写しにある見本のクルーのファイル（.m2ext）を、いまも取り込める', async () => {
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const files = readdirSync(at('docs/promises/v1/crews')).filter((f) => f.endsWith('.m2ext'));
  assert.ok(files.length >= 13);
  for (const f of files) {
    const opened = await unpackExtension(readFileSync(at(`docs/promises/v1/crews/${f}`)));
    assert.deepEqual(opened.problems, [], `${f}: ${WHY}`);
    const { pkg, problems } = loadExtensionFiles(opened.files, registry, {});
    assert.deepEqual(problems, [], `${f}: ${WHY}`);
    assert.ok(pkg!.agents.length > 0, f);
  }
});

test('サイトに貼る部品と、外に登録するアドレスは、道を変えない', async () => {
  const deps = { log: { warn: () => undefined } } as unknown as AppDeps;
  const routes = (base: string, app: { routes: { method: string; path: string }[] }) => app.routes.map((r) => `${r.method} ${base}${r.path}`);
  const now = new Set([
    ...routes('/v1/public/inventory', inventoryPublicRoute(deps)), ...routes('/v1/public/columns', columnsPublicRoute(deps)),
    ...routes('/v1/public/forms', formsPublicRoute(deps)), ...routes('/v1/public/site-chat', siteChatPublicRoute(deps as never)),
  ]);
  for (const r of [
    'GET /v1/public/inventory/:key', 'GET /v1/public/inventory/:key/images/:imageId',
    'GET /v1/public/columns/:key', 'GET /v1/public/columns/:key/:id', 'GET /v1/public/columns/:key/:id/cover.png',
    'GET /v1/public/forms/:key', 'POST /v1/public/forms/:key',
    'GET /v1/public/site-chat/:key/widget.js', 'GET /v1/public/site-chat/:key/', 'GET /v1/public/site-chat/:key/icon', 'GET /v1/public/site-chat/app.js',
  ]) assert.ok(now.has(r), `${r}: ${WHY}`);
  // 会社の Google Cloud に登録してもらうアドレス
  assert.equal(CHAT_HOOK_PATH, '/v1/hooks/google-chat', WHY);
  const server = text('packages/api/src/index.ts');
  for (const base of ['inventory', 'columns', 'forms', 'site-chat']) assert.ok(server.includes(`app.route('/v1/public/${base}'`), `/v1/public/${base}: ${WHY}`);
});

test('会社のサイトが読むデータ（コラム・在庫の .json）は、いまの項目を返し続ける', async () => {
  const column = { id: 'c1', title: '見本', description: '説明', date: '2026-12-01T00:00:00Z', html: '<p>本文</p>', hasCover: true };
  const row = { name: '見本の品', category: '雑貨', price: 1200, priceTaxIncluded: true, available: 3, unit: '個', maker: '見本製作所', image: 'f1', status: 'in' };
  const deps = {
    log: { warn: () => undefined },
    columns: { planner: { pageByKey: async () => ({ company: '見本商会', columns: [column] }) } },
    inventory: { publisher: { byKey: async () => ({ generatedAt: '2026-12-01T00:00:00Z', showCount: true, items: [row] }) } },
  } as unknown as AppDeps;
  const c = await (await columnsPublicRoute(deps).request('/k.json')).json() as { company: string; columns: Record<string, unknown>[] };
  assert.equal(c.company, '見本商会');
  for (const k of ['id', 'title', 'description', 'date', 'html']) assert.ok(k in c.columns[0]!, `コラムの ${k}: ${WHY}`);
  const i = await (await inventoryPublicRoute(deps).request('/k.json', { headers: { host: 'a.example.jp' } })).json() as { generatedAt: string; showCount: boolean; items: Record<string, unknown>[] };
  assert.ok('generatedAt' in i && 'showCount' in i, WHY);
  for (const k of ['name', 'category', 'price', 'priceTaxIncluded', 'available', 'unit', 'maker', 'status', 'imageUrl', 'thumbnailUrl']) assert.ok(k in i.items[0]!, `在庫の ${k}: ${WHY}`);
});

test('比べ方: 足したものは通し、消した・必須にした・絞ったものを見つける', () => {
  const api = (over: { path?: string; required?: string; props?: string; enums?: string; param?: string }) => readYaml(`
paths:
  ${over.path ?? '/v1/x'}:
    post:
      parameters:
        - name: q
          in: query
          ${over.param ?? 'required: false'}
          schema: { type: string }
      requestBody:
        content:
          application/json:
            schema: { $ref: '#/components/schemas/In' }
      responses:
        '200':
          description: "よい: 答え"
          content: { application/json: { schema: { type: object, required: [id], properties: { ${over.props ?? 'id: { type: string }, n: { type: integer }'} } } } }
components:
  schemas:
    In:
      type: object
      required: [${over.required ?? 'a'}]
      properties:
        a: { type: string, enum: [${over.enums ?? 'x, y'}] }  # 注
        b: { type: string }
`);
  const was = api({});
  assert.deepEqual(brokenApi(was, was), []);
  assert.deepEqual(brokenApi(was, api({ props: 'id: { type: string }, n: { type: integer }, more: { type: string }', enums: 'x, y, z' })), [], '足すのはよい');
  assert.deepEqual(brokenApi(was, api({ path: '/v1/y' })), ['POST /v1/x: 口が無くなりました']);
  assert.deepEqual(brokenApi(was, api({ required: 'a, b' })), ['POST /v1/x の本文.b: 必須の項目が増えました']);
  assert.deepEqual(brokenApi(was, api({ enums: 'x' })), ['POST /v1/x の本文.a: 値「y」を受け付けなくなりました']);
  assert.deepEqual(brokenApi(was, api({ param: 'required: true' })), ['POST /v1/x の q: 必須になりました']);
  assert.deepEqual(brokenApi(was, api({ props: 'id: { type: integer }' })), ['POST /v1/x の答え 200.id: 型が変わりました（string → integer）', 'POST /v1/x の答え 200.n: 項目が無くなりました']);
  const tool = (o: object) => ({ 't.x': { args: { a: { type: 'string' } }, required: [], returns: { id: { type: 'string' } }, ...o } });
  assert.deepEqual(brokenTools(tool({}), tool({ args: { a: { type: 'string' }, b: { type: 'string' } } })), []);
  assert.deepEqual(brokenTools(tool({}), tool({ required: ['a'] })), ['t.x の引数.a: 必須の項目が増えました']);
  assert.deepEqual(brokenTools(tool({}), tool({ returns: { id: { type: 'string', nullable: true } } })), ['t.x の返すもの.id: 型が変わりました（string → string・null）']);
  assert.deepEqual(brokenTools(tool({}), {}), ['t.x: 道具が無くなりました']);
});
