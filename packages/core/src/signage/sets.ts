/**
 * @file PDF と Google スライドを、サイネージにそのまま流す（仕様書 第31.19.3節）。
 *
 * 1 ページを 1 枚の画像の素材にして、ページの順に 1 つのまとまりにする。PDF のページはブラウザが画像にして送るので、ここには画像だけが届く。
 * Google スライドは、頼んだ本人の Google で読み、ページの画像をここで受け取る（画面には Google の URL を渡さない）。
 * 差し替えは、新しい画像がすべてそろってから 1 度に行う。途中で失敗したら、入れかけの画像を消し、前のまま流し続ける。
 */

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SIGNAGE_LIMITS, type SignageAssetSet } from '@m2office/shared';
import { ConnectorUnavailableError, type ConnectorPrincipal, type SlidesConnector } from '../connectors/types.js';
import { assetKey, type SignageService } from './service.js';
import type { AssetSetRecord } from './store.js';
import { thumbnailMime } from './thumbnail.js';

/** まとまりの処理に要るもの。 */
export interface SignageSetsDeps {
  service: SignageService;
  slides: Pick<SlidesConnector, 'readPages' | 'pageImage'>;
  /** 待つ手段（テストで差し替える）。 */
  sleep?: (ms: number) => Promise<void>;
}

/** 断ったわけ。 */
type Refused = { error: string; status: number };

/** まとまりを作ったか差し替えた結果。`left` は、スケジュールの行の上限で入らなかったページの数。 */
type SetDone = { set: SignageAssetSet; assetIds: string[]; left: number };

/** Google スライドを読んだ結果。`videos` は動画を貼ったページ（絵だけが流れる）、`skipped` は「スキップ」で入れなかった枚数。 */
export type SlidesRead = SetDone & { videos: number[]; skipped: number };

/** 同時に受け取るページの数。 */
const PARALLEL = 4;
/** Google の回数の上限（1 分ごと）に当たったときに待つ時間と、やり直す回数。 */
const BUSY_WAIT_MS = 20_000;
const BUSY_TRIES = 4;

const view = ({ googleFileId: _, ...s }: AssetSetRecord): SignageAssetSet => s;

/**
 * サイネージの PDF と Google スライドのまとまり。
 *
 * @remarks テナント境界: 置き場が会社ごとに絞る（不変則 I-2）。使えるかの確かめは呼ぶ側が行う
 */
export class SignageSets {
  constructor(private readonly deps: SignageSetsDeps) {}

  private get store() { return this.deps.service.deps.store; }

  /** まとまりの一覧（新しい順）。 */
  async list(tenantId: string): Promise<SignageAssetSet[]> {
    return (await this.store.listSets(tenantId)).map(view);
  }

  /**
   * 入れた画像を、渡した順のページとしてまとめる（PDF）。
   *
   * @remarks 危険度: 低（会社の素材をまとめる）
   */
  async create(tenantId: string, userId: string, input: { name: unknown; assetIds: unknown }): Promise<SetDone | Refused> {
    return this.make(tenantId, userId, 'pdf', String(input.name ?? ''), null, input.assetIds);
  }

  private async make(tenantId: string, userId: string, kind: SignageAssetSet['kind'], rawName: string, googleFileId: string | null, rawIds: unknown): Promise<SetDone | Refused> {
    const ids = pageIds(rawIds);
    if ('error' in ids) return ids;
    const id = randomUUID();
    const name = cleanName(rawName) || (kind === 'pdf' ? 'PDF' : 'スライド');
    if (!(await this.store.createSet(tenantId, { id, kind, name, googleFileId }, ids, userId))) return { error: 'ページの画像が見つかりません', status: 400 };
    await this.deps.service.audit(tenantId, userId, 'signage.set.create', id, { name, kind, pages: ids.length });
    return { set: view((await this.store.getSet(tenantId, id))!), assetIds: ids, left: 0 };
  }

