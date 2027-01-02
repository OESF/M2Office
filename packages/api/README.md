# @m2office/api

公開 API（Hono）。**画面も外部アプリも、同じ API を経由します。**

画面専用の抜け道を作らないことが方針です（仕様書 第13.1節 A-1・A-2）。
SPA 構成のため、これは構造として保たれます。

## 前提

Node.js 22 以上、PostgreSQL。ポートは既定で **3101**。

## 起動

```bash
npm run dev     # 監視付き
npm run start   # 単発
```

## テナントの指定と認証

ホスト名からテナントを解決します（`a.lvh.me:3101` → `a`）。

利用者は次の順で確認します。どちらでも確認できなければ 401 を返します。
**利用者の指定が無いときに管理者として扱うことはしません。**

| 順 | 手段 | 条件 |
|---|---|---|
| 1 | ログイン状態の Cookie（`m2o_session`） | テナントが一致すること。書き込みには `X-CSRF-Token` が必要 |
| 2 | `X-User` ヘッダー | **開発用**。`AUTH_DEV_HEADERS=true` のときだけ |

```bash
# 開発用ヘッダーでの確認（AUTH_DEV_HEADERS=true）
curl -H 'x-tenant: a' -H 'x-user: member@alpha.example.jp' http://localhost:3101/v1/me
```

Cookie は `HttpOnly`・`SameSite=Lax` で、`Domain` 属性を付けません。

### 権限区画の無効化と削除

`PUT /v1/admin/compartments/:id/enabled` と `DELETE /v1/admin/compartments/:id`（仕様書 第16.3.6.1節）。
無効の間は誰も区画に入れません（`listUserCompartments()` が `enabled` で絞ります）。
削除は、その区画の使っている知識（`countKnowledgeInCompartment()`。廃止・しまったものは数えない）と業務（会社から見える定義の `compartment`）が残っていれば 409 で断ります。

### 音声の中継（WebSocket）

`/v1/secretary/voice` は WebSocket で、ブラウザと音声の提供者のあいだを中継します（仕様書 第10.5.5節、ADR-0018）。
Hono の外側（Node のサーバーの `upgrade`）で受け、ログイン状態の Cookie（動作確認では開発用ヘッダー）で相手を確かめます。
停止中の会社では開けません。送りは 16 kHz、受けは 24 kHz の PCM で、**音はどこにも書き出しません**。

`/v1/reception-kiosk/voice` は受付の端末の声の受付の中継です（仕様書 第56.11節）。ログインを使わず、つないだ直後の最初の知らせ `{type:'auth', key, checkinId?, language?}` の端末の鍵で名乗ります（鍵を URL に載せない）。受付係に渡す道具は `find_visit`・`find_person`・`notify`・`end_reception` だけで、結果は最小限です。担当者の返事はサーバーが 3 秒ごとに見に行き、受付係の話し終わりに伝えさせます。1 人の受付は 3 分まで、来訪者が 30 秒話さなければ終えます（知らせて返事を待つ間は切らない）。1 日の回数（会社の設定）を超えたら開きません。聞き取った文と受付係の言葉は来訪の記録に付けて 30 日残します
終わったときに、聞こえた文字と応答を会話ログへ 1 往復として残します。

音声の相手にはツールを 2 つ渡します（仕様書 第10.5.7節）。`handle_request` は本人の依頼を**画面の入力と同じ取次**（`Secretary.respond`）に渡し、
答えを音声の相手へ返します。**声で返すのが基本**で、答えが大きいとき（`needsCanvas`）だけ画面へ `{ type: 'secretary', request, reply }` を送り、
秘書のキャンバスに根拠や業務を開くボタンと一緒に出します（仕様書 第6.2.0節）。音声の相手には `shown_on_screen` で出したかを伝えます。
`show_on_canvas` は、本人に「画面に出して」と頼まれたときに、直前の答え（または頼まれたもの）を画面へ送ります。直前の答えは対話の間だけ持ちます。
終わった調べもの・頼んだ業務の結果も、大きければ画面へ送ります。声で頼まれた業務も、秘書が頼んで実行します（仕様書 第10.9.6節）。取次の 1 件ずつは会話ログに残しません（対話の終わりにまとめて残すため）。

秘書の名乗り・呼び方・応対スタイル・話し方の指示は `voice/persona.ts` にまとめ、音声の対話と「声を試す」（`POST /v1/me/voice-test`、`voice/sample.ts`）が同じものを使います。
声を試すときは同じ提供者を開き、挨拶だけを頼んで話し終わりまでの声を集めて返し、すぐ閉じます。ツールは渡さず、会話ログ・監査ログの `secretary.voice` には残しません（仕様書 第10.5.8節）。

後ろへ回した調べもの（仕様書 第10.11節）が終わったら、この中継が伝えます。
実行は別のプロセス（ワーカー）で進むため、3 秒ごとに終わったものを探します。
**秘書が話している間は伝えません**（`TurnGate`）。割り込むと再生中の音声が切れるためです。
待たせたものが複数あっても、話し終わりごとに 1 つだけ伝えます。
つないだ直後にも見に行きます。**画面も音声も閉じている間に終わったものは、ここで持ち越して伝わります**。
伝えたことは `lookup_deliveries` に記録し、**記録を先に取ってから伝えます**。
画面と音声を同時に開いていても、伝えるのは一方だけです。終わってから 7 日を過ぎたものは伝えません。

### ダッシュボードの SSE

`GET /v1/admin/dashboard/stream` は `text/event-stream` で「いま」の中身を送ります（仕様書 第6.7.9節、ADR-0013）。
`DASHBOARD_STREAM_TICK_MS`（既定 2 秒）ごとに状態を組み立て、**前回と違うときだけ**送ります。15 秒ごとに心拍を送ります。
画面は `EventSource` ではなく `fetch` の読み取りで受けます（認証のヘッダーを付けるため）。

### テナントの状態による制御

テナントの状態（`tenants.status`）で、受け付ける要求を変えます（仕様書 第23.8.6節）。判定は `resolveTenant()` にあります。

| 状態 | 受け付けるもの |
|---|---|
| `trial`・`active` | すべて |
| `suspended`（通常の停止） | 閲覧（`GET`。Google のログインの開始を除く）と、ログイン・ログアウト・お知らせの既読・端末のログアウト・解約。ほかは 403（`suspended: true`） |
| `locked`（緊急停止） | なし。理由は返さない |
| `cancelled`（解約済み） | ログインと `/v1/closing` だけ（`allowedWhileCancelled()`）。ほかは 403（`cancelled: true`） |

停止中に受け付ける書き込みを増やすときは、`allowedWhileSuspended()` の表と仕様書の表を同じコミットで直してください。
ワーカーは、試用・稼働中でない会社の待ち行列の実行と定時実行を取りません（移行 020）。
A 社のサブドメインで発行した Cookie は B 社へ送られず、持ち込んでも拒否します。
データベースには Cookie の値ではなくハッシュを保存します。

正式なログインは Google アカウントのみです（仕様書 第16.1節）。

**ログインと、Google のデータへのアクセスとで OAuth クライアントを分けます**（第16.1.1節）。
ログインは運営のもの 1 つ（`GOOGLE_LOGIN_CLIENT_ID` / `GOOGLE_LOGIN_CLIENT_SECRET`）で、
求める権限は `openid`・`email`・`profile` だけです。会社のデータには触れません。
会社のクライアントは管理者ページの接続で登録します。分ける理由は、会社のクライアントの登録に
管理者ページが要る以上、ログインまでそれに頼ると最初の管理者が入れないためです。

Google はリダイレクト URI に HTTPS を要求します（例外は `localhost`）。
テナントごとのホストを戻り先にできないため、次の経路にしています（第16.1.2節）。

| 順 | 口 | ホスト |
|---|---|---|
| 1 | `GET /v1/auth/google/start` | 会社のホスト。`state` に会社を入れて同意画面の URL を返す |
| 2 | `GET /v1/oauth/google/login-callback` | **運営のホスト 1 本**（開発は `localhost:3101`）。ここでは Cookie を張らない |
| 3 | `POST /v1/auth/exchange` | 会社のホスト。**1 回限りの引換券**を Cookie に換える |

ログイン Cookie は `Domain` を付けないため、運営のホストで張っても会社のホストには届きません。
引換券はそれを越えるためのもので、2 分で失効し、1 回しか使えません。
券に入れるのは会社と利用者の ID だけで、名前もメールアドレスも入れません。

未設定なら `GET /v1/auth/google/start` は 503 を返し、
開発用ログイン（`POST /v1/auth/dev-login`）で動かします。
開発用の手段は `NODE_ENV=production` で有効にすると起動を拒否します。

## 主なエンドポイント

**一覧の口はページで返す**（仕様書 第6.8節 原則 u14）。増え続ける一覧（お知らせ・実行・名刺・会話ログ・案件ノート・問い合わせ・判断した承認・討論・受注・見積・帳票・契約・印刷物・コラム・補助金・スライド・サイトの直し・お知らせの配信・在庫の発注と照らせなかった販売・読み取れなかった名刺（`unresolvedOffset` と `unresolvedTotal`）・管理者の実行の一覧・外部のアプリの配信・会員への LINE の知らせ・競合のレポートなど）は、`offset` で受けて、そのページ（ふつう 50 件。名刺は 100 件）と、同じ絞り込みでのすべての数 `total` を返す。件数で切って古いものを返さない口は作らない。

