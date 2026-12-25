/**
 * @file 会社の決まりづくりのツール（仕様書 第63.5節・第63.8節）。秘書と付属の業務が使う。
 *
 * 下書きを扱えるのは管理者だけ（処理が確かめる）。**会社の決まりにするツールは無い。** 決めるのは、管理者が画面で押したときだけである。
 * 社外に送るのは、アカウントの無い従業員へのメール（`rules.mail_send`。承認の直後の段だけ）だけ。
 */

import { COMPANY_RULE_KINDS, COMPANY_RULE_LABELS, isBuiltinRuleKind, isExtensionRuleKind, type AnyCompanyRuleKind, type CompanyRuleDraftView } from '@m2office/shared';
import type { Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import { isRuleError, type CompanyRuleService } from './service.js';

/** ツールに渡す会社の決まりづくりの文脈。 */
export interface CompanyRuleToolContext {
  service: CompanyRuleService;
}

/** 会社の決まりの画面（管理者）。 */
export const COMPANY_RULES_PATH = '/admin/knowledge/rules';

const NOT_READY = { available: false, reason: '会社の決まりづくりの準備がありません' };
const NOT_ADMIN = { available: false, reason: '会社の決まりを作れるのは管理者だけです。作ってほしい決まりを、管理者に伝えてください' };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });
const kindOf = (v: unknown): AnyCompanyRuleKind | null => (isBuiltinRuleKind(v) || isExtensionRuleKind(v) ? v : null);
const KIND_ARG = {
  type: 'string' as const,
  description: `決まりの種類（${COMPANY_RULE_KINDS.map((k) => `${k}=${COMPANY_RULE_LABELS[k]}`).join('・')}）。クルーが足した決まりは、rules.status の fromCrews にある kind をそのまま渡す`,
};

/** 下書きの様子を、推論に渡す形にする。決めていないものなので、決まりとして話させない印を付ける。 */
function draftOf(d: CompanyRuleDraftView) {
  return {
    available: true, label: d.label, decided: false, url: COMPANY_RULES_PATH,
    ...(d.preset ? { confirm: d.preset.items.map((i) => `${i.question.topic}: ${i.text}`) } : {}),
    question: d.question ? d.question.text : null, choices: d.question?.choices.map((c) => c.label) ?? [], hint: d.question?.hint ?? '',
    remaining: d.question ? d.total - d.step + 1 : 0, promises: d.promises.map((p) => (p.added ? `（会社が足した文）${p.text}` : p.text)), later: d.later, problems: d.problems,
  };
}

const DRAFT_RETURNS = {
  ...common('available', 'reason', 'note'),
  label: opt(rStr('決まりの呼び方', { label: true })), decided: opt(rBool('会社の決まりになっているか。いつも false（決めるのは画面で管理者が行う）')),
  url: opt(rStr('会社の決まりの画面の場所')), question: opt(rStr('次に聞くこと。null なら聞き終えて下書きができている', { nullable: true })),
  confirm: opt(rArr(rStr('項目と、いまの設定'), '人事・給与の設定で分かっていること。このままでよいかを 1 度に聞き、違うところだけ直してもらう')),
  choices: opt(rArr(rStr('選べる答え'), '選べる答え（「まだ決めていない」「おまかせ」も選べる）')), hint: opt(rStr('聞くときに添える 1 行（無ければ空）')),
  remaining: opt(rNum('残りの問いの数')), promises: opt(rArr(rStr('約束 1 つ'), '決めると会社の約束になること')),
  later: opt(rArr(rStr('事柄'), '「まだ決めていない」と答えたこと')), problems: opt(rArr(rStr('わけ'), '決める前に直すこと')),
};

/**
 * 会社の決まりの様子を引く（何が決まっているか・管理者が作っている途中のもの・見直すとよいこと）。
 *
 * @remarks 危険度 `read`。下書きの中身は返さない（まだ決まっていないことを、決まりとして話させないため）
 */
