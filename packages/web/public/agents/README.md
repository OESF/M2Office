# 業務エージェントの絵

ダッシュボードの「業務の状態」で、業務ごとに出すロボットの絵です（仕様書 第6.7.4.3節）。
**受け持ちがあるあいだは、絵を輪で囲んで動かします。** 待機している業務は、輪を出さず止めます。
**待機でも色は落としません**（灰色にすると、何の絵なのか分からなくなるため）。

## 置き方

このディレクトリに、次の名前で置いてください。

```
agent01.png ～ agent80.png
```

置いた画像は `/agents/agent01.png` として配信されます。
**置いていない番号は、画面に出ません**（絵の場所ごと詰めて、文字だけになります）。

## 番号の割り当て（台帳）

**この表が、絵の番号の台帳です。** 番号ごとに、どの業務が使っているかを 1 行で書きます。
業務エージェントの定義（公式のカタログは `packages/core/src/agents/`、内蔵の拡張は各拡張の `agents.ts`）の `face` に、ここで決めた番号を書きます。

| 番号 | 業務 | 入っている所 |
|---|---|---|
| 1 | 社内ナレッジ Q&A（`knowledge-qa`） | 公式のカタログ |
| 2 | 議事録の作成・共有（`minutes`） | 公式のカタログ |
| 3 | メールの整理・下書きの作成（`inbox-triage`） | 公式のカタログ |
| 4 | 日程調整（`scheduling`） | 公式のカタログ |
| 5 | 週次ブリーフ（`weekly-brief`） | 公式のカタログ |
| 6 | 秘書の調べもの（`secretary-lookup`） | 公式のカタログ |
| 7 | 予定の登録（`calendar-register`） | 公式のカタログ |
| 8 | 朝のブリーフ（`morning-brief`） | 公式のカタログ |
| 9 | 会議の準備（`meeting-prep`） | 公式のカタログ |
| 10 | 返信待ちの追跡（`reply-followup`） | 公式のカタログ |
| 11 | 文書の作成（`document-draft`） | 公式のカタログ |
| 12 | 表の作成（`sheet-builder`） | 公式のカタログ |
| 13 | スライドの作成（`slides`） | 公式のカタログ |
| 14 | 段取りの報告（`secretary-plan-report`） | 公式のカタログ |
| 15 | コラムのサイネージ用（`web-columns:signage`） | コラムの作成 |
| 16 | 録音のまとめ（`recording-notes`） | 公式のカタログ |
| 17 | 契約の台帳（`contracts:ledger`） | 契約の管理 |
| 18 | 補助金・助成金の案内（`subsidies:guide`） | 補助金・助成金の案内 |
| 19 | 会員とポイント（`members:desk`） | 会員とポイント |
| 20 | 会員に LINE で知らせる（`members:line-send`） | 会員とポイント |
| 21 | 販促物の作成（`print-designs:desk`） | 販促物の作成 |
| 22 | 見積書の作成（`quote`） | 公式のカタログ |
| 23 | 日程調整の招待（`scheduling-confirm`） | 公式のカタログ |
| 24 | 採用支援（`recruiting`） | 公式のカタログ |
| 25 | 外部のアプリからの配信（`delivery-send`） | 公式のカタログ |
| 26 | 注文書の作成（`sales-docs:purchase-order`） | 販売の書類と受注 |
| 27 | 納品書の作成（`sales-docs:delivery-note`） | 販売の書類と受注 |
| 28 | 請求書の作成（`sales-docs:invoice`） | 販売の書類と受注 |
| 29 | 領収書の作成（`sales-docs:receipt`） | 販売の書類と受注 |
| 30 | 受注の取り込み（`sales-docs:order-intake`） | 販売の書類と受注 |
| 31 | 名刺の取り込み（`business-cards:import`） | 名刺管理 |
| 32 | 名刺の修正（`business-cards:update`） | 名刺管理 |
| 33 | 在庫の記録（`inventory:record`） | 在庫管理 |
| 34 | 納品書から入庫（`inventory:slip`） | 在庫管理 |
| 35 | 発注の下書き（`inventory:order`） | 在庫管理 |
| 36 | まとめてのメール（`business-cards:bulk-mail`） | 名刺管理 |
| 37 | コラムの下書き（`web-columns:draft`） | コラムの作成 |
| 38 | コラムを WordPress に入れる（`web-columns:place`） | コラムの作成 |
| 39 | コラムのカバー（`web-columns:cover`） | コラムの作成 |
| 40 | コラムの表現の決まり（`web-columns:rules`） | コラムの作成 |
| 41 | 問い合わせを残す（`inquiries:record`） | 問い合わせの記録 |
| 42 | 問い合わせを調べる（`inquiries:lookup`） | 問い合わせの記録 |
| 43 | 問い合わせの返事の下書き（`inquiries:reply-draft`） | 問い合わせの記録 |
| 44 | 問い合わせの返事を送る（`inquiries:reply-send`） | 問い合わせの記録 |
| 45 | 競合を探す（`competitors:find`） | 競合の分析 |
| 46 | 競合の分析（`competitors:analyze`） | 競合の分析 |
| 47 | お知らせの下書き（`announcements:draft`） | お知らせの作成 |
| 48 | お知らせを出す（`announcements:publish`） | お知らせの作成 |
| 49 | Web について聞く（`web-review:ask`） | Webの分析 |
| 50 | Web の依頼文を送る（`web-review:request`） | Webの分析 |
| 51 | 注文請書の作成（`sales-docs:acknowledgement`） | 販売の書類と受注 |
| 52 | 意思決定支援（`decisions:consult`） | 意思決定支援 |
| 53 | 意思決定支援の材料集め（`decisions:gather`） | 意思決定支援 |
| 54 | 資料（`library:desk`） | 資料 |
| 55 | メールの返事を送る（`mail-reply-send`） | 公式のカタログ |
| 56 | サイトの直し案（`site-updates:edit`） | サイトの更新 |
| 57 | サイトに入れる（`site-updates:apply`） | サイトの更新 |
| 58 | 会社の見た目（`company-design`） | 公式のカタログ |
| 59 | 拡張機能を作る（`extension-builder`） | 公式のカタログ |
| 60 | 報告の書き出し（`report-export`） | 公式のカタログ |
| 61 | サイトのチャット（`inquiries:site-chat`） | 問い合わせの記録 |
| 62 | 受付の予定（`reception:desk`） | 受付 |
| 63 | 受付の招待（`reception:invite`） | 受付 |
| 64 | 経費の受付（`expenses:desk`） | 経費の精算 |
| 65 | 帳簿と経営の相談（`accounting:desk`） | 会計 |
| 66 | お客様の相談（`crm:assist`） | 顧客管理 |
| 67 | フォローのメール（`crm:followup-mail`） | 顧客管理 |
| 68 | 事業の帳簿と経営の相談（`sole-accounting:desk`） | 個人事業会計 |
| 69 | プロジェクトの相談（`projects:assist`） | プロジェクト管理 |
| 70 | 週の報告を Chat に流す（`projects:weekly-chat`） | プロジェクト管理 |
| 71 | 協力者に問い合わせる（`projects:partner-ask`） | プロジェクト管理 |
| 72 | 会社の決まりづくり（`company-rules`） | 公式のカタログ |
| 73 | 会社の決まりをメールで知らせる（`company-rules-mail`） | 公式のカタログ |
| 74 | 確定申告の準備（`sole-accounting:income`） | 個人事業会計 |
| 75 | お客様の取り込み（`crm:import`） | 顧客管理 |
| 76 | 入金をたずねるメール（`sole-accounting:late-mail`） | 個人事業会計 |
| 77 | 画像と動画の作成（`media-studio:desk`） | 画像と動画の作成 |
| 78 | 入金をたずねるメール（`accounting:late-mail`） | 会計 |
| 79 | 表をプロジェクトにする（`projects:import`） | プロジェクト管理 |
| 80 | 満足度を聞く（`crm:survey`） | 顧客管理 |

