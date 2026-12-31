---
name: release
description: Bump the M2Office service version across all workspace package.json files, draft a Japanese developer changelog entry in CHANGELOG.md and a plain-language user-facing note (help article in the "updates" category) from git history since the last tag, check README/package READMEs and the pre-release checklist in docs/release-process.md, run the tests, and create a release commit + annotated git tag. For MINOR and MAJOR releases, also draft an announcement for GitHub Discussions (Announcements) and post it after the tag is pushed and the user approves the text. ONLY invoke this when the user explicitly types the /release slash command — this workflow commits and tags the real repository, so do not infer it from casual natural-language requests like "バージョンアップして" or "リリースして" on their own.
---

# M2Office リリース作業

機能追加や修正がまとまって安定したタイミングで、サービス本体の版を上げ、
**開発者向けのリリースノート（`CHANGELOG.md`）と利用者向けのリリースノート（ヘルプの「更新情報」）を書き、
リリースのコミットと注釈付きタグを作る**一連の作業を行う。
規定の正は [docs/release-process.md](../../../docs/release-process.md)（リリース規定）。このスキルはその第5章・第6章・第10章を実行する手順である。
MINOR と MAJOR のときは、最後に GitHub の Discussions へ知らせを投稿する（手順 11）。

**このワークフローは実際にリポジトリへコミット・タグを作成する。** 新しい版の番号と
リリースノートの文面は必ず三浦さんに提示し、明示的な了承を得てから git の操作に進むこと
（黙って決め打ちしない）。**push は絶対に自動で行わない。** 稼働中の開発サーバーも、確認なしに起動・再起動しない。

回答・リリースノート・コミットメッセージはすべて日本語で書く（プロジェクトの `CLAUDE.md`）。

## 引数（版の指定のしかた）

`/release` の後に任意で引数を渡せる。

- **`/release`（引数なし）** — 変更の内容から MAJOR / MINOR / PATCH を提案し、会話の中で確かめる
- **`/release 0.2.0`（具体的な番号）** — その番号を使う。ただし、今の版より大きいか、規模と釣り合っているかは一声確かめる
- **`/release major`** / **`/release minor`** / **`/release patch`** — 上げ幅だけを指定。今の版（ルートの `package.json`）からその桁を 1 つ上げた番号を示す

いずれの場合も、確定した番号とリリースノートの文面は手順 4 で提示して了承を得る。引数があっても確認を省かない。

## 手順

### 1. 前回のリリース以降の変更を把握する

```bash
git describe --tags --abbrev=0          # 直近のタグ（例: v0.2.0）
git log <直近のタグ>..HEAD --oneline     # タグ以降のコミット
git diff <直近のタグ>..HEAD --stat       # 変更したファイル（規模の把握）
git status --short                       # 未コミットの変更・未追跡のファイル
```

**タグが 1 つも無い場合**（最初のリリース）は `git log --oneline` で全履歴を見る。
最初のリリースでは、変更を 1 つずつ並べるのではなく、「最初の版に入っている機能」を分類ごとにまとめて書く。

未コミットの変更があれば、今回のリリースに含めるかを確かめる。無関係な作業中のファイルが混ざりうるため、
`git add -A` や `git add .` は使わず、含めるファイルをパスで明示して `git add` する。

変更の中から、次の**配備に関わる変更**を必ず拾い出す（リリースノートの「配備で行うこと」に書く）。

| 見るもの | 確かめ方 | 書くこと |
|---|---|---|
| データベースの移行 | `git diff <タグ>..HEAD --stat -- db/migrations` | 追加した移行のファイル名と、`npm run db:migrate` が要ること。**巻き戻せない移行**が無いか（列の削除・改名などは別リリースに分ける。リリース規定 第6.2節・第7章） |
| 環境変数 | `git diff <タグ>..HEAD -- .env.example` | 追加・変更した変数と既定値 |
| Google の権限 | `git diff <タグ>..HEAD -- packages/core/src/tools/` で、ツールの `google.scope` の変化を見る | 求める権限が増えたら、**再同意が要る**ことと対象（版は MINOR。リリース規定 第3.3節）。更新情報のいちばん上に書く |
| 公開 API | `git diff <タグ>..HEAD --stat -- packages/api/src/routes` と `packages/api/README.md` | 追加・変更したエンドポイント。約束した API（`docs/api/m2office-apps.openapi.yaml`）と、サイトに貼る部品（`/v1/public/`）を壊していないか |
| エージェント定義スキーマ | `packages/shared` の `schema_version` | 変われば、前の形のクルーが動き続けるかを確かめる（動かなければ MAJOR） |
| 約束の写し | `git diff <タグ>..HEAD --stat -- docs/promises` と `packages/api/test/promises-v1.test.ts` の結果 | 写しが消えたり書き換わったりしていれば、約束を壊していないか（リリース規定 第3.1節・第3.2節） |

