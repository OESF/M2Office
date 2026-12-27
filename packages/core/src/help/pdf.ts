/**
 * @file 画面のヘルプの「PDF で読む」から開く本（仕様書 第23.8.16節・第6.10.7.3節）。置き場は `docs/pdf/`。
 *
 * サーバーには PDF を組む道具が無いので、リリースのときに作ったものをリポジトリに入れて配る（`tools/pdf/build_help_pdfs.py`）。
 * だれに読ませるかは呼び出し側（API）が決める。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appPath } from '../app-root.js';

/** 本の置き場。既定はリポジトリ直下（本番の組み立てでは実行の場所）の `docs/pdf`。 */
export function helpPdfDir(): string {
  return process.env['HELP_PDF_DIR'] ?? appPath('docs', 'pdf');
}

/** PDF の名前の決まり（英小文字・数字・ハイフン）。置き場の外を指せない形だけを認める。 */
const PDF_NAME = /^[a-z0-9][a-z0-9-]{0,63}\.pdf$/;

/** 本の 1 冊。 */
export interface HelpBook {
  /** `docs/pdf/` の中のファイルの名前。 */
  name: string;
  /** 画面と、保存するときの名前。 */
  title: string;
}

/** マスター管理画面のヘルプから開く本。ログインした運営者だけが読む。 */
export const OPS_BOOKS: readonly HelpBook[] = [
  { name: 'server-admin-manual.pdf', title: 'サーバー管理者マニュアル' },
  { name: 'ops-manual.pdf', title: '運営者マニュアル' },
];

/**
 * 本を読む。
 *
 * @param dir 置き場（`docs/pdf`）
 * @returns PDF の中身。名前が決まりに合わないとき・無いときは null
 */
export function readHelpPdf(dir: string, name: string): Buffer | null {
  if (!PDF_NAME.test(name)) return null;
  try { return readFileSync(join(dir, name)); } catch { return null; }
}

/**
 * 本を配るときの見出し。ブラウザーの中で開き、保存するときは日本語の題名にする。
 *
 * @remarks 人事・給与の本は読める人が限られるので、端末に残させない（`no-store`）
 */
export function helpPdfHeaders(title: string): Record<string, string> {
  return {
    'content-type': 'application/pdf',
    'content-disposition': `inline; filename="manual.pdf"; filename*=UTF-8''${encodeURIComponent(`${title}.pdf`)}`,
    'x-content-type-options': 'nosniff',
    'cache-control': 'private, no-store',
  };
}
