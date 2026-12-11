/**
 * @file 2 つの L*a*b* の色差 ΔE00（CIEDE2000。CIE 142-2001、重みは kL = kC = kH = 1）。
 * 書き方は Sharma, Wu, Dalal "The CIEDE2000 Color-Difference Formula" (2005) の手順に従う。
 *
 * M2Office のサーバーでは動かず、使う人のブラウザーの外と通信できない囲いの中だけで動く（仕様書 第50.19.8節）。
 */
function calculate(input) {
  var rad = Math.PI / 180;
  var L1 = input.l1, a1 = input.a1, b1 = input.b1, L2 = input.l2, a2 = input.a2, b2 = input.b2;
  var C1 = Math.sqrt(a1 * a1 + b1 * b1), C2 = Math.sqrt(a2 * a2 + b2 * b2);
  var Cm = (C1 + C2) / 2;
  var G = 0.5 * (1 - Math.sqrt(Math.pow(Cm, 7) / (Math.pow(Cm, 7) + Math.pow(25, 7))));
  var a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  var C1p = Math.sqrt(a1p * a1p + b1 * b1), C2p = Math.sqrt(a2p * a2p + b2 * b2);
  function hue(b, ap) {
    if (b === 0 && ap === 0) return 0;
    var h = Math.atan2(b, ap) / rad;
    return h < 0 ? h + 360 : h;
  }
  var h1p = hue(b1, a1p), h2p = hue(b2, a2p);
  var dLp = L2 - L1, dCp = C2p - C1p;
  var dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  var dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(dhp / 2 * rad);
  var Lpm = (L1 + L2) / 2, Cpm = (C1p + C2p) / 2;
  var hpm = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hpm = (h1p + h2p) / 2;
    else hpm = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
  }
  var T = 1 - 0.17 * Math.cos((hpm - 30) * rad) + 0.24 * Math.cos(2 * hpm * rad) + 0.32 * Math.cos((3 * hpm + 6) * rad) - 0.20 * Math.cos((4 * hpm - 63) * rad);
  var dTheta = 30 * Math.exp(-Math.pow((hpm - 275) / 25, 2));
  var Rc = 2 * Math.sqrt(Math.pow(Cpm, 7) / (Math.pow(Cpm, 7) + Math.pow(25, 7)));
  var Sl = 1 + 0.015 * Math.pow(Lpm - 50, 2) / Math.sqrt(20 + Math.pow(Lpm - 50, 2));
  var Sc = 1 + 0.045 * Cpm, Sh = 1 + 0.015 * Cpm * T;
  var Rt = -Math.sin(2 * dTheta * rad) * Rc;
  var de = Math.sqrt(Math.pow(dLp / Sl, 2) + Math.pow(dCp / Sc, 2) + Math.pow(dHp / Sh, 2) + Rt * (dCp / Sc) * (dHp / Sh));
  return { de: de };
}