export const rulesStatus: Tool = {
  name: 'rules.status',
  risk: 'read',
  activityLabel: '会社の決まりを見ています',
  helpText: '会社の決まりとして何が決まっているかと、作っている途中のもの、見直すとよいことを返します',
  description: '会社の決まりの一覧（題名と開く場所）と、管理者には作っている途中の決まりの名前と、見直すとよいこと（reviews）、クルーが足した決まり（fromCrews）を返す。中身を答えるときは knowledge.search を使う。作っている途中のものは「まだ決まっていません」と答える',
  args: { properties: {} },
  returns: {
    properties: {
      ...common('available', 'reason'), admin: opt(rBool('管理者か（決まりを作れるか）')),
      decided: opt(rArr(rObj({ title: rStr('題名', { label: true }), url: rStr('開く場所') }, '決まり 1 つ'), '決まっているもの')),
      making: opt(rArr(rStr('決まりの呼び方'), '作っている途中のもの（まだ会社の決まりではない）')),
      fromCrews: opt(rArr(rObj({ kind: rStr('種類。rules.make と rules.revise に渡す'), title: rStr('決まりの題名', { label: true }) }, '決まり 1 つ'), '入れているクルーが足した、作れる決まり（管理者だけ）')),
      reviews: opt(rArr(rObj({ title: rStr('見直すこと'), why: rStr('なぜ・いつまでに') }, '見直すこと 1 つ'), '見直すとよいこと（管理者だけ。大事な順）')), url: opt(rStr('会社の決まりの画面の場所（管理者だけ）')),
    },
  },
  async invoke(_args, ctx) {
    if (!ctx.companyRules) return NOT_READY;
    const s = await ctx.companyRules.service.status(who(ctx));
    return { available: true, admin: s.admin, decided: s.decided.map((d) => ({ title: d.title, url: `/rules/${d.knowledgeId}` })), making: s.making, ...(s.admin ? { fromCrews: s.fromCrews, reviews: s.reviews, url: COMPANY_RULES_PATH } : {}) };
  },
};

/**
 * 会社の決まりづくりを始める・続ける・答える。
 *
 * @remarks 危険度 `write-internal`（管理者だけの下書きに書く。会社の決まりにはしない）。答えの数と名前は、本人の文にあるものだけを使う
 */
export const rulesMake: Tool = {
  name: 'rules.make',
  risk: 'write-internal',
  activityLabel: '会社の決まりの下書きを作っています',
  helpText: '会社の決まりの下書きを、質問に答える形で作ります。会社の決まりにするのは、管理者が画面で押したときです',
  description: '決まり（kind）の下書きを始めるか、続きから進める。利用者が問いに答えたときは、その文をそのまま answer に渡す（いくつ分をまとめて書いていてもよい）。返った question を利用者に聞く。question が null なら、promises（会社の約束になること）を伝え、画面（url）で確かめて決めてもらう',
  args: { properties: { kind: KIND_ARG, answer: { type: 'string', description: '利用者の答えの文（そのまま）。始めるだけなら省く' } }, required: ['kind'] },
  returns: { properties: DRAFT_RETURNS },
  async invoke(args, ctx) {
    if (!ctx.companyRules) return NOT_READY;
    const { service } = ctx.companyRules;
    if (!(await service.isAdmin(who(ctx)))) return NOT_ADMIN;
    const kind = kindOf(args['kind']);
    if (!kind) return { available: false, reason: 'まだ作れない決まりです。いま作れるのは、ハラスメントの方針・旅費と経費・決裁の基準・就業規則・情報の扱いと AI の使い方です' };
    const d = await service.start(who(ctx), kind);
    if (isRuleError(d)) return { available: false, reason: d.error };
    const answer = str(args['answer']);
    if (!answer || !d.question) return draftOf(d);
    const r = await service.answerText(who(ctx), d.id, answer);
    return isRuleError(r) ? { ...draftOf(d), note: r.error } : draftOf(r);
  },
};
/**
 * 会社の決まりの下書きを、頼みの言葉で直す（「宿泊は 1 万円までにして」）。
 *
 * @remarks 危険度 `write-internal`（管理者だけの下書きに書く）。頼みに無い額や条件は足さない
 */
export const rulesRevise: Tool = {
  name: 'rules.revise',
  risk: 'write-internal',
  activityLabel: '会社の決まりの下書きを直しています',
  helpText: '会社の決まりの下書きを、頼みの言葉で直します',
  description: '聞き終えた決まり（kind）の下書きを直す。request には利用者の頼みの文をそのまま渡す。決めた決まりを直したいときも使う（前の答えを元に、新しい下書きを作る）',
  args: { properties: { kind: KIND_ARG, request: { type: 'string', description: '直してほしいこと（利用者の文のまま）' } }, required: ['kind', 'request'] },
  returns: { properties: { ...DRAFT_RETURNS, changed: opt(rArr(rStr('直したこと'), '直したこと')) } },
  async invoke(args, ctx) {
    if (!ctx.companyRules) return NOT_READY;
    const { service } = ctx.companyRules;
    if (!(await service.isAdmin(who(ctx)))) return NOT_ADMIN;
    const kind = kindOf(args['kind']);
    if (!kind) return { available: false, reason: 'どの決まりを直すかが分かりません' };
    const d = await service.start(who(ctx), kind);
    if (isRuleError(d)) return { available: false, reason: d.error };
    const r = await service.revise(who(ctx), d.id, str(args['request']));
    if (isRuleError(r)) return { available: false, reason: r.error };
    return { ...draftOf(r.draft), changed: r.changed };
  },
};

