/**
 * @file 報告の「書き出す」ボタン（仕様書 第52.7節）。押せば前回（無ければ既定）の形と場所ですぐ書き出し、横の小さな印から形と場所を選べる。
 *
 * 場所は、よく使う場所を並べた 1 つの選択欄で選ぶ（第52.4.1節）。パソコン（ダウンロード・デスクトップ・書類・前に選んだフォルダ）と
 * Google ドライブ（「M2Office」・前に選んだフォルダ）。前回の場所が既定になり、一覧の画面は「その他のフォルダ…」のときだけ出す。
 * 「書き出したら開く」を指定しておけば、ドライブに書き出したファイルを新しいタブで開く（第52.7節）。
 * 結果は押したボタンの横に出す（原則 u12）。置き場が社外に届くときは、同じ場所に誰が見られるかと「書き出す」「キャンセル」を出す（第52.5節）。
 * 説明文は常には出さない（原則 u11）。本文は送らない（API が報告から作る）。
 */

import { useEffect, useRef, useState } from 'react';
import { EXPORT_FORMAT_LABELS, type ExportDestination, type ExportExternalView, type ExportFormat, type ExportOptionsView, type ExportSourceKind } from '@m2office/shared';
import { api, describeError } from './api.js';
import { pickDriveFolder } from './google-picker.js';
import {
  DOWNLOADS, KNOWN_PLACES, canSaveToFolder, customPlaces, lastLocalPlace, prepareFolder, rememberLocalPlace, writeToFolder, type LocalPlace,
} from './local-save.js';

/** 手元にも保存できる形（PDF・Word・Excel）。 */
const DOWNLOADABLE: ExportFormat[] = ['pdf', 'docx', 'xlsx'];

/**
 * 場所の選択欄の値。
 * `drive:default`（「M2Office」）・`drive:last`（前に選んだドライブのフォルダ）・`drive:pick`（その他）、
 * `local:downloads`・`local:desktop`・`local:documents`・`local:dir-…`（前に選んだフォルダ）・`local:pick`（その他）。
 */
type Place = string;

const AUTO_OPEN_KEY = 'm2o.export.autoOpen';

/** 「書き出したら開く」を指定しているか（ブラウザーの中に覚える。第52.7節）。 */
function autoOpenWanted(): boolean {
  try { return localStorage.getItem(AUTO_OPEN_KEY) === '1'; } catch { return false; }
}

function rememberAutoOpen(on: boolean): void {
  try { localStorage.setItem(AUTO_OPEN_KEY, on ? '1' : '0'); } catch { /* 覚えられなくても書き出せる */ }
}

/**
 * 書き出したファイルを出す空のタブを、押した時点で開く（待ってから開くタブはブラウザーが止めることがあるため）。
 *
 * @returns 開いたタブ。止められたら `null`（そのときは「開く」のリンクだけにする）
 * @remarks 開いたタブから M2Office の画面を触れないよう、`opener` を切る
 */
function openWaitingTab(): Window | null {
  const tab = window.open('', '_blank');
  if (!tab) return null;
  try {
    tab.opener = null;
    tab.document.title = '書き出しています…';
    tab.document.body.style.font = '14px sans-serif';
    tab.document.body.style.color = '#5f6b7a';
    tab.document.body.style.padding = '24px';
    tab.document.body.textContent = '書き出しています…';
  } catch { /* 表示を整えられなくても、移るだけはできる */ }
  return tab;
}

/** 社外の誰が見られるかの文。 */
function reachText(e: ExportExternalView): string {
  if (e.unknown) return `フォルダ「${e.folderName}」の共有を確かめられませんでした。社外の人が見られるかもしれません`;
  const who = [e.people ? `社外の ${e.people} 人` : '', e.domains.length ? `${e.domains.join('・')} の人` : '', e.anyone ? 'リンクを知っている全員' : ''].filter(Boolean).join('・');
  return `フォルダ「${e.folderName}」は、${who}が見られます`;
}

