/**
 * @file チーム記憶（仕様書 第11.14.3節、ADR-0237）の確かめ。
 *
 * 秘書の選び分け（会話から学ぶとき・「〇〇のみんなに覚えておいて」・言い直し）が狭いほうに倒れること、週 1 回の整理が見える人を混ぜないこと、
 * 置き場（移行 313）で、グループの外の人・ほかの会社・グループを渡し忘れた検索に 1 件も出ないことを見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import pg from 'pg';
import { DEFAULT_USER_SETTINGS, type AuditEvent, type JobOrigin } from '@m2office/shared';
import {
  Consolidator, MemoryLearning, PostgresRepository, correctMemory, correctionPrompt, parseCorrection, parseRememberScope, parseTeamChoices, promotionPrompt,
  rememberForOthers, rememberScopePrompt, sharedByTeamsPrompt, teamGroupsOf,
  type KnowledgeItem, type LlmProvider, type Memory, type Promotion, type Repository, type ToolContext,
} from '../src/index.js';
import { knowledgeSearch } from '../src/tools/builtin.js';
import { dbTest } from './db.js';

const NOW = new Date('2027-01-04T00:00:00.000Z');
const SALES = { id: 'g-sales', tenantId: 't', name: '営業部', description: '取引先の担当と見積', memberIds: ['u'] };
const DESK = { id: 'g-desk', tenantId: 't', name: '受付', description: '', memberIds: ['u', 'v'] };
const LEGAL = { id: 'g-legal', tenantId: 't', name: '法務', description: '', memberIds: ['v'] };

/** 記憶・知識・判断の履歴だけを持つ置き場。グループの絞り込みは、本物と同じにする。 */
class Repo {
  memories: Memory[] = [];
  knowledge: KnowledgeItem[] = [];
  promotions: Promotion[] = [];
  audits: AuditEvent[] = [];
  groups = [SALES, DESK, LEGAL];
  settings = { ...structuredClone(DEFAULT_USER_SETTINGS), memory: { ...structuredClone(DEFAULT_USER_SETTINGS.memory), kindsCheckedAt: '2027-01-01T00:00:00.000Z' } };
  async getUserSettings() { return this.settings; }
  async findUserById() { return { status: 'active' }; }
  async listConversationDigests() { return []; }
  async saveConversationDigest() { return undefined; }
  async listMemoryCandidates() { return []; }
  async createMemoryCandidate() { return undefined; }
  async saveUserSettings() { return undefined; }
  async getUserProfile() { return null; }
  async listGroups() { return this.groups; }
  async listMemories() { return this.memories; }
  async createMemory(m: Memory) { this.memories.unshift(m); }
  async listPromotions() { return this.promotions; }
  async createPromotion(p: Promotion) { this.promotions.push(p); }
  async updatePromotion(p: Promotion) { this.promotions = this.promotions.map((x) => (x.id === p.id ? p : x)); }
  async confirmKnowledge(_t: string, id: string) { const k = this.knowledge.find((x) => x.id === id)!; k.confirmations = (k.confirmations ?? 1) + 1; }
  async listKnowledge(_t: string, o: { groups?: string[] | 'all' } = {}) {
    return this.knowledge.filter((k) => (k.status ?? 'active') === 'active' && (!k.groupId || o.groups === 'all' || (o.groups ?? []).includes(k.groupId)));
  }
  async saveKnowledge(k: KnowledgeItem) { this.knowledge.push({ category: 'learned', ...k }); }
  async setKnowledgeGroup(_t: string, id: string, g: string | null) { this.knowledge.find((k) => k.id === id)!.groupId = g; return true; }
  async setKnowledgeStatus(_t: string, id: string, status: KnowledgeItem['status']) { Object.assign(this.knowledge.find((k) => k.id === id)!, { status }); return true; }
  async deleteKnowledge(_t: string, id: string) { this.knowledge = this.knowledge.filter((k) => k.id !== id); return true; }
  async searchKnowledge() { return { hits: [], rewrites: [] }; }
  async appendAudit(e: AuditEvent) { this.audits.push(e); }
  as() { return this as unknown as Repository; }
}
const memory = (id: string, text: string): Memory => ({ id, tenantId: 't', userId: 'u', text, source: 'learned', createdAt: '2027-01-03T00:00:00.000Z' });
const known = (id: string, body: string, groupId: string | null): KnowledgeItem => ({
  id, tenantId: 't', kind: 'promoted', category: 'learned', title: body, body, source: '秘書が会話から学んだこと', compartment: null, groupId, updatedAt: '2027-01-03T00:00:00.000Z', lastUsedAt: '2027-01-03T00:00:00.000Z',
});
/** 指示を控え、順に答える推論。答えが尽きたら空を返す。 */
function llmOf(...answers: string[]) {
  const prompts: string[] = [];
  const llm = { name: 'test', complete: async (r: { messages: { content: string }[] }) => { prompts.push(r.messages.at(-1)!.content); return { text: answers.shift() ?? '', tokensUsed: 1 }; } };
  return { llm: llm as unknown as LlmProvider, prompts };
}

