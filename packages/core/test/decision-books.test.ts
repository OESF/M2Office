/**
 * @file 意思決定支援へ渡す会社の数字（仕様書 第58.25節）の確かめ。お題ごとの表と損得の境目（手で計算した値）、お題に無い額を使わないこと、
 * 帳簿を見られない人に数字が漏れないこと、取引先の名前が入らないこと、材料に無い数字の印、割り込みでの計算し直し、置き場。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { BK_WHAT_IF_NONE, DEFAULT_TENANT_SETTINGS, type BkWhatIf, type DecisionMaterial } from '@m2office/shared';
import {
  DECISION_GATHER_TOOLS, DecisionRunner, DecisionService, MemoryDecisionStore, PostgresDecisionStore, decisionReportContent, inBooks, materialsText, ungroundedSentences,
  type DecisionBooksPort, type DecisionSalesPort, type DecisionStore, type LlmProvider, type LlmRequest, type Repository,
} from '../src/index.js';
import { askTopic, checkConditions, topicTable } from '../src/accounting/decision-material.js';
import type { CostShape } from '../src/accounting/calc.js';
import type { FileStore } from '../src/files/store.js';
import { company } from './accounting-company.js';
import { dbTest } from './db.js';

/** いまの月の売上 300 万円・動く費用 120 万円・動かない費用 154 万円の会社（仕様書の例）。 */
const SHAPE: CostShape = { months: 12, sales: 3_000_000, variable: 1_200_000, fixed: 1_540_000, profit: 260_000, welfareRate: null };
const CASH = 5_000_000;
const raw = (o: object) => ({ pricePct: 0, volumePct: 0, variablePct: 0, fixed: [], hire: [], once: [], missing: [], ...o });

/** お題・AI の読み取り・表に出る行・境目の文。額はすべて手で計算した。 */
const TOPICS: [string, object, string[], RegExp | null][] = [
  ['主力商品を 10% 値上げしたい', { pricePct: 10 }, [
    '| 変わらない | 3,300,000 円 | 560,000 円 | +300,000 円 |', '| 5% 減る | 3,135,000 円 | 455,000 円 | +195,000 円 |',
    '| 10% 減る | 2,970,000 円 | 350,000 円 | +90,000 円 |', '| 20% 減る | 2,640,000 円 | 140,000 円 | −120,000 円 |'], /約 14% までの減り方なら、いまより利益は減らない/],
  ['全品を 5% 値下げして客を増やすか', { pricePct: -5 }, ['| 変わらない | 2,850,000 円 | 110,000 円 | −150,000 円 |', '| 10% 増える | 3,135,000 円 | 275,000 円 | +15,000 円 |'], /売る数が約 9\.1% 増えることが要る/],
  ['月給 28 万円の営業を 1 人増やすか', { hire: [{ yen: 280_000, per: 'month', count: 1 }] }, ['| 変わらない | 3,000,000 円 | −20,000 円 | −280,000 円 |'], /売る数が約 16% 増えることが要る/],
  ['家賃が月 5 万円上がるが、移転せずに更新するか', { fixed: [{ yen: 50_000, per: 'month' }] }, ['| 変わらない | 3,000,000 円 | 210,000 円 | −50,000 円 |'], /約 2\.8% 増える/],
  ['年 60 万円の広告を出すか', { fixed: [{ yen: 600_000, per: 'year' }] }, ['| 5% 増える | 3,150,000 円 | 300,000 円 | +40,000 円 |'], /約 2\.8% 増える/],
  ['120 万円の機械を買うか', { once: [{ yen: 1_200_000 }] }, ['| 変わらない | 3,000,000 円 | 260,000 円 | 変わらない | 取り戻せない |', '| 5% 増える | 3,150,000 円 | 350,000 円 | +90,000 円 | 約 14 か月 |'], /1 年で取り戻すには、売る数が約 5\.6% 増える/],
  ['仕入れが 1 割上がる。どうするか', { variablePct: 10 }, ['| 変えない | 3,000,000 円 | 140,000 円 | −120,000 円 |', '| 3% 上げる | 3,090,000 円 | 230,000 円 | −30,000 円 |', '| 5% 上げる | 3,150,000 円 | 290,000 円 | +30,000 円 |'], /値段を約 4% 上げることが要る/],
  ['2 店舗目を出したい。工事と保証金で 800 万円、家賃 40 万円、月給 25 万円の人を 2 人', { fixed: [{ yen: 400_000, per: 'month' }], hire: [{ yen: 250_000, per: 'month', count: 2 }], once: [{ yen: 8_000_000 }] },
    ['| 20% 増える | 3,600,000 円 | −280,000 円 | −540,000 円 | 取り戻せない |'], /約 50% 増える/],
  ['通販をやめるか', {}, [], null],
  ['いちばん大きい取引先との取引を見直すか', { missing: ['その取引先の売上の割合'] }, [], null],
];

