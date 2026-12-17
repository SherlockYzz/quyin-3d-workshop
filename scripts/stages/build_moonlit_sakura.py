"""
Museum-Grade 3D Environment Builder: Moonlit Sakura Courtyard (胧月樱 · 晚樱听泉台)
Exports: assets/stages/moonlit_sakura.glb

Crafted for 穹音 3D 乐器工坊 using Blender 5.2.3 LTS:
- Coordinate System: Blender Z-up -> glTF Y-up (x_gl = x_bl, y_gl = z_bl, z_gl = -y_bl)
  Mounted at (0, STAGE_Y=-0.58, 0) in Three.js; floor contact at z_bl = -0.115.
- Animated Node Contract:
  * SakuraStoneLanterns (warm candle-flicker lantern cores + shoji glow)
  * SakuraWaterfall     (luminous moonlit two-tier waterfall cascade)
- Clearance Hard Rules (audited automatically before export):
  * Central dais r < 4.80m completely clear for Z < 4.30m
  * Front +Z (Three.js) / -Y (Blender) corridor |angle_from_+Z| >= 68 deg, max_low_z_gl <= 2.30m
  * Overhead elements inside r < 4.80m strictly at Z >= 4.30m
- Camera Framing (player cam at Three.js (0,1.76,5.12)->(0,0.36,-0.06), FOV 39°):
  * At y_bl=5.2..7.5m, visible frame spans X=±5.8..±7.1m and Z=-0.1..3.15m.
  * Sweeping gnarled ancient sakura bough, weeping night-sakura curtains, sculpted carved
    stone tōrō lanterns, mossy dark basalt waterfall cliff, and Japanese veranda eaves are
    all composed specifically to shine inside BOTH default `player` AND `stage` views!

Run:
  blender --background --python scripts/stages/build_moonlit_sakura.py
  blender --background --python scripts/stages/build_moonlit_sakura.py -- --preview-dir <abs_dir>
"""

import math
import os
import struct
import json
import sys
import tempfile
import bpy
import bmesh
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
from mathutils import Vector, Matrix, Euler

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)
import scenography as art
ROOT_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
OUT_DIR = os.path.join(ROOT_DIR, "assets", "stages")
os.makedirs(OUT_DIR, exist_ok=True)
TEX_CACHE = os.path.join(tempfile.gettempdir(), "quyin_moonlit_sakura_tex")
os.makedirs(TEX_CACHE, exist_ok=True)

FLOOR_Z = -0.115
SKIRT_Z = -0.160


# ============================================================
# PROCEDURAL PBR TEXTURE BAKING (NumPy + Pillow -> Packed WebP)
# ============================================================
def _save_pil_and_load(name, pil_img, colorspace="sRGB", webp_quality=72):
    base = os.path.splitext(name)[0]
    path = os.path.join(TEX_CACHE, base + ".webp")
    pil_img.save(path, format="WEBP", quality=webp_quality, method=6)
    img = bpy.data.images.load(path, check_existing=False)
    img.name = base
    img.colorspace_settings.name = colorspace
    img.pack()
    return img


