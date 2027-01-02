/**
 * @file 会議室・社用車・備品の予約（内蔵の拡張。仕様書 第37章）の型と決まり。
 *
 * 予約できるものと予約は M2Office に持ち、予約した人の Google カレンダーにも予定を入れる（第37.6節）。
 * 予約の正は M2Office で、カレンダーの予定を直しても予約は変わらない。承認は挟まない（Q-181）。
 */

/** 予約の拡張機能の ID。 */
export const RESERVATIONS_EXTENSION_ID = 'reservations';

/** 予約できるものの種類（並べ方と「会議室を」のような頼み方に使う）。 */
export type ReservableKind = 'room' | 'car' | 'equipment' | 'other';

/** 種類の名前。 */
export const RESERVABLE_KIND_LABELS: Record<ReservableKind, string> = {
  room: '会議室', car: '社用車', equipment: '備品', other: 'そのほか',
};

/** 予約できるもの（第37.3節）。 */
export interface ReservableItem {
  id: string;
  /** 会社の中で重ならない名前（40 字まで） */
  name: string;
  kind: ReservableKind;
  /** 定員（会議室だけ。目安で、超えても断らない） */
  capacity: number | null;
  /** 場所（任意） */
  location: string;
  /** 並びの順（小さいほど先） */
  sortOrder: number;
  /** 止めたものは新しく予約できない */
  status: 'active' | 'stopped';
  /** つないだ Google の会議室のアドレス（つないでいなければ `null`。第37.19.3節） */
  googleRoom: string | null;
  createdBy: string;
  createdAt: string;
}

