/**
 * @file 公式のヘルプの記事の図（画面の見本）。本文の図の行を拾い、置き場から図を読む。
 *
 * 図は `docs/help/images/` の PNG で、本文から `![説明](images/名前.png)` を 1 行に 1 枚で指す。
 * 画面にだけ出し、検索と秘書の答えの材料には入れない（`withoutHelpImages`）。
 *
 * @see 仕様書 第6.10.9.1節 記事の図
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** 図のファイルの名前。小文字・数字・ハイフンの PNG だけ（置き場の外を指す書き方を受けない）。 */
const IMAGE_NAME = /^[a-z0-9][a-z0-9-]{0,63}\.png$/;
/** 図の行（`![説明](images/名前.png)`）。 */
const IMAGE_LINE = /^!\[[^\]]*\]\(images\/[^)\s]+\)$/;

/**
 * 本文から図の行を除く。
 *
 * @remarks 図の説明（代わりの文字）は、画面に出ているものを文で並べた長い 1 行になる。検索で本文より先に当たったり、秘書の答えに記号のまま出たりするのを防ぐ
 */
export function withoutHelpImages(body: string): string {
  if (!body.includes('](images/')) return body;
  return body.split('\n').filter((l) => !IMAGE_LINE.test(l.trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * ヘルプの記事の図を読む。
 *
 * @param dir 記事の置き場（`docs/help`）
 * @param name `images/` の中のファイルの名前（`mail-list.png`）
 * @returns PNG の中身。名前が決まりに合わないとき・無いときは null
 * @remarks 読むだけ。`images/` の外と PNG 以外は名前の決まりで断る（`../` などで置き場の外を読ませない）
 */
export function readHelpImage(dir: string, name: string): Buffer | null {
  if (!IMAGE_NAME.test(name)) return null;
  try { return readFileSync(join(dir, 'images', name)); } catch { return null; }
}
