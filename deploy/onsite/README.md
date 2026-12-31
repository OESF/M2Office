# ローカルの形の部品（社内の Mac）

会社の中の LAN の 1 台に、その会社だけの M2Office を入れるためのスクリプトと雛形です（仕様書 第8.6.1節〜第8.6.9節、ADR-0077・ADR-0118）。

**入れ方・更新・バックアップと戻し方・ふだんの見守りは、[自社サーバー ガイド](../../docs/self-host/README.md)にあります。** ここには、スクリプトを直す人と、fork して配る人のための補足だけを書きます。手順を変えたら、同じ変更でガイドを直します。

| ファイル | 役目 |
|---|---|
| `setup.sh` | 対話式のセットアップ。何度走らせてもよい |
| `update.sh` | 更新（手でも、launchd の `--auto` でも）。署名を確かめ、失敗したら前の版に戻す |
| `render.mjs` | 答えと雛形から、設定のファイルを作る |
| `keep-env.mjs` | 設定のファイルに手で足した行を、作り直したファイルに写す（クラウドの形と共通） |
| `machine-admin.mjs` | サーバーの管理者の合言葉と確認コードの種を作る（仕様書 第8.6.3節） |
| `m2office.env.template`・`Caddyfile.template`・`launchd/` | 設定・入口・起動の雛形 |
| `logrotate.sh` | サーバーのログのファイルを、週に 1 回入れ替える |

## 置き場所の詳しい一覧

| 道 | 中身 |
|---|---|
| `/Library/M2Office/app/` | GitHub から取ってきたプログラム（技術者の利用者のもの）。`dist-release/` に本番の組み立て |
| `/Library/M2Office/m2office.env` | 環境変数と秘密の値（root と `_m2office` だけが読める） |
| `/Library/M2Office/setup.conf` | 答えの記録（秘密の値は入れない。`update.sh` も読む） |
| `/Library/M2Office/allowed_signers` | 更新のタグの署名を確かめる鍵（入れたときのものに固定する） |
| `/Library/M2Front/` | サーバーに 1 つの共通の入口（Caddy）。M2Office の名前の設定は `sites/m2office.caddy`（DNS の鍵を含むため root だけが読める）。起動のログは `logs/caddy-run.log`。M2Medical と分け合う（`deploy/front/README.md`） |
| `<データの置き場>/` | `postgres/`・`files/`・`logs/`・`caddy/`・`machine/`（`_m2office` のもの）。`logs/` の標準出力のファイルは、週に 1 回（日曜の 3 時 15 分）`jp.m2office.logrotate` が写して空にして 4 世代を残し、入口のアクセスログは Caddy が 28 日分を残す。会社の管理者は「サーバー」で見てダウンロードできる（仕様書 第16.10節） |
| `<バックアップの置き場>/` | 毎晩のバックアップ（`YYYYMMDD-HHMMSS/`）・`status.json`（社内のバックアップの結果）・`offsite.json`（別の置き場のバックアップの結果） |
| `/Library/LaunchDaemons/jp.m2office.*.plist` | 起動の設定（`launchd/` の雛形から作る。api・worker・postgres と、自動の更新の update） |
| `/Library/LaunchDaemons/jp.m2front.caddy.plist` | 共通の入口の起動の設定（`deploy/front/front.sh` が書く） |

## M2Medical と同じサーバーに入れる

取り決めは [deploy/front/README.md](../front/README.md)（仕様書 第8.6.9節）。要点:

- 入口（Caddy）はサーバーに 1 つ。どちらを先に入れても、先に入れた方が共通の入口（`/Library/M2Front`）を作り、後の方は自分の名前の設定を置くだけ。片方を外しても、もう片方は動き続ける。
- 同じ社内の IP に 2 つの名前（例 `office.<会社のドメイン>` と `medical.<会社のドメイン>`）を向ける。両方とも名前の形にする（`ip` の形は 1 つの製品だけのサーバーで使う。`setup.sh` が止める）。
- データベース・置き場・OS の利用者・バックアップと鍵・更新は別々。ローカル AI は 1 つを両方で使う。夜の自動の更新の時刻はずらす。
- M2Office は遠隔の保守を持たない（第 0.492.0 版でなくした）。M2Medical が遠隔の保守を持つときは、M2Medical だけが登録と開け閉めを行う。
- 第 0.318.0 版までの `setup.sh` で入れたサーバーは、走らせ直すと、M2Office の中にあった入口（`jp.m2office.caddy`）を外して共通の入口に移る（証明書は取り直す）。

## 遠隔の保守

M2Office は遠隔の保守の仕組みを持ちません（仕様書 第8.6.4節）。v0.26.0 までの `setup.sh` で遠隔の保守を入れたサーバーは、`setup.sh` を走らせ直すと開け閉めの見回り（`jp.m2office.maintenance`）を外します。Tailscale そのものには触れないので、使わなければ自分で登録を外して削除してください。

## 運営: リリースのタグに署名する

サーバーは、署名のあるタグだけを自動で入れる。運営は SSH の鍵でタグに署名する。鍵は署名だけに使うものを作り、パスフレーズを付ける。秘密の鍵は運営の手元の 1 台だけに置き、控えを 1 つ別の場所に保管する。

```bash
ssh-keygen -t ed25519 -C m2office-release -f ~/.ssh/m2office_release   # 最初の 1 回だけ
git config gpg.format ssh
git config user.signingkey ~/.ssh/m2office_release.pub
git tag -s v1.0.0 -m "Version 1.0.0 — …"
```

鍵をなくしたときと漏れたときは、新しい鍵を作り、各サーバーの `allowed_signers` を手で入れ替える。動いている M2Office とデータには影響しない。

サーバーに入れる `allowed_signers` は、`<鍵の名前> namespaces="git" <公開鍵>` の 1 行（鍵の名前は空白の無い文字。例 `m2office-release`）。運営の公開鍵は [`deploy/allowed_signers`](../allowed_signers) にあり、`setup.sh` の既定になる。fork で自社の版を配る会社は、自社の鍵のファイルを指定する。導入のときに技術者が入れ、`setup.sh` が `/Library/M2Office/allowed_signers` に固定する。

## 試す（開発の Mac で）

雛形を埋めた結果だけを作って確かめられる（サーバーは変えない）。単体テスト（`npm test`）が同じことを行う。

```bash
deploy/onsite/setup.sh --render-only /tmp/m2o-onsite --answers <KEY=値 のファイル>
```

本番の組み立ては、開発のデータベースで次のように動かして確かめられる（開発用ログインのまま）。

```bash
npm run build:release -- --install
cd dist-release && M2O_APP_ROOT=$PWD API_PORT=3201 node --env-file=../.env server/api.js
API_URL=http://localhost:3201 npm run smoke
```
