/**
 * @file 会社への、制度の変更の知らせ（仕様書 第59.6節・第59.12.7節、ADR-0201）の確かめ。
 *
 * 運営の側: 決まった変更だけを下書きする・元の文に無い日付と数を示す・「M2Office では」をプログラムが付ける。
 * 会社の側: 使っている機能で選ぶ・受け取る人・急ぐものとまとめの時・もう 1 度の知らせと取り消し・人事の数を区画の外に出さない・「詳しく」の道具。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { bulletinUnverified, isIssueDate, DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS, notificationPath, type LawBulletinPost, type LawBulletinText, type LawFact, type LawWatchChange, type Notification, type TaxRateEntry, type TenantSettings } from '@m2office/shared';
import {
  bulletinBlocked, bulletinOurs, bulletinSource, cleanBulletin, draftBulletin, hollowText, readChanges, sourceQuote, lawFactsFrom, lawMonthlyNotice, lawNotices, lawUrgentNotice, LawBulletinService, LawWatch, MemoryLawBulletinStore, MemoryLawNoticeStore, MemoryLawWatchStore,
  MockPageFetcher, monthlySlot, officialPageReader, wantsBulletin, type LawBulletinDeps, type LlmProvider, type LlmRequest, type MockSite, type NewLawChange,
} from '../src/index.js';

const URL_NTA = 'https://www.nta.go.jp/x.htm';
const PAGE_TEXT = '令和９年４月１日から令和11年３月31日まで、飲食料品に係る消費税率が８％から１％に引き下げられます。令和８年12月31日までに結んだ契約には、経過措置があります。';
const SITE: MockSite = { [URL_NTA]: { body: `<html><head><title>税率の引下げ</title></head><body><main><p>${PAGE_TEXT}</p></main></body></html>` } };
const change = (id: string, over: Partial<NewLawChange> = {}): NewLawChange => ({
  id, dedupeKey: id, sourceId: 'nta', kind: 'numbers', title: '税率の引下げ', what: '食料品の税率が 1% になる', quote: '飲食料品に係る消費税率が８％から１％に', url: URL_NTA, publishedOn: '2026-12-18', stage: 'promulgated',
  from: '2027-04-01', to: '2029-03-31', boundary: '2026-12-31 までの契約には経過措置', audience: '', areas: ['sales'], taxRows: [{ category: 'food', rate: 1, from: '2027-04-01', to: '2029-03-31' }], unverified: [], ...over,
});
const ANSWER = { basis: '飲食料品に係る消費税率が８％から１％に引き下げられます。', title: '食料品の消費税が 1% になります', what: '2027 年 4 月 1 日から、食料品の税率が 8% から 1% に下がります。', todo: '年内に受けた契約はありますか。', areas: ['sales', 'inventory', '知らない'], facts: ['food-items', 'x'] };

const RELEVANT = { verdict: 'relevant', why: '税率が変わる', quote: '', areas: ['sales'] };

/** @param answer 下書きの答え。関数なら、仕分けと読み直しにも答える */
function operator(answer: unknown = ANSWER, pages: MockSite = SITE) {
  const seen: LlmRequest[] = [];
  const llm: LlmProvider = { name: 'fake', complete: async (req) => { seen.push(req); if (/「制度の見張り」/.test(String(req.messages[0]!.content)) && typeof answer !== 'function') return { text: JSON.stringify(RELEVANT), tokensUsed: 1 } as never; if (typeof answer === 'function') return { text: JSON.stringify(answer(req)), tokensUsed: 1 } as never; return { text: typeof answer === 'string' ? answer : JSON.stringify(answer), tokensUsed: 100, inputTokens: 80, outputTokens: 20, model: 'gemini-3.5-flash' } as never; } };
  const [store, bulletins] = [new MemoryLawWatchStore(), new MemoryLawBulletinStore()];
  const state = { reason: '', now: new Date('2026-12-24T00:00:00Z') };
  const watch = new LawWatch({ store, bulletins, fetcher: new MockPageFetcher(pages), sources: [], now: () => state.now, ai: async () => (state.reason ? { reason: state.reason } : { llm }) });
  return { store, bulletins, watch, seen, state };
}

// ───────────────────────── 運営の側 ─────────────────────────

test('下書き: 見回りの終わりに、決まった変更から 1 度だけ作る。境の日と出典はプログラムが入れる', async () => {
  const o = operator();
  await o.store.addChange(change('a'));
  await o.watch.run('manual', '');
  const [b] = await o.bulletins.list();
  assert.deepEqual([b!.changeId, b!.state, b!.from, b!.to, b!.boundaryOn, b!.areas, b!.facts, b!.unverified], ['a', 'draft', '2027-04-01', '2029-03-31', '2026-12-31', ['sales', 'inventory'], ['food-items'], []]);
  assert.deepEqual(b!.source, { title: '税率の引下げ', url: URL_NTA, quote: '飲食料品に係る消費税率が８％から１％に引き下げられます。', checkedOn: '2026-12-24' });
  assert.match(String(o.seen.at(-1)!.messages[1]!.content), /<page>[^]*経過措置/);
  const calls = o.seen.length;
  await o.bulletins.dismiss(b!.id, 'x');
  await o.watch.run('manual', '');
  assert.deepEqual([(await o.bulletins.list()).length, o.seen.length], [1, calls], '知らせないとしたものを作り直さない');
});

