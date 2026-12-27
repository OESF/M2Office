# ローカルの形の導入（Mac mini・Mac Studio）

会社の中の LAN の 1 台に、その会社だけの M2Office を入れる手順です（仕様書 第8.6.1節〜第8.6.9節、ADR-0077）。
**入れて動かすのは、使う方自身か、導入を引き受ける技術者（SIer など）です。** 運営は導入・保守・サポートをせず、このサーバーとつながりません。保守とセキュリティは使う方の責任です（仕様書 第2.1.1節、ADR-0118）。
画面はすべて Web なので、Mac のアプリの形（`.pkg`）にはしません。GitHub のリリースのタグを取ってきて、対話式のスクリプトで入れます。

## 前もって用意するもの

| もの | 内容 |
|---|---|
| Mac | macOS。管理者の利用者でログインできること。ローカル AI を使うなら、メモリーの多い Mac Studio など（Q-159） |
| Homebrew | https://brew.sh の手順で入れておく。Node.js 22・PostgreSQL 17 と pgvector・Caddy・ffmpeg（ナレーション付きスライドを MP4 にまとめる。M2Office には同梱しない）は、セットアップのスクリプトが尋ねてから入れる。前に入れたサーバーは、`setup.sh` を走らせ直すと ffmpeg が入り、`FFMPEG_PATH` が設定のファイルに入る |
| ディスク | データの置き場（RAID など）と、**RAID とは別の**バックアップの置き場（外付けのディスクか社内の別のサーバー。第8.6.5節） |
| 別の置き場のバックアップ | 会社が選んだときだけ。(a) **社内の NAS** で restic の rest-server を足せるが消せない形（`--append-only`）で動かす。NAS の変更できないスナップショットと、NAS から持ち運べるディスクへのコピーを合わせることを勧める（下の「別の置き場のバックアップ」）。(b) **会社が自分で契約した** S3 互換の置き場（Amazon S3・Wasabi・Backblaze B2 など）のバケットと、そのバケットだけを読み書きできるアクセスキー。置き場の側で版の保持（消されても前の版に戻せる設定）を入れておくことを勧める |
| 名前 | 会社のドメインの名前（例 `office.<会社のドメイン>`）。公開の DNS に、サーバーの社内の IP を返す A レコードを書く（第8.6.2節） |
| DNS の鍵 | 公的な証明書を DNS で取るための、DNS の事業者の API の鍵（Cloudflare・Route 53 など。caddy-dns に対応しているもの） |
| Google | 会社の Google Workspace の管理者の協力。会社の OAuth クライアント（「内部」）を作る。後から管理者ページの「接続」でも入れられる |
| ローカル AI | 使うなら、OpenAI 互換の口で動かしておく（例 Ollama の `http://127.0.0.1:11434/v1`）。埋め込みのモデル（768 次元。例 EmbeddingGemma）も入れると、知識の意味の検索に使える |

## 入れる

```bash
sudo mkdir -p /Library/M2Office && sudo chown "$USER" /Library/M2Office
git clone --branch v0.18.0 https://github.com/OESF/M2Office.git /Library/M2Office/app   # リリースのタグ（setup.sh は v0.18.0 から）
/Library/M2Office/app/deploy/onsite/setup.sh
```

- 会社ごとの手直しが要るときは、GitHub で fork し、その fork から取ってくる。
- 取ってくるのは**リリースのタグ**（`v` で始まる版）。開発中の枝は入れない（スクリプトが確かめる）。
- `setup.sh` は `sudo` を付けずに、管理者の利用者で走らせる。要るところだけ `sudo` を使う。

聞かれること:

