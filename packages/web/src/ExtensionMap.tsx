/**
 * @file 宣言で作る拡張機能の地図（仕様書 第50.19.9節、Q-413）。表の地図（位置のある記録をピンで並べる）と、
 * 詳細の小さな地図（ピンを動かして位置を直す・「地図で開く」）。
 *
 * 地図の絵は国土地理院の地理院タイルを、使う人のブラウザーが読む。読むのは見ている範囲の絵だけで、記録の中身・住所・ピンの位置は送らない。
 * 会社の画面のアドレスも渡さない（参照元を送らない）。出典「地理院タイル」を地図の隅に出す（国土地理院の決まり）。
 * 地図を動かす部品（Leaflet）は画面に入れて配り、外から読み込まない。地図を使う画面を開いたときだけ読む（別のまとまり）。
 * 地図の絵が読めなければ（外につながらない会社の中の機械など）、地図の代わりに「地図を読めませんでした」と記録の一覧を出す。
 * 記録の見出しは文字のまま出す（HTML として解釈しない）。
 */

import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, describeError, type ExtApp, type ExtField, type ExtLocation, type ExtPlaces, type ExtTable } from './api.js';

/** 地理院タイル（標準地図）。 */
const TILE_URL = 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png';
/** 出典（国土地理院の決まり。地理院タイルの一覧のページへつなぐ）。 */
const ATTRIBUTION = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noreferrer">地理院タイル</a>';
/** 日本の全体が入る見え方。 */
const JAPAN: { center: L.LatLngExpression; zoom: number } = { center: [36.2, 138.25], zoom: 5 };
/** 地理院タイルの標準地図の拡大の範囲。 */
const ZOOM = { min: 5, max: 18 };

/** 位置の細かさの言い方。 */
export const PRECISION_LABELS: Record<NonNullable<ExtLocation['precision']>, string> = {
  block: '番地', town: '町丁目', city: '市区町村', manual: '手で置いた', here: 'いまの場所',
};

/** 町丁目・市区町村までしか分からない位置（ピンを薄く出す）。 */
const approximate = (p: ExtLocation['precision']) => p === 'town' || p === 'city';

/**
 * 地図を作る。地図の絵が 1 枚も読めないまま失敗が続いたら `onFailed` を呼ぶ。
 */
function createMap(el: HTMLElement, onFailed: () => void): L.Map {
  const map = L.map(el, { minZoom: ZOOM.min, maxZoom: ZOOM.max, center: JAPAN.center, zoom: JAPAN.zoom });
  map.attributionControl.setPrefix('<a href="https://leafletjs.com" target="_blank" rel="noreferrer">Leaflet</a>');
  const layer = L.tileLayer(TILE_URL, { attribution: ATTRIBUTION, minZoom: ZOOM.min, maxZoom: ZOOM.max, referrerPolicy: 'no-referrer' });
  let loaded = 0;
  let failed = 0;
  layer.on('tileload', () => { loaded++; });
  layer.on('tileerror', () => { failed++; if (loaded === 0 && failed >= 4) onFailed(); });
  layer.addTo(map);
  return map;
}

/** ピン（画像を使わない丸い印。町丁目・市区町村までのものは薄く出す）。 */
function pin(precision: ExtLocation['precision'], draggable = false): L.DivIcon {
  return L.divIcon({ className: `xa-pin${approximate(precision) ? ' is-approx' : ''}${draggable ? ' is-draggable' : ''}`, iconSize: [18, 18], iconAnchor: [9, 9] });
}

/** 文字のまま出す見出し（HTML として解釈しない）。 */
function textNode(text: string): HTMLElement {
  const el = document.createElement('span');
  el.textContent = text;
  return el;
}

/**
 * Google マップを開く URL（本人がブラウザーで新しく開く。名刺管理の地図のつなぎと同じ。第27章）。
 * 手で置いた・いまの場所は位置で、それ以外は住所で開く。
 */
