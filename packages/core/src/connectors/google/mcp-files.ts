/**
 * @file ドライブのファイルの読み書きの、MCP 版の口（仕様書 第14.3.6.5節、ADR-0199）。
 *
 * 文書の書式・表の見た目・スライドの組み立ては REST 版と同じもの（`googleDocs`・`googleSheets`・`googleSlides`）を使い、
 * ここは Google への届け方だけを受け持つ。ドライブの接続口（探す・読む・置く・共有）は、道具の形が違うので別に持つ。
 *
 * **MCP の道具に無いことは、REST で代わりに行わず、わけと代わりのやり方を添えて断る**（会社の全員への共有・共有の取りやめ・PDF の印刷の体裁など）。
 */

import { extractPdfText } from '../../files/pdf.js';
import { GoogleMcpToolError, type GoogleMcpClient } from '../../google/agent/client.js';
import { unlessAsked } from '../../google/agent/errors.js';
import type { GoogleMcpProduct } from '../../google/agent/products.js';
import { ConnectorUnavailableError, type ConnectorPrincipal, type DriveConnector, type DriveFile, type DrivePermission } from '../types.js';
import {
  DRIVE_DOWNLOAD_MAX_BYTES, DRIVE_READ_MAX_BYTES, EXPORT_FILE, MIME, quoteDriveQuery, toFile, type DriveMeta,
} from './drive.js';
import type { DocContent } from './doc-requests.js';
import { THUMBNAIL_SIZES, type FileBytes, type FileInfo, type GoogleFilesIo, type SheetRef } from './files-io.js';

type Json = Record<string, any>;

/** 1 回の要求で書くセルの数の上限。大きな表は分けて送る。 */
const CELLS_PER_REQUEST = 20_000;
/** 探すときに返す件数の上限（REST 版と同じ）。 */
const SEARCH_LIMIT_MAX = 50;

/** MCP の道具に無い操作の断り。`instead` は、代わりのやり方。 */
const cannot = (what: string, instead: string) =>
  new ConnectorUnavailableError('not-implemented', `${what}は、AI からは行えません（Google の決まりのため）。${instead}`);

/** 会社の全員への共有の断り。 */
const noDomainShare = () => cannot('会社の全員への共有', '画面の「会社で共有」のボタンか、Google ドライブの「共有」から行ってください');
/** 共有の取りやめの断り。 */
const noUnshare = () => cannot('共有の取りやめ', '画面の共有のボタンか、Google ドライブの「共有」から外してください');

/** Drive の MCP が返すファイル。 */
interface McpFile {
  id?: string; title?: string; mimeType?: string; modifiedTime?: string; viewUrl?: string; trashed?: boolean; viewedByMeTime?: string; fileSize?: string | number;
}

const toMeta = (f: McpFile): DriveMeta => ({
  id: f.id ?? '', ...(f.title !== undefined ? { name: f.title } : {}), ...(f.mimeType ? { mimeType: f.mimeType } : {}),
  ...(f.modifiedTime ? { modifiedTime: f.modifiedTime } : {}), ...(f.viewUrl ? { webViewLink: f.viewUrl } : {}), trashed: f.trashed === true,
});

/** 入れ子の中身（`content`）。文字の JSON で届いても読む。 */
function inner(res: Json | null, key: string): Json | null {
  if (!res) return null;
  const v = res[key] as unknown;
  if (typeof v === 'string') {
    try {
      const o = JSON.parse(v) as unknown;
      if (o && typeof o === 'object') return o as Json;
    } catch { /* 下で断る */ }
  }
  if (v && typeof v === 'object') return v as Json;
  throw new ConnectorUnavailableError('unreachable', 'Google から、読み取れない形の答えが返りました');
}

/**
 * REST の項目の書き方（`a(b,c(d)),e`）を、道の並び（`a.b`・`a.c.d`・`e`）に開く。
 *
 * @example fieldPaths('sheets(properties(sheetId,title))') // ['sheets.properties.sheetId', 'sheets.properties.title']
 */
export function fieldPaths(mask: string): string[] {
  const out: string[] = [];
  const stack: string[] = [];
  let word = '';
  const flush = () => {
    if (word.trim()) out.push([...stack, word.trim()].join('.'));
    word = '';
  };
  for (const ch of mask) {
    if (ch === '(') { stack.push(word.trim()); word = ''; }
    else if (ch === ')') { flush(); stack.pop(); }
    else if (ch === ',') flush();
    else word += ch;
  }
  flush();
  return out;
}

