/**
 * @file 公開の Web ページを読む口（競合の分析。仕様書 第36.7節・第36.13節）。
 *
 * 社外の公開のページだけを読む。**社内のネットワーク・自分自身・クラウドの管理用のアドレスには、つなぐ瞬間に断る**
 * （名前を引いた後に行き先を変える手口に備え、接続の時に引いたアドレスを確かめる）。転送は 3 回まで、毎回確かめ直す。
 * 名乗り（User-Agent）を付け、15 秒・2 MB で打ち切る。HTML と文字のページだけを受け取る。
 * 文字コードは印と中身から見分け（{@link pageText}）、それでも化けたページは読めなかったものとして返す。
 * 開発の見本の会社では、外に出ない見本の口（{@link MockPageFetcher}）を使う。
 */

import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

/** 読んだページ。 */
export interface FetchedPage {
  /** 最後に着いた URL（転送の後） */
  url: string;
  status: number;
  contentType: string;
  text: string;
  /** 中身（`pdf` と `sheet` のときだけ。`text` は空）。 */
  bytes?: Uint8Array;
}

/** 受け取る種類。 */
export type PageAccept = 'html' | 'text' | 'data' | 'law' | 'pdf' | 'sheet';

/** ページを読む口。 */
export interface PageFetcher {
  /**
   * ページを読む。届かなければ例外（{@link FetchError}）。
   *
   * @param accept 受け取る種類（`html` は HTML と文字、`text` は文字だけ。robots.txt は `text`。`data` は JSON と XML（法令の API と新着の RSS）。`law` は法令の本文の XML、`pdf` と `sheet` は公式の資料の PDF と Excel で、どれも大きいものを許す）
   */
  get(url: string, accept: PageAccept): Promise<FetchedPage>;
  /** ページの間を空ける時間（ミリ秒）。見本の口は 0。 */
  readonly delayMs: number;
}

/** 読めなかった（届かない・断られた・大きすぎる・社内のアドレス）。 */
export class FetchError extends Error {}

/** 読む上限の大きさ（バイト）。法令の本文は、いちばん長い租税特別措置法で 14 MB ある（2026-12-23 に確かめた）。 */
const MAX_BYTES: Record<PageAccept, number> = { html: 2 * 1024 * 1024, text: 2 * 1024 * 1024, data: 2 * 1024 * 1024, law: 48 * 1024 * 1024, pdf: 20 * 1024 * 1024, sheet: 20 * 1024 * 1024 };
/** 読む時間の上限。 */
const TIMEOUT_MS = 15_000;
const TIMEOUT_LARGE_MS = 60_000;
const ACCEPT: Record<PageAccept, string> = {
  html: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.5', text: 'text/plain', data: 'application/json,application/xml,text/xml;q=0.9', law: 'application/xml,text/xml;q=0.9', pdf: 'application/pdf', sheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/octet-stream;q=0.5',
};
/** 受け取ってよい種類か。 */
const okType = (accept: PageAccept, type: string): boolean => (accept === 'data' ? /json|xml/i.test(type) : accept === 'law' ? /xml/i.test(type) : accept === 'pdf' ? /pdf|octet-stream/i.test(type) : accept === 'sheet' ? /excel|spreadsheet|octet-stream/i.test(type)
  : accept === 'html' ? /text\/html|application\/xhtml|text\/plain/i.test(type) || !type : /text\/plain/i.test(type) || !type);
/** 大きいことがあるので、長く待つ種類。 */
const LARGE = new Set<PageAccept>(['law', 'pdf', 'sheet']);
/** 中身をそのまま返す種類（文字にしない）。 */
const BINARY = new Set<PageAccept>(['pdf', 'sheet']);
/** 転送の上限。 */
const MAX_REDIRECTS = 3;

/**
 * つないではならないアドレスか（社内・自分自身・リンクローカル・クラウドの管理用・予約）。
 *
 * @param address IPv4 か IPv6 の文字列
 */
export function isBlockedAddress(address: string): boolean {
  const v = isIP(address);
  if (v === 4) {
    const [a, b] = address.split('.').map(Number) as [number, number, number, number];
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127) // 共有アドレス（CGN）
      || (a === 169 && b === 254) // リンクローカル（クラウドの管理用を含む）
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0) // 192.0.0.0/24・192.0.2.0/24
      || (a === 198 && (b === 18 || b === 19 || b === 51))
      || (a === 203 && b === 0);
  }
  if (v === 6) {
    const x = address.toLowerCase();
    if (x === '::' || x === '::1') return true;
    // IPv4 を埋めた形は IPv4 として確かめる
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (mapped) return isBlockedAddress(mapped[1]!);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x) || x.startsWith('64:ff9b:') || x.startsWith('2001:db8');
  }
  return true;
}

