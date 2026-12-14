# 予約の受付（見本）

開発キット（開発者マニュアル 第10章）の見本です。拡張機能に入れられるものを、ひととおり使っています。

| 使っているもの | ファイル | 説明 |
|---|---|---|
| 業務 | `SKILL.md` | 予約を足す・答える・朝のまとめ |
| 表 | `tables/reservations.json` | 予約（状態・担当・人数など） |
| 決まり | `rules/tell-owner.json` | 予約が入ったら担当に知らせる |
| 時刻の入口 | `triggers/morning.json` | 毎営業日の朝のまとめ |
| Web のフォームの入口 | `triggers/request-form.json` | 予約のリクエストを受ける |
| 箱に入れた HTML の画面 | `views/week.json`・`views/week.html` | 1 週間の予約を並べ、その場で確定にする |
| 会社ごとの設定 | `settings.json` | 受付の担当・1 枠の上限の人数・受け付ける時間 |
| 評価のケース | `evals/cases.json` | うまくいく場合と、止まるべき場合 |

試し方（M2Office のリポジトリで、`npm run dev` が動いているとき）:

```bash
npm run ext:validate examples/extensions/reservation-desk
npm run ext:try -- examples/extensions/reservation-desk --watch
npm run ext:try -- examples/extensions/reservation-desk --yes
```
