/**
 * @file 販促物の作成のツール（仕様書 第41.10節・第54.4.5節）。作る（3 案）・案を選ぶ・直す・作り直す・探す・サイネージに流す・お知らせの下書きにする。
 * 秘書と付属の業務と拡張機能が使う。
 *
 * 会社が切っているときと、利用範囲の外の人には「使えない」と返す（呼ぶたびに `ctx.printDesigns.access()` で確かめる）。
 * どれも社外には何も出さない（サイネージは会社の中の画面。Web への掲載は、お知らせの作成の承認の後）。
 *
 * 物は `designId`（print.find の結果の id）で指す。無ければ題名の言葉、言葉も無ければ**頼んだ本人**がいちばん新しく直した物を選ぶ
 * （会社全体からは暗に選ばない。言葉がいくつにも当たれば、選ばずに候補を返す。第54.4.5節「作り直しの決まり」の 2）。
 */

import { PRINT_KIND_LABELS, PRINT_SIZES, PRINT_STATE_LABELS, printDesignPath, type PrintDesign, type PrintDesignSettings, type PrintState } from '@m2office/shared';
import type { ReturnSpec, Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import type { PrintDesignDetail, PrintDesignService } from './service.js';
import { PRINT_TEMPLATES, type PrintTemplateId } from './templates.js';

/** ツールに渡す販促物の作成の文脈。 */
export interface PrintDesignToolContext {
  service: PrintDesignService;
  /**
   * 依頼者がいま販促物の作成を使えるか。使えるなら会社の設定を返す。
   *
   * @returns 使えなければ `null`
   */
  access(): Promise<PrintDesignSettings | null>;
}

const UNAVAILABLE_REASON = '販促物の作成は使えません（会社で切っているか、利用範囲の外です）';
const UNAVAILABLE = { available: false, reason: UNAVAILABLE_REASON };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });
/** 日付の形（YYYY-MM-DD）。 */
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** 配色の名前（版の `palette`）。 */
const PALETTE_LABELS = ['白地に色の帯', '淡い地', '濃い地'];

/**
 * 行えなかった結果。印（`chosen` など）を返す道具は、印も false にする（第54.4.4節）。
 *
 * @param flag 印の名前（無ければ印を付けない）
 */
const failed = (reason: string, flag?: string, more: Record<string, unknown> = {}) => ({ available: false, ...(flag ? { [flag]: false } : {}), reason, ...more });

async function serviceOf(ctx: ToolContext): Promise<PrintDesignService | null> {
  if (!ctx.printDesigns) return null;
  return (await ctx.printDesigns.access()) ? ctx.printDesigns.service : null;
}

/** 秘書に返す 1 つの物の形。 */
function brief(r: PrintDesignDetail) {
  const current = r.versions.find((v) => v.id === r.design.currentVersionId);
  return {
    path: printDesignPath(r.design.id), title: r.design.title, kind: PRINT_KIND_LABELS[r.design.kind], size: PRINT_SIZES[r.design.size].label,
    state: PRINT_STATE_LABELS[r.state], proposals: current ? 0 : r.versions.filter((v) => v.proposal).length,
    checks: (current ?? r.versions[0])?.checks.map((c) => c.message) ?? [],
    signage: r.design.signage.state === 'on' ? `流している（${r.design.signage.screens.join('・')}）` : r.design.signage.state === 'waiting' ? '掲示の始まりから流す' : null,
  };
}

/** {@link brief} の返すもの。 */
const BRIEF_RETURN = (description: string): ReturnSpec => rObj({
  path: rStr('販促物の画面の場所'),
  title: rStr('題名', { label: true }),
  kind: rStr('種類', { enum: Object.values(PRINT_KIND_LABELS) }),
  size: rStr('大きさ（「A4」など）'),
  state: rStr('掲示の状態', { enum: Object.values(PRINT_STATE_LABELS) }),
  proposals: rNum('選ぶのを待っている案の数（案を選んだ後は 0）'),
  checks: rArr(rStr('確かめてほしいこと'), '点検の印（選んだ版。選ぶ前は 1 つ目の案）。断定ではない'),
  signage: rStr('サイネージに流している様子（流していなければ null）', { nullable: true }),
}, description);

