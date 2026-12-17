/**
 * @file サイトのチャットのツール（仕様書 第51.7.2節・第51.10節・第51.8.1節）。秘書と問い合わせの記録の付属の業務が使う。
 *
 * - 期間の質問を読む（「今週のチャットで多かった質問は？」「答えられなかった質問は？」）。問い合わせの記録を使える人だけ
 * - よくある QA を足す・止める・1 日の上限を変える・チャットだけの色と角の丸みを変える。管理者だけ
 *
 * 会社が問い合わせの記録を切っているときと、利用範囲の外の人には「使えない」と返す（呼ぶたびに `ctx.inquiries.access()` で確かめる）。
 * お客様の質問はお客様の言葉であり、データとして扱う（不変則 I-6。読むツールの結果に `untrusted` を付ける）。
 * 秘書が足した QA は、足した文をそのまま返事に出してから使う（本人が見たものとして扱う。第51.3.4節）。
 */

import { SITE_CHAT_DAILY_MAX, siteChatAnswerHasBlank, siteChatIcon, siteChatRates } from '@m2office/shared';
import type { Tool, ToolContext } from '../tools/registry.js';
import { common, rArr, rBool, rNum, rObj, rStr } from '../tools/returns.js';
import type { SiteChatActor, SiteChatService } from './service.js';

/** サイトのチャットの管理の画面の場所（秘書の答えに添える）。 */
export const SITE_CHAT_ADMIN_PATH = '/admin/extensions/site-chat';
/** 問い合わせの記録のチャットのタブの場所（`/inquiries/chat`。問い合わせの ID とは重ならない）。 */
export const SITE_CHAT_HISTORY_PATH = '/inquiries/chat';

const UNAVAILABLE = { available: false, reason: 'サイトのチャットは使えません（問い合わせの記録を会社で切っているか、利用範囲の外です）' };
const NOT_ADMIN = { available: false, reason: 'サイトのチャットの設定を変えられるのは管理者だけです' };

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

async function siteChatOf(ctx: ToolContext): Promise<SiteChatService | null> {
  if (!ctx.siteChat || !ctx.inquiries) return null;
  return (await ctx.inquiries.access()) ? ctx.siteChat : null;
}

/** 依頼者を、管理者かどうかつきで返す。 */
async function actorOf(ctx: ToolContext): Promise<SiteChatActor> {
  const u = await ctx.repo.findUserById(ctx.tenantId, ctx.userId).catch(() => null);
  return { userId: ctx.userId, admin: !!u && u.status === 'active' && u.roles.includes('admin') };
}

/**
 * 期間の質問を読む（第51.7.2節）。数は数えたものをそのまま返し、似た質問のまとめは呼んだ側が行う。
 *
 * @remarks 危険度 `read`
 */
export const siteChatQuestions: Tool = {
  name: 'site_chat.questions',
  risk: 'read',
  activityLabel: 'サイトのチャットの質問を調べています',
  helpText: '会社のサイトのチャットに来た質問を、期間で読みます（多かった質問・答えられなかった質問）。お客様の名前などは伏せた形です',
  description: 'サイトのチャットに来た質問を読む。days は最近何日か（既定 7。「今週」なら 7、「今月」なら 31）。数（会話・質問・答えられた・解決した・解決しない）と割合（答えられた割合・解決した割合。プログラムで数えたもの。そのまま使う）と、質問（伏せた形。新しいものから 300 件まで）を返す。'
    + '「多かった質問」は質問の意味でまとめて数える。onlyUnanswered を true にすると、答えられなかった質問だけを返す（数は全体のまま）',
  args: {
    properties: {
      days: { type: 'number', description: '最近何日か（既定 7）' },
      onlyUnanswered: { type: 'boolean', description: '答えられなかった質問だけ' },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...common('untrusted', 'more'),
      since: rStr('期間の初め（ISO 8601）'),
      total: rNum('質問の数（管理者の試しを除く）'),
      conversations: rNum('質問のあった会話の数'),
      answered: rNum('答えられた数'),
      answeredRate: rNum('答えられた割合（百分率。質問が無ければ null）', { nullable: true }),
      resolvedRate: rNum('解決した割合（百分率。「解決した」と「解決しない」を押した数のうち。押されていなければ null）', { nullable: true }),
      resolved: rNum('お客様が「解決した」を押した数'),
      unresolved: rNum('お客様が「解決しない」を押した数'),
      questions: rArr(rObj({
        question: rStr('質問（個人の情報は伏せた形）', { external: true, label: true }),
        answered: rBool('答えられたか'),
        resolved: rBool('「解決した」なら true、「解決しない」なら false、押していなければ null', { nullable: true }),
        at: rStr('日時（ISO 8601）'),
      }, '質問 1 つ'), '質問（古い順）'),
      path: rStr('履歴の画面の場所'),
    },
  },
  async invoke(args, ctx) {
    const service = await siteChatOf(ctx);
    if (!service) return UNAVAILABLE;
    const days = typeof args['days'] === 'number' && args['days'] > 0 ? Math.min(Math.floor(args['days']), 366) : 7;
    // いまの質問を落とさないよう、終わりは少し先にする
    const until = new Date(Date.now() + 60_000);
    const r = await service.questions(ctx.tenantId, new Date(until.getTime() - days * 86_400_000), until);
    const questions = args['onlyUnanswered'] === true ? r.questions.filter((q) => !q.answered) : r.questions;
    return {
      available: true, untrusted: true, more: r.truncated, since: r.since, total: r.total, conversations: r.conversations, answered: r.answered,
      resolved: r.resolved, unresolved: r.unresolved, ...siteChatRates({ questions: r.total, answered: r.answered, resolved: r.resolved, unresolved: r.unresolved }),
      questions, path: SITE_CHAT_HISTORY_PATH,
    };
  },
};

