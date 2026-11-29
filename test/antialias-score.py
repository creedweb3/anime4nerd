"""Scores test/antialias-e2e.mjs output: the renderer's own downscale ("aa") and the browser's
plain bilinear shrink of the full-size output, each against a Lanczos reference shrink of that
same output. Lower error = closer to a clean shrink; "jaggies" is error on edge pixels only,
where stair steps show. "halos" is ringing: how far, on average, the shrink goes outside the
range of the full-size pixels around each output pixel (in luma levels; 0 = none).

    python test/antialias-score.py <out dir of antialias-e2e.mjs>
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image


def bilinear_4tap(img: np.ndarray, w: int, h: int) -> np.ndarray:
    """What a GPU compositor does when it draws a big texture small: one bilinear sample per pixel."""
    H, W = img.shape[:2]
    ys = (np.arange(h) + 0.5) * H / h - 0.5
    xs = (np.arange(w) + 0.5) * W / w - 0.5
    y0 = np.clip(np.floor(ys).astype(int), 0, H - 1); y1 = np.clip(y0 + 1, 0, H - 1)
    x0 = np.clip(np.floor(xs).astype(int), 0, W - 1); x1 = np.clip(x0 + 1, 0, W - 1)
    fy = np.clip(ys - np.floor(ys), 0, 1)[:, None, None]; fx = np.clip(xs - np.floor(xs), 0, 1)[None, :, None]
    a = img[y0][:, x0]; b = img[y0][:, x1]; c = img[y1][:, x0]; d = img[y1][:, x1]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def luma(img: np.ndarray) -> np.ndarray:
    return img[..., 0] * 0.2126 + img[..., 1] * 0.7152 + img[..., 2] * 0.0722


def halos(img: np.ndarray, full: np.ndarray) -> float:
    """Mean luma by which each pixel leaves the min-max range of the full-size pixels under it."""
    h, w = img.shape[:2]
    fh, fw = full.shape[:2]
    ratio = fw / w
    r = int(np.ceil(ratio))  # +-r full-size pixels around each output pixel's centre
    fl = np.pad(luma(full), r, mode='edge')
    win = np.lib.stride_tricks.sliding_window_view(fl, (2 * r + 1, 2 * r + 1))
    cy = np.clip(np.round((np.arange(h) + 0.5) * fh / h - 0.5).astype(int), 0, fh - 1)
    cx = np.clip(np.round((np.arange(w) + 0.5) * fw / w - 0.5).astype(int), 0, fw - 1)
    patch = win[cy][:, cx]
    lo, hi = patch.min(axis=(2, 3)), patch.max(axis=(2, 3))
    y = luma(img)
    return float((np.maximum(0, lo - y) + np.maximum(0, y - hi)).mean())


def main(out: Path) -> None:
    totals: dict[str, list[tuple[float, float, float, float]]] = {}
    for full_path in sorted(out.glob('*_full.png')):
        name = full_path.name[: -len('_full.png')]
        full_img = Image.open(full_path).convert('RGB')
        variants = {p.stem[len(name) + 1:]: p for p in sorted(out.glob(f'{name}_aa-*.png'))}
        first = np.asarray(Image.open(next(iter(variants.values()))).convert('RGB'), dtype=np.float64)
        h, w = first.shape[:2]
        ref = np.asarray(full_img.resize((w, h), Image.LANCZOS), dtype=np.float64)
        gy, gx = np.gradient(luma(ref))
        mag = np.hypot(gx, gy)
        edges = mag > np.percentile(mag, 95)
        full_arr = np.asarray(full_img, dtype=np.float64)
        imgs = {'browser': bilinear_4tap(full_arr, w, h)}
        imgs.update({k: np.asarray(Image.open(p).convert('RGB'), dtype=np.float64) for k, p in variants.items()})
        for k, img in imgs.items():
            err = np.abs(luma(img) - luma(ref))
            psnr = 10 * np.log10(255 ** 2 / ((img - ref) ** 2).mean())
            totals.setdefault(k, []).append((err.mean(), err[edges].mean(), psnr, halos(img, full_arr)))
        Image.fromarray(np.clip(imgs['browser'], 0, 255).astype(np.uint8)).save(out / f'{name}_browser.png')
        Image.fromarray(ref.astype(np.uint8)).save(out / f'{name}_reference.png')
    print(f'{len(next(iter(totals.values())))} frames, error against a Lanczos shrink of the same output (lower = better)')
    for k, rows in totals.items():
        m = np.mean(rows, axis=0)
        print(f'{k:26s} err {m[0]:.2f}  edges {m[1]:.2f}  PSNR {m[2]:.1f}  halos {m[3]:.3f}')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