test('下書き: 案と成立だけのもの・片付けたもの・古いもの・仕分け前の知らせは作らない。法令の改正は押したときだけ', async () => {
  const today = '2026-12-24';
  const of = (over: Partial<LawWatchChange>) => ({ ...change('x'), status: 'open', tellNote: '', createdAt: '2026-12-20T00:00:00Z', triage: { verdict: 'relevant' }, ...over }) as LawWatchChange;
  assert.equal(wantsBulletin(of({}), today), true);
  for (const over of [{ stage: 'plan' }, { stage: 'passed' }, { stage: null }, { status: 'auto' }, { status: 'ignored' }, { kind: 'law' }, { kind: 'unread' }, { triage: null }, { kind: 'notice', triage: null }, { tellNote: 'わけ' }, { from: '2026-11-01' }, { createdAt: '2026-08-01T00:00:00Z' }, { triage: { verdict: 'unrelated' } }] as Partial<LawWatchChange>[]) {
    assert.equal(wantsBulletin(of(over), today), false, JSON.stringify(over));
  }
  assert.equal(wantsBulletin(of({ kind: 'notice' }), today), true);
  assert.equal(wantsBulletin(of({ status: 'dev', triage: null }), today), true, '開発に回したものは、仕分けを待たない');
  assert.equal(bulletinBlocked(of({ kind: 'law' })), '');
  assert.match(bulletinBlocked(of({ stage: 'passed' })), /まだ決まっていない/);
  assert.match(bulletinBlocked(of({ sourceId: 'next:care:2027-03-01', status: 'open' })), /使い始めてから/);
  const o = operator();
  await o.store.addChange(change('law', { kind: 'law', stage: 'promulgated' }));
  await o.store.addChange(change('plan', { stage: 'plan' }));
  assert.ok('id' in await o.watch.draftFor('law'));
  assert.match((await o.watch.draftFor('plan') as { error: string }).error, /公布されてから/);
  assert.match((await o.watch.draftFor('law') as { error: string }).error, /もうあります/);
  o.state.reason = '運営の鍵が無いので、読み分けられません';
  await o.store.addChange(change('b'));
  assert.match((await o.watch.draftFor('b') as { error: string }).error, /文を作れません/);
});

const COVER_URL = 'https://www.nta.go.jp/law/kaisei/index.htm';
const HOLLOW = '法人税基本通達の一部を別紙のとおり改正したから、これによられたい。';
const cover = (links: string) => `<html><head><title>通達の一部改正について</title></head><body><main><p>令和８年12月11日</p><p>国税局長 殿</p><p>${HOLLOW}</p>${links}</main></body></html>`;
const LINKS = '<p><a href="pdf/02.pdf">別紙（新旧対照表）（PDF/89KB）</a></p><p><a href="pdf/01.pdf">主要改正項目について(PDF/86KB)</a></p><p><a href="pdf/how.pdf">ファイルが開けない場合</a></p>';
async function pdfOf(text: string) { const d = await PDFDocument.create(); d.addPage().drawText(text, { font: await d.embedFont(StandardFonts.Helvetica), size: 12 }); return { body: '', contentType: 'application/pdf', bytes: await d.save() }; }
const base = 'https://www.nta.go.jp/law/kaisei/pdf/';

test('公式のページ: 表紙に付いた PDF を、要点の書かれたものから続けて読む。読めなければ、全部は読めていないとする', async () => {
  const site: MockSite = { [COVER_URL]: { body: cover(LINKS) }, [`${base}01.pdf`]: await pdfOf('MAIN POINTS: bad debts of a restructured debtor.'), [`${base}02.pdf`]: await pdfOf('OLD AND NEW: article 9-6-1 is rewritten here.') };
  const fetcher = new MockPageFetcher(site);
  const p = await officialPageReader(fetcher)(COVER_URL, 'x');
  assert.ok(p.text.indexOf('MAIN POINTS') > 0 && p.text.indexOf('MAIN POINTS') < p.text.indexOf('OLD AND NEW'));
  assert.deepEqual([p.whole, p.missed, fetcher.requested.some((u) => u.endsWith('how.pdf'))], [true, [], false]);
  delete site[`${base}02.pdf`];
  const q = await officialPageReader(new MockPageFetcher(site))(COVER_URL, 'x');
  assert.deepEqual([q.whole, q.missed.length], [false, 1]);
  // 資料の一覧のような長いページと、外のサイトの資料は、続けて読まない
  const far = new MockPageFetcher({ [COVER_URL]: { body: cover(`${LINKS}${`<p>${'資料の名前'.repeat(20)}</p>`.repeat(60)}`) }, 'https://www.nta.go.jp/y.htm': { body: cover('<a href="https://other.example/01.pdf">新旧対照表</a>') } });
  await officialPageReader(far)(COVER_URL, 'x');
  await officialPageReader(far)('https://www.nta.go.jp/y.htm', 'x');
  assert.ok(!far.requested.some((u) => u.endsWith('.pdf')));
});

