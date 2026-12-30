/**
 * @file 意思決定支援の報告の点検と、朝のブリーフ（仕様書 第43.20.2節・第43.20.3節）の確かめ。
 * 指摘の引用の確かめ・直し・意見が分かれた点・点検できなかったとき、点検が終わるまで報告を出さないこと、止めたとき、
 * ブリーフに本人の相談を 1 度だけ載せること・額を書かないことを見る。
 */

import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { DEFAULT_TENANT_SETTINGS, decisionReviewLine, type DecisionReview, type TenantSettings } from '@m2office/shared';
import {
  AiLimitError, DecisionRunner, DecisionService, MemoryDecisionStore, PostgresDecisionStore, currentAiUsage, decisionReportContent, decisionsBrief, decisionsFind, reviewReport, verifyFindings,
  type DecisionReviewDeps, type DecisionStore, type LlmProvider, type LlmRequest, type LlmResponse, type Repository, type ReviewFinding, type ReviewOutcome, type ToolContext,
} from '../src/index.js';
import type { FileStore } from '../src/files/store.js';
import { dbTest } from './db.js';

const REPORT = '## 見立て\n条件つきで進めてよい\n月の売上は 900 万円あります\n## 進めるなら\n客数を見て、様子を見て戻す';
const FIXED = '## 見立て\n条件つきで進めてよい\n月の売上は 300 万円です\n## 進めるなら\n3 か月で客数が 15% 減ったら戻す';
const SOURCES = { materials: '[材料 2]（社内のデータ）売上\n主力商品 A の月の売上 300 万円', claims: 'A1-1｜慎重の役｜新しい論点', issues: '論点「客離れ」: 互角' };
/** 材料に無い数字の指摘。 */
const WRONG = { aspect: 1, kind: 'fix', weight: 'must', answerQuote: '月の売上は 900 万円あります', sourceQuote: '主力商品 A の月の売上 300 万円', reason: '売上の額が材料と違います' };
/** やめる目安の指摘。 */
const VAGUE = { aspect: 6, kind: 'fix', weight: 'must', answerQuote: '客数を見て、様子を見て戻す', sourceQuote: '', reason: 'やめる目安に、いくつになったら・いつまでにがありません' };
const GOOD = { aspect: 3, kind: 'confirmed', weight: 'note', answerQuote: '条件つきで進めてよい', sourceQuote: '', reason: '論点の表と合っています' };

/** 指摘を、本番と同じ引用の確かめに通して返す点検の役。 */
function reviewer(rounds: (object[] | string)[], seen: string[] = []): DecisionReviewDeps['review'] {
  let n = 0;
  return async (m): Promise<ReviewOutcome> => {
    const raw = rounds[Math.min(n++, rounds.length - 1)]!;
    seen.push(m.answer);
    const base = { reads: 0, models: [], tokensUsed: 0, responses: [] };
    if (typeof raw === 'string') return { ...base, ok: false, error: raw, findings: [], dropped: 0 };
    return { ...base, ok: true, ...verifyFindings(raw as Record<string, unknown>[], m.answer, (m.sources ?? []).map((s) => s.text)) as { findings: ReviewFinding[]; dropped: number } };
  };
}
const results = (r: DecisionReview) => r.points.map((p) => p.result);

test('点検: 誤りが無ければ直させない。誤りは判定の役に直させ、もう一度点検してから届ける', async () => {
  const never = async (): Promise<string> => { throw new Error('直しを頼んだ'); };
  const clean = await reviewReport(REPORT, SOURCES, { review: reviewer([[GOOD]]), revise: never });
  assert.deepEqual([clean.text, results(clean.review)], [REPORT, ['confirmed']]);
  assert.equal(decisionReviewLine(clean.review), '別の AI が点検しました。確かめた点 1・直した点 0・意見が分かれた点 0');

  const phases: string[] = [];
  const asks: string[] = [];
  const seen: string[] = [];
  const got = await reviewReport(REPORT, SOURCES, {
    review: reviewer([[WRONG, VAGUE], [GOOD]], seen), onPhase: async (p) => { phases.push(p); },
    revise: async (ask) => { asks.push(ask); return `${FIXED}\n\n## 点検への返答\n- 指摘 1: 直した\n- 指摘 2: 直した`; },
  });
  assert.equal(got.text, FIXED, '返答の節は報告に残さない');
  assert.deepEqual(seen, [REPORT, FIXED], '直した報告も点検する');
  assert.deepEqual(phases, ['review', 'revise', 'review']);
  assert.ok(asks[0]!.includes('売上の額が材料と違います') && asks[0]!.includes('900 万円'));
  assert.deepEqual(results(got.review), ['confirmed', 'fixed', 'fixed']);
  assert.equal(got.review.points[1]!.sourceQuote, '主力商品 A の月の売上 300 万円');
});

