# 貢献のしかた

M2Office への貢献を歓迎します。不具合の報告・要望・ドキュメントの直し・コードの Pull Request のどれも助かります。
振る舞いの決まりは [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) にあります。

## はじめに読むもの

| 文書 | 内容 |
|---|---|
| [specification.md](specification.md) と [spec/](spec/) | 仕様書（設計の正）。**仕様に無い機能は、先に仕様書を直してから作ります** |
| [docs/coding-standards.md](docs/coding-standards.md) | コードの書き方（JSDoc・ファイルヘッダー・README） |
| [docs/development.md](docs/development.md) | 開発環境の動かし方とテスト |
| [docs/adr/](docs/adr/) | なぜそう決めたか |

大きな変更は、作り始める前に Issues か Discussions で相談してください。

## DCO（Developer Certificate of Origin）

M2Office は、貢献を [DCO 1.1](https://developercertificate.org/) で受けます。
**すべてのコミットに `Signed-off-by:` の行を付けてください。** 付けることで、そのコードを Apache License 2.0 で出す権利があることを示します。

```bash
git commit -s -m "fix: …"
```

`-s` を付けると、`git config user.name` と `user.email` から次の行が足されます。

```
Signed-off-by: 山田 太郎 <taro@example.com>
```

付け忘れたときは、`git commit --amend -s`（直前のコミット）か `git rebase --signoff main`（ブランチのすべて）で足せます。
Pull Request では、署名の無いコミットを自動で見つけます。

貢献したコードの著作権は、貢献した方に残ります。リポジトリ全体の著作権の表示は「The M2Office Authors」です（[NOTICE](NOTICE)）。

## Pull Request の前に

```bash
npm test                 # Docker があれば、npm run test:docs と npm run test:fast のほうが速く終わります
npm run typecheck
npm run build -w packages/web
```

- コメント・JSDoc・ドキュメントは日本語で書きます。識別子は英語です
- 利用者に見える変更は、同じ Pull Request でヘルプ（`docs/help/`）も直します
- 見本のメールアドレスは `*.example`・`example.*`・`*.test` を使います。実在の会社・人・お客様の名前を書かないでください
- お客様のデータ・本番のデータベース・画面の写しは、リポジトリに入れないでください

## してはならないこと

仕様書の不変則と境界（会社ごとの分離・社外への送信とお金の確定の承認・画面から直接データベースを触らない など）を迂回する変更は受けられません。詳しくは [CLAUDE.md](CLAUDE.md) の「迂回してはならない境界」にあります。

## 名前

「M2Office」の名前は、このプロジェクトのものです。フォークしてほかのサービスを運営するのは自由ですが、別の名前をお使いください。
