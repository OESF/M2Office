/**
 * @file Google の MCP の製品と、M2Office が使う道具の一覧（仕様書 第14.3.6.5節・第14.3.6.8節、ADR-0199）。
 *
 * ここに無い道具は呼ばない（Google が道具を足しても、勝手に使わない）。推論に Google の道具の一覧は渡さない。
 * 道具ごとに、書く・送るものか（やり直しと、確かめの問いの扱いが変わる）と、1 日の量の重みを持つ。
 */

/** MCP の製品（呼び先と、1 日の量の単位）。 */
export type GoogleMcpProduct = 'gmail' | 'calendar' | 'drive' | 'docs' | 'sheets' | 'slides' | 'tasks' | 'chat' | 'people';

/** 道具 1 つの決まり。 */
export interface GoogleMcpToolRule {
  /** 書く・送る道具か。届いたか分からないときにやり直さず、確かめの問いを本人に出す。 */
  write: boolean;
  /** 1 回の呼び出しが、1 日の量をいくつ使うか。 */
  weight: number;
}

/** 製品 1 つの決まり。 */
export interface GoogleMcpProductRule {
  /** 利用者に見せる名前。 */
  label: string;
  /** 有効にするサービスの名前（Google Cloud）。 */
  service: string;
  /** AI のための許可で求める範囲（短い名前）。 */
  scopes: readonly string[];
  tools: Readonly<Record<string, GoogleMcpToolRule>>;
}

const read = (weight = 1): GoogleMcpToolRule => ({ write: false, weight });
const write = (weight = 1): GoogleMcpToolRule => ({ write: true, weight });

/**
 * 製品と道具の一覧。
 *
 * @remarks 範囲は、使う道具に要るものだけにする（最小権限。仕様書 第14.3.2節 規定 2）。`drive` のような広い範囲は求めない
 */
export const GOOGLE_MCP_PRODUCTS: Readonly<Record<GoogleMcpProduct, GoogleMcpProductRule>> = {
  gmail: {
    label: 'Gmail', service: 'gmailmcp.googleapis.com', scopes: ['gmail.readonly', 'gmail.compose'],
    tools: {
      search_threads: read(10), get_thread: read(), get_message: read(), list_labels: read(),
      send_message: write(), create_draft: write(),
    },
  },
  calendar: {
    label: 'カレンダー', service: 'calendarmcp.googleapis.com', scopes: ['calendar.calendarlist.readonly', 'calendar.events.freebusy', 'calendar.events'],
    tools: { list_calendars: read(), list_events: read(), get_event: read(), suggest_time: read(), create_event: write(), update_event: write(), delete_event: write() },
  },
  drive: {
    label: 'ドライブ', service: 'drivemcp.googleapis.com', scopes: ['drive.file'],
    tools: {
      search_files: read(), get_file_metadata: read(), get_file_permissions: read(), read_file_content: read(), download_file_content: read(),
      create_file: write(), copy_file: write(), update_file: write(), upload_file_revision: write(), trash_file: write(), share_file: write(),
    },
  },
  docs: {
    // `documents.readonly` は会議の文字起こしのため。Meet が作った文書は `drive.file` では開けない（Q-675）
    label: 'ドキュメント', service: 'docsmcp.googleapis.com', scopes: ['drive.file', 'documents.readonly'],
    tools: {
      read_doc: read(), update_doc: write(),
    },
  },
  sheets: {
    label: 'スプレッドシート', service: 'sheetsmcp.googleapis.com', scopes: ['drive.file'],
    tools: {
      get_spreadsheet: read(), get_values: read(), update_spreadsheet: write(),
    },
  },
  slides: {
    label: 'スライド', service: 'slidesmcp.googleapis.com', scopes: ['drive.file'],
    tools: {
      read_presentation: read(), read_slide_page_thumbnail: read(), update_presentation: write(),
    },
  },
  tasks: { label: 'ToDo', service: 'tasksmcp.googleapis.com', scopes: ['tasks'], tools: { list_tasks: read(), create_task: write(), complete_task: write() } },
  chat: {
    label: 'Chat', service: 'chatmcp.googleapis.com', scopes: ['chat.spaces.readonly', 'chat.memberships.readonly', 'chat.messages.create'],
    tools: { search_conversations: read(), list_memberships: read(), send_message: write() },
  },
  people: { label: '社内の名簿', service: 'people.googleapis.com', scopes: ['directory.readonly'], tools: { search_directory_people: read() } },
};

/** 製品の並び（画面の順）。 */
export const GOOGLE_MCP_PRODUCT_LIST = Object.keys(GOOGLE_MCP_PRODUCTS) as GoogleMcpProduct[];

/**
 * 問い合わせの窓口のアカウントが、AI のためのつなぎを使うときの「人」の ID。利用者の ID とは重ならない。
 *
 * @remarks 許可は利用者のものとは別に、会社の接続（`inquiry_mailbox_agent`）として預かる
 */
export const INQUIRY_MAILBOX_USER = '@inquiry-mailbox';

/** AI のための許可で求める範囲（重ねない）。 */
export const GOOGLE_AGENT_SCOPES: readonly string[] = [...new Set(GOOGLE_MCP_PRODUCT_LIST.flatMap((p) => GOOGLE_MCP_PRODUCTS[p].scopes))];

/**
 * すべての道具を MCP に移し終えたか（仕様書 第14.3.6.10節）。
 *
 * @remarks 移し終えるまで、会社は `mcp` に切り替えられない。試すときだけ、環境変数 `GOOGLE_AGENT_MCP=preview` で開ける
 */
export const GOOGLE_MCP_COMPLETE = false;

/**
 * 製品ごとの 1 日の量の上限（重みを掛けた数）と、人の頼みごとに残す分の、はじめの値。
 *
 * @remarks 使う値は運営の設定から読む（`GoogleMcpUsageMeter.limits`）。Google が数を変えたら、設定だけを動かす。これは設定を読めないときに使う
 */
export const GOOGLE_MCP_DAILY_LIMIT = 5000;
export const GOOGLE_MCP_RESERVE = 1000;

/** 製品の口の URL。`/mcp/v1self`（省いて返す口）は使わない（仕様書 第14.3.6.5節）。 */
export function googleMcpUrl(product: GoogleMcpProduct): string {
  return `https://${GOOGLE_MCP_PRODUCTS[product].service}/mcp/v1`;
}

/** 太平洋時間の日（`YYYY-MM-DD`）。Google の 1 日の量は、太平洋時間の 0 時に変わる。 */
export function pacificDayOf(ms: number): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Los_Angeles' }).format(new Date(ms));
}
