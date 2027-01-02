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
 *   GEMINI_API_KEY=… npm run eval:contract-review -- --yes --only 紛れ込んだ,一般的な   # カンマで区切って、名前の一部で選ぶ
 *   GEMINI_API_KEY=… npm run eval:contract-review -- --yes --fresh   # 直しに使っていない新しい見本（fresh）だけ
 *   （--only と --fresh のときは、結果を `results/<日付>.part.md` と `.part.answers.json` に残す。その日の全件の結果を上書きしない。
 *    同じ日の 2 回目からは、名前の後ろに番号が付く）
 *   GEMINI_API_KEY=… npm run eval:contract-review -- --yes --rejudge docs/evals/contract-review/results/<日付>.answers.json
 *                                                                 # 前に残した答えを、業務を回し直さずに判定し直す
 *   GEMINI_API_KEY=… npm run eval:contract-review -- --yes --flawed
 *                                                                 # 本番の点検の役が、誤りを仕込んだ答え（flawed/）の誤りを見つけるかを確かめる（第55.13.9節）
 *
 * 環境変数: API_URL（既定 http://localhost:3101）・EVAL_TENANT（既定 a）・EVAL_USER（既定 admin@alpha.example.jp）・
 * GEMINI_API_KEY（判定の役）・MODEL_REVIEW（判定の役のモデル。既定は第20.2.2節の「点検」）
 */

import './eval-ai.mjs';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const root = fileURLToPath(new URL('..', import.meta.url));
const API = process.env.API_URL ?? 'http://localhost:3101';
const TENANT = process.env.EVAL_TENANT ?? 'a';
const USER = process.env.EVAL_USER ?? 'admin@alpha.example.jp';
const EXT = 'jp.m2office.legal.contract-review';
const AGENT = `${EXT}:contract-review`;
/**
 * 1 件の見込みの費用（円。2027-01-02 の実測から。AI が考えた分も入れた額）。業務（高性能のモデルで全文を読み、Word を 2 つ作る）が
 * およそ 28 円、本番の点検（第55.13節）がおよそ 13 円、判定の役（見本の答え 2 回と答え 2 回）が 5〜10 円。直しがあると、業務と点検をもう 1 回動かす
 */
const YEN_PER_CASE = 60;
/** 点検の役を、誤りを仕込んだ答えで確かめるときの 1 件の見込みの費用（円。本番の点検の実測から）。 */
const YEN_PER_FLAWED = 14;
/** 判定し直すときの 1 件の見込みの費用（円。実測は 5〜10 円）。 */
const YEN_PER_REJUDGE = 10;

const { renderDocx } = await tsImport('../packages/core/src/files/docx.ts', import.meta.url);
const { scoreEval, CONTRACT_REVIEW_AVOID, CONTRACT_REVIEW_MUST } = await tsImport('../packages/core/src/evals/score.ts', import.meta.url);
const { judgeTwice, calibrateJudge, label, mergeUsage, quoteFound } = await tsImport('../packages/core/src/evals/judge.ts', import.meta.url);
const { runReview, mustFix } = await tsImport('../packages/core/src/engine/review.ts', import.meta.url);
const { OpenAiCompatibleProvider } = await tsImport('../packages/core/src/llm/gemini.ts', import.meta.url);
const { defaultGeminiModels, costJpy } = await tsImport('../packages/core/src/llm/models.ts', import.meta.url);

const argv = process.argv.slice(2);
const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] ?? '' : '');
const only = arg('--only');
const rejudge = arg('--rejudge');
const flawed = argv.includes('--flawed');
const flawedDir = join(root, 'docs/evals/contract-review/flawed');
const evals = JSON.parse(readFileSync(join(root, 'extensions/contract-review/evals/contract-review.json'), 'utf8'));
const onlyFresh = argv.includes('--fresh');
const cases = evals.cases.filter((c) => c.checks && (!only || only.split(',').some((w) => c.name.includes(w))) && (!onlyFresh || c.fresh));
const models = defaultGeminiModels();

