# 第 24 章 契約・アカウント・鍵の台帳

サーバーを動かすのに要る契約・アカウント・鍵の一覧です。**印刷してから手で書き込みます。** 引き継ぐときは、この章がそのまま引き継ぎの一覧になります。

**鍵・パスワード・合言葉の値は、この手順書に書きません。** 書くのは「どこにあるか」だけです。値は金庫の紙か、パスワードの管理の道具に置きます。

## 1. 契約とアカウント

| 相手 | 何のため | 契約の名義・ログインの名前 | 期限・支払い | 連絡先 |
|---|---|---|---|---|
| Xserver（VPS） | M2Office を動かすサーバー | | | |
| Xserver（ドメイン・DNS） | `m2office.net` | | | |
| Google Cloud（バックアップ用のプロジェクト） | バックアップの置き場 | | | |
| Google Cloud（ログイン・AI 用のプロジェクト） | Google でログインする仕組みと、Gemini の鍵 | | | |
| Google Workspace | 運営者のログイン | | | |
| GitHub | プログラムの置き場 | | | |
| Google Chat か Slack | 警戒の知らせの受け口 | | | |

Let's Encrypt（証明書）と CrowdSec（攻撃元の一覧）は、契約もアカウントも要りません。

- [ ] どのアカウントも 2 段階認証を入れ、予備のコードを紙で保管した
- [ ] ドメインと VPS の自動更新を入れた。**ドメインが切れると、すべての会社が開けなくなる**
- [ ] 支払いのカードの期限を控えた

## 2. 鍵と合言葉

| 鍵・合言葉 | 何に使うか | どこにあるか | なくしたら |
|---|---|---|---|
| **データベースのバックアップの合言葉** | バックアップを開ける | VPS（`/etc/pgbackrest/pgbackrest.conf`）と**紙** | VPS が無事なら書き写す。両方なくすと**二度と開けない** |
| **ファイルのバックアップの合言葉** | 同上 | VPS（`/etc/m2office/backup.env`）と**紙** | 同上 |
| **預かった鍵を開ける鍵**（`M2OFFICE_SECRET_KEY`） | 会社の Google の接続など、預かった鍵を開ける | VPS（`/etc/m2office/m2office.env`）と**紙** | 会社ごとに、Google などをつなぎ直してもらう |
| バックアップ用のサービスアカウントの鍵 | バックアップを送る | VPS（`/etc/pgbackrest/gcs-key.json`） | 作り直す（4.1） |
| Google のログインのシークレット | Google でログインする | VPS（`m2office.env`） | 作り直す（4.3） |
| Gemini の鍵（運営の分） | 体験版などの AI | VPS か、マスター管理画面の「設定」 | 作り直す（4.4） |
| 警戒の知らせの受け口の URL | Google Chat などへ知らせる | VPS（`m2office.env`） | 受け口を作り直す（4.4） |
| データベースの利用者の合言葉 | M2Office がデータベースに入る | VPS（`m2office.env`） | `setup.sh` が作り直す |
| WireGuard の鍵（VPS・端末） | VPN に入る | VPS と、それぞれの端末 | その端末だけ登録し直す（第 12 章 手順 8） |
| SSH の鍵 | VPS に入る | それぞれの人のパソコン | コンソールから入り、新しい公開鍵を登録する |
| VPS の利用者のパスワード | `sudo` で管理者の操作をする | それぞれの人 | コンソールから入って直す |
| 運営者のパスキー | マスター管理画面に入る | それぞれの端末 | 第 1 章・第 10 章 |
| リリースの署名の鍵 | 版に署名する | 署名する人のパソコンと控え | 第 23 章 4 |

## 3. `setup.sh` の答え

新しい VPS で `setup.sh` を走らせるときに答える値です。秘密ではありませんが、VPS をなくすと分からなくなるので、書き込んでおきます。いまの値は次で見られます。

```bash
sudo cat /etc/m2office/setup.conf
```

| 問い | いまの答え |
|---|---|
| 会社のサブドメインの親のドメイン | |
| 証明書の連絡先のメールアドレス | |
| マスター管理画面に入れる Google Workspace のドメイン | |
| WireGuard の網 | |
| WAF の動き（`DetectionOnly` か `On`） | |
| Cloudflare を前に置くか | |
| 通信を止める国 ／ 止めずに通す相手 | |
| 体験版の入口の名前 | |
| 紹介のページの公開前の確認（公開しているなら空） | |
| バックアップのバケットの名前 ／ プロジェクトの ID | （紙にも書く） |
| Google のログインのクライアントの ID | |
| 同時に動かす数（`RUN_LANES` ／ `RUN_LANES_PER_TENANT`。変えたときだけ） | |

**`setup.sh` を走らせ直すと、`m2office.env` はひな形から作り直されます。** 尋ねられる値・同時に動かす数・手で足した行（コミュニティの目録の `M2O_COMMUNITY_CATALOG`、地図の位置を引く道具の `GEOCODER_URL`、前の鍵の `M2OFFICE_SECRET_KEY_OLD` など）は残り、残した行の名前が画面に出ます。残らないのは、ひな形で決めている値を書き換えたもの（`LOG_LEVEL` など）です。

## 4. 入れ替え方

