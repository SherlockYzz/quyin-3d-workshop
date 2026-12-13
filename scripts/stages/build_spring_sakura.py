"""
Museum-Grade 3D Environment Builder: Sunlit Spring Sakura Veranda (落樱阁 · 暖阳樱吹雪)
Exports: assets/stages/spring_sakura.glb

Crafted for 穹音 3D 乐器工坊 using Blender 5.2.3 LTS:
- Coordinate System: Blender Z-up -> glTF Y-up (x_gl = x_bl, y_gl = z_bl, z_gl = -y_bl)
  Mounted at (0, STAGE_Y=-0.58, 0) in Three.js; floor contact at z_bl = -0.115.
- Animated Node Contract:
  * SpringLanterns (8 painted sakura washi paper lanterns gently swaying under eaves)
- Clearance Hard Rules (audited automatically before export):
  * Central dais r < 4.80m completely clear for Z < 4.30m
  * Front +Z (Three.js) / -Y (Blender) corridor |angle_from_+Z| >= 68 deg, max_low_z_gl <= 2.30m
  * Overhead elements inside r < 4.80m strictly at Z >= 4.30m
  * STRICTLY ZERO sun disc or sun spikes!
- Camera Framing (player cam at Three.js (0,1.76,5.12)->(0,0.36,-0.06), FOV 39°):
  * 210° warm honey-cedar viewing veranda proportioned to eave Z = 2.74..3.25m so curved
    tiled eaves, carved 斗拱/雀替 brackets, sakura-lattice railings, painted washi paper
    lanterns, twin gnarled sakura blossom arch, foreground golden planters, and layered
    pastel spring hills ALL frame the piano inside default `player` AND `stage` views!

Run:
  F:/Apps/Blender/blender.exe --background --python scripts/stages/build_spring_sakura.py
  F:/Apps/Blender/blender.exe --background --python scripts/stages/build_spring_sakura.py -- --preview-dir <abs_dir>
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
ROOT_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
OUT_DIR = os.path.join(ROOT_DIR, "assets", "stages")
os.makedirs(OUT_DIR, exist_ok=True)
TEX_CACHE = os.path.join(tempfile.gettempdir(), "quyin_spring_sakura_tex")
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
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / w * (2.0 * math.pi)
    v = yy / h * (2.0 * math.pi)
    acc = np.zeros((h, w), dtype=np.float32)
    wsum = 0.0
    for f, wt in zip(freqs, weights):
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


def _dilate_rgb_into_transparent(rgba_img, iterations=8, fallback_rgb=(252, 206, 222)):
    """Bleeds opaque petal/twig RGB into alpha=0 pixels + crisp 1-bit alpha mask for WebP."""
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


def paint_spring_sakura_atlas(out_size=512):
    """Paints a 512x512 RGBA 2x2 botanical sunlit spring-sakura sprig atlas (supersampled 2x -> Lanczos)."""
    S = out_size * 2
    T = S // 2
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas, "RGBA")
    rng = np.random.default_rng(20262)

    pal_bright = dict(
        tip=(255, 246, 250, 255), mid=(255, 200, 220, 255), base=(242, 122, 164, 255),
        throat=(206, 62, 108, 255), filament=(255, 222, 228, 255), anther=(255, 220, 104, 255),
        bud=(240, 102, 146, 255), calyx=(104, 58, 50, 255),
        twig=(90, 54, 44, 255), leaf=(120, 138, 72, 255), leaf_vein=(162, 178, 100, 255),
    )
    pal_deep = dict(
        tip=(255, 210, 226, 255), mid=(246, 146, 182, 255), base=(212, 82, 128, 255),
        throat=(166, 40, 86, 255), filament=(250, 188, 206, 255), anther=(255, 206, 92, 255),
        bud=(218, 80, 126, 255), calyx=(88, 48, 42, 255),
        twig=(76, 46, 36, 255), leaf=(100, 118, 60, 255), leaf_vein=(140, 156, 86, 255),
    )

    # Cell (0,0): Full forked sunlit cherry blossom sprig
    ox, oy = 0, 0
    for pts, ws, we in [
        ([(ox+72, oy+468), (ox+155, oy+385), (ox+248, oy+285), (ox+335, oy+192), (ox+432, oy+106)], 15, 4),
        ([(ox+195, oy+340), (ox+142, oy+248), (ox+104, oy+154), (ox+82, oy+86)], 10, 3),
        ([(ox+262, oy+272), (ox+352, oy+284), (ox+428, oy+326), (ox+466, oy+364)], 9, 3),
        ([(ox+312, oy+215), (ox+272, oy+132), (ox+246, oy+66)], 8, 3),
    ]:
        _draw_tapered_twig(draw, pts, ws, we, pal_bright["twig"])
    for lx, ly, ll, la in [(178, 366, 56, -2.55), (308, 232, 50, 0.32), (138, 238, 46, -2.75)]:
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

    # Cell (1,0): Feathery lacy outer-edge spring spray
    ox, oy = T, 0
    for pts, ws, we in [
        ([(ox+66, oy+448), (ox+172, oy+364), (ox+286, oy+266), (ox+386, oy+176), (ox+462, oy+118)], 11, 3),
        ([(ox+188, oy+352), (ox+144, oy+242), (ox+118, oy+146)], 7, 2),
        ([(ox+266, oy+282), (ox+378, oy+312), (ox+446, oy+348)], 7, 2),
        ([(ox+312, oy+242), (ox+276, oy+144), (ox+262, oy+74)], 6, 2),
    ]:
        _draw_tapered_twig(draw, pts, ws, we, pal_bright["twig"])
    for lx, ly, ll, la in [(164, 378, 46, -2.5), (302, 260, 44, 0.45)]:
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

    # Cell (0,1): Graceful cascading sunlit weeping sakura curtain
    ox, oy = 0, T
    _draw_tapered_twig(draw, [(ox+96, oy+36), (ox+256, oy+18), (ox+424, oy+40)], 11, 7, pal_bright["twig"])
    strands = [
        ([(ox+140, oy+28), (ox+124, oy+138), (ox+116, oy+268), (ox+130, oy+398), (ox+146, oy+468)], 7, 2),
        ([(ox+236, oy+20), (ox+228, oy+152), (ox+218, oy+296), (ox+226, oy+424), (ox+236, oy+486)], 8, 2),
        ([(ox+324, oy+24), (ox+336, oy+146), (ox+344, oy+282), (ox+330, oy+402), (ox+318, oy+462)], 7, 2),
        ([(ox+404, oy+36), (ox+416, oy+156), (ox+406, oy+288), (ox+392, oy+378)], 6, 2),
    ]
    for pts, ws, we in strands:
        _draw_tapered_twig(draw, pts, ws, we, pal_bright["twig"])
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

    # Cell (1,1): Lush layered mid-crown blossom bouquet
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
    return _dilate_rgb_into_transparent(down, iterations=8, fallback_rgb=(252, 206, 222))


def _draw_sakura_floret_pil(draw, cx, cy, r, rot_rad, c_edge, c_mid, c_core, c_stamen):
    for layer_scale, col in ((1.0, c_edge), (0.76, c_mid), (0.36, c_core)):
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
        draw.ellipse([sx - dr, sy - dr, sx + dr, sy + dr], fill=(255, 224, 128))


def bake_spring_textures():
    imgs = {}
    rng = np.random.default_rng(1018)

    # 1. Warm Sunlit Japanese Honey-Cedar Wood (192x192)
    h, w = 192, 192
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    warp = _tileable_fbm(h, w, [2, 5, 11], [0.55, 0.30, 0.15], rng)
    grain = np.sin(xx * 0.54 + warp * 8.0) * 0.5 + 0.5
    fine = np.sin(xx * 2.1 + warp * 3.8 + rng.normal(0, 0.14, (h, w))) * 0.5 + 0.5
    plank = 1.0 - 0.22 * np.exp(-((np.mod(xx, 48.0) - 1.5) ** 2) * 0.95)
    mix = (0.56 * grain + 0.28 * fine + 0.16 * warp) * plank
    r = np.clip(126 + mix * 74, 0, 255).astype(np.uint8)
    g = np.clip(64 + mix * 50, 0, 255).astype(np.uint8)
    b = np.clip(36 + mix * 30, 0, 255).astype(np.uint8)
    imgs["cedar"] = _save_pil_and_load("ss_cedar.webp", Image.fromarray(np.stack([r, g, b], axis=-1), "RGB"))

    # 2. Warm Terracotta-Plum Japanese Glazed Roof Tiles (192x192)
    h, w = 192, 192
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    rib_phase = np.mod(xx / w * 12.0, 1.0)
    rib = np.where(rib_phase < 0.36, np.sin(rib_phase / 0.36 * math.pi), 0.22 + 0.16 * np.cos((rib_phase - 0.36) / 0.64 * math.pi))
    course = np.mod(yy / h * 8.0, 1.0)
    lap = np.where(course < 0.12, 0.48 + 0.52 * (course / 0.12), 1.0 - 0.16 * course)
    glaze = _tileable_fbm(h, w, [3, 9], [0.6, 0.4], rng)
    val = np.clip((0.32 + 0.60 * rib) * lap * (0.86 + 0.22 * glaze), 0.0, 1.0)
    r = np.clip(78 + val * 68, 0, 255).astype(np.uint8)
    g = np.clip(54 + val * 48, 0, 255).astype(np.uint8)
    b = np.clip(52 + val * 46, 0, 255).astype(np.uint8)
    imgs["roof_tile"] = _save_pil_and_load("ss_roof_tile.webp", Image.fromarray(np.stack([r, g, b], axis=-1), "RGB"))

    # 3. Sunlit Gnarled Ancient Cherry Bark (256x256)
    h, w = 256, 256
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    bn = _tileable_fbm(h, w, [3, 8, 16], [0.45, 0.35, 0.20], rng)
    furrow = np.power(np.sin(xx * 0.32 + bn * 6.2) * 0.5 + 0.5, 1.45)
    lenticel = np.power(np.sin(yy * 1.15 + bn * 2.2) * 0.5 + 0.5, 6.0) * 0.28
    moss_b = np.clip((bn - 0.68) * 3.2, 0.0, 0.45)
    vb = np.clip(0.24 + 0.58 * furrow + lenticel, 0.0, 1.0)
    r = np.clip((58 + vb * 68) * (1 - moss_b) + 74 * moss_b, 0, 255).astype(np.uint8)
    g = np.clip((38 + vb * 46) * (1 - moss_b) + 98 * moss_b, 0, 255).astype(np.uint8)
    b = np.clip((28 + vb * 34) * (1 - moss_b) + 52 * moss_b, 0, 255).astype(np.uint8)
    imgs["bark"] = _save_pil_and_load("ss_bark.webp", Image.fromarray(np.stack([r, g, b], axis=-1), "RGB"))

    # 4. Warm Sunlit Kyoto Garden Rock (192x192)
    h, w = 192, 192
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    rn = _tileable_fbm(h, w, [3, 8, 16], [0.45, 0.35, 0.20], rng)
    moss_r = np.clip((rn * 0.65 + (1.0 - yy / h) * 0.45 - 0.64) * 3.0, 0.0, 0.62)
    lum = 0.30 + rn * 0.30
    r = np.clip(lum * 158 * (1 - moss_r) + 74 * moss_r, 0, 255).astype(np.uint8)
    g = np.clip(lum * 148 * (1 - moss_r) + 102 * moss_r, 0, 255).astype(np.uint8)
    b = np.clip(lum * 144 * (1 - moss_r) + 64 * moss_r, 0, 255).astype(np.uint8)
    imgs["rock"] = _save_pil_and_load("ss_rock.webp", Image.fromarray(np.stack([r, g, b], axis=-1), "RGB"))

    # 5. TRUE AAA 512x512 RGBA Botanical Sunlit Sakura Sprig Atlas (2x2 transparent cutout!)
    imgs["sakura_atlas"] = _save_pil_and_load("ss_sakura_atlas.webp", paint_spring_sakura_atlas(512), webp_quality=62)

    # 6. Warm Glowing Washi Paper Lantern with Painted Cherry Blossoms (256x192)
    lh, lw = 192, 256
    yy, xx = np.mgrid[0:lh, 0:lw].astype(np.float32)
    v = yy / lh
    eq = 1.0 - 0.38 * ((v - 0.5) * 2.0) ** 2
    rib = 1.0 - 0.08 * np.power(np.abs(np.sin(v * math.pi * 12.0)), 6.0)
    fiber = rng.normal(0.0, 0.015, (lh, lw))
    lr = np.clip((255 * eq * rib + fiber * 30), 0, 255).astype(np.uint8)
    lg = np.clip((236 * eq * rib + fiber * 25), 0, 255).astype(np.uint8)
    lb = np.clip((196 * eq * rib + fiber * 20), 0, 255).astype(np.uint8)
    im_lan = Image.fromarray(np.stack([lr, lg, lb], axis=-1), "RGB")
    dr_l = ImageDraw.Draw(im_lan)
    twig_col = (142, 86, 68)
    for seg in range(2):
        x0 = seg * 128 + 8
        dr_l.line([(x0, 112), (x0 + 46, 94), (x0 + 92, 100), (x0 + 124, 84)], fill=twig_col, width=3)
        dr_l.line([(x0 + 46, 94), (x0 + 68, 70)], fill=twig_col, width=2)
        _draw_sakura_floret_pil(dr_l, x0 + 48, 92, 20.0, 0.3 + seg,
                                (246, 132, 168), (255, 174, 202), (222, 86, 132), (255, 214, 126))
        _draw_sakura_floret_pil(dr_l, x0 + 96, 102, 16.0, 1.4 + seg,
                                (250, 154, 186), (255, 194, 216), (232, 108, 148), (255, 220, 138))
        _draw_sakura_floret_pil(dr_l, x0 + 70, 72, 13.0, 2.2 + seg,
                                (252, 164, 194), (255, 206, 224), (236, 118, 158), (255, 224, 146))
    imgs["washi_lantern"] = _save_pil_and_load("ss_washi_lantern.webp", im_lan)

    # 7. Dreamy Painterly Pastel-Lavender & Blossom-Pink Spring Mountain Texture (256x128)
    mh, mw = 128, 256
    yy, xx = np.mgrid[0:mh, 0:mw].astype(np.float32)
    elev = 1.0 - yy / mh
    n_sl = _tileable_fbm(mh, mw, [3, 8, 16], [0.48, 0.32, 0.20], rng)
    t_mid = np.clip(elev * 2.1, 0.0, 1.0)
    t_top = np.clip((elev - 0.42) * 1.8, 0.0, 1.0)
    cr = (246 * (1 - t_mid) + 206 * t_mid) * (1 - t_top) + 194 * t_top
    cg = (196 * (1 - t_mid) + 148 * t_mid) * (1 - t_top) + 150 * t_top
    cb = (192 * (1 - t_mid) + 166 * t_mid) * (1 - t_top) + 192 * t_top
    grove_mask = np.clip((n_sl - 0.50) * 2.8, 0.0, 1.0) * np.clip(1.0 - elev * 1.3, 0.0, 1.0)
    cr = np.clip(cr * (1 - grove_mask * 0.45) + 252 * (grove_mask * 0.45) + (n_sl - 0.5) * 18, 0, 255).astype(np.uint8)
    cg = np.clip(cg * (1 - grove_mask * 0.45) + 178 * (grove_mask * 0.45) + (n_sl - 0.5) * 14, 0, 255).astype(np.uint8)
    cb = np.clip(cb * (1 - grove_mask * 0.45) + 198 * (grove_mask * 0.45) + (n_sl - 0.5) * 16, 0, 255).astype(np.uint8)
    imgs["hills"] = _save_pil_and_load("ss_hills.webp", Image.fromarray(np.stack([cr, cg, cb], axis=-1), "RGB"))

    # 8. Compact 96x96 Procedural Wood/Bark Normal Map for Warm Honey Cedar & Sakura Bark
    wh_n = _tileable_fbm(96, 96, [4, 12, 24], [0.5, 0.32, 0.18], rng)
    dx_w = (np.roll(wh_n, -1, axis=1) - np.roll(wh_n, 1, axis=1)) * 0.5
    dy_w = (np.roll(wh_n, -1, axis=0) - np.roll(wh_n, 1, axis=0)) * 0.5
    nx_w, ny_w, nz_w = -dx_w * 1.9, dy_w * 1.9, np.ones_like(wh_n)
    inv_w = 1.0 / np.sqrt(nx_w * nx_w + ny_w * ny_w + nz_w * nz_w + 1e-8)
    wn_rgb = np.stack([
        np.clip((nx_w * inv_w * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((ny_w * inv_w * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((nz_w * inv_w * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
    ], axis=-1)
    imgs["wood_nrm"] = _save_pil_and_load("ss_wood_nrm.webp", Image.fromarray(wn_rgb, "RGB"), "Non-Color", webp_quality=58)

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
             tex_img=None, emissive_tex=None, normal_img=None, normal_strength=0.42,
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
    rad = math.radians(theta_deg)
    return radius * math.sin(rad), radius * math.cos(rad)


def arc_tangent_rot_z(theta_deg):
    return -math.radians(theta_deg)


def _hash3(x, y, z, seed=0):
    n = math.sin(x * 12.9898 + y * 78.233 + z * 37.719 + seed * 19.19) * 43758.5453
    return n - math.floor(n)


class RichMeshBucket:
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

    def add_box(self, center, size, rot_euler=(0.0, 0.0, 0.0)):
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
            created.append(f)
        self._box_uv_faces(created)

    def add_cyl(self, p0, p1, r0, r1=None, sides=14, cap0=True, cap1=True,
                smooth_side=True, uv_v_scale=1.0):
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
                     segs=36, smooth_curve=True, uv_arc_scale=0.35):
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

    def add_arc_profile_sweep(self, profile_rz, th_start_deg, th_end_deg, segs=36,
                              smooth=True, uv_u_repeat=10.0, uv_v_repeat=2.2):
        m = len(profile_rz)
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

    def add_torus(self, center, major_r, minor_r, major_segs=18, minor_segs=6,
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

    def add_sculpted_rock(self, center, scale, seed=0, segs=9, rings=6, flat_top=0.35):
        c = self._to_local(center)
        sx, sy, sz = scale
        top_v = self.bm.verts.new(c + Vector((0.0, 0.0, sz * (1.0 - flat_top * 0.35))))
        bot_v = self.bm.verts.new(c + Vector((0.0, 0.0, -sz * 0.92)))
        lat_rings = []
        for ri in range(1, rings):
            phi = math.pi * ri / rings
            sp, cp = math.sin(phi), math.cos(phi)
            z_unit = cp if cp <= 0.35 else 0.35 + (cp - 0.35) * (1.0 - flat_top)
            ring = []
            for s in range(segs):
                a = 2.0 * math.pi * s / segs
                ca, sa = math.cos(a), math.sin(a)
                disp = 1.0 + 0.16 * math.sin(3.0 * a + seed * 1.7 + phi * 2.3) + 0.10 * math.cos(5.0 * a - seed * 2.1)
                flare = 1.0 + max(0.0, -cp) * 0.22
                ring.append(self.bm.verts.new(c + Vector((
                    ca * sp * sx * disp * flare,
                    sa * sp * sy * disp * flare,
                    z_unit * sz * (0.94 + 0.12 * _hash3(ca, sa, cp, seed)),
                ))))
            lat_rings.append((phi / math.pi, ring))
        for s in range(segs):
            sn = (s + 1) % segs
            f = self.bm.faces.new([top_v, lat_rings[0][1][s], lat_rings[0][1][sn]])
            f.smooth = False
            self._set_quad_uv(f, [(0.5, 0.98), (s / segs, 0.85), ((s + 1) / segs, 0.85)])
        for ri in range(len(lat_rings) - 1):
            v0, rA = lat_rings[ri]
            v1, rB = lat_rings[ri + 1]
            for s in range(segs):
                sn = (s + 1) % segs
                f = self.bm.faces.new([rA[s], rB[s], rB[sn], rA[sn]])
                f.smooth = False
                self._set_quad_uv(f, [
                    (s / segs * 2.0, 1.0 - v0), (s / segs * 2.0, 1.0 - v1),
                    ((s + 1) / segs * 2.0, 1.0 - v1), ((s + 1) / segs * 2.0, 1.0 - v0),
                ])
        for s in range(segs):
            sn = (s + 1) % segs
            f = self.bm.faces.new([bot_v, lat_rings[-1][1][sn], lat_rings[-1][1][s]])
            f.smooth = False
            self._set_quad_uv(f, [(0.5, 0.02), ((s + 1) / segs, 0.15), (s / segs, 0.15)])

    def add_ruffled_sakura_cloud(self, center, rx, ry, rz, seed=0, segs=9, rings=5):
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
                ruffle = 1.0 + 0.22 * math.sin(5.0 * a + seed * 1.9) * sp + 0.13 * math.cos(7.0 * a - phi * 3.0 + seed)
                drape = 1.0 + max(0.0, -cp) * 0.18
                ring.append(self.bm.verts.new(c + Vector((
                    math.cos(a) * sp * rx * ruffle * drape,
                    math.sin(a) * sp * ry * ruffle * drape,
                    cp * rz * (0.92 + 0.14 * math.sin(4.0 * a + seed)),
                ))))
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
        c = self._to_local(center)
        n_dir = Vector(aim_dir)
        if n_dir.length < 1e-6:
            n_dir = Vector((0.0, -1.0, 0.0))
        rot = n_dir.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4() @ Matrix.Rotation(roll, 4, "Z")
        vc = self.bm.verts.new(c)
        for k in range(5):
            a = k * (2.0 * math.pi / 5.0)
            ca, sa = math.cos(a), math.sin(a)
            tx, ty = -sa, ca
            vl = self.bm.verts.new(c + (rot @ Vector((ca * radius * 0.56 + tx * radius * 0.34,
                                                      sa * radius * 0.56 + ty * radius * 0.34, radius * 0.16))))
            vr = self.bm.verts.new(c + (rot @ Vector((ca * radius * 0.56 - tx * radius * 0.34,
                                                      sa * radius * 0.56 - ty * radius * 0.34, radius * 0.16))))
            vt = self.bm.verts.new(c + (rot @ Vector((ca * radius * 1.02, sa * radius * 1.02, radius * 0.28))))
            f = self.bm.faces.new([vc, vl, vt, vr])
            f.smooth = True
            self._set_quad_uv(f, [(0.5, 0.5), (0.25, 0.72), (0.5, 0.96), (0.75, 0.72)])

    def add_fallen_petal(self, center, radius=0.065, yaw=0.0):
        c = self._to_local(center)
        rot = Matrix.Rotation(yaw, 4, "Z")
        v0 = self.bm.verts.new(c + (rot @ Vector((-radius * 0.8, 0.0, 0.004))))
        v1 = self.bm.verts.new(c + (rot @ Vector((0.0, radius * 0.55, 0.012))))
        v2 = self.bm.verts.new(c + (rot @ Vector((radius * 0.9, 0.0, 0.016))))
        v3 = self.bm.verts.new(c + (rot @ Vector((0.0, -radius * 0.55, 0.012))))
        f = self.bm.faces.new([v0, v1, v2, v3])
        f.smooth = True
        self._set_quad_uv(f, [(0.2, 0.5), (0.5, 0.8), (0.85, 0.5), (0.5, 0.2)])

    def add_organic_mountain_ridge(self, r_center, width_r, th_start, th_end, height_fn,
                                   segs_u=44, segs_v=4, uv_u_repeat=2.0):
        """Smooth organic multi-layered rolling mountain silhouette (ZERO jagged sawtooth triangles!)."""
        grid_f, grid_b = [], []
        for iv in range(segs_v + 1):
            v = iv / segs_v  # 0=foothill base, 1=smooth ridge crest
            row_f, row_b = [], []
            for iu in range(segs_u + 1):
                u = iu / segs_u
                th = th_start + (th_end - th_start) * u
                h_peak = height_fn(u, th)
                # Smooth S-curve mountain slope profile from base to rounded summit
                slope_z = SKIRT_Z + (h_peak - SKIRT_Z) * math.sin(v * math.pi * 0.5) ** 0.92
                r_off = width_r * (1.0 - v) ** 1.15
                xf, yf = arc_xy(r_center - r_off, th)
                xb, yb = arc_xy(r_center + r_off, th)
                row_f.append(self.bm.verts.new(self._to_local((xf, yf, slope_z))))
                row_b.append(self.bm.verts.new(self._to_local((xb, yb, slope_z))))
            grid_f.append((v, row_f))
            grid_b.append((v, row_b))
        for iv in range(segs_v):
            v0, rfA = grid_f[iv]
            v1, rfB = grid_f[iv + 1]
            _, rbA = grid_b[iv]
            _, rbB = grid_b[iv + 1]
            for iu in range(segs_u):
                u0, u1 = (iu / segs_u) * uv_u_repeat, ((iu + 1) / segs_u) * uv_u_repeat
                ff = self.bm.faces.new([rfA[iu], rfA[iu + 1], rfB[iu + 1], rfB[iu]])
                ff.smooth = True
                # v=0 foothill -> bottom of image (Blender uv_v=0), v=1 summit -> top (Blender uv_v=1)
                self._set_quad_uv(ff, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)])
                fb = self.bm.faces.new([rbA[iu + 1], rbA[iu], rbB[iu], rbB[iu + 1]])
                fb.smooth = True
                self._set_quad_uv(fb, [(u1, v0), (u0, v0), (u0, v1), (u1, v1)])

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
    """AAA Game-Engine Alpha-Cutout Sunlit Sakura Foliage Builder with Spherical Outward Normals."""

    def __init__(self, name, material, origin=(0.0, 0.0, 0.0)):
        self.name = name
        self.material = material
        self.origin = Vector(origin)
        self.bm = bmesh.new()
        self.uv_layer = self.bm.loops.layers.uv.verify()
        self.vert_normals = []

    def _tile_uv_bounds(self, tile):
        col, row = tile
        eps = 0.008
        u0 = col * 0.5 + eps
        u1 = (col + 1) * 0.5 - eps
        v0 = (1 - row) * 0.5 + eps
        v1 = (2 - row) * 0.5 - eps
        return u0, u1, v0, v1

    def _compute_spherical_normal(self, wp, cluster_center, up_bias=0.38, cam_bias=0.24):
        if cluster_center is not None:
            d = wp - Vector(cluster_center)
            if d.length > 1e-4:
                d.normalize()
            else:
                d = Vector((0.0, -0.4, 0.9)).normalized()
            n = d * 0.70 + Vector((0.0, -cam_bias, up_bias))
        else:
            n = Vector((0.0, -0.45, 0.88))
        return n.normalized()

    def add_curved_card(self, center, width, height, rot_euler, tile=(0, 0), arch=0.14,
                        cluster_center=None, flip_u=False, pivot_top=False):
        c = Vector(center)
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        hw = width * 0.5
        y_bot, y_top = (-height, 0.0) if pivot_top else (-height * 0.5, height * 0.5)
        u0, u1, v0, v1 = self._tile_uv_bounds(tile)
        if flip_u:
            u0, u1 = u1, u0
        um = 0.5 * (u0 + u1)

        local_pts = [
            (-hw,  arch * width, y_bot), (0.0, -arch * 0.55 * width, y_bot), (hw,  arch * width, y_bot),
            (-hw,  arch * width, y_top), (0.0, -arch * 0.55 * width, y_top), (hw,  arch * width, y_top),
        ]
        world_pts = [c + (rot @ Vector(lp)) for lp in local_pts]
        min_r_low = min((math.hypot(wp.x, wp.y) for wp in world_pts if wp.z < 4.35), default=99.0)
        if min_r_low < 4.90:
            push_dir = Vector((c.x, c.y, 0.0))
            push_dir = push_dir.normalized() if push_dir.length > 1e-4 else Vector((0.0, 1.0, 0.0))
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
        cc = cluster_center if cluster_center is not None else (top_pt[0], top_pt[1], top_pt[2] - length * 0.35)
        for idx, dyaw in enumerate((-0.44, 0.46)):
            self.add_curved_card(
                top_pt, width * (1.0 if idx == 0 else 0.90), length * (1.0 if idx == 0 else 0.92),
                rot_euler=(sway * (1 if idx == 0 else -0.7), sway * 0.5 * (1 if idx == 0 else -1), yaw + dyaw),
                tile=(0, 1), arch=0.11, cluster_center=cc, flip_u=(idx == 1), pivot_top=True
            )

    def add_fallen_petal(self, center, radius=0.055, yaw=0.0):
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
    assert len(patched) == len(target_mat_names), f"Expected to patch {target_mat_names}, found {patched}"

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
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
        export_draco_position_quantization=12,
        export_draco_normal_quantization=10,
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
# BUILD SUNLIT SPRING SAKURA VERANDA (落樱阁 · 暖阳樱吹雪)
# ============================================================
def build_spring_sakura():
    clear_scene()
    tex = bake_spring_textures()

    m_cedar = make_mat("Mat_WarmHoneyCedar", (0.56, 0.28, 0.16), metallic=0.04, roughness=0.34,
                       coat=0.26, coat_rough=0.14, tex_img=tex["cedar"],
                       normal_img=tex["wood_nrm"], normal_strength=0.35)
    m_gold = make_mat("Mat_SpringChampagneGold", (0.92, 0.75, 0.36), metallic=0.90, roughness=0.20)
    m_tile = make_mat("Mat_SpringCeramicTile", (0.42, 0.30, 0.28), metallic=0.14, roughness=0.38,
                      coat=0.18, tex_img=tex["roof_tile"])
    m_bark = make_mat("Mat_SpringSakuraBark", (0.28, 0.18, 0.13), metallic=0.02, roughness=0.76,
                      tex_img=tex["bark"], normal_img=tex["wood_nrm"], normal_strength=0.48)
    m_rock = make_mat("Mat_SpringGardenRock", (0.44, 0.42, 0.40), metallic=0.03, roughness=0.72,
                      tex_img=tex["rock"], normal_img=tex["wood_nrm"], normal_strength=0.45)
    # Single AAA alpha-cutout sunlit botanical sakura foliage material (rich sunset blush petals, zero white clip!)
    m_sakura = make_mat("Mat_SpringSakuraFoliage", (0.98, 0.86, 0.92), metallic=0.0, roughness=0.56,
                        emission_strength=0.14, tex_img=tex["sakura_atlas"],
                        emissive_tex=tex["sakura_atlas"], alpha_clip=True, alpha_cutoff=0.38)
    m_hills = make_mat("Mat_SpringPastelHills", (0.72, 0.50, 0.64), metallic=0.0, roughness=0.78,
                       emission_strength=0.16, tex_img=tex["hills"], emissive_tex=tex["hills"])
    m_tassel = make_mat("Mat_SpringSilkTassel", (0.86, 0.22, 0.32), metallic=0.05, roughness=0.50)
    m_lantern = make_mat("Mat_SpringWashiLantern", (1.0, 0.86, 0.68), metallic=0.02, roughness=0.26,
                         emission_strength=1.45, tex_img=tex["washi_lantern"], emissive_tex=tex["washi_lantern"])

    b_ced = RichMeshBucket("SpringCedarCorridor", m_cedar, uv_scale=0.55)
    b_gld = RichMeshBucket("SpringGoldOrnaments", m_gold, uv_scale=1.0)
    b_til = RichMeshBucket("SpringRoofTile", m_tile, uv_scale=0.45)
    b_brk = RichMeshBucket("SpringSakuraTrunks", m_bark, uv_scale=0.60)
    b_rck = RichMeshBucket("SpringGardenStone", m_rock, uv_scale=0.55)
    b_fol = SakuraFoliageBucket("SpringSakuraFoliage", m_sakura)
    b_hil = RichMeshBucket("SpringPastelHills", m_hills, uv_scale=0.25)
    b_tas = RichMeshBucket("SpringSilkTassels", m_tassel, uv_scale=1.0)
    b_lan = RichMeshBucket("SpringLanterns", m_lantern, origin=(0.0, 5.4, 2.24))

    # ------------------------------------------------------------
    # 1. CURVED HONEY-CEDAR STAGE RIM + GILDED RELIEF + VERANDA DECK
    # ------------------------------------------------------------
    b_ced.add_arc_band(4.92, 5.42, SKIRT_Z, 0.14, -104, 104, segs=26)
    b_gld.add_arc_band(4.90, 4.95, 0.11, 0.152, -104, 104, segs=26)
    b_gld.add_arc_band(4.90, 4.94, -0.10, -0.06, -104, 104, segs=26)
    for th in range(-80, 81, 20):
        xg, yg = arc_xy(4.91, th)
        rz = arc_tangent_rot_z(th)
        b_gld.add_box((xg, yg, 0.025), (0.080, 0.022, 0.080), (0.0, math.radians(45), rz))

    b_ced.add_arc_band(6.32, 8.80, SKIRT_Z, 0.16, -103, 103, segs=26)
    b_ced.add_arc_band(6.78, 8.80, 0.16, 0.30, -102, 102, segs=26)
    b_gld.add_arc_band(6.29, 6.36, 0.13, 0.175, -103, 103, segs=26)
    b_gld.add_arc_band(6.75, 6.82, 0.27, 0.315, -102, 102, segs=26)

    # ------------------------------------------------------------
    # 2. 210° TRADITIONAL JAPANESE VIEWING VERANDA
    # ------------------------------------------------------------
    r_col = 7.05
    n_cols = 10
    col_thetas = [-99.0 + (198.0 * i / (n_cols - 1)) for i in range(n_cols)]

    for th in col_thetas:
        x, y = arc_xy(r_col, th)
        rz = arc_tangent_rot_z(th)
        b_gld.add_lathe([(0.19, 0.28), (0.18, 0.38), (0.155, 0.43)], (x, y, 0.0), segments=10)
        b_ced.add_cyl((x, y, 0.40), (x, y, 2.74), 0.145, 0.130, sides=10, cap0=False, cap1=False)
        b_gld.add_cyl((x, y, 0.94), (x, y, 1.03), 0.156, 0.156, sides=10, cap0=False, cap1=False)
        b_gld.add_cyl((x, y, 2.38), (x, y, 2.45), 0.144, 0.144, sides=10, cap0=False, cap1=False)
        b_ced.add_box((x, y, 2.56), (0.44, 0.30, 0.10), (0, 0, rz))
        b_ced.add_box((x, y, 2.67), (0.68, 0.42, 0.11), (0, 0, rz))
        b_gld.add_box((x, y, 2.74), (0.74, 0.45, 0.036), (0, 0, rz))

    b_ced.add_arc_band(r_col - 0.075, r_col + 0.075, 0.30, 0.38, -100, 100, segs=26)
    b_ced.add_arc_band(r_col - 0.085, r_col + 0.085, 0.90, 0.98, -100, 100, segs=26)
    b_gld.add_arc_band(r_col - 0.090, r_col - 0.075, 0.925, 0.955, -100, 100, segs=26)
    b_ced.add_arc_band(r_col - 0.075, r_col + 0.075, 2.54, 2.76, -101, 101, segs=26)
    b_gld.add_arc_band(r_col - 0.088, r_col - 0.068, 2.60, 2.66, -101, 101, segs=26)

    for i in range(n_cols - 1):
        t1, t2 = col_thetas[i], col_thetas[i + 1]
        tm = 0.5 * (t1 + t2)
        xm, ym = arc_xy(r_col, tm)
        rz = arc_tangent_rot_z(tm)
        rad_m = math.radians(tm)
        in_dir = (-math.sin(rad_m), -math.cos(rad_m), 0.0)

        b_ced.add_torus((xm, ym, 0.64), 0.20, 0.026, major_segs=10, minor_segs=4, rot_euler=(math.pi * 0.5, 0.0, rz))
        b_gld.add_torus((xm, ym, 0.64), 0.165, 0.012, major_segs=10, minor_segs=3, rot_euler=(math.pi * 0.5, 0.0, rz))
        b_gld.add_sakura_floret_3d((xm - math.sin(rad_m) * 0.02, ym - math.cos(rad_m) * 0.02, 0.64),
                                   radius=0.125, aim_dir=in_dir, roll=0.2)

        for sub in (0.18, 0.34, 0.66, 0.82):
            ths = t1 + (t2 - t1) * sub
            xs, ys = arc_xy(r_col, ths)
            b_ced.add_box((xs, ys, 0.64), (0.038, 0.048, 0.54), (0, 0, arc_tangent_rot_z(ths)))
        for sub_mid in (0.26, 0.74):
            ths = t1 + (t2 - t1) * sub_mid
            xs, ys = arc_xy(r_col, ths)
            rzs = arc_tangent_rot_z(ths)
            b_ced.add_box((xs, ys, 0.64), (0.34, 0.036, 0.032), (0, 0, rzs))
            b_gld.add_torus((xs, ys, 0.64), 0.055, 0.010, major_segs=6, minor_segs=3, rot_euler=(math.pi * 0.5, 0.0, rzs))

        b_ced.add_arc_band(r_col - 0.045, r_col + 0.045, 2.34, 2.40, t1 + 1.5, t2 - 1.5, segs=4)
        b_gld.add_torus((xm, ym, 2.46), 0.095, 0.016, major_segs=8, minor_segs=3, rot_euler=(math.pi * 0.5, 0.0, rz))
        for sub_br in (0.16, 0.84):
            thb = t1 + (t2 - t1) * sub_br
            xb, yb = arc_xy(r_col, thb)
            b_ced.add_box((xb, yb, 2.42), (0.38, 0.075, 0.14), (0, 0, arc_tangent_rot_z(thb)))
            b_gld.add_torus((xb, yb, 2.44), 0.062, 0.012, major_segs=6, minor_segs=3,
                            rot_euler=(math.pi * 0.5, 0.0, arc_tangent_rot_z(thb)))

    roof_prof = [
        (6.08, 2.84), (6.48, 2.72), (7.20, 3.04), (7.98, 3.56), (8.56, 3.96),
        (9.08, 3.46), (9.02, 3.36), (8.52, 3.80), (6.48, 2.62), (6.04, 2.76),
    ]
    b_til.add_arc_profile_sweep(roof_prof, -101.5, 101.5, segs=20, smooth=True, uv_u_repeat=12.0, uv_v_repeat=2.2)
    b_gld.add_arc_band(8.48, 8.64, 3.94, 4.08, -101.5, 101.5, segs=20)
    b_gld.add_arc_band(6.04, 6.14, 2.81, 2.88, -101.5, 101.5, segs=20)

    for k in range(-9, 10):
        th_r = k * 10.8
        b_til.add_gnarled_branch([
            (*arc_xy(6.14, th_r), 2.86),
            (*arc_xy(7.28, th_r), 3.12),
            (*arc_xy(8.55, th_r), 3.98),
        ], [0.036, 0.034, 0.034], sides=4, gnarl_amp=0.0, twist=0.0)
        b_ced.add_cyl((*arc_xy(7.05, th_r), 2.68), (*arc_xy(6.22, th_r), 2.68), 0.028, 0.024, sides=4, cap0=False, cap1=False)
        b_gld.add_cyl((*arc_xy(6.05, th_r), 2.82), (*arc_xy(6.14, th_r), 2.84), 0.042, 0.042, sides=5)

    # ------------------------------------------------------------
    # 3. EIGHT PAINTED CHERRY-BLOSSOM WASHI PAPER LANTERNS WITH SILK TASSELS (SpringLanterns)
    # ------------------------------------------------------------
    for i in range(n_cols - 1):
        if i == 4:
            continue
        tm = 0.5 * (col_thetas[i] + col_thetas[i + 1])
        xl, yl = arc_xy(6.50, tm)
        outer = abs(tm) > 45.0
        z_lan = 2.12 if outer else 2.32
        rad = 0.245 if outer else 0.205
        b_gld.add_cyl((xl, yl, z_lan + rad * 1.05), (xl, yl, 2.70), 0.011, 0.011, sides=4, cap0=False, cap1=False)
        b_gld.add_lathe([(rad * 0.54, 0.0), (rad * 0.56, 0.035), (rad * 0.42, 0.065), (0.0, 0.07)],
                        (xl, yl, z_lan + rad * 0.96), segments=8)
        b_gld.add_lathe([(0.0, -0.055), (rad * 0.40, -0.05), (rad * 0.54, -0.02), (rad * 0.52, 0.0)],
                        (xl, yl, z_lan - rad * 0.96), segments=8)
        lan_prof = []
        for s_i in range(9):
            t_v = s_i / 8.0
            phi = (t_v - 0.5) * math.pi * 0.86
            r_cur = rad * math.cos(phi) * (1.0 + 0.025 * math.sin(t_v * math.pi * 8.0))
            z_cur = rad * 1.04 * math.sin(phi)
            lan_prof.append((max(0.02, r_cur), z_cur))
        b_lan.add_lathe(lan_prof, (xl, yl, z_lan), segments=12, smooth=True, cap_ends=True, uv_u_repeat=1.0)
        b_gld.add_lathe([(0.018, 0.0), (0.034, 0.022), (0.018, 0.044)], (xl, yl, z_lan - rad * 1.08), segments=6)
        b_tas.add_lathe([
            (0.008, -0.32), (0.036, -0.26), (0.028, -0.10), (0.016, 0.0),
        ], (xl, yl, z_lan - rad * 1.06), segments=7, smooth=True)

    # ------------------------------------------------------------
    # 4. TWIN GNARLED ANCIENT SAKURA TREES + TRUE AAA SUNLIT BOTANICAL CANOPY
    # ------------------------------------------------------------
    rng_f = np.random.default_rng(202609)

    def add_spring_botanical_cluster(center, rx, ry, rz, n_cards=12):
        cx, cy, cz = center
        for ci in range(n_cards):
            if ci < max(2, n_cards // 4):
                tile = (1, 1)
                rad_scale = float(rng_f.uniform(0.12, 0.42))
                w = (rx + rz) * float(rng_f.uniform(0.64, 0.88))
            elif ci < int(n_cards * 0.65):
                tile = (0, 0)
                rad_scale = float(rng_f.uniform(0.32, 0.78))
                w = (rx + rz) * float(rng_f.uniform(0.66, 0.96))
            else:
                tile = (1, 0)
                rad_scale = float(rng_f.uniform(0.62, 1.02))
                w = (rx + rz) * float(rng_f.uniform(0.68, 0.98))
            h = w * float(rng_f.uniform(0.86, 1.06))
            ang = ci * 2.399963 + float(rng_f.uniform(-0.35, 0.35))
            elev = float(rng_f.uniform(-0.62, 0.85))
            px = cx + math.cos(ang) * rx * rad_scale
            py = cy + math.sin(ang) * ry * rad_scale
            pz = cz + elev * rz * (0.45 + 0.55 * rad_scale)
            yaw = float(rng_f.uniform(-1.35, 1.35)) if ci % 2 == 0 else float(rng_f.uniform(-2.6, 2.6))
            pitch = float(rng_f.uniform(-0.52, 0.52))
            roll = float(rng_f.uniform(-0.85, 0.85))
            b_fol.add_curved_card(
                (px, py, pz), w, h, (pitch, roll, yaw),
                tile=tile, arch=float(rng_f.uniform(0.11, 0.18)),
                cluster_center=center, flip_u=(ci % 2 == 1)
            )

    def add_airy_planter_bouquet(px, py, base_z, radius, height, seed):
        """Natural blossoming cherry branches overflowing from golden planter (ZERO pink snow-cone ball!)."""
        rng_p = np.random.default_rng(seed)
        for k in range(6):
            ang = k * (2.0 * math.pi / 6.0) + float(rng_p.uniform(-0.22, 0.22))
            r_end = radius * float(rng_p.uniform(0.62, 0.98))
            z_end = base_z + height * float(rng_p.uniform(0.68, 1.06))
            b_brk.add_gnarled_branch([
                (px, py, base_z - 0.04),
                (px + math.cos(ang) * r_end * 0.45, py + math.sin(ang) * r_end * 0.45, base_z + (z_end - base_z) * 0.52),
                (px + math.cos(ang) * r_end, py + math.sin(ang) * r_end, z_end),
            ], [0.024, 0.014, 0.007], sides=4, gnarl_amp=0.0, twist=0.0)
        cc = (px, py, base_z + height * 0.50)
        for k in range(14):
            ang = k * 2.399963 + float(rng_p.uniform(-0.2, 0.2))
            rr = radius * float(rng_p.uniform(0.16, 0.72))
            zz = base_z + height * float(rng_p.uniform(0.24, 0.96))
            tile = (1, 0) if k % 3 == 0 else ((0, 0) if k % 3 == 1 else (1, 1))
            sz = radius * float(rng_p.uniform(0.76, 1.06))
            b_fol.add_curved_card(
                (px + math.cos(ang) * rr, py + math.sin(ang) * rr, zz),
                sz, sz * 0.92,
                (float(rng_p.uniform(-0.42, 0.35)), float(rng_p.uniform(-0.55, 0.55)), ang + math.pi * 0.5),
                tile=tile, arch=0.14, cluster_center=cc, flip_u=(k % 2 == 1)
            )

    for sign in (-1, 1):
        asym = 0.12 if sign > 0 else -0.08
        trunk_pts = [
            (sign * 5.38, 4.18, SKIRT_Z),
            (sign * 5.62, 4.35, 0.85),
            (sign * 5.18, 4.55, 1.72 + asym),
            (sign * 4.48, 4.78, 2.38 + asym * 0.6),
            (sign * 3.55, 5.05, 2.86),
            (sign * 2.42, 5.25, 3.04),
            (sign * 1.25, 5.38, 2.98),
        ]
        trunk_r = [0.44, 0.36, 0.30, 0.24, 0.18, 0.125, 0.068]
        b_brk.add_gnarled_branch(trunk_pts, trunk_r, sides=9, gnarl_amp=0.13, twist=2.8 * sign)

        b_brk.add_gnarled_branch([
            (sign * 5.38, 4.18, 0.42), (sign * 4.82, 3.92, 0.22), (sign * 4.42, 3.72, 0.02),
        ], [0.17, 0.10, 0.045], sides=6, gnarl_amp=0.10, twist=1.5)

        b_brk.add_gnarled_branch([
            (sign * 4.48, 4.78, 2.38 + asym * 0.6),
            (sign * 3.85, 4.45, 3.55),
            (sign * 2.45, 4.35, 4.55),
            (sign * 0.75, 4.45, 4.88),
        ], [0.20, 0.15, 0.105, 0.055], sides=7, gnarl_amp=0.10, twist=2.0)

        b_brk.add_gnarled_branch([
            (sign * 5.18, 4.55, 1.72 + asym),
            (sign * 5.55, 5.45, 2.58),
            (sign * 4.65, 6.02, 3.12),
        ], [0.17, 0.12, 0.055], sides=6, gnarl_amp=0.10, twist=1.8)

        # Delicate dark secondary twigs fanning out of the arching boughs!
        for tpts in [
            [(sign * 4.15, 4.88, 2.58), (sign * 3.55, 4.78, 2.36), (sign * 3.05, 4.85, 2.18)],
            [(sign * 2.85, 5.18, 2.98), (sign * 2.15, 5.08, 2.74), (sign * 1.62, 5.12, 2.52)],
            [(sign * 4.88, 4.62, 2.08), (sign * 5.32, 3.92, 2.42), (sign * 5.48, 3.32, 2.56)],
        ]:
            b_brk.add_gnarled_branch(tpts, [0.052, 0.030, 0.012], sides=4, gnarl_amp=0.06, twist=1.0)

        # Airy sunlit overhead botanical canopy clusters
        side_hero = [
            ((sign * 4.95, 4.58, 2.62), 0.94, 0.72, 0.56, 12),
            ((sign * 3.88, 4.95, 2.96), 1.00, 0.74, 0.58, 13),
            ((sign * 2.68, 5.22, 3.16), 0.98, 0.72, 0.56, 13),
            ((sign * 1.48, 5.42, 3.18), 0.90, 0.68, 0.52, 11),
            ((sign * 5.65, 3.65, 2.78), 0.84, 0.68, 0.52, 11),
            ((sign * 5.42, 5.58, 2.92), 0.88, 0.70, 0.54, 10),
            # Grand upper crown arch
            ((sign * 4.45, 5.05, 4.05), 1.18, 0.88, 0.65, 11),
            ((sign * 2.95, 5.15, 4.76), 1.22, 0.88, 0.64, 11),
            ((sign * 1.18, 5.25, 5.02), 1.18, 0.86, 0.62, 10),
            ((sign * 5.25, 5.65, 3.98), 1.10, 0.86, 0.64, 10),
        ]
        for cc, rx, ry, rz, nc in side_hero:
            add_spring_botanical_cluster(cc, rx, ry, rz, n_cards=nc)

        # Graceful cascading sunlit weeping sakura curtains (垂枝樱花帘)
        weeping_side = [
            ((sign * 5.15, 4.48, 2.54), 0.84, 1.12, -sign * 0.32),
            ((sign * 4.28, 4.82, 2.84), 0.88, 1.22, -sign * 0.18),
            ((sign * 3.25, 5.12, 3.04), 0.86, 1.16,  sign * 0.10),
            ((sign * 2.18, 5.32, 3.12), 0.80, 1.02, -sign * 0.12),
            ((sign * 1.22, 5.46, 3.10), 0.72, 0.86,  sign * 0.15),
            ((sign * 5.52, 3.58, 2.68), 0.80, 1.06, -sign * 0.62),
        ]
        for tp, ww, wl, wyaw in weeping_side:
            b_fol.add_weeping_curtain_pair(tp, ww, wl, yaw=wyaw, sway=0.07)

        # Foreground Ribbed Champagne-Gold Planters + Mossy Garden Rock + AIRY Floral Bouquets!
        px, py = sign * 4.52, 3.55
        b_gld.add_lathe([
            (0.38, SKIRT_Z), (0.40, 0.08), (0.42, 0.14), (0.41, 0.34),
            (0.46, 0.40), (0.45, 0.45), (0.39, 0.45), (0.37, 0.38),
        ], (px, py, 0.0), segments=10, smooth=True)
        b_gld.add_torus((px, py, 0.22), 0.42, 0.015, major_segs=10, minor_segs=4)
        b_rck.add_sculpted_rock((px + sign * 0.48, py + 0.35, 0.30), (0.56, 0.46, 0.42), seed=80 + sign, segs=7, rings=4, flat_top=0.32)
        add_airy_planter_bouquet(px, py, base_z=0.38, radius=0.58, height=0.76, seed=600 + sign * 17)

    # Scattered fallen sunlit sakura blossoms along the curved honey-cedar veranda & rim
    rng_p = np.random.default_rng(505)
    for k in range(44):
        th_pt = float(rng_p.uniform(-88, 88))
        r_pt = float(rng_p.uniform(4.97, 5.38)) if k < 28 else float(rng_p.uniform(6.38, 6.76))
        xp, yp = arc_xy(r_pt, th_pt)
        zp = 0.145 if r_pt < 5.5 else 0.166
        b_fol.add_fallen_petal((xp, yp, zp), radius=float(rng_p.uniform(0.048, 0.076)), yaw=float(rng_p.uniform(0, 6.28)))

    # ------------------------------------------------------------
    # 5. TWO LAYERED SMOOTH PASTEL SPRING MOUNTAIN RANGES + AIRY DISTANT CHERRY GROVE
    # ------------------------------------------------------------
    def near_hill_h(u, th):
        env = math.sin(u * math.pi) ** 0.55
        valley = 1.0 - 0.28 * math.exp(-((th / 26.0) ** 2))
        waves = 1.25 + 0.38 * math.sin(u * math.pi * 4.2 + 0.5) + 0.22 * math.cos(u * math.pi * 7.5 - 0.8)
        return max(0.35, waves * env * valley)

    def far_hill_h(u, th):
        env = math.sin(u * math.pi) ** 0.50
        waves = 1.88 + 0.48 * math.sin(u * math.pi * 3.4 - 0.6) + 0.28 * math.cos(u * math.pi * 6.8 + 1.1)
        return max(0.45, waves * env)

    b_hil.add_organic_mountain_ridge(11.15, 0.85, -98, 98, near_hill_h, segs_u=32, segs_v=3, uv_u_repeat=2.2)
    b_hil.add_organic_mountain_ridge(13.05, 1.05, -97, 97, far_hill_h, segs_u=32, segs_v=3, uv_u_repeat=2.0)

    # Distant blooming spring cherry trees nestled beyond the veranda balustrade (airy botanical crowns, ZERO blobs!)
    for di, (d_th, d_r, d_z, d_rad) in enumerate([
        (-52, 9.55, 0.96, 0.82), (-32, 9.75, 1.12, 0.90), (-14, 9.95, 0.88, 0.74),
        (+16, 9.85, 0.90, 0.78), (+36, 9.65, 1.08, 0.88), (+56, 9.45, 0.98, 0.82),
    ]):
        dx, dy = arc_xy(d_r, d_th)
        b_brk.add_cyl((dx, dy, SKIRT_Z), (dx, dy, d_z), 0.12, 0.06, sides=5, cap0=False, cap1=False)
        add_spring_botanical_cluster((dx, dy, d_z + 0.25), d_rad, d_rad * 0.75, d_rad * 0.62, n_cards=6)

    # Finalize all 9 material buckets (9 draw calls; drop unused UVs on solid PBR materials!)
    for b, keep_uv in [
        (b_ced, True), (b_gld, False), (b_til, True), (b_brk, True), (b_rck, True),
        (b_hil, True), (b_tas, False), (b_lan, True),
    ]:
        b.finalize(sharp_deg=None, keep_uv=keep_uv)
    b_fol.finalize()

    out_path = os.path.join(OUT_DIR, "spring_sakura.glb")
    return audit_and_export(
        out_path,
        "Sunlit Spring Sakura Veranda (落樱阁 · 暖阳樱吹雪)",
        ["SpringLanterns"],
        alpha_mask_mats=["Mat_SpringSakuraFoliage"],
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
    scene.view_settings.exposure = 0.05

    # Warm sunlit peach-blush spring sky matching Three.js spring_sakura
    world = bpy.data.worlds.new("SpringPreviewWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.86, 0.56, 0.62, 1.0)
        bg.inputs["Strength"].default_value = 0.95

    piano_glb = os.path.join(ROOT_DIR, "assets", "grand_piano.glb")
    if os.path.exists(piano_glb):
        bpy.ops.import_scene.gltf(filepath=piano_glb)
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=2.68, depth=0.115, location=(0, 0, -0.058))
    dais_obj = bpy.context.active_object
    dais_obj.data.materials.append(make_mat("__PrevDais", (0.28, 0.14, 0.12), metallic=0.18, roughness=0.40))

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

    add_light("WarmKeySun", "SUN", (3.5, -4.4, 6.0), (42, 0, -35), (1.0, 0.92, 0.84), 2.5)
    add_light("BlossomRim", "SUN", (-4.8, 3.8, 3.9), (55, 0, 140), (1.0, 0.72, 0.84), 1.4)
    add_light("WarmFillL", "POINT", (-5.2, 4.0, 2.4), (0, 0, 0), (1.0, 0.78, 0.54), 180, 1.0)
    add_light("WarmFillR", "POINT", (+5.2, 4.0, 2.4), (0, 0, 0), (1.0, 0.72, 0.78), 180, 1.0)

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

    shoot("preview_spring_player.png", (0.0, 1.62, 5.12), (0.0, 0.16, -0.06))
    shoot("preview_spring_stage.png", (3.10, 1.58, 3.85), (0.0, 0.36, -0.20))


if __name__ == "__main__":
    build_spring_sakura()
    if "--preview-dir" in sys.argv:
        idx = sys.argv.index("--preview-dir")
        if idx + 1 < len(sys.argv):
            render_inspection_previews(sys.argv[idx + 1])
