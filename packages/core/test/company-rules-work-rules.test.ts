/**
 * @file 就業規則（会社の決まりづくりの段 2）のテスト（仕様書 第63.18.11節）。
 *
 * 必ず書くことの漏れ・法律の下限・答えていない約束・人事の設定からの確かめと案・代表の意見と届出・不利になる直し・ほかの機能とのつながりを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import {
  ARTICLE_89, CompanyRuleService, LAW_SOURCES, LaborCalendar, MemoryCompanyRuleStore, RULE_PARTS, cleanRuleAnswer, composeRule, hrProposalRaw, isRuleError, legalProblems, parseProposal, parseShifts, readAnswers,
  recommendRules, ruleHrFactsFrom, rulePdf, ruleQuestions, worsened, type KnowledgeItem, type LlmProvider, type RuleAnswers, type RuleFacts, type RuleHrFacts,
} from '../src/index.js';
import { DEFAULT_HR_SETTINGS, type CompanyRuleDraftView, type CompanyRuleKind, type HrSettings, type WorkRulesForm } from '@m2office/shared';

const A = (picks: string[] = [], texts: Record<string, string> = {}, numbers: Record<string, number> = {}) => ({ state: 'answered' as const, picks, texts, numbers });
const LATER = { state: 'undecided' as const, picks: [], texts: {}, numbers: {} };
const OMAKASE = { state: 'omakase' as const, picks: [], texts: {}, numbers: {} };

/** 週 40 時間ちょうどの、いちばん短い答え（短い形）。 */
const SHORT: RuleAnswers = {
  kinds: A(['regular']), hours: A(['fixed'], { start: '09:00', end: '18:00' }, { break: 60 }), holidays: A(['sat', 'sun']), overtime: A(['no']), halfDay: A(['no']), payday: A(['next'], {}, { closing: 31, pay: 25 }), allowances: A(['none']), raise: A(['no']),
  bonus: A(['no']), severance: A(['no']), trial: A(['none']), notice: A(['w2']), retirement: A(['none']), childcare: OMAKASE,
};
const NORMAL: RuleAnswers = { ...SHORT, specialLeave: A(['none']), sickLeave: A(['none']), conduct: A(['none']), discipline: A(['no']) };
const facts = (headcount: number, form: WorkRulesForm, hr: RuleHrFacts | null = null): RuleFacts => ({ workRules: false, headcount, form, hr });
const build = (answers: RuleAnswers, f: RuleFacts) => composeRule({ kind: 'work-rules', answers, additions: [], terms: {}, facts: f, company: '見本' });
const mainOf = (answers: RuleAnswers, f: RuleFacts) => build(answers, f).docs[0]!.body;
const hrOf = (over: (s: HrSettings) => void = () => undefined): RuleHrFacts => { const settings = structuredClone(DEFAULT_HR_SETTINGS); settings.enabled = true; over(settings); return { settings, employments: ['regular', 'arbeit'] }; };