test('このお題の計算: 10 種類のお題で、表の額と損得の境目が手で計算したものと同じ。条件の無いお題には表が出ない', () => {
  for (const [topic, answer, rows, edge] of TOPICS) {
    const c = checkConditions(raw(answer), topic);
    const table = c ? topicTable(SHAPE, CASH, c.w) : null;
    if (!edge) { assert.equal(table, null, topic); continue; }
    assert.ok(table, topic);
    for (const r of rows) assert.ok(table.includes(r), `${topic}\n${r}\n---\n${table}`);
    assert.match(table, edge, topic);
    assert.match(table, /会社全体の数字での計算/);
  }
  // 境目の売る数で、本当に利益が変わらない（値上げ）
  const edge = 1 - 1_800_000 / 2_100_000;
  assert.ok(Math.abs(3_300_000 * (1 - edge) - 1_200_000 * (1 - edge) - 1_540_000 - 260_000) < 1);
  // 言われた減り方は、決まった幅に足して出す。売る数だけの話なら、赤字になる境目を出す
  const w = (o: Partial<BkWhatIf>): BkWhatIf => ({ ...BK_WHAT_IF_NONE, ...o });
  assert.match(topicTable(SHAPE, CASH, w({ pricePct: 10, volumePct: -8 }))!, /\| 8% 減る \|/);
  assert.match(topicTable(SHAPE, CASH, w({ volumePct: -10 }))!, /約 14% 減るまでは赤字にならない/);
  // 1 つ売るごとに損をする値段・売上の無い会社
  assert.match(topicTable(SHAPE, CASH, w({ pricePct: -70 }))!, /売る数を増やしても、利益は増えない/);
  assert.equal(topicTable({ ...SHAPE, sales: 0 }, CASH, w({ pricePct: 10 })), null);
});

test('条件の読み取り: お題に書かれていない額と率は使わず、足りないものに出す', async () => {
  const invented = checkConditions(raw({ hire: [{ yen: 300_000, per: 'month', count: 1 }] }), '営業の人を 1 人増やすか')!;
  assert.deepEqual([invented.w, invented.missing], [BK_WHAT_IF_NONE, ['増える人の給与']]);
  assert.equal(topicTable(SHAPE, CASH, invented.w), null);
  assert.deepEqual(checkConditions(raw({ pricePct: 7 }), '値上げしたい')!.missing, ['値段の変え方の率']);
  assert.equal(checkConditions(raw({}), '通販をやめるか'), null);
  assert.equal(checkConditions('壊れた答え', 'x'), null);
  // 「2 倍」「半分」「一割」と、年収
  assert.equal(checkConditions(raw({ volumePct: 100 }), '売る数を 2 倍にしたい')!.w.volumePct, 100);
  assert.equal(checkConditions(raw({ volumePct: -50 }), '客が半分になったら')!.w.volumePct, -50);
  assert.equal(checkConditions(raw({ pricePct: 10 }), '一割値上げする')!.w.pricePct, 10);
  assert.equal(checkConditions(raw({ hire: [{ yen: 4_200_000, per: 'year', count: 1 }] }), '年収 420 万円の人を採る')!.w.hireYen, 350_000);
  // 後の発言も読む
  const llm = { name: 'fake', complete: async (r: LlmRequest) => ({ text: JSON.stringify(raw({ pricePct: r.messages[0]!.content.includes('その後の発言: 10% ではなく 8% で') ? 8 : 10 })), tokensUsed: 1 }) } as LlmProvider;
  assert.equal((await askTopic(llm, '10% 値上げ', ['10% ではなく 8% で']))!.w.pricePct, 8);
});

