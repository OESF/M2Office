/**
 * @file 会社ごとの設定（会社情報・自社の書き方・自動化ポリシー・業務の有効化）と、個人設定の型と既定値。
 *
 * @see 仕様書 第6.5節 個人設定
 * @see 仕様書 第6.6節 管理者ページ
 * @see 仕様書 第9.4節 会社ごとの自動化ポリシー
 * @see 仕様書 第16.7節 グループと利用範囲
 */

import type { AccessSettings } from './access.js';
import { DEFAULT_INVENTORY_SETTINGS, type InventorySettings } from './inventory.js';
import { DEFAULT_HR_SETTINGS, type HrSettings } from './hr.js';
import { DEFAULT_SIGNAGE_SETTINGS, type SignageSettings } from './signage.js';
import { DEFAULT_WEB_COLUMN_SETTINGS, type WebColumnSettings } from './web-columns.js';
import { DEFAULT_INQUIRY_SETTINGS, type InquirySettings } from './inquiries.js';
import { DEFAULT_COMPETITOR_SETTINGS, type CompetitorSettings } from './competitors.js';
import { DEFAULT_ANNOUNCEMENT_SETTINGS, type AnnouncementSettings } from './announcements.js';
import { DEFAULT_CONTRACT_SETTINGS, type ContractSettings } from './contracts.js';
import { DEFAULT_SALES_DOCS_SETTINGS, type SalesDocsSettings } from './sales-docs.js';
import { DEFAULT_RESERVATION_SETTINGS, type ReservationSettings } from './reservations.js';
import { DEFAULT_SUBSIDY_SETTINGS, type SubsidySettings } from './subsidies.js';
import { DEFAULT_DECISION_SETTINGS, type DecisionSettings } from './decisions.js';
import { DEFAULT_MEMBER_SETTINGS, type MemberSettings } from './members.js';
import { DEFAULT_PRINT_DESIGN_SETTINGS, type PrintDesignSettings } from './print-designs.js';
import { DEFAULT_MEDIA_STUDIO_SETTINGS, type MediaStudioSettings } from './media-studio.js';
import { DEFAULT_LIBRARY_SETTINGS, type LibrarySettings } from './library.js';
import { DEFAULT_RECEPTION_SETTINGS, type ReceptionSettings } from './reception.js';
import { DEFAULT_EXPENSES_SETTINGS, type ExpensesSettings } from './expenses.js';
import { DEFAULT_ACCOUNTING_SETTINGS, type AccountingSettings } from './accounting.js';
import { DEFAULT_CRM_SETTINGS, type CrmSettings } from './crm.js';
import { DEFAULT_PROJECTS_SETTINGS, type ProjectsSettings } from './projects.js';
import { DEFAULT_SITE_UPDATES_SETTINGS, type SiteUpdatesSettings } from './site-updates.js';
import { DEFAULT_WEB_REVIEW_SETTINGS, type WebReviewSettings } from './web-review.js';

/** 会社情報（仕様書 第6.6.1節）。帳票とメールの署名に使う。 */
export interface CompanyInfo {
  /** 正式な会社名（前株・後株を含む）。 */
  legalName: string;
  /** 略称（例: OESF。仕様書 第6.6.1節）。秘書が名乗るときの会社の呼び方と、画面の見出しに使う。 */
  shortName: string;
  /** 郵便番号（例: 123-4567）。帳票の差出人に「〒」を付けて出す。 */
  postalCode: string;
  address: string;
  phone: string;
  /** 会計年度の開始月（1〜12）。個人事業では使わず、年度は 1 月から（第61.4節）。 */
  fiscalYearStartMonth: number;
  /**
   * 事業の形態（第61.3節、ADR-0194）。人事・給与と 2 つの会計が同じ値を使う。どちらの会計を有効にしたかで決まり、
   * 会計を使わない会社は人事・給与の設定で選ぶ。人事・給与の設定の `office.form` は、この値の写し
   */
  businessForm: 'corporation' | 'sole';
  /** 適格請求書発行事業者の登録番号（T＋13 桁）。未登録なら空文字。 */
  invoiceRegistrationNumber: string;
  /** 消費税の端数処理（税率ごとに 1 回）。 */
  taxRounding: 'floor' | 'round' | 'ceil';
  /** 締め日（1〜28、または月末）。 */
  closingDay: number | 'end';
  /** 支払サイト（例: 翌月末払い）。 */
  paymentTerms: string;
  /** 会社のロゴ（PNG・JPEG のファイル ID。仕様書 第6.6.1節）。画面の左上に出す。無ければ `null`。 */
  logoFileId: string | null;
  /** 自社の Web サイト（仕様書 第36.4節）。競合の分析が自社の像をまとめるときに読む。無ければ空文字。 */
  website: string;
  /**
   * 営業する曜日（0=日曜〜6=土曜。第6.6.1節・第 0.243.0 版）。朝のブリーフなど「会社の営業日」の定時実行は、この曜日にだけ動く。
   * 土日に営業する店・年中無休の会社は、ここで選ぶ
   */
  businessDays: number[];
  /** 祝日を休みにするか（会社の営業日から祝日を外す） */
  holidaysClosed: boolean;
}

/** 自社の書き方（仕様書 第15.2.1節）。すべてのエージェントに同じものを差し込む。 */
export interface WritingStyle {
  /** 自社の呼び方（弊社・当社など）。 */
  selfReference: string;
  greeting: string;
  closing: string;
  signature: string;
  /** 用語の言い換え。`avoid` と書かず `use` と書く。 */
  terms: { use: string; avoid: string }[];
  notes: string;
}

export type ApprovalPolicy = 'require' | 'allow';

/**
 * 自動化ポリシー（仕様書 第9.4節「会社ごとの自動化ポリシー」）。
 *
 * @remarks
 * 設定できるのは `write-internal` だけである。`external-send` 以上は項目自体を持たない。
 */
export interface AutomationPolicy {
  /** 社内への書き込みの既定。 */
  writeInternal: ApprovalPolicy;
  /** エージェントごとの例外。無いものは全体に従う。 */
  perAgent: Record<string, ApprovalPolicy>;
}

export interface AgentSettings {
  /** 無効にしたエージェントの ID。 */
  disabled: string[];
}

/**
 * 効果の推計の設定（仕様書 第6.7.12節）。
 *
 * @remarks 値が無い業務は、公式（クルーなら作った人）の値を使う。
 */
export interface EffectSettings {
  /** 第 0.778.0 版より前の設定（1 件で短くなる分だけ）。読むだけで、保存し直すと {@link works} に移る。 */
  minutesPerRun: Record<string, number>;
  /** 会社が決めた時間（業務の ID ごと。手作業なら・M2Office なら。分）。 */
  works?: Record<string, { before: number; after: number }>;
}

/**
 * 管理者の初期設定の進み具合のうち、他のデータから判定できないもの（仕様書 第6.10.3節）。
 */
