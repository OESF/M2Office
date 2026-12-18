/**
 * @file 本人の「給与・勤怠」の API（仕様書 第30.25節・第30.6.1節・第30.7.1節。人事・給与の段 2）。
 *
 * 打刻・日の直し・今月の勤怠・有給の残りと申請・給与明細（段 4）。**本人の分だけ**を扱う（H-3）。
 * 利用者が台帳に結び付いていなければ（同じメールアドレスの在籍中の人なら自動で結び付く）404。人事・給与を切っている会社も 404。
 */

import { Hono } from 'hono';
import QRCode from 'qrcode';
import { jstDate, detectKind, MAX_FILE_BYTES, MIME, badgeCallName, type DayFix } from '@m2office/core';
import type { AttPunchKind, HrEmployee } from '@m2office/shared';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';

const KINDS: AttPunchKind[] = ['in', 'out', 'break_start', 'break_end'];

/**
 * 本人の「給与・勤怠」の API（`/v1/me/hr`）。
 *
 * @remarks テナント境界: 本人に結び付いた従業員だけを扱う（不変則 I-2・I-9）
 */
export function hrSelfRoute(deps: AppDeps) {
  const app = new Hono<AppEnv & { Variables: { employee: HrEmployee } }>();
  const att = deps.hr.attendance;

  app.use('*', async (c, next) => {
    const { tenant, user } = c.get('ctx');
    const employee = await att.selfEmployee(tenant.id, user.id);
    if (!employee) return c.json({ error: '人事の台帳にあなたが載っていないか、会社で人事・給与を使っていません' }, 404);
    c.set('employee', employee);
    await next();
  });

  /** 今の打刻の状態・期間の勤怠・有給の残り。`month`（YYYY-MM）で締めの期間を選ぶ。 */
  app.get('/', async (c) => {
    const { tenant } = c.get('ctx');
    const employee = c.get('employee');
    const period = await att.period(tenant.id, c.req.query('month'));
    const [state, { days, totals }, leave, settings, closed] = await Promise.all([
      att.state(tenant.id, employee.id), att.days(tenant.id, employee, period), att.balance(tenant.id, employee),
      att.settings(tenant.id), att.isClosed(tenant.id, period.end),
    ]);
    return c.json({
      employee: { id: employee.id, name: employee.name, hiredOn: employee.hiredOn },
      state, period, days, totals, today: jstDate(new Date()),
      leave: { remaining: leave.remaining, grants: leave.grants, obligation: leave.obligation, takes: leave.takes.filter((t) => t.status === 'taken').slice(-30) },
      halfDay: settings.leave.halfDay, closed: !!closed,
      // 共有の端末で、名前と番号で打刻できる会社か（第30.6.3節）
      pinAllowed: settings.terminal.pinAllowed,
      // 受付の端末で社員証を見せて打刻できる会社か・自分の社員証があるか・番号も要るか（第30.6.4節）
      badge: settings.enabled && settings.terminal.badgeAllowed
        ? { issued: !!(await deps.hr.badges.qrText(tenant.id, employee.id)), pin: settings.terminal.badgePin, callName: employee.callName ?? '', defaultCallName: badgeCallName({ name: employee.name }) } : null,
    });
  });

  /** 打刻する（出勤・休憩・休憩終わり・退勤）。 */
  app.post('/punch', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json<{ kind?: string; source?: string; terminal?: unknown }>().catch(() => ({} as { kind?: string; source?: string; terminal?: unknown }));
    if (!KINDS.includes(b.kind as AttPunchKind)) return c.json({ error: '打刻の種類が違います' }, 400);
    // 共有の端末の QR を読んで打つとき（第30.6.3節）。QR は 30 秒ごとに変わる
    if (b.terminal !== undefined) {
      const terminal = await deps.hr.terminals.verifyToken(tenant.id, b.terminal);
      if (!terminal) return c.json({ error: 'QR の期限が切れました。端末の QR を読み直してください' }, 410);
      const r = await att.punch(tenant.id, user.id, c.get('employee'), b.kind as AttPunchKind, 'terminal', terminal.id);
      return 'error' in r ? c.json(r, 409) : c.json({ ...r, terminal: { name: terminal.name } }, 201);
    }
    const r = await att.punch(tenant.id, user.id, c.get('employee'), b.kind as AttPunchKind, b.source === 'mobile' ? 'mobile' : 'screen');
    return 'error' in r ? c.json(r, 409) : c.json(r, 201);
  });

  /** 共有の端末の QR を読んだとき、端末の名前と今の打刻の状態（第30.6.3節）。 */
  app.get('/terminal', async (c) => {
    const { tenant } = c.get('ctx');
    const terminal = await deps.hr.terminals.verifyToken(tenant.id, c.req.query('t'));
    if (!terminal) return c.json({ error: 'QR の期限が切れました。端末の QR を読み直してください' }, 410);
    return c.json({ terminal: { name: terminal.name }, state: await att.state(tenant.id, c.get('employee').id) });
  });

  /** 自分の社員証の QR（SVG。人事区画の人が発行していなければ 404。第30.6.4節）。 */
  app.get('/badge.svg', async (c) => {
    const { tenant } = c.get('ctx');
    if (!(await deps.hr.badges.allowed(tenant.id))) return c.json({ error: '社員証の打刻は使っていません' }, 404);
    const text = await deps.hr.badges.qrText(tenant.id, c.get('employee').id);
    if (!text) return c.json({ error: '社員証はまだ発行されていません' }, 404);
    const svg = await QRCode.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
    return c.body(svg, 200, { 'content-type': 'image/svg+xml', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
  });

  /** 共有の端末で、名前と番号で打刻するときの番号を決める（4 桁。会社が許したときだけ使える）。 */
  app.put('/pin', async (c) => {
    const { tenant } = c.get('ctx');
    const b = await c.req.json<{ pin?: unknown }>().catch(() => ({} as { pin?: unknown }));
    const r = await deps.hr.terminals.setPin(tenant.id, c.get('employee').id, b.pin);
    return 'error' in r ? c.json(r, 400) : c.json(r);
  });

  /** 受付係に呼ばれる名前（呼び名・愛称）を決める。空にすると、名字に「さん」で呼ぶ（第30.6.4節、ADR-0174）。 */
  app.put('/call-name', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json<{ callName?: unknown }>().catch(() => ({} as { callName?: unknown }));
    const res = await deps.hr.service.update(tenant.id, user.id, c.get('employee').id, { callName: String(b.callName ?? '') });
    if ('error' in res) return c.json(res, 400);
    void deps.hr.badges.prepareName(tenant.id, res.employee).catch(() => undefined);
    return c.json({ callName: res.employee.callName ?? '' });
  });

  /** 1 日の打刻を直す（締めた期間は直せない）。 */
  app.put('/days/:date', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json<Partial<DayFix>>().catch(() => ({} as Partial<DayFix>));
    const r = await att.fixDay(tenant.id, user.id, c.get('employee'), c.req.param('date'), {
      in: String(b.in ?? ''), out: b.out ? String(b.out) : null, breaks: Array.isArray(b.breaks) ? b.breaks : [],
    }, false);
    return 'error' in r ? c.json(r, 400) : c.json(r);
  });

  /** 有給を取る（承認の段は挟まない。人事区画の人に知らせる）。 */
  app.post('/leave', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json<{ date?: string; days?: number }>().catch(() => ({} as { date?: string; days?: number }));
    const r = await att.requestLeave(tenant.id, user.id, c.get('employee'), String(b.date ?? ''), Number(b.days ?? 1), 'screen');
    return 'error' in r ? c.json(r, 400) : c.json(r, 201);
  });

  /** 有給の取得を取り消す（締めた期間は担当者だけ）。 */
  app.delete('/leave/:id', async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await att.cancelLeave(tenant.id, user.id, c.get('employee'), c.req.param('id'), false);
    return 'error' in r ? c.json(r, 400) : c.json(r);
  });

  // ---- 給与明細（段 4。第30.10.3節）。画面で受け取るには本人の同意が要る ----

  const payroll = deps.hr.payroll;

  /** 明細の一覧と同意（同意が無ければ明細は出さない）。 */
  app.get('/payslips', async (c) => {
    const { tenant } = c.get('ctx');
    return c.json(await payroll.mySlips(tenant.id, c.get('employee')));
  });

  /** 明細 1 つ（行と根拠）と、前の回からの差の説明。 */
  app.get('/payslips/:id', async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await payroll.mySlip(tenant.id, user.id, c.get('employee'), c.req.param('id'));
    return r ? c.json(r) : c.json({ error: '明細が見つかりません' }, 404);
  });

  /** 自分の明細の PDF（画面と同じく、同意があり確定した明細だけ。第30.10.3節）。 */
  app.get('/payslips/:id/pdf', async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await payroll.mySlipPdf(tenant.id, user.id, c.get('employee'), c.req.param('id'));
    if (!r) return c.json({ error: '明細が見つかりません' }, 404);
    c.header('Content-Type', 'application/pdf');
    c.header('Content-Disposition', `attachment; filename="${r.filename}"`);
    return c.body(r.bytes as unknown as ArrayBuffer);
  });

  /** 明細を画面で受け取ることに同意する・取り消す（本文 `{ consent: true | false }`）。 */
  app.put('/payslip-consent', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json<{ consent?: unknown }>().catch(() => ({} as { consent?: unknown }));
    if (typeof b.consent !== 'boolean') return c.json({ error: 'consent に true か false を指定してください' }, 400);
    return c.json({ consentAt: await payroll.setConsent(tenant.id, user.id, c.get('employee'), b.consent) });
  });

  // ---- シフト（Phase 2 段 5。第30.6.2節） ----

  /** 本人のシフト（公開した期間）と休みの希望。 */
  app.get('/shifts', async (c) => {
    const { tenant } = c.get('ctx');
    return c.json(await deps.hr.shifts.selfView(tenant.id, c.get('employee')));
  });

  /** 休みの希望を入れるか外す（`date`・`on`）。公開の前の、次の期間の日だけ。 */
  app.put('/shift-requests', async (c) => {
    const { tenant } = c.get('ctx');
    const b = await c.req.json<{ date?: string; on?: boolean }>().catch(() => ({} as { date?: string; on?: boolean }));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date))) return c.json({ error: '日を YYYY-MM-DD で入れてください' }, 400);
    const r = await deps.hr.shifts.setRequest(tenant.id, c.get('employee'), String(b.date), b.on !== false);
    return 'error' in r ? c.json(r, 400) : c.json(r);
  });

  // ---- 年末調整（Phase 2 段 2。第30.15.1節） ----

  const yea = deps.hr.yea;
  const yearOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n >= 2000 && n <= 2100 ? n : null; };

  /** 本人の年末調整（申告・対象か・直せるか・不備・結果）。 */
  app.get('/yea', async (c) => {
    const { tenant } = c.get('ctx');
    const year = yearOf(c.req.query('year'));
    return year ? c.json(await yea.selfView(tenant.id, c.get('employee'), year)) : c.json({ error: '年を入れてください' }, 400);
  });

  /** 申告を残す・出す（`year`・`data`・`submit`）。出したら人事区画の人に知らせる。 */
  app.put('/yea', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json<{ year?: unknown; data?: unknown; submit?: boolean }>().catch(() => ({} as { year?: unknown; data?: unknown; submit?: boolean }));
    const year = yearOf(b.year);
    if (!year) return c.json({ error: '年を入れてください' }, 400);
    const employee = c.get('employee');
    const r = await yea.save(tenant.id, user.id, employee, year, (b.data ?? {}) as never, { submit: !!b.submit, byStaff: false });
    if ('error' in r) return c.json(r, 400);
    if (b.submit) await yea.notifyStaff(tenant.id, user.id, `年末調整: ${employee.name}さんが申告を出しました`, `${year} 年分。「人事・給与」の「年末調整」で確かめてください`);
    return c.json(r);
  });

  /** 控除証明書か前の勤め先の源泉徴収票を読む（申告には入れない）。ファイルは残さない。 */
  app.post('/yea/certificate', async (c) => {
    const { tenant } = c.get('ctx');
    const form = await c.req.parseBody();
    const f = form['file'];
    if (!(f instanceof File)) return c.json({ error: '証明書の写真か PDF を選んでください' }, 400);
    if (f.size > MAX_FILE_BYTES) return c.json({ error: 'ファイルが大きすぎます（10 MB まで）' }, 413);
    const bytes = new Uint8Array(await f.arrayBuffer());
    const kind = detectKind(f.name || 'certificate.jpg', bytes);
    if (!kind || !['png', 'jpeg', 'webp', 'heic', 'pdf'].includes(kind)) return c.json({ error: '証明書の写真（PNG・JPEG・WebP）か PDF を選んでください' }, 400);
    return c.json(await yea.readCertificate(tenant.id, bytes, MIME[kind]));
  });

  /** 自分の源泉徴収票（確定した年末調整の結果。明細を画面で受け取る同意がある人）。 */
  app.get('/yea/withholding.pdf', async (c) => {
    const { tenant, user } = c.get('ctx');
    const year = yearOf(c.req.query('year'));
    const employee = c.get('employee');
    if (!year || !(await yea.selfResult(tenant.id, employee, year))) return c.json({ error: '源泉徴収票がまだありません' }, 404);
    const bytes = await yea.withholdingPdf(tenant.id, user.id, employee, year);
    if (!bytes) return c.json({ error: '源泉徴収票がまだありません' }, 404);
    c.header('Content-Type', 'application/pdf');
    c.header('Content-Disposition', `attachment; filename="withholding-${year}.pdf"`);
    return c.body(bytes as unknown as ArrayBuffer);
  });

  return app;
}
