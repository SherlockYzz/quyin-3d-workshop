"""
Blender 5.2+ Museum-Grade 3D Builder for All 8 Concert Instruments:
  1. assets/grand_piano.glb  (88-key open upright, exposed action, three pedals and adjustable artist bench)
  2. assets/harp_lyre.glb    (28-string Concert Pedal Harp, fluted gilded pillar, mahogany/spruce soundbox, 7 pedals)
  3. assets/violin.glb       (Stradivari 4/4 Concert Violin & Pernambuco Bow)
  4. assets/dizi.glb         (6-Hole Bitter-Bamboo Chinese Dizi & Rosewood Display Stand)
  5. assets/guitar.glb       (Black-Gold Les Paul Custom Electric Guitar)
  6. assets/guzheng.glb      (21-string Masterwork Chinese Guzheng, arched paulownia deck, rosewood ends, S-bridges)
  7. assets/french_horn.glb  (Symphonic Double French Horn on Concert Stand, rotary valves, leather guard)
  8. assets/drum_kit.glb     (5-Piece Concert Acoustic Drum Kit + 4 B20 Bronze Cymbals)

Run:
  blender --background --python build_3d_instruments.py
  blender --background --python build_3d_instruments.py -- --only guitar
"""

import math
import os
import sys
import tempfile
import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix, Euler

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(ROOT_DIR, "assets")
TEX_DIR = os.path.join(tempfile.gettempdir(), "quyin_3d_tex_cache")
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(TEX_DIR, exist_ok=True)

# Runtime-referenced mesh names/prefixes that must remain individual scene nodes
STATIC_BATCH_PRESERVE_PREFIXES = (
    "Key_", "Pedal_", "HarpString_", "ViolinString_", "DiziHole_",
    "GuitarString_", "GuzhengString_", "Valve_", "DrumHead_", "DrumPiece_", "DrumStick_",
)
STATIC_BATCH_PRESERVE_NAMES = {
    "PianoHammers", "PianoWippens", "TrebleStrings", "BassStrings",
    "HarpCrown", "HarpSpruceFace",
    "ViolinBow", "ViolinBridge", "ViolinFingerboard",
    "DiziMembraneSkin", "DiziEmbouchureRim",
    "GuitarPickup_Bridge", "GuitarFingerboard", "GuitarBridge",
    "GuzhengBody", "GuzhengHead",
    "HornMainBody", "HornMouthpiece",
    "DrumBeater",
}


