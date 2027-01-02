/**
 * @file エージェント定義が基盤の規則（承認ゲート・ツール・承認者の指定）を満たすかを検証する。
 *
 * 導入時と実行開始時の両方で呼ぶ。定義側の記述で規則を緩めることはできない。
 *
 * @see 仕様書 第9.2節 エージェント定義のスキーマ
 * @see 仕様書 第9.4節 ツールと承認の対応
 */

import { alwaysRequiresApproval, type AgentDefinition } from '@m2office/shared';
import { DefinitionInvalidError } from './errors.js';
import { validateToolArgs, type ToolRegistry } from '../tools/registry.js';

/**
 * エージェント定義が基盤の規則を満たすか検証する。
 *
 * 導入時と実行開始時の両方で呼ぶ。定義側の記述で規則を緩めることはできない。
 *
 * @param def 検証するエージェント定義
 * @param registry ツールの登録簿
 * @throws {DefinitionInvalidError} 規則に反している場合
 *
 * @remarks
 * 最も重要なのは 2 点目である。危険度 `external-send` 以上のツールを
 * 使う定義に承認ゲートが無ければ、導入も実行も認めない（仕様書 第9.4節）。
 *
 * @see 仕様書 第9.4節 ツールと承認の対応
 * @see 仕様書 第12.5節 審査の観点
 */
