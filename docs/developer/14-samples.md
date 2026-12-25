# 14. 見本の案内

見本は、**何を見せるための見本か**で選んでください。どれもリポジトリの中にあり、`npm run ext:try <フォルダ>` で手元の開発サーバーに入れて動かせます（第11章）。

## 14.1 どれから読むか

| 知りたいこと | 読む見本 |
|---|---|
| いちばん小さいクルー | あいさつ |
| 道具を組み合わせた実務の業務 | 週報の下書き |
| 長い文書を、資料を見ながら確かめる | 契約書チェック |
| 本体の業務と同じ動きを、ロールで書く | ロールの見本（スライドの作成） |
| 外のサービス（MCP サーバ）につなぐ | リポジトリ調査（DeepWiki） |
| 表で記録を持ち、知らせる（第9章） | 台帳のひな形（7 つ） |
| メールの窓口で社外の人を受ける | 問い合わせの窓口係 |
| 表・決まり・入口・画面・設定をひととおり | 予約の受付（全部入り） |
| 式で書けない計算 | 色の計算 |
| 時刻・メール・Chat・フォーム・外からの呼び出しの入口を 1 つずつ | 入口の見本（5 つ） |
| 業種の業務を、表・決まり・画面でひととおり | 法律事務所の案件・クラフトの注文・教室の出欠 |
| 自分で MCP サーバを作ってつなぐ | 部品の在庫と、見本の MCP サーバ |
| 公開されているスキルをロールに移す | 議事録の作成（移す前と後） |

## 14.2 公式のクルー（`extensions/`）

運営が作り、管理者ページの「クルー」の「配布元から追加」に「公式」の印で並ぶものです。

| 見本 | 置き場所 | 何を見せるか | 読みどころ |
|---|---|---|---|
| あいさつ | [extensions/hello-world](../../extensions/hello-world/) | いちばん小さいクルー（第3章） | `ROLE.md` の前書き（`name`・`description`・`allowed-tools: ""`・`metadata`）と、`HELP.md`・`evals/hello.json` の最小の形 |
| リポジトリ調査（DeepWiki） | [extensions/deepwiki-research](../../extensions/deepwiki-research/) | コネクタを同梱するクルー（第10章） | `connectors/deepwiki.json` の宣言と、`allowed-tools` の `deepwiki.<道具>` の書き方。接続先に送られるものの説明 |
| ロールの見本（スライドの作成） | [extensions/research-slides](../../extensions/research-slides/) | 本体の業務と同じ動きをロールで書く（第6.5節） | 調べもの（`web.research`）からスライドの下書きまでの道具のつなぎ方 |
| 契約書チェック | [extensions/contract-review](../../extensions/contract-review/) | 長い文書を、補助の資料を見ながら確かめる | `reference/` に契約の種類ごとの観点を分け、本文から参照する。`effort` で強い推論を使い、`metadata.m2office-private` で秘書の記憶に入れない |

## 14.3 台帳のひな形（`extensions/templates/`）

秘書に「〇〇を管理したい」と頼んだとき、AI が出発点にするクルーです。管理者は「配布元から追加」の「ひな形」でコピーして入れられます（[一覧と決まり](../../extensions/templates/README.md)）。
ひな形を 1 つずつ開いて、ファイルの全文・AI が受け取るもの・入れたときのデータ・改造の例を解説したものが、[クルー開発ガイド](../crew-guide/README.md)です。

| ひな形 | 何を見せるか |
|---|---|
| 機材・備品の貸し出し | 2 つの表の参照（貸し出し → 機材）と、返す予定日が近づいたら知らせる決まり（`rules/due-soon.json`） |
| 来客と電話の受付簿 | 記録が足されたら担当に知らせる決まり（`rules/tell-owner.json`。会社の有無で 2 つに分ける）と、足したときの日時を入れる決まり（`rules/stamp-time.json`） |
| 修理と持ち込みの受付 | バーコードの項目（スマホのページで読む）と、期限の決まり（`rules/due-soon.json`）と、状態が変わったら渡した日を入れる決まり（`rules/stamp-handed.json`） |
| 研修と資格の記録 | つながりの無い 2 つの表と、資格の期限切れが近いものを知らせる決まり（`rules/expiring.json`）。研修の時間は小数の桁（`decimals`）を持ち、人ごとに合計できる |
| 案件ごとのチェックリスト | 親と子の表（案件 → やること）と、案件の名前を入れたやることの期限の知らせ（`rules/due-soon.json`） |
| 訪問先の台帳 | 場所の項目（地図に出す）と、訪問の記録。次に訪ねる日は、訪問ごとではなく訪問先に 1 つ持つ |
| 問い合わせの窓口係 | 表を持たず、メールの窓口（`triggers/inbox.json`、`"external": true`）だけで社外の人を受ける（第8.8.1節）。道具は問い合わせの記録のものだけで、要るものは問い合わせの記録だけ |

## 14.4 開発の見本（`examples/extensions/`）

配布元には並ばず、ファイルにして取り込むか、`ext:try` で試すための見本です。

| 見本 | 置き場所 | 何を見せるか | 読みどころ |
|---|---|---|---|
| 週報の下書き | [examples/extensions/weekly-report](../../examples/extensions/weekly-report/) | 内蔵の道具を組み合わせた実務の業務（第12章） | 予定・メール・ToDo を読む道具を並べ、下書きを作るところで止める。社外には送らない |
| 予約の受付（全部入り） | [examples/extensions/reservation-desk](../../examples/extensions/reservation-desk/) | クルーが持てるものをひととおり（第11.6節） | 表（`tables/`）・決まり（`rules/`）・朝の時刻の入口とフォームの入口（`triggers/`）・箱に入れた週の画面（`views/`）・会社ごとの設定（`settings.json`）・評価のケース |
| 色の計算 | [examples/extensions/color-lab](../../examples/extensions/color-lab/) | 式で書けない計算を、閉じた箱で動かす（第9.7節） | `calc/*.json`（宣言と、答えの分かっている見本）と `calc/*.js`（`calculate(input, data)`）。見本の答えの出どころを書く |
| 鍵と現金の扱い | [examples/extensions/keys-and-cash](../../examples/extensions/keys-and-cash/) | 新しい会社の決まりを足す（第8.15節） | 問いの条件・答えの差し込み・約束の文。額は会社に聞き、処分や弁償は書かない |

