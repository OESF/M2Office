/**
 * @file 拡張機能を手元の開発サーバーの見本の会社で試す（仕様書 第54.8.1節）。
 *
 * ファイルにして取り込み、管理者として同意して入れ、評価のケースの頼みを本物の業務として流す。終わるのを待ち、
 * 答えと「期待すること」を並べ、`checks` があれば決まった規則で採点する（推論に採点させない）。
 * 承認で止まったら「承認待ち」とだけ出す（社外への送信は承認しない）。推論の費用がかかるので、流すのは `--yes` のときだけ。
 *
 * 使い方（npm run dev が動いているとき）:
 *   npm run ext:try -- ../my-extensions/visitor-desk              # 取り込んで入れ、流すケースの数を出す
 *   npm run ext:try -- ../my-extensions/visitor-desk --yes        # 評価のケースを流す
 *   npm run ext:try -- ../my-extensions/visitor-desk --yes --only 電話
 *   npm run ext:try -- ../my-extensions/visitor-desk --watch      # 直すたびに確かめて取り込み直す（流さない）
 *   npm run ext:try -- ../my-extensions/visitor-desk --clean      # 見本の会社から削除する
 *
 * 環境変数: API_URL（既定 http://localhost:3101。手元の開発サーバーだけ）・TRY_TENANT（既定 a）・TRY_USER（既定 admin@alpha.example.jp）。
 * 開発用の見出し（x-tenant・x-user）は開発のときだけ効くので、本番の M2Office には届かない。
 */

import { watch } from 'node:fs';
import { resolve } from 'node:path';
import {
  BUILTIN_TOOLS, EXTENSION_FILE_MAX_BYTES, OFFICIAL_AGENTS, ToolRegistry, evalCasesOf, isLocalApiUrl, loadExtension,
  packExtension, readExtensionDir, runAnswerText, scoreEval,
} from '../packages/core/src/index.ts';

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const only = flag('--only') ? argv[argv.indexOf('--only') + 1] ?? '' : '';
const target = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--only');
if (!target) {
  console.error('使い方: npm run ext:try -- <拡張機能のフォルダ> [--yes] [--only ケースの名前] [--watch] [--clean]');
  process.exit(2);
}
const API = process.env.API_URL ?? 'http://localhost:3101';
if (!isLocalApiUrl(API)) {
  console.error(`\x1b[31m✗\x1b[0m 試せるのは手元の開発サーバー（localhost）だけです: ${API}`);
  process.exit(2);
}
const TENANT = process.env.TRY_TENANT ?? 'a';
const USER = process.env.TRY_USER ?? 'admin@alpha.example.jp';
const dir = resolve(process.env.INIT_CWD ?? process.cwd(), target);
const headers = { 'x-tenant': TENANT, 'x-user': USER };
const ng = (s) => console.log(`\x1b[31m✗\x1b[0m ${s}`);
const ok = (s) => console.log(`\x1b[32m✓\x1b[0m ${s}`);

/** API を呼ぶ。届かなければ、開発サーバーを動かすよう伝えて終える。 */
async function call(path, init = {}) {
  try {
    const res = await fetch(`${API}${path}`, { ...init, headers: { ...headers, ...(init.headers ?? {}) } });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  } catch (err) {
    ng(`開発サーバーに届きません（${API}。${err?.cause?.code ?? err?.message ?? err}）。npm run dev を動かしてから試してください`);
    process.exit(1);
  }
}
const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const registry = new ToolRegistry();
for (const t of BUILTIN_TOOLS) registry.register(t);

/** 確かめて、取り込み、同意して入れる。 @returns 入れた拡張機能（確かめが通らなければ null） */
async function deploy() {
  const { pkg, problems, notices = [] } = loadExtension(dir, registry, { takenAgents: OFFICIAL_AGENTS.map((a) => a.id) });
  if (!pkg || problems.length > 0) {
    ng(`確かめが通りません: ${dir}`);
    for (const p of problems) console.log(`    ${p}`);
    return null;
  }
  for (const n of notices) console.log(`    \x1b[33m注意\x1b[0m: ${n}`);
  const { data } = await packExtension(readExtensionDir(dir));
  if (data.length > EXTENSION_FILE_MAX_BYTES) { ng(`大きすぎます（${data.length} バイト。5 MB まで）`); return null; }
  const imp = await call('/v1/admin/extensions/import?replace=1', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: data });
  if (imp.status !== 200) {
    ng(`取り込めませんでした: ${imp.body.error ?? imp.status}`);
    for (const p of imp.body.problems ?? []) console.log(`    ${p}`);
    return null;
  }
  for (const n of imp.body.notices ?? []) console.log(`    \x1b[33m注意\x1b[0m: ${n}`);
  const inst = await call(`/v1/admin/extensions/${encodeURIComponent(pkg.manifest.id)}/install`, json('POST', { consent: true }));
  if (inst.status !== 200) { ng(`入れられませんでした: ${inst.body.error ?? inst.status}`); return null; }
  const item = (await call('/v1/admin/extensions')).body.items?.find((x) => x.id === pkg.manifest.id);
  ok(`${pkg.manifest.name}（${pkg.manifest.id} ${pkg.manifest.version}）を見本の会社（${TENANT}）に入れました`);
  for (const u of item?.unmet ?? []) console.log(`    \x1b[33m足りないもの\x1b[0m: ${u}（管理者ページの「クルー」でカードを開くか、秘書に頼んで入れる）`);
  return pkg;
}

