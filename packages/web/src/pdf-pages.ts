/**
 * @file PDF のページを、ブラウザの中で 1 枚ずつ画像にする（仕様書 第31.19.3節）。サイネージに PDF を入れるときだけ読み込む。
 *
 * ファイルはサーバーに送らない。描くだけで、PDF の中のスクリプト・リンク・添付は動かさない（不変則 I-6）。
 * 日本語の字の表・標準の字体・画像を読む部品は、pdf.js に付いているものを自分の所から配る（`vite.config.ts` の `pdfjsFiles`）。
 */

import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { SIGNAGE_LIMITS } from '@m2office/shared';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** 画像の長い辺（ほかの画像の素材と同じ。第31.6.1節）。 */
const SIDE = 1920;
/** これより大きい PNG は、写真の多いページとみて JPEG にする。 */
const PNG_MAX = 1.5 * 1024 * 1024;

const toBlob = (c: HTMLCanvasElement, type: string) => new Promise<Blob | null>((r) => c.toBlob(r, type, 0.9));

/**
 * ページを先頭から 1 枚ずつ画像にし、できるたびに渡す（100 枚を一度に抱えない）。
 *
 * @param onPage 画像と、縮小画像を作るためのキャンバス。終わるまで次のページに進まない
 * @throws 読めない・パスワードが付いている・ページが多すぎるとき（文は利用者にそのまま見せてよい）
 */
export async function pdfPages(file: Blob, onPage: (page: { image: Blob; canvas: HTMLCanvasElement; n: number; total: number }) => Promise<void>): Promise<void> {
  const base = `${import.meta.env.BASE_URL}assets/pdfjs-${pdfjs.version}/`;
  const task = pdfjs.getDocument({
    data: await file.arrayBuffer(),
    cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}standard_fonts/`, wasmUrl: `${base}wasm/`, iccUrl: `${base}iccs/`,
  });
  try {
    const doc = await task.promise.catch((err: unknown) => {
      throw new Error((err as Error | null)?.name === 'PasswordException'
        ? 'パスワードの付いた PDF は入れられません。パスワードを外して保存したものを入れてください' : 'PDF として読めませんでした');
    });
    const total = doc.numPages;
    if (total > SIGNAGE_LIMITS.pages) throw new Error(`${SIGNAGE_LIMITS.pages} ページまでです（このファイルは ${total} ページ）`);
    for (let n = 1; n <= total; n += 1) {
      const page = await doc.getPage(n);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: SIDE / Math.max(size.width, size.height) });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      // 「印刷」の描き方にする。「画面」の描き方は、ほかのタブを見ている間に止まる
      await page.render({ canvas, viewport, background: '#ffffff', intent: 'print' }).promise;
      const png = await toBlob(canvas, 'image/png');
      const image = png && png.size <= PNG_MAX ? png : await toBlob(canvas, 'image/jpeg') ?? png;
      if (!image) throw new Error(`${n} ページ目を画像にできませんでした`);
      await onPage({ image, canvas, n, total });
      page.cleanup();
      canvas.width = 0;
    }
  } finally {
    await task.destroy();
  }
}
