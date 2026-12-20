/**
 * @file 販促物の作成の画面（仕様書 第41.9節）。一覧（掲示の状態で絞る）・作る（頼みの文と写真。値札を含む）／1 つの物の 3 案から選ぶ・会話で直す・
 * 文面をその場で直す・点検の印・書き出し（PDF・入稿用の PDF・PNG）・掲示の期間と置き場所・外した・作り直す・版を戻す・削除・
 * サイネージに流す・止める・お知らせの下書きにする（第41.18節）。
 *
 * 字は M2Office が組む。画面は API を経由するだけで、画像も API から読む。説明文は常に出さない（原則 u11）。印刷の発注はしない。
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Busy } from './components.js';
import {
  CANVA_TEMPLATE, PRINT_CHECK_LABELS, PRINT_KIND_LABELS, PRINT_KIND_SIZES, PRINT_LIMITS, PRINT_SIZES, PRINT_STATE_LABELS,
  type PrintCopy, type PrintDesign, type PrintPiece, type PrintDesignDetailView, type PrintKind, type PrintSize, type PrintState, type PrintVersion,
} from '@m2office/shared';
import { api, describeError } from './api.js';
import { pickDriveImage } from './google-picker.js';
import { BackButton } from './back-button.js';
import { PAGE_SIZE, Pager } from './Pager.js';
import { useBriefNote } from './save.js';

type Item = PrintDesign & { state: PrintState };
type Filter = 'all' | PrintState;

const STATE_BADGE: Record<PrintState, string> = { draft: 'badge', upcoming: 'badge', posted: 'badge ok', ended: 'badge warn', removed: 'badge' };
const dayLabel = (d: string | null) => (d ? d.replace(/-/g, '/') : '');
const periodLabel = (d: Pick<PrintDesign, 'postFrom' | 'postTo'>) => (d.postFrom || d.postTo ? `${dayLabel(d.postFrom)}〜${dayLabel(d.postTo)}` : '');
const timeLabel = (iso: string) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

type Note = { kind: 'ok' | 'error'; text: string } | null;
function NoteText({ note: given }: { note: Note }) {
  const note = useBriefNote(given);
  return note ? <span className={`prd-note is-${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</span> : null;
}

/** 使う写真（本人が上げたファイルか、本人がドライブで選んだファイル。第41.19.2節）。 */
type Photo = { id: string; name: string; from: 'upload' | 'drive' };
/** 写真を API に渡す形。 */
const photoArg = (p: Photo | null) => (!p ? {} : p.from === 'drive' ? { driveFileId: p.id } : { photoFileId: p.id });

/** 写真を選ぶボタン（上げる・ドライブから）。 */
function PhotoButton({ photo, onPhoto, disabled, drive }: { photo: Photo | null; onPhoto: (p: Photo | null) => void; disabled: boolean; drive: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 見本の会社は、見本のドライブの写真から選ぶ
  const [samples, setSamples] = useState<{ id: string; name: string }[] | null>(null);
  const pick = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setError(null);
    try {
      onPhoto({ ...(await api.uploadFile(f)), from: 'upload' });
    } catch (e) {
      setError(describeError(e, '写真を上げられませんでした'));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };
  const fromDrive = async () => {
    setBusy(true);
    setError(null);
    try {
      const p = await api.printDesigns.drivePicker();
      if (p.kind === 'mock') { setSamples(p.items); return; }
      const got = await pickDriveImage(p);
      if (got) onPhoto({ ...got, from: 'drive' });
    } catch (e) {
      setError(describeError(e, 'ドライブを開けませんでした'));
    } finally {
      setBusy(false);
    }
  };
  if (photo) return <span className="prd-photo small">{photo.name} <button className="link small" disabled={disabled} onClick={() => onPhoto(null)}>外す</button></span>;
  return (
    <>
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => void pick(e.target.files?.[0])} />
      <button className="btn ghost small" disabled={disabled || busy} onClick={() => input.current?.click()}>{busy ? '読んでいます…' : '写真を使う'}</button>
      {drive && <button className="btn ghost small" disabled={disabled || busy} onClick={() => void fromDrive()}>ドライブから</button>}
      {samples && (
        <span className="prd-samples small">
          {samples.length ? samples.map((x) => <button key={x.id} className="link small" onClick={() => { onPhoto({ ...x, from: 'drive' }); setSamples(null); }}>{x.name}</button>) : <span className="muted">写真がありません</span>}
          <button className="link small" onClick={() => setSamples(null)}>キャンセル</button>
        </span>
      )}
      {error && <span className="error small">{error}</span>}
    </>
  );
}

