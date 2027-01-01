/**
 * @file 開封すると期限が変わる品の計算（仕様書 第29.8.1節、Q-391・Q-392）。開封品の期限・期限切れの判定・出庫のときに
 * どの開封品から使い、足りなければどのロットを開けるかを、データベースに触れずに決める。
 *
 * 開けた 1 つ（仕入れの単位 1 つ。換算を使わない品目は使う単位 1 つ）は、元のロットから分けた開封品のロットとして持つ。
 * 開封品の期限は「開けた日時＋開封後の期限」と「元のロットの使用期限の日の終わり」の早いほう。
 */

/** 日本時間の時差（ミリ秒）。 */
const JST_MS = 9 * 3_600_000;

/** 使用期限の日（YYYY-MM-DD。その日のうちは使える）の終わり＝翌日の日本時間 0 時を、ISO の日時で返す。 */
export function lotEndAt(expiresOn: string): string {
  return new Date(Date.parse(`${expiresOn}T00:00:00Z`) + 86_400_000 - JST_MS).toISOString();
}

/** ISO の日時が日本時間で何日か（YYYY-MM-DD）。 */
export function jstDate(iso: string): string {
  return new Date(Date.parse(iso) + JST_MS).toISOString().slice(0, 10);
}

/**
 * 開封品の期限を決める。
 *
 * @param openedAt 開けた日時（ISO）
 * @param lifeHours 品目の開封後の期限（時間）
 * @param parentExpiresOn 元のロットの使用期限（無ければ `null`）
 * @returns 期限の時刻（`expiresAt`）と、その時刻の直前が日本時間で何日か（`expiresOn`。日で見る処理に使う）
 */
export function openedExpiry(openedAt: string, lifeHours: number, parentExpiresOn: string | null): { expiresAt: string; expiresOn: string } {
  let end = Date.parse(openedAt) + lifeHours * 3_600_000;
  if (parentExpiresOn) end = Math.min(end, Date.parse(lotEndAt(parentExpiresOn)));
  const expiresAt = new Date(end).toISOString();
  return { expiresAt, expiresOn: jstDate(new Date(end - 1).toISOString()) };
}

/** 在庫の行の期限の形（開封品は時刻まで、ほかは日だけ）。 */
export interface ExpiryLike {
  expiresOn: string | null;
  expiresAt?: string | null;
}

/**
 * 期限が切れているか。開封品は時刻で、ほかのロットは日で見る（使用期限の日のうちは使える）。
 *
 * @param nowIso いまの日時（ISO）
 */
export function isExpired(row: ExpiryLike, nowIso: string): boolean {
  if (row.expiresAt) return Date.parse(row.expiresAt) <= Date.parse(nowIso);
  return !!row.expiresOn && row.expiresOn < jstDate(nowIso);
}

/** 割り当てに使う在庫の行。 */
export interface PlanStock extends ExpiryLike {
  locationId: string;
  lotId: string | null;
  lot: string | null;
  qty: number;
  /** 開封品なら開けた日時。 */
  openedAt?: string | null;
}

/** 出庫の割り当ての 1 歩。`open` は開ける（元のロットから `qty` を開封品へ移す）、`take` は減らす。 */
export type PlanStep =
  | { type: 'open'; locationId: string; fromLotId: string | null; fromLot: string | null; fromExpiresOn: string | null; qty: number; ref: number }
  | { type: 'take'; locationId: string; lotId: string | null; qty: number; openedRef?: number };

/**
 * 開封後の期限のある品目の出庫を割り当てる（第29.8.1節）。
 *
 * 1. 期限の切れていない開封品から、期限の早い順に減らす
 * 2. 足りなければ、使う順（期限の切れていないロットの、使用期限の近い順）で先の未開封のロットから 1 つ開け、そこから減らす
 * 3. 開けられるものが無くなったら、残りは `null` を返し、呼ぶ側がいままでどおりに割り当てる（在庫がマイナスになりうる）
 *
 * @param rows その品目の在庫の行（数が 0 以下のものは使わない）
 * @param qty 減らす量（使う単位）
 * @param packQty 1 つ開けたときに開封品へ移す量（仕入れの単位 1 つ。換算を使わない品目は 1）
 * @param nowIso いまの日時
 * @param opts.locationId 場所を決めていればその場所だけ
 * @param opts.near 先に使う場所（場所を選ばない出庫の、その人の倉庫。第29.25.3節）。無くなればほかの場所から使う
 * @param opts.lotId ロットを選んでいれば、開封品はそのロットから開けたものだけ、開けるのもそのロットだけ
 * @param opts.preferLotId バーコードで読んだロット（第29.25.2節）。そのロット（開封品も）を使いきってから、ほかを使う順で使う
 * @returns 割り当ての歩みと、割り当てられなかった残り
 */
export function planOpenedOut(
  rows: (PlanStock & { parentLotId?: string | null })[], qty: number, packQty: number, nowIso: string,
  opts: { locationId?: string | null; lotId?: string | null; preferLotId?: string | null; near?: ReadonlySet<string> | null } = {},
): { steps: PlanStep[]; left: number } {
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const pool = rows
    .filter((s) => s.qty > 0 && !isExpired(s, nowIso) && (!opts.locationId || s.locationId === opts.locationId))
    .map((s) => ({ ...s }));
  const far = (s: { locationId: string }) => (opts.near && !opts.near.has(s.locationId) ? 1 : 0);
  const opened = pool.filter((s) => s.openedAt && (!opts.lotId || s.parentLotId === opts.lotId || s.lotId === opts.lotId))
    .sort((a, b) => far(a) - far(b) || (a.expiresAt ?? '').localeCompare(b.expiresAt ?? ''));
  const sealed = pool.filter((s) => !s.openedAt && (!opts.lotId || s.lotId === opts.lotId))
    .sort((a, b) => far(a) - far(b) || (a.expiresOn ?? '9999').localeCompare(b.expiresOn ?? '9999'));
  const steps: PlanStep[] = [];
  let left = r3(qty);
  let ref = 0;
  const read = (s: { lotId: string | null; parentLotId?: string | null }) => !!opts.preferLotId && (s.lotId === opts.preferLotId || s.parentLotId === opts.preferLotId);
  // 読んだロットがあれば、そのロットの開封品と未開封を先に、ほかを後に。その中では、その人の倉庫にあるものを先に使いきる
  const rounds = (opts.preferLotId ? [true, false] : [false]).flatMap((mine) => (opts.near ? [0, 1] : [null]).map((side) => ({ mine, side })));
  for (const { mine, side } of rounds) {
    const now = (s: { lotId: string | null; parentLotId?: string | null; locationId: string }) => read(s) === mine && (side === null || far(s) === side);
    for (const o of opened.filter(now)) {
      if (left <= 0) break;
      const take = r3(Math.min(o.qty, left));
      steps.push({ type: 'take', locationId: o.locationId, lotId: o.lotId, qty: take });
      left = r3(left - take);
    }
    for (const s of sealed.filter(now)) {
      while (left > 0 && s.qty > 0) {
        const move = r3(Math.min(packQty, s.qty));
        steps.push({ type: 'open', locationId: s.locationId, fromLotId: s.lotId, fromLot: s.lot, fromExpiresOn: s.expiresOn, qty: move, ref });
        s.qty = r3(s.qty - move);
        const take = r3(Math.min(move, left));
        steps.push({ type: 'take', locationId: s.locationId, lotId: null, qty: take, openedRef: ref });
        left = r3(left - take);
        ref += 1;
      }
      if (left <= 0) break;
    }
  }
  return { steps, left };
}
