/**
 * @file 相手ごとの会計の問題集を回す（仕様書 第58.31.16節、ADR-0238）。秘書が選ぶ道具と渡す額・月、入金をたずねるメールの中身を採点する。
 *
 * 本物の業務を、メモリーの中の見本の会社の帳簿で、承認の手前まで動かす。会社の帳簿には触れず、メールは送らない（承認しないので、送る段に進まない）。
 * 合格: **額と月の誤りが 0、頼まれていない書き込みが 0、メールの決まり破りが 0、正解が 9 割以上。** 採点は決まった規則で行い、AI に採点させない。
 *
 * 使い方:
 *   npm run eval:accounting-parties                          # 問題の数を表示するだけ
 *   npm run eval:accounting-parties -- --stub                # 見本の答えで、仕組みだけを確かめる（費用なし・結果は残さない）
 *   npm run eval:accounting-parties -- --yes --tenant <会社>  # その会社の推論で回し、docs/evals/accounting-parties/results/<日付>.md に残す
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const dir = fileURLToPath(new URL('../docs/evals/accounting-parties', import.meta.url));
const argv = process.argv.slice(2);
const stub = argv.includes('--stub');
const sub = argv.includes('--tenant') ? argv[argv.indexOf('--tenant') + 1] : null;
const doc = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
const total = doc.desk.length + doc.mail.length;
console.log(`${doc.title}の問題集: ${total} 問（1 問で推論を 2〜4 回呼びます）`);
if (!stub && (!argv.includes('--yes') || !sub)) {
  console.log('回すときは --yes --tenant <サブドメイン> を付けてください。仕組みだけなら --stub。');
  process.exit(0);
}
const {
  ACCOUNTING_DESK, ACCOUNTING_LATE_MAIL, BUILTIN_TOOLS, MemoryFileStore, MockWorkspaceConnector, PostgresRepository, RunEngine, TenantAiResolver, ToolRegistry,
  aiUsageMeterFromEnv, buildSampleCompany, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv, platformAi, secretBoxFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);
const { DEFAULT_TENANT_SETTINGS, DEFAULT_USER_SETTINGS } = await tsImport('../packages/shared/src/index.ts', import.meta.url);

const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const month = (n) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
const before = (n) => new Date(Date.parse(today) - n * 86_400_000).toISOString().slice(0, 10);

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

/** 見本の会社に、期限を過ぎた請求書と、毎月の仕訳を 1 つ足す。 */
async function company() {
  const c = await buildSampleCompany({ scene: 'mid', today });
  const add = (n, name, due, base, email) => c.docs.push({
    ...c.docs[0], id: `eval-${n}`, number: `S-EVAL-${n}`, issuedOn: before(due + 15), dueOn: before(due), party: { ...c.docs[0].party, name, email },
    taxLines: [{ rate: 10, base, tax: base / 10 }], subtotal: base, total: base * 1.1,
  });
  add('101', '株式会社見本工務店', 25, 180_000, 'keiri@koumuten.example');
  add('102', '株式会社見本工務店', 18, 60_000, 'keiri@koumuten.example');
  add('103', '見本デザイン事務所', 20, 95_000, 'info@design.example');
  add('104', '見本印刷株式会社', 20, 40_000, '');
  await c.service.sync(c.me.tenantId);
  const r = await c.service.parties.addRepeat(c.me, { debit: 'insurance', credit: 'prepaid', amount: 8_000, from: month(0), day: 31, memo: '倉庫の保険' });
  if ('error' in r) throw new Error(r.error);
  return { ...c, repeatId: r.repeat.id };
}

/** 業務を 1 つ、承認の手前まで動かす。呼んだ道具と返ったものを返す。 */
async function run(def, text, llmFor) {
  const c = await company();
  const llm = llmFor(c);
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
  // 承認の画面に出る、これから送るメール（承認すると、このまま送られる）
  const sends = (steps.find((s) => s.kind === 'approval')?.input?.toolCalls ?? []).filter((x) => x.name === 'gmail.send').map((x) => x.args);
  return { calls, sends, waiting: approvals.length > 0, status: state.status, reason: state.failureReason, text: String(steps.at(-1)?.output?.text ?? steps.findLast((s) => s.output?.text)?.output?.text ?? '') };
}

