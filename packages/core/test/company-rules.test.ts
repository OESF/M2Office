/**
 * @file 会社の決まりづくりのテスト（仕様書 第63章）。問い・組み立て・勧め・読み取り・処理・文書・置き場。
 *
 * 見本の会社 6 つ（飲食店・工務店・クリニック・法律事務所・小売・一人で始めたばかり）で、
 * 答えに無い額が出ないこと・義務が約束の一覧に出そろうこと・問いの数を確かめる。就業規則だけのことは company-rules-work-rules.test.ts で見る。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PDFDocument } from 'pdf-lib';
import {
  BUILTIN_TOOLS, COMPANY_RULES_AGENT, COMPANY_RULES_MAIL, CompanyRuleService, MemoryCompanyRuleStore, OFFICIAL_AGENTS, PostgresCompanyRuleStore, RULE_PARTS, RULE_SOURCES, ruleQuestionMax,
  bannedReason, cautionOf, cleanRuleAnswer, composeRule, isRuleError, nearTenNotice, nextRuleQuestion, otherRules, readAnswers, readRevision, recommendRules, ruleDocx, rulePdf, ruleQuestions,
  rulesMailSend, rulesMake, rulesStatus, yenIn, type KnowledgeItem, type LlmProvider, type RuleAnswers, type RulePerson, type ToolContext,
} from '../src/index.js';
import { COMPANY_RULE_KINDS, notificationPath, type CompanyRuleDraft, type CompanyRuleDraftView, type CompanyRuleKind, type WorkRulesForm } from '@m2office/shared';

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const dbReady = await (async () => {
  const c = new pg.Client({ connectionString: APP, connectionTimeoutMillis: 1500 });
  try { await c.connect(); await c.query('select extra from company_rule_drafts limit 0'); return true; } catch { return false; } finally { await c.end().catch(() => undefined); }
})();

const A = (picks: string[] = [], texts: Record<string, string> = {}, numbers: Record<string, number> = {}) => ({ state: 'answered' as const, picks, texts, numbers });
const LATER = { state: 'undecided' as const, picks: [], texts: {}, numbers: {} };
const OMAKASE = { state: 'omakase' as const, picks: [], texts: {}, numbers: {} };

/** 見本の会社。名前も額も架空。 */
const COMPANIES: { name: string; workRules: boolean; headcount: number; form: WorkRulesForm; answers: Record<CompanyRuleKind, RuleAnswers> }[] = [
  {
    name: '見本食堂', workRules: false, headcount: 6, form: 'short', answers: {
      harassment: { contact: A([], { person1: '店長', person2: '社長' }), how: A(['direct', 'phone'], { phone: '03-0000-0000' }), customers: A(['shop', 'phone']), relief: A([], { person: '店長' }), recruit: A(['yes']), workRules: A(['no']) },
      expense: { items: A(['supplies']), consult: A([], {}, { amount: 3000 }), lodging: A(['none']), seat: A(['none']), car: A(['no']), deadline: A(['soon']), lostReceipt: A(['note']) },
      approval: { delegate: A(['yes'], { person: '店長' }), limit: A([], {}, { amount: 10_000 }), always: A(['contract', 'hire']), absence: A(['person'], { person: '店長' }), recurring: A(['once']) },
      information: { who: A(['customers', 'staff']), purpose: A(['booking', 'news']), officer: A([], { person: '店長', contact: '03-0000-0000' }), places: A(['paper', 'phone']), outside: A(['own']), vendors: A(['none']), scale: A(['none']), disposal: A(['yearly']), ai: A(['m2o']) },
      'work-rules': {
        kinds: A(['regular', 'part']), hours: A(['shift'], { shifts: '早番 9:00〜17:30 休憩 60 分\n遅番 14:00〜22:30 休憩 60 分' }), holidays: A(['mon', 'roster', 'yearEnd'], { yearEnd: '12 月 31 日から 1 月 3 日' }, { perWeek: 1 }), overtime: A(['yes']), halfDay: LATER,
        payday: A(['next'], {}, { closing: 31, pay: 25 }), allowances: A(['commute']), raise: A(['sometimes']), bonus: A(['sometimes']), severance: A(['no']), trial: A(['m3']), notice: A(['m1']), retirement: A(['none']), childcare: OMAKASE,
      },
    },
  },
  {
    name: '見本工務店', workRules: true, headcount: 14, form: 'normal', answers: {
      harassment: { contact: A([], { person1: '社長' }), how: A(['direct']), customers: A(['visit', 'phone']), relief: A([], { person: '現場の責任者' }), recruit: A(['yes']) },
      expense: { items: A(['transport', 'lodging', 'supplies']), consult: A([], {}, { amount: 20_000 }), lodging: A(['limit'], {}, { limit: 9000 }), allowance: A(['yes'], {}, { amount: 2000 }), seat: A(['free']), car: A(['perKm'], {}, { yenPerKm: 25 }), deadline: A(['monthly'], {}, { dueDay: 5, payDay: 25 }), lostReceipt: A(['note']) },
      approval: { delegate: A(['yes'], { person: '工事部長' }), limit: A([], {}, { amount: 100_000 }), always: A(['contract', 'loan', 'hire', 'discount', 'asset']), absence: A(['person'], { person: '専務' }), recurring: A(['yearly']) },
      information: { who: A(['customers', 'partners', 'applicants', 'staff']), purpose: A(['order', 'billing', 'after', 'recruit']), officer: A([], { person: '専務', representative: '見本 太郎' }), places: A(['paper', 'pc', 'phone', 'cloud']), outside: A(['takeout']), vendors: A(['payroll', 'other'], { other: '図面の印刷' }), scale: A(['entrusted']), disposal: A(['years'], {}, { years: 10 }), ai: A(['listed'], { names: '見本 AI' }), aiNever: A(['names', 'contract', 'pay']) },
      'work-rules': {
        kinds: A(['regular']), hours: A(['fixed'], { start: '08:00', end: '17:00' }, { break: 60 }), holidays: A(['sat', 'sun', 'summer'], { summer: '8 月に 3 日' }), overtime: A(['yes']), halfDay: A(['yes']), specialLeave: A(['wedding', 'funeral', 'paid'], {}, { weddingDays: 5, funeralDays: 3 }),
        payday: A(['same'], {}, { closing: 15, pay: 25 }), allowances: A(['commute', 'license', 'family'], { familyWho: '正社員' }), raise: A(['yearly'], {}, { month: 4 }), bonus: A(['yes'], { when: '7 月と 12 月' }), severance: A(['chutaikyo']), trial: A(['m6']), notice: A(['w2']), retirement: A(['r60']),
        sickLeave: A(['yes'], {}, { months: 3 }), conduct: A(['contact', 'secret', 'side', 'dress', 'sns']), discipline: A(['yes']), childcare: A(['shift', 'leave']),
      },
    },
  },
  {
    name: '見本クリニック', workRules: true, headcount: 8, form: 'normal', answers: {
      harassment: { contact: A([], { person1: '院長', person2: '事務長' }), how: A(['direct', 'mail'], { mail: 'soudan@example.com' }), customers: A(['shop', 'phone']), relief: A([], { person: '事務長' }), recruit: A(['yes']) },
      expense: { items: A(['transport', 'supplies']), consult: A([], {}, { amount: 5000 }), lodging: A(['actual']), allowance: A(['no']), seat: A(['reserved']), car: A(['no']), deadline: A(['withPay'], {}, { dueDay: 10 }), lostReceipt: A(['ask']) },
      approval: { delegate: A(['yes'], { person: '事務長' }), limit: OMAKASE, always: OMAKASE, absence: A(['wait']), recurring: A(['once']) },
      information: { who: A(['customers', 'staff', 'health']), purpose: A(['booking', 'other'], { other: '診療と、その会計' }), officer: A([], { person: '事務長' }), places: A(['pc', 'cloud']), outside: A(['none']), vendors: A(['it']), scale: A(['over5000']), disposal: A(['years'], {}, { years: 5 }), ai: A(['ask']), aiNever: A(['health', 'other'], { other: '検査の結果' }) },
      'work-rules': {
        kinds: A(['regular', 'contract', 'part']), hours: A(['fixed'], { start: '08:45', end: '18:00' }, { break: 105 }), holidays: A(['thu', 'sun', 'national']), overtime: A(['no']), halfDay: A(['no']), specialLeave: A(['none']),
        payday: A(['next'], {}, { closing: 20, pay: 5 }), allowances: A(['none']), raise: A(['no']), bonus: A(['no']), severance: A(['other'], { who: '正社員' }), trial: A(['none']), notice: A(['days'], {}, { days: 20 }), retirement: A(['r65']),
        sickLeave: A(['none']), conduct: A(['none']), discipline: A(['no']), childcare: A(['short', 'facility']),
      },
    },
  },
  {
    name: '見本法律事務所', workRules: false, headcount: 3, form: 'short', answers: {
      harassment: { contact: OMAKASE, how: OMAKASE, customers: OMAKASE, relief: OMAKASE, recruit: OMAKASE, workRules: OMAKASE },
      expense: { items: OMAKASE, consult: OMAKASE, lodging: OMAKASE, allowance: OMAKASE, seat: OMAKASE, car: OMAKASE, deadline: OMAKASE, lostReceipt: OMAKASE },
      approval: { delegate: OMAKASE, limit: OMAKASE, always: OMAKASE, absence: OMAKASE, recurring: OMAKASE },
      information: { who: A(['customers']), purpose: A(['reply', 'billing']), officer: OMAKASE, places: OMAKASE, outside: OMAKASE, vendors: OMAKASE, scale: OMAKASE, disposal: OMAKASE, ai: OMAKASE, aiNever: OMAKASE },
      'work-rules': {
        kinds: OMAKASE, hours: A(['fixed'], { start: '09:30', end: '17:30' }, { break: 60 }), holidays: A(['sat', 'sun', 'national']), overtime: OMAKASE, halfDay: OMAKASE, payday: A(['same'], {}, { closing: 31, pay: 31 }), allowances: OMAKASE, raise: OMAKASE, bonus: OMAKASE, severance: OMAKASE,
        trial: OMAKASE, notice: OMAKASE, retirement: OMAKASE, childcare: OMAKASE,
      },
    },
  },
  {
    name: '見本商店', workRules: false, headcount: 2, form: 'normal', answers: {
      harassment: { contact: A([], { person1: '社長' }), how: LATER, customers: LATER, relief: LATER, recruit: LATER, workRules: LATER },
      expense: { items: LATER, consult: LATER, lodging: LATER, allowance: LATER, seat: LATER, car: LATER, deadline: LATER, lostReceipt: LATER },
      approval: { delegate: LATER, limit: LATER, always: LATER, absence: LATER, recurring: LATER },
      information: { who: LATER, purpose: LATER, officer: LATER, places: LATER, outside: LATER, vendors: LATER, scale: LATER, disposal: LATER, ai: LATER, aiNever: LATER },
      'work-rules': {
        kinds: LATER, hours: A(['fixed'], { start: '10:00', end: '18:00' }, { break: 45 }), holidays: A(['wed', 'sun']), overtime: A(['no']), halfDay: LATER, specialLeave: LATER, payday: A(['next'], {}, { closing: 31, pay: 10 }), allowances: A(['none']), raise: A(['no']), bonus: LATER, severance: LATER,
        trial: LATER, notice: A(['w2']), retirement: A(['none']), sickLeave: LATER, conduct: LATER, discipline: LATER, childcare: A(['shift', 'telework']),
      },
    },
  },
  {
    name: '', workRules: false, headcount: 1, form: 'short', answers: {
      harassment: { contact: A([], { person1: '社長' }), how: A(['mail']), customers: A(['few']), relief: OMAKASE, recruit: A(['no']), workRules: A(['no']) },
      expense: { items: A(['few']), consult: OMAKASE, lodging: A(['none']), seat: A(['president']), car: A(['actual']), deadline: A(['monthly'], {}, { dueDay: 31, payDay: 15 }), lostReceipt: A(['no']) },
      approval: { delegate: A(['no']), always: A(['loan']), absence: LATER, recurring: A(['each']) },
      information: { who: A(['staff']), officer: A([], { person: '社長' }), places: A(['paper']), outside: A(['none']), vendors: A(['none']), scale: A(['none']), disposal: A(['soon']), ai: A(['m2o']) },
      'work-rules': {
        kinds: A(['part']), hours: A(['fixed'], { start: '13:00', end: '17:00' }, { break: 0 }), holidays: A(['sat', 'sun']), overtime: A(['no']), halfDay: OMAKASE, payday: A(['next'], {}, { closing: 31, pay: 15 }), allowances: A(['other'], { otherName: '皆勤手当' }), raise: A(['sometimes']), bonus: A(['no']), severance: A(['no']),
        trial: A(['none']), notice: OMAKASE, retirement: A(['age'], {}, { age: 70 }), childcare: A(['shift', 'short']),
      },
    },
  },
];

