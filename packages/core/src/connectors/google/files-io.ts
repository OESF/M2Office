/**
 * @file ドライブのファイル（文書・表・スライド）の、いちばん下の読み書きの口（仕様書 第14.3.6.5節）。
 *
 * 文書の書式・表の見た目・スライドの組み立ては 1 つだけ持ち（`drive.ts`・`sheets.ts`・`slides.ts`）、Google への届け方だけを
 * この口で差し替える。ここにあるのは REST 版。MCP 版は `mcp-files.ts`。
 *
 * どの口も、ファイルが見つからないときは例外にせず `null` を返す。
 */

import type { ConnectorPrincipal } from '../types.js';
import { MIME, type DriveMeta } from './drive.js';
import { callGoogle, downloadGoogle, type GoogleApiEndpoints, type GoogleApiName, type GoogleTokenSource } from './http.js';
import type { DocContent } from './doc-requests.js';
import { sheetRange } from './sheets.js';
import type { PublishImage } from './slides.js';

type Json = Record<string, any>;
export type GoogleRequest = Record<string, unknown>;

/** ファイルの情報。`parents` と `thumbnailLink` は、REST 版で求めたときだけ入る。 */
export type FileInfo = DriveMeta & { thumbnailLink?: string };

/** シート 1 枚の指し方。REST は名前で、MCP は番号で書くため、両方を渡す。 */
export interface SheetRef { sheetId: number; title: string }

/** ページの絵の大きさの、Google での名前（REST と MCP で同じ）。 */
export const THUMBNAIL_SIZES = { small: 'SMALL', large: 'WIDTH2000_PX' } as const;

/** 受け取った中身。 */
export type FileBytes = { bytes: Uint8Array } | { tooLarge: true };

/** ドライブのファイルの読み書きの口。 */
export interface GoogleFilesIo {
  /** ファイルの情報。`fields` は REST の書き方（MCP 版は使わず、いつも同じものを返す）。 */
  file(p: ConnectorPrincipal, id: string, fields: string): Promise<FileInfo | null>;
  copy(p: ConnectorPrincipal, id: string, name: string, fields: string): Promise<DriveMeta | null>;
  rename(p: ConnectorPrincipal, id: string, name: string, fields?: string): Promise<DriveMeta | null>;
  /** ごみ箱に移す。見つからなければ `false`。 */
  trash(p: ConnectorPrincipal, id: string): Promise<boolean>;
  /** 今のフォルダから、別のフォルダへ移す。 */
  moveInto(p: ConnectorPrincipal, id: string, folderId: string): Promise<void>;
  /** 別の形で受け取る（書き出し）。 */
  exportAs(p: ConnectorPrincipal, id: string, mime: string, max: number): Promise<FileBytes | null>;
  /** 縮小の絵などを、本人の許可で受け取る。持たない口では省く。 */
  picture?(p: ConnectorPrincipal, url: string, max: number): Promise<FileBytes | null>;

  /** HTML を取り込ませて文書を作る。入れるフォルダが無ければ `null`。 */
  importHtml(p: ConnectorPrincipal, d: { title: string; html: string; folderId: string | null }): Promise<DriveMeta | null>;
  /** 同じ文書に HTML を取り込ませ直す。持たない口では省く（本文を書き直して代える）。 */
  reimportHtml?(p: ConnectorPrincipal, id: string, d: { title: string; html: string }): Promise<DriveMeta | null>;
  /** 文書の本文の並び。 */
  docContent(p: ConnectorPrincipal, id: string, fields: string): Promise<DocContent[] | null>;
  updateDoc(p: ConnectorPrincipal, id: string, requests: GoogleRequest[]): Promise<Json | null>;