  /** まとまりの名前を直す（ページの名前は変えない）。 */
  async rename(tenantId: string, userId: string, id: string, name: unknown): Promise<{ ok: true } | Refused> {
    const n = String(name ?? '').trim();
    if (!n || [...n].length > 60) return { error: '名前は 1〜60 字にしてください', status: 400 };
    return (await this.store.renameSet(tenantId, id, n, userId)) ? { ok: true } : { error: '素材が見つかりません', status: 404 };
  }

  /**
   * ページを差し替える。スケジュールの並びと秒数は残る（第31.19.3節）。
   *
   * @remarks 危険度: 低（社内の画面に出すものを変える。ADR-0051）
   */
  async replace(tenantId: string, userId: string, id: string, rawIds: unknown): Promise<SetDone | Refused> {
    const ids = pageIds(rawIds);
    if ('error' in ids) return ids;
    const r = await this.store.swapSet(tenantId, id, ids, userId);
    if (!r) return { error: '素材が見つかりません', status: 404 };
    await this.forget(tenantId, r.removed);
    const set = (await this.store.getSet(tenantId, id))!;
    await this.deps.service.audit(tenantId, userId, 'signage.set.update', id, { name: set.name, kind: set.kind, pages: ids.length });
    for (const s of r.screens) this.deps.service.emit(tenantId, s, 'flow');
    return { set: view(set), assetIds: ids, left: r.left };
  }

  /** まとまりとページの画像を消し、スケジュールからも外す（確認を挟まない。第31.6.1節）。 */
  async remove(tenantId: string, userId: string, id: string): Promise<boolean> {
    const set = await this.store.getSet(tenantId, id);
    const r = set && await this.store.deleteSet(tenantId, id);
    if (!r) return false;
    await this.forget(tenantId, r.removed);
    await this.deps.service.audit(tenantId, userId, 'signage.set.remove', id, { name: set.name, kind: set.kind, pages: r.removed.length });
    for (const s of r.screens) this.deps.service.emit(tenantId, s, 'flow');
    return true;
  }

