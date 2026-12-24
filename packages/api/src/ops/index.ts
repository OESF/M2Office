/**
 * @file マスター管理画面の API の起動口（仕様書 第23.8.15節、Q-212）。顧客向けの API（`../index.ts`）とは別のプロセスで動かす。
 *
 * データベースには運営の専用のロール（`OPS_DATABASE_URL`。`m2office_ops`）で接続する。顧客の表には届かない。
 * 開発は 3102 番（`OPS_PORT`）。画面の開発サーバーが `/v1/ops` をここへ転送する。
 */

import { serve } from '@hono/node-server';
import { join } from 'node:path';
import { attachLogSink, createLoggerFromEnv, createPool, envTenantCapJpy, HEALTH_ALERT_INTERVAL_MS, HealthAlerter, installPoolLogger, LiveLawBook, machineDir, OpsStore, parseOpsDomains, postHealthAlert, PostgresLawBulletinStore, PostgresLawTableStore, PostgresLawWatchStore, secretBoxFromEnv, SystemLogSink } from '@m2office/core';
import { loadAuthConfig } from '../auth/config.js';
import { opsApp, opsServerReader, type OpsConfig } from './app.js';
import { listenHost } from '../listen.js';
import { LAW_WATCH_INTERVAL_MS, lawWatchScheduled, notifyLawWatch, opsLawWatch } from './law-watch.js';

const log = createLoggerFromEnv('ops');
installPoolLogger(log.child({ component: 'db' }));

const env = process.env;
const port = Number(env['OPS_PORT'] ?? 3102);
const auth = loadAuthConfig(env);
const dbUrl = env['OPS_DATABASE_URL'] ?? (env['NODE_ENV'] === 'production' ? null : 'postgres://m2office_ops:m2office_ops@localhost:3105/m2office');
if (!dbUrl) throw new Error('OPS_DATABASE_URL がありません。起動を中止します。');
if (decodeURIComponent(new URL(dbUrl).username) !== 'm2office_ops') {
  // 所有者やアプリのロールで接続すると、顧客の表に届いてしまう
  throw new Error('OPS_DATABASE_URL の利用者は m2office_ops にしてください。起動を中止します。');
}
const redirectUri = env['OPS_GOOGLE_REDIRECT_URI'] ?? `http://localhost:${port}/v1/ops/auth/callback`;
if (env['NODE_ENV'] === 'production' && auth.login && !redirectUri.startsWith('https://')) {
  throw new Error('本番環境で OPS_GOOGLE_REDIRECT_URI が HTTPS ではありません。起動を中止します。');
}
const config: OpsConfig = {
  login: auth.login ? { clientId: auth.login.clientId, clientSecret: auth.login.clientSecret, redirectUri } : null,
  googleDomains: parseOpsDomains(env['OPS_GOOGLE_DOMAIN']),
  devLogin: auth.devLogin,
  cookieSecure: auth.cookieSecure,
  // 全社に効く権限のため、顧客より短くする
  sessionTtlHours: Number(env['OPS_SESSION_TTL_HOURS'] ?? 12),
};

