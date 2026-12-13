"""
Museum-Grade 3D Environment Builder: Mirror Star Lake (镜星海 · 银河水上演奏台)
Exports: assets/stages/mirror_lake.glb

Craft Highlights:
  - Sculpted dark obsidian dais skirt (r = 4.82..5.28m, gently tapered ends into water)
    with baked Nero-Marquina champagne-gold veined obsidian marble PBR WebP texture,
    stepped beveled profile, and inlaid double champagne-gold metallic + glowing trim rings.
  - LakeRipples (animated): 3 ultra-delicate, gracefully tapered glowing golden concentric
    ripple ribbons (z = -0.105) + subtle lotus halo ripples with feathered alpha glow WebP.
  - LotusLanterns & LotusCores (animated): 24 sculpted multi-tiered floating lotus lanterns
    (2 hero framing lotuses in default player camera + graceful mid/horizon constellation).
    Each lotus has 3 curved, transversely cupped organic petal tiers (20-23 petals),
    baked pearl-white to blush-pink translucent glowing petal WebP texture, sculpted
    golden-amber core with 10 curved stamen filaments, and notched obsidian-jade lily pad.
  - LakeMountains (named): 2 overlapping smooth multi-ridged rolling alpine horizon rings
    (R = 12.2..14.8m) with sculpted slopes, matte midnight-indigo atmospheric texture,
    and a soft feathered RGBA mist veil hugging the mountain foothills.

Run:
  F:/Apps/Blender/blender.exe --background --python scripts/stages/build_mirror_lake.py
  F:/Apps/Blender/blender.exe --background --python scripts/stages/build_mirror_lake.py -- --render <dir>
"""

import math
import os
import sys
import tempfile
import bpy
import bmesh
import numpy as np
from PIL import Image, ImageFilter
from mathutils import Vector, Matrix, Euler

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
OUT_DIR = os.path.join(ROOT_DIR, "assets", "stages")
os.makedirs(OUT_DIR, exist_ok=True)

FLOOR_Z = -0.115
WATER_Z = -0.111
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


def _fbm_2d(h, w, octaves=4, base_freq=4.0, seed=42, tile_x=True, tile_y=False):
    """Deterministic smooth multi-octave periodic value noise via NumPy."""
    rng = np.random.default_rng(seed)
    out = np.zeros((h, w), dtype=np.float32)
    amp = 0.5
    norm = 0.0
    for oct_i in range(octaves):
        fx = max(2, int(round(base_freq * (2 ** oct_i))))
        fy = max(2, int(round(base_freq * (h / max(1, w)) * (2 ** oct_i))))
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
# PROCEDURAL PBR TEXTURES (NumPy + Pillow -> Temp PNG -> Packed WebP)
# ============================================================
def _save_and_load_img(tmp_dir, filename, arr_uint8, colorspace="sRGB", max_dim=None, webp_quality=68):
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


