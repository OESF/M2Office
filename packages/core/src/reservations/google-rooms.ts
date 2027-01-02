/**
 * @file つないだ Google の会議室を読み書きする（仕様書 第37.19.3節）。直接取ってある時間・会議室の返事・会議室の候補。
 *
 * 会議室が空いているかは、会議室の返事が決める。読むのは、渡された人の Google だけで、管理者や会社の鍵でほかの人の予定は読まない。
 * 読めなかったときは空いているとみなさず、そうと分かる形で返す。
 */

import type { FoundRoom, GoogleRoomState, ReservableItem, RoomUse } from '@m2office/shared';
import { isRoomAddress } from '../connectors/google/rooms.js';
import { ConnectorUnavailableError, type CalendarConnector, type CalendarEvent, type ConnectorPrincipal, type EventRoom } from '../connectors/types.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 空きを 1 度に読む長さ（長い期間は Google が断る）。 */
const WINDOW = 28 * DAY;
/** 会議室の返事を、その場で待つ間（ミリ秒）。ふつうは数秒のうちに返る。 */
const ANSWER_WAITS = [700, 1_300, 2_000];

/** 期間。 */
export interface Span { startAt: string; endAt: string }
type Ms = [number, number];
const ms = (s: Span): Ms => [Date.parse(s.startAt), Date.parse(s.endAt)];
const iso = (t: number) => new Date(t).toISOString();

/** `busy` から `own` を引いた残り（始めの順）。 */
export function subtractSpans(busy: readonly Span[], own: readonly Span[]): Span[] {
  let rest: Ms[] = busy.map(ms);
  for (const [s, e] of own.map(ms)) {
    rest = rest.flatMap(([a, b]): Ms[] => (e <= a || s >= b ? [[a, b]] : [[a, s], [e, b]])).filter(([a, b]) => b > a);
  }
  return rest.sort((a, b) => a[0] - b[0]).map(([a, b]) => ({ startAt: iso(a), endAt: iso(b) }));
}

/** 本人が Google に接続していない（許可が足りない）ための失敗か。 */
export function notConnected(err: unknown): boolean {
  return err instanceof ConnectorUnavailableError && ['not-connected', 'revoked', 'insufficient-scope', 'no-client'].includes(err.kind);
}

/** Google で直接取ってある時間。 */
export interface RoomUses {
  state: GoogleRoomState;
  uses: RoomUse[];
  /** 空きを読めなかったもの（会社の中で空きを共有していない会議室）。埋まっているかは、頼んで返事を見るしかない */
  unseen: Set<string>;
}

/** 会議室の候補の名前から、後ろの「(12)」を定員として分ける（Google が付ける名前の形）。 */
export function roomNameOf(summary: string): { name: string; capacity: number | null } {
  const t = summary.trim();
  const m = /[（(](\d{1,4})[)）]$/.exec(t);
  const n = m ? Number(m[1]) : 0;
  return { name: (m ? t.slice(0, m.index).trim() : t) || t, capacity: n >= 1 && n <= 1000 ? n : null };
}

/** つないだ会議室の読み書き。 */
export class GoogleRooms {
  constructor(private readonly calendar: CalendarConnector, private readonly wait: (ms: number) => Promise<void> = (n) => new Promise((done) => { setTimeout(done, n); })) {}

  /**
   * つないだ会議室の、M2Office の予約でない埋まり。
   *
   * @param booked その期間の M2Office の予約（Google の埋まりから引く）
   */
  async uses(p: ConnectorPrincipal, items: readonly ReservableItem[], range: Span, booked: readonly (Span & { itemId: string })[]): Promise<RoomUses> {
    const linked = items.filter((i) => i.googleRoom);
    const out: RoomUses = { state: 'ok', uses: [], unseen: new Set() };
    if (!linked.length) return out;
    const [from, to] = ms(range);
    const busy = new Map<string, Span[]>();
    const unread = new Set<string>();
    try {
      // 前後を広めに読む（AI のつなぎは 15 分より短い空きを返さないので、短い予約の空きを見落とさないように）
      for (let at = from - HOUR; at < to + HOUR; at += WINDOW) {
        const r = await this.calendar.freeBusy(p, { emails: linked.map((i) => i.googleRoom!), from: iso(at), to: iso(Math.min(at + WINDOW, to + HOUR)) });
        for (const e of r.unknown) unread.add(e);
        for (const b of r.busy) busy.set(b.email, [...(busy.get(b.email) ?? []), { startAt: b.start, endAt: b.end }]);
      }
    } catch (err) {
      return { ...out, state: notConnected(err) ? 'not-connected' : 'failed' };
    }
    const unseen = new Set(linked.filter((i) => unread.has(i.googleRoom!)).map((i) => i.id));
    const uses = linked.flatMap((i) => subtractSpans(busy.get(i.googleRoom!) ?? [], booked.filter((r) => r.itemId === i.id))
      .filter((s) => ms(s)[0] < to && ms(s)[1] > from).map((s) => ({ itemId: i.id, ...s })));
    return { state: 'ok', uses, unseen };
  }

  /** 会議室の返事を、少しの間だけ待って読む。返事がまだ・読めないなら `waiting`。 */
  async answer(p: ConnectorPrincipal, eventId: string, room: string): Promise<EventRoom['answer']> {
    for (const n of ANSWER_WAITS) {
      await this.wait(n);
      const ev = await this.calendar.get(p, { eventId }).catch(() => null);
      const a = ev?.rooms?.find((r) => r.email === room)?.answer;
      if (a && a !== 'waiting') return a;
    }
    return 'waiting';
  }

  /** 期間の予定を ID で引けるようにして返す。期間の外へ動いた予定は {@link CalendarConnector.get} で確かめる。 */
  async events(p: ConnectorPrincipal, range: Span): Promise<Map<string, CalendarEvent>> {
    return new Map((await this.calendar.list(p, { from: range.startAt, to: range.endAt })).map((e) => [e.id, e]));
  }

  /** 会議室の候補。本人のカレンダーの一覧に出ているものと、前後の予定で使ったもの。 */
  async find(p: ConnectorPrincipal, items: readonly ReservableItem[], now: number): Promise<{ state: GoogleRoomState; rooms: FoundRoom[] }> {
    try {
      const [listed, events] = await Promise.all([
        this.calendar.rooms(p), this.calendar.list(p, { from: iso(now - 60 * DAY), to: iso(now + 30 * DAY) }),
      ]);
      const names = new Map<string, string>();
      for (const r of [...listed, ...events.flatMap((e) => e.rooms ?? [])]) if (isRoomAddress(r.email) && !names.get(r.email)) names.set(r.email, r.name);
      return {
        state: 'ok',
        rooms: [...names].map(([email, name]) => ({ email, ...roomNameOf(name || email.split('@')[0]!), itemId: items.find((i) => i.googleRoom === email)?.id ?? null }))
          .sort((a, b) => a.name.localeCompare(b.name, 'ja')),
      };
    } catch (err) {
      return { state: notConnected(err) ? 'not-connected' : 'failed', rooms: [] };
    }
  }
}
