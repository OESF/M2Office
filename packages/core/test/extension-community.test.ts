/**
 * @file 拡張機能のコミュニティの配布元の単体テスト（仕様書 第54.7.2節、Q-454）。
 *
 * - 目録の置き場の URL（GitHub のリポジトリだけ）と、目録の形（コミットは 40 桁・ライセンスが要る・下げたものは並べない）
 * - 目録は覚えておき、読めないときは前のものを使う。拡張機能は目録に書いたコミットのフォルダだけを読む。GitHub のほかへは読みに行かない
 * - 取り込み: 目録と中身の ID・版が合わなければ入れない。会社が自分で入れた同じ ID のものは上書きしない。出どころを残し、ファイルで取り込み直したら消す
 * - 目録から下げたものは切って管理者に知らせる（同じコミットで一度だけ。入れ直したら切らない）
 * - 頼みの言葉で探す
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CommunityCatalog, parseCatalog, parseCatalogSource, reviewWithdrawn, searchCatalog, type ExtensionEntry } from '../src/index.js';
import { setup } from './builder-fixtures.js';

const enc = (s: string) => new TextEncoder().encode(s);
const ADMIN = { userId: 'u-admin', admin: true };
const C1 = 'a'.repeat(40);
const C2 = 'b'.repeat(40);
const SKILL = (version: string) => ['---', 'name: visitor-desk', 'description: 来客を記録する', 'license: Apache-2.0', 'metadata:', '  m2office-id: community.visitor-desk', `  version: "${version}"`, '---', '# 来客', '', '来客を記録する。', ''].join('\n');
const ENTRY = (commit = C1, version = '1.0.0') => ({ id: 'community.visitor-desk', name: '来客の受付', description: '来客と電話の受付簿', author: 'someone', license: 'Apache-2.0', version, path: 'extensions/visitor-desk', commit });

/** コミュニティのリポジトリ（acme/m2o-community）を真似る。目録はブランチ main、拡張機能はコミットごとの中身。 */
function fakeCommunity(state: { catalog: unknown; trees: Record<string, Record<string, string>>; down?: boolean }): typeof fetch & { urls: string[] } {
  const urls: string[] = [];
  const f = (async (input: string | URL) => {
    const url = String(input);
    urls.push(url);
    if (state.down) return new Response('down', { status: 503 });
    if (url === 'https://raw.githubusercontent.com/acme/m2o-community/main/catalog.json') return Response.json(state.catalog);
    const api = /^https:\/\/api\.github\.com\/repos\/acme\/m2o-community\/contents\/(.*)\?ref=([0-9a-f]{40})$/.exec(url);
    if (api) {
      const dir = decodeURIComponent(api[1]!);
      const files = state.trees[api[2]!] ?? {};
      const names = Object.keys(files).filter((p) => p.startsWith(`${dir}/`));
      if (names.length === 0) return new Response('{}', { status: 404 });
      return Response.json(names.map((p) => ({ type: 'file', name: p.slice(dir.length + 1), path: p, size: files[p]!.length, download_url: `https://raw.githubusercontent.com/acme/m2o-community/${api[2]}/${p}` })));
    }
    const raw = /^https:\/\/raw\.githubusercontent\.com\/acme\/m2o-community\/([0-9a-f]{40})\/(.*)$/.exec(url);
    if (raw && state.trees[raw[1]!]?.[raw[2]!] !== undefined) return new Response(state.trees[raw[1]!]![raw[2]!]);
    return new Response('not found', { status: 404 });
  }) as typeof fetch & { urls: string[] };
  f.urls = urls;
  return f;
}

