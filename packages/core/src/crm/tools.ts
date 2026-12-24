/**
 * @file お客様との関係のツール（仕様書 第60.9節）。秘書と付属の業務が使う。
 *
 * 会社がお客様との関係を切っているときと、利用範囲の外の人には「使えない」と返す（呼ぶたびに `access()` で確かめる）。
 * お客様の記録は会社のデータなので、秘書の記憶と本人の像に写さない（付属の業務は学ばない業務の印を持つ。第60.9節）。
 * 社外に出すのは業務「フォローのメール」の送る段だけで、承認の後に `gmail.send` で送る（第9.4.0節）。ここのツールは社内に書くだけ。
 */

import {
  CRM_ACCOUNT_STATUS_LABELS, CRM_LOST_REASON_LABELS, CRM_MANUAL_EVENT_KINDS,
  type CrmAccountStatus, type CrmDeal, type CrmLostReason, type CrmManualEventKind, type ProjectLinkedInfo,
} from '@m2office/shared';
import type { Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import { crmDay, type CrmService } from './service.js';
import type { StoredAccount } from './store.js';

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

/** お客様の画面の場所。 */
export const crmAccountPath = (id: string) => `/crm/accounts/${encodeURIComponent(id)}`;

const candidateOf = (a: StoredAccount) => ({ id: a.id, label: a.name });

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
      list: opt(rArr(rObj({ name: rStr('お客様の名前', { label: true }), status: rStr('状態'), next: rStr('次のフォロー（無ければ空）'), path: rStr('画面の場所') }, 'お客様 1 件'), '今動くべきお客様（account が空のとき）')),
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const name = str(args['account']);
    if (!name) {
      const { accounts } = await service.listAccounts(who(ctx), { limit: 10 });
      return { available: true, list: accounts.map((a) => ({ name: a.name, status: CRM_ACCOUNT_STATUS_LABELS[a.status], next: a.nextFollowup ? `${a.nextFollowup.dueOn} ${a.nextFollowup.title}` : '', path: crmAccountPath(a.id) })) };
    }
    const found = await service.findAccount(who(ctx), name);
    if (!found.account) {
      return found.candidates.length
        ? { available: false, reason: `「${name}」に当たるお客様がいくつもあります`, candidates: found.candidates.map(candidateOf) }
        : { available: false, reason: `「${name}」はお客様の記録にありません` };
    }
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
      competitor: { type: 'string', description: '決まった競合の名前' },
      followupTitle: { type: 'string', description: '次にやること' },
      followupDueOn: { type: 'string', description: '次にやることの期限（YYYY-MM-DD）' },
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
    const r = await service.recordTalk(who(ctx), {
      account, kind, summary, ...(str(args['at']) ? { at: str(args['at']) } : {}),
      ...(Object.keys(deal).length ? { deal } : {}),
      ...(str(args['followupTitle']) && dayArg(args['followupDueOn']) ? { followup: { title: str(args['followupTitle']), dueOn: dayArg(args['followupDueOn'])! } } : {}),
    });
    if ('candidates' in r) {
      return { available: false, recorded: false, reason: r.candidates.length ? `「${account}」に当たるお客様がいくつもあります` : 'お客様の名前が読めません', candidates: r.candidates.map(candidateOf) };
    }
    return { available: true, recorded: true, account: r.account.name, created: r.created, dealId: r.dealId, followupId: r.followupId, path: crmAccountPath(r.account.id) };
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
      note: { type: 'string', description: 'まとまらなかった理由の言葉' }, competitor: { type: 'string', description: '決まった競合の名前' },
    },
  },
  returns: { properties: { ...common('available', 'reason', 'candidates'), updated: opt(rBool('直したか')), dealId: opt(rStr('直した商談の ID')) } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return { ...UNAVAILABLE, updated: false };
    let dealId = str(args['dealId']);
    if (!dealId) {
      const found = await service.findAccount(who(ctx), str(args['account']));
      if (!found.account) return { available: false, updated: false, reason: '商談のお客様が分かりません', ...(found.candidates.length ? { candidates: found.candidates.map(candidateOf) } : {}) };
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
    });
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
    const { deals, stages } = await service.deals(who(ctx));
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
      won: closed.filter((d) => d.outcome === 'won').length, lost: closed.filter((d) => d.outcome === 'lost').length,
      lostReasons: [...reasons].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count })),
      competitors: [...new Set(closed.map((d) => d.competitor).filter(Boolean))].slice(0, 10),
      owners: (await service.ownerTotals(who(ctx))).map((o) => ({ owner: o.ownerName, open: o.open, openAmount: o.openAmount, won90: o.won90 })),
    };
  },
};

/**
 * フォローを済ませる・足す・要らないと覚える（「見本商事には電話した」「当分連絡しなくていい」）。
 *
 * @remarks 危険度 `write-internal`
 */
export const crmFollowupDone: Tool = {
  name: 'crm.followup_done',
  risk: 'write-internal',
  activityLabel: 'フォローを直しています',
  helpText: 'フォローを済ませる・足す・そのお客様のフォローを当分止めます',
  description: [
    'action が done ならフォローを済ませる（followupId か、account のお客様の済んでいないフォローすべて）。note に何をしたかの一言。',
    'action が add なら account に title と dueOn（YYYY-MM-DD）のフォローを足す。action が quiet なら account のフォローを untilOn まで作らない（理由を note に）。',
  ].join(''),
  args: {
    properties: {
      action: { type: 'string', enum: ['done', 'add', 'quiet'], description: 'done 済ませる・add 足す・quiet 当分作らない' },
      followupId: { type: 'string', description: 'フォローの ID' }, account: { type: 'string', description: 'お客様の名前' }, title: { type: 'string', description: '何をするか（add のとき）' },
      dueOn: { type: 'string', description: '期限（YYYY-MM-DD。add のとき）' }, untilOn: { type: 'string', description: 'いつまで作らないか（YYYY-MM-DD。quiet のとき。省けば無期限）' }, note: { type: 'string', description: '何をしたか・理由の一言' },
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
    const found = await service.findAccount(who(ctx), str(args['account']));
    if (!found.account) return { available: false, done: false, reason: 'お客様が分かりません', ...(found.candidates.length ? { candidates: found.candidates.map(candidateOf) } : {}) };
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
    if (!found.account) return { available: false, done: false, reason: 'お客様が分かりません', ...(found.candidates.length ? { candidates: found.candidates.map(candidateOf) } : {}) };
    const action = str(args['action']);
    if (action === 'merge') {
      const into = await service.findAccount(who(ctx), str(args['into']));
      if (!into.account) return { available: false, done: false, reason: 'まとめ先のお客様が分かりません', ...(into.candidates.length ? { candidates: into.candidates.map(candidateOf) } : {}) };
      const ok = await service.merge(who(ctx), found.account.id, into.account.id);
      return { available: ok, done: ok, path: crmAccountPath(into.account.id) };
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
    return { available: ok, done: ok, path: crmAccountPath(found.account.id) };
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
      if (!found.account) return { available: false, reason: 'お客様が分かりません', ...(found.candidates.length ? { candidates: found.candidates.map(candidateOf) } : {}) };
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

/** お客様との関係のツール（組み込みのツールに足す）。 */
export const CRM_TOOLS: Tool[] = [crmFind, crmFollowups, crmLog, crmDealUpdate, crmPipeline, crmFollowupDone, crmAccountUpdate, crmStages, crmConsent, crmFollowupContext, crmFollowupDraft, crmFollowupSent];
