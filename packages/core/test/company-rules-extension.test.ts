/**
 * @file 会社の決まりづくりの段 3 の後半のテスト（仕様書 第63.19.3節・第63.19.6節）。
 *
 * 経費の実際との食い違い・労働条件の食い違い・クルーが足す決まりの確かめ（見本の「鍵と現金の扱い」）を見る。
 * 労働条件の名前と値が、管理者の画面・記録・知らせ・監査に出ないことも確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import {
  BUILTIN_TOOLS, CompanyRuleService, composeRule, expenseDrifts, extensionRulesFrom, findReviews, isRuleError, loadExtension, MemoryCompanyRuleStore, PostgresCompanyRuleStore, readExtensionRules, rulesMake, rulesStatus,
  ruleTermsFrom, termsBelow, ToolRegistry, checkRules, type ExtensionRule, type KnowledgeItem, type LlmProvider, type RuleAnswers, type RuleReviewInput, type RuleTermsPerson, type ToolContext,
} from '../src/index.js';
import { crewFileKind, crewFileStarter, HR_COMPARTMENT, isExtensionRuleKind, type CompanyRuleDraft, type CompanyRuleDraftView, type ExpenseItem, type ExpenseRule } from '@m2office/shared';

const A = (picks: string[] = [], texts: Record<string, string> = {}, numbers: Record<string, number> = {}) => ({ state: 'answered' as const, picks, texts, numbers });
const LATER = { state: 'undecided' as const, picks: [], texts: {}, numbers: {} };
const OMAKASE = { state: 'omakase' as const, picks: [], texts: {}, numbers: {} };
const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const dbReady = await (async () => {
  const c = new pg.Client({ connectionString: APP, connectionTimeoutMillis: 1500 });
  try {
    await c.connect();
    const r = await c.query(`select 1 from pg_constraint where conname = 'company_rule_drafts_kind_check' and pg_get_constraintdef(oid) like '%200%'`);
    return r.rows.length > 0;
  } catch { return false; } finally { await c.end().catch(() => undefined); }
})();

// ───────────── 経費の実際との食い違い ─────────────

const CATS = [{ id: 'lodging', label: '宿泊費' }, { id: 'meal', label: '会議費' }];
const max = (o: Partial<ExpenseRule> = {}): ExpenseRule => ({
  kind: 'max', categoryIds: ['lodging'], amount: 9000, over: false, per: 'item', days: null, months: null, nextMonthDay: null, condition: '', quote: '宿泊費は 9,000 円までとする', source: '旅費・経費規程「宿泊」', ...o,
}) as ExpenseRule;
/** 出したときに照らした経費（照らした決まりは `then`。後で決まりが変わった場合を作れる）。 */
const spent = (amount: number, then: ExpenseRule, o: Partial<ExpenseItem> = {}): ExpenseItem => {
  const i = { amount, date: '2026-12-01', categoryId: then.categoryIds[0] ?? 'lodging', attendees: '', receipt: null, note: '', submittedAt: '2026-12-02T03:00:00Z', checks: [], ...o } as unknown as ExpenseItem;
  return { ...i, checks: checkRules(i, [then], '2026-12-02') };
};
const drift = (items: ExpenseItem[], r: ExpenseRule) => expenseDrifts(items, [r], CATS).map((d) => [d.count, d.total]);

test('経費: 同じ決まりに合わないものが 3 件以上あり、当たる経費の半分以上のときだけ挙げる', () => {
  const r = max();
  const [over, under] = [spent(12_000, r), spent(8000, r)];
  assert.deepEqual(drift([over, over, over, under, under, under], r), [[3, 6]]);
  assert.deepEqual(drift([over, over, over, under, under, under, under], r), [], '半分に届かない');
  assert.deepEqual(drift([over, over], r), [], '2 件');
  assert.deepEqual(drift([over, over, over, spent(50_000, max({ categoryIds: ['meal'] }))], r), [[3, 3]], 'ほかの費目は数えない');
});

