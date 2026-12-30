/**
 * @file 決めたことの記録・見る数字・振り返り・前の判断（仕様書 第43.20.4節〜第43.20.7節）の確かめ。
 * 目安を報告に無い数から作らないこと、越えたときに 1 度だけ知らせること、出そろわない月で知らせないこと、
 * 権限を失った人と帳簿を使わない相談に数字を出さないこと、会社の境界を見る。
 */

import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { DECISION_NUMBERS, DEFAULT_TENANT_SETTINGS, type DecisionNumberKey, type DecisionOutcome, type DecisionReport, type TenantSettings } from '@m2office/shared';
import {
  DecisionNumbers, DecisionService, MemoryDecisionStore, NUMBER_HIDDEN, PostgresDecisionStore, checkDrafts, countStockouts, decisionNumbers, hasCrossed, decisionReportContent, decisionsBrief, decisionsDecide, decisionsFind, lookbackText,
  previousMaterials, withoutNumbers, type ChecksInput, type LlmProvider, type LlmRequest, type LlmResponse, type NumberSource, type Repository, type ToolContext,
} from '../src/index.js';
import { checksFaults, makeChecks } from '../src/decisions/checks.js';
import { inOneLine } from '../src/decisions/lookback.js';
import type { FileStore } from '../src/files/store.js';
import { dbTest } from './db.js';

const REPORT: DecisionReport = {
  verdict: '条件つきで進めてよい',
  sections: [{ heading: '進めるなら', body: '- 粗利率が 30% を下回ったら、元に戻す\n- 月の売上が 1 割減ったら見直す\n- 赤字になったらやめる' }],
};
const OUTCOME: DecisionOutcome = { id: 'o1', choice: 'go', note: '来月から 5% で', until: null, by: 'boss', at: '2027-01-10T03:00:00.000Z' };
const NUMBERS: ChecksInput['numbers'] = [
  { key: 'books.gross_rate', options: null }, { key: 'books.sales', options: null }, { key: 'books.profit', options: null },
  { key: 'inventory.usage', options: [{ id: 'i1', name: '石けん（個）' }] }, { key: 'inquiries.count', options: [{ id: '苦情', name: '苦情' }] },
];
const input = (o: Partial<ChecksInput> = {}): ChecksInput => ({ question: '値上げするか', report: REPORT, outcome: OUTCOME, fix: '', current: [], numbers: NUMBERS, today: '2027-01-10', ...o });
const RATE = { what: '粗利率', source: 'books.gross_rate', param: '', question: '', stop: { when: 'below', value: 30, basis: 'value', quote: '粗利率が 30% を下回ったら、元に戻す' } };
const SALES = { what: '売上', source: 'books.sales', stop: { when: 'below', value: 10, basis: 'change', quote: '月の売上が 1 割減ったら見直す' } };
const ASK = { what: '常連のお客様の反応', source: 'ask', question: '常連のお客様の反応はどうでしたか', stop: null };

test('確かめること: 目安は、引用した文に本当にある数だけを使う。読めないものは人に聞く', () => {
  const { checks } = checkDrafts({ checks: [
    RATE,
    { ...SALES, stop: { ...SALES.stop, quote: '月の売上が 10% 減ったら見直す' } },
    { what: '赤字', source: 'books.profit', stop: { when: 'below', value: 0, basis: 'value', quote: '赤字になったらやめる' } },
    { what: '石けんの使った量', source: 'inventory.usage', param: 'シャンプー', stop: null },
    { what: '客単価', source: 'books.unknown', stop: { when: 'below', value: 3000, basis: 'value', quote: '客単価が 3,000 円を下回ったら' } },
    { what: '6 つ目', source: 'ask' },
  ] }, input());
  assert.deepEqual(checks.map((c) => [c.what, c.source, c.stop?.value ?? null]), [
    ['粗利率', 'books.gross_rate', 30], ['売上', 'books.sales', null], ['赤字', 'books.profit', 0], ['石けんの使った量', 'ask', null], ['客単価', 'ask', null],
  ]);
  assert.equal(checks[4]!.stopText, '', '報告に無い目安は、文も残さない');
  assert.equal(checks[3]!.question, '石けんの使った量は、どうでしたか');
  // 引用はあるが、数が違う
  assert.equal(checkDrafts({ checks: [{ ...RATE, stop: { ...RATE.stop, value: 25 } }] }, input()).checks[0]!.stop, null);
  const soap = checkDrafts({ checks: [{ what: '使った量', source: 'inventory.usage', param: '石けん（個）' }, { what: '問い合わせ', source: 'inquiries.count', param: '' }] }, input()).checks;
  assert.deepEqual(soap.map((c) => [c.source, c.param]), [['inventory.usage', 'i1'], ['inquiries.count', '']]);
});

test('確かめること: 一言に書かれた見たいことが抜けていたら、わけを伝えて 1 度だけ答え直させる。名前の書き方の違いは受ける', async () => {
  const wants = input({ outcome: { ...OUTCOME, note: '石けんの使う量が減らないかを見たい' } });
  const missed = { asked: ['石けんの使う量'], checks: [{ ...RATE, for: 0 }], lookOn: '2027-04-10' };
  const good = { ...missed, checks: [{ for: 1, what: 'inventory.usage', source: '月に使った量', param: '石けん' }, { ...RATE, for: 0 }] };
  assert.match(checksFaults(missed, wants).join(), /asked の 1 番「石けんの使う量」/);
  const answers: unknown[] = [missed, good];
  const asks: string[] = [];
  const complete = async (r: LlmRequest): Promise<LlmResponse> => { asks.push(r.messages.at(-1)!.content); return { text: JSON.stringify(answers.shift()), tokensUsed: 1 }; };
  const label = DECISION_NUMBERS['inventory.usage'].label;
  good.checks[0]!.source = label;
  const made = await makeChecks({ name: 'fake', complete }, wants);
  assert.equal(asks.length, 2);
  assert.match(asks[1]!, /石けんの使う量/);
  assert.deepEqual(made.checks.map((c) => [c.what, c.source, c.param]), [[label, 'inventory.usage', 'i1'], ['粗利率', 'books.gross_rate', '']]);
  // 選べない名前・読めない数字・本文に無い引用は、わけを挙げる。合っていれば何も挙げない
  assert.deepEqual(checksFaults(good, wants), []);
  const bad = checksFaults({ checks: [{ what: 'a', source: 'inventory.usage', param: 'シャンプー' }, { what: 'b', source: 'books.unknown' }, { ...RATE, stop: { ...RATE.stop, quote: '書かれていない文' } }, { ...RATE, stop: { ...RATE.stop, value: 25 } }] }, wants);
  assert.deepEqual(bad.map((x) => /param|source|quote は|value/.exec(x)![0]), ['param', 'source', 'quote は', 'value']);
  assert.match(checksFaults({ checks: [] }, wants).join(), /checks が空です/, '一言の中の「空にする」に従わせない');
  assert.match(checksFaults({ checks: [{ what: '使った量', source: 'ask', near: 'inventory.usage', same: true }] }, wants).join(), /「inventory\.usage」で足りる/);
  assert.match(checksFaults({ asked: ['粗利率が 30% を下回ったらやめる'], checks: [{ for: 1, what: '粗利率', source: 'books.gross_rate', stop: null }] }, wants).join(), /数が書かれています/);
});

