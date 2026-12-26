/**
 * @file 承認の画面の言葉（仕様書 第6.2.4.1節・第6.2.5節）。却下の理由を書く欄の言葉と、だれがいつ判断したかの 1 行を作る。
 *
 * 画面の部品から分けてあるのは、言葉の選び分け（だれに伝わるか・書くと続くか）を試験で確かめるためである。
 */

import type { ApprovalView, RunDetail } from './api.js';

/**
 * 却下の理由を書く欄の、題と薄い字の案内。書いた理由がどう使われるかは、業務と頼んだ人によって違う。
 *
 * @param a 承認の依頼。`resumable` は、理由を書くと直して続ける業務（第48.4節）
 */
export function rejectReasonField(a: Pick<ApprovalView, 'requestedBy' | 'resumable'>): { label: string; placeholder: string } {
  if (a.resumable) return { label: '直してほしいこと', placeholder: '書くと、直してからもう一度承認を待ちます。空なら、ここで終わります' };
  // 名前が空なのは、頼んだ人が見つからないとき（自分の依頼なら null）
  if (a.requestedBy != null) return { label: '却下の理由', placeholder: `${a.requestedBy ? `${a.requestedBy}さん` : '頼んだ人'}に伝わります。空でもかまいません` };
  return { label: '却下の理由', placeholder: '空でもかまいません' };
}

/**
 * だれがいつどう判断したかの 1 行。人が判断していないもの（自動の通過・期限切れ）は、そう書く。推測で人の名前を作らない。
 *
 * @param decision 判断の記録。無ければ `undefined`
 * @param output 承認の段の出力（自動で通過したか・期限が切れたか）
 * @param when 日時を日本の書き方にする
 */
export function decisionText(
  decision: NonNullable<RunDetail['decisions']>[number] | undefined, output: unknown, when: (at: string | null) => string,
): string {
  const { automatic, expired } = (output ?? {}) as { automatic?: boolean; expired?: boolean };
  if (expired) return '期限切れ（答えが無かったため）';
  const verb = decision?.decision === 'approved' ? '承認' : '却下';
  if (decision?.decidedBy) return `${decision.decidedBy}さんが ${when(decision.decidedAt)} に${verb}${decision.comment ? `（${decision.comment}）` : ''}`;
  if (automatic) return '自動で通過（社外にもお金にも関わらないため）';
  return decision ? verb : '判断の記録がありません';
}
