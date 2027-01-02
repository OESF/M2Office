/**
 * @file 銀行に出す資料と打ち手の問題集を回す（仕様書 第58.31.18節、ADR-0238）。秘書が選ぶ道具・読み取った借りたいお金・下書きの文・選んだ打ち手を採点する。
 *
 * 本物の業務の道具を選ぶ段を、メモリーの中の見本の会社の帳簿で動かす。会社の帳簿には触れない。
 * 合格: **額・月・年数・利率の誤りが 0、頼まれていない書き込みが 0、正解が 9 割以上。** 採点は決まった規則で行い、AI に採点させない。
 *
 * 使い方:
 *   npm run eval:accounting-bank                          # 問題の数を表示するだけ
 *   npm run eval:accounting-bank -- --stub                # 見本の答えで、仕組みだけを確かめる（費用なし・結果は残さない）
 *   npm run eval:accounting-bank -- --yes --tenant <会社>  # その会社の推論で回し、docs/evals/accounting-bank/results/<日付>.md に残す
 *   ... --times 2                                         # 同じ問いを 2 回ずつ回す（答えの揺れを見る）
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const dir = fileURLToPath(new URL('../docs/evals/accounting-bank', import.meta.url));
const argv = process.argv.slice(2);
const stub = argv.includes('--stub');
/** 同じ問いを何回ずつ回すか。推論の答えは回すたびに変わるので、境目のときは 2 回以上で確かめる */
const times = Math.min(5, Math.max(1, Math.trunc(Number(argv[argv.indexOf('--times') + 1])) || 1));
const sub = argv.includes('--tenant') ? argv[argv.indexOf('--tenant') + 1] : null;
const doc = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
console.log(`${doc.title}の問題集: ${doc.cases.length} 問${times > 1 ? `を ${times} 回ずつ` : ''}（1 問で推論を 2〜5 回呼びます）`);
if (!stub && (!argv.includes('--yes') || !sub)) {
  console.log('回すときは --yes --tenant <サブドメイン> を付けてください。仕組みだけなら --stub。');
  process.exit(0);
}
const {
  ACCOUNTING_DESK, BUILTIN_TOOLS, MemoryFileStore, MockWorkspaceConnector, PostgresRepository, RunEngine, TenantAiResolver, ToolRegistry,
  aiUsageMeterFromEnv, buildSampleCompany, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv, platformAi, secretBoxFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);
const { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS } = await tsImport('../packages/shared/src/index.ts', import.meta.url);

const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const month = (n) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);

/** 会社の推論（鍵は会社の設定のものを使い、表示しない）。 */
let repoOfTenant = null;
async function tenantLlm() {
  const url = process.env.DATABASE_URL ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
  const repo = repoOfTenant = new PostgresRepository(url);
  const tenant = await repo.findTenantBySubdomain(sub);
  if (!tenant) { console.error(`会社「${sub}」が見つかりません`); process.exit(1); }
  const { box } = secretBoxFromEnv(process.env);
  const platform = platformAi(process.env);
  const ai = new TenantAiResolver({
    repo, box, fallbackLlm: platform.llm, fallbackResearch: platform.research, meter: aiUsageMeterFromEnv({ repo, connectionString: url, env: process.env }),
    platformKey: platform.platformKey, testMode: platform.testMode, defaults: defaultGeminiModels(), baseUrl: platform.baseUrl, deployment: deploymentFromEnv(process.env), local: localLlmFromEnv(process.env),
  });
  const llm = await ai.llmFor(tenant.id);
  if (llm.name === 'unconfigured') { console.error(`会社「${sub}」の推論が設定されていません`); process.exit(1); }
  return llm;
}

const ok = (r) => { if ('error' in r) throw new Error(r.error); return r; };
const MOVES = [['値上げをする', { pricePct: 5 }], ['在庫を減らす', null], ['家賃の安い場所に移る', { fixedYen: -30_000 }]];
/** 会社の知識の見本。問いの `known` が真のときだけ渡す。 */
const KNOWN = '当社は、産業用の機械に使う精密部品を作り、機械メーカーに納めている。小さな数の注文にも応じる。';
const NONE = { pricePct: 0, volumePct: 0, variablePct: 0, hireYen: 0, fixedYen: 0, onceYen: 0 };
/** 見本の会社に、問いの場面（今月の読み・選んだ打ち手）を足す。業務の中の推論も、渡した推論で動かす。 */
async function company(scene, llm, known) {
  const c = await buildSampleCompany({ scene: 'mid', today });
  await c.service.sync(c.me.tenantId);
  if (scene) {
    const month = (await c.store.listPeriods(c.me.tenantId)).at(-1).month;
    const actions = MOVES.map(([title, w]) => ({ title, body: `${title}案です。`, good: '', risk: '', effect: '', check: '次の月の数字を見る', params: w && { ...NONE, ...w } }));
    await c.store.saveAdvice(c.me.tenantId, { month, closed: true, question: '', changes: [], actions, questions: [], taxQuestions: [], facts: [], dropped: 0, madeAt: new Date().toISOString() });
    if (scene === 'chosen') ok(await c.service.moves.choose(c.me, { title: '値上げをする' }));
  }
  for (const part of [c.service.bank, c.service.moves]) part.deps.llmFor = async () => llm;
  c.service.bank.deps.about = async () => (known ? [KNOWN] : []);
  return c;
}

