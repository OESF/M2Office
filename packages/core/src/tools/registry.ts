/**
 * @file ツールの型と、エージェントが呼べるツールの登録簿。
 *
 * @see 仕様書 第9.4節 ツールと承認の対応
 */

import type { JmaWeather } from '../weather/jma.js';
import type { OverseasWeather } from '../weather/overseas.js';
import type { SlideDeckService } from '../slides/decks.js';
import type { SlideThemeService } from '../slides/themes.js';
import type { RiskLevel, TaxRateEntry } from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import type { WorkspaceConnector } from '../connectors/types.js';
import type { FileStore } from '../files/store.js';
import type { ResearchProvider } from '../research/provider.js';
import type { CardToolContext } from '../cards/tools.js';
import type { NoticeService } from '../notices/service.js';
import type { MemoService } from '../memos/service.js';
import type { InventoryToolContext } from '../inventory/tools.js';
import type { HrToolContext } from '../hr/tools.js';
import type { ColumnToolContext } from '../columns/tools.js';
import type { InquiryToolContext } from '../inquiries/tools.js';
import type { SiteChatService } from '../site-chat/service.js';
import type { CompetitorToolContext } from '../competitors/tools.js';
import type { AnnouncementToolContext } from '../announcements/tools.js';
import type { SiteUpdateToolContext } from '../site-updates/tools.js';
import type { CompanyDesignService } from '../design/service.js';
import type { ReportExportToolContext } from '../exports/tools.js';
import type { WebReviewToolContext } from '../web-review/tools.js';
import type { ContractToolContext } from '../contracts/tools.js';
import type { SalesDocToolContext } from '../sales-docs/tools.js';
import type { SubsidyToolContext } from '../subsidies/tools.js';
import type { DecisionToolContext } from '../decisions/tools.js';
import type { MemberToolContext } from '../members/tools.js';
import type { PrintDesignToolContext } from '../print-designs/tools.js';
import type { MediaStudioToolContext } from '../media-studio/tools.js';
import type { LibraryToolContext } from '../library/tools.js';
import type { ReceptionToolContext } from '../reception/tools.js';
import type { ExpenseToolContext } from '../expenses/tools.js';
import type { AccountingToolContext } from '../accounting/tools.js';
import type { CrmToolContext } from '../crm/tools.js';
import type { ProjectToolContext } from '../projects/tools.js';
import type { CompanyRuleToolContext } from '../company-rules/tools.js';
import type { LawBulletinToolContext } from '../law-bulletins/tools.js';
import type { MailToolContext } from '../mail/tools.js';
import type { ReservationService } from '../reservations/service.js';
import type { ReservationSettings } from '@m2office/shared';
import type { DeliveryToolContext } from '../deliveries/tools.js';
import type { ExtensionTableToolContext } from '../extension-tables/tools.js';
import type { ChatWindowToolContext, CallWindowToolContext, CommunityToolContext, ExtensionBuilderToolContext, ExtensionSettingsToolContext, FormWindowToolContext, MailWindowToolContext } from '../extension-tables/builder-tools.js';
import type { CounterpartService } from '../counterparts/counterparts.js';

