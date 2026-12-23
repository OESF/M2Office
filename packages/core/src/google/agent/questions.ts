/**
 * @file 答えを待っている Google の問いの出し入れ（仕様書 第14.3.6.6節）。
 *
 * 実行エンジンが、問いで止まったときに預け、本人が答えたあとに引き取る。続きのしるしと済ませた書き込みは暗号化して持つ。
 * 答えたら消し、7 日で無効にする。**答えを書けるのは、本人が押したボタンの口（API）からだけ**にする。
 */

import { randomUUID } from 'node:crypto';
import type { SecretBox } from '../../secrets/box.js';
import type { GoogleQuestion } from './errors.js';
import type { DoneGoogleCall, GoogleInvocation } from './scope.js';
import type { GoogleAgentStore, StoredGoogleQuestion } from './store.js';

/** 待てる時間（Google の決まりと同じ 7 日）。 */
export const GOOGLE_QUESTION_TTL_MS = 7 * 86_400_000;

/** 暗号化して持つ中身。 */
interface HeldState {
  hash: string;
  requestState: string;
  done: DoneGoogleCall[];
}

export class GoogleQuestions {
  constructor(private readonly deps: { store: GoogleAgentStore; box: SecretBox; now?: () => number }) {}

  private now(): number { return this.deps.now?.() ?? Date.now(); }

  /** 問いを預ける。同じ操作の前の問いは捨てる。 */
  async hold(q: { tenantId: string; userId: string; runId: string; approvalId: string; callKey: string; question: GoogleQuestion }): Promise<void> {
    const { store, box } = this.deps;
    const before = await store.questionOfCall(q.tenantId, q.runId, q.callKey);
    if (before) await store.deleteQuestion(q.tenantId, before.id);
    const { product, tool, title, message, choices, hash, requestState, done } = q.question;
    const state: HeldState = { hash, requestState, done };
    await store.saveQuestion({
      id: randomUUID(), tenantId: q.tenantId, userId: q.userId, runId: q.runId, approvalId: q.approvalId, callKey: q.callKey,
      product, tool, title, message, choices, stateEnc: box.encrypt(JSON.stringify(state)), choice: null,
      createdAt: new Date(this.now()).toISOString(), expiresAt: new Date(this.now() + GOOGLE_QUESTION_TTL_MS).toISOString(),
    });
  }

  /**
   * 操作の続きを引き取る。
   *
   * @returns 済ませた書き込みと、本人の答え。預けた問いが無ければ `null`。答えがまだなら、答えなしで返す（Google がもう一度問う）
   */
  async resume(tenantId: string, runId: string, callKey: string): Promise<{ id: string; invocation: GoogleInvocation } | null> {
    const q = await this.deps.store.questionOfCall(tenantId, runId, callKey);
    if (!q) return null;
    const s = JSON.parse(this.deps.box.decrypt(q.stateEnc)) as HeldState;
    return {
      id: q.id,
      invocation: { done: s.done, ...(q.choice ? { answer: { hash: s.hash, requestState: s.requestState, choice: q.choice } } : {}) },
    };
  }

  /** 済んだので消す。 */
  forget(tenantId: string, id: string): Promise<void> {
    return this.deps.store.deleteQuestion(tenantId, id);
  }

  /** 承認の番号から引く。 */
  ofApproval(tenantId: string, approvalId: string): Promise<StoredGoogleQuestion | null> {
    return this.deps.store.questionOfApproval(tenantId, approvalId);
  }

  /** 期限が過ぎているか。 */
  expired(q: StoredGoogleQuestion): boolean {
    return Date.parse(q.expiresAt) <= this.now();
  }

  /** 期限の過ぎた、答えていない問い。 */
  listExpired(tenantId: string): Promise<StoredGoogleQuestion[]> {
    return this.deps.store.expiredQuestions(tenantId, new Date(this.now()).toISOString());
  }

  /**
   * 本人の答えを書く。
   *
   * @returns 書けたか、前に同じ答えを書いていれば `true`
   */
  async answer(q: StoredGoogleQuestion, choice: string): Promise<boolean> {
    if (await this.deps.store.answerQuestion(q.tenantId, q.id, choice)) return true;
    return (await this.ofApproval(q.tenantId, q.approvalId))?.choice === choice;
  }

  /** 済ませた書き込みがあるか（「許可しない」で止めたときに、前の操作は済んでいることを伝えるため）。 */
  partlyDone(q: StoredGoogleQuestion): boolean {
    return (JSON.parse(this.deps.box.decrypt(q.stateEnc)) as HeldState).done.some((d) => d.write);
  }
}