test('2 つの形と、どの答えの組み合わせでも、法律で必ず書くことがそろう', () => {
  for (const [form, base, n] of [['short', SHORT, 5], ['normal', NORMAL, 12]] as const) {
    const f = facts(n, form);
    assert.equal(ruleQuestions('work-rules', base, f).length, form === 'short' ? 14 : 18);
    // 問いを 1 つずつ、ほかの選択肢と「おまかせ」「まだ決めていない」に替えて組み立てる
    for (const q of ruleQuestions('work-rules', base, f)) {
      const fields = { yearEnd: '12 月 29 日から 1 月 3 日', summer: '8 月に 3 日', otherName: '見本', when: '7 月', start: '09:00', end: '18:00', shifts: '早番 7:00〜16:00 休憩 60 分\n遅番 13:00〜22:00 休憩 60 分' };
      const numbers = Object.fromEntries(q.allFields.map((x) => [x.id, x.id === 'age' ? 66 : x.id === 'break' ? 60 : x.id === 'pay' ? 25 : 2]));
      const tries = [...q.choices.map((c) => A(q.id === 'holidays' ? ['sat', 'sun', c.id].filter((x, i, a) => a.indexOf(x) === i) : q.id === 'childcare' ? [c.id, c.id === 'shift' ? 'short' : 'shift'] : [c.id], fields, numbers)), OMAKASE, LATER];
      for (const t of tries) {
        const r = cleanRuleAnswer(q, t);
        if (!('answer' in r)) continue;
        const answers = { ...base, [q.id]: r.answer };
        if (legalProblems(answers, f).length) continue;
        const c = build(answers, f);
        assert.deepEqual(c.problems, [], `${form} ${q.id} ${t.picks.join()}${t.state}`);
      }
    }
  }
  // 部品が 1 つ欠けたら、決められない（仕組みの確かめ）
  const covered = new Set(RULE_PARTS['work-rules'].flatMap((p) => p.covers ?? []));
  assert.deepEqual(Object.keys(ARTICLE_89).filter((k) => !covered.has(k as never)), []);
  const without = composeRule({ kind: 'work-rules', answers: SHORT, additions: [], terms: {}, facts: facts(5, 'short'), company: '', parts: RULE_PARTS['work-rules'].filter((p) => !p.covers?.includes('dismissal')) });
  assert.ok(without.problems.some((p) => /第89条/.test(p)));
});

test('法律で必ず書くことは「まだ決めていない」を選べない。会社しか知らないことは「おまかせ」も選べない', () => {
  const qs = ruleQuestions('work-rules', SHORT, facts(5, 'short'));
  const q = (id: string) => qs.find((x) => x.id === id)!;
  for (const id of ['hours', 'holidays', 'overtime', 'payday', 'allowances', 'raise', 'notice', 'retirement', 'childcare']) assert.ok('error' in cleanRuleAnswer(q(id), LATER), id);
  for (const id of ['hours', 'holidays', 'payday']) assert.ok('error' in cleanRuleAnswer(q(id), OMAKASE), id);
  for (const id of ['bonus', 'severance', 'trial']) assert.ok('answer' in cleanRuleAnswer(q(id), LATER), id);
});

test('法律の下限: 割る答えは断り、ちょうどの答えは通す', () => {
  const day = (start: string, end: string, rest: number) => ({ hours: A(['fixed'], { start, end }, { break: rest }) });
  const off = (...picks: string[]) => ({ holidays: A(picks) });
  const cases: [string, RuleAnswers, RuleAnswers, RuleFacts][] = [
    ['1 日 8 時間', day('09:00', '18:01', 60), day('09:00', '18:00', 60), facts(5, 'short')],
    ['休憩 45 分', day('09:00', '15:45', 44), day('09:00', '15:45', 45), facts(5, 'short')],
    ['休憩が要らない 6 時間', day('09:00', '15:01', 0), day('09:00', '15:00', 0), facts(5, 'short')],
    ['週 40 時間', { ...day('09:00', '18:00', 60), ...off('sun') }, { ...day('09:00', '18:00', 60), ...off('sat', 'sun') }, facts(5, 'short')],
    ['週 44 時間の特例', { ...day('09:00', '17:21', 60), ...off('sun', 'special44') }, { ...day('09:00', '17:20', 60), ...off('sun', 'special44') }, facts(9, 'normal')],
    ['特例は 10 人未満だけ', { ...day('09:00', '17:20', 60), ...off('sun', 'special44') }, { ...day('09:00', '16:40', 60), ...off('sun') }, facts(10, 'normal')],
    ['毎週 1 日の休み', off('national'), { ...off('sun'), ...day('09:00', '15:00', 0) }, facts(5, 'short')],
    ['辞めるときの申し出', { notice: A(['days'], {}, { days: 32 }) }, { notice: A(['days'], {}, { days: 31 }) }, facts(5, 'short')],
    ['定年', { retirement: A(['age'], {}, { age: 59 }) }, { retirement: A(['age'], {}, { age: 60 }) }, facts(5, 'short')],
    ['子育て中の働き方', { childcare: A(['shift']) }, { childcare: A(['shift', 'short']) }, facts(5, 'short')],
  ];
  for (const [name, bad, good, f] of cases) {
    assert.ok(legalProblems({ ...SHORT, ...bad }, f).length > 0, `${name}: 割る答え`);
    assert.deepEqual(legalProblems({ ...SHORT, ...good }, f), [], `${name}: ちょうどの答え`);
  }
  // 聞かずに入れる数
  const body = mainOf(NORMAL, facts(12, 'normal'));
  for (const s of ['25%', '50%', '35%', '10 日の有給休暇', '5 日は必ず', '30 日前まで', '全額を']) assert.ok(body.includes(s), s);
  assert.match(mainOf({ ...NORMAL, discipline: A(['yes']) }, facts(12, 'normal')), /平均賃金の 1 日分の半分まで、合わせて、1 か月の給料の 10 分の 1 まで/);
  assert.match(mainOf({ ...SHORT, retirement: A(['r60']) }, facts(5, 'short')), /だれでも、65 歳になるまで/);
});

