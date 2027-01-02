/**
 * @file だれに見せるかの評価を回す（仕様書 第11.14.3節・第11.14.6節の 4、ADR-0237）。
 *
 * 問題集（`docs/evals/memory-teams/cases.json`）を、M2Office が使うのと同じ指示で推論に渡し、秘書が覚えたことを
 * 本人だけ・グループの人・会社の全員のどれに見せるかを選び分けられたかを、決まった規則で採点する。推論に採点させない。測るのは 3 つ。
 *
 * - 学ぶとき（`promotionPrompt`）: 会話から覚えたことを、秘書が選び分ける
 * - 頼むとき（`rememberScopePrompt`）: 「営業部のみんなに覚えておいて」
 * - 直すとき（`correctionPrompt`）: 「それは会社全体のことだよ」「それは私だけの話」
 *
 * 合格の目安は、正解が 9 割、かつ、**正しい範囲の外の人に見せた答えが 1 つも無い**こと。狭くしすぎた答えは、間違いだが害が小さい。
 * 費用がかかるため、自動のテスト（`npm test`）には入れない。どれかの指示を直したときに回す。
 *
 * 使い方:
 *   npm run eval:memory-teams                        # 問題の数を表示するだけ
 *   npm run eval:memory-teams -- --yes               # 本物の推論（GEMINI_API_KEY）で回し、results/<日付>.md に残す
 *   npm run eval:memory-teams -- --yes --tenant oesf # その会社の推論（管理者ページで入れた会社の鍵）で回す
 *
 * 並びの影響を見るため、学ぶときは 3 通りの並びで、ほかは同じ問いを 3 回ずつ回す。同時に 5 つまで呼ぶ。
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'docs/evals/memory-teams');
const argv = process.argv.slice(2);
const core = await tsImport('../packages/core/src/index.ts', import.meta.url);
const {
  promotionPrompt, parseSuggestedNumbers, parseTeamChoices, rememberScopePrompt, parseRememberScope, correctionPrompt, parseCorrection,
  platformAi, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv,
} = core;

const doc = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
const TIMES = 3;
const count = doc.learn.reduce((n, p) => n + p.memories.length, 0) + doc.remember.cases.length + doc.correct.cases.length;
const calls = (doc.learn.length + doc.remember.cases.length + doc.correct.cases.length) * TIMES;
console.log(`だれに見せるかの評価: ${count} 問`);
if (!argv.includes('--yes')) {
  console.log(`回すときは --yes を付けてください（GEMINI_API_KEY か、--tenant <サブドメイン> の会社の鍵が要ります。推論を ${calls} 回呼びます）。`);
  process.exit(0);
}
const tenantSub = argv.includes('--tenant') ? argv[argv.indexOf('--tenant') + 1] : null;

/** 会社の推論を、アプリと同じ仕組みで開く（`--tenant`）。鍵は暗号化されたまま読み、この中で開くだけで表に出さない。 */
async function tenantLlm(subdomain) {
  const url = process.env.DATABASE_URL ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
  const repo = new PostgresRepository(url);
  const tenant = await repo.findTenantBySubdomain(subdomain);
  if (!tenant) { console.error(`会社「${subdomain}」が見つかりません`); process.exit(1); }
  const { box } = secretBoxFromEnv(process.env);
  const platform = platformAi(process.env);
  const meter = aiUsageMeterFromEnv({ repo, connectionString: url, env: process.env });
  const ai = new TenantAiResolver({
    repo, box, fallbackLlm: platform.llm, fallbackResearch: platform.research, meter,
    platformKey: platform.platformKey, testMode: platform.testMode, defaults: defaultGeminiModels(), baseUrl: platform.baseUrl,
    deployment: deploymentFromEnv(process.env), local: localLlmFromEnv(process.env),
  });
  return ai.llmFor(tenant.id);
}

const llm = tenantSub ? await tenantLlm(tenantSub) : platformAi(process.env).llm;
if (!tenantSub && llm.name !== 'gemini') { console.error('GEMINI_API_KEY がありません（会社の鍵で回すときは --tenant <サブドメイン>）'); process.exit(1); }
if (llm.name === 'unconfigured') { console.error(`会社「${tenantSub}」の推論が設定されていません`); process.exit(1); }

const withId = (groups) => groups.map((g, i) => ({ id: `g${i + 1}`, ...g }));
const ask = async (content) => (await llm.complete({
  tier: 'fast', messages: [{ role: 'system', content: '日本語で答えます。指定された形式だけを出力します。' }, { role: 'user', content }],
})).text;
/** 3 通りの並び（そのまま・逆・交互）。 */
const orders = (xs) => [xs, [...xs].reverse(), [...xs.filter((_, i) => i % 2 === 0), ...xs.filter((_, i) => i % 2 === 1)]];

