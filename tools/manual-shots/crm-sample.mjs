/**
 * @file 顧客管理の画面の見本に使う、架空のデータ（見本工務店・田中 一郎など）。ユーザーマニュアルの図（crm.mjs）とヘルプの図（help-customers.mjs）の両方で使う。
 *
 * 日付は、画面の中の時計（2026 年 12 月 21 日 月曜の朝）に合わせてある。時計を変えるときは、ここの日付も見直す。
 */

import { DEFAULT_CRM_STAGES } from '../../packages/shared/src/index.ts';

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