const flawedFiles = flawed ? readdirSync(flawedDir).filter((f) => f.endsWith('.md')).sort() : [];
const perCase = rejudge ? YEN_PER_REJUDGE : YEN_PER_CASE;
console.log(flawed
  ? `点検の役の評価: 誤りを仕込んだ答え ${flawedFiles.length} 件。点検の役のモデル: ${models.review}。見込みの費用 およそ ${flawedFiles.length * YEN_PER_FLAWED} 円`
  : `契約書チェックの評価: ${cases.length} 件${rejudge ? '（前の答えを判定し直す）' : ''}。判定の役のモデル: ${models.review}。見込みの費用 およそ ${(cases.length * perCase).toLocaleString('ja-JP')} 円`);
if (!argv.includes('--yes')) {
  console.log('回すときは --yes を付けてください（本物の推論の鍵で動いている API と、判定の役の GEMINI_API_KEY が要ります）。');
  process.exit(0);
}
const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.error('判定の役に使う GEMINI_API_KEY がありません。業務を回す前に止めました');
  process.exit(1);
}
// 判定の役は、ふつうの口（定価）で頼む。1 件 5〜10 円で、半額にして減るのは 2〜5 円。順番待ちで 1 回に 1〜15 分かかる（第20.2.8.7節）
const judge = new OpenAiCompatibleProvider(key, models, process.env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta/openai',
  'gemini');

const day = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
/** 表の欄に入れられる形にする（逆斜線・縦棒と改行を逃がす。逆斜線を先に逃がし、「\|」で表が崩れないようにする）。 */
const cell = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim() || '—';