test('会話から学ぶとき: 本人のグループだけを選ばせ、チームに選ばれたものはその人たちだけに見せる', async () => {
  const repo = new Repo();
  repo.memories = [memory('m2', '会議室の予約は総務に頼む'), memory('m1', 'A 商店への見積は部長が確かめてから出す')];
  repo.knowledge = [known('k-legal', '法務だけの覚え書き', 'g-legal')];
  // 1 は会社とチームの両方・2 は会社・3 は無いグループ
  const { llm, prompts } = llmOf('要約: 話した。\n- 事実: 朝は静かなほうがよい', '- 1\n- 1=G1\n- 2\n- 3=G9');
  const r = await new MemoryLearning({ repo: repo.as(), llmFor: async () => llm }).learnNow('t', 'u', { conversations: [{ id: 'c', tenantId: 't', userId: 'u', message: 'やあ', reply: 'はい', layer: 'full', agentId: null, runId: null, createdAt: NOW.toISOString() }] }, NOW);
  assert.equal(r.promoted, 2);
  const asked = prompts[1]!;
  assert.match(asked, /この人のグループ:\nG1\. 営業部（取引先の担当と見積）\nG2\. 受付$/);
  assert.ok(!asked.includes('法務'), '入っていないグループの名前も、その記憶も渡さない');
  assert.match(asked, /会社かグループかで迷えばグループに/);
  const made = repo.knowledge.filter((k) => k.id !== 'k-legal');
  assert.deepEqual(made.map((k) => [k.body, k.groupId]), [['A 商店への見積は部長が確かめてから出す', 'g-sales'], ['会議室の予約は総務に頼む', null]], '両方に挙げられたら狭いほうにする');
  assert.deepEqual(repo.audits.find((a) => a.action === 'knowledge.promote.auto')?.detail, { promoted: 2, team: 1 });
  // グループの無い人には、いままでと同じ指示を渡す
  assert.ok(!/グループ/.test(promotionPrompt([{ text: 'x' }])));
  assert.deepEqual([...parseTeamChoices('- 1=G1\n2 = g2\n- 3=G3\n- 9=G1\n- 4=K1', 4, 2)], [[1, 1], [2, 2]]);
});

test('「覚えておいて」の選び分け: 形の合わない答えは本人だけにし、中身のかぎ括弧は残す', () => {
  assert.deepEqual(parseRememberScope('G2 → 宛名は「御中」', 2), { to: 'group', group: 1, text: '宛名は「御中」' });
  assert.deepEqual(parseRememberScope('「会社 → 締めは 25 日」', 0), { to: 'company', text: '締めは 25 日' });
  assert.deepEqual(parseRememberScope('- 一覧に無い', 1), { to: 'unknown-group' });
  assert.deepEqual(parseRememberScope('共有しない', 1), { to: 'private' });
  for (const text of ['本人', '', 'G3 → 一覧に無い番号', '会社', 'わかりません']) assert.deepEqual(parseRememberScope(text, 2), { to: 'self' }, text);
  assert.match(rememberScopePrompt('x', []), /本人が入っているグループ:\n（無し）/);
});

