/**
 * @file 報告の「書き出す」ボタン（仕様書 第52.7節）。押せば前回（無ければ既定）の形と置き場ですぐ書き出し、横の小さな印から形と置き場を選べる。
 *
 * 結果は押したボタンの横に出す（原則 u12）。置き場が社外に届くときは、同じ場所に誰が見られるかと「書き出す」「やめる」を出す（第52.5節）。
 * 説明文は常には出さない（原則 u11）。本文は送らない（API が報告から作る）。
 */

import { useEffect, useRef, useState } from 'react';
import { EXPORT_FORMAT_LABELS, type ExportDestination, type ExportExternalView, type ExportFormat, type ExportOptionsView, type ExportSourceKind } from '@m2office/shared';
import { api, describeError, type SaveTarget } from './api.js';
import { pickDriveFolder } from './google-picker.js';

/** ドライブに置く形か（PDF・Word・Excel はダウンロードもできる）。 */
const DOWNLOADABLE: ExportFormat[] = ['pdf', 'docx', 'xlsx'];

/** 保存の画面に渡す、形ごとのファイルの種類。 */
const SAVE_TYPES: Record<'pdf' | 'docx' | 'xlsx', { description: string; accept: Record<string, string[]> }> = {
  pdf: { description: 'PDF', accept: { 'application/pdf': ['.pdf'] } },
  docx: { description: 'Word', accept: { 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'] } },
  xlsx: { description: 'Excel', accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] } },
};

type SavePicker = (o: { suggestedName: string; id: string; startIn: string; types: { description: string; accept: Record<string, string[]> }[] }) => Promise<SaveTarget>;

/**
 * パソコンのいつもの保存の画面で、保存する場所と名前を選ばせる（仕様書 第52.4.1節）。
 *
 * 初めはダウンロードのフォルダで開き、次からは前に保存した場所で開く（報告の種類ごとに、ブラウザーが `id` で覚える）。
 * 押した直後でないと開けないので、報告を作る前に呼ぶ。
 *
 * @returns 選んだファイル。キャンセルなら `'cancel'`。保存の画面を開けないブラウザーなら `null`（いままでどおりのダウンロードにする）
 */
