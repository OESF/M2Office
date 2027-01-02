/**
 * @file 個人事業の税の質問の単体テスト（仕様書 第61.22.7節・第61.22.10節）。境目・法人の言葉が混じらないこと・事業の質問と暮らしの質問の分け方・
 * 暮らしの質問を見られる人・残さないこと・答えないもの・帳簿の担当に所得税の額が出ないこと。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bkShiftMonth, type BkTaxRecord } from '@m2office/shared';
import { MockPageFetcher, type LlmProvider } from '../src/index.js';
import { outlookTaxRules } from '../src/accounting/law/owner-taxes.js';
import { RULE_QUOTES } from '../src/accounting/law/small-taxes.js';
import { familyPayLimits } from '../src/accounting/returns/income-tax.js';
import { readValues } from '../src/accounting/tax-ai.js';
import { taxCalc, type TaxCompany, type TaxValues } from '../src/accounting/tax-calc.js';
import { SOLE_CALCS } from '../src/accounting/tax-calc-sole.js';
import { TAX_INDEX_URL } from '../src/accounting/tax-pages.js';
import { ACCOUNTING_TOOLS } from '../src/accounting/tools.js';
import { ok, setup, who, type S } from './accounting-setup.js';

const CO: TaxCompany = {
  today: '2027-01-15', name: '架空デザイン', from: '2027-01', to: '2027-12', startMonth: 1, excluded: false, taxable: false, general: false, employees: 0, specialLeft: 3_000_000, entertainment: null,
  effect: () => null, taxStop: '', measures: [], asset: { kind: 'equipment', years: 4, label: 'パソコン' }, booked: 0, sole: { blue: true, paysWages: false, familyDeclared: false },
};
type Topic = Parameters<typeof taxCalc>[0];
const at = (topic: Topic, v: TaxValues, c: Partial<TaxCompany> = {}) => taxCalc(topic, v, { ...CO, ...c }, SOLE_CALCS)!;
const white = { sole: { ...CO.sole!, blue: false } };

test('買った物: 10 万円・20 万円・40 万円の境目。少額の特例は青色申告の人だけ', () => {
  const says = (amount: number, c: Partial<TaxCompany> = {}) => at('asset', { amount, date: '2027-01-10' }, c).conclusion;
  assert.match(says(99_999), /10 万円未満/);
  assert.match(says(100_000), /少額の特例/);
  assert.match(says(399_999), /少額の特例/);
  assert.match(says(400_000), /一度に経費にはできず/);
  assert.match(says(300_000, white), /一度に経費にはできず/, '白色申告');
  assert.match(says(300_000, { specialLeft: 299_999 }), /一度に経費にはできず/, '枠が足りない');
  const labels = (amount: number, c: Partial<TaxCompany> = {}) => at('asset', { amount, date: '2027-01-10' }, c).options.map((o) => o.expense);
  assert.ok(labels(199_999, white).includes(66_666) || labels(199_999, white).includes(66_667), '20 万円未満は、白色でも 3 年で分けられる');
  assert.ok(!labels(200_000, white).some((n) => n === 66_666 || n === 66_667));
});

test('按分: 割合は決まった計算で出す。言われていなければ、作らない', () => {
  const r = at('share', { amount: 120_000, part: 12, whole: 60, label: '自宅の家賃' });
  assert.match(r.conclusion, /割合は 20% です（120,000 円のうち 24,000 円）/);
  const none = at('share', { amount: 120_000 });
  assert.ok(!/\d%/.test(none.conclusion) && none.figures.length === 0);
  assert.equal(at('share', { percent: 30 }).figures[0]!.value, '30%');
  assert.deepEqual(readValues({ part: 12.5, whole: 60, percent: 30 }, '60 平米のうち 12.5 平米'), { part: 12.5, whole: 60 }, '質問に無い割合は受け取らない');
});

test('家族への給与: 白色は経費にならず、青色は届け出た額まで。届出の期限は 3 月 15 日の前後で変わる', () => {
  assert.match(at('family', { amount: 80_000 }, white).conclusion, /経費になりません.*86 万円/);
  const due = (today: string) => at('family', { amount: 80_000 }, { today }).figures[0]!.value;
  assert.match(due('2027-03-15'), /^2027 年 3 月 15 日/);
  assert.match(due('2027-03-16'), /^2028 年 3 月 15 日/);
  const told = at('family', { amount: 80_000 }, { sole: { ...CO.sole!, familyDeclared: true } });
  assert.match(told.conclusion, /届け出た額まで.*960,000 円/);
  assert.equal(told.figures.length, 0);
});

test('源泉徴収: 給与を払っていない個人は引かない。払っていれば、法人と同じ計算', () => {
  const v = { payee: 'writer', payeeIs: 'person', amount: 110_000, date: '2027-01-10', taxSplit: 'no' };
  assert.match(at('withholding', v).conclusion, /引かなくてかまいません/);
  assert.match(at('withholding', v, { sole: { ...CO.sole!, paysWages: true } }).conclusion, /11,231 円/);
  assert.match(at('withholding', { ...v, payeeIs: 'company' }).conclusion, /会社（法人）への報酬からは/);
});

test('届出: 青色申告の申請の期限と、消費税の届出（年の終わりまで）', () => {
  assert.match(at('filing', { filing: 'blue' }).conclusion, /2027 年の分.*2027 年 3 月 15 日/);
  assert.match(at('filing', { filing: 'blue' }, { today: '2027-03-16' }).conclusion, /2028 年の分/);
  assert.match(at('filing', { filing: 'simple' }, { taxable: true }).conclusion, /12 月 31 日/);
  assert.deepEqual(at('filing', {}).asks.map((a) => a.key), ['filing']);
});

test('個人事業の答えに、法人の言葉が混じらない', () => {
  const all = [
    at('asset', { amount: 300_000 }), at('asset', { amount: 90_000 }), at('repair', { amount: 700_000, work: 'unclear', lastCost: 1_000_000 }), at('repair', { amount: 300_000 }), at('share', {}), at('family', {}), at('family', {}, white),
    at('withholding', { payee: 'professional', payeeIs: 'person', amount: 50_000 }, { sole: { ...CO.sole!, paysWages: true } }), at('withholding', { payee: 'writer', payeeIs: 'person', amount: 50_000 }, { sole: { ...CO.sole!, paysWages: true } }),
    at('stamp', { doc: 'receipt', amount: 60_000 }), ...['blue', 'family', 'simple', 'simple-off', 'half'].map((filing) => at('filing', { filing }, { taxable: true })),
  ];
  for (const r of all) for (const t of [r.conclusion, ...r.notes, ...r.todo, ...r.options.flatMap((o) => [o.label, o.later])]) assert.ok(!/法人税|損金|この会社|会社は|会社が|年度/.test(t), t);
  for (const r of all) for (const o of r.options) assert.equal(o.tax, null, '税の増減は出さない');
});

// ---- 帳簿から、残すところまで ----

const MEDICAL = 'https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1120.htm';
const MEDICAL_TEXT = '医療費控除の金額は、実際に支払った医療費の合計額から10万円を差し引いた金額です';
const page = (title: string, body: string) => `<html><head><title>${title}｜国税庁</title></head><body><main><h1>${title}</h1><p>[令和8年4月1日現在法令等]</p>${body}</main></body></html>`;
function site() {
  const by = new Map<string, string[]>([[MEDICAL, [MEDICAL_TEXT]]]);
  for (const q of Object.values(RULE_QUOTES)) by.set(q.url, [...(by.get(q.url) ?? []), q.text]);
  return new MockPageFetcher({ ...Object.fromEntries([...by].map(([url, texts]) => [url, { body: page(`No.${/(\d+)\.htm/.exec(url)?.[1]} 見本`, texts.map((t) => `<p>${t}。</p>`).join('')) }])),
    [TAX_INDEX_URL]: { body: '<li><a href="/taxes/shiraberu/taxanswer/shotoku/1120.htm">1120 医療費を支払ったとき</a></li><li><a href="/taxes/shiraberu/taxanswer/hojin/5402.htm">5402 修繕費とならないものの判定</a></li>' } });
}

/** 頼みの種類ごとに、決めた答えを返す AI。 */
function fake(a: { kind: string; outside?: string; ask?: string; work?: object; read?: object; /** 決め直しの頼みへの答え */ again?: object }) {
  const prompts: string[] = [];
  const llm = { name: 'fake', complete: async (r: { messages: { content: string }[] }) => {
    const t = r.messages[0]!.content;
    prompts.push(t);
    return { text: JSON.stringify(/の質問を分けて/.test(t) ? { kind: a.kind, outside: a.outside ?? null, ask: a.ask } : /^個人事業をしている人の税の質問から/.test(t) ? a.work : /^個人の所得税の質問に/.test(t) ? { pages: ['1120'] } : /^質問と同じ/.test(t) || !/^あなたは/.test(t) ? { cases: [] } : a.again && t.includes('前の答えでは、分からない条件がある') ? a.again : a.read) };
  } } as unknown as LlmProvider;
  return { llm, prompts };
}
const [acc, boss, owner] = [who('acc'), who('boss'), who('staff')];
async function shop(a: Parameters<typeof fake>[0]) {
  const ai = fake(a);
  const s: S = setup({ form: 'sole', start: '2026-01', settings: { taxpayer: 'exempt', taxRule: null, viewerUserIds: ['ceo', 'staff'] }, llm: ai.llm, pages: site() });
  s.setClock('2026-04-10T01:00:00Z');
  ok(await s.service.overview(acc));
  const line = (side: 'debit' | 'credit', accountId: string) => ({ side, accountId, amount: 600_000, tax: 'none' as const, taxAmount: 0, invoice: null });
  for (let m = '2026-01'; m <= '2026-03'; m = bkShiftMonth(m, 1)) {
    await s.store.addEntry('t1', { date: `${m}-10`, party: '架空商事', memo: '', source: 'manual', sourceId: '', decided: 'user', reason: '', lines: [line('debit', 'cash'), line('credit', 'sales')] } as never);
    assert.ok(await s.store.closeMonth('t1', { month: m, status: 'closed', closedBy: 'acc', closedAt: `${m}-28T00:00:00Z` } as never, await s.store.fingerprint('t1', m)));
  }
  ok(await s.service.income.setOwner(boss, 'staff'));
  const ask = async (user = acc, input: object = { question: '見本の質問' }): Promise<BkTaxRecord> => { const r = ok(await s.service.question(user, input)); assert.ok('tax' in r, JSON.stringify(r)); return r.tax; };
  return { s, ask, ...ai };
}
const PC = { topic: 'asset', area: 'shotoku', values: { thing: 'パソコン', amount: 280_000 }, pages: [], rest: '' };
const READ = { answered: true, conclusion: '10 万円を超えた分を引けます。', cases: [], asks: [], quotes: [{ page: 1, text: MEDICAL_TEXT }] };

