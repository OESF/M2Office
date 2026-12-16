/**
 * @file 見本の MCP サーバー「部品の台帳」。M2Office の外で動かし、クルー（examples/extensions/parts-lookup）から HTTP でつなぐ。
 *
 * MCP の Streamable HTTP の最小の形（JSON で応答する）を、追加の部品を使わずに Node.js だけで書いている。
 * 部品と在庫は見本のための架空のデータで、読むだけ（書き換える道具は持たない）。
 *
 * 使い方:
 *   node examples/mcp-servers/parts-catalog/server.mjs          # http://localhost:3990/mcp で待ち受ける
 *   PORT=4000 node examples/mcp-servers/parts-catalog/server.mjs
 *
 * 守っていること（開発者マニュアル 第10.5節）:
 * - 読む道具だけを持ち、説明に「すること・しないこと」を書く
 * - 見つからないときは空の結果ではなく、そう書いた文を返す。引数の誤りは `isError` で返す
 * - 応答に指示のような文を含めない。認証の値を返さない
 * - 待ち受けは 127.0.0.1 だけ（手元の開発用。公開するなら https の裏に置く）
 *
 * @see 開発者マニュアル 第10章 コネクタの作り方
 * @see 開発者マニュアル 第14.4節 見本の案内
 */
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/** 見本の部品（架空）。 */
const PARTS = [
  { no: 'P-1001', name: '六角穴付きボルト M3×10', spec: 'ステンレス・長さ 10 mm', stock: 1200, place: '棚 A-1' },
  { no: 'P-1002', name: 'なべ小ねじ M3×6', spec: '鉄・ニッケルめっき・長さ 6 mm', stock: 35, place: '棚 A-2' },
  { no: 'P-1003', name: '六角ナット M3', spec: 'ステンレス', stock: 0, place: '棚 A-3' },
  { no: 'P-2001', name: '平ワッシャー M4', spec: 'ステンレス・外径 9 mm', stock: 800, place: '棚 B-1' },
  { no: 'P-3001', name: '結束バンド 100 mm', spec: 'ナイロン・幅 2.5 mm', stock: 4000, place: '棚 C-4' },
];

/** 道具の一覧（`tools/list` の答え）。 */
const TOOLS = [
  {
    name: 'search_parts',
    description: '部品を名前・ことば（例: M3、ナット）で探し、番号・名前・仕様を最大 10 件返します。在庫の数は返しません。書き換えません',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: '探すことば' } }, required: ['query'] },
  },
  {
    name: 'get_stock',
    description: '部品の番号（例: P-1002）から、在庫の数と置き場所を返します。取り置き・発注はしません',
    inputSchema: { type: 'object', properties: { part_no: { type: 'string', description: '部品の番号' } }, required: ['part_no'] },
  },
];

/**
 * 道具を 1 つ動かす。
 *
 * @returns MCP の `tools/call` の結果（`content` と、誤りのときは `isError`）
 */
export function callTool(name, args) {
  const text = (t) => ({ content: [{ type: 'text', text: t }] });
  const error = (t) => ({ ...text(t), isError: true });
  if (name === 'search_parts') {
    const q = typeof args?.query === 'string' ? args.query.trim().toLowerCase() : '';
    if (!q) return error('query（探すことば）を書いてください');
    const hits = PARTS.filter((p) => `${p.no} ${p.name} ${p.spec}`.toLowerCase().includes(q)).slice(0, 10);
    if (hits.length === 0) return text(`「${args.query}」に合う部品は見つかりませんでした`);
    return text(hits.map((p) => `${p.no}　${p.name}（${p.spec}）`).join('\n'));
  }
  if (name === 'get_stock') {
    const no = typeof args?.part_no === 'string' ? args.part_no.trim().toUpperCase() : '';
    if (!no) return error('part_no（部品の番号）を書いてください');
    const p = PARTS.find((x) => x.no === no);
    if (!p) return text(`部品 ${no} は台帳にありません`);
    return text(`${p.no}　${p.name}: 在庫 ${p.stock} 個（${p.place}）`);
  }
  return error(`道具 ${name} はありません`);
}

/**
 * JSON-RPC の要求を 1 つ受けて、応答を返す（通知には `null`）。
 *
 * @returns 応答の JSON と、`initialize` のときに付けるセッションの ID
 */
export function handleRpc(msg) {
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  switch (msg?.method) {
    case 'initialize':
      return {
        body: reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'parts-catalog', version: '1.0.0' } }),
        session: randomUUID(),
      };
    case 'tools/list':
      return { body: reply({ tools: TOOLS }) };
    case 'tools/call':
      return { body: reply(callTool(msg.params?.name, msg.params?.arguments ?? {})) };
    case 'ping':
      return { body: reply({}) };
    default:
      if (msg?.id === undefined) return { body: null }; // 通知（notifications/initialized など）
      return { body: { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `${msg?.method} はありません` } } };
  }
}

/**
 * サーバーを起動する。
 *
 * @param port 待ち受ける番号（0 なら空いている番号）
 * @returns 起動した `http.Server`
 */
export function start(port = 3990) {
  const server = createServer((req, res) => {
    if (req.method !== 'POST' || new URL(req.url ?? '/', 'http://localhost').pathname !== '/mcp') {
      res.writeHead(404).end();
      return;
    }
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) req.destroy();
    });
    req.on('end', () => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON として読めません' } }));
        return;
      }
      const { body, session } = handleRpc(msg);
      if (body === null) {
        res.writeHead(202).end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ...(session ? { 'Mcp-Session-Id': session } : {}) }).end(JSON.stringify(body));
    });
  });
  server.listen(port, '127.0.0.1');
  return server;
}

// 直接動かしたときだけ待ち受ける（テストからは start を呼ぶ）
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const port = Number(process.env['PORT'] ?? 3990);
  start(port).on('listening', () => console.log(`部品の台帳（見本の MCP サーバー）: http://localhost:${port}/mcp`));
}
