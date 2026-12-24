/**
 * @file 採用支援（AG-16）の応募書類と結果を、保持期間を過ぎたら消す（仕様書 第9.6.6節、Q-239、ADR-0103）。
 *
 * 不採用の人の書類を長く持たないため、実行の始まりから 6 か月で、実行の中身（ステップの入出力・成果物・依頼の入力）と、
 * 扱ったファイル（業務が作ったもの・入力に渡した応募書類）を消す。実行の記録（いつ・誰が・何の業務を）は残す。
 * 採用した人は、それまでに人事の台帳（第30章）に移す。
 */

import type { Repository } from '../repository/types.js';
import type { FileStore } from '../files/store.js';
import { purgeRunContentsOf } from '../retention/run-contents.js';

/** 応募書類と結果を持つ長さ（ミリ秒。6 か月）。 */
export const RECRUITING_KEEP_MS = 183 * 86_400_000;

/**
 * 全社を見回り、保持期間を過ぎた採用支援の実行の中身を消す（ワーカーが 1 日 1 回呼ぶ）。
 *
 * @returns 消した実行の数
 * @remarks テナント境界は {@link purgeRunContentsOf}。監査ログ `recruiting.purge`（数だけ）
 */
export const purgeRecruitingRuns = (repo: Repository, files: FileStore, now: Date = new Date()): Promise<number> =>
  purgeRunContentsOf({ agentId: 'recruiting', keepMs: RECRUITING_KEEP_MS, actorId: 'recruiting-retention', action: 'recruiting.purge' }, repo, files, now);
