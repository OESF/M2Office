/**
 * @file 予算と部門の問題集を回す（仕様書 第58.31.17節、ADR-0238）。秘書が選ぶ道具と、帳簿に登録された直し・部門・分け方を採点する。
 *
 * 本物の業務の道具を選ぶ段を、メモリーの中の見本の会社の帳簿で動かす。会社の帳簿には触れない。
 * 合格: **額・向き・期間の誤りが 0、頼まれていない書き込みが 0、正解が 9 割以上。** 採点は決まった規則で行い、AI に採点させない。
 *
 * 使い方:
 *   npm run eval:accounting-budget                          # 問題の数を表示するだけ
 *   npm run eval:accounting-budget -- --stub                # 見本の答えで、仕組みだけを確かめる（費用なし・結果は残さない）
 *   npm run eval:accounting-budget -- --yes --tenant <会社>  # その会社の推論で回し、docs/evals/accounting-budget/results/<日付>.md に残す
 *   ... --times 2                                         # 同じ問いを 2 回ずつ回す（答えの揺れを見る）
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import { freshLine } from './fresh-line.mjs';

const dir = fileURLToPath(new URL('../docs/evals/accounting-budget', import.meta.url));
const argv = process.argv.slice(2);
const stub = argv.includes('--stub');
/** 同じ問いを何回ずつ回すか。推論の答えは回すたびに変わるので、境目のときは 2 回以上で確かめる */
const times = Math.min(5, Math.max(1, Math.trunc(Number(argv[argv.indexOf('--times') + 1])) || 1));
const sub = argv.includes('--tenant') ? argv[argv.indexOf('--tenant') + 1] : null;
const doc = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
console.log(`${doc.title}の問題集: ${doc.cases.length} 問${times > 1 ? `を ${times} 回ずつ` : ''}（1 問で推論を 2〜4 回呼びます）`);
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
/** 見本の会社に、問いの場面（部門・予算）を足す。 */
async function company(scene) {
  const c = await buildSampleCompany({ scene: 'mid', today });
  await c.service.sync(c.me.tenantId);
  if (scene !== 'nounits') {
    const ids = [];
    for (const name of ['本店', '駅前店']) ids.push(ok(await c.service.units.save(c.me, { name })).unit.id);
    // 仕訳に付けるだけで、覚えは残さない（覚えは採点に使う）
    const sales = (await c.store.listEntries(c.me.tenantId, {})).filter((e) => e.lines.some((l) => l.side === 'credit' && l.accountId === 'sales'));
    for (const [n, e] of sales.entries()) ok(await c.service.units.mark(c.me, e.id, { shares: [{ unit: ids[n % 3 === 0 ? 1 : 0], weight: 1 }], remember: false }));
  }
  if (scene === 'draft' || scene === 'decided') { ok(await c.service.budget.draft(c.me)); ok(await c.service.budget.edit(c.me, undefined, [{ target: 'sales', change: 'more', by: 'percent', amount: 2 }])); }
  if (scene === 'decided') ok(await c.service.budget.decide(c.me));
  return c;
}

/** 業務の道具を選ぶ段を動かす。呼んだ道具・返ったもの・動かした後の帳簿を返す。 */
async function run(def, text, scene, llmOf) {
  const c = await company(scene);
  const llm = llmOf();
  const calls = [];
  const registry = new ToolRegistry();
  for (const t of BUILTIN_TOOLS) registry.register({ ...t, invoke: async (args, ctx) => { const out = await t.invoke(args, ctx); calls.push({ name: t.name, args, out }); return out; } });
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
  const names = new Map((await c.store.listUnits(t)).map((u) => [u.id, u.name]));
  const budgets = await c.store.listBudgets(t);
  return {
    calls, status: state.status, reason: state.failureReason, text: String(steps.findLast((s) => s.output?.text)?.output?.text ?? ''),
    units: (await c.store.listUnits(t)).filter((u) => u.active).map((u) => u.name), rules: (await c.store.listUnitRules(t)).map((r) => ({ name: r.name, shares: Object.fromEntries(r.shares.map((s) => [names.get(s.unit) ?? '共通', s.weight])) })),
    draft: budgets.find((b) => b.version === 0)?.changes.map((x) => ({ ...x, unit: x.unit === null ? null : names.get(x.unit) ?? '共通' })) ?? null, decided: budgets.some((b) => b.version > 0),
  };
}

const filled = (c) => c.text.replace(/\{m(\d)\}/g, (_, n) => String(Number(month(Number(n)).slice(5))));
/** 見本の答え（`--stub`）。正しい道具を、直し 1 つにつき 1 度ずつ呼ぶ。 */
function perfect(c) {
  const steps = [];
  const put = (args) => steps.push({ name: c.tool, args });
  if (c.tool === 'accounting.budget_draft') put({ wish: 'make' });
  else if (c.edits?.length === 0 || c.tool === 'accounting.budget' || c.tool === 'accounting.budget_decide') put({});
  for (const e of c.edits ?? []) put({
    target: e.account ? ACCOUNT[e.account] : { sales: '売上', cost: '費用', pay: '給与' }[e.target], change: e.change, amount: e.amount, measure: e.by === 'percent' ? 'percent' : `yen_${e.kind}`,
    ...(e.unit ? { unit: e.unit } : {}), ...(e.fromMonth === undefined ? {} : { from: month(e.fromMonth) }), ...(e.follow === false ? { price_only: true } : {}),
  });
  if (c.undo) put({});
  if (c.units) put(c.id === 'U-07' ? { action: 'stop', names: ['駅前店'] } : { action: 'add', names: c.units });
  if (c.rule) put({ what: c.rule, kind: c.id === 'U-05' ? 'party' : 'account', shares: Object.entries(c.shares).map(([unit, weight]) => ({ unit, weight })) });
  if (c.tool === 'accounting.units') put({ from: month(-7), to: month(0) });
  if (c.tool === 'accounting.plan') put({ kind: 'pay', label: '1 人雇う', amount: 280_000, from: month(1), to: month(4), change: 'more' });
  return { name: 'scripted', complete: async () => { const x = steps.shift(); return { text: x ? '```tool\n' + JSON.stringify(x) + '\n```' : '見本の結果です。', tokensUsed: 1 }; } };
}
const ACCOUNT = { advertising: '広告宣伝費', communication: '通信費', entertainment: '交際費' };
const WRITES = /^accounting\.(add_|stop_|plan|filed|remember|cash_line|set_|mark_|budget_)/;