def generate_lake_textures(tmp_dir):
    imgs = {}

    # 1. Dark Veined Obsidian Marble (512x512 sRGB) — Nero Marquina + delicate champagne-gold veins
    h, w = 512, 512
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / w
    v = yy / h
    n1 = _fbm_2d(h, w, octaves=5, base_freq=4.0, seed=101, tile_x=True, tile_y=True)
    n2 = _fbm_2d(h, w, octaves=4, base_freq=8.0, seed=202, tile_x=True, tile_y=True)
    # Clouded obsidian stone base (deep midnight blue-charcoal)
    r = 10.0 + n1 * 12.0 + n2 * 5.0
    g = 14.0 + n1 * 16.0 + n2 * 6.0
    b = 24.0 + n1 * 24.0 + n2 * 9.0
    # Cool silver-indigo mineral veining
    warp1 = (u * 3.0 + v * 1.5) * math.pi * 2.0 + (n1 - 0.5) * 6.5 + (n2 - 0.5) * 2.2
    vein_cool = np.power(np.clip(1.0 - np.abs(np.sin(warp1)), 0.0, 1.0), 16.0)
    # Delicate champagne-gold inlaid veining (matching ref_02 obsidian dais!)
    warp2 = (u * 2.0 - v * 1.0 + 0.37) * math.pi * 2.0 + (n1 - 0.5) * 7.8 + (n2 - 0.5) * 2.8
    vein_gold = np.power(np.clip(1.0 - np.abs(np.sin(warp2)), 0.0, 1.0), 28.0)
    vein_gold *= np.clip((n2 - 0.28) * 2.4, 0.0, 1.0)
    r = np.clip(r + vein_cool * 52.0 + vein_gold * 178.0, 0, 255).astype(np.uint8)
    g = np.clip(g + vein_cool * 64.0 + vein_gold * 142.0, 0, 255).astype(np.uint8)
    b = np.clip(b + vein_cool * 92.0 + vein_gold * 78.0, 0, 255).astype(np.uint8)
    imgs["obsidian"] = _save_and_load_img(tmp_dir, "tex_lake_obsidian.png", np.stack([r, g, b], axis=-1), "sRGB", max_dim=224, webp_quality=66)
    obs_h = np.clip(0.55 + (n1[::4, ::4] - 0.5) * 0.45 - vein_gold[::4, ::4] * 0.35 - vein_cool[::4, ::4] * 0.18, 0.0, 1.0)
    dx_o = (np.roll(obs_h, -1, axis=1) - np.roll(obs_h, 1, axis=1)) * 0.5
    dy_o = (np.roll(obs_h, -1, axis=0) - np.roll(obs_h, 1, axis=0)) * 0.5
    nx_o, ny_o, nz_o = -dx_o * 1.4, dy_o * 1.4, np.ones_like(obs_h)
    inv_o = 1.0 / np.sqrt(nx_o * nx_o + ny_o * ny_o + nz_o * nz_o + 1e-8)
    obs_nrm = np.stack([
        np.clip((nx_o * inv_o * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((ny_o * inv_o * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((nz_o * inv_o * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
    ], axis=-1)
    imgs["obsidian_nrm"] = _save_and_load_img(tmp_dir, "tex_lake_obsidian_nrm.png", obs_nrm, "Non-Color", max_dim=128, webp_quality=60)
    obs_ao = np.clip((0.86 + 0.14 * obs_h) * 255.0, 0, 255).astype(np.uint8)
    obs_rg = np.clip((0.12 + 0.14 * (1.0 - obs_h)) * 255.0, 20, 120).astype(np.uint8)
    obs_mt = np.clip((0.18 + vein_gold[::4, ::4] * 0.72) * 255.0, 0, 255).astype(np.uint8)
    imgs["obsidian_orm"] = _save_and_load_img(
        tmp_dir, "tex_lake_obsidian_orm.png", np.stack([obs_ao, obs_rg, obs_mt], axis=-1), "Non-Color", max_dim=128, webp_quality=60
    )

    # 2. Translucent Lotus Petal Color (512x512 sRGB) & Inner Subsurface Emissive (256x256 sRGB)
    # UV layout: u=0..1 across width (0.5=keel), v=0 (base/bottom in image -> row h-1) to v=1 (tip -> row 0)
    ph, pw = 512, 512
    py, px = np.mgrid[0:ph, 0:pw].astype(np.float32)
    pu = px / (pw - 1.0)
    pv = 1.0 - py / (ph - 1.0)  # v=0 at bottom row, v=1 at top row (matches OpenGL/glTF UV)
    du = (pu - 0.5) * 2.0  # -1..+1 across width
    # Botanical fan veins radiating from petal base
    fan_coord = du / (0.24 + 0.76 * pv)
    vein_wave = np.sin(fan_coord * 14.0 * math.pi) * 0.5 + 0.5
    veins = np.power(vein_wave, 3.0) * 0.11 * np.clip(1.0 - np.abs(du) * 0.5, 0.2, 1.0)
    keel = np.exp(-(du / 0.08) ** 2) * 0.09 * (1.0 - pv * 0.5)
    # Color gradient: honey-gold base -> luminous pearl-cream -> romantic blush-pink margins & tip
    edge_blush = np.clip((np.abs(du) - 0.35) / 0.65, 0.0, 1.0) ** 1.4
    tip_blush = np.clip((pv - 0.42) / 0.58, 0.0, 1.0) ** 1.35
    blush = np.clip(tip_blush * 0.85 + edge_blush * 0.38, 0.0, 1.0)
    warm_heart = np.exp(-(pv / 0.34) ** 1.8)
    # Base pearl-ivory (255, 240, 232) -> warm gold base (255, 214, 134) -> blush rose tip (246, 152, 178)
    pr = 255.0 * (1.0 - blush * 0.04) - veins * 14.0
    pg = 242.0 * (1.0 - blush * 0.39) - warm_heart * 18.0 - veins * 22.0 + keel * 14.0
    pb = 234.0 * (1.0 - blush * 0.25) - warm_heart * 96.0 - veins * 18.0 + keel * 10.0
    pr = np.clip(pr, 0, 255).astype(np.uint8)
    pg = np.clip(pg, 0, 255).astype(np.uint8)
    pb = np.clip(pb, 0, 255).astype(np.uint8)
    imgs["petal_col"] = _save_and_load_img(tmp_dir, "tex_lotus_petal.png", np.stack([pr, pg, pb], axis=-1), "sRGB", max_dim=192, webp_quality=68)

    # Petal subsurface inner candlelight emissive map (256x256)
    eh, ew = 256, 256
    ey, ex = np.mgrid[0:eh, 0:ew].astype(np.float32)
    eu = ex / (ew - 1.0)
    ev = 1.0 - ey / (eh - 1.0)
    edu = (eu - 0.5) * 2.0
    core_glow = np.exp(-((ev / 0.48) ** 1.65)) * np.exp(-((edu / 1.15) ** 2) * 0.35)
    body_glow = np.exp(-((ev / 0.88) ** 2.2)) * 0.52
    rim_tint = np.clip(ev, 0.0, 1.0)
    er = np.clip((core_glow * 255.0 + body_glow * 220.0 + rim_tint * 64.0), 0, 255).astype(np.uint8)
    eg = np.clip((core_glow * 195.0 + body_glow * 128.0 + rim_tint * 34.0), 0, 255).astype(np.uint8)
    eb = np.clip((core_glow * 92.0 + body_glow * 96.0 + rim_tint * 42.0), 0, 255).astype(np.uint8)
    imgs["petal_emit"] = _save_and_load_img(tmp_dir, "tex_lotus_petal_emit.png", np.stack([er, eg, eb], axis=-1), "sRGB", max_dim=128, webp_quality=64)

    # 3. Feathered Golden Water Ripple Ribbon (256x128 RGBA)
    # u = 0..1 along arc (soft fade at ends), v = 0..1 across width (sharp bright hairline core + feathered glow)
    rh, rw = 128, 256
    ry, rx = np.mgrid[0:rh, 0:rw].astype(np.float32)
    ru = rx / (rw - 1.0)
    rv = 1.0 - ry / (rh - 1.0)
    dv = (rv - 0.5) * 2.0  # -1..+1 across ribbon width
    end_fade = np.clip(ru / 0.08, 0.0, 1.0) * np.clip((1.0 - ru) / 0.08, 0.0, 1.0)
    end_fade = end_fade * end_fade * (3.0 - 2.0 * end_fade)
    shimmer = 0.86 + 0.14 * np.sin(ru * 18.0 * math.pi)
    core_line = np.exp(-(dv / 0.15) ** 2)
    halo_glow = np.exp(-(dv / 0.52) ** 2) * 0.52
    alpha = np.clip((core_line * 0.96 + halo_glow * 0.58) * end_fade * shimmer, 0.0, 1.0)
    # Smoothly zero alpha at outer edges so zero seam
    alpha *= np.clip((1.0 - np.abs(dv)) / 0.12, 0.0, 1.0)
    rr_c = np.clip(255.0 * (0.94 + 0.06 * core_line), 0, 255).astype(np.uint8)
    rg_c = np.clip(186.0 + 62.0 * core_line, 0, 255).astype(np.uint8)
    rb_c = np.clip(78.0 + 128.0 * core_line, 0, 255).astype(np.uint8)
    ra_c = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    imgs["ripple"] = _save_and_load_img(tmp_dir, "tex_lake_ripple.png", np.stack([rr_c, rg_c, rb_c, ra_c], axis=-1), "sRGB", max_dim=160, webp_quality=66)

    # 4. Nocturnal Obsidian-Jade Lily Pad (256x256 sRGB)
    lh, lw = 256, 256
    ly, lx = np.mgrid[0:lh, 0:lw].astype(np.float32)
    lu = (lx / (lw - 1.0) - 0.5) * 2.0
    lv = (1.0 - ly / (lh - 1.0) - 0.5) * 2.0
    lr = np.sqrt(lu * lu + lv * lv)
    lang = np.arctan2(lv, lu)
    lvein = np.power(np.abs(np.cos(lang * 7.5 + np.sin(lr * 6.0) * 0.25)), 10.0) * np.clip(1.0 - lr * 0.6, 0.0, 1.0)
    rim_gold = np.exp(-((lr - 0.90) / 0.07) ** 2) * 0.35
    ln = _fbm_2d(lh, lw, octaves=3, base_freq=5.0, seed=303, tile_x=True, tile_y=True)
    lr_c = np.clip(12.0 + ln * 10.0 + lvein * 14.0 + rim_gold * 90.0, 0, 255).astype(np.uint8)
    lg_c = np.clip(30.0 + ln * 18.0 + lvein * 26.0 + rim_gold * 72.0, 0, 255).astype(np.uint8)
    lb_c = np.clip(38.0 + ln * 20.0 + lvein * 24.0 + rim_gold * 38.0, 0, 255).astype(np.uint8)
    imgs["pad"] = _save_and_load_img(tmp_dir, "tex_lotus_pad.png", np.stack([lr_c, lg_c, lb_c], axis=-1), "sRGB", max_dim=128, webp_quality=64)

    # 5. Midnight-Indigo Atmospheric Horizon Mountains (512x256 sRGB) — Matte, zero bright reflections
    mh, mw = 256, 512
    my, mx = np.mgrid[0:mh, 0:mw].astype(np.float32)
    mv = 1.0 - my / (mh - 1.0)  # 0=waterline base, 1=mountain ridge crest
    # Vertical alpine erosion gullies & misty gradient
    mn_broad = _fbm_2d(mh, mw, octaves=4, base_freq=6.0, seed=404, tile_x=True, tile_y=False)
    mn_gully = _fbm_2d(mh, mw, octaves=4, base_freq=18.0, seed=505, tile_x=True, tile_y=False)
    gully_shade = 0.78 + 0.30 * mn_broad + 0.16 * (mn_gully - 0.5)
    # Base misty horizon sapphire (22, 44, 88) -> mid deep midnight indigo (10, 22, 54) -> ridge subtle starlight tint (18, 36, 78)
    base_mist = np.exp(-((mv / 0.28) ** 1.5))
    crest_rim = np.clip((mv - 0.76) / 0.24, 0.0, 1.0) ** 1.8
    mr = (11.0 * gully_shade + base_mist * 16.0 + crest_rim * 14.0)
    mg = (22.0 * gully_shade + base_mist * 30.0 + crest_rim * 22.0)
    mb = (52.0 * gully_shade + base_mist * 48.0 + crest_rim * 40.0)
    mr = np.clip(mr, 0, 255).astype(np.uint8)
    mg = np.clip(mg, 0, 255).astype(np.uint8)
    mb = np.clip(mb, 0, 255).astype(np.uint8)
    imgs["mountain"] = _save_and_load_img(tmp_dir, "tex_lake_mountains.png", np.stack([mr, mg, mb], axis=-1), "sRGB", max_dim=256, webp_quality=64)

    # 6. Wispy Foothill Horizon Mist Veil (512x128 RGBA)
    sh, sw = 128, 512
    sy, sx = np.mgrid[0:sh, 0:sw].astype(np.float32)
    su = sx / (sw - 1.0)
    sv = 1.0 - sy / (sh - 1.0)
    sn1 = _fbm_2d(sh, sw, octaves=4, base_freq=5.0, seed=606, tile_x=True, tile_y=False)
    sn2 = _fbm_2d(sh, sw, octaves=3, base_freq=11.0, seed=707, tile_x=True, tile_y=False)
    cloud = np.clip((sn1 * 0.72 + sn2 * 0.28 - 0.26) * 1.9, 0.0, 1.0)
    vert_env = np.clip(np.sin(np.clip(sv, 0.0, 1.0) * math.pi), 0.0, 1.0) ** 1.45
    horiz_env = np.clip(su / 0.08, 0.0, 1.0) * np.clip((1.0 - su) / 0.08, 0.0, 1.0)
    m_alpha = np.clip(cloud * vert_env * horiz_env * 0.36, 0.0, 0.42)
    sr = np.clip(58.0 + sn2 * 28.0, 0, 255).astype(np.uint8)
    sg = np.clip(92.0 + sn2 * 38.0, 0, 255).astype(np.uint8)
    sb = np.clip(158.0 + sn2 * 44.0, 0, 255).astype(np.uint8)
    sa = np.clip(m_alpha * 255.0, 0, 255).astype(np.uint8)
    # Soft blur for painterly mist
    mist_pil = Image.fromarray(np.stack([sr, sg, sb, sa], axis=-1), mode="RGBA").filter(ImageFilter.GaussianBlur(radius=2.2))
    imgs["mist"] = _save_and_load_img(tmp_dir, "tex_lake_mist.png", np.array(mist_pil, dtype=np.uint8), "sRGB", max_dim=256, webp_quality=62)

    return imgs


# ============================================================
# MATERIAL BUILDER
# ============================================================
def _get_gltf_occlusion_group():
    grp = bpy.data.node_groups.get("glTF Material Output")
    if grp is None:
        grp = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        grp.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return grp


def make_pbr_mat(name, base_color=(1, 1, 1), metallic=0.0, roughness=0.5, coat=0.0, coat_rough=0.1,
                 tex_color=None, tex_emit=None, tex_orm=None, tex_normal=None, normal_strength=0.35,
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

    if tex_orm is not None:
        o_node = nt.nodes.new("ShaderNodeTexImage")
        o_node.image = tex_orm
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(o_node.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
        occ = nt.nodes.new("ShaderNodeGroup")
        occ.node_tree = _get_gltf_occlusion_group()
        nt.links.new(sep.outputs["Red"], occ.inputs["Occlusion"])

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
# UV-AWARE BMESH BUCKET
# ============================================================
class UVBucket:
    def __init__(self, name, material, origin=(0.0, 0.0, 0.0)):
        self.name = name
        self.material = material
        self.origin = Vector(origin)
        self.bm = bmesh.new()
        self.uv_layer = self.bm.loops.layers.uv.new("UVMap")

    def _loc(self, pt):
        return Vector(pt) - self.origin

    def add_quad(self, v0, v1, v2, v3, uv0, uv1, uv2, uv3, smooth=True):
        f = self.bm.faces.new([v0, v1, v2, v3])
        f.smooth = smooth
        for loop, uv in zip(f.loops, (uv0, uv1, uv2, uv3)):
            loop[self.uv_layer].uv = uv
        return f

    def add_tri(self, v0, v1, v2, uv0, uv1, uv2, smooth=True):
        f = self.bm.faces.new([v0, v1, v2])
        f.smooth = smooth
        for loop, uv in zip(f.loops, (uv0, uv1, uv2)):
            loop[self.uv_layer].uv = uv
        return f

    def add_arc_profile_tapered(self, profile_rz_uv, th_start_deg, th_end_deg, segs=64,
                                taper_deg=9.0, z_sink=SKIRT_Z, u_tiles=6.0, smooth=True):
        """Sweeps a closed (r, z, v_uv) profile along the stage arc, smoothly diving ends below water."""
        m = len(profile_rz_uv)
        rings = []
        u_vals = []
        for i in range(segs + 1):
            t = i / segs
            th = th_start_deg + (th_end_deg - th_start_deg) * t
            # Smooth dive at arc endpoints so there are never chopped edges in 360 orbit
            dist_end = min(abs(th - th_start_deg), abs(th_end_deg - th))
            if taper_deg > 0.0 and dist_end < taper_deg:
                s = dist_end / taper_deg
                dive = s * s * (3.0 - 2.0 * s)
            else:
                dive = 1.0
            ring = []
            for r, z, _ in profile_rz_uv:
                z_cur = z_sink + (z - z_sink) * dive
                x, y = arc_xy(r, th)
                ring.append(self.bm.verts.new(self._loc((x, y, z_cur))))
            rings.append(ring)
            u_vals.append(t * u_tiles)

        for i in range(segs):
            rA, rB = rings[i], rings[i + 1]
            uA, uB = u_vals[i], u_vals[i + 1]
            for j in range(m):
                jn = (j + 1) % m
                v0 = profile_rz_uv[j][2]
                v1 = profile_rz_uv[jn][2]
                # Outward normal orientation
                self.add_quad(rA[j], rA[jn], rB[jn], rB[j],
                              (uA, v0), (uA, v1), (uB, v1), (uB, v0), smooth=smooth)

        # End caps
        f0 = self.bm.faces.new(list(reversed(rings[0])))
        f1 = self.bm.faces.new(rings[-1])
        f0.smooth = False
        f1.smooth = False

    def add_ripple_ribbon(self, r_center, half_width, z_pos, th_start_deg, th_end_deg, segs=72):
        """Ultra-delicate flat curved glowing ripple ribbon with feathered UV alpha (v=0..1 across width)."""
        in_vs, out_vs = [], []
        for i in range(segs + 1):
            t = i / segs
            th = th_start_deg + (th_end_deg - th_start_deg) * t
            # Subtle organic width modulation
            w_mod = half_width * (0.92 + 0.14 * math.sin(t * math.pi * 6.0))
            xi, yi = arc_xy(r_center - w_mod, th)
            xo, yo = arc_xy(r_center + w_mod, th)
            in_vs.append(self.bm.verts.new(self._loc((xi, yi, z_pos))))
            out_vs.append(self.bm.verts.new(self._loc((xo, yo, z_pos))))
        for i in range(segs):
            u0 = i / segs
            u1 = (i + 1) / segs
            # Upward facing normal (+Z)
            self.add_quad(in_vs[i], out_vs[i], out_vs[i + 1], in_vs[i + 1],
                          (u0, 0.0), (u0, 1.0), (u1, 1.0), (u1, 0.0), smooth=True)

    def add_lotus_halo_ripple(self, cx, cy, z_pos, r_in, r_out, segs=24):
        """Closed circular feathered golden ripple halo hugging each floating lotus pad."""
        in_vs, out_vs = [], []
        for i in range(segs):
            a = 2.0 * math.pi * i / segs
            ca, sa = math.cos(a), math.sin(a)
            in_vs.append(self.bm.verts.new(self._loc((cx + ca * r_in, cy + sa * r_in, z_pos))))
            out_vs.append(self.bm.verts.new(self._loc((cx + ca * r_out, cy + sa * r_out, z_pos))))
        for i in range(segs):
            inext = (i + 1) % segs
            # Use mid-U (0.2..0.8) so closed ring avoids endpoint fade in tex_lake_ripple
            u0 = 0.2 + 0.6 * (i / segs)
            u1 = 0.2 + 0.6 * ((i + 1) / segs)
            self.add_quad(in_vs[i], out_vs[i], out_vs[inext], in_vs[inext],
                          (u0, 0.0), (u0, 1.0), (u1, 1.0), (u1, 0.0), smooth=True)

    def add_lily_pad(self, cx, cy, z_top, radius, rot_z=0.0, segs=18):
        """Sculpted dark obsidian-jade floating lily pad with slight rim lip and botanical V-notch."""
        z_bot = z_top - 0.024
        center_v = self.bm.verts.new(self._loc((cx, cy, z_top - 0.004)))
        top_ring, bot_ring = [], []
        # Small subtle botanical V-notch spanning 22 deg
        span = 2.0 * math.pi - math.radians(22.0)
        start_a = rot_z + math.radians(11.0)
        for i in range(segs + 1):
            t = i / segs
            a = start_a + span * t
            # Slight organic undulation on edge
            rm = radius * (0.97 + 0.03 * math.sin(t * math.pi * 6.0))
            ca, sa = math.cos(a), math.sin(a)
            top_ring.append((
                self.bm.verts.new(self._loc((cx + ca * rm, cy + sa * rm, z_top + 0.003 * math.sin(t * math.pi * 4.0)))),
                (0.5 + 0.48 * ca, 0.5 + 0.48 * sa),
            ))
            bot_ring.append((
                self.bm.verts.new(self._loc((cx + ca * rm * 0.96, cy + sa * rm * 0.96, z_bot))),
                (0.5 + 0.45 * ca, 0.5 + 0.45 * sa),
            ))
        for i in range(segs):
            vt0, uv0 = top_ring[i]
            vt1, uv1 = top_ring[i + 1]
            vb0, _ = bot_ring[i]
            vb1, _ = bot_ring[i + 1]
            self.add_tri(center_v, vt0, vt1, (0.5, 0.5), uv0, uv1, smooth=True)
            self.add_quad(vb0, vb1, vt1, vt0, uv0, uv1, uv1, uv0, smooth=True)

    def add_sculpted_lotus_petal(self, cx, cy, cz, angle_rad, length, width,
                                 pitch_base, pitch_mid, pitch_tip, cup_depth, keel_lift=0.0):
        """
        True curved, pointed, transversely cupped organic lotus petal (13 verts, 16 tris).
        Longitudinal S-curve (base -> cupped belly -> upturned/pointed acuminate tip)
        + Transverse bowl cupping across width + clean botanical UVs (u=0..1, v=0..1).
        """
        ca, sa = math.cos(angle_rad), math.sin(angle_rad)
        tx, ty = -sa, ca  # local tangent across petal width

        def pt_at(s_len, s_wid):
            # Longitudinal radial & height curve
            # Integrate smooth spline profile along s_len in [0, 1]
            if s_len <= 0.5:
                t = s_len * 2.0
                elev = pitch_base * (1.0 - t) + pitch_mid * t
            else:
                t = (s_len - 0.5) * 2.0
                elev = pitch_mid * (1.0 - t) + pitch_tip * t
            rad_dist = length * s_len * math.cos(elev * 0.72)
            # Graceful cupped longitudinal arch + gentle acuminate tip curl
            z_curve = length * (
                math.sin(pitch_base) * s_len * (1.0 - s_len) * 0.45 +
                math.sin(pitch_mid) * (s_len ** 1.15) * 0.65 +
                math.sin(pitch_tip) * (s_len ** 2.4) * 0.42
            )
            # Transverse profile: wide belly around s_len=0.48, sharp acuminate tip at 1.0
            half_w = width * 0.5 * math.sin(math.pi * (s_len ** 0.78))
            w_off = s_wid * half_w
            # Transverse bowl cupping (edges curve UP and slightly inward toward lotus heart!)
            cup_z = cup_depth * (s_wid * s_wid) * math.sin(math.pi * s_len)
            keel_z = -keel_lift * (1.0 - abs(s_wid)) * math.sin(math.pi * s_len)
            cup_r = -cup_depth * 0.25 * (s_wid * s_wid) * math.sin(math.pi * s_len)

            r_tot = rad_dist + cup_r
            px = cx + ca * r_tot + tx * w_off
            py = cy + sa * r_tot + ty * w_off
            pz = cz + z_curve + cup_z + keel_z
            return self.bm.verts.new(self._loc((px, py, pz)))

        # 5 longitudinal rows: 1 -> 3 -> 5 -> 3 -> 1
        v_base = pt_at(0.02, 0.0)
        r1 = [pt_at(0.24, -0.82), pt_at(0.24, 0.0), pt_at(0.24, 0.82)]
        r2 = [pt_at(0.52, -1.0), pt_at(0.52, -0.48), pt_at(0.52, 0.0), pt_at(0.52, 0.48), pt_at(0.52, 1.0)]
        r3 = [pt_at(0.78, -0.78), pt_at(0.78, 0.0), pt_at(0.78, 0.78)]
        v_tip = pt_at(1.0, 0.0)

        # UVs matching tex_lotus_petal
        uv_base = (0.5, 0.02)
        uv_r1 = [(0.12, 0.24), (0.5, 0.24), (0.88, 0.24)]
        uv_r2 = [(0.02, 0.52), (0.26, 0.52), (0.5, 0.52), (0.74, 0.52), (0.98, 0.52)]
        uv_r3 = [(0.15, 0.78), (0.5, 0.78), (0.85, 0.78)]
        uv_tip = (0.5, 0.99)

        # Row 0 -> Row 1 (2 tris)
        self.add_tri(v_base, r1[0], r1[1], uv_base, uv_r1[0], uv_r1[1], smooth=True)
        self.add_tri(v_base, r1[1], r1[2], uv_base, uv_r1[1], uv_r1[2], smooth=True)
        # Row 1 -> Row 2 (2 outer tris + 2 quads = 6 tris)
        self.add_tri(r1[0], r2[0], r2[1], uv_r1[0], uv_r2[0], uv_r2[1], smooth=True)
        self.add_quad(r1[0], r2[1], r2[2], r1[1], uv_r1[0], uv_r2[1], uv_r2[2], uv_r1[1], smooth=True)
        self.add_quad(r1[1], r2[2], r2[3], r1[2], uv_r1[1], uv_r2[2], uv_r2[3], uv_r1[2], smooth=True)
        self.add_tri(r1[2], r2[3], r2[4], uv_r1[2], uv_r2[3], uv_r2[4], smooth=True)
        # Row 2 -> Row 3 (2 outer tris + 2 quads = 6 tris)
        self.add_tri(r2[0], r3[0], r2[1], uv_r2[0], uv_r3[0], uv_r2[1], smooth=True)
        self.add_quad(r2[1], r3[0], r3[1], r2[2], uv_r2[1], uv_r3[0], uv_r3[1], uv_r2[2], smooth=True)
        self.add_quad(r2[2], r3[1], r3[2], r2[3], uv_r2[2], uv_r3[1], uv_r3[2], uv_r2[3], smooth=True)
        self.add_tri(r2[3], r3[2], r2[4], uv_r2[3], uv_r3[2], uv_r2[4], smooth=True)
        # Row 3 -> Tip (2 tris)
        self.add_tri(r3[0], v_tip, r3[1], uv_r3[0], uv_tip, uv_r3[1], smooth=True)
        self.add_tri(r3[1], v_tip, r3[2], uv_r3[1], uv_tip, uv_r3[2], smooth=True)

    def add_museum_lotus(self, cx, cy, cz, radius, rot_z=0.0, hero=False):
        """Organically cupped sacred lotus flower (3-tier hero, compact 2-tier distant)."""
        if hero:
            tiers = [
                (8, radius * 0.14, radius * 0.94, radius * 0.44, -0.08, 0.16, 0.34, radius * 0.11, 0.008),
                (7, radius * 0.11, radius * 0.78, radius * 0.38,  0.14, 0.46, 0.62, radius * 0.12, 0.022),
                (5, radius * 0.07, radius * 0.56, radius * 0.30,  0.42, 0.86, 0.74, radius * 0.10, 0.036),
            ]
        else:
            tiers = [
                (6, radius * 0.13, radius * 0.92, radius * 0.46, -0.06, 0.18, 0.36, radius * 0.11, 0.008),
                (5, radius * 0.09, radius * 0.70, radius * 0.38,  0.22, 0.58, 0.68, radius * 0.11, 0.024),
            ]
        for ti, (n_p, r0, plen, pwid, pb, pm, pt, cup, zoff) in enumerate(tiers):
            phase = rot_z + ti * (math.pi / n_p) + ti * 0.21
            for k in range(n_p):
                ang = phase + 2.0 * math.pi * k / n_p
                var = 0.95 + 0.09 * math.sin(k * 2.7 + ti * 1.9)
                bx = cx + math.cos(ang) * r0
                by = cy + math.sin(ang) * r0
                self.add_sculpted_lotus_petal(
                    bx, by, cz + zoff, ang,
                    plen * var, pwid * (0.96 + 0.08 * math.cos(k * 1.9)),
                    pb, pm, pt * (0.95 + 0.08 * math.sin(k * 3.1)),
                    cup, keel_lift=radius * 0.022,
                )

    def add_lotus_core_and_stamens(self, cx, cy, cz, radius, hero=False):
        """Sculpted glowing golden-amber lotus heart orb + delicate curved stamens on hero lotuses."""
        prof = [
            (0.0, 0.0),
            (radius * 0.22, radius * 0.10),
            (radius * 0.21, radius * 0.24),
            (0.0, radius * 0.34),
        ]
        segs = 10 if hero else 6
        rings = []
        for r, z in prof:
            if r < 1e-5:
                rings.append([self.bm.verts.new(self._loc((cx, cy, cz + z)))])
            else:
                ring = []
                for s in range(segs):
                    a = 2.0 * math.pi * s / segs
                    ring.append(self.bm.verts.new(self._loc((cx + math.cos(a) * r, cy + math.sin(a) * r, cz + z))))
                rings.append(ring)
        for i in range(len(rings) - 1):
            rA, rB = rings[i], rings[i + 1]
            vA = i / (len(rings) - 1)
            vB = (i + 1) / (len(rings) - 1)
            if len(rA) == 1:
                for s in range(segs):
                    sn = (s + 1) % segs
                    self.add_tri(rA[0], rB[s], rB[sn], (0.5, vA), (s / segs, vB), ((s + 1) / segs, vB))
            elif len(rB) == 1:
                for s in range(segs):
                    sn = (s + 1) % segs
                    self.add_tri(rA[s], rA[sn], rB[0], (s / segs, vA), ((s + 1) / segs, vA), (0.5, vB))
            else:
                for s in range(segs):
                    sn = (s + 1) % segs
                    self.add_quad(rA[s], rA[sn], rB[sn], rB[s],
                                  (s / segs, vA), ((s + 1) / segs, vA), ((s + 1) / segs, vB), (s / segs, vB))

        if not hero:
            return
        n_stamens = 8
        for k in range(n_stamens):
            a = 2.0 * math.pi * k / n_stamens + 0.17
            ca, sa = math.cos(a), math.sin(a)
            tx, ty = -sa, ca
            r0, r1, r2 = radius * 0.17, radius * 0.29, radius * 0.34
            z0, z1, z2 = cz + radius * 0.08, cz + radius * 0.25, cz + radius * 0.38
            rad_f, rad_tip = radius * 0.016, radius * 0.028
            pts = [
                (cx + ca * r0, cy + sa * r0, z0, rad_f),
                (cx + ca * r1, cy + sa * r1, z1, rad_f * 0.85),
                (cx + ca * r2, cy + sa * r2, z2, rad_tip),
            ]
            f_rings = []
            for px, py, pz, rf in pts:
                f_rings.append([
                    self.bm.verts.new(self._loc((px + ca * rf, py + sa * rf, pz))),
                    self.bm.verts.new(self._loc((px + tx * rf, py + ty * rf, pz))),
                    self.bm.verts.new(self._loc((px - ca * rf, py - sa * rf, pz))),
                    self.bm.verts.new(self._loc((px - tx * rf, py - ty * rf, pz))),
                ])
            for ri in range(len(f_rings) - 1):
                a_r, b_r = f_rings[ri], f_rings[ri + 1]
                for s in range(4):
                    sn = (s + 1) % 4
                    self.add_quad(a_r[s], a_r[sn], b_r[sn], b_r[s], (0.5, 0.2), (0.5, 0.2), (0.5, 0.9), (0.5, 0.9))
            tip_v = self.bm.verts.new(self._loc((cx + ca * (r2 + rad_tip * 0.4), cy + sa * (r2 + rad_tip * 0.4), z2 + rad_tip * 1.2)))
            for s in range(4):
                sn = (s + 1) % 4
                self.add_tri(f_rings[-1][s], f_rings[-1][sn], tip_v, (0.5, 0.9), (0.5, 0.9), (0.5, 1.0))

    def add_sculpted_mountain_ring(self, r_ridge, depth_front, depth_back, th_start_deg, th_end_deg,
                                   height_fn, segs_u=80, segs_v=7, u_tiles=2.0):
        """
        Smooth, multi-ridged organic displaced terrain ring (NEVER jagged angular triangles!).
        Builds continuous smooth slopes rising from waterline to sinuous alpine ridgeline and back down.
        """
        # Front slope rows: iv = 0 (front base) .. segs_v (ridge peak) .. 2*segs_v (back base)
        total_v = segs_v * 2
        grid = []
        v_uvs = []
        for iv in range(total_v + 1):
            row = []
            if iv <= segs_v:
                s = iv / segs_v  # 0 at front shore -> 1 at peak ridge
                # Concave-to-convex natural alpine slope profile
                h_fac = math.sin(s * math.pi * 0.5) ** 1.18
                r_fac = -(1.0 - s) * depth_front
                v_uv = h_fac
            else:
                s = (iv - segs_v) / segs_v  # 0 at ridge -> 1 at back base
                h_fac = math.cos(s * math.pi * 0.5) ** 1.18
                r_fac = s * depth_back
                v_uv = h_fac
            v_uvs.append(v_uv)
            for iu in range(segs_u + 1):
                tu = iu / segs_u
                th = th_start_deg + (th_end_deg - th_start_deg) * tu
                # Smooth fade-down to waterline at the extreme horizon ends
                end_t = min(tu, 1.0 - tu)
                end_env = min(1.0, end_t / 0.08)
                end_env = end_env * end_env * (3.0 - 2.0 * end_env)
                peak_h = height_fn(th) * end_env
                # Subtle organic lateral buttress ribs sweeping down the mountain face
                rib = 0.0
                if 0 < iv < total_v:
                    slope_env = math.sin(h_fac * math.pi)
                    rib = slope_env * (
                        0.28 * math.sin(math.radians(th) * 9.0 + h_fac * 1.4) +
                        0.16 * math.cos(math.radians(th) * 17.0 - h_fac * 2.1)
                    )
                r_cur = r_ridge + r_fac + rib
                z_cur = SKIRT_Z + (peak_h - SKIRT_Z) * h_fac
                # Subtle secondary ridge undulation along mid-slope
                if iv < segs_v and iv > 0:
                    z_cur += 0.10 * math.sin(h_fac * math.pi) * math.sin(math.radians(th) * 13.0 + 0.8) * end_env
                x, y = arc_xy(r_cur, th)
                row.append(self.bm.verts.new(self._loc((x, y, z_cur))))
            grid.append(row)

        for iv in range(total_v):
            for iu in range(segs_u):
                u0 = (iu / segs_u) * u_tiles
                u1 = ((iu + 1) / segs_u) * u_tiles
                v0 = v_uvs[iv]
                v1 = v_uvs[iv + 1]
                self.add_quad(
                    grid[iv][iu], grid[iv][iu + 1], grid[iv + 1][iu + 1], grid[iv + 1][iu],
                    (u0, v0), (u1, v0), (u1, v1), (u0, v1), smooth=True,
                )

    def add_mist_veil(self, r_mist, z_bot, z_top, th_start_deg, th_end_deg, segs_u=56, segs_v=4):
        """Undulating ethereal translucent mist veil curtain floating along mountain foothills."""
        grid = []
        for iv in range(segs_v + 1):
            tv = iv / segs_v
            row = []
            for iu in range(segs_u + 1):
                tu = iu / segs_u
                th = th_start_deg + (th_end_deg - th_start_deg) * tu
                wave_r = 0.22 * math.sin(tu * math.pi * 7.0 + tv * 1.5)
                wave_z = 0.14 * math.sin(tu * math.pi * 5.0 + 0.6) * tv
                x, y = arc_xy(r_mist + wave_r, th)
                z = z_bot + (z_top - z_bot) * tv + wave_z
                row.append(self.bm.verts.new(self._loc((x, y, z))))
            grid.append(row)
        for iv in range(segs_v):
            for iu in range(segs_u):
                u0, u1 = iu / segs_u, (iu + 1) / segs_u
                v0, v1 = iv / segs_v, (iv + 1) / segs_v
                self.add_quad(
                    grid[iv][iu], grid[iv][iu + 1], grid[iv + 1][iu + 1], grid[iv + 1][iu],
                    (u0, v0), (u1, v0), (u1, v1), (u0, v1), smooth=True,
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
        export_draco_texcoord_quantization=11,
    )
    bpy.ops.export_scene.gltf(**kwargs)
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
# BUILD MIRROR STAR LAKE (镜星海)
# ============================================================
def build_mirror_lake(render_dir=None):
    clear_scene()
    with tempfile.TemporaryDirectory() as tmp_dir:
        tex = generate_lake_textures(tmp_dir)

        # 8 curated PBR materials (1 mesh = 1 material = 8 draw calls total)
        m_obs = make_pbr_mat(
            "Mat_ObsidianMarble", base_color=(0.06, 0.08, 0.13),
            metallic=0.22, roughness=0.14, coat=0.72, coat_rough=0.06,
            tex_color=tex["obsidian"], tex_orm=tex["obsidian_orm"],
            tex_normal=tex["obsidian_nrm"], normal_strength=0.35,
        )
        m_gold = make_pbr_mat(
            "Mat_ChampagneGoldTrim", base_color=(1.0, 0.84, 0.46),
            metallic=0.92, roughness=0.15, coat=0.25,
            emission=(1.0, 0.82, 0.38), emission_strength=1.95,
        )
        m_pad = make_pbr_mat(
            "Mat_ObsidianLotusPad", base_color=(0.08, 0.17, 0.20),
            metallic=0.10, roughness=0.32, coat=0.45, coat_rough=0.14,
            tex_color=tex["pad"],
        )
        m_ripple = make_pbr_mat(
            "Mat_LakeGoldenRipple", base_color=(1.0, 0.88, 0.52),
            metallic=0.35, roughness=0.16,
            tex_color=tex["ripple"], tex_emit=tex["ripple"], emission_strength=2.85,
            alpha_blend=True, double_sided=True,
        )
        m_petal = make_pbr_mat(
            "Mat_LotusPetal", base_color=(1.0, 0.90, 0.93),
            metallic=0.0, roughness=0.24, coat=0.22, coat_rough=0.16,
            tex_color=tex["petal_col"], tex_emit=tex["petal_emit"], emission_strength=1.95,
            double_sided=True,
        )
        m_core = make_pbr_mat(
            "Mat_LotusCoreGlow", base_color=(1.0, 0.84, 0.36),
            metallic=0.12, roughness=0.16,
            emission=(1.0, 0.74, 0.26), emission_strength=4.20,
        )
        m_mtn = make_pbr_mat(
            "Mat_MidnightMountains", base_color=(0.10, 0.18, 0.36),
            metallic=0.0, roughness=0.92, coat=0.0,
            tex_color=tex["mountain"], tex_emit=tex["mountain"], emission_strength=0.28,
        )
        m_mist = make_pbr_mat(
            "Mat_LakeHorizonMist", base_color=(0.30, 0.48, 0.82),
            metallic=0.0, roughness=0.90,
            tex_color=tex["mist"], tex_emit=tex["mist"], emission_strength=0.64,
            alpha_blend=True, double_sided=True,
        )

        b_obs = UVBucket("LakeObsidianDais", m_obs)
        b_gld = UVBucket("LakeGoldInlay", m_gold)
        b_pad = UVBucket("LakeLotusPads", m_pad)
        # Animated / named nodes
        b_rip = UVBucket("LakeRipples", m_ripple, origin=(0.0, 0.0, WATER_Z + 0.006))
        b_lot = UVBucket("LotusLanterns", m_petal, origin=(0.0, 6.2, WATER_Z + 0.04))
        b_cor = UVBucket("LotusCores", m_core, origin=(0.0, 6.2, WATER_Z + 0.10))
        b_mtn = UVBucket("LakeMountains", m_mtn, origin=(0.0, 12.8, 0.5))
        b_mst = UVBucket("LakeHorizonMist", m_mist, origin=(0.0, 11.4, 0.25))

        # ------------------------------------------------------------
        # 1. Sculpted Stepped Dark Obsidian Dais Skirt (r = 4.82..5.28m)
        #    + Inlaid Double Champagne-Gold Trim Rings
        # ------------------------------------------------------------
        # Stepped chamfered obsidian marble profile (r, z, v_uv)
        dais_prof = [
            (4.82, SKIRT_Z, 0.00),
            (4.82, -0.088, 0.14),
            (4.85, -0.072, 0.22),
            (4.86,  0.026, 0.44),
            (4.90,  0.048, 0.52),
            (5.19,  0.048, 0.72),
            (5.24,  0.024, 0.80),
            (5.26, -0.070, 0.92),
            (5.28, -0.088, 0.96),
            (5.28, SKIRT_Z, 1.00),
        ]
        b_obs.add_arc_profile_tapered(dais_prof, -108.0, 108.0, segs=72, taper_deg=9.0, u_tiles=7.0, smooth=True)

        # Upper inlaid inner champagne-gold rim bezel (razor-crisp glow along top edge!)
        gold_top_in = [
            (4.865, 0.028, 0.0), (4.888, 0.055, 0.35), (4.922, 0.055, 0.65), (4.922, 0.036, 1.0),
        ]
        b_gld.add_arc_profile_tapered(gold_top_in, -107.0, 107.0, segs=72, taper_deg=8.5, u_tiles=8.0, smooth=True)

        # Upper inlaid outer champagne-gold rim bezel
        gold_top_out = [
            (5.168, 0.036, 0.0), (5.172, 0.055, 0.35), (5.208, 0.055, 0.65), (5.238, 0.026, 1.0),
        ]
        b_gld.add_arc_profile_tapered(gold_top_out, -107.0, 107.0, segs=72, taper_deg=8.5, u_tiles=8.0, smooth=True)

        # Lower waterline glowing champagne-gold skirt trim (inner & outer edges kissing water!)
        gold_bot_in = [
            (4.808, -0.112, 0.0), (4.812, -0.082, 0.45), (4.842, -0.082, 0.75), (4.840, -0.112, 1.0),
        ]
        b_gld.add_arc_profile_tapered(gold_bot_in, -107.0, 107.0, segs=72, taper_deg=8.5, u_tiles=8.0, smooth=True)

        gold_bot_out = [
            (5.252, -0.112, 0.0), (5.256, -0.082, 0.45), (5.288, -0.082, 0.75), (5.292, -0.112, 1.0),
        ]
        b_gld.add_arc_profile_tapered(gold_bot_out, -107.0, 107.0, segs=72, taper_deg=8.5, u_tiles=8.0, smooth=True)

        # ------------------------------------------------------------
        # 2. LakeRipples: 3 Ultra-Delicate Tapered Golden Concentric Ripple Rings
        # ------------------------------------------------------------
        for r_rip, hw_rip, th_lim, z_off in [
            (5.52, 0.055, 106.0, 0.006),
            (6.28, 0.048, 105.0, 0.005),
            (7.12, 0.042, 103.5, 0.004),
        ]:
            b_rip.add_ripple_ribbon(r_rip, hw_rip, WATER_Z + z_off, -th_lim, th_lim, segs=76)

        # ------------------------------------------------------------
        # 3. 24 Museum-Grade Sculpted Floating Lotus Lanterns
        #    (2 Hero framing lotuses right in player view + natural receding lake arcs)
        # ------------------------------------------------------------
        lotus_specs = [
            # (radius, theta_deg, lotus_radius, is_hero)
            # 2 HERO near-left & near-right lotuses framed dramatically in default player camera!
            (5.96, -44.0, 0.56, True),
            (5.98, +44.5, 0.56, True),
            # 2 secondary foreground flank hero lotuses (shine in stage panorama & orbit)
            (5.88, -75.0, 0.48, True),
            (5.92, +76.0, 0.48, True),
            # 2 outer wing foreground lotuses (cleanly inside front corridor clearance)
            (6.25, -95.0, 0.42, False),
            (6.28, +94.5, 0.42, False),
            # Mid-lake graceful organic constellation (10 lotuses)
            (6.82, -55.0, 0.39, False),
            (6.74, +57.5, 0.38, False),
            (6.62, -27.5, 0.36, False),
            (6.72, +30.5, 0.35, False),
            (7.85, -39.5, 0.33, False),
            (7.72, +42.0, 0.32, False),
            (7.92, -16.5, 0.30, False),
            (8.16, +18.0, 0.29, False),
            (7.75, -71.5, 0.34, False),
            (7.88, +73.0, 0.33, False),
            # Distant starry horizon constellation (8 lotuses tapering gracefully)
            (9.45, -49.5, 0.25, False),
            (9.68, +46.5, 0.24, False),
            (9.88, -28.5, 0.23, False),
            (9.55, +26.5, 0.24, False),
            (10.28, -11.5, 0.22, False),
            (10.48, +13.0, 0.21, False),
            (10.75, -63.5, 0.22, False),
            (10.65, +65.5, 0.22, False),
        ]
        assert len(lotus_specs) == 24
        for li, (r_l, th_l, rad_l, is_hero) in enumerate(lotus_specs):
            xl, yl = arc_xy(r_l, th_l)
            rot_z = li * 0.785 + (0.35 if li % 2 else -0.22)
            # Subtle obsidian-jade lily pad resting flush on water
            b_pad.add_lily_pad(xl, yl, WATER_Z + 0.014, rad_l * 1.06, rot_z=rot_z + 1.1, segs=18 if is_hero else 14)
            # Feathered golden ripple ring cradling the lotus on the water
            b_rip.add_lotus_halo_ripple(xl, yl, WATER_Z + 0.005, rad_l * 0.98, rad_l * 1.38, segs=22 if is_hero else 16)
            # 3-tier sculpted cupped lotus petals + glowing amber core & stamens
            b_lot.add_museum_lotus(xl, yl, WATER_Z + 0.018, rad_l, rot_z=rot_z, hero=is_hero)
            b_cor.add_lotus_core_and_stamens(xl, yl, WATER_Z + 0.032, rad_l, hero=is_hero)

        # ------------------------------------------------------------
        # 4. LakeMountains: Smooth Multi-Ridged Organic Alpine Horizon Rings (R = 12.2..14.8m)
        #    Higher majestic ranges framing left/right, serene saddle at center for Milky Way!
        # ------------------------------------------------------------
        def near_ridge_h(th_deg):
            a = math.radians(th_deg)
            # Low serene valley behind piano center, rolling foothills outward
            valley = 0.68 + 0.72 * (1.0 - math.exp(-(th_deg / 36.0) ** 2))
            peaks = (
                0.52 * math.exp(-((th_deg + 54.0) / 14.0) ** 2) +
                0.38 * math.exp(-((th_deg + 24.0) / 11.0) ** 2) +
                0.48 * math.exp(-((th_deg - 58.0) / 15.0) ** 2) +
                0.34 * math.exp(-((th_deg - 28.0) / 12.0) ** 2) +
                0.24 * math.exp(-((th_deg + 82.0) / 12.0) ** 2) +
                0.26 * math.exp(-((th_deg - 80.0) / 12.0) ** 2)
            )
            undul = 0.12 * math.sin(a * 7.0 + 0.4) + 0.07 * math.cos(a * 13.0 - 0.9)
            return max(0.35, valley + peaks + undul)

        def far_ridge_h(th_deg):
            a = math.radians(th_deg)
            # Sweeping alpine silhouette matching ref_02: majestic left/right peaks, peaceful center gap
            valley = 1.05 + 1.15 * (1.0 - math.exp(-(th_deg / 42.0) ** 2))
            peaks = (
                1.18 * math.exp(-((th_deg + 48.0) / 14.5) ** 2) +
                0.65 * math.exp(-((th_deg + 74.0) / 13.0) ** 2) +
                0.48 * math.exp(-((th_deg + 16.0) / 10.5) ** 2) +
                1.10 * math.exp(-((th_deg - 52.0) / 15.0) ** 2) +
                0.68 * math.exp(-((th_deg - 78.0) / 13.5) ** 2) +
                0.45 * math.exp(-((th_deg - 20.0) / 11.0) ** 2)
            )
            undul = 0.16 * math.sin(a * 6.0 - 0.5) + 0.09 * math.cos(a * 11.0 + 1.1) + 0.05 * math.sin(a * 19.0)
            return max(0.55, valley + peaks + undul)

        b_mtn.add_sculpted_mountain_ring(
            r_ridge=12.65, depth_front=0.95, depth_back=0.80,
            th_start_deg=-96.0, th_end_deg=96.0,
            height_fn=near_ridge_h, segs_u=68, segs_v=5, u_tiles=2.0,
        )
        b_mtn.add_sculpted_mountain_ring(
            r_ridge=14.35, depth_front=1.15, depth_back=0.90,
            th_start_deg=-96.5, th_end_deg=96.5,
            height_fn=far_ridge_h, segs_u=78, segs_v=6, u_tiles=2.0,
        )

        # Wispy translucent mist ribbon along mountain foothills
        b_mst.add_mist_veil(11.65, WATER_Z + 0.01, 0.92, -95.0, 95.0, segs_u=54, segs_v=4)

        # Finalize all buckets (preserve double-sided/open petal & mist normals carefully; drop unused UVs on solid PBR!)
        b_obs.finalize(recalc_normals=True)
        b_gld.finalize(recalc_normals=True, keep_uv=False)
        b_pad.finalize(recalc_normals=True)
        b_rip.finalize(recalc_normals=False)
        b_lot.finalize(recalc_normals=False)
        b_cor.finalize(recalc_normals=True, keep_uv=False)
        b_mtn.finalize(recalc_normals=True)
        b_mst.finalize(recalc_normals=False)

        out_path = os.path.join(OUT_DIR, "mirror_lake.glb")
        stats = audit_and_export(
            out_path,
            "Mirror Star Lake (镜星海)",
            required_nodes=["LakeRipples", "LotusLanterns", "LotusCores", "LakeMountains"],
            max_kb=280,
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

    # Moody starry midnight world
    world = bpy.data.worlds.new("PreviewWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.018, 0.042, 0.115, 1.0)
        bg.inputs["Strength"].default_value = 0.85

    # Temporary reflective dark sapphire mirror lake plane + inner dais placeholder for scale context
    bpy.ops.mesh.primitive_circle_add(vertices=64, radius=16.0, fill_type="NGON", location=(0, 0, WATER_Z - 0.002))
    water = bpy.context.active_object
    m_w = make_pbr_mat("PreviewWater", (0.025, 0.065, 0.175), metallic=0.35, roughness=0.08, coat=0.8)
    water.data.materials.append(m_w)

    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=2.68, depth=0.11, location=(0, 0, -0.058))
    dais = bpy.context.active_object
    m_d = make_pbr_mat("PreviewDais", (0.04, 0.055, 0.095), metallic=0.35, roughness=0.18, coat=0.6)
    dais.data.materials.append(m_d)

    # Rough grand piano silhouette block at center (for exact framing check!)
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, 0.15, 0.82))
    piano_ref = bpy.context.active_object
    piano_ref.scale = (0.76, 0.92, 0.52)
    m_p = make_pbr_mat("PreviewPiano", (0.02, 0.02, 0.03), metallic=0.15, roughness=0.12, coat=0.9)
    piano_ref.data.materials.append(m_p)

    # Preview lighting approximating Three.js Mirror Lake rig
    def add_light(name, ltype, loc, energy, color, rot=(0, 0, 0)):
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        lo.rotation_euler = rot
        bpy.context.collection.objects.link(lo)

    add_light("Key", "SUN", (3.5, -4.4, 6.0), 1.8, (0.88, 0.93, 1.0), (math.radians(48), 0, math.radians(-35)))
    add_light("WarmL", "POINT", (-4.2, 4.2, 1.2), 180.0, (1.0, 0.72, 0.36))
    add_light("WarmR", "POINT", (4.2, 4.2, 1.2), 180.0, (1.0, 0.72, 0.36))
    add_light("RimBack", "POINT", (0.0, 8.5, 4.2), 260.0, (0.48, 0.68, 1.0))

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    def look_at(cam, pos_gl, target_gl, fov_v_deg=39.0):
        # Convert Three.js world coords (x, y, z) to Blender venue-local (x, -z, y - STAGE_Y)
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
        ("mirror_lake_player.png", (0.0, 1.66, 5.12), (0.0, 0.24, -0.06), 39.0),
        ("mirror_lake_stage.png", (3.10, 1.58, 3.85), (0.0, 0.36, -0.20), 39.0),
        ("mirror_lake_lotus_closeup.png", (-2.65, 0.42, -2.55), (-4.14, -0.52, -4.28), 34.0),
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
    build_mirror_lake(render_dir=r_dir)
