# 15. 中の名前との対応

画面と文書の言葉は「クルー」「ロール」「拡張機能」に分けましたが（仕様書 第12.1.2節）、**作りの中の名前は extension（拡張機能）のまま**です。
公開の約束（API・道具の名前・ファイルの形）を壊さないためです。コードや API を読むときは、次の表で読み替えてください。

| 画面と文書の言葉 | 作りの中の名前 | 例 |
|---|---|---|
| クルー（外から乗り込むもの） | extension（`origin` が `official`・`private`） | `ExtensionView`・`TenantExtensions` |
| 公式のクルー | `origin: 'official'` | `extensions/contract-review` |
| 自社のクルー | `origin: 'private'`（ID は `skill.<name>` か自分の逆ドメイン名） | `skill.lending` |
| コミュニティのクルー | `origin: 'private'` で、出どころ `source.kind: 'community'` | ― |
| 拡張機能（運営が組み込んだもの） | `origin: 'builtin'` | 名刺管理・在庫管理 |
| ロール | `ROLE.md`（`SKILL.md` も読む。中では `ROLE.md` として持つ） | `ROLE_FILE`・`toRoleFiles()` |
| クルーの ID | `metadata.m2office-id`・`manifest.id` | `jp.example.reservation-desk` |
| クルーの業務 | エージェント定義（`schema_version: 1`）。ID は `<クルーの ID>:<name>` | `jp.example.reservation-desk:reservation-desk` |
| クルーの表の道具 | `x.<クルー>.<表>.<操作>` | `x.skill.lending.loans.search` |
| クルーを作る・直す道具 | `extensions.*` | `extensions.build`・`extensions.revise` |
| クルーのファイル | `.m2ext`（ZIP） | `jp.example.weekly-report-2.0.0.m2ext` |
| 管理者ページ | `/admin/crews`（クルー）・`/admin/extensions`（拡張機能） | ― |
| 管理の API | `/v1/admin/extensions/*`（どちらも同じ） | `POST /v1/admin/extensions/import` |
| 開発キット | `npm run ext:new`・`ext:try`・`ext:validate`・`ext:pack`・`ext:catalog` | 第11章 |
| 監査ログ | `extension.import`・`extension.install` など | ― |