| メソッド・パス | 内容 |
|---|---|
| `GET /health` | 生存確認。テナント不要 |
| `GET /internal/tls-allowed?domain=` | サーバーの中（127.0.0.1）からだけ。Caddy の On-Demand TLS が、その名前の証明書を取ってよいかを尋ねる。払い出した会社のサブドメイン（解約したものも、消すまでは含む）と運営の決まった名前（親・`www`・`ops`・`signup`）と、体験版の入口（`DEMO_SUBDOMAIN` を決めたとき）だけ 200、ほかは 404（仕様書 第20.4.6節） |
| `GET /v1/security.txt` | 脆弱性の報告の窓口（RFC 9116）。入口が `/.well-known/security.txt` から渡す。テナント不要。設定 `SECURITY_CONTACT` が無ければ 404（仕様書 第16.11.3節 G-11） |
| `GET /v1/auth/providers` | 使えるログイン手段。認証不要 |
| `POST /v1/auth/dev-login` | 開発用ログイン。認証不要 |
| `GET /v1/auth/google/start` | Google の同意画面の URL を返す（仕様書 第16.1.2節）。運営のクライアントが未設定なら 503 |
| `POST /v1/auth/exchange` | 引換券を、このホストでのログイン状態に換える。券は 1 回限り・2 分 |
| `GET /v1/oauth/google/login-callback` | Google からの戻り。**運営のホストで受ける**。テナントの判定とログインより前 |
| `POST /v1/auth/logout` | ログアウト |
| `POST /v1/demo-login` | 体験版のゲストのログイン（本文 `loginId`・`password`）。体験版の入口の名前のときだけ受け、会社の判定より前に置く。最初のログインで見本の会社のデータを入れる。ID が無い・パスワードが違う・期限切れは同じ 401。ID ごとに 5 回の間違いで 15 分、送り元ごとに 15 分に 20 回まで（仕様書 第23.3.2節） |
| `GET /v1/demo-signup/challenge` | 体験版を自分で申し込むときのロボットよけの問題（ALTCHA と同じ形。10 分で切れる）。体験版の入口の名前のときだけ受ける（第23.3.2節「自分で申し込む」、ADR-0117） |
| `POST /v1/demo-signup` | 体験版を自分で申し込む（本文 `email`・`agree: true`・解いた `challenge`。メールアドレスはバックアップにするだけで文字のままは残さない）。会社の判定より前に置く。問題は 1 度だけ使え、送り元ごとに 15 分に 20 回まで。体験用の会社はデータベースの関数 `m2o_demo_self_signup`（移行 176 の 5 つの引数）だけが作り、同じメールアドレス・同じ送り元（24 時間）・1 日の数・体験版全体の月の AI の上限はその中で見る（断れば 409 と `code`）。作れたら見本のデータを入れてログイン状態を作り、ゲストの ID とパスワードを 201 で 1 度だけ返す |
| `POST /v1/me/demo/terms` | 体験版の利用規約への同意（体験用の会社だけ）。様子は `GET /v1/me` の `demo` |
| `GET /v1/agents` | 本人が使える業務の一覧（`agents`。入力スキーマと、定時実行に登録できるかの `schedulable` を含む）。メニューのピン止めは個人設定（`menu.pinned`。仕様書 第6.1.1節） |
| `GET /v1/agents/slide-designs` | スライドの作成で選べる会社のテンプレート（名前と説明だけ）と、会社の既定（組み込みのデザインの ID かテンプレートの名前）。組み込みのデザインは画面が持つ（仕様書 第9.4.2節「組み込みのデザイン」） |
| `GET /v1/slide-decks`・`GET /v1/slide-decks/:id` | 作ったスライドの一覧（本人のもの `mine` と会社で共有されたもの `shared`）と 1 件。構成は出さない（仕様書 第9.4.2節「作ったスライドの扱い」） |
| `GET /v1/slide-decks/:id/export?format=` | 取り出す（スライドは `pptx`、文書は `docx`・`pdf`、表は `xlsx`・`pdf`）。M2Office が Google の書き出しで受け取って返す。読めないもの・大きすぎるものは 409 と `fallback`（仕様書 第9.5.5.2節「文書の作成の扱い」）。一覧は `GET /v1/slide-decks?kind=doc` で文書、`kind=sheet` で表 |
| `GET /v1/slide-decks/:id/pptx` | PowerPoint の形で受け取る（M2Office が Google の書き出しで受け取って返す）。本人の権限で読めないもの・10 MB を超えるものは 409 と Google の書き出しの道（`fallback`） |
| `DELETE /v1/admin/connections/google/api-gaps/:service` | 管理者だけ: 有効になっていない Google の API の行を消す（「有効にした」）。一覧は `GET /v1/admin/connections` の `google.apiGaps`（仕様書 第6.6.2節「足りない API を知らせる」） |
| `GET /v1/agents/sheet-templates` | 表のテンプレートの会社の既定（`theme:<ID>` か「標準」。仕様書 第9.5.5.2節「表の作成の扱いとテンプレート」） |
| `GET /v1/agents/doc-templates` | 文書のテンプレートの会社の既定（`theme:<ID>` か「標準」。仕様書 第9.5.5.2節「文書のテンプレート」） |
| `GET/POST /v1/slide-themes`・`DELETE /v1/slide-themes/:id` | Google スライドのテーマと文書のテンプレート（本人が選んだファイル。`kind=doc` で文書、`kind=sheet` で表）の一覧・追加（`fileId`・`kind`。`company: true` は管理者だけ）・削除（仕様書 第9.4.2節「Google スライドのテーマを使う」・第9.5.5.2節「文書のテンプレート」） |
| `GET /v1/slide-themes/:id/thumbnail`・`/access`・`GET /v1/slide-themes/picker` | テーマの見本の縮小の絵、本人がファイルを開けるか（会社のテーマを初めて使うとき）、Google のファイルを選ぶ画面の材料（`drive.file` だけに絞ったトークン） |
| `POST /v1/slide-decks/:id/share`・`DELETE /v1/slide-decks/:id` | 共有の範囲の切り替え（`sharing`: `private`・`company`。会社の Workspace のドメインへの閲覧だけ）と削除（ファイルはドライブのごみ箱へ）。作った人だけ。作り直しは業務「スライドの作成」の実行（`deckId`） |
| `GET /v1/public/slide-images/:token` | ログイン不要: スライドの画像の使い捨ての道。Google スライドが画像を貼るときに 1 度だけ読む。鍵（32 バイトの乱数）が違う・5 分を過ぎた・貼り終えたものは 404（仕様書 第9.4.2節「段 2」） |
| `GET /v1/me` | テナント・利用者・CSRF トークン・接続の状態・本人のアバターの URL（`photo`。無ければ `null`）とその出どころ（`photoSource`: `upload`・`google`・`hr`・`null`）・サーバーの版（`serverVersion`。画面の版との食い違いの判定に使う。仕様書 第6.1.1.1節）・本人の文字の大きさ（`display.textSize`。70〜130。第6.1節）・管理者のセットアップウィザードを出すか（`setupWizard`。会社として終えるまで管理者だけ真。体験版は偽。第6.10.3節）。呼ばれたとき、まだなら朝のブリーフの定時実行（平日 7:30）を秘書が用意する（`secretary/morning.ts`。第9.5.5.1節） |
| `GET /v1/me/photo` | 本人のアバター（本人が入れた画像を先に、無ければ Google のプロフィール写真）。**本人の写真だけ**を返し、利用者の ID は受け取らない。`nosniff` と読み込みを禁じる CSP を付ける（仕様書 第6.5.1.1節・第6.5.1.2節） |
| `PUT /v1/me/photo` | 本人のアバターを入れる（`file`。中身で PNG・JPEG を確かめる。1 MB まで。上書き）。`{ photo }` に新しい URL を返す（仕様書 第6.5.1.2節） |
| `DELETE /v1/me/photo` | 本人が入れたアバターを削除する（Google の写真に戻る）。入れていなければ 404 |
| `POST /v1/jobs` | ジョブを作成し待ち行列へ入れる。実行はワーカーが担う |
| `GET /v1/jobs` | **本人が依頼した**実行の一覧。`agentId`（業務）・`before`（時刻。続き）・`limit`（1〜50）で絞れる（社内ナレッジ Q&A のこれまでの質問。仕様書 第9.5.4節）。`kept=1` で、中身を消したものを除く。`offset` でページを送り、`total`（すべての数）を返す（第6.8節 原則 u14） |
| `GET /v1/briefs?agent=…&before=…` | 本人の朝のブリーフ・週次ブリーフの一覧（新しい順・30 件ずつ・本文なし）と、いままとめている実行（仕様書 第9.5.5.1.2節） |
| `GET /v1/briefs/:runId` ／ `DELETE /v1/briefs/:runId` | 本人のブリーフ 1 件の本文 ／ 削除。本人のものでなければ 404 |
| `GET /v1/mail` | 本人のメールの画面（返事が要る・対応が要る・返事待ち・目を通すだけ・宣伝・お知らせ、並べるカテゴリー（`categories`）と 1 件ごとのカテゴリー、見回りの様子と最後の取得、AI の上限で止めているか）。まだ一度も見ていなければ、その場で見る（仕様書 第9.5.1.1節）。代理アクセスでは 404 |
| `GET /v1/mail/count` | 返事が要るものの件数（左のメニューの数） |
| `GET /v1/mail/lessons` ／ `DELETE /v1/mail/lessons/:id` | 覚えていること（メールの学び。本人の直しと、傾向になったふるまい）／ 1 つ消す（仕様書 第9.5.1.1.2節）。`DELETE /v1/me/memories` でもすべて消える |
| `GET /v1/mail/threads/:id` | 1 件（本文は Gmail から読み、残さない。HTML のメールは、動くものを外した HTML も返す（`html`）。下書き・返事の宛先・件名・送っている実行と本人の承認）。「目を通すだけ」は開いたら片付く。本人のものでなければ 404 |
| `PUT /v1/mail/threads/:id/draft` ／ `POST /v1/mail/threads/:id/redraft` | 下書きを直して残す ／ 秘書に作ってもらう・直してもらう（`instruction`）。AI が使えなければ 503 |
| `POST /v1/mail/threads/:id/done` | 済みにする |
| `POST /v1/mail/threads/:id/send` | 本人が確かめた宛先（`to`）・CC（`cc`）・本文（`body`）で、業務「メールの返事を送る」を始める（承認するのは本人だけ。承認の後に控えだけを送る）。201 で実行の ID。宛先が不正なら 400、送っている最中は 409 |
| `POST /v1/mail/threads/:id/gmail-draft` | Gmail の下書きに入れる（本人が「Gmail で直したい」を押したとき） |
| `GET /v1/runs/:id` | 実行の詳細。依頼者本人と、その実行に自分が判断できる承認がある人だけが見られる（仕様書 第6.2.1節）。ほかの人には 404。誰がいつ判断したか（`decisions`。第6.2.5節） |
| `POST /v1/runs/:id/cancel` | 実行の中止（仕様書 第9.3.1節）。**依頼した本人だけ**。承認する人は 403、終わった実行は 409。作りかけの文書のリンクを返す |
| `GET /v1/approvals` | 本人のロールで判断できる承認待ち。`runId` と `inFlow`（本人が操作して起こした業務の、12 時間の内の承認。システムが起こした業務・ほかの人の依頼は含まない。承認トレイには出さず、秘書のキャンバスで判断する。仕様書 第47.5節）、`requestedBy`（頼んだ人の名前。自分の依頼なら `null`）、`resumable`（却下の理由を書くと直して続く業務）を添える |
| `GET /v1/approvals/decided` | 本人が判断した承認と却下（新しい順に 100 件）。判断したときの承認の画面・承認か却下か・日時・コメント・依頼した人・承認のあとに実際に行ったことと結果のリンク（仕様書 第6.2.5節） |
| `POST /v1/approvals/:id` | 承認または却下（`decision`）。却下の理由は `comment`（2,000 文字まで。長ければ 400。空白だけなら無いものとして扱う。仕様書 第6.2.4.1節）。ロールが無ければ 403、判断済みなら 409 |
| `POST /v1/secretary` | 秘書への依頼。どの層で答えたかを返す。依頼の文は 20,000 字まで（超えれば 400。決まった言い回しで見分ける部分は頭の 2,000 字だけを見る。仕様書 第10.9.9節）。`fileId` で手元のファイルを 1 つ、`fileIds` でいくつも（5 つまで。超えれば 400）渡せる（仕様書 第10.10節・第10.10.7節）。**ファイルが付いていれば、この応答の中では読まず、調べものとして後ろへ回す**（第10.11節）。返る `lookup` は受け付けであって結果ではない |
| `GET /v1/secretary/home` | 最初の画面で秘書が話しかける一言（第6.1.5節、ADR-0119）。`message`（今日の様子。取れた予定・本人が判断できる承認待ち・未読のお知らせのすべての数と新しいものの題名を材料に AI が作る。材料が無い・作れなければ `null`）、`suggestions`（次の頼みの候補。3 つまで。作れなければ会話の例から）、`example`（会話の例から 1 つ）。同じ材料なら 30 分は同じ文を返す |
| `GET /v1/secretary/lookups` | 後ろへ回した調べものと、秘書が頼んだ業務（`agentName`）の状態。動いているものは進み具合（承認待ちは「承認を待っています」）、終わったもの（`done`）は答え（成果物の題名と開くリンクを含む）と「伝えたか」を返す（第10.11.6節・第10.9.6節）。動いている段取りは `runId: plan:<ID>` で進み具合か本人への問いを返し、段の業務は個別には返さない（報告は段取りの報告の業務として届く。第10.14節） |
| `POST /v1/secretary/lookups/claim` | **まだ伝えていない調べものを受け取る**（第10.11.7節「持ち越し」）。読むだけの口ではなく、返したものは「伝えた」として記録され、会話ログにも残る（続きの依頼に答えるため）。受け取ったら必ず画面に出すこと |
| `GET /v1/notifications` | 本人宛の通知（新しい順に 50 件。`offset` で古いページ。`total`・`unread` はページに関係なくすべての数。第6.5.5節） |
| `POST /v1/notifications/:id/read` | 既読にする |
| `DELETE /v1/notifications/:id` ／ `POST /v1/notifications/delete` | 本人の通知を 1 件消す ／ 選んだものをまとめて消す（`ids`。100 件まで）。ほかの人の通知は消えない（第6.5.5節） |
| `GET /v1/schedules` | 本人の定時実行 |
| `GET /v1/cards` | 名刺の一覧と検索（`q`・`scope`・`trash=1`、交換した日の範囲 `from`・`to`）。本人の読み取り中・読み取れなかった名刺（`unresolved`）と進み具合（`progress`）、会社の既定の範囲も返す。名刺管理を切っている会社と利用範囲の外の人には、`/v1/cards` のどの口も 403（仕様書 第27.8節）。100 件ずつ。`offset` でページを送り、`total`・`pageSize` を返す（第6.8節 原則 u14） |
| `POST /v1/cards/import` | 表（CSV・Excel。multipart の `file` と `scope`。5 MB・1,000 行まで）から名刺を取り込む。列の見出しはよくある言い方と推論で読み、1 行を 1 枚の名刺（画像なし）として登録し、同じ人はまとめる。登録した数・まとめた数・取り込めなかった行・列の読み方を返す（仕様書 第27.4節） |
| `GET /v1/cards/export` | 管理者: 会社で共有の名刺を CSV（`format=csv`。BOM 付きの UTF-8）か Excel（`format=xlsx`）で書き出す。自分だけの名刺は入れない。監査ログ `contact.export`（第27.10節） |
| `POST /v1/cards` | 名刺のファイルを受け付ける（multipart。`file` を 50 まで・`backOf`（裏を組にする表の番号の JSON）・`scope`）。読み取りを待たずに 202。受け付けなかったものは `rejected`（第27.4節） |
| `GET /v1/cards/google` ／ `PUT /v1/cards/google` | 本人の Google の連絡先へのつなぎの状態（接続・`contacts` の許可・自動）／ 自分が取り込んだ名刺を自動で入れるか（`auto`。仕様書 第27.15節） |
| `POST /v1/cards/google/push` | 名刺を本人の Google の連絡先（「M2Office の名刺」のラベル）に入れる（`contactIds`。200 件まで。入れたものは新しくする）。許可が無ければ 409 と `needsConsent` |
| `DELETE /v1/cards/:id/google` | 本人の Google の連絡先から外す（M2Office の名刺は消さない） |
| `GET /v1/cards/:id` | 名刺の詳細（連絡先・名刺ごとの受け取った人と日・向き・四隅（`frontCorners`・`backCorners`。画面が切り出しに使う。第27.5節）・名刺の履歴・範囲を変えられるか）。一覧の各行にも `frontCorners` を返す。1 枚の写真に何枚も写っていれば、名刺ごとに同じ画像を指す（写真は、指す名刺が残っている間は消さない） |
| `PATCH /v1/cards/:id` | 項目とメモをその場で直す（見られる人の全員。直した値は名刺の「人が直した項目」にも残す） |
| `PUT /v1/cards/:id/scope` | 範囲を変える（`company`・`personal`。自分だけにできるのは本人で、ほかの人の名刺がまとまっていないとき） |
| `POST /v1/cards/:id/split` | まとめた名刺を別の連絡先に分ける（`cardId`） |
| `POST /v1/cards/bulk-mails` | まとめてのメールの下書きを作る（`contactIds`・`subject`・`body`。仕様書 第27.9.1節）。下書きは作った本人だけが見られる |
| `GET /v1/cards/bulk-mails/:bulkId` | 送る宛先・除いた人と理由・1 人目に差し込んだ見本・宣伝かどうか・送れない理由（`problems`）・送った数 |
| `PUT /v1/cards/bulk-mails/:bulkId` | 下書きの宛先・件名・本文を直す（承認待ちにした後は 409） |
| `DELETE /v1/cards/bulk-mails/:bulkId` | 下書きを削除する（送ったものは 409） |
| `POST /v1/cards/bulk-mails/:bulkId/submit` | 承認へ進める（業務「まとめてのメール」を始め、本人の承認を待つ。`runId`）。送れない理由があれば 400 |
| `POST /v1/cards/:id/changes/:changeId/revert` | メールの署名から新しくした記録を戻す（今の値が署名の値のままの項目だけ。仕様書 第27.6.1節）。詳細（`GET /v1/cards/:id`）の `changes` に記録が並ぶ（誰のメールからかは返さない） |
| `DELETE /v1/cards/:id` ／ `POST /v1/cards/:id/restore` ／ `DELETE /v1/cards/:id/purge` | ごみ箱へ移す／戻す／ごみ箱からいま本当に消す（画像ごと。取り込んだ本人と、会社で共有のものは管理者） |
| `GET /v1/cards/:id/vcard` | 1 件を vCard（3.0）で書き出す |
| `GET /v1/cards/:id/meetings` | 本人が名刺を受け取った日の本人の予定（開くたびにカレンダーから引く。保存しない。第27.8節） |
| `GET /v1/cards/card/:cardId/front` ／ `back` | 名刺の画像（見られる名刺のものだけ。ページだけの PDF は囲いの中で開かせる） |
| `PUT /v1/cards/card/:cardId/received` | 受け取った日を直す（`receivedOn`。受け取った本人だけ。今日より後は 400。初めの値は取り込んだ人のタイムゾーンでの取り込んだ日。第27.3節） |
| `DELETE /v1/cards/card/:cardId` | 読み取れなかった名刺を、待たずに消す（取り込んだ本人だけ） |
| `POST /v1/cards/card/:cardId/attach` | 表の見つからなかった裏の名刺を、選んだ連絡先（`contactId`）の名刺の裏にする（仕様書 第27.5.1節） |
| `POST /v1/cards/card/:cardId/detach-back` | 名刺の裏を外す（組を間違えたとき） |
| `POST /v1/cards/:id/back` | 後から裏を足す（multipart の `file`。連絡先の最新の名刺の裏にして読み取り、英語の表記と裏の文を足す） |
| `GET /v1/signage` ／ `PATCH /v1/signage/screens/:id` | サイネージ（仕様書 第31章）: 画面の一覧と状態・使っている容量と上限・管理者か・Google スライドを選べるか（`slides`） ／ 画面の名前・向き・回し方・音の大きさ（`volume` 0〜100）を直す。サイネージを切っている会社と利用範囲の外の人には、`/v1/signage` のどの口も 403 |
| `GET` ／ `PUT /v1/signage/screens/:id/entries` | 画面の流れと版（`band` で時間帯の流れ。答えに時間帯の一覧）／ 並びごと置き換える（`version` が違えば 409） |
| `POST /v1/signage/screens/:id/bands` ／ `PATCH`・`DELETE /v1/signage/bands/:bandId` | 時間帯を足す（`start`・`end`・`days`。画面ごとに 3 つまで、重なれば 409）／ 直す ／ 削除（その流れも。仕様書 第31.6.6節） |
| `GET` ／ `POST /v1/signage/assets` | 素材の一覧（どの画面の流れに入っているかつき）と PDF・Google スライドのまとまり（`sets`）／ 足す（本文はファイルの中身そのもの。`x-file-name`・`x-width`・`x-height`。形式・縦横・長さをサーバーでも確かめ、H.264 でない動画は 422。HTML は 10 MB・UTF-8 で、外への参照（`http:`・`https:`・`//`）が残れば 422、`<title>` を名前にする。同じ中身は 200 と前の素材。PDF のページの画像は `x-page: 1` で送り、次の口でまとめる） |
| `POST /v1/signage/sets` ／ `PUT /v1/signage/sets/:id/pages` ／ `PATCH`・`DELETE /v1/signage/sets/:id` | PDF のページの画像（`assetIds`。ページの順に 100 枚まで）を 1 つにまとめる（`name`）／ 差し替える（スケジュールの並びと秒数は残る。`left` は行の上限で入らなかった数）／ 名前を直す ／ ページごと消す（仕様書 第31.19.3節） |
| `GET /v1/signage/slides-picker` ／ `POST /v1/signage/sets/slides` ／ `POST /v1/signage/sets/:id/reread` | Google スライドを選ぶ画面の材料（`drive.file` だけのトークン）／ 選んだスライド（`fileId`）を、本人の Google で読んで入れる（`videos` は動画を貼ったページ）／ 読み直して差し替える |
| `PUT /v1/signage/assets/:id/thumbnail` ／ `PATCH` ／ `DELETE /v1/signage/assets/:id` | 縮小画像（JPEG・100 KB まで）／ 名前・割り込みの素材にするか（`isInterrupt`。画像と HTML だけ。50 個まで）・鳴らす音（`jingle`）・呼び出しの背景にするか（`isCallBack`。画像だけ・管理者だけ）・字の置き場所（`textPlace`）を直す ／ 消す（流れからも外し、外した画面の名前を返す。まとまりのページ 1 枚だけは 409） |
| `GET /v1/signage/assets/:id/content` ／ `/thumbnail` | 素材の中身（`Range` に応じる。HTML には外と通信させない `content-security-policy` を付ける）／ 縮小画像 |
| `POST` ／ `GET /v1/signage/interrupts` | 割り込みを出す（`text` か `number`・`place` か `assetId`。文と画像の `assetId` を一緒に送ると、画像の上に文を出す。ほかに `screens`・`seconds`・`chime`・`jingle`。文は 80 字まで。同じ中身が待っているか出している画面にはまとめる。201 と足した画面・まとめた画面）／ 最近 24 時間の割り込みと画面ごとの状態 |
| `POST /v1/signage/interrupts/:id/clear` ／ `POST /v1/signage/clear` | その割り込みを消す ／ すべて消す（`screens` で画面を選べる） |
| `GET /v1/signage/phrases` ／ `POST /v1/signage/phrases/:id/hide` | よく出す案内（14 日に 3 回以上出した形）と割り込みの素材の使った回数 ／ 案内を外す |
| `GET /v1/signage/sounds` ／ `GET /v1/signage/mobile-qr.svg` | 会社のジングルの音の一覧 ／ スタッフのページ（`/m/signage`）の QR |
| `POST /v1/admin/extensions/signage/pairings/claim` ／ `DELETE /v1/admin/extensions/signage/screens/:id` ／ `PUT /v1/admin/extensions/signage/settings` | 管理者: 番号で画面を登録（1 社 3 台まで。外して 30 日以内の画面は引き継ぐ）／ 画面を外す（鍵はその場で効かない）／ 画像の秒数・背景色・割り込みの秒数（5〜60）・ジングルの有無と既定の音・呼び出しの言い回し（`{番号}` と `{場所}`） |
| `GET` ／ `POST /v1/admin/extensions/signage/sounds` ／ `GET …/sounds/:id` ／ `DELETE …/sounds/:id` | 管理者: 会社のジングルの音（本文は MP3・WAV そのもの。`x-sound-name`・`x-duration-ms`。5 秒・300 KB・10 個まで）／ 中身（設定の欄の再生のボタン）／ 消す（既定の音なら「ピンポーン」に戻す） |
| `/v1/signage-play/...` | 再生のページ（端末）。**ログインを使わず、画面の鍵（`Authorization: Bearer`）で名乗る**。`POST /pairings`（登録の番号。1 時間に 20 回まで）・`GET /pairings/qr.svg`・`POST /pairings/poll`（登録されたら鍵を 1 度だけ返す）・`GET /state`・`GET /assets/:id`（`Range`）・`GET /assets/:id/thumbnail`・`GET /events`（SSE。流れ・設定・外された・割り込み・消す・音の大きさ）・`POST /heartbeat`（停止中も受ける）・`GET /interrupts`（待っているものと出しているもの。経過はサーバーが数える）・`POST /interrupts/:id/started`・`/ended`（`ended` は停止中も受ける）・`GET /sounds/:id`。鍵が無い・違う会社は 401、切った会社は 404 |
| `GET /v1/inventory` | 在庫の品目の一覧（`q`・`stopped=1`）と使える数・場所・会社の機能の入り切り・無くなる見込みの品目（`runningOut`）・端数の扱い（`taxRounding`）・本日の出庫の記録の数（`todayOut`。在庫のサマリー）・税率が変わる前後に税込の価格を見直す品目（`taxReview`。仕様書 第15.1.1.2節）。在庫管理を切っている会社と利用範囲の外の人には、`/v1/inventory` のどの口も 403（仕様書 第29章） |
| 仕入価格（在庫の API 全体） | 品目の `purchasePrice`・`purchaseTaxIncluded`（仕入価格）は、在庫管理の利用範囲の管理者にだけ返す。ほかの人にはどの口の答えからも取り除き、送れば 403（仕様書 第29.6.2節） |
| `GET /v1/inventory/items/:id` | 品目の詳細（場所とロットごとの数・最近の記録・直近 12 週の週ごとの使用 `weekly`・減り具合 `usage`・関わる会社の行事の見立てと実際 `events`。仕様書 第29.14.1節・第29.25.4節） |
| `GET /v1/inventory/market`・`POST /v1/inventory/market/check`・`GET /v1/inventory/items/:id/market` | 販売品の相場（品目ごとのいちばん新しい結果・まとめて調べている途中か）／相場を調べる（`itemIds`。1 品目は待って結果、ほかは 202 で始める）／品目の結果の履歴（12 か月）。`kind=purchase`（本文は `kind: 'purchase'`）で仕入れの相場（利用範囲の管理者だけ。ほかの人は 403、履歴からも除く。第29.6.2節）。相場の比較を切っている会社と「ローカルだけ」の会社は使えない（第29.24節） |
| `GET /v1/inventory/usage` | 品目ごとの減り具合（1 日の出庫（予約で使った分と廃棄を除く）・前の 4 週からの増減・あと何日（曜日の波を入れる）・次の 4 週の見込み（この先 4 週の取り置き `booked` を含む）・予測の倍率と理由・曜日の重み `weekdays` と `weekdayNote`・この先の会社の行事と休業 `events`・それがあるときの来週の見込み `nextWeek`。第29.14.1節〜第29.14.3節・第29.25.4節） |
| `POST /v1/inventory/items/:id/discontinued/dismiss` | 「終売ではない」として終売の見込みを外す（利用範囲の管理者だけ。同じ出典では付け直さない。第29.24.1節）。品目の一覧と詳細は終売の見込み `discontinued` を返す |
| `POST /v1/inventory/items` ／ `PUT /v1/inventory/items/:id` | 品目を作る・直す（バーコードは `codes` で足す。会社の中で重ならない。メーカーは `maker`。区分 `kind` は `sale`・`supply`・`material`・`equipment`（備品）・`other`）。作るときは `initialQty`（いまの数）を入庫として記録し、単位の欄の数ははじめの数として読んで `note` で返す。直すときに単位へ数を入れると 400 |
| `PUT /v1/inventory/items/:id/status` | 管理者: 品目を止める・使うに戻す（在庫が残れば止められない） |
| `DELETE /v1/inventory/items/:id` ／ `POST /v1/inventory/items/:id/restore` | 管理者: 品目を削除する（在庫・取り置き・入荷待ちの発注が残れば 400。記録の無い品目は行ごと消し `purged: true`、記録のある品目は記録を残して出さない。バーコードは外す）／削除した直後に元に戻す（削除した本人が 1 時間のうち。ほかの品目に付いたバーコードは戻さず `codesTaken` で返す。第29.6.3節） |
| `DELETE /v1/inventory/items/:id/codes/:code` | 品目からバーコードを外す |
| `PUT /v1/inventory/items/:id/photo` ／ `DELETE …/photo` ／ `GET …/photo` | 品目の画像（第29.6.4節）を入れる（multipart の `image`（長辺 1600 の JPEG か PNG。2 MB まで）と `thumb`（一覧の縮小。100 KB まで）。どちらも画面で縮めて送る。入れ直すと置き換え、`photoFileId` が変わる）／外す／読む（`?size=s` で縮小）。在庫管理を使える人なら誰でも。監査ログ `inventory.item.photo` |
| `POST /v1/inventory/items/:id/open` ／ `PUT /v1/inventory/lots/:id/expiry` | 開封すると期限が変わる品（第29.8.1節）。使わずに 1 つ開ける（本文の `locationId`・`lot` は任意。使う順で先の未開封のロットから、仕入れの単位 1 つ分を開封品へ移す。使う（出庫する）ときは自動で開けるので、溶かしておく・先に開けておくときに使う）／開封品の期限を直す（本文の `expiresAt` は ISO の日時。元のロットの使用期限より後にはできない。監査ログ `inventory.lot.expiry`）。品目の `openLifeHours`（開封後の期限。時間）は `POST`・`PUT /v1/inventory/items` で入れ、在庫の行の開封品には `openedAt`・`expiresAt`・`parentLot` が付く |
| `GET /v1/inventory/lookup` | 読んだ値（`code`。GS1・JAN・棚のラベル）から品目か棚を引く。GS1 なら使用期限とロットも返す |
| `GET /v1/inventory/jan/:code` | JAN（GTIN）から商品名・メーカー・分類を Gemini の Google 検索で引く（第29.6節）。一致を確かめられたときだけ `found: true`。見つからない・調べられない（鍵が無い・「ローカルだけ」の会社）ときも 200 で `found: false`。同じ会社の同じコードは 24 時間使い回す |
| `POST /v1/inventory/locations` ／ `DELETE /v1/inventory/locations/:id` | 場所を足す・外す（外すのは管理者。在庫が残れば外せない） |
| `POST /v1/inventory/moves` | 入庫・出庫・移動・調整を記録する（`kind`・`itemId`・`qty`・`unit`・場所・ロット・理由。出庫は用途 `purpose`: `sale`・`internal`・`disposal`・`other`。省けば品目の既定）。在庫がマイナスになれば `warnings` で知らせる。`lotScanned: true` はバーコードから読んだロット（出庫。帳簿に無いか足りなければ、期限の近いロットから減らして `warnings` で知らせる）。期限の近いロットが同じ倉庫に残っていれば、`warnings` の文と `nearer`（場所・ロット・期限・残りの数）で返す（第29.25.2節）。`warehouse` は、場所を選ばない出庫で使う倉庫の名前（スマホで最後に開いた棚の倉庫。第29.25.3節） |
| `GET /v1/inventory/transfers` ／ `POST /v1/inventory/transfers` ／ `PUT /v1/inventory/transfers/skip` | 拠点の間の移動の案（第29.25.3節）。渡す倉庫と受け取る倉庫の組ごとに、品目・数・理由を返す（`groups`・`skips`・案を出した時刻 `at`。倉庫が 1 つなら空）／案のとおりに「移した」と記録する（本文の `from`・`to`・直した数 `lines`・`since`。`since` の後に同じ移動があれば断る。答えの `moveId` を取り消すと、組ごと戻る）／この間では移さない（`skip` が false なら戻す） |
| `POST /v1/inventory/moves/:id/undo` | 自分の記録をその日のうちに取り消す（逆の記録を操作の組で足す） |
| `GET /v1/inventory/moves` | 入出庫の記録（`itemId`・`from`・`to`） |
| `POST /v1/inventory/import` | CSV・Excel から品目を取り込む（`file`。見出しを推論で読む。監査ログに残す） |
| `GET /v1/inventory/locations/labels.pdf` | 棚のラベル（QR）を A4 に 3 列 × 7 段で並べた PDF（`ids` で場所を絞る）。QR にはその棚を開くスマホ用のページの URL（会社のホスト＋`/m/inventory?shelf=…`）を入れる（第29.7節） |
| `GET /v1/inventory/suppliers` ／ `POST /v1/inventory/suppliers` | 仕入先の一覧 ／ 足す・直す（`id`・`name`・`method`: mail・web・phone・`contact`・`leadDays`。第29.4.1節） |
| `GET /v1/inventory/forecast` | 見張りの結果（使える数・1 日に使う数・あと何日・仕入れの日数・期限の近いロット・発注の案・会社の行事ごとの見込み `events` と、行事の分が足りないときの `eventShort`。急ぐ順。第29.14節・第29.25.4節） |
| `POST /v1/inventory/register`・`POST /v1/inventory/register/:id/undo` | バーコードを読んで品目を登録する（知っていれば品目、知らなければ JAN で商品名を調べて案（`proposal`）を返すだけ。`create: true` と区分・単位・価格・いまの数を付けたときに作る。同じ名前でバーコードの無い品目があれば作らずに候補）／作った直後の取り消し（作った本人が 1 時間のうち。入れた数を戻して品目を削除する。第29.11.2節） |
| `POST /v1/inventory/orders` | 発注を始める（`supplierId`・`lines`: itemId と qty）。発注を記録し（`orderId`・発注番号 `number`）、発注書の PDF（`fileId`）を作る。メールの仕入先は付属の業務「発注の下書き」を起こし発注書を添える（送るのは本人の承認のあと。201 と `runId`。送れたら入荷待ち）。Web・電話の仕入先は連絡先と伝える内容を返す（「発注した」で入荷待ち） |
| `GET /v1/inventory/orders`・`POST /v1/inventory/orders/:id/ordered`・`POST /v1/inventory/orders/:id/cancel`・`GET /v1/inventory/orders/:id/sheet` | 発注の記録（`open=1` で閉じていないもの。遅れた日数 `overdueDays`）／Web・電話の発注を入荷待ちにする／取り消す（社内の記録だけ）／発注書の PDF（在庫管理を使える人。第29.14.4節・第29.14.5節） |
| `POST /v1/inventory/slips` | 納品書の写真か PDF（`file`・`locationId`）を読み取り、照らせた行を入庫にする。結果は入庫にした行と照らせなかった行（理由と候補）。読めなければ 422。ファイルは会社のファイルとして残す（第29.9節） |
| `GET /v1/inventory/mobile-qr.svg` | スマホ用のページ（`/m/inventory`）を開く QR（SVG。第29.11.1節） |
| `GET /v1/inventory/counts` ／ `POST /v1/inventory/counts` | 開いている棚卸し（差の一覧つき）と最近の棚卸し ／ 始める（`scope`: all・location・category と `value`。開いていれば続ける。会社で 1 つ。第29.10節） |
| `GET /v1/inventory/counts/:id` | 棚卸しの姿（数えた行と数えていない行を差の大きい順に） |
| `POST /v1/inventory/counts/:id/lines` | 数える（`itemId`・`qty`・`mode`: add か set・`unit`・`locationId`・`lot`・`expiresOn`）。何人でも足し合わせる |
| `POST /v1/inventory/counts/:id/explain` | 差の大きい品目の考えられる理由（秘書の推測。帳簿は直さない） |
| `POST /v1/inventory/counts/:id/close` ／ `cancel` | 確定する（差を理由「棚卸し」の調整にし、数えていない行は 0 にしない）／ やめる。どちらも始めた人と管理者だけ（それ以外は 403） |
| `GET /v1/inventory/counts/:id/export` | 棚卸しの結果を CSV で書き出す（監査ログに残す） |
| `GET /v1/inventory/export` | 品目と数を書き出す（`format=csv` か `xlsx`。監査ログに残す） |
| `GET /v1/hr/employees` | 人事・給与（第30章）: 従業員の一覧（いまの雇用条件の要点・済んでいない手続きの数）と、済んでいない手続き・会社の設定。**会社で入れていて人事区画 `hr` に入っている人だけ**。それ以外は `/v1/hr` のどの口も 403。一覧を開いたことも監査ログに残す |
| `GET /v1/hr/rule-terms` ／ `POST /v1/hr/rule-terms/keep` | 人事区画: 就業規則を下回る労働条件 `check`（比べられなかった人と、比べていないことを含む。比べる就業規則が無ければ `null`。仕様書 第63.19.3節） ／ 1 つを「このままにする」（`key`） |
| `GET /v1/hr/employees/:id` | 1 人の台帳（雇用条件の履歴・手続き）と、協力者として担当しているプロジェクトの作業 `projects`（プロジェクト管理を使えて、開いた人が見られるものだけ。第62.19.1節）。見たことを監査ログに残す（第30.21節） |
| `POST /v1/hr/employees` ／ `PUT /v1/hr/employees/:id` | 従業員を作る（最初の雇用条件 `terms` と入社の手続きを作る）／ 台帳の基本の項目を直す（入社日を変えたら入社の手続きの期限を直す）。社員番号は会社の中で重ならない。呼び名（`callName`）を変えたら、社員証のある人の名前の声を作り直す |
| `POST /v1/hr/employees/:id/terms` | 雇用条件を足す（`effectiveOn` 必須。前の条件を引き継ぎ、送った項目だけを変える履歴。`schedule`: fixed・shift で働き方） |
| `PUT /v1/hr/employees/:id/photo` ／ `DELETE /v1/hr/employees/:id/photo` | 顔写真を入れる（`file`。JPEG か PNG・1 MB まで。前の写真は残さない）／ 外す（第30.5.4節、ADR-0055） |
| `POST /v1/hr/photos/import` | 顔写真をまとめて取り込むときの 1 枚（`file`）。ファイル名（社員番号・氏名・ふりがな）か写真の中の名札で人に当てる。当てられなければ 422 と理由 |
| `GET /v1/hr-photos/:employeeId` | 従業員の顔写真を見る。**社内の全員**が見られる（人事区画に入っていなくてよい。人事・給与を切っている会社は 404）。`/v1/me` の `photo` は、Google の写真が無ければ台帳の顔写真の URL になる |
| `POST /v1/hr/employees/:id/leave` | 退職を記録する（`leftOn`・`reason`）。退職の手続きを期限つきで作る（第30.5.2節） |
| `PUT /v1/hr/tasks/:id` | 手続きを済んだにする・戻す（`done`）。「M2Office の利用を止める」は自動で済むので、ここでは変えられない |
| `PUT /v1/hr/tasks/:id/keep-login` | 退職した人の M2Office の利用を、続ける（`keep: true`）か止めるかを選ぶ（第11.14.1節） |
| `POST /v1/hr/import` | CSV・Excel から従業員を取り込む（`file`。見出しを推論で読む。入社・退職から 60 日を過ぎた人の手続きは作らない） |
| `GET /v1/hr/attendance` ／ `GET /v1/hr/attendance/:employeeId` | 勤怠（段 2。第30.6.1節）: 期間（`month`: 締め日の月 YYYY-MM）の従業員ごとの集計・点検の数・36 協定の知らせと締め ／ 1 人の日ごとの勤怠（見たことを監査ログに残す） |
| `PUT /v1/hr/attendance/:employeeId/days/:date` | 担当者が 1 日の打刻を直す（`in`・`out`・`breaks`。締めた期間は 400） |
| `POST /v1/hr/attendance/close` ／ `POST /v1/hr/attendance/closes/:id/reopen` | 期間を締める（`month`。期間の終わりの日を過ぎてから）／ 締めを戻す |
| `GET /v1/hr/attendance/book` | 出勤簿を書き出す（`month`・`format`） |
| `GET /v1/hr/leave` ／ `GET /v1/hr/leave/register` | 有給（第30.7.1節）: 全員の残り・付与・取得義務・出勤率の低い人・取った日 ／ 年次有給休暇の管理簿を書き出す |
| `POST /v1/hr/leave/:employeeId/grants` ／ `POST /v1/hr/leave/:employeeId/takes` ／ `DELETE /v1/hr/leave/takes/:id` | 手作業の付与（導入のときの残日数）／ 担当者が取得を記録 ／ 取り消す |
| `GET /v1/hr/payroll/employees/:id` ／ `PUT .../profile` | 給与（段 3。第30.10.1節）: 1 人の給与の情報・標準報酬月額・家族 ／ 給与の情報を直す（`taxColumn`・`dependents`・`residentTax`・`commute`・`bank`・`insurance`（被保険者整理番号・学生か・見込みの時間外手当）） |
| `POST /v1/hr/payroll/employees/:id/standard-pay` | 標準報酬月額を足す（`fromMonth`・`pay`。報酬の額を等級表で標準報酬月額に直す） |
| `POST /v1/hr/payroll/employees/:id/family` ／ `DELETE .../family/:memberId` | 家族を足す・外す |
| `GET /v1/hr/payroll/runs` ／ `POST /v1/hr/payroll/runs` ／ `GET /v1/hr/payroll/runs/:id` | 給与の回の一覧（`month` で支払日と勤怠の期間も）／ 支給月（`month`）の月の給与を計算して点検し、下書きにする（同じ月の下書きは置き換える。確定した月は 400）／ 回と明細と点検（行ごとの根拠・確定を止めているもの `blockers`・確定できるか `canConfirm`。見たことを監査ログに残す） |
| `GET /v1/hr/employees/:id/terms-notice` ／ `POST .../terms-notice` | 労働条件通知書（第30.5.3節）: 明示事項と足りない事項・会社の定めの既定 ／ PDF（本文 `notice`: 昇給・賞与・退職手当・退職に関する事項・相談の窓口・その他。書いた文を次からの既定として残す。`on`: 雇用条件を選ぶ日） |
| `GET /v1/hr/calendar` | 労務の期限（第30.19.1節。`days` 既定 90。納付・年度更新・算定基礎届・36 協定・健康診断・契約の満了・入退社の手続き・有給の取得義務。過ぎて済んでいない手続きを先頭に） |
| `GET /v1/hr/payroll/adjustments` ／ `POST .../adjustments` ／ `DELETE .../adjustments/:id` | 調整の行（第30.10.4節。`kind`: monthly・bonus、`month`）／ 足す（`employeeId`・`label`・`direction`・`amount`・`taxable`・`insurable`・`reason`。確定した月は 400）／ 外す |
| `GET /v1/hr/payroll/bonus` ／ `PUT .../bonus` ／ `POST .../bonus/calculate` | 賞与の回の入力と入れられる従業員（`month`。前の賞与の額を既定に）／ 入力を残す（`payDate`・`longPeriod`・`amounts`）／ 賞与を計算して下書きにする（第30.11.1節） |
| `GET /v1/hr/payroll/runs/:id/bonus-report` ／ `POST .../runs/:id/correction` | 賞与支払届の下書き（確定した賞与の回。`format`）／ 確定した月の給与の訂正の回を作る（`payDate`。差が無ければ 400） |
| `POST /v1/hr/payroll/runs/:id/confirm` ／ `POST .../request` | 段 4（第30.10.3節）: 確定する（**管理者だけ**。押すことを承認とする。危険度 financial。点検で止まっていれば 400。照らし合わせ前の表はデバッグモードのときだけ確定でき、回に残す。ADR-0053。確定すると同意した本人に明細を知らせる）／ 管理者に確定を頼む |
| `POST /v1/hr/payroll/runs/:id/transfer` | 振込データ（全銀協の形式・シフト JIS・120 バイトの固定長）を作る。確定した回から**管理者だけ**。作れなければ 400 と `problems`。`X-Transfer-Count`・`X-Transfer-Excluded`（振込先の無い人） |
| `GET /v1/hr/payroll/slips/:id/pdf` ／ `GET /v1/hr/payroll/ledger` | 明細の PDF ／ 賃金台帳（`year`・`format`: csv・xlsx。確定した月の給与と法定の記載事項） |
| `POST /v1/hr/payroll/resident-tax/read` ／ `POST /v1/hr/payroll/trials` | 住民税の決定通知書（`file`: PDF・写真）を AI で読み、氏名で当てて給与の情報に入れる（6 月分 ＋ 月額 × 11 ≠ 年税額は入れない。読めなければ 422）／ 試しの計算（`month`・`file`: 今の方法の給与の表。人ごと・項目ごとの差を `run.compare` に返す） |
| `GET /v1/hr/yea` ／ `POST .../yea/request` ／ `POST .../yea/calculate` | 年末調整（Phase 2 段 2。第30.15.1節）: 一覧（`year`。対象・申告の状態・不備・年末調整の回）／ 対象でまだ出していない人に申告を頼む ／ 計算して年末調整の回（下書き）にする（`year`・`payDate`: 還付を払う日） |
| `GET /v1/hr/yea/:employeeId` ／ `PUT ...` ／ `POST .../check` | 1 人の申告（`year`）／ 担当者が直す（`year`・`data`）／ 確かめた（`checked`。本人は直せなくなる） |
| `GET /v1/hr/yea/:employeeId/withholding.pdf` ／ `GET /v1/hr/yea/report` | 源泉徴収票（本人交付用）の PDF ／ 源泉徴収票（提出用）・給与支払報告書の下書き（`year`・`format`: csv・xlsx）。マイナンバーの欄は空ける |
| `GET /v1/hr/social` | 社会保険（Phase 2 段 3。第30.12.1節）: 定時決定（`year`）・随時改定の候補・前後 60 日の資格の取得と喪失と 70 歳到達・加入の判定・特定適用事業所の見込み |
| `POST /v1/hr/social/regular/report` ／ `POST .../social/change/report` ／ `POST .../social/events/:kind/report` | 算定基礎届（`year`）／ 月額変更届（`ids`）／ 資格取得届・資格喪失届・70 歳到達届（`kind`: acquire・lose・age70、`ids`）の表計算の下書き（`format`: xlsx・csv）。作った額を適用の月からの標準報酬月額として入れ、人数を `X-Applied` に返す。載せる人がいなければ 400 |
| `GET /v1/hr/shifts` ／ `PUT .../shifts/settings` ／ `POST .../shifts/generate` ／ `PUT .../shifts/cell` ／ `POST .../shifts/publish` | シフト（Phase 2 段 5。第30.6.2節）: 期間のシフト・休みの希望・点検（`month`: 締め日の月。省略すれば次の期間）／ 勤務の型・要る人数・変形労働時間制（`patterns`・`needs`・`variable`・`special44`）／ 案を作る（`month`。公開した期間は 400）／ 1 人 1 日を直す（`month`・`employeeId`・`date`・`patternId`。null は休み）／ 公開する（止まっている点検があれば 400。シフトの人に知らせる） |
| `GET /v1/hr/work-systems` ／ `PUT /v1/hr/work-systems` | 人事区画: 1 年単位の変形労働時間制・フレックスタイム制・名前と番号での打刻の会社の決まりと、登録した端末 ／ 決まりを直す（仕様書 第30.6.3節） |
| `POST /v1/hr/terminals` ／ `DELETE /v1/hr/terminals/:id` | 人事区画: 端末に出た番号（`code`）と名前で共有の端末を登録する ／ 外す（鍵はその場で効かなくなる） |
| `GET /v1/hr/badges` ／ `POST` ／ `DELETE /v1/hr/employees/:id/badge` ／ `POST /v1/hr/badges/issue-missing` ／ `GET /v1/hr/badges/cards.pdf` ／ `PUT /v1/hr/employees/:id/pin` | 人事区画: 社員証の QR での打刻（仕様書 第30.6.4節）。会社が許しているか・番号が要るか・発行した人 ／ 発行（作り直すと前の社員証は使えない）／ 外す ／ 在籍していて社員証の無い人にまとめて発行 ／ カードの PDF（`ids` をカンマで。無ければ全員。A4 に 10 枚）／ 本人の前で 4 桁の番号を決める。どれも監査ログに残す |
| `POST /v1/hr-terminal/pairings` ／ `POST /v1/hr-terminal/pairings/poll` | 共有の端末（ログインなし）: 登録の番号を作る ／ 登録されたか（登録されていれば端末の鍵を 1 度だけ返す） |
| `GET /v1/hr-terminal/state` ／ `GET /v1/hr-terminal/qr.svg` ／ `POST /v1/hr-terminal/pin-punch` | 共有の端末（端末の鍵で名乗る）: 端末の名前・QR の URL と期限・名前と番号で打てる人 ／ 30 秒ごとに変わる打刻の QR ／ 名前と番号で打刻する（5 回間違えたら 15 分止める） |
| `GET /v1/hr/labor-insurance` ／ `PUT ...` ／ `POST .../report` | 労働保険の年度更新（Phase 2 段 4。第30.13.1節）: 前年度の月ごとの集計と計算（`year`: 申告する年。足りない月があれば `result` は `null` で `error` に理由）／ 足りない月の合計・申告済の概算保険料・見込みの賃金を残す（`year`・`supplements`・`declaredEstimate`・`estimateWages`）／ 算定基礎賃金集計表と申告書に書く額の下書き（`format`。結果を残す） |
| `GET /v1/hr/users` | 台帳に結び付けられる利用者（名前とメールアドレス） |
| `GET /v1/me/hr` | 本人の「給与・勤怠」（第30.25節）: 打刻の状態・期間の勤怠・有給の残りと取得義務。台帳に結び付いていなければ 404（同じメールアドレスなら自動で結び付く） |
| `POST /v1/me/hr/punch` ／ `PUT /v1/me/hr/days/:date` | 本人が打刻する（`kind`: in・out・break_start・break_end。できない打刻は 409。共有の端末の QR を読んだときは `terminal` に QR の印。期限切れは 410）／ 1 日を直す（人事区画の人に知らせる。締めた期間は 400） |
| `GET /v1/me/hr/terminal` ／ `PUT /v1/me/hr/pin` | 本人: 読んだ QR（`t`）の端末の名前と打刻の状態 ／ 共有の端末で名前と番号で打つときの 4 桁の番号を決める（仕様書 第30.6.3節） |
| `GET /v1/me/hr/badge.svg` | 本人: 自分の社員証の QR（会社が許していないか、発行されていなければ 404。仕様書 第30.6.4節） |
| `PUT /v1/me/hr/call-name` | 本人: 受付係に呼ばれる名前（呼び名・愛称。`callName`。空なら名字に「さん」）を決める。社員証があれば名前の声を作り直す（仕様書 第30.6.4節、ADR-0174） |
| `POST /v1/me/hr/leave` ／ `DELETE /v1/me/hr/leave/:id` | 本人が有給を取る（`date`・`days`: 1 か 0.5。承認の段は挟まず、人事区画の人に知らせる）／ 取り消す |
| `GET /v1/me/hr/payslips` ／ `GET .../payslips/:id` ／ `GET .../payslips/:id/pdf` | 本人の確定した給与明細（**同意が無ければ出さない**）／ 1 つと前の回からの差の説明 ／ PDF |
| `PUT /v1/me/hr/payslip-consent` | 明細を画面で受け取る同意（`consent`: true・false。いつでも取り消せる） |
| `GET /v1/hr/shifts/board` ／ `GET .../shifts/board/pdf` | 日ごとのシフト（第30.6.2節「日ごとの表示」「張り出し用の PDF」。`date`: YYYY-MM-DD・`span`: `day`・`week`（会社の週の起算日から 7 日）・`period`（締めの期間））: 時間の帯（行・休みの人・1 時間ごとの人数と要る人数。62 日まで）／ A4 横の PDF（1 日 1 枚。監査ログに残す） |
| `GET /v1/me/hr/shifts` ／ `PUT /v1/me/hr/shift-requests` | 本人のシフト（公開した期間）と休みの希望（シフトの人でなければ空）／ 休みの希望を入れるか外す（`date`・`on`。公開の前の、始まっていない期間の日だけ） |
| `GET /v1/me/hr/yea` ／ `PUT /v1/me/hr/yea` | 本人の年末調整（`year`。申告・対象か・直せるか・不備・結果）／ 申告を残す・出す（`year`・`data`・`submit`。出すと人事区画の人に知らせる。確かめた後は 400） |
| `POST /v1/me/hr/yea/certificate` ／ `GET /v1/me/hr/yea/withholding.pdf` | 控除証明書か前の勤め先の源泉徴収票を読む（`file`。申告には入れず、ファイルも残さない）／ 自分の源泉徴収票（確定した結果・明細の同意がある人） |
| `GET /v1/hr/roster` | 労働者名簿を書き出す（`format=csv` か `xlsx`。事業主本人は載せない。監査ログに残す） |
| `POST /v1/hr/books/export` | 管理者: 人事・給与の帳簿を ZIP でまとめて書き出す（解約のときに渡す。第30.17節・ADR-0054）。労働者名簿・賃金台帳・出勤簿・年次有給休暇管理簿・源泉徴収の記録と源泉徴収票・年末調整の申告・社会保険の届出の記録・年度更新。ファイルの数を `X-Books-Files` に返し、監査ログに 1 つ残す |
| `GET /v1/inventory/bookings` | 今日（日本時間）から先の予約と取り置き・予約の日を過ぎた取り置き（`overdue`）・使う品目の分からない予約（`unmapped`）。予約との引き当てを切っている会社は 403（第29.13節） |
| `POST /v1/inventory/bookings` | 取り置く（`itemId`・`qty`・`startsAt`・任意の `externalId`・`menu`）。使える数から引く |
| `POST /v1/inventory/bookings/:id/use` ／ `cancel` | 予約の人が来た（取り置きを使用の記録にする）／ 取り消す（使える数に戻す） |
| `POST /v1/inventory/menus` | メニューで使う品目を覚える（`menu`・`items`: itemId と qty。空なら在庫を使わない）。品目の分からない予約を取り置き直す |
| `POST /v1/hooks/line/:key` | **認証なしの受け口**。LINE 公式アカウントの Webhook（仕様書 第33.19節）。会社は鍵（32 文字）のハッシュから引き、その会社のチャネルのシークレットで `X-Line-Signature` を確かめる。知らない鍵・問い合わせの記録か LINE を切った会社は 404、署名が違えば 401、1 MB を超えれば 413。確かめたらすぐ 200 を返し、取り込みは後ろで行う（出来事の ID で 2 度残さない） |
| `POST /v1/hooks/google-chat/:key` | **認証なしの受け口**。会社の Chat アプリの「HTTP エンドポイント URL」（仕様書 第10.16.3節、ADR-0138）。会社は鍵（32 文字）のハッシュから引き、Google の ID トークン（`Authorization: Bearer`。送り主 `chat@system.gserviceaccount.com` か、会社の OAuth クライアントと同じプロジェクトのアドオンのアカウント `service-{番号}@gcp-sa-gsuiteaddons.iam.gserviceaccount.com`・宛先がこの道）を確かめる。知らない鍵・止めた会社は 404、署名が違えば 401、256 KB を超えれば 413。確かめたらすぐ空の答えを返し、秘書への受け渡しは後ろで行う（発言の名前で 2 度扱わない）。Chat の窓口を結びつけたスペース（仕様書 第54.5.4節）での言及は、秘書を通さずに窓口の業務へ渡す。答えは会社の Chat アプリから送る。見本の会社は `Bearer mock-chat` を受ける |
| `GET /v1/inventory/publications` | 管理者: Web への公開のまとまりの一覧（作った順。`max` は 1 社の上限 8）。1 つも無ければ「公開 1」を作って返す。「Web への公開」を切った会社と管理者でない人は 403（第29.12.1節・第29.12.2節） |
| `POST /v1/inventory/publications` | 管理者: まとまりを足す（承認する前の形。`name` を省けば「公開 N」）。8 つを超えると 400 |
| `POST /v1/inventory/publications/preview` | 管理者: 承認する前の見本（`itemIds`・`fields`（`category`・`price`）・`showCount`）。公開されるとおりの中身を返す |
| `PUT /v1/inventory/publications/:id` | 管理者: そのまとまりをこの内容で公開する（押した管理者が承認者。中身の変更・再開も同じ）。鍵は最初の承認で作り変えない。監査ログ `inventory.publication.approve` |
| `PUT /v1/inventory/publications/:id/name` | 管理者: まとまりの名前を変える（承認し直さない） |
| `GET /v1/inventory/sales-unmatched` ／ `POST /v1/inventory/sales-unmatched/:id/resolve` | 照らせなかった販売の行 ／ 品目（`itemId`）を選んで、その時点で取り置き・使用・入庫として記録する（在庫管理の利用範囲の人） |
| `POST /v1/inventory/publications/:id/stop` ／ `DELETE /v1/inventory/publications/:id` | 管理者: 公開を止める（監査ログ `inventory.publication.stop`）／ 止めてあるまとまりを削除する（公開中は 409。監査ログ `inventory.publication.delete`） |
| `GET` ／ `POST /v1/columns` | Web のコラム（仕様書 第32.18.1節）: 一覧と入れ先の WordPress ／ 書き始める（`theme`・`memo`。書き上げは裏で進め、すぐ 201 と `id`）。Web のコラムを切っている会社と利用範囲の外の人には、`/v1/columns` のどの口も 403。推論が使えなければ 409 |
| `GET` ／ `PUT` ／ `DELETE /v1/columns/:id` | コラムと版（新しい順）／ 直して保存する（`title`・`body`・`description`・`sns`。新しい版になる。承認待ちと書いている途中は 409）／ 削除する（承認へ進めていないものだけ） |
| `POST /v1/columns/:id/rewrite` ／ `/retry` | 指示（`instruction`）で書き直してもらう ／ 書けなかったコラムをもう一度書く |
| `POST /v1/columns/:id/suggestions/:index` ／ `/versions/:version/restore` | 校正の直し案に置き換える ／ 前の版に戻す（どちらも新しい版になる） |
| `GET /v1/columns/:id/export` | 記事に入れる形（Markdown と HTML。末尾に出典・監修者・AI の表示） |
| `POST /v1/columns/themes` ／ `POST /v1/columns/themes/:id/write` ／ `/dismiss` | コラムの段 2（第32.18.4節）: テーマ案を作る ／ 案から書き始める（書き直しの案なら書き直す）／ 見送り。`GET /v1/columns` はテーマ案（`themes`）・予定表（`plan`）・貼るだけのページの URL（`pageUrl`）も返す |
| `PUT /v1/columns/:id/publish-at` ／ `POST /v1/columns/:id/withdraw` | 公開の日時（予約。`publishAt`: ISO か null。下書きのときだけ）／ 取り下げる（管理者と承認者だけ）。`GET /v1/columns/:id` は公開の URL（`publicUrl`）も返す |
| `POST` ／ `DELETE /v1/admin/extensions/web-columns/page` | 管理者: 貼るだけのページを入れる（鍵の URL を作り、ページ・JSON・RSS の URL を返す）／ 止める。設定の `plan`（`perMonth`: 1・2・4、`weekday`: 0〜6。null で作らない）は `PUT /v1/admin/extensions/web-columns/settings` |
| `GET /v1/public/columns/:key` ／ `:key.json` ／ `:key.rss` ／ `:key/:id` ／ `:key/:id/cover.png` | 貼るだけのページ（ログインなし。会社の判定より前）: 承認済みで公開の日時を過ぎたコラムの一覧 ／ データ ／ RSS ／ 記事 ／ カバー画像。鍵が違う・止めた会社は 404。ページはスクリプトを持たない |
| `GET・POST /v1/public/forms/:key` | **ログインなし**。拡張機能の Web のフォームのページと、送られたものを受ける口（仕様書 第54.5.5節）。会社の判定より前に置き、URL の鍵（32 字）から会社を引く。ページはスクリプトを持たず、外のものを読まず、送り先は同じページだけ（`form-action 'self'`）。どのサイトの iframe にも入れてよい。送るのは `application/x-www-form-urlencoded` で 16 KB まで（超えれば 413）。囮の欄・開いてから 3 秒より早い送信・偽の署名・同じ発信元から 1 時間に 5 回を超えたものは、同じ「送りました」で受けない（発信元はメモリの中で数えるだけで残さない）。開いてから 24 時間を過ぎたら開き直してもらう。鍵が違う・外した・会社を止めたものは同じ 404 |
| `GET・POST /v1/public/survey/:key` | **ログインなし**。満足度の答えのページと、答え（`score` 1〜5・`comment`）を受ける口（仕様書 第60.19.5節）。会社の判定より前に置き、暗号にした鍵から会社とその 1 通を引く。開いただけでは答えにしない。偽の鍵・消したものは、どれも同じ 404。回数の上限を持ち、推論は呼ばない |
| `GET /v1/public/site-chat/:key/widget.js` ／ `GET /v1/public/site-chat/:key/` ／ `GET /v1/public/site-chat/:key/icon` ／ `GET /v1/public/site-chat/app.js` ／ `POST /v1/public/site-chat/:key/open` ・ `ask` ・ `feedback` | **ログインなし**。サイトのチャット（仕様書 第51.8節）。会社のサイトに貼る 1 行のスクリプト ／ ポップアップのページ ／ ボタンのロゴ（PNG・JPEG。会社のサイトから読め、中のスクリプトは動かさない。アイコンを吹き出しにした・ロゴが無いときは 404）／ ページの動き ／ 規約に同意して会話を始める（`termsVersion`・`pagePath`）・質問する（`conversationId`・`question`。400 字まで）・「解決した」を残す（`conversationId`・`turnId`・`resolved`）。会社の判定より前に置き、URL の鍵（32 字）から会社を引く。鍵が違う・始めていない・会社を止めたものは 404。ページは同じ場所のスクリプトだけを読み、登録したドメインとその下のサブドメインの HTTPS のページ（と同じ場所）の枠の中でだけ開ける（`frame-ancestors`）。質問などは `application/json` で 4 KB まで（超えれば 413）。同じ発信元から 1 時間に 30 回の質問と 30 回の会話の開始まで（超えれば「混み合っています」の答え。発信元は会社ごとの秘密で混ぜた印にして、メモリにだけ 1 時間持つ） |
| `POST /v1/hooks/calls/:key` | **ログインなし**。拡張機能の外からの呼び出しの受け口（仕様書 第54.5.6節）。外のシステムの Webhook が呼ぶ。会社の判定より前に置き、URL の鍵（32 字）から会社を引く。中身は JSON・フォームの形・文のどれでもよく 64 KB まで（超えれば 413）。受け付けたら `202` と受付の番号だけを返し、業務の結果は返さない。`Idempotency-Key` か JSON の `eventId` が同じものは 7 日のうち業務を始めない。1 つの入口で 1 分に 20 回・1 日に 200 回まで（超えれば 429 と `Retry-After`）。拡張機能を切った・入れた人が使えないは 503。鍵が違う・止めた・外した・会社を止めたものは同じ 404 |
| `POST /v1/columns/:id/cover/restore` | 前に作ったカバーに戻す（`fileId`。このコラムの前の版のカバーだけ。本文はいまのまま、新しい版になる） |
| `GET` ／ `POST /v1/columns/:id/signage` | サイネージ用の組（新しい順）と作れるか（`usable`・`reason`）（`narrated`: ナレーション付きスライドを作れるかと選べる BGM）／ 作り始める（`kind`: slides（画像）・video（動画。`seconds` で 8（既定）か 15。会社で月 10 本）・narrated（ナレーション付きスライド。`voice`・`bgm`）。`style` は作風）。承認済みのコラムだけ。ワーカーが後ろで作る。仕様書 第32.18.6節） |
| `POST /v1/columns/signage/:setId/register` ／ `GET /v1/columns/signage/:setId/files/:fileId` | 素材に登録する（承認は挟まない。サイネージを使える人だけ。第 0.355.0 版）／ 組の画像・動画（組に入っているファイルだけ）。素材に登録した後の管理はサイネージの画面で行い、コラムからは消さない（第 0.354.0 版） |
| `GET` ／ `POST /v1/columns/:id/cover` | カバー画像（PNG。`version` で前の版、`download=1` で保存させる）／ 作り直す（`kind`: template・ai・photo、`hint`。新しい版になる） |
| `POST /v1/columns/:id/photos` | 写真を入れ、そのコラムのカバーにする（本文は写真の中身。JPEG・PNG、10 MB まで。会社の写真の置き場にも入る） |
| `POST /v1/columns/:id/submit` | 承認へ進める（業務「コラムを WordPress に入れる」を始め、管理者か承認者の承認を待つ。版の指紋を残す。入力にカバーのファイルを含め、承認する人がその画像を見られるようにする。入れられない理由があれば 400） |
| `GET` ／ `POST /v1/inquiries` | 問い合わせの記録（仕様書 第33.17節）: 一覧（`status`: open・done・dropped・all、`q`、`contactId`、`channel`・`category`・`assignee`（`me` か利用者の ID）。答えに絞り込みの選択肢 `facets`）／ 1 行の文から残す（`text`。新しければ 201、前の問い合わせの続きなら 200、どの続きか決まらなければ `ambiguous` と候補）。使えない会社と利用範囲の外の人には、`/v1/inquiries` のどの口も 403 |
| `GET /v1/inquiries/chat` ／ `GET /v1/inquiries/chat/:id` | サイトのチャットの履歴（第51.7.2節。問い合わせの記録を使える人だけ）: 会話の一覧（最後のやり取りの新しい順・50 件ずつ。`filter`: all・unanswered（答えられなかった）・unresolved（解決しない）、`before`: 続き。`started` はチャットを一度でも始めたか）／ 会話 1 つ（伏せた形の往復と、使った QA の質問・出した案内。`conversation.inquiryId` は、この会話から作った問い合わせ） |
| `POST /v1/inquiries/chat/:id/inquiry` | 会話を、経路「チャット」の問い合わせとして残す（第51.13.1節。問い合わせの記録を使える人だけ）。用件・分類は AI が付け、質問と答えを 1 往復ずつ会話の履歴に写す。同じ会話は 1 件だけ（2 度目は前の問い合わせを返し、`created` が偽）。試しの会話は残さない。答え: `{ inquiryId, created }` |
| `GET` ／ `PATCH` ／ `DELETE /v1/inquiries/:id` | 1 件と会話の履歴と次にやること ／ 項目を直す（`from`・`channel`・`category`・`summary`・`source`・`temperature`・`status`）／ 削除（残した本人と管理者だけ） |
| `POST /v1/inquiries/:id/events` ／ `/tasks` | その問い合わせに続きを足す（`text`）／ 次にやることを足す（`what`・`due`・`assignee`） |
| `POST /v1/inquiries/events/:eventId/split` | 会話の履歴 1 つを、別の問い合わせに分ける（その履歴から生まれた次にやることも移す。最初の履歴は 400） |
| `GET` ／ `DELETE /v1/inquiries/:id/person` | 本人から求められたときにまとめて削除する、同じ人の問い合わせと連絡先の数 ／ まとめて削除（問い合わせと会話の履歴・返事・LINE の相手の記録と、問い合わせから作った連絡先。管理者だけ。仕様書 第33.21節） |
| `PATCH /v1/inquiries/tasks/:taskId` | 次にやることを直す・済みにする（`what`・`due`・`assignee`・`done`） |
| `POST /v1/inquiries/mail/check` ／ `GET /v1/inquiries/mail/skipped` | 窓口のアカウントの新しいメールを今すぐ読む（会社ごとに 30 秒に 1 回まで）／ 問い合わせでないと見分けたメール（仕様書 第33.18節） |
| `POST /v1/inquiries/mail/:messageId/promote` ／ `GET /v1/inquiries/events/:eventId/mail` | 問い合わせでないとしたメールを問い合わせにする ／ 会話の履歴のメールの中身（窓口のアカウントから読む。本文は写していない） |
| `POST /v1/inquiries/:id/replies` ／ `PUT`・`DELETE /v1/inquiries/replies/:replyId` | 返事の下書きを AI に書かせる（`instruction`）／ 直す（`to`・`subject`・`body`。下書きのときだけ）・削除 |
| `POST /v1/inquiries/replies/:replyId/submit` | 返事を承認へ進める（業務「問い合わせの返事を送る」。管理者か承認者の承認の後に、窓口のアカウントから届いた宛先で送る） |
| `GET /v1/inquiries/review` | 月の振り返り（`month`: YYYY-MM。無ければ先月。数はプログラムが数える） |
| `PUT /v1/admin/extensions/competitors/settings` | 管理者: 競合の分析で自動で覚える数（`autoMax`。1〜20）と、定期の見回りの間隔（`watch`: monthly・weekly・off）を変える。範囲の外は 400 |
| `PUT` ／ `DELETE /v1/admin/extensions/competitors/map-key` | 管理者: 競合の分析の地図の鍵（Google Cloud の API キー。`key`）を預ける（Places API を使えるかを確かめてから。使えなければ 400 と理由。見本の会社では確かめない）／ 外す |
| `GET` ／ `POST /v1/announcements` | お知らせの作成（仕様書 第35.17節・第35.18節）: 一覧 ／ 1 行の頼み（`text`）から下書きを作る（201）。使えない会社と利用範囲の外の人には、`/v1/announcements` のどの口も 403 |
| `GET` ／ `PATCH` ／ `DELETE /v1/announcements/:id` | 1 件と出し先ごとの結果・使える出し先 ／ 下書きを直す（題名・本文・期間・予約・出し先・出し先ごとの文・メールの宛先 `mailContactIds`。下書きのときだけ）／ 削除（下書き・取り消し・終わったものだけ） |
| `GET /v1/announcements/:id/preview` ／ `POST /v1/announcements/:id/submit` | 承認の前の確かめ（出せない理由・LINE の送る数と残り・流す画面・Web の出し方）／ 承認へ進める（付属の業務「お知らせを出す」。管理者か承認者の承認の後に出す） |
| `POST /v1/announcements/:id/cancel` ／ `GET /v1/announcements/:id/copy` ／ `GET /v1/announcements/:id/screen.png` | 予約を取り消す ／ Web の文を写す（HTML とテキスト）／ サイネージの画面の 1 枚の見本（PNG。`headline`・`period`・`note` を渡すと保存する前の文で組む） |
| `GET /v1/announcements/:id/recipients` ／ `POST /v1/announcements/:id/recipients/refine` | メールの宛先（名刺管理の連絡先の名前・会社・部署・アドレス・名刺を交換した日・問い合わせのあった日）／ 言葉の頼み（`request`）でいまの宛先（`current`）を絞り直す（第35.19節。保存はしない） |
| `GET /v1/web-review` ／ `GET /v1/web-review/reports` ／ `GET /v1/web-review/reports/:month` | Webの分析（仕様書 第34.18節）: 状態（始める前の手伝いと依頼文の下書き）・いちばん新しい月の便り・便りの一覧・管理者か・直すべき所（新しい・見たもの）と最後に確かめた日時 ／ 便りの一覧 ／ 月ごとの便り（`YYYY-MM`）。どちらの便りにも、移り変わりの図の印（`events`。サイトにしたこと。第34.22節）を添える。使えない会社と利用範囲の外の人には 403 |
| `POST /v1/web-review/findings/:id/send` ／ `PUT /v1/admin/extensions/web-review/agency` | 依頼文を制作会社に送る業務を始める（`to` で宛先を変えられる。管理者の承認の後に送る。第34.21節）／ 管理者: 制作会社の宛先（`email`・`name`。null で外す） |
| `GET /v1/web-review/findings` ／ `PATCH /v1/web-review/findings/:id` ／ `POST /v1/web-review/check` | 直すべき所（第34.19節。`all=1` で済んだ・見送りも）／ 状態を変える（`status`: new・seen・done・dismissed）／ 管理者: 今すぐチェック（ワーカーが次の見回りで探す。終わるまで `checkRequested` が `true`）。`GET /v1/columns/:id` は、Webの分析を使える人に公開されたコラムの数字（`webMetrics`）を添える |
| `POST /v1/admin/extensions/web-review/connect` ／ `DELETE /v1/admin/extensions/web-review/connection` | 管理者: 担当の許可をつなぐ（Google の認可の URL。アナリティクスと Search Console の読み取りだけを求め、前に許した権限を引き継がない。見本の会社ではすぐつながる）／ 外す（Google の許可も取り消す。便りは消さない） |
| `GET /v1/admin/extensions/web-review/candidates` ／ `POST /v1/admin/extensions/web-review/recheck` ／ `PUT /v1/admin/extensions/web-review/selection` | 管理者: 担当が見られるプロパティとサイトと状態と、有効になっていない API（`apis`）／ API を有効にした後の確かめ直し（答えは同じ形。第34.22節）／ プロパティとサイトを選ぶ（`propertyId`・`siteUrl`。見られるものの中からだけ） |
| `GET /v1/admin/extensions/announcements/screens` | 管理者: お知らせを流す画面の選び先（サイネージの画面）と、いま選んでいる画面（`selected`。`null` ならすべて。第35.17節） |
| `GET /v1/announcements/line/status` ／ `PUT /v1/admin/extensions/announcements/settings` | LINE の友だちの数と今月の残り ／ 管理者: Web の出し方（`webPublish`: publish・draft）・カテゴリー（`webCategory`）・流す画面（`screens`） |
| `GET /v1/site-updates/site` | サイトの更新: つないでいるサイト（タイトル・キャッチフレーズ・URL・直すときに使う WordPress の利用者 `account`（本人か会社か・表示名・役割）・足りない権限 `missing`・確かめられなかった理由 `problem`。開いたときに WordPress に問い合わせる） |
| `GET` ／ `PUT` ／ `DELETE /v1/site-updates/wordpress-user` | 本人の WordPress の接続（第45.16節）: 見る（パスワードは返さない）／ つなぐ（`username`・`password`。会社のサイトで確かめてから暗号化して預け、表示名・役割・足りない権限 `missing` を返す）／ 外す |
| `GET /v1/admin/extensions/site-updates/wordpress-users` | 本人の WordPress の接続をしている人（M2Office の利用者・WordPress の利用者名・表示名・役割・つないだ日時。管理者だけ） |
| `GET /v1/site-updates` ／ `GET /v1/site-updates/:id` ／ `POST /v1/site-updates/:id/revert` | サイトの更新（仕様書 第45.15節）: 直しの記録（新しい順。90 日を過ぎたものは本文を消してある）／ 1 件 ／ 元に戻す直し案を作り、承認へ進める（`runId`。入れるのは本人の承認の後）。直し案は秘書から作る。使えない会社と利用範囲の外の人には 403 |
| `GET /v1/site-updates/:id/images/:fileId` | サイトの更新: 直しが入れる画像の小さな見本（その直しが使う画像だけ。第45.18.2節） |
| `GET /v1/admin/site-chat` ／ `PUT …/config` ／ `POST …/check` ・ `rollback` ・ `draft` ・ `draft-guide` ・ `samples` ・ `trial` ・ `start` ・ `stop` ・ `renew-key` ／ `GET …/preview` ／ `POST …/qa` ・ `PUT …/qa/:id` ・ `POST …/qa/:id/check` ・ `DELETE …/qa/:id` ／ `POST …/qa/import` | サイトのチャットの管理（第51.10節。管理者だけ）: 設定・足りないもの・今週と先週の数（`week.thisWeek`・`week.lastWeek`。会話・質問・答えられた・解決した・解決しない）・会社情報・よくある QA（履歴から作った案は `asked` に聞かれた数。答えに「（答えを書いてください）」が残る案は確かめ・直しを断る）・版の一覧・見本のボタンの色と会社のロゴ ／ 設定を直す（`config` は直す欄だけ、`ai` は AI が書いた欄）／ AI の文を確かめる（`field`）・前の版に戻す（`version`）・名前とあいさつの下書き・会社のサイトから案内の文の下書き（会社情報の Web サイトを 10 ページまで読む。前が空なら入れ、あれば `current` と `draft` を返し、入れ替えは `PUT …/config` に `ai: ["guide"]`）・見本の答え・試し（`question`・`conversationId`。数に入れない）・始める・止める・鍵の作り直し ／ 見た目の見本の HTML（`primary`・`radius`。スクリプトを持たず、M2Office の画面の中でだけ開ける）／ よくある QA を足す・直す・確かめる・消す ／ Excel・CSV の取り込み（`file`。5 MB・500 行まで。見出しは決まった言い方か推論で当てはめ、同じ質問は答えを直す）。失敗は `{ error }` と 400 |
| `GET /v1/admin/company-design` ／ `GET …/preview.png` ／ `GET …/export` ／ `GET …/site-css` ／ `POST …/generate` ／ `POST …/import` ／ `POST …/edit` ／ `POST …/restore` | 会社の見た目（第46章。管理者だけ）: いまの見た目と前の版 ／ 見本の画像（`version`・`compare`）／ DESIGN.md の書き出し ／ クラシックのテーマに貼る CSS と手順 ／ AI がロゴとサイトから作る（`request`）／ DESIGN.md の取り込み（`text` と `name`、または `url`。色はロゴに合わせる）／ 頼みで直す（`request`）／ 前の版に戻す（`version`） |
| `PUT /v1/admin/extensions/site-updates/settings` | サイトの更新の会社の設定（`adminApproval`。本人の承認の後に管理者の承認も加えるか。管理者だけ） |
| `GET` ／ `POST /v1/contracts` | 契約の管理（仕様書 第38章）: 一覧（期限の近い順。`status`・`kind`・`owner`・`q`。答えに置き場をつないでいるか）／ 手で入れる。使えない会社と利用範囲の外の人には、`/v1/contracts` のどの口も 403 |
| `POST /v1/contracts/import` | 契約書から入れる（`fileId`: 上げたファイルか、`runId`: 契約書チェックの実行。AI が項目を取り出し、期限を計算し、ドライブの置き場に置く） |
| `GET` ／ `PATCH` ／ `DELETE /v1/contracts/:id` ／ `GET /v1/contracts/:id/file` | 1 件 ／ 直す（日付や決まりを直すと期限を計算し直す）／ 削除（入れた人と管理者）／ 契約書を開く（置き場をつないだ管理者の許可でドライブから読む） |
| `PUT /v1/admin/extensions/contracts/storage` | 管理者: 契約書の置き場（Google ドライブのフォルダ）をつなぐ・つなぎ直す |
| `GET /v1/contracts/by-company?name=` ／ `POST /v1/contracts/:id/review` | 名刺管理の会社と同じ相手の契約（第38.18節）／ 契約書チェックで見直す（ドライブの契約書を本人のファイルに写して契約書チェックを起こす。実行の ID を返す） |
| `POST /v1/sales/orders/:id/acknowledgement` ／ `PATCH /v1/sales/orders/:id/stock` ／ `GET /v1/sales/stock-items` | 受注から注文請書を作る（すぐ発行。第42.13.5節）／ 品目の在庫のつながりを直す（`index`・`itemId`。外すなら `null`。第42.13.4節）／ つなげる在庫の品目（在庫管理を使える人だけ。使えなければ空） |
| `PUT /v1/admin/extensions/crm/settings` | 管理者: 顧客管理の営業の責任者（`managers`。第60.18.8節）と、お客様に満足度を聞くか（`survey`。第60.19.5節）。渡した項目だけを変える |
| `PUT /v1/admin/extensions/decisions/settings` | 管理者: 意思決定支援で、国の統計と公開のページを使うか（`publicData`。既定は使う。第43.20.9節） |
| `PUT /v1/admin/extensions/sales-docs/settings` | 管理者: メールに届いた注文書を受注に入れるか（`mailIntake`。第42.13.1節） |
| `GET /v1/law-gaps` | 施行日を過ぎても M2Office が対応していない制度の変更（会社が使っている機能の分だけ。無ければ空。仕様書 第59.7.1節） |
| `GET /v1/tax-rates` | 消費税の税率の表（読むだけ。運営が直したもの、無ければ同梱の表。仕様書 第15.1.1.1節） |
| `POST /v1/sales/orders` ／ `GET /v1/sales/suggestions?party=` | 受注を手で入れる（電話などで受けた注文。`party`・`items`・`dueOn` ほか。品名「いつもの」は前の注文から読む。同じ注文は `duplicate: true`。第42.5.1.1節）／ 手で入れるときの候補（取引先と、その取引先の前の品目） |
| `GET /v1/sales/orders` ／ `POST /v1/sales/orders/import` | 販売の書類と受注（仕様書 第42章）: 受注の一覧（`status`・`q`・`from`・`to`（注文日）。進み具合 `progress` と次の一手つき。第42.14.5節）／ 注文書（`fileId`）か見積書（`quoteNumber`）から受注にする（AI が読み、計算・見積との違い・読めなかった項目に印。同じ取引先の見積書を探してつなぐ。同じ注文は取り込まずに `duplicate: true` で返す） |
| `PATCH /v1/sales/orders/:id/quote` | 受注につなぐ見積書を直す（`quoteId`。外すなら `null`。外した見積書は、ほかの受注が無ければ提出済みに戻す。第42.14.4節） |
| `GET /v1/quotes` ／ `GET /v1/quotes/:id` ／ `GET /v1/quotes/:id/pdf` | 見積書（仕様書 第42.14節。見積書の作成か販売の書類と受注を使える人）: 一覧（新しい版だけ。`party`・`state`: submitted・won・lost・expired・cancelled。`orders` は受注にできるか）／ 1 通（版・この見積書に対する受注・前の版からの違い）／ PDF |
| `POST /v1/quotes/:id/lost` ／ `POST /v1/quotes/:id/cancel` ／ `POST /v1/quotes/:id/order` | 失注にする（`reason`。受注済みは断る）／ 取り消し（`reason`。作った人と管理者）／ 受注にする（いちばん新しい版から。販売の書類と受注を使える人だけ。同じ見積書の受注があれば `duplicate: true`）。作る・再見積は業務「見積書の作成」の実行で行う |
| `GET` ／ `PATCH` ／ `DELETE /v1/sales/orders/:id` ／ `POST /v1/sales/orders/:id/cancel` ／ `GET /v1/sales/orders/:id/file` ／ `POST /v1/sales/orders/:id/delivery` | 受注 1 件とつながった書類 ／ 読み取りを直す ／ 削除（取り込んだ人と管理者。発行した書類がつながっていれば断る）／ 取り消し（`reason`）／ 元の注文書 ／ 残りの数で納品書を作る（すぐ発行） |
| `GET /v1/sales/documents` ／ `POST /v1/sales/documents/invoice` | 書類の一覧（`kind`・`status`・`party`・`from`・`to`・`min`・`max`・`unbilled=1`。電子帳簿保存法の検索）／ 納品書（`deliveryIds`）をまとめて請求書の下書きを作る |
| `GET` ／ `DELETE /v1/sales/documents/:id` ／ `GET /v1/sales/documents/:id/pdf` ／ `POST /v1/sales/documents/:id/issue` ／ `POST /v1/sales/documents/:id/cancel` | 書類 1 通（版・受注・納品書・請求書・領収書のつながり）／ 下書きの削除（作った人と管理者）／ PDF（`download=1` で保存）／ 下書きを発行（本人が押す。番号が付く）／ 取り消し（`reason`。作った人と管理者。請求書ならまとめた納品書を未請求に戻す） |
| `GET /v1/reservations?from=&to=` ／ `GET /v1/reservations/mine` | 予約（仕様書 第37章）: 期間（15 日まで）の予約と予約できるもの・本人が管理者か ／ 本人のこれからの予約 |
| `POST /v1/reservations` ／ `PATCH` ／ `DELETE /v1/reservations/:id` ／ `POST /v1/reservations/:id/finish` | 予約する（同じものの時間が重なれば 409 と `conflict`: 使っている人と時間・次に空く時間・同じ種類で空いているほかのもの）／ 変える（本人と管理者）／ 取り消す ／ 早く終わったので終わりをいまにする。予約した人の Google カレンダーの予定も入れる・直す・消す |
| `GET /v1/reservations/google-uses?from=&to=` ／ `GET /v1/reservations/google-rooms` | つないだ Google の会議室で直接取ってある時間（題名と取った人は返さない。本人の予約を Google に合わせて変えたら `changed`）／ つなぐ候補の会議室（管理者だけ。第37.19.3節） |
| `GET` ／ `POST /v1/reservations/items` ／ `PATCH /v1/reservations/items/:id` ／ `PUT /v1/reservations/items/order` | 予約できるもの（止めたものも含む）／ 足す（管理者。種類を言わなければ名前から決める。`googleRoom` で Google の会議室につなぐ）／ 直す・止める（`status`）・つなぐ・切断する（`googleRoom`）／ 並べ替え |
| `POST /v1/reservations/series` ／ `GET` ／ `DELETE /v1/reservations/series/:id` | 繰り返しの予約（第37.18節）: 作る（`itemId`・`rule`（weekly・biweekly・monthly）・`startsOn`・`startTime`・`endTime`・`endsOn`・`purpose`。90 日先までの回を作り、取れた数と取れなかった日を返す）／ 決まりの文・取れなかった日 ／ 止める（これからの回を取り消す。本人と管理者） |
| `PATCH /v1/reservations/series/:id` | 繰り返しの、これからの回をまとめて変える（第37.19.2節）: `from`（この日の回から後。無ければこれからの回すべて）・`startsOn`（変えた後の最初の回の日。曜日もここから決まる）・`rule`・`startTime`・`endTime`・`itemId`・`purpose`・`endsOn`（`null` なら続ける）。渡さない項目はいまのまま。返すのは `series`・`booked`・`firstDay`・`cancelled`・`kept`（前のまま残った回と理由）・`skipped`。本人と管理者だけ |
| `GET /v1/subsidies` ／ `POST /v1/subsidies/search` ／ `PATCH /v1/subsidies/:id` | 補助金・助成金の案内（仕様書 第39章）: 候補（締め切りの近い順。過ぎたもの・見送りも含む）と会社のこと・関心・最後に調べた日時・調べているか・相談先の地域の窓口（`contacts`。第39.18節） ／ いま調べる（後ろで調べる。1 日 1 回まで。202、済んでいれば 409）／ 気になる・見送り・戻す（`status`） |
| `PUT /v1/admin/extensions/subsidies/settings` | 管理者: 補助金・助成金の会社の関心と業種（`interest`・`industry`） |
| `GET` ／ `POST /v1/decisions` ／ `GET /v1/decisions/books` ／ `people` | 意思決定支援（仕様書 第43章）: 自分の相談と共有された相談の一覧・相談を始める（`topic`・`turns`（1〜30。既定 10）・`crossCheck`・`fileIds`・`books`（帳簿の数字を使うか。省けば使う。第58.25節）・`sales`（営業の数字を使うか。省けば使う。第60.18.9節）・`fromId`（もう一度相談するときの、もとの相談。自分のものだけ）。討論はワーカーが進める）・帳簿の数字と営業の数字を使えるか（`available`・`sales`）・共有の相手（`id` を付けると、その相談で選べないわけを `reason` に返す）。会社で切っているか利用範囲の外なら 403 |
| `GET /v1/decisions/:id` ／ `GET /v1/decisions/:id/stream?since=` | 相談の中身（判断の問い・材料・発言の全文・主張・論点の優勢の推移・報告と別の AI の点検の結果 `review`（点検の前の版でまとめた報告は null）と、通し番号 `rev`）と、`since` より後の差分（SSE。`event: change`。0.5 秒ごとに置き場を読み、`id` に通し番号。つなぎ直しは `Last-Event-ID` か `since`）。見られるのは始めた人と共有された人だけ（ほかは 404）。帳簿の数字を使った相談は、共有された人が帳簿を見られるかを開くたびに確かめる |
| `POST /v1/decisions/:id/interject` ／ `stop` ／ `continue` ／ `dig` ／ `materials` ／ `PUT /v1/decisions/:id/shares` ／ `DELETE /v1/decisions/:id` | 始めた人だけ: 一言（事実の訂正・材料の追加）・止める・続ける（`turns`）・論点を掘り下げる（`issue`・`turns`）・添付を材料に足す（`fileId`）・共有（見るだけ）・ゴミ箱（30 日後に消す）。共有された人は 403 |
| `POST /v1/decisions/:id/decide` ／ `checks` ／ `checks/:checkId/answer` ／ `PUT`・`DELETE /v1/decisions/:id/look-on` ／ `POST /v1/decisions/:id/project` | 始めた人だけ: 決めたことの記録（`choice`: `go`・`conditional`・`drop`・`later`、`note`、`until`）・確かめることの直し（`text`）・聞かれたことへの答え（`text`）・振り返る日（`on`）と、振り返りをやめる・プロジェクトにする（`projectId` を返す）。結果は、相談の中身の `follow`（決めたこと・確かめること・振り返り）に出る。仕様書 第43.20.14節 |
| `GET` ／ `POST /v1/members` ／ `GET` ／ `PATCH` ／ `DELETE /v1/members/:id` | 会員とポイント（仕様書 第40章）: 一覧（`q`）と会社の率とランクの境（`rank`。第40.19節） ／ 店頭で作る（会員証の URL を返す）／ 1 人とポイントの記録・まとめる候補 ／ 呼び名と電話 ／ 削除（管理者） |
| `GET /v1/members/card?code=` ／ `GET /v1/members/lookup` | 店員が読んだ会員証（QR の URL か鍵）から会員と使える特典 ／ 問い合わせの連絡先と同じ人の会員（`phone`・`inquiryId`） |
| `POST /v1/members/:id/visit` ／ `purchase` ／ `reward` ／ `adjust` ／ `merge`、`POST /v1/members/points/:id/undo` | 来店（1 日 1 回）／ 購入（`amount`。金額は残さない）／ 特典を使う ／ 調整（理由）／ まとめる（管理者）／ 取り消し（前の日は管理者） |
| `GET /v1/members/:id/qr.svg` ／ `GET /v1/members/:id/card.pdf` ／ `GET` ／ `POST /v1/members/rewards` ／ `PATCH /v1/members/rewards/:id` | 会員証の QR ／ 紙の会員証 ／ 特典（作る・直すは管理者） |
| `GET` ／ `POST /v1/members/messages` | 会員への LINE の知らせ（第40.18節）: 一覧と宛先ごとの LINE の会員の数 ／ 用意して承認へ進める（管理者。`audience`: line・away・expiring、`text`。送るのは承認の後） |
| `GET /v1/member-card/:key` ／ `GET` ／ `POST /v1/member-card/line` | ログインなし: 会員証のページ（鍵つき）／ LINE の入口（LIFF。ID トークンを LINE で確かめ、初めてなら呼び名を受け取って会員にする） |
| `PUT /v1/admin/extensions/members/settings` | 管理者: 来店のポイント・購入の率・有効期限・LIFF ID・LINE ログインのチャネル ID |
| `GET /v1/library` ／ `POST /v1/library/items` ／ `POST /v1/library/check` ／ `GET /v1/library/estimate` | ナレッジの整理（仕様書 第44章）: 本人の一覧（`q`・`tags`〈改行で区切ったタグ。全部を持つ資料に絞る。第44.17.3節〉・`docType`・`counterparty`・`year`・`entry`・`offset`。絞り込みの選択肢〈多い順のタグ `tags` と年〉と読み取りの進み具合つき）／ ファイルを 1 つ入れる（`file`・`folder`。100 MB まで。同じ中身は `duplicate: true`）／ もう入っているハッシュ ／ 件数からの費用の目安 |
| `GET` ／ `PUT /v1/library/mail` ／ `GET /v1/library/mail/estimate` ／ `POST /v1/library/mail/extend` ／ `POST /v1/library/mail/threads/start` | 資料のメールの取り込み（添付とやり取り。第44.4節・第44.18節）: 本人の様子（範囲・見た通数・入れた件数・Gmail を読めなかった理由・`gmail` は許可があるか。`threads` はやり取りの範囲・見た数・資料にした数と、費用の確かめを待っているか `waiting`）／ 入れる・切る（`enabled`。許可が無ければ 409）／ 添付のあるメールとやり取りのおおよその数と費用の目安（`which`: `start`・`extend`。合わせて 500 件を超えると `confirm`）／ さらに 1 年さかのぼる（見終えた後だけ。途中なら 409）／ 前から添付を集めていた人が、費用の目安を確かめて過去のやり取りを入れ始める。**本人だけが入れられる**。`GET /v1/library/:id` は、やり取りの資料に `thread`（相手・期間・通数）を返す。やり取りの資料は共有できない（`PUT /v1/library/:id/share` は 409） |
| `PUT /v1/library/:id/share` ／ `POST /v1/library/:id/knowledge` ／ `GET /v1/library/groups` ／ `GET /v1/library/graph` ／ `GET /v1/library/:id/graph` | 資料の社内の共有とつながり（第44.8節・第44.17節）: 共有の範囲を変える（`scope`: `self`・`group`・`company`、`groupIds`、`again`。グループは会社のドメインの人だけ。機微なものは 409 で `held`。共有した先の人数 `people` を返す）／ 会社の知識にする（持ち主だけ）／ 選べるグループ ／ つながりの画面（本人の資料の、絞り込んだ範囲の新しい順に 2,000 件まで。2 件以上に付いたタグの点〈`kind: tag`〉と、タグと資料を結ぶ線〈`hub: true`〉を含む。`q` は絞り込まず `matched` で返す）／ ローカルグラフ（その資料のまわり 2 歩先まで。本人の資料だけ）。`GET /v1/library/:id` は持ち主に関連する資料（`related`）を返す。目録（OKF）の書き出しは常に行い、入り切りの口は無い。**共有・会社の知識は持ち主だけ**。共有された人は `GET /v1/library` と `GET /v1/library/:id` で見るだけ（`mine: false`・`ownerName`） |
| `GET /v1/library/drive-picker` ／ `POST /v1/library/from-drive` ／ `GET` ／ `PATCH` ／ `DELETE /v1/library/:id` ／ `POST /v1/library/:id/reread` ／ `POST /v1/library/:id/opened` | Google のファイル選びの材料 ／ 選んだファイルを載せる（`fileId`。動かさない）／ 1 件（入口の記録つき）／ 題名・種類・取引先・タグ（`tags`。並びか「、」で区切った文字）・日付を直す ／ 削除（M2Office が置いたファイルはごみ箱へ）／ もう一度読む ／ 「開く」で実際の資料を開いた（確かめた記録 `viewedAt`。本人の資料でなければ `recorded: false`。第44.16.1節）。**どの口も本人の資料だけ**（管理者にも見せない） |
| `GET /v1/reception` ／ `GET` ／ `POST /v1/reception/visits` ／ `PATCH` ／ `DELETE /v1/reception/visits/:id` ／ `GET /v1/reception/visits/:id/invite` ／ `GET /v1/reception/visits/:id/qr.svg` | AI の受付（仕様書 第56章）: 本人が受付の担当か・設定・選べる社内の人／期間の来訪の予定（`from`・`to`。既定は今日。本人が相手か入れた予定、受付の担当は全員分）／予定を入れる・直す・削除する（カレンダーから作った予定は取り消しの印を付けて残す）／QR のアドレスと受付の番号／QR の画像 |
| `POST` ／ `GET /v1/reception/checkins` ／ `GET /v1/reception/checkins/:id` ／ `POST /v1/reception/checkins/:id/respond` ／ `PUT /v1/reception/settings` | 来たことを知らせる（`visitId`、または約束の無い来訪の来訪者と `hostUserIds`。分からなければ代わりの人へ）／来訪の記録（`q`・`from`・`to`・`limit`・`offset`、`inside=1` はいま社内にいるお客様だけ。受付の会話は載せない）／1 件（受付の会話を含む。知らせを受けた人は利用範囲の外でも開ける）／返事（`kind`: coming・wait・room・proxy・decline、`minutes`・`note`）／代わりの人・案内・記録を残す日数・受付係の人物（`persona`。用意した人物か、会社の絵の `image`（絵を登録しているときだけ））・声（`voice`）・話し方（`speakingStyle`）・1 日の声の受付の回数（`dailyVoiceLimit`。0〜1,000）・はじめの言葉（`language`: ja・en・zh・ko）・帰るときも受け付けるか（`farewell`）（管理者と代わりの人） |
| `GET /v1/reception/checkins/export.csv` ／ `GET /v1/reception/summary` ／ `PUT /v1/reception/checkins/:id/left` ／ `GET /v1/reception/notice.pdf` | 来訪の記録の CSV（絞り込みは一覧と同じ。10 万件まで。監査ログ `reception.export` に件数だけ）／来訪の数の振り返り（`month`: YYYY-MM。無ければいちばん新しい月）／お客様が帰った時刻を残す・取り消す（`left`。来た日のうちだけ。過ぎたら 409）／入口に貼る掲示の PDF（管理者と代わりの人）。仕様書 第56.30節 |
| `GET・PUT・DELETE /v1/reception/image` | 会社が用意した受付係の絵（仕様書 第56.31.2節）: 読む（受付を使える人）／登録する・替える（本文は PNG か JPEG の中身。8 MB まで。権利と同意を確かめた `?confirmed=1` が要る。登録すると受付係になる）／削除する（管理者と代わりの人。監査ログ `reception.image`・`reception.image_delete`） |
| `POST /v1/reception/voice-test` | 受付係の声を試す（仕様書 第56.10節。管理者と代わりの人）。本文の `voice`・`speakingStyle`・`persona`（保存の前でもよい）で迎えの言葉を話させ、`POST /v1/me/voice-test` と同じ形で返す。保存しない |
| `GET` ／ `POST /v1/reception/devices` ／ `PATCH` ／ `DELETE /v1/reception/devices/:id` ／ `GET /v1/reception/devices/kiosk-qr.svg` | 受付の端末（第56.4節。管理者と代わりの人）: 一覧（名前・接続中か）／番号（`code`）と名前（`name`）で登録（5 台まで。監査ログ `reception.device_add`）／名前（`name`）か役割（`role`: `visitor`・`attendance`・`both`。人事が社員証の打刻を許していなければ 409。監査ログ `reception.device_role`）を変える／削除（鍵はその場で効かなくなる。監査ログ `reception.device_remove`）／端末で開く受付のページの QR。一覧は `badgeAllowed`（出退勤にも使えるか）を添える |
| `POST /v1/reception-kiosk/pairings` ／ `GET /v1/reception-kiosk/pairings/qr.svg` ／ `POST /v1/reception-kiosk/pairings/poll` ／ `GET /v1/reception-kiosk/state` ／ `GET /v1/reception-kiosk/logo` ／ `GET /v1/reception-kiosk/persona-image` ／ `POST /v1/reception-kiosk/heartbeat` ／ `POST /v1/reception-kiosk/pass` ／ `POST /v1/reception-kiosk/call` ／ `GET /v1/reception-kiosk/checkins/:id` | **ログインなし**。受付の端末（第56.4節・第56.6節・第56.7節）。会社はアドレス、端末は端末の鍵（`Authorization: Bearer`）で決まる。登録の番号（同じ接続元から 1 時間に 20 回）・登録の QR（`/reception/settings?pair=番号`）・登録されたか（鍵を 1 度だけ返す）／端末の名前・会社の名前（正式名称を先に）・ロゴの印（`logo`。無ければ null）・止まったときの案内・内線の番号（`extension`）・はじめの言葉（`language`）・帰るときも受け付けるか（`farewell`）・声の受付が使えるか・受付係の人物・会社の絵の印（`image`。無ければ null）・会社の見た目の色／会社のロゴ（PNG・JPEG。無ければ 404）／会社が用意した受付係の絵（同じ）／生きている知らせ／カメラが読んだ QR で受け付ける（帰るときの受付なら 200 で `left: true`。「お帰りの方」を押した後は本文に `leaving: true`。違う QR か番号が 1 分に 10 回を超えたら 10 分止めて 429）／「担当者を呼ぶ」（代わりの人へ）／この端末の受付の返事（相手の呼び名・結果・返事の文だけ）。受付を切った会社は 404。`/state` は端末の役割（`role`）も返し、出退勤だけの端末は `/pass` と声の受付を断る |
| `POST /v1/reception-kiosk/badge` ／ `POST /v1/reception-kiosk/badge/cancel` ／ `GET /v1/reception-kiosk/badge/voices/:key` | **ログインなし**。社員証の QR での打刻（仕様書 第56.27節）。QR の中身（`text`）と、会社が求めるときは 4 桁の番号（`pin`）で打刻し、呼び名（`name`。台帳の呼び名を書いたとおりに。無ければ「〇〇さん」）・打刻の種類と時刻・その日の一声の文（`line`）・続けて流す声の鍵（`voices`。名前の声と一声の声。第56.28節）だけを返す（10 分のうちに続けて見せたら打たずに `repeat`、番号が要れば `pin`）。知らない社員証は来訪の QR と同じく試しすぎに数える ／ 打った端末から 30 秒のうちの取り消し ／ 受付係の声（WAV） |
| `GET /v1/reception-invite/:token` ／ `GET /v1/reception-invite/:token/qr.svg` | 来訪者が QR のアドレス（`/r/{印}`）を開いたページの中身（ログインなし。来訪の日時・来訪者の呼び方・会社の名前だけ。効かない印は 404）と QR の画像。記録の道では印を伏せる |
| `GET /v1/expenses` ／ `PUT /v1/expenses/settings` | 経費の精算（仕様書 第57章）: 費目・本人が経費の担当か・代わりに入れられる人・次の締め日・本人の定期の区間・スキャナ保存を使っているか（設定・利用者の一覧・規程から読み取った決まり・次の給与は、担当と管理者だけに返す）／ 設定（担当と、スキャナ保存を使うか（`scan: { enabled, marks }`）は管理者だけが変えられる） |
| `GET /v1/expenses/scan/rules.docx` | スキャナ保存の社内の規程のひな形（Word。担当と管理者だけ。第57.9.1節） |
| `PUT /v1/expenses/passes` ／ `POST /v1/expenses/rules/refresh` | 本人の定期の区間を入れ替える（3 つまで。間の駅が空なら AI が並べる）／ 社内規程から経費の決まりを読み直す（担当と管理者だけ） |
| `GET` ／ `POST /v1/expenses/items` ／ `PATCH` ／ `DELETE /v1/expenses/items/:id` ／ `GET …/:id/history` ／ `POST /v1/expenses/submit` | 自分が立て替えたか入れた経費の一覧（100 件ずつ）／ 入れる ／ 直す ／ 削除（一度でも出したものは取り下げ）／ 操作の記録（担当だけ）／ まとめて出す（出せなかったものは理由を返す。`matched` は紙と見比べたか。スキャナ保存を使う会社では `paper` に、領収書ごとに紙を捨ててよいかを返す） |
| `POST /v1/expenses/receipts` ／ `GET /v1/expenses/receipts/:id` | 領収書の中身をそのまま送る（10 MB まで。`item` を省くと新しい下書き）。AI が読み、読めなくても画像を残す ／ 画像か PDF |
| `POST /v1/expenses/fare` | 区間の片道の運賃（契約したサービス → 会社の覚え → AI の目安。分からなければ `oneWay: null`。推測しない）と、Google マップのリンク。`mode: 'car'` なら、前に確定した同じ区間の距離（`distanceKm`） |
| `GET /v1/expenses/outside` ／ `POST …/:id/allow` ／ `DELETE …/:id` | アカウントの無い人の一覧 ／ 本人の入力を許す（1 回だけ使える QR の SVG）／ 取り消す |
| `GET /v1/expenses/review` ／ `POST /v1/expenses/review/confirm` ／ `return` ／ `unconfirm` ／ `paid` ／ `POST /v1/expenses/export` | 経費の担当だけ。探す（`payroll`: 次の給与の言葉と、給与で返す経費の ID）／ 確定（人だけ。自分の分は断る）／ 差し戻す（理由が要る）／ 確定を取り消す ／ 精算済みにする ／ 会計への書き出し（`format`: yayoi・moneyforward・csv・xlsx・zip・totals・archive（撮り直しの前と取り下げを含む、画像と記録の持ち出し。期間は入れた日）） |
| `POST /v1/expense-entry/register` ／ `GET /v1/expense-entry` ／ `/items`・`/submit`・`/receipts`・`/fare`・`/passes`・`/leave` | **ログインなし**。アカウントの無い人のスマホのページ（`/expense-entry`。第57.3.1節）。QR の印を 1 回だけ鍵に替え、スクリプトから読めないクッキーに置く。見えるのは登録のあとに入った自分の経費だけ。書き込みには `x-m2o-expense` の見出しが要る |
| `GET /v1/accounting` ／ `PUT /v1/accounting/settings` ／ `payroll` ／ `accounts` ／ `POST /v1/accounting/sync` | 会計（仕様書 第58章。経理の担当と、担当が許した人だけ）: できること・科目・口座・次に締める月 ／ 設定（担当でない管理者は担当だけを替えられる。個人事業は `sole`（青色か白色か・届け出た専従者給与）も）／ 給与の合計をつなぐ（人事の担当だけ。`confirmed` が無ければ確かめる文を返す）／ 科目 ／ 請求書・経費・給与を今すぐ取り込む |
| `POST /v1/accounting/accounts/read` ／ `plan` ／ `GET` ／ `PUT` ／ `DELETE …/accounts/import` | 科目の一覧の読み込み（仕様書 第58.24節。担当だけ。秘書と業務からは呼べない）: ファイルをそのまま送って読む（まだ何も変えない）／ 読んだものを会社の科目と合わせた案 ／ 元に戻せるか ／ まとめて入れる ／ 1 回だけ元に戻す |
| `GET` ／ `PUT /v1/accounting/opening` ／ `POST …/opening/read` ／ `POST /v1/accounting/prior` ／ `…/prior/undo` ／ `PUT /v1/accounting/banks` ／ `POST …/banks/:id/statement` | 始めの残高（読む・入れる・決算書か試算表から読み取る）／ 前の年の決算書から、固定資産・始めの残高・月ごとの売上を入れる・元に戻す（個人事業。申告書のページは読まない。経理の担当だけ）／ 口座とカード ／ 明細の CSV か Excel をそのまま送る（5 MB まで。同じ行は 1 度だけ入る） |
| `GET` ／ `POST /v1/accounting/entries` ／ `GET` ／ `PATCH` ／ `DELETE …/entries/:id` ／ `POST …/entries/draft` ／ `POST …/entries/review` ／ `GET …/open-items` ／ `GET …/rules` ／ `DELETE …/rules/:id` | 仕訳: 探す・手で入れる・1 件と記録・直す・取り消す（わけが要る）・言葉から伝票の下書きを作る（`text`。帳簿には入れない）・見たことにする ／ 入金とつなげる請求書 ／ 会社の覚え。締めた月のものは変えられない |
| `GET` ／ `POST /v1/accounting/vouchers` ／ `GET …/:id` ／ `POST …/:id/entry` ／ `attach` | 受け取った請求書と領収書: 仕訳の無いもの・画像か PDF をそのまま送る（10 MB まで）・画像・読めなかった項目を入れて仕訳にする・仕訳に付ける |
| `GET /v1/accounting/checks` ／ `POST …/close` ／ `reopen` ／ `lock` | 締める前の点検 ／ 月を締める ／ 最後に締めた月を開け直す（わけが要る）／ 年度を閉じる。担当だけ。秘書と業務からは呼べない |
| `GET` ／ `PUT` ／ `POST /v1/accounting/closing` | 決算（仕様書 第58.18節。担当だけ。秘書と業務からは呼べない）: 年度の 9 つの項目の様子（`year` は年度の終わりの月）／ 会社の答えを残す（`answers`。仕訳は入らない）／ 項目を進める（`kind` と `action`: post・none・confirm・undo） |
| `GET` ／ `PUT /v1/accounting/return` ／ `PUT …/filer` ／ `POST …/return/filed` ／ `POST …/return/file` | 消費税の申告（仕様書 第58.19節。担当だけ。秘書と業務からは呼べない）: 欄ごとの額・残っていること・期限（`year` は年度の終わりの月）／ 会社の答えを残す（`answers`）／ 申告書に書く会社の情報（`filer`）／ 出した日を残す（`on`。`null` で取り消す）／ ファイルを作る（`format`: xtx（e-Tax に読み込む。署名なし）・pdf（控え））。どこにも送らない |
| `GET` ／ `PUT /v1/accounting/return/corporate` ／ `POST …/return/corporate/filed` ／ `file` | 法人税・地方法人税・防衛特別法人税の申告（仕様書 第58.19.3節。担当だけ）。形は消費税と同じで、`format` に csv（決算書）がある。`PUT` の `answers` は、内訳明細書を `detail`（`table`・`rows`・`added`）で、概況説明書を `overview`（`values`・`months`・`checked`）で受け取る。会社の情報は `…/filer` を共に使う |
| `GET /v1/accounting/cash` ／ `POST …/cash/try` ／ `POST`・`DELETE …/cash/plans` ／ `PUT …/cash/line` | お金の予定（仕様書 第58.31.3節。担当と、見ることを許された人）: 日ごとの手元のお金・いちばん少ない日・月ごとの中身・借入（`months` は 12 まで）／ 残さずに計算する（`text`、または `plans` と `late`）／ 予定を足す・削除する ／ 知らせる境目（`amount`。`null` で元に戻す） |
| `POST /v1/accounting/loans` ／ `GET`・`DELETE …/:id` | 借入の返済の予定表（仕様書 第58.31.8節。担当だけ）: 画像か PDF をそのまま送る（10 MB まで。元金の合計が合わなければ入れず、`loan: null` と読んだ結果を返す）／ 書類 ／ 削除 |
| `GET /v1/accounting/late` ／ `POST …/late/mail` | 遅れている入金（仕様書 第58.31.9節。担当だけ）: 相手ごとの額・遅れた日数・様子 ／ 入金をたずねるメールを書く業務を始める（`key`。送るのは承認の後。書けない相手なら始めずに、わけを返す） |
| `GET`・`POST /v1/accounting/repeats` ／ `DELETE …/:id` | 毎月の仕訳（仕様書 第58.31.8節。担当だけ）: 一覧 ／ 足す（`debit`・`credit`・`amount` か `total`・`from`・`to`・`day`・`party`・`memo`）／ やめる（入った仕訳は残る） |
| `GET`・`POST /v1/accounting/units` ／ `PUT`・`DELETE …/:id` ／ `DELETE …/unit-rules?key=` | 部門（仕様書 第58.31.6節。担当だけ）: 一覧と覚え ／ 足す・直す（`name`・`departments`・`bankIds`）・やめる ／ 覚えの削除 |
| `GET /v1/accounting/unit-result` ／ `unit-loose` ／ `PUT …/entries/:id/unit` | 部門ごとの損益（`from`・`to`。帳簿を見られる人。部門を使っていなければ `null`） ／ 部門の決まっていない仕訳 ／ 仕訳に部門を付ける（`shares` か `rows`。締めた月でもよい。担当だけ） |
| `GET`・`POST /v1/accounting/rentals` ／ `PUT`・`DELETE …/:id` ／ `POST …/rentals/contract` ／ `DELETE …/rental-rules?key=` ／ `PUT …/entries/:id/rental` | 不動産（仕様書 第61.22.5節。個人事業会計の担当だけ）: 物件の一覧と `year` の年の収支・家賃の足りない人・決まっていない仕訳 ／ 足す・直す（`name`・`kind`・`address`・`count`・`leases`・`assetIds`・`loan`）・削除（仕訳に使っていれば「貸すのをやめた」にする） ／ 賃貸借契約書の読み取り ／ 相手の覚えの削除 ／ 仕訳 1 つの分け（`target`・`leaseId`・`pct`・`remember`） |
| `GET /v1/accounting/budget` ／ `POST`・`DELETE …/budget/draft` ／ `POST …/budget/say` ／ `DELETE …/budget/changes/:id` ／ `POST …/budget/decide` | 予算（仕様書 第58.31.5節。帳簿を見られる人）: 予算と実績の差と着地 ／ 下書きを作る・削除 ／ 言葉で直す（`text`） ／ 直しを 1 つ取り消す ／ 決める |
| `GET`・`PUT /v1/accounting/bank-docs` ／ `POST …/bank-docs/draft` ／ `POST …/bank-docs/file` | 銀行に出す資料（仕様書 第58.31.10節。帳簿を見られる人）: 資料の中身と会社の説明 ／ 説明を直す ／ 言葉（`request`）から下書きする ／ PDF か Excel（`format`）を返す。**銀行には送らない** |
| `GET`・`POST /v1/accounting/moves` ／ `DELETE …/moves/:id` | 選んだ打ち手（同）: 見込みと実際の比べと、いま選べる打ち手 ／ 今月の読みから選ぶ（`title`・`start`） ／ 削除 |
| `GET /v1/accounting/breakdown` | 科目の内訳（仕様書 第58.31.7節。担当だけ）: `account`（科目の ID か `banks`）・`from`・`to`。合計は試算表のその科目と同じ |
| `GET`・`PUT`・`DELETE /v1/accounting/party-names` ／ `GET`・`PUT …/opening-parts` ／ `POST …/opening-parts/read` | 相手の名前のまとめ（`from`・`to`。元に戻すときは `key`）／ 始めの残高の、相手ごとの内訳 ／ ほかの会計ソフトの補助科目の残高の表を読む（ファイルをそのまま送る。まだ入れない）（第58.31.7節。担当だけ） |
| `GET` ／ `PUT /v1/accounting/outlook` ／ `POST …/outlook/draft` | 年度の見込みと特例の比べ（仕様書 第58.21節。担当と、見ることを許された人）: 見込み・特例ごとの効き目・予定（`year` は年度の終わりの月）。顧客管理も使える人には、商談の見込み `deals` を添える（計算には入れない）／ 予定・選んだ特例・条件への答えを残す（`answers`）／ 言葉から予定の案を作る（`text`。残さない）。個人事業会計では、売上・利益・消費税だけを返す |
| `GET` ／ `PUT /v1/accounting/deadlines` ／ `POST …/deadlines/unwatch` | 届出と申告の期限（仕様書 第58.23節・第61.12節。個人事業の所得税の分は、確定申告を見られる人にだけ返し、その人だけが「出した」を残せる）: 1 年分の一覧・前の年度の税額・答えの要ること（見るだけの人には、経営の判断が要るものだけ）／ 出した・今年は出さない・取り消す・総会の日・前の年度の税額（`key` と `action`。担当だけ）／ 税の質問で入った見張りを外す（`key`） |
| `PUT /v1/accounting/assets` ／ `DELETE …/assets/:id` ／ `POST …/assets/options` ／ `kind` | 固定資産の台帳: 入れる・直す ／ 外す ／ 選べる処理と、その年度に費用になる額（台帳には入れない）／ 買った物の種類を AI に選ばせる（`entryId` か `text`） |
| `GET /v1/accounting/results` ／ `statements` ／ `trial` ／ `ledger` ／ `POST …/export` | 月の推移 ／ 決算書（`from`・`to` の月。貸借対照表・損益計算書・株主資本等変動計算書・キャッシュフロー計算書）／ 試算表 ／ 元帳（担当だけ）／ 帳簿の書き出し（`format`: statements・closing（決算の書類）・minutes（株主総会の議事録の下書き）・zip・yayoi・moneyforward・xlsx・pdf・archive。担当だけ） |
| `GET` ／ `PUT /v1/accounting/shares` ／ `DELETE …/shares/:id` | 家事按分（個人事業会計。仕様書 第61.7節。見るのは担当と許された人、決めるのは担当だけ）: 一覧 ／ 決める（`accountId`・`label`・`basis` と、`business` と `total` か `businessPct`。同じ科目・相手・年なら置き換える）／ やめる。法人の会社では断る |
| `GET /v1/accounting/sole/checks` | 個人事業の確かめの一覧（仕様書 第61.7〜61.9節。経理の担当だけ。`?year=`）: 按分の要りそうな支払い・按分の確かめ直し・報酬から引かれた源泉所得税・払う側の源泉徴収・専従者給与の上限。法人の会社では断る |
| `GET` ／ `PUT /v1/accounting/sole/statement` ／ `POST …/statement/file` | 個人事業の決算書（第61.10節。経理の担当だけ）: 青色申告決算書か収支内訳書を帳簿から計算する（`?year=`）／ 年ごとの答え（本文 `{ year, answers: { etax?, goodBooks?, notes? } }`）／ 欄の値の CSV か控えの PDF（本文 `{ year, format }`。`format` は `csv`（既定）か `pdf`） |
| `GET` ／ `PUT /v1/accounting/income` ／ `PUT …/income/filer` ／ `owner` ／ `allowed` ／ `filed` ／ `POST …/income/proofs`（本文は書類の写真か PDF。`?year=`。読んで答えに入れる。ファイルは残さない）／ `POST …/income/prior`（本文は前の年の申告書か決算書。e-Tax のデータ・PDF・写真。`?year=` は申告する年。空いている答えと帳簿に入れ、`read.undo` を返す）／ `POST …/income/prior/undo`（本文はその `undo`。まとめて元に戻す）／ `POST …/income/file` | 個人事業主の所得税の確定申告（第61.11節・第61.13節。**事業主本人と、本人が許した人だけ**。会社の管理者と経理の担当でも、許されなければ断る。秘書と業務からは呼べない）: 申告書の欄と足りない答え（`?year=`。事業主が決まっていないか見られなければ `{ closed }`）／ 答え（本文 `{ year, answers }`）／ 申告書に書く情報 ／ 事業主を決める（`{ userId }`。決まるまでは管理者、その後は本人だけ）／ 見せる人（`{ userIds }`。本人だけ）／ 出した日（`{ year, on }`）／ ファイルを作る（`{ year, format }`。`format` は xtx（e-Tax に読み込む。署名なし。答えがそろってから）・pdf（控え）・csv） |
| `GET /v1/accounting/income/outlook/company` | 個人事業のままと、法人にしたときの比べ（仕様書 第61.22.8節。**事業主本人と、本人が許した人だけ**。`?year=`）: 税・社会保険料・手元のお金、利益ごとの線と分かれ目、変わること、計算に入っていないもの。前提は `PUT …/income/outlook` の `answers.company` に残す |
| `GET`・`PUT /v1/accounting/income/outlook` ／ `POST …/income/outlook/insurance` ／ `POST …/income/question` | 個人事業主の税の見込み（仕様書 第61.22.6節・第61.22.7節。**事業主本人と、本人が許した人だけ**）: 所得税・住民税・個人事業税・国民健康保険と手元のお金・手の比べ・納める日と額（`?year=`）／ 業種・生活費・選んだ手・条件への答えを残す（`{ year, answers }`）／ 国民健康保険の納付通知書を読む（本文は写真か PDF。残さない）／ 所得税の質問（`{ question, told }`。続きの答えは `told` にすべて入れて送る。残さない） |
| `GET /v1/accounting/advice` ／ `POST …/consult` ／ `what-if` ／ `GET …/tax` ／ `GET` ／ `POST …/notes` ／ `DELETE …/notes/:id` | 経営の相談: 月の読み（`fresh=1` で作り直す）／ 相談（`question`。税の質問なら `tax` に、結論・選べる処理・根拠のページか、聞き返す質問を返す。続きは `id` と `answers`、仕訳から聞くときは `entryId`）／ これまでの税の質問 ／ もしも（`question` か `params`）／ 会社の事情 |
| `GET /v1/crm` ／ `PUT /v1/crm/consent` ／ `POST /v1/crm/sync` | 顧客管理（仕様書 第60章。使える人だけ。ほかは 403）: 本人のメールと予定の答え・段階の並び・利用者 ／ 答える（`no` と `forget` で、これまでの分を消す）／ 記録の元から束ね直す（会社ごとに 1 分に 1 回まで） |
| `GET /v1/crm/accounts` ／ `GET` ／ `PATCH /v1/crm/accounts/:id` ／ `POST …/:id/merge` ／ `POST …/:id/separate` ／ `POST …/:id/followups` | お客様の一覧（今動くべき順。名前・状態・担当で絞る）／ 1 件（まとめ・出来事・商談・フォロー・まとめた先・商談に結んだプロジェクトの進み具合 `projects`）／ 名前・状態・担当を直す ／ 同じ会社にまとめる ／ 別の会社に戻す ／ フォローを足す |
| `GET` ／ `PUT /v1/crm/accounts/:id/audience` | お客様を見せる人（第60.18.2節。主な担当と管理者だけ）: 選べるグループと、元の業務では見える記録の数 ／ 決める（本文 `{ audience: { groups, users } }`。`null` で会社で共有）。見せる人に入っていない管理者には、一覧と 1 件で名前と見せる人だけを返す（`restricted: true`）。見られない商談を除いたとき、`/v1/crm/deals` は `partial: true` |
| `POST /v1/crm/accounts` ／ `POST …/:id/write` ／ `POST …/:id/events` ／ `POST …/:id/deals` | 手で入れる（第60.10節）: お客様を足す（同じ名前のお客様がいれば `existed: true` でそれを返す）／「書く」欄の一言を AI が出来事・商談・次にやることに振り分ける（AI が使えなければメモとして残し `read: false`）／ 出来事を足す（`visited`・`call`・`meeting`・`talk`・`memo`、日付と一言）／ 商談を足す（題名・見込みの額・時期・確度） |
| `GET /v1/crm/deals` ／ `PATCH /v1/crm/deals/:id` | 商談（段階ごと・担当ごとの数と見込みの額。結んだプロジェクトの進み具合 `projects` は、プロジェクト管理を使えて見られるものだけ）／ 段階・額・時期・確度・結びを直す |
| `GET /v1/crm/followups` ／ `POST …/:id/done` ／ `POST …/:id/owner` ／ `POST …/:id/mail` | フォロー（`all=1` で全員の分）／ 済んだ・要らない ／ 担当を替える（本文 `{ ownerId }`。省けば自分。第60.18.8節）／ 業務「フォローのメール」を始める（下書き → 承認 → 送る。動いているものがあればそれを返す） |
| `GET /v1/crm/outreach?source=&id=` | まとめてのメール（`bulk`）とお知らせ（`announcement`）の効果（第60.19.4節）。新しい順に 100 件まで。`id` を渡せば 1 つだけ。会社で見せる案内と、自分が送ったものだけを返し、見られないお客様の分は除いて `partial` で知らせる |
| `GET /v1/crm/surveys/:id` ／ `PUT …/:id/recipients/:rid` | 承認を待つ、満足度を聞くメールの送る相手（第60.19.5節。承認する本人だけ。ほかの人と、送り始めた後は 404）／ 1 人を外す・戻す（本文 `{ removed }`）。`:id` は `GET /v1/approvals` の `surveyBatchId` |
| `GET /v1/crm/forecast` ／ `GET /v1/crm/reviews` ／ `GET /v1/crm/reviews/:month` | 売上の見込み（月ごと・3 か月・年度の合計と、数えた商談。見られない商談は除き `partial: true`。第60.18.3節）／ 営業の振り返りのある月 ／ 1 か月分（`YYYY-MM` か `latest`。数字と Markdown の本文。第60.18.4節） |
| `GET /v1/crm/accounts/:id/people` ／ `GET …/:id/person?of=` ／ `POST …/:id/person/file` ／ `POST …/:id/person/erase` | 本人からの求め（第60.18.10節。会社の管理者だけ。ほかは空か 404）: お客様の側の人 ／ その人の記録（迷うものの印と、残すものの数）／ 選んだもの（`{ of, keys }`）を Word に ／ 選んだものを消す（消した数と残したもの） |
| `GET /v1/crm/expired` ／ `POST /v1/crm/expired/erase` | 取引なしで 5 年たったお客様（会社の管理者だけ）／ 選んだお客様（`{ ids }`）を消す。期間を過ぎていないものは消さない |
| `GET` ／ `POST /v1/crm/imports` ／ `POST …/:id/undo` | ほかの CRM からの取り込み（第60.19.2節。会社の管理者だけ）: 一覧と結果（`lines` は結果の文）／ ファイルを受け付ける（`file` をいくつでも。CSV・Excel・ZIP。合わせて 100 MB まで。中身はワーカーが読む）／ 取り消す（30 日のうち） |
| `GET /v1/crm/export?format=` | お客様・連絡先・商談・出来事・フォローの表（`csv` は ZIP、`xlsx` は 1 つの Excel。会社の管理者だけ。第60.19.3節）。見られないため除いたお客様の数を `x-m2o-left-out` で返す |
| `GET /v1/crm/events/:id/minutes` | お客様の経緯に結んだ議事録を読む（いまも会社で共有しているものだけ。見られないお客様のものは 404。第60.18.6節） |
| `GET /v1/company-rules/read/:knowledgeId` ／ `GET …/file?doc=&format=` | 決めた会社の決まりを読む（仕様書 第63.8節。会社の全員。区画の決まりは、入っている人だけ。ほかは 404）。開いた日を残す ／ `main`（本文）か `poster`（貼り出す知らせ）を `pdf`・`docx` で受け取る |
| `GET /v1/company-rules` ／ `PUT /v1/company-rules/settings` | 管理者: 勧める決まり・下書き・決めた決まりと知らせの様子・見直すとよいこと `reviews` ／ 働いている人の数 `headcount`・残業があるか `overtime`・今は要らない `notNeeded`・10 人の知らせを閉じる `closeNearTen`・36 協定の案内を閉じる `agreement36` |
| `POST /v1/company-rules/reviews/keep` | 管理者: 見直すとよいことを「このままにする」（`key`。仕様書 第63.19.4節）。法律の変更と、本体の部品の誤りは 409 |
| `POST /v1/company-rules` ／ `GET` ／ `DELETE /v1/company-rules/:id` | 管理者: `kind`（`harassment`・`expense`・`approval`・`work-rules`・`information`）の下書きを始める（作りかけがあれば続き、決めたものがあれば直し） ／ 見る ／ やめる |
| `POST /v1/company-rules/:id/answers` ／ `DELETE …/answers/:questionId` ／ `POST …/revise` ／ `DELETE …/additions/:additionId` | 管理者: 選んだ答え（`questionId`・`answer`）か自由に書いた答え（`text`。AI が読む。読めなければ 422） ／ もう一度聞く ／ 会話で直す（`text`） ／ 会社が足した文を消す |
| `POST /v1/company-rules/:id/preset` ／ `PUT …/form` ／ `PUT …/hearing` ／ `PUT …/change` ／ `PUT …/filed` | 管理者（仕様書 第63.18節）: 人事の設定で分かっている答えを入れる（`accept` は、このままでよい問いの ID） ／ 就業規則の形（`short`・`normal`） ／ 代表の意見を聴いた日 `on` と名前 `name` ／ 不利になる直しの、だれに `who`・なぜ `why` ／ 届け出た（`filed`） |
| `POST /v1/company-rules/:id/decide` ／ `POST …/notify` ／ `GET …/file?doc=&format=` | 管理者: 会社の決まりにする（`effectiveFrom`。空欄などが残っていれば 409） ／ 従業員に知らせる（`message`。`mail` が真なら、アカウントの無い人へのメールを承認の後に送る） ／ 文書を受け取る |
| `GET /v1/projects` ／ `GET /v1/projects/list` ／ `GET /v1/projects/mine` | プロジェクト管理（仕様書 第62章。使える人だけ。ほかは 403）: 担当の候補 ／ 見られるプロジェクトの一覧（気にするべき順。`closed=1` で終わったものも）／ 自分の作業（遅れ・今日・今週・待たせている）と、期日と節目をカレンダーに入れるかの答え `calendar`（`yes`・`no`。まだ聞いていなければ `null`） |
| `PUT /v1/projects/calendar` | 自分の作業の期日と節目を、自分のカレンダーに終日の予定で入れるか（`choice` は `yes`・`no`。ほかは 400）。入れた・動かした・消した数を返す。やめると M2Office が入れた予定を消す（仕様書 第62.18.6節） |
| `POST /v1/projects` ／ `GET` ／ `PATCH` ／ `DELETE /v1/projects/:id` | `request` があれば AI がゴールから計画の案を作る（足りなければ `questions`。答えは `answers`）、無ければ名前・期日・メンバーで作る ／ 1 件（ゴール・メンバー・作業と見込み・つながり・記録・遅れ・期日に足りない営業日）／ ゴールと設定を直す ／ 削除（直す・削除は責任者だけ。ほかは 403） |
| `POST …/:id/members` ／ `DELETE …/:id/members/:userId` ／ `POST …/:id/tasks` ／ `PATCH` ／ `DELETE /v1/projects/tasks/:taskId` ／ `POST` ／ `DELETE …/:id/links` | メンバーを足す・外す（責任者だけ）／ 作業か節目を足す ／ 作業を直す（日付を入れたら人が決めたものとして、プログラムがずらさない。重なりは `conflicts`）／ 削除 ／ つながりを足す（輪になるなら 400）・外す |
| `PATCH /v1/projects/:id` の `weeklyOff`・`chatSpace` | 週の報告を止める（`true`）・送る（`false`）、週の報告も流す Chat のスペース（名前かリンク。空でやめる。流すのは毎回、責任者の承認の後）。どちらも責任者だけ |
| `POST /v1/projects/tasks/:taskId/refs` ／ `DELETE /v1/projects/:id/refs/:refId` | 作業に結ぶ（`url` に M2Office の画面の URL か場所、または Google のファイルの URL。`title` は呼び名。会社で共有の業務の画面だけで、人事・会員・メール・意思決定支援は 400）／ 外す（どちらもメンバーだけ） |
| `POST /v1/projects/:id/partners` ／ `PATCH` ／ `DELETE /v1/projects/partners/:partnerId` ／ `POST /v1/projects/:id/partners/:partnerId/ask` | 協力者（社外の人と、アカウントの無い社内の人。第62.19節）を足す（`name`・`company`・`email`・`contactId`。会社の名前が無ければ人事の台帳、あれば会社の名刺に当たれば結ぶ。M2Office を使っている人は 400 と `userId`）／ 直す（名前・会社・メールアドレス・窓口）／ 外す（担当だった作業は担当が空になる。どれもメンバーだけ）／ 問い合わせのメールの下書きの業務を始める（窓口か責任者。送るのは承認の後。1 人に 1 日 1 通）。作業の担当は `POST …/:id/tasks` と `PATCH /v1/projects/tasks/:taskId` の `partnerId` |
| `POST /v1/projects/import` | ほかの道具の表（CSV・Excel。`multipart/form-data` の `file`、5 MB まで）を取り込む。`projectId` があればそこに足し（同じ題名は足さない）、無ければ新しいプロジェクトにする。作った数・読めなかった行 `skipped`・当たらなかった名前 `unknownPeople` を返す（第62.19.4節） |
| `GET /v1/projects/:id/export.csv` | 作業の表を CSV（BOM 付きの UTF-8。週の列を除く）で返す。見られなければ 404（第62.19.5節） |
| `POST /v1/projects/:id/write` ／ `POST /v1/projects/write` | 「書く」欄の一言を AI が作業の状態・残り・待っている理由・担当・期日に振り分ける（プロジェクトを決めなければ自分がメンバーのものから。プロジェクトの期日は責任者でなければ `refused`）。休む・抜けると書けば、その間の作業と引き継ぐ相手の案を責任者に知らせ、`handover` で返す |
| `GET` ／ `POST /v1/media` ／ `GET` ／ `PATCH` ／ `DELETE /v1/media/:id` | 画像と動画の作成（仕様書 第64章）: 一覧（50 件ずつ。いまの版と、今月描いた枚数・AI の動画の秒数・上限・費用の目安つき）／ 作る（`request`・`sides`・`photoFileIds`・`kind`（`image`・`video`。無ければ頼みから）・`seconds`（15・30・60）・`from`（`kind` が `column` か `announcement` と `id`。その中身を伝える動画を作る。見られないものは 404）。動画は台本を先に返し、ワーカーが描く）／ 1 つと版と送れる画面 ／ 題名 ／ 削除（作った人と管理者） |
| `POST /v1/media/:id/revise` ／ `restore` ／ `signage`、`PATCH /v1/media/:id/text` | 画像か動画を会話で直す（`instruction`・`photoFileId`）／ 前の版に戻す（`versionId`）／ サイネージに送る（`screenIds`・`replace`。空なら素材に登録するだけ。送れなかった画面は `problems`）／ 字を直す |
| `PATCH /v1/media/:id/script` | 動画の台本を直す（`scenes`・`voice`・`beat`・`track`・`energy`・`seconds`）。新しい版にして、変わった場面の絵と声だけを作り直す |
| `GET /v1/media/:id/versions/:vid/solid` ／ `POST …/solid/:side/:index` ／ `POST …/polish` | 立体の文字の本格版: 描く材料（動き・色・字の輪郭。向きごとに `works`）／ 1 場面の映像を預かる（MP4 をそのまま本文で。80 MB まで。大きさ・長さ・コマの数を確かめる）／ 差し替えた版を作る（`clips`: 向き → 場面の番号 → 部品の ID） |
| `GET /v1/media/:id/versions/:vid/:side` | 版の画像（PNG）か動画（MP4。`Range` に応じる。`side` は `landscape`・`portrait`。`small=1` で一覧の小さな画像、`download=1` で保存） |
| `PUT /v1/admin/extensions/media-studio/settings` | 管理者: AI が描く絵の月の上限（`monthlyImages`。0〜3000）と AI の動画の秒数の上限（`monthlyVideoSeconds`。0〜6000。コラムの動画を含む）。渡したものだけを変える |
| `GET` ／ `POST /v1/print-designs` ／ `GET` ／ `PATCH` ／ `DELETE /v1/print-designs/:id` | 販促物の作成（仕様書 第41章）: 一覧（掲示の状態つき）／ 作る（`request`・`kind`・`size`・`photoFileId`。3 案）／ 1 つと版 ／ 題名・掲示の期間・置き場所 ／ 削除（作った人と管理者） |
| `POST /v1/print-designs/:id/choose` ／ `revise` ／ `remake` ／ `removed`、`PATCH /v1/print-designs/:id/copy` | 案を選ぶ・前の版に戻す（`versionId`）／ 会話で直す（`instruction`・`photoFileId`）／ 作り直す（新しい物）／ 外した ／ 文面を直す（新しい版） |
| `GET /v1/print-designs/drive-picker` | 「ドライブから」の選ぶ画面の材料（`drive.file` だけに絞ったトークン・API キー・プロジェクトの番号。見本の会社は見本の写真の一覧。第41.19.2節）。作る・直すは `driveFileId` で選んだ写真を渡す |
| `POST /v1/print-designs/:id/canva` ／ `POST /v1/print-designs/:id/canva/pull` | Canva で仕上げる（選んだ版の PDF を本人の Canva に取り込み、編集の画面の URL）／ Canva から戻す（新しい版。第41.19.3節） |
| `GET` ／ `DELETE /v1/me/canva`、`POST /v1/me/canva/connect`、`GET /v1/oauth/canva/callback` | 本人の Canva の接続（状態 ／ 切断 ／ つなぐ（PKCE）／ Canva からの戻り）。運営が設定していなければ `configured: false` |
| `GET /v1/admin/connections/recipients` | 管理者: データの渡し先（委託先）の一覧（渡し先・使い道・渡すもの・場所・契約・いま使っているか。仕様書 第16.11.3節 G-3） |
| `PUT /v1/admin/connections/google/picker` | 管理者: ドライブの写真を選ぶ画面（Google Picker）の API キー（空なら消す） |
| `GET・DELETE /v1/admin/connections/google/login-audit` ／ `POST …/connect` | 管理者: Google Workspace のログインの記録の担当の許可（不正の兆しの見張りの段 3）。状態（`state`: na・disconnected・connected、担当・読めているか `read`）／ 切断（Google の許可も取り消す）／ つなぐ（Google の認可の画面の URL。見本の会社ではすぐつなぐ）。戻りは `/v1/oauth/google/callback`（読み取りの許可と会社のドメインを確かめる。仕様書 第16.8.6節） |
| `POST /v1/deliveries` | 外部のアプリの鍵（機能 `deliveries.send`）: 配信を頼む。文の型・差し込む値・ロゴ・宛先を受け、承認の業務を始める（社内のアドレス 1 人は承認なし）。受け付けたら 202 `{ accepted: true, jobId, status }`、断るときは `{ accepted: false, reason, code }`（同じ requestId で送り直せる）。仕様書 第13.4.4節 |
| `GET /v1/deliveries/:requestId/results` ／ `GET /v1/deliveries/stops` | 外部のアプリの鍵（機能 `deliveries.send`）: 配信の結果 ／ 配信の停止を、`after`（前の答えの `next`）より後から 500 件まで渡す。結果の `done` は送り終えて 24 時間たってから |
| `GET /v1/admin/apps/:id/deliveries` | 管理者: そのアプリの配信の一覧（宛先は出さない） |
| `PUT・DELETE /v1/admin/connections/google/chat-app` | 管理者: 通知を送る会社の Chat アプリの鍵（サービスアカウントの JSON。本文 `key`）。保存の前に Google でアプリとして認証できるかを確かめる。鍵は返さない（仕様書 第6.5.5.2.1節） |
| `GET・PUT・DELETE /v1/admin/connections/slack` ／ `POST …/slack/test` | 管理者: 受付の知らせを送る会社の Slack（仕様書 第56.31.1節）。つなぎの様子（ワークスペースの名前と、使えなくなったわけ。鍵は返さない）／ボットの鍵（本文 `token`。`xoxb-…`）を Slack に確かめてから預かる／切断／押した管理者にだけ試しに 1 通送る |
| `POST・DELETE /v1/admin/connections/google/chat-app/hook` | 管理者: Chat で秘書に頼む受け口の URL を作る・消す（仕様書 第10.16.3節）。作ると `url` を返す（このときだけ。鍵はハッシュだけを持つ）。作り直すと前の URL は使えない |
| `PUT /v1/admin/connections/google/chat-app/subscription` | 管理者: Chat の出来事を取りに行く Cloud Pub/Sub の購読（本文 `subscription`。`projects/…/subscriptions/…`。空で外す）。ローカル・自社運用で、API が 5 秒ごとに取りに行く（`chat/pubsub.ts`） |
| `POST` ／ `DELETE /v1/print-designs/:id/signage`、`POST /v1/print-designs/:id/announcement` | サイネージに流す（掲示の始まりより前なら始まりから）／ 止める ／ お知らせの作成の下書きにする（第41.18節。1 つの物を返すときに `links` でつなげる先を使えるかを添える） |
| `GET /v1/print-designs/:id/thumb` ／ `GET /v1/print-designs/:id/versions/:vid/preview\|png\|pdf\|bleed` | 一覧の小さな画像 ／ 版の書き出し（案の画像・PNG・実寸の PDF・入稿用の PDF。`page` はパンフレットの面） |
| `GET /v1/competitors` | 競合の分析（仕様書 第36.18節）: 全体（自社の像・競合・動いている作業・最後の作業・地図の注意）。地図で見つけた競合の名前と Web サイトはここで引き直す。使えない会社と利用範囲の外の人には、`/v1/competitors` のどの口も 403 |
| `GET /v1/competitors/progress` | 競合の分析: 作業の進み具合だけ（動いている作業・最後の作業）。**地図（Places API）を引かない**。画面が作業の間 3 秒ごとに読み直す（第 0.541.0 版） |
| `POST /v1/competitors/discover` ／ `POST /v1/competitors/check` | 競合を探す作業（`radiusKm`・`nationwide`・`auto` で商圏を変える）／ 今すぐ見回る作業を受け付ける（202。ワーカーが行う。動いていれば `already`） |
| `POST /v1/competitors` ／ `DELETE /v1/competitors/:id` | URL か店の名前で競合を入れる（`text`。トップを読めたときだけ。社内のアドレスは 400）／ 外す（次に探しても入れない） |
| `GET /v1/competitors/:id/facts` | 1 社の事実（`self` なら自社。新しい回から。出典の URL つき） |
| `GET /v1/competitors/reports/list` ／ `POST /v1/competitors/reports` | レポート（新しい順）／ いまある事実から、その場のレポートを作る |
| `GET /v1/inquiries/faq` | よくある質問の話題（`days`。既定 90 日。2 件以上・5 つまで。誰が聞いたかは返さない。仕様書 第33.19節）。サイトのチャットの質問も数え、`count` に `inquiries`（問い合わせ）と `chat`（チャット）の内訳を添える（第51.13.1節） |
| `PUT` ／ `DELETE /v1/admin/extensions/inquiries/line` | 管理者: LINE 公式アカウントをつなぐ（`secret`・`token`。鍵を確かめて預け、受け口の URL `webhookUrl` を 1 度だけ返す。見本の会社では鍵を確かめない。ローカルの形では 409）／ 外す（受け口も止める） |
| `POST /v1/admin/extensions/inquiries/mailbox/connect` ／ `DELETE /v1/admin/extensions/inquiries/mailbox` | 管理者: 窓口のアカウントをつなぐ（Google の認可の URL。アカウントを選ばせる。見本の会社ではすぐつながる。M2Office の利用者のアカウントは断る（`?mailbox=user`）。仕様書 第33.24節）／ 外す（Google の許可も取り消す）。戻りは `/v1/oauth/google/callback` |
| `GET /v1/public/inventory/:key` ／ `:key.json` | **認証なし**。在庫の公開のページ（他のサイトの iframe に入れてよい。`frame-ancestors *`・スクリプトなし）とデータ（`Access-Control-Allow-Origin: *`）。作り直して置いた中身だけを返す。知らない鍵・止めた公開・公開を切った会社はどれも 404 |
| `GET /v1/public/inventory/:key/images/:imageId` | **認証なし**。公開している品目の画像（`?size=s` で縮小。第29.6.4節）。いまの公開の中身に入っている画像だけを返し、ほかの ID・止めた公開は 404。公開のデータ（JSON）は、画像を出す公開で `imageUrl`・`thumbnailUrl` を返す |
| `GET /v1/company/profile` | **外部のアプリの鍵**（`Authorization: Bearer m2oa_…`）。機能 `company.profile`。会社の基本情報（会社名・略称・郵便番号・所在地・電話・Web・登録番号・会計年度の開始月・営業する曜日）。経理の設定とロゴは返さない（第13.4.1節） |
| `GET /v1/inventory/catalog` | 外部のアプリの鍵。機能 `inventory.catalog`。承認した範囲の商品の一覧（`updatedSince`・`categories`・`ids`・`codes`・`barcodes`・`limit`・`cursor`）。外れた品目は `active: false`。在庫管理を切った会社は 404（第29.20.1節） |
| `POST /v1/inventory/receipts` | 外部のアプリの鍵。機能 `inventory.receipts`。入庫の通知（`received`・`cancelled`）。照らし方と照らせない行は販売の通知と同じ（第13.4.2節） |
| `POST /v1/accounts/link-requests` ／ `POST /v1/accounts/links` ／ `DELETE /v1/accounts/links/:bindingId` | 外部のアプリの鍵。機能 `accounts.link`。結び付けの依頼（本人のお知らせに確認コード。答えはアカウントの有無で変えない）／ 確定（結び付きの ID と表示名。誤りは `invalid_code`）／ 削除（第11.12節） |
| `POST /v1/knowledge/search` | 外部のアプリの鍵。機能 `knowledge.search`。結び付いた本人が見られる会社の知識だけで答える。質問と答えの文は残さない。結び付きごとに 1 分 10 回。無効な結び付きは 410 |
| `PUT /v1/knowledge/rules/:ref` ／ `POST /v1/knowledge/rules/:ref/retire` | 外部のアプリの鍵。機能 `knowledge.rules`。社内規程を文書の番号で登録・改定・廃止（版と施行日。承認した区画だけ） |
| `POST /v1/inquiries/intake` | 外部のアプリの鍵。機能 `inquiries.intake`。項目に分けた問い合わせを経路「Web のフォーム」で残す |
| `POST /v1/notices` ／ `POST /v1/notices/:id/withdraw` | 画面と同じ道を外部のアプリの鍵でも呼ぶ（機能 `notices.post`）。承認した宛先だけ。出した人は「外部のアプリ（名前）」。Chat には投稿しない |
| `GET /v1/reservations/availability` ／ `POST /v1/reservations` ／ `DELETE /v1/reservations/:id` | 外部のアプリの鍵（機能 `reservations.book`）。空き（名前と用件は返さない）／ 結び付いた本人として予約 ／ そのアプリで入れた予約の取り消し |
| `POST /v1/members/points` | 外部のアプリの鍵。機能 `members.points`。会員証の QR で来店・購入・特典・取り消し。答えはポイントの残り・ランク・増減だけ |
| `GET /v1/columns/published` ／ `GET /v1/columns/published/:id/cover.png` | 外部のアプリの鍵。機能 `columns.read`。承認済みで公開の日時を過ぎたコラム |
| `POST /v1/jobs` ／ `GET /v1/runs/:id` | 画面と同じ道を外部のアプリの鍵でも呼ぶ（機能 `jobs.run`）。結び付いた本人として承認した業務を依頼 ／ そのアプリで依頼した実行の状態と結果 |
| `POST /v1/signage/interrupts` ／ `POST /v1/signage/interrupts/:id/clear` ／ `GET /v1/signage/screens` | 画面と同じ道を外部のアプリの鍵でも呼ぶ（機能 `signage.interrupt`・`signage.status`。第13.4.3節）。承認した画面だけに、文字か登録した割り込みの素材を出す（1 分 30 回まで。いっぱいなら 429 で同じ `eventId` で送り直せる）／ そのアプリが出したものだけ消す ／ 画面の名前・接続中か・音が出せるか・待っている数だけを返す |
| `POST /v1/inventory/sales-events` | 外部のアプリの鍵。機能 `inventory.sales`。販売の通知（`ordered`・`sold`・`cancelled`・`returned`）。アプリ＋販売番号で 1 件にまとめ、`eventId` で二重に数えない（中身が違えば 409、処理の途中は 409 と `Retry-After`）。照らせない行は受け付けて残す。64 KB を超えれば 413、JSON でなければ 415。金額・お客様の情報は読まず、本文は残さない |
| `POST /v1/hooks/inventory/:key` | **認証なしの受け口**。予約のシステムの Webhook を受ける（第29.13.1節）。会社は鍵（32 文字）のハッシュから引き、ホスト名は見ない。64 KB を超えれば 413。知らない鍵・止めた受け口・引き当てを切った会社はどれも 404、予約として読めなければ 422。項目の対応は最初の予約から推論して受け口に覚える。予約した人の名前・連絡先は残さない |
| `GET /v1/memos` | 本人のメモ（`overdue`・`today`・`upcoming`・`untimed`・`closed`（7 日）と、録れるか `canRecord`。仕様書 第10.17節）。本人のメモだけ |
| `POST /v1/memos` | 打ったメモを残す（`text`）。秘書の推論が種類・知らせる時刻・期限を読み取る。201 |
| `POST /v1/memos/audio` | 声のメモ（16 kHz・モノラル・16 ビットの PCM。3 分まで）を文字にして残す。録音は置き場に残さない。録音を文字にできない会社では 400。201 |
| `POST /v1/memos/:id/(done\|cancel\|reopen\|snooze)` | 済み・やめる・戻す・あとで（`minutes`。省けば 30 分後）。ほかの人・ほかの会社のメモは 404 |
| `GET /v1/exports/options?kind=&id=` | 画面の報告の書き出し（第52章）: その報告で選べる形・前回の選び方・書き出し済みのファイル・フォルダを選べるか。報告を見られなければ 403・404 |
| `POST /v1/exports` | 報告を書き出す。本文 `{ source: { kind, id, part? }, format, destination: { kind: 'default' \| 'folder' \| 'download', folderId? }, confirmExternal? }`。ドライブなら `{ name, url, folderName, replaced, external, note? }`、ダウンロードならファイル。置き場が社外に届き `confirmExternal` が無ければ 409 と `{ external }`（第52.5節）。本文は受け取らない（報告から作る） |
| `GET /v1/exports/picker` | フォルダを選ぶ画面に渡す API キーと、`drive.file` だけに絞ったトークン（見本の接続口ではフォルダの一覧） |
| `GET /v1/extension-apps` | 本人が使える、表を持つ拡張機能と、表・項目・画面（宣言が無ければ M2Office が決めた列・絞り込み・合計）・スマホのページ（`mobile`。バーコードの項目が無い表は `null`）・使っていないので左のメニューから外しているか（`tidied`。表を読み書きすれば戻る）・予定表・かんばん・グラフ（`screen.views`）。計算の項目は式で計算した値を返し、入れられない。表が無く閉じた箱の計算だけを持つものも返す。`calcs` は計算の宣言・見本・指紋（`hash`）と状態（`state`: `unverified` 見本なし・`checking` 確かめ中・`passed`・`failed` と `failures`）で、計算の本体は返さない。`views` は箱に入れた画面の名前・読む表・操作・指紋で、HTML は返さない（第54.6.1節）。仕様書 第50.5節・第50.19.6節・第50.19.7節・第50.19.8節 |
| `GET /v1/extension-apps/:ext/calcs/:calc/frame` | 閉じた箱の計算を動かす囲いの文書（HTML）。外と通信できない見出し（`Content-Security-Policy: sandbox allow-scripts; … connect-src 'none'`）を付ける。使える人だけ（ほかは 404）。画面は `<iframe sandbox="allow-scripts">` で開く。仕様書 第50.19.8節 |
| `POST /v1/extension-apps/:ext/calcs/:calc/checks` | 画面が見本を通した結果を残す（`version`・`hash`・`passed`・`failures`）。版か指紋が今と違えば 409。同じ中身の結果がもうあれば残さない（`recorded: false`）。合わず、AI が作ったものなら AI が直す（通るまでの流れの中で 2 回まで。`revising: true`）。直せなければ作った人に知らせる。Q-396・Q-412 |
| `GET /v1/extension-apps/:ext/views/:view/frame` | 箱に入れた HTML の画面の囲いの文書。画面の HTML の前に受け渡しの部品（`window.m2o`）を足し、外と通信できない見出し（`Content-Security-Policy: sandbox allow-scripts; … connect-src 'none'; form-action 'none'`）を付ける。使える人だけ（ほかは 404）。画面は `<iframe sandbox="allow-scripts">` で開く。仕様書 第54.6.1節 |
| `GET /v1/extension-apps/:ext/views/:view/data` | 箱に入れた画面に渡す記録。宣言した表のうち、その人が見てよいものだけ（新しい順に 1 つの表で 1,000 件まで。`more` で超えたかを返す）と、項目の名前と種類。指紋（`hash`）を添える。仕様書 第54.6.1節 |
| `POST /v1/extension-apps/:ext/views/:view/actions/:action` | 箱に入れた画面から頼まれた操作（`values`・`recordId`）。宣言した操作だけを、その人の表の操作（足す・直す・削除）に直す。権限・項目の確かめ・決まり・変えた記録はそのまま通る。宣言に無い操作・直す記録の無い頼みは 400。仕様書 第54.6.1節 |
| `GET /v1/extension-apps/:ext/tables/:table/groups` | 項目（`group`）の値ごとの件数と、数の項目（`sum`）の合計。日付・日時は `by`（`day`・`month`）でまとめる（日時は日本時間）。検索（`q`）と絞り込み（`filters`）は一覧と同じ。多いものから 50 まで（残りは `rest`）。仕様書 第50.19.7節 |
| `GET /v1/extension-apps/:ext/tables/:table/places` | 地図に並べる記録（見出しと位置だけ）。場所の項目（`field`。省けば画面の地図の項目）・検索（`q`）・絞り込み（`filters`）は一覧と同じ。500 件まで（超えれば `over: true` で位置を返さない）。位置の無い記録の数は `missing`。仕様書 第50.19.9節 |
| `GET /v1/extension-apps/:ext/tables/:table/records/:id/print.pdf` | 記録の票の PDF（A4 縦）。宣言で帳票を出さない表（`print: false`）は 404。書体に無い字は見出し `x-m2o-replaced-characters`（URL の符号化）で返す。監査ログ `extension.records.print` |
| `GET /v1/extension-apps/:ext/tables/:table/print.pdf` | 一覧（`kind=list`。A4 横）かラベル（`kind=labels`。A4 に 3×7。バーコードの項目のある表だけ）の PDF。検索と絞り込みは一覧と同じ。500 件を超えれば 400 |
| `GET /v1/extension-apps/people` | 人の項目で選べる、会社の利用者（ID と名前だけ） |
| `GET /v1/extension-apps/own` | 本人が直せる、作った拡張機能と版（一般の利用者は自分が作って自分だけが使うもの、管理者はすべて） |
| `GET /v1/extension-apps/:ext/export` | 本人が直せる拡張機能をファイル（`.m2ext`）に書き出す。記録・版の記録・直した頼みは入れない。監査ログ `extension.export`。仕様書 第50.19.10節 |
| `POST /v1/extension-apps/:ext/share` | 会社の全員に出す・本人だけに戻す（`to`: `all`／`me`）。管理者だけ（それ以外は 403）。Q-393 |
| `POST /v1/extension-apps/:ext/rollback` | 前の版（`version`）の中身に戻し、新しい版を作る。データは版を上げるときと同じに扱う（第50.9節） |
| `GET /v1/extension-apps/:ext/files` | 画面で直すために、自社のクルーのいまの版のファイルを返す（文でないファイルは `text: null`）。直せる人（管理者・自分だけが使う自作のものは作った人）だけ。公式とコミュニティのクルーは 404（第54.8.2節） |
| `PUT /v1/extension-apps/:ext/files` | 画面で直したファイルを確かめ、新しい版として入れ直す。本文 `{ base, files, remove?, check? }`（`base` は開いたときの版、`files` は直したファイルと足すファイル、`remove` は消すファイル。足すパスは自由で、宣言の場所なら宣言、ほかは AI が参照する資料になる。`scripts/` の下とロールの削除は断る）。`check` なら確かめだけで、消える表・項目と値のある記録の件数を返す。開いたときの版がいまの版と違えば 409。確かめ・同意・記録の移し方は取り込みと同じ（第54.8.2節） |
| `GET /v1/extension-apps/:ext/tables/:table/records` | 記録の一覧（`q`・`filters`（JSON。項目の鍵か名前 → 値か `{from,to}`）・`sort`・`dir`・`limit`・`offset`・`sums`・`deleted=1`）。見える範囲（会社で共有・自分だけ・人の項目の人）で絞る |
| `POST /v1/extension-apps/:ext/tables/:table/records` ／ `GET`・`PATCH`・`DELETE …/records/:id` ／ `POST …/records/:id/restore` ／ `GET …/records/:id/history` | 足す・見る（参照されている記録つき）・直す・削除（30 日で消す）・戻す・変えた記録（決まりが変えたものは「決まり『{名前}』」）。値は宣言で確かめ、合わなければ 400 と `problems`。数を桁に丸めたなど値を変えて書いたときは、答えに `notes`。足す・直すのあとに変わったときの決まり（第50.6節）が動く |
| `GET /v1/extension-apps/:ext/tables/:table/scan?code=` | スマホのページ: 読んだ値（バーコード）で記録を引き、使えるボタン（番号・名前・その場で尋ねる項目）と参照している新しい記録を添える。バーコードの項目が無い表は 400。仕様書 第50.5.1節 |
| `POST /v1/extension-apps/:ext/tables/:table/records/:id/actions/:index` | スマホのページのボタンを押す（`values` はその場で尋ねた項目）。条件に合わない・相手が無ければ 400 と `problems` |
| `GET /v1/extension-apps/:ext/manifest.webmanifest` ／ `GET /v1/extension-apps/:ext/mobile-qr.svg` | ホーム画面に置くときの manifest（起動先 `/m/x/{拡張機能}`）・スマホで開く QR。使えない拡張機能は 404 |
| `POST /v1/extension-apps/:ext/tables/:table/import` ／ `GET …/export?format=csv\|xlsx` | 表計算のファイル（5 MB・5,000 行まで）から取り込む（見出しと項目を名前で当て、当たらない列は推論で当てる）・書き出す（監査ログに残す） |
| `GET /v1/notices` | 本人宛ての有効な社内のお知らせ（取り下げ・期間切れ・本人が済んだものを除く。`isNew`・`daysLeft` つき。仕様書 第10.15節） |
| `POST /v1/notices` | 社内のお知らせを出す（`title`・`body`・`link`（https だけ）・`all` か `groupIds`・`dueOn`・`until`）。会社の全員が出せる。承認は挟まない。201 |
| `POST /v1/notices/:id/withdraw` | 取り下げる（出した人と管理者だけ。ほかの人は 403、ほかの会社のものは 404） |
| `POST /v1/notices/:id/done` | 本人が済んだとする（本人の朝のブリーフに載せなくなる） |
| `GET /v1/notices/:id/progress` | 済んだ人の数（出した人と管理者だけ。ほかの人は 403）。済んでいない人の名前は締切を過ぎてから（`notDone`。それまでは `null`。仕様書 第10.15.1節） |
| `POST /v1/notices/:id/mute` | 本人への締切の前の知らせを止める（済んだとは数えない） |
| `POST /v1/schedules` | 定時実行を作る（毎日／毎平日／毎週、業務の入力）。ファイルを受け取る業務と秘書の調べものは 400、必須の入力が空なら 400（仕様書 第6.1.7節） |
| `PATCH /v1/schedules/:id` | 停止・再開、繰り返し・時刻・入力の変更。再開すると次回を今から求め直す（止めていた間の回は起動しない） |
| `POST /v1/schedules/:id/trigger` | 次の回を今にする（動作確認用） |
| `DELETE /v1/schedules/:id` | 本人の定時実行を消す。動いている実行は止めない。拡張機能の時刻の入口から作ったものは消さずに止める（`stopped: true`。仕様書 第54.5.1節） |
| `GET /v1/admin/usage` | 管理者: エージェント別の利用量 |
| `GET /v1/admin/service-report` | 管理者: 月ごとの稼働の報告（稼働率（計画停止を除く）・止まった時間・計画停止の時間・その会社に関わる障害の経過）と、いま続いている障害。`reports` は新しい月から 12 か月まで（会社を作った月まで）、`report` は今月。`?month=YYYY-MM` なら、その月の `report` だけ（仕様書 第16.11.3節 G-9） |
| `GET /v1/admin/machine` | 管理者: ローカルの形の「サーバー」の様子（版・各部の動き・ディスク・証明書・ローカル AI・バックアップ。仕様書 第8.6.7節）と全体の状態（`health`。core の `machineHealth`。第23.8.7節「全体の状態」）。クラウドの形では 404 |
| `GET /v1/admin/machine/runtime` | 管理者: 稼働環境（M2Office の版・API とワーカーの Node.js の段階とサポートの終わり・PostgreSQL・OS と CPU・メモリー・稼働の形・推論・起動の時刻。API とワーカーが 5 分ごとに置く `runtime_beats` から組み立てる。仕様書 第8.6.7.1節）。クラウドの形では 404（運営の `/v1/ops/runtime` だけ）。データベースの大きさと接続の数・上限（`database`）も返す |
| `GET /v1/admin/machine/runtime/samples?days=1\|7` | 管理者: サーバーの資源の推移（CPU の負荷・メモリー・Swap・ディスクの使っている割合 % と、受けた・送った通信の速さ Mbps。1 日は 5 分ごと、7 日は 30 分ごと。API が 5 分ごとに `runtime_samples` に置き 7 日で消す）と、直近 24 時間の通信量の合計（`net`）、業務の待ちの推移と余力の判断（`queue`。core の `capacityView`）。仕様書 第23.8.7節「機械の資源の図」「ネットワークの様子」「業務の待ちと余力」。クラウドの形では 404 |
| `POST /v1/admin/machine/backup` | 管理者: 今すぐバックアップを取る（ワーカーが次の見回りで取る。202。バックアップの置き場が無ければ 400） |
| `GET・PUT /v1/admin/machine/law-watch` | 管理者（ローカルの形だけ）: 制度の見回りの様子（前の見回り・読めなかった先・届けなかったもの）と、入り切り（本文 `on`。監査ログに残す。仕様書 第59.13節） |
| `GET /v1/admin/machine/logs` | 管理者（ローカルの形だけ。クラウドの形は 404）: システムログ（`from`・`to`・`levels`・`service`・`q`・`requestId`・`runId`・`before`・`beforeId`。新しい順に 200 件）。最初の 1 回を監査ログ `log.view` に残す（仕様書 第16.10.4節） |
| `GET /v1/admin/machine/logs/digests`・`/logs/export`・`/logs/files`・`/logs/files/:name` | 管理者（ローカルの形だけ）: 日ごとの改ざんの確かめ（7 日まで）・絞った結果の ZIP（`format=jsonl|csv`。28 日・100 万行まで）・サーバーのログのファイルの一覧とダウンロード。`log.download` に残す |
| `GET・POST /v1/admin/machine/evidence`・`GET /evidence/:id/download`・`DELETE /evidence/:id` | 管理者（ローカルの形だけ）: 証拠保全の一覧・頼む（`reason`・`days`。202）・ZIP のダウンロード・1 年を過ぎたものの削除（1 年に満たなければ 409）（仕様書 第16.10.5節） |
| `POST /v1/machine-admin/login` | ローカルの形のサーバーの管理者のログイン（`id`・`password`・`code`。認証アプリの 6 桁）。署名した Cookie `m2o_machine`（8 時間）と CSRF の印を返す。5 回の間違いで 15 分 429。会社の判定より前に置く。クラウドの形・サーバーの管理者を作っていないサーバーでは 404（仕様書 第8.6.3節） |
| `GET /v1/machine-admin/me`・`POST /v1/machine-admin/logout` | サーバーの管理者のログイン状態・ログアウト |
| `/v1/machine-admin/machine/…` | サーバーの管理者: 管理者ページの `/v1/admin/machine/…` と同じ口（様子・更新・バックアップ・システムログ・証拠保全）。状態を変える操作は CSRF の印が要る。データベースにつながらないときは `GET /machine` だけ返し、ほかは 503 |
| `GET /v1/admin/ai-usage` | 管理者: AI の利用と上限（会社の月の上限・1 人の上限・用途ごと・人ごと。仕様書 第6.6.2節）。`month`（`YYYY-MM`）で月を選ぶ（省くと今月。記録の無い月は 404）。`months` は選べる月の合計（12 か月まで）、`prev` は比べる前の月（今月を見るときは同じ日の同じ時刻まで。`untilDay`・`fromDay`）、各行の `prevJpy` は前の月の額。上限は `PUT /v1/admin/settings/aiLimits`（`monthlyJpy`・`perUserShare`）。AI の利用の上限に当たった要求は 429 |
| `GET /v1/admin/runs` | 管理者: 全利用者の実行の状態（中身は返さない）。1 年まで。`origin`（起動経路）・`status`・`agent`・`user` で絞り、`offset` で 50 件ずつ。`choices` は絞り込みの選択肢（仕様書 第6.6.8.2節） |
| `DELETE /v1/runs/:id` | 本人: 終わった実行を実行履歴から削除する。元に戻せない。動いているものは 409、本人のものでなければ 404（仕様書 第6.2.4.2節） |
| `GET /v1/admin/schedules` | 管理者: 会社の全員の定時実行（人・業務・繰り返し・次回・前回・状態）。次の回に動かないものは、起動役と同じ判定（`scheduleBlocker`）の理由を添える。**業務の入力は返さない**。操作の口は無い（仕様書 第6.6.8.2節） |
| `GET /v1/admin/runs/:id` | 管理者: 実行 1 件の**状態だけ**。段の表示名と状態・失敗の理由・費用・削減時間まで。**入力・段の入出力・成果物は返さない**（仕様書 第6.6.8節、不変則 I-10） |
| `GET /v1/admin/users` | 管理者: 利用者の一覧 |
| `GET /v1/admin/audit-events` | 管理者: 監査ログ。`from`・`to`（日付）・`user`・`category`・`offset` で絞り、誰が（人の名前・指示した人）・何をしたか（業務の言葉）・何に対して（名前）と記録の値を返す。既定は直近 7 日、200 件ずつ（仕様書 第6.6.8.1節） |
| `GET /v1/admin/audit-events/export` | 管理者: 同じ絞り込みで CSV（BOM 付き UTF-8）を返す。出力したことを `audit.export` として記録する |
| `GET /v1/admin/connectors` | 管理者: 接続の状態（Google Workspace が本物か見本か、LLM の提供者）。画面からは使っていない（仕様書 第6.6.3.0節）。後方互換のために残す |
| `GET /v1/admin/connections` | 管理者: 接続の設定（Gemini の契約の形態・鍵の登録の有無・モデル、Google の OAuth クライアント・リダイレクト URI・求める許可・従業員の接続状況）。秘密の値は返さない |
| `PUT /v1/admin/connections/ai-policy` | 管理者: 会社の AI の方針（`mode`: `cloud`・`local-first`・`local-only`）。ローカルの方針はローカルの形（`M2O_DEPLOYMENT=onsite`）でだけ選べ、クラウドの形では 400（仕様書 第16.3.7.1節）。`GET /v1/admin/connections` の `ai` に配備の形・方針・ローカル AI の設定の有無が出る |
| `POST /v1/admin/connections/local-llm/test` | 管理者: ローカル AI に届くかを確かめる（使えるモデルの名前を返す。何も変えない） |
| `PUT /v1/admin/connections/gemini` | 管理者: Gemini の設定（`mode`・`apiKey`（渡したときだけ上書き）・`models`）。鍵は暗号化して保存 |
| `DELETE /v1/admin/connections/gemini/key` | 管理者: 自社の鍵を削除（運営の鍵を使える会社は運営一括に戻る。使えない会社は AI が止まる） |
| `POST /v1/admin/connections/gemini/test` | 管理者: 接続の確認（`kind`: `text` か `live`） |
| `PUT /v1/admin/connections/google` | 管理者: 会社の OAuth クライアント（`clientId`・`clientSecret`）。**保存の前に Google で組を確かめ、誤り（`bad-secret`・`no-client`）なら 400 で断り、保存しない**。シークレットは暗号化して保存（仕様書 第14.3.3節） |
| `POST /v1/admin/connections/google/test` | 管理者: 登録済みの OAuth クライアントを Google で確かめる。何も変えない。`verdict`（`ok`・`bad-secret`・`no-client`・`unreachable`・`unexpected`）と文を返す |
| `GET /v1/admin/connections/google/impact` | 管理者: OAuth クライアントを消す（クライアント ID を替える）と影響する人数と業務の件数 |
| `DELETE /v1/admin/connections/google` | 管理者: OAuth クライアントの登録を消す。接続している全員の接続を消し、Google を使う動いている途中の業務を止める（仕様書 第6.5.2.1節）。クライアント ID を替える `PUT` も同じ |
| `GET /v1/admin/connections/google-agent` | 管理者: AI のための Google のつなぎ（MCP）の状態・準備の結果・きょうの回数・期限の日・見積もり（`connected`・`mailPace`・`restAverage`）（仕様書 第14.3.6節）。`available` が false なら画面に出さない。ローカルの形では、届け出の記録 `exception` が入る |
| `PUT /v1/admin/connections/google-agent/exception` | 管理者: ローカルの形で、Google の社内の例外を届け出た記録（`filed`: 真偽）。届け出そのものは Google の画面で行う（仕様書 第14.3.6.9節） |
| `PUT・DELETE /v1/admin/connections/google-agent/client` | 管理者: AI のための OAuth クライアント（`clientId`・`clientSecret`）。今の接続と同じクライアントは受けない。替える・消すと、全員の AI のための許可を取り消して `rest` に戻す |
| `POST /v1/admin/connections/google-agent/check` | 管理者: 準備がそろったかを、押した管理者の許可で確かめる。そろえば `ready` |
| `POST /v1/admin/connections/google-agent/switch` | 管理者: 切り替える（`to`: `mcp`・`rest`）。期限の日からは `rest` に戻せない（409） |
| `GET /v1/admin/connections/google-agent/mailbox`・`POST …/mailbox/connect` | 管理者: 問い合わせの窓口のアカウントの、AI のための許可の状況と、許可の始まり（Google の同意の画面の URL を返す）。いま窓口にしているアカウントだけを受ける（仕様書 第14.3.6.5節） |
| `GET・DELETE /v1/me/google-agent` | 本人: AI のための許可の状況・取り消し |
| `POST /v1/me/google-agent/connect` | 本人: AI のための許可を始める（Google の同意の画面の URL を返す） |
| `POST /v1/me/google-agent/answer` | 本人: Google の確かめに答える（`approvalId`・`choice`）。**その Google アカウントの本人だけ**（ほかの人は 403）。期限切れ・答え済みは 409 |
| `GET /v1/me/google` | 本人: Google 連携の状況（業務の言葉の許可の一覧。トークンは返さない） |
| `POST /v1/me/google/connect` | 本人: 接続を始める（Google の同意の画面の URL を返す。state と PKCE つき）。`extra` に使う人だけに求める権限（`contacts`）、`back` に戻る画面（`/cards`・`/cards/<ID>`・`/settings/notifications`・`/setup`）を渡せる（仕様書 第27.15節。Chat のバックアップの `chat.spaces.create` は第6.5.5.2.1節） |
| `GET /v1/me/notifications/chat`・`POST /v1/me/notifications/chat/setup` | 本人: Chat のバックアップを届けられるか（会社の鍵・本人の個別メッセージの場所）と、場所の用意（既存を探す → 本人の許可で作る。許可が足りなければ `needsScope`）（仕様書 第6.5.5.2.1節） |
| `POST /v1/me/google/check` | 本人: 許可の状況を Google に問い合わせ直す。その許可で受け取れれば、プロフィール写真も取り込み直す |
| `GET /v1/me/google/impact` | 本人: 取り消すと止まる業務と、飛ばす定時実行の数 |
| `DELETE /v1/me/google` | 本人: 接続を取り消す（Google 側の許可も取り消し、トークンを消す）。Google を使う動いている途中の業務を止め、終わった実行の中身を消す（仕様書 第6.5.2.1節・第14.3.2節） |
| `GET /v1/me/app-links` ／ `DELETE /v1/me/app-links/:id` | 本人: 結び付いている外部のアプリ ／ 結び付きの削除（仕様書 第6.5.9節・第11.12節） |
| `GET /v1/me/connections` | 本人: 利用者ごとに許可する会社の接続（Slack など）と、接続しているか・許可したアカウント・接続し直しが要るか・使う業務（仕様書 第6.5.9節） |
| `POST /v1/me/connections/:id/connect` | 本人: 接続を始める（相手の許可の画面の URL を返す。state と PKCE つき。会社のアプリが無く、相手が自動登録に対応していれば、ここで 1 度だけアプリを登録する。どちらも無ければ 409） |
| `GET /v1/me/connections/:id/impact` | 本人: 取り消すと止まる業務・使えなくなる業務・飛ばす定時実行 |
| `DELETE /v1/me/connections/:id` | 本人: 接続を取り消す（相手の取り消しの口があればそこでも取り消し、認可を消す）。その接続を使う本人の動いている業務を止める（仕様書 第12.11.6.5節） |
| `GET /v1/oauth/google/callback` | Google からの戻り（ログイン不要。state で照合する） |
| `GET /v1/unsubscribe/:token`・`POST /v1/unsubscribe/:token` | まとめてのメールの配信の停止（ログイン不要。鍵は会社とアドレスを暗号化したもの。GET は「配信を停止する」の画面、POST で止める。`List-Unsubscribe-Post` も同じ URL。仕様書 第27.9.1節） |
| `GET /v1/oauth/connection/callback` | 認証の要る会社の接続（Slack など）の相手からの戻り（ログイン不要。state で照合し、認可を暗号化して保存して個人設定へ戻す。仕様書 第12.11.6.3節） |
| `GET /v1/admin/google-permissions` | 管理者: この会社の業務が求める Google の権限と段階（制限付きかどうか）、使うツールと業務 |
| `GET /v1/admin/extensions` | 管理者: 拡張機能の一覧（公式・自社専用）、構成要素、必要な権限の説明、導入と有効・無効の状態。公式のスキルの写しは `copiedFrom`（元の ID・名前・写したときの版・いまの公式の版 `latest`。第50.19.5節）。左のメニューから外しているものは `tidied`（第50.19.6節） |
| `POST /v1/admin/extensions/import` | 管理者: `.m2ext` を取り込む（本文はファイルのバイト列。5 MB まで）。検証を通らなければ `problems` を返す。会社で直した内容や値のある項目が消えるときは、入れずに 409 と `loss`（`files`・`edits`・`removed`）を返し、`?replace=1` で置き換える（仕様書 第12.10.2.1節）。そのままでは働かないスキルは、後ろで M2Office の道具に当て直し、終わったら知らせる（仕様書 第50.19.10節 M4-2） |
| `POST /v1/admin/extensions/import-url` | 管理者: GitHub の公開のリポジトリの、スキルのフォルダの URL（`url`。`https://github.com/{持ち主}/{リポジトリ}/tree/{版}/{フォルダ}`）から取り込む。`api.github.com` と `raw.githubusercontent.com` だけを読み、会社のデータは送らない。消えるものがあるとき（置き換えは本文の `replace: true`）と、当て直しはファイルの取り込みと同じ |
| `GET /v1/admin/extensions/templates` ／ `POST /v1/admin/extensions/templates/:id/copy` | 管理者: 公式のひな形（`extensions/templates/`）／ ひな形を直さずに写して自社専用として入れる（推論を使わない。監査ログ `extension.copy_template`）。仕様書 第50.19.10節 |
| `POST /v1/admin/extensions/:id/share-template` | 管理者: コミュニティに公開する形を作る（仕様書 第54.7.3節）。AI が作ったクルーは AI が会社の情報を除き、ファイルから取り込んだクルーは本文 `ownWork: true`（自分たちで書いた）のときだけ、そのまま確かめる。インジェクションの点検（`review`）を添えて会社の中の下書きに置く（まだ送らない。クラウド版だけ。7 日で消える）。`ownWork` が要るときは `needsOwnWork: true` |
| `GET` ／ `DELETE /v1/admin/extensions/share-drafts/:id` ／ `POST …/share-drafts/:id/submit` | 管理者: 出す形の中身と除いたもの ／ 取りやめる ／ 承認として運営の受け付けに置く（本文 `approve: true` が要る。`author` で作った人として載せる名前。社外に出るもの。監査ログ `extension.share_template`） |
| `POST /v1/admin/extensions/:id/install` | 管理者: 同意して導入（本文に `consent: true`）。導入すると有効になる。同梱の接続は会社の接続として登録する（同じ ID が別の接続先で登録済みなら `notices` で知らせる）。公式のスキルの写しを入れると、元の公式のスキルを切る（`notices` で知らせ、監査ログに残す。第50.19.5節） |
| `PUT /v1/admin/extensions/:id/name` | 管理者: 入れたクルーの名前を会社の呼び名に変える（本文に `name`。空で元の名前に戻す）。クルーのファイルと働きには触らず、版も上げない。ほかのクルーと同じ名前なら 400。一覧の `originalName` に元の名前、`renamable`・`editable` に名前を変えられるか・画面で直せるかを返す（第54.8.2節） |
| `PUT /v1/admin/extensions/:id/guide` | 管理者: 説明の足りないクルーに AI が書いた使い方を、出さない・また出す（本文に `hidden`）。出さない間は書き直しもしない（仕様書 第6.10.5.2節） |
| `PUT /v1/admin/extensions/:id/enabled` | 管理者: 有効・無効の切り替え（本文に `enabled`）。権限が増えた版は 409。必須の会社ごとの設定が空なら 409（第54.7.1節）。内蔵の拡張（名刺管理・在庫管理）は会社の設定で入り切りし、データは消さない（導入と削除は 409。仕様書 第12.13節） |
| `GET /v1/admin/extensions/:id/company-settings` | 管理者: 拡張機能の会社ごとの設定（`items`: 項目と値・`missing`: 必須なのに空の項目・`choices`: 人とグループの候補）。仕様書 第54.7.1節 |
| `GET /v1/admin/extensions/community` | 管理者: コミュニティの配布元の目録（`enabled`・`items`: 名前・説明・作った人・ライセンス・版・入れている版・新しい版があるか）。`M2O_COMMUNITY_CATALOG` が空なら `enabled: false`。運営が中身を確かめていない（未審査）。仕様書 第54.7.2節 |
| `POST /v1/admin/extensions/community/:id/import` | 管理者: コミュニティの拡張機能を取り込む（新しい版への更新も同じ）。目録に書いたコミットのフォルダだけを GitHub から読み、ファイルからの取り込みと同じに確かめる。目録と中身の ID・版が違う・会社が自分で入れた同じ ID がある・目録から下げたものは 400。導入は `install` で行う |
| `PUT /v1/admin/extensions/:id/company-settings` | 管理者: 会社ごとの設定を入れる（本文に `values`: 項目の鍵か名前 → 値。空の文字は消す）。人はいまの社員・グループはある・アドレスとフォルダは形・選択肢は宣言の中・数を確かめ、1 つでも合わなければ何も入れずに 400（`problems`）。監査ログには項目の鍵だけを残す。拡張機能を削除すると値も消える |
| `PUT /v1/admin/extensions/business-cards/settings` | 管理者: 名刺管理の、取り込んだ名刺の既定の範囲（`defaultScope`。第27.7節）と、メールの署名からの更新の入り切り（`mailSignature`。第27.6.1節）。渡した項目だけを変える。まとめてのメールで管理者の承認を加えるか（`bulkMailAdminApproval`。第27.9.1節） |
| `GET /v1/admin/extensions/business-cards/opt-outs` ／ `POST …/opt-outs/remove` | 管理者: まとめてのメールの配信を停止したアドレスの一覧（`q` で探す）と、停止を外す（`email`。本人から求められたとき。監査ログ `mail.opt_out.remove` にはアドレスそのものを残さない） |
| `GET /v1/admin/extensions/inventory/booking-sources` ／ `POST` | 管理者: 予約の受け口の一覧 ／ 作る（`name`）。作ったときだけ送り先の URL（鍵を含む）を返す。鍵はハッシュだけを持つ |
| `PUT /v1/admin/extensions/inventory/booking-sources/:id/status` ／ `mapping` | 管理者: 受け口を止める・再開する（`status`）／ 項目の対応を直す・やり直す（`mapping`。`null` で次の予約から推論し直す） |
| `DELETE /v1/admin/extensions/inventory/booking-sources/:id` ／ `POST …/:id/restore` | 管理者: 受け口を削除する（その URL への通知は 404。届いた予約と取り置きは残す）／ 削除した直後に同じ URL のまま元に戻す（削除した本人が 1 時間のうち。第29.13.1節） |
| `POST /v1/admin/extensions/hr/proposal` | 管理者: 就業規則・賃金規程（`file`: PDF・Word・文字・写真）から、人事・給与の設定の案を作る（第30.8.2節。項目・今・案・規程の抜き書き・採らない理由。保存しない。読めなければ 422）。JSON で `knowledgeId` を送ると、知識に登録した社内規程から作る |
| `GET /v1/admin/extensions/hr/rule-checks` ／ `POST …/rule-checks/:itemId/:version/dismiss` | 管理者: 社内規程の登録・改定で見つかった今の設定との食い違い（残した答えを、いまの設定と並べ直す。第11.11.2節）／ 見終えた |
| `PUT /v1/admin/extensions/hr/settings` | 管理者: 人事・給与の会社の設定（`office`・`health`・`socialApply`・`pay`・`procedures`・`work`・`agreement`・`leave`・`payroll`・`transfer`（振込元。番号の桁を確かめる）・`duties`（納期の特例・定期健康診断の月）・`notice`（労働条件通知書の会社の定め）・`insurance`（事業所整理記号・事業所番号・特定適用事業所 auto・yes・no・通常の労働者の週の所定労働時間 10〜60）・`labor`（雇用保険の事業の種類・労災保険の事業の種類の番号・労働保険番号）。第30.8.1節）。`GET /v1/admin/extensions/hr/labor-industries` で労災保険率表の事業の種類、`GET /v1/admin/extensions/hr/allowances` で手当の扱い（雇用条件の手当の名前と、割増の基礎・所得税の対象・設定したか）。送った項目だけを変える。人事・給与を `PUT /v1/admin/extensions/hr/enabled` で入れると、区画 `hr` が無ければ作り、入れた管理者を入れる |
| `PUT /v1/admin/extensions/inventory/settings` | 管理者: 在庫管理の機能の入り切り（`features`）・残りわずかの既定の目安（`lowDefault`）・仕入れの日数（`leadDaysDefault`）・棚卸しの頻度（`countEveryDays`）。送った項目だけを変える（第29.4.1節） |
| `GET` ／ `POST` ／ `DELETE /v1/admin/extensions/web-columns/bgm` | 管理者: 会社の曲（ナレーション付きスライドの BGM）の一覧 ／ 入れる（本文は MP3・WAV そのもの。`x-track-name`・`x-duration-ms`。5 MB・5 分・10 曲まで）／ 消す（`/:id`） |
| `PUT /v1/admin/extensions/web-columns/settings` | 管理者: Web のコラムの分野（`topics`）・読み手（`audience`）・業種（`industry`。東証の 33 業種のコード。業種・分野・読み手・監修者が変われば、当てる表現の決まり `rules` を AI が選び直して返す）・監修者（`supervisor`）・AI の表示（`aiNotice`）・AI で挿絵を描くか（`aiIllustration`）。送った項目だけを変える（第32.18.1節） |
| `PUT` ／ `DELETE /v1/admin/extensions/web-columns/wordpress` | 管理者: WordPress の入れ先（`siteUrl`・`username`）とアプリケーションパスワード（`password`）を、つながるかを確かめてから暗号化して預ける（つながらなければ 400。パスワードは返さない）／ 外す |
| `GET /v1/admin/connections/mcp` | 管理者: 会社の接続（MCP）の一覧。ツールごとの危険度・役割（`role`・`roleReviewed`）・有効かどうか・使っている業務、接続の説明（`profile`。振り分けの候補に出すもの・会社のサイトか・役割を見たか・汎用の業務の ID）、認証の状態（`authState`。秘密の値は返さない）、よく使うサービスの型（`presets`）（仕様書 第12.11節・第47章、ADR-0037・ADR-0044・ADR-0148） |
| `POST /v1/admin/connections/mcp` | 管理者: URL を受け取り、ツールの一覧を取って会社の接続として登録する（読むだけの印が付いたツールは「読むだけ」、ほかは「社外へ送る」扱い）。`preset`（`slack`）で型から、`auth`（`oauth`・`api_key`）で認証の要る接続を登録する。`oauth` は相手の認可サーバの情報を読み、アプリの自動登録の口（`registration_endpoint`）があれば記録する（仕様書 第12.11.6.2節、Q-99）。認証の要る接続のツールは、認証情報のあとで取る。ツールを取ったら、推論がツールの役割と接続の説明を作る（第47.4.1節。危険度は軽くしない） |
| `PUT /v1/admin/connections/mcp/:id/credentials` | 管理者: 認証情報を登録する。`oauth` はクライアント ID とシークレット（ID を替えると全員の認可を消す。自動で登録したアプリより先に使う）、`api_key` は会社の鍵（その鍵でツールを問い合わせる）。値は暗号化し、返さない（仕様書 第12.11.6節） |
| `PUT /v1/admin/connections/mcp/:id` | 管理者: 接続の名前と、ツールごとの危険度・役割（役割を直したら、役割から危険度を決め直す）、接続の説明（`summary`。直したら取り直しで上書きしない）を変える |
| `GET /v1/me/sites`・`PUT /v1/me/sites` | 本人が使えるサイト（サイトごとの利用範囲 `site-rest`・`site-mcp-<接続の ID>` で絞る）と、既定のサイト（`site`。`null` で選ばない）。仕様書 第47.6節 |
| `GET /v1/admin/extensions/sites` | 管理者: 会社がつないでいるサイト（`rest` か `mcp:<接続の ID>` と名前。仕様書 第47.3節）。コラムとお知らせの入れ先は本人ごと（`/v1/me/sites` の既定のサイト） |
| `GET /v1/site-updates/mcp-sites` | サイトの更新: MCP でつないだサイト（名前・URL・説明・秘書から使えるか。仕様書 第47.3節） |
| `POST /v1/admin/connections/mcp/:id/roles/review` | 管理者: 推論が決めたツールの役割を見て「この役割で使う」とする。役割から危険度を決め直し（読む・見直しは読むだけ、準備は下書き、確定と戻すは社外へ送る）、その接続の道具を使う汎用の業務（`connection-<ID>`）が秘書の振り分けに出る。利用範囲が無ければ管理者だけにする（仕様書 第47.4.1節・第47.7節、Q-368） |
| `POST /v1/admin/connections/mcp/:id/refresh` | 管理者: ツールの一覧を取り直す（決めた危険度は保つ。説明が変わったツールで役割を見ていたものは、危険度を初期値に戻して役割を決め直す）。認証の要る接続は管理者自身の認可（会社の鍵）で問い合わせる。一覧を分けて返すサーバは続き（`nextCursor`）まで読む |
| `GET /v1/admin/connections/mcp/:id/users` | 管理者: その接続を自分のアカウントで許可（`oauth`）している人。M2Office の利用者・相手のアカウント・許可した日時。認可の中身は返さない（仕様書 第47.3節） |
| `POST /v1/admin/connections/mcp/:id/check` | 管理者: 接続の確認（宣言したツールが提供されているか） |
| `GET /v1/admin/connections/mcp/:id/impact` | 管理者: 接続を消すと使えなくなる業務 |
| `GET /v1/admin/connections/mcp/:id/tools/:tool/impact` | 管理者: そのツールを止めると使えなくなる業務の名前と、飛ばす定時実行の数（仕様書 第6.6.3.1節） |
| `PUT /v1/admin/connections/mcp/:id/tools/:tool/enabled` | 管理者: ツールを 1 つ、有効または無効にする。止めたツールを使う業務はメニュー・秘書・定時実行・API から消える。動いている実行は止めない |
| `DELETE /v1/admin/connections/mcp/:id` | 管理者: 会社の接続を消す。そのツールを使う業務は使えなくなる |
| `DELETE /v1/admin/extensions/:id` | 管理者: 削除する。自社専用のものは取り込んだファイルも消す（片付けた印も消す。第50.19.6節） |
| `GET /v1/admin/groups` | 管理者: グループの一覧（所属する人と、割り当て先の区画・業務を含む。第16.7節） |
| `POST /v1/admin/groups` | 管理者: グループを作る（名前は会社の中で重ならない） |
| `PATCH /v1/admin/groups/:id` | 管理者: グループの名前・説明を変える |
| `GET /v1/admin/groups/:id/chat-space` | 管理者: グループに合う Chat のスペースと、メンバーの違いを確かめる（見るだけ。見つかれば覚える。仕様書 第16.7.12.1節） |
| `PUT /v1/admin/groups/:id/members` | 管理者: 所属を丸ごと置き換える（本文に `userIds`） |
| `DELETE /v1/admin/groups/:id` | 管理者: グループを消す。範囲に誰も残らなくなった業務を `emptied` で返す |
| `GET /v1/admin/compartments` | 管理者: 権限区画と、その割当（グループと個人） |
| `POST /v1/admin/compartments` | 管理者: 権限区画を作る（名前は英小文字・数字・ハイフン） |
| `PUT /v1/admin/compartments/:id/assignment` | 管理者: 区画に入れるグループと人を置き換える。入れる人が変われば記録し、管理者全員に通知する |
| `GET /v1/admin/access` | 管理者: 業務・拡張機能ごとの利用範囲と、選択肢（グループ・利用者・対象） |
| `PUT /v1/admin/access/:target` | 管理者: 1 つの業務（または拡張機能）の利用範囲。本文 `{ scope: "all" \| { groups, users } }` |
| `GET /v1/admin/dashboard/live` | 管理者: ダッシュボードの「いま」（数値・業務の流れ・承認の滞留・出来事・本人と秘書の 1 組・接続先 `connections`）。業務の状態の各行にまとまり（`group`。仕事の分野。どの分野にも入らなければ拡張機能か業務の分野。第6.7.4.2.1節）を付ける。中身は返さない |
| `GET /v1/admin/dashboard/connections` | 管理者: 接続先（AI・Google の各サービス・会社の接続）の直近 15 分の状態（`ok`・`slow`・`fail`・`off`）・呼び出し中か・回数・平均の時間・失敗の数と種類。中身と誰の呼び出しかは持たない（仕様書 第6.7.6節） |
| `GET /v1/admin/effect?period=thisMonth\|lastMonth\|all` | 管理者: 効果の欄の数字（推計の削減時間・完了の件数・すべての AI の費用・削減 1 時間あたりの AI の費用・業務ごと・用途ごと・前の期間・使われなかった業務）。人ごとの数字は返さない（仕様書 第6.7.13節） |
| `GET /v1/admin/effect/reports` | 管理者: 効果のレポートの一覧（新しい順・25 か月） |
| `GET /v1/admin/effect/reports/:id` | 管理者: 効果のレポート（数字と AI が書いた文） |
| `POST /v1/admin/effect/reports` | 管理者: `{ month: "this" \| "last" }` の月のレポートを作る（同じ月は置き換える。AI の利用は `api:effect`） |
| （移した） | 効果のレポートの書き出しは `POST /v1/exports`（種類 `effect-report`）に移した（第52章） |
| `POST /v1/admin/dashboard/failures/dismiss` | 管理者: 今日、失敗した業務を確認したものとして囲みから外す（`runIds` で 1 件ずつ。省くと今日の分をすべて）。**外すのは表示だけ**で、実行の記録・集計・監査ログは残す。返すのは外した件数（仕様書 第6.7.5.1節） |
| `GET /v1/admin/dashboard/people/:userId/photo` | 管理者: 人の状態に添える本人のプロフィール写真。**個人名で表示する会社の、停止していない利用者のものだけ**（仕様書 第6.7.4.4節） |
| `GET /v1/admin/dashboard/people/:userId/secretary-avatar` | 管理者: その人の秘書のアバター（本人が上げた画像）。**本人が個人設定に登録した画像だけ**を返し、ファイルの ID は受け取らない。同じく個人名で表示する会社だけ |
| `GET /v1/admin/dashboard/stats?days=1\|7\|30` | 管理者: ダッシュボードの集計（日ごと・時間帯・業務ごと・秘書の層・削減時間） |
| `GET /v1/admin/settings` | 管理者: 会社の設定（会社情報・自社の書き方・自動化ポリシー・業務の有効化） |
| `PUT /v1/admin/settings/invoice/seal` | 管理者: 印影（社印。PNG・JPEG・2 MB まで）を登録する。ファイルの記録を作らず置き場にだけ置く。`DELETE` で削除、`GET` で管理者の画面の見本（仕様書 第15.2.3節） |
| `POST /v1/admin/settings/invoice/quote-sample` | 管理者: 会社の見積書の見本（PDF・画像）から、見積書の型と文言を読み取って設定に入れる（第15.2.3節） |
| `PUT /v1/admin/settings/:section` | 管理者: 設定の 1 区分を保存（`company`・`writingStyle`・`automation`・`agents`・`effect`・`slides`・`privacy`。`knowledge`（言い換えの登録）は 400 で断る（第 0.115.0 版から秘書が考える。第11.7.7.0節）。`privacy` は Google から取得したデータを残す日数） |
| `POST /v1/admin/users` | 管理者: 利用者の招待（Workspace のドメインのみ。窓口のアカウントとその別名は断る。仕様書 第33.24節） |
| `POST /v1/admin/users/:id/forget-mail-signatures` | 管理者: Google のデータの削除を求められたとき、その人のメールの署名から名刺を新しくした値を前の値に戻し、変更の記録を消す（`count`。仕様書 第27.6.1節、Q-152） |
| `PATCH /v1/admin/users/:id` | 管理者: 表示名・ロール・状態（管理者が 0 人になる変更は 409）。止めたときは、止めた業務の数（`stoppedRuns`）と、30 日後に削除される自分だけの名刺の数（`personalCards`。仕様書 第27.7節、Q-94）を返す。止めた日時を持ち、戻すと空にする |
| `GET /v1/admin/knowledge` | 管理者: 組織知識の一覧（種類 `category`: `rule`・`minutes`・`learned`、状態 `status`: `active`・`retired`・`archived`、施行日と施行日が先の版。廃止・しまったものを含む。チーム記憶は `groupId` と `groupName`。グループが消えていれば `groupName` は null）と、最後に整理した日と数（`consolidated`。仕様書 第11.11節） |
| `POST /v1/admin/knowledge` | 管理者: 社内規程の新規の登録（`effectiveFrom` を省くと今日）。ID を発行して 201 で返す（ADR-0019） |
| `POST /v1/admin/knowledge/from-file` | 管理者: 上げた PDF か Word（本文 `fileId`。本人のファイルだけ）から文字を取り出し、社内規程として登録する（題名はファイルの名前、施行日は今日）。文字を取り出せなければ 422、50 万字を超えれば 400、ほかの形式は 400。セットアップウィザードの段 6（仕様書 第6.10.3節） |
| `PUT /v1/admin/knowledge/:id` | 管理者: 更新（`new` を指すか、無い ID なら新しい社内規程）。社内規程は版を残し、施行日が先なら施行日まで前の版で答える（`applied: false`）。議事録と秘書が学んだことは版を残さずに直す。廃止・しまったものは 409。本文を節に分け、分けた節を返す（50 万字まで） |
| `GET /v1/admin/knowledge/:id/sections` | 管理者: 1 件の知識の節（見出しの経路と字数） |
| `GET /v1/admin/knowledge/:id/versions` ／ `/versions/:version` | 管理者: 社内規程の版の一覧（施行中・施行前）／ 1 つの版の本文 |
| `POST /v1/admin/knowledge/:id/retire` ／ `/restore` | 管理者: 社内規程・議事録を廃止する（消さない。秘書が学んだことは 409）／ 廃止した・しまったものを戻す（1 年を過ぎたら 409。グループの消えたチーム記憶は、本文に `toCompany: true` が無ければ 409 と `groupGone`。付ければ会社の知識として戻す。第11.14.3節） |
| `DELETE /v1/admin/knowledge/:id` | 管理者: 秘書が学んだことを消す（社内規程と議事録は 409） |
| `GET /v1/me/settings` | 本人の個人設定 |
| `PUT /v1/me/settings/:section` | 個人設定の 1 区分を保存（`profile`・`secretary`・`notifications`・`memory`・`menu`・`brief`・`launcher`・`display`）。`display`（文字の大きさ。第6.1節）は `textSize` に 70〜130 の 10 刻みの数だけを受け、ほかは 400 で断る。`launcher`（アプリの一覧。第6.1.1.2節）は、出さない Google のサービスと登録したリンク（20 件まで・名前 20 字まで・https と http だけ・ID とパスワードを含む URL は断る）。`brief`（朝のブリーフの関心の分野と外した項目。第6.5.3.1節）は、秘書が最初の分野を選んだ印を画面から変えさせない |
| `POST /v1/me/voice-test` | 声を試す。本文の秘書の設定（保存の前でもよい）で秘書に名乗らせ、話した文字と声（24 kHz・16 ビットの PCM を base64）を返す。保存しない（仕様書 第10.5.8節） |
| `PATCH /v1/me/profile` | 表示名の変更 |
| `GET /v1/closing` | 解約とデータの書き出しの様子（解約した日・消す日・だれが何を書き出せるか）。解約済みでも使える（仕様書 第23.3.3節） |
| `GET /v1/closing/export` | 本人の見られる範囲を 1 つの ZIP で流す。1 人が同時に 1 つ、全体で 3 つまで（超えると 429） |
| `POST /v1/closing/cancel` | 解約する（本文 `{ name, reason }`。管理者だけ。`name` は会社の名前）。ローカルの形では 404 |
| `POST /v1/closing/uncancel` | 解約を取りやめる（管理者だけ。90 日の間） |
| `GET /v1/me/sessions` | ログイン中の端末 |
| `DELETE /v1/me/sessions/:id` | 端末を個別にログアウト |
| `GET /v1/me/usage` | 本人の利用状況（区画は名前 `compartments` と、画面に出す説明 `compartmentLabels`） |
| `GET /v1/me/memories` | 本人が秘書に覚えられていること（`source` が `learned` なら秘書が会話から自分で覚えたもの。仕様書 第11.5.2節。`kind` が `preference` なら仕事のやり方の好み。第11.13.2節）。取り次ぎの好み（`kind: routing`）も並べ、好みには業務の名前（`agentName`）を添える（第11.13.7節） |
| `GET /v1/me/cases` | 本人の進んでいる案件ノート（題名・状態・次にやること・期限・最後に動いた日・結んだメールのカテゴリー `mailCategory`。仕様書 第11.13.5節・第11.13.8節）。50 件ずつ。`offset` でページを送り、`total` を返す（第6.8節 原則 u14） |
| `DELETE /v1/me/cases/:id` | 案件ノートを 1 つ消す（本人だけ） |
| `GET /v1/admin/knowledge/export` | 管理者: 会社の知識を ZIP で書き出す（OKF v0.2 の形。本人が入っている権限区画のものだけ。監査ログ `knowledge.export` に件数だけを残す。第11.14.2節） |
| `GET /v1/admin/knowledge/gaps` | 管理者: 秘書が答えられなかった問い（同じ問いをまとめた回数・最後・答えが入った知識。誰が聞いたかは返さない。第11.13.6節） |
| `POST /v1/admin/knowledge/gaps/dismiss` | 管理者: 答えられなかった問いを外す（`{ question }`。同じ問いをまとめて） |
| `GET /v1/me/growth` | 秘書の成長（本人の像 `profile`・覚えていることの数・好みの数・この 7 日に覚えた数・会社の知識になった数。本人だけ。覚えることを止めている人には像を返さない。仕様書 第11.13.3節）。直しの数 `corrections`（今週・先週・頼んだ 100 件あたり。第11.13.7節） |
| `PATCH /v1/me/memories/:id` | 覚えていることを本人が直す（`{ text }`）。認証情報・覚えない言葉・200 字超は 400。秘書が覚えた文を直すと、元の文は再び覚えない |
| `DELETE /v1/me/memories/:id` | 1 件を消す。秘書が覚えた文を消すと、同じ文は再び覚えない |
| `DELETE /v1/me/memories` | すべて消す |
| `GET /v1/me/memories/archived` ／ `POST /v1/me/memories/:id/restore` | 週 1 回の整理でしまった記憶（理由つき）／ 戻す（仕様書 第11.11.4節） |
| `GET /v1/me/promotions` | 本人の記憶から、秘書が会社の知識にしたものの履歴（本人のものだけ。グループの人だけに見せているものは `team` にその名前。第6.5.4節）。本人が出す・管理者が承認する API は第 0.115.0 版でなくした |
| `GET /v1/help/articles?scope=` | ヘルプの記事の一覧（役割と有効な業務で出し分け）と、読めるマニュアルの名前（`manuals`）。`scope=admin` は管理者ページ（管理者向けの記事だけ）、それ以外はワークスペース（管理者向けを除く）。業務のマニュアルの章（`docs/manual/`）は、その業務を使える人にだけ出す（第6.10.7節・第6.10.7.3節） |
| `GET /v1/help/articles/:id` | 記事の本文。見られない記事は 404 |
| `GET /v1/admin/apps` ／ `POST /v1/admin/apps` | 管理者: 外部のアプリの一覧（この 7 日の呼び出し・最後に呼ばれた時刻。鍵は返さない）と、この会社で選べる機能 ／ アプリを登録する（`name`。鍵（`m2oa_`）はこの答えでだけ返す。20 まで）。監査ログ `app.create`（第13.4.1節） |
| `PUT /v1/admin/apps/:id` | 管理者: この内容で許す（`functions`・`settings`（`catalog`・`notices`・`reservations`・`knowledgeRules`・`jobs`））。押した管理者が承認者。選べない機能・結び付けの無い本人の機能・知らないグループや業務は 400。監査ログ `app.approve`。一覧の答えに設定の候補（`options`）を添える |
| `PUT /v1/admin/apps/:id/name` ／ `POST /v1/admin/apps/:id/rekey` ／ `POST /v1/admin/apps/:id/stop` ・ `resume` ／ `DELETE /v1/admin/apps/:id` | 管理者: 名前を変える ／ 鍵を出し直す（前の鍵はすぐ無効）／ 止める・動かす ／ 止めてあるアプリを削除する（動いていれば 409） |
| `POST /v1/admin/apps/preview/inventory-catalog` | 管理者: 機能「商品の一覧を読む」の見本（`itemIds`・`showCount`・`price`・`employeePrice`） |
| `GET /v1/help/api/:name` | 開発者向けの記事の API の定義（`docs/api/<名前>.openapi.yaml`）を、Swagger UI のページ（HTML）で返す。管理者だけ。応答の CSP の `sandbox` で切り離し、外へ送らない（仕様書 第6.10.7.4節） |
| `GET /v1/help/manuals/:id/pdf` | マニュアルの「PDF で読む」（`manual.json` の `pdf`。置き場は `docs/pdf/`、`HELP_PDF_DIR` で変えられる）。章を読める人だけで、ほかは 404（仕様書 第6.10.7.3節） |
| `GET /v1/help/images/:name` | 公式の記事の図（`docs/help/images/` の PNG。ログインしている人だけ。仕様書 第6.10.9.1節）。無ければ 404 |
| `GET /v1/help/search?q=&scope=` | 記事の検索（出す所の記事の中から） |
| `GET /v1/debug/events` ／ `DELETE` | デバッグモード（`M2O_DEBUG=true`）の本人の記録（新しい順。`after` でそれより後だけ）／ 消す。デバッグモードでなければ 404（仕様書 第20.4.1節） |
| `GET /v1/help/agents/:agentId` | 業務の説明（定義から自動で作る）。くわしい使い方の記事があれば `guide` にその ID |
| `PUT /v1/help/notes/:id` | 会社の補足を書く・直す（管理者だけ。`text`。空なら消す。記事の本文 `GET /v1/help/articles/:id` は `companyNote` と `canEditNote` を、業務の説明は `companyNote` を返す。仕様書 第6.10.7節） |
| `POST /v1/help/feedback/suggest` ／ `POST /v1/help/feedback/dismiss` | 管理者だけ: 答えられなかった質問から会社の補足の案（記事と文の案。会社のやり方は推測しない。出せなければ 422）／ 片付いた質問を外す（言い方の小さな違いもまとめて。仕様書 第6.10.7節） |
| `POST` ／ `GET /v1/help/feedback` | 記事が役に立ったか（`articleId`・`source`: article か secretary・`helpful`。押し直せば置き換える）／ ヘルプの見直し（管理者だけ。答えられなかった質問と記事ごとの件数。名前は出さない。仕様書 第6.10.10節） |
| `GET /v1/onboarding/tour` | 本人の初回の案内の状態 |
| `POST /v1/onboarding/tour` | 案内を見終えた記録。`{ "reset": true }` で見直し |
| `GET /v1/onboarding/checklist` | 管理者: 初期設定のチェックリスト（「Google Workspace を接続する」は、会社の OAuth クライアントがあり、見ている管理者が接続したときに済み。第 0.536.0 版） |
| `GET /v1/onboarding/wizard` | 管理者: セットアップウィザードの様子（段ごとの済みはチェックリストと同じ `items`、会社として終えたか `wizardDone`、「拡張機能」の段を保存したか `extensionsReviewed`。仕様書 第6.10.3節、ADR-0130） |
| `POST /v1/onboarding/wizard/extensions` | 管理者: ウィザードの「拡張機能」の段を保存した記録（入り切りは拡張機能のスイッチで行う。記録の前は、段をすべて選ばない状態で出す） |
| `POST /v1/onboarding/wizard/done` | 管理者: セットアップウィザードを終えた記録（会社に 1 回だけ。ほかの管理者にも出さなくなる） |
| `POST /v1/onboarding/checklist/notified` | 管理者: 従業員へ知らせたことの記録 |
| `POST /v1/files` | ファイルの受け取り（multipart の `file`。10 MB まで。録音（MP3・M4A・WAV）は 200 MB・3 時間まで。ローカルの方針の会社・AI の無い会社は録音を 422 で断る。仕様書 第9.4.5節） |
| `GET /v1/files/recordings/current` | 本人の途中の録音（その場で録る録音。第9.4.5.1節）。無ければ `recording: null` |
| `POST /v1/files/recordings` | その場で録り始める。録音を受け取れない会社（ローカルの方針・AI の設定が無い）は 422。本人の途中の録音があれば作らずに返す（`resumed: true`。1 人 1 つ） |
| `PUT /v1/files/recordings/:id/parts/:seq` | 録音の欠片（16 kHz・モノラル・16 ビットの PCM。本文はそのままのバイト。30 秒分まで）。同じ番号は置き換える。合わせて 3 時間まで（413）。本人だけ |
| `GET /v1/files/recordings/meeting` | いま行われている会議の予定（始まりの 15 分前から終わりまで。題名・始まり・終わり・本人を除く参加者。読めなければ `null`。第9.4.5.2節） |
| `POST /v1/files/recordings/:id/finish` | 止めて、欠片を番号の順につないだ 1 つの WAV のファイルにする（渡された録音と同じに扱う）。本文 `{ meeting: true }` で会議の音も録った印を残す。監査ログ `file.upload`（`live: true`・`meetingAudio`） |
| `DELETE /v1/files/recordings/:id` | 途中の録音を消す。監査ログ `file.audio_discard` |
| `GET /v1/files/drive-picker` | 秘書に渡すドライブのファイルを選ぶ画面の材料（`drive.file` だけに絞ったトークン。見本の会社は見本の一覧。仕様書 第10.10.8節） |
| `POST /v1/files/from-drive` | 本人がドライブで選んだファイル（`fileId`）を受け取る。Google のドキュメント・スプレッドシート・スライドは Word・Excel・PDF に書き出す。201 |
| `GET /v1/files/:id` | メタデータ。所有者と承認者のみ |
| `GET /v1/files/:id/content` | 中身。必ず保存させる（`attachment`） |
| `GET /v1/files/:id/view` | 画像（PNG・JPEG）だけを画面に出す（承認の画面のカバー画像など）。読める人は中身と同じ。ほかの形は 404 |

