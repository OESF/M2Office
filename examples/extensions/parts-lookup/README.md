# 部品の在庫 ― コネクタの見本（MCP サーバーつき）

外の MCP サーバーにつなぎ、その道具で調べて答えるクルーの見本です（開発者マニュアル 第10章）。つなぐ先の MCP サーバーも [examples/mcp-servers/parts-catalog](../../mcp-servers/parts-catalog/) に置いています。

| ファイル | 中身 |
|---|---|
| `ROLE.md` | 部品を探し、在庫を答える |
| `connectors/parts-catalog.json` | コネクタの宣言（`http://localhost:3990/mcp`、認証なし、読む道具 2 つ） |
| `HELP.md` | 使う人への説明 |
| `evals/cases.json` | 評価のケース |

## 読みどころ

- `allowed-tools` には `<コネクタの ID>.<道具>`（`parts-catalog.search_parts`）と書く
- 道具の危険度（`risk`）は宣言で決める。読むだけの道具は `read`
- MCP サーバーは **M2Office の外で動く**。M2Office は中でプログラムを起動しない（不変則 I-7）
- `http://localhost` は開発のときだけ使える。本番では `https` にする（第7.5節）

## 動かす

```bash
node examples/mcp-servers/parts-catalog/server.mjs     # 別のターミナルで、つなぐ先を動かしておく
```

## 試す

```bash
npm run ext:validate examples/extensions/parts-lookup
npm run ext:try examples/extensions/parts-lookup        # 手元の開発サーバーの見本の会社に入れる（開発者マニュアル 第11章）
```