test('中身の無い文: 通達の表紙の決まり文句を見分ける。変わる中身の書かれた文は通す', () => {
  for (const s of ['', HOLLOW, '別紙１に掲げる帳票を別紙２のとおり定めたから、令和９年４月１日以後これによられたい。', '別紙「新旧対照表」の「改正前」欄に掲げる部分を「改正後」欄のように改める。', '法人税基本通達につき所要の整備を図ったものです。', '既往の取扱いを整備したものである。', '法人税基本通達の一部改正について（法令解釈通達）']) assert.equal(hollowText(s), true, s);
  for (const s of ['飲食料品に係る消費税率が８％から１％に引き下げられます。', '令和９年１月１日以後に支払うべき懸賞金等について適用し、同日前に支払うべき懸賞金等については、なお従前の例による。', '消費税及び地方消費税の申告書（一般用）（第１表）（令和９年４月１日以後終了課税期間分）']) assert.equal(hollowText(s), false, s);
});

test('いつから: 書類を出した日だけの日付を見分ける。始まる日・文に無い日付は見分けた扱いにしない', () => {
  assert.equal(isIssueDate('令和８年12月11日 国税局長 殿\n改正したから、これによられたい', '2026-12-11'), true);
  assert.equal(isIssueDate('令和８年 12 月 23 日付課法２－37「改正について」', '2026-12-23'), true);
  assert.equal(isIssueDate('課評2-79 課資2-18 令和8年12月21日', '2026-12-21'), true);
  for (const s of ['施行日 令和８年12月11日', '令和８年12月11日から適用する', '（施行日：令和８年12月11日）', '令和８年12月11日\n法律の施行（令和８年12月11日）に伴い']) assert.equal(isIssueDate(s, '2026-12-11'), false, s);
  assert.equal(isIssueDate('令和８年12月11日', '2027-01-01'), false);
});

test('下書き: 変わる中身が公式のページに無ければ作らず、わけを残して繰り返さない。押せば、もう一度読む', async () => {
  const o = operator({ ...ANSWER, basis: '' });
  await o.store.addChange(change('a', { quote: '文に無い抜き書き' }));
  await o.watch.run('manual', '');
  assert.deepEqual([(await o.bulletins.list()).length, o.store.rows[0]!.tellNote], [0, '公式のページから、何が変わるかを読み取れませんでした']);
  const calls = o.seen.length;
  await o.watch.run('manual', '');
  assert.equal(o.seen.length, calls);
  assert.match((await o.watch.draftFor('a') as { error: string }).error, /読み取れませんでした/);
  assert.equal(o.seen.length, calls + 2, '下書きと、答え直しの 1 回ずつ');
  // 表紙の決まり文句を根拠にしたものも作らない。文に無い抜き書きは、確かめられなかったところに出す
  const h = operator({ ...ANSWER, basis: HOLLOW });
  await h.store.addChange(change('a', { quote: '文に無い抜き書き' }));
  await h.watch.run('manual', '');
  assert.equal((await h.bulletins.list()).length, 0);
  const u = operator({ ...ANSWER, basis: '書いていない根拠の文です。' });
  await u.store.addChange(change('a'));
  await u.watch.run('manual', '');
  const [b] = await u.bulletins.list();
  assert.deepEqual([b!.unverified, b!.source.quote], [['変わる中身の抜き書き'], '飲食料品に係る消費税率が８％から１％に']);
});

test('読み直し: 表紙だけで作った変更と下書きを、付いている資料から作り直す。人が直した下書きは残す', async () => {
  const site: MockSite = { [COVER_URL]: { body: cover(LINKS) }, [`${base}01.pdf`]: await pdfOf('Prize money paid on or after 2027-01-01 follows the new formula.'), [`${base}02.pdf`]: await pdfOf('OLD AND NEW: the formula of article 41-9-3.') };
  const quote = 'Prize money paid on or after 2027-01-01 follows the new formula.';
  let verdict = 'relevant';
  let changes: unknown[] = [{ what: '懸賞金の計算が変わる', quote, stage: 'promulgated', from: '2027-01-01', kind: 'build', areas: ['payroll'] }];
  const answer = (q: LlmRequest) => { const s = String(q.messages[0]!.content); return s.includes('"changes"') ? { changes } : s.includes('verdict') ? { ...RELEVANT, who: 'limited', verdict, quote } : { ...ANSWER, basis: quote, title: '懸賞金の計算', what: '2027 年 1 月 1 日から変わります。', todo: '' }; };
  const make = async (edited = false) => {
    const o = operator(answer, site);
    await o.store.addChange(change('a', { kind: 'build', url: COVER_URL, quote: HOLLOW, from: '2026-12-11', to: null, taxRows: [] }));
    const id = await o.bulletins.add({ changeId: 'a', title: '通達が改正されました', what: 'x', todo: '', from: '2026-12-11', to: null, boundaryOn: null, areas: ['payroll'], facts: [], material: HOLLOW, unverified: [], source: { title: 'x', url: COVER_URL, quote: HOLLOW, checkedOn: '2026-12-24' } });
    if (edited) { const b = (await o.bulletins.get(id!))!; await o.bulletins.edit(b.id, b.updatedAt, { ...b, title: '人が直した題' }, []); }
    await o.watch.run('manual', '');
    return { ...o, live: (await o.bulletins.list()).filter((b) => b.state === 'draft') };
  };
  const o = await make();
  assert.deepEqual([o.store.rows[0]!.from, o.store.rows[0]!.quote, o.store.rows[0]!.triage!.verdict], ['2027-01-01', quote, 'relevant']);
  assert.deepEqual(o.live.map((b) => [b.title, b.from, b.source.quote]), [['懸賞金の計算', '2027-01-01', quote]]);
  assert.deepEqual((await make(true)).live.map((b) => b.title), ['人が直した題']);
  // 関わらないと分かったら、下書きをやめる
  verdict = 'unrelated';
  const off = await make();
  assert.deepEqual([off.live.length, off.store.rows[0]!.status], [0, 'open']);
  // 読み直しても中身が無ければ、わけを残す
  changes = [];
  const none = await make();
  assert.deepEqual([none.live.length, none.store.rows[0]!.tellNote !== ''], [0, true]);
  // 資料を読めなかっただけなら、何も変えずに次の回に読む
  delete site[`${base}01.pdf`];
  const later = await make();
  assert.deepEqual([later.live.length, later.store.rows[0]!.quote, later.store.rows[0]!.tellNote], [1, HOLLOW, '']);
});

