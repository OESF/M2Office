/**
 * @file 画像と動画の作成（内蔵の拡張）の API。一覧・作る・1 つ・会話で直す・字と台本を直す・立体の文字の本格版・版を戻す・題名・サイネージに送る・画像と動画・削除。
 *
 * 会社が切っているときと、利用範囲の外の人には、どの口も使わせない。社外には何も出さない（サイネージは会社の中の画面）。
 *
 * @see 仕様書 第64章
 */

import { readFile, rm } from 'node:fs/promises';
import { Hono, type Context } from 'hono';
import { MEDIA_SIDES, type MediaSide } from '@m2office/shared';
import { MEDIA_CLIP_BYTES, announcementMaterial, columnMaterial, type MediaMaterial, type MediaViewer } from '@m2office/core';
import type { AppDeps } from '../context.js';
import { passCorrection } from '../corrections.js';
import type { AppEnv } from '../middleware/tenant.js';
import { PAGE, offsetOf } from '../paging.js';
import { receiveToTemp, serveAsset } from '../signage-files.js';

const ID = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * 画像と動画の作成の API（仕様書 第64章）。
 *
 * @remarks 監査ログは処理（MediaStudioService）が残す。頼みの文は監査ログに入れない
 */
export function mediaStudioRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const { service } = deps.mediaStudio;
  const who = (c: Context<AppEnv>): MediaViewer => {
    const { tenant, user } = c.get('ctx');
    return { tenantId: tenant.id, userId: user.id };
  };
  const body = (c: Context<AppEnv>) => c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const status = (e: string) => (e.includes('見つかりません') ? 404 : e.includes('だけです') || e.includes('は使えません') ? 403 : 400);
  const result = (c: Context<AppEnv>, r: { error: string } | object, ok: 200 | 201 = 200) => ('error' in r ? c.json(r, status(String((r as { error: string }).error))) : c.json(r, ok));
  const problem = (c: Context<AppEnv>, e: string | null) => result(c, e ? { error: e } : { ok: true });

  // 使えない会社・人には、どの口も使わせない（第12.13節・第16.7.3節）
  app.use('*', async (c, next) => {
    const { tenantId, userId } = who(c);
    if (!(await deps.mediaStudio.access(tenantId, userId))) return c.json({ error: '画像と動画の作成は使えません（会社で切っているか、利用範囲の外です）' }, 403);
    await next();
  });
  app.use('/:id/*', async (c, next) => (ID.test(c.req.param('id')) ? next() : c.json({ error: '作ったものが見つかりません' }, 404)));

  /** 一覧（新しく直した順。`offset` から 50 件）と、今月描いた絵の数・上限・1 枚の費用の目安、AI の動画の秒数と上限。 */
  app.get('/', async (c) => c.json({
    ...await service.page(who(c), { limit: PAGE, offset: offsetOf(c.req.query('offset')) }), usage: await service.usage(who(c).tenantId), noVideo: await service.video.unusable(),
  }));

  /** 渡されたコラムかお知らせを、本人が見られることを確かめてから、動画の材料にする（第64.15.1節）。 */
  const materialOf = async (w: MediaViewer, from: { kind?: unknown; id?: unknown }): Promise<MediaMaterial | { error: string }> => {
    const id = typeof from.id === 'string' && ID.test(from.id) ? from.id : '';
    if (from.kind === 'column') {
      const d = id && await deps.columns.access(w.tenantId, w.userId) ? await deps.columns.service.detail(w, id) : null;
      return d ? columnMaterial(d.column, d.versions) : { error: 'コラムが見つかりません' };
    }
    const d = from.kind === 'announcement' && id && await deps.announcements.access(w.tenantId, w.userId) ? await deps.announcements.service.detail(w, id) : null;
    return d ? announcementMaterial(d.announcement) : { error: 'お知らせが見つかりません' };
  };

  /**
   * 作る。`request`（頼みの文）・`photoFileIds`（本人が上げた写真）・`sides`（向き）・`kind`（`image`・`video`）・`seconds`（動画の長さ）。無いものはおまかせ。
   * `from`（`kind` が `column` か `announcement`、`id`）を渡すと、その中身を伝える動画を作る。
   */
  app.post('/', async (c) => {
    const b = await body(c);
    if (b['from'] && typeof b['from'] === 'object') {
      const m = await materialOf(who(c), b['from']);
      return result(c, 'error' in m ? m : await service.create(who(c), { request: m.request, sides: b['sides'], kind: 'video', seconds: b['seconds'] }, m.material), 201);
    }
    return result(c, await service.create(who(c), { request: b['request'], photoFileId: b['photoFileId'], photoFileIds: b['photoFileIds'], sides: b['sides'], kind: b['kind'], seconds: b['seconds'] }), 201);
  });

  /** 1 つと版と、送れる画面（サイネージを使えなければ null）、絵の数と費用の目安、動画に付けられる会社の曲。 */
  app.get('/:id', async (c) => {
    const r = ID.test(c.req.param('id')) ? await service.get(who(c), c.req.param('id')) : null;
    return r ? c.json({ ...r, screens: await service.screens(who(c)), usage: await service.usage(who(c).tenantId), tracks: r.work.kind === 'video' ? await service.video.tracks(who(c).tenantId) : [], admin: c.get('ctx').user.roles.includes('admin') }) : c.json({ error: '作ったものが見つかりません' }, 404);
  });

  /** 会話で直す（`instruction`・`photoFileId`）。新しい版にする。好みとして学ぶ材料にもする（第11.4節）。 */
  app.post('/:id/revise', async (c) => {
    const b = await body(c);
    if (typeof b['instruction'] === 'string' && b['instruction'].trim()) {
      const { tenant, user } = c.get('ctx');
      passCorrection(deps, { tenantId: tenant.id, userId: user.id, kind: 'remake', agentId: 'media-studio', agentName: '画像と動画の作成', correction: b['instruction'] });
    }
    return result(c, await service.revise(who(c), c.req.param('id'), b['instruction'], b['photoFileId']));
  });

  /** 字をその場で直す（`headline`・`sub`・`price`・`period`）。新しい版にする。 */
  app.patch('/:id/text', async (c) => result(c, await service.editText(who(c), c.req.param('id'), await body(c))));

  /** 動画の台本をその場で直す（`scenes`・`voice`・`beat`・`track`・`energy`・`seconds`）。新しい版にして、描き直しを待つ。 */
  app.patch('/:id/script', async (c) => result(c, await service.video.edit(who(c), c.req.param('id'), await body(c))));

  /** 立体の文字の本格版を描くのに要るもの（動き・色・字の輪郭）。まだ描いていない向きの分だけ、`works` に並べる。 */
  app.get('/:id/versions/:vid/solid', async (c) => {
    const r = ID.test(c.req.param('vid')) ? await service.video.solids(who(c), c.req.param('id'), c.req.param('vid')) : null;
    return r?.length ? c.json({ works: r }) : c.json({ error: '立体の文字の場面が見つかりません' }, 404);
  });

  /** 本格版の映像を 1 場面ぶん預かる（MP4 をそのまま本文で）。形・大きさ・コマの数を確かめる。 */
  app.post('/:id/versions/:vid/solid/:side/:index', async (c) => {
    const index = Number(c.req.param('index'));
    const side = c.req.param('side');
    if (!Object.hasOwn(MEDIA_SIDES, side) || !ID.test(c.req.param('vid')) || !Number.isInteger(index)) return c.json({ error: '立体の文字の場面が見つかりません' }, 404);
    const got = await receiveToTemp(c.req.raw.body, MEDIA_CLIP_BYTES);
    if ('error' in got) return c.json({ error: got.error }, got.status as 400);
    try {
      return result(c, await service.video.takeClip(who(c), c.req.param('id'), c.req.param('vid'), side as MediaSide, index, new Uint8Array(await readFile(got.path))));
    } finally {
      await rm(got.path, { force: true });
    }
  });

  /** 預かった映像で、立体の場面を差し替えた版を作る（`clips`: 向き → 場面の番号 → 預かった部品の ID）。 */
  app.post('/:id/versions/:vid/polish', async (c) => {
    const { clips } = await body(c);
    return result(c, await service.video.polish(who(c), c.req.param('id'), c.req.param('vid'), clips && typeof clips === 'object' ? clips as Record<string, unknown> : {}));
  });

  /** 前の版に戻す（`versionId`）。 */
  app.post('/:id/restore', async (c) => result(c, await service.restore(who(c), c.req.param('id'), String((await body(c))['versionId'] ?? ''))));

  /** 題名を直す（`title`）。 */
  app.patch('/:id', async (c) => problem(c, await service.rename(who(c), c.req.param('id'), (await body(c))['title'])));

  /** サイネージに送る（`screenIds`。空なら素材に登録するだけ。`replace` で前のものと入れ替える）。 */
  app.post('/:id/signage', async (c) => {
    const b = await body(c);
    return result(c, await service.send(who(c), c.req.param('id'), { screenIds: b['screenIds'], replace: b['replace'] }));
  });

  /** 削除する（作った人と管理者だけ）。サイネージの素材は残る。 */
  app.delete('/:id', async (c) => problem(c, await service.remove(who(c), c.req.param('id'))));

  /** 版の画像（PNG）か動画（MP4。`Range` に応じる）。`small=1` は一覧に出す小さな画像、`download=1` は保存するとき。 */
  app.get('/:id/versions/:vid/:side', async (c) => {
    const side = c.req.param('side');
    if (!(side in MEDIA_SIDES) || !ID.test(c.req.param('vid'))) return c.json({ error: '作ったものが見つかりません' }, 404);
    const small = c.req.query('small') === '1';
    const k = await service.fileKey(who(c), c.req.param('id'), c.req.param('vid'), side as MediaSide, small);
    if (k?.video && !small) {
      return serveAsset(deps.files, who(c).tenantId, k.key, 'video/mp4', c.req.header('range'),
        c.req.query('download') === '1' ? { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(k.name)}.mp4` } : {});
    }
    const f = await service.file(who(c), c.req.param('id'), c.req.param('vid'), side as MediaSide, small);
    if (!f) return c.json({ error: '作ったものが見つかりません' }, 404);
    return new Response(f.bytes as unknown as ArrayBuffer, {
      headers: {
        'content-type': 'image/png', 'cache-control': 'private, max-age=300',
        ...(c.req.query('download') === '1' ? { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(f.name)}.png` } : {}),
      },
    });
  });

  return app;
}