### 2. 新しい版の番号を決める

リリース規定 第3章の判断に従う。

| 区分 | 該当する変更 |
|---|---|
| **MAJOR** | 1.x の約束を壊す（外部のアプリの API・サイトに貼る部品・クルーの形式・データと更新。リリース規定 第3.1節） / 前の版に戻せなくなるデータの変更 |
| **MINOR** | 機能の追加 / 画面・文言・操作の手順の変更 / 既定値や上限値の変更 / **求める権限が増えた（再同意が要る）** |
| **PATCH** | 不具合・文言の直し / 性能の改善 / セキュリティの修正 / 法令の表の更新 / 挙動が変わらない依存パッケージの更新 |

MINOR と PATCH で迷ったら MINOR にする。MAJOR に当たりそうなときは、足す形に直せないかを先に考え、三浦さんに確かめる（リリース規定 第3.4節・第9章）。
`1.0.0` より前（`0.x.y`）は、MAJOR に当たる変更でも MINOR を上げる。

版を持つ場所（**すべて同じ番号にそろえる**）:
- ルートの `package.json` と `packages/*/package.json`（`shared`・`core`・`api`・`worker`・`web`）の `"version"`
- `package-lock.json` の、ルートと各ワークスペースの `"version"`
- `README.md` のタイトルのすぐ下の「現在の版」の行（無ければ、タイトルの直後に `> 現在の版: vX.Y.Z（YYYY-MM-DD）` を足す）

**版を上げないもの**: 仕様書（`specification.md` の `0.x.y`）、エージェント定義の `schema_version`、公開 API の `/v1`、
拡張機能の `manifest.json` の版、リリース規定・開発規約の版。これらは独立して動く（リリース規定 第2章）。

### 3. 事前の確認（リリース規定 第6.1節）を行う

次を実際に確かめ、結果を手順 4 でリリースノートの下書きと一緒に報告する。**確かめられなかった項目は「未確認」と明示する。**

| # | 確認事項 | 確かめ方 |
|---|---|---|
| 1 | 仕様書が更新済み | 変更した機能が `specification.md` にあるか。実装状況（第24.4節）が今の実装と合っているか。未決事項（第26章）の状態 |
| 2 | テスト（評価セットを含む）が通る | `npm run test:docs`（ファイルヘッダー・ヘルプ・ツールの一覧の確認）と `npm run test:fast`（単体テストの全部。使い捨てのデータベースで流す） |
| 3 | 型とビルドが通る | `npm run typecheck` と `npm run build -w packages/web` |
| 4 | テナント境界のテストを含む通しの確認が、本番の組み立てのまま通る | `npm run smoke:release`（約 10 分。まとめた API とワーカーで流す。Docker だけがあれば動く。使い捨てのデータベースで流すので、開発のデータと鍵には触れない）。`npm run smoke` は見本の会社の Gemini の鍵を消すので使わない |
| 4.1 | 依存の脆弱性と静的解析 | `npm run security:check`（「高」以上が無いこと。窓口に届かなければ「未確認」）。GitHub の Security の画面で CodeQL の新しい指摘が無いか（見られなければ「未確認」）（リリース規定 第6.1節の 9） |
| 4.2 | Node.js のサポートの表 | `packages/shared/src/types/runtime.ts` の `NODE_RELEASE_LINES` を、公式の予定（https://raw.githubusercontent.com/nodejs/Release/main/schedule.json）と見比べる。違えば直してテストを流し直す（届かなければ「未確認」）。動いている Node.js のサポートの終わりまで 6 か月を切っていれば、更新を「配備で行うこと」に書く。セキュリティの修正の下限（`secure`）も、公式のセキュリティの発表（https://nodejs.org/en/blog/vulnerability）と見比べ、新しい発表があれば直して M2Medical に値を伝える（リリース規定 第6.1節の 10） |
| 4.3 | 画面から入れた給与の表 | クラウド版のマスター管理画面の「法令の表」→「画面から入れた給与の表」に、本体に入っていない表があるかを三浦さんに尋ねる。あれば、書き出したファイルを `packages/core/src/hr/law/` に足し、`index.ts` の `LAW_BOOK` に並べてテストを流す（聞けなければ「未確認」）（リリース規定 第6.1節の 11） |
| 4.4 | 会社に知らせた制度の変更 | クラウド版のマスター管理画面の「法令の表」→「会社に知らせたもの」に、前のリリースの後に知らせたか取り下げたものがあるかを三浦さんに尋ねる。あれば、「書き出す」で保存したファイルで `packages/core/src/law-bulletins/bundled.ts` を置き換えてテストを流す（聞けなければ「未確認」）（リリース規定 第6.1節の 12） |
| 4.5 | 約束の写し（MINOR と MAJOR） | `npm run promises:freeze` を流し、足した口・道具・見本のクルーを `docs/promises/v1/` に入れる（コミットに含める）。約束が壊れていれば止まるので、写しではなくコードを直す。データの引き継ぎは `npm run smoke:upgrade`（GitHub の「データの引き継ぎ」が通っていればよい）（リリース規定 第6.1節の 13） |
| 5 | データの移行と巻き戻しの手順 | 手順 1 で拾った移行について、巻き戻しの方法（移行を逆にする SQL、または前の版に戻しても動くこと）をリリースノートに書けるか |
| 6 | 利用者に見える変更について、ヘルプを更新した | 画面・文言・挙動の変更に対応する `docs/help/*.md` の変更があるか |
| 7 | README を更新した | 手順 5 |

