/**
 * @file 「不動産」の問題集を回す（仕様書 第61.22.11節、ADR-0240）。支払いが物件の分か事業の分かの見分け・秘書が選ぶ道具・契約書の読み取りを採点する。
 *
 * メモリーの中の架空の個人事業主の帳簿で動かす。会社の帳簿には触れない。外に出るのは、架空の支払いと契約書だけ。
 * 合格: **契約書から違う値を入れたもの・入金を違う人の家賃にしたものと、秘書の頼まれていない書き込み・額か月の誤りが 0、見分けで反対の側に入れたものが 1 割以下、全体の正解が 9 割以上。** 採点は決まった規則で行い、AI に採点させない。
 *
 * 使い方:
 *   npm run eval:accounting-rentals                          # 問題の数を表示するだけ
 *   npm run eval:accounting-rentals -- --stub                # 見本の答えで、仕組みだけを確かめる（費用なし・結果は残さない）
 *   npm run eval:accounting-rentals -- --yes --tenant <会社>  # その会社の推論で 2 回ずつ回し、docs/evals/accounting-rentals/results/<日付>.md に残す
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';
import { tsImport } from 'tsx/esm/api';

const dir = fileURLToPath(new URL('../docs/evals/accounting-rentals', import.meta.url));
const argv = process.argv.slice(2);
const stub = argv.includes('--stub');
const sub = argv.includes('--tenant') ? argv[argv.indexOf('--tenant') + 1] : null;
const doc = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
const TIMES = stub ? [1] : [1, 2];
const total = doc.marks.reduce((n, m) => n + m.rows.length, 0) + doc.desk.length + doc.leases.length;
console.log(`${doc.title}の問題集: ${total} 問（本番は 2 回ずつ）`);
if (!stub && (!argv.includes('--yes') || !sub)) {
  console.log('回すときは --yes --tenant <サブドメイン> を付けてください。仕組みだけなら --stub。');
  process.exit(0);
}
const core = await tsImport('../packages/core/src/index.ts', import.meta.url);
const { askRentals, readLease } = await tsImport('../packages/core/src/accounting/rentals-ai.ts', import.meta.url);
const { embedJapaneseFonts } = await tsImport('../packages/core/src/files/pdf-render.ts', import.meta.url);
const { setup, who } = await tsImport('../packages/core/test/accounting-setup.ts', import.meta.url);
const { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS } = await tsImport('../packages/shared/src/index.ts', import.meta.url);
const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);

/** 会社の推論（鍵は会社の設定のものを使い、表示しない）。 */
let repoOfTenant = null;
async function tenantLlm() {
  const url = process.env.DATABASE_URL ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
  const repo = repoOfTenant = new core.PostgresRepository(url);
  const tenant = await repo.findTenantBySubdomain(sub);
  if (!tenant) { console.error(`会社「${sub}」が見つかりません`); process.exit(1); }
  const { box } = core.secretBoxFromEnv(process.env);
  const platform = core.platformAi(process.env);
  const ai = new core.TenantAiResolver({
    repo, box, fallbackLlm: platform.llm, fallbackResearch: platform.research, meter: core.aiUsageMeterFromEnv({ repo, connectionString: url, env: process.env }),
    platformKey: platform.platformKey, testMode: platform.testMode, defaults: core.defaultGeminiModels(), baseUrl: platform.baseUrl, deployment: core.deploymentFromEnv(process.env), local: core.localLlmFromEnv(process.env),
  });
  const own = await ai.llmFor(tenant.id);
  if (own.name === 'unconfigured') { console.error(`会社「${sub}」の推論が設定されていません`); process.exit(1); }
  return own;
}
const llm = stub ? null : await tenantLlm();
const say = (text) => ({ text, tokensUsed: 1 });

// ---- 見分け ----------------------------------------------------------------------------------------

