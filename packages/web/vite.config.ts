/**
 * @file 画面の開発サーバーの設定。ポートは 3100 番台、`/v1` は API へ転送する。
 *
 * Host ヘッダーをそのまま渡し、サブドメインでテナントを解決できるようにする。
 * 設定の値（`WEB_HTTPS`・`WEB_PORT`・`API_PORT`・`BASE_DOMAIN`）は、起動したシェルの環境変数を先に、無ければリポジトリ直下の `.env` から読む
 * （API とワーカーと同じ `.env` に書けば効くように）。
 *
 * @see 仕様書 第20.4.1節 ローカル開発環境
 */

import { createReadStream, existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** リポジトリ直下の `.env`（シェルの環境変数が先）。 */
const rootEnv = loadEnv('development', fileURLToPath(new URL('../..', import.meta.url)), '');
const env = (key: string): string | undefined => process.env[key] ?? rootEnv[key];

/**
 * 開発を HTTPS で動かすための証明書（`npm run dev:cert` で作る）。
 *
 * @remarks
 * ブラウザは**安全な文脈（HTTPS か `localhost`）でしかマイクを使わせない**ため、
 * 音声を `<サブドメイン>.lvh.me` で試すには HTTPS が要る（仕様書 第20.4.1節）。
 * `WEB_HTTPS=true` のときだけ使う。証明書が無ければ HTTP のまま動かし、作り方を示す。
 */
function devHttps(): { key: Buffer; cert: Buffer } | undefined {
  if (env('WEB_HTTPS') !== 'true') return undefined;
  const dir = fileURLToPath(new URL('../../.data/certs', import.meta.url));
  const key = `${dir}/dev-key.pem`;
  const cert = `${dir}/dev-cert.pem`;
  if (!existsSync(key) || !existsSync(cert)) {
    console.warn('[web] WEB_HTTPS=true ですが証明書がありません。npm run dev:cert で作ってください。HTTP で起動します。');
    return undefined;
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

/**
 * 画面に埋め込む版（ルートの `package.json`。仕様書 第6.1.1.1節）。
 *
 * @remarks **ビルドのときに決まる。** リリースで版を上げたら、画面を作り直さないと古い版が出たままになる（リリース規定）。
 */
const appVersion = (JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf-8')) as { version: string }).version;

/**
 * pdf.js が読むファイル（日本語の字の表・標準の字体・画像を読む部品・色の表）を、`/assets/pdfjs-<版>/` で配る（仕様書 第31.19.3節）。
 *
 * @remarks 外の配り先（CDN）に頼らない。道に版を入れるので、ほかの `/assets/` と同じく長く取り置いてよい。PDF のスクリプトを動かす部品（QuickJS）は配らない
 */
function pdfjsFiles(): Plugin {
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const base = `assets/pdfjs-${(JSON.parse(readFileSync(join(root, 'package.json'), 'utf-8')) as { version: string }).version}/`;
  const files = new Map(['cmaps', 'standard_fonts', 'wasm', 'iccs'].flatMap((d) => readdirSync(join(root, d))
    .filter((f) => !f.startsWith('quickjs')).map((f) => [`${base}${d}/${f}`, join(root, d, f)] as const)));
  return {
    name: 'pdfjs-files',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = files.get((req.url ?? '').slice(1).split('?')[0]!);
        if (!path) { next(); return; }
        res.setHeader('content-type', path.endsWith('.js') ? 'text/javascript' : path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream');
        createReadStream(path).pipe(res);
      });
    },
    generateBundle() {
      for (const [fileName, path] of files) this.emitFile({ type: 'asset', fileName, source: readFileSync(path) });
    },
  };
}

/**
 * API への転送。**WebSocket も通す**（音声の中継。仕様書 第10.5.5節）。
 * `/v1/ops` はマスター管理画面の API（別のプロセス。仕様書 第23.8.15節）へ送る。より長い道を先に書く。
 */
const apiProxy = {
  '/v1/ops': {
    target: `http://127.0.0.1:${env('OPS_PORT') ?? 3102}`,
    // 運営の API は名前が ops. で始まる要求だけを受けるため、元のホスト名を保つ
    changeOrigin: false,
  },
  // 申し込みの口（別のプロセス。仕様書 第23.3.1節）。名前が signup. で始まる要求だけを受けるため、元のホスト名を保つ
  '/v1/signup': {
    target: `http://127.0.0.1:${env('SIGNUP_PORT') ?? 3103}`,
    changeOrigin: false,
  },
  '/v1': {
    target: `http://127.0.0.1:${env('API_PORT') ?? 3101}`,
    // テナント解決のため、元のホスト名を保つ
    changeOrigin: false,
    // 音声の中継は WebSocket である。これが無いと接続が張れない
    ws: true,
  },
};

/**
 * 画面の開発サーバー設定。
 *
 * ポートは 3100 番台に統一する。
 * `/v1` への要求は API（3101）へ転送し、**Host ヘッダーをそのまま渡す**。
 * これにより `a.lvh.me:3100` で開いたときに A 社のテナントとして解決される
 * （仕様書 第20.4.1節）。
 */
export default defineConfig({
  plugins: [react(), pdfjsFiles()],
  // 画面の版を埋め込む（仕様書 第6.1.1.1節）
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  server: {
    port: Number(env('WEB_PORT') ?? 3100),
    host: true,
    https: devHttps(),
    // 任意のサブドメインで開けるようにする。テナントはホスト名で解決する
    allowedHosts: ['.lvh.me', '.localhost', `.${env('BASE_DOMAIN') ?? 'lvh.me'}`],
    proxy: apiProxy,
  },
  // ビルド結果の確認用。開発サーバーと同じ転送設定を使う
  preview: {
    port: Number(env('WEB_PREVIEW_PORT') ?? 3103),
    host: true,
    https: devHttps(),
    allowedHosts: ['.lvh.me', '.localhost', `.${env('BASE_DOMAIN') ?? 'lvh.me'}`],
    proxy: apiProxy,
  },
});
