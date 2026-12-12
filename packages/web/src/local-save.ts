/**
 * @file 報告をパソコンのフォルダに保存する（仕様書 第52.4.1節）。よく使う場所（デスクトップ・書類・前に選んだフォルダ）を覚え、次からは画面を出さずに書く。
 *
 * ブラウザーの決まりで、ページは決まった場所に勝手に書けない。初めて使う場所だけフォルダ選び（File System Access API の
 * `showDirectoryPicker`）で決めてもらい、その結び付き（フォルダの取っ手）をブラウザーの中（IndexedDB）に覚える。
 * 場所は M2Office のサーバーに送らない。フォルダ選びを使えないブラウザー（Safari・Firefox など）では、ダウンロードだけにする。
 */

/** フォルダの取っ手の、ここで使う所だけの型（許可の確かめは型の定義にまだ無い）。 */
interface DirHandle {
  name: string;
  getFileHandle(name: string, o?: { create?: boolean }): Promise<{ createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }> }>;
  queryPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'readwrite' }): Promise<PermissionState>;
}

type DirectoryPicker = (o: { id?: string; startIn?: string; mode?: 'readwrite' }) => Promise<DirHandle>;

/** 覚えた場所。`key` は `desktop`・`documents`、または選んだフォルダの `dir-…`。 */
interface Place { key: string; label: string; handle: DirHandle; at: number }

/** 選択欄に出すパソコンの場所。 */
export interface LocalPlace { key: string; label: string }

/** 名前で決まった場所（初めの 1 回だけ、その場所を開いた状態でフォルダ選びを出す）。 */
export const KNOWN_PLACES: LocalPlace[] = [
  { key: 'desktop', label: 'デスクトップ' },
  { key: 'documents', label: '書類' },
];

/** ブラウザーのダウンロード（画面を出さない）。 */
export const DOWNLOADS = 'downloads';

const DB = 'm2office-local-save';
const STORE = 'places';
/** 選んだフォルダを選択欄に出す数。 */
const MAX_CUSTOM = 5;

/** フォルダに保存できるブラウザーか。 */
export function canSaveToFolder(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function'
    && typeof indexedDB !== 'undefined';
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE, { keyPath: 'key' }); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const r = run(db.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}

const all = () => tx<Place[]>('readonly', (s) => s.getAll() as IDBRequest<Place[]>).catch(() => [] as Place[]);
const put = (p: Place) => tx('readwrite', (s) => s.put(p));
const remove = (key: string) => tx('readwrite', (s) => s.delete(key)).catch(() => undefined);

/** 前に選んだフォルダ（新しい順）。デスクトップ・書類は含めない。 */
export async function customPlaces(): Promise<LocalPlace[]> {
  if (!canSaveToFolder()) return [];
  return (await all()).filter((p) => p.key.startsWith('dir-')).sort((a, b) => b.at - a.at).slice(0, MAX_CUSTOM)
    .map((p) => ({ key: p.key, label: p.label }));
}

/** 報告の種類ごとの、前回のパソコンの場所（`downloads`・`desktop`・`documents`・`dir-…`）。 */
export function lastLocalPlace(kind: string): string {
  try { return localStorage.getItem(`m2o.export.place.${kind}`) ?? DOWNLOADS; } catch { return DOWNLOADS; }
}

/** 前回のパソコンの場所を覚える。 */
export function rememberLocalPlace(kind: string, key: string): void {
  try { localStorage.setItem(`m2o.export.place.${kind}`, key); } catch { /* 覚えられなくても保存はできる */ }
}

/** 書く許可を確かめ、要れば求める（押した直後に呼ぶ）。 */
async function allowed(h: DirHandle): Promise<boolean> {
  if (!h.queryPermission || !h.requestPermission) return true;
  if ((await h.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
  return (await h.requestPermission({ mode: 'readwrite' })) === 'granted';
}

/**
 * 場所のフォルダを用意する。覚えていればそれを使い、無ければフォルダ選びを出して覚える。
 *
 * @param key `desktop`・`documents`・`dir-…`、または新しく選ぶ `pick`
 * @returns フォルダと、選択欄の値（新しく選んだときは `dir-…`）。キャンセルなら `'cancel'`、許可されなければ `'denied'`
 * @remarks 押した直後でないとフォルダ選びも許可の確かめも出せないので、ほかの待ちより先に呼ぶ
 */
export async function prepareFolder(key: string): Promise<{ key: string; handle: DirHandle } | 'cancel' | 'denied'> {
  const pick = (window as unknown as { showDirectoryPicker: DirectoryPicker }).showDirectoryPicker;
  if (key !== 'pick') {
    const saved = (await all()).find((p) => p.key === key);
    if (saved) {
      if (!(await allowed(saved.handle))) return 'denied';
      await put({ ...saved, at: Date.now() }).catch(() => undefined);
      return { key, handle: saved.handle };
    }
  }
  const known = KNOWN_PLACES.find((p) => p.key === key);
  let handle: DirHandle;
  try {
    handle = await pick({ id: `m2o-${known ? key : 'other'}`, ...(known ? { startIn: key } : {}), mode: 'readwrite' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return 'cancel';
    throw err;
  }
  const newKey = known ? key : `dir-${Date.now().toString(36)}`;
  await put({ key: newKey, label: known ? known.label : handle.name, handle, at: Date.now() }).catch(() => undefined);
  return { key: newKey, handle };
}

/**
 * フォルダにファイルを書く。同じ名前があれば上書きせず「(2)」などを付ける。
 *
 * @returns 書いたファイルの名前
 * @remarks フォルダが消えた・書けないときは覚えた場所から外して投げる
 */
export async function writeToFolder(key: string, handle: DirHandle, filename: string, blob: Blob): Promise<string> {
  try {
    const dot = filename.lastIndexOf('.');
    const base = dot > 0 ? filename.slice(0, dot) : filename;
    const ext = dot > 0 ? filename.slice(dot) : '';
    let name = filename;
    for (let n = 2; n < 100; n++) {
      try {
        await handle.getFileHandle(name);
        name = `${base} (${n})${ext}`;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'NotFoundError') break;
        throw err;
      }
    }
    const w = await (await handle.getFileHandle(name, { create: true })).createWritable();
    await w.write(blob);
    await w.close();
    return name;
  } catch (err) {
    await remove(key);
    throw new Error(`「${handle.name}」に保存できませんでした。場所を選び直してください`, { cause: err });
  }
}