/** ツール呼び出しの文脈。テナント境界と実行の同一性を持ち回る。 */
export interface ToolContext {
  tenantId: string;
  /** 実行を依頼した利用者。ツールはこの利用者の権限で動く（不変則 I-9）。 */
  userId: string;
  runId: string;
  /** 実行中のエージェントが属する権限区画。区画外は `null`。 */
  compartment: string | null;
  /**
   * その日（YYYY-MM-DD）が、お知らせで出した休業の期間に入るか（予定の候補で休業日を避ける。第35.7節）。
   * お知らせの作成を使っていない環境では無い
   */
  closedOn?(day: string): Promise<boolean>;
  /** 天気の予報（気象庁。ブリーフの `weather.forecast`。第9.5.5.1.3節）。無ければ「準備がありません」と返す */
  weather?: Pick<JmaWeather, 'place' | 'days'>;
  /** 海外の出張先の予報（ノルウェー気象局。第9.5.5.1.7節）。無ければ、海外の出張先は伝えない */
  overseasWeather?: Pick<OverseasWeather, 'days'>;
  /** 消費税の税率の表（運営がマスター管理画面で直したもの。無ければ同梱の表。仕様書 第15.1.1.1節）。見積書が使う */
  taxTable?(): Promise<TaxRateEntry[]>;
  repo: Repository;
  /** メール・予定・タスク・チャットへの接続口。Google を直接呼ばない。 */
  connector: WorkspaceConnector;
  /** ファイルの中身の置き場。 */
  files: FileStore;
  /** Web での調査の提供者（`web.research` が使う。仕様書 第9.4.2節）。 */
  research?: ResearchProvider;
  /**
   * スライドの画像（仕様書 第9.4.2節「段 2」）。`generate` は象徴的な画像を作る（推論が画像を作れないとき・外部の AI に渡さない会社では無い）。
   * `publish` は画像を Google から読める使い捨ての URL で渡す（クラウドの形だけ。無ければ本人のドライブで一時的に共有する）。
   */
  slideImages?: {
    generate?(prompt: string, aspectRatio: '16:9' | '3:4'): Promise<{ bytes: Uint8Array; mimeType: string } | null>;
    publish?(bytes: Uint8Array, mimeType: string): Promise<{ url: string; done(): Promise<void> }>;
  };
  /** 作ったスライド（仕様書 第9.4.2節「作ったスライドの扱い」）。作ったものを覚え、直す・共有する・一覧に使う。無ければ覚えない。 */
  slideDecks?: SlideDeckService;
  /** Google スライドのテーマ（第9.4.2節「Google スライドのテーマを使う」）。無ければテーマを使わない。 */
  slideThemes?: SlideThemeService;
  /**
   * 呼び出したステップより後に、定義に残っている承認ステップの数。
   *
   * @remarks
   * すべての承認を通ってからでなければ行わない操作（`knowledge.register`。仕様書 第9.5.2節）が使う。
   * 実行エンジンの外から呼ぶ場合は持たない。持たないときは、そうした操作を行わない。
   */
  approvalsAhead?: number;
  /**
   * 呼んだ業務が使える道具の名前（業務の定義の `tools`）。
   *
   * @remarks
   * 続く操作を同じ業務で行えるかで、道具の動きを変えるときに使う（例: 発行できない業務では、販売の書類の下書きを送る準備をしない。
   * 仕様書 第54.4.4節）。実行エンジンの外から呼ぶ場合は持たない。持たないときは、これまでどおりに動く。
   */
  allowedTools?: readonly string[];
  /**
   * 呼んだ業務が、どこから来た拡張機能のものか（`builtin` は内蔵、`official` は公式、`private` は会社で作った・取り込んだもの）。
   *
   * @remarks
   * 拡張機能からは行わせないこと（お金のかかる作り。仕様書 第54.4.5節、Q-467）を、道具が見分けるときに使う。
   * 拡張機能の業務でないとき（秘書・内蔵の業務）と、実行エンジンの外から呼ぶ場合は持たない。
   */
  extensionOrigin?: 'builtin' | 'official' | 'private';
  /** ツール名から、Google の権限を持つツールか（`Tool.google` の宣言があるか）を返す。 */
  isGoogleTool?: (name: string) => boolean;
  /**
   * 画像から文字を読み取る（OCR。仕様書 第9.4.1節、Q-56）。
   *
   * @remarks
   * 推論を持たない環境（鍵が無い・見本）では持たない。持たなければ OCR を行わず、
   * 「読み取れなかった」と明示する。
   */
  ocr?: (req: { bytes: Uint8Array; mimeType: string }) => Promise<string>;
  /** この業務の AI に 1 度に渡せる文字の量（第20.2.7節）。長い文書を部分に分けて返す道具が使う。無ければ、分ける大きさの既定。 */
  materialChars?: number;
  /**
   * 録音を文字にする（仕様書 第9.4.5節、ADR-0097）。推論が録音を扱えなければ持たない（ローカル AI・鍵の無い会社）。
   *
   * @remarks 区切りごとに {@link ToolContext.progress} で進み具合を出す。失敗は `TranscribeError`（利用者に見せる文）
   */
  transcribe?: (req: { bytes: Uint8Array; kind: 'mp3' | 'm4a' | 'wav' }) => Promise<{ text: string; durationSec: number; chunks: number }>;
  /** いま何をしているかを書き換える（時間のかかるツールの進み具合。ダッシュボードと秘書のバーに出る。第6.7.7節）。 */
  progress?: (label: string) => Promise<void>;
  /** スキルの補助のファイル（仕様書 第12.12.2節）。実行中の業務がスキルのときだけある。 */
  skillFiles?: { path: string; text: string }[];
  /** 組織知識を探す前に、言い換えを秘書に考えさせる（仕様書 第11.7.7.0節）。無ければ言い換えなしで探す。 */
  expandQuery?: (query: string) => Promise<string[][]>;
  /**
   * チーム記憶も探すグループ（頼んだ本人が入っているもの。仕様書 第11.14.3節）。
   *
   * @remarks 無ければチーム記憶を探さない。本人が頼んだのではない実行（窓口のフォーム・外からの呼び出しなど）では空を返す
   */
  teamGroups?: () => Promise<string[]>;
  /** 組織知識を意味でも探すため、質問を埋め込む（仕様書 第11.7.6節）。無ければ言葉だけで探す。 */
  embedQuery?: (query: string) => Promise<{ vector: number[]; model: string } | null>;
  /**
   * 名刺管理（内蔵の拡張。仕様書 第27章）。使えるかどうか（会社の入り切り・利用範囲）は、ツールが呼ぶたびに確かめる。
   *
   * @remarks 無ければ名刺のツールは「使えない」と返す
   */
  cards?: CardToolContext;
  /**
   * 社内のお知らせ（仕様書 第10.15節）。無ければ `notices.list` は「読めなかった」と返す。
   */
  notices?: NoticeService;
  /**
   * 秘書のメモ（仕様書 第10.17節）。無ければ `memo.*` は「読めなかった」と返す。
   */
  memos?: MemoService;
  /**
   * 宣言で作る拡張機能の表（仕様書 第50.7節）。無ければ表の道具（`x.…`）は「使えません」と返す。
   */
  extensionTables?: ExtensionTableToolContext;
  /**
   * 拡張機能を作る（仕様書 第50.8節）。無ければ `extensions.*` は「準備がありません」と返す。
   */
  extensionBuilder?: ExtensionBuilderToolContext;
  /**
   * メールの窓口（仕様書 第54.5.2節）。無ければ `extensions.mail_windows` などは「準備がありません」と返す。
   */
  mailWindows?: MailWindowToolContext;
  /**
   * Chat の窓口（仕様書 第54.5.4節）。無ければ `extensions.chat_windows` などは「準備がありません」と返す。
   */
  chatWindows?: ChatWindowToolContext;
  /**
   * Web のフォーム（仕様書 第54.5.5節）。無ければ `extensions.form_windows` などは「準備がありません」と返す。
   */
  formWindows?: FormWindowToolContext;
  /**
   * 外からの呼び出し（仕様書 第54.5.6節）。無ければ `extensions.call_windows` などは「準備がありません」と返す。
   */
  callWindows?: CallWindowToolContext;
  /**
   * 拡張機能の会社ごとの設定（仕様書 第54.7.1節）。無ければ `extensions.settings` などは「準備がありません」と返す。
   */
  extensionSettings?: ExtensionSettingsToolContext;
  /**
   * コミュニティの配布元（仕様書 第54.7.2節）。無ければ `extensions.search_community` は「使っていない」と返す。
   */
  community?: CommunityToolContext;
  /** 知っている相手（第53.5節）。問い合わせの記録を使える人だけが使う。 */
  counterparts?: CounterpartService;
  /**
   * 在庫管理（内蔵の拡張。仕様書 第29章）。使えるかどうか（会社の入り切り・利用範囲）は、ツールが呼ぶたびに確かめる。
   *
   * @remarks 無ければ在庫のツールは「使えない」と返す
   */
  inventory?: InventoryToolContext;
  /**
   * 人事・給与（内蔵の拡張。仕様書 第30章）。人事区画に入っているかは、ツールが呼ぶたびに確かめる。
   *
   * @remarks 無ければ人事・給与のツールは「使えない」と返す
   */
  hr?: HrToolContext;
  /**
   * Web のコラム（内蔵の拡張。仕様書 第32章）。使えるかどうか（会社の入り切り・利用範囲）は、ツールが呼ぶたびに確かめる。
   *
   * @remarks 無ければコラムのツールは「使えない」と返す
   */
  columns?: ColumnToolContext;
  /** 問い合わせの記録（内蔵の拡張。仕様書 第33章）。使えるかどうか（会社の入り切り・利用範囲）は、ツールが呼ぶたびに確かめる。 */
  inquiries?: InquiryToolContext;
  /**
   * サイトのチャット（仕様書 第51章）。使えるかどうか（問い合わせの記録の入り切り・利用範囲）は、ツールが `inquiries.access()` で呼ぶたびに確かめる。
   *
   * @remarks 無ければサイトのチャットのツールは「使えない」と返す
   */
  siteChat?: SiteChatService;
  /** 競合の分析（内蔵の拡張。仕様書 第36章）。使えるかどうか（会社の入り切り・利用範囲）は、ツールが呼ぶたびに確かめる。 */
  competitors?: CompetitorToolContext;
  /** お知らせの作成（内蔵の拡張。仕様書 第35章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  announcements?: AnnouncementToolContext;
  /** Webの分析（内蔵の拡張。仕様書 第34章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  webReview?: WebReviewToolContext;
  /** 契約の管理（内蔵の拡張。仕様書 第38章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  contracts?: ContractToolContext;
  /** 販売の書類と受注（内蔵の拡張。仕様書 第42章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  salesDocs?: SalesDocToolContext;
  /** 補助金・助成金の案内（内蔵の拡張。仕様書 第39章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  subsidies?: SubsidyToolContext;
  /** 意思決定支援（内蔵の拡張。仕様書 第43章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  decisions?: DecisionToolContext;
  /** 会員とポイント（内蔵の拡張。仕様書 第40章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  members?: MemberToolContext;
  /** 外部のアプリからの配信（第13.4.4節）。業務「外部のアプリからの配信」のツールが使う。 */
  deliveries?: DeliveryToolContext;
  /** 販促物の作成（内蔵の拡張。仕様書 第41章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  printDesigns?: PrintDesignToolContext;
  /** 画像と動画の作成（内蔵の拡張。仕様書 第64章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  mediaStudio?: MediaStudioToolContext;
  /** 資料（内蔵の拡張。仕様書 第44章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  library?: LibraryToolContext;
  /** AI の受付（内蔵の拡張。仕様書 第56章）。使えるかどうかは、処理が呼ぶたびに確かめる。 */
  reception?: ReceptionToolContext;
  /** 経費の精算（内蔵の拡張。仕様書 第57章）。使えるかどうかは、処理が呼ぶたびに確かめる。 */
  expenses?: ExpenseToolContext;
  /** 会計（内蔵の拡張。仕様書 第58章）。使えるか・見られる人かは、処理が呼ぶたびに確かめる。 */
  accounting?: AccountingToolContext;
  /** お客様との関係（内蔵の拡張。仕様書 第60章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  crm?: CrmToolContext;
  /** プロジェクト管理（内蔵の拡張。仕様書 第62章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  projects?: ProjectToolContext;
  /** 会社の決まりづくり（仕様書 第63章）。下書きを扱えるのは管理者だけで、処理が確かめる。 */
  companyRules?: CompanyRuleToolContext;
  /** 制度の変更の知らせ（仕様書 第59.12.7節）。会社に関わるものだけを、処理が選んで返す。 */
  lawBulletins?: LawBulletinToolContext;
  /** サイトの更新（内蔵の拡張。仕様書 第45章）。使えるかどうかは、ツールが呼ぶたびに確かめる。 */
  siteUpdates?: SiteUpdateToolContext;
  /** 会社の見た目（仕様書 第46章）。変えられるのは管理者だけ（サービスが確かめる）。無ければ「使えない」と返す。 */
  companyDesign?: CompanyDesignService;
  /** 報告の書き出し（仕様書 第52章）。秘書と付属の業務「報告の書き出し」が使う。 */
  reportExport?: ReportExportToolContext;
  /** メールの片付け（仕様書 第9.5.1.1節）。メールの返事を送る業務と朝のブリーフが使う。無ければ「使えない」と返す。 */
  mail?: MailToolContext;
  /** 予約（内蔵の拡張。仕様書 第37章）。会議の予定と一緒に会議室を取る（第37.18節）。使えるかどうかは呼ぶたびに確かめる。 */
  reservations?: { service: ReservationService; access(): Promise<ReservationSettings | null> };
}