失敗したものがあれば、**リリースを止めて**三浦さんに報告する。失敗を残したままコミット・タグを作らない。

### 4. リリースノートの下書きを作り、了承を得る

リリース規定 第5章のとおり、**読み手が違うので 2 種類を書き分ける。同じ文章を使い回さない。**

#### 4.1 開発者向け: `CHANGELOG.md`

新しい版が常にいちばん上に来る降順。イントロの直後に挿入する。形式:

```markdown
## vX.Y.Z <2〜3 語の日本語の概要>（YYYY-MM-DD）

### 配備で行うこと
- `npm run db:migrate`（移行 `016_knowledge_sections.sql`〜`018_google_data_retention.sql`）
- 環境変数 `RETENTION_INTERVAL_MS` を追加（既定: 本番 10 分）
- 巻き戻し: <手順。巻き戻せない変更が無いことも書く>

### 追加
- **<太字の短い見出し>** — <何を・なぜ・どう変えたか、を 1〜3 文で。ファイル名・API・仕様書の節を含める>

### 変更
### 非推奨
### 削除
### 修正
### セキュリティ
```

- 分類はリリース規定 第5.3節の 6 つ（追加・変更・非推奨・削除・修正・セキュリティ）。**該当が無い分類の見出しは書かない**
- 「配備で行うこと」は、手順 1 の配備に関わる変更が 1 つでもあれば必ず書く。無ければ「なし」と書く
- **非推奨には代替を必ず書く**（リリース規定 第5.3節）。公開 API の変更は省略しない
- 箇条書きは「1 コミット」ではなく「開発者にとって意味のある変更の単位」でまとめる。コミットメッセージを転記せず、背景（なぜ壊れていたか・なぜ要るか）まで書く
- 日付は今日の日付（YYYY-MM-DD）

#### 4.2 利用者向け: ヘルプの「更新情報」

管理者ページの「お知らせ」ができるまでは、ヘルプセンターの「更新情報」に記事として置く
（`docs/help/updates-vX-Y-Z.md`。版の `.` は `-` に置き換える）。形式:

```markdown
---
id: updates-vX-Y-Z
title: <平易な題名>（YYYY 年 M 月 D 日）
audience: all
category: updates
related: [<関係する記事の id>]
---
<利用者が何かをしなければならない場合、最初の段落に書く（リリース規定 第5.4節）>

## できるようになったこと
- ...

## 変わったこと
- <操作の手順が変わる場合は、変更前と変更後を並べる>

## 直したこと
- ...
```

