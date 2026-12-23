/**
 * @file 資料（内蔵の拡張）の API。一覧と絞り込み・ファイルを入れる・ドライブで選ぶ・1 件・直す・読み直す・削除・費用の目安・メールの添付の取り込み・
 * 社内の共有・会社の知識・つながりの画面（第44章）。
 *
 * 会社が切っているときと、利用範囲の外の人には、どの口も使わせない。見えるのは本人の資料と本人に共有された資料だけで、管理者にも見せない（第44.8節）。
 * 直す・削除・共有・会社の知識・読み直しは持ち主だけ。
 * 運営の代理アクセスからは見せない（第23.6節）。監査ログは処理（LibraryService）が残す。
 *
 * @see 仕様書 第44章
 */

import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { LIBRARY_ENTRY_LABELS, LIBRARY_LIMITS, type LibraryEntry, type LibraryFilter } from '@m2office/shared';
import { agentGoogleGrant, type LibraryViewer } from '@m2office/core';
import type { AppDeps } from '../context.js';
import { driveFilesFor } from '../drive-files.js';
import type { AppEnv } from '../middleware/tenant.js';

const ID = /^lib-[A-Za-z0-9-]{1,60}$/;
/** 受け取りの上限（ファイルの上限に、multipart の余白を足す）。 */
const BODY_MAX = LIBRARY_LIMITS.placeBytes + 1024 * 1024;

/**
 * 資料の API（仕様書 第44章）。
 *
 * @remarks 危険度: どの口も本人の資料だけを扱い、社外に何も出さない。共有の口は段 3 で足す
 */