test('経費: 言い切れないものは数えない（条件つき・事前の承認・人数や泊数が分からない・後から変えた決まり）', () => {
  const three = (amount: number, r: ExpenseRule, o: Partial<ExpenseItem> = {}) => drift([1, 2, 3].map(() => spent(amount, r, o)), r);
  assert.deepEqual(three(12_000, max({ condition: '東京のとき' })), []);
  assert.deepEqual(three(12_000, max({ kind: 'approval' } as never)), []);
  const person = max({ per: 'person', amount: 5000, categoryIds: ['meal'] });
  assert.deepEqual([three(12_000, person), three(12_000, person, { attendees: '見本商事 2 名' }), three(9000, person, { attendees: '見本商事 2 名' })], [[], [[3, 3]], []]);
  const night = max({ per: 'night' });
  assert.deepEqual([three(20_000, night), three(20_000, night, { note: '出張 ２泊' }), three(18_000, night, { note: '出張 2 泊' })], [[], [[3, 3]], []]);
  // 前は 15,000 円までだった決まりを、9,000 円までに下げた
  const before = spent(12_000, max({ amount: 15_000 }));
  assert.deepEqual(drift([before, before, before], max()), []);
});

const review = (o: Partial<RuleReviewInput>): RuleReviewInput => ({
  today: '2026-12-23', rules: [], roster: null, workRules: false, people: [], users: [], overtimeUntil: null, hrDiffs: [], company: '見本食堂', aiMode: 'cloud', yearlyOn: null, ...o,
});
test('経費の見直し: 数と決まりだけを見せ、このままにすると、決まりが変わるまで出ない', () => {
  const d = { source: '旅費・経費規程「宿泊」', text: '宿泊費: 上限 9,000 円', quote: '宿泊費は 9,000 円までとする', count: 3, total: 4 };
  const made = { kind: 'expense' as const, title: '旅費・経費規程', knowledgeId: 'k-1', version: 1, answers: {}, facts: { workRules: false }, parts: [], decidedOn: '2026-12-01', promises: [], added: false, short: false, company: null, aiMode: null, hrKnown: [] };
  const see = (x: Partial<typeof d>, rules = [made]) => findReviews(review({ rules, expenseDrifts: [{ ...d, ...x }] }))[0]!;
  const r = see({});
  assert.deepEqual([r.kind, r.ruleKind, r.keepable], ['expense', 'expense', true]);
  assert.match(r.why, /直近 3 か月に 3 件ありました（当たる経費は 4 件）/);
  assert.equal(see({ count: 9, total: 9 }).key, r.key, '件数が増えても、同じ見直し');
  assert.notEqual(see({ text: '宿泊費: 上限 12,000 円' }).key, r.key);
  const other = see({ source: '出張の決まり' });
  assert.equal(other.ruleKind, null);
  assert.match(other.why, /下の一覧の決まりを改定してください/);
});

// ───────────── 労働条件 ─────────────

const WORK: RuleAnswers = {
  kinds: A(['regular', 'part']), hours: A(['fixed'], { start: '09:00', end: '18:00' }, { break: 60 }), holidays: A(['sat', 'sun']), overtime: A(['no']), halfDay: LATER, specialLeave: A(['none']),
  payday: A(['next'], {}, { closing: 31, pay: 25 }), allowances: A(['none']), raise: A(['no']), bonus: A(['no']), severance: A(['no']), trial: A(['m3']), notice: A(['w2']), retirement: A(['none']),
  sickLeave: A(['none']), conduct: A(['none']), discipline: A(['no']), childcare: OMAKASE,
};
const terms = (o: Partial<RuleTermsPerson['terms']> = {}): RuleTermsPerson['terms'] => ({ weeklyHours: 40, weeklyDays: 5, startTime: '09:00', endTime: '18:00', breakMinutes: 60, probationUntil: null, schedule: 'fixed', ...o });
const person = (o: Partial<RuleTermsPerson['terms']> = {}, id = 'e1'): RuleTermsPerson => ({ id, name: '見本 花子', hiredOn: '2026-11-01', terms: terms(o) });
const below = (o: Partial<RuleTermsPerson['terms']>, a = WORK) => termsBelow(a, { workRules: true, headcount: 5 }, person(o), '2026-12-23').below.map((b) => b.field);