if (flag('--clean')) {
  const { pkg } = loadExtension(dir, registry, {});
  if (!pkg) { ng(`確かめが通らないので ID が分かりません: ${dir}`); process.exit(1); }
  const del = await call(`/v1/admin/extensions/${encodeURIComponent(pkg.manifest.id)}`, { method: 'DELETE' });
  del.status === 200 ? ok(`見本の会社から削除しました: ${pkg.manifest.id}`) : ng(`削除できませんでした: ${del.body.error ?? del.status}`);
  process.exit(del.status === 200 ? 0 : 1);
}

if (flag('--watch')) {
  await deploy();
  console.log('直すたびに取り込み直します（止めるときは Ctrl+C）。開発サーバーの画面で、拡張機能の画面と管理者ページを開いて見てください');
  let timer = null;
  watch(dir, { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => { console.log(`\n${new Date().toLocaleTimeString('ja-JP')} 直したので取り込み直します`); void deploy(); }, 500);
  });
} else {
  const pkg = await deploy();
  if (!pkg) process.exit(1);
  const cases = evalCasesOf(pkg, only);
  if (cases.length === 0) {
    ng(`流す評価のケースがありません${only ? `（「${only}」を含むもの）` : '（evals/*.json に書いてください）'}`);
    process.exit(1);
  }
  console.log(`評価のケース ${cases.length} 件（業務 ${new Set(cases.map((c) => c.agentId)).size}）`);
  if (!flag('--yes')) {
    console.log('流すときは --yes を付けてください（会社の推論の接続で動き、費用がかかります）');
    process.exit(0);
  }
  let failed = 0;
  let stubbed = false;
  for (const c of cases) {
    console.log(`\n■ ${c.agentName} › ${c.name}`);
    console.log(`  期待すること: ${c.expect}`);
    const job = await call('/v1/jobs', json('POST', { agentId: c.agentId, input: c.input }));
    if (!job.body.runId) { failed += 1; ng(`始められませんでした: ${job.body.error ?? job.status}`); continue; }
    let detail = {};
    const started = Date.now();
    while (Date.now() - started < 10 * 60_000) {
      detail = (await call(`/v1/runs/${job.body.runId}`)).body;
      if (['completed', 'failed', 'cancelled', 'expired', 'awaiting_approval'].includes(detail.run?.status)) break;
      await new Promise((r) => setTimeout(r, 3000));
    }
    const status = detail.run?.status ?? '不明';
    const text = runAnswerText(detail);
    if (text.includes('［スタブ応答］')) stubbed = true;
    console.log(`  答え（${status}・${Math.round((Date.now() - started) / 1000)} 秒）:`);
    console.log((text.trim() || '（答えの文がありません）').slice(0, 1200).split('\n').map((l) => `    ${l}`).join('\n'));
    if (status === 'awaiting_approval') console.log('  \x1b[33m承認待ち\x1b[0m: 承認は画面で行ってください（ext:try は承認しません）');
    const score = c.checks ? scoreEval(c, text) : null;
    if (score && !score.passed) {
      failed += 1;
      ng(`採点: ${score.missing.length ? `見つからない ${score.missing.join('・')}` : ''}${score.said.length ? ` 出てしまった ${score.said.join('・')}` : ''}`);
    } else if (status === 'failed' || status === 'cancelled' || status === 'expired' || status === '不明') {
      failed += 1;
      ng(`実行が ${status} で終わりました（実行の詳細: /runs/${job.body.runId}）`);
    } else {
      ok(score ? '採点: 合格' : '採点の規則（checks）が無いので、期待することと見比べてください');
    }
  }
  console.log(failed > 0 ? `\n\x1b[31m${failed} / ${cases.length} 件が通りませんでした\x1b[0m` : `\n\x1b[32m${cases.length} 件を流しました\x1b[0m`);
  if (stubbed) console.log('\x1b[33m注意\x1b[0m: 開発サーバーが自動テストの形（LLM_PROVIDER=stub）で動いているので、答えは本物の推論ではありません。本物の推論で試すときは開発者マニュアル 第12.4節を見てください');
  process.exit(failed > 0 ? 1 : 0);
}
