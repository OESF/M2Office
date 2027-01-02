/**
 * @file 画像と動画の作成のツール（仕様書 第64.13節・第54.4.5節）。作る・直す・探す・サイネージに送る。秘書と付属の業務と拡張機能が使う。
 *
 * 会社が切っているときと、利用範囲の外の人には「使えない」と返す（呼ぶたびに `ctx.mediaStudio.access()` で確かめる）。どれも社外には何も出さない。
 *
 * 物は `workId`（media.find の結果の id）で指す。無ければ題名の言葉、言葉も無ければ**頼んだ本人**がいちばん新しく直した物を選ぶ。
 * 言葉がいくつにも当たれば、選ばずに候補を返す。
 */

import { MEDIA_SIDES, mediaWorkPath, type MediaSide, type MediaStudioSettings, type MediaWork } from '@m2office/shared';
import type { ReturnSpec, Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import type { MediaStudioService } from './service.js';

/** ツールに渡す画像と動画の作成の文脈。 */
export interface MediaStudioToolContext {
  service: MediaStudioService;
  /**
   * 依頼者がいま使えるか。使えるなら会社の設定を返す。
   *
   * @returns 使えなければ `null`
   */
  access(): Promise<MediaStudioSettings | null>;
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });
const failed = (reason: string, more: Record<string, unknown> = {}) => ({ available: false, reason, ...more });
const UNAVAILABLE = failed('画像と動画の作成は使えません（会社で切っているか、利用範囲の外です）');
/** 探すときに見る数（新しく直した順）。 */
const LOOK = 500;
const SIDE_LABELS = Object.values(MEDIA_SIDES).map((s) => s.label);

async function serviceOf(ctx: ToolContext): Promise<MediaStudioService | null> {
  if (!ctx.mediaStudio) return null;
  return (await ctx.mediaStudio.access()) ? ctx.mediaStudio.service : null;
}

const words = (q: unknown) => str(q).normalize('NFKC').split(/[\s、]+/).filter(Boolean);
const hits = (w: MediaWork, q: string[]) => q.every((x) => `${w.title} ${w.request}`.normalize('NFKC').includes(x));

/** 物を 1 つに決める。決まらなければ理由と候補。 */
async function pick(service: MediaStudioService, ctx: ToolContext, args: Record<string, unknown>): Promise<{ work: MediaWork } | { reason: string; candidates?: { id: string; label: string }[] }> {
  const id = str(args['workId']);
  if (id) {
    const r = await service.get(who(ctx), id);
    return r ? { work: r.work } : { reason: '作ったものが見つかりません' };
  }
  const { items } = await service.page(who(ctx), { limit: LOOK, offset: 0 });
  const q = words(args['query']);
  if (!q.length) {
    const mine = items.find((w) => w.createdBy === ctx.userId);
    return mine ? { work: mine } : { reason: 'まだ作ったものがありません。先に作ってください' };
  }
  const found = items.filter((w) => hits(w, q));
  if (found.length === 1) return { work: found[0]! };
  if (!found.length) return { reason: `「${q.join(' ')}」に当たるものは見つかりません` };
  return { reason: `「${q.join(' ')}」に当たるものが ${found.length} 件あります`, candidates: found.slice(0, 10).map((w) => ({ id: w.id, label: `${w.title}（${w.createdByName || '作った人は不明'}・${w.updatedAt.slice(0, 10)}）` })) };
}

/** 物を指す引数。 */
const TARGET_ARGS = (what: string) => ({
  workId: { type: 'string' as const, description: `${what}の ID（media.find などの結果）` },
  query: { type: 'string' as const, description: `${what}の題名の言葉（ID が分からないとき）` },
});