test('暮らしの質問では、決まりを聞いているだけなら聞き返さないよう頼み、家族の年収の線を事実として渡す。事業の質問には付けない', async () => {
  const limits = familyPayLimits(outlookTaxRules(2026)!);
  assert.deepEqual(limits, { income: 620_000, salary: 1_360_000, pensionOver65: 1_720_000, pensionUnder65: 1_220_000 });
  const c = await shop({ kind: 'personal', read: READ });
  await c.ask(owner, { question: '離れて暮らす母の扶養の控除は受けられる？' });
  const asked = c.prompts.find((p) => /^あなたは/.test(p))!;
  assert.match(asked, /聞き返さずに、場合ごとの結論を/);
  assert.match(asked, /給与だけなら年 1,360,000 円まで、公的年金だけなら 65 歳以上は年 1,720,000 円まで/);
  const b = await shop({ kind: 'tax', work: { ...PC, topic: 'rule', pages: ['1120'] }, read: READ });
  await b.ask(acc);
  assert.doesNotMatch(b.prompts.find((p) => /^あなたは/.test(p))!, /聞き返さずに、場合ごと|年分の決まり/);
});

test('地方税・社会保険・争いの話に見える質問は、題だけで断らず、国税庁のページを先に探す。答えが無ければ窓口を返す', async () => {
  const work = { ...PC, topic: 'rule', pages: ['1120'] };
  const q = { question: '見本の質問' };
  const found = await shop({ kind: 'outside', outside: 'local', work, read: READ });
  const r = await found.ask(acc, q);
  assert.deepEqual([r.answer.state, r.answer.sources[0]?.url], ['answer', MEDICAL], 'ページに答えがあれば、それで答える');
  const none = { answered: false, conclusion: '', cases: [], asks: [], quotes: [] };
  for (const [outside, where] of [['local', /市区町村と都道府県の窓口/], ['labor', /人事・給与/], ['dispute', /見込みは言えません/]] as const) {
    const c = await shop({ kind: 'outside', outside, work, read: none });
    const a = await c.ask(acc, q);
    assert.equal(a.answer.state, 'outside', outside);
    assert.match(a.answer.conclusion, where);
    assert.ok(c.prompts.some((p) => /^あなたは/.test(p)), 'ページを読んでから返す');
  }
  const asked = await shop({ kind: 'outside', outside: 'local', work, read: { ...READ, cases: [{ text: 'x', holds: 'unknown', treat: 'ask', matters: true }], asks: [{ label: 'どちらですか', choices: [] }] } });
  assert.equal((await asked.ask(acc, q)).answer.state, 'outside', '対象か分からないことのために、聞き返さない');
  const mine = await shop({ kind: 'outside', outside: 'local', work, read: none });
  const m = ok(await mine.s.service.tax.askPersonal(owner, q)).tax;
  assert.deepEqual([m.answer.state, m.id], ['outside', ''], '事業主の質問は残さない');
  const over = await shop({ kind: 'outside', outside: 'overseas', work, read: READ });
  assert.equal((await over.ask(acc, q)).answer.state, 'outside');
  assert.ok(!over.prompts.some((p) => /^あなたは/.test(p)), '海外の話は、ページを探さない');
  // 何の税かと、何を聞いているかを分ける。経費になるかの質問は、どの題でも先に探す
  for (const outside of ['estate', 'overseas'] as const) {
    const cost = await shop({ kind: 'outside', outside, ask: 'cost', work, read: READ });
    assert.equal((await cost.ask(acc, q)).answer.state, 'answer', outside);
  }
  const more = await shop({ kind: 'outside', outside: 'estate', ask: 'cost', work, read: { ...READ, cases: [{ text: 'x', holds: 'unknown', treat: 'ask', matters: true }], asks: [{ label: 'どちらですか', choices: [] }] } });
  assert.equal((await more.ask(acc, q)).answer.state, 'ask', '経費になるかの質問は対象の中なので、足りない事実を聞く');
  const house = await shop({ kind: 'outside', outside: 'estate', ask: 'cost', work, read: none });
  const h = await house.ask(acc, q);
  assert.deepEqual([h.answer.state, h.id], ['outside', ''], '相続や財産の質問は、答えが無くても残さない');
});

