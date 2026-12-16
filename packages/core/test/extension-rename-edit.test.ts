/**
 * @file 入れたクルーの名前を会社の呼び名に変える処理と、自社のクルーを画面で直す処理の単体テスト。
 *
 * 呼び名はクルーのファイルの外に持ち、版を上げず、ほかのクルーと同じ名前は断り、書き出すファイルには元の名前を使うこと。
 * 画面で直すときは、開いたときの版と違えば断り、取り込みと同じ確かめを通し、消える項目と記録の件数を確かめで示し、
 * 新しい版として入れ、ID は変えさせないことを確かめる。
 *
 * @see 仕様書 第54.8.2節、Q-495、ADR-0166
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, crewFileKind, crewFileStarter, type InstalledExtension } from '@m2office/shared';
import {
  ExtensionHub, OFFICIAL_AGENTS, consentSnapshot, crewLabel, decodeFiles, draftToFiles, loadExtensionFiles, withOriginalName, type ExtensionDraft, type Repository,
} from '../src/index.js';

import { DRAFT, fakeLlm, registry, setup } from './builder-fixtures.js';

const admin = { userId: 'u-admin', admin: true };
const member = { userId: 'u-sato', admin: false };
const dec = (b: Uint8Array | undefined) => new TextDecoder().decode(b);

/** 機材の貸し出しを管理者が作り、会社の全員に出した状態。 */
async function made() {
  const s = setup();
  const r = await s.builder.build('t1', admin, '機材の貸し出しを管理したい', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(r.ok, JSON.stringify(r));
  return { s, id: r.extensionId };
}

test('名前を変える: 呼び名はファイルの外に持ち、版を上げず、書き出すファイルには元の名前を使う', async () => {
  const { s, id } = await made();
  const before = s.privates[0]!.files;
  const r = await s.builder.rename('t1', admin, '機材の貸し出し', '備品の貸出台帳');
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.name, '備品の貸出台帳');
  assert.equal(r.originalName, '機材の貸し出し');
  assert.equal(s.installedRecords[0]!.displayName, '備品の貸出台帳');
  assert.equal(s.privates[0]!.files, before, 'クルーのファイルには触らない');
  assert.equal(s.installedRecords[0]!.version, '1.0.0', '版を上げない');
  assert.ok(s.audits.includes('extension.rename'));

  // 一覧は呼び名で出し、呼び名でも元の名前でも引ける
  const own = await s.builder.listOwn('t1', admin);
  assert.equal(own[0]!.name, '備品の貸出台帳');
  const again = await s.builder.rename('t1', admin, '機材の貸し出し', '備品台帳');
  assert.ok(again.ok, '元の名前でも引ける');

  // 書き出すファイルの名前は元の名前（呼び名はファイルに入れない）
  const out = await s.builder.exportFiles('t1', admin, id);
  assert.ok(out.ok);
  assert.equal(out.name, '機材の貸し出し');

  // 空にすると元の名前に戻る
  const back = await s.builder.rename('t1', admin, '備品台帳', '');
  assert.ok(back.ok);
  assert.equal(back.name, '機材の貸し出し');
  assert.equal(s.installedRecords[0]!.displayName, null);
});

test('名前を変える: 管理者だけ。ほかのクルーと同じ名前と、使えない文字は断る', async () => {
  const { s } = await made();
  const other = { ...DRAFT, name: 'visitor-log', title: '来客の受付簿', tables: [{ key: 'visits', name: '来客', scope: 'shared', fields: [{ key: 'who', name: '名前', type: 'text', required: true }] }] };
  const r2 = await s.builder.build('t1', admin, '来客の受付簿を作って。新しく作って', fakeLlm([JSON.stringify(other)]), { fresh: true } as never);
  assert.ok(r2.ok, JSON.stringify(r2));

  const byMember = await s.builder.rename('t1', member, '機材の貸し出し', '備品台帳');
  assert.equal(byMember.ok, false);
  const clash = await s.builder.rename('t1', admin, '機材の貸し出し', '来客の受付簿');
  assert.ok(!clash.ok && /ほかのクルー/.test(clash.reason), JSON.stringify(clash));
  const bad = await s.builder.rename('t1', admin, '機材の貸し出し', '[備品]');
  assert.ok(!bad.ok && /使えない文字/.test(bad.reason));
  const none = await s.builder.rename('t1', admin, '経費の精算', '経費');
  assert.ok(!none.ok && none.choices?.includes('機材の貸し出し'), '見つからなければ入れたクルーを並べる');
});

