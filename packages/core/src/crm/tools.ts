/**
 * @file お客様との関係のツール（仕様書 第60.9節）。秘書と付属の業務が使う。
 *
 * 会社がお客様との関係を切っているときと、利用範囲の外の人には「使えない」と返す（呼ぶたびに `access()` で確かめる）。
 * お客様の記録は会社のデータなので、秘書の記憶と本人の像に写さない（付属の業務は学ばない業務の印を持つ。第60.9節）。
 * 見せる人を決めたお客様は、見られる人の依頼でだけ扱う（確かめは処理の側。第60.18.2節）。
 * 社外に出すのは、業務「フォローのメール」の送る段（`gmail.send`）と、業務「満足度を聞く」の送る段（`crm.survey_send`）だけで、どちらも承認の後に送る（第9.4.0節）。
 */

import {
  CRM_ACCOUNT_STATUS_LABELS, CRM_LOST_REASON_LABELS, CRM_MANUAL_EVENT_KINDS, CRM_OUTREACH_KIND_LABELS, CRM_RELATION_KINDS, outreachFigures, outreachReach, surveyLines,
  type CrmAccountStatus, type CrmAudience, type CrmDeal, type CrmLostReason, type CrmManualEventKind, type CrmOutreachEffect, type ProjectLinkedInfo,
} from '@m2office/shared';
import { randomUUID } from 'node:crypto';
import { loadFile, saveFile } from '../files/service.js';
import type { Tool, ToolContext } from '../tools/registry.js';
import { CRM_EXPORT_TITLES } from './export.js';
import { common, opt, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import { isSelfWord } from '../members/self-word.js';
import { relationKindOf } from './relations.js';
import { figureLines, leftText, reviewMarkdown, reviewTitle } from './forecast.js';
import { crmDay, type CrmFound, type CrmService } from './service.js';
import { partyKey } from '../sales-docs/store.js';
import { isDiscountLine } from '../sales-docs/service.js';
import type { StoredAccount } from './store.js';
import { CRM_ADMIN_HIDDEN_MESSAGE, CRM_HIDDEN_MESSAGE } from './visibility.js';

/** ツールに渡すお客様との関係の文脈。 */
export interface CrmToolContext {
  service: CrmService;
}

const UNAVAILABLE = { available: false, reason: '顧客管理は使えません（会社で切っているか、利用範囲の外です）' };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const dayArg = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) ? v.trim() : null);
const yen = (n: number | null) => (n === null ? '不明' : `${Math.round(n).toLocaleString('ja-JP')} 円`);

async function serviceOf(ctx: ToolContext): Promise<CrmService | null> {
  if (!ctx.crm) return null;
  return (await ctx.crm.service.access(ctx.tenantId, ctx.userId)) ? ctx.crm.service : null;
}

const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });

/** 振り返りの画面の場所。 */
const reviewPath = (month: string) => `/crm/review/${month}`;
const MONTH = /^\d{4}-(?:0[1-9]|1[0-2])$/;

/** お客様の画面の場所。 */
export const crmAccountPath = (id: string) => `/crm/accounts/${encodeURIComponent(id)}`;

const candidateOf = (a: StoredAccount) => ({ id: a.id, label: a.name });

/**
 * お客様が 1 件に決まらなかったときの答え。見せる人に入っていない人には「あなたが見られるお客様の記録にない」とだけ返し、いることは言わない。
 *
 * @param many いくつも当たったときの文
 */
function notFound(name: string, found: CrmFound, many = `「${name}」に当たるお客様がいくつもあります`) {
  if (found.candidates.length) return { reason: many, candidates: found.candidates.map(candidateOf) };
  if (found.hidden?.admin) return { reason: CRM_ADMIN_HIDDEN_MESSAGE };
  return { reason: name ? `「${name}」は、あなたが見られるお客様の記録にありません` : 'お客様の名前が要ります' };
}

const flat = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase();

/** 人の名前（かメールアドレス・「自分」）から、いま使えている利用者を 1 人に決める。決まらなければ理由と候補。 */
async function personOf(ctx: ToolContext, word: string): Promise<{ id: string } | { reason: string; candidates?: { id: string; label: string }[] }> {
  if (isSelfWord(word)) return { id: ctx.userId };
  const key = flat(word);
  const person = key.replace(/(さん|様|くん|ちゃん)$/, '');
  const active = (await ctx.repo.listUsers(ctx.tenantId)).filter((u) => u.status === 'active');
  const same = active.filter((u) => flat(u.email) === key || flat(u.displayName) === person);
  const hits = same.length ? same : active.filter((u) => person && flat(u.displayName).includes(person));
  if (hits.length === 1) return { id: hits[0]!.id };
  return hits.length
    ? { reason: `「${word}」に当たる人がいくつもいます`, candidates: hits.map((u) => ({ id: u.id, label: u.displayName || u.email })) }
    : { reason: `「${word}」という人が見つかりません` };
}

const DEAL_RETURN = rObj({
  id: rStr('商談の ID（crm.deal_update の dealId に渡す）'),
  title: rStr('商談の題名', { label: true }),
  stage: rStr('段階の名前'),
  amount: rStr('見込みの額（「推定」が付くものは推定。分からなければ「不明」）'),
  probability: rNum('確度（0〜100）'),
  basis: rStr('確度の根拠'),
  expectedOn: rStr('まとまる見込みの時期（YYYY-MM-DD）', { nullable: true }),
  outcome: rStr('結び（まとまった・まとまらなかった。動いているなら空）'),
  nextStep: rStr('次の一手（無ければ空）'),
  project: opt(rStr('結んだプロジェクトの進み具合（名前・進んだ割合・終わる見込み・期日。プログラムの計算をそのまま伝える。第62.18.8節）')),
}, '商談 1 件');

function dealBrief(d: CrmDeal, stageName: (key: string) => string) {
  return {
    id: d.id, title: d.title, stage: stageName(d.stage), amount: `${yen(d.amount)}${d.amount !== null && d.amountEstimated ? '（推定）' : ''}`,
    probability: d.probability, basis: d.probabilityBasis, expectedOn: d.expectedOn,
    outcome: d.outcome === 'won' ? 'まとまった' : d.outcome === 'lost' ? `まとまらなかった（${d.lostReason ? CRM_LOST_REASON_LABELS[d.lostReason] : '理由不明'}）` : '',
    nextStep: d.nextStep,
  };
}

/** 商談に結んだプロジェクトの進み具合を足す（プロジェクト管理を使えて、見られるものだけ。第62.18.8節）。 */
async function withProjects<T extends { id: string }>(ctx: ToolContext, deals: T[]): Promise<(T & { project?: string })[]> {
  const svc = ctx.projects?.service;
  if (!svc || !deals.length || !(await svc.access(ctx.tenantId, ctx.userId).catch(() => null))) return deals;
  const linked = await svc.linkedTo(who(ctx), 'crm-deal', deals.map((d) => d.id)).catch(() => new Map<string, ProjectLinkedInfo>());
  return deals.map((d) => {
    const p = linked.get(d.id);
    return p ? { ...d, project: `${p.name}（進み ${p.progress}%・終わる見込み ${p.forecastEnd ?? '未定'}・期日 ${p.dueOn ?? '未定'}）` } : d;
  });
}

/**
 * お客様の様子を引く（「見本商事とはいまどうなってる？」「明日の見本商事の訪問の準備をして」）。
 *
 * @remarks 危険度 `read`
 */
