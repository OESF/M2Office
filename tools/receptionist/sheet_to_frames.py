# -*- coding: utf-8 -*-
"""受付係の口の形のシートを、端末で差し替える 7 枚の絵にする（仕様書 第56.24節）。

使い方: python3 tools/receptionist/sheet_to_frames.py <シートの画像> <出力のディレクトリ> [確かめ用の画像]

シートは、1 人の 8 つの顔を横 4 マス × 縦 2 マスに並べた 1 枚（16:9。マスの間に細い白い線）。
並びは左上から ふだん・瞬き・あ・い・う・え・お・ふだん（8 マス目は使わない）。

- マスの間の白い線を探して 8 マスに切り分け、2〜7 マス目をふだんの顔に位置を合わせる（目と口のあたりは比べない）
- 生成した絵は、口の形のマスで目や眉まで少し変わる。そのまま差し替えると話すたびに目元が動くので、
  **ふだんの顔を土台にし、口の形の絵からは口元だけ、瞬きの絵からは目元だけを、境目をぼかし色を合わせて重ねる**
- 5:6 に切り出し、500×600 の JPEG（base・blink・a・i・u・e・o）を書く

要るもの: Pillow と NumPy。
"""
import sys, pathlib
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

FRAMES = ['base', 'blink', 'a', 'i', 'u', 'e', 'o']
OUT_W, OUT_H = 500, 600
CROP_W, CROP_H = 450, 540


def arr(im):
    return np.asarray(im).astype(np.float32)


def blur(a, r):
    return arr(Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(r)))


def gray(im):
    return arr(im.convert('L'))


def runs(flags):
    """真の続く区間の (始め, 終わり) の並び。"""
    out, start = [], None
    for i, f in enumerate(list(flags) + [False]):
        if f and start is None:
            start = i
        elif not f and start is not None:
            out.append((start, i - 1)); start = None
    return out