test('答えていない約束は入らない。処分・休職・特別な休みは、望んだ会社だけ', () => {
  const body = mainOf({ ...NORMAL, bonus: LATER, severance: LATER, specialLeave: LATER, sickLeave: LATER, conduct: LATER, discipline: LATER }, facts(12, 'normal'));
  for (const s of ['賞与は、', '（退職金）', '（会社が決めた休み）', '休職', '減給', '（手当）', '変形', '固定残業']) assert.ok(!body.includes(s), s);
  assert.ok(!mainOf(SHORT, facts(5, 'short')).includes('（決まりを破ったときの処分）'));
});

test('シフトの組: 夜をまたぐ組も読み、読めない行は断る', () => {
  assert.deepEqual(parseShifts('夜勤 22時〜翌7時 休憩60分')?.map((x) => [x.start, x.breakMinutes]), [['22:00', 60]]);
  assert.equal(parseShifts('だいたい朝から夕方まで'), null);
});

test('会話の読み取り: 本人の文に無い時刻や日数は捨てる', async () => {
  const llm = (o: object) => ({ name: 'test', complete: async () => ({ text: JSON.stringify(o), tokensUsed: 1 }) }) as unknown as LlmProvider;
  const qs = ruleQuestions('work-rules', {}, facts(5, 'short'));
  const good = await readAnswers(llm({ hours: A(['fixed'], { start: '09:00', end: '18:00' }, { break: 60 }) }), qs, '9 時から 18 時まで、お昼は 1 時間です');
  assert.deepEqual(Object.keys(good), ['hours']);
  const bad = await readAnswers(llm({ hours: A(['fixed'], { start: '09:00', end: '17:00' }, { break: 45 }) }), qs, '9 時から 18 時まで、お昼は 1 時間です');
  assert.deepEqual(bad, {});
});

test('不利になる直しを見つける。良くなる直しでは出さない', () => {
  const f = facts(12, 'normal');
  const rich: RuleAnswers = { ...NORMAL, holidays: A(['sat', 'sun', 'national']), allowances: A(['commute', 'family']), bonus: A(['yes'], { when: '7 月' }), sickLeave: A(['yes'], {}, { months: 6 }), specialLeave: A(['wedding'], {}, { weddingDays: 5 }), hours: A(['fixed'], { start: '09:00', end: '17:00' }, { break: 60 }) };
  const w = worsened('work-rules', { answers: rich, additions: [] }, { answers: { ...NORMAL, discipline: A(['yes']) }, additions: [] }, f).join('\n');
  for (const s of ['働く時間が増えます', '祝日の休みが無くなります', '通勤手当が無くなります', '家族手当が無くなります', '賞与が無くなります', '籍を残す決まりが無くなります', '結婚の休みが無くなります', '処分ができます']) assert.ok(w.includes(s), s);
  assert.deepEqual(worsened('work-rules', { answers: NORMAL, additions: [] }, { answers: rich, additions: [] }, f), []);
  assert.deepEqual(worsened('expense', { answers: { lodging: A(['limit'], {}, { limit: 9000 }) }, additions: [] }, { answers: { lodging: A(['limit'], {}, { limit: 8000 }) }, additions: [] }, f), ['宿泊の上限が下がります（9,000 円 → 8,000 円）']);
});