test('分からない条件があるのに聞く質問が無いときは、1 度だけ決め直させる。それでも決まらなければ、言い切らない', async () => {
  const open = { ...READ, cases: [{ text: '今年のうちに納める額が決まっている', holds: 'unknown', treat: 'ask', matters: true }] };
  const work = { ...PC, topic: 'rule', pages: ['1120'] };
  const tries = (c: { prompts: string[] }) => c.prompts.filter((p) => p.includes('前の答えでは、分からない条件がある'));
  const c = await shop({ kind: 'tax', work, read: open, again: { ...READ, cases: [{ ...open.cases[0], treat: 'premise' }] } });
  const r = await c.ask(acc);
  assert.deepEqual([r.answer.state, r.answer.cases.map((x) => x.holds)], ['answer', ['assumed']]);
  assert.equal(tries(c).length, 1);
  assert.match(tries(c)[0]!, /決まっていなかった条件: 今年のうちに納める額が決まっている/);
  const still = await shop({ kind: 'tax', work, read: open });
  assert.equal((await still.ask(acc)).answer.state, 'unsure');
  assert.equal(tries(still).length, 1);
  const sure = await shop({ kind: 'tax', work, read: READ });
  assert.equal((await sure.ask(acc)).answer.state, 'answer');
  assert.equal(tries(sure).length, 0);
});

