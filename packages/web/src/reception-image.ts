/**
 * @file 会社が用意した受付係の絵を、送る前に整える（仕様書 第56.31.2節）。
 *
 * 長い辺を縮めて描き直し、撮った場所などの付帯情報を捨てる。PNG の透けは残す。
 */

/** 送る絵の長い辺（画素）。端末に出す大きさ（最大 360 の 3 倍ほど）に足りる */
const SIDE = 1200;

/**
 * 選んだファイルを、受付係の絵として送れる形にする。
 *
 * @returns 送る絵。画像として読めなければ理由
 */
export async function receptionImageOf(file: File): Promise<{ image: Blob } | { error: string }> {
  if (file.type !== 'image/png' && file.type !== 'image/jpeg') return { error: 'PNG か JPEG の絵を選んでください' };
  if (file.size > 20 * 1024 * 1024) return { error: '絵が大きすぎます（20 MB まで）' };
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { return { error: '絵を読めませんでした' }; }
  try {
    if (bmp.width * bmp.height > 50_000_000) return { error: '絵の画素が多すぎます' };
    const s = Math.min(1, SIDE / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * s));
    c.height = Math.max(1, Math.round(bmp.height * s));
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    const image = await new Promise<Blob | null>((r) => c.toBlob(r, file.type, 0.92));
    return image ? { image } : { error: '絵を縮められませんでした' };
  } finally {
    bmp.close();
  }
}
