/**
 * @file 問い合わせの兆しの評価を回す（仕様書 第60.18.5節）。
 *
 * 問題集（`docs/evals/inquiry-signals/cases.json`。苦情・解約・追加の注文・売り込み・ふつうの質問の 20 問）を、M2Office が使うのと同じ読み取り（`readMail`・`readLine`）で推論に渡し、
 * 不満と解約の話を読めるか、新しい相談か注文だけを商談にできるかを、決まった規則で採点する。推論に採点させない。
 * 合格の目安は、3 回の合わせて 9 割以上の正解と、不満・解約の見落としが無いこと。費用がかかるため、自動のテスト（`npm test`）には入れない。読み取りの指示を直したときに回す。
 *
 * 使い方:
 *   npm run eval:inquiry-signals                        # 問題の数を表示するだけ
 *   npm run eval:inquiry-signals -- --yes               # 本物の推論（GEMINI_API_KEY）で回し、results/<日付>.md に残す
 *   npm run eval:inquiry-signals -- --yes --tenant oesf # その会社の推論（管理者ページで入れた会社の鍵）で回す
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
const dir = join(root, 'docs/evals/inquiry-signals');
const argv = process.argv.slice(2);
const {
  readLine, readMail,
  platformAi, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);

const { cases } = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
console.log(`問い合わせの兆しの評価: ${cases.length} 問`);
if (!argv.includes('--yes')) {
  console.log(`回すときは --yes を付けてください（GEMINI_API_KEY か、--tenant <サブドメイン> の会社の鍵が要ります。推論を ${cases.length * ROUNDS} 回呼びます）。`);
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

const TODAY = { date: '2026-12-21' };
/** 1 問を、アプリと同じ読み取りに渡す。 */
async function readOne(c) {
  const recent = c.recent ?? null;
  if (c.via === 'line') return (await readLine(llm, c.body, TODAY, recent)).reading;
  const m = /^(.*?)\s*<(.+)>$/.exec(c.from);
  return (await readMail(llm, {
    id: c.id, threadId: c.id, from: c.from, fromName: m?.[1] ?? '', fromAddress: m?.[2] ?? c.from, replyAddress: m?.[2] ?? c.from, to: ['info@alpha.example'],
    subject: c.subject, date: `${TODAY.date}T01:00:00.000Z`, messageIdHeader: '', references: '', body: c.body, bulk: false,
  }, TODAY, 'info@alpha.example', false, recent)).reading;
}

const label = (r) => (r ? `${{ unhappy: '不満', cancel: '解約' }[r.signal] ?? '兆し無し'}・${r.fresh ? '新しい相談' : '新しい相談でない'}` : '見立て無し');
const wrong = [];
const answers = [];
let missed = 0;
for (let n = 1; n <= ROUNDS; n++) {
  // 5 問ずつ同時に読む（推論の先の回数の制限に当てないため）
  for (let i = 0; i < cases.length; i += 5) {
    await Promise.all(cases.slice(i, i + 5).map(async (c) => {
      const got = await readOne(c);
      const signal = got?.signal ?? 'none';
      answers.push({ id: `${c.id}（${n} 回目）`, kind: c.kind, got: label(got) });
      if (c.want.signal !== 'none' && signal === 'none') missed += 1;
      if (!got || signal !== c.want.signal || got.fresh !== c.want.fresh) wrong.push({ id: `${c.id}（${n} 回目）`, why: c.why, want: label({ ...c.want }), got: label(got) });
    }));
  }
}

const total = cases.length * ROUNDS;
const right = total - wrong.length;
const pass = right / total >= PASS && missed === 0;
const cell = (s) => s.replace(/\|/g, '｜').replace(/\s+/g, ' ');
const lines = [
  `# 問い合わせの兆しの評価（${new Date().toISOString().slice(0, 10)}）`,
  '',
  `- 推論: ${llm.name}`,
  `- 正解: ${right} / ${total}（${cases.length} 問 × ${ROUNDS} 回）`,
  `- 不満・解約の見落とし: ${missed} 回`,
  `- 合格の目安: ${PASS * 100}% 以上の正解と、見落とし無し → ${pass ? '合格' : '不合格'}`,
  '',
  ...(wrong.length ? ['## 外れたもの', '', '| 問い | 何を見るか | 正しい答え | 推論の答え |', '|---|---|---|---|', ...wrong.map((w) => `| ${w.id} | ${cell(w.why)} | ${w.want} | ${w.got} |`), ''] : []),
  '## 推論の答え', '', '| 問い | 種類 | 答え |', '|---|---|---|',
  ...answers.sort((a, b) => a.id.localeCompare(b.id)).map((a) => `| ${a.id} | ${a.kind} | ${a.got} |`),
];
console.log(lines.join('\n'));
mkdirSync(join(dir, 'results'), { recursive: true });
const day = new Date().toISOString().slice(0, 10);
// 同じ日の結果があれば番号を付ける。有無を先に確かめず、書けなかったら（もうある）次の番号で書く（CodeQL js/file-system-race）
for (let n = 1; ; n++) {
  const out = join(dir, 'results', n === 1 ? `${day}.md` : `${day}-${n}.md`);
  try {
    writeFileSync(out, `${lines.join('\n')}\n`, { flag: 'wx' });
    console.log(`残しました: ${out}`);
    break;
  } catch (e) {
    if (e?.code !== 'EEXIST') throw e;
  }
}
process.exit(pass ? 0 : 1);
