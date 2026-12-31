/**
 * @file データの渡し先（委託先）の一覧を、会社の設定と接続から組み立てる（仕様書 第16.11.3節 G-3、第16.5節）。
 *
 * 管理者ページの「接続 › データの渡し先」が出す。会社がいま使っているものと、使えば渡すものを分けて並べる。
 * 分からないこと（インフラ事業者が未設定など）は推測で埋めず、分からないと書く。
 */

import type { DataRecipient } from '@m2office/shared';

/** 一覧を組み立てる材料（API が会社の設定・接続・配備の設定から集める）。 */
export interface DataRecipientFacts {
  /** 配備の形（`cloud`・`onsite`）。 */
  deployment: 'cloud' | 'onsite';
  /** インフラ事業者の名前と置き場（設定 `HOSTING_PROVIDER`・`HOSTING_LOCATION`）。 */
  hosting: { provider: string | null; location: string | null };
  /** 会社の AI の方針の実際（`cloud`・`local-first`・`local-only`）と、Gemini の鍵の出どころ。 */
  ai: { policy: 'cloud' | 'local-first' | 'local-only'; geminiSource: 'tenant' | 'platform' | 'none'; localConfigured: boolean };
  /** 会社が登録した鍵・接続の種類（`google_oauth`・`google_chat_app`・`line`・`inquiry_mailbox`・`wordpress`・`places`・`web_review`・`slack`）。 */
  credentials: Set<string>;
  /** 入れている内蔵の拡張。 */
  extensions: { webReview: boolean; printDesigns: boolean; competitors: boolean; columns: boolean; inquiries: boolean; library: boolean; siteUpdates: boolean; /** 経費の精算（第57章）。省けば使っていない */ expenses?: boolean; /** 会計（第58章）。省けば使っていない */ accounting?: boolean; /** お客様（第60章）。省けば使っていない */ crm?: boolean; /** プロジェクト管理（第62章）。省けば使っていない */ projects?: boolean };
  /** Canva のつなぎが用意されているか（運営の設定）。 */
  canvaAvailable: boolean;
  /** 会社が登録したコネクタ（MCP）。 */
  connectors: { id: string; name: string; url: string }[];
  /**
   * 宣言で作る拡張機能の地図（第50.19.9節）。`used` は場所の項目を持つ拡張機能を使っているか、
   * `geocoder` は住所から位置を引く道具（`GEOCODER_URL`）を置いているか。省けばどちらも使っていない。
   */
  maps?: { used: boolean; geocoder: boolean };
  /** サイトのチャット（第51章）が稼働中か。省けば動いていない。 */
  siteChat?: boolean;
  /** AI の受付（第56章）で声の受付を使うか（受付を入れていて、1 日の回数が 0 でない）。省けば使っていない。 */
  receptionVoice?: boolean;
  /** 受付の端末で社員証の打刻を使うか（人事・給与が許している。第30.6.4節）。受付係の声を作るときに呼び名を渡す。省けば使っていない。 */
  receptionBadge?: boolean;
  /** 意思決定支援で国の統計を使うか（拡張と会社の設定が入りで、配備にアプリケーション ID がある。第43.20.9節）。省けば使っていない。 */
  estat?: boolean;
}

const UNSET = '（運営が設定していません）';
const host = (url: string) => { try { return new URL(url).host; } catch { return url; } };

/**
 * データの渡し先の一覧を組み立てる。
 *
 * @remarks 危険度: read（何も変えない）。順は、置き場 → 推論 → Google → 業務ごとのつなぎ → 会社が登録したコネクタ
 */