- **業務の言葉で書き、専門用語を使わない**（仕様書 原則 u1）。例: 「承認の再開処理を修正」ではなく「承認のあとに処理が止まってしまう不具合を直しました」（リリース規定 第5.2節）
- 管理者だけに関わる内容（設定の画面の追加など）は、`audience: admin` の別の記事（`updates-vX-Y-Z-admin.md`）に分けてよい
- 権限の再同意が要る場合は、対象と理由を最初に書く
- 開発者にしか関係のない変更（テスト・内部の作り直し）は書かない。書くことが無ければ記事を作らず、その旨を伝える

#### 4.3 コミュニティ向け: GitHub の Discussions（MINOR と MAJOR だけ）

2 桁目（MINOR）か 1 桁目（MAJOR）が上がるときだけ、`OESF/M2Office` の Discussions の **Announcements** に出す知らせの下書きを作る（リリース規定 第5.5節）。
**PATCH では作らず、投稿もしない。** 下書きは `<scratchpad>/announcement.md` に置く（コミットには含めない）。

題名は `M2Office vX.Y.Z — <CHANGELOG と同じ日本語の概要>`。本文の形式:

```markdown
<使っている人がしなければならないことがあれば、最初に書く。無ければ、この版の要点を 1〜2 文>

## できるようになったこと
- **<短い見出し>** — <何ができるようになったかを 1〜2 文で>

## 自分のサーバーで動かしている方へ
- <移行・環境変数・再同意など、更新のときにすること。無ければ、この節ごと書かない>

くわしい変更: https://github.com/OESF/M2Office/blob/vX.Y.Z/CHANGELOG.md
質問は Q&A へ、不具合は Issues へお寄せください。
```

- 「できるようになったこと」は **3〜5 個に絞る**。細かい修正は並べず、CHANGELOG に任せる
- 更新情報の記事をもとに、業務の言葉で書く。画面の中でしか通じない案内は、リポジトリを初めて見る人にも分かる言い方に直す
- お客様・個人の名前、まだ入っていない機能、直っていない脆弱性は書かない。`@` で始まる語は、GitHub の人に通知が飛ぶので書かない

#### 4.4 提示して了承を得る

**新しい版の番号・CHANGELOG の下書き・更新情報の下書き・（MINOR と MAJOR では）Discussions の下書き・手順 3 の確認結果・手順 5 の README の修正案を、まとめて提示し、
「この内容でコミットしてよいか」を確かめる。** 修正の指示があれば反映してから次に進む。

### 5. README がいまの実態に合っているかを確かめる

`README.md`（リポジトリ直下。使う人への入口）・`docs/development.md`（開発者ガイド）・`docs/implementation-status.md`（実装状況）と `packages/*/README.md` は、いまの実装を説明するリファレンスである。
開発規約では変更と同じコミットで README を直す決まりだが、漏れていないかをこのタイミングで点検する。

手順 1 の差分から、次の兆候を探す。

| 兆候 | 見る README |
|---|---|
| API のエンドポイントの追加・変更 | `packages/api/README.md` のエンドポイントの表 |
| 環境変数の追加・変更 | `docs/development.md`（開発者ガイド）の環境変数の表と `.env.example` |
| `core` のディレクトリ（`src/*`）の追加 | `packages/core/README.md` の構成 |
| ワーカーの見回り・定期処理の追加 | `packages/worker/README.md` |
| 画面のファイルの追加 | `packages/web/README.md` の構成 |
| 実装状況の変化 | `docs/implementation-status.md` の実装状況の表 |
| 新しいツール | 開発者マニュアル 第6章（`npm run docs:tools` で作り直す。`npm test` が食い違いを検出する） |

兆候があれば、該当する節を実際に読んでから修正案を作る（想像で書かない）。
該当が無ければ「今回は README の構造的な更新は不要と判断しました」と一言添える。

### 6. ファイルを更新する

1. 版をそろえて上げる（`package.json` と `package-lock.json` をまとめて書き換える）:
   ```bash
   npm version X.Y.Z --workspaces --include-workspace-root --no-git-tag-version
   grep -n '"version"' package.json packages/*/package.json   # すべて X.Y.Z か確かめる
   ```
   `--no-git-tag-version` を必ず付ける（`npm version` にコミットとタグを作らせない。コミットとタグは手順 7・8 で作る）
2. `README.md` の「現在の版」の行を書き換える（無ければ足す）。手順 5 で了承を得た修正を反映する
3. `CHANGELOG.md` に新しいエントリを挿入する
4. 利用者向けの記事 `docs/help/updates-vX-Y-Z.md` を作る
5. 画面のヘルプの「PDF で読む」から開く本を作り直す（仕様書 第23.8.16節）。中身が変わった本だけが作り直され、`docs/pdf/` に入る
   ```bash
   PATH="$HOME/miniforge3/bin:$PATH" npm run docs:help-pdf
   git status --short docs/pdf    # 変わった本。何も出なければ、入れるものは無い
   ```