def _height_to_normal_rgb(height, strength=1.4):
    """Convert periodic float heightmap [0..1] to OpenGL tangent-space Normal RGB uint8."""
    h_f = np.asarray(height, dtype=np.float32)
    dx = (np.roll(h_f, -1, axis=1) - np.roll(h_f, 1, axis=1)) * 0.5
    dy = (np.roll(h_f, -1, axis=0) - np.roll(h_f, 1, axis=0)) * 0.5
    nx = -dx * strength
    ny = dy * strength
    nz = np.ones_like(h_f)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    r = np.clip((nx * inv_len * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    g = np.clip((ny * inv_len * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    b = np.clip((nz * inv_len * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8)
    return np.stack([r, g, b], axis=-1)


def _make_orm_rgb(ao, rough, metal=0.0):
    """Pack glTF 2.0 ORM texture: R=Occlusion, G=Roughness, B=Metallic."""
    ao_a = np.clip(np.asarray(ao, dtype=np.float32), 0.0, 1.0)
    rg_a = np.clip(np.asarray(rough, dtype=np.float32), 0.04, 1.0)
    if np.ndim(metal) == 0:
        mt_a = np.full_like(rg_a, float(np.clip(metal, 0.0, 1.0)))
    else:
        mt_a = np.clip(np.asarray(metal, dtype=np.float32), 0.0, 1.0)
    return np.stack([
        (ao_a * 255.0).astype(np.uint8),
        (rg_a * 255.0).astype(np.uint8),
        (mt_a * 255.0).astype(np.uint8),
    ], axis=-1)


def _get_gltf_occlusion_group():
    """Create or fetch Blender glTF 2.0 standard 'glTF Material Output' group for ORM R-channel Occlusion."""
    grp = bpy.data.node_groups.get("glTF Material Output")
    if grp is None:
        grp = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        grp.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return grp


# ============================================================
# PROCEDURAL PBR TEXTURES (Deterministic NumPy -> File PNG -> Reload as FILE)
# ============================================================
def _save_png(name, arr_uint8, colorspace="sRGB"):
    # These two stochastic microtextures cover small parts of the frame. Filter
    # before downsizing so highlights stay stable when the camera moves.
    if name in ("tex_drumhead_nrm.png", "tex_leather_nrm.png"):
        h, w, c = arr_uint8.shape
        arr_uint8 = arr_uint8.reshape(h // 2, 2, w // 2, 2, c).mean(axis=(1, 3)).astype(np.uint8)
    h, w, c = arr_uint8.shape
    path = os.path.join(TEX_DIR, name)
    tmp = bpy.data.images.new("__tmp_" + name, width=w, height=h, alpha=(c == 4))
    flat = arr_uint8.astype(np.float32) / 255.0
    if c == 3:
        rgba = np.ones((h, w, 4), dtype=np.float32)
        rgba[:, :, :3] = flat
    else:
        rgba = flat
    tmp.pixels.foreach_set(rgba[::-1].ravel())
    tmp.filepath_raw = path
    tmp.file_format = "PNG"
    tmp.save()
    bpy.data.images.remove(tmp)

    img = bpy.data.images.load(path, check_existing=False)
    img.name = name
    img.colorspace_settings.name = colorspace
    return img


def generate_textures():
    imgs = {}
    rng = np.random.default_rng(42)

    # 1. Sitka Spruce Soundboard (512x512, warm golden longitudinal grain)
    h, w = 512, 512
    yy, xx = np.mgrid[0:h, 0:w]
    grain = np.sin(xx * 0.42 + np.sin(yy * 0.03) * 1.4) * 0.5 + 0.5
    fine = np.sin(xx * 1.9 + rng.normal(0, 0.25, (h, w))) * 0.5 + 0.5
    rays = (np.sin(yy * 0.65) * 0.5 + 0.5) * 0.08
    mix = 0.65 * grain + 0.27 * fine + rays
    r = np.clip((196 + mix * 46), 0, 255).astype(np.uint8)
    g = np.clip((142 + mix * 42), 0, 255).astype(np.uint8)
    b = np.clip((74 + mix * 30), 0, 255).astype(np.uint8)
    imgs["spruce"] = _save_png("tex_spruce.png", np.stack([r, g, b], axis=-1), "sRGB")

    # 2. Roasted Paulownia Guzheng Deck (512x512)
    grain_p = np.sin(yy * 0.35 + np.sin(xx * 0.025) * 2.2) * 0.5 + 0.5
    fine_p = np.sin(yy * 1.6 + rng.normal(0, 0.2, (h, w))) * 0.5 + 0.5
    char_edge = 1.0 - 0.16 * np.exp(-((yy / h - 0.5) ** 2) * 0.2)
    mix_p = (0.68 * grain_p + 0.32 * fine_p) * char_edge
    rp = np.clip((180 + mix_p * 52), 0, 255).astype(np.uint8)
    gp = np.clip((124 + mix_p * 44), 0, 255).astype(np.uint8)
    bp = np.clip((68 + mix_p * 28), 0, 255).astype(np.uint8)
    imgs["paulownia"] = _save_png("tex_paulownia.png", np.stack([rp, gp, bp], axis=-1), "sRGB")

    # 3. Figured Rosewood / Mahogany (512x512)
    grain_r = np.sin(xx * 0.28 + np.sin(yy * 0.04) * 2.8) * 0.5 + 0.5
    dark_vein = np.power(np.sin(xx * 0.14 + yy * 0.02) * 0.5 + 0.5, 2.2)
    mix_r = 0.55 * grain_r + 0.45 * dark_vein
    rr = np.clip((74 + mix_r * 78), 0, 255).astype(np.uint8)
    gr = np.clip((26 + mix_r * 34), 0, 255).astype(np.uint8)
    br = np.clip((18 + mix_r * 22), 0, 255).astype(np.uint8)
    imgs["rosewood"] = _save_png("tex_rosewood.png", np.stack([rr, gr, br], axis=-1), "sRGB")

    # 4. Printed Sheet Music (512x512, crisp ivory score page, 4x smaller VRAM/GLB footprint)
    sh, sw = 512, 512
    page = np.full((sh, sw, 3), (242, 236, 222), dtype=np.uint8)
    vy, vx = np.mgrid[0:sh, 0:sw]
    dist = np.sqrt(((vx / sw) - 0.5) ** 2 + ((vy / sh) - 0.5) ** 2)
    vign = np.clip(1.0 - dist * 0.14, 0.86, 1.0)[:, :, None]
    page = (page * vign).astype(np.uint8)
    ink = np.array([34, 34, 40], dtype=np.uint8)
    gold_ink = np.array([150, 112, 46], dtype=np.uint8)
    page[36:40, 90:422] = gold_ink
    page[48:53, 150:362] = ink
    rng_s = np.random.default_rng(7)
    for sys_i in range(6):
        top_y = 82 + sys_i * 69
        for staff_off in (0, 26):
            for ln in range(5):
                y0 = top_y + staff_off + ln * 4
                page[y0:y0 + 1, 55:457] = ink
        for bx in (55, 155, 255, 355, 456):
            page[top_y:top_y + 42, bx:bx + 2] = ink
        for bx_start in range(68, 445, 15):
            if abs(bx_start - 155) < 6 or abs(bx_start - 255) < 6 or abs(bx_start - 355) < 6:
                continue
            for staff_off in (0, 26):
                ny = top_y + staff_off + int(rng_s.integers(-2, 16))
                yy_n, xx_n = np.ogrid[ny - 3:ny + 3, bx_start - 3:bx_start + 3]
                mask = ((xx_n - bx_start) / 2.9) ** 2 + ((yy_n - ny) / 2.2) ** 2 <= 1.0
                page[ny - 3:ny + 3, bx_start - 3:bx_start + 3][mask] = ink
                page[max(0, ny - 13):ny, bx_start + 2:bx_start + 3] = ink
    imgs["sheet"] = _save_png("tex_sheet_music.png", page, "sRGB")

    # 5. Calibrated Procedural Normal + glTF 2.0 ORM Maps (256x256 Non-Color -> tiny WebP, huge realism)
    rh, rw = 256, 256
    yy2, xx2 = np.mgrid[0:rh, 0:rw]
    noise = rng.normal(0.5, 0.08, (rh, rw))
    smudge = 0.5 + 0.18 * np.sin(xx2 * 0.05) * np.cos(yy2 * 0.04)
    r_base = np.clip(0.55 * smudge + 0.45 * noise, 0.0, 1.0)
    r_val = np.clip(r_base * 255, 25, 235).astype(np.uint8)
    imgs["rough_var"] = _save_png("tex_rough_var.png", np.stack([r_val, r_val, r_val], axis=-1), "Non-Color")

    # 5a. Hand-Rubbed Obsidian Lacquer ORM + subtle Normal (replaces broken MapRange!)
    imgs["lacquer_orm"] = _save_png(
        "tex_lacquer_orm.png",
        _make_orm_rgb(0.95 + 0.05 * r_base, 0.065 + 0.085 * r_base, metal=0.0),
        "Non-Color",
    )
    imgs["lacquer_nrm"] = _save_png("tex_lacquer_nrm.png", _height_to_normal_rgb(r_base, 0.45), "Non-Color")

    # 5b. Brushed / Polished Concert Brass ORM + Normal (metallic=0.95, rough 0.12..0.22)
    br_h = np.clip(
        0.55 + 0.25 * np.sin(yy2 * 0.9 + np.sin(xx2 * 0.05) * 1.4) + 0.16 * (r_base - 0.5),
        0.0, 1.0
    )
    imgs["brass_orm"] = _save_png(
        "tex_brass_orm.png",
        _make_orm_rgb(0.90 + 0.10 * br_h, 0.12 + 0.10 * (1.0 - br_h), metal=0.95),
        "Non-Color",
    )
    imgs["brass_nrm"] = _save_png("tex_brass_nrm.png", _height_to_normal_rgb(br_h, 0.9), "Non-Color")

    # 5c. Wood Grain Normal + ORM maps downsampled to 256x256 (Spruce, Paulownia, Rosewood)
    sp_h = mix[::2, ::2]
    imgs["spruce_nrm"] = _save_png("tex_spruce_nrm.png", _height_to_normal_rgb(sp_h, 1.6), "Non-Color")
    imgs["spruce_orm"] = _save_png(
        "tex_spruce_orm.png",
        _make_orm_rgb(0.84 + 0.16 * sp_h, 0.26 + 0.14 * (1.0 - sp_h), metal=0.0),
        "Non-Color",
    )
    pl_h = mix_p[::2, ::2]
    imgs["paulownia_nrm"] = _save_png("tex_paulownia_nrm.png", _height_to_normal_rgb(pl_h, 1.7), "Non-Color")
    imgs["paulownia_orm"] = _save_png(
        "tex_paulownia_orm.png",
        _make_orm_rgb(0.84 + 0.16 * pl_h, 0.22 + 0.13 * (1.0 - pl_h), metal=0.0),
        "Non-Color",
    )
    rw_h = mix_r[::2, ::2]
    imgs["rosewood_nrm"] = _save_png("tex_rosewood_nrm.png", _height_to_normal_rgb(rw_h, 1.5), "Non-Color")
    imgs["rosewood_orm"] = _save_png(
        "tex_rosewood_orm.png",
        _make_orm_rgb(0.82 + 0.18 * rw_h, 0.18 + 0.14 * (1.0 - rw_h), metal=0.0),
        "Non-Color",
    )

    # 6. Stitched Leather (256x256) + Pebbled Normal + ORM
    lh, lw = 256, 256
    cell = np.sin(np.mgrid[0:lh, 0:lw][0] * 0.6) * np.sin(np.mgrid[0:lh, 0:lw][1] * 0.6)
    pebble = np.clip(0.5 + 0.25 * cell + rng.normal(0, 0.08, (lh, lw)), 0, 1)
    lr = np.clip(64 + pebble * 30, 0, 255).astype(np.uint8)
    lg = np.clip(28 + pebble * 16, 0, 255).astype(np.uint8)
    lb = np.clip(18 + pebble * 12, 0, 255).astype(np.uint8)
    l_rgb = np.stack([lr, lg, lb], axis=-1)
    l_h = pebble.copy()
    for sx in range(8, lw - 8, 16):
        l_rgb[14:18, sx:sx + 7] = [215, 175, 92]
        l_rgb[lh - 18:lh - 14, sx:sx + 7] = [215, 175, 92]
        l_h[14:18, sx:sx + 7] = 0.95
        l_h[lh - 18:lh - 14, sx:sx + 7] = 0.95
    imgs["leather"] = _save_png("tex_leather.png", l_rgb, "sRGB")
    imgs["leather_nrm"] = _save_png("tex_leather_nrm.png", _height_to_normal_rgb(l_h, 2.2), "Non-Color")
    imgs["leather_orm"] = _save_png(
        "tex_leather_orm.png",
        _make_orm_rgb(0.76 + 0.24 * l_h, 0.46 + 0.22 * (1.0 - l_h), metal=0.0),
        "Non-Color",
    )

    # 7. Smooth red-brown violin varnish. Only the broad tint varies across
    # the back; the finish has fine, non-directional pores rather than bands.
    pores = rng.normal(0, 0.16, (h, w)).reshape(h // 4, 4, w // 4, 4).mean(axis=(1, 3))
    v, u = np.mgrid[-1:1:128j, -1:1:128j]
    amber = np.exp(-1.65 * (u*u + 0.76 * v*v))
    maple = np.stack([112 + 61 * amber, 36 + 34 * amber, 17 + 11 * amber], axis=-1)
    imgs["varnished_maple"] = _save_png("tex_varnished_maple.png", maple.astype(np.uint8), "sRGB")
    imgs["maple_nrm"] = _save_png("tex_maple_nrm.png", _height_to_normal_rgb(pores, 0.6), "Non-Color")
    imgs["maple_orm"] = _save_png(
        "tex_maple_orm.png",
        _make_orm_rgb(0.96 + 0.04 * amber, 0.29 + 0.15 * pores, metal=0.0),
        "Non-Color",
    )

    # 8. Sunburst Cremona Spruce Belly (512x512, tight quartersawn bookmatched grain!)
    sp_g = np.sin(xx * 2.15 + np.sin(yy * 0.03) * 0.7) * 0.5 + 0.5
    sp_f = np.sin(xx * 4.8 + rng.normal(0, 0.22, (h, w))) * 0.5 + 0.5
    # The belly uses a single planar projection so the grain stays parallel.
    # Trace the bouts in texture space for a darker rubbed edge under the purfling.
    widths = np.array([_violin_half_width(u) for u in np.linspace(1, 0, h)])[:, None]
    edge = np.clip(np.abs(xx / w - 0.5) * 0.22 / np.maximum(widths, 0.008), 0, 1)
    burst = 1 - 0.48 * edge**3
    sp_mix = 0.62 * sp_g + 0.38 * sp_f
    sr_c = ((146 + sp_mix * 64) * burst).astype(np.uint8)
    sg_c = ((61 + sp_mix * 48) * burst**1.8).astype(np.uint8)
    sb_c = ((14 + sp_mix * 23) * burst**1.4).astype(np.uint8)
    imgs["amber_spruce"] = _save_png("tex_amber_spruce.png", np.stack([sr_c, sg_c, sb_c], axis=-1), "sRGB")

    # 9. Aged Golden Bamboo (512x512, fine horizontal bamboo fibers along X!) + Normal/ORM
    b_fib = np.sin(yy * 3.4 + rng.normal(0, 0.24, (h, w))) * 0.5 + 0.5
    b_speck = np.power(np.clip(np.sin(xx * 0.25) * np.cos(yy * 0.17) + 0.42, 0, 1), 3.0) * 0.14
    b_mix = 0.78 * b_fib - b_speck
    br_c = np.clip(190 + b_mix * 48, 0, 255).astype(np.uint8)
    bg_c = np.clip(148 + b_mix * 44, 0, 255).astype(np.uint8)
    bb_c = np.clip(66 + b_mix * 30, 0, 255).astype(np.uint8)
    imgs["bamboo"] = _save_png("tex_bamboo.png", np.stack([br_c, bg_c, bb_c], axis=-1), "sRGB")
    bm_h = np.clip(b_mix[::2, ::2], 0.0, 1.0)
    imgs["bamboo_nrm"] = _save_png("tex_bamboo_nrm.png", _height_to_normal_rgb(bm_h, 1.4), "Non-Color")
    imgs["bamboo_orm"] = _save_png(
        "tex_bamboo_orm.png",
        _make_orm_rgb(0.84 + 0.16 * bm_h, 0.17 + 0.12 * (1.0 - bm_h), metal=0.0),
        "Non-Color",
    )

    # 10. Hand-Lathed B20 Bronze Cymbal Concentric Grooves + Hammer Dimples (256x256)
    cx_n = (xx2 / float(rw)) - 0.5
    cy_n = (yy2 / float(rh)) - 0.5
    rad_c = np.sqrt(cx_n * cx_n + cy_n * cy_n)
    ang_c = np.arctan2(cy_n, cx_n)
    lathe_grooves = np.sin(rad_c * 340.0) * 0.5 + 0.5
    hammer_dimples = (np.sin(rad_c * 36.0 + np.cos(ang_c * 14.0) * 2.2) * np.cos(ang_c * 14.0)) * 0.5 + 0.5
    cym_h = np.clip(0.72 * lathe_grooves + 0.28 * hammer_dimples, 0.0, 1.0)
    imgs["cymbal_nrm"] = _save_png("tex_cymbal_nrm.png", _height_to_normal_rgb(cym_h, 2.0), "Non-Color")
    imgs["cymbal_orm"] = _save_png(
        "tex_cymbal_orm.png",
        _make_orm_rgb(0.85 + 0.15 * cym_h, 0.15 + 0.13 * (1.0 - cym_h), metal=0.96),
        "Non-Color",
    )

    # 11. Coated Drumhead Stipple Texture (256x256)
    dh_h = np.clip(0.5 + rng.normal(0.0, 0.18, (rh, rw)), 0.0, 1.0)
    imgs["drumhead_nrm"] = _save_png("tex_drumhead_nrm.png", _height_to_normal_rgb(dh_h, 1.1), "Non-Color")
    imgs["drumhead_orm"] = _save_png(
        "tex_drumhead_orm.png",
        _make_orm_rgb(0.90 + 0.10 * dh_h, 0.40 + 0.14 * (1.0 - dh_h), metal=0.02),
        "Non-Color",
    )

    return imgs


# ============================================================
# MATERIAL & MESH HELPERS
# ============================================================
def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def mirror_scene_y():
    """Mirror all scene objects across Blender's XZ plane (Y -> -Y) so models built
    facing Blender +Y export to glTF facing +Z without front-end rotation.y = PI.
    Preserves X (left/right) and Z (up), reverses face winding, and refreshes normals."""
    mirror_m3 = Matrix.Diagonal((1.0, -1.0, 1.0))
    mirror_m4 = Matrix.Diagonal((1.0, -1.0, 1.0, 1.0))
    seen_meshes = set()

    for obj in list(bpy.context.scene.objects):
        # 1. Apply any remaining modifiers before mirroring vertex positions
        if obj.type == "MESH" and len(obj.modifiers) > 0:
            with bpy.context.temp_override(object=obj, active_object=obj, selected_objects=[obj]):
                for mod in list(obj.modifiers):
                    bpy.ops.object.modifier_apply(modifier=mod.name)

        # 2. Mirror object transform across XZ plane (Y -> -Y)
        #    Under M_y = diag(1, -1, 1): L' = M_y @ L, R' = M_y @ R @ M_y (proper rotation, det = +1)
        obj.location.y = -obj.location.y
        if obj.rotation_mode == "QUATERNION":
            q = obj.rotation_quaternion
            if abs(q.x) > 1e-9 or abs(q.y) > 1e-9 or abs(q.z) > 1e-9:
                r3 = q.to_matrix()
                obj.rotation_quaternion = (mirror_m3 @ r3 @ mirror_m3).to_quaternion()
        elif obj.rotation_mode == "AXIS_ANGLE":
            ang, ax, ay, az = obj.rotation_axis_angle
            if abs(ang) > 1e-9:
                r3 = Matrix.Rotation(ang, 3, Vector((ax, ay, az)))
                q = (mirror_m3 @ r3 @ mirror_m3).to_quaternion()
                axis, new_ang = q.to_axis_angle()
                obj.rotation_axis_angle = (new_ang, axis.x, axis.y, axis.z)
        else:
            e = obj.rotation_euler
            if abs(e.x) > 1e-9 or abs(e.y) > 1e-9 or abs(e.z) > 1e-9:
                r3 = e.to_matrix()
                obj.rotation_euler = (mirror_m3 @ r3 @ mirror_m3).to_euler(obj.rotation_mode)

        if obj.parent is not None:
            obj.matrix_parent_inverse = mirror_m4 @ obj.matrix_parent_inverse @ mirror_m4

        # 3. Mirror mesh vertices and reverse face winding (once per shared Mesh datablock)
        if obj.type == "MESH" and obj.data is not None and obj.data.name not in seen_meshes:
            me = obj.data
            seen_meshes.add(me.name)
            had_custom_normals = me.has_custom_normals
            smooth_flags = [p.use_smooth for p in me.polygons]

            bm = bmesh.new()
            bm.from_mesh(me)
            for v in bm.verts:
                v.co.y = -v.co.y
            bmesh.ops.reverse_faces(bm, faces=bm.faces[:])
            bm.normal_update()
            bm.to_mesh(me)
            bm.free()

            if len(smooth_flags) == len(me.polygons):
                for p, is_smooth in zip(me.polygons, smooth_flags):
                    p.use_smooth = is_smooth
            me.update()

            # Recompute weighted custom normals cleanly on mirrored geometry
            if had_custom_normals and len(me.polygons) > 0:
                sibling_users = [o for o in bpy.data.objects if o is not obj and o.data == me]
                tmp_placeholder = None
                if sibling_users:
                    tmp_placeholder = bpy.data.meshes.new("__tmp_mirror_placeholder")
                    for o in sibling_users:
                        o.data = tmp_placeholder
                try:
                    with bpy.context.temp_override(object=obj, active_object=obj, selected_objects=[obj]):
                        bpy.ops.mesh.customdata_custom_splitnormals_clear()
                    mod = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
                    mod.mode = "FACE_AREA"
                    mod.keep_sharp = True
                    with bpy.context.temp_override(object=obj, active_object=obj, selected_objects=[obj]):
                        bpy.ops.object.modifier_apply(modifier=mod.name)
                finally:
                    if sibling_users:
                        for o in sibling_users:
                            o.data = me
                        bpy.data.meshes.remove(tmp_placeholder)

        # 4. Defensively mirror CURVE objects if present
        elif obj.type == "CURVE" and obj.data is not None and obj.data.name not in seen_meshes:
            seen_meshes.add(obj.data.name)
            for sp in obj.data.splines:
                if sp.type == "BEZIER":
                    for bp in sp.bezier_points:
                        bp.co.y = -bp.co.y
                        bp.handle_left.y = -bp.handle_left.y
                        bp.handle_right.y = -bp.handle_right.y
                else:
                    for pt in sp.points:
                        pt.co.y = -pt.co.y


def _is_preserved_node(obj, parent_set):
    if obj.name in STATIC_BATCH_PRESERVE_NAMES:
        return True
    if any(obj.name.startswith(p) for p in STATIC_BATCH_PRESERVE_PREFIXES):
        return True
    if obj.parent is not None or obj in parent_set:
        return True
    return False


def batch_static_meshes_by_material():
    """Join non-animated single-material static meshes by (material, has_uv) to slash GLB JSON overhead & draw calls."""
    objs = list(bpy.context.scene.objects)
    parent_set = {o.parent for o in objs if o.parent is not None}
    mesh_users = {}
    for o in objs:
        if o.type == "MESH" and o.data is not None:
            mesh_users[o.data.name] = mesh_users.get(o.data.name, 0) + 1

    buckets = {}
    for o in objs:
        if o.type != "MESH" or o.data is None or len(o.data.polygons) == 0:
            continue
        if _is_preserved_node(o, parent_set):
            continue
        if mesh_users.get(o.data.name, 0) > 1:
            continue
        if len(o.data.materials) != 1 or o.data.materials[0] is None:
            continue
        key = (o.data.materials[0].name, len(o.data.uv_layers) > 0)
        buckets.setdefault(key, []).append(o)

    merged_count = 0
    for (mat_name, _has_uv), group in buckets.items():
        if len(group) < 2:
            continue
        for o in group:
            if len(o.modifiers) > 0:
                with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o]):
                    for mod in list(o.modifiers):
                        bpy.ops.object.modifier_apply(modifier=mod.name)
        # The stationary soundboard can absorb the rear ribs while keeping
        # its named anchor for the interactive instrument tour.
        target = next((o for o in group if o.name == "PianoSoundboard"), group[0])
        with bpy.context.temp_override(
            object=target,
            active_object=target,
            selected_objects=group,
            selected_editable_objects=group,
        ):
            bpy.ops.object.join()
        if target.name != "PianoSoundboard":
            target.name = f"StaticBatch_{mat_name}"
        merged_count += len(group) - 1
    return merged_count


def export_compressed_glb(out_path, label, max_kb=350, batch_static=True):
    """Export GLB with static mesh batching, Draco mesh compression, WebP textures and size guardrail."""
    if batch_static:
        batch_static_meshes_by_material()
    # Avoid UV seams, extra vertices and Draco attributes for untextured hardware.
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or not obj.data.uv_layers:
            continue
        if not any(mat and mat.node_tree and any(n.type == 'TEX_IMAGE' for n in mat.node_tree.nodes)
                   for mat in obj.data.materials):
            for layer in list(obj.data.uv_layers):
                obj.data.uv_layers.remove(layer)
    kwargs = dict(
        filepath=out_path,
        export_format="GLB",
        export_apply=True,
        export_yup=True,
        export_image_format="WEBP",
        export_image_quality=80,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=8,
        export_draco_position_quantization=14,
        export_draco_normal_quantization=10,
        export_draco_texcoord_quantization=12,
    )
    try:
        bpy.ops.export_scene.gltf(**kwargs)
    except TypeError:
        # Fallback for older Blender glTF exporter signatures lacking export_image_quality
        kwargs.pop("export_image_quality", None)
        bpy.ops.export_scene.gltf(**kwargs)
    kb = os.path.getsize(out_path) / 1024.0
    print(f"[OK] Exported {label} -> {out_path} ({kb:.1f} KB)")
    if kb > max_kb:
        print(f"[WARN] {os.path.basename(out_path)} ({kb:.1f} KB) exceeds {max_kb} KB mobile budget!")


def make_mat(name, base_color, metallic=0.0, roughness=0.35, coat=0.0, coat_rough=0.05,
             emission=None, emission_strength=0.0, tex_img=None, rough_img=None,
             rough_min=None, rough_max=None, normal_img=None, normal_strength=0.42,
             orm_img=None, double_sided=False):
    mat = bpy.data.materials.new(name=name)
    mat.diffuse_color = (*base_color, 1.0)
    mat.use_backface_culling = not double_sided
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness

    if tex_img is not None:
        tex_node = nt.nodes.new("ShaderNodeTexImage")
        tex_node.image = tex_img
        nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])

    if orm_img is not None:
        orm_node = nt.nodes.new("ShaderNodeTexImage")
        orm_node.image = orm_img
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(orm_node.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
        occ_node = nt.nodes.new("ShaderNodeGroup")
        occ_node.node_tree = _get_gltf_occlusion_group()
        nt.links.new(sep.outputs["Red"], occ_node.inputs["Occlusion"])

    if normal_img is not None:
        n_tex = nt.nodes.new("ShaderNodeTexImage")
        n_tex.image = normal_img
        n_map = nt.nodes.new("ShaderNodeNormalMap")
        n_map.inputs["Strength"].default_value = normal_strength
        nt.links.new(n_tex.outputs["Color"], n_map.inputs["Color"])
        nt.links.new(n_map.outputs["Normal"], bsdf.inputs["Normal"])

    if coat > 0 and "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = coat_rough
    if emission is not None and emission_strength > 0 and "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def assign_mat(obj, mat):
    if obj.data.materials:
        obj.data.materials[0] = mat
    else:
        obj.data.materials.append(mat)


def finalize_mesh(obj, sharp_deg=34.0, uv_scale=1.0, box_uv=True, weighted_normal=True):
    me = obj.data
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-4)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if box_uv:
        uv_layer = bm.loops.layers.uv.verify()
        for f in bm.faces:
            n = f.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            for l in f.loops:
                co = l.vert.co
                if az >= ax and az >= ay:
                    u, v = co.x * uv_scale, co.y * uv_scale
                elif ax >= ay and ax >= az:
                    u, v = co.y * uv_scale, co.z * uv_scale
                else:
                    u, v = co.x * uv_scale, co.z * uv_scale
                l[uv_layer].uv = (u * 0.5 + 0.5, v * 0.5 + 0.5)
    bm.to_mesh(me)
    bm.free()

    for p in me.polygons:
        p.use_smooth = True

    if sharp_deg is not None and sharp_deg > 0:
        bm2 = bmesh.new()
        bm2.from_mesh(me)
        rad = math.radians(sharp_deg)
        sharp_indices = [e.index for e in bm2.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > rad]
        bm2.free()
        sh = me.attributes.get("sharp_edge") or me.attributes.new("sharp_edge", "BOOLEAN", "EDGE")
        for idx in sharp_indices:
            sh.data[idx].value = True

    if weighted_normal and len(me.polygons) > 0:
        mod = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
        mod.mode = "FACE_AREA"
        mod.keep_sharp = True
        with bpy.context.temp_override(object=obj, active_object=obj):
            bpy.ops.object.modifier_apply(modifier=mod.name)


def add_bevel_mod(obj, width=0.008, segments=2, angle_limit=30.0):
    mod = obj.modifiers.new("Bevel", "BEVEL")
    mod.width = width
    mod.segments = segments
    mod.limit_method = "ANGLE"
    mod.angle_limit = math.radians(angle_limit)
    mod.use_clamp_overlap = True
    mod.miter_outer = "MITER_ARC"
    with bpy.context.temp_override(object=obj, active_object=obj):
        bpy.ops.object.modifier_apply(modifier=mod.name)


def make_obj_from_bm(name, bm, mat, sharp_deg=34.0, uv_scale=0.5, box_uv=True, weighted_normal=True):
    mesh = bpy.data.meshes.new(name + "_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    assign_mat(obj, mat)
    finalize_mesh(obj, sharp_deg=sharp_deg, uv_scale=uv_scale, box_uv=box_uv, weighted_normal=weighted_normal)
    return obj


def _parallel_transport_frames(pts):
    n = len(pts)
    pts = [Vector(p) for p in pts]
    tangents = []
    for i in range(n):
        if i == 0:
            t = pts[1] - pts[0]
        elif i == n - 1:
            t = pts[-1] - pts[-2]
        else:
            t = pts[i + 1] - pts[i - 1]
        if t.length < 1e-8:
            t = Vector((0, 0, 1))
        tangents.append(t.normalized())

    up = Vector((0, 0, 1)) if abs(tangents[0].z) < 0.92 else Vector((1, 0, 0))
    n0 = tangents[0].cross(up).normalized()
    b0 = tangents[0].cross(n0).normalized()
    frames = [(tangents[0], n0, b0)]
    for i in range(1, n):
        t_prev, n_prev, _ = frames[-1]
        t_cur = tangents[i]
        axis = t_prev.cross(t_cur)
        if axis.length > 1e-7:
            ang = t_prev.angle(t_cur)
            rot = Matrix.Rotation(ang, 3, axis.normalized())
            n_cur = (rot @ n_prev).normalized()
        else:
            n_cur = n_prev
        b_cur = t_cur.cross(n_cur).normalized()
        frames.append((t_cur, n_cur, b_cur))
    return frames


def make_swept_tube(name, pts, radii, mat, sides=16, cap_ends=True, closed=False, sharp_deg=45.0,
                    inner_wall_offset=0.0, strip_uv=False):
    bm = bmesh.new()
    frames = _parallel_transport_frames(pts)
    rings = []
    for p, r, (_, n_vec, b_vec) in zip(pts, radii, frames):
        pv = Vector(p)
        ring = []
        for s in range(sides):
            ang = (2.0 * math.pi * s) / sides
            offset = (n_vec * math.cos(ang) + b_vec * math.sin(ang)) * r
            ring.append(bm.verts.new(pv + offset))
        rings.append(ring)

    num_r = len(rings)
    seg_count = num_r if closed else num_r - 1
    for i in range(seg_count):
        r0 = rings[i]
        r1 = rings[(i + 1) % num_r]
        for s in range(sides):
            sn = (s + 1) % sides
            bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])

    if cap_ends and not closed:
        bm.faces.new(rings[0][::-1])
        bm.faces.new(rings[-1])
    elif inner_wall_offset > 0 and not closed:
        inner_rings = []
        for idx_back in range(min(8, len(pts))):
            idx = len(pts) - 1 - idx_back
            pv = Vector(pts[idx])
            _, n_vec, b_vec = frames[idx]
            r_in = max(0.005, radii[idx] - inner_wall_offset * (1.0 + idx_back * 0.22))
            ring = []
            for s in range(sides):
                ang = (2.0 * math.pi * s) / sides
                offset = (n_vec * math.cos(ang) + b_vec * math.sin(ang)) * r_in
                ring.append(bm.verts.new(pv + offset))
            inner_rings.append(ring)
        rim_mid = []
        t_end, n_end, b_end = frames[-1]
        p_end = Vector(pts[-1])
        r_mid = radii[-1] + inner_wall_offset * 0.65
        for s in range(sides):
            ang = (2.0 * math.pi * s) / sides
            offset = (n_end * math.cos(ang) + b_end * math.sin(ang)) * r_mid
            rim_mid.append(bm.verts.new(p_end + t_end * (inner_wall_offset * 0.85) + offset))
        for s in range(sides):
            sn = (s + 1) % sides
            bm.faces.new([rings[-1][s], rings[-1][sn], rim_mid[sn], rim_mid[s]])
            bm.faces.new([rim_mid[s], rim_mid[sn], inner_rings[0][sn], inner_rings[0][s]])
        for j in range(len(inner_rings) - 1):
            r0 = inner_rings[j]
            r1 = inner_rings[j + 1]
            for s in range(sides):
                sn = (s + 1) % sides
                bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
        bm.faces.new(inner_rings[-1])
        bm.faces.new(rings[0][::-1])

    if strip_uv:
        uv_layer = bm.loops.layers.uv.verify()
        for f in bm.faces:
            for l in f.loops:
                l[uv_layer].uv = (0.5, 0.5)
        for i, ring in enumerate(rings):
            u = i / max(1, len(rings) - 1)
            for s, v in enumerate(ring):
                for l in v.link_loops:
                    l[uv_layer].uv = (u, s / sides)

    return make_obj_from_bm(name, bm, mat, sharp_deg=sharp_deg, box_uv=not strip_uv)


def make_strut_cylinder(name, p0, p1, r0, r1, mat, sides=12):
    return make_swept_tube(name, [p0, p1], [r0, r1], mat, sides=sides, cap_ends=True, sharp_deg=35.0)


def make_box(name, center, size, mat, bevel_w=0.004, bevel_seg=2, rot_euler=(0, 0, 0), sharp_deg=35.0):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts[:])
    if any(abs(a) > 1e-6 for a in rot_euler):
        bmesh.ops.rotate(bm, verts=bm.verts[:], matrix=Euler(rot_euler, "XYZ").to_matrix())
    bmesh.ops.translate(bm, verts=bm.verts[:], vec=center)
    obj = make_obj_from_bm(name, bm, mat, sharp_deg=sharp_deg, weighted_normal=False)
    if bevel_w > 0:
        add_bevel_mod(obj, width=bevel_w, segments=bevel_seg)
    finalize_mesh(obj, sharp_deg=sharp_deg, weighted_normal=True)
    return obj


def make_lathe(name, profile_rz, center, mat, segments=24, scale_xy=(1.0, 1.0), rot_euler=(0, 0, 0), sharp_deg=36.0):
    bm = bmesh.new()
    rings = []
    for r, z in profile_rz:
        if r < 1e-5:
            v = bm.verts.new((0.0, 0.0, z))
            rings.append([v])
        else:
            ring = []
            for s in range(segments):
                a = 2.0 * math.pi * s / segments
                ring.append(bm.verts.new((math.cos(a) * r * scale_xy[0], math.sin(a) * r * scale_xy[1], z)))
            rings.append(ring)
    for i in range(len(rings) - 1):
        ra, rb = rings[i], rings[i + 1]
        if len(ra) == 1 and len(rb) > 1:
            for s in range(segments):
                bm.faces.new([ra[0], rb[s], rb[(s + 1) % segments]])
        elif len(rb) == 1 and len(ra) > 1:
            for s in range(segments):
                bm.faces.new([ra[s], rb[0], ra[(s + 1) % segments]])
        elif len(ra) > 1 and len(rb) > 1:
            for s in range(segments):
                sn = (s + 1) % segments
                bm.faces.new([ra[s], ra[sn], rb[sn], rb[s]])
    if any(abs(a) > 1e-6 for a in rot_euler):
        bmesh.ops.rotate(bm, verts=bm.verts[:], matrix=Euler(rot_euler, "XYZ").to_matrix())
    bmesh.ops.translate(bm, verts=bm.verts[:], vec=center)
    return make_obj_from_bm(name, bm, mat, sharp_deg=sharp_deg)


def make_u_slide(name, p_left, p_right, out_dir, loop_len, r, mat, sides=14):
    pl, pr = Vector(p_left), Vector(p_right)
    d = Vector(out_dir).normalized()
    mid = (pl + pr) * 0.5
    span = pr - pl
    ctrl = [
        pl,
        pl + d * (loop_len * 0.55),
        pl + d * (loop_len * 0.92) + span * 0.16,
        mid + d * loop_len,
        pr + d * (loop_len * 0.92) - span * 0.16,
        pr + d * (loop_len * 0.55),
        pr,
    ]
    pts = catmull_rom_chain(ctrl, subdiv=4, closed=False)
    return make_swept_tube(name, pts, [r] * len(pts), mat, sides=sides, cap_ends=True)


def catmull_rom_chain(ctrl_pts, subdiv=6, closed=False):
    pts = [Vector(p) for p in ctrl_pts]
    n = len(pts)
    if n < 3:
        return pts
    out = []
    count = n if closed else n - 1
    for i in range(count):
        p0 = pts[(i - 1) % n] if closed else pts[max(0, i - 1)]
        p1 = pts[i]
        p2 = pts[(i + 1) % n]
        p3 = pts[(i + 2) % n] if closed else pts[min(n - 1, i + 2)]
        for k in range(subdiv):
            t = k / subdiv
            t2, t3 = t * t, t * t * t
            pt = 0.5 * (
                (2 * p1)
                + (-p0 + p2) * t
                + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2
                + (-p0 + 3 * p1 - 3 * p2 + p3) * t3
            )
            out.append(pt)
    if not closed:
        out.append(pts[-1])
    return out


# ============================================================
# 1. OPEN-FRONT STUDIO UPRIGHT PIANO (88-KEY, INSPIRED BY QIAO/OPENPIANO)
# ============================================================
def build_artist_bench(ebony, brass, felt, imgs):
    """A low profile adjustable bench, with an open sightline to the three pedals."""
    cy = -0.845
    leather = make_mat("PianoBenchOxblood", (0.102, 0.016, 0.021), roughness=0.42,
                       coat=0.18, coat_rough=0.26, normal_img=imgs["lacquer_nrm"], normal_strength=0.22)
    make_box("BenchApron", (0, cy, 0.484), (0.812, 0.432, 0.092), ebony, 0.011)
    make_box("BenchInlay", (0, cy, 0.513), (0.819, 0.438, 0.005), brass, 0.002, 1)
    make_box("BenchSeatRail", (0, cy, 0.544), (0.858, 0.482, 0.032), ebony, 0.011)
    for side in (-1, 1):
        for end in (-1, 1):
            x, y = side * 0.364, cy + end * 0.176
            # Square tapered legs, shoulder collars, brass shoes and felt pads.
            make_lathe("BenchLeg", [(0, 0.024), (0.034, 0.024), (0.046, 0.382),
                                    (0.051, 0.405), (0.051, 0.461), (0, 0.461)],
                       (x, y, 0), ebony, segments=4, rot_euler=(0, 0, math.pi / 4))
            for z, width, height, mat in [(0.004, 0.045, 0.008, felt), (0.022, 0.051, 0.028, brass),
                                          (0.404, 0.074, 0.008, brass)]:
                make_box("BenchFoot", (x, y, z), (width, width, height), mat, 0.002, 1)
        make_lathe("BenchWheel", [(0, 0), (0.018, 0), (0.018, 0.020), (0.046, 0.023),
                                  (0.051, 0.030), (0.051, 0.043), (0.043, 0.049), (0, 0.049)],
                   (side * 0.4, cy, 0.478), ebony, segments=20, rot_euler=(0, side * math.pi / 2, 0))
        make_strut_cylinder("BenchHub", (side * 0.448, cy, 0.478), (side * 0.453, cy, 0.478),
                            0.022, 0.018, brass, sides=16)

    # Sculpt the cushion and its button depressions in one grid, without a displacement map.
    bm = bmesh.new()
    nx, ny = 32, 16
    grid = []
    for j in range(ny + 1):
        row = []
        for i in range(nx + 1):
            u, v = i / nx * 2 - 1, j / ny * 2 - 1
            x = 0.423 * u * (1 - 0.042 * abs(v) ** 16 * abs(u) ** 8)
            y = 0.236 * v * (1 - 0.074 * abs(u) ** 16 * abs(v) ** 8)
            edge = (1 - u ** 12) * (1 - v ** 8)
            d2 = ((i % 8) - 4) ** 2 + ((j % 8) - 4) ** 2
            z = 0.609 + edge * (0.032 - 0.021 * math.exp(-d2 * 0.46))
            row.append(bm.verts.new((x, cy + y, z)))
            if d2 == 0:
                make_lathe("BenchButton", [(0, -0.004), (0.012, 0), (0.009, 0.005), (0, 0.006)],
                           (x, cy + y, z), leather, segments=10)
        grid.append(row)
    for a, b in zip(grid, grid[1:]):
        for i in range(nx):
            bm.faces.new((a[i], a[i+1], b[i+1], b[i]))
    rim = grid[0][:-1] + [row[-1] for row in grid[:-1]] + grid[-1][:0:-1] + [row[0] for row in grid[:0:-1]]
    for z, scale in [(0.59, 1.01), (0.568, 1.0), (0.553, 0.97)]:
        lower = [bm.verts.new((p.co.x * scale, cy + (p.co.y - cy) * scale, z)) for p in rim]
        for i in range(len(rim)):
            bm.faces.new((lower[i-1], lower[i], rim[i], rim[i-1]))
        if z == 0.59:
            cord = [p.co.copy() for p in lower]
            _bm_add_tube(bm, cord, [0.0035] * len(cord), sides=5, closed=True, cap_ends=False)
        rim = lower
    bm.faces.new(rim[::-1])
    make_obj_from_bm("PianoBenchCushion", bm, leather, sharp_deg=65, weighted_normal=False)


def build_grand_piano():
    """
    Open-front studio upright piano faithfully modeled after qiao/openpiano (MIT)
    with full 360-deg PBR Normal+ORM textures, 88 wood-core white & rolled-shoulder
    black keys, cast-iron harp, diagonal overstrung copper bass strings, action rails,
    88-instance Hammer & Wippen prototypes, and 3 clickable brass upright pedals
    grounded cleanly at Z = 0.000.
    """
    clear_scene()
    imgs = generate_textures()

    # Stage scale: 1.45x real mm -> meters (wide ~2.31m, sleek console height ~1.60m, generous keyboard)
    S = 0.00145
    Y_SHIFT = -200.0   # Shift front key edge forward to Blender -Y (+Z in Three.js)
    Z_SHIFT = 625.0    # Bottom of front toes sits strictly at Z = 0.000

    def to_b(x_mm, y_mm, z_mm):
        return Vector((x_mm * S, (y_mm + Y_SHIFT) * S, (z_mm + Z_SHIFT) * S))

    def _srgb_hex(hex_str):
        v = bytes.fromhex(hex_str)
        return tuple(((c / 255.0) / 12.92 if c < 11 else ((c / 255.0 + 0.055) / 1.055) ** 2.4) for c in v)

    # PBR Materials (all with backface culling, ORM/Normal maps where appropriate)
    mat_ebony_case = make_mat(
        "UprightEbonyLacquer", _srgb_hex("1f1916"), metallic=0.0, roughness=0.22,
        coat=0.45, coat_rough=0.06, orm_img=imgs["lacquer_orm"],
        normal_img=imgs["lacquer_nrm"], normal_strength=0.14
    )
    mat_lacquer_trim = make_mat(
        "UprightDeepLacquer", _srgb_hex("161311"), metallic=0.0, roughness=0.16,
        coat=0.65, coat_rough=0.04, orm_img=imgs["lacquer_orm"],
        normal_img=imgs["lacquer_nrm"], normal_strength=0.10
    )
    mat_satin_wood = make_mat(
        "UprightSatinWalnut", _srgb_hex("181412"), metallic=0.0, roughness=0.25,
        coat=0.35, coat_rough=0.08, orm_img=imgs["lacquer_orm"],
        normal_img=imgs["lacquer_nrm"], normal_strength=0.14
    )
    mat_spruce = make_mat(
        "SpruceSoundboard", (0.80, 0.58, 0.30), metallic=0.0, roughness=0.34,
        coat=0.28, tex_img=imgs["spruce"], orm_img=imgs["spruce_orm"],
        normal_img=imgs["spruce_nrm"], normal_strength=0.38
    )
    mat_plate = make_mat(
        "UprightCastIronGold", _srgb_hex("c2a675"), metallic=0.76, roughness=0.34,
        coat=0.08, orm_img=imgs["brass_orm"], normal_img=imgs["brass_nrm"], normal_strength=0.18
    )
    mat_brass = make_mat(
        "UprightAgedBrass", _srgb_hex("d9af62"), metallic=0.90, roughness=0.21,
        coat=0.18, orm_img=imgs["brass_orm"], normal_img=imgs["brass_nrm"], normal_strength=0.14
    )
    mat_rail_metal = make_mat(
        "UprightActionRail", _srgb_hex("524a42"), metallic=0.72, roughness=0.34,
        orm_img=imgs["brass_orm"], normal_img=imgs["brass_nrm"], normal_strength=0.12
    )
    mat_nickel = make_mat(
        "UprightNickelPin", _srgb_hex("ece2dc"), metallic=0.92, roughness=0.17
    )
    mat_steel = make_mat(
        "PianoSteelString", _srgb_hex("b8b1a8"), metallic=0.92, roughness=0.21
    )
    mat_copper = make_mat(
        "PianoCopperBass", _srgb_hex("cf7446"), metallic=0.88, roughness=0.24
    )
    mat_pin = make_mat(
        "UprightTuningPin", _srgb_hex("4c4444"), metallic=0.90, roughness=0.22
    )
    mat_bracket = make_mat(
        "UprightActionBracket", _srgb_hex("1c181a"), metallic=0.52, roughness=0.36
    )
    mat_felt_emerald = make_mat(
        "UprightEmeraldFelt", _srgb_hex("1c5439"), metallic=0.0, roughness=0.86
    )
    mat_felt_crimson = make_mat(
        "UprightScarletFelt", _srgb_hex("82241c"), metallic=0.0, roughness=0.84
    )
    mat_felt_black = make_mat(
        "UprightBlackFelt", _srgb_hex("161214"), metallic=0.0, roughness=0.86
    )
    mat_wool = make_mat(
        "HammerWool", _srgb_hex("f2e9dc"), metallic=0.0, roughness=0.82
    )
    mat_ash_wood = make_mat(
        "KeyAshWood", _srgb_hex("dec3a2"), metallic=0.0, roughness=0.46,
        tex_img=imgs["spruce"], orm_img=imgs["spruce_orm"],
        normal_img=imgs["spruce_nrm"], normal_strength=0.16
    )
    # Vertex-colored standard material for single-Draw-Call InstancedMesh action parts & keys
    def _make_vcol_mat(name, roughness=0.68, metal=0.05):
        m = bpy.data.materials.new(name=name)
        m.use_backface_culling = True
        nt = m.node_tree
        bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
        bsdf.inputs["Metallic"].default_value = metal
        bsdf.inputs["Roughness"].default_value = roughness
        vc = nt.nodes.new("ShaderNodeVertexColor")
        vc.layer_name = "Col"
        nt.links.new(vc.outputs["Color"], bsdf.inputs["Base Color"])
        return m

    mat_white_key = _make_vcol_mat("PianoIvoryKey", roughness=0.16, metal=0.0)
    # Add clearcoat to ivory/wood key material for realistic glossy piano keytop reflections
    wk_bsdf = next(n for n in mat_white_key.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    if "Coat Weight" in wk_bsdf.inputs:
        wk_bsdf.inputs["Coat Weight"].default_value = 0.48
        wk_bsdf.inputs["Coat Roughness"].default_value = 0.05
    mat_black_key = make_mat(
        "PianoEbonyKey", _srgb_hex("0b0b0c"), metallic=0.0, roughness=0.21, coat=0.42, coat_rough=0.12
    )

    mat_hammer_inst = _make_vcol_mat("UprightHammerInst", roughness=0.74, metal=0.02)
    mat_wippen_inst = _make_vcol_mat("UprightWippenInst", roughness=0.56, metal=0.08)

    def _u_finalize(obj, sharp_deg=34.0, uv_scale=0.8, box_uv=True, weighted_normal=True):
        me = obj.data
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
        bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=1e-6)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        if box_uv:
            uv_layer = bm.loops.layers.uv.verify()
            for f in bm.faces:
                n = f.normal
                ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
                for l in f.loops:
                    co = l.vert.co
                    if az >= ax and az >= ay:
                        u, v = co.x * uv_scale, co.y * uv_scale
                    elif ax >= ay and ax >= az:
                        u, v = co.y * uv_scale, co.z * uv_scale
                    else:
                        u, v = co.x * uv_scale, co.z * uv_scale
                    l[uv_layer].uv = (u * 0.5 + 0.5, v * 0.5 + 0.5)
        bm.to_mesh(me)
        bm.free()
        for p in me.polygons:
            p.use_smooth = True
        if sharp_deg and sharp_deg > 0:
            bm2 = bmesh.new()
            bm2.from_mesh(me)
            rad = math.radians(sharp_deg)
            sharp_indices = [e.index for e in bm2.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > rad]
            bm2.free()
            sh = me.attributes.get("sharp_edge") or me.attributes.new("sharp_edge", "BOOLEAN", "EDGE")
            for idx in sharp_indices:
                sh.data[idx].value = True
        if weighted_normal and len(me.polygons) > 0:
            mod = obj.modifiers.new("WeightedNormal", "WEIGHTED_NORMAL")
            mod.mode = "FACE_AREA"
            mod.keep_sharp = True
            with bpy.context.temp_override(object=obj, active_object=obj):
                bpy.ops.object.modifier_apply(modifier=mod.name)

    def u_box(name, pos_mm, size_mm, mat, rad_mm=2.5, seg=2, rot_deg=(0, 0, 0)):
        bm = bmesh.new()
        bmesh.ops.create_cube(bm, size=1.0)
        bmesh.ops.scale(bm, vec=(size_mm[0] * S, size_mm[1] * S, size_mm[2] * S), verts=bm.verts[:])
        if any(abs(a) > 1e-6 for a in rot_deg):
            bmesh.ops.rotate(bm, verts=bm.verts[:], matrix=Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix())
        bmesh.ops.translate(bm, verts=bm.verts[:], vec=to_b(*pos_mm))
        mesh = bpy.data.meshes.new(name + "_Mesh")
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        assign_mat(obj, mat)
        _u_finalize(obj, sharp_deg=35.0, weighted_normal=False)
        bw = min(rad_mm * S, min(size_mm) * 0.45 * S)
        if bw > 1e-5:
            add_bevel_mod(obj, width=bw, segments=seg, angle_limit=32.0)
        _u_finalize(obj, sharp_deg=35.0, weighted_normal=True)
        return obj

    def u_rod(name, p0_mm, p1_mm, r_mm, mat, sides=12):
        return make_strut_cylinder(name, to_b(*p0_mm), to_b(*p1_mm), r_mm * S, r_mm * S, mat, sides=sides)

    def u_shape_x(name, x_mm, outline_yz_mm, depth_mm, mat, rad_mm=4.0, seg=2):
        bm = bmesh.new()
        hx = depth_mm * 0.5 * S
        cx = x_mm * S
        vb = [bm.verts.new((cx - hx, (y + Y_SHIFT) * S, (z + Z_SHIFT) * S)) for y, z in outline_yz_mm]
        vt = [bm.verts.new((cx + hx, (y + Y_SHIFT) * S, (z + Z_SHIFT) * S)) for y, z in outline_yz_mm]
        bm.faces.new(vb[::-1])
        bm.faces.new(vt)
        m = len(outline_yz_mm)
        for i in range(m):
            j = (i + 1) % m
            bm.faces.new([vb[i], vb[j], vt[j], vt[i]])
        mesh = bpy.data.meshes.new(name + "_Mesh")
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.collection.objects.link(obj)
        assign_mat(obj, mat)
        _u_finalize(obj, sharp_deg=32.0, weighted_normal=False)
        if rad_mm > 0.2:
            add_bevel_mod(obj, width=rad_mm * S, segments=seg, angle_limit=30.0)
        _u_finalize(obj, sharp_deg=32.0, weighted_normal=True)
        return obj

    # Proportioned studio upright keyboard & 4-bank action layout constants (mm)
    # Wider keyboard (STEP=27.0 -> 1404mm keys) & deeper front key overhang (-34..160mm = 194mm exposed)
    BREAKS = (21, 43, 66)
    BANK_SPACE = 20.7
    ACTION_PITCH = 15.57
    BRACKETS = tuple((i - 44) * ACTION_PITCH + (n - (len(BREAKS) - 1) * 0.5) * BANK_SPACE for n, i in enumerate(BREAKS))
    STEP = 27.0
    HALF = 26.0 * STEP
    BLACK_OFFSET = {1: -1.90, 3: 1.90, 6: -2.70, 8: 0.0, 10: 2.70}
    BLACK_WIDTH = 13.8
    KEY_FRONT = -34.0
    HEAD = 28.0
    REAR = 160.0
    KEY_GAP = 1.05

    def lever_center(i):
        return (i - 43.5) * ACTION_PITCH

    key_specs = []
    white_idx = 0
    for i in range(88):
        pitch = 21 + i
        pc = pitch % 12
        is_black = pc in BLACK_OFFSET
        seam = white_idx * STEP - HALF
        if is_black:
            center = seam + BLACK_OFFSET[pc]
            limits = (center - BLACK_WIDTH * 0.5, center + BLACK_WIDTH * 0.5)
        else:
            center = seam + STEP * 0.5
            limits = (seam + KEY_GAP * 0.5, seam + STEP - KEY_GAP * 0.5)
            white_idx += 1
        group = sum(i >= start for start in BREAKS)
        action_x = lever_center(i) + (group - len(BREAKS) * 0.5) * BANK_SPACE
        key_specs.append({
            "pitch": pitch,
            "black": is_black,
            "x": center,
            "limits": limits,
            "action": action_x,
        })
    for i, ks in enumerate(key_specs):
        l, r = ks["limits"]
        if not ks["black"]:
            if i and key_specs[i - 1]["black"]:
                l = key_specs[i - 1]["limits"][1] + 0.49
            if i < 87 and key_specs[i + 1]["black"]:
                r = key_specs[i + 1]["limits"][0] - 0.49
        ks["stem"] = (l, r)

    # ------------------------------------------------------------
    # 1. UPRIGHT CABINET (OPEN-FRONT STUDIO CONSOLE, WIDE PROPORTION)
    # ------------------------------------------------------------
    u_box("CabinetKeybedBase", (0, 208, -54), (1510, 496, 60), mat_lacquer_trim, rad_mm=3.2, seg=1)
    u_box("CabinetKeyslip", (0, -10, -45), (1540, 64, 41), mat_ebony_case, rad_mm=5.0, seg=2)
    u_rod("KeyslipGoldTrim", (-764, -41.5, -30), (764, -41.5, -30), 1.6, mat_brass, sides=10)
    u_box("CabinetApronLip", (0, -8, -69), (1542, 69, 9), mat_lacquer_trim, rad_mm=2.2, seg=1)
    u_box("CabinetUnderApron", (0, -2, -93), (1544, 60, 41), mat_ebony_case, rad_mm=2.8, seg=1)
    # Lower knee panel (dark satin ebony with subtle recessed brass inlay frame) & rear soundboard
    u_box("CabinetLowerPanel", (0, 445, -318), (1596, 144, 446), mat_satin_wood, rad_mm=4.2, seg=1)
    u_box("CabinetLowerPanelCenter", (0, 368, -318), (1340, 12, 326), mat_ebony_case, rad_mm=3.0, seg=1)
    u_rod("LowerPanelTrimTop", (-670, 361, -155), (670, 361, -155), 1.6, mat_brass, sides=10)
    u_rod("LowerPanelTrimBot", (-670, 361, -481), (670, 361, -481), 1.6, mat_brass, sides=10)
    u_rod("LowerPanelTrimL", (-670, 361, -155), (-670, 361, -481), 1.6, mat_brass, sides=10)
    u_rod("LowerPanelTrimR", (670, 361, -155), (670, 361, -481), 1.6, mat_brass, sides=10)
    u_box("CabinetPlinth", (0, 428, -572), (1604, 177, 76), mat_ebony_case, rad_mm=3.5, seg=1)
    u_box("CabinetBackFrame", (0, 526, 78), (1586, 92, 735), mat_satin_wood, rad_mm=3.4, seg=1)
    u_box("PianoSoundboard", (0, 474, 78), (1536, 22, 708), mat_spruce, rad_mm=2.0, seg=1)
    # Exposed rear soundboard, diagonal ribs and load-bearing back posts.
    # Keep the same materials as the action so the posts batch with the case.
    u_box("RearSpruce", (0, 574, -60), (1510, 12, 945), mat_spruce, rad_mm=3, seg=1)
    for i in range(-3, 4):
        u_box("SpruceRib", (i*176, 585, -60), (21, 11, 972), mat_spruce,
              rad_mm=2, seg=1, rot_deg=(0, 23, 0))
    for z in (-532, 416):
        u_box("BackRail", (0, 592, z), (1570, 54, 54), mat_satin_wood, rad_mm=4, seg=2)
    for x in (-742, -370, 0, 370, 742):
        u_box("BackPost", (x, 605, -58), (74, 54, 902), mat_satin_wood, rad_mm=5, seg=2)
        for z in (-490, 374):
            u_box("PostShoe", (x, 607, z), (80, 56, 32), mat_bracket, rad_mm=2, seg=1)
            u_rod("PostBolt", (x, 634, z), (x, 639, z), 8, mat_brass, sides=10)
    u_box("CabinetTopCrown", (0, 461, 456), (1616, 208, 24), mat_ebony_case, rad_mm=3.0, seg=1)
    u_box("CabinetBackBrace", (0, 421, 74), (1484, 24, 195), mat_bracket, rad_mm=2.5, seg=1)

    for sign in (-1, 1):
        u_box(f"SideWall_{sign}", (sign * 782, 445, -84), (41, 252, 1080), mat_satin_wood, rad_mm=4.2, seg=1)
        u_box(f"KeybedSide_{sign}", (sign * 732, 132, -25.5), (72, 348, 81), mat_lacquer_trim, rad_mm=4.2, seg=2)
        cheek_poly = (
            (-42, -117), (-42, -8), (-38, 14), (-22, 26), (164, 26),
            (276, 204), (276, 448), (499, 448), (499, -117),
        )
        u_shape_x(f"CheekShoulder_{sign}", sign * 782, cheek_poly, 44, mat_ebony_case, rad_mm=4.5, seg=2)
        u_rod(f"CheekBrassA_{sign}", (sign * 759, -22, 27), (sign * 759, 165, 29), 1.85, mat_brass, sides=10)
        u_rod(f"CheekBrassB_{sign}", (sign * 759, 165, 29), (sign * 759, 274, 203), 1.85, mat_brass, sides=10)
        u_rod(f"CheekBrassC_{sign}", (sign * 759, 274, 203), (sign * 759, 274, 444), 1.85, mat_brass, sides=10)
        u_box(f"FrontLeg_{sign}", (sign * 736, 32, -362), (54, 71, 490), mat_satin_wood, rad_mm=4.2, seg=1)
        u_box(f"FloorToe_{sign}", (sign * 737, 250, -604), (62, 545, 42), mat_lacquer_trim, rad_mm=3.6, seg=1)
        u_box(f"ToeBrassTip_{sign}", (sign * 737, -14, -614), (65, 24, 22), mat_brass, rad_mm=1.8, seg=1)

    # Hinged open top lid (-14 deg) + 4 brass hinges + stay rods
    hinge_pos = Vector((0, 557, 470))
    tilt_lid = Euler((math.radians(-14.0), 0.0, 0.0), "XYZ").to_matrix()
    lid_center = hinge_pos + tilt_lid @ Vector((0, -128, 7.2))
    lip_center = hinge_pos + tilt_lid @ Vector((0, -260, 2.0))
    u_box("PianoLid", (lid_center.x, lid_center.y, lid_center.z), (1626, 279, 21), mat_ebony_case, rad_mm=3.6, seg=2, rot_deg=(-14, 0, 0))
    u_box("PianoLidLip", (lip_center.x, lip_center.y, lip_center.z), (1628, 22, 21), mat_lacquer_trim, rad_mm=3.2, seg=1, rot_deg=(-14, 0, 0))
    for hx in (-650, -275, 275, 650):
        u_rod(f"LidHinge_{hx}", (hx - 33, 557, 470), (hx + 33, 557, 470), 4.6, mat_brass, sides=12)
    for sx in (-760, 760):
        u_rod(f"LidStay_{sx}", (sx, 412, 468), (sx, 375, 508), 3.4, mat_pin, sides=10)
        u_rod(f"LidStayPin_{sx}", (sx - 5, 412, 468), (sx + 5, 412, 468), 4.4, mat_brass, sides=10)

    # 3-Pedal Upright Plinth Box & Clickable Brass Pedals (Una Corda, Sostenuto, Sustain)
    u_box("PedalPlinthBox", (0, 326, -586), (360, 52, 76), mat_lacquer_trim, rad_mm=3.5, seg=1)
    u_box("PedalBrassEscutcheon", (0, 300, -586), (292, 8, 48), mat_brass, rad_mm=1.6, seg=1)
    for px_mm, pname in [(-82.0, "Pedal_UnaCorda"), (0.0, "Pedal_Sostenuto"), (82.0, "Pedal_Sustain")]:
        bm_ped = bmesh.new()
        pts_ped = [(0.0, 0.0, 0.0), (0.0, -76.0 * S, -4.0 * S), (0.0, -124.0 * S, -9.0 * S)]
        rads_ped = [11.5 * S, 13.0 * S, 15.8 * S]
        frames_p = _parallel_transport_frames(pts_ped)
        rings_p = []
        for pt, rp, (_, nv, bv) in zip(pts_ped, rads_ped, frames_p):
            ring = []
            for s in range(12):
                a = 2.0 * math.pi * s / 12
                ring.append(bm_ped.verts.new(Vector(pt) + nv * math.cos(a) * rp + bv * math.sin(a) * (rp * 0.42)))
            rings_p.append(ring)
        for ii in range(len(rings_p) - 1):
            for s in range(12):
                sn = (s + 1) % 12
                bm_ped.faces.new([rings_p[ii][s], rings_p[ii][sn], rings_p[ii + 1][sn], rings_p[ii + 1][s]])
        bm_ped.faces.new(rings_p[0][::-1])
        bm_ped.faces.new(rings_p[-1])
        ped_obj = make_obj_from_bm(pname, bm_ped, mat_brass, sharp_deg=45.0, weighted_normal=True)
        ped_obj.location = to_b(px_mm, 302.0, -595.0)

    # ------------------------------------------------------------
    # 2. CAST-IRON HARP FRAME, PRESSURE BAR, TUNING PINS & STRINGS
    # ------------------------------------------------------------
    u_box("IronPlateBack", (0, 455, 178), (1520, 34, 510), mat_plate, rad_mm=6.5, seg=2)
    u_box("IronTopRib", (0, 435, 418), (1512, 22, 24), mat_plate, rad_mm=4.5, seg=2)
    u_box("IronPinShelf", (0, 427, 406), (1504, 15, 6), mat_plate, rad_mm=2.2, seg=1)
    for rx_mm in (-738, 738):
        u_box(f"IronSideRib_{rx_mm}", (rx_mm, 423, 254), (29, 35, 320), mat_plate, rad_mm=5.0, seg=2)
    for rx_mm in BRACKETS:
        u_box(f"IronStrut_{int(rx_mm)}", (rx_mm, 422, 296), (15, 36, 250), mat_plate, rad_mm=4.5, seg=2)
        u_box(f"IronStrutCap_{int(rx_mm)}", (rx_mm, 422, 402), (21, 38, 29), mat_plate, rad_mm=5.0, seg=2)
    for bx_mm in (-695, -485, -260, -28, 165, 420, 685):
        u_rod(f"FrameBolt_{bx_mm}", (bx_mm, 426, 418), (bx_mm, 419, 418), 6.2, mat_pin, sides=8)

    u_box("PressureBarFelt", (0, 419, 330), (1464, 8, 20), mat_felt_emerald, rad_mm=1.6, seg=1)
    for a_mm, b_mm in zip((-736, *BRACKETS), (*BRACKETS, 736)):
        u_rod(f"PressureBar_{int(a_mm)}", (a_mm + 11, 408, 332), (b_mm - 11, 408, 332), 5.8, mat_brass, sides=12)
        for px_mm in (a_mm + 44, (a_mm + b_mm) * 0.5, b_mm - 44):
            u_rod(f"PressureScrew_{int(px_mm)}", (px_mm, 419, 331), (px_mm, 397, 331), 3.1, mat_brass, sides=8)

    # Combined TuningPins + TrebleStrings + BassStrings
    bm_pins = bmesh.new()
    bm_treble = bmesh.new()
    bm_bass = bmesh.new()
    for i, ks in enumerate(key_specs):
        ax = ks["action"]
        if i < BREAKS[0]:
            offsets = (0.0,) if i < 7 else (-2.6, 2.6)
            r_mm = 1.08 - 0.014 * i
            bm_target = bm_bass
            segs = 6
        else:
            offsets = (-3.6, 0.0, 3.6)
            r_mm = 0.54 - 0.0012 * i
            bm_target = bm_treble
            segs = 5
        for n, d in enumerate(offsets):
            a = ax + d
            group = sum(i >= j for j in BREAKS)
            left_i, right_i = (0, *BREAKS)[group], (*BREAKS, 88)[group] - 1
            phase = (i - left_i) / max(1, (right_i - left_i))
            drift = (-18.0 if not group else 7.0) - 14.0 * phase
            if group == len(BREAKS):
                drift += 15.0 * phase
            b = ax + drift + (n - (len(offsets) - 1) * 0.5) * 4.8
            z = 388.0 - n * 24.0 - 11.0 * (i % 2) - (ax + 700.0) * 0.008
            p_end = to_b(b, 410.0, z)
            p_mid = to_b(a, 417.9, 272.0)
            bass_fan = (175.0 - 5.4 * i) if i < BREAKS[0] else 0.0
            p_start = to_b(a + (a - b) * 1.58 + bass_fan, 416.9, 105.0)
            for s0, s1 in ((p_start, p_mid), (p_mid, p_end)):
                vec = s1 - s0
                if vec.length > 1e-4:
                    mx = Matrix.Translation((s0 + s1) * 0.5) @ vec.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
                    bmesh.ops.create_cone(bm_target, cap_ends=False, cap_tris=False, segments=segs,
                                          radius1=r_mm * S, radius2=r_mm * S, depth=vec.length, matrix=mx)
            pin_vec = to_b(b, 411.0, z) - to_b(b, 431.0, z)
            pmx = Matrix.Translation((to_b(b, 411.0, z) + to_b(b, 431.0, z)) * 0.5) @ pin_vec.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
            bmesh.ops.create_cone(bm_pins, cap_ends=True, cap_tris=False, segments=6,
                                  radius1=3.9 * S, radius2=3.9 * S, depth=pin_vec.length, matrix=pmx)

    make_obj_from_bm("TrebleStrings", bm_treble, mat_steel, sharp_deg=60.0)
    make_obj_from_bm("BassStrings", bm_bass, mat_copper, sharp_deg=60.0)
    make_obj_from_bm("TuningPins", bm_pins, mat_pin, sharp_deg=45.0)

    # ------------------------------------------------------------
    # 3. ACTION RAILS, BRUSHED HAMMER REST BAR & SUPPORTS (ACTION.PY)
    # ------------------------------------------------------------
    u_box("ActionLowerRail", (0, 393, 123), (1450, 35, 21.2), mat_bracket, rad_mm=1.4, seg=1)
    u_box("ActionBeamIron", (0, 383.7, 143.2), (1452, 24, 12.7), mat_pin, rad_mm=1.5, seg=1)
    u_box("ActionBackFelt", (0, 394, 67), (1440, 10, 11), mat_felt_black, rad_mm=0.7, seg=1)
    u_box("ActionWalnutRail", (0, 361, 119.2), (1432, 14, 11), mat_satin_wood, rad_mm=0.7, seg=1)
    u_box("ActionCenterRail", (0, 366, 205), (1460, 14, 10), mat_pin, rad_mm=1.6, seg=1)
    posts = (-736.0, *BRACKETS, 736.0)
    for px_mm in posts:
        bracket_poly = (
            (381, 110), (405, 110), (412, 160), (411, 297), (403, 297),
            (394, 230), (327, 234), (321, 216), (344, 202), (382, 196),
            (388, 153), (380, 140),
        )
        u_shape_x(f"ActionBracket_{int(px_mm)}", px_mm, bracket_poly, 11.5, mat_bracket, rad_mm=1.8, seg=1)
        u_box(f"BracketCap_{int(px_mm)}", (px_mm, 379, 151), (13, 42, 22), mat_bracket, rad_mm=2.5, seg=1, rot_deg=(-8, 0, 0))
        u_rod(f"ActionRimPost_{int(px_mm)}", (px_mm, 315, 201), (px_mm, 315, 251), 6.8, mat_rail_metal, sides=8)
        u_rod(f"ActionBrassCollar_{int(px_mm)}", (px_mm - 7.5, 309, 221), (px_mm + 7.5, 309, 221), 12.6, mat_brass, sides=16)
        u_rod(f"ActionNut_{int(px_mm)}", (px_mm, 298, 221), (px_mm, 291, 221), 5.6, mat_brass, sides=12)
        u_rod(f"DamperPost_{int(px_mm)}", (px_mm, 363, 298), (px_mm, 363, 322), 4.8, mat_brass, sides=10)
        if abs(px_mm) > 550:
            u_rod(f"EndRestPost_{int(px_mm)}", (px_mm, 313, 8), (px_mm, 313, 214), 5.6, mat_pin, sides=10)

    # Machined cylindrical brushed hammer rest rail + emerald/scarlet cushion
    u_rod("HammerRestRail", (-748.0, 309, 221), (748.0, 309, 221), 11.4, mat_rail_metal, sides=18)
    u_rod("RestRailTrimLow", (-748.0, 298.8, 211.2), (748.0, 298.8, 211.2), 1.65, mat_brass, sides=10)
    u_rod("RestRailTrimHigh", (-748.0, 299.6, 230.2), (748.0, 299.6, 230.2), 1.25, mat_brass, sides=10)
    u_box("RestRailEbonyLip", (0, 316, 208), (1492, 18, 5.5), mat_ebony_case, rad_mm=1.1, seg=1)
    u_box("RestRailFeltBack", (0, 326, 225), (1480, 7, 27), mat_felt_crimson, rad_mm=1.0, seg=1, rot_deg=(-8, 0, 0))
    u_box("UpperDamperGuide", (0, 369, 316), (1504, 39, 12), mat_ebony_case, rad_mm=2.2, seg=1)
    u_rod("DamperGuideBrass", (-750, 349.6, 316), (750, 349.6, 316), 1.45, mat_brass, sides=10)
    u_box("UpperDamperFelt", (0, 390, 303), (1504, 6, 26), mat_felt_emerald, rad_mm=0.4, seg=1)

    # ------------------------------------------------------------
    # 4. 88 KEYS WITH WOOD CORE + ROLLED-SHOULDER BLACK KEYS (KEYBOARD.PY)
    # ------------------------------------------------------------
    fit_rng = np.random.default_rng(3415)
    white_key_meshes = {}
    black_key_mesh = None
    pivot_y_mm = 222.0
    pivot_z_mm = -15.0
    key_pivot_b = to_b(0.0, pivot_y_mm, pivot_z_mm)

    def _add_local_box(bm, cx, cy, cz, sx, sy, sz, col_rgb=None, col_layer=None):
        ret = bmesh.ops.create_cube(bm, size=1.0)
        verts = ret["verts"]
        bmesh.ops.scale(bm, vec=(sx * S, sy * S, sz * S), verts=verts)
        bmesh.ops.translate(bm, verts=verts, vec=(cx * S, cy * S, cz * S))
        if col_layer is not None and col_rgb is not None:
            for v in verts:
                for l in v.link_loops:
                    l[col_layer] = (*col_rgb, 1.0)
        return verts

    def _add_extruded_poly_z(bm, poly_xy_mm, z0_mm, z1_mm, col_layer=None, col_rgb=None):
        vb = [bm.verts.new((px * S, py * S, z0_mm * S)) for px, py in poly_xy_mm]
        vt = [bm.verts.new((px * S, py * S, z1_mm * S)) for px, py in poly_xy_mm]
        faces = [bm.faces.new(vb[::-1]), bm.faces.new(vt)]
        m = len(poly_xy_mm)
        for ii in range(m):
            jj = (ii + 1) % m
            faces.append(bm.faces.new([vb[ii], vb[jj], vt[jj], vt[ii]]))
        if col_layer is not None and col_rgb is not None:
            for f in faces:
                for l in f.loops:
                    l[col_layer] = (*col_rgb, 1.0)
        return faces

    ivory_lin = _srgb_hex("f8f4ed")
    ash_lin = _srgb_hex("d9be9f")

    for ks in key_specs:
        midi = ks["pitch"]
        kx_mm = ks["x"]
        if not ks["black"]:
            l_mm, r_mm = ks["limits"]
            a_mm, b_mm = ks["stem"]
            dl = round(a_mm - l_mm, 2)
            dr = round(r_mm - b_mm, 2)
            # Group by notch topology (4 canonical L-notch shapes across 52 white keys)
            topo_key = (dl > 0.5, dr > 0.5)
            if topo_key in white_key_meshes:
                k_obj = bpy.data.objects.new(f"Key_{midi}", white_key_meshes[topo_key])
                bpy.context.collection.objects.link(k_obj)
            else:
                hw = (STEP - KEY_GAP) * 0.5
                notch_y = (HEAD - 1.05) - pivot_y_mm
                y0_cap = KEY_FRONT - pivot_y_mm
                y1_cap = REAR - pivot_y_mm
                tl = (-hw + 7.4) if (dl > 0.5) else -hw
                tr = (hw - 7.4) if (dr > 0.5) else hw
                poly_cap = [(tl, y1_cap), (tr, y1_cap), (tr, notch_y), (hw, notch_y), (hw, y0_cap), (-hw, y0_cap), (-hw, notch_y), (tl, notch_y)]
                # Ivory top cap + recessed ash wood core + ivory front lip return (single Mesh with COLOR_0)
                bm_k = bmesh.new()
                col_k = bm_k.loops.layers.color.new("Col")
                _add_extruded_poly_z(bm_k, poly_cap, (0.0 - 2.04 - pivot_z_mm), (0.0 - pivot_z_mm), col_k, ivory_lin)
                ins = 0.35
                poly_wood = [
                    (tl + ins, y1_cap), (tr - ins, y1_cap),
                    (tr - ins, notch_y), (hw - ins, notch_y),
                    (hw - ins, y0_cap + 3.6), (-hw + ins, y0_cap + 3.6),
                    (-hw + ins, notch_y), (tl + ins, notch_y),
                ]
                _add_extruded_poly_z(bm_k, poly_wood, (-23.6 - pivot_z_mm), (-2.05 - pivot_z_mm), col_k, ash_lin)
                lip_poly = [(-hw + 0.1, y0_cap), (hw - 0.1, y0_cap), (hw - 0.1, y0_cap + 2.2), (-hw + 0.1, y0_cap + 2.2)]
                _add_extruded_poly_z(bm_k, lip_poly, (-21.4 - pivot_z_mm), (-2.04 - pivot_z_mm), col_k, ivory_lin)

                mesh_k = bpy.data.meshes.new(f"Key_{midi}_Mesh")
                bm_k.to_mesh(mesh_k)
                bm_k.free()
                k_obj = bpy.data.objects.new(f"Key_{midi}", mesh_k)
                bpy.context.collection.objects.link(k_obj)
                assign_mat(k_obj, mat_white_key)
                _u_finalize(k_obj, sharp_deg=32.0, weighted_normal=False)
                add_bevel_mod(k_obj, width=0.38 * S, segments=1, angle_limit=34.0)
                _u_finalize(k_obj, sharp_deg=32.0, weighted_normal=True)
                white_key_meshes[topo_key] = k_obj.data
            k_obj.location = (kx_mm * S, key_pivot_b.y, key_pivot_b.z)
            # Subtle micro-leveling jitter just like real piano keys (keyboard.py)
            k_obj.rotation_euler = (
                math.radians(float(fit_rng.uniform(-0.06, 0.06))),
                math.radians(float(fit_rng.uniform(-0.28, 0.28))),
                0.0,
            )
        else:
            if black_key_mesh is not None:
                k_obj = bpy.data.objects.new(f"Key_{midi}", black_key_mesh)
                bpy.context.collection.objects.link(k_obj)
            else:
                # 9-point sloped-nose, rolled-shoulder ebony sharp from keyboard.py
                w = BLACK_WIDTH * 0.5
                outline = (
                    (HEAD, -9.0, w), (HEAD, 0.0, w), (HEAD + 3.89, 9.2, 5.36),
                    (HEAD + 5.92, 11.78, 5.14), (HEAD + 8.48, 12.55, 5.03),
                    (REAR, 12.55, 5.03), (REAR, -9.0, w),
                )
                bm_b = bmesh.new()
                n_o = len(outline)
                v_l = [bm_b.verts.new((-h * S, (y - pivot_y_mm) * S, (z - pivot_z_mm) * S)) for y, z, h in outline]
                v_r = [bm_b.verts.new((h * S, (y - pivot_y_mm) * S, (z - pivot_z_mm) * S)) for y, z, h in outline]
                bm_b.faces.new(v_l[::-1])
                bm_b.faces.new(v_r)
                for ii in range(n_o):
                    jj = (ii + 1) % n_o
                    bm_b.faces.new([v_l[ii], v_l[jj], v_r[jj], v_r[ii]])
                mesh_b = bpy.data.meshes.new("Key_Black_Mesh")
                bm_b.to_mesh(mesh_b)
                bm_b.free()
                k_obj = bpy.data.objects.new(f"Key_{midi}", mesh_b)
                bpy.context.collection.objects.link(k_obj)
                assign_mat(k_obj, mat_black_key)
                _u_finalize(k_obj, sharp_deg=32.0, weighted_normal=False)
                add_bevel_mod(k_obj, width=0.58 * S, segments=2, angle_limit=30.0)
                _u_finalize(k_obj, sharp_deg=32.0, weighted_normal=True)
                black_key_mesh = k_obj.data
            k_obj.location = (kx_mm * S, key_pivot_b.y, key_pivot_b.z)
            k_obj.rotation_euler = (
                math.radians(float(fit_rng.uniform(-0.05, 0.05))),
                math.radians(float(fit_rng.uniform(-0.22, 0.22))),
                0.0,
            )

    # ------------------------------------------------------------
    # 5. PROTOTYPE ACTION PARTS (PIANO WIPPENS + HAMMERS FOR INSTANCEDMESH)
    # ------------------------------------------------------------
    def _add_proto_part_box(bm, col_layer, pivot_mm, cx_mm, cy_mm, cz_mm, sx_mm, sy_mm, sz_mm, hex_col, rot_deg=(0, 0, 0)):
        c_lin = _srgb_hex(hex_col)
        ret = bmesh.ops.create_cube(bm, size=1.0)
        verts = ret["verts"]
        bmesh.ops.scale(bm, vec=(sx_mm * S, sy_mm * S, sz_mm * S), verts=verts)
        if any(abs(a) > 1e-6 for a in rot_deg):
            bmesh.ops.rotate(bm, verts=verts, matrix=Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix())
        bmesh.ops.translate(bm, verts=verts, vec=(
            (cx_mm - pivot_mm[0]) * S,
            (cy_mm - pivot_mm[1]) * S,
            (cz_mm - pivot_mm[2]) * S,
        ))
        for v in verts:
            for l in v.link_loops:
                l[col_layer] = (*c_lin, 1.0)

    def _add_proto_rod(bm, col_layer, pivot_mm, p0_mm, p1_mm, r_mm, hex_col, sides=8):
        c_lin = _srgb_hex(hex_col)
        v0 = Vector(((p0_mm[0] - pivot_mm[0]) * S, (p0_mm[1] - pivot_mm[1]) * S, (p0_mm[2] - pivot_mm[2]) * S))
        v1 = Vector(((p1_mm[0] - pivot_mm[0]) * S, (p1_mm[1] - pivot_mm[1]) * S, (p1_mm[2] - pivot_mm[2]) * S))
        vec = v1 - v0
        if vec.length < 1e-6:
            return
        mx = Matrix.Translation((v0 + v1) * 0.5) @ vec.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
        ret = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=sides,
                                    radius1=r_mm * S, radius2=r_mm * S, depth=vec.length, matrix=mx)
        for v in ret["verts"]:
            for l in v.link_loops:
                l[col_layer] = (*c_lin, 1.0)

    def _add_proto_shape_x(bm, col_layer, pivot_mm, outline_yz_mm, width_mm, hex_col, rot_deg=(0, 0, 0), center_mm=(0, 0, 0)):
        c_lin = _srgb_hex(hex_col)
        hx = width_mm * 0.5 * S
        vb = [bm.verts.new((-hx, y * S, z * S)) for y, z in outline_yz_mm]
        vt = [bm.verts.new((hx, y * S, z * S)) for y, z in outline_yz_mm]
        faces = [bm.faces.new(vb[::-1]), bm.faces.new(vt)]
        m = len(outline_yz_mm)
        for ii in range(m):
            jj = (ii + 1) % m
            faces.append(bm.faces.new([vb[ii], vb[jj], vt[jj], vt[ii]]))
        verts = vb + vt
        if any(abs(a) > 1e-6 for a in rot_deg):
            bmesh.ops.rotate(bm, verts=verts, matrix=Euler(tuple(math.radians(a) for a in rot_deg), "XYZ").to_matrix())
        bmesh.ops.translate(bm, verts=verts, vec=(
            (center_mm[0] - pivot_mm[0]) * S,
            (center_mm[1] - pivot_mm[1]) * S,
            (center_mm[2] - pivot_mm[2]) * S,
        ))
        for f in faces:
            for l in f.loops:
                l[col_layer] = (*c_lin, 1.0)

    # 5a. Prototype Wippen + Backcheck + Jack + Rear Key Capstan (pivot at y=389, z=62)
    wip_pivot = (0.0, 389.0, 62.0)
    bm_wip = bmesh.new()
    col_wip = bm_wip.loops.layers.color.new("Col")
    _add_proto_shape_x(bm_wip, col_wip, wip_pivot, (
        (317.0, 64.0), (322.0, 70.5), (386.0, 71.0), (396.0, 67.0),
        (394.0, 56.0), (374.0, 55.0), (338.0, 57.0), (338.0, 49.0),
        (324.0, 49.0), (324.0, 57.0), (319.0, 59.0),
    ), 10.9, "dfc2a6")
    _add_proto_part_box(bm_wip, col_wip, wip_pivot, 0, 331, 47.4, 9.7, 13.9, 3.4, "1d5239")
    _add_proto_part_box(bm_wip, col_wip, wip_pivot, 0, 303.4, 142.25, 10.0, 11.2, 30.8, "e6caac", rot_deg=(11.9, 0, 0))
    _add_proto_part_box(bm_wip, col_wip, wip_pivot, 0, 305.5, 149.4, 10.1, 4.2, 31.2, "1d5239", rot_deg=(11.9, 0, 0))
    _add_proto_part_box(bm_wip, col_wip, wip_pivot, 0, 306.8, 151.6, 9.9, 1.4, 30.8, "946649", rot_deg=(11.9, 0, 0))
    _add_proto_rod(bm_wip, col_wip, wip_pivot, (0, 331, 67), (0, 306.3, 128.3), 1.1, "cfc6ba", sides=6)
    _add_proto_shape_x(bm_wip, col_wip, wip_pivot, (
        (337, 73), (341, 81), (352, 82), (355, 143), (362, 143), (361, 73), (355, 70),
    ), 7.8, "70452f")
    _add_proto_part_box(bm_wip, col_wip, wip_pivot, -3.6, 312, 108, 1.4, 6.2, 17.5, "c2b6a4", rot_deg=(-38.5, 0, 0))
    _add_proto_rod(bm_wip, col_wip, wip_pivot, (-2.5, 326, 69), (-2.5, 312, 107), 0.75, "ffefeb", sides=6)
    # Key lever rear & brass capstan screw sitting cleanly beneath wippen heel
    _add_proto_part_box(bm_wip, col_wip, wip_pivot, 0, 345, 7.8, 12.2, 88.0, 20.0, "d9be9f")
    _add_proto_rod(bm_wip, col_wip, wip_pivot, (0, 332, 12), (0, 332, 44), 1.5, "deb26c", sides=8)
    _add_proto_rod(bm_wip, col_wip, wip_pivot, (0, 332, 41), (0, 332, 45), 4.6, "ce955b", sides=10)

    mesh_wip = bpy.data.meshes.new("PianoWippens_Mesh")
    bm_wip.to_mesh(mesh_wip)
    bm_wip.free()
    wip_obj = bpy.data.objects.new("PianoWippens", mesh_wip)
    bpy.context.collection.objects.link(wip_obj)
    assign_mat(wip_obj, mat_wippen_inst)
    _u_finalize(wip_obj, sharp_deg=42.0, weighted_normal=False)
    wip_obj.location = to_b(*wip_pivot)

    # 5b. Prototype Upright Hammer Assembly (pivot at y=357, z=150)
    ham_pivot = (0.0, 357.0, 150.0)
    bm_ham = bmesh.new()
    col_ham = bm_ham.loops.layers.color.new("Col")
    _add_proto_part_box(bm_ham, col_ham, ham_pivot, 0, 356.5, 151.4, 10.2, 19.1, 23.6, "70452f", rot_deg=(6.0, 0, 0))
    _add_proto_part_box(bm_ham, col_ham, ham_pivot, 0, 352.9, 141.2, 10.6, 15.2, 6.0, "120e10")
    _add_proto_rod(bm_ham, col_ham, ham_pivot, (0, 350.6, 156.0), (0, 325.9, 276.4), 2.66, "9d826e", sides=8)
    _add_proto_rod(bm_ham, col_ham, ham_pivot, (0, 352.0, 158.4), (0, 318.2, 147.8), 2.2, "e6c8aa", sides=8)
    _add_proto_part_box(bm_ham, col_ham, ham_pivot, 0, 322.0, 151.5, 10.2, 11.5, 24.3, "dfc2a6", rot_deg=(15.7, 0, 0))
    _add_proto_part_box(bm_ham, col_ham, ham_pivot, 0, 314.8, 149.8, 10.2, 5.3, 22.2, "946649", rot_deg=(15.7, 0, 0))
    # Sculpted hammer beech core + emerald underfelt + curved white wool head (rx 14.5 deg around (311, 275))
    h_tilt = (14.5, 0.0, 0.0)
    head_rot = Euler((math.radians(14.5), 0.0, 0.0), "XYZ").to_matrix()
    head_org = Vector((0.0, 311.0, 275.0))

    def _add_hammer_head_shape(outline_yz, width_mm, hex_c):
        c_lin = _srgb_hex(hex_c)
        hx = width_mm * 0.5 * S
        vb = [bm_ham.verts.new((-hx, (y - 311.0) * S, z * S)) for y, z in outline_yz]
        vt = [bm_ham.verts.new((hx, (y - 311.0) * S, z * S)) for y, z in outline_yz]
        faces = [bm_ham.faces.new(vb[::-1]), bm_ham.faces.new(vt)]
        m = len(outline_yz)
        for ii in range(m):
            jj = (ii + 1) % m
            faces.append(bm_ham.faces.new([vb[ii], vb[jj], vt[jj], vt[ii]]))
        verts = vb + vt
        bmesh.ops.rotate(bm_ham, verts=verts, matrix=head_rot)
        bmesh.ops.translate(bm_ham, verts=verts, vec=(
            (head_org.x - ham_pivot[0]) * S,
            (head_org.y - ham_pivot[1]) * S,
            (head_org.z - ham_pivot[2]) * S,
        ))
        for f in faces:
            for l in f.loops:
                l[col_ham] = (*c_lin, 1.0)

    _add_hammer_head_shape(((311, -5.7), (311, 5.3), (346, 7.1), (367, 1.6), (355, -8.8), (338, -7.0)), 10.6, "e6c8aa")
    _add_hammer_head_shape(((345, 5.6), (351, 10.2), (370, 4.0), (371, -4.0), (350, -8.8)), 10.8, "1d5239")
    wool_outline = [(335, 6.3), (340, 13.5), (351, 15.5), (363, 15.0)]
    for jj in range(1, 9):
        t_ang = math.pi * 0.5 - math.pi * jj / 9.0
        wool_outline.append((363.0 + 19.2 * math.cos(t_ang), 15.0 * math.sin(t_ang)))
    wool_outline.extend([(363, -14.0), (348, -12.8), (339, -6.6), (348, -8.0), (366, -3.5), (366, 7.2), (349, 8.5)])
    _add_hammer_head_shape(wool_outline, 11.1, "f5ece0")

    mesh_ham = bpy.data.meshes.new("PianoHammers_Mesh")
    bm_ham.to_mesh(mesh_ham)
    bm_ham.free()
    ham_obj = bpy.data.objects.new("PianoHammers", mesh_ham)
    bpy.context.collection.objects.link(ham_obj)
    assign_mat(ham_obj, mat_hammer_inst)
    _u_finalize(ham_obj, sharp_deg=42.0, weighted_normal=False)
    ham_obj.location = to_b(*ham_pivot)

    build_artist_bench(mat_ebony_case, mat_brass, mat_felt_black, imgs)
    out_path = os.path.join(OUT_DIR, "grand_piano.glb")
    export_compressed_glb(out_path, "88-Key Open-Front Studio Upright Piano", max_kb=350)


