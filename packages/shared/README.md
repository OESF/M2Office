# @m2office/shared

型定義と定数だけを置くパッケージ。画面・API・ワーカーが共通で参照します。

**実装（ドメインロジック）は置きません。** それは `@m2office/core` の役割です。

## 前提

Node.js 22 以上。単体では動かさず、他のパッケージから参照されます。

## 構成

```
src/types/agent.ts    エージェント定義のスキーマ（schema_version: 1）と危険度
src/types/run.ts      ジョブ・実行・ステップ・承認・成果物
src/types/tenant.ts   テナント・利用者・要求ごとの文脈・権限の画面での名前（`roleLabel`）
src/types/audit.ts    監査ログ
src/types/cards.ts    名刺管理（連絡先・名刺・読み取った項目・範囲。仕様書 第27章）
src/types/deliveries.ts 外部のアプリからの配信の依頼（依頼・結果・停止の形・上限 DELIVERY_MAX_RECIPIENTS・1 日の上限・照合の値と結果を持つ日数。仕様書 第13.4.4節）
src/types/slide-designs.ts スライドの組み込みのデザイン（SLIDE_DESIGNS の 6 つ・色・字体・表紙の飾り・findSlideDesign。組み立てと画面の見本の絵が同じ定義を使う。仕様書 第9.4.2節）
src/types/sales-docs.ts 販売の書類と受注（書類・受注・品目・候補・会社の設定。仕様書 第42章）
src/types/tax.ts      消費税の区分と日付で変わる税率（税率の表 TAX_RATE_TABLE・予定の変更・品名からの区分の推し量り・税率が変わる日・帳票の印と内訳。制度が変わったら更新で直す。仕様書 第15.1.1節）
src/types/law-watch.ts 制度の見張りの型と言葉・文の中の日付の読み取り（西暦・和暦）・取り出した数と日付の元の文との突き合わせ（仕様書 第59章）
src/types/law-bulletin.ts 制度の変更を会社に知らせる文と、まだ対応していない変更の型・いま届けるか・急ぐか・文の日付と数の元の文との突き合わせ（仕様書 第59.12.7節）
src/types/accounting-return.ts 申告の型と言葉（申告書に書く会社の情報・会社の答え・申告書の欄・ファイルの形。仕様書 第58.19節）
src/types/accounting-accounts.ts 科目の一覧の読み込みの型（読んだ行・合わせた案。仕様書 第58.24節）
src/types/accounting-deadlines.ts 届出と申告の期限の型と上限（仕様書 第58.23節）
src/types/accounting-outlook.ts 会計の年度の見込みと特例の比べの型と言葉（仕様書 第58.21節）
src/types/accounting-corporate.ts 法人税の申告の型と言葉（会社の答え・対応していないもの・株主の続き柄・業種の番号。仕様書 第58.19.3節）
src/types/accounting-details.ts 勘定科目内訳明細書と法人事業概況説明書の、様式ごとの欄の表と型（画面・確かめ・控え・申告のデータが、この 1 つの表を使う。仕様書 第58.19.3.1節）
src/my-number.ts      申告のデータに、マイナンバーをブラウザーの中だけで書き込む部品（番号を書く人の読み取り・12 桁の確かめ・書き込み。サーバーでは使わない。仕様書 第61.11節、ADR-0204）
src/types/accounting-closing.ts 決算の型と言葉（9 つの項目・固定資産・償却の方法・会社の答え・税額の見込み。仕様書 第58.18節）
src/types/accounting.ts 会計の型と言葉（科目の標準の一覧・仕訳・口座・点検・試算表・経営の相談・書き出しの形・上限 BK_LIMITS・年度の計算。仕様書 第58章）
src/types/runtime.ts  稼働環境（Node.js のサポートの表 NODE_RELEASE_LINES とセキュリティの修正の下限 secure・nodeSupport・compareNodeVersions・環境の形。リリースのたびに公式の予定とセキュリティの発表と見比べる。仕様書 第8.6.7.1節）
```

## 主なもの

| 名前 | 内容 |
|---|---|
| `AgentDefinition` | エージェント定義。条件分岐を持たない（仕様書 第9.2.1節） |
| `RiskLevel` | ツールの危険度。承認の要否を決める |
| `alwaysRequiresApproval()` | `external-send` 以上かどうかを判定する |
| `RunStatus` | 実行の状態。`awaiting_approval` が中断を表す |
| `RequestContext` | 要求ごとに確定するテナント境界 |

## 関連文書

- 仕様書 [第9.2節 エージェント定義のスキーマ](../../spec/09-agent-platform.md)
- 仕様書 第19.1節 主要エンティティ