export function libraryRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const { service, mail, keeper } = deps.library;
  const drive = driveFilesFor(deps);
  const who = (c: Context<AppEnv>): LibraryViewer => {
    const { tenant, user } = c.get('ctx');
    return { tenantId: tenant.id, userId: user.id };
  };
  const notFound = (c: Context<AppEnv>) => c.json({ error: '資料が見つかりません' }, 404);

  // 資料を使えない会社・人には、どの口も使わせない（第12.13節・第16.7.3節）
  app.use('*', async (c, next) => {
    const { tenant, user } = c.get('ctx');
    if (!(await deps.library.access(tenant.id, user.id))) {
      return c.json({ error: '資料は使えません（会社で切っているか、利用範囲の外です）' }, 403);
    }
    await next();
    // 資料が変わったら、目録の書き出しを次の回に見直す（このプロセスで見回る会社だけに効く。ほかはワーカーが 10 分ほどで見直す）
    if (c.req.method !== 'GET') keeper.touch(tenant.id);
  });

  /** 絞り込むタグ（改行で区切る。全部を持つ資料に絞る。第44.17.3節）。無ければ `null`。 */
  const tagsOf = (v: string | undefined): string[] | null => {
    const list = (v ?? '').split('\n').map((t) => t.trim().slice(0, LIBRARY_LIMITS.tagChars)).filter(Boolean).slice(0, 10);
    return list.length ? list : null;
  };

  /** 一覧（絞り込み）と、絞り込みの選択肢・読み取りの進み具合・ドライブに置けるか。 */
  app.get('/', async (c) => {
    const q = c.req.query();
    const entry = q['entry'] ?? '';
    const year = Number(q['year']);
    const filter: LibraryFilter = {
      q: (q['q'] ?? '').slice(0, LIBRARY_LIMITS.queryChars),
      ...(q['docType'] ? { docType: q['docType'] } : {}),
      ...(q['counterparty'] ? { counterparty: q['counterparty'] } : {}),
      ...(tagsOf(q['tags']) ? { tags: tagsOf(q['tags'])! } : {}),
      ...(Number.isInteger(year) && year >= 1900 && year <= 2200 ? { year } : {}),
      ...(entry in LIBRARY_ENTRY_LABELS ? { entry: entry as LibraryEntry } : {}),
      offset: Math.max(Number(q['offset']) || 0, 0),
    };
    const me = who(c);
    const [list, facets, progress, connected, picker] = await Promise.all([
      service.list(me, filter), service.facets(me), service.progress(me), googleReady(me), drive.available(me).catch(() => false),
    ]);
    return c.json({ ...list, facets, progress, google: connected, picker });
  });

  /** ドライブに置ける状態か（本人の Google の接続と `drive.file`）。 */
  const googleReady = async (me: LibraryViewer): Promise<boolean> => {
    if (deps.connector.sourceFor(me.tenantId) === 'mock') return true;
    const conn = await agentGoogleGrant(deps.connector, deps.repo, me);
    return !!conn && conn.scopes.includes('drive.file');
  };

  /** ファイルを 1 つ入れる（本文: `file`・`folder`）。同じ中身があれば入口の記録だけを足す。 */
  app.post('/items',
    bodyLimit({ maxSize: BODY_MAX, onError: (c) => c.json({ error: 'ファイルが大きすぎます（100 MB まで）' }, 413) }),
    async (c) => {
      const form = await c.req.parseBody();
      const file = form['file'];
      if (!(file instanceof File)) return c.json({ error: 'file を指定してください' }, 400);
      const folder = typeof form['folder'] === 'string' ? form['folder'] : '';
      const r = await service.importFile(who(c), { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), folder });
      if ('error' in r) return c.json({ error: r.error }, r.status);
      return c.json(r, r.duplicate ? 200 : 201);
    });

  /** 渡したハッシュのうち、もう資料にあるもの（途切れた取り込みの続きのため。第44.3節）。 */
  app.post('/check', async (c) => {
    const b = await c.req.json<{ hashes?: unknown }>().catch(() => ({} as { hashes?: unknown }));
    return c.json({ existing: await service.existing(who(c), b.hashes) });
  });

  /** 件数からの費用の目安（第44.11節）。`jpy` は目安を出せなければ `null`。 */
  app.get('/estimate', async (c) => {
    const count = Math.min(Math.max(Math.floor(Number(c.req.query('count')) || 0), 0), 1_000_000);
    return c.json({ count, jpy: await service.estimate(who(c).tenantId, count), confirmOver: LIBRARY_LIMITS.confirmCount });
  });

  /** Google のファイル選びの材料（`drive.file` だけに絞ったトークン。見本の会社は見本のドライブの一覧）。 */
  app.get('/drive-picker', async (c) => {
    const r = await drive.picker(who(c));
    return 'error' in r ? c.json(r, 400) : c.json(r, 200, { 'cache-control': 'no-store' });
  });

  /** 本人がドライブで選んだファイルを目録に載せる（本文: `fileId`）。ファイルは動かさない。 */
  app.post('/from-drive', async (c) => {
    const b = await c.req.json<{ fileId?: unknown }>().catch(() => ({} as { fileId?: unknown }));
    const r = await service.addFromDrive(who(c), typeof b.fileId === 'string' ? b.fileId : '');
    if ('error' in r) return c.json({ error: r.error }, r.status);
    return c.json(r, r.duplicate ? 200 : 201);
  });

  /** 本人が Gmail を読む許可を出しているか（見本の会社は出しているものとする）。 */
  const gmailReady = async (me: LibraryViewer): Promise<boolean> => {
    if (deps.connector.sourceFor(me.tenantId) === 'mock') return true;
    const conn = await agentGoogleGrant(deps.connector, deps.repo, me);
    return !!conn && conn.scopes.includes('gmail.readonly') && conn.scopes.includes('drive.file');
  };

  /** メールの添付の取り込みの様子（第44.4節）。`gmail` は、本人の Google の接続で読めるか。 */
  app.get('/mail', async (c) => {
    const me = who(c);
    const [state, gmail] = await Promise.all([mail.state(me), gmailReady(me)]);
    return c.json({ ...state, gmail });
  });

  /** 入れる・切る（本文: `enabled`）。本人だけが入れられる。 */
  app.put('/mail', async (c) => {
    const b = await c.req.json<{ enabled?: unknown }>().catch(() => ({} as { enabled?: unknown }));
    if (typeof b.enabled !== 'boolean') return c.json({ error: 'enabled を指定してください' }, 400);
    const me = who(c);
    if (b.enabled && !(await gmailReady(me))) return c.json({ error: 'Gmail とドライブを読む許可がありません。Google との接続をやり直してください' }, 409);
    return c.json({ ...(await mail.setEnabled(me, b.enabled)), gmail: true });
  });

  /** 入れる前・広げる前の、添付のあるメールのおおよその数と費用の目安（`which`: `start`・`extend`）。 */
  app.get('/mail/estimate', async (c) => {
    return c.json(await mail.estimate(who(c), c.req.query('which') === 'extend' ? 'extend' : 'start'));
  });

  /** 過去のメールを見る範囲を、さらに 1 年さかのぼる。 */
  /** 前から添付を集めていた人が、費用の目安を確かめて、やり取りの過去の分を入れ始める（第44.18.5節）。 */
  app.post('/mail/threads/start', async (c) => {
    return c.json({ ...(await mail.startThreads(who(c))), gmail: true });
  });

  app.post('/mail/extend', async (c) => {
    const r = await mail.extend(who(c));
    return 'refused' in r ? c.json({ error: r.refused }, 409) : c.json({ ...r, gmail: true });
  });

  /** 共有の相手に選べるグループ（第44.8節）。 */
  app.get('/groups', async (c) => {
    const groups = await deps.repo.listGroups(who(c).tenantId);
    return c.json({ groups: groups.map((g) => ({ id: g.id, name: g.name, members: g.memberIds.length })) });
  });

  /** つながりの画面（第44.17.2節）。本人の資料の、絞り込んだ範囲の新しい順に 2,000 件まで。言葉は絞り込まず、当たる資料を `matched` で返す。 */
  app.get('/graph', async (c) => {
    const q = c.req.query();
    const entry = q['entry'] ?? '';
    const year = Number(q['year']);
    return c.json(await service.graph(who(c), {
      q: (q['q'] ?? '').slice(0, LIBRARY_LIMITS.queryChars),
      ...(q['docType'] ? { docType: q['docType'] } : {}),
      ...(q['counterparty'] ? { counterparty: q['counterparty'] } : {}),
      ...(tagsOf(q['tags']) ? { tags: tagsOf(q['tags'])! } : {}),
      ...(Number.isInteger(year) && year >= 1900 && year <= 2200 ? { year } : {}),
      ...(entry in LIBRARY_ENTRY_LABELS ? { entry: entry as LibraryEntry } : {}),
    }));
  });

  app.use('/:id/*', async (c, next) => (ID.test(c.req.param('id')) ? next() : notFound(c)));

  /** 1 件（入口の記録・共有したグループ・ほかの版つき）。共有された他人の資料も見られる（見るだけ）。 */
  app.get('/:id', async (c) => {
    if (!ID.test(c.req.param('id'))) return notFound(c);
    const item = await service.page(who(c), c.req.param('id'));
    return item ? c.json(item) : notFound(c);
  });

  /** 本人が「開く」で実際の資料を開いた（確かめた記録。第44.16.1節）。本人の資料でなければ何もしない。 */
  app.post('/:id/opened', async (c) => c.json({ recorded: await service.markOpened(who(c), c.req.param('id')) }));

  /** ローカルグラフ（その資料のまわり 2 歩先まで。本人の資料だけ）。 */
  app.get('/:id/graph', async (c) => {
    const g = await service.localGraph(who(c), c.req.param('id'));
    return g ? c.json(g) : notFound(c);
  });

  /** 社内で共有する・自分だけに戻す（本文: `scope`・`groupIds`・`again`）。機微なものは 409 で `held`（理由）を返す。 */
  app.put('/:id/share', async (c) => {
    const b = await c.req.json<{ scope?: unknown; groupIds?: unknown; again?: unknown }>().catch(() => ({} as Record<string, unknown>));
    const scope = (['self', 'group', 'company'] as const).find((x) => x === b.scope);
    if (!scope) return c.json({ error: 'scope は self・group・company のどれかです' }, 400);
    const groupIds = Array.isArray(b.groupIds) ? b.groupIds.filter((g): g is string => typeof g === 'string').slice(0, 20) : [];
    const r = await service.share(who(c), c.req.param('id'), { scope, groupIds, again: b.again === true });
    if ('held' in r) return c.json(r, 409);
    if ('error' in r) return c.json(r, r.error.includes('見つかりません') ? 404 : 400);
    return c.json(r);
  });

  /** 会社の知識にする（第44.8節）。 */
  app.post('/:id/knowledge', async (c) => {
    const r = await service.toKnowledge(who(c), c.req.param('id'));
    if ('error' in r) return c.json(r, r.error.includes('見つかりません') ? 404 : 400);
    return c.json(r, r.already ? 200 : 201);
  });

  /** 題名・種類・取引先・日付を直す。 */
  app.patch('/:id', async (c) => {
    if (!ID.test(c.req.param('id'))) return notFound(c);
    const b = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
    const r = await service.update(who(c), c.req.param('id'), b);
    if ('error' in r) return c.json(r, r.error.includes('見つかりません') ? 404 : 400);
    return c.json(r);
  });

  /** もう一度読む。 */
  app.post('/:id/reread', async (c) => {
    const r = await service.reread(who(c), c.req.param('id'));
    return r ? c.json(r) : notFound(c);
  });

  /** 削除（目録から消す。M2Office が置いたファイルはドライブのごみ箱へ）。 */
  app.delete('/:id', async (c) => {
    if (!ID.test(c.req.param('id'))) return notFound(c);
    const r = await service.remove(who(c), c.req.param('id'));
    if ('error' in r) return c.json({ error: r.error }, r.status);
    return c.json({ ok: true, ...r });
  });

  return app;
}
