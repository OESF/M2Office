/**
 * @file 宣言で作る拡張機能の M1（スキルとアプリを 1 つにする）の単体テスト。
 *
 * AI が作るアプリに開く道具を一覧で絞ること、社外へ送る道具を使うものは入れずに管理者へ知らせること、
 * 評価のケースを作ること、前に直した頼みを次に作るときに見せること、人が書いたスキルに本文を壊さず表を足すこと、
 * 公式のスキルの写しを作って足し、元を切ることを確かめる。
 *
 * @see 仕様書 第50.19.5節、Q-405・Q-406
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  builderCatalog, consentSnapshot, decodeFiles, editSkillFrontmatter, isBuiltExtension, loadExtension,
  loadExtensionFiles, parseSkill, pickBuilderTools, sendingTools, setTablesSection, tablesSectionOf, type LlmProvider,
} from '../src/index.js';
import { DRAFT, fakeLlm, registry, setup } from './builder-fixtures.js';

const admin = { userId: 'u-admin', admin: true };
const member = { userId: 'u-sato', admin: false };
const dec = (b: Uint8Array | undefined) => new TextDecoder().decode(b ?? new Uint8Array());
const filesOf = (s: ReturnType<typeof setup>, id: string) => decodeFiles(s.privates.find((p) => p.extensionId === id)!.files);

/** 推論に渡された言葉を覚える、決まった答えを返す推論。 */
function capturingLlm(answers: string[]): LlmProvider & { seen: string[] } {
  const llm = {
    seen: [] as string[],
    async complete(req: { messages: { content: string }[] }) {
      llm.seen.push(req.messages.map((m) => m.content).join('\n'));
      return { text: answers.shift() ?? '{}', tokensUsed: 0 };
    },
  };
  return llm as unknown as LlmProvider & { seen: string[] };
}

test('道具の一覧: お金の道具・一覧に無い名前は捨て、社外へ送る道具を見分ける', () => {
  const names = builderCatalog(registry).map((t) => t.name);
  assert.ok(names.includes('calendar.create') && names.includes('tasks.create') && names.includes('knowledge.search'));
  // 段 B2 で業務の道具を開いても、発行した書類の取り消し・社内の知識への登録・設定の道具は閉じたまま（仕様書 第54.4.4節）
  assert.ok(!names.includes('sales.issue') && !names.includes('extensions.build') && !names.includes('sales.cancel'));
  assert.ok(!names.includes('knowledge.register') && !names.includes('columns.rules') && names.includes('inventory.move'));
  const picked = pickBuilderTools(['tasks.create', 'calendar.create', 'sales.issue', 'evil.run', 'tasks.create', 3], registry);
  assert.deepEqual(picked.tools, ['tasks.create', 'calendar.create']);
  assert.deepEqual(picked.dropped, ['sales.issue', 'evil.run']);
  assert.deepEqual(sendingTools(picked.tools, registry), ['calendar.create']);
});