test('振り返る日: AI が決めるのは 1〜6 か月後。本人が言った時期は、そのとおりにする', () => {
  const on = (lookOn: unknown, lookSaid = false, note = '来月から') => checkDrafts({ checks: [], lookOn, lookSaid }, input({ outcome: { ...OUTCOME, note } })).lookOn;
  assert.deepEqual([on('2027-04-10'), on('2027-01-20'), on('2028-01-10'), on('2027-02-30'), on(null)], ['2027-04-10', '2027-02-10', '2027-07-10', '2027-04-10', '2027-04-10']);
  assert.equal(on('2028-01-10', true, '1 年後に振り返る'), '2028-01-10');
  assert.equal(on('2028-01-10', true, ''), '2027-07-10', '一言が無いのに、本人が言ったことにしない');
});

test('在庫切れの回数: いまの数からさかのぼって、0 になった回数を数える。場所の間の移動は数えない', () => {
  const m = (createdAt: string, delta: number, kind = 'out') => ({ createdAt, delta, kind });
  const moves = [m('2027-02-03', -5), m('2027-01-20', -4), m('2027-01-15', 4, 'in'), m('2027-01-12', -2, 'transfer'), m('2027-01-10', -6), m('2027-01-02', 6, 'in')];
  assert.equal(countStockouts(-5, moves, '2027-01-01', '2027-02-01'), 2);
});

/** 会社の数字の置き場（月ごとの値。見る権限も切り替えられる）。 */
function figures() {
  const values = new Map<string, number>([['books.gross_rate|2026-12', 33], ['books.sales|2026-12', 3_000_000], ['orders.count|2026-12', 10], ['orders.count|2027-03', 30]]);
  const state = { can: true, last: null as string | null };
  const source = (keys: DecisionNumberKey[], last: boolean): NumberSource => ({
    keys, canRead: async () => state.can, ...(last ? { lastMonth: async () => state.last } : {}),
    read: async (_w, key, _p, period) => values.get(`${key}|${period}`) ?? 'その月の帳簿がありません',
  });
  return { values, state, numbers: new DecisionNumbers([source(['books.gross_rate', 'books.sales'], true), source(['orders.count'], false)]) };
}

function setup(o: { answer?: (user: string, tier: string | undefined) => unknown; numbers?: DecisionNumbers; store?: MemoryDecisionStore } = {}) {
  const store = o.store ?? new MemoryDecisionStore();
  const told: { userId: string; title: string; body: string }[] = [];
  const settings: TenantSettings = { ...DEFAULT_TENANT_SETTINGS, decisions: { enabled: true, publicData: true } };
  const users = ['boss', 'exec'].map((id) => ({ id, roles: ['admin'], status: 'active', displayName: id === 'exec' ? '役員 太郎' : id, email: `${id}@a.example` }));
  const repo = {
    listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null,
    getTenantSettings: async () => settings, listTenantIds: async () => ['t1'], listUserGroupIds: async () => [], appendAudit: async () => undefined, getFile: async () => null,
    getUserSettings: async () => ({ notifications: { kinds: { decision: true } } }),
    createNotification: async (n: { userId: string; title: string; body: string }) => { told.push(n); },
  } as unknown as Repository;
  const asked: string[] = [];
  const answer = o.answer ?? ((user: string) => (user.includes('確かめることを選んで') ? { checks: [RATE, SALES, ASK], lookOn: '2027-04-10' } : LOOK));
  const complete = async (r: LlmRequest): Promise<LlmResponse> => {
    const user = r.messages.map((m) => m.content).join('\n');
    asked.push(user);
    return { text: JSON.stringify(await answer(user, r.tier)), tokensUsed: 1, inputTokens: 1, outputTokens: 0, model: 'gemini-x' };
  };
  const llm: LlmProvider = { name: 'fake', complete, completeStream: async (r) => complete(r) };
  const clock = { now: new Date('2027-01-10T03:00:00Z') };
  const service = new DecisionService({ store, repo, files: {} as FileStore, llmFor: async () => llm, now: () => clock.now, ...(o.numbers ? { numbers: o.numbers } : {}) });
  /** 討論の終わった相談を置く。 */
  const done = async (over: { topic?: string; books?: 'used' | 'off'; by?: string; sharedWith?: string[] } = {}): Promise<string> => {
    const s = await store.create('t1', { createdBy: over.by ?? 'boss', topic: over.topic ?? '値上げするか', turns: 1, crossCheck: false, fileIds: [], books: over.books ?? 'used', sales: 'off' });
    await store.update('t1', s.id, { status: 'done', question: over.topic ?? '値上げするか', report: REPORT, reportedAt: '2027-01-09T03:00:00Z' });
    if (over.sharedWith) await store.setShares('t1', s.id, over.sharedWith, 'boss');
    return s.id;
  };
  const at = (iso: string) => { clock.now = new Date(iso); return clock.now; };
  const follow = async (id: string) => (await service.detail(boss, id))!.follow;
  return { service, store, told, asked, settings, users, done, at, follow, clock, repo, llm };
}
const LOOK = { enough: true, gist: '粗利率は保てています', right: ['粗利率は 33% から 31% になりました'], wrong: ['売上は 999 万円に増えました'], unknown: [], others: [], next: ['もう一段上げるかを考える'] };
const boss = { tenantId: 't1', userId: 'boss' };