test('答え直し: 条件に合わない答えは、わけを伝えて 1 度だけ直させる。直らなければ、確かめられなかったところに出す', async () => {
  const good = { ...ANSWER, todo: '' };
  const cases: [Record<string, unknown>, RegExp][] = [
    [{ ...good, basis: '飲食料品の税率が下がる' }, /元の文に、この並びの文がありません/], [{ ...good, basis: HOLLOW }, /変わる中身の書かれていない/], [{ ...good, title: '所得税の取扱いの整備' }, /title: 何がどうなるか/],
    [{ ...good, what: '令和 9 年 4 月 1 日から 1% になります。' }, /西暦/], [{ ...good, todo: '計算方法を確認していますか。' }, /todo: /],
  ];
  for (const [bad, why] of cases) {
    let n = 0;
    const o = operator((q: LlmRequest) => { if (String(q.messages[0]!.content).includes('「制度の見張り」')) return RELEVANT; n += 1; return n === 1 ? bad : good; });
    await o.store.addChange(change('a'));
    await o.watch.run('manual', '');
    assert.match(String(o.seen.at(-1)!.messages.at(-1)!.content), why);
    assert.deepEqual([n, (await o.bulletins.list())[0]!.title], [2, ANSWER.title]);
  }
  // 変更の取り出しも同じ。直らない決まり文句は、根拠として残さない
  const asked: LlmRequest[] = [];
  const llm = { name: 'x', complete: async (q: LlmRequest) => { asked.push(q); return { text: JSON.stringify({ changes: [{ what: '様式が加わる', quote: HOLLOW, stage: 'promulgated' }] }), tokensUsed: 1 }; } } as unknown as LlmProvider;
  const [c] = await readChanges(llm, { title: 'x', url: COVER_URL, headline: '', text: `${HOLLOW}\n第１表が新しくなる` }, [], '2026-12-24');
  assert.deepEqual([asked.length, c!.quote, c!.unverified], [2, '', ['元の文の抜き書き']]);
  // 改正の資料から何も取り出さなかったときも、1 度だけ聞き直す。改正の資料でなければ聞き直さない
  let calls = 0;
  const none = { name: 'x', complete: async () => { calls += 1; return { text: '{"changes":[]}', tokensUsed: 1 }; } } as unknown as LlmProvider;
  await readChanges(none, { title: 'x', url: COVER_URL, headline: '', text: '新旧対照表 改正後 改正前' }, [], '2026-12-24');
  assert.equal(calls, 2);
  await readChanges(none, { title: 'x', url: COVER_URL, headline: '', text: '会場の案内です' }, [], '2026-12-24');
  assert.equal(calls, 3);
});

test('抜き書き: 句読点の抜けや段の混ざりは、元の文にある続きだけを残す。半分も合わなければ使わない', () => {
  const s = '他の者から受けた特例対象課税資産の譲渡に係るものである場合には101分の１とする。）を乗じて算出した金額';
  assert.equal(sourceQuote(s, '特例対象課税資産の譲渡に係る'), '特例対象課税資産の譲渡に係る');
  assert.equal(sourceQuote(s, '他の者から受けた特例対象課税資産の譲渡に係るものである場合には101分の１とする）を乗じて'), '他の者から受けた特例対象課税資産の譲渡に係るものである場合には101分の1とする');
  assert.equal(sourceQuote(s, '特例対象課税資産の譲渡には、来年から新しい計算の方法を使わなければならない'), '');
  assert.equal(sourceQuote(`${s}${HOLLOW}`, HOLLOW), '');
});