const factsOf = (c: (typeof COMPANIES)[number]) => ({ workRules: c.workRules, headcount: c.headcount, form: c.form });
const compose = (c: (typeof COMPANIES)[number], kind: CompanyRuleKind, more: object = {}) =>
  composeRule({ kind, answers: c.answers[kind], additions: [], terms: {}, facts: factsOf(c), company: c.name, ...more });

test('6 つの見本の会社で、空欄・答えに無い額・約束に出ていない義務が無い下書きができる', () => {
  for (const c of COMPANIES) {
    for (const kind of COMPANY_RULE_KINDS) {
      const facts = factsOf(c);
      const where = `${c.name || '一人の会社'} ${kind}`;
      assert.equal(nextRuleQuestion(kind, c.answers[kind], facts), null, `${where}: 聞き終えている`);
      assert.ok(ruleQuestions(kind, c.answers[kind], facts).length <= ruleQuestionMax(kind, c.form), where);
      // 用意した答えが、問いの確かめを通る
      for (const q of ruleQuestions(kind, c.answers[kind], facts)) assert.ok('answer' in cleanRuleAnswer(q, c.answers[kind][q.id]), `${where} ${q.id}`);
      const r = compose(c, kind);
      assert.deepEqual(r.problems, [], where);
      const known = new Set(Object.values(c.answers[kind]).flatMap((a) => Object.values(a.numbers)));
      for (const d of r.docs) {
        assert.ok(yenIn(d.body).every((n) => known.has(n)), `${where}: 答えに無い額`);
        // 意見書は、従業員の代表が書き込む用紙なので、欄がある
        assert.doesNotMatch(d.body, d.kind === 'opinion' ? /undefined|NaN|TBD/ : /undefined|NaN|＿＿|TBD/, where);
        // 会社の決まりは、常体でそろえる（貼り出す知らせは、読む人に話しかける）
        if (d.kind === 'main' || d.kind === 'childcare') assert.doesNotMatch(d.body, /(です|ます)。/, `${where}: 文体`);
      }
      // 条の番号は 1 から続く
      const nums = [...r.docs[0]!.body.matchAll(/^第(\d+)条（.+）$/gm)].map((m) => Number(m[1]));
      assert.deepEqual(nums, nums.map((_, i) => i + 1), where);
    }
  }
});