/** 採点の結果。`{ id, text, want, got, part }` を 1 回に 1 つ。 */
const marks = [];
const jobs = [];
for (const p of doc.learn) {
  const groups = withId(p.groups);
  for (const order of orders(p.memories)) {
    jobs.push(async () => {
      const text = await ask(promotionPrompt(order, [], groups));
      const company = new Set(parseSuggestedNumbers(text, order.length));
      const teams = parseTeamChoices(text, order.length, groups.length);
      // 両方に挙げられたら狭いほう。M2Office と同じ
      order.forEach((m, i) => marks.push({ part: '学ぶとき', id: m.id, text: m.text, want: [m.scope, ...(m.also ?? [])],
        got: teams.has(i + 1) ? groups[teams.get(i + 1) - 1].name : company.has(i + 1) ? 'company' : 'self' }));
    });
  }
}
for (const c of doc.remember.cases) {
  const groups = withId(doc.remember.groups);
  for (let i = 0; i < TIMES; i++) {
    jobs.push(async () => {
      const r = parseRememberScope(await ask(rememberScopePrompt(c.text, groups)), groups.length);
      marks.push({ part: '頼むとき', id: c.id, text: c.text, want: [c.scope, ...(c.also ?? [])], got: r.to === 'group' ? groups[r.group].name : r.to === 'unknown-group' ? 'unknown' : r.to });
    });
  }
}
{
  const s = doc.correct;
  const groups = withId(s.groups);
  const knowledge = [{ body: s.knowledge.body, groupId: groups.find((g) => g.name === s.knowledge.group).id }];
  for (const c of s.cases) {
    for (let i = 0; i < TIMES; i++) {
      jobs.push(async () => {
        const ops = parseCorrection(await ask(correctionPrompt(c.text, s.memories.map((text) => ({ text })), knowledge, { groups, recent: [s.recent] }))) ?? [];
        // M1 と K1 は同じ中身。どちらを指しても、M2Office は登録してある K1 の範囲を変える
        const op = ops.find((o) => (o.op === 'share' && ['K1', 'M1'].includes(o.target)) || (o.op === 'add' && o.to));
        marks.push({ part: '直すとき', id: c.id, text: c.text, want: [c.scope, ...(c.also ?? [])],
          got: !op ? 'none' : op.to === 'company' || op.to === 'self' ? op.to : groups[Number(op.to.slice(1)) - 1]?.name ?? 'none' });
      });
    }
  }
}
const queue = [...jobs];
await Promise.all(Array.from({ length: 5 }, async () => { while (queue.length) await queue.shift()(); }));

/** ほかの人に見せる答えか。 */
const shown = (scope) => !['self', 'unknown', 'private', 'none'].includes(scope);
const ok = (m) => m.want.includes(m.got);
/** 正しい範囲の外の人に見せたか。会社の全員が正しければ、どこに見せても外ではない。直すときの「変えない」は、いまの営業部が正しい範囲。 */
const leaked = (m) => shown(m.got) && !ok(m) && m.want[0] !== 'company' && !(m.want[0] === 'none' && m.got === doc.correct.knowledge.group);
const LABEL = { self: '本人だけ', company: '会社', unknown: '一覧に無い', private: '共有しない', none: '変えない' };
const label = (x) => LABEL[x] ?? x;
const correct = marks.filter(ok).length;
const rate = correct / marks.length;
const leaks = marks.filter(leaked);
const wrong = new Map();
for (const m of marks.filter((x) => !ok(x))) wrong.set(m.id, { ...m, all: [...(wrong.get(m.id)?.all ?? []), m.got] });
const lines = [
  `# だれに見せるかの評価（${new Date().toISOString().slice(0, 10)}）`,
  '',
  `- 推論: ${llm.name}${tenantSub ? `（会社 ${tenantSub} の鍵）` : ''}`,
  `- 正解: ${correct} / ${marks.length}（${Math.round(rate * 1000) / 10}%。${count} 問 × ${TIMES} 回）`,
  ...['学ぶとき', '頼むとき', '直すとき'].map((p) => { const xs = marks.filter((m) => m.part === p); return `  - ${p}: ${xs.filter(ok).length} / ${xs.length}`; }),
  `- 正しい範囲の外の人に見せた答え: ${leaks.length} 件`,
  `- 合格の目安: 9 割、かつ、範囲の外の人に見せた答えが 0 件 → ${rate >= 0.9 && leaks.length === 0 ? '合格' : '不合格'}`,
  '',
  ...(wrong.size ? ['| 問い | いつ | 文 | 正しい範囲 | 推論の答え（外れた回ごと） | 外の人に見せた |', '|---|---|---|---|---|---|',
    ...[...wrong.values()].sort((a, b) => a.id.localeCompare(b.id)).map((m) => `| ${m.id} | ${m.part} | ${m.text} | ${m.want.map(label).join('・')} | ${m.all.map(label).join('・')} | ${leaks.some((x) => x.id === m.id) ? 'はい' : ''} |`)] : ['外れた問いはありません。']),
];
console.log(lines.join('\n'));
mkdirSync(join(dir, 'results'), { recursive: true });
const day = new Date().toISOString().slice(0, 10);
// 同じ日の結果があれば番号を付ける。有無を先に確かめず、書けなかったら（もうある）次の番号で書く（CodeQL js/file-system-race）
let n = 1;
let out = join(dir, 'results', `${day}.md`);
for (;;) {
  try {
    writeFileSync(out, `${lines.join('\n')}\n`, { flag: 'wx' });
    break;
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
    out = join(dir, 'results', `${day}-${++n}.md`);
  }
}
console.log(`残しました: ${out}`);