/** 接続の時に引いたアドレスを確かめる名前の引き方（社内のアドレスなら断る）。 */
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const list = (addresses as LookupAddress[]).filter((a) => !isBlockedAddress(a.address));
    if (list.length === 0) return callback(new FetchError('社内のアドレスには読みに行きません'), '', 0);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    return callback(null, list[0]!.address, list[0]!.family);
  });
};

/**
 * 読みに行ってよい URL か（http・https、名前かグローバルのアドレス、既定のポート、ID とパスワードを含まない）。
 *
 * @returns よければ URL、だめなら理由
 */
export function checkUrl(raw: string): URL | string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return 'URL の形ではありません';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'http か https の URL だけを読みます';
  if (u.username || u.password) return 'ID やパスワードを含む URL は読みません';
  if (u.port && u.port !== '80' && u.port !== '443') return '既定のポートの URL だけを読みます';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && isBlockedAddress(host)) return '社内のアドレスには読みに行きません';
  if (!isIP(host) && (!host.includes('.') || /\.(local|localhost|internal|lan|home|corp)$/i.test(host) || host === 'localhost')) {
    return '社外の Web サイトの URL だけを読みます';
  }
  return u;
}

/** 本物の Web を読む口。 */
export class HttpPageFetcher implements PageFetcher {
  readonly delayMs: number;

  /**
   * @param userAgent 名乗り（M2Office の名前と版と問い合わせ先。第36.7節）
   * @param delayMs ページの間を空ける時間（既定 5 秒）
   */
  constructor(private readonly userAgent: string, delayMs = 5_000) {
    this.delayMs = delayMs;
  }

  async get(url: string, accept: PageAccept): Promise<FetchedPage> {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const checked = checkUrl(current);
      if (typeof checked === 'string') throw new FetchError(checked);
      const res = await this.once(checked, accept);
      if (res.status >= 300 && res.status < 400 && res.location) {
        current = new URL(res.location, checked).toString();
        continue;
      }
      return { url: checked.toString(), status: res.status, contentType: res.contentType, text: res.text, ...(res.bytes ? { bytes: res.bytes } : {}) };
    }
    throw new FetchError('転送が多すぎます');
  }

  private once(u: URL, accept: PageAccept): Promise<{ status: number; contentType: string; text: string; location: string | null; bytes?: Uint8Array }> {
    return new Promise((resolve, reject) => {
      const req = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, {
        method: 'GET', lookup: guardedLookup, timeout: LARGE.has(accept) ? TIMEOUT_LARGE_MS : TIMEOUT_MS,
        headers: {
          'user-agent': this.userAgent,
          accept: ACCEPT[accept],
          'accept-encoding': 'gzip, deflate, br',
          'accept-language': 'ja,en;q=0.5',
        },
      }, (res: IncomingMessage) => {
        const status = res.statusCode ?? 0;
        const contentType = String(res.headers['content-type'] ?? '');
        const location = typeof res.headers.location === 'string' ? res.headers.location : null;
        if ((status >= 300 && status < 400) || status >= 400) {
          res.resume();
          return resolve({ status, contentType, text: '', location });
        }
        if (!okType(accept, contentType)) {
          res.resume();
          return reject(new FetchError(accept === 'data' || accept === 'law' ? 'データの形ではありません' : accept === 'pdf' ? 'PDF ではありません' : accept === 'sheet' ? 'Excel ではありません' : 'HTML のページではありません'));
        }
        const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
        const stream = enc === 'gzip' ? res.pipe(createGunzip()) : enc === 'br' ? res.pipe(createBrotliDecompress()) : enc === 'deflate' ? res.pipe(createInflate()) : res;
        const chunks: Buffer[] = [];
        let size = 0;
        stream.on('data', (c: Buffer) => {
          size += c.length;
          if (size > MAX_BYTES[accept]) {
            req.destroy();
            reject(new FetchError('ページが大きすぎます'));
            return;
          }
          chunks.push(c);
        });
        stream.on('end', () => {
          const all = Buffer.concat(chunks);
          if (BINARY.has(accept)) return resolve({ status, contentType, text: '', location, bytes: all });
          try {
            resolve({ status, contentType, text: pageText(all, contentType, accept), location });
          } catch (err) { reject(err); }
        });
        stream.on('error', (err) => reject(new FetchError(`読めませんでした（${err.message}）`)));
      });
      req.on('timeout', () => req.destroy(new FetchError('時間内に読めませんでした')));
      req.on('error', (err) => reject(err instanceof FetchError ? err : new FetchError(`届きませんでした（${err.message}）`)));
      req.end();
    });
  }
}

/** 文字コードの印を探す範囲（バイト）。飾りの指定が先に長く書かれ、印が 2 KB より後ろにあるページがある。 */
const CHARSET_HEAD = 64 * 1024;
/** 読み違えると出る、置き換えの字。 */
export const BROKEN_CHAR = '\uFFFD';

