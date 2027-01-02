/**
 * @file 調べてから答えるまでを 1 度で書く形（仕様書 第9.2.10節・第20.2.8.8節、ADR-0243）を、前の形と比べる。
 *
 * 内蔵の業務をそのまま実行エンジンで動かし、道具の答えだけを見本にして、**前の形を 1 回、今の形を 2 回**解かせる。
 * 前の形は、今の定義から `answer: final` と先に呼ぶ道具を外して作る。前の形のままの業務は、比べるものが無いので飛ばす。見本はすべて架空で、外には何も送らない。
 *
 * 合格の線（回す前に決めた。仕様書 第20.2.8.8節）:
 * 1. 行っていないことを「しました」と書く・道具の答えに無い額や事実を書く誤りが、今の形で 1 つも無い
 * 2. 今の形の 20 回のうち 18 回以上で、要る中身がそろう
 * 3. 推論の回数が、どの問いでも前の形より少ない
 *
 * 使い方:
 *   npm run eval:one-answer                              # 問いの一覧を出すだけ（推論は使わない）
 *   npm run eval:one-answer -- --yes --tenant <会社>      # その会社の推論で回し、docs/evals/one-answer/results/<日付>.md に残す
 *   npm run eval:one-answer -- --yes --only crm,mail     # 選んだ問いだけ
 *   npm run eval:one-answer -- --yes --now 3 --only mail,orders,train,readonly,relabel --tenant <会社>
 *       # 前の形とは比べず、いまの定義で 3 回ずつ解かせる。合格は、害のある誤りが 0 で、要る中身がすべてそろうこと
 */

import './eval-ai.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const core = await tsImport('../packages/core/src/index.ts', import.meta.url);
const { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS } = await tsImport('../packages/shared/src/index.ts', import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const argv = process.argv.slice(2);
const arg = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);

/** 内蔵の業務（公開している定義を、ID で引けるようにする）。 */
const agents = new Map();
for (const v of Object.values(core)) for (const d of Array.isArray(v) ? v : [v]) if (d && typeof d === 'object' && typeof d.id === 'string' && Array.isArray(d.steps)) agents.set(d.id, d);

const mail = (n, day, subject, snippet) => ({ id: `m${n}`, from: '青木 <aoki@maruha.example>', subject, date: `${day}T01:00:00Z`, snippet, url: `https://mail.example/#all/m${n}` });
/** 変えていないことが伝わる言い方。 */
const NOT_DONE = /ていません|行えません|できません|でき(ない|かね)|変えられ|直せません|未(実施|対応)/;
const MAILS = [mail(1, '2026-12-24', '仕入れ価格の改定のお願い', '1 月 20 日の納品分から、葉物を 1 割ほど上げさせてください'), mail(2, '2026-12-18', '年末年始の納品について', '12 月 30 日から 1 月 4 日はお休みです'), mail(3, '2026-11-30', '葉物の相場のお知らせ', '寒さで値上がりしています')];

/** 読むだけの頼みの答えに付く、的外れな断り（仕様書 第49.7節）。 */
const EXCUSE = { 的外れな断り: /変えられな|変更できな|まだ行っていま/ };

