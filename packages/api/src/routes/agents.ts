/**
 * @file 利用できるエージェントの一覧を返す API。画面のメニューと入力フォームの元になる。
 *
 * @see 仕様書 第6.1節 ワークスペースの画面構造
 */

import { Hono } from 'hono';
import { COMPANY_SLIDE_DESIGN_ID, companySlideDesign, findSlideDesign, isCompanySlideDesign } from '@m2office/shared';
import { isSchedulable } from '@m2office/core';
import type { AppDeps } from '../context.js';
import type { AppEnv } from '../middleware/tenant.js';

/**
 * 利用できるエージェントの一覧を返す。
 *
 * 画面のコマンドメニュー（仕様書 第6.1節）は、この応答から
 * カードと入力フォームを組み立てる。
 *
 * @remarks 管理者が無効にした業務は含めない（仕様書 第6.6.5節）。
 */
export function agentsRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  /**
   * スライドの作成で選べる見た目（第9.4.2節「組み込みのデザイン」）。組み込みのデザインは画面が持つため、
   * 会社が登録したテンプレートの名前と説明と、会社の既定（組み込みのデザインの ID か、テンプレートの名前）だけを返す。
   *
   * @remarks テンプレートのファイルの ID は返さない（利用者の画面には要らない）
   */
  app.get('/slide-designs', async (c) => {
    const { tenant } = c.get('ctx');
    const slides = (await deps.repo.getTenantSettings(tenant.id)).slides;
    const design = slides.defaultDesign ? findSlideDesign(slides.defaultDesign) : null;
    // 会社の既定が会社のテーマ（`theme:<ID>`）のときは、そのテーマ（第9.4.2節「Google スライドのテーマを使う」）
    const theme = slides.defaultDesign?.startsWith('theme:') ? slides.defaultDesign : null;
    const template = slides.templates.find((t) => t.isDefault);
    // 会社の見た目から作るデザイン（第46.5節）。画面を開くたびに作らないよう、あるときだけ並べる
    const own = await deps.companyDesign.current(tenant.id).catch(() => null);
    const company = own ? companySlideDesign(own.tokens) : null;
    const companyDefault = isCompanySlideDesign(slides.defaultDesign) ? COMPANY_SLIDE_DESIGN_ID : null;
    return c.json({
      templates: slides.templates.map((t) => ({ name: t.name, description: t.description })),
      company,
      defaultChoice: (company ? companyDefault : null) ?? design?.id ?? theme ?? template?.name ?? (company ? COMPANY_SLIDE_DESIGN_ID : 'business'),
    });
  });

  /** 文書のテンプレートの会社の既定（第9.5.5.2節「文書のテンプレート」）。`theme:<ID>` か「標準」。 */
  app.get('/doc-templates', async (c) => {
    const { slides } = await deps.repo.getTenantSettings(c.get('ctx').tenant.id);
    return c.json({ defaultChoice: slides.defaultDocTemplate || '標準' });
  });

  /** 表のテンプレートの会社の既定（第9.5.5.2節「表の作成の扱いとテンプレート」）。`theme:<ID>` か「標準」。 */
  app.get('/sheet-templates', async (c) => {
    const { slides } = await deps.repo.getTenantSettings(c.get('ctx').tenant.id);
    return c.json({ defaultChoice: slides.defaultSheetTemplate || '標準' });
  });

  app.get('/', async (c) => {
    const { tenant } = c.get('ctx');
    const { agents: setting } = await deps.repo.getTenantSettings(tenant.id);
    // 公式と、この会社が導入した拡張機能の業務エージェント（仕様書 第12.9.3節）
    const view = await deps.tenantView(tenant.id);
    // 本人の利用範囲（第16.7節）の中の業務だけを出す
    const available = await deps.agentsFor(tenant.id, c.get('ctx').user.id);
    // 本人がまだ接続していない、利用者ごとに許可する接続（仕様書 第12.11.6.3節「求められたときに接続する」）
    const mine = new Set((await deps.repo.listUserConnections(tenant.id, { userId: c.get('ctx').user.id })).map((u) => u.connectionId));
    const unconnected = view.connections.filter((x) => x.auth.type === 'oauth' && !mine.has(x.id));
    const agents = available.filter((a) => !setting.disabled.includes(a.id)).map((a) => ({
      id: a.id,
      version: a.version,
      name: a.name,
      category: a.category,
      description: a.description,
      inputs: a.inputs,
      /** 承認ゲートを持つかどうか。画面での説明に使う。 */
      hasApproval: a.steps.some((s) => s.type === 'approval'),
      stepCount: a.steps.length,
      /** メニューに出すか（スキルの user-invocable: false で出さない。仕様書 第12.12.2節）。 */
      menu: a.menu !== false,
      /** 定時実行に登録できるか（ファイルを受け取る業務と秘書の調べものは登録できない。仕様書 第6.1.7節）。 */
      schedulable: isSchedulable(a),
      /** 使う前に本人が接続しておく接続（業務の画面に「接続が要ります」を出す）。無ければ空。 */
      needsConnection: unconnected.filter((x) => a.tools.some((n) => n.startsWith(`${x.id}.`))).map((x) => ({ id: x.id, name: x.name })),
      /** 拡張機能の業務エージェントなら、その提供者。公式なら `null`。 */
      extension: (() => {
        const entry = view.entryOf(a.id);
        const ext = entry?.pkg;
        // icon はクルーの線のアイコンの名前（第54.8.3節）。会社で選んだものを先に、左のメニューの業務に出す
        return ext ? { id: ext.manifest.id, name: ext.manifest.name, publisher: ext.manifest.publisher.name, icon: entry.companyIcon ?? deps.hub.iconNameOf(ext) } : null;
      })(),
    }));
    return c.json({ agents });
  });

  return app;
}
