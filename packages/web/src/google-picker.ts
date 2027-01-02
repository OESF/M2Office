/**
 * @file Google のファイルを選ぶ画面（Google Picker）を開き、本人が選んだ画像を 1 枚返す（仕様書 第41.19.2節）。
 *
 * 渡すアクセス トークンは、サーバーが `drive.file` だけに絞って取り直したもの。選んだファイルだけが M2Office から見えるようになる。
 * Google の画面の部品（`https://apis.google.com/js/api.js`）は、選ぶときに初めて読み込む。
 */

/** Google Picker の、ここで使う所だけの型。 */
interface DocsView {
  setMimeTypes(m: string): DocsView; setIncludeFolders(b: boolean): DocsView; setFileIds?(ids: string): DocsView;
  setMode?(m: string): DocsView; setLabel?(l: string): DocsView;
  setSelectFolderEnabled?(b: boolean): DocsView; setEnableDrives?(b: boolean): DocsView; setParent?(id: string): DocsView;
}
interface PickerData { action: string; docs?: { id: string; name: string }[] }
interface PickerBuilder {
  addView(v: DocsView): PickerBuilder; setOAuthToken(t: string): PickerBuilder; setDeveloperKey(k: string): PickerBuilder;
  setAppId(a: string): PickerBuilder; setLocale(l: string): PickerBuilder; setCallback(cb: (d: PickerData) => void): PickerBuilder;
  setTitle?(t: string): PickerBuilder;
  enableFeature?(f: string): PickerBuilder;
  build(): { setVisible(v: boolean): void };
}
interface PickerNamespace {
  DocsView: new (viewId: string) => DocsView;
  PickerBuilder: new () => PickerBuilder;
  ViewId: { DOCS_IMAGES: string; DOCS: string; PRESENTATIONS?: string; DOCUMENTS?: string; SPREADSHEETS?: string };
  DocsViewMode?: { LIST: string; GRID: string };
  Action: { PICKED: string; CANCEL: string };
  Feature?: { MULTISELECT_ENABLED: string; SUPPORT_DRIVES?: string };
}

const SCRIPT = 'https://apis.google.com/js/api.js';
let loading: Promise<void> | null = null;

/** Google の画面の部品を読み込み、Picker を使えるようにする（1 回だけ）。 */
function loadPicker(): Promise<void> {
  loading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => {
      const gapi = (window as unknown as { gapi?: { load(name: string, cb: () => void): void } }).gapi;
      if (!gapi) { reject(new Error('Google の画面の部品を読み込めませんでした')); return; }
      gapi.load('picker', () => resolve());
    };
    s.onerror = () => { loading = null; reject(new Error('Google の画面の部品を読み込めませんでした')); };
    document.head.appendChild(s);
  });
  return loading;
}

/**
 * 画像を 1 枚選ぶ。
 *
 * @returns 選んだファイルの ID と名前。やめたら `null`
 */
export async function pickDriveImage(p: { apiKey: string; appId: string; accessToken: string }): Promise<{ id: string; name: string } | null> {
  await loadPicker();
  const picker = (window as unknown as { google: { picker: PickerNamespace } }).google.picker;
  return new Promise((resolve) => {
    const view = new picker.DocsView(picker.ViewId.DOCS_IMAGES).setMimeTypes('image/png,image/jpeg').setIncludeFolders(true);
    new picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(p.accessToken)
      .setDeveloperKey(p.apiKey)
      .setAppId(p.appId)
      .setLocale('ja')
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED && data.docs?.[0]) resolve({ id: data.docs[0].id, name: data.docs[0].name });
        else if (data.action === picker.Action.CANCEL) resolve(null);
      })
      .build()
      .setVisible(true);
  });
}

/** 秘書に渡せるドライブのファイルの種類（PDF・Word・Excel・CSV・画像と、Google のドキュメント・スプレッドシート・スライド。第10.10.8節）。 */
const SECRETARY_MIMES = [
  'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv', 'image/png', 'image/jpeg',
  'application/vnd.google-apps.document', 'application/vnd.google-apps.spreadsheet', 'application/vnd.google-apps.presentation',
].join(',');

