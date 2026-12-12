/**
 * @file 文書の本文（Markdown）を、Google ドキュメントに取り込ませる HTML に直す（仕様書 第14.3.4節「ドキュメント」）。
 *
 * Google ドライブは HTML を取り込むと、見出し・太字・箇条書き・表をドキュメントの書式にする。
 * 推論が書く本文は Markdown なので、そのまま文字で入れると `##` や `**` が記号のまま残る。
 *
 * 扱う書き方: 見出し（`#`〜`######`）・段落・太字（`**…**`）・行の中のコード（`` `…` ``）・リンク（`[文字](https://…)`）・
 * 箇条書き（`-`・`*`・`+`。字下げで入れ子）・番号（`1.`）・引用（`>`）・表（見出しのすぐ次に `|---|` の行）・
 * コードの囲み（```）・区切り線（`---`）。**中身の文字はすべてエスケープする**（本文に HTML が書かれていても、文字として入れる）。
 *
 * 見た目（`DocHtmlStyle`）を渡すと、色・書体・余白を書式として付ける（報告の書き出しの体裁。仕様書 第52.3.1節）。
 * 渡さなければ飾りを付けず、Google の標準の書式のままにする（業務が作る文書は会社のテンプレートで見た目を決めるため）。
 */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 文書の見た目。色は `#rrggbb`。 */
export interface DocHtmlStyle {
  /** 見出しとリンクの色。 */
  heading: string;
  /** 本文の色。 */
  text: string;
  /** 表の見出しの行の塗り。 */
  headFill: string;
  /** 表の見出しの行の文字。 */
  headText: string;
  /** 表の本文の 1 行おきの塗り・引用とコードの囲みの塗り。 */
  band: string;
  /** 枠線と区切り線。 */
  border: string;
  /** 和文の書体（Google ドキュメントにある名前）。 */
  font: string;
}

/** 要素ごとの書式（`style` の属性）。見た目が無ければ付けない。 */
function css(tag: string, st: DocHtmlStyle | undefined, extra = ''): string {
  if (!st) return '';
  const body = `font-family:'${st.font}',sans-serif;color:${st.text};font-size:10.5pt;line-height:1.6`;
  const heading = (size: number, top: number) => `font-family:'${st.font}',sans-serif;color:${st.heading};font-size:${size}pt;font-weight:bold;margin:${top}pt 0 6pt 0`;
  const rules: Record<string, string> = {
    p: `${body};margin:0 0 8pt 0`,
    h1: heading(18, 20),
    h2: `${heading(14, 18)};border-bottom:1px solid ${st.border};padding-bottom:3pt`,
    h3: heading(12, 14),
    h4: heading(11, 12),
    h5: heading(10.5, 10),
    h6: heading(10.5, 10),
    li: body,
    table: 'border-collapse:collapse;width:100%;margin:4pt 0 10pt 0',
    th: `font-family:'${st.font}',sans-serif;background-color:${st.headFill};color:${st.headText};font-size:10pt;font-weight:bold;text-align:left;padding:5pt 7pt;border:1px solid ${st.border}`,
    td: `font-family:'${st.font}',sans-serif;color:${st.text};font-size:10pt;padding:5pt 7pt;border:1px solid ${st.border};vertical-align:top`,
    blockquote: `border-left:3px solid ${st.heading};background-color:${st.band};margin:6pt 0;padding:4pt 10pt`,
    pre: `font-family:'Roboto Mono',monospace;font-size:9pt;background-color:${st.band};padding:6pt`,
    hr: `border:none;border-top:1px solid ${st.border}`,
    a: `color:${st.heading}`,
  };
  const rule = rules[tag];
  return rule ? ` style="${rule}${extra}"` : '';
}

