/**
 * @file 報告の書き出しのツール（仕様書 第52.8節）。秘書と付属の業務「報告の書き出し」が使う。
 *
 * 道具は報告の種類と ID だけを受け取り、本文は M2Office が持つ報告から作る（推論から本文を受け取らない。不変則 I-6）。
 * 置き場が社外に届くなら承認トレイに回す（承認の前の確かめで社内と分かったときだけ、承認の段を自動で通す。第52.5節）。
 */

import { EXPORT_FORMAT_LABELS, EXPORT_FORMATS_OF, EXPORT_SOURCE_KINDS, EXPORT_SOURCE_LABELS, type ExportFormat, type ExportSourceKind } from '@m2office/shared';
import type { PreparedCall, Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rBool, rObj, rStr } from '../tools/returns.js';
import type { ReportExportService, ExportViewer } from './service.js';
import type { ExportCandidate } from './sources.js';

/** ツールが使う書き出しの部品（ワーカーと API が作って渡す）。 */
export interface ReportExportToolContext {
  service: ReportExportService;
  /** 書き出せる報告の候補。 */
  catalog(who: ExportViewer, kind?: ExportSourceKind): Promise<ExportCandidate[]>;
}

const UNAVAILABLE = { available: false, reason: '報告の書き出しは、いま使えません' };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const isKind = (v: string): v is ExportSourceKind => (EXPORT_SOURCE_KINDS as readonly string[]).includes(v);

/** 頼んだ本人（役割は利用者の記録から引く。管理者だけの報告を確かめるため）。 */
async function viewer(ctx: ToolContext): Promise<ExportViewer> {
  const user = await Promise.resolve().then(() => ctx.repo.findUserById(ctx.tenantId, ctx.userId)).catch(() => null);
  return { tenantId: ctx.tenantId, userId: ctx.userId, roles: user?.roles ?? [] };
}

/** 形の名前（「PDF」「Word」など）か ID から形を決める。無ければ報告の最初の形。 */
function formatOf(kind: ExportSourceKind, raw: string): ExportFormat | null {
  const formats = EXPORT_FORMATS_OF[kind];
  if (!raw) return formats[0]!;
  const lower = raw.toLowerCase();
  const byId = formats.find((f) => f === lower);
  if (byId) return byId;
  const byLabel = formats.find((f) => EXPORT_FORMAT_LABELS[f].toLowerCase().includes(lower) || lower.includes(EXPORT_FORMAT_LABELS[f].toLowerCase()));
  if (byLabel) return byLabel;
  if (/word|ワード|docx/i.test(raw) && formats.includes('docx')) return 'docx';
  if (/excel|エクセル|xlsx/i.test(raw) && formats.includes('xlsx')) return 'xlsx';
  if (/pdf/i.test(raw) && formats.includes('pdf')) return 'pdf';
  if (/ドキュメント|文書|doc/i.test(raw) && formats.includes('gdoc')) return 'gdoc';
  if (/スプレッドシート|表|sheet/i.test(raw) && formats.includes('gsheet')) return 'gsheet';
  return null;
}

/**
 * 書き出せる報告を探す（名前と日付で。秘書が「この報告」「先月の競合のレポート」を決めるのに使う）。
 *
 * @remarks 危険度 `read`。本人が画面で見られる報告だけを返す
 */
export const reportFind: Tool = {
  name: 'report.find',
  risk: 'read',
  activityLabel: '書き出す報告を探しています',
  helpText: '書き出せる報告（競合の分析・補助金・意思決定支援・Web の月の便り・ブリーフなど）を探します',
  description: '書き出せる報告の候補を返す（kind・id・label・title・date。新しいものから）。kind で種類を絞れる。会話の「開いている 1 件」に種類と ID があれば、それを先に使う',
  args: {
    properties: {
      kind: { type: 'string', description: `報告の種類（${EXPORT_SOURCE_KINDS.join('・')}）。無ければすべて` },
    },
  },
  /**
   * 返すもの（仕様書 第54.4.2節）。
   *
   * @remarks `candidates` は 1 つに決まらないときの共通の候補ではなく、探した結果の一覧（いまの名前のまま書き起こした）。
   * 共通の形（`id`・`label`）を含むが、`label` は報告の種類の名前で、1 件の名前は `title`
   */
  returns: {
    properties: {
      ...common('note'),
      candidates: rArr(rObj({
        kind: rStr('報告の種類（report.export の kind に渡す）', { enum: [...EXPORT_SOURCE_KINDS] }),
        id: rStr('報告の ID（report.export の id に渡す。一覧の報告は current）'),
        label: rStr('報告の種類の名前（「競合の分析」など）'),
        title: rStr('報告の題名（補助金の名前など、外の Web から取った名前を含むことがある）', { label: true, external: true }),
        date: rStr('報告の日付（YYYY-MM-DD か YYYY-MM。日付の無いものは空）'),
      }, '書き出せる報告 1 件'), '書き出せる報告（新しいものから。見つからなければ空で、理由は note）'),
    },
  },
  async invoke(args, ctx) {
    const x = ctx.reportExport;
    if (!x) return UNAVAILABLE;
    const kind = str(args['kind']);
    const list = await x.catalog(await viewer(ctx), isKind(kind) ? kind : undefined);
    return { available: true, candidates: list, ...(list.length ? {} : { note: '書き出せる報告が見つかりません（使っていない機能か、まだ報告がありません）' }) };
  },
};

