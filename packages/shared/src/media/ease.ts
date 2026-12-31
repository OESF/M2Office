/**
 * @file 動画の動きに使う、時間の曲線（仕様書 第64.7節）。0〜1 の進み具合を渡すと、動きの割合を返す。サーバーの描画とブラウザーの描画で同じものを使う。
 */

const clamp = (x: number, a = 0, b = 1): number => Math.min(b, Math.max(a, x));

/** 動きの曲線。どれも、範囲の外の値は端に丸める。 */
export const mediaEase = {
  clamp,
  /** すっと出て、ゆっくり止まる */
  out3: (t: number): number => 1 - (1 - clamp(t)) ** 3,
  /** もっと鋭く出て止まる */
  out5: (t: number): number => 1 - (1 - clamp(t)) ** 5,
  /** ゆっくり動き始めて、速く抜ける */
  in3: (t: number): number => clamp(t) ** 3,
  /** ゆっくり始まり、ゆっくり止まる */
  inOut: (x: number): number => { const t = clamp(x); return t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2; },
  /** 行き過ぎてから戻る。`c` が大きいほど行き過ぎる */
  back: (x: number, c = 1.7): number => { const t = clamp(x); return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2; },
  /** 落ちて弾む */
  bounce: (x: number): number => {
    let t = clamp(x);
    const n = 7.5625;
    const d = 2.75;
    if (t < 1 / d) return n * t * t;
    if (t < 2 / d) { t -= 1.5 / d; return n * t * t + 0.75; }
    if (t < 2.5 / d) { t -= 2.25 / d; return n * t * t + 0.9375; }
    t -= 2.625 / d;
    return n * t * t + 0.984375;
  },
  mix: (a: number, b: number, k: number): number => a + (b - a) * k,
  /** 番号から決まる、ばらけた数（0〜1）。いつ描いても同じになる */
  noise: (i: number): number => { const x = Math.sin(i * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); },
} as const;
