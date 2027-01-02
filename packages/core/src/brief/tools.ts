/**
 * @file 本人の朝のブリーフ・週次ブリーフの中身を読むツール（`brief.settings`）と、それに沿って Web で調べるツール（`brief.research`）。
 *
 * @see 仕様書 第9.5.5.1.1節・第9.5.5.1.8節（ADR-0047・ADR-0048・ADR-0243）
 */

import { BRIEF_SECTIONS, WEEKLY_SECTIONS } from '@m2office/shared';
import { common, opt, rArr, rObj, rStr } from '../tools/returns.js';
import type { Tool } from '../tools/registry.js';
import { researchBrief } from './research.js';

/**
 * 本人の関心の分野と、外した項目を返す。
 *
 * @remarks
 * 危険度: `read`。本人の設定を読む。
 * 秘書が最初の分野を選んだことを伝える印（`seedNote`）が立っていれば返し、**その印を下ろす**（一度だけ伝えるため）。本人の設定の印だけで、中身は変えない。
 */
export const briefSettings: Tool = {
  name: 'brief.settings',
  risk: 'read',
  activityLabel: 'ブリーフの中身を確かめています',
  helpText: 'あなたのブリーフ（朝・週）に入れる関心の分野と、外した項目を確かめます。設定を書き換えることはしません',
  description: '依頼した本人のブリーフ（朝・週）の中身を返す。引数は無い。'
    + 'topics は関心の分野（label は名前、query は Web で調べる言葉）。omit は朝のブリーフで外した項目、weeklyOmit は週次ブリーフで外した項目の名前で、その項目は調べず伝えない。'
    + 'seededTopics が true なら、秘書が最初の分野を選んだことをブリーフの最後に一度だけ添える',
  args: { properties: {} },
  async invoke(_args, ctx) {
    const prefs = await ctx.repo.getUserSettings(ctx.tenantId, ctx.userId);
    const brief = prefs.brief;
    if (brief.seedNote) await ctx.repo.saveUserSettings(ctx.tenantId, ctx.userId, 'brief', { ...brief, seedNote: false });
    return {
      topics: brief.topics.map((t) => ({ label: t.label, query: t.query })),
      omit: brief.omit.map((id) => BRIEF_SECTIONS.find((s) => s.id === id)?.label ?? id),
      weeklyOmit: (brief.weeklyOmit ?? []).map((id) => WEEKLY_SECTIONS.find((s) => s.id === id)?.label ?? id),
      seededTopics: brief.seedNote && brief.topics.length > 0,
    };
  },
};

/**
 * 本人の関心の分野・一般のニュース・今週のイベントを、Web でまとめて調べる。
 *
 * @remarks
 * 危険度: `read`。調べるだけで、どこにも書き込まない。検索の言葉は Google に送られる。
 * 言葉は、本人の関心の分野と決まった言い方だけで組み立てる（週次のイベントは会社の名前も）。予定・メール・お知らせの中身は入れない。
 * 権限区画の業務では使えない（`web.research` と同じ。定義の検証で断る）。
 * 応答は外部のデータとして返す（不変則 I-6）。**答えをほかの人のブリーフに使い回さない**（Google 検索の結果は、頼んだ本人にだけ見せる規約のため）
 */
export const briefResearch: Tool = {
  name: 'brief.research',
  risk: 'read',
  activityLabel: 'Web で調べています（リサーチ中）',
  helpText: 'あなたの関心の分野と主なニュースを Google 検索で調べます。調べる言葉は Google に送られますが、予定やメールの中身は入れません。どこにも書き込みません',
  description: '依頼した本人のブリーフに載せる、関心の分野・一般のニュース（朝）・今週のイベント（週次）を Web で調べて返す。本人が外した項目は調べない。'
    + 'items は調べたもの 1 つずつで、kind は topic（関心の分野。label が分野の名前）・news（一般のニュース）・events（今週のイベント）。text は出典のリンクの付いた文。available が false のものは取れなかった',
  args: { properties: { range: { type: 'string', enum: ['today', 'week'], description: '朝のブリーフは today、週次ブリーフは week' } }, required: ['range'] },
  returns: {
    properties: {
      source: rStr('出どころ'),
      items: rArr(rObj({
        kind: rStr('topic・news・events'), label: rStr('分野の名前か、項目の名前', { label: true }), ...common('available', 'reason'),
        text: opt(rStr('調べた結果の文', { external: true })),
        sources: opt(rArr(rObj({ title: rStr('出典の題名', { label: true }), url: rStr('出典の URL') }, '出典'), '出典')),
      }, '調べたもの 1 つ'), '調べたもの。外した項目は入らない'),
    },
  },
  async invoke(args, ctx) {
    const [prefs, tenant] = await Promise.all([ctx.repo.getUserSettings(ctx.tenantId, ctx.userId), ctx.repo.getTenantSettings(ctx.tenantId)]);
    return researchBrief(ctx.research, {
      kind: args['range'] === 'week' ? 'weekly' : 'morning', brief: prefs.brief, company: tenant.company.shortName || tenant.company.legalName || '', now: new Date(),
    });
  },
};

export const BRIEF_TOOLS: Tool[] = [briefSettings, briefResearch];
