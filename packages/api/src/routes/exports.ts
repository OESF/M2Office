/**
 * @file 画面の報告の書き出しの API（仕様書 第52.12節）。書き出す・選べる形と前回の選び方・フォルダを選ぶ画面に渡すトークン。
 *
 * 中身は core の `ReportExportService` が報告から作る（画面から本文を受け取らない）。書き出せるのは、その報告を画面で見られる人だけ。
 * 置き場が社外に届くときは、`confirmExternal` が無ければ置かずに 409 と、社外の誰が見られるかを返す（第52.5節）。
 *
 * @see 仕様書 第52章 画面の報告の書き出し
 */

import { Hono } from 'hono';
import { refreshGoogleAccessToken } from '@m2office/core';
import type { ExportRequest } from '@m2office/shared';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';

/** ファイル選びに渡すトークンの範囲（`drive.file` だけ。第52.4節）。 */
const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/**
 * 書き出しの API（`/v1/exports`）。
 *
 * @remarks 本人の Google の接続でファイルを作る。ほかの人の接続は使わない（第52.11節）
 */
export function exportsRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const viewer = (c: { get(k: 'ctx'): AppEnv['Variables']['ctx'] }) => {
    const { tenant, user } = c.get('ctx');
    return { tenantId: tenant.id, userId: user.id, roles: user.roles };
  };

  /** その報告で選べる形・前回の選び方・書き出し済みのファイル・フォルダを選べるか。 */
  app.get('/options', async (c) => {
    const r = await deps.reportExports.service.options(viewer(c), c.req.query('kind') ?? '', c.req.query('id') ?? '');
    if ('error' in r) return c.json({ error: r.error }, r.status);
    return c.json(r);
  });

  /**
   * 書き出す。ダウンロードならファイルを返し、ドライブならファイルの名前と URL を返す。
   *
   * @remarks 危険度: 本人のドライブにファイルを作る。社外に届く置き場は、本人がもう一度押すまで置かない（承認ゲート。第9.4.0節）
   */
  app.post('/', async (c) => {
    const body = (await c.req.json().catch(() => null)) as ExportRequest | null;
    if (!body || typeof body !== 'object' || !body.source || typeof body.format !== 'string') return c.json({ error: '書き出す報告と形を指定してください' }, 400);
    const out = await deps.reportExports.service.export(viewer(c), {
      source: { kind: body.source.kind, id: String(body.source.id ?? ''), ...(body.source.part ? { part: String(body.source.part) } : {}) },
      format: body.format,
      destination: body.destination?.kind === 'folder' ? { kind: 'folder', folderId: String(body.destination.folderId ?? '') }
        : body.destination?.kind === 'download' ? { kind: 'download' } : { kind: 'default' },
      confirmExternal: body.confirmExternal === true,
    });
    if (out.kind === 'error') return c.json({ error: out.error }, out.status);
    if (out.kind === 'external') return c.json({ external: out.external }, 409);
    if (out.kind === 'download') {
      const ascii = out.filename.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+/, '') || `report.${out.filename.split('.').pop()}`;
      return new Response(out.bytes as unknown as ArrayBuffer, {
        headers: {
          'Content-Type': out.mimeType,
          'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(out.filename)}`,
          'Cache-Control': 'no-store',
        },
      });
    }
    return c.json(out.result);
  });

  /**
   * フォルダを選ぶ画面（Google Picker）に渡す API キーと、`drive.file` だけに絞って取り直したトークン（第52.4節）。
   *
   * @remarks メールや予定の権限を持つトークンは画面に渡さない。見本の接続口では、見本のドライブのフォルダを一覧で返す
   */
  app.get('/picker', async (c) => {
    const who = viewer(c);
    if (deps.connector.sourceFor(who.tenantId) === 'mock') {
      const files = await deps.connector.drive.search(who, { query: '', limit: 100 });
      return c.json({ kind: 'mock', items: files.filter((f) => f.kind === 'folder').map((f) => ({ id: f.id, name: f.name })) });
    }
    const [cred, conn] = await Promise.all([deps.repo.getTenantCredential(who.tenantId, 'google_oauth'), deps.repo.getGoogleConnection(who.tenantId, who.userId)]);
    const clientId = typeof cred?.meta['clientId'] === 'string' ? cred.meta['clientId'] : '';
    const apiKey = typeof cred?.meta['pickerApiKey'] === 'string' ? cred.meta['pickerApiKey'] : '';
    if (!cred?.secretEnc || !clientId || !apiKey || !conn || !conn.scopes.includes('drive.file')) {
      return c.json({ error: 'フォルダを選べません（会社の Google 接続の設定か、本人の Google の接続がありません）' }, 409);
    }
    try {
      const t = await refreshGoogleAccessToken({
        clientId, clientSecret: deps.box.decrypt(cred.secretEnc), refreshToken: deps.box.decrypt(conn.refreshTokenEnc), scope: DRIVE_FILE_SCOPE,
      });
      return c.json({ kind: 'google', apiKey, appId: clientId.split('-')[0]!, accessToken: t.accessToken });
    } catch {
      return c.json({ error: 'Google に確かめられませんでした。個人設定の「Google 連携」で Google につなぎ直してください' }, 409);
    }
  });

  return app;
}
