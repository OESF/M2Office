## 付録 B. 参考にした外部資料

`anthropics/knowledge-work-plugins` は、業務手順を宣言的に記述して
AI に実行させる方式の公開実装である。M2Office はこの考え方を継承しつつ、
定義をファイルではなくデータとして扱い、GUI から操作できるようにする（第2.3.3節）。

### B.1 リポジトリの構成

| 区分 | 内容 |
|---|---|
| 職種別プラグイン | productivity、sales、customer-support、product-management、marketing、legal、finance、data、enterprise-search、engineering、design、operations |
| 規模・領域別 | small-business（44 スキル）、human-resources、bio-research |
| 仕組み | cowork-plugin-management（プラグインの作成支援） |
| **パートナー製** | **partner-built（Apollo、Slack、Zoom、Common Room ほか）** |
| その他 | pdf-viewer |

構造はいずれも共通である。

```
plugin-name/
├── .claude-plugin/plugin.json   マニフェスト
├── .mcp.json                    外部ツールへの接続
├── commands/                    明示的に呼び出す操作
└── skills/                      必要なときに引き出される知識と手順
```

### B.2 M2Office での扱い

| プラグイン | M2Office での扱い | 理由 |
|---|---|---|
| **cowork-plugin-management** | **考え方を採用** | スキルを作る支援そのもの。第12.7節の設計に対応する |
| **partner-built** | **制度の先行例** | SaaS ベンダーが自社向けに作る類型（第13.7.2節） |
| **productivity** | **考え方を採用** | 2 層のメモリ（作業記憶と深層保存）は第11.1節と同じ発想 |
| **enterprise-search** | **考え方を採用** | 横断検索は AG-04 と組織知識に対応。範囲は Google 内に絞る |
| **customer-support** | **骨格を流用** | チケットのトリアージは AG-10 に使える。LINE 連携とも接続する |
| small-business | 大半を再設計 | 財務・税務が米国制度。営業・提案・ブリーフは構造を流用 |
| human-resources | 一部を再設計 | 第9.6.1節に対応表 |
| legal | 限定して採用 | 契約の論点抽出まで。判断は行わない（第15.4節） |
| finance | 全面再設計 | 日本の会計制度に合わせて作り直す |
| pdf-viewer | 参考にする | 証憑の読み取り（AG-08）に関係する |
| sales | Phase 2 以降 | CRM の前提が強い。国内 SaaS に合わせる必要がある |
| operations | 要調査 | 在庫・発注など、業種によっては有用 |
| marketing | Phase 3 以降 | 米国のプラットフォーム前提のものが多い |
| product-management | 対象外 | 中小企業の非 IT 部門には需要が薄い |
| data | 対象外 | データウェアハウスの前提が中小企業にない |
| engineering / design | 対象外 | 対象とする業務領域の外 |
| bio-research | 対象外 | 同上 |

### B.3 考え方として取り込むもの

| # | 取り込む考え方 | M2Office での対応 |
|---|---|---|
| 1 | **宣言的な記述だけで業務が形になる**。コードもインフラも要らない | エージェント定義（第9.2節）。任意のコードを含まない |
| 2 | **自動で引き出される知識と、明示的に呼ぶ操作を分ける** | 秘書の取次（第10.9節）とメニューからの実行 |
| 3 | **2 層のメモリ**（作業記憶と深層保存） | 個人記憶・チーム記憶・組織知識の 3 層（第11.1節） |
| 4 | **外部接続は MCP に寄せる** | 第14.4節。コネクタ層で吸収する |
| 5 | **カスタマイズの手段を 4 つに分ける**（接続の置換／社内文脈の追加／手順の調整／新規作成） | 第12.7.1節の変更範囲。ただし M2Office は画面から行う |
| 6 | **パートナーが自社向けに作る区画を設ける** | 第13.7節 |

**第 3 項は独立に同じ結論へ至った点である。**
記憶を層に分ける設計は、別々に検討して同じ形になった。
この方式の妥当性を補強するものとして記録しておく。

### B.4 取り込まない点

| # | 取り込まない | 理由 |
|---|---|---|
| 1 | ファイルとコマンドによる操作 | 中小企業に届かない。本書の出発点（第2.3.3節） |
| 2 | 米国の制度を前提とした財務・税務・労務 | 日本の制度で作り直す（第15章） |
| 3 | 環境の権限に従う実行 | 組織利用には権限の割当と監査が要る（第16章） |
| 4 | 承認の扱いを会話の中で済ませる | 危険度に応じた承認ゲートを基盤が強制する（第9.4節） |

個別スキルの対応表は、プラグインを取り込むと決めたときに作る。

### B.5 `anthropics/skills`（汎用スキル集）

`knowledge-work-plugins` とは別に、業務に依らない汎用のスキル集が公開されている。
19 件あり、M2Office の**基盤の能力**として取り込める候補が含まれる。

#### B.5.1 取り込むもの

| スキル | M2Office での扱い | 対応箇所 |
|---|---|---|
| **pdf** | **共通ツールとして実装**（`pdf.extract` / `pdf.render`） | 第9.4.1節 |
| **xlsx** | **共通ツールとして実装**（`sheet.read` / `sheet.render`） | 第9.4.1節 |
| **docx** | **共通ツールとして実装**（`docx.render`） | 第9.4.1節 |
| pptx | Phase 2 以降。提案資料の生成 | — |
| **brand-guidelines** | **考え方を採用**。自社の書き方を 1 箇所に定義する | 第15.2.1節 |
| **skill-creator** | 考え方を参考にする。拡張を作る支援 | 第12.7節 |
| **mcp-builder** | 考え方を参考にする。L2 拡張の開発支援 | 第13.5節 |
| **doc-coauthoring** | 一部を参考にする（下記） | 第18章 |

##### doc-coauthoring から取り込む発想

文脈を集める → 節ごとに詰める → **文脈を持たない別の推論に読者として検証させる**、
という 3 段階の手順である。