/**
 * 秘書に渡すファイルを 1 つ選ぶ（仕様書 第10.10.8節）。
 *
 * @param p.fileId 貼られたリンクのファイル。あれば、そのファイルを選んだ状態で開く（押すだけで渡せる）
 * @returns 選んだファイルの ID と名前。やめたら `null`
 */
export async function pickDriveFile(p: { apiKey: string; appId: string; accessToken: string; fileId?: string }): Promise<{ id: string; name: string } | null> {
  await loadPicker();
  const picker = (window as unknown as { google: { picker: PickerNamespace } }).google.picker;
  return new Promise((resolve) => {
    let view = new picker.DocsView(picker.ViewId.DOCS).setMimeTypes(SECRETARY_MIMES).setIncludeFolders(true);
    if (p.fileId && view.setFileIds) view = view.setFileIds(p.fileId);
    new picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(p.accessToken)
      .setDeveloperKey(p.apiKey)
      .setAppId(p.appId)
      .setLocale('ja')
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED && data.docs?.[0]) resolve({ id: data.docs[0].id, name: data.docs[0].name });
        else if (data.action === picker.Action.CANCEL) resolve(null);
      })
      .build()
      .setVisible(true);
  });
}

/**
 * Google スライドのテーマにするプレゼンテーションを 1 つ選ぶ（仕様書 第9.4.2節「Google スライドのテーマを使う」）。
 *
 * @param p.fileId 会社のテーマを初めて使うとき、そのファイルを選んだ状態で開く（押すだけで使えるようになる）
 * @returns 選んだファイルの ID と名前。やめたら `null`
 */
export async function pickDrivePresentation(p: { apiKey: string; appId: string; accessToken: string; fileId?: string }): Promise<{ id: string; name: string } | null> {
  return pickDriveTemplate(p, 'slides');
}

/**
 * Google スライドのテーマか、文書のテンプレートにするファイルを 1 つ選ぶ（仕様書 第9.4.2節・第9.5.5.2節「文書のテンプレート」）。
 *
 * @param p.title 選ぶ画面の題名（省けば、テーマかテンプレートを選ぶ題名）
 * @param kind スライド（`slides`）か文書（`doc`）
 * @returns 選んだファイルの ID と名前。やめたら `null`
 */
export async function pickDriveTemplate(p: { apiKey: string; appId: string; accessToken: string; fileId?: string; title?: string }, kind: 'slides' | 'doc' | 'sheet'): Promise<{ id: string; name: string } | null> {
  await loadPicker();
  const picker = (window as unknown as { google: { picker: PickerNamespace } }).google.picker;
  const t = {
    slides: { view: picker.ViewId.PRESENTATIONS, mime: 'application/vnd.google-apps.presentation', label: 'Google スライド', what: 'テーマ' },
    doc: { view: picker.ViewId.DOCUMENTS, mime: 'application/vnd.google-apps.document', label: 'Google ドキュメント', what: 'テンプレート' },
    sheet: { view: picker.ViewId.SPREADSHEETS, mime: 'application/vnd.google-apps.spreadsheet', label: 'Google スプレッドシート', what: 'テンプレート' },
  }[kind];
  return new Promise((resolve) => {
    // フォルダをたどらせず、その種類のファイルだけを新しい順に名前と日付で並べる（何を選ぶのか迷わないように）
    let view = new picker.DocsView(t.view ?? picker.ViewId.DOCS).setMimeTypes(t.mime).setIncludeFolders(false);
    if (picker.DocsViewMode && view.setMode) view = view.setMode(picker.DocsViewMode.LIST);
    if (view.setLabel) view = view.setLabel(t.label);
    if (p.fileId && view.setFileIds) view = view.setFileIds(p.fileId);
    let builder = new picker.PickerBuilder();
    if (builder.setTitle) builder = builder.setTitle(p.title ?? (p.fileId ? `会社の${t.what}を使えるようにする（このまま「選択」）` : `${t.what}にする ${t.label} を選択`));
    builder
      .addView(view)
      .setOAuthToken(p.accessToken)
      .setDeveloperKey(p.apiKey)
      .setAppId(p.appId)
      .setLocale('ja')
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED && data.docs?.[0]) resolve({ id: data.docs[0].id, name: data.docs[0].name });
        else if (data.action === picker.Action.CANCEL) resolve(null);
      })
      .build()
      .setVisible(true);
  });
}