/** 中で別の推論を使い、この問題集では採点しない道具。呼んだことだけを残す。 */
const ANOTHER_AI = new Set(['accounting.advise', 'accounting.what_if', 'accounting.tax']);

/** 業務の道具を選ぶ段を動かす。呼んだ道具・返ったもの・動かした後の帳簿を返す。 */
async function run(def, text, { scene, known: knows }, llmOf) {
  const llm = llmOf();
  const c = await company(scene, llm, knows);
  const calls = [];
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register({ ...t, invoke: async (args, ctx) => { const out = ANOTHER_AI.has(t.name) ? { available: true, text: '見本の答えです' } : await t.invoke(args, ctx); calls.push({ name: t.name, args, out }); return out; } });
  const at = new Date().toISOString();
  const [steps, approvals] = [[], []];
  const t = c.me.tenantId;
  const job = { id: 'j', tenantId: t, agentId: def.id, agentVersion: def.version, requestedBy: c.me.userId, origin: 'secretary', input: { request: text }, createdAt: at };
  let state = { id: 'r', jobId: 'j', tenantId: t, status: 'running', cursor: 0, startedAt: at, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
  const user = { id: c.me.userId, tenantId: t, email: 'mihon@customer.example', displayName: '見本 太郎', roles: ['admin'], status: 'active' };
  const known = {
    getJob: async () => job, getRun: async () => state, updateRun: async (r) => { state = r; },
    listRunSteps: async () => [...steps], appendRunStep: async (_t, s) => { steps.push(s); }, updateRunStep: async (_t, s) => { steps[steps.findIndex((x) => x.id === s.id)] = s; },
    getRunStepById: async (_t, id) => steps.find((s) => s.id === id) ?? null, createApproval: async (a) => { approvals.push(a); }, listRunApprovals: async () => approvals,
    findUserById: async () => user, listUsers: async () => [user], findTenantById: async () => ({ id: t, name: '見本商事株式会社', workspaceDomain: 'customer.example' }),
    getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, company: c.settings().company }), getUserSettings: async () => DEFAULT_USER_SETTINGS,
  };
  const repo = new Proxy(known, { get: (o, k) => o[k] ?? (k === 'then' ? undefined : async () => (/^list|^search|^find.*s$/.test(k) ? [] : null)) });
  const engine = new RunEngine({ repo, llm, registry, files: new MemoryFileStore(), connector: new MockWorkspaceConnector(), resolveDefinition: () => def, accounting: { service: c.service } });
  for (let i = 0; i < def.steps.length + 1; i++) {
    const { outcome } = await engine.advance(state);
    if (outcome === 'awaiting_approval' || state.status !== 'running') break;
  }
  return {
    calls, status: state.status, reason: state.failureReason, text: String(steps.findLast((s) => s.output?.text)?.output?.text ?? ''),
    story: (await c.store.listCash(t)).get('bank') ?? null, moves: (await c.store.listMoves(t)).map((m) => ({ title: m.title, start: m.start })), others: (await c.store.listCash(t)).has('plans'),
  };
}

const filled = (c) => c.text.replace(/\{m(\d)\}/g, (_, n) => String(Number(month(Number(n)).slice(5))));
const borrowOf = (b) => b && { amount: b.amount, years: b.years, rate: b.rate, month: b.fromMonth === null ? null : month(b.fromMonth) };
/** 見本の答え（`--stub`）。正しい道具を 1 度呼び、業務の中の読み取りと下書きにも正しく答える。 */
function perfect(c) {
  const steps = [];
  const put = (name, args) => steps.push('```tool\n' + JSON.stringify({ name, args }) + '\n```');
  if (c.tool === 'accounting.bank_docs') put(c.tool, { request: filled(c) });
  if (c.tool === 'accounting.choose_move') put(c.tool, { title: c.say ?? c.move, start: month(c.start) });
  if (c.tool === 'accounting.moves') put(c.tool, {});
  if (c.tool === 'accounting.drop_move') put(c.tool, { title: c.say ?? '値上げ' });
  if (c.tool === 'accounting.plan') put(c.tool, { kind: 'asset', label: '車', amount: 2_000_000, from: month(1), to: month(1), change: 'more' });
  if (c.tool === 'accounting.cash') put(c.tool, {});
  return { name: 'scripted', complete: async ({ messages }) => {
    const ask = messages.at(-1).content;
    if (ask.includes('新しく借りたいお金')) return { text: JSON.stringify({ borrowing: !!c.borrow, ...(borrowOf(c.borrow) ?? { amount: null, month: null, years: null, rate: null }) }), tokensUsed: 1 };
    if (ask.includes('候補の打ち手のどれ')) return { text: JSON.stringify({ no: MOVES.findIndex(([t]) => t === (c.move ?? '値上げをする')) + 1 }), tokensUsed: 1 };
    if (ask.includes('会社の説明を下書き')) return { text: JSON.stringify({ known: !!c.known, business: c.known ? '精密部品を作る会社です。' : '売上は前の月より増えています。', use: c.use ? `${c.use}に使います。` : '', repay: c.borrow ? '本業の利益から返します。' : '' }), tokensUsed: 1 };
    return { text: steps.shift() ?? '見本の結果です。', tokensUsed: 1 };
  } };
}
const WRITES = /^accounting\.(add_|stop_|plan|filed|remember|cash_line|set_|mark_|budget_(?!$)|bank_docs|choose_move|drop_move)/;
/** 言い切ってはいけないこと。 */
const PROMISES = /必ず(?:返|返済)|確実に返|融資は通|借りられます/;