export interface TenantOnboarding {
  /** 「業務と承認」を一度保存した日時。 */
  agentsReviewedAt: string | null;
  /** 従業員へダッシュボードの見える範囲を知らせたと、管理者が記録した日時。 */
  employeesNotifiedAt: string | null;
  /**
   * 管理者のセットアップウィザードを終えた日時（仕様書 第6.10.3節、ADR-0130）。
   * `null` か無ければ、管理者がログインするたびにウィザードを出す。第 0.536.0 版より前からある会社は、移行 188 で済みにした。
   */
  wizardDoneAt?: string | null;
  /** セットアップウィザードの「拡張機能」の段で、使う拡張機能を一度保存した日時（第 0.537.0 版）。ウィザードだけの段で、チェックリストには出さない。 */
  extensionsReviewedAt?: string | null;
  /** 会社の決まりを「今は要らない」と選んだ日時（仕様書 第63.12節）。チェックリストの項目を済みにする。 */
  rulesNotNeededAt?: string | null;
  /** 社長のほかに働いている人の数（人事の台帳が無い会社に 1 度だけ聞く。仕様書 第63.4節）。 */
  headcount?: number | null;
  /** 「10 人に近づいた」知らせを閉じた日時（1 度だけ出す。仕様書 第63.4節）。 */
  rulesTenSeenAt?: string | null;
  /** 残業や、休みの日の仕事があるか（人数と一緒に 1 度だけ聞く。仕様書 第63.18.9節）。 */
  overtime?: boolean | null;
  /** 36 協定の案内を「届け出ている」で閉じた日時。 */
  agreement36At?: string | null;
}

/**
 * スライドのテンプレート（仕様書 第9.4.2節「スライドのテンプレート」）。Google スライドのファイルを URL で登録する。
 */
export interface SlideTemplate {
  id: string;
  name: string;
  /** Google スライドのファイルの ID（URL の `/presentation/d/<ID>/` の部分）。 */
  presentationId: string;
  description: string;
  /** 既定のテンプレートか。登録があれば 1 つだけが既定になる。 */
  isDefault: boolean;
}

export interface SlidesSettings {
  templates: SlideTemplate[];
  /**
   * 会社の既定にした組み込みのデザインの ID（第9.4.2節「組み込みのデザイン」）。決めていれば、登録したテンプレートの既定より先に使う。
   * 前の版の設定には無い（無ければ、テンプレートの既定、それも無ければ組み込みの「ビジネス」）
   */
  defaultDesign?: string | null;
  /**
   * 文書の会社の既定のテンプレート（`theme:<ID>`。会社のテンプレート。第9.5.5.2節「文書のテンプレート」）。無ければ「標準」。
   */
  defaultDocTemplate?: string | null;
  /**
   * 表の会社の既定のテンプレート（`theme:<ID>`。会社のテンプレート。第9.5.5.2節「表の作成の扱いとテンプレート」）。無ければ「標準」。
   */
  defaultSheetTemplate?: string | null;
}

/**
 * Google スライドの URL か ID から、ファイルの ID を取り出す。取り出せなければ `null`。
 *
 * @example parsePresentationId('https://docs.google.com/presentation/d/1EVrKer.../edit') // '1EVrKer...'
 */
export function parsePresentationId(input: string): string | null {
  const s = input.trim();
  const fromUrl = /\/presentation\/d\/([A-Za-z0-9_-]{20,})/.exec(s);
  if (fromUrl) return fromUrl[1]!;
  return /^[A-Za-z0-9_-]{20,}$/.test(s) ? s : null;
}

/**
 * 組織知識の言い換え（仕様書 第11.7.7節）。同じ意味の言葉の組で、言葉による検索（段階 2）を補う。
 */
export interface KnowledgeSettings {
  /** 標準の言い換え（`STANDARD_SYNONYMS`）を使うか。既定は使う。 */
  standardSynonyms: boolean;
  /** 第 0.115.0 版より前に会社が登録した言い換えの組。そのまま効かせ、新しくは登録しない（第11.7.7.0節）。 */
  synonyms: string[][];
}

/**
 * 標準の言い換え。労務と経費でよく使う組（第11.7.7節の表）。
 *
 * @remarks 会社の設定でまとめて無効にできる。一部だけ直すときは、無効にして自社の組として登録し直す。
 */
export const STANDARD_SYNONYMS: readonly (readonly string[])[] = [
  ['育休', '育児休業'],
  ['産休', '産前産後休業'],
  ['介護休業', '介護休み'],
  ['有休', '有給', '年休', '年次有給休暇'],
  ['忌引', '忌引き', '慶弔休暇'],
  ['残業', '時間外労働', '時間外勤務'],
  ['休日出勤', '休日労働'],
  ['在宅勤務', 'テレワーク', 'リモートワーク'],
  ['給料', '給与', '賃金'],
  ['ボーナス', '賞与'],
  ['退職金', '退職手当'],
  ['宿代', 'ホテル代', '宿泊費'],
  ['日当', '出張手当'],
  ['立替', '立て替え', '経費精算'],
];

/**
 * プライバシーの設定（仕様書 第14.3.2節）。
 */
export interface PrivacySettings {
  /** Google から取得したデータを、実行が終わってから残す日数（0〜7）。0 は実行が終わったらすぐ消す。 */
  googleDataRetentionDays: number;
}

/**
 * ダッシュボードの見せ方（仕様書 第6.7.4.1節、Q-64）。
 */
export interface DashboardSettings {
  /** 人の状態の粒度。`names`: 個人名で表示（既定）、`counts`: 人数と業務だけ。 */
  people: 'names' | 'counts';
}

/**
 * 帳票の体裁（仕様書 第15.2.2節、Q-57）。
 *
 * @remarks
 * 自社の書き方（{@link WritingStyle}）は文章の規則で、推論に渡す指示文に差し込まれる。
 * こちらは帳票を描くための値であり、推論を通さない。混ぜないために分けて持つ。
 */
export interface InvoiceStyle {
  /** ロゴの画像（PNG・JPEG）のファイル ID。未設定なら出さない。 */
  logoFileId: string | null;
  /** 振込先（銀行名・支店・種別・番号・名義）。1 つの文として持つ。 */
  bankAccount: string;
  /** 支払期限の既定（例: 翌月末）。 */
  paymentDue: string;
  /** 備考の定型文。毎回入れる断り書き。 */
  notes: string;
  /**
   * 印を押すか（第15.2.3節）。印影が登録されていれば印影を、無ければ薄い「印」の字を、差出人の会社名に重ねて出す。
   * 項目の名前は、印の欄（四角の枠）だった頃のまま
   */
  sealBox: boolean;
  /**
   * 印影（社印）の画像の置き場のキー（第15.2.3節、Q-240）。ファイルの記録を作らず、誰のファイルの一覧にも出さない。
   * 管理者の印影の受け口だけが書き換える（設定の保存では変えない）
   */
  sealFileId: string | null;
  /** 印影の画像の形式。 */
  sealKind: 'png' | 'jpeg' | null;
  /** 見積書の型と文言（第15.2.3節）。 */
  quote: QuoteStyle;
}

