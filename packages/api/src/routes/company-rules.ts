/**
 * @file 会社の決まりづくりの API（仕様書 第63章）。勧める・聞く・直す・決める・知らせる・書き出す（管理者）と、従業員が読む口。
 *
 * - 下書きを扱えるのは管理者だけ。決めた決まりは、社内規程の区画の決まりに従って従業員が読める
 * - 選んで答えるのは AI を使わない。自由に書いた答えと直しだけが AI を使う
 * - 会社の決まりにする口（`/decide`）は、この画面からの要求だけで、秘書のツールからは呼べない
 */

import { Hono, type Context } from 'hono';
import { AI_NOT_CONFIGURED_MESSAGE, aiAvailable, isRuleError, ruleDocx, rulePdf, withAiUsage, type RuleError } from '@m2office/core';
import { COMPANY_RULE_DOC_LABELS, COMPANY_RULE_KINDS, type CompanyRuleDoc, type CompanyRuleDocKind, type CompanyRuleKind } from '@m2office/shared';
import type { AppDeps } from '../context.js';
import { requireRole, type AppEnv } from '../middleware/tenant.js';

const PURPOSE = 'api:company-rules';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const docKind = (v: string | undefined): CompanyRuleDocKind | null => (v && v in COMPANY_RULE_DOC_LABELS ? v as CompanyRuleDocKind : null);