test('労働条件: 就業規則がだれにも当てはめる 4 つだけを比べ、時刻や曜日の違いは下回りとしない', () => {
  assert.deepEqual(below({}), []);
  assert.deepEqual(below({ startTime: '13:00', endTime: '22:00', weeklyDays: 4, weeklyHours: 32 }), [], '別の時刻と、休みの日の数');
  assert.deepEqual(below({ weeklyHours: 45 }), ['week']);
  assert.deepEqual(below({ weeklyHours: null, weeklyDays: 6 }), ['week'], '時刻と日数から 48 時間と分かる');
  assert.deepEqual(below({ weeklyHours: 35, weeklyDays: 7 }), ['rest']);
  assert.deepEqual([below({ breakMinutes: 30, endTime: '17:00' }), below({ breakMinutes: 45, endTime: '17:45' }), below({ breakMinutes: 45, endTime: '18:00' })], [['break'], [], ['break']]);
  assert.deepEqual([below({ probationUntil: '2027-04-30' }), below({ probationUntil: '2027-02-01' }), below({ probationUntil: '2026-12-01' })], [['trial'], [], []]);
  assert.deepEqual(below({ probationUntil: '2027-04-30' }, { ...WORK, trial: A(['none']) }), []);
  assert.deepEqual(below({ weeklyHours: 45, schedule: 'annual' }), [], '1 年でならす働き方');
  assert.deepEqual([below({ weeklyHours: 44 }), below({ weeklyHours: 44 }, { ...WORK, holidays: A(['sun', 'special44']) })], [['week'], []], '44 時間の特例');
  assert.equal(termsBelow(WORK, { workRules: true }, person({ weeklyHours: null, weeklyDays: null }), '2026-12-23').known, false);
});

test('労働条件: 事業主・役員・家族・辞めた人は比べない', async () => {
  const e = (id: string, o: object = {}) => ({ id, name: id, hiredOn: '2026-01-01', category: 'employee', employment: 'regular', status: 'active', ...o });
  const store = {
    listEmployees: async () => [e('a'), e('b', { category: 'owner' }), e('c', { employment: 'officer' }), e('d', { category: 'family' }), e('f', { status: 'left' }), e('g')],
    currentTerms: async () => new Map(['a', 'b', 'c', 'd', 'f'].map((id) => [id, terms()])),
  } as never;
  const see = (enabled: boolean) => ruleTermsFrom(store, { getTenantSettings: async () => ({ hr: { enabled } }) } as never)('t-a');
  assert.deepEqual((await see(true))?.map((p) => p.id), ['a']);
  assert.equal(await see(false), null);
});

// ───────────── クルーが足す決まり ─────────────

const DIR = new URL('../../../examples/extensions/keys-and-cash', import.meta.url).pathname;
const RAW = JSON.parse(readFileSync(`${DIR}/company-rules/keys-and-cash.json`, 'utf8')) as Record<string, unknown>;
const ORIGIN = { crew: '鍵と現金の扱い', author: '見本 作者', version: '1.0.0' };
const read = (raw: unknown, name = 'keys-and-cash') => readExtensionRules(new Map([[`company-rules/${name}.json`, JSON.stringify(raw)]]), 'jp.example.keys-and-cash', ORIGIN);
const KEYS = (raw: unknown = RAW): ExtensionRule => { const r = read(raw); assert.deepEqual(r.problems, []); return r.rules[0]!; };
const ANSWERS: RuleAnswers = {
  person: A([], { name: '店長' }), keys: A(['named'], { holders: '社長と店長' }), copy: OMAKASE, cash: A(['register'], {}, { float: 30_000 }), count: OMAKASE, pair: A(['two']),
};
const compose = (answers: RuleAnswers, custom = KEYS()) => composeRule({ kind: custom.kind, answers, additions: [], terms: {}, facts: { workRules: false, custom }, company: '見本食堂', decided: { effectiveFrom: '2027-01-01', on: '2026-12-23' } });
const main = (answers: RuleAnswers, custom?: ExtensionRule) => compose(answers, custom).docs[0]!.body;

