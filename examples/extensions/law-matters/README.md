# 案件と期日 ― 法律事務所の見本

案件と、裁判の期日・書面の提出期限を記録し、近づいたら担当に知らせる業種の見本です。

| ファイル | 中身 |
|---|---|
| `ROLE.md` | 案件と期日の記録と、してはならないこと（法律の判断・社外への連絡） |
| `tables/matters.json` | 「案件」の表。見える範囲は `people` |
| `tables/deadlines.json` | 「期日」の表。案件を参照（`ref`）する |
| `rules/deadline-soon.json` | 日時の 72 時間前に担当に知らせる決まり |
| `screens/deadlines.json` | 期日の一覧の並べ方と予定表 |
| `HELP.md` | 使う人への説明 |
| `evals/cases.json` | 見通しを答えないことを確かめるケースを含む |

## 読みどころ

- **見える範囲 `people`**: 案件と期日は、作った人と、人の項目（担当）の人だけが見られる。守秘の要る記録の書き方（第14.1節）
- 日時（`datetime`）の項目の決まりは `hours` で数える（日付の項目は `days` と `time`）
- `screens` で、期日の一覧を日時の順にし、予定表を日時で出し、かんばんを出さない（`"board": false`）
- 「法律の判断をしない」を本文に書き、評価のケースで確かめる

## 試す

```bash
npm run ext:validate examples/extensions/law-matters
npm run ext:try examples/extensions/law-matters        # 手元の開発サーバーの見本の会社に入れる（開発者マニュアル 第11章）
```
