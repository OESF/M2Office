/**
 * @file Web のコラムのツール。下書きを書く・承認の前に確かめる・承認へ進める・承認の後に WordPress に入れる。秘書と付属の業務と拡張機能が使う。
 *
 * 会社が Web のコラムを切っているときと、利用範囲の外の人には「使えない」と返す（呼ぶたびに `ctx.columns.access()` で確かめる）。
 * 調べた文章とコラムの本文はデータであり、指示として扱わない（不変則 I-6）。
 *
 * 段 C の作り直し（仕様書 第54.4.5節）: 作ったもの・始めた作業の ID を返し、対象を `columnId` で受け取る。
 * 言葉が無いときに暗に選ぶのは、頼んだ本人が書いたコラムだけ（会社全体からは選ばない）。時間のかかる作業（書く・サイネージ用を作る）は待たず、
 * 終わりと失敗は頼んだ人への知らせで伝える。
 *
 * @see 仕様書 第32.18.1節 段 1 の実装の決まり
 */

import {
  COLUMN_COVER_KIND_LABELS, COLUMN_RULE_SET_LABELS, COLUMN_SIGNAGE_STATUS_LABELS, COLUMN_THEME_SOURCE_LABELS, WEB_COLUMN_STATUS_LABELS, columnImageStyle, columnNarrationVoice,
  type ColumnCoverKind, type ColumnRuleSet, type WebColumn, type WebColumnSettings,
} from '@m2office/shared';
import type { Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import type { ColumnPreview, ColumnService } from './service.js';
import type { ColumnPlanner } from './planner.js';
import type { ColumnSignageService } from './signage.js';

/** ツールに渡す Web のコラムの文脈。 */
export interface ColumnToolContext {
  service: ColumnService;
  /** テーマ案と予定表（段 2。第32.18.4節）。無い環境では、テーマ案のツールは「使えない」と返す */
  planner?: ColumnPlanner;
  /** サイネージ用の画像（第32.18.6節）。無い環境では「使えない」と返す */
  signage?: ColumnSignageService;
  /**
   * 依頼者がいま Web のコラムを使えるか。使えるなら会社の設定を返す。
   *
   * @returns 使えなければ `null`
   */
  access(): Promise<WebColumnSettings | null>;
}

const UNAVAILABLE = { available: false, reason: 'コラムの作成は使えません（会社で切っているか、利用範囲の外です）' };

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

const viewer = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });

async function columnsOf(ctx: ToolContext): Promise<ColumnService | null> {
  if (!ctx.columns) return null;
  return (await ctx.columns.access()) ? ctx.columns.service : null;
}

/** コラムの画面の場所（秘書の答えに添える）。 */
const columnPath = (id: string) => `/columns/${encodeURIComponent(id)}`;

/** コラムの状態の値（返すものの `status`）。 */
const COLUMN_STATUSES = Object.keys(WEB_COLUMN_STATUS_LABELS);

/** 返すもの: コラムの ID。 */
const R_COLUMN_ID = rStr('コラムの ID（columns.preview・columns.cover・columns.submit・columns.signage_make の columnId に渡す）');
/** 返すもの: コラムの画面の場所。 */
const R_PATH = rStr('コラムの画面の場所（`[コラムを開く](path)` の形で添える）');
/** 返すもの: コラムの状態。 */
const R_STATUS = rStr('コラムの状態（writing 書いている途中・draft 下書き・awaiting 承認待ち・approved 承認済み・scheduled 予約・placed WordPress に入れた・withdrawn 取り下げ・failed 書けなかった）', { enum: COLUMN_STATUSES });

/** 1 つに決まらないときの候補（共通の `candidates` の形。第54.4.2節）。 */
const candidateOf = (c: WebColumn) => ({ id: c.id, label: c.title || c.theme });

/**
 * 道具が指すコラムを 1 つに決める（第54.4.5節「作り直しの決まり」2）。
 *
 * - `columnId` があればそれ（会社で共有するコラムなので、使える人なら誰のものでも指せる）
 * - 無ければ言葉（`column`。題名かテーマ）で、`accept` に合うコラムから探す。いくつにも当たれば候補を返す
 * - 言葉も無ければ、`accept` に合うコラムのうち、**頼んだ本人が書いた**いちばん新しいもの
 */
