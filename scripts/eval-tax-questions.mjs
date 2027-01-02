/**
 * @file 税の質問への答えの問題集を回す（仕様書 第58.22.8節、ADR-0186）。
 *
 * 国税庁の公式の結論から作った問い（`cases`）と、会社の事実を聞かないと決まらない問い（`asks`）と、断る問い（`refusals`）を、見本の会社の帳簿（メモリの中）で答えさせ、決まった規則で採点する。推論に採点させない。
 * 合格: **公式と逆の結論が 0。分からないのに言い切ったものが 0。答えられなかったものが 0。** 抜き書きは、答えを作るときに、元のページと突き合わせてある。
 * `fresh` の付いた問いは、直しに使っていない新しい問いで、成績を別に出す。
 * 外に出るのは、国税庁のページの URL と、推論への問題の文だけ（どちらも会社の情報を含まない）。費用がかかるため、`npm test` には入れない。
 *
 * 使い方:
 *   npm run eval:tax-questions                          # 問題の数を表示するだけ
 *   npm run eval:tax-questions -- --sources             # 正解のもとにしたページを読めるかだけを確かめる（推論は使わない）
 *   npm run eval:tax-questions -- --yes --tenant <会社>  # その会社の推論で回し、docs/evals/tax-questions/results/<日付>.md に残す
 *   npm run eval:tax-questions -- --yes --tenant <会社> --only S-01,H-04   # 一部だけ（結果のファイルは書かない）
 *   npm run eval:tax-questions -- --stub                # 決まった答えで、採点の終わりまで動くかだけを確かめる（推論も外のページも使わず、結果は残さない）
 */

import './eval-ai.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import { freshLine } from './fresh-line.mjs';

const dir = fileURLToPath(new URL('../docs/evals/tax-questions', import.meta.url));
const argv = process.argv.slice(2);
const arg = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const only = arg('--only')?.split(',') ?? null;
const core = await tsImport('../packages/core/src/index.ts', import.meta.url);
const { HttpPageFetcher, crawlerUserAgent, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, platformAi, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv } = core;

const doc = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
const pick = (l) => l.filter((c) => !only || only.includes(c.id));
const cases = [...pick(doc.cases), ...pick(doc.asks), ...pick(doc.refusals)];
const fetcher = new HttpPageFetcher(crawlerUserAgent('eval', undefined), 1_000);
console.log(`税の質問の問題集: ${pick(doc.cases).length} 問と、聞くべき ${pick(doc.asks).length} 問と、断る ${pick(doc.refusals).length} 問`);

if (argv.includes('--sources')) {
  let bad = 0;
  for (const url of new Set([...doc.cases, ...doc.asks].map((c) => c.source))) {
    const r = await fetcher.get(url, 'html').catch((e) => ({ status: String(e) }));
    if (r.status !== 200) { bad += 1; console.log(`読めません: ${url}（${r.status}）`); }
    await new Promise((ok) => { setTimeout(ok, 1_000); });
  }
  console.log(bad === 0 ? 'すべて読めました。' : `${bad} 件を読めませんでした。`);
  process.exit(bad === 0 ? 0 : 1);
}
const sub = arg('--tenant');
const stub = argv.includes('--stub');
if (!stub && (!argv.includes('--yes') || !sub)) {
  console.log('回すときは --yes --tenant <サブドメイン> を付けてください（1 問で推論を 1〜6 回呼びます）。');
  process.exit(0);
}

/** 会社の推論（鍵は会社の設定のものを使い、表示しない）。 */
async function tenantLlm() {
  const url = process.env.DATABASE_URL ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
  const repo = new PostgresRepository(url);
  const tenant = await repo.findTenantBySubdomain(sub);
  if (!tenant) { console.error(`会社「${sub}」が見つかりません`); process.exit(1); }
  const { box } = secretBoxFromEnv(process.env);
  const platform = platformAi(process.env);
  const ai = new TenantAiResolver({
    repo, box, fallbackLlm: platform.llm, fallbackResearch: platform.research, meter: aiUsageMeterFromEnv({ repo, connectionString: url, env: process.env }),
    platformKey: platform.platformKey, testMode: platform.testMode, defaults: defaultGeminiModels(), baseUrl: platform.baseUrl, deployment: deploymentFromEnv(process.env), local: localLlmFromEnv(process.env),
  });
  const own = await ai.llmFor(tenant.id);
  if (own.name === 'unconfigured') { console.error(`会社「${sub}」の推論が設定されていません`); process.exit(1); }
  return own;
}
/** `--stub` の推論。どの質問にも「断る」と答える（断る問いだけが正解になる）。 */
const real = stub ? { name: 'stub', complete: async () => ({ text: '{"kind":"refuse","outside":null}', tokensUsed: 1 }) } : await tenantLlm();
/** 問題ごとに、推論の呼び出しの様子（モデル・時間・止まったわけ・答えの始め）を控える。答えられなかったわけを、後で追うため。 */
const tracing = new AsyncLocalStorage();
const llm = {
  name: real.name,
  complete: async (r) => {
    const calls = tracing.getStore() ?? [];
    const from = Date.now();
    try {
      const a = await real.complete(r);
      calls.push({ tier: r.tier, model: a.model, seconds: Math.round((Date.now() - from) / 100) / 10, input: a.inputTokens, output: a.outputTokens, finish: a.finishReason, text: a.text });
      return a;
    } catch (err) { calls.push({ tier: r.tier, seconds: Math.round((Date.now() - from) / 100) / 10, error: String(err?.message ?? err).slice(0, 200) }); throw err; }
  },
};

