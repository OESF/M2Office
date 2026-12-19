/**
 * @file 帳簿づけのツール（仕様書 第58.11節）。秘書と、帳簿の付属の業務が使う。
 *
 * - 数字を調べる・書類を入れる・現金の出し入れを入れる・経営の相談・「もしも」の計算・事情を覚える
 * - **締める・開け直す・年度を閉じる・書き出すツールは持たない。** 月の締めはお金の確定なので、人が画面で押す（第58.8節・第9.4.0節）
 *
 * 会社が帳簿づけを切っているとき・利用範囲の外の人・帳簿を見られない人には「使えない」と返す（処理が呼ぶたびに確かめる）。
 * 明細と書類の言葉は社外の人の言葉なので、結果に `untrusted` を付ける（不変則 I-6）。
 */

import { BK_DECIDED_LABELS, BK_SECTION_LABELS, bkEntryNumber, type BkEntry, type BkVoucher } from '@m2office/shared';
import { loadFile } from '../files/service.js';
import type { Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rNum, rObj, rStr } from '../tools/returns.js';
import type { BookkeepingService } from './service.js';

/** ツールに渡す帳簿づけの文脈。 */
export interface BookkeepingToolContext {
  service: BookkeepingService;
}

/** 帳簿の画面の場所（秘書の答えに添える）。 */
export const BOOKKEEPING_PATH = '/bookkeeping';

const UNAVAILABLE = { available: false, reason: '帳簿づけは使えません（会社で切っているか、帳簿を見られる人ではありません）' };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });
const norm = (s: string) => s.normalize('NFKC').replace(/\s/g, '').toLowerCase();

const ENTRY_OUT = rObj({
  number: rStr('仕訳の番号'), date: rStr('日付'), what: rStr('相手と摘要', { label: true, external: true }), account: rStr('科目'), amount: rNum('額（円）'), decided: rStr('決め方'), review: rStr('見てほしい理由（無ければ空）'),
}, '仕訳 1 件');

async function entryOut(ctx: ToolContext, list: BkEntry[]) {
  const o = await ctx.bookkeeping!.service.overview(who(ctx));
  const names = new Map('error' in o ? [] : o.accounts.map((a) => [a.id, a.name]));
  return list.map((e) => ({
    number: bkEntryNumber(e.no), date: e.date, what: [e.party, e.memo].filter(Boolean).join(' '), account: [...new Set(e.lines.map((l) => names.get(l.accountId) ?? ''))].filter(Boolean).join('／'),
    amount: e.lines.filter((l) => l.side === 'debit').reduce((n, l) => n + l.amount, 0), decided: BK_DECIDED_LABELS[e.decided], review: e.reviewedAt ? '' : e.reason,
  }));
}

/**
 * 帳簿の数字を調べる（第58.11節）。月ごとの売上・粗利・利益・現金、科目ごとの額、仕訳の一覧。
 *
 * @remarks 危険度 `read`。額と合計はプログラムが計算する。仕訳の一覧は経理の担当だけに返す
 */
