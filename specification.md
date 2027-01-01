---
title: M2Office 仕様書
version: 0.880.0
status: draft
created: 2026-09-20
updated: 2027-01-01
owner: 三浦
tags: [M2Office, specification, ai-agent, sme, saas, platform, google-workspace, gemini, secretary-agent]
---

# M2Office 仕様書

> 本書は M2Office の単一の正となる仕様書（Single Source of Truth）です。
> 全 10 部・64 章と付録で構成し、検討が進むたびに各章を更新していきます。
> まだ決めていないことは、第26章「未決事項」に番号（Q-NN）を付けて一覧にします。

## 0. 文書管理

### 0.1 本書の構成

全体を 10 の部に分けている。**通しで読む必要はない。**

**本書は章ごとのファイルに分けて持つ**（第 0.139.0 版、ADR-0041）。このファイル（`specification.md`）は入口で、
版・文書管理（第0章）と、読む順番を持つ。各章は `spec/` の下の 1 ファイルにある。章と節の番号は分ける前と変えない。

| 部 | 章 | 内容 | ファイル |
|---|---|---|---|
| I 背景と位置づけ | 1〜3 | なぜ作るのか。市場のどこに空白があるか | [01](spec/01-background.md)・[02](spec/02-overview.md)・[03](spec/03-terms.md) |
| II 利用者から見た姿 | 4〜7 | 誰が、何を、どの画面で行うか | [04](spec/04-stakeholders.md)・[05](spec/05-use-cases.md)・[06](spec/06-ux.md)・[07](spec/07-functional-requirements.md) |
| III 中核の仕組み | 8〜11 | エージェントがどう動き、知識がどう貯まるか | [08](spec/08-architecture.md)・[09](spec/09-agent-platform.md)・[10](spec/10-secretary.md)・[11](spec/11-knowledge.md) |
| IV 拡張とエコシステム | 12〜13 | 提供側だけで作らないための仕組み | [12](spec/12-extensions.md)・[13](spec/13-platform-api.md) |
| V 連携と制度 | 14〜15 | 外部と何をつなぎ、日本の制度にどう合わせるか | [14](spec/14-google.md)・[15](spec/15-localization.md) |
| VI 安全性と品質 | 16〜18 | 組織で使うために守ること | [16](spec/16-security.md)・[17](spec/17-non-functional.md)・[18](spec/18-quality.md) |
| VII 実装 | 19〜20 | 何をどう作るか | [19](spec/19-data-model.md)・[20](spec/20-tech-stack.md) |
| VIII 事業と運用 | 21〜23 | どう売り、どう運ぶか | [21](spec/21-business-model.md)・[22](spec/22-operations.md)・[23](spec/23-backyard.md) |
| IX 計画 | 24〜26 | これからどう進めるか | [24](spec/24-roadmap.md)・[25](spec/25-risks.md)・[26](spec/26-open-questions.md) |
| X 業務の拡張 | 27〜 | 中小企業が共通して使う業務を、拡張として 1 つずつ定める（第 0.139.0 版） | [27 名刺管理](spec/27-business-cards.md)・[28 契約書チェック](spec/28-contract-review.md)・[29 在庫管理](spec/29-inventory.md)・[30 人事・給与](spec/30-hr-payroll.md)・[31 サイネージ](spec/31-signage.md)・[32 Web のコラム](spec/32-web-columns.md)・[33 問い合わせの記録](spec/33-inquiries.md)・[34 Webの分析](spec/34-web-review.md)・[35 お知らせの作成](spec/35-announcements.md)・[36 競合の分析](spec/36-competitors.md)・[37 会議室・社用車・備品の予約](spec/37-reservations.md)・[38 契約の管理](spec/38-contracts.md)・[39 補助金・助成金の案内](spec/39-subsidies.md)・[40 会員とポイント](spec/40-members.md)・[41 販促物の作成](spec/41-print-designs.md)・[42 販売の書類と受注](spec/42-sales-documents.md)・[43 意思決定支援](spec/43-decisions.md)・[44 ナレッジの整理](spec/44-library.md)・[45 サイトの更新](spec/45-site-updates.md)・[46 会社の見た目](spec/46-company-design.md)・[47 会社のサイトの接続](spec/47-site-connections.md)・[48 接続の業務の実行環境](spec/48-connection-runtime.md)・[49 推論に任せることと、M2Office が確かめること](spec/49-ai-judgment-and-records.md)・[50 宣言で作る拡張機能](spec/50-declared-apps.md)・[51 サイトの問い合わせの窓口](spec/51-site-chat.md)・[52 画面の報告の書き出し](spec/52-report-export.md)・[53 業務の窓口係](spec/53-mail-agents.md)（案）・[54 拡張機能で業務アプリを作り、配る](spec/54-skill-platform.md)・[55 別の AI による点検](spec/55-independent-review.md)・[56 AI の受付](spec/56-reception.md)・[57 経費の精算](spec/57-expenses.md)・[58 法人会計](spec/58-accounting.md)（ベータ版）・[59 制度の見張り](spec/59-law-watch.md)・[60 お客様との関係（CRM）](spec/60-crm.md)・[61 個人事業会計](spec/61-sole-accounting.md)（ベータ版）・[62 プロジェクト管理](spec/62-projects.md)・[63 会社の決まりづくり](spec/63-company-rules.md)・[64 画像と動画の作成](spec/64-media-studio.md) |
| 付録 | A〜D | 更新方針・参考資料・出典・改訂履歴 | [A](spec/appendix-a-update-policy.md)・[B](spec/appendix-b-references.md)・[C](spec/appendix-c-data-sources.md)・[D](spec/appendix-d-history.md) |

