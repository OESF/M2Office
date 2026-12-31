/**
 * @file AI の受付（内蔵の拡張。仕様書 第56章）の型と決まり。
 *
 * 来訪の予定（いつ・どこの誰が・誰に会いに来るか）と来訪の記録（来た人と、担当者の返事）を会社ごとに持つ。
 * 受付係は知らせるだけで、会うかどうかは担当者が決める（第56.2節）。QR の印と受付の番号は、画面と招待のメールに出すため暗号にして持ち、
 * 探すときは印のハッシュで引く（第56.6節）。
 */

/** 受付の拡張機能の ID。 */
export const RECEPTION_EXTENSION_ID = 'reception';

/** 受付係が話してよい案内（第56.15節「案内」）。受付係が話すのはここに書いたことだけ。 */
export interface ReceptionGuidance {
  /** 待つ場所（「入口の右手のソファ」など） */
  waiting: string;
  /** 会議室への道順など（「3 階へはエレベーターで。降りて左です」） */
  directions: string;
  /** 止まったときに出す案内 */
  fallback: string;
  /** 内線の番号（「100 番（受付の横の電話から）」）。無ければ空（第56.30.5節） */
  extension: string;
}

/** 受付係が応対する言葉（第56.7節・第56.30.4節）。 */
export type ReceptionLanguage = 'ja' | 'en' | 'zh' | 'ko';

/** 言葉の名前（待つ画面のボタンと設定）。その言葉の人が読めるよう、その言葉で書く。 */
export const RECEPTION_LANGUAGE_LABELS: Record<ReceptionLanguage, string> = { ja: '日本語', en: 'English', zh: '中文', ko: '한국어' };

/** 受付の会社の設定（第56.15節）。既定は切りで、管理者が入れる（Q-507）。 */
export interface ReceptionSettings {
  enabled: boolean;
  /** 代わりの人（受付の担当）。空なら会社の管理者（Q-515） */
  fallbackUserIds: string[];
  guidance: ReceptionGuidance;
  /** 来訪の記録を残す日数（90〜1,095。既定 365。Q-513） */
  retentionDays: number;
  /** 受付係の声（音声の会話の仕組みの声の名前。空なら既定。第56.10節） */
  voice: string;
  /** 話し方の一言（「明るく」「落ち着いて」など。第56.10節） */
  speakingStyle: string;
  /** 1 日に声で受付をする回数の上限（0〜1,000。既定 200。超えたら QR とタッチの呼び出しだけ。第56.18節） */
  dailyVoiceLimit: number;
  /** 受付係の人物（{@link RECEPTIONIST_PRESETS} の ID か、会社の絵なら {@link RECEPTIONIST_IMAGE} の ID。第56.10節・第56.31.2節） */
  persona: string;
  /** 会社が用意した受付係の絵のファイルの ID。無ければ null（第56.31.2節） */
  imageFileId: string | null;
  /** 人の気配で話し始めるときの言葉（第56.30.4節） */
  language: ReceptionLanguage;
  /** 帰るときも受け付けるか（既定は切り。第56.30.3節） */
  farewell: boolean;
}

/** 受付の会社の設定の既定。 */
export const DEFAULT_RECEPTION_SETTINGS: ReceptionSettings = {
  enabled: false,
  fallbackUserIds: [],
  guidance: { waiting: '', directions: '', fallback: '', extension: '' },
  retentionDays: 365,
  voice: '',
  speakingStyle: '',
  dailyVoiceLimit: 200,
  persona: 'vrm1',
  imageFileId: null,
  language: 'ja',
  farewell: false,
};

/** 受付係の人物。`vrm` は 3D（第56.26節）、`photo` は写真のような絵（第56.24節）、`still` は会社が用意した止まった絵（第56.31.2節）。 */
export interface ReceptionistPreset {
  id: string;
  label: string;
  kind: 'vrm' | 'photo' | 'still';
  /** 人物に合う既定の声（会社が声を選んでいなければ使う） */
  voice: string;
}

/**
 * 受付係の人物（第56.10節）。どれも**実在しない人物**で、先頭が既定。
 *
 * 材料は `packages/web/public/receptionists/<id>/` に置く（3D は `model.vrm` と静止画 `poster.jpg`、写真は {@link RECEPTIONIST_FRAMES} の JPEG。
 * 作り方はそこの README）。リポジトリの持ち主が用意して置き、権利の確かめられないものは置かない。
 */
export const RECEPTIONIST_PRESETS: ReceptionistPreset[] = [
  { id: 'vrm1', label: '女性（3D）', kind: 'vrm', voice: 'Leda' },
  { id: 'photo1', label: '女性 1', kind: 'photo', voice: 'Kore' },
  { id: 'photo2', label: '男性 1', kind: 'photo', voice: 'Orus' },
  { id: 'photo3', label: '女性 2', kind: 'photo', voice: 'Leda' },
  { id: 'photo4', label: '女性 3', kind: 'photo', voice: 'Callirrhoe' },
  { id: 'photo5', label: '女性 4', kind: 'photo', voice: 'Autonoe' },
];