test('画面で直す: ファイルを読み、確かめで消える項目と記録の件数を示し、新しい版として入れる', async () => {
  const { s, id } = await made();
  const read = await s.builder.editableFiles('t1', admin, id);
  assert.ok(read.ok, JSON.stringify(read));
  assert.equal(read.files[0]!.path, 'ROLE.md', 'ロールを先に並べる');
  const loans = read.files.find((f) => f.path === 'tables/loans.json')!;
  assert.ok(loans.text?.includes('返す予定日'));

  // 返す予定日を消す（値のある記録を 1 件置いておく）
  const v1 = loadExtensionFiles(decodeFiles(s.privates[0]!.files), registry, {}).pkg!.tables!;
  const ref = (key: string) => ({ extensionId: id, extensionName: '機材の貸し出し', table: v1.find((t) => t.key === key)!, tables: v1 });
  await s.tables.create('t1', admin, ref('equipment'), { 機材の名前: 'プロジェクター' });
  await s.tables.create('t1', admin, ref('loans'), { 機材: 'プロジェクター', 借りた人: '田中', 返す予定日: '2026-12-20' });
  const json = JSON.parse(loans.text!) as { fields: { key: string }[] };
  json.fields = json.fields.filter((f) => f.key !== 'due');
  const changed = { 'tables/loans.json': JSON.stringify(json, null, 2) };

  const check = await s.builder.edit('t1', admin, id, read.version, changed, { check: true });
  assert.ok(check.ok && 'check' in check, JSON.stringify(check));
  assert.equal(check.version, '1.1.0');
  assert.deepEqual(check.removed, ['「貸し出し」の項目「返す予定日」（値のある記録 1 件）']);
  assert.equal(s.installedRecords[0]!.version, '1.0.0', '確かめだけでは入れない');

  const saved = await s.builder.edit('t1', admin, id, read.version, changed);
  assert.ok(saved.ok && !('check' in saved), JSON.stringify(saved));
  assert.equal(saved.version, '1.1.0');
  assert.equal(s.installedRecords[0]!.version, '1.1.0');
  assert.ok(!dec(decodeFiles(s.privates[0]!.files).get('tables/loans.json')).includes('返す予定日'));
  assert.ok(saved.changes.some((c) => /「返す予定日」を外しました/.test(c)), JSON.stringify(saved.changes));
  assert.ok(s.audits.includes('extension.edit'));
  assert.equal((await s.versions.list('t1', id)).length, 2, '版の記録が残る（前の版に戻せる）');
});

test('画面で直す: 開いたあとに直されていたら断り、確かめを通らないもの・ID の変更・ほかのファイルは入れない', async () => {
  const { s, id } = await made();
  const read = await s.builder.editableFiles('t1', admin, id);
  assert.ok(read.ok);
  const role = read.files.find((f) => f.path === 'ROLE.md')!.text!;

  const nothing = await s.builder.edit('t1', admin, id, read.version, { 'ROLE.md': role });
  assert.ok(!nothing.ok && /直したところがありません/.test(nothing.reason));

  const broken = await s.builder.edit('t1', admin, id, read.version, { 'tables/loans.json': '{ "name": ' });
  assert.ok(!broken.ok && (broken.problems?.length ?? 0) > 0, JSON.stringify(broken));

  const renamedId = await s.builder.edit('t1', admin, id, read.version, { 'ROLE.md': role.replace('m2office-id: skill.equipment-lending', 'm2office-id: skill.other') });
  assert.equal(renamedId.ok, false, JSON.stringify(renamedId));

  const program = await s.builder.edit('t1', admin, id, read.version, { 'scripts/run.py': 'print(1)' });
  assert.ok(!program.ok && /scripts\/ の下には置けません/.test(program.reason), JSON.stringify(program));
  const unsafe = await s.builder.edit('t1', admin, id, read.version, { '../x.md': 'x' });
  assert.ok(!unsafe.ok && /区切りが正しくありません/.test(unsafe.reason), JSON.stringify(unsafe));
  const noRole = await s.builder.edit('t1', admin, id, read.version, {}, { remove: ['ROLE.md'] });
  assert.ok(!noRole.ok && /ロール（ROLE.md）は消せません/.test(noRole.reason));
  const compiled = await s.builder.edit('t1', admin, id, read.version, { 'manifest.json': '{}' });
  assert.ok(!compiled.ok && /組み立てる/.test(compiled.reason));

  // 先にほかで直された（版が上がった）なら、古い版から開いた画面の保存は断る
  const first = await s.builder.edit('t1', admin, id, read.version, { 'HELP.md': '機材の台帳です。' });
  assert.ok(first.ok, JSON.stringify(first));
  const stale = await s.builder.edit('t1', admin, id, read.version, { 'HELP.md': '別の説明です。' });
  assert.ok(!stale.ok && stale.reason.startsWith('開いたあとに'), JSON.stringify(stale));

  // 直せるのは管理者（会社の全員に出したもの）
  const byMember = await s.builder.editableFiles('t1', member, id);
  assert.equal(byMember.ok, false);
});

