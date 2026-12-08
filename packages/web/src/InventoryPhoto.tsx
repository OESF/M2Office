/**
 * @file 在庫の品目の画像（仕様書 第29.6.4節）。画像を出し、入れ替える・外す。パソコンとスマホで同じ部品を使う。
 *
 * 画像は送る前にブラウザーで縮める（長辺 1600 の JPEG と、一覧に出す長辺 240 の縮小）。スマホの写真をそのまま送らない。
 * パソコンは、ファイルを選ぶ・画像を落とす・貼り付ける。スマホは、撮る（カメラ）か写真を選ぶ。
 */

import { useEffect, useRef, useState } from 'react';
import type { InventoryItem } from '@m2office/shared';
import { api, describeError } from './api.js';

/** 画像と縮小の長辺（ピクセル）と、縮めたあとの上限（バイト）。サーバーの上限（2 MB・100 KB）に合わせる。 */
const IMAGE_SIDE = 1600;
const THUMB_SIDE = 240;
const IMAGE_MAX = 2 * 1024 * 1024;
const THUMB_MAX = 100 * 1024;

/** 画像を長辺 `side` の JPEG にする。大きければ質を下げて作り直す。 */
async function toJpeg(bitmap: ImageBitmap, side: number, max: number): Promise<Blob> {
  const s = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * s));
  canvas.height = Math.max(1, Math.round(bitmap.height * s));
  const g = canvas.getContext('2d');
  if (!g) throw new Error('canvas');
  // 透明な PNG は白地にする（JPEG に透明は無い）
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  for (const q of [0.85, 0.7, 0.55, 0.4]) {
    const b = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', q));
    if (b && b.size <= max) return b;
  }
  throw new Error('too-large');
}

/**
 * 選んだ画像を、送る形（画像と一覧の縮小）に縮める。
 *
 * @returns 画像として読めなければ理由
 */
export async function itemImageBlobs(file: Blob): Promise<{ image: Blob; thumb: Blob } | { error: string }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return { error: '画像を読めませんでした' };
  }
  try {
    return { image: await toJpeg(bitmap, IMAGE_SIDE, IMAGE_MAX), thumb: await toJpeg(bitmap, THUMB_SIDE, THUMB_MAX) };
  } catch {
    return { error: '画像を縮められませんでした' };
  } finally {
    bitmap.close();
  }
}

/**
 * 品目の画像の欄。画像があれば出し、入れ替える・外すを添える。無ければ入れる口だけを出す。
 *
 * @param mobile スマホの画面か（「撮る」と「写真を選ぶ」を出す。パソコンは選ぶ・落とす・貼り付ける）
 * @param onChanged 画像を入れた・外したあとに、新しい品目を渡す
 */
export function InventoryPhoto({ item, mobile = false, onChanged }: {
  item: Pick<InventoryItem, 'id' | 'name' | 'photoFileId'>; mobile?: boolean; onChanged: (item: InventoryItem) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const url = api.inventory.photoUrl(item);

  const put = async (file: Blob | null | undefined) => {
    if (!file || busy) return;
    if (!file.type.startsWith('image/')) { setError('画像のファイルを選んでください'); return; }
    setBusy(true);
    setError(null);
    try {
      const b = await itemImageBlobs(file);
      if ('error' in b) { setError(b.error); return; }
      onChanged((await api.inventory.setPhoto(item.id, b.image, b.thumb)).item);
    } catch (e) {
      setError(describeError(e, '画像を入れられませんでした'));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      onChanged((await api.inventory.removePhoto(item.id)).item);
      setError(null);
    } catch (e) {
      setError(describeError(e, '画像を外せませんでした'));
    } finally {
      setBusy(false);
    }
  };

  // 画像の欄にいるあいだの貼り付け（パソコン）。ほかの入力欄への貼り付けは邪魔しない
  useEffect(() => {
    if (mobile) return;
    const onPaste = (e: ClipboardEvent) => {
      if (!box.current?.contains(document.activeElement)) return;
      const f = Array.from(e.clipboardData?.files ?? []).find((x) => x.type.startsWith('image/'));
      if (f) { e.preventDefault(); void put(f); }
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  });

  const inputs = (
    <>
      <input ref={picker} type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" hidden
        onChange={(e) => { void put(e.target.files?.[0]); e.target.value = ''; }} />
      {mobile && (
        <input ref={camera} type="file" accept="image/*" capture="environment" hidden
          onChange={(e) => { void put(e.target.files?.[0]); e.target.value = ''; }} />
      )}
    </>
  );
  const buttons = mobile ? (
    <div className="row small">
      <button className="m-secondary" disabled={busy} onClick={() => camera.current?.click()}>撮る</button>
      <button className="m-secondary" disabled={busy} onClick={() => picker.current?.click()}>写真を選ぶ</button>
      {url && <button className="m-secondary" disabled={busy} onClick={() => void remove()}>画像を外す</button>}
    </div>
  ) : (
    <div className="row small">
      <button className="btn ghost small" disabled={busy} onClick={() => picker.current?.click()}>{url ? '画像を替える' : '画像を選ぶ'}</button>
      {url && <button className="link small" disabled={busy} onClick={() => void remove()}>画像を外す</button>}
    </div>
  );

  return (
    <div ref={box} tabIndex={-1} className={`inv-photo${over ? ' over' : ''}${url ? '' : ' empty'}`}
      onDragOver={(e) => { if (!mobile) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { if (mobile) return; e.preventDefault(); setOver(false); void put(e.dataTransfer.files?.[0]); }}>
      {inputs}
      {url
        ? <a href={url.replace('&size=s', '')} target="_blank" rel="noreferrer"><img src={url} alt={item.name} /></a>
        : !mobile && <div className="inv-photo-drop muted small" onClick={() => picker.current?.click()}>画像を落とすか貼り付け</div>}
      {buttons}
      {busy && <p className="small muted" role="status">画像を入れています…</p>}
      {error && <p className="error small">{error}</p>}
    </div>
  );
}