/** 会社の決まりづくりの API（ログインの後）。 */
export function companyRulesRoute(deps: AppDeps) {
  const app = new Hono<AppEnv>();
  const service = deps.companyRules;
  const who = (c: Context<AppEnv>) => {
    const { tenant, user } = c.get('ctx');
    return { tenantId: tenant.id, userId: user.id };
  };
  const body = (c: Context<AppEnv>) => c.req.json<Record<string, unknown>>().then((b) => (b && typeof b === 'object' ? b : {})).catch(() => ({} as Record<string, unknown>));
  const send = (c: Context<AppEnv>, r: object | RuleError) => (isRuleError(r) ? c.json({ error: r.error }, r.status) : c.json(r));
  const aiReady = async (c: Context<AppEnv>) => aiAvailable(await deps.ai.llmFor(who(c).tenantId));
  const file = async (c: Context<AppEnv>, doc: CompanyRuleDoc, opts: { company: string; draft: boolean }) => {
    const word = c.req.query('format') === 'docx';
    const bytes = word ? await ruleDocx(doc, opts.draft) : await rulePdf(doc, opts);
    return new Response(new Uint8Array(bytes), {
      headers: {
        'content-type': word ? DOCX : 'application/pdf', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${doc.title}${opts.draft ? '（下書き）' : ''}.${word ? 'docx' : 'pdf'}`)}`,
      },
    });
  };

  // ── 従業員（会社の全員） ──

  /** 決めた決まりを読む。開いた日を残す（第63.8節）。 */
  app.get('/read/:knowledgeId', async (c) => {
    const r = await service.read(who(c), c.req.param('knowledgeId'));
    return r ? c.json(r) : c.json({ error: '会社の決まりが見つかりません' }, 404);
  });

  /** 決めた決まりを Word か PDF で受け取る（`doc=poster` で貼り出す知らせ）。 */
  app.get('/read/:knowledgeId/file', async (c) => {
    const r = await service.read(who(c), c.req.param('knowledgeId'), { record: false });
    const doc: CompanyRuleDoc | null = !r ? null : c.req.query('doc') === 'poster' ? r.poster : { kind: 'main', title: r.title, body: r.body };
    if (!doc) return c.json({ error: '会社の決まりが見つかりません' }, 404);
    return file(c, doc, { company: (await deps.repo.getTenantSettings(who(c).tenantId)).company.legalName.trim(), draft: false });
  });

  // ── 管理者 ──
  app.use('*', requireRole('admin'));

  /** 画面に出すもの（勧める決まり・下書き・決めた決まりと知らせの様子）。 */
  app.get('/', async (c) => c.json(await service.overview(who(c))));

  /** 働いている人の数（人事の台帳が無い会社に 1 度だけ聞く）・残業があるか・36 協定の案内を閉じる・「今は要らない」・10 人の知らせを閉じる。 */
  app.put('/settings', async (c) => {
    const b = await body(c);
    if ('headcount' in b) {
      const r = await service.setHeadcount(who(c), b['headcount']);
      if (isRuleError(r)) return send(c, r);
    }
    if (typeof b['notNeeded'] === 'boolean') await service.setNotNeeded(who(c), b['notNeeded']);
    if (typeof b['overtime'] === 'boolean') await service.setOvertime(who(c), b['overtime']);
    if (b['agreement36'] === true) await service.closeAgreement36(who(c));
    if (b['closeNearTen'] === true) await service.closeNearTen(who(c));
    return c.json(await service.overview(who(c)));
  });

  /** 見直すとよいことを「このままにする」。1 年の見直しでは「変わっていない」（第63.19.4節）。 */
  app.post('/reviews/keep', async (c) => {
    const r = await service.keepReview(who(c), str((await body(c))['key']));
    return isRuleError(r) ? send(c, r) : c.json(await service.overview(who(c)));
  });

  /** 決まりづくりを始める。作りかけがあれば続きから、決めたものがあれば直しを始める。 */
  app.post('/', async (c) => {
    const asked = str((await body(c))['kind']);
    const kind: CompanyRuleKind | undefined = COMPANY_RULE_KINDS.find((k) => k === asked);
    if (!kind) return c.json({ error: '作る決まりを選んでください' }, 400);
    return c.json(await service.start(who(c), kind));
  });

  app.get('/:id', async (c) => {
    const d = await service.get(who(c), c.req.param('id'));
    return d ? c.json(d) : c.json({ error: '下書きが見つかりません' }, 404);
  });

  /** 問いに答える。`text` は自由に書いた答え（AI が読む）、`questionId` と `answer` は選んだ答え。 */
  app.post('/:id/answers', async (c) => {
    const b = await body(c);
    const id = c.req.param('id');
    const text = str(b['text']);
    if (!text) return send(c, await service.answer(who(c), id, str(b['questionId']), b['answer']));
    if (!(await aiReady(c))) return c.json({ error: AI_NOT_CONFIGURED_MESSAGE }, 409);
    return send(c, await withAiUsage({ userId: who(c).userId, purpose: PURPOSE }, () => service.answerText(who(c), id, text)));
  });

  /** 前の答えを消して、もう一度聞く。 */
  app.delete('/:id/answers/:questionId', async (c) => send(c, await service.askAgain(who(c), c.req.param('id'), c.req.param('questionId'))));

  /** 人事・給与の設定で分かっている答えを確かめて入れる（就業規則。`accept` は「このままでよい」問い）。 */
  app.post('/:id/preset', async (c) => {
    const accept = (await body(c))['accept'];
    return send(c, await service.acceptPreset(who(c), c.req.param('id'), Array.isArray(accept) ? accept.map(str) : []));
  });

  /** 就業規則の形（短い形・ふつうの形）を選ぶ。 */
  app.put('/:id/form', async (c) => {
    const form = str((await body(c))['form']);
    return form === 'short' || form === 'normal' ? send(c, await service.setForm(who(c), c.req.param('id'), form)) : c.json({ error: '就業規則の形を選んでください' }, 400);
  });

  /** 従業員の代表の意見を聴いた日と、代表の名前。 */
  app.put('/:id/hearing', async (c) => send(c, await service.setHearing(who(c), c.req.param('id'), await body(c))));

  /** 従業員に不利になる直しの、だれに・なぜ。 */
  app.put('/:id/change', async (c) => send(c, await service.setChange(who(c), c.req.param('id'), await body(c))));

  /** 労働基準監督署に届け出たことを残す（`filed` が偽なら取り消す）。 */
  app.put('/:id/filed', async (c) => send(c, await service.setFiled(who(c), c.req.param('id'), (await body(c))['filed'] !== false)));

  /** 会話で直す（AI が読む）。 */
  app.post('/:id/revise', async (c) => {
    const text = str((await body(c))['text']);
    if (!(await aiReady(c))) return c.json({ error: AI_NOT_CONFIGURED_MESSAGE }, 409);
    return send(c, await withAiUsage({ userId: who(c).userId, purpose: PURPOSE }, () => service.revise(who(c), c.req.param('id'), text)));
  });

  /** 会社が足した文を消す。 */
  app.delete('/:id/additions/:additionId', async (c) => send(c, await service.removeAddition(who(c), c.req.param('id'), c.req.param('additionId'))));

  /** 会社の決まりにする（社内規程として登録する）。 */
  app.post('/:id/decide', async (c) => send(c, await service.decide(who(c), c.req.param('id'), str((await body(c))['effectiveFrom']))));

  /** 下書きをやめる。 */
  app.delete('/:id', async (c) => send(c, await service.drop(who(c), c.req.param('id'))));

  /** 従業員に知らせる。`mail` が真なら、アカウントの無い人へのメールの業務を始める（送るのは承認の後）。 */
  app.post('/:id/notify', async (c) => {
    const b = await body(c);
    return send(c, await service.notify(who(c), c.req.param('id'), str(b['message']), { mail: b['mail'] === true }));
  });

  /** 文書を Word か PDF で受け取る（下書きも。題名に「（下書き）」が付く）。 */
  app.get('/:id/file', async (c) => {
    const kind = docKind(c.req.query('doc') ?? 'main');
    const r = kind ? await service.document(who(c), c.req.param('id'), kind) : null;
    return r ? file(c, r.doc, { company: r.company, draft: r.draft }) : c.json({ error: '文書が見つかりません' }, 404);
  });

  return app;
}
