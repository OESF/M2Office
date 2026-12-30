/**
 * @file 意思決定支援の視点の役（仕様書 第43.20.8節）の確かめ。話す番と回数、どちらの立場にも数えないこと、深掘りと報告への渡し方、
 * 足すことが無いとき、ワーカーが途中で止まったときの続き、突き合わせ、置き場を見る。
 */

import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { decisionSpeaker, type DecisionClaim, type DecisionTurn } from '@m2office/shared';
import { DecisionEngine, LENS_NOTHING, MemoryDecisionStore, PostgresDecisionStore, parseSpeech, roleSystem, type LlmProvider, type LlmRequest, type StoredDecision } from '../src/index.js';
import { dbTest } from './db.js';

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

/** 視点の役の答え。 */
const SAY: Record<string, string> = {
  お客様: '【視1-1｜新しい論点｜論点 予約の電話｜根拠 推測】\n電話に出られない。\n【視1-2｜新しい論点｜論点 客離れ｜根拠 材料 1】\n遠くの人が先に離れる。\n要旨:\n視1-1: 電話に出られない\n視1-2: 遠くの人が先に離れる',
  現場: LENS_NOTHING,
};

/** 決まった答えを返す推論。話し手ごとの頼みを `calls` に残す。 */
function fake(o: { picks?: string; broken?: boolean; dig?: string } = {}) {
  const calls: { who: string; ask: string }[] = [];
  const answer = (req: LlmRequest): string => {
    const system = req.messages[0]!.content;
    const ask = req.messages.map((m) => m.content).join('\n');
    const lens = /\*\*(.+?)の視点\*\*/.exec(system)?.[1];
    if (lens) { calls.push({ who: `視点:${lens}`, ask }); return o.broken ? '見出しの無い文' : SAY[lens]!; }
    const p = /主張の番号は ([AB])(\d+)-1/.exec(ask);
    if (p) {
      calls.push({ who: `${p[1]}${p[2]}`, ask });
      const issue = /論点「(.+?)」だけについて/.exec(ask)?.[1];
      return `【${p[1]}${p[2]}-1｜新しい論点｜論点 ${issue ?? '客離れ'}｜根拠 材料 ${p[2]}】\n本文。\n要旨:\n${p[1]}${p[2]}-1: 要旨`;
    }
    if (ask.includes('"lenses"')) { calls.push({ who: '選ぶ', ask }); return o.picks ?? '{"lenses": [{"name": "お客様", "why": "電話"}, {"name": "現場", "why": "手間"}, {"name": "お客様", "why": "重なり"}]}'; }
    if (ask.includes('"digs"')) { calls.push({ who: '深掘り選び', ask }); return `{"digs": [{"issue": "${o.dig ?? '予約の電話'}", "question": "出られない回は増えるか"}]}`; }
    if (ask.includes('経営者への報告')) { calls.push({ who: '報告', ask }); return '## 見立て\n条件つきで進めてよい'; }
    if (ask.includes('いまの区切り')) {
      calls.push({ who: 'まとめ', ask });
      return JSON.stringify({ claims: [{ code: '視1-1', state: 'unanswered', reason: 'x' }], issues: [{ issue: '客離れ', lean: 'even' }, { issue: '予約の電話', lean: 'con', changedBy: '視1-1' }], note: 'まとめ' });
    }
    return '{}';
  };
  const complete: LlmProvider['complete'] = async (req) => ({ text: answer(req), tokensUsed: 1, model: 'fake' });
  return { calls, llm: { name: 'fake', complete, async completeStream(req, onText) { const r = await complete(req); onText(r.text); return r; } } as LlmProvider };
}

async function start(o: { turns: number; crossCheck?: boolean; llm: LlmProvider; lenses?: boolean }) {
  const store = new MemoryDecisionStore();
  const s = await store.create('t1', { createdBy: 'boss', topic: '延長', turns: o.turns, crossCheck: o.crossCheck ?? false, fileIds: [], books: 'off', sales: 'off' });
  await store.update('t1', s.id, { question: '夕方の営業を延ばすか', viewpoints: ['客離れ'], status: 'debating' });
  await store.addMaterials('t1', s.id, [{ no: 1, kind: 'data', title: '客数', source: 'x', summary: '月 400 人', ok: true }]);
  const engine = new DecisionEngine({ store, llmFor: async () => o.llm, gather: async () => ({ materials: [], missing: [] }), flushMs: 0, ...(o.lenses === undefined ? {} : { lenses: o.lenses }) });
  return { store, id: s.id, engine, get: () => store.get('t1', s.id) as Promise<StoredDecision>, turns: () => store.turns('t1', s.id), claims: () => store.claims('t1', s.id) };
}