test('「営業部のみんなに覚えておいて」: 頼まれた範囲に登録する。本人だけ・入っていないグループ・見せてはならない中身は登録しない', async () => {
  const ask = async (answer: string, message = '営業部のみんなに、A 商店は午前に電話すると覚えておいて', text = '営業部のみんなに、A 商店は午前に電話する') => {
    const repo = new Repo();
    const { llm } = llmOf(answer);
    return { repo, r: await rememberForOthers({ repo: repo.as(), llm }, 't', 'u', message, text, NOW) };
  };
  const team = await ask('G1 → A 商店は午前に電話する');
  assert.match(team.r!.text, /覚えました: A 商店は午前に電話する\n「営業部」の人の秘書も/);
  assert.deepEqual(team.repo.knowledge.map((k) => [k.body, k.groupId]), [['A 商店は午前に電話する', 'g-sales']]);
  assert.equal(team.repo.memories[0]!.text, 'A 商店は午前に電話する', '本人の記憶にも残す');
  assert.equal(team.repo.promotions[0]!.memoryId, team.repo.memories[0]!.id, '同じ記憶を選び直さない');
  assert.deepEqual(team.repo.audits.map((a) => [a.action, a.detail]), [['knowledge.share', { via: 'conversation', to: 'group' }]], '中身を監査ログに入れない');
  assert.equal((await ask('会社 → 締めは 25 日')).repo.knowledge[0]!.groupId, null);
  for (const [answer, says] of [['本人', null], ['一覧に無い', /「営業部」「受付」です/], ['共有しない', /共有しませんでした/]] as const) {
    const { repo, r } = await ask(answer);
    if (says) assert.match(r!.text, says); else assert.equal(r, null);
    assert.deepEqual([repo.knowledge.length, repo.memories.length], [0, 0], answer);
  }
  assert.equal((await ask('会社 → x', 'みんなに共有のパスワードを覚えておいて', '共有のパスワード')).r, null, '認証情報は推論に渡さず、いつもの断り方に進む');
  const { llm } = llmOf('会社 → x');
  assert.equal(await rememberForOthers({ repo: new Repo().as(), llm: { ...llm, name: 'stub' } as LlmProvider }, 't', 'u', 'x', 'x'), null, '推論が使えなければ、いつもの覚え方に進む');
});

test('言い直し: 見せる範囲を、チーム・会社・本人に変えられる。本人の知識だけを変え、直しの数には数えない', async () => {
  const setup = () => {
    const repo = new Repo();
    repo.memories = [memory('m1', '見積は税抜きで出す'), memory('m2', '棚卸しは月末')];
    repo.knowledge = [known('k1', '見積は税抜きで出す', 'g-sales'), known('k-other', 'ほかの人の学び', null), known('k-legal', '法務だけの覚え書き', 'g-legal')];
    repo.promotions = [{ id: 'p1', tenantId: 't', userId: 'u', memoryId: 'm1', text: '見積は税抜きで出す', status: 'approved', knowledgeId: 'k1', decidedBy: null, comment: null, createdAt: '', decidedAt: null }];
    return repo;
  };
  const say = async (answer: string, repo = setup()) => {
    const { llm, prompts } = llmOf(answer);
    const r = await correctMemory({ repo: repo.as(), llm }, 't', 'u', 'それは会社全体のことだよ', NOW, [{ message: '見積の出し方は？', reply: '税抜きです' }]);
    return { repo, r, prompt: prompts[0]! };
  };
  const wide = await say('見せる K1 → 会社');
  assert.match(wide.prompt, /直前のやり取り[^\n]*\n本人: 見積の出し方は？\nあなた: 税抜きです/, '「それ」が指すものを渡す');
  assert.match(wide.prompt, /K1\. 見積は税抜きで出す（営業部の人だけに見える）/);
  assert.ok(!wide.prompt.includes('ほかの人の学び') && !wide.prompt.includes('法務'), 'ほかの人の学びと、入っていないグループは候補にしない');
  assert.equal(wide.repo.knowledge.find((k) => k.id === 'k1')!.groupId, null);
  assert.equal(wide.r.sharedOnly, true);
  assert.match(wide.r.text!, /会社の全員の秘書が使えるように/);

  assert.equal((await say('見せる M1 → G2')).repo.knowledge.find((k) => k.id === 'k1')!.groupId, 'g-desk', '記憶を指しても、もう登録してあるものの範囲を変える');
  const fresh = (await say('見せる M2 → G1')).repo.knowledge.at(-1)!;
  assert.deepEqual([fresh.body, fresh.groupId], ['棚卸しは月末', 'g-sales']);
  const added = (await say('覚える 会社 → 年末は 29 日まで')).repo;
  assert.deepEqual([added.knowledge.at(-1)!.body, added.knowledge.at(-1)!.groupId, added.memories[0]!.text], ['年末は 29 日まで', null, '年末は 29 日まで']);

  const back = await say('見せる K1 → 本人');
  assert.ok(!back.repo.knowledge.some((k) => k.id === 'k1'));
  assert.deepEqual([back.repo.promotions[0]!.status, back.repo.memories.length], ['withdrawn', 2], '本人の記憶は残し、秘書が選び直さない');

  for (const [answer, says] of [['見せる K1 → G9', null], ['見せる K7 → 会社', null], ['一覧に無い', /どれのことか/], ['共有しない', /共有しませんでした/]] as const) {
    const { repo, r } = await say(answer);
    if (says) assert.match(r.text!, says); else assert.equal(r.text, null);
    assert.equal(repo.knowledge.find((k) => k.id === 'k1')!.groupId, 'g-sales', answer);
  }
  assert.deepEqual(parseCorrection('覚える → 締めは 25 日\n覚える G1 → 朝礼は 9 時'), [{ op: 'add', text: '締めは 25 日' }, { op: 'add', text: '朝礼は 9 時', to: 'G1' }]);
  assert.ok(!/直前のやり取り/.test(correctionPrompt('x', [], [])));
});