# ============================================================
# 2. CONCERT PEDAL HARP (28-STRING LYON & HEALY CLASS)
# ============================================================
def build_harp_lyre():
    clear_scene()
    imgs = generate_textures()

    mat_gold = make_mat("HarpGildedGold", (0.98, 0.77, 0.34), metallic=0.95, roughness=0.18, coat=0.35,
                        orm_img=imgs["brass_orm"], normal_img=imgs["brass_nrm"], normal_strength=0.22)
    mat_mahogany = make_mat("HarpMahogany", (0.28, 0.09, 0.05), metallic=0.0, roughness=0.24, coat=0.60,
                            tex_img=imgs["rosewood"], orm_img=imgs["rosewood_orm"],
                            normal_img=imgs["rosewood_nrm"], normal_strength=0.38)
    mat_spruce = make_mat("HarpSpruce", (0.82, 0.62, 0.34), metallic=0.0, roughness=0.30, coat=0.3,
                          tex_img=imgs["spruce"], orm_img=imgs["spruce_orm"],
                          normal_img=imgs["spruce_nrm"], normal_strength=0.38)
    mat_brass = make_mat("HarpBrassAction", (0.91, 0.778, 0.423), metallic=0.95, roughness=0.16,
                         orm_img=imgs["brass_orm"])

    # Pedestal Base & Molding with scale baked directly in bmesh (zero unapplied scale!)
    make_lathe("HarpPedestalBase", [
        (0.0, 0.045), (0.36, 0.045), (0.38, 0.085), (0.35, 0.135), (0.29, 0.155), (0.0, 0.155)
    ], (0.0, 0.0, 0.0), mat_mahogany, segments=32, scale_xy=(1.55, 0.78))

    make_lathe("HarpBaseMolding", [
        (0.0, 0.135), (0.34, 0.135), (0.365, 0.152), (0.33, 0.172), (0.0, 0.172)
    ], (0.0, 0.0, 0.0), mat_gold, segments=32, scale_xy=(1.42, 0.72))

    # Extend the plinth under the pillar heel and tie it into the pedestal.
    make_lathe("HarpHeel", [(0, 0.055), (0.125, 0.055), (0.15, 0.082),
                           (0.135, 0.127), (0.118, 0.15), (0, 0.15)],
               (-0.49, 0, 0), mat_mahogany, segments=24, scale_xy=(1.36, 1))
    make_lathe("HarpHeelBead", [(0, 0.133), (0.134, 0.133), (0.138, 0.145), (0.13, 0.154), (0, 0.154)],
               (-0.49, 0, 0), mat_gold, segments=24, scale_xy=(1.36, 1))

    # 4 Carved Scroll Feet resting squarely at Z = 0.000
    for fi, (fx, fy, frot) in enumerate([(-0.44, 0.16, 0.3), (-0.44, -0.16, -0.3), (0.44, 0.16, -0.3), (0.44, -0.16, 0.3)]):
        make_lathe(f"HarpFoot_{fi}", [
            (0.0, 0.000), (0.055, 0.000), (0.068, 0.024), (0.052, 0.052), (0.036, 0.065), (0.0, 0.065)
        ], (fx, fy, 0.0), mat_gold, segments=14, rot_euler=(0, 0, frot))

    # 7 Brass Concert Harp Pedals
    for pi in range(7):
        ang = -0.85 + (pi / 6.0) * 1.70
        p_in = Vector((math.sin(ang) * 0.24, -math.cos(ang) * 0.16, 0.085))
        p_out = Vector((math.sin(ang) * 0.46, -math.cos(ang) * 0.37, 0.062))
        make_strut_cylinder(f"HarpPedal_{pi}", p_in, p_out, 0.011, 0.016, mat_brass, sides=10)
        make_box("HarpPedalPad", p_out, (0.049, 0.066, 0.019), mat_gold, 0.006, 1, rot_euler=(0, 0, ang))

    # Fluted Neoclassical Gilded Column
    px_col = -0.56
    make_lathe("HarpColumnFoot", [
        (0.0, 0.145), (0.105, 0.145), (0.112, 0.19), (0.085, 0.25), (0.072, 0.30), (0.0, 0.30)
    ], (px_col, 0.0, 0.0), mat_gold, segments=24)

    bm_col = bmesh.new()
    segs_z, sides_c = 14, 64
    c_rings = []
    for iz in range(segs_z + 1):
        u = iz / segs_z
        zc = 0.28 + u * 1.76
        r_base = 0.062 - 0.012 * u + 0.008 * math.sin(u * math.pi)
        ring = []
        for s in range(sides_c):
            a = 2.0 * math.pi * s / sides_c
            flute = -0.0038 * (0.5 + 0.5 * math.cos(a * 16.0)) * math.sin(u * math.pi)
            r_pt = r_base + flute
            ring.append(bm_col.verts.new((px_col + math.cos(a) * r_pt, math.sin(a) * r_pt, zc)))
        c_rings.append(ring)
    for iz in range(segs_z):
        for s in range(sides_c):
            sn = (s + 1) % sides_c
            bm_col.faces.new([c_rings[iz][s], c_rings[iz][sn], c_rings[iz+1][sn], c_rings[iz+1][s]])
    bm_col.faces.new(c_rings[0][::-1]); bm_col.faces.new(c_rings[-1])
    make_obj_from_bm("HarpPillar", bm_col, mat_gold, sharp_deg=50.0)

    # Sculpted Classical Crown Capital (tiered acanthus bell + torus collars + carved finial)
    make_lathe("HarpCrown", [
        (0.0, 2.01), (0.068, 2.01), (0.086, 2.03), (0.076, 2.05),
        (0.110, 2.11), (0.122, 2.15), (0.095, 2.19), (0.105, 2.21),
        (0.068, 2.24), (0.036, 2.27), (0.018, 2.31), (0.0, 2.33)
    ], (px_col, 0.0, 0.0), mat_gold, segments=24)

    # Flared leaf relief around the crown and turned darkwood collars.
    for z, r in [(0.30, 0.074), (1.985, 0.061), (2.19, 0.108)]:
        make_lathe("HarpCollar", [(0, -0.013), (r, -0.013), (r + 0.003, 0),
                                (r, 0.013), (0, 0.013)], (px_col, 0, z), mat_mahogany, segments=24)
    leaves = bmesh.new()
    for i in range(12):
        a = math.tau * i / 12
        leaf = [Vector((px_col + r * math.cos(a), r * math.sin(a), z))
                for r, z in [(0.052, 1.97), (0.078, 2.045), (0.116, 2.10), (0.131, 2.145), (0.13, 2.17)]]
        _bm_add_tube(leaves, leaf, [0.003, 0.009, 0.019, 0.012, 0.002], sides=7)
    make_obj_from_bm("HarpAcanthus", leaves, mat_gold)

    # Split Resonator Soundbox (Mahogany Shell + Spruce Front Board)
    sb_pts = catmull_rom_chain([(-0.20, 0.0, 0.14), (0.046, 0.0, 0.62),
                                (0.32, 0.0, 1.12), (0.56, 0.0, 1.54)], subdiv=6)
    sb_frames = _parallel_transport_frames(sb_pts)
    bm_back = bmesh.new()
    bm_face = bmesh.new()
    back_rings, face_strips = [], []
    n_sb = len(sb_pts)
    for i, (pt, _) in enumerate(zip(sb_pts, sb_frames)):
        t = i / (n_sb - 1)
        wy = 0.21 * (1.0 - 0.66 * t) + 0.02
        dx_back = 0.24 * (1.0 - 0.62 * t) + 0.025
        pv = Vector(pt)
        b_ring = []
        for k in range(9):
            ang = -math.pi * 0.5 + (k / 8.0) * math.pi
            b_ring.append(bm_back.verts.new(pv + Vector((math.cos(ang) * dx_back, math.sin(ang) * wy, 0.0))))
        back_rings.append(b_ring)

        f_pts = [pv + Vector((-0.012, -wy, 0.0)), pv + Vector((-0.018, 0.0, 0.0)), pv + Vector((-0.012, +wy, 0.0))]
        face_strips.append(([bm_face.verts.new(fp) for fp in f_pts],
                            [bm_face.verts.new(fp + Vector((0.014, 0.0, 0.0))) for fp in f_pts]))

    # Four open, bevelled hand holes on the back of the resonator. Inset
    # elliptical loops in the shell itself so the openings retain parallax.
    ports = (2, 6, 10, 14)
    for i in ports:
        boundary = [back_rings[i][k] for k in (3, 4, 5)]
        boundary += [back_rings[i+1][5], back_rings[i+2][5]]
        boundary += [back_rings[i+3][k] for k in (5, 4, 3)]
        boundary += [back_rings[i+2][3], back_rings[i+1][3]]
        center = (back_rings[i+1][4].co + back_rings[i+2][4].co) / 2
        for scale, recess in ((.88, .002), (.78, -.016)):
            inner = []
            for v in boundary:
                d = v.co - center
                factor = scale / max(1, math.hypot(d.y / abs(back_rings[i+1][3].co.y), d.z/.106))
                point = center + factor*d
                point.x += recess
                inner.append(bm_back.verts.new(point))
            for j in range(len(inner)):
                bm_back.faces.new([boundary[j-1], boundary[j], inner[j], inner[j-1]])
            boundary = inner
    for i in range(n_sb - 1):
        for k in range(8):
            if k in (3, 4) and any(start <= i < start+3 for start in ports):
                continue
            bm_back.faces.new([back_rings[i][k], back_rings[i][k+1], back_rings[i+1][k+1], back_rings[i+1][k]])
        bm_back.faces.new([back_rings[i][8], back_rings[i][0], back_rings[i+1][0], back_rings[i+1][8]])
    bm_back.faces.new(back_rings[0][::-1]); bm_back.faces.new(back_rings[-1])
    bmesh.ops.delete(bm_back, geom=[v for v in bm_back.verts if not v.link_faces], context='VERTS')
    make_obj_from_bm("HarpSoundbox", bm_back, mat_mahogany, sharp_deg=38.0)

    for i in range(n_sb - 1):
        f0, b0 = face_strips[i]
        f1, b1 = face_strips[i + 1]
        for k in range(2):
            bm_face.faces.new([f0[k], f0[k+1], f1[k+1], f1[k]])
            bm_face.faces.new([b0[k+1], b0[k], b1[k], b1[k+1]])
        bm_face.faces.new([b0[0], f0[0], f1[0], b1[0]])
        bm_face.faces.new([f0[2], b0[2], b1[2], f1[2]])
    bm_face.faces.new([face_strips[0][0][0], face_strips[0][1][0], face_strips[0][1][1], face_strips[0][0][1]])
    bm_face.faces.new([face_strips[0][0][1], face_strips[0][1][1], face_strips[0][1][2], face_strips[0][0][2]])
    bm_face.faces.new([face_strips[-1][0][1], face_strips[-1][1][1], face_strips[-1][1][0], face_strips[-1][0][0]])
    bm_face.faces.new([face_strips[-1][0][2], face_strips[-1][1][2], face_strips[-1][1][1], face_strips[-1][0][1]])
    make_obj_from_bm("HarpSpruceFace", bm_face, mat_spruce, sharp_deg=35.0)

    # Gilded Mahogany Shoulder Collar uniting Soundbox top & Neck heel cleanly
    make_lathe("HarpShoulderCap", [
        (0.0, 1.50), (0.068, 1.50), (0.075, 1.525), (0.056, 1.555), (0.0, 1.555)
    ], (0.56, 0.0, 0.0), mat_gold, segments=20, scale_xy=(0.95, 1.15))

    rib_pts = [Vector(p) + Vector((-0.020, 0.0, 0.0)) for p in sb_pts]
    make_swept_tube("HarpStringRib", rib_pts, [0.015] * len(rib_pts), mat_gold, sides=8)

    # S-Curved Harmonic Neck
    neck_ctrl = [(-0.56, 0.0, 2.10), (-0.29, 0.0, 2.08), (0.04, 0.0, 1.78),
                 (0.34, 0.0, 1.58), (0.57, 0.0, 1.52)]
    neck_pts = catmull_rom_chain(neck_ctrl, subdiv=7)
    neck_rads = [0.056 - 0.012 * (i / (len(neck_pts) - 1)) for i in range(len(neck_pts))]
    make_swept_tube("HarpNeck", neck_pts, neck_rads, mat_mahogany, sides=16)

    plate_pts = [Vector(p) + Vector((0.0, 0.036, -0.008)) for p in neck_pts[2:-2]]
    make_swept_tube("HarpActionPlate", plate_pts, [0.020] * len(plate_pts), mat_brass, sides=8)
    for side in (-1, 1):
        edge = [pt + Vector((0, side * r * 0.80, r * 0.57)) for pt, r in zip(neck_pts, neck_rads)]
        make_swept_tube("HarpNeckFillet", edge, [0.005] * len(edge), mat_gold, sides=6)
        binding = [pt + Vector((-0.006, side * (0.23 - 0.1386 * i / (n_sb - 1)), 0))
                   for i, pt in enumerate(sb_pts)]
        make_swept_tube("HarpSoundboxBinding", binding, [0.008] * n_sb, mat_gold, sides=7)
    discs = bmesh.new()

    # 28 Concert Strings (C2..B5) sharing 3 color-coded materials (runtime clones per string for pluck glow)
    mat_str_c = make_mat("HarpStrMat_C_Red", (0.86, 0.14, 0.16), metallic=0.65, roughness=0.22,
                         emission=(0.95, 0.18, 0.18), emission_strength=0.28)
    mat_str_f = make_mat("HarpStrMat_F_Blue", (0.16, 0.42, 0.90), metallic=0.65, roughness=0.22,
                         emission=(0.20, 0.50, 0.98), emission_strength=0.28)
    mat_str_nat = make_mat("HarpStrMat_Natural", (0.96, 0.88, 0.66), metallic=0.65, roughness=0.22,
                           emission=(0.96, 0.84, 0.48), emission_strength=0.28)
    for i in range(28):
        t = i / 27.0
        nu = 0.13 + t * 0.77
        ni = min(len(neck_pts) - 2, int(nu * (len(neck_pts) - 1)))
        nf = nu * (len(neck_pts) - 1) - ni
        p_top = neck_pts[ni].lerp(neck_pts[ni + 1], nf)

        su = 0.04 + t * 0.81
        si = min(len(rib_pts) - 2, int(su * (len(rib_pts) - 1)))
        sf = su * (len(rib_pts) - 1) - si
        p_bot = rib_pts[si].lerp(rib_pts[si + 1], sf)

        # Faceted winding posts and concentric action discs on the player side.
        r = neck_rads[ni]
        post = p_top + Vector((0, -r + 0.004, -0.004))
        _bm_add_lathe(discs, [(0, 0), (0.015, 0), (0.015, 0.009), (0.009, 0.011),
                              (0.006, 0.012), (0.006, 0.026), (0, 0.026)],
                      post, Matrix.Rotation(math.pi / 2, 3, 'X'), segments=10)
        r_str = 0.0046 - t * 0.0020
        deg = i % 7
        s_mat = mat_str_c if deg == 0 else (mat_str_f if deg == 3 else mat_str_nat)
        st_obj = make_strut_cylinder(f"HarpString_{i}", p_bot, p_top, r_str, r_str, s_mat, sides=8)
        mid = (p_bot + p_top) * 0.5
        st_obj.data.transform(Matrix.Translation(-mid))
        st_obj.location = mid

        make_strut_cylinder(f"HarpPeg_{i}", p_top + Vector((0.0, -0.02, 0.01)), p_top + Vector((0.0, 0.065, 0.01)),
                            0.006, 0.007, mat_brass, sides=8)

    make_obj_from_bm("HarpWindingPosts", discs, mat_brass)
    out_path = os.path.join(OUT_DIR, "harp_lyre.glb")
    export_compressed_glb(out_path, "28-String Concert Pedal Harp")


# ============================================================
# 3. MASTERWORK 21-STRING CHINESE GUZHENG (guzheng.glb)
# ============================================================
def _gz_deck_top_z(x, y, length=2.48, width=0.68):
    u = max(0.0, min(1.0, (x + length * 0.5) / length))
    v = max(0.0, min(1.0, (y + width * 0.5) / width))
    return 0.63 + math.sin(v * math.pi) * 0.072 + math.sin(u * math.pi) * 0.018


def build_guzheng():
    clear_scene()
    imgs = generate_textures()

    mat_paulownia = make_mat("GuzhengPaulownia", (0.78, 0.56, 0.32), metallic=0.0, roughness=0.28, coat=0.45,
                             tex_img=imgs["paulownia"], orm_img=imgs["paulownia_orm"],
                             normal_img=imgs["paulownia_nrm"], normal_strength=0.42)
    mat_rosewood = make_mat("GuzhengRosewood", (0.24, 0.07, 0.05), metallic=0.0, roughness=0.24, coat=0.55,
                            tex_img=imgs["rosewood"], orm_img=imgs["rosewood_orm"],
                            normal_img=imgs["rosewood_nrm"], normal_strength=0.38)
    mat_ivory = make_mat("GuzhengIvoryBridge", (0.94, 0.90, 0.80), metallic=0.0, roughness=0.22, coat=0.4)
    mat_gold = make_mat("GuzhengGoldInlay", (0.91, 0.778, 0.423), metallic=0.95, roughness=0.16,
                        orm_img=imgs["brass_orm"], normal_img=imgs["brass_nrm"], normal_strength=0.14)
    mat_tassel = make_mat("GuzhengSilkTassel", (0.74, 0.09, 0.12), metallic=0.0, roughness=0.68)

    # Soundboard spans X in [-1.24, +1.24] BETWEEN Head and Tail so ZERO coplanar overlap!
    length, width = 2.48, 0.68
    z_bot = 0.545
    segs_x, segs_y = 22, 14
    bm = bmesh.new()
    top_g, bot_g = [], []
    for ix in range(segs_x + 1):
        u = ix / segs_x
        x = -length * 0.5 + u * length
        rt, rb = [], []
        for iy in range(segs_y + 1):
            v = iy / segs_y
            w_s = 0.92 + 0.08 * u
            y = (-width * 0.5 + v * width) * w_s
            zt = _gz_deck_top_z(x, y, length, width * w_s)
            rt.append(bm.verts.new((x, y, zt)))
            rb.append(bm.verts.new((x, y, z_bot)))
        top_g.append(rt); bot_g.append(rb)
    for ix in range(segs_x):
        for iy in range(segs_y):
            bm.faces.new([top_g[ix][iy], top_g[ix+1][iy], top_g[ix+1][iy+1], top_g[ix][iy+1]])
            bm.faces.new([bot_g[ix][iy], bot_g[ix][iy+1], bot_g[ix+1][iy+1], bot_g[ix+1][iy]])
    for ix in range(segs_x):
        bm.faces.new([bot_g[ix][0], bot_g[ix+1][0], top_g[ix+1][0], top_g[ix][0]])
        bm.faces.new([bot_g[ix][segs_y], top_g[ix][segs_y], top_g[ix+1][segs_y], bot_g[ix+1][segs_y]])
    for iy in range(segs_y):
        bm.faces.new([bot_g[0][iy], top_g[0][iy], top_g[0][iy+1], bot_g[0][iy+1]])
        bm.faces.new([bot_g[segs_x][iy], bot_g[segs_x][iy+1], top_g[segs_x][iy+1], top_g[segs_x][iy]])

    uv_d = bm.loops.layers.uv.verify()
    for f in bm.faces:
        for l in f.loops:
            l[uv_d].uv = ((l.vert.co.x + 1.24) / 2.48, (l.vert.co.y + 0.4) / 0.8)
    make_obj_from_bm("GuzhengBody", bm, mat_paulownia, sharp_deg=35.0, box_uv=False)

    # Rosewood Head (X = 1.23..1.62) and Tail (X = -1.60..-1.23) with 5mm step above/below z_bot=0.545 (zero z-fighting!)
    make_box("GuzhengHead", (1.425, 0.0, 0.630), (0.39, 0.74, 0.185), mat_rosewood, bevel_w=0.016)
    make_box("GuzhengTuningLid", (1.425, 0.0, 0.730), (0.30, 0.58, 0.018), mat_rosewood, bevel_w=0.004)
    make_box("GuzhengTuningClasp", (1.275, 0.0, 0.733), (0.025, 0.06, 0.018), mat_gold, bevel_w=0.002)
    # Brass strap hinges, pivot barrels and fasteners on the tuning compartment.
    for side in (-1, 1):
        y = .192 * side
        make_box("LidHinge", (1.57, y, .74), (.052, .054, .004), mat_gold, .0015, 1)
        make_strut_cylinder("LidPivot", (1.577, y-.03, .74), (1.577, y+.03, .74),
                            .006, .006, mat_gold, sides=12)
        for dy in (-.014, .014):
            make_strut_cylinder("HingePin", (1.558, y+dy, .741), (1.558, y+dy, .744),
                                .0037, .003, mat_rosewood, sides=8)
    make_box("GuzhengTail", (-1.415, 0.0, 0.626), (0.37, 0.68, 0.178), mat_rosewood, bevel_w=0.016)

    for sgn in (-1, 1):
        # Position side rails outside the tapered paulownia body edge (y = +/- 0.313..0.340) so faces never coplanarly fight!
        pts_side = [(-1.24, sgn * 0.342, 0.595), (0.0, sgn * 0.356, 0.595), (1.24, sgn * 0.370, 0.595)]
        make_swept_tube(f"GuzhengBorder_{sgn}", pts_side, [0.026, 0.026, 0.026], mat_rosewood, sides=8)
        pts_gold = [(-1.23, sgn * 0.369, 0.595), (0.0, sgn * 0.383, 0.595), (1.23, sgn * 0.397, 0.595)]
        make_swept_tube(f"GuzhengGoldInlay_{sgn}", pts_gold, [0.0055] * 3, mat_gold, sides=8)

    make_lathe("HeadMedallion", [(0.0, 0.738), (0.085, 0.738), (0.095, 0.746), (0.065, 0.750), (0.0, 0.750)],
               (1.44, 0.0, 0.0), mat_gold, segments=24)
    make_lathe("TailMedallion", [(0.0, 0.714), (0.078, 0.714), (0.086, 0.722), (0.055, 0.726), (0.0, 0.726)],
               (-1.42, 0.0, 0.0), mat_gold, segments=24)

    # Plum-blossom marquetry set in the two brass medallions and tapered sprays on the lid.
    petals = bmesh.new()
    for x, z, scale in [(1.44, 0.750, 1), (-1.42, 0.726, 0.88)]:
        for i in range(5):
            a = math.tau * i / 5
            center = Vector((x + 0.032 * scale * math.cos(a), 0.032 * scale * math.sin(a), z))
            _bm_add_lathe(petals, [(0, -0.002), (0.020, -0.002), (0.018, 0.002), (0, 0.003)],
                          center, Matrix.Rotation(a, 3, 'Z'), segments=10, scale_xy=(scale * 1.34, scale * 0.75))
        for side in (-1, 1):
            line = [Vector((x + 0.052 * math.sin(t * math.tau), side * (0.079 + 0.198 * t), z - 0.010))
                    for t in np.linspace(0, 1, 16)]
            make_swept_tube("GuzhengVine", line, [0.0045 - 0.003*i/15 for i in range(16)], mat_gold, sides=6)
    make_obj_from_bm("GuzhengPlumInlay", petals, mat_ivory)

    # Silk Tassel attached via brass eye-pin on Head corner
    ring_pt = Vector((1.58, 0.34, 0.555))
    make_strut_cylinder("TasselEyePin", (1.54, 0.32, 0.575), ring_pt, 0.007, 0.007, mat_gold, sides=8)
    make_lathe("TasselKnot", [(0.0, 0.505), (0.022, 0.515), (0.026, 0.535), (0.015, 0.555), (0.0, 0.555)],
               (1.58, 0.34, 0.0), mat_tassel, segments=12)
    make_lathe("GuzhengTassel", [(0.0, 0.24), (0.034, 0.245), (0.028, 0.38), (0.014, 0.49), (0.016, 0.51), (0.0, 0.51)],
               (1.58, 0.34, 0.0), mat_tassel, segments=16)

    # Carved A-Frame Rosewood Trestle Stands strictly grounded at Z = 0.000!
    for idx, sx in enumerate([-0.92, 0.92]):
        w_half = 0.27 if sx < 0 else 0.29
        make_box(f"StandCradle_{idx}", (sx, 0.0, 0.532), (0.075, w_half * 2.15, 0.044), mat_rosewood, bevel_w=0.006)
        make_box(f"StandStretcher_{idx}", (sx, 0.0, 0.22), (0.052, w_half * 2.35, 0.046), mat_rosewood, bevel_w=0.005)
        for sy in (-1, 1):
            p_top = Vector((sx, sy * w_half, 0.535))
            p_bot = Vector((sx, sy * (w_half + 0.08), 0.012))
            make_strut_cylinder(f"StandLeg_{idx}_{sy}", p_bot, p_top, 0.030, 0.026, mat_rosewood, sides=10)
            make_lathe(f"StandShoe_{idx}_{sy}", [(0.0, 0.000), (0.036, 0.000), (0.033, 0.028), (0.0, 0.028)],
                       (p_bot.x, p_bot.y, 0.0), mat_gold, segments=14)

    # S-Curved YueShan Bridges + Bone Saddles
    ys_l_x, ys_r_x = -1.12, 1.12
    ys_l_pts, ys_r_pts = [], []
    for k in range(13):
        v = k / 12.0
        y = -0.26 + v * 0.52
        xl = ys_l_x + math.sin(v * math.pi) * 0.025
        xr = ys_r_x - math.sin(v * math.pi) * 0.035
        zl = _gz_deck_top_z(xl, y, length, width * 0.92) + 0.036
        zr = _gz_deck_top_z(xr, y, length, width) + 0.038
        ys_l_pts.append(Vector((xl, y, zl)))
        ys_r_pts.append(Vector((xr, y, zr)))
    make_swept_tube("YueShan_Left", ys_l_pts, [0.026] * 13, mat_rosewood, sides=8)
    make_swept_tube("YueShan_Right", ys_r_pts, [0.026] * 13, mat_rosewood, sides=8)
    make_swept_tube("YueShanBone_Left", [p + Vector((0.0, 0.0, 0.024)) for p in ys_l_pts], [0.006] * 13, mat_ivory, sides=6)
    make_swept_tube("YueShanBone_Right", [p + Vector((0.0, 0.0, 0.024)) for p in ys_r_pts], [0.006] * 13, mat_ivory, sides=6)

    # 21 Ivory Bridges (雁柱) + 21 Taut 2-Segment Strings (2 shared string materials; runtime clones per string)
    mat_gz_str_green = make_mat("GzStrMat_Green", (0.20, 0.84, 0.48), metallic=0.75, roughness=0.18,
                                emission=(0.18, 0.88, 0.52), emission_strength=0.25)
    mat_gz_str_gold = make_mat("GzStrMat_Gold", (0.96, 0.91, 0.78), metallic=0.75, roughness=0.18,
                               emission=(0.96, 0.82, 0.44), emission_strength=0.25)
    pins = bmesh.new()
    for i in range(21):
        t = i / 20.0
        y = -0.25 + t * 0.50
        bx = -0.64 + t * 1.18 + math.sin(t * math.pi * 1.15) * 0.14
        w_s = 0.92 + 0.08 * ((bx + length * 0.5) / length)
        deck_z = _gz_deck_top_z(bx, y, length, width * w_s)
        br_h = 0.068
        saddle_z = deck_z + br_h

        # Open rosewood trestles, with separate bone caps and a clear arch below each string.
        arch = [Vector((bx + dx, y, deck_z + dz)) for dx, dz in
                [(-0.036, 0.001), (-0.023, 0.016), (-0.011, 0.048), (0, 0.056),
                 (0.011, 0.048), (0.023, 0.016), (0.036, 0.001)]]
        make_swept_tube(f"GuzhengBridge_{i}", arch, [0.011, 0.008, 0.009, 0.010, 0.009, 0.008, 0.011],
                        mat_rosewood, sides=6)
        make_box(f"BridgeSaddle_{i}", (bx, y, saddle_z - 0.004), (0.024, 0.017, 0.010), mat_ivory, 0.002, 1)

        idx_y = min(11, int(t * 12))
        fy = t * 12 - idx_y
        p_l = ys_l_pts[idx_y].lerp(ys_l_pts[idx_y + 1], fy) + Vector((0.0, 0.0, 0.028))
        p_r = ys_r_pts[idx_y].lerp(ys_r_pts[idx_y + 1], fy) + Vector((0.0, 0.0, 0.028))
        p_mid = Vector((bx, y, saddle_z + 0.003))

        s_mat = mat_gz_str_green if i in (2, 7, 12, 17) else mat_gz_str_gold

        r_s = 0.0045 - t * 0.0018
        for anchor, side in [(p_l, -1), (p_r, 1)]:
            pin = Vector((1.195 * side, anchor.y, _gz_deck_top_z(1.195 * side, anchor.y) + 0.012))
            _bm_add_lathe(pins, [(0, -0.024), (0.006, -0.024), (0.007, 0.005), (0, 0.007)],
                          pin, Matrix.Identity(3), segments=7)
            _bm_add_tube(pins, [anchor, pin], [r_s * 0.75] * 2, sides=5)
        st_obj = make_swept_tube(f"GuzhengString_{i}", [p_l, p_mid, p_r], [r_s, r_s, r_s], s_mat, sides=8, sharp_deg=60.0)
        mid_origin = Vector((0.0, y, p_mid.z))
        st_obj.data.transform(Matrix.Translation(-mid_origin))
        st_obj.location = mid_origin

    make_obj_from_bm("GuzhengAnchorPins", pins, mat_gold)
    mirror_scene_y()
    out_path = os.path.join(OUT_DIR, "guzheng.glb")
    export_compressed_glb(out_path, "21-String Masterwork Guzheng")