test('見本のクルー: 決まりが読め、答えの分だけが条文になり、作った人が文書に書かれる', () => {
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register(t);
  const { pkg, problems } = loadExtension(DIR, registry, {});
  assert.deepEqual(problems, []);
  assert.deepEqual(pkg!.companyRules!.map((r) => [r.kind, r.title, r.questions.length]), [['ext:jp.example.keys-and-cash:keys-and-cash', '鍵と現金の扱い', 6]]);
  assert.ok(isExtensionRuleKind(pkg!.companyRules![0]!.kind));

  const r = compose(ANSWERS);
  assert.deepEqual(r.problems, []);
  assert.match(r.docs[0]!.body, /鍵は、社長と店長だけが持つ。/);
  assert.match(r.docs[0]!.body, /合鍵は、受け持つ人がよいと言ったときだけ作る。/, 'おまかせは、書いてある答え');
  assert.match(r.docs[0]!.body, /クルー「鍵と現金の扱い」（作った人: 見本 作者、第 1\.0\.0 版）が足した部品/);
  assert.doesNotMatch(r.docs[0]!.body, /鍵の箱|1 週間に 1 度|\{/);
  assert.deepEqual(r.promises.map((p) => p.text).filter((t) => /鍵|釣り銭/.test(t)).length, 2);
  assert.ok(r.promises.some((p) => /30,000 円/.test(p.text)));
});

test('見本のクルー: 決めていないことは条文にせず、後で決めることに出す。扱わない現金の条は出ない', () => {
  const later = compose({ ...ANSWERS, person: LATER, cash: LATER });
  assert.deepEqual(later.problems, []);
  assert.deepEqual(later.later, ['受け持つ人', '扱う現金']);
  assert.doesNotMatch(later.docs[0]!.body, /店長に知らせる|釣り銭/);
  assert.doesNotMatch(main({ ...ANSWERS, cash: A(['none']) }), /釣り銭|数え/, '前に答えた数え方も出さない');
  // 選び直した後に残った、前の答えの欄を使わない
  assert.doesNotMatch(main({ ...ANSWERS, keys: A(['box'], { holders: '社長と店長', place: '事務所の箱' }) }), /社長と店長/);
});

/** 見本を少し変えて、断られるわけを見る。 */
const why = (f: (r: Record<string, any>) => void): string => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = structuredClone(RAW);
  f(r);
  return read(r).problems.join('\n');
};
test('クルーの決まり: 就業規則に書くこと・本体の決まり・直に書いた額・約束の無い義務は断る', () => {
  const say = (t: string) => why((r) => { r['parts'][0].text = [t]; });
  for (const t of ['給料から引く。', '無くした人は懲戒の対象とする。', '残業して数える。', '休憩時間に数える。', '守らない人は解雇する。', '守らない人を処分する。', '従業員は水曜日に休みを取る。', '賞与を減らす。']) assert.match(say(t), /就業規則に書くこと/, t);
  for (const t of ['退職するときは鍵を返す。', '定休日にも金庫を見る。', '古い鍵は処分する。', 'けがの手当てをする。', 'お客様が休む椅子を片づける。']) assert.equal(say(t), '', t);
  assert.match(say('1 回 5,000 円までとする。'), /額は文に直に書けません/);
  assert.match(say('鍵の代金は会社が払う。'), /obligation を true/);
  assert.match(why((r) => { delete r['parts'][4].promise; }), /promise（約束の文）が要ります/);
  assert.match(why((r) => { r['title'] = '就業規則'; }), /M2Office にある決まり（.*）と重なります/);
  assert.match(why((r) => { r['title'] = 'お店の経費規程'; }), /重なります/);
});

test('クルーの決まり: 無い問い・答えによる欄・後ろの問いの条件・理由の無い版上げは断る', () => {
  assert.match(why((r) => { r['parts'][0].text = ['{nobody.name}とする。']; }), /問いか欄がありません/);
  assert.match(why((r) => { r['parts'][0].text = ['{keys.holders}が持つ。']; }), /答え named を選んだときだけの欄です/);
  assert.match(why((r) => { r['parts'][0].text = ['{person name}とする。']; }), /差し込みは/);
  assert.match(why((r) => { r['questions'][0].when = { question: 'keys', picked: ['named'] }; }), /前に書いた問い/);
  assert.match(why((r) => { r['parts'][0].when = { question: 'keys', picked: ['nothing'] }; }), /答え nothing がありません/);
  assert.match(why((r) => { r['parts'][0].version = 2; }), /版 2 に上げたわけ/);
  assert.match(why((r) => { r['questions'] = Array.from({ length: 11 }, (_, i) => ({ ...r['questions'][0], id: `q${i}` })); }), /1〜10/);
  assert.match(why((r) => { r['questions'][1].default = ['named']; }), /default/);
  assert.match(read(RAW, 'Keys').problems[0]!, /ファイルの名前/);
  assert.match(readExtensionRules(new Map([['company-rules/a.json', '{']]), 'x', ORIGIN).problems[0]!, /JSON として読めません/);
  assert.equal(readExtensionRules(new Map(Array.from({ length: 6 }, (_, i) => [`company-rules/a${i}.json`, JSON.stringify({ ...RAW, title: `鍵の扱い ${i}` })])), 'x', ORIGIN).problems.length, 1);
});

