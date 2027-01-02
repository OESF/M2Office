/**
 * @file サイネージの画像の上で、字の置き場所を AI が決めるところの評価を回す（仕様書 第31.19.2節・第31.19.4節、Q-792）。
 *
 * 見本の画像（`docs/evals/signage-place/`。AI で作った写真と絵 10 枚）を、M2Office が使うのと同じ指示（`readTextPlace`）で 1 度ずつ読ませ、
 * 選んだ所に出る板（`signageTextBox`）が、主役の範囲をどれだけ隠すかを計算する。主役の範囲は、人が見て `cases.json` に書いたもの。
 * 隠すのが 3 割までなら正解。合格は 10 枚のうち 8 枚。いつも下に出したときの成績も並べる（AI に選ばせる意味があるかを見るため）。
 * 費用がかかるため、自動のテストには入れない。
 *
 * 使い方:
 *   npm run eval:signage-place                         # 見本の一覧を表示するだけ
 *   npm run eval:signage-place -- --yes --tenant <会社>  # その会社の推論で回す（画像 10 枚を 1 度ずつ）
 */

import './eval-ai.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const PASS = 8;
const HIDE_MAX = 0.3;
const dir = join(fileURLToPath(new URL('..', import.meta.url)), 'docs/evals/signage-place');
const argv = process.argv.slice(2);
const {
  readTextPlace, platformAi, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);
const { signageTextBox } = await tsImport('../packages/shared/src/index.ts', import.meta.url);
const { cases } = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));

/** その所に出る板が、主役の範囲を隠す割合。 */
const hidden = (c, place) => {
  const b = signageTextBox(place, c, c);
  const [x0, y0, x1, y1] = [c.box[0] * c.width, c.box[1] * c.height, c.box[2] * c.width, c.box[3] * c.height];
  const w = Math.max(0, Math.min(x1, b.left + b.width) - Math.max(x0, b.left));
  const h = Math.max(0, Math.min(y1, b.top + b.height) - Math.max(y0, b.top));
  return (w * h) / ((x1 - x0) * (y1 - y0));
};
const bottom = cases.filter((c) => hidden(c, 'bottom') <= HIDE_MAX).length;
console.log(`字の置き場所の評価: 画像 ${cases.length} 枚（いつも下に出すと ${bottom} 枚が正解）`);
if (!argv.includes('--yes')) {
  for (const c of cases) console.log(`${c.id}（${c.subject}）`);
  console.log('回すときは --yes を付けてください（--tenant <会社> の鍵か GEMINI_API_KEY が要ります）。');
  process.exit(0);
}

/** 会社の推論を、アプリと同じ仕組みで開く（`--tenant`）。鍵は暗号化されたまま読み、この中で開くだけで表に出さない。 */
async function tenantLlm(subdomain) {
  const url = process.env.DATABASE_URL ?? 'postgres://m2office_app:m2office_app@localhost:3105/m2office';
  const repo = new PostgresRepository(url);
  const tenant = await repo.findTenantBySubdomain(subdomain);
  if (!tenant) { console.error(`会社「${subdomain}」が見つかりません`); process.exit(1); }
  const platform = platformAi(process.env);
  return new TenantAiResolver({
    repo, box: secretBoxFromEnv(process.env).box, fallbackLlm: platform.llm, fallbackResearch: platform.research,
    meter: aiUsageMeterFromEnv({ repo, connectionString: url, env: process.env }),
    platformKey: platform.platformKey, testMode: platform.testMode, defaults: defaultGeminiModels(), baseUrl: platform.baseUrl,
    deployment: deploymentFromEnv(process.env), local: localLlmFromEnv(process.env),
  }).llmFor(tenant.id);
}
const sub = argv.includes('--tenant') ? argv[argv.indexOf('--tenant') + 1] : null;
const llm = sub ? await tenantLlm(sub) : platformAi(process.env).llm;
if (llm.name === 'unconfigured' || (!sub && llm.name !== 'gemini')) { console.error('推論が設定されていません'); process.exit(1); }

const rows = await Promise.all(cases.map(async (c) => {
  const place = await readTextPlace(llm, { bytes: readFileSync(join(dir, 'images', `${c.id}.jpg`)), mimeType: 'image/jpeg', width: c.width, height: c.height })
    .catch((e) => { console.error(`${c.id}: ${e.message}`); return undefined; });
  const share = place === undefined ? 1 : hidden(c, place);
  return { id: c.id, subject: c.subject, place: place ?? '決められない', share, ok: Boolean(place) && share <= HIDE_MAX };
}));
for (const r of rows) console.log(`${r.ok ? '○' : '×'} ${r.id}（${r.subject}）: ${r.place}・主役を隠す割合 ${Math.round(r.share * 100)}%`);
const right = rows.filter((r) => r.ok).length;
console.log(`正解 ${right} / ${rows.length}（合格は ${PASS} 以上、いつも下なら ${bottom}）: ${right >= PASS ? '合格' : '不合格'}`);
process.exit(0);