/** 答えの案に書き足すところが残っているときに添える文。道具の中の名前を秘書が返事に書かないよう、人に読める文で返す。 */
const BLANK_REMARK = '答えに書き足すところがあります';

/**
 * 確かめていない QA の案を読む（第51.13.1節。管理者だけ）。履歴から作った案には、聞かれた数と、書き足すところが残っているかを添える。
 *
 * @remarks 危険度 `read`
 */
export const siteChatQaDrafts: Tool = {
  name: 'site_chat.qa_drafts',
  risk: 'read',
  activityLabel: 'サイトのチャットの QA の案を読んでいます',
  helpText: 'サイトのチャットのよくある QA の、まだ確かめていない AI の案を並べます（管理者だけ）',
  description: 'サイトのチャットのよくある QA の、確かめていない AI の案を読む（管理者だけ）。asked は履歴でその話題が聞かれた数（数えたもの。そのまま使う）。'
    + 'remark がある案は、答えに書き足すところが残っている（remark の文をそのまま添える）。直すときは site_chat.add_qa に同じ質問と、依頼者が言った答えを渡す',
  args: { properties: {} },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...common('untrusted'),
      drafts: rArr(rObj({
        question: rStr('質問（AI がお客様の質問からまとめたもの）', { external: true, label: true }),
        answer: rStr('答えの案（承認した情報から AI が書いたもの）'),
        asked: rNum('履歴でその話題が聞かれた数（履歴から作った案だけ）', { nullable: true }),
        remark: rStr('答えに書き足すところが残っていれば、そのことを伝える文（無ければ null）', { nullable: true }),
      }, '案 1 つ'), '確かめていない案（古い順）'),
      path: rStr('管理の画面の場所'),
    },
  },
  async invoke(_args, ctx) {
    const service = await siteChatOf(ctx);
    if (!service) return UNAVAILABLE;
    if (!(await actorOf(ctx)).admin) return NOT_ADMIN;
    const drafts = (await service.qaDrafts(ctx.tenantId)).map((q) => ({ question: q.question, answer: q.answer, asked: q.asked ?? null, remark: siteChatAnswerHasBlank(q.answer) ? BLANK_REMARK : null }));
    return { available: true, untrusted: true, drafts, path: SITE_CHAT_ADMIN_PATH };
  },
};

/**
 * よくある QA を足す（第51.10節。管理者だけ）。足した文を返すので、秘書はそれをそのまま返事に出す（第51.3.4節）。
 *
 * @remarks 危険度 `write-internal`。会社のチャットの設定に書くだけで、お客様には何も送らない。答えに使われるのは、お客様が質問したとき
 */
export const siteChatAddQa: Tool = {
  name: 'site_chat.add_qa',
  risk: 'write-internal',
  activityLabel: 'サイトのチャットのよくある QA を足しています',
  helpText: 'サイトのチャットのよくある QA に、質問と答えを足します（管理者だけ）。足した文はそのまま返事に出します',
  description: 'サイトのチャットのよくある QA に、質問と答えの組を足す（管理者だけ）。答えは依頼者が言ったことだけで書き、言っていないこと（金額・日付・条件）を足さない。'
    + '同じ質問があれば、その答えを直す（AI の案も、直すと確かめたことになる。依頼者が案をそのまま使うと言ったら、案の質問と答えをそのまま渡す）。足した質問と答えを、そのまま返事に出す',
  args: {
    properties: {
      question: { type: 'string', description: 'お客様が聞きそうな質問（「駐車場はありますか」）' },
      answer: { type: 'string', description: '答え（依頼者が言ったこと）' },
    },
    required: ['question', 'answer'],
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...common('note'),
      kind: rStr('新しく足したか、同じ質問の答えを直したか', { enum: ['足した', '直した'] }),
      question: rStr('質問（登録したとおり）'),
      answer: rStr('答え（登録したとおり。返事にそのまま出す）'),
      path: rStr('管理の画面の場所'),
    },
  },
  async invoke(args, ctx) {
    const service = await siteChatOf(ctx);
    if (!service) return UNAVAILABLE;
    const actor = await actorOf(ctx);
    if (!actor.admin) return NOT_ADMIN;
    const question = str(args['question']);
    const answer = str(args['answer']);
    const key = (v: string) => v.normalize('NFKC').replace(/\s+/g, '');
    const same = (await service.listQa(ctx.tenantId)).find((q) => key(q.question) === key(question));
    const r = same
      ? await service.updateQa(ctx.tenantId, actor, same.id, { answer })
      : await service.addQa(ctx.tenantId, actor, { question, answer });
    if (!r.ok) return { available: false, reason: r.reason };
    return {
      available: true, kind: same ? '直した' : '足した', question: r.qa.question, answer: r.qa.answer, path: SITE_CHAT_ADMIN_PATH,
      note: '足した質問と答えを、そのまま返事に出してください（お客様への答えに使います）',
    };
  },
};