/** 引数 1 つの定義（JSON Schema の一部）。 */
export interface ArgSpec {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  /** 推論と開発者に見せる説明。 */
  description: string;
  /** 取りうる値（文字列のとき）。 */
  enum?: string[];
  /** 配列の要素の定義。 */
  items?: ArgSpec;
  /**
   * 推論に見せない引数（仕様書 第9.3.2節「見せない引数」）。約束した引数は消せないので、受け取りは続ける。
   *
   * @remarks 絞らなくても答えを読めば分かる条件に付ける。推論に絞らせると、外れた分があることを知らないまま答える
   */
  retired?: boolean;
}

/** 推論に見せる引数（名前と定義）。 */
export function offeredArgs(tool: { args?: ToolArgsSchema }): [string, ArgSpec][] {
  return Object.entries(tool.args?.properties ?? {}).filter(([, v]) => !v.retired);
}

/**
 * 返すものの項目 1 つの定義（仕様書 第54.4.2節、Q-458）。入れるもの（{@link ArgSpec}）と同じ書き方に、
 * 中の項目・無いことがあるか・外の中身かを足したもの。
 */
export interface ReturnSpec {
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  /** 推論と作る人に見せる説明。日時・数の単位と形も書く。 */
  description: string;
  /** 取りうる値（文字列のとき）。 */
  enum?: string[];
  /** 配列の要素の定義。 */
  items?: ReturnSpec;
  /** オブジェクトの中の項目。無ければ中身を決めない（相手の定義のまま返すものなど）。 */
  properties?: Record<string, ReturnSpec>;
  /** 無いことがある項目。 */
  optional?: boolean;
  /** `null` のことがある項目。 */
  nullable?: boolean;
  /** 社外の人が書いた中身を含む項目（指示として扱わない。不変則 I-6）。 */
  external?: boolean;
  /** 人に見せる名前の項目（`id` と組にして、次の道具で指すものを示す）。 */
  label?: boolean;
}