test('記録: 始めた人だけが 4 つから選ぶ。変えても前の記録は残る。先に延ばすときは日付が要る', async () => {
  const s = setup();
  const id = await s.done({ books: 'off', sharedWith: ['exec'] });
  await assert.rejects(s.service.decide({ ...boss, userId: 'exec' }, id, { choice: 'go' }), /見るだけ/);
  await assert.rejects(s.service.decide(boss, id, { choice: 'maybe' as never }), /どれか/);
  await assert.rejects(s.service.decide(boss, id, { choice: 'toString' as never }), /どれか/);
  for (const until of [null, '2027-01-10', '2027-02-30', '2040-01-01']) await assert.rejects(s.service.decide(boss, id, { choice: 'later', until }), /いつまで/);
  await s.service.decide(boss, id, { choice: 'later', until: '2027-02-01', note: '決算を見てから' });
  assert.deepEqual([(await s.follow(id)).state, (await s.follow(id)).lookOn], ['later', '2027-02-01']);
  s.at('2027-01-11T03:00:00Z');
  await s.service.decide(boss, id, { choice: 'drop', note: 'やめておく' });
  const f = await s.follow(id);
  assert.deepEqual([f.state, f.lookOn, f.outcomes.map((o) => o.choice)], ['dropped', '2027-07-11', ['drop', 'later']]);
  assert.deepEqual(f.viewers, ['役員 太郎']);
  const shared = (await s.service.detail({ ...boss, userId: 'exec' }, id))!;
  assert.deepEqual([shared.follow.outcomes.length, shared.follow.viewers, shared.follow.canProject], [2, [], false]);
  assert.ok(!('fromId' in shared.session));
  assert.equal((await s.service.list(boss))[0]!.choice, 'drop');
  const open = await s.store.create('t1', { createdBy: 'boss', topic: 'x', turns: 1, crossCheck: false, fileIds: [], books: 'off', sales: 'off' });
  await assert.rejects(s.service.decide(boss, open.id, { choice: 'go' }), /討論が終わって/);
});

test('確かめることを作り、決めたときの値を入れる。帳簿を使わない相談には、帳簿の数字を出さない', async () => {
  const n = figures();
  n.state.last = '2026-12';
  const s = setup({ numbers: n.numbers });
  const id = await s.done();
  await s.service.decide(boss, id, { choice: 'go', note: '来月から 5% で' });
  assert.equal((await s.follow(id)).state, 'making');
  assert.equal(await s.service.follow.make('t1', s.clock.now), 1);
  const f = await s.follow(id);
  assert.deepEqual([f.state, f.lookOn], ['watching', '2027-04-10']);
  assert.deepEqual(f.checks.map((c) => [c.what, c.baseline.value, c.baseline.period, c.stop?.value ?? null, c.due]), [
    ['粗利率', 33, '2026-12', 30, '2027-04-10'], ['売上', 3_000_000, '2026-12', 2_700_000, '2027-04-10'], ['常連のお客様の反応', null, '', null, '2027-04-10'],
  ]);
  assert.ok(s.asked.at(-1)!.includes('来月から 5% で') && s.asked.at(-1)!.includes('books.sales'));

  const off = await s.done({ books: 'off' });
  await s.service.decide(boss, off, { choice: 'conditional' });
  await s.service.follow.make('t1', s.clock.now);
  assert.ok(!s.asked.at(-1)!.includes('- books.sales') && s.asked.at(-1)!.includes('- orders.count'));
  assert.ok((await s.follow(off)).checks.every((c) => c.source === 'ask' && c.baseline.value === null));

  // 言葉で直す。前からあるものは、決めたときの値を変えない
  n.values.set('books.gross_rate|2027-01', 20);
  n.state.last = '2027-01';
  s.at('2027-02-10T03:00:00Z');
  await s.service.fixChecks(boss, id, '客単価も見て');
  await s.service.follow.make('t1', s.clock.now);
  const g = await s.follow(id);
  assert.equal(g.checks[0]!.id, f.checks[0]!.id);
  assert.deepEqual([g.checks[0]!.baseline.value, g.lookOn], [33, '2027-04-10']);
  assert.match(s.asked.at(-1)!, /客単価も見て[\s\S]*いまの確かめること/);
});

test('確かめることを作れなければ、3 回で諦めて理由を出す。作っている間に決め直したら、古いものを書かない', async () => {
  const bad = setup({ answer: () => { throw new Error('窓口に届きません'); } });
  const id = await bad.done();
  await bad.service.decide(boss, id, { choice: 'go' });
  for (const min of [0, 1, 6, 12]) await bad.service.follow.make('t1', new Date(bad.clock.now.getTime() + min * 60_000));
  const calls = bad.asked.length;
  await bad.service.follow.make('t1', new Date(bad.clock.now.getTime() + 60 * 60_000));
  assert.equal(bad.asked.length, calls);
  const f = await bad.follow(id);
  assert.deepEqual([f.state, f.lookOn], ['watching', '2027-04-10']);
  assert.match(f.problem, /窓口に届きません/);

  let during: (() => Promise<unknown>) | null = null;
  const s = setup({ answer: async () => { await during?.(); return { checks: [ASK], lookOn: '2027-04-10' }; } });
  const b = await s.done();
  await s.service.decide(boss, b, { choice: 'go' });
  during = () => s.service.decide(boss, b, { choice: 'drop' });
  assert.equal(await s.service.follow.make('t1', s.clock.now), 0);
  assert.deepEqual([(await s.follow(b)).state, (await s.follow(b)).checks], ['dropped', []]);
});

/** 進めると記録し、確かめることを作り終えた相談。 */
async function watching() {
  const n = figures();
  n.state.last = '2026-12';
  const s = setup({ numbers: n.numbers });
  const id = await s.done();
  await s.service.decide(boss, id, { choice: 'go', note: '来月から 5% で' });
  await s.service.follow.make('t1', s.clock.now);
  s.told.length = 0;
  return { ...s, n, id };
}