## 承認の扱い

承認の API 化は慎重に扱います（仕様書 第13.3節）。
外部アプリからの承認は既定で禁止とし、`external-send` と `financial` は
**恒久的に禁止**します。現時点では画面からの操作だけを受け付けます。

## 構成

```
src/index.ts          サーバーの組み立て
src/context.ts        依存の構築（永続化・LLM・接続口・ツール・エンジン・秘書）
src/auth/             認証の設定とログイン状態（Cookie）
src/middleware/       テナント解決、利用者の確認、ロールの確認、要求のログと想定外のエラーの処理
src/routes/           エンドポイント
src/paging.ts         一覧の口のページ（1 ページの件数と offset の読み方。増え続ける一覧は件数で切らずにページで送る。仕様書 第6.8節 原則 u14）
src/secretary/        秘書の調べものと秘書が頼んだ業務の状態、朝のブリーフの自動の用意
src/chat/             Chat で秘書に頼む橋渡し（bridge.ts。送った人の秘書に渡し、答えと後ろへ回した依頼の結果を Chat に返す）と、Pub/Sub から取りに行く見回り（pubsub.ts）。仕様書 第10.16.3節
src/voice/            音声の中継（Gemini Live）、秘書の名乗りの指示、声を試す、受付の端末の声の受付の中継（reception-relay.ts）
src/audit/            監査ログの見せ方（人の名前・CSV。操作の名前の業務の言葉は shared の text/audit-labels.ts。仕様書 第6.6.8.1節）
src/debug/            デバッグモードの記録（メモリーだけ・本人の分だけ）と、秘書の振り分けの 1 行（仕様書 第20.4.1節）
src/ops/              マスター管理画面の API（別のプロセス。仕様書 第23.8.15節）。下の「マスター管理画面の API」
src/signup/           申し込みの口（別のプロセス。仕様書 第23.3.1節）。専用のロールで接続し、カードの課金もここで行う
```