test('目録の置き場は GitHub のリポジトリだけ。目録の形を確かめ、下げたものは並べない', () => {
  assert.deepEqual(parseCatalogSource('https://github.com/acme/m2o-community'), { owner: 'acme', repo: 'm2o-community', ref: 'main' });
  assert.deepEqual(parseCatalogSource('https://github.com/acme/m2o-community/tree/stable'), { owner: 'acme', repo: 'm2o-community', ref: 'stable' });
  for (const bad of ['', 'http://github.com/a/b', 'https://gitlab.com/a/b', 'https://github.com/a', 'https://github.com/a/b/blob/main', 'https://github.com/a/b/tree/main/x']) {
    assert.equal(parseCatalogSource(bad), null, bad);
  }
  const { catalog, problems } = parseCatalog(JSON.stringify({
    extensions: [
      ENTRY(),
      { ...ENTRY(), id: 'community.no-license', license: '' },
      { ...ENTRY(), id: 'community.short-commit', commit: 'abc123' },
      { ...ENTRY(), id: 'community.bad-path', path: '../etc' },
      { ...ENTRY(), id: 'community.gone' },
      ENTRY(),
    ],
    withdrawn: [{ id: 'community.gone', reason: '外へ送る書き方が見つかった' }],
  }));
  assert.deepEqual(catalog.entries.map((e) => e.id), ['community.visitor-desk']);
  assert.deepEqual(catalog.withdrawn, [{ id: 'community.gone', reason: '外へ送る書き方が見つかった' }]);
  const all = problems.join('\n');
  assert.match(all, /license がありません/);
  assert.match(all, /commit は 40 桁/);
  assert.match(all, /path が形に合いません/);
  assert.match(all, /id が重なっています/);
  assert.match(parseCatalog('{').problems[0]!, /JSON として読めません/);
});

test('目録を覚えておき、読めないときは前のものを使う。拡張機能は目録のコミットのフォルダだけを読む', async () => {
  const state = { catalog: { extensions: [ENTRY()] }, trees: { [C1]: { 'extensions/visitor-desk/SKILL.md': SKILL('1.0.0') } }, down: false };
  const gh = fakeCommunity(state);
  let now = 0;
  const off = new CommunityCatalog({ source: '' });
  assert.equal(off.enabled, false);
  assert.equal((await off.catalog()).ok, false);
  const c = new CommunityCatalog({ source: 'https://github.com/acme/m2o-community', fetch: gh, now: () => now });
  assert.equal(c.url, 'https://github.com/acme/m2o-community');
  const first = await c.catalog();
  assert.ok(first.ok && first.catalog.entries.length === 1);
  await c.catalog();
  assert.equal(gh.urls.filter((u) => u.endsWith('catalog.json')).length, 1, '1 時間のうちは読み直さない');
  now = 2 * 60 * 60_000;
  state.down = true;
  const stale = await c.catalog();
  assert.ok(stale.ok && stale.catalog.entries.length === 1, '読めないときは前のものを使う');
  state.down = false;
  const read = await c.read('community.visitor-desk');
  assert.ok(read.ok && read.files.has('SKILL.md'));
  assert.ok(gh.urls.some((u) => u.includes(`?ref=${C1}`)), '目録に書いたコミットを読む');
  assert.ok(gh.urls.every((u) => u.startsWith('https://api.github.com/') || u.startsWith('https://raw.githubusercontent.com/')));
  assert.equal((await c.read('community.nothing')).ok, false);
});