test('事業の質問は、帳簿の担当も聞ける。答えは残り、所得税の額は出ない', async () => {
  const c = await shop({ kind: 'tax', work: PC });
  const r = await c.ask(acc, { question: '28 万円のパソコンを買った。一度に経費にできる？' });
  assert.equal(r.answer.state, 'answer', JSON.stringify(r.answer));
  assert.match(r.answer.conclusion, /全額を今年の経費に/);
  assert.ok(r.id);
  assert.equal(r.personal, undefined);
  assert.equal(ok(await c.s.service.tax.list(acc)).answers.length, 1);
  assert.ok(r.answer.options.every((o) => o.tax === null && o.cash === null));
  assert.ok(!c.prompts.some((p) => /^会社の人/.test(p)));
});

test('暮らしの質問: 事業主と許された人だけに答え、問いも答えも残さない。帳簿の担当・管理者には答えない', async () => {
  const c = await shop({ kind: 'personal', read: READ });
  const q = { question: '医療費はいくらから引ける？' };
  const r = await c.ask(owner, q);
  assert.deepEqual([r.answer.state, r.personal, r.id], ['answer', true, ''], JSON.stringify(r.answer));
  assert.match(r.answer.conclusion, /10 万円を超えた分/);
  assert.equal(r.answer.sources[0]!.url, MEDICAL);
  const before = c.prompts.length;
  const no = await c.ask(acc, q);
  assert.equal(no.answer.state, 'outside');
  assert.match(no.answer.conclusion, /事業主本人と、本人が許した人だけ/);
  assert.equal(c.prompts.length, before + 1, '見られない人のときは、ページを選ばせない');
  assert.equal(ok(await c.s.service.tax.list(acc)).answers.length, 0);
  assert.equal((await c.s.store.listEntries('t1', {})).length, 3, '帳簿は変わらない');
  ok(await c.s.service.income.allow(owner, ['acc']));
  assert.equal((await c.ask(acc, q)).answer.state, 'answer');
});

