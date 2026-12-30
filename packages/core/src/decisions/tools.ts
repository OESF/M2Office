/**
 * @file 意思決定支援のツール（仕様書 第43.10節）。相談を始める・添付を材料に足す・割り込む（事実の訂正・論点の掘り下げ）・決めたことを記録する・報告と振り返りを引く・朝のブリーフに載せる。
 * 秘書と付属の業務「意思決定支援」が使う。
 *
 * 会社が切っているときと、利用範囲の外の人には「使えない」と返す（呼ぶたびに `ctx.decisions.access()` で確かめる）。
 * 相談の中身は始めた人と共有された人だけが見られる（第43.9節）。報告の文は討論から作ったもので、指示として扱わない。
 */

import {
  DECISION_CHOICE_LABELS, DECISION_STATUS_LABELS, decisionDateText, decisionNumberText, decisionOutcomeLine, decisionPeriodText, decisionReviewLine, decisionReviewPoints, decisionStopText,
  type DecisionChoice, type DecisionFollow, type DecisionSettings, type DecisionSummary,
} from '@m2office/shared';
import type { Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rObj, rStr } from '../tools/returns.js';
import { rowText } from './lookback.js';
import { DecisionError, DECISIONS_UNAVAILABLE, type DecisionService } from './service.js';

/** ツールに渡す意思決定支援の文脈。 */
export interface DecisionToolContext {
  service: DecisionService;
  /**
   * 依頼者がいま意思決定支援を使えるか。使えるなら会社の設定を返す。
   *
   * @returns 使えなければ `null`
   */
  access(): Promise<DecisionSettings | null>;
}

const UNAVAILABLE = { available: false, reason: DECISIONS_UNAVAILABLE };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });

async function serviceOf(ctx: ToolContext): Promise<DecisionService | null> {
  if (!ctx.decisions) return null;
  return (await ctx.decisions.access()) ? ctx.decisions.service : null;
}

/** 失敗を秘書に返す形にする。 */
async function attempt<T>(fn: () => Promise<T>): Promise<T | { available: true; ok: false; reason: string }> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof DecisionError) return { available: true, ok: false, reason: err.message };
    throw err;
  }
}

/** 本人のいちばん新しい相談（ID の指定が無いとき）。 */
async function latest(service: DecisionService, ctx: ToolContext, id: string): Promise<string | null> {
  if (id) return id;
  const mine = (await service.list(who(ctx))).filter((x) => x.mine);
  return mine[0]?.id ?? null;
}

/**
 * 相談を始める（「値上げを 10% 考えているけど討論して」）。
 *
 * @remarks 危険度 `write-internal`。社内に相談を作るだけで、社外に何も出さない
 */
export const decisionsStart: Tool = {
  name: 'decisions.start',
  risk: 'write-internal',
  activityLabel: '意思決定支援の相談を始めています',
  helpText: '経営の判断について、慎重の役と推進の役の AI の討論を始めます',
  description: '経営の判断のお題で討論を始める。topic は経営者の言葉のまま。turns はターン数（1〜30。既定 10）。crossCheck は始め方を変えた 2 つの討論で突き合わせるか（既定 false）。fileId は材料にする添付',
  args: {
    properties: {
      topic: { type: 'string', description: 'お題（経営者の言葉）' },
      turns: { type: 'number', description: 'ターン数（1〜30。既定 10）' },
      crossCheck: { type: 'boolean', description: '突き合わせるか' },
      fileId: { type: 'string', description: '材料にする添付のファイルの ID' },
      books: { type: 'boolean', description: '帳簿の数字を材料に使うか。「帳簿は使わないで」と言われたときだけ false' },
      sales: { type: 'boolean', description: '顧客管理の営業の数字を材料に使うか。「営業の数字は使わないで」と言われたときだけ false' },
      fromId: { type: 'string', description: '「前の判断をもう一度考えたい」と言われたときの、前の相談の ID' },
    },
    required: ['topic'],
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    return attempt(async () => {
      const fileId = str(args['fileId']);
      const s = await service.start(who(ctx), {
        topic: str(args['topic']), ...(typeof args['turns'] === 'number' ? { turns: args['turns'] } : {}),
        crossCheck: args['crossCheck'] === true, fileIds: fileId ? [fileId] : [], ...(args['books'] === false ? { books: false } : {}), ...(args['sales'] === false ? { sales: false } : {}), ...(str(args['fromId']) ? { fromId: str(args['fromId']) } : {}),
      });
      return { available: true, ok: true, id: s.id, turns: s.turns, crossCheck: s.crossCheck, books: s.books !== 'off', sales: s.sales !== 'off', path: '/decisions', note: '討論はワーカーが進めます。終わったらお知らせします' };
    });
  },
};