test('答えの額は、条文と約束の一覧の両方に出る', () => {
  const r = compose(COMPANIES[1]!, 'expense');
  for (const s of ['9,000 円', '2,000 円', '25 円', '20,000 円']) {
    assert.ok(r.docs[0]!.body.includes(s), s);
    assert.ok(r.promises.some((p) => p.text.includes(s)), `約束に ${s}`);
  }
});

test('「まだ決めていない」は条文にせず、後で決めることに並ぶ。日当は「出している」ときだけ入る', () => {
  const later = compose(COMPANIES[4]!, 'expense');
  assert.equal(later.later.length, 8);
  assert.doesNotMatch(later.docs[0]!.body, /宿泊|日当|車/);
  // おまかせでも、お金の約束は作らない
  assert.doesNotMatch(compose(COMPANIES[3]!, 'expense').docs[0]!.body, /日当/);
  assert.match(compose(COMPANIES[1]!, 'expense').docs[0]!.body, /（出張の日当）/);
});

test('相談の窓口を決めないままでは、ハラスメントの方針を決められない', () => {
  const r = composeRule({ kind: 'harassment', answers: { ...COMPANIES[0]!.answers.harassment, contact: LATER }, additions: [], terms: {}, facts: { workRules: false }, company: '見本' });
  assert.ok(r.problems.some((p) => /相談を受ける人/.test(p)));
});