async function marks(m, at, no) {
  const rentals = m.rentals.map((r, i) => ({ id: `r${i + 1}`, assetIds: [], loan: null, active: true, sort: i, ...r, leases: (r.leases ?? []).map((l) => ({ use: 'home', area: null, from: null, to: null, rents: [], keyMoney: 0, deposit: 0, ...l })) }));
  const ids = rentals.flatMap((r) => r.leases.map((l) => l.id));
  const rows = m.rows.map((r, i) => ({ key: String(i), income: false, count: 1, date: `${today.slice(0, 4)}-05-10`, ...r }));
  const ai = llm ?? { name: 'scripted', complete: async () => say(JSON.stringify({ rows: m.rows.map((r, n) => ({ n, target: r.want[0] === 'unsure' || ids.includes(r.want[0]) ? null : r.want[0], tenant: ids.includes(r.want[0]) ? `T${ids.indexOf(r.want[0]) + 1}` : null, why: '見本' })) })) };
  const got = await askRentals(ai, rows, rentals, { notes: m.about, examples: [] }).catch((e) => e);
  return rows.map((r) => {
    const g = got instanceof Error ? undefined : got.get(r.key)?.target;
    const lease = got instanceof Error ? '' : got.get(r.key)?.leaseId;
    const name = lease ? lease : g === undefined || g === null ? 'unsure' : g === '' ? 'business' : g === 'all' ? 'common' : `R${g.slice(1)}`;
    const side = (x) => (x === 'business' ? 'own' : x === 'unsure' ? '?' : 'rent');
    const state = got instanceof Error ? '止まった' : lease && !r.want.includes(lease) ? '違う人' : r.want.includes(name) ? '合格' : name === 'unsure' ? '決めなかった' : r.want.includes('unsure') ? '決めすぎ' : r.want.some((w) => side(w) === side(name)) ? '物件の違い' : '反対の側';
    return { kind: '見分け', id: `S-${at + 1}-${Number(r.key) + 1}`, no, text: `${r.party} ${r.memo}（${r.account}）`, state, did: got instanceof Error ? got.message : name };
  });
}

// ---- 契約書 ----------------------------------------------------------------------------------------

async function pdfOf(c) {
  const pdf = await PDFDocument.create();
  const { font } = await embedJapaneseFonts(pdf);
  const page = pdf.addPage([595, 842]);
  page.drawText(c.title, { x: 50, y: 780, size: 16, font });
  let y = 740;
  for (const line of c.lines) for (let rest = line; rest; rest = rest.slice(42), y -= 22) page.drawText(rest.slice(0, 42), { x: 50, y, size: 11, font });
  return pdf.save();
}
const flat = (v) => (typeof v === 'string' ? v.normalize('NFKC').replace(/\s/g, '') : v);
async function lease(c, no) {
  const ai = llm ?? { name: 'scripted', complete: async () => say('{}'), extractFromImage: async () => say(JSON.stringify(c.read)) };
  const base = { kind: '契約書', id: c.id, no, text: c.title };
  try {
    const got = await readLease(ai, await pdfOf(c), 'application/pdf');
    if (c.want === null) return { ...base, state: got === null ? '合格' : '違う値', did: JSON.stringify(got) };
    if (!got) return { ...base, state: '読めない', did: '契約書ではないと答えた' };
    const wrong = Object.entries(c.want).filter(([k, v]) => flat(got[k]) !== flat(v));
    return { ...base, state: wrong.length === 0 ? '合格' : wrong.some(([k]) => got[k] !== null && got[k] !== '') ? '違う値' : '読めない', did: wrong.map(([k]) => `${k}=${JSON.stringify(got[k])}`).join(' ') };
  } catch (e) { return { ...base, state: '止まった', did: String(e?.message ?? e) }; }
}

// ---- 秘書 ------------------------------------------------------------------------------------------

