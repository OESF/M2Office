# 第 21 章 サーバー管理者の仕事

クラウドの形の M2Office のサーバー（VPS）を預かる人が、何を受け持ち、いつ何をするかをまとめた章です。はじめて担当する人は、第 18 章「全体の構成」の次に読んでください。

## 1. 受け持つこと

| 受け持つ | 受け持たない |
|---|---|
| サーバーが動いていることと、データを戻せることを見張る | 会社の業務の中身を見る・直す |
| M2Office と、サーバーの中のソフトを新しくする | 仕様を決める・プログラムを直す（開発） |
| 止まったとき・壊れたときに戻す（第 22 章・第 17 章） | 会社の作成・停止・代理アクセス（運営者の仕事。第 3 章〜第 6 章） |
| 契約・アカウント・鍵の一覧を保つ（第 24 章） | |

**迷ったら、まず止めて、データを守ってから相談します。** この手順書に無いことは、運営に確かめてから行います。

## 2. どこに何があるか

M2Office は 6 つの場所に分かれています。**お客様のデータは GitHub にはありません。** GitHub から戻せるのはプログラムだけで、データは Google Cloud のバックアップから戻します。

| 場所 | 中にあるもの | なくなったら |
|---|---|---|
| VPS（Xserver） | 動いている M2Office、データベース、お客様のファイル、設定と鍵、紹介のページ | 新しい VPS に作り直す（第 22 章 4） |
| Google Cloud Storage（東京） | 暗号化したバックアップ（データベース 14 日分・ファイル 30 日分） | VPS が無事なら、置き場を作り直してすぐ取り直す（第 13 章 手順 9） |
| GitHub | プログラム、仕様書、手順書、セットアップと更新のスクリプト、リリースの版 | 管理者のパソコンか VPS の写しから作り直す（第 23 章 2） |
| Xserver の DNS | `m2office.net` の名前と、VPS の IP アドレスの対応 | 管理画面で入れ直す（第 13 章 手順 1） |
| 金庫の紙 | バックアップを開ける合言葉、預かった鍵を開ける鍵、バケットの名前 | VPS が無事なら、すぐ書き直す（第 24 章 5）。**VPS と紙の両方をなくすと、データは二度と戻せない** |
| 管理者のパソコン | リリースに署名する鍵、紹介のページの原稿、VPS に入る鍵 | 署名の鍵は控えから戻す（第 23 章 4）。ほかは GitHub から取り直すか、作り直す |

## 3. 定めた作業

### 毎日（3 分）

- [ ] マスター管理画面の「稼働状況」のいちばん上が「平常」。注意・警戒があれば、出ている「すること」を行う（第 7 章）
- [ ] 「バックアップ」が「取得完了」で、日時が今日の 2 時台

警戒は、受け口を入れてあれば Google Chat か Slack にも届きます。**サーバーごと止まると、この知らせも届きません。** 1 日に 1 回は画面を開いて確かめます。

### 毎週（10 分）

- [ ] 「セキュリティ」の攻撃と WAF の数が、ふだんと大きく違わない
- [ ] WAF が記録だけの間は、当たった記録を見る（第 13 章 手順 7）
- [ ] 「業務の待ち」の判断が「足りています」（第 7 章 1.0.1）
- [ ] M2Office の新しい版が出ていれば入れる（第 13 章 手順 8）

### 毎月（30 分）

- [ ] Caddy・PostgreSQL・CrowdSec などを上げる（この章の 4）
- [ ] 「データチェック」が「正常」で、日付が今月
- [ ] VPN の端末の一覧に、知らない端末と、担当を外れた人が無い（第 12 章 手順 8）
- [ ] 管理者の作業の記録に、覚えのない操作が無い（`sudo ausearch -k root-commands --start this-month`）
- [ ] Google Cloud の請求が、ふだんと大きく違わない

### 3 か月ごと

- [ ] 使い捨ての VPS に、バックアップから戻す練習をする（第 17 章 7）
- [ ] Node.js と OS のサポートの終わりまで、6 か月以上ある（「稼働環境」）

### 毎年

- [ ] バックアップ用のサービスアカウントの鍵を入れ替える（第 24 章 4.1）
- [ ] ドメイン・VPS の契約の期限と、支払いのカードの期限を確かめる（第 24 章 1）
- [ ] 金庫の紙の合言葉で、バックアップを開けることを確かめる（戻す練習の中で行う）
- [ ] 消したバックアップを、ソフト削除から戻す練習をする（第 17 章 7）
- [ ] 契約・アカウント・鍵の台帳を見直し、この手順書を刷り直す

## 4. ソフトを新しくする

**自動で新しくなるのは、Ubuntu のソフトのセキュリティの修正だけです。** ほかは手で上げます。

| ソフト | 新しくなり方 |
|---|---|
| Ubuntu のソフト（SSH・暗号の部品など）のセキュリティの修正 | 自動（毎朝）。起動し直しが要るときは夜中の 4 時半 |
| Ubuntu のそのほかの更新 | 手で（下の 4.1） |
| PostgreSQL・CrowdSec・バックアップの道具 | 手で（下の 4.1） |
| Caddy（WAF を含む） | 手で（下の 4.2）。`apt` では上がらないように止めてある |
| Node.js | 手で（第 13 章 手順 8.1） |
| M2Office | 手で（第 13 章 手順 8） |

