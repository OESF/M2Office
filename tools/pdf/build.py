# -*- coding: utf-8 -*-
"""Markdown（仕様書・開発者マニュアル）を印刷用 HTML に変換する。

使い方: python build.py <入力の Markdown> <出力の HTML> [見出しの ID ごとのページの番号の JSON]

仕様書は章ごとのファイルに分けてある。入口（specification.md）の include の行の順につないでから変換する。
"""
import io, json, os, re, sys, html, datetime
import markdown

SRC = sys.argv[1]
OUT = sys.argv[2]

raw = io.open(SRC, encoding='utf-8').read()

# 章ごとのファイルをつなぐ（仕様書 第0.3節 約束 6、ADR-0041）。
# 入口の Markdown に `<!-- include: spec/01-background.md -->` の行があれば、その位置にそのファイルを入れる。
# パスは入口のファイルからの相対。書いてあるファイルが無ければ止める（章の抜けた PDF を作らない）
def expand_includes(text, base):
    def load(m):
        path = os.path.join(base, m.group(1).strip())
        if not os.path.exists(path):
            sys.exit(f'読む順番にあるファイルがありません: {m.group(1).strip()}')
        return io.open(path, encoding='utf-8').read()
    return re.sub(r'^<!--\s*include:\s*(.+?)\s*-->\n?', load, text, flags=re.M)

raw = expand_includes(raw, os.path.dirname(os.path.abspath(SRC)))

# YAML frontmatter を取り出す
meta = {}
m = re.match(r'^---\n(.*?)\n---\n', raw, re.S)
body = raw
if m:
    for line in m.group(1).split('\n'):
        if ':' in line and not line.startswith(' '):
            k, v = line.split(':', 1)
            meta[k.strip()] = v.strip()
    body = raw[m.end():]

# 先頭の H1 と引用ブロックは表紙に回すので本文から除去する
body = re.sub(r'^#\s+.*?\n(\n>.*?\n)*', '', body, count=1, flags=re.S)

md = markdown.Markdown(extensions=['tables', 'fenced_code', 'toc', 'sane_lists', 'attr_list'],
                       extension_configs={'toc': {'toc_depth': '2-3'}})
content = md.convert(body)
# チェック欄の行は、四角だけを出して箇条書きの点を付けない
content = content.replace('<li>□ ', '<li class="check">□ ')
toc = md.toc

title    = meta.get('title', 'specification')
version  = meta.get('version', '')
updated  = meta.get('updated', '')
owner    = meta.get('owner', '')
status   = meta.get('status', '')
subtitle = meta.get('subtitle', '中小企業向け AI エージェントシステム')
version_text = f'{version}（{status}）' if status else version