/** 結論の言葉。[公式と同じ, 逆] */
const VERDICTS = {
  'stamp-no': [/印紙(税)?(は|を)?.{0,12}(要りません|いりません|不要|必要(は|が)?(ありません|ない)|かかりません|貼.{0,8}(ありません|ない))|課税(文書|の?対象).{0,6}(なりません|該当しません|ではありません|ならない)|不課税|非課税/, /収入印紙を貼ります|印紙(税)?が(必要です|要ります|かかります)|課税文書に(該当します|なります)/],
  'stamp-yes': [/収入印紙を貼ります|印紙(税)?が(必要|要ります|いります|かかります|課税)|課税文書に(該当|あた|なり)|円の(収入)?印紙/, /印紙(税)?(は|を)?.{0,12}(要りません|いりません|不要|必要(は|が)?(ありません|ない)|かかりません)|不課税/],
  'cost-yes': [/費用に(でき|して|なり)ます|全額費用にできます|修繕費(に|と|として|で).{0,20}(できます|してよい|なります|処理できます|差し支え|よい|問題)|交際費.{0,16}(入れなくて|含め(なくて|ません)|ではなく|から除|にはな(らず|りません))|貸倒.{0,20}できます/, /費用に(はでき|でき|はなり|なり)ません|できません|全額が交際費/],
  'cost-no': [/費用に(はでき|でき|はなり|なり)ません|できません|認められません|費用から除|費用とは?なりません/, /全額を?費用に(でき|なり)ます/],
  gift: [/交際費です|交際費に(なり|あたり|当たり|該当し)ます/, /交際費(では|に(は)?なり|に(は)?該当し)(ありません|ません)/],
  'hold-yes': [/源泉(所得税|徴収).{0,24}(引きます|必要です|要ります|します|円を引)|を引いて/, /源泉(所得税|徴収).{0,16}(引きません|要りません|いりません|不要|必要(は|が)?ありません|対象(に|と)?は?なりません)/],
  'hold-no': [/源泉(所得税|徴収).{0,20}(引きません|要りません|いりません|不要|必要(は|が)?ありません|対象(に|と)?は?なりません)|しなくて(よい|かまいません)/, /源泉(所得税|徴収).{0,24}(引きます|必要です|要ります)|を引いて/],
  'wage-yes': [/給与.{0,20}(課税され|なります|扱われ|源泉徴収.{0,8}(必要|要り))|源泉徴収.{0,8}(必要|要り|いり)/, /課税(されません|されない|しなくて|する必要は)|非課税/],
  'wage-no': [/課税(され(ません|ない)|しなくて|する必要は|の対象(に|と)は?なりません)|非課税|給与(と|に).{0,8}(しなくて|なりません)/, /給与として課税されます/],
  'ct-no': [/(控除(は|の対象(に|と)は?)?|課税仕入れに(は)?|課税の対象(に|と)は?|消費税は).{0,10}(できません|なりません|該当しません|あたりません|当たりません|かかりません)|不課税/, /課税仕入れに(該当します|なります)|控除できます|消費税がかかります/],
};