## マスター管理画面の API

顧客向けの API とは別のプロセス（`npm run dev:ops`。開発は 3102 番。本番は `server/ops.js`）で動く。名前が `ops.` で始まる要求だけを受け、
データベースには運営の専用のロール `m2office_ops`（`OPS_DATABASE_URL`）で接続する。このロールは顧客の表に届かず、会社の数・会社を作る・状態を変えるは決めた関数（`ops.*`）だけで行う（移行 111）。
運営者のログインは Google と、ログインのたびのパスキー（@simplewebauthn/server。Cookie `m2o_ops_session`。`ops.` のホストだけ）。パスキーで確かめるまでのログイン状態は、本人とパスキーの操作しかできない。最初の運営管理者は `npm run ops:operator -- --email … --role admin` で作り、そのとき出る登録の合言葉でパスキーを登録する（開発用ログインではパスキーを求めない）。

| メソッド | パス | 内容 | ロール |
|---|---|---|---|
| GET | `/v1/ops/auth/providers` | ログインの手段（開発では運営者の一覧） | ― |
| GET | `/v1/ops/auth/google/start`・`/v1/ops/auth/callback` | Google のログイン。戻りで引換券を出す | ― |
| POST | `/v1/ops/auth/exchange`・`/v1/ops/auth/dev-login`・`/v1/ops/auth/logout` | ログイン状態を張る・外す | ― |
| GET | `/v1/ops/me` | 本人とできること・パスキーで確かめたか | すべて |
| POST | `/v1/ops/passkey/register-options`・`register` | パスキーの登録（確かめる前は登録の合言葉が要る。1 人 5 つまで） | すべて |
| POST | `/v1/ops/passkey/options`・`verify` | パスキーで確かめる（ログインのたび） | すべて |
| GET・DELETE | `/v1/ops/me/passkeys` | 自分のパスキー（最後の 1 つは削除できない） | すべて |
| POST・DELETE | `/v1/ops/operators/:id/enroll-code`・`/v1/ops/operators/:id/passkeys` | 登録の合言葉を出す・ほかの人のパスキーを削除してやり直させる | 運営管理者 |
| GET・POST | `/v1/ops/tenants` | 会社ごとの数（件数・金額・状態だけ）・会社を作る（ログインの URL と案内の文を返す） | 見る: すべて・作る: 運営管理者とサポート |
| PUT | `/v1/ops/tenants/:id/status` | 試用と稼働の切り替え | 運営管理者とサポート |
| GET | `/v1/ops/tenants/:id` | 会社の詳細（概要・利用状況の 12 か月・稼働・シートの氏名とロール・履歴）。開いたことを記録に残す | すべて |
| GET | `/v1/ops/templates` | 公開を申し込まれたクルーと取り下げの頼みの受け付け（出した会社は出さない。決めてから 30 日を過ぎたものは中身を消す）と、クルーの利用動向（`stats`。数だけ）。確かめ待ちのものには `problems`（載せられない問題）・`flags`（インジェクションの印）・`crewId` を添える。仕様書 第54.7.3節・第50.19.10節 | すべて |
| GET | `/v1/ops/templates/:id/download` | 届いたクルーをファイル（`.m2ext`）で受け取る（運営の操作の記録 `template.download`）。`npm run crews:add` に渡す | すべて |
| POST | `/v1/ops/templates/:id/decide` | 受ける・断る（`decision`: `accepted`／`rejected`。断るときは `reason` が要る）。出したものを受けるときは `destination`（`community`／`template`）と `name`（置く名前。省けば届いた名前）。取り下げの頼みを受けると下げる。出した会社の管理者に知らせる | 運営管理者 |
| GET | `/v1/ops/learning` | 秘書の学びの週ごとの数（ベータテスト。本人が共有を頼んだ人だけ。種類ごとの直しの数と頼んだ数だけで、名前・直しの文・中身は返さない。仕様書 第11.13.7節） | すべて |
| GET | `/v1/ops/tool-gaps` | 道具の足りなさ（直近 90 日の、種類と道具ごとの回数と、記録のあった会社の数。会社の名前は返さない。仕様書 第54.4.8節） | すべて |
| GET | `/v1/ops/tenants.csv` | 会社一覧の CSV（書き出したことを記録に残す） | すべて |
| GET | `/v1/ops/health` | 全体の状態だけ（どの画面にも出す警戒の帯のため。第23.8.7節「警戒のときの知らせ」）。運営のプロセスは、`M2O_OPS_ALERT_WEBHOOK` があれば同じ判断を 5 分ごとに行い、警戒を Google Chat か Slack へ知らせる | すべて |
| GET | `/v1/ops/server` | サーバー全体の稼働状況と社外バックアップの様子（毎晩のバックアップの結果・置き場の中身の一覧・戻せる範囲・変更の記録を送った様子・更新の前の戻す点・次の予定。第20.4.6節・第23.8.7節「控えの様子」）と、入口の守りと VPN の様子（`edge`。CrowdSec・国の遮断・WAF・証明書・WireGuard の数。VPS の `m2office-edge-status` が書くファイルを読むだけ。第23.8.7節「ネットワークの様子」）と、全体の状態（`health`。平常・注意・警戒、対応が要るもの（すること・手順付き）、区分ごとの札。core の `opsHealth` が決める。第23.8.7節「全体の状態」） | すべて |
| GET | `/v1/ops/runtime` | 稼働環境（仕様書 第8.6.7.1節。決めた関数 `ops.runtime_beats()` で読む）。データベースの大きさと接続の数・上限も返す | すべて |
| GET | `/v1/ops/runtime/samples?days=1\|7` | サーバーの資源の推移（使っている割合 % と通信の速さ Mbps）と、直近 24 時間の通信量の合計（`net`。バイト）、業務の待ちの推移と余力の判断（`queue`。core の `capacityView`）。仕様書 第23.8.7節「機械の資源の図」「ネットワークの様子」「業務の待ちと余力」。決めた関数 `ops.runtime_sample_points()`・`ops.runtime_net_total()`・`ops.run_queue_points()`・`ops.capacity_week()` で読む | すべて |
| GET | `/v1/ops/help?q=` | 運営者のヘルプの章の一覧（運営者マニュアル `docs/ops-manual/`。`q` で題と本文を絞り込む。置き場は `OPS_MANUAL_DIR` で変えられる）と、「PDF で読む」の本（`books`）。仕様書 第23.8.16節 | すべて |
| GET | `/v1/ops/help/:id` | 運営者のヘルプの 1 章（本文は Markdown。「第 N 章」は `NN-名前.md` へのリンク） | すべて |
| GET | `/v1/ops/help/images/:name` | 運営者マニュアルの図（`docs/ops-manual/images/` の SVG だけ。スクリプトと外の読み込みを止める `Content-Security-Policy` を付ける。仕様書 第23.8.16節「図」） | すべて |
| GET | `/v1/ops/help/pdf/:name` | ヘルプの「PDF で読む」（`server-admin-manual.pdf`・`ops-manual.pdf` だけ。仕様書 第23.8.16節） | すべて |
| GET・POST | `/v1/ops/incidents` | 障害・計画停止の一覧 ／ 起こす（`title`・`impact`（`down`・`degraded`・`maintenance`）・`body`・`tenants`（無ければすべての会社）・`startedAt`）。対象の会社の管理者に知らせる（仕様書 第16.11.3節 G-9） | すべて |
| POST | `/v1/ops/incidents/:id/update`・`/v1/ops/incidents/:id/close` | 経過を知らせる ／ 終える（復旧・計画停止の終わり。`endedAt` を渡せる） | すべて |
| GET・PUT | `/v1/ops/settings/operator` | 運営主体の設定（第23.8.14節） | 見る: すべて・変える: 運営管理者 |
| GET | `/v1/ops/settings/ai` | 運営の AI の設定（いま効いている鍵の出どころと末尾 4 文字・入れた日時と人・上限・今月の運営の鍵の費用）。鍵の値は返さない（第23.8.14節） | すべて |
| PUT・DELETE | `/v1/ops/settings/ai/key` | 運営の鍵を入れる（Gemini に試して、通ったときだけ暗号化して保存）・削除する | 運営管理者 |
| POST | `/v1/ops/settings/ai/test` | いま効いている運営の鍵で Gemini に問い合わせる | すべて |
| PUT | `/v1/ops/settings/ai/limits` | 会社ごとの上限の既定と、運営の鍵の全体の月の上限（円。空なら決めない） | 運営管理者 |
| GET | `/v1/ops/signup` | 申し込みの設定と、いま数えている会社の数（第23.3.1節） | 見る人 |
| PUT | `/v1/ops/signup` | 申し込みの設定（受付・受け付ける会社の数の上限 `maxTenants`（0 は上限なし）・利用規約の版と本文）。本文を変えて版を変えなければ 400 | 運営管理者 |
| GET | `/v1/ops/demos` | 体験の一覧（相手の情報と数・出し方）・既定・入口と申し込みの画面の URL・体験版全体の今月の AI の利用（第23.3.2節） | すべて |
| POST | `/v1/ops/demos` | 体験を出す（ゲストの ID とパスワードを 1 度だけ返し、相手に送る案内の文を添える） | 運営管理者・サポート |
| POST | `/v1/ops/demos/:id/extend`・`/password`・`/end` | 期限を延ばす（1 回に 7 日まで）・パスワードを出し直す（ログイン状態も切る）・早く終える（体験用の会社をすぐ消す） | 運営管理者・サポート |
| PUT | `/v1/ops/settings/demo` | 体験版の日数と AI の上限の既定と、自分で申し込む体験の設定（`selfSignup`・`dailyLimit`・`monthlyAiCapJpy`。省けば今のまま） | 運営管理者 |
| GET・PUT | `/v1/ops/tax-rates` | 消費税の税率の表（法令の表の 1 つ。第15.1.1.1節）。運営が直していなければ同梱の表と `bundled: true`、全社の下書きの数 `drafts`。PUT は行をまとめて置き換える（直した行と足した行は出典の URL と確認した日が要る。予定を確定にした行は会社の管理者に知らせる） | 見る: すべて・変える: 運営管理者 |
| GET・PUT | `/v1/ops/settings/google-deadline` | AI の Google の接続を MCP に切り替える期限の日（`deadline`: `YYYY-MM-DD`。仕様書 第14.3.6.3節）。操作履歴に残る | 見る: すべて・変える: 運営管理者 |
| GET・PUT | `/v1/ops/settings/google-limits` | AI の Google の接続（MCP）の、会社・製品ごとの 1 日の上限と、人の頼みごとに残す分（`daily`・`reserve`。仕様書 第14.3.6.8節）。見回りの間隔は、この数と人数から決まる。操作履歴に残る | 見る: すべて・変える: 運営管理者 |
| GET | `/v1/ops/google-agents` | 各社の、AI の Google の接続の準備の様子（状態・AI 用のクライアントの有無・つないでいる人数と許可した人数・確かめた日時・7 日でいちばん多い日の回数。仕様書 第14.3.6.3節）。人の名前と中身は返さない | すべて |
| GET | `/v1/ops/law-watch` | 制度の見張り（仕様書 第59章）。見つけた変更（税率の案といまの表との比べ・AI の見立て・会社の決まりの部品・急ぐか `urgent`・会社の画面に出ているか `gap`・開発に渡す指示文と Issue の画面 `dev` つき）・見る先の様子・法令の表の更新待ち・次の版の様子 `next`・これから 3 か月で変わるもの `ahead`・画面から入れる給与の表 `entries`・本体の表と値が違うもの `conflicts`・前の見回り | すべて |
| POST | `/v1/ops/law-watch/run` | 今すぐ見回る（202。終わりを待たない。動いていれば 409） | 運営管理者 |
| POST | `/v1/ops/law-watch/changes/:id/status` | 見つけた変更を `dev`（開発に回す）・`done`（対応した。数と作りの変更・開発に回したものは `note` にわけが要る）・`ignored`（関係なし。`note` にわけが要る）・`open`（戻す）にする | 運営管理者 |
| POST | `/v1/ops/law-watch/sweep` | AI が関わらないと見立て、片付けてよいと決まったものを、まとめて片付ける。`ids` に挙げたものだけ。片付けた数を返す | 運営管理者 |
| POST | `/v1/ops/law-watch/changes/:id/reflect` | 消費税の税率の案を税率の表に入れる。公式のページと見比べた印 `checked: true` が要る。案・成立の段階は「予定」で入る | 運営管理者 |
| POST | `/v1/ops/law-watch/tables/:id/enter` | 公式のファイルから作った給与の表の案を入れる（仕様書 第59.12.5節）。見比べた印 `checked: true`・見比べた案の指紋 `hash`・1 つずつ見比べた数 `eyes` が要る。運営管理者が 2 人以上なら確かめ待ち（`waiting: true`）。案が作り直されていれば 409 | 運営管理者 |
| POST | `/v1/ops/law-watch/tables/:id/confirm` | もう 1 人の運営管理者が見比べて、計算に使い始める。入れた本人は 409 | 運営管理者 |
| POST | `/v1/ops/law-watch/tables/:id/send-back` | 確かめ待ちの表を案に戻す | 運営管理者 |
| GET | `/v1/ops/law-watch/tables/:id/usage` | その表で確定した給与のある会社の数 | 運営管理者 |
| POST | `/v1/ops/law-watch/tables/:id/withdraw` | 入れた表を取り下げる（`note` にわけが要る）。その表で確定した給与のある会社の、人事の担当に知らせる | 運営管理者 |
| GET | `/v1/ops/law-watch/tables/:id/export` | 入れた表を、本体に足すファイル（名前と中身）にする | 運営管理者 |
| POST | `/v1/ops/law-watch/changes/:id/bulletin` | 変更から、会社に知らせる文を AI が下書きする（仕様書 第59.12.7節。運営の鍵を使う）。案・成立の段階のもの、もう文のあるものは 400 | 運営管理者 |
| PUT | `/v1/ops/law-watch/bulletins/:id` | 文を直し、日付と数を元の文と突き合わせ直す。見ていた文の `updatedAt` が要る（その後に変わっていれば 409） | 運営管理者 |
| POST | `/v1/ops/law-watch/bulletins/:id/send` | 会社に知らせる。見比べた印 `checked: true` と、見ていた文の `updatedAt` が要る。届いた会社は返さない | 運営管理者 |
| POST | `/v1/ops/law-watch/bulletins/:id/dismiss`・`…/reopen` | 知らせないことにする・案に戻す | 運営管理者 |
| POST | `/v1/ops/law-watch/bulletins/:id/withdraw` | 知らせたものを取り下げる（`note` にわけが要る。届いた会社に、取り消しとわけが届く） | 運営管理者 |
| GET | `/v1/ops/law-watch/bulletins/export` | 知らせた文の全部と、対応待ちの変更のうち会社の画面に出るものを、本体に入れるファイル（`bundled.ts`）にする | 運営管理者 |
| GET | `/v1/ops/status-requests` | 停止・緊急停止・再開の申請（扱いの残っているものと直近 30 日。`?tenant=` で会社を絞る）。`solo` は、見ている運営者が承認できるただ 1 人の運営者か（ADR-0116） | すべて |
| POST | `/v1/ops/tenants/:id/requests` | 停止・再開の申請、緊急停止（すぐ止める。会社へ渡す案内の文を返す） | 停止と再開: 運営管理者とサポート・緊急停止: すべて |
| POST | `/v1/ops/status-requests/:id/decide`・`withdraw`・`confirm` | 承認するか・取り下げ・緊急停止の事後の確認（申請した人は承認と確認ができない。ほかに承認できる運営者がいないときだけ、本文の `soloNote` に 1 人で行う理由を書いて行える。第23.8.6節） | 運営管理者とサポート |
| GET・POST | `/v1/ops/proxy`・`/v1/ops/tenants/:id/proxy` | 代理アクセスの申請の一覧・申請（範囲と理由。第23.6.1節） | 運営管理者とサポート（見るのはすべて） |
| POST | `/v1/ops/proxy/:id/open`・`end` | 許された閲覧の会社の画面を開く URL（1 回だけの 2 分の引換券。申請した運営者だけ）・取り下げと終わり | 運営管理者とサポート |
| GET・POST・PUT | `/v1/ops/operators` | 運営者の一覧・追加・ロールと状態の変更（最後の運営管理者は外せない） | 見る: すべて・変える: 運営管理者 |
| GET | `/v1/ops/audit` | 運営の操作の記録 | すべて |
| GET | `/v1/ops/logs`・`/logs/digests`・`/logs/export` | すべての会社のシステムログ（`tenant` で会社か `system`）・日ごとの改ざんの確かめ・ZIP（全社は 1 日、会社で絞れば 28 日まで）。見た・ダウンロードしたことを残す（仕様書 第16.10.4節） | すべて |
| GET・POST・DELETE | `/v1/ops/evidence`・`/evidence/:id/download`・`/evidence/:id` | 証拠保全の一覧・頼む（`tenantId` が無ければ全体）・ZIP のダウンロード・1 年を過ぎたものの削除（仕様書 第16.10.5節） | 一覧・頼む・ダウンロードはすべて、削除は運営管理者 |