test('クルーの画面: company-rules/ は宣言として扱い、書き始めの形は確かめを通る', () => {
  assert.deepEqual(crewFileKind('company-rules/keys.json'), { kind: 'declaration', label: '会社の決まり' });
  const start = readExtensionRules(new Map([['company-rules/keys.json', crewFileStarter('company-rules/keys.json', { tables: [], agent: 'a' })]]), 'x', ORIGIN);
  assert.deepEqual(start.problems, []);
});

// ───────────── 処理 ─────────────

function world() {
  const store = new MemoryCompanyRuleStore();
  const items: KnowledgeItem[] = [];
  const out: { notes: { userId: string; kind: string; title: string; body: string }[]; audits: unknown[] } = { notes: [], audits: [] };
  const settings = {
    company: { legalName: '見本食堂', address: '', phone: '', businessForm: 'corporation' }, onboarding: { headcount: 3, overtime: false } as Record<string, unknown>, hr: { enabled: true }, expenses: { enabled: true }, aiPolicy: { mode: 'cloud' },
  };
  const users = [{ id: 'u-admin', email: 'admin@example.com', displayName: '見本 管理', status: 'active', roles: ['admin'] }, { id: 'u-hr', email: 'hr@example.com', displayName: '見本 人事', status: 'active', roles: ['member'] }];
  const state = { at: '2026-12-23T03:00:00Z', crews: [KEYS()] as ExtensionRule[], terms: null as RuleTermsPerson[] | null, hr: ['u-hr'] };
  const versions = new Map<string, number>();
  const service = new CompanyRuleService({
    store, now: () => new Date(state.at), llmFor: async () => ({ name: 'test', complete: async () => ({ text: '{}', tokensUsed: 1 }) }) as unknown as LlmProvider,
    extensionRules: async () => state.crews, terms: async () => state.terms,
    repo: {
      getTenantSettings: async () => structuredClone(settings), saveTenantSettings: async () => undefined, listTenantIds: async () => ['t-a'], listKnowledge: async () => items, listUsers: async () => users,
      findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, listUserCompartments: async (_t: string, id: string) => (state.hr.includes(id) ? [HR_COMPARTMENT] : []), getKnowledgeVersion: async () => null,
      saveRuleVersion: async (item: KnowledgeItem) => {
        const version = (versions.get(item.id) ?? 0) + 1;
        versions.set(item.id, version);
        const next = { ...item, category: 'rule', version } as KnowledgeItem;
        const i = items.findIndex((x) => x.id === item.id);
        if (i < 0) items.push(next); else items[i] = next;
        return { version, applied: true };
      },
      createNotification: async (n: (typeof out.notes)[number]) => { out.notes.push(n); }, appendAudit: async (e: unknown) => { out.audits.push(e); },
    } as never,
  });
  return { service, store, items, state, out, who: { tenantId: 't-a', userId: 'u-admin' } };
}
const ok = <T extends object>(v: T): Exclude<T, { error: string; status: number }> => { assert.ok(!isRuleError(v), JSON.stringify(v)); return v as never; };
async function make(w: ReturnType<typeof world>, kind: Parameters<CompanyRuleService['start']>[1], answers: RuleAnswers): Promise<CompanyRuleDraftView> {
  let v: CompanyRuleDraftView = ok(await w.service.start(w.who, kind as `ext:${string}`));
  while (v.question) v = ok(await w.service.answer(w.who, v.id, v.question.id, answers[v.question.id]));
  if (kind === 'work-rules') ok(await w.service.setHearing(w.who, v.id, { on: w.state.at.slice(0, 10), name: '見本 次郎' }));
  ok(await w.service.decide(w.who, v.id, w.state.at.slice(0, 10)));
  return v;
}