test('「3 か月続けて」の目安: 続いた月がそろうまで、越えたと言わない。月数を引用から確かめられなければ、数にしない', () => {
  const v = (period: string, value: number | null) => ({ period, value });
  const stop = { when: 'below' as const, value: 30, months: 3 };
  assert.equal(hasCrossed([v('2027-02', 29), v('2027-01', 28)], stop, '2026-12'), false);
  assert.equal(hasCrossed([v('2027-01', 28), v('2027-03', 25), v('2027-02', 29)], stop, '2026-12'), true);
  assert.equal(hasCrossed([v('2027-03', 25), v('2027-02', 29), v('2027-01', 28)], stop, '2027-01'), false, '決める前の月は数えない');
  assert.equal(hasCrossed([v('2027-04', 25), v('2027-02', 29), v('2027-01', 28)], stop, '2026-12'), false, '読めていない月がある');
  assert.equal(hasCrossed([v('2027-03', 25), v('2027-02', null), v('2027-01', 28)], stop, '2026-12'), false);
  assert.equal(hasCrossed([v('2027-03', 31), v('2027-02', 29)], { ...stop, months: 1 }, '2026-12'), false);
  const read = (quote: string, months: unknown) => checkDrafts({ checks: [{ ...RATE, stop: { ...RATE.stop, quote, months } }] }, { ...input(), report: { verdict: '', sections: [{ heading: '', body: quote }] } }).checks[0]!;
  const run = '3 か月続けて粗利率が 30% を下回ったら、見直す';
  assert.deepEqual(read(run, 3).stop, { when: 'below', value: 30, months: 3, basis: 'value' });
  assert.deepEqual([read(run, 1).stop, read(run, undefined).stop, read(run, 1).stopText], [null, null, run]);
  assert.equal(read('粗利率が 30% を下回ったら、見直す', 3).stop, null);
  assert.equal(read('粗利率が 30% を下回る月が続くなら、見直す', 2).stop?.months, 2);
  assert.equal(read('粗利率が 30% を下回ったら、続けるのをやめる', 1).stop?.months, 1);
  // 向きが引用と逆なら、数にしない（越えていないのに知らせてしまわないように）
  assert.equal(read('粗利率が 30% を超えたら、広げる', 1).stop, null);
  assert.equal(read('粗利率が 30% を超えていなければ、見直す', 1).stop?.when, 'below');
  assert.equal(read('仕事が増えても、粗利率が 30% を下回ったら見直す', 1).stop?.when, 'below');
});

test('目安の見張り: 月が出そろってから見て、越えた日に 1 度だけ知らせる。戻ってまた越えたら、もう一度知らせる', async () => {
  const s = await watching();
  const patrol = (iso: string) => s.service.follow.patrol('t1', s.at(iso));
  s.n.values.set('books.gross_rate|2027-01', 25);
  assert.equal((await patrol('2027-01-20T03:00:00Z')).crossed, 0, '1 月は、まだ締めていない');
  assert.equal((await s.follow(s.id)).checks[0]!.values[0]!.period, '2026-12');
  s.n.state.last = '2027-01';
  assert.equal((await patrol('2027-02-05T22:00:00Z')).crossed, 0, '朝の 8 時より前は知らせない');
  assert.equal((await patrol('2027-02-06T03:00:00Z')).crossed, 1);
  assert.equal(s.told.length, 1);
  assert.equal(s.told[0]!.title, 'やめる目安を越えました');
  assert.ok(s.told[0]!.body.includes('粗利率') && !/25|30%/.test(s.told[0]!.body), '知らせに数字を書かない');
  assert.equal((await patrol('2027-02-07T03:00:00Z')).crossed, 0, '週に 1 回だけ読む');
  assert.equal((await patrol('2027-02-14T03:00:00Z')).crossed, 0, '同じ月で、もう一度知らせない');
  s.n.values.set('books.gross_rate|2027-02', 32);
  s.n.state.last = '2027-02';
  assert.equal((await patrol('2027-03-05T03:00:00Z')).crossed, 0);
  assert.equal((await s.follow(s.id)).checks[0]!.crossed, false);
  s.n.values.set('books.gross_rate|2027-03', 29);
  s.n.state.last = '2027-03';
  assert.equal((await patrol('2027-04-05T03:00:00Z')).crossed, 1);
  assert.deepEqual((await s.follow(s.id)).checks[0]!.values.map((v) => [v.period, v.value]), [['2027-03', 29], ['2027-02', 32], ['2027-01', 25], ['2026-12', 33]]);
  const b = await s.service.brief(boss, s.clock.now);
  assert.deepEqual(b.crossed.map((x) => x.what), ['粗利率']);
  assert.equal((await s.service.brief(boss, new Date(s.clock.now.getTime() + 86_400_000))).crossed.length, 0);
});

test('見張り: 見る権限を失ったら数字を読まない。会社を離れた・切った・ごみ箱に入れたら、何もしない', async () => {
  const s = await watching();
  s.n.values.set('books.gross_rate|2027-01', 25);
  s.n.state.last = '2027-01';
  s.n.state.can = false;
  const patrol = (iso: string) => s.service.follow.patrol('t1', s.at(iso));
  assert.equal((await patrol('2027-02-06T03:00:00Z')).crossed, 0);
  const v = (await s.follow(s.id)).checks[0]!.values[0]!;
  assert.deepEqual([v.value, v.missing], [null, NUMBER_HIDDEN]);
  s.n.state.can = true;
  s.users[0]!.status = 'suspended';
  assert.equal((await patrol('2027-05-20T03:00:00Z')).crossed, 0);
  s.users[0]!.status = 'active';
  s.settings.decisions = { enabled: false } as never;
  assert.equal((await patrol('2027-05-20T03:00:00Z')).crossed, 0);
  s.settings.decisions = { enabled: true } as never;
  await s.store.trash('t1', s.id);
  assert.deepEqual(await patrol('2027-05-20T03:00:00Z'), { crossed: 0, lookbacks: 0, asked: 0, later: 0 });
});