/** 見つからないときだけ `null` にする。ほかの失敗はそのまま伝える。 */
async function orNull<T>(call: Promise<T>): Promise<T | null> {
  try {
    return await call;
  } catch (err) {
    if (err instanceof GoogleMcpToolError && err.notFound) return null;
    throw err;
  }
}

/** 道具を呼ぶ口と、いくつかの共通の読み書き。 */
function drives(client: GoogleMcpClient) {
  const call = (p: ConnectorPrincipal, product: GoogleMcpProduct, tool: string, args: Json) => orNull(client.call(p, product, tool, args));
  const info = async (p: ConnectorPrincipal, id: string): Promise<McpFile | null> => {
    if (!id.trim()) return null;
    const f = await call(p, 'drive', 'get_file_metadata', { fileId: id, excludeContentSnippets: true }) as McpFile | null;
    return f?.id ? f : null;
  };
  /** ファイルを作る。入れるフォルダが見つからなければ `null`。 */
  const create = async (p: ConnectorPrincipal, args: Json): Promise<DriveMeta | null> => {
    const f = await call(p, 'drive', 'create_file', args) as McpFile | null;
    if (!f) return null;
    // 作られているのに ID を読めなければ、続きを書けない。もう一度作らないよう、できていることを伝える
    if (!f.id) throw new Error('ファイルは作られましたが、Google の答えを読み取れませんでした。ドライブを確かめてください');
    return toMeta(f);
  };
  const bytes = async (p: ConnectorPrincipal, id: string, max: number, mime?: string): Promise<FileBytes | null> => {
    try {
      const got = await orNull(client.file(p, 'drive', 'download_file_content', { fileId: id, ...(mime ? { exportMimeType: mime } : {}) }));
      return got && (got.byteLength > max ? { tooLarge: true } : { bytes: got });
    } catch (err) {
      // Google の書き出しの上限（10 MB）を超えたとき
      if (err instanceof GoogleMcpToolError && /exportSizeLimitExceeded|too large to be exported/i.test(err.message)) return { tooLarge: true };
      throw err;
    }
  };
  return { call, info, create, bytes };
}

/** セル 1 つ。文字は文字として渡し、**式として読ませない**（不変則 I-6）。空なら空のセル。 */
const cell = (v: string | number) => (v === '' ? {} : { userEnteredValue: typeof v === 'number' ? { numberValue: v } : { stringValue: v } });

