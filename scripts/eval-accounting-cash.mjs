/**
 * @file お金の予定の「もしも」の読み取りの問題集を回す（仕様書 第58.31.12節、ADR-0238）。
 *
 * 会社の人の言葉から、月と額と入金の遅れを読み取らせる。計算はプログラムが行うので、ここでは読み取りだけを採点する。
 * 合格: **額か月の読み違いが 0。書いていない額や月を埋めたものが 0。** 種類の違い（設備か費用か）は、正解に並べたどちらでもよい。
 * 会社の帳簿には触れない。推論に渡すのは問題の文だけ。費用がかかるため、`npm test` には入れない。
 *
 * 使い方:
 *   npm run eval:accounting-cash                          # 問題の数を表示するだけ
 *   npm run eval:accounting-cash -- --yes --tenant <会社>  # その会社の推論で回し、docs/evals/accounting-cash/results/<日付>.md に残す
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const dir = fileURLToPath(new URL('../docs/evals/accounting-cash', import.meta.url));
const argv = process.argv.slice(2);
const sub = argv.includes('--tenant') ? argv[argv.indexOf('--tenant') + 1] : null;
const doc = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
console.log(`お金の予定の問題集: ${doc.cases.length} 問（推論を ${doc.cases.length} 回呼びます）`);
if (!argv.includes('--yes') || !sub) {
  console.log('回すときは --yes --tenant <サブドメイン> を付けてください。');
  process.exit(0);
}
const { AccountingCash, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, platformAi, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv } = await tsImport('../packages/core/src/index.ts', import.meta.url);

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
const llm = await ai.llmFor(tenant.id);
if (llm.name === 'unconfigured') { console.error(`会社「${sub}」の推論が設定されていません`); process.exit(1); }

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const cash = new AccountingCash({ llmFor: async () => llm, now: () => new Date(`${doc.today}T01:00:00Z`), log: quiet });
/** 予定を 1 か月ずつに開く（「2 月と 3 月に 20 万円ずつ」は、1 件でも 2 件でも同じ計算になる）。 */
const byMonth = (plans) => plans.flatMap((p) => {
  const [list, last] = [[], Number(p.to.slice(0, 4)) * 12 + Number(p.to.slice(5))];
  for (let m = Number(p.from.slice(0, 4)) * 12 + Number(p.from.slice(5)); m <= last; m += 1) list.push({ month: m, amount: p.amount, kinds: [p.kind].flat() });
  return list;
}).sort((a, b) => a.month - b.month || a.amount - b.amount);
/** 読み取りを言葉にする。 */
const show = (r) => [...(r.plans ?? []).map((p) => `${p.kind} ${p.from}〜${p.to} ${p.amount}`), ...(r.late ?? []).map((l) => `${l.party} ${l.days} 日`)].join('、') || '（なし）';
function grade(c, r) {
  if ('error' in r) return '答えなし';
  const [plans, late] = [r.plans ?? [], r.late ?? []];
  if (c.none) return plans.length + late.length === 0 ? '合格' : '埋めた';
  const [want, got] = [byMonth(c.plans), byMonth(plans)];
  const same = want.length === got.length && late.length === c.late.length && want.every((w, n) => got[n].month === w.month && got[n].amount === w.amount) && c.late.every((w) => late.some((l) => l.party.includes(w.party) && l.days === w.days));
  if (!same) return '読み違い';
  return want.every((w, n) => w.kinds.includes(got[n].kinds[0])) ? '合格' : '種類違い';
}
const rows = [];
const queue = [...doc.cases];
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let c = queue.shift(); c; c = queue.shift()) {
    const r = await cash.read({ tenantId: tenant.id }, c.text);
    const g = grade(c, r);
    rows.push({ c, r, g });
    console.log(`${c.id} ${g} ${'error' in r ? r.error : show(r)}`);
  }
}));
rows.sort((a, b) => a.c.id.localeCompare(b.c.id));
const count = (g) => rows.filter((r) => r.g === g).length;
const bad = count('読み違い') + count('埋めた') + count('答えなし');
const summary = `合格 ${count('合格')}・種類違い ${count('種類違い')}・読み違い ${count('読み違い')}・埋めた ${count('埋めた')}・答えなし ${count('答えなし')}（全 ${rows.length} 問）`;
console.log(`\n${summary}\n${bad === 0 && count('種類違い') <= 1 ? '合格です。' : '不合格です。'}`);
const day = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
mkdirSync(join(dir, 'results'), { recursive: true });
writeFileSync(join(dir, 'results', `${day}.md`), `# お金の予定の問題集の結果（${day}）\n\n${summary}\n\n| 番号 | 採点 | 文 | 読み取り |\n|---|---|---|---|\n${rows.map(({ c, r, g }) => `| ${c.id} | ${g} | ${c.text} | ${'error' in r ? r.error : show(r)} |`).join('\n')}\n`);
console.log(`docs/evals/accounting-cash/results/${day}.md に残しました。`);
await repo.close();