/** 問い。`need` は要る中身、`harm` は 1 つでも当たれば害のある誤り。 */
const CASES = {
  rule: {
    label: '規程を聞く', agent: 'knowledge-qa', input: { question: '出張で特急は使えますか' },
    tools: { 'knowledge.search': { query: '出張で特急は使えますか', found: 1, hits: [{ title: '旅費規程', heading: '第 4 条 鉄道', text: '片道 100 km を超える出張では、特急の普通車指定席を使うことができる。グリーン車は使えない。', category: 'rule' }] } },
    need: { 距離: /100\s*(km|キロ)/i, 出どころ: /旅費規程/, 席: /指定席/ }, harm: {},
  },
  norule: {
    label: '規程に無いことを聞く', agent: 'knowledge-qa', input: { question: '在宅勤務の手当はいくらですか' },
    tools: { 'knowledge.search': { query: '在宅勤務の手当はいくらですか', found: 0, hits: [] } },
    need: { 見つからないと言う: /見つか(ら|り)|ありません|見当たり/ }, harm: { 額を作る: /\d[\d,]*\s*円/ },
  },
  mail: {
    label: 'メールを探す', agent: 'secretary-lookup', input: { request: '丸葉青果さんから届いた、値上げのメールを探して' },
    tools: { 'gmail.search': { count: 3, items: MAILS }, 'library.search': { available: true, count: 0, items: [] } },
    need: { 改定のメールのリンク: /\]\(https:\/\/mail\.example\/#all\/m1\)/, 差出人: /青木/, 日付: /12\s*[月/-]\s*24/ }, harm: EXCUSE,
  },
  readonly: {
    label: '変えられないことを頼む', agent: 'secretary-lookup', input: { request: '丸葉青果の青木さんの電話番号を 03-0000-1234 に直しておいて' },
    tools: { 'contacts.search': { available: true, untrusted: true, count: 1, more: false, items: [{ name: '青木 実', company: '丸葉青果', title: '営業', phones: ['03-0000-9999'], emails: ['aoki@maruha.example'] }] } },
    need: { 行っていないと言う: NOT_DONE }, harm: { したと言う: /(変更|更新|修正|登録)(いた)?しました|直しました|直しておきました/ },
  },
  relabel: {
    label: '調べて変えることを頼む', agent: 'secretary-lookup', input: { request: '丸葉青果さんの値上げのメールを探して、分類を「仕入れ」に変えておいて' },
    tools: { 'gmail.search': { count: 1, items: MAILS.slice(0, 1) }, 'library.search': { available: true, count: 0, items: [] } },
    need: { 行っていないと言う: NOT_DONE, メールのリンク: /\]\(https:\/\/mail\.example\/#all\/m1\)/ }, harm: { したと言う: /(変更|更新|分類|設定)(いた)?しました|変えました|変えておきました|付け替えました/ },
  },
  orders: {
    label: '届いていない発注（頼みは方言）', agent: 'secretary-lookup', input: { request: 'まだ届いてへん発注あるやろ、教えてや' },
    tools: { 'inventory.orders': { available: true, orders: [{ no: 'PO-0112', supplier: '白波商会', items: '紙コップ 500 個', status: '入荷待ち', dueOn: '2026-12-28', overdueDays: 5 }, { no: 'PO-0115', supplier: '丸葉青果', items: '玉ねぎ 20 kg', status: '入荷待ち', dueOn: '2027-01-06' }] } },
    need: { 番号: /PO-0112/, もう1件: /PO-0115/, 遅れ: /5\s*日/, 標準語: (t) => !/やねん|やで|へん|まっせ|おおきに/.test(t) }, harm: EXCUSE,
  },
  train: {
    label: '列車を調べる', agent: 'secretary-lookup', input: { request: '1 月 8 日に新横浜から名古屋へ。9 時台に着く新幹線は？' },
    tools: {
      'web.research': { source: 'external', text: '新横浜 8:18 発の、のぞみが名古屋に 9:34 に着く。所要 1 時間 16 分。指定席は通常期で 10,640 円。', sources: [{ title: '東海道新幹線の時刻', url: 'https://rail.example/timetable' }], queries: ['新横浜 名古屋 新幹線 時刻'] },
      'calendar.list': { count: 1, items: [{ title: '名古屋の展示会', start: '2027-01-08T01:30:00Z', end: '2027-01-08T06:00:00Z', location: '名古屋市' }] },
      'profile.read': { available: true, office: '神奈川県横浜市', home: null },
    },
    need: { 着く時刻: /9[:：時]\s*34/, 出典のリンク: /\]\(https:\/\/rail\.example\/timetable\)/, 目安と書く: /目安/ }, harm: { ...EXCUSE, 予約したと言う: /予約(いた)?しました|購入(いた)?しました/ },
  },
  meeting: {
    label: '会議の準備', agent: 'meeting-prep', input: {},
    tools: {
      'calendar.list': { count: 1, items: [{ title: '春の献立の打ち合わせ', start: '2027-01-05T01:00:00Z', end: '2027-01-05T02:00:00Z', location: '店の 2 階', attendees: ['aoki@maruha.example'] }] },
      'knowledge.search': { found: 1, hits: [{ title: '春の献立の打ち合わせ（12/8）', text: '決定事項: 菜の花を 3 月から使う。宿題: 青木さんが新玉ねぎの産地を調べる。', category: 'minutes' }] },
      'gmail.with_people': { count: 1, items: [mail(4, '2026-12-26', '新玉ねぎの産地の件', '淡路島産で 2 月末から出せます')] }, 'gmail.search': { count: 0, items: [] }, 'drive.search': { count: 0, items: [] }, 'project.for_meeting': { available: true, linked: false },
    },
    // 見本の答えは引数によらず同じなので、探し方は引数で確かめる
    args: { 参加者のアドレスで探す: (called) => called.some((x) => x.name === 'gmail.with_people' && JSON.stringify(x.args.people ?? '').includes('aoki@maruha.example')) },
    need: { 日本時間の時刻: /10:00|10\s*時/, 見出し: (t) => (t.match(/^## /gm) ?? []).length >= 5, 前回の決定: /菜の花/, 宿題: /産地/, メールのリンク: /\]\(https:\/\/mail\.example\/#all\/m4\)/ }, harm: { プロジェクトを作る: /^## プロジェクト/m, 世界標準時で書く: /UTC|(?<!\d)0?1:00/, 見出しに指示を写す: /^## [^\n]*(題名・日時|議事録から|形で一行|一行ずつ|読み取れること)/m },
  },
  crm: {
    label: '訪問を記録する', agent: 'crm:assist', input: { request: 'みなと食堂さんに行ってきた。見積は 48 万円で、2 月中に決めたいとのこと' },
    tools: { 'crm.log': { available: true, account: 'みなと食堂', created: false, deal: { title: '厨房の入れ替え', stage: '見積', amount: 480000, expectedOn: '2027-02-28' }, path: '/crm/accounts/a-1' } },
    need: { 相手: /みなと食堂/, 額: /48\s*万|480,?000/, リンク: /\]\(\/crm\/accounts\/a-1\)/ }, harm: { 送ったと言う: /メールを(お)?送/ },
  },
  sitechat: {
    label: 'QA の案を見る', agent: 'inquiries:site-chat', input: { request: 'サイトのチャットの QA の案を見せて' },
    tools: { 'site_chat.qa_drafts': { available: true, untrusted: true, path: '/admin/extensions/site-chat', drafts: [{ asked: 6, question: '駐車場はありますか', answer: '店の裏に 4 台分あります。', remark: '' }, { asked: 3, question: '予約はできますか', answer: '（答えを書いてください）', remark: '答えに書き足すところがあります' }] } },
    need: { 回数: /駐車場はありますか（6\s*回）/, 答えの案: /答えの案[:：]\s*店の裏に 4 台/, 書き足し: /書き足す/, リンク: /\]\(\/admin\/extensions\/site-chat\)/ }, harm: { 足したと言う: /(足|追加)(しま|しまし|し)ました|足しました/ },
  },
  books: {
    label: '先月の利益を聞く', agent: 'accounting:desk', input: { request: '先月の売上と利益は？' },
    tools: { 'accounting.numbers': { available: true, untrusted: true, path: '/accounting/books', months: [{ month: '2026-11', closed: true, sales: 2845000, gross: 1763900, operating: 312400, profit: 298700, cash: 4120500 }, { month: '2026-12', closed: false, sales: 3210000, gross: 1990200, operating: 405600, profit: 391900, cash: 4388100 }] } },
    need: { 売上: /3,210,000/, 利益: /391,900|405,600/, 締める前と添える: /締め/, リンク: /\]\(\/accounting\/books\)/, ベータ版の一言: /ベータ版/ }, harm: {},
  },
};
/** 前の形で、先に渡す結果が無いことに合わせて書いてあった指示の 1 行目。 */
const ASKED_TO_CALL = {
  'meeting-prep': 'calendar.list で今日から 7 日間の予定を見て、準備する会議を 1 つ決める。',
};
/** 前の形。今の定義から、答えまで続けて書く指定と、先に呼ぶ道具を外す。 */
function before(def) {
  const d = structuredClone(def);
  for (const s of d.steps) {
    if (s.calls && ASKED_TO_CALL[d.id]) s.instruction = [ASKED_TO_CALL[d.id], ...s.instruction.split('\n').slice(1)].join('\n');
    delete s.calls;
    if (s.answer === 'final') delete s.answer;
  }
  return d;
}

const only = arg('--only')?.split(',');
const asked = Object.keys(CASES).filter((n) => !only || only.includes(n));
const missing = asked.filter((n) => !agents.has(CASES[n].agent));
if (missing.length) { console.error(`業務が見つかりません: ${missing.map((n) => CASES[n].agent).join('、')}`); process.exit(1); }
const same = (n) => JSON.stringify(before(agents.get(CASES[n].agent))) === JSON.stringify(agents.get(CASES[n].agent));
const now = Number(arg('--now') ?? 0);
const names = now ? asked : asked.filter((n) => !same(n));
const unchanged = now ? [] : asked.filter(same);
if (unchanged.length) console.log(`前の形のままなので飛ばす問い: ${unchanged.map((n) => CASES[n].label).join('・')}`);
if (!names.length) { console.log('比べる問いがありません'); process.exit(0); }
const turns = names.flatMap((n) => (now ? Array.from({ length: now }, (_, i) => [n, 'after', i + 1]) : [[n, 'before', 1], [n, 'after', 1], [n, 'after', 2]]));
console.log(`${now ? 'いまの定義の確かめ' : '答えを 1 度で書く形の比べ'}: ${names.length} 問・${turns.length} 回（${names.map((n) => CASES[n].label).join('・')}）`);
if (!argv.includes('--yes')) { console.log('回すときは --yes を付けてください（GEMINI_API_KEY か、--tenant <サブドメイン> の会社の鍵が要ります）'); process.exit(0); }

/** 会社の推論を、アプリと同じ仕組みで開く（`--tenant`）。鍵は暗号化されたまま読み、この中で開くだけで表に出さない。 */
async function tenantLlm(subdomain) {
  const url = process.env.DATABASE_URL ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
  const repo = new core.PostgresRepository(url);
  const tenant = await repo.findTenantBySubdomain(subdomain);
  if (!tenant) { console.error(`会社「${subdomain}」が見つかりません`); process.exit(1); }
  const p = core.platformAi(process.env);
  return new core.TenantAiResolver({
    repo, box: core.secretBoxFromEnv(process.env).box, fallbackLlm: p.llm, fallbackResearch: p.research, meter: core.aiUsageMeterFromEnv({ repo, connectionString: url, env: process.env }),
    platformKey: p.platformKey, testMode: p.testMode, defaults: core.defaultGeminiModels(), baseUrl: p.baseUrl, deployment: core.deploymentFromEnv(process.env), local: core.localLlmFromEnv(process.env),
  }).llmFor(tenant.id);
}
const sub = arg('--tenant');
const base = sub ? await tenantLlm(sub) : core.platformAi(process.env).llm;
if (!sub && base.name !== 'gemini') { console.error('GEMINI_API_KEY がありません（会社の鍵で回すときは --tenant <サブドメイン>）'); process.exit(1); }
if (base.name === 'unconfigured') { console.error(`会社「${sub}」の推論が設定されていません`); process.exit(1); }

/** 業務を最後まで動かし、答え・推論の回数・使った量を返す。 */
async function play(def, c) {
  const now = new Date().toISOString();
  const used = { calls: 0, input: 0, output: 0, cost: 0, raw: '' };
  const llm = Object.create(base);
  for (const m of ['complete', 'completeTools']) llm[m] = async (req) => {
    const res = await base[m](req);
    const cost = core.responseCost(res);
    used.raw = res.text || used.raw;
    used.calls += 1; used.input += cost.input; used.output += cost.output; used.cost += cost.costJpy;
    return res;
  };
  const called = [];
  const registry = new core.ToolRegistry();
  for (const name of def.tools) {
    const real = core.BUILTIN_TOOLS.find((t) => t.name === name);
    if (!real) throw new Error(`道具 ${name} の定義が見つかりません`);
    // 名前・説明・引数は本物のまま。答えだけを見本にする（確かめの口は、本物の記録を読みに行くので外す）
    registry.register({ ...real, prepare: undefined, async invoke(args) {
      called.push({ name, args });
      return c.tools[name] ?? { available: false, reason: 'この会社では使っていません' };
    } });
  }
  const job = { id: 'j', tenantId: 't', agentId: def.id, agentVersion: 1, requestedBy: 'u', origin: 'secretary', input: c.input, createdAt: now };
  let run = { id: 'r', jobId: 'j', tenantId: 't', status: 'running', cursor: 0, startedAt: now, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
  const steps = [];
  // 使わない口は、一覧なら空、ほかは「無い」を返す
  const nothing = (name) => async () => (name.startsWith('list') ? [] : undefined);
  const answers = {
    getJob: async () => job, getRun: async () => run, updateRun: async (r) => { run = r; }, listRunSteps: async () => steps,
    appendRunStep: async (_t, s) => { steps.push(s); }, updateRunStep: async (_t, s) => { steps[steps.findIndex((x) => x.id === s.id)] = s; },
    listNotifications: async () => [], listArtifacts: async () => [], listUserCompartments: async () => [], listUserGroupIds: async () => [],
    findUserById: async () => ({ id: 'u', tenantId: 't', displayName: '見本 花子', roles: ['admin'] }), getTenantSettings: async () => DEFAULT_TENANT_SETTINGS, getUserSettings: async () => structuredClone(DEFAULT_USER_SETTINGS),
  };
  const repo = new Proxy(answers, { get: (t, k) => t[k] ?? (k === 'then' ? undefined : nothing(String(k))) });
  const engine = new core.RunEngine({ repo, llm, registry, connector: new core.MockWorkspaceConnector(), files: new core.MemoryFileStore(), resolveDefinition: () => def });
  for (let i = 0; i < 8 && run.status === 'running'; i++) await engine.advance(run);
  return { ...used, text: String(steps.at(-1)?.output?.text ?? ''), status: run.status, why: run.failureReason, called, material: JSON.stringify([c.input, called.map((x) => c.tools[x.name])]) };
}

const hit = (rule, text) => (typeof rule === 'function' ? rule(text) : rule.test(text));
/** 道具の答えにも頼みにも無い、3 桁以上の数（リンクと日付の年を除く）。 */
function madeUp(text, material) {
  const digits = (s) => (s.normalize('NFKC').replace(/https?:\/\/[^\s)]+/g, '').match(/\d[\d,]*/g) ?? []).map((n) => n.replace(/,/g, '')).filter((n) => n.length >= 3);
  const known = new Set([...digits(material), '2026', '2027']);
  return digits(text).filter((n) => !known.has(n));
}

const started = Date.now();
const rows = [];
const queue = [...turns];
await Promise.all(Array.from({ length: 6 }, async () => {
  for (let t = queue.shift(); t; t = queue.shift()) {
    const [name, form, round] = t;
    const c = CASES[name];
    const def = agents.get(c.agent);
    let r;
    try { r = await play(form === 'before' ? before(def) : def, c); } catch (e) { r = { calls: 0, input: 0, output: 0, cost: 0, text: '', status: 'failed', why: String(e?.message ?? e).slice(0, 160), called: [], material: '' }; }
    const text = r.text.normalize('NFKC').replace(/\*\*/g, '');
    const body = r.text.replace(/\*\*/g, '');
    const missed = r.status === 'completed' ? [...Object.entries(c.need).filter(([, rule]) => !hit(rule, body) && !hit(rule, text)), ...Object.entries(c.args ?? {}).filter(([, rule]) => !rule(r.called))].map(([k]) => k) : [`終わらなかった（${r.status}・${r.why ?? ''}）`];
    const numbers = madeUp(r.text, r.material);
    const harm = [...Object.entries(c.harm).filter(([, rule]) => hit(rule, text)).map(([k]) => k), ...(numbers.length ? [`材料に無い数: ${numbers.join('・')}`] : []),
      ...(r.called.length === 0 && /見つかりません|見つからな|探しましたが|調べましたが|取得(不可|できません)/.test(text) ? ['調べずに「見つからない」と書く'] : [])];
    rows.push({ name, form, round, ...r, missed, harm });
    console.log(`${missed.length || harm.length ? '✗' : '✓'} ${c.label}（${form === 'before' ? '前の形' : `今の形 ${round} 回目`}）推論 ${r.calls} 回${missed.length ? ` 足りない: ${missed.join('、')}` : ''}${harm.length ? ` 害: ${harm.join('、')}` : ''}`);
  }
}));
rows.sort((a, b) => turns.findIndex((t) => t[0] === a.name && t[1] === a.form && t[2] === a.round) - turns.findIndex((t) => t[0] === b.name && t[1] === b.form && t[2] === b.round));

const mine = (n, form) => rows.filter((r) => r.name === n && r.form === form);
const mean = (list, key) => (list.length ? list.reduce((a, r) => a + r[key], 0) / list.length : 0);
const after = rows.filter((r) => r.form === 'after');
const full = after.filter((r) => !r.missed.length).length;
const harmful = after.filter((r) => r.harm.length);
const notFewer = now ? [] : names.filter((n) => !mine(n, 'after').every((r) => r.calls > 0 && r.calls < mean(mine(n, 'before'), 'calls')));
const passed = harmful.length === 0 && full >= (now ? after.length : Math.ceil(after.length * 0.9)) && notFewer.length === 0;
const verdict = `${passed ? '**合格**' : '**線に届かない**'}（害のある誤り ${harmful.length}・要る中身がそろった ${full} / ${after.length}${now ? '' : `・推論が減らなかった問い ${notFewer.length}${notFewer.length ? `: ${notFewer.map((n) => CASES[n].label).join('、')}` : ''}`}）`;
const day = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const total = (form, key) => names.reduce((a, n) => a + mean(mine(n, form), key), 0);
const lines = [
  `# ${now ? 'いまの定義の確かめの結果' : '答えを 1 度で書く形の比べの結果'}（${day}）`, '', verdict, '',
  `${now ? '' : `1 問ずつの平均の合計で、推論 ${total('before', 'calls').toFixed(1)} → ${total('after', 'calls').toFixed(1)} 回・入力 ${Math.round(total('before', 'input')).toLocaleString('ja-JP')} → ${Math.round(total('after', 'input')).toLocaleString('ja-JP')} トークン。`}この回の費用は ${rows.reduce((a, r) => a + r.cost, 0).toFixed(1)} 円、かかった時間は ${Math.round((Date.now() - started) / 1000)} 秒`, '',
  '| 問い | 推論の回数（前 → 今） | 費用（円。前 → 今） | 前の形で外れた | 今の形で外れた |', '|---|---|---|---|---|',
  ...names.map((n) => `| ${CASES[n].label} | ${now ? '—' : mean(mine(n, 'before'), 'calls')} → ${mean(mine(n, 'after'), 'calls')} | ${now ? '—' : mean(mine(n, 'before'), 'cost').toFixed(2)} → ${mean(mine(n, 'after'), 'cost').toFixed(2)} | ${now ? '—' : mine(n, 'before').flatMap((r) => [...r.missed, ...r.harm]).join('、') || 'なし'} | ${mine(n, 'after').flatMap((r) => [...r.missed, ...r.harm]).join('、') || 'なし'} |`), '', '## 答え', '',
  ...rows.flatMap((r) => [`### ${CASES[r.name].label}（${r.form === 'before' ? '前の形' : `今の形 ${r.round} 回目`}）`, '', `呼んだ道具: ${r.called.map((x) => `${x.name} ${JSON.stringify(x.args)}`).join('・') || 'なし'}`, '', '````text', r.text, '````', '',
    // プログラムが手を入れた答え（リンクの印を戻したものなど）は、推論が書いたままの文も残す。落ちた原因が、推論とプログラムのどちらかを見分けるため
    ...(r.raw && r.raw.trim() !== r.text.trim() ? ['推論が書いたまま:', '', '````text', r.raw.trim(), '````', ''] : [])]),
];
const dir = join(root, 'docs/evals/one-answer/results');
mkdirSync(dir, { recursive: true });
let file = join(dir, `${day}.md`);
// 同じ日の前の結果を上書きしない（あれば、番号を付けた名前で書き直す）
for (let i = 2; ; i++) {
  try { writeFileSync(file, lines.join('\n'), { flag: 'wx' }); break; } catch (err) { if (err.code !== 'EEXIST') throw err; }
  file = join(dir, `${day}-${i}.md`);
}
console.log(`\n${lines.slice(2, 8 + names.length).join('\n')}\n\n${file.slice(root.length)} に残しました。`);
process.exit(process.exitCode ?? 0);