# ============================================================
# 4. SYMPHONIC DOUBLE FRENCH HORN (french_horn.glb)
# ============================================================
def build_french_horn():
    clear_scene()
    imgs = generate_textures()

    mat_brass = make_mat("HornPolishedBrass", (0.91, 0.778, 0.423), metallic=0.95, roughness=0.16, coat=0.35,
                         orm_img=imgs["brass_orm"], normal_img=imgs["brass_nrm"], normal_strength=0.20)
    mat_silver = make_mat("HornNickelSilver", (0.85, 0.87, 0.90), metallic=0.95, roughness=0.15, coat=0.20,
                          orm_img=imgs["brass_orm"])
    mat_leather = make_mat("HornLeatherGuard", (0.20, 0.10, 0.06), metallic=0.0, roughness=0.58,
                           tex_img=imgs["leather"], orm_img=imgs["leather_orm"],
                           normal_img=imgs["leather_nrm"], normal_strength=0.58)
    mat_stand = make_mat("HornStandVelvet", (0.06, 0.07, 0.09), metallic=0.25, roughness=0.45)

    cx, cz = 0.0, 0.62
    r_coil = 0.40
    pts, rads = [], []

    # 1) Leadpipe
    lead_ctrl = [(-0.82, -0.05, 1.00), (-0.58, -0.045, 0.96), (-0.37, -0.035, 0.87)]
    lead_pts = catmull_rom_chain(lead_ctrl, subdiv=5)
    for i, p in enumerate(lead_pts[:-1]):
        u = i / len(lead_pts)
        pts.append(p)
        rads.append(0.013 + u * 0.008)

    # 2) Main Spiral Coil (smoothly entering bell throat tangent!)
    n_coil = 80
    a_start = 2.48
    a_end = 2.48 + math.pi * 2.84
    coil_pts = []
    for i in range(n_coil):
        u = i / (n_coil - 1)
        ang = a_start + u * (a_end - a_start)
        r_c = r_coil + u * 0.045
        y_off = -0.035 + u * 0.115
        coil_pts.append(Vector((cx + math.cos(ang) * r_c, y_off, cz + math.sin(ang) * r_c)))
        pts.append(coil_pts[-1])
        rads.append(0.021 + (u ** 2.1) * 0.036)

    # 3) Sweeping Flared Spun Bell using exponential horn profile (ZERO crease at throat!)
    p_last = pts[-1]
    t_last = (pts[-1] - pts[-2]).normalized()
    bell_ctrl = [
        p_last,
        p_last + t_last * 0.12,
        p_last + t_last * 0.24 + Vector((0.05, 0.03, 0.03)),
        p_last + t_last * 0.36 + Vector((0.12, 0.06, 0.10)),
        p_last + t_last * 0.46 + Vector((0.20, 0.09, 0.20)),
    ]
    bell_smooth = catmull_rom_chain(bell_ctrl, subdiv=5)[1:]
    for i, p in enumerate(bell_smooth):
        u = (i + 1) / len(bell_smooth)
        pts.append(p)
        # Exponential flare toward rolled brass bell rim!
        rads.append(0.057 + 0.02 * u + 0.22 * (u ** 2.6))

    make_swept_tube("HornMainBody", pts, rads, mat_brass, sides=36, cap_ends=False, sharp_deg=55.0,
                    inner_wall_offset=0.008)
    # Spun nickel edging follows the same frame as the bell, including its rolled lip.
    axis, normal, bitangent = _parallel_transport_frames(pts)[-1]
    lip = [pts[-1] + 0.005 * axis + (rads[-1] + 0.004) *
           (normal * math.cos(a) + bitangent * math.sin(a)) for a in np.arange(48) * math.tau / 48]
    make_swept_tube("HornBellWire", lip, [0.006] * len(lip), mat_silver, sides=6, closed=True, cap_ends=False)

    # Nickel ferrules around the conical leadpipe and the bell throat.
    for j, length in ((2, .018), (8, .012), (-len(bell_smooth)+2, .016)):
        tangent = (pts[j+1]-pts[j-1]).normalized()
        make_strut_cylinder("HornFerrule", pts[j]-length*tangent, pts[j]+length*tangent,
                            rads[j]+.0025, rads[j]+.0038, mat_silver, sides=24)

    # The shorter B-flat branch runs inside the outer F wrap on the near side.
    branch = [Vector((0.14, -0.018, 0.62)), Vector((0.25, -0.038, 0.62))]
    branch.extend(Vector((0.332 * math.cos(a), -0.04, cz + 0.323 * math.sin(a)))
                  for a in np.linspace(0, -math.pi, 29))
    branch.extend([Vector((-0.25, -0.038, 0.62)), Vector((-0.14, -0.018, 0.62))])
    make_swept_tube("HornBbReturn", branch, [0.017] * len(branch), mat_brass, sides=12)
    for k in (4, 10, 22, 28):
        tangent = (branch[k+1] - branch[k-1]).normalized()
        make_strut_cylinder("HornJoint", branch[k] - tangent * 0.023, branch[k] + tangent * 0.023,
                            0.020, 0.020, mat_silver, sides=12)

    # Leather Hand Guard Sleeve strictly along leadpipe straight/curve before entering coil (zero kink or z-fighting!)
    guard_pts = pts[2:10]
    guard_rads = [r + 0.0065 for r in rads[2:10]]
    make_swept_tube("LeatherWrap", guard_pts, guard_rads, mat_leather, sides=20, cap_ends=True, strip_uv=True)

    # Mouthpiece + Ferrule
    mp_dir = (pts[0] - pts[1]).normalized()
    make_strut_cylinder("MouthpieceFerrule", pts[0] - mp_dir * 0.015, pts[0] + mp_dir * 0.025, 0.017, 0.016, mat_brass, sides=16)
    bm_mp = bmesh.new()
    mp_prof = [(0.0, 0.0), (0.008, 0.0), (0.008, 0.042), (0.014, 0.058), (0.026, 0.082), (0.028, 0.090), (0.018, 0.090), (0.012, 0.072), (0.0, 0.072)]
    rings_m = []
    for r, z in mp_prof:
        if r < 1e-5:
            rings_m.append([bm_mp.verts.new((0, 0, z))])
        else:
            rings_m.append([bm_mp.verts.new((math.cos(2*math.pi*s/18)*r, math.sin(2*math.pi*s/18)*r, z)) for s in range(18)])
    for i in range(len(rings_m) - 1):
        ra, rb = rings_m[i], rings_m[i+1]
        if len(ra) == 1:
            for s in range(18): bm_mp.faces.new([ra[0], rb[s], rb[(s+1)%18]])
        elif len(rb) == 1:
            for s in range(18): bm_mp.faces.new([ra[s], rb[0], ra[(s+1)%18]])
        else:
            for s in range(18):
                sn = (s+1)%18
                bm_mp.faces.new([ra[s], ra[sn], rb[sn], rb[s]])
    bmesh.ops.rotate(bm_mp, verts=bm_mp.verts[:], matrix=mp_dir.to_track_quat("Z", "Y").to_matrix())
    bmesh.ops.translate(bm_mp, verts=bm_mp.verts[:], vec=pts[0])
    make_obj_from_bm("HornMouthpiece", bm_mp, mat_silver, sharp_deg=38.0)

    # Valve Bridge Tube
    p_left_coil = Vector((-0.405, 0.015, 0.62))
    p_right_coil = Vector((0.425, 0.025, 0.62))
    make_strut_cylinder("ValveBranchTube", p_left_coil, p_right_coil, 0.019, 0.019, mat_brass, sides=14)
    make_strut_cylinder("ValveFerrule_L", p_left_coil - Vector((0.02, 0, 0)), p_left_coil + Vector((0.04, 0, 0)), 0.025, 0.023, mat_silver, sides=14)
    make_strut_cylinder("ValveFerrule_R", p_right_coil - Vector((0.04, 0, 0)), p_right_coil + Vector((0.02, 0, 0)), 0.023, 0.025, mat_silver, sides=14)

    # Smooth U-bend Main Tuning Slide
    make_u_slide("MainTuningSlide", (-0.16, 0.015, 0.995), (0.16, 0.035, 0.995), (0.0, 0.0, -1.0), 0.22, 0.017, mat_silver, sides=16)
    make_strut_cylinder("MainSlideBrace", (-0.155, 0.02, 0.87), (0.155, 0.03, 0.87), 0.009, 0.009, mat_brass, sides=10)
    # Two offset arched tuning crooks, with telescoping nickel sleeves.
    for side in (-1, 1):
        path = catmull_rom_chain([
            (side * x, y, z) for x, y, z in [
                (0.14, 0.052, 0.625), (0.195, 0.078, 0.735), (0.19, 0.077, 0.844),
                (0.098, 0.074, 0.909), (0.048, 0.072, 0.885), (0.03, 0.06, 0.77), (0.024, 0.039, 0.63)
            ]], subdiv=5)
        make_swept_tube("HornCrook", path, [0.016] * len(path), mat_brass, sides=12)
        for k in (6, 24):
            make_strut_cylinder("CrookSleeve", path[k-1], path[k+1], 0.019, 0.019, mat_silver, sides=12)

    # Pivot Axle & Valve Casings + Smooth U-Bend Slides + Pinky Hook!
    make_strut_cylinder("ValveAxleRod", (-0.22, -0.075, 0.66), (0.22, -0.075, 0.66), 0.008, 0.008, mat_silver, sides=10)
    for hx in (-0.20, 0.20):
        make_strut_cylinder(f"ValveAxlePost_{hx}", (hx, -0.075, 0.66), (hx, 0.015, 0.62), 0.009, 0.011, mat_brass, sides=10)

    # Ergonomic Pinky Finger Hook next to Valve 2
    hook_pts = catmull_rom_chain([(0.24, -0.055, 0.65), (0.29, -0.065, 0.68), (0.31, -0.065, 0.73), (0.27, -0.060, 0.76)], subdiv=4)
    make_swept_tube("HornPinkyHook", hook_pts, [0.007] * len(hook_pts), mat_silver, sides=10)

    for i in range(3):
        vx = -0.14 + i * 0.14
        vc = Vector((vx, 0.02, 0.62))
        make_strut_cylinder(f"ValveCasing_{i}", vc - Vector((0, 0.045, 0)), vc + Vector((0, 0.045, 0)), 0.046, 0.046, mat_brass, sides=20)
        make_strut_cylinder(f"ValveCap_{i}", vc + Vector((0, 0.042, 0)), vc + Vector((0, 0.056, 0)), 0.036, 0.034, mat_silver, sides=18)
        make_lathe("RotorCover", [(0, 0), (0.043, 0), (0.043, 0.006), (0.035, 0.009),
                                (0.030, 0.007), (0.023, 0.011), (0, 0.011)],
                   (vx, -0.024, cz), mat_silver, segments=20, rot_euler=(math.pi / 2, 0, 0))
        make_strut_cylinder("RotorScrew", (vx, -0.034, cz), (vx, -0.045, cz), 0.012, 0.010, mat_brass, sides=8)

        slide_len = 0.16 + i * 0.035
        make_u_slide(f"ValveSlide_{i}", vc + Vector((-0.024, -0.005, -0.03)), vc + Vector((0.024, -0.005, -0.03)),
                     (0.0, 0.0, -1.0), slide_len, 0.013, mat_silver if i == 1 else mat_brass, sides=14)
        make_strut_cylinder(f"ValveLink_{i}", vc + Vector((0, -0.042, 0.0)), (vx, -0.075, 0.66), 0.006, 0.006, mat_silver, sides=8)

        bm_sp = bmesh.new()
        sp_pts = [(0.0, 0.0, 0.0), (0.0, -0.025, 0.045), (0.0, -0.042, 0.105), (0.0, -0.050, 0.155)]
        sp_rads = [0.012, 0.015, 0.022, 0.024]
        fr_sp = _parallel_transport_frames(sp_pts)
        r_sp = []
        for pt, rp, (_, nv, bv) in zip(sp_pts, sp_rads, fr_sp):
            ring = []
            for s in range(12):
                a = 2.0 * math.pi * s / 12
                ring.append(bm_sp.verts.new(Vector(pt) + nv * math.cos(a) * rp + bv * math.sin(a) * (rp * 0.34)))
            r_sp.append(ring)
        for j in range(len(r_sp) - 1):
            for s in range(12):
                sn = (s + 1) % 12
                bm_sp.faces.new([r_sp[j][s], r_sp[j][sn], r_sp[j+1][sn], r_sp[j+1][s]])
        bm_sp.faces.new(r_sp[0][::-1]); bm_sp.faces.new(r_sp[-1])
        sp_obj = make_obj_from_bm(f"Valve_{i}", bm_sp, mat_silver, sharp_deg=45.0)
        sp_obj.location = (vx, -0.075, 0.66)

    # Short Authentic Orthogonal Soldered Braces (connecting adjacent coil turns & bell throat!)
    brace_pairs = [
        (pts[9], coil_pts[4]),                    # Leadpipe-to-upper coil brace
        (coil_pts[22], coil_pts[n_coil - 1]),     # Lower coil-to-bell throat brace
        (Vector((-0.26, 0.02, 0.62)), coil_pts[14]),  # Valve branch-to-left lower coil
        (Vector((0.26, 0.02, 0.62)), coil_pts[36]),   # Valve branch-to-right upper coil
    ]
    for bi, (bp0, bp1) in enumerate(brace_pairs):
        make_strut_cylinder(f"HornBrace_{bi}", bp0, bp1, 0.008, 0.008, mat_silver, sides=10)
        d = (bp1 - bp0).normalized()
        make_strut_cylinder(f"BraceFlangeA_{bi}", bp0 - d * 0.005, bp0 + d * 0.018, 0.016, 0.012, mat_brass, sides=10)
        make_strut_cylinder(f"BraceFlangeB_{bi}", bp1 - d * 0.018, bp1 + d * 0.005, 0.012, 0.016, mat_brass, sides=10)

    # Concert Stand hugging exact lowest coil point
    low_pt = min(coil_pts, key=lambda v: v.z)
    make_lathe("HornStandBase", [(0.0, 0.0), (0.30, 0.0), (0.28, 0.028), (0.12, 0.042), (0.0, 0.042)],
               (low_pt.x, low_pt.y, 0.0), mat_stand, segments=28)
    make_strut_cylinder("HornStandStem", (low_pt.x, low_pt.y, 0.035), (low_pt.x, low_pt.y, low_pt.z - 0.02),
                        0.018, 0.015, mat_brass, sides=14)
    make_u_slide("HornStandCradle", (low_pt.x - 0.11, low_pt.y, low_pt.z + 0.03), (low_pt.x + 0.11, low_pt.y, low_pt.z + 0.03),
                 (0.0, 0.0, -1.0), 0.055, 0.016, mat_stand, sides=12)

    out_path = os.path.join(OUT_DIR, "french_horn.glb")
    export_compressed_glb(out_path, "Symphonic Double French Horn")


# ============================================================
# 5. STRADIVARIUS CONCERT VIOLIN + TOURTE BOW & STAND (violin.glb)
# ============================================================
def _violin_half_width(u):
    """Authentic Stradivarius 4/4 Violin half-widths normalized to body length = 0.356 (full width ~ 0.58 * len)."""
    # Scaled in meters relative to S later; exact 4/4 dimensions (length 0.356):
    # lower bout half-w = 0.104, C-bout waist = 0.056, upper bout = 0.084
    if u < 0.205:
        return max(0.008, 0.104 * math.sqrt(1 - (1 - u / 0.205)**2))
    if u > 0.82:
        return max(0.008, 0.084 * math.sqrt(max(0, 1 - ((u - 0.82) / 0.18)**2)))
    # Rounded bouts, projecting corners and a continuous concave waist.
    if u < 0.395:
        t = (u - 0.205) / 0.19
        return 0.104 - 0.026 * math.sin(1.85 * t**1.55)**2 + 0.006 * t**12
    if u < 0.665:
        t = (u - 0.53) / 0.135
        return 0.055 + (0.031 if t < 0 else 0.021) * (1 - math.sqrt(max(0, 1 - t*t)))
    t = (0.82 - u) / 0.155
    return 0.084 - 0.014 * math.sin(1.75 * t**1.35)**2 + 0.006 * t**12


def _violin_arch(u, s):
    """Smooth longitudinal + transverse Cremona arching profile (0 at rim edge, 1 at bridge center)."""
    along = math.sin(u * math.pi) ** 0.85
    # Fade the arch before the projecting C-bout corners. Using their full
    # width to shape a cross section produces a transverse ridge on each plate.
    if 0.205 < u < 0.82:
        span, rise = (0.325, 0.049) if u < 0.53 else (0.29, 0.029)
        t = abs(u - 0.53) / span
        dome_width = 0.055 + rise * t*t * (3 - 2*t)
        s = min(1.0, abs(s) * max(1.0, _violin_half_width(u) / dome_width))
    across = math.cos(s * math.pi * 0.5) ** 1.15
    return along * across


def build_violin():
    clear_scene()
    imgs = generate_textures()

    mat_maple = make_mat("ViolinVarnishedMaple", (0.42, 0.08, 0.02), metallic=0.0, roughness=0.29,
                         coat=0.48, coat_rough=0.18, tex_img=imgs["varnished_maple"],
                         orm_img=imgs["maple_orm"], normal_img=imgs["maple_nrm"], normal_strength=0.12)
    mat_spruce = make_mat("ViolinAmberSpruce", (0.76, 0.42, 0.14), metallic=0.0, roughness=0.18,
                          coat=0.88, coat_rough=0.04, tex_img=imgs["amber_spruce"],
                          orm_img=imgs["spruce_orm"], normal_img=imgs["spruce_nrm"], normal_strength=0.32)
    mat_raw_maple = make_mat("ViolinRawMaple", (0.86, 0.72, 0.48), metallic=0.0, roughness=0.48)
    mat_ebony = make_mat("ViolinEbony", (0.04, 0.04, 0.045), metallic=0.0, roughness=0.22, coat=0.45)
    mat_dark_cav = make_mat("ViolinInteriorCavity", (0.015, 0.012, 0.010), metallic=0.0, roughness=0.85)
    mat_silver = make_mat("ViolinSilverFit", (0.86, 0.88, 0.91), metallic=0.95, roughness=0.16)
    mat_gold = make_mat("ViolinBrassStand", (0.91, 0.77, 0.40), metallic=0.92, roughness=0.20)
    mat_stand = make_mat("ViolinVelvetStand", (0.12, 0.03, 0.04), metallic=0.0, roughness=0.72)
    mat_pern = make_mat("ViolinPernambuco", (0.34, 0.10, 0.05), metallic=0.0, roughness=0.20, coat=0.65)
    mat_hair = make_mat("ViolinHorsehair", (0.94, 0.91, 0.83), metallic=0.0, roughness=0.45)
    mat_pearl = make_mat("ViolinPearl", (0.86, 0.92, 0.90), metallic=0.15, roughness=0.14, coat=0.7)

    # Display stand grounded at Z = 0.0; tilt violin smoothly backward slightly (10 deg) so it cradles securely!
    S = 2.65  # Stage display multiplier (~0.94m body + neck -> ~1.62m total height for stage clarity)
    tilt = math.radians(-10.0)
    base_z = 0.28
    rot_m = Matrix.Rotation(tilt, 4, "X")
    base_off = Vector((0.0, -0.02, base_z))

    def to_world(lx, ly, lz):
        """Convert violin local frame (X=across, Y=toward face/strings, Z=length base->scroll) to world frame."""
        v = Vector((lx, -ly, lz))
        return base_off + (rot_m @ v)

    body_len = 0.356 * S
    rib_half = 0.0155 * S
    # Share station samples so the ribs, edge binding and both plates meet at the corners.
    stations = sorted([0.5 - 0.5 * math.cos(k * math.pi / 48) for k in range(49)]
                      + [0.383, 0.395, 0.402, 0.656, 0.665, 0.679])
    nu = len(stations) - 1
    ns = 13

    # 1. Soundbox Ribs (inset slightly past top/back plates without coplanar end caps -> zero z-fighting!)
    bm_ribs = bmesh.new()
    perim_right = []
    for uu in stations:
        perim_right.append((_violin_half_width(uu) * S, uu * body_len, uu))
    perim = perim_right + [(-xw, zz, uu) for xw, zz, uu in reversed(perim_right)]

    ring_b, ring_t = [], []
    for px, pz, _ in perim:
        ring_b.append(bm_ribs.verts.new(to_world(px * 0.965, -(rib_half - 0.002), pz)))
        ring_t.append(bm_ribs.verts.new(to_world(px * 0.965, +(rib_half - 0.002), pz)))
    np_v = len(perim)
    for i in range(np_v):
        j = (i + 1) % np_v
        bm_ribs.faces.new([ring_b[i], ring_b[j], ring_t[j], ring_t[i]])
    # Cap rib interior slightly inset inside body cavity so non-coplanar with top/back plates
    ring_bi = [bm_ribs.verts.new(to_world(px * 0.90, -(rib_half - 0.005), pz)) for px, pz, _ in perim]
    ring_ti = [bm_ribs.verts.new(to_world(px * 0.90, +(rib_half - 0.005), pz)) for px, pz, _ in perim]
    for i in range(np_v):
        j = (i + 1) % np_v
        bm_ribs.faces.new([ring_b[j], ring_b[i], ring_bi[i], ring_bi[j]])
        bm_ribs.faces.new([ring_t[i], ring_t[j], ring_ti[j], ring_ti[i]])
        bm_ribs.faces.new([ring_bi[i], ring_ti[i], ring_ti[j], ring_bi[j]])
    make_obj_from_bm("ViolinRibs", bm_ribs, mat_maple, sharp_deg=60.0)

    def build_plate(name, side_sign, mat_plate):
        """Build arched front (+1) or back (-1) Cremona plate with overhanging luthier rim."""
        bm_p = bmesh.new()
        u_vals = stations
        s_vals = [-1.0 + 2.0 * (j / (ns * 2)) for j in range(ns * 2 + 1)]
        grid_top = []
        grid_bot = []
        edge_lip = 0.004 * S
        arch_h = (0.017 if side_sign > 0 else 0.015) * S
        thick = 0.0042 * S
        for k, uu in enumerate(u_vals):
            hw = max(0.005 * S, _violin_half_width(uu) * S)
            zz = uu * body_len
            row_t, row_b = [], []
            for sv in s_vals:
                xx = sv * hw
                if k == 0 or k == nu:
                    xx = sv * 0.008 * S
                dy = side_sign * (rib_half + edge_lip * 0.65 + arch_h * _violin_arch(uu, sv))
                dy_in = side_sign * (rib_half + edge_lip * 0.15 + arch_h * _violin_arch(uu, sv) * 0.85 - thick * 0.1)
                row_t.append(bm_p.verts.new(to_world(xx, dy, zz)))
                row_b.append(bm_p.verts.new(to_world(xx * 0.992, dy_in, zz)))
            grid_top.append(row_t)
            grid_bot.append(row_b)

        nc = len(s_vals) - 1
        for k in range(nu):
            for j in range(nc):
                if side_sign > 0:
                    bm_p.faces.new([grid_top[k][j], grid_top[k][j+1], grid_top[k+1][j+1], grid_top[k+1][j]])
                    bm_p.faces.new([grid_bot[k][j], grid_bot[k+1][j], grid_bot[k+1][j+1], grid_bot[k][j+1]])
                else:
                    bm_p.faces.new([grid_top[k][j], grid_top[k+1][j], grid_top[k+1][j+1], grid_top[k][j+1]])
                    bm_p.faces.new([grid_bot[k][j], grid_bot[k][j+1], grid_bot[k+1][j+1], grid_bot[k+1][j]])
        for k in range(nu):
            for col in (0, nc):
                flip = (col == 0) ^ (side_sign > 0)
                a0, a1 = grid_top[k][col], grid_top[k+1][col]
                b0, b1 = grid_bot[k][col], grid_bot[k+1][col]
                bm_p.faces.new([a0, a1, b1, b0] if flip else [a0, b0, b1, a1])
        for j in range(nc):
            for row, is_start in ((0, True), (nu, False)):
                flip = is_start ^ (side_sign > 0)
                a0, a1 = grid_top[row][j], grid_top[row][j+1]
                b0, b1 = grid_bot[row][j], grid_bot[row][j+1]
                bm_p.faces.new([a0, b0, b1, a1] if flip else [a0, a1, b1, b0])
        uv = bm_p.loops.layers.uv.verify()
        inv_rot = rot_m.to_3x3().transposed()
        for face in bm_p.faces:
            for loop in face.loops:
                local = inv_rot @ (loop.vert.co - base_off)
                loop[uv].uv = (0.5 + local.x / (0.22 * S), local.z / body_len)
        return make_obj_from_bm(name, bm_p, mat_plate, sharp_deg=55.0, box_uv=False, weighted_normal=False)

    build_plate("ViolinBackPlate", -1, mat_maple)
    build_plate("ViolinTopPlate", +1, mat_spruce)

    # Ebony purfling follows the actual arch and corner samples of both plates.
    purfling = bmesh.new()
    for face, height in [(1, 0.017), (-1, 0.015)]:
        for side in (-1, 1):
            line = []
            for u in stations[1:-1]:
                w = _violin_half_width(u)
                x = max(0, w - 0.004)
                y = 0.0028 + height * _violin_arch(u, x / w)
                line.append(to_world(side * x * S, face * (rib_half + y * S), u * body_len))
            _bm_add_tube(purfling, line, [0.0011 * S] * len(line), sides=5)
    make_obj_from_bm("ViolinPurfling", purfling, mat_dark_cav, weighted_normal=False)

    # Sculpted Authentic F-Holes hugging waist contour (tight half-width scale)
    for side in (-1, 1):
        f_pts = []
        f_rads = []
        raw_f = [
            (0.038, 0.151, 0.0038), (0.044, 0.145, 0.0022), (0.049, 0.153, 0.0015),
            (0.042, 0.166, 0.0022), (0.032, 0.188, 0.0036), (0.025, 0.215, 0.0020),
            (0.019, 0.223, 0.0014), (0.016, 0.219, 0.0032),
        ]
        for fx, fz, fr in raw_f:
            uu = fz / 0.356
            hw = _violin_half_width(uu) * S
            sv = max(-0.90, min(0.90, (side * fx * S) / hw))
            surf_y = rib_half + 0.0026 * S + 0.017 * S * _violin_arch(uu, sv)
            f_pts.append(to_world(side * fx * S, surf_y + 0.0009 * S, fz * S))
            f_rads.append(fr * S)
        sm_f = catmull_rom_chain(f_pts, subdiv=3, closed=False)
        sm_r = []
        for idx_r in range(len(sm_f)):
            t_r = idx_r / max(1, len(sm_f) - 1)
            f_idx = t_r * (len(f_rads) - 1)
            i0 = min(len(f_rads) - 2, int(f_idx))
            sm_r.append(f_rads[i0] * (1 - (f_idx - i0)) + f_rads[i0 + 1] * (f_idx - i0))
        make_swept_tube(f"ViolinFHole_{side}", sm_f, sm_r, mat_dark_cav, sides=10, cap_ends=True)

    # 2. Maple Neck + Tapered Ebony Fingerboard + Spiral Volute Scroll + 4 Tuning Pegs
    neck_pts = [
        to_world(0.0, rib_half - 0.002 * S, body_len * 0.96),
        to_world(0.0, rib_half + 0.006 * S, body_len * 1.15),
        to_world(0.0, rib_half + 0.010 * S, body_len * 1.38),
    ]
    make_swept_tube("ViolinNeck", neck_pts, [0.015 * S, 0.012 * S, 0.010 * S], mat_maple, sides=12, cap_ends=True)

    # Arched Ebony Fingerboard cantilevered cleanly over upper bout + neck
    fb_u = [0.68, 0.96, 1.36]
    fb_w = [0.022 * S, 0.017 * S, 0.012 * S]
    fb_y = [rib_half + 0.024 * S, rib_half + 0.020 * S, rib_half + 0.015 * S]
    bm_fb = bmesh.new()
    fb_rings = []
    for uu, hw, fy in zip(fb_u, fb_w, fb_y):
        zz = uu * body_len
        pts_r = [
            to_world(-hw, fy - 0.004 * S, zz),
            to_world(-hw * 0.5, fy + 0.0025 * S, zz),
            to_world(+hw * 0.5, fy + 0.0025 * S, zz),
            to_world(+hw, fy - 0.004 * S, zz),
            to_world(+hw * 0.78, fy - 0.008 * S, zz),
            to_world(-hw * 0.78, fy - 0.008 * S, zz),
        ]
        fb_rings.append([bm_fb.verts.new(p) for p in pts_r])
    for i in range(len(fb_rings) - 1):
        for s in range(6):
            sn = (s + 1) % 6
            bm_fb.faces.new([fb_rings[i][s], fb_rings[i][sn], fb_rings[i+1][sn], fb_rings[i+1][s]])
    bm_fb.faces.new(fb_rings[0][::-1])
    bm_fb.faces.new(fb_rings[-1])
    make_obj_from_bm("ViolinFingerboard", bm_fb, mat_ebony, sharp_deg=35.0)

    # Carved Pegbox & Spiral Volute Scroll
    peg_z0 = body_len * 1.37
    peg_z1 = body_len * 1.56
    make_strut_cylinder("ViolinPegbox", to_world(0, rib_half + 0.006 * S, peg_z0),
                        to_world(0, rib_half - 0.004 * S, peg_z1), 0.012 * S, 0.010 * S, mat_maple, sides=12)
    # 2.2-turn spiral scroll at top of pegbox
    scroll_pts, scroll_rads = [], []
    for k in range(28):
        th = (k / 27.0) * math.pi * 4.0
        rad_s = (0.022 - 0.016 * (k / 27.0)) * S
        sy = (rib_half - 0.006 * S) + math.sin(th) * rad_s
        sz = peg_z1 + 0.014 * S + math.cos(th) * rad_s
        scroll_pts.append(to_world(0.0, sy, sz))
        scroll_rads.append((0.011 - 0.005 * (k / 27.0)) * S)
    make_swept_tube("ViolinScroll", scroll_pts, scroll_rads, mat_maple, sides=10, cap_ends=True)
    make_strut_cylinder("ViolinScrollAxle", to_world(-0.014 * S, rib_half - 0.006 * S, peg_z1 + 0.014 * S),
                        to_world(0.014 * S, rib_half - 0.006 * S, peg_z1 + 0.014 * S),
                        0.007 * S, 0.007 * S, mat_maple, sides=10)

    # 4 Ebony Tuning Pegs (G, D, A, E alternating sides)
    peg_specs = [
        (-1, 0.045, "G"), (+1, 0.070, "E"), (-1, 0.110, "D"), (+1, 0.135, "A")
    ]
    for idx_p, (side_p, dz_frac, _pname) in enumerate(peg_specs):
        pz = peg_z0 + (peg_z1 - peg_z0) * (dz_frac / 0.19)
        py = rib_half + 0.002 * S
        p_in = to_world(side_p * 0.006 * S, py, pz)
        p_out = to_world(side_p * 0.044 * S, py, pz)
        make_strut_cylinder(f"ViolinPegShaft_{idx_p}", p_in, p_out, 0.004 * S, 0.0032 * S, mat_ebony, sides=10)
        make_lathe(f"ViolinPegHead_{idx_p}", [(0, -0.005 * S), (0.012 * S, -0.004 * S), (0.013 * S, 0.004 * S), (0, 0.005 * S)],
                   p_out, mat_ebony, segments=14, scale_xy=(0.7, 1.15), rot_euler=(0.0, math.pi * 0.5, 0.0))

    # 3. Carved Birdseye Maple Acoustic Bridge (resting cleanly on Spruce arch at u = 0.55)
    u_br = 0.548
    br_z = u_br * body_len
    br_base_y = rib_half + 0.019 * S
    bm_br = bmesh.new()
    br_poly = [
        (-0.021 * S, 0.0), (-0.011 * S, 0.0), (-0.009 * S, 0.008 * S), (0.009 * S, 0.008 * S),
        (0.011 * S, 0.0), (0.021 * S, 0.0), (0.024 * S, 0.028 * S), (0.008 * S, 0.032 * S),
        (-0.008 * S, 0.032 * S), (-0.024 * S, 0.028 * S),
    ]
    vb_f = [bm_br.verts.new(to_world(px, br_base_y + py, br_z - 0.002 * S)) for px, py in br_poly]
    vb_b = [bm_br.verts.new(to_world(px, br_base_y + py, br_z + 0.0025 * S)) for px, py in br_poly]
    bm_br.faces.new(vb_f[::-1])
    bm_br.faces.new(vb_b)
    for i in range(len(br_poly)):
        j = (i + 1) % len(br_poly)
        bm_br.faces.new([vb_f[i], vb_f[j], vb_b[j], vb_b[i]])
    make_obj_from_bm("ViolinBridge", bm_br, mat_raw_maple, sharp_deg=32.0)

    # 4. Ebony tailpiece and endbutton
    tp_pts = [
        to_world(0, rib_half + 0.010 * S, 0.028 * S),
        to_world(0, rib_half + 0.022 * S, 0.085 * S),
        to_world(0, rib_half + 0.028 * S, 0.132 * S),
    ]
    bm_tp = bmesh.new()
    tp_ws = [0.009 * S, 0.015 * S, 0.022 * S]
    tp_rings = []
    for pt, tw in zip(tp_pts, tp_ws):
        n_up = (rot_m @ Vector((0, -1, 0))).normalized()
        n_x = Vector((1, 0, 0))
        tp_rings.append([
            bm_tp.verts.new(pt - n_x * tw - n_up * (0.003 * S)),
            bm_tp.verts.new(pt + n_x * tw - n_up * (0.003 * S)),
            bm_tp.verts.new(pt + n_x * tw + n_up * (0.004 * S)),
            bm_tp.verts.new(pt - n_x * tw + n_up * (0.004 * S)),
        ])
    for i in range(len(tp_rings) - 1):
        for s in range(4):
            sn = (s + 1) % 4
            bm_tp.faces.new([tp_rings[i][s], tp_rings[i][sn], tp_rings[i+1][sn], tp_rings[i+1][s]])
    bm_tp.faces.new(tp_rings[0][::-1])
    bm_tp.faces.new(tp_rings[-1])
    make_obj_from_bm("ViolinTailpiece", bm_tp, mat_ebony, sharp_deg=35.0)
    make_strut_cylinder("ViolinEndButton", to_world(0, 0, 0.008 * S), to_world(0, 0, -0.014 * S),
                        0.007 * S, 0.009 * S, mat_ebony, sides=12)

    # A slim, centred tailgut connects the tailpiece to the endbutton.
    for side in (-1, 1):
        cord = [to_world(side * x * S, y * S, z * S) for x, y, z in
                [(0.005, 0.0255, 0.03), (0.006, 0.021, 0.003),
                 (0.006, 0.018, -0.004), (0.006, 0, -0.007)]]
        make_swept_tube("ViolinTailgut", cord, [0.0015 * S] * len(cord), mat_ebony, sides=6)

    # Scooped ebony chinrest, offset from the tailgut, with paired barrel clamps.
    cup = bmesh.new()
    origin = to_world(-.053*S, .036*S, .047*S)
    _bm_add_lathe(cup, [(r*S, z*S) for r, z in [
        (0, -.010), (.032, -.009), (.041, -.004), (.043, .004),
        (.040, .007), (.035, .006), (.025, .002), (.014, -.001), (0, -.002)]],
        origin, Matrix.Rotation(tilt+math.pi/2, 3, 'X'), segments=32, scale_xy=(1, .82))
    make_obj_from_bm("Chinrest", cup, mat_ebony, sharp_deg=48)
    for x in (-.065, -.04):
        edge = .356 * next(u for u in stations if _violin_half_width(u) > abs(x))
        clamp = [to_world(x*S, y*S, z*S) for y, z in [
            (.03, .036), (.029, edge-.009), (-.021, edge-.009), (-.021, edge+.01)]]
        make_swept_tube("ChinClamp", clamp, [.0017*S]*4, mat_silver, sides=8)
        make_strut_cylinder("ChinBarrel", clamp[1].lerp(clamp[2], .2), clamp[1].lerp(clamp[2], .8),
                            .003*S, .003*S, mat_silver, sides=10)

    # 5. 4 Taut Strings (G, D, A, E -> Origin at midpoint so lateral bowing vibration is crystal clean!)
    string_specs = [
        (-0.016, -0.010, 0.0028, (0.76, 0.72, 0.66)),  # G string (silver wound, thick)
        (-0.005, -0.003, 0.0024, (0.82, 0.83, 0.86)),  # D string
        (+0.005, +0.003, 0.0020, (0.88, 0.89, 0.92)),  # A string
        (+0.016, +0.010, 0.0016, (0.95, 0.86, 0.56)),  # E string (golden steel, thin)
    ]
    for si, (xb, xn, rad, col) in enumerate(string_specs):
        arch_d = (1.0 - abs(xb / 0.022)) * 0.004
        p_tail = to_world(xb * 0.82 * S, rib_half + 0.032 * S, 0.132 * S)
        knob = to_world(xb * 0.82 * S, rib_half + 0.032 * S, 0.118 * S)
        make_strut_cylinder("FineTunerLever", knob, p_tail, 0.003, 0.004, mat_silver, sides=8)
        make_lathe("FineTuner", [(0, -0.011), (0.003, -0.011), (0.003, 0.005), (0.007, 0.006),
                                (0.007, 0.011), (0, 0.011)], knob, mat_gold, segments=10,
                   rot_euler=(tilt + math.pi / 2, 0, 0))
        p_bridge = to_world(xb * S, br_base_y + (0.030 + arch_d) * S, br_z)
        p_nut = to_world(xn * S, rib_half + 0.019 * S, body_len * 1.365)
        s_mat = make_mat(f"ViolinStrMat_{si}", col, metallic=0.92, roughness=0.18, emission=col, emission_strength=0.12)
        st_obj = make_swept_tube(f"ViolinString_{si}", [p_tail, p_bridge, p_nut], [rad * S * 0.6] * 3,
                                 s_mat, sides=8, sharp_deg=60.0)
        mid_pt = (p_bridge + p_nut) * 0.5
        st_obj.data.transform(Matrix.Translation(-mid_pt))
        st_obj.location = mid_pt

    # 6. Pernambuco Violin Bow (slight diagonal playing cant so frog, horsehair & stick read clearly!)
    bow_y = br_base_y + 0.036 * S
    bow_z = br_z + 0.038 * S
    bow_half = 0.32 * S
    bow_tilt_z = 0.032 * S
    bow_pts = []
    bow_rads = []
    for k in range(16):
        t = k / 15.0
        bx = -bow_half + t * bow_half * 2.0
        bz = bow_z + (0.5 - t) * bow_tilt_z
        stick_offset = 0.017 - math.sin(t * math.pi) * 0.008
        bow_pts.append(to_world(bx, bow_y + stick_offset * S, bz))
        bow_rads.append((0.0044 - 0.0014 * t) * S)
    bm_bow = bmesh.new()
    fr_bow = _parallel_transport_frames(bow_pts)
    b_rings = []
    for pt, r, (_, nv, bv) in zip(bow_pts, bow_rads, fr_bow):
        ring = []
        for s in range(10):
            a = 2.0 * math.pi * s / 10
            ring.append(bm_bow.verts.new(Vector(pt) + (nv * math.cos(a) + bv * math.sin(a)) * r))
        b_rings.append(ring)
    for i in range(len(b_rings) - 1):
        for s in range(10):
            sn = (s + 1) % 10
            bm_bow.faces.new([b_rings[i][s], b_rings[i][sn], b_rings[i+1][sn], b_rings[i+1][s]])
    bm_bow.faces.new(b_rings[0][::-1])
    bm_bow.faces.new(b_rings[-1])
    bow_obj = make_obj_from_bm("ViolinBow", bm_bow, mat_pern, sharp_deg=42.0)
    bow_mid = to_world(0.0, bow_y + 0.009 * S, bow_z)
    bow_obj.data.transform(Matrix.Translation(-bow_mid))
    bow_obj.location = bow_mid

    hair_p0 = to_world(-bow_half * 0.88, bow_y + 0.0015 * S, bow_z + 0.44 * bow_tilt_z) - bow_mid
    hair_p1 = to_world(+bow_half * 0.96, bow_y + 0.004 * S, bow_z - 0.48 * bow_tilt_z) - bow_mid
    hair_obj = make_strut_cylinder("ViolinBowHair", hair_p0, hair_p1, 0.0024 * S, 0.0024 * S, mat_hair, sides=8)
    hair_obj.parent = bow_obj

    frog_pos = to_world(-bow_half * 0.88, bow_y + 0.0095 * S, bow_z + 0.44 * bow_tilt_z) - bow_mid
    frog_obj = make_box("ViolinBowFrog", frog_pos, (0.042 * S, 0.008 * S, 0.018 * S), mat_ebony, bevel_w=0.002)
    frog_obj.parent = bow_obj
    scr_pos = to_world(-bow_half * 1.03, bow_y + 0.017 * S, bow_z + 0.515 * bow_tilt_z) - bow_mid
    scr_obj = make_strut_cylinder("ViolinBowScrew", scr_pos - Vector((0.02, 0, 0)), scr_pos + Vector((0.02, 0, 0)),
                                  0.0046 * S, 0.0046 * S, mat_silver, sides=10)
    scr_obj.parent = bow_obj
    inlay_obj = make_box("ViolinFrogPearl", frog_pos + Vector((0, -0.012, 0)), (0.016, 0.004, 0.010), mat_pearl, bevel_w=0.0008)
    inlay_obj.parent = bow_obj

    # 7. Velvet Violin Display Stand hugging narrow Stradivari lower bout cleanly above stand base!
    make_lathe("ViolinStandBase", [(0.0, 0.0), (0.28, 0.0), (0.26, 0.032), (0.12, 0.048), (0.0, 0.048)],
               (0.0, 0.05, 0.0), mat_stand, segments=28)
    make_strut_cylinder("ViolinStandPost", (0.0, 0.05, 0.04), (0.0, 0.05, base_z + 0.01), 0.020, 0.017, mat_gold, sides=14)
    cradle_l = to_world(-0.062 * S, 0.0, 0.026 * S)
    cradle_r = to_world(+0.062 * S, 0.0, 0.026 * S)
    make_strut_cylinder("ViolinCradleBar", (cradle_l.x, 0.05, base_z), (cradle_r.x, 0.05, base_z), 0.014, 0.014, mat_gold, sides=12)
    make_strut_cylinder("ViolinCradleArmL", (cradle_l.x, 0.05, base_z), cradle_l + Vector((0, 0.03, -0.02)), 0.013, 0.013, mat_stand, sides=10)
    make_strut_cylinder("ViolinCradleArmR", (cradle_r.x, 0.05, base_z), cradle_r + Vector((0, 0.03, -0.02)), 0.013, 0.013, mat_stand, sides=10)

    out_path = os.path.join(OUT_DIR, "violin.glb")
    export_compressed_glb(out_path, "Concert Stradivarius Violin + Tourte Bow")