test('下書き: 抜き書きだけ空なら、変更の抜き書きを根拠にする。同じページのほかの変更は、書かないものとして渡す', async () => {
  const form = '消費税及び地方消費税の申告書（一般用）（第１表）（令和９年４月１日以後終了課税期間分）';
  const seen: string[] = [];
  const llm = { name: 'x', complete: async (q: LlmRequest) => { seen.push(String(q.messages[1]!.content)); return { text: JSON.stringify({ ...ANSWER, todo: '', basis: '' }), tokensUsed: 1 }; } } as unknown as LlmProvider;
  const m = { title: 'x', url: COVER_URL, text: `${HOLLOW}\n${form}\n${ANSWER.title}${ANSWER.what}`, official: true };
  const full = (over: Partial<NewLawChange>) => ({ ...change('a', over), code: '', also: [], triage: null, status: 'open', statusNote: '', tellNote: '', handledBy: '', handledAt: null, createdAt: '' }) as unknown as LawWatchChange;
  const d = await draftBulletin(llm, full({ quote: form }), { ...m, others: ['付表の様式'] }, '2026-12-24');
  assert.equal(d.basis, form);
  assert.match(seen[0]!, /変更の抜き書き: 消費税及び.*\n別に知らせる変更（ここには書かない）: 付表の様式/);
  await assert.rejects(draftBulletin(llm, full({ quote: HOLLOW }), m, '2026-12-24'), /読み取れませんでした/);
  // 答え直しても「所要の整備」のままなら作らない
  const vague = { name: 'x', complete: async () => ({ text: JSON.stringify({ ...ANSWER, todo: '', what: '計算等について所要の整備が行われた。' }), tokensUsed: 1 }) } as unknown as LlmProvider;
  await assert.rejects(draftBulletin(vague, full({}), { ...m, text: PAGE_TEXT }, '2026-12-24'), /読み取れませんでした/);
});

test('下書き: 答えを読めない・ページを読めないときは、案を作らずに見回りを終える', async () => {
  for (const o of [operator('読めない'), operator(ANSWER, {}), operator({ ...ANSWER, title: '' })]) {
    await o.store.addChange(change('a'));
    await o.watch.run('manual', '');
    assert.deepEqual([(await o.bulletins.list()).length, !!(await o.store.lastRun())!.finishedAt], [0, true]);
  }
});

test('突き合わせ: 元の文に無い日付・月・数を示す。言い方の違い（和暦・全角・月日だけ）は同じとみなす', () => {
  const t = (over: Partial<LawBulletinText>): LawBulletinText => ({ title: 'x', what: '2027 年 4 月 1 日から 1% になります', todo: '12 月 31 日までの契約はありますか', from: '2027-04-01', to: null, boundaryOn: null, areas: ['sales'], facts: [], ...over });
  assert.deepEqual(bulletinUnverified(PAGE_TEXT, t({})), []);
  assert.deepEqual(bulletinUnverified(PAGE_TEXT, t({ what: '2027 年 10 月 1 日から 0% になります' })), ['日付（2027-10-01）', '数（0%）']);
  assert.deepEqual(bulletinUnverified(PAGE_TEXT, t({ todo: '6 月 30 日までに' })), ['日付（6 月 30 日）']);
  assert.deepEqual(bulletinUnverified('令和9年3月分から', t({ what: '2027 年 3 月分から', todo: '', from: null })), []);
  assert.deepEqual(bulletinUnverified('常時51人以上、1日8時間、3ヶ月', t({ what: '51 人以上・8 時間・3 か月・5 万社・160 万円', todo: '', from: null })), ['数（5万社・160万円）']);
  assert.deepEqual(bulletinUnverified('12,300円', t({ what: '12300 円', todo: '', from: null })), []);
});

test('「M2Office では」: 対応したことを確かめられたものだけを、対応済みと書く', () => {
  const table: TaxRateEntry[] = [{ id: 'a', category: 'food', rate: 8, from: '2019-10-01' }];
  const c = { ...change('a'), status: 'open', handledBy: '' } as LawWatchChange;
  assert.match(bulletinOurs(c, table, '2026-12-24'), /まだ対応していません（2026 年 12 月 24 日の時点）/);
  assert.match(bulletinOurs(c, [...table, { id: 'b', category: 'food', rate: 1, from: '2027-04-01', to: '2029-03-31' }], '2026-12-24'), /2027 年 4 月 1 日からの分に、新しい税率/);
  // 元の文に無い日付の税率だけでは、対応していないと書かない。開発に回したものには書く
  assert.equal(bulletinOurs({ ...c, unverified: ['日付'] }, table, '2026-12-24'), '');
  assert.match(bulletinOurs({ ...c, unverified: ['日付'], status: 'dev' }, table, '2026-12-24'), /まだ対応していません/);
  assert.equal(bulletinOurs({ ...c, taxRows: [], status: 'done', handledBy: '管理' }, table, '2026-12-24'), '');
  assert.equal(bulletinOurs({ ...c, taxRows: [], kind: 'build' }, table, '2026-12-24'), '', '対応が要るかを決めていないものに、対応していないと書かない');
  assert.match(bulletinOurs({ ...c, taxRows: [], kind: 'build', status: 'dev' }, table, '2026-12-24'), /まだ対応していません/);
  assert.equal(bulletinOurs({ ...c, taxRows: [], status: 'done', handledBy: 'M2Office' }, table, '2026-12-24'), 'この変更に対応済みです。');
  assert.match(bulletinOurs({ ...c, taxRows: [], sourceId: 'next:care:2027-03-01', title: '介護保険料率の次の版', status: 'done', from: '2027-03-01' }, table, '2026-12-24'), /2027 年 3 月 1 日から、新しい介護保険料率に自動で/);
  assert.equal(bulletinOurs({ ...c, taxRows: [], kind: 'notice' }, table, '2026-12-24'), '');
});

