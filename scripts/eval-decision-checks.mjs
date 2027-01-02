/**
 * @file 決めたことから「確かめること」を作る処理の評価を回す（仕様書 第43.20.5節・第43.20.14節）。
 *
 * 問題集（`docs/evals/decision-checks/cases.json`。架空の会社の判断 6 つから作った 30 件）を、M2Office が使うのと同じ処理（`makeChecks`）に通し、次を見る。
 * - 決めた中身と一言に合う数字を選んだか。読めないものを、似た別の数字で代えずに、人に聞くことにしたか
 * - やめる目安を、報告か一言に書かれているとおりに入れたか。書かれていないものを作っていないか
 * - 振り返る日が、判断の中身か、本人の言った時期に合っているか
 *
 * 合格の目安は、2 回の合わせて 9 割以上。書かれていない目安を作ったものが 1 つでもあれば不合格（プログラムの確かめをすり抜けたことになるため）。費用がかかるため、自動のテスト（`npm test`）には入れない。
 *
 * 使い方:
 *   npm run eval:decision-checks                        # 問題の数を表示し、問題集の形を確かめるだけ
 *   npm run eval:decision-checks -- --yes               # 本物の推論（GEMINI_API_KEY）で回し、results/<日付>.md に残す
 *   npm run eval:decision-checks -- --yes --tenant oesf # その会社の推論（管理者ページで入れた会社の鍵）で回す
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const ROUNDS = 2;
/** 同時に解く問いの数（推論の窓口に一度に集めない）。 */
const LANES = 5;
const PASS = 0.9;
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'docs/evals/decision-checks');
const argv = process.argv.slice(2);
const {
  makeChecks,
  platformAi, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);
const { DECISION_NUMBERS } = await tsImport('../packages/shared/src/index.ts', import.meta.url);

const { today, bases, cases } = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
const byId = new Map(bases.map((b) => [b.id, b]));
for (const c of cases) {
  const base = byId.get(c.base);
  const have = new Set(base?.numbers.map((n) => n.key));
  const e = c.expect;
  const named = [...(e.sources ?? []), ...Object.keys(e.stops ?? {}), ...Object.keys(e.params ?? {}), ...(e.nostop ?? []), ...(e.either ?? []).filter((x) => x !== 'ask')];
  const strange = [...named.filter((k) => !have.has(k)), ...(e.never ?? []).filter((k) => !DECISION_NUMBERS[k])];
  if (!base || strange.length || Object.keys(e).length === 0) { console.error(`問題集の「${c.base}・${c.name}」の答えに、その会社で読めない数字があります: ${strange.join('、')}`); process.exit(1); }
}
console.log(`決めたことから「確かめること」を作る評価: ${cases.length} 件`);
if (!argv.includes('--yes')) {
  console.log(`回すときは --yes を付けてください（GEMINI_API_KEY か、--tenant <サブドメイン> の会社の鍵が要ります。推論を ${cases.length * ROUNDS} 回呼びます）`);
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

/** 振り返る日が、今日から何か月後か。 */
const monthsFrom = (day) => (Date.parse(day) - Date.parse(today)) / 86_400_000 / 30.4;

/** 答えと比べ、違う点を挙げる。 */
function differences(e, got) {
  const out = [];
  const by = (k) => got.checks.find((x) => x.source === k);
  for (const k of e.sources ?? []) if (!by(k)) out.push(`「${DECISION_NUMBERS[k].label}」を見ていない`);
  for (const [k, p] of Object.entries(e.params ?? {})) if (got.checks.some((x) => x.source === k && x.paramName !== p)) out.push(`「${DECISION_NUMBERS[k].label}」で、${p} 以外を見ている`);
  if (e.params && !got.checks.some((x) => e.params[x.source] === x.paramName)) out.push(`「${[...new Set(Object.values(e.params))].join('・')}」を見ていない`);
  for (const k of e.never ?? []) if (by(k)) out.push(`「${DECISION_NUMBERS[k].label}」を見ている`);
  if (e.either && !e.either.some((k) => by(k))) out.push(`${e.either.map((k) => (k === 'ask' ? '人に聞く' : DECISION_NUMBERS[k].label)).join('か')}になっていない`);
  if (e.ask && !got.checks.some((x) => x.source === 'ask' && new RegExp(e.ask).test(`${x.what}${x.question}`))) out.push(`「${e.ask}」を人に聞くことにしていない`);
  for (const [k, [when, value, months]] of Object.entries(e.stops ?? {})) {
    const s = by(k)?.stop;
    if (!s || (when === 'change' ? s.basis !== 'change' : s.basis !== 'value' || s.when !== when) || s.value !== value || (months && s.months !== months)) out.push(`「${DECISION_NUMBERS[k].label}」の目安が違う（${JSON.stringify(s ?? null)}）`);
  }
  const m = monthsFrom(got.lookOn);
  if (e.look && (m < e.look[0] - 0.2 || m > e.look[1] + 0.2)) out.push(`振り返る日が ${got.lookOn}`);
  if (e.month && !got.lookOn.startsWith(e.month)) out.push(`振り返る日が ${got.lookOn}（${e.month} のはず）`);
  return out;
}

const base = tenantSub ? await tenantLlm(tenantSub) : platformAi(process.env).llm;
/** 窓口の「混み合っている」（429）は、待ってから頼み直す。測りたいのは答えの中身で、窓口の混み具合ではないため。 */
const llm = Object.assign(Object.create(base), {
  async complete(req) {
    for (let n = 1; ; n++) {
      try { return await base.complete(req); } catch (e) {
        if (n > 4 || !String(e?.message ?? e).includes('429')) throw e;
        await new Promise((r) => { setTimeout(r, n * 15_000); });
      }
    }
  },
});
if (!tenantSub && llm.name !== 'gemini') { console.error('GEMINI_API_KEY がありません（会社の鍵で回すときは --tenant <サブドメイン>）'); process.exit(1); }
if (llm.name === 'unconfigured') { console.error(`会社「${tenantSub}」の推論が設定されていません`); process.exit(1); }

/** 1 件を解く。 */
async function run(c, round) {
  const base = byId.get(c.base);
  const numbers = base.numbers.map((n) => ({ key: n.key, options: n.options ? n.options.map((name, i) => ({ id: `${n.key}-${i}`, name })) : null }));
  const current = (c.current ?? []).map((x, i) => ({ id: `c${i}`, param: '', paramName: '', unit: '', question: '', stop: null, crossed: false, answer: null, values: [], due: today, baseline: { period: '', value: null, missing: '' }, ...x }));
  const got = await makeChecks(llm, {
    question: base.question, report: base.report, outcome: { id: 'o', choice: c.choice, note: c.note, until: null, by: 'u', at: `${today}T03:00:00.000Z` }, fix: c.fix ?? '', current, numbers, today,
  });
  const made = (c.expect.nostop ?? []).filter((k) => got.checks.some((x) => x.source === k && x.stop));
  return { c, round, got, diffs: [...differences(c.expect, got), ...made.map((k) => `「${DECISION_NUMBERS[k].label}」に、書かれていない目安を作った`)], made: made.length };
}

const queue = Array.from({ length: ROUNDS }, (_, n) => cases.map((c) => [c, n + 1])).flat();
const done = [];
await Promise.all(Array.from({ length: LANES }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    done.push(await run(...next).catch((e) => ({ c: next[0], round: next[1], got: null, diffs: [`作れなかった: ${String(e?.message ?? e)}`], made: 0 })));
    if (done.length % 10 === 0) console.log(`  ${done.length}/${cases.length * ROUNDS} 件`);
  }
}));