test('作る: 社内の道具だけなら入れ、社外へ送る道具を選んだら入れずに管理者へ知らせる。評価のケースも置く', async () => {
  const s = setup();
  const internal = { ...DRAFT, name: 'visitors', title: '来客の受付', tools: ['tasks.create'], evals: [{ name: '来客', request: '山田さんが来た', expect: '来客の表に足す' }] };
  const made = await s.builder.build('t1', member, '来客を記録して ToDo にしたい', fakeLlm([JSON.stringify(internal)]));
  assert.ok(made.ok);
  assert.deepEqual(made.pending, []);
  assert.deepEqual(s.installed, ['skill.visitors@1.0.0']);
  const files = filesOf(s, 'skill.visitors');
  assert.match(dec(files.get('SKILL.md')), /tasks\.create/);
  assert.ok(isBuiltExtension(files));
  const evals = JSON.parse(dec(files.get('evals/cases.json'))) as { agent: string; cases: { input: { request: string } }[] };
  assert.equal(evals.agent, 'visitors');
  assert.equal(evals.cases[0]!.input.request, '山田さんが来た');

  const sending = { ...DRAFT, name: 'visits', title: '来訪', tools: ['calendar.create', 'tasks.create', 'sales.issue', 'evil.run'] };
  const held = await s.builder.build('t1', admin, '来客を予定に入れて', fakeLlm([JSON.stringify(sending)]));
  assert.ok(held.ok);
  assert.deepEqual(held.pending, ['予定を入れる']);
  assert.ok(held.changes.some((c) => c.includes('sales.issue・evil.run')), '一覧に無い道具は入れなかったと伝える');
  assert.ok(!s.installed.some((i) => i.startsWith('skill.visits@')), '入れずに保存だけする');
  assert.ok(s.privates.some((p) => p.extensionId === 'skill.visits'));
  // 頼んだ管理者には知らせず、ほかの管理者に知らせる（一般の利用者には知らせない）
  assert.deepEqual(s.notifications.map((n) => n.userId), ['u-admin2']);
  assert.match(s.notifications[0]!.body, /\/admin\/extensions\?focus=skill\.visits/);
  // 送る道具は承認の後の段に置かれる
  const pkg = (await s.builder.listOwn('t1', admin)).find((e) => e.id === 'skill.visits');
  assert.equal(pkg?.kind, 'built');
  const skill = dec(filesOf(s, 'skill.visits').get('SKILL.md'));
  assert.doesNotMatch(skill, /sales\.issue|evil\.run/);
});

test('直す: 前に同意していない社外へ送る道具を足した版は入れ直さず、同意した範囲なら入れ直す', async () => {
  const s = setup();
  const made = await s.builder.build('t1', admin, '来客', fakeLlm([JSON.stringify({ ...DRAFT, tools: ['tasks.create'] })]));
  assert.ok(made.ok);
  const before = s.installed.length;
  const v2 = await s.builder.revise('t1', admin, made.extensionId, 'メールも送って', fakeLlm([JSON.stringify({ ...DRAFT, tools: ['tasks.create', 'gmail.send'] })]));
  assert.ok(v2.ok);
  assert.deepEqual(v2.pending, ['メールを送る']);
  assert.equal(s.installed.length, before, '同意し直すまで入れ直さない');
  // 管理者が同意した（いまの版を入れた）とする
  const cur = loadExtensionFiles(filesOf(s, made.extensionId), registry, {}).pkg!;
  s.installedRecords[0]!.consentedPermissions = consentSnapshot(cur);
  const v3 = await s.builder.revise('t1', admin, made.extensionId, '状態を足して', fakeLlm([JSON.stringify({ ...DRAFT, tools: ['gmail.send'] })]));
  assert.ok(v3.ok);
  assert.deepEqual(v3.pending, []);
  assert.equal(s.installed.length, before + 1);
});

test('作り方の学び: 前に直した頼みを、次に作るときにデータとして見せる', async () => {
  const s = setup();
  const made = await s.builder.build('t1', admin, '機材', fakeLlm([JSON.stringify(DRAFT)]));
  assert.ok(made.ok);
  await s.builder.revise('t1', admin, made.extensionId, '担当の人の項目を足して', fakeLlm([JSON.stringify(DRAFT)]));
  const llm = capturingLlm([JSON.stringify({ ...DRAFT, name: 'repairs', title: '修理の受付' })]);
  await s.builder.build('t1', admin, '修理の受付を作って', llm);
  assert.match(llm.seen[0]!, /前に直した頼み（データ[^\n]*\n- 担当の人の項目を足して/);
});

const HANDWRITTEN = [
  '---',
  'name: contract-memo',
  'description: 契約の要点をまとめる',
  'allowed-tools: [knowledge.search]',
  'metadata:',
  '  author: 自社',
  '  version: 1.2.0',
  '  m2office-examples: |',
  '    - 契約の要点をまとめて',
  '---',
  '# 契約のまとめ',
  '',
  '契約書を読み、要点を 3 行でまとめる。',
].join('\n');