export const bookkeepingNumbers: Tool = {
  name: 'bookkeeping.numbers',
  risk: 'read',
  activityLabel: '帳簿の数字を調べています',
  helpText: '帳簿の数字（月ごとの売上・利益・現金、科目ごとの額、仕訳）を調べます',
  description: '帳簿の数字を返す。months は年度の月ごとの売上・粗利・利益・月末の現金など（closed が false の月はまだ締めていない）。account（科目の名前。例: 通信費）を渡すと、その月までの科目の額が accounts に付く。'
    + 'search（相手や摘要の言葉）を渡すと、当たる仕訳が entries に付く（経理の担当だけ）。month は YYYY-MM で、省けば今月。**額は返ったものをそのまま使い、足したり割ったりしない**',
  args: { properties: {
    month: { type: 'string', description: '月（YYYY-MM）。省けば今月' }, from: { type: 'string', description: '科目の額を足し始める月（YYYY-MM）。省けば month と同じ' },
    account: { type: 'string', description: '科目の名前（科目ごとの額が要るとき）' }, search: { type: 'string', description: '相手や摘要の言葉（仕訳を探すとき）' },
  } },
  returns: { properties: {
    ...common('available', 'reason', 'untrusted'),
    months: opt(rArr(rObj({ month: rStr('月'), closed: { type: 'boolean', description: '締めたか' }, sales: rNum('売上高'), gross: rNum('粗利'), operating: rNum('営業の利益'), profit: rNum('利益（決算の前）'), cash: rNum('月末の現金と預金'), receivable: rNum('月末の売掛'), payable: rNum('月末の買掛と未払') }, '1 か月'), '年度の月ごとの数字')),
    accounts: opt(rArr(rObj({ name: rStr('科目'), section: rStr('区分'), amount: rNum('期間の額（円）'), balance: rNum('月末の残高（円）') }, '科目 1 つ'), '当たった科目')),
    entries: opt(rArr(ENTRY_OUT, '当たった仕訳（新しい順に 20 件まで）')), path: opt(rStr('帳簿の画面の場所')),
  } },
  async invoke(args, ctx) {
    const service = ctx.bookkeeping?.service;
    if (!service || !(await service.canView(who(ctx)))) return UNAVAILABLE;
    const now = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 7);
    const month = /^\d{4}-\d{2}$/.test(str(args['month'])) ? str(args['month']) : now;
    const r = await service.results(who(ctx), month);
    if ('error' in r) return { available: false, reason: r.error };
    const out: Record<string, unknown> = {
      available: true, untrusted: true, path: `${BOOKKEEPING_PATH}/books`,
      months: r.results.map(({ month: m, closed, sales, gross, operating, profit, cash, receivable, payable }) => ({ month: m, closed, sales, gross, operating, profit, cash, receivable, payable })),
    };
    const name = norm(str(args['account']));
    if (name) {
      const from = /^\d{4}-\d{2}$/.test(str(args['from'])) ? str(args['from']) : month;
      const t = await service.trial(who(ctx), from > month ? month : from, month);
      if (!('error' in t)) out['accounts'] = t.trial.rows.filter((x) => norm(x.name).includes(name) || name.includes(norm(x.name))).slice(0, 20).map((x) => ({ name: x.name, section: BK_SECTION_LABELS[x.section], amount: x.closing - x.opening, balance: x.closing }));
    }
    const q = str(args['search']);
    if (q) {
      const e = await service.entries(who(ctx), { q, limit: 20 });
      if (!('error' in e)) out['entries'] = await entryOut(ctx, e.entries);
    }
    return out;
  },
};

/**
 * 会話に添付した請求書・領収書を、帳簿に入れる（第58.5節）。経理の担当だけ。
 *
 * @remarks 危険度 `write-internal`。社内の記録で、締めるまで画面で直せる
 */
export const bookkeepingAddVoucher: Tool = {
  name: 'bookkeeping.add_voucher',
  risk: 'write-internal',
  activityLabel: '書類を読み取って帳簿に入れています',
  helpText: '受け取った請求書や領収書を保管し、読み取って帳簿に入れます（経理の担当だけ）',
  description: '会社が受け取った請求書・領収書の画像か PDF（fileId）を保管し、読み取って帳簿に入れる。1 つのファイルごとに 1 回呼ぶ。経理の担当だけが使える。**従業員が立て替えた領収書は、ここではなく経費に入れる。** note はそのまま伝える',
  args: { properties: { fileId: { type: 'string', description: '請求書か領収書のファイル ID' } }, required: ['fileId'] },
  returns: { properties: { ...common('available', 'reason', 'note', 'untrusted'), entry: opt(ENTRY_OUT), path: opt(rStr('帳簿の画面の場所')) } },
  async invoke(args, ctx) {
    const service = ctx.bookkeeping?.service;
    if (!service || !(await service.roles(who(ctx)))?.officer) return UNAVAILABLE;
    const f = await loadFile(ctx.repo, ctx.files, ctx.tenantId, str(args['fileId']), { id: ctx.userId, roles: [] });
    if (!f) return { available: false, reason: 'ファイルが見つかりません' };
    if (!['png', 'jpeg', 'webp', 'pdf'].includes(f.meta.kind)) return { available: false, reason: '書類の画像（JPEG・PNG・WebP）か PDF ではありません' };
    const r = await service.addVoucher(who(ctx), { bytes: f.bytes, kind: f.meta.kind as BkVoucher['kind'], name: f.meta.name });
    if ('error' in r) return { available: false, reason: r.error };
    return { available: true, untrusted: true, ...(r.entry ? { entry: (await entryOut(ctx, [r.entry]))[0] } : {}), ...(r.message ? { note: r.message } : {}), path: `${BOOKKEEPING_PATH}/review` };
  },
};