# ============================================================
# 6. CHINESE MASTERWORK BAMBOO FLUTE / DIZI (dizi.glb)
# ============================================================
def build_dizi():
    clear_scene()
    imgs = generate_textures()

    mat_bamboo = make_mat("DiziAgedBamboo", (0.82, 0.64, 0.28), metallic=0.0, roughness=0.22,
                          coat=0.72, coat_rough=0.05, tex_img=imgs["bamboo"],
                          orm_img=imgs["bamboo_orm"], normal_img=imgs["bamboo_nrm"], normal_strength=0.36)
    mat_ivory = make_mat("DiziOxHorn", (0.94, 0.90, 0.80), metallic=0.0, roughness=0.16, coat=0.4)
    mat_silk = make_mat("DiziCrimsonSilk", (0.58, 0.06, 0.08), metallic=0.0, roughness=0.45)
    mat_gold = make_mat("DiziBrassAccent", (0.91, 0.77, 0.40), metallic=0.95, roughness=0.18,
                        orm_img=imgs["brass_orm"])
    mat_dimo = make_mat("DiziReedMembrane", (0.96, 0.94, 0.88), metallic=0.08, roughness=0.12, coat=0.6)
    mat_bore = make_mat("DiziBoreHole", (0.02, 0.015, 0.01), metallic=0.0, roughness=0.85)
    mat_rose = make_mat("DiziRosewoodStand", (0.26, 0.08, 0.05), metallic=0.0, roughness=0.24,
                        coat=0.55, tex_img=imgs["rosewood"], orm_img=imgs["rosewood_orm"],
                        normal_img=imgs["rosewood_nrm"], normal_strength=0.38)

    # Horizontal Bamboo Flute suspended cleanly on two Rosewood Trestle Cradles (ground_z = 0.0)
    flute_z = 0.56
    flute_len = 2.18  # -1.09m (head/embouchure) .. +1.09m (tail/tassel)
    r_outer = 0.052
    r_inner = 0.036

    # 1. Adaptive-Ring Aged Bamboo Tube (high precision at 6 raised nodes; avoids unseen inner bore tris)
    bm_tube = bmesh.new()
    sides = 40
    node_xs = [-0.94, -0.58, -0.22, 0.14, 0.52, 0.88]
    xs_set = {-flute_len * 0.5, flute_len * 0.5}
    for k in range(18):
        xs_set.add(-flute_len * 0.5 + (k / 17.0) * flute_len)
    for nx in node_xs:
        for dx in (-0.024, -0.012, 0.0, 0.012, 0.024):
            cx = nx + dx
            if -flute_len * 0.5 < cx < flute_len * 0.5:
                xs_set.add(round(cx, 5))
    xs = sorted(xs_set)

    outer_rings = []
    for x in xs:
        u = (x + flute_len * 0.5) / flute_len
        taper = 1.0 - 0.04 * u
        bump = 0.0
        for nx in node_xs:
            d = abs(x - nx)
            if d < 0.026:
                bump = max(bump, 0.0052 * math.exp(-((d / 0.011) ** 2)))
        ro = r_outer * taper + bump
        ro_ring = []
        for s in range(sides):
            ang = 2.0 * math.pi * s / sides
            ro_ring.append(bm_tube.verts.new((x, math.cos(ang) * ro, flute_z + math.sin(ang) * ro)))
        outer_rings.append(ro_ring)

    for i in range(len(outer_rings) - 1):
        for s in range(sides):
            sn = (s + 1) % sides
            bm_tube.faces.new([outer_rings[i][s], outer_rings[i+1][s], outer_rings[i+1][sn], outer_rings[i][sn]])
    # Shallow visible end-bore sockets at head & tail only (zero hidden full-length internal bore)
    for end_idx, x_end, x_in, r_in in (
        (0, -flute_len * 0.5, -flute_len * 0.5 + 0.09, r_inner),
        (-1, flute_len * 0.5, flute_len * 0.5 - 0.09, r_inner * 0.96),
    ):
        rim_in = [bm_tube.verts.new((x_end, math.cos(2.0 * math.pi * s / sides) * r_in, flute_z + math.sin(2.0 * math.pi * s / sides) * r_in)) for s in range(sides)]
        deep_in = [bm_tube.verts.new((x_in, math.cos(2.0 * math.pi * s / sides) * r_in, flute_z + math.sin(2.0 * math.pi * s / sides) * r_in)) for s in range(sides)]
        for s in range(sides):
            sn = (s + 1) % sides
            if end_idx == 0:
                bm_tube.faces.new([outer_rings[0][s], outer_rings[0][sn], rim_in[sn], rim_in[s]])
                bm_tube.faces.new([rim_in[s], rim_in[sn], deep_in[sn], deep_in[s]])
            else:
                bm_tube.faces.new([outer_rings[-1][s], rim_in[s], rim_in[sn], outer_rings[-1][sn]])
                bm_tube.faces.new([rim_in[s], deep_in[s], deep_in[sn], rim_in[sn]])
        bm_tube.faces.new(deep_in if end_idx == 0 else deep_in[::-1])

    make_obj_from_bm("DiziBambooBody", bm_tube, mat_bamboo, sharp_deg=55.0)

    # Cork stopper recessed cleanly inside head bore
    make_strut_cylinder("DiziHeadCork", (-flute_len * 0.5 + 0.03, 0, flute_z),
                        (-flute_len * 0.5 + 0.14, 0, flute_z), r_inner * 0.99, r_inner * 0.99, mat_rose, sides=18)

    # 2. Ox-Horn End Ferrules cleanly sleeving outer bamboo tips (offset 3mm past end caps -> zero z-fighting!)
    for end_sign, name_sfx in ((-1, "Head"), (+1, "Tail")):
        x_edge = end_sign * (flute_len * 0.5) + end_sign * 0.004
        r_e = r_outer * (1.03 if end_sign < 0 else 0.99)
        r_b_in = r_inner * (0.91 if end_sign < 0 else 0.87)
        if end_sign < 0:
            cap_prof = [
                (r_b_in, 0.0), (r_e + 0.003, 0.0), (r_e + 0.006, 0.025),
                (r_e + 0.004, 0.088), (r_e + 0.001, 0.092), (r_b_in, 0.092), (r_b_in, 0.0)
            ]
            # Wait: bore inside cap avoids overlapping tube inner wall (x=-1.09..+1.09): put cap slightly outside OR make bore smaller + cap flush outward!
            cap_prof = [
                (r_b_in, -0.006), (r_e + 0.004, -0.006), (r_e + 0.006, 0.018),
                (r_e + 0.004, 0.086), (r_outer * 1.005, 0.086), (r_outer * 1.005, 0.006), (r_b_in, 0.006), (r_b_in, -0.006)
            ]
            make_lathe(f"DiziHornCap_{name_sfx}", cap_prof, (end_sign * (flute_len * 0.5), 0.0, flute_z),
                       mat_ivory, segments=28, rot_euler=(0.0, math.pi * 0.5, 0.0))
        else:
            x_start = end_sign * (flute_len * 0.5) - 0.084
            cap_prof = [
                (r_b_in, 0.0), (r_outer * 0.97, 0.0), (r_outer * 0.97, 0.082), (r_b_in, 0.082),
                (r_b_in, 0.090), (r_e + 0.004, 0.090), (r_e + 0.006, 0.068), (r_e + 0.004, 0.0), (r_b_in, 0.0)
            ]
            make_lathe(f"DiziHornCap_{name_sfx}", cap_prof, (x_start, 0.0, flute_z),
                       mat_ivory, segments=28, rot_euler=(0.0, math.pi * 0.5, 0.0))

    # Turned two-piece tuning slide between the membrane and first finger hole.
    sleeve = [(0.050, -.033), (.056, -.033), (.057, -.029), (.054, -.026),
              (.054, .026), (.057, .029), (.056, .033), (.050, .033)]
    make_lathe("DiziSlide", sleeve, (-.344, 0, flute_z), mat_gold, segments=40,
               rot_euler=(0, math.pi/2, 0))
    make_strut_cylinder("DiziSlideJoint", (-.346, 0, flute_z), (-.342, 0, flute_z),
                        .0546, .0546, mat_rose, sides=40)

    # 3. Crimson Silk Binding Bands positioned cleanly between every hole/node (zero hole collision!)
    coil_xs = [-0.97, -0.73, -0.60, -0.42, -0.10, 0.275, 0.45, 0.66, 0.92]
    for ci, cx in enumerate(coil_xs):
        taper = 1.0 - 0.04 * ((cx + flute_len * 0.5) / flute_len)
        rc = r_outer * taper + 0.0022
        make_strut_cylinder(f"DiziSilkCoil_{ci}", (cx - 0.015, 0, flute_z), (cx + 0.015, 0, flute_z),
                            rc, rc, mat_silk, sides=24)
        for side in (-1, 1):
            x = cx + side * 0.012
            make_strut_cylinder("DiziBindingFillet", (x - 0.0016, 0, flute_z), (x + 0.0016, 0, flute_z),
                                rc + 0.0009, rc + 0.0009, mat_gold, sides=20)

    # 4. Non-coplanar Rim Collars (hollow annular rings!) + Recessed Dark Bore Circles -> ZERO z-fighting!
    ang_hole = math.radians(52.0)
    hy_u, hz_u = -math.cos(ang_hole), math.sin(ang_hole)
    n_hole = Vector((0.0, hy_u, hz_u)).normalized()

    def make_port(name_rim, name_bore, hx, r_rim, r_bore, mat_rim, mat_inner, extra_h=0.0):
        taper = 1.0 - 0.04 * ((hx + flute_len * 0.5) / flute_len)
        rh = r_outer * taper
        base_pt = Vector((hx, 0.0, flute_z))
        # Dark bore ends +3.5mm proud of outer tube surface inside higher collar (zero coplanar skin contact!)
        p_b0 = base_pt + n_hole * (rh * 0.78)
        p_b1 = base_pt + n_hole * (rh + 0.0032 + extra_h)
        bore_obj = make_strut_cylinder(name_bore, p_b0, p_b1, r_bore, r_bore, mat_inner, sides=18)
        p_r0 = base_pt + n_hole * (rh * 0.86)
        p_r1 = base_pt + n_hole * (rh + 0.0056)
        rot_h = n_hole.to_track_quat('Z', 'X').to_matrix().to_4x4()
        h_collar = (p_r1 - p_r0).length
        collar_prof = [
            (r_bore + 0.0014, 0.0), (r_rim, 0.0), (r_rim, h_collar), (r_bore + 0.0014, h_collar), (r_bore + 0.0014, 0.0)
        ]
        bm_c = bmesh.new()
        rings_c = []
        for rc, zc in collar_prof:
            ring = []
            for s in range(18):
                a = 2.0 * math.pi * s / 18
                pt_l = Vector((math.cos(a) * rc, math.sin(a) * rc, zc))
                ring.append(bm_c.verts.new(p_r0 + (rot_h @ pt_l)))
            rings_c.append(ring)
        for i in range(len(rings_c) - 1):
            for s in range(18):
                sn = (s + 1) % 18
                bm_c.faces.new([rings_c[i][s], rings_c[i][sn], rings_c[i+1][sn], rings_c[i+1][s]])
        rim_obj = make_obj_from_bm(name_rim, bm_c, mat_rim, sharp_deg=40.0)
        return rim_obj, bore_obj

    make_port("DiziEmbouchureRim", "DiziEmbouchureBore", -0.86, 0.020, 0.0135, mat_gold, mat_bore)
    make_port("DiziMembraneRim", "DiziMembraneSkin", -0.50, 0.019, 0.014, mat_gold, mat_dimo, extra_h=0.0008)
    for x in (0.766, 0.824):
        make_port("DiziTailVent", "DiziTailBore", x, 0.011, 0.008, mat_rose, mat_bore)

    hole_xs = [0.54, 0.36, 0.19, -0.02, -0.18, -0.34]
    for hi, hx in enumerate(hole_xs):
        h_mat = make_mat(f"DiziHoleMat_{hi}", (0.86, 0.68, 0.32), metallic=0.88, roughness=0.22,
                         emission=(0.30, 0.90, 0.68), emission_strength=0.10)
        rim_obj, _ = make_port(f"DiziHole_{hi}", f"DiziHoleBore_{hi}", hx, 0.0175, 0.0112, h_mat, mat_bore)
        taper = 1.0 - 0.04 * ((hx + flute_len * 0.5) / flute_len)
        mid_h = Vector((hx, 0.0, flute_z)) + n_hole * (r_outer * taper * 1.02)
        rim_obj.data.transform(Matrix.Translation(-mid_h))
        rim_obj.location = mid_h

    # Decorative Crimson Chinese Tassel hanging from Tail Vent Hole
    make_strut_cylinder("DiziTasselCord", (0.98, 0.0, flute_z - r_outer * 0.8), (0.98, 0.0, flute_z - 0.18),
                        0.005, 0.005, mat_silk, sides=10)
    make_lathe("DiziTasselKnot", [
        (0.0, -0.022), (0.018, -0.010), (0.022, 0.0), (0.018, 0.010), (0.0, 0.022)
    ], (0.98, 0.0, flute_z - 0.19), mat_gold, segments=14)
    make_lathe("DiziTasselSkirt", [
        (0.0, -0.18), (0.030, -0.18), (0.020, -0.05), (0.012, 0.0), (0.0, 0.0)
    ], (0.98, 0.0, flute_z - 0.21), mat_silk, segments=18)
    # Four-lobed woven knot and individually flared strands along the silk skirt.
    silk = bmesh.new()
    for sign in (-1, 1):
        loop = [Vector((0.98 + sign * 0.036 * math.sin(2*a), 0.006 * math.sin(3*a),
                        flute_z - 0.122 + 0.052 * math.cos(a))) for a in np.arange(32) * math.tau / 32]
        # Offset the second braid into the cross plane.
        if sign < 0:
            loop = [Vector((0.98 + (p.z - flute_z + 0.122), p.y - 0.010, flute_z - 0.122 + p.x - 0.98)) for p in loop]
        _bm_add_tube(silk, loop, [0.0045] * len(loop), sides=6, closed=True)
    for i in range(14):
        a = math.tau * i / 14
        fringe = [Vector((0.98 + r * math.cos(a), r * math.sin(a), flute_z - h))
                  for r, h in [(0.010, 0.222), (0.023, 0.29), (0.034, 0.391 + 0.007 * math.cos(4*a))]]
        _bm_add_tube(silk, fringe, [0.004, 0.005, 0.003], sides=5)
    make_obj_from_bm("DiziBraidedSilk", silk, mat_silk)
    make_strut_cylinder("DiziTasselSleeve", (0.98, 0, flute_z - 0.232), (0.98, 0, flute_z - 0.220),
                        0.018, 0.017, mat_gold, sides=14)

    # 5. Twin Rosewood Display Stand Legs Grounded at Z = 0.0 with brass bolster pins (zero coplanar z-fighting!)
    for sx in (-0.66, 0.72):
        taper = 1.0 - 0.04 * ((sx + flute_len * 0.5) / flute_len)
        rt = r_outer * taper
        y_top = flute_z - rt - 0.025
        make_box(f"DiziStandFoot_{sx}", (sx, 0.0, 0.025), (0.068, 0.28, 0.050), mat_rose, bevel_w=0.005)
        make_strut_cylinder(f"DiziStandPostF_{sx}", (sx, -0.08, 0.042), (sx, -0.046, y_top), 0.016, 0.014, mat_rose, sides=12)
        make_strut_cylinder(f"DiziStandPostB_{sx}", (sx, +0.08, 0.042), (sx, +0.046, y_top), 0.016, 0.014, mat_rose, sides=12)
        make_box(f"DiziStandBolster_{sx}", (sx, 0.0, y_top), (0.040, 0.120, 0.024), mat_gold, bevel_w=0.003)
        make_u_slide(f"DiziStandCradle_{sx}", (sx, -0.050, flute_z + 0.008), (sx, +0.050, flute_z + 0.008),
                     (0.0, 0.0, -1.0), rt + 0.036, 0.011, mat_rose, sides=12)
    make_box("DiziStandStretcher", (0.03, 0.0, 0.022), (1.36, 0.052, 0.042), mat_rose, bevel_w=0.004)

    out_path = os.path.join(OUT_DIR, "dizi.glb")
    export_compressed_glb(out_path, "Masterwork Chinese Bamboo Flute (Dizi)")


# ============================================================
# 7. BLACK-GOLD LES PAUL CUSTOM ELECTRIC GUITAR (guitar.glb)
# ============================================================
def _guitar_draw_bitmap_char(canvas, ch, cx, cy, angle_rad, px_scale, color):
    """Stamp a crisp 5x7 pixel glyph centered at (cx, cy), rotated by angle_rad."""
    GLYPHS = {
        "R": ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
        "H": ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
        "Y": ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
        "T": ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
        "M": ["10001", "11011", "10101", "10001", "10001", "10001", "10001"],
        "E": ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
        "B": ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
        "L": ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
        "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
        "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
        "2": ["01110", "10001", "00001", "00110", "01000", "10000", "11111"],
        "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
        "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
        "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
        "6": ["01110", "10000", "11110", "10001", "10001", "10001", "01110"],
        "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
        "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
        "9": ["01110", "10001", "10001", "01111", "00001", "00001", "01110"],
    }
    grid = GLYPHS.get(ch)
    if not grid:
        return
    h, w, _ = canvas.shape
    ca, sa = math.cos(angle_rad), math.sin(angle_rad)
    rad = max(1, int(round(px_scale * 0.62)))
    for r_i, row in enumerate(grid):
        for c_i, bit in enumerate(row):
            if bit != "1":
                continue
            lx = (c_i - 2.0) * px_scale
            ly = (r_i - 3.0) * px_scale
            px = cx + lx * ca - ly * sa
            py = cy + lx * sa + ly * ca
            ix, iy = int(round(px)), int(round(py))
            for dy in range(-rad, rad + 1):
                for dx in range(-rad, rad + 1):
                    if dx * dx + dy * dy <= (rad + 0.35) ** 2:
                        yy, xx = iy + dy, ix + dx
                        if 0 <= yy < h and 0 <= xx < w:
                            canvas[yy, xx] = color


def _generate_guitar_textures():
    """Bake collector-grade procedural PBR textures for the Black-Gold Les Paul Custom into temp cache."""
    import tempfile
    from PIL import Image as PILImage
    tmp_dir = os.path.join(tempfile.gettempdir(), "quyin_guitar_tex")
    os.makedirs(tmp_dir, exist_ok=True)

    def _save_tmp_tex(name, arr_uint8, colorspace="sRGB", max_dim=None):
        pil = PILImage.fromarray(arr_uint8, "RGB")
        if max_dim is not None and max(pil.size) > max_dim:
            pil = pil.resize((max_dim, max_dim), PILImage.LANCZOS)
        base = os.path.splitext(name)[0]
        path = os.path.join(tmp_dir, base + ".webp")
        pil.save(path, format="WEBP", quality=72, method=6)
        img = bpy.data.images.load(path, check_existing=False)
        img.name = base
        img.colorspace_settings.name = colorspace
        img.pack()
        return img

    imgs = {}
    rng = np.random.default_rng(1968)

    # 1. Jet-Ebony Fretboard Wood Pore Texture (256x256 sRGB)
    h, w = 256, 256
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    warp = np.sin(yy * 0.05 + np.sin(xx * 0.08) * 1.4) * 2.2
    grain = np.sin((xx + warp) * 1.4) * 0.5 + 0.5
    fine_pores = np.sin(xx * 4.2 + rng.normal(0, 0.28, (h, w))) * 0.5 + 0.5
    streaks = np.power(np.clip(np.sin(xx * 0.28 + yy * 0.016) * 0.5 + 0.5, 0.0, 1.0), 3.0)
    pore_pits = (rng.random((h, w)) > 0.965).astype(np.float32)
    tone = 0.55 * grain + 0.30 * fine_pores + 0.15 * streaks - 0.22 * pore_pits
    er = np.clip(13.0 + tone * 18.0, 6, 44).astype(np.uint8)
    eg = np.clip(11.0 + tone * 14.0, 5, 36).astype(np.uint8)
    eb = np.clip(12.0 + tone * 13.0, 6, 36).astype(np.uint8)
    imgs["ebony"] = _save_tmp_tex("tex_guitar_ebony.png", np.stack([er, eg, eb], axis=-1), "sRGB")

    # 2. Rich Iridescent Mother-of-Pearl (MOP) Inlay Texture (256x256 sRGB — swirling nacreous contrast!)
    u = xx / w
    v = yy / h
    sw1 = np.sin(u * 13.0 + np.sin(v * 8.0 + u * 5.0) * 1.9)
    sw2 = np.cos(v * 16.0 - np.sin(u * 11.0 - v * 6.0) * 1.7)
    sw3 = np.sin((u * 1.3 - v * 0.9) * 22.0 + sw1 * 2.1)
    nacre = 0.5 + 0.25 * sw1 + 0.15 * sw2 + 0.10 * sw3
    vein = np.power(np.clip(0.5 + 0.5 * np.sin((u * 2.1 + v * 1.5) * 9.0 + sw2 * 2.2), 0, 1), 2.4)
    tint_aqua = np.clip(0.5 + 0.5 * np.sin(u * 15.0 - v * 11.0 + sw1 * 1.6), 0, 1)
    tint_rose = np.clip(0.5 + 0.5 * np.cos(u * 12.0 + v * 14.0 - sw2 * 1.5), 0, 1)
    mr = np.clip(154 + nacre * 62 + tint_rose * 28 + vein * 30, 128, 250).astype(np.uint8)
    mg = np.clip(164 + nacre * 58 + tint_aqua * 28 + vein * 26, 136, 252).astype(np.uint8)
    mb = np.clip(168 + nacre * 52 + (tint_aqua * 0.65 + tint_rose * 0.65) * 32 + vein * 20, 140, 254).astype(np.uint8)
    imgs["pearl"] = _save_tmp_tex("tex_guitar_pearl.png", np.stack([mr, mg, mb], axis=-1), "sRGB")

    # 3. Black-Gold Top-Hat Speed Knob Dial Texture (256->160px sRGB, polar mapped from top!)
    kh, kw = 256, 256
    ky, kx = np.mgrid[0:kh, 0:kw].astype(np.float32)
    dx = (kx - kw * 0.5) / (kw * 0.5)
    dy = (ky - kh * 0.5) / (kh * 0.5)
    rad = np.sqrt(dx * dx + dy * dy)
    ang = np.arctan2(dy, dx)
    knob_rgb = np.zeros((kh, kw, 3), dtype=np.uint8)
    knob_rgb[:, :] = [14, 13, 17]
    knurl = (0.5 + 0.5 * np.cos(ang * 24.0))
    m_barrel = (rad >= 0.45) & (rad < 0.72)
    knob_rgb[m_barrel, 0] = np.clip(12 + knurl[m_barrel] * 24, 0, 255).astype(np.uint8)
    knob_rgb[m_barrel, 1] = np.clip(11 + knurl[m_barrel] * 22, 0, 255).astype(np.uint8)
    knob_rgb[m_barrel, 2] = np.clip(14 + knurl[m_barrel] * 22, 0, 255).astype(np.uint8)
    m_skirt = (rad >= 0.72) & (rad <= 0.99)
    knob_rgb[m_skirt] = [24, 19, 13]
    m_rim = (rad >= 0.945) & (rad <= 0.995)
    knob_rgb[m_rim] = [234, 188, 76]
    m_inring = (rad >= 0.715) & (rad <= 0.745)
    knob_rgb[m_inring] = [224, 178, 70]
    m_cap = rad < 0.45
    aniso = 0.80 + 0.20 * np.cos(2.0 * ang + 0.6)
    rings_c = 0.95 + 0.05 * np.sin(rad * 140.0)
    cap_val = aniso * rings_c
    knob_rgb[m_cap, 0] = np.clip(242 * cap_val[m_cap], 145, 255).astype(np.uint8)
    knob_rgb[m_cap, 1] = np.clip(192 * cap_val[m_cap], 110, 236).astype(np.uint8)
    knob_rgb[m_cap, 2] = np.clip(74 * cap_val[m_cap], 30, 125).astype(np.uint8)
    m_cap_ring = (rad >= 0.36) & (rad <= 0.385)
    knob_rgb[m_cap_ring] = [95, 70, 24]
    gold_col = np.array([248, 208, 96], dtype=np.uint8)
    for num in range(11):
        theta = -math.pi * 0.5 + (num / 11.0) * 2.0 * math.pi
        for rr in np.linspace(0.74, 0.79, 8):
            tx = int(round(kw * 0.5 + math.cos(theta) * rr * kw * 0.5))
            ty = int(round(kh * 0.5 + math.sin(theta) * rr * kh * 0.5))
            if 1 <= tx < kw - 1 and 1 <= ty < kh - 1:
                knob_rgb[ty - 1:ty + 2, tx - 1:tx + 2] = gold_col
        label = str(num)
        r_txt = 0.855 * kw * 0.5
        if len(label) == 1:
            _guitar_draw_bitmap_char(
                knob_rgb, label, kw * 0.5 + math.cos(theta) * r_txt,
                kh * 0.5 + math.sin(theta) * r_txt, theta + math.pi * 0.5, 2.05, gold_col
            )
        else:
            for ci, ch in enumerate(label):
                th_c = theta + (ci - 0.5) * 0.13
                _guitar_draw_bitmap_char(
                    knob_rgb, ch, kw * 0.5 + math.cos(th_c) * r_txt,
                    kh * 0.5 + math.sin(th_c) * r_txt, th_c + math.pi * 0.5, 1.85, gold_col
                )
    imgs["knob_dial"] = _save_tmp_tex("tex_guitar_knob_dial.png", knob_rgb, "sRGB", max_dim=160)

    # 4. Vintage Cream "RHYTHM / TREBLE" Poker-Chip Washer Texture (256->160px sRGB, upright polar mapped!)
    pk = np.full((kh, kw, 3), (236, 222, 182), dtype=np.uint8)
    pk_noise = rng.normal(0, 2.2, (kh, kw, 1))
    pk = np.clip(pk.astype(np.float32) + pk_noise, 0, 255).astype(np.uint8)
    m_pk_edge = (rad >= 0.90) & (rad <= 0.96)
    pk[m_pk_edge] = [184, 148, 78]
    m_pk_in = rad < 0.34
    pk[m_pk_in] = [38, 30, 22]
    ink_gold = np.array([138, 92, 24], dtype=np.uint8)
    r_arc = 0.68 * kw * 0.5
    word_top = "RHYTHM"
    for idx_c, ch in enumerate(word_top):
        t_ang = -math.pi * 0.5 + (idx_c - (len(word_top) - 1) * 0.5) * 0.30
        _guitar_draw_bitmap_char(
            pk, ch, kw * 0.5 + math.cos(t_ang) * r_arc,
            kh * 0.5 + math.sin(t_ang) * r_arc, t_ang + math.pi * 0.5, 2.7, ink_gold
        )
    word_bot = "TREBLE"
    for idx_c, ch in enumerate(word_bot):
        t_ang = math.pi * 0.5 - (idx_c - (len(word_bot) - 1) * 0.5) * 0.30
        _guitar_draw_bitmap_char(
            pk, ch, kw * 0.5 + math.cos(t_ang) * r_arc,
            kh * 0.5 + math.sin(t_ang) * r_arc, t_ang - math.pi * 0.5, 2.7, ink_gold
        )
    imgs["poker_chip"] = _save_tmp_tex("tex_guitar_poker_chip.png", pk, "sRGB", max_dim=160)

    return imgs


def _les_paul_contour_pts(S):
    """Returns CCW 2D (x, z) contour points (meters * S) of an authentic single-cutaway Gibson Les Paul Custom.
    Origin z=0 is bottom strap button, z=0.438*S is neck heel. +X = treble (cutaway horn), -X = bass (toggle side)."""
    raw = [
        # Bottom center -> Lower treble bout (+X) -> Smooth sensual waist
        ( 0.000, 0.000),
        ( 0.058, 0.004),
        ( 0.110, 0.025),
        ( 0.150, 0.066),
        ( 0.168, 0.118),
        ( 0.165, 0.172),
        ( 0.140, 0.218),
        ( 0.116, 0.254),   # Treble waist (smooth arc)
        ( 0.117, 0.292),
        # Cutaway horn outer sweep -> graceful rounded tip -> deep scoop -> neck pocket
        ( 0.132, 0.334),
        ( 0.131, 0.362),
        ( 0.116, 0.375),
        ( 0.098, 0.366),
        ( 0.084, 0.340),
        ( 0.063, 0.326),
        ( 0.043, 0.342),
        ( 0.031, 0.382),
        ( 0.029, 0.422),
        # Neck heel -> Upper bass shoulder (-X, toggle switch zone) -> Smooth bass waist -> Lower bass bout
        (-0.029, 0.436),
        (-0.074, 0.434),
        (-0.114, 0.408),
        (-0.133, 0.364),
        (-0.128, 0.312),
        (-0.115, 0.268),
        (-0.116, 0.236),
        (-0.142, 0.204),
        (-0.165, 0.166),
        (-0.168, 0.118),
        (-0.150, 0.066),
        (-0.110, 0.025),
        (-0.058, 0.004),
    ]
    pts3 = [Vector((x * S, 0.0, z * S)) for x, z in raw]
    sm = catmull_rom_chain(pts3, subdiv=4, closed=True)
    return [(p.x, p.z) for p in sm]


def _poly_signed_dist_2d(px, pz, poly_np):
    """Exact 2D signed distance to closed CCW polygon (positive inside, negative outside)."""
    p0 = poly_np
    p1 = np.roll(poly_np, -1, axis=0)
    seg = p1 - p0
    seg_len_sq = np.sum(seg * seg, axis=1) + 1e-12
    pt = np.array([px, pz], dtype=np.float64)
    rel = pt - p0
    t = np.clip(np.sum(rel * seg, axis=1) / seg_len_sq, 0.0, 1.0)
    proj = p0 + seg * t[:, None]
    d_min = float(np.sqrt(np.min(np.sum((pt - proj) ** 2, axis=1))))

    # Even-odd ray casting for inside/outside sign
    x0, z0 = p0[:, 0], p0[:, 1]
    x1, z1 = p1[:, 0], p1[:, 1]
    cond = ((z0 > pz) != (z1 > pz)) & (px < (x1 - x0) * (pz - z0) / (z1 - z0 + 1e-15) + x0)
    inside = (int(np.sum(cond)) % 2) == 1
    return d_min if inside else -d_min


