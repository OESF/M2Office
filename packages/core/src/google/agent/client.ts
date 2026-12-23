/**
 * @file Google の MCP を呼ぶクライアント（仕様書 第14.3.6.5節・第14.3.6.6節）。
 *
 * 状態を持たない形（2026-07-28 の MCP）で、1 回の呼び出しが 1 回の要求で終わる。拡張機能の接続のクライアント
 * （`connectors/mcp.ts`）とは分ける。あちらは相手が決まっておらず、Google の確かめの問いも扱わないため。
 *
 * 読み込みは、混み合っているときだけ 1 度やり直す。**書く・送る操作はやり直さない**（届いていれば 2 回行うため）。
 */

import { ConnectorUnavailableError, type ConnectorPrincipal } from '../../connectors/types.js';
import { GoogleQuestionError, type GoogleQuestionChoice } from './errors.js';
import { GOOGLE_MCP_PRODUCTS, googleMcpUrl, type GoogleMcpProduct } from './products.js';
import { googleCallHash, noteGoogleQuestion, quietGoogleQuestions, resumeCall } from './scope.js';

/** 合わせている MCP の版。 */
export const GOOGLE_MCP_PROTOCOL = '2026-07-28';

/** 1 回の要求の時間の上限。ファイルの中身を送り受けするときは、長いほうを使う。 */
const TIMEOUT_MS = 60_000;
const FILE_TIMEOUT_MS = 10 * 60_000;
/**
 * 続きのために控えるファイルの中身の上限（base64 の文字数）。Google の書き出しの上限（10 MB）が入る大きさ。
 * 書き出した PDF は、同じ文書でも作るたびに中身が変わる。控えないと、続きで別のものを置くことになり、同じ問いがくり返す。
 */
const KEEP_CHARS = 14 * 1024 * 1024;
/** これより大きい要求は、ファイルの中身を送っているとみなす。 */
const FILE_BODY_CHARS = 256 * 1024;
/** 読み込みをやり直すまでの間。 */
const RETRY_WAIT_MS = 1_000;
/** 応答の大きさの上限（暴走を止めるためだけの大きさ）。 */
const MAX_RESPONSE_BYTES = 40 * 1024 * 1024;

/** 確かめの問いの項目の名前（Google の決まり）。 */
const CHOICE_KEY = 'approval_choice';

/** アクセストークンの出どころ。`GoogleTokenSource` がこの形を満たす。 */
export interface GoogleAgentTokens {
  token(p: ConnectorPrincipal): Promise<string>;
  forget(p: ConnectorPrincipal): void;
}

/** 1 日の量の見張り。呼ぶ前に確かめ、呼んだら数える。 */
export interface GoogleMcpMeter {
  /** 上限に達していれば例外。 */
  check(tenantId: string, product: GoogleMcpProduct, weight: number): Promise<void>;
  count(tenantId: string, product: GoogleMcpProduct, weight: number): Promise<void>;
}

/** {@link GoogleMcpClient} の依存。 */
export interface GoogleMcpClientDeps {
  tokens: GoogleAgentTokens;
  meter: GoogleMcpMeter;
  /** 呼び先。試しで差し替える。 */
  urlOf?: (product: GoogleMcpProduct) => string;
  fetchFn?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** 道具の失敗（止められたのではなく、中身の失敗）。 */
export class GoogleMcpToolError extends Error {
  /** @param notFound 指したものが見つからない */
  constructor(message: string, readonly notFound: boolean) {
    super(message);
    this.name = 'GoogleMcpToolError';
  }
}

interface RpcMessage {
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: Record<string, unknown> };
}

/** 道具の呼び出しの引数（MCP の `params`）に付ける、クライアントの名乗り。 */
const META = {
  'io.modelcontextprotocol/protocolVersion': GOOGLE_MCP_PROTOCOL,
  'io.modelcontextprotocol/clientInfo': { name: 'M2Office', version: '1' },
  'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
};

export class GoogleMcpClient {
  constructor(private readonly deps: GoogleMcpClientDeps) {}

