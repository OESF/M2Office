# examples

M2Office の使い方の例です。起動時には読み込まれません。

| 置き場所 | 内容 |
|---|---|
| [extensions/weekly-report](extensions/weekly-report/) | 自社専用の拡張機能の例（週報の下書き）。`npm run ext:pack` でファイルにして、管理者ページから取り込む |
| [extensions/reservation-desk](extensions/reservation-desk/) | 全部入りの見本（予約の受付）。表・決まり・時刻とフォームの入口・箱に入れた画面・会社ごとの設定・評価のケース。`npm run ext:try` で手元の見本の会社に入れて試す（開発者マニュアル 第10章） |
| [extensions/color-lab](extensions/color-lab/) | 閉じた箱の計算の例（RGB から L\*a\*b\*・色差 ΔE00。仕様書 第50.19.8節）。同じく `npm run ext:pack` でファイルにして取り込む |

公式の配布元の拡張機能は、リポジトリ直下の [extensions/](../extensions/) にあります。
