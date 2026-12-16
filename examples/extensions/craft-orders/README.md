# 注文と制作 ― クラフトの工房の見本

手作りの品の注文を受け、金額と仕上がりの予定を計算し、制作の状況をかんばんで追う業種の見本です。

| ファイル | 中身 |
|---|---|
| `ROLE.md` | 注文の記録と、計算を M2Office に任せること |
| `data/products.csv` | 品目の一覧（品名・単価・制作日数）。架空のデータ |
| `data/products.json` | データの出どころと権利（CC0-1.0） |
| `tables/orders.json` | 「注文」の表。品物は品目の一覧から選び、金額と仕上がりの予定は計算の項目 |
| `rules/finished.json` | 状態が「完成」になったら知らせる決まり |
| `screens/orders.json` | 一覧・かんばん・予定表・月ごとのグラフ |
| `HELP.md` | 使う人への説明 |
| `evals/cases.json` | 評価のケース |

## 読みどころ

- **基準のデータ**: `choices_from` で品物の選択肢を CSV の列から作る。出どころと権利の無いデータは入れられない（第14.5節）
- **計算の項目**: `lookup("products", "品名", item, "単価") * quantity` で金額、`add_days(ordered_on, lookup(…, "制作日数"))` で仕上がりの予定。見本（`examples`）は読み込むたびに通す（第14.4節）
- 計算は M2Office がする。本文に「自分で計算して入れない」と書いている
- `changed` の決まり（`to` で値を決める）で、状態が変わったときに知らせる

## 試す

```bash
npm run ext:validate examples/extensions/craft-orders
npm run ext:try examples/extensions/craft-orders        # 手元の開発サーバーの見本の会社に入れる（開発者マニュアル 第11章）
```
