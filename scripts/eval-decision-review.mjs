/**
 * @file 意思決定支援の報告の点検の評価を回す（仕様書 第43.20.2節・第43.20.13節）。
 *
 * 問題集（`docs/evals/decision-review/cases.json`）の報告を、M2Office が使うのと同じ処理（`reviewReport`）で点検し、次の 4 つを測る。
 * - 誤りのある報告（20 件）: わざと入れた誤りを、最初の点検で直すべき点として見つけたか。直した報告から誤りが消えたか
 * - 誤りの無い報告（10 件）: 直すべき点を挙げていないか（余計な直しをさせないか）
 * - 点検が終わるまでの時間（直しを含む）と、点検と直しにかかった費用の目安
 *
 * 合格の目安は、2 回の合わせて、誤りを 9 割以上見つけることと、誤りの無い報告への余計な指摘が 1 割以下。費用がかかるため、自動のテスト（`npm test`）には入れない。
 *
 * 使い方:
 *   npm run eval:decision-review                        # 問題の数を表示し、問題集の形を確かめるだけ
 *   npm run eval:decision-review -- --yes               # 本物の推論（GEMINI_API_KEY）で回し、results/<日付>.md に残す
 *   npm run eval:decision-review -- --yes --tenant oesf # その会社の推論（管理者ページで入れた会社の鍵）で回す
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const ROUNDS = 2;
/** 同時に点検する報告の数（推論の窓口に一度に集めない）。 */
const LANES = 5;
const PASS_FOUND = 0.9;
const PASS_EXTRA = 0.1;
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'docs/evals/decision-review');
const argv = process.argv.slice(2);
const {
  DECISION_REVIEW_ASPECTS, JUDGE_SYSTEM, costJpy, mustFix, reportAsk, reviewReport, runReview,
  platformAi, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);

const { bases, flaws, clean } = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
const byId = new Map(bases.map((b) => [b.id, b]));
/** もとの報告の 1 か所を書き換えた問い。 */
const cases = [
  ...flaws.map((f, i) => ({ ...f, id: `誤り ${i + 1}（${f.base}・観点 ${f.aspect}）` })),
  ...bases.map((b) => ({ base: b.id, id: `誤りなし（${b.id}）` })),
  ...clean.map((c) => ({ ...c, id: `誤りなし（${c.base}・${c.name}）` })),
].map((c) => {
  const base = byId.get(c.base);
  if (c.from !== undefined && base.report.split(c.from).length !== 2) { console.error(`問題集の「${c.id}」の書き換える所が、もとの報告に 1 つだけありません`); process.exit(1); }
  return { ...c, sources: base, report: c.from === undefined ? base.report : base.report.replace(c.from, () => c.to) };
});
console.log(`意思決定支援の報告の点検の評価: 誤りのある報告 ${flaws.length} 件・誤りの無い報告 ${bases.length + clean.length} 件（観点 ${DECISION_REVIEW_ASPECTS.match(/^\d\. /gm).length} つ）`);
if (!argv.includes('--yes')) {
  console.log(`回すときは --yes を付けてください（GEMINI_API_KEY か、--tenant <サブドメイン> の会社の鍵が要ります。推論を ${(flaws.length * 3 + bases.length + clean.length) * ROUNDS} 回ほど呼び、数分かかります）`);
  process.exit(0);
}
const tenantSub = argv.includes('--tenant') ? argv[argv.indexOf('--tenant') + 1] : null;

/** 会社の推論を、アプリと同じ仕組みで開く（`--tenant`）。鍵は暗号化されたまま読み、この中で開くだけで表に出さない。 */
async function tenantLlm(subdomain) {
  const url = process.env.DATABASE_URL ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
  const repo = new PostgresRepository(url);
  const tenant = await repo.findTenantBySubdomain(subdomain);
  if (!tenant) { console.error(`会社「${subdomain}」が見つかりません`); process.exit(1); }
  const platform = platformAi(process.env);
  const ai = new TenantAiResolver({
    repo, box: secretBoxFromEnv(process.env).box, fallbackLlm: platform.llm, fallbackResearch: platform.research,
    meter: aiUsageMeterFromEnv({ repo, connectionString: url, env: process.env }),
    platformKey: platform.platformKey, testMode: platform.testMode, defaults: defaultGeminiModels(), baseUrl: platform.baseUrl,
    deployment: deploymentFromEnv(process.env), local: localLlmFromEnv(process.env),
  });
  return ai.llmFor(tenant.id);
}

const llm = tenantSub ? await tenantLlm(tenantSub) : platformAi(process.env).llm;
if (!tenantSub && llm.name !== 'gemini') { console.error('GEMINI_API_KEY がありません（会社の鍵で回すときは --tenant <サブドメイン>）'); process.exit(1); }
if (llm.name === 'unconfigured') { console.error(`会社「${tenantSub}」の推論が設定されていません`); process.exit(1); }

