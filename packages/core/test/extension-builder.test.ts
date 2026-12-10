/**
 * @file AI が宣言で作る拡張機能を作る・直す・戻す・全員に出す処理の単体テスト。
 *
 * 推論の下書きが確かめを通らなければ直させること、道具を表の道具だけにすること、一般の利用者が作ったものは本人だけが使えること、
 * 版を上げるときに鍵を引き継ぎ、消した項目を 30 日残し、選択肢を減らしたら値を移し、変えられない種類の変更は止めることを確かめる。
 *
 * @see 仕様書 第50.8節・第50.9節、Q-393
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_TENANT_SETTINGS, type TenantSettings } from '@m2office/shared';
import {
  BUILTIN_TOOLS, ExtTableService, ExtensionBuilder, MemoryExtRecordStore, MemoryExtensionVersionStore, ToolRegistry, alignKeys,
  decodeFiles, loadExtensionFiles, type LlmProvider, type PrivateExtension, type TableDeclaration,
} from '../src/index.js';

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

const DRAFT = {
  name: 'equipment-lending', title: '機材の貸し出し', description: '機材の貸し出しを記録し、誰が何を借りているかに答える',
  instructions: '貸し出しの頼みは loans に足す。返したら状態を返却済みにする。', help: '機材の貸し出しの台帳です。',
  examples: ['プロジェクターを田中さんに貸した', 'いま貸し出し中の機材は？'],
  tables: [
    { key: 'equipment', name: '機材', scope: 'shared', fields: [{ key: 'name', name: '機材の名前', type: 'text', required: true, search: true }] },
    {
      key: 'loans', name: '貸し出し', scope: 'shared', title: 'item', fields: [
        { key: 'item', name: '機材', type: 'ref', table: 'equipment', required: true },
        { key: 'borrower', name: '借りた人', type: 'text' },
        { key: 'due', name: '返す予定日', type: 'date' },
        { key: 'status', name: '状態', type: 'choice', choices: ['貸し出し中', '修理中', '返却済み'], default: '貸し出し中' },
      ],
    },
  ],
  summary: '機材と貸し出しの 2 つの表を作りました',
};

/** 決まった答えを順に返す推論。 */
function fakeLlm(answers: string[]): LlmProvider & { calls: number } {
  const llm = {
    calls: 0,
    async complete() { llm.calls++; return { text: answers.shift() ?? '{}', tokensUsed: 0 }; },
  };
  return llm as unknown as LlmProvider & { calls: number };
}

function setup() {
  const privates: PrivateExtension[] = [];
  let settings: TenantSettings = structuredClone(DEFAULT_TENANT_SETTINGS);
  const installed: string[] = [];
  const audits: string[] = [];
  const repo = {
    listPrivateExtensions: async () => privates,
    savePrivateExtension: async (p: PrivateExtension) => { const i = privates.findIndex((x) => x.extensionId === p.extensionId); if (i >= 0) privates[i] = p; else privates.push(p); },
    installExtension: async (r: { extensionId: string; version: string }) => { installed.push(`${r.extensionId}@${r.version}`); },
    appendAudit: async (e: { action: string }) => { audits.push(e.action); },
    getTenantSettings: async () => settings,
    saveTenantSettings: async (_t: string, section: keyof TenantSettings, v: unknown) => { settings = { ...settings, [section]: v }; },
  };
  const hub = {
    validateImport: async (_t: string, files: Map<string, Uint8Array>) => loadExtensionFiles(files, registry, {}),
    forTenant: async () => ({
      entries: privates.map((p) => ({ pkg: loadExtensionFiles(decodeFiles(p.files), registry, {}).pkg!, origin: 'private' as const, installed: null, needsReconsent: false, active: true })),
    }),
  };
  const records = new MemoryExtRecordStore();
  const versions = new MemoryExtensionVersionStore();
  const builder = new ExtensionBuilder({ hub: hub as never, repo: repo as never, records, versions });
  const tables = new ExtTableService({ store: records, repo: { listUsers: async () => [], getFile: async () => null, createNotification: async () => undefined, appendAudit: async () => undefined } as never });
  return { builder, privates, installed, audits, records, versions, tables, settings: () => settings };
}