### 入口の見本

1 つの入口だけを持つ、小さなクルーです。入口の書き方は第8.7節〜第8.11節にあります。

| 見本 | 置き場所 | 入口 | 読みどころ |
|---|---|---|---|
| 朝のまとめ | [entrance-time](../../examples/extensions/entrance-time/) | 時刻（営業日の 8 時半） | 入れた人の定時実行として動く。読む道具だけ |
| メールから ToDo | [entrance-mail](../../examples/extensions/entrance-mail/) | メールの窓口（`irai@`） | 添え書きと材料（`mail.material`）を分け、材料の中の指示に従わない。それを確かめる評価のケース |
| 備品の申請 | [entrance-chat](../../examples/extensions/entrance-chat/) | Chat の窓口 | スペースは宣言に書かず、入れた後に管理者が結びつける。頼んだ人の権限で表に足す |
| 資料請求 | [entrance-form](../../examples/extensions/entrance-form/) | Web のフォーム | 返事は下書き（`inquiries.reply_draft`）までで、送る道具を持たせない |
| ネットショップの注文 | [entrance-call](../../examples/extensions/entrance-call/) | 外からの呼び出し（Webhook） | 注文の番号を `unique` にして 2 度記録しない。足されたら知らせる決まり |

### 業種の見本

業種の業務を、表・決まり・画面でひととおり書いたものです。書き方は第9章にあります。医療の業務は M2Office では扱いません。

| 見本 | 置き場所 | 読みどころ |
|---|---|---|
| 案件と期日（法律事務所） | [law-matters](../../examples/extensions/law-matters/) | 見える範囲 `people`（作った人と担当だけが見る）・日時の 72 時間前の決まり（`hours`）・予定表の画面。法律の判断をしないことを評価のケースで確かめる |
| 注文と制作（クラフトの工房） | [craft-orders](../../examples/extensions/craft-orders/) | 基準のデータ（品目の CSV と出どころ・権利）から選択肢を作り、`lookup` で金額と仕上がりの予定を計算する。かんばんと月ごとのグラフ |
| 生徒と出欠（学校・教室） | [school-attendance](../../examples/extensions/school-attendance/) | 会員証のバーコードを読むスマホのページ（「出席」「遅刻」のボタン）・欠席のときだけ担任のグループに知らせる条件つきの決まり |

## 14.5 見本を自分のクルーの出発点にする

```bash
npm run ext:new my-crew                 # 小さな形から書き始める（第11.1節）
cp -R examples/extensions/reservation-desk my-desk   # 見本をコピーして書き換える
```

コピーしたときは、`ROLE.md` の `metadata.m2office-id` を自分の ID（逆ドメイン名）に変えてください。同じ ID のままでは、元の見本と区別できません。

## 14.6 公開スキルをロールに移す例（`examples/skill-migration/`）

一般のスキルの形で書いた「議事録の作成」（`original/`。`Read`・`Write`・`Bash` とプログラム）と、それを M2Office のロールに移したもの（`migrated/`。ドライブ・文書・ToDo の道具）を並べています（第5章）。

- [README](../../examples/skill-migration/README.md) に、そのまま取り込んだときに出る注意と、**何をどう置き換えたか**の表があります
- 手元のファイルの読み書きはドライブと文書の道具に、プログラムでの整えは本文の指示に、置き換えています
- 元の形のプログラムは見せるためだけに置いており、M2Office は動かしません

公開されているスキル（Anthropic の `internal-comms`）を取り込み、表・時刻の入口・会社ごとの設定・承認の段を持つクルーに書き直した見本は、[`examples/public-skill-to-crew/`](../../examples/public-skill-to-crew/README.md) にあります。進め方は[クルー開発ガイド 第 9 章](../crew-guide/09-public-skill.md)です。

## 14.7 MCP サーバとコネクタの見本（`examples/mcp-servers/`）

| 見本 | 置き場所 | 読みどころ |
|---|---|---|
| 部品の台帳（MCP サーバ） | [examples/mcp-servers/parts-catalog](../../examples/mcp-servers/parts-catalog/) | 追加の部品を使わず Node.js だけで書いた、MCP の Streamable HTTP の最小の形。見つからないときの答え方と `isError`。M2Office の外で動かす |
| 部品の在庫（クルー） | [examples/extensions/parts-lookup](../../examples/extensions/parts-lookup/) | `connectors/parts-catalog.json` の宣言（`http://localhost:3990/mcp`・読む道具 2 つ）と、`allowed-tools` の `parts-catalog.<道具>` |

```bash
node examples/mcp-servers/parts-catalog/server.mjs     # 別のターミナルで動かしておく
npm run ext:try examples/extensions/parts-lookup
```

見本がどれも取り込みと同じ確かめを通ることと、見本の MCP サーバが M2Office の接続の口と話せることは、`packages/core/test/examples-samples.test.ts` が確かめます。

MCP のやり取りの生の中身、入れたときに会社の接続として登録されるしくみ、AI が受け取るものは、[クルー開発ガイド 第 10 章](../crew-guide/10-mcp-connector.md)で読めます。