第 3 段階が目を引く。**生成した文書を、経緯を知らない側から読み直させて
曖昧さを指摘させる**という方法である。

M2Office では承認ゲートの手前に置ける。
人が確認する前に機械が一度読み直せば、承認者の負担が減る。
この発想は、別の AI による点検（第55章）として実装した（Q-58）。

#### B.5.2 取り込まないもの

| スキル | 理由 |
|---|---|
| academy-guide、claude-api | 提供者側の資料。M2Office は Gemini を既定とする |
| algorithmic-art、canvas-design、theme-factory | 対象とする業務領域の外 |
| slack-gif-creator、web-artifacts-builder | 同上 |
| frontend-design、webapp-testing | 開発時の参考にとどまる。製品には載せない |
| internal-comms | 社内通知の起案。**将来の候補**だが Phase 1〜2 では扱わない |
| discernment-nudge | 内容を未確認。要調査 |

#### B.5.3 ライセンス上の注意

**文書形式を扱うスキル（docx・pdf・pptx・xlsx）は
「source-available であり、オープンソースではない」と明記されている。**

| してよいこと | してはならないこと |
|---|---|
| 設計の考え方を参考にする | 実装をそのまま取り込む |
| 同じ機能を自前で実装する | ライセンスを確認せずに流用する |

第9.4.3節に実装上の注意として記載した。
**他のスキルの多くは Apache 2.0 だが、形式ごとに確認すること。**

### B.6 名刺管理を Claude Code のスキルで行った実例（第 0.139.1 版）

出典: 藤田拳「Claude Codeで名刺管理を自動化したら、「必要な時に漁る」生活から卒業できた」（note、2026-01-28。https://note.com/fujitaken/n/n1b7697ec4a88 、2026-09-27 に確認）。
iPhone で撮った名刺の写真を渡すと、読み取って Excel に追記する仕組みを、3 つのスキル（HEIC から JPEG への変換、1 枚の写真からの名刺の切り出し、Excel への追記）で作り、約 500 枚を取り込んだ記録である。

| 記事で分かったこと | 第27章での扱い |
|---|---|
| 名刺の山を「必要なときに漁る」のが実態で、最初にたまった数百枚を取り込むのが最初の仕事になる | まとめての取り込みを主な場面の 1 つにした（第27.4節） |
| iPhone の写真は HEIC で、そのままでは扱えない | 名刺に限り HEIC・HEIF を受け付ける（第27.4節） |
| 1 枚の写真に並べた名刺を画像の輪郭で切り出すと、縦型が上下に割れる・横に並んだ 2 枚がくっつく・机の汚れを拾う、で 28 回以上の調整を要した | 輪郭による切り出しは採らず、Gemini に範囲を返させる案を Q-93 の候補にした。名刺ごとの画像は確かめ直しのために残す |
| 向きが正しくないと読み取りの精度が落ちる。縦型と横型がある | 向きを見分けて正す（第27.5節） |
| 読み取れなかった項目は空欄にする | 推測で埋めない（第27.5節。もともとの決まり） |
| 表計算（Excel）で名刺を管理したい人が多い | CSV に加えて Excel でも書き出す（第27.12節、Phase 2） |

### B.7 `anthropics/knowledge-work-plugins` の legal プラグイン（第 0.139.2 版。第 0.139.3 版で広げた）

出典: `legal/`（https://github.com/anthropics/knowledge-work-plugins/tree/main/legal 、2026-09-27 に確認）。企業の法務部向けで、既定の観点は米国の実務に寄る（プラグイン自身が、ほかの国では基準を直して使うよう断っている）。スキルは review-contract・triage-nda・legal-risk-assessment・signature-request・vendor-check・compliance-check・brief・legal-response・meeting-briefing の 9 つ。

以下はまず `legal/skills/review-contract/SKILL.md` について。
会社の交渉の基準（プレイブック）に照らして契約書を条項ごとに読み、違いを 3 段階に分け、修正の文案と交渉の進め方を返すスキルである。
**考え方だけを取り込み、文面は写さない**（第9.4.3節の実装上の注意と同じ）。第28章は日本の中小企業向けに書き直した。

| 取り込んだ考え方 | 第28章での扱い |
|---|---|
| 基準に「標準の立場・受け入れられる範囲・専門家に回す条件」の 3 つを持つ | 会社の契約の基準（第28.6.1節）。ただし人に書かせず、秘書に頼んで作る |
| 基準が無ければ一般的な水準で読み、そう明示する | 同じ（第28.5節・第28.7節） |
| 違いを 3 段階（受け入れ・交渉・上へ上げる）に分ける | 「一般的な範囲・交渉したい・専門家に確認したい」（第28.7節） |
| 修正の案に、今の文・案・相手に見せられる理由・優先度・断られたときの案を付ける | 1 件の形（第28.7節） |
| 必ず直したい点から切り出し、譲ってよい点と引き換えにする | 交渉の進め方の案（第28.7節） |
| 全文を読んでから指摘する（条項は互いに効き合う） | 手順の 4（第28.5節） |
| 長い契約は主な条項から読む | Phase 2（第28.11節） |

| 取り込まなかった点 | 理由 |
|---|---|
| 始める前に、自社の立場・期限・背景を聞く | 人に聞かずに AI が見分ける（ADR-0028）。背景は任意の一言で受ける（第28.4節） |
| 契約管理のシステム（CLM）への回付 | 中小企業では使っていないことが多い。M2Office の承認と別物のため |
| 米国の実務に寄った観点（陪審の放棄、GDPR の 72 時間など） | 日本の取引の観点に置き換えた（第28.6節） |
| 「法律の助言はしない」の一文だけで済ませる | 弁護士法第 72 条との関係から、言い回し・表示・紛争時の扱いまで決めた（第28.2節） |

