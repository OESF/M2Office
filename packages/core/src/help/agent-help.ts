/**
 * @file 業務のヘルプを、エージェント定義から組み立てる。
 *
 * 入力・承認の場所・進み方・つないだ外部のサービスは定義から機械的に作り、何ができるかは定義の `help` に人が書く。
 * **ツールの説明は並べない。** AI が中で使う道具の一覧は、使う人が知りたいことの答えにならない（ADR-0220）。
 *
 * @see 仕様書 第6.10.5節 業務のヘルプは定義から作る
 */

import { alwaysRequiresApproval, type AgentDefinition } from '@m2office/shared';
import type { ToolRegistry } from '../tools/registry.js';
import { stepLabel } from '../agents/index.js';

/** 画面とヘルプセンターに出す、業務の説明。 */
export interface AgentHelpView {
  agentId: string;
  name: string;
  summary: string;
  /** 入力するもの。 */
  inputs: { key: string; title: string; required: boolean }[];
  /** 進み方（ステップの表示名）。承認で止まる業務だけ。止まらない業務では空。 */
  flow: string[];
  /** 承認が入る場所と、判断する人。 */
  approvals: { step: string; who: string }[];
  /** できること（人が書いたもの。無ければ空）。 */
  can: string[];
  /** この業務が使う、会社でつないだ外部のサービスの名前（Slack など）。 */
  services: string[];
  examples: { title: string; input: Record<string, unknown> }[];
  notes: string[];
  faq: { q: string; a: string }[];
  /**
   * 書き手が書いた利用者向けの説明（スキルの `HELP.md`。仕様書 第12.12.4節）。
   * あれば説明の本文にする。スキルの業務では `flow`（組み立てた段）を空にする
   */
  body?: string;
  /** AI がクルーの中身から書いた使い方（仕様書 第6.10.5.2節）。書き手の説明の下に、出どころを付けて出す。 */
  aiBody?: string;
}

/** 日本語の文字（かな・漢字）があるか。 */
export const hasJapanese = (text: string): boolean => /[\u3040-\u30ff\u4e00-\u9fff]/.test(text);

/** AI が書いた使い方に付ける、出どころ。 */
export const AI_GUIDE_LABEL = 'AI がクルーの中身から作った説明';

const ROLE_NAMES: Record<string, string> = { admin: '管理者', approver: '承認者', member: '一般の利用者' };

/**
 * エージェント定義から業務のヘルプを組み立てる。
 *
 * @param def エージェント定義
 * @param registry ツールの登録簿。つないだ外部のサービスの名前を引く
 *
 * @remarks
 * どの業務にも同じになる決まり文句（「社外へ送ることはありません」など）は載せない（仕様書 第6.10.5節、第 0.130.0 版）
 */
export function buildAgentHelp(
  def: AgentDefinition,
  registry: ToolRegistry,
): AgentHelpView {
  const services = registry.allowed(def.tools).flatMap((t) => (t.connection ? [t.connection.name] : []));
  const props = (def.inputs['properties'] ?? {}) as Record<string, { title?: string; format?: string }>;
  const required = new Set((def.inputs['required'] ?? []) as string[]);

  const approvals = def.steps
    .filter((s) => s.type === 'approval')
    .map((s) => ({
      step: stepLabel(s),
      who: s.type === 'approval' && s.approver === 'requester'
        ? '依頼したあなた'
        : (s.type === 'approval' ? s.approverRole : []).map((r) => ROLE_NAMES[r] ?? r).join('・'),
    }));

  const examples = def.help?.examples
    ?? (def.evals ?? []).map((e) => ({ title: e.name, input: e.input }));

  return {
    agentId: def.id,
    name: def.name,
    // 外国語の概要は、AI が書いた日本語の使い方があれば出さない（使い方が「何をしてくれるか」から始まる。第6.10.5.2節）
    summary: def.help?.aiBody && !hasJapanese(def.help.summary) ? '' : def.help?.summary ?? def.description,
    // 形 hidden の欄は、画面の操作や秘書が渡す値であり、人が入力するものではない（仕様書 第9.2.8節）
    inputs: Object.entries(props).filter(([, p]) => p.format !== 'hidden').map(([key, p]) => ({ key, title: p.title ?? key, required: required.has(key) })),
    // 承認で止まらない業務の「調べる → まとめる」は、使う人に何も伝えない。スキルの業務の組み立てた段も出さない（第12.12.4節）
    flow: def.skill || approvals.length === 0 ? [] : def.steps.map((s) => stepLabel(s)),
    approvals,
    can: def.help?.can ?? [],
    services: [...new Set(services)],
    examples,
    notes: def.help?.notes ?? [],
    faq: def.help?.faq ?? [],
    ...(def.help?.body ? { body: def.help.body } : {}),
    ...(def.help?.aiBody ? { aiBody: def.help.aiBody } : {}),
  };
}

/**
 * 業務のヘルプを、ヘルプセンターの記事の本文（Markdown）にする。
 *
 * @remarks 記事の ID は `agent-<エージェント ID>` とする。
 */
export function agentHelpMarkdown(v: AgentHelpView): string {
  const lines = [v.summary, ''];
  // 書き手の説明（HELP.md）があれば、それを本文にする。見出しは記事の見出しより小さくする
  if (v.body) lines.push(v.body.replace(/^#\s+.*\n+/, '').replace(/^(#{1,5})\s/gm, '#$1 '), '');
  if (v.aiBody) lines.push(`## 使い方（${AI_GUIDE_LABEL}）`, v.aiBody, '');
  if (v.can.length > 0) lines.push('## できること', ...v.can.map((d) => `- ${d}`), '');
  if (v.services.length > 0) lines.push(`つないだ外部のサービス（${v.services.join('・')}）も使います。`, '');
  if (v.flow.length > 0) lines.push('## 進み方', v.flow.join(' → '), '');
  if (v.approvals.length > 0) {
    lines.push('## 承認が入る場所', ...v.approvals.map((a) => `- **${a.step}**: ${a.who}が判断します`), '');
  }
  if (v.inputs.length > 0) {
    lines.push('## 入力するもの', ...v.inputs.map((i) => `- ${i.title}${i.required ? '（必須）' : ''}`), '');
  }
  if (v.notes.length > 0) lines.push('## 注意点', ...v.notes.map((n) => `- ${n}`), '');
  if (v.faq.length > 0) {
    lines.push('## よくある質問');
    for (const f of v.faq) lines.push(`**${f.q}**`, '', f.a, '');
  }
  return lines.join('\n').trim();
}