test('取り込み: 目録と中身が合わなければ入れない。自社の同じ ID は上書きしない。出どころを残し、ファイルで取り込み直したら消す', async () => {
  const t = setup();
  const files = (v: string) => new Map([['SKILL.md', enc(SKILL(v))]]);
  const from = { kind: 'community' as const, id: 'community.visitor-desk', version: '1.0.0', commit: C1, author: 'someone', license: 'Apache-2.0' };
  const url = 'https://github.com/acme/m2o-community/tree/x/extensions/visitor-desk';
  const mismatch = await t.builder.importPackage('t1', ADMIN, files('1.0.1'), 10, { kind: 'community', url, from });
  assert.ok(!mismatch.ok && /目録と中身が合いません/.test(mismatch.reason));
  const ok = await t.builder.importPackage('t1', ADMIN, files('1.0.0'), 10, { kind: 'community', url, from });
  assert.ok(ok.ok);
  assert.deepEqual(t.privates[0]!.source, from);
  // 新しい版（更新）は、同じ出どころのものとして入れ直せる
  const updated = await t.builder.importPackage('t1', ADMIN, files('1.1.0'), 10, { kind: 'community', url, from: { ...from, version: '1.1.0', commit: C2 } });
  assert.ok(updated.ok);
  assert.equal(t.privates[0]!.source?.commit, C2);
  // ファイルから取り込み直したら、出どころを消す
  await t.builder.importPackage('t1', ADMIN, files('1.1.0'), 10, { kind: 'file' });
  assert.equal(t.privates[0]!.source, null);
  // 自社のもの（出どころの無い同じ ID）は、コミュニティのもので上書きしない
  const own = await t.builder.importPackage('t1', ADMIN, files('1.0.0'), 10, { kind: 'community', url, from });
  assert.ok(!own.ok && /同じ ID の自社専用の拡張機能/.test(own.reason));
});

test('目録から下げたものは切って管理者に知らせる。同じコミットでは一度だけで、入れ直したら切らない', async () => {
  const state = { catalog: { extensions: [], withdrawn: [{ id: 'community.visitor-desk', reason: '外へ送る書き方が見つかった' }] }, trees: {} };
  const catalog = new CommunityCatalog({ source: 'https://github.com/acme/m2o-community', fetch: fakeCommunity(state) });
  let enabled = true;
  const audits: { action: string; targetId: string; detail: unknown }[] = [];
  const notices: { userId: string; title: string; body: string }[] = [];
  const repo = {
    listUsers: async () => [{ id: 'u-admin', roles: ['admin'], status: 'active' }, { id: 'u-sato', roles: ['member'], status: 'active' }],
    setExtensionEnabled: async (_t: string, _id: string, on: boolean) => { enabled = on; return true; },
    appendAudit: async (a: { action: string; targetId: string; detail: unknown }) => { audits.push(a); },
    listAuditSince: async (_t: string, actions: string[]) => audits.filter((a) => actions.includes(a.action)),
    createNotification: async (n: { userId: string; title: string; body: string }) => { notices.push(n); },
  } as never;
  const entries = async () => [{
    pkg: { manifest: { id: 'community.visitor-desk', name: '来客の受付' } }, origin: 'private',
    installed: { enabled }, community: { kind: 'community', id: 'community.visitor-desk', version: '1.0.0', commit: C1, author: 'someone', license: 'MIT' },
  }] as unknown as ExtensionEntry[];
  assert.deepEqual(await reviewWithdrawn({ repo, catalog, entries }, 'a'), ['community.visitor-desk']);
  assert.equal(enabled, false);
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.userId, 'u-admin');
  assert.match(notices[0]!.body, /外へ送る書き方が見つかった/);
  // 管理者が理由を読んで入れ直したら、もう切らない
  enabled = true;
  assert.deepEqual(await reviewWithdrawn({ repo, catalog, entries }, 'a'), []);
  assert.equal(enabled, true);
  // コミュニティを使わない M2Office では何もしない
  assert.deepEqual(await reviewWithdrawn({ repo, catalog: new CommunityCatalog({ source: null }), entries }, 'a'), []);
});

test('頼みの言葉で探す（名前・説明・作った人に含まれる言葉が多い順）', () => {
  const list = [
    { ...ENTRY(), id: 'community.a', name: '来客の受付', description: '来客と電話の受付簿' },
    { ...ENTRY(), id: 'community.b', name: '電話のメモ', description: '電話を記録する' },
    { ...ENTRY(), id: 'community.c', name: '備品の貸し出し', description: '機材を貸す' },
  ];
  assert.deepEqual(searchCatalog(list, '来客 電話').map((e) => e.id), ['community.a', 'community.b']);
  assert.deepEqual(searchCatalog(list, '貸し出し').map((e) => e.id), ['community.c']);
  assert.equal(searchCatalog(list, '').length, 3);
  assert.equal(searchCatalog(list, '給与').length, 0);
});