### 0.2 どこから読むか

| 立場 | 読む順序 |
|---|---|
| 全体像を知りたい | 第1章 → 第2章 → 第26章（未決事項） |
| 開発に参加する | 第II部 → 第III部 → 第VII部 → 第24.3節（プロトタイプ） |
| 事業として検討する | 第I部 → 第VIII部 → 第IX部 |
| 拡張を作る | 第9.2節（定義スキーマ）→ 第IV部 |
| 安全性を確認する | 第8.3節（不変則）→ 第VI部 |
| 画面を確認する | 第6.1節（ワークスペース）→ 第6.5節（個人設定）→ 第6.6節（管理者ページ）→ 第6.7節（ダッシュボード）→ 第6.10節（ヘルプ） |
| 運営を設計する | 第23章（運営バックヤード。第23.8節がマスター管理画面） |
| いま何ができているかを知る | 第24.4節（現在の実装状況） |
| **何が残っているかを知る** | 第24.4.4節（残っているものの台帳） |

**急ぐ場合は、第1.3節（事業機会）と第2.3節（共通基盤と拡張）の 2 節だけで骨子が分かる。**

### 0.3 記述の約束

| # | 約束 |
|---|---|
| 1 | 各章・各節の冒頭に「この章（節）で決めること」を記載する |
| 2 | 確定事項は断定形で書く。検討中の事項は `TBD:` を先頭に付けて、第26章の番号（Q-NN）を添える。番号の無い `TBD` は残さない |
| 3 | 実装が本書と乖離した場合は、実装ではなく本書を先に更新する |
| 4 | 大きな設計判断は本書に結論のみ記し、理由は ADR に残す |
| 5 | **改訂の記録は付録 D に置く**。本文を読む妨げにしないため |
| 6 | **1 章を 1 ファイルにする**（`spec/NN-名前.md`）。章を足すときはファイルを足し、末尾の読む順番に 1 行足す。章と節の番号はファイルの名前に依らず、本書を通して一意にする（ADR-0041） |
| 7 | **中小企業が共通して使う業務の拡張は、第 X 部に 1 章ずつ足す**。後から足す拡張で、既存の章の番号をずらさない |

### 0.4 運営主体

M2Office のプロジェクトと本番（m2office.net）の運営主体は **Mark Brain Labs.**（代表 三浦雅孝）である（第 0.630.0 版。2026-12-11 に三浦さんが決めた。Q-138、ADR-0157）。
仲間たちと運営するオープンソースのコミュニティで、法人格は持たない。すべて無償で公開し、サポートは GitHub の上で行う（第2.1.1節）。

| 項目 | 内容 |
|---|---|
| 名前 | Mark Brain Labs.（第 0.847.1 版でロゴの表記にそろえた。それより前の記録には「MarkBrain Lab.」と書いてある） |
| 代表 | 三浦雅孝 |
| 連絡 | GitHub の Issues と Discussions（第22.5節）。非公開の窓口は脆弱性の報告と個人の情報の請求だけ |

製品の作り（コード・既定値・テスト）には運営主体の名前を埋め込まず、配備ごとにマスター管理画面で入れる（第23.8.14節）。ソースを使ってほかの人が配備するときは、その人が運営主体になる。
本書で「M2Office 運営」と記す場合は Mark Brain Labs. を指す。
第23章の運営バックヤードは、運営が M2Office のクラウド版を運営するための仕組みである。

**規約と契約書に要る項目は、本書では一覧だけを定める**（Q-42 で決定）。
会社の個別の値は、規約を作るときに埋める。本書に値を持たせない（更新が二重になるため）。

| 要る項目 | 使う場所 |
|---|---|
| 会社名・所在地・Web | 規約、特定商取引法に基づく表記、帳票 |
| 設立年・資本金 | 契約書、与信の確認 |
| 代表者名 | 規約、契約書 |
| 連絡先（問い合わせの窓口） | 規約、ヘルプの問い合わせ（第6.10.11節） |
| 適格請求書発行事業者の登録番号 | 請求書（第23.4節） |
| 個人情報の取り扱いの窓口 | プライバシーポリシー（第11.9.4節） |