test('数字の確かめ: 材料に無い数字のある文を拾い、「推測」と断った文と、報告の率は拾わない', () => {
  const allowed = ['月の売上は 3,000,000 円', '約 14% までの減り方なら、いまより利益は減らない'];
  assert.deepEqual(ungroundedSentences('月の売上は 300 万円です。14% までなら減りません。', allowed), []);
  assert.deepEqual(ungroundedSentences('月の売上は 300 万円です。粗利は 250 万円です。', allowed), ['粗利は 250 万円です。']);
  assert.deepEqual(ungroundedSentences('客は 7% 減ると見ます（推測）。', allowed), []);
  assert.deepEqual(ungroundedSentences('3 か月で 15% 以上減ったら戻す。', allowed, true), []);
  assert.deepEqual(ungroundedSentences('月の利益が 99 万円を下回ったら戻す。', allowed, true), ['月の利益が 99 万円を下回ったら戻す。']);
  assert.deepEqual(['粗利', '原価の推移', '商品ごとの粗利', '客数'].map(inBooks), [true, true, false, false]);
  // 会社の数字は、ほかの材料の 8,000 字の上限に数えず、切らない
  const m = (no: number, kind: DecisionMaterial['kind'], summary: string): DecisionMaterial => ({ no, kind, title: `材料${no}`, source: '', summary, ok: true });
  const text = materialsText([m(1, 'data', 'あ'.repeat(9_000)), m(2, 'data', 'い'.repeat(500)), m(3, 'books', '境目は 14%')], []);
  assert.match(text, /ほかに材料 1 件/);
  assert.match(text, /\[材料 3\]（会社の数字）材料3\n境目は 14%/);
});

const PARTIES = ['株式会社みどり物産', '白川商会'];
/** 2 社に売っている会社の請求書。 */
const DOCS = ['2026-08', '2026-09'].flatMap((month, i) => PARTIES.map((name, n) => ({
  id: `d-${i}-${n}`, kind: 'invoice', status: 'issued', superseded: false, taxLines: [], createdAt: `${month}-10T00:00:00Z`, issuedOn: `${month}-10`, dueOn: `${month}-28`, party: { name }, subtotal: 700_000 - n * 400_000 + i * 50_000, total: 770_000, deliveryIds: [], orderId: null, invoiceId: null, replacedBy: null, cancelledAt: null,
  items: [{ name: `みどり物産向けの加工`, quantity: 1, unitPrice: 700_000, amount: 700_000, taxCategory: 'standard' }],
})));

