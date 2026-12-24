/**
 * @file 画面から入れた表を、本体に足すファイルとして書き出す（仕様書 第59.12.5節「ローカル・自社運用」）。
 *
 * ローカル・自社運用は運営のサーバーを見に行かないので、次のリリースで本体に入れて届ける。書き出したものを人が直さずに置けるよう、
 * ファイルの頭の説明・型・出どころまで入れる。
 */

import type { LawEntryTableId, LawTableEntry } from '@m2office/shared';
import type { LawTableValue } from './build.js';

const KINDS: Record<LawEntryTableId, { type: string; name: string; list: string }> = {
  withholding: { type: 'WithholdingMonthly', name: 'WITHHOLDING', list: 'withholding' }, bonus: { type: 'BonusRates', name: 'BONUS', list: 'bonus' },
  health: { type: 'HealthRates', name: 'HEALTH', list: 'health' }, care: { type: 'RateTable', name: 'CARE', list: 'care' },
  child: { type: 'RateTable', name: 'CHILD_SUPPORT', list: 'childSupport' }, employment: { type: 'EmploymentRates', name: 'EMPLOYMENT', list: 'employment' },
};

/** 1 行に収まる短い並びはまとめ、長いものは 1 行ずつにする。 */
function print(v: unknown, indent: string): string {
  const flat = JSON.stringify(v);
  if (flat.length <= 140 || v === null || typeof v !== 'object') return flat;
  const inner = `${indent}  `;
  const rows = Array.isArray(v) ? v.map((x) => `${inner}${print(x, inner)},`) : Object.entries(v).map(([k, x]) => `${inner}${JSON.stringify(k)}: ${print(x, inner)},`);
  return `${Array.isArray(v) ? '[' : '{'}\n${rows.join('\n')}\n${indent}${Array.isArray(v) ? ']' : '}'}`;
}

/**
 * 本体のデータのファイルの文を作る。
 *
 * @param how 何と照らし合わせたか
 * @param checkedOn 確かめた日（YYYY-MM-DD）
 * @returns ファイルの名前と中身。置き場は `packages/core/src/hr/law/`
 */
export function lawTableSource(e: Pick<LawTableEntry, 'table' | 'effectiveOn' | 'version' | 'source' | 'files'>, value: LawTableValue, how: string, checkedOn: string): { name: string; text: string } {
  const k = KINDS[e.table];
  const year = Number(e.effectiveOn.slice(0, 4));
  const constant = `${k.name}_R${year - 2018}`;
  const text = [
    '/**',
    ` * @file ${e.version}（仕様書 第30.10.2節）。マスター管理画面の「法令の表」から書き出したもの。数を手で直さない。`,
    ' *',
    ` * \`index.ts\` の \`LAW_BOOK.${k.list}\` に \`${constant}\` を足す。`,
    ...e.files.map((f) => ` * もとのファイル: ${f.url}（SHA-256 ${f.sha256}）`),
    ' */', '',
    `import type { ${k.type} } from './types.js';`, '',
    `/** ${e.version}。 */`,
    `export const ${constant}: ${k.type} = {`,
    `  version: ${JSON.stringify(e.version)},`,
    `  source: ${JSON.stringify(e.source)},`,
    `  checkedOn: ${JSON.stringify(checkedOn)},`,
    `  review: { status: 'verified', on: ${JSON.stringify(checkedOn)}, how: ${JSON.stringify(how)} },`,
    ...Object.entries(value).map(([key, v]) => `  ${key}: ${print(v, '  ')},`),
    '};', '',
  ].join('\n');
  return { name: `${e.table}-${year}.ts`, text };
}