  /**
   * 道具を 1 回呼び、構造のある結果を返す。
   *
   * @remarks
   * 一覧（`GOOGLE_MCP_PRODUCTS`）に無い道具は呼ばない。同じ操作の続きなら、済ませた書き込みと、本人が答えて読めたものは、その結果をそのまま返す。
   * 実行の中では、M2Office の承認が済んでから呼ばれる（呼ぶ側の道具が守る。仕様書 第14.3.6.6節）。
   * @throws {GoogleQuestionError} Google が本人の確かめを求めたとき
   * @throws {ConnectorUnavailableError} 許可が無い・止められている・上限・届かないとき
   */
  async call(p: ConnectorPrincipal, product: GoogleMcpProduct, tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.run(p, product, tool, args, structured);
  }

  /**
   * ファイルの中身を返す道具を呼ぶ。中身は文字に直した形（base64）で届く。
   *
   * @remarks 答えの形が Google の説明に書かれていないため、MCP の決まった形（埋め込みの資源）と、JSON の中の base64 の両方を読む。
   * どちらでもなければ「読めませんでした」と断り、文字として扱わない
   * @throws {GoogleQuestionError} {@link call} と同じ
   */
  async file(p: ConnectorPrincipal, product: GoogleMcpProduct, tool: string, args: Record<string, unknown>): Promise<Uint8Array> {
    const got = await this.run(p, product, tool, args, (r) => ({ base64: fileBase64(r) }), FILE_TIMEOUT_MS);
    return new Uint8Array(Buffer.from(String(got['base64']), 'base64'));
  }

  /**
   * 文書の本文を、文字で受け取る。
   *
   * @remarks Google の説明には「本文の文字」としか書かれていないため、文字のままの答えと、段落に分かれた形の両方を読む
   * @throws {GoogleQuestionError} {@link call} と同じ
   */
  async text(p: ConnectorPrincipal, product: GoogleMcpProduct, tool: string, args: Record<string, unknown>): Promise<string> {
    const got = await this.run(p, product, tool, args, (r) => ({ text: plainText(r) }));
    return String(got['text']);
  }

  private async run(
    p: ConnectorPrincipal, product: GoogleMcpProduct, tool: string, args: Record<string, unknown>,
    read: (result: Record<string, unknown>, write: boolean) => Record<string, unknown>, timeoutMs?: number,
  ): Promise<Record<string, unknown>> {
    const rule = GOOGLE_MCP_PRODUCTS[product].tools[tool];
    if (!rule) throw new Error(`Google の MCP の道具の一覧にありません: ${product} ${tool}`);
    const hash = googleCallHash(product, tool, args);
    const resumed = resumeCall(hash, rule.write);
    if (resumed.kind === 'done') return resumed.result as Record<string, unknown>;
    if (resumed.kind === 'changed') {
      throw new Error('続きから始めようとしましたが、前に済ませた操作と中身が違うため、行いませんでした。もう一度頼み直してください');
    }
    const { answer } = resumed;
    const result = await this.request(p, product, 'tools/call', {
      name: tool, arguments: args,
      ...(answer ? {
        requestState: answer.requestState,
        inputResponses: { [CHOICE_KEY]: { action: 'accept', content: { [CHOICE_KEY]: answer.choice } } },
      } : {}),
    }, rule, timeoutMs);
    if (result['resultType'] === 'input_required') {
      const q = questionOf(result);
      if (!q) throw new ConnectorUnavailableError('unreachable', `${GOOGLE_MCP_PRODUCTS[product].label}から、読み取れない確かめが返りました。行わずに止めました`);
      const asked = new GoogleQuestionError({ product, tool, ...q, hash, done: resumed.soFar() }, rule.write);
      const quiet = quietGoogleQuestions();
      if (quiet) {
        quiet();
        throw new ConnectorUnavailableError('needs-answer', asked.message);
      }
      noteGoogleQuestion(asked);
      throw asked;
    }
    if (result['isError'] === true) throw toolError(product, result);
    const value = read(result, rule.write);
    // 書き出しより大きな中身は、もとのファイルそのもの。続きから行うときに読み直しても変わらないので、控えない
    if (rule.write || typeof value['base64'] !== 'string' || value['base64'].length <= KEEP_CHARS) resumed.finish(value);
    return value;
  }