def split(sheet):
    """白い線で 8 マスに分け、どれも同じ大きさで、マスの真ん中から切る。"""
    g = gray(sheet)
    h, w = g.shape
    cols = [r for r in runs(g.mean(axis=0) > 247) if 0 < r[0] and r[1] < w - 1]
    rows = [r for r in runs(g.mean(axis=1) > 247) if 0 < r[0] and r[1] < h - 1]
    if len(cols) != 3 or len(rows) != 1:
        raise SystemExit(f'マスの間の線が見つかりません（縦 {len(cols)} 本・横 {len(rows)} 本。縦 3 本・横 1 本のはず）')
    xs = [0] + [c for r in cols for c in r] + [w - 1]
    ys = [0] + [c for r in rows for c in r] + [h - 1]
    col_spans = [(xs[i], xs[i + 1]) for i in range(0, 8, 2)]
    row_spans = [(ys[i], ys[i + 1]) for i in range(0, 4, 2)]
    cw = min(b - a for a, b in col_spans) - 8
    ch = min(b - a for a, b in row_spans) - 8
    cells = []
    for r in row_spans:
        for c in col_spans:
            cx, cy = (c[0] + c[1]) // 2, (r[0] + r[1]) // 2
            cells.append(sheet.crop((cx - cw // 2, cy - ch // 2, cx - cw // 2 + cw, cy - ch // 2 + ch)))
    return cells


def shifted(im, dx, dy):
    return im.transform(im.size, Image.AFFINE, (1, 0, -dx, 0, 1, -dy), resample=Image.BICUBIC, fillcolor=(225, 225, 225))


def align(base, im):
    """目と口のあたりを除いて、ふだんの顔にいちばん合うずれ（±8 ピクセル）。"""
    b = gray(base)
    h, w = b.shape
    m = np.ones_like(b)
    m[int(h * .28):int(h * .62), int(w * .30):int(w * .70)] = 0
    g = gray(im)
    best, at = None, (0, 0)
    for dx in range(-8, 9):
        for dy in range(-8, 9):
            s = np.roll(np.roll(g, dy, axis=0), dx, axis=1)
            v = float((np.abs(s - b) * m)[8:-8, 8:-8].mean())
            if best is None or v < best:
                best, at = v, (dx, dy)
    return shifted(im, *at), at


def diff(a, b):
    return blur(np.abs(gray(a) - gray(b)), 4)


def peak(d, box):
    x0, y0, x1, y1 = box
    sub = d[y0:y1, x0:x1]
    y, x = np.unravel_index(np.argmax(sub), sub.shape)
    return x0 + int(x), y0 + int(y)


def ellipse_mask(size, boxes, feather):
    m = Image.new('L', size, 0)
    g = ImageDraw.Draw(m)
    for box in boxes:
        g.ellipse(box, fill=255)
    return arr(m.filter(ImageFilter.GaussianBlur(feather))) / 255.0


def paste(base, frame, m):
    """frame の m の所を base に重ねる。境目の色の平均を base に合わせる。"""
    b, f = arr(base), arr(frame)
    ring = (m > 0.05) & (m < 0.5)
    f = np.clip(f + (b[ring].mean(axis=0) - f[ring].mean(axis=0)), 0, 255)
    return Image.fromarray((b * (1 - m[..., None]) + f * m[..., None]).round().astype(np.uint8))


def main():
    if len(sys.argv) < 3:
        raise SystemExit(__doc__)
    sheet = Image.open(sys.argv[1]).convert('RGB')
    out = pathlib.Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    cells = split(sheet)
    base = cells[0]
    w, h = base.size
    aligned = [base]
    for i, c in enumerate(cells[1:7], 2):
        a, at = align(base, c)
        aligned.append(a)
        print(f'マス {i}: ずれ {at}')
    # 目元: 瞬きの絵とふだんの違いが、左右それぞれでいちばん強い所
    de = blur(diff(base, aligned[1]), 6)
    eyes = []
    for box in ((int(w * .25), int(h * .25), w // 2 - 10, int(h * .48)), (w // 2 + 10, int(h * .25), int(w * .75), int(h * .48))):
        ex, ey = peak(de, box)
        eyes.append((ex - 34, ey - 20, ex + 34, ey + 20))
    # 口元: 左右の目の真ん中の下。高さは、5 つの口の形とふだんの違いがいちばん強い所
    mx = (eyes[0][0] + eyes[0][2] + eyes[1][0] + eyes[1][2]) // 4
    dm = blur(sum(diff(base, f) for f in aligned[2:7]) / 5, 10)
    _, my = peak(dm, (mx - 30, int(h * .45), mx + 30, int(h * .72)))
    mouth_box = (mx - 64, my - 40, mx + 64, my + 56)
    eye_m = ellipse_mask((w, h), eyes, 6)
    mouth_m = ellipse_mask((w, h), [mouth_box], 9)
    frames = [base, paste(base, aligned[1], eye_m)] + [paste(base, f, mouth_m) for f in aligned[2:7]]
    crop = ((w - CROP_W) // 2, (h - CROP_H) // 2, (w - CROP_W) // 2 + CROP_W, (h - CROP_H) // 2 + CROP_H)
    for name, im in zip(FRAMES, frames):
        im.crop(crop).resize((OUT_W, OUT_H), Image.LANCZOS).save(out / f'{name}.jpg', quality=88, optimize=True, progressive=True)
    print(f'{out} に 7 枚を書きました（目元 {eyes}・口元 {mouth_box}）')
    if len(sys.argv) > 3:
        # 確かめ用: 重ねた範囲を赤で描いたふだんの顔と、7 枚
        dbg = base.copy()
        g = ImageDraw.Draw(dbg)
        for box in eyes + [mouth_box]:
            g.ellipse(box, outline=(255, 0, 0), width=2)
        sheet_img = Image.new('RGB', (CROP_W * 4, CROP_H * 2), 'white')
        for i, im in enumerate([dbg] + frames):
            sheet_img.paste(im.crop(crop), ((i % 4) * CROP_W, (i // 4) * CROP_H))
        sheet_img.save(sys.argv[3], quality=80)


if __name__ == '__main__':
    main()
