/**
 * @file サイトのチャットの管理（`/v1/admin/site-chat`。仕様書 第51.3節・第51.10節）。管理者だけ。
 *
 * 状態・設定と版・AI の文の確かめ・よくある QA（足す・直す・確かめる・削除・取り込み）・見本の答え・名前とあいさつの下書き・
 * 会社のサイトからの案内の文の下書き・
 * 見た目の見本・始める・止める・鍵の作り直し・試し。
 */

import { Hono, type Context } from 'hono';
import { readSheet, renderSiteChatPreview, type SiteChatActor } from '@m2office/core';
import type { SiteChatAiField, SiteChatConfig } from '@m2office/shared';
import type { AppDeps } from '../context.js';
import { requireRole, type AppEnv } from '../middleware/tenant.js';

/** 取り込むファイルの大きさの上限。 */
const IMPORT_MAX_BYTES = 5 * 1024 * 1024;
/** 見本のページの見出し。スクリプトを持たず、M2Office の画面の中でだけ開ける。 */
const PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

const AI_FIELDS: readonly SiteChatAiField[] = ['guide', 'title', 'greeting'];

/**
 * サイトのチャットの管理の口。
 *
 * @remarks テナント境界: どれも本人の会社の分だけを読み書きする（不変則 I-2）。直せるのは管理者だけ（第51.3.4節）。
 * 失敗は `{ error }` と 400 で返す
 */
