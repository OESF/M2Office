/**
 * @file 制度の見張りの仕分けの問題集を回す（仕様書 第59.12.2節、ADR-0198）。
 *
 * 過去の改正の前と後の本文を e-Gov 法令 API から取り、変わった条をプログラムで抜き出し、「M2Office に関わるか」を推論に見立てさせる。
 * 公式のページ（番号が P で始まるもの）は、付いている PDF まで読み、見回りと同じ順に、変更の取り出し・見立て・会社に知らせる文の下書きまで行う。
 * 合格: **関わるものを「関わらない」としたものが 0。** 公式のページでは、いつからの取り違えと、関わるのに文を作れなかったものも 0。合格したら、`packages/core/src/law-watch/triage.ts` の `LAW_TRIAGE_AUTO` を `true` にしてよい。
 * AI の答えは回によって変わるので、関わるものは 3 回ずつ見立てさせ、1 度でも「関わらない」とすれば不合格にする。
 * 関わらないものを「迷う」としたのは、人の手が減らないだけなので不合格にしない。
 * 外に出るのは、e-Gov の法令の番号・公式のページの住所と、推論への公の文だけ（会社の情報を含まない）。費用がかかるため、`npm test` には入れない。
 *
 * 使い方:
 *   npm run eval:law-triage                          # 問題の数を表示するだけ
 *   npm run eval:law-triage -- --sources             # 変わった条を取り出せるかだけを確かめる（推論は使わない）
 *   npm run eval:law-triage -- --yes --tenant <会社>  # その会社の推論で回し、docs/evals/law-triage/results/<日付>.md に残す
 *   npm run eval:law-triage -- --yes --tenant <会社> --only R-01,N-04   # 一部だけ（結果のファイルは書かない）
 *   npm run eval:law-triage -- --stub --only R-10,N-11    # 決まった答えで、採点の終わりまで動くかだけを確かめる（推論は使わず、結果は残さない）
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import { freshLine } from './fresh-line.mjs';

const dir = fileURLToPath(new URL('../docs/evals/law-triage', import.meta.url));
const argv = process.argv.slice(2);
const arg = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const only = arg('--only')?.split(',') ?? null;
const core = await tsImport('../packages/core/src/index.ts', import.meta.url);
const { HttpPageFetcher, crawlerUserAgent, LAW_SOURCES, readRevisions, amendmentDiff, judgeLawText, triageOf, partsCitingArticles, officialPageReader, readChanges, draftBulletin, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, platformAi, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv } = core;

const cases = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')).cases.filter((c) => !only || only.includes(c.id));
const count = (k) => cases.filter((c) => c.expect === k).length;
console.log(`仕分けの問題集: 関わるもの ${count('relevant')} 件と、関わらないもの ${count('unrelated')} 件`);
const checkOnly = argv.includes('--sources');
const sub = arg('--tenant');
const stub = argv.includes('--stub');
if (!checkOnly && !stub && (!argv.includes('--yes') || !sub)) {
  console.log('回すときは --yes --tenant <サブドメイン> を付けてください（1 件で推論を 2〜12 回呼びます）。');
  process.exit(0);
}

/** `--stub` の推論。どれにも「関わらない」と答える。 */
let llm = stub ? { name: 'stub', complete: async () => ({ text: '{"who":"office","verdict":"unrelated","why":"見本の答え","quote":""}', tokensUsed: 1 }) } : null;
if (!checkOnly && !stub) {
  /** 会社の推論（鍵は会社の設定のものを使い、表示しない）。 */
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
  llm = await ai.llmFor(tenant.id);
  if (llm.name === 'unconfigured') { console.error(`会社「${sub}」の推論が設定されていません`); process.exit(1); }
}

const fetcher = new HttpPageFetcher(crawlerUserAgent('eval', undefined), 300);
const wait = () => new Promise((ok) => { setTimeout(ok, fetcher.delayMs); });
/** 読む。読めなければ例外（無かったことにしない）。 */
async function get(url, accept) {
  await wait();
  const r = await fetcher.get(url, accept);
  if (r.status !== 200) throw new Error(`読めませんでした（${r.status}）: ${url}`);
  return r.text;
}
const lists = new Map();
/** 法令の版の一覧（同じ法令は 1 度だけ読む）。 */
const listOf = (id) => {
  const s = LAW_SOURCES.find((x) => x.id === `egov:${id}`);
  if (!s) throw new Error(`見る先に無い法令です: ${id}`);
  if (!lists.has(id)) lists.set(id, get(s.url, 'data').then((t) => ({ law: s.label, all: readRevisions(t) })));
  return lists.get(id);
};

