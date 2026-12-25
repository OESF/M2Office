/**
 * @file 社内ナレッジ Q&A の一覧に出すものを選ぶ（仕様書 第9.5.4節「これまでの質問と答え」、ADR-0219）。
 */

import { questionKey } from '@m2office/shared';

/** 一覧の 1 件。 */
export interface Asked {
  runId: string;
  question: string;
  at: string;
  /** 実行の状態。`completed` なら答えが出ている。 */
  status: string;
}

/**
 * 同じ質問のうち、新しい答えが出ているものより前のものを除く。
 *
 * @param items 新しい順の一覧
 * @remarks サーバーでも消すが、少し遅れる。古い答えが残って見えないよう、画面でもその場で外す。聞き直しの途中と失敗では、前の答えを出したままにする
 */
export function latestAnswers(items: readonly Asked[]): Asked[] {
  const answered = new Set<string>();
  return items.filter((x) => {
    const key = questionKey(x.question);
    if (answered.has(key)) return false;
    if (x.status === 'completed') answered.add(key);
    return true;
  });
}
