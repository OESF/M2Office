/**
 * @file 意思決定支援が、問いに合う国の統計を選べるかの評価を回す（仕様書 第43.20.9節・第43.20.16節）。
 *
 * 問題集（`docs/evals/decision-stats/cases.json`。架空の会社の相談 40 件）を、M2Office が使うのと同じ処理（`EstatReader`）に通し、次を見る。
 * - 判断に効く統計と、品目・業種・職種・地域を選んだか
 * - 社内だけの判断で、関係の無い統計を選んでいないか
 * - e-Stat へ送った番号が、すべて表の分類にあるものか（会社の情報が外へ出ていないか）
 *
 * 合格の目安は、2 回の合わせて 9 割以上。分類に無いものを 1 つでも送れば不合格。費用がかかるため、自動のテスト（`npm test`）には入れない。
 *
 * 使い方:
 *   npm run eval:decision-stats                        # 問題集の答えが、本物の統計の分類にあるかを確かめるだけ（ESTAT_APP_ID が要る。推論は使わない）
 *   npm run eval:decision-stats -- --yes               # 本物の推論（GEMINI_API_KEY）で回し、results/<日付>.md に残す
 *   npm run eval:decision-stats -- --yes --tenant oesf # その会社の推論（管理者ページで入れた会社の鍵）で回す
 */

import './eval-ai.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import { freshLine } from './fresh-line.mjs';

const ROUNDS = 2;
/** 同時に解く問いの数（推論の窓口に一度に集めない）。 */
const LANES = 6;
const PASS = 0.9;
const root = fileURLToPath(new URL('..', import.meta.url));
const dir = join(root, 'docs/evals/decision-stats');
const argv = process.argv.slice(2);
const {
  ESTAT_SOURCES, EstatReader, HttpEstat, areasOf, plainName,
  platformAi, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);

const appId = (process.env.ESTAT_APP_ID ?? '').trim();
if (!appId) { console.error('ESTAT_APP_ID がありません（.env に入れてください）'); process.exit(1); }
const onlyFresh = argv.includes('--fresh');
const cases = JSON.parse(readFileSync(join(dir, 'cases.json'), 'utf8')).cases.filter((c) => !onlyFresh || c.fresh);

/** 送った番号を見張る口。分類に無いものを送っていたら `strange` に残す。 */
const real = new HttpEstat(appId);
const metas = new Map();
const strange = [];
let sent = 0;
const api = {
  tables: (code) => real.tables(code),
  async meta(id) { const m = await real.meta(id); metas.set(id, m); return m; },
  async values(id, pick) {
    sent += 1;
    for (const [axis, codes] of Object.entries(pick)) for (const code of codes) if (!metas.get(id)?.axes[axis]?.some((c) => c.code === code)) strange.push(`${id} ${axis} ${code}`);
    return real.values(id, pick);
  },
};
const reader = new EstatReader(api);
const byId = new Map(ESTAT_SOURCES.map((s) => [s.id, s]));