/** その形で選べる場所か。 */
function placeFits(o: ExportOptionsView, f: ExportFormat, p: Place, customs: LocalPlace[]): boolean {
  if (p.startsWith('drive:')) return o.canUseDrive && (p !== 'drive:last' || !!o.last.folderId) && (p !== 'drive:pick' || o.canPickFolder);
  if (!DOWNLOADABLE.includes(f)) return false;
  const key = p.slice('local:'.length);
  if (key === DOWNLOADS) return true;
  if (!canSaveToFolder()) return false;
  return key === 'pick' || KNOWN_PLACES.some((k) => k.key === key) || customs.some((c) => c.key === key);
}

/** その形の既定の場所（前回の場所。選べなければドライブの「M2Office」、それも無ければダウンロード）。 */
function defaultPlace(o: ExportOptionsView, f: ExportFormat, kind: ExportSourceKind, customs: LocalPlace[]): Place {
  const wanted: Place = o.last.destination === 'download' ? `local:${lastLocalPlace(kind)}`
    : o.last.destination === 'folder' && o.last.folderId ? 'drive:last' : 'drive:default';
  if (placeFits(o, f, wanted, customs)) return wanted;
  if (o.canUseDrive) return 'drive:default';
  return `local:${DOWNLOADS}`;
}

/**
 * 報告の「書き出す」ボタン。
 *
 * @param kind 報告の種類（第52.12節）
 * @param id 報告の ID（一覧なら `current` など）
 * @param part 報告の一部（意思決定支援の討論の全文は `debate`）
 * @param label ボタンの文字（既定は「書き出す」）
 */
