/**
 * @file AI が作る拡張機能に開く道具の一覧（仕様書 第50.19.5節・第54.4.3節・第54.4.4節、Q-405・Q-450・Q-462）。
 *
 * M1 から、AI が作る拡張機能は表の道具のほかに、この一覧の道具を選んで使える。
 * 一覧は M2Office が決め、AI が書いた名前のうち一覧に無いものは捨てる（頼みの文に道具の名前があっても使わない。不変則 I-6）。
 * お金を確定する道具・設定や管理の道具・拡張機能を作る道具・会社の接続の道具は入れない。業務の道具は段ごとに足す（第54.4.4節）。
 */

import { RISK_ORDER, type RiskLevel } from '@m2office/shared';
import type { ToolRegistry } from '../tools/registry.js';

/** 作るときの道具の一覧（読む・下書き・社内に書く・社外へ送る）。 */
export const BUILDER_TOOL_CATALOG: readonly string[] = [
  // 読む
  'calendar.list', 'calendar.freebusy', 'gmail.search', 'gmail.get', 'knowledge.search', 'drive.search', 'drive.read',
  'docs.get', 'sheets.read', 'tasks.list', 'memo.list', 'file.read_text', 'web.research', 'directory.search',
  // 読む（段 A で足したもの。仕様書 第54.4.3節）
  'gmail.list', 'gmail.unread', 'notices.list', 'docs.list', 'sheets.list', 'sheets.get', 'slides.list', 'slides.get',
  'slides.template', 'sheet.read', 'file.compare', 'meet.transcript', 'forms.responses',
  // 読む（段 B1。業務の記録。その業務を使っていない会社では「行えなかった」を返す。仕様書 第54.4.4節）
  'contacts.search', 'contacts.get', 'contacts.changes', 'card.read',
  'inventory.search', 'inventory.history', 'inventory.orders', 'inventory.forecast', 'inventory.use_order', 'inventory.transfer_plan', 'inventory.event_outlook', 'inventory.market', 'inventory.check_market', 'inventory.read_slip',
  'inquiries.list', 'inquiries.review', 'inquiries.faq', 'contracts.find', 'members.find',
  'sales.documents', 'sales.orders', 'quote.search', 'library.search', 'library.read', 'subsidies.find', 'subsidies.search',
  'announcements.list', 'announcements.closures', 'print.find',
  'competitors.list', 'competitors.facts', 'competitors.report', 'web_review.ask', 'web_review.findings', 'web_review.report', 'web_review.status',
  'report.find', 'recruit.check_text', 'company_design.show',
  // 下書き
  'docs.create', 'sheets.create', 'gmail.create_draft',
  // 下書き（段 A で足したもの）
  'drive.create_folder', 'docs.draft', 'sheets.draft', 'slides.create', 'document.create', 'docx.render', 'docx.redline',
  'pdf.render', 'sheet.render',
  // 下書き・社内に書く（段 B2。業務の記録に書く・書類の下書きを作る。発行（お金を確定する）はしない。仕様書 第54.4.4節）
  'contacts.save', 'contacts.google_push',
  'inventory.move', 'inventory.transfer_done', 'inventory.transfer_skip', 'inventory.event_add', 'inventory.event_cancel', 'inventory.event_move', 'inventory.event_item', 'inventory.record_order', 'inventory.reserve', 'inventory.receive_slip', 'inventory.mark_discontinued',
  'inquiries.record', 'inquiries.reply_draft', 'contracts.register', 'contracts.update', 'members.points',
  'sales.record_order', 'sales.update_order', 'sales.import_order', 'sales.create_document', 'sales.revise',
  'quote.create', 'quote.revise', 'quote.lost',
  'library.add', 'library.update', 'library.share', 'library.forget_mail', 'library.knowledge', 'subsidies.mark',
  // 社外へ送る（段 B3。どれも承認を通る。見積書・書類は送る準備だけで、送るのは gmail.send。仕様書 第54.4.4節）
  'inquiries.reply_send', 'quote.prepare_mail', 'sales.prepare_mail',
  'schedule.send_candidates', 'schedule.confirm_prepare', 'schedule.invite', 'report.export', 'web_review.request_send',
  // 段 C1（お知らせ・販促物・コラム。ID で指し、時間のかかる作業は ID と状態を返す。出すのは承認の後。仕様書 第54.4.5節）
  'announcements.draft', 'announcements.revise', 'announcements.recipients', 'announcements.submit', 'announcements.publish',
  'print.create', 'print.remake', 'print.revise', 'print.choose', 'print.announce', 'print.signage',
  'columns.draft', 'columns.prepare', 'columns.cover', 'columns.preview', 'columns.submit', 'columns.place', 'columns.signage_make', 'columns.themes',
  'work.status',
  // 段 C2（サイトの更新。読む → 直し案と入れる。入れるのは承認の後。仕様書 第54.4.5節）
  'site_updates.list', 'site_updates.term_list', 'site_updates.comment_list', 'site_updates.health',
  'site_updates.propose', 'site_updates.actions', 'site_updates.terms', 'site_updates.comments', 'site_updates.menus',
  'site_updates.design', 'site_updates.revert', 'site_updates.apply',
  // 段 C3（競合を確かめる。待たずに作業の ID を返す。競合を探す道具は会社の設定を書き換えるので閉じたまま。仕様書 第54.4.5節）
  'competitors.check',
  // 社内に書く
  'tasks.create', 'tasks.complete', 'memo.add', 'notification.send', 'sheets.append', 'docs.append',
  // 社内に書く（段 A で足したもの）
  'memo.update', 'drive.share_company', 'docs.share', 'sheets.share', 'slides.share',
  // 社外へ送る（業務の中で承認を通ってから送る。この道具を使う拡張機能は、管理者が見てから入れる）
  'gmail.send', 'calendar.create', 'calendar.update', 'chat.post',
  // 社外へ送る（段 A で足したもの）
  'calendar.cancel', 'drive.share',
];

