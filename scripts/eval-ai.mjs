/**
 * @file 本物の推論を使う問題集の、共通の入口（仕様書 第20.2.8.7節、ADR-0243）。各 `eval-*.mjs` が最初に読み込む。
 *
 * - **半額の口（Flex）で頼む。** 返事に 1〜15 分かかることがあり、混むと断られるので、推論の口が待って頼み直す。
 *   急ぐときは `--standard` を付けると、ふつうの口（定価）で頼む。Web の検索は、いつもふつうの口で頼む
 * - **前払いの残高がなくなったら（402）、残りを送らずに止める。** そこまでの成績は合否に使えないため、終わりにそう出し、終了コードを 3 にする
 */

process.env.M2O_EVAL_FLEX = process.argv.includes('--standard') ? '' : 'on';

const GEMINI = new URL(process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').host;
const send = globalThis.fetch;
/** 残高切れの返事の中身。一度でも返ったら入る。 */
let empty = null;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.host !== GEMINI) return send(input, init);
  if (empty !== null) return new Response(empty, { status: 402, headers: { 'content-type': 'application/json' } });
  const res = await send(input, init);
  if (res.status === 402) {
    if (empty === null) console.error('前払いの残高がなくなりました（402）。残りは送らずに終えます');
    empty = await res.clone().text().catch(() => '{}');
  }
  return res;
};

process.on('exit', () => {
  if (empty === null) return;
  console.error('残高切れで止まりました。この成績は合否に使わないでください（残高を足してから、足りない分だけを回します）');
  process.exitCode = 3;
});