test('暮らしの質問の続き: それまでの答えを渡し直すと、分け直さずに答える', async () => {
  const c = await shop({ kind: 'personal', read: READ });
  const mine = async (told: unknown) => ok(await c.s.service.tax.askPersonal(owner, { question: '医療費はいくらから引ける？', told })).tax;
  const r = await mine([{ label: '健康保険から戻ったお金はありますか', text: '無い' }, { label: '', text: 'x' }, 7]);
  assert.equal(r.answer.state, 'answer');
  assert.deepEqual(r.facts.map((f) => f.text), ['無い']);
  assert.ok(!c.prompts.some((p) => /の質問を分けて/.test(p)));
  assert.ok(c.prompts.some((p) => p.includes('健康保険から戻ったお金はありますか → 無い')));
  assert.match(String((await c.s.service.tax.askPersonal(acc, { question: '医療費', told: [{ label: 'a', text: 'b' }] }) as { error?: string }).error), /許した人だけ/);
});

test('相続・不動産の売却には答えず、電話相談を伝え、残さない。事実に合わない頼みは断る', async () => {
  const c = await shop({ kind: 'outside', outside: 'estate' });
  const r = await c.ask(acc, { question: '父の土地を相続したら税はいくら？' });
  assert.deepEqual([r.answer.state, r.id], ['outside', '']);
  assert.match(r.answer.help!.menu, /3 番/);
  assert.equal(ok(await c.s.service.tax.list(acc)).answers.length, 0);
  const d = await shop({ kind: 'refuse' });
  assert.equal((await d.ask()).answer.state, 'refused');
});

test('秘書の道具: 帳簿の業務では暮らしの質問に答えない。確定申告の準備の道具は、見られる人だけに答える', async () => {
  const c = await shop({ kind: 'personal', read: READ });
  const call = async (name: string, userId: string, args: object, over: object = {}) => await ACCOUNTING_TOOLS.find((t) => t.name === name)!.invoke(args as never, { tenantId: 't1', userId, accounting: { service: c.s.service }, ...over } as never) as { available: boolean; reason?: string; state?: string; profit?: unknown; note?: string; income_tax?: unknown };
  const q = { question: '医療費はいくらから引ける？' };
  const desk = await call('accounting.tax', 'staff', q);
  assert.deepEqual([desk.available, /確定申告の準備/.test(desk.reason ?? '')], [false, true], '見られる人にも、この業務では答えない');
  const mine = await call('accounting.income_question', 'staff', { ...q, told: ['戻ったお金=無い'] });
  assert.deepEqual([mine.available, mine.state], [true, 'answer']);
  for (const [user, over] of [['acc', {}], ['staff', { extensionOrigin: 'private' }]] as const) {
    assert.equal((await call('accounting.income_question', user, q, over)).available, false);
    assert.equal((await call('accounting.income_outlook', user, {}, over)).available, false);
  }
  const all = await call('accounting.outlook', 'acc', {});
  assert.deepEqual([all.available, !!all.profit], [true, true], JSON.stringify(all));
  assert.match(all.note ?? '', /事業主と許された人だけ/);
  assert.ok(!/income_tax|resident|insurance/.test(JSON.stringify(all)));
  const o = await call('accounting.income_outlook', 'staff', { measure: 'mutual', amount: 50_000 });
  assert.equal(typeof o.available, 'boolean');
});

test('事業主は、帳簿を見られる人でなくても、自分の所得税を聞ける。事業主が決まっていなければ、だれにも答えない', async () => {
  const c = await shop({ kind: 'personal', read: READ });
  await c.s.saveAccounting({ viewerUserIds: [] });
  assert.ok((await c.s.service.question(owner, { question: 'x' }) as { error?: string }).error, '帳簿は見られない');
  assert.equal(ok(await c.s.service.tax.askPersonal(owner, { question: '医療費はいくらから引ける？' })).tax.answer.state, 'answer');
  const s = setup({ form: 'sole', start: '2026-01', llm: c.llm, pages: site() });
  for (const u of [acc, boss, owner]) assert.ok((await s.service.tax.askPersonal(u, { question: '医療費' }) as { error?: string }).error, u.userId);
});