| 区分 | 尋ねること |
|---|---|
| 会社と名前 | 会社の名前・会社の短い名前（サブドメイン）・Google Workspace のドメイン・最初の管理者のメールアドレス・M2Office を開く名前 |
| 証明書 | 形（`name`: DNS で公的な証明書。標準 ／ `ip`: サーバーの認証局。Google を使わない会社だけ）・DNS の事業者と鍵・連絡先 |
| 置き場 | データの置き場・バックアップの置き場・別の置き場へバックアップを送るか（送るなら置き場。NAS は `rest:https://<NAS>:<ポート>/<道>/` と rest-server の利用者・合言葉・証明書、S3 互換は `s3:https://<口>/<バケット>/<道>` と地域・アクセスキー）・API とデータベースのポート |
| AI | ローカル AI の口とモデル・埋め込みのモデル・Gemini の鍵（外部の AI を使う会社だけ） |
| Google のログイン | 会社の OAuth クライアントの ID とシークレット（後でもよい） |
| 更新 | 署名を確かめる鍵のファイル（`allowed_signers`。既定は運営の公開鍵）・夜に自動で更新するか・時刻 |
| サーバーの管理者 | ID（既定 `machine`）。2 回目からは「作り直しますか」（忘れた・漏れたときだけ「はい」） |

鍵・シークレット・合言葉は、貼っても画面に何も出ません。1 回だけ貼って Enter を押すと、受け取った字数が出ます（`deploy/shared/ask-secret.sh`）。

スクリプトが行うこと: 前提のソフトを入れる → 秘密の値をサーバーの上で作る（運営は知らない）→ 専用の利用者 `_m2office` を作る →
設定のファイルを雛形から作る → データベースを作り pgvector を有効にする → 本番の組み立て → データベースの移行 → 会社と最初の管理者を作る →
launchd で動かし、共通の入口（`/Library/M2Front`。無ければ作る）に M2Office の名前の設定を置く → 動きを確かめる（API・ワーカー・入口と証明書・ローカル AI）→ 残りの作業と、紙の「戻すためのバックアップ」に書く秘密の値を出す。

**サーバーの管理者**（仕様書 第8.6.3節）: インターネットや Google が止まって誰もログインできないときに、サーバーの様子（各部の動き・バックアップ・更新・システムログ）を見るための 1 人。
`https://<名前>/machine` から、ID・合言葉・認証アプリ（Google Authenticator など）の 6 桁の確認コードで入る。業務の画面には入れない。
`setup.sh` が最後に ID・合言葉・確認コードの種（`qrencode` を入れていれば QR）を 1 度だけ出す。**合言葉はどこにも残らない**（`m2office.env` にはバックアップだけ）ので、
会社のサーバーの担当の人に紙で渡し、その場で認証アプリに種を入れてもらう。忘れた・漏れたときは `setup.sh` を走らせ直して作り直す（前のログイン状態はすべて使えなくなる）。
すでに入れたサーバーは、`update.sh` では作られない。次に `setup.sh` を走らせ直したときに作る。

**何度走らせてもよい。** 答えは `setup.conf` に残り、次に走らせたときの既定になる。秘密の値・データベース・会社は作り直さない。
答えを変えたいとき（バックアップの置き場を足す・Google のクライアントを入れるなど）は、走らせ直して変えたところだけを答える。

## 置き場所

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

## 更新

```bash
sudo /Library/M2Office/app/deploy/onsite/update.sh           # いちばん新しいリリースのタグを入れる
sudo /Library/M2Office/app/deploy/onsite/update.sh --check   # 新しいタグがあるかと、その署名だけを見る
sudo /Library/M2Office/app/deploy/onsite/update.sh --tag v0.19.0
```

- タグの**署名を確かめてから**入れる（運営の SSH の署名。`git verify-tag`）。署名の中の番号が、タグの番号と同じことも確かめる。鍵が入っていないサーバーでは、手で `--allow-unsigned` を付けたときだけ入れる。自動の更新は鍵が要る。
- 流れ: バックアップを取る → 止める → タグに切り替えて組み立て直す → データベースの移行 → 動かす → 確かめる。失敗したら前のタグと更新の前のバックアップに戻す。
- 夜の自動の更新は、**1 桁目が同じ版だけ**を入れる。1 桁目が上がった版（`v1.x` に対する `v2.0.0`）は、「サーバー」の「更新」に出て、会社の管理者に知らせが届く。更新情報と `CHANGELOG.md` を読んでから、上のコマンドで手で入れる（リリース規定 第3章）。
- 結果は管理者ページの「サーバー」の「更新」に出る。失敗したら会社の管理者に知らせが届く。会社の管理者は「サーバー」で自動の更新を延ばせる。
- `update.sh` は入口（Caddy）に触れない。`brew upgrade caddy` をすると、Caddy に足した DNS の事業者のつなぎが外れる。そのときは `setup.sh` を走らせ直す（足し直して入口を動かし直す。M2Medical と同じサーバーなら、M2Medical のつなぎも足し直す）。