test('点検: 引用が本当に無い指摘は採らない。気になるだけの点は、直させずに記録に残す', async () => {
  const got = await reviewReport(REPORT, SOURCES, {
    review: reviewer([[{ ...WRONG, answerQuote: '月の粗利は 500 万円あります' }, { ...WRONG, sourceQuote: '主力商品 A の月の売上は 450 万円でした' }, { ...VAGUE, weight: 'note' }]]),
    revise: async () => { throw new Error('直しを頼んだ'); },
  });
  assert.deepEqual([got.text, results(got.review)], [REPORT, ['note']]);
});

test('点検: 2 回直しても決着しなければ、両方の言い分を残す', async () => {
  let n = 0;
  const got = await reviewReport(REPORT, SOURCES, { review: reviewer([[VAGUE]]), revise: async () => { n++; return `${REPORT}\n\n## 点検への返答\n- 指摘 1: 直さない（目安は経営者が決めること）`; } });
  assert.equal(n, 2);
  assert.deepEqual(results(got.review), ['disputed']);
  assert.match(got.review.points[0]!.judge, /直していません（目安は経営者が決めること/);
  // 「直した」と返したのに残ったとき
  const again = await reviewReport(REPORT, SOURCES, { review: reviewer([[VAGUE]]), revise: async () => `${REPORT}\n\n## 点検への返答\n- 指摘 1: 直した` });
  assert.deepEqual(results(again.review), ['disputed'], '残った指摘は「直した」に数えない');
  assert.match(again.review.points[0]!.judge, /2 回直しました/);
});

test('点検: できなかったとき・直しが崩れたとき・止めたときも報告は届け、そのことを書く', async () => {
  const revise = async () => FIXED;
  const none = await reviewReport(REPORT, SOURCES, { review: reviewer(['窓口に届きませんでした']), revise });
  assert.equal(none.text, REPORT);
  assert.equal(decisionReviewLine(none.review), '別の AI の点検を行えませんでした（窓口に届きませんでした）');
  const second = await reviewReport(REPORT, SOURCES, { review: reviewer([[WRONG], '窓口に届きませんでした']), revise });
  assert.equal(second.text, FIXED);
  assert.match(decisionReviewLine(second.review), /直した点 1.*直した後の点検を行えませんでした/);
  for (const broken of [async () => '直しました。', async () => { throw new Error('上限です'); }]) {
    const b = await reviewReport(REPORT, SOURCES, { review: reviewer([[WRONG]]), revise: broken });
    assert.deepEqual([b.text, results(b.review)], [REPORT, ['unfixed']], '崩れた報告は届けない');
    assert.match(decisionReviewLine(b.review), /直せなかった点 1（(直した報告の形が崩れていました|上限です)）/);
  }
  const stopped = await reviewReport(REPORT, SOURCES, { review: async () => { throw new Error('点検した'); }, revise, halted: async () => '途中で止めたため' });
  assert.equal(decisionReviewLine(stopped.review), '別の AI の点検を行えませんでした（途中で止めたため）');
});