test('直した文の形: 要るところが無い・日の並びが逆なら断る。知らない値は落とす', () => {
  const b = { title: ' 題 ', what: '中身', todo: '', from: '2027-04-01', to: '', areas: ['sales', 'x'], facts: ['employees', 'x'] };
  assert.deepEqual(cleanBulletin(b), { title: '題', what: '中身', todo: '', from: '2027-04-01', to: null, boundaryOn: null, areas: ['sales'], facts: ['employees'] });
  for (const bad of [{ title: '' }, { what: '' }, { areas: [] }, { to: '2027-03-01' }]) assert.ok('error' in cleanBulletin({ ...b, ...bad }));
});

test('運営者への知らせ: 急ぐ案は急ぐ知らせに、ほかは月のまとめに載る', async () => {
  const o = operator();
  await o.store.addChange(change('a'));
  await o.watch.run('manual', '');
  const drafts = await o.bulletins.list();
  const input = { waiting: [], sources: [], tables: [], next: [], drafts, today: '2026-12-24' };
  assert.match(lawUrgentNotice(input, new Set([drafts[0]!.id]))!.body, /会社に知らせる文の案.*（1 件）\n・食料品の消費税が 1% になります（2027-04-01 から）/);
  assert.equal(lawUrgentNotice(input, new Set()), null);
  assert.equal(lawUrgentNotice({ ...input, drafts: [{ ...drafts[0]!, boundaryOn: null }] }, null), null);
  assert.match(lawMonthlyNotice({ ...input, month: '2027-01', cleared: [], lastRun: null }).body, /会社に知らせる文の案/);
});

// ───────────────────────── 会社の側 ─────────────────────────

const post = (id: string, over: Partial<LawBulletinPost> = {}): LawBulletinPost => ({
  id, title: `題 ${id}`, what: '変わります。', todo: '確かめましたか。', from: '2027-04-01', to: null, boundaryOn: null, areas: ['inventory'], facts: [], ours: '対応済みです。',
  source: { title: '公式 [資料]', url: `${URL_NTA}?a=(1)`, quote: '抜き書き', checkedOn: '2026-12-24' }, sentAt: '2027-01-02T00:00:00.000Z', withdrawn: null, ...over,
});

function company(posts: LawBulletinPost[], on: (keyof TenantSettings)[], over: Partial<LawBulletinDeps> = {}) {
  const settings = structuredClone(DEFAULT_TENANT_SETTINGS) as TenantSettings;
  for (const k of on) (settings[k] as { enabled: boolean }).enabled = true;
  settings.accounting.officerUserIds = ['acc'];
  settings.expenses.officerUserIds = ['exp'];
  const off = new Set<string>();
  const notes: Notification[] = [];
  const user = (id: string, roles = ['member'], status = 'active') => ({ id, tenantId: 't', email: `${id}@a.example`, displayName: id, roles, status });
  const users = [user('adm', ['admin']), user('acc'), user('exp'), user('hr'), user('staff'), user('gone', ['admin'], 'disabled')];
  const tenant = { id: 't', status: 'active' };
  const store = new MemoryLawNoticeStore();
  const state = { now: new Date('2027-01-04T01:00:00Z'), posts };
  const service = new LawBulletinService({
    repo: {
      listTenantIds: async () => ['t'], findTenantById: async () => tenant, getTenantSettings: async () => settings, listUsers: async () => users,
      listUserCompartments: async (_t: string, u: string) => (u === 'hr' ? ['hr'] : []),
      getUserSettings: async (_t: string, u: string) => { const s = structuredClone(DEFAULT_USER_SETTINGS); s.notifications.kinds.law = !off.has(u); return s; },
      createNotification: async (n: Notification) => { notes.push(n); },
    } as unknown as LawBulletinDeps['repo'],
    store, posts: async () => state.posts, bundled: [], facts: async (_t: string, f: LawFact) => (f === 'food-items' ? '在庫に、飲食料品の販売品が 3 件あります。' : `${f} は 5 人です。`), now: () => state.now, ...over,
  });
  const at = async (iso: string) => { state.now = new Date(iso); notes.length = 0; await service.tick(); return notes.map((n) => n.userId); };
  return { service, notes, at, store, off, state, settings, tenant };
}

test('まとめを届け始める時: 毎月の最初の月曜の朝 9 時（日本時間）', () => {
  assert.equal(monthlySlot(new Date('2027-01-20T00:00:00Z')).toISOString(), '2027-01-04T00:00:00.000Z');
  // 日本時間では 2 月 1 日（月曜）
  assert.equal(monthlySlot(new Date('2027-01-31T16:00:00Z')).toISOString(), '2027-02-01T00:00:00.000Z');
});