/**
 * 現金の出し入れを帳簿に入れる（第58.5節）。経理の担当だけ。
 *
 * @remarks 危険度 `write-internal`
 */
export const bookkeepingAddCash: Tool = {
  name: 'bookkeeping.add_cash',
  risk: 'write-internal',
  activityLabel: '現金の出し入れを帳簿に入れています',
  helpText: '現金の出し入れを帳簿に入れます（経理の担当だけ）',
  description: '現金で払った・受け取ったものを帳簿に 1 件入れる。経理の担当だけが使える。account は科目の名前で、当てはまるものが無ければ candidates から選び直す。額は税込で、言われていなければ推測せず聞き返す。銀行とカードの動きは明細から入るので、ここでは入れない',
  args: { properties: {
    date: { type: 'string', description: '日付（YYYY-MM-DD）' }, direction: { type: 'string', enum: ['out', 'in'], description: 'out は払った、in は受け取った' }, account: { type: 'string', description: '科目の名前（消耗品費・旅費交通費・売上高など）' },
    amount: { type: 'number', description: '額（税込の円）' }, party: { type: 'string', description: '相手' }, memo: { type: 'string', description: '用件' },
  }, required: ['date', 'direction', 'account', 'amount'] },
  returns: { properties: { ...common('available', 'reason', 'candidates'), entry: opt(ENTRY_OUT), path: opt(rStr('帳簿の画面の場所')) } },
  async invoke(args, ctx) {
    const service = ctx.bookkeeping?.service;
    if (!service || !(await service.roles(who(ctx)))?.officer) return UNAVAILABLE;
    const o = await service.overview(who(ctx));
    if ('error' in o) return { available: false, reason: o.error };
    const name = norm(str(args['account']));
    const list = o.accounts.filter((a) => a.active && !o.banks.some((b) => b.accountId === a.id));
    const a = list.find((x) => norm(x.name) === name) ?? (name.length >= 2 && list.filter((x) => norm(x.name).includes(name)).length === 1 ? list.find((x) => norm(x.name).includes(name)) : undefined);
    if (!a) return { available: false, reason: `「${str(args['account'])}」という科目が見つかりません`, candidates: list.map((x) => ({ id: x.id, label: x.name })) };
    const r = await service.addEntry(who(ctx), { date: args['date'], direction: args['direction'], accountId: a.id, amount: args['amount'], tax: a.tax, party: args['party'], memo: args['memo'] });
    return 'error' in r ? { available: false, reason: r.error } : { available: true, entry: (await entryOut(ctx, [r.entry]))[0], path: `${BOOKKEEPING_PATH}/books` };
  },
};

/**
 * 経営の相談に、帳簿の数字で答える（第58.8.1節）。
 *
 * @remarks 危険度 `read`。数字はプログラムが計算したものだけを使う。答えは提案で、選ぶのは経営者
 */
