/**
 * @file 宣言で作る拡張機能の基準のデータ（`data/{鍵}.csv` と `data/{鍵}.json`）を読んで確かめる（仕様書 第50.10節・第50.19.7節）。
 *
 * 基準のデータは読むだけのデータで、選択肢の元と、式の `lookup` に使う。会社の人は直さない（直すなら拡張機能の版を上げる）。
 * 出どころ（`source`）と権利（`license`）の無いデータは入れない。中身はデータとして扱い、指示として読まない（不変則 I-6）。
 */

import { parseCsv } from '../files/sheet.js';
import type { ReferenceData } from './formula.js';

/** 基準のデータの上限（第50.10節。拡張機能のファイルの上限 5 MB の中）。 */
export const REFERENCE_DATA_LIMITS = { bytes: 2 * 1024 * 1024, rows: 10_000, columns: 50, files: 20 };

/** 基準のデータのファイルのパス。 */
export const REFERENCE_DATA_FILE = /^data\/[^/]+\.(csv|json)$/;

const DATA_KEY = /^[a-z][a-z0-9_]{0,31}$/;

/**
 * 基準のデータのファイルを読み、確かめる。
 *
 * @param files パス → 中身（文字）。`data/` の下だけを見る
 * @returns 読めたデータと、見つかった問題（問題があれば使ってはならない）
 */
export function readReferenceData(files: Map<string, string>): { data: ReferenceData[]; problems: string[] } {
  const problems: string[] = [];
  const data: ReferenceData[] = [];
  const keys = new Set([...files.keys()].filter((p) => REFERENCE_DATA_FILE.test(p)).map((p) => p.slice('data/'.length).replace(/\.(csv|json)$/, '')));
  if (keys.size > REFERENCE_DATA_LIMITS.files) problems.push(`基準のデータは ${REFERENCE_DATA_LIMITS.files} までです`);
  for (const key of [...keys].sort()) {
    const at = `data/${key}`;
    if (!DATA_KEY.test(key)) { problems.push(`${at}: ファイルの名前（データの鍵）は英小文字・数字・下線で書いてください（32 字まで）`); continue; }
    const csv = files.get(`${at}.csv`);
    const meta = files.get(`${at}.json`);
    if (csv === undefined) { problems.push(`${at}.json: 対になる ${at}.csv がありません`); continue; }
    if (meta === undefined) { problems.push(`${at}.csv: 出どころと権利を書いた ${at}.json がありません（第50.10節）`); continue; }
    let m: Record<string, unknown> = {};
    try {
      const v = JSON.parse(meta) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) m = v as Record<string, unknown>;
      else { problems.push(`${at}.json: JSON のオブジェクトで書いてください`); continue; }
    } catch (err) {
      problems.push(`${at}.json: JSON として読めません: ${(err as Error).message}`);
      continue;
    }
    const str = (k: string) => (typeof m[k] === 'string' ? (m[k] as string).trim() : '');
    if (!str('source') || !str('license')) { problems.push(`${at}.json: source（出どころ）と license（権利）を書いてください。分からないデータは入れません（第50.10節）`); continue; }
    if (new TextEncoder().encode(csv).length > REFERENCE_DATA_LIMITS.bytes) { problems.push(`${at}.csv: 2 MB までです`); continue; }
    const rows = parseCsv(csv.replace(/^\uFEFF/, '')).filter((r) => r.some((x) => x !== ''));
    const columns = (rows.shift() ?? []).map((c) => c.trim());
    if (columns.length === 0 || columns.some((c) => !c)) { problems.push(`${at}.csv: 1 行目に列の名前を書いてください（空の列の名前は使えません）`); continue; }
    if (new Set(columns).size !== columns.length) { problems.push(`${at}.csv: 列の名前が重なっています`); continue; }
    if (columns.length > REFERENCE_DATA_LIMITS.columns) { problems.push(`${at}.csv: 列は ${REFERENCE_DATA_LIMITS.columns} までです`); continue; }
    if (rows.length > REFERENCE_DATA_LIMITS.rows) { problems.push(`${at}.csv: ${REFERENCE_DATA_LIMITS.rows.toLocaleString('ja-JP')} 行までです`); continue; }
    data.push({ key, name: str('name') || key, source: str('source'), license: str('license'), columns, rows: rows.map((r) => columns.map((_, i) => (r[i] ?? '').trim())) });
  }
  return { data, problems };
}
