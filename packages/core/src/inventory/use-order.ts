/**
 * @file 使う順（使用期限の近いロットから使う）が守れているかの確かめ（仕様書 第29.25.2節、ADR-0241）。
 *
 * 出庫は自動で期限の近いロットから減らすので、守れないのは、人がロットか棚を選んだときだけ。推論を使わず、記録のロットと残りのロットを比べる。
 * 伝えるのは使った本人だけで、記録は止めない。だれが使ったかは、ほかの人に出さない。
 */

import { isExpired } from './opened.js';
import type { StockRecord } from './store.js';

/** 使ったロットより先に使うはずで、まだ残っているもの。 */
export interface NearerLot {
  locationId: string;
  lotId: string;
  lot: string;
  expiresOn: string | null;
  /** 開封したものか（開封したものは、未開封より先に使う。第29.8.1節）。 */
  opened: boolean;
  qty: number;
}

type LotRow = Pick<StockRecord, 'locationId' | 'lotId' | 'lot' | 'expiresOn' | 'openedAt' | 'expiresAt' | 'qty'>;

/** 先に使うはずのものか。使用期限の分からないものは比べない（推測で「古い」と言わない）。 */
function goesFirst(a: LotRow, used: LotRow): boolean {
  if (!!a.openedAt !== !!used.openedAt) return !!a.openedAt;
  const [x, y] = [a.expiresOn, used.expiresOn];
  return !!x && !!y && x < y;
}

/**
 * 使ったロットより先に使うはずで、同じ倉庫に残っているもののうち、いちばん先のもの。
 *
 * @param used 使った（開けた）ロットの、記録する前の行
 * @param rest 記録した後に残っている行（その品目のすべての場所）
 * @param warehouseOf 場所の ID から倉庫の名前を引く（ほかの倉庫にあるものは数えない）
 * @returns 無ければ `null`
 */
export function nearerLot(used: LotRow[], rest: LotRow[], warehouseOf: (locationId: string) => string | undefined, nowIso: string): NearerLot | null {
  const usedIds = new Set(used.map((u) => u.lotId));
  const key = (r: LotRow) => `${r.openedAt ? 0 : 1}${r.expiresAt ?? r.expiresOn ?? '9999'}`;
  const hit = rest
    .filter((r) => r.qty > 0 && r.lotId && !usedIds.has(r.lotId) && !isExpired(r, nowIso)
      && used.some((u) => warehouseOf(u.locationId) === warehouseOf(r.locationId) && goesFirst(r, u)))
    .sort((a, b) => key(a).localeCompare(key(b)))[0];
  return hit ? { locationId: hit.locationId, lotId: hit.lotId!, lot: hit.lot ?? '', expiresOn: hit.expiresOn, opened: !!hit.openedAt, qty: hit.qty } : null;
}

/** 本人に伝える 1 行（例: 「期限の近いロット A（2027-07-10 まで・3 本）が残っています」）。 */
export function nearerLotText(n: NearerLot, qtyText: string): string {
  return `${n.opened ? '開封したもの' : '期限の近いロット'} ${n.lot}（${n.expiresOn ? `${n.expiresOn} まで・` : ''}${qtyText}）が残っています`;
}