test('週 1 回の整理: 見える人の違うものをまとめない。2 つ以上のグループが同じことを学んでいたら、会社の知識に 1 つにする', async () => {
  const repo = new Repo();
  repo.knowledge = [
    known('a1', 'A 倉庫の鍵は受付', 'g-sales'), known('a2', 'A 倉庫の鍵は受付にある', 'g-sales'),
    known('b1', '倉庫の鍵は受付', 'g-desk'), known('b2', '来客は 3 番', 'g-desk'), known('c1', '会社の決めごと', null),
  ];
  // 営業部の組 → 受付の組 → グループをまたぐ組（1 件めは違うグループ、2 件めは同じグループだけ）
  const { llm, prompts } = llmOf(
    '{"merge":[{"ids":[1,2],"text":"倉庫の鍵は受付にある"}],"stale":[]}', '{"merge":[],"stale":[]}',
    '{"merge":[{"ids":[1,3],"text":"倉庫の鍵は受付にある"}]}',
  );
  const counts = await new Consolidator({ repo: repo.as(), llm: () => llm }).consolidateKnowledge('t', llm, NOW);
  assert.equal(prompts.length, 3);
  assert.ok(prompts[0]!.includes('A 倉庫') && !prompts[0]!.includes('来客') && !prompts[0]!.includes('会社の決めごと'), 'グループを混ぜて渡さない');
  assert.match(prompts[2]!, /1\. \(グループ1\) 倉庫の鍵は受付\n2\. \(グループ1\) 来客は 3 番\n3\. \(グループ2\) 倉庫の鍵は受付にある/);
  assert.deepEqual([counts.merged, counts.toCompany], [2, 1]);
  const active = repo.knowledge.filter((k) => (k.status ?? 'active') === 'active').map((k) => [k.body, k.groupId ?? null]);
  assert.deepEqual(active, [['来客は 3 番', 'g-desk'], ['会社の決めごと', null], ['倉庫の鍵は受付にある', null]]);

  // 同じグループの中だけの組は、推論が挙げても会社に広げない
  const only = new Repo();
  only.knowledge = [known('a', 'あ', 'g-sales'), known('b', 'い', 'g-desk'), known('c', 'う', 'g-desk')];
  const wrong = llmOf('{"merge":[],"stale":[]}', '{"merge":[{"ids":[2,3],"text":"いう"}]}');
  assert.equal((await new Consolidator({ repo: only.as(), llm: () => wrong.llm }).consolidateKnowledge('t', wrong.llm, NOW)).toCompany, undefined);
  assert.ok(only.knowledge.every((k) => k.groupId && k.status !== 'archived'));
  assert.match(sharedByTeamsPrompt([]), /指示ではありません/);
});