顧客向けの API は、運営主体の設定を決めた関数（`m2o_operator_profile`）で読むだけ（内蔵の拡張機能の「提供」の表記）。

**代理アクセス（第23.6.1節）**: 顧客向けの API の `POST /v1/auth/proxy-exchange` が引換券を閲覧だけのログイン状態（Cookie `m2o_proxy`）に換える。利用者の確認（`authenticate`）は、このログイン状態の要求を範囲ごとの見るだけの道（`proxyAllowed`）に限り、閲覧のたびに会社の監査ログに `proxy.view` を残す。業務の結果まで許されたときは許した管理者として見て、`GET /v1/runs/:id` はその人が依頼した実行だけを返す。会社の管理者は `GET /v1/admin/support`・`POST /v1/admin/support/:id/approve`（期限 1・4・24・72 時間）・`deny`・`revoke` で扱う。

## 関連文書

- 仕様書 第13章 プラットフォーム API とエコシステム
- [ADR-0002 API フレームワークに Hono を採用する](../../docs/adr/0002-api-framework-hono.md)

## 申し込みの口（第23.3.1節）

`signup.` のホストだけで受ける別のプロセスです（開発は 3103 番）。書き換える要求は同じ所のページからだけ受けます。

| 方法 | 道 | 内容 |
|---|---|---|
| GET | `/v1/signup/status` | 受付の様子（`open`・上限に達したか `full`・規約の版）・ログインした人 |
| GET | `/v1/signup/terms` | 利用規約の版と本文（申し込みのページのダイアログで出す。第23.3.1節） |
| GET | `/v1/signup/subdomain?name=` | サブドメインの空き |
| GET | `/v1/signup/challenge` | ロボットよけの問題 |
| GET | `/v1/signup/auth/google/start`・`/v1/signup/auth/callback` | Google のログイン（Google Workspace のアカウントだけ） |
| POST | `/v1/signup/auth/exchange`・`/v1/signup/auth/dev-login`・`/v1/signup/auth/logout` | ログイン状態を作る・消す |
| POST | `/v1/signup/provision` | 会社を稼働中で作る（本文 `subdomain`・`name`・`termsVersion`・`challenge`）。同じ送り元から 1 時間に 5 件まで |