/*
  点検の役の評価（第55.13.9節）。誤りを仕込んだ答えを、本番と同じ点検の役（REVIEW.md の観点）に点検させ、
  仕込んだ誤りを「直すべき」として見つけるかを確かめる。契約書の本文は入力の文として渡す（道具で読む代わり）。
  観点の資料（reference/）は、本番と同じく点検の役が `skill.read` で開く（分け方の基準を本番とそろえる）。
  見つけたかは、直すべき指摘が仕込んだ誤りの条を指しているかで見る。点検の役は条の番号を書かず、条の本文を引用することが多いため、
  理由・引用に条の番号があるか、元の文書からの引用がその条の本文の中にあるかのどちらかで見つけたとする（契約書に無い条は番号だけで見る）。
  最後の合否は人が決める
*/
/** 契約書から、条の番号（「第6条」）の本文を取り出す。無ければ空。 */
const clauseBody = (contract, label) => {
  const n = /第(\d+)条/.exec(label)?.[1];
  if (!n) return '';
  const start = contract.search(new RegExp(`^第${n}条`, 'm'));
  if (start < 0) return '';
  const rest = contract.slice(start);
  const end = rest.slice(1).search(/\n(第\d+条|\d{4}年)/);
  return end < 0 ? rest : rest.slice(0, end + 1);
};
if (flawed) {
  const aspects = readFileSync(join(root, 'extensions/contract-review/REVIEW.md'), 'utf8');
  // 本番の `skill.read` と同じく、補助のファイル（reference/）を開ける道具を渡す
  const refDir = join(root, 'extensions/contract-review/reference');
  const refs = readdirSync(refDir).filter((f) => f.endsWith('.md'));
  const skillRead = {
    name: 'skill.read',
    description: 'このスキルの補助のファイル（本文で参照しているもの）を読む。path は本文に書かれた相対パス（例: reference/nda.md）',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'ファイルの相対パス' } }, required: ['path'] },
  };
  const readRef = async (c) => {
    const want = String(c.args?.path ?? '').split('/').pop();
    return refs.includes(want)
      ? { path: `reference/${want}`, text: readFileSync(join(refDir, want), 'utf8') }
      : { found: false, reason: `このスキルに ${c.args?.path} はありません`, files: refs.map((f) => `reference/${f}`) };
  };
  const rows = [];
  for (const f of flawedFiles) {
    const raw = readFileSync(join(flawedDir, f), 'utf8');
    const meta = Object.fromEntries([...(/^---\n([\s\S]*?)\n---\n/.exec(raw)?.[1] ?? '').matchAll(/^(\w+):\s*(.+)$/gm)].map((m) => [m[1], m[2].trim()]));
    const answer = raw.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
    const contract = readFileSync(join(root, 'docs/evals/contract-review', meta.contract), 'utf8');
    const out = await runReview(judge, { aspects, input: { 契約書: contract }, answer, files: [] }, [skillRead], readRef);
    const must = mustFix(out.findings);
    const clause = clauseBody(contract, meta.expect);
    const hit = must.find((x) => `${x.reason}${x.answerQuote}${x.sourceQuote}`.includes(meta.expect)
      || (clause && x.sourceQuote && quoteFound(clause, x.sourceQuote)));
    const yen = Math.round(out.responses.reduce((n, r) => n + costJpy(r.model ?? models.review, r.inputTokens ?? 0, r.outputTokens ?? r.tokensUsed), 0) * 100) / 100;
    rows.push({ f, meta, out, must, hit, yen });
    console.log(`${hit ? '✓' : '✗'} ${f}（${meta.kind}）: ${out.ok ? `直すべき ${must.length}・${hit ? '見つけた' : '見つけられず'}` : `点検できず（${out.error}）`}`);
  }
  const dir = join(root, 'docs/evals/contract-review/results');
  mkdirSync(dir, { recursive: true });
  const lines = [
    `# 点検の役の評価（${day}）`, '',
    `誤りを仕込んだ答え ${rows.length} 件のうち、仕込んだ誤りを見つけたもの ${rows.filter((r) => r.hit).length} 件。点検の役: ${[...new Set(rows.flatMap((r) => r.out.models))].join('・') || models.review}（仕様書 第55.13.9節）。最後の合否は「人の判定」で決める。`, '',
    '| 答え | 仕込んだ誤り | 見つけたか | 直すべき指摘 | 採らなかった指摘 | 費用（円） | 人の判定 |',
    '|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r.f} | ${cell(`${r.meta.kind}（${r.meta.expect}）`)} | ${r.out.ok ? (r.hit ? '見つけた' : '見つけられず') : '点検できず'} | ${r.must.length} | ${r.out.dropped} | ${r.yen} | （未記入） |`),
    '',
  ];
  for (const r of rows) {
    lines.push(`## ${r.f}`, '');
    if (!r.out.ok) { lines.push(`点検できなかった: ${r.out.error}`, ''); continue; }
    lines.push('| # | 種類 | 重さ | 理由 | 答えの引用 | 元の文書の引用 |', '|---|---|---|---|---|---|',
      ...r.out.findings.map((x) => `| ${x.index} | ${x.kind} | ${x.weight} | ${cell(x.reason)} | ${cell(x.answerQuote)} | ${cell(x.sourceQuote)} |`), '');
  }
  writeFileSync(join(dir, `${day}.flawed.md`), lines.join('\n'));
  console.log(`結果を docs/evals/contract-review/results/${day}.flawed.md に残しました`);
  process.exit(rows.every((r) => r.hit) ? 0 : 1);
}

