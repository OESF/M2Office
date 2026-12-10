/**
 * @file 拡張機能を作る業務のツール（`extensions.build`・`extensions.revise`・`extensions.list_own`・`extensions.share`・`extensions.rollback`。
 * 仕様書 第50.8節・第50.9節、ADR-0154、Q-393）。
 *
 * 秘書に「機材の貸し出しを管理したい」と頼むと、業務「拡張機能を作る」がこのツールを呼ぶ。
 * 作った拡張機能の道具は、その拡張機能の表の道具だけで、権限は会社の中に閉じる（社外への送信・お金は扱わない）。
 */

import type { LlmProvider } from '../llm/provider.js';
import type { Tool, ToolContext } from '../tools/registry.js';
import type { ExtensionBuilder } from './builder.js';
import type { Actor } from './service.js';

/** ツールが使う、作る処理・推論・頼んだ人。 */
export interface ExtensionBuilderToolContext {
  builder: ExtensionBuilder;
  llm: LlmProvider;
  actor(): Promise<Actor>;
}

const UNAVAILABLE = { ok: false, reason: '拡張機能を作る準備がありません' };
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** 拡張機能を ID か名前で引く（その人が直せるものの中から）。 */
async function pick(b: ExtensionBuilderToolContext, ctx: ToolContext, who: Actor, name: string) {
  const own = await b.builder.listOwn(ctx.tenantId, who);
  const hit = own.find((e) => e.id === name) ?? own.find((e) => e.name === name) ?? (own.filter((e) => e.name.includes(name) || name.includes(e.name)).length === 1 ? own.find((e) => e.name.includes(name) || name.includes(e.name)) : undefined);
  return { hit, own };
}

/**
 * 頼みから拡張機能を作る。
 *
 * @remarks
 * 危険度: `write-internal`。会社の中だけで使う拡張機能を入れる（道具は自分の表の道具だけ。社外には何も出ない）。
 * 一般の利用者が頼んだものは、その人だけが使える形で入る（Q-393）。頼みの文はデータとして扱う。
 */
export const extensionsBuild: Tool = {
  name: 'extensions.build',
  risk: 'write-internal',
  activityLabel: '拡張機能を作っています',
  helpText: '頼みから、表で記録を管理する拡張機能（台帳・受付簿・チェックリストなど）を作って入れます。会社の中だけで使い、社外には送りません',
  description: '頼み（request）から、表・画面・スキル・ヘルプを持つ拡張機能を作り、自社専用として入れる。request は本人の頼みを要約せずに渡す。'
    + '返す path が画面の道。summary・tables をそのまま伝える。ok が false なら reason と problems を伝える',
  args: { properties: { request: { type: 'string', description: '本人の頼み（何を管理したいか）。要約しない' } }, required: ['request'] },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    const request = str(args['request']);
    if (!request) return { ok: false, reason: '何を管理したいかを教えてください' };
    await ctx.progress?.('表と画面を設計しています');
    return b.builder.build(ctx.tenantId, await b.actor(), request, b.llm);
  },
};

/**
 * 作った拡張機能を頼みに合わせて直す（新しい版にする）。
 *
 * @remarks 危険度: `write-internal`。項目を消しても値は 30 日残し、前の版に戻せる（第50.9節）
 */