test('視点の役は本討論の後・深掘りの前に 1 人 1 回だけ話し、ターン数に数えない。深掘りと報告に渡る', async () => {
  const { llm, calls } = fake();
  const s = await start({ turns: 5, llm });
  await s.engine.run('t1', s.id);
  assert.equal((await s.get()).status, 'done');
  assert.deepEqual(calls.map((c) => c.who), ['A1', 'B1', 'A2', 'B2', 'A3', 'B3', 'まとめ', 'A4', 'B4', 'まとめ', '選ぶ', '視点:お客様', '視点:現場', '深掘り選び', 'A5', 'B5', 'まとめ', 'まとめ', '報告']);
  const turns = await s.turns();
  const lens = turns.filter((t) => t.role === 'lens');
  assert.deepEqual(lens.map((t) => [t.stage, t.issue, t.turn, t.done]), [['lens', 'お客様', 4, true], ['lens', '現場', 4, true]]);
  assert.equal(decisionSpeaker(lens[0]!), '視点の役（お客様）');
  // 論点が討論に出ていれば「補い」、無ければ「新しい論点」。言うことが無い人の主張は残さない
  const claims = (await s.claims()).filter((c) => c.role === 'lens').sort((a, b) => a.code.localeCompare(b.code));
  assert.deepEqual(claims.map((c) => [c.code, c.kind, c.issue, c.target]), [['視1-1', 'new', '予約の電話', null], ['視1-2', 'add', '客離れ', null]]);
  const ask = (who: string) => calls.find((c) => c.who === who)!.ask;
  assert.match(ask('視点:現場'), /--- 視点の役（お客様） ---[\s\S]*電話に出られない/, '後の人は、先の人の指摘を見て話す');
  assert.match(ask('深掘り選び'), /本討論で決着しなかった論点: 客離れ、予約の電話\nこのうち、視点の役が指摘した論点: 予約の電話、客離れ/);
  assert.match(ask('A5'), /視点の役の指摘（視1-1）に、まだ答えていなければ/);
  assert.match(ask('A5'), /--- 視点の役（お客様） ---/);
  assert.match(ask('報告'), /視点の役の指摘（どちらの立場でもない）:\n- 視1-1（お客様の視点。論点 予約の電話。根拠 推測）電話に出られない。/);
  assert.match(ask('報告'), /1 つの指摘につき 1 か所だけ/);
  // 返しが無いのは当たり前なので「答えが無い」にはしない
  assert.equal(claims[0]!.state, 'standing');
});

test('視点の役だけが話した論点は、どちらの優勢にもしない。短い相談では深掘りせず、報告に渡す', async () => {
  const { llm, calls } = fake();
  const s = await start({ turns: 1, llm });
  await s.engine.run('t1', s.id);
  const end = (await s.store.issueStates('t1', s.id)).filter((x) => x.at === 'end');
  assert.deepEqual(end.map((x) => [x.issue, x.lean, x.changedBy]).sort(), [['予約の電話', 'open', null], ['客離れ', 'even', null]].sort());
  assert.ok(!calls.some((c) => c.who === '深掘り選び'));
  assert.match(calls.find((c) => c.who === '報告')!.ask, /視1-1/);
  // 続けるときは、もう話さない
  await s.store.update('t1', s.id, { status: 'queued', pending: { kind: 'continue', turns: 1 } });
  await s.engine.run('t1', s.id);
  assert.equal((await s.get()).status, 'done');
  assert.equal((await s.turns()).filter((t) => t.role === 'lens').length, 2);
  assert.equal(calls.filter((c) => c.who === '選ぶ').length, 1);
});

test('ワーカーが途中で止まっても、話し終えた視点の役にもう一度話させず、残りと深掘りを続ける', async () => {
  const { llm, calls } = fake();
  const s = await start({ turns: 5, llm });
  const create = s.store.createTurn.bind(s.store);
  let broke = false;
  s.store.createTurn = async (t, id, d) => { const row = await create(t, id, d); if (d.issue === '現場' && !broke) { broke = true; throw new Error('ワーカーが止まった'); } return row; };
  await s.engine.run('t1', s.id);
  assert.equal((await s.get()).status, 'failed');
  await s.store.update('t1', s.id, { status: 'debating' });
  await s.engine.run('t1', s.id);
  assert.equal((await s.get()).status, 'done');
  assert.deepEqual((await s.turns()).filter((t) => t.role === 'lens').map((t) => [t.issue, t.done]), [['お客様', true], ['現場', true]]);
  assert.equal(calls.filter((c) => c.who === '視点:お客様').length, 1);
  assert.equal(calls.filter((c) => c.who === '選ぶ').length, 1);
  assert.deepEqual((await s.get()).digs.map((d) => [d.issue, d.done]), [['予約の電話', true]]);
});

