/**
 * @file 拡張機能の要るもの（内蔵の業務と会社の接続）の単体テスト（仕様書 第54.4.6節）。
 *
 * - `metadata.m2office-requires` を読み、道具から分かるもの（業務・WordPress・LINE）を足して `manifest.json` の `requires` にする
 * - 見積書の道具は販売の書類を要るものにしない
 * - 知らない名前は取り込むときに知らせ、満たせないものとして扱う
 * - 会社に業務・接続が無ければ、入れた拡張機能を使えないものにし、足りないものを返す。そろえば使える
 * - AI が作るときは、会社で使えない業務・接続の道具を見せず、選んでも使わない。前の版が使っていた道具は黙って外さない
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type TenantSettings } from '@m2office/shared';
import { DRAFT, fakeLlm, setup } from './builder-fixtures.js';
import {
  BUILTIN_BUSINESS_IDS, BUILTIN_EXTENSIONS, BUILTIN_TOOLS, ExtensionHub, OFFICIAL_AGENTS, ToolRegistry,
  trialExtensionOpen, builderCatalog, connectorTools, consentSnapshot, decodeFiles, encodeFiles, inferRequires, loadExtensionFiles, parseRequires, pickBuilderTools, unmetRequirements,
  type ExtensionFiles, type InstalledExtension, type PrivateExtension, type Repository, type TenantConnection,
} from '../src/index.js';
import { draftToFiles } from '../src/extension-tables/builder.js';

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

test('作るときの道具の一覧は、会社で使える業務と接続の道具だけ。選んでも使わず、前の版の道具は残す', async () => {
  // 一覧の関数は、使えるかの確かめを渡したときだけ絞る（ひな形として出すときは絞らない）
  const noSite = (n: string) => !n.startsWith('site_updates.');
  assert.ok(builderCatalog(registry).some((t) => t.name === 'site_updates.propose'));
  assert.ok(!builderCatalog(registry, noSite).some((t) => t.name === 'site_updates.propose'));
  assert.deepEqual(pickBuilderTools(['site_updates.propose', 'memo.add'], registry, noSite), { tools: ['memo.add'], dropped: ['site_updates.propose'] });

  const s = setup();
  const admin = { userId: 'u-admin', admin: true };
  const skillOf = (id: string) => new TextDecoder().decode(decodeFiles(s.privates.find((p) => p.extensionId === id)!.files).get('ROLE.md'));
  /** 推論に見せた言葉を覚える、決まった答えを返す推論。 */
  const watching = (answer: object) => {
    const llm = fakeLlm([JSON.stringify(answer)]);
    const seen: string[] = [];
    const complete = llm.complete.bind(llm);
    llm.complete = (async (req: { messages: { content: string }[] }) => { seen.push(req.messages.map((m) => m.content).join('\n')); return complete(req as never); }) as never;
    return { llm, seen };
  };
  const draft = { ...DRAFT, name: 'site-notes', title: 'サイトの直しの控え', tools: ['site_updates.propose', 'memo.add'] };

  // 使えなかった道具は、名前と種類だけ数える（第54.4.8節）
  const gaps: { kind: string; tool: string }[] = [];
  s.builder['deps'].repo.addToolGaps = async (_t: string, g: readonly { kind: string; tool: string }[]) => { gaps.push(...g); };

  // サイトの更新も WordPress も無い会社: 推論に見せず、選んでも入れない
  const first = watching({ ...draft, tools: [...draft.tools, 'evil.run', '請求書を送る'] });
  const made = await s.builder.build('t1', admin, 'サイトの直しを控えたい', first.llm);
  assert.ok(made.ok);
  assert.doesNotMatch(first.seen[0]!, /site_updates\.propose/, '使えない業務の道具は推論に見せない');
  assert.match(first.seen[0]!, /memo\.add/);
  assert.doesNotMatch(skillOf('skill.site-notes'), /site_updates\.propose/, '選んでも使わない');
  assert.ok(made.changes.some((c) => c.includes('site_updates.propose')), '入れなかった道具を伝える');
  assert.deepEqual(gaps, [{ kind: 'unusable', tool: 'site_updates.propose' }, { kind: 'not_in_catalog', tool: 'evil.run' }], '名前の形でないものは数えない');

  // そろえた会社では見せて使う
  const shared = structuredClone(DEFAULT_TENANT_SETTINGS);
  await s.builder['deps'].repo.saveTenantSettings('t1', 'siteUpdates', { ...shared.siteUpdates, enabled: true });
  await s.builder['deps'].repo.saveTenantSettings('t1', 'webColumns', { ...shared.webColumns, wordpress: { siteUrl: 'https://www.alpha.example', username: 'editor' } });
  const second = watching({ ...draft, name: 'site-notes2' });
  const made2 = await s.builder.build('t1', admin, 'サイトの直しを控えたい', second.llm);
  assert.ok(made2.ok);
  assert.match(second.seen[0]!, /site_updates\.propose/);
  assert.match(skillOf('skill.site-notes2'), /site_updates\.propose/);

  // 後で業務を止めても、直すときに前の版の道具を黙って外さない（入った後に「足りないもの」として出る）
  await s.builder['deps'].repo.saveTenantSettings('t1', 'siteUpdates', { ...shared.siteUpdates, enabled: false });
  const third = watching({ ...draft, name: 'site-notes2', title: 'サイトの直しの控え（直した）' });
  const revised = await s.builder.revise('t1', admin, 'skill.site-notes2', '名前を変えて', third.llm);
  assert.ok(revised.ok);
  assert.match(skillOf('skill.site-notes2'), /site_updates\.propose/);
});