def _guitar_recenter_origin(obj):
    """Move object pivot to its bounding-box center without altering world vertex positions."""
    me = obj.data
    if len(me.vertices) == 0:
        return
    coords = [v.co.copy() for v in me.vertices]
    center = sum(coords, Vector((0.0, 0.0, 0.0))) / len(coords)
    me.transform(Matrix.Translation(-center))
    obj.location = obj.location + center


def _bm_add_tube(bm, pts, radii, sides=10, cap_ends=True, closed=False):
    """Append a swept tube directly into an existing BMesh (keeps draw calls low)."""
    if len(pts) < 2:
        return
    frames = _parallel_transport_frames(pts)
    rings = []
    for p, r, (_, n_vec, b_vec) in zip(pts, radii, frames):
        pv = Vector(p)
        ring = []
        for s in range(sides):
            ang = 2.0 * math.pi * s / sides
            ring.append(bm.verts.new(pv + (n_vec * math.cos(ang) + b_vec * math.sin(ang)) * r))
        rings.append(ring)
    seg_cnt = len(rings) if closed else len(rings) - 1
    for i in range(seg_cnt):
        r0 = rings[i]
        r1 = rings[(i + 1) % len(rings)]
        for s in range(sides):
            sn = (s + 1) % sides
            bm.faces.new([r0[s], r0[sn], r1[sn], r1[s]])
    if cap_ends and not closed:
        bm.faces.new(rings[0][::-1])
        bm.faces.new(rings[-1])


def _bm_add_ribbon_loop(bm, pts, normals_out, normals_up, half_w, half_h):
    """Append a crisp chamfered rectangular binding ribbon along a closed 3D loop."""
    n = len(pts)
    prof = [
        (-half_w, -half_h),
        (+half_w, -half_h),
        (+half_w, +half_h),
        (-half_w, +half_h),
    ]
    rings = []
    for p, no, nu in zip(pts, normals_out, normals_up):
        pv = Vector(p)
        rings.append([bm.verts.new(pv + no * cw + nu * ch) for cw, ch in prof])
    for i in range(n):
        j = (i + 1) % n
        for s in range(4):
            sn = (s + 1) % 4
            bm.faces.new([rings[i][s], rings[i][sn], rings[j][sn], rings[j][s]])


def _bm_add_lathe(bm, profile_rz, origin, rot_m3, segments=18, scale_xy=(1.0, 1.0), polar_uv=False, uv_scale=1.0):
    """Append a revolved lathe solid into an existing BMesh; optionally assigns top-down polar UVs."""
    rings = []
    r_max = max([r for r, _ in profile_rz] + [1e-5])
    uv_layer = bm.loops.layers.uv.verify() if polar_uv else None
    for r, z in profile_rz:
        if r < 1e-6:
            v = bm.verts.new(origin + rot_m3 @ Vector((0.0, 0.0, z)))
            rings.append([v])
        else:
            ring = []
            for s in range(segments):
                a = 2.0 * math.pi * s / segments
                lv = Vector((math.cos(a) * r * scale_xy[0], math.sin(a) * r * scale_xy[1], z))
                ring.append(bm.verts.new(origin + rot_m3 @ lv))
            rings.append(ring)

    new_faces = []
    for i in range(len(rings) - 1):
        ra, rb = rings[i], rings[i + 1]
        if len(ra) == 1 and len(rb) > 1:
            for s in range(segments):
                new_faces.append(bm.faces.new([ra[0], rb[s], rb[(s + 1) % segments]]))
        elif len(rb) == 1 and len(ra) > 1:
            for s in range(segments):
                new_faces.append(bm.faces.new([ra[s], rb[0], ra[(s + 1) % segments]]))
        elif len(ra) > 1 and len(rb) > 1:
            for s in range(segments):
                sn = (s + 1) % segments
                new_faces.append(bm.faces.new([ra[s], ra[sn], rb[sn], rb[s]]))

    if polar_uv and uv_layer is not None:
        inv_rot = rot_m3.inverted()
        for f in new_faces:
            for l in f.loops:
                lv = inv_rot @ (l.vert.co - origin)
                u = 0.5 + (lv.x / (r_max * scale_xy[0])) * 0.49 * uv_scale
                v = 0.5 + (lv.y / (r_max * scale_xy[1])) * 0.49 * uv_scale
                l[uv_layer].uv = (u, v)


def _bm_add_rounded_rect_prism(bm, center_fn, hw, hd, y0, y1, corner_r, corner_segs=4, bevel_top=0.0):
    """Append a smooth rounded-rectangle prism in guitar local coords via center_fn(lx, ly, lz)."""
    r = min(corner_r, hw * 0.48, hd * 0.48)
    corners = [
        (+hw - r, +hd - r, 0.0, math.pi * 0.5),
        (-hw + r, +hd - r, math.pi * 0.5, math.pi),
        (-hw + r, -hd + r, math.pi, math.pi * 1.5),
        (+hw - r, -hd + r, math.pi * 1.5, math.pi * 2.0),
    ]
    pts_2d = []
    for cx, cz, a0, a1 in corners:
        for k in range(corner_segs):
            a = a0 + (a1 - a0) * (k / corner_segs)
            pts_2d.append((cx + math.cos(a) * r, cz + math.sin(a) * r))
    n = len(pts_2d)
    v_bot = [bm.verts.new(center_fn(px, y0, pz)) for px, pz in pts_2d]
    if bevel_top > 1e-6:
        y_mid = y1 - bevel_top
        scale_t = max(0.75, 1.0 - bevel_top / max(hw, hd))
        v_mid = [bm.verts.new(center_fn(px, y_mid, pz)) for px, pz in pts_2d]
        v_top = [bm.verts.new(center_fn(px * scale_t, y1, pz * scale_t)) for px, pz in pts_2d]
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new([v_bot[i], v_bot[j], v_mid[j], v_mid[i]])
            bm.faces.new([v_mid[i], v_mid[j], v_top[j], v_top[i]])
        bm.faces.new(v_bot[::-1])
        bm.faces.new(v_top)
    else:
        v_top = [bm.verts.new(center_fn(px, y1, pz)) for px, pz in pts_2d]
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new([v_bot[i], v_bot[j], v_top[j], v_top[i]])
        bm.faces.new(v_bot[::-1])
        bm.faces.new(v_top)


def _bm_add_box_local(bm, to_world_fn, cx, cy, cz, sx, sy, sz):
    """Append an axis-aligned box in guitar local coordinates into an existing BMesh."""
    hx, hy, hz = sx * 0.5, sy * 0.5, sz * 0.5
    corners = [
        (cx - hx, cy - hy, cz - hz), (cx + hx, cy - hy, cz - hz),
        (cx + hx, cy + hy, cz - hz), (cx - hx, cy + hy, cz - hz),
        (cx - hx, cy - hy, cz + hz), (cx + hx, cy - hy, cz + hz),
        (cx + hx, cy + hy, cz + hz), (cx - hx, cy + hy, cz + hz),
    ]
    v = [bm.verts.new(to_world_fn(x, y, z)) for x, y, z in corners]
    faces = [
        (0, 3, 2, 1), (4, 5, 6, 7),
        (0, 1, 5, 4), (2, 3, 7, 6),
        (1, 2, 6, 5), (3, 0, 4, 7),
    ]
    for f in faces:
        bm.faces.new([v[i] for i in f])


