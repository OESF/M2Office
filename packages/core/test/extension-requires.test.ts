/**
 * @file 拡張機能の要るもの（内蔵の業務と会社の接続）の単体テスト（仕様書 第54.4.6節）。
 *
 * - `metadata.m2office-requires` を読み、道具から分かるもの（業務・WordPress・LINE）を足して `manifest.json` の `requires` にする
 * - 見積書の道具は販売の書類を要るものにしない
 * - 知らない名前は取り込むときに知らせ、満たせないものとして扱う
 * - 会社に業務・接続が無ければ、入れた拡張機能を使えないものにし、足りないものを返す。そろえば使える
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type TenantSettings } from '@m2office/shared';
import {
  BUILTIN_BUSINESS_IDS, BUILTIN_EXTENSIONS, BUILTIN_TOOLS, ExtensionHub, OFFICIAL_AGENTS, ToolRegistry,
  consentSnapshot, encodeFiles, inferRequires, loadExtensionFiles, parseRequires, unmetRequirements,
  type ExtensionFiles, type InstalledExtension, type PrivateExtension, type Repository,
} from '../src/index.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

/** SKILL.md だけの拡張機能。 */
function skill(tools: string, requires?: string): ExtensionFiles {
  const meta = requires === undefined ? '' : `metadata:\n  m2office-id: jp.example.site-note\n  m2office-requires: "${requires}"\n`;
  const text = `---\nname: site-note\ndescription: サイトの直し案を作り、お知らせにも出す\nallowed-tools: ${tools}\n${meta || 'metadata:\n  m2office-id: jp.example.site-note\n'}---\n# サイトの直し\n頼まれたとおりにサイトの直し案を作る。\n`;
  return new Map([['SKILL.md', new TextEncoder().encode(text)]]);
}

test('m2office-requires を読み、接続の種類とほかを分ける。知らない名前も残す', () => {
  const r = parseRequires('announcements, line、web-columns  wordpress future-thing');
  assert.deepEqual(r.connections, ['line', 'wordpress']);
  assert.deepEqual(r.businesses, ['announcements', 'web-columns', 'future-thing']);
  assert.deepEqual(r.unknown, ['future-thing']);
  assert.deepEqual(parseRequires(undefined), { businesses: [], connections: [], unknown: [] });
});

test('道具から分かる業務と接続を足す。見積書の道具は販売の書類を要らない', () => {
  assert.deepEqual(inferRequires(['site_updates.propose', 'gmail.send'], { businesses: [], connections: [] }),
    { businesses: ['site-updates'], connections: ['wordpress'] });
  assert.deepEqual(inferRequires(['members.send_line'], { businesses: [], connections: [] }), { businesses: ['members'], connections: ['line'] });
  assert.deepEqual(inferRequires(['columns.draft'], { businesses: [], connections: [] }), { businesses: ['web-columns'] }, 'コラムを書くだけなら WordPress は要らない');
  assert.deepEqual(inferRequires(['columns.place'], { businesses: [], connections: [] }), { businesses: ['web-columns'], connections: ['wordpress'] });
  assert.equal(inferRequires(['quote.create', 'quote.find', 'work.status', 'gmail.send'], { businesses: [], connections: [] }), undefined);
  assert.deepEqual(inferRequires(['announcements.publish'], { businesses: [], connections: ['line'] }), { businesses: ['announcements'], connections: ['line'] });
});

test('内蔵の業務の ID は、会社ごとの見え方の内蔵の拡張と同じ', () => {
  assert.deepEqual([...BUILTIN_BUSINESS_IDS].sort(), BUILTIN_EXTENSIONS.map((b) => b.pkg.manifest.id).sort());
});

test('SKILL.md から組み立てると、書いたものと道具から分かるものが requires に入る', () => {
  const res = loadExtensionFiles(skill('site_updates.propose announcements.publish', 'line'), registry);
  assert.deepEqual(res.problems, []);
  assert.deepEqual(res.pkg!.manifest.requires, { businesses: ['announcements', 'site-updates'], connections: ['line', 'wordpress'] });
  // 何も要らない拡張機能は requires を持たない
  const plain = loadExtensionFiles(skill('gmail.list'), registry);
  assert.equal(plain.pkg!.manifest.requires, undefined);
  // 知らない名前は取り込むときに知らせる
  const odd = loadExtensionFiles(skill('gmail.list', 'future-thing'), registry);
  assert.ok((odd.notices ?? []).some((n) => n.includes('future-thing')), (odd.notices ?? []).join('\n'));
  assert.deepEqual(odd.pkg!.manifest.requires, { businesses: ['future-thing'] });
});