export function validateDefinition(def: AgentDefinition, registry: ToolRegistry): void {
  if (def.schemaVersion !== 1) {
    throw new DefinitionInvalidError(
      `対応していない schemaVersion です: ${def.schemaVersion}`,
    );
  }

  // 1. 登録簿に無いツールを要求していないか
  const unknown = def.tools.filter((t) => !registry.get(t));
  if (unknown.length > 0) {
    throw new DefinitionInvalidError(`未登録のツールを要求しています: ${unknown.join(', ')}`);
  }

  // 2. 危険度に見合う承認ゲートがあるか
  const risky = registry.allowed(def.tools).filter((t) => alwaysRequiresApproval(t.risk));
  // 1 本の会話の段は、見える状態を変える呼び出しの所で止めて承認を求める（第48.4節）
  const hasApproval = def.steps.some((s) => s.type === 'approval' || (s.type === 'agent' && !!s.conversation));
  if (risky.length > 0 && !hasApproval) {
    throw new DefinitionInvalidError(
      `承認ゲートが必要です。対象のツール: ${risky.map((t) => t.name).join(', ')}`,
    );
  }

  // 2b. 権限区画に属する業務は、Web の調査を使えない。区画のデータが検索の言葉に混ざって社外へ出ないように（第9.4.2節）
  const searches = def.compartment ? def.tools.find((t) => t === 'web.research' || t === 'brief.research') : undefined;
  if (searches) {
    throw new DefinitionInvalidError(`権限区画に属する業務では ${searches} を使えません（区画のデータを社外の検索に送らないため）`);
  }

  // 2c. 段ごとのツールは、定義のツールの一部でなければならない（第9.2.7節）
  for (const step of def.steps) {
    if (step.type !== 'agent' || !step.tools) continue;
    const outside = step.tools.filter((t) => !def.tools.includes(t));
    if (outside.length > 0) {
      throw new DefinitionInvalidError(`段「${step.id}」が、定義のツールに無いものを使おうとしています: ${outside.join(', ')}`);
    }
  }

  // 2d. 段が必ず呼ぶツールは、その段で使えるツールの一部でなければならない（第9.2.7節）
  for (const step of def.steps) {
    if (step.type !== 'agent' || !step.required) continue;
    const usable = step.tools ?? def.tools;
    const outside = step.required.filter((t) => !usable.includes(t));
    if (outside.length > 0) {
      throw new DefinitionInvalidError(`段「${step.id}」が必ず呼ぶツールが、その段で使えません: ${outside.join(', ')}`);
    }
  }

  // 2e. プログラムが呼ぶ道具は、定義の道具のうち、読むだけのものに限る（第9.2.9節）。引数の誤りも、動かす前に見つける
  for (const [at, step] of def.steps.entries()) {
    if (step.type !== 'agent') continue;
    for (const call of [...(step.calls ?? []), ...(step.fallback ?? [])]) {
      const tool = registry.get(call.tool);
      if (!tool || !def.tools.includes(call.tool)) {
        throw new DefinitionInvalidError(`段「${step.id}」でプログラムが呼ぶ道具が、定義のツールにありません: ${call.tool}`);
      }
      if (tool.risk !== 'read') {
        throw new DefinitionInvalidError(`段「${step.id}」でプログラムが呼べるのは、読むだけの道具です: ${call.tool}`);
      }
      const inputs = (def.inputs as { properties?: Record<string, unknown> }).properties ?? {};
      const strange = Object.entries(call.fromInput ?? {}).find(([arg, field]) => !(field in inputs) || tool.args?.properties[arg]?.type !== 'string');
      if (strange) {
        throw new DefinitionInvalidError(`段「${step.id}」でプログラムが呼ぶ道具（${call.tool}）に、入力の欄「${strange[1]}」を渡せません`);
      }
      // 入力の値は動かすときに決まるので、ここでは要る引数がそろうかだけを見る
      const filled = Object.fromEntries(Object.keys(call.fromInput ?? {}).map((arg) => [arg, tool.args?.properties[arg]?.enum?.[0] ?? '値']));
      const problems = tool.args ? validateToolArgs(tool.args, { ...call.args, ...filled }) : [];
      if (problems.length > 0) {
        throw new DefinitionInvalidError(`段「${step.id}」でプログラムが呼ぶ道具の引数が正しくありません（${call.tool}）: ${problems.join('、')}`);
      }
    }
    if (step.answer !== 'tools' && (step.askWhen || step.fallback)) {
      throw new DefinitionInvalidError(`段「${step.id}」の askWhen と fallback は、answer が tools の段でだけ使えます`);
    }
    if (step.conversation && (step.calls || step.answer === 'tools' || step.answer === 'final')) {
      throw new DefinitionInvalidError(`段「${step.id}」は 1 本の会話の段なので、プログラムが呼ぶ道具を持てません`);
    }
    // 答えまで続けて書く段（第9.2.10節）。次が「答えを書くだけの最後の段」でなければ、渡す先が無い
    if (step.answer === 'final') {
      const next = def.steps[at + 1];
      const writesOnly = next?.type === 'agent' && at + 2 === def.steps.length && next.tools?.length === 0 && !next.calls && !next.review && !next.conversation && !next.answer;
      if (!writesOnly) throw new DefinitionInvalidError(`段「${step.id}」で答えまで書くには、次が、道具を使わない最後の段でなければなりません`);
      if (def.steps[at - 1]?.type === 'approval') throw new DefinitionInvalidError(`段「${step.id}」は承認の直後なので、答えまで続けて書けません（承認した操作の結果を、次の段が書きます）`);
      if (step.review) throw new DefinitionInvalidError(`段「${step.id}」は点検する段なので、答えまで続けて書けません`);
    }
  }

  // 3. ステップ ID の重複と、restartFrom の参照先
  const ids = new Set<string>();
  for (const step of def.steps) {
    if (ids.has(step.id)) {
      throw new DefinitionInvalidError(`ステップ ID が重複しています: ${step.id}`);
    }
    ids.add(step.id);
  }
  for (const step of def.steps) {
    if (step.type === 'approval' && typeof step.onReject === 'object') {
      if (!ids.has(step.onReject.restartFrom)) {
        throw new DefinitionInvalidError(
          `restartFrom の参照先が存在しません: ${step.onReject.restartFrom}`,
        );
      }
    }
  }

  // 4. 承認者の指定。ロールで判断する承認には、ロールが 1 つ以上要る
  for (const step of def.steps) {
    if (step.type !== 'approval') continue;
    const mode = step.approver ?? 'role';
    if (mode !== 'role' && mode !== 'requester') {
      throw new DefinitionInvalidError(`approver の値が不正です: ${String(mode)}`);
    }
    if (mode === 'role' && step.approverRole.length === 0) {
      throw new DefinitionInvalidError(`承認できるロールが指定されていません: ${step.id}`);
    }
  }

  if (def.steps.length === 0) {
    throw new DefinitionInvalidError('ステップが 1 つもありません');
  }
}
