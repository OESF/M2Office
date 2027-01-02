/**
 * @file 会議室・社用車・備品の予約（内蔵の拡張。仕様書 第37章）の入口。
 */

export * from './store.js';
export * from './service.js';
export { planSeriesChange, seriesDates, type SeriesChangePlan, type SeriesOccurrence, type SeriesRule } from './series.js';
export * from './package.js';