/**
 * アカウントの無い従業員に知らせるメールの宛先と本文を引く（業務「会社の決まりをメールで知らせる」）。
 *
 * @remarks 危険度 `read`。宛先と本文は処理が決め、AI に選ばせない
 */
export const rulesMailContext: Tool = {
  name: 'rules.mail_context',
  risk: 'read',
  activityLabel: '知らせるメールの中身を見ています',
  helpText: '会社の決まりを知らせるメールの宛先と本文を返します',
  description: '入力の noticeId と message を渡すと、メールの宛先の人数と名前・件名・本文を返す',
  args: { properties: { noticeId: { type: 'string', description: '知らせの ID' }, message: { type: 'string', description: '知らせる文' } }, required: ['noticeId', 'message'] },
  returns: { properties: { ...common('available', 'reason'), names: opt(rArr(rStr('名前', { label: true }), '宛先の人')), subject: opt(rStr('件名')), body: opt(rStr('本文')) } },
  async invoke(args, ctx) {
    if (!ctx.companyRules) return NOT_READY;
    const p = await ctx.companyRules.service.mailPlan(who(ctx), str(args['noticeId']), str(args['message']));
    if (isRuleError(p)) return { available: false, reason: p.error };
    return { available: true, names: p.to.map((x) => x.name), subject: p.subject, body: p.body };
  },
};

/**
 * 会社の決まりを、アカウントの無い従業員にメールで送る（承認の直後だけ。第63.8節）。
 *
 * @remarks
 * 危険度 `external-send`（相手に届く）。**承認ステップの直後のステップでしか呼べない**（基盤が強制する。第9.4節）。
 * 宛先・件名・本文は処理が作り、推論の言葉を使わない。1 人に 1 通ずつ送り、ほかの人のアドレスは見せない
 */
export const rulesMailSend: Tool = {
  name: 'rules.mail_send',
  risk: 'external-send',
  activityLabel: '会社の決まりをメールで送っています',
  helpText: 'アカウントの無い従業員に、会社の決まりをメールで送ります。必ずあなたの確認の後に行います',
  description: '入力の noticeId と message をそのまま渡すと、アカウントの無い従業員に、会社の決まりを 1 人 1 通ずつメールで送る。宛先・件名・本文はこちらで決める',
  args: { properties: { noticeId: { type: 'string', description: '知らせの ID' }, message: { type: 'string', description: '知らせる文（入力のまま）' } }, required: ['noticeId', 'message'] },
  google: { scope: 'gmail.send', level: 'sensitive' },
  returns: { properties: { ...common('source', 'available', 'reason'), sent: rNum('送れた人の数'), failed: opt(rArr(rStr('名前'), '送れなかった人')) } },
  async prepare(args, ctx) {
    if (!ctx.companyRules) return { kind: 'problem', reason: NOT_READY.reason };
    const p = await ctx.companyRules.service.mailPlan(who(ctx), str(args['noticeId']), str(args['message']));
    if (isRuleError(p)) return { kind: 'problem', reason: p.error };
    return { kind: 'ready', args, audience: 'external', shown: `宛先（1 人 1 通）: ${p.to.map((x) => `${x.name} <${x.email}>`).join('、')}\n件名: ${p.subject}\n\n${p.body}` };
  },
  async invoke(args, ctx) {
    const source = ctx.connector.sourceFor(ctx.tenantId);
    if (!ctx.companyRules) return { source, sent: 0, ...NOT_READY };
    const { service } = ctx.companyRules;
    const noticeId = str(args['noticeId']);
    const p = await service.mailPlan(who(ctx), noticeId, str(args['message']));
    if (isRuleError(p)) return { source, sent: 0, available: false, reason: p.error };
    const failed: string[] = [];
    let sent = 0;
    for (const x of p.to) {
      try {
        await ctx.connector.mail.send(who(ctx), { to: [x.email], cc: [], subject: p.subject, body: `${x.name} 様\n\n${p.body}`, replyTo: null });
        // 1 人ずつ記録する。途中で止まっても、やり直したときに同じ人へ 2 通送らない
        await service.mailed(who(ctx), noticeId, [x.id]);
        sent += 1;
      } catch {
        failed.push(x.name);
      }
    }
    return { source, available: true, sent, ...(failed.length ? { failed } : {}) };
  },
};

/** 会社の決まりづくりのツール。 */
export const COMPANY_RULE_TOOLS: Tool[] = [rulesStatus, rulesMake, rulesRevise, rulesMailContext, rulesMailSend];