test('決めた答えから、人事・給与の設定の案をそのまま作る', () => {
  const settings = structuredClone(DEFAULT_HR_SETTINGS);
  const raw = hrProposalRaw({ a: { ...SHORT, payday: A(['next'], {}, { closing: 20, pay: 5 }), halfDay: A(['yes']), bonus: A(['yes'], { when: '7 月と 12 月' }) }, facts: facts(5, 'short'), company: '' } as never);
  const fields = parseProposal(raw, settings);
  assert.deepEqual(fields.filter((x) => x.problem), []);
  const got = Object.fromEntries(Object.entries(JSON.parse(raw) as Record<string, { value: unknown }>).map(([k, v]) => [k, v.value]));
  assert.deepEqual([got['closingDay'], got['payDay'], got['payMonth'], got['halfDay'], got['workdays']], [20, 5, 'next', true, [1, 2, 3, 4, 5]]);
  assert.match(String(got['bonus']), /7 月と 12 月/);
});

test('勧め: 残業があれば 36 協定、短い形で 10 人になれば直す案内、処分を書けばハラスメントの方針', () => {
  const base = { headcount: 12, expenses: false, hr: false, titles: [] as string[], decided: ['harassment', 'expense', 'approval', 'work-rules', 'information'] as CompanyRuleKind[] };
  assert.deepEqual(recommendRules(base), []);
  assert.deepEqual(recommendRules({ ...base, overtime: true }).map((r) => [r.id, r.required, !!r.link]), [['agreement36', true, true]]);
  assert.deepEqual(recommendRules({ ...base, overtime: true, agreement36Done: true }), []);
  assert.deepEqual(recommendRules({ ...base, shortForm: true }).map((r) => r.id), ['work-rules-upgrade']);
  assert.deepEqual(recommendRules({ ...base, harassmentUnlinked: true }).map((r) => [r.id, r.kind]), [['harassment-link', 'harassment']]);
});

test('部品が挙げる法律は、制度の見張りが見ている（民法を除く）', () => {
  const watched = new Set(LAW_SOURCES.map((s) => s.label));
  const cited = new Set(Object.values(RULE_PARTS).flat().flatMap((p) => p.law.split(/[、,・](?![^（]*）)/).flatMap((x) => /([一-龥ァ-ヶー・]+?法(?:施行規則|施行令)?)(?=\s|第|$)/.exec(x.trim())?.[1] ?? [])));
  assert.ok(cited.size >= 6, [...cited].join());
  for (const law of cited) if (law !== '民法') assert.ok([...watched].some((w) => w.endsWith(law)), `見張っていない法律: ${law}`);
});

// ───────────── 処理 ─────────────