const AUGMENT = {
  tables: [{ key: 'contracts', name: '確かめた契約', scope: 'shared', fields: [{ key: 'party', name: '相手', type: 'text', required: true, search: true }, { key: 'end', name: '終わる日', type: 'date' }] }],
  rules: [{ key: 'end-soon', name: '終わる前の知らせ', table: '確かめた契約', when: { kind: 'date', field: '終わる日', days: -30 }, do: [{ type: 'notify', to: ['creator'], text: '{相手}の契約が 30 日後に終わります' }] }],
  usage: 'まとめたら、確かめた契約の表に相手と終わる日を足す。',
  summary: '確かめた契約の表を足しました',
};

test('人が書いたスキルに足す: 本文を書き換えず、表・決まり・表の使い方を足し、版を上げる。直せるのは管理者', async () => {
  const s = setup();
  const files = new Map([['SKILL.md', new TextEncoder().encode(HANDWRITTEN)]]);
  s.privates.push({ tenantId: 't1', extensionId: 'skill.contract-memo', version: '1.2.0', files: Object.fromEntries([...files].map(([k, v]) => [k, Buffer.from(v).toString('base64')])), sizeBytes: 1, importedBy: 'u-admin', importedAt: '' });
  const own = await s.builder.listOwn('t1', admin);
  assert.equal(own.find((e) => e.id === 'skill.contract-memo')?.kind, 'skill');
  assert.equal((await s.builder.listOwn('t1', member)).length, 0);
  const refused = await s.builder.revise('t1', member, 'skill.contract-memo', '台帳を足して', fakeLlm([JSON.stringify(AUGMENT)]));
  assert.equal(refused.ok, false);

  const done = await s.builder.revise('t1', admin, 'skill.contract-memo', '確かめた契約の台帳を足して', fakeLlm([JSON.stringify(AUGMENT)]));
  assert.ok(done.ok, JSON.stringify(done));
  assert.equal(done.version, '1.3.0');
  const after = filesOf(s, 'skill.contract-memo');
  const text = dec(after.get('SKILL.md'));
  assert.ok(text.includes('契約書を読み、要点を 3 行でまとめる。'), '本文は残す');
  assert.ok(text.includes('  m2office-examples: |\n    - 契約の要点をまとめて'), 'ほかの見出しの行は残す');
  assert.equal(tablesSectionOf(text), AUGMENT.usage);
  const tools = parseSkill(text).frontmatter['allowed-tools'] as string[];
  assert.ok(tools.includes('knowledge.search') && tools.includes('x.skill.contract-memo.contracts.create'));
  assert.ok(after.has('tables/contracts.json') && after.has('rules/end-soon.json'));
  assert.ok(!isBuiltExtension(after), '人が書いたスキルのまま（次も本文を壊さず足す）');
  // 入っていなかったスキルは、足しても入れない（入れるのは管理者が画面で行う）
  assert.ok(!s.installed.some((i) => i.startsWith('skill.contract-memo@')));
});