**未使用: なし**

### 業務を足すとき

1. 上の「未使用」から番号を 1 つ選びます（**ほかの業務が使っている番号を使い回さない**）
2. その番号の行を表に足し、「未使用」から外します
3. 業務の定義の `face` に、その番号を書きます

`packages/core/test/agent-faces.test.ts` が、**この表と、公式のカタログ・内蔵の拡張の業務の `face` が 1 つずつ合っているか**
（番号の重なり・表に無い業務・業務の無い行・未使用の書き方の誤り）を確かめます。食い違えば `npm test` が止まります。

`face` を書かない定義（会社が後から入れた拡張機能の業務）は、ID から機械的に決めます（`agentFace()`）。
ダッシュボードに並べるときは、ここで使っている番号と重ならないように、次の空いている番号にずらします（`assignAgentFaces()`）。

81 個目が要るようになったら、画像を足したうえで
`packages/shared/src/types/agent.ts` の `AGENT_FACE_COUNT` を増やしてください。
枚数を増やすと、`face` を書かない業務の絵（ID から決まる番号）が一度だけ入れ替わります。

## 画像の決まり

| 項目 | 内容 |
|---|---|
| 形式 | PNG（**背景は透過**。囲みの色の上に置くため） |
| 大きさ | **200×200 ピクセル**（正方形） |
| 表示 | **48 ピクセル**に縮小して、縦横の比を保ったまま収めます |
| 容量 | 1 枚 500 KB までを目安に |

画面では 48 ピクセルで出ますが、**200 ピクセルで作ってください。**
画素の細かい画面（Retina など）では、1 ピクセルが 2 画素で描かれるためです。

**同じ画風でそろえてください。** 1 つだけ画風が違うと、そこに意味があるように見えます。

## 権利について

**ここに置く画像の権利は、置く人が確かめてください。**
製品には、権利の確かめられない画像を同梱しません。
生成した画像を使う場合は、使った道具の利用条件（商用利用の可否）を確かめてください。