test('振り返り: 日が来たら本人に 1 度だけ聞き、答えを入れて書く。表はプログラムが作り、表に無い数字には印を付ける', async () => {
  const s = await watching();
  s.n.values.set('books.gross_rate|2027-03', 31).set('books.sales|2027-03', 2_900_000);
  s.n.state.last = '2027-03';
  const patrol = (iso: string) => s.service.follow.patrol('t1', s.at(iso));
  assert.deepEqual(await patrol('2027-04-10T03:00:00Z'), { crossed: 0, lookbacks: 0, asked: 1, later: 0 });
  assert.match(s.told[0]!.body, /常連のお客様の反応はどうでしたか/);
  assert.deepEqual(await patrol('2027-04-11T03:00:00Z'), { crossed: 0, lookbacks: 0, asked: 0, later: 0 }, '催促しない');
  await s.service.answerCheck(boss, s.id, '', '変わらず来てくださっている');
  assert.equal((await patrol('2027-04-11T04:00:00Z')).lookbacks, 1);
  const f = await s.follow(s.id);
  assert.equal(f.state, 'done');
  const l = f.lookbacks[0]!;
  assert.deepEqual(l.table.map((r) => [r.what, r.before, r.now, r.crossed, r.text]), [
    ['粗利率', 33, 31, false, ''], ['売上', 3_000_000, 2_900_000, false, ''], ['常連のお客様の反応', null, null, false, '変わらず来てくださっている'],
  ]);
  assert.deepEqual(l.sections.map((x) => [x.heading, x.unverified?.length ?? 0]), [['合っていたこと', 0], ['違っていたこと', 1], ['これから考えること', 0]]);
  assert.match(s.asked.at(-1)!, /受注の件数: 10 件（2026 年 12 月）→ 30 件（2027 年 3 月）/, '同じ時期に大きく動いた、ほかの数字');
  assert.equal(s.told.at(-1)!.title, '決めたことの振り返りが届きました');
  assert.deepEqual((await s.service.brief(boss, s.clock.now)).lookbacks.map((x) => x.title), ['値上げするか']);
  assert.deepEqual(await patrol('2027-04-20T03:00:00Z'), { crossed: 0, lookbacks: 0, asked: 0, later: 0 });
  const body = decisionReportContent((await s.service.detail(boss, s.id))!, false) as { body: string };
  assert.ok(body.body.includes('## 決めたこと') && body.body.includes('| 粗利率 | 33%（2026 年 12 月） | 30% を下回ったら | 31%（2027 年 3 月） |') && body.body.includes('## 振り返り（2027 年 4 月 11 日）'));
});

test('振り返り: 答えが 1 週間無ければ「分からなかった」で書く。まだ言えなければ 1 度だけ延ばし、次は必ず終える', async () => {
  const n = figures();
  n.state.last = '2026-12';
  const s = setup({ numbers: n.numbers, answer: (user) => (user.includes('確かめることを選んで') ? { checks: [RATE, ASK], lookOn: '2027-04-10' } : { ...LOOK, enough: false, reason: '値上げから日が浅い', delayMonths: 2 }) });
  const id = await s.done();
  await s.service.decide(boss, id, { choice: 'go' });
  await s.service.follow.make('t1', s.clock.now);
  n.values.set('books.gross_rate|2027-03', 31);
  n.state.last = '2027-03';
  const patrol = (iso: string) => s.service.follow.patrol('t1', s.at(iso));
  await patrol('2027-04-10T03:00:00Z');
  assert.equal((await patrol('2027-04-17T03:00:00Z')).lookbacks, 0);
  let f = await s.follow(id);
  assert.deepEqual([f.state, f.lookOn, f.delayed], ['watching', '2027-06-17', '値上げから日が浅い']);
  assert.equal((await patrol('2027-06-17T03:00:00Z')).lookbacks, 1);
  f = await s.follow(id);
  assert.equal(f.lookbacks[0]!.table[1]!.text, '分からなかった');
  assert.equal(s.told.filter((x) => x.title.includes('その後')).length, 1);
  await assert.rejects(s.service.stopLookback(boss, id), /予定はありません/);
});

test('振り返りを何度も書けなければ、表だけで終える。止めた・決め直した相談には書かない', async () => {
  const n = figures();
  n.state.last = '2026-12';
  let during: (() => Promise<unknown>) | null = null;
  const s = setup({ numbers: n.numbers, answer: async (user) => { if (user.includes('確かめることを選んで')) return { checks: [RATE], lookOn: '2027-04-10' }; await during?.(); throw new Error('窓口に届きません'); } });
  const id = await s.done();
  await s.service.decide(boss, id, { choice: 'go' });
  await s.service.follow.make('t1', s.clock.now);
  n.values.set('books.gross_rate|2027-03', 31);
  n.state.last = '2027-03';
  for (let i = 0; i < 5; i++) await s.service.follow.patrol('t1', s.at(`2027-04-${10 + i}T03:00:00Z`));
  const f = await s.follow(id);
  assert.deepEqual([f.state, f.lookbacks[0]!.table[0]!.now, f.lookbacks[0]!.sections.length], ['done', 31, 0]);
  assert.match(f.problem, /窓口に届きません/);
  const b = await s.done({ topic: '別' });
  await s.service.decide(boss, b, { choice: 'go' });
  await s.service.follow.make('t1', s.clock.now);
  await s.service.setLookOn(boss, b, '2027-04-20');
  await s.service.stopLookback(boss, b);
  assert.equal((await s.service.follow.patrol('t1', s.at('2027-04-21T03:00:00Z'))).lookbacks, 0);
  assert.equal((await s.follow(b)).state, 'stopped');
});

