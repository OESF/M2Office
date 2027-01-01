/**
 * @file e-Tax のデータ（`.xtx`）を読む（仕様書 第61.22.4節、ADR-0240）。書くとき（`etax.ts` の `writeForms`）と同じ様式の表を、逆向きにたどる。推論を使わない。
 *
 * - ファイルは外から来たデータなので、XML の外部の参照と実体の定義は読まずに断り、大きさと深さに上限を置く
 * - **マイナンバーの欄は、写しも残しもしない**（表の `number`・`spouseNumber`・`@NOZEISHA_BANGO` を飛ばす）
 */

/** XML の要素。名前は、頭の `gen:` などを除いたもの。 */
export interface XmlNode { tag: string; attrs: Record<string, string>; kids: XmlNode[]; text: string }

const LIMITS = { nodes: 200_000, depth: 60 } as const;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s: string): string => s.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|[a-z]{2,4});/g, (whole, x: string) => {
  if (!x.startsWith('#')) return ENTITIES[x] ?? whole;
  const code = x[1] === 'x' ? Number.parseInt(x.slice(2), 16) : Number(x.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
});
const local = (name: string): string => name.slice(name.indexOf(':') + 1);

/** e-Tax のデータのように見えるか（初めの文字だけで見る）。 */
export const looksXml = (bytes: Uint8Array): boolean => /^\uFEFF?\s{0,20}<(\?xml|DATA)/.test(new TextDecoder().decode(bytes.subarray(0, 200)));

/**
 * XML を読む。
 *
 * @returns 形が崩れているか、読まないと決めた書き方（実体の定義）があれば `null`
 */