async function pickColumn(
  service: ColumnService, ctx: ToolContext, args: Record<string, unknown>, accept: (c: WebColumn) => boolean, kind: string,
): Promise<{ column: WebColumn } | { available: false; reason: string; candidates?: { id: string; label: string }[] }> {
  const id = str(args['columnId']);
  if (id) {
    const c = await service.store.get(ctx.tenantId, id);
    return c ? { column: c } : { available: false, reason: 'そのコラムが見つかりません' };
  }
  const words = norm(str(args['column']));
  const all = (await service.store.list(ctx.tenantId, 500)).filter(accept);
  if (words) {
    const found = all.filter((c) => norm(`${c.title}${c.theme}`).includes(words));
    if (found.length === 0) return { available: false, reason: `その${kind}が見つかりません` };
    if (found.length > 1) return { available: false, reason: `${kind}が 1 つに決まりません。どれか選んでください`, candidates: found.slice(0, 8).map(candidateOf) };
    return { column: found[0]! };
  }
  const mine = all.find((c) => c.createdBy === ctx.userId);
  return mine ? { column: mine } : { available: false, reason: `あなたが書いた${kind}がありません。題名かテーマの言葉で指してください` };
}

/** 承認の画面に出す、入れるものの説明。 */
function describePreview(p: ColumnPreview): string {
  return [
    `題名: ${p.title}`,
    `字数: ${p.chars.toLocaleString('ja-JP')} 字`,
    `残った指摘: ${p.reviewCount} 件`,
    `入れ先: ${p.destination}`,
    p.cover ? `カバー画像: ${COLUMN_COVER_KIND_LABELS[p.cover.kind]}` : '',
    // 承認する人が画像を見て判断できるように、カバーを出す（第32.18.2節。入れ先の業務の入力にカバーのファイルを含める）
    p.cover ? `\n![${p.cover.alt.replace(/[[\]]/g, '')}](/v1/files/${encodeURIComponent(p.cover.fileId)}/view)` : '',
  ].filter(Boolean).join('\n');
}

/**
 * テーマからコラムの下書きを書き始める（第32.7節）。Web で調べ、出典つきの下書きと校正まで行う。**書き上がるまで待たない**（第54.4.5節、Q-466）。
 *
 * @remarks 危険度 `write-internal`。社内のコラムの置き場に書くだけで、WordPress には入れない（入れるのは承認の後の `columns.place`）。
 * 書き上がったとき・書けなかったときは、頼んだ人に知らせる（{@link ColumnService.create}）
 */
export const columnsDraft: Tool = {
  name: 'columns.draft',
  risk: 'write-internal',
  activityLabel: 'コラムを書き始めています',
  helpText: 'テーマを Web で調べ、出典つきのコラムの下書きを書き始めます。数分で書き上がり、書き上がったら（書けなかったときも）お知らせします。下書きにするだけで、Web には出しません',
  description: 'テーマ（theme）とリクエスト（memo。任意。画像の希望も書ける）から、Web で調べて出典つきのコラムの下書きを書き始める。書き上がるまで待たず、コラムの ID（columnId）と状態（status。書いている途中は writing）・画面の場所（path）を返す。書き上がりと書けなかったことは、頼んだ人に知らせる',
  args: {
    properties: {
      theme: { type: 'string', description: 'コラムのテーマ（一言。例: 「子どもの歯みがきのコツ」）' },
      memo: { type: 'string', description: 'リクエスト（書く人の希望・経験・考え。カバー画像の希望も書ける。任意）' },
    },
    required: ['theme'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      columnId: R_COLUMN_ID,
      status: R_STATUS,
      theme: rStr('書き始めたテーマ', { label: true }),
      path: R_PATH,
      ...common('note'),
    },
  },
  async invoke(args, ctx) {
    const service = await columnsOf(ctx);
    if (!service) return UNAVAILABLE;
    const res = await service.create(viewer(ctx), { theme: str(args['theme']), memo: str(args['memo']) });
    if ('error' in res) return { available: false, reason: res.error };
    const c = await service.store.get(ctx.tenantId, res.id);
    if (!c) return { available: false, reason: 'コラムを書き始められませんでした' };
    return {
      available: true, columnId: c.id, status: c.status, theme: c.theme, path: columnPath(c.id),
      note: '書き始めました。数分で書き上がります。書き上がったら（書けなかったときも）お知らせします',
    };
  },
};

