/**
 * @file 給与の表を、公式のファイルから作って画面から入れる部品（仕様書 第59.12.5節、ADR-0198・ADR-0200）のまとめ。
 */

export * from './build.js';
export * from './check.js';
export * from './employment.js';
export * from './export.js';
export { compareValues, readGrids, type Cell, type Grid } from './grid.js';
export * from './kenpo.js';
export * from './store.js';
export * from './withholding.js';