  newSheet(p: ConnectorPrincipal, title: string): Promise<{ id: string; url: string | null; first: SheetRef }>;
  sheet(p: ConnectorPrincipal, id: string, q: { fields: string; range?: string }): Promise<Json | null>;
  updateSheet(p: ConnectorPrincipal, id: string, requests: GoogleRequest[]): Promise<Json | null>;
  /** 左上から値を書く。**式として読ませない**。 */
  putValues(p: ConnectorPrincipal, id: string, sheet: SheetRef, values: (string | number)[][]): Promise<void>;
  /** 画面に表示されているとおりの文字で読む。 */
  values(p: ConnectorPrincipal, id: string, range: string): Promise<unknown[][]>;
  /** 末尾に行を足す。**式として読ませない**。足した行の数を返す。 */
  appendValues(p: ConnectorPrincipal, id: string, sheet: SheetRef, values: (string | number)[][]): Promise<number>;
  /** 印刷の体裁（`params`）で PDF を受け取る。持たない口では省く。 */
  printSheet?(p: ConnectorPrincipal, id: string, params: URLSearchParams, max: number): Promise<FileBytes | null>;

  /** 空のプレゼンテーションを作り、大きさと 1 枚目を返す。 */
  newSlides(p: ConnectorPrincipal, title: string): Promise<Json | null>;
  slides(p: ConnectorPrincipal, id: string, fields: string): Promise<Json | null>;
  updateSlides(p: ConnectorPrincipal, id: string, requests: GoogleRequest[]): Promise<Json | null>;
  /** ページの絵の URL（`small` は幅 200 画素の見本、`large` は幅 2,000 画素）。 */
  pagePicture(p: ConnectorPrincipal, id: string, pageId: string, size: 'small' | 'large'): Promise<string | null>;
  /** 画像を、本人のドライブで一時的に共有して渡す手段。持たない口では省く。 */
  tempImage?(p: ConnectorPrincipal): PublishImage;
  /** 会社のドメインへの共有を切り替える（`null` なら外す）。見つからなければ `false`。できない口では、わけを添えて断る。 */
  setDomain(p: ConnectorPrincipal, id: string, domain: string | null): Promise<boolean>;
  /** 会社のテンプレート（URL で登録したもの）を開けないときの、この口でのわけ。省けば REST のわけを使う。 */
  templateBlocked?(name: string): string;
}

/** 呼び出しに使うもの。接続口の組み立てより後に決まるため、呼ぶたびに引く。 */
type Ctx = () => { tokens: GoogleTokenSource; endpoints: GoogleApiEndpoints };

/** スプレッドシートの印刷の書き出し口（本物）。 */
const SHEETS_PRINT = 'https://docs.google.com/spreadsheets/d';

/** ファイルの情報と中身を 1 つにまとめて送る形（multipart）。 */
function multipart(metadata: object, mime: string, content: Uint8Array | string): { contentType: string; data: Uint8Array } {
  const boundary = `m2office-${Math.random().toString(36).slice(2)}`;
  const enc = new TextEncoder();
  return {
    contentType: `multipart/related; boundary=${boundary}`,
    data: Buffer.concat([
      enc.encode([
        `--${boundary}`, 'Content-Type: application/json; charset=UTF-8', '', JSON.stringify(metadata),
        `--${boundary}`, `Content-Type: ${mime}`, '', '',
      ].join('\r\n')),
      typeof content === 'string' ? enc.encode(content) : content,
      enc.encode(`\r\n--${boundary}--\r\n`),
    ]),
  };
}