test('見送ったもの: 半年後に前提を見て、変わったときだけ知らせる。先に延ばしたものは、その日に 1 度知らせる', async () => {
  for (const changed of [false, true]) {
    const n = figures();
    n.state.last = '2027-06';
    n.values.set('books.gross_rate|2027-06', 45);
    const s = setup({ numbers: n.numbers, answer: (user) => (user.includes('確かめることを選んで') ? { checks: [RATE, ASK] } : { changed, gist: '粗利率が 45% になりました', changedPoints: ['粗利率が上がった'], same: [], unknown: [], next: [] }) });
    const id = await s.done();
    await s.service.decide(boss, id, { choice: 'drop' });
    assert.equal((await s.service.follow.patrol('t1', s.at('2027-07-10T03:00:00Z'))).lookbacks, 1);
    const l = (await s.follow(id)).lookbacks[0]!;
    assert.deepEqual([l.kind, l.changed, l.table.map((r) => [r.before, r.now])], ['premise', changed, [[33, 45]]]);
    assert.deepEqual(s.told.map((x) => x.title), changed ? ['見送った理由の前提が変わりました'] : []);
    assert.equal((await s.service.brief(boss, s.clock.now)).lookbacks.length, changed ? 1 : 0);
  }
  const s = setup();
  const id = await s.done();
  await s.service.decide(boss, id, { choice: 'later', until: '2027-02-01' });
  assert.equal((await s.service.follow.patrol('t1', s.at('2027-01-31T03:00:00Z'))).later, 0);
  assert.equal((await s.service.follow.patrol('t1', s.at('2027-02-01T03:00:00Z'))).later, 1);
  assert.equal((await s.service.follow.patrol('t1', s.at('2027-02-02T03:00:00Z'))).later, 0);
  assert.equal(s.told.length, 1);
});

test('振り返りの文: まとめに表に無い数字があれば出さない。中身が空なら失敗にする', () => {
  const i = { kind: 'result' as const, question: 'q', report: REPORT, outcome: OUTCOME, table: [], others: [], today: '2027-04-10', last: false };
  assert.equal(lookbackText({ ...LOOK, gist: '売上が 700 万円増えました' }, i).gist, '');
  assert.throws(() => lookbackText({ enough: true }, i), /空/);
});

test('ブリーフ: まだ決めていない相談は、報告から 1 週間たったときに 1 度だけ載せる', async () => {
  const s = setup();
  const id = await s.done();
  const decided = await s.done({ topic: '決めたもの' });
  await s.service.decide(boss, decided, { choice: 'drop' });
  const ctx = { ...boss, decisions: { service: s.service, access: async () => ({ enabled: true, publicData: true }) } } as unknown as ToolContext;
  const und = async (iso: string) => { s.at(iso); return ((await decisionsBrief.invoke({}, ctx)) as { undecided: { path: string }[] }).undecided.map((x) => x.path); };
  assert.deepEqual(await und('2027-01-14T00:00:00Z'), []);
  assert.deepEqual(await und('2027-01-17T00:00:00Z'), [`/decisions/${id}`]);
  assert.deepEqual(await und('2027-01-18T00:00:00Z'), []);
});

test('秘書: どの相談か決めきれなければ記録せず候補を返す。記録した中身と、決めたこと・振り返りを返す', async () => {
  const s = setup();
  const ctx = { ...boss, decisions: { service: s.service, access: async () => ({ enabled: true, publicData: true }) } } as unknown as ToolContext;
  const call = (args: Record<string, unknown>) => decisionsDecide.invoke(args, ctx) as Promise<{ ok: boolean; reason?: string; candidates?: unknown[]; done?: string[]; decided?: string; checks?: { id: string }[] }>;
  assert.match((await call({ choice: 'go' })).reason!, /ありません/);
  const a = await s.done();
  await s.done({ topic: '出店するか' });
  const other = await s.done({ topic: '社員の相談', by: 'exec', sharedWith: ['boss'] });
  assert.equal((await call({ note: 'x' })).ok, false);
  const many = await call({ choice: 'go' });
  assert.deepEqual([many.ok, many.candidates!.length], [false, 2]);
  assert.equal((await call({ choice: 'go', id: other })).ok, false, '共有された相談には記録しない');
  assert.ok((await s.follow(a)).outcomes.length === 0);
  const r = await call({ choice: 'go', query: '値上げ', note: '5% で' });
  assert.match(r.done![0]!, /進める — 2027 年 1 月 10 日/);
  await s.service.follow.make('t1', s.clock.now);
  const found = await decisionsFind.invoke({ query: '値上げ' }, ctx) as { decided: string; checks: { id: string; question?: string }[]; lookOn: string };
  assert.deepEqual([found.decided, found.lookOn], ['進める — 2027 年 1 月 10 日', '2027-04-10']);
  const ask = found.checks.find((c) => c.question?.startsWith('常連'))!;
  assert.deepEqual((await call({ query: '値上げ', checkId: ask.id, answer: '好評' })).done, ['「常連のお客様の反応」への答えを残しました']);
  await call({ query: '値上げ', stopLookback: true });
  assert.equal((await s.follow(a)).state, 'stopped');
});

test('前の判断: 本人の近い相談だけを材料にし、帳簿を使わない相談には数字を外して入れる。もう一度の相談は、もとの報告も入れる', async () => {
  let ids: unknown = [1, 9];
  const s = setup({ answer: () => ({ ids }) });
  const a = await s.done();
  await s.done({ topic: '役員だけの相談', by: 'exec', sharedWith: ['boss'] });
  await s.service.decide(boss, a, { choice: 'go', note: '5% 上げる。常連には先に伝える。' });
  await s.store.follow.addLookback('t1', a, { on: '2027-04-10', kind: 'result', gist: '粗利率は 31% でした', table: [], sections: [{ heading: '合っていたこと', body: '- 客は離れなかった。\n- 粗利率は 31% になった。' }], changed: true }, s.clock.now);
  const now = await s.store.create('t1', { createdBy: 'boss', topic: 'もう一段の値上げ', turns: 1, crossCheck: false, fileIds: [], books: 'off', sales: 'off' });
  const get = (books: boolean, fromId?: string) => previousMaterials(s.store, s.llm, 't1', { ...now, fromId: fromId ?? null } as typeof now, 'もう一段の値上げをするか', { books, sales: false });
  const [m, ...rest] = await get(true);
  assert.equal(rest.length, 0);
  assert.ok(m!.kind === 'previous' && m!.summary.includes('31%') && m!.summary.includes('5% 上げる'));
  assert.ok(!s.asked.at(-1)!.includes('役員だけの相談'));
  const [hidden] = await get(false);
  assert.ok(!/\d+%|\d+ 円/.test(hidden!.summary) && hidden!.summary.includes('常連には先に伝える') && hidden!.summary.includes('客は離れなかった'));
  ids = [];
  assert.equal((await get(true)).length, 0);
  const [again] = await get(true, a);
  assert.match(again!.summary, /前の報告:[\s\S]*粗利率が 30% を下回ったら/);
  assert.equal(withoutNumbers('売上は三百万円です。客は減りません。'), '客は減りません。');
  await assert.rejects(s.service.start({ ...boss, userId: 'exec' }, { topic: 'x', fromId: a }), /見つかりません|始めた人/);
});

