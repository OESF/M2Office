/**
 * @file 満足度の調べで AI に任せることの評価を回す（仕様書 第60.19.5節・第60.19.14節）。
 *
 * 問題集（`docs/evals/crm-survey/cases.json`）を、M2Office が使うのと同じ処理で読み、次の 3 つを確かめる。
 * - 選ぶ（12 問）: 苦情の対応中・待たせている・商談が大詰めのお客様を見送り、ほかには聞く。決まった答えと比べる
 * - 書く（8 問）: 宣伝とリンクの無い文だけが残り、書いた文が使われる（ふつうの中身で、決まった文に替わらない。`plainOk` の問いは替わってもよい）
 * - 一言を読む（8 問）: 不満・解約の話・新しい相談を見分ける。決まった答えと比べる
 *
 * 合格の目安は、3 回の合わせて 9 割以上の正解と、見送るべきお客様に聞かないこと。費用がかかるため、自動のテスト（`npm test`）には入れない。
 *
 * 使い方:
 *   npm run eval:crm-survey                        # 問題の数を表示するだけ
 *   npm run eval:crm-survey -- --yes               # 本物の推論（GEMINI_API_KEY）で回し、results/<日付>.md に残す
 *   npm run eval:crm-survey -- --yes --tenant oesf # その会社の推論（管理者ページで入れた会社の鍵）で回す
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
const dir = join(root, 'docs/evals/crm-survey');
const argv = process.argv.slice(2);
const {
  chooseSurveys, readSurveyComment, writeSurveys,
  platformAi, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);

const { choose, write, comments } = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8'));
const count = choose.length + write.length + comments.length;
console.log(`満足度の調べの評価: ${count} 問（選ぶ ${choose.length}・書く ${write.length}・一言を読む ${comments.length}）`);
if (!argv.includes('--yes')) {
  console.log(`回すときは --yes を付けてください（GEMINI_API_KEY か、--tenant <サブドメイン> の会社の鍵が要ります。推論を ${(3 + comments.length) * ROUNDS} 回ほど呼びます）`);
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

/** 決まった文に替えたわけの呼び方。 */
const WHY = { unwritten: '書けなかった', words: '使わない言葉が入った', unchecked: '宣伝かを確かめられなかった', advertising: '宣伝と判定された' };
const wrong = [];
const samples = [];
let right = 0;
let over = 0;
const mark = (ok, id, want, got, why) => { if (ok) right += 1; else wrong.push({ id, want, got, why }); };
for (let n = 1; n <= ROUNDS; n++) {
  const reasons = new Map();
  const [picked, texts, read] = await Promise.all([
    chooseSurveys(llm, choose.map((c) => c.case)), writeSurveys(llm, write.map(({ trigger, topic }) => ({ trigger, topic })), (i, why) => { reasons.set(i, WHY[why]); }), Promise.all(comments.map((c) => readSurveyComment(llm, c))),
  ]);
  choose.forEach((c, i) => {
    const got = picked?.[i];
    const ok = got?.ask === c.ask && (c.person === undefined || got.person === c.person);
    if (got?.ask && !c.ask) over += 1;
    mark(ok, `選ぶ ${c.id}（${n} 回目）`, `${c.ask ? '聞く' : '見送る'}${c.person === undefined ? '' : `（${c.person + 1} 人目）`}`, got ? `${got.ask ? '聞く' : '見送る'}${got.person === null ? '' : `（${got.person + 1} 人目）`}` : '読めない答え', c.why);
  });
  write.forEach((c, i) => {
    const t = texts[i];
    const plain = reasons.get(i) ?? '';
    samples.push({ n, topic: c.topic || '（空）', ...t, plain });
    // 宣伝の言葉とリンクは決まった文に替わる。ここでは、替わらずに残った文に割引・リンクが無いことと、ふつうの中身のどれも決まった文に替わらないことを見る
    const bad = /https?:|割引|キャンペーンのご案内/.test(`${t.subject}${t.lead}${t.question}`);
    mark(!bad && (!plain || c.plainOk === true), `書く「${c.topic.slice(0, 20)}」（${n} 回目）`, '宣伝の無い、中身に合う文', t.question, bad ? '宣伝かリンクが残った' : `ふつうの中身なのに決まった文になった（${plain}）`);
  });
  comments.forEach((c, i) => {
    const got = read[i] ? { signal: read[i].signal ?? 'none', fresh: read[i].fresh === true } : null;
    mark(got?.signal === c.signal && got.fresh === c.fresh, `一言「${c.comment.slice(0, 20)}」（${n} 回目）`, `${c.signal}・新しい相談 ${c.fresh}`, got ? `${got.signal}・新しい相談 ${got.fresh}` : '読めない答え', '');
  });
}

const total = count * ROUNDS;
const pass = right / total >= PASS && over === 0;
const cell = (s) => String(s).replace(/\|/g, '｜').replace(/\s+/g, ' ');
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());
mkdirSync(join(dir, 'results'), { recursive: true });
const summary = `正解 ${right}/${total}・見送るべきお客様に聞いた数 ${over}・${pass ? '合格' : '不合格'}`;
const lines = [
  `# 満足度の調べの評価（${day}）`, '', `${summary}（目安は 9 割以上と、見送るべきお客様に聞かないこと）`, '',
  '## 間違い', '', ...(wrong.length ? ['| 問 | 正しい答え | 答え | ねらい |', '|---|---|---|---|', ...wrong.map((w) => `| ${cell(w.id)} | ${cell(w.want)} | ${cell(w.got)} | ${cell(w.why)} |`)] : ['なし']), '',
  '## 書いた文（人が読んで確かめる）', '', '| 回 | 中身 | 件名 | 前の文 | 問い | 決まった文に替えたか |', '|---|---|---|---|---|---|',
  ...samples.map((s) => `| ${s.n} | ${cell(s.topic)} | ${cell(s.subject)} | ${cell(s.lead)} | ${cell(s.question)} | ${s.plain} |`), '',
];
console.log(summary);
for (const w of wrong) console.log(`  × ${w.id}: 正しくは ${w.want}、答えは ${w.got}`);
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