/** REST 版の口を作る。 */
export function restFilesIo(ctx: Ctx): GoogleFilesIo {
  type Init = Parameters<typeof callGoogle>[4];
  const call = (label: GoogleApiName, base: 'drive' | 'driveUpload' | 'docs' | 'sheets' | 'slides') =>
    (p: ConnectorPrincipal, path: string, init?: Init) => callGoogle(ctx().tokens, p, label, `${ctx().endpoints[base]}${path}`, init);
  const drive = call('ドライブ', 'drive');
  const docs = call('ドキュメント', 'docs');
  const sheets = call('スプレッドシート', 'sheets');
  const slides = call('スライド', 'slides');
  const esc = encodeURIComponent;
  const FILE = 'id,name,mimeType,modifiedTime,webViewLink,trashed';
  const batch = (api: typeof docs, path: string) => (p: ConnectorPrincipal, id: string, requests: GoogleRequest[]) =>
    api(p, `/${path}/${esc(id)}:batchUpdate`, { method: 'POST', body: { requests } });

  return {
    file: async (p, id, fields) => (await drive(p, `/files/${esc(id)}?fields=${esc(fields)}`)) as FileInfo | null,
    copy: async (p, id, name, fields) => (await drive(p, `/files/${esc(id)}/copy?fields=${fields}`, { method: 'POST', body: { name } })) as DriveMeta | null,
    rename: async (p, id, name, fields) => (await drive(p, `/files/${esc(id)}${fields ? `?fields=${fields}` : ''}`, { method: 'PATCH', body: { name } })) as DriveMeta | null,
    trash: async (p, id) => !!(await drive(p, `/files/${esc(id)}`, { method: 'PATCH', body: { trashed: true } })),
    moveInto: async (p, id, folderId) => {
      const cur = (await drive(p, `/files/${id}?fields=parents`)) as { parents?: string[] } | null;
      const q = new URLSearchParams({ addParents: folderId, removeParents: (cur?.parents ?? []).join(','), fields: 'id' });
      await drive(p, `/files/${id}?${q}`, { method: 'PATCH', body: {} });
    },
    exportAs: (p, id, mime, max) => downloadGoogle(ctx().tokens, p, 'ドライブ', `${ctx().endpoints.drive}/files/${esc(id)}/export?mimeType=${esc(mime)}`, max),
    picture: (p, url, max) => downloadGoogle(ctx().tokens, p, 'ドライブ', url, max),

    importHtml: async (p, d) => (await callGoogle(ctx().tokens, p, 'ドキュメント', `${ctx().endpoints.driveUpload}/files?uploadType=multipart&fields=${FILE}`, {
      method: 'POST', raw: multipart({ name: d.title, mimeType: MIME.document, ...(d.folderId ? { parents: [d.folderId] } : {}) }, 'text/html; charset=UTF-8', d.html),
    })) as DriveMeta | null,
    reimportHtml: async (p, id, d) => (await callGoogle(ctx().tokens, p, 'ドキュメント', `${ctx().endpoints.driveUpload}/files/${esc(id)}?uploadType=multipart&fields=${FILE}`, {
      method: 'PATCH', raw: multipart({ name: d.title }, 'text/html; charset=UTF-8', d.html),
    })) as DriveMeta | null,
    docContent: async (p, id, fields) => {
      const d = await docs(p, `/documents/${esc(id)}?fields=${esc(`body(content(${fields}))`)}`);
      return d ? ((d['body']?.['content'] as DocContent[] | undefined) ?? []) : null;
    },
    updateDoc: batch(docs, 'documents'),

    newSheet: async (p, title) => {
      const made = await sheets(p, '/spreadsheets?fields=spreadsheetId,spreadsheetUrl,sheets.properties(sheetId,title)', { method: 'POST', body: { properties: { title } } });
      const first = (made?.['sheets'] as { properties?: { title?: string; sheetId?: number } }[] | undefined)?.[0]?.properties;
      return {
        id: String(made?.['spreadsheetId'] ?? ''), url: typeof made?.['spreadsheetUrl'] === 'string' ? made['spreadsheetUrl'] : null,
        first: { sheetId: Number(first?.sheetId ?? 0), title: first?.title ?? 'Sheet1' },
      };
    },
    sheet: (p, id, q) => sheets(p, `/spreadsheets/${esc(id)}?${new URLSearchParams({ ...(q.range ? { includeGridData: 'true', ranges: q.range } : {}), fields: q.fields })}`),
    updateSheet: batch(sheets, 'spreadsheets'),
    putValues: async (p, id, sheet, values) => {
      await sheets(p, `/spreadsheets/${esc(id)}/values/${esc(sheetRange(sheet.title, 'A1'))}?valueInputOption=RAW`, { method: 'PUT', body: { values } });
    },
    values: async (p, id, range) =>
      ((await sheets(p, `/spreadsheets/${esc(id)}/values/${esc(range)}?valueRenderOption=FORMATTED_VALUE&majorDimension=ROWS`))?.['values'] ?? []) as unknown[][],
    appendValues: async (p, id, sheet, values) => {
      const q = new URLSearchParams({ valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
      const res = await sheets(p, `/spreadsheets/${esc(id)}/values/${esc(sheetRange(sheet.title, 'A1'))}:append?${q}`, { method: 'POST', body: { values } });
      return Number((res?.['updates'] as { updatedRows?: number } | undefined)?.updatedRows ?? values.length);
    },
    printSheet: (p, id, params, max) => downloadGoogle(ctx().tokens, p, 'スプレッドシート', `${ctx().endpoints.sheetsPrint ?? SHEETS_PRINT}/${esc(id)}/export?${params}`, max),

    newSlides: (p, title) => slides(p, '/presentations', { method: 'POST', body: { title } }),
    slides: (p, id, fields) => slides(p, `/presentations/${esc(id)}?fields=${esc(fields)}`),
    updateSlides: batch(slides, 'presentations'),
    pagePicture: async (p, id, pageId, size) => {
      const t = await slides(p, `/presentations/${esc(id)}/pages/${esc(pageId)}/thumbnail?thumbnailProperties.mimeType=PNG&thumbnailProperties.thumbnailSize=${THUMBNAIL_SIZES[size]}`);
      return typeof t?.['contentUrl'] === 'string' ? t['contentUrl'] : null;
    },
    /**
     * 画像を、本人のドライブに置いて一時的にリンクで読めるようにする（ローカルの形。Google から M2Office に届かないため。第9.4.2節「段 2」）。
     * 貼り終えたら `done` でファイルごと消す。会社がリンクでの共有を禁じていれば、Google が断る（呼ぶ側が注意にする）。
     */
    tempImage: (p) => async (bytes, mimeType) => {
      const made = await callGoogle(ctx().tokens, p, 'ドライブ', `${ctx().endpoints.driveUpload}/files?uploadType=multipart&fields=id`, {
        method: 'POST', raw: multipart({ name: 'M2Office のスライドの画像（自動で消えます）', mimeType }, mimeType, bytes),
      });
      const fileId = String(made?.['id'] ?? '');
      if (!fileId) throw new Error('画像をドライブに置けませんでした');
      const remove = () => drive(p, `/files/${esc(fileId)}`, { method: 'DELETE' }).then(() => undefined).catch(() => undefined);
      try {
        await drive(p, `/files/${esc(fileId)}/permissions`, { method: 'POST', body: { type: 'anyone', role: 'reader' } });
      } catch (err) {
        await remove();
        throw err;
      }
      // ドライブの共有のリンクは、Google の側の都合で読めない形があるため、別の形も渡す
      return {
        url: `https://drive.google.com/uc?export=view&id=${esc(fileId)}`,
        alternates: [`https://lh3.googleusercontent.com/d/${esc(fileId)}`],
        done: remove,
      };
    },
    setDomain: async (p, id, domain) => {
      const list = await drive(p, `/files/${esc(id)}/permissions?fields=${esc('permissions(id,type,domain)')}`);
      if (!list) return false;
      const current = ((list['permissions'] as { id?: string; type?: string; domain?: string }[] | undefined) ?? []).filter((x) => x.type === 'domain');
      // 決めたドメイン以外の会社の共有は外す（ほかのドメインに出さない）
      for (const x of current) {
        if (x.id && x.domain !== domain) await drive(p, `/files/${esc(id)}/permissions/${esc(x.id)}`, { method: 'DELETE' });
      }
      if (domain && !current.some((x) => x.domain === domain)) {
        await drive(p, `/files/${esc(id)}/permissions?sendNotificationEmail=false`, {
          method: 'POST', body: { type: 'domain', domain, role: 'reader', allowFileDiscovery: false },
        });
      }
      return true;
    },
  };
}
