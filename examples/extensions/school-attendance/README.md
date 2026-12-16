# 生徒と出欠 ― 学校・教室の見本

生徒と毎日の出欠を記録し、教室ではスマホで会員証を読んで記録する業種の見本です（学習塾・習い事にも使える形）。

| ファイル | 中身 |
|---|---|
| `ROLE.md` | 生徒と出欠の記録と、してはならないこと |
| `tables/students.json` | 「生徒」の表。会員証の番号はバーコードの項目 |
| `tables/attendance.json` | 「出欠」の表。生徒を参照する |
| `rules/absent.json` | 欠席が記録されたら「担任」のグループに知らせる決まり |
| `screens/students.json` | スマホのページ（「出席」「遅刻」のボタン） |
| `screens/attendance.json` | 出欠の一覧と、出欠ごとのグラフ |
| `HELP.md` | 使う人への説明 |
| `evals/cases.json` | 評価のケース |

## 読みどころ

- **スマホのページ**: バーコードの項目のある表に `mobile` を書き、読んだ生徒を参照する出欠を `create` で足す（第14.6節）
- `created` の決まりに条件（`if`）を付け、欠席のときだけ知らせる。知らせ先は `group:担任`（会社でグループを作っておく）
- 保護者への連絡はしない。欠席の理由から体の具合を推し量らない、を本文に書いている

## 試す

```bash
npm run ext:validate examples/extensions/school-attendance
npm run ext:try examples/extensions/school-attendance        # 手元の開発サーバーの見本の会社に入れる（開発者マニュアル 第11章）
```