test('クルーの決まり: ほかの決まりにクルーの名前つきで並び、決めると社内規程になる。クルーを外しても文書は残り、直せなくなる', async () => {
  const w = world();
  const kind = w.state.crews[0]!.kind;
  const first = await w.service.overview(w.who);
  assert.deepEqual(first.others.filter((o) => o.from).map((o) => [o.kind, o.label, o.from!.crew]), [[kind, '鍵と現金の扱い', '鍵と現金の扱い']]);
  assert.ok(first.recommendations.every((r) => r.kind !== (kind as never)), '勧めには出さない');
  const v = await make(w, kind, ANSWERS);
  assert.deepEqual([v.label, v.from?.author, v.total], ['鍵と現金の扱い', '見本 作者', 6]);
  assert.equal(w.items[0]!.title, '鍵と現金の扱い');
  assert.deepEqual((await w.service.overview(w.who)).others.filter((o) => o.from), []);

  // 直しかけのまま、クルーを外す
  const again = ok(await w.service.start(w.who, kind));
  w.state.crews = [];
  const o = await w.service.overview(w.who);
  assert.deepEqual([o.drafts, o.decided.map((d) => [d.title, d.revisable])], [[], [['鍵と現金の扱い', false]]]);
  assert.ok(isRuleError(await w.service.start(w.who, kind)));
  assert.equal(await w.service.get(w.who, again.id), null);
  assert.deepEqual((await w.service.status(w.who)).making, []);
  w.state.crews = [KEYS()];
  assert.equal((await w.service.overview(w.who)).drafts.length, 1, '入れ直せば、続きから');
});

test('クルーの決まり: クルーが文を直したら、クルーの直しとして知らせる。法律のこととしては扱わず、このままにできる', async () => {
  const w = world();
  const kind = w.state.crews[0]!.kind;
  await make(w, kind, ANSWERS);
  assert.deepEqual((await w.service.overview(w.who)).reviews, []);
  const raw = structuredClone(RAW) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  raw['changes'] = { night: '夜に無くしたときの知らせ方を足しました' };
  Object.assign(raw['parts'][4], { version: 2, changes: [{ version: 2, change: 'night' }] });
  w.state.crews = [KEYS(raw)];
  const r = (await w.service.overview(w.who)).reviews;
  assert.deepEqual(r.map((x) => [x.kind, x.ruleKind, x.keepable]), [['fix', kind, true]]);
  assert.match(`${r[0]!.title}${r[0]!.why}`, /クルー「鍵と現金の扱い」の新しい文に合わせる夜に無くしたときの知らせ方を足しました（クルーの作った人が書いた説明です）/);
  ok(await w.service.keepReview(w.who, r[0]!.key));
  assert.deepEqual((await w.service.overview(w.who)).reviews, []);
  assert.equal((await w.service.lawNotes('t-a', [w.items[0]!.id])).size, 0);
});

test('秘書: クルーの決まりも、一覧の種類を渡せば始められる。入っていないものは始めない', async () => {
  const w = world();
  const ctx = { tenantId: 't-a', userId: 'u-admin', companyRules: { service: w.service } } as unknown as ToolContext;
  const s = await rulesStatus.invoke({}, ctx) as { fromCrews: { kind: string; title: string }[] };
  assert.deepEqual(s.fromCrews.map((x) => x.title), ['鍵と現金の扱い']);
  assert.equal((await rulesMake.invoke({ kind: s.fromCrews[0]!.kind }, ctx) as { label: string }).label, '鍵と現金の扱い');
  assert.match((await rulesMake.invoke({ kind: 'ext:jp.example.none:x' }, ctx) as { reason: string }).reason, /クルーが入っていない/);
  assert.equal((await rulesStatus.invoke({}, { ...ctx, userId: 'u-hr' }) as { fromCrews?: unknown }).fromCrews, undefined);
});

test('止めているクルーの決まりは返さない', async () => {
  const entries = [{ active: true, pkg: { companyRules: [KEYS()] } }, { active: false, pkg: { companyRules: [KEYS()] } }, { active: true, pkg: {} }];
  assert.equal((await extensionRulesFrom({ forTenant: async () => ({ entries }) } as never)('t-a')).length, 1);
});

