/**
 * @file 経費の精算のツール（仕様書 第57.3節・第57.10節）。秘書と、経費の付属の業務が使う。
 *
 * - 経費を下書きに入れる（話した内容・添付した領収書の写真）、運賃を調べる、自分の経費を並べる、出す
 * - **確定・差し戻し・精算済み・書き出しのツールは持たない。** 確定はお金の確定なので、人が画面で押す（第57.7節・第9.4.0節）
 *
 * 会社が経費の精算を切っているときと、利用範囲の外の人には「使えない」と返す（処理が呼ぶたびに確かめる）。
 * 領収書に書かれた言葉は社外の人の言葉なので、結果に `untrusted` を付ける（不変則 I-6）。
 */

import { EXPENSE_FARE_SOURCE_LABELS, EXPENSE_FLAG_LABELS, EXPENSE_STATUS_LABELS, type ExpenseItem, type ExpensePerson, type ExpenseReceipt, type ExpenseStatus } from '@m2office/shared';
import { loadFile } from '../files/service.js';
import type { Tool, ToolContext } from '../tools/registry.js';
import { common, opt, rArr, rNum, rObj, rStr } from '../tools/returns.js';
import { routeText } from './export.js';
import type { ExpenseService } from './service.js';

/** ツールに渡す経費の文脈。 */
export interface ExpenseToolContext {
  service: ExpenseService;
}

/** 経費の画面の場所（秘書の答えに添える）。 */
export const EXPENSES_PATH = '/expenses';

const UNAVAILABLE = { available: false, reason: '経費の精算は使えません（会社で切っているか、利用範囲の外です）' };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const who = (ctx: ToolContext) => ({ tenantId: ctx.tenantId, userId: ctx.userId });
const norm = (s: string) => s.replace(/[\s　]+/g, '').replace(/(さん|様|さま|くん|ちゃん)$/, '').toLowerCase();

/** 代わりに入れる相手の名前を、人に決める。省けば本人（`undefined`）。 */
async function personOf(ctx: ToolContext, name: string): Promise<{ person?: ExpensePerson } | { reason: string; candidates: { id: string; label: string }[] }> {
  const n = norm(name);
  if (!n || n === '自分' || n === '私') return {};
  const me = await ctx.repo.findUserById(ctx.tenantId, ctx.userId);
  if (me && norm(me.displayName) === n) return {};
  const people = (await ctx.expenses!.service.people(who(ctx))) ?? [];
  const exact = people.filter((p) => norm(p.name) === n);
  const hits = exact.length > 0 ? exact : people.filter((p) => norm(p.name).includes(n));
  if (hits.length === 1) return { person: hits[0]! };
  return hits.length === 0 ? { reason: `「${name}」が見つかりません`, candidates: [] }
    : { reason: `「${name}」に当たる人が何人かいます`, candidates: hits.slice(0, 10).map((p) => ({ id: p.id, label: p.name })) };
}

const itemOut = (i: ExpenseItem, labels: Map<string, string>) => ({
  id: i.id, date: i.date ?? '', person: i.person.name, category: labels.get(i.categoryId) ?? '', what: [routeText(i), i.payee].filter(Boolean).join(' '),
  amount: i.amount, source: EXPENSE_FARE_SOURCE_LABELS[i.amountSource], status: i.payMonth ? `${EXPENSE_STATUS_LABELS[i.status]}（${i.payMonth} の給与）` : EXPENSE_STATUS_LABELS[i.status], returnReason: i.returnReason,
  flags: [...i.flags.filter((f) => f !== 'rule' && f !== 'pass').map((f) => EXPENSE_FLAG_LABELS[f]), ...i.checks.map((c) => (c.source ? `${c.text}（${c.source}）` : c.text))],
});

const ITEM_OUT = rObj({
  id: rStr('経費の ID（expenses.submit に渡す）'),
  date: rStr('日付（無ければ空）'),
  person: rStr('立て替えた人'),
  category: rStr('費目'),
  what: rStr('区間・支払先', { label: true, external: true }),
  amount: rNum('額（円。分からなければ null）', { nullable: true }),
  source: rStr('額の出どころ（「目安（AI の調べ）」は確かな額ではない）'),
  status: rStr('状態'),
  returnReason: rStr('差し戻しの理由（無ければ空）'),
  flags: rArr(rStr('気になるところ'), '気になるところ'),
}, '経費 1 件');