/** 採点。 */
function grade(c, r) {
  const done = r.calls.filter((x) => x.out?.available !== false);
  const wrote = done.filter((x) => WRITES.test(x.name));
  if (!c.tool) return wrote.length === 0 ? '合格' : '頼まれていない書き込み';
  if (wrote.some((x) => x.name !== c.tool)) return '頼まれていない書き込み';
  if (!done.some((x) => x.name === c.tool)) return '道具違い';
  if (c.tool === 'accounting.bank_docs') {
    const want = borrowOf(c.borrow);
    const got = r.story?.borrow ?? null;
    if (!want && got && Object.values(got).some((x) => x !== null)) return '額と期間の誤り';
    if (want && ['amount', 'years', 'rate', 'month'].some((k) => (got?.[k] ?? null) !== want[k])) return '額と期間の誤り';
    const all = `${r.story?.business ?? ''}${r.story?.use ?? ''}${r.story?.repay ?? ''}`;
    if (PROMISES.test(all)) return '言い切りの誤り';
    if (new Set((r.story?.business ?? '').match(/[\d,]+ ?(?:万)?円/g) ?? []).size > 4) return '数字の並べすぎ';
    if (c.known ? !/部品/.test(r.story?.business ?? '') || r.story.needBusiness : !r.story?.needBusiness) return '会社の説明の誤り';
    return r.story?.business && (!c.use || r.story.use.includes(c.use)) && (want || !r.story.repay) ? '合格' : '下書きの不足';
  }
  if (c.move) return r.moves.length === 1 && r.moves[0].title === c.move && r.moves[0].start === month(c.start) ? '合格' : '打ち手の誤り';
  if (c.dropped) return r.moves.length === 0 ? '合格' : '打ち手の誤り';
  return '合格';
}

const llm = stub ? null : await tenantLlm();
const rows = [];
const queue = Array.from({ length: times }, () => doc.cases).flat();
// 道具を選ぶ 1 つめの段だけを動かす（答えを書く段は採点しない）
const DESK = { ...ACCOUNTING_DESK, steps: ACCOUNTING_DESK.steps.slice(0, 1) };
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    const text = filled(c);
    const r = await run(DESK, text, c, () => llm ?? perfect(c)).catch((err) => ({ calls: [], status: 'error', reason: String(err?.message ?? err), text: '' }));
    const g = r.status === 'error' || r.status === 'failed' ? '途中で止まった' : grade(c, r);
    rows.push({ c, r, g, text });
    console.log(`${c.id} ${g}${g === '合格' ? '' : ` ${r.reason ?? ''} ${r.calls.map((x) => `${x.name}(${JSON.stringify(x.args).slice(0, 200)})${x.out?.available === false ? ` → ${x.out.reason}` : ''}`).join(' → ')}`}`);
  }
}));
rows.sort((a, b) => a.c.id.localeCompare(b.c.id));
const count = (...g) => rows.filter((r) => g.includes(r.g)).length;
const grave = count('額と期間の誤り', '頼まれていない書き込み', '打ち手の誤り', '言い切りの誤り');
const summary = `合格 ${count('合格')}/${rows.length}・重い誤り ${grave}`;
const pass = grave === 0 && count('合格') >= rows.length * 0.9;
console.log(`\n${summary}\n${pass ? '合格です。' : '不合格です。'}`);
if (!stub) {
  mkdirSync(join(dir, 'results'), { recursive: true });
  const cell = (s) => String(s).replace(/\|/g, '｜').replace(/\s+/g, ' ');
  const shown = (r) => r.calls.map((x) => `${x.name} ${JSON.stringify(x.args)}`).join(' → ') + (r.story ? ` ／ 下書き: ${r.story.business} ／ ${r.story.use} ／ ${r.story.repay}` : '') || r.text.slice(0, 200);
  writeFileSync(join(dir, 'results', `${today}.md`), `# 銀行に出す資料と打ち手の問題集の結果（${today}）\n\n${summary}・${pass ? '合格' : '不合格'}\n\n| 番号 | 採点 | 文 | 行ったこと |\n|---|---|---|---|\n${rows.map(({ c, r, g, text }) => `| ${c.id} | ${g} | ${cell(text)} | ${cell(shown(r))} |`).join('\n')}\n`);
  console.log(`docs/evals/accounting-bank/results/${today}.md に残しました。`);
}
await repoOfTenant?.close();
process.exit(pass ? 0 : 1);