/** ドライブ・ドキュメント・スプレッドシート・スライドのリンクから、ファイルの ID を取り出す（無ければ `null`）。 */
export function driveFileIdOf(text: string): string | null {
  const m = /https:\/\/(?:drive|docs)\.google\.com\/(?:file|document|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]{10,})/.exec(text)
    ?? /https:\/\/drive\.google\.com\/open\?id=([A-Za-z0-9_-]{10,})/.exec(text);
  return m ? m[1]! : null;
}

/**
 * 資料に載せるファイルを選ぶ（仕様書 第44.3節）。種類を絞らず、いくつも選べる。
 *
 * @returns 選んだファイルの ID と名前。やめたら空
 */
export async function pickDriveFiles(p: { apiKey: string; appId: string; accessToken: string }): Promise<{ id: string; name: string }[]> {
  await loadPicker();
  const picker = (window as unknown as { google: { picker: PickerNamespace } }).google.picker;
  return new Promise((resolve) => {
    const view = new picker.DocsView(picker.ViewId.DOCS).setIncludeFolders(true);
    let builder = new picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(p.accessToken)
      .setDeveloperKey(p.apiKey)
      .setAppId(p.appId)
      .setLocale('ja');
    if (picker.Feature && builder.enableFeature) builder = builder.enableFeature(picker.Feature.MULTISELECT_ENABLED);
    builder
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED) resolve((data.docs ?? []).map((d) => ({ id: d.id, name: d.name })));
        else if (data.action === picker.Action.CANCEL) resolve([]);
      })
      .build()
      .setVisible(true);
  });
}

/**
 * 報告を書き出すフォルダを 1 つ選ぶ（仕様書 第52.4節）。マイドライブと、本人が入っている共有ドライブのフォルダを選べる。
 *
 * すべてのフォルダを平たく並べると、どこのフォルダか分からない。そこで、ドライブの画面と同じように
 * マイドライブのいちばん上から一覧（名前・更新日）で開き、フォルダを開いてたどれるようにする（上に今いる場所が出る）。
 * 共有ドライブは別のタブに分ける。
 *
 * @returns 選んだフォルダの ID と名前。やめたら `null`
 */
export async function pickDriveFolder(p: { apiKey: string; appId: string; accessToken: string }): Promise<{ id: string; name: string } | null> {
  await loadPicker();
  const picker = (window as unknown as { google: { picker: PickerNamespace } }).google.picker;
  const folderView = (label: string) => {
    let v = new picker.DocsView(picker.ViewId.DOCS).setMimeTypes('application/vnd.google-apps.folder').setIncludeFolders(true);
    if (v.setSelectFolderEnabled) v = v.setSelectFolderEnabled(true);
    if (picker.DocsViewMode && v.setMode) v = v.setMode(picker.DocsViewMode.LIST);
    if (v.setLabel) v = v.setLabel(label);
    return v;
  };
  return new Promise((resolve) => {
    let mine = folderView('マイドライブ');
    if (mine.setParent) mine = mine.setParent('root');
    let shared = folderView('共有ドライブ');
    if (shared.setEnableDrives) shared = shared.setEnableDrives(true);
    let builder = new picker.PickerBuilder().addView(mine).addView(shared);
    if (picker.Feature?.SUPPORT_DRIVES && builder.enableFeature) builder = builder.enableFeature(picker.Feature.SUPPORT_DRIVES);
    if (builder.setTitle) builder = builder.setTitle('書き出すフォルダを選ぶ');
    builder
      .setOAuthToken(p.accessToken)
      .setDeveloperKey(p.apiKey)
      .setAppId(p.appId)
      .setLocale('ja')
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED && data.docs?.[0]) resolve({ id: data.docs[0].id, name: data.docs[0].name });
        else if (data.action === picker.Action.CANCEL) resolve(null);
      })
      .build()
      .setVisible(true);
  });
}
