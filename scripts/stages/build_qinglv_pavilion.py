"""
Museum-Grade 3D Environment Builder: Song-Dynasty Qinglv Pavilion (青绿亭 · 千里江山国乐亭)
Exports: assets/stages/qinglv_pavilion.glb

Craft Highlights:
  - JadeMountains (named): 3 overlapping sculpted organic rolling Song-dynasty "千里江山图"
    mountain ranges (smooth multi-frequency ridges + lateral buttress slopes, ZERO jagged
    pyramids) with custom baked painterly mineral-pigment WebP texture (azurite stone-blue
    peaks -> malachite emerald slopes with hemp-fiber brushwork -> warm ochre-gold foothills
    -> soft silk mist base) + translucent silk cloud-mist veils weaving between the ranges!
  - Carved Hanbaiyu White-Marble Terrace & Balustrades: stepped Sumeru-molded terrace,
    beveled base curb (地栿), pierced ruyi-cloud carved relief panels (寻杖栏板), sculpted
    multi-tiered lotus-bud newel posts (莲花望柱头), baked cream-veined Hanbaiyu marble WebP.
  - Vermilion-Lacquer Pavilion Architecture: fluted/ringed timber columns on carved lotus
    marble bases (柱础), multi-tier carved Dougong brackets (斗拱) & pierced Queti spandrels
    (雀替), and sweeping upturned Chinese flying eaves (飞檐翘角) with curved dark-jade glazed
    ceramic roof tiles (青绿琉璃瓦), 36 cylindrical tile ribs (筒瓦), golden Wa-dang eave
    medallions, and dragon ridge finials framed right across the top of the player camera!
  - Centered Vermilion & Gold Moon Gate (月洞门, center Y=1.60m, inner r=1.36m) flanked by
    delicate openwork Song ice-crackle (冰裂纹) & cloud-fretwork screens (花窗), opening
    directly onto the 3-layer painterly jade mountains!
  - Lush Sculpted Jade Bamboo Groves (strictly r >= 5.25m): curved segmented culms with
    raised nodal rings (竹节) and arching pointed lanceolate bamboo leaf clusters (个字竹叶).
  - PalaceLanterns (animated Empty + unified swaying children): 8 ornate carved hexagonal
    Song palace lanterns with upturned mini-eaves, baked glowing silk panels with ink-wash
    bamboo motif, and crimson-gold silk tassels hanging at Y = 2.25..2.55m cleanly in view!

Run:
  F:/Apps/Blender/blender.exe --background --python scripts/stages/build_qinglv_pavilion.py
  F:/Apps/Blender/blender.exe --background --python scripts/stages/build_qinglv_pavilion.py -- --render <dir>
"""

import math
import os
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

FLOOR_Z = -0.115
SKIRT_Z = -0.165


# ============================================================
# COORDINATE & NOISE HELPERS
# ============================================================
def clear_scene():
    """Safely clear scene data without read_factory_settings() so live Blender MCP stays intact."""
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for col in (bpy.data.meshes, bpy.data.materials, bpy.data.images,
                bpy.data.cameras, bpy.data.lights, bpy.data.curves):
        for item in list(col):
            if item.users == 0:
                col.remove(item)
    if hasattr(bpy.context.scene, "blendermcp_use_polyhaven"):
        bpy.context.scene.blendermcp_use_polyhaven = True


def arc_xy(radius, theta_deg):
    """theta = 0 -> (0, +R) behind stage (-Z in glTF); theta = +90 -> (+R, 0) stage right."""
    rad = math.radians(theta_deg)
    return radius * math.sin(rad), radius * math.cos(rad)


def arc_tangent_rot_z(theta_deg):
    """Z-rotation so local +X follows arc tangent and local -Y faces stage center."""
    return -math.radians(theta_deg)


def _fbm_2d(h, w, octaves=4, base_freq_x=4.0, base_freq_y=None, seed=42, tile_x=True, tile_y=False):
    if base_freq_y is None:
        base_freq_y = base_freq_x * (h / max(1, w))
    rng = np.random.default_rng(seed)
    out = np.zeros((h, w), dtype=np.float32)
    amp = 0.5
    norm = 0.0
    for oct_i in range(octaves):
        fx = max(2, int(round(base_freq_x * (2 ** oct_i))))
        fy = max(2, int(round(base_freq_y * (2 ** oct_i))))
        grid = rng.random((fy + 1, fx + 1), dtype=np.float32)
        if tile_x:
            grid[:, -1] = grid[:, 0]
        if tile_y:
            grid[-1, :] = grid[0, :]
        xs = np.linspace(0.0, fx, w, endpoint=False, dtype=np.float32)
        ys = np.linspace(0.0, fy, h, endpoint=False, dtype=np.float32)
        x0 = np.floor(xs).astype(np.int32)
        y0 = np.floor(ys).astype(np.int32)
        xf = xs - x0
        yf = ys - y0
        xf = xf * xf * (3.0 - 2.0 * xf)
        yf = yf * yf * (3.0 - 2.0 * yf)
        v00 = grid[y0[:, None], x0[None, :]]
        v10 = grid[y0[:, None], x0[None, :] + 1]
        v01 = grid[y0[:, None] + 1, x0[None, :]]
        v11 = grid[y0[:, None] + 1, x0[None, :] + 1]
        val = (v00 * (1.0 - xf[None, :]) + v10 * xf[None, :]) * (1.0 - yf[:, None]) + \
              (v01 * (1.0 - xf[None, :]) + v11 * xf[None, :]) * yf[:, None]
        out += amp * val
        norm += amp
        amp *= 0.5
    return out / max(norm, 1e-6)


# ============================================================
# PROCEDURAL PAINTERLY & ARCHITECTURAL PBR TEXTURES
# ============================================================
def _save_and_load_img(tmp_dir, filename, arr_uint8, colorspace="sRGB", max_dim=None, webp_quality=66):
    base = os.path.splitext(filename)[0]
    path = os.path.join(tmp_dir, base + ".webp")
    mode = "RGBA" if arr_uint8.shape[2] == 4 else "RGB"
    pil_img = Image.fromarray(arr_uint8, mode=mode)
    if max_dim is not None and max(pil_img.size) > max_dim:
        sc = max_dim / float(max(pil_img.size))
        pil_img = pil_img.resize((max(32, int(pil_img.size[0] * sc)), max(32, int(pil_img.size[1] * sc))), Image.LANCZOS)
    pil_img.save(path, format="WEBP", quality=webp_quality, method=6)
    img = bpy.data.images.load(path, check_existing=False)
    img.name = base
    img.colorspace_settings.name = colorspace
    img.pack()
    return img