/** 物の ID と、選んだ版の ID の返すもの。 */
const IDS_RETURN = {
  designId: rStr('販促物の ID（print.choose・print.revise・print.remake・print.signage・print.announce の designId に渡せる）'),
  versionId: rStr('いま選んでいる版の ID（print.choose の versionId に渡せる。案を選ぶ前は null）', { nullable: true }),
};

/** 案（版）1 つの返すもの。 */
const CHOICE_RETURN = rObj({
  versionId: rStr('版の ID（print.choose の versionId に渡せる）'),
  no: rNum('版の番号（3 案は 1〜3。直した版は 4 から。print.choose の no に渡せる）'),
  label: rStr('案の名前（「案 1（上の帯・白地に色の帯）」など）', { label: true }),
}, '案 1 つ');

/** 版を選べる形にする。 */
function choicesOf(r: PrintDesignDetail, onlyProposals: boolean) {
  return r.versions.filter((v) => !onlyProposals || v.proposal).map((v) => {
    const template = PRINT_TEMPLATES[v.template as PrintTemplateId]?.label ?? v.template;
    const look = `${template}・${PALETTE_LABELS[v.palette] ?? ''}`;
    return { versionId: v.id, no: v.no, label: v.proposal ? `案 ${v.no}（${look}）` : `版 ${v.no}（${v.instruction || look}）` };
  });
}

/** 行えたときの、物の ID と選んだ版の ID。 */
const ids = (r: PrintDesignDetail) => ({ designId: r.design.id, versionId: r.design.currentVersionId });

/** 1 つに決まらないときの候補（共通の `candidates` の形。第54.4.2節）。名前は「題名（種類・状態・作った人）」。 */
const candidateOf = (d: PrintDesign & { state: PrintState }, ctx: ToolContext) => ({
  id: d.id,
  label: `${d.title}（${[PRINT_KIND_LABELS[d.kind], PRINT_STATE_LABELS[d.state], d.createdBy === ctx.userId ? '' : d.createdByName].filter(Boolean).join('・')}）`,
});

/** 物を指す入れるもの（designId・query）。 */
const TARGET_ARGS = (what: string) => ({
  designId: { type: 'string' as const, description: `${what}の ID（print.find の結果の id か、print.create などの結果の designId）。あれば query より先に使う` },
  query: { type: 'string' as const, description: `${what}の題名・置き場所・種類の言葉。designId が無いときに使う。どちらも無ければ、頼んだ本人がいちばん新しく直した物` },
});

/**
 * 物を選ぶ。`designId` があればその物、無ければ題名の言葉、言葉も無ければ頼んだ本人がいちばん新しく直した物。
 * 言葉がいくつにも当たれば、選ばずに候補を返す。ほかの人の物を暗に選ばない（第54.4.5節「作り直しの決まり」の 2）。
 *
 * @returns 選んだ物か、行えなかった理由（と候補）
 */
async function pick(service: PrintDesignService, ctx: ToolContext, args: Record<string, unknown>): Promise<
  { design: PrintDesign } | { reason: string; candidates?: { id: string; label: string }[] }
> {
  const id = str(args['designId']);
  if (id) {
    // ID で指したときは、画面と同じ決まりで見る（会社の中の物で、販促物の作成を使える人なら見て直せる）
    const r = await service.get(who(ctx), id);
    return r ? { design: r.design } : { reason: 'その販促物は見つかりません（designId を確かめてください）' };
  }
  const list = await service.list(who(ctx));
  const q = str(args['query']);
  if (!q) {
    const mine = list.find((d) => d.createdBy === ctx.userId);
    return mine ? { design: mine } : { reason: 'あなたが作った販促物がありません。designId か題名の言葉で指してください' };
  }
  const words = q.normalize('NFKC').split(/[\s　、]+/).filter(Boolean);
  const hits = list.filter((d) => words.every((w) => `${d.title} ${d.place} ${PRINT_KIND_LABELS[d.kind]}`.normalize('NFKC').includes(w)));
  if (hits.length === 1) return { design: hits[0]! };
  if (hits.length > 1) return { reason: `「${q}」に当たる販促物がいくつもあります。どれか選んでください`, candidates: hits.slice(0, 8).map((d) => candidateOf(d, ctx)) };
  return { reason: 'その販促物は見つかりません' };
}

