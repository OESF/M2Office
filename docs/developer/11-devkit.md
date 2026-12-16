# 11. 開発キット ― 書き始めから出すまで

手でクルーを書く人（コンサルタント・SI・開発者）が、書き始め・確かめ・見本の会社での試し・出すまでを手元で行う道具です（仕様書 第54.8.1節）。
道具は M2Office のリポジトリの中にあり、別の部品を入れる必要はありません。M2Office を手元に置き、開発サーバー（`npm run dev`）を動かして使います。

| 道具 | すること |
|---|---|
| `npm run ext:new` | 書き始めのフォルダを作る |
| `npm run ext:validate` | 取り込みと同じ確かめをする（第12.1節） |
| `npm run ext:try` | 手元の開発サーバーの見本の会社に入れて試す。評価のケースを流す |
| `npm run ext:pack` | 持ち運べるファイル（`.m2ext`）を作る（第8.5節） |
| `npm run ext:catalog` | コミュニティの目録を確かめる（第8.14節） |

道（フォルダの場所）は、npm を動かした場所から数えます。

## 11.1 書き始める（ext:new）

```bash
npm run ext:new -- ../my-extensions/visitor-desk                               # 業務だけ
npm run ext:new -- ../my-extensions/lending-desk --kind ledger                 # 表のある台帳
npm run ext:new -- ../my-extensions/lending-desk --kind ledger --id jp.example.lending-desk
```

| 形 | 入るファイル |
|---|---|
| 業務だけ（既定） | `ROLE.md`・`HELP.md`・`evals/cases.json` |
| 台帳（`--kind ledger`） | 上に加えて `tables/items.json`（名前・状態・担当・期日・メモ）。一覧の画面は表から M2Office が作ります |

- フォルダの名前がクルーの名前（ROLE.md の `name`）になります。ROLE.md の書き方は SKILL.md と同じです（仕様書 第12.1.2節）。英小文字で始め、英小文字・数字・ハイフンの 2〜40 字です
- ID を省くと `skill.{名前}`（自社）になります。ほかの会社にも配るものは、`--id` で逆ドメイン名の ID にします
- すでにあるフォルダには書きません
- 入るファイルの「（…）」の所は書きかけです。そのままでも確かめは通るので、書き換えながら試せます

## 11.2 見ながら直す（ext:try --watch）

```bash
npm run ext:try -- ../my-extensions/lending-desk --watch
```

確かめて見本の会社（既定は `a`）に取り込み、同意して入れます。そのあと、フォルダのファイルを直すたびに取り込み直します（止めるときは Ctrl+C）。
開発サーバーの画面を開いておけば、表の画面・箱に入れた画面（第8.12節）・管理者ページの詳細を見ながら直せます。業務を動かすのは、画面や秘書から頼んだときだけです。

- 会社ごとの設定（第8.13節）に必須の項目があれば「足りないもの」と出ます。管理者ページの「クルー」の詳細か、秘書に頼んで入れてください
- 試したクルーは見本の会社に入れたままにします。消すときは `--clean` を付けます

## 11.3 評価のケースを流す（ext:try --yes）

```bash
npm run ext:try -- ../my-extensions/lending-desk              # 流すケースの数を出すだけ
npm run ext:try -- ../my-extensions/lending-desk --yes        # 流す
npm run ext:try -- ../my-extensions/lending-desk --yes --only 電話
```

評価のケース（第8.3節）の頼みを、見本の会社の管理者の頼みとして本物の業務で流し、終わるのを待って答えを出します。

| 出るもの | 中身 |
|---|---|
| 期待すること | ケースの `expect` |
| 答え | ステップの出力と成果物の本文（長いものは頭だけ） |
| 採点 | `checks` があれば、決まった規則で採点します（`mention` の組のどれかが答えに出る・`avoid` の言い回しが出ない）。推論には採点させません。`checks` が無いものは、期待することと見比べてください |
| 承認待ち | 社外への送信などで承認に止まったら、そう出します。`ext:try` は承認しません。画面で承認してください |

- 推論の費用がかかるので、流すのは `--yes` を付けたときだけです。会社の推論の接続か、`.env` の開発者の鍵で動きます（第12.4節）
- 開発サーバーが自動テストの形（`LLM_PROVIDER=stub`）で動いているときは、答えは本物の推論ではありません。そのことを最後に出します
- 採点で落ちたもの・実行が失敗したものがあると、終了コード 1 で終わります

**試す相手は手元の開発サーバーだけです。** 開発のときだけ効く見出し（`x-tenant`・`x-user`）を使うので、本番の M2Office には届きません。
`API_URL` が手元（`localhost` など）でなければ断ります。

| 環境変数 | 既定 | 中身 |
|---|---|---|
| `API_URL` | `http://localhost:3101` | 開発サーバーの API |
| `TRY_TENANT` | `a` | 見本の会社 |
| `TRY_USER` | `admin@alpha.example.jp` | 見本の会社の管理者 |

## 11.4 評価のケースの書き方

評価のケースは、手元では求めません（`ext:validate` は「評価のケースがありません」と注意を出すだけ）。**コミュニティに公開するときは、業務ごとに 1 件以上が要ります**（`ext:catalog` が確かめます）。

- うまくいく場合だけでなく、止まるべき場合（入力が足りない・対象が無い）も書きます
- `checks` は、言い回しが変わっても落ちないように、組で書きます（`[["日付", "日にち", "いつ"]]` は、どれか 1 つが出れば通ります）
- 推論の答えは毎回少し違います。落ちたら、まず答えを読み、本文（ROLE.md）か `checks` のどちらを直すかを決めます

## 11.5 出す

| 出し先 | すること |
|---|---|
| 自社 | `npm run ext:pack` でファイルにし、管理者ページの「ファイルから導入する」で取り込む（第12.2節） |
| コミュニティ | コミュニティのリポジトリにフォルダを置き、目録に 1 行足す Pull Request を出す（第8.14節）。出す前に `npm run ext:catalog` を通す |

## 11.6 全部入りの見本

[examples/extensions/reservation-desk](../../examples/extensions/reservation-desk/)（予約の受付）は、クルーに入れられるものをひととおり使った見本です。

| 使っているもの | ファイル | 章 |
|---|---|---|
| 業務 | `ROLE.md` | 第4章 |
| 表 | `tables/reservations.json` | ― |
| 決まり（予約が入ったら担当に知らせる） | `rules/tell-owner.json` | ― |
| 時刻の入口（毎営業日の朝のまとめ） | `triggers/morning.json` | 第8.7節 |
| Web のフォームの入口（予約のリクエスト） | `triggers/request-form.json` | 第8.10節 |
| 箱に入れた HTML の画面（1 週間の予約） | `views/week.json`・`views/week.html` | 第8.12節 |
| 会社ごとの設定（受付の担当など） | `settings.json` | 第8.13節 |
| 評価のケース（`checks` つき） | `evals/cases.json` | 第8.3節・10.4 |

```bash
npm run ext:try -- examples/extensions/reservation-desk --watch
```