/** 会社が用意した絵 1 枚の受付係（第56.31.2節）。絵を登録した会社だけが選べる。 */
export const RECEPTIONIST_IMAGE: ReceptionistPreset = { id: 'image', label: '会社の絵', kind: 'still', voice: 'Leda' };

/** 3D を描けない端末と、会社の絵を読めない間に、代わりに出す写真の人物（第56.26節・第56.31.2節）。 */
export const RECEPTIONIST_FALLBACK = 'photo1';

/** 3D を描けず、写真の人物に切り替えたわけ（第56.26節）。 */
export type ReceptionDrawingIssue = 'webgl' | 'model' | 'slow';

/** 切り替えたわけの呼び名（「受付の端末」に出す）。 */
export const RECEPTION_DRAWING_ISSUE_LABELS: Record<ReceptionDrawingIssue, string> = {
  webgl: '3D を描けない端末のため、写真の受付係を出しています', model: '3D のモデルを読めないため、写真の受付係を出しています', slow: '3D を描くのが遅いため、写真の受付係を出しています',
};

/**
 * 会社の設定の人物の ID から、受付係の人物を引く。
 *
 * @remarks 知らない ID（なくした人物を選んでいた会社など）は既定の人物（先頭）にする
 */
export function receptionistOf(id: string): ReceptionistPreset {
  if (id === RECEPTIONIST_IMAGE.id) return RECEPTIONIST_IMAGE;
  return RECEPTIONIST_PRESETS.find((p) => p.id === id) ?? RECEPTIONIST_PRESETS[0]!;
}

/**
 * 写真のような受付係の絵の名前（第56.24節）。
 *
 * ふだん・瞬き、話す間に閉じた口（m）・少し開いた口（s）、小さく開いた あ・い・え・お（a1・i1・e1・o1）、大きく開いた あ・い・う・え・お。
 */
export const RECEPTIONIST_FRAMES = ['base', 'blink', 'm', 's', 'a1', 'i1', 'e1', 'o1', 'a', 'i', 'u', 'e', 'o'] as const;

/** 受付係の口の形。`closed` は待つ間のほほえんだ口（ふだんの絵）、ほかは同じ名前の絵。 */
export type ReceptionistMouth = 'closed' | Exclude<(typeof RECEPTIONIST_FRAMES)[number], 'base' | 'blink'>;

/** 受付の決まり（第56.5節・第56.6節・第56.9節・第56.18節）。 */
export const RECEPTION_LIMITS = {
  /** 予定の時刻の前後に、その予定として迎える幅（分） */
  windowMinutes: 60,
  /** 返事が無いとき、代わりの人にも知らせるまで（分。Q-515） */
  escalateMinutes: 2,
  /** 返事が無いとき、「応答なし」と残すまで（分。Q-515） */
  noResponseMinutes: 5,
  /** 記録を残す日数の幅（Q-513） */
  retentionMinDays: 90,
  retentionMaxDays: 1095,
  /** 1 つの予定の相手の数 */
  hostMax: 5,
  /** 人数の上限 */
  partyMax: 50,
  companyChars: 100,
  nameChars: 60,
  readingChars: 80,
  emailChars: 254,
  instructionChars: 200,
  summaryChars: 400,
  noteChars: 200,
  guidanceChars: 300,
  extensionChars: 60,
  /** 来てからこの分がたった QR を、お帰りとして受け付ける（第56.30.3節） */
  farewellAfterMinutes: 10,
  /** 1 回に書き出せる来訪の記録の数（第56.30.1節） */
  exportMax: 100_000,
  /** 1 日に入れられる予定の数（会社ごと） */
  visitsPerDay: 300,
  /** 1 社の受付の端末の数（第56.4節） */
  deviceMax: 5,
  deviceNameChars: 20,
  styleChars: 60,
  /** 1 日に声で受付をする回数の上限の幅（第56.18節） */
  dailyVoiceMax: 1000,
  /** 1 人の受付の長さ（秒。第56.7節） */
  sessionSeconds: 180,
  /** 来訪者が話さなくなってから待つ状態に戻るまで（秒。第56.7節） */
  idleSeconds: 30,
  /** 聞き取った文と受付係の言葉を残す日数（Q-513） */
  transcriptDays: 30,
  /** 1 人の受付で残す言葉の数 */
  transcriptLines: 200,
  /** 端末から違う QR・番号を試せる回数（1 分に）と、超えたら止める時間（分。第56.6節） */
  passFailuresPerMinute: 10,
  passLockMinutes: 10,
  /** 端末がつながらないと知らせるまで（分。第56.4節） */
  offlineMinutes: 5,
} as const;