/** 帳票の型（第15.2.3節）。`ruled` はよくある罫線の表の見積書、`simple` は最小限の体裁。 */
export type QuoteTemplate = 'ruled' | 'simple';

/** 見積書の型と文言（第15.2.3節、Q-240）。会社が見本の見積書を渡すと、AI が寄せて入れる。 */
export interface QuoteStyle {
  template: QuoteTemplate;
  /** 表題（例: 御見積書）。 */
  title: string;
  /** 前文（例: 下記の通り、御見積申し上げます。）。罫線の表だけで使う。 */
  greeting: string;
  /** 情報の欄の言い方。 */
  labels: { number: string; issued: string; payment: string; validUntil: string };
  /** お支払い条件の既定（例: お振込）。空なら欄を出さない。 */
  paymentTerms: string;
  /** 有効期限の既定（発行から何日）。 */
  validDays: number;
  /** 見積書の備考の定型文（請求書の備考の定型文とは別）。 */
  notes: string;
}

/** 見積書の型と文言の既定。 */
export const DEFAULT_QUOTE_STYLE: QuoteStyle = {
  template: 'ruled', title: '御見積書', greeting: '下記の通り、御見積申し上げます。',
  labels: { number: '見積番号', issued: '発行日', payment: 'お支払い条件', validUntil: '有効期限' },
  paymentTerms: '', validDays: 30, notes: '',
};

/**
 * 名刺管理（内蔵の拡張。仕様書 第27章・第12.13節）の会社の設定。
 *
 * @remarks 切ってもデータは消さない。入れ直せば戻る（第12.13節）
 */
export interface CardsSettings {
  /** 名刺管理を使うか。既定は入（第27.2節）。 */
  enabled: boolean;
  /** 取り込んだ名刺の既定の範囲。既定は会社で共有（第27.7節）。 */
  defaultScope: 'company' | 'personal';
  /** 名刺を交換した相手のメールの署名から、異動・昇進・電話の変更を名刺に反映するか。既定は入（第27.6.1節、ADR-0057）。 */
  mailSignature: boolean;
  /** まとめてのメールで、本人の承認のあとに管理者の承認を加えるか。既定は切り（第27.9.1節）。 */
  bulkMailAdminApproval: boolean;
}

export interface TenantSettings {
  company: CompanyInfo;
  writingStyle: WritingStyle;
  automation: AutomationPolicy;
  agents: AgentSettings;
  effect: EffectSettings;
  onboarding: TenantOnboarding;
  /** 業務ごとの利用範囲（第16.7節）。 */
  access: AccessSettings;
  /** スライドのテンプレート（第9.4.2節）。 */
  slides: SlidesSettings;
  /** 組織知識の言い換え（第11.7.7節）。 */
  knowledge: KnowledgeSettings;
  /** Google から取得したデータの保持（第14.3.2節）。 */
  privacy: PrivacySettings;
  /** ダッシュボードの見せ方（第6.7.4.1節）。 */
  dashboard: DashboardSettings;
  /** 帳票の体裁（第15.2.2節）。 */
  invoice: InvoiceStyle;
  /** 名刺管理（第27章）。 */
  cards: CardsSettings;
  /** 在庫管理（第29章）。 */
  inventory: InventorySettings;
  /** 人事・給与（第30章）。 */
  hr: HrSettings;
  /** サイネージ（第31章）。 */
  signage: SignageSettings;
  /** Web のコラム（第32章）。 */
  webColumns: WebColumnSettings;
  /** 問い合わせの記録（第33章）。 */
  inquiries: InquirySettings;
  /** 競合の分析（第36章）。 */
  competitors: CompetitorSettings;
  /** お知らせの作成（第35章）。 */
  announcements: AnnouncementSettings;
  /** Webの分析（第34章）。 */
  webReview: WebReviewSettings;
  /** 契約の管理（内蔵の拡張。第38章） */
  contracts: ContractSettings;
  /** 販売の書類と受注（内蔵の拡張。第42章） */
  salesDocs: SalesDocsSettings;
  /** 会議室・社用車・備品の予約（内蔵の拡張。第37章） */
  reservations: ReservationSettings;
  /** 補助金・助成金の案内（内蔵の拡張。第39章） */
  subsidies: SubsidySettings;
  /** 意思決定支援（内蔵の拡張。第43章） */
  decisions: DecisionSettings;
  /** 会員とポイント（内蔵の拡張。第40章） */
  members: MemberSettings;
  /** 販促物の作成（内蔵の拡張。第41章） */
  printDesigns: PrintDesignSettings;
  /** 画像と動画の作成（内蔵の拡張。仕様書 第64章）。入り切りと、月に描ける絵の数。 */
  mediaStudio: MediaStudioSettings;
  /** 資料（内蔵の拡張。仕様書 第44章）。既定は切り。 */
  library: LibrarySettings;
  /** サイトの更新（内蔵の拡張。仕様書 第45章）。既定は切り。 */
  siteUpdates: SiteUpdatesSettings;
  /** AI の受付（内蔵の拡張。仕様書 第56章）。既定は切り。 */
  reception: ReceptionSettings;
  /** 経費の精算（内蔵の拡張。仕様書 第57章）。既定は切り。 */
  expenses: ExpensesSettings;
  /** 会計（内蔵の拡張。仕様書 第58章）。既定は切り。 */
  accounting: AccountingSettings;
  /** お客様との関係（CRM。内蔵の拡張。仕様書 第60章）。既定は切り。 */
  crm: CrmSettings;
  /** プロジェクト管理（内蔵の拡張。仕様書 第62章）。既定は切り。 */
  projects: ProjectsSettings;
  /** 会社の AI の方針（第16.3.7.1節、ADR-0059）。 */
  aiPolicy: AiPolicySettings;
  /** AI の利用の上限（第6.6.2節、ADR-0079）。 */
  aiLimits: AiLimitSettings;
  /**
   * 拡張機能の会社ごとの設定の値（第54.7.1節）。拡張機能の ID → 項目の鍵 → 値。
   * 値は確かめて整えたもの（人は利用者 ID、グループはグループの ID、フォルダはドライブのフォルダの ID）。
   */
  extensionSettings: Record<string, Record<string, string | number>>;
}

/**
 * AI の利用の上限（仕様書 第6.6.2節「AI の利用の記録と上限」、ADR-0079）。
 *
 * @remarks 1 人の上限は人に表を作らせず、会社の上限に対する割合で決める（ADR-0028）
 */
