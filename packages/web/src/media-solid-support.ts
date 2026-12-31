/**
 * @file 立体の文字の本格版を、このパソコンで描けるかを確かめる（仕様書 第64.7.1節）。描けなければ、画面はボタンを出さない。
 *
 * 描く部品（three.js）は大きいので、確かめるだけの部品をここに分ける。
 */

/** GPU を使わずに描いている印（遅くて、1 場面に何十分もかかる）。 */
const SOFTWARE = /swiftshader|llvmpipe|software|basic render/i;

/** 映像の書き出しの設定。書き出せなければ `null`。 */
export async function encoderConfig(width: number, height: number, framerate: number): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined') return null;
  const config: VideoEncoderConfig = { codec: 'avc1.640028', width, height, framerate, bitrate: 14_000_000, avc: { format: 'avc' } };
  return await VideoEncoder.isConfigSupported(config).then((r) => r.supported === true, () => false) ? config : null;
}

/** GPU があるか。 */
function hasGpu(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return false;
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '');
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return !SOFTWARE.test(name);
}

/** 本格版を描けるか。 */
export async function canPolish(): Promise<boolean> {
  return !!await encoderConfig(1920, 1080, 30) && hasGpu();
}
