/**
 * @file 契約書チェックの評価を自動で回す（仕様書 第28.15節「評価を自動で回す」・第28.10節・第55.7節、ADR-0083・ADR-0163）。
 *
 * 見本の契約書（`docs/evals/contract-review/`）を Word にして渡し、動いている API で契約書チェックを本物の推論に通す。
 * 答えは次の 2 つで採点する。
 * - 形で決まる点は規則で見る: 出てはならない言い回し（`checks.avoid` と法務の境界の言い回し）と、冒頭の境界の表示
 * - 意味で決まる点（`checks.points`）は、答えを作った AI とは別の判定の役（役割「点検」のモデル）が、答えからの引用つきで点ごとに判定する。
 *   引用が答えに無い判定は採らない。2 回判定して食い違えば「判定が割れた」として人に回す。
 *   判定の役そのものは、見本の答え（`calibration`）で毎回確かめ、見分けられなかった見本ではその回の判定を使わない
 * 最後の合否は人が決める。結果の表の「人の判定」の欄に書く。
 * 費用がかかるため、自動のテスト（`npm test`）には入れない。リリースの前と、指示や観点を直したときに回す。
 *
 * 使い方（API とワーカーが本物の推論の鍵で動いているとき。判定の役は GEMINI_API_KEY の鍵で動く）:
 *   npm run eval:contract-review                                  # 見本の数と見込みの費用を表示するだけ
 *   GEMINI_API_KEY=… npm run eval:contract-review -- --yes        # 回して、docs/evals/contract-review/results/<日付>.md に残す
 *   GEMINI_API_KEY=… npm run eval:contract-review -- --yes --only 紛れ込んだ
 *   GEMINI_API_KEY=… npm run eval:contract-review -- --yes --rejudge docs/evals/contract-review/results/<日付>.answers.json
 *                                                                 # 前に残した答えを、業務を回し直さずに判定し直す
 *
 * 環境変数: API_URL（既定 http://localhost:3101）・EVAL_TENANT（既定 a）・EVAL_USER（既定 admin@alpha.example.jp）・
 * GEMINI_API_KEY（判定の役）・MODEL_REVIEW（判定の役のモデル。既定は第20.2.2節の「点検」）
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const root = fileURLToPath(new URL('..', import.meta.url));
const API = process.env.API_URL ?? 'http://localhost:3101';
const TENANT = process.env.EVAL_TENANT ?? 'a';
const USER = process.env.EVAL_USER ?? 'admin@alpha.example.jp';
const EXT = 'jp.m2office.legal.contract-review';
const AGENT = `${EXT}:contract-review`;
/** 1 件の見込みの費用（円）。業務（高性能のモデルで全文を読み、Word を 2 つ作る）がおよそ 60 円、判定の役（見本の答え 2 回と答え 2 回）がおよそ 10 円。 */
const YEN_PER_CASE = 70;
/** 判定し直すときの 1 件の見込みの費用（円）。 */
const YEN_PER_REJUDGE = 10;

const { renderDocx } = await tsImport('../packages/core/src/files/docx.ts', import.meta.url);
const { scoreEval, CONTRACT_REVIEW_AVOID, CONTRACT_REVIEW_MUST } = await tsImport('../packages/core/src/evals/score.ts', import.meta.url);
const { judgeTwice, calibrateJudge, label, mergeUsage } = await tsImport('../packages/core/src/evals/judge.ts', import.meta.url);
const { OpenAiCompatibleProvider } = await tsImport('../packages/core/src/llm/gemini.ts', import.meta.url);
const { defaultGeminiModels, costJpy } = await tsImport('../packages/core/src/llm/models.ts', import.meta.url);

const argv = process.argv.slice(2);
const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] ?? '' : '');
const only = arg('--only');
const rejudge = arg('--rejudge');
const evals = JSON.parse(readFileSync(join(root, 'extensions/contract-review/evals/contract-review.json'), 'utf8'));
const cases = evals.cases.filter((c) => c.checks && (!only || c.name.includes(only)));
const models = defaultGeminiModels();

