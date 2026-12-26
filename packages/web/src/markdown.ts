/**
 * @file ヘルプの記事の Markdown を、表示のためのまとまり（見出し・段落・箇条書き）に分ける。
 *
 * 見出し・段落・箇条書き・表・コードの囲み・引用と、行の中のコード・リンク・太字を扱う。
 * 行ごとに読む。見出しの行はそれだけで 1 つのまとまりにするため、見出しのすぐ次の行に箇条書きや段落が
 * 空行なしで続いても崩れない（業務の説明は定義から自動で作り、この書き方になる。仕様書 第6.10.5節）。
 * HTML としては解釈しない。記事に書かれたタグは文字のまま出る。
 *
 * @see docs/help/README.md 記事の書き方
 */

/** 箇条書き。`sub` は項目ごとの入れ子の箇条書き（字下げした行。1 段まで）。入れ子が無ければ持たない。 */
export interface MdList {
  kind: 'ul' | 'ol';
  items: string[];
  sub?: (MdList | undefined)[];
}

/** 表示のまとまり。 */
export type MdBlock =
  | { kind: 'h2' | 'h3'; text: string }
  | { kind: 'p'; text: string }
  | MdList
  | { kind: 'table'; header: string[]; rows: string[][] }
  | { kind: 'code'; lang: string; text: string }
  /** 引用（`>` で始まる行の並び）。**改行を保つ**。承認の画面で、送る本文をそのまま見せるのに使う（仕様書 第9.3.3節）。 */
  | { kind: 'quote'; lines: string[] }
  /** M2Office の画像（承認の画面のカバー画像など）。`/v1/files/{ID}/view` だけを出し、外の画像は読まない。 */
  | { kind: 'image'; alt: string; src: string }
  /**
   * 同じ置き場の図（`![説明](images/名前.png)`。PNG か SVG）。出せるかは、表示する画面が決める（ヘルプの記事。仕様書 第6.10.9.1節。運営者のヘルプ。第23.8.16節「図」）。
   * 出せない画面では、書いたままの行（`line`）を文字で出す。
   */
  | { kind: 'doc-image'; alt: string; name: string; line: string };

/** 行の中の書式。 */
export type MdInline =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'link'; text: string; href: string }
  /** 画面の中の場所（`/inquiries/…` など）。同じタブで開く（仕様書 第6.2.2.1節） */
  | { kind: 'app'; text: string; href: string }
  /** 同じ置き場の記事への参照（運営者のヘルプの章 `05-suspension.md`、ヘルプの記事の ID `start-briefs`）。押して開けるかは、表示する画面が決める（仕様書 第6.10.9節・第23.8.16節） */
  | { kind: 'ref'; text: string; href: string };