/** 来訪の予定の元（第56.5節）。 */
export type ReceptionVisitSource = 'calendar' | 'secretary' | 'screen';

/** 元の名前。 */
export const RECEPTION_SOURCE_LABELS: Record<ReceptionVisitSource, string> = {
  calendar: 'カレンダー', secretary: '秘書', screen: '画面',
};

/** 来訪の予定（第56.5節）。 */
export interface ReceptionVisit {
  id: string;
  /** 約束の時刻 */
  startAt: string;
  visitorCompany: string;
  visitorName: string;
  /** 名前の読み（カタカナ。聞き取りの手がかり） */
  visitorReading: string;
  /** 来訪者のメールアドレス（招待のメールの宛先。カレンダーの予定から来たときは参加者のアドレス） */
  visitorEmail: string;
  partySize: number;
  /** 相手（社内の人の ID） */
  hostUserIds: string[];
  /** 案内の指示（「会議室 A に案内」「ロビーで待ってもらう」など） */
  instruction: string;
  source: ReceptionVisitSource;
  /** カレンダーの予定から来たときの予定の ID と件名 */
  calendarEventId: string | null;
  note: string;
  /** 受付の番号（6 桁。声で言える） */
  code: string;
  status: 'expected' | 'arrived' | 'cancelled';
  arrivedAt: string | null;
  createdBy: string;
  createdAt: string;
}

/** 来訪の用件の分け方（第56.8節）。 */
export type ReceptionPurpose = 'appointment' | 'noAppointment' | 'delivery' | 'other';

/** 用件の名前。 */
export const RECEPTION_PURPOSE_LABELS: Record<ReceptionPurpose, string> = {
  appointment: 'お約束', noAppointment: 'お約束なし', delivery: '配達', other: 'そのほか',
};

/** 担当者の返事（第56.9節）。 */
export type ReceptionResponseKind = 'coming' | 'wait' | 'room' | 'proxy' | 'decline';

/** 返事の名前（返事の画面のボタン）。 */
export const RECEPTION_RESPONSE_LABELS: Record<ReceptionResponseKind, string> = {
  coming: 'すぐ行きます', wait: '少し待ってもらう', room: '会議室へ案内', proxy: '代わりの者が行く', decline: '今日は会えない（伝言を受ける）',
};

/** 担当者の返事。 */
export interface ReceptionResponse {
  kind: ReceptionResponseKind;
  /** 待ってもらう分（`wait` のとき） */
  minutes: number | null;
  /** 一言（受付係が言い換えて伝える） */
  note: string;
  by: string;
  at: string;
  /** 最初の返事の時刻（押し直しても変えない。返事までの時間を数えるため。第56.30.2節） */
  firstAt?: string;
}

/** 来訪の結果（第56.13節）。 */
export type ReceptionOutcome = 'pending' | 'handled' | 'waiting' | 'declined' | 'noResponse' | 'abandoned';

/** 結果の名前。 */
export const RECEPTION_OUTCOME_LABELS: Record<ReceptionOutcome, string> = {
  pending: '対応中', handled: '対応済み', waiting: '待っていただいた', declined: 'お断り（伝言あり）', noResponse: '応答なし', abandoned: '途中で終わった',
};

/** 来訪の記録（1 人・1 組の受付。第56.13節）。 */
export interface ReceptionCheckin {
  id: string;
  /** 予定として迎えたときの予定の ID */
  visitId: string | null;
  arrivedAt: string;
  visitorCompany: string;
  visitorName: string;
  partySize: number;
  /** 相手（社内の人の ID）。分からなければ空（代わりの人に知らせる） */
  hostUserIds: string[];
  purpose: ReceptionPurpose;
  /** 用件の要約 */
  summary: string;
  /** 受付の入口（受付係の端末・受付の担当が画面で） */
  via: 'kiosk' | 'staff';
  outcome: ReceptionOutcome;
  response: ReceptionResponse | null;
  /** 知らせた人 */
  notifiedUserIds: string[];
  /** 代わりの人にも知らせた時刻 */
  escalatedAt: string | null;
  createdBy: string | null;
  /** 受けた受付の端末（端末から受けたとき） */
  deviceId: string | null;
  /** 聞き取った文と受付係の言葉（声で受けたとき。30 日で消す。Q-513） */
  transcript: ReceptionTranscriptLine[] | null;
  /** お客様が帰った時刻（残していなければ null。第56.30.3節） */
  leftAt: string | null;
}

