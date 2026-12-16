# 部品の台帳 ― 見本の MCP サーバー

クルー [examples/extensions/parts-lookup](../../extensions/parts-lookup/) がつなぐ先の、小さな MCP サーバーです（開発者マニュアル 第10章）。
追加の部品を使わず、Node.js だけで MCP の Streamable HTTP の最小の形を書いています。部品と在庫は架空のデータです。

## 動かす

```bash
node examples/mcp-servers/parts-catalog/server.mjs          # http://localhost:3990/mcp
PORT=4000 node examples/mcp-servers/parts-catalog/server.mjs
```

## 道具

| 道具 | すること | しないこと |
|---|---|---|
| `search_parts` | 名前・ことばで部品を探し、番号・名前・仕様を返す（10 件まで） | 在庫の数は返さない |
| `get_stock` | 部品の番号から、在庫の数と置き場所を返す | 取り置き・発注はしない |

## 読みどころ

- **受ける要求**: `initialize`（セッションの ID を `Mcp-Session-Id` で返す）・`notifications/initialized`（202 で返す）・`tools/list`・`tools/call`
- **見つからない**ときは、空ではなく「見つかりませんでした」と書いた文を返す。引数の誤りは `isError` で返す（第7.5節の 4）
- 道具を読む・書くで分けると、書く道具にだけ承認を置ける（第7.5節の 3）。この見本は読む道具だけ
- 待ち受けは `127.0.0.1` だけ。公開するなら `https` の裏に置き、認証を付ける

## 自分の MCP サーバーにするとき

- データの取り出しを、自分の台帳（データベース・業務のシステムの API）に置き換える
- 道具を足したら、クルーの `connectors/*.json` の `tools` にも足し、危険度を決める
- 書き換える道具（発注・取り置きなど）は別の道具にし、危険度を `write-internal` か、社外に出るなら `external-send` にする