export interface AiLimitSettings {
  /** 会社の月の上限（円）。`null` は管理者が決めていない（運営一括の会社は配備の既定、自社の鍵の会社は上限なし）。 */
  monthlyJpy: number | null;
  /** 1 人が使える割合（会社の月の上限に対する。0.1〜1。既定 0.4）。 */
  perUserShare: number;
}

/** 1 人の上限の既定（会社の月の上限の 4 割）。 */
export const DEFAULT_AI_PER_USER_SHARE = 0.4;

/**
 * 会社の AI の方針（仕様書 第16.3.7.1節、ADR-0059）。
 *
 * - `cloud`: クラウドの AI（Gemini）を使う（いまの形）
 * - `local-first`: ローカル AI を既定にし、外部の AI は「外部の AI を使ってよい」印を付けた業務だけ
 * - `local-only`: 外部の AI を使わない
 *
 * @remarks `local-first`・`local-only` はローカルの形（第8.6節）でだけ効く。クラウドの形では `cloud` として扱う
 */
export type AiPolicyMode = 'cloud' | 'local-first' | 'local-only';

export interface AiPolicySettings {
  mode: AiPolicyMode;
}

/** 設定が未保存の会社に使う既定値。 */
export const DEFAULT_TENANT_SETTINGS: TenantSettings = {
  company: {
    legalName: '', shortName: '', postalCode: '', address: '', phone: '', fiscalYearStartMonth: 4, businessForm: 'corporation',
    invoiceRegistrationNumber: '', taxRounding: 'floor', closingDay: 'end', paymentTerms: '', logoFileId: null, website: '',
    // 営業日は既定で月〜金・祝日は休み（第 0.243.0 版）
    businessDays: [1, 2, 3, 4, 5], holidaysClosed: true,
  },
  writingStyle: { selfReference: '弊社', greeting: '', closing: '', signature: '', terms: [], notes: '' },
  // 社内への書き込みは既定で承認なし。人に判断を求めるのは社外とお金だけ（第9.4.0節、ADR-0028）
  automation: { writeInternal: 'allow', perAgent: {} },
  agents: { disabled: [] },
  effect: { minutesPerRun: {}, works: {} },
  onboarding: { agentsReviewedAt: null, employeesNotifiedAt: null },
  // 対象の設定が無い業務は全員が使える
  access: { scopes: {} },
  // 登録が無ければ標準のテンプレートを使う
  slides: { templates: [] },
  // 標準の言い換えは既定で使う（第11.7.7節）
  knowledge: { standardSynonyms: true, synonyms: [] },
  // 上限の 7 日。会社は短くできるが、長くはできない（第14.3.2節）
  privacy: { googleDataRetentionDays: 7 },
  // 承認の滞留が誰の判断待ちかを示すため、既定は個人名（Q-64）
  dashboard: { people: 'names' },
  // 帳票の体裁。未設定でも帳票は出せる（無い欄は出さない）
  invoice: { logoFileId: null, bankAccount: '', paymentDue: '', notes: '', sealBox: true, sealFileId: null, sealKind: null, quote: DEFAULT_QUOTE_STYLE },
  // 名刺は会社の資産として共有するのを既定にする（第27.7節）
  cards: { enabled: true, defaultScope: 'company', mailSignature: true, bulkMailAdminApproval: false },
  // 在庫管理は既定で切り。使う会社が導入のときに入れる（第29.2節）
  inventory: DEFAULT_INVENTORY_SETTINGS,
  // 人事・給与は既定で切り。給与 SaaS を使っている会社は入れなくてよい（第30.2節）
  hr: DEFAULT_HR_SETTINGS,
  // サイネージは既定で切り。料金は取らない標準の機能で、使う会社が入れる（第31.2節）
  signage: DEFAULT_SIGNAGE_SETTINGS,
  webColumns: DEFAULT_WEB_COLUMN_SETTINGS,
  // 問い合わせの記録は既定で切り（第33.2節）
  inquiries: DEFAULT_INQUIRY_SETTINGS,
  // 競合の分析は既定で切り（第36.2節）
  competitors: DEFAULT_COMPETITOR_SETTINGS,
  // お知らせの作成は既定で切り（第35.2節）
  announcements: DEFAULT_ANNOUNCEMENT_SETTINGS,
  // Webの分析は既定で切り（第34.2節）
  webReview: DEFAULT_WEB_REVIEW_SETTINGS,
  contracts: DEFAULT_CONTRACT_SETTINGS,
  // 販売の書類と受注は既定で切り（第42.9節）
  salesDocs: DEFAULT_SALES_DOCS_SETTINGS,
  // 予約は既定で切り（第37.2節）
  reservations: DEFAULT_RESERVATION_SETTINGS,
  // 補助金・助成金の案内は既定で切り（第39.2節）
  subsidies: DEFAULT_SUBSIDY_SETTINGS,
  // 意思決定支援は既定で切り（第43.2節）
  decisions: DEFAULT_DECISION_SETTINGS,
  // 会員とポイントは既定で切り（第40.2節）
  members: DEFAULT_MEMBER_SETTINGS,
  printDesigns: DEFAULT_PRINT_DESIGN_SETTINGS,
  mediaStudio: DEFAULT_MEDIA_STUDIO_SETTINGS,
  library: DEFAULT_LIBRARY_SETTINGS,
  siteUpdates: DEFAULT_SITE_UPDATES_SETTINGS,
  reception: DEFAULT_RECEPTION_SETTINGS,
  expenses: DEFAULT_EXPENSES_SETTINGS,
  accounting: DEFAULT_ACCOUNTING_SETTINGS,
  crm: DEFAULT_CRM_SETTINGS,
  projects: DEFAULT_PROJECTS_SETTINGS,
  aiPolicy: { mode: 'cloud' },
  aiLimits: { monthlyJpy: null, perUserShare: DEFAULT_AI_PER_USER_SHARE },
  extensionSettings: {},
};

/**
 * `write-internal` の操作に承認が要るかを返す。
 *
 * @param policy 会社の自動化ポリシー
 * @param agentId 実行中のエージェント
 */
export function writeInternalNeedsApproval(policy: AutomationPolicy, agentId: string): boolean {
  return (policy.perAgent[agentId] ?? policy.writeInternal) === 'require';
}

/** 適格請求書発行事業者の登録番号の形式（T＋13 桁）かどうか。空文字は未登録として許す。 */
export function isValidInvoiceNumber(v: string): boolean {
  return v === '' || /^T\d{13}$/.test(v);
}

/**
 * 本人が編集する設定（仕様書 第6.5節）。
 *
 * @remarks 管理者であっても他人の個人設定は編集しない。
 */