export function ExportButton({ kind, id, part, label = '書き出す' }: { kind: ExportSourceKind; id: string; part?: string; label?: string }) {
  const [options, setOptions] = useState<ExportOptionsView | null>(null);
  const [customs, setCustoms] = useState<LocalPlace[]>([]);
  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<ExportFormat | null>(null);
  const [place, setPlace] = useState<Place>('drive:default');
  const [autoOpen, setAutoOpen] = useState(autoOpenWanted);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; url?: string | null; error?: boolean } | null>(null);
  const [external, setExternal] = useState<{ view: ExportExternalView; format: ExportFormat; destination: ExportDestination } | null>(null);
  const box = useRef<HTMLSpanElement>(null);

  // 選べる形と前回の選び方は、初めて押したときに読む（一覧の 1 件ごとに置いても、開くだけでは問い合わせない）
  useEffect(() => {
    setOptions(null);
    setMessage(null);
    setExternal(null);
  }, [kind, id]);
  const ensure = async (): Promise<{ o: ExportOptionsView; c: LocalPlace[] } | null> => {
    try {
      const [o, c] = await Promise.all([options ? Promise.resolve(options) : api.exports.options(kind, id), customPlaces()]);
      setOptions(o);
      setCustoms(c);
      return { o, c };
    } catch (err) {
      setMessage({ text: describeError(err, '書き出せませんでした'), error: true });
      return null;
    }
  };

  // メニューの外を押したら閉じる
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!id) return null;

  const run = async (
    f: ExportFormat, destination: ExportDestination,
    opts: { confirmExternal?: boolean; save?: { label: string; write: (name: string, blob: Blob) => Promise<string> } } = {},
  ) => {
    setOpen(false);
    // ドライブに置くときは、指定があれば押した時点で空のタブを開いておき、できたらそこに出す
    const tab = destination.kind !== 'download' && autoOpenWanted() ? openWaitingTab() : null;
    setBusy(true);
    setMessage(null);
    setExternal(null);
    try {
      const out = await api.exports.run(
        { source: { kind, id, ...(part ? { part } : {}) }, format: f, destination, ...(opts.confirmExternal ? { confirmExternal: true } : {}) },
        opts.save?.write,
      );
      if (out.kind !== 'done' || !out.result.url) tab?.close();
      else if (tab) tab.location.href = out.result.url;
      if (out.kind === 'external') setExternal({ view: out.external, format: f, destination });
      else if (out.kind === 'saved') setMessage({ text: `${EXPORT_FORMAT_LABELS[f]}「${out.name}」を${opts.save ? `「${opts.save.label}」に` : ''}保存しました` });
      else {
        const r = out.result;
        setMessage({ text: `${r.note ? `${r.note}。` : ''}${EXPORT_FORMAT_LABELS[f]}「${r.name}」を${r.replaced ? '新しい中身にしました' : `「${r.folderName}」に書き出しました`}`, url: r.url });
      }
      api.exports.options(kind, id).then(setOptions).catch(() => undefined);
    } catch (err) {
      tab?.close();
      setMessage({ text: describeError(err, '書き出せませんでした'), error: true });
    } finally {
      setBusy(false);
    }
  };

  const pickDrive = async (f: ExportFormat) => {
    setOpen(false);
    try {
      const p = await api.exports.picker();
      if (p.kind === 'mock') {
        const folder = p.items[0];
        if (!folder) { setMessage({ text: '選べるフォルダがありません', error: true }); return; }
        await run(f, { kind: 'folder', folderId: folder.id });
        return;
      }
      const folder = await pickDriveFolder(p);
      if (folder) await run(f, { kind: 'folder', folderId: folder.id });
    } catch (err) {
      setMessage({ text: describeError(err, 'フォルダを選べませんでした'), error: true });
    }
  };

  /** 選んだ形と場所で書き出す。パソコンのフォルダは、押した直後に用意する（フォルダ選びと許可の確かめは押した直後でないと出せない）。 */
  const go = async (o: ExportOptionsView, f: ExportFormat, p: Place, c: LocalPlace[]) => {
    if (p === 'drive:default') return run(f, { kind: 'default' });
    if (p === 'drive:last' && o.last.folderId) return run(f, { kind: 'folder', folderId: o.last.folderId });
    if (p === 'drive:pick') return pickDrive(f);
    const key = p.slice('local:'.length);
    if (key === DOWNLOADS || !canSaveToFolder()) {
      rememberLocalPlace(kind, DOWNLOADS);
      return run(f, { kind: 'download' });
    }
    setOpen(false);
    let folder: Awaited<ReturnType<typeof prepareFolder>>;
    try {
      folder = await prepareFolder(key);
    } catch (err) {
      setMessage({ text: describeError(err, 'フォルダを選べませんでした'), error: true });
      return;
    }
    if (folder === 'cancel') return;
    if (folder === 'denied') { setMessage({ text: 'フォルダへの保存が許可されませんでした', error: true }); return; }
    const chosen = folder;
    rememberLocalPlace(kind, chosen.key);
    const placeLabel = KNOWN_PLACES.find((k) => k.key === chosen.key)?.label ?? c.find((x) => x.key === chosen.key)?.label ?? chosen.handle.name;
    await run(f, { kind: 'download' }, { save: { label: placeLabel, write: (name, blob) => writeToFolder(chosen.key, chosen.handle, name, blob) } });
    void customPlaces().then(setCustoms);
  };

  const quick = async () => {
    const got = await ensure();
    if (!got) return;
    const { o, c } = got;
    const f = o.canUseDrive || DOWNLOADABLE.includes(o.last.format) ? o.last.format : o.formats.find((x) => DOWNLOADABLE.includes(x));
    if (!f) {
      setMessage({ text: 'Google ドライブにつないでいません。個人設定の「Google 連携」で Google につないでください', error: true });
      return;
    }
    await go(o, f, defaultPlace(o, f, kind, c), c);
  };

  const openMenu = async () => {
    if (open) { setOpen(false); return; }
    const got = await ensure();
    if (!got) return;
    const { o, c } = got;
    const usable = o.formats.filter((x) => o.canUseDrive || DOWNLOADABLE.includes(x));
    const f = usable.includes(o.last.format) ? o.last.format : usable[0];
    if (!f) {
      setMessage({ text: 'Google ドライブにつないでいません。個人設定の「Google 連携」で Google につないでください', error: true });
      return;
    }
    setFormat(f);
    setPlace(defaultPlace(o, f, kind, c));
    setOpen(true);
  };

  const changeFormat = (f: ExportFormat) => {
    setFormat(f);
    if (options && !placeFits(options, f, place, customs)) setPlace(defaultPlace(options, f, kind, customs));
  };

  const o = options;
  const canLocal = !!format && DOWNLOADABLE.includes(format);

  return (
    <span className="export-button" ref={box}>
      <span className="export-actions">
        <button type="button" className="btn ghost small" disabled={busy} onClick={() => void quick()}>{busy ? '書き出しています…' : label}</button>
        <button type="button" className="btn ghost small export-more" aria-label="書き出す形と場所を選ぶ" aria-expanded={open} disabled={busy} onClick={() => void openMenu()}>▾</button>
      </span>
      {open && o && format && (
        <span className="export-menu" role="dialog" aria-label="書き出す形と場所">
          <span className="export-form">
            <label className="export-field">
              <span>形</span>
              <select value={format} onChange={(e) => changeFormat(e.target.value as ExportFormat)}>
                {o.formats.filter((x) => o.canUseDrive || DOWNLOADABLE.includes(x)).map((x) => <option key={x} value={x}>{EXPORT_FORMAT_LABELS[x]}</option>)}
              </select>
            </label>
            <label className="export-field">
              <span>場所</span>
              <select value={place} onChange={(e) => setPlace(e.target.value)}>
                {canLocal && (
                  <optgroup label="パソコン">
                    <option value={`local:${DOWNLOADS}`}>ダウンロード</option>
                    {canSaveToFolder() && KNOWN_PLACES.map((k) => <option key={k.key} value={`local:${k.key}`}>{k.label}</option>)}
                    {canSaveToFolder() && customs.map((x) => <option key={x.key} value={`local:${x.key}`}>{x.label}</option>)}
                    {canSaveToFolder() && <option value="local:pick">その他のフォルダ…</option>}
                  </optgroup>
                )}
                {o.canUseDrive && (
                  <optgroup label="Google ドライブ">
                    <option value="drive:default">「M2Office」</option>
                    {o.last.folderId && <option value="drive:last">「{o.last.folderName}」</option>}
                    {o.canPickFolder && <option value="drive:pick">その他のフォルダ…</option>}
                  </optgroup>
                )}
              </select>
            </label>
            <button type="button" className="btn small" onClick={() => void go(o, format, place, customs)}>書き出す</button>
          </span>
          {place.startsWith('drive:') && (
            <label className="export-auto-open">
              <input type="checkbox" checked={autoOpen} onChange={(e) => { setAutoOpen(e.target.checked); rememberAutoOpen(e.target.checked); }} />
              書き出したら開く
            </label>
          )}
          {o.previous.length > 0 && (
            <span className="export-menu-previous">
              <span className="export-menu-title">書き出したファイル</span>
              {o.previous.map((x) => (x.url
                ? <a key={`${x.url}-${x.at}`} className="link-btn" href={x.url} target="_blank" rel="noreferrer">{x.name}</a>
                : <span key={`${x.name}-${x.at}`} className="small muted">{x.name}</span>))}
            </span>
          )}
        </span>
      )}
      {external && (
        <span className="export-note warn" role="alert">
          {reachText(external.view)}
          <button type="button" className="btn small" onClick={() => void run(external.format, external.destination, { confirmExternal: true })}>書き出す</button>
          <button type="button" className="btn ghost small" onClick={() => setExternal(null)}>キャンセル</button>
        </span>
      )}
      {message && (
        <span className={`export-note${message.error ? ' error' : ''}`} role="status">
          {message.text}
          {message.url && <> <a href={message.url} target="_blank" rel="noreferrer">開く</a></>}
        </span>
      )}
    </span>
  );
}