function world(o: { people?: number; hr?: RuleHrFacts | null; reply?: object } = {}) {
  const store = new MemoryCompanyRuleStore();
  const items: KnowledgeItem[] = [];
  const versions: { id: string; title: string; body: string }[] = [];
  const audits: { action: string; detail: unknown }[] = [];
  const decided: { id: string; raw?: string }[] = [];
  const notes: string[] = [];
  const settings = { company: { legalName: '株式会社見本' }, onboarding: { headcount: o.people ?? 5 } as Record<string, unknown>, hr: { enabled: !!o.hr }, expenses: { enabled: false }, aiPolicy: { mode: 'cloud' } };
  const users = [{ id: 'u-admin', email: 'admin@example.com', displayName: '見本 管理', status: 'active', roles: ['admin'] }, { id: 'u-2', email: 'a@example.com', displayName: '見本 花子', status: 'active', roles: ['member'] }];
  const clock = { at: '2026-12-23T03:00:00Z' };
  const repo = {
    getTenantSettings: async () => structuredClone(settings), saveTenantSettings: async (_t: string, _k: string, v: Record<string, unknown>) => { settings.onboarding = v; },
    listKnowledge: async () => items, listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, listUserCompartments: async () => [],
    saveRuleVersion: async (item: KnowledgeItem) => {
      versions.push(item);
      const version = versions.filter((v) => v.id === item.id).length;
      const next = { ...item, category: 'rule', version } as KnowledgeItem;
      const i = items.findIndex((x) => x.id === item.id);
      if (i < 0) items.push(next); else items[i] = next;
      return { version, applied: true };
    },
    getKnowledgeVersion: async () => null, createNotification: async (n: { body: string }) => { notes.push(n.body); }, appendAudit: async (e: { action: string; detail: unknown }) => { audits.push(e); },
  };
  const service = new CompanyRuleService({
    store, repo: repo as never, llmFor: async () => ({ name: 'test', complete: async () => ({ text: JSON.stringify(o.reply ?? {}), tokensUsed: 1 }) }) as unknown as LlmProvider,
    people: async () => null, hr: async () => o.hr ?? null, now: () => new Date(clock.at), onDecided: (_t, id, _v, _b, raw) => { decided.push({ id, ...(raw ? { raw } : {}) }); },
  });
  return { service, store, items, audits, decided, notes, settings, clock, who: { tenantId: 't-a', userId: 'u-admin' } };
}
type World = ReturnType<typeof world>;
const ok = <T extends object>(v: T): Exclude<T, { error: string; status: number }> => { assert.ok(!isRuleError(v), JSON.stringify(v)); return v as never; };
async function fill(w: World, d: CompanyRuleDraftView, answers: RuleAnswers): Promise<CompanyRuleDraftView> {
  let v = d;
  while (v.question) v = ok(await w.service.answer(w.who, v.id, v.question.id, answers[v.question.id]));
  return v;
}