def build_guitar():
    clear_scene()
    from mathutils.geometry import delaunay_2d_cdt

    g_imgs = _generate_guitar_textures()
    imgs = generate_textures()

    # Collector-Grade Black-Gold Gibson Les Paul Custom ("Black Beauty" / Bocchi-chan Icon) PBR Materials
    mat_ebony_gloss = make_mat(
        "GuitarGlossBlack", (0.008, 0.008, 0.011), metallic=0.0, roughness=0.06,
        coat=0.95, coat_rough=0.015, orm_img=imgs["lacquer_orm"],
        normal_img=imgs["lacquer_nrm"], normal_strength=0.10
    )
    mat_mahogany_neck = make_mat(
        "GuitarNeckBlack", (0.013, 0.011, 0.014), metallic=0.0, roughness=0.09,
        coat=0.82, coat_rough=0.025, orm_img=imgs["lacquer_orm"]
    )
    mat_fretboard = make_mat(
        "GuitarEbonyBoard", (0.028, 0.023, 0.022), metallic=0.0, roughness=0.34,
        tex_img=g_imgs["ebony"], orm_img=imgs["rosewood_orm"],
        normal_img=imgs["rosewood_nrm"], normal_strength=0.28
    )
    mat_gold = make_mat(
        "GuitarGoldHardware", (0.98, 0.78, 0.28), metallic=0.96, roughness=0.14,
        coat=0.22, coat_rough=0.04, orm_img=imgs["brass_orm"],
        normal_img=imgs["brass_nrm"], normal_strength=0.14
    )
    mat_binding = make_mat(
        "GuitarCreamGoldBind", (0.95, 0.87, 0.63), metallic=0.04, roughness=0.18, coat=0.45, coat_rough=0.05
    )
    mat_bind_pin = make_mat(
        "GuitarBindPinstripe", (0.014, 0.013, 0.017), metallic=0.02, roughness=0.20
    )
    mat_pearl = make_mat(
        "GuitarMotherOfPearl", (0.88, 0.90, 0.90), metallic=0.18, roughness=0.10,
        coat=0.92, coat_rough=0.03, emission=(0.76, 0.82, 0.86), emission_strength=0.045,
        tex_img=g_imgs["pearl"]
    )
    mat_bone = make_mat(
        "GuitarBoneNut", (0.93, 0.89, 0.77), metallic=0.0, roughness=0.24
    )
    mat_chrome = make_mat(
        "GuitarNickelFret", (0.88, 0.90, 0.93), metallic=0.96, roughness=0.14
    )
    mat_pickguard = make_mat(
        "GuitarPickguard", (0.016, 0.016, 0.021), metallic=0.05, roughness=0.12, coat=0.80, coat_rough=0.03
    )
    mat_knob_dial = make_mat(
        "GuitarKnobDial", (0.95, 0.84, 0.56), metallic=0.28, roughness=0.18,
        coat=0.85, coat_rough=0.04, tex_img=g_imgs["knob_dial"]
    )
    mat_poker_chip = make_mat(
        "GuitarPokerChip", (0.94, 0.88, 0.72), metallic=0.02, roughness=0.28,
        coat=0.28, tex_img=g_imgs["poker_chip"]
    )
    mat_amber = make_mat(
        "GuitarSwitchAmber", (0.94, 0.64, 0.16), metallic=0.02, roughness=0.12,
        coat=0.85, coat_rough=0.03, emission=(0.70, 0.40, 0.08), emission_strength=0.08
    )
    mat_stand_metal = make_mat(
        "GuitarStandMetal", (0.038, 0.040, 0.048), metallic=0.72, roughness=0.36
    )
    mat_rubber = make_mat(
        "GuitarStandRubber", (0.024, 0.025, 0.029), metallic=0.0, roughness=0.82
    )
    mat_velvet = make_mat(
        "GuitarStandVelvet", (0.28, 0.026, 0.046), metallic=0.0, roughness=0.84
    )

    # Grounded at Z=0.0 on sleek stage stand, leaning back 12.5 deg; front faces Blender -Y -> glTF +Z (rotationY=0!)
    S = 1.62  # Stage display scale (~1.71m tall on stand — matches defs.js cameras perfectly!)
    tilt = math.radians(-12.5)
    base_z = 0.168
    rot_m = Matrix.Rotation(tilt, 4, "X")
    rot_m3 = rot_m.to_3x3()
    base_off = Vector((0.0, 0.02, base_z))

    def to_world(lx, ly, lz):
        """Local frame: +X=treble/right, +Y=outward toward face/strings, +Z=length bottom->headstock.
        Maps +Y to Blender -Y (glTF +Z) so guitar faces camera directly with rotationY=0."""
        return base_off + (rot_m @ Vector((lx, -ly, lz)))

    # Local basis vectors in Blender world space (right=+X, outward=+Y_local, up=+Z_local)
    e_right = (rot_m3 @ Vector((1.0, 0.0, 0.0))).normalized()
    e_face = (rot_m3 @ Vector((0.0, -1.0, 0.0))).normalized()
    e_up = (rot_m3 @ Vector((0.0, 0.0, 1.0))).normalized()
    # Rotation matrix mapping lathe local (X, Y, Z) -> guitar local (+X, +Z, +Y_outward)
    rot_face_m3 = Matrix((
        (e_right.x, e_up.x, e_face.x),
        (e_right.y, e_up.y, e_face.y),
        (e_right.z, e_up.z, e_face.z),
    ))

    # ============================================================
    # 1. TRUE SCULPTED CARVED ARCHTOP LES PAUL CUSTOM BODY + MULTI-PLY BINDING
    # ============================================================
    contour = _les_paul_contour_pts(S)
    n_c = len(contour)
    poly_np = np.array(contour, dtype=np.float64)

    # Contour segments excluding the top neck-pocket butt (so archtop dome stays gracefully lifted into the neck joint!)
    p0_all = poly_np
    p1_all = np.roll(poly_np, -1, axis=0)
    mid_all = 0.5 * (p0_all + p1_all)
    keep_edge_mask = ~((mid_all[:, 1] > 0.398 * S) & (np.abs(mid_all[:, 0]) < 0.032 * S))
    arch_p0 = p0_all[keep_edge_mask]
    arch_p1 = p1_all[keep_edge_mask]
    arch_seg = arch_p1 - arch_p0
    arch_len_sq = np.sum(arch_seg * arch_seg, axis=1) + 1e-12

    half_t = 0.0235 * S   # ~47mm side rim mahogany thickness
    carve_h = 0.0148 * S  # ~14.8mm authentic carved maple cap dome height!

    def arch_top_y(lx, lz):
        """Smooth C^2 Les Paul carved maple top height (local Y) featuring subtle edge recurve dish + domed belly."""
        pt = np.array([lx, lz], dtype=np.float64)
        rel = pt - arch_p0
        t = np.clip(np.sum(rel * arch_seg, axis=1) / arch_len_sq, 0.0, 1.0)
        proj = arch_p0 + arch_seg * t[:, None]
        d = float(np.sqrt(np.min(np.sum((pt - proj) ** 2, axis=1))))
        u = max(0.0, min(1.0, d / (0.092 * S)))
        # Quintic S-curve gives smooth zero-slope lip transition + sweeping belly dome
        s_dome = u * u * u * (10.0 - 15.0 * u + 6.0 * u * u)
        # Authentic subtle Les Paul edge recurve channel ("dish carve") just inside the binding
        recurve = -0.055 * math.sin(math.pi * min(1.0, u / 0.28)) if u < 0.28 else 0.0
        # Gentle central elliptical crown sheen over pickup/bridge plateau
        ex = lx / (0.175 * S)
        ez = (lz - 0.205 * S) / (0.245 * S)
        crown = 1.0 + 0.06 * max(0.0, 1.0 - (ex * ex + ez * ez))
        return half_t + carve_h * max(0.0, (s_dome + recurve) * crown)

    def arch_normal_local(lx, lz):
        """Local outward normal (nx, ny, nz) of the sculpted carved top surface."""
        eps = 0.002 * S
        dhdx = (arch_top_y(lx + eps, lz) - arch_top_y(lx - eps, lz)) / (2.0 * eps)
        dhdz = (arch_top_y(lx, lz + eps) - arch_top_y(lx, lz - eps)) / (2.0 * eps)
        return Vector((-dhdx, 1.0, -dhdz)).normalized()

    # Build clean Constrained Delaunay interior lattice for artifact-free sculpted archtop & back
    cdt_verts = [Vector((x, z)) for x, z in contour]
    cdt_edges = [(i, (i + 1) % n_c) for i in range(n_c)]
    step = 0.0145 * S
    z_min, z_max = 0.008 * S, 0.430 * S
    x_min, x_max = -0.162 * S, 0.162 * S
    row_i = 0
    zz = z_min
    while zz <= z_max:
        x_off = (step * 0.5) if (row_i % 2 == 1) else 0.0
        xx = x_min + x_off
        while xx <= x_max:
            sd = _poly_signed_dist_2d(xx, zz, poly_np)
            if sd > 0.0072 * S:
                cdt_verts.append(Vector((xx, zz)))
            xx += step
        zz += step * 0.866
        row_i += 1

    out_verts, _out_edges, out_faces, _ov, _oe, _of = delaunay_2d_cdt(cdt_verts, cdt_edges, [], 3, 1e-5)

    # Filter CDT faces strictly inside the non-convex single-cutaway Les Paul contour
    valid_faces = []
    for f in out_faces:
        if len(f) < 3:
            continue
        cx_f = sum(out_verts[idx].x for idx in f) / len(f)
        cz_f = sum(out_verts[idx].y for idx in f) / len(f)
        if _poly_signed_dist_2d(cx_f, cz_f, poly_np) > 0.0:
            valid_faces.append(f)

    # Map perimeter vertices from CDT output accurately
    perim_indices = []
    for x, z in contour:
        best_i = min(range(len(out_verts)), key=lambda i: (out_verts[i].x - x) ** 2 + (out_verts[i].y - z) ** 2)
        perim_indices.append(best_i)

    bm_body = bmesh.new()
    top_bm_verts = []
    back_bm_verts = []
    for ov in out_verts:
        lx, lz = ov.x, ov.y
        yt = arch_top_y(lx, lz)
        # Subtle ergonomic mahogany back convexity (1.8mm crown)
        sd_b = max(0.0, _poly_signed_dist_2d(lx, lz, poly_np))
        ub = min(1.0, sd_b / (0.045 * S))
        yb = -half_t - 0.0018 * S * (ub * ub * (3.0 - 2.0 * ub))
        top_bm_verts.append(bm_body.verts.new(to_world(lx, yt, lz)))
        back_bm_verts.append(bm_body.verts.new(to_world(lx, yb, lz)))

    # Add top carved dome faces & back mahogany faces
    for f in valid_faces:
        try:
            bm_body.faces.new([top_bm_verts[idx] for idx in f])
        except ValueError:
            pass
        try:
            bm_body.faces.new([back_bm_verts[idx] for idx in reversed(f)])
        except ValueError:
            pass

    # Side rim with clean subtle edge chamfer rings (back rim -> lower side -> upper side -> top rim)
    side_lo = []
    side_hi = []
    perim_out_normals = []
    for i in range(n_c):
        p_prev = Vector((contour[(i - 1) % n_c][0], 0.0, contour[(i - 1) % n_c][1]))
        p_curr = Vector((contour[i][0], 0.0, contour[i][1]))
        p_next = Vector((contour[(i + 1) % n_c][0], 0.0, contour[(i + 1) % n_c][1]))
        t1 = (p_curr - p_prev)
        t2 = (p_next - p_curr)
        t1 = t1.normalized() if t1.length > 1e-7 else Vector((1, 0, 0))
        t2 = t2.normalized() if t2.length > 1e-7 else Vector((1, 0, 0))
        # For CCW contour in (x, z), outward normal in (x, z) is (tz, -tx)
        n1 = Vector((t1.z, 0.0, -t1.x))
        n2 = Vector((t2.z, 0.0, -t2.x))
        no = (n1 + n2)
        no = no.normalized() if no.length > 1e-7 else n1
        perim_out_normals.append(no)
        lx, lz = contour[i]
        side_lo.append(bm_body.verts.new(to_world(lx + no.x * 0.0012 * S, -half_t + 0.0022 * S, lz + no.z * 0.0012 * S)))
        side_hi.append(bm_body.verts.new(to_world(lx + no.x * 0.0012 * S, +half_t - 0.0022 * S, lz + no.z * 0.0012 * S)))

    for i in range(n_c):
        j = (i + 1) % n_c
        bi, bj = back_bm_verts[perim_indices[i]], back_bm_verts[perim_indices[j]]
        ti, tj = top_bm_verts[perim_indices[i]], top_bm_verts[perim_indices[j]]
        try:
            bm_body.faces.new([bi, bj, side_lo[j], side_lo[i]])
            bm_body.faces.new([side_lo[i], side_lo[j], side_hi[j], side_hi[i]])
            bm_body.faces.new([side_hi[i], side_hi[j], ti, tj] if False else [side_hi[i], side_hi[j], tj, ti])
        except ValueError:
            pass

    make_obj_from_bm("GuitarBody", bm_body, mat_ebony_gloss, sharp_deg=38.0, uv_scale=1.8)

    # Multi-Ply Vintage Cream / Ebony / Cream Top & Back Body Binding (iconic Les Paul Custom 5-ply edge!)
    bm_bind = bmesh.new()
    bm_pin = bmesh.new()
    world_out_norms = [(rot_m3 @ Vector((no.x, 0.0, no.z))).normalized() for no in perim_out_normals]
    world_face_norms = [e_face] * n_c

    # Outer cream top binding ribbon + inner pinstripe + crisp delicate inner cream purfling line
    pts_top_outer = [to_world(contour[i][0] + perim_out_normals[i].x * 0.0012 * S, half_t - 0.0005 * S, contour[i][1] + perim_out_normals[i].z * 0.0012 * S) for i in range(n_c)]
    pts_top_pin = [to_world(contour[i][0] - perim_out_normals[i].x * 0.0014 * S, arch_top_y(contour[i][0] - perim_out_normals[i].x * 0.0014 * S, contour[i][1] - perim_out_normals[i].z * 0.0014 * S) + 0.0003 * S, contour[i][1] - perim_out_normals[i].z * 0.0014 * S) for i in range(n_c)]
    pts_top_inner = [to_world(contour[i][0] - perim_out_normals[i].x * 0.0030 * S, arch_top_y(contour[i][0] - perim_out_normals[i].x * 0.0030 * S, contour[i][1] - perim_out_normals[i].z * 0.0030 * S) + 0.0003 * S, contour[i][1] - perim_out_normals[i].z * 0.0030 * S) for i in range(n_c)]

    _bm_add_ribbon_loop(bm_bind, pts_top_outer, world_out_norms, world_face_norms, 0.0014 * S, 0.0022 * S)
    _bm_add_ribbon_loop(bm_pin, pts_top_pin, world_out_norms, world_face_norms, 0.0007 * S, 0.0008 * S)
    _bm_add_ribbon_loop(bm_bind, pts_top_inner, world_out_norms, world_face_norms, 0.0007 * S, 0.0007 * S)

    # Multi-ply back body binding (exclusive hallmark of Les Paul Custom!)
    pts_bot_outer = [to_world(contour[i][0] + perim_out_normals[i].x * 0.0012 * S, -half_t + 0.0005 * S, contour[i][1] + perim_out_normals[i].z * 0.0012 * S) for i in range(n_c)]
    pts_bot_inner = [to_world(contour[i][0] - perim_out_normals[i].x * 0.0028 * S, -half_t - 0.0003 * S, contour[i][1] - perim_out_normals[i].z * 0.0028 * S) for i in range(n_c)]
    _bm_add_ribbon_loop(bm_bind, pts_bot_outer, world_out_norms, world_face_norms, 0.0014 * S, 0.0020 * S)
    _bm_add_ribbon_loop(bm_bind, pts_bot_inner, world_out_norms, world_face_norms, 0.0007 * S, 0.0007 * S)

    # ============================================================
    # 2. ACOUSTIC SCALE GEOMETRY, SET NECK, 12"-RADIUS EBONY FRETBOARD, 22 CROWNED FRETS & MOP INLAYS
    # ============================================================
    # Authentic Gibson 24.75" (628.65mm) acoustic scale: Bridge at z_bridge, Nut at z_nut
    z_bridge = 0.165 * S
    scale_len = 0.62865 * S
    z_nut = z_bridge + scale_len          # 0.79365 * S
    z_fb_end = 0.333 * S                  # Cleanly terminates past 22nd fret (0.3414*S) right by neck pickup!
    fb_radius = 0.3048 * S                # Authentic 12" Les Paul fingerboard radius

    def fb_half_w(z_val):
        u = max(0.0, min(1.0, (z_val - z_fb_end) / max(1e-5, z_nut - z_fb_end)))
        return (0.0284 * (1.0 - u) + 0.0216 * u) * S

    def fb_crown_y(lx, lz):
        """Top ebony fretboard surface height at (lx, lz) including slight Gibson neck pitch & 12-inch radius."""
        u = max(0.0, min(1.0, (lz - z_fb_end) / max(1e-5, z_nut - z_fb_end)))
        y_center = (0.0478 * (1.0 - u) + 0.0454 * u) * S
        return y_center - (lx * lx) / (2.0 * fb_radius)

    def fb_base_y(lz):
        u = max(0.0, min(1.0, (lz - z_fb_end) / max(1e-5, z_nut - z_fb_end)))
        return (0.0402 * (1.0 - u) + 0.0384 * u) * S

    # Smooth 12-Segment C-Profile Mahogany Set Neck + Sculpted Neck Heel + Headstock Volute
    bm_nk = bmesh.new()
    nk_stations = [
        # (z, half_w_scale, neck_depth, heel_drop)
        (0.355 * S, 1.00, 0.044 * S, 0.018 * S),  # Set-neck heel seated seamlessly inside body!
        (0.390 * S, 1.00, 0.038 * S, 0.012 * S),
        (0.422 * S, 1.00, 0.026 * S, 0.004 * S),  # Curved heel transition
        (0.455 * S, 1.00, 0.0215 * S, 0.0),
        (0.540 * S, 1.00, 0.0195 * S, 0.0),
        (0.640 * S, 1.00, 0.0182 * S, 0.0),
        (0.745 * S, 1.00, 0.0172 * S, 0.0),
        (z_nut - 0.010 * S, 1.00, 0.0182 * S, 0.0),  # Subtle authentic '68-'70s Custom volute swell
        (z_nut + 0.006 * S, 1.02, 0.0168 * S, 0.0),
    ]
    c_segs = 10
    nk_rings = []
    for zz, w_sc, dd, hdrop in nk_stations:
        hw = fb_half_w(min(z_nut, max(z_fb_end, zz))) * w_sc
        yb = fb_base_y(min(z_nut, max(z_fb_end, zz)))
        ring = []
        # Flat top gluing plane under fingerboard + smooth C-profile belly around back
        ring.append(bm_nk.verts.new(to_world(-hw, yb, zz)))
        ring.append(bm_nk.verts.new(to_world(+hw, yb, zz)))
        for k in range(1, c_segs):
            ang = math.pi * (k / c_segs)
            px = math.cos(ang) * hw
            py = yb - math.sin(ang) * (dd + hdrop)
            ring.append(bm_nk.verts.new(to_world(px, py, zz)))
        nk_rings.append(ring)

    ring_len = len(nk_rings[0])
    for i in range(len(nk_rings) - 1):
        for s in range(ring_len):
            sn = (s + 1) % ring_len
            bm_nk.faces.new([nk_rings[i][s], nk_rings[i][sn], nk_rings[i + 1][sn], nk_rings[i + 1][s]])
    bm_nk.faces.new(nk_rings[0][::-1])
    bm_nk.faces.new(nk_rings[-1])
    make_obj_from_bm("GuitarNeck", bm_nk, mat_mahogany_neck, sharp_deg=44.0, uv_scale=1.6)

    # 12"-Radius Bound Jet-Ebony Fingerboard (GuitarFingerboard — centered pivot for hotspot!)
    bm_fb = bmesh.new()
    fb_z_samples = [z_fb_end + (z_nut - z_fb_end) * (k / 14.0) for k in range(15)]
    fb_x_steps = 8
    fb_rings = []
    for zz in fb_z_samples:
        hw = fb_half_w(zz)
        yb = fb_base_y(zz)
        ring = [bm_fb.verts.new(to_world(-hw, yb, zz))]
        for k in range(fb_x_steps + 1):
            lx = -hw + (2.0 * hw) * (k / fb_x_steps)
            ring.append(bm_fb.verts.new(to_world(lx, fb_crown_y(lx, zz), zz)))
        ring.append(bm_fb.verts.new(to_world(+hw, yb, zz)))
        fb_rings.append(ring)

    fb_rlen = len(fb_rings[0])
    for i in range(len(fb_rings) - 1):
        for s in range(fb_rlen):
            sn = (s + 1) % fb_rlen
            bm_fb.faces.new([fb_rings[i][s], fb_rings[i][sn], fb_rings[i + 1][sn], fb_rings[i + 1][s]])
    bm_fb.faces.new(fb_rings[0][::-1])
    bm_fb.faces.new(fb_rings[-1])
    # Longitudinal ebony wood grain UVs along fingerboard length
    uv_fb = bm_fb.loops.layers.uv.verify()
    for f in bm_fb.faces:
        for l in f.loops:
            lv = rot_m3.inverted() @ (l.vert.co - base_off)
            l[uv_fb].uv = ((lv.x / (0.06 * S)) + 0.5, (lv.z - z_fb_end) / max(1e-5, z_nut - z_fb_end))
    fb_obj = make_obj_from_bm("GuitarFingerboard", bm_fb, mat_fretboard, sharp_deg=36.0, box_uv=False)
    _guitar_recenter_origin(fb_obj)

    # Crisp Square-Edged Flush Cream Fingerboard Edge Binding (left + right + 22nd-fret end cap!)
    for side in (-1, 1):
        fb_b_rings = []
        for zz in (z_fb_end, 0.50 * S, 0.65 * S, z_nut):
            hw = fb_half_w(zz)
            yb = fb_base_y(zz) + 0.0005 * S
            yt = fb_crown_y(side * hw, zz) + 0.0002 * S
            bw = 0.0015 * S
            fb_b_rings.append([
                bm_bind.verts.new(to_world(side * (hw - 0.0002 * S), yb, zz)),
                bm_bind.verts.new(to_world(side * (hw + bw), yb, zz)),
                bm_bind.verts.new(to_world(side * (hw + bw), yt, zz)),
                bm_bind.verts.new(to_world(side * (hw - 0.0002 * S), yt, zz)),
            ])
        for i in range(len(fb_b_rings) - 1):
            for s in range(4):
                sn = (s + 1) % 4
                bm_bind.faces.new([fb_b_rings[i][s], fb_b_rings[i][sn], fb_b_rings[i + 1][sn], fb_b_rings[i + 1][s]])
        bm_bind.faces.new(fb_b_rings[0][::-1])
        bm_bind.faces.new(fb_b_rings[-1])
    # 22nd-fret end binding strip
    hw_end = fb_half_w(z_fb_end) + 0.0014 * S
    _bm_add_tube(
        bm_bind,
        [to_world(-hw_end + (2.0 * hw_end) * (k / 6.0), fb_crown_y(-hw_end + (2.0 * hw_end) * (k / 6.0), z_fb_end) - 0.0014 * S, z_fb_end - 0.0007 * S) for k in range(7)],
        [0.0013 * S] * 7, sides=6, cap_ends=True
    )

    # Carved Vintage Bone Nut with 6 Subtle String Slots (at exact z_nut!)
    bm_nut = bmesh.new()
    hw_nut = fb_half_w(z_nut) + 0.0006 * S
    nut_xs_slots = [-0.0175 * S, -0.0105 * S, -0.0035 * S, +0.0035 * S, +0.0105 * S, +0.0175 * S]
    nut_x_samples = sorted(set(
        [-hw_nut, -hw_nut * 0.92, hw_nut * 0.92, hw_nut]
        + [sx + off for sx in nut_xs_slots for off in (-0.0015 * S, 0.0, +0.0015 * S)]
    ))
    nut_z0, nut_z1 = z_nut - 0.0016 * S, z_nut + 0.0038 * S
    nut_rings = []
    for nx in nut_x_samples:
        slot_dip = 0.0
        for sx in nut_xs_slots:
            if abs(nx - sx) < 0.0005 * S:
                slot_dip = 0.0012 * S
        y_b = fb_base_y(z_nut) + 0.003 * S
        y_t_front = fb_crown_y(nx, z_nut) + 0.0038 * S - slot_dip
        y_t_back = fb_crown_y(nx, z_nut) + 0.0026 * S - slot_dip
        nut_rings.append([
            bm_nut.verts.new(to_world(nx, y_b, nut_z0)),
            bm_nut.verts.new(to_world(nx, y_t_front, nut_z0)),
            bm_nut.verts.new(to_world(nx, y_t_back, nut_z1)),
            bm_nut.verts.new(to_world(nx, y_b, nut_z1)),
        ])
    for i in range(len(nut_rings) - 1):
        for s in range(4):
            sn = (s + 1) % 4
            bm_nut.faces.new([nut_rings[i][s], nut_rings[i][sn], nut_rings[i + 1][sn], nut_rings[i + 1][s]])
    bm_nut.faces.new(nut_rings[0][::-1])
    bm_nut.faces.new(nut_rings[-1])
    make_obj_from_bm("GuitarNut", bm_nut, mat_bone, sharp_deg=35.0)

    # 22 Smoothly Crowned Radiused Nickel-Silver Fret Wires at Exact Acoustic Logarithmic Positions
    bm_frets = bmesh.new()
    fret_zs = [z_nut]
    fret_prof_local = [
        (-0.00125 * S, 0.0000 * S),
        (-0.00110 * S, 0.00085 * S),
        ( 0.00000 * S, 0.00145 * S),
        (+0.00110 * S, 0.00085 * S),
        (+0.00125 * S, 0.0000 * S),
    ]
    for f_num in range(1, 23):
        zf = z_nut - scale_len * (1.0 - (2.0 ** (-f_num / 12.0)))
        fret_zs.append(zf)
        hw = fb_half_w(zf) * 0.965
        f_rings = []
        for k in range(7):
            u = k / 6.0
            lx = -hw + 2.0 * hw * u
            end_taper = 0.45 if (k == 0 or k == 6) else 1.0
            yc = fb_crown_y(lx, zf) - 0.00015 * S
            f_rings.append([
                bm_frets.verts.new(to_world(lx, yc + py * end_taper, zf + pz))
                for pz, py in fret_prof_local
            ])
        for i in range(len(f_rings) - 1):
            for s in range(5):
                sn = (s + 1) % 5
                bm_frets.faces.new([f_rings[i][s], f_rings[i][sn], f_rings[i + 1][sn], f_rings[i + 1][s]])
        bm_frets.faces.new(f_rings[0][::-1])
        bm_frets.faces.new(f_rings[-1])
    make_obj_from_bm("GuitarFrets", bm_frets, mat_chrome, sharp_deg=42.0)

    # 10 Iridescent Mother-of-Pearl Rectangular Block Inlays (frets 1, 3, 5, 7, 9, 12, 15, 17, 19, 21)
    # Built as proper closed thin 3D curved solids following the 12" fretboard radius so normals are 100% outward!
    bm_inlays = bmesh.new()
    uv_inlay = bm_inlays.loops.layers.uv.verify()

    def add_pearl_quad_solid(verts_bot, verts_top, uv_off=(0.0, 0.0), uv_span=(0.35, 0.25)):
        n = len(verts_bot)
        f_bot = bm_inlays.faces.new(verts_bot[::-1])
        f_top = bm_inlays.faces.new(verts_top)
        side_fs = []
        for i in range(n):
            j = (i + 1) % n
            side_fs.append(bm_inlays.faces.new([verts_bot[i], verts_bot[j], verts_top[j], verts_top[i]]))
        for f in [f_top, f_bot] + side_fs:
            for idx_l, l in enumerate(f.loops):
                ang_u = (idx_l % max(1, n)) / max(1, n)
                l[uv_inlay].uv = (
                    (uv_off[0] + math.cos(ang_u * 2.0 * math.pi) * 0.5 * uv_span[0] + 0.5) % 1.0,
                    (uv_off[1] + math.sin(ang_u * 2.0 * math.pi) * 0.5 * uv_span[1] + 0.5) % 1.0,
                )

    for idx_i, inl_f in enumerate((1, 3, 5, 7, 9, 12, 15, 17, 19, 21)):
        z_mid = 0.5 * (fret_zs[inl_f - 1] + fret_zs[inl_f])
        dz_slot = abs(fret_zs[inl_f - 1] - fret_zs[inl_f])
        # Black position markers in the bass-side binding; paired dots at the octave.
        for offset in ((-0.005, 0.005) if inl_f == 12 else (0,)):
            z = z_mid + offset * S
            x = -fb_half_w(z)
            y = fb_crown_y(x, z) - 0.0026 * S
            make_strut_cylinder("GuitarPositionMarker", to_world(x + 0.001, y, z), to_world(x - 0.001, y, z),
                                0.0023, 0.0023, mat_rubber, sides=9)
        ih = min(0.0112 * S, dz_slot * 0.36)
        iw = fb_half_w(z_mid) * 0.65
        # 5-column curved strip so the pearl block hugs the 12" ebony fretboard radius cleanly!
        cols = 4
        y_sink = -0.0005 * S
        y_proud = +0.00045 * S
        top_lo = [bm_inlays.verts.new(to_world(-iw + 2.0 * iw * (c / cols), fb_crown_y(-iw + 2.0 * iw * (c / cols), z_mid - ih) + y_proud, z_mid - ih)) for c in range(cols + 1)]
        top_hi = [bm_inlays.verts.new(to_world(-iw + 2.0 * iw * (c / cols), fb_crown_y(-iw + 2.0 * iw * (c / cols), z_mid + ih) + y_proud, z_mid + ih)) for c in range(cols + 1)]
        bot_lo = [bm_inlays.verts.new(to_world(-iw + 2.0 * iw * (c / cols), fb_crown_y(-iw + 2.0 * iw * (c / cols), z_mid - ih) + y_sink, z_mid - ih)) for c in range(cols + 1)]
        bot_hi = [bm_inlays.verts.new(to_world(-iw + 2.0 * iw * (c / cols), fb_crown_y(-iw + 2.0 * iw * (c / cols), z_mid + ih) + y_sink, z_mid + ih)) for c in range(cols + 1)]
        uo = (idx_i * 0.19) % 0.65
        vo = (idx_i * 0.27) % 0.65
        for c in range(cols):
            ft = bm_inlays.faces.new([top_lo[c], top_lo[c + 1], top_hi[c + 1], top_hi[c]])
            fb_f = bm_inlays.faces.new([bot_hi[c], bot_hi[c + 1], bot_lo[c + 1], bot_lo[c]])
            bm_inlays.faces.new([bot_lo[c], bot_lo[c + 1], top_lo[c + 1], top_lo[c]])
            bm_inlays.faces.new([top_hi[c], top_hi[c + 1], bot_hi[c + 1], bot_hi[c]])
            for face_uv in (ft, fb_f):
                for l_i, lp in enumerate(face_uv.loops):
                    u_loc = (c + (1 if l_i in (1, 2) else 0)) / cols
                    v_loc = 1.0 if l_i in (2, 3) else 0.0
                    lp[uv_inlay].uv = (uo + u_loc * 0.34, vo + v_loc * 0.24)
        bm_inlays.faces.new([bot_hi[0], bot_lo[0], top_lo[0], top_hi[0]])
        bm_inlays.faces.new([bot_lo[cols], bot_hi[cols], top_hi[cols], top_lo[cols]])

    # ============================================================
    # 3. ICONIC ANGLED OPEN-BOOK HEADSTOCK, MULTI-PLY BINDING, 5-PIECE SPLIT-DIAMOND & 6 GOLD GROVER TUNERS
    # ============================================================
    hs_ang = math.radians(-14.5)  # Iconic Gibson angled headstock pitch!
    hs_origin = to_world(0.0, fb_base_y(z_nut) + 0.002 * S, z_nut + 0.003 * S)
    hs_rot = rot_m @ Matrix.Rotation(hs_ang, 4, "X")
    hs_rot3 = hs_rot.to_3x3()

    def hs_world(hx, hy, hz):
        return hs_origin + (hs_rot @ Vector((hx, -hy, hz)))

    hs_right = (hs_rot3 @ Vector((1.0, 0.0, 0.0))).normalized()
    hs_face = (hs_rot3 @ Vector((0.0, -1.0, 0.0))).normalized()
    hs_up = (hs_rot3 @ Vector((0.0, 0.0, 1.0))).normalized()
    hs_face_m3 = Matrix((
        (hs_right.x, hs_up.x, hs_face.x),
        (hs_right.y, hs_up.y, hs_face.y),
        (hs_right.z, hs_up.z, hs_face.z),
    ))
    hs_side_pos_m3 = Matrix((
        (hs_up.x, hs_face.x, hs_right.x),
        (hs_up.y, hs_face.y, hs_right.y),
        (hs_up.z, hs_face.z, hs_right.z),
    ))
    hs_side_neg_m3 = Matrix((
        (hs_up.x, -hs_face.x, -hs_right.x),
        (hs_up.y, -hs_face.y, -hs_right.y),
        (hs_up.z, -hs_face.z, -hs_right.z),
    ))

    # Authentic symmetrical Gibson "Open-Book" (mustache crown) headstock contour — graceful widened Custom proportions!
    hs_raw = [
        (-0.0225, 0.000),
        ( 0.0225, 0.000),
        ( 0.0345, 0.032),
        ( 0.0400, 0.090),
        ( 0.0455, 0.150),
        ( 0.0420, 0.178),   # Right open-book ear peak
        ( 0.0255, 0.179),
        ( 0.0115, 0.170),
        ( 0.0000, 0.163),   # Center open-book dip!
        (-0.0115, 0.170),
        (-0.0255, 0.179),
        (-0.0420, 0.178),   # Left open-book ear peak
        (-0.0455, 0.150),
        (-0.0400, 0.090),
        (-0.0345, 0.032),
    ]
    hs_sm = catmull_rom_chain([Vector((px * S, 0.0, pz * S)) for px, pz in hs_raw], subdiv=3, closed=True)
    hs_poly = [(p.x, p.z) for p in hs_sm]
    n_hs = len(hs_poly)

    # CDT-triangulated flat headstock faces so the concave open-book top crown has ZERO fan glitches!
    hs_cdt_v = [Vector((x, z)) for x, z in hs_poly]
    hs_cdt_e = [(i, (i + 1) % n_hs) for i in range(n_hs)]
    hs_ov, _, hs_of, _, _, _ = delaunay_2d_cdt(hs_cdt_v, hs_cdt_e, [], 3, 1e-5)
    hs_poly_np = np.array(hs_poly, dtype=np.float64)
    hs_valid_f = [
        f for f in hs_of
        if len(f) >= 3 and _poly_signed_dist_2d(sum(hs_ov[i].x for i in f) / len(f), sum(hs_ov[i].y for i in f) / len(f), hs_poly_np) > 0.0
    ]
    hs_perim_idx = [
        min(range(len(hs_ov)), key=lambda i: (hs_ov[i].x - x) ** 2 + (hs_ov[i].y - z) ** 2)
        for x, z in hs_poly
    ]

    bm_hs = bmesh.new()
    hs_t_back = -0.0145 * S
    hs_t_front = +0.0032 * S
    vh_b = [bm_hs.verts.new(hs_world(v.x, hs_t_back, v.y)) for v in hs_ov]
    vh_f = [bm_hs.verts.new(hs_world(v.x, hs_t_front, v.y)) for v in hs_ov]
    for f in hs_valid_f:
        bm_hs.faces.new([vh_f[i] for i in f])
        bm_hs.faces.new([vh_b[i] for i in reversed(f)])
    for i in range(n_hs):
        j = (i + 1) % n_hs
        bi, bj = vh_b[hs_perim_idx[i]], vh_b[hs_perim_idx[j]]
        fi, fj = vh_f[hs_perim_idx[i]], vh_f[hs_perim_idx[j]]
        bm_hs.faces.new([bi, bj, fj, fi])
    make_obj_from_bm("GuitarHeadstock", bm_hs, mat_ebony_gloss, sharp_deg=34.0, uv_scale=2.2)

    # Multi-Ply Cream-Black-Cream Headstock Perimeter Binding (Les Paul Custom iconic frame!)
    hs_out_norms = []
    for i in range(n_hs):
        p_prev = Vector((hs_poly[(i - 1) % n_hs][0], 0.0, hs_poly[(i - 1) % n_hs][1]))
        p_curr = Vector((hs_poly[i][0], 0.0, hs_poly[i][1]))
        p_next = Vector((hs_poly[(i + 1) % n_hs][0], 0.0, hs_poly[(i + 1) % n_hs][1]))
        t1 = (p_curr - p_prev).normalized()
        t2 = (p_next - p_curr).normalized()
        no = (Vector((t1.z, 0.0, -t1.x)) + Vector((t2.z, 0.0, -t2.x)))
        no = no.normalized() if no.length > 1e-7 else Vector((t1.z, 0.0, -t1.x))
        hs_out_norms.append(no)
    hs_world_out = [(hs_rot3 @ Vector((no.x, 0.0, no.z))).normalized() for no in hs_out_norms]
    pts_hs_bind_out = [hs_world(hs_poly[i][0] + hs_out_norms[i].x * 0.0008 * S, hs_t_front - 0.0003 * S, hs_poly[i][1] + hs_out_norms[i].z * 0.0008 * S) for i in range(n_hs)]
    pts_hs_bind_in = [hs_world(hs_poly[i][0] - hs_out_norms[i].x * 0.0020 * S, hs_t_front + 0.0002 * S, hs_poly[i][1] - hs_out_norms[i].z * 0.0020 * S) for i in range(n_hs)]
    _bm_add_ribbon_loop(bm_bind, pts_hs_bind_out, hs_world_out, [hs_face] * n_hs, 0.0010 * S, 0.0015 * S)
    _bm_add_ribbon_loop(bm_bind, pts_hs_bind_in, hs_world_out, [hs_face] * n_hs, 0.0005 * S, 0.0005 * S)

    # 2-Ply Bell-Shaped Truss-Rod Cover right above the nut (black face + crisp cream beveled edge!)
    bm_pg = bmesh.new()
    trc_raw = [
        (-0.0110, 0.007), ( 0.0110, 0.007),
        ( 0.0128, 0.018), ( 0.0085, 0.031),
        ( 0.0055, 0.044), ( 0.0000, 0.049),
        (-0.0055, 0.044), (-0.0085, 0.031),
        (-0.0128, 0.018),
    ]
    trc_sm = [(p.x, p.z) for p in catmull_rom_chain([Vector((x * S, 0.0, z * S)) for x, z in trc_raw], subdiv=2, closed=True)]
    v_trc_b = [bm_bind.verts.new(hs_world(px * 1.07, hs_t_front - 0.0002 * S, pz)) for px, pz in trc_sm]
    v_trc_m = [bm_bind.verts.new(hs_world(px * 1.04, hs_t_front + 0.0012 * S, pz)) for px, pz in trc_sm]
    bm_bind.faces.new(v_trc_b[::-1])
    bm_bind.faces.new(v_trc_m)
    for i in range(len(trc_sm)):
        j = (i + 1) % len(trc_sm)
        bm_bind.faces.new([v_trc_b[i], v_trc_b[j], v_trc_m[j], v_trc_m[i]])
    v_trc_f0 = [bm_pg.verts.new(hs_world(px * 0.94, hs_t_front + 0.0011 * S, pz)) for px, pz in trc_sm]
    v_trc_f1 = [bm_pg.verts.new(hs_world(px * 0.90, hs_t_front + 0.0022 * S, pz)) for px, pz in trc_sm]
    bm_pg.faces.new(v_trc_f0[::-1])
    bm_pg.faces.new(v_trc_f1)
    for i in range(len(trc_sm)):
        j = (i + 1) % len(trc_sm)
        bm_pg.faces.new([v_trc_f0[i], v_trc_f0[j], v_trc_f1[j], v_trc_f1[i]])

    # Iconic 5-Piece Split-Diamond Mother-of-Pearl Headstock Inlay + Pearl Crest Bar (proper closed 3D solids!)
    def add_hs_pearl_poly(pts_2d, uv_off):
        vb = [bm_inlays.verts.new(hs_world(px * S, hs_t_front - 0.0003 * S, pz * S)) for px, pz in pts_2d]
        vt = [bm_inlays.verts.new(hs_world(px * S, hs_t_front + 0.0008 * S, pz * S)) for px, pz in pts_2d]
        add_pearl_quad_solid(vb, vt, uv_off=uv_off, uv_span=(0.28, 0.28))

    # 1) Central tall diamond
    zc_d = 0.098
    add_hs_pearl_poly([(0.0, zc_d - 0.025), (0.0085, zc_d), (0.0, zc_d + 0.025), (-0.0085, zc_d)], (0.15, 0.20))
    # 2) Four Art Deco split-diamond chevron wings (upper-left, upper-right, lower-left, lower-right)
    for sx in (-1.0, 1.0):
        # Upper chevron wing
        add_hs_pearl_poly([
            (sx * 0.0038, zc_d + 0.026),
            (sx * 0.0155, zc_d + 0.004),
            (sx * 0.0115, zc_d + 0.002),
            (sx * 0.0028, zc_d + 0.018),
        ] if sx > 0 else [
            (sx * 0.0028, zc_d + 0.018),
            (sx * 0.0115, zc_d + 0.002),
            (sx * 0.0155, zc_d + 0.004),
            (sx * 0.0038, zc_d + 0.026),
        ], (0.45, 0.35))
        # Lower chevron wing
        add_hs_pearl_poly([
            (sx * 0.0028, zc_d - 0.018),
            (sx * 0.0115, zc_d - 0.002),
            (sx * 0.0155, zc_d - 0.004),
            (sx * 0.0038, zc_d - 0.026),
        ] if sx > 0 else [
            (sx * 0.0038, zc_d - 0.026),
            (sx * 0.0155, zc_d - 0.004),
            (sx * 0.0115, zc_d - 0.002),
            (sx * 0.0028, zc_d - 0.018),
        ], (0.65, 0.55))
    # Sleek tapered MOP headstock script crest emblem (classic slanted Gibson-inspired pearl flourish!)
    add_hs_pearl_poly([
        (-0.0158, 0.1415), (-0.0050, 0.1440), (0.0055, 0.1470), (0.0160, 0.1502),
        (0.0150, 0.1538), (0.0045, 0.1508), (-0.0060, 0.1480), (-0.0168, 0.1452),
    ], (0.25, 0.72))
    # Delicate gold-pearl diamond accent dot above script flourish
    add_hs_pearl_poly([
        (-0.0022, 0.1545), (0.0000, 0.1566), (0.0022, 0.1545), (0.0000, 0.1524),
    ], (0.55, 0.78))
    make_obj_from_bm("GuitarInlays", bm_inlays, mat_pearl, sharp_deg=42.0, box_uv=False)

    # ============================================================
    # 4. MASTER-DETAILED GOLD HARDWARE, PICKUPS, PICKGUARD, BRIDGE, TAILPIECE, KNOBS & TUNERS
    # ============================================================
    bm_gold = bmesh.new()
    bm_leads = bmesh.new()

    # Tiny truss rod cover gold screws
    for sz_s in (0.012, 0.043):
        _bm_add_lathe(
            bm_gold, [(0.0, 0.0), (0.0016 * S, 0.0), (0.0015 * S, 0.0008 * S), (0.0, 0.0010 * S)],
            hs_world(0.0, hs_t_front + 0.0020 * S, sz_s * S), hs_face_m3, segments=8
        )

    # 6 Detailed Gold Grover / Kidney-Tulip Tuning Machines (3 left + 3 right, wide symmetrical spacing!)
    tuner_zs = (0.052, 0.095, 0.138)
    for side in (-1, 1):
        side_m3 = hs_side_pos_m3 if side > 0 else hs_side_neg_m3
        for ti, tz in enumerate(tuner_zs):
            tx = side * (0.0252 + ti * 0.0024) * S
            # Front hexagonal threaded gold bushing & washer
            _bm_add_lathe(
                bm_gold,
                [
                    (0.0034 * S, 0.0), (0.0072 * S, 0.0), (0.0072 * S, 0.0014 * S),
                    (0.0058 * S, 0.0016 * S), (0.0058 * S, 0.0038 * S), (0.0034 * S, 0.0038 * S),
                ],
                hs_world(tx, hs_t_front, tz * S), hs_face_m3, segments=6
            )
            # Slotted capstan tuning post with flared top collar
            _bm_add_lathe(
                bm_gold,
                [
                    (0.0, -0.008 * S), (0.0033 * S, -0.008 * S), (0.0030 * S, 0.006 * S),
                    (0.0025 * S, 0.011 * S), (0.0033 * S, 0.0145 * S), (0.0028 * S, 0.0165 * S), (0.0, 0.0168 * S),
                ],
                hs_world(tx, hs_t_front, tz * S), hs_face_m3, segments=12
            )
            # Wound metallic string coils wrapped tightly around the tuning post!
            for coil_k in range(3):
                yc_w = hs_t_front + (0.0065 + coil_k * 0.0016) * S
                _bm_add_lathe(
                    bm_leads,
                    [
                        (0.0028 * S, 0.0), (0.0039 * S, 0.0004 * S),
                        (0.0039 * S, 0.0011 * S), (0.0028 * S, 0.0015 * S),
                    ],
                    hs_world(tx, yc_w, tz * S), hs_face_m3, segments=10
                )
            # Rear die-cast gold Grover gear housing on back of headstock
            _bm_add_lathe(
                bm_gold,
                [
                    (0.0, 0.0), (0.0084 * S, 0.0), (0.0090 * S, -0.003 * S),
                    (0.0080 * S, -0.0095 * S), (0.0046 * S, -0.0115 * S), (0.0, -0.0115 * S),
                ],
                hs_world(tx, hs_t_back, tz * S), hs_face_m3, segments=14, scale_xy=(0.86, 1.12)
            )
            # Outer tuning shaft anchored flush into headstock edge + smooth 20-seg sculpted Grover kidney button!
            edge_x = side * (0.0365 + ti * 0.0032) * S
            _bm_add_lathe(
                bm_gold,
                [
                    (0.0, -0.006 * S), (0.0042 * S, -0.006 * S), (0.0044 * S, 0.0028 * S),
                    (0.0024 * S, 0.0035 * S), (0.0024 * S, 0.0130 * S), (0.0035 * S, 0.0142 * S),
                    # Sleek contoured Grover Rotomatic kidney-bean gold tuning button!
                    (0.0054 * S, 0.0160 * S), (0.0086 * S, 0.0195 * S), (0.0095 * S, 0.0238 * S),
                    (0.0084 * S, 0.0278 * S), (0.0056 * S, 0.0306 * S), (0.0, 0.0315 * S),
                ],
                hs_world(edge_x, hs_t_back - 0.0045 * S, tz * S), side_m3, segments=20, scale_xy=(1.18, 0.54)
            )

    # Dual Gold-Covered Humbucker Pickups (sloped black mounting rings + 4 corner screws + rounded gold covers + 6 raised slotted pole screws!)
    pu_specs = [
        ("Neck",   0.307 * S, 0.0068 * S, 0.0110 * S, +0.0085 * S),  # Neck pickup: lower ring, pole screws on neck (+Z) coil
        ("Bridge", 0.207 * S, 0.0096 * S, 0.0128 * S, -0.0085 * S),  # Bridge pickup: taller sloped ring, pole screws on bridge (-Z) coil
    ]
    pole_xs = [-0.0245, -0.0147, -0.0049, +0.0049, +0.0147, +0.0245]
    for p_name, pz, ring_h, cov_h, pole_z_off in pu_specs:
        y_surf = arch_top_y(0.0, pz)
        y_ring_bot = y_surf - 0.0022 * S  # Embedded slightly into curved top so corners never float!
        y_ring_top = y_surf + ring_h
        # Sloped black beveled mounting ring
        _bm_add_rounded_rect_prism(
            bm_pg, lambda lx, ly, lz, pz_c=pz: to_world(lx, ly, pz_c + lz),
            0.0445 * S, 0.0225 * S, y_ring_bot, y_ring_top, 0.0042 * S, corner_segs=3, bevel_top=0.0014 * S
        )
        # 4 corner mounting screws + 2 pickup-height adjustment screws on ring
        for sx in (-0.039 * S, +0.039 * S):
            for sz in (-0.0175 * S, +0.0175 * S):
                _bm_add_lathe(
                    bm_gold, [(0.0, 0.0), (0.0018 * S, 0.0), (0.0016 * S, 0.0010 * S), (0.0, 0.0012 * S)],
                    to_world(sx, y_ring_top - 0.0002 * S, pz + sz), rot_face_m3, segments=8
                )
            _bm_add_lathe(
                bm_gold, [(0.0, 0.0), (0.0021 * S, 0.0), (0.0019 * S, 0.0012 * S), (0.0, 0.0015 * S)],
                to_world(sx * 1.02, y_ring_top, pz), rot_face_m3, segments=8
            )

        # Rounded-corner sculpted 24K gold humbucker cover + 6 individual raised pole-piece screws!
        # Keep GuitarPickup_Bridge as its own pivot-centered object for the 'pickups' museum hotspot!
        target_bm = bmesh.new() if p_name == "Bridge" else bm_gold
        y_cov_bot = y_ring_top - 0.003 * S
        y_cov_top = y_surf + cov_h
        _bm_add_rounded_rect_prism(
            target_bm, lambda lx, ly, lz, pz_c=pz: to_world(lx, ly, pz_c + lz),
            0.0352 * S, 0.0185 * S, y_cov_bot, y_cov_top, 0.0048 * S, corner_segs=4, bevel_top=0.0022 * S
        )
        # 6 raised slotted gold pole-piece screws on active coil (with crisp machined screw slot!)
        for px_r in pole_xs:
            _bm_add_lathe(
                target_bm,
                [
                    (0.0, 0.0), (0.0028 * S, 0.0), (0.0028 * S, 0.0012 * S),
                    (0.0022 * S, 0.0018 * S), (0.0, 0.0020 * S),
                ],
                to_world(px_r * S, y_cov_top - 0.0002 * S, pz + pole_z_off), rot_face_m3, segments=10
            )
            # Dark fine screw slot across each pole-piece head
            _bm_add_box_local(bm_pin, to_world, px_r * S, y_cov_top + 0.0018 * S, pz + pole_z_off, 0.0038 * S, 0.0005 * S, 0.0006 * S)
        if p_name == "Bridge":
            pu_b_obj = make_obj_from_bm("GuitarPickup_Bridge", target_bm, mat_gold, sharp_deg=36.0, uv_scale=3.0)
            _guitar_recenter_origin(pu_b_obj)

    # Iconic Multi-Ply Beveled Les Paul Pickguard (authentic pickup-ring bays + center tongue + angled gold L-bracket!)
    pg_raw = [
        # Start near neck pickup top corner -> hug cutaway contour gracefully -> end beside bridge pickup
        (0.0445, 0.334), (0.058, 0.336), (0.075, 0.326), (0.095, 0.304),
        (0.111, 0.272), (0.112, 0.236), (0.098, 0.200), (0.076, 0.180),
        (0.052, 0.178), (0.0455, 0.185),
        # Bridge pickup treble bay
        (0.0455, 0.229),
        # Classic Les Paul pickguard subtle center tongue tucked neatly between Bridge & Neck pickup rings!
        (0.0385, 0.232), (0.0385, 0.282),
        # Neck pickup treble bay
        (0.0455, 0.285), (0.0455, 0.328),
    ]
    pg_sm = [(p.x, p.z) for p in catmull_rom_chain([Vector((x * S, 0.0, z * S)) for x, z in pg_raw], subdiv=2, closed=True)]
    n_pg = len(pg_sm)
    # Pickguard sits elevated on its gold bracket cleanly parallel to the pickup rings!
    y_pg_base = arch_top_y(0.055 * S, 0.255 * S) + 0.0076 * S
    pg_cdt_v = [Vector((x, z)) for x, z in pg_sm]
    pg_cdt_e = [(i, (i + 1) % n_pg) for i in range(n_pg)]
    pg_ov, _, pg_of, _, _, _ = delaunay_2d_cdt(pg_cdt_v, pg_cdt_e, [], 3, 1e-5)
    pg_poly_np = np.array(pg_sm, dtype=np.float64)
    pg_valid_f = [
        f for f in pg_of
        if len(f) >= 3 and _poly_signed_dist_2d(sum(pg_ov[i].x for i in f) / len(f), sum(pg_ov[i].y for i in f) / len(f), pg_poly_np) > 0.0
    ]
    pg_perim_idx = [
        min(range(len(pg_ov)), key=lambda i: (pg_ov[i].x - x) ** 2 + (pg_ov[i].y - z) ** 2)
        for x, z in pg_sm
    ]
    # Black top & bottom layers of pickguard
    vpg_b = [bm_pg.verts.new(to_world(v.x, y_pg_base, v.y)) for v in pg_ov]
    vpg_t = [bm_pg.verts.new(to_world(v.x, y_pg_base + 0.0028 * S, v.y)) for v in pg_ov]
    for f in pg_valid_f:
        bm_pg.faces.new([vpg_t[i] for i in f])
        bm_pg.faces.new([vpg_b[i] for i in reversed(f)])
    for i in range(n_pg):
        j = (i + 1) % n_pg
        bm_pg.faces.new([vpg_b[pg_perim_idx[i]], vpg_b[pg_perim_idx[j]], vpg_t[pg_perim_idx[j]], vpg_t[pg_perim_idx[i]]])
    # Crisp Cream-White Beveled Edge Reveal around Pickguard (Les Paul Custom 5-ply guard!)
    pg_out_norms = []
    for i in range(n_pg):
        p0 = Vector((pg_sm[(i - 1) % n_pg][0], 0.0, pg_sm[(i - 1) % n_pg][1]))
        p1 = Vector((pg_sm[i][0], 0.0, pg_sm[i][1]))
        p2 = Vector((pg_sm[(i + 1) % n_pg][0], 0.0, pg_sm[(i + 1) % n_pg][1]))
        t1, t2 = (p1 - p0).normalized(), (p2 - p1).normalized()
        no = (Vector((t1.z, 0.0, -t1.x)) + Vector((t2.z, 0.0, -t2.x)))
        no = no.normalized() if no.length > 1e-7 else Vector((t1.z, 0.0, -t1.x))
        pg_out_norms.append(no)
    _bm_add_ribbon_loop(
        bm_bind,
        [to_world(pg_sm[i][0] + pg_out_norms[i].x * 0.0005 * S, y_pg_base + 0.0014 * S, pg_sm[i][1] + pg_out_norms[i].z * 0.0005 * S) for i in range(n_pg)],
        [(rot_m3 @ Vector((no.x, 0.0, no.z))).normalized() for no in pg_out_norms],
        [e_face] * n_pg, 0.0009 * S, 0.0010 * S
    )
    # Pickguard neck-corner screw + clearly visible angled gold L-bracket to treble rim!
    _bm_add_lathe(
        bm_gold, [(0.0, 0.0), (0.0020 * S, 0.0), (0.0018 * S, 0.0012 * S), (0.0, 0.0014 * S)],
        to_world(0.056 * S, y_pg_base + 0.0026 * S, 0.326 * S), rot_face_m3, segments=8
    )
    p_brk_top = to_world(0.106 * S, y_pg_base + 0.0008 * S, 0.248 * S)
    p_brk_elbow = to_world(0.121 * S, y_pg_base - 0.0032 * S, 0.248 * S)
    p_brk_rim = to_world(0.118 * S, half_t - 0.0085 * S, 0.248 * S)
    _bm_add_tube(bm_gold, [p_brk_top, p_brk_elbow, p_brk_rim], [0.0022 * S] * 3, sides=6, cap_ends=True)
    _bm_add_lathe(
        bm_gold, [(0.0, 0.0), (0.0028 * S, 0.0), (0.0026 * S, 0.0018 * S), (0.0, 0.0020 * S)],
        to_world(0.106 * S, y_pg_base + 0.0026 * S, 0.248 * S), rot_face_m3, segments=8
    )

    # Rear Recessed Black Control Cavity & Toggle Switch Cover Plates + Tiny Gold Screws!
    y_back_plate = -half_t - 0.0020 * S
    ctrl_plate = [
        (0.036, 0.068), (0.098, 0.064), (0.126, 0.110),
        (0.116, 0.168), (0.066, 0.180), (0.034, 0.138),
    ]
    v_cp0 = [bm_pg.verts.new(to_world(px * S, y_back_plate + 0.0015 * S, pz * S)) for px, pz in ctrl_plate]
    v_cp1 = [bm_pg.verts.new(to_world(px * S, y_back_plate - 0.0010 * S, pz * S)) for px, pz in ctrl_plate]
    bm_pg.faces.new(v_cp0)
    bm_pg.faces.new(v_cp1[::-1])
    for i in range(len(ctrl_plate)):
        j = (i + 1) % len(ctrl_plate)
        bm_pg.faces.new([v_cp0[i], v_cp1[i], v_cp1[j], v_cp0[j]])
    rot_back_m3 = Matrix((
        (e_right.x, e_up.x, -e_face.x),
        (e_right.y, e_up.y, -e_face.y),
        (e_right.z, e_up.z, -e_face.z),
    ))
    for scx, scz in [(0.044, 0.076), (0.094, 0.074), (0.112, 0.160), (0.046, 0.144)]:
        _bm_add_lathe(
            bm_gold, [(0.0, 0.0), (0.0018 * S, 0.0), (0.0016 * S, 0.0009 * S), (0.0, 0.0011 * S)],
            to_world(scx * S, y_back_plate - 0.0010 * S, scz * S), rot_back_m3, segments=8
        )
    # Thin gilt bevel on the rear electronics cover, parallel to the routed edge.
    outline = [to_world(x*S, y_back_plate-.0011*S, z*S) for x, z in ctrl_plate]
    _bm_add_tube(bm_gold, outline, [.00085*S]*len(outline), sides=6, closed=True, cap_ends=False)
    # Circular rear toggle switch backplate + 3 perimeter screws
    _bm_add_lathe(
        bm_pg, [(0.0, 0.0), (0.024 * S, 0.0), (0.024 * S, 0.0018 * S), (0.0, 0.0018 * S)],
        to_world(-0.084 * S, -half_t - 0.0010 * S, 0.358 * S), rot_back_m3, segments=20
    )
    for k_s in range(3):
        a_s = k_s * (2.0 * math.pi / 3.0) + 0.4
        _bm_add_lathe(
            bm_gold, [(0.0, 0.0), (0.0016 * S, 0.0), (0.0015 * S, 0.0008 * S), (0.0, 0.0010 * S)],
            to_world((-0.084 + math.cos(a_s) * 0.019) * S, -half_t - 0.0028 * S, (0.358 + math.sin(a_s) * 0.019) * S),
            rot_back_m3, segments=8
        )

    make_obj_from_bm("GuitarPickguard", bm_pg, mat_pickguard, sharp_deg=34.0, uv_scale=2.0)
    make_obj_from_bm("GuitarBinding", bm_bind, mat_binding, sharp_deg=44.0, box_uv=False)

    # Detailed Gold Tune-o-Matic Bridge (GuitarBridge — pivot-centered for hotspot!) + 6 V-Notched Saddles + Thumbwheels
    bm_br = bmesh.new()
    y_br_surf = arch_top_y(0.0, z_bridge)
    y_br_bot = y_br_surf + 0.0068 * S
    y_br_top = y_br_surf + 0.0148 * S
    # Machined ABR-1 / Nashville bridge chassis
    _bm_add_rounded_rect_prism(
        bm_br, lambda lx, ly, lz: to_world(lx, ly, z_bridge + lz),
        0.043 * S, 0.0068 * S, y_br_bot, y_br_top, 0.0024 * S, corner_segs=3, bevel_top=0.0008 * S
    )
    # Twin threaded anchor posts + knurled height-adjustment thumbwheels seated cleanly on carved top
    for sx in (-0.0375 * S, +0.0375 * S):
        y_ps = arch_top_y(sx, z_bridge)
        _bm_add_lathe(
            bm_br,
            [
                (0.0, -0.002 * S), (0.0042 * S, -0.002 * S), (0.0042 * S, 0.0022 * S),
                (0.0024 * S, 0.0024 * S), (0.0024 * S, 0.0050 * S),
                # Knurled thumbwheel flange
                (0.0076 * S, 0.0052 * S), (0.0076 * S, 0.0076 * S),
                (0.0025 * S, 0.0078 * S), (0.0025 * S, 0.0156 * S), (0.0, 0.0158 * S),
            ],
            to_world(sx, y_ps, z_bridge), rot_face_m3, segments=14
        )
    # 6 Individual V-notched intonation saddles + front intonation adjustment screws
    string_specs = [
        # (x_bridge, x_nut, radius, color)
        (-0.0260, -0.0175, 0.0021, (0.86, 0.72, 0.44)),  # 0: E2 (thick wound bronze-gold)
        (-0.0156, -0.0105, 0.0018, (0.88, 0.76, 0.50)),  # 1: A2
        (-0.0052, -0.0035, 0.00155, (0.90, 0.82, 0.62)), # 2: D3
        (+0.0052, +0.0035, 0.00135, (0.91, 0.88, 0.82)), # 3: G3 (nickel-steel)
        (+0.0156, +0.0105, 0.00115, (0.93, 0.93, 0.95)), # 4: B3
        (+0.0260, +0.0175, 0.0010, (0.97, 0.97, 0.99)),  # 5: E4 (bright steel)
    ]
    y_str_bridge_center = 0.0556 * S
    y_str_nut_center = fb_crown_y(0.0, z_nut) + 0.0036 * S
    for si, (xb_u, _, _, _) in enumerate(string_specs):
        xb = xb_u * S
        r_drop = (xb * xb) / (2.0 * fb_radius)
        y_sad_peak = y_str_bridge_center - r_drop - 0.0005 * S
        # Triangular wedge intonation saddle
        hw_s = 0.0034 * S
        hz_s = 0.0036 * S
        p_s_base = [
            bm_br.verts.new(to_world(xb - hw_s, y_br_top - 0.001 * S, z_bridge - hz_s)),
            bm_br.verts.new(to_world(xb + hw_s, y_br_top - 0.001 * S, z_bridge - hz_s)),
            bm_br.verts.new(to_world(xb + hw_s, y_br_top - 0.001 * S, z_bridge + hz_s)),
            bm_br.verts.new(to_world(xb - hw_s, y_br_top - 0.001 * S, z_bridge + hz_s)),
        ]
        p_s_top = [
            bm_br.verts.new(to_world(xb - hw_s * 0.85, y_sad_peak, z_bridge - 0.0007 * S)),
            bm_br.verts.new(to_world(xb + hw_s * 0.85, y_sad_peak, z_bridge - 0.0007 * S)),
            bm_br.verts.new(to_world(xb + hw_s * 0.85, y_sad_peak, z_bridge + 0.0007 * S)),
            bm_br.verts.new(to_world(xb - hw_s * 0.85, y_sad_peak, z_bridge + 0.0007 * S)),
        ]
        bm_br.faces.new(p_s_top)
        for k in range(4):
            kn = (k + 1) % 4
            bm_br.faces.new([p_s_base[k], p_s_base[kn], p_s_top[kn], p_s_top[k]])
        # Miniature intonation screw head protruding from front wall of bridge
        rot_up_m3 = Matrix((
            (e_right.x, -e_face.x, e_up.x),
            (e_right.y, -e_face.y, e_up.y),
            (e_right.z, -e_face.z, e_up.z),
        ))
        _bm_add_lathe(
            bm_br, [(0.0, 0.0), (0.0018 * S, 0.0), (0.0018 * S, 0.0016 * S), (0.0, 0.0018 * S)],
            to_world(xb, y_br_top - 0.0032 * S, z_bridge + 0.0066 * S), rot_up_m3, segments=8
        )
    br_obj = make_obj_from_bm("GuitarBridge", bm_br, mat_gold, sharp_deg=35.0, uv_scale=3.0)
    _guitar_recenter_origin(br_obj)

    # Sculpted Gold Stopbar Tailpiece + Twin Oversized Slotted Mounting Studs
    z_tail = 0.118 * S
    y_tail_surf = arch_top_y(0.0, z_tail)
    # Contoured arched stopbar body (swept oval cross-section tapering gracefully at ends!)
    tail_xs = [-0.049, -0.045, -0.036, -0.018, 0.0, +0.018, +0.036, +0.045, +0.049]
    tail_rings = []
    for tx_u in tail_xs:
        tx = tx_u * S
        end_fac = max(0.45, 1.0 - max(0.0, (abs(tx_u) - 0.034) / 0.020) ** 2)
        rx_z = 0.0086 * S * (0.72 + 0.28 * end_fac)
        ry_h = 0.0068 * S * (0.68 + 0.32 * end_fac)
        yc_t = y_tail_surf + 0.0082 * S
        ring = []
        for s in range(12):
            a = 2.0 * math.pi * s / 12
            ring.append(bm_gold.verts.new(to_world(tx, yc_t + math.sin(a) * ry_h, z_tail + math.cos(a) * rx_z)))
        tail_rings.append(ring)
    for i in range(len(tail_rings) - 1):
        for s in range(12):
            sn = (s + 1) % 12
            bm_gold.faces.new([tail_rings[i][s], tail_rings[i][sn], tail_rings[i + 1][sn], tail_rings[i + 1][s]])
    bm_gold.faces.new(tail_rings[0][::-1])
    bm_gold.faces.new(tail_rings[-1])
    # Twin oversized slotted gold tailpiece anchor studs with flanged bushings + crisp screwdriver slots!
    for sx in (-0.041 * S, +0.041 * S):
        y_st = arch_top_y(sx, z_tail)
        _bm_add_lathe(
            bm_gold,
            [
                (0.0, -0.002 * S), (0.0076 * S, -0.002 * S), (0.0076 * S, 0.0022 * S),
                (0.0048 * S, 0.0025 * S), (0.0048 * S, 0.0130 * S),
                (0.0074 * S, 0.0135 * S), (0.0074 * S, 0.0168 * S), (0.0058 * S, 0.0176 * S), (0.0, 0.0176 * S),
            ],
            to_world(sx, y_st, z_tail), rot_face_m3, segments=14
        )
        _bm_add_box_local(bm_pin, to_world, sx, y_st + 0.0176 * S, z_tail, 0.0108 * S, 0.0008 * S, 0.0015 * S)
    make_obj_from_bm("GuitarBindingPin", bm_pin, mat_bind_pin, sharp_deg=44.0, box_uv=False)

    # 4 Authentic Sculpted Black-Gold Top-Hat Speed Knobs (with baked 0-10 gold dial + gold pointer washers!)
    bm_knobs = bmesh.new()
    knob_coords = [
        (0.064, 0.134),  # Neck Volume
        (0.112, 0.150),  # Bridge Volume
        (0.052, 0.082),  # Neck Tone
        (0.100, 0.098),  # Bridge Tone
    ]
    knob_profile = [
        (0.0000 * S, 0.0005 * S),
        (0.0132 * S, 0.0005 * S),  # Flared translucent dial skirt rim
        (0.0128 * S, 0.0032 * S),
        (0.0102 * S, 0.0050 * S),  # Step inward to knurled barrel
        (0.0094 * S, 0.0148 * S),  # Slightly tapered top-hat barrel
        (0.0086 * S, 0.0156 * S),  # Beveled top edge
        (0.0062 * S, 0.0154 * S),  # Recessed gold mirror insert
        (0.0000 * S, 0.0156 * S),
    ]
    for kx_u, kz_u in knob_coords:
        kx, kz = kx_u * S, kz_u * S
        yk = arch_top_y(kx, kz)
        n_loc = arch_normal_local(kx, kz)
        n_w = (rot_m3 @ Vector((n_loc.x, -n_loc.y, n_loc.z))).normalized()
        t_r = (e_up.cross(n_w)).normalized()
        t_u = (n_w.cross(t_r)).normalized()
        kn_m3 = Matrix((
            (t_r.x, t_u.x, n_w.x),
            (t_r.y, t_u.y, n_w.y),
            (t_r.z, t_u.z, n_w.z),
        ))
        p_kn = to_world(kx, yk - 0.0004 * S, kz)
        _bm_add_lathe(bm_knobs, knob_profile, p_kn, kn_m3, segments=24, polar_uv=True)
        # Knurled grip follows the taper of the four control barrels.
        for j in range(20):
            angle = math.tau*j/20
            radial = t_r*math.cos(angle) + t_u*math.sin(angle)
            ends = [p_kn+S*(radial*r+n_w*z) for r, z in ((.0102, .005), (.0094, .0146))]
            _bm_add_tube(bm_gold, ends, [.00038*S]*2, sides=4, cap_ends=False)
        # Miniature gold dial-pointer washer ("thumb bleeder") seated under each knob
        _bm_add_lathe(
            bm_gold, [(0.005 * S, 0.0), (0.0098 * S, 0.0), (0.0098 * S, 0.0010 * S), (0.005 * S, 0.0010 * S)],
            p_kn, kn_m3, segments=14
        )
        p_ptr0 = p_kn + t_u * (0.009 * S) + n_w * (0.0008 * S)
        p_ptr1 = p_kn + t_u * (0.0142 * S) + n_w * (0.0022 * S)
        _bm_add_tube(bm_gold, [p_ptr0, p_ptr1], [0.0014 * S, 0.0005 * S], sides=5, cap_ends=True)
    make_obj_from_bm("GuitarKnobSkirts", bm_knobs, mat_knob_dial, sharp_deg=38.0, box_uv=False)

    # 3-Way Rhythm / Treble Toggle Switch on Upper Bass Shoulder (-X)
    sw_x, sw_z = -0.084 * S, 0.362 * S
    y_sw = arch_top_y(sw_x, sw_z)
    sw_n_loc = arch_normal_local(sw_x, sw_z)
    sw_n_w = (rot_m3 @ Vector((sw_n_loc.x, -sw_n_loc.y, sw_n_loc.z))).normalized()
    sw_r = (e_up.cross(sw_n_w)).normalized()
    sw_u = (sw_n_w.cross(sw_r)).normalized()
    sw_m3 = Matrix((
        (sw_r.x, sw_u.x, sw_n_w.x),
        (sw_r.y, sw_u.y, sw_n_w.y),
        (sw_r.z, sw_u.z, sw_n_w.z),
    ))
    p_sw = to_world(sw_x, y_sw - 0.0003 * S, sw_z)

    # Vintage cream "RHYTHM / TREBLE" poker-chip washer ring (polar-UV mapped!)
    bm_pk = bmesh.new()
    _bm_add_lathe(
        bm_pk,
        [(0.0055 * S, 0.0), (0.0168 * S, 0.0), (0.0166 * S, 0.0018 * S), (0.0055 * S, 0.0018 * S)],
        p_sw, sw_m3, segments=24, polar_uv=True
    )
    make_obj_from_bm("GuitarTogglePokerChip", bm_pk, mat_poker_chip, sharp_deg=35.0, box_uv=False)

    # Knurled gold hex switch nut + slightly tilted toggle shaft
    _bm_add_lathe(
        bm_gold,
        [
            (0.0, 0.0015 * S), (0.0072 * S, 0.0015 * S), (0.0072 * S, 0.0044 * S),
            (0.0054 * S, 0.0052 * S), (0.0054 * S, 0.0074 * S), (0.0, 0.0074 * S),
        ],
        p_sw, sw_m3, segments=12
    )
    sw_dir = (sw_n_w + sw_u * 0.22).normalized()
    p_sh0 = p_sw + sw_n_w * (0.006 * S)
    p_sh1 = p_sh0 + sw_dir * (0.0155 * S)
    _bm_add_tube(bm_gold, [p_sh0, p_sh1], [0.0022 * S, 0.0020 * S], sides=10, cap_ends=True)

    # Gleaming Vintage Amber Catalyst Toggle Tip
    sw_tip_r = (sw_u.cross(sw_dir)).normalized()
    sw_tip_u = (sw_dir.cross(sw_tip_r)).normalized()
    sw_tip_m3 = Matrix((
        (sw_tip_r.x, sw_tip_u.x, sw_dir.x),
        (sw_tip_r.y, sw_tip_u.y, sw_dir.y),
        (sw_tip_r.z, sw_tip_u.z, sw_dir.z),
    ))
    bm_tip = bmesh.new()
    _bm_add_lathe(
        bm_tip,
        [
            (0.0, 0.0), (0.0038 * S, 0.0015 * S), (0.0054 * S, 0.0055 * S),
            (0.0052 * S, 0.0105 * S), (0.0034 * S, 0.0132 * S), (0.0, 0.0140 * S),
        ],
        p_sh1 - sw_dir * (0.002 * S), sw_tip_m3, segments=14
    )
    make_obj_from_bm("GuitarToggleTip", bm_tip, mat_amber, sharp_deg=45.0)

    # Side Gold Output Jack Plate on Lower Treble Rim (+X) + 2 Flared Gold Strap Buttons!
    # Find nearest contour point around lower treble rim (x > 0, z ~ 0.068*S)
    jk_idx = min(range(n_c), key=lambda i: (contour[i][0] - 0.148 * S) ** 2 + (contour[i][1] - 0.066 * S) ** 2)
    jk_x, jk_z = contour[jk_idx]
    jk_no = perim_out_normals[jk_idx]
    jk_nw = (rot_m3 @ Vector((jk_no.x, 0.0, jk_no.z))).normalized()
    jk_t = (e_face.cross(jk_nw)).normalized()
    jk_m3 = Matrix((
        (e_face.x, jk_t.x, jk_nw.x),
        (e_face.y, jk_t.y, jk_nw.y),
        (e_face.z, jk_t.z, jk_nw.z),
    ))
    p_jk = to_world(jk_x + jk_no.x * 0.0016 * S, 0.0, jk_z + jk_no.z * 0.0016 * S)
    # Curved rectangular jack plate + hex nut + recessed dark socket
    _bm_add_lathe(
        bm_gold, [(0.0, 0.0), (0.016 * S, 0.0), (0.016 * S, 0.0016 * S), (0.0, 0.0016 * S)],
        p_jk, jk_m3, segments=4, scale_xy=(1.05, 1.32)
    )
    _bm_add_lathe(
        bm_gold,
        [(0.0042 * S, 0.0012 * S), (0.0072 * S, 0.0012 * S), (0.0072 * S, 0.0042 * S), (0.0042 * S, 0.0042 * S)],
        p_jk, jk_m3, segments=6
    )
    # Knurled jack, strain relief and a relaxed coil of cable on the stage.
    _bm_add_lathe(bm_gold, [(0.007, 0.006), (0.012, 0.009), (0.012, 0.016), (0.010, 0.018),
                            (0.012, 0.020), (0.012, 0.054), (0.009, 0.058)], p_jk, jk_m3, segments=12)
    start = p_jk + jk_nw * 0.055
    run = catmull_rom_chain([start, start + jk_nw * 0.072, (0.398, -0.038, 0.073),
                             (0.454, -0.050, 0.013), (0.54, -0.05, 0.009)], subdiv=5)
    coil = [Vector((0.54 + (0.174 - t * 0.04) * math.sin(a), 0.106 - (0.156 - t * 0.04) * math.cos(a), 0.008))
            for t in np.linspace(0, 1, 65) for a in [math.tau * 1.75 * t]]
    run = [Vector((v.x, v.y, max(0.008, v.z))) for v in run[:-1]] + coil
    make_swept_tube("GuitarLead", run, [0.010, 0.009, 0.008] + [0.006] * (len(run)-3), mat_rubber, sides=7)
    plug_end = run[-1] + Vector((0, 0.074, 0))
    make_strut_cylinder("GuitarPlug", run[-1], plug_end, 0.008, 0.008, mat_chrome, sides=10)
    make_strut_cylinder("GuitarPlugTip", plug_end, plug_end + Vector((0, 0.035, 0)), 0.004, 0.004, mat_gold, sides=8)

    # 2 Flared Gold Strap Buttons (bottom center + upper bass shoulder)
    strap_targets = [(0.0, 0.000), (-0.114 * S, 0.408 * S)]
    for stx, stz in strap_targets:
        si_c = min(range(n_c), key=lambda i: (contour[i][0] - stx) ** 2 + (contour[i][1] - stz) ** 2)
        sx_c, sz_c = contour[si_c]
        s_no = perim_out_normals[si_c]
        s_nw = (rot_m3 @ Vector((s_no.x, 0.0, s_no.z))).normalized()
        s_t = (e_face.cross(s_nw)).normalized()
        s_m3 = Matrix((
            (e_face.x, s_t.x, s_nw.x),
            (e_face.y, s_t.y, s_nw.y),
            (e_face.z, s_t.z, s_nw.z),
        ))
        p_sb = to_world(sx_c + s_no.x * 0.0012 * S, 0.0, sz_c + s_no.z * 0.0012 * S)
        _bm_add_lathe(
            bm_gold,
            [
                (0.0, 0.0), (0.0056 * S, 0.0), (0.0042 * S, 0.0040 * S),
                (0.0068 * S, 0.0078 * S), (0.0064 * S, 0.0095 * S), (0.0, 0.0098 * S),
            ],
            p_sb, s_m3, segments=14
        )

    make_obj_from_bm("GuitarHardwareGold", bm_gold, mat_gold, sharp_deg=38.0, box_uv=True)

    # ============================================================
    # 5. SIX INDIVIDUALLY NAMED VIBRATING METALLIC STRINGS (GuitarString_0..5)
    # Exact bridge-to-nut vibrating span with midpoint origin so instrument-rigs.js fret markers match 0mm!
    # ============================================================
    for si, (xb_u, xn_u, rad, col) in enumerate(string_specs):
        xb, xn = xb_u * S, xn_u * S
        r_drop_b = (xb * xb) / (2.0 * fb_radius)
        r_drop_n = (xn * xn) / (2.0 * fb_radius)
        p_tail = to_world(xb, y_tail_surf + 0.0115 * S, z_tail)
        p_bridge = to_world(xb, y_str_bridge_center - r_drop_b, z_bridge)
        p_nut = to_world(xn, y_str_nut_center - r_drop_n, z_nut)

        # Static tailpiece->bridge & nut->tuner string leads (merged into GuitarStringLeads!)
        _bm_add_tube(bm_leads, [p_tail, p_bridge], [rad * S * 0.72] * 2, sides=6, cap_ends=True)
        side_t = -1 if si < 3 else +1
        ti_t = si if si < 3 else (5 - si)
        tz_t = tuner_zs[ti_t]
        tx_t = side_t * (0.0252 + ti_t * 0.0024) * S
        # Tangent to inner edge of capstan post so string leads fan out cleanly without touching split-diamond inlay!
        p_post = hs_world(tx_t - side_t * 0.0026 * S, hs_t_front + 0.0095 * S, tz_t * S)
        _bm_add_tube(bm_leads, [p_nut, p_post], [rad * S * 0.68] * 2, sides=6, cap_ends=True)

        # Individually named playable vibrating string mesh (EXACT p_bridge .. p_nut span!)
        s_mat = make_mat(
            f"GuitarStrMat_{si}", col, metallic=0.95, roughness=0.14,
            emission=col, emission_strength=0.14
        )
        st_obj = make_swept_tube(
            f"GuitarString_{si}", [p_bridge, p_nut], [rad * S * 0.78, rad * S * 0.78],
            s_mat, sides=8, sharp_deg=60.0
        )
        mid_pt = (p_bridge + p_nut) * 0.5
        st_obj.data.transform(Matrix.Translation(-mid_pt))
        st_obj.location = mid_pt

    make_obj_from_bm("GuitarStringLeads", bm_leads, mat_chrome, sharp_deg=55.0)

    # ============================================================
    # 6. REFINED CONCERT STAGE A-FRAME GUITAR STAND (100% Behind Guitar Body — ZERO Clipping, Grounded at Z = 0.0!)
    # ============================================================
    bm_st_metal = bmesh.new()
    bm_st_rubber = bmesh.new()
    bm_st_velvet = bmesh.new()
    bm_st_gold = bmesh.new()

    for side in (-1, 1):
        # Continuous matte-black steel A-frame arch staying strictly BEHIND the tilted guitar body (Y >= +0.10..+0.36)!
        leg_ctrl = [
            Vector((side * 0.220,  0.105, 0.018)),  # Front-rear base post (behind body bottom)
            Vector((side * 0.195,  0.135, 0.185)),
            Vector((side * 0.155,  0.172, 0.390)),
            Vector((side * 0.105,  0.205, 0.595)),  # Top shoulder apex cleanly 5cm behind upper body back
            Vector((side * 0.138,  0.250, 0.505)),
            Vector((side * 0.190,  0.305, 0.275)),
            Vector((side * 0.230,  0.355, 0.018)),  # Rear floor foot
        ]
        leg_pts = catmull_rom_chain(leg_ctrl, subdiv=3, closed=False)
        _bm_add_tube(bm_st_metal, leg_pts, [0.0125] * len(leg_pts), sides=12, cap_ends=True)

        # Low floor stabilizer sled extending cleanly forward on floor (Z=0.018) below guitar for rock-solid balance!
        sled_ctrl = [
            Vector((side * 0.230,  0.355, 0.018)),
            Vector((side * 0.220,  0.105, 0.018)),
            Vector((side * 0.215, -0.115, 0.018)),
        ]
        _bm_add_tube(bm_st_metal, sled_ctrl, [0.012] * 3, sides=12, cap_ends=True)

        # Ribbed non-slip black rubber feet resting rock-solidly at exact Z = 0.0 + gold accent collars
        for fx, fy in ((side * 0.215, -0.115), (side * 0.230, 0.355)):
            _bm_add_lathe(
                bm_st_rubber,
                [(0.0, 0.0), (0.023, 0.0), (0.022, 0.014), (0.019, 0.022), (0.015, 0.028), (0.0, 0.028)],
                Vector((fx, fy, 0.0)), Matrix.Identity(3), segments=14
            )
            _bm_add_lathe(
                bm_st_gold,
                [(0.013, 0.026), (0.0175, 0.026), (0.0175, 0.036), (0.013, 0.036)],
                Vector((fx, fy, 0.0)), Matrix.Identity(3), segments=14
            )

        # Forward burgundy-velvet padded cradle arms projecting strictly UNDER lower bouts (Z=0.175) & curving up in front!
        arm_ctrl = [
            Vector((side * 0.195,  0.135, 0.185)),
            Vector((side * 0.182,  0.045, 0.176)),
            Vector((side * 0.178, -0.055, 0.176)),
            Vector((side * 0.176, -0.102, 0.225)),  # Upturned front safety-catch tip cleanly in front of lower bout!
        ]
        arm_pts = catmull_rom_chain(arm_ctrl, subdiv=3, closed=False)
        _bm_add_tube(bm_st_velvet, arm_pts, [0.0155] * len(arm_pts), sides=12, cap_ends=True)
        # Gold accent ring & rounded end cap on velvet cradle tip
        tip_dir = (arm_pts[-1] - arm_pts[-2]).normalized()
        tip_m3 = tip_dir.to_track_quat("Z", "X").to_matrix()
        _bm_add_lathe(
            bm_st_gold,
            [(0.0, 0.0), (0.0158, 0.0), (0.0150, 0.011), (0.010, 0.017), (0.0, 0.019)],
            arm_pts[-1], tip_m3, segments=12
        )
        # Rear hinge gold collar joining A-frame legs to cradle arm
        _bm_add_lathe(
            bm_st_gold,
            [(0.0, -0.016), (0.018, -0.016), (0.018, 0.016), (0.0, 0.016)],
            Vector((side * 0.195, 0.135, 0.185)), Matrix.Rotation(math.pi * 0.5, 3, "Y"), segments=12
        )

    # Lower structural crossbars + top bridge bar behind upper body back (ZERO clipping!)
    _bm_add_tube(bm_st_metal, [Vector((-0.198, 0.135, 0.185)), Vector((+0.198, 0.135, 0.185))], [0.011, 0.011], sides=10, cap_ends=True)
    _bm_add_tube(bm_st_metal, [Vector((-0.212, 0.312, 0.170)), Vector((+0.212, 0.312, 0.170))], [0.010, 0.010], sides=10, cap_ends=True)
    _bm_add_tube(bm_st_metal, [Vector((-0.106, 0.205, 0.595)), Vector((+0.106, 0.205, 0.595))], [0.011, 0.011], sides=12, cap_ends=True)

    # Sculpted burgundy-velvet backrest cushion kissing the back of the guitar at Z=0.585 (back Y=+0.151 -> pad front Y=+0.156!)
    back_rest_pts = [
        Vector((-0.102, 0.192, 0.588)),
        Vector((-0.048, 0.180, 0.586)),
        Vector(( 0.000, 0.176, 0.586)),
        Vector((+0.048, 0.180, 0.586)),
        Vector((+0.102, 0.192, 0.588)),
    ]
    _bm_add_tube(bm_st_velvet, back_rest_pts, [0.020, 0.022, 0.023, 0.022, 0.020], sides=14, cap_ends=True)
    for side in (-1, 1):
        _bm_add_lathe(
            bm_st_gold,
            [(0.0, -0.008), (0.016, -0.008), (0.016, 0.008), (0.0, 0.008)],
            Vector((side * 0.104, 0.202, 0.592)), Matrix.Rotation(math.pi * 0.5, 3, "Y"), segments=12
        )

    make_obj_from_bm("GuitarStandFrame", bm_st_metal, mat_stand_metal, sharp_deg=42.0)
    make_obj_from_bm("GuitarStandFeet", bm_st_rubber, mat_rubber, sharp_deg=42.0)
    make_obj_from_bm("GuitarStandVelvet", bm_st_velvet, mat_velvet, sharp_deg=45.0)
    make_obj_from_bm("GuitarStandGold", bm_st_gold, mat_gold, sharp_deg=38.0)

    out_path = os.path.join(OUT_DIR, "guitar.glb")
    export_compressed_glb(out_path, "Black-Gold Les Paul Custom Electric Guitar", max_kb=200)