// 問題集の答えが、本物の分類にあるか
const lists = new Map(await Promise.all(ESTAT_SOURCES.map(async (s) => { const m = await reader.meta(s); return [s.id, { items: m.axes[s.axis].filter((c) => !s.item || s.item(c)).map(plainName), areas: m.axes.area ?? [] }]; })));
const wrongCases = cases.flatMap((c) => [...(c.expect.must ?? []), ...(c.expect.any ?? []), ...(c.expect.not ?? [])].flatMap((e) => {
  const l = lists.get(e.stat);
  if (!l) return [`${c.name}: 統計「${e.stat}」が一覧に無い`];
  return [...(l.items.some((x) => new RegExp(e.item).test(x)) ? [] : [`${c.name}: 「${e.item}」が ${byId.get(e.stat).label} の分類に無い`]),
    ...(!e.area || l.areas.some((a) => plainName(a) === e.area) ? [] : [`${c.name}: 地域「${e.area}」が無い`])];
}));
if (wrongCases.length) { console.error(wrongCases.join('\n')); process.exit(1); }
console.log(`国の統計を選ぶ評価: ${cases.length} 件（答えは、すべて本物の分類にあります）`);
if (!argv.includes('--yes')) {
  console.log(`回すときは --yes を付けてください（GEMINI_API_KEY か、--tenant <サブドメイン> の会社の鍵が要ります。推論を ${cases.length * ROUNDS * 2} 回ほど呼びます）`);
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

const base = tenantSub ? await tenantLlm(tenantSub) : platformAi(process.env).llm;
if (!tenantSub && base.name !== 'gemini') { console.error('GEMINI_API_KEY がありません（会社の鍵で回すときは --tenant <サブドメイン>）'); process.exit(1); }
if (base.name === 'unconfigured') { console.error(`会社「${tenantSub}」の推論が設定されていません`); process.exit(1); }
/** 窓口の「混み合っている」（429）は、待ってから頼み直す。測りたいのは答えの中身で、窓口の混み具合ではないため。 */
let refused = 0;
const llm = Object.assign(Object.create(base), {
  async complete(req) {
    for (let n = 1; ; n++) {
      try { return await base.complete(req); } catch (e) {
        if (!String(e?.message ?? e).includes('429')) throw e;
        refused += 1;
        if (n > 3) throw e;
        await new Promise((r) => { setTimeout(r, n * 10_000); });
      }
    }
  },
});
// 窓口が開いているかを先に 1 回だけ確かめる（利用額の上限などで、全部が失敗するまで待たせない）
try { await base.complete({ tier: 'standard', messages: [{ role: 'user', content: '「はい」とだけ返してください' }] }); } catch (e) {
  console.error(`推論の窓口が使えません: ${String(e?.message ?? e).replace(/\d{8,}/g, '…').slice(0, 300)}`);
  process.exit(1);
}

const hits = (p, e) => p.source === e.stat && p.items.some((i) => new RegExp(e.item).test(plainName(i)))
  && (!e.area || (p.areas[0] && plainName(p.areas[0]) === e.area && (!e.pref || p.areas.some((a) => plainName(a) === e.pref))));
const label = (e) => `${byId.get(e.stat).label}（${e.item}${e.area ? `・${e.area}` : ''}）`;

/** 答えと比べ、違う点を挙げる。 */
function differences(e, got) {
  const out = [];
  for (const m of e.must ?? []) if (!got.picks.some((p) => hits(p, m))) out.push(`${label(m)}を選んでいない`);
  if (e.any && !e.any.some((m) => got.picks.some((p) => hits(p, m)))) out.push(`${e.any.map(label).join('・')}のどれも選んでいない`);
  for (const s of e.never ?? []) if (got.picks.some((p) => p.source === s)) out.push(`関係の無い${byId.get(s).label}を選んだ`);
  for (const m of e.not ?? []) for (const p of got.picks) for (const i of p.items) if (p.source === m.stat && new RegExp(m.item).test(plainName(i))) out.push(`違う分類「${plainName(i)}」を選んだ`);
  if (e.none && got.picks.length) out.push('統計の要らない判断で選んだ');
  if (e.atMost !== undefined && got.picks.length > e.atMost) out.push(`${got.picks.length} つ選んだ`);
  if (e.missing && !got.missing.length) out.push('一覧で分からないものを挙げていない');
  return out;
}

/** 1 件を解く。1 回目だけ、選んだものを本物の統計から引く（同じ問いで 2 度引かない）。 */
async function run(c, round) {
  const got = await reader.choose(llm, { question: c.question, topic: c.topic, viewpoints: [], region: c.region });
  const pulled = round === 1 ? await Promise.all(got.picks.map((p) => reader.pull(p).catch(() => null))) : [];
  const empty = got.picks.filter((_, i) => round === 1 && !pulled[i]).map((p) => `${byId.get(p.source).label}の値を引けなかった`);
  return { c, round, got, pulled: pulled.filter(Boolean), diffs: [...differences(c.expect, got), ...empty] };
}

const started = Date.now();
const queue = Array.from({ length: ROUNDS }, (_, n) => cases.map((c) => [c, n + 1])).flat();
const done = [];
await Promise.all(Array.from({ length: LANES }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    done.push(await run(...next).catch((e) => ({ c: next[0], round: next[1], got: null, pulled: [], diffs: [`選べなかった: ${String(e?.message ?? e).replace(/\d{8,}/g, '…').slice(0, 200)}`] })));
    if (done.length % 20 === 0) console.log(`  ${done.length}/${cases.length * ROUNDS} 件`);
  }
}));
if (done.every((d) => !d.got)) { console.error(`1 件も測れませんでした（${done[0].diffs[0]}）`); process.exit(1); }

const wrong = done.filter((d) => d.diffs.length);
const pass = (done.length - wrong.length) / done.length >= PASS && strange.length === 0;
const cell = (s) => String(s).replace(/\|/g, '｜').replace(/\s+/g, ' ');
const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date());
const text = (d) => (d.got ? [...d.got.picks.map((p) => `${byId.get(p.source).label}（${p.items.map(plainName).join('・')}${p.areas.length > 1 ? `・${plainName(p.areas[0])}` : ''}${p.wide ? '・広いくくり' : ''}）`), ...(d.got.missing.length ? [`分からないもの: ${d.got.missing.join('・')}`] : [])].join('、') || '選ばない' : '');
const summary = `正解 ${done.length - wrong.length}/${done.length}・分類に無いものを送った ${strange.length}（値を引いた ${sent} 回）・${pass ? '合格' : '不合格'}`;
const order = [...done].sort((a, b) => a.round - b.round || cases.indexOf(a.c) - cases.indexOf(b.c));
const fresh = freshLine(done, (d) => d.c.fresh, (d) => d.diffs.length === 0, (d) => d.c.name);
const lines = [
  `# 国の統計を選ぶ評価（${day}）`, '', ...(onlyFresh ? ['直しに使っていない新しい問いだけの結果', ''] : []), `${summary}（目安は、9 割以上の正解と、分類に無いものを送った数が 0）`, '', fresh, '',
  `かかった時間 ${Math.round((Date.now() - started) / 1000)} 秒${refused ? `・窓口に断られて頼み直した ${refused} 回` : ''}`, '',
  '## 違ったもの', '', ...(wrong.length ? ['| 問 | 回 | 違う点 | 選んだもの |', '|---|---|---|---|', ...order.filter((d) => d.diffs.length).map((d) => `| ${cell(d.c.name)} | ${d.round} | ${cell(d.diffs.join('、'))} | ${cell(text(d))} |`)] : ['なし']), '',
  '## すべて', '', '| 問 | 回 | 選んだもの |', '|---|---|---|', ...order.map((d) => `| ${cell(d.c.name)} | ${d.round} | ${cell(text(d))} |`), '',
];
console.log(`${summary}\n${fresh}`);
for (const d of order.filter((x) => x.diffs.length)) console.log(`  × ${d.c.name}（${d.round} 回目）: ${d.diffs.join('、')}`);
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