/** 討論を短く進める推論。慎重の役は会社の数字（材料 2）を根拠に、推進の役は材料に無い額を言う。 */
function debater(seen: string[]): LlmProvider {
  const answer = (req: LlmRequest): string => {
    const system = req.messages[0]!.content;
    const user = req.messages.map((x) => x.content).join('\n');
    seen.push(user);
    if (user.includes('条件だけを読み取ってください')) return JSON.stringify(raw({ pricePct: user.includes('8% で') && user.includes('その後の発言') ? 8 : 10 }));
    if (user.includes('1 文の判断の問い')) return '{"question": "主力商品を 10% 値上げするか", "viewpoints": ["利益"], "unclear": ""}';
    const sales = /の売上は ([\d,]+) 円/.exec(user)?.[1];
    if (system.includes('「慎重の役」です')) return `【A1-1｜新しい論点｜論点 利益｜根拠 材料 2】\n月の売上は ${sales} 円です。\n要旨:\nA1-1: 売上は ${sales} 円`;
    if (system.includes('「推進の役」です')) return '【B1-1｜反論｜対象 A1-1｜根拠 材料 2】\n月の粗利は 7,777,777 円です。\n要旨:\nB1-1: 粗利は十分';
    if (user.includes('経営者への報告')) return '## 見立て\n条件つきで進めてよい\n## 進めるなら\n月の利益が 8,888,888 円を下回ったら戻す。3 か月で 15% 以上減ったら戻す。';
    return '{}';
  };
  const complete = async (r: LlmRequest) => ({ text: answer(r), tokensUsed: 1 });
  return { name: 'fake', complete, async completeStream(r, on) { const x = await complete(r); on(x.text); return x; } };
}

async function setup(store: DecisionStore = new MemoryDecisionStore(), sales?: DecisionSalesPort) {
  const seen: string[] = [];
  const llm = debater(seen);
  const c = await company({ docs: DOCS, llm });
  await c.finish();
  const users = [['acc', '経理'], ['ceo', '社長'], ['other', '営業'], ['hr', '人事']].map(([id, displayName]) => ({ id, displayName, email: `${id}@example.com`, roles: ['member'], status: 'active' }));
  const audits: object[] = [];
  const notes: object[] = [];
  const repo = {
    listUsers: async () => users, getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, decisions: { enabled: true, publicData: true } }), listTenantIds: async () => ['t1'], listUserGroupIds: async () => [],
    getUserSettings: async () => ({ notifications: { kinds: {} } }), createNotification: async (n: object) => { notes.push(n); }, appendAudit: async (a: object) => { audits.push(a); }, getFile: async () => null,
  } as unknown as Repository;
  const books: DecisionBooksPort = c.service.decisionBooks;
  const service = new DecisionService({ store, repo, files: {} as FileStore, llmFor: async () => llm, books, ...(sales ? { sales } : {}) });
  const gathered: unknown[] = [];
  // 材料集めの業務の代わり。会社の数字は、この外で足される
  (service as unknown as { gather: unknown }).gather = async (...a: unknown[]) => { gathered.push(a[2]); return { materials: [{ no: 0, kind: 'company', title: '会社情報', source: '', summary: '青葉', ok: true }], missing: ['粗利', '競合の値段'] }; };
  (service.engine as unknown as { flushMs: number }).flushMs = 0;
  const runner = new DecisionRunner(service, repo, { staleMs: 60_000 });
  const run = async () => { await runner.poll(); await runner.idle(); };
  const as = (userId: string) => ({ tenantId: 't1', userId });
  return { c, service, run, as, audits, notes, seen, gathered };
}