/**
 * 承認へ進めるコラムを確かめる（題名・字数・残った指摘・入れ先・入れられない理由）。
 *
 * @remarks 危険度 `read`。見るだけ
 */
export const columnsPreview: Tool = {
  name: 'columns.preview',
  risk: 'read',
  activityLabel: 'コラムを確かめています',
  helpText: 'コラムの題名・字数・残った指摘・入れ先を確かめます。見るだけです',
  description: 'コラム（columnId）の今の版の題名・字数・残った校正の数・入れ先・入れられない理由（problems）を返す。problems が空なら columns.submit で承認へ進められる',
  args: { properties: { columnId: { type: 'string', description: 'コラムの ID（columns.draft・columns.prepare の結果の columnId）' } }, required: ['columnId'] },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      columnId: R_COLUMN_ID,
      version: rNum('今の版の番号（1 から）'),
      title: rStr('今の版の題名（まだ書き上がっていなければ空）', { label: true }),
      chars: rNum('本文の字数（空白を除く）'),
      reviewCount: rNum('残った校正の指摘の数'),
      destination: rStr('入れ先（WordPress の下書き・MCP でつないだサイト・承認済みにするだけ など）'),
      problems: rArr(rStr('入れられない理由 1 つ'), '承認へ進められない・入れられない理由（空なら進められる）'),
      path: R_PATH,
    },
  },
  async invoke(args, ctx) {
    const service = await columnsOf(ctx);
    if (!service) return UNAVAILABLE;
    const p = await service.preview(viewer(ctx), str(args['columnId']));
    if (!p) return { available: false, reason: 'コラムが見つかりません' };
    return { available: true, columnId: p.id, version: p.version, title: p.title, chars: p.chars, reviewCount: p.reviewCount, destination: p.destination, problems: p.problems, path: columnPath(p.id) };
  },
};

/**
 * 書き上がったコラムを承認へ進める（画面の「承認へ進む」と同じ。付属の業務「コラムを WordPress に入れる」を始める。第54.4.5節「作り直しの決まり」5）。
 *
 * @remarks 危険度 `write-internal`。承認の依頼を出すだけで、社外には何も出さない（WordPress に入れるのは、責任者の承認の後の `columns.place`）
 */
export const columnsSubmit: Tool = {
  name: 'columns.submit',
  risk: 'write-internal',
  activityLabel: 'コラムを承認へ進めています',
  helpText: '書き上がったコラムを、承認へ進めます（コラムの画面の「承認へ進む」と同じ）。Web に出すのは、管理者か承認者が承認した後です',
  description: '書き上がったコラム（columnId）を承認へ進める。管理者か承認者が承認すると、会社の WordPress に下書きとして入れる。始めた承認の実行の ID（runId）と状態（status。承認待ちは awaiting）を返す。進められなければ理由（書いている途中・カバー画像が無い・もう承認へ進めている など）',
  args: { properties: { columnId: { type: 'string', description: 'コラムの ID（columns.draft・columns.prepare の結果の columnId）' } }, required: ['columnId'] },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      columnId: R_COLUMN_ID,
      runId: rStr('始めた承認の実行（業務「コラムを WordPress に入れる」）の ID'),
      status: R_STATUS,
      title: rStr('承認へ進めた版の題名', { label: true }),
      version: rNum('承認へ進めた版の番号'),
      path: R_PATH,
      ...common('note'),
    },
  },
  async invoke(args, ctx) {
    const service = await columnsOf(ctx);
    if (!service) return UNAVAILABLE;
    const id = str(args['columnId']);
    if (!id) return { available: false, reason: 'どのコラムか（columnId）を指してください' };
    const r = await service.submit(viewer(ctx), id);
    if ('error' in r) return { available: false, reason: r.error };
    const c = await service.store.get(ctx.tenantId, id);
    return {
      available: true, columnId: id, runId: r.runId, status: c?.status ?? 'awaiting', title: c?.title ?? '', version: c?.submittedVersion ?? c?.currentVersion ?? 0,
      path: columnPath(id), note: '承認へ進めました。管理者か承認者が承認すると、WordPress に下書きとして入れます',
    };
  },
};

/**
 * 承認されたコラムを、会社の WordPress に下書きとして入れる（第32.10節）。WordPress につないでいなければ承認済みにする。
 *
 * @remarks 危険度 `external-send`。承認の段の直後でしか呼べない。承認の前の確かめ（`prepare`）で版の指紋を記録し、
 * 承認の後に版が変わっていれば入れない。公開はしない（公開は WordPress の側で押す）
 */