export function buildDataRecipients(f: DataRecipientFacts): DataRecipient[] {
  const onsite = f.deployment === 'onsite';
  const cloudAi = f.ai.policy !== 'local-only' && f.ai.geminiSource !== 'none';
  const list: DataRecipient[] = [
    onsite
      ? { id: 'hosting', name: '会社の中のサーバー（ローカルの形）', purpose: 'M2Office を動かし、データを置く', data: 'すべての業務のデータ（預かった鍵は暗号化して保管）', location: '会社の中', contract: 'machine', active: true }
      : { id: 'hosting', name: f.hosting.provider ?? `インフラ事業者${UNSET}`, purpose: 'M2Office を動かし、データを置く', data: 'すべての業務のデータ（通信と保管を暗号化。預かった鍵はさらに暗号化）', location: f.hosting.location ?? UNSET, contract: 'operator', active: true },
    {
      id: 'gemini', name: 'Google（Gemini API）', purpose: '秘書と業務の推論（文の読み書き・画像と音声の読み取り・Web の調べもの）',
      data: `依頼の文と、業務が読んだ文・画像・音声${f.extensions.library ? '、資料に入れたファイル（本人が集めたメールの添付を含む）の中身と、本人が集めたメールのやり取り（要約して資料にするため）' : ''}${f.extensions.expenses ? '、経費の領収書の画像と、運賃を調べる区間' : ''}${f.extensions.accounting ? '、銀行とカードの明細の日付・摘要・額（口座の番号は渡さない）、受け取った請求書と領収書の画像、帳簿の月ごとの数字（経営の相談のため）' : ''}${f.extensions.crm ? '、お客様の記録（名前・出来事の一言・商談。同じ会社かの判断と一言のまとめ・フォローのメールの下書きのため）' : ''}${f.extensions.projects ? '、プロジェクトのゴール・作業の題名・担当の名前・進み具合の一言（計画の案と話の読み取り・打ち手の案のため）' : ''}（会社の AI の方針で外部の AI に渡さないものは除く）。${f.ai.geminiSource === 'tenant'
        ? '扱いは自社と Google の契約による。無料枠では、送った内容が Google の製品の改善に使われる'
        : 'M2Office は学習に使わせない（第11.9.3節）'}`,
      location: '国外を含む（Google の設備）', contract: f.ai.geminiSource === 'tenant' ? 'company' : 'operator', active: cloudAi,
    },
    ...(f.ai.localConfigured ? [{ id: 'local-ai', name: '社内の AI（ローカル AI）', purpose: '外部の AI に渡さない推論', data: '会社の AI の方針で社外に出さない文', location: '会社の中', contract: 'machine' as const, active: f.ai.policy !== 'cloud' }] : []),
    {
      id: 'google-workspace', name: 'Google Workspace（会社の Google）', purpose: 'ログインと、メール・予定・ドライブ・Chat などを業務から使う',
      data: `本人が許した範囲で読み書きする中身（メールの下書き・予定・文書など${f.extensions.library ? '。資料のファイルは本人のドライブに置く。本人が入れたときは、受け取ったメールの添付と仕事のやり取りを読む' : ''}）`, location: '会社の Google の契約による', contract: 'company', active: true,
    },
    { id: 'google-chat-app', name: 'Google Chat（会社の Chat アプリ）', purpose: '通知を本人に届ける', data: '通知の題と本文', location: '会社の Google の契約による', contract: 'company', active: f.credentials.has('google_chat_app') },
    { id: 'slack', name: 'Slack（会社の Slack）', purpose: '受付の知らせを本人に届ける', data: '受付の知らせの題（来訪者の会社と名前・約束の時刻）と、届ける社員のメールアドレス', location: '会社の Slack の契約による', contract: 'company', active: f.credentials.has('slack') },
    { id: 'line', name: 'LINE（会社の LINE 公式アカウント）', purpose: '問い合わせの受け付けと返事', data: '問い合わせのやり取り', location: 'LINE の設備', contract: 'company', active: f.extensions.inquiries && f.credentials.has('line') },
    { id: 'mailbox', name: '窓口のメール（会社の Gmail）', purpose: '問い合わせのメールの受け付けと返事', data: '問い合わせのメールのやり取り', location: '会社の Google の契約による', contract: 'company', active: f.extensions.inquiries && f.credentials.has('inquiry_mailbox') },
    {
      // サイトのチャットの推論（第51.6節）。秘書と業務の推論とは渡すものが違う（ログインの無いお客様の質問）ので、分けて出す
      id: 'site-chat', name: 'Google（Gemini API）', purpose: 'サイトのチャット（会社の Web サイトで、お客様の質問に答える）',
      data: `お客様の質問（電話番号・メールアドレス・名前などを伏せた形）と、チャットの答えに使う情報（会社の案内・案内する URL・よくある QA）。お客様の IP アドレスは渡さない。${f.ai.geminiSource === 'tenant'
        ? '扱いは自社と Google の契約による'
        : 'M2Office は学習に使わせない（第11.9.3節）'}`,
      location: '国外を含む（Google の設備）', contract: f.ai.geminiSource === 'tenant' ? 'company' : 'operator', active: cloudAi && f.extensions.inquiries && !!f.siteChat,
    },
    {
      // 声の受付の推論（第56.12節）。ログインの無い来訪者の声を渡すので、秘書の推論とは分けて出す
      id: 'reception', name: 'Google（Gemini API）', purpose: `受付（会社の入口の端末で、来訪のお客様を声で迎える${f.receptionBadge ? '。社員証で打刻した従業員に声をかける' : ''}）`,
      data: `${f.receptionVoice || !f.receptionBadge ? '来訪者の声と、受付に要る手がかり（社内の人の名前と読み・今日の来訪の予定の会社と名前・会社が登録した案内・会社情報の公開の項目・サイトのチャットで社外向けに承認した案内・その時の様子）。' : ''}${f.receptionBadge ? '社員証を発行した従業員の呼び名（台帳の呼び名か、ふりがなの姓。受付係の声を作るため。フルネームは渡さない）と、その日の一声を作るための様子（日付・天気。名前は渡さない）。' : ''}カメラの映像は渡さない。${f.ai.geminiSource === 'tenant'
        ? '扱いは自社と Google の契約による'
        : 'M2Office は学習に使わせない（第11.9.3節）'}`,
      location: '国外を含む（Google の設備）', contract: f.ai.geminiSource === 'tenant' ? 'company' : 'operator', active: cloudAi && (!!f.receptionVoice || !!f.receptionBadge),
    },
    {
      // ブリーフの天気（第9.5.5.1.3節）と、受付係の一声に使う天気（第56.28節）。予報の区域の番号だけを送る。ブリーフは全員に届くので、いつも使う渡し先
      id: 'jma', name: '気象庁（天気予報）', purpose: 'ブリーフで会社・自宅・出張先の天気を伝える。受付係が、会社の地域の今日の天気に合う一声をかける',
      data: '予報の区域の番号だけ（住所や名前、予定の中身、人の情報は渡さない）', location: '日本（気象庁の設備）', contract: 'operator', active: true,
    },
    {
      // 海外の出張先の天気（第9.5.5.1.7節）。予定に海外の出張があるときだけ送る
      id: 'met-norway', name: 'ノルウェー気象局（海外の天気予報）', purpose: 'ブリーフで海外の出張先の天気を伝える',
      data: '出張先の都市の中心の緯度と経度と、M2Office の版だけ（会社の名前、予定の中身、人の情報は渡さない）', location: 'ノルウェー（ノルウェー気象局の設備）', contract: 'operator', active: true,
    },
    {
      id: 'estat', name: '総務省（政府統計の総合窓口 e-Stat）', purpose: '意思決定支援の材料に、国の統計の数字を引く',
      data: '統計・表・品目や業種・地域の番号だけ（会社の名前・お題・金額・人の情報は渡さない）', location: '日本（政府の設備）', contract: 'operator', active: !!f.estat,
    },
    { id: 'wordpress', name: '会社の WordPress', purpose: 'コラムの公開・サイトのページの直し', data: 'コラムの本文と画像・直したページの本文', location: '会社の Web サイトの置き場', contract: 'company', active: (f.extensions.columns || f.extensions.siteUpdates) && f.credentials.has('wordpress') },
    { id: 'wordpress-org', name: 'WordPress.org', purpose: 'サイトのプラグイン・テーマ・本体に新しい版があるかを調べる', data: 'プラグインとテーマの名前（サイトの名前や URL は渡さない）', location: '国外を含む（WordPress.org の設備）', contract: 'operator', active: f.extensions.siteUpdates && f.credentials.has('wordpress') },
    { id: 'places', name: 'Google（地図の API）', purpose: '競合の見つけと見回り', data: '会社の地域と、競合の名前（個人の情報は渡さない）', location: '国外を含む（Google の設備）', contract: 'company', active: f.extensions.competitors && f.credentials.has('places') },
    { id: 'web-review', name: 'Google（アナリティクス・Search Console・PageSpeed Insights）', purpose: 'Web の分析', data: '会社の Web サイトの URL（アクセスの数字は読むだけ）', location: '国外を含む（Google の設備）', contract: 'company', active: f.extensions.webReview && f.credentials.has('web_review') },
    {
      id: 'gsi-tiles', name: '国土地理院（地理院タイル）', purpose: '宣言で作るクルーの地図の絵（使う人のブラウザーが読む）',
      data: '見ている範囲の地図の絵の求めだけ（記録の中身・住所・ピンの位置・会社の画面のアドレスは渡さない）', location: '日本（国土地理院の設備）', contract: 'operator', active: !!f.maps?.used,
    },
    {
      id: 'address-registry', name: 'デジタル庁（アドレス・ベース・レジストリ）', purpose: '住所から地図の位置を引く（公のデータを取り込んで、M2Office のサーバーの中で引く）',
      data: '渡さない（住所は外に送らない）', location: onsite ? '会社の中' : '運営のサーバーの中', contract: onsite ? 'machine' : 'operator', active: !!f.maps?.used && !!f.maps.geocoder,
    },
    ...(f.canvaAvailable ? [{ id: 'canva', name: 'Canva', purpose: '販促物を Canva で仕上げる（本人がつないだとき）', data: '販促物のデザインと画像', location: '国外を含む（Canva の設備）', contract: 'operator' as const, active: f.extensions.printDesigns }] : []),
    ...f.connectors.map((c) => ({
      id: `connector:${c.id}`, name: `${c.name}（会社の接続。${host(c.url)}）`, purpose: '会社が登録した接続の道具を業務が呼ぶ', data: '業務が道具に渡す入力（会社の AI の方針で社外に出さないものは除く）',
      location: '接続先の事業者による', contract: 'company' as const, active: true,
    })),
  ];
  return list;
}