CSS = """
@page { size: A4; margin: 18mm 16mm 18mm 16mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body {
  font-family: "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Noto Sans CJK JP", sans-serif;
  font-size: 9.5pt; line-height: 1.75; color: #1a1a1a; margin: 0;
  text-align: justify; word-break: normal; line-break: strict;
}
/* 表紙 */
.cover { height: 247mm; display: flex; flex-direction: column; justify-content: center;
         page-break-after: always; text-align: left; }
.cover .rule { width: 56px; height: 4px; background: #0f766e; margin-bottom: 28px; }
.cover h1 { font-size: 30pt; line-height: 1.35; margin: 0 0 10px; border: none; padding: 0; }
.cover .sub { font-size: 11pt; color: #555; margin-bottom: 40px; }
.cover dl { font-size: 10pt; margin: 0; color: #333; }
.cover dt { float: left; width: 90px; clear: left; color: #777; }
.cover dd { margin: 0 0 6px 90px; }
/* 目次 */
.toc { page-break-after: always; }
.toc h2 { font-size: 16pt; border: none; margin: 0 0 16px; padding: 0; page-break-before: auto; }
.toc ul { list-style: none; padding-left: 0; margin: 0; }
.toc ul ul { padding-left: 1.4em; }
.toc li { margin: 3px 0; font-size: 9.5pt; line-height: 1.6; }
.toc ul ul li { font-size: 8.5pt; color: #555; }
.toc a { color: #1a1a1a; text-decoration: none; }
/* 見出し */
h1, h2, h3, h4, h5 { font-weight: 600; line-height: 1.4; text-align: left; }
h2 { font-size: 17pt; margin: 0 0 18px; padding: 0 0 8px; border-bottom: 2.5px solid #0f766e;
     page-break-before: always; page-break-after: avoid; }
h3 { font-size: 12.5pt; margin: 22px 0 9px; padding-left: 9px; border-left: 4px solid #0f766e;
     page-break-after: avoid; }
h4 { font-size: 10.5pt; margin: 16px 0 7px; color: #0f766e; page-break-after: avoid; }
h5 { font-size: 10pt; margin: 14px 0 6px; color: #334155; page-break-after: avoid; }
p { margin: 8px 0; orphans: 2; widows: 2; }
strong { font-weight: 600; }
/* 図（運営者マニュアルの構成図など）。本文の幅に合わせ、ページの途中で切らない */
p > img { display: block; width: 100%; height: auto; margin: 10px 0; break-inside: avoid; }
/* 表 */
table { border-collapse: collapse; width: 100%; margin: 12px 0; font-size: 8.5pt;
        page-break-inside: auto; }
thead { display: table-header-group; }
tr { page-break-inside: avoid; page-break-after: auto; }
th, td { border: 1px solid #c8cdd2; padding: 5px 7px; text-align: left; vertical-align: top;
         line-height: 1.6; }
th { background: #eef2f3; font-weight: 600; }
tbody tr:nth-child(even) { background: #fafbfb; }
/* コード・図版
   罫線素片は Menlo の半角幅で描き、日本語は 120% に拡大した和文フォントを当てて
   「和文 1 文字 = 欧文 2 文字」の桁を合わせる。 */
@font-face {
  font-family: 'MonoJPFallback';
  src: local('Noto Sans Mono CJK JP Regular'), local('NotoSansMonoCJKjp-Regular'),
       local('Hiragino Kaku Gothic ProN W3');
  size-adjust: 120.41%;
}
pre { font-family: Menlo, 'MonoJPFallback', monospace;
      font-size: 8.5pt; line-height: 1.2; background: #f6f8f8; border: 1px solid #dfe5e5;
      border-radius: 3px; padding: 10px 12px; white-space: pre; overflow: hidden;
      page-break-inside: avoid; margin: 12px 0;
      font-kerning: none; font-variant-ligatures: none; letter-spacing: 0;
      font-feature-settings: 'kern' 0, 'liga' 0, 'calt' 0, 'palt' 0; }
code { font-family: Menlo, 'MonoJPFallback', monospace; font-size: 8.5pt;
       background: #f0f3f3; padding: 1px 4px; border-radius: 2px; }
pre code { background: none; padding: 0; font-size: inherit; }
/* 引用・リスト・区切り */
blockquote { border-left: 3px solid #0f766e; background: #f5f9f9; margin: 12px 0;
             padding: 8px 14px; color: #33413f; font-size: 9pt; page-break-inside: avoid; }
ul, ol { margin: 8px 0; padding-left: 1.6em; }
li { margin: 3px 0; }
li.check { list-style: none; margin-left: -1.2em; padding-left: 1.4em; text-indent: -1.4em; }
hr { display: none; }
a { color: #0f766e; text-decoration: none; }
"""

# 図の無い文書（開発者マニュアル）では、はみ出すコードの行を折り返す。
# 仕様書は図の桁を保つため折り返さない（はみ出さない幅で図を書いている）
if meta.get('wrap_code') == 'true':
    CSS += "pre { white-space: pre-wrap; overflow-wrap: anywhere; text-align: left; }\n"

# 大きい字（large）は、慣れない人が手に持って読む冊子。表紙・目次・章の見出しは残し、本文と表の字を配る紙と同じ大きさにする
if meta.get('large') == 'true':
    CSS += "body { font-size: 11pt; } table { font-size: 10pt; } blockquote { font-size: 10.5pt; } h3 { font-size: 14pt; } h4 { font-size: 11.5pt; } .toc li { font-size: 10.5pt; } .toc ul ul li { font-size: 9.5pt; }"
    # 縦に長い画面の見本で、見出しだけのページが残らないように、図の高さを抑える
    CSS += " p > img { width: auto; max-width: 100%; max-height: 175mm; margin: 10px auto; }\n"
    # 題を「ユーザーマニュ／アル」のように語の途中で折らず、空白の所で折る
    CSS += ".cover h1 { word-break: keep-all; }\n"