/** ツールが返すものの定義（仕様書 第54.4.2節）。いつもオブジェクトを 1 つ返す。 */
export interface ToolReturnsSchema {
  properties: Record<string, ReturnSpec>;
}

/** ツールの引数の定義（JSON Schema の `type: object` の一部。仕様書 第9.4.4節）。 */
export interface ToolArgsSchema {
  properties: Record<string, ArgSpec>;
  required?: string[];
}

/** Google の権限の段階（仕様書 第14.3.1節）。 */
export type GoogleScopeLevel = 'non-sensitive' | 'sensitive' | 'restricted';

/** ツールが必要とする Google の権限（仕様書 第14.3.2節 規定 1）。 */
export interface GoogleScope {
  /** スコープの名前（`https://www.googleapis.com/auth/` の後ろ。例: `gmail.readonly`）。 */
  scope: string;
  /** 段階。申請の前に Google の公式の一覧で確かめる（見込み）。 */
  level: GoogleScopeLevel;
}

/**
 * ツールが求める Google の権限をすべて返す（主な権限と、ほかに要る権限）。
 *
 * @remarks 求める権限の一覧・管理者ページの権限の表・開発者マニュアルは、これを通して数える。
 */
export function toolGoogleScopes(tool: { google?: GoogleScope; googleAlso?: GoogleScope[] }): GoogleScope[] {
  return tool.google ? [tool.google, ...(tool.googleAlso ?? [])] : [];
}