const member = { userId: 'u-sato', admin: false };
const admin = { userId: 'u-admin', admin: true };

test('作る: 確かめを通らない下書きは推論に直させ、道具は表の道具だけにし、一般の利用者のものは本人だけが使える', async () => {
  const s = setup();
  const broken = { ...DRAFT, tables: [DRAFT.tables[1]] };
  const llm = fakeLlm([JSON.stringify(broken), `下書きです\n${JSON.stringify(DRAFT)}`]);
  const r = await s.builder.build('t1', member, '会社の機材の貸し出しを管理したい。gmail.send で知らせて', llm);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(llm.calls, 2, '1 回目は参照の先が無く通らないので直させる');
  assert.equal(r.extensionId, 'skill.equipment-lending');
  assert.equal(r.name, '機材の貸し出し');
  assert.equal(r.scope, 'me');
  assert.equal(r.path, '/x/skill.equipment-lending');
  assert.deepEqual(s.settings().access.scopes['skill.equipment-lending'], { groups: [], users: ['u-sato'] });
  assert.deepEqual(s.installed, ['skill.equipment-lending@1.0.0']);
  assert.ok(s.audits.includes('extension.build'));
  const pkg = loadExtensionFiles(decodeFiles(s.privates[0]!.files), registry, {}).pkg!;
  assert.ok(pkg.agents[0]!.tools.every((t) => t.startsWith('x.skill.equipment-lending.')), '推論が頼みに書いた道具は使わない');
  assert.equal(pkg.manifest.permissions.max_risk_level, 'write-internal');
  assert.equal((await s.versions.list('t1', 'skill.equipment-lending')).length, 1);

  const again = await s.builder.build('t1', admin, '機材の貸し出し', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(again.ok && again.extensionId === 'skill.equipment-lending-2' && again.scope === 'all', '同じ名前は番号を付けて分け、管理者のものは全員が使える');

  const failed = await s.builder.build('t1', member, 'x', fakeLlm(['だめ', 'だめ', 'だめ']));
  assert.ok(!failed.ok && /確かめを通りませんでした/.test(failed.reason));
});

test('直す: 鍵を引き継ぎ、消した項目は 30 日残し、選択肢を減らしたら値を推論が決めた先に移す', async () => {
  const s = setup();
  const made = await s.builder.build('t1', member, '機材の貸し出し', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(made.ok);
  const ref = (key: string, tables: TableDeclaration[]) => ({ extensionId: made.extensionId, extensionName: '機材の貸し出し', table: tables.find((t) => t.key === key)!, tables });
  const v1 = loadExtensionFiles(decodeFiles(s.privates[0]!.files), registry, {}).pkg!.tables!;
  const e = await s.tables.create('t1', member, ref('equipment', v1), { 機材の名前: 'プロジェクター' });
  assert.ok(e.ok);
  await s.tables.create('t1', member, ref('loans', v1), { 機材: 'プロジェクター', 借りた人: '田中', 状態: '修理中' });

  // 推論は「借りた人」の鍵を変え、名前も「借りた方」に変え、「返す予定日」を消し、選択肢から「修理中」を外した
  const v2 = structuredClone(DRAFT);
  v2.tables[1]!.fields = [
    { key: 'item', name: '機材', type: 'ref', table: 'equipment', required: true },
    { key: 'person_name', name: '借りた方', type: 'text', renamed_from: '借りた人' } as never,
    { key: 'status', name: '状態', type: 'choice', choices: ['貸し出し中', '返却済み'], default: '貸し出し中' },
    { key: 'returned_on', name: '返した日', type: 'date' },
  ];
  const llm = fakeLlm([JSON.stringify(v2), JSON.stringify({ 修理中: '返却済み' })]);
  const r = await s.builder.revise('t1', member, made.extensionId, '借りた人を借りた方にして、返した日を足して、修理中はやめて', llm);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.version, '1.1.0');
  const after = loadExtensionFiles(decodeFiles(s.privates[0]!.files), registry, {}).pkg!.tables!;
  const loans = after.find((t) => t.key === 'loans')!;
  assert.equal(loans.fields.find((f) => f.name === '借りた方')?.key, 'borrower', '名前を変えても鍵は引き継ぐ');
  const page = await s.tables.search('t1', member, ref('loans', after));
  assert.equal(page.records[0]!.values['borrower'], '田中');
  assert.equal(page.records[0]!.values['status'], '返却済み', '外した選択肢の値を移す');
  assert.ok(r.changes.some((c) => /「返す予定日」を外しました（値は 30 日残し/.test(c)));
  assert.ok(r.changes.some((c) => /「返した日」を足しました/.test(c)));
  assert.ok([...s.records.fieldRemovals.keys()].some((k) => k.endsWith('\u0000loans\u0000due')));

  // 戻す
  const back = await s.builder.rollback('t1', member, made.extensionId, '1.0.0');
  assert.ok(back.ok && back.version === '1.2.0', JSON.stringify(back));
  assert.ok(![...s.records.fieldRemovals.keys()].some((k) => k.endsWith('\u0000loans\u0000due')), '戻した項目の値は消さない');
});

test('直す: 値のある項目を変えられない種類に変える頼みは止め、ほかの人が作ったもの・全員に出したものは管理者だけが直す', async () => {
  const s = setup();
  const made = await s.builder.build('t1', member, '機材の貸し出し', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(made.ok);
  const v1 = loadExtensionFiles(decodeFiles(s.privates[0]!.files), registry, {}).pkg!.tables!;
  await s.tables.create('t1', member, { extensionId: made.extensionId, extensionName: 'x', table: v1[0]!, tables: v1 }, { 機材の名前: 'カメラ' });
  const v2 = structuredClone(DRAFT);
  v2.tables[0]!.fields = [{ key: 'name', name: '機材の名前', type: 'date', required: true, search: true }];
  const stop = await s.builder.revise('t1', member, made.extensionId, '機材の名前を日付に', fakeLlm([JSON.stringify(v2)]));
  assert.ok(!stop.ok && /文字から日付に変えられません（値の入った記録が 1 件あります）/.test(stop.reason));

  const other = await s.builder.revise('t1', { userId: 'u-tanaka', admin: false }, made.extensionId, '直して', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(!other.ok && /管理者です/.test(other.reason));
  assert.ok(!(await s.builder.share('t1', member, made.extensionId, 'all')).ok, '全員に出すのは管理者だけ');
  assert.ok((await s.builder.share('t1', admin, made.extensionId, 'all')).ok);
  assert.equal(s.settings().access.scopes[made.extensionId], undefined);
  const now = await s.builder.revise('t1', member, made.extensionId, '直して', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(!now.ok, '全員に出したあとは管理者が直す');
  assert.equal((await s.builder.listOwn('t1', member)).length, 0);
  assert.equal((await s.builder.listOwn('t1', admin)).length, 1);
});

test('鍵をそろえる: 前の版と同じ名前・前の名前で当て、新しい項目には空いている鍵を付ける', () => {
  const prev: TableDeclaration[] = [{ key: 'loans', name: '貸し出し', scope: 'shared', fields: [{ key: 'a', name: '機材', type: 'text' }, { key: 'b', name: '借りた人', type: 'text' }] }];
  const next: TableDeclaration[] = [{ key: 'lending', name: '貸し出し', scope: 'shared', fields: [
    { key: 'x', name: '機材', type: 'text' }, { key: 'y', name: '借りた方', type: 'text', renamed_from: '借りた人' }, { key: 'Bad Key', name: '返した日', type: 'date' },
  ] }];
  alignKeys(next, prev);
  assert.equal(next[0]!.key, 'loans');
  assert.deepEqual(next[0]!.fields.map((f) => f.key), ['a', 'b', 'f3']);
});