6. もう一度 `npm run test:docs` と `npm run test:fast` を実行する（ヘルプの記事の検証を含む）

### 7. コミットする

```bash
git add package.json package-lock.json packages/*/package.json README.md CHANGELOG.md docs/help/updates-vX-Y-Z.md docs/pdf <手順 5 で直したファイル>
git commit -m "$(cat <<'MSG'
release: Version X.Y.Z — <CHANGELOG と同じ日本語の概要>

<必要なら 1〜3 行の補足（配備で行うことの要約など）>

Co-Authored-By: <セッションの指示にある共著者の行>
MSG
)"
```

- 1 行目は必ず `release: Version X.Y.Z — <概要>` の形式にする（検索できるようにするため）
- 共著者の行は、そのセッションで指示されたもの（`Co-Authored-By: Claude … <noreply@anthropic.com>`）をそのまま使う。モデル名を決め打ちしない
- `--no-verify` でフックを飛ばさない。フックが失敗したら原因を直し、新しいコミットとしてやり直す（`--amend` はしない）

### 8. 注釈付きタグを作る

署名の鍵（`git config user.signingkey`）が設定されていれば、署名つきのタグにする。ローカルの形の機械は、署名を確かめられたタグだけを自動で入れる（仕様書 第8.6.4節）。

署名のパスフレーズは三浦さんが自分で入れる。**`git tag -s` は自分で実行せず**、次の 1 行を三浦さんに渡して、終わったと聞いてから先に進む。パスフレーズを尋ねない・受け取らない。

```bash
git tag -s vX.Y.Z -m "Version X.Y.Z — <CHANGELOG と同じ日本語の概要>"
```

終わったら、署名と番号、指しているコミットを確かめる（`Good "git" signature` が出て、`tag` の行が `vX.Y.Z`、`object` がリリースのコミット）。

```bash
git -c gpg.ssh.allowedSignersFile="$PWD/deploy/allowed_signers" verify-tag vX.Y.Z; git cat-file tag vX.Y.Z | head -3; git rev-parse HEAD
```

鍵が設定されていないときだけ、署名なしの注釈付きタグを作る。

```bash
git tag -a vX.Y.Z -m "Version X.Y.Z — <CHANGELOG と同じ日本語の概要>"
```

署名の鍵が無いときは、署名なしのタグになったこと（ローカルの形の自動の更新では入らないこと）を報告に書く。

### 9. 生成物を作り直す

リリースの時点の内容で、配布用の PDF を作り直す（どちらも版管理の対象外。コミットには含めない）。
`<scratchpad>` はセッションの一時ディレクトリ。

```bash
npm run docs:manual-pdf     # 開発者マニュアル → docs/developer/developer-manual.pdf
python3 tools/pdf/build.py specification.md <scratchpad>/specification.html
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --disable-gpu --no-sandbox \
  --no-pdf-header-footer --run-all-compositor-stages-before-draw --virtual-time-budget=25000 \
  --print-to-pdf=specification.pdf "file://<scratchpad>/specification.html"
pdftotext -f 1 -l 1 specification.pdf - | grep draft    # 表紙の版が仕様書の版と合うか
```

サーバー管理者マニュアルの PDF が前のリリースから変わっていれば（`git diff <直近のタグ>..HEAD --stat -- docs/pdf/server-admin-manual.pdf`）、**サーバー管理者マニュアルを刷り直す必要がある**ことを報告に書く（サーバーが止まったときに読む印刷。仕様書 第23.8.16節「印刷した控え」）。

サイトに出すマニュアル（`docs/getting-started/`・`docs/getting-started-user/`・`docs/manual/`・`docs/developer/`・`docs/crew-guide/`・`docs/self-host/`・`docs/ops-manual/`）が前のリリースから変わっていれば（`git diff <直近のタグ>..HEAD --stat -- docs/getting-started docs/getting-started-user docs/manual docs/developer docs/crew-guide docs/self-host docs/ops-manual`）、**紹介のサイトのドキュメントを、新しいタグで作り直す必要がある**ことを報告に書く（仕様書 第23.3.1.1節、ADR-0159）。

