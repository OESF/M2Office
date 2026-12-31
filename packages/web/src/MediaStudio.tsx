/**
 * @file 画像と動画の作成の画面（仕様書 第64.15節）。作ったものの一覧と作る欄／1 つの絵か動画・字と台本の直し・会話で直す・本格的に仕上げる・サイネージに送る・書き出し・版・削除。
 *
 * 字は M2Office が組む。画面は API を経由するだけで、絵も API から読む。説明文は常に出さない（原則 u11）。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MEDIA_LIMITS, MEDIA_MOVIE, MEDIA_SECONDS, MEDIA_SIDES, MEDIA_TEXT_LABELS,
  type MediaKind, type MediaScreen, type MediaSeconds, type MediaSide, type MediaText, type MediaVersion, type MediaWork, type MediaWorkDetail,
} from '@m2office/shared';
import { api, describeError, saveBlob, type MediaUsage as Usage } from './api.js';
import { BackButton } from './back-button.js';
import { Busy } from './components.js';
import { ScriptEditor, VideoBox } from './MediaVideo.js';
import { canPolish } from './media-solid-support.js';
import { PAGE_SIZE, Pager } from './Pager.js';
import { useBriefNote } from './save.js';

type Note = { kind: 'ok' | 'error'; text: string } | null;
type Photo = { id: string; name: string };
const SIDES = Object.keys(MEDIA_SIDES) as MediaSide[];
const timeLabel = (iso: string) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

function NoteText({ note: given }: { note: Note }) {
  const note = useBriefNote(given);
  return note ? <span className={`prd-note is-${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</span> : null;
}

/** 写真を選ぶボタン。 */
function PhotoButton({ photo, onPhoto, disabled }: { photo: Photo | null; onPhoto: (p: Photo | null) => void; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setError(null);
    try {
      onPhoto(await api.uploadFile(f));
    } catch (e) {
      setError(describeError(e, '写真を上げられませんでした'));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  if (photo) return <span className="prd-photo small">{photo.name} <button className="link small" disabled={disabled} onClick={() => onPhoto(null)}>外す</button></span>;
  return (
    <>
      <input ref={input} type="file" accept="image/png,image/jpeg" hidden onChange={(e) => void pick(e.target.files?.[0])} />
      <button className="btn ghost small" disabled={disabled || busy} onClick={() => input.current?.click()}>{busy ? '読んでいます…' : '写真を使う'}</button>
      {error && <span className="error small">{error}</span>}
    </>
  );
}

/** 画像と動画の作成の画面（一覧か 1 つ）。 */
export function MediaStudio({ workId, onOpen, changeKey }: {
  workId: string | null;
  onOpen: (workId: string | null) => void;
  /** 秘書が作る・直すたびに変わる値。変わったら読み直す。 */
  changeKey: string;
}) {
  return workId ? <WorkView key={workId} id={workId} onBack={() => onOpen(null)} changeKey={changeKey} /> : <WorkList onOpen={onOpen} changeKey={changeKey} />;
}

/** 一覧と、作る欄。 */
function WorkList({ onOpen, changeKey }: { onOpen: (id: string) => void; changeKey: string }) {
  const [data, setData] = useState<{ items: (MediaWork & { version: MediaVersion | null })[]; total: number; usage: Usage; noVideo: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const load = useCallback(() => {
    api.media.list(page * PAGE_SIZE).then((r) => {
      setData(r);
      setError(null);
      const last = Math.max(0, Math.ceil(r.total / PAGE_SIZE) - 1);
      if (page > last) setPage(last);
    }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [page]);
  useEffect(load, [load, changeKey]);

  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">読み込み中…</p>;
  return (
    <div className="prd">
      <CreateBox usage={data.usage} noVideo={!!data.noVideo} onCreated={onOpen} />
      <Pager page={page} total={data.total} onPage={setPage} />
      <ul className="prd-grid mds-grid">
        {data.items.map((w) => (
          <li key={w.id}>
            <button className="prd-tile card" onClick={() => onOpen(w.id)}>
              {w.version?.video && w.version.video.state !== 'ready' ? <span className="mds-tile-wait small">{w.version.video.state === 'failed' ? '作れませんでした' : '作っています…'}</span>
                : w.version?.sides[0] && <img src={api.media.imageUrl(w.id, w.version.id, w.version.sides[0], { small: true })} alt="" loading="lazy" />}
              <span className="prd-tile-title">{w.title}</span>
              {w.version?.video && <span className="badge">動画 {w.version.video.script.seconds} 秒</span>}
              <span className="small muted">{timeLabel(w.updatedAt)}{w.createdByName ? `・${w.createdByName}` : ''}</span>
              {w.sent.length > 0 && <span className="small">{w.sent.map((x) => x.screenName).join('・')}</span>}
            </button>
          </li>
        ))}
      </ul>
      {data.items.length > 10 && <Pager page={page} total={data.total} onPage={setPage} />}
    </div>
  );
}

/** 作る欄（頼みの文・画像か動画か・向き・写真）。写真を使わないときだけ、AI の絵の費用の目安を出す。 */
function CreateBox({ usage, noVideo, onCreated }: { usage: Usage; noVideo: boolean; onCreated: (id: string) => void }) {
  const [request, setRequest] = useState('');
  const [side, setSide] = useState<MediaSide | 'both' | ''>('');
  const [kind, setKind] = useState<MediaKind | ''>('');
  const [seconds, setSeconds] = useState<MediaSeconds | ''>('');
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const max = kind === 'image' ? 1 : MEDIA_LIMITS.photosMax;
  const plan = MEDIA_SECONDS[seconds || 30];
  const film = kind === 'video' && usage.videoUsed < usage.videoLimit;
  // 動画の費用は、絵と AI の動画を上限まで使ったときの額
  const jpy = kind === 'video' ? usage.imageJpy * plan.pictures + (film ? Math.ceil(usage.videoJpy * Math.min(MEDIA_MOVIE.total, plan.movies * MEDIA_MOVIE.max)) : 0) : usage.imageJpy;
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.media.create({ request: request.trim(), ...(side ? { sides: side === 'both' ? SIDES : [side] } : {}), ...(photos.length ? { photoFileIds: photos.slice(0, max).map((p) => p.id) } : {}),
        ...(kind ? { kind } : {}), ...(kind === 'video' && seconds ? { seconds } : {}),
      });
      onCreated(r.work.id);
    } catch (e) {
      setError(describeError(e, '作れませんでした'));
      setBusy(false);
    }
  };
  return (
    <div className="prd-create card">
      <textarea value={request} rows={2} maxLength={MEDIA_LIMITS.requestMax} disabled={busy} aria-label="作りたい画像か動画"
        placeholder="例: 焼きたてメロンパンの画像。1 個 380 円、毎朝 10 時に焼き上がり" onChange={(e) => setRequest(e.target.value)} />
      <div className="row wrap">
        <select value={kind} disabled={busy} aria-label="画像か動画か" onChange={(e) => setKind(e.target.value as MediaKind | '')}>
          <option value="">おまかせ</option>
          <option value="image">画像</option>
          <option value="video" disabled={noVideo}>{noVideo ? '動画（このサーバーでは作れません）' : '動画'}</option>
        </select>
        {kind === 'video' && (
          <select value={seconds} disabled={busy} aria-label="動画の長さ" onChange={(e) => setSeconds((Number(e.target.value) || '') as MediaSeconds | '')}>
            <option value="">長さはおまかせ</option>
            {Object.keys(MEDIA_SECONDS).map((s) => <option key={s} value={s}>{s} 秒</option>)}
          </select>
        )}
        <select value={side} disabled={busy} aria-label="向き" onChange={(e) => setSide(e.target.value as MediaSide | 'both' | '')}>
          <option value="">画面の向きに合わせる</option>
          {SIDES.map((s) => <option key={s} value={s}>{MEDIA_SIDES[s].label}</option>)}
          <option value="both">横と縦</option>
        </select>
        {photos.slice(0, max).map((p) => <PhotoButton key={p.id} photo={p} onPhoto={() => setPhotos(photos.filter((x) => x.id !== p.id))} disabled={busy} />)}
        {photos.length < max && <PhotoButton photo={null} onPhoto={(p) => { if (p) setPhotos([...photos, p]); }} disabled={busy} />}
        {!photos.length && <span className="small muted">約 {jpy} 円{kind === 'video' ? 'まで' : ''}・今月 {usage.used}/{usage.limit} 枚{kind === 'video' ? `・AI の動画 ${usage.videoUsed}/${usage.videoLimit} 秒` : ''}</span>}
        <button className="btn small" disabled={busy || !request.trim()} onClick={() => void create()}>{busy ? <Busy>作っています…</Busy> : '作る'}</button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** 作ったもの 1 つ。左に絵、右に中身、下に直す欄。 */
function WorkView({ id, onBack, changeKey }: { id: string; onBack: () => void; changeKey: string }) {
  const [data, setData] = useState<(MediaWorkDetail & { screens: MediaScreen[] | null; usage: Usage; tracks: { id: string; name: string }[]; admin: boolean }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [side, setSide] = useState<MediaSide>('landscape');
  const [sending, setSending] = useState(false);
  const [seek, setSeek] = useState<{ at: number } | null>(null);
  const [able, setAble] = useState(false);
  const stop = useRef<AbortController | null>(null);
  const load = useCallback(() => api.media.get(id).then((r) => { setData(r); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした'))), [id]);
  useEffect(() => { void load(); }, [load, changeKey]);
  const current = data?.versions.find((x) => x.id === data.work.currentVersionId);
  const making = current?.video?.state === 'waiting' || current?.video?.state === 'making';
  // 作っている間は、進み具合を読み直す
  useEffect(() => {
    if (!making) return undefined;
    const timer = setInterval(() => { void load(); }, 3000);
    return () => clearInterval(timer);
  }, [making, load]);
  const solid = current?.video?.state === 'ready' && !current.video.polished && current.video.script.scenes.some((s) => s.solid);
  useEffect(() => { if (solid) void canPolish().then(setAble); }, [solid]);
  // 画面を離れたら、描くのをやめる
  useEffect(() => () => stop.current?.abort(), []);

  /** 操作して読み直す。うまくいったら true。 */
  const act = async (doing: string, f: () => Promise<unknown>, failed: string, done?: string): Promise<boolean> => {
    setBusy(doing);
    setNote(null);
    try {
      await f();
      if (done) setNote({ kind: 'ok', text: done });
      await load();
      return true;
    } catch (e) {
      setNote({ kind: 'error', text: describeError(e, failed) });
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (error) return <div className="prd"><BackButton label="一覧" onClick={onBack} /><p className="error">{error}</p></div>;
  if (!data) return <p className="muted">読み込み中…</p>;
  const { work: w, versions, screens, usage } = data;
  const v = versions.find((x) => x.id === w.currentVersionId) ?? versions[0]!;
  const shown = v.sides.includes(side) ? side : v.sides[0]!;
  const url = api.media.imageUrl(w.id, v.id, shown);
  const off = !!busy;
  /** 立体の文字をこのパソコンで描いて、組み直しを頼む。 */
  const polish = () => act('立体の文字を描いています…', async () => {
    const { renderSolids } = await import('./media-solid.js');
    const control = new AbortController();
    stop.current = control;
    const clips: Partial<Record<MediaSide, Record<string, string>>> = {};
    let shownAt = -1;
    const { works } = await api.media.solid(w.id, v.id);
    for (const [n, one] of works.entries()) {
      const got: Record<string, string> = {};
      await renderSolids(one, async (index, mp4) => {
        got[index] = (await api.media.sendSolid(w.id, v.id, one.side, index, mp4)).partId;
      }, (k) => { const p = Math.floor(((n + k) / works.length) * 100); if (p !== shownAt) { shownAt = p; setBusy(`立体の文字を描いています… ${p}%`); } }, control.signal);
      clips[one.side] = got;
    }
    await api.media.polish(w.id, v.id, clips);
  }, '仕上げられませんでした');

  const revise = <ReviseBox usage={usage} video={!!v.video} disabled={off || making} onRevise={(instruction, photo) => act('直しています…', () => api.media.revise(w.id, instruction, photo?.id), '直せませんでした')} />;

  return (
    <div className="prd prd-detail">
      <BackButton label="一覧" onClick={onBack} />
      <div className="row wrap prd-head">
        <Title key={w.title} title={w.title} disabled={off} onSave={(t) => void act('保存しています…', () => api.media.rename(w.id, t), '直せませんでした')} />
        <NoteText note={note} />
        <span className="row wrap mds-actions">
          {screens && <button className="btn small" disabled={off} aria-expanded={sending} onClick={() => setSending(!sending)}>サイネージに送る</button>}
          {solid && able && <button className="btn small" disabled={off} onClick={() => void polish()}>本格的に仕上げる</button>}
          {v.video ? v.video.state === 'ready' && <a className="btn ghost small" href={`${url}?download=1`} download>MP4 で書き出す</a> : (['jpeg', 'png'] as const).map((form) => (
            <button key={form} className="btn ghost small" disabled={off} onClick={() => void act('書き出しています…', () => saveAs(url, `${w.title}_${MEDIA_SIDES[shown].label}`, form), '書き出せませんでした')}>{form.toUpperCase()} で書き出す</button>
          ))}
          <button className="btn ghost small danger" disabled={off} onClick={() => {
            if (window.confirm(`「${w.title}」を削除しますか。${w.sent.length ? 'サイネージに送ったものは、素材とスケジュールに残ります' : ''}`)) {
              void api.media.remove(w.id).then(onBack).catch((e) => setNote({ kind: 'error', text: describeError(e, '削除できませんでした') }));
            }
          }}>削除</button>
        </span>
      </div>
      {sending && screens && (
        <SendBox key={v.id} screens={screens} work={w} versionId={v.id} disabled={off} onCancel={() => setSending(false)}
          onSend={async (screenIds, replace) => {
            let text = '';
            const ok = await act('送っています…', async () => {
              const r = await api.media.send(w.id, { screenIds, replace });
              text = [r.later ? `できあがったら ${r.screens.join('・')} に送ります` : r.screens.length ? `${r.screens.join('・')} に送りました` : '素材に登録しました', ...r.problems].join('。');
            }, '送れませんでした');
            if (ok) { setSending(false); setNote({ kind: 'ok', text }); }
          }} />
      )}
      <div className="prd-main mds-main">
        <div>
          {v.sides.length > 1 && (
            <div className="seg small-seg" role="group" aria-label="向き">
              {v.sides.map((s) => <button key={s} className={s === shown ? 'on' : ''} aria-pressed={s === shown} onClick={() => setSide(s)}>{MEDIA_SIDES[s].label}</button>)}
            </div>
          )}
          {v.video
            ? <VideoBox key={v.id} video={v.video} url={url} poster={api.media.imageUrl(w.id, v.id, shown, { small: true })} side={shown} seek={seek} disabled={off} onRetry={() => void act('頼んでいます…', () => api.media.editScript(w.id, {}), '作り直せませんでした')} />
            : <div className={`mds-picture is-${shown}`}><img src={url} alt={w.title} /></div>}
          {busy && <p className="mds-busy"><Busy>{busy}</Busy></p>}
          {/* 動画の台本は長いので、直す欄は動画のすぐ下に置く */}
          {v.video && revise}
        </div>
        <div className="prd-side">
          {v.video ? <ScriptEditor key={`${v.id}:${v.video.state}`} video={v.video} tracks={data.tracks} disabled={off || making} onSeek={(at) => setSeek({ at })} onSave={(patch) => void act('頼んでいます…', () => api.media.editScript(w.id, patch), '直せませんでした')} />
            : <TextEditor key={v.id} text={v.text} disabled={off} onSave={(t) => void act('直しています…', () => api.media.editText(w.id, t), '直せませんでした')} />}
          {v.notes.length > 0 && <ul className="prd-checks">{v.notes.map((n) => <li key={n} className="small">{n}</li>)}</ul>}
          <p className="small muted mds-made">
            {v.art === 'ai' ? (v.video?.script.scenes.some((x) => x.kind === 'movie') ? 'AI の絵と動画' : 'AI の絵') : v.art === 'photo' ? '写真' : '会社の色の地'}{v.video?.polished ? '・立体の文字は本格版' : ''}{v.costJpy > 0 ? `・${Math.ceil(v.costJpy)} 円` : ''}
            {w.sent.map((x) => <span key={x.screenId}><br />{x.screenName}（{timeLabel(x.at)}{x.versionId !== v.id ? '・前の版' : ''}）</span>)}
          </p>
        </div>
      </div>
      {!v.video && revise}
      {versions.length > 1 && (
        <details className="prd-versions">
          <summary>版（{versions.length}）</summary>
          <ul>
            {versions.map((x) => (
              <li key={x.id}>
                {!x.video || x.video.state === 'ready' ? <img src={api.media.imageUrl(w.id, x.id, x.sides[0]!, { small: true })} alt="" loading="lazy" /> : <span className="mds-tile-wait small">{x.video.state === 'failed' ? '作れませんでした' : '作っています…'}</span>}
                <span className="small">{x.no}. {x.instruction || 'はじめの版'}<br /><span className="muted">{timeLabel(x.createdAt)}</span></span>
                {x.id === v.id ? <span className="badge">いまの版</span>
                  : <button className="btn ghost small" disabled={off} onClick={() => void act('戻しています…', () => api.media.restore(w.id, x.id), '戻せませんでした')}>この版に戻す</button>}
              </li>
            ))}
          </ul>
        </details>
      )}
      <span className="small muted">{w.createdByName ? `${w.createdByName}・` : ''}{timeLabel(w.createdAt)}</span>
    </div>
  );
}

/** 画像を保存する。JPEG は、このブラウザーで作り直す。 */
async function saveAs(url: string, title: string, form: 'jpeg' | 'png'): Promise<void> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error('画像を読めませんでした');
  const png = await res.blob();
  const name = title.replace(/[\\/:*?"<>|\s]+/g, '_');
  if (form === 'png') { saveBlob(png, `${name}.png`); return; }
  const image = await createImageBitmap(png);
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  image.close();
  const jpeg = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
  if (!jpeg) throw new Error('JPEG にできませんでした');
  saveBlob(jpeg, `${name}.jpg`);
}

/** 題名（押して直す）。 */
function Title({ title, disabled, onSave }: { title: string; disabled: boolean; onSave: (title: string) => void }) {
  const [v, setV] = useState<string | null>(null);
  if (v === null) return <h2 className="prd-title"><button className="link" disabled={disabled} onClick={() => setV(title)}>{title}</button></h2>;
  const save = () => { if (v.trim()) { onSave(v.trim()); setV(null); } };
  return (
    <span className="row">
      <input value={v} maxLength={MEDIA_LIMITS.titleMax} aria-label="題名" autoFocus onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) save(); if (e.key === 'Escape') setV(null); }} />
      <button className="btn small" disabled={!v.trim()} onClick={save}>保存</button>
      <button className="btn ghost small" onClick={() => setV(null)}>キャンセル</button>
    </span>
  );
}

/** 字の直し（見出し・ひとこと・値段・期間）。直すと、保存のボタンが出る。 */
function TextEditor({ text, disabled, onSave }: { text: MediaText; disabled: boolean; onSave: (t: MediaText) => void }) {
  const [t, setT] = useState(text);
  const max: Record<keyof MediaText, number> = { headline: MEDIA_LIMITS.headlineMax, sub: MEDIA_LIMITS.subMax, price: MEDIA_LIMITS.priceMax, period: MEDIA_LIMITS.periodMax };
  const changed = JSON.stringify(t) !== JSON.stringify(text);
  return (
    <div className="prd-copy">
      {(Object.keys(MEDIA_TEXT_LABELS) as (keyof MediaText)[]).map((k) => (
        <label key={k} className="small">{MEDIA_TEXT_LABELS[k]}
          <input value={t[k]} maxLength={max[k]} disabled={disabled} onChange={(e) => setT({ ...t, [k]: e.target.value })} />
        </label>
      ))}
      {changed && (
        <div className="row wrap mds-save">
          <button className="btn small" disabled={disabled} onClick={() => onSave(t)}>保存</button>
          <button className="btn ghost small" disabled={disabled} onClick={() => setT(text)}>キャンセル</button>
        </div>
      )}
    </div>
  );
}

/** 会話で直す欄。 */
function ReviseBox({ usage, video, disabled, onRevise }: { usage: Usage; video: boolean; disabled: boolean; onRevise: (instruction: string, photo: Photo | null) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const [photo, setPhoto] = useState<Photo | null>(null);
  const submit = async () => {
    if (await onRevise(text.trim(), photo)) { setText(''); setPhoto(null); }
  };
  return (
    <div className="prd-revise card">
      <textarea value={text} rows={2} maxLength={MEDIA_LIMITS.requestMax} disabled={disabled} aria-label="直したいこと"
        placeholder={video ? '例: もっとにぎやかに／2 番目の場面を外して／縦も作って' : '例: 字をもっと大きく／別の案にして／縦も作って'} onChange={(e) => setText(e.target.value)} />
      <div className="row wrap">
        <PhotoButton photo={photo} onPhoto={setPhoto} disabled={disabled} />
        {!photo && <span className="small muted">絵を描き直すと約 {usage.imageJpy} 円{video ? '（1 枚）' : ''}</span>}
        <button className="btn small" disabled={disabled || (!text.trim() && !photo)} onClick={() => void submit()}>直す</button>
      </div>
    </div>
  );
}

/** サイネージに送る画面を選ぶ。前の版を送った画面があれば、入れ替えるかを選べる。 */
function SendBox({ screens, work, versionId, disabled, onSend, onCancel }: {
  screens: MediaScreen[]; work: MediaWork; versionId: string; disabled: boolean; onSend: (screenIds: string[], replace: boolean) => Promise<void>; onCancel: () => void;
}) {
  const before = work.sent.filter((x) => x.versionId !== versionId && screens.some((s) => s.id === x.screenId)).map((x) => x.screenId);
  const [ids, setIds] = useState<string[]>(before.length ? before : screens.length === 1 ? [screens[0]!.id] : []);
  const [replace, setReplace] = useState(true);
  return (
    <div className="card mds-send">
      <div className="row wrap">
        {screens.map((s) => (
          <label key={s.id} className="check small">
            <input type="checkbox" checked={ids.includes(s.id)} disabled={disabled} onChange={(e) => setIds(e.target.checked ? [...ids, s.id] : ids.filter((x) => x !== s.id))} />
            {s.name}（{MEDIA_SIDES[s.orientation].label}）
          </label>
        ))}
        {!screens.length && <span className="small muted">画面がまだありません。素材に登録します。</span>}
      </div>
      {ids.some((x) => before.includes(x)) && (
        <label className="check small"><input type="checkbox" checked={replace} disabled={disabled} onChange={(e) => setReplace(e.target.checked)} />前のものと入れ替える</label>
      )}
      <div className="row wrap">
        <button className="btn small" disabled={disabled} onClick={() => void onSend(ids, replace)}>{ids.length ? '送る' : '素材に登録する'}</button>
        <button className="btn ghost small" disabled={disabled} onClick={onCancel}>キャンセル</button>
      </div>
    </div>
  );
}