  /**
   * Google スライドのページを、画像にして入れる。頼んだ本人の Google で読む。
   *
   * @param setId あれば、そのまとまりを読み直して差し替える（ファイルはまとまりが覚えている）
   * @remarks 危険度: 低（本人が見られるファイルを読み、会社の素材にする）
   */
  async readSlides(who: ConnectorPrincipal, source: { fileId: string } | { setId: string }): Promise<SlidesRead | Refused> {
    const { tenantId, userId } = who;
    const set = 'setId' in source ? await this.store.getSet(tenantId, source.setId) : null;
    const fileId = 'fileId' in source ? source.fileId : set?.googleFileId;
    if (fileId === undefined || fileId === null) return { error: 'Google スライドの素材が見つかりません', status: 404 };
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(fileId)) return { error: 'ファイルの ID が違います', status: 400 };
    const ids: string[] = [];
    try {
      const deck = await this.deps.slides.readPages(who, fileId);
      if (!deck) {
        return { error: set ? `「${set.name}」の Google スライドを開けませんでした。削除されたか、あなたの Google では見られないファイルです` : 'このスライドを開けませんでした', status: 404 };
      }
      const total = deck.pages.length;
      if (!total) return { error: '流すページがありません（すべて「スキップ」になっています）', status: 422 };
      if (total > SIGNAGE_LIMITS.pages) return { error: tooMany(total), status: 422 };
      const name = set?.name ?? (cleanName(deck.name) || 'スライド');
      const failed = await this.fetchPages(who, fileId, name, deck.pages.map((p) => p.id), ids);
      if (failed) { await this.discard(tenantId, ids); return failed; }
      const done = set ? await this.replace(tenantId, userId, set.id, ids) : await this.make(tenantId, userId, 'slides', name, fileId, ids);
      if ('error' in done) { await this.discard(tenantId, ids); return done; }
      return { ...done, videos: deck.pages.flatMap((p, i) => (p.video ? [i + 1] : [])), skipped: deck.skipped };
    } catch (err) {
      await this.discard(tenantId, ids);
      if (err instanceof ConnectorUnavailableError) return { error: err.message, status: 503 };
      throw err;
    }
  }

  /**
   * ページの画像を受け取り、素材にする。`ids` に、ページの順に ID を入れる。
   *
   * @returns 1 枚でも入れられなければ、そのわけ（残りは受け取らない）
   */
  private async fetchPages(who: ConnectorPrincipal, fileId: string, name: string, pages: string[], ids: string[]): Promise<Refused | null> {
    const dir = await mkdtemp(join(tmpdir(), 'm2o-slides-'));
    let next = 0;
    let failed: Refused | null = null;
    let thrown: unknown = null;
    const one = async (i: number): Promise<void> => {
      const bytes = await this.pageImage(who, fileId, pages[i]!, () => ids.some(Boolean));
      const mime = bytes && thumbnailMime(bytes);
      if (!bytes || !mime) { failed ??= { error: `${i + 1} ページ目の画像を Google から受け取れませんでした。しばらくしてからもう一度お試しください`, status: 502 }; return; }
      const path = join(dir, String(i));
      await writeFile(path, bytes);
      const r = await this.deps.service.addAsset(who.tenantId, who.userId, {
        path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), mime, name: pageName(name, i + 1), thumbnail: null, page: true,
      });
      if ('error' in r) failed ??= r;
      else ids[i] = r.asset.id;
    };
    try {
      await Promise.all(Array.from({ length: PARALLEL }, async () => {
        while (!failed && !thrown && next < pages.length) await one(next++).catch((err: unknown) => { thrown ??= err; });
      }));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    if (thrown) throw thrown;
    return failed;
  }

  /** ページの画像 1 枚。ほかのページは受け取れていたのに断られたら、Google の回数の上限とみて、待ってからやり直す。 */
  private async pageImage(who: ConnectorPrincipal, fileId: string, pageId: string, worked: () => boolean): Promise<Uint8Array | null> {
    for (let i = 1; ; i += 1) {
      try {
        return await this.deps.slides.pageImage(who, fileId, pageId);
      } catch (err) {
        if (i >= BUSY_TRIES || !worked() || !(err instanceof ConnectorUnavailableError) || err.kind !== 'unreachable') throw err;
        await (this.deps.sleep ?? ((ms) => new Promise<void>((r) => { setTimeout(r, ms); })))(BUSY_WAIT_MS);
      }
    }
  }

  /** まとめる前の、入れかけの画像を消す。 */
  private async discard(tenantId: string, ids: string[]): Promise<void> {
    const made = ids.filter(Boolean);
    for (const id of made) await this.store.deleteAsset(tenantId, id).catch(() => null);
    await this.forget(tenantId, made);
  }

  /** 消した素材の中身を、置き場から消す。 */
  private async forget(tenantId: string, ids: string[]): Promise<void> {
    for (const id of ids) await this.deps.service.deps.files.remove(tenantId, assetKey(id));
  }
}

const cleanName = (s: string) => [...s.trim()].slice(0, 60).join('');

/** ページの素材の名前（「店内の案内 3」。60 字まで）。 */
const pageName = (name: string, page: number) => `${[...name].slice(0, 55).join('')} ${page}`;

const tooMany = (n: number) => `${SIGNAGE_LIMITS.pages} ページまでです（このファイルは ${n} ページ）`;

/** 画面から来た、ページの画像の ID の並び。 */
function pageIds(v: unknown): string[] | Refused {
  const ids = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  if (!ids.length || new Set(ids).size !== ids.length) return { error: 'ページの画像がありません', status: 400 };
  return ids.length > SIGNAGE_LIMITS.pages ? { error: tooMany(ids.length), status: 400 } : ids;
}
