/**
 * @file Google に登録した会議室（リソース）を、予定の参加者として扱う（仕様書 第37.19.3節）。REST と MCP の両方で使う。
 *
 * 会議室は自分のアドレスを持つカレンダーで、参加者に足すと、空いていれば受け、重なれば断る。人ではないので、予定の参加者の一覧からは分けて返す。
 */

import type { EventRoom } from '../types.js';

/** 予定の参加者（必要なところだけ）。 */
export interface GoogleAttendee {
  email?: string;
  displayName?: string;
  resource?: boolean;
  responseStatus?: string;
}

/** Google が会議室に付けるアドレスの末尾。 */
const ROOM_DOMAIN = '@resource.calendar.google.com';

/**
 * 会議室のアドレスか。
 *
 * @remarks 会議室を足す操作は承認を挟まない。人のアドレスを会議室として足せないよう、つなぐ前と送る前に必ずこれで確かめる
 */
export function isRoomAddress(email: string): boolean {
  const v = email.trim().toLowerCase();
  return v.length > ROOM_DOMAIN.length && v.endsWith(ROOM_DOMAIN) && /^[a-z0-9._-]+@[a-z.]+$/.test(v);
}

/** 会議室のアドレスだけを通す。 */
export function roomAddresses(emails: readonly string[] | undefined): string[] {
  const out = (emails ?? []).map((e) => e.trim().toLowerCase());
  if (out.some((e) => !isRoomAddress(e))) throw new Error('会議室のアドレスではありません');
  return out;
}

const isRoom = (a: GoogleAttendee) => a.resource === true || isRoomAddress(a.email ?? '');
const same = (a: GoogleAttendee, email: string) => (a.email ?? '').toLowerCase() === email.toLowerCase();

/** 参加者を、人と会議室に分ける。 */
export function splitAttendees(list: readonly GoogleAttendee[] | undefined): { attendees: string[]; rooms?: EventRoom[] } {
  const all = (list ?? []).filter((a) => a.email);
  const rooms = all.filter(isRoom).map((a): EventRoom => ({
    email: a.email!.toLowerCase(), name: a.displayName ?? '',
    answer: a.responseStatus === 'accepted' || a.responseStatus === 'declined' ? a.responseStatus : 'waiting',
  }));
  return { attendees: all.filter((a) => !isRoom(a)).map((a) => a.email!), ...(rooms.length ? { rooms } : {}) };
}

/**
 * 参加者を変えた後の一覧。人だけを渡されたときも会議室は残し、いる人の返事は消さない。
 *
 * @param people 変えた後の人のアドレス（渡さなければ、いまのまま）
 */
export function nextAttendees(now: readonly GoogleAttendee[], people: readonly string[] | undefined, rooms: { add?: string[]; remove?: string[] } = {}): GoogleAttendee[] {
  const add = roomAddresses(rooms.add);
  const gone = [...roomAddresses(rooms.remove), ...add];
  return [
    ...(people ? people.map((email) => now.find((a) => same(a, email)) ?? { email }) : now.filter((a) => !isRoom(a))),
    ...now.filter((a) => isRoom(a) && !gone.some((e) => same(a, e))),
    // いる会議室をもう一度足すときは、返事をもらい直す
    ...add.map((email) => ({ email, resource: true })),
  ];
}