async function labelsOf(ctx: ToolContext): Promise<Map<string, string>> {
  return new Map(((await ctx.expenses!.service.access(ctx.tenantId, ctx.userId))?.categories ?? []).map((c) => [c.id, c.label]));
}

/**
 * 経費を 1 件、下書きに入れる（第57.4節）。
 *
 * @remarks 危険度 `write-internal`。出さない（出すのは `expenses.submit`）
 */
export const expensesAdd: Tool = {
  name: 'expenses.add',
  risk: 'write-internal',
  activityLabel: '経費を入れています',
  helpText: '立て替えた経費（日付・費目・支払先・額、または電車やバスの区間）を下書きに入れます',
  description: '経費を 1 件、下書きに入れる。電車・バスは from と to（roundTrip は往復か）を渡し、依頼に額が無ければ amount を省く（運賃はこの道具が調べる。往復なら 2 倍にする）。車なら byCar を true にし、言われた片道の距離を distanceKm に渡す。'
    + '交通費のほかは payee（支払先）と amount（税込の額）。category は費目の名前（交通費・宿泊・会議・飲食・接待・消耗品・通信・送料など）。'
    + 'person は代わりに入れる相手の名前で、本人の経費なら省く。分からない額は渡さない（推測しない）',
  args: {
    properties: {
      date: { type: 'string', description: '日付（YYYY-MM-DD）' },
      category: { type: 'string', description: '費目の名前' },
      payee: { type: 'string', description: '支払先' },
      amount: { type: 'number', description: '額（税込の円）。言われていなければ省く' },
      note: { type: 'string', description: '摘要（用件など）' },
      attendees: { type: 'string', description: '相手と人数（飲食・接待のとき）' },
      from: { type: 'string', description: '起点の駅・停留所' },
      to: { type: 'string', description: '終点の駅・停留所' },
      via: { type: 'string', description: '経由（あれば）' },
      roundTrip: { type: 'boolean', description: '往復か' },
      byCar: { type: 'boolean', description: '車で行ったか（電車・バスなら省く）' },
      distanceKm: { type: 'number', description: '車の片道の距離（km）。言われていなければ省く' },
      person: { type: 'string', description: '立て替えた人の名前（本人なら省く）' },
    },
    required: ['date'],
  },
  returns: { properties: { ...common('available', 'reason', 'candidates', 'note', 'untrusted'), item: opt(ITEM_OUT), mapUrl: opt(rStr('区間を Google マップで開くリンク')), path: opt(rStr('経費の画面の場所')) } },
  async invoke(args, ctx) {
    const service = ctx.expenses?.service;
    const settings = await service?.access(ctx.tenantId, ctx.userId);
    if (!service || !settings) return UNAVAILABLE;
    const p = await personOf(ctx, str(args['person']));
    if ('reason' in p) return { available: false, ...p };
    const [from, to] = [str(args['from']), str(args['to'])];
    const route = !!from && !!to;
    const name = str(args['category']);
    const category = (route ? settings.categories.find((c) => c.kind === 'transport') : undefined)
      ?? settings.categories.find((c) => c.label === name) ?? settings.categories.find((c) => !!name && (c.label.includes(name) || name.includes(c.label)))
      ?? settings.categories.find((c) => c.kind === 'other') ?? settings.categories[0]!;
    const input: Record<string, unknown> = {
      date: args['date'], categoryId: category.id, payee: args['payee'], note: args['note'], attendees: args['attendees'], ...(p.person ? { person: p.person } : {}),
    };
    let note = '';
    let mapUrl = '';
    const given = typeof args['amount'] === 'number' ? args['amount'] : null;
    if (route) {
      const roundTrip = args['roundTrip'] === true;
      const car = args['byCar'] === true;
      const r = { from, to, via: str(args['via']), roundTrip, mode: car ? 'car' as const : 'transit' as const };
      mapUrl = service.mapUrl(r);
      if (car) {
        let km = typeof args['distanceKm'] === 'number' && args['distanceKm'] > 0 ? args['distanceKm'] : null;
        if (km === null) {
          const f = await service.fare(who(ctx), r);
          if ('error' in f) return { available: false, reason: f.error };
          km = f.distanceKm;
          note = km === null ? '片道の距離が分かりませんでした。距離を入れると額を計算します' : f.note;
        }
        input['route'] = { ...r, distanceKm: km };
        if (km !== null && given === null) input['amountSource'] = 'distance';
      } else if (given !== null) input['route'] = r;
      else {
        const f = await service.fare(who(ctx), { ...r, date: args['date'] });
        if ('error' in f) return { available: false, reason: f.error };
        input['route'] = { ...r, oneWay: f.oneWay };
        if (f.oneWay !== null) Object.assign(input, { amountSource: f.source, sourceNote: f.note });
        note = f.message || (f.source === 'ai' ? '運賃は AI が調べた目安です。正しいか確かめてください' : '');
      }
    }
    if (given !== null) input['amount'] = given;
    const r = await service.add(who(ctx), input);
    if ('error' in r) return { available: false, reason: r.error };
    return { available: true, untrusted: true, item: itemOut(r.item, await labelsOf(ctx)), ...(note ? { note } : {}), ...(mapUrl ? { mapUrl } : {}), path: EXPENSES_PATH };
  },
};