test('置き場の組み立て: 呼び名を名前にし、元の名前を残し、表の道具の説明には両方を並べる', async () => {
  const { pkg } = loadExtensionFiles(draftToFiles(DRAFT as ExtensionDraft, 'skill.equipment-lending', '1.0.0'), registry);
  assert.ok(pkg);
  const rec: InstalledExtension = {
    tenantId: 'a', extensionId: pkg.manifest.id, version: '1.0.0', consentedPermissions: consentSnapshot(pkg),
    installedBy: 'u-admin', installedAt: '2026-12-16T00:00:00Z', enabled: true, displayName: '備品の貸出台帳',
  };
  const repo = {
    listInstalledExtensions: async () => [rec], listDisabledConnectorTools: async () => [], getTenantSettings: async () => DEFAULT_TENANT_SETTINGS,
    listPrivateExtensions: async () => [], listConnections: async () => [],
  } as unknown as Repository;
  const hub = new ExtensionHub({ repo, registry, official: OFFICIAL_AGENTS, packages: [pkg] });
  const view = await hub.forTenant('a');
  const e = view.entries.find((x) => x.pkg.manifest.id === pkg.manifest.id)!;
  assert.equal(e.pkg.manifest.name, '備品の貸出台帳');
  assert.equal(e.originalName, '機材の貸し出し');
  assert.equal(e.active, true, '呼び名を付けても同意のやり直しは要らない');
  assert.equal(crewLabel(e), '備品の貸出台帳（元の名前「機材の貸し出し」）');
  assert.equal(withOriginalName(e).pkg.manifest.name, '機材の貸し出し');
  assert.equal(withOriginalName(e).originalName, undefined);
  const tool = view.registry.get('x.skill.equipment-lending.loans.search');
  assert.ok(tool?.description.includes('備品の貸出台帳（元の名前「機材の貸し出し」）'), tool?.description);

  // 元の名前と同じ呼び名は、呼び名が無いのと同じに扱う
  rec.displayName = '機材の貸し出し';
  const plain = (await hub.forTenant('a')).entries.find((x) => x.pkg.manifest.id === pkg.manifest.id)!;
  assert.equal(plain.originalName, undefined);
});

test('画面で直す: ファイルを足す・消す。宣言の場所なら宣言、ほかは AI が参照する資料になる（Q-496）', async () => {
  const { s, id } = await made();
  const read = await s.builder.editableFiles('t1', admin, id);
  assert.ok(read.ok);
  assert.ok(!read.files.some((f) => f.path.startsWith('.')), '隠しファイルは出さない');
  const ctx = { tables: [{ key: 'loans', fields: ['item', 'borrower', 'due', 'status'] }], agent: 'equipment-lending' };
  const added = {
    'assets/見積のひな形.md': '# 見積のひな形\n',
    'references/rates.json': '{"東京": 1200}',
    'rules/new_loan.json': crewFileStarter('rules/new_loan.json', ctx),
    'triggers/morning.json': crewFileStarter('triggers/morning.json', ctx),
  };
  const check = await s.builder.edit('t1', admin, id, read.version, added, { check: true, remove: ['HELP.md'] });
  assert.ok(check.ok && 'check' in check, JSON.stringify(check));
  assert.deepEqual(check.addedFiles.sort(), Object.keys(added).sort());
  assert.deepEqual(check.removedFiles, ['HELP.md']);

  const saved = await s.builder.edit('t1', admin, id, read.version, added, { remove: ['HELP.md'] });
  assert.ok(saved.ok && !('check' in saved), JSON.stringify(saved));
  const files = decodeFiles(s.privates[0]!.files);
  assert.ok(files.has('assets/見積のひな形.md') && files.has('references/rates.json') && files.has('rules/new_loan.json'));
  assert.ok(!files.has('HELP.md'));
  const pkg = loadExtensionFiles(files, registry, {}).pkg!;
  assert.ok(pkg.rules?.some((r) => r.key === 'new_loan'), '足した決まりが働く');
  assert.deepEqual(pkg.agents[0]!.skill?.files.map((f) => f.path).sort(), ['assets/見積のひな形.md', 'references/rates.json'], '資料は AI に渡す');
});

test('パスの見分け: 宣言・ロール・資料・持てないもの', () => {
  assert.equal(crewFileKind('ROLE.md').kind, 'role');
  assert.deepEqual(crewFileKind('tables/items.json'), { kind: 'declaration', label: '表' });
  assert.deepEqual(crewFileKind('evals/cases.json'), { kind: 'declaration', label: '評価のケース' });
  assert.deepEqual(crewFileKind('assets/見積.md'), { kind: 'supporting', label: 'AI が参照する資料' });
  assert.equal(crewFileKind('tables/items.yaml').kind, 'supporting', '宣言の形でなければ資料');
  assert.equal(crewFileKind('scripts/a.py').kind, 'blocked');
  assert.equal(crewFileKind('a/../b.md').kind, 'blocked');
  assert.equal(crewFileKind('/abs.md').kind, 'blocked');
  assert.equal(crewFileKind('assets/.env').kind, 'blocked');
  assert.equal(crewFileStarter('assets/x.md', { tables: [], agent: 'a' }), '');
  assert.deepEqual(JSON.parse(crewFileStarter('tables/items.json', { tables: [], agent: 'a' })).fields[0].key, 'name');
});