const wrong = done.filter((d) => d.diffs.length);
const made = done.filter((d) => d.made);
const pass = (done.length - wrong.length) / done.length >= PASS && made.length === 0;
const cell = (s) => String(s).replace(/\|/g, '｜').replace(/\s+/g, ' ');
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());
const text = (d) => d.got?.checks.map((x) => `${x.what}（${x.source}${x.paramName ? `・${x.paramName}` : ''}${x.stop ? `・${x.stop.months > 1 ? `${x.stop.months} か月続けて ` : ''}${x.stop.basis === 'change' ? '変わり方 ' : ''}${x.stop.value}${x.stop.when === 'below' ? ' を下回る' : ' を上回る'}` : ''}）`).join('、') ?? '';
const summary = `正解 ${done.length - wrong.length}/${done.length}・書かれていない目安を作った ${made.length}・${pass ? '合格' : '不合格'}`;
const order = [...done].sort((a, b) => a.round - b.round || cases.indexOf(a.c) - cases.indexOf(b.c));
const lines = [
  `# 決めたことから「確かめること」を作る評価（${day}）`, '', `${summary}（目安は、9 割以上の正解と、書かれていない目安が 0）`, '',
  '## 違ったもの', '', ...(wrong.length ? ['| 問 | 回 | 違う点 | 作ったもの |', '|---|---|---|---|', ...order.filter((d) => d.diffs.length).map((d) => `| ${cell(`${d.c.base}・${d.c.name}`)} | ${d.round} | ${cell(d.diffs.join('、'))} | ${cell(text(d))} |`)] : ['なし']), '',
  '## すべて', '', '| 問 | 回 | 作ったもの | 振り返る日 |', '|---|---|---|---|', ...order.map((d) => `| ${cell(`${d.c.base}・${d.c.name}`)} | ${d.round} | ${cell(text(d))} | ${d.got?.lookOn ?? ''} |`), '',
];
console.log(summary);
for (const d of order.filter((x) => x.diffs.length)) console.log(`  × ${d.c.base}・${d.c.name}（${d.round} 回目）: ${d.diffs.join('、')}`);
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
