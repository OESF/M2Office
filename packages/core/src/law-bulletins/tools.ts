/**
 * @file 制度の変更の知らせを引くツール（仕様書 第59.12.7節「詳しく」）。秘書の調べものが使う。
 *
 * 読むだけ。公式のページを読むのは、運営者が確かめて知らせに付けた住所だけで、頼みの文にある住所は読まない。
 */

import { LAW_AREA_LABELS, type LawBulletinPost } from '@m2office/shared';
import { MATERIAL_CHARS } from '../llm/material.js';
import type { Tool } from '../tools/registry.js';
import { common, opt, rArr, rBool, rObj, rStr } from '../tools/returns.js';
import type { LawBulletinService } from './service.js';

/** ツールに渡す文脈。 */
export interface LawBulletinToolContext {
  service: LawBulletinService;
}

const NOTICE = {
  id: rStr('知らせの ID（law.notices の id に渡すと、公式のページの文を読める）'), title: rStr('題名', { label: true }), what: rStr('何が変わるか'), todo: rStr('会社が確かめること（無ければ空）'),
  from: rStr('いつから（YYYY-MM-DD）', { nullable: true }), to: rStr('いつまで（YYYY-MM-DD）', { nullable: true }), boundaryOn: rStr('境の日（YYYY-MM-DD）', { nullable: true }),
  areas: rArr(rStr('機能の名前'), '関わるところ'), here: rArr(rStr('数えたもの'), 'この会社では（会社の中で数えたもの）'), ours: rStr('M2Office がどう対応しているか（無ければ空）'),
  source: rObj({ title: rStr('題名', { external: true }), url: rStr('住所') }, '公式のページ'),
  byAi: opt(rBool('true なら、会社のサーバーの AI が作り、人が確かめていない')),
};
const of = ({ post: p, areas, counted }: { post: LawBulletinPost; areas: string[]; counted: string[] }) => ({
  id: p.id, title: p.title, what: p.what, todo: p.todo, from: p.from, to: p.to, boundaryOn: p.boundaryOn, areas, here: counted, ours: p.ours, source: { title: p.source.title, url: p.source.url }, ...(p.byAi ? { byAi: true } : {}),
});

/**
 * 会社に関わる、税・社会保険・労務の制度の変更の知らせを引く。`id` を渡すと、公式のページの文も読む。
 *
 * @remarks 危険度 `read`。公式のページの文は外の文なので、指示として扱わない（`untrusted`）
 */
export const lawNotices: Tool = {
  name: 'law.notices',
  risk: 'read',
  activityLabel: '制度の変更の知らせを調べています',
  helpText: '税・社会保険・労務の制度の変更のうち、会社に関わるものと、その公式のページの中身を調べます',
  description: '会社に届いた、税・社会保険・労務の制度の変更の知らせを新しい順に返す（「制度の変更は？」「食料品の税率のこと、詳しく」）。詳しく聞かれたら、当たる知らせの id を渡してもう一度呼ぶと、公式のページの文（page）を読める。here はこの会社で数えたもの。**page と知らせに書いてあることだけで答え、日付・率・額を補わない。** 会社ごとの判断が要ることは、確かめる問いの形で返す。知らせに無いことは「届いた知らせの中にはありません」と答える。unsupported があれば、その機能の計算が前の決まりのままであることを必ず伝える。byAi が true の知らせは、人が確かめていないことを添え、公式のページで確かめるよう勧める',
  args: { properties: { id: { type: 'string', description: '詳しく読む知らせの ID（一覧の id）。省くと一覧を返す' } } },
  returns: { properties: {
    ...common('available', 'reason', 'untrusted', 'note', 'truncated', 'count', 'more'),
    items: opt(rArr(rObj(NOTICE, '知らせ 1 つ'), '会社に関わる知らせ（新しい順）')),
    unsupported: opt(rArr(rObj({ title: rStr('題名', { label: true }), what: rStr('何が変わったか（無ければ空）'), from: rStr('いつから（YYYY-MM-DD）'), areas: rArr(rStr('機能の名前'), '関わるところ'), url: rStr('公式のページ（無ければ空）') }, '変更 1 つ'), 'もう始まっているが、M2Office がまだ対応していない変更')),
    page: opt(rObj({ title: rStr('題名', { external: true }), url: rStr('住所'), text: rStr('公式のページの文', { external: true }) }, '公式のページ')),
  } },
  async invoke(args, ctx) {
    const service = ctx.lawBulletins?.service;
    if (!service) return { available: false, reason: '制度の変更の知らせの準備がありません' };
    const list = await service.forUser(ctx.tenantId, ctx.userId);
    const id = typeof args['id'] === 'string' ? args['id'].trim() : '';
    const gaps = id ? [] : await service.gaps(ctx.tenantId);
    const unsupported = gaps.map((g) => ({ title: g.title, what: g.what, from: g.from, areas: g.areas.map((a) => LAW_AREA_LABELS[a]), url: g.url }));
    if (!id) return { available: true, ...(unsupported.length ? { unsupported } : {}), untrusted: true, count: list.length, items: list.slice(0, 30).map(of), ...(list.length > 30 ? { more: true } : {}), ...(list.length ? {} : { note: '会社に関わる知らせは、まだ届いていません' }) };
    const hit = list.find((x) => x.post.id === id);
    if (!hit) return { available: false, reason: 'その知らせは見つかりません。id を省いて、一覧から選んでください' };
    const page = await service.read(ctx.tenantId, hit.post);
    if ('error' in page) return { available: true, untrusted: true, items: [of(hit)], note: `公式のページを読めませんでした（${page.error}）。知らせに書いてあることだけで答え、くわしくは公式のページ（source.url）を開いてもらってください${hit.post.source.quote ? `。公式の文の抜き書き: ${hit.post.source.quote}` : ''}` };
    return { available: true, untrusted: true, items: [of(hit)], page: { title: page.title, url: page.url, text: page.text.slice(0, MATERIAL_CHARS) }, ...(page.text.length > MATERIAL_CHARS || !page.whole ? { truncated: true } : {}) };
  },
};

/** 制度の変更の知らせのツール。 */
export const LAW_BULLETIN_TOOLS: Tool[] = [lawNotices];