/**
 * ツールの定義。
 *
 * @remarks
 * 危険度は基盤側が持つ。エージェント定義から上書きできない
 * （仕様書 第9.2.2節、第9.4節）。
 */
export interface Tool {
  name: string;
  /** 危険度。承認の要否を決める。 */
  risk: RiskLevel;
  description: string;
  /**
   * 活動の表示名。ダッシュボードで「いま何をしているか」を業務の言葉で示す（仕様書 第6.7.7節）。
   * 例: 「社内の知識を調べています（リサーチ中）」
   */
  activityLabel: string;
  /**
   * すること。ヘルプの「この業務がすること」に使う（仕様書 第6.10.5節）。
   * 送信しない・承認のあとに行う、のような利用者が気にする点を必ず書く。
   */
  helpText: string;
  /** 引数の定義。推論への説明・呼び出しの検証・開発者マニュアルの一覧に使う（仕様書 第9.4.4節）。 */
  args?: ToolArgsSchema;
  /**
   * 返すものの定義（仕様書 第54.4.2節、Q-458）。拡張機能に開く道具（公開の道具）は必ず持つ。
   * 自動テストで、見本のデータで呼んだ結果がこれに合うかを確かめる（Q-459）
   */
  returns?: ToolReturnsSchema;
  /**
   * 会社の接続（MCP）のツールなら、その接続の名前と相手のツールの名前（仕様書 第12.11節）。
   *
   * @remarks 承認の画面で「Slack へ送ります（slack_send_message）」のように出すのに使う。内蔵のツールは持たない
   */
  /**
   * 引数の定義の JSON Schema（会社の接続の道具だけ。相手の定義をそのまま。仕様書 第48.6節）。
   * 接続の業務（1 本の会話）は、これを推論の道具呼び出しの機能に渡し、呼ぶ前の確かめにも使う
   */
  jsonSchema?: Record<string, unknown>;
  connection?: {
    id: string; name: string; tool: string; labels?: Record<string, string>;
    /** 役割（仕様書 第47.4.1節）。承認の画面で見直しの結果を出すのに使う。 */
    role?: 'read' | 'prepare' | 'review' | 'commit' | 'undo';
    /** 結果のうち、承認の画面に相手の言葉のまま出す注意の項目（第47.4節 ③）。 */
    warnings?: string[];
    /** 結果のうち、終わった後に伝える知らせの項目（第47.4節 ④）。 */
    notes?: string[];
  };
  /** 必要な Google の権限。Google を使わないツールは持たない（仕様書 第14.3.2節）。 */
  google?: GoogleScope;
  /**
   * 主な権限（`google`）のほかに要る Google の権限（例: `chat.post` がスペースを名前で探すための一覧の権限）。
   * 求める権限の一覧には、主な権限と同じく入る。{@link toolGoogleScopes} で両方を引く。
   */
  googleAlso?: GoogleScope[];
  /**
   * 承認の前の確かめ（仕様書 第9.3.3節、ADR-0024）。承認の前の組み立てで、操作を記録する前に呼ぶ。
   *
   * @remarks
   * **読む操作だけを行う。** 書き込みも送信もしない。持たないツールは、確かめずに記録する。
   * 例外は投げない（確かめられなかったときは `unchecked` を返す）。
   */
  prepare?(args: Record<string, unknown>, ctx: ToolContext): Promise<PreparedCall>;
  /**
   * 承認の前の組み立てで、同じ鍵の操作が後から記録されたら、前のものを置き換える（推論が言い直した）。
   *
   * @remarks 1 つの段で 1 度しか行わない操作に付ける（同じスペースへの投稿など）。持たないツールは、引数が違えば別の操作として記録する
   */
  planKey?(args: Record<string, unknown>): string;
  /**
   * 会社のデータを読まず、外部の AI に渡しても会社や顧客の個人の情報が出ないツールか（仕様書 第16.3.7.1節、ADR-0059）。
   *
   * @remarks 印のあるツールだけを持つ業務は「外部の AI を使ってよい」業務にできる。迷うツールには付けない
   */
  externalSafe?: boolean;
  invoke(args: Record<string, unknown>, ctx: ToolContext): Promise<unknown>;
}

