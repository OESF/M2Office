/**
 * @file 画像と動画の作成を、サイネージにつなぐ口（仕様書 第64.11節）。素材に登録し、選んだ画面のスケジュールの最後に足すか、前のものと入れ替える。
 *
 * 画面は会社の中に置いたものなので、承認は挟まない（ADR-0051）。サイネージを使えない人には、送らせない。
 */

import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SIGNAGE_LIMITS, type MediaScreen } from '@m2office/shared';
import type { SignageService } from '../signage/service.js';
import { thumbnailPng } from '../signage/thumbnail.js';
import { fitPng } from './compose.js';

/** サイネージへの口。 */
export interface MediaSignage {
  /** その人がサイネージを使えるか（会社の入り切りと利用範囲）。 */
  usable(tenantId: string, userId: string): Promise<boolean>;
  /** 登録されている画面。 */
  screens(tenantId: string): Promise<MediaScreen[]>;
  /** 画像を素材に登録する。同じ中身がもうあれば、それを返す。 */
  addImage(tenantId: string, userId: string, png: Uint8Array, name: string, aiMade: boolean): Promise<{ assetId: string } | { error: string }>;
  /** 動画を素材に登録する。`sound` なら、スケジュールに「音あり」で足す（第64.11節）。 */
  addVideo(tenantId: string, userId: string, mp4: Uint8Array, name: string, poster: Uint8Array | null, o: { aiMade: boolean; sound: boolean }): Promise<{ assetId: string } | { error: string }>;
  /** 画面のスケジュールの最後に足す。`replace` の素材が入っていれば、その場所で入れ替える。 */
  place(tenantId: string, userId: string, screenId: string, assetId: string, replace: string | null): Promise<{ error: string } | null>;
  /** 素材を、呼び出しの背景にする（第31.19.2節。管理者だけ）。 */
  callBack(tenantId: string, userId: string, assetId: string): Promise<{ error: string } | null>;
}

/** サイネージの処理を、{@link MediaSignage} にする。 */
export function signageForMedia(svc: SignageService, access: (tenantId: string, userId: string) => Promise<unknown>): MediaSignage {
  /** 中身を一時のファイルに書いて、素材に登録する。 */
  const add = async (t: string, userId: string, bytes: Uint8Array, o: { mime: string; name: string; thumbnail: Uint8Array | null; aiMade: boolean; narration?: boolean }) => {
    const dir = await mkdtemp(join(tmpdir(), 'm2o-media-'));
    const path = join(dir, 'asset');
    try {
      await writeFile(path, bytes);
      const r = await svc.addAsset(t, userId, { path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), ...o });
      return 'error' in r ? { error: r.error } : { assetId: r.asset.id };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  return {
    usable: async (t, u) => !!(await access(t, u)),
    screens: async (t) => (await svc.overview(t)).screens.map((s) => ({ id: s.id, name: s.name, orientation: s.orientation })),
    addImage(t, userId, png, name, aiMade) {
      const bytes = fitPng(png, SIGNAGE_LIMITS.imageBytes);
      return add(t, userId, bytes, { mime: 'image/png', name, thumbnail: thumbnailPng(bytes), aiMade });
    },
    addVideo: (t, userId, mp4, name, poster, o) => add(t, userId, mp4, { mime: 'video/mp4', name, thumbnail: poster ? thumbnailPng(poster) : null, aiMade: o.aiMade, narration: o.sound }),
    place: (t, userId, screenId, assetId, replace) => svc.putInFlows(t, userId, screenId, assetId, replace),
    async callBack(t, userId, assetId) {
      if (!(await svc.deps.repo.findUserById(t, userId))?.roles.includes('admin')) return { error: '呼び出しの背景を変えられるのは管理者です' };
      const r = await svc.setInterruptAsset(t, userId, assetId, { isCallBack: true });
      return 'error' in r ? r : null;
    },
  };
}
