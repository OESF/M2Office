/**
 * @file 画面の報告の書き出し（仕様書 第52章、ADR-0158）。報告を Google ドキュメント・スプレッドシート・PDF・Word・Excel にして、
 * 本人の Google ドライブ（既定の置き場か選んだフォルダ）に置くか、手元に落とす。
 *
 * 中身は M2Office が持つ報告から作る（`content.ts`）。置き場が社外に届くなら、本人がもう一度押したときだけ置く（承認ゲート。第52.5節）。
 * PDF・Word・Excel は、Google ドキュメント（表はスプレッドシート）を作って Google に変換させ、途中のファイルはゴミ箱に入れる（Q-427）。
 * 見た目は会社の見た目の主の色で付ける（題名の帯・見出し・表の見出しの行。表の頭書きと注は 2 枚目のシート。第52.3.1節）。
 * 同じ報告・同じ形・同じ置き場なら、同じファイルの中身を入れ替える。人が手を入れた後なら、上書きせずに新しいファイルにする（第52.6節）。
 */

import { randomUUID } from 'node:crypto';
import {
  EXPORT_FORMATS_OF, EXPORT_FORMAT_LABELS, EXPORT_ROOT_FOLDER, EXPORT_SOURCE_KINDS, EXPORT_SOURCE_LABELS,
  type ExportDestination, type ExportExternalView, type ExportFormat, type ExportOptionsView, type ExportRequest, type ExportResultView,
  type CompanyDesignTokens, type ExportSourceKind,
} from '@m2office/shared';
import type { Repository } from '../repository/types.js';
import { ConnectorUnavailableError, agentGoogleGrant, byPerson, type ConnectorPrincipal, type DriveFile, type DrivePermission, type WorkspaceConnector } from '../connectors/types.js';
import { unlessAsked } from '../google/agent/errors.js';
import { rememberForResume, withoutGoogleQuestions } from '../google/agent/scope.js';
import { HAND_EDIT_GRACE_MS } from '../slides/decks.js';
import { jpDate, type ExportContent } from './content.js';
import { reportDocHtml, reportPalette, reportSheetLayout, type ReportPalette } from './look.js';
import type { ReportExportRecord, ReportExportStore } from './store.js';

/** 書き出す人。 */
export interface ExportViewer {
  tenantId: string;
  userId: string;
  roles: readonly string[];
}

/** 報告の中身を引く（種類ごと。見られない・無ければ理由）。API とワーカーが、持っているサービスで作って渡す。 */
export type ExportSourceResolver = (
  who: ExportViewer, source: { kind: ExportSourceKind; id: string; part?: string },
) => Promise<ExportContent | { error: string; status: 403 | 404 }>;

export interface ReportExportServiceDeps {
  repo: Repository;
  connector: WorkspaceConnector;
  store: ReportExportStore;
  resolve: ExportSourceResolver;
  /** 会社の画面の入口（M2Office へのリンクに使う。無ければリンクを入れない）。 */
  appOrigin?: (tenantId: string) => Promise<string | null>;
  /** フォルダを選べるか（会社がファイル選びの API キーを登録しているか。第52.4節）。 */
  canPickFolder?: (who: ExportViewer) => Promise<boolean>;
  /** 会社の見た目の色（第46章）。無ければ標準の紺で作る（第52.3.1節）。 */
  design?: (tenantId: string) => Promise<Pick<CompanyDesignTokens['colors'], 'primary'> | null>;
  now?: () => Date;
}

/** 書き出しの結果。 */
export type ExportOutcome =
  | { kind: 'done'; result: ExportResultView }
  | { kind: 'download'; bytes: Uint8Array; filename: string; mimeType: string; result: ExportResultView }
  /** 置き場が社外に届く。本人がもう一度押せば置く（第52.5節） */
  | { kind: 'external'; external: ExportExternalView }
  | { kind: 'error'; status: 400 | 403 | 404 | 409; error: string };