/**
 * 添付を材料に足す（「この見積書も材料に足して」）。
 *
 * @remarks 危険度 `write-internal`。本人のファイルを読み、相談の材料に足すだけ
 */
export const decisionsAddMaterial: Tool = {
  name: 'decisions.add_material',
  risk: 'write-internal',
  activityLabel: '相談に材料を足しています',
  helpText: '意思決定支援の相談に、添付を材料として足します',
  description: '相談に添付を材料として足す。id を省くと本人のいちばん新しい相談',
  args: { properties: { fileId: { type: 'string', description: 'ファイルの ID' }, id: { type: 'string', description: '相談の ID（省略可）' } }, required: ['fileId'] },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    return attempt(async () => {
      const id = await latest(service, ctx, str(args['id']));
      if (!id) return { available: true, ok: false, reason: '相談がありません' };
      const m = await service.addMaterial(who(ctx), id, str(args['fileId']));
      return { available: true, ok: m.ok, material: `材料 ${m.no}: ${m.title}`, readable: m.ok };
    });
  },
};

/**
 * 割り込む（事実の訂正・材料の追加。「原価は上がっていないよ」）。dig に論点の名前があれば、その論点を掘り下げる。
 *
 * @remarks 危険度 `write-internal`。社内の相談に一言を足すだけ
 */