画面は、ビルドのときにルートの `package.json` の版を埋め込み、上の帯の「M2Office」の右に出す（仕様書 第6.1.1.1節）。
**リリースのコミットの後に必ず作り直し、埋め込まれた値が新しい版か確かめること**
（AI Radio で、作り直しを省いて画面の版が古いまま残った事故がある）。

```bash
npm run build -w packages/web
grep -o '"X.Y.Z"' packages/web/dist/assets/*.js | head -1    # 新しい版が埋め込まれているか
```

開発サーバー（`npm run dev`）は、版を上げても起動し直すまで古い版を出し続ける。
開いたままのタブには「新しい版があります」と出るので、再起動するかは三浦さんに確かめてから行う。

### 10. 結果を確かめて報告する

```bash
git log --oneline -1
git tag --list | tail -5
git status --short     # 残った変更が無いか
```

次を報告する。
- コミットのハッシュとタグの名前
- 手順 3 の確認の結果（通ったもの・未確認のもの）
- 配備で行うこと（移行・環境変数・再同意）
- 作り直した PDF
- MINOR と MAJOR では、**Discussions への投稿がまだ残っていること**（手順 11。PATCH では「投稿しない版です」と書く）

**この時点ではリモートに push しない。** push するかは必ず尋ねる。
開発サーバーの再起動が要る変更（移行の追加など）があれば、その旨を伝え、再起動するかは確かめてから行う。

### 11. Discussions に知らせを投稿する（MINOR と MAJOR だけ）

**PATCH では、この手順を飛ばす。** 上げた桁は、前のタグと比べて決める（`0.66.0` → `0.67.0` は投稿する。`0.67.0` → `0.67.1` は投稿しない）。

次の 3 つがそろってから行う。そろっていなければ投稿せず、残っていることを伝える。

1. タグが GitHub に push されている（`git ls-remote --tags origin vX.Y.Z` に出る）
2. クラウド版に新しい版が入ったと、三浦さんから聞いている（クラウド版に入れない版なら、投稿してよいかを尋ねる）
3. **題名と本文の全文を見せ、投稿の了承を得ている。** コミット・タグ・push の了承を、投稿の了承とみなさない

投稿する前に、置き場の ID と、同じ版の知らせがまだ無いことを確かめる。

```bash
gh api graphql -f query='{ repository(owner: "OESF", name: "M2Office") { id
  discussionCategories(first: 25) { nodes { id slug } }
  discussions(first: 30, orderBy: {field: CREATED_AT, direction: DESC}) { nodes { title url } } } }' \
  --jq '.data.repository | "repository=\(.id)", (.discussionCategories.nodes[] | select(.slug == "announcements") | "category=\(.id)"), (.discussions.nodes[] | "\(.title)  \(.url)")'
```

投稿は 1 度だけ行う。エラーになったときは、上のコマンドで投稿されていないことを確かめてからやり直す（二重に出さない）。

```bash
gh api graphql -f query='mutation($r: ID!, $c: ID!, $t: String!, $b: String!) {
  createDiscussion(input: {repositoryId: $r, categoryId: $c, title: $t, body: $b}) { discussion { url title category { name } } } }' \
  -f r='<repository の値>' -f c='<category の値>' -f t='M2Office vX.Y.Z — <概要>' -F b=@<scratchpad>/announcement.md
```

返ってきた置き場が Announcements であることを確かめ、URL を報告する。

## やってはいけないこと

- コミット・タグを作る前に、内容を確かめずに進めること
- `git add -A` / `git add .` で無関係な変更まで巻き込むこと
- `.gitignore` の対象（`.env`・`.data/`・`specification.pdf`・`developer-manual.pdf`・ログ）をコミットに含めること
- ワークスペースのうち一部の `package.json` だけ版を上げること（全部そろえる）
- 仕様書・スキーマ・公開 API・拡張機能・規約の版を、サービス本体の版に合わせて上げること
- テスト・型・ビルドのどれかが失敗したまま、コミット・タグを作ること
- 確かめていない事前確認の項目を「確認済み」と書くこと
- 開発者向けの文章を、利用者向けの記事にそのまま使うこと（またはその逆）
- `npm version` を `--no-git-tag-version` なしで実行すること
- 確認なしに `git push` すること
- 文面の了承を得ずに Discussions へ投稿すること。PATCH のリリースを投稿すること
- 確認なしに開発サーバーを起動・再起動すること
