/**
 * @file 宣言で作る拡張機能の表の API（画面が使う。仕様書 第50.4節・第50.5節、ADR-0154）。
 *
 * - `GET /v1/extension-apps` 使える拡張機能のうち、表を持つものと、その表・項目・画面（宣言が無ければ M2Office が決めたもの）。
 *   使っていないので片付けたもの（`tidied`）は、画面が左のメニューに出さない（第50.19.6節）
 * - `GET /v1/extension-apps/{拡張機能}/tables/{表}/records` 見える範囲の記録を探す（検索・絞り込み・並べ替え・ページ送り・合計）
 * - `POST …/records` 足す・`GET …/records/{ID}` 1 件と参照・`PATCH …/records/{ID}` 直す・`DELETE …/records/{ID}` 削除（30 日は戻せる）
 * - `POST …/records/{ID}/restore` 戻す・`GET …/records/{ID}/history` 変えた記録
 * - `POST …/import` 表計算のファイルから取り込む・`GET …/export` 書き出す（CSV・Excel）
 * - `GET /v1/extension-apps/people` 人の項目で選べる利用者
 * - `GET /v1/extension-apps/own` その人が直せる、作った拡張機能と版・`POST /v1/extension-apps/{拡張機能}/share` 全員に出す（管理者）・
 *   `POST /v1/extension-apps/{拡張機能}/rollback` 前の版に戻す（作る・直すは業務「拡張機能を作る」に頼む。第50.8節）
 * - スマホのページ（第50.5.1節）: `GET …/tables/{表}/scan?code=` 読んだ値で記録を引き、使えるボタンを添える・
 *   `POST …/records/{ID}/actions/{番号}` ボタンを押す・`GET /v1/extension-apps/{拡張機能}/manifest.webmanifest` ホーム画面に置くときの manifest・
 *   `GET /v1/extension-apps/{拡張機能}/mobile-qr.svg` スマホで開く QR
 *
 * 足す・直すを書き終えたあとに、変わったときの決まり（第50.6節）が動く（表の処理に結び付けてある）。
 *
 * 秘書と業務の道具も同じ処理（ExtTableService）を使う（仕様書 第13.1節 A-2）。
 */

import { Hono, type Context } from 'hono';
import QRCode from 'qrcode';
import { canUseAgent } from '@m2office/shared';
import {
  exportRows, importRows, mobileFor, readSheet, renderSheet, runMobileAction, scanRecords, screenFor, viewsFor, withoutFormulas, type Actor, type ExtensionEntry, type TableRef,
} from '@m2office/core';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';
import { tenantOrigin } from '../tenant-origin.js';

/** 取り込むファイルの大きさの上限。 */
const IMPORT_MAX_BYTES = 5 * 1024 * 1024;

/** 取り込みで読む行の上限（見出しを含む）。 */
const IMPORT_MAX_ROWS = 5_001;

/**
 * 宣言で作る拡張機能の表の API。
 *
 * @remarks
 * 使えるのは、導入済み・有効で、利用範囲の中の拡張機能だけ（範囲の外は「見つからない」。第16.7.4節）。
 * 見える範囲は表ごとに 1 つ（第50.4.2節）。ほかの会社の記録は返さない（不変則 I-2）。
 */