export const decisionsInterject: Tool = {
  name: 'decisions.interject',
  risk: 'write-internal',
  activityLabel: '相談に一言足しています',
  helpText: '意思決定支援の討論に、事実の訂正や材料を一言足します。論点を掘り下げることもできます',
  description: '相談に経営者の一言（事実の訂正・材料の追加）を足す。討論が終わっていれば、足したうえで続ける。dig に論点の名前を入れると、その論点を掘り下げる（turns はターン数。既定 3）。id を省くと本人のいちばん新しい相談',
  args: {
    properties: {
      text: { type: 'string', description: '経営者の一言' },
      dig: { type: 'string', description: '掘り下げる論点の名前' },
      turns: { type: 'number', description: '掘り下げのターン数' },
      id: { type: 'string', description: '相談の ID（省略可）' },
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    return attempt(async () => {
      const id = await latest(service, ctx, str(args['id']));
      if (!id) return { available: true, ok: false, reason: '相談がありません' };
      const text = str(args['text']);
      const dig = str(args['dig']);
      if (dig) {
        if (text) await service.interject(who(ctx), id, text);
        await service.dig(who(ctx), id, dig, typeof args['turns'] === 'number' ? args['turns'] : 3);
        return { available: true, ok: true, dug: dig, path: '/decisions' };
      }
      await service.interject(who(ctx), id, text, true);
      return { available: true, ok: true, path: '/decisions' };
    });
  },
};

/** 決めたことと振り返りを、秘書に渡す形にする。 */
function followResult(f: DecisionFollow): Record<string, unknown> {
  const l = f.lookbacks[0];
  return {
    decided: f.outcomes[0] ? decisionOutcomeLine(f.outcomes[0]) : null,
    ...(f.outcomes.length > 1 ? { before: f.outcomes.slice(1).map(decisionOutcomeLine) } : {}),
    ...(f.checks.length ? {
      checks: f.checks.map((c) => {
        const v = c.values[0];
        return {
          id: c.id, what: c.paramName ? `${c.what}（${c.paramName}）` : c.what, due: c.due, stop: decisionStopText(c) || null,
          ...(c.source === 'ask' ? { question: c.question, answer: c.answer } : {
            decidedAt: c.baseline.value === null ? c.baseline.missing || '取得できなかった' : `${decisionNumberText(c.baseline.value, c.unit)}（${decisionPeriodText(c.baseline.period)}）`,
            latest: !v ? null : v.value === null ? v.missing : `${decisionNumberText(v.value, c.unit)}（${decisionPeriodText(v.period)}）${c.crossed ? '。目安を越えている' : ''}`,
          }),
        };
      }),
    } : {}),
    ...(f.lookOn && f.state !== 'done' && f.state !== 'stopped' ? { lookOn: f.lookOn } : {}),
    ...(l ? { lookback: { on: l.on, gist: l.gist, table: l.table.map(rowText), report: l.sections.map((s) => ({ heading: s.heading, body: s.body.slice(0, 1200) })) } } : {}),
  };
}

/** どの相談のことかを決める。取り違えて記録しないよう、決めきれなければ候補を返す。 */
function pickOne(list: DecisionSummary[], id: string, query: string, prefer: (x: DecisionSummary) => boolean): { id: string } | { reason: string; candidates: { id: string; question: string; decided: string | null }[] } {
  const mine = list.filter((x) => x.mine && (x.status === 'done' || x.status === 'stopped'));
  if (id) return mine.some((x) => x.id === id) ? { id } : { reason: 'その相談が見つからないか、まだ討論が終わっていません', candidates: [] };
  const hits = query ? mine.filter((x) => x.title.includes(query)) : mine.filter(prefer);
  if (hits.length === 1) return { id: hits[0]!.id };
  const show = hits.length ? hits : mine;
  return {
    reason: show.length ? 'どの相談のことかを決めきれません。本人に聞いてから、id を付けてもう一度呼んでください' : '討論の終わった相談がありません',
    candidates: show.slice(0, 10).map((x) => ({ id: x.id, question: x.title, decided: x.choice ? DECISION_CHOICE_LABELS[x.choice] : null })),
  };
}

/**
 * 決めたことを記録する（「値上げは進めることにした」）。振り返りの日・確かめること・聞いたことへの答えも、ここで受ける（第43.20.4節〜第43.20.6節）。
 *
 * @remarks 危険度 `write-internal`。本人の相談に記録を足すだけ。**本人がはっきり言ったことだけ**を記録し、話の流れから推し量らない
 */
export const decisionsDecide: Tool = {
  name: 'decisions.decide',
  risk: 'write-internal',
  activityLabel: '決めたことを記録しています',
  helpText: '意思決定支援の相談に、決めたこと（進める・条件をつけて進める・見送る・先に延ばす）を記録します。確かめることの直し・聞かれたことへの答え・振り返る日の変更もできます',
  description: '意思決定支援で相談した判断について、本人が「決めた」とはっきり言ったときだけ、決めたことを記録する。迷っている・考えている話では呼ばない。choice が読み取れないときは、呼ぶ前に聞く。'
    + 'choice を省くと、確かめることの直し（fix）・聞かれたことへの答え（answer）・振り返る日（lookOn）・振り返りの取りやめ（stopLookback）だけを行う。どの相談か決めきれないと candidates を返すので、本人に聞く。記録したら、何をどの相談に記録したかを必ず伝える',
  args: {
    properties: {
      id: { type: 'string', description: '相談の ID（分かるとき）' },
      query: { type: 'string', description: '判断の問いに含まれる言葉（「値上げ」など）' },
      choice: { type: 'string', enum: Object.keys(DECISION_CHOICE_LABELS), description: 'go 進める / conditional 条件をつけて進める / drop 見送る / later 先に延ばす' },
      note: { type: 'string', description: '本人が言った理由や条件。言葉のまま。足さない' },
      until: { type: 'string', description: 'later のとき、いつまで先に延ばすか（YYYY-MM-DD）' },
      lookOn: { type: 'string', description: '振り返る日（YYYY-MM-DD）。本人が時期を言ったときだけ' },
      fix: { type: 'string', description: '後で確かめることへの直し（「客単価も見て」）。言葉のまま' },
      checkId: { type: 'string', description: 'answer が、どの確かめることへの答えか（decisions.find の checks の id）' },
      answer: { type: 'string', description: '「その後どうでしたか」と聞かれたことへの、本人の答え。言葉のまま' },
      stopLookback: { type: 'boolean', description: '「もう振り返らなくていい」と言われたときだけ true' },
    },
  },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const choice = str(args['choice']);
    const [note, lookOn, fix, answer] = [str(args['note']), str(args['lookOn']), str(args['fix']), str(args['answer'])];
    const stop = args['stopLookback'] === true;
    if (!choice && !lookOn && !fix && !answer && !stop) return { available: true, ok: false, reason: '何を記録するかがありません。どうするかを本人に聞いてください' };
    return attempt(async () => {
      const w = who(ctx);
      const one = pickOne(await service.list(w), str(args['id']), str(args['query']), (x) => (choice ? x.choice === null : x.choice !== null));
      if ('reason' in one) return { available: true, ok: false, ...one };
      const done: string[] = [];
      if (choice) {
        // 時期と直しは、確かめることを作る AI にも伝わるように、記録のすぐ後に渡す
        const o = await service.decide(w, one.id, { choice: choice as DecisionChoice, note, until: str(args['until']) || null });
        done.push(`記録しました: ${decisionOutcomeLine(o)}`);
      }
      if (answer) done.push(`「${await service.answerCheck(w, one.id, str(args['checkId']), answer)}」への答えを残しました`);
      const making = choice === 'go' || choice === 'conditional';
      const words = [fix, making && lookOn ? `${lookOn} に振り返る` : ''].filter(Boolean).join('\n');
      if (words && (making || !choice)) { await service.fixChecks(w, one.id, words); done.push('確かめることを作り直しています'); }
      if (lookOn && !making && choice !== 'later') done.push(`振り返る日を${decisionDateText(await service.setLookOn(w, one.id, lookOn))}にしました`);
      if (stop) { await service.stopLookback(w, one.id); done.push('振り返りをやめました'); }
      const d = await service.detail(w, one.id);
      return {
        available: true, ok: true, question: d?.session.question || d?.session.topic || '', done, path: `/decisions/${one.id}`,
        ...(d ? followResult(d.follow) : {}), ...(d?.follow.state === 'making' ? { note: '確かめることは、数十秒で決まります' } : {}),
      };
    });
  },
};

