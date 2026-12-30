/**
 * @file 公式エージェントのカタログと、ID・版から定義を引く関数。
 *
 * @see 仕様書 第9.5節 初期エージェントカタログ
 */

import { AGENT_FACE_COUNT, type AgentDefinition } from '@m2office/shared';
import { AG01_INBOX } from './ag-01-inbox.js';
import { AG02_MINUTES } from './ag-02-minutes.js';
import { AG03_SCHEDULING } from './ag-03-scheduling.js';
import { AG04_KNOWLEDGE_QA } from './ag-04-knowledge-qa.js';
import { AG05_WEEKLY_BRIEF } from './ag-05-weekly-brief.js';
import { AG07_QUOTE } from './ag-07-quote.js';
import { SCHEDULING_CONFIRM } from './scheduling-confirm.js';
import { AG16_RECRUITING } from './ag-16-recruiting.js';
import { SECRETARY_LOOKUP } from './secretary-lookup.js';
import { SECRETARY_PLAN_REPORT } from './secretary-plan-report.js';
import { SECRETARY_CALENDAR } from './secretary-calendar.js';
import { MORNING_BRIEF } from './morning-brief.js';
import { BASIC_AGENTS } from './basic.js';
import { DELIVERY_SEND } from '../deliveries/agents.js';
import { MAIL_REPLY_SEND } from '../mail/agents.js';
import { COMPANY_DESIGN_AGENT } from '../design/agents.js';
import { EXTENSION_BUILDER_AGENT } from '../extension-tables/agent.js';
import { REPORT_EXPORT_AGENT } from '../exports/agent.js';
import { COMPANY_RULES_AGENT, COMPANY_RULES_MAIL } from '../company-rules/agents.js';

/**
 * 公式エージェントのカタログ。
 *
 * @remarks
 * 本来はデータベース上のレコードとして持ち、マーケットから導入する
 * （仕様書 第9.5節）。現時点では Phase 1 の 5 つを同梱する。
 * 並びは画面のメニューの既定順であり、実装の順序（第9.5.7節）ではない。
 */
export const OFFICIAL_AGENTS: AgentDefinition[] = [
  AG04_KNOWLEDGE_QA, AG02_MINUTES, AG01_INBOX, AG03_SCHEDULING, AG05_WEEKLY_BRIEF, MORNING_BRIEF, ...BASIC_AGENTS, AG07_QUOTE, AG16_RECRUITING, SECRETARY_LOOKUP, SECRETARY_CALENDAR, SECRETARY_PLAN_REPORT, SCHEDULING_CONFIRM,
  // 外部のアプリからの配信（第13.4.4節）。メニューには出さない
  DELIVERY_SEND,
  // メールの返事を送る（第9.5.1.1節）。メールの画面の「送る」で始める
  MAIL_REPLY_SEND,
  // 会社の見た目（第46章）。秘書から頼む。メニューには出さない
  COMPANY_DESIGN_AGENT,
  // 宣言で作る拡張機能を作る・直す（第50.8節）。秘書から頼む。メニューには出さない
  EXTENSION_BUILDER_AGENT,
  // 画面の報告の書き出し（第52.8節）。秘書から頼む。メニューには出さない
  REPORT_EXPORT_AGENT,
  // 会社の決まりづくりと、アカウントの無い従業員への知らせ（第63章）。メニューには出さない
  COMPANY_RULES_AGENT,
  COMPANY_RULES_MAIL,
];

/**
 * 置き換えて使わなくなった業務の ID（第 0.540.0 版でメールの画面に置き換えた。仕様書 第9.5.1.1節）。
 *
 * @remarks 前の実行の記録を読むために定義は残す。メニュー・秘書の取り次ぎ・ダッシュボードの業務の一覧には出さない（いま動いているもの・その期間に動いたものだけは出す）
 */
export const RETIRED_AGENT_IDS: ReadonlySet<string> = new Set([AG01_INBOX.id, 'reply-followup']);