test('帳簿を見られる人の相談: 会社の数字・月ごとの推移・お題の計算が材料に入り、材料に無い数字の主張と報告に印が付く。取引先の名前はどこにも無い', async () => {
  const s = await setup();
  assert.equal(await s.service.canUseBooks(s.as('ceo')), true);
  const { id } = await s.service.start(s.as('ceo'), { topic: '主力商品を 10% 値上げしたい', turns: 1 });
  await s.run();
  const d = (await s.service.detail(s.as('ceo'), id))!;
  assert.equal(d.session.status, 'done', d.session.endNote);
  assert.equal(d.session.books, 'used');
  const books = d.materials.filter((m) => m.kind === 'books');
  assert.deepEqual(books.map((m) => m.title.replace(/（.*/, '')).filter((t) => t !== '年度の見込み'), ['会社の数字', '月ごとの推移', 'このお題の計算']);
  assert.equal(books[0]!.title, '会社の数字（2026 年 9 月まで。決算の前の数字）');
  assert.match(books[0]!.summary, /いちばん多い取引先が \d/);
  assert.match(books[0]!.summary, /ある取引先の売上は/);
  assert.equal(books[1]!.summary.split('\n').length, 14);
  // 帳簿にあるものは「材料に無いもの」から外す
  assert.deepEqual(d.session.missing, ['競合の値段']);
  // 数字の印
  const claim = (code: string) => d.claims.find((x) => x.code === code)!;
  assert.deepEqual([claim('A1-1').unverified, claim('B1-1').unverified], [false, true]);
  assert.ok(s.seen.some((x) => x.includes('粗利は十分（数字を確かめられません）')), '判定の役に印を見せる');
  const go = d.session.report!.sections.find((x) => x.heading === '進めるなら')!;
  assert.deepEqual(go.unverified, ['月の利益が 8,888,888 円を下回ったら戻す。']);
  assert.match(decisionReportContent(d, false)!.body, /数字を確かめられません: 月の利益が/);
  // 取引先の名前・監査の額・材料集めの業務に渡したもの
  const all = JSON.stringify([d, s.notes, s.audits, s.gathered]);
  for (const name of ['みどり物産', '白川商会']) assert.ok(!all.includes(name), name);
  assert.ok(!/\d円|\d 円/.test(JSON.stringify([s.audits, s.gathered])));
  assert.ok(JSON.stringify(s.audits).includes('"books":true'));
  assert.ok(!DECISION_GATHER_TOOLS.some((t) => t.startsWith('accounting.')));
});

test('割り込みで条件が変わったら計算し直して新しい材料にし、数字の無い発言では推論を呼ばない', async () => {
  const s = await setup();
  const { id } = await s.service.start(s.as('ceo'), { topic: '主力商品を 10% 値上げしたい', turns: 1 });
  await s.run();
  const count = async () => (await s.service.detail(s.as('ceo'), id))!.materials.filter((m) => m.title.startsWith('このお題の計算'));
  const calls = s.seen.length;
  await s.service.interject(s.as('ceo'), id, '競合も値上げしています');
  assert.equal(s.seen.length, calls);
  await s.service.interject(s.as('ceo'), id, '10% ではなく 8% で');
  const after = await count();
  assert.equal(after.length, 2);
  assert.match(after[1]!.summary, /の代わりに、こちらを使う。\n条件: 値段を 8% 上げる/);
  await s.service.interject(s.as('ceo'), id, '8% で進めたいのは来年の 4 月からです');
  assert.equal((await count()).length, 2, '条件が同じなら足さない');
});

test('見せる範囲: 見られない人の相談には数字が入らず、共有の相手にも選べず、権限を外すと開けない。始めた人は見続けられる', async () => {
  const s = await setup();
  // 帳簿を見られない人
  assert.equal(await s.service.canUseBooks(s.as('other')), false);
  const plain = await s.service.start(s.as('other'), { topic: '値上げしたい', turns: 1, books: true });
  await s.run();
  const p = (await s.service.detail(s.as('other'), plain.id))!;
  assert.deepEqual([p.session.books, p.materials.some((m) => m.kind === 'books')], ['off', false]);
  // 見られる人が切ったとき
  const off = await s.service.start(s.as('ceo'), { topic: '10% 値上げしたい', turns: 1, books: false });
  await s.run();
  assert.equal((await s.service.detail(s.as('ceo'), off.id))!.materials.some((m) => m.kind === 'books'), false);
  await s.service.share(s.as('ceo'), off.id, ['other']);
  // 使ったとき
  const { id } = await s.service.start(s.as('acc'), { topic: '10% 値上げしたい', turns: 1 });
  await assert.rejects(s.service.share(s.as('acc'), id, ['other']), /帳簿を見られる人にだけ/);
  await s.run();
  await assert.rejects(s.service.share(s.as('acc'), id, ['ceo', 'other']), /帳簿を見られる人にだけ/);
  assert.deepEqual((await s.service.people(s.as('acc'), id)).map((x) => [x.id, !!x.reason]), [['ceo', false], ['other', true], ['hr', true]]);
  await assert.rejects(s.service.people(s.as('other'), id), /見つかりません/);
  await s.service.share(s.as('acc'), id, ['ceo']);
  assert.ok(await s.service.detail(s.as('ceo'), id));
  assert.ok((await s.service.list(s.as('ceo'))).some((x) => x.id === id));
  // 権限を外す
  s.c.settings.accounting.viewerUserIds = [];
  assert.equal(await s.service.detail(s.as('ceo'), id), null);
  assert.equal(await s.service.changes(s.as('ceo'), id, 0), null);
  assert.ok(!(await s.service.list(s.as('ceo'))).some((x) => x.id === id));
  assert.equal(await s.service.count(s.as('ceo')), 1, '自分の相談だけを数える');
  assert.ok(await s.service.detail(s.as('ceo'), off.id), '自分の相談は見続けられる');
  // 会計を切っても、始めた人の相談は残る
  s.c.settings.accounting.enabled = false;
  assert.ok((await s.service.detail(s.as('acc'), id))!.materials.some((m) => m.kind === 'books'));
});