/** 1 件を点検し、判定の役の直しまで行う。 */
async function run(c, round) {
  const started = Date.now();
  let yen = 0;
  let first = null;
  const add = (r) => { yen += costJpy(r.model ?? '', r.inputTokens ?? r.tokensUsed, r.outputTokens ?? 0); };
  const context = `判断の問い: ${c.sources.question}\n\n材料:\n${c.sources.materials}\n\n主張の一覧:\n${c.sources.claims}\n\n論点の優勢:\n${c.sources.issues}`;
  const got = await reviewReport(c.report, { materials: `判断の問い: ${c.sources.question}\n\n${c.sources.materials}`, claims: c.sources.claims, issues: c.sources.issues }, {
    review: async (m) => { const r = await runReview(llm, m, [], async () => null); r.responses.forEach(add); first ??= r; return r; },
    revise: async (more) => {
      const r = await llm.complete({ tier: 'advanced', messages: [{ role: 'system', content: JUDGE_SYSTEM }, { role: 'user', content: `${reportAsk({ context, crossCheck: false, comparison: '' })}\n${more}` }] });
      add(r);
      return r.text;
    },
  });
  const must = first?.ok ? mustFix(first.findings) : [];
  const mark = c.mark ? new RegExp(c.mark) : null;
  return {
    c, round, seconds: (Date.now() - started) / 1000, yen, ok: first?.ok === true, error: first?.error ?? '', must,
    found: mark ? must.some((f) => mark.test(`${f.answerQuote}${f.reason}`)) : null,
    gone: c.to ? !got.text.includes(c.to) : null, results: got.review.points.map((p) => p.result),
  };
}

const queue = Array.from({ length: ROUNDS }, (_, n) => cases.map((c) => [c, n + 1])).flat();
const total = queue.length;
const done = [];
await Promise.all(Array.from({ length: LANES }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    done.push(await run(...next).catch((e) => ({ c: next[0], round: next[1], seconds: 0, yen: 0, ok: false, error: String(e?.message ?? e), must: [], found: false, gone: false, results: [] })));
    if (done.length % 10 === 0) console.log(`  ${done.length}/${total} 件`);
  }
}));

const bad = done.filter((d) => d.c.mark);
const good = done.filter((d) => !d.c.mark);
const missed = bad.filter((d) => !d.found);
const extra = good.filter((d) => d.must.length > 0);
const failed = done.filter((d) => !d.ok);
const left = bad.filter((d) => d.gone === false);
const mid = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
const max = (xs) => Math.max(0, ...xs);
const span = (xs, k, d, unit) => `中央 ${mid(xs.map((x) => x[k])).toFixed(d)} ${unit}・最大 ${max(xs.map((x) => x[k])).toFixed(d)} ${unit}`;
const pass = failed.length === 0 && (bad.length - missed.length) / bad.length >= PASS_FOUND && extra.length / good.length <= PASS_EXTRA;
const cell = (s) => String(s).replace(/\|/g, '｜').replace(/\s+/g, ' ');
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());
const summary = `見つけた誤り ${bad.length - missed.length}/${bad.length}・誤りの無い報告への余計な指摘 ${extra.length}/${good.length}・点検できなかった ${failed.length}・${pass ? '合格' : '不合格'}`;
const quotes = (d) => d.must.map((f) => `「${f.answerQuote}」${f.reason}`).join(' ／ ') || (d.error || 'なし');
const lines = [
  `# 意思決定支援の報告の点検の評価（${day}）`, '', `${summary}（目安は、9 割以上を見つけることと、余計な指摘が 1 割以下）`, '',
  '| | 誤りのある報告 | 誤りの無い報告 |', '|---|---|---|',
  `| 時間 | ${span(bad, 'seconds', 0, '秒')} | ${span(good, 'seconds', 0, '秒')} |`,
  `| 費用の目安 | ${span(bad, 'yen', 1, '円')} | ${span(good, 'yen', 1, '円')} |`, '',
  `直した後も誤りの文が残った報告: ${left.length} 件${left.length ? `（${left.map((d) => `${d.c.id} ${d.round} 回目`).join('、')}）` : ''}`, '',
  '## 見つけられなかった誤り', '', ...(missed.length ? ['| 問 | 回 | 入れた誤り | 挙げた指摘 |', '|---|---|---|---|', ...missed.map((d) => `| ${cell(d.c.id)} | ${d.round} | ${cell(d.c.to || `「${d.c.from}」を消した`)} | ${cell(quotes(d))} |`)] : ['なし']), '',
  '## 誤りの無い報告への余計な指摘', '', ...(extra.length ? ['| 問 | 回 | 挙げた指摘 |', '|---|---|---|', ...extra.map((d) => `| ${cell(d.c.id)} | ${d.round} | ${cell(quotes(d))} |`)] : ['なし']), '',
  '## すべての点検', '', '| 問 | 回 | 結果 | 秒 | 円 |', '|---|---|---|---|---|',
  ...[...done].sort((a, b) => a.round - b.round || cases.indexOf(a.c) - cases.indexOf(b.c)).map((d) => `| ${cell(d.c.id)} | ${d.round} | ${cell(d.results.join('・') || d.error)} | ${d.seconds.toFixed(0)} | ${d.yen.toFixed(1)} |`), '',
];
console.log(summary);
for (const d of missed) console.log(`  × 見つけられなかった: ${d.c.id}（${d.round} 回目）`);
for (const d of extra) console.log(`  × 余計な指摘: ${d.c.id}（${d.round} 回目）: ${quotes(d).slice(0, 200)}`);
for (const d of failed) console.log(`  × 点検できなかった: ${d.c.id}（${d.round} 回目）: ${d.error}`);
mkdirSync(join(dir, 'results'), { recursive: true });
// 同じ日の結果があれば番号を付ける。有無を先に確かめず、書けなかったら（もうある）次の番号で書く（CodeQL js/file-system-race）
for (let n = 1; ; n++) {
  const out = join(dir, 'results', n === 1 ? `${day}.md` : `${day}-${n}.md`);
  try {
    writeFileSync(out, lines.join('\n'), { flag: 'wx' });
    console.log(`残しました: ${out}`);
    break;
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
  }
}
process.exit(pass ? 0 : 1);
