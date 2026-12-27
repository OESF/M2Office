# 第 23 章 GitHub・リリース・紹介のページ

プログラムがどこにあり、どうやって VPS に届くかと、紹介のページ（`m2office.net`）の入れ替え方をまとめた章です。

## 1. GitHub にあるもの・無いもの

| リポジトリ | 公開か | 中身 |
|---|---|---|
| `OESF/M2Office` | 公開 | プログラム、仕様書（`spec/`）、手順書（`docs/`）、データベースの形（`db/migrations/`）、セットアップと更新のスクリプト（`deploy/vps/`）、署名を確かめる公開鍵（`deploy/allowed_signers`） |
| `OESF/M2Office-site` | 非公開 | 紹介のページの原稿と、送るスクリプト |
| `OESF/M2Office-crews` | 公開 | コミュニティのクルー |

**GitHub に無いもの**（GitHub だけでは元に戻せないもの）:

| 無いもの | どこにあるか |
|---|---|
| お客様のデータ（会社・利用者・文書・画像） | VPS と、Google Cloud のバックアップ |
| 鍵・パスワード・合言葉 | VPS の `/etc/m2office/` と、金庫の紙 |
| `setup.sh` で答えた値 | VPS の `/etc/m2office/setup.conf` と、第 24 章 3 の表 |
| リリースに署名する秘密の鍵 | 管理者のパソコンと、その控え |

公開のリポジトリは誰でも読めます。鍵・お客様の名前・本物の IP アドレスを書き込まないでください。

## 2. GitHub が使えないとき・なくなったとき

**GitHub が止まっても、M2Office は動き続けます。** できなくなるのは更新だけです。数時間の障害なら待ちます。

アカウントを失った・リポジトリが消えたときは、写しから作り直します。履歴とリリースの版まで丸ごと残っている写しが、2 か所にあります。

| 写し | 場所 |
|---|---|
| 管理者のパソコン | 開発に使っているフォルダー |
| VPS | `/opt/m2office/app`（入っている版まで） |

1. 新しい GitHub のリポジトリを、空で作ります
2. 写しのあるところから、すべて送ります

```bash
git push <新しいリポジトリの URL> HEAD:refs/heads/main --tags
```

3. VPS が見に行く先を替えます

```bash
git -C /opt/m2office/app remote set-url origin <新しいリポジトリの URL>
```

Issues と Discussions のやり取りは写しに入っていないので、戻せません。

## 3. リリースから VPS に届くまで

| 順 | すること | どこで | 誰が |
|---|---|---|---|
| 1 | 変更を作り、テストを通す | 開発のパソコン | 開発 |
| 2 | GitHub に送り、自動の点検（テスト・セキュリティ）が通るのを確かめる | GitHub | 開発 |
| 3 | 版の番号を決め、更新情報を書く | 開発のパソコン | 開発 |
| 4 | **番号（タグ）に署名する** | 署名の鍵のあるパソコン | 鍵を持つ人 |
| 5 | タグを GitHub に送る | 同上 | 開発 |
| 6 | VPS に入れる | VPS | サーバー管理者（第 13 章 手順 8） |
| 7 | 稼働状況と、主な画面を確かめる | マスター管理画面 | サーバー管理者 |
| 8 | 入れた版を作業の記録に書く | この手順書 | サーバー管理者 |

1〜5 の決まりは、リポジトリの `docs/release-process.md` にあります。サーバー管理者が行うのは 6 からです。

## 4. 署名の鍵

リリースの番号には、決まった人の鍵で署名します。VPS は、公開鍵で署名を確かめ、合わない版を入れません。GitHub のアカウントが乗っ取られて偽の版が置かれても、VPS に入らないようにするためです。

| 鍵 | 置き場 | 人に見せてよいか |
|---|---|---|
| 秘密の鍵（`~/.ssh/m2office_release`） | 署名する人のパソコン 1 台と、控え（USB メモリなど）1 つ | **見せない・送らない** |
| パスフレーズ | 署名する人が覚える。控えは秘密の鍵の控えと**別の場所** | 見せない |
| 公開鍵（`deploy/allowed_signers`） | GitHub と、VPS の `/etc/m2office/allowed_signers` | よい |

署名は v1.0.0 から始めます。VPS に公開鍵を置く手順は第 13 章 手順 8 にあります。

### 署名する

```bash
git tag -s v1.0.0 -m "Version 1.0.0 — <概要>"
```

パスフレーズを聞かれます。**パソコンに覚えさせず、毎回入れます。**

### パソコンが壊れたとき

控えの `m2office_release` を、新しいパソコンの `~/.ssh/` に写し、自分だけが読めるようにします。公開鍵も、秘密の鍵から作り直せます。

```bash
chmod 600 ~/.ssh/m2office_release
ssh-keygen -y -f ~/.ssh/m2office_release > ~/.ssh/m2office_release.pub
git config gpg.format ssh
git config user.signingkey ~/.ssh/m2office_release.pub
```

### 鍵をなくした・漏れたとき

動いている M2Office とデータには影響しません。漏れた恐れがあるときは、その日のうちに行います。

1. 新しい鍵を作ります

```bash
ssh-keygen -t ed25519 -C m2office-release -f ~/.ssh/m2office_release_new
```

2. リポジトリの `deploy/allowed_signers` の行を、新しい公開鍵のものに替えます
3. **VPS の `/etc/m2office/allowed_signers` も、手で同じ行に替えます。** 更新では替わりません（偽の版に書き換えさせないためです）

```bash
sudo nano /etc/m2office/allowed_signers
```

4. 次のリリースから、新しい鍵で署名します

## 5. 紹介のページ

紹介のページは M2Office とは別のもので、GitHub を通らず、管理者のパソコンから VPS へ直接送ります。署名は確かめません。片方を更新しても、もう片方は変わりません。

### 新しくする

WireGuard を入れた状態で、紹介のページのリポジトリ（`M2Office-site`）のフォルダーで行います。送る前の検査が自動で走り、VPS のパスワードを聞かれます。

```bash
scripts/deploy.sh --publish
```

### 1 つ前に戻す

```bash
scripts/deploy.sh --rollback
```

### 新しいパソコン・新しい VPS で送るとき

1. `M2Office-site` を GitHub から取り、部品を入れます

```bash
git clone https://github.com/OESF/M2Office-site.git && cd M2Office-site && npm ci
```

2. 送り先を書いた `.deploy.env` を作ります。GitHub には入れていないので、手で書きます

```
DEPLOY_HOST=10.66.0.1
DEPLOY_USER=<VPS の利用者の名前>
```

3. DNS が新しい VPS を向いてから、`scripts/deploy.sh --publish` で送ります
