/**
 * @file 業務の実行を、同時にいくつか進める。取り出した実行を待たずに走らせ、空きがあるだけ次を取り出す。
 *
 * 1 件ずつ終わるのを待つと、1 社の長い業務がほかの会社の業務も見回りも待たせる。会社ごとの上限は、
 * 取り出すとき（データベースの関数）に見る。ここでは全体の数だけを数える。
 *
 * @see 仕様書 第9.3節「同時に動かす数」・第17章
 */

import type { Logger } from '@m2office/core';
import type { Run } from '@m2office/shared';

/** 同時に進める実行の数の既定（全体）。 */
export const RUN_LANES = 4;
/** 同時に進める実行の数の既定（1 社）。 */
export const RUN_LANES_PER_TENANT = 2;

/** 環境変数の数を読む。1 より小さい数や、数でない値は既定にする。 */
export function laneCount(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}

/** {@link RunLanes} に渡すもの。 */
export interface RunLanesOptions {
  /** 同時に進める数（全体）。 */
  max: number;
  /** 待っている実行を 1 件取り出す。無ければ `null`。会社ごとの上限はこの中で見る。 */
  claim: () => Promise<Run | null>;
  /** 取り出した実行を、終わるか中断するまで進める。 */
  work: (run: Run) => Promise<void>;
  log: Logger;
}

/**
 * 進めている実行の数を持ち、空きがあるだけ取り出して走らせる。
 *
 * @example
 * ```ts
 * const lanes = new RunLanes({ max: 4, claim: () => repo.claimNextRun(2), work, log });
 * await lanes.fill();   // 見回りのたびに呼ぶ
 * await lanes.drain();  // 止めるとき
 * ```
 */
export class RunLanes {
  private readonly active = new Set<Promise<void>>();

  constructor(private readonly opts: RunLanesOptions) {}

  /** いま進めている実行の数。 */
  get size(): number {
    return this.active.size;
  }

  /**
   * 空きがあるだけ、待っている実行を取り出して走らせる。終わるのは待たない。
   *
   * @returns 取り出した数
   * @throws 取り出しに失敗したとき（データベースの切断など）。すでに走らせた実行は続く
   */
  async fill(): Promise<number> {
    let started = 0;
    while (this.active.size < this.opts.max) {
      const run = await this.opts.claim();
      if (!run) break;
      started++;
      const lane: Promise<void> = this.opts.work(run)
        // 個別の実行の失敗でワーカー全体を落とさない
        .catch((err: unknown) => this.opts.log.error('実行中に例外が発生しました', { runId: run.id, tenantId: run.tenantId, err }))
        .finally(() => { this.active.delete(lane); });
      this.active.add(lane);
    }
    return started;
  }

  /** 進めている実行が、すべて終わるか中断するまで待つ（ワーカーを止めるとき）。 */
  async drain(): Promise<void> {
    while (this.active.size > 0) await Promise.all(this.active);
  }
}