const MIME: Record<'pdf' | 'docx' | 'xlsx', string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** ファイルの名前に使えない文字を除く。 */
const safeName = (s: string) => s.replace(/[\\/:*?"<>|\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'M2Office の報告';

/** 個人向けの Google アカウントのドメイン（会社のドメインとみなさない）。 */
const CONSUMER_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

/**
 * 共有から、社外の誰が見られるかをまとめる（第52.5節）。
 *
 * @param perms 共有。読めなければ `null`（社外とみなす）
 * @param domain 会社のドメイン（分からなければ `null`。そのときは本人以外の人とドメインの共有をみな社外とみなす）
 * @param selfEmail 本人のメールアドレス（本人の共有は数えない）
 * @returns 社外に届かなければ `null`
 */
export function externalReach(
  perms: DrivePermission[] | null, domain: string | null, selfEmail: string | null, folderName: string,
): ExportExternalView | null {
  if (perms === null) return { folderName, people: 0, domains: [], anyone: false, unknown: true };
  const d = domain && !CONSUMER_DOMAINS.has(domain) ? domain.toLowerCase() : null;
  const self = selfEmail?.toLowerCase() ?? null;
  let people = 0;
  const domains = new Set<string>();
  let anyone = false;
  for (const x of perms) {
    if (x.type === 'anyone') anyone = true;
    else if (x.type === 'domain') {
      if (!d || x.domain !== d) domains.add(x.domain ?? '不明なドメイン');
    } else {
      const email = x.email ?? '';
      if (email && email === self) continue;
      const at = email.split('@')[1] ?? '';
      if (!d || at !== d) people++;
    }
  }
  return people || domains.size || anyone ? { folderName, people, domains: [...domains], anyone, unknown: false } : null;
}

/** 書き出しのサービス。 */
export class ReportExportService {
  constructor(private readonly deps: ReportExportServiceDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** 本人が Google ドライブに書き出せるか（`drive.file` でつないでいるか。見本の接続口ならできる）。画面から頼んだときは今の接続、AI のときは AI のための許可を見る。 */
  async canUseDrive(who: ExportViewer, via: 'screen' | 'agent' = 'screen'): Promise<boolean> {
    if (this.deps.connector.sourceFor(who.tenantId) === 'mock') return true;
    const { repo, connector } = this.deps;
    const conn = await (via === 'screen' ? repo.getGoogleConnection(who.tenantId, who.userId) : agentGoogleGrant(connector, repo, who)).catch(() => null);
    return !!conn && conn.scopes.includes('drive.file');
  }

  /**
   * その報告で選べる形・前回の選び方・書き出し済みのファイル（第52.12節 `GET /v1/exports/options`）。
   *
   * @remarks 報告を見られない人には、中身を引けないので 403・404 を返す
   */
  async options(who: ExportViewer, kind: string, id: string): Promise<ExportOptionsView | { error: string; status: 400 | 403 | 404 }> {
    if (!isKind(kind)) return { error: '書き出せない種類です', status: 400 };
    const content = await this.deps.resolve(who, { kind, id });
    if ('error' in content) return content;
    const [prefs, previous, canUseDrive, canPickFolder] = await Promise.all([
      this.deps.store.prefs(who.tenantId, who.userId, kind),
      this.deps.store.previous(who.tenantId, who.userId, kind, id, 3),
      this.canUseDrive(who),
      this.deps.canPickFolder ? this.deps.canPickFolder(who).catch(() => false) : Promise.resolve(false),
    ]);
    const formats = EXPORT_FORMATS_OF[kind];
    const format = prefs && formats.includes(prefs.format) ? prefs.format : formats[0]!;
    return {
      formats,
      last: { format, destination: prefs?.destination ?? (canUseDrive ? 'default' : 'download'), folderId: prefs?.folderId ?? null, folderName: prefs?.folderName ?? '' },
      canPickFolder: canUseDrive && canPickFolder,
      canUseDrive,
      previous: previous.map((r) => ({ name: r.fileName, url: r.url, format: r.format, at: r.writtenAt })),
    };
  }

  /**
   * 書き出す（第52.12節 `POST /v1/exports`）。
   *
   * @param via 頼んだ道（`screen` は画面、`secretary` は秘書の道具。社外に届く置き場の確かめの記録に使う）
   * @remarks 危険度: 本人のドライブにファイルを作る（社内の書き込み）。社外に届く置き場は `confirmExternal` が無ければ置かない
   */
  async export(who: ExportViewer, req: ExportRequest, via: 'screen' | 'secretary' = 'screen'): Promise<ExportOutcome> {
    const kind = req.source?.kind;
    if (!isKind(kind)) return { kind: 'error', status: 400, error: '書き出せない種類です' };
    const id = String(req.source.id ?? '');
    const part = String(req.source.part ?? '');
    const formats = EXPORT_FORMATS_OF[kind];
    if (!formats.includes(req.format)) return { kind: 'error', status: 400, error: `この報告は ${EXPORT_FORMAT_LABELS[req.format] ?? 'その形'} に書き出せません` };
    const dest: ExportDestination = req.destination ?? { kind: 'default' };
    if (dest.kind === 'download' && (req.format === 'gdoc' || req.format === 'gsheet')) {
      return { kind: 'error', status: 400, error: 'Google ドキュメントとスプレッドシートはドライブに置きます' };
    }
    const content = await this.deps.resolve(who, { kind, id, ...(part ? { part } : {}) });
    if ('error' in content) return { kind: 'error', status: content.status, error: content.error };
    if (!(await this.canUseDrive(who, via === 'screen' ? 'screen' : 'agent'))) {
      return { kind: 'error', status: 409, error: 'Google ドライブにつないでいません。個人設定の「Google 連携」で Google につないでください' };
    }
    const self: ConnectorPrincipal = { tenantId: who.tenantId, userId: who.userId };
    const p = via === 'screen' ? byPerson(self) : self;
    try {
      if (dest.kind === 'download') return await this.download(who, p, kind, id, part, req.format as 'pdf' | 'docx' | 'xlsx', content);
      // 置き場（既定か選んだフォルダ）。選んだフォルダが消えた・見られなければ既定に戻して伝える（第52.4節）
      let note: string | undefined;
      let folder = dest.kind === 'folder' && dest.folderId ? await this.deps.connector.drive.get(p, dest.folderId).catch(unlessAsked(null)) : null;
      if (dest.kind === 'folder' && (!folder || folder.kind !== 'folder')) {
        note = '選んだフォルダが見つからないため、既定の置き場に書き出しました';
        folder = null;
      }
      folder ??= await this.defaultFolder(who, p, kind);
      const reach = await this.reach(who, p, folder);
      if (reach && !req.confirmExternal) return { kind: 'external', external: reach };
      const result = await this.write(who, p, kind, id, part, req.format, content, folder, !!reach);
      if (note) result.note = result.note ? `${note}。${result.note}` : note;
      await this.deps.store.savePrefs(who.tenantId, who.userId, kind, {
        format: req.format, destination: dest.kind === 'folder' && !note ? 'folder' : 'default',
        folderId: dest.kind === 'folder' && !note ? folder.id : null, folderName: dest.kind === 'folder' && !note ? folder.name : '',
      });
      await this.audit(who, kind, id, req.format, folder.name, !!reach, via, result.name);
      return { kind: 'done', result };
    } catch (err) {
      if (err instanceof ConnectorUnavailableError || err instanceof ExportError) return { kind: 'error', status: 409, error: err.message };
      throw err;
    }
  }

  /**
   * 書き出す前の確かめ（秘書の道具の承認の前。仕様書 第52.8節）。報告を見られるか・置き場がどこで社外に届くかを読むだけで、
   * フォルダもファイルも作らない。
   *
   * @param folderName 名前で頼まれたフォルダ（M2Office が作ったフォルダと、前に選んだフォルダから探す）
   */
  async inspect(
    who: ExportViewer, req: Omit<ExportRequest, 'destination'>, folderName?: string,
  ): Promise<{ ok: true; title: string; folder: { id: string | null; name: string }; external: ExportExternalView | null } | { ok: false; error: string }> {
    const kind = req.source?.kind;
    if (!isKind(kind)) return { ok: false, error: '書き出せない種類です' };
    if (!EXPORT_FORMATS_OF[kind].includes(req.format)) return { ok: false, error: `この報告は ${EXPORT_FORMAT_LABELS[req.format] ?? 'その形'} に書き出せません` };
    const content = await this.deps.resolve(who, { kind, id: String(req.source.id ?? ''), ...(req.source.part ? { part: req.source.part } : {}) });
    if ('error' in content) return { ok: false, error: content.error };
    if (!(await this.canUseDrive(who, 'agent'))) return { ok: false, error: 'Google ドライブにつないでいません。個人設定の「Google 連携」で Google につないでください' };
    const p: ConnectorPrincipal = { tenantId: who.tenantId, userId: who.userId };
    try {
      let folder: DriveFile | null = null;
      if (folderName?.trim()) {
        folder = await this.findFolder(who, p, kind, folderName.trim());
        if (!folder) return { ok: false, error: `フォルダ「${folderName.trim()}」が見つかりません。画面の「書き出す」の横の印から「フォルダを選ぶ」で選んでください` };
      } else {
        const prefs = await this.deps.store.prefs(who.tenantId, who.userId, kind);
        if (prefs?.destination === 'folder' && prefs.folderId) folder = await this.deps.connector.drive.get(p, prefs.folderId).catch(unlessAsked(null));
        if (!folder) {
          const known = await this.deps.store.folder(who.tenantId, who.userId, kind);
          folder = known ? await this.deps.connector.drive.get(p, known).catch(unlessAsked(null)) : null;
        }
      }
      // 既定の置き場がまだ無ければ、作るのは本人のマイドライブで、共有していない（社内）
      if (!folder) return { ok: true, title: content.title, folder: { id: null, name: `${EXPORT_ROOT_FOLDER}／${EXPORT_SOURCE_LABELS[kind]}` }, external: null };
      return { ok: true, title: content.title, folder: { id: folder.id, name: folder.name }, external: await this.reach(who, p, folder) };
    } catch (err) {
      if (err instanceof ConnectorUnavailableError) return { ok: false, error: err.message };
      throw err;
    }
  }

  /** 名前でフォルダを探す（前に選んだフォルダ・M2Office が作ったフォルダ。`drive.file` のため、ほかは見えない）。 */
  private async findFolder(who: ExportViewer, p: ConnectorPrincipal, kind: ExportSourceKind, name: string): Promise<DriveFile | null> {
    const prefs = await this.deps.store.prefs(who.tenantId, who.userId, kind);
    if (prefs?.folderId && prefs.folderName === name) {
      const f = await this.deps.connector.drive.get(p, prefs.folderId).catch(unlessAsked(null));
      if (f?.kind === 'folder') return f;
    }
    const hits = await this.deps.connector.drive.search(p, { query: name, limit: 20 }).catch(unlessAsked<DriveFile[]>([]));
    return hits.find((f) => f.kind === 'folder' && f.name === name) ?? hits.find((f) => f.kind === 'folder' && f.name.includes(name)) ?? null;
  }

  /** 書き出しの中身（頭書き・本文・リンク）を、文書の Markdown か表にする。 */
  /** 頭書きの 1 行（会社名・作った日・作った機能）。 */
  private metaLine(feature: string, head: Head): string {
    return `${head.company ? `${head.company}　` : ''}${jpDate(this.now().toISOString())} 作成（M2Office の${feature}）`;
  }

  /** 文書の本文（Markdown。見本の接続口と、HTML を使えないときに残す文）。 */
  private docBody(content: Extract<ExportContent, { kind: 'doc' }>, head: Head): string {
    const lines = [this.metaLine(content.feature, head), ...(content.ai ? [AI_NOTICE] : [])];
    const link = this.link(head.origin, content.path);
    return [...lines, '', content.body.trim(), ...(link ? ['', `M2Office で開く: ${link}`] : [])].join('\n');
  }

  /** 文書の HTML（題名の帯・頭書き・AI の断りの囲み・本文・末尾のリンク。第52.3.1節）。 */
  private docHtml(content: Extract<ExportContent, { kind: 'doc' }>, head: Head): string {
    return reportDocHtml({
      title: content.title, meta: this.metaLine(content.feature, head), notice: content.ai ? AI_NOTICE : null,
      body: content.body.trim(), link: this.link(head.origin, content.path),
    }, head.palette);
  }

  /** 表（1 枚目のシートは表だけ）と、2 枚目のシート「この表について」の文。 */
  private tableRows(content: Extract<ExportContent, { kind: 'table' }>, head: Head): { columns: string[]; rows: string[][]; about: string[] } {
    // 表の頭は 1 行目に列名を置く決まり（第14.3.4節）。頭書き・注・リンクは 2 枚目のシートに置く（第52.3.1節）
    const width = content.columns.length;
    const pad = (cells: string[]) => [...cells, ...Array(Math.max(0, width - cells.length)).fill('')];
    const link = this.link(head.origin, content.path);
    const about = [
      content.title, this.metaLine(content.feature, head),
      ...(content.ai ? [AI_NOTICE] : []),
      ...content.notes,
      ...(link ? [`M2Office で開く: ${link}`] : []),
    ];
    return { columns: content.columns, rows: content.rows.map(pad), about };
  }

  private link(origin: string | null, path: string | null): string | null {
    const o = origin?.replace(/\/+$/, '');
    return o && path ? `${o}${path}` : null;
  }

  /** 頭書きに入れる会社名と、M2Office へのリンクの入口。 */
  private async company(tenantId: string): Promise<Head> {
    const [s, origin, colors] = await Promise.all([
      Promise.resolve().then(() => this.deps.repo.getTenantSettings(tenantId)).catch(() => null),
      this.deps.appOrigin ? this.deps.appOrigin(tenantId).catch(() => null) : Promise.resolve(null),
      this.deps.design ? this.deps.design(tenantId).catch(() => null) : Promise.resolve(null),
    ]);
    return { company: s?.company?.shortName?.trim() || s?.company?.legalName?.trim() || '', origin, palette: reportPalette(colors) };
  }

  /** Google ドキュメントかスプレッドシートを作る（置き場を指定）。 */
  private async createNative(p: ConnectorPrincipal, content: ExportContent, company: Head, title: string, folderId: string | null): Promise<DriveFile> {
    if (content.kind === 'doc') {
      return this.deps.connector.docs.create(p, { title, body: this.docBody(content, company), html: this.docHtml(content, company), folderId });
    }
    const t = this.tableRows(content, company);
    return this.deps.connector.sheets.create(p, { title, columns: t.columns, rows: t.rows, folderId, report: reportSheetLayout(company.palette, t.about) });
  }

  /** Google に変換させる（途中のファイルは置き場の外に作り、すぐゴミ箱に入れる。Q-427）。 */
  private async convert(p: ConnectorPrincipal, content: ExportContent, company: Head, title: string, format: 'pdf' | 'docx' | 'xlsx'): Promise<Uint8Array> {
    const tmp = await this.createNative(p, content, company, `${title}（変換用）`, null);
    try {
      const got = content.kind === 'doc'
        ? await this.deps.connector.docs.export(p, tmp.id, format === 'pdf' ? 'pdf' : 'docx')
        : await this.deps.connector.sheets.export(p, tmp.id, format === 'pdf' ? 'pdf' : 'xlsx', { report: true });
      if (got === 'too-large') throw new ExportError('大きすぎて Google で変換できませんでした。Google ドキュメントかスプレッドシートで書き出してください');
      if (!got) {
        throw new ExportError(this.deps.connector.sourceFor(p.tenantId) === 'mock'
          ? `見本の接続口では ${EXPORT_FORMAT_LABELS[format]} に変換できません。Google につなぐと書き出せます`
          : 'Google で変換できませんでした。少し待ってからもう一度お試しください');
      }
      return got;
    } finally {
      // 変換用のファイルの片付けのために、本人に問いを出さない（片付けられなければ、ドライブに残る）
      await withoutGoogleQuestions(() => this.deps.connector.drive.trash(p, tmp.id)).catch(() => false);
    }
  }

  private async download(
    who: ExportViewer, p: ConnectorPrincipal, kind: ExportSourceKind, id: string, part: string, format: 'pdf' | 'docx' | 'xlsx', content: ExportContent,
  ): Promise<ExportOutcome> {
    const company = await this.company(who.tenantId);
    const title = safeName(content.title);
    let bytes: Uint8Array;
    try {
      bytes = await this.convert(p, content, company, title, format);
    } catch (err) {
      if (err instanceof ExportError) return { kind: 'error', status: 409, error: err.message };
      throw err;
    }
    const filename = `${title}.${format}`;
    const now = this.now().toISOString();
    await this.deps.store.save({
      id: randomUUID(), tenantId: who.tenantId, userId: who.userId, sourceKind: kind, sourceId: id, part, format, folderId: 'download', folderName: '',
      fileId: '', fileName: filename, url: null, external: false, createdAt: now, writtenAt: now,
    });
    await this.deps.store.savePrefs(who.tenantId, who.userId, kind, { format, destination: 'download', folderId: null, folderName: '' });
    await this.audit(who, kind, id, format, 'ダウンロード', false, 'screen', filename);
    return { kind: 'download', bytes, filename, mimeType: MIME[format], result: { name: filename, url: null, folderName: '', replaced: false, external: false } };
  }

  /** 既定の置き場（マイドライブ／M2Office／報告の種類。Q-428）。消えていれば作り直す。 */
  private async defaultFolder(who: ExportViewer, p: ConnectorPrincipal, kind: ExportSourceKind): Promise<DriveFile> {
    const ensure = async (key: string, name: string, parentId: string | null): Promise<DriveFile> => {
      // 作ったフォルダの番号を覚えながら次を作るので、Google の問いのあとの続きでも同じ道を通るようにする
      const known = await rememberForResume(`export-folder:${key}`, () => this.deps.store.folder(who.tenantId, who.userId, key));
      const got = known ? await this.deps.connector.drive.get(p, known).catch(unlessAsked(null)) : null;
      if (got && got.kind === 'folder') return got;
      const made = await this.deps.connector.drive.createFolder(p, { name, parentId });
      await this.deps.store.saveFolder(who.tenantId, who.userId, key, made.id);
      return made;
    };
    const root = await ensure('root', EXPORT_ROOT_FOLDER, null);
    return ensure(kind, EXPORT_SOURCE_LABELS[kind], root.id);
  }

  /** 置き場が社外に届くか（第52.5節）。 */
  private async reach(who: ExportViewer, p: ConnectorPrincipal, folder: DriveFile): Promise<ExportExternalView | null> {
    const [perms, tenant, user] = await Promise.all([
      this.deps.connector.drive.permissions(p, folder.id).catch(unlessAsked(null)),
      Promise.resolve().then(() => this.deps.repo.findTenantById(who.tenantId)).catch(() => null),
      Promise.resolve().then(() => this.deps.repo.findUserById(who.tenantId, who.userId)).catch(() => null),
    ]);
    return externalReach(perms, tenant?.workspaceDomain?.trim().toLowerCase() || null, user?.email ?? null, folder.name);
  }

  /** ドライブに置く。同じ報告・形・置き場なら入れ替える（第52.6節）。 */
  private async write(
    who: ExportViewer, p: ConnectorPrincipal, kind: ExportSourceKind, id: string, part: string, format: ExportFormat,
    content: ExportContent, folder: DriveFile, external: boolean,
  ): Promise<ExportResultView> {
    const company = await this.company(who.tenantId);
    const now = this.now().toISOString();
    let title = safeName(content.title);
    const prev = await this.deps.store.latest(who.tenantId, who.userId, { sourceKind: kind, sourceId: id, part, format, folderId: folder.id });
    let note: string | undefined;
    let file: DriveFile | null = null;
    let replaced = false;
    if (prev) {
      const cur = await this.deps.connector.drive.get(p, prev.fileId).catch(unlessAsked(null));
      if (!cur) note = '前に書き出したファイルが見つからないため、新しいファイルに書き出しました';
      else if (Date.parse(cur.modifiedAt) > Date.parse(prev.writtenAt) + HAND_EDIT_GRACE_MS) {
        note = '前のファイルに手で直した跡があったので、上書きせずに新しいファイルにしました';
        title = `${title}（${jpDate(now)} 作り直し）`;
      } else {
        file = await this.replace(p, format, content, company, title, prev.fileId);
        replaced = !!file;
      }
    }
    if (!file) {
      if (format === 'gdoc' || format === 'gsheet') file = await this.createNative(p, content, company, title, folder.id);
      else {
        const bytes = await this.convert(p, content, company, title, format);
        file = await this.deps.connector.drive.upload(p, { name: `${title}.${format}`, mimeType: MIME[format], bytes, parentId: folder.id });
      }
    }
    const written = this.now().toISOString();
    // 入れ替えたあとの更新の日時を、M2Office が書いた日時として覚える（次の手直しの見分けに使う）
    const after = await this.deps.connector.drive.get(p, file.id).catch(unlessAsked(null));
    const writtenAt = after && Date.parse(after.modifiedAt) > Date.parse(written) ? after.modifiedAt : written;
    const record: ReportExportRecord = {
      id: replaced && prev ? prev.id : randomUUID(), tenantId: who.tenantId, userId: who.userId, sourceKind: kind, sourceId: id, part, format,
      folderId: folder.id, folderName: folder.name, fileId: file.id, fileName: file.name, url: file.url, external,
      createdAt: replaced && prev ? prev.createdAt : now, writtenAt,
    };
    await this.deps.store.save(record);
    return { name: file.name, url: file.url, folderName: folder.name, replaced, external, ...(note ? { note } : {}) };
  }

  /** 前のファイルの中身を入れ替える。入れ替えられなければ `null`（新しく作る）。 */
  private async replace(p: ConnectorPrincipal, format: ExportFormat, content: ExportContent, company: Head, title: string, fileId: string): Promise<DriveFile | null> {
    if (format === 'gdoc' && content.kind === 'doc') {
      return this.deps.connector.docs.replace(p, { documentId: fileId, title, body: this.docBody(content, company), html: this.docHtml(content, company) });
    }
    if (format === 'gsheet' && content.kind === 'table') {
      const t = this.tableRows(content, company);
      return this.deps.connector.sheets.rewrite(p, { spreadsheetId: fileId, title, columns: t.columns, rows: t.rows, report: reportSheetLayout(company.palette, t.about) });
    }
    if (format === 'pdf' || format === 'docx' || format === 'xlsx') {
      const bytes = await this.convert(p, content, company, title, format);
      return this.deps.connector.drive.replace(p, fileId, { mimeType: MIME[format], bytes });
    }
    return null;
  }

  private async audit(
    who: ExportViewer, kind: ExportSourceKind, id: string, format: ExportFormat, folderName: string, external: boolean, via: 'screen' | 'secretary', name: string,
  ): Promise<void> {
    await this.deps.repo.appendAudit({
      id: randomUUID(), tenantId: who.tenantId, actorType: 'user', actorId: who.userId, action: 'report.export', targetType: kind, targetId: id,
      detail: { format, folder: folderName, external, confirmedExternal: external, via, name }, occurredAt: this.now().toISOString(),
    }).catch(() => undefined);
  }
}

/** 頭書きの材料と配色。 */
interface Head {
  company: string;
  origin: string | null;
  palette: ReportPalette;
}

/** AI が書いた文を含む報告に入れる断り（第52.10節）。 */
const AI_NOTICE = 'AI が作成した部分を含みます。内容を確かめてお使いください。';

/** 書き出しの中で、利用者に伝える失敗。 */
class ExportError extends Error {}

function isKind(v: unknown): v is ExportSourceKind {
  return typeof v === 'string' && (EXPORT_SOURCE_KINDS as readonly string[]).includes(v);
}
