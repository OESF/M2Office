/**
 * @file 知っている相手のツール（`counterparts.list`・`counterparts.correct`。仕様書 第53.5節、Q-440）。
 *
 * 秘書に「田中さん（tanaka@…）は顧問です」「△△社はもう取引していない」と頼むと直す。「知っている相手の一覧を見せて」は管理者だけ。
 * 問い合わせの記録を使える人だけが使える（知っている相手は、問い合わせとメールの窓口で使うため）。
 */

import type { Tool, ToolContext } from '../tools/registry.js';
import { COUNTERPART_RELATION_LABELS, type Counterpart, type CounterpartRelation } from './counterparts.js';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const RELATIONS = Object.keys(COUNTERPART_RELATION_LABELS) as CounterpartRelation[];

/** 問い合わせの記録を使える人だけに、知っている相手の扱いを渡す。 */
async function counterpartsOf(ctx: ToolContext) {
  if (!ctx.counterparts || !ctx.inquiries) return null;
  return (await ctx.inquiries.access()) ? ctx.counterparts : null;
}

/** 秘書に返す 1 件の形。 */
const view = (c: Counterpart) => ({
  value: c.value, match: c.match === 'address' ? 'メールアドレス' : '会社のドメイン', name: c.name, company: c.company,
  relation: COUNTERPART_RELATION_LABELS[c.relation], status: c.status === 'active' ? '使う' : '外した', corrected: c.correctedBy !== null,
});

/**
 * 知っている相手の一覧（管理者だけ）。
 *
 * @remarks 危険度 `read`
 */
export const counterpartsList: Tool = {
  name: 'counterparts.list',
  risk: 'read',
  activityLabel: '知っている相手を調べています',
  helpText: '会社の記録から集めた、知っている相手（取引先・お客様など）の一覧を見ます（管理者だけ）',
  description: '知っている相手（会社の記録から集めた社外の相手。メールの窓口で差出人の扱いに使う）の一覧を返す。管理者だけ。q で名前・会社・アドレスの一部に絞る',
  args: { properties: { q: { type: 'string', description: '名前・会社・アドレスの一部（省けばすべて）' } } },
  async invoke(args, ctx) {
    const service = await counterpartsOf(ctx);
    if (!service) return { available: false, reason: '知っている相手は、問い合わせの記録を使える人だけが使えます' };
    const me = await ctx.repo.findUserById(ctx.tenantId, ctx.userId);
    if (!me?.roles.includes('admin')) return { available: false, reason: '知っている相手の一覧を見られるのは管理者だけです' };
    const q = str(args['q']).toLowerCase();
    const all = await service.list(ctx.tenantId);
    const hits = q ? all.filter((c) => `${c.value} ${c.name} ${c.company}`.toLowerCase().includes(q)) : all;
    return { available: true, untrusted: true, total: hits.length, items: hits.slice(0, 50).map(view), note: hits.length > 50 ? '多いので 50 件までを返しました' : '' };
  },
};

/**
 * 知っている相手を直す。
 *
 * @remarks 危険度 `write-internal`。会社の中の相手の扱いを変えるだけで、社外には何も送らない
 */
export const counterpartsCorrect: Tool = {
  name: 'counterparts.correct',
  risk: 'write-internal',
  activityLabel: '知っている相手を直しています',
  helpText: '知っている相手の種類（取引先・お客様・仕入先・顧問・その他）を直す・外す・戻すことができます',
  description: '知っている相手を直す。target はメールアドレス・ドメイン・人の名前・会社の名前のどれか。'
    + `relation は種類（${RELATIONS.map((r) => `${r}=${COUNTERPART_RELATION_LABELS[r]}`).join('・')}）。`
    + '「もう取引していない」「外して」なら exclude に true、「戻して」なら false。'
    + 'まだ知っている相手でないメールアドレスかドメインを指すと、人が足した相手として作る（name・company を添えてよい）。確かめずに直し、直したことを短く伝える。ok が false なら reason と candidates を伝える',
  args: {
    properties: {
      target: { type: 'string', description: 'メールアドレス・ドメイン・人の名前・会社の名前' },
      relation: { type: 'string', enum: RELATIONS, description: '種類' },
      exclude: { type: 'boolean', description: '外すなら true、戻すなら false' },
      name: { type: 'string', description: '人の名前（新しく足すとき）' },
      company: { type: 'string', description: '会社の名前（新しく足すとき）' },
    },
    required: ['target'],
  },
  async invoke(args, ctx) {
    const service = await counterpartsOf(ctx);
    if (!service) return { ok: false, reason: '知っている相手は、問い合わせの記録を使える人だけが直せます' };
    const relation = RELATIONS.includes(args['relation'] as CounterpartRelation) ? args['relation'] as CounterpartRelation : undefined;
    const res = await service.correct(ctx.tenantId, ctx.userId, str(args['target']), {
      ...(relation ? { relation } : {}),
      ...(typeof args['exclude'] === 'boolean' ? { exclude: args['exclude'] } : {}),
      ...(str(args['name']) ? { name: str(args['name']) } : {}),
      ...(str(args['company']) ? { company: str(args['company']) } : {}),
    });
    if (!res.ok) return { ok: false, reason: res.reason, ...(res.candidates ? { candidates: res.candidates } : {}), untrusted: true };
    return { ok: true, untrusted: true, count: res.counterparts.length, items: res.counterparts.map(view) };
  },
};

/** 知っている相手のツール。 */
export const COUNTERPART_TOOLS: Tool[] = [counterpartsList, counterpartsCorrect];