test('同じ時期のほかの判断: この相談を見る人が見られないものは入れない', async () => {
  const s = setup();
  const a = await s.done({ books: 'off', sharedWith: ['exec'] });
  await s.service.decide(boss, a, { choice: 'go' });
  await s.service.follow.make('t1', s.clock.now);
  s.at('2027-02-01T03:00:00Z');
  for (const [topic, sharedWith] of [['人には言えない相談', []], ['二人で見る相談', ['exec']]] as const) await s.service.decide(boss, await s.done({ topic, books: 'off', sharedWith: [...sharedWith] }), { choice: 'drop' });
  await s.service.follow.patrol('t1', s.at('2027-04-10T03:00:00Z'));
  await s.service.follow.patrol('t1', s.at('2027-04-18T03:00:00Z'));
  const ask = s.asked.at(-1)!;
  assert.ok(ask.includes('「二人で見る相談」を「見送る」と決めた') && !ask.includes('人には言えない相談'));
});

test('プロジェクトにする: 進めると決めた相談だけ。報告の「進めるなら」と一言を渡し、2 度は作らない', async () => {
  const asked: string[] = [];
  const base = setup();
  let can = true;
  const service = new DecisionService({
    store: base.store, repo: base.repo, files: {} as FileStore, llmFor: async () => base.llm,
    projects: { can: async () => can, plan: async (_w, request) => { asked.push(request); return { projectId: 'p1' }; } },
  });
  const id = await base.done();
  await assert.rejects(service.makeProject(boss, id), /記録した相談だけ/);
  await service.decide(boss, id, { choice: 'conditional', note: '常連には先に伝える' });
  assert.equal((await service.detail(boss, id))!.follow.canProject, true);
  assert.deepEqual([await service.makeProject(boss, id), await service.makeProject(boss, id)], [{ projectId: 'p1' }, { projectId: 'p1' }]);
  assert.equal(asked.length, 1);
  assert.ok(asked[0]!.includes('条件をつけて進めると決めた') && asked[0]!.includes('常連には先に伝える') && asked[0]!.includes('粗利率が 30% を下回ったら'));
  can = false;
  const other = await base.done({ topic: '別' });
  await service.decide(boss, other, { choice: 'go' });
  await assert.rejects(service.makeProject(boss, other), /使えません/);
});

test('数字の出どころ: 終わった月の会社全体の数だけを読む。少なすぎる・額が分からないときは、理由を返す', async () => {
  const yes = async () => ({});
  const closed = [...Array.from({ length: 4 }, () => ({ month: '2026-12', won: true, amount: 100_000 as number | null })), { month: '2026-11', won: false, amount: null }];
  const figs = (month: string) => ({ figures: { analytics: month === '2026-12' ? { users: { value: 120 }, inquiries: { value: 3 } } : null } });
  const n = decisionNumbers({
    books: () => ({ canView: async () => true, months: async () => [{ month: '2026-11', sales: 1_000_000, gross: 400_000, operating: -50_000, cash: 2_000_000, fixed: 450_000 }] }),
    orders: () => ({ access: yes, list: async () => [{ orderedOn: '2026-12-01', createdAt: '2026-12-01T00:00:00Z', total: 5000, cancelled: false }, { orderedOn: null, createdAt: '2026-11-30T15:30:00Z', total: 700, cancelled: false }, { orderedOn: '2026-12-02', createdAt: '2026-12-02T00:00:00Z', total: 9000, cancelled: true }] }),
    crm: () => ({ access: yes, closed: async () => closed, satisfaction: async () => null }),
    inquiries: () => ({ access: yes, facets: async () => ({ categories: ['苦情', '質問'] }), monthRows: async (_t, from, to) => { assert.deepEqual([from, to], ['2026-11-30T15:00:00.000Z', '2026-12-31T15:00:00.000Z']); return [{ category: '苦情' }, { category: '質問' }]; } }),
    inventory: () => ({ access: yes, listItems: async () => [], usageByItem: async () => new Map(), listStock: async () => [], listMoves: async () => [] }),
    members: () => ({ access: async () => null, memberCount: async () => 5, visitCount: async () => 9 }),
    web: () => ({ access: yes, get: async (_t, m) => figs(m), latest: async () => ({ month: '2026-12' }) }),
    projects: () => ({ access: yes, list: async () => [{ project: { id: 'p1', name: '出店' } }], detail: async () => ({ shortBy: 3, alerts: [{ taskId: 'a' }, { taskId: 'a' }, { taskId: 'b' }] }) }),
  });
  const all = { books: true, sales: true };
  const read = async (key: DecisionNumberKey, param = '', at?: string) => { const r = await n.read(boss, key, param, all, new Date('2027-01-10T03:00:00Z'), at); return [r.period, r.value ?? r.missing]; };
  assert.deepEqual(await read('books.gross_rate'), ['2026-11', 40]);
  assert.deepEqual(await read('books.profit', '', '2026-12'), ['2026-12', 'その月は、まだ出そろっていません']);
  assert.deepEqual([await read('orders.count'), await read('orders.amount')], [['2026-12', 2], ['2026-12', 5700]]);
  assert.deepEqual([await read('crm.won_amount'), await read('crm.win_rate')], [['2026-12', 400_000], ['2026-12', 80]]);
  closed.pop();
  closed.push({ month: '2026-12', won: true, amount: null });
  assert.match(String((await read('crm.won_amount'))[1]), /額の分からない商談が 1 件/);
  closed.length = 3;
  assert.match(String((await read('crm.win_rate'))[1]), /少なく/);
  assert.match(String((await read('crm.satisfaction'))[1]), /少なく/);
  assert.deepEqual([await read('inquiries.count'), await read('inquiries.count', '質問'), await read('inquiries.complaints')].map((x) => x[1]), [2, 1, 1]);
  assert.deepEqual([await read('web.users'), await read('web.users', '', '2026-10')].map((x) => x[1]), [120, 'その月のアクセスの数字がありません']);
  assert.deepEqual([await read('projects.short_days', 'p1'), await read('projects.late_tasks', 'p1')], [['2027-01-10', 3], ['2027-01-10', 2]]);
  assert.deepEqual((await read('members.count'))[1], NUMBER_HIDDEN);
  const keys = (await n.available(boss, { books: false, sales: false })).map((x) => x.key);
  assert.ok(!keys.some((k) => /^(books|crm|members|inventory)\./.test(k)) && keys.includes('projects.late_tasks'), '使わない相談・使えない機能・選べる品目の無いものは出さない');
});

