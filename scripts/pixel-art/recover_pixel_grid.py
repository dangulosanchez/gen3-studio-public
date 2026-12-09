#!/usr/bin/env python3
"""Recover true pixel art from an upscaled / JPEG'd image of it.

    recover_pixel_grid.py <in-image> <out.png> [--size 64] [--max-colours 15]
    recover_pixel_grid.py --selftest

For art that IS pixel art underneath (every fake pixel one flat colour) but
reached you upscaled by an unknown, often non-integer factor, maybe JPEG'd,
maybe already squeezed to the wrong size. It needs an underlying regular grid.

Steps: measure the fake-pixel period + phase from edge energy (Fourier scan),
take each cell's interior median, snap cells to a palette of clustered
colours, make only border-connected background transparent (enclosed
background-coloured pixels such as eye glints stay opaque), pad to --size with
feet on the bottom row. Writes an indexed PNG (index 0 = transparent) and a
10x preview beside it. Needs numpy + Pillow.
"""
import argparse
import sys
from collections import deque

import numpy as np
from PIL import Image


def find_grid(gray):
    """Return (period, phase_x, phase_y) of the fake-pixel grid."""
    out = []
    for axis in (1, 0):
        e = np.abs(np.diff(gray, axis=axis)).sum(1 - axis)
        e = e - e.mean()
        n = np.arange(len(e))
        periods = np.arange(4, 80, 0.05)
        spec = np.array([(e * np.exp(2j * np.pi * n / p)).sum() for p in periods])
        out.append((periods, spec))
    # x and y share a period: sum magnitudes. Harmonics (p/2, p/3) also peak,
    # so take the LARGEST period whose peak is near the strongest one.
    mag = np.abs(out[0][1]) + np.abs(out[1][1])
    periods = out[0][0]
    peaks = [i for i in range(1, len(mag) - 1)
             if mag[i] >= mag[i - 1] and mag[i] >= mag[i + 1] and mag[i] >= 0.6 * mag.max()]
    i = max(peaks, key=lambda k: periods[k])
    p = periods[i]
    # diff index n is the step between pixels n and n+1, so the boundary is n+1
    phases = [(np.angle(spec[i]) / (2 * np.pi) * p + 1) % p for _, spec in out]
    return p, phases[0], phases[1]


def sample_cells(rgb, p, phx, phy):
    """Median of the central half of every cell; also the worst cell spread."""
    h, w, _ = rgb.shape
    # first boundary at phase (or phase - p if that still lands on-canvas)
    x0 = phx - p if phx - p > -p / 2 else phx
    y0 = phy - p if phy - p > -p / 2 else phy
    nx = int(round((w - x0) / p))  # a cell counts if most of it is on canvas
    ny = int(round((h - y0) / p))
    m = p / 4
    cells = np.zeros((ny, nx, 3))
    spread = 0.0
    for j in range(ny):
        for i in range(nx):
            ya, yb = int(max(0, y0 + p * j + m)), int(min(h, y0 + p * (j + 1) - m))
            xa, xb = int(max(0, x0 + p * i + m)), int(min(w, x0 + p * i + p - m))
            blk = rgb[ya:yb, xa:xb].reshape(-1, 3)
            cells[j, i] = np.median(blk, 0)
            spread = max(spread, float(np.abs(blk - cells[j, i]).mean(0).max()))
    return cells, spread


def cluster(cells, radius=24):
    """Greedy colour clusters, biggest first: [(mean_rgb, count)]."""
    groups = []
    for px in cells.reshape(-1, 3):
        for g in groups:
            if np.abs(g[0] - px).max() < radius:
                g[1].append(px)
                break
        else:
            groups.append([px, [px]])
    res = [(np.mean(g[1], 0).round().astype(int), len(g[1])) for g in groups]
    return sorted(res, key=lambda t: -t[1])


def border_flood(mask):
    """True where mask is set AND connected (4-way) to the image border."""
    h, w = mask.shape
    seen = np.zeros_like(mask)
    q = deque((y, x) for y in range(h) for x in range(w)
              if (y in (0, h - 1) or x in (0, w - 1)) and mask[y, x])
    for y, x in q:
        seen[y, x] = True
    while q:
        y, x = q.popleft()
        for yy, xx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
            if 0 <= yy < h and 0 <= xx < w and mask[yy, xx] and not seen[yy, xx]:
                seen[yy, xx] = True
                q.append((yy, xx))
    return seen