/** 推論に見せる、会社の接続の道具の説明の長さの上限（相手の説明は英語で長いことがある）。 */
const CONNECTION_DESCRIPTION_MAX = 160;

/**
 * 会社の接続の道具のうち、作るときの一覧に入れるもの（第54.4.7節）。
 *
 * @remarks 秘書の調べものと同じ範囲。読むだけで、見直しの道具（準備と組で使う。第47.4.1節）でないもの。
 * 管理者が止めた道具と会社に無い接続の道具は、会社の登録簿にもともと無い
 */
export function connectionReadTools(registry: Pick<ToolRegistry, 'get'> & Partial<Pick<ToolRegistry, 'names'>>): string[] {
  return (registry.names?.() ?? []).filter((n) => {
    const t = registry.get(n);
    return !!t?.connection && t.risk === 'read' && t.connection.role !== 'review';
  });
}

/** 作るときの一覧に入っている会社の接続の道具か（`SKILL.md` に読むだけの印を付けるもの）。 */
export function isBuilderConnectionTool(name: string): boolean {
  return !BUILDER_TOOL_CATALOG.includes(name) && !name.startsWith('x.');
}

/**
 * 一覧のうち、登録簿にあるものを危険度つきで返す（推論に見せる）。会社の登録簿なら、会社の接続の読む道具も足す（第54.4.7節）。
 *
 * @param usable 会社で使える道具か（業務を入れていない・接続が無い道具を外す。第54.4.6節）。無ければ絞らない（ひな形として出すときなど）
 */
export function builderCatalog(
  registry: Pick<ToolRegistry, 'get'> & Partial<Pick<ToolRegistry, 'names'>>, usable?: (name: string) => boolean,
): { name: string; risk: RiskLevel; description: string }[] {
  const builtin = BUILDER_TOOL_CATALOG.flatMap((name) => {
    const t = registry.get(name);
    if (usable && !usable(name)) return [];
    // お金を確定する道具は、一覧に誤って入っても開かない
    return t && RISK_ORDER[t.risk] < RISK_ORDER.financial ? [{ name, risk: t.risk, description: t.helpText || t.description }] : [];
  });
  // 相手の説明は外から来た文なので、短く切って道具の説明としてだけ見せる（不変則 I-6）
  const connections = connectionReadTools(registry).map((name) => {
    const t = registry.get(name)!;
    return { name, risk: t.risk, description: t.description.replace(/\s+/g, ' ').slice(0, CONNECTION_DESCRIPTION_MAX) };
  });
  return [...builtin, ...connections];
}

/**
 * 推論が選んだ道具を一覧で絞る。
 *
 * @param usable 会社で使える道具か（{@link builderCatalog} と同じ）
 * @returns 使う道具と、一覧に無かった・会社で使えないので捨てた名前
 */
export function pickBuilderTools(chosen: unknown, registry: Pick<ToolRegistry, 'get'> & Partial<Pick<ToolRegistry, 'names'>>, usable?: (name: string) => boolean): { tools: string[]; dropped: string[] } {
  const allowed = new Set(builderCatalog(registry, usable).map((t) => t.name));
  const names = Array.isArray(chosen) ? chosen.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean) : [];
  const tools = [...new Set(names.filter((n) => allowed.has(n)))];
  const dropped = [...new Set(names.filter((n) => !allowed.has(n)))];
  return { tools, dropped };
}

/** 社外へ送る道具（承認を通る。この道具を使う拡張機能は管理者が見てから入れる）。 */
export function sendingTools(tools: readonly string[], registry: Pick<ToolRegistry, 'get'>): string[] {
  return tools.filter((n) => {
    const r = registry.get(n)?.risk;
    return !!r && RISK_ORDER[r] >= RISK_ORDER['external-send'];
  });
}

/** 社外へ送る道具の、利用者に見せる言い方。 */
const SENDING_LABELS: Record<string, string> = {
  'gmail.send': 'メールを送る', 'calendar.create': '予定を入れる', 'calendar.update': '予定を直す', 'chat.post': 'Chat に送る',
  'calendar.cancel': '予定を取り消す', 'drive.share': 'ファイルを共有する',
  'inquiries.reply_send': '問い合わせに返事を送る', 'schedule.send_candidates': '社外の人に日程の候補を送る', 'schedule.invite': '社外の人を予定に招く',
  'report.export': '報告をドライブに書き出す', 'web_review.request_send': '制作会社に直しを頼む',
  'announcements.publish': 'お知らせを出す（Web・LINE・メール・サイネージ）', 'columns.place': 'コラムを会社のサイトに入れる', 'site_updates.apply': '会社のサイトを直す',
};

/** 道具の、利用者に見せる言い方（社外へ送る道具。無ければ名前のまま）。 */
export function sendingLabel(name: string): string {
  return SENDING_LABELS[name] ?? name;
}
