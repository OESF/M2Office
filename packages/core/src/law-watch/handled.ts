/**
 * @file 直した版が入ったかの照らし合わせ（仕様書 第59.12.3節、ADR-0198）。
 *
 * 開発に回した変更は、直したときに {@link HANDLED_LAW_CHANGES} へ番号を書く。その版が動き始めると、見張りが「対応した」に替える。
 * 毎年変わる表は番号を書かなくてよい（本体の表に次の版があるかで分かる）。
 */

import { createHash } from 'node:crypto';
import type { LawTableState } from '@m2office/shared';

/** 直した変更 1 つ。 */
export interface HandledLawChange {
  /** 変更の番号（指示文の「変更の番号」）。 */
  code: string;
  /** 直したものが入る M2Office の版（`0.67.0`）。 */
  version: string;
  /** 何を直したか（1 行）。 */
  note: string;
}

/** 本体で直し終えた変更。制度の変更を直したら、ここに 1 行足す。 */
export const HANDLED_LAW_CHANGES: HandledLawChange[] = [];

/** 変更の番号を作る。見つけた所と中身から決まるので、同じ変更はいつも同じ番号になる。 */
export function changeCode(dedupeKey: string): string {
  return `LW-${createHash('sha256').update(dedupeKey).digest('hex').slice(0, 10)}`;
}

/** 毎年変わる表の変更の印（`table:<表>:<要る日>`）。 */
export const tableKey = (id: string, dueOn: string): string => `table:${id}:${dueOn}`;

/**
 * 直した版がもう入っている変更か。
 *
 * @param tables 本体の法令の表の様子（`id` と、いま入っている版の効き始め）
 * @returns 入っていれば「対応した」に添える文。まだなら `null`
 */
export function handledBy(change: { code: string; dedupeKey: string }, tables: Pick<LawTableState, 'id' | 'from' | 'version'>[], handled: HandledLawChange[] = HANDLED_LAW_CHANGES): string | null {
  const h = handled.find((x) => x.code === change.code);
  if (h) return `v${h.version} で対応（${h.note}）`;
  const m = /^table:([^:]+):(\d{4}-\d{2}-\d{2})$/.exec(change.dedupeKey);
  const t = m && tables.find((x) => x.id === m[1]);
  return t && t.from >= m[2]! ? `「${t.version}」が入りました` : null;
}