export function siteChatAdminRoute(deps: Pick<AppDeps, 'siteChat'>) {
  const app = new Hono<AppEnv>();
  app.use('*', requireRole('admin'));
  const s = deps.siteChat;
  const who = (c: Context<AppEnv>): { tenantId: string; actor: SiteChatActor } => {
    const { tenant, user } = c.get('ctx');
    return { tenantId: tenant.id, actor: { userId: user.id, admin: true } };
  };
  const body = (c: Context<AppEnv>) => c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const reply = <T extends object>(c: Context<AppEnv>, r: ({ ok: true } & T) | { ok: false; reason: string }) => (r.ok ? c.json(r) : c.json({ error: r.reason }, 400));

  /** 状態・足りないもの・今週の数・会社の基本の情報・よくある QA・前の版。 */
  app.get('/', async (c) => {
    const { tenantId } = who(c);
    const [overview, qa, versions, preview, logo] = await Promise.all([s.overview(tenantId), s.listQa(tenantId), s.versions(tenantId), s.preview(tenantId), s.logoVersion(tenantId)]);
    return c.json({
      ...overview, qa,
      versions: versions.map((v) => ({ version: v.version, savedAt: v.savedAt, savedBy: v.savedBy })),
      // 会社の見た目から作った色（見本の閉じたボタンに使う）
      companyPrimary: preview.palette.light.primary,
      // 会社のロゴ（見本のボタンに使う。無ければ null。第51.8.1節）
      companyLogo: logo ? `/v1/me/company-logo?v=${encodeURIComponent(logo)}` : null,
    });
  });

  /** 設定を直す（`config` は直す欄だけ。`ai` は AI が書いた欄）。 */
  app.put('/config', async (c) => {
    const { tenantId, actor } = who(c);
    const b = await body(c);
    const patch = (b['config'] && typeof b['config'] === 'object' ? b['config'] : {}) as Partial<SiteChatConfig>;
    const ai = Array.isArray(b['ai']) ? b['ai'].filter((f): f is SiteChatAiField => AI_FIELDS.includes(f as SiteChatAiField)) : [];
    return reply(c, await s.saveConfig(tenantId, actor, patch, ai));
  });

  /** AI が書いた欄を確かめた。 */
  app.post('/check', async (c) => {
    const { tenantId, actor } = who(c);
    const field = (await body(c))['field'];
    if (!AI_FIELDS.includes(field as SiteChatAiField)) return c.json({ error: '確かめる欄が違います' }, 400);
    return reply(c, await s.checkAiText(tenantId, actor, field as SiteChatAiField));
  });

  /** 前の版に戻す。 */
  app.post('/rollback', async (c) => {
    const { tenantId, actor } = who(c);
    const version = Number((await body(c))['version']);
    if (!Number.isInteger(version) || version < 1) return c.json({ error: '版の番号が違います' }, 400);
    return reply(c, await s.rollback(tenantId, actor, version));
  });

  /** 名前とあいさつを AI が下書きする（確かめるまで使わない）。 */
  app.post('/draft', async (c) => {
    const { tenantId, actor } = who(c);
    return reply(c, await s.draftTexts(tenantId, actor));
  });

  /**
   * 会社のサイトの公開のページから案内の文を下書きする（第51.13.1節）。案内の文が空なら入れ、あれば前と後を返す
   * （入れ替えるのは `PUT /config` に `ai: ['guide']`）。サイトを 10 ページまで読むので、少し時間がかかる。
   */
  app.post('/draft-guide', async (c) => {
    const { tenantId, actor } = who(c);
    return reply(c, await s.draftGuide(tenantId, actor));
  });

  /** 始める前の見本の答え（試しとして答える）。 */
  app.post('/samples', async (c) => {
    const { tenantId, actor } = who(c);
    return reply(c, await s.samples(tenantId, actor));
  });

  /** 試しに質問する（`conversationId` で続ける）。 */
  app.post('/trial', async (c) => {
    const { tenantId, actor } = who(c);
    const b = await body(c);
    const conversationId = typeof b['conversationId'] === 'string' ? b['conversationId'] : null;
    const r = await s.trial(tenantId, actor, conversationId, typeof b['question'] === 'string' ? b['question'] : '');
    return r.kind === 'invalid' ? c.json({ error: r.reason }, 400) : c.json(r);
  });

  /** 始める（初めて動かす・再開する）。 */
  app.post('/start', async (c) => {
    const { tenantId, actor } = who(c);
    return reply(c, await s.start(tenantId, actor));
  });

  /** 止める。 */
  app.post('/stop', async (c) => {
    const { tenantId, actor } = who(c);
    return reply(c, await s.stop(tenantId, actor));
  });

  /** 鍵を作り直す（前の鍵の 1 行は動かなくなる）。 */
  app.post('/renew-key', async (c) => {
    const { tenantId, actor } = who(c);
    return reply(c, await s.renewKey(tenantId, actor));
  });

  /** 見た目の見本のページ（`primary`・`radius` で保存する前の色を試せる）。 */
  app.get('/preview', async (c) => {
    const { tenantId } = who(c);
    const primary = c.req.query('primary');
    const radius = c.req.query('radius');
    const view = await s.preview(tenantId, {
      ...(primary !== undefined ? { primary: primary || null } : {}),
      ...(radius !== undefined ? { radius: radius === '' ? null : Number(radius) } : {}),
    });
    c.header('Content-Security-Policy', PREVIEW_CSP);
    c.header('Cache-Control', 'no-store');
    return c.html(renderSiteChatPreview(view));
  });

  /** よくある QA を足す。 */
  app.post('/qa', async (c) => {
    const { tenantId, actor } = who(c);
    const b = await body(c);
    return reply(c, await s.addQa(tenantId, actor, { question: String(b['question'] ?? ''), answer: String(b['answer'] ?? '') }));
  });

  /** よくある QA を直す。 */
  app.put('/qa/:id', async (c) => {
    const { tenantId, actor } = who(c);
    const b = await body(c);
    return reply(c, await s.updateQa(tenantId, actor, c.req.param('id'), {
      ...(typeof b['question'] === 'string' ? { question: b['question'] } : {}),
      ...(typeof b['answer'] === 'string' ? { answer: b['answer'] } : {}),
    }));
  });

  /** AI の QA の案を確かめた。 */
  app.post('/qa/:id/check', async (c) => {
    const { tenantId, actor } = who(c);
    return reply(c, await s.checkQa(tenantId, actor, c.req.param('id')));
  });

  /** よくある QA を削除する。 */
  app.delete('/qa/:id', async (c) => {
    const { tenantId, actor } = who(c);
    return reply(c, await s.removeQa(tenantId, actor, c.req.param('id')));
  });

  /** 表計算（CSV・Excel）からよくある QA を取り込む。見出しは推論で読む。 */
  app.post('/qa/import', async (c) => {
    const { tenantId, actor } = who(c);
    const form = await c.req.parseBody();
    const f = form['file'];
    if (!(f instanceof File)) return c.json({ error: 'ファイルを選んでください' }, 400);
    if (f.size > IMPORT_MAX_BYTES) return c.json({ error: 'ファイルが大きすぎます（5 MB まで）' }, 413);
    const bytes = new Uint8Array(await f.arrayBuffer());
    const kind = (bytes[0] === 0x50 && bytes[1] === 0x4b) || /\.xlsx$/i.test(f.name) ? 'xlsx' : 'csv';
    let rows;
    try {
      rows = (await readSheet(bytes, kind, { maxRows: 502 })).rows;
    } catch {
      return c.json({ error: '表として読めませんでした（CSV か Excel のファイルを選んでください）' }, 400);
    }
    if (rows.length < 2) return c.json({ error: '見出しの行と、QA の行が要ります' }, 400);
    return reply(c, await s.importQa(tenantId, actor, rows));
  });

  return app;
}