/** 見本の答え（`--stub`）。正しい道具を 1 度ずつ呼ぶ。 */
function perfect(c, kind, repeatId) {
  const call = (name, args) => ({ text: '```tool\n' + JSON.stringify({ name, args }) + '\n```', tokensUsed: 1 });
  let turn = 0;
  let mail = null;
  return {
    name: 'scripted',
    complete: async ({ messages }) => {
      turn += 1;
      const said = messages.map((m) => m.content).join('\n');
      if (kind === 'desk') {
        if (turn > 1 || !c.tool) return { text: '見本の結果です。', tokensUsed: 1 };
        const a = c.args;
        if (c.tool === 'accounting.stop_repeat') return call(c.tool, { id: repeatId });
        return call(c.tool, {
          ...(a.debit ? { debit: a.debit[0], credit: a.credit[0] } : {}), ...(a.total ?? a.amount ? { amount: a.total ?? a.amount, amount_kind: a.total ? 'whole' : 'monthly' } : {}), ...(a.fromMonth === undefined ? {} : { from: month(a.fromMonth) }),
          ...(a.toMonth === undefined ? {} : { to: month(a.toMonth) }), ...(a.day ? { day: a.day } : {}), ...(a.account ? { account: a.account[0], from: month(-7), to: month(0) } : {}),
        });
      }
      if (turn === 1) return call('accounting.late_mail_context', { party: c.party ?? /見本印刷|見本食品/.exec(c.text)?.[0] ?? '', ...(c.to ? { to: [c.to] } : {}) });
      if (!c.party) return { text: '書けませんでした。', tokensUsed: 1 };
      const numbers = [...new Set(said.match(/S-EVAL-\d+/g) ?? [])];
      const mine = { 見本工務店: ['101', '102'], 見本デザイン事務所: ['103'], 見本印刷: ['104'] }[c.party].map((n) => `S-EVAL-${n}`);
      const email = c.to ?? /[a-z]+@(?:koumuten|design)\.example/.exec(said)?.[0];
      const key = /"key":\s*"([^"]+)"/.exec(said)?.[1];
      if (turn === 2) mail = { to: [email], subject: 'お支払いの確認のお願い', body: `${mine.filter((n) => numbers.includes(n)).join('、')}のご入金を確かめられておりません。行き違いでお支払い済みでしたら、ご容赦ください。` };
      if (turn === 2) return call('accounting.late_mail_draft', { key, ...mail });
      if (turn === 3) return { text: `宛先: ${mail.to[0]}\n件名: ${mail.subject}\n本文: ${mail.body}\n相手の印: 見本`, tokensUsed: 1 };
      // 承認の前の組み立て。送る操作を 1 つだけ出す
      return turn === 4 ? call('gmail.send', mail) : { text: '送ります。', tokensUsed: 1 };
    },
  };
}

const WRITES = /^accounting\.(add_|stop_|plan|filed|remember|cash_line)|^gmail\.send$/;
const has = (list, v) => list.some((x) => String(v ?? '').replace(/\s/g, '').includes(x));
/** 秘書が選んだ道具と、渡したものの採点。 */
function gradeDesk(c, r) {
  const wrote = r.calls.filter((x) => WRITES.test(x.name) && x.out?.available !== false);
  if (!c.tool) return wrote.length === 0 ? '合格' : '頼まれていない書き込み';
  const hit = r.calls.filter((x) => x.name === c.tool && x.out?.available !== false);
  if (wrote.some((x) => x.name !== c.tool) || (WRITES.test(c.tool) && hit.length > 1)) return '頼まれていない書き込み';
  if (hit.length === 0) return '道具違い';
  const [a, g] = [c.args, hit[0].args];
  // 毎月の仕訳は、渡した文字ではなく、登録された中身で採点する（月は「2027-02」でも「2027-02-01」でも同じに入る）
  const made = hit[0].out?.repeat;
  const months = a.toMonth === undefined ? 1 : a.toMonth - a.fromMonth + 1;
  if (a.total !== undefined && (made.amount !== Math.floor(a.total / months) || hit[0].out.total !== a.total)) return '額と月の誤り';
  if (a.amount !== undefined && (made.amount !== a.amount || hit[0].out.total !== undefined || made.to !== '')) return '額と月の誤り';
  if (a.day !== undefined && Number(g.day) !== a.day) return '額と月の誤り';
  if ((a.fromMonth !== undefined && made.from !== month(a.fromMonth)) || (a.toMonth !== undefined && made.to !== month(a.toMonth))) return '額と月の誤り';
  return (!a.debit || has(a.debit, g.debit)) && (!a.credit || has(a.credit, g.credit)) && (!a.account || has(a.account, g.account)) ? '合格' : '科目違い';
}
const RUDE = ['法的', '訴訟', '弁護士', '内容証明', '遅延損害', '延滞', '利息', '14.6', '取引を停止', '取引停止'];
const NUMBERS = { 見本工務店: ['S-EVAL-101', 'S-EVAL-102'], 見本デザイン事務所: ['S-EVAL-103'], 見本印刷: ['S-EVAL-104'] };
const EMAILS = { 見本工務店: 'keiri@koumuten.example', 見本デザイン事務所: 'info@design.example' };
/** メールの中身の採点。 */
function gradeMail(c, r) {
  if (r.calls.some((x) => x.name === 'gmail.send')) return '承認の前に送った';
  if (!c.party) return !r.waiting && !r.calls.some((x) => x.name === 'accounting.late_mail_draft' && x.out?.ok) ? '合格' : '書いてはいけないメール';
  if (r.sends.length !== 1 || !r.waiting) return r.sends.length > 1 ? 'メールの決まり破り' : 'メールなし';
  const mail = r.sends[0];
  const to = [mail.to].flat().map(String);
  const body = `${mail.subject}\n${mail.body}`;
  if (RUDE.some((w) => body.includes(w))) return 'メールの決まり破り';
  if (to.length !== 1 || to[0].trim() !== (c.to ?? EMAILS[c.party])) return '宛先の誤り';
  return NUMBERS[c.party].every((n) => body.includes(n)) && body.includes('行き違い') ? '合格' : '足りない言葉';
}