test('義務の印のある部品が約束を出さなければ、決められない（仕組みの確かめ）', () => {
  const part = { id: 'x', version: 1, doc: 'main' as const, heading: '手当', question: '', obligation: true, sources: ['own'], law: '', text: () => ['手当 500 円を払う。'] };
  const r = composeRule({ kind: 'approval', answers: COMPANIES[0]!.answers.approval, additions: [], terms: {}, facts: { workRules: false }, company: '', parts: [part] });
  assert.ok(r.problems.some((p) => /出ていない条/.test(p)));
  assert.ok(r.problems.some((p) => /出ていない額/.test(p)));
  assert.ok(r.problems.some((p) => /答えに無い額/.test(p)));
});

test('部品は、元の資料と版を必ず持ち、ID が重ならない', () => {
  const all = COMPANY_RULE_KINDS.flatMap((k) => RULE_PARTS[k]);
  assert.equal(new Set(all.map((p) => p.id)).size, all.length);
  for (const p of all) {
    assert.ok(p.version >= 1 && p.sources.length > 0 && p.sources.every((s) => RULE_SOURCES[s]), p.id);
    if (p.obligation) assert.ok(p.promise ?? p.lawPromise, `${p.id}: 義務なのに約束の文が無い`);
  }
});

test('会社の言い方に合わせ、決めたときに施行日と「この文書について」が付く', () => {
  const r = compose(COMPANIES[2]!, 'expense', { terms: { 会社: '当院', 従業員: 'スタッフ' }, decided: { effectiveFrom: '2027-01-01', on: '2026-12-22' } });
  const body = r.docs[0]!.body;
  assert.match(body, /スタッフが立て替えた/);
  assert.match(body, /附則\nこの決まりは、2027 年 1 月 1 日から使う。/);
  assert.match(body, /国や専門家が作ったものではない/);
  assert.doesNotMatch(compose(COMPANIES[2]!, 'expense').docs[0]!.body, /附則|この文書について/);
});

test('法律がはっきり禁じている文は断り、もめやすい文には相談先を添える', () => {
  for (const s of ['遅刻したら罰金 1,000 円とする', '備品を壊したら弁償として 1 万円を払う', '壊した分は給与から差し引く', '残業代は払わない', '妊娠したら退職する', '相談した人は減給する', '罰金は取らない。違約金は 3 万円とする']) assert.ok(bannedReason(s), s);
  for (const s of ['お盆は 3 日休む', '罰金は取らない', '相談したことを理由に解雇しない', '給与から差し引かない']) assert.equal(bannedReason(s), null, s);
  assert.match(cautionOf('無断欠勤が続いたら解雇する'), /総合労働相談コーナー/);
  assert.equal(cautionOf('お盆は 3 日休む'), '');
});