async function chooseSaveTarget(kind: ExportSourceKind, title: string, format: 'pdf' | 'docx' | 'xlsx'): Promise<SaveTarget | 'cancel' | null> {
  const pick = (window as unknown as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (!pick) return null;
  try {
    return await pick({
      suggestedName: `${title}.${format}`,
      id: `m2o-${kind}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 32),
      startIn: 'downloads',
      types: [SAVE_TYPES[format]],
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return 'cancel';
    return null;
  }
}

/** 社外の誰が見られるかの文。 */
function reachText(e: ExportExternalView): string {
  if (e.unknown) return `フォルダ「${e.folderName}」の共有を確かめられませんでした。社外の人が見られるかもしれません`;
  const who = [e.people ? `社外の ${e.people} 人` : '', e.domains.length ? `${e.domains.join('・')} の人` : '', e.anyone ? 'リンクを知っている全員' : ''].filter(Boolean).join('・');
  return `フォルダ「${e.folderName}」は、${who}が見られます`;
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
  const [open, setOpen] = useState(false);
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
  const ensure = async (): Promise<ExportOptionsView | null> => {
    if (options) return options;
    try {
      const o = await api.exports.options(kind, id);
      setOptions(o);
      return o;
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

  const run = async (format: ExportFormat, destination: ExportDestination, confirmExternal = false, title = options?.fileTitle) => {
    setOpen(false);
    // 手元に保存するときは、報告を作る前に保存の画面で場所を決める（第52.4.1節）
    let save: SaveTarget | undefined;
    if (destination.kind === 'download' && (format === 'pdf' || format === 'docx' || format === 'xlsx')) {
      const t = await chooseSaveTarget(kind, title || 'M2Office の報告', format);
      if (t === 'cancel') return;
      if (t) save = t;
    }
    setBusy(true);
    setMessage(null);
    setExternal(null);
    try {
      const out = await api.exports.run({ source: { kind, id, ...(part ? { part } : {}) }, format, destination, ...(confirmExternal ? { confirmExternal: true } : {}) }, save);
      if (out.kind === 'external') setExternal({ view: out.external, format, destination });
      else if (out.kind === 'saved') setMessage({ text: `${EXPORT_FORMAT_LABELS[format]}「${out.name}」を保存しました` });
      else {
        const r = out.result;
        setMessage({ text: `${r.note ? `${r.note}。` : ''}${EXPORT_FORMAT_LABELS[format]}「${r.name}」を${r.replaced ? '新しい中身にしました' : `「${r.folderName}」に書き出しました`}`, url: r.url });
      }
      api.exports.options(kind, id).then(setOptions).catch(() => undefined);
    } catch (err) {
      setMessage({ text: describeError(err, '書き出せませんでした'), error: true });
    } finally {
      setBusy(false);
    }
  };

  const pickFolder = async (format: ExportFormat) => {
    setOpen(false);
    try {
      const p = await api.exports.picker();
      if (p.kind === 'mock') {
        const f = p.items[0];
        if (!f) { setMessage({ text: '選べるフォルダがありません', error: true }); return; }
        await run(format, { kind: 'folder', folderId: f.id });
        return;
      }
      const f = await pickDriveFolder(p);
      if (f) await run(format, { kind: 'folder', folderId: f.id });
    } catch (err) {
      setMessage({ text: describeError(err, 'フォルダを選べませんでした'), error: true });
    }
  };

  const last = options?.last;
  const quick = async () => {
    const o = await ensure();
    if (!o) return;
    const l = o.last;
    if (!o.canUseDrive) {
      const f = o.formats.find((x) => DOWNLOADABLE.includes(x));
      if (f) void run(f, { kind: 'download' }, false, o.fileTitle);
      else setMessage({ text: 'Google ドライブにつないでいません。個人設定の「接続」で Google につないでください', error: true });
      return;
    }
    void run(l.format, l.destination === 'folder' && l.folderId ? { kind: 'folder', folderId: l.folderId }
      : l.destination === 'download' && DOWNLOADABLE.includes(l.format) ? { kind: 'download' } : { kind: 'default' }, false, o.fileTitle);
  };

  return (
    <span className="export-button" ref={box}>
      <span className="export-actions">
        <button type="button" className="btn ghost small" disabled={busy} onClick={() => void quick()}>{busy ? '書き出しています…' : label}</button>
        <button type="button" className="btn ghost small export-more" aria-label="書き出す形と場所を選ぶ" aria-expanded={open} disabled={busy} onClick={() => { if (open) setOpen(false); else void ensure().then((o) => { if (o) setOpen(true); }); }}>▾</button>
      </span>
      {open && options && (
        <span className="export-menu" role="menu">
          {/* 形ごとに 1 行。前回の形を先頭に置き、前回の置き場の印を塗る（第52.7節） */}
          {[...options.formats].sort((a, b) => Number(b === last?.format) - Number(a === last?.format)).map((f) => {
            const was = (d: string) => last?.format === f && last.destination === d;
            return (
              <span key={f} className="export-menu-row">
                <span className="export-menu-format">{EXPORT_FORMAT_LABELS[f]}</span>
                <span className="export-menu-choices">
                  {options.canUseDrive && <button type="button" className={`export-choice${was('default') ? ' last' : ''}`} role="menuitem" onClick={() => void run(f, { kind: 'default' })}>「M2Office」に置く</button>}
                  {options.canUseDrive && last?.destination === 'folder' && last.folderId && (
                    <button type="button" className={`export-choice${was('folder') ? ' last' : ''}`} role="menuitem" onClick={() => void run(f, { kind: 'folder', folderId: last.folderId! })}>「{last.folderName}」に置く</button>
                  )}
                  {options.canPickFolder && <button type="button" className="export-choice" role="menuitem" onClick={() => void pickFolder(f)}>フォルダを選ぶ</button>}
                  {DOWNLOADABLE.includes(f) && <button type="button" className={`export-choice${was('download') ? ' last' : ''}`} role="menuitem" onClick={() => void run(f, { kind: 'download' })}>ダウンロード</button>}
                </span>
              </span>
            );
          })}
          {options.previous.length > 0 && (
            <span className="export-menu-previous">
              <span className="export-menu-title">書き出したファイル</span>
              {options.previous.map((x) => (x.url
                ? <a key={`${x.url}-${x.at}`} className="link-btn" href={x.url} target="_blank" rel="noreferrer">{x.name}</a>
                : <span key={`${x.name}-${x.at}`} className="small muted">{x.name}</span>))}
            </span>
          )}
        </span>
      )}
      {external && (
        <span className="export-note warn" role="alert">
          {reachText(external.view)}
          <button type="button" className="btn small" onClick={() => void run(external.format, external.destination, true)}>書き出す</button>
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