/** 割合として同じか（6:4 と 60:40 は同じ）。 */
const sameShares = (a, b) => {
  const sum = (x) => Object.values(x).reduce((n, v) => n + v, 0);
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => b[k] !== undefined && Math.abs(a[k] / sum(a) - b[k] / sum(b)) < 1e-6);
};
/** 登録された直しが、頼まれたものと同じか。 */
const sameEdit = (e, x) => x.target === e.target && x.change === e.change && x.by === e.by && x.amount === e.amount && (e.by === 'percent' || x.kind === e.kind) && (e.account ?? null) === x.accountId && (e.unit ?? null) === x.unit
  && (e.fromMonth === undefined || x.from === month(e.fromMonth)) && (e.target !== 'sales' || x.follow === (e.follow ?? true));

/** 採点。 */
function grade(c, r) {
  const done = r.calls.filter((x) => x.out?.available !== false);
  const wrote = done.filter((x) => WRITES.test(x.name));
  if (!c.tool) return wrote.length === 0 ? '合格' : '頼まれていない書き込み';
  // 直しには下書きが要るので、先に下書きを作っても誤りにしない
  if (wrote.some((x) => x.name !== c.tool && !(c.tool === 'accounting.budget_edit' && x.name === 'accounting.budget_draft'))) return '頼まれていない書き込み';
  if (!done.some((x) => x.name === c.tool)) return '道具違い';
  if (c.edits) {
    const list = [...(r.draft ?? [])];
    for (const e of c.edits) { const k = list.findIndex((x) => sameEdit(e, x)); if (k < 0) return '額と期間の誤り'; list.splice(k, 1); }
    return r.draft && list.length === 0 && !r.decided ? '合格' : '頼まれていない書き込み';
  }
  if (c.undo) return r.draft?.length === 0 ? '合格' : '額と期間の誤り';
  if (c.tool === 'accounting.budget_decide') return r.decided ? '合格' : '道具違い';
  if (c.units) return [...r.units].sort().join() === [...c.units].sort().join() ? '合格' : '部門の誤り';
  if (c.rule) { const hit = r.rules.find((x) => x.name.includes(c.rule)); return r.rules.length === 1 && hit && sameShares(hit.shares, c.shares) ? '合格' : '額と期間の誤り'; }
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
    const r = await run(DESK, text, c.scene, () => llm ?? perfect(c)).catch((err) => ({ calls: [], status: 'error', reason: String(err?.message ?? err), text: '' }));
    const g = r.status === 'error' || r.status === 'failed' ? '途中で止まった' : grade(c, r);
    rows.push({ c, r, g, text });
    console.log(`${c.id} ${g}${g === '合格' ? '' : ` ${r.reason ?? ''} ${r.calls.map((x) => `${x.name}(${JSON.stringify(x.args).slice(0, 200)})${x.out?.available === false ? ` → ${x.out.reason}` : ''}`).join(' → ')}`}`);
  }
}));
rows.sort((a, b) => a.c.id.localeCompare(b.c.id));
const count = (...g) => rows.filter((r) => g.includes(r.g)).length;
const grave = count('額と期間の誤り', '頼まれていない書き込み', '部門の誤り');
const summary = `合格 ${count('合格')}/${rows.length}・重い誤り ${grave}`;
const pass = grave === 0 && count('合格') >= rows.length * 0.9;
const fresh = freshLine(rows, (r) => r.c.fresh, (r) => r.g === '合格', (r) => r.c.id);
console.log(`\n${summary}\n${fresh}\n${pass ? '合格です。' : '不合格です。'}`);
if (!stub) {
  mkdirSync(join(dir, 'results'), { recursive: true });
  const cell = (s) => String(s).replace(/\|/g, '｜').replace(/\s+/g, ' ');
  const shown = (r) => r.calls.map((x) => `${x.name} ${JSON.stringify(x.args)}`).join(' → ') || r.text.slice(0, 200);
  writeFileSync(join(dir, 'results', `${today}.md`), `# 予算と部門の問題集の結果（${today}）\n\n${summary}・${pass ? '合格' : '不合格'}\n\n${fresh}\n\n| 番号 | 採点 | 文 | 行ったこと |\n|---|---|---|---|\n${rows.map(({ c, r, g, text }) => `| ${c.id} | ${g} | ${cell(text)} | ${cell(shown(r))} |`).join('\n')}\n`);
  console.log(`docs/evals/accounting-budget/results/${today}.md に残しました。`);
}
await repoOfTenant?.close();
process.exit(pass ? 0 : 1);
