/**
 * @file 顧客管理の画面の見本に使う、架空のデータ（見本工務店・田中 一郎など）。ユーザーマニュアルの図（crm.mjs）とヘルプの図（help-customers.mjs）の両方で使う。
 *
 * 日付は、画面の中の時計（2026 年 12 月 21 日 月曜の朝）に合わせてある。時計を変えるときは、ここの日付も見直す。
 */

import { DEFAULT_CRM_STAGES } from '../../packages/shared/src/index.ts';
import { forecastOf, forecastPlace, reviewMarkdown, reviewTitle, weighted } from '../../packages/core/src/crm/forecast.ts';

export const ME = { id: 'u1', name: '田中 一郎' };
export const stages = { stages: [...DEFAULT_CRM_STAGES], source: 'ai', version: 1, updatedAt: '2026-12-01T00:00:00Z' };
const account = (id, name, o = {}) => ({
  id, name, kana: '', kind: 'company', status: 'active', statusByPerson: false, ownerId: ME.id, ownerByPerson: false, industry: '', address: '', website: '', domains: [],
  referral: '', summary: '', summaryAt: null, mergedInto: null, lastEventAt: '2026-12-18T05:00:00Z', createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-12-18T05:00:00Z', ownerName: ME.name, audience: null, restricted: false, ...o,
});
const deal = (id, accountId, accountName, o = {}) => ({
  id, accountId, accountName, title: '', ownerId: ME.id, ownerName: ME.name, stage: 'propose', stageByPerson: false, amount: null, amountEstimated: true, amountBasis: '', probability: 40,
  probabilityBasis: '段階「提案」の目安', expectedOn: null, source: '会話', outcome: null, lostReason: null, outcomeNote: '', competitor: '', revisitOn: null, quoteIds: [], orderIds: [], contractIds: [],
  nextStep: '', lastActivityAt: '2026-12-18T05:00:00Z', closedAt: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-12-18T05:00:00Z', ...o,
  probabilityBasis: `段階「${stages.stages.find((s) => s.key === (o.stage ?? 'propose'))?.name}」の目安`,
});
export const followup = (id, accountId, accountName, title, dueOn, o = {}) => ({
  id, accountId, accountName, dealId: null, title, reason: '', signal: '', dueOn, ownerId: ME.id, ownerName: ME.name, origin: 'ai', needsContact: true, draft: null, runId: null, doneAt: null,
  doneBy: null, createdAt: '2026-12-15T00:00:00Z', ...o,
});
export const event = (id, kind, label, at, summary, userName = ME.name) => ({ id, accountId: 'a1', dealId: null, kind, label, at, direction: 'out', summary, source: 'talk', sourceId: '', userId: userName ? ME.id : '', userName });

export const KOMUTEN = account('a1', '見本工務店', { summary: '倉庫の改修を相談中。来月に予算が決まる見込み。決めるのは社長。' });
/** 見本工務店と、ほかの会社との関係。 */
export const RELATIONS = [
  { id: 'r1', label: '親会社', accountId: null, name: '見本ホールディングス', source: 'cards' },
  { id: 'r2', label: '紹介してくれた先', accountId: 'a4', name: '見本物流', source: 'talk' },
];
export const deals = [
  deal('d1', 'a1', '見本工務店', { title: '倉庫の改修', stage: 'propose', amount: 800000, amountBasis: '会話から（推定）', probability: 40, expectedOn: '2027-01-31', nextStep: '予算が決まったら見積を出す' }),
  deal('d2', 'a2', 'サンプル精機', { title: '事務所の空調の入れ替え', stage: 'quote', amount: 1450000, amountEstimated: false, amountBasis: '見積書の合計', probability: 60, expectedOn: '2027-01-15', nextStep: '見積の返事をうかがう' }),
  deal('d3', 'a3', '見本ホーム', { title: '展示場の照明', stage: 'consult', amount: null, probability: 25, nextStep: '現地を見に行く日を決める' }),
  deal('d4', 'a4', '見本物流', { title: '倉庫の床の補修', stage: 'decide', amount: 620000, amountEstimated: false, amountBasis: '見積書の合計', probability: 75, expectedOn: '2026-12-28', nextStep: '社内の決裁を待つ' }),
];
export const followups = [
  followup('f1', 'a2', 'サンプル精機', '見積の返事をうかがう', '2026-12-19', { reason: '見積書を出してから 10 日、返事がありません', dealId: 'd2' }),
  followup('f2', 'a4', '見本物流', '決裁の結果を聞く', '2026-12-21', { reason: '「月曜に決まる」と話していました', origin: 'talk', dealId: 'd4' }),
  followup('f3', 'a5', '見本食品', 'ごあいさつの連絡をする', '2026-12-23', { reason: '大事なお客様で、2 か月連絡していません' }),
  followup('f4', 'a6', '見本設備', '納めた後の様子をうかがう', '2026-12-24', { reason: '納めてから 2 週間です', needsContact: false }),
];
export const rows = [
  { ...account('a2', 'サンプル精機'), openDeals: 1, openAmount: 1450000, nextFollowup: { title: '見積の返事をうかがう', dueOn: '2026-12-19' } },
  { ...account('a4', '見本物流'), openDeals: 1, openAmount: 620000, nextFollowup: { title: '決裁の結果を聞く', dueOn: '2026-12-21' } },
  { ...account('a5', '見本食品', { lastEventAt: '2026-10-20T05:00:00Z' }), openDeals: 0, openAmount: 0, nextFollowup: { title: 'ごあいさつの連絡をする', dueOn: '2026-12-23' } },
  { ...KOMUTEN, openDeals: 1, openAmount: 800000, nextFollowup: null },
  { ...account('a3', '見本ホーム', { status: 'prospect' }), openDeals: 1, openAmount: 0, nextFollowup: null },
];