  /** 道具の一覧を呼べるかを確かめる（準備の確かめ。仕様書 第14.3.6.4節）。M2Office が使う道具がそろっているかも見る。 */
  async probe(p: ConnectorPrincipal, product: GoogleMcpProduct): Promise<{ missing: string[] }> {
    const res = await this.request(p, product, 'tools/list', {}, { write: false, weight: 1 });
    const names = new Set(((res['tools'] ?? []) as { name?: string }[]).map((t) => t.name));
    return { missing: Object.keys(GOOGLE_MCP_PRODUCTS[product].tools).filter((t) => !names.has(t)) };
  }

  private async request(
    p: ConnectorPrincipal, product: GoogleMcpProduct, method: string, params: Record<string, unknown>, rule: { write: boolean; weight: number },
    timeoutMs = TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: META } });
    const label = GOOGLE_MCP_PRODUCTS[product].label;
    const { tokens, meter } = this.deps;
    let renewed = false;
    let retried = false;
    for (;;) {
      const token = await tokens.token(p);
      await meter.check(p.tenantId, product, rule.weight);
      await meter.count(p.tenantId, product, rule.weight);
      let res: Response;
      try {
        res = await (this.deps.fetchFn ?? fetch)((this.deps.urlOf ?? googleMcpUrl)(product), {
          method: 'POST',
          // 許可の付いた要求を、ほかの場所へ送り直させない
          redirect: 'error',
          headers: {
            authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream',
            'mcp-protocol-version': GOOGLE_MCP_PROTOCOL, 'accept-language': 'ja',
          },
          body,
          signal: AbortSignal.timeout(body.length > FILE_BODY_CHARS ? FILE_TIMEOUT_MS : timeoutMs),
        });
      } catch {
        if (!rule.write && !retried) { retried = true; await this.wait(); continue; }
        throw unreachable(label, rule.write);
      }
      // 許可の期限が切れていた。Google は中身を見ずに断っているので、書く操作でも 1 度だけやり直せる
      if (res.status === 401 && !renewed) { renewed = true; tokens.forget(p); await res.body?.cancel(); continue; }
      if (res.status === 429 || res.status >= 500) {
        await res.body?.cancel();
        if (!rule.write && !retried) { retried = true; await this.wait(); continue; }
        // 429 は、Google が受け付けなかったと分かっている
        throw unreachable(label, rule.write && res.status !== 429);
      }
      let text: string;
      try {
        text = await readText(res);
      } catch {
        throw unreachable(label, rule.write);
      }
      const msg = parseRpc(text);
      if (!res.ok || !msg || msg.error || !msg.result) throw rpcError(label, res.status, msg, rule.write);
      return msg.result;
    }
  }

  private wait(): Promise<void> {
    return (this.deps.sleep ?? ((ms) => new Promise<void>((r) => { setTimeout(r, ms); })))(RETRY_WAIT_MS);
  }
}