export function extensionAppsRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  /** その人が使える、表を持つ拡張機能。 */
  const appsFor = async (tenantId: string, userId: string): Promise<ExtensionEntry[]> => {
    const [view, settings, groups] = await Promise.all([
      deps.tenantView(tenantId), deps.repo.getTenantSettings(tenantId), deps.repo.listUserGroupIds(tenantId, userId),
    ]);
    return view.entries.filter((e) => e.active && (e.pkg.tables?.length ?? 0) > 0
      && canUseAgent(settings.access, `${e.pkg.manifest.id}:tables`, userId, groups));
  };

  /** 道の拡張機能と表を引く。使えなければ `null`。 */
  const resolve = async (c: Context<AppEnv>): Promise<{ ref: TableRef; who: Actor; tenantId: string; entry: ExtensionEntry } | null> => {
    const { tenant, user } = c.get('ctx');
    const entry = (await appsFor(tenant.id, user.id)).find((e) => e.pkg.manifest.id === c.req.param('ext'));
    const tables = entry?.pkg.tables ?? [];
    const table = tables.find((t) => t.key === c.req.param('table'));
    if (!entry || !table) return null;
    return {
      tenantId: tenant.id, who: { userId: user.id, admin: user.roles.includes('admin') }, entry,
      ref: {
        extensionId: entry.pkg.manifest.id, extensionName: entry.pkg.manifest.name, table, tables,
        ...(entry.pkg.rules?.length ? { rules: entry.pkg.rules } : {}), ...(entry.pkg.data?.length ? { data: entry.pkg.data } : {}),
      },
    };
  };
  /** 表のスマホのページの宣言（ボタン）。 */
  const actionsOf = (entry: ExtensionEntry, table: string) => entry.pkg.screens?.find((s) => s.table === table)?.mobile?.actions ?? [];
  const notFound = (c: Context<AppEnv>) => c.json({ error: '見つかりません' }, 404);

  app.get('/', async (c) => {
    const { tenant, user } = c.get('ctx');
    const [apps, tidied] = await Promise.all([appsFor(tenant.id, user.id), deps.extensionUsage.tidied(tenant.id)]);
    return c.json({
      apps: apps.map((e) => ({
        id: e.pkg.manifest.id, name: e.pkg.manifest.name, description: e.pkg.manifest.description ?? '', icon: e.pkg.icon, origin: e.origin,
        tidied: tidied.has(e.pkg.manifest.id),
        tables: (e.pkg.tables ?? []).map((t) => {
          const declared = e.pkg.screens?.find((s) => s.table === t.key);
          const screen = screenFor(t, declared);
          return {
            key: t.key, name: t.name, scope: t.scope, fields: t.fields, screen: { ...screen, views: viewsFor(t, declared) },
            mobile: mobileFor(withoutFormulas(t), declared, (e.pkg.tables ?? []).map(withoutFormulas), screen.list.columns.filter((k) => t.fields.find((f) => f.key === k)?.type !== 'formula')),
          };
        }),
      })),
    });
  });

  /**
   * ホーム画面に置くときの manifest（第50.5.1節・第6.1.1.3節）。起動先はその拡張機能のスマホのページ。
   * 画面は Cookie を付けて読む（`crossorigin="use-credentials"`）。
   */
  app.get('/:ext/manifest.webmanifest', async (c) => {
    const { tenant, user } = c.get('ctx');
    const entry = (await appsFor(tenant.id, user.id)).find((e) => e.pkg.manifest.id === c.req.param('ext'));
    if (!entry) return c.json({ error: '見つかりません' }, 404);
    const name = entry.pkg.manifest.name;
    const start = `/m/x/${encodeURIComponent(entry.pkg.manifest.id)}`;
    c.header('Content-Type', 'application/manifest+json; charset=utf-8');
    return c.body(JSON.stringify({
      name: `M2Office ${name}`, short_name: [...name].slice(0, 12).join(''), id: start, start_url: start, scope: '/', display: 'browser',
      icons: [
        { src: '/icon-ext-192.png?v=2', sizes: '192x192', type: 'image/png' },
        { src: '/icon-ext-512.png?v=2', sizes: '512x512', type: 'image/png' },
        { src: '/icon-ext-maskable-512.png?v=2', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    }));
  });

  /** スマホのページ（/m/x/{拡張機能}）を開く QR（パソコンの画面の「スマホで開く」。第50.5.1節）。 */
  app.get('/:ext/mobile-qr.svg', async (c) => {
    const { tenant, user } = c.get('ctx');
    const entry = (await appsFor(tenant.id, user.id)).find((e) => e.pkg.manifest.id === c.req.param('ext'));
    if (!entry) return c.json({ error: '見つかりません' }, 404);
    const url = `${tenantOrigin(c.req.header('origin'), c.req.header('host'))}/m/x/${encodeURIComponent(entry.pkg.manifest.id)}`;
    const svg = await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 });
    return c.body(svg, 200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' });
  });

  /** 人の項目で選べる、会社の利用者（名前だけ。第50.5節「入力」）。 */
  app.get('/people', async (c) => {
    const { tenant } = c.get('ctx');
    const users = (await deps.repo.listUsers(tenant.id)).filter((u) => u.status === 'active');
    return c.json({ items: users.map((u) => ({ id: u.id, name: u.displayName })) });
  });

  app.get('/own', async (c) => {
    const { tenant, user } = c.get('ctx');
    return c.json({ extensions: await deps.extensionBuilder.listOwn(tenant.id, { userId: user.id, admin: user.roles.includes('admin') }) });
  });

  /** 会社の全員に出す・本人だけに戻す（管理者だけ。Q-393）。 */
  app.post('/:ext/share', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ to?: unknown }>().catch(() => ({}) as { to?: unknown });
    if (body.to !== 'all' && body.to !== 'me') return c.json({ error: 'to に all か me を指定してください' }, 400);
    const r = await deps.extensionBuilder.share(tenant.id, { userId: user.id, admin: user.roles.includes('admin') }, c.req.param('ext'), body.to);
    return r.ok ? c.json(r) : c.json({ error: r.reason }, user.roles.includes('admin') ? 404 : 403);
  });

  /** 前の版に戻す（戻した中身で新しい版を作る。第50.9節）。 */
  app.post('/:ext/rollback', async (c) => {
    const { tenant, user } = c.get('ctx');
    const body = await c.req.json<{ version?: unknown }>().catch(() => ({}) as { version?: unknown });
    if (typeof body.version !== 'string' || !body.version) return c.json({ error: '戻す版を指定してください' }, 400);
    const llm = await deps.ai.llmFor(tenant.id).catch(() => undefined);
    const r = await deps.extensionBuilder.rollback(tenant.id, { userId: user.id, admin: user.roles.includes('admin') }, c.req.param('ext'), body.version, llm);
    return r.ok ? c.json(r) : c.json({ error: r.reason, problems: r.problems ?? [] }, 400);
  });

  app.get('/:ext/tables/:table/records', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    let filters: Record<string, unknown> = {};
    try {
      const raw = c.req.query('filters');
      if (raw) filters = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return c.json({ error: '絞り込みの形が読めません' }, 400);
    }
    const sortField = c.req.query('sort');
    const res = await deps.extensionTables.search(r.tenantId, r.who, r.ref, {
      ...(c.req.query('q') ? { text: c.req.query('q')! } : {}), filters,
      ...(sortField ? { sort: { field: sortField, dir: c.req.query('dir') === 'desc' ? 'desc' : 'asc' } } : {}),
      limit: Number(c.req.query('limit')) || 50, offset: Number(c.req.query('offset')) || 0,
      sums: (c.req.query('sums') ?? '').split(',').filter(Boolean), deleted: c.req.query('deleted') === '1',
    });
    return c.json(res);
  });

  /** 項目の値ごとの件数と合計（グラフ・かんばんの件数。第50.19.7節）。検索と絞り込みは一覧と同じに効く。 */
  app.get('/:ext/tables/:table/groups', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    let filters: Record<string, unknown> = {};
    try {
      const raw = c.req.query('filters');
      if (raw) filters = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return c.json({ error: '絞り込みの形が読めません' }, 400);
    }
    const group = c.req.query('group');
    if (!group) return c.json({ error: 'group（まとめる項目）を指定してください' }, 400);
    const sum = c.req.query('sum');
    const res = await deps.extensionTables.group(r.tenantId, r.who, r.ref, {
      group, ...(c.req.query('q') ? { text: c.req.query('q')! } : {}), filters,
      ...(c.req.query('by') === 'day' ? { by: 'day' as const } : {}), ...(sum ? { sum } : {}),
    });
    return c.json(res);
  });

  app.post('/:ext/tables/:table/records', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const body = await c.req.json<{ values?: Record<string, unknown> }>().catch(() => ({}) as { values?: Record<string, unknown> });
    const res = await deps.extensionTables.create(r.tenantId, r.who, r.ref, body.values ?? {});
    if (!res.ok) return c.json({ error: res.problems.join('\n'), problems: res.problems }, 400);
    const [view] = await deps.extensionTables.views(r.tenantId, r.who, r.ref, [res.record]);
    return c.json({ record: view }, 201);
  });

  app.get('/:ext/tables/:table/records/:id', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const res = await deps.extensionTables.get(r.tenantId, r.who, r.ref, c.req.param('id'));
    return res ? c.json(res) : notFound(c);
  });

  app.patch('/:ext/tables/:table/records/:id', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const body = await c.req.json<{ values?: Record<string, unknown> }>().catch(() => ({}) as { values?: Record<string, unknown> });
    const res = await deps.extensionTables.update(r.tenantId, r.who, r.ref, c.req.param('id'), body.values ?? {});
    if (!res.ok) return c.json({ error: res.problems.join('\n'), problems: res.problems }, res.problems[0] === '記録が見つかりません' ? 404 : 400);
    const [view] = await deps.extensionTables.views(r.tenantId, r.who, r.ref, [res.record]);
    return c.json({ record: view });
  });

  app.delete('/:ext/tables/:table/records/:id', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const res = await deps.extensionTables.setDeleted(r.tenantId, r.who, r.ref, c.req.param('id'), true);
    return res.ok ? c.json({ deleted: true }) : c.json({ error: res.problems.join('\n') }, 404);
  });

  app.post('/:ext/tables/:table/records/:id/restore', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const res = await deps.extensionTables.setDeleted(r.tenantId, r.who, r.ref, c.req.param('id'), false);
    return res.ok ? c.json({ restored: true }) : c.json({ error: res.problems.join('\n') }, 404);
  });

  app.get('/:ext/tables/:table/records/:id/history', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const changes = await deps.extensionTables.history(r.tenantId, r.who, r.ref, c.req.param('id'));
    if (!changes) return notFound(c);
    // 変えた人の名前を添える（決まりが変えたものは「決まり『{名前}』」。第50.6.3節）
    const users = await deps.repo.listUsers(r.tenantId);
    return c.json({
      changes: changes.map((h) => ({
        ...h, byName: h.by.startsWith('rule:') ? `決まり「${h.by.slice(5)}」` : users.find((u) => u.id === h.by)?.displayName ?? '（いない人）',
      })),
    });
  });

  /** 読んだ値（バーコード）で記録を引き、使えるボタンを添える（第50.5.1節）。 */
  app.get('/:ext/tables/:table/scan', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    if (!r.ref.table.fields.some((f) => f.type === 'barcode')) return c.json({ error: 'この表にはバーコードの項目がありません' }, 400);
    const code = (c.req.query('code') ?? '').slice(0, 200);
    return c.json({ hits: await scanRecords(deps.extensionTables, r.tenantId, r.who, r.ref, actionsOf(r.entry, r.ref.table.key), code) });
  });

  /** ボタンを押す（第50.5.1節）。その場で尋ねた項目の値を values に入れる。 */
  app.post('/:ext/tables/:table/records/:id/actions/:index', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const body = await c.req.json<{ values?: Record<string, unknown> }>().catch(() => ({}) as { values?: Record<string, unknown> });
    const res = await runMobileAction(deps.extensionTables, r.tenantId, r.who, r.ref, actionsOf(r.entry, r.ref.table.key), c.req.param('id'), Number(c.req.param('index')), body.values ?? {});
    if (!res.ok) return c.json({ error: res.problems.join('\n'), problems: res.problems }, 400);
    const table = r.ref.tables.find((t) => t.key === res.table)!;
    const [view] = await deps.extensionTables.views(r.tenantId, r.who, { ...r.ref, table }, [res.record]);
    return c.json({ table: res.table, record: view });
  });

  /** 表計算のファイル（CSV・Excel）から取り込む。列は AI が項目に当てる（第50.4.3節）。 */
  app.post('/:ext/tables/:table/import', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const f = form['file'];
    if (!(f instanceof File)) return c.json({ error: 'ファイルを選んでください' }, 400);
    if (f.size > IMPORT_MAX_BYTES) return c.json({ error: 'ファイルが大きすぎます（5 MB まで）' }, 413);
    const bytes = new Uint8Array(await f.arrayBuffer());
    const kind = (bytes[0] === 0x50 && bytes[1] === 0x4b) || /\.xlsx$/i.test(f.name) ? 'xlsx' : 'csv';
    let rows;
    try {
      rows = (await readSheet(bytes, kind, { maxRows: IMPORT_MAX_ROWS })).rows;
    } catch {
      return c.json({ error: '表として読めませんでした（CSV か Excel のファイルを選んでください）' }, 400);
    }
    if (rows.length < 2) return c.json({ error: '見出しの行と、記録の行が要ります' }, 400);
    const llm = await deps.ai.llmFor(r.tenantId).catch(() => undefined);
    return c.json(await importRows(deps.extensionTables, r.tenantId, r.who, r.ref, rows, llm));
  });

  /** 見える範囲の記録を書き出す（CSV・Excel）。データは削除の前にいつでも書き出せる（Q-394）。 */
  app.get('/:ext/tables/:table/export', async (c) => {
    const r = await resolve(c);
    if (!r) return notFound(c);
    const format = c.req.query('format') === 'xlsx' ? 'xlsx' : 'csv';
    const [header = [], ...rows] = await exportRows(deps.extensionTables, r.tenantId, r.who, r.ref);
    const bytes = await renderSheet(r.ref.table.name, header.map(String), rows, format);
    await deps.repo.appendAudit({
      id: crypto.randomUUID(), tenantId: r.tenantId, actorType: 'user', actorId: r.who.userId, action: 'extension.records.export',
      targetType: 'extension-table', targetId: `${r.ref.extensionId}/${r.ref.table.key}`, detail: { rows: rows.length, format }, occurredAt: new Date().toISOString(),
    });
    c.header('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    c.header('Content-Disposition', `attachment; filename="${encodeURIComponent(r.ref.table.key)}-${new Date().toISOString().slice(0, 10)}.${format}"`);
    return c.body(bytes as unknown as ArrayBuffer);
  });

  return app;
}
