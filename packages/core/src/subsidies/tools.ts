/**
 * @file 補助金・助成金の案内のツール（仕様書 第39.8節）。候補を引く・調べる・気になる／見送り、朝のブリーフに載せる締め切りの近い制度（第39.18節）。
 * 秘書と付属の業務と朝のブリーフが使う。
 *
 * 会社が切っているときと、利用範囲の外の人には「使えない」と返す（呼ぶたびに `ctx.subsidies.access()` で確かめる）。
 * 調べた結果は外のデータとして扱い（`untrusted`）、申請の書類は作らない（第39.6節）。
 */

import { SUBSIDY_FIT_LABELS, SUBSIDY_KIND_LABELS, SUBSIDY_STATUS_LABELS, type Subsidy, type SubsidySettings, type SubsidyStatus } from '@m2office/shared';
import type { ReturnSpec, Tool, ToolContext } from '../tools/registry.js';
import { common, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import type { SubsidyService } from './service.js';

/** ツールに渡す補助金・助成金の案内の文脈。 */
export interface SubsidyToolContext {
  service: SubsidyService;
  /**
   * 依頼者がいま補助金・助成金の案内を使えるか。使えるなら会社の設定を返す。
   *
   * @returns 使えなければ `null`
   */
  access(): Promise<SubsidySettings | null>;
}

const UNAVAILABLE = { available: false, reason: '補助金・助成金の案内は使えません（会社で切っているか、利用範囲の外です）' };
const NOTE = '公募の中身は変わることがあります。申請の前に出典で確かめてください。申請書は作りません（相談先は contacts の地域の窓口と、認定支援機関・社会保険労務士・行政書士）';
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });

async function serviceOf(ctx: ToolContext): Promise<SubsidyService | null> {
  if (!ctx.subsidies) return null;
  return (await ctx.subsidies.access()) ? ctx.subsidies.service : null;
}

/** 秘書に返す 1 件の形。金額と日付は出典どおり（無ければ「不明」）。 */
function brief(c: Subsidy) {
  return {
    id: c.id, name: c.name, provider: c.provider || '不明', kind: SUBSIDY_KIND_LABELS[c.kind], fit: SUBSIDY_FIT_LABELS[c.fit], status: SUBSIDY_STATUS_LABELS[c.status],
    reason: c.reason, conditions: c.conditions, amount: c.amount || '不明（出典で確かめてください）', rate: c.rate || '不明（出典で確かめてください）',
    deadline: c.deadline ?? '不明（出典で確かめてください）', source: { title: c.sourceTitle, url: c.sourceUrl },
  };
}

/** {@link brief} の返し方（仕様書 第54.4.2節）。中身は外の公開の情報から読んだもの。 */
const SUBSIDY_BRIEF: ReturnSpec = rObj({
  id: rStr('候補の ID（subsidies.mark の subsidyId に渡す）'),
  name: rStr('制度の名前', { label: true, external: true }),
  provider: rStr('実施する所（国・県・市など。分からなければ「不明」）', { external: true }),
  kind: rStr('種類', { enum: Object.values(SUBSIDY_KIND_LABELS) }),
  fit: rStr('合いそうか', { enum: Object.values(SUBSIDY_FIT_LABELS) }),
  status: rStr('候補の状態', { enum: Object.values(SUBSIDY_STATUS_LABELS) }),
  reason: rStr('合う理由（会社のどの点が対象に合うか）', { external: true }),
  conditions: rStr('確かめたい条件', { external: true }),
  amount: rStr('上限額（出典の文のまま。無ければ「不明（出典で確かめてください）」）', { external: true }),
  rate: rStr('補助率（出典の文のまま。無ければ「不明（出典で確かめてください）」）', { external: true }),
  deadline: rStr('締め切り（YYYY-MM-DD。分からなければ「不明（出典で確かめてください）」）'),
  source: rObj({ title: rStr('出典の題名', { external: true }), url: rStr('出典の URL') }, '出典'),
}, '補助金・助成金の候補 1 つ');

/** 名前の言葉で候補を絞る。 */
function matching(list: Subsidy[], q: string): Subsidy[] {
  const words = q.normalize('NFKC').split(/[\s　、]+/).filter(Boolean);
  return words.length ? list.filter((c) => words.every((w) => `${c.name} ${c.provider}`.normalize('NFKC').includes(w))) : list;
}

/**
 * 候補を引く（「使える補助金ある？」「IT 導入補助金の締め切りは？」）。
 *
 * @remarks 危険度 `read`
 */
export const subsidiesFind: Tool = {
  name: 'subsidies.find',
  risk: 'read',
  activityLabel: '補助金・助成金の候補を見ています',
  helpText: '会社に合いそうな補助金・助成金の候補を、締め切りの近い順に引きます',
  description: '補助金・助成金の候補を引く。query は制度の名前の言葉（空なら全部）。締め切りの過ぎたものと見送りは返さない。searchedAt は最後に調べた日時',
  args: { properties: { query: { type: 'string', description: '制度の名前の言葉' } } },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...common('untrusted', 'count', 'note'),
      path: rStr('補助金・助成金の画面の場所'),
      searchedAt: rStr('最後に調べた日時（ISO 8601。まだ調べていなければ null）', { nullable: true }),
      items: rArr(SUBSIDY_BRIEF, '候補（締め切りの近い順。10 件まで。count は 10 に切る前の数）'),
      contacts: rArr(rObj({
        name: rStr('窓口の名前', { label: true, external: true }),
        role: rStr('何を相談できるか', { external: true }),
        url: rStr('出典の URL（無ければ空）'),
      }, '相談先 1 つ'), '相談先（地域の窓口と専門家）'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const settings = await ctx.subsidies!.access();
    const today = service.today();
    const list = matching((await service.list(who(ctx))).filter((c) => c.status !== 'skipped' && (!c.deadline || c.deadline >= today)), str(args['query']));
    return {
      available: true, untrusted: true, path: '/subsidies', searchedAt: settings?.searchedAt ?? null, count: list.length, items: list.slice(0, 10).map(brief), note: NOTE,
      contacts: await service.contactsOf(ctx.tenantId),
    };
  },
};