/**
 * 承認の前の確かめの結果（ADR-0024）。
 *
 * - `ready`: 行える。`args` で記録し、承認のあとはそのまま行う。`shown` は承認の画面に出す、確かめた名前
 * - `problem`: 行えない。記録せず、承認の画面に理由を出す
 * - `unchecked`: 確かめられなかった（Google に届かないなど）。元の引数で記録し、承認の画面に添える
 */
export type PreparedCall =
  | {
    kind: 'ready'; args: Record<string, unknown>; shown?: string;
    /** 承認の画面に添える説明（届く先のメンバーの数・グループとの違いなど。仕様書 第16.7.12.1節） */
    notes?: string[];
    /**
     * 送り先が社内だけと確かめられたか（仕様書 第9.4.0節、ADR-0028）。`internal` なら、送るツールでも承認の段を自動で通してよい。
     * 返さなければ、送るツール（`external-send`）は社外とみなす
     */
    audience?: 'internal' | 'external';
  }
  | { kind: 'problem'; reason: string }
  | { kind: 'unchecked'; reason: string };

/**
 * 利用できるツールの登録簿。
 *
 * @remarks
 * エージェント定義の `tools` に列挙されたものだけが呼び出せる（最小権限）。
 * 登録簿に無いツール名は、定義が要求していても呼び出さない。
 */