const FENCE = /^\s*```\s*([\w-]*)\s*$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/** 表の 1 行を、セルに分ける。コードの中の `|` と、`\|` は区切りにしない。 */
export function splitTableRow(line: string): string[] {
  const t = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (ch === '\\' && t[i + 1] === '|') { cur += '|'; i++; continue; }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) { cells.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

/** 画像の行（`![代わりの文](/v1/files/{ID}/view)`）。 */
const IMAGE_LINE = /^!\[([^\]]*)\]\((\/v1\/files\/[A-Za-z0-9_-]{1,128}\/view)\)$/;
/** 同じ置き場の図の行（`![説明](images/名前.svg)`）。名前は小文字・数字・ハイフンだけ（置き場の外を指させない）。 */
const DOC_IMAGE_LINE = /^!\[([^\]]*)\]\(images\/([a-z0-9][a-z0-9-]{0,63}\.(?:png|svg))\)$/;

/**
 * Markdown を、表示のまとまりに分ける。
 *
 * @param opts.lineBreaks 段落の中の改行を保つ。業務の答え・成果物・送る本文に使う。
 *   ヘルプの記事は、原稿の折り返しを消すために行をつなげる（既定）
 */
export function parseMarkdown(text: string, opts: { lineBreaks?: boolean } = {}): MdBlock[] {
  const blocks: MdBlock[] = [];
  let para: string[] = [];
  let list: MdList | null = null;
  /** いまの箇条書きの字下げ（先頭の空白の数）。これより深い箇条書きの行は、直前の項目の入れ子にする。 */
  let listIndent = 0;
  const flush = () => {
    if (para.length > 0) blocks.push({ kind: 'p', text: para.join(opts.lineBreaks ? '\n' : '') });
    if (list) blocks.push(list);
    para = [];
    list = null;
  };
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.trimEnd();
    // コードの囲み。閉じるまでを、そのまま（書式を解釈せずに）持つ
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !FENCE.test(lines[i]!.trimEnd())) body.push(lines[i++]!);
      blocks.push({ kind: 'code', lang: fence[1] ?? '', text: body.join('\n') });
      continue;
    }
    // 表。見出しの行のすぐ次に区切りの行（|---|---|）があるものだけを表とみなす
    if (TABLE_ROW.test(line) && TABLE_SEP.test(lines[i + 1] ?? '')) {
      flush();
      const header = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) rows.push(splitTableRow(lines[i++]!));
      i--;
      blocks.push({ kind: 'table', header, rows: rows.map((r) => header.map((_, k) => r[k] ?? '')) });
      continue;
    }
    if (line.trim() === '') { flush(); continue; }
    // 1 行だけの画像。M2Office のファイルの画像だけを出す（外の画像を読ませない。仕様書 第32.18.2節）
    const img = IMAGE_LINE.exec(line.trim());
    if (img) {
      flush();
      blocks.push({ kind: 'image', alt: img[1]!, src: img[2]! });
      continue;
    }
    const doc = DOC_IMAGE_LINE.exec(line.trim());
    if (doc) {
      flush();
      blocks.push({ kind: 'doc-image', alt: doc[1]!, name: doc[2]!, line: line.trim() });
      continue;
    }
    // 引用。続く行も `>` で始まるかぎり 1 つのまとまりにし、行の区切りを保つ
    if (/^\s*>/.test(line)) {
      flush();
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) quoted.push(lines[i++]!.replace(/^\s*> ?/, '').trimEnd());
      i--;
      blocks.push({ kind: 'quote', lines: quoted });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      // 記事の題名は画面の見出し（h1）が持つため、本文の # と ## はどちらも h2 にする。
      // 業務の答えは #### 以下も使うため、3 段より深いものは h3 にまとめる
      blocks.push({ kind: h[1]!.length >= 3 ? 'h3' : 'h2', text: h[2]!.trim() });
      continue;
    }
    const ul = /^(\s*)[-*]\s+(.*)$/.exec(line);
    const ol = /^(\s*)\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      const kind = ul ? 'ul' : 'ol';
      const indent = (ul ?? ol)![1]!.length;
      const item = (ul ?? ol)![2]!;
      // 字下げした箇条書きは、直前の項目の入れ子にする（「1. 見積書 ／   - 期限: …」）。
      // 入れ子を別の箇条書きにすると、番号がすべて「1.」になる（2026-09-25 に承認の画面で確認）
      if (list && indent > listIndent && list.items.length > 0) {
        list.sub ??= [];
        const at = list.items.length - 1;
        const nested = (list.sub[at] ??= { kind, items: [] });
        nested.items.push(item);
        continue;
      }
      if (para.length > 0) { blocks.push({ kind: 'p', text: para.join(opts.lineBreaks ? '\n' : '') }); para = []; }
      if (list && list.kind !== kind) { blocks.push(list); list = null; }
      if (!list) { list = { kind, items: [] }; listIndent = indent; }
      list.items.push(item);
      continue;
    }
    // 箇条書きの途中の、字下げした続きの行は、直前の項目につなげる
    if (list && /^\s+/.test(raw)) {
      list.items[list.items.length - 1] += (opts.lineBreaks ? '\n' : '') + line.trim();
      continue;
    }
    if (list) { blocks.push(list); list = null; }
    para.push(line.trim());
  }
  flush();
  return blocks;
}

/**
 * 画面の中の場所（`/` で始まる相対の場所）として押せるようにしてよいか（仕様書 第6.2.2.1節）。
 *
 * @remarks
 * `//` で始まるもの（ほかのサイト）と、`?`・`#` を含むものは許さない。外から取った文の中のリンクが、
 * 画面を開いたときの動きを変えられないようにするため（不変則 I-6）。画面は開いただけでは何も書き込まない
 *
 * @param href リンクの行き先
 */
export function isAppPath(href: string): boolean {
  return /^\/(?!\/)[\w\-.~%/]*$/.test(href);
}

/**
 * 行の中の書式（コード・リンク・太字）を読む。
 *
 * @remarks
 * コードの中は書式を解釈しない。リンクは `http(s)://` と `mailto:` と、画面の中の場所（{@link isAppPath}。`app`）を押せるようにし、
 * リポジトリの中のファイルへの相対のリンクは、画面からは開けないため文字だけを出す。
 * ただし同じ置き場の Markdown のファイル（`05-suspension.md`）への参照は `ref` として返す（開けるかは表示する画面が決める）。
 */
export function parseInline(s: string): MdInline[] {
  const out: MdInline[] = [];
  // 最後の選択肢は、文の中にそのまま書かれた URL（仕様書 第6.2.2.1節）。http(s) だけを押せるようにする。
  // 空白・括弧・引用符・日本語の句読点と閉じ括弧で終わりとみなす（「…/edit）。」の「）。」を含めない）
  const re = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|(https?:\/\/[^\s<>"'()（）「」『』【】、。，．\u3000]+)/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index! > last) out.push({ kind: 'text', text: s.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ kind: 'code', text: m[1] });
    else if (m[2] !== undefined) {
      const href = m[3]!;
      out.push(/^(https?:\/\/|mailto:)/i.test(href) ? { kind: 'link', text: m[2], href }
        : isAppPath(href) ? { kind: 'app', text: m[2], href }
        : /^[\w-]+\.md$|^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(href) ? { kind: 'ref', text: m[2], href } : { kind: 'text', text: m[2] });
    } else if (m[4] !== undefined) out.push({ kind: 'strong', text: m[4] });
    else {
      // 文の終わりの「.」「,」などは URL に含めない
      const url = m[5]!.replace(/[.,;:!?]+$/, '');
      out.push({ kind: 'link', text: url, href: url });
      last = m.index! + url.length;
      continue;
    }
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ kind: 'text', text: s.slice(last) });
  return out;
}