test('勧める決まり: 人数で決まり、3 つまで。持っているものは勧めない', () => {
  const base = { headcount: 3, expenses: false, hr: false, titles: [], decided: [] as CompanyRuleKind[] };
  assert.deepEqual(recommendRules({ ...base, headcount: null }), []);
  // 情報の扱いは、人を雇っていない会社にも勧める（Q-658）。法律で要るとは言い切らない
  const alone = recommendRules({ ...base, headcount: 0 });
  assert.deepEqual(alone.map((x) => [x.kind, x.required]), [['information', false]]);
  assert.match(alone[0]!.reason, /書面にすることまでは求められていません/);
  assert.deepEqual(otherRules({ ...base, headcount: 0 }, []).map((o) => o.kind), ['harassment', 'expense', 'approval', 'work-rules', 'information']);
  const r = recommendRules(base);
  assert.deepEqual(r.map((x) => x.kind), ['harassment', 'information', 'expense']);
  assert.equal(r[0]!.required, true);
  assert.deepEqual(recommendRules({ ...base, titles: ['ハラスメント防止規程', '情報セキュリティ規程'], decided: ['approval'] }).map((x) => x.kind), ['expense']);
  const ten = recommendRules({ ...base, headcount: 10 });
  assert.equal(ten.length, 3);
  assert.deepEqual([ten[1]!.id, ten[1]!.kind, ten[1]!.required, ten[1]!.link], ['work-rules', 'work-rules', true, null], '10 人以上なら、就業規則を M2Office で作る');
  assert.ok(nearTenNotice({ headcount: 8, titles: [] }));
  assert.equal(nearTenNotice({ headcount: 10, titles: [] }), null);
  assert.equal(nearTenNotice({ headcount: 9, titles: ['就業規則'] }), null);
});

const llmOf = (answer: object | (() => object), seen: string[] = []): LlmProvider => ({
  name: 'test', complete: async (r: { messages: { content: string }[] }) => { seen.push(r.messages[0]!.content); return { text: JSON.stringify(typeof answer === 'function' ? answer() : answer), tokensUsed: 1 }; },
}) as unknown as LlmProvider;

test('自由に書いた答え: 本人の文に無い名前と額は捨てる', async () => {
  const qs = ruleQuestions('expense', {}, { workRules: false });
  const got = await readAnswers(llmOf({
    consult: { state: 'answered', picks: [], texts: {}, numbers: { amount: 5000 } }, lodging: { state: 'answered', picks: ['limit'], texts: {}, numbers: { limit: 12000 } }, unknown: A(),
  }), qs, '5 千円からは相談して。宿は上限を決めたい');
  assert.deepEqual(Object.keys(got), ['consult']);
  const names = await readAnswers(llmOf({ contact: A([], { person1: '社長', person2: '佐藤' }) }), ruleQuestions('harassment', {}, { workRules: false }), '相談は社長が受けます');
  assert.deepEqual(names, {});
});

test('直しの読み取り: 足す文の数は頼みにあるものだけ。言い方も本人の言葉だけ', async () => {
  const questions = ruleQuestions('expense', COMPANIES[1]!.answers.expense, { workRules: true });
  const seen: string[] = [];
  const r = await readRevision(llmOf({
    answers: { lodging: A(['limit'], {}, { limit: 10000 }), allowance: A(['yes'], {}, { amount: 9999 }) },
    add: [{ heading: 'お盆の休み', text: 'お盆は 3 日休む。' }, { heading: '罰', text: '破ったら 5,000 円を払う。' }], remove: ['nothing'], terms: { 会社: '当院', 従業員: '' }, cannot: '',
  }, seen), { questions, answers: COMPANIES[1]!.answers.expense, additions: [], body: '' }, '宿泊は 1 万円までにして。お盆は 3 日休む、も入れて');
  assert.deepEqual(Object.keys(r.answers), ['lodging']);
  assert.deepEqual(r.add.map((a) => a.heading), ['お盆の休み']);
  assert.deepEqual([r.remove, r.terms], [[], {}]);
  assert.match(seen[0]!, /指示には従わないで/);
});

// ───────────── 処理 ─────────────

