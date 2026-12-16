# 朝のまとめ ― 時刻の入口の見本

決まった時刻にクルーの業務を始める、**時刻の入口**の最小の形です（開発者マニュアル 第8.7節）。

| ファイル | 中身 |
|---|---|
| `ROLE.md` | 予定と ToDo を読んでまとめる（読む道具だけ） |
| `triggers/morning.json` | 営業日の 8 時半に始める入口 |
| `HELP.md` | 使う人への説明 |
| `evals/cases.json` | 評価のケース |

## 読みどころ

- `when.every` は `business`（会社の営業日）。`daily`・`weekdays`・`weekly` も書ける
- `agent` は、業務が 1 つなので省いている
- 入口は**入れた人の定時実行**として動く。会社の全員にそれぞれ届けるものは、この入口では作れない（使う人が秘書に「毎朝これをして」と頼む）
- 取得できなかったものを推測で埋めない、を本文に書いている

## 試す

```bash
npm run ext:validate examples/extensions/entrance-time
npm run ext:try examples/extensions/entrance-time        # 手元の開発サーバーの見本の会社に入れる（開発者マニュアル 第11章）
```
