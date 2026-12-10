/**
 * @file AI が作る拡張機能に開く道具の一覧（仕様書 第50.19.5節、Q-405）。
 *
 * M1 から、AI が作る拡張機能は表の道具のほかに、この一覧の道具を選んで使える。
 * 一覧は M2Office が決め、AI が書いた名前のうち一覧に無いものは捨てる（頼みの文に道具の名前があっても使わない。不変則 I-6）。
 * お金を確定する道具・内蔵の拡張の道具・設定や管理の道具・拡張機能を作る道具・会社の接続の道具は入れない。
 */

import { RISK_ORDER, type RiskLevel } from '@m2office/shared';
import type { ToolRegistry } from '../tools/registry.js';

/** 作るときの道具の一覧（読む・下書き・社内に書く・社外へ送る）。 */
export const BUILDER_TOOL_CATALOG: readonly string[] = [
  // 読む
  'calendar.list', 'calendar.freebusy', 'gmail.search', 'gmail.get', 'knowledge.search', 'drive.search', 'drive.read',
  'docs.get', 'sheets.read', 'tasks.list', 'memo.list', 'file.read_text', 'web.research', 'directory.search',
  // 下書き
  'docs.create', 'sheets.create', 'gmail.create_draft',
  // 社内に書く
  'tasks.create', 'tasks.complete', 'memo.add', 'notification.send', 'sheets.append', 'docs.append',
  // 社外へ送る（業務の中で承認を通ってから送る。この道具を使う拡張機能は、管理者が見てから入れる）
  'gmail.send', 'calendar.create', 'calendar.update', 'chat.post',
];

/** 一覧のうち、登録簿にあるものを危険度つきで返す（推論に見せる）。 */
export function builderCatalog(registry: Pick<ToolRegistry, 'get'>): { name: string; risk: RiskLevel; description: string }[] {
  return BUILDER_TOOL_CATALOG.flatMap((name) => {
    const t = registry.get(name);
    // お金を確定する道具は、一覧に誤って入っても開かない
    return t && RISK_ORDER[t.risk] < RISK_ORDER.financial ? [{ name, risk: t.risk, description: t.helpText || t.description }] : [];
  });
}

/**
 * 推論が選んだ道具を一覧で絞る。
 *
 * @returns 使う道具と、一覧に無かったので捨てた名前
 */
export function pickBuilderTools(chosen: unknown, registry: Pick<ToolRegistry, 'get'>): { tools: string[]; dropped: string[] } {
  const allowed = new Set(builderCatalog(registry).map((t) => t.name));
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
};

/** 道具の、利用者に見せる言い方（社外へ送る道具。無ければ名前のまま）。 */
export function sendingLabel(name: string): string {
  return SENDING_LABELS[name] ?? name;
}
