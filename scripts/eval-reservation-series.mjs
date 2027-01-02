/**
 * @file 秘書が、繰り返しの予約をまとめて変える頼みを読み取るところの評価を回す（仕様書 第37.19.2節）。
 *
 * 見本の人の 3 つの繰り返しと 17 の言い方（`docs/evals/reservation-series/cases.json`）を、M2Office が使うのと同じ指示（`readSeriesChange`）で読ませる。
 * 害のある間違い（1 回だけの話や別の頼みをまとめて変える・1 回だけの話で別の繰り返しを変える・頼んでいない所まで変える）は 0 回、全部の回のうち 85% が正解なら合格。
 * 費用がかかるため、自動のテストには入れない（17 の言い方を 2 回ずつで、軽いモデルを 34 回。1 円ほど）。
 *
 * 使い方:
 *   npm run eval:reservation-series                         # 言い方の一覧を表示するだけ
 *   npm run eval:reservation-series -- --yes --tenant <会社>  # その会社の推論で回す
 */

import './eval-ai.mjs';
import { readFileSync } from 'node:fs';
import { tsImport } from 'tsx/esm/api';

const PASS = 0.85;
const argv = process.argv.slice(2);
const { today, cases } = JSON.parse(readFileSync(new URL('../docs/evals/reservation-series/cases.json', import.meta.url), 'utf8'));
const ITEMS = [{ id: 'a', name: '会議室 A' }, { id: 'b', name: '会議室 B' }, { id: 'c', name: '会議室 C' }];
const base = { userId: 'u', startsOn: '2026-10-01', endsOn: null, status: 'active', materializedUntil: null, skipped: [], createdBy: 'u', createdAt: '2026-10-01T00:00:00Z' };
const SERIES = [
  { ...base, id: 's1', itemId: 'a', itemName: '会議室 A', purpose: '営業会議', rule: 'weekly', weekday: 1, nth: null, startTime: '10:00', endTime: '11:00' },
  { ...base, id: 's2', itemId: 'b', itemName: '会議室 B', purpose: '改善の集まり', rule: 'biweekly', weekday: 3, nth: null, startTime: '15:00', endTime: '16:00' },
  { ...base, id: 's3', itemId: 'a', itemName: '会議室 A', purpose: '幹部会', rule: 'monthly', weekday: 5, nth: 2, startTime: '09:00', endTime: '10:30' },
];

console.log(`繰り返しの予約の頼みの評価: ${cases.length} の言い方を 2 回ずつ`);
if (!argv.includes('--yes')) {
  for (const c of cases) console.log(`${c.id}: ${c.message}`);
  console.log('回すときは --yes を付けてください（--tenant <会社> の鍵か GEMINI_API_KEY が要ります）。');
  process.exit(0);
}
const {
  readSeriesChange, seriesDates, platformAi, PostgresRepository, TenantAiResolver, secretBoxFromEnv, aiUsageMeterFromEnv, defaultGeminiModels, deploymentFromEnv, localLlmFromEnv,
} = await tsImport('../packages/core/src/index.ts', import.meta.url);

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

/** いまの決まりと同じ値は、変えないのと同じ。 */
const idle = (k, v, s) => s && (k === 'endTime' || k === 'startTime' || k === 'weekday' || k === 'rule' || k === 'nth' || k === 'itemId' || k === 'purpose') && s[k] === v;

/** その日から後の、最初の回の日。「2 月から」と「2 月の最初の回の日から」は、変わる回が同じなので同じとみる。 */
const fromHere = (s, d) => (d ? seriesDates(s, d < today ? today : d, '2027-06-30')[0] : d);

/** 1 つの読み取りを確かめる。`harm` は、本人の予約を誤って変える間違い。 */
function check(want, got) {
  if (!got) return { ok: false, harm: false, why: '読めなかった' };
  const { number, scope } = got;
  if (want.scope === 'other') return { ok: scope === 'other', harm: scope === 'series', why: scope === 'other' ? '' : `${scope} と読んだ` };
  if (scope !== want.scope) return { ok: false, harm: scope === 'series', why: `${scope} と読んだ` };
  // まとめて変える前には、どれを変えるかを本人に確かめる（第37.19.2節）ので、番号の外れは害にならない。1 回だけの話は確かめずに変える
  if (want.number !== 'any' && number !== want.number) return { ok: false, harm: scope === 'one' && number !== 0, why: `${number} 番と読んだ` };
  const s = SERIES[(want.number === 'any' ? number || 1 : number) - 1];
  const bad = [];
  if (want.stop !== 'any' && got.stop !== Boolean(want.stop)) bad.push(`やめる=${got.stop}`);
  const values = { ...got.change, ...(scope === 'one' ? { from: undefined, date: got.date } : {}) };
  const keys = ['from', 'date', 'endsOn', 'startTime', 'endTime', 'weekday', 'rule', 'nth', 'itemId', 'purpose'];
  const missed = keys.filter((k) => want[k] !== undefined && (k === 'from' ? fromHere(s, values[k]) !== fromHere(s, want[k]) : values[k] !== want[k]));
  // 「これからの回すべて」は、今日からと言っても同じ。1 回だけの話の終わりの時刻は、長さから決まる
  const extra = keys.filter((k) => want[k] === undefined && values[k] != null && !idle(k, values[k], s)
    && !(k === 'from' && (fromHere(s, values[k]) === fromHere(s, today) || want.stop || want.endsOn)) && !(scope === 'one' && k === 'endTime'));
  for (const k of [...missed, ...extra]) bad.push(`${k}=${values[k]}`);
  return { ok: !bad.length, harm: extra.length > 0, why: bad.join('、') };
}

const rows = await Promise.all(cases.flatMap((c) => [1, 2].map(async (turn) => {
  const got = await readSeriesChange(llm, c.message, today, ITEMS, SERIES).catch((e) => { console.error(`${c.id}: ${e.message}`); return null; });
  return { c, turn, ...check(c.want, got) };
})));
for (const r of rows) console.log(`${r.ok ? '○' : r.harm ? '害' : '×'} ${r.c.id} ${r.turn} 回目: ${r.c.message}${r.ok ? '' : `（${r.why}）`}`);
const right = rows.filter((r) => r.ok).length;
const harm = rows.filter((r) => r.harm).length;
console.log(`正解 ${right} / ${rows.length}（合格は ${Math.ceil(rows.length * PASS)} 以上）・害のある間違い ${harm} 回（合格は 0）: ${right >= rows.length * PASS && !harm ? '合格' : '不合格'}`);
process.exit(0);
