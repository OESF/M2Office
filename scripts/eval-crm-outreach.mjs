/**
 * @file 配った案内と、その後の問い合わせ・商談の見分けの評価を回す（仕様書 第60.19.4節・第60.19.9節）。
 *
 * 問題集（`docs/evals/crm-outreach/cases.json`。4 つの業種の案内と、できごと 25 問）を、M2Office が使うのと同じ見分け（`judgeOutreach`）で読み、
 * どの案内のことか（どれでもない、を含む）を決まった答えと比べる。推論に採点させない。
 * 合格の目安は、3 回の合わせて 9 割以上の正解と、案内のことでないものを「この案内から」としないこと。費用がかかるため、自動のテスト（`npm test`）には入れない。
 *
 * 使い方:
 *   npm run eval:crm-outreach                        # 問題の数を表示するだけ
 *   npm run eval:crm-outreach -- --yes               # 本物の推論（GEMINI_API_KEY）で回し、results/<日付>.md に残す
 *   npm run eval:crm-outreach -- --yes --tenant oesf # その会社の推論（管理者ページで入れた会社の鍵）で回す
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const ROUNDS = 3;
/** 正解の割合の目安。 */
const PASS = 0.9;
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'docs/evals/crm-outreach');
const argv = process.argv.slice(2);
const {
  judgeOutreach,
  platformAi, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);

const { groups } = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
const count = groups.reduce((n, g) => n + g.items.length, 0);
console.log(`案内とできごとの見分けの評価: ${count} 問`);
if (!argv.includes('--yes')) {
  console.log(`回すときは --yes を付けてください（GEMINI_API_KEY か、--tenant <サブドメイン> の会社の鍵が要ります。推論を ${groups.length * ROUNDS} 回呼びます）`);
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

const wrong = [];
let right = 0;
let over = 0;
for (let n = 1; n <= ROUNDS; n++) {
  // 1 つの業種のできごとをまとめて読ませる（アプリと同じく、いくつかを 1 度に渡す）
  await Promise.all(groups.map(async (g) => {
    const items = g.items.map((x) => ({ kind: x.kind, date: x.date, text: x.text, options: g.outreaches.filter((o) => o.date < x.date).map((o) => o.id) }));
    const got = await judgeOutreach(llm, { outreaches: g.outreaches, items });
    g.items.forEach((x, i) => {
      const id = got[i]?.id ?? null;
      if (id === x.want) { right += 1; return; }
      if (x.want === null) over += 1;
      wrong.push({ id: `${g.id} ${i + 1}（${n} 回目）`, text: x.text, want: x.want ?? 'どれでもない', got: id ? `${id}「${got[i].quote}」` : 'どれでもない', why: x.why });
    });
  }));
}

const total = count * ROUNDS;
const pass = right / total >= PASS && over === 0;
const cell = (s) => s.replace(/\|/g, '｜').replace(/\s+/g, ' ');
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());
mkdirSync(join(dir, 'results'), { recursive: true });
const summary = `正解 ${right}/${total}・案内のことでないものを案内からとした数 ${over}・${pass ? '合格' : '不合格'}`;
const lines = [
  `# 案内とできごとの見分けの評価（${day}）`, '', `${summary}（目安は 9 割以上と、案内のことでないものを案内からとしないこと）`, '',
  '## 間違い', '', ...(wrong.length ? ['| 問 | できごと | 正しい答え | 見分け | ねらい |', '|---|---|---|---|---|', ...wrong.map((w) => `| ${w.id} | ${cell(w.text)} | ${w.want} | ${cell(w.got)} | ${cell(w.why)} |`)] : ['なし']), '',
];
console.log(summary);
for (const w of wrong) console.log(`  × ${w.id} ${w.text}: 正しくは ${w.want}、見分けは ${w.got}`);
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