test('点検: 直しの返事だけで報告の全文が無ければ、1 度だけ頼み直す。見出しが減った報告は届けない', async () => {
  const asks: string[] = [];
  const answers = ['直しました。', FIXED];
  const got = await reviewReport(REPORT, SOURCES, { review: reviewer([[WRONG], [GOOD]]), revise: async (ask) => { asks.push(ask); return answers.shift()!; } });
  assert.deepEqual([got.text, results(got.review), asks.length], [FIXED, ['confirmed', 'fixed'], 2]);
  assert.match(asks[0]!, /報告の全文[\s\S]*報告を最後まで書いた後に付けます。$/, '頼みは、書くものの指示で終える');
  assert.match(asks[1]!, /全文がありませんでした/);
  const half = await reviewReport(REPORT, SOURCES, { review: reviewer([[WRONG]]), revise: async () => FIXED.split('## 進めるなら')[0]! });
  assert.deepEqual([half.text, results(half.review)], [REPORT, ['unfixed']]);
});

test('討論から: 点検の途中で削除したら、報告をまとめ直さない', async () => {
  const store = new MemoryDecisionStore();
  let drafts = 0;
  const s = setup(debater(async (user, tier) => {
    if (tier !== 'advanced' || !user.includes('経営者への報告')) return;
    drafts++;
    for (const x of store.sessions.values()) await store.trash('t1', x.id);
  }), store);
  const id = await s.run('削除');
  assert.deepEqual([drafts, store.sessions.get(id)!.report], [1, null]);
});

/** 1 ターンの討論と、誤りのある報告を書く推論。点検の役は、報告に「900 万円」があれば指摘する。 */
function debater(on: (user: string, tier: string | undefined) => Promise<void> | void = () => undefined): LlmProvider {
  const answer = async (req: LlmRequest): Promise<string> => {
    const system = req.messages[0]!.content;
    const user = req.messages.map((x) => x.content).join('\n');
    await on(user, req.tier);
    if (req.tier === 'review') return JSON.stringify({ findings: user.includes('900 万円あります') ? [WRONG] : [GOOD] });
    if (user.includes('1 文の判断の問い')) return '{"question": "主力商品 A を値上げするか", "viewpoints": ["客離れ"], "unclear": ""}';
    if (system.includes('「慎重の役」です')) return '【A1-1｜新しい論点｜論点 客離れ｜根拠 材料 2】\n常連が離れる。\n要旨:\nA1-1: 常連が離れる';
    if (system.includes('「推進の役」です')) return '【B1-1｜反論｜対象 A1-1｜根拠 推測】\n離れない。\n要旨:\nB1-1: 離れない';
    if (user.includes('点検を受けての作り直し')) return `${FIXED}\n\n## 点検への返答\n- 指摘 1: 直した`;
    if (user.includes('経営者への報告')) return REPORT;
    return '{}';
  };
  const complete = async (r: LlmRequest): Promise<LlmResponse> => ({ text: await answer(r), tokensUsed: 10, inputTokens: 8, outputTokens: 2, model: 'gemini-x' });
  return { name: 'fake', complete, async completeStream(r, sink) { const x = await complete(r); sink(x.text); return x; } };
}

function setup(llm: LlmProvider, store: DecisionStore = new MemoryDecisionStore()) {
  const settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, decisions: { enabled: true, publicData: true } };
  const repo = {
    listUsers: async () => ['boss', 'exec'].map((id) => ({ id, roles: ['admin'], status: 'active' })),
    getTenantSettings: async () => settings, listTenantIds: async () => ['t1'], listUserGroupIds: async () => [],
    getUserSettings: async () => ({ notifications: { kinds: { decision: true } } }), createNotification: async () => undefined, appendAudit: async () => undefined, getFile: async () => null,
  } as unknown as Repository;
  const service = new DecisionService({ store, repo, files: {} as FileStore, llmFor: async () => llm });
  (service.engine as unknown as { deps: { gather: unknown } }).deps.gather = async () => ({
    materials: [{ no: 0, kind: 'company', title: '会社情報', source: '', summary: '架空商店', ok: true }, { no: 0, kind: 'data', title: '売上', source: '', summary: '主力商品 A の月の売上 300 万円', ok: true }], missing: [],
  });
  (service.engine as unknown as { flushMs: number }).flushMs = 0;
  const runner = new DecisionRunner(service, repo, { staleMs: 60_000 });
  const run = async (topic: string, userId = 'boss') => {
    const s = await service.start({ tenantId: 't1', userId }, { topic, turns: 1 });
    await runner.poll();
    await runner.idle();
    return s.id;
  };
  return { service, store, runner, run };
}
const boss = { tenantId: 't1', userId: 'boss' };