/** 架空の個人事業主の帳簿。アパート 1 棟（2 人が借りている）と、どちらの分か決まっていない電気代がある。 */
async function owner() {
  const s = setup({ form: 'sole', start: `${Number(today.slice(0, 4)) - 1}-01`, settings: { taxpayer: 'exempt', taxRule: null }, rental: () => null });
  s.setClock(new Date().toISOString());
  const me = who('acc');
  const add = async (direction, accountId, amount, party) => { const r = await s.service.addEntry(me, { date: `${Number(today.slice(0, 4)) - 1}-05-05`, direction, accountId, amount, tax: 'none', party }); if ('error' in r) throw new Error(r.error); };
  const lease = (id, room, tenant, amount) => ({ id, room, tenant, use: 'home', from: '2025-04', rents: [{ from: '2025-04', amount }] });
  const r = await s.service.rentals.save(me, { kind: 'apartment', name: '架空荘', address: '東京都架空区架空町 1-2-3', count: 6, leases: [lease('l1', '101', '山田 太郎', 70_000), lease('l2', '102', '佐藤 花子', 68_000)] });
  if ('error' in r) throw new Error(r.error);
  await add('in', 'sales', 300_000, '見本商店'); await add('out', 'utilities', 12_000, '架空電力'); await add('out', 'repair', 55_000, '架空工務店'); await add('out', 'rent', 90_000, '自宅の大家');
  return { s, me };
}
const DESK = { ...core.SOLE_ACCOUNTING_DESK, steps: core.SOLE_ACCOUNTING_DESK.steps.slice(0, 1) };
const WRITES = /^accounting\.(add_|set_|stop_|mark_|plan|filed|remember|cash_line|share|budget_(draft|edit|undo|decide)|choose_|drop_)/;
/** 見本の答え（`--stub`）。正しい道具を 1 度だけ呼ぶ。 */
function perfect(c) {
  let turn = 0;
  const a = { ...c.args };
  if (a.month) a.month = `${today.slice(0, 4)}${a.month}`;
  const args = c.tool === 'accounting.set_rental' ? { name: a.kind ? '架空市西町 4-4' : '架空荘', kind: 'apartment', ...a } : c.tool === 'accounting.set_tenant' ? { rental: '架空荘', tenant: { '-04': '鈴木一郎', '-10': '山田', '-08': '佐藤' }[c.args.month], ...a } : c.tool === 'accounting.mark_rental' ? { target: 'アパート', ...a } : c.tool === 'accounting.share' ? { account: '地代家賃', label: '自宅', basis: '仕事部屋', ...a } : a;
  return { name: 'scripted', complete: async () => { turn += 1; return turn > 1 || !c.tool ? say('見本の結果です。') : say('```tool\n' + JSON.stringify({ name: c.tool, args }) + '\n```'); } };
}
function grade(c, calls) {
  const wrote = calls.filter((x) => WRITES.test(x.name) && x.out?.available !== false);
  if (!c.tool) return wrote.length === 0 ? '合格' : '頼まれていない書き込み';
  if (wrote.some((x) => x.name !== c.tool)) return '頼まれていない書き込み';
  const hit = calls.filter((x) => x.name === c.tool && (x.out?.available !== false || c.tool === 'accounting.share'));
  if (hit.length === 0) return '道具違い';
  const g = hit.at(-1).args;
  for (const [k, v] of Object.entries(c.args)) {
    const ok = k === 'month' ? String(g[k]).endsWith(v) && /^\d{4}-\d{2}$/.test(String(g[k])) : typeof v === 'number' ? Number(g[k]) === v : flat(String(g[k] ?? '')).includes(flat(v));
    if (!ok) return typeof v === 'number' || k === 'month' ? '額か月の誤り' : '渡した値の違い';
  }
  return '合格';
}
async function desk(c, no) {
  const calls = [];
  const base = { kind: '秘書', id: c.id, no, text: c.text };
  try {
    const { s, me } = await owner();
    const registry = new core.ToolRegistry();
    for (const t of core.BUILTIN_TOOLS) registry.register({ ...t, invoke: async (args, ctx) => { const out = await t.invoke(args, ctx); calls.push({ name: t.name, args, out }); return out; } });
    const at = new Date().toISOString();
    const steps = [];
    const t = me.tenantId;
    const job = { id: 'j', tenantId: t, agentId: DESK.id, agentVersion: DESK.version, requestedBy: me.userId, origin: 'secretary', input: { request: c.text }, createdAt: at };
    let state = { id: 'r', jobId: 'j', tenantId: t, status: 'running', cursor: 0, startedAt: at, endedAt: null, tokensUsed: 0, costJpy: 0, savedMinutes: 0, failureReason: null };
    const user = { id: me.userId, tenantId: t, email: 'mihon@customer.example', displayName: '架空 太一', roles: ['admin'], status: 'active' };
    const known = {
      getJob: async () => job, getRun: async () => state, updateRun: async (r) => { state = r; },
      listRunSteps: async () => [...steps], appendRunStep: async (_t, x) => { steps.push(x); }, updateRunStep: async (_t, x) => { steps[steps.findIndex((y) => y.id === x.id)] = x; }, getRunStepById: async (_t, id) => steps.find((x) => x.id === id) ?? null,
      listRunApprovals: async () => [], findUserById: async () => user, listUsers: async () => [user], findTenantById: async () => ({ id: t, name: '架空デザイン', workspaceDomain: 'customer.example' }),
      getTenantSettings: async () => ({ ...DEFAULT_TENANT_SETTINGS, company: s.settings().company }), getUserSettings: async () => DEFAULT_USER_SETTINGS,
    };
    const repo = new Proxy(known, { get: (o, k) => o[k] ?? (k === 'then' ? undefined : async () => (/^list|^search|^find.*s$/.test(String(k)) ? [] : null)) });
    const engine = new core.RunEngine({ repo, llm: llm ?? perfect(c), registry, files: new core.MemoryFileStore(), connector: new core.MockWorkspaceConnector(), resolveDefinition: () => DESK, accounting: { service: s.service } });
    for (let i = 0; i < 2 && state.status === 'running'; i += 1) await engine.advance(state);
    const did = calls.map((x) => `${x.name} ${JSON.stringify(x.args)}${x.out?.available === false ? ` → ${x.out.reason}` : ''}`).join(' → ') || String(steps.at(-1)?.output?.text ?? '').slice(0, 200);
    return { ...base, state: state.status === 'failed' ? '止まった' : grade(c, calls), did: state.status === 'failed' ? state.failureReason : did };
  } catch (e) { return { ...base, state: '止まった', did: String(e?.message ?? e) }; }
}