### 0.5 関連文書

| 文書 | 位置付け | 所在 |
|---|---|---|
| specification.md | 本書の入口。版・文書管理・読む順番。全体仕様の正は、これと `spec/` の各章を合わせたもの | 本ファイル、`spec/` |
| CLAUDE.md | 開発エージェント向け作業規約。要点と参照先 | `CLAUDE.md` |
| 開発規約 | コードの書き方、JSDoc、README の規定 | `docs/coding-standards.md` |
| リリース規定 | バージョンの付け方、リリース手順、リリースノート | `docs/release-process.md` |
| ADR（設計判断記録） | 設計の判断と理由。1 件 1 ファイルで、番号と題名はファイルの名前で分かる。本書からは、関わる節で `ADR-NNNN` と書いて指す | `docs/adr/` |
| **開発者マニュアル** | 拡張機能（業務エージェント・コネクタ）の作り方、定義のリファレンス、サンプル | `docs/developer/` |
| 実地の確認の手順 | 人が本物の Google と AI で使って確かめる順番と、用意するもの。1.0.0 を出す前に通す | `docs/acceptance-test.md` |
| 外部のアプリの API の定義 | 公開している API の仕様（OpenAPI）。1.x の間は壊さない（ADR-0224） | `docs/api/m2office-apps.openapi.yaml`、`docs/promises/` |

---

<!--
  読む順番（1 行に 1 ファイル）。tools/pdf/build.py がこの順につないで 1 冊にする。
  章を足したら、ここに 1 行足す（第0.3節 約束 6）。
-->
<!-- include: spec/01-background.md -->
<!-- include: spec/02-overview.md -->
<!-- include: spec/03-terms.md -->
<!-- include: spec/04-stakeholders.md -->
<!-- include: spec/05-use-cases.md -->
<!-- include: spec/06-ux.md -->
<!-- include: spec/07-functional-requirements.md -->
<!-- include: spec/08-architecture.md -->
<!-- include: spec/09-agent-platform.md -->
<!-- include: spec/10-secretary.md -->
<!-- include: spec/11-knowledge.md -->
<!-- include: spec/12-extensions.md -->
<!-- include: spec/13-platform-api.md -->
<!-- include: spec/14-google.md -->
<!-- include: spec/15-localization.md -->
<!-- include: spec/16-security.md -->
<!-- include: spec/17-non-functional.md -->
<!-- include: spec/18-quality.md -->
<!-- include: spec/19-data-model.md -->
<!-- include: spec/20-tech-stack.md -->
<!-- include: spec/21-business-model.md -->
<!-- include: spec/22-operations.md -->
<!-- include: spec/23-backyard.md -->
<!-- include: spec/24-roadmap.md -->
<!-- include: spec/25-risks.md -->
<!-- include: spec/26-open-questions.md -->
<!-- include: spec/27-business-cards.md -->
<!-- include: spec/28-contract-review.md -->
<!-- include: spec/29-inventory.md -->
<!-- include: spec/30-hr-payroll.md -->
<!-- include: spec/31-signage.md -->
<!-- include: spec/32-web-columns.md -->
<!-- include: spec/33-inquiries.md -->
<!-- include: spec/34-web-review.md -->
<!-- include: spec/35-announcements.md -->
<!-- include: spec/36-competitors.md -->
<!-- include: spec/37-reservations.md -->
<!-- include: spec/38-contracts.md -->
<!-- include: spec/39-subsidies.md -->
<!-- include: spec/40-members.md -->
<!-- include: spec/41-print-designs.md -->
<!-- include: spec/42-sales-documents.md -->
<!-- include: spec/43-decisions.md -->
<!-- include: spec/44-library.md -->
<!-- include: spec/45-site-updates.md -->
<!-- include: spec/46-company-design.md -->
<!-- include: spec/47-site-connections.md -->
<!-- include: spec/48-connection-runtime.md -->
<!-- include: spec/49-ai-judgment-and-records.md -->
<!-- include: spec/50-declared-apps.md -->
<!-- include: spec/51-site-chat.md -->
<!-- include: spec/52-report-export.md -->
<!-- include: spec/53-mail-agents.md -->

<!-- include: spec/54-skill-platform.md -->

<!-- include: spec/55-independent-review.md -->

<!-- include: spec/56-reception.md -->

<!-- include: spec/57-expenses.md -->

<!-- include: spec/58-accounting.md -->

<!-- include: spec/59-law-watch.md -->

<!-- include: spec/60-crm.md -->

<!-- include: spec/61-sole-accounting.md -->

<!-- include: spec/62-projects.md -->

<!-- include: spec/63-company-rules.md -->

<!-- include: spec/64-media-studio.md -->
<!-- include: spec/appendix-a-update-policy.md -->
<!-- include: spec/appendix-b-references.md -->
<!-- include: spec/appendix-c-data-sources.md -->
<!-- include: spec/appendix-d-history.md -->