test('営業の数字: 顧客管理を使える人の相談にだけ入り、使った相談は、使える人にだけ共有できる。外せば開けない', async () => {
  let can = ['ceo', 'other'];
  let list = [{ title: '営業の数字: 売上の見込み', summary: '- 今月から 3 か月: 1,234,000 円' }];
  const sales: DecisionSalesPort = { canView: async (w) => can.includes(w.userId), viewers: async () => can, materials: async () => list };
  const s = await setup(new MemoryDecisionStore(), sales);
  const { id } = await s.service.start(s.as('ceo'), { topic: '営業の人を 1 人増やすか', turns: 1, books: false });
  await assert.rejects(s.service.share(s.as('ceo'), id, ['acc']), /顧客管理を使える人にだけ/);
  await s.run();
  const d = (await s.service.detail(s.as('ceo'), id))!;
  assert.deepEqual([d.session.books, d.session.sales], ['off', 'used']);
  assert.equal(d.materials.filter((m) => m.kind === 'sales').length, 1);
  assert.ok(s.seen.some((x) => x.includes('予想であって決まった売上ではない')), '報告で、予想だと断らせる');
  assert.ok(JSON.stringify(s.audits).includes('"sales":true') && !JSON.stringify(s.audits).includes('1,234,000'));
  assert.deepEqual((await s.service.people(s.as('ceo'), id)).filter((x) => x.reason).map((x) => x.id), ['acc', 'hr']);
  await s.service.share(s.as('ceo'), id, ['other']);
  assert.ok(await s.service.detail(s.as('other'), id));
  can = [];
  assert.equal(await s.service.detail(s.as('other'), id), null);
  assert.equal(await s.service.count(s.as('other')), 0);
  assert.ok(await s.service.detail(s.as('ceo'), id), '始めた人は見続けられる');
  // 帳簿と営業の両方を使った相談は、両方を見られる人にだけ
  can = ['ceo', 'other'];
  const both = await s.service.start(s.as('ceo'), { topic: '10% 値上げしたい', turns: 1 });
  await s.run();
  await assert.rejects(s.service.share(s.as('ceo'), both.id, ['acc']), /顧客管理を使える人にだけ/);
  await assert.rejects(s.service.share(s.as('ceo'), both.id, ['other']), /帳簿を見られる人にだけ/);
  // 使わないと決めた・使えない・商談が無い
  const off = await s.service.start(s.as('ceo'), { topic: '移転するか', turns: 1, books: false, sales: false });
  const none = await s.service.start(s.as('hr'), { topic: '移転するか', turns: 1, sales: true });
  await s.run();
  for (const [u, x] of [['ceo', off.id], ['hr', none.id]] as const) assert.equal((await s.service.detail(s.as(u), x))!.session.sales, 'off');
  list = [];
  const empty = await s.service.start(s.as('ceo'), { topic: '移転するか', turns: 1, books: false });
  await s.run();
  assert.equal((await s.service.detail(s.as('ceo'), empty.id))!.session.sales, 'off', '商談が無ければ使わなかったことにする');
  await s.service.share(s.as('ceo'), empty.id, ['acc']);
});