/**
 * 調べる（候補が無いか古いとき。同じ会社は 1 日 1 回まで。外の公開の情報だけを読む）。
 *
 * @remarks 危険度 `read`。jGrants の公開の API と Web の調べもので公開のページを読むだけ。会社のことは検索の言葉に業種と地域が入る程度
 */
export const subsidiesSearch: Tool = {
  name: 'subsidies.search',
  risk: 'read',
  activityLabel: '補助金・助成金を調べています',
  helpText: '国・自治体の補助金と助成金を調べ、会社に合いそうなものを候補にします',
  description: '補助金・助成金を調べて候補にする。interest は頼みにあった関心（「人の採用」「IT の導入」など。無ければ空）。今日もう調べていれば、今ある候補を返す',
  args: { properties: { interest: { type: 'string', description: '頼みにあった関心' } } },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...common('untrusted', 'note'),
      path: rStr('補助金・助成金の画面の場所'),
      searchedToday: rBool('今日もう調べていたため、調べ直さずに今ある候補を返したか'),
      added: rNum('新しく候補にした数'),
      items: rArr(SUBSIDY_BRIEF, '候補（締め切りの近い順。10 件まで）'),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const r = await service.search(who(ctx), str(args['interest']));
    if ('error' in r) return { available: false, reason: r.error };
    const today = service.today();
    const list = (await service.list(who(ctx))).filter((c) => c.status !== 'skipped' && (!c.deadline || c.deadline >= today));
    return { available: true, untrusted: true, path: '/subsidies', searchedToday: 'already' in r, added: 'added' in r ? r.added.length : 0, items: list.slice(0, 10).map(brief), note: NOTE };
  },
};

/**
 * 気になる・見送りにする（「さっきの補助金、気になるにして」）。
 *
 * @remarks 危険度 `write-internal`。社内の候補の状態を変えるだけ
 */
export const subsidiesMark: Tool = {
  name: 'subsidies.mark',
  risk: 'write-internal',
  activityLabel: '補助金・助成金の候補の状態を変えています',
  helpText: '補助金・助成金の候補を「気になる」か「見送り」にします',
  description: '候補の状態を変える。subsidyId は subsidies.find の結果の id（分かっているとき）。無ければ query に制度の名前の言葉を入れる。status は interested（気になる）・skipped（見送り）・new（戻す）。1 つに決まらなければ候補（candidates）を返す',
  args: {
    properties: {
      subsidyId: { type: 'string', description: '候補の ID（subsidies.find の結果の id）' },
      query: { type: 'string', description: '制度の名前の言葉（subsidyId が無いとき）' },
      status: { type: 'string', description: 'interested・skipped・new' },
    },
    required: ['status'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...common('untrusted', 'candidates'),
      id: rStr('状態を変えた候補の ID'),
      name: rStr('制度の名前', { label: true, external: true }),
      status: rStr('変えたあとの状態', { enum: Object.values(SUBSIDY_STATUS_LABELS) }),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const status = str(args['status']) as SubsidyStatus;
    const subsidyId = str(args['subsidyId']);
    const query = str(args['query']);
    if (!subsidyId && !query) return { available: false, reason: 'どの制度かが分かりません（subsidyId か、制度の名前の言葉 query で指してください）' };
    const list = await service.list(who(ctx));
    const hits = subsidyId ? list.filter((c) => c.id === subsidyId) : matching(list, query);
    if (!hits.length) return { available: false, reason: 'その制度は候補にありません' };
    if (hits.length > 1) {
      return { available: false, reason: 'いくつも当たりました。名前をもう少し足してください', candidates: hits.slice(0, 5).map((c) => ({ id: c.id, label: c.name })), untrusted: true };
    }
    const problem = await service.mark(who(ctx), hits[0]!.id, status);
    if (problem) return { available: false, reason: problem };
    return { available: true, untrusted: true, id: hits[0]!.id, name: hits[0]!.name, status: SUBSIDY_STATUS_LABELS[status] };
  },
};

/**
 * 朝のブリーフに載せる、締め切りの近い「気になる」の制度（第39.18節）。7 日のうちのものだけ。
 *
 * @remarks 危険度 `read`
 */
export const subsidiesBrief: Tool = {
  name: 'subsidies.brief',
  risk: 'read',
  activityLabel: '補助金・助成金の締め切りを見ています',
  helpText: '朝のブリーフに載せる、締め切りの近い「気になる」の補助金・助成金を読みます',
  description: '「気になる」にした補助金・助成金のうち、締め切りが今日から 7 日のうちのものを、締め切りの近い順に返す（daysLeft は締め切りまでの日数。0 は今日）',
  args: { properties: {} },
  async invoke(_args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const items = (await service.nearDeadlines(who(ctx))).slice(0, 5).map(({ subsidy: c, daysLeft }) => ({
      name: c.name, kind: SUBSIDY_KIND_LABELS[c.kind], deadline: c.deadline, daysLeft, source: c.sourceUrl,
    }));
    return { available: true, untrusted: true, path: '/subsidies', items };
  },
};

/** 補助金・助成金の案内のツール。 */
export const SUBSIDY_TOOLS: Tool[] = [subsidiesFind, subsidiesSearch, subsidiesMark, subsidiesBrief];