test('突き合わせでは討論ごとに選んで話し、同時に進めても、どちらの視点と深掘りも失わない', async () => {
  const { llm } = fake();
  const s = await start({ turns: 5, crossCheck: true, llm });
  await s.engine.run('t1', s.id);
  const got = await s.get();
  assert.equal(got.status, 'done');
  assert.deepEqual(got.lenses.map((l) => `${l.debate}:${l.name}:${l.done}`).sort(), ['1:お客様:true', '1:現場:true', '2:お客様:true', '2:現場:true']);
  assert.deepEqual(got.digs.map((d) => `${d.debate}:${d.issue}:${d.done}`).sort(), ['1:予約の電話:true', '2:予約の電話:true']);
  assert.ok((await s.claims()).some((c) => c.code === '2:視1-1'));
});

test('視点を選べない・形が崩れた・止めたときも、討論は終わり、報告が届く', async () => {
  const none = fake({ picks: '選べません' });
  const a = await start({ turns: 1, llm: none.llm });
  await a.engine.run('t1', a.id);
  assert.equal((await a.get()).status, 'done');
  assert.equal(none.calls.filter((c) => c.who === '選ぶ').length, 2, '1 度だけ頼み直す');
  assert.ok(!none.calls.find((c) => c.who === '報告')!.ask.includes('視点の役'));

  const broken = fake({ broken: true });
  const b = await start({ turns: 1, llm: broken.llm });
  await b.engine.run('t1', b.id);
  assert.equal((await b.get()).status, 'done');
  assert.ok((await b.turns()).filter((t) => t.role === 'lens').every((t) => t.rewritten && t.done));

  const stopped = fake();
  const c = await start({ turns: 5, llm: stopped.llm });
  const create = c.store.createTurn.bind(c.store);
  c.store.createTurn = async (t, id, d) => { const row = await create(t, id, d); if (d.role === 'lens') await c.store.update(t, id, { stopRequested: true }); return row; };
  await c.engine.run('t1', c.id);
  assert.equal((await c.get()).status, 'stopped');
  assert.ok((await c.get()).report);
  assert.equal((await c.turns()).filter((t) => t.role === 'lens').length, 1);

  // 比べる評価のために切ったとき
  const off = fake({ dig: '客離れ' });
  const d = await start({ turns: 5, llm: off.llm, lenses: false });
  await d.engine.run('t1', d.id);
  assert.ok(!off.calls.some((x) => x.who === '選ぶ' || x.who.startsWith('視点')));
});

test('発言の形: 視点の役は 3 つまで・対象なし。慎重と推進には「補い」を教えない', () => {
  const four = [1, 2, 3, 4].map((n) => `【視2-${n}｜補い｜対象 A1-1｜論点 粗利｜根拠 推測】\n本文 ${n}`).join('\n');
  const p = parseSpeech(four, '視2-', new Set(['A1-1']), true);
  assert.deepEqual([p.claims.length, p.claims[0]!.target, p.problems.length], [3, null, 1]);
  assert.deepEqual(parseSpeech(`${LENS_NOTHING}。`, '視1-', new Set(), true), { claims: [], problems: [] });
  assert.ok(parseSpeech(LENS_NOTHING, 'A1-', new Set()).problems.length > 0);
  assert.ok(!roleSystem('con').includes('補い'));
});

dbTest('置き場（PostgreSQL）: 視点の役の発言・主張・選んだ視点を残す', { url: OWNER, migration: 304, ready: (c) => c.query('select lenses from decision_sessions limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 1 });
  const t = `t-dcl-${randomUUID().slice(0, 8)}`;
  const store = new PostgresDecisionStore(APP);
  try {
    await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    const s = await store.create(t, { createdBy: 'a', topic: 'x', turns: 1, crossCheck: false, fileIds: [], books: 'off', sales: 'off' });
    assert.deepEqual(s.lenses, []);
    const lenses = [{ debate: 1, no: 1, name: 'お客様', why: 'w', done: true }];
    await store.update(t, s.id, { lenses });
    const turn: DecisionTurn = await store.createTurn(t, s.id, { debate: 1, turn: 1, stage: 'lens', issue: 'お客様', role: 'lens', text: 'x', done: true });
    const claim: DecisionClaim = { code: '視1-1', debate: 1, turnId: turn.id, role: 'lens', issue: 'i', kind: 'add', target: null, grounds: [], gist: 'g', body: 'b', state: 'standing', stateReason: '', refutedBy: null, pivot: false, unverified: false };
    await store.upsertClaims(t, s.id, [claim]);
    assert.deepEqual([(await store.get(t, s.id))!.lenses, await store.claims(t, s.id)], [lenses, [claim]]);
  } finally {
    await owner.query('DELETE FROM tenants WHERE id = $1', [t]);
    await owner.end();
    await (store as unknown as { pool: pg.Pool }).pool.end?.();
  }
});