export const bookkeepingAdvise: Tool = {
  name: 'bookkeeping.advise',
  risk: 'read',
  activityLabel: '帳簿の数字から考えています',
  helpText: '帳簿の数字を読み、変わったこと・先のこと・打ち手の案を出します',
  description: '会社の数字の読みと、経営の相談への答えを返す。question（相談したいこと。「人を 1 人増やしたい」「利益が減ったのはなぜ」）を渡すと、それに答える。省くと、最後に締めた月の読みを返す。'
    + '**返った数字と試算をそのまま伝え、新しい数字を作らない。** questions は AI から経営者への質問なので、答えてもらったら bookkeeping.remember で覚える',
  args: { properties: { question: { type: 'string', description: '相談したいこと（省けば今月の読み）' } } },
  returns: { properties: {
    ...common('available', 'reason', 'untrusted'), month: opt(rStr('読んだ月')), closed: opt({ type: 'boolean', description: 'その月を締めてあるか（false なら数字は変わりうる）' }),
    changes: opt(rArr(rObj({ title: rStr('見出し'), body: rStr('中身') }, '読み取ったこと'), '変わったことと、先のこと')),
    actions: opt(rArr(rObj({ title: rStr('打ち手'), body: rStr('中身'), good: rStr('よいところ'), risk: rStr('気をつけること'), effect: rStr('効きそうな額の試算（計算できないものは空）'), check: rStr('うまくいったかの確かめ方') }, '打ち手の案'), '打ち手の案')),
    questions: opt(rArr(rStr('質問'), '経営者への質問')), taxQuestions: opt(rArr(rStr('質問'), '税理士に聞くこと')), path: opt(rStr('画面の場所')),
  } },
  async invoke(args, ctx) {
    const service = ctx.bookkeeping?.service;
    if (!service || !(await service.canView(who(ctx)))) return UNAVAILABLE;
    const q = str(args['question']);
    const r = q ? await service.consult(who(ctx), q) : await service.reading(who(ctx));
    if ('error' in r) return { available: false, reason: r.error };
    const a = r.advice;
    return {
      available: true, untrusted: true, month: a.month, closed: a.closed, changes: a.changes, actions: a.actions, questions: a.questions, taxQuestions: a.taxQuestions, path: `${BOOKKEEPING_PATH}/advice`,
    };
  },
};

/**
 * 「もしも」を計算する（第58.8.1節）。
 *
 * @remarks 危険度 `read`。条件の読み取りだけを AI が行い、計算はプログラムが行う
 */
export const bookkeepingWhatIf: Tool = {
  name: 'bookkeeping.what_if',
  risk: 'read',
  activityLabel: '「もしも」を計算しています',
  helpText: '「単価を上げたら」「人を増やしたら」の利益と現金を計算します',
  description: '単価・数・原価・固定費・設備の支払いが変わったときの、月の売上・費用・利益と、手元のお金を計算する。question に、頼まれた条件を言葉のまま渡す（「単価を 5% 上げて、客が 1 割減ったら」）。conditions（読み取った条件）と text（計算の答え）をそのまま伝える',
  args: { properties: { question: { type: 'string', description: '条件の言葉' } }, required: ['question'] },
  returns: { properties: { ...common('available', 'reason'), conditions: opt(rStr('読み取った条件')), text: opt(rStr('計算の答え')), month: opt(rStr('もとにした月')), path: opt(rStr('画面の場所')) } },
  async invoke(args, ctx) {
    const service = ctx.bookkeeping?.service;
    if (!service || !(await service.canView(who(ctx)))) return UNAVAILABLE;
    const r = await service.whatIf(who(ctx), { question: args['question'] });
    return 'error' in r ? { available: false, reason: r.error } : { available: true, conditions: r.conditions, text: r.text, month: r.month, path: `${BOOKKEEPING_PATH}/advice` };
  },
};

/**
 * 経営の相談のための、会社の事情を覚える。
 *
 * @remarks 危険度 `write-internal`
 */
export const bookkeepingRemember: Tool = {
  name: 'bookkeeping.remember',
  risk: 'write-internal',
  activityLabel: '会社の事情を覚えています',
  helpText: '「来年移転する」など、経営の相談で使う会社の事情を覚えます',
  description: '経営の相談で AI が尋ねたことへの答えや、数字の背景（「6 月は毎年、展示会の費用がかかる」）を、1 つの短い文で覚える。次の読みと相談で使う',
  args: { properties: { text: { type: 'string', description: '覚えること（1 文）' } }, required: ['text'] },
  returns: { properties: { ...common('available', 'reason'), saved: opt(rStr('覚えた文')) } },
  async invoke(args, ctx) {
    const service = ctx.bookkeeping?.service;
    if (!service) return UNAVAILABLE;
    const r = await service.addNote(who(ctx), args['text']);
    return 'error' in r ? { available: false, reason: r.error } : { available: true, saved: r.note.text };
  },
};

/** 帳簿づけのツール。 */
export const BOOKKEEPING_TOOLS: Tool[] = [bookkeepingNumbers, bookkeepingAddVoucher, bookkeepingAddCash, bookkeepingAdvise, bookkeepingWhatIf, bookkeepingRemember];