/**
 * 会話に添付した領収書の写真・PDF を保管し、読み取って下書きに入れる（第57.5節）。
 *
 * @remarks 危険度 `write-internal`。出さない
 */
export const expensesAddReceipt: Tool = {
  name: 'expenses.add_receipt',
  risk: 'write-internal',
  activityLabel: '領収書を読み取って経費に入れています',
  helpText: '領収書の写真や PDF を保管し、日付・支払先・額を読み取って経費の下書きに入れます',
  description: '添付の領収書・レシートの画像か PDF（fileId）を保管し、読み取って経費の下書きを 1 件作る。1 つのファイルごとに 1 回呼ぶ。person は代わりに入れる相手の名前（本人なら省く）。'
    + 'note は読めなかったところの知らせなので、そのまま伝える',
  args: { properties: { fileId: { type: 'string', description: '領収書の画像か PDF のファイル ID' }, person: { type: 'string', description: '立て替えた人の名前（本人なら省く）' } }, required: ['fileId'] },
  returns: { properties: { ...common('available', 'reason', 'candidates', 'note', 'untrusted'), item: opt(ITEM_OUT), path: opt(rStr('経費の画面の場所')) } },
  async invoke(args, ctx) {
    const service = ctx.expenses?.service;
    if (!service || !(await service.access(ctx.tenantId, ctx.userId))) return UNAVAILABLE;
    const p = await personOf(ctx, str(args['person']));
    if ('reason' in p) return { available: false, ...p };
    const f = await loadFile(ctx.repo, ctx.files, ctx.tenantId, str(args['fileId']), { id: ctx.userId, roles: [] });
    if (!f) return { available: false, reason: 'ファイルが見つかりません' };
    if (!['png', 'jpeg', 'webp', 'pdf'].includes(f.meta.kind)) return { available: false, reason: '領収書の画像（JPEG・PNG・WebP）か PDF ではありません' };
    const r = await service.addReceipt(who(ctx), { bytes: f.bytes, kind: f.meta.kind as ExpenseReceipt['kind'] }, p.person ? { person: p.person } : {});
    if ('error' in r) return { available: false, reason: r.error };
    return { available: true, untrusted: true, item: itemOut(r.item, await labelsOf(ctx)), ...(r.message ? { note: r.message } : {}), path: EXPENSES_PATH };
  },
};

/** 状態の言葉（ツールの引数）。 */
const STATUS_ARG: Record<string, ExpenseStatus[]> = {
  draft: ['draft'], submitted: ['submitted'], returned: ['returned'], confirmed: ['confirmed'], paid: ['paid'], open: ['draft', 'returned'],
};