| legal プラグインのほかのスキル | 第28章での扱い |
|---|---|
| triage-nda（NDA の事前の点検。10 の観点、例外 5 つ、紛れ込んだ条項、3 段階の見立て） | **NDA の点検として取り込んだ**（第28.6.2節）。見立ては「一般的な範囲に収まっています」などとし、原典の「標準の決裁で承認」「署名しない」のような結ぶかどうかの指示は書かない（第28.2節）。「NDA でないものが NDA の題で来る」の扱いも取り込んだ |
| legal-risk-assessment（重さ×起きやすさの 5×5 の点数） | 取り込まない。法務部の台帳のための仕組みで、中小企業には 3 段階で足りる。影響は「当社への影響」に書く |
| signature-request（署名の前の確認と電子署名への回付） | 署名の前の確認の項目だけを、次の拡張の候補にした（第28.11節）。電子署名への回付は行わない |
| vendor-check（取引先ごとの既存の契約と期限） | 契約の期限管理とあわせて、次の拡張の候補にした（第28.11節） |
| compliance-check・brief・legal-response・meeting-briefing | 取り込まない。法務部の日常業務（規制の確認、法務の朝会、定型の回答）であり、中小企業の契約書チェックの外。会議の準備は M2Office の「会議の準備」がある |


### B.8 クラウドサービスと AI の国のガイドライン（第 0.386.0 版）

第16.11節の対応表の元にした資料。版が改まったら、対応表も読み直す。

| 資料 | 版 | 所在 |
|---|---|---|
| 総務省「クラウドサービス提供における情報セキュリティ対策ガイドライン」 | 第 3 版（2021 年 9 月） | https://www.soumu.go.jp/main_content/000771515.pdf |
| 総務省・経済産業省「AI事業者ガイドライン」本編 | 第 1.2 版（2026 年 3 月 31 日） | https://www.meti.go.jp/shingikai/mono_info_service/ai_shakai_jisso/pdf/20260331_1.pdf |
| 同 別添（付属資料） | 第 1.2 版（2026 年 3 月 31 日） | https://www.soumu.go.jp/main_content/001064286.pdf |

### B.9 来訪の受付のサービス（第 0.710.0 版）

第56章（AI の受付）を考えるときに見た、来訪の受付を売るサービスと技術の資料。機能の比べと、M2Office が踏み込むところを決めるために使った。中身は各社の案内であり、数字の裏付けは確かめていない。

| 資料 | 見たこと | 所在 |
|---|---|---|
| RECEPTIONIST（国内の受付のサービス） | タブレットの受付・事前の予定と 6 桁の受付の番号と QR・Slack や Teams など 10 を超えるチャットへの知らせ | https://www.aspicjapan.org/asu/service/15855 |
| 受付のサービスの比べ（BOXIL） | 国内の受付のサービスの機能と価格。担当者が不在のときの代わりの知らせの大切さ | https://boxil.jp/mag/a2956/ |
| Envoy（海外の受付のサービス） | 事前の登録・カレンダーからの招待・メールで送る QR・メールやプッシュでの知らせ・入館証の印刷・来訪を断る人の一覧 | https://envoy.com/features/visitor-pre-registration |
| AI の受付（アバター）の解説 | タブレットやサイネージに人物を出し、声で応対する受付の仕組みと使われる場所 | https://crystal-method.com/blog/ai-avatar-unmanned-reception/ |
| Gemini API のエフェメラル トークン | 端末が Gemini Live に直につなぐための短い時間だけ効く鍵（Q-510 の案 B） | https://ai.google.dev/gemini-api/docs/live-api/ephemeral-tokens |

### B.10 経費の精算と運賃の資料（第 0.723.0 版）

第57章（経費の精算）を考えるときに、2026-12-19 に見た資料。価格と決まりは変わるので、実装の前に見直す。

| 資料 | 見たこと | 所在 |
|---|---|---|
| Google Maps Platform の Q&A | Routes API の公共交通の経路は、日本の事業者を除く | https://developers.google.com/maps/faq |
| Google Maps の URL | 鍵なしで、起点と終点を入れた乗換の画面を開ける | https://developers.google.com/maps/documentation/urls/get-started |
| Google Maps Platform の価格 | 経路の計算（Essentials）は月 1 万回まで無料、その先は 1,000 回 5 ドル | https://developers.google.com/maps/billing-and-pricing/pricing |
| 駅すぱあと API のプラン | 無料・買い切り・スタンダードの違い、90 日の評価版 | https://api-info.ekispert.com/plan/ |
| NAVITIME API | 運賃・IC・定期の控除、契約の窓口ごとの価格 | https://api-sdk.navitime.co.jp/api/specs/description/about_navitime_api.html |
| 国税庁 スキャナ保存の一問一答（令和 8 年 7 月） | 入力の期限・解像度・原本を捨てられる条件・残す年数 | https://www.nta.go.jp/law/joho-zeikaishaku/sonota/jirei/r0807scan/index.htm |
| 駅すぱあと API の利用規約 | 出力の二次利用・AI の機能拡張への利用・時刻の情報の再利用の禁止（第 27 条） | https://docs.ekispert.com/v1/WebService_TOS.pdf |
| 駅すぱあと for web の利用規約 | ほかのサイトやアプリの中に表示することの禁止、複製・転記・二次利用の禁止（第 6 条） | https://roote.ekispert.net/help/terms |
| NAVITIME の利用規約 | データの取得・抽出・二次利用と、その方法を勧めることの禁止（第 2 条） | https://legal.navitime.co.jp/terms/service/top |
| Google Maps Platform のサービスごとの規約 | Routes API でためておけるもの（緯度・経度と場所の ID だけ） | https://cloud.google.com/maps-platform/terms/maps-service-terms |
| 国税庁 電子取引の一問一答（令和 8 年 7 月） | 電子で受け取った領収書の残し方、従業員の立替え | https://www.nta.go.jp/law/joho-zeikaishaku/sonota/jirei/r0807denshi/index.htm |
| 国税庁 No.6496 | 帳簿だけで仕入税額控除が認められる取引（3 万円未満の公共交通・出張旅費など） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6496.htm |
| 国税庁 No.6498 | 適格請求書等保存方式（免税の事業者などからの仕入れの経過措置の割合） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6498.htm |
| 弥生会計のサポート | 弥生インポート形式の 25 項目・税区分・マイナスの額を取り込めないこと | https://support.yayoi-kk.co.jp/subcontents.html?page_id=18545 |
| マネーフォワード クラウド会計のサポート | 仕訳帳のインポートの 27 列 | https://biz.moneyforward.com/support/account/guide/import-books/ib01.html |
| 国税庁 No.2508 | 出張などの旅費のうち、通常必要なものは給与として課税されない | https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2508.htm |

