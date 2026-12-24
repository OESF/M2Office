/**
 * @file 本体に入れて配る、制度の変更の知らせと、まだ対応していない変更（仕様書 第59.7.1節・第59.12.7節）。マスター管理画面の「法令の表」から書き出したもの。手で直さない。
 *
 * ローカル・自社運用は運営のサーバーを見に行かないので、次のリリースに入れて届ける。
 */

import type { LawBulletinPost, LawGap } from '@m2office/shared';

/** 本体に入れた知らせ（古い順）。 */
export const BUNDLED_LAW_BULLETINS: LawBulletinPost[] = [];

/** まだ対応していない変更（施行日が先のものを含む）。 */
export const BUNDLED_LAW_GAPS: LawGap[] = [];