# ============================================================
# 8. CONCERT BLACK-GOLD ACOUSTIC DRUM KIT (assets/drum_kit.glb)
# ============================================================
def build_drum_kit():
    """Museum-grade 5-piece Obsidian-Black & 24K Gold Concert Drum Kit with 4 hand-lathed B20 bronze cymbals,
    chrome tripod hardware, kick beater, and dual hickory drumsticks. Grounded at Z = 0.0, facing -Y (-> glTF +Z)."""
    clear_scene()
    imgs = generate_textures()

    mat_shell = make_mat(
        "DrumObsidianLacquer", (0.045, 0.022, 0.028), metallic=0.0, roughness=0.12,
        coat=1.0, coat_rough=0.025, orm_img=imgs["lacquer_orm"],
        normal_img=imgs["lacquer_nrm"], normal_strength=0.14
    )
    mat_gold = make_mat(
        "DrumHardwareGold", (0.86, 0.67, 0.27), metallic=0.95, roughness=0.17,
        coat=0.30, coat_rough=0.08, orm_img=imgs["brass_orm"],
        normal_img=imgs["brass_nrm"], normal_strength=0.16
    )
    mat_chrome = make_mat(
        "DrumHardwareChrome", (0.84, 0.87, 0.90), metallic=0.96, roughness=0.14
    )
    mat_rubber = make_mat(
        "DrumRubber", (0.04, 0.04, 0.045), metallic=0.0, roughness=0.78
    )
    mat_wood = make_mat(
        "DrumHickory", (0.72, 0.54, 0.31), metallic=0.0, roughness=0.34,
        tex_img=imgs["spruce"], orm_img=imgs["spruce_orm"],
        normal_img=imgs["spruce_nrm"], normal_strength=0.32
    )
    mat_felt = make_mat(
        "DrumFelt", (0.92, 0.89, 0.82), metallic=0.0, roughness=0.88
    )

    bm_chrome = bmesh.new()
    bm_gold = bmesh.new()
    bm_rubber = bmesh.new()
    bm_shells = bmesh.new()

    def _add_cyl_seg(bm, p0, p1, r0, r1=None, sides=10, cap=True):
        _bm_add_tube(bm, [Vector(p0), Vector(p1)], [r0, r0 if r1 is None else r1], sides=sides, cap_ends=cap)

    def _add_tripod_stand(x, y, top_z, leg_r=0.26, leg_top_z=0.34, tube_r=0.011, boom_tip=None):
        # Vertical center shaft from floor cuff to top
        _add_cyl_seg(bm_chrome, (x, y, 0.06), (x, y, top_z), tube_r, tube_r * 0.82, sides=10)
        # Gold height memory collars
        for cz in (leg_top_z, top_z * 0.68):
            _bm_add_lathe(
                bm_gold,
                [(tube_r * 0.85, -0.016), (tube_r * 1.48, -0.014), (tube_r * 1.48, 0.014), (tube_r * 0.85, 0.016)],
                Vector((x, y, cz)), Matrix.Identity(3), segments=12
            )
        # 3 double-braced tripod legs grounded cleanly at Z = 0.0
        for li in range(3):
            ang = math.radians(30 + li * 120)
            fx = x + math.cos(ang) * leg_r
            fy = y + math.sin(ang) * leg_r
            _add_cyl_seg(bm_chrome, (x, y, leg_top_z), (fx, fy, 0.016), 0.0085, 0.0075, sides=8)
            _add_cyl_seg(bm_chrome, (x, y, 0.14), ((x + fx) * 0.5, (y + fy) * 0.5, 0.14), 0.006, 0.006, sides=6)
            _bm_add_lathe(
                bm_rubber,
                [(0.0, 0.0), (0.018, 0.0), (0.016, 0.018), (0.011, 0.026), (0.0, 0.026)],
                Vector((fx, fy, 0.0)), Matrix.Identity(3), segments=10
            )
        if boom_tip is not None:
            bx, by, bz = boom_tip
            p_top = Vector((x, y, top_z))
            p_tip = Vector((bx, by, bz))
            dir_v = (p_tip - p_top).normalized()
            p_tail = p_top - dir_v * 0.18
            _add_cyl_seg(bm_chrome, p_tail, p_tip, 0.0075, 0.0075, sides=8)
            # Gold boom tilter clutch + counterweight
            _bm_add_lathe(
                bm_gold,
                [(0.0, -0.018), (0.018, -0.018), (0.018, 0.018), (0.0, 0.018)],
                p_top, Matrix.Identity(3), segments=12
            )
            _bm_add_lathe(
                bm_gold,
                [(0.0, -0.016), (0.014, -0.016), (0.014, 0.016), (0.0, 0.016)],
                p_tail, Matrix.Identity(3), segments=10
            )

    def _build_drum_unit(name_head, center, radius, depth, rot_euler, lugs=8, head_col=(0.62, 0.59, 0.53),
                         emissive_hex=(0.96, 0.78, 0.42), is_kick=False):
        c = Vector(center)
        rot_m3 = Euler(rot_euler, "XYZ").to_matrix()
        hd = depth * 0.5
        # Shell cylinder (in local space Z is drum axis, +Z is batter head / front head)
        shell_prof = [
            (radius * 0.965, -hd),
            (radius, -hd),
            (radius, +hd),
            (radius * 0.965, +hd),
        ]
        _bm_add_lathe(bm_shells, shell_prof, c, rot_m3, segments=36)

        # Top & bottom 24K gold triple-flange hoops
        hoop_r = radius + (0.018 if is_kick else 0.012)
        hoop_w = 0.024 if is_kick else 0.016
        for sign in (-1, 1):
            hz = sign * (hd - 0.004)
            hoop_prof = [
                (radius - 0.004, hz - sign * hoop_w * 0.5),
                (hoop_r, hz - sign * hoop_w * 0.5),
                (hoop_r + 0.004, hz),
                (hoop_r, hz + sign * hoop_w * 0.65),
                (radius - 0.004, hz + sign * hoop_w * 0.65),
            ]
            _bm_add_lathe(bm_gold, hoop_prof, c, rot_m3, segments=36)

        # Gold lugs & chrome tension rods around shell perimeter
        for li in range(lugs):
            ang = (li / lugs) * math.tau
            ca, sa = math.cos(ang), math.sin(ang)
            r_lug = radius + 0.012
            p_top = c + rot_m3 @ Vector((ca * r_lug, sa * r_lug, +hd - 0.008))
            p_bot = c + rot_m3 @ Vector((ca * r_lug, sa * r_lug, -hd + 0.008))
            _add_cyl_seg(bm_chrome, p_bot, p_top, 0.0032, 0.0032, sides=6)
            for sgn in (-1, 1):
                pl = c + rot_m3 @ Vector((ca * (radius + 0.008), sa * (radius + 0.008), sgn * (hd * 0.52)))
                _bm_add_lathe(
                    bm_gold,
                    [(0.0, -0.016), (0.011, -0.012), (0.012, 0.0), (0.011, 0.012), (0.0, 0.016)],
                    pl, rot_m3, segments=8
                )

        # Bottom resonant head (properly meshed directly into bm_shells — fixes orphan-vert missing bottom cap!)
        _bm_add_lathe(
            bm_shells,
            [(0.0, -hd + 0.004), (radius * 0.99, -hd + 0.004), (radius * 0.99, -hd + 0.009), (0.0, -hd + 0.009)],
            c, rot_m3, segments=24
        )

        # Playable batter/front head as its own centered Mesh object for strike recoil & glow!
        head_center = c + rot_m3 @ Vector((0.0, 0.0, +hd + 0.002))
        bm_head = bmesh.new()
        _bm_add_lathe(
            bm_head,
            [
                (0.0, -0.004),
                (radius * 0.985, -0.004),
                (radius * 0.985, +0.004),
                (radius * 0.82, +0.0055),
                (0.0, +0.005),
            ],
            Vector((0, 0, 0)), Matrix.Identity(3), segments=28
        )
        if is_kick:
            # Decorative gold concentric crest ring on kick front head
            _bm_add_lathe(
                bm_gold,
                [(radius * 0.56, hd + 0.004), (radius * 0.62, hd + 0.004),
                 (radius * 0.62, hd + 0.010), (radius * 0.56, hd + 0.010)],
                c, rot_m3, segments=36
            )
            # A raised sound-wave crest and an off-centre mic port on the resonant head.
            for bar, h in enumerate((0.036, 0.074, 0.047, 0.12, 0.085, 0.054, 0.102, 0.064, 0.035)):
                dx = (bar - 4) * 0.033
                _add_cyl_seg(bm_gold, c + rot_m3 @ Vector((dx, -h, hd + 0.010)),
                             c + rot_m3 @ Vector((dx, h, hd + 0.010)), 0.008, sides=8)
            port = c + rot_m3 @ Vector((0.199, -0.195, hd + 0.009))
            _bm_add_lathe(bm_rubber, [(0, 0), (0.047, 0), (0.047, 0.007), (0, 0.007)], port, rot_m3, segments=22)
            _bm_add_lathe(bm_gold, [(0.045, 0), (0.052, 0), (0.052, 0.010), (0.045, 0.010)],
                          port, rot_m3, segments=22)
        head_mat = make_mat(
            f"{name_head}_Mat", head_col, metallic=0.02 if not is_kick else 0.0,
            roughness=0.46 if not is_kick else 0.14, coat=0.45 if is_kick else 0.0,
            emission=emissive_hex, emission_strength=0.05,
            orm_img=imgs["lacquer_orm"] if is_kick else imgs["drumhead_orm"],
            normal_img=imgs["lacquer_nrm"] if is_kick else imgs["drumhead_nrm"],
            normal_strength=0.14 if is_kick else 0.35,
        )
        head_obj = make_obj_from_bm(name_head, bm_head, head_mat, sharp_deg=42.0, box_uv=True)
        head_obj.location = head_center
        head_obj.rotation_euler = Euler(rot_euler, "XYZ")
        return head_obj

    def _build_cymbal(name, pivot_pos, radius, rot_euler, bell_r=0.055, is_hihat=False):
        bm_cym = bmesh.new()
        # Hand-lathed B20 bronze cymbal profile centered at local (0,0,0) pivot
        prof = [
            (0.005, 0.026),
            (bell_r * 0.55, 0.027),
            (bell_r, 0.014),
            (radius * 0.42, 0.006),
            (radius * 0.78, -0.004),
            (radius, -0.014),
            (radius, -0.017),
            (radius * 0.78, -0.007),
            (radius * 0.42, 0.003),
            (bell_r, 0.010),
            (0.005, 0.022),
        ]
        _bm_add_lathe(bm_cym, prof, Vector((0, 0, 0)), Matrix.Identity(3), segments=48)
        if is_hihat:
            # Bottom hi-hat cymbal nestled 1.4cm underneath
            prof_bot = [(r, -z - 0.026) for (r, z) in reversed(prof)]
            _bm_add_lathe(bm_cym, prof_bot, Vector((0, 0, 0)), Matrix.Identity(3), segments=28)

        # Planar radial UV so concentric B20 lathing Normal + ORM grooves align around the bell!
        uv_cym = bm_cym.loops.layers.uv.verify()
        inv_d = 1.0 / max(1e-4, 2.0 * radius)
        for f in bm_cym.faces:
            for l in f.loops:
                l[uv_cym].uv = (0.5 + l.vert.co.x * inv_d, 0.5 + l.vert.co.y * inv_d)

        cym_mat = make_mat(
            f"{name}_Mat", (0.86, 0.68, 0.30), metallic=0.96, roughness=0.20,
            coat=0.25, coat_rough=0.10, emission=(1.0, 0.80, 0.36), emission_strength=0.06,
            orm_img=imgs["cymbal_orm"], normal_img=imgs["cymbal_nrm"], normal_strength=0.52,
        )
        cym_obj = make_obj_from_bm(name, bm_cym, cym_mat, sharp_deg=48.0, box_uv=False)
        cym_obj.location = Vector(pivot_pos)
        cym_obj.rotation_euler = Euler(rot_euler, "XYZ")

        # Wingnut & felt cap at pivot
        rot_m3 = Euler(rot_euler, "XYZ").to_matrix()
        p_nut = Vector(pivot_pos) + rot_m3 @ Vector((0, 0, 0.032))
        for side in (-1, 1):
            _add_cyl_seg(bm_chrome, p_nut + rot_m3 @ Vector((0, 0, 0.012)),
                         p_nut + rot_m3 @ Vector((side * 0.032, 0, 0.029)), 0.005, 0.008, sides=7)
        _bm_add_lathe(
            bm_gold,
            [(0.0, 0.0), (0.014, 0.0), (0.012, 0.014), (0.006, 0.022), (0.0, 0.022)],
            p_nut, rot_m3, segments=10
        )
        return cym_obj

    # ------------------------------------------------------------
    # 1. 22" KICK DRUM (Centerpiece, Axis along Y, front facing -Y)
    # ------------------------------------------------------------
    kick_c = Vector((0.0, 0.04, 0.39))
    _add_tripod_stand(0, 0.74, 0.51, leg_r=0.22, leg_top_z=0.28, tube_r=0.017)
    _bm_add_lathe(bm_rubber, [(0, 0.48), (0.166, 0.48), (0.195, 0.498), (0.195, 0.563),
                              (0.18, 0.582), (0.12, 0.587), (0, 0.59)], Vector((0, 0.74, 0)), Matrix.Identity(3), segments=24)
    _bm_add_lathe(bm_gold, [(0.19, 0.509), (0.197, 0.509), (0.197, 0.516), (0.19, 0.516)],
                  Vector((0, 0.74, 0)), Matrix.Identity(3), segments=24)
    _build_drum_unit(
        "DrumHead_kick", kick_c, radius=0.365, depth=0.46,
        rot_euler=(math.pi * 0.5, 0.0, 0.0), lugs=10,
        head_col=(0.016, 0.012, 0.021), emissive_hex=(0.98, 0.68, 0.28), is_kick=True
    )
    # Telescoping kick spurs grounded at Z=0.0
    for sgn in (-1, 1):
        p_mount = Vector((sgn * 0.36, -0.06, 0.26))
        p_foot = Vector((sgn * 0.50, -0.22, 0.016))
        _add_cyl_seg(bm_chrome, p_mount, p_foot, 0.009, 0.007, sides=8)
        _bm_add_lathe(
            bm_rubber,
            [(0.0, 0.0), (0.019, 0.0), (0.015, 0.022), (0.0, 0.022)],
            Vector((p_foot.x, p_foot.y, 0.0)), Matrix.Identity(3), segments=10
        )
    # The drummer sits at +Y. Keep the pedal on the batter side, opposite
    # the display crest, with the hammer pivot supported by a chrome axle.
    for x in (-.05, .05):
        _add_cyl_seg(bm_chrome, (x, .338, .012), (x, .338, .11), .008, .007, sides=10)
    _add_cyl_seg(bm_chrome, (-.061, .338, .11), (.061, .338, .11), .008, .008, sides=12)
    for j in range(5):
        _add_cyl_seg(bm_rubber, (-.032, .39+j*.014, .014), (.032, .39+j*.014, .014), .003, sides=6)

    _bm_add_lathe(
        bm_chrome,
        [(0.0, 0.0), (0.075, 0.0), (0.075, 0.014), (0.0, 0.014)],
        Vector((0.0, .40, 0.0)), Matrix.Identity(3), segments=24, scale_xy=(0.75, 1.8)
    )
    bm_beater = bmesh.new()
    _add_cyl_seg(bm_beater, (0, 0, 0), (0, 0, 0.25), 0.0055, 0.0055, sides=8)
    _bm_add_lathe(
        bm_beater,
        [(0.0, 0.235), (0.026, 0.240), (0.028, 0.268), (0.022, 0.285), (0.0, 0.288)],
        Vector((0, 0, 0)), Matrix.Identity(3), segments=12
    )
    beater_obj = make_obj_from_bm("DrumBeater", bm_beater, mat_felt, sharp_deg=45.0)
    beater_obj.location = Vector((0.0, .338, 0.11))
    beater_obj.rotation_euler = Euler((-0.24, 0.0, 0.0), "XYZ")

    # ------------------------------------------------------------
    # 2. DUAL RACK TOMS (Mounted atop Kick Drum via Gold-Collar Twin Arm)
    # ------------------------------------------------------------
    # Central tom mount post emerging from kick top
    _add_cyl_seg(bm_chrome, (0.0, 0.04, 0.74), (0.0, 0.04, 0.96), 0.015, 0.014, sides=12)
    _bm_add_lathe(
        bm_gold,
        [(0.014, 0.74), (0.036, 0.75), (0.036, 0.79), (0.014, 0.795)],
        Vector((0.0, 0.04, 0.0)), Matrix.Identity(3), segments=14
    )
    _add_cyl_seg(bm_chrome, (0.0, 0.04, 0.94), (-0.20, 0.01, 0.89), 0.010, 0.010, sides=8)
    _add_cyl_seg(bm_chrome, (0.0, 0.04, 0.94), (+0.21, 0.01, 0.87), 0.010, 0.010, sides=8)

    _build_drum_unit(
        "DrumHead_tom_hi", (-0.23, -0.02, 0.89), radius=0.150, depth=0.20,
        rot_euler=(math.radians(24), math.radians(-8), 0.0), lugs=6,
        emissive_hex=(0.42, 0.88, 1.0)
    )
    _build_drum_unit(
        "DrumHead_tom_mid", (+0.24, -0.02, 0.87), radius=0.170, depth=0.22,
        rot_euler=(math.radians(24), math.radians(+8), 0.0), lugs=6,
        emissive_hex=(0.35, 0.92, 0.78)
    )

    # ------------------------------------------------------------
    # 3. 14" SNARE DRUM (Player-Left / Screen-Left -X on Tripod Basket)
    # ------------------------------------------------------------
    snare_c = Vector((-0.55, -0.22, 0.66))
    _build_drum_unit(
        "DrumHead_snare", snare_c, radius=0.190, depth=0.145,
        rot_euler=(math.radians(13), math.radians(-6), 0.0), lugs=8,
        emissive_hex=(1.0, 0.84, 0.45)
    )
    _add_tripod_stand(-0.55, -0.22, 0.57, leg_r=0.23, leg_top_z=0.30)
    for bi in range(3):
        ba = math.radians(bi * 120 + 20)
        _add_cyl_seg(
            bm_chrome,
            (-0.55, -0.22, 0.54),
            (-0.55 + math.cos(ba) * 0.195, -0.22 + math.sin(ba) * 0.195, 0.595),
            0.007, 0.006, sides=6
        )

    # ------------------------------------------------------------
    # 4. 16" FLOOR TOM (Player-Right / Screen-Right +X on 3 Chrome Legs)
    # ------------------------------------------------------------
    ftom_c = Vector((+0.60, -0.18, 0.54))
    _build_drum_unit(
        "DrumHead_tom_low", ftom_c, radius=0.220, depth=0.38,
        rot_euler=(math.radians(10), math.radians(+6), 0.0), lugs=8,
        emissive_hex=(0.98, 0.52, 0.64)
    )
    for fi in range(3):
        fa = math.radians(fi * 120 - 30)
        fx = ftom_c.x + math.cos(fa) * 0.255
        fy = ftom_c.y + math.sin(fa) * 0.255
        _add_cyl_seg(bm_chrome, (ftom_c.x + math.cos(fa) * 0.22, ftom_c.y + math.sin(fa) * 0.22, 0.56), (fx, fy, 0.016), 0.0075, 0.007, sides=8)
        _bm_add_lathe(
            bm_rubber,
            [(0.0, 0.0), (0.016, 0.0), (0.013, 0.020), (0.0, 0.020)],
            Vector((fx, fy, 0.0)), Matrix.Identity(3), segments=10
        )

    # ------------------------------------------------------------
    # 5. FOUR HAND-LATHED B20 BRONZE CYMBALS + CHROME BOOM STANDS
    # ------------------------------------------------------------
    # Hi-Hat (Screen-Left)
    hh_pos = (-0.86, -0.06, 0.94)
    _add_tripod_stand(hh_pos[0], hh_pos[1], hh_pos[2] + 0.08, leg_r=0.23, leg_top_z=0.32)
    _build_cymbal("DrumPiece_hihat", hh_pos, radius=0.195, rot_euler=(math.radians(8), 0.0, 0.0), bell_r=0.045, is_hihat=True)

    # Left Crash Cymbal
    cr1_pos = (-0.68, +0.20, 1.24)
    _add_tripod_stand(-0.78, +0.28, 1.06, leg_r=0.26, leg_top_z=0.36, boom_tip=(cr1_pos[0], cr1_pos[1], cr1_pos[2] - 0.015))
    _build_cymbal("DrumPiece_crash", cr1_pos, radius=0.245, rot_euler=(math.radians(17), math.radians(-10), 0.0), bell_r=0.056)

    # Right Ride Cymbal
    ride_pos = (+0.82, +0.10, 1.06)
    _add_tripod_stand(+0.88, +0.22, 0.94, leg_r=0.26, leg_top_z=0.36, boom_tip=(ride_pos[0], ride_pos[1], ride_pos[2] - 0.015))
    _build_cymbal("DrumPiece_ride", ride_pos, radius=0.275, rot_euler=(math.radians(18), math.radians(+12), 0.0), bell_r=0.066)

    # Right High Accent Crash
    cr2_pos = (+0.52, +0.28, 1.32)
    _add_tripod_stand(+0.64, +0.38, 1.12, leg_r=0.25, leg_top_z=0.36, boom_tip=(cr2_pos[0], cr2_pos[1], cr2_pos[2] - 0.015))
    _build_cymbal("DrumPiece_crash2", cr2_pos, radius=0.215, rot_euler=(math.radians(16), math.radians(+8), 0.0), bell_r=0.052)

    # ------------------------------------------------------------
    # 6. DUAL ANIMATED HICKORY DRUMSTICKS (Origin at butt grip, extending +Y)
    # ------------------------------------------------------------
    for side_tag, sx, sy, sz, yaw in (("L", -0.50, -0.58, 0.86, -0.18), ("R", +0.46, -0.56, 0.88, +0.18)):
        bm_st = bmesh.new()
        stick_pts = [
            Vector((0.0, 0.0, 0.0)),
            Vector((0.0, 0.24, 0.0)),
            Vector((0.0, 0.34, 0.0)),
            Vector((0.0, 0.375, 0.0)),
            Vector((0.0, 0.395, 0.0)),
        ]
        stick_rads = [0.0082, 0.0078, 0.0046, 0.0068, 0.0022]
        _bm_add_tube(bm_st, stick_pts, stick_rads, sides=10, cap_ends=True)
        st_obj = make_obj_from_bm(f"DrumStick_{side_tag}", bm_st, mat_wood, sharp_deg=55.0)
        st_obj.location = Vector((sx, sy, sz))
        st_obj.rotation_euler = Euler((math.radians(-16), 0.0, yaw), "XYZ")

    make_obj_from_bm("DrumShellsStatic", bm_shells, mat_shell, sharp_deg=38.0)
    make_obj_from_bm("DrumHardwareChrome", bm_chrome, mat_chrome, sharp_deg=42.0, box_uv=False)
    make_obj_from_bm("DrumHardwareGold", bm_gold, mat_gold, sharp_deg=38.0, box_uv=True)
    make_obj_from_bm("DrumRubberFeet", bm_rubber, mat_rubber, sharp_deg=44.0, box_uv=False)

    out_path = os.path.join(OUT_DIR, "drum_kit.glb")
    export_compressed_glb(out_path, "Black-Gold Concert Acoustic Drum Kit", max_kb=220)


if __name__ == "__main__":
    only = set(sys.argv[sys.argv.index("--only") + 1:]) if "--only" in sys.argv else None
    builders = {
        "piano": build_grand_piano,
        "harp": build_harp_lyre,
        "guzheng": build_guzheng,
        "horn": build_french_horn,
        "violin": build_violin,
        "dizi": build_dizi,
        "guitar": build_guitar,
        "drums": build_drum_kit,
    }
    for k, fn in builders.items():
        if only is None or k in only:
            fn()