### B.11 帳簿づけと制度の見張りの資料（第 0.731.0 版。会計ソフトの税区分は第 0.734.0 版で足した）

2026-12-19 に原文を読んだもの。

| 資料 | 使ったところ | URL |
|---|---|---|
| 国税庁 飲食料品に係る２年間の消費税率引下げに関するＱ＆Ａ（令和 8 年 12 月改訂） | 1% の期間と対象、8% のまま続く取引、請求書の書き方、免税事業者などからの仕入れの割合 | https://www.nta.go.jp/taxes/shiraberu/zeimokubetsu/shohi/keigenzeiritsu/pdf/0026008-127_qa.pdf |
| e-Gov 法令 API（令和 8 年法律第 102 号） | 公布の日、法令の版の印で変化に気づけること | https://laws.e-gov.go.jp/api/2/swagger-ui |
| 国税庁 税理士制度のＱ＆Ａ | 税理士の仕事の範囲、無償でも当たること（問2-1・問2-2） | https://www.nta.go.jp/taxes/zeirishi/zeirishiseido/qa/pdf/all.pdf |
| 国税庁 No.5930 | 帳簿と書類を残す年数（7 年・10 年） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5930.htm |
| 国税庁 電子帳簿の案内（令和 3 年 11 月） | 電子のまま残す最低限の決まりと、優良な電子帳簿の決まりの違い | https://www.nta.go.jp/publication/pamph/sonota/0018004-061_01.pdf |
| 国税庁の新着のお知らせ・厚生労働省の新着（RSS） | 見張りの見る先として、機械で読めること | https://www.nta.go.jp/information/news/index.htm |
| 弥生会計のサポート（税区分の一覧） | 弥生会計に渡す仕訳の税区分の名前（第58.17節） | https://support.yayoi-kk.co.jp/subcontents.html?page_id=18111 |

### B.12 会計と申告の資料（第 0.735.0 版。決算の分は第 0.736.0 版、消費税の申告の分は第 0.737.0 版、法人税の申告の分は第 0.738.0 版、内訳明細書と概況説明書の分は第 0.739.0 版）

2026-12-19 に原文を読んだもの。

| 資料 | 使ったところ | URL |
|---|---|---|
| 国税庁 税理士制度のＱ＆Ａ 6（問6-1・問6-3） | 税理士業務の範囲。申告書等の作成ソフトの開発・販売は当たらないこと | https://www.nta.go.jp/taxes/zeirishi/zeirishiseido/qa/06.htm |
| 財務省 令和 7 事務年度 国税庁実績評価書 | 税理士が関わった割合（法人税 89.8%・所得税 20.3%） | https://www.mof.go.jp/about_mof/policy_evaluation/nta/fy2025/evaluation/202610ntahyoka_mokuhyo16.pdf |
| 国税庁 法人税のあらましと申告の手引（令和 8 年） | 要る書類・別表の順・設例・期限 | https://www.nta.go.jp/publication/pamph/hojin/aramashi2026/pdf/01.pdf |
| e-Tax ソフトウェア開発業者の方へ・仕様書一覧 | 仕様の公開・帳票間連動仕様書・XML の決まり・試し送信 | https://www.e-tax.nta.go.jp/shiyo/index.htm |
| e-Tax ソフト（WEB 版）のよくある質問 | ほかのソフトが作った `.xtx` を読み込んで送れること | https://www.e-tax.nta.go.jp/toiawase/qa/e-taxweb/49.htm |
| デジタル庁 AI・デジタル改革推進会議 決定文書（2026-12-07） | 人だけを前提とした規制と AI の境の、基本的な考え方 | https://www.digital.go.jp/councils/ai_digital |
| 国税庁 No.2106 定額法と定率法による減価償却 | 計算例（自動テストに使う）・償却の順 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2106.htm |
| 国税庁 No.5403 少額の減価償却資産 | 10 万円・20 万円の境目と、税抜か税込か | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5403.htm |
| 国税庁 No.5404 中古資産の耐用年数 | 簡便法と計算例 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5404.htm |
| 国税庁 No.5408 少額減価償却資産の特例 | 40 万円未満・年 300 万円・従業員 400 人・期限 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5408.htm |
| 国税庁 No.5409 減価償却資産の償却方法の選定 | 届出が無いときの方法 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5409.htm |
| 国税庁 No.5410 定率法の償却 | 計算例（自動テストに使う） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5410.htm |
| 国税庁 No.5211 役員に対する給与 | 毎月同じ額の条件と、変えてよいわけ | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5211.htm |
| 国税庁 No.5265 交際費等の範囲と損金不算入額の計算 | 年 800 万円・1 人 1 万円以下の飲食 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5265.htm |
| 国税庁 No.5320 貸倒損失として処理できる場合 | 3 つの場合と要る書類 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5320.htm |
| 国税庁 No.5380 短期前払費用 | 1 年以内の前払い | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5380.htm |
| 国税庁 No.5759 法人税の税率 | 税率と期限 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5759.htm |
| 国税庁 No.6367 貸倒れに係る税額の調整（2026-12-20 に確認） | 貸倒れのときの消費税 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6367.htm |
| 減価償却資産の耐用年数等に関する省令（e-Gov） | 別表の耐用年数・償却率・保証率 | https://laws.e-gov.go.jp/law/340M50000040015 |
| 地方税法（e-Gov） | 法人住民税と法人事業税の標準税率・均等割（51 条・52 条・72 条の 24 の 7・312 条・314 条の 4） | https://laws.e-gov.go.jp/law/325AC0000000226 |
| 特別法人事業税及び特別法人事業譲与税に関する法律（e-Gov） | 税率（7 条） | https://laws.e-gov.go.jp/law/431AC0000000004 |
| e-Tax 仕様書一括ダウンロード（2026-12-20 に取得） | 手続き `RSH0020`・`RSH0040`・`RHO0012` の帳票と欄・XML の決まり・税務署の番号・決算書の CSV の形と標準の勘定科目の名前 | https://www.e-tax.nta.go.jp/shiyo/ksk2/download/e-taxall.CAB |
| 国税庁 法人用 消費税及び地方消費税の申告書（一般用）の書き方 | 計算の順と設例（自動テストに使う） | https://www.nta.go.jp/publication/pamph/shohi/kaisei/yoshiki/pdf/202411_01.pdf |
| 国税庁 法人用 消費税及び地方消費税の申告書（簡易課税用）の書き方 | 事業の種類と特例・設例（自動テストに使う） | https://www.nta.go.jp/publication/pamph/shohi/kaisei/yoshiki/pdf/202411_02.pdf |
| 国税庁 適用額明細書の記載の手引（令和 8 年。2026-12-20 に確認） | 業種の番号と、特例の区分番号 | https://www.nta.go.jp/publication/pamph/hojin/tekiyougaku/r08.htm |
| 国税庁 法人事業概況説明書の書き方（2026-12-20 に確認） | 概況説明書の欄ごとの書き方 | https://www.nta.go.jp/taxes/tetsuzuki/shinsei/annai/hojin/shinkoku/pdf/0021004-100.pdf |