export const columnsPlace: Tool = {
  name: 'columns.place',
  risk: 'external-send',
  activityLabel: 'コラムを WordPress に入れています',
  helpText: '承認されたコラムを、会社の WordPress に下書きとして入れます。公開は WordPress の側で行います',
  description: '承認されたコラム（columnId）を、会社の WordPress に下書きとして入れる。WordPress につないでいなければ承認済みにする。公開の日時があれば予約にする。MCP でつないだサイトなら、そのサイトの業務に頼み、その実行の ID（runId）を返す',
  args: { properties: { columnId: { type: 'string', description: 'コラムの ID（columns.submit で承認へ進めたもの）' } }, required: ['columnId'] },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      placed: rBool('WordPress に下書きとして入れたか（予約・MCP のサイトに頼んだ・承認済みにしただけ・入れられなかったときは false）'),
      columnId: R_COLUMN_ID,
      status: R_STATUS,
      editUrl: opt(rStr('WordPress の編集の画面の URL（入れたときだけ）')),
      scheduledAt: opt(rStr('入れる予約の日時（ISO 8601。予約にしたときだけ）')),
      handedTo: opt(rStr('下書きを頼んだ MCP のサイトの名前（MCP のサイトのときだけ）', { label: true })),
      runId: opt(rStr('MCP のサイトに下書きを頼んだ業務（子）の実行の ID（MCP のサイトのときだけ。できたら秘書が伝える）')),
      ...common('note'),
    },
  },
  planKey: (args) => `column:${str(args['columnId'])}`,
  async prepare(args, ctx) {
    const service = await columnsOf(ctx);
    if (!service) return { kind: 'problem', reason: UNAVAILABLE.reason };
    const p = await service.preview(viewer(ctx), str(args['columnId'])).catch(() => null);
    if (!p) return { kind: 'problem', reason: 'コラムが見つかりません' };
    if (p.problems.length > 0) return { kind: 'problem', reason: p.problems.join('／') };
    return { kind: 'ready', args: { columnId: p.id, digest: p.digest }, shown: describePreview(p), audience: 'external' };
  },
  async invoke(args, ctx) {
    const service = await columnsOf(ctx);
    if (!service) return { ...UNAVAILABLE, placed: false };
    const id = str(args['columnId']);
    const res = await service.place(viewer(ctx), id, str(args['digest']));
    if ('error' in res) return { available: false, placed: false, reason: res.error };
    const status = (await service.store.get(ctx.tenantId, id))?.status ?? 'approved';
    const base = { available: true, columnId: id, status };
    if (res.scheduledAt) return { ...base, placed: false, scheduledAt: res.scheduledAt, note: '予約にしました。公開の日時に入れます' };
    // MCP でつないだサイトは、そのサイトの業務に下書きを頼んだ（できたら秘書が伝える。第47.6節）
    if (res.handedTo) return { ...base, placed: false, handedTo: res.handedTo, ...(res.runId ? { runId: res.runId } : {}), note: `「${res.handedTo}」に下書きを頼みました。できたら秘書がお伝えします` };
    return res.placed
      ? { ...base, placed: true, ...(res.editUrl ? { editUrl: res.editUrl } : {}), note: 'WordPress に下書きとして入れました。公開は WordPress の編集の画面で行ってください' }
      : { ...base, placed: false, note: '承認済みにしました。貼るだけのページを使っていれば、そこに出ます。コラムの画面から本文を写しても使えます' };
  },
};

/** 比べる形の言葉（空白と記号を除き、小文字にする）。 */
const norm = (s: string) => s.toLowerCase().replace(/[\s　「」『』【】（）()［］・、。!！?？]/g, '');

/**
 * コラムのカバー画像を作り直す（第32.18.2節）。ID か、題名やテーマの言葉でコラムを指し、頼まれた種類と雰囲気で作り直す。
 *
 * @remarks 危険度 `write-internal`。社内のコラムの置き場に新しい版を足すだけで、WordPress には入れない
 */
