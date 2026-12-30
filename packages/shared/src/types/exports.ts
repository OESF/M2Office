/**
 * @file 画面の報告の書き出しの型（仕様書 第52章、ADR-0158）。画面・API・道具が共通で使う。
 *
 * 書き出す形・置き場・報告の種類と、報告の種類ごとに選べる形を決める。
 */

/** 書き出す形（第52.3節）。`gdoc` は Google ドキュメント、`gsheet` は Google スプレッドシート。 */
export type ExportFormat = 'gdoc' | 'gsheet' | 'pdf' | 'docx' | 'xlsx';

/** 形の呼び方。 */
export const EXPORT_FORMAT_LABELS: Record<ExportFormat, string> = {
  gdoc: 'Google ドキュメント', gsheet: 'Google スプレッドシート', pdf: 'PDF', docx: 'Word', xlsx: 'Excel',
};

/** 置き場の種類（第52.4節）。既定の置き場・本人が選んだフォルダ・手元へのダウンロード。 */
export type ExportDestinationKind = 'default' | 'folder' | 'download';

/**
 * 報告の種類（第52.9節）。
 *
 * 段 1: 業務の結果の成果物・秘書の答え・効果のレポート。段 2: 報告の画面。段 3: 表の画面。
 */
export const EXPORT_SOURCE_KINDS = [
  'artifact', 'secretary-answer', 'effect-report',
  'competitor-report', 'competitor-list', 'subsidy-list', 'subsidy', 'decision-report', 'web-review', 'brief', 'service-report',
  'contracts', 'inquiries', 'reservations', 'extension-table', 'cards', 'project', 'crm-review',
] as const;
export type ExportSourceKind = (typeof EXPORT_SOURCE_KINDS)[number];

/** 報告の種類ごとの呼び方（既定の置き場のフォルダの名前にも使う。Q-428）。 */
export const EXPORT_SOURCE_LABELS: Record<ExportSourceKind, string> = {
  artifact: '業務の結果', 'secretary-answer': '秘書の答え', 'effect-report': '効果のレポート',
  'competitor-report': '競合の分析', 'competitor-list': '競合の分析', 'subsidy-list': '補助金', subsidy: '補助金',
  'decision-report': '意思決定支援', 'web-review': 'Webの分析', 'crm-review': '営業の振り返り', brief: 'ブリーフ', 'service-report': '稼働の報告',
  contracts: '契約', inquiries: '問い合わせ', reservations: '予約', 'extension-table': 'アプリ', cards: '名刺', project: 'プロジェクト',
};

/** 文章の報告で選べる形。 */
const DOC_FORMATS: ExportFormat[] = ['gdoc', 'pdf', 'docx'];
/** 表で選べる形。 */
const TABLE_FORMATS: ExportFormat[] = ['gsheet', 'xlsx', 'pdf'];

/** 報告の種類ごとに選べる形。先頭が既定（第52.2節「既定のままで済む」）。 */
export const EXPORT_FORMATS_OF: Record<ExportSourceKind, ExportFormat[]> = {
  artifact: DOC_FORMATS, 'secretary-answer': DOC_FORMATS, 'effect-report': DOC_FORMATS,
  'competitor-report': DOC_FORMATS, 'competitor-list': TABLE_FORMATS, 'subsidy-list': TABLE_FORMATS, subsidy: DOC_FORMATS,
  'decision-report': DOC_FORMATS, 'web-review': DOC_FORMATS, brief: ['gdoc', 'pdf'], 'service-report': ['pdf', 'gdoc'],
  contracts: TABLE_FORMATS, inquiries: TABLE_FORMATS, reservations: TABLE_FORMATS, 'extension-table': ['gsheet'], cards: ['gsheet'], project: TABLE_FORMATS, 'crm-review': DOC_FORMATS,
};

/** 書き出す報告の指定。`id` は報告の ID（一覧の画面は `current`、いちばん新しいものは `latest`）。 */
export interface ExportSource {
  kind: ExportSourceKind;
  id: string;
  /** 報告の一部（意思決定支援の討論の全文を入れる `with-debate`、拡張機能のアプリの表の名前など）。 */
  part?: string;
}

/** 置き場の指定。 */
export interface ExportDestination {
  kind: ExportDestinationKind;
  /** `folder` のとき、本人が選んだフォルダの ID と名前。 */
  folderId?: string;
  folderName?: string;
}

/** 書き出しの頼み（`POST /v1/exports`）。 */
export interface ExportRequest {
  source: ExportSource;
  format: ExportFormat;
  destination: ExportDestination;
  /** 社外に届く置き場だと示された後に、本人がもう一度押したとき `true`（第52.5節、Q-426）。 */
  confirmExternal?: boolean;
}

/** 社外に届く置き場の中身（第52.5節）。本人に示し、もう一度押してもらう。 */
export interface ExportExternalView {
  /** 置き場の名前。 */
  folderName: string;
  /** 会社の外の人とグループの数。 */
  people: number;
  /** 共有されている会社の外のドメイン。 */
  domains: string[];
  /** 「リンクを知っている全員」が見られるか。 */
  anyone: boolean;
  /** 共有を読めなかった（社外とみなした）か。 */
  unknown: boolean;
}

/** 書き出した結果。ダウンロードのときは API がファイルを返すので、この形は使わない。 */
export interface ExportResultView {
  name: string;
  url: string | null;
  /** 置いたフォルダの名前。 */
  folderName: string;
  /** 前に書き出したファイルの中身を入れ替えたか（第52.6節）。 */
  replaced: boolean;
  /** 社外に届く置き場に、本人の確かめを経て置いたか。 */
  external: boolean;
  /** 本人に伝える一言（選んだフォルダが見られず既定の置き場に置いた、など）。 */
  note?: string;
}

/** 報告ごとの書き出しの選択肢（`GET /v1/exports/options`）。 */
export interface ExportOptionsView {
  formats: ExportFormat[];
  /** 前回の選び方（無ければ既定）。 */
  last: { format: ExportFormat; destination: ExportDestinationKind; folderId: string | null; folderName: string };
  /** フォルダを選べるか（会社がファイル選びの API キーを登録し、本人が `drive.file` でつないでいる）。 */
  canPickFolder: boolean;
  /** ドライブに置けるか（本人が Google に `drive.file` でつないでいる）。無ければダウンロードだけ。 */
  canUseDrive: boolean;
  /** この報告を前に書き出したファイル（新しい順に 3 つまで）。 */
  previous: { name: string; url: string | null; format: ExportFormat; at: string }[];
}

/** 既定の置き場の親のフォルダの名前（Q-428）。 */
export const EXPORT_ROOT_FOLDER = 'M2Office';