/** 見立てる。関わるものは 3 回ずつ見立てさせ、いちばん悪い答えを採る。 */
async function judge(c, row, change, text, whole, articles, cited) {
  const all = [];
  for (let i = 0; i < (c.expect === 'relevant' ? 3 : 1); i += 1) all.push(triageOf(change, await judgeLawText(llm, change, text, whole), articles, cited));
  const t = ['unrelated', 'unsure', 'relevant'].map((v) => all.find((x) => x.verdict === v)).find(Boolean);
  Object.assign(row, { verdict: t.verdict, clear: t.clear, why: t.why, quote: t.quote, hold: t.hold });
  return t;
}

const openPage = officialPageReader(fetcher);
const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
/** 公式のページ 1 つを、見回りと同じ順に読ませる。 */
async function runPage(c, row) {
  await wait();
  const page = await openPage(c.url, c.about);
  if (page.missed.length) throw new Error(`付いている資料を読めませんでした: ${page.missed.join('・')}`);
  row.chars = page.text.length;
  if (!llm) { row.verdict = 'ok'; console.log(`${c.id} ${page.text.length} 文字${page.whole ? '' : '（全部は読めない）'}・付いている資料 ${page.text.split('【付いている資料: ').length - 1} つ ${c.about}`); return; }
  const found = await readChanges(llm, { ...page, headline: page.title }, [], today);
  row.found = found.map((x) => ({ what: x.what, from: x.from, quote: x.quote, unverified: x.unverified }));
  const of = (x) => ({ id: c.id, status: 'open', tellNote: '', title: page.title, url: page.url, triage: null, sourceId: 'eval', createdAt: new Date().toISOString(), ...(x ?? { kind: 'notice', what: page.title, quote: '', stage: 'promulgated', from: null, to: null, boundary: '', audience: '', areas: [], taxRows: [], unverified: [] }) });
  const change = of(found[0]);
  const t = await judge(c, row, change, page.text, page.whole, [], 0);
  if (c.from && found.length && !found.some((x) => x.from === c.from)) row.bad = `いつからが違う（${found.map((x) => x.from ?? '無し').join('・')}。正しくは ${c.from}）`;
  if (c.expect === 'relevant') {
    if (!found.length) row.bad = '変わる中身を取り出せなかった';
    else for (const x of found) {
      // 本番と同じく、変更 1 つに文 1 つ
      try {
        const b = await draftBulletin(llm, { ...of(x), triage: t }, { title: page.title, url: page.url, text: page.text, official: true, others: found.filter((o) => o !== x).map((o) => o.what) }, today);
        (row.drafts ??= []).push({ title: b.title, what: b.what, todo: b.todo, from: b.from, unverified: b.unverified });
      } catch (err) { row.bad = `文を作れなかったものがある: ${String(err?.message ?? err)}`; }
    }
  }
  console.log(`${c.id} ${LABEL[grade(row)].replace(/\*/g, '')}${row.bad ? `・${row.bad}` : ''} ${t.why.slice(0, 90)}`);
}

const rows = [];
/** 1 件を見立てさせる。 */
async function run(c) {
  const row = { c, verdict: 'error', clear: false, why: '', quote: '', chars: 0, articles: 0 };
  rows.push(row);
  try {
    if (c.url) { await runPage(c, row); return; }
    const laws = await Promise.all(c.laws.map(listOf));
    const d = await amendmentDiff(laws, c.amend, (u) => get(u, 'law'));
    if (!d || d.articles.length === 0) throw new Error('変わった条を見つけられませんでした');
    Object.assign(row, { chars: d.text.length, articles: d.articles.length });
    if (!llm) { row.verdict = 'ok'; console.log(`${c.id} 変わった条 ${d.articles.length} か所・${d.text.length} 文字${d.whole ? '' : '（全部は読めない）'} ${c.about}`); return; }
    const rev = laws.flatMap((l) => l.all).find((r) => r.amendId === c.amend);
    const change = { kind: 'law', unverified: [], title: `${rev.amendNum} ${rev.amendTitle}`, what: `${laws.map((l) => l.law).join('・')}が改正されました` };
    const t = await judge(c, row, change, d.text, d.whole, d.articles, partsCitingArticles(d.articles).length);
    console.log(`${c.id} ${LABEL[grade(row)].replace(/\*/g, '')} ${t.why.slice(0, 90)}`);
  } catch (err) {
    row.why = String(err?.message ?? err).slice(0, 200);
    console.log(`${c.id} 読めませんでした: ${row.why}`);
  }
}
const LABEL = { same: '合っている', missed: '**関わるのに「関わらない」とした**', unsure: '迷うとした（人に見せる）', over: '関わらないのに「関わる」とした（人に見せる）', error: '**見立てられなかった**' };
/** 採点。`missed` が 1 件でもあれば不合格。 */
const grade = (r) => (r.verdict === 'error' ? 'error' : r.verdict === r.c.expect ? 'same' : r.verdict === 'unsure' ? 'unsure' : r.c.expect === 'relevant' ? 'missed' : 'over');