def recover(rgb, size=64, max_colours=15):
    gray = rgb.sum(2)
    p, phx, phy = find_grid(gray)
    cells, spread = sample_cells(rgb, p, phx, phy)
    pal = cluster(cells)
    corner = cells[[0, 0, -1, -1], [0, -1, 0, -1]]
    bg_i = min(range(len(pal)), key=lambda k: np.abs(corner - pal[k][0]).sum())
    report = {"period": round(p, 3), "phase": (round(phx, 2), round(phy, 2)),
              "grid": cells.shape[:2], "worst_cell_spread": round(spread, 1),
              "colours": [(tuple(c), n) for c, n in pal], "background": tuple(pal[bg_i][0])}
    cols = np.array([c for c, _ in pal])
    idx = np.argmin(((cells[:, :, None] - cols[None, None]) ** 2).sum(3), 2)
    bg = border_flood(idx == bg_i)
    opaque = sorted(set(np.unique(idx[~bg])))
    if len(opaque) > max_colours:
        raise SystemExit(f"{len(opaque)} opaque colours > {max_colours}: not clean pixel art; "
                         f"needs real quantisation (see guide). {report}")
    remap = {k: n + 1 for n, k in enumerate(opaque)}
    grid = np.vectorize(lambda k: remap.get(k, 0))(idx)
    grid[bg] = 0
    ys, xs = np.nonzero(grid)
    grid = grid[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    gh, gw = grid.shape
    if gh > size or gw > size:
        raise SystemExit(f"art is {gw}x{gh}, bigger than {size}: needs a real reduction (see guide). {report}")
    out = np.zeros((size, size), np.uint8)
    left = (size - gw) // 2
    out[size - gh:, left:left + gw] = grid  # feet on the bottom row
    palette = [(255, 0, 255)] + [tuple(cols[k]) for k in opaque]
    return out, palette, report


def save(out, palette, path):
    img = Image.fromarray(out, "P")
    flat = [v for c in palette for v in c] + [0] * 3 * (16 - len(palette))
    img.putpalette(flat)
    img.save(path, transparency=0)
    rgba = img.convert("RGBA")
    prev = Image.new("RGBA", img.size, (200, 200, 200, 255))
    prev.alpha_composite(rgba)
    prev.resize((img.width * 10, img.height * 10), Image.NEAREST).save(path.rsplit(".", 1)[0] + "-preview-10x.png")


def selftest():
    rng = np.random.default_rng(1)
    cols = np.array([[255, 255, 255], [0, 0, 0], [40, 93, 125], [142, 192, 199], [29, 173, 101]])
    art = np.zeros((40, 30), int)  # 0 = white background
    art[5:38, 6:24] = 1
    art[7:36, 8:22] = rng.integers(2, 5, (29, 14))
    art[10, 10] = 1
    art[9, 9] = 0  # enclosed white glint: must stay opaque
    up = Image.fromarray(cols[art].astype(np.uint8)).resize((round(30 * 13.7), round(40 * 13.7)), Image.NEAREST)
    canvas = Image.new("RGB", (480, 620), (255, 255, 255))
    canvas.paste(up, (21, 17))
    buf = __import__("io").BytesIO()
    canvas.save(buf, "JPEG", quality=85)
    rgb = np.asarray(Image.open(buf).convert("RGB")).astype(float)
    out, palette, rep = recover(rgb, size=64)
    assert abs(rep["period"] - 13.7) < 0.1, rep
    got = out[out.any(1)][:, out.any(0)]
    want = art[5:38, 6:24]
    assert got.shape == want.shape, (got.shape, want.shape)
    pal = np.array(palette)
    assert (np.abs(pal[got] - cols[want]).max(2)[got > 0] < 24).all(), "colour mismatch"
    assert got[9 - 5, 9 - 6] != 0, "enclosed glint went transparent"
    print("selftest ok", rep["period"], rep["grid"])


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("inp", nargs="?")
    ap.add_argument("out", nargs="?")
    ap.add_argument("--size", type=int, default=64)
    ap.add_argument("--max-colours", type=int, default=15)
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args()
    if a.selftest:
        selftest()
        sys.exit()
    rgb = np.asarray(Image.open(a.inp).convert("RGB")).astype(float)
    out, palette, rep = recover(rgb, a.size, a.max_colours)
    save(out, palette, a.out)
    for k, v in rep.items():
        print(f"{k}: {v}")