test('まとめ: 最初の月曜の朝 9 時を過ぎてから、月に 1 度だけ届く。後から押したものは次の月', async () => {
  const c = company([post('a'), post('b', { from: null, sentAt: '2027-01-03T00:00:00Z' })], ['inventory']);
  assert.deepEqual(await c.at('2027-01-03T03:00:00Z'), [], '月曜の前');
  assert.deepEqual(await c.at('2027-01-03T23:50:00Z'), [], '朝 9 時の前');
  assert.deepEqual(await c.at('2027-01-04T00:10:00Z'), ['adm']);
  assert.match(c.notes[0]!.title, /^制度の変更のまとめ（2027 年 1 月・2 件）$/);
  assert.equal(notificationPath(c.notes[0]!), '/notifications');
  assert.deepEqual(await c.at('2027-01-05T03:00:00Z'), []);
  c.state.posts = [...c.state.posts, post('c', { sentAt: '2027-01-05T04:00:00Z' })];
  assert.deepEqual(await c.at('2027-01-05T05:00:00Z'), []);
  assert.deepEqual(await c.at('2027-02-01T00:10:00Z'), ['adm']);
  assert.equal(c.notes[0]!.title, '題 c');
});

test('急ぐもの: その日のうちに届く。まとめで届けたものは、45 日前に 1 度だけもう一度知らせる', async () => {
  const c = company([post('a'), post('quiet', { todo: '' })], ['inventory']);
  await c.at('2027-01-04T00:10:00Z');
  c.state.posts = [...c.state.posts, post('now', { boundaryOn: '2027-01-31', sentAt: '2027-01-06T03:00:00Z' })];
  assert.deepEqual(await c.at('2027-01-06T03:10:00Z'), ['adm']);
  assert.equal(c.notes[0]!.title, '題 now');
  assert.match(c.notes[0]!.body, /\*\*境の日\*\*: 2027 年 1 月 31 日/);
  assert.deepEqual(await c.at('2027-02-14T03:00:00Z'), []);
  assert.deepEqual(await c.at('2027-02-15T03:00:00Z'), ['adm']);
  assert.equal(c.notes[0]!.title, '題 a', '確かめることの無いものは、もう一度知らせない');
  assert.deepEqual(await c.at('2027-02-16T03:00:00Z'), []);
});

test('届ける相手: 使っている機能と担当で決める。止めた人・切った人・停止中の会社には届かない', async () => {
  const soon = (id: string, areas: LawBulletinPost['areas']) => post(id, { areas, from: '2027-01-20' });
  const who = async (areas: LawBulletinPost['areas'], on: (keyof TenantSettings)[]) => (await company([soon('x', areas)], on).at('2027-01-06T03:00:00Z')).sort();
  assert.deepEqual(await who(['inventory'], []), []);
  assert.deepEqual(await who(['inventory'], ['inventory', 'accounting']), ['acc', 'adm']);
  assert.deepEqual(await who(['expenses'], ['expenses']), ['adm', 'exp']);
  assert.deepEqual(await who(['payroll'], ['accounting', 'expenses']), []);
  assert.deepEqual(await who(['payroll'], ['hr', 'accounting']), ['adm', 'hr']);
  assert.deepEqual(await who(['other'], []), ['adm']);
  const c = company([soon('x', ['other'])], []);
  c.off.add('adm');
  assert.deepEqual(await c.at('2027-01-06T03:00:00Z'), []);
  const d = company([soon('x', ['other'])], []);
  d.tenant.status = 'suspended';
  assert.deepEqual(await d.at('2027-01-06T03:00:00Z'), []);
  assert.deepEqual(await company([soon('x', ['other'])], [], { skip: () => true }).at('2027-01-06T03:00:00Z'), []);
});

test('古いもの: 施行日を 45 日、施行日が無ければ押してから 92 日を過ぎたら届けない', async () => {
  const c = company([post('a', { from: '2026-11-01' }), post('b', { from: null, boundaryOn: null, sentAt: '2026-09-01T00:00:00Z' })], ['inventory']);
  assert.deepEqual(await c.at('2027-01-04T03:00:00Z'), []);
});

test('人事・給与の数は、人事区画の人にだけ添える。数えられなくても知らせは届く', async () => {
  const c = company([post('a', { areas: ['payroll'], facts: ['employees', 'food-items'], from: '2027-01-20' })], ['hr']);
  await c.at('2027-01-06T03:00:00Z');
  const body = (u: string) => c.notes.find((n) => n.userId === u)!.body;
  assert.match(body('hr'), /employees は 5 人です。在庫に/);
  assert.doesNotMatch(body('adm'), /employees/);
  assert.match(body('adm'), /出典: \[公式  資料\]\(https:\/\/www\.nta\.go\.jp\/x\.htm\?a=%281%29\)（2026 年 12 月 24 日に確認）/);
  const d = company([post('a', { facts: ['food-items'], from: '2027-01-20' })], ['inventory'], { facts: async () => { throw new Error('x'); } });
  assert.deepEqual(await d.at('2027-01-06T03:00:00Z'), ['adm']);
  assert.doesNotMatch(d.notes[0]!.body, /この会社では/);
});