def generate_qinglv_textures(tmp_dir):
    imgs = {}

    # 1. Painterly Song-Dynasty "千里江山图" Mineral-Pigment Mountain Texture (512x512 sRGB)
    #    v=0 (base silk mist) -> warm gold-ochre foothills -> malachite emerald slopes
    #    (with vertical 披麻皴 hemp-fiber brushwork!) -> deep azurite stone-blue peaks -> subtle gold ridge line
    h, w = 512, 512
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / (w - 1.0)
    v = 1.0 - yy / (h - 1.0)  # v=0 at bottom, v=1 at peak crest

    # Broad painterly strata warp + vertical hemp-fiber brushwork (披麻皴: high freq X, low freq Y)
    n_broad = _fbm_2d(h, w, octaves=4, base_freq_x=4.0, base_freq_y=4.0, seed=11, tile_x=True)
    n_cun = _fbm_2d(h, w, octaves=4, base_freq_x=22.0, base_freq_y=4.5, seed=22, tile_x=True)
    n_fine = _fbm_2d(h, w, octaves=3, base_freq_x=44.0, base_freq_y=12.0, seed=33, tile_x=True)

    # Gently undulating elevation bands so pigment layers flow like hand-applied mineral washes
    vw = np.clip(v + (n_broad - 0.5) * 0.16 + (n_cun - 0.5) * 0.055, 0.0, 1.0)

    def smoothstep(edge0, edge1, x):
        t = np.clip((x - edge0) / max(edge1 - edge0, 1e-5), 0.0, 1.0)
        return t * t * (3.0 - 2.0 * t)

    # Mineral pigment palette stops (RGB 0..255)
    c_mist = np.array([204.0, 218.0, 206.0], dtype=np.float32)       # 烟岚绢白
    c_ochre = np.array([176.0, 142.0, 86.0], dtype=np.float32)       # 赭石暖金
    c_jade_lt = np.array([62.0, 158.0, 122.0], dtype=np.float32)     # 头绿/二绿石绿
    c_jade_dk = np.array([22.0, 102.0, 92.0], dtype=np.float32)      # 深石绿
    c_azurite = np.array([20.0, 74.0, 126.0], dtype=np.float32)      # 石青峰峦
    c_azur_dk = np.array([14.0, 48.0, 96.0], dtype=np.float32)       # 浓石青顶
    c_gold_ink = np.array([224.0, 192.0, 118.0], dtype=np.float32)   # 泥金钩勒

    col = np.zeros((h, w, 3), dtype=np.float32)
    col[:] = c_mist
    t_ochre = smoothstep(0.06, 0.24, vw)[:, :, None]
    col = col * (1.0 - t_ochre) + c_ochre * t_ochre

    t_jade1 = smoothstep(0.26, 0.48, vw)[:, :, None]
    col = col * (1.0 - t_jade1) + c_jade_lt * t_jade1

    t_jade2 = smoothstep(0.46, 0.72, vw)[:, :, None]
    col = col * (1.0 - t_jade2) + c_jade_dk * t_jade2

    t_azur = smoothstep(0.66, 0.88, vw)[:, :, None]
    col = col * (1.0 - t_azur) + c_azurite * t_azur

    t_azur_top = smoothstep(0.84, 0.96, vw)[:, :, None]
    col = col * (1.0 - t_azur_top) + c_azur_dk * t_azur_top

    # Apply subtle 披麻皴 (hemp-fiber brushstroke shading) across mid & upper mountain body
    cun_mask = smoothstep(0.16, 0.34, v) * (1.0 - 0.35 * smoothstep(0.92, 1.0, v))
    brush = 0.84 + 0.30 * n_cun + 0.12 * (n_fine - 0.5)
    col *= (1.0 - cun_mask * 0.45 + cun_mask * 0.45 * brush)[:, :, None]

    # Delicate hand-brushed antique gold-ink crest highlight right near the mountain ridge top
    gold_crest = smoothstep(0.91, 0.985, v) * np.clip(0.55 + 0.65 * n_cun, 0.25, 1.0)
    col = col * (1.0 - gold_crest[:, :, None] * 0.72) + c_gold_ink * (gold_crest[:, :, None] * 0.72)

    # Extra soft silk haze wash hugging very bottom (v < 0.15)
    base_haze = (1.0 - smoothstep(0.0, 0.17, v))[:, :, None]
    col = col * (1.0 - base_haze * 0.75) + c_mist * (base_haze * 0.75)

    imgs["mountains"] = _save_and_load_img(tmp_dir, "tex_qianli_mountains.png", np.clip(col, 0, 255).astype(np.uint8), "sRGB", max_dim=256, webp_quality=66)

    # 2. Cream-Veined Hanbaiyu White Marble (512x512 sRGB)
    mh, mw = 512, 512
    my, mx = np.mgrid[0:mh, 0:mw].astype(np.float32)
    mu, mv = mx / mw, my / mh
    mn1 = _fbm_2d(mh, mw, octaves=5, base_freq_x=4.0, base_freq_y=4.0, seed=105, tile_x=True, tile_y=True)
    mn2 = _fbm_2d(mh, mw, octaves=4, base_freq_x=10.0, base_freq_y=10.0, seed=106, tile_x=True, tile_y=True)
    vwarp = (mu * 2.5 + mv * 1.8) * math.pi * 2.0 + (mn1 - 0.5) * 6.0 + (mn2 - 0.5) * 2.0
    vein1 = np.power(np.clip(1.0 - np.abs(np.sin(vwarp)), 0.0, 1.0), 10.0)
    vwarp2 = (mu * 1.5 - mv * 3.0 + 0.4) * math.pi * 2.0 + (mn1 - 0.5) * 5.2
    vein2 = np.power(np.clip(1.0 - np.abs(np.sin(vwarp2)), 0.0, 1.0), 18.0)
    # Warm alabaster-ivory stone base with delicate celadon-grey & warm cream veins
    mr = 232.0 - mn1 * 14.0 - vein1 * 26.0 - vein2 * 16.0 + (mn2 - 0.5) * 8.0
    mg = 229.0 - mn1 * 13.0 - vein1 * 22.0 - vein2 * 15.0 + (mn2 - 0.5) * 8.0
    mb = 218.0 - mn1 * 12.0 - vein1 * 18.0 - vein2 * 12.0 + (mn2 - 0.5) * 8.0
    imgs["hanbaiyu"] = _save_and_load_img(
        tmp_dir, "tex_hanbaiyu_marble.png",
        np.clip(np.stack([mr, mg, mb], axis=-1), 0, 255).astype(np.uint8), "sRGB", max_dim=192, webp_quality=64,
    )

    # 3. Song Imperial Vermilion-Cinnabar Lacquer Wood (512x512 sRGB)
    vh, vw_i = 512, 512
    vy, vx = np.mgrid[0:vh, 0:vw_i].astype(np.float32)
    vn1 = _fbm_2d(vh, vw_i, octaves=4, base_freq_x=18.0, base_freq_y=3.0, seed=205, tile_x=True, tile_y=True)
    vn2 = _fbm_2d(vh, vw_i, octaves=3, base_freq_x=6.0, base_freq_y=6.0, seed=206, tile_x=True, tile_y=True)
    wood_g = 0.5 + 0.5 * np.sin(vx * 0.24 + vn1 * 5.5)
    vr = 138.0 + wood_g * 28.0 + (vn2 - 0.5) * 18.0
    vg = 24.0 + wood_g * 12.0 + (vn2 - 0.5) * 6.0
    vb = 18.0 + wood_g * 8.0 + (vn2 - 0.5) * 5.0
    imgs["vermilion"] = _save_and_load_img(
        tmp_dir, "tex_vermilion_lacquer.png",
        np.clip(np.stack([vr, vg, vb], axis=-1), 0, 255).astype(np.uint8), "sRGB", max_dim=160, webp_quality=64,
    )

    # 4. Dark-Jade Glazed Ceramic Roof Tiles (512x512 sRGB — 青绿琉璃瓦)
    th, tw = 512, 512
    ty, tx = np.mgrid[0:th, 0:tw].astype(np.float32)
    tu, tv = tx / tw, ty / th
    # Repeating cylindrical tile flutes along U (16 tile rows across patch) + overlapping horizontal courses along V
    flute = np.abs(np.sin(tu * 16.0 * math.pi)) ** 0.65
    course = (tv * 10.0) % 1.0
    seam = np.exp(-((course - 0.04) / 0.03) ** 2)
    tn = _fbm_2d(th, tw, octaves=3, base_freq_x=6.0, base_freq_y=6.0, seed=305, tile_x=True, tile_y=True)
    tr = 14.0 + flute * 18.0 + tn * 10.0 - seam * 10.0
    tg = 46.0 + flute * 44.0 + tn * 18.0 - seam * 22.0
    tb = 54.0 + flute * 42.0 + tn * 16.0 - seam * 22.0
    imgs["tile"] = _save_and_load_img(
        tmp_dir, "tex_jade_glazed_tile.png",
        np.clip(np.stack([tr, tg, tb], axis=-1), 0, 255).astype(np.uint8), "sRGB", max_dim=192, webp_quality=64,
    )
    tile_h = np.clip(flute[::4, ::4] * 0.85 - seam[::4, ::4] * 0.45 + 0.15, 0.0, 1.0)
    dx_t = (np.roll(tile_h, -1, axis=1) - np.roll(tile_h, 1, axis=1)) * 0.5
    dy_t = (np.roll(tile_h, -1, axis=0) - np.roll(tile_h, 1, axis=0)) * 0.5
    nx_t, ny_t, nz_t = -dx_t * 2.0, dy_t * 2.0, np.ones_like(tile_h)
    inv_t = 1.0 / np.sqrt(nx_t * nx_t + ny_t * ny_t + nz_t * nz_t + 1e-8)
    tile_nrm = np.stack([
        np.clip((nx_t * inv_t * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((ny_t * inv_t * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((nz_t * inv_t * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
    ], axis=-1)
    imgs["tile_nrm"] = _save_and_load_img(tmp_dir, "tex_jade_tile_nrm.png", tile_nrm, "Non-Color", max_dim=128, webp_quality=60)

    # 5. Sculpted Jade Bamboo Culm & Leaf Gradient (256x256 sRGB)
    bh, bw = 256, 256
    by, bx = np.mgrid[0:bh, 0:bw].astype(np.float32)
    bv = 1.0 - by / (bh - 1.0)
    bfib = 0.5 + 0.5 * np.sin(bx * 0.55 + _fbm_2d(bh, bw, 3, 8.0, 4.0, seed=405, tile_x=True) * 4.0)
    br = 22.0 + bv * 76.0 + bfib * 14.0
    bg = 86.0 + bv * 98.0 + bfib * 22.0
    bb = 54.0 + bv * 62.0 + bfib * 12.0
    imgs["bamboo"] = _save_and_load_img(
        tmp_dir, "tex_jade_bamboo.png",
        np.clip(np.stack([br, bg, bb], axis=-1), 0, 255).astype(np.uint8), "sRGB", max_dim=128, webp_quality=62,
    )

    # 6. Ornate Glowing Song Palace Lantern Silk with Ink-Wash Bamboo Silhouette (512x512 sRGB)
    lh, lw = 512, 512
    ly, lx = np.mgrid[0:lh, 0:lw].astype(np.float32)
    lu = lx / (lw - 1.0)
    lv = 1.0 - ly / (lh - 1.0)
    # Warm glowing silk candle gradient: luminous cream-gold core -> rich honey-amber top & bottom
    center_glow = np.exp(-((lv - 0.5) / 0.36) ** 2)
    silk_weave = 0.96 + 0.04 * np.sin(lx * 1.4) * np.sin(ly * 1.4)
    lr = (232.0 + 23.0 * center_glow) * silk_weave
    lg = (138.0 + 88.0 * center_glow) * silk_weave
    lb = (44.0 + 96.0 * center_glow) * silk_weave
    lan_pil = Image.fromarray(np.clip(np.stack([lr, lg, lb], axis=-1), 0, 255).astype(np.uint8), mode="RGB")
    draw = ImageDraw.Draw(lan_pil, "RGBA")
    # Delicate crimson-gold top & bottom decorative brocade border bands
    draw.rectangle([0, 0, lw, 38], fill=(158, 42, 26, 215))
    draw.rectangle([0, lh - 38, lw, lh], fill=(158, 42, 26, 215))
    draw.rectangle([0, 38, lw, 46], fill=(228, 182, 86, 230))
    draw.rectangle([0, lh - 46, lw, lh - 38], fill=(228, 182, 86, 230))
    # Subtle Song ink-wash bamboo stalks & graceful arching leaves across all 6 faces (repeats seamlessly!)
    ink_soft = (72, 46, 28, 128)
    ink_mid = (58, 36, 22, 152)
    for sx_base in (52, 138, 226, 312, 398, 468):
        lean = 14 if (sx_base % 3 == 0) else -12
        # Segmented delicate ink bamboo culm
        for seg in range(4):
            y0 = lh - 52 - seg * 96
            y1 = y0 - 88
            x0 = sx_base + lean * seg * 0.28
            x1 = sx_base + lean * (seg + 1) * 0.28
            draw.line([(x0, y0), (x1, y1)], fill=ink_mid, width=4)
            draw.line([(x1 - 5, y1), (x1 + 5, y1)], fill=ink_mid, width=3)
            # Graceful painted ink bamboo leaf sprays (个字叶)
            if seg >= 1:
                for dir_l in (-1, 1):
                    for l_i, (dx, dy) in enumerate([(26, -10), (38, 6), (22, 22)]):
                        px0, py0 = x1, y1 + 4
                        px1 = x1 + dir_l * dx * (0.9 + 0.15 * l_i)
                        py1 = y1 + dy
                        draw.polygon([
                            (px0, py0),
                            (0.5 * (px0 + px1) - dir_l * 3, 0.5 * (py0 + py1) - 5),
                            (px1, py1),
                            (0.5 * (px0 + px1) + dir_l * 2, 0.5 * (py0 + py1) + 3),
                        ], fill=ink_soft)
    lan_pil = lan_pil.filter(ImageFilter.GaussianBlur(radius=0.8))
    imgs["lantern_silk"] = _save_and_load_img(tmp_dir, "tex_palace_lantern_silk.png", np.array(lan_pil, dtype=np.uint8), "sRGB", max_dim=192, webp_quality=64)

    # 7. Song-Dynasty Translucent Silk Cloud Mist Veil (512x128 RGBA)
    sh, sw = 128, 512
    sy, sx = np.mgrid[0:sh, 0:sw].astype(np.float32)
    su = sx / (sw - 1.0)
    sv = 1.0 - sy / (sh - 1.0)
    sn1 = _fbm_2d(sh, sw, octaves=4, base_freq_x=5.0, base_freq_y=2.5, seed=505, tile_x=True)
    sn2 = _fbm_2d(sh, sw, octaves=3, base_freq_x=11.0, base_freq_y=4.0, seed=506, tile_x=True)
    cloud = np.clip((sn1 * 0.72 + sn2 * 0.28 - 0.25) * 2.0, 0.0, 1.0)
    v_env = np.clip(np.sin(np.clip(sv, 0.0, 1.0) * math.pi), 0.0, 1.0) ** 1.4
    h_env = np.clip(su / 0.09, 0.0, 1.0) * np.clip((1.0 - su) / 0.09, 0.0, 1.0)
    alpha = np.clip(cloud * v_env * h_env * 0.40, 0.0, 0.45)
    sr = np.clip(188.0 + sn2 * 36.0, 0, 255).astype(np.uint8)
    sg = np.clip(218.0 + sn2 * 26.0, 0, 255).astype(np.uint8)
    sb = np.clip(206.0 + sn2 * 28.0, 0, 255).astype(np.uint8)
    sa = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    mist_pil = Image.fromarray(np.stack([sr, sg, sb, sa], axis=-1), mode="RGBA").filter(ImageFilter.GaussianBlur(radius=2.0))
    imgs["mist"] = _save_and_load_img(tmp_dir, "tex_qinglv_mist.png", np.array(mist_pil, dtype=np.uint8), "sRGB", max_dim=224, webp_quality=62)

    return imgs


# ============================================================
# MATERIAL BUILDER
# ============================================================
def make_pbr_mat(name, base_color=(1, 1, 1), metallic=0.0, roughness=0.45, coat=0.0, coat_rough=0.1,
                 tex_color=None, tex_emit=None, tex_normal=None, normal_strength=0.42,
                 emission=None, emission_strength=0.0, alpha_blend=False, double_sided=False):
    mat = bpy.data.materials.new(name=name)
    mat.diffuse_color = (*base_color, 1.0)
    mat.use_backface_culling = not double_sided
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
    if coat > 0.0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_rough

    if tex_color is not None:
        t_col = nt.nodes.new("ShaderNodeTexImage")
        t_col.image = tex_color
        nt.links.new(t_col.outputs["Color"], bsdf.inputs["Base Color"])
        if alpha_blend:
            nt.links.new(t_col.outputs["Alpha"], bsdf.inputs["Alpha"])

    if tex_normal is not None:
        n_tex = nt.nodes.new("ShaderNodeTexImage")
        n_tex.image = tex_normal
        n_map = nt.nodes.new("ShaderNodeNormalMap")
        n_map.inputs["Strength"].default_value = normal_strength
        nt.links.new(n_tex.outputs["Color"], n_map.inputs["Color"])
        nt.links.new(n_map.outputs["Normal"], bsdf.inputs["Normal"])

    if tex_emit is not None and emission_strength > 0.0:
        t_em = nt.nodes.new("ShaderNodeTexImage")
        t_em.image = tex_emit
        nt.links.new(t_em.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    elif emission is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength

    if alpha_blend and hasattr(mat, "blend_method"):
        mat.blend_method = "BLEND"
    return mat


# ============================================================
# UV-AWARE ARCHITECTURAL BMESH BUCKET
# ============================================================
class ArchBucket:
    def __init__(self, name, material, origin=(0.0, 0.0, 0.0), parent=None):
        self.name = name
        self.material = material
        self.origin = Vector(origin)
        self.parent = parent
        self.bm = bmesh.new()
        self.uv_layer = self.bm.loops.layers.uv.new("UVMap")

    def _loc(self, pt):
        return Vector(pt) - self.origin

    def _box_uv_face(self, face, uv_scale=0.45):
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for lp in face.loops:
            co = lp.vert.co + self.origin
            if az >= ax and az >= ay:
                u, v = co.x * uv_scale, co.y * uv_scale
            elif ax >= ay and ax >= az:
                u, v = co.y * uv_scale, co.z * uv_scale
            else:
                u, v = co.x * uv_scale, co.z * uv_scale
            lp[self.uv_layer].uv = (u, v)

    def add_quad_uv(self, v0, v1, v2, v3, uv0, uv1, uv2, uv3, smooth=True):
        f = self.bm.faces.new([v0, v1, v2, v3])
        f.smooth = smooth
        for lp, uv in zip(f.loops, (uv0, uv1, uv2, uv3)):
            lp[self.uv_layer].uv = uv
        return f

    def add_tri_uv(self, v0, v1, v2, uv0, uv1, uv2, smooth=True):
        f = self.bm.faces.new([v0, v1, v2])
        f.smooth = smooth
        for lp, uv in zip(f.loops, (uv0, uv1, uv2)):
            lp[self.uv_layer].uv = uv
        return f

    def add_box(self, center, size, rot_euler=(0.0, 0.0, 0.0), uv_scale=0.55):
        sx, sy, sz = size
        hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._loc(center)) @ rot
        corners = [
            (-hx, -hy, -hz), (hx, -hy, -hz), (hx, hy, -hz), (-hx, hy, -hz),
            (-hx, -hy,  hz), (hx, -hy,  hz), (hx, hy,  hz), (-hx, hy,  hz),
        ]
        vs = [self.bm.verts.new(mat @ Vector(c)) for c in corners]
        for q in [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (2, 3, 7, 6), (1, 2, 6, 5), (3, 0, 4, 7)]:
            f = self.bm.faces.new([vs[i] for i in q])
            f.smooth = False
            f.normal_update()
            self._box_uv_face(f, uv_scale)

    def add_cyl(self, p0, p1, r0, r1=None, sides=16, cap0=True, cap1=True, smooth=True,
                flute_amp=0.0, flute_count=0, u_tiles=1.0, v_tiles=1.0):
        if r1 is None:
            r1 = r0
        v0 = self._loc(p0)
        v1 = self._loc(p1)
        axis = v1 - v0
        length = axis.length
        if length < 1e-6:
            return
        rot = axis.normalized().to_track_quat("Z", "X").to_matrix().to_4x4()
        ring0, ring1 = [], []
        for s in range(sides):
            a = 2.0 * math.pi * s / sides
            fl = 1.0 - flute_amp * (0.5 - 0.5 * math.cos(flute_count * a)) if (flute_amp > 0 and flute_count > 0) else 1.0
            ca, sa = math.cos(a) * fl, math.sin(a) * fl
            ring0.append(self.bm.verts.new(v0 + (rot @ Vector((ca * r0, sa * r0, 0.0)))))
            ring1.append(self.bm.verts.new(v0 + (rot @ Vector((ca * r1, sa * r1, length)))))
        for s in range(sides):
            sn = (s + 1) % sides
            u0 = (s / sides) * u_tiles
            u1 = ((s + 1) / sides) * u_tiles
            self.add_quad_uv(ring0[s], ring0[sn], ring1[sn], ring1[s],
                             (u0, 0.0), (u1, 0.0), (u1, v_tiles), (u0, v_tiles), smooth=smooth)
        if cap0 and r0 > 1e-5:
            f0 = self.bm.faces.new(list(reversed(ring0)))
            f0.smooth = False
            self._box_uv_face(f0, 0.6)
        if cap1 and r1 > 1e-5:
            f1 = self.bm.faces.new(ring1)
            f1.smooth = False
            self._box_uv_face(f1, 0.6)

    def add_lathe(self, profile_rz, base_pos, segments=16, rot_euler=(0.0, 0.0, 0.0),
                  smooth=True, cap_ends=True, v_map=None):
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._loc(base_pos)) @ rot
        rings = []
        for r, z in profile_rz:
            if r < 1e-5:
                rings.append([self.bm.verts.new(mat @ Vector((0.0, 0.0, z)))])
            else:
                ring = []
                for s in range(segments):
                    a = 2.0 * math.pi * s / segments
                    ring.append(self.bm.verts.new(mat @ Vector((math.cos(a) * r, math.sin(a) * r, z))))
                rings.append(ring)
        n_prof = len(rings)
        for i in range(n_prof - 1):
            rA, rB = rings[i], rings[i + 1]
            vA = v_map[i] if v_map is not None else (i / max(1, n_prof - 1))
            vB = v_map[i + 1] if v_map is not None else ((i + 1) / max(1, n_prof - 1))
            if len(rA) == 1 and len(rB) == 1:
                continue
            elif len(rA) == 1:
                for s in range(segments):
                    sn = (s + 1) % segments
                    self.add_tri_uv(rA[0], rB[s], rB[sn], (0.5, vA), (s / segments, vB), ((s + 1) / segments, vB), smooth=smooth)
            elif len(rB) == 1:
                for s in range(segments):
                    sn = (s + 1) % segments
                    self.add_tri_uv(rA[s], rA[sn], rB[0], (s / segments, vA), ((s + 1) / segments, vA), (0.5, vB), smooth=smooth)
            else:
                for s in range(segments):
                    sn = (s + 1) % segments
                    self.add_quad_uv(rA[s], rA[sn], rB[sn], rB[s],
                                     (s / segments, vA), ((s + 1) / segments, vA), ((s + 1) / segments, vB), (s / segments, vB), smooth=smooth)
        if cap_ends:
            if len(rings[0]) > 2:
                f = self.bm.faces.new(list(reversed(rings[0])))
                f.smooth = False
                self._box_uv_face(f, 0.6)
            if len(rings[-1]) > 2:
                f = self.bm.faces.new(rings[-1])
                f.smooth = False
                self._box_uv_face(f, 0.6)

    def add_torus(self, center, major_r, minor_r, major_segs=28, minor_segs=8,
                  rot_euler=(0.0, 0.0, 0.0), start_rad=0.0, end_rad=2.0 * math.pi, smooth=True):
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._loc(center)) @ rot
        closed = abs((end_rad - start_rad) - 2.0 * math.pi) < 1e-4
        rings = []
        steps = major_segs if closed else major_segs + 1
        for i in range(steps):
            u = start_rad + (end_rad - start_rad) * (i / major_segs)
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
            rB = rings[(i + 1) % len(rings)]
            u0, u1 = i / major_segs * 3.0, (i + 1) / major_segs * 3.0
            for j in range(minor_segs):
                jn = (j + 1) % minor_segs
                self.add_quad_uv(rA[j], rB[j], rB[jn], rA[jn],
                                 (u0, j / minor_segs), (u1, j / minor_segs), (u1, (j + 1) / minor_segs), (u0, (j + 1) / minor_segs), smooth=smooth)

    def add_arc_band(self, r_in, r_out, z_bot, z_top, th_start_deg, th_end_deg, segs=32, smooth_curve=True, u_tiles=6.0):
        rings = []
        for i in range(segs + 1):
            t = i / segs
            th = th_start_deg + (th_end_deg - th_start_deg) * t
            xi, yi = arc_xy(r_in, th)
            xo, yo = arc_xy(r_out, th)
            rings.append([
                self.bm.verts.new(self._loc((xi, yi, z_bot))),
                self.bm.verts.new(self._loc((xo, yo, z_bot))),
                self.bm.verts.new(self._loc((xo, yo, z_top))),
                self.bm.verts.new(self._loc((xi, yi, z_top))),
            ])
        for i in range(segs):
            a, b = rings[i], rings[i + 1]
            u0, u1 = (i / segs) * u_tiles, ((i + 1) / segs) * u_tiles
            self.add_quad_uv(a[0], a[3], b[3], b[0], (u0, 0), (u0, 1), (u1, 1), (u1, 0), smooth=smooth_curve)
            self.add_quad_uv(a[1], b[1], b[2], a[2], (u0, 0), (u1, 0), (u1, 1), (u0, 1), smooth=smooth_curve)
            self.add_quad_uv(a[0], b[0], b[1], a[1], (u0, 0), (u1, 0), (u1, 1), (u0, 1), smooth=False)
            self.add_quad_uv(a[3], a[2], b[2], b[3], (u0, 0), (u0, 1), (u1, 1), (u1, 0), smooth=False)
        for cap in ([rings[0][0], rings[0][1], rings[0][2], rings[0][3]],
                    [rings[-1][0], rings[-1][3], rings[-1][2], rings[-1][1]]):
            fc = self.bm.faces.new(cap)
            fc.smooth = False
            self._box_uv_face(fc, 0.6)

    def add_arc_profile_sweep(self, profile_fn, th_start_deg, th_end_deg, segs=44, u_tiles=8.0, smooth=True):
        """Sweeps a dynamic (r, z, v_uv) closed profile(th_deg) along the arc — supports sweeping upturned flying eaves!"""
        rings = []
        v_uvs = []
        for i in range(segs + 1):
            t = i / segs
            th = th_start_deg + (th_end_deg - th_start_deg) * t
            prof = profile_fn(th)
            if i == 0:
                v_uvs = [p[2] for p in prof]
            ring = []
            for r, z, _ in prof:
                x, y = arc_xy(r, th)
                ring.append(self.bm.verts.new(self._loc((x, y, z))))
            rings.append(ring)
        m = len(rings[0])
        for i in range(segs):
            rA, rB = rings[i], rings[i + 1]
            u0, u1 = (i / segs) * u_tiles, ((i + 1) / segs) * u_tiles
            for j in range(m):
                jn = (j + 1) % m
                self.add_quad_uv(rA[j], rA[jn], rB[jn], rB[j],
                                 (u0, v_uvs[j]), (u0, v_uvs[jn]), (u1, v_uvs[jn]), (u1, v_uvs[j]), smooth=smooth)
        f0 = self.bm.faces.new(list(reversed(rings[0])))
        f1 = self.bm.faces.new(rings[-1])
        f0.smooth = False
        f1.smooth = False
        self._box_uv_face(f0, 0.5)
        self._box_uv_face(f1, 0.5)

    def add_tapered_tube(self, pts, radii, sides=8, smooth=True, cap_ends=True):
        n = len(pts)
        if n < 2:
            return
        lpts = [self._loc(p) for p in pts]
        rings = []
        prev_n = None
        for i, (p, rad) in enumerate(zip(lpts, radii)):
            if i == 0:
                t = (lpts[1] - lpts[0]).normalized()
            elif i == n - 1:
                t = (lpts[-1] - lpts[-2]).normalized()
            else:
                t = (lpts[i + 1] - lpts[i - 1]).normalized()
            if prev_n is None:
                up = Vector((0, 0, 1)) if abs(t.z) < 0.9 else Vector((1, 0, 0))
                b = t.cross(up).normalized()
                normal = b.cross(t).normalized()
            else:
                normal = prev_n - t * prev_n.dot(t)
                normal = normal.normalized() if normal.length > 1e-6 else t.cross(Vector((0, 0, 1))).normalized()
                b = t.cross(normal).normalized()
            prev_n = normal
            ring = []
            for s in range(sides):
                a = 2.0 * math.pi * s / sides
                ring.append(self.bm.verts.new(p + normal * (math.cos(a) * rad) + b * (math.sin(a) * rad)))
            rings.append(ring)
        for i in range(n - 1):
            rA, rB = rings[i], rings[i + 1]
            v0, v1 = i / (n - 1), (i + 1) / (n - 1)
            for s in range(sides):
                sn = (s + 1) % sides
                self.add_quad_uv(rA[s], rA[sn], rB[sn], rB[s],
                                 (s / sides, v0), ((s + 1) / sides, v0), ((s + 1) / sides, v1), (s / sides, v1), smooth=smooth)
        if cap_ends:
            self.bm.faces.new(list(reversed(rings[0]))).smooth = False
            self.bm.faces.new(rings[-1]).smooth = False

    def add_bamboo_leaf(self, base_pt, azimuth_rad, pitch_rad, length=0.44, width=0.068, droop=0.14):
        """Gracefully arched, slender pointed lanceolate bamboo leaf blade (6 verts, 4 tris, UV mapped)."""
        bx, by, bz = base_pt
        ca, sa = math.cos(azimuth_rad), math.sin(azimuth_rad)
        tx, ty = -sa, ca
        cp, sp = math.cos(pitch_rad), math.sin(pitch_rad)

        def lp(s, w_off):
            dist = length * s
            # Parabolic botanical leaf arch (rises gently then droops gracefully toward pointed tip!)
            z_off = dist * sp - droop * (s * s)
            r_h = dist * cp
            return self.bm.verts.new(self._loc((
                bx + ca * r_h + tx * w_off,
                by + sa * r_h + ty * w_off,
                bz + z_off,
            )))

        v0 = lp(0.0, 0.0)
        v1l = lp(0.32, -width * 0.46)
        v1r = lp(0.32, +width * 0.46)
        v2l = lp(0.66, -width * 0.34)
        v2r = lp(0.66, +width * 0.34)
        v3 = lp(1.0, 0.0)
        self.add_tri_uv(v0, v1l, v1r, (0.5, 0.15), (0.1, 0.45), (0.9, 0.45), smooth=True)
        self.add_quad_uv(v1l, v2l, v2r, v1r, (0.1, 0.45), (0.2, 0.78), (0.8, 0.78), (0.9, 0.45), smooth=True)
        self.add_tri_uv(v2l, v3, v2r, (0.2, 0.78), (0.5, 0.99), (0.8, 0.78), smooth=True)

    def add_song_mountain_range(self, r_ridge, depth_front, depth_back, th_start_deg, th_end_deg,
                                height_fn, segs_u=74, segs_v=7, u_tiles=2.0, seed_phase=0.0):
        """
        Smooth rolling Song-dynasty "千里江山" displaced terrain range (ZERO blocky pyramids!).
        Features domed classic granite-jade silhouettes & sculpted flowing spur ridges.
        """
        total_v = segs_v * 2
        grid = []
        v_uvs = []
        for iv in range(total_v + 1):
            row = []
            if iv <= segs_v:
                s = iv / segs_v
                # Rounded majestic Song-dynasty peak profile (broad swelling base -> gracefully domed crest)
                h_fac = math.sin(s * math.pi * 0.5) ** 1.05
                r_fac = -(1.0 - s) * depth_front
                v_uv = h_fac
            else:
                s = (iv - segs_v) / segs_v
                h_fac = math.cos(s * math.pi * 0.5) ** 1.08
                r_fac = s * depth_back
                v_uv = h_fac
            v_uvs.append(v_uv)
            for iu in range(segs_u + 1):
                tu = iu / segs_u
                th = th_start_deg + (th_end_deg - th_start_deg) * tu
                end_t = min(tu, 1.0 - tu)
                end_env = min(1.0, end_t / 0.085)
                end_env = end_env * end_env * (3.0 - 2.0 * end_env)
                peak_h = height_fn(th) * end_env
                # Sculpted diagonal mountain spur ridges sweeping smoothly down the slopes
                a = math.radians(th)
                slope_env = math.sin(h_fac * math.pi)
                spur_r = slope_env * (
                    0.34 * math.sin(a * 8.0 + h_fac * 1.8 + seed_phase) +
                    0.18 * math.cos(a * 15.0 - h_fac * 2.4 + seed_phase * 1.7)
                )
                spur_z = slope_env * 0.14 * math.sin(a * 11.0 + seed_phase) * end_env
                r_cur = r_ridge + r_fac + spur_r
                z_cur = SKIRT_Z + (peak_h - SKIRT_Z) * h_fac + spur_z
                x, y = arc_xy(r_cur, th)
                row.append(self.bm.verts.new(self._loc((x, y, z_cur))))
            grid.append(row)

        for iv in range(total_v):
            for iu in range(segs_u):
                u0 = (iu / segs_u) * u_tiles
                u1 = ((iu + 1) / segs_u) * u_tiles
                self.add_quad_uv(
                    grid[iv][iu], grid[iv][iu + 1], grid[iv + 1][iu + 1], grid[iv + 1][iu],
                    (u0, v_uvs[iv]), (u1, v_uvs[iv]), (u1, v_uvs[iv + 1]), (u0, v_uvs[iv + 1]), smooth=True,
                )

    def add_mist_veil(self, r_mist, z_bot, z_top, th_start_deg, th_end_deg, segs_u=48, segs_v=4, phase=0.0):
        grid = []
        for iv in range(segs_v + 1):
            tv = iv / segs_v
            row = []
            for iu in range(segs_u + 1):
                tu = iu / segs_u
                th = th_start_deg + (th_end_deg - th_start_deg) * tu
                wr = 0.24 * math.sin(tu * math.pi * 6.0 + phase)
                wz = 0.16 * math.sin(tu * math.pi * 5.0 + phase * 1.3) * tv
                x, y = arc_xy(r_mist + wr, th)
                z = z_bot + (z_top - z_bot) * tv + wz
                row.append(self.bm.verts.new(self._loc((x, y, z))))
            grid.append(row)
        for iv in range(segs_v):
            for iu in range(segs_u):
                self.add_quad_uv(
                    grid[iv][iu], grid[iv][iu + 1], grid[iv + 1][iu + 1], grid[iv + 1][iu],
                    (iu / segs_u, iv / segs_v), ((iu + 1) / segs_u, iv / segs_v),
                    ((iu + 1) / segs_u, (iv + 1) / segs_v), (iu / segs_u, (iv + 1) / segs_v), smooth=True,
                )

    def finalize(self, recalc_normals=True, sharp_deg=None, keep_uv=True):
        if recalc_normals:
            bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[:])
        if not keep_uv:
            for layer in list(self.bm.loops.layers.uv):
                self.bm.loops.layers.uv.remove(layer)
        me = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(me)
        self.bm.free()
        me.update()
        obj = bpy.data.objects.new(self.name, me)
        if self.parent is not None:
            obj.parent = self.parent
            # Local offset relative to parent origin (parent is at self.origin)
            obj.location = Vector((0.0, 0.0, 0.0))
        else:
            obj.location = self.origin
        bpy.context.collection.objects.link(obj)
        obj.data.materials.append(self.material)
        if sharp_deg is not None:
            bm2 = bmesh.new()
            bm2.from_mesh(me)
            rad = math.radians(sharp_deg)
            sharp_idx = [e.index for e in bm2.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > rad]
            bm2.free()
            sh = me.attributes.get("sharp_edge") or me.attributes.new("sharp_edge", "BOOLEAN", "EDGE")
            for idx in sharp_idx:
                sh.data[idx].value = True
        return obj


# ============================================================
# CLEARANCE AUDIT + DRACO WEBP GLB EXPORT
# ============================================================
def audit_and_export(out_path, label, required_nodes, max_kb=280,
                     min_r_limit=4.80, min_ang_limit=68.0, max_z_limit=2.30, min_over_y_limit=4.30):
    bpy.context.view_layer.update()
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    all_names = {o.name for o in bpy.context.scene.objects}
    for req in required_nodes:
        assert req in all_names, f"{label}: missing required node '{req}'!"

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

    assert nan_count == 0, f"{label}: {nan_count} NaN/Inf verts!"
    assert min_low_r >= min_r_limit, f"{label}: min_low_r={min_low_r:.3f}m < {min_r_limit}m [{min_low_r_info}]"
    assert min_front_ang_deg >= min_ang_limit, (
        f"{label}: min_front_ang={min_front_ang_deg:.2f}deg < {min_ang_limit}deg [{min_front_ang_info}]"
    )
    assert max_low_z_gl <= max_z_limit, f"{label}: max_low_z={max_low_z_gl:.3f}m > {max_z_limit}m"
    if min_overhead_y < 1e8:
        assert min_overhead_y >= min_over_y_limit, f"{label}: min_overhead_y={min_overhead_y:.3f}m < {min_over_y_limit}m"

    draw_calls = sum(max(1, len(o.data.materials)) for o in meshes)
    assert 6 <= draw_calls <= 12, f"{label}: draw_calls={draw_calls} outside 6..12 budget!"

    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_apply=True,
        export_yup=True,
        export_image_format="AUTO",
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
        export_draco_position_quantization=12,
        export_draco_normal_quantization=10,
        export_draco_texcoord_quantization=11,
    )
    kb = os.path.getsize(out_path) / 1024.0
    print(
        f"[OK] {label} -> {os.path.basename(out_path)} | {kb:.1f} KB | "
        f"meshes={len(meshes)} draw_calls={draw_calls} tris={total_tris} | nodes={required_nodes}"
    )
    print(
        f"     bbox_glTF: X[{min_gl[0]:.2f}, {max_gl[0]:.2f}] "
        f"Y[{min_gl[1]:.2f}, {max_gl[1]:.2f}] Z[{min_gl[2]:.2f}, {max_gl[2]:.2f}] | "
        f"clearance: min_low_r={min_low_r:.2f}m min_front_ang={min_front_ang_deg:.1f}deg "
        f"max_low_z={max_low_z_gl:.2f}m"
    )
    assert kb <= max_kb, f"{label}: {kb:.1f} KB exceeds {max_kb} KB budget!"
    return {"kb": kb, "meshes": len(meshes), "draw_calls": draw_calls, "tris": total_tris}


# ============================================================
# BUILD SONG-DYNASTY QINGLV PAVILION (青绿亭)
# ============================================================
def build_qinglv_pavilion(render_dir=None):
    clear_scene()
    with tempfile.TemporaryDirectory() as tmp_dir:
        tex = generate_qinglv_textures(tmp_dir)

        # Curated Museum PBR Materials (10 draw calls total!)
        m_hanbaiyu = make_pbr_mat(
            "Mat_HanbaiyuMarble", base_color=(0.76, 0.75, 0.72),
            metallic=0.0, roughness=0.34, coat=0.22, coat_rough=0.20,
            tex_color=tex["hanbaiyu"],
        )
        m_vermilion = make_pbr_mat(
            "Mat_VermilionLacquer", base_color=(0.56, 0.11, 0.08),
            metallic=0.04, roughness=0.22, coat=0.58, coat_rough=0.08,
            tex_color=tex["vermilion"],
        )
        m_tile = make_pbr_mat(
            "Mat_JadeGlazedTile", base_color=(0.09, 0.24, 0.26),
            metallic=0.16, roughness=0.20, coat=0.65, coat_rough=0.08,
            tex_color=tex["tile"], tex_normal=tex["tile_nrm"], normal_strength=0.45,
        )
        m_gold = make_pbr_mat(
            "Mat_ImperialGoldTrim", base_color=(0.90, 0.72, 0.30),
            metallic=0.90, roughness=0.20, coat=0.20,
        )
        m_bamboo = make_pbr_mat(
            "Mat_JadeBamboo", base_color=(0.19, 0.55, 0.35),
            metallic=0.02, roughness=0.36, coat=0.22,
            tex_color=tex["bamboo"], tex_emit=tex["bamboo"], emission_strength=0.16,
            double_sided=True,
        )
        m_mtn = make_pbr_mat(
            "Mat_QianliMountains", base_color=(0.16, 0.44, 0.42),
            metallic=0.0, roughness=0.86, coat=0.0,
            tex_color=tex["mountains"], tex_emit=tex["mountains"], emission_strength=0.34,
        )
        m_mist = make_pbr_mat(
            "Mat_QinglvMist", base_color=(0.68, 0.82, 0.76),
            metallic=0.0, roughness=0.92,
            tex_color=tex["mist"], tex_emit=tex["mist"], emission_strength=0.38,
            alpha_blend=True, double_sided=True,
        )
        m_lan_silk = make_pbr_mat(
            "Mat_PalaceLanternSilk", base_color=(1.0, 0.74, 0.34),
            metallic=0.0, roughness=0.26,
            tex_color=tex["lantern_silk"], tex_emit=tex["lantern_silk"], emission_strength=2.05,
        )
        m_tassel = make_pbr_mat(
            "Mat_CrimsonSilkTassel", base_color=(0.76, 0.11, 0.12),
            metallic=0.08, roughness=0.48,
            emission=(0.55, 0.08, 0.06), emission_strength=0.22,
        )

        # Animated Empty parent for PalaceLanterns so wooden frame + glowing silk + tassels sway as ONE rigid unit!
        lan_origin = Vector((0.0, 5.85, 2.82))
        lan_parent = bpy.data.objects.new("PalaceLanterns", None)
        lan_parent.location = lan_origin
        bpy.context.collection.objects.link(lan_parent)

        b_jad = ArchBucket("PavilionHanbaiyu", m_hanbaiyu)
        b_ver = ArchBucket("PavilionVermilion", m_vermilion)
        b_til = ArchBucket("PavilionGlazedRoof", m_tile)
        b_gld = ArchBucket("PavilionGoldTrim", m_gold)
        b_bmb = ArchBucket("PavilionEmeraldBamboo", m_bamboo)
        b_mtn = ArchBucket("JadeMountains", m_mtn, origin=(0.0, 11.2, 1.35))
        b_mst = ArchBucket("JadeMountainMist", m_mist, origin=(0.0, 10.6, 0.85))
        # Unified swaying lantern children under PalaceLanterns + static stone lantern glow cores
        b_lan_silk = ArchBucket("PalaceLanternSilk", m_lan_silk, origin=lan_origin, parent=lan_parent)
        b_lan_wood = ArchBucket("PalaceLanternFrames", m_vermilion, origin=lan_origin, parent=lan_parent)
        b_lan_tas = ArchBucket("PalaceLanternTassels", m_tassel, origin=lan_origin, parent=lan_parent)
        b_stn_glow = ArchBucket("StoneLanternGlow", m_lan_silk)

        # ------------------------------------------------------------
        # 1. Stepped Hanbaiyu White-Marble Terrace & Carved Pierced Balustrade
        #    (地栿 + 镂空如意云纹栏板 + 莲花望柱头)
        # ------------------------------------------------------------
        # Sumeru-molded 2-tier Hanbaiyu marble terrace apron (r = 6.20..8.70m)
        def terrace_prof(th):
            return [
                (6.20, SKIRT_Z, 0.00),
                (6.20, 0.02, 0.14),
                (6.26, 0.06, 0.22),
                (6.22, 0.12, 0.30),
                (6.62, 0.12, 0.45),
                (6.65, 0.18, 0.52),
                (6.62, 0.24, 0.58),
                (8.70, 0.24, 0.90),
                (8.70, SKIRT_Z, 1.00),
            ]
        b_jad.add_arc_profile_sweep(terrace_prof, -97.0, 97.0, segs=18, u_tiles=9.0, smooth=True)
        b_gld.add_arc_band(6.19, 6.25, 0.10, 0.135, -97.0, 97.0, segs=18)

        r_bal = 6.72
        for sign in (-1, 1):
            t_a, t_b = (23.0, 95.0) if sign > 0 else (-95.0, -23.0)
            b_jad.add_arc_band(r_bal - 0.095, r_bal + 0.095, 0.24, 0.32, t_a, t_b, segs=10)
            b_jad.add_arc_band(r_bal - 0.070, r_bal + 0.070, 0.32, 0.36, t_a, t_b, segs=10)
            b_jad.add_arc_band(r_bal - 0.052, r_bal + 0.052, 0.56, 0.60, t_a, t_b, segs=10)
            b_jad.add_arc_band(r_bal - 0.076, r_bal + 0.076, 0.74, 0.81, t_a, t_b, segs=10)
            b_gld.add_arc_band(r_bal - 0.058, r_bal + 0.058, 0.57, 0.59, t_a, t_b, segs=10)

            n_bays = 5
            for k in range(n_bays + 1):
                th_p = t_a + (t_b - t_a) * k / n_bays
                xp, yp = arc_xy(r_bal, th_p)
                rz = arc_tangent_rot_z(th_p)
                b_jad.add_box((xp, yp, 0.56), (0.125, 0.125, 0.60), (0, 0, rz))
                b_jad.add_box((xp, yp, 0.30), (0.165, 0.165, 0.08), (0, 0, rz))
                b_jad.add_lathe([
                    (0.082, 0.00), (0.092, 0.04), (0.056, 0.11),
                    (0.076, 0.19), (0.042, 0.26), (0.0, 0.295),
                ], (xp, yp, 0.85), segments=7, smooth=True)
                b_gld.add_torus((xp, yp, 0.855), 0.078, 0.012, major_segs=7, minor_segs=3)

                if k < n_bays:
                    th_n = t_a + (t_b - t_a) * (k + 1) / n_bays
                    th_m = 0.5 * (th_p + th_n)
                    xm, ym = arc_xy(r_bal, th_m)
                    rz_m = arc_tangent_rot_z(th_m)
                    b_jad.add_torus((xm, ym, 0.46), 0.11, 0.026, major_segs=8, minor_segs=4,
                                    rot_euler=(math.pi * 0.5, 0.0, rz_m))
                    b_gld.add_torus((xm, ym, 0.46), 0.065, 0.012, major_segs=7, minor_segs=3,
                                    rot_euler=(math.pi * 0.5, 0.0, rz_m))
                    for sub in (0.24, 0.76):
                        ths = th_p + (th_n - th_p) * sub
                        xs, ys = arc_xy(r_bal, ths)
                        b_jad.add_box((xs, ys, 0.55), (0.044, 0.052, 0.40), (0, 0, arc_tangent_rot_z(ths)))

        r_col = 7.34
        col_thetas = [-95.0, -71.0, -47.0, -23.5, +23.5, +47.0, +71.0, +95.0]
        for th in col_thetas:
            x, y = arc_xy(r_col, th)
            rz = arc_tangent_rot_z(th)
            b_jad.add_lathe([
                (0.32, 0.22), (0.32, 0.30), (0.26, 0.39), (0.18, 0.48),
            ], (x, y, 0.0), segments=8, smooth=True)
            b_ver.add_cyl((x, y, 0.46), (x, y, 3.00), 0.162, 0.140, sides=10, cap0=False, cap1=False, smooth=True)
            b_gld.add_lathe([(0.175, 0.0), (0.182, 0.035), (0.170, 0.07)], (x, y, 0.47), segments=8)
            b_gld.add_lathe([(0.152, 0.0), (0.162, 0.03), (0.150, 0.06)], (x, y, 2.58), segments=8)

            b_ver.add_box((x, y, 2.74), (0.34, 0.34, 0.09), (0, 0, rz))
            b_gld.add_box((x, y, 2.79), (0.38, 0.36, 0.03), (0, 0, rz))
            b_ver.add_box((x, y, 2.85), (0.64, 0.14, 0.10), (0, 0, rz))
            b_ver.add_box((x, y, 2.86), (0.14, 0.62, 0.10), (0, 0, rz))
            b_ver.add_box((x, y, 2.96), (0.82, 0.56, 0.10), (0, 0, rz))
            b_gld.add_box((x, y, 2.91), (0.68, 0.66, 0.028), (0, 0, rz))
            in_x, in_y = -math.sin(math.radians(th)), -math.cos(math.radians(th))
            b_gld.add_cyl(
                (x + in_x * 0.25, y + in_y * 0.25, 2.90),
                (x + in_x * 0.68, y + in_y * 0.68, 2.82),
                0.042, 0.018, sides=5,
            )

            tang_x, tang_y = math.cos(math.radians(th)), -math.sin(math.radians(th))
            for dir_t in (-1.0, 1.0):
                if (th < -90 and dir_t < 0) or (th > 90 and dir_t > 0):
                    continue
                qx = x + tang_x * (dir_t * 0.32)
                qy = y + tang_y * (dir_t * 0.32)
                b_ver.add_box((qx, qy, 2.58), (0.36, 0.08, 0.14), (0, 0, rz))
                b_gld.add_torus((qx, qy, 2.52), 0.09, 0.018, major_segs=7, minor_segs=3,
                                rot_euler=(math.pi * 0.5, 0.0, rz))

        b_ver.add_arc_band(7.20, 7.48, 2.66, 2.92, -96.5, 96.5, segs=22)
        b_gld.add_arc_band(7.17, 7.25, 2.71, 2.87, -96.5, 96.5, segs=22)
        b_ver.add_arc_band(7.22, 7.44, 2.40, 2.52, -95.0, -23.5, segs=10)
        b_ver.add_arc_band(7.22, 7.44, 2.40, 2.52, +23.5, +95.0, segs=10)

        # ------------------------------------------------------------
        # 3. Sweeping Upturned Chinese Flying Eaves (飞檐翘角) + Dark-Jade Glazed Ceramic Tiles
        #    Positioned at z = 2.84..3.24m along front lip so the curved flying eaves & golden
        #    Wa-dang medallions crown the TOP of the default player camera frame!
        # ------------------------------------------------------------
        def eave_lift(th_deg):
            # Subtle graceful raised ceremonial arch over central Moon Gate (+0.18m)
            # + dramatic soaring Song upturned flying wing corners at +-98 deg (+0.48m)!
            center_arch = 0.18 * math.exp(-(th_deg / 24.0) ** 2)
            corner_t = max(0.0, (abs(th_deg) - 70.0) / 28.0)
            corner_fly = 0.48 * (corner_t ** 2.1)
            return center_arch + corner_fly

        def roof_profile_at(th_deg):
            lift = eave_lift(th_deg)
            # Wing tips flare slightly outward for authentic 飞檐翘角 silhouette
            corner_t = max(0.0, (abs(th_deg) - 72.0) / 26.0)
            flare = 0.22 * (corner_t ** 1.8)
            return [
                (6.02 - flare, 3.04 + lift, 0.00),   # Upturned front flying eave lip (翘檐)
                (6.48 - flare * 0.5, 2.84 + lift * 0.72, 0.14),   # Concave lower eave trough
                (7.16, 3.16 + lift * 0.45, 0.32),    # Concave Song roof sweep (举折)
                (7.88, 3.74 + lift * 0.30, 0.48),    # Mid upper roof slope
                (8.38, 4.30 + lift * 0.26, 0.58),    # Imperial main ridge peak (正脊)
                (8.84, 3.78 + lift * 0.25, 0.70),    # Rear slope
                (9.22, 3.16 + lift * 0.45, 0.80),    # Rear upturned eave tip
                (9.16, 3.06 + lift * 0.45, 0.84),    # Rear soffit underside
                (8.38, 4.14 + lift * 0.26, 0.90),    # Underside ridge
                (6.48 - flare * 0.5, 2.74 + lift * 0.72, 0.96),   # Underside front soffit
                (5.99 - flare, 2.95 + lift, 1.00),   # Underside front lip
            ]

        b_til.add_arc_profile_sweep(roof_profile_at, -98.0, 98.0, segs=24, u_tiles=10.0, smooth=True)

        def ridge_prof(th_deg):
            lift = eave_lift(th_deg) * 0.26
            return [
                (8.30, 4.26 + lift, 0.0), (8.30, 4.46 + lift, 0.4),
                (8.46, 4.46 + lift, 0.6), (8.46, 4.26 + lift, 1.0),
            ]
        b_gld.add_arc_profile_sweep(ridge_prof, -98.0, 98.0, segs=22, u_tiles=8.0, smooth=True)

        def lip_prof(th_deg):
            lift = eave_lift(th_deg)
            corner_t = max(0.0, (abs(th_deg) - 72.0) / 26.0)
            flare = 0.22 * (corner_t ** 1.8)
            r0 = 5.96 - flare
            return [
                (r0, 2.94 + lift, 0.0), (r0, 3.06 + lift, 0.4),
                (r0 + 0.09, 3.06 + lift, 0.6), (r0 + 0.09, 2.94 + lift, 1.0),
            ]
        b_gld.add_arc_profile_sweep(lip_prof, -98.0, 98.0, segs=24, u_tiles=10.0, smooth=True)

        for k in range(-9, 10):
            th_r = k * (96.0 / 9.0)
            lift = eave_lift(th_r)
            corner_t = max(0.0, (abs(th_r) - 72.0) / 26.0)
            flare = 0.22 * (corner_t ** 1.8)
            p0 = Vector((*arc_xy(6.02 - flare, th_r), 3.05 + lift))
            p1 = Vector((*arc_xy(6.52 - flare * 0.4, th_r), 2.88 + lift * 0.72))
            p2 = Vector((*arc_xy(7.24, th_r), 3.22 + lift * 0.45))
            p3 = Vector((*arc_xy(8.36, th_r), 4.32 + lift * 0.26))
            b_til.add_tapered_tube([p0, p1, p2, p3], [0.044, 0.044, 0.042, 0.040], sides=4, smooth=True, cap_ends=False)
            in_dx, in_dy = arc_xy(-0.05, th_r)
            b_gld.add_cyl(
                p0 + Vector((in_dx, in_dy, -0.012)),
                p0,
                0.052, 0.052, sides=6, smooth=True,
            )

        for th_c in (-98.0, +98.0):
            sgn = 1.0 if th_c > 0 else -1.0
            lift = eave_lift(th_c)
            pts_fly = [
                (*arc_xy(5.80, th_c), 3.02 + lift),
                (*arc_xy(5.54, th_c + sgn * 1.8), 3.28 + lift),
                (*arc_xy(5.36, th_c + sgn * 3.0), 3.60 + lift),
            ]
            b_gld.add_tapered_tube(pts_fly, [0.088, 0.056, 0.018], sides=5, smooth=True)
            pts_chi = [
                (*arc_xy(8.38, th_c), 4.38 + lift * 0.26),
                (*arc_xy(8.38, th_c + sgn * 1.4), 4.66 + lift * 0.26),
                (*arc_xy(8.34, th_c + sgn * 2.4), 4.92 + lift * 0.26),
            ]
            b_gld.add_tapered_tube(pts_chi, [0.105, 0.068, 0.024], sides=5, smooth=True)

        xc_r, yc_r = arc_xy(8.38, 0.0)
        b_gld.add_lathe([
            (0.18, 0.0), (0.22, 0.08), (0.12, 0.18), (0.16, 0.30),
            (0.08, 0.44), (0.11, 0.54), (0.0, 0.68),
        ], (xc_r, yc_r, 4.44 + eave_lift(0.0) * 0.26), segments=8, smooth=True)

        gate_y = 7.46
        gate_cz = 1.60
        gate_r = 1.36

        b_jad.add_torus((0.0, gate_y + 0.02, gate_cz), gate_r + 0.13, 0.105, major_segs=20, minor_segs=6,
                        rot_euler=(math.pi * 0.5, 0, 0))
        b_ver.add_torus((0.0, gate_y - 0.03, gate_cz), gate_r + 0.03, 0.072, major_segs=20, minor_segs=6,
                        rot_euler=(math.pi * 0.5, 0, 0))
        b_gld.add_torus((0.0, gate_y - 0.07, gate_cz), gate_r - 0.02, 0.028, major_segs=20, minor_segs=5,
                        rot_euler=(math.pi * 0.5, 0, 0))
        # Stepped carved marble threshold sill (门槛)
        b_jad.add_box((0.0, gate_y, 0.24), (3.12, 0.44, 0.18))
        b_gld.add_box((0.0, gate_y - 0.20, 0.33), (2.78, 0.04, 0.028))

        # Flanking Openwork Ice-Crackle (冰裂纹) & Cloud-Fretwork Screens (花窗)
        for side in (-1, 1):
            x_in = side * (gate_r + 0.16)
            x_out = side * 2.94
            x_lo, x_hi = min(x_in, x_out), max(x_in, x_out)
            xm = 0.5 * (x_lo + x_hi)
            w_scr = x_hi - x_lo

            # Carved marble wainscot dado below screen + slim upper cornice
            b_jad.add_box((xm, gate_y, 0.44), (w_scr, 0.20, 0.44))
            b_jad.add_box((xm, gate_y, 0.67), (w_scr + 0.04, 0.24, 0.055))
            b_jad.add_box((xm, gate_y, 2.74), (w_scr, 0.20, 0.22))

            # Vermilion outer window frame + horizontal rail
            b_ver.add_box((xm, gate_y, 0.72), (w_scr, 0.11, 0.055))
            b_ver.add_box((xm, gate_y, 2.60), (w_scr, 0.11, 0.055))
            b_ver.add_box((x_lo + 0.04, gate_y, 1.66), (0.068, 0.11, 1.92))
            b_ver.add_box((x_hi - 0.04, gate_y, 1.66), (0.068, 0.11, 1.92))
            b_ver.add_box((xm, gate_y, 1.66), (w_scr - 0.06, 0.08, 0.045))

            # Authentic Asymmetric Song Ice-Crackle (冰裂纹) Lattice Struts!
            # Mirror symmetrically across left & right screens for refined architectural harmony
            def scr_pt(u_frac, z_val):
                # u_frac = 0 at gate side, 1 at outer column side
                px = x_in + side * (u_frac * w_scr)
                return (px, gate_y, z_val)

            # Lower panel ice-crackle nodes (z = 0.74..1.64) + upper panel (z = 1.68..2.58)
            for z_lo_p, z_hi_p, flip in [(0.74, 1.64, 0.0), (1.68, 2.58, 1.0)]:
                zm = 0.5 * (z_lo_p + z_hi_p)
                hz = 0.5 * (z_hi_p - z_lo_p)
                # Internal Voronoi-like cracked-ice junction vertices
                pA = scr_pt(0.28 + 0.08 * flip, zm + 0.16 * hz)
                pB = scr_pt(0.68 - 0.08 * flip, zm - 0.14 * hz)
                pC = scr_pt(0.46, zm - 0.52 * hz)
                pD = scr_pt(0.54, zm + 0.54 * hz)
                ice_edges = [
                    (scr_pt(0.04, z_lo_p + 0.18), pA),
                    (scr_pt(0.04, z_hi_p - 0.16), pA),
                    (pA, pD), (pA, pC), (pA, pB),
                    (pC, scr_pt(0.22, z_lo_p + 0.02)),
                    (pC, scr_pt(0.76, z_lo_p + 0.02)),
                    (pC, pB),
                    (pD, scr_pt(0.26, z_hi_p - 0.02)),
                    (pD, scr_pt(0.80, z_hi_p - 0.02)),
                    (pD, pB),
                    (pB, scr_pt(0.96, z_lo_p + 0.22)),
                    (pB, scr_pt(0.96, z_hi_p - 0.20)),
                ]
                for e0, e1 in ice_edges:
                    b_ver.add_cyl(e0, e1, 0.017, 0.017, sides=4, cap0=False, cap1=False)

                b_gld.add_torus(scr_pt(0.50, zm), 0.17, 0.016, major_segs=10, minor_segs=3,
                                rot_euler=(math.pi * 0.5, 0, 0))
                b_gld.add_torus(scr_pt(0.50, zm), 0.09, 0.013, major_segs=8, minor_segs=3,
                                rot_euler=(math.pi * 0.5, 0, 0))

        # ------------------------------------------------------------
        # 5. Masterpiece 3-Layer Song-Dynasty "千里江山图" Rolling Mountains (JadeMountains)
        #    Composed so all 3 overlapping painted ranges shine right through the Moon Gate
        #    and stretch gracefully across the left/right horizon!
        # ------------------------------------------------------------
        def range1_h(th_deg):
            a = math.radians(th_deg)
            # Poetic twin hills flanking center pass right inside the Moon Gate!
            h = 0.62 + 0.45 * (1.0 - math.exp(-(th_deg / 50.0) ** 2))
            h += (
                1.38 * math.exp(-((th_deg + 11.5) / 8.5) ** 2) +
                1.52 * math.exp(-((th_deg - 13.0) / 9.2) ** 2) +
                1.18 * math.exp(-((th_deg + 36.0) / 11.0) ** 2) +
                1.24 * math.exp(-((th_deg - 38.0) / 11.5) ** 2) +
                0.98 * math.exp(-((th_deg + 64.0) / 12.0) ** 2) +
                1.05 * math.exp(-((th_deg - 66.0) / 12.0) ** 2)
            )
            h += 0.14 * math.sin(a * 9.0 + 0.4) + 0.08 * math.cos(a * 16.0)
            return max(0.35, h)

        def range2_h(th_deg):
            a = math.radians(th_deg)
            # Iconic central soaring Song-dynasty "千里江山" summit framed right through Moon Gate!
            h = 1.05 + 0.55 * (1.0 - math.exp(-(th_deg / 65.0) ** 2))
            h += (
                1.95 * math.exp(-((th_deg + 1.5) / 10.5) ** 2) +
                1.75 * math.exp(-((th_deg + 24.0) / 11.5) ** 2) +
                1.82 * math.exp(-((th_deg - 26.5) / 12.0) ** 2) +
                1.65 * math.exp(-((th_deg + 52.0) / 13.0) ** 2) +
                1.58 * math.exp(-((th_deg - 54.0) / 13.0) ** 2) +
                1.10 * math.exp(-((th_deg + 78.0) / 11.0) ** 2) +
                1.15 * math.exp(-((th_deg - 78.0) / 11.0) ** 2)
            )
            h += 0.18 * math.sin(a * 7.0 - 0.6) + 0.10 * math.cos(a * 14.0 + 0.9)
            return max(0.55, h)

        def range3_h(th_deg):
            a = math.radians(th_deg)
            # Far monumental azurite mountain silhouettes rising behind the pavilion eaves
            h = 1.45 + 0.65 * (1.0 - math.exp(-(th_deg / 70.0) ** 2))
            h += (
                2.35 * math.exp(-((th_deg - 9.0) / 13.0) ** 2) +
                2.15 * math.exp(-((th_deg + 18.0) / 13.5) ** 2) +
                2.20 * math.exp(-((th_deg + 44.0) / 14.0) ** 2) +
                2.25 * math.exp(-((th_deg - 46.0) / 14.5) ** 2) +
                1.65 * math.exp(-((th_deg + 72.0) / 13.0) ** 2) +
                1.70 * math.exp(-((th_deg - 74.0) / 13.0) ** 2)
            )
            h += 0.20 * math.sin(a * 6.0 + 1.1) + 0.11 * math.cos(a * 12.0 - 0.5)
            return max(0.75, h)

        b_mtn.add_song_mountain_range(
            r_ridge=9.55, depth_front=0.68, depth_back=0.60,
            th_start_deg=-92.0, th_end_deg=92.0, height_fn=range1_h, segs_u=28, segs_v=3, u_tiles=2.0, seed_phase=0.0,
        )
        b_mtn.add_song_mountain_range(
            r_ridge=11.45, depth_front=0.82, depth_back=0.72,
            th_start_deg=-93.5, th_end_deg=93.5, height_fn=range2_h, segs_u=30, segs_v=3, u_tiles=2.2, seed_phase=1.9,
        )
        b_mtn.add_song_mountain_range(
            r_ridge=13.45, depth_front=0.95, depth_back=0.82,
            th_start_deg=-94.0, th_end_deg=94.0, height_fn=range3_h, segs_u=30, segs_v=3, u_tiles=2.4, seed_phase=3.7,
        )

        b_mst.add_mist_veil(10.42, 0.25, 1.55, -88.0, 88.0, segs_u=28, segs_v=3, phase=0.4)
        b_mst.add_mist_veil(12.35, 0.65, 2.25, -90.0, 90.0, segs_u=28, segs_v=3, phase=2.3)

        bamboo_groves = [
            (-30.0, 6.08, [(-0.20, 0.08, 3.05, -28, 0.34), (0.04, -0.06, 3.42, 18, 0.28), (0.24, 0.10, 2.58, 42, 0.32)]),
            (+30.0, 6.08, [(-0.24, 0.10, 2.62, -40, 0.32), (-0.02, -0.06, 3.45, -15, 0.28), (0.22, 0.08, 3.02, 30, 0.34)]),
            (-45.5, 5.88, [(-0.24, 0.08, 3.25, -35, 0.38), (0.02, -0.08, 3.55, 12, 0.30)]),
            (+45.5, 5.88, [(-0.02, -0.08, 3.52, -10, 0.30), (0.24, 0.08, 3.22, 36, 0.38)]),
            (-64.0, 5.95, [(-0.18, 0.10, 3.12, -55, 0.35), (0.08, -0.05, 3.38, -22, 0.28)]),
            (+64.0, 5.95, [(-0.06, -0.05, 3.40, 24, 0.28), (0.18, 0.10, 3.10, 55, 0.35)]),
            (-84.5, 6.02, [(-0.14, 0.12, 2.95, -75, 0.32), (0.12, -0.08, 3.28, -42, 0.28)]),
            (+84.5, 6.02, [(-0.12, -0.08, 3.25, 45, 0.28), (0.14, 0.12, 2.92, 75, 0.32)]),
        ]
        for gi, (th_g, r_g, culms) in enumerate(bamboo_groves):
            gx, gy = arc_xy(r_g, th_g)
            rz_g = arc_tangent_rot_z(th_g)
            for ci, (dx, dy, h_culm, l_deg, l_amt) in enumerate(culms):
                sx, sy = gx + dx, gy + dy
                if math.hypot(sx, sy) < 5.20:
                    sc = 5.22 / max(0.01, math.hypot(sx, sy))
                    sx *= sc
                    sy *= sc
                la_rad = math.radians(l_deg)
                lx_dir, ly_dir = math.cos(la_rad), math.sin(la_rad)
                n_nodes = 4
                pts_c, rads_c = [], []
                for ni in range(n_nodes + 1):
                    f = ni / n_nodes
                    bend = f * f
                    px = sx + lx_dir * l_amt * bend
                    py = sy + ly_dir * l_amt * bend
                    pz = SKIRT_Z + (h_culm - SKIRT_Z) * f
                    pts_c.append((px, py, pz))
                    rads_c.append(0.036 * (1.0 - 0.56 * f))
                b_bmb.add_tapered_tube(pts_c, rads_c, sides=5, smooth=True, cap_ends=False)

                for ni in range(2, n_nodes):
                    nx, ny, nz = pts_c[ni]
                    n_sprays = 2
                    for sp_i in range(n_sprays):
                        base_az = rz_g + (sp_i - 0.5) * 1.45 + ci * 0.85 + ni * 0.65
                        for lf_i, (d_az, pitch, l_len, l_wid) in enumerate([
                            (-0.42, 0.18, 0.46, 0.072),
                            (0.00,  0.34, 0.52, 0.076),
                            (+0.44, 0.14, 0.44, 0.068),
                        ]):
                            b_bmb.add_bamboo_leaf(
                                (nx, ny, nz + 0.02),
                                base_az + d_az,
                                pitch,
                                length=l_len * (0.88 + 0.16 * ((ni + ci) % 2)),
                                width=l_wid,
                                droop=0.14 + 0.04 * (lf_i == 1),
                            )

        # ------------------------------------------------------------
        # 7. Eight Ornate Hexagonal Song Palace Lanterns (PalaceLanterns — animated as one!)
        #    Carved redwood hexagonal upturned pagoda roof + 6 corner ribs + baked ink-bamboo
        #    glowing silk panels + crimson & gold hanging tassels at Z = 2.25..2.52m in view!
        # ------------------------------------------------------------
        lantern_specs = [
            # (theta_deg, r_lan, z_center)
            (-80.0, 6.26, 2.34),
            (-52.0, 6.26, 2.26),
            (-34.0, 6.26, 2.30),
            (-16.5, 6.28, 2.48),  # Flanking Moon Gate left — gloriously framed in player view!
            (+16.5, 6.28, 2.48),  # Flanking Moon Gate right!
            (+34.0, 6.26, 2.30),
            (+52.0, 6.26, 2.26),
            (+80.0, 6.26, 2.34),
        ]
        for th_l, r_l, z_c in lantern_specs:
            xl, yl = arc_xy(r_l, th_l)
            z_eave_top = 2.86 + eave_lift(th_l) * 0.72
            # Suspension rod & gilded top ring
            b_lan_wood.add_cyl((xl, yl, z_c + 0.30), (xl, yl, z_eave_top), 0.013, 0.013, sides=4)
            # Sculpted carved hexagonal upturned pagoda crown roof (六角飞檐灯盖)
            b_lan_wood.add_lathe([
                (0.24, 0.19), (0.30, 0.215), (0.22, 0.255),
                (0.11, 0.31), (0.04, 0.35), (0.0, 0.37),
            ], (xl, yl, z_c), segments=6, smooth=False)
            # 6 tiny sculpted upturned flying corner horns on hexagonal lantern roof!
            for ck in range(6):
                ca_l = 2.0 * math.pi * ck / 6.0
                cx0, cy0 = xl + math.cos(ca_l) * 0.25, yl + math.sin(ca_l) * 0.25
                cx1, cy1 = xl + math.cos(ca_l) * 0.33, yl + math.sin(ca_l) * 0.33
                b_lan_wood.add_cyl((cx0, cy0, z_c + 0.205), (cx1, cy1, z_c + 0.255), 0.018, 0.006, sides=4)
                # 6 carved corner vertical redwood frame ribs hugging silk panels
                rx_f, ry_f = xl + math.cos(ca_l) * 0.205, yl + math.sin(ca_l) * 0.205
                b_lan_wood.add_cyl((rx_f, ry_f, z_c - 0.20), (rx_f, ry_f, z_c + 0.20), 0.015, 0.015, sides=4)

            # Carved scalloped hexagonal lower base collar
            b_lan_wood.add_lathe([
                (0.05, -0.27), (0.18, -0.235), (0.24, -0.20), (0.19, -0.185),
            ], (xl, yl, z_c), segments=6, smooth=False)

            # Glowing hexagonal painted silk body (mapped 0..1 around all 6 silk panels!)
            b_lan_silk.add_lathe([
                (0.165, -0.195), (0.205, -0.11), (0.218, 0.0), (0.205, 0.11), (0.172, 0.195),
            ], (xl, yl, z_c), segments=6, smooth=False, cap_ends=True, v_map=[0.02, 0.26, 0.50, 0.74, 0.98])

            # Sculpted crimson-red & gold Chinese knot + flowing silk tassel (流苏)
            b_lan_tas.add_lathe([
                (0.0, -0.62), (0.046, -0.58), (0.036, -0.44),
                (0.018, -0.37), (0.042, -0.32), (0.020, -0.27),
            ], (xl, yl, z_c), segments=8, smooth=True)

        # 4 Carved Hanbaiyu Stone Garden Lanterns on the outer terrace rim (R = 5.65m)
        for th_s in (-72.0, -35.0, +35.0, +72.0):
            xs, ys = arc_xy(5.65, th_s)
            b_jad.add_lathe([
                (0.28, SKIRT_Z), (0.26, 0.10), (0.16, 0.22), (0.11, 0.34),
                (0.095, 0.88), (0.21, 0.98), (0.23, 1.05),
            ], (xs, ys, 0.0), segments=6, smooth=False)
            # Stone corner struts + curved hexagonal cap
            for ck in range(6):
                a_s = 2.0 * math.pi * ck / 6.0
                b_jad.add_cyl(
                    (xs + math.cos(a_s) * 0.16, ys + math.sin(a_s) * 0.16, 1.04),
                    (xs + math.cos(a_s) * 0.16, ys + math.sin(a_s) * 0.16, 1.34),
                    0.018, 0.016, sides=4,
                )
            b_jad.add_lathe([
                (0.20, 1.32), (0.34, 1.37), (0.22, 1.48), (0.08, 1.56), (0.10, 1.63), (0.0, 1.70),
            ], (xs, ys, 0.0), segments=6, smooth=False)
            b_stn_glow.add_cyl((xs, ys, 1.05), (xs, ys, 1.33), 0.125, 0.125, sides=6, smooth=False)

        # Finalize all 11 meshes cleanly (no redundant sharp_deg edge splitting; drop unused UVs on solid PBR!)
        b_jad.finalize(recalc_normals=True)
        b_ver.finalize(recalc_normals=True)
        b_til.finalize(recalc_normals=True)
        b_gld.finalize(recalc_normals=True, keep_uv=False)
        b_bmb.finalize(recalc_normals=False)
        b_mtn.finalize(recalc_normals=True)
        b_mst.finalize(recalc_normals=False)
        b_lan_silk.finalize(recalc_normals=True)
        b_lan_wood.finalize(recalc_normals=True)
        b_lan_tas.finalize(recalc_normals=True, keep_uv=False)
        b_stn_glow.finalize(recalc_normals=True)

        out_path = os.path.join(OUT_DIR, "qinglv_pavilion.glb")
        stats = audit_and_export(
            out_path,
            "Song-Dynasty Qinglv Pavilion (青绿亭)",
            required_nodes=["PalaceLanterns", "JadeMountains"],
            max_kb=155,
        )

        if render_dir:
            render_preview_shots(render_dir)
        return stats


# ============================================================
# BLENDER EEVEE INSPECTION RENDERER (Preview Only — Post-Export!)
# ============================================================
def render_preview_shots(render_dir):
    os.makedirs(render_dir, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.exposure = 0.25

    world = bpy.data.worlds.new("PreviewWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.055, 0.145, 0.140, 1.0)
        bg.inputs["Strength"].default_value = 0.95

    bpy.ops.mesh.primitive_circle_add(vertices=64, radius=15.5, fill_type="NGON", location=(0, 0, FLOOR_Z))
    floor = bpy.context.active_object
    floor.data.materials.append(make_pbr_mat("PreviewFloor", (0.04, 0.10, 0.11), metallic=0.18, roughness=0.45))

    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=2.68, depth=0.11, location=(0, 0, -0.058))
    dais = bpy.context.active_object
    dais.data.materials.append(make_pbr_mat("PreviewDais", (0.06, 0.14, 0.15), metallic=0.22, roughness=0.38))

    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.15, 0.82))
    piano_ref = bpy.context.active_object
    piano_ref.scale = (0.76, 0.92, 0.52)
    piano_ref.data.materials.append(make_pbr_mat("PreviewPiano", (0.02, 0.02, 0.03), metallic=0.15, roughness=0.12, coat=0.9))

    def add_light(name, ltype, loc, energy, color, rot=(0, 0, 0)):
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        lo.rotation_euler = rot
        bpy.context.collection.objects.link(lo)

    add_light("Key", "SUN", (3.5, -4.4, 6.0), 2.2, (1.0, 0.94, 0.84), (math.radians(46), 0, math.radians(-32)))
    add_light("LanternL", "POINT", (-4.8, 4.4, 2.6), 240.0, (1.0, 0.72, 0.34))
    add_light("LanternR", "POINT", (4.8, 4.4, 2.6), 240.0, (1.0, 0.72, 0.34))
    add_light("JadeBack", "POINT", (0.0, 8.2, 3.0), 340.0, (0.42, 0.94, 0.78))

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    def look_at(cam, pos_gl, target_gl, fov_v_deg=39.0):
        stage_y = -0.58
        p_bl = Vector((pos_gl[0], -pos_gl[2], pos_gl[1] - stage_y))
        t_bl = Vector((target_gl[0], -target_gl[2], target_gl[1] - stage_y))
        cam.location = p_bl
        direction = (t_bl - p_bl).normalized()
        cam.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        cam.data.lens_unit = "FOV"
        cam.data.sensor_fit = "VERTICAL"
        cam.data.angle = math.radians(fov_v_deg)

    shots = [
        ("qinglv_player.png", (0.0, 1.66, 5.12), (0.0, 0.24, -0.06), 39.0),
        ("qinglv_stage.png", (3.10, 1.58, 3.85), (0.0, 0.36, -0.20), 39.0),
        ("qinglv_detail_gate.png", (0.0, 1.45, 0.80), (0.0, 1.25, -7.50), 38.0),
    ]
    for fname, pos_gl, tgt_gl, fov in shots:
        look_at(cam_obj, pos_gl, tgt_gl, fov)
        scene.render.filepath = os.path.join(render_dir, fname)
        bpy.ops.render.render(write_still=True)
        print(f"[PREVIEW] Rendered {scene.render.filepath}")


if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    r_dir = None
    if "--render" in argv:
        idx = argv.index("--render")
        if idx + 1 < len(argv):
            r_dir = argv[idx + 1]
    build_qinglv_pavilion(render_dir=r_dir)