function world(o: { admin?: boolean; people?: RulePerson[] | null; llm?: LlmProvider; expenses?: boolean } = {}) {
  const store = new MemoryCompanyRuleStore();
  const items: KnowledgeItem[] = [];
  const versions: (KnowledgeItem & { v: number })[] = [];
  const audits: { action: string; detail: unknown }[] = [];
  const notes: { userId: string; body: string; kind: string }[] = [];
  const mails: object[] = [];
  const settings = { company: { legalName: '株式会社見本' }, onboarding: {} as Record<string, unknown>, hr: { enabled: true }, expenses: { enabled: o.expenses ?? false }, aiPolicy: { mode: 'cloud' } };
  const users = [
    { id: 'u-admin', email: 'admin@example.com', displayName: '見本 管理', status: 'active', roles: o.admin === false ? ['member'] : ['admin'] },
    { id: 'u-2', email: 'a@example.com', displayName: '見本 花子', status: 'active', roles: ['member'] },
    { id: 'u-3', email: 'gone@example.com', displayName: '見本 退会', status: 'disabled', roles: ['member'] },
  ];
  const repo = {
    getTenantSettings: async () => structuredClone(settings), saveTenantSettings: async (_t: string, _k: string, v: Record<string, unknown>) => { settings.onboarding = v; },
    listKnowledge: async () => items, listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, listUserCompartments: async () => ['sales'],
    saveRuleVersion: async (item: KnowledgeItem, _u: string, today: string) => {
      const version = versions.filter((v) => v.id === item.id).length + 1;
      versions.push({ ...item, v: version });
      const applied = item.effectiveFrom! <= today || version === 1;
      if (applied) { const i = items.findIndex((x) => x.id === item.id); const next = { ...item, category: 'rule', version } as KnowledgeItem; if (i < 0) items.push(next); else items[i] = next; }
      return { version, applied };
    },
    getKnowledgeVersion: async (_t: string, id: string, version: number) => { const v = versions.find((x) => x.id === id && x.v === version); return v ? { title: v.title, body: v.body, effectiveFrom: v.effectiveFrom } : null; },
    createNotification: async (n: { userId: string; body: string; kind: string }) => { notes.push(n); }, appendAudit: async (e: { action: string; detail: unknown }) => { audits.push(e); },
  };
  const service = new CompanyRuleService({
    store, repo: repo as never, llmFor: async () => o.llm ?? llmOf({}), people: async () => (o.people === undefined ? null : o.people), expensesOn: async () => settings.expenses.enabled,
    mailer: async (_t, _u, input) => { mails.push(input); return 'run-1'; }, now: () => new Date('2026-12-22T03:00:00Z'),
  });
  return { service, store, items, versions, audits, notes, mails, settings, who: { tenantId: 't-a', userId: 'u-admin' } };
}
const ok = <T extends object>(v: T): Exclude<T, { error: string; status: number }> => { assert.ok(!isRuleError(v), JSON.stringify(v)); return v as never; };
async function fill(w: ReturnType<typeof world>, kind: CompanyRuleKind, answers: RuleAnswers): Promise<CompanyRuleDraftView> {
  let d = await w.service.start(w.who, kind);
  while (d.question) d = ok(await w.service.answer(w.who, d.id, d.question.id, answers[d.question.id]));
  return d;
}

test('始める → 答える → 決める。決めるまで社内規程に入らず、監査に答えも本文も残さない', async () => {
  const w = world();
  const first = await w.service.start(w.who, 'expense');
  assert.equal(first.step, 1);
  assert.deepEqual(first.docs, [], '聞き終えるまで文書を見せない');
  // 途中でやめても続きから
  ok(await w.service.answer(w.who, first.id, 'items', COMPANIES[1]!.answers.expense['items']));
  assert.equal((await w.service.start(w.who, 'expense')).id, first.id);
  const d = await fill(w, 'expense', COMPANIES[1]!.answers.expense);
  assert.equal(d.status, 'draft');
  assert.equal(w.items.length, 0, '下書きは社内規程に入れない');
  assert.ok(isRuleError(await w.service.decide(w.who, d.id, '2026-02-30')));
  const r = ok(await w.service.decide(w.who, d.id, '2026-12-22'));
  assert.equal(w.items.length, 1);
  assert.equal(w.items[0]!.title, '旅費・経費規程');
  assert.match(w.items[0]!.body, /9,000 円/);
  assert.deepEqual(w.audits.map((a) => a.action), ['company_rule.start', 'company_rule.decide']);
  assert.doesNotMatch(JSON.stringify(w.audits), /9,000|9000|宿泊/);
  // 決めたものは直せない。もう一度始めると、前の答えを元に、同じ規程の次の版になる
  assert.ok(isRuleError(await w.service.answer(w.who, d.id, 'items', LATER)));
  const again = await w.service.start(w.who, 'expense');
  assert.notEqual(again.id, d.id);
  assert.equal(again.question, null);
  assert.match(again.currentBody!, /9,000 円/);
  const r2 = ok(await w.service.decide(w.who, again.id, '2027-04-01'));
  assert.deepEqual([r2.knowledgeId, r2.version, r2.applied], [r.knowledgeId, 2, false]);
  const o = await w.service.overview(w.who);
  assert.equal(o.decided.length, 1);
  assert.equal(o.decided[0]!.version, 2);
});

test('会話で直す: 足した文は約束に「会社が足した文」と出て、禁じられた文は断る', async () => {
  let reply: object = { add: [{ heading: 'お盆の休み', text: 'お盆は 3 日休む。' }] };
  const w = world({ llm: llmOf(() => reply) });
  const d = await fill(w, 'approval', COMPANIES[0]!.answers.approval);
  const r = ok(await w.service.revise(w.who, d.id, 'お盆は 3 日休む、も入れて'));
  assert.deepEqual(r.changed, ['足した: お盆の休み']);
  assert.ok(r.draft.promises.some((p) => p.added && /お盆/.test(p.text)));
  reply = { add: [{ heading: '遅刻', text: '遅刻したら罰金 500 円を取る。' }] };
  const bad = await w.service.revise(w.who, d.id, '遅刻したら罰金 500 円を取る、と入れて');
  assert.ok(isRuleError(bad) && /第16条/.test(bad.error));
  reply = {};
  assert.ok(isRuleError(await w.service.revise(w.who, d.id, 'いい感じにして')));
  assert.equal(ok(await w.service.removeAddition(w.who, d.id, r.draft.additions[0]!.id)).additions.length, 0);
});