export function parseXml(bytes: Uint8Array): XmlNode | null {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const name = /encoding=["']([\w-]{1,20})["']/.exec(head)?.[1]?.toLowerCase();
  const src = new TextDecoder(name === 'shift_jis' || name === 'windows-31j' ? 'shift_jis' : 'utf-8').decode(bytes);
  const root: XmlNode = { tag: '', attrs: {}, kids: [], text: '' };
  const stack = [root];
  let [at, count] = [0, 0];
  while (at < src.length) {
    const open = src.indexOf('<', at);
    const top = stack.at(-1)!;
    if (open !== at) top.text += unescape(src.slice(at, open < 0 ? src.length : open));
    if (open < 0) break;
    if (src.startsWith('<!--', open)) { const end = src.indexOf('-->', open + 4); if (end < 0) return null; at = end + 3; continue; }
    if (src.startsWith('<![CDATA[', open)) { const end = src.indexOf(']]>', open + 9); if (end < 0) return null; top.text += src.slice(open + 9, end); at = end + 3; continue; }
    if (src[open + 1] === '!') return null;
    const close = src.indexOf('>', open);
    if (close < 0) return null;
    const body = src.slice(open + 1, close);
    at = close + 1;
    if (body.startsWith('?')) continue;
    if (body.startsWith('/')) { if (stack.length < 2 || local(body.slice(1).trim()) !== top.tag) return null; stack.pop(); continue; }
    const tag = /^[^\s/]+/.exec(body)?.[0];
    if (!tag || ++count > LIMITS.nodes || stack.length > LIMITS.depth) return null;
    const attrs: Record<string, string> = {};
    for (const m of body.slice(tag.length).matchAll(/([\w:.-]{1,60})=(?:"([^"]*)"|'([^']*)')/g)) attrs[local(m[1]!)] = unescape(m[2] ?? m[3] ?? '');
    const node: XmlNode = { tag: local(tag), attrs, kids: [], text: '' };
    top.kids.push(node);
    if (!body.endsWith('/')) stack.push(node);
  }
  return stack.length === 1 && root.kids.length === 1 ? root.kids[0]! : null;
}

/** 子の要素を、名前で引く。 */
export const kid = (n: XmlNode | undefined, tag: string): XmlNode | undefined => n?.kids.find((k) => k.tag === tag);
/** 中の文字。全角と半角はそのままにし、空白だけをそろえる。 */
export const textOf = (n: XmlNode | undefined): string => (n?.text ?? '').replace(/\s+/g, ' ').trim();
/** 額か数。読めなければ `null`。 */
export const numberOf = (n: XmlNode | undefined): number | null => { const s = textOf(n).replace(/,/g, ''); return /^-?\d{1,15}(\.\d{1,6})?$/.test(s) ? Number(s) : null; };
/** 区分の番号（「該当する」の印など）。 */
export const codeOf = (n: XmlNode | undefined): string => textOf(kid(n, 'kubun_CD')) || textOf(n);
const ERA_BASE = [0, 1867, 1911, 1925, 1988, 2018] as const;
/** 元号の年を西暦にする。 */
export function yearOfNode(n: XmlNode | undefined): number | null {
  const [era, yy] = [numberOf(kid(n, 'era')), numberOf(kid(n, 'yy'))];
  return era && yy && ERA_BASE[era] ? ERA_BASE[era] + yy : null;
}
/** 元号の年月（`2024-04`）。 */
export function monthOfNode(n: XmlNode | undefined): string | null {
  const [y, m] = [yearOfNode(n), numberOf(kid(n, 'mm'))];
  return y && m && m >= 1 && m <= 12 ? `${y}-${String(m).padStart(2, '0')}` : null;
}
/** 元号の年月日。 */
export function dayOfNode(n: XmlNode | undefined): string | null {
  const [m, d] = [monthOfNode(n), numberOf(kid(n, 'dd'))];
  return m && d && d >= 1 && d <= 31 ? `${m}-${String(d).padStart(2, '0')}` : null;
}
/** 電話番号や郵便番号のように、分けて書いた欄をつなぐ。 */
export const joined = (n: XmlNode | undefined): string => (n?.kids ?? []).map(textOf).filter(Boolean).join('-');

/** くり返しの 1 件。中にも、くり返しを持てる。 */
export interface ReadItem { one: Record<string, XmlNode>; many: Record<string, ReadItem[]> }
/** 読んだ欄。`one` は 1 つだけの欄、`many` は様式のくり返し。 */
export interface ReadForms { one: Record<string, XmlNode>; many: Record<string, ReadItem[]>; /** 版が違って読まなかった様式 */ refused: string[]; /** 読んだ様式 */ found: string[] }

interface Plan { tag: string; ref?: string; list?: string; version?: number; kids: Plan[] }

/** 短い書き方を、木にする。 */
function planOf(text: string): Plan[] {
  const root: Plan = { tag: '', kids: [] };
  const stack = [root];
  for (const t of text.match(/[^\s()]+|[()]/g)!) {
    if (t === '(') { stack.push(stack.at(-1)!.kids.at(-1)!); continue; }
    if (t === ')') { stack.pop(); continue; }
    const eq = t.indexOf('=');
    if (eq > 0) { stack.at(-1)!.kids.push({ tag: t.slice(0, eq), ref: t.slice(eq + 1), kids: [] }); continue; }
    const [head, version] = t.split('/') as [string, string?];
    const [tag, list] = head.split('*') as [string, string?];
    stack.at(-1)!.kids.push({ tag, ...(list ? { list } : {}), ...(version ? { version: Number(version) } : {}), kids: [] });
  }
  return root.kids;
}

const SECRET = new Set(['number', 'spouseNumber']);

/**
 * 様式の表のとおりに、欄の値を拾う。
 *
 * @param text 書くときと同じ、様式の表
 * @param contents 様式が並ぶ要素
 * @param oldest 様式ごとの、読める古い版。新しい側は、表の版まで（知らない版を推測で読まない）
 */
export function readForms(text: string, contents: XmlNode, oldest: Record<string, number>): ReadForms {
  const out: ReadForms = { one: {}, many: {}, refused: [], found: [] };
  const walk = (plans: readonly Plan[], node: XmlNode, item: ReadItem | null): void => {
    for (const p of plans) {
      const hits = node.kids.filter((k) => k.tag === p.tag);
      if (p.ref !== undefined) {
        const key = p.ref.replace(/^\./, '');
        if (!hits[0] || p.ref.startsWith('@') || SECRET.has(key)) continue;
        const into = p.ref.startsWith('.') ? item?.one : out.one;
        if (into) into[key] ??= hits[0];
        continue;
      }
      for (const hit of hits) {
        if (p.version) {
          const v = Number(hit.attrs['VR']);
          if (!(v >= (oldest[p.tag] ?? p.version) && v <= p.version)) { out.refused.push(p.tag); continue; }
          out.found.push(p.tag);
        }
        if (!p.list) { walk(p.kids, hit, item); continue; }
        const next: ReadItem = { one: {}, many: {} };
        walk(p.kids, hit, next);
        const into = p.list.startsWith('.') ? item?.many : out.many;
        if (into) (into[p.list.replace(/^\./, '')] ??= []).push(next);
      }
    }
  };
  walk(planOf(text), contents, null);
  return out;
}