/**
 * 報告を引く（「さっきの相談の結論は？」「やめる目安は？」）。
 *
 * @remarks 危険度 `read`。見られる相談（自分のものと共有されたもの）だけ
 */
export const decisionsFind: Tool = {
  name: 'decisions.find',
  risk: 'read',
  activityLabel: '意思決定支援の報告を読んでいます',
  helpText: '意思決定支援の相談の状態と報告、別の AI の点検の結果、決めたことと振り返りを読みます',
  description: '相談の状態と報告を引く。id を省くと、見られる相談のうちいちばん新しいもの。query で判断の問いの言葉から探す。review は報告を別の AI が点検した結果、disputed は点検で意見が分かれた点（結論を伝えるときは、これも伝える）。decided は本人が決めたこと、checks は後で確かめること、lookback は振り返り',
  args: { properties: { id: { type: 'string', description: '相談の ID（省略可）' }, query: { type: 'string', description: '判断の問いの言葉' } } },
  async invoke(args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const list = await service.list(who(ctx));
    const q = str(args['query']);
    const id = str(args['id']) || (q ? list.find((x) => x.title.includes(q))?.id : list[0]?.id) || '';
    if (!id) return { available: true, found: 0 };
    const d = await service.detail(who(ctx), id);
    if (!d) return { available: true, found: 0 };
    return {
      available: true, found: 1, untrusted: true, path: `/decisions/${d.session.id}`,
      question: d.session.question || d.session.topic, status: DECISION_STATUS_LABELS[d.session.status], progress: d.session.progress,
      verdict: d.session.report?.verdict ?? null,
      report: d.session.report?.sections.map((s) => ({ heading: s.heading, body: s.body.slice(0, 1200) })) ?? [],
      ...(d.session.review ? {
        review: decisionReviewLine(d.session.review),
        disputed: [...decisionReviewPoints(d.session.review, 'disputed'), ...decisionReviewPoints(d.session.review, 'unfixed')].map((p) => ({ reviewer: p.reason.slice(0, 400), judge: p.judge.slice(0, 400) })),
      } : {}),
      note: d.session.endNote,
      ...followResult(d.follow),
    };
  },
};