年度の見込みと特例の比べ（第58.21節）のために、2026-12-20 に原文を読んだもの。

| 資料 | 使ったところ | URL |
|---|---|---|
| 国税庁 No.5927-2 中小企業者等の賃上げの税額控除 | 割合と率・20% の上限・5 年の繰り越し・設立した年度 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5927-2.htm |
| 国税庁 令和 8 年度 法人税関係法令の改正の概要（賃上げ） | 教育訓練費の上乗せの廃止。ほかは続くこと | https://www.nta.go.jp/publication/pamph/hojin/kaisei_gaiyo2026/pdf/F.pdf |
| 租税特別措置法（e-Gov） | 42 条の 6（中小企業投資促進税制）・42 条の 12 の 4（経営強化税制）・42 条の 12 の 5（賃上げの控除の率・上限・使えない年度）・66 条の 12（繰戻しの期間） | https://laws.e-gov.go.jp/law/332AC0000000026 |
| 国税庁 No.5433 中小企業投資促進税制 | 設備ごとの額・率・期限・使えない業種 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5433.htm |
| 国税庁 No.5434 中小企業経営強化税制 | 設備ごとの額・率・要る認定・期限 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5434.htm |
| 国税庁 No.5763 欠損金の繰戻しによる還付 | 条件と期限 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5763.htm |
| 国税庁 欠損金の繰戻しによる還付の請求 | 還付請求書の様式と記載要領・対象になる年度・出す期限 | https://www.nta.go.jp/taxes/tetsuzuki/shinsei/annai/hojin/annai/1554_14.htm |
| 国税庁 特別償却の付表の記載の仕方（令和 8 年） | 付表に書く条文・率・区分・認定と確認の日・参考の欄 | https://www.nta.go.jp/taxes/tetsuzuki/shinsei/annai/hojin/shinkoku/itiran2026/pdf/toku_ichiran.pdf |
| 法人税法（e-Gov） | 80 条（繰戻しの還付の計算） | https://laws.e-gov.go.jp/law/340AC0000000034 |
| 国税庁 No.5762 欠損金の繰越控除 | 10 年の繰り越し | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5762.htm |
| 国税庁 No.5350 使用人賞与の損金算入時期 | 未払の賞与の 3 つの条件 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5350.htm |
| 国税庁 No.6505 簡易課税制度 | 5,000 万円・みなし仕入率・届出の期限・やめる届出 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6505.htm |
| 国税庁 No.6629 消費税の各種届出書 | 届出ごとの期限 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6629.htm |
| 国税庁 No.6502 高額特定資産を取得した場合等 | 簡易課税を届け出られない期間 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6502.htm |
| 中小機構 経営セーフティ共済（掛金・解約・加入資格） | 掛金の額と上限・前払い・解約手当金の率・要る明細書 | https://kyosai-web.smrj.go.jp/customer/tkyosai/installment/ |
| 中小機構 税制の特例の変更のお知らせ（2024-08-23） | 解約して 2 年たたない再加入の掛金は、費用にならないこと | https://www.smrj.go.jp/kyosai/tkyosai/news/2024/aihbak0000001tdr.html |
| 国税庁 法人税の申告書の様式と記載要領（令和 8 年） | 別表六(六)・六(十五)・六(二十三)・六(二十四)・十(八)・十六 の欄と計算の順 | https://www.nta.go.jp/taxes/tetsuzuki/shinsei/annai/hojin/shinkoku/itiran2026/01.htm |
| 地方法人税法（e-Gov） | 6 条（控除の後の法人税額がもとになること）・23 条（繰戻しで一緒に戻ること） | https://laws.e-gov.go.jp/law/426AC0000000011 |
| 防衛力強化のための財源の確保に関する特別措置法（e-Gov） | 10 条（もとになる法人税額）・33 条（繰戻しの還付） | https://laws.e-gov.go.jp/law/505AC0000000069 |
| 地方税法（e-Gov）附則 8 条 | 中小企業の税額控除が、法人税割にも及ぶこと | https://laws.e-gov.go.jp/law/325AC0000000226 |
| 中小機構 経営セーフティ共済の特長 | 借りられる額（掛金の 10 倍・最高 8,000 万円・回収できない額まで）・12 か月未満の解約は戻らないこと | https://www.smrj.go.jp/kyosai/tkyosai/about/features/index.html |
| 自由民主党 令和 9 年度税制改正大綱（2026-12-18） | 近く変わる予定（77〜87 ページ・94 ページ）。**法律になる前の案** | https://www.jimin.jp/news/policy/214884.html |

