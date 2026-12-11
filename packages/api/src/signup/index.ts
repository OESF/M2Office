/**
 * @file 申し込みの口の起動口（仕様書 第23.3.1節）。顧客向けの API・運営の API とは別のプロセス。
 *
 * データベースには専用のロール（`SIGNUP_DATABASE_URL`。`m2office_signup`）で接続する。業務の表にも運営の表にも届かない。
 * 開発は 3103 番（`SIGNUP_PORT`）。画面の開発サーバーが `/v1/signup` をここへ転送する。
 */

import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { createLoggerFromEnv, createPool, installPoolLogger, keepAliveOnTransientErrors, SignupStore } from '@m2office/core';
import { loadAuthConfig } from '../auth/config.js';
import { listenHost } from '../listen.js';
import { signupApp } from './app.js';

const log = createLoggerFromEnv('signup');
installPoolLogger(log.child({ component: 'db' }));
keepAliveOnTransientErrors(log.child({ component: 'process' }));

const env = process.env;
const production = env['NODE_ENV'] === 'production';
const port = Number(env['SIGNUP_PORT'] ?? 3103);
const auth = loadAuthConfig(env);
const dbUrl = env['SIGNUP_DATABASE_URL'] ?? (production ? null : 'postgres://m2office_signup:m2office_signup@localhost:3105/m2office');
if (!dbUrl) throw new Error('SIGNUP_DATABASE_URL がありません。起動を中止します。');
if (decodeURIComponent(new URL(dbUrl).username) !== 'm2office_signup') {
  throw new Error('SIGNUP_DATABASE_URL の利用者は m2office_signup にしてください。起動を中止します。');
}
const secret = env['SIGNUP_SECRET']?.trim() || (production ? null : randomBytes(32).toString('base64url'));
if (!secret) throw new Error('SIGNUP_SECRET がありません。起動を中止します。');
const redirectUri = env['SIGNUP_GOOGLE_REDIRECT_URI'] ?? `http://localhost:${port}/v1/signup/auth/callback`;
if (production && auth.login && !redirectUri.startsWith('https://')) {
  throw new Error('本番環境で SIGNUP_GOOGLE_REDIRECT_URI が HTTPS ではありません。起動を中止します。');
}

const store = new SignupStore(createPool(dbUrl, { max: 3, name: 'signup' }));
const app = signupApp({
  store, log,
  config: {
    login: auth.login ? { clientId: auth.login.clientId, clientSecret: auth.login.clientSecret, redirectUri } : null,
    devLogin: auth.devLogin, cookieSecure: auth.cookieSecure, secret,
  },
});

const hostname = listenHost();
serve({ fetch: app.fetch, port, hostname }, (info) => {
  log.info('申し込みの口の待ち受けを開始しました', { host: hostname, port: info.port, google: !!auth.login });
  if (auth.devLogin) log.warn('開発用ログインが有効です（本番では起動を拒否します）');
});