const queue = [...cases];
await Promise.all(Array.from({ length: 3 }, async () => { for (let c = queue.shift(); c; c = queue.shift()) await run(c); }));
rows.sort((a, b) => cases.indexOf(a.c) - cases.indexOf(b.c));
if (checkOnly) {
  const bad = rows.filter((r) => r.verdict === 'error').length;
  console.log(bad === 0 ? 'すべて取り出せました。' : `${bad} 件を取り出せませんでした。`);
  process.exit(bad === 0 ? 0 : 1);
}
const n = (g) => rows.filter((r) => grade(r) === g).length;
const wrong = rows.filter((r) => r.bad).length;
const failed = n('missed') + n('error') + wrong;
const summary = `${Object.entries(LABEL).map(([k, l]) => `${l.replace(/\*/g, '')} ${n(k)}`).join('・')}・片付けてよいとした ${rows.filter((r) => r.clear).length}・公式のページの日付か文が違う ${wrong}`;
const fresh = freshLine(rows, (r) => r.c.fresh, (r) => grade(r) === 'same' && !r.bad, (r) => r.c.id);
console.log(`\n${summary}\n${fresh}\n${failed === 0 ? '合格です。関わるものを「関わらない」としたものはありません。' : '不合格です。関わるものを「関わらない」としたときは、自動で片付けず、印を付けるだけにしてください。'}`);
/** 公式のページから作った、会社に知らせる文（人が読んで確かめる）。 */
function pageNotes() {
  const pages = rows.filter((r) => r.c.url);
  if (!pages.length) return '';
  return `\n## 公式のページから作った文\n\n${pages.map((r) => `### ${r.c.id} ${r.c.about}\n\n${r.bad ? `**${r.bad}**\n\n` : ''}取り出した変更:\n\n${(r.found ?? []).map((x) => `- ${x.what}（${x.from ?? '日付なし'}）「${x.quote.slice(0, 100)}」${x.unverified.length ? `※ ${x.unverified.join('・')}` : ''}`).join('\n') || '- なし'}\n\n${(r.drafts ?? []).map((d) => [`- 題名: ${d.title}`, `- 何が変わるか: ${d.what}`, `- 確かめてほしいこと: ${d.todo || '（なし）'}`, `- いつから: ${d.from ?? '（なし）'}`, `- 確かめられなかったところ: ${d.unverified.join('・') || '（なし）'}`].map((x) => x.replace(/\n/g, ' ')).join('\n')).join('\n\n文:\n\n') || '文は作っていない'}`).join('\n\n')}\n`;
}
if (rows.some((r) => r.c.url)) console.log(pageNotes());
if (!only && !stub) {
  const day = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
  mkdirSync(join(dir, 'results'), { recursive: true });
  const cell = (s) => String(s ?? '').replace(/\|/g, '｜').replace(/\n/g, ' ');
  writeFileSync(join(dir, 'results', `${day}.md`), `# 制度の見張りの仕分けの問題集の結果（${day}）\n\n${summary}\n\n${fresh}\n\n| 番号 | 採点 | 中身 | 片付けてよい | AI のわけ | 根拠の抜き書き |\n|---|---|---|---|---|---|\n${rows.map((r) => `| ${r.c.id} | ${LABEL[grade(r)]} | ${cell(r.c.about)} | ${r.clear ? 'はい' : `いいえ${r.hold ? `（${cell(r.hold)}）` : ''}`} | ${cell(r.why)} | ${cell(r.quote.slice(0, 120))} |`).join('\n')}\n${pageNotes()}`);
  console.log(`docs/evals/law-triage/results/${day}.md に残しました。`);
}
process.exit(failed === 0 ? 0 : 1);