export const extensionsRevise: Tool = {
  name: 'extensions.revise',
  risk: 'write-internal',
  activityLabel: '拡張機能を直しています',
  helpText: '作った拡張機能を、頼みに合わせて直します（項目を足す・名前を変える・選択肢を変えるなど）。前の版に戻せます',
  description: '作った拡張機能（extension は ID か名前）を、頼み（request）に合わせて直し、新しい版にする。request は要約しない。'
    + 'changes（データの扱い）をそのまま伝える。どれを直すか分からなければ extensions.list_own で見る',
  args: {
    properties: {
      extension: { type: 'string', description: '直す拡張機能の ID か名前' },
      request: { type: 'string', description: '直したいこと（例: 返す予定日を足して）' },
    },
    required: ['extension', 'request'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    const who = await b.actor();
    const { hit, own } = await pick(b, ctx, who, str(args['extension']));
    if (!hit) return { ok: false, reason: '直せる拡張機能が見つかりません', choices: own.map((e) => e.name) };
    await ctx.progress?.('表と画面を直しています');
    return b.builder.revise(ctx.tenantId, who, hit.id, str(args['request']), b.llm);
  },
};

/**
 * その人が直せる、作った拡張機能の一覧（版を含む）。
 *
 * @remarks 危険度: `read`
 */
export const extensionsListOwn: Tool = {
  name: 'extensions.list_own',
  risk: 'read',
  activityLabel: '作った拡張機能を見ています',
  helpText: 'あなたが直せる、作った拡張機能と版を見ます',
  description: 'その人が直せる自社専用の拡張機能（表を持つもの）と、その版・使える範囲（me は本人だけ・all は会社の全員）・画面の道を返す',
  args: { properties: {} },
  async invoke(_args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    return { ok: true, extensions: await b.builder.listOwn(ctx.tenantId, await b.actor()) };
  },
};

/**
 * 作った拡張機能を会社の全員に出す・本人だけに戻す（管理者だけ。Q-393）。
 *
 * @remarks 危険度: `write-internal`（会社の中の利用範囲を変えるだけ）
 */
export const extensionsShare: Tool = {
  name: 'extensions.share',
  risk: 'write-internal',
  activityLabel: '拡張機能を使える人を変えています',
  helpText: '作った拡張機能を、会社の全員が使えるようにします（管理者だけ）',
  description: '作った拡張機能（extension は ID か名前）を、to が all なら会社の全員に出し、me なら頼んだ管理者だけに戻す。管理者でなければ断られる',
  args: {
    properties: {
      extension: { type: 'string', description: '拡張機能の ID か名前' },
      to: { type: 'string', description: '使える人', enum: ['all', 'me'] },
    },
    required: ['extension', 'to'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    const who = await b.actor();
    const { hit } = await pick(b, ctx, who, str(args['extension']));
    if (!hit) return { ok: false, reason: '拡張機能が見つかりません（会社の全員に出すのは管理者です）' };
    return b.builder.share(ctx.tenantId, who, hit.id, args['to'] === 'me' ? 'me' : 'all');
  },
};

/**
 * 作った拡張機能を前の版に戻す（第50.9節）。
 *
 * @remarks 危険度: `write-internal`
 */
export const extensionsRollback: Tool = {
  name: 'extensions.rollback',
  risk: 'write-internal',
  activityLabel: '拡張機能を前の版に戻しています',
  helpText: '作った拡張機能を前の版に戻します（戻した中身で新しい版を作ります）',
  description: '作った拡張機能（extension は ID か名前）を、version の版の中身に戻す。version を省けば 1 つ前の版。版は extensions.list_own で見る',
  args: {
    properties: {
      extension: { type: 'string', description: '拡張機能の ID か名前' },
      version: { type: 'string', description: '戻す版（例: 1.0.0）。省けば 1 つ前' },
    },
    required: ['extension'],
  },
  async invoke(args, ctx) {
    const b = ctx.extensionBuilder;
    if (!b) return UNAVAILABLE;
    const who = await b.actor();
    const { hit } = await pick(b, ctx, who, str(args['extension']));
    if (!hit) return { ok: false, reason: '直せる拡張機能が見つかりません' };
    const version = str(args['version']) || hit.versions[1]?.version;
    if (!version) return { ok: false, reason: '戻せる前の版がありません' };
    return b.builder.rollback(ctx.tenantId, who, hit.id, version, b.llm);
  },
};

/** 拡張機能を作る業務のツール。 */
export const EXTENSION_BUILDER_TOOLS: Tool[] = [extensionsBuild, extensionsRevise, extensionsListOwn, extensionsShare, extensionsRollback];
