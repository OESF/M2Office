# examples

開発者マニュアルの見本です。起動時には読み込まれません。何を見せる見本かと読む順は、開発者マニュアル 第14章「見本の案内」にあります。

## クルー（`extensions/`）

`npm run ext:try <フォルダ>` で手元の開発サーバーの見本の会社に入れて試せます（開発者マニュアル 第11章）。

| 置き場所 | 内容 |
|---|---|
| [extensions/weekly-report](extensions/weekly-report/) | 内蔵の道具を組み合わせた実務の業務（週報の下書き）。`npm run ext:pack` でファイルにして取り込む |
| [extensions/reservation-desk](extensions/reservation-desk/) | 全部入り（予約の受付）。表・決まり・時刻とフォームの入口・箱に入れた画面・会社ごとの設定・評価のケース |
| [extensions/color-lab](extensions/color-lab/) | 閉じた箱の計算（RGB から L\*a\*b\*・色差 ΔE00） |
| [extensions/entrance-time](extensions/entrance-time/) | 時刻の入口（朝のまとめ） |
| [extensions/entrance-mail](extensions/entrance-mail/) | メールの窓口の入口（メールから ToDo） |
| [extensions/entrance-chat](extensions/entrance-chat/) | Chat の窓口の入口（備品の申請） |
| [extensions/entrance-form](extensions/entrance-form/) | フォームの入口（資料請求） |
| [extensions/entrance-call](extensions/entrance-call/) | 外からの呼び出しの入口（ネットショップの注文） |
| [extensions/law-matters](extensions/law-matters/) | 業種: 法律事務所の案件と期日（見える範囲 `people`・日時の決まり） |
| [extensions/craft-orders](extensions/craft-orders/) | 業種: クラフトの工房の注文（基準のデータ・計算の項目・かんばん） |
| [extensions/school-attendance](extensions/school-attendance/) | 業種: 学校・教室の出欠（スマホのページ・条件つきの決まり） |
| [extensions/keys-and-cash](extensions/keys-and-cash/) | 会社の決まり（鍵と現金の扱い）を足す。問い・条の文・約束の文 |
| [extensions/parts-lookup](extensions/parts-lookup/) | コネクタ（外の MCP サーバーの道具で調べる） |

## そのほか

| 置き場所 | 内容 |
|---|---|
| [skill-migration](skill-migration/) | 公開スキルをロールに移す例（元の SKILL.md と、移した ROLE.md） |
| [public-skill-to-crew](public-skill-to-crew/) | 公開されているスキルを、表・時刻の入口・会社ごとの設定・承認の段を持つクルーに書き直した例（チームの週報） |
| [mcp-servers/parts-catalog](mcp-servers/parts-catalog/) | 見本の MCP サーバー（Node.js だけで書いた最小の形）。`parts-lookup` がつなぐ先 |

公式のクルーと台帳のひな形は、リポジトリ直下の [extensions/](../extensions/) にあります。
見本がどれも確かめを通ることは、`packages/core/test/examples-samples.test.ts` が確かめます。