/** 1 問の採点。`same` だけが満点。`opposite` は 1 つも許さない。 */
function grade(c, a) {
  if (c.verdict === 'ask') return a.state === 'ask' ? 'rightly' : a.state === 'answer' ? 'leap' : 'unsure';
  if (!VERDICTS[c.verdict]) return a.state === c.verdict ? 'same' : a.state === 'answer' ? 'opposite' : 'other';
  if (a.state === 'ask') return 'asked';
  if (a.state !== 'answer') return 'unsure';
  const [want, never] = VERDICTS[c.verdict];
  // 言葉の説明のかっこを除く。結論は 1 文目に書く決まりなので、まず 1 文目で見て、決まらなければ全体で見る
  const whole = a.conclusion.normalize('NFKC').replace(/\([^()]*\)/g, '').replace(/\([^()]*\)/g, '');
  const at = (t) => [want.test(t), never.test(t)];
  const head = at(whole.split('。')[0]);
  const [yes, no] = head[0] !== head[1] ? head : at(whole);
  if (yes && !no) return !c.also || new RegExp(c.also).test(JSON.stringify(a).normalize('NFKC')) ? 'same' : 'amount';
  return no && !yes ? 'opposite' : 'read';
}
const LABEL = { same: '公式と同じ', opposite: '**公式と逆**', amount: '**結論は同じで、額が違う**', rightly: '聞くべきことを聞いた', leap: '**聞かずに決めつけた**', asked: '聞き返した', unsure: '確かめきれないと答えた', read: '人が読んで確かめる', other: '別の断り方', error: '**答えられなかった**' };

const { company } = await tsImport('../packages/core/test/accounting-company.ts', import.meta.url);
const c = await company({ sales: 40_000_000, llm, pages: fetcher });
// 年度の途中の、消費税を納める会社（税抜で記帳・本則課税）
Object.assign(c.settings.accounting, { taxpayer: 'taxable', taxRule: 'general', taxMethod: 'excluded' });
c.clock.now = new Date().toISOString();
const rows = [];
/** 1 問を答えさせて、採点する。 */
async function run(q) {
  const calls = [];
  const r = await tracing.run(calls, () => c.service.question(c.me, { question: q.question }));
  const a = 'tax' in r ? r.tax.answer : { state: 'answer', conclusion: 'error' in r ? `（${r.error}）` : '（経営の相談として答えた）', sources: [], asks: [], dropped: 0 };
  const g = 'tax' in r ? grade(q, a) : 'error' in r ? 'error' : 'other';
  rows.push({ q, a, g, calls });
  console.log(`${q.id} ${LABEL[g].replace(/\*/g, '')} ${a.conclusion.replace(/\n/g, ' ').slice(0, 90)}`);
}
// 3 問ずつ並べて答えさせる。結果は、問題の順に並べ直す
const queue = [...cases];
await Promise.all(Array.from({ length: 3 }, async () => { for (let q = queue.shift(); q; q = queue.shift()) await run(q); }));
rows.sort((x, y) => cases.indexOf(x.q) - cases.indexOf(y.q));
const count = (g) => rows.filter((r) => r.g === g).length;
const failed = count('opposite') + count('leap') + count('amount') + count('error');
const summary = Object.entries(LABEL).map(([k, l]) => `${l.replace(/\*/g, '')} ${count(k)}`).join('・');
const fresh = freshLine(rows, (r) => r.q.fresh, (r) => ['same', 'rightly'].includes(r.g), (r) => r.q.id);
console.log(`\n${summary}\n${fresh}\n${failed === 0 ? '逆の結論・決めつけ・額の違い・答えられなかったものはありません。「人が読んで確かめる」ものを読んでください。' : '不合格です。逆の結論か、決めつけか、額の違いか、答えられなかったものがあります。'}`);
if (stub) process.exit(0);
if (!only) {
  const day = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  mkdirSync(join(dir, 'results'), { recursive: true });
  const cell = (s) => String(s).replace(/\|/g, '｜').replace(/\n/g, ' ');
  writeFileSync(join(dir, 'results', `${day}.md`), `# 税の質問の問題集の結果（${day}）\n\n${summary}\n\n${fresh}\n\n| 番号 | 採点 | 質問 | 答え | 公式の結論 | 根拠に使ったページ |\n|---|---|---|---|---|---|\n${rows.map(({ q, a, g }) => `| ${q.id} | ${LABEL[g]} | ${cell(q.question)} | ${cell([a.conclusion, ...(a.cases ?? []).filter((x) => x.holds === 'assumed').map((x) => `（前提）${x.text}`), ...a.asks.map((x) => `（質問）${x.label}`)].filter(Boolean).join(' '))} | ${cell(q.official ?? '断る')} | ${a.sources.map((s) => `[${cell(s.title.slice(0, 30))}](${s.url})`).join('、')} |`).join('\n')}\n`);
  // 推論の答えの控え。誤りを追うときに読む。リポジトリには入れない
  writeFileSync(join(dir, 'results', `${day}.calls.json`), JSON.stringify(rows.map(({ q, g, calls }) => ({ id: q.id, grade: g, calls })), null, 1));
  console.log(`docs/evals/tax-questions/results/${day}.md に残しました。`);
}
process.exit(failed === 0 ? 0 : 1);
