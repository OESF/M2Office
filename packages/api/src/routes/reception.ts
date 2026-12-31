/**
 * @file AI の受付（内蔵の拡張）の API（仕様書 第56.16節・第56.30節）。来訪の予定・QR・来たことを知らせる・返事・来訪の記録と書き出し・
 * 来訪の数の振り返り・帰った時刻・設定・掲示の PDF。
 *
 * - 予定と記録は、本人が相手か入れた予定・記録だけ。受付の担当（管理者と代わりの人）は全員分（処理が絞る）
 * - 返事の画面（`/checkins/:id`）は、知らせを受けた人なら利用範囲の外でも開ける（処理が確かめる）
 * - QR の画像は会社の画面のアドレス（`/r/{印}`）を入れる。名前や日時は入れない（第56.6節）
 *
 * ログインの無い口（QR のアドレスをスマホで開いたページ）は {@link receptionInviteRoute}。
 */

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import QRCode from 'qrcode';
import { detectKind, receptionDayOf, renderReceptionNotice, saveFile, type CheckinInput, type CheckinQuery } from '@m2office/core';
import { RECEPTION_EXTENSION_ID, RECEPTION_LIMITS, type ReceptionPurpose } from '@m2office/shared';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';
import { tenantOrigin } from '../tenant-origin.js';
import { kioskLogo, kioskVoice, receptionImage, sendImage } from './reception-kiosk.js';
import { speakReceptionSample } from '../voice/reception-relay.js';
import { answerSample } from '../voice/sample.js';

const ID = /^[A-Za-z0-9_-]{1,80}$/;
/** 一度に読む予定の期間の長さ */
const RANGE_MAX_MS = 32 * 86_400_000;
/** 受付係の絵の大きさの上限（画面が長い辺を 1,200 画素に縮めてから送る。第56.31.2節） */
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const UNAVAILABLE = '受付は使えません（会社で切っているか、利用範囲の外です）';

/** QR の SVG（会社の画面の `/r/{印}`）。 */
async function qrSvg(url: string): Promise<string> {
  return QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
}

/**
 * 受付の API（ログインの後）。
 *
 * @remarks 監査ログは、設定の変更と記録の書き出しを処理（ReceptionService）が残す。来訪の予定と記録は利用者の業務のデータであり、一件ずつは残さない
 */