const IMAGE_RETURN = (description: string): ReturnSpec => rObj({
  path: rStr('開く画面の場所'),
  title: rStr('題名', { label: true }),
  headline: rStr('見出し（無ければ空）'),
  sub: rStr('ひとこと（無ければ空）'),
  price: rStr('値段・割引（無ければ空）'),
  period: rStr('期間（無ければ空）'),
  art: rStr('絵', { enum: ['AI の絵', '渡された写真', '会社の色の地'] }),
  sides: rArr(rStr('向き', { enum: SIDE_LABELS }), '作ってある向き'),
  notes: rArr(rStr('伝えること'), '外した字・確かめてほしいこと。断定ではない'),
  video: opt(rObj({
    seconds: rNum('長さ（秒）'),
    state: rStr('作っている段', { enum: ['作っています', 'できています', '作れませんでした'] }),
    scenes: rArr(rStr('場面に出る字'), '台本の場面（順に）'),
  }, '動画のとき。画像なら無い')),
}, description);

const MADE = (key: string, description: string) => ({
  workId: rStr('作ったものの ID（media.revise・media.signage の workId に渡せる）'),
  [key]: IMAGE_RETURN(description),
});

/** 秘書に返す 1 つの形。 */
function brief(r: NonNullable<Awaited<ReturnType<MediaStudioService['get']>>>) {
  const v = r.versions.find((x) => x.id === r.work.currentVersionId) ?? r.versions[0]!;
  return {
    path: mediaWorkPath(r.work.id), title: r.work.title, ...v.text, art: v.art === 'ai' ? 'AI の絵' : v.art === 'photo' ? '渡された写真' : '会社の色の地',
    sides: v.sides.map((s) => MEDIA_SIDES[s].label), notes: v.notes,
    ...(v.video ? {
      video: {
        seconds: v.video.script.seconds, state: v.video.state === 'ready' ? 'できています' : v.video.state === 'failed' ? '作れませんでした' : '作っています',
        scenes: v.video.script.scenes.map((x) => [x.head, `${x.number}${x.unit}`, ...x.lines, x.sub].filter(Boolean).join('／')),
      },
    } : {}),
  };
}

/**
 * 画像か動画を作る（「焼きたてメロンパンの画像を作って。1 個 380 円」「30 秒の動画にして」）。1 回に 1 つ。動画は台本を決めて返し、描くのは後ろで行う。
 *
 * @remarks 危険度 `write-internal`。社内に物を作るだけ。AI の絵は会社の外部の AI の方針と、月の上限に従う
 */
export const mediaCreate: Tool = {
  name: 'media.create',
  risk: 'write-internal',
  activityLabel: '画像か動画を作っています',
  helpText: '画面（サイネージ）に映す画像か動画を 1 つ作ります',
  description: '画面（サイネージ）に映す画像か、文字の動く動画を 1 つ作る。request は頼みの文のまま（言い換えない）。photoFileId は渡された写真のファイルの ID（あれば）。side は landscape（横）・portrait（縦）・both（両方）を、言われたときだけ。'
    + 'kind は image（画像）か video（動画）、seconds は動画の長さ（15・30・60）を、言われたときだけ。動画は台本だけを先に返し、描くのは後ろで進む（数分。できたら本人に知らせる）。できあがりを待たずに答えてよい。'
    + '言われていない値段・期間は入れない。サイネージに出すには、続けて media.signage に workId を渡す（頼まれたときだけ）',
  args: {
    properties: {
      request: { type: 'string', description: '頼みの文' },
      photoFileId: { type: 'string', description: '写真のファイルの ID' },
      side: { type: 'string', enum: ['landscape', 'portrait', 'both'], description: '向き（言われたときだけ）' },
      kind: { type: 'string', enum: ['image', 'video'], description: '画像か動画か（言われたときだけ）' },
      seconds: { type: 'string', enum: ['15', '30', '60'], description: '動画の長さ（秒。言われたときだけ）' },
    },
    required: ['request'],
  },
  returns: { properties: MADE('created', '作った画像か動画') },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const side = str(args['side']);
    const r = await service.create(who(ctx), {
      request: args['request'], photoFileId: args['photoFileId'], kind: args['kind'], seconds: args['seconds'], ...(side ? { sides: side === 'both' ? ['landscape', 'portrait'] satisfies MediaSide[] : [side] } : {}),
    });
    return 'error' in r ? failed(r.error) : { available: true, workId: r.work.id, created: brief(r) };
  },
};