## 業務を同時に動かす数

既定は、全体で 4 件・1 社で 2 件（仕様書 第9.3節）。「サーバー」の「業務の待ち」に「同時に動かす数を増やす時期です」と出たら、`/Library/M2Office/m2office.env` の `RUN_LANES`（全体）と `RUN_LANES_PER_TENANT`（1 社）を、画面の「すること」の数に直し、ワーカーを起動し直す（`sudo launchctl kickstart -k system/jp.m2office.worker`）。`setup.sh` を走らせ直しても、直した数は残る。

## 制度の見回り

税・社会保険・労務の制度の変更は、M2Office の更新で届きます。更新を待たずに気づきたい会社は、管理者ページの「サーバー」の「制度の見回り」を入れます（初めは切）。
入れると、サーバーから国などのサイト（`*.go.jp`・`www.kyoukaikenpo.or.jp`・`www.lta.go.jp`）へ HTTPS で出ていきます。社内のファイアウォールで外向きの通信を絞っているときは、これらを許してください。読み分けには会社の AI（ローカル AI か、会社の鍵）を使います。

## 別の置き場のバックアップ

- 毎晩のバックアップがうまくいったら、ワーカーがその回を restic で暗号化して別の置き場（社内の NAS か社外の S3 互換の置き場）へ送る。前回と同じ部分は送らない（最初の回だけ量が多い）。毎月 1 回、置き場の中身の一部を読み戻して確かめる。
- 残す数: S3 互換の置き場は社内と同じ（毎日 14 回・毎週 8 回・毎月 12 回）に間引く。**NAS（`rest:`）は足せるが消せない形で受ける前提なので、サーバーは古いバックアップを消さない**（ADR-0120）。
- 暗号化の合言葉は `setup.sh` がサーバーの上で作り、初めてのときに置き場を作る（`restic init`）。最後に「紙の『戻すためのバックアップ』」を出すと答えると、置き場と合言葉が画面に出る。**紙に書き写して会社に渡す。合言葉を失うと、別の置き場のバックアップも、そこからコピーしたディスクも誰にも開けない。** 運営はバックアップない。
- 結果は管理者ページの「サーバー」の「バックアップ」に出る。送れなかったとき・確かめに失敗したときは会社の管理者に知らせが届く。

### NAS を置き場にするとき

サーバーが乗っ取られても NAS のバックアップを消させないため、次の 3 つを合わせる。

| 備え | 行うこと |
|---|---|
| 足せるが消せない受け方 | NAS で restic の rest-server（https://github.com/restic/rest-server 。NAS のコンテナの機能などで動かす）を `--append-only` で動かす。利用者と合言葉（`.htpasswd`）を作り、TLS を有効にする（NAS が自分で作った証明書なら、その証明書のファイルをサーバーに置き、`setup.sh` で答える。`_m2office` が読めるようにする）。`setup.sh` では置き場に `rest:https://<NAS>:<ポート>/<道>/` と答える |
| 変更できないスナップショット | NAS の側で、rest-server の置き場のフォルダのスナップショットを毎日取り、変更・削除できない設定にする（機種の機能による） |
| 持ち出すディスク | NAS の機能で、rest-server の置き場のフォルダを持ち運べるディスク（USB など）へ定期的にコピーする。**2 台を交互に使い、1 台はいつも別の場所に保管する**。中身は restic で暗号化されたままなので、ディスクをなくしても読めない。合言葉の紙は、ディスクと別の場所に保管する |