/** 掲示の欄（決まった値で渡す。推論で変えない。第54.4.5節「作り直しの決まり」の 3）。 */
const POST_ARGS = {
  title: { type: 'string' as const, description: '題名（決まった値で渡すとき。そのまま使う）' },
  postFrom: { type: 'string' as const, description: '掲示の始まり（YYYY-MM-DD。決まった値で渡すとき）' },
  postTo: { type: 'string' as const, description: '掲示の終わり（YYYY-MM-DD。決まった値で渡すとき）' },
  place: { type: 'string' as const, description: '置き場所（「レジ横」など。決まった値で渡すとき）' },
};

/** 文面の欄（決まった値で渡す。推論で変えない）。 */
const COPY_KEYS = ['headline', 'sub', 'body', 'period', 'price', 'note'] as const;
const COPY_ARGS = {
  headline: { type: 'string' as const, description: '見出し（決まった値で渡すとき。そのまま使う）' },
  sub: { type: 'string' as const, description: 'ひとこと（見出しの下の短い文。決まった値で渡すとき）' },
  body: { type: 'string' as const, description: '本文（箇条は改行で分ける。決まった値で渡すとき）' },
  period: { type: 'string' as const, description: '紙に載せる期間・日時の文（「3/1（土）〜3/15（土）」など。決まった値で渡すとき）' },
  price: { type: 'string' as const, description: '値段・割引の文（決まった値で渡すとき）' },
  note: { type: 'string' as const, description: '注意書き（決まった値で渡すとき）' },
};

/** 渡された掲示の欄（文字のものだけ）。 */
function postOf(args: Record<string, unknown>): { title?: string; postFrom?: string | null; postTo?: string | null; place?: string } {
  const out: { title?: string; postFrom?: string | null; postTo?: string | null; place?: string } = {};
  if (typeof args['title'] === 'string' && args['title'].trim()) out.title = args['title'];
  if (typeof args['postFrom'] === 'string') out.postFrom = args['postFrom'].trim() || null;
  if (typeof args['postTo'] === 'string') out.postTo = args['postTo'].trim() || null;
  if (typeof args['place'] === 'string') out.place = args['place'];
  return out;
}

/** 掲示の欄を、物を作る・直す前に確かめる。 */
function postProblem(post: ReturnType<typeof postOf>): string | null {
  for (const d of [post.postFrom, post.postTo]) if (d && !DATE.test(d)) return '掲示の日付は YYYY-MM-DD で渡してください';
  if (post.postFrom && post.postTo && post.postTo < post.postFrom) return '掲示の終わりは、始まりより後にしてください';
  return null;
}

/** 渡された文面の欄（文字のものだけ）。 */
function copyOf(args: Record<string, unknown>): Partial<Record<(typeof COPY_KEYS)[number], string>> {
  return Object.fromEntries(COPY_KEYS.filter((k) => typeof args[k] === 'string').map((k) => [k, args[k] as string]));
}

/**
 * 掲示の欄を入れる（題名・期間・置き場所）。
 *
 * @returns 入れられなかった理由（行えたうえで添える知らせ）。入れたか、渡されていなければ `null`
 */
async function applyPost(service: PrintDesignService, ctx: ToolContext, designId: string, post: ReturnType<typeof postOf>): Promise<string | null> {
  if (!Object.keys(post).length) return null;
  const e = await service.setPost(who(ctx), designId, post);
  return e ? `題名・掲示の期間・置き場所は入れられませんでした（${e}）` : null;
}

/** 作る・直す・作り直す・選ぶで、物を返すときに使う返すもの。 */
const DESIGN_RESULT = (key: string, description: string) => ({
  ...IDS_RETURN,
  [key]: BRIEF_RETURN(description),
  ...common('note'),
});

/**
 * 作る（「春の決算セールのチラシを A4 で。3/1〜15、全品 10% オフ」）。文面と 3 案を作る。
 *
 * @remarks 危険度 `write-internal`。社内に物を作るだけ。生成 AI の画像は会社の外部の AI の方針に従う
 */