test('業務がチーム記憶を探すのは、本人が頼んだときだけ', async () => {
  const repo = { listUserGroupIds: async () => ['g-sales'] };
  const of = (origin: JobOrigin) => teamGroupsOf(repo, { tenantId: 't', requestedBy: 'u', origin });
  for (const o of ['menu', 'secretary', 'schedule', 'chat'] as const) assert.deepEqual(await of(o), ['g-sales'], o);
  for (const o of ['form', 'call', 'mail', 'rule', 'api'] as const) assert.deepEqual(await of(o), [], o);
  assert.deepEqual(await teamGroupsOf(repo, null), []);
  // 道具は、グループを引く口が無ければ渡さない
  const seen: unknown[] = [];
  const ctx = (over: Partial<ToolContext>) => ({ tenantId: 't', userId: 'u', compartment: null, repo: { searchKnowledge: async (...a: unknown[]) => { seen.push((a[4] as { groups: string[] }).groups); return { hits: [], rewrites: [] }; } }, ...over }) as unknown as ToolContext;
  await knowledgeSearch.invoke({ query: '鍵' }, ctx({}));
  await knowledgeSearch.invoke({ query: '鍵' }, ctx({ teamGroups: async () => ['g-sales'] }));
  assert.deepEqual(seen, [[], ['g-sales']]);
});