/** まとまった商談（売上の見込みの図に、年度の初めからの額を出すため）。 */
const WON = [['2026-04', 420000], ['2026-05', 910000], ['2026-07', 1280000], ['2026-08', 350000], ['2026-10', 760000], ['2026-11', 1540000], ['2026-12', 480000]]
  .map(([m, amount], i) => deal(`w${i}`, `aw${i}`, ['見本食品', '見本設備', 'サンプル印刷', '見本運輸', '見本家具', '見本電機', '見本造園'][i], {
    title: ['厨房の改修', '配管の点検', '工場の床の補修', '車庫の扉', '店の内装', '分電盤の取り替え', '植え込みの柵'][i], stage: 'won', outcome: 'won', amount, amountEstimated: false, probability: 100, closedAt: `${m}-12T03:00:00Z`,
  }));
const TODAY = '2026-12-21';
const counted = [...deals, ...WON];
/** 売上の見込み（`GET /crm/forecast` の答え）。計算は本物の部品で行う。 */
export const forecast = {
  forecast: forecastOf(counted, TODAY, 4), partial: false,
  deals: counted.flatMap((d) => {
    const place = d.outcome ? { month: d.closedAt.slice(0, 7) } : forecastPlace(d, TODAY);
    return 'month' in place ? [{
      id: d.id, accountId: d.accountId, accountName: d.accountName, title: d.title, month: place.month, won: d.outcome === 'won', amount: d.amount, estimated: d.amountEstimated,
      probability: d.probability, basis: d.probabilityBasis, weighted: d.outcome ? d.amount : weighted(d),
    }] : [];
  }).sort((a, b) => b.weighted - a.weighted),
};
const figures = {
  won: { count: 4, amount: 2650000, noAmount: 0 }, lost: { count: 3, reasons: [{ reason: 'price', count: 2 }, { reason: 'timing', count: 1 }] }, created: 6,
  sources: [{ source: '紹介', won: 3, closed: 3 }, { source: '問い合わせ', won: 1, closed: 4 }], stages: [{ stage: '提案', days: 12, count: 7 }, { stage: '見積', days: 16, count: 6 }],
};
const reviewed = {
  month: '2026-11', figures, half: null, stalled: 2, opening: { on: '2026-11-02', forecast: 2200000, all: 4300000 }, partial: false, madeAt: '2026-12-01T23:00:00Z',
  text: ['## 分かったこと', '', '- 紹介の 3 件はすべてまとまり、問い合わせは 4 件のうち 1 件でした', '- まとまらなかった 3 件のうち 2 件は、値段が理由でした', '', '## 来月に試すこと', '',
    '- 値段で断られた 2 件を見直し、見積の前に予算を聞く', '- 紹介でまとまった 3 件のお客様に、知り合いをもう 1 社ずつ紹介してもらえないか聞く'].join('\n'),
};
/** 営業の振り返り（`GET /crm/reviews/2026-11` の答え）。 */
export const review = { review: reviewed, title: reviewTitle('2026-11'), body: reviewMarkdown(reviewed) };
