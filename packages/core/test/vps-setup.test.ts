/**
 * @file クラウドの形（Xserver の VPS）のセットアップのスクリプトの確かめ（仕様書 第20.4.6節、ADR-0113）。
 *
 * 機械を変えずに確かめられるところ（スクリプトの文法、雛形を埋めた結果）だけを見る。雛形の名前がすべて埋まること、
 * API が機械の中だけで待ち受けること、会社のサブドメインの証明書を API に尋ねてから取ること、運営の画面を WireGuard の網に限ること、
 * Cloudflare を前に置いたときだけ Cloudflare 以外を断り、利用者のアドレスを CF-Connecting-IP から取ることを確かめる。
 * 手元に Caddy があれば、埋めた設定を Caddy が読めることも確かめる（WAF の部品は手元の Caddy に無いので、その行を除いて読む）。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const setup = join(root, 'deploy/vps/setup.sh');

const ANSWERS = {
  BASE_DOMAIN: 'm2office.net', ACME_EMAIL: 'ops@example.jp', OPS_GOOGLE_DOMAIN: 'example.jp,partner.example.co.jp', WG_NETWORK: '10.66.0.0/24', WAF_ENGINE: 'DetectionOnly',
  GEMINI_API_KEY: '', GOOGLE_LOGIN_CLIENT_ID: '', GOOGLE_LOGIN_CLIENT_SECRET: '', M2O_OPS_ALERT_WEBHOOK: 'https://chat.googleapis.com/v1/spaces/AAA/messages?key=k&token=t', SECRET_KEY: 'k'.repeat(64),
  DB_OWNER_PASSWORD: 'owner-pass', DB_APP_PASSWORD: 'app-pass', DB_OPS_PASSWORD: 'ops-pass',
  RELEASE_DIR: '/opt/m2office/app/dist-release', DATA_DIR: '/var/lib/m2office', LOG_DIR: '/var/log/m2office', CADDY_LOG_DIR: '/var/log/caddy',
  SITE_DIR: '/var/www/m2office-site', API_PORT: '3101', OPS_PORT: '3102', SIGNUP_PORT: '3103', DB_SIGNUP_PASSWORD: 'x', SIGNUP_SECRET: 'x', DEMO_SUBDOMAIN: 'demo', ESTAT_APP_ID: 'e0', RUN_LANES: '6', RUN_LANES_PER_TENANT: '',
};

/** 雛形を埋めて、出力先を返す。 */
function render(cloudflare: 'yes' | 'no', locale = 'C', extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'm2o-vps-'));
  const answers = join(dir, 'answers');
  writeFileSync(answers, Object.entries({ ...ANSWERS, CLOUDFLARE_FRONT: cloudflare, ...extra }).map(([k, v]) => `${k}=${v}`).join('\n'));
  execFileSync(setup, ['--render-only', join(dir, 'out'), '--answers', answers], { env: { ...process.env, LANG: locale, LC_ALL: locale } });
  return join(dir, 'out');
}

/** 公開前の確認の答え（見本の bcrypt のハッシュ。形だけ合わせたもの）。 */
const PREVIEW = { SITE_PREVIEW_USER: 'preview', SITE_PREVIEW_HASH: `$2a$14$${'A'.repeat(53)}` };

const caddy = (() => { try { execFileSync('caddy', ['version']); return true; } catch { return false; } })();

test('スクリプトの文法', () => {
  execFileSync('bash', ['-n', setup]);
});

test('PostgreSQL のメモリの割り当ては初めてだけ入れ、手で直した値は残し、起動しなければ外す', () => {
  const body = readFileSync(setup, 'utf8');
  const at = body.indexOf('if sudo test -f "$PG_MEMORY_CONF"; then');
  const block = body.slice(at, body.indexOf('# ---- 8.', at));
  assert.ok(at > 0 && block.indexOf('いまの設定のまま') < block.indexOf('sudo install'));
  assert.match(block, /sudo rm -f "\$PG_MEMORY_CONF"\n\s+sudo systemctl restart postgresql/);
  // 4 GB のサーバーの値は、仕様書と同じ
  const conf = readFileSync(join(root, 'deploy/vps/postgres/m2office-memory.conf'), 'utf8');
  const values = Object.fromEntries([...conf.matchAll(/^(\w+) = (\w+)$/gm)].map((m) => [m[1], m[2]]));
  assert.deepEqual(values, { shared_buffers: '768MB', effective_cache_size: '2GB', work_mem: '8MB', maintenance_work_mem: '128MB' });
});