/** 文書・表・スライドの、MCP 版の口を作る。 */
export function mcpFilesIo(client: GoogleMcpClient): GoogleFilesIo {
  const { call, info, create, bytes } = drives(client);
  const updateSheet = async (p: ConnectorPrincipal, id: string, requests: Json[]) => {
    const res = await call(p, 'sheets', 'update_spreadsheet', { spreadsheetId: id, requests });
    // 書いたあとの答えが読めなくても、失敗とは伝えない（`client.ts` の決まり）
    return res && (res['content'] ? inner(res, 'content') : res);
  };
  const sheet = async (p: ConnectorPrincipal, id: string, q: { fields: string; range?: string }) =>
    inner(await call(p, 'sheets', 'get_spreadsheet', {
      spreadsheetId: id, fields: fieldPaths(q.fields), ...(q.range ? { includeGridData: true, ranges: [q.range] } : {}),
    }), 'content');

  return {
    file: async (p, id) => {
      const f = await info(p, id);
      return f && toMeta(f) as FileInfo;
    },
    copy: async (p, id, name) => {
      const f = await call(p, 'drive', 'copy_file', { fileId: id, title: name }) as McpFile | null;
      return f && toMeta(f);
    },
    rename: async (p, id, name) => {
      const f = await call(p, 'drive', 'update_file', { fileId: id, title: name }) as McpFile | null;
      return f?.id ? toMeta(f) : null;
    },
    trash: async (p, id) => !!(await call(p, 'drive', 'trash_file', { fileId: id })),
    moveInto: async (p, id, folderId) => { await client.call(p, 'drive', 'update_file', { fileId: id, parentId: folderId }); },
    exportAs: (p, id, mime, max) => bytes(p, id, max, mime),

    importHtml: (p, d) => create(p, { title: d.title, textContent: d.html, contentMimeType: 'text/html', ...(d.folderId ? { parentId: d.folderId } : {}) }),
    docContent: async (p, id) => {
      const d = inner(await call(p, 'docs', 'read_doc', { documentId: id }), 'content');
      if (!d) return null;
      const body = (d['body'] ?? (d['tabs'] as Json[] | undefined)?.[0]?.['documentTab']?.['body']) as { content?: DocContent[] } | undefined;
      if (!Array.isArray(body?.content)) throw new ConnectorUnavailableError('unreachable', 'Google ドキュメントの本文を読み取れませんでした');
      return body.content;
    },
    updateDoc: (p, id, requests) => call(p, 'docs', 'update_doc', { documentId: id, requests }),

    newSheet: async (p, title) => {
      const made = await create(p, { title, contentMimeType: MIME.spreadsheet });
      if (!made) return { id: '', url: null, first: { sheetId: 0, title: '' } };
      const got = await sheet(p, made.id, { fields: 'sheets(properties(sheetId,title))' });
      const first = (got?.['sheets'] as { properties?: Partial<SheetRef> }[] | undefined)?.[0]?.properties;
      return { id: made.id, url: made.webViewLink ?? null, first: { sheetId: Number(first?.sheetId ?? 0), title: first?.title ?? 'Sheet1' } };
    },
    sheet,
    updateSheet,
    putValues: async (p, id, ref, values) => {
      const columns = Math.max(1, ...values.map((r) => r.length));
      // セルの書き込みは、値の書き込みと違って表を広げない。足りなければ先に広げる
      const got = await sheet(p, id, { fields: 'sheets(properties(sheetId,gridProperties(rowCount,columnCount)))' });
      const grid = (got?.['sheets'] as { properties?: { sheetId?: number; gridProperties?: { rowCount?: number; columnCount?: number } } }[] | undefined)
        ?.find((s) => Number(s.properties?.sheetId ?? 0) === ref.sheetId)?.properties?.gridProperties;
      const rowCount = Number(grid?.rowCount ?? 0);
      const columnCount = Number(grid?.columnCount ?? 0);
      const widen = rowCount < values.length || columnCount < columns ? [{
        updateSheetProperties: {
          properties: { sheetId: ref.sheetId, gridProperties: { rowCount: Math.max(rowCount, values.length), columnCount: Math.max(columnCount, columns) } },
          fields: 'gridProperties(rowCount,columnCount)',
        },
      }] : [];
      const step = Math.max(1, Math.floor(CELLS_PER_REQUEST / columns));
      for (let at = 0; at < values.length; at += step) {
        await updateSheet(p, id, [
          ...(at === 0 ? widen : []),
          {
            updateCells: {
              start: { sheetId: ref.sheetId, rowIndex: at, columnIndex: 0 }, fields: 'userEnteredValue',
              rows: values.slice(at, at + step).map((r) => ({ values: r.map(cell) })),
            },
          },
        ]);
      }
    },
    values: async (p, id, range) => ((await call(p, 'sheets', 'get_values', { spreadsheetId: id, range }))?.['values'] ?? []) as unknown[][],
    appendValues: async (p, id, ref, values) => {
      const res = await updateSheet(p, id, [{ appendCells: { sheetId: ref.sheetId, fields: 'userEnteredValue', rows: values.map((r) => ({ values: r.map(cell) })) } }]);
      return res ? values.length : 0;
    },

    newSlides: async (p, title) => {
      const made = await create(p, { title, contentMimeType: MIME.presentation });
      if (!made) return null;
      const got = inner(await call(p, 'slides', 'read_presentation', { presentationId: made.id, fields: ['pageSize', 'slides.objectId'] }), 'content');
      return { ...got, presentationId: made.id };
    },
    slides: async (p, id, fields) => inner(await call(p, 'slides', 'read_presentation', { presentationId: id, fields: fieldPaths(fields) }), 'content'),
    updateSlides: (p, id, requests) => call(p, 'slides', 'update_presentation', { presentationId: id, requests }),
    pagePicture: async (p, id, pageId, size) => {
      const t = await call(p, 'slides', 'read_slide_page_thumbnail', {
        presentationId: id, pageId, thumbnailProperties: { mimeType: 'PNG', thumbnailSize: THUMBNAIL_SIZES[size] },
      });
      return typeof t?.['contentUrl'] === 'string' ? t['contentUrl'] : null;
    },
    setDomain: async (_p, _id, domain) => { throw domain ? noDomainShare() : noUnshare(); },
    templateBlocked: (name) =>
      `会社のテンプレート「${name}」は、AI のための Google の接続では開けませんでした。Google スライドのテーマとして選び直すと使えることがあります`,
  };
}

