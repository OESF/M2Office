/**
 * @file 場所の項目（住所と地図の上の位置）の値と、住所から位置を引く口（仕様書 第50.19.9節、Q-414）。
 *
 * 値は住所・緯度・経度・位置の細かさの組で、記録の値にそのまま入れる（新しい置き場は持たない）。
 * 住所から位置を引くのは、M2Office とは別のプロセスで動く住所の変換の道具（デジタル庁の ABR ジオコーダの `abrg serve`）に、
 * 同じ機械か会社の中の網で尋ねる（{@link AbrGeocoder}）。**住所を M2Office の外に送らない**（第16章のデータの渡し先）。
 * 第三者のコードを M2Office のプロセスで動かさない（不変則 I-7）ため、道具は取り込まずに HTTP で呼ぶ。
 * 引けなければ位置は空のままにし、推測で埋めない。
 */

/** 位置の細かさ。block: 番地・town: 町丁目・city: 市区町村・manual: 手で置いた・here: いまの場所（スマホ）。 */
export const LOCATION_PRECISIONS = ['block', 'town', 'city', 'manual', 'here'] as const;
export type LocationPrecision = typeof LOCATION_PRECISIONS[number];

/** 位置の細かさの、画面と帳票で使う言い方。 */
export const LOCATION_PRECISION_LABELS: Record<LocationPrecision, string> = {
  block: '番地', town: '町丁目', city: '市区町村', manual: '手で置いた', here: 'いまの場所',
};

/** 場所の項目の値。住所だけ・位置だけでもよい。 */
export interface LocationValue {
  /** 住所（200 字まで）。 */
  address: string | null;
  lat: number | null;
  lng: number | null;
  /** 位置の細かさ。位置が無ければ `null`。 */
  precision: LocationPrecision | null;
}

/** 場所の項目の上限。地図に 1 度に並べる記録の数（第50.19.9節）。 */
export const LOCATION_LIMITS = { address: 200, mapRecords: 500 };

/** 緯度・経度を丸める桁（小数 6 桁で約 0.1 m）。 */
const COORD_DIGITS = 6;

const toNumber = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim()) { const n = Number(v.trim()); return Number.isFinite(n) ? n : null; }
  return null;
};
const round = (n: number) => Math.round(n * 10 ** COORD_DIGITS) / 10 ** COORD_DIGITS;

/**
 * 場所の項目の値を確かめ、保存の形にそろえる。
 *
 * @param v 文字（住所）か `{ address, lat, lng, precision }`
 * @returns そろえた値（空なら `null`）か、合わない理由
 * @remarks 位置を渡して細かさを書かなければ「手で置いた」にする。位置の無い値の細かさは `null`
 */
export function checkLocationValue(v: unknown): { ok: true; value: LocationValue | null } | { ok: false; problem: string } {
  if (v === null || v === undefined || v === '') return { ok: true, value: null };
  const text = (s: unknown) => (typeof s === 'string' || typeof s === 'number' ? String(s).replace(/[\r\n]+/g, ' ').trim() : '');
  if (typeof v === 'string' || typeof v === 'number') {
    const address = text(v);
    if (address.length > LOCATION_LIMITS.address) return { ok: false, problem: `住所は ${LOCATION_LIMITS.address} 字までです` };
    return { ok: true, value: address ? { address, lat: null, lng: null, precision: null } : null };
  }
  if (typeof v !== 'object' || Array.isArray(v)) return { ok: false, problem: '住所（文字）か、address・lat・lng で入れてください' };
  const o = v as Record<string, unknown>;
  const address = text(o['address']);
  if (address.length > LOCATION_LIMITS.address) return { ok: false, problem: `住所は ${LOCATION_LIMITS.address} 字までです` };
  const lat = toNumber(o['lat']);
  const lng = toNumber(o['lng']);
  if ((lat === null) !== (lng === null)) return { ok: false, problem: '緯度と経度は 2 つそろえて入れてください' };
  if (lat !== null && (lat < -90 || lat > 90)) return { ok: false, problem: '緯度は -90〜90 です' };
  if (lng !== null && (lng < -180 || lng > 180)) return { ok: false, problem: '経度は -180〜180 です' };
  if (!address && lat === null) return { ok: true, value: null };
  const p = o['precision'];
  const precision = lat === null ? null : LOCATION_PRECISIONS.includes(p as LocationPrecision) ? p as LocationPrecision : 'manual';
  return { ok: true, value: { address: address || null, lat: lat === null ? null : round(lat), lng: lng === null ? null : round(lng!), precision } };
}

