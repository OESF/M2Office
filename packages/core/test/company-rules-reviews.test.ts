/**
 * @file 会社の決まりの見直しと、情報の扱いと AI の使い方のテスト（仕様書 第63.19節）。
 *
 * 部品の版の比べ・会社が変わったこと・1 年の見直し・「このままにする」・1 日 1 通の知らせと、
 * お客様に示す文に「守っていないこと」を書かないこと・漏れたときの手順が秘書の答えの元に入ることを確かめる。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PDFDocument } from 'pdf-lib';
import {
  changedSince, CompanyRuleService, composeRule, DEMO_COMPANY_RULE, findReviews, informationNotes, isRuleError, BUILTIN_TOOLS, LAW_SOURCES, MemoryCompanyRuleStore, overtimeUntilFrom, partsCiting,
  PostgresCompanyRuleStore, reviewsToTell, RULE_CHANGES, RULE_PARTS, rulePdf, rulesStatus,
  type KnowledgeItem, type LlmProvider, type RuleAnswers, type RuleFacts, type RuleHrDiff, type RulePart, type RulePerson, type RuleReviewInput, type ReviewRule, type ToolContext,
} from '../src/index.js';
import { COMPANY_RULE_KINDS, notificationPath, type AttTotals, type CompanyRuleDraftView, type CompanyRuleKind } from '@m2office/shared';

const A = (picks: string[] = [], texts: Record<string, string> = {}, numbers: Record<string, number> = {}) => ({ state: 'answered' as const, picks, texts, numbers });
const LATER = { state: 'undecided' as const, picks: [], texts: {}, numbers: {} };
const TODAY = '2026-12-23';

// ───────────── 部品の版 ─────────────

test('部品の版を上げたら、直したわけが必ずあり、法律のときは施行日と元がある', () => {
  for (const kind of COMPANY_RULE_KINDS) {
    for (const p of RULE_PARTS[kind]) {
      const has = new Set((p.changes ?? []).map((c) => c.version));
      for (let v = 2; v <= p.version; v += 1) assert.ok(has.has(v), `${p.id}: 第 ${v} 版のわけ（changes）がありません`);
      for (const c of p.changes ?? []) assert.ok(c.version <= p.version && RULE_CHANGES[c.change], `${p.id}: ${c.change} が changes.ts にありません`);
    }
  }
  for (const [id, c] of Object.entries(RULE_CHANGES)) {
    assert.ok(c.what, id);
    if (c.kind === 'law') assert.ok(c.effectiveFrom && c.law && /^https:\/\/(laws\.e-gov|www\.[a-z.]+)\.go\.jp\//.test(c.url), `${id}: 施行日・法令・公式の場所`);
  }
});

const part = (id: string, version: number, o: Partial<RulePart> = {}): RulePart => ({
  id, version, doc: 'main', heading: '見出し', question: '', obligation: false, sources: ['own'], law: '', text: () => ['文。'], ...o,
});
const rule = (o: Partial<ReviewRule> = {}): ReviewRule => ({
  kind: 'expense', title: '旅費・経費規程', knowledgeId: 'k-1', version: 1, answers: {}, facts: { workRules: false }, parts: [{ id: 'a', version: 1 }], decidedOn: '2026-12-01', promises: ['約束 1'], added: false, short: false,
  company: null, aiMode: null, hrKnown: [], ...o,
});
const none = Object.fromEntries(COMPANY_RULE_KINDS.map((k) => [k, []])) as unknown as Record<CompanyRuleKind, RulePart[]>;
const input = (o: Partial<RuleReviewInput> = {}): RuleReviewInput => ({
  today: TODAY, rules: [], roster: null, workRules: false, people: [], users: [], overtimeUntil: null, hrDiffs: [], company: '株式会社見本', aiMode: 'cloud', yearlyOn: null, parts: none, changes: {}, ...o,
});
const CHANGES = {
  law1: { kind: 'law' as const, effectiveFrom: '2027-04-01', what: '見本のことが変わります。', law: '見本法 第1条（令和 8 年法律第 1 号）', url: 'https://laws.e-gov.go.jp/law/x' },
  fix1: { kind: 'fix' as const, effectiveFrom: null, what: '数え方の間違いを直しました。', law: '', url: '' },
  say1: { kind: 'wording' as const, effectiveFrom: null, what: '言い方を直しました。', law: '', url: '' },
};

test('版を比べて、法律と誤りだけを知らせる。言い方だけの直しは知らせず、直した部品で決めた会社には出ない', () => {
  const parts = { ...none, expense: [part('a', 4, { changes: [{ version: 2, change: 'say1' }, { version: 3, change: 'law1' }, { version: 4, change: 'fix1' }] })] };
  const r = findReviews(input({ rules: [rule({ added: true })], parts, changes: CHANGES }));
  assert.deepEqual(r.map((x) => [x.kind, x.due, x.keepable]), [['law', '2027-04-01', false], ['fix', null, false]]);
  assert.match(r[0]!.why, /見本のことが変わります。2027 年 4 月 1 日から変わります（見本法 第1条（令和 8 年法律第 1 号））。会社が足した文は、確かめていません。/);
  assert.deepEqual(findReviews(input({ rules: [rule({ parts: [{ id: 'a', version: 4 }] })], parts, changes: CHANGES })), []);
  assert.deepEqual(findReviews(input({ rules: [rule({ parts: [{ id: 'a', version: 3 }] })], parts, changes: CHANGES })).map((x) => x.kind), ['fix']);
});

test('後から足した部品は、その会社の答えに当てはまるか、まだ聞いていない問いのときだけ挙げる', () => {
  const born = { changes: [{ version: 1, change: 'law1' }] };
  const parts = [part('a', 1), part('b', 1, { ...born, question: 'q', when: (c) => c.a['q']?.picks.includes('yes') ?? false })];
  const see = (answers: RuleAnswers) => changedSince(rule({ answers }), parts);
  assert.deepEqual([see({ q: A(['yes']) }), see({ q: A(['no']) }), see({})], [['law1'], [], ['law1']]);
  assert.deepEqual(changedSince(rule(), [part('a', 1), part('new', 1)]), [], '記録の無い部品は挙げない');
});

test('施行日の 30 日前に、1 度だけもう一度知らせる。届いたときに 30 日を切っていれば 1 度だけ', () => {
  const parts = { ...none, expense: [part('a', 2, { changes: [{ version: 2, change: 'law1' }] })] };
  const found = findReviews(input({ rules: [rule()], parts, changes: CHANGES }));
  const rec = (o: object = {}) => [{ tenantId: 't', key: found[0]!.key, kind: 'law' as const, status: 'open' as const, foundAt: '', notifiedAt: '2026-12-23T00:00:00Z', remindedAt: null, closedBy: null, closedAt: null, ...o }];
  const told = (records: Parameters<typeof reviewsToTell>[1], day: string) => { const r = reviewsToTell(found, records, day); return [r.first.length, r.again.length]; };
  assert.deepEqual(told([], TODAY), [1, 0]);
  assert.deepEqual(told(rec(), '2027-03-01'), [0, 0]);
  assert.deepEqual(told(rec(), '2027-03-02'), [0, 1]);
  assert.deepEqual(told(rec({ remindedAt: '2027-03-02T00:00:00Z' }), '2027-03-20'), [0, 0]);
  assert.deepEqual(told(rec({ notifiedAt: '2027-03-10T00:00:00Z' }), '2027-03-20'), [0, 0]);
});

// ───────────── 会社が変わったこと ─────────────

test('名前のある人: 1 人に決まり、もういないときだけ挙げる。同じ名前が 2 人いるときと、役職の書き方は挙げない', () => {
  const r = rule({ kind: 'harassment', title: 'ハラスメントの方針', answers: { contact: A([], { person1: '見本 一郎さん', person2: '店長' }) } });
  const see = (people: RuleReviewInput['people'], users: RuleReviewInput['users'] = []) => findReviews(input({ rules: [r], people, users })).map((x) => x.kind);
  const left = { name: '見本　一郎', leftOn: '2026-11-30' };
  assert.deepEqual(see([left]), ['person']);
  assert.deepEqual(see([{ ...left, leftOn: '2026-12-31' }]), [], 'まだ働いている');
  assert.deepEqual(see([left, { name: '見本 一郎', leftOn: null }]), [], '同じ名前が 2 人');
  assert.deepEqual(see([], [{ name: '見本 一郎', active: false }]), ['person'], '台帳に無ければ、利用者で見る');
  assert.deepEqual(see([{ name: '見本 一郎', leftOn: null }], [{ name: '見本 一郎', active: false }]), [], '台帳を先に見る');
  assert.deepEqual(see([]), []);
  const f = findReviews(input({ rules: [r], people: [left] }))[0]!;
  assert.doesNotMatch(f.key, /見本|一郎/, '目印に名前を残さない');
  assert.doesNotMatch(`${f.title}${f.why}`, /退職|辞め/, '辞めたとは言い切らない');
});

test('10 人・残業・設定の違い・会社の名前・AI の方針', () => {
  const work = (o: Partial<ReviewRule> = {}) => rule({ kind: 'work-rules', title: '就業規則', answers: { overtime: A(['no']) }, ...o });
  const kinds = (o: Partial<RuleReviewInput>) => findReviews(input(o)).map((x) => x.kind);
  assert.deepEqual([kinds({ roster: 10 }), kinds({ roster: 9 }), kinds({ roster: null }), kinds({ roster: 10, workRules: true })], [['ten'], [], [], []]);
  assert.deepEqual(kinds({ roster: 12, workRules: true, rules: [work({ short: true })] }), ['ten']);
  assert.equal(findReviews(input({ roster: 10 }))[0]!.notifyOnly, true, '画面では「あるとよい決まり」に出る');
  assert.deepEqual([kinds({ rules: [work()], overtimeUntil: '2026-11-30' }), kinds({ rules: [work({ answers: { overtime: A(['yes']) } })], overtimeUntil: '2026-11-30' })], [['overtime'], []]);
  const diff: RuleHrDiff = { key: 'pay.closingDay', label: '締め日', current: '末日', proposed: '20 日' };
  const hr = findReviews(input({ rules: [work()], hrDiffs: [diff, { ...diff, key: 'notice.bonus', label: '賞与' }] }));
  assert.deepEqual(hr.map((x) => x.kind), ['hr']);
  assert.match(hr[0]!.why, /締め日が、設定では「末日」、就業規則では「20 日」です/);
  assert.doesNotMatch(hr[0]!.why, /賞与/, '数で比べられるものだけ');
  assert.notEqual(findReviews(input({ rules: [work()], hrDiffs: [{ ...diff, current: '25 日' }] }))[0]!.key, hr[0]!.key, '値が変われば、別の見直しになる');
  assert.deepEqual([kinds({ rules: [rule({ company: '見本商会' })] }), kinds({ rules: [rule({ company: '株式会社見本' })] })], [['company'], []]);
  const info = rule({ kind: 'information', aiMode: 'local-only' });
  assert.deepEqual([kinds({ rules: [info] }), kinds({ rules: [info], aiMode: 'local-only' }), kinds({ rules: [rule({ kind: 'information', aiMode: 'local-first' })] })], [['ai'], [], []]);
});

test('1 年の見直しは、会社で年に 1 つ。いちばん古い決まりから数え、終えるとまた 1 年後', () => {
  const rules = [rule({ decidedOn: '2025-12-20' }), rule({ knowledgeId: 'k-2', title: '決裁の基準', decidedOn: '2026-11-01' })];
  const r = findReviews(input({ rules }));
  assert.deepEqual(r.map((x) => [x.kind, x.checks.map((c) => c.title)]), [['yearly', ['旅費・経費規程', '決裁の基準']]]);
  assert.deepEqual(findReviews(input({ rules, yearlyOn: '2026-12-22' })), []);
  assert.equal(findReviews(input({ rules, yearlyOn: '2025-12-22' })).length, 1);
  assert.deepEqual(findReviews(input({ rules: [rules[1]!] })), []);
});

test('残業の記録: 締めた期間に、法定の時間を超えた分が 1 人で 1 時間以上あるときだけ、期間の最後の日を返す', async () => {
  const total = (m: number) => ({ overtimeMinutes: m, holidayMinutes: 0 }) as AttTotals;
  const close = (periodEnd: string, m: number, status: 'closed' | 'reopened' = 'closed') => ({ id: periodEnd, periodStart: '', periodEnd, status, closedBy: null, closedAt: '', totals: { e1: total(m), e2: total(3) } });
  const see = (list: ReturnType<typeof close>[]) => overtimeUntilFrom({ listCloses: async () => list })('t', '2026-09-22');
  assert.equal(await see([close('2026-11-30', 90), close('2026-10-31', 90)]), '2026-11-30');
  assert.equal(await see([close('2026-11-30', 10), close('2026-08-31', 90), close('2026-10-31', 90, 'reopened')]), null);
});

test('改正された法令を挙げている部品を引く。施行規則だけの改正では、法律だけを挙げる部品は出さない', () => {
  const at = (what: string, kind = 'law') => partsCiting({ kind, what, also: [] }).map((p) => p.id);
  assert.ok(at('個人情報保護法が改正されました').includes('inf-vendors'));
  assert.deepEqual(at('個人情報保護法施行規則が改正されました'), ['inf-leak-report']);
  assert.deepEqual([at('消費税法が改正されました'), at('個人情報保護法が改正されました', 'notice')], [[], []]);
  assert.ok(partsCiting({ kind: 'law', what: '見本法が改正されました', also: [{ title: '労働契約法（施行 2027-04-01）' }] }).length > 0);
  assert.ok(['個人情報保護法', '個人情報保護法施行令', '個人情報保護法施行規則'].every((x) => LAW_SOURCES.some((s) => s.label === x)));
});

// ───────────── 情報の扱いと AI の使い方 ─────────────

const INFO: RuleAnswers = {
  who: A(['customers', 'staff']), purpose: A(['order']), officer: A([], { person: '店長' }), places: A(['pc']), outside: A(['none']), vendors: A(['payroll']), scale: A(['none']), disposal: A(['soon']), ai: A(['m2o']),
};
const FACTS: RuleFacts = { workRules: false, aiMode: 'cloud', profile: { address: '東京都見本区 1-2-3', phone: '03-0000-0000', corporation: true } };
const info = (answers: RuleAnswers = {}, facts: Partial<RuleFacts> = {}) => composeRule({ kind: 'information', answers: { ...INFO, ...answers }, additions: [], terms: {}, facts: { ...FACTS, ...facts }, company: '見本食堂' });
const doc = (r: ReturnType<typeof info>, kind: string) => r.docs.find((d) => d.kind === kind)?.body ?? '';

test('お客様に示す文は、答えにあることだけを書く。足りない名前は、聞かれたら答えると書く', () => {
  const r = info();
  assert.deepEqual([r.problems, r.docs.map((d) => d.kind)], [[], ['main', 'poster', 'leak', 'privacy']]);
  const p = doc(r, 'privacy');
  assert.match(p, /機器の画面をロックし/);
  assert.doesNotMatch(p, /鍵のかかる所|年に 1 回、点検/, '紙も点検も、答えに無い');
  assert.doesNotMatch(p, /給与/, '従業員の情報の頼み先は、お客様に示さない');
  assert.match(p, /代表者の名前は、窓口でお答えします/);
  assert.match(p, /個人情報の窓口: 03-0000-0000/);
  assert.doesNotMatch(doc(info({ officer: A([], { person: '店長', representative: '見本 太郎', contact: 'info@mihon.example' }) }), 'privacy'), /窓口でお答えします/);
  // 使い道を決めていないか、従業員の情報だけなら、作らない
  assert.equal(doc(info({ purpose: LATER }), 'privacy'), '');
  assert.equal(doc(info({ who: A(['staff']) }), 'privacy'), '');
});

test('預かった情報か 5,000 人を超える会社にだけ、記録と年 1 回の点検が入る。健康の情報は、同意を先に得る', () => {
  assert.doesNotMatch(doc(info(), 'main'), /年 1 回の点検/);
  for (const id of ['entrusted', 'over5000']) assert.match(doc(info({ scale: A([id]) }), 'main'), /年 1 回の点検/);
  assert.match(doc(info({ scale: A(['entrusted']) }), 'leak'), /頼んだ会社にすぐ知らせ/);
  assert.match(doc(info({ who: A(['customers', 'health']) }), 'main'), /先に本人の同意を得てから集める/);
});

test('AI の条: M2Office の AI が学習に使わないとは請け合わない。AI だけで人を評価しない条は、いつも入る', () => {
  assert.match(doc(info(), 'main'), /M2Office だけとする/);
  assert.match(doc(info(), 'main'), /責任者は、その会社が、入れたものを AI の学習に使わない契約になっていることを確かめる/);
  assert.match(doc(info({}, { aiMode: 'local-only' }), 'main'), /中身を社外の AI の会社に送ることはない/);
  const listed = info({ ai: A(['listed'], { names: '見本 AI' }), aiNever: A(['names', 'pay']) });
  assert.match(doc(listed, 'poster'), /M2Office と 見本 AI。ほかは、先に店長に聞く/);
  assert.match(doc(listed, 'main'), /（2）給与や、人の評価/);
  for (const r of [info(), listed, info({ ai: LATER, aiNever: LATER })]) {
    assert.match(doc(r, 'main'), /人の評価、採用、処分を、AI だけで決めない/);
    assert.ok(r.promises.some((p) => /AI だけで決めません/.test(p.text)));
  }
});

test('漏れたときの手順: 報告が要る 4 つの場合と期限。1 人分でも要るものがあると書く。印刷は 1 枚ずつに近い', async () => {
  const leak = doc(info(), 'leak');
  for (const s of ['特に気を付ける情報が入っている', 'お金の害', '悪い目的', '1,000 人を超える', '3〜5 日のうちに', '30 日のうち', '60 日のうち', '1 人の分でも']) assert.ok(leak.includes(s), s);
  const heavy = info({ who: A(['customers', 'partners', 'applicants', 'staff', 'health']), places: A(['paper', 'pc', 'phone', 'cloud']), outside: A(['takeout', 'own']), vendors: A(['delivery', 'payroll', 'it']), scale: A(['entrusted', 'over5000']), ai: A(['listed'], { names: '見本 AI' }), aiNever: A(['names', 'health', 'contract', 'pay', 'secrets']) });
  const pages = async (kind: string, r = heavy) => (await PDFDocument.load(await rulePdf(r.docs.find((d) => d.kind === kind)!, { company: '見本食堂', draft: false }))).getPageCount();
  assert.equal(await pages('poster'), 1);
  assert.ok(await pages('leak') <= 2);
  assert.ok(await pages('privacy') <= 2);
  assert.ok(await pages('main') <= 5, `本文 ${await pages('main')} 枚`);
});

test('知っておいてほしいこと: 使い道を足した直しには、前に集めた情報の扱いを添える', () => {
  const more = { ...INFO, purpose: A(['order', 'news']) };
  assert.ok(informationNotes(more, FACTS, INFO).some((n) => /足した使い道/.test(n)));
  assert.ok(!informationNotes(INFO, FACTS, INFO).some((n) => /足した使い道/.test(n)));
  assert.ok(informationNotes(INFO, FACTS, null).some((n) => /自動で載せません/.test(n)));
  assert.ok(!informationNotes({ ...INFO, who: A(['staff']) }, FACTS, null).some((n) => /自動で載せません/.test(n)));
});

// ───────────── 処理 ─────────────

function world(o: { people?: RulePerson[] | null } = {}) {
  const store = new MemoryCompanyRuleStore();
  const items: KnowledgeItem[] = [];
  const audits: { action: string; detail: unknown }[] = [];
  const notes: { userId: string; body: string; kind: string }[] = [];
  const settings = {
    company: { legalName: '株式会社見本', address: '', phone: '', businessForm: 'corporation' }, onboarding: { headcount: 3 } as Record<string, unknown>, hr: { enabled: true }, expenses: { enabled: false }, aiPolicy: { mode: 'cloud' },
  };
  const users = [{ id: 'u-admin', email: 'admin@example.com', displayName: '見本 管理', status: 'active', roles: ['admin'] }, { id: 'u-2', email: 'a@example.com', displayName: '見本 花子', status: 'active', roles: ['member'] }];
  const clock = { at: '2026-12-23T03:00:00Z' };
  const versions = new Map<string, number>();
  const world = { people: o.people ?? null };
  const service = new CompanyRuleService({
    store, now: () => new Date(clock.at), people: async () => world.people, llmFor: async () => ({ name: 'test', complete: async () => ({ text: '{}', tokensUsed: 1 }) }) as unknown as LlmProvider,
    repo: {
      getTenantSettings: async () => structuredClone(settings), saveTenantSettings: async () => undefined, listTenantIds: async () => ['t-a'],
      listKnowledge: async () => items, listUsers: async () => users, findUserById: async (_t: string, id: string) => users.find((u) => u.id === id) ?? null, listUserCompartments: async () => [], getKnowledgeVersion: async () => null,
      saveRuleVersion: async (item: KnowledgeItem) => {
        const version = (versions.get(item.id) ?? 0) + 1;
        versions.set(item.id, version);
        const next = { ...item, category: 'rule', version } as KnowledgeItem;
        const i = items.findIndex((x) => x.id === item.id);
        if (i < 0) items.push(next); else items[i] = next;
        return { version, applied: true };
      },
      createNotification: async (n: { userId: string; body: string; kind: string }) => { notes.push(n); }, appendAudit: async (e: { action: string; detail: unknown }) => { audits.push(e); },
    } as never,
  });
  return { service, store, items, audits, notes, settings, clock, world, who: { tenantId: 't-a', userId: 'u-admin' } };
}
type World = ReturnType<typeof world>;
const ok = <T extends object>(v: T): Exclude<T, { error: string; status: number }> => { assert.ok(!isRuleError(v), JSON.stringify(v)); return v as never; };
async function make(w: World, kind: CompanyRuleKind, answers: RuleAnswers): Promise<CompanyRuleDraftView> {
  let v = await w.service.start(w.who, kind);
  while (v.question) v = ok(await w.service.answer(w.who, v.id, v.question.id, answers[v.question.id]));
  ok(await w.service.decide(w.who, v.id, w.clock.at.slice(0, 10)));
  return v;
}

test('決めると、漏れたときの手順も社内規程に入る。直すときの見比べには入れない', async () => {
  const w = world();
  await make(w, 'information', INFO);
  assert.equal(w.items[0]!.title, '情報の扱いと AI の使い方の決まり');
  assert.match(w.items[0]!.body, /## 別紙: 情報が漏れたときの手順\n## まず止めて、伝える/);
  const again = await w.service.start(w.who, 'information');
  assert.doesNotMatch(again.currentBody!, /別紙/);
  assert.match(again.currentBody!, /捨てるとき/);
});

test('見回り: 1 日 1 通だけ管理者に知らせ、このままにすると値が変わるまで出さない。記録と監査に名前を残さない', async () => {
  const w = world({ people: [{ id: 'e1', name: '見本 一郎', email: '', userId: null, leftOn: null }] });
  await make(w, 'approval', { delegate: A(['yes'], { person: '見本 一郎' }), limit: A([], {}, { amount: 1000 }), always: A(['loan']), absence: A(['wait']), recurring: A(['once']) });
  assert.deepEqual(await w.service.tick(), { notified: 0 });
  w.clock.at = '2026-12-24T03:00:00Z';
  w.world.people = [{ ...w.world.people![0]!, leftOn: '2026-12-23' }];
  assert.deepEqual(await w.service.tick(new Date('2026-12-23T22:00:00Z')), { notified: 0 }, '朝 7 時には知らせない');
  assert.deepEqual(await w.service.tick(), { notified: 1 });
  assert.deepEqual(w.notes.map((n) => [n.userId, n.kind, notificationPath(n as never)]), [['u-admin', 'company-rule', '/admin/knowledge/rules']]);
  // 起動し直しても、同じ日と次の日に、同じことは知らせない
  const next = new CompanyRuleService(w.service.deps);
  await next.tick();
  w.clock.at = '2026-12-25T03:00:00Z';
  await next.tick();
  assert.equal(w.notes.length, 1);

  const o = await w.service.overview(w.who);
  assert.deepEqual(o.reviews.map((r) => r.kind), ['person']);
  const ctx = { tenantId: 't-a', userId: 'u-admin', companyRules: { service: w.service } } as unknown as ToolContext;
  assert.equal((await rulesStatus.invoke({}, ctx) as { reviews: unknown[] }).reviews.length, 1);
  assert.equal((await rulesStatus.invoke({}, { ...ctx, userId: 'u-2' }) as { reviews?: unknown[] }).reviews, undefined, '管理者のほかには見せない');
  ok(await w.service.keepReview(w.who, o.reviews[0]!.key));
  assert.deepEqual((await w.service.overview(w.who)).reviews, []);
  assert.ok(isRuleError(await w.service.keepReview(w.who, 'person:なし')));
  assert.equal(w.audits.at(-1)!.action, 'company_rule.review');
  assert.doesNotMatch(JSON.stringify([w.audits, await w.store.reviews('t-a')]), /一郎/);
});

test('会社の名前が変わると、名前の入った決まりを挙げる。1 年の見直しは「変わっていない」で終わる', async () => {
  const w = world();
  await make(w, 'information', INFO);
  w.settings.company.legalName = '株式会社見本堂';
  assert.deepEqual((await w.service.overview(w.who)).reviews.map((r) => r.kind), ['company']);
  const d = await w.service.start(w.who, 'information');
  ok(await w.service.decide(w.who, d.id, '2026-12-23'));
  assert.deepEqual((await w.service.overview(w.who)).reviews, [], '決め直すと消える');
  w.clock.at = '2027-12-24T03:00:00Z';
  const y = (await w.service.overview(w.who)).reviews;
  assert.deepEqual([y.length, y[0]!.kind, y[0]!.checks.length], [1, 'yearly', 1]);
  assert.ok(y[0]!.checks[0]!.promises.length > 5);
  ok(await w.service.keepReview(w.who, y[0]!.key));
  assert.deepEqual((await w.service.overview(w.who)).reviews, []);
  w.clock.at = '2028-12-24T03:00:00Z';
  assert.equal((await w.service.overview(w.who)).reviews.length, 1, '次の年にまた 1 つ');
});

test('法律が変わって始まっていれば、社内の知識の答えに、いまの法律を添える。このままにはできない', async (t) => {
  const w = world();
  await make(w, 'information', INFO);
  const p = RULE_PARTS.information.find((x) => x.id === 'inf-purpose')!;
  RULE_CHANGES['test-law'] = { ...CHANGES.law1, effectiveFrom: '2026-12-01' };
  p.version = 2;
  p.changes = [{ version: 2, change: 'test-law' }];
  t.after(() => { delete RULE_CHANGES['test-law']; p.version = 1; delete p.changes; });
  const hit = { id: w.items[0]!.id, title: '', heading: '', path: [], citation: '', body: '', source: '', category: 'rule', compartment: null };
  const ctx = { tenantId: 't-a', userId: 'u-2', compartment: null, companyRules: { service: w.service }, repo: { searchKnowledge: async () => ({ hits: [hit, { ...hit, id: 'k-other' }], rewrites: [] }) } } as unknown as ToolContext;
  const r = await BUILTIN_TOOLS.find((x) => x.name === 'knowledge.search')!.invoke({ query: 'x' }, ctx) as { hits: { lawChange?: string }[] };
  assert.match(r.hits[0]!.lawChange!, /法律が変わり、いまはこうです: 見本のことが変わります。/);
  assert.equal(r.hits[1]!.lawChange, undefined);
  const law = (await w.service.overview(w.who)).reviews.find((x) => x.kind === 'law')!;
  const kept = await w.service.keepReview(w.who, law.key);
  assert.ok(isRuleError(kept) && kept.status === 409);
});

test('見本の会社の決まり: 370 日前に決めたことにすると、1 年の見直しが 1 つ出る', async () => {
  const w = world();
  w.clock.at = new Date(Date.parse('2026-12-23T03:00:00Z') - DEMO_COMPANY_RULE.daysAgo * 86_400_000).toISOString();
  await make(w, DEMO_COMPANY_RULE.kind, DEMO_COMPANY_RULE.answers);
  w.clock.at = '2026-12-23T03:00:00Z';
  assert.deepEqual((await w.service.overview(w.who)).reviews.map((r) => r.kind), ['yearly']);
});

const APP = process.env['DATABASE_URL'] ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
const dbReady = await (async () => {
  const c = new pg.Client({ connectionString: APP, connectionTimeoutMillis: 1500 });
  try { await c.connect(); await c.query('select key from company_rule_reviews limit 0'); return true; } catch { return false; } finally { await c.end().catch(() => undefined); }
})();

test('見直しの記録（PostgreSQL）: 書き換えられ、ほかの会社からは見えない', { skip: dbReady ? false : '開発のデータベース（移行 272 まで）が動いていません' }, async () => {
  const store = new PostgresCompanyRuleStore(APP);
  const key = `person:test-${process.pid}`;
  const r = { tenantId: 't-alpha', key, kind: 'person' as const, status: 'open' as const, foundAt: '2026-12-23T00:00:00.000Z', notifiedAt: null, remindedAt: null, closedBy: null, closedAt: null };
  const db = new pg.Client({ connectionString: APP });
  await db.connect();
  try {
    await store.saveReview(r);
    await store.saveReview({ ...r, status: 'kept', closedBy: 'u-x', closedAt: '2026-12-24T00:00:00.000Z' });
    assert.deepEqual((await store.reviews('t-alpha')).filter((x) => x.key === key), [{ ...r, status: 'kept', closedBy: 'u-x', closedAt: '2026-12-24T00:00:00.000Z' }]);
    assert.deepEqual((await store.reviews('t-beta')).filter((x) => x.key === key), []);
  } finally {
    await db.query(`select set_config('app.tenant_id', 't-alpha', false)`);
    await db.query('delete from company_rule_reviews where key = $1', [key]);
    await db.end();
    await store.close();
  }
});
