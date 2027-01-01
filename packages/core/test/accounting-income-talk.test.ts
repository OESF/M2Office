/**
 * @file 確定申告の答えを、秘書との会話で 1 つずつ入れる・直す・外すことの単体テスト（仕様書 第61.14節、ADR-0207）。
 * 足りなければ何も変えずに聞くこと・重なれば直すか足すかを聞くこと・マイナンバーを受け取らないことと、業務の定義・中身を消す見回りを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_INCOME_ANSWERS, type AgentDefinition, type AuditEvent, type BkIncomeAnswers, type BkIncomeBooks } from '@m2office/shared';
import { INCOME_AGENT_ID, INCOME_KEEP_MS, MemoryFileStore, OFFICIAL_AGENTS, SOLE_INCOME_DESK, purgeIncomeRuns, withoutIncomeAgent, type Repository } from '../src/index.js';
import { changeIncome, incomeEntries } from '../src/accounting/returns/income-talk.js';

const books: BkIncomeBooks = { filing: 'blue', sales: 5_000_000, income: 3_000_000, family: 960_000, blueDeduction: 650_000, withheld: [], workers: [{ name: '架空 花子', relation: '妻' }, { name: '架空 次郎', relation: '子' }] };
const start = (over: Partial<BkIncomeAnswers> = {}): BkIncomeAnswers => ({ ...structuredClone(DEFAULT_INCOME_ANSWERS), ...over });
const tell = (a: BkIncomeAnswers, args: Record<string, unknown>) => changeIncome(a, args, { year: 2026, books });
const done = (a: BkIncomeAnswers, args: Record<string, unknown>) => { const r = tell(a, args); assert.ok('answers' in r, JSON.stringify(r)); return r; };
const asked = (a: BkIncomeAnswers, args: Record<string, unknown>): string => { const r = tell(a, args); assert.ok('ask' in r, JSON.stringify(r)); return r.ask; };

test('保険料: 名前と額がそろえば入れる。足りなければ何も変えずに聞く。前の年から引き継いだ空の行に入れる', () => {
  const a = start();
  const r = done(a, { item: 'social', name: '国民年金', amount: 210_000 });
  assert.deepEqual([r.answers.social, r.done, r.before], [[{ label: '国民年金', amount: 210_000 }], '国民年金 210,000 円を入れました', '']);
  assert.deepEqual(a.social, [], '渡した答えは変えない');
  assert.match(asked(a, { item: 'social', name: '国民年金' }), /1 月から 12 月に払った額/);
  assert.match(asked(a, { item: 'social', amount: 1 }), /名前/);
  assert.match(asked(a, { item: 'social', name: '国民年金', amount: '二十万' }), /円の数字/);
  assert.match(asked(a, { item: 'social', name: '国民年金', amount: -5 }), /円の数字/);
  assert.match(asked(a, { item: 'constructor' }), /何のことか/);
  const carried = done(start({ social: [{ label: '国民年金', amount: null }] }), { item: 'social', name: '国民 年金', amount: '210,000' });
  assert.deepEqual(carried.answers.social, [{ label: '国民年金', amount: 210_000 }]);
});

test('重なり: 同じ額なら足さず、違う額なら直すか足すかを聞く。直すと前の額を返し、2 つあればいまの額で選ぶ', () => {
  const a = start({ life: [{ kind: 'care', company: '架空生命保険株式会社', amount: 40_000 }] });
  const base = { item: 'life', name: '架空生命保険', kind: 'care' };
  assert.ok('same' in tell(a, { ...base, amount: 40_000 }));
  assert.match(asked(a, { ...base, amount: 50_000 }), /40,000 円が、もう入っています。50,000 円に直しますか/);
  const fixed = done(a, { ...base, amount: 50_000, action: 'replace' });
  assert.deepEqual([fixed.answers.life, fixed.before], [[{ kind: 'care', company: '架空生命保険株式会社', amount: 50_000 }], '架空生命保険株式会社の介護医療 40,000 円']);
  const two = done(a, { ...base, amount: 50_000, action: 'add' }).answers;
  assert.equal(two.life.length, 2);
  assert.match(asked(two, { ...base, action: 'remove' }), /2 つ入っています/);
  assert.deepEqual(done(two, { ...base, action: 'remove', now_amount: 40_000 }).answers.life.map((x) => x.amount), [50_000]);
  assert.match(asked(two, { ...base, action: 'remove', now_amount: 1 }), /いま入っているのは/);
  assert.match(asked(start(), { ...base, action: 'replace', amount: 1 }), /まだ入っていません/);
  assert.match(asked(start(), { item: 'life', name: '架空生命', amount: 1 }), /新制度.*旧制度/, '新旧は推測しない');
});

test('医療費: お知らせは 3 つの数字がそろうまで聞く。戻った額を 0 と決めつけない。セルフメディケーション税制とは混ぜない', () => {
  assert.match(asked(start(), { item: 'medical_notice', paid: 120_000 }), /書いてある医療費の合計.*戻った額/);
  const r = done(start(), { item: 'medical_notice', listed: 400_000, paid: 120_000, covered: 0 });
  assert.deepEqual([r.answers.medical.kind, r.answers.medical.notice], ['medical', { listed: 400_000, paid: 120_000, covered: 0 }]);
  assert.match(asked(start(), { item: 'medical_notice', listed: 1_000, paid: 120_000, covered: 0 }), /もう一度確かめて/);
  assert.match(asked(r.answers, { item: 'medical_notice', paid: 130_000 }), /直しますか/);
  assert.deepEqual(done(r.answers, { item: 'medical_notice', paid: 130_000, action: 'replace' }).answers.medical.notice, { listed: 400_000, paid: 130_000, covered: 0 }, '言われた数字だけを替える');
  assert.match(asked(r.answers, { item: 'medical_bill', name: '架空 花子', payee: '架空歯科', kind: 'care', paid: 8_000 }), /戻った額/);
  const b = done(r.answers, { item: 'medical_bill', name: '架空 花子', payee: '架空歯科', kind: 'care', paid: 8_000, covered: 0 }).answers;
  assert.deepEqual([b.medical.bills.length, b.medical.notice.paid], [1, 120_000]);
  const none = done(done(b, { item: 'medical_bill', name: '花子', payee: '架空歯科', action: 'remove' }).answers, { item: 'medical_notice', action: 'remove' }).answers;
  assert.equal(none.medical.kind, 'none');
  assert.match(asked(start({ medical: { ...DEFAULT_INCOME_ANSWERS.medical, kind: 'self' } }), { item: 'medical_notice', listed: 1, paid: 1, covered: 0 }), /どちらか 1 つ/);
});

test('家族: 言われていないことを決めたら伝える。名前の一部でも当て、言われたことだけを直す', () => {
  const r = done(start(), { item: 'spouse', name: '架空 花子', pay: 900_000 });
  assert.deepEqual([r.answers.spouse!.pay, r.answers.spouse!.relation, r.answers.spouse!.birthDate], [900_000, '配偶者', null]);
  assert.equal(r.assumed.length, 4);
  const b = done(r.answers, { item: 'spouse', birth_date: '1985-02-03' });
  assert.deepEqual([b.answers.spouse!.pay, b.answers.spouse!.birthDate, b.answers.spouse!.name, b.assumed], [900_000, '1985-02-03', '架空 花子', []]);
  assert.match(asked(start(), { item: 'spouse', birth_date: '1985-02-30' }), /生年月日/);

  const kid = done(start(), { item: 'relative', name: '架空 太郎', relation: '子', pay: 0 }).answers;
  const edited = done(kid, { item: 'relative', name: '太郎', birth_date: '2009-04-01' }).answers;
  assert.deepEqual(edited.relatives.map((x) => [x.name, x.relation, x.birthDate, x.pay]), [['架空 太郎', '子', '2009-04-01', 0]]);
  assert.equal(done(edited, { item: 'relative', name: '太郎', action: 'remove' }).answers.relatives.length, 0);

  assert.match(asked(start(), { item: 'worker', months: 12 }), /どなた.*花子.*次郎/);
  assert.deepEqual(done(start(), { item: 'worker', name: '花子', birth_date: '1985-02-03', months: 12 }).answers.workers, [{ name: '架空 花子', birthDate: '1985-02-03', months: 12, amount: null }]);
});

test('寄附・源泉徴収票・支払調書・予定納税・本人のこと: 年の外の寄附は入れず、日が違えば別の寄附にする', () => {
  const gift = { item: 'gift', name: '架空市', kind: 'furusato', amount: 30_000 };
  assert.match(asked(start(), gift), /寄附した日/);
  assert.match(asked(start(), { ...gift, on: '2025-12-30' }), /2026 年の 1 月から 12 月/);
  const g = done(start(), { ...gift, on: '2026-06-10' }).answers;
  assert.equal(done(g, { ...gift, on: '2026-09-01' }).answers.gifts.length, 2);
  assert.deepEqual(done(g, { item: 'gift', name: '架空市', action: 'replace', address: '東京都架空区 1-1' }).answers.gifts, [{ to: '架空市', kind: 'furusato', amount: 30_000, on: '2026-06-10', address: '東京都架空区 1-1', credit: null }]);

  assert.match(asked(start(), { item: 'slip', kind: 'salary', name: '架空商事', pay: 1_000_000 }), /源泉徴収税額・社会保険料/);
  const s = done(start(), { item: 'slip', kind: 'salary', name: '架空商事', pay: 1_000_000, tax: 10_000, social: 0 });
  assert.deepEqual([s.answers.slips[0]!.pay, s.assumed.length], [1_000_000, 1]);

  const p = start({ payers: [{ party: '架空出版株式会社', address: '', withheld: null }] });
  assert.equal(done(p, { item: 'payer', name: '架空出版', address: '東京都架空区 2-2' }).answers.payers[0]!.address, '東京都架空区 2-2');
  assert.match(asked(p, { item: 'payer', name: '別の会社', address: 'x' }), /架空出版/);

  const pre = done(start({ prepaid: 50_000 }), { item: 'prepaid', amount: 100_000 });
  assert.deepEqual([pre.answers.prepaid, pre.before], [100_000, '予定納税 50,000 円']);

  const me = done(start({ job: '小売業' }), { item: 'me', birth_date: '1980-05-10', job: '雑貨店' });
  assert.deepEqual([me.answers.birthDate, me.answers.job, me.before], ['1980-05-10', '雑貨店', '生年月日 なし・職業 小売業']);
  assert.match(asked(start(), { item: 'me' }), /変えること/);
});

test('当てはまるもの: 一覧を見せてからでないと、無いと確かめたことにしない。入っていれば外してから', () => {
  assert.match(asked(start(), { item: 'checked' }), /株・投資信託.*住宅ローン控除/);
  assert.equal(done(start(), { item: 'checked', confirmed: true }).answers.checked, true);
  const s = done(start({ checked: true }), { item: 'special', kind: 'housing' }).answers;
  assert.deepEqual([s.specials, s.checked], [['housing'], false]);
  assert.match(asked(s, { item: 'checked', confirmed: true }), /住宅ローン控除/);
  assert.deepEqual(done(s, { item: 'special', kind: 'housing', action: 'remove' }).answers.specials, []);
});

test('マイナンバー: 12 桁の数字があれば、どの欄でも何も入れない。13 桁の法人番号は通す', () => {
  for (const v of ['1234 5678 9012', '１２３４５６７８９０１２', '番号は123456789012です']) assert.match(asked(start(), { item: 'spouse', name: v, pay: 0 }), /マイナンバーは、秘書では受け取りません/);
  assert.ok('answers' in tell(start(), { item: 'slip', kind: 'salary', name: '架空商事', address: '1234567890123', pay: 1, tax: 0, social: 0 }));
});

test('入っている答えの一覧: 会話で直せる種類の名前と額を返す', () => {
  const a = start({ birthDate: '1980-05-10', social: [{ label: '国民年金', amount: null }], medical: { ...DEFAULT_INCOME_ANSWERS.medical, kind: 'medical', notice: { listed: 9, paid: 8, covered: 0 } }, prepaid: 5 });
  assert.deepEqual(incomeEntries(a).map((x) => [x.item, x.amount]), [['me', null], ['social', null], ['medical_notice', 8], ['prepaid', 5]]);
  assert.deepEqual(incomeEntries(start()), []);
});

test('業務の定義: 学ばない印を持ち、メニューに出さず、ファイルを受け取る（段取りに入らない）。見られない人からは外す', async () => {
  assert.deepEqual([SOLE_INCOME_DESK.private, SOLE_INCOME_DESK.menu, SOLE_INCOME_DESK.id], [true, false, INCOME_AGENT_ID]);
  assert.ok('fileId' in (SOLE_INCOME_DESK.inputs as { properties: object }).properties, '段取りは、ファイルを受け取る業務を使わない（第10.14節）');
  const all = [OFFICIAL_AGENTS[0]!, SOLE_INCOME_DESK] as AgentDefinition[];
  assert.equal((await withoutIncomeAgent(all, async () => true)).length, 2);
  assert.deepEqual((await withoutIncomeAgent(all, async () => false)).map((a) => a.id), [OFFICIAL_AGENTS[0]!.id]);
  let calls = 0;
  await withoutIncomeAgent([OFFICIAL_AGENTS[0]!], async () => { calls++; return false; });
  assert.equal(calls, 0, 'この業務が無い会社では、区画を調べない');
});

test('中身を消す見回り: 7 日を過ぎた確定申告の準備の実行と、渡したファイルだけを消す。記録には数だけを残す', async () => {
  const store = new MemoryFileStore();
  await store.put('t1', 'f-proof1', new Uint8Array([1]));
  const [purged, removed, audits, asks]: [string[], string[], AuditEvent[], string[][]] = [[], [], [], []];
  const repo = {
    listTenantIds: async () => ['t1'],
    listRunsToPurge: async (_t: string, agentId: string, before: string) => { asks.push([agentId, before]); return [{ runId: 'r1', jobId: 'j1', input: { request: '医療費は 12 万円だった', fileId: 'f-proof1' } }]; },
    purgeRunContents: async (_t: string, runId: string) => { purged.push(runId); return []; },
    deleteFile: async (_t: string, id: string) => { removed.push(id); },
    appendAudit: async (e: AuditEvent) => { audits.push(e); },
  } as unknown as Repository;
  const now = new Date('2027-02-20T00:00:00Z');
  assert.equal(await purgeIncomeRuns(repo, store, now), 1);
  assert.deepEqual(asks, [[INCOME_AGENT_ID, new Date(now.getTime() - INCOME_KEEP_MS).toISOString()]]);
  assert.equal(INCOME_KEEP_MS, 7 * 86_400_000);
  assert.deepEqual([purged, removed, await store.get('t1', 'f-proof1')], [['r1'], ['f-proof1'], null]);
  assert.deepEqual(audits.map((a) => [a.action, a.detail]), [['accounting.income.purge', { files: 1 }]]);
  assert.ok(!JSON.stringify(audits).includes('医療費'));
});