test('取り下げ: 届いた会社にだけ、取り消しを 1 度知らせる', async () => {
  const c = company([post('a', { from: '2027-01-20' })], ['inventory']);
  await c.at('2027-01-06T03:00:00Z');
  c.state.posts = [post('a', { from: '2027-01-20', withdrawn: '日付が違いました' }), post('b', { from: '2027-01-20', withdrawn: '届いていない' })];
  assert.deepEqual(await c.at('2027-01-06T03:10:00Z'), ['adm']);
  assert.deepEqual([c.notes[0]!.title, /日付が違いました/.test(c.notes[0]!.body)], ['取り消し: 題 a', true]);
  assert.deepEqual(await c.at('2027-01-07T03:00:00Z'), []);
});

test('本体に入れた知らせと重なれば、運営の今の様子を使う。読めなければ届けず、次に届ける', async () => {
  const c = company([post('a', { withdrawn: 'x' })], ['inventory'], { bundled: [post('a'), post('old', { from: '2027-01-20' })] });
  assert.deepEqual((await c.service.all()).map((p) => [p.id, p.withdrawn]).sort(), [['a', 'x'], ['old', null]]);
  let down = true;
  const d = company([], ['inventory'], { posts: async () => { if (down) throw new Error('切れた'); return [post('a', { from: '2027-01-20' })]; } });
  await assert.rejects(d.at('2027-01-06T03:00:00Z'));
  down = false;
  assert.deepEqual(await d.at('2027-01-06T03:10:00Z'), ['adm']);
  assert.match(bulletinSource([post('a')]).text, /BUNDLED_LAW_BULLETINS: LawBulletinPost\[\] = \[\n {2}\{"id":"a"/);
});

test('会社の数: 使っていない機能と 0 のものは添えない。働いている人だけを数える', async () => {
  const s = structuredClone(DEFAULT_TENANT_SETTINGS) as TenantSettings;
  const count = lawFactsFrom({
    repo: { getTenantSettings: async () => s },
    inventory: { listItems: async () => [{ kind: 'sale', taxCategory: 'food' }, { kind: 'supply', taxCategory: 'food' }] as never },
    hr: { listEmployees: async () => [{ id: 'e1', status: 'active' }, { id: 'e2', status: 'left' }] as never },
    payroll: { listProfiles: async () => [{ employeeId: 'e1' }, { employeeId: 'e2' }] as never, listStandardPay: async () => [{ employeeId: 'e1' }, { employeeId: 'e1' }] as never },
  });
  assert.equal(await count('t', 'food-items'), null);
  s.inventory.enabled = true; s.hr.enabled = true; s.accounting.enabled = true;
  assert.equal(await count('t', 'food-items'), '在庫に、飲食料品（軽減税率）の販売品が 1 件あります。');
  assert.equal(await count('t', 'standard-items'), null);
  assert.equal(await count('t', 'consumption-tax'), null);
  s.accounting.taxpayer = 'exempt';
  assert.match((await count('t', 'consumption-tax'))!, /納めない会社/);
  assert.deepEqual([await count('t', 'employees'), await count('t', 'payroll-people'), await count('t', 'social-people')], ['働いている人は 1 人です。', '給与の対象は 1 人です。', '社会保険に入っている人は 1 人です。']);
});

test('詳しく（law.notices）: 会社に関わる知らせだけを返し、公式のページの文を読む。数は受け取る人にだけ', async () => {
  const mine = post('a', { facts: ['food-items'], source: { ...post('a').source, url: URL_NTA } });
  const read = officialPageReader(new MockPageFetcher(SITE));
  const c = company([mine, post('pay', { areas: ['payroll'] }), post('off', { withdrawn: 'x' })], ['inventory'], { page: () => read });
  const call = (userId: string, args: Record<string, unknown> = {}) => lawNotices.invoke(args, { tenantId: 't', userId, lawBulletins: { service: c.service } } as never) as Promise<{ available: boolean; untrusted?: boolean; items?: { id: string; here: string[] }[]; page?: { text: string }; note?: string; reason?: string }>;
  const list = await call('adm');
  assert.deepEqual([list.untrusted, list.items!.map((i) => [i.id, i.here.length])], [true, [['a', 1]]]);
  assert.deepEqual((await call('staff')).items!.map((i) => i.here), [[]]);
  assert.match((await call('adm', { id: 'a' })).page!.text, /経過措置/);
  assert.equal((await call('adm', { id: 'pay' })).available, false);
  assert.deepEqual((await call('gone')).items, []);
  const d = company([mine], ['inventory']);
  const r = await lawNotices.invoke({ id: 'a' }, { tenantId: 't', userId: 'adm', lawBulletins: { service: d.service } } as never) as { page?: unknown; note: string };
  assert.deepEqual([r.page, /抜き書き/.test(r.note)], [undefined, true]);
});

test('公式のページを読む口: 公式の外の住所と、外への転送は読まない', async () => {
  const read = officialPageReader(new MockPageFetcher(SITE));
  await assert.rejects(read('https://files.example/x.htm', 'x'), /公式のサイトの外/);
  await assert.rejects(read('https://www.nta.go.jp/none.htm', 'x'));
});