test('討論から: 点検が終わるまで報告を出さず、進みを出す。点検の役には材料と記録だけを渡し、費用は分けて数える', async () => {
  const during: unknown[][] = [];
  const asked: string[] = [];
  let id = '';
  const s = setup(debater(async (user, tier) => {
    if (tier !== 'review') return;
    asked.push(user);
    const d = [...(s.store as MemoryDecisionStore).sessions.values()][0]!;
    id = d.id;
    during.push([d.report, d.progress, (await s.store.turns('t1', id)).some((t) => t.stage === 'report'), currentAiUsage()?.purpose, currentAiUsage()?.userId]);
  }));
  await s.run('値上げ');
  assert.deepEqual(during, [
    [null, '別の AI が報告を点検しています', false, 'worker:decision-review', 'boss'],
    [null, '別の AI が報告を点検しています', false, 'worker:decision-review', 'boss'],
  ]);
  // 渡すのは、材料・主張の記録・論点の表・報告。判定の役への頼みは渡さない
  assert.ok(asked[0]!.includes('主力商品 A の月の売上 300 万円') && asked[0]!.includes('常連が離れる。') && asked[0]!.includes('# 元の文書: 論点の表') && asked[0]!.includes('900 万円'));
  assert.ok(!asked[0]!.includes('経営者への報告を書いてください') && !asked[0]!.includes('渡した道具で'));
  const d = (await s.service.detail(boss, id))!;
  assert.equal(d.session.status, 'done', d.session.endNote);
  assert.match(d.session.report!.sections[0]!.body, /300 万円/);
  assert.deepEqual(results(d.session.review!), ['confirmed', 'fixed']);
  assert.deepEqual(d.turns.filter((t) => t.stage === 'report').map((t) => [t.done, t.text]), [[true, FIXED]], '発言の順にも、直した報告だけを残す');
  assert.ok(!('reportedAt' in d.session) && !('briefedAt' in d.session), '画面に出さない欄');
  assert.match(decisionReportContent(d, false)!.body, /別の AI が点検しました。確かめた点 1・直した点 1/);
  const ctx = { ...boss, decisions: { service: s.service, access: async () => ({ enabled: true, publicData: true }) } } as unknown as ToolContext;
  const found = await decisionsFind.invoke({}, ctx) as { review: string; path: string };
  assert.match(found.review, /直した点 1/);
  assert.equal(found.path, `/decisions/${id}`);
});

test('討論から: 点検の途中で止めたら、点検せずに報告を届ける。AI の上限に当たっても報告は届ける', async () => {
  const store = new MemoryDecisionStore();
  const stop = setup(debater(async (user, tier) => {
    if (tier === 'advanced' && user.includes('経営者への報告')) for (const x of store.sessions.values()) await store.update('t1', x.id, { stopRequested: true });
  }), store);
  const a = (await stop.service.detail(boss, await stop.run('A')))!.session;
  assert.deepEqual([a.status, a.review?.ok, a.review?.problem, !!a.report], ['done', false, '途中で止めたため', true]);
  assert.equal((await store.get('t1', a.id))!.stopRequested, false);

  const limit = setup(debater((_u, tier) => { if (tier === 'review') throw new AiLimitError('会社の月の上限に当たりました', 'tenant'); }));
  const b = (await limit.service.detail(boss, await limit.run('B')))!.session;
  assert.deepEqual([b.status, !!b.report, b.review?.ok], ['done', true, false]);
  assert.match(b.review!.problem, /上限/);
});