/** 応答の文字。大きすぎれば例外。 */
async function readText(res: Response): Promise<string> {
  if (!res.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new Error('応答が大きすぎます');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** JSON か SSE（`data:` の行）の応答から、結果か失敗を取り出す。途中の知らせは飛ばす。 */
export function parseRpc(text: string): RpcMessage | null {
  const tryParse = (s: string): RpcMessage | null => {
    try {
      const v = JSON.parse(s) as RpcMessage | null;
      return v && typeof v === 'object' && (v.result || v.error) ? v : null;
    } catch {
      return null;
    }
  };
  const whole = tryParse(text);
  if (whole) return whole;
  for (const event of text.split(/\r?\n\r?\n/).reverse()) {
    const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    const hit = data ? tryParse(data) : null;
    if (hit) return hit;
  }
  return null;
}

/**
 * 結果の中身。構造のある結果が無ければ、文字の JSON を読む。
 *
 * @remarks 書く操作は、もう行われている。答えが読めないだけで失敗とは伝えない（伝えると、もう一度行われる）
 */
function structured(result: Record<string, unknown>, write: boolean): Record<string, unknown> {
  const sc = result['structuredContent'];
  if (sc && typeof sc === 'object') return sc as Record<string, unknown>;
  const text = contentText(result);
  if (!text) return {};
  try {
    const v = JSON.parse(text) as unknown;
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch { /* 下で断る */ }
  if (write) return {};
  throw new ConnectorUnavailableError('unreachable', 'Google から、読み取れない形の答えが返りました');
}

/** 本文の文字。段落に分かれた形（`textRun`）で届いたら、つなげる。読めない形なら例外。 */
function plainText(result: Record<string, unknown>): string {
  const parse = (v: unknown): unknown => {
    if (typeof v !== 'string' || !/^\s*[{[]/.test(v)) return v;
    try {
      return JSON.parse(v) as unknown;
    } catch {
      return v;
    }
  };
  const sc = result['structuredContent'];
  let from = sc && typeof sc === 'object' && Object.keys(sc).length ? sc as unknown : parse(contentText(result));
  // 本文は `content` に入って届く。中がさらに JSON の文字のことがある
  if (from && typeof from === 'object' && 'content' in from) from = parse((from as Record<string, unknown>)['content']);
  if (typeof from === 'string') return from;
  const runs: string[] = [];
  let depth = 0;
  const walk = (v: unknown): void => {
    if (!v || typeof v !== 'object' || depth > 40) return;
    const run = (v as { textRun?: { content?: unknown } }).textRun?.content;
    if (typeof run === 'string') { runs.push(run); return; }
    depth++;
    for (const x of Object.values(v)) walk(x);
    depth--;
  };
  walk(from);
  if (!runs.length) throw new ConnectorUnavailableError('unreachable', 'Google から、本文を読み取れない形の答えが返りました');
  return runs.join('');
}

/** ファイルの中身（base64）。読めない形なら例外。 */
function fileBase64(result: Record<string, unknown>): string {
  const unreadable = () => new ConnectorUnavailableError('unreachable', 'Google から、ファイルの中身を読み取れない形の答えが返りました');
  const clean = (v: unknown): string | null => {
    if (typeof v !== 'string') return null;
    // URL 用の文字で届いても読めるようにそろえる
    const s = v.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
    return /^[A-Za-z0-9+/]*$/.test(s) && s.length % 4 !== 1 ? s : null;
  };
  type Item = { type?: string; text?: string; resource?: { blob?: string; text?: string } };
  for (const c of (result['content'] ?? []) as Item[]) {
    if (c.type !== 'resource' || !c.resource) continue;
    if (typeof c.resource.text === 'string') return Buffer.from(c.resource.text, 'utf8').toString('base64');
    const blob = clean(c.resource.blob);
    if (blob !== null) return blob;
  }
  let from: unknown = result['structuredContent'];
  if (!from || typeof from !== 'object') {
    const text = contentText(result);
    try {
      from = JSON.parse(text) as unknown;
    } catch {
      from = text ? { content: text } : null;
    }
  }
  const o = (from && typeof from === 'object' ? from : {}) as Record<string, unknown>;
  for (const key of ['content', 'base64Content', 'fileContent', 'data', 'blob']) {
    const hit = clean(o[key]);
    if (hit !== null) return hit;
  }
  throw unreadable();
}

function contentText(result: Record<string, unknown>): string {
  return ((result['content'] ?? []) as { type?: string; text?: string }[]).filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n').trim();
}

/** 確かめの問いを読む。続きのしるしか選べる答えが無ければ `null`。 */
function questionOf(result: Record<string, unknown>): { title: string; message: string; choices: GoogleQuestionChoice[]; requestState: string } | null {
  const requestState = result['requestState'];
  const request = (result['inputRequests'] as Record<string, { params?: Record<string, unknown> }> | undefined)?.[CHOICE_KEY];
  const field = (request?.params?.['requestedSchema'] as { properties?: Record<string, { title?: string; enum?: unknown[]; enumNames?: unknown[] }> } | undefined)?.properties?.[CHOICE_KEY];
  const values = (field?.enum ?? []).filter((v): v is string => typeof v === 'string');
  if (typeof requestState !== 'string' || values.length === 0) return null;
  return {
    title: field?.title || 'この操作を許可しますか？',
    message: String(request?.params?.['message'] ?? ''),
    choices: values.map((value, i) => ({ value, label: typeof field?.enumNames?.[i] === 'string' ? field.enumNames[i] as string : value })),
    requestState,
  };
}

/** 道具の失敗。止められたのか、ほかの失敗かを分ける。 */
function toolError(product: GoogleMcpProduct, result: Record<string, unknown>): Error {
  const label = GOOGLE_MCP_PRODUCTS[product].label;
  const meta = (result['_meta'] as Record<string, { code?: number; status?: string; details?: { reason?: string }[] }> | undefined)?.['google.com/error'];
  const reason = meta?.details?.map((d) => d.reason).find(Boolean);
  if (reason === 'UserDeniedAction') return new ConnectorUnavailableError('policy-blocked', 'Google の確かめで「許可しない」が選ばれたため、行いませんでした');
  if (reason === 'AdminPolicyBlock') {
    return new ConnectorUnavailableError('policy-blocked', `会社の Google の管理者が、AI からのこの操作を止めています（${label}）。管理者に、Google の管理コンソールの「AI とエージェント」の設定を確かめるよう伝えてください`);
  }
  const text = contentText(result);
  return new GoogleMcpToolError(`${label}で操作できませんでした: ${text.slice(0, 500) || '理由は返りませんでした'}`,
    meta?.code === 404 || meta?.status === 'NOT_FOUND' || (!meta && /not found|見つかりません/i.test(text)));
}

/** 要求そのものの失敗。 */
function rpcError(label: string, status: number, msg: RpcMessage | null, write: boolean): Error {
  const text = msg?.error?.message ?? '';
  const reasons = JSON.stringify(msg?.error?.data ?? {});
  if (msg?.error?.code === -32021) return new ConnectorUnavailableError('needs-answer', `${label}のこの操作は、Google の確かめに答えられないため、行えませんでした`);
  if (status === 401) return new ConnectorUnavailableError('revoked', 'Google の許可が取り消されたか、期限が切れています。個人設定で、AI のための Google の接続をし直してください');
  if (status === 403 && /SERVICE_DISABLED|has not been used in project|is disabled/i.test(`${text}${reasons}`)) {
    return new ConnectorUnavailableError('api-disabled', `会社の Google Cloud で、${label}の MCP のサービスが有効になっていません。管理者に伝えてください`);
  }
  if (status === 403 && /SCOPE_INSUFFICIENT|insufficient.*scope/i.test(`${text}${reasons}`)) {
    return new ConnectorUnavailableError('insufficient-scope', `${label}の許可が足りません。個人設定で、AI のための Google の接続をし直してください`);
  }
  if (status === 403) return new ConnectorUnavailableError('policy-blocked', `${label}の操作を Google に断られました。会社の Google の管理者の設定で止められている可能性があります`);
  if (!msg) return unreachable(label, write);
  return new Error(`${label}で操作できませんでした: ${text.slice(0, 500) || `状態 ${status}`}`);
}

/** 届かない・混み合っている。書く操作で、行われたかが分からないときは、そのことを伝える。 */
function unreachable(label: string, unsure: boolean): ConnectorUnavailableError {
  return new ConnectorUnavailableError('unreachable', unsure
    ? `${label}から答えが返りませんでした。行われたかどうかが分からないため、やり直していません。Google の画面で確かめてから、もう一度頼んでください`
    : `${label}に届かないか、混み合っています。少し時間をおいて、もう一度お試しください`);
}