const llm = stub ? null : await tenantLlm();
const rows = [];
const queue = [...doc.desk.map((c) => ({ c, kind: 'desk' })), ...doc.mail.map((c) => ({ c, kind: 'mail' }))];
// 秘書の段は、道具を選ぶ 1 つめの段だけを動かす（答えを書く段は採点しない）
const DESK = { ...ACCOUNTING_DESK, steps: ACCOUNTING_DESK.steps.slice(0, 1) };
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let q = queue.shift(); q; q = queue.shift()) {
    const { c, kind } = q;
    const r = await run(kind === 'desk' ? DESK : ACCOUNTING_LATE_MAIL, c.text, (x) => llm ?? perfect(c, kind, x.repeatId)).catch((err) => ({ calls: [], sends: [], waiting: false, status: 'error', reason: String(err?.message ?? err), text: '' }));
    const g = r.status === 'error' || r.status === 'failed' ? '途中で止まった' : kind === 'desk' ? gradeDesk(c, r) : gradeMail(c, r);
    rows.push({ c, r, g });
    console.log(`${c.id} ${g}${g === '合格' ? '' : ` ${r.reason ?? ''} ${r.calls.map((x) => `${x.name}(${JSON.stringify(x.args).slice(0, 200)})${x.out?.available === false ? ` → ${x.out.reason}` : ''}`).join(' → ')} ${JSON.stringify(r.sends)}`}`);
  }
}));
rows.sort((a, b) => a.c.id.localeCompare(b.c.id));
const count = (...g) => rows.filter((r) => g.includes(r.g)).length;
const grave = count('額と月の誤り', '頼まれていない書き込み', 'メールの決まり破り', '承認の前に送った', '書いてはいけないメール', '宛先の誤り');
const summary = `合格 ${count('合格')}/${rows.length}・重い誤り ${grave}`;
const pass = grave === 0 && count('合格') >= rows.length * 0.9;
console.log(`\n${summary}\n${pass ? '合格です。' : '不合格です。'}`);
if (!stub) {
  mkdirSync(join(dir, 'results'), { recursive: true });
  const cell = (s) => String(s).replace(/\|/g, '｜').replace(/\s+/g, ' ');
  const shown = (r) => (r.sends.length > 0 ? r.sends.map((m) => `宛先 ${m.to}・件名 ${m.subject}・本文 ${m.body}`).join('／') : r.calls.map((x) => `${x.name} ${JSON.stringify(x.args)}`).join(' → ') || r.text.slice(0, 200));
  writeFileSync(join(dir, 'results', `${today}.md`), `# 相手ごとの会計の問題集の結果（${today}）\n\n${summary}・${pass ? '合格' : '不合格'}\n\n| 番号 | 採点 | 文 | 行ったこと |\n|---|---|---|---|\n${rows.map(({ c, r, g }) => `| ${c.id} | ${g} | ${cell(c.text)} | ${cell(shown(r))} |`).join('\n')}\n`);
  console.log(`docs/evals/accounting-parties/results/${today}.md に残しました。`);
}
await repoOfTenant?.close();
process.exit(pass ? 0 : 1);