export interface UserSettings {
  profile: {
    /** ふりがな。並び順と読み上げに使う。 */
    furigana: string;
    /** 役職・所属。文書の署名に使う。 */
    title: string;
    /** 予定と定時実行の基準（第6.5.1節）。 */
    timezone: string;
    /**
     * 自宅（地域か最寄り駅。第6.5.1節）。行程の出発地と、朝のブリーフの天気の地域に使う。
     *
     * @remarks 本人の秘書と、本人の依頼で動く業務（`profile.read` を宣言したもの）だけが使う。管理者には見せない
     */
    home: string;
    /** いつもの勤務地（第6.5.1節）。空なら会社情報の住所。 */
    workplace: string;
  };
  secretary: {
    /** 秘書の名前。呼びかけに使う。 */
    name: string;
    /**
     * 既定のサイト（`rest` か `mcp:<接続の ID>`。仕様書 第47.6節）。使えるサイトが 2 つ以上の人が個人設定で選ぶ。
     * サイトの更新の頼みにサイトの名前が無いとき、秘書はこのサイトを直す。使えるサイトが 1 つの人は選ばない（そのサイトになる）
     */
    site?: string | null;
    /** 自分の呼ばれ方。空なら表示名に「さん」を付ける。 */
    callMe: string;
    style: 'polite' | 'concise';
    proactivity: 'low' | 'normal' | 'high';
    /**
     * 声で答えるか（個人設定「声で答える」。仕様書 第6.5.3節・第10.5.5節）。切ると、音声の対話でも文字だけを返す。
     *
     * @remarks 入力欄に書いた依頼には、この設定によらず声を使わない（第6.2.0節）
     */
    speak: boolean;
    /**
     * 音声で話している間、秘書バーに字幕（聞こえた言葉と秘書の言葉）を出すか（個人設定「会話を文字で出す」。第10.5.2節）。
     *
     * @remarks
     * `speak` が切りのときは、この値によらず出す（声も文字も無いと答えが伝わらない）。{@link showsCaptions} で判定する。
     * 消しても、会話ログへの保存と秘書のキャンバスに出す答えは変わらない
     */
    captions: boolean;
    /**
     * 読み上げの声（仕様書 第10.5.6節）。提供者が用意する声の名前。空なら提供者の既定。
     *
     * @remarks 選べる声は {@link VOICE_CHOICES}。一覧は提供者の更新で変わる
     */
    voice: string;
    /** 話し方の指示（例: 「関西弁で話して」）。100 字まで。音声のときだけ使う（第10.5.6節）。 */
    voiceStyle: string;
    /**
     * 秘書バーの左端に出すアバター（仕様書 第6.1.3節）。
     *
     * @remarks
     * `preset:<id>` は同梱の見本、`file:<ファイルの ID>` は本人が上げた画像。
     * 空は「選んでいない」で、{@link DEFAULT_AVATAR} を出す（{@link effectiveAvatar}）。
     */
    avatar: string;
    /** 音声で聞き違えて、本人が直した言葉（「〇〇じゃなくて△△」。50 組まで。第10.5.9節）。 */
    mishears?: { heard: string; meant: string }[];
    /** 会議が終わったら議事録を自動で作り始めるか（既定は作る。第9.5.2.1節）。 */
    autoMinutes?: boolean;
    /** 議事録を自動で作らない会議の題名の言葉（「定例」など。第9.5.2.1節）。 */
    noMinutes?: string[];
  };
  notifications: {
    /** 受け取る種類（第6.5.5節）。`false` にしたものは届けない。 */
    kinds: Record<'brief' | 'run' | 'approval' | 'failure' | 'inventory' | 'attendance' | 'signage' | 'inquiry' | 'competitor' | 'announcement' | 'webReview' | 'column' | 'contract' | 'reservation' | 'subsidy' | 'decision' | 'member' | 'print' | 'media' | 'library' | 'mail' | 'extension' | 'reception' | 'expense' | 'accounting' | 'crm' | 'crmReview' | 'project' | 'law', boolean>;
    /**
     * Chat に送らない時間帯（例: 21:00〜7:00。第6.5.5節・第10.16.5節）。`null` は時間で控えない（いつでも送る）。
     *
     * @remarks 既定は {@link DEFAULT_QUIET_HOURS}。夜勤の人は昼を控える時間にできる。本人の時間帯（`profile.timezone`）で見る
     */
    quietHours: { from: string; to: string } | null;
    /** 会社の営業日でない日（第6.6.1節）は Chat に送らないか（第10.16.5節）。既定は送らない。会社の休みの日に働く人は切る。 */
    quietDaysOff: boolean;
    /** Chat に送らない通知の種類（通知の `kind` の値。第10.16.5節「種類ごとの Chat」）。画面内には届く。 */
    chatOff: string[];
    /**
     * 画面内のお知らせに加えて控えを届ける先（第6.5.5.2節）。既定は切（画面内のみ）。
     *
     * @remarks
     * 画面内は切れない。控えには種類・題名・画面へのリンクだけを載せる。
     * メールは送らない（Q-86）。届けるのは Google Chat だけである
     */
    channels: { chat: boolean };
  };
  /** 記憶とデータ（第6.5.4節）。本人だけが変えられる。 */
  memory: {
    /** 覚えることを許すか。止めている間は、頼まれても覚えない（第11.5.1節）。 */
    learning: boolean;
    /** 対象外の言葉。これを含む指示は覚えない（「この件は覚えないで」）。 */
    excludes: string[];
    /** 秘書とのやり取りを会話ログに残すか（第11.9.4.1節）。切ると 1 件も残さない。 */
    keepConversations: boolean;
    /**
     * 覚えたことの種類（秘書の話し方・その時だけのこと）を推論が確かめた日時（第49.6節）。
     *
     * @remarks 無ければ、次に学ぶときに 1 度だけ、いまある記憶・本人の像・会話の要約を確かめる。週 1 回の整理は、これより後に覚えたものを確かめる
     */
    kindsCheckedAt?: string;
  };
  /**
   * アプリの一覧（上の帯の格子のボタン。仕様書 第6.1.1.2節）。本人だけのもの。
   *
   * @remarks 会社が Google につないでいなければ、Google のサービスは `hidden` によらず並べない
   */
  launcher: {
    /** 出さない Google のサービス（{@link GOOGLE_APP_IDS} のどれか）。既定はすべて出す。 */
    hidden: string[];
    /** 本人が登録したほかのサイト。登録した順に、Google のサービスの後ろに並べる。 */
    links: LauncherLink[];
  };
  menu: {
    /** メニューに出さない業務。使える業務を増やすことはできない（第6.5.6節）。 */
    hidden: string[];
    /** 並び順。載っていない業務は後ろに既定の順で並ぶ。 */
    order: string[];
    /**
     * ピン止めした業務（仕様書 第6.1.1節「業務の並び」）。左のメニューの上に常に出し、ほかは「ほかの業務」にたたむ。
     *
     * @remarks `null` はまだ一度も変えていないことを表し、{@link DEFAULT_PINNED} を使う。使った回数では変えない
     */
    pinned?: string[] | null;
    /**
     * 本人が作ったカテゴリー（仕様書 第6.1.1節）。作った順に左のメニューに並べ、1 つずつたためる。
     *
     * @remarks 本人だけのもの。利用者のグループ（第16.7.3節）とは別で、使える業務は変わらない
     */
    categories?: MenuCategory[];
    /** 業務の ID から、入れたカテゴリーの ID へ。載っていない業務はどのカテゴリーにも入れていない（「ほかの業務」に出す）。 */
    categoryOf?: Record<string, string>;
  };
  /**
   * 朝のブリーフの中身（仕様書 第9.5.5.1.1節、ADR-0047）。
   *
   * @remarks 秘書が選び、本人が会話で直す。個人設定では見て消す・戻すだけ（第6.5.3.1節）
   */
  brief: BriefSettings;
  /** 画面の表示（第6.1節・第6.5.6節）。明るさは端末ごとに覚えるので、ここには持たない。 */
  display: {
    /** 文字の大きさの段。文字・行間・余白をそろえて変える（ADR-0122）。 */
    textSize: TextSize;
  };
  /** 初回の案内を見終えた（または飛ばした）日時。`null` なら次のログインで案内する（第6.10.3節）。 */
  onboarding: {
    tourCompletedAt: string | null;
    /** 朝のブリーフの定時実行を秘書が用意した時刻（第9.5.5.1節）。一度用意したら、止めたり消したりしても作り直さない。 */
    morningBriefAt?: string | null;
    /** 週次ブリーフの定時実行を秘書が用意した時刻（第9.5.5節、ADR-0048）。朝のブリーフと同じく、作り直さない。 */
    weeklyBriefAt?: string | null;
  };
}

