# 備品の申請 ― Chat の窓口の入口の見本

Chat のスペースでアプリに言及された頼みで業務を始める、**Chat の窓口の入口**の見本です（開発者マニュアル 第5.9節）。

| ファイル | 中身 |
|---|---|
| `ROLE.md` | 頼みから申請を記録する |
| `tables/requests.json` | 「申請」の表（品物・数・申請した人・急ぎ・状態） |
| `triggers/chat.json` | Chat の窓口「備品」 |
| `HELP.md` | 使う人への説明 |
| `evals/cases.json` | 評価のケース |

## 読みどころ

- 宣言にはスペースを書かない。入れた後に、管理者がスペースで「このスペースを備品の窓口にして」と頼んで結びつける
- 言及した人の発言が、その人の頼みとして `request` に入る。業務はその人の権限で動く
- 表の道具（`x.<ID>.requests.search` など）を `allowed-tools` に書き、消す道具は持たせていない（第14.1節）

## 試す

```bash
npm run ext:validate examples/extensions/entrance-chat
npm run ext:try examples/extensions/entrance-chat        # 手元の開発サーバーの見本の会社に入れる（開発者マニュアル 第10章）
```