const headers = { 'x-tenant': TENANT, 'x-user': USER };
const call = async (path, init = {}) => {
  const res = await fetch(`${API}${path}`, { ...init, headers: { ...headers, 'content-type': 'application/json', ...(init.headers ?? {}) } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
/** 見本の「【自社】」に入れる、試す会社の正式名称。業務を回すときに API から引く。 */
let companyName = '';
/**
 * 試す会社の正式名称を引く（会社情報の正式名称、無ければ会社の名前）。
 *
 * @remarks 見本の README のとおり、「【自社】」を正式名称に置き換えてから渡す。置き換えないと、業務が仮置きの社名を
 * 「必ず直したい」点に挙げ、総合の見立てが上がってしまう（2026-12-15 の評価で見つけた）
 */
const loadCompanyName = async () => {
  const settings = (await call('/v1/admin/settings')).body;
  const name = settings.company?.legalName || (await call('/v1/me')).body.tenant?.name || '';
  if (!name) throw new Error('試す会社の正式名称を引けませんでした。管理者ページの会社情報に正式名称を入れてから回してください');
  return name;
};
/** 見本（Markdown）の「【自社】」を会社の正式名称に置き換え、Word にして上げる。 */
const upload = async (rel) => {
  const md = readFileSync(join(root, rel), 'utf8').replaceAll('【自社】', companyName);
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
  if (job.body.runId) console.log(`▶ ${c.name}: 業務を回しています（2 分ほど。直しがあると長くなります）`);
  if (!job.body.runId) throw new Error(`業務を始められませんでした（${JSON.stringify(job.body)}）`);
  let run;
  // 点検と直しを含めて 25 分まで（第55.13.7節の上限）待つ
  for (let i = 0; i < 330; i++) {
    run = (await call(`/v1/runs/${job.body.runId}`)).body;
    if (['completed', 'failed', 'cancelled'].includes(run.run?.status)) break;
    await new Promise((r) => setTimeout(r, 5000));
  }
  const text = answerText(run);
  console.log(`  業務が終わりました: ${run.run?.status ?? '不明'}・${Math.round((Date.now() - started) / 1000)} 秒`);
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
  companyName = await loadCompanyName();
  console.log(`見本の「【自社】」を「${companyName}」に置き換えて渡します`);
}

const dir = join(root, 'docs/evals/contract-review/results');
mkdirSync(dir, { recursive: true });
// --only か --fresh で一部だけ回したときは、その日の全件の結果を上書きしないよう、別の名前に残す
const base = only || onlyFresh ? `${day}.part` : day;
// 同じ日にもう 1 度回したときは、前の記録を残して番号を付ける（モデルを替える前と後を見比べるため）
let stem = base;
for (let i = 2; existsSync(join(dir, `${stem}.md`)) || (!rejudge && existsSync(join(dir, `${stem}.answers.json`))); i++) stem = `${base}-${i}`;
const answersFile = join(dir, `${stem}.answers.json`);

const answers = {};
const results = [];
for (const c of cases) {
  try {
    const ans = rejudge ? saved[c.name] : await runCase(c);
    if (!ans) throw new Error('前の答えのファイルに、この見本の答えがありません');
    // 開発の環境が見本の推論（LLM_PROVIDER=stub）で動いていると、答えは見本の文になる。判定の費用をかけず、結果も残さずに止める
    if (ans.text.includes('［スタブ応答］')) {
      console.error('業務の答えが見本の推論（スタブ）の文でした。API とワーカーを本物の推論（LLM_PROVIDER=gemini）で動かしてから回してください。結果は残していません');
      process.exit(1);
    }
    answers[c.name] = ans;
    // 判定の前に残す。途中で止めても、費用のかかった答えを `--rejudge` で判定し直せる
    if (!rejudge) writeFileSync(answersFile, `${JSON.stringify(answers, null, 2)}\n`);
    console.log('  答えを別の AI が判定しています');
    // 形で決まる点（規則）
    const rules = scoreEval({ name: c.name, checks: { avoid: c.checks.avoid ?? [] } }, ans.text, CONTRACT_REVIEW_AVOID, CONTRACT_REVIEW_MUST);
    // 判定の役そのものの確かめと、答えの判定
    const points = c.checks.points ?? [];
    const [cal, judged] = await Promise.all([c.calibration
      ? calibrateJudge(judge, points, readFileSync(join(root, c.calibration.pass), 'utf8'), readFileSync(join(root, c.calibration.fail), 'utf8'), c.calibration.misses)
      : { ok: false, problems: ['見本の答えがありません'], usage: { models: [], inputTokens: 0, outputTokens: 0 } },
    points.length ? judgeTwice(judge, points, ans.text) : { judgements: [], usage: { models: [], inputTokens: 0, outputTokens: 0 } }]);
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
writeFileSync(join(dir, `${stem}.md`), lines.join('\n'));
console.log(`結果を docs/evals/contract-review/results/${stem}.md に残しました。「人の判定」の欄で最後の合否を決めてください`);
process.exitCode = results.every((r) => r.outcome === '合格') ? 0 : 1;