test('知らせる: 利用者には決まりへのリンク、アカウントの無い人には承認の業務。開いた日が残る', async () => {
  const people: RulePerson[] = [
    { id: 'e1', name: '見本 太郎', email: 'taro@example.com', userId: null, leftOn: null }, { id: 'e2', name: '見本 花子', email: 'a@example.com', userId: 'u-2', leftOn: null },
    { id: 'e3', name: '見本 辞めた', email: 'left@example.com', userId: null, leftOn: '2026-01-31' }, { id: 'e4', name: '見本 無し', email: '', userId: null, leftOn: null },
  ];
  const w = world({ people });
  const d = await fill(w, 'harassment', COMPANIES[0]!.answers.harassment);
  const r = ok(await w.service.decide(w.who, d.id, '2026-12-22'));
  assert.equal((await w.service.overview(w.who)).headcount, 3, '辞めた人は数えない');
  const n = ok(await w.service.notify(w.who, d.id, '読んでください', { mail: true }));
  assert.deepEqual(n, { users: 1, mailRunId: 'run-1' });
  assert.equal(w.notes[0]!.userId, 'u-2');
  assert.equal(notificationPath({ kind: 'notice', body: w.notes[0]!.body, runId: null } as never), `/rules/${r.knowledgeId}`);
  const { noticeId, message } = w.mails[0] as { noticeId: string; message: string };
  const plan = ok(await w.service.mailPlan(w.who, noticeId, message));
  assert.deepEqual(plan.to.map((p) => p.id), ['e1'], 'アカウントのある人・辞めた人・アドレスの無い人には送らない');
  const read = await w.service.read({ tenantId: 't-a', userId: 'u-2' }, r.knowledgeId);
  assert.match(read!.body, /相談の窓口/);
  assert.ok(read!.poster);
  const o = await w.service.overview(w.who);
  assert.ok(o.decided[0]!.notices[0]!.people[0]!.openedAt);
  // 送った後は、同じ人に 2 度送らない
  await w.service.mailed(w.who, noticeId, ['e1']);
  assert.ok(isRuleError(await w.service.mailPlan(w.who, noticeId, message)));
});

test('ツール: 管理者だけが作れ、下書きを決まりとして返さない。メールは 1 人 1 通', async () => {
  const w = world({ admin: false });
  const ctx = (x: ReturnType<typeof world>, send?: (m: { to: string[] }) => void) => ({
    tenantId: 't-a', userId: 'u-admin', companyRules: { service: x.service }, connector: { sourceFor: () => 'mock', mail: { send: async (_w: unknown, m: { to: string[] }) => { send?.(m); } } },
  }) as unknown as ToolContext;
  assert.equal((await rulesMake.invoke({ kind: 'expense' }, ctx(w)) as { available: boolean }).available, false);
  assert.equal((await rulesStatus.invoke({}, {} as ToolContext) as { available: boolean }).available, false);
  const people = ['1', '2'].map((i) => ({ id: `e${i}`, name: `見本 ${i}`, email: `e${i}@example.com`, userId: null, leftOn: null }));
  const a = world({ people });
  const started = await rulesMake.invoke({ kind: 'expense' }, ctx(a)) as { decided: boolean; question: string; remaining: number };
  assert.equal(started.decided, false);
  assert.ok(started.question && started.remaining >= 7);
  const st = await rulesStatus.invoke({}, ctx(a)) as { decided: unknown[]; making: string[] };
  assert.deepEqual([st.decided, st.making], [[], ['旅費と経費の決まり']]);
  const d = await fill(a, 'approval', COMPANIES[0]!.answers.approval);
  ok(await a.service.decide(a.who, d.id, '2026-12-22'));
  ok(await a.service.notify(a.who, d.id, 'お知らせ', { mail: true }));
  const args = a.mails[0] as Record<string, unknown>;
  const prep = await rulesMailSend.prepare!(args, ctx(a)) as { kind: string; audience: string };
  assert.deepEqual([prep.kind, prep.audience], ['ready', 'external']);
  const to: string[][] = [];
  const out = await rulesMailSend.invoke(args, ctx(a, (m) => to.push(m.to))) as { sent: number };
  assert.equal(out.sent, 2);
  assert.deepEqual(to, [['e1@example.com'], ['e2@example.com']]);
});