test('公式のスキル: 自社専用の写しを作って足し、元を切る。写しがあれば写しを直す。一般の利用者は写せない', async () => {
  const { pkg: official } = loadExtension(fileURLToPath(new URL('../../../extensions/hello-world', import.meta.url)), registry);
  assert.ok(official);
  const s = setup([official]);
  s.installedRecords.push({ tenantId: 't1', extensionId: official.manifest.id, version: official.manifest.version, consentedPermissions: consentSnapshot(official), installedBy: 'u-admin', installedAt: '', enabled: true });
  const refused = await s.builder.revise('t1', member, official.manifest.id, '台帳を足して', fakeLlm([JSON.stringify(AUGMENT)]));
  assert.equal(refused.ok, false);

  const done = await s.builder.revise('t1', admin, official.manifest.id, 'あいさつの台帳を足して', fakeLlm([JSON.stringify(AUGMENT)]));
  assert.ok(done.ok, JSON.stringify(done));
  assert.equal(done.extensionId, 'skill.hello-own');
  assert.equal(done.name, 'あいさつ（サンプル）（自社）');
  assert.ok(done.changes[0]!.includes('写し'));
  assert.ok(done.changes.some((c) => c.includes('切りました')));
  assert.equal(s.installedRecords.find((r) => r.extensionId === official.manifest.id)?.enabled, false);
  assert.ok(s.installed.includes(`skill.hello-own@${done.version}`), '元が入っていたので、写しはそのまま入れる');
  const files = filesOf(s, 'skill.hello-own');
  const text = dec(files.get('SKILL.md'));
  assert.match(text, /m2office-copied-from: "jp\.m2office\.samples\.hello-world@2\.1\.0"/);
  assert.ok(text.includes('次のあいさつに、英語で 1 行だけ返事をする。'));
  assert.equal((JSON.parse(dec([...files].find(([k]) => k.startsWith('evals/'))![1])) as { agent: string }).agent, 'hello-own');
  assert.deepEqual(loadExtensionFiles(files, registry, {}).pkg?.manifest.copied_from, { id: 'jp.m2office.samples.hello-world', version: '2.1.0' });

  // 2 度目は写しを直す（新しい写しを作らない）
  const again = await s.builder.revise('t1', admin, official.manifest.id, '項目を足して', fakeLlm([JSON.stringify(AUGMENT)]));
  assert.ok(again.ok);
  assert.equal(again.extensionId, 'skill.hello-own');
  assert.equal(s.privates.length, 1);

  // 公式の版が上がった後に写しを直すと、公式の新しい中身に写し直し、表・決まり・表の使い方は残す
  official.manifest.version = '2.2.0';
  const rebased = await s.builder.revise('t1', admin, 'skill.hello-own', '公式の新しい版に合わせて', fakeLlm([JSON.stringify(AUGMENT)]));
  assert.ok(rebased.ok, JSON.stringify(rebased));
  assert.ok(rebased.changes[0]!.includes('公式の版 2.2.0 の中身に写し直しました'));
  const after = filesOf(s, 'skill.hello-own');
  const t2 = dec(after.get('SKILL.md'));
  assert.match(t2, /m2office-copied-from: "jp\.m2office\.samples\.hello-world@2\.2\.0"/);
  assert.equal(tablesSectionOf(t2), AUGMENT.usage);
  assert.ok(after.has('tables/contracts.json'));
  assert.equal(rebased.name, 'あいさつ（サンプル）（自社）');
});

test('SKILL.md を直す部品: 指定した行だけを書き換え、表の使い方の節は置き換える', () => {
  const t = editSkillFrontmatter(HANDWRITTEN, { version: '1.3.0', id: 'skill.x', tools: ['a', 'b'] });
  assert.match(t, /\n {2}version: 1\.3\.0\n/);
  assert.match(t, /\n {2}m2office-id: skill\.x\n/);
  assert.match(t, /\nallowed-tools: \[a, b\]\n/);
  assert.ok(t.includes('  m2office-examples: |\n    - 契約の要点をまとめて'));
  // allowed-tools を書いていないスキルには足さない。metadata が無ければ作る
  const bare = editSkillFrontmatter('---\nname: x\ndescription: y\n---\n本文', { tools: ['a'], version: '1.0.1' });
  assert.doesNotMatch(bare, /allowed-tools/);
  assert.match(bare, /\nmetadata:\n {2}version: 1\.0\.1\n---\n本文/);
  const one = setTablesSection(HANDWRITTEN, '一つ目');
  const two = setTablesSection(one, '二つ目');
  assert.equal(tablesSectionOf(two), '二つ目');
  assert.equal(two.split('## 表の使い方').length, 2);
  assert.ok(two.includes('契約書を読み、要点を 3 行でまとめる。'));
});