test('締めた月が無ければ使わず、「材料に無いもの」に出し、ふつうの相談として共有できる', async () => {
  const s = await setup();
  s.c.store.listPeriods = async () => [];
  const { id } = await s.service.start(s.as('acc'), { topic: '10% 値上げしたい', turns: 1 });
  await s.run();
  const d = (await s.service.detail(s.as('acc'), id))!;
  assert.deepEqual([d.session.books, d.session.missing], ['off', ['締めた帳簿の数字', '粗利', '競合の値段']]);
  await s.service.share(s.as('acc'), id, ['other']);
  assert.ok(await s.service.detail(s.as('other'), id));
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const OWNER = process.env['DATABASE_OWNER_URL'] ?? 'postgres://m2office:m2office@localhost:3105/m2office';

dbTest('置き場（PostgreSQL）: 帳簿と営業の数字の扱い・印・材料の種類を残し、見られない人の一覧から除く', { url: OWNER, migration: 297, ready: (c) => c.query('select books, sales from decision_sessions limit 0') }, async () => {
  const owner = new pg.Pool({ connectionString: OWNER, max: 2 });
  const t = `t-dcb-${randomUUID().slice(0, 8)}`;
  const store = new PostgresDecisionStore(APP);
  try {
    await owner.query('INSERT INTO tenants (id, name, subdomain) VALUES ($1, $1, $1)', [t]);
    const s = await store.create(t, { createdBy: 'a', topic: 'x', turns: 1, crossCheck: false, fileIds: [], books: 'asked', sales: 'off' });
    assert.deepEqual([s.books, s.sales], ['asked', 'off']);
    await store.update(t, s.id, { books: 'used' });
    await store.setShares(t, s.id, ['b'], 'a');
    await store.addMaterials(t, s.id, [{ no: 1, kind: 'books', title: '会社の数字', source: '会計', summary: '1 円', ok: true }]);
    await store.upsertClaims(t, s.id, [{ code: 'A1-1', debate: 1, turnId: 'x', role: 'con', issue: 'i', kind: 'new', target: null, grounds: [], gist: '', body: '', state: 'standing', stateReason: '', refutedBy: null, pivot: false, unverified: true }]);
    assert.deepEqual([(await store.get(t, s.id))!.books, (await store.claims(t, s.id))[0]!.unverified, (await store.materials(t, s.id))[0]!.kind], ['used', true, 'books']);
    assert.deepEqual([await store.count(t, 'b'), await store.count(t, 'b', { books: false }), await store.count(t, 'a', { books: false, sales: false })], [1, 0, 1]);
    assert.deepEqual([(await store.list(t, 'b')).length, (await store.list(t, 'b', { books: false })).length], [1, 0]);
    // 営業の数字だけを使った相談は、顧客管理を使えるかだけで決まる
    await store.update(t, s.id, { books: 'off', sales: 'used' });
    await store.addMaterials(t, s.id, [{ no: 2, kind: 'sales', title: '営業の数字', source: '顧客管理', summary: '1 円', ok: true }]);
    assert.deepEqual([await store.count(t, 'b', { books: false }), await store.count(t, 'b', { sales: false }), (await store.list(t, 'b', { books: false, sales: true })).length], [1, 0, 1]);
    assert.deepEqual([(await store.get(t, s.id))!.sales, (await store.materials(t, s.id)).at(-1)!.kind], ['used', 'sales']);
  } finally {
    await owner.query('DELETE FROM tenants WHERE id = $1', [t]);
    await owner.end();
    await (store as unknown as { pool: pg.Pool }).pool.end?.();
  }
});