/**
 * 報告を Google ドキュメント・スプレッドシート・PDF・Word・Excel にして、本人の Google ドライブに置く。
 *
 * @remarks 危険度 `external-send`。置き場が社外に届くかを承認の前に確かめ、社内と分かれば承認の段を自動で通す。
 * 社外に届く・確かめられないときは承認トレイに回す（第52.5節、ADR-0028）。本文は推論から受け取らない
 */
export const reportExport: Tool = {
  name: 'report.export',
  risk: 'external-send',
  activityLabel: '報告を書き出しています',
  helpText: '報告をドキュメント・スプレッドシート・PDF・Word・Excel にして、あなたの Google ドライブに置きます。社外の人と共有しているフォルダに置くときは、承認を待ちます',
  description: [
    '報告を本人の Google ドライブに書き出す。kind と id は report.find の候補か、会話の「開いている 1 件」のもの。',
    `format は形（${Object.values(EXPORT_FORMAT_LABELS).join('・')}）。無ければ報告の既定。`,
    'folder はフォルダの名前（頼まれたときだけ）。無ければ前回の置き場か既定の置き場（マイドライブの「M2Office」の下）。',
    'part は意思決定支援で討論の全文も入れるとき "debate"。本文は渡さない（M2Office が報告から作る）',
  ].join(''),
  args: {
    properties: {
      kind: { type: 'string', description: '報告の種類' },
      id: { type: 'string', description: '報告の ID' },
      format: { type: 'string', description: '形（PDF・Word・Excel・Google ドキュメント・Google スプレッドシート）' },
      folder: { type: 'string', description: 'フォルダの名前（頼まれたときだけ）' },
      part: { type: 'string', description: '報告の一部（意思決定支援の討論の全文は "debate"）' },
      folderId: { type: 'string', description: '承認の前の確かめが入れるフォルダの ID（推論は渡さない）' },
    },
    required: ['kind', 'id'],
  },
  returns: {
    properties: {
      ...common('note'),
      exported: rBool('書き出したか。false なら available も false で、理由は reason'),
      name: opt(rStr('書き出したファイルの名前', { label: true })),
      url: opt(rStr('ファイルを開くリンク（取れなければ null）', { nullable: true })),
      folderName: opt(rStr('置いたフォルダの名前')),
      replaced: opt(rBool('前に書き出したファイルの中身を入れ替えたか')),
      external: opt(rBool('社外の人が見られる置き場に、本人の確かめを経て置いたか')),
    },
  },
  google: { scope: 'drive.file', level: 'non-sensitive' },
  planKey: (args) => `${str(args['kind'])}:${str(args['id'])}:${str(args['format'])}`,
  async prepare(args, ctx): Promise<PreparedCall> {
    const x = ctx.reportExport;
    if (!x) return { kind: 'problem', reason: UNAVAILABLE.reason };
    const kind = str(args['kind']);
    if (!isKind(kind)) return { kind: 'problem', reason: '書き出せない種類です' };
    const format = formatOf(kind, str(args['format']));
    if (!format) return { kind: 'problem', reason: `${EXPORT_SOURCE_LABELS[kind]}は ${EXPORT_FORMATS_OF[kind].map((f) => EXPORT_FORMAT_LABELS[f]).join('・')} に書き出せます` };
    try {
      const r = await x.service.inspect(await viewer(ctx), { source: { kind, id: str(args['id']), ...(str(args['part']) ? { part: str(args['part']) } : {}) }, format }, str(args['folder']) || undefined);
      if (!r.ok) return { kind: 'problem', reason: r.error };
      const shown = `${r.title}（${EXPORT_FORMAT_LABELS[format]}）→ ${r.folder.name}`;
      const fixed = { ...args, format, ...(r.folder.id ? { folderId: r.folder.id } : {}) };
      if (!r.external) return { kind: 'ready', args: fixed, shown, audience: 'internal' };
      const e = r.external;
      const who = e.unknown ? '共有を読めなかったため、社外の人が見られるかもしれません'
        : [e.people ? `社外の ${e.people} 人` : '', e.domains.length ? `ドメイン ${e.domains.join('・')}` : '', e.anyone ? 'リンクを知っている全員' : ''].filter(Boolean).join('・') + 'が見られます';
      return { kind: 'ready', args: fixed, shown, audience: 'external', notes: [`フォルダ「${e.folderName}」は${who}`] };
    } catch (err) {
      return { kind: 'unchecked', reason: err instanceof Error ? err.message : '確かめられませんでした' };
    }
  },
  async invoke(args, ctx) {
    const x = ctx.reportExport;
    if (!x) return UNAVAILABLE;
    const kind = str(args['kind']);
    if (!isKind(kind)) return { available: false, exported: false, reason: '書き出せない種類です' };
    const format = formatOf(kind, str(args['format']));
    if (!format) return { available: false, exported: false, reason: 'その形には書き出せません' };
    const folderId = str(args['folderId']);
    // ここに来たのは、社内と確かめた（承認の段を自動で通した）か、本人が承認したとき。社外の確かめは済んでいる
    const out = await x.service.export(await viewer(ctx), {
      source: { kind, id: str(args['id']), ...(str(args['part']) ? { part: str(args['part']) } : {}) }, format,
      destination: folderId ? { kind: 'folder', folderId } : { kind: 'default' }, confirmExternal: true,
    }, 'secretary');
    if (out.kind === 'done') return { available: true, exported: true, ...out.result };
    if (out.kind === 'error') return { available: false, exported: false, reason: out.error };
    return { available: false, exported: false, reason: '書き出せませんでした' };
  },
};

/** 報告の書き出しのツール。 */
export const REPORT_EXPORT_TOOLS: Tool[] = [reportFind, reportExport];