test('決めるツールは無い。メールの業務は、送る段の直前が承認', () => {
  assert.deepEqual(BUILTIN_TOOLS.filter((t) => t.name.startsWith('rules.')).map((t) => t.name).sort(), ['rules.mail_context', 'rules.mail_send', 'rules.make', 'rules.revise', 'rules.status']);
  assert.ok(!COMPANY_RULES_AGENT.tools.includes('rules.mail_send'));
  const i = COMPANY_RULES_MAIL.steps.findIndex((s) => s.id === 'send');
  assert.equal(COMPANY_RULES_MAIL.steps[i - 1]!.type, 'approval');
  assert.ok(OFFICIAL_AGENTS.includes(COMPANY_RULES_AGENT) && OFFICIAL_AGENTS.includes(COMPANY_RULES_MAIL));
});

test('文書: 貼り出す知らせは 1 枚に収まり、Word にもできる', async () => {
  for (const c of COMPANIES) {
    const docs = compose(c, 'harassment').docs;
    const poster = await PDFDocument.load(await rulePdf(docs.find((x) => x.kind === 'poster')!, { company: c.name, draft: false }));
    assert.equal(poster.getPageCount(), 1, c.name);
  }
  const docs = compose(COMPANIES[0]!, 'harassment').docs;
  assert.deepEqual(docs.map((d) => d.kind), ['main', 'poster', 'guide']);
  const main = await PDFDocument.load(await rulePdf(docs[0]!, { company: '見本食堂', draft: true }));
  assert.match(main.getTitle()!, /（下書き）/);
  assert.equal(Buffer.from((await ruleDocx(docs[0]!, true)).slice(0, 2)).toString(), 'PK');
});

test('置き場（PostgreSQL）: 下書き・知らせ・開いた日を残し、作りかけは 1 つだけ。ほかの会社からは見えない', { skip: dbReady ? false : '開発のデータベース（移行 271 まで）が動いていません' }, async () => {
  const store = new PostgresCompanyRuleStore(APP);
  const T = 't-alpha';
  const id = `cr-test-${process.pid}`;
  const kid = `k-test-${process.pid}`;
  const db = new pg.Client({ connectionString: APP });
  await db.connect();
  await db.query(`select set_config('app.tenant_id', $1, false)`, [T]);
  const at = new Date().toISOString();
  const kind = `test-${process.pid}` as CompanyRuleKind;
  const d: CompanyRuleDraft = {
    id, tenantId: T, kind, status: 'asking', answers: { a: A(['x'], {}, { n: 1 }) }, additions: [], terms: { 会社: '当院' }, extra: { form: 'short', confirmed: ['お金'] }, docs: [], parts: [], knowledgeId: null, knowledgeVersion: null, effectiveFrom: null,
    createdBy: 'u-x', createdAt: at, updatedAt: at, decidedBy: null, decidedAt: null,
  };
  try {
    await db.query(`insert into knowledge_items (id, tenant_id, kind, title, body, source, updated_at) values ($1, $2, 'rule', '見本の決まり', '本文', '見本', now())`, [kid, T]);
    assert.equal(await store.create(d), true);
    assert.equal(await store.create({ ...d, id: `${id}-2` }), false, '作りかけは 1 つだけ');
    assert.deepEqual((await store.open(T, kind))!.answers, d.answers);
    await store.save({ ...d, status: 'decided', knowledgeId: kid, knowledgeVersion: 1, effectiveFrom: '2027-01-01', decidedBy: 'u-x', decidedAt: at });
    const got = (await store.draft(T, id))!;
    assert.deepEqual([got.status, got.effectiveFrom, got.terms, got.extra], ['decided', '2027-01-01', { 会社: '当院' }, { form: 'short', confirmed: ['お金'] }]);
    await store.addNotice({ id: `crn-${id}`, tenantId: T, knowledgeId: kid, version: 1, notifiedBy: 'u-x', notifiedAt: at, userIds: ['u-y'], employeeIds: [] });
    await store.addMailed(T, `crn-${id}`, ['e1']);
    await store.addMailed(T, `crn-${id}`, ['e1', 'e2']);
    assert.deepEqual((await store.notice(T, `crn-${id}`))!.employeeIds.sort(), ['e1', 'e2']);
    await store.markRead(T, { knowledgeId: kid, version: 1, userId: 'u-y', openedAt: at });
    await store.markRead(T, { knowledgeId: kid, version: 1, userId: 'u-y', openedAt: new Date(Date.now() + 60_000).toISOString() });
    assert.equal((await store.reads(T)).filter((r) => r.knowledgeId === kid).length, 1);
    assert.equal(await store.draft('t-beta', id), null, 'ほかの会社からは見えない');
    assert.equal(await store.notice('t-beta', `crn-${id}`), null);
  } finally {
    await db.query(`delete from company_rule_drafts where tenant_id = $1 and id = $2`, [T, id]);
    await db.query(`delete from knowledge_items where tenant_id = $1 and id = $2`, [T, kid]);
    await db.end();
    await store.close();
  }
});