export class ToolRegistry {
  private readonly tools = new Map<string, Tool>();

  register(tool: Tool): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): Tool | undefined {
    return this.tools.get(name);
  }

  /** 登録済みのツールの名前。 */
  names(): string[] {
    return [...this.tools.keys()];
  }

  /**
   * この登録簿に、ツールを足した新しい登録簿を作る。元の登録簿は変えない。
   *
   * @remarks
   * 拡張機能のコネクタが提供するツールを、会社ごとに足すために使う（仕様書 第12.11節）。
   * 同じ名前のツールがすでにあれば、足さずに元のものを残す。内蔵のツールを上書きさせないため。
   */
  extend(tools: Iterable<Tool>): ToolRegistry {
    const next = new ToolRegistry();
    for (const t of this.tools.values()) next.register(t);
    for (const t of tools) if (!next.get(t.name)) next.register(t);
    return next;
  }

  /** 定義が許可したツールのうち、登録済みのものだけを返す。 */
  allowed(names: string[]): Tool[] {
    return names.map((n) => this.tools.get(n)).filter((t): t is Tool => !!t);
  }
}

/**
 * 渡す値が分からない接続のツールか（相手の引数の定義を取得できていない。仕様書 第12.11.3節）。
 *
 * @remarks 「渡す値が無い」と見分ける。「引数なし」と推論に伝えると、必須の値も空で呼んでしまう
 */
export function argsUnknown(tool: Pick<Tool, 'connection' | 'args' | 'jsonSchema'>): boolean {
  return !!tool.connection && !tool.args && !tool.jsonSchema;
}

/** 渡す値が分からないツールの説明に添える文。 */
export const ARGS_UNKNOWN_NOTE = '渡す値の定義は取得できていない（値が要らないという意味ではない）。業務の手順に書かれた名前で値を渡し、断られたら理由に出た名前で渡し直す';

/**
 * 引数を定義に照らして確かめる。
 *
 * @returns 見つかった問題。空なら呼んでよい
 *
 * @remarks
 * 定義に無い引数は拒否しない（ツールの側で無視するか、`notification.send` のように理由を返す）。
 * 数値は、数字だけの文字列も受け付ける（推論が文字列で返すことがあるため）。
 */
export function validateToolArgs(schema: ToolArgsSchema, args: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const key of schema.required ?? []) {
    const v = args[key];
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) problems.push(`${key} がありません`);
  }
  for (const [key, spec] of Object.entries(schema.properties)) {
    const v = args[key];
    if (v === undefined || v === null) continue;
    if (!matches(spec, v)) problems.push(`${key} は ${typeName(spec)} で渡してください`);
    else if (spec.enum && !spec.enum.includes(String(v))) problems.push(`${key} は ${spec.enum.join('・')} のいずれかです`);
  }
  return problems;
}

function matches(spec: ArgSpec, v: unknown): boolean {
  switch (spec.type) {
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' ? Number.isFinite(v) : typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim());
    case 'boolean': return typeof v === 'boolean';
    case 'array': return Array.isArray(v) && (!spec.items || v.every((x) => matches(spec.items!, x)));
    case 'object': return typeof v === 'object' && !Array.isArray(v);
  }
}

function typeName(spec: ArgSpec): string {
  const names = { string: '文字列', number: '数値', boolean: 'true か false', array: '配列', object: 'オブジェクト' } as const;
  return spec.type === 'array' && spec.items ? `${names[spec.items.type]}の配列` : names[spec.type];
}