test('運営者に許すドメイン: 空白を除いて小文字にそろえ、1 つ以上を求め、1 つずつ形を確かめる', () => {
  const body = readFileSync(setup, 'utf8');
  const at = body.indexOf('OPS_GOOGLE_DOMAIN=$(printf');
  assert.ok(at > body.indexOf("ask OPS_GOOGLE_DOMAIN"), '尋ねた後にそろえる');
  assert.match(body, /\[ -n "\$OPS_GOOGLE_DOMAIN" \] \|\| die/);
  assert.match(body, /for d in "\$\{ops_domains\[@\]\}"; do \[\[ "\$d" =~/);
  // そろえる処理だけを取り出して、実際に動かす
  const normalize = body.slice(at, body.indexOf('\n', at)).replace(/^OPS_GOOGLE_DOMAIN=\$\(|\)$/g, '');
  const out = execFileSync('bash', ['-c', `OPS_GOOGLE_DOMAIN=$1; ${normalize}`, '_', ' OPS.example.co.jp , Partner.example.co.jp,, '], { encoding: 'utf8' });
  assert.equal(out, 'ops.example.co.jp,partner.example.co.jp');
});

test('雛形がすべて埋まり、API は機械の中だけで待ち受ける（日本語の言語の設定でも）', () => {
  for (const locale of ['C', 'ja_JP.UTF-8']) {
    const out = render('no', locale);
    const files = ['m2office.env', 'Caddyfile', 'acquis-m2office.yaml', ...readdirSync(join(out, 'systemd')).map((f) => `systemd/${f}`)];
    for (const f of files) assert.ok(!readFileSync(join(out, f), 'utf8').includes('{{'), `${f} に埋まっていない名前がある`);
    const env = readFileSync(join(out, 'm2office.env'), 'utf8');
    assert.match(env, /^M2O_LISTEN_HOST=127\.0\.0\.1$/m);
    assert.match(env, /^M2O_DEPLOYMENT=cloud$/m);
    assert.match(env, /^OPS_DATABASE_URL=postgres:\/\/m2office_ops:ops-pass@127\.0\.0\.1:5432\/m2office$/m);
    assert.match(env, /^GOOGLE_LOGIN_REDIRECT_URI=https:\/\/m2office\.net\/v1\/oauth\/google\/login-callback$/m);
    // 運営者に許すドメインは、提携会社のものもカンマで並べたまま設定に入る（第23.8.9節「提携会社の運営者」）
    assert.match(env, /^OPS_GOOGLE_DOMAIN=example\.jp,partner\.example\.co\.jp$/m);
    // 体験版の入口の名前（第23.3.2節）
    assert.match(env, /^DEMO_SUBDOMAIN=demo$/m);
    // 業務を同時に動かす数は、変えた値が残る。空なら既定（第9.3節）
    assert.match(env, /^RUN_LANES=6$/m);
    assert.match(env, /^RUN_LANES_PER_TENANT=$/m);
    // 国の統計の窓口の ID（第43.20.9節）
    assert.match(env, /^ESTAT_APP_ID=e0$/m);
    // 警戒のときの知らせの受け口（第23.8.7節「警戒のときの知らせ」）。URL の ? と & はそのまま入る
    assert.match(env, /^M2O_OPS_ALERT_WEBHOOK=https:\/\/chat\.googleapis\.com\/v1\/spaces\/AAA\/messages\?key=k&token=t$/m);
    const api = readFileSync(join(out, 'systemd/m2office-api.service'), 'utf8');
    assert.match(api, /--max-old-space-size=768 \/opt\/m2office\/app\/dist-release\/server\/api\.js/);
    assert.match(api, /^ProtectSystem=strict$/m);
  }
});

/**
 * 手で足した行を写す（keep-env.mjs）。尋ねない設定が、走らせ直すたびに消えないため（前の鍵が消えると、預かった鍵を開けなくなる）。
 */
test('走らせ直し: 手で足した行だけを新しい設定に写し、ひな形にある名前・やめた名前・控えは写さない。名前だけを出す', () => {
  const dir = mkdtempSync(join(tmpdir(), 'm2o-keep-'));
  const [before, after] = [join(dir, 'before'), join(dir, 'after')];
  const keep = () => execFileSync(process.execPath, [join(root, 'deploy/onsite/keep-env.mjs'), before, after], { encoding: 'utf8' });
  const fresh = readFileSync(join(render('no'), 'm2office.env'), 'utf8');
  const added = ['M2O_COMMUNITY_CATALOG=https://example.com/a=b?c=1&d=$x', 'M2OFFICE_SECRET_KEY_OLD=old,older'];
  writeFileSync(before, [
    'BASE_DOMAIN=old.example', 'LOG_LEVEL=debug', '# GEOCODER_URL=http://127.0.0.1/none', 'M2O_COMMUNITY_CATALOG=https://example.com/first',
    ...added, 'M2O_HEARTBEAT_TOKEN=x', 'DNS_TOKEN_SAVED=x',
  ].join('\n'));
  writeFileSync(after, fresh);
  assert.equal(keep(), 'M2O_COMMUNITY_CATALOG・M2OFFICE_SECRET_KEY_OLD\n', '値は出さない');
  const once = readFileSync(after, 'utf8');
  assert.ok(once.startsWith(fresh), 'ひな形から作った行は変えない');
  assert.deepEqual(once.slice(fresh.length).split('\n').filter((l) => l && !l.startsWith('#')), added);
  // もう一度走らせても増えない
  writeFileSync(before, once); writeFileSync(after, fresh); keep();
  assert.equal(readFileSync(after, 'utf8'), once);
  // 足した行が無ければ、何も足さない
  writeFileSync(before, fresh); writeFileSync(after, fresh);
  assert.equal(keep(), ''); assert.equal(readFileSync(after, 'utf8'), fresh);
});

test('走らせ直し: 2 つの形の setup.sh は、設定のファイルを替える前に手で足した行を写す。写せなければ替えずに止まる', () => {
  for (const form of ['vps', 'onsite']) {
    const body = readFileSync(join(root, `deploy/${form}/setup.sh`), 'utf8');
    const from = body.indexOf('if sudo test -f "$ENV_FILE"; then'); const to = body.indexOf('sudo install -m 640 -o root', from);
    assert.ok(from > 0 && to > from, form);
    // その段だけを、sudo を素通しにして動かす
    const dir = mkdtempSync(join(tmpdir(), 'm2o-keep-')); mkdirSync(join(dir, 'out'));
    writeFileSync(join(dir, 'm2office.env'), 'A=1\nGEOCODER_URL=http://127.0.0.1:3110/geocode\n'); writeFileSync(join(dir, 'out/m2office.env'), 'A=2\n');
    writeFileSync(join(dir, 'step.sh'), `set -euo pipefail
      sudo() { "$@"; }; info() { echo "$*"; }; die() { echo "$*" >&2; exit 1; }
      work=$1; ENV_FILE=$2; NODE_BIN=$3; SCRIPT_DIR=$4; KEEP_ENV=$4/keep-env.mjs; PATH=$(dirname "$3"):$PATH
      ${body.slice(from, to)}
      echo 替える`);
    const run = (env: string) => spawnSync('/bin/bash', [join(dir, 'step.sh'), dir, env, process.execPath, join(root, 'deploy/onsite')], { encoding: 'utf8', env: { ...process.env, LANG: 'ja_JP.UTF-8', LC_ALL: 'ja_JP.UTF-8' } });
    const ok = run(join(dir, 'm2office.env'));
    assert.equal(ok.stdout, '手で足した行を残しました: GEOCODER_URL\n替える\n', form + ok.stderr);
    assert.match(readFileSync(join(dir, 'out/m2office.env'), 'utf8'), /^A=2\n[^]*\nGEOCODER_URL=http:\/\/127\.0\.0\.1:3110\/geocode\n$/);
    assert.equal(run(join(dir, 'nai')).stdout, '替える\n', '初めてのとき');
    rmSync(join(dir, 'out'), { recursive: true });
    const ng = run(join(dir, 'm2office.env'));
    assert.equal(ng.status, 1); assert.ok(!ng.stdout.includes('替える')); assert.match(ng.stderr, /手で足した設定の行を写せません/);
  }
});

test('入口: 会社のサブドメインは API に尋ねてから証明書を取り、運営の画面は WireGuard の網に限る', () => {
  const file = readFileSync(join(render('no'), 'Caddyfile'), 'utf8');
  assert.match(file, /ask http:\/\/127\.0\.0\.1:3101\/internal\/tls-allowed/);
  assert.match(file, /\(on_demand_cert\) \{\n\ttls \{\n\t\ton_demand/);
  // 決まった名前も初めて開かれたときに取る（ワイルドカードと重なる名前を Caddy が起動のときに取らないため）
  for (const site of ['*.m2office.net', 'ops.m2office.net', 'm2office.net, www.m2office.net']) {
    assert.ok(file.includes(`${site} {\n\timport on_demand_cert\n`), `${site} の証明書は初めて開かれたときに取る`);
  }
  // 断る段は handle で書き、ほかの handle より前に置く（Caddy は respond より handle を先に動かすので、respond では素通りする）
  const ops = file.slice(file.indexOf('ops.m2office.net {'));
  assert.match(ops, /@outside not remote_ip 10\.66\.0\.0\/24\n\thandle @outside \{\n\t\trespond 404/);
  assert.ok(ops.indexOf('handle @outside') < ops.indexOf('handle /v1/ops/*'), '網の外を断る段は、運営の API の段より前');
  assert.match(file, /handle @internal \{\n\t\trespond 404/);
  assert.ok(!/^\s*respond @/m.test(file), 'respond で断る段を書かない');
  // 探り（/.env・*.sql・/wp-admin/ など）は index.html を返す前に 404。会社の画面と運営の画面の段で、ほかの handle より前に置く
  assert.match(file, /\(no_probe\) \{\n\t@probe \{\n\t\tnot path \/v1\/\* \/\.well-known\/\*/);
  for (const site of ['*.m2office.net {', 'ops.m2office.net {']) {
    const body = file.slice(file.indexOf(site));
    assert.ok(body.includes('import no_probe') && body.indexOf('import no_probe') < body.indexOf('\thandle /'), `${site} は探りを先に断る`);
  }
  assert.match(file, /SecRuleEngine DetectionOnly/);
  assert.ok(!file.includes('client_ip_headers'), 'Cloudflare を前に置かないときは、見出しから利用者のアドレスを取らない');
});

test('Cloudflare を前に置くときだけ、Cloudflare 以外を断り、利用者のアドレスを CF-Connecting-IP から取る', () => {
  const off = readFileSync(join(render('no'), 'Caddyfile'), 'utf8');
  const on = readFileSync(join(render('yes'), 'Caddyfile'), 'utf8');
  assert.match(off, /\(cloudflare_only\) \{\n\tvars cloudflare_front no\n\}/);
  assert.match(on, /handle @not_cloudflare \{\n\t\trespond 403/);
  assert.ok(!/^\s*respond @/m.test(on), 'respond で断る段を書かない');
  assert.match(on, /client_ip_headers CF-Connecting-IP/);
});

test('紹介のページ: 公開前の確認の答えがあるときだけ BASIC 認証を掛け、Google からの戻りと問い合わせの受け口には掛けない。無いページは 404.html', () => {
  const site = (file: string) => file.slice(file.indexOf('m2office.net, www.m2office.net {'));
  const off = readFileSync(join(render('no'), 'Caddyfile'), 'utf8');
  assert.ok(!site(off).includes('import site_preview_auth'), '答えが無ければ公開');
  const on = readFileSync(join(render('no', 'C', PREVIEW), 'Caddyfile'), 'utf8');
  assert.ok(on.includes(`\t\tpreview ${PREVIEW.SITE_PREVIEW_HASH}\n`), '利用者の名前とハッシュが入る');
  assert.match(on, /\(site_preview_auth\) \{\n\tbasic_auth bcrypt "M2Office preview" \{[\s\S]*?header X-Robots-Tag "noindex, nofollow"\n\}/);
  const body = site(on);
  const files = body.slice(body.indexOf('\thandle {'));
  assert.ok(files.startsWith('\thandle {\n\t\timport site_preview_auth\n'), '紹介のページのファイルの段だけに掛ける');
  const oauth = body.slice(body.indexOf('handle /v1/oauth/*'), body.indexOf('\thandle {'));
  assert.ok(!oauth.includes('site_preview_auth'), 'Google からの戻りには掛けない');
  // 紹介のページは入力を受けない（問い合わせは GitHub に案内する。第 0.678.0 版で受け口をやめた）
  assert.ok(!body.includes('/api/contact') && !body.includes('4330'), '問い合わせのフォームの受け口を置かない');
  // 他の名前の段には掛けない
  assert.equal(on.split('import site_preview_auth').length, 2);
  assert.match(body, /handle_errors 404 \{\n\t\trewrite \* \/404\.html\n\t\tfile_server \{\n\t\t\tstatus 404/);
  assert.match(body, /@assets path \/_astro\/\*\n\t\theader @assets Cache-Control "public, max-age=31536000, immutable"/);
});

test('ページは使う前に新しいか確かめさせ、名前に印の付くファイルだけ長くキャッシュさせる（付けないと、更新の後も前のページが出続ける）', () => {
  const vps = readFileSync(join(render('no', 'C'), 'Caddyfile'), 'utf8');
  const onsite = readFileSync(new URL('../../../deploy/onsite/Caddyfile.template', import.meta.url), 'utf8');
  // 静的なファイルを出す段（無いページの 404 の段を除く）の数だけ、指定がある。段を足したときに付け忘れると落ちる
  for (const [name, file, count] of [['VPS', vps, 4], ['ローカル', onsite, 1]] as const) {
    const served = file.split(/^\t\tfile_server$/m).length - 1;
    const pages = [...file.matchAll(/^\t\t@pages not path (\S+)\n\t\theader @pages Cache-Control "no-cache"$/gm)].map((m) => m[1]);
    assert.equal(served, count, `${name}: 静的なファイルを出す段の数`);
    assert.equal(pages.length, served, `${name}: どの段にも付ける`);
    for (const path of pages) assert.ok(path === '/assets/*' || path === '/_astro/*', path);
  }
});

test('検索に出さない: 会社・体験版・申し込みの画面だけに見出しを付け、紹介のページと API には付けない', () => {
  const file = readFileSync(join(render('no', 'C'), 'Caddyfile'), 'utf8');
  const site = (name: string) => { const at = file.indexOf(`\n${name} {\n`); assert.ok(at >= 0, name); return file.slice(at, file.indexOf('\n}\n', at)); };
  const mark = '\t\theader X-Robots-Tag "noindex, nofollow"';
  for (const name of ['*.m2office.net', 'signup.m2office.net']) {
    const body = site(name);
    assert.equal(body.split('X-Robots-Tag').length, 2, name);
    assert.ok(body.slice(body.indexOf('\thandle {\n')).includes(mark), `${name}: 画面のファイルを返す段に付ける`);
  }
  assert.ok(!site('m2office.net, www.m2office.net').includes('X-Robots-Tag'), '紹介のページは検索に出す');
});

test('setup.sh: 公開前の確認の名前とハッシュは両方か空で、ハッシュは bcrypt の形に限る。「-」で答えを外せる', () => {
  const body = readFileSync(setup, 'utf8');
  assert.match(body, /\[ "\$reply" = - \] && reply=''/);
  assert.match(body, /SITE_PREVIEW_HASH='%s'\\n/, '答えの控えに残す');
  const at = body.indexOf('[[ "$SITE_PREVIEW_HASH" =~');
  const check = body.slice(at, body.indexOf(' || die', at));
  const ok = (h: string) => { try { execFileSync('bash', ['-c', `SITE_PREVIEW_HASH=$1; ${check}`, '_', h]); return true; } catch { return false; } };
  assert.ok(ok(PREVIEW.SITE_PREVIEW_HASH));
  assert.ok(!ok('my-password'), 'パスワードそのものは断る');
  assert.ok(!ok(`$2a$14$${'A'.repeat(52)}`), '短いハッシュは断る');
});

test('ログ: アクセスのログは毎日入れ替えて 28 日、前のページの URL の問い合わせも残さない。WAF の記録は止めた要求の当たった規則まで・Cookie と中身は残さず 8 日。戻りの道の scope は規則に当てない', () => {
  const file = readFileSync(join(render('no'), 'Caddyfile'), 'utf8');
  assert.match(file, /roll_interval 24h\n\t\t\troll_keep_for 672h/);
  assert.match(file, /request>headers>Referer regexp \\\?\.\*\$ \?\*\*\*/);
  // おすすめの設定（ABIJDEFHZ）を読み込んだ後で、残す部分を基本の情報・締め・当たった規則に絞る（第20.4.6節「ログ」）
  assert.match(file, /Include @coraza\.conf-recommended[\s\S]*SecAuditLogParts AHKZ\n/);
  // 残すのは止めた要求（記録だけの間は止めるはずだった要求）。Coraza は規則に当たっても応答の番号が合わないと残さないので、
  // どの番号にも合わない値にすると何も残らない（第 0.607.1 版。第 0.515.4 版の ^999$ で起きた）。400 は本文を読めなかったとき、413 は大きすぎるとき
  assert.match(file, /SecAuditLogParts AHKZ\n\t+SecAuditLogRelevantStatus "\^\(\?:400\|403\|413\)\$"\n/);
  // Google などからの戻りの道では、相手が返す権限の名前 scope を規則に当てない（userinfo.profile が 930120 に当たった。第 0.607.1 版）
  const exclusion = file.match(/SecRule REQUEST_FILENAME "@rx ([^"]+)" "id:10010,phase:1,pass,nolog,ctl:ruleRemoveTargetByTag=OWASP_CRS;ARGS:scope"/);
  assert.ok(exclusion, '戻りの道で scope を外す規則がある');
  assert.ok(file.indexOf(exclusion[0]) < file.indexOf('Include @owasp_crs/*.conf'), 'OWASP の規則より前に置く');
  const callback = new RegExp(exclusion[1]!);
  for (const p of ['/v1/ops/auth/callback', '/v1/oauth/google/login-callback', '/v1/oauth/google/callback', '/v1/oauth/connection/callback', '/v1/oauth/canva/callback']) assert.ok(callback.test(p), p);
  for (const p of ['/v1/oauth/google/start', '/v1/ops/tenants', '/v1/oauth/google/callback/x', '/v1/me']) assert.ok(!callback.test(p), p);
  const body = readFileSync(setup, 'utf8');
  assert.match(body, /waf-audit\.log \{\\n\\tdaily\\n\\trotate 8\\n\\tmaxage 8/);
  assert.match(body, /\/etc\/logrotate\.d\/m2office-waf/);
});

test('WAF: 変更の保存と削除を通し、ファイルを受ける口だけ本文を見ない（On にしてもふだんの操作を止めない。第 0.773.1 版）', () => {
  const file = readFileSync(join(render('no'), 'Caddyfile'), 'utf8');
  const crs = file.indexOf('Include @owasp_crs/*.conf');
  const methods = file.match(/SecAction "id:10011,phase:1,pass,nolog,t:none,setvar:'tx\.allowed_methods=([A-Z ]+)'"/);
  assert.ok(methods && methods.index! < crs, '許す方法を、OWASP の規則より前に決める');
  assert.deepEqual(methods[1]!.split(' '), ['GET', 'HEAD', 'POST', 'OPTIONS', 'PUT', 'PATCH', 'DELETE']);
  const uploads = file.match(/SecRule REQUEST_FILENAME "@rx ([^"]+)" "id:10012,phase:1,pass,nolog,t:none,ctl:requestBodyAccess=Off,ctl:ruleRemoveById=920420"/);
  assert.ok(uploads && uploads.index! < crs, 'ファイルを受ける口の規則を、OWASP の規則より前に置く');
  const re = new RegExp(uploads[1]!);
  // 中身をそのまま本文で受ける口（読む所のファイルごとの数と、その道）。口を足したら、雛形の 10012 とここに足す
  const raw: Record<string, { reads: number; paths: string[] }> = {
    'accounting.ts': { reads: 1, paths: ['/v1/accounting/accounts/read', '/v1/accounting/opening/read', '/v1/accounting/banks/b1/statement', '/v1/accounting/vouchers'] },
    'columns.ts': { reads: 1, paths: ['/v1/columns/c1/photos'] },
    'expense-entry.ts': { reads: 1, paths: ['/v1/expense-entry/receipts'] },
    'expenses.ts': { reads: 1, paths: ['/v1/expenses/receipts'] },
    'extensions.ts': { reads: 3, paths: ['/v1/admin/extensions/signage/sounds', '/v1/admin/extensions/web-columns/bgm', '/v1/admin/extensions/import'] },
    'files.ts': { reads: 1, paths: ['/v1/files/recordings/r1/parts/12'] },
    'media-studio.ts': { reads: 1, paths: ['/v1/media/m1/versions/v1/solid/2'] },
    'memos.ts': { reads: 1, paths: ['/v1/memos/audio'] },
    'reception.ts': { reads: 1, paths: ['/v1/reception/image'] },
    'signage.ts': { reads: 2, paths: ['/v1/signage/assets', '/v1/signage/assets/a1/thumbnail'] },
  };
  const dir = join(root, 'packages/api/src/routes');
  const found = Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith('.ts'))
    .map((f) => [f, (readFileSync(join(dir, f), 'utf8').match(/c\.req\.(?:arrayBuffer|blob)\(\)|c\.req\.raw\.body/g) ?? []).length] as const)
    .filter(([, n]) => n > 0));
  assert.deepEqual(found, Object.fromEntries(Object.entries(raw).map(([f, v]) => [f, v.reads])), '中身をそのまま受ける口が変わったら、雛形の 10012 を見直す');
  for (const p of Object.values(raw).flatMap((v) => v.paths)) assert.ok(re.test(p), p);
  // フォームの形で大きなファイルを受ける口（チャットの添付と録音・ライブラリ・名刺のまとめ送り）
  for (const p of ['/v1/files', '/v1/library/items', '/v1/cards']) assert.ok(re.test(p), p);
  // JSON・フォーム・XML のほかの種類の本文は読まない（無理にフォームとして読み、小さな画像でも長く計算し続けるため）
  const types = file.match(/SecRule REQUEST_HEADERS:Content-Type "!@rx ([^"]+)" "id:10013,phase:1,pass,nolog,t:none,t:lowercase,ctl:requestBodyAccess=Off"/);
  assert.ok(types && types.index! < crs, '読む種類を、OWASP の規則より前に決める');
  const read = new RegExp(types[1]!);
  for (const t of ['application/json', 'application/json; charset=utf-8', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/cloudevents+json', 'text/xml', 'application/soap+xml']) assert.ok(read.test(t), t);
  for (const t of ['image/jpeg', 'application/pdf', 'application/octet-stream', 'text/plain', 'application/jsonx']) assert.ok(!read.test(t), t);
  assert.match(file, /SecRule REQUEST_FILENAME "@rx \^\/v1\/hooks\/calls\/" "id:10014,phase:1,pass,nolog,t:none,ctl:ruleRemoveById=920420"/);
  // ほかの口の本文は見続ける
  for (const p of ['/v1/secretary/chat', '/v1/signup/apply', '/v1/public/forms/k1', '/v1/ops/tenants', '/v1/files/f1', '/v1/cards/import', '/v1/admin/extensions', '/v1/files/../secretary/chat']) assert.ok(!re.test(p), p);
});

test('手元に Caddy があれば、埋めた設定を読める（WAF の行を除く）', { skip: !caddy && 'Caddy が無い' }, () => {
  for (const [cf, extra] of [['no', {}], ['yes', {}], ['no', PREVIEW]] as const) {
    const out = render(cf, 'C', extra);
    const file = join(out, 'Caddyfile.nowaf');
    writeFileSync(file, readFileSync(join(out, 'Caddyfile'), 'utf8').split('\n').filter((l) => !/order coraza_waf first|import waf/.test(l)).join('\n'));
    execFileSync('caddy', ['adapt', '--config', file, '--adapter', 'caddyfile'], { stdio: 'pipe' });
  }
});

test('更新（update.sh）: 文法が通り、控えを取ってから止め、署名の無いタグは --allow-unsigned のときだけ入れる', () => {
  const update = join(root, 'deploy/vps/update.sh');
  execFileSync('bash', ['-n', update]);
  const body = readFileSync(update, 'utf8');
  assert.ok(body.indexOf('pg_dump') < body.indexOf('\nstop_app\n'), '控えを取る前に止めない');
  assert.match(body, /elif \[ "\$ALLOW_UNSIGNED" = 0 \]; then\n\s+log '署名を確かめる鍵が入っていません/);
  assert.match(body, /healthy \|\| rollback/);
  // 控えのための umask 077 を、組み立ての前に戻す（戻さないと m2office がプログラムを読めない）
  const dumpAt = body.indexOf('umask 077');
  assert.ok(dumpAt > 0 && body.indexOf('umask 022', dumpAt) > dumpAt && body.indexOf('umask 022', dumpAt) < body.indexOf('\nstop_app\n'), 'umask を戻してから止めて組み立てる');
  assert.match(body, /as_owner bash -c 'umask 022 && cd "\$1" && git checkout/);
  assert.match(body, /as_owner chmod -R go\+rX "\$REPO_DIR"/);
  assert.match(body, /PGPASSWORD="\$OWNER_PASS" "\$PG_BIN\/pg_dump"/, 'パスワードを命令の引数に出さない');
});

test('国で通信を止める: 止める国の範囲だけを取り出し、表を作る。壊れた一覧・半分より少ない一覧は使わない（第20.4.6節「国で通信を止める」）', () => {
  const geo = join(root, 'deploy/vps/geo/m2office-geo-update.sh');
  execFileSync('bash', ['-n', geo]);
  const dir = mkdtempSync(join(tmpdir(), 'm2o-geo-'));
  const rir = join(dir, 'rir');
  execFileSync('mkdir', ['-p', rir]);
  // 割り当ての一覧の見本（数が 2 の累乗でない IPv4・IPv6・ほかの国・予約・要約の行）
  const lines = [
    '2|apnic|20261029|5|19830613|20261028|+1000',
    'apnic|*|ipv4|*|3|summary',
    'apnic|CN|ipv4|1.0.1.0|256|20110414|allocated|A1',
    'apnic|CN|ipv4|1.0.8.0|768|20110414|allocated|A2',
    'apnic|KP|ipv4|175.45.176.0|1024|20100120|assigned|A3',
    'apnic|JP|ipv4|1.0.16.0|4096|20110412|allocated|A4',
    'apnic|CN|ipv6|2001:250::|32|20000426|allocated|A5',
    'apnic|CN|ipv4|1.2.3.0|256|20110414|reserved|A6',
    'apnic|CN|asn|4134|1|20020501|allocated|A7',
  ];
  writeFileSync(join(rir, 'delegated-apnic-extended-latest'), `${lines.join('\n')}\n`);
  for (const n of ['ripencc', 'arin', 'lacnic', 'afrinic']) writeFileSync(join(rir, `delegated-${n}-extended-latest`), `2|${n}|20261029|1\n${n}|RU|ipv4|5.8.0.0|512|20110101|allocated|R1\n`);
  const conf = join(dir, 'geo.conf');
  const run = (countries: string, allow = '', from = rir) => {
    writeFileSync(conf, `BLOCK_COUNTRIES='${countries}'\nGEO_ALLOW='${allow}'\n`);
    const out = join(dir, 'geo.nft');
    const r = execFileSync('bash', [geo, '--from-dir', from, '--render', out], { env: { ...process.env, M2O_GEO_CONF: conf, M2O_GEO_DIR: join(dir, 'state') }, encoding: 'utf8' });
    return { line: r.trim(), nft: readFileSync(out, 'utf8') };
  };
  const { line, nft } = run('cn, ru,kp');
  assert.equal(line, 'CN,RU,KP 7 1', '小文字と空白をそろえ、IPv4 は 4 つの一覧の RU を含めて 7、IPv6 は 1');
  assert.match(nft, /1\.0\.8\.0-1\.0\.10\.255/, '768 個（2 の累乗でない）は始まりと終わりの範囲にする');
  assert.match(nft, /175\.45\.176\.0-175\.45\.179\.255/);
  assert.match(nft, /2001:250::\/32/);
  assert.ok(!nft.includes('1.0.16.0') && !nft.includes('1.2.3.0'), 'ほかの国と予約の範囲は入れない');
  // 入れ替えは 1 回の処理（空の表を足して消してから作る）。機械の中と WireGuard の網は見ない。出ていく通信はすぐ失敗させる
  assert.ok(nft.startsWith('table inet m2office_geo\ndelete table inet m2office_geo\ntable inet m2office_geo {'));
  assert.match(nft, /chain input \{\n\s+type filter hook input priority -10; policy accept;\n\s+iif "lo" accept\n\s+iifname "wg0" accept/);
  assert.match(nft, /ip daddr @block4 counter name "out_blocked" reject with icmpx admin-prohibited/);
  assert.match(run('CN', '1.0.1.5,2001:250::1').nft, /set allow4 \{[^}]*elements = \{ 1\.0\.1\.5 \}/);
  assert.equal(run('none').nft, '', 'none なら表を作らない');
  assert.throws(() => run('CHN'), '国は 2 文字');
  assert.throws(() => run('CN', 'example.com'), '通す相手はアドレスか範囲');
  // 同じ国で、範囲が前の半分より少ない一覧は使わない（国を変えたときは比べない）
  execFileSync('mkdir', ['-p', join(dir, 'state')]);
  writeFileSync(join(dir, 'state', 'countries'), 'CN\n');
  writeFileSync(join(dir, 'state', 'count'), '100（IPv4 90・IPv6 10）\n');
  assert.throws(() => run('CN'), '前 100・今回 3');
  assert.equal(run('CN,KP').line, 'CN,KP 3 1', '国を変えたときは比べない');
  writeFileSync(join(dir, 'state', 'count'), '4\n');
  // 検査の値が合わない一覧は使わない
  writeFileSync(join(rir, 'delegated-apnic-extended-latest.md5'), 'MD5 (delegated-apnic-extended-latest) = 00000000000000000000000000000000\n');
  assert.throws(() => run('CN'));
});

test('社外の控え（第20.4.6節「控え」）: 台本の文法。送れないときは送る設定を外して戻し、合言葉は初めてだけ作る。更新の前に戻す点を記録する', () => {
  const backup = join(root, 'deploy/vps/backup/m2office-backup.sh');
  execFileSync('bash', ['-n', backup]);
  const body = readFileSync(setup, 'utf8');
  assert.match(body, /repo1-type=gcs/);
  assert.match(body, /repo1-cipher-type=aes-256-cbc/);
  assert.match(body, /RESTIC_REPOSITORY=gs:%s:\/restic/);
  // 送れないまま archive_mode を残すと、変更の記録がたまってディスクを埋める
  assert.match(body, /stanza-create[\s\S]*check[\s\S]*else\n\s+sudo rm -f "\$PG_ARCHIVE_CONF"/);
  // 鍵は postgres が入れる場所に置く（/etc/m2office は 750 で M2Office の利用者のものなので、postgres は中を読めない）。失敗の理由は pgBackRest の言葉で出す
  assert.match(body, /^GCS_KEY=\/etc\/pgbackrest\/gcs-key\.json$/m);
  assert.match(body, /pgbr_why=[^\n]*ERROR/);
  assert.match(body, /RESTIC_PASS=\$\(backup_secret RESTIC_PASSWORD "\$BACKUP_ENV"\); \[ -n "\$RESTIC_PASS" \] \|\| RESTIC_PASS=/);
  const update = readFileSync(join(root, 'deploy/vps/update.sh'), 'utf8');
  assert.ok(update.indexOf('pg_create_restore_point') > update.indexOf('pg_dump') && update.indexOf('pg_create_restore_point') < update.indexOf('stop_app\nlog'), '控えの後、止める前');
  const b = readFileSync(backup, 'utf8');
  assert.match(b, /--type=full backup/);
  assert.match(b, /--keep-daily 30/);
  assert.doesNotMatch(b, /echo .*\$RESTIC_PASSWORD/);
  const timer = readFileSync(join(root, 'deploy/vps/backup/m2office-backup.timer'), 'utf8');
  assert.match(timer, /OnCalendar=\*-\*-\* 02:00:00 Asia\/Tokyo/);
});

test('入口の守りと VPN の様子（第23.8.7節「ネットワークの様子」）: 数だけを集め、鍵と相手のアドレスは捨てる。setup.sh が 5 分ごとの timer を入れる', async () => {
  const edge = await import(join(root, 'deploy/vps/edge/m2office-edge-status.mjs')) as {
    confValue(text: string, key: string): string | null;
    countDecisions(json: string): { local: number; shared: number };
    nftPackets(text: string): number | null;
    summarizeWaf(text: string, now: number): { hits24h: number; hits7d: number; kinds24h: { key: string; count: number }[] };
    summarizeAlerts(alerts: unknown[], now: number): { alerts24h: number; alerts7d: number; scenarios24h: { key: string; count: number }[]; countries24h: { key: string; count: number }[] };
    geoDelta24h(history: { at: string; inBlocked: number | null; outBlocked: number | null }[], current: { inBlocked: number | null; outBlocked: number | null }, now: number): { in24h: number | null; out24h: number | null };
    summarizeTrend(input: { alerts: number[] | null; waf: number[] | null; geo: { at: string; inBlocked: number | null; outBlocked: number | null }[] | null }, now: number): { hours: { at: string; alerts: number | null; waf: number | null; geoIn: number | null; geoOut: number | null }[]; days: { at: string; alerts: number | null; waf: number | null; geoIn: number | null; geoOut: number | null }[] };
    alertTimes(alerts: unknown[]): number[];
    wafTimes(text: string): number[];
    wgPeers(dump: string): { address: string; lastHandshake: string | null }[];
    collect(now: number, run: (cmd: string, args: string[]) => string): { crowdsec: unknown; vpn: { peers: unknown[] } | null; errors: string[] };
  };
  assert.equal(edge.confValue("WAF_ENGINE='DetectionOnly'\nBASE_DOMAIN='m2office.net'\n", 'WAF_ENGINE'), 'DetectionOnly');
  assert.deepEqual(edge.countDecisions(JSON.stringify([
    { decisions: [{ origin: 'crowdsec', value: '192.0.2.1' }, { origin: 'cscli' }] },
    { decisions: [{ origin: 'CAPI' }, { origin: 'lists' }, { origin: 'CAPI' }] },
  ])), { local: 2, shared: 3 });
  assert.deepEqual(edge.countDecisions('null'), { local: 0, shared: 0 });
  assert.equal(edge.nftPackets('table inet m2office_geo {\n\tcounter in_blocked {\n\t\tpackets 87 bytes 4520\n\t}\n}'), 87);
  const now = Date.parse('2026-11-03T12:00:00Z');
  const waf = [
    JSON.stringify({ transaction: { unix_timestamp: (now - 3_600_000) * 1e6, request: { uri: '/secret?x' } }, messages: [{ data: { id: 942100, tags: ['application-multi', 'attack-sqli', 'OWASP_CRS'] } }] }),
    JSON.stringify({ transaction: { unix_timestamp: (now - 7_200_000) * 1e6 }, messages: [{ data: { id: 949110, tags: ['anomaly-evaluation'] } }] }),
    JSON.stringify({ transaction: { timestamp: new Date(now - 2 * 86_400_000).toISOString() }, messages: [{ data: { id: 930120, tags: ['attack-lfi'] } }] }),
    JSON.stringify({ transaction: { timestamp: new Date(now - 8 * 86_400_000).toISOString() }, messages: [{ data: { id: 930120, tags: ['attack-lfi'] } }] }),
    // 規則に当たらず、応答が 401 だったので残った行（第 0.515.4 版より前の記録）。数えない
    JSON.stringify({ transaction: { unix_timestamp: (now - 3_600_000) * 1e6, request: { method: 'GET', uri: '/v1/ops/server' }, response: { status: 401 } }, messages: [] }),
    JSON.stringify({ transaction: { unix_timestamp: (now - 3_600_000) * 1e6, request: { method: 'GET', uri: '/v1/ops/runtime' } } }),
    '{"transaction": 途中で切れた行',
  ].join('\n');
  const w = edge.summarizeWaf(waf, now);
  assert.deepEqual([w.hits24h, w.hits7d], [2, 3]);
  assert.deepEqual(w.kinds24h, [{ key: '', count: 1 }, { key: 'attack-sqli', count: 1 }]);
  assert.ok(!JSON.stringify(w).includes('/secret'), '要求の中身は残さない');
  // 攻撃: 分け合う一覧の取り込みは数えず、国と見張りの名前だけを残す（相手のアドレスは捨てる）
  const iso = (ms: number) => new Date(now - ms).toISOString();
  const a = edge.summarizeAlerts([
    { scenario: 'crowdsecurity/http-probing', created_at: iso(3_600_000), source: { cn: 'us', ip: '192.0.2.9' } },
    { scenario: 'crowdsecurity/http-probing', created_at: iso(7_200_000), source: { cn: 'NL' } },
    { scenario: 'crowdsecurity/http-sensitive-files', created_at: iso(10_800_000), source: {} },
    { scenario: 'crowdsecurity/ssh-bf', created_at: iso(3 * 86_400_000), source: { cn: 'US' } },
    { scenario: 'update : +15868/-0 IPs', created_at: iso(60_000), source: { scope: 'lists:crowdsec' } },
  ], now);
  assert.deepEqual([a.alerts24h, a.alerts7d], [3, 4]);
  assert.deepEqual(a.scenarios24h, [{ key: 'crowdsecurity/http-probing', count: 2 }, { key: 'crowdsecurity/http-sensitive-files', count: 1 }]);
  assert.deepEqual(a.countries24h, [{ key: '', count: 1 }, { key: 'NL', count: 1 }, { key: 'US', count: 1 }]);
  assert.ok(!JSON.stringify(a).includes('192.0.2.9'), '相手のアドレスは残さない');
  // 国の遮断: 24 時間分の前の値との差。表を入れ直して数が戻ったら、戻った後の数を足す
  const h = [
    { at: iso(25 * 3_600_000), inBlocked: 1, outBlocked: 0 },
    { at: iso(23 * 3_600_000), inBlocked: 10, outBlocked: 0 },
    { at: iso(12 * 3_600_000), inBlocked: 30, outBlocked: 0 },
    { at: iso(6 * 3_600_000), inBlocked: 5, outBlocked: 2 },
  ];
  assert.deepEqual(edge.geoDelta24h(h, { inBlocked: 9, outBlocked: 2 }, now), { in24h: 20 + 5 + 4, out24h: 2 });
  assert.deepEqual(edge.geoDelta24h([], { inBlocked: 9, outBlocked: null }, now), { in24h: 0, out24h: null });
  // 推移（第23.8.7節「セキュリティの推移」）: 24 時間は時の始まりから 1 時間ごと、7 日は日本時間の 0 時から 1 日ごと。読めなかった材料は null
  const tr = edge.summarizeTrend({
    alerts: edge.alertTimes([{ scenario: 'crowdsecurity/http-probing', created_at: iso(30 * 60_000) }, { scenario: 'update : +1/-0 IPs', created_at: iso(60_000) }, { scenario: 'crowdsecurity/ssh-bf', created_at: iso(3 * 86_400_000) }]),
    waf: edge.wafTimes(waf),
    geo: [...h, { at: iso(0), inBlocked: 9, outBlocked: 2 }],
  }, now);
  assert.equal(tr.hours.length, 24);
  assert.equal(tr.days.length, 7);
  assert.equal(tr.hours[23]!.at, '2026-11-03T12:00:00.000Z', 'いちばん新しい区切りは、いまの時の始まり');
  assert.equal(tr.days[6]!.at, '2026-11-02T15:00:00.000Z', 'いちばん新しい日は、日本時間の今日の 0 時');
  assert.equal(tr.hours.reduce((n, p) => n + (p.alerts ?? 0), 0), 1, '分け合う一覧の取り込みは数えない');
  assert.equal(tr.hours.find((p) => p.at === '2026-11-03T11:00:00.000Z')?.waf, 1);
  assert.equal(tr.days.reduce((n, p) => n + (p.alerts ?? 0), 0), 2);
  assert.equal(tr.days.reduce((n, p) => n + (p.geoIn ?? 0), 0), 9 + 20 + 5 + 4, '7 日の区切りでは 25 時間前からの差も入る');
  assert.equal(tr.hours.reduce((n, p) => n + (p.geoOut ?? 0), 0), 2);
  const none = edge.summarizeTrend({ alerts: null, waf: [], geo: null }, now);
  assert.deepEqual([none.hours[0]!.alerts, none.hours[0]!.waf, none.hours[0]!.geoIn], [null, 0, null]);
  const dump = 'PRIVKEY\tPUBKEY\t51820\toff\nPEERKEY1\t(none)\t203.0.113.5:61000\t10.66.0.2/32\t1762171000\t100\t200\t25\nPEERKEY2\t(none)\t(none)\t10.66.0.3/32\t0\t0\t0\toff\n';
  const peers = edge.wgPeers(dump);
  assert.deepEqual(peers, [{ address: '10.66.0.2', lastHandshake: new Date(1762171000 * 1000).toISOString() }, { address: '10.66.0.3', lastHandshake: null }]);
  assert.ok(!JSON.stringify(peers).includes('PEERKEY') && !JSON.stringify(peers).includes('203.0.113.5'), '鍵と相手の場所は残さない');
  // 命令が失敗した部分は null にし、理由を残して、ほかの部分は集める
  const r = edge.collect(now, (cmd) => { if (cmd === 'cscli') throw new Error('cscli: command not found'); if (cmd === 'wg') return dump; return ''; });
  assert.equal(r.crowdsec, null);
  assert.equal(r.vpn?.peers.length, 2);
  assert.ok(r.errors.some((e) => e.startsWith('CrowdSec:')));

  const body = readFileSync(setup, 'utf8');
  assert.match(body, /install -m 644 "\$SCRIPT_DIR\/edge\/m2office-edge-status\.mjs" \/usr\/local\/lib\/m2office\/m2office-edge-status\.mjs/);
  assert.match(body, /enable --now m2office-edge-status\.timer/);
  assert.match(readFileSync(join(root, 'deploy/vps/edge/m2office-edge-status.timer'), 'utf8'), /^OnUnitActiveSec=5min$/m);
  assert.match(readFileSync(join(root, 'deploy/vps/edge/m2office-edge-status.service'), 'utf8'), /^ExecStart=\/usr\/bin\/node \/usr\/local\/lib\/m2office\/m2office-edge-status\.mjs$/m);
});
