/**
 * @file 在庫管理（内蔵の拡張）の API。品目の一覧と詳細・作成と修正・止め・バーコードで引く・場所と棚のラベル・入出庫の記録と取り消し・
 * 棚卸し・取り込みと書き出し・Web への公開（承認と停止）。
 *
 * 会社が在庫管理を切っているときと、利用範囲の外の人には、どの口も使わせない。
 * 在庫は会社で共有する。品目の止めと場所の削除は管理者だけ（第29.16節）。
 *
 * @see 仕様書 第29章 在庫管理
 */

import { Hono } from 'hono';
import QRCode from 'qrcode';
import {
  readSheet, renderSheet, renderShelfLabels, saveFile, detectKind, enqueueJob, toInstant, IMPORT_MAX_ROWS, INVENTORY_ORDER, MAX_FILE_BYTES, MIME,
  MOBILE_INVENTORY_PATH, createOrderSheet, orderQuantityText, ITEM_IMAGE_LIMITS, type ItemInput, type MoveInput, type PublicationView,
} from '@m2office/core';
import { INVENTORY_ITEM_KINDS, INVENTORY_PUBLICATION_MAX, INVENTORY_TAX_CATEGORIES, inventoryRuleOf, withoutPurchase, type InventoryItem, type InventoryItemKind, type InventoryMoveKind, type InventoryOutPurpose, type InventoryPublicationScope, type InventoryPublicField, type InventoryTaxCategory } from '@m2office/shared';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';
import { PAGE, offsetOf } from '../paging.js';

/** 発注待ちを探すときに読む、閉じていない発注の数の上限（判定のためだけに読む。画面の一覧はページで送る）。 */
const PENDING_SCAN = 5000;
import { tenantOrigin } from '../tenant-origin.js';