/** 値が場所の項目の形か（位置の有無は問わない）。 */
export function isLocationValue(v: unknown): v is LocationValue {
  return !!v && typeof v === 'object' && !Array.isArray(v) && ('address' in v || 'lat' in v);
}

/** 位置のある値か。 */
export function hasPosition(v: unknown): v is LocationValue & { lat: number; lng: number } {
  return isLocationValue(v) && typeof v.lat === 'number' && typeof v.lng === 'number';
}

/**
 * 場所の値を文字にする（一覧・書き出し・帳票・道具の答え）。住所があれば住所、無ければ緯度と経度。
 */
export function locationText(v: unknown): string {
  if (typeof v === 'string') return v;
  if (!isLocationValue(v)) return '';
  if (v.address) return v.address;
  return hasPosition(v) ? `${v.lat}, ${v.lng}` : '';
}

/** 住所から引いた位置。 */
export interface GeocodeHit {
  lat: number;
  lng: number;
  precision: Extract<LocationPrecision, 'block' | 'town' | 'city'>;
}

/** 住所から位置を引く口。引けなければ `null`（失敗しても例外にしない）。 */
export interface Geocoder {
  geocode(address: string): Promise<GeocodeHit | null>;
}

/**
 * ABR ジオコーダの位置の段階を、位置の細かさにする。都道府県まで・分からないものは使わない（`null`）。
 */
export function precisionOfLevel(level: unknown): GeocodeHit['precision'] | null {
  switch (level) {
    case 'residential_block': case 'residential_detail': case 'parcel': return 'block';
    case 'machiaza': case 'machiaza_detail': return 'town';
    case 'city': return 'city';
    default: return null;
  }
}

/**
 * ABR ジオコーダ（`abrg serve start`）に住所を尋ねる口。
 *
 * @remarks
 * 道具は M2Office とは別のプロセスで、同じ機械か会社の中の網に置く（運営・会社の機械が配備のときに住所のデータを取り込む）。
 * 1 件 3 秒で諦め、位置は空のままにする。返った位置の段階（`coordinate_level`）を細かさにし、都道府県までしか引けなければ使わない。
 */
export class AbrGeocoder implements Geocoder {
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  /**
   * @param url 道具の口（例: `http://127.0.0.1:3100/geocode`）
   * @param opts.timeoutMs 1 件を待つ時間（既定 3 秒）
   * @param opts.fetch 試験で差し替える
   */
  constructor(private readonly url: string, opts: { timeoutMs?: number; fetch?: typeof fetch } = {}) {
    this.timeoutMs = opts.timeoutMs ?? 3000;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  async geocode(address: string): Promise<GeocodeHit | null> {
    const q = address.trim().slice(0, LOCATION_LIMITS.address);
    if (!q) return null;
    try {
      const u = new URL(this.url);
      u.searchParams.set('address', q);
      u.searchParams.set('format', 'json');
      const res = await this.fetchImpl(u, { signal: AbortSignal.timeout(this.timeoutMs), headers: { accept: 'application/json' } });
      if (!res.ok) return null;
      const body = await res.json() as unknown;
      const first = (Array.isArray(body) ? body[0] : body) as { result?: Record<string, unknown> } | undefined;
      const r = first?.result;
      const lat = toNumber(r?.['lat']);
      const lng = toNumber(r?.['lon']);
      const precision = precisionOfLevel(r?.['coordinate_level']);
      if (lat === null || lng === null || !precision) return null;
      return { lat: round(lat), lng: round(lng), precision };
    } catch {
      return null;
    }
  }
}

/**
 * 環境変数から住所の変換の道具の口を作る。
 *
 * @param url `GEOCODER_URL`（http か https）。無ければ位置を引かない
 * @returns 作れなければ `undefined`
 */
export function geocoderFromUrl(url: string | undefined): Geocoder | undefined {
  if (!url?.trim()) return undefined;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    return new AbrGeocoder(u.toString());
  } catch {
    return undefined;
  }
}