test('会社に無い業務と接続を、管理者に見せる名前で返す', () => {
  const req = { businesses: ['site-updates', 'future-thing'], connections: ['wordpress', 'line'] };
  const missing = unmetRequirements(req, DEFAULT_TENANT_SETTINGS);
  assert.equal(missing.length, 4);
  assert.ok(missing.some((m) => m.includes('サイトの更新')));
  assert.ok(missing.some((m) => m.includes('future-thing')));
  assert.ok(missing.some((m) => m.includes('WordPress')));
  assert.ok(missing.some((m) => m.includes('LINE')));
  const ready = settingsWith({ siteOn: true, wordpress: true, line: true });
  assert.deepEqual(unmetRequirements({ businesses: ['site-updates'], connections: ['wordpress', 'line'] }, ready), []);
  assert.deepEqual(unmetRequirements(undefined, DEFAULT_TENANT_SETTINGS), []);
});

/** サイトの更新の入り切りと、WordPress・LINE の接続を変えた会社の設定。 */
function settingsWith(o: { siteOn: boolean; wordpress: boolean; line?: boolean }): TenantSettings {
  return {
    ...DEFAULT_TENANT_SETTINGS,
    siteUpdates: { ...DEFAULT_TENANT_SETTINGS.siteUpdates, enabled: o.siteOn },
    webColumns: { ...DEFAULT_TENANT_SETTINGS.webColumns, wordpress: o.wordpress ? { siteUrl: 'https://www.alpha.example', username: 'editor' } as never : null },
    inquiries: { ...DEFAULT_TENANT_SETTINGS.inquiries, line: o.line ? { botName: '見本の窓口' } as never : null },
  };
}

test('入れた後に業務を切った・接続が無いときは使えず、そろえば使える', async () => {
  let settings = settingsWith({ siteOn: false, wordpress: false });
  const files = skill('site_updates.propose');
  const { pkg } = loadExtensionFiles(files, registry);
  const installed: InstalledExtension[] = [{
    tenantId: 'a', extensionId: pkg!.manifest.id, version: pkg!.manifest.version, consentedPermissions: consentSnapshot(pkg!),
    installedBy: 'u', installedAt: new Date().toISOString(), enabled: true,
  }];
  const privates: PrivateExtension[] = [{
    tenantId: 'a', extensionId: pkg!.manifest.id, version: pkg!.manifest.version, files: encodeFiles(files), sizeBytes: 1,
    importedBy: 'u', importedAt: new Date().toISOString(),
  }];
  const repo = {
    listInstalledExtensions: async () => installed,
    listDisabledConnectorTools: async () => [],
    getTenantSettings: async () => settings,
    listPrivateExtensions: async () => privates,
    listConnections: async () => [],
    saveConnection: async () => undefined,
  } as unknown as Repository;
  const hub = new ExtensionHub({ repo, registry, official: OFFICIAL_AGENTS, packages: [] });
  const agentId = pkg!.agents[0]!.id;

  let view = await hub.forTenant('a');
  let entry = view.entries.find((e) => e.pkg.manifest.id === pkg!.manifest.id)!;
  assert.equal(entry.active, false);
  assert.equal(entry.unmet.length, 2, entry.unmet.join('・'));
  assert.equal(view.isAvailable(agentId), false, '業務も接続も無ければ使えない');

  settings = settingsWith({ siteOn: true, wordpress: false });
  view = await hub.forTenant('a');
  entry = view.entries.find((e) => e.pkg.manifest.id === pkg!.manifest.id)!;
  assert.deepEqual(entry.unmet.length, 1);
  assert.equal(view.isAvailable(agentId), false, '接続が無ければ使えない');

  settings = settingsWith({ siteOn: true, wordpress: true });
  view = await hub.forTenant('a');
  entry = view.entries.find((e) => e.pkg.manifest.id === pkg!.manifest.id)!;
  assert.deepEqual(entry.unmet, []);
  assert.equal(entry.active, true);
  assert.equal(view.isAvailable(agentId), true, 'そろえば使える');
  // 内蔵の拡張は要るものを持たない
  assert.ok(view.entries.filter((e) => e.origin === 'builtin').every((e) => e.unmet.length === 0));
});