test('朝のブリーフ: 本人が始めて終わった相談だけを 1 度載せる。続けて終わったらもう一度。額の入った見立ては渡さない', async () => {
  const s = setup(debater());
  const id = await s.run('値上げ');
  await s.run('exec の相談', 'exec');
  await s.service.share(boss, id, ['exec']);
  const at = (min: number) => new Date(Date.now() + min * 60_000);
  const first = await s.service.brief(boss, at(1));
  assert.deepEqual(first.finished, [{ id, question: '主力商品 A を値上げするか', verdict: '条件つきで進めてよい' }]);
  assert.ok((await s.service.brief({ ...boss, userId: 'exec' }, at(1))).finished.every((x) => x.id !== id), '共有された相談は載せない');
  assert.equal((await s.service.brief(boss, at(5))).finished.length, 1, 'すぐに作り直したブリーフには、もう一度載せる');
  assert.equal((await s.service.brief(boss, at(24 * 60))).finished.length, 0, '次の日には載せない');
  // 続けて、もう一度終わった
  const mem = (s.store as MemoryDecisionStore).sessions.get(id)!;
  await s.store.update('t1', id, { reportedAt: at(25 * 60).toISOString(), report: { ...mem.report!, verdict: '月 30 万円の投資なら進めてよい' } });
  assert.deepEqual((await s.service.brief(boss, at(48 * 60))).finished.map((x) => x.verdict), [null]);
  // 2 週間を過ぎたもの・点検が入る前の版でまとめたもの
  Object.assign(mem, { briefedAt: null });
  assert.equal((await s.service.brief(boss, at(20 * 24 * 60))).finished.length, 0);
  Object.assign(mem, { reportedAt: null });
  assert.equal((await s.service.brief(boss, at(1))).finished.length, 0);
  const off = { ...boss, decisions: { service: s.service, access: async () => null } } as unknown as ToolContext;
  assert.equal((await decisionsBrief.invoke({}, off) as { available: boolean }).available, false);
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 点検の結果とブリーフの印を残し、印で一覧の並びと差分を変えない。ほかの会社の相談は出さない', { url: OWNER, migration: 302, ready: (c) => c.query('select review, reported_at, briefed_at from decision_sessions limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const [t, u] = [1, 2].map(() => `t-dcr-${randomUUID().slice(0, 8)}`) as [string, string];
  const store = new PostgresDecisionStore(APP);
  try {
    for (const x of [t, u]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [x]);
    const s = await store.create(t, { createdBy: 'a', topic: 'x', turns: 1, crossCheck: false, fileIds: [], books: 'off', sales: 'off' });
    assert.deepEqual([s.review, s.reportedAt, s.briefedAt], [null, null, null]);
    const now = new Date();
    assert.equal((await store.forBrief(t, 'a', now)).length, 0);
    const review: DecisionReview = { ok: true, problem: '', points: [{ result: 'confirmed', reason: 'r', reportQuote: 'q', sourceQuote: '', judge: '' }] };
    await store.update(t, s.id, { status: 'done', report: { verdict: 'v', sections: [] }, review, reportedAt: now.toISOString() });
    const before = (await store.get(t, s.id))!;
    assert.deepEqual(before.review, review);
    assert.deepEqual([(await store.forBrief(t, 'b', now)).length, (await store.forBrief(u, 'a', now)).length], [0, 0]);
    const later = (h: number) => new Date(now.getTime() + h * 3_600_000);
    assert.equal((await store.forBrief(t, 'a', later(1))).length, 1);
    const after = (await store.get(t, s.id))!;
    assert.ok(after.briefedAt);
    assert.deepEqual([after.updatedAt, after.rev], [before.updatedAt, before.rev]);
    assert.equal((await store.forBrief(t, 'a', later(1.1))).length, 1, '10 分のうちの作り直し');
    assert.equal((await store.forBrief(t, 'a', later(1.2))).length, 0, '印を付けた時刻は、作り直しで延びない');
    await store.update(t, s.id, { reportedAt: later(2).toISOString() });
    assert.equal((await store.forBrief(t, 'a', later(3))).length, 1);
    await store.trash(t, s.id);
    assert.equal((await store.forBrief(t, 'a', later(3))).length, 0);
  } finally {
    await owner.query('DELETE FROM tenants WHERE id = any($1)', [[t, u]]);
    await owner.end();
    await (store as unknown as { pool: pg.Pool }).pool.end?.();
  }
});
