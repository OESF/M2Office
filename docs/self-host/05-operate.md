# 第 5 章 ふだんの見守りと、鍵の扱い

## 1. 見るところ

管理者ページの左のメニュー、記録の「**サーバー**」を開き、いちばん上の帯を見ます。

| 帯 | すること |
|---|---|
| 平常 | ほかを見なくて大丈夫です |
| 注意 | 「対応が要るもの」の「すること」を、近いうちに行います |
| 警戒 | すぐに行います。会社の管理者に、お知らせも届いています |

画面の見方は、ヘルプの[サーバーの様子とバックアップ](../help/admin-machine.md)にあります。

## 2. サーバーの管理者

インターネットや Google が止まると、誰もログインできません。そのときにサーバーの様子だけを見るのが「サーバーの管理者」です。

- `https://<決めた名前>/machine` から、ID・合言葉・認証アプリの 6 桁の確認コードで入ります
- 業務の画面には入れません
- 合言葉を忘れたとき・人に知られたときは、`setup.sh` を走らせ直して作り直します。前のログインは、すべて使えなくなります

## 3. 業務を同時に動かす数

「サーバー」の「業務の待ち」に「同時に動かす数を増やす時期です」と出たら、`/Library/M2Office/m2office.env` の 2 つの数を、画面の「すること」の数に直します。

| 名前 | 意味 | 既定 |
|---|---|---|
| `RUN_LANES` | 全体で同時に動かす数 | 4 |
| `RUN_LANES_PER_TENANT` | 1 社で同時に動かす数 | 2 |

直したら、業務を動かす部品を起動し直します。

```bash
sudo launchctl kickstart -k system/jp.m2office.worker
```

「サーバーを大きくする時期です」と出たときは、数を増やしても速くなりません。メモリーの多い Mac への入れ替えを考えます。

## 4. 制度の見回り

税・社会保険・労務の制度の変更は、M2Office の更新で届きます。更新を待たずに気づきたい会社は、「サーバー」の「制度の見回り」を入れます（初めは切）。
入れると、サーバーから国などのサイト（`*.go.jp`・`www.kyoukaikenpo.or.jp`・`www.lta.go.jp`）へ HTTPS で出ていきます。社内から外への通信を絞っているときは、これらを許してください。読み分けには、会社の AI を使います。

### 国の統計を使う

意思決定支援は、国の統計（物価・給料・同業の数など）を材料にできます。使うには、会社で無料のアプリケーション ID を取ります。

1. [政府統計の総合窓口（e-Stat）](https://www.e-stat.go.jp/)で利用者の登録をします
2. ログインして「マイページ」の「API 機能（アプリケーション ID 発行）」を開きます
3. 名称（例「M2Office」）と URL を入れて「発行」を押します。公開していないサーバーでは、e-Stat の案内のとおり `http://test.localhost/` と入れます
4. `setup.sh` をもう一度走らせ、「国の統計（e-Stat）のアプリケーション ID」に貼ります

ID は、ほかの会社に渡したり、借りたりできません。社内から外への通信を絞っているときは、`api.e-stat.go.jp` を許してください。ID が無くても、意思決定支援のほかの機能は使えます。

## 5. 鍵を入れ替える

`M2OFFICE_SECRET_KEY` は、預かった鍵（Google の接続など）を守る鍵です。漏れた恐れがあるときと、会社で決めた時期に、次の順で入れ替えます。止める必要はありません。

1. 新しい鍵を作り、紙に書きます

   ```bash
   openssl rand -base64 32
   ```

2. `/Library/M2Office/m2office.env` の `M2OFFICE_SECRET_KEY` を新しい鍵にし、前の鍵を `M2OFFICE_SECRET_KEY_OLD` に移します
3. M2Office を動かし直します（下の「7. 止める・動かす」）。サーバーの管理者は、入り直しになります
4. 古い鍵のままの値を数えます

   ```bash
   cd /Library/M2Office/app && sudo "$(brew --prefix node@22)/bin/node" --env-file=/Library/M2Office/m2office.env scripts/rotate-secrets.mjs --check
   ```

5. 新しい鍵で暗号化し直します。もう一度 4 を行い、「読めない」が 0 になることを確かめます

   ```bash
   cd /Library/M2Office/app && sudo "$(brew --prefix node@22)/bin/node" --env-file=/Library/M2Office/m2office.env scripts/rotate-secrets.mjs
   ```

前の鍵は、すぐには捨てません。入れ替えより前のバックアップと、送ったメールの配信停止のリンクは、前の鍵で開きます。**少なくとも 1 年は**、`M2OFFICE_SECRET_KEY_OLD` と紙に残してください。

## 6. 社外からサーバーに入る

M2Office は、遠隔で保守する仕組みを持ちません。社外から入る必要があるときは、会社と保守を引き受ける人が、道具と手順を決めてください。
M2Office の画面やデータベースの口を、インターネットに直接開けないでください。

## 7. 止める・動かす

設定を直したあとに動かし直すとき:

```bash
sudo launchctl kickstart -k system/jp.m2office.api
sudo launchctl kickstart -k system/jp.m2office.worker
```

止めるとき（データを戻す前など）:

```bash
sudo launchctl bootout system/jp.m2office.worker
sudo launchctl bootout system/jp.m2office.api
```

止めたものを、また動かすとき:

```bash
sudo launchctl bootstrap system /Library/LaunchDaemons/jp.m2office.api.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/jp.m2office.worker.plist
```

動いているかは、サーバーの上で次を打って確かめます。答えが返れば動いています（ポートを変えたときは、その番号に）。

```bash
curl -fsS http://127.0.0.1:3101/health
```