test('労働条件: 人事・給与の区画の人にだけ、数だけを知らせる。管理者の画面・記録・監査に、名前と値を残さない', async () => {
  const w = world();
  await make(w, 'work-rules', WORK);
  w.state.terms = [person({ weeklyHours: 45 }), person({ weeklyHours: null, weeklyDays: null }, 'e2')];
  const c = (await w.service.termsCheck('t-a'))!;
  assert.deepEqual(c.items.map((i) => [i.employeeId, i.label, i.have, i.rule]), [['e1', '1 週間に働く時間', '45 時間', '40 時間まで']]);
  assert.deepEqual(c.unknown.map((u) => u.employeeId), ['e2']);
  assert.ok(c.notCompared.length > 0);

  w.state.hr = [];
  assert.deepEqual(await w.service.tick(), { notified: 0 }, '知らせる人がいない');
  assert.equal((await w.service.overview(w.who)).termsTold, false);
  w.state.hr = ['u-hr'];
  w.state.at = '2026-12-24T03:00:00Z';
  assert.deepEqual(await w.service.tick(), { notified: 1 });
  assert.deepEqual(w.out.notes.map((n) => [n.userId, n.kind, n.title]), [['u-hr', 'attendance', '就業規則を下回る労働条件が 1 件あります']]);
  w.state.at = '2026-12-25T03:00:00Z';
  assert.deepEqual(await w.service.tick(), { notified: 0 }, '同じものは 1 度だけ');

  const o = await w.service.overview(w.who);
  assert.deepEqual([o.reviews, o.termsTold], [[], true]);
  assert.deepEqual((await w.service.status(w.who)).reviews, []);
  assert.ok(isRuleError(await w.service.keepReview(w.who, c.items[0]!.key)), '管理者の口からは、このままにできない');
  ok(await w.service.keepTerms({ tenantId: 't-a', userId: 'u-hr' }, c.items[0]!.key));
  assert.deepEqual((await w.service.termsCheck('t-a'))!.items, []);
  assert.equal((await w.service.overview(w.who)).termsTold, false);
  const left = JSON.stringify([w.out, await w.store.reviews('t-a'), o]);
  assert.doesNotMatch(left, /見本 花子|45 時間|"e1"/);
  // 値が変われば、また出す
  w.state.terms = [person({ weeklyHours: 48 })];
  assert.equal((await w.service.termsCheck('t-a'))!.items.length, 1);
  w.state.terms = null;
  assert.equal(await w.service.termsCheck('t-a'), null);
});

test('労働条件: 直した就業規則がまだ始まっていなければ、いま効いている版と比べる', async () => {
  const w = world();
  await make(w, 'work-rules', WORK);
  w.state.terms = [person({ probationUntil: '2027-03-31' })];
  assert.equal((await w.service.termsCheck('t-a'))!.items.length, 1);
  const v = await w.service.start(w.who, 'work-rules');
  ok(await w.service.answer(w.who, v.id, 'trial', A(['m6'])));
  ok(await w.service.setChange(w.who, v.id, { who: '新しく入る人', why: '仕事を覚える時間のため' }));
  ok(await w.service.setHearing(w.who, v.id, { on: '2026-12-23', name: '見本 次郎' }));
  ok(await w.service.decide(w.who, v.id, '2027-01-10'));
  assert.equal((await w.service.termsCheck('t-a'))!.items.length, 1);
  w.state.at = '2027-01-10T03:00:00Z';
  assert.deepEqual((await w.service.termsCheck('t-a'))!.items, []);
});

test('PostgreSQL: 長い ID のクルーの決まりも、下書きとして残せる', { skip: !dbReady && 'データベースか移行 273 がありません' }, async (t) => {
  const store = new PostgresCompanyRuleStore(APP);
  t.after(() => store.close());
  const kind = `ext:jp.example.${'long-name.'.repeat(8)}keys:keys-and-cash` as const;
  const at = '2026-12-23T03:00:00.000Z';
  const d: CompanyRuleDraft = {
    id: `cr-test-${process.pid}-${Date.now()}`, tenantId: 't-beta', kind, status: 'dropped', answers: {}, additions: [], terms: {}, extra: {}, docs: [], parts: [], knowledgeId: null, knowledgeVersion: null, effectiveFrom: null,
    createdBy: 'u-test', createdAt: at, updatedAt: at, decidedBy: null, decidedAt: null,
  };
  t.after(async () => {
    const c = new pg.Client({ connectionString: APP });
    await c.connect();
    await c.query('begin');
    await c.query(`select set_config('app.tenant_id', 't-beta', true)`);
    await c.query('delete from company_rule_drafts where tenant_id = $1 and id = $2', ['t-beta', d.id]);
    await c.query('commit');
    await c.end();
  });
  assert.equal(await store.create(d), true);
  assert.equal((await store.draft('t-beta', d.id))?.kind, kind);
});
