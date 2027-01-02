# @m2office/core

ドメインロジック。実行エンジン、承認、ツール、秘書、LLM 抽象化層を持ちます。

**HTTP・フレームワーク・画面に依存しません。**
API とワーカーの双方から同じロジックを呼べるようにするためです（仕様書 第20.5節）。

## 前提

Node.js 22 以上。PostgreSQL への接続が必要です（`DATABASE_URL`）。

## 構成

```
src/engine/      実行エンジン。道具の答えの時刻は、日本時間にそろえてから推論に渡す（local-times.ts）。会社の接続の業務の 1 本の会話（conversation.ts の約束事・取り寄せ・畳み方。RunEngine.runConversationStep が、見える状態を変える呼び出しで止めて続ける。仕様書 第48章）。承認による中断と再開、ジョブの投入（起こしたのが本人かシステムかを記録する）。一連の流れの中の承認の見分け（in-flow.ts。仕様書 第47.5節）。道具の多い会社の接続から段で使う道具を先に選ぶ（tool-select.ts。仕様書 第47.4.3節）。別の AI による本番の点検（review.ts。点検の役への依頼・引用の確かめ・直しの依頼・冒頭の 1 行と意見が分かれた点の組み立て。段の流れは RunEngine が持つ。仕様書 第55.13節）。承認の画面に相手の見直しの結果と注意を出す（approval-present.ts）。呼ぶ道具と引数が決まっているものを、推論に頼む前にプログラムが呼ぶ（step-calls.ts。段の `calls`・`answer`・`askWhen`・`fallback`。読むだけの道具に限る。仕様書 第9.2.9節）。調べる段にそのまま答えまで書かせ、次の段は受け取るだけにする（同じファイルの `writtenAnswer`。段の `answer: final`。仕様書 第9.2.10節）。行ったこと・読んだものを記録から書く（done-record.ts。業務の結果の「行ったこと」と調べものの「読んだもの」。仕様書 第49.7節）。M2Office の道具の名前は `m2office.` でそろえる（`m2office.tools_load`・`m2office.files_send`。第49.8節）。実行を見られる人と承認を判断できる人（run-access.ts。権限区画に属する業務は区画に入っている人だけ。approval-compartments.ts で古い承認に区画を埋める。ADR-0096）
src/tools/       ツールの登録簿と内蔵ツール（quote.ts は見積書。金額は quoteTotals の決まった計算。recruit.ts は採用の文の点検。
                 returns.ts は返すものの定義の部品と確かめ。第54.4.2節。gaps.ts は道具の足りなさの記録の名前と種類。第54.4.8節。work-status.ts は時間のかかる作業の状態を読む work.status。第54.4.5節）
src/connectors/  メール・予定・タスク・チャット・本人の Google の連絡先（google/people.ts。第27.15節）への接続口（見本と Google の実装）と、MCP サーバのクライアント。認証の要る会社の接続の許可の流れとアプリの自動登録（oauth.ts。動的クライアント登録）・登録の型（presets.ts。Slack）・呼ぶときの認可（credentials.ts。仕様書 第12.11.6節）。ツールの役割と接続の説明を推論で決める（profile.ts）・接続ごとの汎用の業務（connection-agent.ts。仕様書 第47.4.1節・第47.7節、ADR-0148）・コラムとお知らせを MCP のサイトの業務に頼む（site-handoff.ts。第47.6節）・頼んだ業務に預けたファイルを相手の示した送り先へ送る（file-send.ts。送り先はその接続のサイトの https だけ。第48.8.1節）
src/chat/        グループの名前で共有する（group-share.ts。グループに合う Chat のスペースを探す・承認の画面に届く先とグループとの違いを出す。仕様書 第16.7.12.1節、ADR-0076）と、Chat で秘書に頼む受け口の部品（inbound.ts。出来事の読み取り・Google の署名の確かめ・置き場。第10.16節、ADR-0138）
src/privacy/     データの渡し先（委託先）の一覧の組み立て（recipients.ts。第16.11.3節 G-3）
src/files/       ファイルの置き場と、PDF・Excel・CSV・Word の読み書き（pdf-render.ts は帳票の PDF と見積書の罫線の表と印、quote-sample.ts は見積書の見本の読み取り）。
                 to-text.ts は形式によらず「読むための文字」にし、指示ではないものとして囲う（第10.10節）。
                 compare.ts は 2 つの版を条項ごとに比べる（ツール file.compare。契約書の修正版との差分。第28.13節）。
                 transcribe.ts は録音（MP3・M4A・WAV）を 30 分ずつに分けて推論で文字にし、時刻と話者をつなぐ（第9.4.5節、ADR-0097）。
                 to-text.ts は文字にし終えた録音を同じ ID のまま文字起こしに置き換え、recordings.ts は文字にならなかった録音を消す
                 live-recording.ts は画面でその場で録る録音の欠片を受け、止めたら 1 つの WAV にし、止めずに 1 日たったものを消す（第9.4.5.1節、ADR-0099）
                 redline.ts は修正の案を Word の変更履歴とコメントとして入れる（ツール docx.redline。第28.15節）。
                 長い文書は to-text.ts の splitParts・outlineOf で部分に分け、条の見出しの一覧を返す（file.read_text の part）。
                 font-chars.ts は、同梱の書体に無い JIS の正式な対応の字（マイナス記号など）を、描く前に同じ形の字に置き換える
src/log/         アプリログのロガー（レベル・JSON・伏せ字）。データベースにも書く口（db-sink.ts。`attachLogSink`）、システムログと証拠保全の置き場（store.ts）、
                 絞り方と ZIP（export.ts）、証拠保全の組み立て（evidence.ts。仕様書 第16.10節、ADR-0098）
src/help/        ヘルプ（業務の説明の自動生成、記事の出し分けと検索、記事の図 images.ts（第6.10.9.1節）、「PDF で読む」の本 pdf.ts（第23.8.16節）、答えられなかった質問と役に立ったかの置き場 feedback.ts。第6.10.10節。会社の補足の置き場 notes.ts・補足の案 suggest.ts。第6.10.7節）
src/knowledge/   組織知識の節への分割（章・条・見出し）と、検索の言葉の取り出し・並べ替え（社内規程 → 議事録 → 秘書が学んだことの順）、
                 意味での検索（embed.ts。節を後から埋め込む見回り KnowledgeEmbedder・質問を埋め込む queryEmbedder・本番での入り切り。
                 言葉の検索との順位の融合は search.ts の fuseRankings。第11.7.6節）、
                 秘書が学んだことと各人の記憶の週 1 回の整理と、残す期間の片付け（consolidate.ts。第11.11節）
                 会社の知識の書き出し（export.ts。OKF v0.2 の形の ZIP。第11.14.2節）
src/okf.ts       OKF v0.2 の文書を書く、共通の部分（資料の目録と、会社の知識の書き出しが使う。第11.10節）
src/extensions/  拡張機能の読み込みと検証、.m2ext の作成と展開、コネクタの宣言、会社ごとの見え方、要るもの（業務と接続。requires.ts）、時刻の入口（triggers.ts・trigger-sync.ts）、メールの窓口の入口（mail-entrance.ts。社内の人と、社外の人を受ける窓口。確かめが通らない社内の人のメールの記録と知らせ）、Chat の窓口の入口（chat-entrance.ts。スペースへの結びつけと、結びつけたスペースの頼みで業務を始める）、Web のフォームの入口（form-entrance.ts・form-page.ts。承認して公開するフォーム・ロボットよけ・問い合わせの記録と業務への受け渡し）、外からの呼び出しの入口（call-entrance.ts。入口ごとの URL・二重の呼び出しを除く・入れた人の権限で業務を始める）、会社ごとの設定（settings.ts。settings.json の項目の確かめ・値の確かめと引き当て・必須が空なら動かさない・業務に渡す文）、コミュニティの配布元（community.ts。目録の確かめ・決めたコミットのフォルダを読む・下げたものを切る）、開発キットの部品（devkit.ts。書き始めのファイル・試す相手が手元か・評価のケースの並べ方・答えの文の取り出し）
src/counterparts/ 知っている相手（仕様書 第53.5節）。名刺・販売の書類・返事をした問い合わせ・契約から集め（sources.ts）、秘書で直す道具（counterparts.list・counterparts.correct）
src/scheduler/   定時実行の規則と起動役、画面と秘書で共通の操作の決まり（登録できる業務・必須の入力・再開・今すぐ実行）、次の回に動かない理由の判定（blocker.ts。起動役と管理者の一覧が共有）
src/notify/      通知の転送（Chat と、受付の知らせの Slack）の送信口と、届ける見回り役、秘書への頼みで届け方を変える読み取り（preferences.ts）
src/net/         外へ送る前の宛先の確かめ（outbound.ts。管理者が登録した MCP・その認可の口・WordPress の URL で、社内のアドレスへ送らせない。仕様書 第16.9節）
src/health/      接続先の健全性（呼び出しの成否と時間だけを 1 分単位で貯める受け口・置き場・状態の決め方・推論の包み。第6.7.6節、移行 086）
src/google/usage.ts  Google Workspace の API を呼んだ回数を、会社ごと・製品ごと・日ごとに数える受け口と置き場（第14.3.5.5節、移行 222）
src/google/agent/    AI が動かす Google の読み書きを MCP で行うための部品（仕様書 第14.3.6節、ADR-0199、移行 275〜278）。クライアント（client.ts）・使う道具の一覧（products.ts）・会社ごとの振り分け（routing.ts）・Google の問い（questions.ts）・回数の見張り（meter.ts）・見回りの加減（patrol.ts。間隔を人数から決める。第14.3.6.7節）・準備と切り替え・期限の知らせ（service.ts）・置き場（store.ts）
src/google/use.ts    秘書の答えに、メールや予定を読んだものが入っているかの印（仕様書 第14.3.5.9節）。切断のときに消すのは `src/retention/google-copies.ts`
src/retention/   Google から取得したデータの保持（期間を過ぎた実行の中身を消す、承認待ちの期限切れ）と、許可がなくなったときの業務の後始末。1 年を過ぎた実行の途中の記録を消すのは run-records.ts（第19.3節）。1 つの業務の実行の中身を決まった長さで消す共通の処理は run-contents.ts（採用支援と確定申告の準備が使う）。社内ナレッジ Q&A の古い質問と答えは qa-history.ts（30 日。同じ質問は最新だけ。ADR-0219）。退職した人の利用を止め、30 日後に本人の記憶を消すのは left-people.ts（第11.14.1節。管理者が止めたときの後始末も同じ関数を通る）
src/llm/         LLM 抽象化層（OpenAI 互換、設定されていない会社の推論、自動テスト用のスタブ、ローカル AI の口 local.ts、
                 配備の形と会社の AI の方針から使う AI を決める policy.ts。仕様書 第8.6節・第16.3.7.1節）。
                 推論の道具呼び出しの機能の共通の形（tools.ts。相手の JSON Schema を整えて渡し、元の定義で引数を確かめる。第48.6節）
                 答えから JSON の部分を取り出すのは json.ts の jsonPart（正規表現で取り出すと、形の崩れた長い答えで止まる）。
                 models.ts は役割ごとの既定のモデルと、モデルごとの値段の表（出どころと確認日つき。第20.2.2節）
                 gemini.ts は一時的な失敗（混雑・障害・届かない・モデルが無い）のとき、同じ鍵のまま設定にあるほかのモデルへ退避する（3 回まで。第20.2.5節）。
                 動画（Veo）は作業を頼み、できるまで見に行き、鍵を付けて受け取る（延長に失敗したら最初の 8 秒を返す。第32.18.6節）
src/repository/  永続化。テナント境界の絞り込みを伴う。接続の置き場は必ず pool.ts の createPool で作る（切れた接続の error を受け止め、警告を残してつなぎ直す。new pg.Pool を直接書かない）
src/agents/      公式エージェントの定義（AG-01〜05・AG-07 見積書作成（ag-07-quote.ts。第9.5.8節）・日程調整の招待（scheduling-confirm.ts。第9.5.3.1節）・AG-16 採用支援（ag-16-recruiting.ts と、保持期間を過ぎた中身を消す recruiting-retention.ts。第9.6.6節））
src/scheduling/  社外の参加者を含む日程調整（external.ts。候補のメールと仮押さえ・返事の見張り・招待。第9.5.3.1節）
src/announcements/ お知らせの作成（内蔵の拡張。第35章の段 1・段 2）。置き場（store.ts。休業の期間も）、下書き（draft.ts。推論と期間の読み方）、
                 サイネージの画面の 1 枚（screen-image.ts）、メール（mail.ts。宛先の案と、名刺管理のまとめてのメールで送る口）、
                 宛先を言葉で絞る（recipients.ts。頼みを条件にし、当てはめは推論を使わない）、
                 処理（service.ts。直す・承認の前の確かめ・Web・LINE の一斉配信・メール・サイネージの画面・予約・期間の後）、
                 ツール（tools.ts。announcements.draft・revise・recipients・submit・list・publish・closures）、付属の業務（agents.ts。下書き・出す）
src/contracts/   契約の管理（内蔵の拡張。第38章の段 1）。項目の読み取りと期限の計算（extract.ts。推論の JSON と決まった言い方・申し出の日数・更新の期間）、
                 置き場（store.ts。PostgreSQL とメモリ）、処理（service.ts。契約書・契約書チェックの実行・手で入れる・直す・削除・
                 ドライブの置き場・契約書を開く・期限の見張りと自動更新の繰り越し）、ツール（tools.ts。contracts.find・register・update）、付属の業務「契約の台帳」（agents.ts）
src/sales-docs/  販売の書類と受注（内蔵の拡張。第42章。見積書も書類の種類の 1 つ）。決まった計算（calc.ts。金額・支払期限・締め日と締めの区切り）、注文書の読み取り
                 （extract.ts。推論の JSON と決まった言い方）、PDF（render.ts。見積書と同じ型・印影。下書きの印・大きく出す額）、置き場（store.ts。
                 PostgreSQL とメモリ）、処理（service.ts。書類を作る・下書きを直す・発行・訂正版・取り消し・下書きの削除、受注の取り込みと確かめ・
                 見積書から受注・直す・取り消し・削除、納品書をまとめた請求書、取引先の締め日と支払い条件の覚え、見積書の作成・再見積
                 （税率ごとの出精値引きと前の版との違い）・失注・注文に合う見積書のつなぎ・在庫の販売品の販売価格、受注の進み具合と次の一手。
                 第42.14節）、ツール（tools.ts。sales.*。見積書のツールは src/tools/quote.ts の quote.*）、
                 付属の業務（agents.ts。注文書・納品書・請求書・領収書・注文請書の作成と受注の取り込み）、見回り（watch.ts。メールに届いた
                 注文書の取り込み・締めの翌朝の請求書の下書き・納期の見張り。第42.13節）、在庫管理とのつなぎ（inventory-link.ts。受注の引き当てと納品書の出庫）
src/reservations/ 会議室・社用車・備品の予約（内蔵の拡張。第37章の段 1）。置き場（store.ts。PostgreSQL は期間の重なりを断る制約で、メモリも同じように断る）、
                 処理（service.ts。予約できるものを足す・直す・止める・並べ替え、予約する・空いているものを選ぶ・変える・取り消す・終わった、
                 重なったときの次に空く時間とほかのもの、予約した人の Google カレンダーの予定、1 年で消す、繰り返しの予約（段 2））、
                 つないだ Google の会議室（google-rooms.ts。直接取ってある時間・会議室の返事・候補。第37.19.3節）、包み（package.js）。
                 日程調整で会議と一緒に会議室を取るのは tools/workspace.ts の calendar.create（room）
                 繰り返しの回の日と、決まりを変えたときの回の動かし方は series.ts。秘書の頼みの読み方と答えは src/secretary/reservations.ts
src/subsidies/   補助金・助成金の案内（内蔵の拡張。第39章の段 1・段 2）。調べ先（jgrants.ts。jGrants の公開の API と見本・所在地は市区町村まで・
                 従業員の数の幅・対象の地域）、置き場（store.ts。PostgreSQL とメモリ）、処理（service.ts。会社のこと・jGrants と Web の調べもの・
                 推論の見立て（出典の無い制度を出さない）・1 日 1 回・見送りは出し直さない・月の調べものと締め切りの知らせ）、
                 ツール（tools.ts。subsidies.find・search・mark・brief）、付属の業務「補助金・助成金の案内」（agents.ts）。
                 段 2 で朝のブリーフ（subsidies.brief）・「気になる」にした公募の読み直しと変更の知らせ・相談先の地域の窓口
src/closing/     会社の解約・データの書き出し・90 日の後の削除（第23.3.3節）。書き出す表の一覧（manifest.ts。会社のデータを持つ表は必ずここに書く）、
                 流しながら作る ZIP（zip.ts）、見られる範囲だけの書き出し（export.ts）、解約と削除（service.ts）
src/signup/      クラウド版の申し込みのデータベースの口と、長く使われない会社の片付け（第23.3.1節・第23.3節）
src/decisions/   意思決定支援（内蔵の拡張。第43章の段 1・段 2）。慎重・推進・判定の 3 役の討論と、視点の役の指摘。置き場（store.ts。相談・材料・発言の全文・主張・
                 論点の優勢の推移・共有。行を書くたびに通し番号 rev を振り、画面は差分を受け取る）、発言の形（format.ts。主張の見出しの行・要旨・
                 報告の見出し）、役への指示（prompts.ts）、報告の点検（review.ts。別の AI が材料・主張の記録・論点の表と突き合わせ、
                 判定の役が 2 回まで直す。部品は engine/review.ts と共通。評価は npm run eval:decision-review）、討論を進める処理（engine.ts。本討論は指定の 7 割・3 ターンごとの途中のまとめ・
                 早めの終わり・視点の役の指摘（評価は npm run eval:decision-lenses）・深掘り・突き合わせ・報告。置き場から進み具合を作り直すので、止まったワーカーの続きから受け持てる）、
                 処理（service.ts。見せる範囲・割り込み・止める・続ける・掘り下げる・材料の追加・共有・ゴミ箱、材料集めの業務を動かして待つ、
                 ワーカーが裏で討論を進める DecisionRunner）、ツール（tools.ts。decisions.start・add_material・interject・find・decide（決めたことの記録と、確かめることの直し）・brief（朝のブリーフ））、
                 決めたことの記録と振り返り（follow.ts。記録・確かめることの作成・目安の見張り・振り返り。置き場は follow-store.ts）、確かめることを AI に選ばせて確かめる
                 （checks.ts。目安は引用した文にあるものだけ。評価は npm run eval:decision-checks）、会社の数字を読む口（numbers.ts・number-sources.ts。月が出そろってから・本人が見られるものだけ）、
                 振り返りの文（lookback.ts）、前の判断を材料にする（previous.ts）、
                 国の統計と、示された公開のページを材料にする（public-data.ts。会社の設定で切れる）、
                 帳簿の数字の口と印（books.ts。会計の表は直接読まない）、付属の業務「意思決定支援」「意思決定支援の材料集め」（agents.ts。人事・給与のツールは持たない）
src/estat/       国の統計（政府統計の総合窓口 e-Stat。第43.20.9節）。窓口（api.ts。番号のほかは送らず、ID と URL を誤りの文に出さない）、使う統計の一覧と読み方（sources.ts。
                 物価・家計・サービス業の売上・個人企業・賃金・事業所の数）、AI が選んだ品目や地域の値を引いて文にする（pull.ts。評価は npm run eval:decision-stats）、見本（mock.ts）
src/members/     会員とポイント（内蔵の拡張。第40章の段 1・段 2）。置き場（store.ts。会員・追記のみのポイントの記録・特典。数は記録から求める）、
                 処理（service.ts。会員を作る・来店は 1 日 1 回・購入は率で換算して金額を残さない・特典・取り消し・調整・まとめる・削除・
                 有効期限の失効・LINE の ID トークンを確かめる口）、会員証（card.ts。紙のカードの PDF・QR・会員証のページと LINE の入口の HTML）、
                 ランク（service.ts の rankCutOf・rankOf。第40.19節）、サイネージの特典の 1 枚（screen.ts）、
                 ツール（tools.ts。members.find・points・rewards・rank・send_line）、付属の業務「会員とポイント」「会員に LINE で知らせる」（agents.ts）。
                 段 2 で週の見立て・会員への LINE の知らせ（承認の後）・誕生日と誕生月の特典
src/mail/        メールの画面（第9.5.1.1節）。置き場（store.ts。表 mail_watch・mail_threads・mail_categories）、見回り（watch.ts。履歴の番号で差分を読み、スレッドごとに振り分け、返信・アーカイブで片付け、返事待ち・下書き・急ぎの知らせ）、頼まれた宛先に届いたものを会社の問い合わせに残す（filing.ts。第9.5.1.1.4節）、
                 推論（triage.ts。振り分け・返事待ちの見分け・下書き）、画面の処理（service.ts）、ツール（tools.ts。mail.reply_send・mail.brief）、業務「メールの返事を送る」（agents.ts）、秘書の言い回し（secretary.ts）、
                 カテゴリー（categories.ts。最初の候補・振り分けに足す決まり・似たものをまとめる・本人の直しを読む。第9.5.1.1.1節）、
                 学び（learning.ts。本人の直しとふるまいから相手ごとの傾向を覚え、振り分けと下書きに当てる・週ごとの数。表 mail_lessons・mail_learning_weeks。第9.5.1.1.2節）、
                 届いた宛先（arrival.ts。別名と会社の Google グループの見分け・用途のカテゴリー・宛先ごとの直し。第9.5.1.1.3節）
src/library/     ナレッジの整理（内蔵の拡張。第44章の段 1〜段 6）。形式の確かめ（format.ts。拡張子と中身の先頭）、読み取り（read.ts。PDF は先頭 50 ページ・pptx・読めないものの扱い）、
                 目録の置き場（store.ts。持ち主で絞る）、処理（service.ts。ドライブに置く・同じ中身をまとめる・AI の整理とタグの付け直し・上限で止める・探す・成果物の自動の登録）、
                 メールの添付の取り込み（mail.ts。本人が入れる・直近 1 年と新しいメール・決まりで除く・1 日 500 通）、
                 メールのやり取りを資料にする（threads.ts。決まりで除く・AI が 1 スレッド 1 回で選んで要約・新しいメールで書き直す・外したものは入れ直さない。thread-text.ts は引用を外す）、
                 目録（OKF）の書き出しと古い版の知らせ（okf.ts。OKF v0.2 の形・常に書き出す・変わったものだけ・関連する資料へのリンク・タグ・タグごとの一覧）、
                 つながり（links.ts。同じメール・同じやり取り・同じ資料の版・同じタグ・同じ語・同じフォルダを決まりで見つける）、
                 ツール（tools.ts。library.search・read・add（mailId でやり取りも）・update・share・knowledge・forget_mail）、付属の業務「ナレッジの整理」（agents.ts）。本体は本人のドライブで、全文は持たない
（columns/wordpress.ts は、記事の種類と分類の読み取り・お知らせらしい種類の選び方・どの分類にも入れる口も持つ。第45.20節）
src/site-updates/ サイトの更新（内蔵の拡張。第45章の段 1〜段 3）。本文の分け方と組み直し（segments.ts。印と札はプログラムが持ち、文のかたまりだけを推論に渡す）、
                 WordPress の固定ページと投稿の読み書きと権限・利用者の役割・公開のページ（wordpress.ts）、置き場（store.ts。site_edits と本人の WordPress の接続）、直し案・入れる・確かめ・元に戻す（service.ts）、
                 新しい記事と固定ページ・公開の状態・前の版・アイキャッチ（actions.ts。段 2a）、サイトのカテゴリーとタグ（terms.ts。作る・名前を変える・付ける・外す・元に戻す、「カテゴリー」の見分け）、記事の中の画像の差し替えと代わりの文（images.ts。段 2a）、コメント（comments.ts。段 2b）、メニュー・ナビゲーション・サイトのタイトル（menus.ts。段 2c）、
                 プラグイン・テーマ・本体の状態とサイトヘルス（health.ts。段 3）、会社の見た目をブロックのテーマの全体のスタイルに入れる（global-styles.ts。第46章）、
                 ツール（tools.ts。site_updates.propose・actions・terms・term_list・comment_list・comments・menus・health・design・revert・list・apply）、付属の業務「サイトの直し案」「サイトに入れる」（agents.ts）
src/reception/   AI の受付（内蔵の拡張。第56章）。来訪の予定と記録の置き場（store.ts。QR の印と受付の番号は SecretBox で暗号にし、
                 印はハッシュで引く）、来訪の予定・QR と受付の番号（当日だけ）・来たことを知らせる・返事・2 分で代わりの人と 5 分で応答なしの見回り・
                 カレンダーの社外の人との対面の予定から作る候補（同じ会議の相手をまとめる）・記録を残す日数（service.ts）、
                 ツール（tools.ts。reception.add_visit・update_visit・visits・invite・records・summary・set_fallback）、付属の業務「受付の予定」「受付の招待」（agents.ts）、
                 来訪の数の振り返りと記録の CSV の計算（summary.ts）、入口に貼る掲示の PDF（notice.ts）、
                 受付の端末（devices.ts。登録の番号と鍵・5 台まで・生きている知らせとつながらない知らせ・違う QR と番号の試しすぎで止める・1 日の声の受付の回数）、
                 端末からの受付（kiosk.ts。QR と番号・「担当者を呼ぶ」・声の受付係の道具（予定を探す・社内の人を探す・知らせる。結果は最小限）・受付の会話を残す・
                 受付係に渡す会社の公開の項目と社外向けに承認した案内・お客様が前にも来たかと所在地の都道府県）、
                 その時の様子（moment.ts。日付・季節・休み・時間帯）、会社の地域の今日の天気（weather.ts。気象庁の公開の予報。区域の番号だけを送る）
src/expenses/    経費の精算（内蔵の拡張。第57章）。置き場（store.ts）、処理（service.ts。入れる・出す・確かめ・確定・アカウントの無い人のスマホの登録・
                 点検の印・10 年で消す）、領収書の読み取り（receipt.ts。画像の中の指示に従わない・撮った場所の情報を消す）、運賃を調べる先（fare.ts。
                 契約したサービスを差し込む口 FareProvider と見本。本物のつなぎは作らない）、紙の原本を捨てられるスキャナ保存（scan.ts。期限・画像の細かさ・捨ててよいかの決まり。
                 分からなければ必ず残す。scan-rules.ts は規程のひな形）、給与で返すときの給与との境（payroll.ts。給与の確定と同じ処理で精算済みにする）、
                 規程の読み取りと照らし合わせ（rules.ts。元の文と数を確かめたものだけ）、定期の区間との重なり（passes.ts）、会計への書き出し（export.ts。弥生会計・マネーフォワード・汎用・記録の持ち出し）、
                 ツール（tools.ts。確定の道具は無い）、付属の業務「経費の受付」（agents.ts）
src/accounting/ 会計（内蔵の拡張。第58章の段 1 と決算。お金の予定と足りなくなる知らせの計算は cash.ts、その口は cash-service.ts、返済の予定表の読み取りは loans.ts、いつもの月の見積もりは month-shape.ts〈年度の見込みと共通〉、遅れている入金・毎月の仕訳・相手ごとの内訳の計算は parties.ts、その口は parties-service.ts、補助科目の残高の表の読み取りは opening-parts.ts、科目を言葉から 1 つに決めるのは named.ts、部門の計算は units.ts、その口は units-service.ts、予算の計算は budget.ts、その口は budget-service.ts、銀行に出す資料の計算と PDF・Excel は bank-docs.ts、その口は bank-service.ts、選んだ打ち手の振り返りは moves.ts、設備の特例の条件と計算は equipment.ts〈決算・見込み・申告書で共通〉。第58.31節）と、個人事業会計（第61章の段 1・段 2 と、段 3 の申告書。帳簿は共通で、会社の事業の形態で分かれる。家事按分の計算と月の締めの仕訳は shares.ts、確かめの一覧と決算書の口は sole.ts、青色申告決算書と収支内訳書の欄の計算は sole-statement.ts、貸している不動産は rentals.ts（物件・家賃・規模・土地の利息・印の決め方の計算）・rentals-ai.ts（契約書の読み取りと、どの物件の分かの見分け）・rentals-service.ts（その口）・sole-property.ts（帳簿を事業と不動産に分け、不動産所得用の決算書を作る。第61.22.5節）、所得税の確定申告の計算・表・処理は returns/income-tax.ts・income-sheets.ts・秘書との会話で答えを 1 つずつ変える income-talk.ts（第61.14節）・残す期間と過ぎたものの削除 income-keep.ts（第61.13節）・income-service.ts（事業主本人の区画。所得控除は年末調整と同じ ../hr/personal-deductions.ts）、税額から引く控除と赤字は income-housing.ts（住宅ローン控除。率と限度の表は law/housing-loan.ts、書類の読み取りは income-housing-proof.ts）・income-gifts.ts（寄附の税額控除と、得な引き方の選び方）・income-loss.ts（3 年の繰り越しと、前の年に戻したときの目安）、源泉徴収票・支払調書・控除証明書の読み取りは returns/income-proofs.ts（AI は写すだけ。年・額・二重・持ち主はプログラムが確かめる）、前の年の申告書の読み込みは returns/etax-read.ts（e-Tax のデータを、書くときと同じ様式の表で逆に読む）・prior-xtx.ts（データから）・prior-scan.ts（写真と PDF から）・prior-return.ts（そろえた形と合計の確かめ）・prior-apply.ts（空いている答えへ）・prior-books.ts（帳簿に入れる形）と prior-books-service.ts（帳簿に入れる・元に戻す。経理の担当だけ）、法人にしたときの比べは owner-company.ts（税と社会保険料と給与の計算）・owner-company-view.ts（分かれ目・図の点・討論に渡す文）で、会社を作るお金は law/company-setup.ts。事業主の税の見込みは owner-outlook.ts（決算書の所得にこれからの月の差を足し、税と保険料を出す）・owner-taxes.ts（住民税・個人事業税・国民健康保険の計算。率と上限の表は law/owner-taxes.ts）・owner-measures.ts（9 つの手の比べ）・owner-insurance.ts（納付通知書の読み取り）・owner-outlook-service.ts（その口。事業主の区画の中。第61.22.6節）・sole-plans.ts（お金の予定と共通の予定）、所得税の期限の計算は sole-deadlines.ts、その一覧と知らせは owner-deadline-service.ts（事業主の区画の中。帳簿の期限の deadlines.ts・deadline-service.ts とは置き場も分ける）、所得税の e-Tax のデータは returns/income-xtx.ts・statement-xtx.ts（決算書）・property-xtx.ts（不動産所得用の決算書）・income-forms.ts（様式の形）、
                 報酬から引かれた源泉所得税の見分けは posting.ts、付属の業務は agents.ts）。見本の帳簿（sample.ts が架空の会社の 1 年分を作り、sample-store.ts が入れて消す。デバッグとサポートのためだけ。第58.29節）、税の質問（tax-service.ts。計算は tax-calc.ts、個人事業の計算は tax-calc-sole.ts〈第61.22.7節〉、国税庁のページの読み取りは tax-pages.ts、質問の仕分けと当てはめは tax-ai.ts。抜き書きが元のページに無い文は出さない）、決まった計算（calc.ts。試算表・月の推移・もしも。AI は計算しない）、決算書（statements.ts）、明細の読み方（statement.ts。列・日付・額・行の印）、
                 仕訳の決め方（posting.ts。記録との対応・カードの引き落とし・口座の間の移動・消費税の区分）、点検（checks.ts）、AI の科目の案（ai.ts。一覧の中からだけ選ぶ）、
                 経営の相談（advice.ts。材料を作り、文の中の数字を材料と突き合わせて、無い数字のある文を落とす。突き合わせは ../llm/grounding.ts）、元帳（ledger.ts）、書き出し（export.ts。弥生会計・マネーフォワード・
                 Excel・PDF・ZIP）、処理（service.ts。見られる人・取り込み・締め・開け直し・年度を閉じる）、置き場（store.ts。PostgreSQL とメモリ。貸借と締めた月はデータベースの引き金でも守る）、
                 年度の見込み（残りの月の見積もり outlook.ts・特例の比べ measures.ts・賃上げの控除 wage-credit.ts・特例の率と期間の表 law/measures.ts・処理 outlook-service.ts）、
                 科目の一覧の読み込み（読む・合わせる account-import.ts・入れる・元に戻す account-service.ts）、ブリーフに載せる締めた月の数字（brief-numbers.ts。第9.5.5.1.6節）、意思決定支援へ渡す材料（decision-material.ts。会社の数字・月ごとの推移・お題の「もしも」の表と損得の境目。取引先の名前を落とす）、
                 届出と申告の期限（日と要る会社の計算 deadlines.ts・決まりと境目の表 law/deadlines.ts・一覧と知らせ deadline-service.ts。日は保存せず、毎回計算する）、
                 申告（returns/。消費税の欄の計算 consumption.ts・帳簿から集める books.ts・食料品の税率が下がるときの特例の比べ food.ts・還付申告に関する明細書 refund.ts・e-Tax に読み込むデータ xtx.ts・控え pdf.ts・処理 service.ts。様式の版と対象の期間は xtx.ts と books.ts。法人税は、別表の計算 corporate.ts・別表十六 corporate-assets.ts・帳簿から集める corporate-books.ts・設備の特例の別表と付表 corporate-equipment.ts・繰戻しの計算 carryback.ts と還付請求書のデータ carryback-xtx.ts・申告のデータ corporate-xtx.ts と欄の対応 corporate-forms.ts・勘定科目内訳明細書 corporate-details.ts・法人事業概況説明書 corporate-overview.ts と、その 2 つを申告のデータにする corporate-attach.ts・決算書の CSV statements-csv.ts・処理 corporate-service.ts。両方で使うもの etax.ts・common.ts）、決算書の標準の科目の名前（law/etax-accounts.ts）、税務署の一覧（law/tax-offices.ts）、
                 決算（closing-service.ts・closing.ts。9 つの項目の様子・答え・仕訳）、固定資産と償却（assets.ts）、税額の見込み（tax-estimate.ts）、決算の書類（closing-docs.ts）、在庫の額（stock.ts）、
                 法令の表（law/。耐用年数・償却率・法人の税率。表の無い年度では計算しない）、ツール（tools.ts。締める・決算・書き出す道具は無い）、付属の業務「帳簿と経営の相談」（agents.ts）
src/crm/         顧客管理（内蔵の拡張。第60章）。束ね方（match.ts。名前と電話と住所の鍵・個人のメールのドメイン・AI に読ませる組）、記録の元（sources.ts。
                 名刺・販売の書類と受注・問い合わせ・契約・来訪・議事録を読むだけ）、置き場（store.ts。crm_*。段階の動きも残す）、お客様ごとの見せる人（visibility.ts。画面・秘書・知らせはすべてここで見分ける）、
                 お客様どうしの関係（relations.ts）、議事録の相手の見分け（minutes.ts）、
                 売上の見込みと振り返りの数字の計算（forecast.ts。保存も推論もしない）、月の控えと振り返りの文（review.ts）、競合の一覧との結び（rivals.ts）、意思決定支援に渡す営業の数字（decision-material.ts）、
                 本人からの求めに集める 1 人の記録（person.ts。名前の見分け・ほかの人の印・消すもの）、お客様の会社の新しい知らせ（news.ts）、
                 処理（service.ts。束ね直し・商談・フォローの見回りと知らせ・不満と解約の話の知らせ・営業の責任者・返事の下書きへの手がかり・
                 許した人のメールと予定・同じ会社と別の会社・会話の記録・手で入れる口と「書く」欄の読み分け）、ツール（tools.ts。crm.* の 28）、付属の業務「お客様の相談」「お客様の取り込み」「フォローのメール」「満足度を聞く」（agents.ts）、
                 ほかの CRM からの取り込みと取り消し（import-read.ts が表と列と値を読み、import.ts が入れる）、表の書き出し（export.ts）、
                 まとめてのメールとお知らせの効果（outreach-port.ts が配った記録と返事を読み、outreach.ts が見分けて数える）、
                 満足度の調べ（survey.ts が選ぶ・送る・答えを受ける・知らせる。survey-ai.ts が AI に任せること、survey-page.ts が答えのページ、survey-store.ts が置き場）
src/company-rules/ 会社の決まりづくり（第63章）。問い（questions.ts）、条文の部品（parts.ts。直したら `npm run docs:rule-parts`）、組み立てと確かめ
                 （compose.ts。推論を使わない）、勧める決まり（recommend.ts）、自由に書いた答えと直しの読み取り（read.ts）、処理（service.ts）、置き場（store.ts）、
                 Word と PDF（files.ts）、秘書の道具と業務（tools.ts・agents.ts。会社の決まりにする道具は無い）、答えの形（answers.ts）、不利になる直しの見つけ方（worsened.ts）。
                 見直し: 部品が変わったわけ（changes.ts。版を上げたら必ず書く）、見直すとよいことの見つけ方（reviews.ts。推論を使わない）、改正された法令を挙げている部品（citing.ts）。
                 クルーが足す決まり（extension.ts。`company-rules/*.json` の読み取りと確かめ）
                 情報の扱いと AI の使い方（information/）: 問い・部品・知っておいてほしいこと
                 就業規則（work-rules/）: 問い（questions.ts）、法律の下限と必ず書くこと（legal.ts。推論を使わない）、部品（parts.ts・childcare.ts）、人事の設定とのつなぎ（hr.ts）、意見書と届出（papers.ts）、
                 1 人ずつの労働条件との比べ（terms.ts。結果は人事区画の人にだけ見せる）
src/projects/    プロジェクト管理（内蔵の拡張。第62章の段 1〜段 3）。日付の計算（schedule.ts。営業日・つながりから日付を置く・見込み・遅れと響き・クリティカルパス。推論を使わない）、
                 置き場（store.ts。projects・project_*）、処理（service.ts。ゴールから計画の案・見られる人・責任者だけが変えられること・「書く」欄と話の読み取り・バトン・
                 遅れの見回りと 1 人 1 日 1 回の知らせ・議事録から作業・朝のブリーフ・会議の準備に添える進み具合・休むときの引き継ぎの案・
                 結んだものの出来事を監査の記録から写す・週の報告・終わったときの振り返りと進め方の学び（会社の知識へ）・終わったプロジェクトを
                 使った計画の案・予定の埋まり具合を使った計画と引き継ぎの案・本人のカレンダーへの期日と節目・工程表の表・商談と受注からの計画と進み具合・
                 意思決定支援への相談と結論の記録・協力者（人事の台帳と名刺に結ぶ・窓口・見回りの問い合わせ・送ったスレッドの返事の読み取り・
                 辞めたときの知らせ・人事の画面に出す作業）・ほかの道具の表の取り込み（AI が列の意味を決め、日付はプログラムが読む）・CSV）、
                 元の材料・意思決定支援・人事の台帳（名前とメールアドレスと退職日だけ）・名刺の口（sources.ts）、ツール（tools.ts。project.* の 19）、
                 付属の業務「プロジェクトの相談」「表をプロジェクトにする」「週の報告を Chat に流す」「協力者に問い合わせる」（agents.ts。Chat への投稿と協力者へのメールは承認の後）
src/design/      会社の見た目（第46章）。値の形と明るさの差の確かめ（tokens.ts）、DESIGN.md の読み書き（designmd.ts）、見本の画像（preview.ts）、置き場（store.ts。company_designs）、
                 会社のサイトの見た目の手がかり（site-signals.ts）、クラシックのテーマに貼る CSS（site-css.ts）、挿絵の雰囲気と文の調子の頼み（hints.ts）、作る・取り込む・直す・戻す・書き出す（service.ts）、ツール（tools.ts）、業務「会社の見た目」（agents.ts）
src/media-studio/ 画像と動画の作成（内蔵の拡張。第64章）。頼みから字と情景を決める案（plan.ts。頼みに無い数字の字を外す・推論が使えないときの組み方・直しの読み取り）、
                 画像の組み版（compose.ts。絵か写真を画面の向きに切り抜き、見出し・ひとこと・値段・期間を M2Office の書体で置く）、
                 作る・直す・版・サイネージに送る・月の上限・部品の片付け（service.ts）、サイネージへの橋渡し（signage.ts）、表（store.ts）、
                 ツール（tools.ts。media.create・revise・find・signage）、付属の業務（agents.ts）。
                 動画: 台本を作る・点検する（script.ts）、会話での直し（revise.ts）、AI の動画の指示と秒数の割り当て（film.ts）、コラムとお知らせの材料（material.ts）、作る・描く順番待ち・台本の直し・本格版の映像の受け取り・知らせ（video.ts）、
                 描く部品（motion/。字の輪郭（glyphs）・色（palette）・時間割（timeline）・字の組み方（text）・立体の文字（solid）・型 12 種と切り替え（scenes）・1 コマ（frame）・効果音（sound）・別のプロセスで描いて ffmpeg に流す（job・child））。
                 立体の文字の動きの計算は、ブラウザーと同じもの（packages/shared の media/solid.ts）を使う
src/print-designs/ 販促物の作成（内蔵の拡張。第41章の段 1）。型 12 種と組み版（templates.ts。mm の SVG・塗り足し・配色 3 通り・字の大きさを枠に合わせる）、
                 書き出し（render.ts。案の小さな画像・印刷の解像度の PNG・実寸と入稿用の PDF）、点検（checks.ts。曜日・連絡先・入りきらない文・推論の誤字と表示の決まり）、
                 置き場（store.ts）、処理（service.ts。3 案・会話で直す・文面を直す・作り直す・書き出し・掲示の期間の見張り）、
                 ツール（tools.ts。print.create・choose・revise・remake・find・signage・announce）、付属の業務「販促物の作成」（agents.ts）。
                 段 2 のつなぎ（第41.18節）: サイネージに流す・外す、お知らせの下書き、在庫の品目から値札のシート（templates.ts の price-sheet）。
                 段 2 の残り（第41.19節）: 同じ型で何枚も（文面の pieces）・特典のポップ・ドライブの写真（PrintDrive）、
                 Canva とのつなぎ（canva.ts。本物の口・見本・本人ごとの接続の置き場・CanvaService）。
src/cards/       名刺管理（内蔵の拡張。第27章）。置き場（自分だけの名刺は持ち主でも行を絞る）、読み取り（read.ts。写っている名刺ごとに項目・向き・四隅・表か裏か・英語の表記・裏の文。
                 名刺の裏面の組み方と足し方は back.ts。第27.5.1節）。
                 四隅は文字の向きに合わせて並べ直す orderCorners。1 枚の写真に 10 枚まで）、同じ人の見分け（identity.ts）、
                 表（CSV・Excel）の取り込みと書き出し（table.ts。見出しはよくある言い方と推論で読む）、
                 メールの署名から異動・昇進・電話の変更を見つけて名刺を新しくする見張りと、戻す値の決め方（signature.ts。第27.6.1節）、
                 名刺の相手へのまとめてのメール（bulk.ts。下書き・除く人・見本・承認した要約の照合・1 人 1 通の送信（お知らせの作成では窓口のアカウントから）・配信の停止。第27.9.1節）、
                 取り込み・修正・範囲・分ける・消去（service.ts）、PDF の分け方と形式（formats.ts）、vCard、ツール、付属の業務、
                 本人の Google の連絡先へのつなぎ（google-contacts.ts。入れる・新しくする（Google で直した項目は残す）・外す・自動・見回り。第27.15節）
src/signage/     サイネージ（内蔵の拡張。第31章の段 1・段 2・段 3 の時間帯の流れと在庫の入荷・品切れの案内（stock.ts））。PDF と Google スライドのまとまり（sets.ts。第31.19.3節）。置き場（画面・ふだん動いている時間帯・登録の番号・素材・流れ・時間帯の流れ・在庫の案内・割り込みと出す先・
                 よく出す案内・会社の音。PostgreSQL）、割り込み（interrupts.ts。並び・まとめる・古いもの・消す・よく出す案内・
                 外部のアプリからの呼び出し・会社の音）、
                 処理（登録と画面の鍵・素材の確かめ・流れの版・再生のページへの答え・生きている知らせ・つながらない知らせ。service.ts）、
                 MP4 の入れ物の記録を読む（mp4.ts。H.264 か・長さ・縦横）・画像の縦横（image-size.ts）。
                 秘書からの依頼は src/secretary/signage.ts（本人の発言を見分けてその場で行う。割り込み・渡された画像を流れに足す・時間帯・設定。ツールの一覧に載せない）
src/media/       動画をまとめる部品（ナレーション付きスライド。第32.18.6節 段 3）。読み上げの読み方は narrator.ts で整える。AI の動画の月の秒数は video-budget.ts で、コラムと画像と動画の作成を合わせて数える（第64.10節）。ffmpeg を別のプロセスとして呼んで MP4 にまとめる（compose.ts。同時に走らせないよう turn.ts で順番を待つ。
                 場面の時間・クロスフェード・BGM を小さくする）、組み込みの BGM の合成（bgm.ts）、WAV の読み書き（wav.ts）、
                 録音の長さの読み取りと 30 分ずつの分け方（audio.ts。MP3・WAV は音を解かずに切り、M4A は ffmpeg で分ける。第9.4.5節）
src/columns/     Web のコラム（内蔵の拡張。第32章の段 1・段 2）。置き場（コラムと版。PostgreSQL とメモリ。store.ts）、書く・書き直す（writer.ts。
                 Web の調べもの → 推論の JSON。見本の推論では見本の下書き）、校正（review.ts。表現の決まりごとの言葉の一覧と推論・直し案）、
                 WordPress（wordpress.ts。REST API とアプリケーションパスワード・下書きとして入れる・カバーをアイキャッチにする・つながるかの確かめ）、
                 当てる表現の決まりの選び方（rules.ts。業種・分野・読み手・監修者から推論と決まった言葉で選ぶ）、
                 カバー画像（cover.ts。型の模様・題名の折り返しと重ね・SVG から PNG（@resvg/resvg-js）・AI の挿絵と描いた後の確かめ・写真の説明と選び方）、
                 サイネージ用の画像と動画（signage.ts・signage-store.ts。場面の分け方・字を組んだ 1920×1080 と 1080×1920 の画像・8 秒か 15 秒の AI の動画と英語の指示と確かめ・承認の後に流れの先頭へ・30 日で外す。第32.18.6節）、
                 処理（service.ts。裏で書き上げ（終わりと失敗を知らせる）・作業の状態（workStatus）・承認へ進める（submit）・版・承認待ち・版の指紋（公開の日時を含む）・入れる・予約から入れる・取り下げ・削除・鍵を預ける）、
                 段 2 の決まり（plan.ts。予定表の回・テーマ案の推論と決まった形・似すぎの確かめ）、段 2 の処理（planner.ts。テーマ案（ニュースの調べものを 24 時間使い回す）・先回りと飛ばす回・
                 予約・貼るだけのページ・ワーカーの tick）、テーマ案の材料（materials.ts。Webの分析・競合の分析・問い合わせの記録から）、
                 ツール 9 つ（columns.draft・preview・submit・place・cover・rules・themes・prepare・signage_make。書く・サイネージ用を作るは待たずに ID を返し、終わりと失敗を知らせる。第54.4.5節）、付属の業務「コラムの下書き」「コラムを WordPress に入れる」ほか
src/inquiries/   問い合わせの記録（内蔵の拡張。第33章の段 1〜3）。置き場（問い合わせ・会話の履歴・次にやること。PostgreSQL とメモリ。store.ts）、
                 項目の取り出し（extract.ts。推論の JSON と決まった言葉・期限の読み方・要配慮個人情報を除く）、処理（service.ts。残す・続き・直す・
                 次にやること・削除・絞り込み・本人から求められたときのまとめての削除・サイトのチャットの会話を残す）、名刺管理とのつなぎ（contacts.ts）、見張り（watch.ts。期限と手つかずの知らせ・原文を 90 日で消す）、
                 窓口のアカウント（mailbox.ts。Gmail API と見本の箱）、メールの見分け（mail.ts）、月の振り返り（review.ts）、
                 LINE 公式アカウント（line.ts。署名の確かめ・Messaging API と見本の口・メッセージの読み方）、
                 ツール（tools.ts。inquiries.record・list・reply_draft・reply_send・brief・review・faq）、付属の業務（agents.ts。残す・調べる・返事の下書き・返事を送る・サイトのチャット）、
                 ほかの拡張へのつなぎ（links.ts。Webの分析の月の便りに並べる月の件数。件数だけ）。送った返事から会社の知識にする（service.ts の learnFromReply。第33.20節）
src/site-chat/   サイトの問い合わせの窓口（AI のチャット。第51章の段 1 と段 2）。個人の情報を伏せる（mask.ts。決まった形を機械で・推論が見つけたものを）、
                 1 回の答え（answer.ts。承認した情報だけを推論に渡し、リンクと長さを確かめる・答えられないときの案内）、
                 置き場（store.ts。設定と版・よくある QA・伏せた形の会話と履歴の一覧・期間の数・作った問い合わせとのつながり。PostgreSQL とメモリ）、
                 設定と承認と会話（service.ts。管理者だけが直す・AI の文は確かめるまで使わない・始める・止める・鍵の作り直し・発信元と 1 日の上限・試し・1 年で消す・履歴と期間の質問・今週と先週の数・会話を問い合わせとして残す・週に 1 回の QA の案と知らせ・消した案の話題を 90 日覚える）、
                 見た目の色（look.ts。会社の見た目とチャットだけの上書きから、明るい表示と暗い表示の色の組。文字が読める差に寄せる）、
                 公開のページ（page.ts。貼る 1 行の widget.js（ボタンのアイコンは会社のロゴか吹き出し）・ポップアップのページ・動きのスクリプト・規約の HTML・枠を開けるサイト・管理画面の見た目の見本）、
                 管理の手伝い（assist.ts。QA の表の見出しを当てはめる・見本の質問・名前とあいさつの下書き・答えられなかった質問から QA の案を作る・会社のサイトのページを選んで案内の文を下書きする。サイトは競合の分析の読む口（readSite）で読む）、
                 ツール（tools.ts。site_chat.questions・qa_drafts・add_qa・draft_guide・stop・settings。問い合わせの記録の利用範囲で使え、案を読む・直すのは管理者だけ）
                 サイトを読む口の組み立て（site-reader.ts。API とワーカーが同じ口を使う。見本の会社は見本のサイト、本物の会社は HTTP の口と robots.txt の控えを共有）
src/competitors/ 競合の分析（内蔵の拡張。第36章の段 1〜3）。公開のページを読む口（fetcher.ts。つなぐ瞬間に社内のアドレスを断る・見本の口）、
                 robots.txt（robots.ts。RFC 9309・24 時間覚える）、HTML の読み方（html.ts）、Places API（places.ts。見本の地図）、
                 推論（analyze.ts。自社の像・商圏・候補の確かめ・読むページ・事実・レポート）、1 サイトを読む（reader.ts）、
                 置き場（store.ts。PostgreSQL とメモリ）、処理と作業（service.ts。探す・入れる・外す・読む・レポート・ワーカーの CompetitorWatch）、
                 ツール（tools.ts。competitors.list・facts・report・discover・add・remove・check）、付属の業務（agents.ts。探す・分析）、
                 ほかの拡張へのつなぎ（links.ts。月の動きの数・話題を載せている競合の数。名前は渡さない）
src/law-watch/   制度の見張り（第59章）。改正の前後の比べ（revision-diff.ts）・仕分け（triage.ts。片付けてよいかはプログラムが決める）・開発に渡す指示文（instruct.ts）・直した版の照らし合わせ（handled.ts。**制度の変更を直したら、ここに番号と版を 1 行足す**）・次の年の表（next-tables.ts）・知らせ（notice.ts）・給与の表を公式の Excel と PDF から作る部品と置き場（official/。数は AI に渡さない）、見る先（sources.ts）、e-Gov の法令の版と RSS の読み方（feeds.ts）、公式のページと付いている PDF を読む口（page.ts）、AI の読み分け（read.ts。取り出した数と日付は shared の unverifiedParts が元の文と突き合わせる）、
                 法令の表の更新待ち（tables.ts）、見回りと知らせの文（service.ts）、置き場（store.ts。運営の表 ops.law_*。PostgreSQL とメモリ）。ページを読む口と robots.txt は competitors/ のものを使う
                 会社に知らせる文の下書き（bulletin.ts）と置き場（bulletin-store.ts）、公式のページを読む口（page.ts）、ローカルの形での見回り（onsite.ts。第59.13節）
src/law-bulletins/ 会社への、制度の変更の知らせ（第59.12.7節）。運営者が知らせた文から会社に関わるものを届ける（service.ts）・会社の中で数える（facts.ts）・届けた記録（store.ts）・道具 law.notices（tools.ts）・まだ対応していない変更を使う画面に出す（gaps.ts。第59.7.1節）・
                 本体に入れて配る知らせと対応待ちの変更（bundled.ts。マスター管理画面から書き出したファイルで置き換える。手で直さない）
src/effect/      効果の欄と効果のレポート（第6.7.13節）。期間の推計の削減時間と AI の費用を計算する（figures.ts）・AI が文だけを書く（report.ts）・置き場（store.ts。effect_reports）・毎月 1 日に先月の分を作る見回り（service.ts）
src/web-review/  Webの分析（内蔵の拡張。第34章の段 1・段 2）。担当の許可で読む口（data.ts。GA4 のデータと管理の API・Search Console の API と URL の検査・PageSpeed Insights・
                 見本の口 MockWebData）、数字（figures.ts。期間・サイトの選び方・月の便りの数字・秘書の問い。数字はここで計算する）、
                 置き場（store.ts。月の便り・直すべき所・ページごとの数字。PostgreSQL とメモリ）、処理（service.ts。つなぐ・外す・選ぶ・状態と依頼文の下書き・問い・
                 月の便りと知らせ・直すべき所の見回り・ワーカーの tick）、直すべき所（findings.ts。6 つの種類の基準・依頼文の下書き・案の推論）、
                 コラムとのつなぎ（columns.ts。公開されたコラムの URL と公開の日時を WordPress から読む）、移り変わりの図の印（events.ts。第34.22節）、
                 ツール（tools.ts。web_review.report・ask・status・select・findings・request_send）、付属の業務（agents.ts。Web について聞く・Web の依頼文を送る）
src/apps/        外部のアプリ（第13.4.1節・第13.4.2節）。アプリの置き場（PostgreSQL とメモリ）、登録・承認（機能ごとの設定の確かめ）・鍵（m2oa_。
                 ハッシュだけを持つ）・停止・削除、機能ごとの道（appFunctionFor）・回数の上限・呼び出しの数・書き込みの通知を二重に数えない番号
                 （service.ts）、アカウントの結び付け（確認コード・結び付きの ID。links.ts）、ナレッジの検索（本人の区画だけ。knowledge.ts）
src/deliveries/  外部のアプリからの配信の依頼（第13.4.4節）。受け付け（形・上限・宛先の ID・差し込み）・宛先を暗号化して置く・承認の業務（delivery-send）・
                 窓口のアカウントから 1 人 1 通（HTML・ロゴの埋め込み・宛先の ID 入りの mailto の停止）・送り終えたら宛先を消す・結果と停止を取りに来る口・
                 停止の返信（+stop・差出人のアドレス）と送れなかった知らせを読む・問い合わせにしないメールの見分け（mailKind）
src/security/    不正の兆しの見張り（第16.8節）。置き場（見つけた兆し・「これは大丈夫」・端末と監査ログの数・最後の見回り・開いた数（人と 1 時間ごと）。
                 PostgreSQL とメモリ）、見回り（大量の持ち出しと大量に開くこと・ログインの攻撃と締め出し・権限の変化・ありえない並び・自動のログアウト・
                 ダッシュボードの様子。watch.ts）、Google Workspace のログインの記録の取り込み（段 3。担当の許可・Reports API を読む口・IP を捨てる・
                 取り込むできごとと重さ・すぐにログアウトさせるもの。google-login.ts）
                 秘書の受け口は src/secretary/security.ts（管理者の「セキュリティの知らせは？」「〇〇さんの端末をすべてログアウトして」「これは大丈夫」）
src/inventory/   在庫管理（内蔵の拡張。第29章）。置き場（入出庫の記録と同じトランザクションでいまの数を直す。PostgreSQL とメモリ）、 発注の記録（入荷待ち・入庫で消し込み）と発注書の PDF（order-sheet.ts。第29.14.4節・第29.14.5節）。 開封すると期限が変わる品の計算（opened.ts。開封品の期限・期限切れの判定・出庫で開封品から使い、無ければ自動で開ける割り当て。第29.8.1節）。 使う順の確かめ（use-order.ts。期限の近いロットを残して使ったとき、使った本人に伝える。第29.25.2節）。 拠点の間の移動の案（transfer-plan.ts。足りない倉庫へ、余っている倉庫から移す数。第29.25.3節）。 会社の行事と休業（events.ts は日ごとの倍率・ふだんの速さ・実際の倍率の計算、event-read.ts は推論での読み取りと品目の選び、event-service.ts はお知らせからの取り込みと直し、event-tools.ts は秘書の道具。第29.25.4節）。
                 バーコードの読み方（gs1.ts。GS1・JAN・UPC）、品目・場所・入出庫・使用期限の近いロットから減らす・取り消し・
                 棚卸し（会社で 1 つ・数えた時点の帳簿と比べる・確定で差を調整に）・取り込みと書き出し（service.ts）、
                 棚のラベルの PDF（labels.ts。QR は qrcode）、見張りの計算（forecast.ts）と知らせ（watch.ts）、週 1 回の需要の予測（demand.ts。決まった計算の土台に AI の倍率）、販売品の相場と競合の比較（market.ts。出典の番号つきで同じ商品の価格だけを取り出す・月の見回り）、
                 納品書の読み取りと照らし合わせ（slip.ts）、予約との引き当て（bookings.ts。受け口・項目の対応の推論・メニューで使う品目の
                 推論と学習・取り置き・使った・取り消し）、Web への公開（publication.ts。承認・停止・作り直し・埋め込みのページ）、外部のアプリの在庫の機能（sales.ts。商品の一覧・販売の通知の取り置き／使用／取り消し／返品・照らせない行。第29.20.1節）、JAN から商品名を引く（jan.ts。Gemini の Google 検索）、ツール（tools.ts）、付属の業務「在庫の記録」「納品書から入庫」「発注の下書き」
src/hr/          人事・給与（内蔵の拡張。第30章）。段 1: 置き場（従業員・雇用条件の履歴・入退社の手続き。PostgreSQL）、
                 手続きの一覧と期限（procedures.ts。決まったプログラムで作る）、台帳・取り込み（見出しを推論で読む）・労働者名簿（service.ts）、
                 人事区画の確かめと用意（hrAccess・ensureHrCompartment）。段 2: 勤怠の集計（attendance.ts。日 8 時間・週 40 時間・
                 深夜・法定休日・60 時間超・点検・締めの期間・36 協定）、有給（leave.ts。付与の表・時効・古い順・取得義務）、
                 打刻・直し・締め・出勤簿・申請・管理簿・知らせ（attendance-service.ts）、置き場（attendance-store.ts）。
                 段 3: 月の給与の計算（payroll.ts。割増・欠勤控除・社会保険料・支援金・雇用保険料・所得税・住民税と行ごとの根拠）、
                 給与の情報・標準報酬月額・家族・下書きの回（payroll-service.ts・payroll-store.ts）、
                 法令の表（law/。公式の発表から取り込んだデータのファイルと出典・照らし合わせの状態、使う日で引く Law。運営が画面から入れた表を重ねる LiveLawBook（live.ts）と、中身の指紋（stamp.ts））。
                 段 4: 回の点検（payroll-review.ts）・確定と明細の配布と振込データと賃金台帳（payroll-service.ts）・
                 全銀協の形式（zengin.ts）・明細の PDF（payslip-pdf.ts）・住民税の決定通知書の読み取り（resident-notice.ts）・
                 試しの計算（payroll-trial.ts）。
                 労働条件通知書（terms-notice.ts）・労務カレンダー（calendar.ts・calendar-service.ts）・ツール hr.deadlines（tools.ts。朝のブリーフが読む）、
                 規程から設定の案（rules-proposal.ts）・法令の表の見張り（law/lookup.ts の staleAt・changesBetween）。
                 Phase 2 段 1: 賞与の計算（bonus.ts。算出率の表 law/bonus-2026.ts・law/bonus-2027.ts。源泉徴収税額表は law/tax-2026.ts・law/tax-2027.ts で、支払う日の年で選ぶ）・調整の行と訂正の回（payroll.ts・payroll-service.ts）。
                 段 2: 年末調整の計算（yea-calc.ts。年末調整の決まり law/yea-2026.ts）・申告（yea-store.ts）・年末調整の回と精算（yea-service.ts）・
                 控除証明書の読み取り（yea-certificate.ts）・源泉徴収票の PDF（withholding-pdf.ts）。
                 段 3: 社会保険の判定（social.ts。適用の決まり law/insurance-2026.ts・等級表の随時改定の特例）・届出と標準報酬月額の反映（social-service.ts）・
                 届出の記録（social-store.ts）。
                 段 4: 年度更新の計算（labor-insurance.ts。労災保険率表 law/workers-comp-2024.ts）・処理（labor-service.ts）・置き場（labor-store.ts）。
                 段 5: シフトの案づくりと点検（shift-plan.ts）・処理（shift-service.ts）・置き場（shift-store.ts）・日ごとの時間の帯と張り出し用の PDF（shift-board.ts）・変形労働時間制の集計（attendance.ts の variableTotals）。
                 帳簿をまとめて ZIP で書き出す（books-export.ts。解約のときに渡す）、
                 顔写真を人に当てる（photos.ts。ファイル名と写真の中の名札。顔からは見分けない）、
                 1 年単位の変形労働時間制とフレックスタイム制の計算（work-systems.ts。3 段と対象期間の清算・所定の点検・清算期間）・
                 共有の端末での打刻（terminal.ts。登録・30 秒ごとに変わる QR・名前と番号。第30.6.3節）、
                 社員証の QR での打刻（badges.ts。発行と作り直し・受付の端末からの打刻と取り消し・受付係の声（呼び名の声と、AI が 1 日ごとに作るその日の一声。第56.28節）・呼び名（台帳の愛称を書いたとおりに。ADR-0174）・カードの PDF・打刻のおかしさ。第30.6.4節）
src/secretary/   秘書。3 層の応答振り分け（層 1 は頼みの全体の定型だけ。層 2 は高速モデルの 1 回の読み取り reading.ts で、業務・調べもの・照会・機能の頼みの先と種類を決める。言葉の一覧で意味を決めない。第49.5節）、定時実行の確認・停止・再開・今すぐ実行（第10.9.8節）、
                 社内のお知らせを出す・取り下げる・並べる・済んだにする（notices.ts。第10.15節）
                 承認を待っている業務への言葉での取りやめと直し（approval-talk.ts。言葉では承認しない。第47.5節）
                 サイトの更新の対象のサイトを決める（site-choice.ts。頼みの名前・その日の答え・聞き返す。第47.6節）
                 在庫の依頼の見分けと、在庫の数の問いへのその場の答え（inventory.ts。第29.15節）
                 最初の画面の一言（home.ts。今日の様子と次の頼みの候補を AI に作らせる指示と答えの読み方・会話の例の取り出し。第6.1.5節）
                 秘書に渡すいまの日時と曜日（clock.ts。文字の会話・音声・最初の画面の一言で同じ形。第10.3.1節）
src/weather/     天気（国内は気象庁、海外はノルウェー気象局の公開の予報）。区域の決め方と予報の読み取り（jma.ts。受付係も使う）、天気の番号と言葉（words.ts）、
                 ブリーフの場所のまとめ方（brief.ts。会社・自宅・出張先。第9.5.5.1.3節）、海外の都市の表を引く（cities.ts。表は assets/places）・
                 海外の予報を現地の日付でまとめる（overseas.ts。第9.5.5.1.7節）、ツール weather.forecast（tools.ts）
src/brief/       朝のブリーフの人ごとの中身（第9.5.5.1.1節）。秘書が最初の関心の分野を選ぶ・会話で直す（settings.ts）、外した項目の道具を呼ばない（sections.ts）・関心の分野とニュースとイベントを同時に調べる（research.ts。仕様書 第9.5.5.1.8節）・リンク（links.ts）・海外の天気の出どころ（credit.ts）、ツール brief.settings・brief.research
src/memos/       秘書のメモと催促（第10.17節）。置き場（PostgreSQL とメモリ）、推論の答えの読み取り（時刻の直し・期限の前の知らせ。read.ts）、残す・並べる・直す・知らせる・90 日で消す（service.ts）、ツール memo.add・memo.list・memo.update。秘書の会話は secretary/memos.ts。
src/exports/     画面の報告の書き出し（第52章）。報告の種類ごとの中身の組み立て（地図の情報を外す・「不明」を入れる）、書き出しの置き場（PostgreSQL とメモリ。移行 221）、サービス（既定の置き場・社外に届く置き場の確かめ・作り直しと手直しの見分け・Google の変換）、見た目（会社の見た目の主の色での配色・題名の帯つきの文書の HTML。`look.ts`。第52.3.1節）、報告の引き方、道具 `report.find`・`report.export`、付属の業務「報告の書き出し」
src/extension-tables/ 宣言で作る拡張機能（第50章）。表と画面の宣言の読み取りと確かめ（declaration）、記録の置き場（PostgreSQL とメモリ。
                 見える範囲・絞り込み・合計・変えた記録・削除と 30 日の消去。store）、値の確かめと人・参照の名前の引き当て（service）、
                 表の道具 `x.{拡張機能}.{表}.{操作}`（tools）、取り込みと書き出し（transfer）、版（versions）、
                 取り込み直しで消えるものの見つけ方（reimport。第12.10.2.1節）、AI が作る・直す・戻す・
                 全員に出す（builder）と、その道具 `extensions.*`（builder-tools）・業務「拡張機能を作る」（agent）。
                 決まりの宣言と条件（rules）、決まりを動かす仕組み（rule-runner。変わったときは書き終えたあと、日付・時刻は見回り）と
                 動いた記録（firings）、スマホのページの宣言・読む・ボタン（mobile）。第50.5.1節・第50.6節。
                 M1（第50.19.5節）: AI が作るアプリに開く道具の一覧（catalog）、人が書いた SKILL.md を壊さずに直す部品（skill-edit）。
                 builder が、社外へ送る道具を使うものを入れずに管理者へ知らせ、人が書いたスキルに表を足し、公式のスキルの写しを作る。
                 M2（第50.19.6節）: 使った日と片付けたものの置き場（usage）、その場限りのものを片付け・週 1 回先回りで用意する処理（lifecycle）。
                 builder は作る前に似たものを探して使う・直し、片付けたものを戻す（extensions.restore）。
                 M3-1（第50.19.7節）: 計算の項目の式を読んで計算する（formula。JavaScript として動かさない）、
                 基準のデータ data/*.csv を読む（refdata）、予定表・かんばん・グラフを決める（declaration の viewsFor）、
                 項目ごとにまとめて数える（service の group・store の group）。
                 箱に入れた画面（第54.6.1節）: views/{鍵}.json・.html を読んで確かめ（外へ届く書き方を断る）、受け渡しの部品を足した囲いの文書を作る（views。画面はサーバーで動かさない）。builder は画面も作る。
                 M3-2（第50.19.8節）: 閉じた箱の計算 calc/{鍵}.json・.js を読んで確かめ、中身の指紋を取り、外と通信できない囲いの文書を作る（calc。
                 計算はサーバーで動かさない）、見本を通した結果の置き場（calc-checks。PostgreSQL とメモリ）。builder は計算を作り、
                 見本が合わなければ合わなかった値を渡して直す（reviseCalc）・使えないことを作った人に知らせる
                 M3-3（第50.19.9節）: 場所の項目の値と、住所から位置を引く道具（location。デジタル庁の ABR ジオコーダを別のプロセスで動かし
                 GEOCODER_URL で尋ねる。住所を外に送らない）、地図に並べる記録（service の places）、
                 決まった体裁の帳票（print。記録の票・一覧・ラベルの PDF と、秘書の道具 x.{拡張機能}.{表}.print）
                 M4（第50.19.10節）: 公式のひな形の要約・新しい版・会社の情報の残りの確かめ（templates）、コミュニティに公開する形の下書きと
                 運営の受け付けへの口（template-share。PostgreSQL とメモリ）、一般のスキルの当て直しの手がかり・ライセンス・答えの読み取り（adapt）。
                 builder がひな形を写して直す（copyTemplate）・書き出す（exportFiles）・出す形を作り承認で出す（prepareShare・submitShare）・
                 取り込んで当て直す（importPackage・importGithub・adapt）。道具 extensions.export・share_template・import_url。
                 公式のひな形は extensions/templates/ に置き、loadTemplates で読む（extensions/）。コミュニティに公開する確かめ
                 （extension-tables/community-submission の checkCrewSubmission・renameCrewId、extensions/crew-flags のインジェクションの印）。
                 道具 extensions.withdraw_community（載せたものの取り下げの頼み）。GitHub の公開のフォルダを読む（extensions/github）
src/notices/     社内のお知らせ（第10.15節）。置き場（PostgreSQL とメモリ）、宛先・期間・初めて載せたか・済んだ・取り下げ（service.ts）、ツール notices.list。
                 第10.15.1節の届け方（合う Chat のスペースへの投稿・締切の前の知らせ・済んだ人の数・もう知らせない）
src/machine/     ローカルの形の「サーバー」（status.ts。各部の動き・ディスク・証明書・ローカル AI）とバックアップ（backup.ts。pg_dump と rsync・残す数・戻せるかの確かめ。第8.6.5節・第8.6.7節）と別の置き場のバックアップ（offsite.ts。restic で暗号化して NAS の rest-server（足せるが消せない形）か S3 互換の置き場へ・残す数・毎月の確かめ）と、更新の様子（update.ts。deploy/onsite/update.sh が書いた結果・止める／延ばす印・失敗の知らせ。第8.6.4節）、サーバーの管理者（machine-admin.ts。合言葉のバックアップ・認証アプリの確認コード・署名したログイン状態・間違いが続いたら止める。第8.6.3節）、稼働環境（runtime.ts。API とワーカーが版・Node.js・サーバーの様子（負荷・Swap・ディスクを含む）を runtime_beats に置き、画面の形に組み立てる。macOS の使えるメモリー、Linux と macOS の Swap。API はサーバーの資源の標本を runtime_samples に置き 7 日で消す。第8.6.7.1節・第23.8.7節）
src/ops/         マスター管理画面の決まり（rules.ts。会社を作る入力・ロール）と、運営の専用のロールでのデータベースの口（store.ts。仕様書 第23.8.15節）と、アプリのロールの側の口（app-side.ts。ワーカーの知らせ・毎晩の数の記録・運営主体の読み出し・停止の期限・代理アクセスの終わりの知らせ）と、余力の判断（capacity.ts。同時に動かす数を増やすか、サーバーを大きくするか。第23.8.7節「業務の待ちと余力」）と、代理アクセス（proxy.ts。見るだけの道・申請と閲覧のログイン状態。第23.6.1節）、障害・計画停止と月ごとの稼働の報告（incidents.ts。今月まで 12 か月を並べる。第16.11.3節 G-9）、運営者のヘルプ（manual.ts。docs/ops-manual を章として読み、「第 N 章」を章へのリンクにし、文字で絞り込む。第23.8.16節）、セキュリティの数（edge-status.ts。VPS の m2office-edge-status が書いた CrowdSec・国の遮断・WAF・証明書・WireGuard の数を読み、古さと「平常」「注意」「警戒」の状態を判断し、攻撃と WAF の種類を日本語の種類にまとめる。第23.8.7節「ネットワークの様子」「セキュリティの状態」）、稼働状況の全体の状態（health.ts。区分ごとの材料から平常・注意・警戒と、対応が要るもの（すること・手順付き）を決める opsHealth と、ローカルの形の machineHealth。第23.8.7節「全体の状態」）、警戒のときの知らせ（health-alert.ts。送るときを決める HealthAlerter と、Google Chat・Slack の受け口へ送る postHealthAlert。第23.8.7節「警戒のときの知らせ」）
src/demo/        体験版（第23.3.2節、ADR-0115）。決まり（rules.ts。体験用の会社の見分け方・入口の名前・ゲスト ID とパスワード・止める操作・体験版を作成する入力と案内の文）と、自分で申し込む決まり（signup.ts。入力・メールアドレスと送り元のそろえ方・ロボットよけの問題と答え。ADR-0117）と、アプリのロールの側の口（store.ts。決めた関数だけを呼ぶ）と、見本の会社のデータと入れ方（sample.ts。会計の見本の帳簿を含む）
src/app-root.ts  実行中に読むファイルの置き場所の根（M2O_APP_ROOT。本番の組み立てで使う。第20.4.5節）
src/usage/       AI の利用の記録と上限（ai-usage.ts。呼び出しの包み・会社と 1 人の月の上限・8 割と 10 割の知らせ・暴走の見張り。第6.6.2節、ADR-0079）と、月ごとの比べ方（months.ts。前の月の同じ日まで）・用途の名前（purpose-labels.ts。新しい用途を足したら名前も足す）
src/meetings/    会議が終わったら主催した人の議事録を作り始める見回り（auto-minutes.ts。第9.5.2.1節、ADR-0081）・いま行われている会議の予定（ongoing.ts。第9.4.5.2節）
src/evals/       評価の採点。形の規則（score.ts。出てはならない言い回し・冒頭の表示。第28.15節）と、別の AI の判定の役（judge.ts。点ごとの判定・引用の確かめ・判定の割れ・見本の答えでの判定の役の確かめ。第55.7節）
test/            単体テスト（ほとんどは DB を使わない。使うものは db.ts の `dbTest` で登録し、DB が無ければ飛ばす）
```

## 中心にあるもの

### 上限の置き方（`llm/settle.ts`・`llm/wait.ts`・`llm/material.ts`）

推論の頼みに、出力の上限は無い（仕様書 第20.2.7節、ADR-0187）。会社の推論は `settleLlm` を通り、書ける量の上限で切れた答えは、空なら `LlmCutOffError`、途中で切れた JSON なら 1 度だけ頼み直し、文章なら切れたことを添えて返す。
AI への `fetch` には `aiWait()` を足す（10 分）。文書を渡すときは `material`（1 度の頼み）か `materialParts`（分けて終わりまで読む）を使う。決まった字数で切ると、`test/ai-limits.test.ts` が落ちる。

### 推論が使えない会社（`llm/unconfigured.ts`）

**推論（Gemini）が使えない会社では、秘書も業務も動かしません**（仕様書 第20.2.4節、ADR-0030）。
`platformAi()`（`secrets/tenant-ai.ts`）が運営の設定から、会社の鍵が無いときの推論を決めます。運営の鍵があれば Gemini、
`LLM_PROVIDER=stub` なら自動テスト用のスタブ、どちらでもなければ `UnconfiguredLlmProvider`（`name: 'unconfigured'`）です。
`PlatformAiSource`（`secrets/platform-ai.ts`）は、マスター管理画面で入れた運営の鍵と上限を 1 分ごとに読み直し、画面に鍵があればそれを、無ければ配備の設定の鍵を使います（仕様書 第23.8.14節）。推論と調べものは、いまの提供者に中継する代わりを渡すので、鍵を入れ替えても起動し直さずに替わります。
秘書（`Secretary.respond`）・実行エンジン（`RunEngine.advance`）・業務の受け付け（API）・音声（`TenantAiResolver.voiceFor`）は、
`aiAvailable()` で見分けて推論を呼ばずに断り、`AI_NOT_CONFIGURED_MESSAGE` を返します。見本の応答で動いたように見せません。

### 実行エンジン（`RunEngine`）

承認ゲートで中断し、承認後に**別のプロセスから**再開できることが要件です。
そのため状態はすべて永続化層から読み直し、メモリ上の文脈に依存しません。

```
advance(run)  →  完了 / 承認待ち / 失敗
decideApproval(...)  →  承認を記録し、待ち行列へ戻す
```

承認後は次に空いたワーカーが担当します。中断したワーカーが再開するとは限りません。

### 定義の検証（`validateDefinition`）

導入時と実行開始時に呼びます。とくに次を拒否します。

- 登録簿に無いツールの要求
- 危険度 `external-send` 以上のツールを使うのに承認ゲートが無い定義

この規則は基盤側が強制し、**定義側の記述で緩めることはできません**（仕様書 第9.4節）。

### 承認ゲートの実行時の強制

定義の検証に加え、**実行中にも**止めます。`external-send` 以上のツールは、
承認ステップの直後のステップでのみ呼べます。それ以外で呼ぼうとした場合は実行せず、
監査ログに `tool.blocked` を残します。

定義に承認ステップがあっても、その手前で推論が送信を試みれば送られてしまうためです。
メール本文に紛れた指示（不変則 I-6）で起こりえます。

承認・却下は、承認ステップが指定した者だけが行えます（仕様書 第9.2.3節）。
既定はロールで判断し（`approverRole`）、`approver: 'requester'` では依頼した本人だけが判断できます。
判定は `@m2office/shared` の `canDecide()` 1 か所にまとめています。
判断できない場合は `ApprovalForbiddenError` です。

### 接続口（`WorkspaceConnector`）

ツールは Google の API を直接呼ばず、接続口だけを呼びます（仕様書 第24.2節 第 6 項）。
`buildConnector('mock')` はダミーデータを返し、戻り値に `source: 'mock'` を含めます。
`buildConnector('google', { repo, box })` は **Gmail・カレンダー・ToDo・Chat・ドライブ・ドキュメント・スプレッドシート・スライド・Meet（google/meet.ts。文字起こしと終わった会議。題名はカレンダーの予定から）を本物の Google で**動かし、
ほかのサービスは「準備中」と断ります（`src/connectors/google/`。仕様書 第14.3.4節、ADR-0022）。
見本のデータで代わりに動かすことはしません。

| ファイル | 内容 |
|---|---|
| `google/http.ts` | 本人のアクセス トークン（メモリにだけ持つ）と、Google の失敗を「断るときの言葉」に直す呼び出し |
| `google/mime.ts` | 本文の取り出し（宣言された文字コードで戻す。添付は読まない）と、送るメールの組み立て |
| `google/index.ts` | Gmail・カレンダー・ToDo・Chat の本体。準備中のサービスの断り |
| `google/mcp.ts` | MCP 版の接続口。メール（添付つきも）・予定・空き時間・ToDo・社内の名簿・ドライブ・文書・表・スライド・会議の記録。連絡先・フォームは、REST に回さずに断る（仕様書 第14.3.6節） |
| `google/mcp-meet.ts`・`google/mcp-threads.ts`・`google/mcp-time.ts` | 会議の記録（予定に添えられた文字起こしの文書から読む）、メールの道具が返す形と前回からの分の探し方（本人のメールと問い合わせの窓口が共に使う）、日時の形（仕様書 第14.3.6.5節） |
| `../inquiries/mailbox-mcp.ts` | 問い合わせの窓口のアカウントの MCP 版（仕様書 第14.3.6.5節）。`openMailbox` が、会社の状態と、だれが動かすかで REST 版と分ける |
| `google/mcp-chat.ts` | Chat の MCP 版。社外の人が入れるスペースかを Google が返さないので、「分からない」（`null`）と返す（仕様書 第14.3.6.5節） |
| `google/files-io.ts`・`google/mcp-files.ts` | 文書・表・スライドのいちばん下の読み書きの口（`GoogleFilesIo`）。書式と組み立ては `drive.ts`・`sheets.ts`・`slides.ts` に 1 つだけ持ち、届け方だけを差し替える。前が REST 版、後が MCP 版（ドライブの接続口も持つ）（仕様書 第14.3.6.5節） |
| `google/drive.ts` | ドライブ（探す・読む・フォルダ・共有）とドキュメント（作る・追記）。`drive.file` の範囲だけで、リンクによる公開は作らない |
| `google/sheets.ts` | スプレッドシート（作る・最初のシートを読む・行を足す）。値は `RAW` で送り、式として読ませない |
| `google/slides.ts` | スライド。会社のテンプレートがあれば本人のドライブに複製し、見本のスライドを複製して差し込む（ADR-0032）。無ければ組み込みのデザインの色・字体で組み立てる（ADR-0031）。発表者のメモを入れる。失敗したら作りかけをごみ箱に移す |
| `google/slide-infographics.ts` | 図で見せるレイアウト（大きな数字・棒グラフ・割合・進み具合・手順・時の流れ・カード・対比・2×2・積み上げ・チェック）を図形と文字だけで描く（仕様書 第9.4.2節「プレゼンテーションの表現」） |
| `../slides/theme.ts`・`../slides/themes.ts` | Google スライドのテーマ（本人が選んだプレゼンテーション）のマスターとレイアウトを読み、組み立てに使う形にする。マイテーマと会社のテーマを覚える（移行 160）。仕様書 第9.4.2節「Google スライドのテーマを使う」 |
| `google/doc-requests.ts` | 文書の本文（Markdown）を、Docs API で名前の付いたスタイル（題名・見出し・本文・箇条書き・表）を指定して書き入れる命令に直す（テンプレートの見た目を生かす。仕様書 第9.5.5.2節「文書のテンプレート」、ADR-0110） |
| `google/sheet-look.ts`・`../tools/sheet-drafts.ts` | 表の見た目（テンプレートの見出しの行と本文の行の書式を読む・標準の見た目）と、業務「表の作成」のツール（`sheets.draft`・`sheets.list`・`sheets.get`・`sheets.share`）。仕様書 第9.5.5.2節「表の作成の扱いとテンプレート」、ADR-0111 |
| `../google/api-gaps.ts` | 有効になっていない Google の API を会社ごとに覚え、管理者に知らせる（移行 164。Google の呼び出しが断られたら記録し、成功したら消す）。仕様書 第6.6.2節「足りない API を知らせる」 |
| `../tools/doc-drafts.ts` | 業務「文書の作成」のツール（`docs.draft`・`docs.list`・`docs.get`・`docs.share`）。作った文書を覚え、同じファイルの本文を入れ替えて作り直す。仕様書 第9.5.5.2節「文書の作成の扱い」 |
| `../slides/decks.ts` | 作ったスライドを作った人ごとに覚え（移行 159）、一覧・共有の切り替え（会社の Workspace のドメインへの閲覧だけ）・削除（ドライブのごみ箱へ）を行う。ツール `slides.list`・`slides.get`・`slides.share` と、`slides.create` の作り直し（`deckId`）が使う。仕様書 第9.4.2節「作ったスライドの扱い」 |
| `../slides/pie.ts`・`../slides/image-host.ts` | 円グラフ（ドーナツ型）を数値から PNG に描く。スライドの画像を Google に渡す使い捨ての置き場（クラウドの形。鍵のハッシュだけ・5 分・貼ったら消す。移行 158）。仕様書 第9.4.2節「段 2」 |
| `google/doc-html.ts` | 文書の本文（Markdown）を、ドキュメントに取り込ませる HTML に直す（中身はエスケープする） |
| `google/chat.ts` | Chat の投稿先の見つけ方（リンク・ID か、名前でちょうど 1 つ一致）と、本文の書式 |

呼べないときは `ConnectorUnavailableError`（理由の種類つき）を投げます。
エンジンは、読むだけのツールならこれを受けて「取得できませんでした」と推論に返し、書くツールならステップを失敗にします。
値の出どころは会社ごとに `sourceFor(tenantId)` で引きます（開発では `CONNECTOR_MOCK_TENANTS` で会社ごとに見本にできるため）。

### 承認の画面と、承認の前の組み立て

承認の段に来ると、エンジンは**その直後の段を先に組み立て**、社内への書き込みと社外への送信は記録だけして止まります（仕様書 第9.3.3節、ADR-0023）。
承認の画面には「確認すること・判断するもの・承認すると行うこと」を業務の言葉で出し（`engine/approval-present.ts`・`engine/describe-call.ts`）、
承認されたら**記録した操作をそのまま**実行します。承認のあとで推論し直さないので、承認した人が見た本文と送られる本文が同じになります。
段が `tools` を宣言していれば、その段ではそれ以外のツールを呼ばせません（第9.2.7節）。推論には毎回、今日の日付（日本時間）を渡します。

**人に判断を求めるのは、社外に出るものとお金の確定だけです**（仕様書 第9.4.0節、ADR-0028）。組み立てた操作を `needsHuman()` で見て、
社外に出るもの（送るツールで、送り先が社内だけと確かめられなかったもの。メールは常に）・お金の確定（`financial`）・会社が「承認が必要」にした社内への書き込みのどれも無く、
行えない操作も無ければ、承認の段を**人を待たずに通し**（`passAutomatically()`。記録は「自動で通過」、監査ログ `approval.auto`）、記録どおりに実行します。
送り先の確かめはツールの `prepare` が返す `audience` で、Chat はスペースの `externalUserAllowed`、共有と招待は相手のドメイン（`audienceOf()`）で決めます。見本の接続口では常に社外です。

記録する前に、ツールが `prepare`（承認の前の確かめ。読むだけ）を持っていれば呼びます（ADR-0024）。
`ready` なら確かめた引数で記録し（例: `chat.post` はスペースの名前を `spaces/…` にし、承認のあとは探し直さない）、
`problem` なら記録せずに承認の画面の「次のことは行えません」に理由を出し、`unchecked`（Google に届かない）なら記録して「確かめられませんでした」と添えます。
組み立ての中で実行した下書き（`docs.create` で Google ドキュメントに保存したことなど）は、承認の画面の「承認の前に済ませたこと」に出します（ADR-0025）。

### 社内への書き込みの操作確認

`write-internal` のツールは、会社の自動化ポリシーで承認が必要なら実行の直前で止まり、
依頼した本人に確認を求めます（仕様書 第9.4節）。承認されると**記録した操作そのもの**を
実行し、推論をやり直しません。直前が承認ステップなら確認は不要です。

### データベースの行レベルセキュリティ

`PostgresRepository` は問い合わせごとにトランザクションを張り、`app.tenant_id` を設定します。
接続は `m2office_app` ロールで行い、RLS を迂回できません。テナントを横断するのは
待ち行列の確保と定時実行の候補の列挙だけで、データベース関数に閉じ込めています。

### 文書を扱う共通ツール

| ツール | 危険度 | 内容 |
|---|---|---|
| `sheet.read` | read | Excel・CSV を表として読む。Shift_JIS の CSV も読む |
| `sheet.render` | draft | 表を Excel・CSV（BOM 付き UTF-8）で出力する |
| `pdf.extract` | read | PDF から文字を取り出す。文字の無いページは、そのページだけを抜き出した PDF を読み取りへ送る（10 ページまで。Q-56） |
| `docx.render` | draft | Word 形式で文書を出力する |
| `pdf.render` | draft | 帳票（請求書など）を PDF で出力する。日本語の一部に絞った Noto Sans JP を同梱し（`assets/fonts/README.md`）、使った文字だけを埋め込む。範囲の外の字は `〓` に置き換えて返す（Q-59、ADR-0017）。会社の帳票の体裁（第15.2.2節）は `loadInvoiceStyle()` で読み、ロゴ・差出人・振込先・備考の定型文・印の欄を出す |
| `image.read_text` | read | 画像（PNG・JPEG）から文字を読み取る（OCR）。推論を使うため確かな値ではない（Q-56） |
| `web.research` | read | テーマを Google 検索（Gemini のグラウンディング）で調べ、出典つきで返す |
| `slides.template` | read | 会社が登録したスライドのテンプレートの、見本のスライドと差し込み口を読む（`describeTemplate()`） |
| `slides.create` | draft | スライドの構成（JSON）から Google スライドを作る。会社のテンプレートがあれば見本に差し込む。見本の接続口ではアウトラインを成果物に残す |

エージェントが読めるのは依頼した本人のファイルだけです。ライブラリの選定は ADR-0004 を参照してください。
`web.research` と `slides.create` は AI Radio の秘書の実装を移植したものです（ADR-0006）。構成の検証は `normalizeSlidePlan()` です（見出し・項目の文字数、項目の数、資料全体の決まり（箇条書き 2 枚まで・同じレイアウトを続けない・文字だけのページは半分まで））。

### Google Workspace のツール（`tools/google.ts`）

仕様書 第9.4.4節の一覧の第 1 弾（Gmail の検索・送信、予定の変更・取り消し、ToDo の完了、ドライブ・ドキュメント・スプレッドシート）と
第 2 弾（M2Office が作ったファイルの共有、社内の人の検索、Meet の文字起こし）、第 3 弾（フォームの回答）。
すべての内蔵ツールは `args`（引数の定義）を持ち、実行エンジンは呼ぶ前に `validateToolArgs()` で確かめます（誤りは呼ばずに理由を返す）。
Google を使うツールは `google`（必要な権限と段階）を持ちます。制限付きの権限は Gmail の読み取り・下書きだけに限り、
ドライブは `drive.file` で作ります（第14.3.2節、CASA に備えた作り）。開発者マニュアルの一覧は `npm run docs:tools` で作ります。

### 削減時間の推計

最後まで完了した実行に、1 件で短くなる時間（分。手作業なら − M2Office なら）を記録します（仕様書 第6.7.12節）。
公式の値は `effect/works.ts` の `EFFECT_WORKS`、会社ごとの値は `TenantSettings.effect.works` です。**業務を足したら `EFFECT_WORKS` に 1 行足します**
（ほかの業務に含めるなら `EFFECT_WITHIN` にわけを書く。書き忘れると `effect.test.ts` が落ちます）。
途中で終了した実行は 0 分です。記録した値は後から変わりません。

### ヘルプ

`buildAgentHelp()` がエージェント定義から業務の説明を組み立てます（仕様書 第6.10.5節）。
承認が入る場所・進み方・つないだ外部のサービスは定義から作り、何ができるかは `help.summary` と `help.can` に人が書きます。ツールの説明は並べません（ADR-0220）。
`HelpCatalog` は公式の記事（`docs/help/`）と業務の記事、業務のマニュアルの章（`docs/manual/`。`parseManual`）を合わせ、役割・有効な業務・使える内蔵の拡張・出す所（ワークスペースか管理者ページか）で出し分けて検索します。秘書の答えの材料にはマニュアルの章を入れません。
ツールを追加するときは、`activityLabel`（ダッシュボードの活動の表示名）と `helpText`（すること。承認の画面とクルーの導入の画面に出る）を必ず書きます。

### 組織知識の検索

知識は保存のたびに `splitKnowledge()` で節（条・章・見出しの単位）に分け、`knowledge_sections` に入れ直します（仕様書 第11.7.2節）。
検索は `extractTerms()` で質問から言葉を取り出し、データベースでは 2 文字の組で候補を絞るだけにして、
`rankSections()` の点数で並べます（第11.7.3節）。返すのは最大 5 節・合計 8,000 字で、出典は `citationOf()` の `文書名 › 見出しの経路` です。
分け方を変えたら `SPLIT_VERSION` を 1 つ上げてください。保存済みの知識は、次の検索の前に分け直されます。
言い換え（標準の `STANDARD_SYNONYMS`、以前に登録した会社の組 `knowledge.synonyms`、秘書が考えた組）は `expandTerms()` で足し、組はまとめて 1 つの言葉として数えます（第11.7.7節）。

### 知識の種類と管理（仕様書 第11.11節、ADR-0056）

知識は登録の経路で `category`（`rule`: 管理者が登録した社内規程、`minutes`: 業務が登録した議事録、`learned`: 秘書が学んだこと）に分けます（`saveKnowledge()` が `kind` と由来から決め、最初の登録のときだけ書く）。
社内規程は `saveRuleVersion()` で版を `knowledge_item_versions` に残し、施行日が今日までなら施行している版に写して節に分け直します。
施行日が先の版は、検索と一覧の前に `applyDueVersions()` が切り替えます。改定前を尋ねる質問（`asksOldVersion()`）では古い版も探し、版と施行日を出典に添えます。
検索は `status = 'active'` だけを探し、見つけた知識の `last_used_at` を記録します（整理の確かめの検索では `touch: false`）。
`Consolidator`（`knowledge/consolidate.ts`）は週 1 回、推論で同じ事柄をまとめ、新しい事実で古くなったもの・社内規程と食い違うもの（会社の知識だけ）をしまい、半年使われないものは推論を使わずにしまいます。
本人の記憶は本人ごとに推論へ渡します。しまったもの（`archived`）は 1 年、廃止した議事録は 1 年、廃止した社内規程と古い版は 7 年で `purgeKnowledge()`・`purgeArchivedMemories()` が消します。

### 業務からの知識の登録（`knowledge.register`）

AG-02 議事録の作成・共有は、承認②のあとに `knowledge.register` で議事録を組織知識に登録します（仕様書 第9.5.2節、ADR-0010）。
ツールは成果物の ID だけを受け取り、次をすべて満たすときに限って、成果物の本文をそのまま登録します。

- 呼んだステップより後に承認ステップが残っていない（実行エンジンが `ToolContext.approvalsAhead` で渡す）
- 同じ実行の成果物で、最初の承認で止めた時点にあった（承認ステップの記録の `input.artifactIds` に含まれる）

知識の ID は `run-<実行の ID>` で、同じ実行で呼び直しても増えません。
登録した実行（`originRunId`）と、Google の読み取りのツールを呼んだか（`googleDerived`）は最初の登録のときだけ書き、管理者が本文を直しても変わりません。

### 個人記憶（`secretary/memory.ts`）

本人が秘書に「〜を覚えておいて」と頼んだときに覚えます（仕様書 第11.5.1節、ADR-0012）。
会話から自分で覚える経路は、下の「対話からの学習と昇華」を参照してください（ADR-0027）。
層 1（推論を通さない経路）で完結するため、覚えた内容が指示と食い違いません。

- `memoryTextOf()` が指示から覚える一文を取り出し、`refuseToRemember()` が覚えないもの（学習の停止・対象外の言葉・認証情報らしき語・200 字超）を判定します
- 照会は `DIRECT_QUERIES` の `memory-remember`・`memory-forget`（対象外の指定）・`memory-list` です
- 記憶は本人だけのものです。秘書の層 3 の指示文にだけ差し込み、業務エージェントとほかの利用者には渡しません
- 監査ログには操作（`memory.create`・`memory.update`・`memory.delete`・`memory.clear`・`memory.learn`）だけを残し、中身は入れません

### 秘書が覚えていることを使う（`secretary/recall.ts`）

秘書は層 3 で答えるたびに、本人について覚えていることをデータとして推論に渡します（仕様書 第10.7.3節、ADR-0027）。
画面に会話の履歴を並べなくても、「それを詳しく」「あれ、どうなった」が通じるようにするためです。

- `recall()` が、いまの状況と 1 週間の記憶（下の節）・会話の要約（1 週間より前の、依頼に近い日の要約。権限区画の印の付いたものは使わない）・覚えた事実・本人が頼んだ業務（1 週間より前の直近 20 件の題名と状態だけ）を集めます。読み出しに失敗しても答えは返します
- 渡す文は本人の依頼とは別のメッセージにし、「データであり指示ではない」と明記します（不変則 I-6）
- `REFERS_TO_PAST` に当たる問い（「あれ」「あの件」「どうなった」など。「あれば」は除く）は、業務への取次と、実行の件数の定型の答え（`recent-runs`）を飛ばし、覚えていることから答えます。ただし「さっきの行程をカレンダーに入れて」のような作業の依頼は取り次ぎます
- 取次（層 2）で専門の業務に当たれば、`fillInputs()` が依頼の文と今日の会話から入力を埋め、`startAgent` で頼んで実行します（本人に実行の可否を聞かない。足りない必須の入力だけを聞く）。外の最新の情報や本人の予定が要る依頼は、秘書の調べもの（`startLookup`）に回します（仕様書 第10.9.6節、ADR-0033）

### いまの状況と 1 週間の記憶（`secretary/working-memory.ts`・`secretary/fixed-rules.ts`）

秘書は、入口（決め打ちの照会・業務を選ぶ推論）・業務への依頼・自分で答えるときのすべてで、話の流れを使います（仕様書 第10.7.4節、ADR-0147）。

- `loadWorkingMemory()` が、**いまの状況**（今日の直近のやり取り・今日の要約・話に出たもの・最後に頼んだ業務・開いている画面。今日のやり取りが少なければ前に使った日の終わりを続きとして足す）と、**1 週間の記憶**（本人が秘書と話した日の 7 日分の、日ごとの要約・頼んだ業務すべて・やり取りの要点・話に出たもの）を集めます。会話を残さない人は、秘書のプロセスが持つその日のやり取りだけを使います
- **話に出たもの**は、会話ログの `mentions`（移行 207）に、道具の結果（`mentionsFromTools`: `gmail.search`・`library.search` など）と画面の操作から決まりで残します。推論の文からは作りません
- `referredDays()` が「月曜日」「昨日」「先週の金曜」「3 日前」「11 月 10 日」を日付に直し、その日の記録を先に渡します
- 長さは段ごとに収めます: 層 2 は `routeSituation()` で 2,000 字、業務への依頼は `delegateContext()` で 6,000 字、層 3 は `recall()` が合わせて 24,000 字（`MEMORY_BUDGET`）。超えたら古いものから畳みます
- `FOLLOW_UP` に当たる続きの頼みは、話の流れがあれば、件数や予定の決め打ちの照会（`FOLLOW_UP_SKIPS`）に当てません
- 決め打ちの決まりは `FIXED_RULES` に応答の本体と同じ順番で並べ、頼みの例が前の決まりに奪われないことをテストで守ります
- 続きの頼みの問題集（`docs/evals/secretary-follow-up/cases.json`。100 問）を `npm run eval:secretary-follow-up` で本物の推論に通し、作業の記憶を切ったとき（直す前）と比べます。`--tenant <サブドメイン>` を付けると、その会社が管理者ページで入れた鍵で回します（利用はその会社の AI の利用として数える）

### 声の答えを画面にも出すか（`secretary/canvas.ts`）

`needsCanvas()` が、声の依頼への答えが「大きい」か（4 件以上の一覧・表・200 字超・業務を開くボタン・ヘルプの記事・出典）を決めます（仕様書 第6.2.0節、ADR-0026）。
大きければ、音声の中継が秘書のキャンバスにも出し、声では要点だけを話します。

### 会話ログ（`conversations/`）

秘書とのやり取りを 1 往復ずつ残します（仕様書 第11.9.4.1節、ADR-0014）。

- 残すのは `Secretary.respond()` です。本人が「会話を残す」を切っていれば残しません。残せなくても応答は返します
- 読めるのは本人だけです（不変則 I-10）。評価は列に持たず、結び付いた実行の承認から引きます
- 「この会話は残さないで」（層 1 の照会 `conversation-forget`）は直近 1 時間を消し、**その指示自体も残しません**（`DirectAnswer.keep = false`）
- `ConversationRotation.sweep()` が 4 週を過ぎた逐語を消します。ワーカーが 1 日 1 回呼びます（会社の設定では延ばせません。Q-50）

### 対話からの学習と昇華（`memory/`）

- 秘書の受け手 `SecretaryConductor`（`secretary/conductor.ts`）が、業務と秘書のイベント（`agent_events`。実行の終了・承認待ちと会話の保存を、データベースのトリガーが同じトランザクションで書く）を 1 件ずつ受け、依頼した本人の秘書として動きます（仕様書 第10.13節、ADR-0039）。失敗は処理済みにせず、2 分後にやり直します（5 回まで）
- 秘書の分身 `PlanRunner`（`secretary/plan.ts`）は、秘書が作った段取り（`plans`）のイベント `plan.requested`・`plan.resumed` と、段の業務（ジョブの `planStepId`）の終了を受けて、段取りを立て（標準のモデル 1 回）、本人が使える業務を本人として起こし、前の段の答えを次の段の入力の材料にし、足りない入力は本人に 1 回だけ聞き、すべて終わったら中の業務「段取りの報告」（`secretary-plan-report`）を起こします。段は 8 つ・同時に 3 つ・頼み直しは各 1 回まで。権限区画の答えは区画の外の業務に渡しません（仕様書 第10.14節、ADR-0040）
- `MemoryLearning.learnNow()` は、会話の 1 往復か、本人が直接使って完了した業務の依頼と答え（`memory/work.ts`。秘書が伝えた業務と権限区画の業務は除く。ADR-0038）から、**その場で**今日の要約（依頼・決定・やりかけ・約束や期限・関わった人）に書き足し、**大事な事実をそのまま覚えます**（`source: 'learned'`。仕様書 第11.5.2節、ADR-0027）。推論が見本（`stub`）の環境では覚えません。以前の形で残っていた候補（`pending`）は `adoptLegacyCandidates()` で記憶にします
- 同じ文は二度覚えません。本人が消した・直した秘書の記憶は `dismissed` の候補として残し、再び覚えないための印にします
- 新しく覚えたことがあると `promote()` で、その人のまだ判断していない記憶から**ほかの人にも役立つもの**を推論に選ばせ、**そのまま組織知識（`kind: 'promoted'`、出典「秘書が会話から学んだこと」）に登録します**（第11.3.1節、ADR-0028。本人・管理者の承認は求めない）。番号だけを選ばせ、記憶の文は書き換えません。選ばなかった記憶も判断済み（`rejected`）として残し、選び直しません。すでにある知識と同じ文は重ねません
- 秘書が答えるとき（`recall()`）は、本人の仕事の記録のうち今日完了した業務に答えの要点を添えます（第10.7.3節、ADR-0038）
- 秘書の成長（第11.13節、ADR-0095）: 学ぶときに推論が「- 好み: 」で返した行は**仕事のやり方の好み**（`kind: 'preference'`）として覚えます（直されたことを好みにする）。好みは会社の知識の判断にかけません。`recall()` は**本人の像**（`user_profiles`）と好み（30 件まで）をいつも先頭に渡し、事実の 60 件の選び方から好みを外します。業務の実行（`RunEngine`）は、依頼した本人の好みだけを指示に添えます（その業務の好み 20 件と、業務を決めない好み 10 件。`preferencesForAgent`）。`ProfileBuilder`（`memory/profile.ts`）が、記憶（300 件まで）・会話の要約（30 日。区画の印の付いたものは使わない）・頼んだ業務の回数から本人の像（1,500 字）を作り直します（まだ無く 5 件以上・記憶を直した・消した・7 日を過ぎて新しく覚えた）
- 直しから学ぶ（第11.13.7節、ADR-0134。`memory/corrections.ts`）: 作り直しの頼み・本人の差し戻し・メールの下書きの直しを `learnFromCorrection()` に渡すと、直しを週ごとに数え（`learning_weeks`）、速くて安い推論が「次からも」と判断した直しだけを業務ごとの好み（`agent_id`）として覚えます。取り次ぎの頼み直しは `rememberRoute()` で取り次ぎの好み（`kind: 'routing'`）として覚え、秘書が業務を選ぶとき `routeHints()` で使います（`listMemories()` は取り次ぎの好みを返さず、`listRoutingMemories()` で読む）。`correctionProgress()` が今週と先週の直しの数（メールを含む・頼んだ 100 件あたり）を返します
- 案件とメールのカテゴリーを結ぶ（第11.13.8節、ADR-0135）: `CaseNoteBuilder` に `mail.store` を渡すと、`caseMailMaterial()` で動きのあったカテゴリーの件名と一言を材料にし、推論の答えの `mail` で案件に結びます（`case_notes.mail_category_id`。1 つのカテゴリーは 1 つの案件だけ。メールだけから作ったものは `mail_only`）。振り分けの推論は `categoryRule()` の第 3 引数で案件の題名を受け取ります。`recall()` の `opts.caseMail`（秘書は `MailService.caseMail()` を渡す）で、案件の行にいまのメールの数を添えます。`PostgresMailStore.purgeUser()` はメールだけから作った案件ノートを消し、ほかの結びを外します
- 機能ごとの学びを秘書の目に入れる（第11.13.9節、ADR-0136。`memory/feature-learning.ts`）: `ProfileBuilder` に `mail.store` を渡すと、`profileMailMaterial()` でメールで覚えた相手・よくやり取りする相手・並べているカテゴリーを本人の像の材料にし（件名と本文は渡さない。`user_profiles.used_mail` に印）、進んでいる案件と朝のブリーフの関心の分野も渡します。`lastMailCorrection()` でメールの直しも作り直す理由にします。`recall()` の `opts.mailPeople`（秘書は `mailPeopleFor()` を渡す）で、依頼に出てくる相手と「大事」と直した相手を答えの材料にします。`PostgresMailStore.purgeUser()` は印の付いた本人の像も消します
- 段 3（第11.13.5節・第11.13.6節）: `CaseNoteBuilder`（`memory/cases.ts`）が本人ごとに 1 日 1 回、会話の要約と頼んだ業務から案件ノート（`case_notes`）を書き足し、`recall()` は進んでいる案件を 15 件まで渡します。`promote()` は「- 3=K2」の形で、すでにある会社の知識と同じ事柄を見分け、確かめた人の数（`knowledge_items.confirmations`）を増やします（検索は `confirmationWeight()` で秘書が学んだことの中だけ上げる）。`KnowledgeGaps`（`knowledge/gaps.ts`）が答えられなかった問いを誰が聞いたかを残さずに残し、週 1 回探し直して管理者に知らせます
- 段 2（第11.13.4節）: `MemoryEmbedder`（`memory/embed.ts`）が記憶と会話の要約の埋め込みを後から作り、`recall()` は依頼の文の埋め込み（会社の知識の検索と 1 回で使い回す）で意味の近い事実（類似度 0.5 以上・30 件まで）と要約を選び、足りない分を言葉の重なりと新しさで埋めます。使えなければ段 1 までの選び方に戻ります（`MEMORY_SEMANTIC`）
- 覚えたことの種類（第49.6節、ADR-0150。`memory/kinds.ts`）: 学ぶ推論は行の頭に「- 話し方: 」「- その時だけ: 」を付け、`parseLearning()` はその行を覚えません。`reviewMemoryKinds()` は、いまある記憶・本人の像の行・会話の要約の文を 1 度だけ推論に確かめさせ（番号と種類だけを返させる）、秘書の話し方とその時だけのことの記憶をしまい（理由 `speaking-style`・`momentary`）、本人の像と要約から話し方のものだけを外します。確かめた日時は本人の設定の `memory.kindsCheckedAt`。週 1 回の整理は、その後に覚えた記憶を確かめます。言葉の一覧では分けません
- チーム記憶（第11.14.3節、ADR-0237。`memory/team.ts`）: 学ぶ推論に本人のグループを渡し、「- 2=G1」と返したものはそのグループの人だけに見せます（`knowledge_items.group_id`）。「営業部のみんなに覚えておいて」は `rememberForOthers()`、「それは会社全体のことだよ」は `correctMemory()` が受けます。**`searchKnowledge()` と `listKnowledge()` は、`groups` を渡さなければチーム記憶を返しません。** 業務には `teamGroupsOf()` が、本人が頼んだときだけ渡します。指示を直したら `npm run eval:memory-teams` で測ります
- 以前の二重の承認の関数と API（ADR-0016）はなくしました。`memory/promotion.ts` には、秘書が付ける知識の題名（`promotionTitle()`）だけが残っています

### 会話で記憶を直す（`secretary/correct.ts`）

「それは違う」「〇〇は忘れて」のような言い方（`CORRECTION`）に当たると、秘書は `correctMemory()` で本人の記憶と、本人の記憶から秘書が会社の知識にしたものを推論に照らし合わせさせ、
直す・消す・覚え直すを自分で行います（仕様書 第11.5.3節）。当たる記憶が決められなければ聞き返し、記憶の話でなければふつうの答えに戻ります。管理者が登録した規程は直しません。

### 言い換えを秘書が考える（`knowledge/expand.ts`）

組織知識を探すたびに、`expandQuery()` が高速の推論に質問の言葉の言い換えを挙げさせ、`searchKnowledge()` の 4 つ目の引数に渡します（仕様書 第11.7.7.0節）。
登録した言い換えと同じように効き、2 秒で打ち切ります。推論が使えなければ標準の言い換えだけで探します。

### 人の状態（`dashboard/presence.ts`）

ダッシュボードの「人の状態」を、既存の記録から組み立てます（仕様書 第6.7.4.1節、ADR-0013）。

- 状態のための表は作りません。ログイン状態・実行とステップ・承認・監査ログから、そのつど決めます（履歴を残さないため）
- 強い順に、承認の依頼あり → 活動中 → 業務を実行中 → 秘書と会話中 → 待機 → オフライン
- 「活動中」は、実行エンジンがツールを呼ぶ直前にステップへ書く活動の表示名（`Tool.activityLabel`）を読みます
- `summarizePresence()` は、個人名を出さない会社（`TenantSettings.dashboard.people = 'counts'`）向けに人数と業務名だけにします

### 音声の対話（`voice/`）

音声は「音声の対話」の接続口 1 つの後ろに閉じています（仕様書 第10.5.4節、Q-35、ADR-0018）。

- `VoiceProvider.open()` が返すのは、音を送る・文字と音を受け取る・終わる、だけの口です。画面と中継は提供者を知りません
- `GeminiLiveProvider` が Gemini Live 固有の形（`setup`・`realtimeInput`・`serverContent`）を担います。鍵はサーバーだけが持ちます
- 鍵が無い会社では音声を始めず、「Gemini の接続が設定されていません」と伝えます（`AiNotConfiguredError`。仕様書 第20.2.4節）。`MockVoiceProvider` は自動テスト（`LLM_PROVIDER=stub`）の中だけで使います
- 音は通すだけで、どこにも書き出しません（第10.5.3節）。会話ログに残すのは文字だけです
- 相手が話し始めて応答を止めたときは `interrupted` を出します。画面は鳴らす前の音を捨てます（受付係は話をやめて聞く。第56.4節）
- 聞き取りの文字は `tidyTranscript`（`voice/transcript.ts`）で整えてから字幕と会話ログに渡します。Gemini Live は聞き取りの言語を指定できないため、日本語の文字に接する空白を詰め、ハングルの聞き違えを外します（第10.5.2節。形を読むだけで、意味は読まない）
- 声（`VOICE_CHOICES` から本人が選ぶ）は `speechConfig` で、話し方の指示（例: 関西弁で話して）は指示文の末尾で渡します（第10.5.6節）。知らない声の名前は中継が落とします

### 通知と、そのバックアップ（`notify/`）

画面内のお知らせが正で、Chat はそのバックアップです（仕様書 第6.5.5.2節、ADR-0011）。メールは送りません（Q-86）。

- 本物の送信口は `google-chat.ts` の `GoogleChatAppSender`（会社の Chat アプリのサービスアカウントの鍵でアプリとして、本人との個別メッセージに送る。場所が無くなったら探し直す）。本人との場所の用意は `ensureChatDm`（既存を探す → 本人の許可で作る）。会社ごとに見本と本物を振り分けるのは `RoutingNotificationSender`（仕様書 第6.5.5.2.1節、ADR-0102）

- 受付の知らせ（種類 `reception`）は、会社が Slack をつないでいれば `slack.ts` の `SlackReceptionNotifier` からも本人への個別メッセージに送ります（仕様書 第56.31.1節）。Chat とは別々に送り、届かなかった方だけを 10 分の間試し直します。鍵が使えなくなったら、わけを残して管理者に 1 度知らせます。本文の `&` `<` `>` は `slackEscape` で必ず変えます（来訪者の名乗りを、全員への呼び出しやリンクとして働かせないため）
- 秘書の先回り（`secretary/proactive.ts` の `ProactiveWatcher`）は、ワーカーから 10 分ごとに呼び、会議の 20〜60 分前に会議の準備を、17 時以降に翌日の移動の調べものを起こします。「あとで〇〇する」を ToDo に入れるのは `Secretary` の中です（仕様書 第10.12節）
- 朝のブリーフ（`agents/morning-brief.ts`）は通知を作らず、秘書の答えとして届けます（仕様書 第9.5.5.1節）。本人の自宅・勤務地はツール `profile.read`（`tools/profile.ts`）で読みます
- 通知を作るのは実行エンジン（承認依頼・完了・失敗）と `notification.send`（週次ブリーフ）です。本人が受け取らないと決めた種類は作りません
- お知らせの本文は、画面が改行・箇条書き・太字を出します。いくつかの項目を並べるときは `noticeList`（`notify/list.ts`）で 1 行に 1 つの箇条書きにし、本文の上限（300 字）に入らない分は「ほか N 件」にまとめます（仕様書 第6.10.4.1節）
- バックアップを届けるのは `NotificationDelivery.sweep()` で、ワーカーが一定の間隔で呼びます。送るのは種類・題名・画面へのリンクだけです
- 控える時（`inQuietTime`。既定は 21:00〜翌 7:00 と、休みの日に送らない人の会社の営業日でない日）は送らず、明けたら 2 件以上を 1 通にまとめます。本人が Chat に送らないとした種類（`chatOff`）は送りません。秘書への頼み（「夜 10 時から朝 8 時は送らないで」など）は `notifyPreferenceRequest` で読み、`applyNotifyPreference` で当てます（仕様書 第10.16.5節、ADR-0138）
- Chat アプリの口 `ChatAppClient` は、通知の控えの投稿のほか、秘書の答えの返事（`reply`。同じスレッド・本人にだけ見える形）と、Cloud Pub/Sub の購読から出来事を取りに行くこと（`pull`・`ack`）もします
- 送信口は `NotificationSender`。いまは `MockNotificationSender`（送ったことにしてバックアップる）で、会社の Chat アプリ（B-2）の後に差し替えます
- 通知しない時間帯の間は送らず、`delivered_at` を空のままにして次の見回りで送ります。送れないまま 24 時間たったらあきらめます（画面内のお知らせは残ります）

### 拡張機能（`ExtensionHub`）

拡張機能は「ファイルの集まり」として検証します（`loadExtensionFiles()`）。ディレクトリから読んでも（`loadExtension()`）、
`.m2ext` を展開しても（`unpackExtension()`）、同じ検証を通ります（仕様書 第12.9.2節、第12.10.2節）。
入れてよいファイル以外（とくにプログラム）が入っていれば拒否します。

**拡張機能はロール（`ROLE.md`）で書きます**（仕様書 第12.12節・第12.1.2節、ADR-0029・ADR-0161。`extensions/skill.ts`）。書き方は SKILL.md と同じで、一般のスキル（`SKILL.md`）も受け付け、読み込みの入口（`readExtensionDir()`・`unpackExtension()`・`fetchGithubFolder()`・`decodeFiles()`・`loadExtensionFiles()`）で `toRoleFiles()` を通して `ROLE.md` として持ちます。両方あるものは断ります。
`buildSkillPackage()` がスキル（Claude Code の Skills・Agent Skills）の項目をスキルと同じ意味で読み、
マニフェストとエージェント定義を組み立てて同じ検証に回します。`name`（省けばフォルダ名。`SKILL_FOLDER_ENTRY`）・`description`（画面の一覧の説明）＋`when_to_use`（秘書の取り次ぎの手がかり `routeHint`。秘書は `routeText()` で読む）・
`argument-hint`・`arguments`（入力の欄）・`disable-model-invocation`（`secretaryRoute: false`）・`user-invocable: false`（`menu: false`）・`effort`（`tier`）・
`allowed-tools`（M2Office のツールと、同じフォルダの `connectors/*.json` で宣言したコネクタのツール。無いツールは無視して `notices`）。本文の `$ARGUMENTS`・`$N`・`$名前` は、実行エンジンが実行のときに入力で置き換えます（`substituteArguments()`）。
段は本文を指示にした 1 つで、送るツールがあれば「作業 → 承認 → 送る」を組みます。`HELP.md` は業務の説明の本文（`help.body`）になります。足りないときに AI が書いた使い方は、会社ごとの組み立て（`hub.ts`）で `help.aiBody` に足します（仕様書 第6.10.5.2節）。
補助のファイル（Markdown・テキスト）は定義の `skill.files` に入れ、推論がツール `skill.read` で必要なときに開きます。
`scripts/` などのプログラムと画像は除き、本文の `` !`コマンド` `` は消します（`notices` で知らせ、保存もしない）。
フロントマターは依存を足さず、YAML の基本の形だけを読みます（`parseSkill()`）。ROLE.md・SKILL.md 1 つのファイルも取り込めます。
JSON の定義（`manifest.json`＋`agents/*.json`）は第 0.131.0 版で廃止し、`loadExtensionFiles()` は `JSON_FORMAT_RETIRED` を返して断ります。組み立てた後の形の検証の規則は `loadCompiledExtension()`（単体テスト用）で確かめます。

`ExtensionHub.forTenant()` は、公式の配布元の拡張機能と、その会社がファイルから取り込んだもの（自社専用）を合わせ、
**導入済み・有効・再同意が不要**なものだけを使える業務エージェントとツールにします。
返す `registry` には、会社の接続（`tenant_connections`。仕様書 第12.11節、ADR-0037）のツール（`<接続の ID>.<ツールの名前>`）が加わります。
接続は拡張機能とは別に会社が持つもので、有効な拡張機能に同梱の接続が未登録なら自動で登録し、拡張機能を消しても残します。
業務が使うツールが会社の接続に無ければ、その業務は使えません（`missingToolsOf()`）。秘書の調べもの（`secretary-lookup`）には、会社の接続の読むだけのツールが加わります。
SKILL.md で同梱していない接続のツールを `allowed-tools` に書くと、取り込むときは仮のツール（`connectionPlaceholder()`）で検証し、承認の段のあとでも使えるように組み立てます。
実行エンジンとワーカーは、この会社ごとの見え方で定義とツールを引きます。

コネクタのツールは `HttpMcpClient` で MCP サーバ（Streamable HTTP）の `tools/call` を呼びます。
応答は外部のデータとして印を付けて返し、失敗は「取得できませんでした」として返します（第12.11.3節）。
作り方は開発者マニュアル（`docs/developer/`）を参照してください。

### 利用範囲（グループ）

業務ごとに「誰が使えるか」を会社の設定の区分 `access` に持ちます（仕様書 第16.7節）。
判定は `@m2office/shared` の `canUseAgent()` で、対象は公式の業務エージェントの ID か拡張機能の ID です（`scopeTargetOf()`）。
画面・API での絞り込みに加え、`RunEngine` は実行を進める時点で、`Scheduler` は定時実行を起動する時点で、
依頼者が範囲の中かを自分で確かめます。依存の渡し忘れで素通りしないようにするためです。
権限区画に属する業務（定義の `compartment`）は、区画に入れる人だけが実行できます（`canRunAgent()`）。
区画に入れる人は、個別の割当と、区画に割り当てたグループの所属者です（`listUserCompartments()`）。

### 定時実行（`Scheduler`）

ワーカーから定期的に `tick()` を呼びます。時刻を過ぎた定時実行を見つけ、
通常と同じ待ち行列へ入れます。規則は「毎日」「毎週」で、利用者の地域の壁時計で解釈します。
ワーカーが止まっていた間に過ぎた回は、まとめて 1 回だけ起動します。

### 秘書（`Secretary`）

依頼を 3 層に振り分けます（仕様書 第10.9節）。

| 層 | 処理 | LLM |
|---|---|---|
| 1 | 定型の照会をデータから直接返す | 使わない |
| 2 | 高速モデルで業務エージェントへ取り次ぐ | 判定のみ |
| 3 | 完全な対話 | 標準モデル |

層 1 は推論を通らないため、事実の誤りが混入しません。
層 1 の照会は、承認待ち・予定（今日／明日／今週／次の予定）・未読メール・今日のタスク・実行状況です。
「メールの返信を下書きして」のような**作業の依頼**は、語句が当たっても層 1 では答えず取り次ぎます。

### LLM 抽象化層

モデル名を直接指定せず、「高速 / 標準 / 高性能」の役割で参照します。
共通形式は OpenAI 互換を土台とします（仕様書 第20.2節）。

## テスト

```bash
npm run typecheck
npm test --prefix ../..          # 単体テスト（承認ゲート、通知の宛先、定時実行の時刻など）
npm run smoke:isolated --prefix ../..   # 通しの確認（使い捨てのデータベースで流す）
```

## 関連文書

- 仕様書 第9章 エージェント基盤
- 仕様書 第10章 秘書エージェント
- 仕様書 第20.2節 LLM 抽象化層