export function mapsUrl(v: ExtLocation): string | null {
  const byPosition = v.lat !== null && v.lng !== null && (v.precision === 'manual' || v.precision === 'here' || !v.address);
  const query = byPosition ? `${v.lat},${v.lng}` : v.address;
  return query ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}` : null;
}

/** 場所の値か。 */
export function asLocation(v: unknown): ExtLocation | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Partial<ExtLocation>;
  return { address: o.address ?? null, lat: typeof o.lat === 'number' ? o.lat : null, lng: typeof o.lng === 'number' ? o.lng : null, precision: o.precision ?? null };
}

/**
 * 表の地図（一覧と同じ検索と絞り込みが効く）。ピンを押すと記録を開く。
 */
export function MapPart({ app, table: t, view, q, filters, onOpen, changeKey }: {
  app: ExtApp; table: ExtTable; view: { field: string }; q: string; filters: Record<string, unknown>; onOpen: (id: string) => void; changeKey: string;
}) {
  const [data, setData] = useState<ExtPlaces | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);

  const load = useCallback(() => {
    api.extensionApps.places(app.id, t.key, { field: view.field, q: q.trim(), filters })
      .then((r) => { setData(r); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [app.id, t.key, view.field, q, filters]);
  useEffect(() => { const x = setTimeout(load, q ? 250 : 0); return () => clearTimeout(x); }, [load, q]);
  useEffect(() => { if (changeKey) load(); }, [changeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!box.current || map.current || failed) return;
    map.current = createMap(box.current, () => setFailed(true));
    layer.current = L.layerGroup().addTo(map.current);
    return () => { map.current?.remove(); map.current = null; layer.current = null; };
  }, [failed]);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g || !data) return;
    g.clearLayers();
    for (const p of data.places) {
      L.marker([p.lat, p.lng], { icon: pin(p.precision), title: p.title, keyboard: true })
        .bindTooltip(textNode(p.title || '（見出しなし）'))
        .on('click', () => onOpen(p.id))
        .addTo(g);
    }
    if (data.places.length === 1) m.setView([data.places[0]!.lat, data.places[0]!.lng], 15);
    else if (data.places.length > 1) m.fitBounds(L.latLngBounds(data.places.map((p) => [p.lat, p.lng] as L.LatLngTuple)), { padding: [24, 24], maxZoom: 16 });
    else m.setView(JAPAN.center, JAPAN.zoom);
  }, [data, onOpen]);

  const field = t.fields.find((f) => f.key === view.field);
  return (
    <div className="xa-map-view">
      {error && <p className="error">{error}</p>}
      {data && (
        <div className="row wrap small muted xa-summary">
          {data.over
            ? <span className="error">{data.total.toLocaleString('ja-JP')} 件あります。地図には 500 件まで並べるので、絞り込んでください</span>
            : <span>{data.places.length.toLocaleString('ja-JP')} 件{field ? `（${field.name}）` : ''}</span>}
          {!data.over && data.missing > 0 && <span>位置の無い記録 {data.missing.toLocaleString('ja-JP')} 件</span>}
        </div>
      )}
      {failed ? (
        <>
          <p className="muted">地図を読めませんでした。</p>
          {data && data.places.length > 0 && (
            <ul className="xa-map-fallback">
              {data.places.map((p) => <li key={p.id}><button className="link" onClick={() => onOpen(p.id)}>{p.title || '（見出しなし）'}</button></li>)}
            </ul>
          )}
        </>
      ) : <div ref={box} className="xa-map" role="region" aria-label="地図" />}
    </div>
  );
}

/**
 * 詳細の場所の項目（住所・位置の細かさ・「地図で開く」・小さな地図）。
 * 直せるときは、ピンを動かすか地図を押して位置を直す（細かさは「手で置いた」になる）。
 */
export function LocationPanel({ app, table: t, recordId, field: f, value, editable, onSaved }: {
  app: ExtApp; table: ExtTable; recordId: string; field: ExtField; value: unknown; editable: boolean; onSaved: () => void;
}) {
  const v = asLocation(value) ?? { address: null, lat: null, lng: null, precision: null };
  const [failed, setFailed] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const map = useRef<L.Map | null>(null);
  const marker = useRef<L.Marker | null>(null);
  const has = v.lat !== null && v.lng !== null;

  const save = useCallback((lat: number, lng: number) => {
    setNote(null);
    api.extensionApps.update(app.id, t.key, recordId, { [f.key]: { address: v.address, lat, lng, precision: 'manual' } })
      .then(() => { setNote('位置を直しました'); onSaved(); })
      .catch((e) => setNote(describeError(e, '位置を直せませんでした')));
  }, [app.id, t.key, recordId, f.key, v.address, onSaved]);
  // 地図の操作からは、いまの値で直す（地図を作り直さないため、参照で持つ）
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    if (!box.current || map.current || failed) return;
    const m = createMap(box.current, () => setFailed(true));
    map.current = m;
    if (editable) {
      m.on('click', (e: L.LeafletMouseEvent) => { if (!marker.current) saveRef.current(e.latlng.lat, e.latlng.lng); });
    }
    return () => { m.remove(); map.current = null; marker.current = null; };
  }, [failed, editable]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    marker.current?.remove();
    marker.current = null;
    if (v.lat === null || v.lng === null) { m.setView(JAPAN.center, JAPAN.zoom); return; }
    const mk = L.marker([v.lat, v.lng], { icon: pin(v.precision, editable), draggable: editable, keyboard: true, title: v.address ?? '' }).addTo(m);
    if (editable) mk.on('dragend', () => { const p = mk.getLatLng(); saveRef.current(p.lat, p.lng); });
    marker.current = mk;
    m.setView([v.lat, v.lng], v.precision === 'city' ? 12 : v.precision === 'town' ? 15 : 17);
  }, [v.lat, v.lng, v.precision, v.address, editable]);

  const url = mapsUrl(v);
  return (
    <div className="xa-location">
      <div className="row wrap">
        <span>{v.address || (has ? `${v.lat}, ${v.lng}` : '—')}</span>
        {has && v.precision && <span className="badge">{PRECISION_LABELS[v.precision]}</span>}
        {url && <a className="small" href={url} target="_blank" rel="noreferrer">地図で開く</a>}
      </div>
      {!has && v.address && <p className="small muted">位置を引けませんでした</p>}
      {note && <p className="small" role="status">{note}</p>}
      {failed ? <p className="small muted">地図を読めませんでした。</p> : <div ref={box} className="xa-map is-small" role="region" aria-label={`${f.name}の地図`} />}
    </div>
  );
}