セキュリティの重い修正が出たときは、月の作業を待たずにその日のうちに上げます。

### 4.1 Ubuntu・PostgreSQL・CrowdSec など

PostgreSQL が上がると、数十秒ほどつながらなくなります。**利用の少ない夜に行います。**

1. 何が上がるかを見ます。`postgresql-17-pgvector`（検索の部品）のいちばん左の数字が変わる（例 `0.8.7` → `1.0.0`）ときは、**そのまま上げません。** 開発が確かめるまで `sudo apt-mark hold postgresql-17-pgvector` で止めておき、ほかだけを上げます（止めるのをやめるときは `unhold`）。`libpq5` と `postgresql-common` の番号は、17 と違っていてかまいません

```bash
sudo apt update && apt list --upgradable
```

2. 先にバックアップを取り、取れたことを確かめます

```bash
sudo systemctl start m2office-backup && sudo m2office-backup --status
```

3. 上げます。設定のファイルを入れ替えるかを聞かれたら、**いまのものを残す**（`N`）を選びます

```bash
sudo apt upgrade
```

4. 動いていることを確かめます。すべて `active` ならよく、続けて稼働状況が「平常」に戻ることを見ます

```bash
systemctl is-active postgresql m2office-api m2office-worker m2office-ops m2office-signup caddy crowdsec crowdsec-firewall-bouncer
```

5. 次のファイルがあれば、起動し直しが要ります。夜に `sudo reboot` します

```bash
ls /var/run/reboot-required
```

### 4.2 Caddy

Caddy は WAF を組み込んだ特別なものを使っています。`apt` では上げず、Caddy 自身の命令で上げます（WAF も一緒に入ります）。

```bash
sudo cp -p /usr/bin/caddy /usr/bin/caddy.before
sudo caddy upgrade
caddy list-modules | grep '^http.handlers.waf$'
sudo -u caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
```

3 行目で `http.handlers.waf` が出て、4 行目で `Valid configuration` と出たら、起動し直します。

```bash
sudo systemctl restart caddy && caddy version && curl -fsSI https://m2office.net | head -1
```

どちらかが出ない・起動しないときは、前のものに戻します。

```bash
sudo mv /usr/bin/caddy.before /usr/bin/caddy && sudo systemctl restart caddy
```

**4.1 と 4.2 は、まだ本番で通していません**（2026-12-27）。初めて行うときに確かめて、違ったところを直します。

## 5. よく使う命令

VPS に入ってから打ちます（`ssh <自分の名前>@10.66.0.1`。WireGuard を入れておく）。

| したいこと | 命令 |
|---|---|
| 全部動いているか | `systemctl is-active m2office-api m2office-worker m2office-ops m2office-signup caddy postgresql crowdsec` |
| M2Office を起動し直す | `sudo systemctl restart m2office-api m2office-worker m2office-ops m2office-signup` |
| ワーカーだけを起動し直す | `sudo systemctl restart m2office-worker` |
| 止める ／ 動かす | `sudo systemctl stop …` ／ `sudo systemctl start …`（名前は上と同じ） |
| 直近の記録を見る | `sudo journalctl -u m2office-api --since "30 min ago"`（ワーカーは `m2office-worker`、入口は `caddy`） |
| いま入っている版 | `git -C /opt/m2office/app describe --tags` |
| 新しい版があるか | `sudo /opt/m2office/app/deploy/vps/update.sh --check` |
| バックアップの様子 ／ いま取る | `sudo m2office-backup --status` ／ `sudo systemctl start m2office-backup` |
| ディスクとメモリー | `df -h /` ・ `free -h` |
| VPN の端末 | `sudo wg show` |
| 止めている相手 ／ 外す | `sudo cscli decisions list` ／ `sudo cscli decisions delete --ip <アドレス>` |
| サーバーごと起動し直す | `sudo reboot`（1〜2 分止まる） |

起動し直しても、動いていた業務は続きから動きます。

## 6. 作業するときの決まり

1. **始める前に**、稼働状況が「平常」で、バックアップが今日の日付であることを確かめる
2. 止まる作業は、前もって計画停止として知らせる（第 14 章）
3. SSH・ファイアウォール・VPN を変えるときは、**いまの接続を閉じずに**、別の画面で入れることを確かめる
4. この手順書の命令は、`<…>` を置き換えてから打つ。意味の分からない命令は打たない
5. **お客様のデータベースの中身は、障害の対応に要るときのほかは見ない。** 見たら、理由・時刻・範囲を記録する
6. 鍵・合言葉・パスワードは、チャットやメールに貼らない。作業の記録にも書かない
7. 終わったら、確かめた結果を記録する

### 作業の記録（印刷したら書き込む）

| 日時 | 誰が | したこと | 入っている版 | 結果 |
|---|---|---|---|---|
| | | | | |
| | | | | |
| | | | | |
| | | | | |
| | | | | |
| | | | | |

**「入っている版」は必ず書きます。** 新しいサーバーに戻すとき、同じ版を入れるためです。