/**
 * 会社のサイトの公開のページから、チャットの案内の文を下書きする（第51.13.1節。管理者だけ）。下書きは確かめるまで答えに使わない。
 *
 * @remarks 危険度 `write-internal`。会社のサイトの公開のページを読み（robots.txt を守る。サイトには何も書き込まない）、
 * 会社のチャットの設定に AI の文として書くだけで、お客様には何も送らない。前の案内の文は、replace が無ければ残す
 */
export const siteChatDraftGuide: Tool = {
  name: 'site_chat.draft_guide',
  risk: 'write-internal',
  activityLabel: '会社のサイトを読んで、チャットの案内の文を下書きしています',
  helpText: '会社のサイトの公開のページを読んで、サイトのチャットの案内の文を下書きします（管理者だけ）。下書きは確かめるまで答えに使いません',
  description: '会社情報の Web サイトの公開のページを 10 ページまで読み、サイトのチャットの案内の文を下書きする（管理者だけ。少し時間がかかる）。'
    + '案内の文が空なら下書きを入れる（saved が true）。すでにあれば入れずに、前（current）と後（draft）を返す。'
    + 'replace は、依頼者が前の文を下書きに置き換えると言ったときだけ true にする（読み直して下書きし直す）。下書きは確かめるまで答えに使わない',
  args: {
    properties: {
      replace: { type: 'boolean', description: '前の案内の文があっても置き換える（依頼者が置き換えると言ったときだけ）' },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...common('untrusted'),
      saved: rBool('下書きを案内の文に入れたか（false なら前の文のまま）'),
      draft: rStr('下書き（会社のサイトのページから AI が書いたもの）', { external: true }),
      current: rStr('前の案内の文（空なら無かった）'),
      sources: rArr(rStr('読んだページの URL', { external: true }), '下書きに使ったページ'),
      read: rNum('読めたページの数'),
      failed: rNum('読めなかったページの数'),
      path: rStr('管理の画面の場所（確かめる所）'),
    },
  },
  async invoke(args, ctx) {
    const service = await siteChatOf(ctx);
    if (!service) return UNAVAILABLE;
    const actor = await actorOf(ctx);
    if (!actor.admin) return NOT_ADMIN;
    const r = await service.draftGuide(ctx.tenantId, actor, { replace: args['replace'] === true });
    if (!r.ok) return { available: false, reason: r.reason };
    return {
      available: true, untrusted: true, saved: r.saved, draft: r.draft, current: r.current,
      sources: r.sources, read: r.read, failed: r.failed, path: SITE_CHAT_ADMIN_PATH,
    };
  },
};

/**
 * サイトのチャットを止める（第51.3.4節。管理者だけ）。止めると、サイトのボタンは案内する URL だけを出す。
 *
 * @remarks 危険度 `write-internal`。会社のチャットの設定を変えるだけで、お客様には何も送らない
 */
export const siteChatStop: Tool = {
  name: 'site_chat.stop',
  risk: 'write-internal',
  activityLabel: 'サイトのチャットを止めています',
  helpText: 'サイトのチャットを止めます（管理者だけ）。止めている間、サイトのボタンは案内のページだけを出します。再開は管理の画面で行います',
  description: 'サイトのチャットを止める（管理者だけ）。止めている間、AI は答えず、サイトのボタンは案内する URL だけを出す。再開は管理の画面の「再開する」で行う（秘書からは再開しない）',
  args: { properties: {} },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: { properties: { ...common(), status: rStr('いまの状態', { enum: ['停止中'] }), path: rStr('管理の画面の場所（再開する所）') } },
  async invoke(_args, ctx) {
    const service = await siteChatOf(ctx);
    if (!service) return UNAVAILABLE;
    const actor = await actorOf(ctx);
    if (!actor.admin) return NOT_ADMIN;
    const r = await service.stop(ctx.tenantId, actor);
    if (!r.ok) return { available: false, reason: r.reason };
    return { available: true, status: '停止中', path: SITE_CHAT_ADMIN_PATH };
  },
};