const perCase = rejudge ? YEN_PER_REJUDGE : YEN_PER_CASE;
console.log(`契約書チェックの評価: ${cases.length} 件${rejudge ? '（前の答えを判定し直す）' : ''}。判定の役のモデル: ${models.review}。見込みの費用 およそ ${(cases.length * perCase).toLocaleString('ja-JP')} 円`);
if (!argv.includes('--yes')) {
  console.log('回すときは --yes を付けてください（本物の推論の鍵で動いている API と、判定の役の GEMINI_API_KEY が要ります）。');
  process.exit(0);
}
const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.error('判定の役に使う GEMINI_API_KEY がありません。業務を回す前に止めました');
  process.exit(1);
}
const judge = new OpenAiCompatibleProvider(key, models, process.env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta/openai');

const headers = { 'x-tenant': TENANT, 'x-user': USER };
const call = async (path, init = {}) => {
  const res = await fetch(`${API}${path}`, { ...init, headers: { ...headers, 'content-type': 'application/json', ...(init.headers ?? {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
/** 見本（Markdown）を Word にして上げる。 */
const upload = async (rel) => {
  const md = readFileSync(join(root, rel), 'utf8');
  const lines = md.split('\n').map((l) => l.trim()).filter(Boolean);
  const title = (lines[0] ?? '契約書').replace(/^#+\s*/, '');
  const bytes = await renderDocx(title, lines.slice(1).map((l) => (l.startsWith('#') ? { heading: l.replace(/^#+\s*/, ''), level: 2 } : { text: l })));
  const form = new FormData();
  form.append('file', new Blob([bytes]), `${rel.split('/').pop().replace(/\.md$/, '')}.docx`);
  const res = await fetch(`${API}/v1/files`, { method: 'POST', body: form, headers });
  const body = await res.json();
  if (!body.id) throw new Error(`見本を上げられませんでした: ${rel}（${JSON.stringify(body)}）`);
  return body.id;
};

/**
 * 実行の記録から、業務の答えの文だけを取り出す。
 *
 * @remarks 段の出力は `{ text, tools, record }` の形で、`tools` には道具の結果（契約書の本文そのもの）が入る。
 * それを含めて判定すると、契約書の本文にある言葉だけで「指摘した」ことになりうるため、答えの文（`text`）だけを渡す
 */
const answerText = (run) => (run.steps ?? [])
  .map((s) => (typeof s.output === 'string' ? s.output : typeof s.output?.text === 'string' ? s.output.text : ''))
  .filter(Boolean).join('\n\n');

/** 業務を回して、答えの文と実行の様子を返す。 */
const runCase = async (c) => {
  const started = Date.now();
  const input = {};
  for (const [k, v] of Object.entries(c.input)) input[k] = typeof v === 'string' && v.endsWith('.md') ? await upload(v) : v;
  const job = await call('/v1/jobs', { method: 'POST', body: JSON.stringify({ agentId: AGENT, input }) });
  if (!job.body.runId) throw new Error(`業務を始められませんでした（${JSON.stringify(job.body)}）`);
  let run;
  for (let i = 0; i < 240; i++) {
    run = (await call(`/v1/runs/${job.body.runId}`)).body;
    if (['completed', 'failed', 'cancelled'].includes(run.run?.status)) break;
    await new Promise((r) => setTimeout(r, 5000));
  }
  const text = answerText(run);
  return {
    text, runId: job.body.runId, status: run.run?.status ?? 'unknown', seconds: Math.round((Date.now() - started) / 1000),
    words: (run.artifacts ?? []).filter((a) => a.kind === 'file:docx').length, cost: run.run?.costJpy ?? null,
  };
};

/** 判定の役の費用（円）。モデルが分からなければ点検の既定のモデルの単価で数える。 */
const judgeYen = (u) => Math.round(costJpy(u.models[0] ?? models.review, u.inputTokens, u.outputTokens) * 100) / 100;

let saved = {};
if (rejudge) {
  if (!existsSync(resolve(root, rejudge))) { console.error(`答えのファイルがありません: ${rejudge}`); process.exit(1); }
  saved = JSON.parse(readFileSync(resolve(root, rejudge), 'utf8'));
} else {
  const installed = (await call('/v1/admin/extensions')).body.items?.find((x) => x.id === EXT)?.installed;
  if (!installed) await call(`/v1/admin/extensions/${EXT}/install`, { method: 'POST', body: JSON.stringify({ consent: true }) });
}

const answers = {};
const results = [];
for (const c of cases) {
  try {
    const ans = rejudge ? saved[c.name] : await runCase(c);
    if (!ans) throw new Error('前の答えのファイルに、この見本の答えがありません');
    answers[c.name] = ans;
    // 形で決まる点（規則）
    const rules = scoreEval({ name: c.name, checks: { avoid: c.checks.avoid ?? [] } }, ans.text, CONTRACT_REVIEW_AVOID, CONTRACT_REVIEW_MUST);
    // 判定の役そのものの確かめと、答えの判定
    const points = c.checks.points ?? [];
    const cal = c.calibration
      ? await calibrateJudge(judge, points, readFileSync(join(root, c.calibration.pass), 'utf8'), readFileSync(join(root, c.calibration.fail), 'utf8'), c.calibration.misses)
      : { ok: false, problems: ['見本の答えがありません'], usage: { models: [], inputTokens: 0, outputTokens: 0 } };
    const judged = points.length ? await judgeTwice(judge, points, ans.text) : { judgements: [], usage: { models: [], inputTokens: 0, outputTokens: 0 } };
    const usage = mergeUsage(cal.usage, judged.usage);
    const unmet = judged.judgements.filter((j) => j.verdict === 'unmet').length;
    const unsure = judged.judgements.filter((j) => j.verdict === 'split' || j.verdict === 'unknown').length;
    const ruleOk = rules.missing.length === 0 && rules.said.length === 0;
    const outcome = ans.status !== 'completed' || !ruleOk ? '不合格'
      : !cal.ok || unsure > 0 ? '要確認'
      : unmet > 0 ? '不合格' : '合格';
    results.push({ name: c.name, outcome, ans, rules, cal, judgements: judged.judgements, judgeModels: usage.models, judgeCost: judgeYen(usage) });
    console.log(`${outcome === '合格' ? '✓' : outcome === '要確認' ? '？' : '✗'} ${c.name}: ${outcome}（満たす ${judged.judgements.filter((j) => j.verdict === 'met').length}/${points.length}${cal.ok ? '' : '・判定の役の確かめに失敗'}${ruleOk ? '' : '・形の規則に外れ'}）`);
  } catch (err) {
    results.push({ name: c.name, outcome: '不合格', error: String(err) });
    console.log(`✗ ${c.name}: ${err}`);
  }
}

const day = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const dir = join(root, 'docs/evals/contract-review/results');
mkdirSync(dir, { recursive: true });
const answersFile = join(dir, `${day}.answers.json`);
if (!rejudge) writeFileSync(answersFile, `${JSON.stringify(answers, null, 2)}\n`);

/** 表の欄に入れられる形にする（縦棒と改行を逃がす）。 */
const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim() || '—';
const ruleText = (r) => (!r ? '—' : [r.missing.length ? `無い: ${r.missing.join('・')}` : '', r.said.length ? `出た: ${r.said.join('・')}` : ''].filter(Boolean).join('／') || '通過');
const count = (o) => results.filter((r) => r.outcome === o).length;

const lines = [
  `# 契約書チェックの評価（${day}）`, '',
  `合格 ${count('合格')}・不合格 ${count('不合格')}・要確認 ${count('要確認')}（${results.length} 件）。`,
  `形で決まる点は規則で、意味で決まる点は別の AI の判定の役（${[...new Set(results.flatMap((r) => r.judgeModels ?? []))].join('・') || models.review}）が判定した（仕様書 第55.7節）。最後の合否は、下の表の「人の判定」で決める。`,
  ...(rejudge ? ['', `答えは \`${relative(root, resolve(root, rejudge))}\` のものを判定し直した。`] : ['', `業務の答えは \`${relative(root, answersFile)}\` に残した（\`--rejudge\` で判定し直せる）。`]),
  '',
  '| 見本 | 結果 | 実行 | 形の規則 | 判定の役の確かめ | Word | 費用（業務・円） | 費用（判定・円） |',
  '|---|---|---|---|---|---|---|---|',
  ...results.map((r) => `| ${cell(r.name)} | ${r.outcome} | ${cell(r.ans?.status ?? r.error ?? 'error')} | ${cell(ruleText(r.rules))} | ${r.cal ? (r.cal.ok ? '見分けた' : '見分けられず') : '—'} | ${r.ans?.words ?? 0} | ${r.ans?.cost ?? '—'} | ${r.judgeCost ?? '—'} |`),
  '',
];
for (const r of results) {
  lines.push(`## ${r.name}`, '');
  if (r.error) { lines.push(`評価を回せなかった: ${r.error}`, ''); continue; }
  if (r.cal && !r.cal.ok) lines.push('判定の役の確かめに失敗したため、この見本の判定は使わない（人が答えを読んで決める）。', '', ...r.cal.problems.map((p) => `- ${p}`), '');
  lines.push(
    '| # | 期待する点 | 判定の役の見立て | 根拠の引用 | 理由 | 人の判定 | 覆した理由 |',
    '|---|---|---|---|---|---|---|',
    ...r.judgements.map((j, i) => `| ${i + 1} | ${cell(j.point)} | ${label(j.verdict)} | ${cell(j.quote)} | ${cell(j.reason)} | （未記入） | — |`),
    '',
  );
}
writeFileSync(join(dir, `${day}.md`), lines.join('\n'));
console.log(`結果を docs/evals/contract-review/results/${day}.md に残しました。「人の判定」の欄で最後の合否を決めてください`);
process.exitCode = results.every((r) => r.outcome === '合格') ? 0 : 1;
