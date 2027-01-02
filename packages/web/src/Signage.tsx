/**
 * @file サイネージの管理の画面（パソコン。仕様書 第31.9.4節）。画面の一覧と状態・音の大きさ・画面の登録と取り外し・流れ・素材、
 * 割り込みの素材とその音・最近の割り込みと消す・スタッフのページの QR。
 *
 * 素材はブラウザで確かめ、画像は長い辺 1,920 に縮めて位置などの情報を捨て、縮小画像を作ってから送る（第31.6.1節）。
 * PowerPoint のファイルは送らず、そのファイルに合わせて動画にする操作を示す（第31.6.4節）。説明文は常に出さない（原則 u11）。
 */

import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import {
  SIGNAGE_JINGLES, SIGNAGE_LIMITS, SIGNAGE_TEXT_PLACES, SIGNAGE_TRANSITIONS, SIGNAGE_WEEKDAYS, signageBandLabel, signageTextBox, signageTextPlaces,
  type SignageTextPlace, type SignageTransition,
  type SignageBand, type SignageEntry, type SignageInterruptView, type SignageScreen, type SignageSound,
} from '@m2office/shared';
import { api, describeError, type SignageAssetView, type SignageOverview } from './api.js';
import { SortableList } from './Sortable.js';
import { inspectPptx } from './pptx.js';
import { firstImage, inlineHtml } from './html-inline.js';
import { SignageMessageSender } from './signage-message.js';
import { textColorOn } from './signage-view.js';

