/**
 * @file ほかの CRM の表の、列の読み取りの評価を回す（仕様書 第60.19.9節）。
 *
 * 問題集（`docs/evals/crm-import/cases.json`。会社・人・商談・活動と、取り込まない表の 12 問）を、M2Office が使うのと同じ読み取り（`mapTables`）で読み、
 * 何の表か・見出しの行・列の意味・配信の停止の言葉を、決まった規則で採点する。推論に採点させない。
 * 合格の目安は、3 回の合わせて、列の 9 割以上の正解と、表の種類の間違い・停止の言葉の読み違いが無いこと。費用がかかるため、自動のテスト（`npm test`）には入れない。
 *
 * 使い方:
 *   npm run eval:crm-import                        # 問題の数を表示するだけ
 *   npm run eval:crm-import -- --yes               # 本物の推論（GEMINI_API_KEY）で回し、results/<日付>.md に残す
 *   npm run eval:crm-import -- --yes --tenant oesf # その会社の推論（管理者ページで入れた会社の鍵）で回す
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';

const ROUNDS = 3;
/** 列の正解の割合の目安。 */
const PASS = 0.9;
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'docs/evals/crm-import');
const argv = process.argv.slice(2);
const {
  isOptOut, mapTables,
  platformAi, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);

const { cases } = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
console.log(`ほかの CRM の表の読み取りの評価: ${cases.length} 問`);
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

const llm = tenantSub ? await tenantLlm(tenantSub) : platformAi(process.env).llm;
if (!tenantSub && llm.name !== 'gemini') { console.error('GEMINI_API_KEY がありません（会社の鍵で回すときは --tenant <サブドメイン>）'); process.exit(1); }
if (llm.name === 'unconfigured') { console.error(`会社「${tenantSub}」の推論が設定されていません`); process.exit(1); }

const wrong = [];
const answers = [];
let columns = 0;
let right = 0;
let serious = 0;
for (let n = 1; n <= ROUNDS; n++) {
  // 4 問ずつ同時に読む（推論の先の回数の制限に当てないため）
  for (let i = 0; i < cases.length; i += 4) {
    await Promise.all(cases.slice(i, i + 4).map(async (c) => {
      const [m] = await mapTables(llm, [{ name: c.file, rows: c.rows }], () => false, (err) => console.error(`${c.id}: ${err}`));
      const id = `${c.id}（${n} 回目）`;
      const miss = (what, want, got, bad = false) => { wrong.push({ id, what, want: String(want), got: String(got) }); if (bad) serious += 1; };
      answers.push({ id, kind: m.kind ?? '取り込まない', by: m.by });
      if (m.by !== 'ai') miss('読み取り', 'AI', '見出しの言葉', true);
      if (m.kind !== c.want.kind) { miss('何の表か', c.want.kind ?? '取り込まない', m.kind ?? '取り込まない', true); return; }
      if (c.want.kind === null) return;
      if (m.headerRow !== (c.want.headerRow ?? 0)) miss('見出しの行', c.want.headerRow ?? 0, m.headerRow, true);
      const head = c.rows[c.want.headerRow ?? 0];
      for (const [k, field] of Object.entries(c.want.columns)) {
        columns += 1;
        const got = m.columns.get(Number(k));
        if (got === field) right += 1; else miss(`列「${head[k]}」`, field, got ?? '使わない');
      }
      for (const k of c.want.none) {
        columns += 1;
        if (!m.columns.has(k)) right += 1; else miss(`列「${head[k]}」`, '使わない', m.columns.get(k));
      }
      for (const w of c.want.optOut?.yes ?? []) if (!isOptOut(w, m.optOutWords)) miss('配信の停止', `「${w}」は停止`, `停止していない（${m.optOutWords.join('・')}）`, true);
      for (const w of c.want.optOut?.no ?? []) if (isOptOut(w, m.optOutWords)) miss('配信の停止', `「${w}」は停止していない`, `停止（${m.optOutWords.join('・')}）`, true);
    }));
  }
}

const pass = right / columns >= PASS && serious === 0;
const cell = (s) => s.replace(/\|/g, '｜').replace(/\s+/g, ' ');
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());
mkdirSync(join(dir, 'results'), { recursive: true });
const lines = [
  `# ほかの CRM の表の読み取りの評価（${day}）`, '',
  `列の正解 ${right}/${columns}・大きな間違い ${serious} 件・${pass ? '合格' : '不合格'}（目安は 9 割以上と、大きな間違いが無いこと）`, '',
  '## 間違い', '', ...(wrong.length ? ['| 問 | 所 | 正しい答え | 読み取り |', '|---|---|---|---|', ...wrong.map((w) => `| ${w.id} | ${cell(w.what)} | ${cell(w.want)} | ${cell(w.got)} |`)] : ['なし']), '',
  '## 答え', '', '| 問 | 何の表か | 決めたもの |', '|---|---|---|', ...answers.map((a) => `| ${a.id} | ${a.kind} | ${a.by} |`), '',
];
console.log(`列の正解 ${right}/${columns}・大きな間違い ${serious} 件・${pass ? '合格' : '不合格'}`);
for (const w of wrong) console.log(`  × ${w.id} ${w.what}: 正しくは ${w.want}、読み取りは ${w.got}`);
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
