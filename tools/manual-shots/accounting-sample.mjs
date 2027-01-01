/**
 * @file 会計のユーザーマニュアルの画面の見本に使う、架空の会社（見本商事株式会社。4 月に始まる年度）。
 *
 * 帳簿は、体験版やコマンドと同じ見本の帳簿（`packages/core/src/accounting/sample.ts`。仕様書 第58.29節）を、店の言葉と決めた日付で作る。
 * 置き場はメモリーの中だけで、データベースにも AI にも、ほかのどこにも届かない。ここでは、画面からの要求に本物の口で答える部分だけを足す。
 */

import { Hono } from 'hono';
import { MockPageFetcher, SAMPLE_SHOP, buildSampleCompany } from '../../packages/core/src/index.ts';
import { RULE_QUOTES } from '../../packages/core/src/accounting/law/small-taxes.ts';
import { TAX_INDEX_URL } from '../../packages/core/src/accounting/tax-pages.ts';
import { accountingRoute } from '../../packages/api/src/routes/accounting.ts';

const USERS = [['sato', '佐藤 花子', ['admin']], ['mihon', '見本 太郎', ['member']], ['takahashi', '高橋 明', ['member']]]
  .map(([id, displayName, roles]) => ({ id, displayName, email: `${id}@example.jp`, roles, status: 'active' }));

/** 図の場面と、見本の場面・日付。 */
const STAGES = {
  fresh: ['fresh', '2026-04-01'], start: ['start', '2026-04-01'], december: ['mid', '2026-12-10'], april: ['year-end', '2027-04-20'], may: ['return', '2027-05-10'],
};

/** 国税庁のページの見本。文は、会計が根拠に使う決まりの文だけを入れる。 */
function taxSite() {
  const TITLES = { 5402: '修繕費とならないものの判定', 5403: '少額の減価償却資産になるかどうかの判定の例示', 5408: '中小企業者等の少額減価償却資産の取得価額の損金算入の特例' };
  const by = new Map();
  for (const q of Object.values(RULE_QUOTES)) by.set(q.url, [...(by.get(q.url) ?? []), q.text]);
  const no = (url) => /(\d+)\.htm/.exec(url)?.[1] ?? '';
  const page = (url, texts) => { const t = `No.${no(url)} ${TITLES[no(url)] ?? ''}`.trim(); return { body: `<html><head><title>${t}｜国税庁</title></head><body><h1>${t}</h1><p>[令和8年4月1日現在法令等]</p>${texts.map((x) => `<p>${x}。</p>`).join('')}</body></html>` }; };
  return new MockPageFetcher({ ...Object.fromEntries([...by].map(([url, texts]) => [url, page(url, texts)])), [TAX_INDEX_URL]: { body: `<li><a href="/taxes/shiraberu/taxanswer/hojin/5402.htm">5402 ${TITLES[5402]}</a></li>` } });
}

/**
 * 見本の会社の帳簿を作る。
 *
 * @param until `fresh`（付け始める前）・`start`（始めの残高を入れたところ）・`december`（2026 年 12 月。10 月まで締め、11 月の確認待ちが残る）・`april`（2027 年 4 月。年度の最後まで締め、決算はこれから）・`may`（2027 年 5 月。決算も申告書もできた）
 * @param deals 「年度の見込み」に添える、商談の見込み（顧客管理の `forecast` の答え）。省けば、顧客管理を使っていない会社
 */