- 間引くとき（NAS の空きが足りなくなったとき）は、NAS の管理者が NAS の上で、置き場を直接 restic で開いて `restic forget --tag m2office --group-by host,tags --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune` を行う（足せるが消せない形の rest-server を通しては消せない）。
- 持ち出すディスクから別のサーバーに戻す練習を、年に 1〜2 回行うことを勧める。

戻すとき（サーバーをなくしたときなど。新しいサーバーに `setup.sh` で入れたあと、M2Office を止めてから）:

```bash
# S3 互換の置き場から
export RESTIC_REPOSITORY='s3:https://<口>/<バケット>/<道>' AWS_ACCESS_KEY_ID='<アクセスキー>' AWS_SECRET_ACCESS_KEY='<シークレット>'
# NAS から（rest-server）
export RESTIC_REPOSITORY='rest:https://<NAS>:<ポート>/<道>/' RESTIC_REST_USERNAME='<利用者>' RESTIC_REST_PASSWORD='<合言葉>'
# 持ち出したディスクから（コピーした置き場のフォルダをそのまま開く）
export RESTIC_REPOSITORY='/Volumes/<ディスク>/<コピーした置き場のフォルダ>'

read -rs RESTIC_PASSWORD && export RESTIC_PASSWORD     # 紙の「戻すためのバックアップ」の合言葉を打つ
restic snapshots --tag m2office                          # 戻せる回の一覧
restic restore latest --tag m2office --target /tmp/m2o-restore   # db.dump と files/ が戻る
pg_restore --clean --if-exists --no-owner -h 127.0.0.1 -p <データベースのポート> -U m2office -d m2office /tmp/m2o-restore/db.dump
sudo rsync -a /tmp/m2o-restore/files/ <データの置き場>/files/ && sudo chown -R _m2office:_m2office <データの置き場>/files
```

`M2OFFICE_SECRET_KEY`（預かった鍵を暗号化する鍵）も、紙の写しの値に書き換えてから（`/Library/M2Office/m2office.env`。`setup.sh` を走らせ直してもこの値を使い続ける）M2Office を動かし直す。違う鍵のままだと、預かった鍵（Google の接続など）を開けない。社内のバックアップのディスクが残っていれば、そちらから同じ手順（`pg_restore` と `rsync`）で戻せる。

## 暗号の鍵の入れ替え

`M2OFFICE_SECRET_KEY` を入れ替えるとき（漏れた恐れがあるとき・決めた周期。仕様書 第16.11.3節 G-10）は、止めずに次の順で行う。

1. 新しい鍵を作る（`openssl rand -base64 32`）。紙の写しに書く
2. `/Library/M2Office/m2office.env` の `M2OFFICE_SECRET_KEY` を新しい鍵にし、前の鍵を `M2OFFICE_SECRET_KEY_OLD` に移す
3. M2Office を動かし直す（前の鍵でも読めるので、預かった鍵はそのまま使える。サーバーの管理者は入り直しになる）
4. `npm run secrets:rotate -- --check` で数え、`npm run secrets:rotate` で残りを新しい鍵で暗号化し直す（「読めない」が 0 になることを確かめる）

前の鍵は、すぐには外さない。名刺の一斉メールの配信停止のリンクと、入れ替えより前のバックアップ（`pg_restore` で戻すもの）は前の鍵で開くため、少なくとも 1 年は `M2OFFICE_SECRET_KEY_OLD` と紙の写しに残す。

## 遠隔の保守

M2Office は遠隔の保守の仕組みを持ちません（第 0.492.0 版でなくした。仕様書 第8.6.4節）。社外からサーバーに入る必要があるときは、使う方と保守を引き受ける人（SIer など）が、自分たちで道具と手順を決めてください。v0.26.0 までの `setup.sh` で遠隔の保守を入れたサーバーは、`setup.sh` を走らせ直すと開け閉めの見回り（`jp.m2office.maintenance`）を外します。Tailscale そのものには触れないので、使わなければ自分で登録を外して削除してください。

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

## 試す（開発の Macで）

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