export const crmFind: Tool = {
  name: 'crm.find',
  risk: 'read',
  activityLabel: 'お客様の記録を見ています',
  helpText: 'お客様の記録から、商談・出来事・フォロー・会った人を引きます',
  description: 'お客様 1 件の様子（AI のまとめ・動いている商談・最近の出来事・フォロー・会った人）を返す。account はお客様の名前。空なら、今動くべきお客様を 10 件返す',
  args: { properties: { account: { type: 'string', description: 'お客様の名前（会社名か、個人のお客様の氏名）' } } },
  returns: {
    properties: {
      ...common('available', 'reason', 'candidates', 'untrusted'),
      path: opt(rStr('お客様の画面の場所')),
      account: opt(rObj({
        name: rStr('お客様の名前', { label: true }), status: rStr('状態（見込み・取引中・休眠・取引なし）'), owner: rStr('担当の名前（いなければ空）'),
        summary: rStr('AI の一言のまとめ（まだ無ければ空）'), domains: rArr(rStr('ドメイン'), '会社のメールのドメイン'),
      }, 'お客様')),
      deals: opt(rArr(DEAL_RETURN, '商談（新しい順。10 件まで）')),
      events: opt(rArr(rStr('「YYYY-MM-DD 種類: 一言」の形の出来事'), '最近の出来事（新しい順。15 件まで）')),
      followups: opt(rArr(rStr('「期限 何をするか（理由）」の形'), '済んでいないフォロー')),
      people: opt(rArr(rStr('会った人の名前'), '名刺で会った人・問い合わせの相手')),
      relations: opt(rArr(rStr('「親会社: 見本ホールディングス」の形'), 'ほかの会社との関係（親会社・子会社・紹介してくれた先・代理店など）')),
      list: opt(rArr(rObj({ name: rStr('お客様の名前', { label: true }), status: rStr('状態'), next: rStr('次のフォロー（無ければ空）'), path: rStr('画面の場所') }, 'お客様 1 件'), '今動くべきお客様（account が空のとき）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const name = str(args['account']);
    if (!name) {
      const { accounts } = await service.listAccounts(who(ctx), { limit: 10 });
      return { available: true, list: accounts.filter((a) => !a.restricted).map((a) => ({ name: a.name, status: CRM_ACCOUNT_STATUS_LABELS[a.status], next: a.nextFollowup ? `${a.nextFollowup.dueOn} ${a.nextFollowup.title}` : '', path: crmAccountPath(a.id) })) };
    }
    const found = await service.findAccount(who(ctx), name);
    if (!found.account) return { available: false, ...notFound(name, found) };
    const d = (await service.detail(who(ctx), found.account.id))!;
    const set = await service.stages(ctx.tenantId);
    const stageName = (key: string) => set.stages.find((s) => s.key === key)?.name ?? key;
    return {
      available: true, untrusted: true, path: crmAccountPath(d.account.id),
      account: { name: d.account.name, status: CRM_ACCOUNT_STATUS_LABELS[d.account.status], owner: d.account.ownerName, summary: d.account.summary, domains: d.account.domains },
      deals: await withProjects(ctx, d.deals.slice(0, 10).map((x) => dealBrief(x, stageName))),
      events: d.events.slice(0, 15).map((e) => `${crmDay(new Date(e.at))} ${e.label}: ${e.summary.slice(0, 160)}`),
      followups: d.followups.filter((f) => !f.doneAt).map((f) => `${f.dueOn} ${f.title}（${f.reason.slice(0, 120)}）`),
      people: d.links.filter((l) => l.kind === 'contact' || l.kind === 'inquiry').map((l) => l.label).slice(0, 20),
      relations: d.relations.map((r) => `${r.label}: ${r.name}`),
    };
  },
};

/**
 * フォローを引く（「今週フォローすべきお客様は？」）。
 *
 * @remarks 危険度 `read`
 */
export const crmFollowups: Tool = {
  name: 'crm.followups',
  risk: 'read',
  activityLabel: 'お客様のフォローを見ています',
  helpText: '済んでいないフォローを、急ぐ順に返します',
  description: '自分のフォロー（担当なしを含む）を急ぐ順に返す。withinDays で何日先の期限までを返すか（既定 7）。all を true にすると全員の',
  args: { properties: { withinDays: { type: 'number', description: '何日先の期限まで（既定 7）' }, all: { type: 'boolean', description: '全員のフォローか' } } },
  returns: {
    properties: {
      ...common('available', 'reason', 'count'),
      path: opt(rStr('フォローの画面の場所')),
      followups: opt(rArr(rObj({
        id: rStr('フォローの ID（crm.followup_done に渡す）'), account: rStr('お客様', { label: true }), title: rStr('何をするか'), reason: rStr('理由'),
        dueOn: rStr('期限（YYYY-MM-DD）'), overdue: rBool('期限を過ぎたか'), owner: rStr('担当（いなければ空）'), needsContact: rBool('連絡が要るか（要るものはメールの下書きを作れる）'), path: opt(rStr('お客様の画面の場所')),
      }, 'フォロー 1 件'), 'フォロー（30 件まで）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const days = Math.max(0, Math.min(365, num(args['withinDays']) ?? 7));
    const today = crmDay(new Date());
    const limit = crmDay(new Date(Date.now() + days * 86_400_000));
    const list = (await service.followups(who(ctx), { all: args['all'] === true })).filter((f) => f.dueOn <= limit);
    return {
      available: true, path: '/crm/followups', count: list.length,
      followups: list.slice(0, 30).map((f) => ({ id: f.id, account: f.accountName, title: f.title, reason: f.reason, dueOn: f.dueOn, overdue: f.dueOn < today, owner: f.ownerName, needsContact: f.needsContact, path: crmAccountPath(f.accountId) })),
    };
  },
};

const RELATION_KIND_HELP = 'お客様から見て、相手の会社が何に当たるか（parent 親会社・child 子会社・referrer 紹介してくれた先・agent 代理店）';

/**
 * 話したことを記録する（「今日、見本商事に行ってきた。来月に予算が決まるらしい。見積を出しておいて」の記録の部分）。
 *
 * @remarks 危険度 `write-internal`（会社のお客様の記録に書くだけ。社外には送らない）
 */
export const crmLog: Tool = {
  name: 'crm.log',
  risk: 'write-internal',
  activityLabel: 'お客様の記録に書いています',
  helpText: '訪問・打ち合わせ・話したことをお客様の記録に残し、商談とフォローを直します',
  description: [
    'お客様との出来事（訪問・打ち合わせ・電話などで話したこと）を記録する。お客様が無ければ見込みのお客様として作る。',
    '商談の項目（stage・amount・expectedOn・probability・nextStep・outcome など）を渡すと、そのお客様の動いている商談を直す（無ければ作る）。',
    'まとまったなら outcome を won、まとまらなかったなら lost にし、理由を note に。followupTitle と followupDueOn を渡すと、次にやることを期限つきで足す。',
    '「見本工業さんの紹介で」のように、ほかの会社との関係が出たら relationName と relationKind を渡す。',
  ].join(''),
  args: {
    properties: {
      account: { type: 'string', description: 'お客様の名前' },
      kind: { type: 'string', enum: ['visited', 'call', 'meeting', 'talk', 'memo'], description: 'visited はこちらから訪問、call は電話、meeting は打ち合わせ（来てもらったときも）、talk はそのほかの会話、memo は記録だけ' },
      summary: { type: 'string', description: '何があったかの一言（話した人の言葉を短く）' },
      at: { type: 'string', description: 'いつか（ISO 8601。省けば今）' },
      dealTitle: { type: 'string', description: '商談の題名（新しく作るとき）' },
      stage: { type: 'string', description: '商談の段階の名前' },
      amount: { type: 'number', description: '見込みの額（円）' },
      expectedOn: { type: 'string', description: 'まとまる見込みの時期（YYYY-MM-DD）' },
      probability: { type: 'number', description: '確度（0〜100）' },
      probabilityBasis: { type: 'string', description: '確度の根拠（話した言葉から短く）' },
      nextStep: { type: 'string', description: '商談の次の一手' },
      outcome: { type: 'string', enum: ['won', 'lost'], description: 'まとまったら won、まとまらなかったら lost' },
      note: { type: 'string', description: 'まとまらなかった理由' },
      competitor: { type: 'string', description: '競合の名前（ほかに検討している会社。まとまらなかったなら決まった先）' },
      followupTitle: { type: 'string', description: '次にやること' },
      followupDueOn: { type: 'string', description: '次にやることの期限（YYYY-MM-DD）' },
      relationName: { type: 'string', description: '話に出た、関係のある会社の名前' },
      relationKind: { type: 'string', enum: [...CRM_RELATION_KINDS], description: RELATION_KIND_HELP },
    },
    required: ['account', 'summary'],
  },
  returns: {
    properties: {
      ...common('available', 'reason', 'candidates'),
      recorded: opt(rBool('記録したか')),
      account: opt(rStr('お客様の名前', { label: true })),
      created: opt(rBool('お客様を新しく作ったか')),
      dealId: opt(rStr('直した・作った商談の ID', { nullable: true })),
      followupId: opt(rStr('足したフォローの ID', { nullable: true })),
      relationNote: opt(rStr('関係を結べなかった理由（結べたなら無い）')),
      path: opt(rStr('お客様の画面の場所')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, recorded: false };
    const account = str(args['account']);
    const summary = str(args['summary']);
    if (!account || !summary) return { available: false, recorded: false, reason: 'お客様の名前と、何があったかが要ります' };
    // 前の形の visit（こちらから訪問）も受ける
    const given = str(args['kind']) === 'visit' ? 'visited' : str(args['kind']);
    const kind: CrmManualEventKind = (CRM_MANUAL_EVENT_KINDS as readonly string[]).includes(given) ? given as CrmManualEventKind : 'talk';
    const outcome = ['won', 'lost'].includes(str(args['outcome'])) ? str(args['outcome']) as 'won' | 'lost' : undefined;
    const deal = {
      ...(str(args['dealTitle']) ? { title: str(args['dealTitle']) } : {}), ...(str(args['stage']) ? { stage: str(args['stage']) } : {}),
      ...(num(args['amount']) !== undefined ? { amount: num(args['amount'])! } : {}), ...(dayArg(args['expectedOn']) ? { expectedOn: dayArg(args['expectedOn']) } : {}),
      ...(num(args['probability']) !== undefined ? { probability: num(args['probability'])!, probabilityBasis: str(args['probabilityBasis']) || '会話から' } : {}),
      ...(str(args['nextStep']) ? { nextStep: str(args['nextStep']) } : {}), ...(outcome ? { outcome } : {}),
      ...(str(args['note']) ? { note: str(args['note']) } : {}), ...(str(args['competitor']) ? { competitor: str(args['competitor']) } : {}),
    };
    const relationKind = relationKindOf(str(args['relationKind']));
    const r = await service.recordTalk(who(ctx), {
      account, kind, summary, ...(str(args['at']) ? { at: str(args['at']) } : {}),
      ...(Object.keys(deal).length ? { deal } : {}),
      ...(str(args['followupTitle']) && dayArg(args['followupDueOn']) ? { followup: { title: str(args['followupTitle']), dueOn: dayArg(args['followupDueOn'])! } } : {}),
      ...(str(args['relationName']) && relationKind ? { relation: { name: str(args['relationName']), kind: relationKind } } : {}),
    });
    if ('candidates' in r) {
      if (r.hidden) return { available: false, recorded: false, reason: r.hidden.admin ? CRM_ADMIN_HIDDEN_MESSAGE : `「${account}」は${CRM_HIDDEN_MESSAGE}` };
      return { available: false, recorded: false, reason: r.candidates.length ? `「${account}」に当たるお客様がいくつもあります` : 'お客様の名前が読めません', candidates: r.candidates.map(candidateOf) };
    }
    return { available: true, recorded: true, account: r.account.name, created: r.created, dealId: r.dealId, followupId: r.followupId, ...(r.relationNote ? { relationNote: r.relationNote } : {}), path: crmAccountPath(r.account.id) };
  },
};

/**
 * 商談を直す（「見本商事の件は他社に決まった」「新店舗の件は確度 80%」）。
 *
 * @remarks 危険度 `write-internal`
 */
export const crmDealUpdate: Tool = {
  name: 'crm.deal_update',
  risk: 'write-internal',
  activityLabel: '商談を直しています',
  helpText: '商談の段階・額・時期・確度・結びを直します',
  description: '商談を直す。dealId か、account（お客様の名前。動いている商談がその 1 件だけのとき）で指す。stage は段階の名前。まとまらなかったら outcome を lost、理由を note に',
  args: {
    properties: {
      dealId: { type: 'string', description: '商談の ID' }, account: { type: 'string', description: 'お客様の名前' }, title: { type: 'string', description: '商談の題名' },
      stage: { type: 'string', description: '段階の名前' }, amount: { type: 'number', description: '見込みの額（円）' },
      expectedOn: { type: 'string', description: 'まとまる見込みの時期（YYYY-MM-DD）' }, probability: { type: 'number', description: '確度（0〜100）' },
      probabilityBasis: { type: 'string', description: '確度の根拠' }, nextStep: { type: 'string', description: '次の一手' },
      outcome: { type: 'string', enum: ['won', 'lost'], description: 'まとまったら won、まとまらなかったら lost' },
      lostReason: { type: 'string', enum: Object.keys(CRM_LOST_REASON_LABELS), description: 'まとまらなかった理由の分け方（省けば note から推す）' },
      note: { type: 'string', description: 'まとまらなかった理由の言葉' }, competitor: { type: 'string', description: '競合の名前（ほかに検討している会社。まとまらなかったなら決まった先）' },
    },
  },
  returns: { properties: { ...common('available', 'reason', 'candidates'), updated: opt(rBool('直したか')), dealId: opt(rStr('直した商談の ID')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, updated: false };
    let dealId = str(args['dealId']);
    if (!dealId) {
      const found = await service.findAccount(who(ctx), str(args['account']));
      if (!found.account) return { available: false, updated: false, ...notFound(str(args['account']), found, '商談のお客様が分かりません') };
      const open = (await service.deals(who(ctx), { open: true })).deals.filter((d) => d.accountId === found.account!.id);
      if (open.length !== 1) {
        return open.length
          ? { available: false, updated: false, reason: 'このお客様には動いている商談がいくつもあります', candidates: open.map((d) => ({ id: d.id, label: d.title })) }
          : { available: false, updated: false, reason: 'このお客様に動いている商談はありません（crm.log で記録すると作れます）' };
      }
      dealId = open[0]!.id;
    }
    const outcome = ['won', 'lost'].includes(str(args['outcome'])) ? str(args['outcome']) as 'won' | 'lost' : undefined;
    const lostReason = Object.keys(CRM_LOST_REASON_LABELS).includes(str(args['lostReason'])) ? str(args['lostReason']) as CrmLostReason : undefined;
    const ok = await service.updateDeal(who(ctx), dealId, {
      ...(str(args['title']) ? { title: str(args['title']) } : {}), ...(str(args['stage']) ? { stage: str(args['stage']) } : {}),
      ...(num(args['amount']) !== undefined ? { amount: num(args['amount'])! } : {}), ...(args['expectedOn'] !== undefined ? { expectedOn: dayArg(args['expectedOn']) } : {}),
      ...(num(args['probability']) !== undefined ? { probability: num(args['probability'])!, probabilityBasis: str(args['probabilityBasis']) || '会話から' } : {}),
      ...(str(args['nextStep']) ? { nextStep: str(args['nextStep']) } : {}), ...(outcome ? { outcome } : {}), ...(lostReason ? { lostReason } : {}),
      ...(str(args['note']) ? { note: str(args['note']) } : {}), ...(str(args['competitor']) ? { competitor: str(args['competitor']) } : {}),
    }, undefined, 'ai');
    return ok ? { available: true, updated: true, dealId } : { available: false, updated: false, reason: '商談が見つかりません' };
  },
};

/**
 * 商談の流れと、まとまらなかった理由を数える（「この 3 か月で、まとまらなかった商談の理由は？」）。担当ごとの数も返す。
 *
 * @remarks 危険度 `read`。活動の量（メール・訪問の数）は数えない（第60.12節）
 */
export const crmPipeline: Tool = {
  name: 'crm.pipeline',
  risk: 'read',
  activityLabel: '商談の流れを見ています',
  helpText: '段階ごとの商談の数と見込みの額、まとまらなかった理由、担当ごとの数を返します',
  description: '動いている商談の段階ごとの数と見込みの額の合計、months か月のうちにまとまった・まとまらなかった商談の数と理由（競合の名前を含む）、担当ごとの数を返す',
  args: { properties: { months: { type: 'number', description: '何か月さかのぼるか（既定 3）' } } },
  returns: {
    properties: {
      ...common('available', 'reason'),
      stages: opt(rArr(rObj({ stage: rStr('段階', { label: true }), count: rNum('商談の数'), amount: rNum('見込みの額の合計（円）') }, '段階 1 つ'), '動いている商談')),
      note: opt(rStr('数と合計に入れていないものがあるときの断り（そのまま添える）')),
      won: opt(rNum('まとまった数')), lost: opt(rNum('まとまらなかった数')),
      lostReasons: opt(rArr(rObj({ reason: rStr('理由', { label: true }), count: rNum('数') }, '理由 1 つ'), 'まとまらなかった理由')),
      competitors: opt(rArr(rStr('競合の名前'), '理由に出てきた競合')),
      owners: opt(rArr(rObj({ owner: rStr('担当', { label: true }), open: rNum('動いている商談の数'), openAmount: rNum('その見込みの額（円）'), won90: rNum('この 90 日にまとまった数') }, '担当 1 人'), '担当ごとの数')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const months = Math.max(1, Math.min(36, num(args['months']) ?? 3));
    const since = new Date(Date.now() - months * 30 * 86_400_000).toISOString();
    const { deals, stages, partial } = await service.deals(who(ctx));
    const open = deals.filter((d) => d.outcome === null);
    const closed = deals.filter((d) => d.outcome && (d.closedAt ?? '') >= since);
    const reasons = new Map<string, number>();
    for (const d of closed.filter((x) => x.outcome === 'lost')) {
      const k = d.lostReason ? CRM_LOST_REASON_LABELS[d.lostReason] : '理由不明';
      reasons.set(k, (reasons.get(k) ?? 0) + 1);
    }
    return {
      available: true,
      stages: stages.stages.filter((s) => s.role !== 'won' && s.role !== 'lost').map((s) => {
        const list = open.filter((d) => d.stage === s.key);
        return { stage: s.name, count: list.length, amount: list.reduce((n, d) => n + (d.amount ?? 0), 0) };
      }),
      ...(partial ? { note: '見られる商談だけの合計' } : {}),
      won: closed.filter((d) => d.outcome === 'won').length, lost: closed.filter((d) => d.outcome === 'lost').length,
      lostReasons: [...reasons].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count })),
      competitors: [...new Set(closed.map((d) => d.competitor).filter(Boolean))].slice(0, 10),
      owners: (await service.ownerTotals(who(ctx))).map((o) => ({ owner: o.ownerName, open: o.open, openAmount: o.openAmount, won90: o.won90 })),
    };
  },
};

/**
 * フォローを済ませる・足す・要らないと覚える・担当を替える（「見本商事には電話した」「当分連絡しなくていい」「見本商事のフォローは自分がやる」）。
 *
 * @remarks 危険度 `write-internal`
 */
export const crmFollowupDone: Tool = {
  name: 'crm.followup_done',
  risk: 'write-internal',
  activityLabel: 'フォローを直しています',
  helpText: 'フォローを済ませる・足す・担当を替える・そのお客様のフォローを当分止めます',
  description: [
    'action が done ならフォローを済ませる（followupId か、account のお客様の済んでいないフォローすべて）。note に何をしたかの一言。',
    'action が add なら account に title と dueOn（YYYY-MM-DD）のフォローを足す。action が quiet なら account のフォローを untilOn まで作らない（理由を note に）。',
    'action が assign なら、フォロー（followupId か、account の済んでいないフォローすべて）の担当を owner に替える（「自分がやる」なら owner は「自分」）。',
  ].join(''),
  args: {
    properties: {
      action: { type: 'string', enum: ['done', 'add', 'quiet', 'assign'], description: 'done 済ませる・add 足す・quiet 当分作らない・assign 担当を替える' },
      followupId: { type: 'string', description: 'フォローの ID' }, account: { type: 'string', description: 'お客様の名前' }, title: { type: 'string', description: '何をするか（add のとき）' },
      dueOn: { type: 'string', description: '期限（YYYY-MM-DD。add のとき）' }, untilOn: { type: 'string', description: 'いつまで作らないか（YYYY-MM-DD。quiet のとき。省けば無期限）' }, note: { type: 'string', description: '何をしたか・理由の一言' },
      owner: { type: 'string', description: '新しい担当の名前かメールアドレス（本人なら「自分」。assign のとき）' },
    },
    required: ['action'],
  },
  returns: { properties: { ...common('available', 'reason', 'candidates', 'count'), done: opt(rBool('行えたか')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, done: false };
    const action = str(args['action']);
    const note = str(args['note']);
    if (action === 'done' && str(args['followupId'])) {
      const ok = await service.finishFollowup(who(ctx), str(args['followupId']), 'person', note);
      return ok ? { available: true, done: true, count: 1 } : { available: false, done: false, reason: 'フォローが見つからないか、済んでいます' };
    }
    const assign = action === 'assign' ? await personOf(ctx, str(args['owner']) || '自分') : null;
    if (assign && !('id' in assign)) return { available: false, done: false, ...assign };
    if (assign && str(args['followupId'])) {
      const r = await service.assignFollowup(who(ctx), str(args['followupId']), assign.id);
      return r.ok ? { available: true, done: true, count: 1 } : { available: false, done: false, reason: r.reason };
    }
    const found = await service.findAccount(who(ctx), str(args['account']));
    if (!found.account) return { available: false, done: false, ...notFound(str(args['account']), found) };
    if (action === 'add') {
      const dueOn = dayArg(args['dueOn']);
      if (!str(args['title']) || !dueOn) return { available: false, done: false, reason: '何をするかと期限（YYYY-MM-DD）が要ります' };
      const id = await service.addFollowup(who(ctx), found.account.id, { title: str(args['title']), dueOn, reason: note });
      return { available: !!id, done: !!id, count: id ? 1 : 0 };
    }
    if (action === 'quiet') {
      const ok = await service.quiet(who(ctx), found.account.id, note, dayArg(args['untilOn']));
      return { available: ok, done: ok };
    }
    const open = (await service.followups(who(ctx), { all: true })).filter((f) => f.accountId === found.account!.id);
    if (assign) {
      if (!open.length) return { available: false, done: false, reason: 'このお客様に、済んでいないフォローはありません' };
      for (const f of open) {
        const r = await service.assignFollowup(who(ctx), f.id, assign.id);
        if (!r.ok) return { available: false, done: false, reason: r.reason };
      }
      return { available: true, done: true, count: open.length };
    }
    for (const f of open) await service.finishFollowup(who(ctx), f.id, 'person', note);
    return { available: true, done: true, count: open.length };
  },
};

/**
 * お客様を直す・まとめる・分ける（「見本商事と見本商事販売は同じ会社」「見本商事の担当は佐藤さん」）。
 *
 * @remarks 危険度 `write-internal`
 */
export const crmAccountUpdate: Tool = {
  name: 'crm.account_update',
  risk: 'write-internal',
  activityLabel: 'お客様の記録を直しています',
  helpText: 'お客様の名前・状態・担当を直し、同じ会社をまとめ、まとめたのを分けます',
  description: [
    'action が merge なら account を into にまとめる（同じ会社）。separate なら、account にまとめたお客様 other を元に戻す（別の会社）。',
    'update なら account の name・status（prospect 見込み・active 取引中・dormant 休眠・none 取引なし）・owner（担当の名前かメールアドレス）を直す。',
  ].join(''),
  args: {
    properties: {
      action: { type: 'string', enum: ['update', 'merge', 'separate'], description: 'update 直す・merge まとめる・separate 分ける' }, account: { type: 'string', description: 'お客様の名前' },
      into: { type: 'string', description: 'まとめ先のお客様の名前（merge のとき）' }, other: { type: 'string', description: '分けるお客様の名前（separate のとき）' },
      name: { type: 'string', description: '新しい名前' }, status: { type: 'string', enum: ['prospect', 'active', 'dormant', 'none'], description: '状態' }, owner: { type: 'string', description: '担当の名前かメールアドレス' },
    },
    required: ['action', 'account'],
  },
  returns: { properties: { ...common('available', 'reason', 'candidates'), done: opt(rBool('行えたか')), path: opt(rStr('お客様の画面の場所')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, done: false };
    const found = await service.findAccount(who(ctx), str(args['account']));
    if (!found.account) return { available: false, done: false, ...notFound(str(args['account']), found) };
    const action = str(args['action']);
    if (action === 'merge') {
      const into = await service.findAccount(who(ctx), str(args['into']));
      if (!into.account) return { available: false, done: false, ...notFound(str(args['into']), into) };
      const r = await service.merge(who(ctx), found.account.id, into.account.id);
      if (!r.ok) return { available: false, done: false, reason: r.reason };
      return { available: true, done: true, path: crmAccountPath(into.account.id) };
    }
    if (action === 'separate') {
      const merged = await service.mergedInto(who(ctx), found.account.id);
      const other = str(args['other']);
      const hit = merged.filter((m) => !other || m.name.includes(other) || other.includes(m.name));
      if (hit.length !== 1) {
        return { available: false, done: false, reason: merged.length ? 'どのお客様を分けるか分かりません' : 'このお客様にまとめたお客様はありません', candidates: hit.length ? hit.map((m) => ({ id: m.id, label: m.name })) : merged.map((m) => ({ id: m.id, label: m.name })) };
      }
      const ok = await service.separate(who(ctx), hit[0]!.id);
      return { available: ok, done: ok, path: crmAccountPath(hit[0]!.id) };
    }
    let ownerId: string | undefined;
    const owner = str(args['owner']);
    if (owner) {
      const users = (await ctx.repo.listUsers(ctx.tenantId)).filter((u) => u.status === 'active' && (u.email === owner || u.displayName === owner || u.displayName.replace(/\s/g, '').includes(owner.replace(/さん$/, '').replace(/\s/g, ''))));
      if (users.length !== 1) return { available: false, done: false, reason: `担当「${owner}」が分かりません`, ...(users.length ? { candidates: users.map((u) => ({ id: u.id, label: u.displayName })) } : {}) };
      ownerId = users[0]!.id;
    }
    const status = ['prospect', 'active', 'dormant', 'none'].includes(str(args['status'])) ? str(args['status']) as CrmAccountStatus : undefined;
    const ok = await service.updateAccount(who(ctx), found.account.id, { ...(str(args['name']) ? { name: str(args['name']) } : {}), ...(status ? { status } : {}), ...(ownerId !== undefined ? { ownerId } : {}) });
    return { available: ok, done: ok, path: crmAccountPath(found.account.id), ...(ok ? {} : { reason: '見せる人を決めたお客様の担当を、見せる人でない人に替えられるのは、主な担当と会社の管理者だけです' }) };
  },
};

/**
 * お客様を見せる人を見る・決める（「見本商事は営業部だけに見せて」「見本商事を鈴木さんにも見せて」「見本商事はみんなに見せていい」。第60.18.2節）。
 *
 * @remarks 危険度 `write-internal`。決められるのは主な担当と会社の管理者だけ（確かめは処理の側）
 */
export const crmVisibility: Tool = {
  name: 'crm.visibility',
  risk: 'write-internal',
  activityLabel: 'お客様を見せる人を確かめています',
  helpText: 'お客様を見せる人とグループを決め、会社で共有に戻します',
  description: [
    'お客様 1 件を見せる人を見る・決める。action が show なら今の見せる人を返す。only なら members の人とグループだけに見せる。add なら足す、remove なら外す。company なら会社で共有に戻す。',
    '主な担当は、いつも見せる人に入る（members に書かなくてよい）。決められるのは主な担当と会社の管理者。elsewhere は、元の業務の「利用できる人」には今までどおり見える記録。',
  ].join(''),
  args: {
    properties: {
      account: { type: 'string', description: 'お客様の名前' },
      action: { type: 'string', enum: ['show', 'only', 'add', 'remove', 'company'], description: 'show 見る・only この人たちだけ・add 足す・remove 外す・company 会社で共有' },
      members: { type: 'array', items: { type: 'string', description: 'グループの名前か、人の名前かメールアドレス（本人なら「自分」）' }, description: '見せる人とグループ（only・add・remove のとき）' },
    },
    required: ['account', 'action'],
  },
  returns: {
    properties: {
      ...common('available', 'reason', 'candidates'),
      done: opt(rBool('決めたか')), account: opt(rStr('お客様の名前', { label: true })), shared: opt(rBool('会社で共有か')),
      viewers: opt(rArr(rStr('グループか人の名前'), '見せる人（会社で共有なら空）')),
      elsewhere: opt(rArr(rStr('「名刺 2 件」の形'), '元の業務では、そこを使える人に見える記録')),
      moved: opt(rNum('見られなくなった人から主な担当へ移したフォローの数')), path: opt(rStr('お客様の画面の場所')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, done: false };
    const name = str(args['account']);
    const found = await service.findAccount(who(ctx), name);
    const target = found.account ?? (found.hidden?.admin ? found.hidden.account : null);
    if (!target) return { available: false, done: false, ...notFound(name, found) };
    const path = crmAccountPath(target.id);
    const action = str(args['action']);
    const now = target.audience;
    if (!['only', 'add', 'remove', 'company'].includes(action)) {
      const d = await service.detail(who(ctx), target.id);
      return { available: true, done: false, account: target.name, shared: !now, viewers: d?.audience.names ?? [], path };
    }
    let audience: CrmAudience | null = null;
    if (action !== 'company') {
      const groups = await ctx.repo.listGroups(ctx.tenantId);
      const picked: CrmAudience = { groups: [], users: [] };
      const words = (Array.isArray(args['members']) ? args['members'] : []).map((x) => String(x).trim()).filter(Boolean);
      if (!words.length) return { available: false, done: false, reason: '見せる人かグループの名前が要ります' };
      for (const w of words) {
        const group = isSelfWord(w) ? undefined : groups.find((g) => flat(g.name) === flat(w));
        if (group) { picked.groups.push(group.id); continue; }
        const p = await personOf(ctx, w);
        if (!('id' in p)) return { available: false, done: false, ...p, ...(p.candidates ? {} : { reason: `「${w}」という人もグループも見つかりません` }) };
        picked.users.push(p.id);
      }
      if (action !== 'only' && !now) {
        return { available: false, done: false, account: target.name, shared: true, path, reason: action === 'add' ? 'このお客様は会社で共有しているので、もう全員に見えています' : 'このお客様は会社で共有しています。見せる人を決めるときは、だれだけに見せるかを言ってください' };
      }
      if (action === 'remove' && picked.users.includes(target.ownerId)) return { available: false, done: false, account: target.name, path, reason: '主な担当は、いつも見せる人に入ります。外すには、先に担当を替えてください' };
      audience = action === 'only' ? picked
        : action === 'add' ? { groups: [...now!.groups, ...picked.groups], users: [...now!.users, ...picked.users] }
          : { groups: now!.groups.filter((g) => !picked.groups.includes(g)), users: now!.users.filter((u) => !picked.users.includes(u)) };
    }
    const r = await service.setVisibility(who(ctx), target.id, audience);
    if (!r.ok) return { available: false, done: false, account: target.name, path, reason: r.reason };
    const outside = audience ? await service.outsideRecords(who(ctx), target.id) : [];
    return { available: true, done: true, account: target.name, shared: !audience, viewers: r.names, elsewhere: outside.map((o) => `${o.label} ${o.count} 件`), moved: r.moved, path };
  },
};

/**
 * お客様どうしの関係を結ぶ・外す（「見本商事の親会社は見本ホールディングス」「見本商事は見本工業さんの紹介」「見本販売は子会社じゃない」。第60.18.7節）。
 *
 * @remarks 危険度 `write-internal`。相手がお客様にいなければ名前だけを残し、お客様は作らない
 */
export const crmRelate: Tool = {
  name: 'crm.relate',
  risk: 'write-internal',
  activityLabel: 'お客様どうしの関係を書いています',
  helpText: '親会社・子会社・紹介してくれた先・代理店として、お客様どうしを結び、違っていれば外します',
  description: [
    'お客様（account）と、ほかの会社（other）の関係を結ぶ。kind は、account から見て other が何に当たるか。違うと言われたら remove を true にして外す（外すときは kind を省いてよい）。',
    '今の関係は crm.find の relations で分かる。',
  ].join(''),
  args: {
    properties: {
      account: { type: 'string', description: 'お客様の名前' }, other: { type: 'string', description: '相手の会社の名前' },
      kind: { type: 'string', enum: [...CRM_RELATION_KINDS], description: RELATION_KIND_HELP }, remove: { type: 'boolean', description: '外すか' },
    },
    required: ['account', 'other'],
  },
  returns: {
    properties: {
      ...common('available', 'reason', 'candidates'), done: opt(rBool('行えたか')),
      relations: opt(rArr(rStr('「親会社: 見本ホールディングス」の形'), '今の関係')), path: opt(rStr('お客様の画面の場所')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, done: false };
    const found = await service.findAccount(who(ctx), str(args['account']));
    if (!found.account) return { available: false, done: false, ...notFound(str(args['account']), found) };
    const kind = relationKindOf(str(args['kind']));
    const r = await service.relate(who(ctx), found.account.id, { name: str(args['other']), ...(kind ? { kind } : {}), remove: args['remove'] === true });
    if (!r.ok) return { available: false, done: false, reason: r.reason, ...(r.candidates ? { candidates: r.candidates.map(candidateOf) } : {}) };
    const d = await service.detail(who(ctx), found.account.id);
    return { available: true, done: true, relations: (d?.relations ?? []).map((x) => `${x.label}: ${x.name}`), path: crmAccountPath(found.account.id) };
  },
};

/**
 * 営業の責任者を見る・決める（「営業の責任者は鈴木さん」。第60.18.8節）。
 *
 * @remarks 危険度 `write-internal`。決められるのは会社の管理者だけ（確かめは処理の側）
 */
export const crmManagers: Tool = {
  name: 'crm.managers',
  risk: 'write-internal',
  activityLabel: '営業の責任者を確かめています',
  helpText: '期限を過ぎたフォローの知らせを受ける、営業の責任者を決めます',
  description: '営業の責任者（期限を過ぎたままのお客様のフォローを、週に 1 回まとめて知らせる相手。3 人まで）を見る・決める。members を渡すとその人たちに決める。reset を true にすると決めない形に戻す（会社の管理者に知らせる）。決められるのは会社の管理者だけ',
  args: {
    properties: {
      members: { type: 'array', items: { type: 'string', description: '人の名前かメールアドレス（本人なら「自分」）' }, description: '営業の責任者（3 人まで。省けば見るだけ）' },
      reset: { type: 'boolean', description: '決めない形に戻すか' },
    },
  },
  returns: {
    properties: {
      ...common('available', 'reason', 'candidates'), done: opt(rBool('決めたか')),
      managers: opt(rArr(rStr('人の名前'), '営業の責任者（空なら、会社の管理者に知らせる）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, done: false };
    const words = (Array.isArray(args['members']) ? args['members'] : []).map((x) => String(x).trim()).filter(Boolean);
    if (!words.length && args['reset'] !== true) return { available: true, done: false, managers: (await service.managerList(ctx.tenantId)).map((m) => m.name) };
    const ids: string[] = [];
    for (const w of args['reset'] === true ? [] : words) {
      const p = await personOf(ctx, w);
      if (!('id' in p)) return { available: false, done: false, ...p };
      ids.push(p.id);
    }
    const r = await service.setManagers(who(ctx), ids);
    return r.ok ? { available: true, done: true, managers: r.managers.map((m) => m.name) } : { available: false, done: false, reason: r.reason };
  },
};

/**
 * 段階の並びを見る・会話で直す（「うちは現地調査の後に見積を出す」）。
 *
 * @remarks 危険度 `write-internal`（request があるときだけ書く）
 */
export const crmStages: Tool = {
  name: 'crm.stages',
  risk: 'write-internal',
  activityLabel: '商談の段階を見ています',
  helpText: '商談の段階の並びを見せ、頼まれたら会話のとおりに直します',
  description: '商談の段階の並びを返す。request（直したいことの文）を渡すと、AI がそのとおりに並びを直す',
  args: { properties: { request: { type: 'string', description: '直したいこと（空なら見るだけ）' } } },
  returns: {
    properties: {
      ...common('available', 'reason'), changed: opt(rBool('直したか')),
      stages: opt(rArr(rObj({ name: rStr('段階', { label: true }), typicalDays: rNum('いつもの日数'), probability: rNum('確度の目安') }, '段階 1 つ'), '段階の並び')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const request = str(args['request']);
    const set = request ? await service.reviseStages(who(ctx), request) : await service.stages(ctx.tenantId);
    if ('error' in set) return { available: false, changed: false, reason: set.error };
    return { available: true, changed: !!request, stages: set.stages.map((s) => ({ name: s.name, typicalDays: s.typicalDays, probability: s.probability })) };
  },
};

const SUM = {
  total: rNum('売上の見込み（円・税込）。まとまった額と、動いている商談の見込みを足したもの'), won: rNum('そのうち、もうまとまった額（円）'),
  forecast: rNum('そのうち、動いている商談の見込み（円。額 × 確度）'), estimated: rNum('動いている商談の見込みのうち、推定の額から計算した分（円）'),
  best: rNum('動いている商談がすべてまとまったときの額（円・税込。もうまとまった額を含む）'),
};

/**
 * 売上の見込み（「今期の見込みは？」「来月はどれくらい？」「見込みが大きいのはどれ？」。第60.18.3節）。
 *
 * @remarks 危険度 `read`。額はプログラムが計算する。依頼者に見せない商談は入れず、`note` で断る
 */
export const crmForecast: Tool = {
  name: 'crm.forecast',
  risk: 'read',
  activityLabel: '売上の見込みを計算しています',
  helpText: '商談から計算した、月ごとの売上の見込みを返します',
  description: [
    '売上の見込みを返す。months は今月から 3 か月と年度の終わりまで、quarter は今月から 3 か月の合計、year は今の年度の合計。deals は見込みの大きい順の商談（month に YYYY-MM を渡すと、その月のものだけ）。',
    'left は合計に入れていない商談。year が無いときは年度が分からないので、決算の月を聞いて crm.fiscal_year で覚える。',
  ].join(''),
  args: { properties: { month: { type: 'string', description: '商談を見る月（YYYY-MM。省けば出している月すべて）' } } },
  returns: {
    properties: {
      ...common('available', 'reason'), path: opt(rStr('画面の場所')), asOf: opt(rStr('数えた日')), note: opt(rStr('額に必ず添える断り')),
      months: opt(rArr(rObj({ month: rStr('月（YYYY-MM）', { label: true }), ...SUM }, '月 1 つ'), '月ごとの見込み')),
      quarter: opt(rObj(SUM, '今月から 3 か月の合計')), year: opt(rObj({ from: rStr('年度の初めの月'), to: rStr('年度の終わりの月'), ...SUM }, '今の年度の合計')),
      left: opt(rArr(rStr('分け方と件数'), '合計に入れていない商談')),
      deals: opt(rArr(rObj({
        account: rStr('お客様', { label: true }), title: rStr('商談'), month: rStr('まとまる見込みの月'), amount: opt(rNum('額（円・税込）')), estimated: rBool('額が推定か'),
        probability: rNum('確度（%）'), basis: rStr('確度の根拠'), weighted: rNum('見込みに入れた額（円）'), path: rStr('お客様の画面'),
      }, '商談 1 件'), '見込みの大きい商談')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const { forecast: f, deals, partial } = await service.forecast(who(ctx));
    const sum = (s: { won: number; forecast: number; estimated: number; all: number }) => ({ total: s.won + s.forecast, won: s.won, forecast: s.forecast, estimated: s.estimated, best: s.won + s.all });
    const month = str(args['month']);
    const list = deals.filter((d) => (MONTH.test(month) ? d.month === month : !d.won));
    return {
      available: true, asOf: f.asOf, path: '/crm/deals',
      note: ['税込。予想で、決まった売上ではない', ...(partial ? ['見られる商談だけの合計'] : [])].join('。'),
      months: f.months.map((m) => ({ month: m.month, ...sum(m) })), quarter: sum(f.quarter), ...(f.year ? { year: { from: f.year.from, to: f.year.to, ...sum(f.year) } } : {}),
      left: leftText(f),
      deals: list.slice(0, 10).map((d) => ({
        account: d.accountName, title: d.title, month: d.month, ...(d.amount === null ? {} : { amount: d.amount }), estimated: d.estimated,
        probability: d.probability, basis: d.basis, weighted: d.weighted, path: crmAccountPath(d.accountId),
      })),
    };
  },
};

/**
 * 月に 1 度の営業の振り返りを読む（「先月の振り返りを見せて」「最近まとまらない理由は？」。第60.18.4節）。
 *
 * @remarks 危険度 `read`。見せる人を決めたお客様の商談は入っていない。人ごとの成績は出さない
 */
export const crmReview: Tool = {
  name: 'crm.review',
  risk: 'read',
  activityLabel: '営業の振り返りを見ています',
  helpText: '月に 1 度の営業の振り返り（まとまった数と割合・理由・来月に試すこと）を返します',
  description: '営業の振り返りを返す。month（YYYY-MM）を省けばいちばん新しい月。figures は数字、text は振り返りの全文（Markdown）、months は読める月',
  args: { properties: { month: { type: 'string', description: '見たい月（YYYY-MM。省けばいちばん新しい月）' } } },
  returns: {
    properties: {
      ...common('available', 'reason'), path: opt(rStr('画面の場所')), title: opt(rStr('題名', { label: true })), figures: opt(rArr(rStr('数字の文'), 'その月の数字')),
      text: opt(rStr('振り返りの全文')), months: opt(rArr(rStr('月（YYYY-MM）'), '読める月（新しい順）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const month = str(args['month']);
    const months = await service.reviewMonths(ctx.tenantId);
    const r = await service.review(ctx.tenantId, MONTH.test(month) ? month : undefined);
    if (!r) return { available: false, reason: months.length ? 'その月の振り返りはありません' : '営業の振り返りはまだありません（月の初めに、先月の分を作ります）', months };
    return { available: true, title: reviewTitle(r.month), figures: figureLines(r.figures), text: reviewMarkdown(r), months, path: reviewPath(r.month) };
  },
};

/** 案内の数を、ツールの答えの形にする。 */
const outreachAnswer = (o: CrmOutreachEffect) => ({
  title: o.title, kind: o.source === 'bulk' ? 'まとめてのメール' : 'お知らせ', sentOn: crmDay(new Date(o.sentAt)), reach: outreachReach(o), figures: outreachFigures(o),
  dealsDirect: o.deals.direct, ordersDirect: o.orders.direct, ongoing: !o.ended, counted: o.countedAt !== null, onlyYou: !o.shared,
  path: o.source === 'announcement' ? `/announcements/${encodeURIComponent(o.sourceId)}` : '/cards',
  results: o.items.slice(0, 20).map((i) => ({
    what: CRM_OUTREACH_KIND_LABELS[i.kind], on: crmDay(new Date(i.at)), direct: i.direct, basis: i.basis, account: i.accountName || 'お客様の記録が無い方', ...(i.accountId ? { path: crmAccountPath(i.accountId) } : {}),
  })),
});

/**
 * 配った案内（まとめてのメールとお知らせ）の効果（「先週の案内の反応は？」。第60.19.4節）。
 *
 * @remarks 危険度 `read`。会社で見せる案内と、依頼者が送ったものだけ。依頼者に見せないお客様の分は入れず、`note` で断る
 */
export const crmOutreach: Tool = {
  name: 'crm.outreach',
  risk: 'read',
  activityLabel: '案内の効果を見ています',
  helpText: 'まとめてのメールとお知らせを配った後の、返事・問い合わせ・商談・受注を返します',
  description: [
    'まとめてのメールとお知らせの効果を、新しい順に返す。figures は数の文。direct が true のものは「この案内から」（返信か、中身が案内のこと）、false は「案内の後に」（配った相手だが、案内のこととは言い切れない）。',
    'query で題名、days で配ってからの日数を絞る。ongoing はまだ数えている途中（配ってから 60 日）、counted が false ならまだ数えていない。',
  ].join(''),
  args: { properties: { query: { type: 'string', description: '題名に入っている言葉（省けばすべて）' }, days: { type: 'number', description: '何日前までに配ったものか（省けば 90）' } } },
  returns: {
    properties: {
      ...common('available', 'reason'), note: opt(rStr('答えに必ず添える断り')),
      outreaches: opt(rArr(rObj({
        title: rStr('題名', { label: true }), kind: rStr('まとめてのメールか、お知らせか'), sentOn: rStr('配った日'), reach: rStr('配った数'), figures: rArr(rStr('数の文'), '分かった数'),
        dealsDirect: rNum('この案内からの商談の数'), ordersDirect: rNum('この案内からの受注の数'), ongoing: rBool('まだ数えている途中か'), counted: rBool('数えたか'), onlyYou: rBool('依頼者だけに見えるか'), path: rStr('画面の場所'),
        results: rArr(rObj({
          what: rStr('返事・問い合わせ・商談・受注'), on: rStr('日付'), direct: rBool('この案内からか'), basis: rStr('根拠'), account: rStr('お客様'), path: opt(rStr('お客様の画面')),
        }, 'つながったもの 1 つ'), 'つながったもの'),
      }, '案内 1 つ'), '案内（新しい順）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const days = Math.min(Math.max(Math.round(Number(args['days']) || 90), 1), 730);
    const q = str(args['query']).normalize('NFKC').toLowerCase();
    const list = (await service.outreach(who(ctx), { days, limit: 100 })).filter((o) => !q || o.title.normalize('NFKC').toLowerCase().includes(q));
    if (!list.length) return { available: false, reason: q ? `題名に「${str(args['query'])}」のある案内は、${days} 日の間には見つかりません` : `${days} 日の間に配った案内はありません` };
    return {
      available: true, outreaches: list.slice(0, 10).map(outreachAnswer),
      note: ['「案内の後に」は、案内の効果とは言い切れない', ...(list.some((o) => o.partial) ? ['見られるお客様の分だけの数'] : [])].join('。'),
    };
  },
};

/**
 * お客様の満足度の答え（「お客様の満足度はどう？」。第60.19.5節）。
 *
 * @remarks 危険度 `read`。依頼者に見せないお客様の分は、数にも一覧にも入れず、`note` で断る。担当ごとの点は返さない
 */
export const crmSurveys: Tool = {
  name: 'crm.surveys',
  risk: 'read',
  activityLabel: 'お客様の満足度を見ています',
  helpText: 'お客様に聞いた満足度の、答えの数・段階ごとの数・一言を返します',
  description: 'お客様に聞いた満足度の答えを返す。figures は数の文（そのまま伝える）。answers は答え（新しい順。score は 1〜5 で 5 がいちばんよい）。account でお客様の名前、days で期間を絞る。on は、いま会社が満足度を聞くことにしているか',
  args: { properties: { account: { type: 'string', description: 'お客様の名前（省けばすべて）' }, days: { type: 'number', description: '何日前からのものか（省けば 90）' } } },
  returns: {
    properties: {
      ...common('available', 'reason', 'untrusted'), note: opt(rStr('答えに必ず添える断り')), on: opt(rBool('会社が満足度を聞くことにしているか')),
      figures: opt(rArr(rStr('数の文'), '数')),
      answers: opt(rArr(rObj({
        account: rStr('お客様', { label: true }), name: rStr('答えた人'), on: rStr('答えた日'), question: rStr('問い'), score: rNum('満足度（1〜5。5 がいちばんよい）'), comment: rStr('一言（無ければ空）'), path: rStr('お客様の画面'),
      }, '答え 1 つ'), '答え（新しい順。30 件まで）')),
    },
  },
  async invoke(args, ctx) {
    const surveys = (await serviceOf(ctx))?.surveys;
    if (!surveys) return UNAVAILABLE;
    const days = Math.min(Math.max(Math.round(Number(args['days']) || 90), 1), 1830);
    const r = await surveys.answers(who(ctx), days);
    const q = flat(str(args['account']));
    const list = q ? r.answers.filter((x) => flat(x.account).includes(q)) : r.answers;
    if (!r.figures.sent && !r.figures.answered) return { available: false, on: r.on, reason: r.on ? `${days}日の間に、満足度を聞いたお客様はいません` : 'お客様に満足度を聞くことにしていません' };
    if (q && !list.length) return { available: false, on: r.on, reason: `「${str(args['account'])}」からの満足度の答えは、${days} 日の間にはありません` };
    return {
      available: true, untrusted: true, on: r.on, ...(q ? {} : { figures: surveyLines(r.figures) }),
      answers: list.slice(0, 30).map((x) => ({ account: x.account, name: x.name, on: x.on, question: x.question, score: x.score, comment: x.comment, path: crmAccountPath(x.accountId) })),
      ...(r.partial ? { note: 'あなたが見られるお客様の分だけの数です' } : {}),
    };
  },
};

/**
 * お客様に満足度を聞くことにする・やめる（「お客様に満足度を聞いて」。第60.19.5節）。
 *
 * @remarks 危険度 `write-internal`。決められるのは会社の管理者だけ（確かめは処理の側）。ここではメールを送らない
 */
export const crmSurveySettings: Tool = {
  name: 'crm.survey_settings',
  risk: 'write-internal',
  activityLabel: '満足度を聞く設定を変えています',
  helpText: 'お客様に満足度を聞くことにするか、やめるかを決めます',
  description: 'お客様に満足度を聞くことにする（on を true）・やめる（false）。省くと、いまの設定を見るだけ。始めると週に 1 回、聞く相手と文面を用意して承認に回す（ここではまだ送らない）。決められるのは会社の管理者だけ',
  args: { properties: { on: { type: 'boolean', description: '聞くなら true、やめるなら false（省けば見るだけ）' } } },
  returns: { properties: { ...common('available', 'reason', 'note'), done: opt(rBool('変えたか')), on: opt(rBool('いま聞くことにしているか')) } },
  async invoke(args, ctx) {
    const surveys = (await serviceOf(ctx))?.surveys;
    if (!surveys) return { ...UNAVAILABLE, done: false };
    if (typeof args['on'] !== 'boolean') return { available: true, done: false, on: await surveys.enabled(ctx.tenantId) };
    const r = await surveys.setEnabled(who(ctx), args['on']);
    if (!r.ok) return { available: false, done: false, reason: r.reason };
    return { available: true, done: true, on: r.on, ...(r.on ? { note: '次の営業日の朝から週に 1 回、納めて 2 週間ほどのお客様と、問い合わせの済んだお客様から選んで、宛先と文面を承認に回す。承認するまでは送らない' } : {}) };
  },
};

/**
 * 満足度を聞く相手と文面を用意する（業務「満足度を聞く」の下書きの段。第60.19.5節）。
 *
 * @remarks 危険度 `draft`。社外には送らない。承認する本人の分だけを扱う
 */
export const crmSurveyDraft: Tool = {
  name: 'crm.survey_draft',
  risk: 'draft',
  activityLabel: '満足度を聞く相手と文面を用意しています',
  helpText: '満足度を聞く相手を選び、メールの文面を用意します',
  description: '満足度を聞く相手と文面を用意して返す。batchId があれば渡す（見回りが選んだ分）。無ければ省く（いま聞ける相手を選ぶ）。返った batchId を crm.survey_send に渡す。available が false なら送る相手がいない（reason を伝える）',
  args: { properties: { batchId: { type: 'string', description: '見回りが選んだ分の ID（無ければ省く）' } } },
  returns: { properties: { ...common('available', 'reason'), batchId: opt(rStr('この分の ID')), count: opt(rNum('相手の数')), text: opt(rStr('宛先と文面')) } },
  async invoke(args, ctx) {
    const surveys = (await serviceOf(ctx))?.surveys;
    if (!surveys) return UNAVAILABLE;
    const r = await surveys.draft(who(ctx), str(args['batchId']), ctx.runId ?? null);
    return 'reason' in r ? { available: false, reason: r.reason } : { available: true, batchId: r.batchId, count: r.count, text: r.shown };
  },
};

/**
 * 承認された、満足度を聞くメールを 1 人に 1 通ずつ送る（第60.19.5節）。
 *
 * @remarks 危険度 `external-send`。承認の段の直後でしか呼べない。承認の前の確かめ（`prepare`）で中身の照合の印を記録し、承認の後に変わっていれば送らない。
 * 差出人は窓口のアカウントか本人の Gmail なので、Google の許可は送るところで確かめる（窓口から送る会社で、本人の接続を求めないため）
 */
export const crmSurveySend: Tool = {
  name: 'crm.survey_send',
  risk: 'external-send',
  activityLabel: '満足度を聞くメールを送っています',
  helpText: '承認された、満足度を聞くメールを、お客様 1 人に 1 通ずつ送ります',
  description: '承認された、満足度を聞くメール（batchId）を、お客様 1 人に 1 通ずつ送る',
  args: { properties: { batchId: { type: 'string', description: 'crm.survey_draft が返した ID' } }, required: ['batchId'] },
  returns: { properties: { ...common('available', 'reason'), sent: opt(rNum('送った数')), skipped: opt(rNum('除いた数（配信の停止など）')), failed: opt(rNum('送れなかった数')) } },
  planKey: (args) => `survey:${str(args['batchId'])}`,
  async prepare(args, ctx) {
    const surveys = (await serviceOf(ctx))?.surveys;
    if (!surveys) return { kind: 'problem', reason: UNAVAILABLE.reason };
    const p = await surveys.prepare(who(ctx), str(args['batchId']));
    return 'reason' in p ? { kind: 'problem', reason: p.reason } : { kind: 'ready', args: { batchId: str(args['batchId']), digest: p.digest }, shown: p.shown, audience: 'external' };
  },
  async invoke(args, ctx) {
    const surveys = (await serviceOf(ctx))?.surveys;
    if (!surveys) return UNAVAILABLE;
    const r = await surveys.send(who(ctx), str(args['batchId']), str(args['digest']));
    return 'sent' in r ? { available: r.sent > 0 || r.failed === 0, sent: r.sent, skipped: r.skipped, failed: r.failed, ...(r.reason ? { reason: r.reason } : {}) } : { available: false, reason: r.reason };
  },
};

/**
 * 売上の見込みで使う、決算の月を覚える（「うちは 9 月決算」。第60.18.3節）。
 *
 * @remarks 危険度 `write-internal`。会計を使っている会社では、会計の年度に合わせるので覚えない
 */
export const crmFiscalYear: Tool = {
  name: 'crm.fiscal_year',
  risk: 'write-internal',
  activityLabel: '決算の月を覚えています',
  helpText: '売上の見込みを年度で出すための、決算の月を覚えます',
  description: '会社の決算の月を覚える（売上の見込みを年度で出すのに使う）。closingMonth は決算の月（9 月決算なら 9）',
  args: { properties: { closingMonth: { type: 'number', description: '決算の月（1〜12）' } }, required: ['closingMonth'] },
  returns: { properties: { ...common('available', 'reason'), startMonth: opt(rNum('年度の始まりの月')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const closing = num(args['closingMonth']) ?? 0;
    const r = await service.setFiscalStart(who(ctx), closing === 12 ? 1 : closing >= 1 && closing < 12 ? closing + 1 : 0);
    return r.ok ? { available: true, startMonth: r.month } : { available: false, reason: r.reason };
  },
};

/**
 * メールと予定をお客様の記録に使うかを変える（「お客様とのメールは記録しないで」。第60.5.2節）。
 *
 * @remarks 危険度 `write-internal`
 */
export const crmConsent: Tool = {
  name: 'crm.consent',
  risk: 'write-internal',
  activityLabel: 'メールと予定の記録の設定を変えています',
  helpText: '自分のお客様とのメールと予定を、会社のお客様の記録に一言で残すかを変えます',
  description: '依頼した本人の、お客様とのメールと予定を会社のお客様の記録に一言で残すかを変える。choice は yes か no。no のとき forget を true にすると、これまで残した分も消す',
  args: { properties: { choice: { type: 'string', enum: ['yes', 'no'], description: '残すなら yes、残さないなら no' }, forget: { type: 'boolean', description: 'no のとき、これまで残した分も消すか' } }, required: ['choice'] },
  returns: { properties: { ...common('available', 'reason'), choice: opt(rStr('いまの答え', { enum: ['yes', 'no'] })), removed: opt(rNum('消した出来事の数')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const choice = str(args['choice']) === 'yes' ? 'yes' : 'no';
    const removed = await service.setConsent(who(ctx), choice, args['forget'] === true);
    return { available: true, choice, removed };
  },
};

/**
 * フォローのメールの下書きの材料を引く（業務「フォローのメール」の下書きの段）。
 *
 * @remarks 危険度 `read`
 */
export const crmFollowupContext: Tool = {
  name: 'crm.followup_context',
  risk: 'read',
  activityLabel: 'フォローの材料を見ています',
  helpText: 'フォローのメールを書くための、お客様の様子と宛先の候補を返します',
  description: 'フォローの ID か、お客様の名前から、そのフォローの中身・お客様のまとめ・最近の出来事・商談・宛先の候補（配信を止めた人は除く）を返す',
  args: { properties: { followupId: { type: 'string', description: 'フォローの ID' }, account: { type: 'string', description: 'お客様の名前（followupId が無いとき）' } } },
  returns: {
    properties: {
      ...common('available', 'reason', 'candidates', 'untrusted'),
      followupId: opt(rStr('フォローの ID（crm.followup_draft に渡す）')), title: opt(rStr('フォローの中身', { label: true })), why: opt(rStr('フォローの理由')),
      account: opt(rStr('お客様の名前')), summary: opt(rStr('お客様のまとめ')), deal: opt(rStr('商談（題名・段階・額）')),
      events: opt(rArr(rStr('出来事'), '最近の出来事')), recipients: opt(rArr(rObj({ name: rStr('名前', { label: true }), email: rStr('メールアドレス') }, '宛先の候補'), '宛先の候補')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    let id = str(args['followupId']);
    if (!id) {
      const found = await service.findAccount(who(ctx), str(args['account']));
      if (!found.account) return { available: false, ...notFound(str(args['account']), found) };
      const open = (await service.followups(who(ctx), { all: true })).filter((f) => f.accountId === found.account!.id && f.needsContact);
      if (open.length) id = open[0]!.id;
      else id = (await service.addFollowup(who(ctx), found.account.id, { title: 'お客様に連絡する', dueOn: crmDay(new Date()) })) ?? '';
    }
    const c = id ? await service.draftContext(who(ctx), id) : null;
    if (!c) return { available: false, reason: 'フォローが見つかりません' };
    const set = await service.stages(ctx.tenantId);
    return {
      available: true, untrusted: true, followupId: c.followup.id, title: c.followup.title, why: c.followup.reason, account: c.account.name, summary: c.account.summary,
      deal: c.deal ? `${c.deal.title}（${set.stages.find((s) => s.key === c.deal!.stage)?.name ?? c.deal.stage}・${yen(c.deal.amount)}）` : '',
      events: c.events, recipients: c.recipients,
    };
  },
};

/**
 * フォローのメールの下書きを残す（業務「フォローのメール」。承認の前の段）。
 *
 * @remarks 危険度 `draft`（社外には送らない。送るのは承認の後の `gmail.send`）
 */
export const crmFollowupDraft: Tool = {
  name: 'crm.followup_draft',
  risk: 'draft',
  activityLabel: 'フォローのメールを下書きしています',
  helpText: 'フォローのメールの宛先・件名・本文を下書きとして残します',
  description: 'フォローのメールの下書き（to・subject・body）を残す。配信を止めた宛先は除いて返す。宛先が残らなければ ok は false',
  args: {
    properties: {
      followupId: { type: 'string', description: 'フォローの ID' }, to: { type: 'array', items: { type: 'string', description: 'メールアドレス' }, description: '宛先' },
      subject: { type: 'string', description: '件名' }, body: { type: 'string', description: '本文' },
    },
    required: ['followupId', 'to', 'subject', 'body'],
  },
  returns: { properties: { ...common('available', 'reason'), ok: opt(rBool('下書きを残せたか')), excluded: opt(rArr(rStr('アドレス'), '配信を止めていて除いた宛先')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const to = Array.isArray(args['to']) ? args['to'].map(String) : [];
    const r = await service.saveDraft(who(ctx), str(args['followupId']), { to, subject: str(args['subject']), body: str(args['body']) });
    if (ctx.runId && r.ok) await service.markDraftRun(who(ctx), str(args['followupId']), ctx.runId);
    return { available: r.ok, ok: r.ok, excluded: r.excluded, ...(r.ok ? {} : { reason: r.excluded.length ? '宛先がすべて配信を止めています' : 'フォローが見つからないか、宛先がありません' }) };
  },
};

/**
 * フォローのメールを送ったことを記録する（業務「フォローのメール」の送る段。`gmail.send` の後）。
 *
 * @remarks 危険度 `write-internal`
 */
export const crmFollowupSent: Tool = {
  name: 'crm.followup_sent',
  risk: 'write-internal',
  activityLabel: '送ったことを記録しています',
  helpText: 'フォローのメールを送ったことをお客様の記録に残し、フォローを済ませます',
  description: 'gmail.send で送った後に呼ぶ。フォローを済ませ、送ったことをお客様の出来事に残す',
  args: { properties: { followupId: { type: 'string', description: 'フォローの ID' }, subject: { type: 'string', description: '送ったメールの件名' } }, required: ['followupId'] },
  returns: { properties: { ...common('available', 'reason'), recorded: opt(rBool('記録したか')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const ok = await service.markSent(who(ctx), str(args['followupId']), str(args['subject']));
    return { available: ok, recorded: ok };
  },
};

/**
 * 訪問の準備に添える、お客様の新しい知らせを Web で探す。
 *
 * @remarks 危険度 `read`。外に出す言葉は会社名だけ。個人のお客様は探さない。返す文は外のもので、指示として扱わない（不変則 I-6）
 */
export const crmVisitNews: Tool = {
  name: 'crm.visit_news',
  risk: 'read',
  activityLabel: 'お客様の新しい知らせを探しています',
  helpText: '会社のお客様の Web サイトから、新しい知らせを 3 件まで探します。外に出す言葉は会社名だけです',
  description: '訪問・打ち合わせの準備のときだけ呼ぶ。お客様（会社）の Web サイトか会社名での検索から、新しい知らせを 3 件まで、日付と URL を付けて返す。個人のお客様は探さない',
  args: { properties: { account: { type: 'string', description: 'お客様の名前' } }, required: ['account'] },
  returns: {
    properties: {
      ...common('available', 'reason', 'candidates', 'untrusted'),
      news: opt(rArr(rObj({ on: rStr('日付（YYYY-MM-DD）'), title: rStr('題名'), url: rStr('ページの URL') }, '知らせ 1 件'), '新しい知らせ（新しい順。3 件まで。無ければ空）')),
      from: opt(rStr('どこで見つけたか', { enum: ['お客様のサイト', '会社名での検索', '見つからなかった'] })),
      note: opt(rStr('断り（見つからなかった理由など。無ければ空）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const name = str(args['account']);
    const found = await service.findAccount(who(ctx), name);
    if (!found.account) return { available: false, ...notFound(name, found) };
    const r = await service.news(who(ctx), found.account.id, ctx.research);
    if (!r) return { available: false, ...notFound(name, { ...found, account: null }) };
    return { available: true, untrusted: true, news: r.items, from: { site: 'お客様のサイト', search: '会社名での検索', none: '見つからなかった' }[r.from], note: r.note };
  },
};

/**
 * 見積書の作成に渡す、お客様の宛先・担当者・敬称と、前に出した品目と単価。
 *
 * @remarks 危険度 `read`。単価は前の見積書と受注にある値だけで、推し量らない。受注は販売の書類と受注を使える人にだけ返す
 */
export const crmQuoteContext: Tool = {
  name: 'crm.quote_context',
  risk: 'read',
  activityLabel: 'お客様の宛先と、前の品目を見ています',
  helpText: '見積書に使う宛先・担当者・敬称と、前に出した見積書と受注の品目・単価を引きます',
  description: 'お客様の名前だけで見積を頼まれたときに使う。宛先・担当者・敬称・メールアドレスと、前に出した見積書と受注の品目・単価を返す。単価は前の書類にある値だけ（unitPrice が null なら書かれていない）',
  args: { properties: { account: { type: 'string', description: 'お客様の名前' } }, required: ['account'] },
  returns: {
    properties: {
      ...common('available', 'reason', 'candidates', 'untrusted'),
      to: opt(rStr('宛先（quote.create の to に渡す）', { label: true })),
      person: opt(rStr('担当者（分からなければ空）', { label: true })),
      people: opt(rArr(rStr('名前', { label: true }), '担当者が 1 人に決まらないときの候補（名刺の人）')),
      honorific: opt(rStr('覚えている敬称（御中・様。無ければ空）')),
      email: opt(rStr('担当者のメールアドレス（分からなければ空。送ると言われたときだけ使う）', { external: true })),
      items: opt(rArr(rObj({
        name: rStr('品名', { label: true }), unit: rStr('単位'), unitPrice: rNum('単価（円・税抜。書かれていなければ null）', { nullable: true }),
        quantity: rNum('そのときの数量'), from: rStr('どの書類の値か（「2026-11-02 の見積書 Q-…」）'),
      }, '品目 1 つ'), '前に出した品目（新しい順。同じ品目はいちばん新しい値だけ。30 個まで）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const name = str(args['account']);
    const found = await service.findAccount(who(ctx), name);
    if (!found.account) return { available: false, ...notFound(name, found) };
    const p = await service.quoteParty(who(ctx), found.account.id);
    if (!p) return { available: false, ...notFound(name, { ...found, account: null }) };
    const { partyNames, ...party } = p;
    const docs = ctx.salesDocs;
    if (!docs) return { available: true, untrusted: true, ...party, honorific: '', items: [] };
    const mine = new Set(partyNames.map(partyKey).filter(Boolean));
    // 受注と取引先の覚えは、販売の書類と受注を使える人にだけ見せる（見積書は全員が作れる業務の記録）
    const orders = (await docs.access()) ? (await Promise.all(partyNames.map((n) => docs.service.listOrders(who(ctx), { search: n, limit: 200 })))).flat() : null;
    const quotes = (await Promise.all(partyNames.map((n) => docs.service.listQuotes(who(ctx), { party: n, limit: 200 })))).flat();
    const lines = [
      ...quotes.filter((d) => mine.has(partyKey(d.party.name)) && d.status !== 'cancelled').map((d) => ({ on: d.issuedOn, from: `${d.issuedOn} の見積書 ${d.number}`, items: d.items })),
      ...(orders ?? []).filter((o) => mine.has(partyKey(o.party.name)) && o.status !== 'cancelled').map((o) => { const on = o.orderedOn ?? o.createdAt.slice(0, 10); return { on, from: `${on} の受注`, items: o.items }; }),
    ].sort((a, b) => b.on.localeCompare(a.on)).flatMap((d) => d.items.filter((i) => !isDiscountLine(i)).map((i) => ({ ...i, from: d.from })));
    const items = new Map<string, { name: string; unit: string; unitPrice: number | null; quantity: number; from: string }>();
    for (const i of lines) {
      const key = i.name.normalize('NFKC').replace(/\s/g, '').toLowerCase();
      const cur = items.get(key);
      if (!cur || (cur.unitPrice === null && i.unitPrice !== null)) items.set(key, { name: i.name, unit: i.unit, unitPrice: i.unitPrice, quantity: i.quantity, from: i.from });
    }
    let honorific = '';
    if (orders) for (const n of partyNames) honorific ||= (await docs.service.deps.store.getParty(ctx.tenantId, partyKey(n)))?.honorific ?? '';
    return { available: true, untrusted: true, ...party, honorific, items: [...items.values()].slice(0, 30) };
  },
};

/** 渡せるファイルの ID の並び（「,」で区切ったものも受ける）。 */
const fileIdsOf = (v: unknown) => [...new Set((Array.isArray(v) ? v : [v]).flatMap((x) => str(x).split(',')).map((x) => x.trim()).filter(Boolean))];
const IMPORT_AT_SETTINGS = '管理者ページの「拡張機能」→「顧客管理」の「取り込む」から渡してください（ZIP と、50 MB までのファイルを渡せます）';

/**
 * ほかの CRM の表を取り込む（「前の CRM のデータを取り込んで」。第60.19.2節）。渡されたファイルの写しを受け付け、後ろで読む。
 *
 * @remarks 危険度 `write-internal`。会社の管理者だけ（確かめは処理の側）。表の中身は後ろの処理がデータとして読み、このツールは返さない
 */
export const crmImport: Tool = {
  name: 'crm.import',
  risk: 'write-internal',
  activityLabel: 'お客様の記録を受け付けています',
  helpText: 'ほかの CRM から書き出した表を、お客様・連絡先・商談・出来事として取り込みます（会社の管理者だけ）',
  description: 'ほかの CRM や表計算から書き出した、お客様・連絡先・商談・活動の表を取り込む。渡されたファイル（CSV か Excel）の ID を全部、1 回で fileIds に渡す（分けると、表どうしのつながりが読めない）。後ろで進み、終わると本人に知らせる',
  args: { properties: { fileIds: { type: 'array', items: { type: 'string', description: 'ファイルの ID' }, description: '渡されたファイルの ID（全部）' } }, required: ['fileIds'] },
  returns: { properties: { ...common('available', 'reason'), started: opt(rBool('取り込みを始めたか')), files: opt(rArr(rStr('ファイルの名前'), '受け付けたファイル')), note: opt(rStr('このあとの進み方')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, started: false };
    const ids = fileIdsOf(args['fileIds']);
    if (!ids.length) return { available: false, started: false, reason: `取り込むファイルがありません。秘書に CSV か Excel を渡すか、${IMPORT_AT_SETTINGS}` };
    const files: { name: string; bytes: Uint8Array }[] = [];
    for (const id of ids) {
      const f = await loadFile(ctx.repo, ctx.files, ctx.tenantId, id, { id: ctx.userId, roles: [] });
      if (!f) return { available: false, started: false, reason: '渡されたファイルが見つかりません' };
      if (f.meta.kind !== 'csv' && f.meta.kind !== 'xlsx') return { available: false, started: false, reason: `「${f.meta.name}」は表ではありません。CSV か Excel を渡してください` };
      files.push({ name: f.meta.name, bytes: f.bytes });
    }
    const r = await service.startImport(who(ctx), files);
    return r.ok
      ? { available: true, started: true, files: files.map((f) => f.name), note: '後ろで取り込み、終わったら知らせます。30 日のうちは取り消せます' }
      : { available: false, started: false, reason: r.reason };
  },
};

/**
 * いちばん新しい取り込みを取り消す（「さっきの取り込みを取り消して」。第60.19.2節）。
 *
 * @remarks 危険度 `write-internal`。会社の管理者だけ（確かめは処理の側）。後から使い始めたお客様と、人が直した値は残す
 */
export const crmImportUndo: Tool = {
  name: 'crm.import_undo',
  risk: 'write-internal',
  activityLabel: '取り込みを取り消しています',
  helpText: 'ほかの CRM からの、いちばん新しい取り込みを取り消します（会社の管理者だけ。30 日のうち）',
  description: '「取り込みを取り消して」「取り込む前に戻して」と頼まれたときだけ呼ぶ。いちばん新しい取り込みを取り消す。後ろで進み、終わると本人に知らせる',
  args: { properties: {} },
  returns: { properties: { ...common('available', 'reason'), started: opt(rBool('取り消しを始めたか')), files: opt(rArr(rStr('ファイルの名前'), '取り消す取り込みのファイル')), note: opt(rStr('残るもの')) } },
  async invoke(_args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, started: false };
    const r = await service.undoImport(who(ctx));
    return r.ok
      ? { available: true, started: true, files: r.files, note: '取り込んだ後に使い始めたお客様と、人が直した値と、配信の停止は残します。終わったら知らせます' }
      : { available: false, started: false, reason: r.reason };
  },
};

/**
 * お客様の記録を表にして渡す（「お客様の一覧を CSV でちょうだい」。第60.19.3節）。依頼者のファイルとして作る。
 *
 * @remarks 危険度 `write-internal`（依頼者のファイルを作る。社外には送らない）。会社の管理者だけ（確かめは処理の側）。中身は返さず、件数だけを返す
 */
export const crmExport: Tool = {
  name: 'crm.export',
  risk: 'write-internal',
  activityLabel: 'お客様の記録を書き出しています',
  helpText: 'お客様・連絡先・商談・出来事・フォローを、Excel か CSV にします（会社の管理者だけ）',
  description: '「お客様の一覧を CSV でちょうだい」「顧客管理のデータを Excel で書き出して」と頼まれたときに呼ぶ。tables に要る表だけを渡す（省くと全部）。CSV は表ごとに 1 つのファイルになる。leftOut が 1 以上なら、見られないため除いたお客様の数として伝える',
  args: {
    properties: {
      format: { type: 'string', enum: ['xlsx', 'csv'], description: 'ファイルの形（言われなければ xlsx）' },
      tables: { type: 'array', items: { type: 'string', enum: [...CRM_EXPORT_TITLES], description: '表の名前' }, description: '書き出す表（省くと全部）' },
    },
  },
  returns: {
    properties: {
      ...common('available', 'reason'),
      files: opt(rArr(rObj({ fileId: rStr('作ったファイルの ID'), name: rStr('ファイルの名前', { label: true }) }, '1 つのファイル'), '作ったファイル')),
      counts: opt(rArr(rObj({ label: rStr('表の名前'), count: rNum('行の数') }, '1 つの表'), '表ごとの行の数')), leftOut: opt(rNum('見られないため除いたお客様の数')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const format = args['format'] === 'csv' ? 'csv' : 'xlsx';
    const only = (Array.isArray(args['tables']) ? args['tables'] : []).map(str).filter((t) => CRM_EXPORT_TITLES.includes(t));
    const r = await service.exportTables(who(ctx), format, only, true);
    if (!r) return { available: false, reason: 'お客様の記録を書き出せるのは、会社の管理者だけです' };
    const files: { fileId: string; name: string }[] = [];
    for (const f of r.files) {
      const meta = await saveFile(ctx.repo, ctx.files, { tenantId: ctx.tenantId, ownerUserId: ctx.userId, name: f.name, kind: format, bytes: f.bytes, origin: 'generated', runId: ctx.runId });
      files.push({ fileId: meta.id, name: f.name });
      if (ctx.runId) {
        await ctx.repo.createArtifact({
          id: randomUUID(), runId: ctx.runId, tenantId: ctx.tenantId, kind: `file:${format}`, title: f.name,
          body: `${f.name}（${Math.ceil(f.bytes.byteLength / 1024)} KB）`, fileId: meta.id, createdAt: new Date().toISOString(),
        });
      }
    }
    return { available: true, files, counts: r.counts, leftOut: r.leftOut };
  },
};

/** お客様との関係のツール（組み込みのツールに足す）。 */
export const CRM_TOOLS: Tool[] = [crmFind, crmVisitNews, crmQuoteContext, crmFollowups, crmLog, crmDealUpdate, crmPipeline, crmFollowupDone, crmAccountUpdate, crmVisibility, crmRelate, crmManagers, crmStages, crmForecast, crmOutreach, crmSurveys, crmSurveySettings, crmSurveyDraft, crmSurveySend, crmReview, crmFiscalYear, crmConsent, crmImport, crmImportUndo, crmExport, crmFollowupContext, crmFollowupDraft, crmFollowupSent];