test('作るときの一覧に会社の接続の読む道具を入れ、承認の段を置かずに使う。会社で読むだけでなくなったら使えない（第54.4.7節）', async () => {
  const acct = (risk: 'read' | 'external-send'): TenantConnection => ({
    tenantId: 'a', id: 'acct', name: '会計', transport: 'http', url: 'https://mcp.acct.example/mcp', auth: { type: 'none' },
    tools: [
      { name: 'list_invoices', description: `請求書を探す。${'とても長い説明。'.repeat(40)}`, risk },
      { name: 'post_entry', description: '仕訳を入れる', risk: 'external-send' },
      { name: 'review_change', description: '直す前と後を見る', risk: 'read', role: 'review' },
    ],
    origin: 'manual', createdBy: 'u', createdAt: '', updatedAt: '',
  });
  const tenantReg = registry.extend(connectorTools(acct('read')));
  const names = builderCatalog(tenantReg).map((t) => t.name);
  assert.ok(names.includes('acct.list_invoices'), '読む道具は入れる');
  assert.ok(!names.includes('acct.post_entry'), '書く道具は入れない');
  assert.ok(!names.includes('acct.review_change'), '見直しの道具は入れない');
  assert.ok(builderCatalog(tenantReg).find((t) => t.name === 'acct.list_invoices')!.description.length <= 160, '相手の説明は短く切る');
  assert.ok(!builderCatalog(registry).some((t) => t.name.startsWith('acct.')), '接続の無い登録簿では入れない');
  assert.deepEqual(pickBuilderTools(['acct.list_invoices', 'acct.post_entry'], tenantReg).tools, ['acct.list_invoices']);

  // 作ったものには読むだけの印が付き、承認の段を置かない
  const files = draftToFiles({ ...DRAFT, tools: ['memo.add', 'acct.list_invoices'] }, 'skill.equipment-lending', '1.0.0');
  const text = new TextDecoder().decode(files.get('ROLE.md'));
  assert.match(text, /m2office-reads: "acct\.list_invoices"/);
  const res = loadExtensionFiles(files, registry);
  assert.deepEqual(res.problems, []);
  const agent = res.pkg!.agents[0]!;
  assert.deepEqual(agent.steps.map((x) => x.type), ['agent'], '承認の段を置かない');
  assert.deepEqual(agent.connectionReads, ['acct.list_invoices']);
  assert.equal(res.pkg!.manifest.permissions.max_risk_level, 'write-internal', '表に書くだけ。接続の道具を送るものとして数えない');
  // 印が無ければ、いままでどおり承認の段を置く
  const unmarked = new Map(files);
  unmarked.set('ROLE.md', new TextEncoder().encode(text.replace(/\n {2}m2office-reads: .*$/m, '')));
  assert.ok(loadExtensionFiles(unmarked, registry).pkg!.agents[0]!.steps.some((x) => x.type === 'approval'));

  // 会社で読むだけのときは使え、管理者が危険度を変えたら使えない
  let conn = acct('read');
  const pkg = res.pkg!;
  const repo = {
    listInstalledExtensions: async () => [{
      tenantId: 'a', extensionId: pkg.manifest.id, version: pkg.manifest.version, consentedPermissions: consentSnapshot(pkg),
      installedBy: 'u', installedAt: '', enabled: true,
    }],
    listDisabledConnectorTools: async () => [],
    getTenantSettings: async () => DEFAULT_TENANT_SETTINGS,
    listPrivateExtensions: async () => [{
      tenantId: 'a', extensionId: pkg.manifest.id, version: pkg.manifest.version, files: encodeFiles(files), sizeBytes: 1, importedBy: 'u', importedAt: '',
    }],
    listConnections: async () => [conn],
    saveConnection: async () => undefined,
  } as unknown as Repository;
  const hub = new ExtensionHub({ repo, registry, official: OFFICIAL_AGENTS, packages: [] });
  assert.equal((await hub.forTenant('a')).isAvailable(agent.id), true);
  conn = acct('external-send');
  const view = await hub.forTenant('a');
  assert.equal(view.isAvailable(agent.id), false, '承認の段が無いので、読むだけでなくなったら使わない');
  assert.deepEqual(view.missingToolsOf(view.allAgents.find((a) => a.id === agent.id)!), ['acct.list_invoices']);
});

