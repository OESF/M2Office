/**
 * @file 受付の端末の API（仕様書 第56.4節・第56.6節・第56.7節）。登録の番号と QR・登録されたかの問い合わせ・設定・生きている知らせ・
 * QR と受付の番号での受付・タッチの呼び出し・返事の受け取り・社員証の QR での打刻（第56.27節）。
 *
 * **ログインを使わない。** 会社はアドレスで決まり、端末は端末の鍵（`Authorization: Bearer`）で名乗る（サイネージと同じ。第31.5.1節）。
 * 鍵は URL に載せない。端末の鍵でできるのは、その端末の受付に要ることだけ。予定の一覧・社内の人の一覧・記録は読めない（第56.4節）。
 * 受付を切った会社は 404。
 */

import { createHash } from 'node:crypto';
import { Hono, type Context } from 'hono';
import QRCode from 'qrcode';
import { AiLimitError, AiNotConfiguredError, AiPolicyBlockedError, type KioskDevice } from '@m2office/core';
import { RECEPTIONIST_IMAGE, RECEPTIONIST_PRESETS, receptionistOf, type ReceptionKioskState } from '@m2office/shared';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';
import { tenantOrigin } from '../tenant-origin.js';
import { clientAddress } from '../client-address.js';

/** 登録の番号を作れる回数（同じ接続元から 1 時間に）。 */
const PAIRING_PER_HOUR = 20;
const ID = /^[A-Za-z0-9_-]{1,80}$/;

type Env = AppEnv & { Variables: { device: KioskDevice } };

/**
 * 声の受付が使えるか（会社の推論の鍵と AI の方針。第56.11節）。使えなければ理由。
 *
 * @remarks 外部の AI に渡さない決まりの会社は、QR・受付の番号とタッチの呼び出しだけで受ける（Q-517）
 */
export async function kioskVoice(deps: AppDeps, tenantId: string): Promise<ReceptionKioskState['voice']> {
  if ((await deps.repo.getTenantSettings(tenantId)).reception.dailyVoiceLimit <= 0) return { available: false, reason: '声の受付は使わない設定です' };
  try {
    await deps.ai.voiceFor(tenantId);
    return { available: true };
  } catch (err) {
    return {
      available: false,
      reason: err instanceof AiNotConfiguredError || err instanceof AiPolicyBlockedError || err instanceof AiLimitError ? err.message : '声の受付を始められません',
    };
  }
}

/**
 * 受付係の服と背景の色（会社の見た目。第46章・第56.10節）。会社の見た目を作っていなければ null（端末の既定の色）。
 *
 * @remarks 端末から読まれるたびに会社の見た目を作らない（`current` は読むだけ）
 */
export async function kioskColors(deps: AppDeps, tenantId: string): Promise<ReceptionKioskState['colors']> {
  const design = await deps.companyDesign.current(tenantId).catch(() => null);
  if (!design) return null;
  const c = design.tokens.colors;
  return { primary: c.primary, onPrimary: c.onPrimary, background: c.background, surface: c.surface, text: c.text };
}

/**
 * 端末に出す会社のロゴ（会社情報のロゴ。画面の左上と同じ PNG・JPEG だけ。第56.10節）。無ければ null。
 */
export async function kioskLogo(deps: AppDeps, tenantId: string): Promise<KioskImage | null> {
  return imageFile(deps, tenantId, (await deps.repo.getTenantSettings(tenantId)).company.logoFileId);
}

/** 会社が用意した受付係の絵（第56.31.2節）。登録していなければ null。 */
export async function receptionImage(deps: AppDeps, tenantId: string): Promise<KioskImage | null> {
  return imageFile(deps, tenantId, (await deps.repo.getTenantSettings(tenantId)).reception.imageFileId ?? null);
}

/** 端末に出す画像のファイル。 */
export interface KioskImage {
  fileId: string;
  type: 'image/png' | 'image/jpeg';
}

/** 会社の設定にあるファイルが、出してよい画像（PNG・JPEG）ならそれを返す。 */
async function imageFile(deps: AppDeps, tenantId: string, id: string | null): Promise<KioskImage | null> {
  const meta = id ? await deps.repo.getFile(tenantId, id).catch(() => null) : null;
  if (!id || !meta || (meta.kind !== 'png' && meta.kind !== 'jpeg')) return null;
  return { fileId: id, type: meta.kind === 'png' ? 'image/png' : 'image/jpeg' };
}

/** 画像を返す（無ければ 404）。画面の権限で中身を働かせず、写しは本人の端末にだけ残す。 */
export async function sendImage(deps: AppDeps, tenantId: string, image: KioskImage | null, missing: string): Promise<Response> {
  const bytes = image ? await deps.files.get(tenantId, image.fileId) : null;
  if (!image || !bytes) return Response.json({ error: missing }, { status: 404 });
  return new Response(Buffer.from(bytes), {
    headers: { 'content-type': image.type, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'private, max-age=86400' },
  });
}