税の質問への答え（第58.22節）のために、2026-12-20 に原文を読んだもの。

| 資料 | 使ったところ | URL |
|---|---|---|
| 国税庁 タックスアンサー コード一覧 | 分類ごとのページの数・題名の一覧 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/code/index.htm |
| 国税庁 利用規約・免責事項・著作権 | 公共データ利用規約（第1.0版）で使えること・出典と加工の書き方 | https://www.nta.go.jp/chuijiko/copy.htm |
| 国税庁 No.5402 修繕費とならないものの判定 | 判定の順と境目（20 万円・3 年・60 万円・10%・30%） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5402.htm |
| 国税庁 No.5261 交際費等と福利厚生費との区分 | 分ける条件 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5261.htm |
| 国税庁 No.2792 源泉徴収が必要な報酬・料金等とは | 対象になる支払い | https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2792.htm |
| 国税庁 No.7105 金銭又は有価証券の受取書、領収書 | 領収書の印紙の境目と額 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/inshi/7105.htm |
| 国税庁 No.2793 報酬・料金等の源泉徴収義務者 | 法人に払うときと、消費税を分けて書いたとき | https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2793.htm |
| 国税庁 No.2795 原稿料や講演料等を支払ったとき | 率・100 万円の境目・旅費の扱い | https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2795.htm |
| 国税庁 No.2798 弁護士や税理士等に支払う報酬・料金 | 率と 100 万円の境目 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2798.htm |
| 国税庁 No.2801 司法書士等に支払う報酬・料金 | 1 万円を引いてからの率 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2801.htm |
| 国税庁 No.2804 外交員等に支払う報酬・料金 | 月 12 万円を引いてからの率 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2804.htm |
| 国税庁 No.2505 源泉所得税及び復興特別所得税の納付期限と納期の特例 | 納める日と、特例の対象になる報酬 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2505.htm |
| 国税庁 No.5100 新設法人の届出書類 | 届出ごとの期限 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5100.htm |
| 国税庁 No.5403 少額の減価償却資産になるかどうかの判定の例示 | 1 組で使う物の数え方 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5403.htm |
| 国税庁 No.5408 中小企業者等の少額減価償却資産の取得価額の損金算入の特例 | 額・年の上限・従業員の数 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5408.htm |
| 国税庁 No.7102 請負に関する契約書・No.7104 継続的取引の基本となる契約書 | 第 2 号文書と第 7 号文書になる条件 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/inshi/7102.htm |
| 国税庁 No.7108 不動産の譲渡、建設工事の請負に関する契約書に係る印紙税の軽減措置 | 軽減した税額と期限 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/inshi/7108.htm |
| 国税庁 No.7124 消費税額等が区分記載された契約書等の記載金額 | 消費税を除いて見る書類 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/inshi/7124.htm |
| 国税庁 No.7140・No.7141 印紙税額の一覧表 | 書類ごとの税額 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/inshi/7140.htm |
| 国税庁 質疑応答事例（法人税・消費税・源泉所得税・印紙税・法定調書） | 読み足す先と、評価の問題の正解 | https://www.nta.go.jp/law/shitsugi/01.htm |
| 国税庁 質疑応答事例 法人税（役員の給与。増額の改定） | 上乗せした分だけが費用にならないこと | https://www.nta.go.jp/law/shitsugi/hojin/11/03.htm |
| 国税庁 質疑応答事例 印紙税（クレジット販売・NPO 法人・法人組織の病院の受取書） | 領収書の印紙が要らない場合 | https://www.nta.go.jp/law/shitsugi/inshi/19/37.htm |
| 国税庁 福岡国税局 文書回答事例（注文請書を電磁的記録で送る場合） | 電子で渡した書類に印紙が要らないこと | https://www.nta.go.jp/about/organization/fukuoka/bunshokaito/inshi_sonota/081024/02.htm |
| 国税庁 青色申告書の承認の申請 | 期限 | https://www.nta.go.jp/taxes/tetsuzuki/shinsei/annai/hojin/annai/1554_14.htm |
| 国税庁 源泉所得税の改正のあらまし（2027 年からの率） | 防衛特別所得税が始まっても、合わせた率は変わらないこと | https://www.nta.go.jp/publication/pamph/pdf/0026005-024_02.pdf |
| 国税庁 令和9年分 源泉徴収税額表（2026-08-31 公開） | 月額表・賞与の算出率の表・「税額表の使い方」の設例 | https://www.nta.go.jp/publication/pamph/gensen/zeigakuhyo2027/01.htm |
| 国税庁 防衛特別所得税及び復興特別所得税（源泉徴収関係）Q&A（令和 8 年 5 月） | 2027 年から防衛特別所得税が 1%、復興特別所得税が 1.1% になり、合計の 2.1% は変わらないこと | https://www.nta.go.jp/publication/pamph/pdf/0026005-024_03.pdf |
| 国税庁 電話相談センター | 番号・時間・選ぶ番号 | https://www.nta.go.jp/taxes/shiraberu/sodan/denwa-sodan/index.htm |
| 国税庁 税の相談 | 個別の取引の照会と、文書回答手続の窓口があること（手続きの条件は、作る前に読む） | https://www.nta.go.jp/taxes/shiraberu/sodan/index.htm |

検索の結果だけで、原文を開いて確かめていないもの: 法人の代表者がマイナンバーカードで署名できること、PCdesk（DL 版）がほかのソフトの XML を取り込めること、グレーゾーン解消制度に AI の税務相談の先例が無いこと。段 3 を作る前に確かめる。