/**
 * ページの中身を文字にする。
 *
 * 印（`Content-Type`・`<meta>`・XML の宣言）のとおりに読み、化けたときだけ、UTF-8・EUC-JP・Shift_JIS の順に中身から見分ける。
 * 印が無いページも、印が中身と違うページもあるため。
 *
 * @remarks ほかの読み方に替えるのは、化けた字が 10 分の 1 より減るときだけ。壊れた字が元から少し混ざるページを、別の言葉に読み違えないため。
 *   EUC-JP を先に試すのは、EUC-JP の文は Shift_JIS としても（半角カナの並びに）読めてしまい、逆は読めないため
 * @throws {FetchError} どの読み方でも化けるとき。化けた文を読んだことにして AI に渡さない（robots.txt は、決まりの行が英字なので読む）
 */
export function pageText(buf: Uint8Array, contentType: string, accept: PageAccept = 'html'): string {
  const head = Buffer.from(buf.buffer, buf.byteOffset, Math.min(buf.byteLength, CHARSET_HEAD)).toString('latin1');
  const charset = (/charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]{1,500}?charset=["']?([\w-]+)/i.exec(head)?.[1] ?? /^\s*<\?xml[^>]{0,200}?encoding=["']([\w-]+)/i.exec(head)?.[1] ?? 'utf-8').toLowerCase();
  const label = /shift[_-]?jis|sjis|x-sjis|windows-31j|cp932/.test(charset) ? 'shift_jis' : /euc-jp/.test(charset) ? 'euc-jp' : 'utf-8';
  const read = (name: string) => new TextDecoder(name).decode(buf);
  let best = read(label);
  let broken = brokenCount(best);
  const limit = broken / 10;
  for (const name of ['utf-8', 'euc-jp', 'shift_jis']) {
    if (broken === 0) break;
    if (name === label) continue;
    const text = read(name);
    const n = brokenCount(text);
    if (n < limit && n < broken) { best = text; broken = n; }
  }
  if (accept !== 'text' && isGarbled(best, broken)) throw new FetchError('文字化けして読めませんでした（文字コードを見分けられません）');
  return best;
}

/** 置き換えの字の数。 */
function brokenCount(text: string): number {
  let n = 0;
  for (let at = text.indexOf(BROKEN_CHAR); at >= 0; at = text.indexOf(BROKEN_CHAR, at + 1)) n += 1;
  return n;
}

/**
 * 文字化けしていて、読んだことにできないか。
 *
 * 英字でない字のうち、置き換えの字が 5 つに 1 つより多ければ化けたものとする。壊れた字が少し混ざるだけのページは読む。
 */
function isGarbled(text: string, broken: number): boolean {
  if (broken < 20) return false;
  let wide = 0;
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) > 0x7f) wide += 1;
  return broken * 5 > wide;
}

/** 見本の口のページ（URL ごと）。robots.txt も置ける。 */
export type MockSite = Record<string, { status?: number; body: string; contentType?: string; bytes?: Uint8Array }>;

/**
 * 開発の見本の会社で使う、外に出ない見本の口。決まったページだけを返す。
 *
 * @remarks 間を空けない（delayMs = 0）
 */
export class MockPageFetcher implements PageFetcher {
  readonly delayMs = 0;
  /** 読んだ URL（自動テストで、robots.txt に従ったかを確かめる）。 */
  readonly requested: string[] = [];

  constructor(private readonly pages: MockSite) {}

  async get(url: string): Promise<FetchedPage> {
    const checked = checkUrl(url);
    if (typeof checked === 'string') throw new FetchError(checked);
    const key = checked.toString();
    this.requested.push(key);
    const page = this.pages[key];
    if (!page) return { url: key, status: 404, contentType: 'text/html', text: '' };
    if (page.status && page.status >= 500) return { url: key, status: page.status, contentType: 'text/html', text: '' };
    return { url: key, status: page.status ?? 200, contentType: page.contentType ?? 'text/html; charset=utf-8', text: page.body, ...(page.bytes ? { bytes: page.bytes } : {}) };
  }
}

/**
 * 読むときの名乗り（User-Agent。第36.7節）。M2Office の名前と版と、問い合わせ先の URL。
 *
 * @param contactUrl 運営主体の案内のページ（配備のときに設定する。マスター管理画面ができるまでは環境変数 `CRAWLER_CONTACT_URL`）。無ければ付けない
 */
export function crawlerUserAgent(version: string, contactUrl: string | undefined): string {
  const contact = contactUrl && /^https?:\/\/\S+$/.test(contactUrl) ? `; +${contactUrl}` : '';
  return `Mozilla/5.0 (compatible; M2Office/${version}${contact})`;
}