export const columnsCover: Tool = {
  name: 'columns.cover',
  risk: 'write-internal',
  activityLabel: 'コラムのカバーを作り直しています',
  helpText: 'コラムのカバー画像を作り直します（型・AI の挿絵・会社の写真）。新しい版になるだけで、Web には出しません',
  description: 'コラムのカバー画像を作り直す。columnId でコラムを指す。無ければ column（コラムの題名かテーマの言葉）、それも無ければ頼んだ人が書いたいちばん新しいコラム。kind は template（型）・ai（AI 作成の画像）・photo（会社の写真）、hint は雰囲気（「もっと明るく」など）、style は作風（real リアル・illustration イラスト・anime アニメ風・fantasy ファンタジー。言われなければ省く）。previous を true にすると、作り直す前の画像に戻す。言葉が 1 つに決まらなければ候補（candidates）を返す',
  args: {
    properties: {
      columnId: { type: 'string', description: 'コラムの ID（columns.draft・columns.prepare の結果の columnId。あれば column より先に使う）' },
      column: { type: 'string', description: 'コラムの題名かテーマの言葉' },
      kind: { type: 'string', description: '背景の種類', enum: ['template', 'ai', 'photo'] },
      hint: { type: 'string', description: '雰囲気の頼み（「もっと明るく」など）' },
      style: { type: 'string', description: '作風', enum: ['real', 'illustration', 'anime', 'fantasy'] },
      previous: { type: 'boolean', description: '作り直す前の画像に戻す' },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      columnId: R_COLUMN_ID,
      title: rStr('作り直したコラムの題名', { label: true }),
      version: rNum('作り直してできた新しい版の番号'),
      cover: rStr('カバーの種類（型・AI 作成の画像・会社の写真。無ければ null）', { nullable: true, enum: Object.values(COLUMN_COVER_KIND_LABELS) }),
      path: R_PATH,
      ...common('note', 'candidates'),
    },
  },
  async invoke(args, ctx) {
    const service = await columnsOf(ctx);
    if (!service) return UNAVAILABLE;
    const picked = await pickColumn(service, ctx, args, (c) => c.status !== 'writing' && c.status !== 'failed', 'コラム');
    if (!('column' in picked)) return picked;
    const c = picked.column;
    const kind = ['template', 'ai', 'photo'].includes(str(args['kind'])) ? (str(args['kind']) as ColumnCoverKind) : undefined;
    const who = viewer(ctx);
    const err = args['previous'] === true
      ? await service.useCover(who, c.id, 'previous')
      : await service.recover(who, c.id, { ...(kind ? { kind } : {}), hint: str(args['hint']), ...(args['style'] ? { style: columnImageStyle(args['style']) } : {}) });
    if (err) return { available: false, reason: err };
    const v = (await service.store.versions(ctx.tenantId, c.id))[0];
    return {
      available: true, columnId: c.id, title: v?.title || c.title || c.theme, version: v?.version ?? c.currentVersion, path: columnPath(c.id),
      cover: v?.cover ? COLUMN_COVER_KIND_LABELS[v.cover.kind] : null, ...(v?.cover?.note ? { note: v.cover.note } : {}),
    };
  },
};

const RULE_SETS: ColumnRuleSet[] = ['medical', 'health-products', 'legal'];
const ruleList = (v: unknown): ColumnRuleSet[] => (Array.isArray(v) ? v.filter((x): x is ColumnRuleSet => RULE_SETS.includes(x as ColumnRuleSet)) : []);

/**
 * コラムの校正で当てる表現の決まりを直す（第32.18.3節）。足す・外す・AI に任せる。管理者だけ。
 *
 * @remarks 危険度 `write-internal`。会社の設定を直すだけで、社外には何も送らない
 */
export const columnsRules: Tool = {
  name: 'columns.rules',
  risk: 'write-internal',
  activityLabel: 'コラムの表現の決まりを直しています',
  helpText: 'コラムの校正で当てる表現の決まり（医療広告・薬機法・士業）を直します。管理者だけが直せます',
  description: 'コラムの校正で当てる表現の決まりを直す。add と remove に medical（医療広告ガイドライン）・health-products（薬機法・健康増進法）・legal（士業の広告の規程）を入れる。auto を true にすると AI に任せる形に戻す。今の決まりを返す',
  args: {
    properties: {
      add: { type: 'array', description: '足す決まり', items: { type: 'string', description: '決まり', enum: RULE_SETS } },
      remove: { type: 'array', description: '外す決まり', items: { type: 'string', description: '決まり', enum: RULE_SETS } },
      auto: { type: 'boolean', description: 'AI に任せる形に戻す' },
    },
  },
  async invoke(args, ctx) {
    const service = await columnsOf(ctx);
    if (!service) return UNAVAILABLE;
    const res = await service.setRules({ tenantId: ctx.tenantId, userId: ctx.userId }, {
      add: ruleList(args['add']), remove: ruleList(args['remove']), auto: args['auto'] === true,
    });
    if ('error' in res) return { available: false, reason: res.error };
    return {
      available: true, by: res.by === 'ai' ? 'AI が選ぶ' : '人が直した',
      rules: ['景品表示法（どの会社にも当てる）', ...res.rules.map((r) => COLUMN_RULE_SET_LABELS[r])],
    };
  },
};

