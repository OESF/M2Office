/**
 * @file 実行エンジンが投げる例外の型。
 *
 * @see 仕様書 第9.3節 実行ライフサイクル
 */

import { roleLabel } from '@m2office/shared';

/** 実行が再開できない状態にあることを表す。 */
export class RunNotResumableError extends Error {
  constructor(readonly runId: string, readonly status: string) {
    super(`実行 ${runId} は再開できません（状態: ${status}）`);
    this.name = 'RunNotResumableError';
  }
}

/** エージェント定義が基盤の規則に反していることを表す。 */
export class DefinitionInvalidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DefinitionInvalidError';
  }
}

/** テナントを跨いだアクセスが試みられたことを表す。 */
export class TenantBoundaryError extends Error {
  constructor() {
    super('テナント境界を越えるアクセスは許可されていません');
    this.name = 'TenantBoundaryError';
  }
}

/** 承認の権限を持たない利用者が判断しようとしたことを表す。 */
export class ApprovalForbiddenError extends Error {
  constructor(
    readonly approvalId: string,
    approval: { approverRole: string[]; approverUserId: string | null },
  ) {
    super(
      approval.approverUserId
        ? 'この承認は、依頼した本人だけが判断できます'
        : `この承認を判断する権限がありません（必要な権限: ${approval.approverRole.map(roleLabel).join('・')}）`,
    );
    this.name = 'ApprovalForbiddenError';
  }
}

/** Google の確かめを、承認のボタンや言葉で通そうとしたことを表す（仕様書 第14.3.6.6節）。 */
export class GoogleAnswerError extends Error {
  constructor(message = 'これは Google からの確かめです。その Google アカウントの本人が、画面に出ている答えのボタンで答えてください') {
    super(message);
    this.name = 'GoogleAnswerError';
  }
}