/**
 * 直す（「字をもっと大きく」「値段を 380 円に」「別の案にして」「縦も作って」「2 番目の場面を短く」）。新しい版にする。
 *
 * @remarks 危険度 `write-internal`。サイネージに送った物は、送り直すまで変わらない
 */
export const mediaRevise: Tool = {
  name: 'media.revise',
  risk: 'write-internal',
  activityLabel: '画像か動画を直しています',
  helpText: '作った画像と動画を、頼みのとおりに直します',
  description: '作った画像か動画を直す（新しい版にする）。動画は台本を直して返し、描き直しは後ろで進む（できたら本人に知らせる）。物は workId か query（題名の言葉）で指す。どちらも無ければ、頼んだ本人がいちばん新しく直した物。instruction は頼みの文のまま。photoFileId は差し替える写真（あれば）。'
    + '言葉がいくつにも当たれば、直さずに candidates（id・label）を返すので、選んだ id を workId に入れて呼び直す。サイネージに出している物は変わらないので、送り直すなら media.signage を呼ぶ',
  args: {
    properties: {
      ...TARGET_ARGS('直す物'),
      instruction: { type: 'string', description: '直したいこと（頼みの文のまま）' },
      photoFileId: { type: 'string', description: '差し替える写真のファイルの ID' },
    },
    required: ['instruction'],
  },
  returns: {
    properties: {
      ...MADE('revised', '直した画像か動画'),
      onSignage: opt(rArr(rStr('画面の名前', { label: true }), '前の版を送ってある画面（送り直すまで前の版のまま）')),
      ...common('candidates'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const t = await pick(service, ctx, args);
    if (!('work' in t)) return failed(t.reason, t.candidates ? { candidates: t.candidates } : {});
    const r = await service.revise(who(ctx), t.work.id, args['instruction'], args['photoFileId']);
    if ('error' in r) return failed(r.error, { workId: t.work.id });
    return { available: true, workId: r.work.id, revised: brief(r), ...(r.work.sent.length ? { onSignage: r.work.sent.map((x) => x.screenName) } : {}) };
  },
};

/**
 * 作った画像と動画を探す（「前に作ったメロンパンの画像は？」）。
 *
 * @remarks 危険度 `read`
 */
export const mediaFind: Tool = {
  name: 'media.find',
  risk: 'read',
  activityLabel: '作ったものを探しています',
  helpText: '画像と動画の作成で作ったものを探します',
  description: '画像と動画の作成で作ったものを探す。query は題名か頼みの言葉（空なら新しい順）',
  args: { properties: { query: { type: 'string', description: '題名か頼みの言葉' } } },
  returns: {
    properties: {
      path: rStr('一覧の画面の場所'),
      ...common('count'),
      items: rArr(rObj({
        id: rStr('作ったものの ID（media.revise・media.signage の workId に渡せる）'),
        path: rStr('開く画面の場所'),
        title: rStr('題名', { label: true }),
        kind: rStr('種類', { enum: ['画像', '動画'] }),
        createdBy: rStr('作った人', { label: true }),
        updatedAt: rStr('最後に直した日時'),
        screens: rArr(rStr('画面の名前', { label: true }), '送ったサイネージの画面'),
      }, '作ったもの 1 つ'), '当たったもの（新しく直した順。20 件まで。count は 20 に切る前の数）'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const q = words(args['query']);
    const list = (await service.page(who(ctx), { limit: LOOK, offset: 0 })).items.filter((w) => hits(w, q));
    return {
      available: true, path: mediaWorkPath(), count: list.length,
      items: list.slice(0, 20).map((w) => ({ id: w.id, path: mediaWorkPath(w.id), title: w.title, kind: w.kind === 'video' ? '動画' : '画像', createdBy: w.createdByName, updatedAt: w.updatedAt, screens: w.sent.map((x) => x.screenName) })),
    };
  },
};

/**
 * サイネージに送る（「入口の画面に流して」）。素材に登録して、画面のスケジュールの最後に足す。
 *
 * @remarks 危険度 `write-internal`。会社の中の画面に出すだけで、社外には出さない（承認は挟まない。ADR-0051）。
 * 人が言わないうちに画面に出さないため、拡張機能の業務からは呼べない（第64.13節）
 */
export const mediaSignage: Tool = {
  name: 'media.signage',
  risk: 'write-internal',
  activityLabel: 'サイネージに送っています',
  helpText: '作った画像と動画を、サイネージの画面に送ります',
  description: '作った画像か動画をサイネージに送る。作っている途中の動画と、画面の向きのものがまだ無い動画は、できあがったら送るように覚える（later が true）。**人が「サイネージに出して」と言ったときだけ呼ぶ**。物は workId か query で指す。どちらも無ければ、頼んだ本人がいちばん新しく直した物。'
    + 'screen は画面の名前の言葉（言われなければ空。すべての画面に送る）。action は send（スケジュールの最後に足す）・register（素材に登録するだけ）・call_back（番号や案内を呼び出すときの背景の画像にする）。'
    + 'replace は no のときだけ、前に送ったものを残して足す（ふつうは前の版と入れ替える）。screen が分からなければ、送らずに screens（画面の名前）を返す',
  args: {
    properties: {
      ...TARGET_ARGS('送る物'),
      screen: { type: 'string', description: '画面の名前の言葉（言われたときだけ）' },
      action: { type: 'string', enum: ['send', 'register', 'call_back'], description: 'send か register か call_back' },
      replace: { type: 'string', enum: ['yes', 'no'], description: '前に送ったものと入れ替えるか' },
    },
  },
  returns: {
    properties: {
      workId: rStr('送ったものの ID'),
      path: rStr('開く画面の場所'),
      title: rStr('題名', { label: true }),
      sent: rArr(rStr('画面の名前', { label: true }), '送った画面（登録しただけなら空）'),
      count: rNum('送った画面の数'),
      later: rBool('動画を作っている途中か、画面の向きのものをこれから作るので、できあがってから送るか'),
      problems: rArr(rStr('送れなかった画面と理由'), '送れなかった画面'),
      screens: opt(rArr(rStr('画面の名前', { label: true }), '選べる画面（画面が分からなかったとき）')),
      ...common('candidates'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    if (ctx.extensionOrigin === 'official' || ctx.extensionOrigin === 'private') return failed('サイネージに送るのは、画面か秘書から頼んでください');
    const t = await pick(service, ctx, args);
    if (!('work' in t)) return failed(t.reason, t.candidates ? { candidates: t.candidates } : {});
    const base = { workId: t.work.id, path: mediaWorkPath(t.work.id), title: t.work.title };
    const all = await service.screens(who(ctx));
    if (!all) return failed('サイネージは使えません（会社で切っているか、利用範囲の外です）', base);
    const back = str(args['action']) === 'call_back';
    const register = back || str(args['action']) === 'register';
    const q = words(args['screen']);
    const targets = register ? [] : all.filter((s) => q.every((x) => s.name.normalize('NFKC').includes(x)));
    if (q.length && !register && !targets.length) return failed(`「${q.join(' ')}」という画面は見つかりません`, { ...base, screens: all.map((s) => s.name) });
    const r = await service.send(who(ctx), t.work.id, { screenIds: targets.map((s) => s.id), replace: str(args['replace']) !== 'no', callBack: back });
    if ('error' in r) return failed(r.error, base);
    return {
      available: true, ...base, sent: r.screens, count: r.screens.length, later: r.later === true, problems: r.problems,
      ...(!targets.length ? { note: back ? '呼び出しの背景にしました' : register || all.length ? '素材に登録しました' : '画面がまだ無いので、素材に登録しました' } : {}),
    };
  },
};

/** 画像と動画の作成のツール。 */
export const MEDIA_STUDIO_TOOLS: Tool[] = [mediaCreate, mediaRevise, mediaFind, mediaSignage];