/**
 * 自分の経費を並べる。経費の担当には、確かめ待ちの件数と合計も返す（第57.10節）。
 *
 * @remarks 危険度 `read`
 */
export const expensesList: Tool = {
  name: 'expenses.list',
  risk: 'read',
  activityLabel: '経費を調べています',
  helpText: '自分の経費（下書き・確認待ち・確定など）と合計を調べます',
  description: '依頼した本人の経費（代わりに入れたものを含む）を新しい順に返す。status は draft（下書き）・submitted（確認待ち）・returned（差し戻し）・confirmed（確定）・paid（精算済み）・open（まだ出していないもの）。'
    + 'total は並べた経費の合計で、自分で計算し直さない。本人が経費の担当なら、waiting に会社の確かめ待ちの件数と合計が付く',
  args: { properties: { status: { type: 'string', enum: Object.keys(STATUS_ARG), description: '状態（省けばすべて）' } } },
  returns: {
    properties: {
      ...common('available', 'reason', 'count', 'more', 'untrusted'),
      items: opt(rArr(ITEM_OUT, '経費（新しい順に 30 件まで）')), total: opt(rNum('並べた経費の合計（円）')),
      waiting: opt(rObj({ count: rNum('件数'), total: rNum('合計（円）') }, '会社の確かめ待ち（経費の担当だけ）')), path: opt(rStr('経費の画面の場所')),
    },
  },
  async invoke(args, ctx) {
    const service = ctx.expenses?.service;
    if (!service) return UNAVAILABLE;
    const statuses = STATUS_ARG[str(args['status'])];
    const r = await service.myItems(who(ctx), { ...(statuses ? { statuses } : {}), limit: 30 });
    if (!r) return UNAVAILABLE;
    const labels = await labelsOf(ctx);
    const waiting = await service.search(who(ctx), { statuses: ['submitted'], limit: 5000 });
    const sum = (list: ExpenseItem[]) => list.reduce((n, i) => n + (i.amount ?? 0), 0);
    return {
      available: true, untrusted: true, count: r.total, more: r.total > r.items.length, items: r.items.map((i) => itemOut(i, labels)), total: sum(r.items),
      ...(waiting ? { waiting: { count: waiting.total, total: sum(waiting.items) } } : {}), path: waiting && waiting.total > 0 ? `${EXPENSES_PATH}/review` : EXPENSES_PATH,
    };
  },
};

/**
 * 下書きと差し戻しの経費を出す（経費の担当の確かめ待ちにする）。社内の申請であり、お金は確定しない。
 *
 * @remarks 危険度 `write-internal`
 */
export const expensesSubmit: Tool = {
  name: 'expenses.submit',
  risk: 'write-internal',
  activityLabel: '経費を出しています',
  helpText: '下書きの経費を、経費の担当に出します',
  description: '下書き・差し戻しの経費を、経費の担当に出す。**依頼に「出して」「申請して」とあるときだけ呼ぶ。** ids は expenses.add・expenses.list で得た ID。'
    + '出せなかったもの（額が無いなど）は left に理由が返るので、そのまま伝える',
  args: { properties: { ids: { type: 'array', items: { type: 'string', description: '経費の ID' }, description: '出す経費の ID' } }, required: ['ids'] },
  returns: {
    properties: {
      ...common('available', 'reason'), submitted: opt(rNum('出した件数')),
      left: opt(rArr(rObj({ id: rStr('経費の ID'), reason: rStr('出せなかった理由') }, '出せなかった 1 件'), '出せなかったもの')), path: opt(rStr('経費の画面の場所')),
    },
  },
  async invoke(args, ctx) {
    if (!ctx.expenses) return UNAVAILABLE;
    const r = await ctx.expenses.service.submit(who(ctx), Array.isArray(args['ids']) ? args['ids'].map(String) : []);
    return 'error' in r ? { available: false, reason: r.error } : { available: true, ...r, path: EXPENSES_PATH };
  },
};

/** 経費の精算のツール。 */
export const EXPENSE_TOOLS: Tool[] = [expensesAdd, expensesAddReceipt, expensesList, expensesSubmit];
