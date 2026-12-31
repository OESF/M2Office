/**
 * @file 受付のツール（仕様書 第56.16節）。秘書と受付の付属の業務が使う。
 *
 * - 来訪の予定を入れる・直す・消す・並べる（「明日 2 時に〇〇社の山田さんが来る」「来たら会議室 A に案内して」）
 * - 招待のメールに添える QR のアドレスと受付の番号を引く（送るのは承認のあと。第56.6節）
 * - 来訪の記録を探す（「先月〇〇社の人はいつ来た」「いま社内にいるお客様は」）、来訪の数を振り返る（「先月の来客は何組」）
 * - 代わりの人を変える（管理者と受付の担当だけ）
 *
 * 会社が受付を切っているときと、利用範囲の外の人には「使えない」と返す（処理が呼ぶたびに確かめる）。
 * 来訪者の名前・会社・用件は社外の人の言葉を含むので、結果に `untrusted` を付ける（不変則 I-6）。
 */

import { RECEPTION_OUTCOME_LABELS, RECEPTION_PURPOSE_LABELS, type ReceptionVisitView } from '@m2office/shared';
import type { Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import { receptionDateTimeLabel, receptionDayOf, receptionDayRange, visitorLabel, type ReceptionService } from './service.js';

/** ツールに渡す受付の文脈。 */
export interface ReceptionToolContext {
  service: ReceptionService;
}

/** 受付の画面の場所（秘書の答えに添える）。 */
export const RECEPTION_PATH = '/reception';

const UNAVAILABLE = { available: false, reason: '受付は使えません（会社で切っているか、利用範囲の外です）' };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });

/** 名前の比べ方（空白を除き、小文字にする）。 */
const norm = (s: string) => s.replace(/[\s　]+/g, '').replace(/(さん|様|さま|くん|ちゃん)$/, '').toLowerCase();

/**
 * 相手の名前を社内の人の ID にする。1 人に決まらない名前は候補を返す。
 *
 * @returns 決まった ID、または決まらなかった名前と候補
 */
async function hostsOf(ctx: ToolContext, names: string[]): Promise<{ ids: string[] } | { reason: string; candidates: { id: string; label: string }[] }> {
  const users = (await ctx.repo.listUsers(ctx.tenantId)).filter((u) => u.status === 'active');
  const ids: string[] = [];
  for (const raw of names) {
    const n = norm(raw);
    if (!n) continue;
    const exact = users.filter((u) => norm(u.displayName) === n);
    const hits = exact.length > 0 ? exact : users.filter((u) => norm(u.displayName).includes(n) || u.email.toLowerCase().startsWith(n));
    if (hits.length === 1) { ids.push(hits[0]!.id); continue; }
    if (hits.length === 0) return { reason: `社内の人に「${raw}」が見つかりません`, candidates: [] };
    return { reason: `「${raw}」に当たる人が何人かいます`, candidates: hits.slice(0, 10).map((u) => ({ id: u.id, label: u.displayName })) };
  }
  return { ids };
}

/** 秘書に返す予定 1 つ。 */
function visitOut(v: ReceptionVisitView) {
  return {
    id: v.id, when: receptionDateTimeLabel(v.startAt), startAt: v.startAt, visitor: visitorLabel(v.visitorCompany, v.visitorName),
    company: v.visitorCompany, name: v.visitorName, email: v.visitorEmail, partySize: v.partySize, hosts: v.hostNames.join('・'),
    instruction: v.instruction, code: v.code, status: v.outcome ? RECEPTION_OUTCOME_LABELS[v.outcome] : v.status === 'arrived' ? '来た' : 'まだ',
    source: v.source,
  };
}

const VISIT_OUT = rObj({
  id: rStr('予定の ID（reception.update_visit・reception.invite に渡す）'),
  when: rStr('日時（「12/20 14:00」）'),
  startAt: rStr('日時（ISO 8601）'),
  visitor: rStr('来訪者の呼び方', { label: true, external: true }),
  company: rStr('来訪者の会社', { external: true }),
  name: rStr('来訪者の名前', { external: true }),
  email: rStr('来訪者のメールアドレス（分からなければ空）'),
  partySize: rNum('人数'),
  hosts: rStr('相手（社内の人）'),
  instruction: rStr('案内の指示'),
  code: rStr('受付の番号（6 桁）'),
  status: rStr('来たか（まだ・来た・対応済みなど）'),
  source: rStr('入れた元（calendar・secretary・screen）'),
}, '来訪の予定 1 つ');