test('試しの段階の拡張機能は、運営が決めた会社の一覧にだけ出る。入れている会社には出し続ける', async () => {
  assert.equal(trialExtensionOpen(undefined, true, 'acme'), false, '本番では、決めていなければ出さない');
  assert.equal(trialExtensionOpen('', false, 'acme'), true, '開発では出す');
  assert.equal(trialExtensionOpen(' Acme, other ', true, 'acme'), true);
  assert.equal(trialExtensionOpen('other', true, 'acme'), false);
  assert.equal(trialExtensionOpen('*', true, 'acme'), true);

  const trial = BUILTIN_EXTENSIONS.filter((b) => b.trial);
  assert.ok(trial.length > 0);
  let enabled = false;
  const repo = {
    listInstalledExtensions: async () => [], listDisabledConnectorTools: async () => [], listPrivateExtensions: async () => [],
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, bookkeeping: { ...DEFAULT_TENANT_SETTINGS.bookkeeping, enabled } }),
    listConnections: async () => [], saveConnection: async () => undefined,
  } as unknown as Repository;
  const shown = async (open?: (t: string) => Promise<boolean>) => {
    const hub = new ExtensionHub({ repo, registry, official: OFFICIAL_AGENTS, packages: [], ...(open ? { trialOpen: open } : {}) });
    return (await hub.forTenant('a')).entries.some((e) => e.pkg.manifest.id === 'bookkeeping');
  };
  assert.equal(await shown(), false, '判定が無ければ出さない');
  assert.equal(await shown(async (t) => t === 'b'), false);
  assert.equal(await shown(async (t) => t === 'a'), true);
  enabled = true;
  assert.equal(await shown(async () => false), true, '入れている会社には出し続ける');
});