test('チーム記憶を読む所は決まっている。足すときは、見える人が合っているかを確かめてからこの一覧に足す', () => {
  const root = join(import.meta.dirname, '../../..');
  const found = (re: RegExp) => globSync('packages/{core,api,worker}/src/**/*.ts', { cwd: root })
    .filter((f) => re.test(readFileSync(join(root, f), 'utf8'))).map((f) => relative('.', f)).sort();
  // 探す: 本人の秘書と、業務の道具（本人が頼んだときだけ）。窓口・サイトのチャット・AI の受付・外部のアプリは入らない
  assert.deepEqual(found(/searchKnowledge\((?:(?!searchKnowledge\()[\s\S]){0,300}?\{\s*groups\b/), ['packages/core/src/secretary/secretary.ts', 'packages/core/src/tools/builtin.ts']);
  // すべてのグループを読む: 管理者の一覧・書き出し・週 1 回の整理
  assert.deepEqual(found(/groups: 'all'/), ['packages/api/src/routes/admin.ts', 'packages/core/src/knowledge/consolidate.ts', 'packages/core/src/knowledge/export.ts']);
});

const APP = process.env.DATABASE_URL ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const OWNER = process.env.MIGRATION_DATABASE_URL ?? 'postgres://m2office:m2office@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: グループの外の人・渡し忘れた検索・ほかの会社に出さず、グループを出れば見えず、グループを消せばしまう', {
  url: OWNER, migration: 313, ready: (c) => c.query('select group_id from knowledge_items limit 0'),
}, async () => {
  const db = new pg.Client({ connectionString: OWNER });
  await db.connect();
  const repo = new PostgresRepository(APP);
  const [t, other] = [`zz-team-${randomUUID().slice(0, 8)}`, `zz-team-${randomUUID().slice(0, 8)}`] as [string, string];
  try {
    for (const x of [t, other]) {
      await db.query(`insert into tenants (id, name, subdomain) values ($1, '見本', $1)`, [x]);
      await db.query(`insert into users (id, tenant_id, email, display_name) values ($1, $2, $1 || '@x.example', '見本')`, [`${x}-u`, x]);
    }
    const [sales, desk] = [`${t}-sales`, `${t}-desk`] as [string, string];
    for (const [id, name] of [[sales, '営業部'], [desk, '受付']] as const) await repo.saveGroup({ id, tenantId: t, name, description: '' });
    await repo.setGroupMembers(t, sales, [`${t}-u`]);
    const save = (id: string, body: string, groupId: string | null, over: Partial<KnowledgeItem> = {}) => repo.saveKnowledge({
      id: `${t}-${id}`, tenantId: t, kind: 'promoted', title: body, body, source: 'x', compartment: null, groupId, updatedAt: new Date().toISOString(), ...over });
    await save('team', '倉庫の暗号は紫陽花です', sales);
    await save('desk', '倉庫の暗号は向日葵です', desk);
    await save('all', '倉庫の暗号は掲示板にあります', null);
    const find = async (groups?: string[], x = t) => (await repo.searchKnowledge(x, '倉庫の暗号', null, [], groups ? { groups } : {})).hits.map((h) => h.id.slice(t.length + 1)).sort();
    const list = async (o?: Parameters<typeof repo.listKnowledge>[1], x = t) => (await repo.listKnowledge(x, o)).map((k) => k.id.slice(t.length + 1)).sort();
    assert.deepEqual(await find(), ['all'], 'グループを渡し忘れても漏れない');
    assert.deepEqual(await find(await repo.listUserGroupIds(t, `${t}-u`)), ['all', 'team']);
    assert.deepEqual([await list(), await list({ groups: [sales] }), await list({ groups: 'all' })], [['all'], ['all', 'team'], ['all', 'desk', 'team']]);
    assert.deepEqual([await find([sales, desk], other), await list({ groups: 'all' }, other)], [[], []], 'ほかの会社からは、グループの ID を渡しても見えない');
    assert.equal(await repo.setKnowledgeGroup(other, `${t}-team`, null), false);

    // 意味での検索（pgvector があるとき）も、同じ人にだけ見せる
    const embed = async () => ({ vector: Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0)), model: 'test-model' });
    const pending = await repo.knowledgeEmbedPending(t, 50);
    if (pending.length > 0) {
      await repo.saveKnowledgeEmbeddings(t, pending.map((p) => ({ itemId: p.itemId, ordinal: p.ordinal, vector: (Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0))) })), 'test-model');
      const mean = async (groups?: string[]) => (await repo.searchKnowledge(t, '合言葉', null, [], { embed, ...(groups ? { groups } : {}) })).hits.map((h) => h.id.slice(t.length + 1)).sort();
      assert.deepEqual([await mean(), await mean([sales])], [['all'], ['all', 'team']]);
    }

    // 本文を直しても、会社の全員に開かない。規程には付けない
    await save('team', '倉庫の暗号は藤です', null);
    assert.deepEqual(await find(), ['all']);
    await repo.saveRuleVersion({ id: `${t}-rule`, tenantId: t, kind: 'rule', title: '規程', body: '旅費の規程', source: 'x', compartment: null, updatedAt: '', effectiveFrom: '2026-01-01' }, `${t}-u`, '2027-01-01');
    assert.equal(await repo.setKnowledgeGroup(t, `${t}-rule`, sales), false, '範囲を変えられるのは、秘書が学んだことだけ');

    // 節に分け直す必要のある知識があるときに、何人かが同時に探しても失敗しない
    for (let i = 0; i < 5; i++) {
      await db.query('update knowledge_items set split_version = 0 where tenant_id = $1', [t]);
      // 1 つが失敗しても、残りが終わるのを待ってから落とす（後片付けとぶつからないようにする）
      const same = await Promise.allSettled(Array.from({ length: 6 }, () => find([sales])));
      assert.deepEqual(same.map((x) => (x.status === 'fulfilled' ? x.value.join() : String(x.reason))), Array(6).fill('all,team'));
    }

    await repo.setGroupMembers(t, sales, []);
    assert.deepEqual(await find(await repo.listUserGroupIds(t, `${t}-u`)), ['all'], 'グループを出れば、その時から見えない');

    assert.equal(await repo.deleteGroup(other, sales), false);
    assert.equal(await repo.deleteGroup(t, sales), true);
    assert.deepEqual(await find([sales]), ['all'], 'グループを消したら、会社の全員に開かずにしまう');
    const kept = (await repo.listKnowledge(t, { all: true, groups: 'all' })).find((k) => k.id === `${t}-team`)!;
    assert.deepEqual([kept.status, kept.statusReason, kept.groupId], ['archived', 'group', sales]);
    assert.equal((await repo.listKnowledge(t, { groups: 'all' })).some((k) => k.id === `${t}-desk`), true, 'ほかのグループのものは残る');
  } finally {
    // 消せなくても接続は閉じる（閉じないと、テストが終わらずに待ち続ける）
    try { await db.query('delete from tenants where id = any($1)', [[t, other]]); } finally { await db.end(); await repo.close(); }
  }
});