/** 販促物の作成の画面（一覧か 1 つ）。 */
export function PrintDesigns({ designId, onOpen, changeKey, onAnnouncement }: {
  designId: string | null;
  onOpen: (designId: string | null) => void;
  /** 秘書が販促物を作る・直すたびに変わる値。変わったら読み直す。 */
  changeKey: string;
  /** お知らせの下書きを開く（第41.18節） */
  onAnnouncement: (announcementId: string) => void;
}) {
  return designId
    ? <DesignView key={designId} id={designId} onBack={() => onOpen(null)} onOpen={onOpen} changeKey={changeKey} onAnnouncement={onAnnouncement} />
    : <DesignList onOpen={(id) => onOpen(id)} changeKey={changeKey} />;
}

/** 一覧と、作る。 */
function DesignList({ onOpen, changeKey }: { onOpen: (id: string) => void; changeKey: string }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [byState, setByState] = useState<Record<PrintState, number> | null>(null);
  const [drive, setDrive] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [error, setError] = useState<string | null>(null);
  // ページ（50 件ずつ。第6.8節 原則 u14）。絞り込みを変えたら最初のページへ戻す
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  useEffect(() => { setPage(0); }, [filter]);
  const load = useCallback(() => {
    api.printDesigns.list({ ...(filter !== 'all' ? { state: filter } : {}), offset: page * PAGE_SIZE }).then((r) => {
      setItems(r.items); setTotal(r.total); setByState(r.counts); setDrive(r.drive); setError(null);
      // 削除して件数が減り、いまのページが無くなったら、最後のページへ戻す
      const last = Math.max(0, Math.ceil(r.total / PAGE_SIZE) - 1);
      if (page > last) setPage(last);
    }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [filter, page]);
  useEffect(load, [load]);
  useEffect(() => { if (changeKey) load(); }, [changeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <p className="error">{error}</p>;
  if (!items || !byState) return <p className="muted">読み込み中…</p>;
  const counts = (s: PrintState) => byState[s];
  const any = Object.values(byState).some((n) => n > 0);
  const shown = items;
  return (
    <div className="prd">
      <CreateBox onCreated={onOpen} drive={drive} />
      {any && (
        <div className="seg" role="group" aria-label="表示">
          {([['all', 'すべて'], ['posted', '掲示中'], ['upcoming', 'これから'], ['ended', '期間が終わった'], ['draft', '下書き'], ['removed', '外した']] as const).map(([v, label]) => (
            (v === 'all' || counts(v) > 0) && <button key={v} className={filter === v ? 'on' : ''} aria-pressed={filter === v} onClick={() => setFilter(v)}>{label}{v !== 'all' ? ` ${counts(v)}` : ''}</button>
          ))}
        </div>
      )}
      {!any && <p className="muted">まだ作っていません。</p>}
      <Pager page={page} total={total} onPage={setPage} />
      <ul className="prd-grid">
        {shown.map((d) => (
          <li key={d.id}>
            <button className="prd-tile card" onClick={() => onOpen(d.id)}>
              <img src={api.printDesigns.thumbUrl(d.id, d.updatedAt)} alt="" loading="lazy" />
              <span className="prd-tile-title">{d.title}</span>
              <span className="small muted">{PRINT_KIND_LABELS[d.kind]}・{PRINT_SIZES[d.size].label}</span>
              <span className="row wrap small">
                <span className={STATE_BADGE[d.state]}>{PRINT_STATE_LABELS[d.state]}</span>
                {d.signage.state !== 'none' && <span className="badge">{d.signage.state === 'on' ? 'サイネージ' : 'サイネージ待ち'}</span>}
                {periodLabel(d) && <span className="muted">{periodLabel(d)}</span>}
                {d.place && <span className="muted">{d.place}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {shown.length > 10 && <Pager page={page} total={total} onPage={setPage} />}
    </div>
  );
}

/** 作る（頼みの文・種類と大きさ（任意）・写真（任意））。 */
function CreateBox({ onCreated, drive }: { onCreated: (id: string) => void; drive: boolean }) {
  const [request, setRequest] = useState('');
  const [kind, setKind] = useState<PrintKind | ''>('');
  const [size, setSize] = useState<PrintSize | ''>('');
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sizes = kind ? PRINT_KIND_SIZES[kind] : [];
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.printDesigns.create({ request: request.trim(), ...(kind ? { kind } : {}), ...(size ? { size } : {}), ...(kind !== 'tags' ? photoArg(photo) : {}) });
      onCreated(r.design.id);
    } catch (e) {
      setError(describeError(e, '作れませんでした'));
      setBusy(false);
    }
  };
  return (
    <div className="prd-create card">
      <textarea value={request} rows={3} maxLength={PRINT_LIMITS.requestMax} disabled={busy} aria-label="作りたいもの"
        placeholder="例: 春の決算セールのチラシを A4 で。3/1〜15、全品 10% オフ、駐車場あり" onChange={(e) => setRequest(e.target.value)} />
      <div className="row wrap">
        <select value={kind} disabled={busy} aria-label="種類" onChange={(e) => { setKind(e.target.value as PrintKind | ''); setSize(''); }}>
          <option value="">種類はおまかせ</option>
          {(Object.keys(PRINT_KIND_LABELS) as PrintKind[]).map((k) => <option key={k} value={k}>{PRINT_KIND_LABELS[k]}</option>)}
        </select>
        {kind && (
          <select value={size} disabled={busy} aria-label="大きさ" onChange={(e) => setSize(e.target.value as PrintSize | '')}>
            <option value="">大きさはおまかせ</option>
            {sizes.map((s) => <option key={s} value={s}>{PRINT_SIZES[s].label}</option>)}
          </select>
        )}
        {kind !== 'tags' && <PhotoButton photo={photo} onPhoto={setPhoto} disabled={busy} drive={drive} />}
        <button className="btn small" disabled={busy || !request.trim()} onClick={() => void create()}>{busy ? <Busy>案を作っています…</Busy> : '案を作る'}</button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

/** 版の画像（パンフレットは 2 面）。 */
function Pages({ d, v, large = false, first = false }: { d: PrintDesign; v: PrintVersion; large?: boolean; first?: boolean }) {
  // パンフレットは外側と内側、値札は 10 品ごとに 1 枚（第41.18節）
  const sheets = d.kind === 'tags' ? Math.min(3, Math.max(1, Math.ceil(v.copy.body.split('\n').filter((l) => l.trim()).length / 10)))
    : Math.max(1, v.copy.pieces?.length ?? 0);
  const all = d.kind === 'brochure' ? [0, 1] : Array.from({ length: sheets }, (_, i) => i);
  // 案を並べるときは 1 面目だけ（何枚もの物は枚数を添える）
  const pages = first && d.kind !== 'brochure' ? [0] : all;
  return (
    <div className={`prd-pages${large ? ' is-large' : ''}`}>
      {pages.length < all.length && <span className="badge prd-count">{all.length} 枚</span>}
      {pages.map((p) => <img key={p} src={api.printDesigns.fileUrl(d.id, v.id, 'preview', { page: p })} alt={d.kind === 'brochure' ? (p === 0 ? '外側' : '内側') : ''} />)}
    </div>
  );
}

/** 点検の印（確かめてほしいこと）。 */
function Checks({ v }: { v: PrintVersion }) {
  if (!v.checks.length) return null;
  return (
    <ul className="prd-checks">
      {v.checks.map((c, i) => <li key={i} className="small"><span className="badge warn">{PRINT_CHECK_LABELS[c.kind]}</span> {c.message}</li>)}
    </ul>
  );
}

/** 1 つの物。 */
function DesignView({ id, onBack, onOpen, changeKey, onAnnouncement }: { id: string; onBack: () => void; onOpen: (id: string) => void; changeKey: string; onAnnouncement: (id: string) => void }) {
  const [data, setData] = useState<PrintDesignDetailView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const load = useCallback(() => {
    api.printDesigns.get(id).then((r) => { setData(r); setError(null); }).catch((e) => setError(describeError(e, '読めませんでした')));
  }, [id]);
  useEffect(load, [load]);
  useEffect(() => { if (changeKey) load(); }, [changeKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 操作して読み直す。 */
  const act = async (f: () => Promise<unknown>, failed: string, done?: string) => {
    setBusy(true);
    setNote(null);
    try {
      await f();
      if (done) setNote({ kind: 'ok', text: done });
      load();
    } catch (e) {
      setNote({ kind: 'error', text: describeError(e, failed) });
    } finally {
      setBusy(false);
    }
  };

  if (error) return <div className="prd"><BackButton label="販促物の一覧" onClick={onBack} /><p className="error">{error}</p></div>;
  if (!data) return <p className="muted">読み込み中…</p>;
  const { design: d, state, versions } = data;
  const current = versions.find((v) => v.id === d.currentVersionId) ?? null;
  // Canva で直した版は、ここでは直さない（第41.19.3節）
  const fromCanva = current?.template === CANVA_TEMPLATE;
  const proposals = versions.filter((v) => v.proposal);

  return (
    <div className="prd prd-detail">
      <BackButton label="販促物の一覧" onClick={onBack} />
      <div className="row wrap prd-head">
        <TitleField d={d} disabled={busy} onSave={(title) => act(() => api.printDesigns.setPost(d.id, { title }), '直せませんでした')} />
        <span className="badge">{PRINT_KIND_LABELS[d.kind]}</span>
        <span className="badge">{PRINT_SIZES[d.size].label}</span>
        <span className={STATE_BADGE[state]}>{PRINT_STATE_LABELS[state]}</span>
        <NoteText note={note} />
      </div>

      {!current ? (
        <>
          <ul className="prd-proposals">
            {proposals.map((v, i) => (
              <li key={v.id} className="card">
                <Pages d={d} v={v} first />
                <div className="row wrap">
                  <strong>案 {i + 1}</strong>
                  {v.aiImage && <span className="small muted">画像は生成 AI</span>}
                  <button className="btn small" disabled={busy} onClick={() => void act(() => api.printDesigns.choose(d.id, v.id), '選べませんでした')}>これにする</button>
                </div>
              </li>
            ))}
          </ul>
          {proposals[0] && <Checks v={proposals[0]} />}
        </>
      ) : (
        <div className="prd-main">
          <div className="prd-preview">
            <Pages d={d} v={current} large />
          </div>
          <div className="prd-side">
            <Checks v={current} />
            {fromCanva ? <p className="small muted">Canva で直した版</p> : <ReviseBox busy={busy} tags={d.kind === 'tags'} drive={!!data.links?.drive} onRevise={(instruction, photo) => act(() => api.printDesigns.revise(d.id, instruction, photoArg(photo)), '直せませんでした')} />}
            <div className="row wrap prd-downloads">
              <button className="btn small" disabled={busy} onClick={() => void act(() => api.printDesigns.download(d.id, current.id, 'pdf'), 'ダウンロードできませんでした')}>PDF をダウンロード</button>
              {!fromCanva && <button className="btn ghost small" disabled={busy} onClick={() => void act(() => api.printDesigns.download(d.id, current.id, 'bleed'), 'ダウンロードできませんでした')}>入稿用の PDF をダウンロード</button>}
              <button className="btn ghost small" disabled={busy} onClick={() => void act(() => api.printDesigns.download(d.id, current.id, 'png'), 'ダウンロードできませんでした')}>画像（PNG）をダウンロード</button>
            </div>
            <Links data={data} state={state} busy={busy}
              onSignage={() => act(() => api.printDesigns.toSignage(d.id), '流せませんでした')}
              onStopSignage={() => act(() => api.printDesigns.stopSignage(d.id), '外せませんでした')}
              onCanva={() => {
                // 押した操作の中で窓を開いておく（あとで開くと止められる）
                const win = window.open('', '_blank');
                if (win) win.opener = null;
                void act(async () => {
                  try {
                    const r = await api.printDesigns.openInCanva(d.id);
                    if (win) win.location.href = r.editUrl;
                    else window.open(r.editUrl, '_blank', 'noopener');
                  } catch (e) {
                    win?.close();
                    throw e;
                  }
                }, 'Canva に取り込めませんでした', 'Canva で開きました。直し終えたら「Canva から戻す」を押してください');
              }}
              onCanvaPull={() => act(() => api.printDesigns.pullFromCanva(d.id), 'Canva から戻せませんでした', 'Canva で直した版を取り込みました')}
              onAnnounce={async () => {
                setBusy(true);
                setNote(null);
                try {
                  onAnnouncement((await api.printDesigns.toAnnouncement(d.id)).announcementId);
                } catch (e) {
                  setNote({ kind: 'error', text: describeError(e, 'お知らせにできませんでした') });
                  setBusy(false);
                }
              }} />
            {!fromCanva && <CopyEditor key={current.id} copy={current.copy} tags={d.kind === 'tags'} disabled={busy}
              onSave={(patch) => act(() => api.printDesigns.editCopy(d.id, patch), '直せませんでした', '文面を直しました')} />}
            <PostFields key={`${d.postFrom}-${d.postTo}-${d.place}`} d={d} state={state} disabled={busy}
              onSave={(input) => act(() => api.printDesigns.setPost(d.id, input), '保存できませんでした', '保存しました')}
              onRemoved={() => act(() => api.printDesigns.markRemoved(d.id), '変えられませんでした')} />
            <RemakeBox disabled={busy} onRemake={async (instruction) => {
              setBusy(true);
              setNote(null);
              try {
                const r = await api.printDesigns.remake(d.id, instruction);
                onOpen(r.design.id);
              } catch (e) {
                setNote({ kind: 'error', text: describeError(e, '作り直せませんでした') });
                setBusy(false);
              }
            }} />
          </div>
        </div>
      )}

      <Versions d={d} versions={versions} currentId={d.currentVersionId} disabled={busy}
        onChoose={(v) => act(() => api.printDesigns.choose(d.id, v.id), '戻せませんでした')} />
      <div className="row wrap prd-foot">
        <span className="small muted">{d.createdByName ? `${d.createdByName}・` : ''}{timeLabel(d.createdAt)}</span>
        <button className="link danger small" disabled={busy} onClick={() => {
          if (confirm(`「${d.title}」を削除しますか？`)) void api.printDesigns.remove(d.id).then(onBack).catch((e) => setNote({ kind: 'error', text: describeError(e, '削除できませんでした') }));
        }}>削除</button>
      </div>
      <BackButton label="販促物の一覧" onClick={onBack} place="bottom" />
    </div>
  );
}

/** つなげる先（サイネージ・お知らせの作成。第41.18節）。使えないものは出さない。 */
function Links({ data, state, busy, onSignage, onStopSignage, onAnnounce, onCanva, onCanvaPull }: {
  data: PrintDesignDetailView; state: PrintState; busy: boolean;
  onSignage: () => void; onStopSignage: () => void; onAnnounce: () => void; onCanva: () => void; onCanvaPull: () => void;
}) {
  const { design: d, links } = data;
  const sg = d.signage;
  const canSignage = !!links?.signage && (sg.state !== 'none' || (state !== 'ended' && state !== 'removed'));
  const canAnnounce = !!links?.announcements && d.kind !== 'tags';
  const canva = links?.canva ?? 'none';
  if (!canSignage && !canAnnounce && canva === 'none') return null;
  return (
    <div className="row wrap prd-links">
      {/* Canva で仕上げる（第41.19.3節）。つないでいなければ、つなぐ所へ */}
      {canva === 'ready' && <button className="btn ghost small" disabled={busy} onClick={onCanva}>Canva で仕上げる</button>}
      {canva === 'ready' && d.canva && <button className="btn ghost small" disabled={busy} onClick={onCanvaPull}>Canva から戻す</button>}
      {canva === 'connect' && <a className="link small" href="/settings/services">Canva と接続する</a>}
      {canSignage && (sg.state === 'none'
        ? <button className="btn ghost small" disabled={busy} onClick={onSignage}>サイネージに流す</button>
        : <>
          <span className="small">{sg.state === 'on' ? `サイネージに流しています${sg.screens.length ? `（${sg.screens.join('・')}）` : ''}` : `掲示の始まり（${d.postFrom?.replace(/-/g, '/')}）から流します`}</span>
          <button className="link small" disabled={busy} onClick={onStopSignage}>{sg.state === 'on' ? 'サイネージから外す' : 'キャンセル'}</button>
        </>)}
      {canAnnounce && <button className="btn ghost small" disabled={busy} onClick={onAnnounce}>お知らせにする</button>}
    </div>
  );
}

/** 題名（押して直す）。 */
function TitleField({ d, disabled, onSave }: { d: PrintDesign; disabled: boolean; onSave: (title: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(d.title);
  if (!editing) return <h2 className="prd-title"><button className="link" disabled={disabled} onClick={() => { setV(d.title); setEditing(true); }}>{d.title}</button></h2>;
  return (
    <span className="row">
      <input value={v} maxLength={60} aria-label="題名" autoFocus onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && v.trim()) { onSave(v.trim()); setEditing(false); } if (e.key === 'Escape') setEditing(false); }} />
      <button className="btn small" disabled={!v.trim()} onClick={() => { onSave(v.trim()); setEditing(false); }}>保存</button>
      <button className="btn ghost small" onClick={() => setEditing(false)}>キャンセル</button>
    </span>
  );
}

/** 会話で直す（「見出しをもっと大きく」「落ち着いた色に」「この写真に」）。 */
function ReviseBox({ busy, tags, drive, onRevise }: { busy: boolean; tags: boolean; drive: boolean; onRevise: (instruction: string, photo: Photo | null) => Promise<void> }) {
  const [text, setText] = useState('');
  const [photo, setPhoto] = useState<Photo | null>(null);
  const submit = async () => {
    await onRevise(text.trim(), photo);
    setText('');
    setPhoto(null);
  };
  return (
    <div className="prd-revise">
      <textarea value={text} rows={2} maxLength={500} disabled={busy} aria-label="直したいこと" placeholder={tags ? '例: 色を変えて' : '例: 見出しをもっと大きく'}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (text.trim() || photo)) void submit(); }} />
      <div className="row wrap">
        {!tags && <PhotoButton photo={photo} onPhoto={setPhoto} disabled={busy} drive={drive} />}
        <button className="btn small" disabled={busy || (!text.trim() && !photo)} onClick={() => void submit()}>{busy ? '直しています…' : '直す'}</button>
      </div>
    </div>
  );
}

const COPY_FIELDS: { key: Exclude<keyof PrintCopy, 'pieces'>; label: string; max: number; rows?: number }[] = [
  { key: 'headline', label: '見出し', max: PRINT_LIMITS.headlineMax },
  { key: 'sub', label: '小見出し', max: PRINT_LIMITS.subMax },
  { key: 'body', label: '本文', max: PRINT_LIMITS.bodyMax, rows: 4 },
  { key: 'period', label: '期間・日時', max: PRINT_LIMITS.periodMax },
  { key: 'price', label: '値段', max: PRINT_LIMITS.priceMax },
  { key: 'note', label: '補足', max: PRINT_LIMITS.noteMax },
  { key: 'qrUrl', label: 'QR の URL', max: 300 },
];

/** 値札の文面（札の上のひとこと・1 行 1 品・札の隅の注意書き。第41.18節）。 */
const TAG_FIELDS: typeof COPY_FIELDS = [
  { key: 'sub', label: 'ひとこと（札の上）', max: PRINT_LIMITS.subMax },
  { key: 'body', label: '品目（1 行 1 品。名前｜値段）', max: PRINT_LIMITS.bodyMax, rows: 8 },
  { key: 'note', label: '注意書き（札の隅）', max: PRINT_LIMITS.noteMax },
];

/** 文面をその場で直す。 */
/** 1 枚ごとの文面を 1 行 1 枚（「見出し｜値段｜ひとこと」）にする・読む（第41.19.1節）。 */
const piecesText = (pieces: PrintPiece[]) => pieces.map((p) => [p.headline, p.price, p.sub].join('｜').replace(/｜+$/, '')).join('\n');
const readPieces = (text: string): PrintPiece[] => text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
  const [headline = '', price = '', sub = ''] = l.split(/[｜|]/).map((x) => x.trim());
  return { headline, price, sub };
});

function CopyEditor({ copy, tags, disabled, onSave }: { copy: PrintCopy; tags: boolean; disabled: boolean; onSave: (patch: Record<string, unknown>) => void }) {
  const [v, setV] = useState<PrintCopy>(copy);
  const [pieces, setPieces] = useState(piecesText(copy.pieces ?? []));
  const fields = tags ? TAG_FIELDS : COPY_FIELDS;
  const piecesChanged = (copy.pieces?.length ?? 0) > 0 && pieces !== piecesText(copy.pieces);
  const changed = fields.filter((f) => v[f.key] !== copy[f.key]);
  const save = () => onSave({ ...Object.fromEntries(changed.map((f) => [f.key, v[f.key]])), ...(piecesChanged ? { pieces: readPieces(pieces) } : {}) });
  return (
    <details className="prd-copy">
      <summary>文面</summary>
      {fields.map((f) => (
        <label key={f.key}>
          <span className="small muted">{f.label}</span>
          {f.rows
            ? <textarea value={v[f.key]} rows={f.rows} maxLength={f.max} disabled={disabled} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />
            : <input value={v[f.key]} maxLength={f.max} disabled={disabled} onChange={(e) => setV({ ...v, [f.key]: e.target.value })} />}
        </label>
      ))}
      {(copy.pieces?.length ?? 0) > 0 && (
        <label>
          <span className="small muted">1 枚ごと（1 行 1 枚。見出し｜値段｜ひとこと）</span>
          <textarea value={pieces} rows={Math.min(10, copy.pieces.length + 1)} disabled={disabled} onChange={(e) => setPieces(e.target.value)} />
        </label>
      )}
      <div className="row">
        <button className="btn small" disabled={disabled || (!changed.length && !piecesChanged)} onClick={save}>保存</button>
        {(changed.length > 0 || piecesChanged) && <button className="btn ghost small" disabled={disabled} onClick={() => { setV(copy); setPieces(piecesText(copy.pieces ?? [])); }}>キャンセル</button>}
      </div>
    </details>
  );
}

/** 掲示の期間と置き場所・外した。 */
function PostFields({ d, state, disabled, onSave, onRemoved }: {
  d: PrintDesign; state: PrintState; disabled: boolean;
  onSave: (input: { postFrom: string | null; postTo: string | null; place: string }) => void; onRemoved: () => void;
}) {
  const [v, setV] = useState({ postFrom: d.postFrom ?? '', postTo: d.postTo ?? '', place: d.place });
  const changed = v.postFrom !== (d.postFrom ?? '') || v.postTo !== (d.postTo ?? '') || v.place !== d.place;
  return (
    <div className="prd-post">
      <div className="row wrap">
        <label><span className="small muted">掲示</span>
          <span className="row">
            <input type="date" value={v.postFrom} disabled={disabled} aria-label="掲示の始まり" onChange={(e) => setV({ ...v, postFrom: e.target.value })} />
            〜
            <input type="date" value={v.postTo} disabled={disabled} aria-label="掲示の終わり" onChange={(e) => setV({ ...v, postTo: e.target.value })} />
          </span>
        </label>
        <label><span className="small muted">置き場所</span>
          <input value={v.place} maxLength={PRINT_LIMITS.placeMax} disabled={disabled} placeholder="入口・レジ横など" onChange={(e) => setV({ ...v, place: e.target.value })} />
        </label>
      </div>
      <div className="row wrap">
        {changed && <button className="btn small" disabled={disabled} onClick={() => onSave({ postFrom: v.postFrom || null, postTo: v.postTo || null, place: v.place })}>保存</button>}
        {(state === 'posted' || state === 'ended') && <button className="btn ghost small" disabled={disabled} onClick={onRemoved}>外した</button>}
      </div>
    </div>
  );
}

/** 作り直す（「今年の日付で」）。新しい物を作って開く。 */
function RemakeBox({ disabled, onRemake }: { disabled: boolean; onRemake: (instruction: string) => Promise<void> }) {
  const [text, setText] = useState('');
  return (
    <details className="prd-remake">
      <summary>これを元に作り直す</summary>
      <div className="row wrap">
        <input value={text} maxLength={500} disabled={disabled} placeholder="例: 今年の日付で" aria-label="作り直すときに変えること" onChange={(e) => setText(e.target.value)} />
        <button className="btn ghost small" disabled={disabled} onClick={() => void onRemake(text.trim())}>作り直す</button>
      </div>
    </details>
  );
}

/** 版（3 案も版）。押すとその版に戻す。 */
function Versions({ d, versions, currentId, disabled, onChoose }: {
  d: PrintDesign; versions: PrintVersion[]; currentId: string | null; disabled: boolean; onChoose: (v: PrintVersion) => void;
}) {
  if (!currentId || versions.length < 2) return null;
  return (
    <details className="prd-versions">
      <summary>版 {versions.length}</summary>
      <ul>
        {[...versions].reverse().map((v) => (
          <li key={v.id} className={v.id === currentId ? 'is-current' : ''}>
            <img src={api.printDesigns.fileUrl(d.id, v.id, 'preview')} alt="" loading="lazy" />
            <span className="small">
              {v.proposal ? `案（${v.no}）` : `${v.no}`}{v.instruction ? `　${v.instruction}` : ''}
              <span className="muted">　{timeLabel(v.createdAt)}</span>
            </span>
            {v.id === currentId ? <span className="badge ok">いまの版</span>
              : <button className="btn ghost small" disabled={disabled} onClick={() => onChoose(v)}>この版に戻す</button>}
          </li>
        ))}
      </ul>
    </details>
  );
}