/** 取り込むファイルの大きさの上限（品目は数十〜数千。第29.1.1節）。 */
const IMPORT_MAX_BYTES = 5 * 1024 * 1024;

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const numOrNull = (v: unknown): number | null | undefined => {
  if (v === null) return null;
  if (v === undefined || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** 画面から受け取った品目の値を、処理の形にする（知らない項目は捨てる）。 */
function itemInput(body: Record<string, unknown>): ItemInput {
  const out: ItemInput = {};
  for (const k of ['name', 'publicName', 'sku', 'maker', 'category', 'unit', 'packUnit', 'note'] as const) {
    const v = str(body[k]);
    if (v !== undefined) out[k] = v;
  }
  for (const k of ['packSize', 'price', 'employeePrice', 'lowThreshold', 'leadDays', 'openLifeHours'] as const) {
    const v = numOrNull(body[k]);
    if (v !== undefined) out[k] = v;
  }
  if (typeof body['priceTaxIncluded'] === 'boolean') out.priceTaxIncluded = body['priceTaxIncluded'];
  // 仕入価格（第29.6.2節）。受け取るのは利用範囲の管理者のときだけ（呼ぶ側で落とす）
  for (const k of ['purchasePrice'] as const) {
    const v = numOrNull(body[k]);
    if (v !== undefined) out[k] = v;
  }
  if (typeof body['purchaseTaxIncluded'] === 'boolean') out.purchaseTaxIncluded = body['purchaseTaxIncluded'];
  // 区分と消費税率（第29.6.1節）。知らない値は捨てる
  if (INVENTORY_ITEM_KINDS.some((k) => k.id === body['kind'])) out.kind = body['kind'] as InventoryItemKind;
  if (INVENTORY_TAX_CATEGORIES.some((k) => k.id === body['taxCategory'])) out.taxCategory = body['taxCategory'] as InventoryTaxCategory;
  // 税率の数で送る前の形（開いたままの古い画面など）も、区分に直して受け取る
  else if (body['taxRate'] === 8 || body['taxRate'] === 10) out.taxCategory = body['taxRate'] === 8 ? 'food' : 'standard';
  if (body['supplierId'] === null || typeof body['supplierId'] === 'string') out.supplierId = (body['supplierId'] as string | null) || null;
  if (Array.isArray(body['codes'])) out.codes = body['codes'].filter((c): c is string => typeof c === 'string').slice(0, 20);
  return out;
}

/**
 * 在庫管理の API（仕様書 第29章）。
 *
 * @remarks 入出庫の 1 件ずつは監査ログに入れない（記録そのものが誰がいつを持ち、消せないため。第29.16節）
 */
export function inventoryRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const { service } = deps.inventory;

  // 仕入価格は利用範囲の管理者だけに返す（第29.6.2節）。ほかの人には、どの口の答えからも取り除く。受け取るのも管理者のときだけ
  app.use('*', async (c, next) => {
    const admin = c.get('ctx').user.roles.includes('admin');
    if (!admin && c.req.header('content-type')?.includes('application/json') && ['POST', 'PUT', 'PATCH'].includes(c.req.method)) {
      const raw = await c.req.raw.clone().json().catch(() => null);
      if (raw && typeof raw === 'object' && ('purchasePrice' in raw || 'purchaseTaxIncluded' in raw)) {
        return c.json({ error: '仕入価格を直せるのは、在庫管理を使える管理者だけです' }, 403);
      }
    }
    await next();
    if (admin || !c.res.headers.get('content-type')?.includes('application/json')) return;
    const body = await c.res.clone().json().catch(() => undefined);
    if (body === undefined) return;
    c.res = new Response(JSON.stringify(withoutPurchase(body)), { status: c.res.status, headers: c.res.headers });
  });

  // 在庫管理を使えない会社・人には、どの口も使わせない（第12.13節・第16.7.3節）
  app.use('*', async (c, next) => {
    const { tenant, user } = c.get('ctx');
    if (!(await deps.inventory.access(tenant.id, user.id))) {
      return c.json({ error: '在庫管理は使えません（会社で切っているか、利用範囲の外です）' }, 403);
    }
    await next();
  });

  const isAdmin = (c: { get(k: 'ctx'): AppEnv['Variables']['ctx'] }) => c.get('ctx').user.roles.includes('admin');
  /** 相場の比較を使えない理由（使えれば `null`。第29.24節）。 */
  const marketUnavailable = async (tenantId: string): Promise<string | null> => {
    const s = await service.settings(tenantId);
    if (s.features.market === false) return '相場の比較は、在庫の設定で切られています';
    if ((await deps.ai.policyFor(tenantId)) === 'local-only') return '会社の AI の方針が「ローカルだけ」のため、相場は調べられません（外部の検索を使うため）';
    return null;
  };

  /** 品目の一覧と、場所・会社の設定（第29.6節）。 */
  app.get('/', async (c) => {
    const { tenant } = c.get('ctx');
    const [items, locations, settings, forecast, company, todayOut, taxReview] = await Promise.all([
      service.list(tenant.id, { q: (c.req.query('q') ?? '').slice(0, 100), includeStopped: c.req.query('stopped') === '1' }),
      service.locations(tenant.id),
      service.settings(tenant.id),
      // 一覧の「無くなる見込み」の絞り込み（第29.6.1節）。見張りと同じ計算
      service.forecast(tenant.id).catch(() => []),
      deps.repo.getTenantSettings(tenant.id).then((s) => s.company),
      // 在庫のサマリーの「本日の出庫」（第29.11節）
      service.todayOutCount(tenant.id).catch(() => 0),
      // 税率が変わる日の前後に、税込の販売価格を見直す品目（第15.1.1.2節）
      service.taxReview(tenant.id).catch(() => null),
    ]);
    return c.json({
      items, locations, settings: { features: settings.features, lowDefault: settings.lowDefault }, admin: isAdmin(c),
      runningOut: forecast.filter((r) => r.runningOut || r.eventShort).map((r) => r.itemId),
      // 販売品の在庫額の端数の扱い（会社情報の「端数の扱い」。第29.6.1節）
      taxRounding: company.taxRounding,
      todayOut, taxReview,
      // JAN から商品名を引くのに Yahoo!ショッピングを使うか（使うなら画面の下にクレジットを出す。第29.11.3節）
      yahooCredit: await deps.inventory.jan.yahooEnabledFor(tenant.id),
    });
  });

  /**
   * 販売品の相場（第29.24節）。品目ごとのいちばん新しい結果と、まとめて調べている途中か。
   *
   * @remarks 相場の比較を切っている会社と「ローカルだけ」の会社は `available: false`（理由つき）
   */
  app.get('/market', async (c) => {
    const { tenant } = c.get('ctx');
    // 仕入れの相場（`kind=purchase`。第29.6.2節）は自社の仕入価格を含むため、利用範囲の管理者だけ
    const kind = c.req.query('kind') === 'purchase' ? 'purchase' : 'sale';
    if (kind === 'purchase' && !isAdmin(c)) return c.json({ error: '仕入れの相場を見られるのは、在庫管理を使える管理者だけです' }, 403);
    const why = await marketUnavailable(tenant.id);
    return c.json({ available: !why, ...(why ? { reason: why } : {}), kind, checks: await deps.inventory.market.latest(tenant.id, kind), running: deps.inventory.market.isRunning(tenant.id) });
  });

  /**
   * 相場を調べる（第29.24節）。本文 `itemIds`（無ければ販売価格のある販売品を、前に調べた日の古い順に 50 品目まで）。
   * 1 品目なら調べ終わるまで待って結果を返し、2 品目より多ければ待たずに始めて 202 を返す（画面は結果を読み直す）。
   *
   * @remarks 危険度: read（価格は変えない）。外へ渡すのは商品の名前とバーコードだけ
   */
  app.post('/market/check', async (c) => {
    const { tenant, user } = c.get('ctx');
    const why = await marketUnavailable(tenant.id);
    if (why) return c.json({ error: why }, 409);
    const b = await c.req.json<{ itemIds?: unknown; kind?: unknown }>().catch(() => ({} as { itemIds?: unknown; kind?: unknown }));
    const kind = b.kind === 'purchase' ? 'purchase' : 'sale';
    if (kind === 'purchase' && !isAdmin(c)) return c.json({ error: '仕入れの相場を調べられるのは、在庫管理を使える管理者だけです' }, 403);
    const ids = Array.isArray(b.itemIds) ? b.itemIds.filter((x): x is string => typeof x === 'string').slice(0, 50) : undefined;
    if (ids && ids.length === 1) {
      const items = await deps.inventory.market.targets(tenant.id, ids, kind);
      if (!items.length) return c.json({ error: kind === 'purchase' ? '品目を選んでください' : '販売品の品目を選んでください' }, 400);
      const [check] = await deps.inventory.market.check(tenant.id, user.id, items, new Date(), kind);
      return c.json({ check });
    }
    const n = await deps.inventory.market.startBackground(tenant.id, user.id, ids, kind);
    if (n === 0 && deps.inventory.market.isRunning(tenant.id)) return c.json({ error: 'いま調べている途中です。終わるまでお待ちください' }, 409);
    return c.json({ started: n }, 202);
  });

  /** 品目の相場の結果の履歴（12 か月。新しい順。第29.24節）。 */
  app.get('/items/:id/market', async (c) => {
    const checks = await deps.inventory.market.history(c.get('ctx').tenant.id, c.req.param('id'));
    // 仕入れの相場は利用範囲の管理者だけ（第29.6.2節）
    return c.json({ checks: isAdmin(c) ? checks : checks.filter((x) => (x.kind ?? 'sale') === 'sale') });
  });

  /** 「終売ではない」として終売の見込みを外す（利用範囲の管理者だけ。同じ出典では付け直さない。第29.24.1節）。 */
  app.post('/items/:id/discontinued/dismiss', async (c) => {
    if (!isAdmin(c)) return c.json({ error: '終売の印を外せるのは管理者だけです' }, 403);
    const { tenant, user } = c.get('ctx');
    const r = await service.dismissDiscontinued(tenant.id, user.id, c.req.param('id'));
    return 'error' in r ? c.json(r, r.error === '品目が見つかりません' ? 404 : 400) : c.json(r);
  });

  /** 品目ごとの減り具合と次の 4 週の見込み（第29.14.1節）。 */
  app.get('/usage', async (c) => c.json({ rows: await service.usage(c.get('ctx').tenant.id) }));

  /** 品目 1 件（場所とロットごとの数・最近の記録）。 */
  app.get('/items/:id', async (c) => {
    const { tenant } = c.get('ctx');
    const d = await service.detail(tenant.id, c.req.param('id'));
    if (!d) return c.json({ error: '品目が見つかりません' }, 404);
    return c.json(d);
  });

  /** 品目を作る。はじめの数（`initialQty`）があれば入庫として記録する（第29.6節）。 */
  app.post('/items', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const initial = numOrNull(body['initialQty']);
    const res = await service.createItem(tenant.id, user.id, itemInput(body), initial ?? null);
    if ('error' in res) return c.json({ error: res.error }, 400);
    return c.json({ item: res.item, moves: res.moves, note: res.note }, 201);
  });

  /** 品目を直す（直した人と日時を残す）。 */
  app.put('/items/:id', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const res = await service.saveItem(tenant.id, user.id, { ...itemInput(body), id: c.req.param('id') });
    if ('error' in res) return c.json({ error: res.error }, res.error === '品目が見つかりません' ? 404 : 400);
    return c.json({ item: res.item });
  });

  // ---- 品目の画像（第29.6.4節） ----

  /**
   * 品目の画像を入れる（入れ直すと置き換える）。本文は multipart の `image`（長辺 1600 の JPEG か PNG。2 MB まで）と
   * `thumb`（一覧の縮小。100 KB まで）。どちらも画面で縮めてから送る。在庫管理を使える人なら誰でも入れられる。
   */
  app.put('/items/:id/photo', async (c) => {
    const { tenant, user } = c.get('ctx');
    const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const image = form['image'];
    const thumb = form['thumb'];
    if (!(image instanceof File) || !(thumb instanceof File)) return c.json({ error: '画像を選んでください' }, 400);
    if (image.size > ITEM_IMAGE_LIMITS.imageBytes || thumb.size > ITEM_IMAGE_LIMITS.thumbBytes) return c.json({ error: '画像が大きすぎます（2 MB まで）' }, 413);
    const res = await service.setPhoto(tenant.id, user.id, c.req.param('id'),
      new Uint8Array(await image.arrayBuffer()), new Uint8Array(await thumb.arrayBuffer()));
    if ('error' in res) return c.json({ error: res.error }, res.error === '品目が見つかりません' ? 404 : 400);
    return c.json({ item: res.item });
  });

  /** 品目の画像を外す。 */
  app.delete('/items/:id/photo', async (c) => {
    const { tenant, user } = c.get('ctx');
    const res = await service.removePhoto(tenant.id, user.id, c.req.param('id'));
    if ('error' in res) return c.json({ error: res.error }, 404);
    return c.json({ item: res.item });
  });

  /**
   * 品目の画像（`?size=s` で一覧の縮小）。在庫管理を使える人が見る。
   *
   * @remarks 画面に埋め込むため inline で返すが、スクリプトは動かさない（CSP と nosniff）。入れ直すと画面の URL の `v=` が変わる
   */
  app.get('/items/:id/photo', async (c) => {
    const { tenant } = c.get('ctx');
    const got = await service.photo(tenant.id, c.req.param('id'), c.req.query('size') === 's' ? 's' : undefined);
    if (!got) return c.json({ error: '画像はありません' }, 404);
    return new Response(Buffer.from(got.bytes), {
      headers: {
        'content-type': got.mime,
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': 'private, max-age=86400',
      },
    });
  });

  // ---- 品目の削除（第29.6.3節、Q-252） ----

  /** 削除した直後の品目（「取り消す」を受けるため。削除した人と時刻・削除する前の品目。1 時間で忘れる）。 */
  const recentDeletions = new Map<string, { tenantId: string; userId: string; at: number; item: InventoryItem; purged: boolean }>();
  const DELETE_UNDO_MS = 60 * 60_000;
  /** 削除して、取り消せるように覚える。 */
  const deleteAndRemember = async (tenantId: string, userId: string, id: string) => {
    const res = await service.deleteItem(tenantId, userId, id);
    if ('error' in res) return res;
    const cutoff = Date.now() - DELETE_UNDO_MS;
    for (const [k, v] of recentDeletions) if (v.at < cutoff) recentDeletions.delete(k);
    recentDeletions.set(id, { tenantId, userId, at: Date.now(), item: res.item, purged: res.purged });
    return res;
  };

  /**
   * 品目を削除する（管理者）。在庫が 0 で、取り置き・入荷待ちの発注が無いときだけ。記録の無い品目は行ごと消し、
   * 記録のある品目は記録を残してどこにも出さない。バーコードは外す。確かめの画面は挟まず、直後に「取り消す」で戻せる。
   */
  app.delete('/items/:id', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!isAdmin(c)) return c.json({ error: '品目を削除できるのは管理者です' }, 403);
    const res = await deleteAndRemember(tenant.id, user.id, c.req.param('id'));
    if ('error' in res) return c.json({ error: res.error }, res.error === '品目が見つかりません' ? 404 : 400);
    return c.json({ ok: true, name: res.item.name, purged: res.purged });
  });

  /** 削除した直後の品目を元に戻す（削除した本人が 1 時間のうち）。ほかの品目に付いたバーコードは戻さず、返す。 */
  app.post('/items/:id/restore', async (c) => {
    const { tenant, user } = c.get('ctx');
    const id = c.req.param('id');
    const rec = recentDeletions.get(id);
    if (!rec || rec.tenantId !== tenant.id || rec.userId !== user.id || Date.now() - rec.at > DELETE_UNDO_MS) {
      return c.json({ error: '取り消せるのは、自分が削除した直後（1 時間のうち）の品目だけです' }, 400);
    }
    recentDeletions.delete(id);
    const res = await service.restoreItem(tenant.id, user.id, rec.item, rec.purged);
    return c.json(res);
  });

  /** 品目を止める・使うに戻す（管理者。第29.16節）。 */
  app.put('/items/:id/status', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!isAdmin(c)) return c.json({ error: '品目を止められるのは管理者です' }, 403);
    const body = await c.req.json().catch(() => ({})) as { status?: unknown };
    if (body.status !== 'active' && body.status !== 'stopped') return c.json({ error: 'status は active か stopped です' }, 400);
    const res = await service.setItemStatus(tenant.id, user.id, c.req.param('id'), body.status);
    if ('error' in res) return c.json({ error: res.error }, 400);
    return c.json({ ok: true });
  });

  /** 品目からバーコードを外す。 */
  app.delete('/items/:id/codes/:code', async (c) => {
    const { tenant } = c.get('ctx');
    await service.removeCode(tenant.id, c.req.param('id'), c.req.param('code'));
    return c.json({ ok: true });
  });

  /** 読んだバーコード・QR の値から、品目か棚を引く（第29.11節）。 */
  app.get('/lookup', async (c) => {
    const { tenant } = c.get('ctx');
    const code = (c.req.query('code') ?? '').slice(0, 200);
    if (!code) return c.json({ error: 'code を入れてください' }, 400);
    return c.json(await service.lookup(tenant.id, code));
  });

  // ---- スマホでバーコードを読んで品目を登録する（第29.11.2節、Q-250） ----

  /** 登録した直後の品目（「取り消す」を受けるため。作った人と時刻。1 時間で忘れる）。 */
  const recentRegistrations = new Map<string, { tenantId: string; userId: string; at: number }>();
  const REGISTER_UNDO_MS = 60 * 60_000;
  /** 名前を比べる形（空白と全角・半角の違いを無くす）。 */
  const nameKey = (v: string) => v.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

  /**
   * バーコードを読んで品目を登録する（第29.11.2節）。**読んだだけでは作らない。** 知っているバーコードなら品目を返すだけ。
   * 知らなければ JAN で商品名を調べて「作る案」（`proposal`）を返し、画面で名前・区分・単位・いまの数を整えて「決定」したときに
   * `create: true` で作る。作る前に同じ名前でバーコードの無い品目があれば、作らずに候補（`similar`）を返す。
   *
   * 本文: `code`（読んだ値）・`name`（見つからなかったとき・名前を直したとき）・`force`（同じ名前があっても別の品目として作る）・
   * `create`（作る）。作るときは `kind`・`unit`・`price`（販売品）・`category`・`maker`（JAN で見つかったメーカー）・`qty`（いまの数。入庫として記録）・`locationId`（棚）も受ける
   */
  app.post('/register', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const raw = (str(b['code']) ?? '').trim().slice(0, 200);
    if (!raw) return c.json({ error: 'バーコードを読んでください' }, 400);
    const looked = await service.lookup(tenant.id, raw);
    if (looked.location) return c.json({ kind: 'location', location: looked.location });
    const items = await service.list(tenant.id, { includeStopped: true });
    if (looked.item) return c.json({ kind: 'known', item: items.find((i) => i.id === looked.item!.id) ?? looked.item });
    const code = looked.parsed.code;
    const create = b['create'] === true;
    let name = (str(b['name']) ?? '').trim().slice(0, 100);
    let category = (str(b['category']) ?? '').trim().slice(0, 40);
    let maker = (str(b['maker']) ?? '').trim().slice(0, 100);
    if (!name) {
      if (create) return c.json({ error: '品名を入れてください' }, 400);
      // JAN・GTIN なら商品名を Web で調べる（外へ渡すのはバーコードの数字だけ）
      const digits = code.replace(/\D/g, '');
      const jan = looked.parsed.kind !== 'other' || /^\d{8,14}$/.test(digits)
        ? await deps.inventory.jan.lookup(tenant.id, digits).catch(() => ({ found: false as const }))
        : { found: false as const };
      if (!jan.found || !('name' in jan) || !jan.name) return c.json({ kind: 'notFound', code });
      name = jan.name.slice(0, 100);
      category = ('category' in jan && jan.category) ? String(jan.category).slice(0, 40) : '';
      maker = ('maker' in jan && jan.maker) ? String(jan.maker).slice(0, 100) : '';
    }
    // 同じ名前（または名前を含み合う）でバーコードの無い品目があれば、作らずに結び付けを先に出す（二重に作らないため）
    if (b['force'] !== true) {
      const k = nameKey(name);
      const similar = items.filter((i) => i.status === 'active' && i.codes.length === 0 && k.length >= 2
        && (nameKey(i.name) === k || nameKey(i.name).includes(k) || k.includes(nameKey(i.name)))).slice(0, 5);
      if (similar.length) return c.json({ kind: 'similar', code, name, category, maker, similar });
    }
    // 決定されるまでは作らない（画面で名前・区分・単位・いまの数を整えてもらう）
    if (!create) return c.json({ kind: 'proposal', code, name, category, maker });
    const input = itemInput(b);
    const res = await service.createItem(tenant.id, user.id, {
      name, category, maker, kind: input.kind ?? 'supply', unit: (input.unit ?? '').trim() || '個', codes: [code],
      ...(input.price !== undefined ? { price: input.price } : {}),
    }, null);
    if ('error' in res) return c.json({ error: res.error }, 400);
    recentRegistrations.set(res.item.id, { tenantId: tenant.id, userId: user.id, at: Date.now() });
    // いまの数は棚を付けて入庫として記録する（読んだ棚があればその棚）
    const qty = numOrNull(b['qty']);
    if (qty && qty > 0) {
      const moved = await service.recordMove(tenant.id, user.id, {
        kind: 'in', itemId: res.item.id, qty, unit: 'unit', reason: 'はじめの数', source: 'manual',
        ...(str(b['locationId']) ? { locationId: str(b['locationId'])! } : {}),
      });
      if (!moved.ok) return c.json({ kind: 'created', item: res.item, maker, warning: `品目は登録しましたが、いまの数を入れられませんでした: ${moved.error}` }, 201);
      return c.json({ kind: 'created', item: moved.item ?? res.item, maker }, 201);
    }
    return c.json({ kind: 'created', item: res.item, maker }, 201);
  });

  /**
   * 登録した直後の品目を取り消す（作った本人が 1 時間のうちだけ）。入れた数を戻し（その日のうちの取り消し）、品目を削除する
   * （止めるとバーコードが残り、読み直すと「登録済み」と出るため。第29.6.3節）。
   */
  app.post('/register/:id/undo', async (c) => {
    const { tenant, user } = c.get('ctx');
    const id = c.req.param('id');
    const rec = recentRegistrations.get(id);
    if (!rec || rec.tenantId !== tenant.id || rec.userId !== user.id || Date.now() - rec.at > REGISTER_UNDO_MS) {
      return c.json({ error: '取り消せるのは、自分が登録した直後（1 時間のうち）の品目だけです' }, 400);
    }
    const moves = await service.history(tenant.id, { itemId: id, limit: 50 });
    const reversed = new Set(moves.map((m) => m.reversalOf).filter(Boolean));
    for (const m of moves) {
      if (m.reversalOf || reversed.has(m.id) || m.createdBy !== user.id) continue;
      const r = await service.undo(tenant.id, user.id, m.id);
      if (!r.ok) return c.json({ error: r.error }, 400);
    }
    const res = await deleteAndRemember(tenant.id, user.id, id);
    if ('error' in res) return c.json({ error: res.error }, 400);
    recentRegistrations.delete(id);
    return c.json({ ok: true });
  });

  /** 場所を足す。 */
  app.post('/locations', async (c) => {
    const { tenant } = c.get('ctx');
    const body = await c.req.json().catch(() => ({})) as { warehouse?: unknown; shelf?: unknown };
    const res = await service.addLocation(tenant.id, str(body.warehouse) ?? '', str(body.shelf) ?? '');
    if ('error' in res) return c.json({ error: res.error }, 400);
    return c.json({ location: res }, 201);
  });

  /** 場所を外す（管理者。在庫が残っていれば外せない）。 */
  app.delete('/locations/:id', async (c) => {
    const { tenant, user } = c.get('ctx');
    if (!isAdmin(c)) return c.json({ error: '場所を外せるのは管理者です' }, 403);
    const res = await service.removeLocation(tenant.id, user.id, c.req.param('id'));
    if ('error' in res) return c.json({ error: res.error }, 400);
    return c.json({ ok: true });
  });

  /**
   * 入出庫を記録する（第29.9節）。`lotScanned` はバーコードから読んだロット（出庫。第29.25.2節）。
   * 答えの `nearer` は、先に使うはずで残っているロット（文は `warnings` にも入る）。
   */
  app.post('/moves', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const kind = str(b['kind']) as InventoryMoveKind | undefined;
    if (!kind || !['in', 'out', 'transfer', 'adjust'].includes(kind)) return c.json({ error: '記録の種類が正しくありません' }, 400);
    const input: MoveInput = {
      kind, itemId: str(b['itemId']) ?? '', qty: typeof b['qty'] === 'number' ? b['qty'] : Number(b['qty']),
      unit: b['unit'] === 'pack' ? 'pack' : 'unit',
      ...(str(b['locationId']) ? { locationId: str(b['locationId'])! } : {}),
      // 棚を開いていないスマホは、最後に開いた棚の倉庫だけを送る（第29.25.3節）
      ...(str(b['warehouse']) ? { warehouse: str(b['warehouse'])! } : {}),
      ...(str(b['toLocationId']) ? { toLocationId: str(b['toLocationId'])! } : {}),
      ...(str(b['lot']) ? { lot: str(b['lot'])!, ...(b['lotScanned'] === true ? { lotScanned: true } : {}) } : {}),
      ...(str(b['expiresOn']) ? { expiresOn: str(b['expiresOn'])! } : {}),
      ...(str(b['reason']) ? { reason: str(b['reason'])! } : {}),
      // 出庫の用途（第29.9.1節）。省けばその品目の既定
      ...(kind === 'out' && str(b['purpose']) ? { purpose: str(b['purpose']) as InventoryOutPurpose } : {}),
      source: 'manual',
    };
    const res = await service.recordMove(tenant.id, user.id, input);
    if (!res.ok) return c.json({ error: res.error }, res.error === '品目が見つかりません' ? 404 : 400);
    return c.json(res, 201);
  });

  /**
   * 使わずに 1 つ開ける（開封後の期限のある品目。第29.8.1節）。本文の `locationId`・`lot` は任意（省けば使う順で決める）。
   * 使うときは自動で開けるので、これは溶かしておく・先に開けておくときに使う
   */
  app.post('/items/:id/open', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const res = await service.openPack(tenant.id, user.id, {
      itemId: c.req.param('id'),
      ...(str(b['locationId']) ? { locationId: str(b['locationId'])! } : {}),
      ...(str(b['lot']) ? { lot: str(b['lot'])! } : {}),
    });
    if (!res.ok) return c.json({ error: res.error }, res.error === '品目が見つかりません' ? 404 : 400);
    return c.json(res, 201);
  });

  /** 開封品の期限を直す（本文の `expiresAt` は ISO の日時。元のロットの使用期限より後にはできない。第29.8.1節）。 */
  app.put('/lots/:id/expiry', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const res = await service.setOpenedExpiry(tenant.id, user.id, c.req.param('id'), str(b['expiresAt']) ?? '');
    if (!res.ok) return c.json({ error: res.error }, res.error === 'ロットが見つかりません' ? 404 : 400);
    return c.json(res);
  });

  /** 自分の記録を、その日のうちなら取り消す（逆の記録を足す。第29.9節）。 */
  app.post('/moves/:id/undo', async (c) => {
    const { tenant, user } = c.get('ctx');
    const res = await service.undo(tenant.id, user.id, c.req.param('id'));
    if (!res.ok) return c.json({ error: res.error }, 400);
    return c.json(res, 201);
  });

  /** 入出庫の記録（新しい順）。 */
  app.get('/moves', async (c) => {
    const { tenant } = c.get('ctx');
    const day = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
    const from = day(c.req.query('from'));
    const to = day(c.req.query('to'));
    const moves = await service.history(tenant.id, {
      ...(c.req.query('itemId') ? { itemId: c.req.query('itemId')! } : {}),
      ...(from ? { since: new Date(`${from}T00:00:00+09:00`).toISOString() } : {}),
      ...(to ? { until: new Date(new Date(`${to}T00:00:00+09:00`).getTime() + 86_400_000).toISOString() } : {}),
      limit: Math.min(500, Math.max(1, Number(c.req.query('limit')) || 200)),
    });
    return c.json({ moves });
  });

  // ---- 仕入先と見張り（第29.4.1節・第29.14節） ----

  /** 仕入先の一覧。 */
  app.get('/suppliers', async (c) => {
    const { tenant } = c.get('ctx');
    return c.json({ suppliers: await service.suppliers(tenant.id) });
  });

  /** 仕入先を足す（`id` があれば直す）。 */
  app.post('/suppliers', async (c) => {
    const { tenant } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const res = await service.saveSupplier(tenant.id, {
      ...(str(b['id']) ? { id: str(b['id'])! } : {}),
      ...(str(b['name']) !== undefined ? { name: str(b['name'])! } : {}),
      ...(b['method'] === 'mail' || b['method'] === 'web' || b['method'] === 'phone' ? { method: b['method'] } : {}),
      ...(str(b['contact']) !== undefined ? { contact: str(b['contact'])! } : {}),
      ...(numOrNull(b['leadDays']) !== undefined ? { leadDays: numOrNull(b['leadDays'])! } : {}),
      ...(str(b['note']) !== undefined ? { note: str(b['note'])! } : {}),
      ...(b['status'] === 'active' || b['status'] === 'stopped' ? { status: b['status'] } : {}),
    });
    if ('error' in res) return c.json({ error: res.error }, 400);
    return c.json({ supplier: res });
  });

  /**
   * 納品書から入庫する（第29.9節）。写真か PDF を受け取り、読み取って品目に照らせた行を入庫にし、照らせない行を返す。
   *
   * @remarks 納品書のファイルは会社のファイルとして残し、入出庫の記録の元（source_id）にする。金額は読まない
   */
  app.post('/slips', async (c) => {
    const { tenant, user } = c.get('ctx');
    const form = await c.req.parseBody();
    const f = form['file'];
    if (!(f instanceof File)) return c.json({ error: '納品書の写真か PDF を選んでください' }, 400);
    if (f.size > MAX_FILE_BYTES) return c.json({ error: 'ファイルが大きすぎます（10 MB まで）' }, 413);
    const bytes = new Uint8Array(await f.arrayBuffer());
    const kind = detectKind(f.name || 'slip.jpg', bytes);
    if (!kind || !['png', 'jpeg', 'webp', 'pdf'].includes(kind)) return c.json({ error: '納品書の写真（PNG・JPEG・WebP）か PDF を選んでください' }, 400);
    const saved = await saveFile(deps.repo, deps.files, {
      tenantId: tenant.id, ownerUserId: user.id, name: f.name || '納品書', kind, bytes, origin: 'upload', runId: null,
    });
    const locationId = str(form['locationId']);
    const res = await service.receiveSlip(tenant.id, user.id, { bytes, mimeType: MIME[kind], sourceId: saved.id }, locationId || undefined);
    return c.json({ ...res, fileId: saved.id }, res.read.ok ? 201 : 422);
  });

  /**
   * 発注を始める（第29.14節）。メールで受ける仕入先なら、付属の業務「発注の下書き」を起こす（送るのは本人の承認のあと）。
   * Web・電話の仕入先は、発注の画面の URL か電話番号と、伝える内容を返す。
   */
  app.post('/orders', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as { supplierId?: unknown; lines?: unknown };
    const suppliers = await service.suppliers(tenant.id);
    const supplier = suppliers.find((s) => s.id === str(b.supplierId));
    if (!supplier) return c.json({ error: '仕入先を選んでください' }, 400);
    const items = new Map((await service.list(tenant.id)).map((i) => [i.id, i]));
    const picked = (Array.isArray(b.lines) ? b.lines : []).flatMap((l) => {
      const o = l as { itemId?: unknown; qty?: unknown };
      const item = items.get(str(o.itemId) ?? '');
      const qty = typeof o.qty === 'number' ? o.qty : Number(o.qty);
      return item && Number.isFinite(qty) && qty > 0 ? [{ item, qty }] : [];
    });
    if (picked.length === 0) return c.json({ error: '発注する品目と数を選んでください' }, 400);
    const lines = picked.map(({ item, qty }) => `${item.name}${item.sku ? `（品番 ${item.sku}）` : ''}: ${orderQuantityText(item, qty)}`);
    if (supplier.method === 'mail' && !supplier.contact) return c.json({ error: `仕入先「${supplier.name}」のメールアドレスがありません。仕入先に登録してください` }, 400);
    const view = supplier.method === 'mail' ? await deps.tenantView(tenant.id) : null;
    const def = view?.resolve(INVENTORY_ORDER.id, INVENTORY_ORDER.version);
    if (view && (!def || !view.isAvailable(INVENTORY_ORDER.id))) return c.json({ error: '発注の下書きの業務を使えません（Google と接続していないか、業務を止めています）' }, 409);
    // 同じ仕入先の発注のメールが承認待ちなら、重ねて作らない（同じ発注を二度送らないため）
    if (supplier.method === 'mail') {
      const waiting = (await service.orders(tenant.id, { open: true })).find((o) => o.status === 'pending' && o.supplierId === supplier.id && o.runId);
      if (waiting) return c.json({ error: `${supplier.name}への発注のメール（${waiting.number}）が承認待ちです。秘書のキャンバス（時間がたったものは承認トレイ）で確かめてください`, orderId: waiting.id }, 409);
    }
    // 決裁の基準で任せた額を超えていれば、社長が決めることを画面に書き添える（止めない。第63.18.9節）。分かっている仕入価格だけで数え、額は返さない
    const cost = picked.reduce((n, { item, qty }) => n + (item.purchasePrice ?? 0) * qty * (item.purchaseTaxIncluded ? 1 : 1 + item.taxRate / 100), 0);
    const note = cost > 0 && await deps.companyRules.presidentDecides(tenant.id, cost).catch(() => false) ? { note: 'この額は、会社の決まりでは社長が決めます' } : {};
    // 発注を記録し（メールは承認待ち・Web と電話は発注待ち。発注待ちがあれば出し直す）、発注書を作る（第29.14.4節・第29.14.5節）
    const order = await service.createOrder(tenant.id, user.id, { supplierId: supplier.id, lines: picked.map((p) => ({ itemId: p.item.id, qty: p.qty })), status: 'pending' });
    if ('error' in order) return c.json(order, 400);
    const sheet = await createOrderSheet({ repo: deps.repo, files: deps.files }, tenant.id, user.id, order, items).catch(() => null);
    if (sheet) await service.attachToOrder(tenant.id, order.id, { fileId: sheet.id });
    if (supplier.method !== 'mail' || !def) {
      return c.json({ method: supplier.method, contact: supplier.contact, supplier: supplier.name, text: lines.join('\n'), orderId: order.id, number: order.number, fileId: sheet?.id ?? null, revised: !!order.revised, ...note });
    }
    const { runId } = await enqueueJob(deps.repo, {
      tenantId: tenant.id, requestedBy: user.id, def, origin: 'menu', actor: { type: 'user', id: user.id },
      input: {
        request: `${supplier.name}へ発注する`, supplier: supplier.name, to: supplier.contact, lines: lines.join('\n'), number: order.number,
        ...(sheet ? { attachment: sheet.id } : {}),
      },
    });
    await service.attachToOrder(tenant.id, order.id, { runId });
    return c.json({ method: 'mail', runId, supplier: supplier.name, orderId: order.id, number: order.number, fileId: sheet?.id ?? null, ...note }, 201);
  });

  /**
   * 発注の一覧（新しい順。`open=1` で発注前・承認待ち・入荷待ち・一部入荷だけ。第29.14.4節）。
   * `offset` から 50 件ずつのページで返し、`total` は同じ絞り込みでのすべての数（仕様書 第6.8節 原則 u14）。
   */
  app.get('/orders', async (c) => {
    const { tenant } = c.get('ctx');
    const open = c.req.query('open') === '1';
    // 一覧を読むときに承認待ちを実行の結果に合わせるので、数はそのあとに数える
    const orders = await service.orders(tenant.id, { open, limit: PAGE, offset: offsetOf(c.req.query('offset')) });
    const total = await service.countOrders(tenant.id, { open });
    /*
      発注待ち（まだ発注していない・承認待ち）は、ページに関係なくすべてを添える。画面が「その仕入先の発注待ちがあるか」を
      ページの中だけで見ると、閉じていない発注が 50 件を超えたときに出し直しの判定が外れるため（第6.8節 原則 u14）
    */
    const pending = open
      ? (await service.orders(tenant.id, { open: true, limit: PENDING_SCAN })).filter((o) => o.status === 'pending')
        .map((o) => ({ id: o.id, number: o.number, supplierId: o.supplierId }))
      : [];
    return c.json({ orders, total, pending });
  });

  /** Web・電話の発注を「発注した」にする（入荷待ち）。 */
  app.post('/orders/:id/ordered', async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await service.markOrdered(tenant.id, user.id, c.req.param('id'));
    return 'error' in r ? c.json(r, r.error === '発注が見つかりません' ? 404 : 400) : c.json({ order: r });
  });

  /** 発注を取り消す（社内の記録だけ。仕入先には何も送らない）。 */
  app.post('/orders/:id/cancel', async (c) => {
    const { tenant, user } = c.get('ctx');
    const r = await service.cancelOrder(tenant.id, user.id, c.req.param('id'));
    return 'error' in r ? c.json(r, r.error === '発注が見つかりません' ? 404 : 400) : c.json({ order: r });
  });

  /** 発注書の PDF（在庫管理を使える人なら開ける。第29.14.5節）。 */
  app.get('/orders/:id/sheet', async (c) => {
    const { tenant } = c.get('ctx');
    const o = await service.order(tenant.id, c.req.param('id'));
    if (!o?.fileId) return c.json({ error: '発注書が見つかりません' }, 404);
    const bytes = await deps.files.get(tenant.id, o.fileId);
    if (!bytes) return c.json({ error: '発注書が見つかりません' }, 404);
    c.header('content-type', 'application/pdf');
    c.header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(`発注書_${o.number}.pdf`)}`);
    return c.body(bytes as unknown as ArrayBuffer);
  });

  // ---- 予約との引き当て（第29.13節） ----

  /** 予約と取り置きの一覧（昨日から先。始まる順）。 */
  app.get('/bookings', async (c) => {
    const { tenant } = c.get('ctx');
    // 日本時間の今日の 0 時。これより前に始まって取り置いたままの予約は「日を過ぎた取り置き」
    const todayStart = new Date(Date.parse(`${new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)}T00:00:00+09:00`)).toISOString();
    const [bookings, attention] = await Promise.all([
      deps.inventory.bookings.list(tenant.id, { from: todayStart, limit: 300 }),
      deps.inventory.bookings.attention(tenant.id, todayStart),
    ]);
    return c.json({ bookings, overdue: attention.overdue, unmapped: attention.unmapped });
  });

  /** 画面で取り置く（品目・数・日時・予約番号）。 */
  app.post('/bookings', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const res = await deps.inventory.bookings.hold(tenant.id, user.id, {
      itemId: str(b['itemId']) ?? '', qty: typeof b['qty'] === 'number' ? b['qty'] : Number(b['qty'] ?? 1),
      startsAt: toInstant(str(b['startsAt']) ?? ''), externalId: str(b['externalId']), menu: str(b['menu']), source: 'screen',
    });
    if ('error' in res) return c.json({ error: res.error }, 400);
    return c.json({ booking: res }, 201);
  });

  /** 予約で使った（取り置きを使用の記録にする）。 */
  app.post('/bookings/:id/use', async (c) => {
    const { tenant, user } = c.get('ctx');
    const res = await deps.inventory.bookings.consume(tenant.id, user.id, c.req.param('id'));
    if ('error' in res) return c.json({ error: res.error }, 400);
    return c.json({ booking: res });
  });

  /** 予約の取り置きを取り消す（来なかった・取り消し）。 */
  app.post('/bookings/:id/cancel', async (c) => {
    const { tenant } = c.get('ctx');
    const res = await deps.inventory.bookings.cancel(tenant.id, c.req.param('id'));
    if ('error' in res) return c.json({ error: res.error }, 400);
    return c.json({ booking: res });
  });

  /** メニューで使う品目を覚える（`items` が空なら「在庫を使わない」）。まだ取り置いていない同じメニューの予約にも引き当てる。 */
  app.post('/menus', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as { menu?: unknown; items?: unknown };
    const menu = str(b.menu) ?? '';
    if (!menu.trim()) return c.json({ error: 'メニューの名前を入れてください' }, 400);
    const items = (Array.isArray(b.items) ? b.items : []).flatMap((x) => {
      const o = x as { itemId?: unknown; qty?: unknown };
      const qty = Number(o.qty ?? 1);
      return typeof o.itemId === 'string' && Number.isFinite(qty) && qty > 0 ? [{ itemId: o.itemId, qty }] : [];
    });
    const applied = await deps.inventory.bookings.teachMenu(tenant.id, user.id, menu, items);
    return c.json({ ok: true, applied });
  });

  /** 見張りの結果（無くなる見込み・残りわずか・使用期限・発注の案。急ぐ順）。 */
  app.get('/forecast', async (c) => {
    const { tenant } = c.get('ctx');
    return c.json({ rows: await service.forecast(tenant.id) });
  });

  // ---- 拠点の間の移動の案（第29.25.3節） ----

  /** 移動の案（渡す倉庫と受け取る倉庫の組ごと）と、「この間では移さない」にした組。倉庫が 1 つの会社ではいつも空。 */
  app.get('/transfers', async (c) => {
    const { tenant } = c.get('ctx');
    return c.json(await service.transferPlan(tenant.id));
  });

  /**
   * 案のとおりに「移した」と記録する。`lines` は直した数（使う単位）、`since` は案を出した時刻。
   * 取り消しは `POST /moves/:id/undo`（答えの `moveId`。組ごと戻る）。
   */
  app.post('/transfers', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const lines = Array.isArray(b['lines']) ? b['lines'].flatMap((l) => {
      const o = (l ?? {}) as Record<string, unknown>;
      return typeof o['itemId'] === 'string' ? [{ itemId: o['itemId'], qty: Number(o['qty']) }] : [];
    }) : undefined;
    const res = await service.recordTransfers(tenant.id, user.id, {
      from: str(b['from']) ?? '', to: str(b['to']) ?? '', ...(lines ? { lines } : {}), ...(str(b['since']) ? { since: str(b['since'])! } : {}),
    });
    return res.ok ? c.json({ ok: true, moveId: res.moveId }, 201) : c.json({ error: res.error }, 400);
  });

  /** 倉庫の組を「この間では移さない」にする（`skip` が false なら戻す）。 */
  app.put('/transfers/skip', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    if (typeof b['skip'] !== 'boolean') return c.json({ error: 'skip を true か false で入れてください' }, 400);
    const res = await service.skipTransfer(tenant.id, user.id, { from: str(b['from']) ?? '', to: str(b['to']) ?? '' }, b['skip']);
    return 'error' in res ? c.json(res, 400) : c.json(res);
  });

  /** スマホ用のページを開く QR（SVG。パソコンの画面の「スマホで開く」。第29.11.1節）。 */
  app.get('/mobile-qr.svg', async (c) => {
    const url = `${tenantOrigin(c.req.header('origin'), c.req.header('host'))}${MOBILE_INVENTORY_PATH}`;
    const svg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
    c.header('Content-Type', 'image/svg+xml');
    c.header('Cache-Control', 'no-store');
    return c.body(svg);
  });

  /** 棚のラベル（QR）を A4 に並べた PDF（第29.7節）。`ids` を省けば、すべての場所。 */
  app.get('/locations/labels.pdf', async (c) => {
    const { tenant } = c.get('ctx');
    const ids = (c.req.query('ids') ?? '').split(',').filter(Boolean);
    const all = await service.locations(tenant.id);
    const chosen = ids.length ? all.filter((l) => ids.includes(l.id)) : all;
    if (chosen.length === 0) return c.json({ error: '場所がありません' }, 404);
    const bytes = await renderShelfLabels(chosen, tenantOrigin(c.req.header('origin'), c.req.header('host')));
    c.header('Content-Type', 'application/pdf');
    c.header('Content-Disposition', `attachment; filename="shelf-labels.pdf"`);
    return c.body(bytes as unknown as ArrayBuffer);
  });

  // ---- 棚卸し（第29.10節） ----

  /** 開いている棚卸し（無ければ `count: null`）と、最近の棚卸し。 */
  app.get('/counts', async (c) => {
    const { tenant } = c.get('ctx');
    const open = await service.openCount(tenant.id);
    return c.json({ open: open ? await service.countView(tenant.id, open.id) : null, recent: await service.store.listCounts(tenant.id, 10) });
  });

  /** 棚卸しを始める（開いていれば、それを続ける）。 */
  app.post('/counts', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as { scope?: unknown; value?: unknown };
    const kind = b.scope === 'location' || b.scope === 'category' ? b.scope : 'all';
    const res = await service.startCount(tenant.id, user.id, { kind, value: str(b.value) });
    if ('error' in res) return c.json({ error: res.error }, 400);
    return c.json({ view: await service.countView(tenant.id, res.count.id), created: res.created }, res.created ? 201 : 200);
  });

  app.get('/counts/:id', async (c) => {
    const { tenant } = c.get('ctx');
    const view = await service.countView(tenant.id, c.req.param('id'));
    if (!view) return c.json({ error: '棚卸しが見つかりません' }, 404);
    return c.json(view);
  });

  /** 数える（読むたびに 1 つ足す・数を足す・数え直して置き換える）。 */
  app.post('/counts/:id/lines', async (c) => {
    const { tenant, user } = c.get('ctx');
    const b = await c.req.json().catch(() => ({})) as Record<string, unknown>;
    const res = await service.recordCount(tenant.id, user.id, c.req.param('id'), {
      itemId: str(b['itemId']) ?? '', qty: typeof b['qty'] === 'number' ? b['qty'] : Number(b['qty'] ?? 1),
      mode: b['mode'] === 'set' ? 'set' : 'add', unit: b['unit'] === 'pack' ? 'pack' : 'unit',
      ...(str(b['locationId']) ? { locationId: str(b['locationId'])! } : {}),
      ...(str(b['lot']) ? { lot: str(b['lot'])! } : {}),
      ...(str(b['expiresOn']) ? { expiresOn: str(b['expiresOn'])! } : {}),
    });
    if ('error' in res) return c.json({ error: res.error }, 400);
    return c.json(res, 201);
  });

  /** 差の大きい品目の、考えられる理由（秘書の推測）。 */
  app.post('/counts/:id/explain', async (c) => {
    const { tenant } = c.get('ctx');
    return c.json({ text: await service.explainCount(tenant.id, c.req.param('id')) });
  });

  /** 確定する（始めた人と管理者）。差の分を調整にし、数えていない行は 0 にしない。 */
  app.post('/counts/:id/close', async (c) => {
    const { tenant, user } = c.get('ctx');
    const res = await service.closeCount(tenant.id, user.id, c.req.param('id'), isAdmin(c));
    if ('error' in res) return c.json({ error: res.error }, res.error.includes('できるのは') ? 403 : 400);
    return c.json(res);
  });

  /** やめる（始めた人と管理者）。帳簿は変えない。 */
  app.post('/counts/:id/cancel', async (c) => {
    const { tenant, user } = c.get('ctx');
    const res = await service.cancelCount(tenant.id, user.id, c.req.param('id'), isAdmin(c));
    if ('error' in res) return c.json({ error: res.error }, res.error.includes('できるのは') ? 403 : 400);
    return c.json(res);
  });

  /** 棚卸しの結果を CSV で書き出す（監査ログに残す）。 */
  app.get('/counts/:id/export', async (c) => {
    const { tenant, user } = c.get('ctx');
    const table = await service.countRows(tenant.id, user.id, c.req.param('id'));
    if (!table) return c.json({ error: '棚卸しが見つかりません' }, 404);
    const bytes = await renderSheet('棚卸し', table.columns, table.rows, 'csv');
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="stocktake-${new Date().toISOString().slice(0, 10)}.csv"`);
    return c.body(bytes as unknown as ArrayBuffer);
  });

  /** CSV・Excel から品目を取り込む（第29.6節）。列の見出しは AI が読む。 */
  app.post('/import', async (c) => {
    const { tenant, user } = c.get('ctx');
    const form = await c.req.parseBody();
    const f = form['file'];
    if (!(f instanceof File)) return c.json({ error: 'ファイルを選んでください' }, 400);
    if (f.size > IMPORT_MAX_BYTES) return c.json({ error: 'ファイルが大きすぎます（5 MB まで）' }, 413);
    const bytes = new Uint8Array(await f.arrayBuffer());
    const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
    const kind = zip || /\.xlsx$/i.test(f.name) ? 'xlsx' : 'csv';
    let rows;
    try {
      rows = (await readSheet(bytes, kind, { maxRows: IMPORT_MAX_ROWS + 1 })).rows;
    } catch {
      return c.json({ error: '表として読めませんでした（CSV か Excel のファイルを選んでください）' }, 400);
    }
    if (rows.length < 2) return c.json({ error: '見出しの行と、品目の行が要ります' }, 400);
    return c.json(await service.importRows(tenant.id, user.id, rows, { withPurchase: isAdmin(c) }));
  });

  /** 品目と数を CSV・Excel で書き出す（監査ログに残す）。 */
  app.get('/export', async (c) => {
    const { tenant, user } = c.get('ctx');
    const format = c.req.query('format') === 'xlsx' ? 'xlsx' : 'csv';
    const { columns, rows } = await service.exportRows(tenant.id, user.id, { withPurchase: isAdmin(c) });
    const bytes = await renderSheet('在庫', columns, rows, format);
    const date = new Date().toISOString().slice(0, 10);
    c.header('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    c.header('Content-Disposition', `attachment; filename="inventory-${date}.${format}"`);
    return c.body(bytes as unknown as ArrayBuffer);
  });

  /**
   * JAN から商品名を引く（第29.6節、Q-111）。知らないバーコードから品目を作る欄に入れておくため。
   * 見つからない・調べられないときも 200 で `found: false` を返す（品目は空の欄で作れる）
   */
  app.get('/jan/:code', async (c) => {
    const code = c.req.param('code').replace(/\D/g, '').slice(0, 14);
    return c.json(await deps.inventory.jan.lookup(c.get('ctx').tenant.id, code));
  });

  // ---- Web への公開（第29.12節・第29.12.1節。段 5）-------------------------------

  /** 公開の画面を開けるか（管理者で、会社の設定で「Web への公開」が入）。 */
  const publishGate = async (c: { get(k: 'ctx'): AppEnv['Variables']['ctx'] }): Promise<string | null> => {
    if (!isAdmin(c)) return 'Web への公開を決められるのは管理者です';
    const settings = await service.settings(c.get('ctx').tenant.id);
    return settings.features.publish ? null : '会社の設定で「Web への公開」が切られています';
  };
  /** まとまりの状態に、貼るための URL を添える（承認する前は `null`）。 */
  const withUrls = (c: { req: { header(k: string): string | undefined } }, view: PublicationView) => {
    const key = view.publication.key;
    if (!key) return { ...view, urls: null };
    const page = `${tenantOrigin(c.req.header('origin'), c.req.header('host'))}/v1/public/inventory/${key}`;
    return { ...view, urls: { page, data: `${page}.json` } };
  };
  const scopeOf = (body: Record<string, unknown>): InventoryPublicationScope => ({
    itemIds: Array.isArray(body['itemIds']) ? body['itemIds'].filter((x): x is string => typeof x === 'string').slice(0, 5000) : [],
    fields: Array.isArray(body['fields']) ? body['fields'].filter((x): x is InventoryPublicField => x === 'category' || x === 'price' || x === 'maker' || x === 'image') : [],
    showCount: body['showCount'] === true,
    rule: inventoryRuleOf(body['rule']),
  });
  const publisher = deps.inventory.publisher;

  /** 公開のまとまりの一覧（作った順。承認した中身・承認した人と日時・貼るための URL。第29.12.2節）。 */
  app.get('/publications', async (c) => {
    const denied = await publishGate(c);
    if (denied) return c.json({ error: denied }, 403);
    const items = await publisher.list(c.get('ctx').tenant.id, { ensureOne: true });
    return c.json({ items: items.map((v) => withUrls(c, v)), max: INVENTORY_PUBLICATION_MAX });
  });

  /** まとまりを足す（承認する前の形。名前を省けば「公開 N」）。 */
  app.post('/publications', async (c) => {
    const denied = await publishGate(c);
    if (denied) return c.json({ error: denied }, 403);
    const body = await c.req.json<{ name?: unknown }>().catch(() => ({} as { name?: unknown }));
    const res = await publisher.create(c.get('ctx').tenant.id, typeof body.name === 'string' ? body.name : undefined);
    return 'error' in res ? c.json(res, 400) : c.json(withUrls(c, res), 201);
  });

  /** 承認する前の見本。公開されるとおりの中身を返す。 */
  app.post('/publications/preview', async (c) => {
    const denied = await publishGate(c);
    if (denied) return c.json({ error: denied }, 403);
    const res = await publisher.preview(c.get('ctx').tenant.id, scopeOf(await c.req.json().catch(() => ({}))));
    return 'error' in res ? c.json(res, 400) : c.json({ snapshot: res });
  });

  /** まとまりの名前を変える（承認し直さない）。 */
  app.put('/publications/:id/name', async (c) => {
    const denied = await publishGate(c);
    if (denied) return c.json({ error: denied }, 403);
    const body = await c.req.json<{ name?: unknown }>().catch(() => ({} as { name?: unknown }));
    const res = await publisher.rename(c.get('ctx').tenant.id, c.req.param('id'), typeof body.name === 'string' ? body.name : '');
    return 'error' in res ? c.json(res, 400) : c.json(withUrls(c, res));
  });

  /** この内容で公開する（押した管理者が承認者。中身を変えたとき・止めたあとの再開も同じ）。 */
  app.put('/publications/:id', async (c) => {
    const denied = await publishGate(c);
    if (denied) return c.json({ error: denied }, 403);
    const { tenant, user } = c.get('ctx');
    const res = await publisher.approve(tenant.id, user.id, c.req.param('id'), scopeOf(await c.req.json().catch(() => ({}))));
    return 'error' in res ? c.json(res, 400) : c.json(withUrls(c, res));
  });

  /** まとまりの公開を止める。埋め込みのページは「表示できません」になる。 */
  app.post('/publications/:id/stop', async (c) => {
    if (!isAdmin(c)) return c.json({ error: '公開を止められるのは管理者です' }, 403);
    const { tenant, user } = c.get('ctx');
    const res = await publisher.stop(tenant.id, user.id, c.req.param('id'));
    return 'error' in res ? c.json(res, 400) : c.json(withUrls(c, res));
  });

  /** まとまりを削除する（止めてあるものだけ。URL は 404 になる）。 */
  app.delete('/publications/:id', async (c) => {
    if (!isAdmin(c)) return c.json({ error: '公開を削除できるのは管理者です' }, 403);
    const { tenant, user } = c.get('ctx');
    const res = await publisher.remove(tenant.id, user.id, c.req.param('id'));
    return 'error' in res ? c.json(res, 409) : c.json(res);
  });

  // ---- 外部のアプリの在庫の機能（第29.20.1節）の、照らせなかった販売 ----
  const sales = deps.inventory.sales;

  /**
   * 照らせなかった販売の行（在庫管理の利用範囲の人が見て、品目を選べる）。
   * `offset` から 50 件ずつのページで返し、`total` はすべての数（仕様書 第6.8節 原則 u14）。
   */
  app.get('/sales-unmatched', async (c) => {
    const tenantId = c.get('ctx').tenant.id;
    const [items, total] = await Promise.all([
      sales.unmatched(tenantId, { limit: PAGE, offset: offsetOf(c.req.query('offset')) }),
      sales.countUnmatched(tenantId),
    ]);
    return c.json({ items, total });
  });

  /** 照らせなかった行に品目を選び、その時点で記録する。 */
  app.post('/sales-unmatched/:id/resolve', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ itemId?: unknown }>().catch(() => ({} as { itemId?: unknown }));
    if (typeof body.itemId !== 'string') return c.json({ error: '品目を選んでください' }, 400);
    const res = await sales.resolve(tenant.id, user.id, c.req.param('id'), body.itemId);
    return 'error' in res ? c.json(res, 409) : c.json(res);
  });

  return app;
}