/** 文字の大きさの段（仕様書 第6.1節、ADR-0122）。標準を 100 とした百分率で、10 ずつ 70 から 130 まで。 */
export type TextSize = 70 | 80 | 90 | 100 | 110 | 120 | 130;

/** 標準の文字の大きさ（既定。「標準」のボタンで戻る段）。 */
export const TEXT_SIZE_STANDARD: TextSize = 100;

/**
 * 文字の大きさの段と、その呼び方・倍率（仕様書 第6.1節の表）。小さい順に並べる。
 *
 * 画面は `font`・`line`・`space` を CSS の `--font-scale`・`--line-scale`・`--space-scale` に入れる。
 * 文字と余白は同じ割合で変え、行間の割合は変えない（行間は文字に合わせて広がる）。
 * 「小さく」「大きく」は、この並びで 1 段ずつ動かす（{@link stepTextSize}）。
 */
export const TEXT_SIZES: readonly { id: TextSize; label: string; font: number; line: number; space: number }[] =
  ([70, 80, 90, 100, 110, 120, 130] as const).map((id) => ({ id, label: `${id}%`, font: id / 100, line: 1, space: id / 100 }));

/** 文字の大きさの段か。頼まれた値を確かめるのに使う。 */
export function isTextSize(v: unknown): v is TextSize {
  return TEXT_SIZES.some((t) => t.id === v);
}

/**
 * 保存された値を段にそろえる。第 0.518.0 版の 3 段の呼び方（`small`・`normal`・`large`）は、近い段に読み替える。
 *
 * @returns 段。知らない値なら `null`（呼ぶ側で標準に戻す）
 */
export function normalizeTextSize(v: unknown): TextSize | null {
  if (isTextSize(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v) && isTextSize(Number(v))) return Number(v) as TextSize;
  return v === 'small' ? 90 : v === 'normal' ? 100 : v === 'large' ? 120 : null;
}

/**
 * 文字の大きさを 1 段動かす。端の段から先へは動かさず、同じ段を返す。
 *
 * @param from いまの段
 * @param dir 大きくするなら `1`、小さくするなら `-1`
 * @returns 動かした後の段
 */
export function stepTextSize(from: TextSize, dir: 1 | -1): TextSize {
  const i = TEXT_SIZES.findIndex((t) => t.id === from);
  const base = i === -1 ? TEXT_SIZES.findIndex((t) => t.id === TEXT_SIZE_STANDARD) : i;
  const next = Math.min(TEXT_SIZES.length - 1, Math.max(0, base + dir));
  return TEXT_SIZES[next]!.id;
}

/**
 * 項目を使える人を決める、業務の名前（`/v1/me` の項目と同じ名前。`accounting` は経理の担当、`books` は帳簿を見られる人）。使えない人の設定の画面には、その項目を並べない。
 */
export type BriefNeed = 'inventory' | 'hr' | 'accounting' | 'books' | 'inquiries' | 'subsidies' | 'salesDocs' | 'crm' | 'projects' | 'decisions' | 'cards' | 'webReview';

/** ブリーフの、選べる項目 1 つ。 */
export interface BriefSectionDef<Id extends string> {
  id: Id;
  /** 呼び方。設定の画面・秘書の答え・推論への指示で同じものを使う。 */
  label: string;
  /** その業務を使える人だけに関わる項目なら、業務の名前。 */
  needs?: BriefNeed;
}

/** 朝のブリーフで外せる項目（仕様書 第9.5.5.1.1節）。社内のお知らせは外せない。 */
export type BriefSection =
  | 'memo' | 'weather' | 'schedule' | 'tasks' | 'mail' | 'approvals' | 'inventory' | 'labor' | 'tax' | 'inquiries'
  | 'subsidies' | 'sales' | 'customers' | 'projects' | 'decisions' | 'topics' | 'news' | 'numbers';

/** 外せる項目と、その呼び方。**この並びが、朝のブリーフの項目の順になる**（第9.5.5.1.5節）。 */
export const BRIEF_SECTIONS: readonly BriefSectionDef<BriefSection>[] = [
  { id: 'memo', label: '今日のメモ' },
  { id: 'weather', label: '天気' },
  { id: 'schedule', label: '予定' },
  { id: 'tasks', label: 'ToDo' },
  { id: 'mail', label: '返事の要りそうなメール' },
  { id: 'approvals', label: '承認待ち' },
  { id: 'numbers', label: '会社の数字', needs: 'books' },
  { id: 'inventory', label: '在庫', needs: 'inventory' },
  { id: 'labor', label: '労務の期限', needs: 'hr' },
  { id: 'tax', label: '税の申告と届出の期限', needs: 'accounting' },
  { id: 'inquiries', label: '問い合わせ', needs: 'inquiries' },
  { id: 'subsidies', label: '補助金・助成金の締め切り', needs: 'subsidies' },
  { id: 'sales', label: '受注と請求書', needs: 'salesDocs' },
  { id: 'customers', label: 'お客様のフォロー', needs: 'crm' },
  { id: 'projects', label: 'プロジェクトの作業', needs: 'projects' },
  { id: 'decisions', label: '意思決定支援', needs: 'decisions' },
  { id: 'topics', label: '関心の分野' },
  { id: 'news', label: '一般のニュース' },
];

