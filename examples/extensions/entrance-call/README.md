# ネットショップの注文 ― 外からの呼び出しの入口の見本

外のシステムの Webhook で業務を始める、**外からの呼び出しの入口**の見本です（開発者マニュアル 第8.11節）。

| ファイル | 中身 |
|---|---|
| `ROLE.md` | 届いた注文を記録する |
| `tables/orders.json` | 「注文」の表。注文の番号は重ならない（`unique`） |
| `rules/new-order.json` | 注文が足されたら、入れた人に知らせる決まり |
| `triggers/shop.json` | 外からの呼び出しの入口 |
| `HELP.md` | 使う人への説明 |
| `evals/cases.json` | 評価のケース |

## 読みどころ

- 呼ぶ URL は宣言に書かない。入れた後に、管理者が秘書に「呼び出しの URL を作って」と頼む
- 呼んだ側には受付の番号だけを返し、業務の結果は返さない。送り直しは `Idempotency-Key` か `eventId` で 2 度動かない
- 注文の番号を `unique` にして、同じ注文を 2 度記録しないようにしている
- 金額を推測で埋めない、お客さまに連絡しない（社外に送る道具を持たない）

## 試す

```bash
npm run ext:validate examples/extensions/entrance-call
npm run ext:try examples/extensions/entrance-call        # 手元の開発サーバーの見本の会社に入れる（開発者マニュアル 第11章）
```