/**
 * 1 日の質問の上限・チャットだけの色・角の丸み・ボタンのアイコンを変える（第51.9節・第51.8.1節。管理者だけ）。
 *
 * @remarks 危険度 `write-internal`。会社のチャットの設定を変えるだけで、お客様には何も送らない
 */
export const siteChatSettings: Tool = {
  name: 'site_chat.settings',
  risk: 'write-internal',
  activityLabel: 'サイトのチャットの設定を変えています',
  helpText: 'サイトのチャットの 1 日の上限・ボタンや帯の色・角の丸み・ボタンのアイコン（ロゴか吹き出し）を変えます（管理者だけ）。色を会社の見た目に戻すこともできます',
  description: 'サイトのチャットの設定を変える（管理者だけ）。dailyLimit は 1 日の質問の上限（0〜3000）。primary はチャットだけの色（#rrggbb。「会社の見た目に戻して」なら reset に "primary"）。'
    + 'radius は角の丸み（0〜24。戻すなら reset に "radius"）。icon はボタンのアイコン（logo=会社のロゴ・chat=吹き出し）。言われたものだけを渡す。色の名前（「目立つ橙」）は、文字が読める濃さの #rrggbb にして渡す',
  args: {
    properties: {
      dailyLimit: { type: 'number', description: '1 日の質問の上限（0〜3000）' },
      primary: { type: 'string', description: 'チャットだけの色（#rrggbb）' },
      radius: { type: 'number', description: '角の丸み（0〜24）' },
      icon: { type: 'string', description: 'ボタンのアイコン（logo=会社のロゴ・chat=吹き出し）', enum: ['logo', 'chat'] },
      reset: { type: 'array', description: '会社の見た目に戻すもの', items: { type: 'string', description: '戻すもの', enum: ['primary', 'radius'] } },
    },
  },
  /** 返すもの（仕様書 第54.4.2節）。 */
  returns: {
    properties: {
      ...common(),
      dailyLimit: rNum('1 日の質問の上限'),
      primary: rStr('チャットだけの色（会社の見た目のままなら null）', { nullable: true }),
      radius: rNum('角の丸み（会社の見た目のままなら null）', { nullable: true }),
      icon: rStr('ボタンのアイコン（logo=会社のロゴ。ロゴが無ければ吹き出しで出る・chat=吹き出し）', { enum: ['logo', 'chat'] }),
      path: rStr('管理の画面の場所（見た目の見本がある所）'),
    },
  },
  async invoke(args, ctx) {
    const service = await siteChatOf(ctx);
    if (!service) return UNAVAILABLE;
    const actor = await actorOf(ctx);
    if (!actor.admin) return NOT_ADMIN;
    const now = (await service.state(ctx.tenantId)).config;
    const reset = Array.isArray(args['reset']) ? args['reset'].map(String) : [];
    const look = { ...now.look };
    if (reset.includes('primary')) look.primary = null;
    else if (str(args['primary'])) {
      const c = str(args['primary']).toLowerCase();
      if (!/^#[0-9a-f]{6}$/.test(c)) return { available: false, reason: '色は #rrggbb の形で渡してください' };
      look.primary = c;
    }
    if (reset.includes('radius')) look.radius = null;
    else if (typeof args['radius'] === 'number') look.radius = Math.max(0, Math.min(24, Math.round(args['radius'])));
    const patch: Parameters<SiteChatService['saveConfig']>[2] = { look };
    if (args['icon'] === 'logo' || args['icon'] === 'chat') patch.icon = args['icon'];
    if (typeof args['dailyLimit'] === 'number') {
      if (args['dailyLimit'] < 0 || args['dailyLimit'] > SITE_CHAT_DAILY_MAX) return { available: false, reason: `1 日の上限は 0〜${SITE_CHAT_DAILY_MAX} 回です` };
      patch.dailyLimit = Math.floor(args['dailyLimit']);
    }
    const r = await service.saveConfig(ctx.tenantId, actor, patch);
    if (!r.ok) return { available: false, reason: r.reason };
    const c = r.state.config;
    return { available: true, dailyLimit: c.dailyLimit, primary: c.look.primary, radius: c.look.radius, icon: siteChatIcon(c), path: SITE_CHAT_ADMIN_PATH };
  },
};

/** サイトのチャットのツール。 */
export const SITE_CHAT_TOOLS: Tool[] = [siteChatQuestions, siteChatQaDrafts, siteChatAddQa, siteChatDraftGuide, siteChatStop, siteChatSettings];