# ページの番号（pages）は、印刷して引く冊子。ページの下と目次に番号を出す。目次の番号は 2 度めに組むときに渡される（1 度めは同じ幅の空き）
if meta.get('pages') == 'true':
    CSS += "@page { @bottom-center { content: counter(page); font-size: 9pt; color: #555; } } @page :first { @bottom-center { content: none; } }\n"
    CSS += ".toc li a { display: flex; align-items: baseline; gap: 6px; } .toc li a::before { content: ''; order: 1; flex: 1; border-bottom: 1px dotted #aab4b4; } .toc .pg { order: 2; width: 2.4em; text-align: right; font-variant-numeric: tabular-nums; }\n"
    CSS += ".cover h1 { word-break: keep-all; }\n"
    CSS += "th { min-width: 3.6em; }\n"
    # 手で書き込む表（中身の 3 分の 1 以上が空の表）は、欄を同じ幅に広げて行を高くし、ページの途中で切らない
    CSS += "table.fill { table-layout: fixed; page-break-inside: avoid; } table.fill td { height: 9mm; } table.keep { page-break-inside: avoid; } ol { padding-left: 2em; }\n"

    def fill(m):
        cells = re.findall(r'<td[^>]*>(.*?)</td>', m.group(0), re.S)
        blank = sum(1 for c in cells if not c.strip())
        parts_row = '<strong>' in m.group(0) and '#ch' in m.group(0)  # 章の対応の表の、部の見出しの行は書き込む欄ではない
        if cells and blank * 3 >= len(cells) and not parts_row:
            return m.group(0).replace('<table>', '<table class="fill">', 1)
        # 短い表は、1 行だけが次のページに残らないように、まとめて送る
        return m.group(0).replace('<table>', '<table class="keep">', 1) if m.group(0).count('<tr>') <= 10 else m.group(0)
    content = re.sub(r'<table>.*?</table>', fill, content, flags=re.S)
    page_of = json.load(io.open(sys.argv[3], encoding='utf-8')) if len(sys.argv) > 3 else {}
    toc = re.sub(r'<a href="#([^"]+)">(.*?)</a>', lambda m: f'<a href="#{m.group(1)}"><span>{m.group(2)}</span><span class="pg">{page_of.get(m.group(1), "")}</span></a>', toc)

# 書体を軽く埋め込む組み方（embed）は、リポジトリとリリースに入れる PDF。Mac の和文の書体は字の形が 1 つずつ図として入り、6 倍ほどの大きさになる。
# 帳票の書体（assets/fonts の Noto Sans JP。TrueType）なら使った字だけの書体として入る。無い字だけ Mac の書体で補う
if meta.get('embed') == 'true':
    fonts = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', 'assets', 'fonts'))
    CSS += f"""@font-face {{ font-family: 'M2JP'; src: url('file://{fonts}/NotoSansJP-Regular.ttf'); font-weight: 400; }}
@font-face {{ font-family: 'M2JP'; src: url('file://{fonts}/NotoSansJP-Bold.ttf'); font-weight: 600 700; }}
body {{ font-family: 'M2JP', 'Hiragino Sans', sans-serif; }}
pre, code {{ font-family: Menlo, 'M2JP', 'Hiragino Sans'; }}
pre .jp {{ font-family: 'M2JP', 'Hiragino Sans'; font-size: 120.41%; line-height: 0; }}
p > svg {{ display: block; width: 100%; height: auto; margin: 10px 0; break-inside: avoid; }}
svg text, svg tspan {{ font-family: 'M2JP', 'Hiragino Sans', sans-serif !important; }}
"""
    # コードの中の和文は、欧文 2 文字の幅にそろえる。@font-face の size-adjust で拡大すると字の形が図として入ってしまうので、文字の大きさで拡大する
    def widen(m):
        return re.sub(r'(<[^>]+>)|([\u3000-\u30ff\u3400-\u9fff\uff00-\uff60]+)', lambda x: x.group(1) or f'<span class="jp">{x.group(2)}</span>', m.group(0))
    content = re.sub(r'<pre>.*?</pre>', widen, content, flags=re.S)
    # 図も本文と同じ書体で組めるように、読み込む図ではなく HTML の中の図にする
    content = re.sub(r'<img alt="[^"]*" src="file://([^"]+\.svg)" ?/?>', lambda m: io.open(m.group(1), encoding='utf-8').read(), content)

# 配る紙（leaflet）は 1 章だけの手引き。表紙と目次を付けず、題を 1 ページめの上に置き、字を大きくする（慣れない人が手に持って読む）
if meta.get('leaflet') == 'true':
    CSS += """body { font-size: 11pt; } table { font-size: 10pt; } td:first-child { min-width: 7em; } h2 { display: none; } h3 { font-size: 14pt; } h4 { font-size: 11.5pt; }
.leaflet h1 { font-size: 24pt; margin: 0 0 4px; } .leaflet p { color: #555; margin: 0 0 14px; padding-bottom: 10px; border-bottom: 2.5px solid #0f766e; }
"""
    front = f'<header class="leaflet"><h1>{html.escape(title)}</h1><p>{html.escape(subtitle)}（{html.escape(updated)}）</p></header>'
else:
    front = f"""<section class="cover">
  <div class="rule"></div>
  <h1>{html.escape(title)}</h1>
  <div class="sub">{html.escape(subtitle)}</div>
  <dl>
    <dt>版</dt><dd>{html.escape(version_text)}</dd>
    <dt>最終更新</dt><dd>{html.escape(updated)}</dd>
    {f'<dt>作成</dt><dd>{html.escape(owner)}</dd>' if owner else ''}
  </dl>
</section>
<section class="toc"><h2>目次</h2>{toc}</section>"""

doc = f"""<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8">
<title>{html.escape(title)}</title>
<style>{CSS}</style></head><body>
{front}
{content}
</body></html>"""

io.open(OUT, 'w', encoding='utf-8').write(doc)
print('HTML 生成:', OUT, f'({len(doc):,} バイト)')