/** 予約（第37.3節）。 */
export interface Reservation {
  id: string;
  itemId: string;
  /** 始め（ISO 8601） */
  startAt: string;
  /** 終わり（ISO 8601。始めと同じ時刻の次の予約とは重ならない） */
  endAt: string;
  /** 用件（任意。120 字まで） */
  purpose: string;
  /** 予約した人 */
  userId: string;
  /** 予約した人の名前（見せるときに引く） */
  userName: string;
  /** 予約した人の Google カレンダーの予定（入れられなかったら `null`） */
  calendarEventId: string | null;
  status: 'booked' | 'cancelled';
  /** 繰り返しの予約の 1 回なら、その繰り返し（第37.18節） */
  seriesId: string | null;
  /** 繰り返しの決まりの上で、どの日の回か（YYYY-MM-DD。1 回だけ別の日へ動かしても変わらない。繰り返しでなければ `null`） */
  seriesDay: string | null;
  /** 繰り返しの中で、その回だけを人が変えた・取り消した（まとめて変えるときに動かさない。第37.19.2節） */
  byHand: boolean;
  /** つないだ会議室の返事（受けた・待ち）。`null` は、会議室にまだ頼んでいないか、つないでいないもの（第37.19.3節） */
  roomAnswer: 'accepted' | 'waiting' | null;
  /** `calendarEventId` が会議の予定そのものか（取り消すときに、予定を消さず会議室だけを外す） */
  meetingEvent: boolean;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

/** Google を読めたか。`not-connected` は本人が接続していない、`failed` は届かない。 */
export type GoogleRoomState = 'ok' | 'not-connected' | 'failed';

/** つないだ会議室の、Google で直接取ってある時間（題名と取った人は持たない。第37.19.3節）。 */
export interface RoomUse {
  itemId: string;
  startAt: string;
  endAt: string;
}

/** Google で見つけた会議室（第37.19.3節）。 */
export interface FoundRoom {
  email: string;
  name: string;
  capacity: number | null;
  /** もうつないでいる予約できるもの */
  itemId: string | null;
}

/** 会社の設定（入り切りだけ。予約できるものは表に持つ）。 */
export interface ReservationSettings {
  enabled: boolean;
}

/** 予約は既定で切り（第37.2節）。 */
export const DEFAULT_RESERVATION_SETTINGS: ReservationSettings = { enabled: false };

/** 予約の決まり（第37.5節。Q-183）。 */
export const RESERVATION_LIMITS = {
  /** 1 件の長さ（日） */
  maxDays: 14,
  /** どこまで先を予約できるか（日） */
  aheadDays: 90,
  /** 名前の長さ */
  nameMax: 40,
  /** 用件の長さ */
  purposeMax: 120,
  /** 場所の長さ */
  locationMax: 60,
  /** 予約できるものの数 */
  itemsMax: 200,
  /** 終わった予約を残す日数（第37.11節） */
  keepDays: 365,
} as const;

/** 重なって断ったときに示す、空いている時間とほかのもの（第37.5節）。 */
export interface ReservationConflict {
  /** 重なった予約（予約した人の名前と時間） */
  taken: { userName: string; startAt: string; endAt: string };
  /** そのものの、同じ長さで次に空いている時間 */
  nextFree: { startAt: string; endAt: string } | null;
  /** 同じ種類で、その時間に空いているほかのもの */
  others: { id: string; name: string; capacity: number | null }[];
}

/** 繰り返しの決まり（第37.18節）。毎週・隔週・毎月の第 n 何曜。 */
export type ReservationRule = 'weekly' | 'biweekly' | 'monthly';

/** 繰り返しの決まりの名前。 */
export const RESERVATION_RULE_LABELS: Record<ReservationRule, string> = { weekly: '毎週', biweekly: '隔週', monthly: '毎月' };

/** 曜日の名前（日曜が 0）。 */
export const RESERVATION_WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'] as const;

/** 繰り返しの予約（第37.18節）。 */
export interface ReservationSeries {
  id: string;
  itemId: string;
  userId: string;
  purpose: string;
  rule: ReservationRule;
  /** 曜日（日曜が 0） */
  weekday: number;
  /** 毎月のとき、第何週か（1〜5。5 は最後の週） */
  nth: number | null;
  /** 始めと終わりの時刻（日本時間の HH:MM） */
  startTime: string;
  endTime: string;
  /** 繰り返しの始めの日と終わりの日（終わりは任意。YYYY-MM-DD） */
  startsOn: string;
  endsOn: string | null;
  status: 'active' | 'stopped';
  /** ここまで 1 回ずつの予約を作った日 */
  materializedUntil: string | null;
  /** 重なって取れなかった日 */
  skipped: string[];
  createdBy: string;
  createdAt: string;
}

/** 繰り返しの決まりを文にする（「毎週月曜 10:00〜11:00」「毎月第 2 火曜 …」）。 */
export function reservationRuleText(s: Pick<ReservationSeries, 'rule' | 'weekday' | 'nth' | 'startTime' | 'endTime'>): string {
  const day = `${RESERVATION_WEEKDAYS[s.weekday]}曜`;
  const when = s.rule === 'monthly' ? `毎月${s.nth === 5 ? '最後の' : `第 ${s.nth ?? 1} `}${day}` : `${RESERVATION_RULE_LABELS[s.rule]}${day}`;
  return `${when} ${s.startTime}〜${s.endTime}`;
}

/** 繰り返しの予約を、これからの回だけまとめて変える中身（第37.19.2節）。渡さないものは、いまのまま。 */
export interface ReservationSeriesChange {
  /** この日の回から後を変える（決まりの上の日。YYYY-MM-DD。無ければこれからの回すべて） */
  from?: string;
  /** 変えた後の最初の回の日（曜日と第何週かもここから決まる） */
  startsOn?: string;
  rule?: ReservationRule;
  /** 曜日（日曜が 0） */
  weekday?: number;
  /** 毎月のとき、第何週か（5 は最後の週） */
  nth?: number;
  startTime?: string;
  endTime?: string;
  itemId?: string;
  purpose?: string;
  /** 終わりの日。`null` なら続ける */
  endsOn?: string | null;
}

/** まとめて変えたときに、前のまま残った回。 */
export interface KeptOccurrence {
  /** 残った回の始め（ISO 8601） */
  startAt: string;
  /** `taken` は変えた先がほかの予約と重なる、`past` は変えた先がもう過ぎている、`by_hand` はその回だけ直してある */
  reason: 'taken' | 'past' | 'by_hand';
}

/** 繰り返しの予約をまとめて変えた結果（第37.19.2節）。 */
export interface ReservationSeriesChanged {
  series: ReservationSeries;
  item: ReservableItem;
  /** 新しい決まりどおりになった、これからの回の数 */
  booked: number;
  /** そのうち、いちばん早い回の日（無ければ `null`）。いつから変わったかを本人に見せる */
  firstDay: string | null;
  /** 取り消した回の数 */
  cancelled: number;
  kept: KeptOccurrence[];
  /** 新しく取ろうとして、重なって取れなかった日 */
  skipped: string[];
  /** 会議室の返事を待っている回の数（Google の会議室だけ） */
  waiting: number;
  /** カレンダーに写せなかった回があれば、その理由 */
  calendar: 'added' | 'not-connected' | 'failed';
}

const mdOf = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
/** 日付を並べる。多ければ後ろを数で示す。 */
const someDays = (days: string[]) => (days.length > 10 ? `${days.slice(0, 10).map(mdOf).join('、')} ほか ${days.length - 10} 回` : days.map(mdOf).join('、'));

/** 繰り返しの、会議室の返事を待っている回の文（無ければ空）。 */
export const seriesWaitingText = (n: number) => (n ? `会議室の返事を待っている回が ${n} 回あります（断られた回があればお知らせします）。` : '');

/** まとめて変えた結果を文にする（画面と秘書で同じ文を出す）。 */
export function reservationSeriesChangedText(r: ReservationSeriesChanged): string {
  const kept = (reason: KeptOccurrence['reason']) => someDays(
    r.kept.filter((k) => k.reason === reason).map((k) => new Date(Date.parse(k.startAt) + 9 * 3_600_000).toISOString().slice(0, 10)));
  const taken = kept('taken');
  const past = kept('past');
  const byHand = kept('by_hand');
  return [
    r.booked ? `${r.item.name}の繰り返しを${reservationRuleText(r.series)}にしました（${r.firstDay ? `${mdOf(r.firstDay)} から` : 'これからの'} ${r.booked} 回${r.series.endsOn ? `。${mdOf(r.series.endsOn)} まで` : ''}）。`
      : `${r.item.name}の繰り返しを変えました。`,
    r.cancelled ? `決まりから外れた ${r.cancelled} 回は取り消しました。` : '',
    taken ? `ほかの予約と重なるため、前のまま残した回: ${taken}。` : '',
    past ? `変えた先の時間が過ぎているため、前のまま残した回: ${past}。` : '',
    byHand ? `1 回だけ直してあるため、そのまま残した回: ${byHand}。` : '',
    r.skipped.length ? `ほかの予約と重なって取れなかった日: ${someDays(r.skipped)}。` : '',
    seriesWaitingText(r.waiting),
    r.calendar === 'failed' ? 'カレンダーの予定には、直せなかった回があります。' : '',
  ].join('');
}