/** 行の中の書式。エスケープしてから、太字・コード・リンクだけを書式にする。 */
function inline(text: string, st?: DocHtmlStyle): string {
  const codes: string[] = [];
  // コードの中は書式にしない。先に取り出して、最後に戻す
  let s = text.replace(/`([^`]+)`/g, (_m, c: string) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s);
  s = s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
  // リンクは http(s) だけを押せるようにする
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, t: string, u: string) => `<a href="${u}"${css('a', st)}>${t}</a>`);
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `<code>${esc(codes[Number(i)] ?? '')}</code>`);
}

/** 箇条書きの 1 行。字下げ（空白の数）と、番号つきかどうか。 */
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

/**
 * Markdown を HTML にする。
 *
 * @param style 見た目。省略すると飾りを付けない
 * @returns `<html>` で包んだ HTML。Google ドライブに `text/html` として取り込ませる
 */
export function markdownToDocHtml(markdown: string, style?: DocHtmlStyle): string {
  const st = style;
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length > 0) out.push(`<p${css('p', st)}>${para.map((x) => inline(x, st)).join('<br>')}</p>`);
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.trim()) { flush(); continue; }

    const fence = /^\s*```/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]!); i++) body.push(lines[i]!);
      out.push(`<pre${css('pre', st)}>${esc(body.join('\n'))}</pre>`);
      continue;
    }
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) { flush(); const n = h[1]!.length; out.push(`<h${n}${css(`h${n}`, st)}>${inline(h[2]!, st)}</h${n}>`); continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flush(); out.push(`<hr${css('hr', st)}>`); continue; }

    // 表: 見出しの行のすぐ次に区切りの行
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!)) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.includes('|') && lines[i]!.trim(); i++) rows.push(cells(lines[i]!));
      i--;
      // 本文の行は 1 行おきに薄く塗る（見た目があるときだけ）
      const td = (k: number) => css('td', st, st && k % 2 === 1 ? `;background-color:${st.band}` : '');
      out.push(
        st ? `<table${css('table', st)}>` : '<table border="1" style="border-collapse:collapse">',
        `<tr>${head.map((c) => `<th${css('th', st)}>${inline(c, st)}</th>`).join('')}</tr>`,
        ...rows.map((r, k) => `<tr>${head.map((_c, j) => `<td${td(k)}>${inline(r[j] ?? '', st)}</td>`).join('')}</tr>`),
        '</table>',
      );
      continue;
    }

    if (/^\s*>/.test(line)) {
      flush();
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]!); i++) body.push(lines[i]!.replace(/^\s*>\s?/, ''));
      i--;
      out.push(`<blockquote${css('blockquote', st)}>${markdownToDocHtml(body.join('\n'), st).replace(/^<html><body>|<\/body><\/html>$/g, '')}</blockquote>`);
      continue;
    }

    if (LIST.test(line)) {
      flush();
      const items: { indent: number; ordered: boolean; text: string }[] = [];
      for (; i < lines.length; i++) {
        const m = LIST.exec(lines[i]!);
        if (!m) break;
        items.push({ indent: m[1]!.replace(/\t/g, '  ').length, ordered: /\d/.test(m[2]!), text: m[3]! });
      }
      i--;
      out.push(renderList(items, st));
      continue;
    }
    para.push(line.trim());
  }
  flush();
  return `<html><body>${out.join('\n')}</body></html>`;
}

/** 箇条書きを入れ子の `<ul>`・`<ol>` にする。字下げが深くなったら、1 つ前の項目の下に入れる。 */
function renderList(items: { indent: number; ordered: boolean; text: string }[], st?: DocHtmlStyle): string {
  let html = '';
  const stack: { indent: number; tag: 'ul' | 'ol' }[] = [];
  for (const it of items) {
    const tag = it.ordered ? 'ol' : 'ul';
    while (stack.length > 0 && it.indent < stack[stack.length - 1]!.indent) html += `</li></${stack.pop()!.tag}>`;
    const top = stack[stack.length - 1];
    if (!top || it.indent > top.indent) {
      html += `<${tag}>`;
      stack.push({ indent: it.indent, tag });
    } else {
      html += '</li>';
    }
    html += `<li${css('li', st)}>${inline(it.text, st)}`;
  }
  while (stack.length > 0) html += `</li></${stack.pop()!.tag}>`;
  return html;
}
