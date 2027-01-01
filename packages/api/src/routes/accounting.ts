/**
 * @file 会計（内蔵の拡張）の API（仕様書 第58章）。口座と明細・受け取った書類・仕訳・点検と月の締め・決算・申告・帳簿・経営の相談・帳簿の書き出し・設定。
 *
 * - 見られるのは経理の担当と、担当が許した人だけ。だれが何をできるかは、処理（AccountingService）が口ごとに確かめる（第58.13節）
 * - **月の締め・開け直し・年度を閉じるのは、この画面の口からだけ**行える。秘書と業務のツールは持たない（第58.8節）。決算の仕訳も同じ（第58.18節）
 * - 銀行のログインの情報を受け取る口は持たない（第58.5節）
 */

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { BK_ACTION_LABELS, BK_LIMITS, bkMonthEnd, type BkOutlookDeals, type BkSource } from '@m2office/shared';
import { ACCOUNTING_LATE_MAIL, AI_NOT_CONFIGURED_MESSAGE, SOLE_LATE_MAIL, aiAvailable, enqueueJob } from '@m2office/core';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';
import { receiptKind, receiptLimit, receiptResponse } from './expenses.js';

const ID = /^[A-Za-z0-9-]{1,80}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const UNAVAILABLE = '会計は使えません（会社で切っているか、帳簿を見られる人ではありません）';
const PAGE = 100;
/** 権限が無くて断ったときの言葉。 */
const REFUSED = /だけができます|^帳簿を見られるのは|^確定申告の中身を見られるのは/;
const fileLimit = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => c.json({ error: `ファイルが大きすぎます（${Math.round(maxSize / 1024 / 1024)} MB まで）` }, 413) });
const nameOf = (v: string | undefined) => { try { return decodeURIComponent(v ?? '').slice(0, 200); } catch { return ''; } };
/** 前の年の申告書のファイル。画像でも PDF でもなければ、中身（e-Tax のデータか）は会計の処理が確かめる。 */
const priorFile = (bytes: Uint8Array) => { const kind = receiptKind(bytes); return { bytes, mimeType: !kind ? '' : kind === 'pdf' ? 'application/pdf' : `image/${kind}` }; };
/** 作ったファイルを返す。ファイルと一緒に伝えることは、見出しに入れる。 */
function fileOut(c: Context<AppEnv>, r: { error: string } | { name: string; mime: string; bytes: Uint8Array; notes: string[] }): Response {
  if ('error' in r) return c.json(r, REFUSED.test(r.error) ? 403 : 400);
  return new Response(Buffer.from(r.bytes), {
    headers: {
      'content-type': r.mime, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(r.name)}`,
      ...(r.notes.length > 0 ? { 'x-export-notes': encodeURIComponent(r.notes.join('\n')) } : {}),
    },
  });
}

/** 表計算のファイルの種類。Excel は ZIP の印で見分け、ほかは CSV として読む。 */
const sheetKind = (b: Uint8Array): 'csv' | 'xlsx' => (b[0] === 0x50 && b[1] === 0x4b ? 'xlsx' : 'csv');

/**
 * 会計の API（ログインの後）。
 *
 * @remarks 締め・開け直し・書き出し・設定は、処理が監査ログに残す
 */
export function accountingRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const service = deps.accounting;
  const who = (c: Context<AppEnv>) => {
    const { tenant, user } = c.get('ctx');
    return { tenantId: tenant.id, userId: user.id };
  };
  const body = (c: Context<AppEnv>) => c.req.json<Record<string, unknown>>().then((b) => (b && typeof b === 'object' ? b : {})).catch(() => ({} as Record<string, unknown>));
  const send = (c: Context<AppEnv>, r: object, ok: 200 | 201 = 200) => {
    if (!('error' in r)) return c.json(r, ok);
    const e = String(r.error);
    return c.json(r, e.endsWith('見つかりません') ? 404 : REFUSED.test(e) ? 403 : 400);
  };
  /** 見ている年度の、今月から先の商談の見込み。商談が無い・顧客管理を使えない・年度が過ぎているときは何も返さない。 */
  const dealsOf = async (w: { tenantId: string; userId: string }, o: { from: string; to: string }): Promise<{ deals?: BkOutlookDeals }> => {
    if (!(await deps.crm.access(w.tenantId, w.userId).catch(() => null))) return {};
    const f = await deps.crm.forecast(w).catch(() => null);
    const months = f?.forecast.months.filter((m) => m.month >= f.forecast.asOf.slice(0, 7) && m.month >= o.from && m.month <= o.to) ?? [];
    if (!f || !months.some((m) => m.forecast > 0 || m.all > 0)) return {};
    return { deals: { months: months.map((m) => ({ month: m.month, forecast: m.forecast, all: m.all })), partial: f.partial } };
  };
  const bytesOf = async (c: Context<AppEnv>) => new Uint8Array(await c.req.arrayBuffer());

  app.use('*', async (c, next) => {
    if (!(await service.roles(who(c)))) return c.json({ error: UNAVAILABLE }, 403);
    c.header('Cache-Control', 'no-store');
    await next();
  });

  /** 画面の初めに読むもの（できること・設定・科目・口座・次に締める月）。 */
  app.get('/', async (c) => send(c, await service.overview(who(c))));
  app.put('/settings', async (c) => send(c, await service.updateSettings(who(c), await body(c))));
  /** 給与の合計をつなぐ・外す（人事の担当だけ。本文 `{ linked, confirmed }`）。 */
  app.put('/payroll', async (c) => send(c, await service.setPayroll(who(c), await body(c))));
  app.post('/sync', async (c) => send(c, await service.refresh(who(c))));

  // ---- 科目・覚え・始めの残高 -------------------------------------------------------------------------

  app.put('/accounts', async (c) => send(c, await service.saveAccount(who(c), await body(c))));
  /** 科目の一覧か試算表を 1 つ読む（本文はファイルの中身。まだ何も変えない）。 */
  app.post('/accounts/read', fileLimit(BK_LIMITS.voucherBytes), async (c) => {
    const bytes = await bytesOf(c);
    return send(c, await service.accounts.read(who(c), { bytes, kind: receiptKind(bytes) ?? sheetKind(bytes) }));
  });
  app.post('/accounts/plan', async (c) => send(c, await service.accounts.plan(who(c), await body(c))));
  app.get('/accounts/import', async (c) => send(c, await service.accounts.undoable(who(c))));
  app.put('/accounts/import', async (c) => send(c, await service.accounts.apply(who(c), await body(c))));
  app.delete('/accounts/import', async (c) => send(c, await service.accounts.undo(who(c))));
  app.get('/rules', async (c) => c.json({ rules: await service.rules(who(c)) }));
  app.delete('/rules/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.deleteRule(who(c), c.req.param('id')) : { error: '覚えが見つかりません' }));
  app.get('/opening', async (c) => send(c, await service.opening(who(c))));
  app.put('/opening', async (c) => send(c, await service.saveOpening(who(c), (await body(c))['rows'])));
  /** 決算書か試算表から、始めの残高の案を読む（本文はファイルの中身）。 */
  app.post('/opening/read', fileLimit(BK_LIMITS.voucherBytes), async (c) => {
    const bytes = await bytesOf(c);
    return send(c, await service.readOpening(who(c), { bytes, kind: receiptKind(bytes) ?? sheetKind(bytes) }));
  });

  // ---- 口座と明細 ----------------------------------------------------------------------------------

  app.put('/banks', async (c) => send(c, await service.saveBank(who(c), await body(c))));
  /** 明細のファイル（CSV か Excel）を入れる（本文はファイルの中身。`name` にファイルの名前）。 */
  app.post('/banks/:id/statement', fileLimit(BK_LIMITS.fileBytes), async (c) => {
    if (!ID.test(c.req.param('id'))) return c.json({ error: '口座が見つかりません' }, 404);
    const bytes = await bytesOf(c);
    return send(c, await service.importStatement(who(c), c.req.param('id'), { bytes, kind: sheetKind(bytes), name: nameOf(c.req.query('name')) }), 201);
  });

  // ---- 仕訳 ----------------------------------------------------------------------------------------

  app.get('/entries', async (c) => {
    const q = (k: string) => c.req.query(k);
    const month = q('month') ?? '';
    return send(c, await service.entries(who(c), {
      ...(MONTH.test(month) ? { from: `${month}-01`, to: bkMonthEnd(month) } : {}), ...(q('q')?.trim() ? { q: q('q')!.trim().slice(0, 80) } : {}), ...(q('source') ? { source: q('source') as BkSource } : {}),
      ...(q('account') && ID.test(q('account')!) ? { accountId: q('account')! } : {}), ...(q('review') === '1' ? { toReview: { large: BK_LIMITS.large } } : {}),
      limit: PAGE, offset: Math.max(0, Math.round(Number(q('offset')) || 0)),
    }));
  });
  app.post('/entries', async (c) => send(c, await service.addEntry(who(c), await body(c)), 201));
  /** 言葉から伝票の下書きを作る（帳簿には入れない）。 */
  app.post('/entries/draft', async (c) => send(c, await service.draftSlip(who(c), (await body(c))['text'])));
  app.post('/entries/review', async (c) => { const ids = (await body(c))['ids']; return send(c, await service.review(who(c), (Array.isArray(ids) ? ids : []).map(String).filter((x) => ID.test(x)))); });
  app.get('/entries/:id', async (c) => {
    const r = ID.test(c.req.param('id')) ? await service.entry(who(c), c.req.param('id')) : { error: '仕訳が見つかりません' };
    return send(c, 'error' in r ? r : { ...r, events: r.events.map((e) => ({ label: BK_ACTION_LABELS[e.action] ?? e.action, by: e.by, at: e.at })) });
  });
  app.patch('/entries/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.update(who(c), c.req.param('id'), await body(c)) : { error: '仕訳が見つかりません' }));
  app.delete('/entries/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.voidEntry(who(c), c.req.param('id'), c.req.query('reason')) : { error: '仕訳が見つかりません' }));
  app.get('/open-items', async (c) => send(c, await service.openItems(who(c))));

  // ---- 受け取った請求書と領収書 -------------------------------------------------------------------------

  app.get('/vouchers', async (c) => c.json({ vouchers: await service.looseVouchers(who(c)) }));
  app.post('/vouchers', fileLimit(BK_LIMITS.voucherBytes), async (c) => {
    const bytes = await bytesOf(c);
    const kind = receiptKind(bytes);
    if (!kind) return c.json({ error: '画像（JPEG・PNG・WebP）か PDF を選んでください' }, 415);
    return send(c, await service.addVoucher(who(c), { bytes, kind, name: nameOf(c.req.query('name')) }), 201);
  });
  app.get('/vouchers/:id', async (c) => {
    const f = ID.test(c.req.param('id')) ? await service.voucherFile(who(c), c.req.param('id')) : null;
    return f ? receiptResponse(f) : c.json({ error: '書類が見つかりません' }, 404);
  });
  app.post('/vouchers/:id/entry', async (c) => send(c, ID.test(c.req.param('id')) ? await service.fillVoucher(who(c), c.req.param('id'), await body(c)) : { error: '書類が見つかりません' }));
  app.post('/vouchers/:id/attach', async (c) => {
    const entryId = String((await body(c))['entryId'] ?? '');
    return send(c, ID.test(c.req.param('id')) && ID.test(entryId) ? await service.attach(who(c), c.req.param('id'), entryId) : { error: '仕訳が見つかりません' });
  });

  // ---- 点検と締め -----------------------------------------------------------------------------------

  app.get('/checks', async (c) => send(c, await service.checks(who(c), c.req.query('month'))));
  app.post('/close', async (c) => send(c, await service.close(who(c), String((await body(c))['month'] ?? ''))));
  app.post('/reopen', async (c) => { const b = await body(c); return send(c, await service.reopen(who(c), String(b['month'] ?? ''), b['reason'])); });
  app.post('/lock', async (c) => { const b = await body(c); return send(c, await service.lockYear(who(c), String(b['month'] ?? ''), b['matched'] === true)); });

  // ---- お金の予定と、借入の返済（第58.31節） ---------------------------------------------------------

  /** 日ごとの手元のお金と、いちばん少ない日（`months` は 12 まで）。担当と、見ることを許された人。 */
  app.get('/cash', async (c) => send(c, await service.cash.view(who(c), c.req.query('months'), true)));
  /** 残さずに計算する（本文 `{ text }` か `{ plans, late }`）。 */
  app.post('/cash/try', async (c) => send(c, await service.cash.tryOut(who(c), await body(c), c.req.query('months'), true)));
  app.post('/cash/plans', async (c) => send(c, await service.cash.addPlan(who(c), await body(c)), 201));
  app.delete('/cash/plans/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.cash.dropPlan(who(c), c.req.param('id')) : { error: '予定が見つかりません' }));
  /** 知らせる境目（本文 `{ amount }`。`null` で元に戻す）。 */
  app.put('/cash/line', async (c) => send(c, await service.cash.setLine(who(c), (await body(c))['amount'] ?? null)));
  /** 返済の予定表の画像か PDF をそのまま送る。合わない予定表は入れず、読んだ結果とわけを返す。担当だけ。 */
  app.post('/loans', fileLimit(BK_LIMITS.voucherBytes), async (c) => {
    const bytes = await bytesOf(c);
    const kind = receiptKind(bytes);
    if (!kind) return c.json({ error: '画像（JPEG・PNG・WebP）か PDF を選んでください' }, 415);
    return send(c, await service.cash.addLoan(who(c), { bytes, kind, name: nameOf(c.req.query('name')) }), 201);
  });
  app.get('/loans/:id', async (c) => {
    const f = ID.test(c.req.param('id')) ? await service.cash.loanFile(who(c), c.req.param('id')) : null;
    return f ? receiptResponse(f) : c.json({ error: '書類が見つかりません' }, 404);
  });
  app.delete('/loans/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.cash.deleteLoan(who(c), c.req.param('id')) : { error: '借入が見つかりません' }));

  // ---- 相手ごと（遅れている入金・毎月の仕訳・内訳。第58.31.7節〜第58.31.9節）。担当だけ ----------------------

  app.get('/late', async (c) => send(c, await service.parties.lateView(who(c))));
  /** 入金をたずねるメールを書く業務を始める（本文 `{ key }`）。送るのは、宛先と文を承認した後。 */
  app.post('/late/mail', async (c) => {
    const { tenant, user } = c.get('ctx');
    const key = String((await body(c))['key'] ?? '').slice(0, 120);
    // 書けない相手（まだ確かめられない・宛先が無いなど）は、業務を始める前に伝える
    const r = await service.parties.mailContext(who(c), key);
    if ('error' in r) return send(c, r);
    const id = (await service.form(tenant.id)) === 'sole' ? SOLE_LATE_MAIL.id : ACCOUNTING_LATE_MAIL.id;
    const def = (await deps.tenantView(tenant.id)).resolve(id, ACCOUNTING_LATE_MAIL.version);
    if (!def) return c.json({ error: '「入金をたずねるメール」の業務が見つかりません' }, 404);
    if (!aiAvailable(await deps.ai.llmFor(tenant.id))) return c.json({ error: AI_NOT_CONFIGURED_MESSAGE }, 409);
    const { runId } = await enqueueJob(deps.repo, { tenantId: tenant.id, requestedBy: user.id, def, input: { party: r.mail.key }, origin: 'menu', actor: { type: 'user', id: user.id } });
    return c.json({ runId }, 201);
  });
  // ---- 部門と予算（第58.31.5節・第58.31.6節） ---------------------------------------------------------

  app.get('/units', async (c) => send(c, await service.units.list(who(c))));
  app.post('/units', async (c) => { const { name, departments, bankIds } = await body(c); return send(c, await service.units.save(who(c), { name, departments, bankIds }), 201); });
  app.put('/units/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.units.save(who(c), { ...(await body(c)), id: c.req.param('id') }) : { error: '部門が見つかりません' }));
  app.delete('/units/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.units.stop(who(c), c.req.param('id')) : { error: '部門が見つかりません' }));
  /** 部門ごとの損益。部門を使っていなければ `result` は `null`。 */
  app.get('/unit-result', async (c) => send(c, await service.units.result(who(c), c.req.query('from'), c.req.query('to'))));
  app.get('/unit-loose', async (c) => send(c, await service.units.loose(who(c), c.req.query('from'), c.req.query('to'))));
  app.delete('/unit-rules', async (c) => send(c, await service.units.forget(who(c), (c.req.query('key') ?? '').slice(0, 160))));
  app.put('/entries/:id/unit', async (c) => send(c, ID.test(c.req.param('id')) ? await service.units.mark(who(c), c.req.param('id'), await body(c)) : { error: '仕訳が見つかりません' }));

  // ---- 貸している物件（個人事業会計だけ。第61.22.5節）。担当だけ ----------------------------------------------

  app.get('/rentals', async (c) => send(c, await service.rentals.view(who(c), c.req.query('year'))));
  app.post('/rentals', async (c) => { const { id: _id, ...input } = await body(c); return send(c, await service.rentals.save(who(c), input), 201); });
  app.put('/rentals/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.rentals.save(who(c), { ...(await body(c)), id: c.req.param('id') }) : { error: '物件が見つかりません' }));
  app.delete('/rentals/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.rentals.remove(who(c), c.req.param('id')) : { error: '物件が見つかりません' }));
  /** 賃貸借契約書の画像か PDF をそのまま送る。読んで、物件と借りている人を入れる。書類は残さない。 */
  app.post('/rentals/contract', fileLimit(BK_LIMITS.voucherBytes), async (c) => {
    const bytes = await bytesOf(c);
    const kind = receiptKind(bytes);
    if (!kind) return c.json({ error: '画像（JPEG・PNG・WebP）か PDF を選んでください' }, 415);
    return send(c, await service.rentals.readContract(who(c), { bytes, mimeType: kind === 'pdf' ? 'application/pdf' : `image/${kind}` }), 201);
  });
  app.delete('/rental-rules', async (c) => send(c, await service.rentals.forget(who(c), (c.req.query('key') ?? '').slice(0, 160))));
  app.put('/entries/:id/rental', async (c) => send(c, ID.test(c.req.param('id')) ? await service.rentals.mark(who(c), c.req.param('id'), await body(c)) : { error: '仕訳が見つかりません' }));

  app.get('/budget', async (c) => send(c, await service.budget.show(who(c), c.req.query('year'), c.req.query('version'))));
  app.post('/budget/draft', async (c) => send(c, await service.budget.draft(who(c), (await body(c))['year'])));
  app.delete('/budget/draft', async (c) => send(c, await service.budget.drop(who(c), c.req.query('year'))));
  /** 言葉で直す（本文 `{ year, text }`）。 */
  app.post('/budget/say', async (c) => { const b = await body(c); return send(c, await service.budget.say(who(c), b['year'], b['text'])); });
  app.delete('/budget/changes/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.budget.undo(who(c), c.req.query('year'), c.req.param('id')) : { error: '直しが見つかりません' }));
  // 銀行に出す資料と、選んだ打ち手（第58.31.10節）。どこにも送らず、ファイルを返すだけ
  app.get('/bank-docs', async (c) => send(c, await service.bank.view(who(c))));
  app.put('/bank-docs', async (c) => send(c, await service.bank.save(who(c), await body(c))));
  app.post('/bank-docs/draft', async (c) => send(c, await service.bank.draft(who(c), { request: (await body(c))['request'] })));
  app.post('/bank-docs/file', async (c) => fileOut(c, await service.bank.file(who(c), (await body(c))['format'])));
  app.get('/moves', async (c) => send(c, await service.moves.list(who(c))));
  app.post('/moves', async (c) => { const b = await body(c); return send(c, await service.moves.choose(who(c), { title: b['title'], start: b['start'] })); });
  app.delete('/moves/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.moves.drop(who(c), { id: c.req.param('id') }) : { error: '選んだ打ち手が見つかりません' }));
  app.post('/budget/decide', async (c) => send(c, await service.budget.decide(who(c), (await body(c))['year'])));

  app.get('/repeats', async (c) => send(c, await service.parties.repeats(who(c))));
  app.post('/repeats', async (c) => send(c, await service.parties.addRepeat(who(c), await body(c)), 201));
  app.delete('/repeats/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.parties.stopRepeat(who(c), c.req.param('id')) : { error: '毎月の仕訳が見つかりません' }));
  /** 1 つの科目の内訳（`account` は科目の ID か `banks`）。 */
  app.get('/breakdown', async (c) => send(c, await service.parties.breakdown(who(c), (c.req.query('account') ?? '').slice(0, 80), c.req.query('from') ?? '', c.req.query('to') ?? '')));
  app.get('/party-names', async (c) => send(c, await service.parties.names(who(c))));
  /** 名前のまとめを足す（本文 `{ from, to }`）。 */
  app.put('/party-names', async (c) => send(c, await service.parties.mergeName(who(c), await body(c))));
  app.delete('/party-names', async (c) => send(c, await service.parties.unmergeName(who(c), (c.req.query('key') ?? '').slice(0, 120))));
  app.get('/opening-parts', async (c) => send(c, await service.parties.openingParts(who(c))));
  app.put('/opening-parts', async (c) => send(c, await service.parties.saveOpeningParts(who(c), (await body(c))['parts'])));
  /** ほかの会計ソフトの「補助科目の残高」の表を読む（本文はファイルの中身）。まだ入れない。 */
  app.post('/opening-parts/read', fileLimit(BK_LIMITS.voucherBytes), async (c) => {
    const bytes = await bytesOf(c);
    return send(c, await service.parties.readOpeningParts(who(c), { bytes, kind: sheetKind(bytes) }));
  });

  // ---- 年度の見込みと、特例の比べ（第58.21節） ------------------------------------------------------

  /**
   * 年度の見込み。顧客管理も使える人には、商談の見込みを月ごとに添える（税込。計算には入れない。仕様書 第60.18.9節）。
   * 見られない商談があれば、除いたことを `partial` で返す。
   */
  app.get('/outlook', async (c) => {
    const r = await service.outlook.view(who(c), c.req.query('year'));
    if ('error' in r) return send(c, r);
    return send(c, { ...r, ...(await dealsOf(who(c), r.outlook)) });
  });
  /** 予定・選んだ特例・質問への答えを残す（本文 `{ year, answers: { plans?, chosen?, facts? } }`）。帳簿は変えない。 */
  app.put('/outlook', async (c) => { const b = await body(c); return send(c, await service.outlook.save(who(c), b['year'], b['answers'])); });
  /** 言葉から、予定の案を作る（本文 `{ text }`）。残さない。 */
  app.post('/outlook/draft', async (c) => send(c, await service.outlook.draft(who(c), (await body(c))['text'])));

  // ---- 家事按分（個人事業。第61.7節） ---------------------------------------------------------------

  app.get('/shares', async (c) => send(c, await service.shares(who(c))));
  /** 按分を決める（本文 `{ accountId, party?, label, businessPct? | business と total, basis, fromYear? }`）。同じ科目・相手・年なら置き換える。 */
  app.put('/shares', async (c) => send(c, await service.setShare(who(c), await body(c))));
  app.delete('/shares/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.removeShare(who(c), c.req.param('id')) : { error: '按分が見つかりません' }));

  // ---- 個人事業の確かめと決算書（第61.7〜61.10節） --------------------------------------------------

  /** 確かめの一覧（按分の要りそうな支払い・按分の確かめ直し・源泉所得税・専従者給与）。 */
  app.get('/sole/checks', async (c) => send(c, await service.sole.checks(who(c), c.req.query('year'))));
  /** 青色申告決算書か収支内訳書（帳簿から毎回計算する）。 */
  app.get('/sole/statement', async (c) => send(c, await service.sole.statement(who(c), c.req.query('year'))));
  /** 年ごとの答えを残す（本文 `{ year, answers: { etax?, goodBooks?, notes? } }`）。 */
  app.put('/sole/statement', async (c) => { const b = await body(c); return send(c, await service.sole.answer(who(c), b['year'], b['answers'])); });
  /** 決算書の欄の値を書き出す（本文 `{ year, format }`。`format` は `csv`（既定）か `pdf`）。 */
  app.post('/sole/statement/file', async (c) => { const b = await body(c); const r = await service.sole.file(who(c), b['year'], b['format'] ?? 'csv'); return fileOut(c, 'error' in r ? r : { ...r, notes: [] }); });

  // ---- 個人事業主の所得税の確定申告（第61.11節・第61.13節）。中身を見られるのは事業主本人と、本人が許した人だけ --------------------

  app.get('/income', async (c) => send(c, await service.income.view(who(c), c.req.query('year'))));
  /** 答えを残す（本文 `{ year, answers }`）。 */
  app.put('/income', async (c) => { const b = await body(c); return send(c, await service.income.answer(who(c), b['year'], b['answers'])); });
  /** 税と保険料の見込みと、手の比べ（第61.22.6節）。 */
  app.get('/income/outlook', async (c) => send(c, await service.ownerOutlook.view(who(c), c.req.query('year'))));
  /** 業種・生活費・選んだ手・質問への答えを残す（本文 `{ year, answers }`）。 */
  app.put('/income/outlook', async (c) => { const b = await body(c); return send(c, await service.ownerOutlook.save(who(c), b['year'], b['answers'])); });
  /** 法人にしたときの、税・社会保険料・手元のお金の比べ（第61.22.8節）。前提は `PUT /income/outlook` の `answers.company` に残す。 */
  app.get('/income/outlook/company', async (c) => send(c, await service.ownerOutlook.company(who(c), c.req.query('year'))));
  /** 国民健康保険の納付通知書の写真か PDF を読む（`?year=`。本文はファイルの中身そのまま）。ファイルは残さない。 */
  app.post('/income/outlook/insurance', receiptLimit, async (c) => {
    const bytes = await bytesOf(c);
    const kind = receiptKind(bytes);
    return kind ? send(c, await service.ownerOutlook.readNotice(who(c), c.req.query('year'), { bytes, mimeType: kind === 'pdf' ? 'application/pdf' : `image/${kind}` })) : c.json({ error: '画像（JPEG・PNG・WebP）か PDF を選んでください' }, 415);
  });
  /** 事業主個人の所得税の質問（第61.22.7節。本文 `{ question, told: [{ label, text }] }`）。問いも答えも残さない。 */
  app.post('/income/question', async (c) => { const b = await body(c); return send(c, await service.tax.askPersonal(who(c), { question: b['question'], told: b['told'] })); });
  /** 源泉徴収票・支払調書・控除証明書の写真か PDF を読み、答えに入れる（`?year=`。本文はファイルの中身そのまま）。ファイルは残さない。 */
  app.post('/income/proofs', receiptLimit, async (c) => {
    const bytes = await bytesOf(c);
    const kind = receiptKind(bytes);
    return kind ? send(c, await service.income.readProof(who(c), c.req.query('year'), { bytes, mimeType: kind === 'pdf' ? 'application/pdf' : `image/${kind}` })) : c.json({ error: '画像（JPEG・PNG・WebP）か PDF を選んでください' }, 415);
  });
  /** 前の年の申告書と決算書（e-Tax のデータ・写真・PDF）を読み、空いている答えと帳簿に入れる（第61.22.4節）。 */
  app.post('/income/prior', receiptLimit, async (c) => send(c, await service.income.readPrior(who(c), c.req.query('year'), priorFile(await bytesOf(c)))));
  /** 入れたものを元に戻す（本文は、読み込んだときに返した控え）。 */
  app.post('/income/prior/undo', async (c) => send(c, await service.income.undoPrior(who(c), c.req.query('year'), await body(c))));
  /** 経理の担当が、前の年の決算書だけを帳簿に入れる。 */
  app.post('/prior', receiptLimit, async (c) => send(c, await service.prior.read(who(c), priorFile(await bytesOf(c)))));
  app.post('/prior/undo', async (c) => send(c, await service.prior.undo(who(c), await body(c))));
  app.put('/income/filer', async (c) => send(c, await service.income.saveFiler(who(c), await body(c))));
  /** 事業主を決める（本文 `{ userId }`）。 */
  app.put('/income/owner', async (c) => send(c, await service.income.setOwner(who(c), (await body(c))['userId'])));
  /** 区画を見せる人を決める（本文 `{ userIds }`。事業主本人だけ）。 */
  app.put('/income/allowed', async (c) => send(c, await service.income.allow(who(c), (await body(c))['userIds'])));
  /** 出した日を残す（本文 `{ year, on }`。`on` が `null` なら取り消す）。 */
  app.put('/income/filed', async (c) => { const b = await body(c); return send(c, await service.income.file(who(c), b['year'], b['on'] ?? null)); });
  /** 控えの PDF か CSV を作る（本文 `{ year, format }`）。 */
  app.post('/income/file', async (c) => { const b = await body(c); return fileOut(c, await service.income.download(who(c), b['year'], b['format'])); });

  // ---- 決算（第58.18節） ----------------------------------------------------------------------------

  app.get('/closing', async (c) => send(c, await service.closing.view(who(c), c.req.query('year'))));
  /** 会社の答えを残す（本文 `{ year, answers }`）。仕訳は入れない。 */
  app.put('/closing', async (c) => { const b = await body(c); return send(c, await service.closing.answer(who(c), b['year'], b['answers'])); });
  /** 項目を進める（本文 `{ year, kind, action }`。`post` は決算の仕訳を入れる）。 */
  app.post('/closing', async (c) => { const b = await body(c); return send(c, await service.closing.act(who(c), b['year'], b['kind'], b['action'])); });
  /** 固定資産の台帳に入れる・直す。 */
  app.put('/assets', async (c) => send(c, await service.closing.saveAsset(who(c), await body(c))));
  app.delete('/assets/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.closing.removeAsset(who(c), c.req.param('id')) : { error: '資産が見つかりません' }));
  /** 選べる処理と、その年度に費用になる額（本文 `{ year, asset }`）。 */
  app.post('/assets/options', async (c) => { const b = await body(c); return send(c, await service.closing.preview(who(c), b['year'], b['asset'])); });
  /** 資産の種類を AI に選ばせる（本文 `{ entryId, text }`）。 */
  app.post('/assets/kind', async (c) => send(c, await service.closing.guess(who(c), await body(c))));

  // ---- 届出と申告の期限（第58.23節） ---------------------------------------------------------------

  app.get('/deadlines', async (c) => send(c, await service.deadlines.view(who(c))));
  /** 出した・今年は出さない・取り消し・総会の日・前の年度の税額を残す（本文 `{ key, action, on?, value? }`）。M2Office は届出を出さない。 */
  app.put('/deadlines', async (c) => send(c, await service.deadlines.mark(who(c), await body(c))));
  /** 税の質問から知らせに入れたものを外す（本文 `{ key }`）。 */
  app.post('/deadlines/unwatch', async (c) => send(c, await service.deadlines.unwatch(who(c), (await body(c))['key'])));

  // ---- 申告（第58.19節） ----------------------------------------------------------------------------

  app.get('/return', async (c) => send(c, await service.returns.view(who(c), c.req.query('year'))));
  /** 会社の答えを残す（本文 `{ year, answers }`）。 */
  app.put('/return', async (c) => { const b = await body(c); return send(c, await service.returns.answer(who(c), b['year'], b['answers'])); });
  /** 申告書に書く会社の情報を変える（変える項目だけ）。 */
  app.put('/filer', async (c) => send(c, await service.returns.saveFiler(who(c), await body(c))));
  /** 出した日を残す（本文 `{ year, on }`。`on` が `null` なら取り消す）。 */
  app.post('/return/filed', async (c) => { const b = await body(c); return send(c, await service.returns.file(who(c), b['year'], b['on'] ?? null)); });
  /** 申告のファイルを作る（本文 `{ year, format }`）。M2Office はどこにも送らない。 */
  app.post('/return/file', async (c) => { const b = await body(c); return fileOut(c, await service.returns.download(who(c), b['year'], b['format'])); });

  // 法人税。形は消費税と同じ（会社の情報は `/filer` を共に使う）
  app.get('/return/corporate', async (c) => send(c, await service.corporate.view(who(c), c.req.query('year'))));
  app.put('/return/corporate', async (c) => { const b = await body(c); return send(c, await service.corporate.answer(who(c), b['year'], b['answers'])); });
  app.post('/return/corporate/filed', async (c) => { const b = await body(c); return send(c, await service.corporate.file(who(c), b['year'], b['on'] ?? null)); });
  /** 法人税の申告のファイルを作る（本文 `{ year, format }`。`csv` は決算書）。M2Office はどこにも送らない。 */
  app.post('/return/corporate/file', async (c) => { const b = await body(c); return fileOut(c, await service.corporate.download(who(c), b['year'], b['format'])); });

  // ---- 帳簿 ----------------------------------------------------------------------------------------

  app.get('/results', async (c) => send(c, await service.results(who(c), c.req.query('month'))));
  app.get('/trial', async (c) => send(c, await service.trial(who(c), c.req.query('from') ?? '', c.req.query('to') ?? '', c.req.query('adjusting') !== '0')));
  app.get('/statements', async (c) => send(c, await service.statements(who(c), c.req.query('from') ?? '', c.req.query('to') ?? '')));
  app.get('/ledger', async (c) => send(c, await service.ledger(who(c), c.req.query('account') ?? '', c.req.query('from') ?? '', c.req.query('to') ?? '')));

  // ---- 経営の相談 -----------------------------------------------------------------------------------

  app.get('/advice', async (c) => send(c, await service.reading(who(c), c.req.query('fresh') === '1')));
  app.post('/consult', async (c) => send(c, await service.question(who(c), await body(c))));
  // 税の質問への答え（第58.22節）。これまでの答えと、続きの答え・仕訳からの質問（経営の相談には回さない）
  app.get('/tax', async (c) => send(c, await service.tax.list(who(c))));
  app.post('/what-if', async (c) => send(c, await service.whatIf(who(c), await body(c))));
  app.get('/notes', async (c) => c.json({ notes: await service.notes(who(c)) }));
  app.post('/notes', async (c) => send(c, await service.addNote(who(c), (await body(c))['text']), 201));
  app.delete('/notes/:id', async (c) => send(c, ID.test(c.req.param('id')) ? await service.deleteNote(who(c), c.req.param('id')) : { ok: false }));

  /** 帳簿の書き出し（本文 `{ format, from, to }`）。操作の記録を残すので POST にする。 */
  app.post('/export', async (c) => fileOut(c, await service.exportFile(who(c), await body(c))));

  return app;
}