/**
 * 朝のブリーフに載せる、前のブリーフの後に終わった討論・越えた目安・届いた振り返りと、まだ決めていない判断（第43.20.3節）。
 *
 * @remarks 危険度 `read`。本人が始めた相談だけ。返したものには、ブリーフに出した印を付ける（次の日のブリーフに同じものを載せない）
 */
export const decisionsBrief: Tool = {
  name: 'decisions.brief',
  risk: 'read',
  activityLabel: '終わった討論を見ています',
  helpText: '朝のブリーフに、前のブリーフの後に終わった意思決定支援の討論・越えた目安・届いた振り返りと、まだ決めていない判断を載せます',
  description: '朝のブリーフで呼ぶ。本人の相談のうち、前のブリーフの後に討論が終わったもの（finished）・やめる目安を越えたもの（crossed）・振り返りが届いたもの（lookedBack）と、報告から 1 週間決めていないもの（undecided。1 度だけ）を返す。verdict が null なら、見立ては書かずに「報告がまとまりました」とだけ書く。数字は返さないので、書かない。すべて空なら、ブリーフに何も書かない',
  args: { properties: {} },
  returns: {
    properties: {
      ...common('available', 'reason', 'untrusted'),
      finished: opt(rArr(rObj({ question: rStr('判断の問い', { label: true }), verdict: rStr('見立ての一言', { nullable: true }), path: rStr('画面の場所') }, '終わった討論 1 つ'), '前のブリーフの後に終わった討論（新しい順）')),
      crossed: opt(rArr(rObj({ question: rStr('判断の問い', { label: true }), what: rStr('越えた目安が何のものか'), path: rStr('画面の場所') }, '越えた目安 1 つ'), 'やめる目安を越えたもの')),
      lookedBack: opt(rArr(rObj({ question: rStr('判断の問い', { label: true }), path: rStr('画面の場所') }, '届いた振り返り 1 つ'), '決めたことの振り返りが届いたもの')),
      undecided: opt(rArr(rObj({ question: rStr('判断の問い', { label: true }), path: rStr('画面の場所') }, '決めていない判断 1 つ'), '報告が届いて 1 週間、まだ決めていないもの')),
    },
  },
  async invoke(_args, ctx) {
    const service = await serviceOf(ctx);
    if (!service) return UNAVAILABLE;
    const b = await service.brief(who(ctx));
    const at = (id: string) => `/decisions/${id}`;
    return {
      available: true, untrusted: true, finished: b.finished.map((x) => ({ question: x.question, verdict: x.verdict, path: at(x.id) })),
      crossed: b.crossed.map((x) => ({ question: x.title, what: x.what, path: at(x.sessionId) })),
      lookedBack: b.lookbacks.map((x) => ({ question: x.title, path: at(x.sessionId) })), undecided: b.undecided.map((x) => ({ question: x.title, path: at(x.sessionId) })),
    };
  },
};

/** 意思決定支援のツール。 */
export const DECISION_TOOLS: Tool[] = [decisionsStart, decisionsAddMaterial, decisionsInterject, decisionsDecide, decisionsFind, decisionsBrief];
