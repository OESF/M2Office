/**
 * @file 推論の答えに混じった HTML のタグを、同じ意味の Markdown の書式に読み替える（仕様書 第6.2.2.1節「HTML」、ADR-0218）。
 *
 * 推論には「書式は Markdown で書く」と指示しているが、見出しなどをタグで書くことがある。画面は HTML を解釈しないため（不変則 I-6）、
 * そのままでは `<h3>` が文字で出る。ここでは決まったタグを**文字の並びとして**読み替えるだけで、HTML としては動かさない。
 * 画面と、Chat へ返す秘書の答え（core）の両方で使うため、ここに置く。
 */

/** 読み替えるタグ。飾りの属性が付いたものは、ページの HTML とみなして読み替えない（`a` の `href` だけを読む）。 */
const KNOWN = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'strong', 'b', 'em', 'i', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a']);
/** 開きと閉じが同じ行にあるときだけ読み替えるタグ（離れた所の片方どうしを組にしない）。 */
const ONE_LINE = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'a']);
/** これがあれば、書式ではなく HTML の文書そのもの（作ったページのソースなど）とみなして、何も変えない。 */
const DOCUMENT = /<(?:!doctype|html|head|body|script|style|div|section|article|iframe|svg|form)\b/i;
/** リンクにする行き先。画面の中の場所（`/`）と、ブリーフのリンクの印（`link:1a2b3c4d`。第9.5.5.1.4節）を含む。押せるかは画面の読み取りが決める。 */
const LINKABLE = /^(?:https?:\/\/|\/(?!\/)|link:)[^()\s]+$/i;
/** コード（`…`）か、タグの形をしたもの。 */
const TOKEN = /`[^`\n]*`|<(\/?)([a-z][a-z0-9]{0,9})([^<>]{0,500})>/gi;

interface Token {
  kind: 'text' | 'open' | 'close' | 'br';
  /** 元の文字。組にならないタグは、このまま出す。 */
  raw: string;
  name: string;
  href: string;
  /** 開きと閉じの組ができたか。 */
  paired: boolean;
  /** ここまでの改行の数（同じ行かを見る）。 */
  line: number;
}

/** 文字の並びを、文とタグに分け、開きと閉じを組にする。 */
function tokenize(text: string): Token[] {
  const out: Token[] = [];
  const stack: Token[] = [];
  const waiting = new Map<string, number>();
  let line = 0;
  const push = (kind: Token['kind'], raw: string, name = '', href = ''): Token => {
    const t: Token = { kind, raw, name, href, paired: false, line };
    out.push(t);
    for (const ch of raw) if (ch === '\n') line += 1;
    return t;
  };
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m[2] === undefined) continue; // コードの中は読まない
    const name = m[2].toLowerCase();
    const rest = m[3]!.trim().replace(/\/$/, '').trim();
    if (name !== 'br' && !KNOWN.has(name)) continue;
    const href = name === 'a' && !m[1] ? /^href\s*=\s*["']([^"'\s]+)["']/i.exec(rest)?.[1] ?? '' : '';
    if (rest && !href) continue;
    if (m.index > last) push('text', text.slice(last, m.index));
    last = m.index + m[0].length;
    if (name === 'br') { push('br', m[0]); continue; }
    if (!m[1]) {
      stack.push(push('open', m[0], name, href.replaceAll('&amp;', '&')));
      waiting.set(name, (waiting.get(name) ?? 0) + 1);
      continue;
    }
    const close = push('close', m[0], name);
    if (!waiting.get(name)) continue;
    // 間に残った閉じの無いタグは、組にせず文字のまま出す
    for (;;) {
      const open = stack.pop()!;
      waiting.set(open.name, waiting.get(open.name)! - 1);
      if (open.name !== name) continue;
      if (!ONE_LINE.has(name) || open.line === close.line) { open.paired = true; close.paired = true; close.href = open.href; }
      break;
    }
  }
  if (last < text.length) push('text', text.slice(last));
  return out;
}

/** 改行を空白 1 つにする（見出し・箇条書き・表の中。1 行に収めるため）。 */
const oneLine = (s: string): string => (s.includes('\n') ? s.split('\n').map((l) => l.trim()).filter(Boolean).join(' ') : s);

/** 文とタグの並びを、Markdown の文にする。 */
function render(tokens: Token[]): string {
  const out: string[] = [];
  /** 終わりに続いている改行の数。文の先頭は、空行の後と同じに扱う。 */
  let newlines = 2;
  let cell: string[] | null = null;
  let rows: string[][] = [];
  let tableDepth = 0;
  let inItem = 0;
  let inHeading = false;
  const lists: { ordered: boolean; n: number }[] = [];
  const write = (s: string): void => {
    if (!s) return;
    if (cell) { cell.push(s); return; }
    out.push(s);
    let n = 0;
    while (n < s.length && s[s.length - 1 - n] === '\n') n += 1;
    newlines = n === s.length ? newlines + n : n;
  };
  /** 行の頭（`want` = 1）か、空行の後（2）までそろえる。表のマスの中では改行しない。 */
  const breakTo = (want: number): void => { if (!cell && newlines < want) write('\n'.repeat(want - newlines)); };

  for (const t of tokens) {
    if (t.kind === 'text') {
      // 一覧と表の、タグの間の空白は書式ではない
      if (!t.raw.trim() && ((lists.length > 0 && inItem < lists.length) || (tableDepth > 0 && !cell))) continue;
      write(cell || inItem > 0 || inHeading ? oneLine(t.raw) : t.raw);
      continue;
    }
    if (t.kind === 'br') { write(cell || inHeading || inItem > 0 ? ' ' : '\n'); continue; }
    if (!t.paired) { write(t.raw); continue; }
    const open = t.kind === 'open';
    const { name } = t;
    if (name === 'strong' || name === 'b') { if (!inHeading) write('**'); }
    else if (name === 'a') {
      if (LINKABLE.test(t.href)) write(open ? '[' : `](${t.href})`);
    } else if (name === 'table') {
      if (open) { if (tableDepth++ === 0) rows = []; continue; }
      if (--tableDepth > 0) continue;
      cell = null;
      const width = Math.max(0, ...rows.map((r) => r.length));
      if (width === 0) continue;
      const line = (r: string[]) => `| ${Array.from({ length: width }, (_, k) => r[k] ?? '').join(' | ')} |\n`;
      breakTo(2);
      write(line(rows[0]!) + `|${'---|'.repeat(width)}\n` + rows.slice(1).map(line).join(''));
      write('\n');
    } else if (tableDepth > 0) {
      if (tableDepth > 1) continue;
      if (name === 'tr' && open) rows.push([]);
      if (name !== 'td' && name !== 'th') continue;
      if (open) cell = [];
      else if (cell) {
        const value = cell.join('').trim().replaceAll('|', '\\|');
        cell = null;
        if (rows.length === 0) rows.push([]);
        rows[rows.length - 1]!.push(value);
      }
    } else if (/^h\d$/.test(name)) {
      if (inItem > 0) continue;
      inHeading = open;
      breakTo(2);
      if (open) write(`${'#'.repeat(Number(name[1]))} `);
    } else if (name === 'p') {
      if (inItem === 0) breakTo(2);
    } else if (name === 'ul' || name === 'ol') {
      if (open) { if (lists.length === 0) breakTo(2); lists.push({ ordered: name === 'ol', n: 0 }); }
      else { lists.pop(); if (lists.length === 0) breakTo(2); }
    } else if (name === 'li') {
      inItem += open ? 1 : -1;
      const list = lists.at(-1);
      if (!open || !list) continue;
      breakTo(1);
      list.n += 1;
      // 番号の下の一覧も入れ子と読めるよう、字下げは 3 つにそろえる
      write(`${'   '.repeat(lists.length - 1)}${list.ordered ? `${list.n}.` : '-'} `);
    }
  }
  return out.join('');
}

/**
 * 推論の答えの中の決まったタグ（見出し・段落・改行・太字・一覧・表・リンク）を、Markdown の書式に読み替える。
 *
 * @remarks
 * **推論が本人に向けて書いた答えを見せるときにだけ使う。** 承認の画面で見せる送る本文や、公開する記事には使わない
 * （実際に送る文と、画面に出る文が食い違うため）。
 * コード・引用の中、開きと閉じがそろわないタグ、知らないタグは文字のまま残す。HTML の文書そのものなら何も変えない。
 * リンクにするのは `http(s)://` と画面の中の場所だけで、ほかは文字だけが残る。
 *
 * @param text 推論の答え
 * @returns 読み替えた文。タグが無ければ元の文のまま
 */
export function answerTagsToMarkdown(text: string): string {
  if (!text.includes('<')) return text;
  const out: string[] = [];
  let part: string[] = [];
  const flush = (): void => {
    if (part.length === 0) return;
    const s = part.join('\n');
    part = [];
    if (!s.includes('<') || DOCUMENT.test(s)) { out.push(s); return; }
    const tokens = tokenize(s);
    out.push(tokens.some((t) => t.paired || t.kind === 'br') ? render(tokens) : s);
  };
  let fenced = false;
  for (const line of text.split('\n')) {
    const head = line.trimStart();
    const fence = head.startsWith('```');
    if (fenced || fence || head.startsWith('>')) {
      flush();
      out.push(line);
      if (fence) fenced = !fenced;
    } else part.push(line);
  }
  flush();
  return out.join('\n');
}