/** 画像を替えると変わる印（ファイルの ID は端末に渡さない）。 */
const markOf = (kind: string, image: KioskImage | null) => (image ? createHash('sha256').update(`${kind}\u0000${image.fileId}`).digest('base64url').slice(0, 16) : null);

/**
 * 受付の端末の API（`/v1/reception-kiosk`）。
 *
 * @remarks テナント境界: 会社はアドレスで決まり、端末の鍵はその会社の中でだけ引く（不変則 I-2）
 */
export function receptionKioskRoute(deps: AppDeps) {
  const app = new Hono<Env>();
  const { devices, kiosk } = deps.receptionKiosk;
  const pairingHits = new Map<string, number[]>();
  const bearer = (c: Context<Env>) => /^Bearer\s+(\S+)$/.exec(c.req.header('authorization') ?? '')?.[1] ?? null;

  // 登録の前の口（番号・QR・問い合わせ）は受付を入れた会社だけ。ほかの口は端末の鍵で名乗る
  app.use('*', async (c, next) => {
    const tenant = c.get('tenant');
    c.header('Cache-Control', 'no-store');
    if (!(await devices.enabled(tenant.id))) return c.json({ error: '受付を使っていません' }, 404);
    if (c.req.path.includes('/pairings')) return next();
    const device = await devices.byKey(tenant.id, bearer(c));
    if (!device) return c.json({ error: '端末の鍵が効きません' }, 401);
    c.set('device', device);
    await next();
  });

  /** 登録の番号を作る（本文: 登録の合言葉 `secret`）。 */
  app.post('/pairings', async (c) => {
    const who = clientAddress(c);
    const now = Date.now();
    const hits = (pairingHits.get(who) ?? []).filter((t) => now - t < 3_600_000);
    if (hits.length >= PAIRING_PER_HOUR) return c.json({ error: '登録の番号を作りすぎました。しばらく待ってからお試しください' }, 429);
    pairingHits.set(who, [...hits, now]);
    const b = await c.req.json<{ secret?: unknown }>().catch(() => ({} as { secret?: unknown }));
    const r = await devices.createPairing(c.get('tenant').id, b.secret);
    return 'error' in r ? c.json(r, 400) : c.json(r, 201);
  });

  /** 登録の QR（番号の入った、受付の設定のページの URL だけを描く）。 */
  app.get('/pairings/qr.svg', async (c) => {
    const code = c.req.query('code') ?? '';
    if (!/^\d{6}$/.test(code)) return c.json({ error: '番号が違います' }, 400);
    const url = `${tenantOrigin(c.req.header('origin'), c.req.header('host'))}/reception/settings?pair=${code}`;
    const svg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
    return c.body(svg, 200, { 'content-type': 'image/svg+xml', 'x-content-type-options': 'nosniff' });
  });

  /** 登録されたか（本文: 登録の合言葉 `secret`）。登録されていれば端末の鍵を 1 度だけ返す。 */
  app.post('/pairings/poll', async (c) => {
    const b = await c.req.json<{ secret?: unknown }>().catch(() => ({} as { secret?: unknown }));
    return c.json(await devices.pollPairing(c.get('tenant').id, b.secret));
  });

  /** 端末の設定（端末の名前・会社の名前・止まったときの案内・声の受付が使えるか）。 */
  app.get('/state', async (c) => {
    const tenant = c.get('tenant');
    const settings = await deps.repo.getTenantSettings(tenant.id);
    // 会社の絵を選んでいて、絵が読めるときだけ絵にする（消えていれば既定の人物）
    const image = settings.reception.persona === RECEPTIONIST_IMAGE.id ? await receptionImage(deps, tenant.id) : null;
    const state: ReceptionKioskState = {
      deviceName: c.get('device').name,
      role: await devices.effectiveRole(tenant.id, c.get('device')),
      // 受付は会社の顔なので、正式名称を先に出す（第56.10節）
      companyName: settings.company.legalName || settings.company.shortName || tenant.name,
      logo: markOf('kiosk-logo', await kioskLogo(deps, tenant.id)),
      fallback: settings.reception.guidance.fallback,
      extension: settings.reception.guidance.extension,
      language: settings.reception.language,
      farewell: settings.reception.farewell,
      voice: await kioskVoice(deps, tenant.id),
      persona: settings.reception.persona === RECEPTIONIST_IMAGE.id && !image ? RECEPTIONIST_PRESETS[0]!.id : receptionistOf(settings.reception.persona).id,
      image: markOf('kiosk-persona', image),
      colors: await kioskColors(deps, tenant.id),
    };
    // 出退勤に使う端末は 1 分ごとに読みに来る。その日の一声が無ければ裏で作り始める（第56.28節）
    if (state.role !== 'visitor') void deps.hr.badges.prepareDay(tenant.id).catch(() => undefined);
    return c.json(state);
  });

  /** 会社のロゴ（端末の画面の上に出す。無ければ 404。第56.10節）。 */
  app.get('/logo', async (c) => {
    const tenantId = c.get('tenant').id;
    return sendImage(deps, tenantId, await kioskLogo(deps, tenantId), 'ロゴはありません');
  });

  /** 会社が用意した受付係の絵（無ければ 404。第56.31.2節）。 */
  app.get('/persona-image', async (c) => {
    const tenantId = c.get('tenant').id;
    return sendImage(deps, tenantId, await receptionImage(deps, tenantId), '絵はありません');
  });

  /** 生きている知らせ（1 分ごと。本文は省ける: 3D を描けず、写真の人物に切り替えているわけ `drawing`。第56.26節）。 */
  app.post('/heartbeat', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { drawing?: unknown } | null;
    await devices.heartbeat(c.get('tenant').id, c.get('device'), body?.drawing);
    return c.json({ serverTime: new Date().toISOString() });
  });

  /** カメラが読んだ QR で受け付ける（本文: QR の中身 `text`、「お帰りの方」を押した後なら `leaving: true`）。お帰りとして受けたら `left: true`（第56.30.3節）。違う QR を試しすぎた端末は 10 分止める。 */
  app.post('/pass', async (c) => {
    if ((await devices.effectiveRole(c.get('tenant').id, c.get('device'))) === 'attendance') return c.json({ error: 'この端末は出退勤だけに使っています' }, 403);
    const b = await c.req.json<{ text?: unknown; leaving?: unknown }>().catch(() => ({} as { text?: unknown; leaving?: unknown }));
    const r = await kiosk.pass(c.get('tenant').id, c.get('device'), b.text, b.leaving === true);
    if ('error' in r) return c.json(r, r.locked ? 429 : 404);
    return 'left' in r ? c.json(r) : c.json(r, 201);
  });

  /**
   * 社員証の QR で打刻する（本文: QR の中身 `text`、会社が求めるときは 4 桁の番号 `pin`）。第56.27節・第30.6.4節。
   * 返すのは呼び名・打刻の種類と時刻・声の鍵だけ（勤怠や給与は返さない。H-3）。知らない社員証は、来訪の QR と同じく試しすぎに数える。
   */
  app.post('/badge', async (c) => {
    const tenantId = c.get('tenant').id;
    const device = c.get('device');
    if ((await devices.effectiveRole(tenantId, device)) === 'visitor') return c.json({ error: 'この端末は出退勤に使っていません' }, 403);
    const locked = devices.locked(device);
    if (locked) return c.json({ error: 'しばらく QR を使えません', locked }, 429);
    const b = await c.req.json<{ text?: unknown; pin?: unknown }>().catch(() => ({} as { text?: unknown; pin?: unknown }));
    const r = await deps.hr.badges.punchByBadge(tenantId, device, b.text, b.pin);
    if ('error' in r) {
      if (r.unknown && (await devices.failedPass(tenantId, device))) return c.json({ error: 'しばらく QR を使えません', locked: 'now' }, 429);
      return c.json({ error: r.error }, r.status as 404);
    }
    if (r.status !== 'pin') await devices.passOk(tenantId, device);
    return c.json(r, r.status === 'punched' ? 201 : 200);
  });

  /** 打ったばかりの打刻を取り消す（打った端末から、30 秒のうち）。 */
  app.post('/badge/cancel', async (c) => {
    const b = await c.req.json<{ punchId?: unknown }>().catch(() => ({} as { punchId?: unknown }));
    return (await deps.hr.badges.cancel(c.get('tenant').id, c.get('device').id, b.punchId))
      ? c.json({ ok: true }) : c.json({ error: '取り消せませんでした。担当者に伝えてください' }, 409);
  });

  /** 打刻のときに受付係が話す声（WAV）。 */
  app.get('/badge/voices/:key', async (c) => {
    const wav = await deps.hr.badges.voice(c.get('tenant').id, c.req.param('key'));
    if (!wav) return c.json({ error: '声がありません' }, 404);
    return c.body(Buffer.from(wav) as unknown as ArrayBuffer, 200, { 'content-type': 'audio/wav', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=86400' });
  });

  /** タッチの「担当者を呼ぶ」（代わりの人に知らせる）。 */
  app.post('/call', async (c) => {
    const r = await kiosk.call(c.get('tenant').id, c.get('device'));
    if ('error' in r) return c.json(r, 400);
    return c.json(r, 201);
  });

  /** この端末で受けた受付の、返事（来訪者に見せてよいことだけ）。 */
  app.get('/checkins/:id', async (c) => {
    const id = c.req.param('id');
    const r = ID.test(id) ? await kiosk.view(c.get('tenant').id, id, c.get('device')) : null;
    if (!r) return c.json({ error: '受付が見つかりません' }, 404);
    return c.json({ checkin: r });
  });

  return app;
}