### B.13 個人事業会計の資料（第 0.761.0 版）

2026-12-21 に原文を読んだもの。タックスアンサーは「令和8年4月1日現在法令等」の版。

| 資料 | 使ったところ | URL |
|---|---|---|
| 国税庁 No.2072 青色申告特別控除 | 65 万円・55 万円・10 万円の要件。令和 9 年分から要件と額が変わること | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2072.htm |
| 国税庁 令和 9 年分以後の青色申告特別控除の判定の図 | 最高 75 万円・65 万円の分かれ道（図の文字が崩れ、条件の一部は読み取れなかった） | https://www.nta.go.jp/taxes/shiraberu/shinkoku/kojin_jigyo/0026011-122.pdf |
| 国税庁 No.2210 やさしい必要経費の知識 | 家事関連費は、業務に直接要ったことが明らかに区分できる部分だけ | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2210.htm |
| 所得税基本通達 45-1・45-2 | 業務の部分が 50% を超えるか。50% 以下でも区分できればその部分 | https://www.nta.go.jp/law/tsutatsu/kihon/shotoku/07/01.htm |
| 所得税基本通達 77-2・77-5・77-6 | 自宅兼店舗の地震保険料の按分。おおむね 90% 以上が住居なら全額を住居の分 | https://www.nta.go.jp/law/tsutatsu/kihon/shotoku/16/04.htm |
| 国税庁 令和 8 年分 青色申告決算書（一般用）の書き方 | 按分の基準（面積・保険金額・点灯の時間など）・少額の特例の書き方 | https://www.nta.go.jp/taxes/shiraberu/shinkoku/tebiki/2026/pdf/037.pdf ・ https://www.nta.go.jp/taxes/shiraberu/shinkoku/tebiki/2026/pdf/025.pdf |
| 国税庁 令和 8 年分 収支内訳書（一般用）の書き方 | 白色申告の決算・租税公課 | https://www.nta.go.jp/taxes/shiraberu/shinkoku/kojin_jigyo/kichou09.pdf |
| 国税庁 No.2075 青色事業専従者給与と事業専従者控除 | 専従者の条件と届出の期限・配偶者控除と扶養控除の対象外 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2075.htm |
| 国税庁 No.2090 新たに事業を始めたときの届出など | 開業届・青色申告の承認申請・給与支払事務所等の開設届の期限 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2090.htm |
| 国税庁 No.6601 消費税の確定申告 | 個人事業者の期限は翌年 3 月 31 日 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6601.htm |
| 国税庁 No.2100 減価償却のあらまし | 定額法が既定・少額の特例（40 万円未満、令和 11 年 3 月 31 日まで） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2100.htm |
| 税務大学校 論叢 108 号 | 所得税の減価償却は強制償却であること（国税庁の公式の見解ではない） | https://www.nta.go.jp/about/organization/ntc/kenkyu/ronsou/108/03/03.pdf |
| 国税庁 No.2798 弁護士や税理士等に支払う報酬・料金 | 10.21%・100 万円を超える部分は 20.42% | https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2798.htm |
| 国税庁 No.2502・No.2505 | 給与を払う個人の源泉徴収義務・納期の特例 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2502.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2505.htm |
| 国税庁 令和 8 年分 法定調書の手引き | 法定調書・合計表・給与支払報告書の期限（令和 9 年 2 月 1 日） | https://www.nta.go.jp/publication/pamph/hotei/tebiki2026/PDF/01.pdf |
| 国税庁 令和 8 年分 所得税の確定申告の手引き | 受付の期間（2027 年 2 月 16 日〜3 月 15 日）・住民税と事業税の申告が要らないこと・第一表と第二表の書き方と記入例・公的年金等控除・所得金額調整控除・医療費と寄附の控除・税額の速算表 | https://www.nta.go.jp/taxes/shiraberu/shinkoku/tebiki/2026/pdf/001.pdf |
| 国税庁 No.1199 基礎控除 | 令和 8 年分から合計所得金額で 7 段階・令和 10 年分以後の額 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1199.htm |
| 国税庁 No.1140・No.1145 | 生命保険料控除・地震保険料控除 | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1140.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1145.htm |
| e-Tax 仕様書一覧（所得税関係） | 所得税の XML の仕様の公開（令和 8 年 11 月 25 日の更新） | https://www.e-tax.nta.go.jp/shiyo/ksk2/ksk2_shiyo3.htm |
| e-Tax 令和 9 年 1 月 4 日受付開始の帳票 | 所得税の申告書（KOA020）・青色申告決算書（一般用 KOA210）・収支内訳書 | https://www.e-tax.nta.go.jp/shiyo/chohyo/shiyo_chohyo_20260924.pdf |
| 国税庁 No.1211-1・No.1211-3・No.1212・No.1213・No.1214 | 住宅ローン控除の率・上限・年数・所得の上限。2 年目からの手続き（2027-01-01 に読んだ） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1211-1.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1211-3.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1212.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1213.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1214.htm |
| 租税特別措置法通達 41-29 | 住まいの部分がおおむね 90% 以上なら、全体を住宅ローン控除の対象にしてよいこと（同） | https://www.nta.go.jp/law/tsutatsu/kobetsu/shotoku/sochiho/801226/sinkoku/57/41/01.htm |
| 国税庁 No.1260・No.1263・No.1266 | 政党・認定 NPO 法人・公益社団法人などへの寄附の税額控除（同） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1260.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1263.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1266.htm |
| 国税庁 No.2070・No.2250 | 赤字の 3 年の繰り越しと繰戻し・損益通算（同） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2070.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/2250.htm |
| 国税庁 青色申告決算書の書き方・収支内訳書の書き方（令和 8 年分） | 不動産所得用の欄の決まり・両方ある人の貸借対照表・青色申告特別控除の分け方（第61.22.5節） | https://www.nta.go.jp/taxes/shiraberu/shinkoku/tebiki/2026/pdf/037.pdf ・ https://www.nta.go.jp/taxes/shiraberu/shinkoku/tebiki/2026/pdf/034.pdf |
| 所得税基本通達 26-9・租税特別措置法通達 41の4-3 | 事業としての規模の目安・土地の利息の分け方（同） | https://www.nta.go.jp/law/tsutatsu/kihon/shotoku/04/02.htm ・ https://www.nta.go.jp/law/tsutatsu/kobetsu/shotoku/sochiho/801226/sinkoku/57/41/04.htm |
| 国税庁 No.1370・No.1373・No.1391 | 不動産所得・事業としての規模の目安・土地のローンの利息の分の赤字（同） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1370.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1373.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1391.htm |
| 国税庁 No.6503 | 新しく作った法人の消費税（同） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shohi/6503.htm |
| 国税庁 No.7191 | 会社の設立の登記の登録免許税（第61.22.8節。同） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/inshi/7191.htm |
| 国税庁 No.5762 | 法人の赤字の繰り越しは 10 年（同） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/hojin/5762.htm |
| 公証人手数料令 第35条（e-Gov 法令検索） | 定款の認証の手数料（同） | https://laws.e-gov.go.jp/law/405CO0000000224 |
| こども家庭庁 子ども・子育て支援特別会計（令和 8 年度） | 会社だけが納める子ども・子育て拠出金の率（0.36%。同） | https://www.cfa.go.jp/policies/budget/tokubetsukaikei/kodomokosodate-r08 |
| e-Tax 申告書等情報取得サービス | 直近 3 年分の申告書と決算書を PDF で取れること（同） | https://www.e-tax.nta.go.jp/toiawase/qa/yokuaru_shutoku-service/03.htm |
| 東京都主税局 個人事業税 | 業種と率・年 290 万円の控除・青色申告特別控除を足し戻すこと（同） | https://www.tax.metro.tokyo.lg.jp/kazei/kojin_ji.html |
| 日本年金機構 国民年金保険料 | 令和 8 年度は月 17,920 円（同） | https://www.nenkin.go.jp/service/kokunen/hokenryo/hokenryo.html |
| 厚生労働省 iDeCo の拠出限度額の資料 | 自営業の人は、2026 年 12 月分の掛金から国民年金基金などと合わせて月 7.5 万円（検索の結果の抜き書きで読んだ。原文は作るときに読む） | https://www.mhlw.go.jp/content/12500000/001726959.pdf |
| 租税特別措置法 第25条の2（e-Gov 法令検索） | 令和 9 年分からの青色申告特別控除の額と条件（第61.10節。同） | https://laws.e-gov.go.jp/law/332AC0000000026 |
| 地方税法（e-Gov 法令検索） | 住民税の控除の額・所得割と均等割・個人事業税の業種と率・納期（第61.22.6節。同） | https://laws.e-gov.go.jp/law/325AC0000000226 |
| 長野市 令和 9 年度の控除の種類 | 住民税の控除の額の照らし合わせ（同） | https://www.city.nagano.nagano.jp/n062000/contents/p005573.html |
| 総務省 ふるさと納税のしくみ | 自己負担が 2,000 円で済む上限の計算（同） | https://www.soumu.go.jp/main_sosiki/jichi_zeisei/czaisei/czaisei_seido/furusato/mechanism/deduction.html |
| 日本年金機構 国民年金の前納 | 先払いの割引と、払える期間（同） | https://www.nenkin.go.jp/service/kokunen/hokenryo/zenno.html |
| 中小機構 小規模企業共済 | 掛金の上限・加入できる人・解約したときに戻る額（同） | https://www.smrj.go.jp/kyosai/skyosai/features/index.html ・ https://kyosai-web.smrj.go.jp/skyosai/entry/index_02.html ・ https://kyosai-web.smrj.go.jp/customer/skyosai/claim/index_03.html |
| iDeCo 公式サイト・厚生労働省 国民年金基金の上限の資料 | 掛金の上限（月 7.5 万円）と、合わせて数えるもの（同） | https://www.ideco-koushiki.jp/start/index.html ・ https://www.mhlw.go.jp/content/12503000/001763980.pdf |
| 厚生労働省 国民健康保険の賦課限度額 | 令和 8 年度の区分ごとの上限（同） | https://www.mhlw.go.jp/content/12401000/001768124.pdf |
| 新宿区・名古屋市 国民健康保険料の案内 | 納付通知書に書いてあることと、計算のしかた（同） | https://www.city.shinjuku.lg.jp/kenkou/hoken01_000001_00058.html ・ https://www.city.nagoya.jp/kurashi/hoken/1011736/1011793/1011794/1011799.html |
| 国税庁 No.1120・No.1122・No.1130・No.1155・No.1180・No.1195 | 税の質問の問題集の正解（第61.22.7節。同） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1120.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1122.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1130.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1155.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1180.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1195.htm |
| 国税庁 No.1379・No.7105 | 修繕費・領収書の印紙（同） | https://www.nta.go.jp/taxes/shiraberu/taxanswer/shotoku/1379.htm ・ https://www.nta.go.jp/taxes/shiraberu/taxanswer/inshi/7105.htm |
| 国税庁 電話相談 | 番号の選び方と受付の時間（同） | https://www.nta.go.jp/taxes/shiraberu/sodan/denwa-sodan/index.htm |
| 令和 9 年度税制改正の大綱（2026-12-25 閣議決定） | 国民健康保険税の上限の引き上げ・住宅ローン控除の添付書類の見直し（同） | https://www.mof.go.jp/tax_policy/tax_reform/outline/fy2027/20261225taikou.pdf |

国税庁の文が見つからなかったもの: 店舗だけの建物の火災保険と地震保険を全額経費にしてよいと名指しした文・自家用車の按分に絞った文・事業主本人の自宅と店舗の行き来の扱い（第61.7節・Q-609）。