export function receptionRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const service = deps.reception;
  const who = (c: Context<AppEnv>) => {
    const { tenant, user } = c.get('ctx');
    return { tenantId: tenant.id, userId: user.id };
  };
  const body = (c: Context<AppEnv>) => c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  /** 記録の絞り込み（一覧と書き出しで同じ）。 */
  const checkinQuery = (c: Context<AppEnv>): CheckinQuery => {
    const iso = (v: string | undefined) => (v && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : undefined);
    return { q: c.req.query('q')?.slice(0, 100) || undefined, from: iso(c.req.query('from')), to: iso(c.req.query('to')), inside: c.req.query('inside') === '1' };
  };
  const origin = (c: Context<AppEnv>) => tenantOrigin(c.req.header('origin'), c.req.header('host'));

  // 返事の画面と返事の口は、知らせを受けた人なら開ける（処理が確かめる）。ほかの口は、受付を使える人だけ
  app.use('*', async (c, next) => {
    if (/^\/v1\/reception\/checkins\/[^/]+(\/respond|\/left)?$/.test(c.req.path) && c.req.method !== 'DELETE') return next();
    const { tenant, user } = c.get('ctx');
    if (!(await service.access(tenant.id, user.id))) return c.json({ error: UNAVAILABLE }, 403);
    await next();
  });

  /** 本人が受付の担当か・設定（担当だけ）・選べる社内の人。画面の初めに読む。 */
  app.get('/', async (c) => {
    const w = who(c);
    const desk = await service.isDesk(w.tenantId, w.userId);
    const { reception } = await deps.repo.getTenantSettings(w.tenantId);
    const settings = desk ? reception : null;
    const people = (await deps.repo.listUsers(w.tenantId)).filter((u) => u.status === 'active').map((u) => ({ id: u.id, name: u.displayName }));
    const fallback = (await service.deskUsers(w.tenantId)).map((u) => ({ id: u.id, name: u.displayName }));
    return c.json({ desk, settings, farewell: reception.farewell, people, fallback, me: w.userId, extensionId: RECEPTION_EXTENSION_ID });
  });

  /** 期間の来訪の予定（`from`・`to` は ISO。既定は今日）。 */
  app.get('/visits', async (c) => {
    const from = c.req.query('from');
    const to = c.req.query('to');
    let range: { from: string; to: string } | undefined;
    if (from || to) {
      const f = Date.parse(from ?? '');
      const t = Date.parse(to ?? '');
      if (!Number.isFinite(f) || !Number.isFinite(t) || t <= f || t - f > RANGE_MAX_MS) return c.json({ error: '期間が正しくありません' }, 400);
      range = { from: new Date(f).toISOString(), to: new Date(t).toISOString() };
    }
    const visits = await service.visits(who(c), range);
    if (!visits) return c.json({ error: UNAVAILABLE }, 403);
    return c.json({ visits });
  });

  /** 予定を入れる（相手を言わなければ本人）。 */
  app.post('/visits', async (c) => {
    const r = await service.addVisit(who(c), await body(c), 'screen');
    if ('error' in r) return c.json(r, 400);
    return c.json(r, 201);
  });

  /** 予定を直す。 */
  app.patch('/visits/:id', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return c.json({ error: '来訪の予定が見つかりません' }, 404);
    const r = await service.updateVisit(who(c), id, await body(c));
    if ('error' in r) return c.json(r, r.error === '来訪の予定が見つかりません' ? 404 : 400);
    return c.json(r);
  });

  /** 予定を消す（来ていた記録は残る）。 */
  app.delete('/visits/:id', async (c) => {
    const id = c.req.param('id');
    const problem = ID.test(id) ? await service.removeVisit(who(c), id) : '来訪の予定が見つかりません';
    if (problem) return c.json({ error: problem }, 404);
    return c.json({ ok: true });
  });

  /** 予定の QR のアドレスと受付の番号（招待のメールに添える・画面で見せる）。 */
  app.get('/visits/:id/invite', async (c) => {
    const id = c.req.param('id');
    const r = ID.test(id) ? await service.invite(who(c), id) : null;
    if (!r) return c.json({ error: '来訪の予定が見つかりません' }, 404);
    c.header('Cache-Control', 'no-store');
    return c.json({ visit: r.visit, url: await service.inviteLink(who(c).tenantId, r.token, origin(c)), code: r.visit.code });
  });

  /** 予定の QR の画像（SVG）。 */
  app.get('/visits/:id/qr.svg', async (c) => {
    const id = c.req.param('id');
    const r = ID.test(id) ? await service.invite(who(c), id) : null;
    if (!r) return c.json({ error: '来訪の予定が見つかりません' }, 404);
    const svg = await qrSvg(await service.inviteLink(who(c).tenantId, r.token, origin(c)));
    return c.body(svg, 200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  });

  /**
   * 来たことを知らせる（受付の担当や、来訪者に気づいた人が画面から。第56.7節）。
   * 予定なら `visitId`、約束の無い来訪なら来訪者と会いたい人（`hostUserIds`。分からなければ空で代わりの人へ）。
   */
  app.post('/checkins', async (c) => {
    const b = await body(c);
    const purposes: ReceptionPurpose[] = ['appointment', 'noAppointment', 'delivery', 'other'];
    const input: CheckinInput = {
      via: 'staff', actorUserId: who(c).userId,
      ...(typeof b['visitId'] === 'string' && ID.test(b['visitId']) ? { visitId: b['visitId'] } : {}),
      ...(typeof b['code'] === 'string' ? { code: b['code'].trim() } : {}),
      visitorCompany: typeof b['visitorCompany'] === 'string' ? b['visitorCompany'] : '',
      visitorName: typeof b['visitorName'] === 'string' ? b['visitorName'] : '',
      partySize: Number(b['partySize']) || undefined,
      hostUserIds: Array.isArray(b['hostUserIds']) ? b['hostUserIds'].map(String) : [],
      purpose: purposes.find((p) => p === b['purpose']) ?? 'noAppointment',
      summary: typeof b['summary'] === 'string' ? b['summary'] : '',
    };
    if (!input.visitId && !input.code && !input.visitorCompany && !input.visitorName) return c.json({ error: '来訪者の会社か名前を入れてください' }, 400);
    const r = await service.checkIn(who(c).tenantId, input);
    if ('error' in r) return c.json(r, 400);
    return c.json(r, 201);
  });

  /** 来訪の記録（新しい順）。`q` は会社・名前・用件、`from`・`to` は ISO、`inside=1` はいま社内にいるお客様だけ。 */
  app.get('/checkins', async (c) => {
    const r = await service.checkins(who(c), {
      ...checkinQuery(c),
      limit: Math.max(1, Math.min(200, Number(c.req.query('limit')) || 50)),
      offset: Math.max(0, Number(c.req.query('offset')) || 0),
    });
    if (!r) return c.json({ error: UNAVAILABLE }, 403);
    // 一覧には聞き取った文を載せない（1 件の記録で見る）
    return c.json({ ...r, checkins: r.checkins.map((x) => ({ ...x, transcript: null })) });
  });

  /** 来訪の記録を CSV で書き出す（BOM 付きの UTF-8。絞り込みは一覧と同じ。第56.30.1節）。 */
  app.get('/checkins/export.csv', async (c) => {
    const r = await service.exportCheckins(who(c), checkinQuery(c));
    if (!r) return c.json({ error: UNAVAILABLE }, 403);
    if ('error' in r) return c.json(r, 400);
    return new Response(Buffer.from(r.csv), {
      headers: {
        'content-type': 'text/csv; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`来訪の記録-${receptionDayOf(new Date())}.csv`)}`,
      },
    });
  });

  /** 来訪の数の振り返り（`month` は YYYY-MM。無ければいちばん新しい月。第56.30.2節）。 */
  app.get('/summary', async (c) => {
    const month = c.req.query('month') ?? '';
    const r = await service.summary(who(c), /^\d{4}-\d{2}$/.test(month) ? month : undefined);
    return r ? c.json({ summary: r }) : c.json({ error: UNAVAILABLE }, 403);
  });

  /** 受付に貼る掲示の PDF（受付の担当だけ。第56.30.6節）。 */
  app.get('/notice.pdf', async (c) => {
    const w = who(c);
    if (!(await service.isDesk(w.tenantId, w.userId))) return c.json({ error: '掲示を作れるのは、管理者と受付の担当だけです' }, 403);
    const { company, reception } = await deps.repo.getTenantSettings(w.tenantId);
    const [logo, voice] = await Promise.all([kioskLogo(deps, w.tenantId), kioskVoice(deps, w.tenantId)]);
    const bytes = logo ? await deps.files.get(w.tenantId, logo.fileId).catch(() => null) : null;
    const pdf = await renderReceptionNotice({
      company: company.legalName || company.shortName || c.get('ctx').tenant.name, phone: company.phone,
      logo: logo && bytes ? { bytes: new Uint8Array(bytes), type: logo.type } : null,
      voice: voice.available, retentionDays: reception.retentionDays, extension: reception.guidance.extension,
    });
    return new Response(Buffer.from(pdf), {
      headers: {
        'content-type': 'application/pdf', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent('受付の掲示.pdf')}`,
      },
    });
  });

  /** お客様が帰った時刻を残す・取り消す（本文: `left`。今日来た記録だけ。第56.30.3節）。 */
  app.put('/checkins/:id/left', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return c.json({ error: '来訪の記録が見つかりません' }, 404);
    const r = await service.setLeft(who(c), id, (await body(c))['left'] !== false);
    if ('error' in r) return c.json(r, r.error === '来訪の記録が見つかりません' ? 404 : 409);
    return c.json(r);
  });

  /** 1 件の記録（返事の画面）。`farewell` は、帰った時刻を残す会社か。 */
  app.get('/checkins/:id', async (c) => {
    const id = c.req.param('id');
    const r = ID.test(id) ? await service.checkin(who(c), id) : null;
    if (!r) return c.json({ error: '来訪の記録が見つかりません' }, 404);
    return c.json({ checkin: r, farewell: (await deps.repo.getTenantSettings(who(c).tenantId)).reception.farewell });
  });

  /** 返事（すぐ行く・待ってもらう・会議室へ・代わりの人・会えない）。 */
  app.post('/checkins/:id/respond', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return c.json({ error: '来訪の記録が見つかりません' }, 404);
    const r = await service.respond(who(c), id, await body(c));
    if ('error' in r) return c.json(r, r.error === '来訪の記録が見つかりません' ? 404 : 400);
    return c.json(r);
  });

  /** 代わりの人・案内・記録を残す日数（管理者と受付の担当）。 */
  app.put('/settings', async (c) => {
    const b = await body(c);
    const r = await service.updateSettings(who(c), {
      fallbackUserIds: b['fallbackUserIds'], guidance: b['guidance'], retentionDays: b['retentionDays'],
      voice: b['voice'], speakingStyle: b['speakingStyle'], dailyVoiceLimit: b['dailyVoiceLimit'], persona: b['persona'],
      language: b['language'], farewell: b['farewell'],
    });
    if ('error' in r) return c.json(r, r.error.includes('だけです') ? 403 : 400);
    return c.json(r);
  });

  /** 会社が用意した受付係の絵（設定の画面の見本。第56.31.2節）。 */
  app.get('/image', async (c) => {
    const { tenantId } = who(c);
    return sendImage(deps, tenantId, await receptionImage(deps, tenantId), '絵はありません');
  });

  /** 使わなくなった絵を消す（消せなくても、秘書に渡したファイルの見回りが後で消す）。 */
  const dropImage = async (tenantId: string, fileId: string | null) => {
    if (!fileId) return;
    await deps.repo.deleteFile(tenantId, fileId).then(() => deps.files.remove(tenantId, fileId)).catch(() => undefined);
  };

  /**
   * 会社が用意した絵を受付係にする（管理者と受付の担当。第56.31.2節）。本文は PNG か JPEG の中身。
   *
   * @remarks `confirmed=1`（絵の権利と、写っている人の同意を確かめた印）が無ければ受け取らない
   */
  app.put('/image', bodyLimit({ maxSize: IMAGE_MAX_BYTES, onError: (c) => c.json({ error: '絵が大きすぎます' }, 413) }), async (c) => {
    const w = who(c);
    if (!(await service.isDesk(w.tenantId, w.userId))) return c.json({ error: '受付の設定を変えられるのは、管理者と受付の担当だけです' }, 403);
    if (c.req.query('confirmed') !== '1') return c.json({ error: '絵を使う権利と、写っている人の同意を確かめてください' }, 400);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const kind = detectKind('image.png', bytes) ?? detectKind('image.jpg', bytes);
    if (kind !== 'png' && kind !== 'jpeg') return c.json({ error: 'PNG か JPEG の絵を選んでください' }, 415);
    const file = await saveFile(deps.repo, deps.files, {
      tenantId: w.tenantId, ownerUserId: w.userId, name: `受付係の絵.${kind === 'png' ? 'png' : 'jpg'}`, kind, bytes, origin: 'upload', runId: null,
    });
    const r = await service.setImage(w, file.id);
    if ('error' in r) {
      await dropImage(w.tenantId, file.id);
      return c.json(r, 403);
    }
    await dropImage(w.tenantId, r.previous);
    return c.json({ settings: r.settings });
  });

  /** 会社が用意した絵をやめる（管理者と受付の担当）。受付係に選んでいれば、既定の人物に戻る。 */
  app.delete('/image', async (c) => {
    const w = who(c);
    const r = await service.setImage(w, null);
    if ('error' in r) return c.json(r, 403);
    await dropImage(w.tenantId, r.previous);
    return c.json({ settings: r.settings });
  });

  /**
   * 受付係の声を試す（第56.10節。管理者と受付の担当）。本文の声・話し方・人物（保存の前でもよい）で、迎えの言葉を話させる。
   *
   * @remarks 設定は保存しない。声は鳴らすために返すだけで、残さない
   */
  app.post('/voice-test', async (c) => {
    const w = who(c);
    if (!(await service.isDesk(w.tenantId, w.userId))) return c.json({ error: '受付係の声を試せるのは、管理者と受付の担当だけです' }, 403);
    const b = await body(c);
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const r = await answerSample(deps, w, async (provider) => {
      const { company } = await deps.repo.getTenantSettings(w.tenantId);
      return speakReceptionSample(provider, {
        company: company.shortName || company.legalName || '会社',
        voice: text(b['voice']), persona: text(b['persona']), style: text(b['speakingStyle']).slice(0, RECEPTION_LIMITS.styleChars),
      });
    });
    return c.json(r.body, r.status);
  });

  // ---- 受付の端末（第56.4節。管理者と受付の担当） ----

  /** 端末の一覧（名前・接続中か）。 */
  app.get('/devices', async (c) => {
    const list = await deps.receptionKiosk.devices.list(who(c));
    if (!list) return c.json({ error: '端末を見られるのは、管理者と受付の担当だけです' }, 403);
    // 人事が社員証の打刻を許していれば、端末を出退勤にも使える（第56.27節）
    return c.json({ devices: list, badgeAllowed: await deps.receptionKiosk.devices.badgeAllowed(c.get('ctx').tenant.id) });
  });

  /** 端末で開く受付のページ（`/reception/kiosk`）の QR（SVG）。端末のカメラで読めば、アドレスを打たずに開ける。 */
  app.get('/devices/kiosk-qr.svg', async (c) => {
    if (!(await deps.receptionKiosk.devices.list(who(c)))) return c.json({ error: '端末を見られるのは、管理者と受付の担当だけです' }, 403);
    const svg = await qrSvg(`${origin(c)}/reception/kiosk`);
    return c.body(svg, 200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  });

  /** 端末を登録する（本文: 端末に出た番号 `code`・名前 `name`）。 */
  app.post('/devices', async (c) => {
    const b = await body(c);
    const r = await deps.receptionKiosk.devices.claim(who(c), b['code'], b['name']);
    if ('error' in r) return c.json({ error: r.error }, r.status as 400);
    return c.json(r, 201);
  });

  /** 端末の名前（`name`）か役割（`role`: 来客・出退勤・両方。第56.27節）を変える。 */
  app.patch('/devices/:id', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id)) return c.json({ error: '端末が見つかりません' }, 404);
    const b = await body(c);
    if (b['role'] !== undefined) {
      const r = await deps.receptionKiosk.devices.setRole(who(c), id, b['role']);
      if ('error' in r) return c.json({ error: r.error }, r.status as 400);
      if (b['name'] === undefined) return c.json(r);
    }
    const r = await deps.receptionKiosk.devices.rename(who(c), id, b['name']);
    if ('error' in r) return c.json({ error: r.error }, r.status as 400);
    return c.json(r);
  });

  /** 端末を削除する（鍵はその場で効かなくなる）。 */
  app.delete('/devices/:id', async (c) => {
    const id = c.req.param('id');
    if (!ID.test(id) || !(await deps.receptionKiosk.devices.remove(who(c), id))) return c.json({ error: '端末が見つかりません' }, 404);
    return c.json({ ok: true });
  });

  return app;
}

/**
 * QR のアドレス（`/r/{印}`）をスマホで開いたときのページが読む口（ログインなし。第56.6節）。
 * 出すのは来訪の日時と、来訪者の呼び方・会社の名前だけ。効かない印は、会社の有無を示さないよう同じ 404 にする。
 */
export function receptionInviteRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const headers = (c: { header: (k: string, v: string) => void }) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Robots-Tag', 'noindex');
  };

  app.get('/:token', async (c) => {
    headers(c);
    const r = await deps.reception.invitePage(c.get('tenant').id, c.req.param('token'));
    if (!r) return c.json({ error: 'この QR は使えません' }, 404);
    return c.json(r);
  });

  app.get('/:token/qr.svg', async (c) => {
    headers(c);
    const token = c.req.param('token');
    const tenantId = c.get('tenant').id;
    if (!(await deps.reception.invitePage(tenantId, token))) return c.json({ error: 'この QR は使えません' }, 404);
    const svg = await qrSvg(await deps.reception.inviteLink(tenantId, token, tenantOrigin(c.req.header('origin'), c.req.header('host'))));
    return c.body(svg, 200, { 'content-type': 'image/svg+xml' });
  });

  return app;
}