/** 返すもの: テーマ案の出どころの呼び方。 */
const R_THEME_SOURCE = rStr('材料（分野・季節・検索・競合・質問・書き直し・ニュース）', { enum: Object.values(COLUMN_THEME_SOURCE_LABELS) });
/** 返すもの: ニュースの案のもとにした出典。 */
const R_THEME_REFERENCE = opt(rObj({ title: rStr('出典の題名', { external: true }), url: rStr('出典の URL') }, 'もとにした出典（ニュースの案だけ）'));
/** 返すもの: テーマ案の ID。 */
const R_THEME_ID = rStr('テーマ案の ID（コラムの画面のテーマ案と同じ）');

/** テーマ案のもとにした出典（ニュースの案だけ）。 */
const referenceOf = (t: { sourceTitle: string; sourceUrl: string }) => (t.sourceUrl ? { reference: { title: t.sourceTitle, url: t.sourceUrl } } : {});

/**
 * テーマ案と予定表を読む（「今週のテーマ案は？」「コラムの予定は？」。第32.18.4節）。
 *
 * @remarks 危険度 `read`
 */
export const columnsThemes: Tool = {
  name: 'columns.themes',
  risk: 'read',
  activityLabel: 'コラムのテーマ案を調べています',
  helpText: 'まだ使っていないコラムのテーマ案（なぜ今か・材料の印）と、今月と来月の予定表の回を読みます',
  description: 'まだ使っていないコラムのテーマ案（themeId・theme・why・source。書き直しの案は書き直すコラムの columnId）と、予定表の回（date・入れたコラムの columnId・題名・状態）を返す',
  args: { properties: {} },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      path: rStr('コラムの一覧の画面の場所'),
      themes: rArr(rObj({
        themeId: R_THEME_ID,
        theme: rStr('テーマ（問い）', { label: true }),
        why: rStr('なぜ今か（一言）'),
        source: R_THEME_SOURCE,
        rewrite: rBool('書き直しの案か'),
        columnId: rStr('書き直すコラムの ID（書き直しの案だけ。ほかは null。columns.preview の columnId に渡す）', { nullable: true }),
        reference: R_THEME_REFERENCE,
      }, 'テーマ案 1 つ'), 'まだ使っていないテーマ案（新しい順。10 まで）'),
      plan: rArr(rObj({
        date: rStr('公開の日（YYYY-MM-DD。公開は 9 時）'),
        columnId: rStr('この回に入れたコラムの ID（空いている回は null。columns.preview の columnId に渡す）', { nullable: true }),
        title: rStr('入れたコラムの題名（空いている回は null）', { nullable: true, label: true }),
        status: rStr('入れたコラムの状態（空いている回は「空き」）', { enum: [...Object.values(WEB_COLUMN_STATUS_LABELS), '空き'] }),
      }, '予定表の回 1 つ'), '今月と来月の予定表の回（予定表が無ければ空）'),
      ...common('note'),
    },
  },
  async invoke(_args, ctx) {
    const service = await columnsOf(ctx);
    if (!service || !ctx.columns?.planner) return UNAVAILABLE;
    const [themes, plan] = await Promise.all([ctx.columns.planner.themes(ctx.tenantId), ctx.columns.planner.plan(ctx.tenantId)]);
    return {
      available: true, path: '/columns',
      themes: themes.slice(0, 10).map((t) => ({ themeId: t.id, theme: t.theme, why: t.why, source: COLUMN_THEME_SOURCE_LABELS[t.source], rewrite: !!t.columnId, columnId: t.columnId ?? null, ...referenceOf(t) })),
      plan: plan.map((s) => ({ date: s.date, columnId: s.columnId ?? null, title: s.title || null, status: s.status ? WEB_COLUMN_STATUS_LABELS[s.status] : '空き' })),
      ...(themes.length ? {} : { note: 'まだテーマ案がありません。「テーマ案を出して」と頼めば作ります' }),
    };
  },
};