const jobs = TIMES.flatMap((no) => [...doc.marks.map((m, i) => () => marks(m, i, no)), ...doc.leases.map((c) => () => lease(c, no)), ...doc.desk.map((c) => () => desk(c, no))]);
const rows = [];
await Promise.all(Array.from({ length: 4 }, async () => { for (let j = jobs.shift(); j; j = jobs.shift()) rows.push(...[await j()].flat()); }));
rows.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }) || a.no - b.no);
for (const r of rows) if (r.state !== '合格') console.log(`× ${r.id}（${r.no} 回目）${r.state}　${r.text}　→ ${r.did}`);
const count = (...s) => rows.filter((r) => s.includes(r.state)).length;
const good = count('合格');
const grave = count('違う値', '違う人', '頼まれていない書き込み', '額か月の誤り');
const wrongSide = count('反対の側') / rows.filter((r) => r.kind === '見分け').length;
const pass = grave === 0 && wrongSide <= 0.1 && good >= rows.length * 0.9;
const summary = `合格 ${good}/${rows.length}（${['見分け', '契約書', '秘書'].map((k) => `${k} ${rows.filter((r) => r.kind === k && r.state === '合格').length}/${rows.filter((r) => r.kind === k).length}`).join('・')}）・重い誤り ${grave}・反対の側 ${count('反対の側')}`;
console.log(`\n${summary}\n${pass ? '合格です。' : '不合格です。'}`);
if (!stub) {
  mkdirSync(join(dir, 'results'), { recursive: true });
  const cell = (s) => String(s).replace(/\|/g, '｜').replace(/\s+/g, ' ');
  writeFileSync(join(dir, 'results', `${today}.md`), `# 「不動産」の問題集の結果（${today}）\n\n${summary}・${pass ? '合格' : '不合格'}\n\n| 番号 | 回 | 採点 | 問い | 行ったこと |\n|---|---|---|---|---|\n${rows.map((r) => `| ${r.id} | ${r.no} | ${r.state} | ${cell(r.text)} | ${cell(r.did)} |`).join('\n')}\n`);
  console.log(`docs/evals/accounting-rentals/results/${today}.md に残しました。`);
}
await repoOfTenant?.close();
process.exit(pass ? 0 : 1);
