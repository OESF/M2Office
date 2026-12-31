# M2Office

> 現在の版: v0.76.0（2026-12-31）。変更の履歴は [CHANGELOG.md](CHANGELOG.md)

中小企業向けの AI エージェントシステムです。従業員ひとりひとりに AI の秘書が付き、メール・予定・文書・社内の規程を踏まえて仕事を手伝います。
定型の業務は業務エージェントが代わりに行い、**社外への送信とお金の確定だけは、人の承認を経てから**実行します。
Google Workspace とつないで使い、会社ごとに分けた 1 つのサービスとして、クラウドか社内のサーバーで動かします。

**すべて無償です。** クラウド版も、自分で動かす形も、拡張機能も、料金はかかりません。
**Mark Brain Labs.**（代表 三浦雅孝）が、仲間たちとオープンソースのコミュニティとして運営しています。

## 特徴

- **秘書**: 会話で頼むと、予定・メール・ToDo・社内の知識をもとに答え、業務を始めます
- **業務エージェント**: 見積書・請求書などの書類、スライドと文書の作成、在庫、人事・給与、問い合わせの対応など
- **承認の関門**: 社外に出るものとお金の確定は、承認するまで実行しません。止めた業務は承認の後にそこから続けます
- **会社ごとの分離**: データはすべて会社ごとに分け、データベースの行の単位でも守ります
- **拡張機能**: 業務と外部のサービスへの接続（MCP）を、1 つのファイルで足せます。秘書に頼めば、台帳・画面・決まりを持つ業務のアプリを AI が作ります

## 必要なもの

| もの | 内容 |
|---|---|
| Node.js | 22 以上 |
| Docker | データベース（PostgreSQL 17 と pgvector）を動かす |
| Gemini の API の鍵 | AI の推論に使う。[Google AI Studio](https://aistudio.google.com/) で出す |
| Google Workspace | 本番で使うときに要る。手元で試すだけなら無くても動く（予定やメールは見本のデータになる） |

## 手元で試す

```bash
git clone https://github.com/OESF/M2Office.git
cd M2Office
cp .env.example .env
```

`.env` の `GEMINI_API_KEY=` に、Gemini の API の鍵を書きます。

```bash
npm install
npm run db:reset
npm run dev
```

ブラウザで http://a.lvh.me:3100 を開き、「開発用ログイン」から利用者を選びます。管理者を選ぶと、上の「管理者ページ」で会社の設定を変えられます。
見本の会社は 2 つあり、http://b.lvh.me:3100 がもう 1 つの会社です。

音声で話す・HTTPS で動かすなど、詳しい動かし方は [開発者ガイド](docs/development.md) にあります。

## 本番で使う

| 形 | 向いている使い方 | 手順 |
|---|---|---|
| クラウド（VPS） | 多くの会社に、サブドメインごとにサービスとして出す | [deploy/vps/README.md](deploy/vps/README.md)（運営者マニュアル [第 12 章](docs/ops-manual/12-vps-setup.md)・[第 13 章](docs/ops-manual/13-vps-m2office-setup.md)） |
| 社内の Mac（**試用版**） | 1 つの会社が、社内のサーバーとローカルの AI で使う | [自社サーバー ガイド](docs/self-host/README.md) |

**社内の Mac で動かす形は、試用版です。** 新しい Mac に入れるところから、バックアップから戻すところまでを、まだ通しで確かめていません。大事な仕事に使う前に、入れる・更新する・戻すを、ご自分の環境で試してください。

どちらも、GitHub のリリースのタグ（`v` で始まる版）を入れます。Google Workspace とのつなぎ方は [docs/google-setup.md](docs/google-setup.md) にあります。

**自分で動かすのは自由です（Apache License 2.0）。** 社内の Mac や自分のサーバーで動かすときは、運営はサーバーとつながりません。保守とセキュリティは使う方の責任で、常に GitHub の最新の版を取得してお使いください。SIer などが導入やサポートを事業として行うことも妨げません。
自分で動かすのが難しい方は、運営が動かすクラウド版（https://m2office.net 。無償）をお使いください。
このソースを使って、ほかの方がクラウドのサービスを運営するのも自由です。ただし「M2Office」は登録商標にする予定のため、ほかのサービスには別の名前をお使いください。

## サポートと貢献

| こんなとき | 場所 |
|---|---|
| 不具合・要望 | GitHub の Issues |
| 使い方の質問・相談 | GitHub の Discussions |
| 脆弱性 | 公開の場に書かず、[SECURITY.md](SECURITY.md) の手順で非公開で |
| コードやドキュメントで貢献する | [CONTRIBUTING.md](CONTRIBUTING.md)（DCO の署名 `git commit -s` が要ります） |

**サポートは GitHub の上だけで行い、メールや電話での個別のやり取りはしていません。** 報告を受けたら積極的に直しますが、クラウド版も含めて**保証はしません**。詳しくは [SUPPORT.md](SUPPORT.md) をご覧ください。

運営の費用は、仲間の持ち寄りと、プロジェクトのサイトとドキュメントの広告、寄付で賄っています。**M2Office の画面の中に広告は出しません。**

## ドキュメント

| 文書 | 読む人 | 内容 |
|---|---|---|
| [開発者ガイド](docs/development.md) | 開発する人 | 開発環境の詳しい動かし方・テスト・拡張機能・ログ・構成・環境変数 |
| [実装状況](docs/implementation-status.md) | 全員 | いま入っている機能と、まだのもの |
| [開発者マニュアル](docs/developer/README.md) | 拡張機能を作る人 | 業務エージェントとコネクタの作り方 |
| [クルー開発ガイド](docs/crew-guide/README.md) | クルーを作る開発者・SIer | 公式のひな形を 1 つずつ読み解く教科書 |
| [導入・開発ガイド](docs/integrator-guide/README.md) | 導入と開発を仕事にする会社・SIer | 構成・AI の制御・連携・データ分離・セキュリティ・互換性・商用での利用・案件の進め方 |
| [運営者マニュアル](docs/ops-manual/README.md) | サービスを運営する人 | マスター管理画面の使い方と、VPS への入れ方 |
| [ヘルプの記事](docs/help/) | 利用者 | 画面のヘルプセンターに出る記事 |
| [人事・給与](docs/manual/hr-payroll/README.md)（[計算の根拠](docs/manual/hr-basis/README.md)）・[在庫管理](docs/manual/inventory/README.md)・[サイトのチャット](docs/manual/site-chat/README.md)・[経費の精算](docs/manual/expenses/README.md)・[法人会計](docs/manual/accounting/README.md)・[個人事業会計](docs/manual/sole-accounting/README.md)（どちらもベータ版・評価用）・[顧客管理](docs/manual/crm/README.md)・[プロジェクト管理](docs/manual/projects/README.md) | 担当者と、経費を出す人・営業の人・個人事業主・プロジェクトの責任者とメンバー | 業務のユーザーマニュアル |
| [仕様書](specification.md)（[spec/](spec/)） | 設計する人 | システムの仕様の全体（設計の正） |
| [開発規約](docs/coding-standards.md)・[リリース規定](docs/release-process.md) | 開発する人 | コードの書き方と、版の上げ方 |
| [設計判断の記録](docs/adr/) | 設計する人 | なぜそう決めたか |

## ライセンス

[Apache License 2.0](LICENSE) で公開しています。著作権の表示と、対象にならないもの（3D の受付係のモデル）は [NOTICE](NOTICE) にあります。振る舞いの決まりは [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) です。