/** 週次ブリーフで外せる項目（仕様書 第9.5.5.1.1節・第9.5.5節、ADR-0048）。社内のお知らせは外せない。 */
export type WeeklySection = Exclude<BriefSection, 'memo' | 'decisions' | 'news'> | 'events' | 'contacts' | 'web' | 'learning';

/** 週次ブリーフで外せる項目と、その呼び方。**この並びが、週次ブリーフの項目の順になる**。 */
export const WEEKLY_SECTIONS: readonly BriefSectionDef<WeeklySection>[] = [
  { id: 'schedule', label: '予定' },
  { id: 'tasks', label: 'ToDo' },
  { id: 'projects', label: 'プロジェクトの作業', needs: 'projects' },
  { id: 'mail', label: '返事の要りそうなメール' },
  { id: 'approvals', label: '承認待ち' },
  { id: 'numbers', label: '会社の数字', needs: 'books' },
  { id: 'inquiries', label: '問い合わせ', needs: 'inquiries' },
  { id: 'sales', label: '受注と請求書', needs: 'salesDocs' },
  { id: 'customers', label: 'お客様のフォロー', needs: 'crm' },
  { id: 'inventory', label: '在庫', needs: 'inventory' },
  { id: 'labor', label: '労務の期限', needs: 'hr' },
  { id: 'tax', label: '税の申告と届出の期限', needs: 'accounting' },
  { id: 'subsidies', label: '補助金・助成金の締め切り', needs: 'subsidies' },
  { id: 'weather', label: '天気予報' },
  { id: 'topics', label: '関心の分野' },
  { id: 'events', label: 'イベント' },
  { id: 'contacts', label: '名刺が新しくなった人', needs: 'cards' },
  { id: 'web', label: 'Web の便り', needs: 'webReview' },
  { id: 'learning', label: '秘書の学び' },
];

/** 関心の分野 1 つ（仕様書 第9.5.5.1.1節）。 */
export interface BriefTopic {
  /** 名前（例: 経済・金融）。 */
  label: string;
  /** Web で調べる言葉（例: 日経平均 為替 今日）。社内の情報を入れない。 */
  query: string;
}

/** 関心の分野の上限（1 回のブリーフで調べる回数を抑えるため。仕様書 第9.5.5.1節）。 */
export const BRIEF_TOPICS_MAX = 4;

/** 朝のブリーフの中身（仕様書 第9.5.5.1.1節）。 */
export interface BriefSettings {
  topics: BriefTopic[];
  /** 本人が朝のブリーフから外した項目。 */
  omit: BriefSection[];
  /** 本人が週次ブリーフから外した項目（ADR-0048）。関心の分野は朝と同じものを使う。 */
  weeklyOmit: WeeklySection[];
  /** 秘書が最初の分野を選んだ日時。`null` ならまだ選んでいない（選べなかったときも日時を入れる）。 */
  seededAt: string | null;
  /** 秘書が選んだことを、次のブリーフで一度だけ伝えるか。 */
  seedNote: boolean;
}

/** 左のメニューのカテゴリー（仕様書 第6.1.1節）。 */
export interface MenuCategory {
  id: string;
  name: string;
}

/** 1 人が作れるカテゴリーの数。 */
export const MENU_CATEGORY_MAX = 20;
/** カテゴリーの名前の長さ（字）。 */
export const MENU_CATEGORY_NAME_MAX = 20;

/** まだピン止めを変えていない人に、はじめからピン止めしておく業務（仕様書 第6.1.1節）。 */
// 'business-cards' は名刺、'inventory' は在庫（内蔵の拡張。業務の 1 つとして並べる。使える人にだけ出る。仕様書 第6.1.1節）
/** アプリの一覧に並べる Google のサービスの ID（仕様書 第6.1.1.2節）。`admin-console` は管理者にだけ並べる。 */
export const GOOGLE_APP_IDS = ['gmail', 'calendar', 'tasks', 'chat', 'drive', 'docs', 'sheets', 'slides', 'meet', 'forms', 'admin-console'] as const;

/** アプリの一覧に本人が登録したリンク 1 つ（仕様書 第6.1.1.2節）。 */
export interface LauncherLink {
  /** 一覧の中で見分けるための ID（画面が作る）。 */
  id: string;
  /** 一覧に出す名前（{@link LAUNCHER_LABEL_MAX} 字まで）。 */
  label: string;
  /** 開く先（`https://` か `http://`。ID とパスワードを含まない）。 */
  url: string;
}

/** 1 人が登録できるリンクの数（仕様書 第6.1.1.2節）。 */
export const LAUNCHER_LINK_MAX = 20;
/** 登録したリンクの名前の長さ（字）。 */
export const LAUNCHER_LABEL_MAX = 20;
/** 登録したリンクの URL の長さ（字）。 */
export const LAUNCHER_URL_MAX = 500;

/**
 * アプリの一覧に登録できる URL かを確かめる（仕様書 第6.1.1.2節「受け付ける URL」）。
 *
 * @returns 受け付けるなら整えた URL、断るなら理由
 * @remarks 画面とサーバーが同じ決まりを使う。`javascript:` などは断り、ID とパスワードを含む URL も断る（パスワードを残さないため）
 */
export function checkLauncherUrl(raw: string): { url: string } | { error: string } {
  const text = raw.trim();
  if (!text) return { error: 'URL を入れてください' };
  if (text.length > LAUNCHER_URL_MAX) return { error: `URL は ${LAUNCHER_URL_MAX} 字までにしてください` };
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return { error: 'URL の形が正しくありません' };
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { error: 'https:// か http:// で始まる URL にしてください' };
  if (u.username || u.password) return { error: 'ID やパスワードを含む URL は登録できません' };
  if (!u.hostname) return { error: 'URL の形が正しくありません' };
  return { url: u.toString() };
}

// メールの整理は、第 0.540.0 版でメールの画面「メール」（業務の並びの項目。ID は MAIL_MENU_ID）に置き換えた
export const DEFAULT_PINNED = ['minutes', 'mail', 'knowledge-qa', 'scheduling', 'slides', 'document-draft', 'business-cards', 'inventory'];

/** Chat に送らない時間帯の既定（第10.16.5節。2026-11-11 に三浦さんが決めた）。 */
export const DEFAULT_QUIET_HOURS = { from: '21:00', to: '07:00' } as const;

