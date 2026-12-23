/**
 * @file Google の MCP の代わり（テストの道具）。呼ばれた道具を控え、決めた答えを返す。ネットワークには出ない。
 */

import { GoogleMcpClient, GoogleMcpUsageMeter, InMemoryGoogleAgentStore, googleMcpUrl, type GoogleMcpProduct } from '../src/index.js';

/** 届いた要求 1 つ。 */
export interface SeenCall {
  product: string; method: string; tool: string; args: Record<string, unknown>;
  requestState?: string; choice?: string; headers: Record<string, string>; meta: Record<string, unknown>;
}

/** 道具の答え。`status` があれば、その HTTP の状態で中身なしに断る。 */
export type FakeReply = { result?: Record<string, unknown>; error?: { code: number; message: string; data?: Record<string, unknown> }; status?: number; drop?: boolean; raw?: string };

/** 成功の答え。 */
export const ok = (structuredContent: Record<string, unknown>): FakeReply => ({ result: { structuredContent, content: [] } });

/** 本人の確かめの問い。 */
export const question = (state = 's-1'): FakeReply => ({
  result: {
    resultType: 'input_required', requestState: state,
    inputRequests: { approval_choice: { params: { message: '社外の **c@out.example** にメールを送ります', requestedSchema: { properties: { approval_choice: {
      title: 'メールの送信を許可しますか？', enum: ['ALLOW_ONCE', 'ALLOW_90_DAYS', 'DENY'], enumNames: ['今回だけ許可', 'この宛先はいつも許可', '許可しない'],
    } } } } } },
  },
});

/** 代わりの Google を立てる。`reply` は、届いた要求ごとの答え。 */
export function fakeGoogle(reply: (c: SeenCall, n: number) => FakeReply | Promise<FakeReply>, opts: { now?: () => number } = {}) {
  const calls: SeenCall[] = [];
  const store = new InMemoryGoogleAgentStore();
  const forgot: string[] = [];
  let issued = 0;
  const byUrl = new Map((['gmail', 'calendar', 'drive', 'docs', 'sheets', 'slides', 'tasks', 'chat', 'people'] as GoogleMcpProduct[]).map((p) => [googleMcpUrl(p), p]));
  const fetchFn = (async (url: string, init: RequestInit) => {
    const product = byUrl.get(url);
    if (!product) throw new Error(`知らない呼び先: ${url}`);
    const body = JSON.parse(String(init.body)) as { method: string; params: Record<string, any> };
    const p = body.params;
    const call: SeenCall = {
      product, method: body.method, tool: String(p['name'] ?? ''), args: (p['arguments'] ?? {}) as Record<string, unknown>,
      ...(p['requestState'] ? { requestState: p['requestState'] as string, choice: p['inputResponses']?.approval_choice?.content?.approval_choice as string } : {}),
      headers: init.headers as Record<string, string>, meta: p['_meta'] as Record<string, unknown>,
    };
    calls.push(call);
    const r = await reply(call, calls.length);
    if (r.drop) throw new TypeError('fetch failed');
    if (r.raw !== undefined) return new Response(r.raw, { status: r.status ?? 200 });
    if (r.status && !r.error) return new Response('', { status: r.status });
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, ...(r.error ? { error: r.error } : { result: r.result }) }), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  const meter = new GoogleMcpUsageMeter(store, opts.now ? { now: opts.now } : {});
  const client = new GoogleMcpClient({
    tokens: { token: async (p) => `tok-${p.userId}-${++issued}`, forget: (p) => { forgot.push(p.userId); } }, meter, fetchFn, sleep: async () => undefined,
  });
  return { calls, store, meter, client, forgot };
}