/** 「今日」「明日」「2026-12-20」を日本時間の日付にする。 */
function dayOf(v: unknown, now: Date): string {
  const s = str(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const plus = s === '明日' || s === 'tomorrow' ? 1 : s === '明後日' ? 2 : s === '昨日' || s === 'yesterday' ? -1 : 0;
  return receptionDayOf(new Date(now.getTime() + plus * 86_400_000));
}

/**
 * 来訪の予定を入れる（第56.5節）。相手を言わなければ本人。
 *
 * @remarks 危険度 `write-internal`
 */
export const receptionAddVisit: Tool = {
  name: 'reception.add_visit',
  risk: 'write-internal',
  activityLabel: '来訪の予定を入れています',
  helpText: '来訪の予定（いつ・どこの誰が・誰に会いに来るか）を受付に入れます',
  description: '来訪の予定を受付に入れる。startAt は日本時間の ISO 8601（例: 2026-12-20T14:00:00+09:00）。visitorCompany と visitorName は来訪者の会社と名前（どちらかは要る）。'
    + 'hosts は会いに来る相手（社内の人の名前）。言われなければ省く（依頼した本人になる）。instruction は「会議室 A に案内」「ロビーで待ってもらう」のような案内の指示。'
    + 'visitorEmail は招待のメールの宛先（分かれば）。返す code（受付の番号）と id は答えに添える',
  args: {
    properties: {
      startAt: { type: 'string', description: '来訪の日時（ISO 8601。日本時間）' },
      visitorCompany: { type: 'string', description: '来訪者の会社' },
      visitorName: { type: 'string', description: '来訪者の名前（敬称なし）' },
      visitorReading: { type: 'string', description: '名前の読み（カタカナ。分かれば）' },
      visitorEmail: { type: 'string', description: '来訪者のメールアドレス（分かれば）' },
      partySize: { type: 'number', description: '人数（既定 1）' },
      hosts: { type: 'array', items: { type: 'string', description: '社内の人の名前' }, description: '相手（社内の人の名前）' },
      instruction: { type: 'string', description: '案内の指示' },
    },
    required: ['startAt'],
  },
  returns: { properties: { ...common('available', 'reason', 'candidates', 'untrusted'), visit: opt(VISIT_OUT), path: opt(rStr('受付の画面の場所')) } },
  async invoke(args, ctx) {
    if (!ctx.reception) return UNAVAILABLE;
    const names = Array.isArray(args['hosts']) ? args['hosts'].map(String) : [];
    const hosts = names.length > 0 ? await hostsOf(ctx, names) : { ids: [ctx.userId] };
    if ('reason' in hosts) return { available: false, ...hosts };
    const r = await ctx.reception.service.addVisit(who(ctx), {
      startAt: args['startAt'], visitorCompany: args['visitorCompany'], visitorName: args['visitorName'], visitorReading: args['visitorReading'],
      visitorEmail: args['visitorEmail'], partySize: args['partySize'], hostUserIds: hosts.ids, instruction: args['instruction'],
    }, 'secretary');
    if ('error' in r) return { available: false, reason: r.error };
    return { available: true, untrusted: true, visit: visitOut(r.visit), path: RECEPTION_PATH };
  },
};

/**
 * 来訪の予定を直す・取り消す（案内の指示・日時・相手など）。
 *
 * @remarks 危険度 `write-internal`
 */
export const receptionUpdateVisit: Tool = {
  name: 'reception.update_visit',
  risk: 'write-internal',
  activityLabel: '来訪の予定を直しています',
  helpText: '来訪の予定の日時・相手・案内の指示を直したり、予定を消したりします',
  description: '来訪の予定を直す。id は reception.visits で引いた予定の ID。直す項目だけを渡す。remove を true にすると予定を消す（来ていた記録は残る）。'
    + '「来たら会議室 A に案内して」は instruction に「会議室 A に案内」と入れる',
  args: {
    properties: {
      id: { type: 'string', description: '予定の ID' },
      startAt: { type: 'string', description: '新しい日時（ISO 8601）' },
      visitorCompany: { type: 'string', description: '来訪者の会社' },
      visitorName: { type: 'string', description: '来訪者の名前' },
      visitorEmail: { type: 'string', description: '来訪者のメールアドレス' },
      partySize: { type: 'number', description: '人数' },
      hosts: { type: 'array', items: { type: 'string', description: '社内の人の名前' }, description: '相手（社内の人の名前。置き換わる）' },
      instruction: { type: 'string', description: '案内の指示（空にすると消す）' },
      remove: { type: 'boolean', description: '予定を消す' },
    },
    required: ['id'],
  },
  returns: { properties: { ...common('available', 'reason', 'candidates', 'untrusted'), visit: opt(VISIT_OUT), removed: opt(rStr('消した予定の ID')) } },
  async invoke(args, ctx) {
    if (!ctx.reception) return UNAVAILABLE;
    const id = str(args['id']);
    if (args['remove'] === true) {
      const problem = await ctx.reception.service.removeVisit(who(ctx), id);
      return problem ? { available: false, reason: problem } : { available: true, removed: id };
    }
    let hostUserIds: string[] | undefined;
    if (Array.isArray(args['hosts'])) {
      const h = await hostsOf(ctx, args['hosts'].map(String));
      if ('reason' in h) return { available: false, ...h };
      hostUserIds = h.ids;
    }
    const r = await ctx.reception.service.updateVisit(who(ctx), id, {
      startAt: args['startAt'], visitorCompany: args['visitorCompany'], visitorName: args['visitorName'], visitorEmail: args['visitorEmail'],
      partySize: args['partySize'], instruction: args['instruction'], ...(hostUserIds ? { hostUserIds } : {}),
    });
    if ('error' in r) return { available: false, reason: r.error };
    return { available: true, untrusted: true, visit: visitOut(r.visit) };
  },
};

/**
 * 来訪の予定を並べる（「今日の来客は」）。受付の担当は全員分、ほかの人は自分が相手の予定。
 *
 * @remarks 危険度 `read`
 */
export const receptionVisits: Tool = {
  name: 'reception.visits',
  risk: 'read',
  activityLabel: '来訪の予定を調べています',
  helpText: '今日・明日などの来訪の予定と、来たかどうかを並べます',
  description: '来訪の予定を並べる。day は「今日」「明日」か YYYY-MM-DD（既定は今日）。days で何日分か（既定 1、最大 14）。'
    + '受付の担当（管理者と代わりの人）には全員分、ほかの人には自分が相手の予定を返す',
  args: { properties: { day: { type: 'string', description: '日（今日・明日・YYYY-MM-DD）' }, days: { type: 'number', description: '何日分か（既定 1）' } } },
  returns: { properties: { ...common('available', 'reason', 'untrusted', 'count'), from: opt(rStr('期間の初めの日')), visits: opt(rArr(VISIT_OUT, '予定（時刻の順）')), path: opt(rStr('受付の画面の場所')) } },
  async invoke(args, ctx) {
    if (!ctx.reception) return UNAVAILABLE;
    const day = dayOf(args['day'], new Date());
    const days = Math.max(1, Math.min(14, Math.round(Number(args['days']) || 1)));
    const r0 = receptionDayRange(day);
    const list = await ctx.reception.service.visits(who(ctx), { from: r0.from, to: new Date(Date.parse(r0.from) + days * 86_400_000).toISOString() });
    if (!list) return UNAVAILABLE;
    return { available: true, untrusted: true, from: day, count: list.length, visits: list.map(visitOut), path: RECEPTION_PATH };
  },
};

/**
 * 招待のメールに添える QR のアドレスと受付の番号（第56.6節）。メールを送るのは承認のあと（付属の業務の承認の段）。
 *
 * @remarks 危険度 `read`
 */
export const receptionInvite: Tool = {
  name: 'reception.invite',
  risk: 'read',
  activityLabel: '受付の QR を用意しています',
  helpText: '来訪者に送る招待のメールに添える、受付の QR のアドレスと受付の番号を用意します',
  description: '来訪の予定の、QR のアドレス（url）と受付の番号（code）を返す。招待のメールの本文に、来訪の日時・QR のアドレス・受付の番号を入れ、'
    + '「受付の端末のカメラに QR をかざすか、受付の番号をお伝えください」と添える。QR のアドレスは当日だけ使える',
  args: { properties: { id: { type: 'string', description: '予定の ID（reception.visits で引く）' } }, required: ['id'] },
  returns: {
    properties: {
      ...common('available', 'reason', 'untrusted'), url: opt(rStr('QR のアドレス')), code: opt(rStr('受付の番号（6 桁）')),
      when: opt(rStr('来訪の日時')), visitor: opt(rStr('来訪者の呼び方', { external: true })), email: opt(rStr('来訪者のメールアドレス（分からなければ空）')),
      hosts: opt(rStr('相手（社内の人）')),
    },
  },
  async invoke(args, ctx) {
    if (!ctx.reception) return UNAVAILABLE;
    const r = await ctx.reception.service.invite(who(ctx), str(args['id']));
    if (!r) return { available: false, reason: '来訪の予定が見つかりません' };
    return {
      available: true, untrusted: true, url: await ctx.reception.service.inviteLink(ctx.tenantId, r.token), code: r.visit.code,
      when: receptionDateTimeLabel(r.visit.startAt), visitor: visitorLabel(r.visit.visitorCompany, r.visit.visitorName),
      email: r.visit.visitorEmail, hosts: r.visit.hostNames.join('・'),
    };
  },
};

/**
 * 来訪の記録を探す（第56.13節）。受付の担当は全員分、ほかの人は自分が相手の記録。
 *
 * @remarks 危険度 `read`
 */
export const receptionRecords: Tool = {
  name: 'reception.records',
  risk: 'read',
  activityLabel: '来訪の記録を調べています',
  helpText: '誰がいつ来たかの記録を探します',
  description: '来訪の記録を探す。q は会社・名前・用件の言葉（任意）。days は最近何日か（既定 31、最大 1,095）。新しい順に 30 件まで返す。'
    + 'inside を true にすると、今日来てまだ帰っていないお客様だけを返す（帰った時刻を残していない会社では、今日来た人が残って見える）',
  args: { properties: { q: { type: 'string', description: '探す言葉' }, days: { type: 'number', description: '最近何日か' }, inside: { type: 'boolean', description: 'いま社内にいるお客様だけ' } } },
  returns: {
    properties: {
      ...common('available', 'reason', 'untrusted', 'more', 'count'),
      records: opt(rArr(rObj({
        id: rStr('記録の ID'), when: rStr('来た日時'), visitor: rStr('来訪者', { label: true, external: true }), hosts: rStr('相手'),
        purpose: rStr('用件の分け方'), summary: rStr('用件', { external: true }), outcome: rStr('結果'), left: opt(rStr('帰った日時（残していれば）')),
      }, '記録 1 件'), '記録（新しい順）')),
      path: opt(rStr('受付の画面の場所')),
    },
  },
  async invoke(args, ctx) {
    if (!ctx.reception) return UNAVAILABLE;
    const days = Math.max(1, Math.min(1095, Math.round(Number(args['days']) || 31)));
    const r = await ctx.reception.service.checkins(who(ctx), { q: str(args['q']) || undefined, from: new Date(Date.now() - days * 86_400_000).toISOString(), limit: 30, inside: args['inside'] === true });
    if (!r) return UNAVAILABLE;
    return {
      available: true, untrusted: true, count: r.total, more: r.total > r.checkins.length, path: `${RECEPTION_PATH}/records`,
      records: r.checkins.map((c) => ({
        id: c.id, when: receptionDateTimeLabel(c.arrivedAt), visitor: visitorLabel(c.visitorCompany, c.visitorName), hosts: c.hostNames.join('・') || '（代わりの人）',
        purpose: RECEPTION_PURPOSE_LABELS[c.purpose], summary: c.summary, outcome: RECEPTION_OUTCOME_LABELS[c.outcome],
        ...(c.leftAt ? { left: receptionDateTimeLabel(c.leftAt) } : {}),
      })),
    };
  },
};

const COUNTS = (what: string) => rArr(rObj({ name: rStr(what, { external: true }), count: rNum('組') }, '1 つ'), `${what}ごとの数（多い順）`);

/**
 * 来訪の数の振り返り（第56.30.2節）。受付の担当は全員分、ほかの人は自分が相手の記録。
 *
 * @remarks 危険度 `read`。数はプログラムが数える（推論に数えさせない）
 */
export const receptionSummary: Tool = {
  name: 'reception.summary',
  risk: 'read',
  activityLabel: '来訪の数を数えています',
  helpText: '月ごとの来訪の数と、用件・曜日・時間帯・相手・会社の多い順、返事までの時間を数えます',
  description: '来訪の数を月ごとに数える（「先月の来客は何組」「来客が多いのは何曜日」）。month は YYYY-MM（既定は今月）。'
    + '組（count）と人数（people）、前の月の組（previous。比べられなければ無い）、返事までの分（replyMinutes。真ん中の値）を返す。数はそのまま伝え、足し直さない',
  args: { properties: { month: { type: 'string', description: '月（YYYY-MM）' } } },
  returns: {
    properties: {
      ...common('available', 'reason', 'untrusted', 'count'), month: opt(rStr('数えた月')), people: opt(rNum('人数')), previous: opt(rNum('前の月の組')),
      partial: opt(rBool('この月の記録の一部が、残す日数を過ぎて消えている')),
      purposes: opt(COUNTS('用件の分け方')), weekdays: opt(COUNTS('曜日')), hours: opt(COUNTS('時間帯')), hosts: opt(COUNTS('相手')), companies: opt(COUNTS('会社')),
      replyMinutes: opt(rNum('最初の返事までの分（真ん中の値）')), noResponse: opt(rNum('応答なしの組')), stayMinutes: opt(rNum('社内にいた分（真ん中の値）')),
      months: opt(rArr(rObj({ month: rStr('月'), count: rNum('組') }, '月'), '月ごとの組（古い順。13 か月まで）')), path: opt(rStr('振り返りの画面の場所')),
    },
  },
  async invoke(args, ctx) {
    if (!ctx.reception) return UNAVAILABLE;
    const month = str(args['month']);
    const s = await ctx.reception.service.summary(who(ctx), month || receptionDayOf(new Date()).slice(0, 7));
    if (!s) return UNAVAILABLE;
    if (month && s.month !== month) return { available: false, reason: `${month} の来訪の記録はありません（まだ無いか、残す日数を過ぎて消えています）` };
    const many = (list: number[], label: (i: number) => string) =>
      list.map((count, i) => ({ name: label(i), count })).filter((x) => x.count > 0).sort((a, b) => b.count - a.count);
    return {
      available: true, untrusted: true, month: s.month, count: s.count, people: s.people, ...(s.previousCount === null ? {} : { previous: s.previousCount }),
      partial: s.months.find((m) => m.month === s.month)?.partial ?? false,
      purposes: s.purposes.map((p) => ({ name: RECEPTION_PURPOSE_LABELS[p.purpose], count: p.count })),
      weekdays: many(s.weekdays, (i) => `${'日月火水木金土'[i]}曜日`), hours: many(s.hours, (i) => `${i} 時台`), hosts: s.hosts, companies: s.companies,
      ...(s.replyMinutes === null ? {} : { replyMinutes: s.replyMinutes }), noResponse: s.noResponse, ...(s.stayMinutes === null ? {} : { stayMinutes: s.stayMinutes }),
      months: s.months.map((m) => ({ month: m.month, count: m.count })), path: `${RECEPTION_PATH}/summary`,
    };
  },
};

/**
 * 代わりの人（受付の担当）を変える（第56.8節。Q-515）。管理者と受付の担当だけ。
 *
 * @remarks 危険度 `write-internal`
 */
export const receptionSetFallback: Tool = {
  name: 'reception.set_fallback',
  risk: 'write-internal',
  activityLabel: '受付の代わりの人を変えています',
  helpText: '担当者が応じないときや、相手が分からない来訪の知らせを受ける人（受付の代わりの人）を変えます',
  description: '受付の代わりの人を変える。names は社内の人の名前（置き換わる）。空の配列にすると会社の管理者に戻る。管理者と受付の担当だけが変えられる',
  args: { properties: { names: { type: 'array', items: { type: 'string', description: '社内の人の名前' }, description: '代わりの人の名前' } }, required: ['names'] },
  returns: { properties: { ...common('available', 'reason', 'candidates'), fallback: opt(rArr(rStr('名前'), '代わりの人（空なら会社の管理者）')) } },
  async invoke(args, ctx) {
    if (!ctx.reception) return UNAVAILABLE;
    const names = Array.isArray(args['names']) ? args['names'].map(String).filter((s) => s.trim()) : [];
    const h = names.length > 0 ? await hostsOf(ctx, names) : { ids: [] as string[] };
    if ('reason' in h) return { available: false, ...h };
    const r = await ctx.reception.service.updateSettings(who(ctx), { fallbackUserIds: h.ids });
    if ('error' in r) return { available: false, reason: r.error };
    const users = await ctx.repo.listUsers(ctx.tenantId);
    return { available: true, fallback: r.settings.fallbackUserIds.map((id) => users.find((u) => u.id === id)?.displayName ?? '') };
  },
};

/** 受付のツール。 */
export const RECEPTION_TOOLS: Tool[] = [receptionAddVisit, receptionUpdateVisit, receptionVisits, receptionInvite, receptionRecords, receptionSummary, receptionSetFallback];