/** 秘書の段取りの報告に使う業務の ID（仕様書 第10.14節）。 */
export const PLAN_REPORT_AGENT_ID = SECRETARY_PLAN_REPORT.id;

/**
 * 秘書が、時間のかかる依頼を後ろへ回すときに使う業務の ID（仕様書 第10.11.4節）。
 *
 * @remarks 読むだけの業務であり、承認を経ずに秘書が自分で起こしてよい。
 */
export const LOOKUP_AGENT_ID = SECRETARY_LOOKUP.id;

/**
 * ダッシュボードに出す絵の番号を返す（1〜{@link AGENT_FACE_COUNT}。仕様書 第6.7.4.3節）。
 *
 * @param def エージェント定義
 * @returns 画像 `agent<NN>.png` の番号
 *
 * @remarks
 * **定義に `face` があれば、それをそのまま使う。**
 * 無いのは拡張機能で入った業務であり、ID から機械的に決める。
 * 決め方は場所と時によらない（同じ業務は、いつどの画面で見ても同じ絵になる）。
 * 他の業務と重なることはあるが、絵が出ないよりはよい。
 */
export function agentFace(def: Pick<AgentDefinition, 'id' | 'face'>): number {
  if (def.face !== undefined) return def.face;
  let h = 0;
  for (const ch of def.id) h = (h * 31 + ch.codePointAt(0)!) % 1_000_003;
  return (h % AGENT_FACE_COUNT) + 1;
}

/**
 * 一覧に並べる業務の絵の番号を、**重ならないように**決める（仕様書 第6.7.4.3節。第 0.269.0 版）。
 *
 * @param defs 並べる業務（並びの順に決める）
 * @returns 業務の ID ごとの絵の番号
 *
 * @remarks
 * 定義に `face` がある業務（M2Office に入っている業務）は、その番号を先に押さえる。
 * `face` が無い業務（拡張機能で入った業務）は、ID から決めた番号（{@link agentFace}）を使い、
 * ほかの業務と重なれば、次の空いている番号にずらす。50 枚を使い切ったときだけ重なりを許す。
 */
export function assignAgentFaces(defs: Pick<AgentDefinition, 'id' | 'face'>[]): Map<string, number> {
  const out = new Map<string, number>();
  const used = new Set<number>();
  for (const d of defs) {
    if (d.face === undefined) continue;
    out.set(d.id, d.face);
    used.add(d.face);
  }
  for (const d of defs) {
    if (d.face !== undefined) continue;
    let n = agentFace(d);
    for (let i = 0; i < AGENT_FACE_COUNT && used.has(n); i++) n = (n % AGENT_FACE_COUNT) + 1;
    out.set(d.id, n);
    used.add(n);
  }
  return out;
}

/**
 * エージェント定義を ID と版で解決する。
 *
 * @param agentId エージェントの識別子
 * @param version 定義の版
 * @returns 見つかった定義。無ければ `undefined`
 *
 * @remarks
 * 公式の業務は、中身を直しても版を 1 のままにする。いまの定義しか持たないので、版を上げると、
 * 更新の前から承認を待っている実行・定時の実行・版を省いた呼び出しが、業務を見つけられなくなる。
 */
export function resolveOfficialAgent(
  agentId: string,
  version: number,
): AgentDefinition | undefined {
  return OFFICIAL_AGENTS.find((a) => a.id === agentId && a.version === version);
}

export { AG01_INBOX, AG02_MINUTES, AG03_SCHEDULING, AG04_KNOWLEDGE_QA, AG05_WEEKLY_BRIEF, SECRETARY_LOOKUP, SECRETARY_CALENDAR, SECRETARY_PLAN_REPORT, MORNING_BRIEF };

/**
 * ステップの表示名を返す（仕様書 第9.2.4節）。
 *
 * @remarks 省略時は、承認は「承認」、それ以外はステップ ID。操作の確認は「確認」。
 */
export function stepLabel(step: { id: string; type: 'agent' | 'approval'; label?: string }): string {
  if (step.label) return step.label;
  return step.type === 'approval' ? '承認' : step.id;
}