### 4.1 バックアップ用のサービスアカウントの鍵（年に 1 回・漏れた恐れがあるとき）

先に新しい鍵で動くことを確かめ、それから古い鍵を無効にします。漏れた恐れがあるときは、先に古い鍵を無効にします。

```bash
# 管理者のパソコンで
gcloud iam service-accounts keys list --iam-account=m2office-backup@<プロジェクトの ID>.iam.gserviceaccount.com --managed-by=user
gcloud iam service-accounts keys create m2office-backup-key.json --iam-account=m2office-backup@<プロジェクトの ID>.iam.gserviceaccount.com
scp m2office-backup-key.json <自分の名前>@10.66.0.1: && rm m2office-backup-key.json
```

```bash
# VPS で
sudo install -m 640 -o root -g postgres ~/m2office-backup-key.json /etc/pgbackrest/gcs-key.json && rm ~/m2office-backup-key.json
sudo -u postgres pgbackrest --stanza=m2office check
sudo systemctl start m2office-backup && sudo m2office-backup --status
```

取れたら、古い鍵を無効にし、翌日も取れていることを見てから消します。

```bash
gcloud iam service-accounts keys disable <古い鍵の ID> --iam-account=m2office-backup@<プロジェクトの ID>.iam.gserviceaccount.com
gcloud iam service-accounts keys delete <古い鍵の ID> --iam-account=m2office-backup@<プロジェクトの ID>.iam.gserviceaccount.com
```

### 4.2 預かった鍵を開ける鍵（漏れた恐れがあるとき）

1. 新しい鍵を作り、**先に紙に書きます。** 前の鍵の紙も捨てません（入れ替えより前のバックアップは、前の鍵で開くため。1 年は残す）

```bash
openssl rand -base64 32
```

2. `m2office.env` の `M2OFFICE_SECRET_KEY` を新しい鍵にし、前の鍵を `M2OFFICE_SECRET_KEY_OLD=` の行に移します（`#` で始まる行があれば `#` を外す）

```bash
sudoedit /etc/m2office/m2office.env
sudo systemctl restart m2office-api m2office-worker m2office-ops m2office-signup
```

3. 数えてから、預かった鍵を新しい鍵で暗号化し直します。「読めない」が 0 になることを確かめます

```bash
cd / && sudo -u m2office node --env-file=/etc/m2office/m2office.env /opt/m2office/app/scripts/rotate-secrets.mjs --check
cd / && sudo -u m2office node --env-file=/etc/m2office/m2office.env /opt/m2office/app/scripts/rotate-secrets.mjs
```

前の鍵の行は 1 年残します。`setup.sh` を走らせ直しても残ります。1 年たったら、行を消します。

### 4.3 Google のログインのシークレット

1. Google Cloud の「API とサービス › 認証情報」で、M2Office のログイン用の OAuth クライアントに、新しいシークレットを足します
2. VPS で `setup.sh` を走らせ直し、新しいシークレットを貼ります（ほかは Enter）
3. ログインできることを確かめてから、Google Cloud で古いシークレットを無効にします

### 4.4 Gemini の鍵・警戒の知らせの受け口

- **Gemini の鍵**: Google AI Studio で新しい鍵を作り、マスター管理画面の「設定 › AI」に入れます。動くことを確かめてから、古い鍵を消します
- **警戒の知らせの受け口**: Google Chat か Slack で受け口を作り直し、`setup.sh` を走らせ直して貼ります。古い受け口は消します

### 4.5 バックアップの合言葉

**ふだんは変えません。** 変えると、それより前のバックアップを、新しい合言葉では開けなくなります。漏れた恐れがあるときは、運営に相談してから行います。

## 5. 金庫の紙

VPS をなくしたときに、これが無いとデータを戻せません。`setup.sh` の最後に「紙の写しに書き写す社外バックアップの合言葉を、いま画面に出しますか」と聞かれるので、`y` で出して書き写します。

- [ ] データベースのバックアップの合言葉
- [ ] ファイルのバックアップの合言葉
- [ ] 預かった鍵を開ける鍵（`M2OFFICE_SECRET_KEY`）
- [ ] バケットの名前と、プロジェクトの ID
- [ ] 書いた日付と、書いた人

| 守ること | 理由 |
|---|---|
| この手順書の印刷と**別の場所**に置く | 2 つ揃うと、拾った人がバックアップを開けてしまう |
| 写真に撮らない・クラウドに置かない | 漏れたら、お客様のデータが漏れる |
| 書いた後、もう 1 人が読み合わせる | 1 文字違うだけで開かない |

紙の置き場（印刷したら書き込む。詳しい場所は、知ってよい人だけに口頭で伝える）:

| 紙 | 持っている人 | 書いた日 |
|---|---|---|
| 合言葉の紙（正） | | |
| 合言葉の紙（控え） | | |

## 6. VPN とサーバーに入れる人

| 人 | 端末 | 網のアドレス | SSH で入れるか | 足した日 | 外した日 |
|---|---|---|---|---|---|
| （VPS） | — | 10.66.0.1 | — | | — |
| | | 10.66.0. | | | |
| | | 10.66.0. | | | |
| | | 10.66.0. | | | |
| | | 10.66.0. | | | |