const fmtBytes = (n: number) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${n === 0 ? 0 : Math.max(1, Math.round(n / 1024))} KB`);
const fmtDuration = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const ago = (iso: string | null) => {
  if (!iso) return '通信なし';
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  return m < 1 ? 'たった今' : m < 60 ? `${m} 分前` : m < 1440 ? `${Math.round(m / 60)} 時間前` : `${Math.round(m / 1440)} 日前`;
};
/** つながってからの時間（「3 時間 12 分」。第31.5.1節）。 */
const connectedFor = (iso: string | null) => {
  if (!iso) return '';
  const m = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
  if (m < 1) return '1 分未満';
  if (m < 60) return `${m} 分`;
  if (m < 1440) return `${Math.floor(m / 60)} 時間${m % 60 ? ` ${m % 60} 分` : ''}`;
  const h = Math.floor((m % 1440) / 60);
  return `${Math.floor(m / 1440)} 日${h ? ` ${h} 時間` : ''}`;
};
/** 素材の一覧からスケジュールへ引くときに渡す種類（中身は素材の ID）。 */
const ASSET_DRAG = 'application/x-m2o-signage-asset';
const at = (iso: string) => new Date(iso).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** 縮小画像（長い辺 320 の JPEG。100 KB まで）を作る。 */
async function thumbnailOf(source: CanvasImageSource, w: number, h: number): Promise<Blob> {
  const s = Math.min(1, 320 / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  c.getContext('2d')!.drawImage(source, 0, 0, c.width, c.height);
  for (const q of [0.8, 0.6, 0.4]) {
    const b = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', q));
    if (b && b.size <= SIGNAGE_LIMITS.thumbnailBytes) return b;
  }
  throw new Error('縮小画像を作れませんでした');
}

/** 送る前に確かめて整えた素材。 */
export type Prepared = { file: Blob; name: string; thumb: Blob | null; size?: { width: number; height: number } } | { error: string } | { guide: string };

/**
 * HTML の素材を整える（一緒に落とされたファイルを中に入れ、縮小画像を作る。第31.6.3節）。
 *
 * @param resources HTML と一緒に落とされたファイル（ZIP を含む）
 */
export async function prepareHtml(text: string, fileName: string, resources: File[]): Promise<Prepared> {
  const { html, missing } = await inlineHtml(text, resources);
  const blob = new Blob([html], { type: 'text/html' });
  if (blob.size > SIGNAGE_LIMITS.htmlBytes) return { error: `${fileName}: HTML が大きすぎます（中に入れた後で 10 MB まで）` };
  if (missing.length) return { error: `${fileName}: 次のファイルが見つかりません（一緒に落としてください）: ${missing.slice(0, 5).join('・')}` };
  let thumb: Blob | null = null;
  const img = firstImage(html);
  if (img) {
    try {
      const bmp = await createImageBitmap(await (await fetch(img)).blob());
      thumb = await thumbnailOf(bmp, bmp.width, bmp.height);
      bmp.close();
    } catch { thumb = null; }
  }
  const title = /<title[^>]*>([^<]{1,60})<\/title>/i.exec(html)?.[1]?.trim();
  return { file: blob, name: title || fileName.replace(/\.html?$/i, ''), thumb };
}

/** ファイルを確かめて整える（第31.6.1節）。PowerPoint は送らずに操作を示す（第31.6.4節）。 */
export async function prepare(file: File): Promise<Prepared> {
  const name = file.name.replace(/\.[A-Za-z0-9]{1,5}$/, '');
  if (/\.(pptx|ppsx)$/i.test(file.name)) {
    const info = await inspectPptx(file).catch(() => null);
    if (!info) return { error: `${file.name}: PowerPoint のファイルとして読めませんでした` };
    const parts = [`スライドが ${info.slides} 枚${info.animations ? 'あり、アニメーションがあります' : 'あります'}`];
    parts.push('PowerPoint の「ファイル → エクスポート → ビデオの作成」で「フル HD（1080p）」を選んで保存し、できた MP4 を入れてください');
    if (info.orientation === 'portrait') parts.push('スライドは縦です。縦の画面なら画面いっぱいに出ます');
    return { guide: `${file.name}: ${parts.join('。')}` };
  }
  if (/\.ppt$/i.test(file.name)) return { guide: `${file.name}: PowerPoint で開き、「ファイル → エクスポート → ビデオの作成」で MP4 にして入れてください` };
  if (file.type === 'image/jpeg' || file.type === 'image/png') {
    if (file.size > 20 * 1024 * 1024) return { error: `${file.name}: 画像が大きすぎます（20 MB まで）` };
    let bmp: ImageBitmap;
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { return { error: `${file.name}: 画像を読めませんでした` }; }
    if (bmp.width * bmp.height > 50_000_000) { bmp.close(); return { error: `${file.name}: 画像の画素が多すぎます` }; }
    // 長い辺を 1,920 に縮め、描き直して位置などの付帯情報を捨てる（第31.6.1節）
    const s = Math.min(1, 1920 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * s);
    c.height = Math.round(bmp.height * s);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise<Blob | null>((r) => c.toBlob(r, file.type, 0.9));
    const thumb = await thumbnailOf(bmp, bmp.width, bmp.height);
    bmp.close();
    if (!out) return { error: `${file.name}: 画像を縮められませんでした` };
    if (out.size > SIGNAGE_LIMITS.imageBytes) return { error: `${file.name}: 縮めた後も 5 MB を超えます` };
    return { file: out, name, thumb };
  }
  if (file.type === 'video/mp4' || /\.mp4$/i.test(file.name)) {
    if (file.size > SIGNAGE_LIMITS.videoBytes) return { error: `${file.name}: 動画が大きすぎます（200 MB まで）` };
    const url = URL.createObjectURL(file);
    try {
      const v = document.createElement('video');
      v.muted = true;
      v.preload = 'auto';
      v.src = url;
      await new Promise<void>((res, rej) => { v.onloadedmetadata = () => res(); v.onerror = () => rej(new Error('video')); });
      if (!v.videoWidth || !v.videoHeight) return { error: `${file.name}: 動画を読めませんでした（H.264 の MP4 にしてください）` };
      if (v.duration > SIGNAGE_LIMITS.videoMs / 1000) return { error: `${file.name}: 動画は 10 分までにしてください` };
      // 1 秒目（1 秒より短ければ最初）の絵から縮小画像を作る
      v.currentTime = Math.min(1, v.duration / 2);
      await new Promise<void>((res) => { v.onseeked = () => res(); });
      const thumb = await thumbnailOf(v, v.videoWidth, v.videoHeight);
      return { file: file.slice(0, file.size, 'video/mp4'), name, thumb, size: { width: v.videoWidth, height: v.videoHeight } };
    } catch {
      return { error: `${file.name}: 動画を読めませんでした（H.264 の MP4 にしてください）` };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return { error: `${file.name}: 画像（JPEG・PNG）・動画（MP4）・HTML を選んでください` };
}

/** 縮小画像を読み込んでおく（画面を閉じるまで）。 */
function useThumbs() {
  const [urls, setUrls] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>());
  const want = useCallback((id: string) => {
    if (asked.current.has(id)) return;
    asked.current.add(id);
    void api.signage.thumbnail(id).then((b) => { if (b) setUrls((u) => ({ ...u, [id]: URL.createObjectURL(b) })); });
  }, []);
  useEffect(() => () => { for (const u of Object.values(urls)) URL.revokeObjectURL(u); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { urls, want };
}

/**
 * サイネージの管理の画面。
 */
export function Signage({ onMakeImage }: { /** 「AI で作る」を押したとき（画像と動画の作成を使える人だけ。第64.2節） */ onMakeImage?: () => void } = {}) {
  const [data, setData] = useState<SignageOverview | null>(null);
  const [assets, setAssets] = useState<SignageAssetView[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [uploading, setUploading] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [recent, setRecent] = useState<SignageInterruptView[]>([]);
  const [sounds, setSounds] = useState<SignageSound[]>([]);
  const [qr, setQr] = useState<string | null>(null);
  const thumbs = useThumbs();

  const load = useCallback(() => {
    api.signage.overview().then((d) => {
      setData(d);
      setSelected((s) => (s && d.screens.some((x) => x.id === s) ? s : d.screens[0]?.id ?? null));
    }).catch((e) => setError(describeError(e, '読み込めませんでした')));
    api.signage.assets().then((r) => setAssets(r.assets)).catch(() => undefined);
    api.signage.interrupts().then((r) => setRecent(r.interrupts)).catch(() => undefined);
    api.signage.sounds().then((r) => setSounds(r.sounds)).catch(() => undefined);
  }, []);
  useEffect(load, [load]);
  // 画面の状態（つながっているか・いま出しているもの）を 30 秒ごとに読み直す
  useEffect(() => {
    const t = window.setInterval(() => {
      api.signage.overview().then(setData).catch(() => undefined);
      api.signage.interrupts().then((r) => setRecent(r.interrupts)).catch(() => undefined);
    }, 30_000);
    return () => clearInterval(t);
  }, []);

  /** ファイルを素材にする。画面を選んでいれば、その流れの最後に足す。 */
  const addFiles = async (files: File[], toScreen: string | null, toBand: string | null = null) => {
    setError(null);
    const out: string[] = [];
    const added: string[] = [];
    // HTML（か HTML の入った ZIP）と一緒に落とされたファイルは、HTML の中に入れる材料にする（第31.6.3節）
    const htmls = files.filter((f) => /\.html?$/i.test(f.name));
    const zips = files.filter((f) => /\.zip$/i.test(f.name));
    const jobs: { name: string; run: () => Promise<Prepared> }[] = [];
    if (htmls.length || zips.length) {
      const resources = files.filter((f) => !/\.html?$/i.test(f.name));
      for (const h of htmls) jobs.push({ name: h.name, run: async () => prepareHtml(await h.text(), h.name, resources) });
      if (!htmls.length) {
        for (const z of zips) jobs.push({ name: z.name, run: async () => {
          const { readDirectory, readText } = await import('./zip.js');
          const buf = await z.arrayBuffer();
          const entries = readDirectory(buf).filter((e) => /\.html?$/i.test(e.name));
          const entry = entries.find((e) => /(^|\/)index\.html?$/i.test(e.name)) ?? entries[0];
          const text = entry ? await readText(buf, entry) : null;
          return text ? prepareHtml(text, entry!.name.split('/').pop()!, [z]) : { error: `${z.name}: HTML が入っていません` };
        } });
      }
    } else {
      for (const f of files) jobs.push({ name: f.name, run: () => prepare(f) });
    }
    for (const job of jobs) {
      setUploading(job.name);
      const f = { name: job.name };
      const p = await job.run();
      if ('guide' in p) { out.push(p.guide); continue; }
      if ('error' in p) { out.push(p.error); continue; }
      try {
        const r = await api.signage.upload(p.file, p.name, p.size);
        if (!r.existing && p.thumb) await api.signage.setThumbnail(r.asset.id, p.thumb).catch(() => undefined);
        added.push(r.asset.id);
      } catch (e) {
        out.push(`${f.name}: ${describeError(e, '入れられませんでした')}`);
      }
    }
    setUploading(null);
    setNotes(out);
    if (toScreen && added.length) {
      // いま開いている流れ（いつもの流れか時間帯の流れ）の最後に足す
      const flow = await api.signage.flow(toScreen, toBand);
      await api.signage.saveFlow(toScreen, flow.version, [...flow.entries, ...added.map((assetId) => ({ assetId, seconds: null }))], toBand).catch((e) => setError(describeError(e, 'スケジュールに追加できませんでした')));
    }
    load();
  };

  const claim = () => {
    api.admin.claimSignageScreen(code).then((r) => { setCode(''); setSelected(r.screen.id); load(); }).catch((e) => setError(describeError(e, '登録できませんでした')));
  };

  if (!data) return <p className="muted">{error ?? '読み込んでいます…'}</p>;
  const screen = data.screens.find((s) => s.id === selected) ?? null;
  return (
    <div className="signage">
      <div className="row signage-top">
        <span className="grow" />
        <button className="btn ghost small" onClick={() => {
          if (qr) { URL.revokeObjectURL(qr); setQr(null); return; }
          void api.signage.mobileQr().then((b) => { if (b) setQr(URL.createObjectURL(b)); });
        }}>スマホで開く</button>
      </div>
      {/* スマホで開く QR は、画面の中ほどにポップアップで出す（一覧の並びを崩さない。外を押すか Esc・「閉じる」で閉じる） */}
      {qr && <QrPopup src={qr} onClose={() => { URL.revokeObjectURL(qr); setQr(null); }} />}
      {error && <p className="error">{error}</p>}
      {/* メッセージ（割り込み）をパソコンからも表示する（スマホを出さずに済むように。第31.9.4節） */}
      {data.screens.length > 0 && (
        <div className="card signage-message">
          <strong className="signage-message-title">メッセージ</strong>
          <SignageMessageSender screens={data.screens} defaults={{ seconds: data.settings.interruptSeconds, chime: data.settings.chime }}
            onSent={() => { api.signage.overview().then(setData).catch(() => undefined); api.signage.interrupts().then((r) => setRecent(r.interrupts)).catch(() => undefined); }} />
        </div>
      )}
      <div className="signage-screens">
        {data.screens.map((s) => (
          <ScreenCard key={s.id} s={s} assets={assets} active={s.id === selected} admin={data.admin} thumb={s.lastReport?.current ? thumbs.urls[s.lastReport.current] : undefined}
            wantThumb={thumbs.want} onSelect={() => setSelected(s.id)} onChanged={load} onError={setError} />
        ))}
        {data.admin && data.screens.length < data.maxScreens && (
          <div className="card signage-add">
            <input className="signage-code-input" inputMode="numeric" maxLength={7} placeholder="画面の番号" value={code} onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) claim(); }} aria-label="画面に出ている番号" />
            <button className="btn small" disabled={!/^\d{3}\s?\d{3}$/.test(code.trim())} onClick={claim}>画面を追加</button>
          </div>
        )}
      </div>
      {screen && <FlowEditor key={screen.id} screen={screen} screens={data.screens} assets={assets} thumbs={thumbs} defaultSeconds={data.settings.imageSeconds} onFiles={(fs, band) => void addFiles(fs, screen.id, band)} onError={setError} onChanged={load} />}
      {uploading && <p className="muted small">{uploading} を入れています…</p>}
      {notes.length > 0 && (
        <div className="card signage-notes">
          {notes.map((n) => <p key={n} className="small">{n}</p>)}
          <button className="btn ghost small" onClick={() => setNotes([])}>閉じる</button>
        </div>
      )}
      <RecentInterrupts recent={recent} screens={data.screens} assets={assets} onChanged={load} onError={setError} />
      <AssetList admin={data.admin} color={data.color} assets={assets} screens={data.screens} usage={data.usage} sounds={sounds} thumbs={thumbs} onFiles={(fs) => void addFiles(fs, null)} onChanged={load} onError={setError} onMakeImage={onMakeImage} />
    </div>
  );
}

/** スマホで開く QR のポップアップ（スタッフのページ。第31.9節）。 */
function QrPopup({ src, onClose }: { src: string; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="tour-backdrop" role="dialog" aria-modal="true" aria-label="スマホで開く" onClick={onClose}>
      <div className="tour signage-qr-popup" onClick={(e) => e.stopPropagation()}>
        <h2>スマホで開く</h2>
        <img className="signage-mobile-qr" src={src} alt="スタッフのページの QR コード" />
        <div className="row"><span className="spacer" /><button ref={close} className="btn ghost small" onClick={onClose}>閉じる</button></div>
      </div>
    </div>
  );
}

/** 画面 1 台（名前・向き・回し方・つながっているか・いま出しているもの）。 */
function ScreenCard({ s, active, admin, thumb, assets, wantThumb, onSelect, onChanged, onError }: {
  s: SignageScreen; active: boolean; admin: boolean; thumb?: string; assets: SignageAssetView[]; wantThumb: (id: string) => void; onSelect: () => void; onChanged: () => void; onError: (m: string) => void;
}) {
  useEffect(() => { if (s.lastReport?.current) wantThumb(s.lastReport.current); }, [s.lastReport?.current, wantThumb]);
  const patch = (p: { name?: string; orientation?: 'landscape' | 'portrait'; rotation?: number; volume?: number; transition?: SignageTransition; kenBurns?: boolean }) =>
    void api.signage.updateScreen(s.id, p).then(onChanged).catch((e) => onError(describeError(e, '直せませんでした')));
  const uncached = s.lastReport?.uncached.length ?? 0;
  const skipped = (s.lastReport?.skipped ?? []).map((id) => assets.find((x) => x.id === id)?.name ?? '消した素材');
  return (
    <div className={`card signage-screen${active ? ' active' : ''}`} onClick={onSelect}>
      <div className={`signage-preview ${s.orientation}`}>{thumb ? <img src={thumb} alt="" /> : null}</div>
      <div className="signage-screen-body">
        <input className="signage-name" defaultValue={s.name} maxLength={20} aria-label="画面の名前" onClick={(e) => e.stopPropagation()}
          onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== s.name) patch({ name: v }); }} />
        <div className="row small">
          <span className={`badge ${s.online ? 'ok' : 'warn'}`}>{s.online ? '接続中' : '未接続'}</span>
          {s.online
            ? s.onlineSince && <span className="muted" title={`${at(s.onlineSince)} から`}>{connectedFor(s.onlineSince)}</span>
            : <span className="muted" title={s.lastSeenAt ? `最後の通信 ${at(s.lastSeenAt)}` : undefined}>{s.lastSeenAt ? `${ago(s.lastSeenAt)}から` : '通信なし'}</span>}
          {uncached > 0 && <span className="badge warn">取り置けていない {uncached}</span>}
          {skipped.length > 0 && <span className="badge warn" title={skipped.join('、')}>止まるので飛ばしている {skipped.length}</span>}
          {s.online && s.lastReport?.audio === false && <span className="badge warn">音が出せない</span>}
          {s.online && s.lastReport?.interrupting && <span className="badge">割り込み中</span>}
        </div>
        {/* 設定は「見出し | 操作」の 2 列にそろえる（音・レイアウト・回転・切り替え・画像の動き）。切断は離して最後に置く */}
        <div className="signage-settings small" onClick={(e) => e.stopPropagation()}>
          <span className="signage-settings-label">音</span>
          <input type="range" min={0} max={100} step={5} defaultValue={s.volume} aria-label="音の大きさ"
            onPointerUp={(e) => { const v = Number((e.target as HTMLInputElement).value); if (v !== s.volume) patch({ volume: v }); }}
            onKeyUp={(e) => { const v = Number((e.target as HTMLInputElement).value); if (v !== s.volume) patch({ volume: v }); }} />
          <span className="signage-settings-label">レイアウト</span>
          <select value={s.orientation} onChange={(e) => patch({ orientation: e.target.value as 'landscape' | 'portrait' })} aria-label="レイアウト">
            <option value="landscape">横</option><option value="portrait">縦</option>
          </select>
          <span className="signage-settings-label">回転</span>
          <select value={s.rotation} onChange={(e) => patch({ rotation: Number(e.target.value) })} aria-label="回転">
            {[0, 90, 180, 270].map((r) => <option key={r} value={r}>{r}度</option>)}
          </select>
          {/* 切り替え方と画像の動き（画面ごと。第31.6.2節） */}
          <span className="signage-settings-label">切り替え</span>
          <select value={s.transition} onChange={(e) => patch({ transition: e.target.value as SignageTransition })} aria-label="切り替え方">
            {SIGNAGE_TRANSITIONS.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
          <span className="signage-settings-label">画像の動き</span>
          <span>
            <button type="button" role="switch" aria-checked={s.kenBurns} aria-label="画像の動き" className={s.kenBurns ? 'switch on' : 'switch'}
              onClick={() => patch({ kenBurns: !s.kenBurns })}><span /></button>
          </span>
        </div>
        {admin && (
          <div className="signage-settings-foot" onClick={(e) => e.stopPropagation()}>
            <button className="btn ghost small" onClick={() => void api.admin.removeSignageScreen(s.id).then(onChanged).catch((e) => onError(describeError(e, '切断できませんでした')))}>切断</button>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * 画面の流れ（並べ替え・秒数・外す・素材を足す・ほかの画面からコピー）。直したらすぐ保存する。
 * 上の切り替えで、いつもの流れと時間帯の流れ（3 つまで。第31.6.6節）を選ぶ。
 */
function FlowEditor({ screen, screens, assets, thumbs, defaultSeconds, onFiles, onError, onChanged }: {
  screen: SignageScreen; screens: SignageScreen[]; assets: SignageAssetView[]; thumbs: ReturnType<typeof useThumbs>;
  /** 拡張機能の設定の画像表示時間（秒）。行の秒数が決まっていなければ、この秒数で表示する */
  defaultSeconds: number;
  onFiles: (files: File[], band: string | null) => void; onError: (m: string) => void; onChanged: () => void;
}) {
  const [band, setBand] = useState<string | null>(null);
  const [flow, setFlow] = useState<{ version: number; entries: SignageEntry[]; bands: SignageBand[] } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // 素材の一覧から引いてきたとき、入る位置（何番目か）と、その位置に出す線の高さ
  const [dropLine, setDropLine] = useState<{ at: number; top: number } | null>(null);
  const reload = useCallback(() => {
    api.signage.flow(screen.id, band).then(setFlow).catch((e) => {
      // 開いていた時間帯がほかの人に削除されていたら、いつもの流れに戻る
      if (band) setBand(null);
      else onError(describeError(e, 'スケジュールを読めませんでした'));
    });
  }, [screen.id, band, onError]);
  useEffect(reload, [reload, screen.flowVersion]);
  const byId = new Map(assets.map((a) => [a.id, a]));
  useEffect(() => { for (const e of flow?.entries ?? []) thumbs.want(e.assetId); }, [flow, thumbs]);

  const save = (entries: SignageEntry[]) => {
    if (!flow) return;
    setFlow({ ...flow, entries });
    api.signage.saveFlow(screen.id, flow.version, entries, band).then((r) => { setFlow({ ...flow, version: r.version, entries }); onChanged(); })
      .catch((e) => { onError(describeError(e, 'スケジュールを直せませんでした')); reload(); });
  };
  /** 引いている位置から、入る場所（行と行の間）を決める。 */
  const dropPlace = (clientY: number): { at: number; top: number } => {
    const el = box.current!;
    const top0 = el.getBoundingClientRect().top;
    const rows = Array.from(el.querySelectorAll<HTMLElement>('.signage-entries > li'));
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!.getBoundingClientRect();
      if (clientY < r.top + r.height / 2) return { at: i, top: r.top - top0 - 3 };
    }
    const last = rows.at(-1)?.getBoundingClientRect();
    const list = el.querySelector('.signage-entries')?.getBoundingClientRect();
    return { at: rows.length, top: last ? last.bottom - top0 + 1 : (list ? list.top - top0 : 0) };
  };
  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    if (!e.dataTransfer.types.includes(ASSET_DRAG)) return;
    e.dataTransfer.dropEffect = 'copy';
    const p = dropPlace(e.clientY);
    if (p.at !== dropLine?.at || p.top !== dropLine?.top) setDropLine(p);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    const assetId = e.dataTransfer.getData(ASSET_DRAG);
    if (assetId && flow) {
      // 素材の一覧から引いてきた素材を、離した位置に足す（ナレーション付きの素材は、はじめから音あり。Q-233）
      const at = dropLine?.at ?? flow.entries.length;
      setDropLine(null);
      const entry: SignageEntry = { assetId, seconds: null, ...(byId.get(assetId)?.narration ? { sound: true } : {}) };
      save([...flow.entries.slice(0, at), entry, ...flow.entries.slice(at)]);
      return;
    }
    setDropLine(null);
    const files = Array.from(e.dataTransfer.files);
    if (files.length) onFiles(files, band);
  };
  const addBand = () => {
    // 空いている時間を探して足す（夕方から。重なれば次の候補）。時刻はあとで直せる
    const tries: Omit<SignageBand, 'id'>[] = [
      { start: '17:00', end: '22:00', days: 127 }, { start: '11:00', end: '14:00', days: 127 }, { start: '07:00', end: '10:00', days: 127 },
    ];
    void (async () => {
      for (const t of tries) {
        try {
          const r = await api.signage.addBand(screen.id, t);
          setBand(r.band.id);
          onChanged();
          return;
        } catch { /* 重なれば次の候補 */ }
      }
      onError('空いている時間帯が見つかりませんでした。いまの時間帯の時刻を直してから足してください');
    })();
  };
  const changeBand = (b: SignageBand, patch: Partial<Omit<SignageBand, 'id'>>) => {
    api.signage.updateBand(b.id, patch).then(() => { onChanged(); reload(); }).catch((e) => { onError(describeError(e, '時間帯を直せませんでした')); reload(); });
  };

  if (!flow) return null;
  const current = flow.bands.find((b) => b.id === band) ?? null;
  return (
    <div ref={box} className={`card signage-flow${dropLine ? ' drop-ready' : ''}`} onDragOver={onDragOver} onDrop={onDrop}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropLine(null); }}>
      {/* 素材を引いてきたときに、入る位置に出す線 */}
      {dropLine && <div className="signage-drop-line" style={{ top: dropLine.top }} aria-hidden="true" />}
      <div className="row"><strong className="grow">{screen.name} のスケジュール</strong>
        <select value="" onChange={(e) => {
          const from = e.target.value;
          if (from) void api.signage.flow(from).then((f) => save(f.entries));
        }} aria-label="ほかの画面のスケジュールをコピー">
          <option value="">ほかの画面からコピー</option>
          {screens.filter((s) => s.id !== screen.id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      </div>
      <div className="signage-bands" role="tablist" aria-label="スケジュール">
        <button role="tab" aria-selected={band === null} className={band === null ? 'on' : ''} onClick={() => setBand(null)}>いつものスケジュール</button>
        {flow.bands.map((b) => (
          <button key={b.id} role="tab" aria-selected={band === b.id} className={band === b.id ? 'on' : ''} onClick={() => setBand(b.id)}>{signageBandLabel(b)}</button>
        ))}
        {flow.bands.length < SIGNAGE_LIMITS.bands && <button className="add" onClick={addBand}>＋時間帯</button>}
      </div>
      {current && (
        <div className="row wrap signage-band-edit">
          <input type="time" defaultValue={current.start} key={`s-${current.id}-${current.start}`} aria-label="始め"
            onBlur={(e) => { if (e.target.value && e.target.value !== current.start) changeBand(current, { start: e.target.value }); }} />
          <span>〜</span>
          <input type="time" defaultValue={current.end} key={`e-${current.id}-${current.end}`} aria-label="終わり"
            onBlur={(e) => { if (e.target.value && e.target.value !== current.end) changeBand(current, { end: e.target.value }); }} />
          <span className="signage-days" role="group" aria-label="曜日">
            {SIGNAGE_WEEKDAYS.map((d) => (
              <button key={d.bit} className={current.days & d.bit ? 'on' : ''} aria-pressed={!!(current.days & d.bit)}
                onClick={() => { const days = current.days ^ d.bit; if (days) changeBand(current, { days }); }}>{d.label}</button>
            ))}
          </span>
          <button className="btn ghost small danger" onClick={() => {
            if (window.confirm(`時間帯「${signageBandLabel(current)}」と、そのスケジュールを削除しますか。素材は残ります`)) {
              api.signage.deleteBand(current.id).then(() => { setBand(null); onChanged(); }).catch((e) => onError(describeError(e, '削除できませんでした')));
            }
          }}>削除</button>
        </div>
      )}
      {current && flow.entries.length === 0 && <p className="small muted">この時間帯のスケジュールが空の間は、いつものスケジュールを表示します。</p>}
      {/* 左のつまみをつかんで動かす（個人設定のメニューの並びと同じ。第31.6節）。同じ素材を何度も並べられるため、行は位置で見分ける */}
      <SortableList className="signage-entries" items={flow.entries.map((e, i) => ({ e, i }))} keyOf={(x) => `${x.e.assetId}-${x.i}`}
        nameOf={(x) => byId.get(x.e.assetId)?.name ?? '素材'} onMove={(next) => save(next.map((x) => x.e))}
        render={({ e, i }) => {
          const a = byId.get(e.assetId);
          return (
            <>
              <span className={`signage-thumb${e.paused ? ' paused' : ''}`}>{thumbs.urls[e.assetId] ? <img src={thumbs.urls[e.assetId]} alt="" /> : null}</span>
              <span className={`grow${e.paused ? ' paused' : ''}`}>{a?.name ?? ''}</span>
              {/* 秒数・止める・削除はひとまとまり（幅が足りなければ次の行へ回る） */}
              <span className="signage-row-controls">
              {/* 動画の音（既定は音なし。押すとすぐ保存する。大きさは画面の「音」に合わせる。第31.9.1節） */}
              {a?.kind === 'video' && (
                <button type="button" className="btn ghost small" aria-pressed={!!e.sound}
                  aria-label={`${a.name}の音を${e.sound ? '消す' : '出す'}`}
                  onClick={() => save(flow.entries.map((x, j) => (j === i ? { assetId: x.assetId, seconds: x.seconds, ...(x.paused ? { paused: true } : {}), ...(x.sound ? {} : { sound: true }) } : x)))}>
                  {e.sound ? '音あり' : '音なし'}
                </button>
              )}
              {a?.kind === 'video'
                // 動画の長さは変えられないが、画像の秒数と同じ枠と単位（秒）で見せる（読むだけ）
                ? <input className="num-input" type="text" readOnly tabIndex={-1} aria-label="動画の長さ（秒。変えられません）"
                  title={a.durationMs ? `動画の長さ ${fmtDuration(a.durationMs)}（変えられません）` : '動画の長さ（変えられません）'}
                  value={a.durationMs ? Math.round(a.durationMs / 1000) : ''} />
                // 行の秒数が決まっていなければ、拡張機能の設定の画像表示時間を出す（その秒数で表示する。設定を変えればそれに合わせる）。
                // 同じ秒数にしたら、決まっていない（設定に合わせる）に戻す
                : <input key={`${e.seconds ?? 'd'}-${defaultSeconds}`} className="num-input" type="number" min={SIGNAGE_LIMITS.minSeconds} max={SIGNAGE_LIMITS.maxSeconds} aria-label="表示時間（秒）"
                  title={e.seconds === null ? `拡張機能の設定の画像表示時間（${defaultSeconds} 秒）` : undefined}
                  defaultValue={e.seconds ?? defaultSeconds} onBlur={(ev) => {
                    const n = ev.target.value === '' ? null : Number(ev.target.value);
                    const v = n === null || n === defaultSeconds ? null : n;
                    if (v !== e.seconds) save(flow.entries.map((x, j) => (j === i ? { ...x, seconds: v } : x)));
                  }} />}
              {/* 止める・再開する（行は流れに残す。拡張機能と同じスライドのスイッチ。押すとすぐ保存する） */}
              <button type="button" role="switch" aria-checked={!e.paused} aria-label={`${a?.name ?? '素材'}を${e.paused ? '再開する' : '止める'}`}
                title={e.paused ? '停止' : '再開'} className={e.paused ? 'switch' : 'switch on'}
                onClick={() => save(flow.entries.map((x, j) => (j === i ? { assetId: x.assetId, seconds: x.seconds, ...(x.paused ? {} : { paused: true }), ...(x.sound ? { sound: true } : {}) } : x)))}><span /></button>
              <button className="btn ghost small danger" onClick={() => save(flow.entries.filter((_, j) => j !== i))} aria-label="スケジュールから削除する">削除</button>
              </span>
            </>
          );
        }} />
      <div className="row wrap">
        {/* ナレーション付きの素材は、はじめから音ありで足す（第32.18.6節 段 3、Q-233） */}
        <select value="" onChange={(e) => { const id = e.target.value; if (id) save([...flow.entries, { assetId: id, seconds: null, ...(byId.get(id)?.narration ? { sound: true } : {}) }]); }} aria-label="素材を足す">
          <option value="">素材を追加</option>
          {assets.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <button className="btn ghost small" onClick={() => file.current?.click()}>ファイルを選ぶ</button>
        <input ref={file} type="file" multiple hidden accept="image/jpeg,image/png,video/mp4,.html,.htm,.zip,.css,.js,.svg,.gif,.webp,.woff,.woff2,.ttf,.otf,.pptx,.ppsx,.ppt"
          onChange={(e) => { const fs = Array.from(e.target.files ?? []); e.target.value = ''; if (fs.length) onFiles(fs, band); }} />
      </div>
    </div>
  );
}

/** 素材の縮小画像の上に、字が出る所を示す小さな板（画面に出るときと同じ計算。第31.19.2節）。 */
function TextPlaceMark({ asset, color }: { asset: SignageAssetView; color: string }) {
  // 縮小画像の枠は 16:9。その中で画像が占める所に、画像と同じ向きの画面で出すときの範囲を重ねる
  const frame = { width: 160, height: 90 };
  const scale = Math.min(frame.width / Math.max(1, asset.width), frame.height / Math.max(1, asset.height));
  const shown = { width: asset.width * scale, height: asset.height * scale };
  const b = signageTextBox(asset.textPlace, asset, shown);
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  return (
    <span className="signage-place-mark" aria-hidden="true" style={{
      left: pct((frame.width - shown.width) / 2 + b.left, frame.width), top: pct((frame.height - shown.height) / 2 + b.top, frame.height),
      width: pct(b.width, frame.width), height: pct(b.height, frame.height), background: color, color: textColorOn(color),
    }}>12番</span>
  );
}

/** 会社の素材の一覧と、使っている容量。 */
function AssetList({ assets, screens, usage, sounds, thumbs, admin, color, onFiles, onChanged, onError, onMakeImage }: {
  /** 管理者か（呼び出しの背景を変えられる）と、字の板の色 */ admin: boolean; color: string;
  assets: SignageAssetView[]; screens: SignageScreen[]; usage: { bytes: number; limit: number }; sounds: SignageSound[]; thumbs: ReturnType<typeof useThumbs>;
  onFiles: (files: File[]) => void; onChanged: () => void; onError: (m: string) => void; onMakeImage: (() => void) | undefined;
}) {
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => { for (const a of assets) thumbs.want(a.id); }, [assets, thumbs]);
  const names = (ids: string[]) => ids.map((id) => screens.find((s) => s.id === id)?.name).filter(Boolean).join('・');
  return (
    <div className="card signage-assets" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const fs = Array.from(e.dataTransfer.files); if (fs.length) onFiles(fs); }}>
      <div className="row"><strong className="grow">素材</strong>
        <span className="small muted">{fmtBytes(usage.bytes)} / {fmtBytes(usage.limit)}</span>
        {onMakeImage && <button className="btn ghost small" onClick={onMakeImage}>AI で作る</button>}
        <button className="btn ghost small" onClick={() => file.current?.click()}>ファイルを選ぶ</button>
        <input ref={file} type="file" multiple hidden accept="image/jpeg,image/png,video/mp4,.html,.htm,.zip,.css,.js,.svg,.gif,.webp,.woff,.woff2,.ttf,.otf,.pptx,.ppsx,.ppt"
          onChange={(e) => { const fs = Array.from(e.target.files ?? []); e.target.value = ''; if (fs.length) onFiles(fs); }} />
      </div>
      <div className="signage-asset-grid">
        {assets.map((a) => (
          // スケジュールへ引いて足せる（離した位置に入る。第31.9.4節）
          <div key={a.id} className="signage-asset" draggable
            onDragStart={(e) => { e.dataTransfer.setData(ASSET_DRAG, a.id); e.dataTransfer.setData('text/plain', a.name); e.dataTransfer.effectAllowed = 'copy'; }}>
            {/* 動画は一覧のまま再生して確かめる（押すまで読み込まない。縮小画像を表紙にする） */}
            <span className="signage-thumb large">
              {a.kind === 'video'
                ? <video src={api.signage.contentUrl(a.id)} poster={thumbs.urls[a.id]} controls preload="none" playsInline aria-label={`${a.name}を再生`} />
                : thumbs.urls[a.id] ? <img src={thumbs.urls[a.id]} alt="" /> : null}
              {a.kind === 'image' && (a.isInterrupt || a.isCallBack) && <TextPlaceMark asset={a} color={color} />}
            </span>
            <input className="signage-asset-name" defaultValue={a.name} maxLength={60} aria-label="素材の名前" draggable={false}
              onDragStart={(e) => { e.preventDefault(); e.stopPropagation(); }}
              onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== a.name) void api.signage.renameAsset(a.id, v).then(onChanged).catch((er) => onError(describeError(er, '直せませんでした'))); }} />
            <span className="small muted">{a.kind === 'video' ? `動画 ${a.durationMs ? fmtDuration(a.durationMs) : ''}` : a.kind === 'html' ? 'HTML' : '画像'}・{fmtBytes(a.bytes)}{a.screens.length ? `・${names(a.screens)}` : ''}{a.aiMade ? '・AI で作った' : ''}</span>
            {a.kind !== 'video' && (
              <label className="check small"><input type="checkbox" checked={a.isInterrupt}
                onChange={(e) => void api.signage.setAssetInterrupt(a.id, { isInterrupt: e.target.checked }).then(onChanged).catch((er) => onError(describeError(er, '変えられませんでした')))} /> 割り込みに使う</label>
            )}
            {a.kind === 'image' && admin && (
              <label className="check small"><input type="checkbox" checked={a.isCallBack}
                onChange={(e) => void api.signage.setAssetInterrupt(a.id, { isCallBack: e.target.checked }).then(onChanged).catch((er) => onError(describeError(er, '変えられませんでした')))} /> 呼び出しの背景に使う</label>
            )}
            {a.kind === 'image' && (a.isInterrupt || a.isCallBack) && (
              <select className="small" value={a.textPlace ?? 'bottom'} aria-label="字の置き場所" disabled={a.isCallBack && !admin}
                onChange={(e) => void api.signage.setAssetInterrupt(a.id, { textPlace: e.target.value as SignageTextPlace }).then(onChanged).catch((er) => onError(describeError(er, '変えられませんでした')))}>
                {signageTextPlaces(a.width, a.height).map((p) => <option key={p} value={p}>字: {SIGNAGE_TEXT_PLACES[p]}</option>)}
              </select>
            )}
            {a.isInterrupt && (
              <select className="small" value={a.jingle ?? ''} aria-label="割り込みの音"
                onChange={(e) => void api.signage.setAssetInterrupt(a.id, { jingle: e.target.value || null }).then(onChanged).catch((er) => onError(describeError(er, '変えられませんでした')))}>
                <option value="">音: 会社の既定</option>
                {SIGNAGE_JINGLES.map((j) => <option key={j.id} value={j.id}>音: {j.label}</option>)}
                {sounds.map((x) => <option key={x.id} value={x.id}>音: {x.name}</option>)}
              </select>
            )}
            <button className="btn ghost small danger" onClick={() => void api.signage.deleteAsset(a.id).then(onChanged).catch((e) => onError(describeError(e, '削除できませんでした')))}>削除</button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 最近 24 時間の割り込み（時刻・出す先・出どころ・状態。文は 24 時間の間だけ）と「消す」「すべて消す」。 */
function RecentInterrupts({ recent, screens, assets, onChanged, onError }: {
  recent: SignageInterruptView[]; screens: SignageScreen[]; assets: SignageAssetView[]; onChanged: () => void; onError: (m: string) => void;
}) {
  if (!recent.length) return null;
  const name = (id: string) => screens.find((s) => s.id === id)?.name ?? '';
  const STATE: Record<string, string> = { waiting: '待ち', showing: '表示中', done: '済み', cleared: '消した', expired: '表示できなかった' };
  const ORIGIN: Record<string, string> = { staff: 'スタッフ', secretary: '秘書', hook: '受け口', app: '外部のアプリ' };
  const active = recent.some((i) => i.targets.some((t) => t.state === 'waiting' || t.state === 'showing'));
  return (
    <div className="card signage-recent">
      <div className="row"><strong className="grow">最近の割り込み</strong>
        {active && <button className="btn ghost small" onClick={() => void api.signage.clearAll().then(onChanged).catch((e) => onError(describeError(e, '消せませんでした')))}>すべて消す</button>}
      </div>
      <table className="table small">
        <tbody>
          {recent.slice(0, 30).map((i) => (
            <tr key={i.id}>
              <td className="nowrap">{new Date(i.createdAt).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}</td>
              <td>{i.text ?? (i.assetId ? assets.find((a) => a.id === i.assetId)?.name ?? '' : '')}</td>
              <td className="nowrap">{i.origin === 'app' && i.appName ? `外部のアプリ（${i.appName}）` : ORIGIN[i.origin] ?? ''}</td>
              <td>{i.targets.map((t) => `${name(t.screenId)} ${STATE[t.state] ?? ''}`).join('・')}</td>
              <td>{i.targets.some((t) => t.state === 'waiting' || t.state === 'showing')
                && <button className="btn ghost small" onClick={() => void api.signage.clearInterrupt(i.id).then(onChanged).catch((e) => onError(describeError(e, '消せませんでした')))}>消す</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