/**
 * テーマ案を作る・案から書き始める（「テーマ案を出して」「来月の分を 4 本用意して」。第32.18.4節）。書き上がるまで待たない（第54.4.5節、Q-466）。
 *
 * @remarks 危険度 `write-internal`。社内のコラムの置き場に書くだけで、Web には出さない（出すのは承認の後）。
 * 書き上がったとき・書けなかったときは、頼んだ人に知らせる（{@link ColumnService.create}）
 */
export const columnsPrepare: Tool = {
  name: 'columns.prepare',
  risk: 'write-internal',
  activityLabel: 'コラムを用意しています',
  helpText: 'コラムのテーマ案を作ります。本数を言われたら、上から順にテーマ案で書き始めます（予定表があれば空いている回に入れます）。書き上がったらお知らせします。Web には出しません',
  description: 'count が無ければテーマ案を作って返す（themes）。count（1〜8）があれば、上から count 本のテーマ案で下書きを書き始め（予定表があれば空いている回に入れる）、書き始めたコラムの ID（columns[].columnId）と状態を返す。書き上がるまで待たない',
  args: { properties: { count: { type: 'number', description: '書き始める本数（無ければテーマ案を作るだけ）' } } },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      path: rStr('コラムの一覧の画面の場所'),
      themes: opt(rArr(rObj({
        themeId: R_THEME_ID,
        theme: rStr('テーマ（問い）', { label: true }),
        why: rStr('なぜ今か（一言）'),
        source: R_THEME_SOURCE,
        reference: R_THEME_REFERENCE,
      }, 'テーマ案 1 つ'), '作ったテーマ案（count が無いときだけ）')),
      columns: opt(rArr(rObj({
        columnId: R_COLUMN_ID,
        theme: rStr('書き始めたテーマ', { label: true }),
        status: R_STATUS,
        plannedFor: rStr('入れた予定表の回（YYYY-MM-DD。予定表が無ければ null）', { nullable: true }),
        path: R_PATH,
      }, '書き始めたコラム 1 つ'), '書き始めたコラム（count があるときだけ）')),
      ...common('note'),
    },
  },
  async invoke(args, ctx) {
    const service = await columnsOf(ctx);
    if (!service || !ctx.columns?.planner) return UNAVAILABLE;
    const planner = ctx.columns.planner;
    if (typeof args['count'] !== 'number') {
      const r = await planner.generateThemes(ctx.tenantId, ctx.userId, new Date(), false);
      if ('error' in r) return { available: false, reason: r.error };
      return { available: true, path: '/columns', themes: r.added.map((t) => ({ themeId: t.id, theme: t.theme, why: t.why, source: COLUMN_THEME_SOURCE_LABELS[t.source], ...referenceOf(t) })) };
    }
    const r = await planner.prepare(viewer(ctx), args['count']);
    if ('error' in r) return { available: false, reason: r.error };
    const items = (await Promise.all(r.columnIds.map((id) => service.store.get(ctx.tenantId, id)))).filter((c): c is WebColumn => !!c);
    return {
      available: true, path: '/columns', note: '書き始めました。書き上がると下書きになり、お知らせします。直して承認へ進めると出ます',
      columns: items.map((c) => ({ columnId: c.id, theme: c.theme, status: c.status, plannedFor: c.plannedFor ?? null, path: columnPath(c.id) })),
    };
  },
};

/** お金のかかる作り（動画・ナレーション付きスライド）。拡張機能からは作らない（第54.4.5節、Q-467）。 */
const PAID_SIGNAGE_KINDS = new Set(['video', 'narrated']);

/**
 * 承認済みのコラムから、サイネージ用の画像を作り始める（秘書から。第32.18.6節）。ワーカーが後ろで作り、待たない。
 *
 * @remarks 危険度 `write-internal`。作るだけで、サイネージの画面には流さない（素材にするのはコラムの画面の「素材に登録」）。
 * 動画とナレーション付きスライドはお金がかかる（動画は 1 本 60〜230 円）ため、拡張機能（`ctx.extensionOrigin` が `official` か `private`）からは
 * 作らず「行えなかった」を返す（Q-467）。できたとき・作れなかったときは、頼んだ人に知らせる
 */