const pool = createPool(dbUrl, { max: 5, name: 'ops' });
const store = new OpsStore(pool);
// 運営のプロセスのシステムログも、データベースに書く（仕様書 第16.10.1節）
attachLogSink(new SystemLogSink(store.query).start().accept);
// 運営の AI の設定（第23.8.14節）。鍵はアプリと同じ暗号の鍵で暗号化する。本番で暗号の鍵が無ければ起動しない（secretBoxFromEnv）
const { box } = secretBoxFromEnv(env);
// 社外の控えの結果（第20.4.6節「控え」）。毎晩の控えが機械の置き場に書く
const cloudBackupFile = join(machineDir(env), 'cloud-backup.json');
// 更新の前の戻す点（第23.8.7節「控えの様子」）。update.sh が書く
const restorePointsFile = join(machineDir(env), 'restore-points.json');
// 入口の守りと VPN の様子（第23.8.7節「ネットワークの様子」）。root で動く m2office-edge-status が書く
const edgeStatusFile = join(machineDir(env), 'edge-status.json');
// 制度の見張り（第59章）。見回りの後に、運営者の受け口へ知らせる（受け口が無ければ画面だけ）
const alertWebhook = env['M2O_OPS_ALERT_WEBHOOK']?.trim() || null;
const lawStore = new PostgresLawWatchStore(pool);
// 画面から入れる給与の表（第59.12.5節）。会社の側（API とワーカー）は、同じ表を 1 分ごとに読む
const entries = new PostgresLawTableStore(pool);
const live = new LiveLawBook(() => entries.active());
// 会社に知らせる文（第59.12.7節）。知らせたものだけを、会社の側が関数で読む
const bulletins = new PostgresLawBulletinStore(pool);
const lawWatch = opsLawWatch({ store, lawStore, entries, live, bulletins, box, env, log: log.child({ component: 'law-watch' }) });
const afterLawRun = async () => {
  if (!alertWebhook) return;
  await notifyLawWatch(lawWatch, lawStore, store, (t) => postHealthAlert(alertWebhook, `*${t.title}*\n${t.body}`), new Date(), { entries, live }, bulletins)
    .catch((err) => log.warn('制度の見張りの知らせを送れませんでした（次の見回りの後に送り直します）', { error: err instanceof Error ? err.message : String(err) }));
};
// 直した版が入った変更を「対応した」にする（第59.12.3節。新しい版が動き始めたときに 1 度）
void live.refresh().catch((err) => log.warn('画面から入れた給与の表を読めませんでした', { err })).then(() => lawWatch.settle()).then((n) => { if (n) log.info('制度の変更を「対応した」にしました', { count: n }); }).catch((err) => log.warn('制度の変更の照らし合わせに失敗しました', { err }));
live.start((err) => log.warn('画面から入れた給与の表を読めませんでした（前の表のまま使います）', { err }));
if (lawWatchScheduled(env)) {
  const tick = () => void lawWatch.runIfDue().then((ran) => (ran ? afterLawRun() : undefined)).catch((err) => log.warn('制度の見回りで例外が発生しました', { err }));
  setInterval(tick, LAW_WATCH_INTERVAL_MS).unref();
  setTimeout(tick, 120_000).unref();
}
const app = opsApp({ store, config, log, lawWatch: { watch: lawWatch, store: lawStore, hand: { entries, live }, bulletins, scheduled: lawWatchScheduled(env) }, cloudBackupFile, restorePointsFile, edgeStatusFile, platformAi: { box, env: { key: env['GEMINI_API_KEY']?.trim() || null, tenantCapJpy: envTenantCapJpy(env) } } });

// 警戒のときの知らせ（第23.8.7節「警戒のときの知らせ」）。運営者が setup.sh で入れた Google Chat か Slack の受け口へ、5 分ごとの判断で送る。
// 受け口が無ければ送らない（画面の帯だけ）。受け口の URL は秘密の設定なので、記録には出さない
if (alertWebhook) {
  const reader = opsServerReader({ store, cloudBackupFile, restorePointsFile, edgeStatusFile });
  const alerter = new HealthAlerter((t) => postHealthAlert(alertWebhook, `*${t.title}*\n${t.body}`), 'マスター管理画面の「稼働状況」');
  const watch = () => void reader.server()
    .then(async (v) => { const kind = await alerter.check(v.health); if (kind) log.info('警戒の知らせを送りました', { kind, level: v.health.level }); })
    // 例外の中身（cause）に受け口の URL が入りうるので、文だけを残す
    .catch((err) => log.warn('警戒の知らせを送れませんでした（次の回で試し直します）', { error: err instanceof Error ? err.message : String(err) }));
  setInterval(watch, HEALTH_ALERT_INTERVAL_MS).unref();
  setTimeout(watch, 60_000).unref();
}

const hostname = listenHost();
serve({ fetch: app.fetch, port, hostname }, (info) => {
  log.info('運営の API の待ち受けを開始しました', { host: hostname, port: info.port, google: !!config.login, googleDomains: config.googleDomains, devLogin: config.devLogin, alertWebhook: !!alertWebhook });
  if (config.devLogin) log.warn('開発用ログインが有効です（本番では起動を拒否します）');
});