export async function sampleCompany(until, deals = null) {
  const [scene, today] = STAGES[until];
  const c = await buildSampleCompany({ scene, today, startMonth: '2026-04', profile: SAMPLE_SHOP, userId: 'sato', users: USERS, viewerUserIds: ['mihon'], pages: taxSite() });
  const app = new Hono();
  app.use('*', async (x, next) => { x.set('ctx', { tenant: { id: c.me.tenantId }, user: { id: x.req.header('x-sample-user') ?? 'sato' } }); await next(); });
  app.route('/v1/accounting', accountingRoute({ accounting: c.service, crm: { access: async () => deals ? 'member' : null, forecast: async () => deals } }));
  /** 画面からの要求に、本物の口で答える。 */
  const answer = (user = 'sato') => async ({ path, method, body }) => {
    // 画面の部品を出す前の、もとの画面からの要求
    if (!path.startsWith('/v1/accounting')) return { status: 404, type: 'application/json', body: '{}' };
    const r = await app.request(path, { method, headers: { 'content-type': 'application/json', 'x-sample-user': user }, ...(body && method !== 'GET' ? { body } : {}) });
    if (r.status >= 400) console.warn(`${r.status} ${method} ${path} ${(await r.clone().text()).slice(0, 200)}`);
    return { status: r.status, type: r.headers.get('content-type') ?? 'application/json', body: Buffer.from(await r.arrayBuffer()) };
  };
  return { ...c, answer };
}

/** 見本の会社（12 月）に、期限を過ぎても入金の無い請求書と、毎月の仕訳を足す。「遅れている入金」「内訳」「毎月の仕訳」の図に使う。 */
export async function lateCompany() {
  const c = await sampleCompany('december');
  const add = (number, name, issuedOn, dueOn, base) => c.docs.push({ ...c.docs[0], id: `late-${number}`, number, issuedOn, dueOn, party: { ...c.docs[0].party, name, email: `${number.toLowerCase()}@customer.example` }, taxLines: [{ rate: 10, base, tax: base / 10 }], subtotal: base, total: base * 1.1 });
  add('S-2026-101', '株式会社見本工務店', '2026-11-05', '2026-11-20', 180_000);
  add('S-2026-102', '株式会社見本工務店', '2026-11-12', '2026-11-30', 60_000);
  add('S-2026-103', '見本デザイン事務所', '2026-11-10', '2026-11-30', 95_000);
  await c.service.sync(c.me.tenantId);
  for (const x of [
    { debit: 'insurance', credit: 'prepaid', total: 120_000, from: '2026-11', to: '2027-10', day: 31, memo: '火災保険' },
    { debit: 'lease', credit: 'accrued', amount: 22_000, from: '2026-11', day: 31, party: '見本リース', memo: 'コピー機' },
  ]) { const r = await c.service.parties.addRepeat(c.me, x); if ('error' in r) throw new Error(r.error); }
  return c;
}

/**
 * 見本の会社（12 月）に、部門と予算を足す。「部門ごとの損益」「部門の設定」「予算」の図に使う。
 *
 * @param decided 予算を決めたところまで進めるか（`false` なら、直しの入った下書き）
 */
export async function unitCompany(decided) {
  const c = await sampleCompany('december');
  const ok = (r) => { if ('error' in r) throw new Error(r.error); return r; };
  const id = {};
  for (const name of ['本店', 'ネット店']) id[name] = ok(await c.service.units.save(c.me, { name })).unit.id;
  const share = (...list) => list.map(([name, weight]) => ({ unit: id[name], weight }));
  for (const [what, ...list] of [
    [{ party: '見本ペイ' }, ['本店', 1]], [{ party: '見本家具株式会社' }, ['ネット店', 1]], [{ party: '見本文具卸' }, ['本店', 7], ['ネット店', 3]],
    [{ account: '地代家賃' }, ['本店', 8], ['ネット店', 2]], [{ account: '広告宣伝費' }, ['ネット店', 1]], [{ account: '水道光熱費' }, ['本店', 1]], [{ account: '荷造運賃' }, ['ネット店', 1]],
  ]) ok(await c.service.units.assign(c.me, { ...what, shares: share(...list) }));
  ok(await c.service.budget.draft(c.me));
  ok(await c.service.budget.edit(c.me, undefined, [
    { target: 'sales', change: 'more', by: 'percent', amount: 10 }, { target: 'pay', change: 'more', by: 'yen', amount: 250_000, amount_kind: 'monthly', from: '2027-02', to: '2027-03' },
  ]));
  if (decided) ok(await c.service.budget.decide(c.me));
  return c;
}