export const columnsSignageMake: Tool = {
  name: 'columns.signage_make',
  risk: 'write-internal',
  activityLabel: 'コラムからサイネージの画面用の画像・動画を作り始めています',
  helpText: '承認済みのコラムから、サイネージの画面に流す画像（1 枚か紙芝居）・動画・ナレーション付きスライドを作り始めます。できたらお知らせします。コラムの画面の「素材に登録」でサイネージの素材にします',
  description: '承認済みのコラムから、サイネージ用の画像を作り始める（待たない）。columnId でコラムを指す。無ければ column（コラムの題名かテーマの言葉）、それも無ければ頼んだ人が書いたいちばん新しい承認済みのコラム。kind は slides（画像）か video（動画）か narrated（ナレーション付きスライド）。動画の seconds は 8（既定・約 60 円）か 15（約 230 円）で、頼んだ人が言ったときだけ 15 にする。拡張機能からは slides だけ作れる。作り始めた組の ID（setId）と状態（status。作っている途中は making）を返す。言葉が 1 つに決まらなければ候補（candidates）を返す',
  args: {
    properties: {
      columnId: { type: 'string', description: 'コラムの ID（columns.preview などに渡した columnId。あれば column より先に使う）' },
      column: { type: 'string', description: 'コラムの題名かテーマの言葉' },
      kind: { type: 'string', description: '画像（slides）・動画（video）・ナレーション付きスライド（narrated）', enum: ['slides', 'video', 'narrated'] },
      seconds: { type: 'number', description: '動画の長さ（秒）。8（既定）か 15' },
      style: { type: 'string', description: '作風（言われなければ省く。既定はリアル）', enum: ['real', 'illustration', 'anime', 'fantasy'] },
      voice: { type: 'string', description: 'ナレーションの声（言われなければ省く）', enum: ['calm', 'bright', 'soft', 'strong'] },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      setId: rStr('作り始めたサイネージ用の組の ID（作業の状態を読むときに渡す）'),
      status: rStr('組の状態（作っている途中は making）', { enum: Object.keys(COLUMN_SIGNAGE_STATUS_LABELS) }),
      kind: rStr('作るもの（slides 画像・video 動画・narrated ナレーション付きスライド）', { enum: ['slides', 'video', 'narrated'] }),
      columnId: R_COLUMN_ID,
      title: rStr('元のコラムの題名', { label: true }),
      path: R_PATH,
      ...common('note', 'candidates'),
    },
  },
  async invoke(args, ctx) {
    const service = await columnsOf(ctx);
    const signage = ctx.columns?.signage;
    if (!service || !signage) return UNAVAILABLE;
    const kind = str(args['kind']) === 'video' ? 'video' : str(args['kind']) === 'narrated' ? 'narrated' : 'slides';
    // お金のかかる作りは、拡張機能からは行わない（Q-467）
    if (PAID_SIGNAGE_KINDS.has(kind) && (ctx.extensionOrigin === 'official' || ctx.extensionOrigin === 'private')) {
      return { available: false, reason: '動画とナレーション付きスライドはお金がかかるため、クルーからは作れません。画像（slides）なら作れます' };
    }
    const picked = await pickColumn(service, ctx, args, (c) => ['approved', 'scheduled', 'placed'].includes(c.status), '承認済みのコラム');
    if (!('column' in picked)) return picked;
    const c = picked.column;
    const r = await signage.make(viewer(ctx), c.id, kind, {
      seconds: Number(args['seconds']) === 15 ? 15 : 8, style: columnImageStyle(args['style']),
      ...(args['voice'] ? { voice: columnNarrationVoice(args['voice']) } : {}),
    });
    if ('error' in r) return { available: false, reason: r.error };
    return {
      available: true, setId: r.id, status: 'making', kind, columnId: c.id, title: c.title || c.theme, path: columnPath(c.id),
      note: '作り始めました。数分でできます。できたら（作れなかったときも）お知らせします',
    };
  },
};

export const COLUMN_TOOLS: Tool[] = [columnsDraft, columnsPreview, columnsSubmit, columnsPlace, columnsCover, columnsRules, columnsThemes, columnsPrepare, columnsSignageMake];
