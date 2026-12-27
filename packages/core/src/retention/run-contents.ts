/**
 * @file 決まった長さを過ぎた実行の中身を消す（採用支援と確定申告の準備で使う。仕様書 第9.6.6節・第61.14節）。
 *
 * ステップの入出力・成果物・依頼の入力と、扱ったファイル（業務が作ったもの・入力に渡したもの）を消し、実行の記録（いつ・誰が・何の業務を）だけを残す。
 */

import { randomUUID } from 'node:crypto';
import type { Repository } from '../repository/types.js';
import type { FileStore } from '../files/store.js';

/** 入力に渡したファイルの ID（`f-…`。「,」で区切ったものも）。 */
function inputFileIds(input: Record<string, unknown>): string[] {
  return Object.values(input).flatMap((v) => (typeof v === 'string' ? v.split(/[,\s]+/) : [])).filter((x) => /^f-[A-Za-z0-9-]+$/.test(x));
}

/** 中身を消す業務と、残す長さ。 */
export interface RunContentsRule {
  agentId: string;
  /** 実行の始まりから中身を残す長さ（ミリ秒） */
  keepMs: number;
  /** 監査ログに残す、処理の名前と操作の名前 */
  actorId: string;
  action: string;
}

/**
 * 全社を見回り、1 つの業務の、決まった長さを過ぎた実行の中身を消す（ワーカーが呼ぶ）。
 *
 * @returns 消した実行の数
 * @remarks テナント境界: 会社ごとに、その会社の実行とファイルだけを消す（不変則 I-2）。監査ログに残すのはファイルの数だけ
 */
export async function purgeRunContentsOf(rule: RunContentsRule, repo: Repository, files: FileStore, now: Date = new Date()): Promise<number> {
  const before = new Date(now.getTime() - rule.keepMs).toISOString();
  let purged = 0;
  for (const tenantId of await repo.listTenantIds({ closed: true })) {
    for (const r of await repo.listRunsToPurge(tenantId, rule.agentId, before, 100).catch(() => [])) {
      const made = await repo.purgeRunContents(tenantId, r.runId, r.jobId, now.toISOString());
      // 入力に渡したファイル（本人が上げたもの）も消す
      const given = inputFileIds(r.input);
      for (const id of given) await repo.deleteFile(tenantId, id).catch(() => undefined);
      for (const id of [...made, ...given]) await files.remove(tenantId, id).catch(() => undefined);
      await repo.appendAudit({
        id: randomUUID(), tenantId, actorType: 'system', actorId: rule.actorId, action: rule.action, targetType: 'run', targetId: r.runId,
        detail: { files: made.length + given.length }, occurredAt: now.toISOString(),
      });
      purged++;
    }
  }
  return purged;
}