def _tileable_fbm(h, w, freqs, weights, rng):
    """Generates smooth seamless tileable multi-octave noise in [0, 1]."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / w * (2.0 * math.pi)
    v = yy / h * (2.0 * math.pi)
    acc = np.zeros((h, w), dtype=np.float32)
    wsum = 0.0
    for f, wt in zip(freqs, weights):
        # Sum of random-phase harmonic waves -> 100% seamless & fast
        layer = np.zeros((h, w), dtype=np.float32)
        for _ in range(4):
            kx = int(rng.integers(1, max(2, f + 1))) * (1 if rng.random() > 0.5 else -1)
            ky = int(rng.integers(1, max(2, f + 1))) * (1 if rng.random() > 0.5 else -1)
            ph = float(rng.random() * 2.0 * math.pi)
            layer += np.sin(kx * u + ky * v + ph)
        acc += (layer * 0.25) * wt
        wsum += wt
    acc = acc / max(1e-5, wsum)
    mn, mx = float(acc.min()), float(acc.max())
    return (acc - mn) / max(1e-5, mx - mn)


def _dilate_rgb_into_transparent(rgba_img, iterations=8, fallback_rgb=(242, 182, 206)):
    """Bleeds opaque petal/twig RGB colors into alpha=0 pixels to prevent dark WebGL mipmap fringes."""
    arr = np.array(rgba_img, dtype=np.uint8)
    rgb = arr[:, :, :3].copy()
    alpha = arr[:, :, 3]
    mask = alpha > 16
    for _ in range(iterations):
        up = np.roll(rgb, -1, axis=0); m_up = np.roll(mask, -1, axis=0)
        dn = np.roll(rgb,  1, axis=0); m_dn = np.roll(mask,  1, axis=0)
        lt = np.roll(rgb, -1, axis=1); m_lt = np.roll(mask, -1, axis=1)
        rt = np.roll(rgb,  1, axis=1); m_rt = np.roll(mask,  1, axis=1)
        sum_rgb = (
            up.astype(np.float32) * m_up[:, :, None] +
            dn.astype(np.float32) * m_dn[:, :, None] +
            lt.astype(np.float32) * m_lt[:, :, None] +
            rt.astype(np.float32) * m_rt[:, :, None]
        )
        cnt = m_up.astype(np.float32) + m_dn + m_lt + m_rt
        fill = (~mask) & (cnt > 0)
        rgb[fill] = np.clip(sum_rgb[fill] / cnt[fill, None], 0, 255).astype(np.uint8)
        mask = mask | fill
    rgb[~mask] = fallback_rgb
    # Crisp 1-bit alpha mask for alphaMode="MASK" -> 3x smaller WebP lossless alpha with ZERO visual loss!
    alpha_bin = np.where(alpha >= 96, 255, 0).astype(np.uint8)
    return Image.fromarray(np.dstack([rgb, alpha_bin]), "RGBA")


def _draw_botanical_petal(draw, cx, cy, length, width, angle, col_tip, col_mid, col_base, notch_depth=0.18, tilt=1.0):
    ca, sa = math.cos(angle), math.sin(angle)
    tx, ty = -sa, ca
    pts_norm = [
        (0.06, 0.00), (0.24, 0.26), (0.50, 0.46), (0.78, 0.44), (0.96, 0.26),
        (1.00, 0.11), (1.00 - notch_depth, 0.00), (1.00, -0.11),
        (0.96, -0.26), (0.78, -0.44), (0.50, -0.46), (0.24, -0.26),
    ]
    def xform(sl, sw):
        return [(cx + ca * u * length * sl + tx * v * width * sw,
                 cy + (sa * u * length * sl + ty * v * width * sw) * tilt) for u, v in pts_norm]
    draw.polygon(xform(1.00, 1.00), fill=col_tip)
    draw.polygon(xform(0.76, 0.84), fill=col_mid)
    draw.polygon(xform(0.42, 0.56), fill=col_base)


def _draw_botanical_blossom(draw, cx, cy, radius, rot, pal, foreshorten=1.0):
    for k in range(5):
        a = rot + k * (2.0 * math.pi / 5.0) + math.sin(rot * 3.1 + k * 2.2) * 0.06
        pl = radius * (0.94 + 0.10 * math.sin(k * 1.9 + rot))
        pw = radius * (0.64 + 0.06 * math.cos(k * 2.3 - rot))
        _draw_botanical_petal(draw, cx, cy, pl, pw, a, pal["tip"], pal["mid"], pal["base"], 0.17, foreshorten)
    cr = max(1.8, radius * 0.15)
    draw.ellipse([cx - cr, cy - cr * foreshorten, cx + cr, cy + cr * foreshorten], fill=pal["throat"])
    for s in range(9):
        sa = rot + s * (2.0 * math.pi / 9.0) + 0.22
        sr = radius * (0.28 + 0.09 * (s % 2))
        sx, sy = cx + math.cos(sa) * sr, cy + math.sin(sa) * sr * foreshorten
        draw.line([(cx, cy), (sx, sy)], fill=pal["filament"], width=max(1, int(radius * 0.045)))
        ar = max(1.3, radius * 0.065)
        draw.ellipse([sx - ar, sy - ar, sx + ar, sy + ar], fill=pal["anther"])


def _draw_botanical_bud(draw, cx, cy, size, angle, pal, stem_anchor=None):
    if stem_anchor is not None:
        draw.line([stem_anchor, (cx, cy)], fill=pal["twig"], width=3)
    ca, sa = math.cos(angle), math.sin(angle)
    tx, ty = -sa, ca
    draw.polygon([
        (cx - ca * size * 0.45, cy - sa * size * 0.45),
        (cx + ca * size * 0.15 + tx * size * 0.34, cy + sa * size * 0.15 + ty * size * 0.34),
        (cx + ca * size * 0.30, cy + sa * size * 0.30),
        (cx + ca * size * 0.15 - tx * size * 0.34, cy + sa * size * 0.15 - ty * size * 0.34),
    ], fill=pal["calyx"])
    draw.polygon([
        (cx + ca * size * 0.08 + tx * size * 0.30, cy + sa * size * 0.08 + ty * size * 0.30),
        (cx + ca * size * 0.55 + tx * size * 0.38, cy + sa * size * 0.55 + ty * size * 0.38),
        (cx + ca * size * 1.05, cy + sa * size * 1.05),
        (cx + ca * size * 0.55 - tx * size * 0.38, cy + sa * size * 0.55 - ty * size * 0.38),
        (cx + ca * size * 0.08 - tx * size * 0.30, cy + sa * size * 0.08 - ty * size * 0.30),
    ], fill=pal["bud"])
    draw.polygon([
        (cx + ca * size * 0.35 + tx * size * 0.14, cy + sa * size * 0.35 + ty * size * 0.14),
        (cx + ca * size * 0.85, cy + sa * size * 0.85),
        (cx + ca * size * 0.45 - tx * size * 0.06, cy + sa * size * 0.45 - ty * size * 0.06),
    ], fill=pal["mid"])


def _draw_young_leaf(draw, cx, cy, length, angle, pal):
    ca, sa = math.cos(angle), math.sin(angle)
    tx, ty = -sa, ca
    pts = [
        (cx, cy),
        (cx + ca * length * 0.32 + tx * length * 0.24, cy + sa * length * 0.32 + ty * length * 0.24),
        (cx + ca * length * 0.72 + tx * length * 0.18, cy + sa * length * 0.72 + ty * length * 0.18),
        (cx + ca * length * 1.00, cy + sa * length * 1.00),
        (cx + ca * length * 0.72 - tx * length * 0.18, cy + sa * length * 0.72 - ty * length * 0.18),
        (cx + ca * length * 0.32 - tx * length * 0.24, cy + sa * length * 0.32 - ty * length * 0.24),
    ]
    draw.polygon(pts, fill=pal["leaf"])
    draw.line([(cx, cy), (cx + ca * length * 0.85, cy + sa * length * 0.85)], fill=pal["leaf_vein"], width=2)


def _draw_tapered_twig(draw, pts, w_start, w_end, color):
    n = max(1, len(pts) - 1)
    for i in range(n):
        t = (i + 0.5) / n
        w = max(2, int(round(w_start * (1.0 - t) + w_end * t)))
        draw.line([pts[i], pts[i + 1]], fill=color, width=w, joint="curve")
        r = w * 0.5
        x, y = pts[i + 1]
        draw.ellipse([x - r, y - r, x + r, y + r], fill=color)


def paint_moonlit_sakura_atlas(out_size=512):
    """Paints a 512x512 RGBA 2x2 botanical night-sakura sprig atlas (supersampled 2x -> Lanczos)."""
    S = out_size * 2
    T = S // 2
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas, "RGBA")
    rng = np.random.default_rng(20261)

    pal_bright = dict(
        tip=(255, 242, 248, 255), mid=(255, 198, 224, 255), base=(228, 118, 168, 255),
        throat=(176, 54, 108, 255), filament=(255, 214, 228, 255), anther=(255, 236, 156, 255),
        bud=(228, 96, 152, 255), calyx=(92, 46, 58, 255),
        twig=(72, 42, 46, 255), leaf=(104, 70, 74, 255), leaf_vein=(142, 98, 104, 255),
    )
    pal_deep = dict(
        tip=(246, 196, 222, 255), mid=(228, 136, 182, 255), base=(182, 74, 128, 255),
        throat=(134, 36, 84, 255), filament=(242, 178, 206, 255), anther=(248, 214, 134, 255),
        bud=(196, 74, 130, 255), calyx=(78, 38, 48, 255),
        twig=(62, 36, 40, 255), leaf=(90, 60, 66, 255), leaf_vein=(126, 86, 92, 255),
    )

    # Cell (0,0) [PIL top-left -> Blender UV u:0..0.5, v:0.5..1.0]: Full forked cherry sprig
    ox, oy = 0, 0
    for pts, ws, we in [
        ([(ox+72, oy+468), (ox+155, oy+385), (ox+248, oy+285), (ox+335, oy+192), (ox+432, oy+106)], 15, 4),
        ([(ox+195, oy+340), (ox+142, oy+248), (ox+104, oy+154), (ox+82, oy+86)], 10, 3),
        ([(ox+262, oy+272), (ox+352, oy+284), (ox+428, oy+326), (ox+466, oy+364)], 9, 3),
        ([(ox+312, oy+215), (ox+272, oy+132), (ox+246, oy+66)], 8, 3),
    ]:
        _draw_tapered_twig(draw, pts, ws, we, pal_bright["twig"])
    for lx, ly, ll, la in [(178, 366, 54, -2.55), (308, 232, 48, 0.32), (138, 238, 44, -2.75)]:
        _draw_young_leaf(draw, ox + lx, oy + ly, ll, la, pal_bright)
    for bx, by, br, rot, fs in [
        (132, 316, 36, 0.4, 0.85), (218, 344, 38, 1.1, 0.90), (298, 286, 40, 0.2, 0.88),
        (378, 248, 35, 2.0, 0.85), (242, 198, 38, 1.4, 0.92), (168, 186, 34, 0.8, 0.85),
        (348, 146, 34, 2.4, 0.88), (412, 306, 32, 1.7, 0.84),
    ]:
        _draw_botanical_blossom(draw, ox + bx, oy + by, br, rot, pal_deep, fs)
    for bx, by, bs, ba, ax, ay in [
        (76, 94, 22, -1.9, 86, 112), (240, 56, 21, -1.6, 250, 82), (446, 94, 22, -0.7, 426, 112),
        (466, 372, 21, 0.6, 446, 348), (110, 206, 19, -2.4, 134, 226), (398, 196, 20, -0.3, 368, 206),
        (324, 342, 19, 0.9, 306, 304),
    ]:
        _draw_botanical_bud(draw, ox + bx, oy + by, bs, ba, pal_bright, (ox + ax, oy + ay))
    for bx, by, br, rot, fs in [
        (158, 396, 34, 0.2, 0.95), (206, 296, 42, 0.9, 1.00), (274, 242, 44, 1.7, 0.96),
        (342, 196, 40, 0.5, 0.94), (402, 134, 36, 2.1, 0.92), (138, 256, 38, 1.2, 0.94),
        (106, 156, 34, 0.4, 0.90), (268, 128, 36, 2.5, 0.92), (356, 294, 38, 0.7, 0.95),
        (424, 336, 32, 1.4, 0.90), (218, 228, 34, 2.8, 0.94), (308, 166, 35, 1.0, 0.96),
    ]:
        _draw_botanical_blossom(draw, ox + bx, oy + by, br, rot, pal_bright, fs)

    # Cell (1,0) [PIL top-right -> Blender UV u:0.5..1.0, v:0.5..1.0]: Feathery lacy outer spray
    ox, oy = T, 0
    for pts, ws, we in [
        ([(ox+66, oy+448), (ox+172, oy+364), (ox+286, oy+266), (ox+386, oy+176), (ox+462, oy+118)], 11, 3),
        ([(ox+188, oy+352), (ox+144, oy+242), (ox+118, oy+146)], 7, 2),
        ([(ox+266, oy+282), (ox+378, oy+312), (ox+446, oy+348)], 7, 2),
        ([(ox+312, oy+242), (ox+276, oy+144), (ox+262, oy+74)], 6, 2),
    ]:
        _draw_tapered_twig(draw, pts, ws, we, pal_bright["twig"])
    for lx, ly, ll, la in [(164, 378, 44, -2.5), (302, 260, 42, 0.45)]:
        _draw_young_leaf(draw, ox + lx, oy + ly, ll, la, pal_bright)
    for bx, by, br, rot, fs in [
        (148, 272, 32, 0.7, 0.86), (268, 276, 34, 1.8, 0.88), (368, 198, 31, 0.3, 0.84), (374, 312, 30, 2.2, 0.86),
    ]:
        _draw_botanical_blossom(draw, ox + bx, oy + by, br, rot, pal_deep, fs)
    for bx, by, bs, ba, ax, ay in [
        (114, 134, 21, -1.8, 122, 158), (258, 66, 20, -1.5, 264, 88), (464, 112, 20, -0.5, 442, 132),
        (452, 354, 20, 0.5, 430, 338), (192, 186, 18, -2.1, 166, 232), (344, 134, 19, -0.9, 326, 182),
        (218, 384, 18, 0.8, 188, 354),
    ]:
        _draw_botanical_bud(draw, ox + bx, oy + by, bs, ba, pal_bright, (ox + ax, oy + ay))
    for bx, by, br, rot, fs in [
        (124, 214, 34, 0.3, 0.94), (174, 336, 36, 1.1, 0.96), (238, 294, 36, 2.2, 0.94),
        (288, 152, 34, 0.8, 0.92), (324, 232, 38, 1.5, 0.98), (416, 154, 33, 2.7, 0.92),
        (408, 326, 32, 0.6, 0.90), (264, 102, 28, 1.9, 0.90), (138, 162, 29, 2.4, 0.90),
    ]:
        _draw_botanical_blossom(draw, ox + bx, oy + by, br, rot, pal_bright, fs)

    # Cell (0,1) [PIL bottom-left -> Blender UV u:0..0.5, v:0..0.5]: Graceful vertical weeping curtain
    ox, oy = 0, T
    # Arching upper anchor twig feeding the 4 cascading weeping strands
    _draw_tapered_twig(draw, [(ox+96, oy+36), (ox+256, oy+18), (ox+424, oy+40)], 11, 7, pal_bright["twig"])
    strands = [
        ([(ox+140, oy+28), (ox+124, oy+138), (ox+116, oy+268), (ox+130, oy+398), (ox+146, oy+468)], 7, 2),
        ([(ox+236, oy+20), (ox+228, oy+152), (ox+218, oy+296), (ox+226, oy+424), (ox+236, oy+486)], 8, 2),
        ([(ox+324, oy+24), (ox+336, oy+146), (ox+344, oy+282), (ox+330, oy+402), (ox+318, oy+462)], 7, 2),
        ([(ox+404, oy+36), (ox+416, oy+156), (ox+406, oy+288), (ox+392, oy+378)], 6, 2),
    ]
    for pts, ws, we in strands:
        _draw_tapered_twig(draw, pts, ws, we, pal_bright["twig"])
    # Upper fullness crown along anchor twig
    for ux, uy, ur in [(164, 52, 34), (274, 46, 36), (366, 56, 32)]:
        _draw_botanical_blossom(draw, ox + ux, oy + uy, ur, float(rng.uniform(0, 6.28)), pal_deep, 0.90)
    for s_idx, (pts, _, _) in enumerate(strands):
        n_fl = 8 if s_idx in (1, 2) else 6
        for fi in range(n_fl):
            frac = 0.08 + 0.84 * (fi / max(1, n_fl - 1))
            seg_f = frac * (len(pts) - 1)
            si = min(len(pts) - 2, int(seg_f))
            lt = seg_f - si
            px = pts[si][0] * (1 - lt) + pts[si + 1][0] * lt
            py = pts[si][1] * (1 - lt) + pts[si + 1][1] * lt
            jx = math.sin(s_idx * 3.7 + fi * 2.1) * (22.0 - 9.0 * frac)
            r_fl = (35.0 - 13.0 * frac) * (0.90 + 0.20 * ((fi + s_idx) % 2))
            pal = pal_bright if (fi + s_idx) % 3 != 0 else pal_deep
            if fi == n_fl - 1:
                _draw_botanical_bud(draw, px + jx * 0.3, py + 8, r_fl * 0.85, math.pi * 0.5, pal_bright, (px, py - 6))
            else:
                _draw_botanical_blossom(draw, px + jx, py, r_fl, float(rng.uniform(0, 6.28)), pal, 0.88 + 0.12 * (fi % 2))
                if fi % 2 == 0 and fi < n_fl - 2:
                    side = 1 if (fi + s_idx) % 2 == 0 else -1
                    _draw_botanical_bud(draw, px + side * r_fl * 0.90, py + r_fl * 0.34, 16,
                                        math.pi * 0.5 - side * 0.45, pal_bright, (px, py))

    # Cell (1,1) [PIL bottom-right -> Blender UV u:0.5..1.0, v:0..0.5]: Lush inner bouquet
    ox, oy = T, T
    _draw_tapered_twig(draw, [(ox+96, oy+418), (ox+248, oy+274), (ox+412, oy+134)], 13, 4, pal_deep["twig"])
    _draw_tapered_twig(draw, [(ox+128, oy+146), (ox+256, oy+264), (ox+394, oy+372)], 10, 4, pal_deep["twig"])
    for lx, ly, ll, la in [(164, 344, 52, -2.6), (344, 174, 48, 0.35), (332, 356, 46, 0.85)]:
        _draw_young_leaf(draw, ox + lx, oy + ly, ll, la, pal_deep)
    for k in range(14):
        ang = k * (2.0 * math.pi / 14.0) + 0.15
        dist = 50 + (k % 3) * 54
        _draw_botanical_blossom(draw, ox + 256 + math.cos(ang) * dist, oy + 256 + math.sin(ang) * dist * 0.90,
                                38 + (k % 3) * 5, float(rng.uniform(0, 6.28)), pal_deep, 0.88)
    for k in range(14):
        ang = k * (2.0 * math.pi / 14.0) + 0.45
        dist = 36 + (k % 3) * 58
        _draw_botanical_blossom(draw, ox + 256 + math.cos(ang) * dist * 0.96, oy + 256 + math.sin(ang) * dist * 0.86,
                                34 + (k % 2) * 8, float(rng.uniform(0, 6.28)),
                                pal_bright if k % 2 == 0 else pal_deep, 0.94)
    for bx, by, br in [
        (256, 246, 44), (194, 206, 40), (318, 212, 40), (206, 306, 38), (316, 304, 38),
        (254, 152, 36), (144, 256, 35), (368, 258, 35), (258, 356, 35), (178, 146, 32),
    ]:
        _draw_botanical_blossom(draw, ox + bx, oy + by, br, float(rng.uniform(0, 6.28)), pal_bright, 0.96)
    for k in range(6):
        ang = k * 1.05 + 0.3
        bx, by = 256 + math.cos(ang) * 188, 256 + math.sin(ang) * 178
        ax, ay = 256 + math.cos(ang) * 145, 256 + math.sin(ang) * 138
        _draw_botanical_bud(draw, ox + bx, oy + by, 20, ang, pal_bright, (ox + ax, oy + ay))

    down = canvas.resize((out_size, out_size), Image.LANCZOS)
    return _dilate_rgb_into_transparent(down, iterations=8, fallback_rgb=(242, 182, 206))


def _draw_sakura_floret_pil(draw, cx, cy, r, rot_rad, c_edge, c_mid, c_core, c_stamen):
    """Draws a crisp 5-petal notched cherry blossom emblem (used on glowing stone lantern windows)."""
    for layer_scale, col in ((1.0, c_edge), (0.76, c_mid), (0.38, c_core)):
        rr = r * layer_scale
        for k in range(5):
            a = rot_rad + k * (2.0 * math.pi / 5.0)
            ca, sa = math.cos(a), math.sin(a)
            tx, ty = -sa, ca
            p0 = (cx + ca * rr * 0.10, cy + sa * rr * 0.10)
            p1 = (cx + ca * rr * 0.52 + tx * rr * 0.36, cy + sa * rr * 0.52 + ty * rr * 0.36)
            p2 = (cx + ca * rr * 0.96 + tx * rr * 0.18, cy + sa * rr * 0.96 + ty * rr * 0.18)
            p3 = (cx + ca * rr * 0.80, cy + sa * rr * 0.80)
            p4 = (cx + ca * rr * 0.96 - tx * rr * 0.18, cy + sa * rr * 0.96 - ty * rr * 0.18)
            p5 = (cx + ca * rr * 0.52 - tx * rr * 0.36, cy + sa * rr * 0.52 - ty * rr * 0.36)
            draw.polygon([p0, p1, p2, p3, p4, p5], fill=col)
    sr = max(1.2, r * 0.14)
    draw.ellipse([cx - sr, cy - sr, cx + sr, cy + sr], fill=c_stamen)
    for k in range(5):
        a = rot_rad + (k + 0.5) * (2.0 * math.pi / 5.0)
        sx = cx + math.cos(a) * r * 0.24
        sy = cy + math.sin(a) * r * 0.24
        dr = max(1.0, r * 0.06)
        draw.ellipse([sx - dr, sy - dr, sx + dr, sy + dr], fill=(255, 226, 152))


def bake_moonlit_textures():
    imgs = {}
    rng = np.random.default_rng(1017)

    # 1. Dark Japanese Walnut Wood (192x192)
    h, w = 192, 192
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    warp = _tileable_fbm(h, w, [2, 5, 11], [0.55, 0.30, 0.15], rng)
    grain = np.sin(xx * 0.52 + warp * 8.5) * 0.5 + 0.5
    fine = np.sin(xx * 2.0 + warp * 4.0 + rng.normal(0, 0.16, (h, w))) * 0.5 + 0.5
    plank = 1.0 - 0.28 * np.exp(-((np.mod(xx, 48.0) - 1.5) ** 2) * 0.9)
    mix = (0.58 * grain + 0.28 * fine + 0.14 * warp) * plank
    r = np.clip(36 + mix * 44, 0, 255).astype(np.uint8)
    g = np.clip(20 + mix * 26, 0, 255).astype(np.uint8)
    b = np.clip(14 + mix * 18, 0, 255).astype(np.uint8)
    imgs["walnut"] = _save_pil_and_load("ms_walnut.png", Image.fromarray(np.stack([r, g, b], axis=-1), "RGB"))

    # 2. Dark Wet Mossy Basalt Cliff Rock (256x256)
    h, w = 256, 256
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    n1 = _tileable_fbm(h, w, [3, 7, 15, 24], [0.42, 0.28, 0.18, 0.12], rng)
    strata = np.sin(yy * 0.18 + n1 * 5.2) * 0.5 + 0.5
    crack = np.power(np.clip(1.0 - np.abs(n1 - 0.48) * 7.5, 0.0, 1.0), 2.0)
    v_up = np.clip(1.0 - yy / h, 0.0, 1.0)
    moss_n = _tileable_fbm(h, w, [2, 6, 14], [0.5, 0.32, 0.18], rng)
    moss_mask = np.clip((moss_n * 0.72 + v_up * 0.52 - 0.56) * 3.4, 0.0, 1.0)
    rock_lum = (0.45 * strata + 0.55 * n1) * (1.0 - 0.48 * crack)
    rr = np.clip(22 + rock_lum * 28, 0, 255)
    gg = np.clip(25 + rock_lum * 32, 0, 255)
    bb = np.clip(34 + rock_lum * 42, 0, 255)
    mr, mg, mb = 22 + moss_n * 22, 48 + moss_n * 38, 28 + moss_n * 18
    r = np.clip(rr * (1.0 - moss_mask) + mr * moss_mask, 0, 255).astype(np.uint8)
    g = np.clip(gg * (1.0 - moss_mask) + mg * moss_mask, 0, 255).astype(np.uint8)
    b = np.clip(bb * (1.0 - moss_mask) + mb * moss_mask, 0, 255).astype(np.uint8)
    imgs["basalt"] = _save_pil_and_load("ms_basalt.png", Image.fromarray(np.stack([r, g, b], axis=-1), "RGB"))

    # 3. Carved Weathered Temple Granite (192x192)
    h, w = 192, 192
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    gn = _tileable_fbm(h, w, [4, 10, 20], [0.45, 0.35, 0.20], rng)
    speck = rng.normal(0.0, 0.06, (h, w))
    moss_top = np.clip((gn * 0.65 + (1.0 - yy / h) * 0.40 - 0.68) * 3.2, 0.0, 0.65)
    base_g = np.clip(0.32 + gn * 0.24 + speck, 0.14, 0.68)
    rr = np.clip(base_g * 126 * (1 - moss_top) + 34 * moss_top, 0, 255).astype(np.uint8)
    gg = np.clip(base_g * 128 * (1 - moss_top) + 64 * moss_top, 0, 255).astype(np.uint8)
    bb = np.clip(base_g * 136 * (1 - moss_top) + 38 * moss_top, 0, 255).astype(np.uint8)
    imgs["granite"] = _save_pil_and_load("ms_granite.png", Image.fromarray(np.stack([rr, gg, bb], axis=-1), "RGB"), webp_quality=56)

    # 4. Japanese Ceramic Roof Tiles (192x192)
    h, w = 192, 192
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    rib_phase = np.mod(xx / w * 12.0, 1.0)
    rib = np.where(rib_phase < 0.36, np.sin(rib_phase / 0.36 * math.pi), 0.18 + 0.16 * np.cos((rib_phase - 0.36) / 0.64 * math.pi))
    course = np.mod(yy / h * 8.0, 1.0)
    lap_shadow = np.where(course < 0.12, 0.45 + 0.55 * (course / 0.12), 1.0 - 0.18 * course)
    glaze = _tileable_fbm(h, w, [3, 9], [0.6, 0.4], rng)
    val = np.clip((0.30 + 0.62 * rib) * lap_shadow * (0.85 + 0.25 * glaze), 0.0, 1.0)
    rr = np.clip(18 + val * 34, 0, 255).astype(np.uint8)
    gg = np.clip(24 + val * 44, 0, 255).astype(np.uint8)
    bb = np.clip(38 + val * 64, 0, 255).astype(np.uint8)
    imgs["roof_tile"] = _save_pil_and_load("ms_roof_tile.png", Image.fromarray(np.stack([rr, gg, bb], axis=-1), "RGB"))

    # 5. Ancient Gnarled Sakura Bark (256x256)
    h, w = 256, 256
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    bn = _tileable_fbm(h, w, [3, 8, 16], [0.45, 0.35, 0.20], rng)
    furrow = np.power(np.sin(xx * 0.32 + bn * 6.5) * 0.5 + 0.5, 1.55)
    lenticel = np.power(np.sin(yy * 1.1 + bn * 2.5) * 0.5 + 0.5, 6.0) * 0.26
    moss_b = np.clip((bn - 0.64) * 3.2, 0.0, 0.55)
    v_b = np.clip(0.22 + 0.58 * furrow + lenticel, 0.0, 1.0)
    rr = np.clip((34 + v_b * 52) * (1 - moss_b) + 28 * moss_b, 0, 255).astype(np.uint8)
    gg = np.clip((22 + v_b * 34) * (1 - moss_b) + 56 * moss_b, 0, 255).astype(np.uint8)
    bb = np.clip((20 + v_b * 28) * (1 - moss_b) + 32 * moss_b, 0, 255).astype(np.uint8)
    imgs["bark"] = _save_pil_and_load("ms_bark.png", Image.fromarray(np.stack([rr, gg, bb], axis=-1), "RGB"))

    # 6. TRUE AAA 512x512 RGBA Botanical Sakura Sprig Atlas (2x2 transparent cutout, Pillow method=6 WebP!)
    imgs["sakura_atlas"] = _save_pil_and_load("ms_sakura_atlas.webp", paint_moonlit_sakura_atlas(448), webp_quality=58)

    # 7. Glowing Washi Stone-Lantern Window with Carved Sakura Emblem (192x192)
    sz = 192
    yy, xx = np.mgrid[0:sz, 0:sz].astype(np.float32)
    dx, dy = (xx / sz - 0.5) * 2.0, (yy / sz - 0.5) * 2.0
    rad2 = np.sqrt(dx * dx + dy * dy)
    glow = np.clip(1.08 - rad2 * 0.56, 0.25, 1.0)
    fiber = rng.normal(0.0, 0.02, (sz, sz))
    lr = np.clip((255 * glow + fiber * 36), 0, 255).astype(np.uint8)
    lg = np.clip((218 * np.power(glow, 1.18) + fiber * 32), 0, 255).astype(np.uint8)
    lb = np.clip((116 * np.power(glow, 1.65) + fiber * 22), 0, 255).astype(np.uint8)
    im_lan = Image.fromarray(np.stack([lr, lg, lb], axis=-1), "RGB")
    dr_l = ImageDraw.Draw(im_lan)
    frame_col = (54, 34, 22)
    bw = 11
    dr_l.rectangle([0, 0, sz - 1, bw], fill=frame_col)
    dr_l.rectangle([0, sz - bw, sz - 1, sz - 1], fill=frame_col)
    dr_l.rectangle([0, 0, bw, sz - 1], fill=frame_col)
    dr_l.rectangle([sz - bw, 0, sz - 1, sz - 1], fill=frame_col)
    dr_l.rectangle([bw + 12, bw + 12, sz - bw - 12, sz - bw - 12], outline=frame_col, width=4)
    dr_l.line([(sz // 2, bw), (sz // 2, bw + 26)], fill=frame_col, width=4)
    dr_l.line([(sz // 2, sz - bw - 26), (sz // 2, sz - bw)], fill=frame_col, width=4)
    dr_l.line([(bw, sz // 2), (bw + 26, sz // 2)], fill=frame_col, width=4)
    dr_l.line([(sz - bw - 26, sz // 2), (sz - bw, sz // 2)], fill=frame_col, width=4)
    _draw_sakura_floret_pil(dr_l, sz * 0.5, sz * 0.5, 44.0, -math.pi * 0.5,
                            (84, 46, 22), (242, 174, 78), (255, 226, 134), (92, 52, 24))
    imgs["lantern"] = _save_pil_and_load("ms_lantern.png", im_lan)

    # 8. Luminous Moonlit Waterfall Streaks & Splash Foam (192x192)
    h, w = 192, 192
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u, v = xx / w, yy / h
    streaks = np.zeros((h, w), dtype=np.float32)
    for k in range(32):
        cx = float(rng.uniform(0.0, 1.0))
        sw = float(rng.uniform(0.014, 0.044))
        amp = float(rng.uniform(0.35, 1.0))
        d = np.minimum(np.abs(u - cx), 1.0 - np.abs(u - cx))
        wob = 0.008 * np.sin(v * (12.0 + k * 0.7) + k)
        streaks += amp * np.exp(-((d + wob) / sw) ** 2)
    streaks = np.clip(streaks / max(1.0, float(np.percentile(streaks, 96))), 0.0, 1.0)
    foam_top = np.exp(-((v / 0.16) ** 2)) * 0.75
    foam_bot = np.exp(-(((1.0 - v) / 0.22) ** 2)) * 0.95
    mist = _tileable_fbm(h, w, [4, 11], [0.6, 0.4], rng)
    foam = np.clip(streaks * 0.72 + (foam_top + foam_bot) * (0.65 + 0.35 * mist), 0.0, 1.0)
    rr = np.clip(54 + foam * 186, 0, 255).astype(np.uint8)
    gg = np.clip(104 + foam * 144, 0, 255).astype(np.uint8)
    bb = np.clip(174 + foam * 81, 0, 255).astype(np.uint8)
    imgs["waterfall"] = _save_pil_and_load("ms_waterfall.png", Image.fromarray(np.stack([rr, gg, bb], axis=-1), "RGB"))

    # 9. Compact 96x96 Procedural Normal Map for Mossy Basalt Cliff & Stone Relief
    bh_n = _tileable_fbm(96, 96, [4, 10, 22], [0.5, 0.32, 0.18], rng)
    dx_b = (np.roll(bh_n, -1, axis=1) - np.roll(bh_n, 1, axis=1)) * 0.5
    dy_b = (np.roll(bh_n, -1, axis=0) - np.roll(bh_n, 1, axis=0)) * 0.5
    nx_b, ny_b, nz_b = -dx_b * 2.2, dy_b * 2.2, np.ones_like(bh_n)
    inv_b = 1.0 / np.sqrt(nx_b * nx_b + ny_b * ny_b + nz_b * nz_b + 1e-8)
    bn_rgb = np.stack([
        np.clip((nx_b * inv_b * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((ny_b * inv_b * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((nz_b * inv_b * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
    ], axis=-1)
    imgs["stone_nrm"] = _save_pil_and_load("ms_stone_nrm.png", Image.fromarray(bn_rgb, "RGB"), "Non-Color", webp_quality=58)

    return imgs


# ============================================================
# MATERIAL & GEOMETRY HELPERS
# ============================================================
def clear_scene():
    """Safely clears all scene datablocks without calling read_factory_settings (live Blender MCP safe)."""
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for col in (bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras, bpy.data.worlds):
        for item in list(col):
            if item.users == 0:
                col.remove(item)
    for img in list(bpy.data.images):
        if img.users == 0 and img.name not in ("Render Result", "Viewer Node"):
            bpy.data.images.remove(img)


def make_mat(name, base_color, metallic=0.0, roughness=0.45, coat=0.0,
             coat_rough=0.12, emission=None, emission_strength=0.0,
             tex_img=None, emissive_tex=None, normal_img=None, normal_strength=0.45,
             alpha_clip=False, alpha_cutoff=0.38, double_sided=False):
    mat = bpy.data.materials.new(name=name)
    mat.diffuse_color = (*base_color, 1.0)
    mat.use_backface_culling = not (alpha_clip or double_sided)
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness

    t_node = None
    if tex_img is not None:
        t_node = nt.nodes.new("ShaderNodeTexImage")
        t_node.image = tex_img
        nt.links.new(t_node.outputs["Color"], bsdf.inputs["Base Color"])
        if alpha_clip:
            nt.links.new(t_node.outputs["Alpha"], bsdf.inputs["Alpha"])
            mat.use_backface_culling = False
            if hasattr(mat, "blend_method"):
                try:
                    mat.blend_method = "CLIP"
                except Exception:
                    pass
            if hasattr(mat, "alpha_threshold"):
                mat.alpha_threshold = alpha_cutoff

    if normal_img is not None:
        n_tex = nt.nodes.new("ShaderNodeTexImage")
        n_tex.image = normal_img
        n_map = nt.nodes.new("ShaderNodeNormalMap")
        n_map.inputs["Strength"].default_value = normal_strength
        nt.links.new(n_tex.outputs["Color"], n_map.inputs["Color"])
        nt.links.new(n_map.outputs["Normal"], bsdf.inputs["Normal"])

    if coat > 0.0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_rough

    if emission_strength > 0.0 and "Emission Color" in bsdf.inputs:
        if emissive_tex is not None:
            e_node = t_node if (t_node is not None and emissive_tex == tex_img) else nt.nodes.new("ShaderNodeTexImage")
            if e_node is not t_node:
                e_node.image = emissive_tex
            nt.links.new(e_node.outputs["Color"], bsdf.inputs["Emission Color"])
        elif emission is not None:
            bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength

    return mat


def arc_xy(radius, theta_deg):
    """Polar helper from Blender +Y (rear backdrop -> glTF -Z). theta=0 -> (0,+R), +90 -> (+R,0)."""
    rad = math.radians(theta_deg)
    return radius * math.sin(rad), radius * math.cos(rad)


def arc_tangent_rot_z(theta_deg):
    return -math.radians(theta_deg)


def _hash3(x, y, z, seed=0):
    n = math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + seed * 19.19) * 43758.5453
    return n - math.floor(n)


class RichMeshBucket:
    """Single-material bmesh builder with explicit UVs, sculpted foliage/rock/bark/sakura primitives."""

    def __init__(self, name, material, origin=(0.0, 0.0, 0.0), uv_scale=0.55):
        self.name = name
        self.material = material
        self.origin = Vector(origin)
        self.uv_scale = uv_scale
        self.bm = bmesh.new()
        self.uv_layer = self.bm.loops.layers.uv.verify()

    def _to_local(self, pt):
        return Vector(pt) - self.origin

    def _set_quad_uv(self, face, uvs):
        for loop, uv in zip(face.loops, uvs):
            loop[self.uv_layer].uv = uv

    def _box_uv_faces(self, faces, scale=None):
        sc = self.uv_scale if scale is None else scale
        for f in faces:
            f.normal_update()
            n = f.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for l in f.loops:
                co = l.vert.co + self.origin
                if az >= ax and az >= ay:
                    u, v = co.x * sc, co.y * sc
                elif ax >= ay and ax >= az:
                    u, v = co.y * sc, co.z * sc
                else:
                    u, v = co.x * sc, co.z * sc
                l[self.uv_layer].uv = (u, v)

    def add_box(self, center, size, rot_euler=(0.0, 0.0, 0.0), unit_uv=False):
        cx, cy, cz = center
        sx, sy, sz = size
        hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._to_local((cx, cy, cz))) @ rot
        corners = [
            (-hx, -hy, -hz), (hx, -hy, -hz), (hx, hy, -hz), (-hx, hy, -hz),
            (-hx, -hy,  hz), (hx, -hy,  hz), (hx, hy,  hz), (-hx, hy,  hz),
        ]
        vs = [self.bm.verts.new(mat @ Vector(c)) for c in corners]
        quads = [
            (0, 3, 2, 1), (4, 5, 6, 7),
            (0, 1, 5, 4), (2, 3, 7, 6),
            (1, 2, 6, 5), (3, 0, 4, 7),
        ]
        created = []
        for q in quads:
            f = self.bm.faces.new([vs[i] for i in q])
            f.smooth = False
            if unit_uv:
                self._set_quad_uv(f, [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
            created.append(f)
        if not unit_uv:
            self._box_uv_faces(created)

    def add_cyl(self, p0, p1, r0, r1=None, sides=14, cap0=True, cap1=True,
                smooth_side=True, uv_v_scale=1.0, unit_face_uv=False):
        if r1 is None:
            r1 = r0
        v0 = self._to_local(p0)
        v1 = self._to_local(p1)
        axis = v1 - v0
        length = axis.length
        if length < 1e-6:
            return
        rot = axis.normalized().to_track_quat("Z", "X").to_matrix().to_4x4()
        ring0, ring1 = [], []
        for s in range(sides):
            a = 2.0 * math.pi * s / sides
            ca, sa = math.cos(a), math.sin(a)
            ring0.append(self.bm.verts.new(v0 + (rot @ Vector((ca * r0, sa * r0, 0.0)))))
            ring1.append(self.bm.verts.new(v0 + (rot @ Vector((ca * r1, sa * r1, length)))))
        for s in range(sides):
            sn = (s + 1) % sides
            f = self.bm.faces.new([ring0[s], ring0[sn], ring1[sn], ring1[s]])
            f.smooth = smooth_side
            if unit_face_uv:
                self._set_quad_uv(f, [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
            else:
                u0, u1 = s / sides, (s + 1) / sides
                self._set_quad_uv(f, [(u0, 0.0), (u1, 0.0), (u1, length * uv_v_scale), (u0, length * uv_v_scale)])
        if cap0 and r0 > 1e-5:
            f0 = self.bm.faces.new(list(reversed(ring0)))
            f0.smooth = False
            self._box_uv_faces([f0])
        if cap1 and r1 > 1e-5:
            f1 = self.bm.faces.new(ring1)
            f1.smooth = False
            self._box_uv_faces([f1])

    def add_lathe(self, profile_rz, base_pos, segments=16, rot_euler=(0.0, 0.0, 0.0),
                  smooth=True, cap_ends=True, uv_u_repeat=1.0):
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._to_local(base_pos)) @ rot
        rings = []
        zs = [z for _, z in profile_rz]
        zmin, zmax = min(zs), max(zs)
        zspan = max(1e-4, zmax - zmin)
        for r, z in profile_rz:
            if r < 1e-5:
                v = self.bm.verts.new(mat @ Vector((0.0, 0.0, z)))
                rings.append(([v], (z - zmin) / zspan))
            else:
                ring = []
                for s in range(segments):
                    a = 2.0 * math.pi * s / segments
                    ring.append(self.bm.verts.new(mat @ Vector((math.cos(a) * r, math.sin(a) * r, z))))
                rings.append((ring, (z - zmin) / zspan))
        for i in range(len(rings) - 1):
            (rA, vA), (rB, vB) = rings[i], rings[i + 1]
            if len(rA) == 1 and len(rB) == 1:
                continue
            elif len(rA) == 1:
                for s in range(segments):
                    sn = (s + 1) % segments
                    f = self.bm.faces.new([rA[0], rB[s], rB[sn]])
                    f.smooth = smooth
                    u0, u1 = s / segments * uv_u_repeat, (s + 1) / segments * uv_u_repeat
                    self._set_quad_uv(f, [(0.5 * (u0 + u1), vA), (u0, vB), (u1, vB)])
            elif len(rB) == 1:
                for s in range(segments):
                    sn = (s + 1) % segments
                    f = self.bm.faces.new([rA[s], rA[sn], rB[0]])
                    f.smooth = smooth
                    u0, u1 = s / segments * uv_u_repeat, (s + 1) / segments * uv_u_repeat
                    self._set_quad_uv(f, [(u0, vA), (u1, vA), (0.5 * (u0 + u1), vB)])
            else:
                for s in range(segments):
                    sn = (s + 1) % segments
                    f = self.bm.faces.new([rA[s], rA[sn], rB[sn], rB[s]])
                    f.smooth = smooth
                    u0, u1 = s / segments * uv_u_repeat, (s + 1) / segments * uv_u_repeat
                    self._set_quad_uv(f, [(u0, vA), (u1, vA), (u1, vB), (u0, vB)])
        if cap_ends:
            if len(rings[0][0]) > 2:
                f = self.bm.faces.new(list(reversed(rings[0][0])))
                f.smooth = False
                self._box_uv_faces([f])
            if len(rings[-1][0]) > 2:
                f = self.bm.faces.new(rings[-1][0])
                f.smooth = False
                self._box_uv_faces([f])

    def add_arc_band(self, r_in, r_out, z_bot, z_top, th_start_deg, th_end_deg,
                     segs=32, smooth_curve=True, uv_arc_scale=0.35):
        rings = []
        arc_len = abs(math.radians(th_end_deg - th_start_deg)) * 0.5 * (r_in + r_out)
        hz = max(0.05, z_top - z_bot)
        dr = max(0.05, r_out - r_in)
        for i in range(segs + 1):
            t = i / segs
            th = th_start_deg + (th_end_deg - th_start_deg) * t
            xi, yi = arc_xy(r_in, th)
            xo, yo = arc_xy(r_out, th)
            rings.append((t * arc_len * uv_arc_scale, [
                self.bm.verts.new(self._to_local((xi, yi, z_bot))),
                self.bm.verts.new(self._to_local((xo, yo, z_bot))),
                self.bm.verts.new(self._to_local((xo, yo, z_top))),
                self.bm.verts.new(self._to_local((xi, yi, z_top))),
            ]))
        for i in range(segs):
            u0, a = rings[i]
            u1, b = rings[i + 1]
            f_in = self.bm.faces.new([a[0], a[3], b[3], b[0]])
            f_out = self.bm.faces.new([a[1], b[1], b[2], a[2]])
            f_bot = self.bm.faces.new([a[0], b[0], b[1], a[1]])
            f_top = self.bm.faces.new([a[3], a[2], b[2], b[3]])
            f_in.smooth = smooth_curve
            f_out.smooth = smooth_curve
            f_bot.smooth = False
            f_top.smooth = False
            vz = hz * uv_arc_scale
            vr = dr * uv_arc_scale
            self._set_quad_uv(f_in, [(u0, 0.0), (u0, vz), (u1, vz), (u1, 0.0)])
            self._set_quad_uv(f_out, [(u0, 0.0), (u1, 0.0), (u1, vz), (u0, vz)])
            self._set_quad_uv(f_bot, [(u0, 0.0), (u1, 0.0), (u1, vr), (u0, vr)])
            self._set_quad_uv(f_top, [(u0, 0.0), (u0, vr), (u1, vr), (u1, 0.0)])
        fc0 = self.bm.faces.new([rings[0][1][0], rings[0][1][1], rings[0][1][2], rings[0][1][3]])
        fc1 = self.bm.faces.new([rings[-1][1][0], rings[-1][1][3], rings[-1][1][2], rings[-1][1][1]])
        fc0.smooth = False
        fc1.smooth = False
        self._box_uv_faces([fc0, fc1])

    def add_arc_profile_sweep(self, profile_rz, th_start_deg, th_end_deg, segs=28,
                              smooth=True, uv_u_repeat=4.0, uv_v_repeat=2.0):
        m = len(profile_rz)
        # Compute cumulative perimeter length along profile for distortion-free roof tile V-UVs
        perim = [0.0]
        for j in range(1, m):
            d = math.hypot(profile_rz[j][0] - profile_rz[j - 1][0], profile_rz[j][1] - profile_rz[j - 1][1])
            perim.append(perim[-1] + d)
        tot_p = max(1e-4, perim[-1])

        rings = []
        for i in range(segs + 1):
            t = i / segs
            th = th_start_deg + (th_end_deg - th_start_deg) * t
            ring = []
            for r, z in profile_rz:
                x, y = arc_xy(r, th)
                ring.append(self.bm.verts.new(self._to_local((x, y, z))))
            rings.append((t * uv_u_repeat, ring))
        for i in range(segs):
            u0, rA = rings[i]
            u1, rB = rings[i + 1]
            for j in range(m):
                jn = (j + 1) % m
                v0 = perim[j] / tot_p * uv_v_repeat
                v1 = (perim[jn] / tot_p if jn != 0 else 1.0) * uv_v_repeat
                f = self.bm.faces.new([rA[j], rA[jn], rB[jn], rB[j]])
                f.smooth = smooth
                self._set_quad_uv(f, [(u0, v0), (u0, v1), (u1, v1), (u1, v0)])
        f0 = self.bm.faces.new(list(reversed(rings[0][1])))
        f1 = self.bm.faces.new(rings[-1][1])
        f0.smooth = False
        f1.smooth = False
        self._box_uv_faces([f0, f1])

    def add_torus(self, center, major_r, minor_r, major_segs=20, minor_segs=6,
                  rot_euler=(0.0, 0.0, 0.0)):
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._to_local(center)) @ rot
        rings = []
        for i in range(major_segs):
            u = 2.0 * math.pi * i / major_segs
            cu, su = math.cos(u), math.sin(u)
            ring = []
            for j in range(minor_segs):
                v = 2.0 * math.pi * j / minor_segs
                cv, sv = math.cos(v), math.sin(v)
                r = major_r + minor_r * cv
                ring.append(self.bm.verts.new(mat @ Vector((r * cu, r * su, minor_r * sv))))
            rings.append(ring)
        for i in range(major_segs):
            rA = rings[i]
            rB = rings[(i + 1) % major_segs]
            for j in range(minor_segs):
                jn = (j + 1) % minor_segs
                f = self.bm.faces.new([rA[j], rB[j], rB[jn], rA[jn]])
                f.smooth = True
                self._set_quad_uv(f, [
                    (i / major_segs, j / minor_segs),
                    ((i + 1) / major_segs, j / minor_segs),
                    ((i + 1) / major_segs, (j + 1) / minor_segs),
                    (i / major_segs, (j + 1) / minor_segs),
                ])

    def add_gnarled_branch(self, pts, radii, sides=10, gnarl_amp=0.12, twist=2.8,
                           smooth=True, cap_ends=True, uv_v_scale=0.65):
        """Sweeps a tapered, organically gnarled & fluted cherry-tree trunk or branch with bark UVs."""
        n = len(pts)
        if n < 2 or len(radii) != n:
            return
        local_pts = [self._to_local(p) for p in pts]
        rings = []
        prev_n = None
        acc_len = 0.0
        for i, (p, rad) in enumerate(zip(local_pts, radii)):
            if i > 0:
                acc_len += (p - local_pts[i - 1]).length
            if i == 0:
                t = (local_pts[1] - local_pts[0]).normalized()
            elif i == n - 1:
                t = (local_pts[-1] - local_pts[-2]).normalized()
            else:
                t = (local_pts[i + 1] - local_pts[i - 1]).normalized()
            if prev_n is None:
                up = Vector((0.0, 0.0, 1.0)) if abs(t.z) < 0.9 else Vector((1.0, 0.0, 0.0))
                b = t.cross(up).normalized()
                normal = b.cross(t).normalized()
            else:
                normal = prev_n - t * prev_n.dot(t)
                if normal.length < 1e-6:
                    up = Vector((0.0, 0.0, 1.0)) if abs(t.z) < 0.9 else Vector((1.0, 0.0, 0.0))
                    normal = t.cross(up).normalized()
                else:
                    normal.normalize()
                b = t.cross(normal).normalized()
            prev_n = normal
            frac = i / max(1, n - 1)
            ring = []
            for s in range(sides):
                a = 2.0 * math.pi * s / sides
                # Helical organic bark flutes + secondary gnarl
                flute = 1.0 + gnarl_amp * (
                    0.65 * math.sin(5.0 * a + twist * frac * math.pi)
                    + 0.35 * math.cos(8.0 * a - 1.7 * twist * frac * math.pi)
                )
                r_cur = rad * flute
                offset = normal * (math.cos(a) * r_cur) + b * (math.sin(a) * r_cur)
                ring.append(self.bm.verts.new(p + offset))
            rings.append((acc_len * uv_v_scale, ring))

        for i in range(n - 1):
            v0, rA = rings[i]
            v1, rB = rings[i + 1]
            for s in range(sides):
                sn = (s + 1) % sides
                f = self.bm.faces.new([rA[s], rA[sn], rB[sn], rB[s]])
                f.smooth = smooth
                self._set_quad_uv(f, [
                    (s / sides, v0), ((s + 1) / sides, v0),
                    ((s + 1) / sides, v1), (s / sides, v1),
                ])
        if cap_ends:
            f0 = self.bm.faces.new(list(reversed(rings[0][1])))
            f1 = self.bm.faces.new(rings[-1][1])
            f0.smooth = False
            f1.smooth = False
            self._box_uv_faces([f0, f1])

    def add_sculpted_rock(self, center, scale, seed=0, segs=10, rings=7, flat_top=0.35):
        """Angular stratified basalt cliff boulder (ZERO smooth snowballs!)."""
        c = self._to_local(center)
        sx, sy, sz = scale
        top_v = self.bm.verts.new(c + Vector((0.0, 0.0, sz * (1.0 - flat_top * 0.35))))
        bot_v = self.bm.verts.new(c + Vector((0.0, 0.0, -sz * 0.92)))
        lat_rings = []
        for ri in range(1, rings):
            phi = math.pi * ri / rings
            sp, cp = math.sin(phi), math.cos(phi)
            # Flatten top plateau slightly for authentic Japanese waterfall/cliff ledges
            z_unit = cp
            if z_unit > 0.35:
                z_unit = 0.35 + (z_unit - 0.35) * (1.0 - flat_top)
            ring = []
            for s in range(segs):
                a = 2.0 * math.pi * s / segs
                ca, sa = math.cos(a), math.sin(a)
                # Stratified jagged angular basalt perturbation
                n1 = math.sin(3.0 * a + seed * 1.7 + phi * 2.4) * 0.16
                n2 = math.cos(5.0 * a - seed * 2.3 + phi * 4.1) * 0.10
                strata = math.sin(phi * 9.0 + seed) * 0.06
                disp = 1.0 + n1 + n2 + strata
                # Step outward slightly toward base for natural gravity-grounded cliff stance
                base_flare = 1.0 + max(0.0, -cp) * 0.24
                vx = ca * sp * sx * disp * base_flare
                vy = sa * sp * sy * disp * base_flare
                vz = z_unit * sz * (0.94 + 0.12 * _hash3(ca, sa, cp, seed))
                ring.append(self.bm.verts.new(c + Vector((vx, vy, vz))))
            lat_rings.append((phi / math.pi, ring))

        # Crisp faceted rock shading (smooth=False on steep cliff sides -> realistic chiseled rock!)
        for s in range(segs):
            sn = (s + 1) % segs
            f = self.bm.faces.new([top_v, lat_rings[0][1][s], lat_rings[0][1][sn]])
            f.smooth = False
            self._set_quad_uv(f, [(0.5, 0.98), (s / segs, 0.85), ((s + 1) / segs, 0.85)])
        for ri in range(len(lat_rings) - 1):
            v0, rA = lat_rings[ri]
            v1, rB = lat_rings[ri + 1]
            # UV v=1 at top (mossy top!) -> v=0 at base
            uv_v0, uv_v1 = 1.0 - v0, 1.0 - v1
            for s in range(segs):
                sn = (s + 1) % segs
                f = self.bm.faces.new([rA[s], rB[s], rB[sn], rA[sn]])
                f.smooth = False
                self._set_quad_uv(f, [
                    (s / segs * 2.0, uv_v0), (s / segs * 2.0, uv_v1),
                    ((s + 1) / segs * 2.0, uv_v1), ((s + 1) / segs * 2.0, uv_v0),
                ])
        for s in range(segs):
            sn = (s + 1) % segs
            f = self.bm.faces.new([bot_v, lat_rings[-1][1][sn], lat_rings[-1][1][s]])
            f.smooth = False
            self._set_quad_uv(f, [(0.5, 0.02), ((s + 1) / segs, 0.15), (s / segs, 0.15)])

    def add_ruffled_sakura_cloud(self, center, rx, ry, rz, seed=0, segs=10, rings=6):
        """Sculpted organically ruffled sakura blossom pillow (petal-scalloped, NOT a smooth sphere!)."""
        c = self._to_local(center)
        top_v = self.bm.verts.new(c + Vector((0.0, 0.0, rz * 0.92)))
        bot_v = self.bm.verts.new(c + Vector((0.0, 0.0, -rz * 0.88)))
        lat_rings = []
        for ri in range(1, rings):
            phi = math.pi * ri / rings
            sp, cp = math.sin(phi), math.cos(phi)
            ring = []
            for s in range(segs):
                a = 2.0 * math.pi * s / segs
                # Sculpted 5-lobe + 7-lobe floral ruffle scallops
                ruffle = 1.0 + 0.22 * math.sin(5.0 * a + seed * 1.9) * sp + 0.13 * math.cos(7.0 * a - phi * 3.0 + seed)
                # Slightly wider lower umbrella drape like real weeping sakura boughs
                drape = 1.0 + max(0.0, -cp) * 0.18
                vx = math.cos(a) * sp * rx * ruffle * drape
                vy = math.sin(a) * sp * ry * ruffle * drape
                vz = cp * rz * (0.92 + 0.14 * math.sin(4.0 * a + seed))
                ring.append(self.bm.verts.new(c + Vector((vx, vy, vz))))
            lat_rings.append((phi / math.pi, ring))
        uv_rep = max(1.0, (rx + ry) * 0.85)
        for s in range(segs):
            sn = (s + 1) % segs
            f = self.bm.faces.new([top_v, lat_rings[0][1][s], lat_rings[0][1][sn]])
            f.smooth = True
            self._set_quad_uv(f, [(0.5, 0.0), (s / segs * uv_rep, 0.2), ((s + 1) / segs * uv_rep, 0.2)])
        for ri in range(len(lat_rings) - 1):
            v0, rA = lat_rings[ri]
            v1, rB = lat_rings[ri + 1]
            for s in range(segs):
                sn = (s + 1) % segs
                f = self.bm.faces.new([rA[s], rB[s], rB[sn], rA[sn]])
                f.smooth = True
                self._set_quad_uv(f, [
                    (s / segs * uv_rep, v0 * uv_rep), (s / segs * uv_rep, v1 * uv_rep),
                    ((s + 1) / segs * uv_rep, v1 * uv_rep), ((s + 1) / segs * uv_rep, v0 * uv_rep),
                ])
        for s in range(segs):
            sn = (s + 1) % segs
            f = self.bm.faces.new([bot_v, lat_rings[-1][1][sn], lat_rings[-1][1][s]])
            f.smooth = True
            self._set_quad_uv(f, [(0.5, uv_rep), ((s + 1) / segs * uv_rep, uv_rep * 0.8), (s / segs * uv_rep, uv_rep * 0.8)])

    def add_sakura_floret_3d(self, center, radius, aim_dir=(0.0, -1.0, 0.2), roll=0.0):
        """Authentic 3D cupped 5-petal sakura flower (10 tris, lush sculpted botanical silhouette!)."""
        c = self._to_local(center)
        n_dir = Vector(aim_dir)
        if n_dir.length < 1e-6:
            n_dir = Vector((0.0, -1.0, 0.0))
        rot = n_dir.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
        rot = rot @ Matrix.Rotation(roll, 4, "Z")
        vc = self.bm.verts.new(c)
        for k in range(5):
            a = k * (2.0 * math.pi / 5.0)
            ca, sa = math.cos(a), math.sin(a)
            tx, ty = -sa, ca
            # Cupped petal rising slightly along local +Z
            p_l = c + (rot @ Vector((ca * radius * 0.56 + tx * radius * 0.34,
                                     sa * radius * 0.56 + ty * radius * 0.34, radius * 0.16)))
            p_r = c + (rot @ Vector((ca * radius * 0.56 - tx * radius * 0.34,
                                     sa * radius * 0.56 - ty * radius * 0.34, radius * 0.16)))
            p_t = c + (rot @ Vector((ca * radius * 1.02, sa * radius * 1.02, radius * 0.28)))
            vl = self.bm.verts.new(p_l)
            vr = self.bm.verts.new(p_r)
            vt = self.bm.verts.new(p_t)
            f = self.bm.faces.new([vc, vl, vt, vr])
            f.smooth = True
            self._set_quad_uv(f, [(0.5, 0.5), (0.25, 0.72), (0.5, 0.96), (0.75, 0.72)])

    def add_fallen_petal(self, center, radius=0.065, yaw=0.0):
        """Single tiny gently curved cherry blossom petal resting on terrace or mossy stones."""
        c = self._to_local(center)
        rot = Matrix.Rotation(yaw, 4, "Z")
        v0 = self.bm.verts.new(c + (rot @ Vector((-radius * 0.8, 0.0, 0.004))))
        v1 = self.bm.verts.new(c + (rot @ Vector((0.0, radius * 0.55, 0.012))))
        v2 = self.bm.verts.new(c + (rot @ Vector((radius * 0.9, 0.0, 0.016))))
        v3 = self.bm.verts.new(c + (rot @ Vector((0.0, -radius * 0.55, 0.012))))
        f = self.bm.faces.new([v0, v1, v2, v3])
        f.smooth = True
        self._set_quad_uv(f, [(0.2, 0.5), (0.5, 0.8), (0.85, 0.5), (0.5, 0.2)])

    def add_curved_waterfall_sheet(self, top_center, bot_center, width_top, width_bot,
                                   rot_z=0.0, bulge_out=0.22, segs_u=8, segs_v=10):
        """Curved parabolic silk waterfall ribbon with vertical parametric UVs (v=1 top -> v=0 base)."""
        p0 = Vector(top_center)
        p1 = Vector(bot_center)
        # Tangent direction along width
        tx, ty = math.cos(rot_z), math.sin(rot_z)
        # Outward normal (facing camera / -Y)
        nx, ny = math.sin(rot_z), -math.cos(rot_z)
        grid = []
        for iv in range(segs_v + 1):
            v = iv / segs_v  # 0=top, 1=bottom
            # Parabolic gravity arc bulging outward as water falls over lip
            bulge = math.sin(v * math.pi) * bulge_out
            z_cur = p0.z + (p1.z - p0.z) * (v ** 1.18)
            x_cur = p0.x + (p1.x - p0.x) * v + nx * bulge
            y_cur = p0.y + (p1.y - p0.y) * v + ny * bulge
            w_cur = width_top + (width_bot - width_top) * v
            row = []
            for iu in range(segs_u + 1):
                u = iu / segs_u
                s = (u - 0.5) * w_cur
                ripple = 0.035 * math.sin(u * math.pi * 4.0 + v * 3.0)
                px = x_cur + tx * s + nx * ripple
                py = y_cur + ty * s + ny * ripple
                row.append(self.bm.verts.new(self._to_local((px, py, z_cur))))
            grid.append((v, row))
        for iv in range(segs_v):
            v0, rA = grid[iv]
            v1, rB = grid[iv + 1]
            for iu in range(segs_u):
                u0, u1 = iu / segs_u, (iu + 1) / segs_u
                f = self.bm.faces.new([rA[iu], rB[iu], rB[iu + 1], rA[iu + 1]])
                f.smooth = True
                # Flip v so top of image (v=0 in PIL) maps to top lip (uv_v=1 in Blender)
                self._set_quad_uv(f, [(u0, 1.0 - v0), (u0, 1.0 - v1), (u1, 1.0 - v1), (u1, 1.0 - v0)])

    def finalize(self, sharp_deg=None, keep_uv=True):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[:])
        if not keep_uv:
            for layer in list(self.bm.loops.layers.uv):
                self.bm.loops.layers.uv.remove(layer)
        me = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(me)
        self.bm.free()
        me.update()
        obj = bpy.data.objects.new(self.name, me)
        obj.location = self.origin
        bpy.context.collection.objects.link(obj)
        obj.data.materials.append(self.material)
        if sharp_deg is not None and len(me.polygons) > 0:
            bm2 = bmesh.new()
            bm2.from_mesh(me)
            rad = math.radians(sharp_deg)
            sharp_idx = [e.index for e in bm2.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > rad]
            bm2.free()
            sh = me.attributes.get("sharp_edge") or me.attributes.new("sharp_edge", "BOOLEAN", "EDGE")
            for idx in sharp_idx:
                sh.data[idx].value = True
        return obj


class SakuraFoliageBucket:
    """
    AAA Game-Engine Alpha-Cutout Sakura Foliage Builder:
    - Gently cupped 2-quad curved sprig cards (4 tris each -> ultra-compact in Draco!)
    - Crossed weeping sakura curtains (垂枝樱花帘)
    - Spherical outward normal transfer per canopy cluster (zero flat-card dark creases!)
    """

    def __init__(self, name, material, origin=(0.0, 0.0, 0.0)):
        self.name = name
        self.material = material
        self.origin = Vector(origin)
        self.bm = bmesh.new()
        self.uv_layer = self.bm.loops.layers.uv.verify()
        self.vert_normals = []

    def _tile_uv_bounds(self, tile):
        """Maps 2x2 atlas (col, row_from_top) to Blender UV bounds with safe inset."""
        col, row = tile
        eps = 0.008
        u0 = col * 0.5 + eps
        u1 = (col + 1) * 0.5 - eps
        # PIL row=0 is top -> Blender V in [0.5, 1.0]; row=1 is bottom -> V in [0.0, 0.5]
        v0 = (1 - row) * 0.5 + eps
        v1 = (2 - row) * 0.5 - eps
        return u0, u1, v0, v1

    def _compute_spherical_normal(self, wp, cluster_center, up_bias=0.35, cam_bias=0.22):
        if cluster_center is not None:
            d = wp - Vector(cluster_center)
            if d.length > 1e-4:
                d.normalize()
            else:
                d = Vector((0.0, -0.4, 0.9)).normalized()
            n = d * 0.72 + Vector((0.0, -cam_bias, up_bias))
        else:
            n = Vector((0.0, -0.45, 0.88))
        return n.normalized()

    def add_curved_card(self, center, width, height, rot_euler, tile=(0, 0), arch=0.14,
                        cluster_center=None, flip_u=False, pivot_top=False):
        """Gently arched 3x2 curved foliage card (6 verts, 2 quads = 4 tris)."""
        c = Vector(center)
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        hw = width * 0.5
        if pivot_top:
            y_bot, y_top = -height, 0.0
        else:
            y_bot, y_top = -height * 0.5, height * 0.5

        u0, u1, v0, v1 = self._tile_uv_bounds(tile)
        if flip_u:
            u0, u1 = u1, u0
        um = 0.5 * (u0 + u1)

        # Local plane lies in X (width) and Z (height), gently cupped along +Y (normal facing -Y/camera)
        local_pts = [
            (-hw,  arch * width, y_bot), (0.0, -arch * 0.55 * width, y_bot), (hw,  arch * width, y_bot),
            (-hw,  arch * width, y_top), (0.0, -arch * 0.55 * width, y_top), (hw,  arch * width, y_top),
        ]
        world_pts = [c + (rot @ Vector(lp)) for lp in local_pts]
        # Guarantee zero stage-clearance intrusion (for any vertex with z < 4.35, keep r >= 4.90m)
        min_r_low = min((math.hypot(wp.x, wp.y) for wp in world_pts if wp.z < 4.35), default=99.0)
        if min_r_low < 4.90:
            push_dir = Vector((c.x, c.y, 0.0))
            if push_dir.length < 1e-4:
                push_dir = Vector((0.0, 1.0, 0.0))
            else:
                push_dir.normalize()
            delta = push_dir * (4.94 - min_r_low)
            world_pts = [wp + delta for wp in world_pts]
        vs = []
        for wp in world_pts:
            vs.append(self.bm.verts.new(wp - self.origin))
            self.vert_normals.append(self._compute_spherical_normal(wp, cluster_center))

        f0 = self.bm.faces.new([vs[0], vs[1], vs[4], vs[3]])
        f1 = self.bm.faces.new([vs[1], vs[2], vs[5], vs[4]])
        for f, uvs in (
            (f0, [(u0, v0), (um, v0), (um, v1), (u0, v1)]),
            (f1, [(um, v0), (u1, v0), (u1, v1), (um, v1)]),
        ):
            f.smooth = True
            for loop, uv in zip(f.loops, uvs):
                loop[self.uv_layer].uv = uv

    def add_weeping_curtain_pair(self, top_pt, width, length, yaw=0.0, sway=0.08, cluster_center=None):
        """Crossed pair of gently curving vertical weeping sakura curtains (垂枝樱花帘)."""
        cc = cluster_center if cluster_center is not None else (top_pt[0], top_pt[1], top_pt[2] - length * 0.35)
        for idx, dyaw in enumerate((-0.42, 0.48)):
            self.add_curved_card(
                top_pt, width * (1.0 if idx == 0 else 0.90), length * (1.0 if idx == 0 else 0.92),
                rot_euler=(sway * (1 if idx == 0 else -0.7), sway * 0.5 * (1 if idx == 0 else -1), yaw + dyaw),
                tile=(0, 1), arch=0.11, cluster_center=cc, flip_u=(idx == 1), pivot_top=True
            )

    def add_fallen_petal(self, center, radius=0.055, yaw=0.0):
        """Tiny fallen sakura blossom resting on terrace deck (sampled from a single crisp flower in atlas)."""
        c = Vector(center)
        rot = Matrix.Rotation(yaw, 4, "Z")
        pts = [
            (-radius, -radius, 0.005), (radius, -radius, 0.009),
            (radius, radius, 0.011), (-radius, radius, 0.007),
        ]
        vs = []
        for lp in pts:
            wp = c + (rot @ Vector(lp))
            vs.append(self.bm.verts.new(wp - self.origin))
            self.vert_normals.append(Vector((0.0, 0.0, 1.0)))
        f = self.bm.faces.new(vs)
        f.smooth = True
        # Crop cleanly around the isolated crisp 5-petal sakura blossom at (416, 154) in Cell (1,0)
        for loop, uv in zip(f.loops, [(0.864, 0.810), (0.946, 0.810), (0.946, 0.892), (0.864, 0.892)]):
            loop[self.uv_layer].uv = uv

    def finalize(self):
        me = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(me)
        self.bm.free()
        me.update()
        if len(me.vertices) == len(self.vert_normals) and len(me.vertices) > 0:
            me.normals_split_custom_set_from_vertices([tuple(n) for n in self.vert_normals])
        obj = bpy.data.objects.new(self.name, me)
        obj.location = self.origin
        bpy.context.collection.objects.link(obj)
        obj.data.materials.append(self.material)
        return obj


def patch_glb_alpha_mask(glb_path, target_mat_names, cutoff=0.38):
    """Guarantees alphaMode='MASK', alphaCutoff, and doubleSided=True in GLB JSON chunk."""
    raw = open(glb_path, "rb").read()
    magic, version, total_len = struct.unpack("<4sII", raw[:12])
    assert magic == b"glTF", "Invalid GLB header"
    jlen, jtype = struct.unpack("<II", raw[12:20])
    assert jtype == 0x4E4F534A, "First chunk is not JSON"
    gltf = json.loads(raw[20:20 + jlen].decode("utf-8"))
    rest = raw[20 + jlen:]

    patched = []
    for mat in gltf.get("materials", []):
        if mat.get("name") in target_mat_names:
            mat["alphaMode"] = "MASK"
            mat["alphaCutoff"] = float(cutoff)
            mat["doubleSided"] = True
            patched.append(mat["name"])

    assert len(patched) == len(target_mat_names), (
        f"Expected to patch {target_mat_names}, only found {patched}"
    )

    new_json = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    pad = (4 - (len(new_json) % 4)) % 4
    new_json += b" " * pad
    new_total = 12 + 8 + len(new_json) + len(rest)
    out = struct.pack("<4sII", magic, version, new_total) + struct.pack("<II", len(new_json), jtype) + new_json + rest
    with open(glb_path, "wb") as fh:
        fh.write(out)
    return patched


# ============================================================
# STRICT CLEARANCE AUDIT + DRACO + WEBP GLB EXPORT
# ============================================================
def audit_and_export(out_path, label, animated_names, alpha_mask_mats=(), max_kb=150,
                     min_r_limit=4.80, min_ang_limit=68.0, max_z_limit=2.30, min_over_y_limit=4.30):
    bpy.context.view_layer.update()
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    total_tris = 0
    min_gl = [1e9, 1e9, 1e9]
    max_gl = [-1e9, -1e9, -1e9]
    min_low_r = 1e9
    min_low_r_info = ""
    max_low_z_gl = -1e9
    min_front_ang_deg = 180.0
    min_front_ang_info = ""
    min_overhead_y = 1e9
    nan_count = 0

    for obj in meshes:
        me = obj.data
        mw = obj.matrix_world
        me.calc_loop_triangles()
        total_tris += len(me.loop_triangles)
        for v in me.vertices:
            wp = mw @ v.co
            xg, yg, zg = wp.x, wp.z, -wp.y
            if not (math.isfinite(xg) and math.isfinite(yg) and math.isfinite(zg)):
                nan_count += 1
                continue
            min_gl[0] = min(min_gl[0], xg)
            min_gl[1] = min(min_gl[1], yg)
            min_gl[2] = min(min_gl[2], zg)
            max_gl[0] = max(max_gl[0], xg)
            max_gl[1] = max(max_gl[1], yg)
            max_gl[2] = max(max_gl[2], zg)

            r_horiz = math.hypot(xg, zg)
            if yg < min_over_y_limit:
                if r_horiz < min_low_r:
                    min_low_r = r_horiz
                    min_low_r_info = f"{obj.name}@({xg:.2f},{yg:.2f},{zg:.2f})"
                max_low_z_gl = max(max_low_z_gl, zg)
                if zg > 0.0:
                    ang_from_front = math.degrees(abs(math.atan2(xg, zg)))
                    if ang_from_front < min_front_ang_deg:
                        min_front_ang_deg = ang_from_front
                        min_front_ang_info = f"{obj.name}@({xg:.2f},{yg:.2f},{zg:.2f})"
            elif r_horiz < 4.80:
                min_overhead_y = min(min_overhead_y, yg)

    mesh_names = {o.name for o in meshes}
    for req in animated_names:
        assert req in mesh_names, f"{label}: missing required animated node '{req}'!"
    assert nan_count == 0, f"{label}: found {nan_count} NaN/Inf vertices!"
    assert min_low_r >= min_r_limit, (
        f"{label}: low geometry intrudes into stage! min_r={min_low_r:.2f}m (< {min_r_limit}m) [{min_low_r_info}]"
    )
    assert min_front_ang_deg >= min_ang_limit, (
        f"{label}: low geometry intrudes into front corridor! min_ang={min_front_ang_deg:.1f}deg [{min_front_ang_info}]"
    )
    assert max_low_z_gl <= max_z_limit, f"{label}: low geometry extends too far forward! max_z_gl={max_low_z_gl:.2f}m"
    if min_overhead_y < 1e8:
        assert min_overhead_y >= min_over_y_limit, f"{label}: overhead element too low! min_y={min_overhead_y:.2f}m"

    draw_calls = sum(max(1, len(o.data.materials)) for o in meshes)
    assert 6 <= draw_calls <= 12, f"{label}: draw calls ({draw_calls}) outside 6..12 budget!"

    kwargs = dict(
        filepath=out_path,
        export_format="GLB",
        export_apply=True,
        export_yup=True,
        export_image_format="AUTO",
        export_vertex_color="ACTIVE",
        export_all_vertex_colors=False,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=10,
        export_draco_position_quantization=12,
        export_draco_normal_quantization=8,
        export_draco_texcoord_quantization=10,
    )
    try:
        bpy.ops.export_scene.gltf(**kwargs)
    except TypeError:
        kwargs.pop("export_image_quality", None)
        bpy.ops.export_scene.gltf(**kwargs)

    if alpha_mask_mats:
        patched = patch_glb_alpha_mask(out_path, list(alpha_mask_mats), cutoff=0.38)
        print(f"     alphaMask verified: {patched} (alphaMode=MASK, alphaCutoff=0.38, doubleSided=True)")

    kb = os.path.getsize(out_path) / 1024.0
    print(
        f"[OK] {label} -> {os.path.basename(out_path)} | {kb:.1f} KB | "
        f"meshes={len(meshes)} draw_calls={draw_calls} tris={total_tris} | animated={animated_names}"
    )
    print(
        f"     bbox_glTF: X[{min_gl[0]:.2f}, {max_gl[0]:.2f}] Y[{min_gl[1]:.2f}, {max_gl[1]:.2f}] "
        f"Z[{min_gl[2]:.2f}, {max_gl[2]:.2f}]"
    )
    print(
        f"     clearance: min_low_r={min_low_r:.2f}m min_front_ang={min_front_ang_deg:.1f}deg "
        f"max_low_z={max_low_z_gl:.2f}m min_overhead_y={min_overhead_y if min_overhead_y < 1e8 else 99.0:.2f}m"
    )
    if kb > max_kb:
        print(f"[WARN] {os.path.basename(out_path)} ({kb:.1f} KB) exceeds {max_kb} KB target!")
    return dict(kb=kb, meshes=len(meshes), draw_calls=draw_calls, tris=total_tris)


# ============================================================
# BUILD MOONLIT SAKURA COURTYARD (胧月樱 · 晚樱听泉台)
# ============================================================
def build_moonlit_sakura():
    clear_scene()
    tex = bake_moonlit_textures()

    m_wood = make_mat("Mat_WalnutJapaneseWood", (0.20, 0.12, 0.08), metallic=0.05, roughness=0.34,
                      coat=0.28, coat_rough=0.14, tex_img=tex["walnut"])
    m_gold = make_mat("Mat_SakuraGoldTrim", (0.88, 0.68, 0.30), metallic=0.90, roughness=0.22)
    m_basalt = make_mat("Mat_MossyBasaltCliff", (0.14, 0.16, 0.20), metallic=0.04, roughness=0.68,
                        tex_img=tex["basalt"], normal_img=tex["stone_nrm"], normal_strength=0.55)
    m_granite = make_mat("Mat_CarvedTempleGranite", (0.34, 0.35, 0.38), metallic=0.03, roughness=0.72,
                         tex_img=tex["granite"], normal_img=tex["stone_nrm"], normal_strength=0.38)
    m_tile = make_mat("Mat_NightCorridorTile", (0.12, 0.16, 0.24), metallic=0.18, roughness=0.34,
                      coat=0.22, tex_img=tex["roof_tile"])
    m_bark = make_mat("Mat_AncientSakuraBark", (0.16, 0.11, 0.09), metallic=0.02, roughness=0.80,
                      tex_img=tex["bark"], normal_img=tex["stone_nrm"], normal_strength=0.45)
    m_pond = make_mat("Mat_MoonlitPondSurface", (0.028, 0.048, 0.105), metallic=0.26, roughness=0.09,
                      coat=0.88, coat_rough=0.05)
    # Single AAA alpha-cutout botanical sakura foliage material (velvety moonlit rose-blush petals, zero white clip!)
    m_sakura = make_mat("Mat_NightSakuraFoliage", (0.98, 0.84, 0.93), metallic=0.0, roughness=0.56,
                        emission_strength=0.055, tex_img=tex["sakura_atlas"],
                        emissive_tex=tex["sakura_atlas"], alpha_clip=True, alpha_cutoff=0.38)
    m_lantern = make_mat("Mat_SakuraLanternGlow", (1.0, 0.76, 0.34), metallic=0.02, roughness=0.22,
                         emission_strength=2.25, tex_img=tex["lantern"], emissive_tex=tex["lantern"])
    m_water = make_mat("Mat_MoonWaterfallGlow", (0.52, 0.76, 1.0), metallic=0.04, roughness=0.18,
                        emission_strength=0.22, tex_img=tex["waterfall"], emissive_tex=tex["waterfall"],
                       double_sided=True)

    b_wd = RichMeshBucket("SakuraWalnutWood", m_wood, uv_scale=0.55)
    b_gld = RichMeshBucket("SakuraGoldTrim", m_gold, uv_scale=1.0)
    b_bas = RichMeshBucket("SakuraBasaltCliff", m_basalt, uv_scale=0.38)
    b_grn = RichMeshBucket("SakuraCarvedStone", m_granite, uv_scale=0.65)
    b_til = RichMeshBucket("SakuraCorridorRoof", m_tile, uv_scale=0.45)
    b_brk = RichMeshBucket("SakuraAncientTrunk", m_bark, uv_scale=0.60)
    b_pnd = RichMeshBucket("SakuraMoonPond", m_pond, uv_scale=0.20)
    b_fol = SakuraFoliageBucket("SakuraBlossomFoliage", m_sakura)
    # Animated accents (origins matched to element vertical centroids to keep scale pulse zero-clip)
    b_lan = RichMeshBucket("SakuraStoneLanterns", m_lantern, origin=(0.0, 4.9, 1.38))
    b_wtr = RichMeshBucket("SakuraWaterfall", m_water, origin=(-3.2, 7.1, 0.95))

    # ------------------------------------------------------------
    # 1. CURVED WALNUT TERRACE RIM + EMBOSSED GOLD SAKURA SCROLLWORK + POND
    # ------------------------------------------------------------
    b_wd.add_arc_band(4.92, 5.58, SKIRT_Z, 0.14, -104, 104, segs=24)
    b_wd.add_arc_band(5.06, 5.58, 0.14, 0.21, -103, 103, segs=24)
    b_gld.add_arc_band(4.90, 4.95, 0.115, 0.155, -104, 104, segs=24)
    b_gld.add_arc_band(5.04, 5.09, 0.185, 0.222, -103, 103, segs=24)
    b_gld.add_arc_band(5.54, 5.60, 0.185, 0.222, -103, 103, segs=24)

    for th in range(-80, 81, 20):
        xg, yg = arc_xy(4.91, th)
        rz = arc_tangent_rot_z(th)
        # Embossed gilded sakura boss medallion along walnut apron
        b_gld.add_box((xg, yg, 0.025), (0.082, 0.022, 0.082), (0.0, math.radians(45), rz))
        if th < 80:
            v_pts = []
            for k in range(3):
                t = k / 2.0
                th_v = th + 20.0 * t
                xv, yv = arc_xy(4.912, th_v)
                zv = 0.025 + 0.024 * math.sin(t * math.pi)
                v_pts.append((xv, yv, zv))
            b_gld.add_gnarled_branch(v_pts, [0.011] * 3, sides=4, gnarl_amp=0.0, twist=0.0, cap_ends=False)

    b_pnd.add_arc_band(5.56, 11.80, SKIRT_Z, FLOOR_Z + 0.018, -99, 99, segs=18)

    # ------------------------------------------------------------
    # 2. REFINED JAPANESE BALUSTRADE WITH TURNED POSTS & BRASS GIBOSHI FINIALS
    # ------------------------------------------------------------
    r_rail = 5.24
    b_wd.add_arc_band(r_rail - 0.065, r_rail + 0.065, 0.21, 0.28, -101, 101, segs=18)
    b_wd.add_arc_band(r_rail - 0.042, r_rail + 0.042, 0.51, 0.565, -101, 101, segs=18)
    b_wd.add_arc_band(r_rail - 0.078, r_rail + 0.078, 0.80, 0.875, -102, 102, segs=18)
    b_gld.add_arc_band(r_rail - 0.082, r_rail - 0.068, 0.825, 0.855, -102, 102, segs=18)

    post_thetas = [k * 12.0 for k in range(-8, 9)]
    for pi, th_p in enumerate(post_thetas):
        xp, yp = arc_xy(r_rail, th_p)
        rz = arc_tangent_rot_z(th_p)
        b_wd.add_box((xp, yp, 0.25), (0.145, 0.145, 0.09), (0, 0, rz))
        b_wd.add_box((xp, yp, 0.57), (0.112, 0.112, 0.68), (0, 0, rz))
        b_gld.add_box((xp, yp, 0.895), (0.125, 0.125, 0.032), (0, 0, rz))
        b_gld.add_lathe([
            (0.056, 0.000), (0.048, 0.042), (0.068, 0.095),
            (0.042, 0.145), (0.000, 0.186),
        ], (xp, yp, 0.91), segments=6, smooth=True)
        if pi < len(post_thetas) - 1:
            th_n = post_thetas[pi + 1]
            for sub in (0.34, 0.66):
                ths = th_p + (th_n - th_p) * sub
                xs, ys = arc_xy(r_rail, ths)
                b_wd.add_box((xs, ys, 0.54), (0.036, 0.036, 0.52), (0, 0, arc_tangent_rot_z(ths)))
            tm = 0.5 * (th_p + th_n)
            xm, ym = arc_xy(r_rail, tm)
            b_gld.add_torus((xm, ym, 0.68), 0.075, 0.012, major_segs=6, minor_segs=3,
                            rot_euler=(math.pi * 0.5, 0.0, arc_tangent_rot_z(tm)))

    # Scattered fallen pink cherry blossoms across dark walnut terrace deck
    rng_p = np.random.default_rng(77)
    for _ in range(44):
        th_pt = float(rng_p.uniform(-88, 88))
        r_pt = float(rng_p.uniform(4.97, 5.48))
        xp, yp = arc_xy(r_pt, th_pt)
        zp = 0.215 if r_pt > 5.08 else 0.145
        b_fol.add_fallen_petal((xp, yp, zp), radius=float(rng_p.uniform(0.048, 0.076)), yaw=float(rng_p.uniform(0, 6.28)))

    # ------------------------------------------------------------
    # 3. HERO SCULPTED CARVED STONE TŌRŌ LANTERNS + AIRY SAKURA SHRUBS
    # ------------------------------------------------------------
    def add_carved_toro(lx, ly, base_z, scale=1.0, yaw=0.0):
        s = scale
        b_grn.add_lathe([
            (0.42 * s, SKIRT_Z if base_z <= 0.05 else base_z - 0.10 * s),
            (0.40 * s, base_z + 0.16 * s),
            (0.32 * s, base_z + 0.28 * s),
            (0.22 * s, base_z + 0.36 * s),
            (0.165 * s, base_z + 0.42 * s),
            (0.145 * s, base_z + 0.88 * s),
            (0.185 * s, base_z + 0.94 * s),
            (0.32 * s, base_z + 1.04 * s),
            (0.38 * s, base_z + 1.12 * s),
            (0.36 * s, base_z + 1.18 * s),
        ], (lx, ly, 0.0), segments=6, rot_euler=(0, 0, yaw), smooth=False, uv_u_repeat=2.0)

        z_fb0 = base_z + 1.17 * s
        z_fb1 = base_z + 1.62 * s
        for ck in range(6):
            ca = yaw + ck * (math.pi / 3.0)
            px = lx + math.cos(ca) * 0.255 * s
            py = ly + math.sin(ca) * 0.255 * s
            b_grn.add_cyl((px, py, z_fb0), (px, py, z_fb1), 0.032 * s, 0.030 * s, sides=4, cap0=False, cap1=False, smooth_side=False)
        b_lan.add_cyl((lx, ly, z_fb0 + 0.02 * s), (lx, ly, z_fb1 - 0.02 * s),
                      0.232 * s, 0.232 * s, sides=6, smooth_side=False, unit_face_uv=True)

        b_grn.add_lathe([
            (0.29 * s, z_fb1 - 0.02 * s),
            (0.56 * s, z_fb1 + 0.05 * s),
            (0.59 * s, z_fb1 + 0.10 * s),
            (0.43 * s, z_fb1 + 0.21 * s),
            (0.25 * s, z_fb1 + 0.32 * s),
            (0.12 * s, z_fb1 + 0.37 * s),
            (0.155 * s, z_fb1 + 0.44 * s),
            (0.10 * s, z_fb1 + 0.52 * s),
            (0.035 * s, z_fb1 + 0.59 * s),
            (0.000, z_fb1 + 0.63 * s),
        ], (lx, ly, 0.0), segments=6, rot_euler=(0, 0, yaw), smooth=False, uv_u_repeat=2.0)
        for ck in range(6):
            ca = yaw + ck * (math.pi / 3.0)
            ex = lx + math.cos(ca) * 0.56 * s
            ey = ly + math.sin(ca) * 0.56 * s
            b_grn.add_cyl((lx + math.cos(ca) * 0.24 * s, ly + math.sin(ca) * 0.24 * s, z_fb1 + 0.31 * s),
                          (ex, ey, z_fb1 + 0.13 * s), 0.026 * s, 0.036 * s, sides=4, smooth_side=False)

    def add_airy_sakura_shrub(center, radius, height, seed):
        """Natural flowering cherry shrub made of forked dark twigs + radiating botanical sprig cards (ZERO blobs!)."""
        cx, cy, cz = center
        rng_s = np.random.default_rng(seed)
        # 5 slender forked woody stems fanning out of base
        for k in range(5):
            ang = k * (2.0 * math.pi / 5.0) + float(rng_s.uniform(-0.25, 0.25))
            r_end = radius * float(rng_s.uniform(0.62, 0.92))
            z_end = height * float(rng_s.uniform(0.65, 1.05))
            pts = [
                (cx, cy, cz - 0.05),
                (cx + math.cos(ang) * r_end * 0.48, cy + math.sin(ang) * r_end * 0.48, cz + z_end * 0.52),
                (cx + math.cos(ang) * r_end, cy + math.sin(ang) * r_end, cz + z_end),
            ]
            b_brk.add_gnarled_branch(pts, [0.026, 0.016, 0.008], sides=4, gnarl_amp=0.0, twist=0.0)
        # 12 layered airy sprig & lacy cards
        cc = (cx, cy, cz + height * 0.48)
        for k in range(12):
            ang = k * (2.0 * math.pi / 12.0) + float(rng_s.uniform(-0.2, 0.2))
            rr = radius * float(rng_s.uniform(0.18, 0.72))
            zz = cz + height * float(rng_s.uniform(0.28, 0.96))
            px = cx + math.cos(ang) * rr
            py = cy + math.sin(ang) * rr
            # Enforce stage clearance
            if math.hypot(px, py) < 5.02:
                continue
            tile = (1, 0) if k % 3 == 0 else ((0, 0) if k % 3 == 1 else (1, 1))
            sz = radius * float(rng_s.uniform(0.75, 1.08))
            pitch = float(rng_s.uniform(-0.42, 0.35))
            roll = float(rng_s.uniform(-0.55, 0.55))
            b_fol.add_curved_card((px, py, zz), sz, sz * 0.92, (pitch, roll, ang + math.pi * 0.5),
                                  tile=tile, arch=0.14, cluster_center=cc, flip_u=(k % 2 == 1))

    for sign in (-1, 1):
        lx, ly = sign * 4.18, 3.45
        add_carved_toro(lx, ly, base_z=0.04, scale=0.92, yaw=math.radians(sign * 15))
        b_bas.add_sculpted_rock((lx + sign * 0.46, ly - 0.22, 0.16), (0.52, 0.42, 0.34), seed=10 + sign, segs=8, rings=5)
        b_bas.add_sculpted_rock((lx - sign * 0.24, ly + 0.36, 0.10), (0.38, 0.34, 0.24), seed=20 + sign, segs=8, rings=5)
        add_airy_sakura_shrub((lx + sign * 0.72, ly + 0.28, 0.36), radius=0.58, height=0.72, seed=300 + sign * 11)

    add_carved_toro(-4.72, 6.45, base_z=0.68, scale=0.62, yaw=0.25)
    add_carved_toro(+1.85, 7.65, base_z=0.20, scale=0.56, yaw=-0.20)
    b_bas.add_sculpted_rock((+1.85, 7.65, 0.04), (0.68, 0.58, 0.30), seed=55, segs=8, rings=5, flat_top=0.55)

    # ------------------------------------------------------------
    # 4. LEFT-REAR DARK MOSSY BASALT CLIFF + LUMINOUS 2-TIER MOONLIT WATERFALL
    # (Cliff rocks positioned cleanly BEHIND waterfall sheets so zero rock pokes through water!)
    # ------------------------------------------------------------
    cliff_rocks = [
        ((-3.52, 8.35, 1.18), (1.38, 0.92, 1.24), 101, 0.48),  # Main upper waterfall cliff (pushed back cleanly!)
        ((-4.90, 7.38, 0.95), (1.22, 0.90, 1.05), 102, 0.45),  # Left flanking basalt crag
        ((-1.98, 7.75, 0.72), (1.02, 0.82, 0.85), 103, 0.42),  # Right waterfall buttress rock
        ((-3.18, 7.36, 0.36), (1.08, 0.72, 0.50), 104, 0.60),  # Mid cascade splash terrace ledge
        ((-4.35, 6.72, 0.42), (0.84, 0.68, 0.54), 105, 0.45),  # Left pond-bank boulder
        ((-1.42, 7.15, 0.24), (0.74, 0.60, 0.36), 106, 0.52),  # Low mossy pond boulder
        ((-5.68, 6.85, 0.75), (1.02, 0.82, 0.86), 107, 0.40),  # Outer left bank cliff
        ((-2.68, 8.75, 1.48), (1.46, 0.92, 1.40), 108, 0.35),  # High rear silhouette crag
    ]
    for rc, rs, sd, ft in cliff_rocks:
        b_bas.add_sculpted_rock(rc, rs, seed=sd, segs=6, rings=4, flat_top=ft)

    for sx, sy, srad in [(-2.35, 6.08, 0.34), (-1.52, 6.28, 0.28), (-3.95, 6.02, 0.30)]:
        b_bas.add_sculpted_rock((sx, sy, -0.06), (srad * 1.15, srad * 0.92, 0.14), seed=int(abs(sx * 17)), segs=7, rings=4, flat_top=0.72)

    # Luminous Two-Tier Curved Moonlit Waterfall Sheets (cleanly proud of cliff rock!)
    b_wtr.add_curved_waterfall_sheet((-3.30, 7.20, 2.08), (-3.16, 6.66, 0.86),
                                     width_top=0.96, width_bot=1.18, rot_z=0.18, bulge_out=0.24, segs_u=7, segs_v=8)
    b_wtr.add_curved_waterfall_sheet((-3.08, 6.56, 0.92), (-2.92, 6.06, FLOOR_Z + 0.02),
                                     width_top=1.12, width_bot=1.52, rot_z=0.16, bulge_out=0.22, segs_u=8, segs_v=8)
    b_wtr.add_curved_waterfall_sheet((-3.88, 6.68, 0.98), (-3.76, 6.20, FLOOR_Z + 0.02),
                                     width_top=0.46, width_bot=0.68, rot_z=0.26, bulge_out=0.18, segs_u=5, segs_v=7)
    b_wtr.add_lathe([(0.0, 0.0), (0.88, 0.02), (0.62, 0.14), (0.0, 0.18)], (-3.15, 6.12, FLOOR_Z + 0.02), segments=12)
    b_wtr.add_torus((-3.15, 6.06, FLOOR_Z + 0.022), 1.12, 0.024, major_segs=18, minor_segs=4)
    b_wtr.add_torus((-3.15, 6.06, FLOOR_Z + 0.020), 1.56, 0.016, major_segs=20, minor_segs=4)

    # Airy flowering sakura bush crowning the cliff behind the waterfall (ZERO pink blob!)
    add_airy_sakura_shrub((-4.52, 7.42, 1.55), radius=0.95, height=1.05, seed=111)

    # ------------------------------------------------------------
    # 5. LEFT & RIGHT CURVED JAPANESE VERANDA WINGS (日式回廊)
    # ------------------------------------------------------------
    for sign in (-1, 1):
        ta, tb = (40, 100) if sign > 0 else (-100, -40)
        b_wd.add_arc_band(7.15, 8.95, 0.08, 0.24, ta, tb, segs=14)
        b_wd.add_arc_band(7.24, 7.36, 0.72, 0.80, ta, tb, segs=14)
        b_wd.add_arc_band(7.25, 7.35, 0.42, 0.48, ta, tb, segs=14)
        b_gld.add_arc_band(7.12, 7.19, 0.19, 0.24, ta, tb, segs=14)

        n_bay = 4
        for bi in range(n_bay + 1):
            th_c = ta + (tb - ta) * bi / n_bay
            xc, yc = arc_xy(7.32, th_c)
            xo, yo = arc_xy(8.72, th_c)
            rz = arc_tangent_rot_z(th_c)
            b_grn.add_cyl((xc, yc, SKIRT_Z), (xc, yc, 0.28), 0.16, 0.14, sides=6, smooth_side=False)
            b_wd.add_cyl((xc, yc, 0.26), (xc, yc, 2.58), 0.115, 0.102, sides=8, cap0=False, cap1=False)
            b_gld.add_cyl((xc, yc, 0.28), (xc, yc, 0.35), 0.128, 0.128, sides=8, cap0=False, cap1=False)
            b_gld.add_cyl((xc, yc, 2.38), (xc, yc, 2.44), 0.114, 0.114, sides=8, cap0=False, cap1=False)
            b_wd.add_cyl((xo, yo, SKIRT_Z), (xo, yo, 2.74), 0.108, 0.098, sides=6, cap0=False, cap1=False)
            b_wd.add_box((0.5 * (xc + xo), 0.5 * (yc + yo), 2.50), (0.11, 1.50, 0.14), (0, 0, rz))
            b_wd.add_box((xc, yc, 2.54), (0.46, 0.22, 0.12), (0, 0, rz))

            if (sign < 0 and bi == 0) or (sign > 0 and bi == n_bay):
                xw, yw = arc_xy(8.05, th_c)
                b_lan.add_box((xw, yw, 1.46), (0.06, 1.18, 2.08), (0, 0, rz), unit_uv=True)
                for hz in (0.68, 1.08, 1.48, 1.88, 2.28):
                    b_wd.add_box((xw, yw, hz), (0.10, 1.24, 0.036), (0, 0, rz))

        b_wd.add_arc_band(7.24, 7.42, 2.38, 2.56, ta - 1, tb + 1, segs=14)
        corridor_roof = [
            (6.48, 2.56), (6.88, 2.46), (7.65, 2.86), (8.42, 3.44),
            (9.18, 2.86), (9.12, 2.76), (8.40, 3.28), (6.88, 2.36), (6.44, 2.48),
        ]
        b_til.add_arc_profile_sweep(corridor_roof, ta - 2.5, tb + 2.5, segs=16, smooth=True, uv_u_repeat=5.0, uv_v_repeat=2.2)
        b_gld.add_arc_band(8.36, 8.48, 3.42, 3.54, ta - 2.5, tb + 2.5, segs=14)
        for ri in range(7):
            th_r = (ta - 2.0) + (tb - ta + 4.0) * ri / 6.0
            p_e = (*arc_xy(6.52, th_r), 2.58)
            p_m = (*arc_xy(7.48, th_r), 2.82)
            p_t = (*arc_xy(8.42, th_r), 3.46)
            b_til.add_gnarled_branch([p_e, p_m, p_t], [0.036, 0.034, 0.034], sides=4, gnarl_amp=0.0, twist=0.0)
            b_wd.add_cyl((*arc_xy(7.32, th_r), 2.48), (*arc_xy(6.58, th_r), 2.42), 0.026, 0.022, sides=4, cap0=False, cap1=False)
            b_gld.add_cyl((*arc_xy(6.46, th_r), 2.54), (*arc_xy(6.54, th_r), 2.56), 0.042, 0.042, sides=5)

        for bi in range(n_bay):
            th_l = ta + (tb - ta) * (bi + 0.5) / n_bay
            xl, yl = arc_xy(6.92, th_l)
            rz_l = arc_tangent_rot_z(th_l)
            b_gld.add_cyl((xl, yl, 2.26), (xl, yl, 2.48), 0.011, 0.011, sides=3, cap0=False, cap1=False)
            b_wd.add_box((xl, yl, 2.24), (0.24, 0.24, 0.04), (0, 0, rz_l))
            b_wd.add_box((xl, yl, 1.84), (0.22, 0.22, 0.04), (0, 0, rz_l))
            b_lan.add_box((xl, yl, 2.04), (0.175, 0.175, 0.36), (0, 0, rz_l), unit_uv=True)

    # ------------------------------------------------------------
    # 6. HERO MASTERPIECE: GRAND GNARLED ANCIENT WEEPING NIGHT SAKURA TREE
    # ------------------------------------------------------------
    mound_rocks = [
        ((+4.75, 6.20, 0.42), (1.42, 1.18, 0.68), 201, 0.48),
        ((+3.65, 6.55, 0.26), (0.98, 0.85, 0.46), 202, 0.52),
        ((+5.75, 5.85, 0.36), (1.12, 0.96, 0.54), 203, 0.45),
        ((+4.55, 5.45, 0.16), (0.85, 0.72, 0.32), 204, 0.56),
    ]
    for rc, rs, sd, ft in mound_rocks:
        b_bas.add_sculpted_rock(rc, rs, seed=sd, segs=6, rings=4, flat_top=ft)

    trunk_pts = [
        (+4.88, 6.25, -0.05),
        (+5.42, 6.18, 0.68),
        (+5.18, 6.02, 1.48),
        (+4.32, 5.86, 2.15),
        (+3.48, 5.82, 2.68),
        (+2.78, 5.92, 3.28),
        (+2.25, 6.05, 3.85),
    ]
    trunk_rad = [0.52, 0.43, 0.37, 0.32, 0.27, 0.21, 0.15]
    b_brk.add_gnarled_branch(trunk_pts, trunk_rad, sides=10, gnarl_amp=0.14, twist=3.2)

    roots = [
        ([(+4.88, 6.25, 0.48), (+4.15, 6.02, 0.32), (+3.48, 5.92, 0.08)], [0.21, 0.13, 0.055]),
        ([(+4.88, 6.25, 0.45), (+5.55, 5.65, 0.28), (+6.05, 5.25, 0.04)], [0.20, 0.12, 0.05]),
        ([(+4.88, 6.25, 0.42), (+4.65, 5.55, 0.22), (+4.35, 5.15, 0.02)], [0.17, 0.10, 0.048]),
        ([(+5.25, 6.22, 0.65), (+5.95, 6.25, 0.38), (+6.45, 6.18, 0.08)], [0.16, 0.10, 0.048]),
    ]
    for rpts, rrad in roots:
        b_brk.add_gnarled_branch(rpts, rrad, sides=7, gnarl_amp=0.12, twist=2.0)

    boughs = [
        # Bough 1: HERO dramatic sweeping overarching bough across upper player view!
        ([(+4.32, 5.86, 2.15), (+3.05, 5.68, 2.64), (+1.55, 5.66, 2.88),
          (-0.15, 5.72, 2.94), (-1.75, 5.92, 2.76), (-2.36, 6.22, 2.92)],
         [0.23, 0.185, 0.15, 0.118, 0.075, 0.012]),
        # Bough 2: Secondary mid-high sweeping arch
        ([(+3.48, 5.82, 2.68), (+2.05, 5.85, 3.38), (+0.25, 5.92, 3.68),
          (-1.55, 6.12, 3.46), (-3.30, 6.45, 3.48)],
         [0.19, 0.15, 0.118, 0.082, 0.014]),
        # Bough 3: Grand upper crown arch
        ([(+2.78, 5.92, 3.28), (+1.25, 5.65, 4.25), (-0.55, 5.55, 4.55), (-2.35, 5.78, 4.22)],
         [0.17, 0.13, 0.095, 0.048]),
        # Bough 4: Sweeping right-forward branch framing right side of stage (strictly r >= 5.65m!)
        ([(+4.75, 5.92, 1.88), (+5.38, 4.92, 2.48), (+5.48, 3.85, 2.76), (+5.42, 2.95, 2.86)],
         [0.18, 0.135, 0.095, 0.045]),
        # Bough 5: Upper right crown reach
        ([(+3.68, 5.82, 2.55), (+4.92, 6.12, 3.38), (+6.08, 5.95, 3.88)],
         [0.16, 0.115, 0.052]),
        # Bough 6: Low sculptural trunk-hugging branch
        ([(+5.18, 6.02, 1.48), (+4.15, 6.42, 1.82), (+3.35, 6.62, 1.98)],
         [0.12, 0.080, 0.036]),
        # Bough 7: Upper-left corner accent cherry branch peeking past left veranda eaves
        ([(-6.45, 4.45, 2.86), (-5.35, 4.65, 2.74), (-4.42, 4.90, 2.52), (-3.72, 5.20, 2.34)],
         [0.13, 0.095, 0.068, 0.034]),
    ]
    for bpts, brad in boughs:
        b_brk.add_gnarled_branch(bpts, brad, sides=7, gnarl_amp=0.10, twist=2.2)

    # Fine delicate dark forked secondary sub-branches reaching into the blossom canopy (authentic silhouette!)
    sub_twigs = [
        ([(+2.60, 5.68, 2.72), (+2.10, 5.45, 2.45), (+1.68, 5.38, 2.28)], [0.058, 0.034, 0.014]),
        ([(+1.10, 5.68, 2.90), (+0.55, 5.48, 2.66), (+0.12, 5.42, 2.48)], [0.052, 0.030, 0.012]),
        ([(-0.65, 5.76, 2.90), (-1.22, 5.64, 2.64), (-1.68, 5.60, 2.42)], [0.048, 0.028, 0.012]),
        ([(-1.75, 5.92, 2.76), (-2.10, 5.88, 2.71), (-2.39, 5.85, 2.50)], [0.045, 0.026, 0.008]),
        ([(+3.78, 5.78, 2.44), (+4.28, 5.45, 2.18), (+4.62, 5.35, 1.96)], [0.055, 0.032, 0.014]),
        ([(+1.80, 5.86, 3.42), (+1.22, 5.66, 3.85), (+0.65, 5.60, 4.08)], [0.054, 0.030, 0.014]),
        ([(-0.35, 5.95, 3.62), (-1.05, 5.82, 3.92), (-1.75, 5.88, 4.02)], [0.050, 0.028, 0.012]),
        ([(+5.42, 4.55, 2.58), (+5.18, 4.10, 2.38), (+5.06, 3.68, 2.24)], [0.046, 0.026, 0.012]),
    ]
    for tpts, trad in sub_twigs:
        b_brk.add_gnarled_branch(tpts, trad, sides=5, gnarl_amp=0.06, twist=1.2)

    # ------------------------------------------------------------
    # 7. TRUE AAA BOTANICAL SAKURA CANOPY (CURVED SPRIG CARDS + WEEPING CURTAINS + SPHERICAL NORMALS)
    # ------------------------------------------------------------
    rng_f = np.random.default_rng(202607)

    def add_botanical_cluster(center, rx, ry, rz, n_cards=11, include_bouquet=True):
        """
        Builds one airy, feathery volumetric sakura canopy cluster using crossed curved botanical cards:
        - Core: 2-3 lush layered blossom bouquets (1,1) for painterly depth WITHOUT any opaque blob
        - Mid: 4-5 full forked cherry blossom sprigs (0,0) radiating naturally
        - Outer silhouette: 3-4 lacy airy sprays (1,0) so sky peeks delicately through every petal!
        """
        cx, cy, cz = center
        for ci in range(n_cards):
            frac = ci / max(1, n_cards)
            if include_bouquet and ci < max(2, n_cards // 4):
                tile = (1, 1)
                rad_scale = float(rng_f.uniform(0.12, 0.42))
                w = (rx + rz) * float(rng_f.uniform(0.62, 0.86))
                h = w * float(rng_f.uniform(0.88, 1.06))
            elif ci < int(n_cards * 0.65):
                tile = (0, 0)
                rad_scale = float(rng_f.uniform(0.32, 0.78))
                w = (rx + rz) * float(rng_f.uniform(0.64, 0.94))
                h = w * float(rng_f.uniform(0.86, 1.08))
            else:
                tile = (1, 0)  # Feathery lacy outer silhouette spray!
                rad_scale = float(rng_f.uniform(0.62, 1.02))
                w = (rx + rz) * float(rng_f.uniform(0.66, 0.98))
                h = w * float(rng_f.uniform(0.84, 1.06))

            ang = ci * 2.399963 + float(rng_f.uniform(-0.35, 0.35))  # Golden angle distribution!
            elev = float(rng_f.uniform(-0.62, 0.85))
            px = cx + math.cos(ang) * rx * rad_scale
            py = cy + math.sin(ang) * ry * rad_scale
            pz = cz + elev * rz * (0.45 + 0.55 * rad_scale)

            # Strict stage clearance guard (keep low cards outside r >= 4.95m!)
            if pz < 4.35 and math.hypot(px, py) < 5.05:
                scale_push = 5.08 / max(0.1, math.hypot(px, py))
                px *= scale_push
                py *= scale_push

            # Camera-friendly varied yaw + organic pitch/roll so cards read lush from EVERY viewing angle!
            yaw = float(rng_f.uniform(-1.35, 1.35)) if ci % 2 == 0 else float(rng_f.uniform(-2.6, 2.6))
            pitch = float(rng_f.uniform(-0.52, 0.52))
            roll = float(rng_f.uniform(-0.85, 0.85))
            b_fol.add_curved_card(
                (px, py, pz), w, h, (pitch, roll, yaw),
                tile=tile, arch=float(rng_f.uniform(0.11, 0.18)),
                cluster_center=center, flip_u=(ci % 2 == 1)
            )

    # A. Hero Overarching Bough Clusters (Z = 2.48..3.45m, y_bl = 5.45..6.55m — HERO inside player camera!)
    hero_clusters = [
        ((+4.45, 5.88, 2.68), 0.92, 0.68, 0.56, 13),
        ((+3.35, 5.72, 2.94), 1.02, 0.72, 0.58, 14),
        ((+2.05, 5.65, 3.12), 1.05, 0.74, 0.58, 14),
        ((+0.68, 5.68, 3.20), 1.02, 0.72, 0.56, 14),
        ((-0.68, 5.78, 3.10), 0.96, 0.70, 0.54, 13),
        ((-1.95, 6.02, 2.88), 0.88, 0.66, 0.50, 12),
        ((-3.08, 6.32, 2.58), 0.82, 0.62, 0.48, 11),
        # Right wing forward framing blossoms (strictly r >= 5.15m!)
        ((+5.48, 4.86, 2.70), 0.86, 0.70, 0.54, 12),
        ((+5.54, 3.84, 2.94), 0.80, 0.66, 0.50, 11),
        ((+5.58, 2.92, 3.04), 0.72, 0.58, 0.46, 10),
        # Trunk-hugging romantic cherry sprigs
        ((+3.85, 6.48, 2.02), 0.58, 0.48, 0.38, 8),
        ((+5.42, 6.02, 2.12), 0.66, 0.52, 0.42, 9),
        # Upper-left corner feathery cherry branches peeking past left veranda eaves (ref_01!)
        ((-5.28, 4.65, 2.86), 0.78, 0.60, 0.46, 11),
        ((-4.22, 4.92, 2.58), 0.68, 0.52, 0.40, 10),
    ]
    for cc, rx, ry, rz, nc in hero_clusters:
        if -4.5 < cc[0] < -2.5:
            continue  # negative space for moonrise over the cascade
        add_botanical_cluster(cc, rx, ry, rz, n_cards=nc, include_bouquet=True)

    # B. Grand Upper Crown Canopy (Z = 3.55..5.05m — airy layered depth for wide `stage` & orbit views!)
    upper_clusters = [
        ((+4.75, 6.02, 3.82), 1.25, 0.92, 0.72, 13),
        ((+5.92, 5.85, 4.18), 1.15, 0.86, 0.68, 11),
        ((+3.18, 5.84, 4.12), 1.32, 0.94, 0.74, 14),
        ((+1.55, 5.75, 4.46), 1.34, 0.94, 0.72, 14),
        ((-0.25, 5.72, 4.68), 1.28, 0.90, 0.70, 13),
        ((-1.95, 5.96, 4.38), 1.18, 0.86, 0.66, 12),
        ((-3.32, 6.38, 3.68), 1.02, 0.76, 0.60, 11),
        ((+4.65, 4.25, 4.22), 1.10, 0.86, 0.66, 11),
        ((+2.25, 5.25, 4.92), 1.16, 0.84, 0.62, 11),
    ]
    for cc, rx, ry, rz, nc in upper_clusters:
        add_botanical_cluster(cc, rx, ry, rz, n_cards=nc, include_bouquet=True)

    # C. Graceful Cascading Weeping Night-Sakura Curtains (垂枝樱花帘, crossed curved cards!)
    weeping_specs = [
        ((+4.55, 5.75, 2.58), 0.78, 1.05,  0.15),
        ((+3.72, 5.66, 2.82), 0.86, 1.22, -0.10),
        ((+2.75, 5.62, 2.98), 0.90, 1.28,  0.08),
        ((+1.78, 5.62, 3.08), 0.84, 1.14, -0.14),
        ((+0.82, 5.66, 3.12), 0.78, 0.96,  0.12),
        ((-0.14, 5.72, 3.10), 0.76, 0.92, -0.08),
        ((-1.08, 5.84, 2.98), 0.82, 1.06,  0.14),
        ((-2.02, 6.08, 2.82), 0.84, 1.12, -0.12),
        ((-2.95, 6.30, 2.62), 0.78, 1.02,  0.18),
        # Right wing weeping curtains
        ((+5.46, 4.68, 2.64), 0.82, 1.12, -0.55),
        ((+5.50, 3.68, 2.88), 0.82, 1.16, -0.68),
        ((+5.54, 2.82, 2.96), 0.74, 1.02, -0.82),
        # Upper-left corner delicate weeping wisps framing the full moon (ref_01!)
        ((-5.18, 4.68, 2.74), 0.76, 1.00,  0.52),
        ((-4.22, 4.95, 2.54), 0.68, 0.88,  0.42),
    ]
    for tp, ww, wl, wyaw in weeping_specs:
        b_fol.add_weeping_curtain_pair(tp, ww, wl, yaw=wyaw, sway=0.07)

    # Delicate trunk-clinging blossom sprigs (real ancient Japanese cherry charm!)
    for tk, (bx, by, bz) in enumerate([
        (+4.82, 5.72, 1.28), (+4.52, 5.62, 1.74), (+3.95, 5.56, 2.15), (+5.02, 5.68, 0.92),
    ]):
        b_fol.add_curved_card((bx, by, bz), 0.44, 0.40, (0.15, 0.35 * tk, -0.25),
                              tile=(1, 0), arch=0.14, cluster_center=(bx, by + 0.3, bz))

    # Finalize all 10 material buckets (10 draw calls; drop unused UVs on solid PBR materials!)
    for b, keep_uv in [
        (b_wd, True), (b_gld, False), (b_bas, True), (b_grn, True),
        (b_til, True), (b_brk, True), (b_pnd, False),
        (b_lan, True), (b_wtr, True),
    ]:
        b.finalize(sharp_deg=None, keep_uv=keep_uv)
    b_fol.finalize()
    art.landscape("TempleHills", "night", [
        (12.3, lambda a: .94 + .47*math.sin(.19*a)),
        (16.8, lambda a: 1.68 + .58*math.sin(.16*a+.8) + .7*math.cos(.06*a)),
    ])
    art.finish_set()

    out_path = os.path.join(OUT_DIR, "moonlit_sakura.glb")
    return audit_and_export(
        out_path,
        "Moonlit Sakura Courtyard (胧月樱 · 晚樱听泉台)",
        ["SakuraStoneLanterns", "SakuraWaterfall"],
        alpha_mask_mats=["Mat_NightSakuraFoliage"],
        max_kb=150,
        min_r_limit=4.80,
        min_ang_limit=68.0,
        max_z_limit=2.30,
        min_over_y_limit=4.30,
    )


# ============================================================
# OPTIONAL BLENDER VISUAL INSPECTION RENDERER (EXACT PLAYER + STAGE CAMS)
# ============================================================
def render_inspection_previews(preview_dir):
    os.makedirs(preview_dir, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 800
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.exposure = 0.15

    # Moody moonlit night background matching Three.js moon_sakura
    world = bpy.data.worlds.new("MoonlitPreviewWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.018, 0.032, 0.095, 1.0)
        bg.inputs["Strength"].default_value = 0.85

    # Add central dais & grand piano ONLY for inspection framing verification
    piano_glb = os.path.join(ROOT_DIR, "assets", "grand_piano.glb")
    if os.path.exists(piano_glb):
        bpy.ops.import_scene.gltf(filepath=piano_glb)
    # Dark walnut central dais proxy (r=2.68m, z=-0.115..0.0)
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=2.68, depth=0.115, location=(0, 0, -0.058))
    dais_obj = bpy.context.active_object
    dais_obj.data.materials.append(make_mat("__PrevDais", (0.08, 0.05, 0.07), metallic=0.22, roughness=0.42))

    # Approximate Three.js moon_sakura lighting rig
    def add_light(name, ltype, loc, rot_deg, color, energy, size=2.0):
        ld = bpy.data.lights.new(name, type=ltype)
        ld.color = color
        ld.energy = energy
        if ltype == "POINT":
            ld.shadow_soft_size = size
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        lo.rotation_euler = tuple(math.radians(a) for a in rot_deg)
        scene.collection.objects.link(lo)

    add_light("KeySun", "SUN", (3.5, -4.4, 6.0), (42, 0, -35), (1.0, 0.91, 0.86), 2.1)
    add_light("MoonRim", "SUN", (-4.8, 3.8, 3.9), (55, 0, 140), (0.76, 0.84, 1.0), 1.4)
    add_light("LanternL", "POINT", (-4.18, 3.45, 1.55), (0, 0, 0), (1.0, 0.66, 0.24), 260, 0.6)
    add_light("LanternR", "POINT", (+4.18, 3.45, 1.55), (0, 0, 0), (1.0, 0.66, 0.24), 260, 0.6)
    add_light("SakuraGlow", "POINT", (2.4, 5.2, 3.4), (0, 0, 0), (1.0, 0.56, 0.76), 220, 1.2)

    # Camera helper (exact Three.js -> Blender conversion: x_bl=x_th, y_bl=-z_th, z_bl=y_th+0.58)
    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens_unit = "FOV"
    cam_data.sensor_fit = "VERTICAL"
    cam_data.angle = math.radians(39.0)
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    def shoot(fname, three_pos, three_target):
        b_pos = Vector((three_pos[0], -three_pos[2], three_pos[1] + 0.58))
        b_tgt = Vector((three_target[0], -three_target[2], three_target[1] + 0.58))
        cam_obj.location = b_pos
        cam_obj.rotation_euler = (b_tgt - b_pos).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(preview_dir, fname)
        bpy.ops.render.render(write_still=True)

    # 1. Exact default desktop `player` view (with bottom HUD shift y≈-0.20)
    shoot("preview_moonlit_player.png", (0.0, 1.62, 5.12), (0.0, 0.16, -0.06))
    # 2. Exact `stage` panoramic view
    shoot("preview_moonlit_stage.png", (3.10, 1.58, 3.85), (0.0, 0.36, -0.20))
    # 3. Left-angle closeup of waterfall + stone lantern + sakura arch
    shoot("preview_moonlit_left.png", (-2.60, 1.65, 4.20), (-0.40, 0.85, -3.50))


if __name__ == "__main__":
    build_moonlit_sakura()
    if "--preview-dir" in sys.argv:
        idx = sys.argv.index("--preview-dir")
        if idx + 1 < len(sys.argv):
            render_inspection_previews(sys.argv[idx + 1])
