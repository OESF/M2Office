# 仕様書・開発者マニュアルの PDF 生成

`specification.md` と開発者マニュアル（`docs/developer/*.md`）から印刷用の PDF を作ります。

仕様書は章ごとのファイル（`spec/`）に分けてあります（ADR-0041）。`build.py` は入口の `specification.md` にある
`<!-- include: spec/… -->` の行の順に各章をつないでから変換するため、使い方は分ける前と同じです。

## 前提

| 項目 | 内容 |
|---|---|
| Python | 3.9 以上 |
| python-markdown | `pip install markdown` |
| Google Chrome | PDF の書き出しに使う（macOS の既定の場所を想定） |
| フォント | ヒラギノ角ゴ ProN、Noto Sans Mono CJK JP |

## 使い方

```bash
python3 tools/pdf/build.py specification.md /tmp/specification.html
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --headless=new --disable-gpu --no-sandbox --no-pdf-header-footer \
  --run-all-compositor-stages-before-draw --virtual-time-budget=25000 \
  --print-to-pdf=specification.pdf "file:///tmp/specification.html"
```

生成された `specification.pdf` は版管理の対象外です（生成物のため）。

## 開発者マニュアルを 1 冊の PDF にする

```bash
npm run docs:manual-pdf    # → docs/developer/developer-manual.pdf
npm run docs:crew-guide-pdf   # → docs/crew-guide/crew-guide.pdf（クルー開発ガイド）
npm run docs:integrator-pdf   # → docs/integrator-guide/integrator-guide.pdf（導入・開発ガイド）
```

ほかのマニュアルも同じ道具で作ります（名前は `build_manual.py` の先頭の説明）。

Markdown は章ごとに分けたまま保守し、配布と通読のときだけ 1 本にまとめます。
`build_manual.py` が次を行ってから `build.py` と Chrome で PDF にします。

| 処理 | 内容 |
|---|---|
| つなぐ | README（「はじめに」）と `01-`〜`09-` の章を番号順につなぐ。章を足せば自動で入る |
| 見出し | 1 段下げて、章ごとに改ページする |
| リンク | 章どうしのリンクは PDF の中のリンクに、リポジトリのファイルへのリンクはパスの表記に直す |
| コード | はみ出す行を折り返す（仕様書は図の桁を保つため折り返さない） |

生成された `developer-manual.pdf`・`crew-guide.pdf`・`integrator-guide.pdf` も版管理の対象外です。

## ファイル

| ファイル | 役割 |
|---|---|
| `build.py` | Markdown を印刷用 HTML に変換する。表紙・目次・CSS を含む |
| `build_manual.py` | 開発者マニュアルの各章を 1 冊にまとめて PDF にする |
| `diagrams.py` | アスキーアートを桁を揃えて組むための補助 |
| `build_diagrams.py` | 仕様書に載せる図版の定義 |
| `apply.py` | 組み直した図版を `specification.md` へ反映する |

## 組版で気をつけている点

| 項目 | 対応 |
|---|---|
| 和文と欧文の桁合わせ | 罫線素片は Menlo（半角）、和文は 120.41% に拡大して 2 : 1 に揃える |
| 縦線の途切れ | コードブロックの行間を 1.2 に詰める |
| 文字送りのずれ | `font-kerning: none` などでカーニングを無効にする |
| 表のページ跨ぎ | ヘッダー行を各ページで繰り返す |

図版を追加・変更するときは `build_diagrams.py` に定義を足し、`apply.py` で反映します。
桁は自動で揃うため、手で数える必要はありません。

**注意（仕様書 第 0.26.0 版以降）**: その後に加えた図（マスター管理画面・ダッシュボードなど）は、
`build_diagrams.py` を通さず、仕様書に直接書いています（桁は文字幅を計算して揃えています）。
`apply.py` は仕様書の図の数と定義の数が一致しないと止まるため、**いまは使いません**。
PDF を作るだけなら、上の「使い方」の 2 つのコマンドで足ります。
図を直すときは、罫線素片以外に幅の曖昧な文字（`●` `○` `□` `→` `…` など）を使わないでください。
PDF の書体では全角で描かれ、桁がずれます。

## ユーザーマニュアル（人事・給与・在庫管理・サイトのチャット・経費の精算・会計）を 1 冊の PDF にする

```bash
npm run docs:hr-manual-pdf          # → docs/manual/hr-payroll/hr-payroll-manual.pdf
npm run docs:inventory-manual-pdf   # → docs/manual/inventory/inventory-manual.pdf
npm run docs:site-chat-manual-pdf   # → docs/manual/site-chat/site-chat-manual.pdf
npm run docs:expenses-manual-pdf    # → docs/manual/expenses/expenses-manual.pdf と、アカウントの無い人に配る expenses-phone.pdf
npm run docs:accounting-manual-pdf  # → docs/manual/accounting/accounting-manual.pdf
npm run docs:crm-manual-pdf         # → docs/manual/crm/crm-manual.pdf
npm run docs:projects-manual-pdf    # → docs/manual/projects/projects-manual.pdf
npm run docs:self-host-pdf          # → docs/self-host/self-host.pdf（自社サーバー ガイド）
```

`build_manual.py` の最初の引数でマニュアルを選びます（`developer`・`hr-payroll`・`inventory`・`site-chat`・`expenses`・`expenses-phone`・`accounting`・`crm`・`projects`）。つなぎ方は開発者マニュアルと同じで、
`docs/manual/<名前>/` の README（「はじめに」）と `01-` から始まる章を番号順につなぎます。印刷ではチェックリストの `[ ]` を `□` にします。

経費の精算・会計・顧客管理の画面の見本（`docs/manual/<名前>/images/`）は、本物の画面に架空のデータを渡して撮ったものです。画面の形や文言を変えたら `npm run docs:expenses-shots`・`npm run docs:accounting-shots`・`npm run docs:crm-shots` で撮り直します
（使い方は [tools/manual-shots/expenses.mjs](../manual-shots/expenses.mjs) ・[tools/manual-shots/accounting.mjs](../manual-shots/accounting.mjs)・[tools/manual-shots/crm.mjs](../manual-shots/crm.mjs) の先頭）。印刷で見やすいように、端末の設定によらず明るい色で撮ります。
縦に長い図は、高さを幅の 1.4 倍ほどまでにします（1 ページに収めるため）。
