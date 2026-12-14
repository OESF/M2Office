# 12. 見本の案内

見本は、**何を見せるための見本か**で選んでください。どれもリポジトリの中にあり、`npm run ext:try <フォルダ>` で手元の開発サーバーに入れて動かせます（第10章）。

## 12.1 どれから読むか

| 知りたいこと | 読む見本 |
|---|---|
| いちばん小さいクルー | あいさつ |
| 道具を組み合わせた実務の業務 | 週報の下書き |
| 長い文書を、資料を見ながら確かめる | 契約書チェック |
| 本体の業務と同じ動きを、ロールで書く | スライドの作成（見本） |
| 外のサービス（MCP サーバ）につなぐ | リポジトリ調査（DeepWiki） |
| 表で記録を持ち、知らせる（第14章） | 台帳のひな形（7 つ） |
| メールの窓口で社外の人を受ける | 問い合わせの窓口係 |
| 表・決まり・入口・画面・設定をひととおり | 予約の受付（全部入り） |
| 式で書けない計算 | 色の計算 |

## 12.2 公式のクルー（`extensions/`）

運営が作り、管理者ページの「クルー」の「配布元から追加」に「公式」の印で並ぶものです。

| 見本 | 置き場所 | 何を見せるか | 読みどころ |
|---|---|---|---|
| あいさつ | [extensions/hello-world](../../extensions/hello-world/) | いちばん小さいクルー（第2章） | `ROLE.md` の前書き（`name`・`description`・`allowed-tools: ""`・`metadata`）と、`HELP.md`・`evals/hello.json` の最小の形 |
| リポジトリ調査（DeepWiki） | [extensions/deepwiki-research](../../extensions/deepwiki-research/) | コネクタを同梱するクルー（第7章） | `connectors/deepwiki.json` の宣言と、`allowed-tools` の `deepwiki.<道具>` の書き方。接続先に送られるものの説明 |
| スライドの作成（見本） | [extensions/research-slides](../../extensions/research-slides/) | 本体の業務と同じ動きをロールで書く（第4.5節） | 調べもの（`web.research`）からスライドの下書きまでの道具のつなぎ方 |
| 契約書チェック | [extensions/contract-review](../../extensions/contract-review/) | 長い文書を、補助の資料を見ながら確かめる | `reference/` に契約の種類ごとの観点を分け、本文から参照する。`effort` で強い推論を使い、`metadata.m2office-private` で秘書の記憶に入れない |

## 12.3 台帳のひな形（`extensions/templates/`）

秘書に「〇〇を管理したい」と頼んだとき、AI が出発点にするクルーです。管理者は「配布元から追加」の「ひな形」でコピーして入れられます（[一覧と決まり](../../extensions/templates/README.md)）。

| ひな形 | 何を見せるか |
|---|---|
| 機材・備品の貸し出し | 2 つの表の参照（貸し出し → 機材）と、返す予定日が近づいたら知らせる決まり（`rules/due-soon.json`） |
| 来客と電話の受付簿 | 記録が足されたら担当に知らせる決まり（`rules/tell-owner.json`） |
| 修理と持ち込みの受付 | バーコードの項目（スマホのページで読む）と、期限の決まり |
| 研修と資格の記録 | 資格の期限切れが近いものを知らせる決まり（`rules/expiring.json`） |
| 案件ごとのチェックリスト | 親と子の表（案件 → やること） |
| 訪問先の台帳 | 場所の項目（地図に出す）と、訪問の記録 |
| 問い合わせの窓口係 | 表を持たず、メールの窓口（`triggers/inbox.json`、`"external": true`）だけで社外の人を受ける（第5.8.1節） |

## 12.4 開発の見本（`examples/extensions/`）

配布元には並ばず、ファイルにして取り込むか、`ext:try` で試すための見本です。

| 見本 | 置き場所 | 何を見せるか | 読みどころ |
|---|---|---|---|
| 週報の下書き | [examples/extensions/weekly-report](../../examples/extensions/weekly-report/) | 内蔵の道具を組み合わせた実務の業務（第6章） | 予定・メール・ToDo を読む道具を並べ、下書きを作るところで止める。社外には送らない |
| 予約の受付（全部入り） | [examples/extensions/reservation-desk](../../examples/extensions/reservation-desk/) | クルーが持てるものをひととおり（第10.6節） | 表（`tables/`）・決まり（`rules/`）・朝の時刻の入口とフォームの入口（`triggers/`）・箱に入れた週の画面（`views/`）・会社ごとの設定（`settings.json`）・評価のケース |
| 色の計算 | [examples/extensions/color-lab](../../examples/extensions/color-lab/) | 式で書けない計算を、閉じた箱で動かす（第14.7節） | `calc/*.json`（宣言と、答えの分かっている見本）と `calc/*.js`（`calculate(input, data)`）。見本の答えの出どころを書く |

## 12.5 見本を自分のクルーの出発点にする

```bash
npm run ext:new my-crew                 # 小さな形から書き始める（第10.1節）
cp -R examples/extensions/reservation-desk my-desk   # 見本をコピーして書き換える
```

コピーしたときは、`ROLE.md` の `metadata.m2office-id` を自分の ID（逆ドメイン名）に変えてください。同じ ID のままでは、元の見本と区別できません。