/** 来訪の数の振り返り（第56.30.2節）。数は決まったプログラムが数える。 */
export interface ReceptionSummary {
  /** 中身を出している月（YYYY-MM） */
  month: string;
  /** 初めて記録のある月からいちばん新しい月まで（13 か月まで。古い順） */
  months: ReceptionMonthCount[];
  /** 来訪の数（組）と人数 */
  count: number;
  people: number;
  /** 前の月の来訪の数（記録が無い・一部が消えている月なら null） */
  previousCount: number | null;
  purposes: { purpose: ReceptionPurpose; count: number }[];
  /** 日曜から土曜までの数 */
  weekdays: number[];
  /** 0 時台から 23 時台までの数 */
  hours: number[];
  /** 相手の多い順（5 人まで） */
  hosts: { name: string; count: number }[];
  /** 会社の多い順（5 社まで） */
  companies: { name: string; count: number }[];
  /** 最初の返事までの分（真ん中の値）。返事が無ければ null */
  replyMinutes: number | null;
  noResponse: number;
  /** 社内にいた分（真ん中の値）。帰った時刻が無ければ null */
  stayMinutes: number | null;
}

/** 月ごとの来訪の数。 */
export interface ReceptionMonthCount {
  month: string;
  count: number;
  people: number;
  /** 記録を残す日数を過ぎて、一部が消えている */
  partial: boolean;
}

/** 受付の会話の 1 行。 */
export interface ReceptionTranscriptLine {
  who: 'visitor' | 'receptionist';
  text: string;
}

/** 受付の端末（第56.4節）。 */
export interface ReceptionDevice {
  id: string;
  name: string;
  /** 役割（来客・出退勤・両方。第56.27節） */
  role: ReceptionDeviceRole;
  /** 最後に生きている知らせが届いた時刻 */
  lastSeenAt: string | null;
  /** いまつながっているか（最後の知らせから 2 分以内） */
  online: boolean;
  /** 3D を描けず、写真の人物に切り替えているわけ（第56.26節）。描けているか、写真の人物なら `null` */
  drawingIssue: ReceptionDrawingIssue | null;
  registeredAt: string;
}

/** 受付の端末の役割（第56.27節）。`visitor` 来客・`attendance` 出退勤・`both` 両方。 */
export type ReceptionDeviceRole = 'visitor' | 'attendance' | 'both';

/** 端末の役割の呼び名。 */
export const RECEPTION_DEVICE_ROLE_LABELS: Record<ReceptionDeviceRole, string> = { visitor: '来客', attendance: '出退勤', both: '両方' };

/** 受付の端末が読む設定（端末の鍵で読めるのはこれだけ。第56.4節）。 */
export interface ReceptionKioskState {
  deviceName: string;
  /** いま効いている役割（人事が社員証の打刻を許していなければ、いつも来客。第56.27節） */
  role: ReceptionDeviceRole;
  /** 会社情報の正式名称（無ければ略称、それも無ければ会社の登録の名前。第56.10節） */
  companyName: string;
  /** 会社のロゴがあれば、ロゴを替えると変わる印（`GET /v1/reception-kiosk/logo` で読む）。無ければ null */
  logo: string | null;
  /** 止まったときの案内 */
  fallback: string;
  /** 内線の番号（無ければ空。第56.30.5節） */
  extension: string;
  /** 人の気配で話し始めるときの言葉（第56.30.4節） */
  language: ReceptionLanguage;
  /** 帰るときも受け付けるか（第56.30.3節） */
  farewell: boolean;
  /** 声で受付ができるか。できなければ、その理由（QR とタッチの呼び出しだけで受ける） */
  voice: { available: true } | { available: false; reason: string };
  /** 受付係の人物（{@link RECEPTIONIST_PRESETS} か {@link RECEPTIONIST_IMAGE} の ID） */
  persona: string;
  /** 会社の絵が受付係なら、絵を替えると変わる印（`GET /v1/reception-kiosk/persona-image` で読む）。ほかの人物なら null */
  image: string | null;
  /** 会社の見た目の色（服と背景に使う。会社の見た目が無ければ null。第46章） */
  colors: { primary: string; onPrimary: string; background: string; surface: string; text: string } | null;
}

/** 画面に出す来訪の予定（相手の名前と、来たかを添える）。 */
export interface ReceptionVisitView extends ReceptionVisit {
  hostNames: string[];
  /** 今日の記録（来ていれば） */
  checkinId: string | null;
  outcome: ReceptionOutcome | null;
}

/** 画面に出す来訪の記録（相手と返事をした人の名前を添える）。 */
export interface ReceptionCheckinView extends ReceptionCheckin {
  hostNames: string[];
  responderName: string | null;
  /** 約束の時刻（予定から来たとき） */
  visitStartAt: string | null;
  instruction: string;
}

/** 受付の番号の形（6 桁）。 */
export const RECEPTION_CODE_PATTERN = /^\d{6}$/;

/** 来訪の記録の画面の場所（知らせのリンクに使う）。 */
export function receptionCheckinPath(id: string): string {
  return `/reception/checkins/${encodeURIComponent(id)}`;
}