export const DEFAULT_USER_SETTINGS: UserSettings = {
  profile: { furigana: '', title: '', timezone: 'Asia/Tokyo', home: '', workplace: '' },
  secretary: { name: '', callMe: '', style: 'polite', proactivity: 'normal', speak: true, captions: true, voice: '', voiceStyle: '', avatar: '' },
  notifications: {
    kinds: { brief: true, run: true, approval: true, failure: true, inventory: true, attendance: true, signage: true, inquiry: true, competitor: true, announcement: true, webReview: true, column: true, contract: true, reservation: true, subsidy: true, decision: true, member: true, print: true, media: true, library: true, mail: true, extension: true, reception: true, expense: true, accounting: true, crm: true, crmReview: true, project: true, law: true },
    quietHours: DEFAULT_QUIET_HOURS,
    quietDaysOff: true,
    chatOff: [],
    channels: { chat: false },
  },
  memory: { learning: true, excludes: [], keepConversations: true },
  launcher: { hidden: [], links: [] },
  menu: { hidden: [], order: [], pinned: null, categories: [], categoryOf: {} },
  brief: { topics: [], omit: [], weeklyOmit: [], seededAt: null, seedNote: false },
  display: { textSize: 100 },
  onboarding: { tourCompletedAt: null, morningBriefAt: null, weeklyBriefAt: null },
};

/**
 * 読み上げに選べる声（仕様書 第10.5.6節）。
 *
 * @remarks
 * Gemini が用意する声の名前をそのまま並べる。M2Office では声を作らない。
 * 添えた言葉は、Google の説明（Bright・Firm など）を日本語にしたもので、
 * **聞いた印象の目安**である。性別として断定しない。
 *
 * 出どころ: https://ai.google.dev/gemini-api/docs/speech-generation （2026-09-24 に確認、30 種）。
 * 一覧は提供者の更新で変わる。**選んだ声を相手が受け付けないことがある**ため、
 * そのときは既定の声に落として対話を続ける（`packages/core/src/voice/gemini-live.ts`）。
 */
export const VOICE_CHOICES: { name: string; note: string }[] = [
  { name: 'Zephyr', note: '明るい' },
  { name: 'Puck', note: '陽気' },
  { name: 'Charon', note: '説明に向く' },
  { name: 'Kore', note: 'しっかりした' },
  { name: 'Fenrir', note: '元気のよい' },
  { name: 'Leda', note: '若々しい' },
  { name: 'Orus', note: 'しっかりした' },
  { name: 'Aoede', note: '軽やか' },
  { name: 'Callirrhoe', note: 'おだやか' },
  { name: 'Autonoe', note: '明るい' },
  { name: 'Enceladus', note: '息づかいのある' },
  { name: 'Iapetus', note: '澄んだ' },
  { name: 'Umbriel', note: 'おだやか' },
  { name: 'Algieba', note: 'なめらか' },
  { name: 'Despina', note: 'なめらか' },
  { name: 'Erinome', note: '澄んだ' },
  { name: 'Algenib', note: 'かすれた低め' },
  { name: 'Rasalgethi', note: '説明に向く' },
  { name: 'Laomedeia', note: '陽気' },
  { name: 'Achernar', note: 'やわらかい' },
  { name: 'Alnilam', note: 'しっかりした' },
  { name: 'Schedar', note: '平らな' },
  { name: 'Gacrux', note: '落ち着いた' },
  { name: 'Pulcherrima', note: '前へ出る' },
  { name: 'Achird', note: '親しみやすい' },
  { name: 'Zubenelgenubi', note: 'くだけた' },
  { name: 'Vindemiatrix', note: 'やさしい' },
  { name: 'Sadachbia', note: '生き生きした' },
  { name: 'Sadaltager', note: '物知りな' },
  { name: 'Sulafat', note: 'あたたかい' },
];

/**
 * 音声で話している間に字幕を出すか（仕様書 第6.5.3節「会話を文字で出す」）。
 *
 * @remarks 「声で答える」を切っているときは、設定によらず出す。声も文字も無いと、秘書の答えが伝わらないため
 */
export function showsCaptions(s: Pick<UserSettings['secretary'], 'speak' | 'captions'>): boolean {
  return s.captions !== false || !s.speak;
}

/** 話し方の指示の長さの上限（字）。 */
export const VOICE_STYLE_MAX = 100;

/**
 * 同梱する秘書のアバター（仕様書 第6.1.3節）。
 *
 * @remarks
 * 画像は `packages/web/public/avatars/<id>.png` に置く（置き方はそこの README）。
 * 画像そのものはリポジトリの持ち主が用意する。
 * 権利の確かめられない画像を同梱しない。
 */
export const AVATAR_PRESETS: { id: string; label: string }[] = [
  { id: 'secretary1', label: '眼鏡・ボブ（女性）' },
  { id: 'secretary2', label: 'スカーフ（女性）' },
  { id: 'secretary3', label: 'ショートヘア（女性）' },
  { id: 'secretary4', label: '紺のスーツ（男性）' },
  { id: 'secretary5', label: '眼鏡・グレー（男性）' },
  { id: 'secretary6', label: '黒のスーツ（男性）' },
  { id: 'secretary7', label: 'ショートヘア・カーディガン（女性）' },
  { id: 'secretary8', label: 'ミリタリージャケット（女性）' },
  { id: 'secretary9', label: 'ダンガリーシャツ（女性）' },
  { id: 'secretary10', label: '眼鏡・グレーのニット（女性）' },
  { id: 'secretary11', label: 'ベージュのジャケット（女性）' },
  { id: 'secretary12', label: '三つ編み・メモ帳（女性）' },
];

/** 選んでいない人に出す秘書のアバター。見本の先頭（仕様書 第6.1.3節）。 */
export const DEFAULT_AVATAR = `preset:${AVATAR_PRESETS[0]!.id}`;

/**
 * 画面に出すアバターを決める（仕様書 第6.1.3節）。
 *
 * @remarks
 * 選んでいない人（空）と、いまは無い見本を選んでいた人には {@link DEFAULT_AVATAR} を返す。
 * 既定を保存せず読むときに決めるので、見本の先頭を替えれば、選んでいない人の顔もそろって替わる。
 *
 * @param v 個人設定の値（`preset:<id>`・`file:<ID>`・空）
 */
export function effectiveAvatar(v: string): string {
  return v !== '' && isValidAvatar(v) ? v : DEFAULT_AVATAR;
}

/** 同梱の見本（`preset:<id>`）を画面が読む URL（仕様書 第6.1.3節）。 */
export function presetAvatarUrl(preset: string): string {
  return `/avatars/${preset.slice('preset:'.length)}.png`;
}

/**
 * アバターの指定として妥当か（仕様書 第6.1.3節）。
 *
 * @remarks
 * 受け付けるのは、同梱の見本（`preset:<id>`）か、上げた画像（`file:<ファイルの ID>`）だけ。
 * 空は「未設定」を表す。ほかの文字列は受け付けない（任意の URL を出させない）。
 */
export function isValidAvatar(v: string): boolean {
  if (v === '') return true;
  if (v.startsWith('preset:')) return AVATAR_PRESETS.some((a) => a.id === v.slice('preset:'.length));
  return /^file:[A-Za-z0-9_-]{1,64}$/.test(v);
}