/** ドライブの接続口の MCP 版を作る。見えるのは、AI のための接続で作ったファイルと、本人が選んだファイルだけ（`drive.file`）。 */
export function mcpDrive(client: GoogleMcpClient): DriveConnector {
  const { call, info, create, bytes } = drives(client);
  /** 見えるファイル。見つからない・ごみ箱なら `null`。 */
  const seen = async (p: ConnectorPrincipal, id: string): Promise<McpFile | null> => {
    const f = await info(p, id);
    return f && !f.trashed ? f : null;
  };
  const asFile = (f: McpFile): DriveFile => toFile(toMeta(f));
  const search = (p: ConnectorPrincipal, args: Json) => client.call(p, 'drive', 'search_files', { excludeContentSnippets: true, ...args });

  return {
    search: async (p, q) => {
      const words = q.query.trim();
      const res = await search(p, {
        query: `trashed = false${words ? ` and title contains ${quoteDriveQuery(words)}` : ''}`, orderBy: 'modifiedTime desc',
        pageSize: Math.min(Math.max(q.limit ?? 20, 1), SEARCH_LIMIT_MAX),
      });
      return ((res['files'] ?? []) as McpFile[]).map(asFile);
    },

    read: async (p, fileId) => {
      const f = await seen(p, fileId);
      if (!f?.id || f.mimeType === MIME.folder) return null;
      const file = asFile(f);
      const google = f.mimeType === MIME.document || f.mimeType === MIME.presentation || f.mimeType === MIME.spreadsheet;
      const plain = /^text\//.test(f.mimeType ?? '');
      if (!google && !plain && f.mimeType !== MIME.pdf) {
        const why = f.mimeType === MIME.form ? 'フォームは文字で読めません' : `この種類のファイル（${f.mimeType ?? '不明'}）は文字で読めません`;
        return { file, text: `（${why}）` };
      }
      const tooLarge = { file, text: `（ファイルが大きすぎるため読みませんでした。${DRIVE_READ_MAX_BYTES / 1024 / 1024} MB までです）` };
      if (google) {
        const got = await call(p, 'drive', 'read_file_content', { fileId: f.id });
        if (!got) return null;
        if (typeof got['fileContent'] !== 'string' || got['textFormattingNotSupported'] === true) return { file, text: '（中身を文字で読めませんでした）' };
        return { file, text: got['fileContent'] };
      }
      if (Number(f.fileSize ?? 0) > DRIVE_READ_MAX_BYTES) return tooLarge;
      // PDF は、道具が文字にすると途中のページで切れても分からないため、中身を受け取って読む（REST 版と同じ）
      const got = await bytes(p, f.id, DRIVE_READ_MAX_BYTES);
      if (!got) return null;
      if ('tooLarge' in got) return tooLarge;
      if (plain) return { file, text: new TextDecoder('utf-8').decode(got.bytes).replace(/^\uFEFF/, '') };
      return { file, text: await pdfText(got.bytes) };
    },

    createFolder: async (p, input) => {
      const made = await create(p, { title: input.name, contentMimeType: MIME.folder, ...(input.parentId ? { parentId: input.parentId } : {}) });
      if (!made) throw new Error('親のフォルダが見つかりません');
      return toFile({ mimeType: MIME.folder, ...made });
    },

    upload: async (p, input) => {
      if (input.bytes.length > DRIVE_DOWNLOAD_MAX_BYTES) {
        throw new ConnectorUnavailableError('not-implemented', `大きいファイル（${DRIVE_DOWNLOAD_MAX_BYTES / 1024 / 1024} MB を超えるもの）は、AI からは Google ドライブに置けません`);
      }
      const made = await create(p, {
        title: input.name, base64Content: Buffer.from(input.bytes).toString('base64'), contentMimeType: input.mimeType, disableConversionToGoogleType: true,
        ...(input.parentId ? { parentId: input.parentId } : {}),
      });
      if (!made) throw new Error('入れるフォルダが見つかりません');
      return toFile(made);
    },

    download: async (p, fileId) => {
      const f = await seen(p, fileId);
      if (!f?.id || f.mimeType === MIME.folder) return null;
      const as = f.mimeType ? EXPORT_FILE[f.mimeType] : undefined;
      const over = Number(f.fileSize ?? 0) > DRIVE_DOWNLOAD_MAX_BYTES;
      // 録音は REST では 200 MB まで受け取れる。文字に直して届く MCP では受け取れないので、上限の違いを伝える
      if (over && f.mimeType?.startsWith('audio/')) {
        throw cannot(`${DRIVE_DOWNLOAD_MAX_BYTES / 1024 / 1024} MB を超える録音をドライブから受け取ること`, 'パソコンに保存してから、ファイルを直接渡してください');
      }
      if (over) return { tooLarge: true as const };
      const got = await bytes(p, f.id, DRIVE_DOWNLOAD_MAX_BYTES, as);
      if (!got) return null;
      if ('tooLarge' in got) return got;
      return { file: asFile(f), mimeType: as ?? f.mimeType ?? 'application/octet-stream', bytes: got.bytes };
    },

    get: async (p, fileId) => {
      const f = await seen(p, fileId);
      return f && asFile(f);
    },

    viewedSince: async (p, since, limit) => {
      const out: { id: string; viewedAt: string }[] = [];
      let pageToken = '';
      do {
        const res = await search(p, {
          query: `trashed = false and viewedByMeTime > '${(since ?? '1970-01-01T00:00:00Z').replace(/'/g, '')}'`, orderBy: 'viewedByMeTime desc',
          pageSize: Math.min(100, Math.max(1, limit - out.length)), ...(pageToken ? { pageToken } : {}),
        });
        for (const f of (res['files'] ?? []) as McpFile[]) if (f.id && f.viewedByMeTime) out.push({ id: f.id, viewedAt: new Date(f.viewedByMeTime).toISOString() });
        pageToken = String(res['nextPageToken'] ?? '');
      } while (pageToken && out.length < limit);
      return out.slice(0, limit);
    },

    trash: async (p, fileId) => {
      const f = await seen(p, fileId);
      return !!f?.id && !!(await call(p, 'drive', 'trash_file', { fileId: f.id }));
    },

    share: async (p, s) => {
      const f = await seen(p, s.fileId);
      if (!f?.id) return null;
      const sharedWith: string[] = [];
      for (const email of s.emails.map((e) => e.trim()).filter(Boolean)) {
        // 指定した人にだけ。リンクによる公開（permissionId: anyoneWithLink）は使わない（仕様書 第9.4.4節）
        await client.call(p, 'drive', 'share_file', { fileId: f.id, emailAddress: email, role: s.role });
        sharedWith.push(email);
      }
      return { fileId: f.id, sharedWith };
    },
    shareWithDomain: async () => { throw noDomainShare(); },
    unshare: async () => { throw noUnshare(); },

    // 読めなければ `null`（呼ぶ側は社外とみなす。第52.5節）。Google の問いだけは伝える
    permissions: async (p, fileId) => {
      const res = await call(p, 'drive', 'get_file_permissions', { fileId }).catch(unlessAsked(null));
      if (!res) return null;
      return ((res['permissions'] ?? []) as { id?: string; type?: string; emailAddress?: string; displayName?: string; role?: string }[])
        // 種類の分からない相手（Chat のスペースなど）は、社外に届くものとして扱う
        .map((x): DrivePermission => ({
          type: x.type === 'user' || x.type === 'group' || x.type === 'domain' ? x.type : 'anyone',
          email: x.emailAddress?.toLowerCase() ?? null, domain: x.type === 'domain' ? x.displayName?.toLowerCase().replace(/\.$/, '') ?? null : null, role: x.role ?? '',
        }));
    },

    replace: async (p, fileId, input) => {
      const f = await seen(p, fileId);
      if (!f?.id) return null;
      const res = await call(p, 'drive', 'upload_file_revision', {
        fileId: f.id, base64Content: Buffer.from(input.bytes).toString('base64'), contentMimeType: input.mimeType,
      });
      return res && { ...asFile(f), ...(typeof res['modifiedTime'] === 'string' ? { modifiedAt: res['modifiedTime'] } : {}) };
    },
  };
}

/** PDF の文字。取り出せなかったところも書く。 */
export async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdf = await extractPdfText(bytes);
  return [
    pdf.pages.map((pg) => pg.text).join('\n\n').trim(),
    pdf.textlessPages.length > 0 ? `\n\n（文字を取り出せなかったページ: ${pdf.textlessPages.join('・')}）` : '',
    pdf.pageCount > pdf.pages.length ? `\n\n（先頭の ${pdf.pages.length} ページだけを読みました。全 ${pdf.pageCount} ページ）` : '',
  ].join('');
}