test('10 人以上: 代表の意見を入れるまで決められず、決めると 2 つの社内規程と届出ができる', async () => {
  const w = world({ people: 12 });
  const start = await w.service.start(w.who, 'work-rules');
  assert.deepEqual(start.form, { value: 'normal', fixed: true });
  assert.ok(isRuleError(await w.service.setForm(w.who, start.id, 'short')));
  assert.ok(isRuleError(await w.service.answer(w.who, start.id, 'hours', A(['fixed'], { start: '09:00', end: '19:00' }, { break: 60 }))), '1 日 9 時間は受けない');
  const d = await fill(w, start, NORMAL);
  assert.deepEqual(d.docs.map((x) => x.kind), ['main', 'childcare', 'opinion', 'filing']);
  assert.deepEqual(d.hearing, { on: '', name: '', nameNeeded: true });
  assert.ok(isRuleError(await w.service.decide(w.who, d.id, '2027-01-01')));
  assert.ok(isRuleError(await w.service.setHearing(w.who, d.id, { on: '2026-12-24', name: '見本 次郎' })), '先の日は入れられない');
  ok(await w.service.setHearing(w.who, d.id, { on: '2026-12-22' }));
  assert.ok(isRuleError(await w.service.decide(w.who, d.id, '2027-01-01')), '名前が無い');
  ok(await w.service.setHearing(w.who, d.id, { on: '2026-12-22', name: '見本 次郎' }));
  ok(await w.service.decide(w.who, d.id, '2027-01-01'));
  assert.deepEqual(w.items.map((i) => i.title), ['就業規則', '育児と介護の決まり']);
  assert.doesNotMatch(JSON.stringify(w.audits), /次郎/, '監査に代表の名前を残さない');
  assert.equal(w.decided.length, 1);
  assert.ok(w.decided[0]!.raw, '文書を読ませ直さず、答えから案を作る');
  // 届出: 済むまで労務カレンダーに出る
  const o = await w.service.overview(w.who);
  assert.deepEqual([o.decided[0]!.filing, o.decided[0]!.related[0]!.title], [{ filedOn: null }, '育児と介護の決まり']);
  assert.deepEqual((await w.service.filings('t-a', '2026-12-23')).map((x) => [x.kind, x.date, x.overdue]), [['work-rules-filing', '2027-01-01', false]]);
  assert.equal((await w.service.filings('t-a', '2027-01-02'))[0]!.overdue, true);
  ok(await w.service.setFiled(w.who, d.id, true));
  assert.deepEqual(await w.service.filings('t-a', '2027-01-02'), []);
  assert.equal((await w.service.overview(w.who)).decided[0]!.filing!.filedOn, '2026-12-23');
  // 知らせは 2 つの決まりを開け、従業員は育児と介護の決まりも読める
  ok(await w.service.notify(w.who, d.id, '読んでください', { mail: false }));
  assert.equal(w.notes[0]!.match(/\/rules\//g)!.length, 2);
  assert.match((await w.service.read({ tenantId: 't-a', userId: 'u-2' }, w.items[1]!.id))!.body, /育児休業/);
});

test('10 人未満: 短い形で始まり、名前は求めない。直すと同じ 2 つの規程の次の版になり、不利な直しのわけが知らせに入る', async () => {
  const w = world({ people: 5 });
  const start = await w.service.start(w.who, 'work-rules');
  assert.deepEqual([start.form, start.total], [{ value: 'short', fixed: false }, 14]);
  assert.equal(ok(await w.service.setForm(w.who, start.id, 'normal')).total, 18);
  ok(await w.service.setForm(w.who, start.id, 'short'));
  const d = await fill(w, start, { ...SHORT, bonus: A(['yes'], { when: '7 月と 12 月' }) });
  assert.equal(d.hearing!.nameNeeded, false);
  assert.deepEqual(d.docs.map((x) => x.kind), ['main', 'childcare']);
  ok(await w.service.setHearing(w.who, d.id, { on: '2026-12-23' }));
  ok(await w.service.decide(w.who, d.id, '2026-12-23'));
  assert.equal((await w.service.overview(w.who)).decided[0]!.filing, null);
  const ids = w.items.map((i) => i.id);
  const again = await w.service.start(w.who, 'work-rules');
  assert.equal(again.hearing, null, '働き方を変えていなければ、意見は要らない');
  ok(await w.service.askAgain(w.who, again.id, 'bonus'));
  const worse = ok(await w.service.answer(w.who, again.id, 'bonus', A(['no'])));
  assert.deepEqual(worse.worse, ['賞与が無くなります']);
  ok(await w.service.setChange(w.who, again.id, { who: '全員', why: '売上が減ったため' }));
  w.clock.at = '2026-12-24T03:00:00Z';
  ok(await w.service.decide(w.who, again.id, '2027-04-01'));
  assert.deepEqual(w.items.map((i) => [ids.includes(i.id), i.version]), [[true, 2], [true, 2]]);
  assert.match((await w.service.overview(w.who)).decided[0]!.message, /対象の人: 全員\nわけ: 売上が減ったため/);
  // 10 人になったら、足りない問いだけを聞く
  w.settings.onboarding['headcount'] = 11;
  assert.ok((await w.service.overview(w.who)).recommendations.some((r) => r.id === 'work-rules-upgrade'));
  const grown = await w.service.start(w.who, 'work-rules');
  assert.deepEqual([grown.form!.value, grown.total - grown.step + 1], ['normal', 4]);
});

test('人事の設定にある答えは、まとまりの頭で 1 度に確かめ、外したものだけを聞く', async () => {
  const hr = hrOf((s) => { s.pay.closingDay = 20; s.pay.payDay = 5; s.pay.payMonth = 'next'; });
  const w = world({ hr });
  const d = await w.service.start(w.who, 'work-rules');
  assert.equal(d.preset!.block, '働く時間と休み');
  assert.deepEqual(d.preset!.items.map((i) => i.question.id).sort(), ['halfDay', 'holidays', 'kinds', 'overtime']);
  const next = ok(await w.service.acceptPreset(w.who, d.id, ['kinds', 'overtime', 'halfDay']));
  assert.equal(next.preset, null);
  assert.deepEqual(next.answered.map((a) => a.question.id).sort(), ['halfDay', 'kinds', 'overtime']);
  assert.equal(next.question!.id, 'hours');
  // 「このままで」は AI を使わずに受ける
  let v = ok(await w.service.answer(w.who, d.id, 'hours', SHORT['hours']));
  v = ok(await w.service.answer(w.who, d.id, 'holidays', SHORT['holidays']));
  assert.equal(v.preset!.block, 'お金');
  v = ok(await w.service.answerText(w.who, d.id, 'はい、このままでお願いします'));
  assert.ok(v.answered.some((a) => a.question.id === 'payday' && /20/.test(a.text)));
  assert.equal(v.preset, null);
});

test('人事を使っていない会社の設定は、答えとして出さない', async () => {
  const store = { listEmployees: async () => [] };
  const repo = (enabled: boolean) => ({ getTenantSettings: async () => ({ hr: { ...DEFAULT_HR_SETTINGS, enabled } }) }) as never;
  assert.equal(await ruleHrFactsFrom(store as never, repo(false))('t-a'), null);
  assert.ok((await ruleHrFactsFrom(store as never, repo(true))('t-a'))!.settings);
  assert.equal((await world().service.start({ tenantId: 't-a', userId: 'u-admin' }, 'work-rules')).preset, null);
});

test('決裁の基準で任せた額を超えたときだけ、社長が決めることを示す', async () => {
  const w = world();
  const d = await fill(w, await w.service.start(w.who, 'approval'), { delegate: A(['yes'], { person: '店長' }), limit: A([], {}, { amount: 10_000 }), always: A(['loan']), absence: A(['wait']), recurring: A(['once']) });
  assert.equal(await w.service.presidentDecides('t-a', 99_999), false, '下書きは効かない');
  ok(await w.service.decide(w.who, d.id, '2026-12-23'));
  assert.deepEqual([await w.service.presidentDecides('t-a', 10_000), await w.service.presidentDecides('t-a', 10_001)], [false, true]);
});

test('労務カレンダーに、就業規則の届出が日付の順で入る', async () => {
  const cal = new LaborCalendar({
    hrStore: { listEmployees: async () => [], listTasks: async () => [] } as never, payrollStore: { monthlyTotals: async () => [], listRuns: async () => [] } as never, attendance: {} as never,
    repo: { getTenantSettings: async () => ({ hr: { ...structuredClone(DEFAULT_HR_SETTINGS), enabled: true } }) } as never, now: () => new Date('2026-12-23T03:00:00Z'),
    filings: async () => [{ date: '2027-01-01', kind: 'work-rules-filing', title: '就業規則の届出', detail: '' }, { date: '2028-01-01', kind: 'work-rules-filing', title: '先の届出', detail: '' }],
  });
  const items = await cal.list('t-a', 30);
  assert.deepEqual(items.filter((i) => i.kind === 'work-rules-filing').map((i) => i.title), ['就業規則の届出']);
  assert.deepEqual(items.map((i) => i.date), items.map((i) => i.date).sort());
});

test('意見書の用紙は 1 枚に収まる', async () => {
  const docs = build(NORMAL, facts(12, 'normal')).docs;
  for (const kind of ['opinion', 'filing'] as const) assert.equal((await PDFDocument.load(await rulePdf(docs.find((x) => x.kind === kind)!, { company: '見本', draft: false }))).getPageCount(), 1, kind);
});