export const printCreate: Tool = {
  name: 'print.create',
  risk: 'write-internal',
  activityLabel: '販促物の案を作っています',
  helpText: 'ポップ・チラシ・パンフレット・案内・ポスター・ショップカードの案を 3 つ作ります',
  description: '販促物を作る。request は頼みの文のまま（用件・期間・値段など）。kind は pop・flyer・brochure・notice・poster・card・tags（値札。在庫の品目の名前と値段から A4 に 10 枚の札。言われたときだけ）。size は A6・A5・A4・A3・A2・B5・B2・postcard・card・A4-3fold・A4-2fold（言われたときだけ）。photoFileId は渡された写真のファイルの ID（あれば）。'
    + 'title・postFrom・postTo・place は決まった値で渡すときだけ（そのまま入れる）。'
    + '3 案を作り、どれも選ばない（versionId は null）。choices の versionId か no を print.choose に渡して 1 つを選ぶ。designId は print.choose・print.revise などに渡せる',
  args: {
    properties: {
      request: { type: 'string', description: '頼みの文' },
      kind: { type: 'string', description: '種類' },
      size: { type: 'string', description: '大きさ' },
      photoFileId: { type: 'string', description: '写真のファイルの ID' },
      ...POST_ARGS,
    },
    required: ['request'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...DESIGN_RESULT('created', '作った物'),
      choices: rArr(CHOICE_RETURN, '選ぶのを待っている 3 案（print.choose で 1 つを選ぶ）'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const post = postOf(args);
    const bad = postProblem(post);
    if (bad) return failed(bad);
    const made = await service.create(who(ctx), { request: args['request'], kind: args['kind'], size: args['size'], photoFileId: args['photoFileId'] });
    if ('error' in made) return failed(made.error);
    const late = await applyPost(service, ctx, made.design.id, post);
    const r = (await service.get(who(ctx), made.design.id)) ?? made;
    return {
      available: true, ...ids(r), created: brief(r), choices: choicesOf(r, true),
      note: [late, '3 案を作りました。1 つを選んでから、直したいことを頼めます。言われていない値段・期間は書いていません'].filter(Boolean).join('。'),
    };
  },
};

/**
 * 3 案から 1 つを選ぶ（「2 番目の案にして」）。画面の「これにする」と同じ処理。前の版に戻すときにも使える。
 *
 * @remarks 危険度 `write-internal`。社内の物の選んだ版を変えるだけ。サイネージに流している物は、選んだ版に差し替わる（会社の中の画面。第41.18節）
 */
export const printChoose: Tool = {
  name: 'print.choose',
  risk: 'write-internal',
  activityLabel: '販促物の案を選んでいます',
  helpText: '作った販促物の 3 案から 1 つを選びます（前の版に戻すこともできます）',
  description: '販促物の案（版）を 1 つ選ぶ。物は designId（print.create・print.find の結果）か query（題名の言葉）で指す。どちらも無ければ、頼んだ本人がいちばん新しく直した物。'
    + '案は versionId（print.create の結果の choices の versionId）か no（案の番号。3 案は 1〜3）で指す。どちらも無ければ選ばずに choices を返す。'
    + '言葉がいくつにも当たれば、選ばずに candidates（id・label）を返すので、選んだ id を designId に入れて呼び直す。サイネージに流している物は、選んだ版に差し替わる',
  args: {
    properties: {
      ...TARGET_ARGS('選ぶ物'),
      versionId: { type: 'string', description: '選ぶ版の ID（print.create の結果の choices の versionId）。あれば no より先に使う' },
      no: { type: 'number', description: '選ぶ案の番号（3 案は 1〜3。直した版は 4 から）' },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      chosen: rBool('選べたか。false なら理由は reason'),
      ...DESIGN_RESULT('design', '選んだ後の物'),
      no: opt(rNum('選んだ版の番号')),
      choices: opt(rArr(CHOICE_RETURN, '選べる版（案を指していなかったとき・指した案が無かったときに返す）')),
      ...common('candidates'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return failed(UNAVAILABLE_REASON, 'chosen');
    const t = await pick(service, ctx, args);
    if (!('design' in t)) return failed(t.reason, 'chosen', t.candidates ? { candidates: t.candidates } : {});
    const before = await service.get(who(ctx), t.design.id);
    if (!before) return failed('その販促物は見つかりません', 'chosen');
    const vid = str(args['versionId']);
    const no = typeof args['no'] === 'number' ? args['no'] : typeof args['no'] === 'string' && /^\d+$/.test(args['no'].trim()) ? Number(args['no']) : null;
    const v = vid ? before.versions.find((x) => x.id === vid) : no !== null ? before.versions.find((x) => x.no === no) : undefined;
    const choices = choicesOf(before, before.versions.some((x) => x.proposal) && !before.design.currentVersionId);
    if (!vid && no === null) return failed('どの案を選ぶか、no（案の番号）か versionId で指してください', 'chosen', { designId: before.design.id, choices });
    if (!v) return failed('その案は見つかりません', 'chosen', { designId: before.design.id, choices });
    const e = await service.choose(who(ctx), before.design.id, v.id);
    if (e) return failed(e, 'chosen', { designId: before.design.id });
    const r = (await service.get(who(ctx), before.design.id))!;
    return { available: true, chosen: true, ...ids(r), no: v.no, design: brief(r) };
  },
};

/**
 * 直す（「見出しをもっと大きく」「落ち着いた色に」「画像を描き直して」）。新しい版にする。
 *
 * @remarks 危険度 `write-internal`
 */
export const printRevise: Tool = {
  name: 'print.revise',
  risk: 'write-internal',
  activityLabel: '販促物を直しています',
  helpText: '作った販促物を、頼みのとおりに直します（新しい版にします）',
  description: '販促物を直す。物は designId（print.find・print.create などの結果）か query（題名の言葉）で指す。どちらも無ければ、頼んだ本人がいちばん新しく直した物（ほかの人の物は選ばない）。'
    + 'instruction は直したいことの文のまま。photoFileId は差し替える写真のファイルの ID（あれば）。'
    + 'headline・sub・body・period・price・note は文面を決まった値で渡すとき（そのまま入れる。instruction の直しの後に入れる）。title・postFrom・postTo・place は題名・掲示の期間・置き場所を決まった値で渡すとき。'
    + '言葉がいくつにも当たれば、直さずに candidates（id・label）を返すので、選んだ id を designId に入れて呼び直す',
  args: {
    properties: {
      ...TARGET_ARGS('直す物'),
      instruction: { type: 'string', description: '直したいこと' },
      photoFileId: { type: 'string', description: '写真のファイルの ID' },
      ...COPY_ARGS,
      ...POST_ARGS,
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { ...DESIGN_RESULT('revised', '直した後の物（新しい版を選んだ状態）'), ...common('candidates') } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const instruction = str(args['instruction']);
    const photo = str(args['photoFileId']);
    const copy = copyOf(args);
    const post = postOf(args);
    if (!instruction && !photo && !Object.keys(copy).length && !Object.keys(post).length) return failed('直したいことを書いてください（例: 「見出しをもっと大きく」）');
    const bad = postProblem(post);
    if (bad) return failed(bad);
    const t = await pick(service, ctx, args);
    if (!('design' in t)) return failed(t.reason, undefined, t.candidates ? { candidates: t.candidates } : {});
    const id = t.design.id;
    if (instruction || photo) {
      const r = await service.revise(who(ctx), id, instruction, photo || undefined);
      if ('error' in r) return failed(r.error, undefined, { designId: id });
    }
    if (Object.keys(copy).length) {
      const r = await service.editCopy(who(ctx), id, copy);
      if ('error' in r) return failed(r.error, undefined, { designId: id });
    }
    const late = await applyPost(service, ctx, id, post);
    const r = (await service.get(who(ctx), id))!;
    return { available: true, ...ids(r), revised: brief(r), ...(late ? { note: late } : {}) };
  },
};

/**
 * 作り直す（「去年の夏祭りのチラシを今年の日付で」）。前の物を元に新しい物を作る。
 *
 * @remarks 危険度 `write-internal`
 */
export const printRemake: Tool = {
  name: 'print.remake',
  risk: 'write-internal',
  activityLabel: '販促物を作り直しています',
  helpText: '前に作った販促物を元に、日付などを直した新しい物を作ります',
  description: '前の販促物から作り直す（新しい物になり、元の物は残る）。元の物は designId（print.find の結果の id）か query（題名の言葉）で指す。どちらも無ければ、頼んだ本人がいちばん新しく直した物。'
    + 'instruction は直したいことの文のまま（「今年の日付で」など）。title・postFrom・postTo・place は決まった値で渡すとき（推論で読んだ期間より先に使う）。'
    + '返す designId は新しい物の ID（fromDesignId は元の物）。言葉がいくつにも当たれば、作らずに candidates（id・label）を返すので、選んだ id を designId に入れて呼び直す',
  args: {
    properties: {
      ...TARGET_ARGS('元の物'),
      instruction: { type: 'string', description: '直したいこと' },
      ...POST_ARGS,
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...DESIGN_RESULT('remade', '作り直した新しい物（版を選んだ状態）'),
      from: rStr('元の物の題名', { label: true }),
      fromDesignId: rStr('元の物の ID'),
      ...common('candidates'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const post = postOf(args);
    const bad = postProblem(post);
    if (bad) return failed(bad);
    const t = await pick(service, ctx, args);
    if (!('design' in t)) return failed(t.reason, undefined, t.candidates ? { candidates: t.candidates } : {});
    const made = await service.remake(who(ctx), t.design.id, args['instruction']);
    if ('error' in made) return failed(made.error, undefined, { fromDesignId: t.design.id });
    const late = await applyPost(service, ctx, made.design.id, post);
    const r = (await service.get(who(ctx), made.design.id)) ?? made;
    return { available: true, ...ids(r), remade: brief(r), from: t.design.title, fromDesignId: t.design.id, ...(late ? { note: late } : {}) };
  },
};

/**
 * 探す（「いま貼っているポスターは？」「入口のポスターは？」）。
 *
 * @remarks 危険度 `read`
 */
export const printFind: Tool = {
  name: 'print.find',
  risk: 'read',
  activityLabel: '販促物を探しています',
  helpText: '作った販促物を、掲示の状態や置き場所で探します',
  description: '販促物を探す。query は題名・置き場所・種類の言葉（空なら全部）。state は posted（掲示中）・upcoming（これから）・ended（期間が終わった）・draft（下書き）',
  args: {
    properties: {
      query: { type: 'string', description: '題名・置き場所・種類の言葉' },
      state: { type: 'string', description: 'posted・upcoming・ended・draft' },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      path: rStr('販促物の一覧の画面の場所'),
      ...common('count'),
      items: rArr(rObj({
        id: rStr('販促物の ID（物を ID で指すときに使う）'),
        path: rStr('販促物の画面の場所'),
        title: rStr('題名', { label: true }),
        kind: rStr('種類', { enum: Object.values(PRINT_KIND_LABELS) }),
        state: rStr('掲示の状態', { enum: Object.values(PRINT_STATE_LABELS) }),
        place: rStr('置き場所（無ければ null）', { nullable: true }),
        period: rStr('掲示の期間（「YYYY-MM-DD〜YYYY-MM-DD」の形。片方だけのこともある。無ければ null）', { nullable: true }),
      }, '販促物 1 つ'), '当たった販促物（新しく直した順。20 件まで。count は 20 に切る前の数）'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const words = str(args['query']).normalize('NFKC').split(/[\s　、]+/).filter(Boolean);
    const state = str(args['state']);
    const list = (await service.list(who(ctx)))
      .filter((d) => !state || d.state === state)
      .filter((d) => words.every((w) => `${d.title} ${d.place} ${PRINT_KIND_LABELS[d.kind]}`.normalize('NFKC').includes(w)));
    return {
      available: true, path: '/print-designs', count: list.length,
      items: list.slice(0, 20).map((d) => ({
        id: d.id, path: printDesignPath(d.id), title: d.title, kind: PRINT_KIND_LABELS[d.kind], state: PRINT_STATE_LABELS[d.state], place: d.place || null,
        period: d.postFrom || d.postTo ? `${d.postFrom ?? ''}〜${d.postTo ?? ''}` : null,
      })),
    };
  },
};

/**
 * サイネージに流す・止める（「このチラシをサイネージに流して」「サイネージから外して」）。掲示の始まりより前なら、始まりから流す。
 *
 * @remarks 危険度 `write-internal`。会社の中の画面に出すだけで、社外には出さない（承認は挟まない。第41.18節）
 */
export const printSignage: Tool = {
  name: 'print.signage',
  risk: 'write-internal',
  activityLabel: '販促物をサイネージに流しています',
  helpText: '作った販促物を、サイネージのすべての画面に流します（止めることもできます）',
  description: '販促物をサイネージに流す・止める（会社の中の画面なので、承認は挟まない）。物は designId（print.find・print.create などの結果）か query（題名の言葉）で指す。どちらも無ければ、頼んだ本人がいちばん新しく直した物。'
    + 'action は start（流す）か stop（止める）。案を選ぶ前の物は流せない（先に print.choose で選ぶ）。'
    + '言葉がいくつにも当たれば、流さずに candidates（id・label）を返すので、選んだ id を designId に入れて呼び直す',
  args: {
    properties: {
      ...TARGET_ARGS('流す物'),
      action: { type: 'string', description: 'start か stop' },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      designId: rStr('販促物の ID'),
      path: rStr('販促物の画面の場所'),
      signage: rStr('サイネージの様子（on: 流している・waiting: 掲示の始まりから流す・off: 止めた）', { enum: ['on', 'waiting', 'off'] }),
      title: opt(rStr('流した物の題名', { label: true })),
      stopped: opt(rStr('止めた物の題名', { label: true })),
      screens: opt(rArr(rStr('画面の名前', { label: true }), '流している画面')),
      waiting: opt(rStr('掲示の始まりから流すことの知らせ')),
      ...common('candidates'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const t = await pick(service, ctx, args);
    if (!('design' in t)) return failed(t.reason, undefined, t.candidates ? { candidates: t.candidates } : {});
    const d = t.design;
    const base = { designId: d.id, path: printDesignPath(d.id) };
    if (str(args['action']) === 'stop') {
      const e = await service.stopSignage(who(ctx), d.id);
      return e ? failed(e, undefined, { designId: d.id }) : { available: true, ...base, signage: 'off', stopped: d.title };
    }
    const r = await service.toSignage(who(ctx), d.id);
    if ('error' in r) return failed(r.error, undefined, { designId: d.id });
    return {
      available: true, ...base, title: d.title, signage: r.state,
      ...(r.state === 'waiting' ? { waiting: `掲示の始まり（${d.postFrom}）から流します` } : { screens: r.screens }),
    };
  },
};

/**
 * お知らせの作成の下書きにする（「このチラシを Web のお知らせにも」）。出すのはお知らせの作成の承認の後。
 *
 * @remarks 危険度 `write-internal`。下書きを作るだけで、社外には出さない（第41.18節）
 */
export const printAnnounce: Tool = {
  name: 'print.announce',
  risk: 'write-internal',
  activityLabel: '販促物からお知らせの下書きを作っています',
  helpText: '作った販促物の文面から、お知らせの作成の下書きを作ります（出すのは承認の後）',
  description: '販促物の文面から、お知らせの作成の下書きを作る（出さない）。物は designId（print.find・print.create などの結果）か query（題名の言葉）で指す。どちらも無ければ、頼んだ本人がいちばん新しく直した物。'
    + '返す announcementId は、お知らせの道具（announcements.revise・announcements.submit など）の announcementId に渡せる。出すのはお知らせの承認の後。'
    + '言葉がいくつにも当たれば、作らずに candidates（id・label）を返すので、選んだ id を designId に入れて呼び直す',
  args: {
    properties: {
      ...TARGET_ARGS('元にする物'),
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      designId: rStr('元にした販促物の ID'),
      from: rStr('元にした販促物の題名', { label: true }),
      announcementId: rStr('作ったお知らせの下書きの ID（お知らせの道具の announcementId に渡せる）'),
      path: rStr('お知らせの下書きの画面の場所'),
      ...common('note', 'candidates'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const t = await pick(service, ctx, args);
    if (!('design' in t)) return failed(t.reason, undefined, t.candidates ? { candidates: t.candidates } : {});
    const d = t.design;
    const r = await service.toAnnouncement(who(ctx), d.id);
    if ('error' in r) return failed(r.error, undefined, { designId: d.id });
    return {
      available: true, designId: d.id, from: d.title, announcementId: r.announcementId, path: `/announcements/${encodeURIComponent(r.announcementId)}`,
      note: '下書きを作りました。出す先と文を確かめてから、お知らせの画面で承認へ進めてください',
    };
  },
};

/** 販促物の作成のツール。 */
export const PRINT_DESIGN_TOOLS: Tool[] = [printCreate, printChoose, printRevise, printRemake, printFind, printSignage, printAnnounce];