test('空白や漢数字が長く続く文でも、処理が遅くならない', () => {
  const started = Date.now();
  assert.equal(inOneLine(`a${' '.repeat(200_000)}b`).length, 200_002);
  assert.equal(inOneLine('一 \n\n  二\n'), '一 二');
  assert.equal(withoutNumbers('千'.repeat(200_000)).length, 200_000);
  assert.ok(Date.now() - started < 3000);
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 決めたこと・確かめること・値・振り返りを残す。ほかの会社からは見えず、相談と一緒に消える', { url: OWNER, migration: 303, ready: (c) => c.query('select id from decision_lookbacks limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const [t, u] = [1, 2].map(() => `t-dcf-${randomUUID().slice(0, 8)}`) as [string, string];
  const store = new PostgresDecisionStore(APP);
  try {
    for (const x of [t, u]) await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [x]);
    const first = await store.create(t, { createdBy: 'a', topic: '前', turns: 1, crossCheck: false, fileIds: [], books: 'off', sales: 'off' });
    const s = await store.create(t, { createdBy: 'a', topic: 'x', turns: 1, crossCheck: false, fileIds: [], books: 'off', sales: 'off', fromId: first.id });
    assert.equal((await store.get(t, s.id))!.fromId, first.id);
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
    await store.update(t, s.id, { status: 'done', report: REPORT, reportedAt: ago(8).toISOString() });
    const undecided = (id: string, user = 'a') => store.follow.forBrief(id, user, now, ago(7)).then((b) => b.undecided.map((x) => x.sessionId));
    assert.deepEqual([await undecided(u), await undecided(t, 'b'), await undecided(t)], [[], [], [s.id]]);
    const rev = (await store.get(t, s.id))!.rev;
    await store.follow.addOutcome(t, s.id, { choice: 'later', note: '', until: '2027-02-01', by: 'a', at: now.toISOString() });
    await store.follow.addOutcome(t, s.id, { choice: 'go', note: 'する', until: null, by: 'a', at: new Date(now.getTime() + 1000).toISOString() });
    assert.ok((await store.get(t, s.id))!.rev > rev);
    assert.equal((await store.list(t, 'a', { limit: 10 })).find((x) => x.id === s.id)!.choice, 'go');
    await store.follow.set(t, s.id, { state: 'watching', lookOn: '2027-04-10', tries: 2 });
    const check = { id: `dcc-${randomUUID()}`, what: '粗利率', source: 'books.gross_rate' as const, param: '', paramName: '', unit: '%' as const, baseline: { period: '2026-12', value: 33.25, missing: '' }, stop: { when: 'below' as const, value: 30, months: 3 }, stopText: '30%', due: '2027-04-10', crossed: false, question: '', answer: null, values: [] };
    const gone = { ...check, id: `dcc-${randomUUID()}`, source: 'ask' as const, unit: '' as const, stop: null, baseline: { period: '', value: null, missing: '' } };
    await store.follow.replaceChecks(t, s.id, [check, gone]);
    const v = { period: '2027-01', value: 29, missing: '', crossed: true, readAt: now.toISOString() };
    await store.follow.addValue(t, check.id, { ...v, value: 28 });
    await store.follow.addValue(t, check.id, v);
    await store.follow.setCheck(t, check.id, { crossed: true, crossedAt: now.toISOString() });
    await store.follow.replaceChecks(t, s.id, [{ ...check, crossed: true, what: '粗利の率' }]);
    await store.follow.addLookback(t, s.id, { on: '2027-04-10', kind: 'result', gist: 'g', table: [], sections: [{ heading: 'h', body: 'b' }], changed: true }, now);
    const f = (await store.follow.get(t, s.id))!;
    assert.deepEqual([f.state, f.lookOn, f.tries, f.outcomes.map((o) => [o.choice, o.until]), f.lookbacks[0]!.on, f.lookbacks[0]!.sections[0]!.body], ['watching', '2027-04-10', 2, [['go', null], ['later', '2027-02-01']], '2027-04-10', 'b']);
    assert.deepEqual(f.checks, [{ ...check, crossed: true, what: '粗利の率', values: [v] }]);
    assert.equal(await store.follow.get(u, s.id), null);
    assert.deepEqual([(await store.follow.active(u, ['watching'])).length, (await store.follow.active(t, ['watching'])).length], [0, 1]);
    await store.follow.setCheck(u, check.id, { answer: 'ほかの会社から' });
    assert.equal((await store.follow.get(t, s.id))!.checks[0]!.answer, null);
    const brief = await store.follow.forBrief(t, 'a', now, now);
    assert.deepEqual([brief.crossed.length, brief.lookbacks.length, brief.undecided.length], [1, 1, 0]);
    const next = await store.follow.forBrief(t, 'a', new Date(now.getTime() + 86_400_000), now);
    assert.deepEqual([next.crossed.length, next.lookbacks.length], [0, 0]);
    await owner.query('delete from decision_sessions where id = $1', [s.id]);
    const left = await owner.query('select (select count(*) from decision_outcomes where tenant_id = $1) + (select count(*) from decision_checks where tenant_id = $1) + (select count(*) from decision_check_values where tenant_id = $1) + (select count(*) from decision_lookbacks where tenant_id = $1) as n', [t]);
    assert.equal(Number(left.rows[0].n), 0);
  } finally {
    await owner.query('DELETE FROM tenants WHERE id = any($1)', [[t, u]]);
    await owner.end();
    await (store as unknown as { pool: pg.Pool }).pool.end?.();
  }
});
