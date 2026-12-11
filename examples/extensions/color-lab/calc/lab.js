/**
 * @file sRGB（IEC 61966-2-1）の 0〜255 の値を CIE 1976 L*a*b*（D65）にする。
 * 線形にする式は IEC 61966-2-1、行列は sRGB の原色と D65 の白から求めたもの（B. Lindbloom の RGB/XYZ の表）、
 * L*a*b* の式は CIE 15 による。基準の白は行列の行の和（D65）。
 *
 * M2Office のサーバーでは動かず、使う人のブラウザーの外と通信できない囲いの中だけで動く（仕様書 第50.19.8節）。
 */
function calculate(input) {
  var M = [
    [0.4124564, 0.3575761, 0.1804375],
    [0.2126729, 0.7151522, 0.0721750],
    [0.0193339, 0.1191920, 0.9503041]
  ];
  function lin(v) {
    var c = v / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  var rgb = [lin(input.r), lin(input.g), lin(input.b)];
  var xyz = M.map(function (row) { return row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2]; });
  var white = M.map(function (row) { return row[0] + row[1] + row[2]; });
  var e = 216 / 24389, k = 24389 / 27;
  var f = xyz.map(function (v, i) {
    var t = v / white[i];
    return t > e ? Math.cbrt(t) : (k * t + 16) / 116;
  });
  return { l: 116 * f[1] - 16, a: 500 * (f[0] - f[1]), b: 200 * (f[1] - f[2]) };
}
