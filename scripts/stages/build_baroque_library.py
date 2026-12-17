"""
Blender 5.2+ Museum-Grade 3D Architectural Builder:
  书韵殿 · 巴洛克典藏乐厅 (`assets/stages/baroque_library.glb`)

Crafted from reference artwork `quyin_ref_07_baroque_library_20261213_101824.png`:
  - 9-bay 2-story semicircular European Baroque conservatory rotunda (R = 7.1..9.1m, -99..+99 deg)
  - Rich baked procedural PBR WebP textures (burled dark walnut, carved wainscot/coffer panels,
    antiqued 24k gilt-bronze, 34-volume gold-embossed antique leather book spines + page edges,
    royal crimson-gold stair carpet runner, veined Carrara marble, illuminated Baroque music score,
    sunlit golden-foliage leaded clerestory glass)
  - 1st floor: fluted walnut pilasters with multi-tier sculpted Corinthian gilt capitals,
    recessed arched tripartite center & flanking bookcases packed with varied-depth/tilted volumes,
    twin arched gallery niches holding sculpted anatomical classical composer marble busts,
    multi-ring engraved brass armillary sphere (right niche), varnished antique cello (left niche),
    carved Baroque walnut reading lectern with curved open illuminated parchment score,
    and 3-branch gilded bronze candle wall sconces on every pilaster
  - 2nd floor (z = 2.42m — framed vividly inside default piano `player` view!):
    deeply profiled gilded dentil mezzanine cornice, scrolled Baroque wrought-iron balustrade
    panels with delicate S-scrolls & rosettes, upper bookcases with gilded bay cartouches,
    2nd-floor candle sconces, and twin symmetrical sweeping curved spiral staircases with
    gilded stringers, crimson velvet carpet treads, turned newel orbs & scrolled iron railings
  - Upper rotunda: 7 towering arched mullioned Clerestory Windows (`ClerestoryWindows`) with
    radial fanlight tracery & keystones, crowned by ribbed coffered Baroque dome vaults (z >= 4.45m)

Coordinate & Rig Contract:
  - Authored in STAGE_Y-relative coordinates (Blender +Z -> glTF +Y, Blender +Y -> glTF -Z).
  - Floor contact at z = -0.115 (skirts extend to -0.160).
  - Exact animated node names preserved: `ClerestoryWindows`, `LibrarySconces`.
  - Strict clearance audit: central dais r >= 4.80m clear (z < 4.30m), front corridor
    |angle_from_+Z| >= 68 deg and Z_gl <= 2.30m clear, overhead r < 5.20m strictly z >= 4.30m.
  - Merged into 10 material buckets (10 draw calls), Draco level 6 + WebP textures, <= 300 KB.

Run:
  blender --background --python scripts/stages/build_baroque_library.py
  blender --background --python scripts/stages/build_baroque_library.py -- --preview-dir <dir>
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
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)
import scenography as art
ROOT_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
OUT_DIR = os.path.join(ROOT_DIR, "assets", "stages")
TEX_DIR = os.path.join(tempfile.gettempdir(), "quyin_baroque_library_tex")
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(TEX_DIR, exist_ok=True)

FLOOR_Z = -0.115
SKIRT_Z = -0.160


# ============================================================
# COORDINATE HELPERS
# ============================================================
def arc_xy(radius, theta_deg):
    """Polar helper from Blender +Y (back center -> glTF -Z).
    theta = 0 -> (0, +R), theta = +90 -> (+R, 0) [stage right]."""
    rad = math.radians(theta_deg)
    return radius * math.sin(rad), radius * math.cos(rad)


def arc_tangent_rot_z(theta_deg):
    """Z-rotation so local +X follows arc tangent (+theta) and local -Y faces stage center."""
    return -math.radians(theta_deg)


# ============================================================
# PROCEDURAL PBR TEXTURES (Pillow + NumPy -> PNG -> WebP in GLB)
# ============================================================
def _load_pil_image(name, pil_img, colorspace="sRGB", max_dim=None, webp_quality=68):
    if max_dim is not None:
        w, h = pil_img.size
        if max(w, h) > max_dim:
            sc = max_dim / float(max(w, h))
            pil_img = pil_img.resize((max(32, int(w * sc)), max(32, int(h * sc))), Image.LANCZOS)
    base = os.path.splitext(name)[0]
    path = os.path.join(TEX_DIR, base + ".webp")
    pil_img.convert("RGB").save(path, format="WEBP", quality=webp_quality, method=6)
    img = bpy.data.images.load(path, check_existing=False)
    img.name = base
    img.colorspace_settings.name = colorspace
    try:
        img.pack()
    except Exception:
        pass
    return img


def _make_walnut_array(h=256, w=256, seed=101):
    """Rich European burled dark walnut wood with flowing grain & warm chestnut streaks."""
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u = xx / w
    v = yy / h

    # Multi-frequency warped longitudinal grain + subtle burl eddies
    warp = (
        np.sin(v * 2.0 * np.pi * 2.0 + 0.6) * 0.24
        + np.sin(v * 2.0 * np.pi * 5.0 + u * 2.0 * np.pi * 1.0) * 0.08
    )
    rings = np.sin((u * 14.0 + warp * 5.5) * np.pi) * 0.5 + 0.5
    fine = np.sin((u * 56.0 + warp * 9.0) * np.pi + rng.normal(0, 0.22, (h, w))) * 0.5 + 0.5
    burl = np.sin(u * 2.0 * np.pi * 3.0 + np.cos(v * 2.0 * np.pi * 3.0) * 1.7) * 0.5 + 0.5
    pores = (np.sin(v * 2.0 * np.pi * 64.0 + u * 8.0) * 0.5 + 0.5) * 0.07

    # Subtle vertical tone richness
    mix = np.clip(0.50 * rings + 0.24 * fine + 0.22 * burl - pores, 0.0, 1.0)
    # Warm European dark chestnut-walnut (rich in sRGB so it never crushes to flat black!)
    r = np.clip(58 + mix * 86, 0, 255).astype(np.uint8)
    g = np.clip(31 + mix * 51, 0, 255).astype(np.uint8)
    b = np.clip(16 + mix * 29, 0, 255).astype(np.uint8)
    return np.stack([r, g, b], axis=-1), mix


def generate_baroque_textures():
    imgs = {}

    # 1. Burled European Dark Walnut (256x256) + Normal & glTF ORM (fixes previously unused walnut_rough!)
    wal_rgb, wal_mix = _make_walnut_array(256, 256, seed=101)
    imgs["walnut"] = _load_pil_image("tex_baroque_walnut.png", Image.fromarray(wal_rgb), "sRGB", max_dim=192, webp_quality=68)

    w_h = wal_mix[::2, ::2].astype(np.float32)
    dx_w = (np.roll(w_h, -1, axis=1) - np.roll(w_h, 1, axis=1)) * 0.5
    dy_w = (np.roll(w_h, -1, axis=0) - np.roll(w_h, 1, axis=0)) * 0.5
    nx_w, ny_w, nz_w = -dx_w * 1.4, dy_w * 1.4, np.ones_like(w_h)
    inv_w = 1.0 / np.sqrt(nx_w * nx_w + ny_w * ny_w + nz_w * nz_w + 1e-8)
    wal_nrm = np.stack([
        np.clip((nx_w * inv_w * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((ny_w * inv_w * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((nz_w * inv_w * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
    ], axis=-1)
    imgs["walnut_nrm"] = _load_pil_image("tex_walnut_nrm.png", Image.fromarray(wal_nrm), "Non-Color", webp_quality=60)
    wal_ao = np.clip((0.82 + 0.18 * w_h) * 255.0, 0, 255).astype(np.uint8)
    wal_rg = np.clip((0.24 + (1.0 - w_h) * 0.20) * 255.0, 40, 145).astype(np.uint8)
    wal_mt = np.full_like(wal_rg, int(0.04 * 255))
    imgs["walnut_orm"] = _load_pil_image(
        "tex_walnut_orm.png", Image.fromarray(np.stack([wal_ao, wal_rg, wal_mt], axis=-1)), "Non-Color", webp_quality=60
    )

    # 2. Carved Architectural Walnut Panel & Coffer (256x256) with baked bevel & gold beading
    p_rgb, _ = _make_walnut_array(256, 256, seed=202)
    p_rgb = (p_rgb.astype(np.float32) * 0.88).astype(np.uint8)
    panel_img = Image.fromarray(p_rgb)
    draw = ImageDraw.Draw(panel_img)
    # Outer deep shadow miter groove
    draw.rectangle([10, 10, 245, 245], outline=(28, 14, 7), width=4)
    # Raised outer molding bevel (top/left warm highlight, bottom/right deep shadow)
    draw.line([14, 14, 241, 14], fill=(154, 96, 52), width=3)
    draw.line([14, 14, 14, 241], fill=(144, 88, 48), width=3)
    draw.line([14, 241, 241, 241], fill=(32, 16, 8), width=3)
    draw.line([241, 14, 241, 241], fill=(36, 18, 9), width=3)
    # Delicate antiqued gold inner fillet pinstripe + corner flourishes
    gold_hi = (224, 178, 86)
    gold_mid = (178, 134, 54)
    draw.rectangle([28, 28, 227, 227], outline=gold_mid, width=3)
    draw.rectangle([31, 31, 224, 224], outline=gold_hi, width=1)
    # Recessed inner field shadow + center Baroque diamond medallion accent
    draw.rectangle([36, 36, 219, 219], outline=(38, 20, 10), width=3)
    for cx, cy in ((42, 42), (213, 42), (42, 213), (213, 213)):
        draw.ellipse([cx - 6, cy - 6, cx + 6, cy + 6], fill=gold_mid, outline=gold_hi)
    # Subtle center coffer rosette
    draw.ellipse([104, 104, 151, 151], outline=gold_mid, width=2)
    draw.ellipse([116, 116, 139, 139], fill=(82, 46, 24), outline=gold_hi, width=2)
    panel_img = panel_img.filter(ImageFilter.GaussianBlur(radius=0.45))
    imgs["panel"] = _load_pil_image("tex_walnut_panel.png", panel_img, "sRGB", max_dim=160, webp_quality=64)

    # 3. Antiqued 24k Gilt Bronze (128x128) — luminous warm gold with subtle patina depth
    rng_g = np.random.default_rng(303)
    gy, gx = np.mgrid[0:128, 0:128].astype(np.float32)
    patina = (
        0.55
        + 0.22 * np.sin(gx * 0.14 + np.cos(gy * 0.11) * 1.4)
        + 0.15 * np.sin(gy * 0.35)
        + rng_g.normal(0, 0.04, (128, 128))
    )
    patina = np.clip(patina, 0.0, 1.0)
    gr = np.clip(198 + patina * 52, 0, 255).astype(np.uint8)
    gg = np.clip(146 + patina * 54, 0, 255).astype(np.uint8)
    gb = np.clip(56 + patina * 46, 0, 255).astype(np.uint8)
    imgs["gold"] = _load_pil_image("tex_baroque_gold.png", Image.fromarray(np.stack([gr, gg, gb], axis=-1)), "sRGB")

    # 4. HERO TEXTURE: Antique Leather Book Spines + Gilt-Edged Page Strip (512x512)
    # PIL y=0..439 (UV v=0.14..1.0): 2 shelves of 17 unique embossed leather volumes each
    # PIL y=440..511 (UV v=0.0..0.14): Aged cream-gold parchment page edges for book tops/sides!
    W, H = 512, 512
    books_img = Image.new("RGB", (W, H), (28, 16, 10))
    bdraw = ImageDraw.Draw(books_img)
    rng_b = np.random.default_rng(777)

    leather_palette = [
        (142, 34, 30),   # Crimson Morocco
        (106, 26, 32),   # Deep Oxblood
        (36, 74, 50),    # Forest Emerald
        (34, 52, 92),    # Royal Navy
        (126, 62, 30),   # Burnished Chestnut
        (166, 98, 46),   # Cognac Leather
        (164, 124, 54),  # Antique Ochre
        (76, 44, 28),    # Dark Umber
        (198, 178, 138), # Aged Ivory Vellum
        (52, 68, 82),    # Prussian Slate
        (118, 42, 36),   # Venetian Red
        (86, 62, 34),    # Olive Bronze
    ]
    label_palette = [(132, 26, 26), (26, 32, 42), (32, 66, 44), (96, 32, 26)]

    row_specs = [(0, 218), (220, 438)]
    for row_i, (y0, y1) in enumerate(row_specs):
        row_h = y1 - y0
        # Dark wooden alcove back behind slightly shorter books
        bdraw.rectangle([0, y0, W, y1], fill=(24, 13, 8))
        x = 0
        b_idx = 0
        while x < W - 12:
            bw = int(rng_b.integers(22, 40))
            if W - x < 44:
                bw = W - x
            # Varied book height (74%..98% of row)
            top_gap = int(rng_b.integers(4, int(row_h * 0.24)))
            by0 = y0 + top_gap
            by1 = y1 - 2
            bh = by1 - by0

            base_col = leather_palette[(b_idx * 5 + row_i * 7 + int(rng_b.integers(0, 4))) % len(leather_palette)]
            # Paint cylindrical 3D shaded spine column-by-column
            for dx in range(bw):
                u_b = (dx + 0.5) / max(1, bw)
                # Rounded spine shading + dark crease at both edges
                cyl = 0.52 + 0.56 * math.sin(u_b * math.pi) ** 0.72
                if dx == 0 or dx == bw - 1:
                    cyl *= 0.42
                elif dx == 1 or dx == bw - 2:
                    cyl *= 0.74
                col = tuple(int(max(0, min(255, c * cyl))) for c in base_col)
                bdraw.line([(x + dx, by0), (x + dx, by1)], fill=col)

            # Top headcap highlight + bottom tailcap shadow
            bdraw.line([(x + 2, by0 + 1), (x + bw - 3, by0 + 1)], fill=(215, 186, 130), width=2)
            bdraw.line([(x + 1, by1 - 2), (x + bw - 2, by1 - 2)], fill=(24, 12, 6), width=2)

            # Raised horizontal spine hubs (4..6 bands) + embossed 24k gold filigree lines
            n_hubs = int(rng_b.integers(4, 7))
            for hi in range(n_hubs):
                hy = by0 + int(bh * (0.12 + 0.76 * hi / max(1, n_hubs - 1)))
                bdraw.line([(x + 2, hy - 1), (x + bw - 3, hy - 1)], fill=(228, 186, 92), width=2)
                bdraw.line([(x + 2, hy + 1), (x + bw - 3, hy + 1)], fill=(36, 18, 10), width=2)

            # Contrasting gilt morocco title patch on 70% of volumes
            if (b_idx + row_i) % 3 != 0 and bw >= 24:
                ly0 = by0 + int(bh * 0.22)
                ly1 = by0 + int(bh * 0.38)
                lcol = label_palette[(b_idx + row_i) % len(label_palette)]
                bdraw.rectangle([x + 4, ly0, x + bw - 5, ly1], fill=lcol, outline=(228, 188, 96))
                mid_ly = (ly0 + ly1) // 2
                bdraw.line([(x + 7, mid_ly - 2), (x + bw - 8, mid_ly - 2)], fill=(238, 202, 114), width=1)
                bdraw.line([(x + 8, mid_ly + 2), (x + bw - 9, mid_ly + 2)], fill=(220, 178, 86), width=1)

            # Ornate gold fleuron diamond in lower compartment
            if bw >= 26:
                fy = by0 + int(bh * 0.62)
                fx = x + bw // 2
                bdraw.polygon([(fx, fy - 4), (fx + 4, fy), (fx, fy + 4), (fx - 4, fy)], fill=(226, 184, 90))

            x += bw
            b_idx += 1

        # Bake subtle shelf-top overhanging AO shadow across top 22px of each row
        arr = np.array(books_img, dtype=np.float32)
        for dy in range(26):
            ao = 0.54 + 0.46 * (dy / 26.0)
            arr[y0 + dy, :, :] *= ao
        books_img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))
        bdraw = ImageDraw.Draw(books_img)

    # Bottom strip (pil_y = 440..511): Gilded aged cream parchment page edges
    arr = np.array(books_img, dtype=np.float32)
    yy_p, xx_p = np.mgrid[440:H, 0:W].astype(np.float32)
    leaf = 0.86 + 0.14 * np.sin(xx_p * 1.35 + np.sin(yy_p * 0.15))
    arr[440:H, :, 0] = np.clip(218 * leaf, 0, 255)
    arr[440:H, :, 1] = np.clip(194 * leaf, 0, 255)
    arr[440:H, :, 2] = np.clip(144 * leaf, 0, 255)
    # Give the narrow spines more horizontal texels. A square atlas filtered
    # down to the height of one shelf blurred several volumes into one.
    book_atlas = Image.fromarray(arr.astype(np.uint8)).resize((416, 128), Image.Resampling.LANCZOS)
    imgs["books"] = _load_pil_image("tex_antique_books.png", book_atlas, "sRGB", webp_quality=70)

    # 5. Royal Crimson Velvet Stair Carpet Runner with Woven Gold Borders (256x256)
    cy, cx = np.mgrid[0:256, 0:256].astype(np.float32)
    weave = 0.88 + 0.12 * (np.sin(cx * 0.9) * np.cos(cy * 0.9))
    damask = 0.08 * np.sin(cx * 0.15) * np.sin(cy * 0.15)
    cr = np.clip((134 + damask * 90) * weave, 0, 255).astype(np.uint8)
    cg = np.clip((24 + damask * 28) * weave, 0, 255).astype(np.uint8)
    cb = np.clip((30 + damask * 24) * weave, 0, 255).astype(np.uint8)
    carp_img = Image.fromarray(np.stack([cr, cg, cb], axis=-1))
    cdraw = ImageDraw.Draw(carp_img)
    # Ornate golden border stripes along left & right edges (u = 0.06..0.16 and 0.84..0.94)
    for x_band, w_band, col in [
        (16, 6, (214, 168, 72)), (26, 3, (238, 198, 102)), (33, 4, (176, 128, 48)),
        (234, 6, (214, 168, 72)), (227, 3, (238, 198, 102)), (219, 4, (176, 128, 48)),
    ]:
        cdraw.rectangle([x_band, 0, x_band + w_band, 255], fill=col)
    # Subtle woven golden Baroque diamond motifs running down the center
    for y_m in range(16, 256, 32):
        cdraw.polygon([(128, y_m - 8), (138, y_m), (128, y_m + 8), (118, y_m)], outline=(192, 144, 58))
    imgs["carpet"] = _load_pil_image("tex_crimson_carpet.png", carp_img, "sRGB", max_dim=160, webp_quality=66)

    # 6. Warm Antique Carrara Ivory Marble (256x256)
    my, mx = np.mgrid[0:256, 0:256].astype(np.float32)
    vein = np.abs(np.sin((mx * 0.025 + my * 0.032) + np.sin(mx * 0.06 - my * 0.04) * 1.8))
    vein = np.power(np.clip(1.0 - vein, 0.0, 1.0), 4.5)
    soft = 0.5 + 0.5 * np.sin(mx * 0.03) * np.cos(my * 0.04)
    mr = np.clip(228 + soft * 14 - vein * 42, 0, 255).astype(np.uint8)
    mg = np.clip(217 + soft * 13 - vein * 44, 0, 255).astype(np.uint8)
    mb = np.clip(196 + soft * 12 - vein * 46, 0, 255).astype(np.uint8)
    marble_img = Image.fromarray(np.stack([mr, mg, mb], axis=-1)).filter(ImageFilter.GaussianBlur(radius=0.6))
    imgs["marble"] = _load_pil_image("tex_ivory_marble.png", marble_img, "sRGB", max_dim=128, webp_quality=64)

    # 7. Illuminated Baroque Double-Page Musical Score Manuscript (512x512)
    sw, sh = 512, 512
    sy, sx = np.mgrid[0:sh, 0:sw].astype(np.float32)
    # Warm aged parchment + edge vignette + realistic center gutter shadow
    dist_e = np.sqrt(((sx / sw) - 0.5) ** 2 + ((sy / sh) - 0.5) ** 2)
    gutter = 1.0 - 0.34 * np.exp(-((sx - sw * 0.5) / 14.0) ** 2)
    vign = np.clip(1.04 - dist_e * 0.28, 0.78, 1.0) * gutter
    pr = np.clip(244 * vign, 0, 255).astype(np.uint8)
    pg = np.clip(226 * vign, 0, 255).astype(np.uint8)
    pb = np.clip(186 * vign, 0, 255).astype(np.uint8)
    score_img = Image.fromarray(np.stack([pr, pg, pb], axis=-1))
    sdraw = ImageDraw.Draw(score_img)
    ink = (52, 34, 22)
    crimson_ink = (158, 36, 30)
    gold_ink = (196, 146, 52)
    rng_s = np.random.default_rng(1685)  # J.S. Bach birth year!

    for page_i, (px0, px1) in enumerate([(22, 240), (272, 490)]):
        # Ornate double illuminated border on each page
        sdraw.rectangle([px0, 24, px1, 488], outline=gold_ink, width=2)
        sdraw.rectangle([px0 + 5, 29, px1 - 5, 483], outline=crimson_ink, width=1)
        # Decorative Baroque headpiece banner
        sdraw.rectangle([px0 + 18, 42, px1 - 18, 54], fill=gold_ink, outline=crimson_ink)
        sdraw.line([(px0 + 48, 66), (px1 - 48, 66)], fill=ink, width=2)

        # Crimson-gold illuminated Baroque drop-cap initial on left page
        if page_i == 0:
            sdraw.rectangle([px0 + 14, 82, px0 + 54, 122], fill=crimson_ink, outline=gold_ink, width=2)
            sdraw.ellipse([px0 + 22, 90, px0 + 46, 114], outline=(246, 214, 124), width=3)

        # 6 musical grand staves per page with notes, stems & beams
        for sys_i in range(6):
            ty = 86 + sys_i * 64
            st_x0 = px0 + (62 if (page_i == 0 and sys_i == 0) else 14)
            st_x1 = px1 - 14
            for ln in range(5):
                sdraw.line([(st_x0, ty + ln * 7), (st_x1, ty + ln * 7)], fill=ink, width=1)
            # Barlines
            for bx in (st_x0, (st_x0 + st_x1) // 2, st_x1):
                sdraw.line([(bx, ty), (bx, ty + 28)], fill=ink, width=2)
            # Crisp musical notes + beamed groups
            prev_top = None
            for nx in range(st_x0 + 14, st_x1 - 10, 16):
                if abs(nx - (st_x0 + st_x1) // 2) < 8:
                    prev_top = None
                    continue
                ny = ty + int(rng_s.integers(0, 29))
                sdraw.ellipse([nx - 4, ny - 3, nx + 4, ny + 3], fill=ink)
                stem_y = max(ty - 14, ny - 20)
                sdraw.line([(nx + 3, stem_y), (nx + 3, ny)], fill=ink, width=2)
                if prev_top is not None and int(rng_s.integers(0, 3)) > 0:
                    sdraw.line([(prev_top[0], prev_top[1]), (nx + 3, stem_y)], fill=ink, width=3)
                    prev_top = None
                else:
                    prev_top = (nx + 3, stem_y)
    imgs["score"] = _load_pil_image("tex_illuminated_score.png", score_img, "sRGB", max_dim=176, webp_quality=58)

    # 8. Sunlit Golden-Hour Clerestory Window Glass (256x512) — warm foliage glow + leaded mullions
    ww, wh = 256, 512
    wy, wx = np.mgrid[0:wh, 0:ww].astype(np.float32)
    un = wx / ww
    vn = wy / wh  # 0 at top arch, 1 at bottom sill

    # Radiant warm golden afternoon sun-glow strongest in upper-center
    sun_d = np.sqrt((un - 0.50) ** 2 * 1.4 + (vn - 0.34) ** 2 * 0.9)
    sun = np.clip(1.12 - sun_d * 0.85, 0.28, 1.0)
    # Soft sunlit golden autumn foliage bokeh silhouettes behind window (matches ref_07!)
    fol = (
        np.sin(un * 18.0 + np.cos(vn * 14.0) * 1.6) * 0.5 + 0.5
    ) * (
        np.sin(vn * 24.0 - np.sin(un * 11.0) * 1.8) * 0.5 + 0.5
    )
    fol_mask = np.clip((fol - 0.32) * 1.8, 0.0, 1.0) * (0.35 + 0.65 * vn)

    wr = np.clip(255 * (0.86 + 0.14 * sun) - fol_mask * 34, 0, 255).astype(np.uint8)
    wg = np.clip(218 * (0.72 + 0.28 * sun) - fol_mask * 54, 0, 255).astype(np.uint8)
    wb = np.clip(122 * (0.50 + 0.50 * sun * sun) - fol_mask * 48, 0, 255).astype(np.uint8)
    win_img = Image.fromarray(np.stack([wr, wg, wb], axis=-1)).filter(ImageFilter.GaussianBlur(radius=1.8))
    wdraw = ImageDraw.Draw(win_img)
    # Delicate leaded glass grid panes (warm dark-bronze lead cames)
    lead = (122, 76, 30)
    for gx_l in range(32, ww, 32):
        wdraw.line([(gx_l, 0), (gx_l, wh)], fill=lead, width=2)
    for gy_l in range(36, wh, 36):
        wdraw.line([(0, gy_l), (ww, gy_l)], fill=lead, width=2)
    # Soft backlit arch frame halo
    wdraw.rectangle([0, 0, ww - 1, wh - 1], outline=(108, 64, 24), width=5)
    imgs["window"] = art.packed_image("CrownGlass", Image.blend(
        win_img.resize((128, 192)), art.leaded_glass(), .87))

    return imgs


# ============================================================
# PBR MATERIAL FACTORY
# ============================================================
def _get_gltf_occlusion_group():
    grp = bpy.data.node_groups.get("glTF Material Output")
    if grp is None:
        grp = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        grp.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return grp


def make_pbr_mat(name, base_color, metallic=0.0, roughness=0.40, coat=0.0, coat_rough=0.12,
                 tex_img=None, rough_img=None, orm_img=None, normal_img=None, normal_strength=0.38,
                 emission=None, emission_img=None, emission_strength=0.0, double_sided=False):
    mat = bpy.data.materials.new(name=name)
    mat.diffuse_color = (*base_color, 1.0)
    mat.use_backface_culling = not double_sided
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness

    if tex_img is not None:
        t_node = nt.nodes.new("ShaderNodeTexImage")
        t_node.image = tex_img
        nt.links.new(t_node.outputs["Color"], bsdf.inputs["Base Color"])

    if orm_img is not None:
        o_node = nt.nodes.new("ShaderNodeTexImage")
        o_node.image = orm_img
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(o_node.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
        occ = nt.nodes.new("ShaderNodeGroup")
        occ.node_tree = _get_gltf_occlusion_group()
        nt.links.new(sep.outputs["Red"], occ.inputs["Occlusion"])
    elif rough_img is not None:
        r_node = nt.nodes.new("ShaderNodeTexImage")
        r_node.image = rough_img
        nt.links.new(r_node.outputs["Color"], bsdf.inputs["Roughness"])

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

    if emission_strength > 0.0 and "Emission Strength" in bsdf.inputs:
        bsdf.inputs["Emission Strength"].default_value = emission_strength
        if emission_img is not None:
            e_node = nt.nodes.new("ShaderNodeTexImage")
            e_node.image = emission_img
            nt.links.new(e_node.outputs["Color"], bsdf.inputs["Emission Color"])
        elif emission is not None:
            bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)

    return mat


# ============================================================
# UV-AWARE ARCHITECTURAL BMESH ACCUMULATOR (1 BUCKET = 1 DRAW CALL)
# ============================================================
class RichMeshBucket:
    """High-craft procedural mesh builder with intentional per-face UV mapping."""

    def __init__(self, name, material, origin=(0.0, 0.0, 0.0), default_uv_scale=0.65):
        self.name = name
        self.material = material
        self.origin = Vector(origin)
        self.default_uv_scale = default_uv_scale
        self.bm = bmesh.new()
        self.uv_layer = self.bm.loops.layers.uv.verify()

    def _to_local(self, pt):
        return Vector(pt) - self.origin

    def _face_uv(self, face, uvs):
        for loop, uv in zip(face.loops, uvs):
            loop[self.uv_layer].uv = uv

    def _auto_box_uv_face(self, face, scale=None):
        sc = self.default_uv_scale if scale is None else scale
        face.normal_update()
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for lp in face.loops:
            co = lp.vert.co
            if az >= ax and az >= ay:
                lp[self.uv_layer].uv = (co.x * sc, co.y * sc)
            elif ax >= ay and ax >= az:
                lp[self.uv_layer].uv = (co.y * sc, co.z * sc)
            else:
                lp[self.uv_layer].uv = (co.x * sc, co.z * sc)

    def add_box(self, center, size, rot_euler=(0.0, 0.0, 0.0), uv_mode="world",
                uv_scale=None, front_uv_rect=None, top_uv_rect=None):
        """uv_mode: 'world' (scaled tiling) or 'unit' (0..1 per face, ideal for carved panels/carpets)."""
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
        sc = self.default_uv_scale if uv_scale is None else uv_scale
        # Face order: bottom, top, front (-Y), back (+Y), right (+X), left (-X)
        specs = [
            ((0, 3, 2, 1), sx, sy, "bot"),
            ((4, 5, 6, 7), sx, sy, "top"),
            ((0, 1, 5, 4), sx, sz, "front"),
            ((2, 3, 7, 6), sx, sz, "back"),
            ((1, 2, 6, 5), sy, sz, "right"),
            ((3, 0, 4, 7), sy, sz, "left"),
        ]
        for q, fw, fh, tag in specs:
            f = self.bm.faces.new([vs[i] for i in q])
            f.smooth = False
            if tag == "front" and front_uv_rect is not None:
                u0, v0, u1, v1 = front_uv_rect
                self._face_uv(f, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)])
            elif tag == "top" and top_uv_rect is not None:
                u0, v0, u1, v1 = top_uv_rect
                self._face_uv(f, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)])
            elif uv_mode == "unit":
                self._face_uv(f, [(0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0)])
            else:
                self._face_uv(f, [(0.0, 0.0), (fw * sc, 0.0), (fw * sc, fh * sc), (0.0, fh * sc)])

    def add_cyl(self, p0, p1, r0, r1=None, sides=16, cap0=True, cap1=True,
                smooth_side=True, flute_amp=0.0, flute_count=0, uv_scale=None):
        if r1 is None:
            r1 = r0
        v0 = self._to_local(p0)
        v1 = self._to_local(p1)
        axis = v1 - v0
        length = axis.length
        if length < 1e-6:
            return
        sc = self.default_uv_scale if uv_scale is None else uv_scale
        rot = axis.normalized().to_track_quat("Z", "X").to_matrix().to_4x4()
        ring0, ring1 = [], []
        for s in range(sides):
            a = 2.0 * math.pi * s / sides
            flute = 1.0
            if flute_amp > 0.0 and flute_count > 0:
                flute = 1.0 - flute_amp * (0.5 - 0.5 * math.cos(flute_count * a))
            ca, sa = math.cos(a) * flute, math.sin(a) * flute
            ring0.append(self.bm.verts.new(v0 + (rot @ Vector((ca * r0, sa * r0, 0.0)))))
            ring1.append(self.bm.verts.new(v0 + (rot @ Vector((ca * r1, sa * r1, length)))))
        circ = 2.0 * math.pi * max(r0, r1) * sc
        vh = length * sc
        for s in range(sides):
            sn = (s + 1) % sides
            f = self.bm.faces.new([ring0[s], ring0[sn], ring1[sn], ring1[s]])
            f.smooth = smooth_side
            u0 = circ * s / sides
            u1 = circ * (s + 1) / sides
            self._face_uv(f, [(u0, 0.0), (u1, 0.0), (u1, vh), (u0, vh)])
        if cap0 and r0 > 1e-5:
            f0 = self.bm.faces.new(list(reversed(ring0)))
            f0.smooth = False
            self._auto_box_uv_face(f0, sc)
        if cap1 and r1 > 1e-5:
            f1 = self.bm.faces.new(ring1)
            f1.smooth = False
            self._auto_box_uv_face(f1, sc)

    def add_lathe(self, profile_rz, base_pos, segments=16, rot_euler=(0.0, 0.0, 0.0),
                  smooth=True, cap_ends=True, scale_xy=(1.0, 1.0)):
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._to_local(base_pos)) @ rot
        sx, sy = scale_xy
        rings = []
        z_vals = [p[1] for p in profile_rz]
        z_min, z_max = min(z_vals), max(z_vals)
        z_span = max(1e-4, z_max - z_min)
        for r, z in profile_rz:
            if r < 1e-5:
                v = self.bm.verts.new(mat @ Vector((0.0, 0.0, z)))
                rings.append(([v], (z - z_min) / z_span))
            else:
                ring = []
                for s in range(segments):
                    a = 2.0 * math.pi * s / segments
                    ring.append(self.bm.verts.new(mat @ Vector((math.cos(a) * r * sx, math.sin(a) * r * sy, z))))
                rings.append((ring, (z - z_min) / z_span))
        for i in range(len(rings) - 1):
            (rA, vA), (rB, vB) = rings[i], rings[i + 1]
            if len(rA) == 1 and len(rB) == 1:
                continue
            elif len(rA) == 1:
                for s in range(segments):
                    sn = (s + 1) % segments
                    f = self.bm.faces.new([rA[0], rB[s], rB[sn]])
                    f.smooth = smooth
                    self._face_uv(f, [(s / segments, vA), (s / segments, vB), ((s + 1) / segments, vB)])
            elif len(rB) == 1:
                for s in range(segments):
                    sn = (s + 1) % segments
                    f = self.bm.faces.new([rA[s], rA[sn], rB[0]])
                    f.smooth = smooth
                    self._face_uv(f, [(s / segments, vA), ((s + 1) / segments, vA), (s / segments, vB)])
            else:
                for s in range(segments):
                    sn = (s + 1) % segments
                    f = self.bm.faces.new([rA[s], rA[sn], rB[sn], rB[s]])
                    f.smooth = smooth
                    self._face_uv(f, [
                        (s / segments, vA), ((s + 1) / segments, vA),
                        ((s + 1) / segments, vB), (s / segments, vB),
                    ])
        if cap_ends:
            if len(rings[0][0]) > 2:
                f = self.bm.faces.new(list(reversed(rings[0][0])))
                f.smooth = False
                self._auto_box_uv_face(f)
            if len(rings[-1][0]) > 2:
                f = self.bm.faces.new(rings[-1][0])
                f.smooth = False
                self._auto_box_uv_face(f)

    def add_sphere(self, center, radius, segs=12, rings=8, scale=(1.0, 1.0, 1.0), rot_euler=(0.0, 0.0, 0.0)):
        sx, sy, sz = scale
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._to_local(center)) @ rot
        top_v = self.bm.verts.new(mat @ Vector((0.0, 0.0, radius * sz)))
        bot_v = self.bm.verts.new(mat @ Vector((0.0, 0.0, -radius * sz)))
        lat_rings = []
        for r_i in range(1, rings):
            phi = math.pi * r_i / rings
            sp, cp = math.sin(phi), math.cos(phi)
            ring = []
            for s in range(segs):
                a = 2.0 * math.pi * s / segs
                ring.append(self.bm.verts.new(mat @ Vector((
                    math.cos(a) * sp * radius * sx,
                    math.sin(a) * sp * radius * sy,
                    cp * radius * sz,
                ))))
            lat_rings.append((ring, 1.0 - r_i / rings))
        for s in range(segs):
            sn = (s + 1) % segs
            f = self.bm.faces.new([top_v, lat_rings[0][0][s], lat_rings[0][0][sn]])
            f.smooth = True
            self._face_uv(f, [(s / segs, 1.0), (s / segs, lat_rings[0][1]), ((s + 1) / segs, lat_rings[0][1])])
        for r_i in range(len(lat_rings) - 1):
            rA, vA = lat_rings[r_i]
            rB, vB = lat_rings[r_i + 1]
            for s in range(segs):
                sn = (s + 1) % segs
                f = self.bm.faces.new([rA[s], rB[s], rB[sn], rA[sn]])
                f.smooth = True
                self._face_uv(f, [
                    (s / segs, vA), (s / segs, vB), ((s + 1) / segs, vB), ((s + 1) / segs, vA),
                ])
        for s in range(segs):
            sn = (s + 1) % segs
            f = self.bm.faces.new([bot_v, lat_rings[-1][0][sn], lat_rings[-1][0][s]])
            f.smooth = True
            self._face_uv(f, [(s / segs, 0.0), ((s + 1) / segs, lat_rings[-1][1]), (s / segs, lat_rings[-1][1])])

    def add_sweep_tube(self, pts, radius_x, radius_y=None, sides=8, closed=False, smooth=True):
        if radius_y is None:
            radius_y = radius_x
        n = len(pts)
        if n < 2:
            return
        local_pts = [self._to_local(p) for p in pts]
        rings = []
        prev_n = None
        cum_len = [0.0]
        for i in range(1, n):
            cum_len.append(cum_len[-1] + (local_pts[i] - local_pts[i - 1]).length)
        for i, p in enumerate(local_pts):
            if closed:
                t = (local_pts[(i + 1) % n] - local_pts[(i - 1) % n]).normalized()
            elif i == 0:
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
            ring = []
            for s in range(sides):
                a = 2.0 * math.pi * s / sides
                offset = normal * (math.cos(a) * radius_x) + b * (math.sin(a) * radius_y)
                ring.append(self.bm.verts.new(p + offset))
            rings.append(ring)
        count = n if closed else n - 1
        sc = self.default_uv_scale
        for i in range(count):
            rA = rings[i]
            rB = rings[(i + 1) % n]
            vA = cum_len[i] * sc
            vB = (cum_len[(i + 1) % n] if i + 1 < n else cum_len[-1] + 0.1) * sc
            for s in range(sides):
                sn = (s + 1) % sides
                f = self.bm.faces.new([rA[s], rA[sn], rB[sn], rB[s]])
                f.smooth = smooth
                self._face_uv(f, [(s / sides, vA), ((s + 1) / sides, vA), ((s + 1) / sides, vB), (s / sides, vB)])
        if not closed:
            f0 = self.bm.faces.new(list(reversed(rings[0])))
            f0.smooth = False
            self._auto_box_uv_face(f0)
            f1 = self.bm.faces.new(rings[-1])
            f1.smooth = False
            self._auto_box_uv_face(f1)

    def add_arc_band(self, r_in, r_out, z_bot, z_top, th_start_deg, th_end_deg,
                     segs=28, smooth_curve=True, uv_scale=None, panel_repeat_u=None):
        """Curved arc band with clean arc-length UVs (or exact panel repeat UVs)."""
        sc = self.default_uv_scale if uv_scale is None else uv_scale
        arc_len = abs(math.radians(th_end_deg - th_start_deg)) * r_in
        h = z_top - z_bot
        rings = []
        for i in range(segs + 1):
            t = i / segs
            th = th_start_deg + (th_end_deg - th_start_deg) * t
            xi, yi = arc_xy(r_in, th)
            xo, yo = arc_xy(r_out, th)
            u = (panel_repeat_u * t) if panel_repeat_u is not None else (arc_len * t * sc)
            rings.append(([
                self.bm.verts.new(self._to_local((xi, yi, z_bot))),
                self.bm.verts.new(self._to_local((xo, yo, z_bot))),
                self.bm.verts.new(self._to_local((xo, yo, z_top))),
                self.bm.verts.new(self._to_local((xi, yi, z_top))),
            ], u))
        v_top = 1.0 if panel_repeat_u is not None else (h * sc)
        d_uv = (r_out - r_in) * sc
        for i in range(segs):
            (a, u0), (b, u1) = rings[i], rings[i + 1]
            f_in = self.bm.faces.new([a[0], a[3], b[3], b[0]])
            f_out = self.bm.faces.new([a[1], b[1], b[2], a[2]])
            f_bot = self.bm.faces.new([a[0], b[0], b[1], a[1]])
            f_top = self.bm.faces.new([a[3], a[2], b[2], b[3]])
            f_in.smooth = smooth_curve
            f_out.smooth = smooth_curve
            f_bot.smooth = False
            f_top.smooth = False
            self._face_uv(f_in, [(u0, 0.0), (u0, v_top), (u1, v_top), (u1, 0.0)])
            self._face_uv(f_out, [(u0, 0.0), (u1, 0.0), (u1, v_top), (u0, v_top)])
            self._face_uv(f_bot, [(u0, 0.0), (u1, 0.0), (u1, d_uv), (u0, d_uv)])
            self._face_uv(f_top, [(u0, 0.0), (u0, d_uv), (u1, d_uv), (u1, 0.0)])
        fc0 = self.bm.faces.new([rings[0][0][0], rings[0][0][1], rings[0][0][2], rings[0][0][3]])
        fc1 = self.bm.faces.new([rings[-1][0][0], rings[-1][0][3], rings[-1][0][2], rings[-1][0][1]])
        fc0.smooth = False
        fc1.smooth = False
        self._auto_box_uv_face(fc0, sc)
        self._auto_box_uv_face(fc1, sc)

    def add_arc_profile_sweep(self, profile_rz, th_start_deg, th_end_deg, segs=32, smooth=False):
        """Sweeps a closed 2D (radius, z) molding profile along the rotunda arc."""
        m = len(profile_rz)
        sc = self.default_uv_scale
        avg_r = sum(p[0] for p in profile_rz) / m
        arc_len = abs(math.radians(th_end_deg - th_start_deg)) * avg_r
        p_dist = [0.0]
        for j in range(1, m + 1):
            a = profile_rz[j - 1]
            b = profile_rz[j % m]
            p_dist.append(p_dist[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
        rings = []
        for i in range(segs + 1):
            t = i / segs
            th = th_start_deg + (th_end_deg - th_start_deg) * t
            ring = []
            for r, z in profile_rz:
                x, y = arc_xy(r, th)
                ring.append(self.bm.verts.new(self._to_local((x, y, z))))
            rings.append((ring, arc_len * t * sc))
        for i in range(segs):
            (rA, u0), (rB, u1) = rings[i], rings[i + 1]
            for j in range(m):
                jn = (j + 1) % m
                f = self.bm.faces.new([rA[j], rA[jn], rB[jn], rB[j]])
                f.smooth = smooth
                v0, v1 = p_dist[j] * sc, p_dist[j + 1] * sc
                self._face_uv(f, [(u0, v0), (u0, v1), (u1, v1), (u1, v0)])
        f0 = self.bm.faces.new(list(reversed(rings[0][0])))
        f1 = self.bm.faces.new(rings[-1][0])
        f0.smooth = False
        f1.smooth = False
        self._auto_box_uv_face(f0, sc)
        self._auto_box_uv_face(f1, sc)

    def add_book_group(self, r_front, r_back, z_bot, height, th1, th2,
                       u_start=0.0, u_span=0.35, row_idx=0, tilt_deg=0.0):
        """Creates a crisp curved antique book cluster:
        - Front face (-r_front facing stage) maps to embossed leather book spines (v in [0.145..0.568] or [0.574..0.996])
        - Top & sides map to gilded aged parchment page-edge strip (v in [0.01..0.13])!"""
        # UV v-range for leather spine row (PIL y=0..218 -> UV v=0.574..1.0; PIL y=220..438 -> UV v=0.145..0.570)
        if row_idx % 2 == 0:
            v_bot, v_top = 0.576, 0.994
        else:
            v_bot, v_top = 0.148, 0.566
        # Page-edge strip at bottom of texture (UV v=0.01..0.125)
        vp0, vp1 = 0.012, 0.124

        tm = 0.5 * (th1 + th2)
        dth = th2 - th1
        # Optional slight lean of outer edge for organic hand-shelved look
        shift_th = math.degrees(math.tan(math.radians(tilt_deg)) * height / max(1.0, r_front)) if abs(tilt_deg) > 0.1 else 0.0
        th1_t = th1 + shift_th
        th2_t = th2 + shift_th

        # 8 corners: bottom(front1, front2, back2, back1), top(front1, front2, back2, back1)
        x_fb1, y_fb1 = arc_xy(r_front, th1)
        x_fb2, y_fb2 = arc_xy(r_front, th2)
        x_bb2, y_bb2 = arc_xy(r_back, th2)
        x_bb1, y_bb1 = arc_xy(r_back, th1)

        x_ft1, y_ft1 = arc_xy(r_front, th1_t)
        x_ft2, y_ft2 = arc_xy(r_front, th2_t)
        x_bt2, y_bt2 = arc_xy(r_back, th2_t)
        x_bt1, y_bt1 = arc_xy(r_back, th1_t)

        z_top = z_bot + height
        vs = [
            self.bm.verts.new(self._to_local((x_fb1, y_fb1, z_bot))),
            self.bm.verts.new(self._to_local((x_fb2, y_fb2, z_bot))),
            self.bm.verts.new(self._to_local((x_bb2, y_bb2, z_bot))),
            self.bm.verts.new(self._to_local((x_bb1, y_bb1, z_bot))),
            self.bm.verts.new(self._to_local((x_ft1, y_ft1, z_top))),
            self.bm.verts.new(self._to_local((x_ft2, y_ft2, z_top))),
            self.bm.verts.new(self._to_local((x_bt2, y_bt2, z_top))),
            self.bm.verts.new(self._to_local((x_bt1, y_bt1, z_top))),
        ]
        # Front spine face (faces stage center -Y)
        f_sp = self.bm.faces.new([vs[0], vs[4], vs[5], vs[1]])
        f_sp.smooth = False
        self._face_uv(f_sp, [(u_start, v_bot), (u_start, v_top), (u_start + u_span, v_top), (u_start + u_span, v_bot)])
        # Top parchment page-edge face
        f_tp = self.bm.faces.new([vs[4], vs[7], vs[6], vs[5]])
        f_tp.smooth = False
        self._face_uv(f_tp, [(0.05, vp0), (0.05, vp1), (0.95, vp1), (0.95, vp0)])
        # Left & right leather covers / page sides
        f_lt = self.bm.faces.new([vs[3], vs[0], vs[4], vs[7]])
        f_lt.smooth = False
        self._face_uv(f_lt, [(u_start, v_bot), (u_start + 0.04, v_bot), (u_start + 0.04, v_top), (u_start, v_top)])
        f_rt = self.bm.faces.new([vs[1], vs[2], vs[6], vs[5]])
        f_rt.smooth = False
        self._face_uv(f_rt, [(u_start + u_span - 0.04, v_bot), (u_start + u_span, v_bot), (u_start + u_span, v_top), (u_start + u_span - 0.04, v_top)])

    def add_torus(self, center, major_r, minor_r, major_segs=24, minor_segs=8,
                  rot_euler=(0.0, 0.0, 0.0), start_rad=0.0, end_rad=2.0 * math.pi):
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._to_local(center)) @ rot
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
            for j in range(minor_segs):
                jn = (j + 1) % minor_segs
                f = self.bm.faces.new([rA[j], rB[j], rB[jn], rA[jn]])
                f.smooth = True
                self._face_uv(f, [
                    (i / major_segs, j / minor_segs),
                    ((i + 1) / major_segs, j / minor_segs),
                    ((i + 1) / major_segs, (j + 1) / minor_segs),
                    (i / major_segs, (j + 1) / minor_segs),
                ])
        if not closed:
            f0 = self.bm.faces.new(list(reversed(rings[0])))
            f1 = self.bm.faces.new(rings[-1])
            f0.smooth = False
            f1.smooth = False
            self._auto_box_uv_face(f0)
            self._auto_box_uv_face(f1)

    def add_semicircle_arch(self, r_arc, th1_deg, th2_deg, z_spring, arch_h,
                            thickness_r=0.20, thickness_z=0.18, steps=14, sides=8):
        th_mid = 0.5 * (th1_deg + th2_deg)
        half_span = 0.5 * (th2_deg - th1_deg)
        pts = []
        for i in range(steps + 1):
            ang = math.pi * (1.0 - i / steps)
            th = th_mid + half_span * math.cos(ang)
            z = z_spring + arch_h * math.sin(ang)
            x, y = arc_xy(r_arc, th)
            pts.append((x, y, z))
        self.add_sweep_tube(pts, thickness_r * 0.5, thickness_z * 0.5, sides=sides, closed=False, smooth=True)

    def add_arched_window_pane(self, r_arc, th_center, half_w, z_bot, z_spring, z_top, depth=0.06):
        """Arched clerestory backlit glass pane with crisp (0..1, 0..1) UV mapping for stained-glass glow."""
        xc, yc = arc_xy(r_arc, th_center)
        rz = arc_tangent_rot_z(th_center)
        rot = Euler((0.0, 0.0, rz), "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._to_local((xc, yc, 0.0))) @ rot
        hy = depth * 0.5
        arch_segs = 10
        pts_2d = [(-half_w, z_bot), (half_w, z_bot)]
        for i in range(arch_segs + 1):
            ang = math.pi * (i / arch_segs)
            px = half_w * math.cos(ang)
            pz = z_spring + (z_top - z_spring) * math.sin(ang)
            pts_2d.append((px, pz))
        v_front = [self.bm.verts.new(mat @ Vector((px, -hy, pz))) for px, pz in pts_2d]
        v_back = [self.bm.verts.new(mat @ Vector((px, +hy, pz))) for px, pz in pts_2d]
        ff = self.bm.faces.new(v_front)
        fb = self.bm.faces.new(list(reversed(v_back)))
        ff.smooth = False
        fb.smooth = False
        h_tot = max(1e-4, z_top - z_bot)
        uv_f = [((px / (2.0 * half_w)) + 0.5, (pz - z_bot) / h_tot) for px, pz in pts_2d]
        self._face_uv(ff, uv_f)
        self._face_uv(fb, list(reversed(uv_f)))
        n = len(pts_2d)
        for i in range(n):
            inext = (i + 1) % n
            fs = self.bm.faces.new([v_front[i], v_back[i], v_back[inext], v_front[inext]])
            fs.smooth = False
            self._auto_box_uv_face(fs)

    def add_open_book_pages(self, center, width, height, rot_euler=(0.0, 0.0, 0.0), arch_h=0.024):
        """Curved open double-page illuminated music score mesh with exact 0..1 UVs!"""
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._to_local(center)) @ rot
        segs_x = 12
        hy = height * 0.5
        thick = 0.012
        top_row0, top_row1 = [], []
        bot_row0, bot_row1 = [], []
        for i in range(segs_x + 1):
            u = i / segs_x
            px = (u - 0.5) * width
            # Realistic double-page page-arch profile: dips cleanly at center gutter (u=0.5)!
            half_u = abs(u - 0.5) * 2.0  # 0 at center spine, 1 at outer page edge
            pz = arch_h * math.sin(half_u * math.pi * 0.88)
            top_row0.append(self.bm.verts.new(mat @ Vector((px, -hy, pz + thick))))
            top_row1.append(self.bm.verts.new(mat @ Vector((px, +hy, pz + thick))))
            bot_row0.append(self.bm.verts.new(mat @ Vector((px, -hy, pz))))
            bot_row1.append(self.bm.verts.new(mat @ Vector((px, +hy, pz))))
        for i in range(segs_x):
            u0, u1 = i / segs_x, (i + 1) / segs_x
            # Top readable score page surface (facing camera/up)
            ft = self.bm.faces.new([top_row0[i], top_row0[i + 1], top_row1[i + 1], top_row1[i]])
            ft.smooth = True
            self._face_uv(ft, [(u0, 0.0), (u1, 0.0), (u1, 1.0), (u0, 1.0)])
            # Underside & front/back thin page stack rims
            fb = self.bm.faces.new([bot_row0[i], bot_row1[i], bot_row1[i + 1], bot_row0[i + 1]])
            fb.smooth = False
            self._face_uv(fb, [(0.02, 0.02), (0.02, 0.08), (0.08, 0.08), (0.08, 0.02)])
            ff = self.bm.faces.new([bot_row0[i], bot_row0[i + 1], top_row0[i + 1], top_row0[i]])
            ff.smooth = False
            self._face_uv(ff, [(0.02, 0.02), (0.08, 0.02), (0.08, 0.06), (0.02, 0.06)])
            fk = self.bm.faces.new([bot_row1[i + 1], bot_row1[i], top_row1[i], top_row1[i + 1]])
            fk.smooth = False
            self._face_uv(fk, [(0.02, 0.02), (0.08, 0.02), (0.08, 0.06), (0.02, 0.06)])

    def add_flame(self, base_pos, radius=0.036, height=0.145, segs=8):
        prof = [
            (0.0, 0.0),
            (radius * 1.00, height * 0.34),
            (radius * 0.46, height * 0.73),
            (0.0, height),
        ]
        self.add_lathe(prof, base_pos, segments=segs, smooth=True, cap_ends=False)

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


# ============================================================
# SCULPTURAL ARCHITECTURAL COMPONENT BUILDERS
# ============================================================
def build_corinthian_capital(b_gld, x, y, z_base, rz, scale=1.0):
    """Sculpted Baroque Corinthian capital (compact flared bell + stepped abacus)."""
    s = scale
    b_gld.add_lathe([
        (0.20 * s, 0.00),
        (0.24 * s, 0.06 * s),
        (0.32 * s, 0.28 * s),
        (0.35 * s, 0.37 * s),
    ], (x, y, z_base), segments=6, smooth=True, cap_ends=False)
    b_gld.add_box((x, y, z_base + 0.42 * s), (0.66 * s, 0.66 * s, 0.08 * s), (0, 0, rz))


def build_baroque_cartouche(b_gld, r_pos, th_deg, z_center, scale=1.0):
    """Ornate gilded Baroque medallion crest crowning each bay arch."""
    x, y = arc_xy(r_pos, th_deg)
    rz = arc_tangent_rot_z(th_deg)
    rot = Euler((0.0, 0.0, rz), "XYZ").to_matrix()
    c = Vector((x, y, z_center))
    s = scale
    b_gld.add_torus(c, 0.17 * s, 0.032 * s, major_segs=6, minor_segs=3, rot_euler=(math.pi * 0.5, 0.0, rz))
    b_gld.add_box(c + rot @ Vector((0, -0.02 * s, 0)), (0.14 * s, 0.07 * s, 0.19 * s), (0, 0, rz))
    b_gld.add_box(c + rot @ Vector((0, -0.02 * s, 0.02 * s)), (0.64 * s, 0.045 * s, 0.055 * s), (0, 0, rz))


def build_wall_sconce(b_gld, b_wax, b_scn, x, y, z_mid, rz, scale=1.0):
    """Ornate 3-branch gilded bronze Baroque wall sconce with curved arms, wax tapers & flames."""
    rot = Euler((0.0, 0.0, rz), "XYZ").to_matrix()
    base = Vector((x, y, z_mid))
    s = scale
    b_gld.add_box(base, (0.13 * s, 0.055 * s, 0.32 * s), (0, 0, rz))
    branches = [(-0.19 * s, -0.20 * s, 0.04 * s), (0.0, -0.24 * s, 0.10 * s), (+0.19 * s, -0.20 * s, 0.04 * s)]
    for bx, by, bz in branches:
        p0 = base + rot @ Vector((bx * 0.15, -0.02 * s, -0.04 * s))
        p3 = base + rot @ Vector((bx, by, bz))
        b_gld.add_cyl(p0, p3, 0.015 * s, 0.013 * s, sides=3, cap0=False, cap1=False)
        b_gld.add_cyl(p3 + Vector((0, 0, -0.022 * s)), p3 + Vector((0, 0, 0.014 * s)), 0.020 * s, 0.046 * s, sides=4, cap0=False)
        taper_h = 0.175 * s
        b_wax.add_cyl(p3 + Vector((0, 0, 0.008 * s)), p3 + Vector((0, 0, 0.008 * s + taper_h)),
                      0.018 * s, 0.015 * s, sides=4, cap0=False, smooth_side=True)
        b_scn.add_flame(p3 + Vector((0, 0, taper_h - 0.002 * s)), radius=0.034 * s, height=0.140 * s, segs=4)


def build_classical_marble_bust(b_mrb, center, rz, scale=1.0):
    """Anatomical sculpted classical composer marble bust (socle, draped torso, head, Baroque wig)."""
    rot = Euler((0.0, 0.0, rz), "XYZ").to_matrix()
    base = Vector(center)
    s = scale

    # 1. Turned circular classical socle base
    b_mrb.add_lathe([
        (0.145 * s, 0.00), (0.155 * s, 0.03 * s), (0.115 * s, 0.07 * s),
        (0.088 * s, 0.13 * s), (0.112 * s, 0.17 * s), (0.095 * s, 0.19 * s),
    ], base, segments=10, smooth=True)

    # 2. Broad draped classical shoulders & sculpted chest torso (oval wider along X)
    b_mrb.add_lathe([
        (0.105 * s, 0.18 * s), (0.205 * s, 0.25 * s), (0.275 * s, 0.34 * s),
        (0.285 * s, 0.43 * s), (0.245 * s, 0.50 * s), (0.125 * s, 0.54 * s),
    ], base, segments=10, rot_euler=(0, 0, rz), smooth=True, scale_xy=(1.08, 0.66))

    # Diagonal toga drapery folds across chest for authentic sculptural light catch
    for fold_z, fold_r in ((0.33 * s, 0.028 * s), (0.40 * s, 0.024 * s)):
        pts = [
            base + rot @ Vector((-0.24 * s, -0.11 * s, fold_z + 0.08 * s)),
            base + rot @ Vector((-0.08 * s, -0.17 * s, fold_z + 0.01 * s)),
            base + rot @ Vector((+0.10 * s, -0.16 * s, fold_z - 0.04 * s)),
            base + rot @ Vector((+0.24 * s, -0.10 * s, fold_z - 0.02 * s)),
        ]
        b_mrb.add_sweep_tube(pts, fold_r, fold_r * 0.72, sides=5, smooth=True)

    # 3. Graceful neck & sculpted ovoid classical head (slight noble turn)
    b_mrb.add_cyl(base + Vector((0, 0, 0.51 * s)), base + Vector((0, 0, 0.64 * s)),
                  0.074 * s, 0.066 * s, sides=8)
    head_c = base + Vector((0, 0, 0.75 * s))
    b_mrb.add_sphere(head_c, 0.132 * s, segs=10, rings=7, scale=(0.86, 0.98, 1.18), rot_euler=(0.06, 0.0, rz))
    # Classical brow ridge, nose bridge & chin prominence facing -Y (toward hall)
    b_mrb.add_sphere(head_c + rot @ Vector((0, -0.118 * s, -0.015 * s)), 0.028 * s, segs=6, rings=5, scale=(0.65, 1.15, 1.55), rot_euler=(0, 0, rz))
    b_mrb.add_sphere(head_c + rot @ Vector((0, -0.102 * s, -0.108 * s)), 0.036 * s, segs=6, rings=5, scale=(1.15, 0.85, 0.90), rot_euler=(0, 0, rz))
    b_mrb.add_sphere(head_c + rot @ Vector((0, -0.098 * s, +0.055 * s)), 0.052 * s, segs=8, rings=5, scale=(1.65, 0.72, 0.55), rot_euler=(0, 0, rz))

    # 4. Flowing Baroque composer curls / powdered wig framing temples & shoulders!
    for sgn in (-1.0, 1.0):
        wig_pts = [
            head_c + rot @ Vector((sgn * 0.05 * s, -0.04 * s, +0.135 * s)),
            head_c + rot @ Vector((sgn * 0.125 * s, -0.02 * s, +0.075 * s)),
            head_c + rot @ Vector((sgn * 0.145 * s, +0.01 * s, -0.025 * s)),
            head_c + rot @ Vector((sgn * 0.135 * s, +0.02 * s, -0.125 * s)),
            head_c + rot @ Vector((sgn * 0.155 * s, -0.01 * s, -0.195 * s)),
        ]
        b_mrb.add_sweep_tube(wig_pts, 0.054 * s, 0.046 * s, sides=7, smooth=True)
    # Crown hair waves at top/back of cranium
    b_mrb.add_sphere(head_c + rot @ Vector((0, +0.032 * s, +0.088 * s)), 0.122 * s, segs=12, rings=8, scale=(1.05, 0.95, 0.84), rot_euler=(0, 0, rz))


def build_armillary_sphere(b_wal, b_pan, b_gld, x, y, z_floor, rz):
    """Museum-grade Baroque engraved brass armillary sphere on paneled pedestal + turned stand."""
    # Paneled walnut plinth pedestal
    b_wal.add_box((x, y, z_floor + 0.05), (0.52, 0.52, 0.10), (0, 0, rz))
    b_pan.add_box((x, y, z_floor + 0.36), (0.42, 0.42, 0.54), (0, 0, rz), uv_mode="unit")
    b_wal.add_box((x, y, z_floor + 0.65), (0.48, 0.48, 0.06), (0, 0, rz))
    b_gld.add_box((x, y, z_floor + 0.69), (0.50, 0.50, 0.03), (0, 0, rz))

    # Turned Baroque brass stand + semicircular meridian cradle
    z0 = z_floor + 0.705
    b_gld.add_lathe([
        (0.17, 0.00), (0.15, 0.04), (0.075, 0.09), (0.095, 0.14),
        (0.048, 0.21), (0.068, 0.27), (0.040, 0.32),
    ], (x, y, z0), segments=14, smooth=True)

    c = Vector((x, y, z0 + 0.64))
    rot = Euler((0.0, 0.0, rz), "XYZ").to_matrix()
    b_gld.add_torus(c, 0.335, 0.017, major_segs=12, minor_segs=4,
                    rot_euler=(math.pi * 0.5, 0.0, rz), start_rad=math.pi, end_rad=2.0 * math.pi)
    b_gld.add_torus(c, 0.315, 0.018, major_segs=14, minor_segs=4, rot_euler=(0.0, 0.0, rz))
    b_gld.add_torus(c, 0.300, 0.016, major_segs=14, minor_segs=4, rot_euler=(math.pi * 0.5, 0.0, rz))
    b_gld.add_torus(c, 0.285, 0.015, major_segs=14, minor_segs=4, rot_euler=(math.pi * 0.5, 0.0, rz + math.pi * 0.5))
    b_gld.add_torus(c, 0.268, 0.024, major_segs=14, minor_segs=4, rot_euler=(0.41, 0.28, rz))
    b_gld.add_torus(c, 0.225, 0.013, major_segs=12, minor_segs=4, rot_euler=(-0.52, 0.34, rz))
    ax_dir = rot @ Vector((0.36, -0.18, 0.91)).normalized()
    b_gld.add_cyl(c - ax_dir * 0.38, c + ax_dir * 0.42, 0.011, 0.008, sides=5)
    b_gld.add_sphere(c + ax_dir * 0.43, 0.026, segs=6, rings=4)
    b_gld.add_sphere(c, 0.068, segs=8, rings=5)


def build_antique_cello(b_wal, b_gld, x, y, z_floor, rz):
    """Sculpted varnished antique Baroque cello resting gracefully beside the left marble bust."""
    # Lean back gently toward the niche wall (+local Y)
    rot_e = (-0.18, 0.06, rz + 0.22)
    rot = Euler(rot_e, "XYZ").to_matrix()
    base = Vector((x, y, z_floor + 0.02))
    # Brass endpin resting solidly on plinth
    b_gld.add_cyl(base, base + rot @ Vector((0, 0, 0.26)), 0.010, 0.014, sides=6)
    # Sculpted figure-8 cello soundbox (lower bout + pinched C-waist + upper bout)
    b_wal.add_sphere(base + rot @ Vector((0, 0, 0.47)), 0.215, segs=14, rings=8, scale=(1.05, 0.34, 1.18), rot_euler=rot_e)
    b_wal.add_sphere(base + rot @ Vector((0, 0, 0.68)), 0.135, segs=12, rings=6, scale=(0.95, 0.42, 0.85), rot_euler=rot_e)
    b_wal.add_sphere(base + rot @ Vector((0, 0, 0.84)), 0.168, segs=14, rings=8, scale=(1.02, 0.36, 1.02), rot_euler=rot_e)
    # Gilded maple bridge, tailpiece, neck, scroll pegbox & 4 gleaming strings
    b_gld.add_box(base + rot @ Vector((0, -0.072, 0.43)), (0.045, 0.014, 0.18), rot_e)
    b_gld.add_box(base + rot @ Vector((0, -0.088, 0.62)), (0.085, 0.036, 0.022), rot_e)
    b_wal.add_cyl(base + rot @ Vector((0, -0.015, 0.96)), base + rot @ Vector((0, -0.015, 1.38)), 0.024, 0.019, sides=8)
    b_wal.add_sphere(base + rot @ Vector((0, -0.010, 1.43)), 0.038, segs=8, rings=6, scale=(0.85, 1.15, 1.25), rot_euler=rot_e)
    for sx in (-0.018, -0.006, 0.006, 0.018):
        p0 = base + rot @ Vector((sx, -0.082, 0.48))
        p1 = base + rot @ Vector((sx * 0.6, -0.042, 1.34))
        b_gld.add_cyl(p0, p1, 0.004, 0.004, sides=4)


def build_carved_reading_lectern(b_wal, b_gld, b_prc, x, y, z_floor, rz):
    """Carved Baroque walnut music/reading lectern with curved open illuminated parchment score."""
    rot = Euler((0.0, 0.0, rz), "XYZ").to_matrix()
    # Stepped carved tripod/octagonal base + gilded trim collars
    b_wal.add_lathe([
        (0.32, 0.00), (0.31, 0.05), (0.24, 0.11), (0.14, 0.18),
        (0.085, 0.25), (0.072, 0.56), (0.110, 0.65), (0.068, 0.74), (0.095, 0.94),
    ], (x, y, z_floor), segments=12, smooth=True)
    b_gld.add_lathe([(0.33, 0.02), (0.33, 0.06)], (x, y, z_floor), segments=12)
    b_gld.add_lathe([(0.118, 0.63), (0.125, 0.66), (0.118, 0.69)], (x, y, z_floor), segments=12)
    # 3 curved Baroque scroll feet at base
    for k in range(3):
        a = rz + 2.0 * math.pi * k / 3.0
        ca, sa = math.cos(a), math.sin(a)
        b_gld.add_sweep_tube([
            (x + ca * 0.14, y + sa * 0.14, z_floor + 0.18),
            (x + ca * 0.26, y + sa * 0.26, z_floor + 0.09),
            (x + ca * 0.34, y + sa * 0.34, z_floor + 0.02),
        ], 0.026, 0.022, sides=5, smooth=True)

    # Sloped carved walnut reading desk (tilted 28 deg toward camera/stage!)
    desk_c = Vector((x, y, z_floor + 1.04))
    tilt = 0.46  # ~26 deg toward local -Y (facing stage/camera)
    desk_rot = (tilt, 0.0, rz)
    desk_m = Euler(desk_rot, "XYZ").to_matrix()
    b_wal.add_box(desk_c, (0.76, 0.48, 0.045), desk_rot)
    # Gilded frame trim & lower book-stop lip
    b_gld.add_box(desk_c + desk_m @ Vector((0, -0.22, 0.032)), (0.78, 0.036, 0.042), desk_rot)
    b_gld.add_box(desk_c + desk_m @ Vector((0, +0.23, 0.022)), (0.78, 0.028, 0.028), desk_rot)
    # Curved open illuminated double-page Baroque music score!
    b_prc.add_open_book_pages(desk_c + desk_m @ Vector((0, 0.01, 0.026)), 0.64, 0.40, desk_rot, arch_h=0.028)


def build_scrolled_balustrade_bay(b_gld, r_rail, th1, th2, z_bot, z_top):
    """Baroque gilded wrought-iron balustrade bay with delicate lyre chevrons & rosettes."""
    n_panels = max(2, int(round(abs(th2 - th1) / 14.0)))
    z_mid = 0.5 * (z_bot + z_top)
    hh = 0.5 * (z_top - z_bot)

    for pi in range(n_panels):
        ta = th1 + (th2 - th1) * (pi / n_panels)
        tb = th1 + (th2 - th1) * ((pi + 1) / n_panels)
        tm = 0.5 * (ta + tb)
        xa, ya = arc_xy(r_rail, ta)
        b_gld.add_cyl((xa, ya, z_bot), (xa, ya, z_top), 0.015, 0.015, sides=4, cap0=False, cap1=False)
        for sgn in (-1.0, 1.0):
            p0 = (*arc_xy(r_rail, tm), z_bot + 0.04)
            p1 = (*arc_xy(r_rail, tm + sgn * (tb - ta) * 0.42), z_mid)
            p2 = (*arc_xy(r_rail, tm), z_top - 0.04)
            b_gld.add_cyl(p0, p1, 0.012, 0.012, sides=3, cap0=False, cap1=False)
            b_gld.add_cyl(p1, p2, 0.012, 0.012, sides=3, cap0=False, cap1=False)
        xm, ym = arc_xy(r_rail, tm)
        rz = arc_tangent_rot_z(tm)
        b_gld.add_torus((xm, ym, z_mid), hh * 0.34, 0.014, major_segs=6, minor_segs=3,
                        rot_euler=(math.pi * 0.5, 0.0, rz))


def build_spiral_staircase(b_wal, b_gld, b_crp, sign, z_balcony=2.42):
    """Symmetrical grand curved Baroque spiral staircase sweeping up onto the 2nd-floor balcony."""
    cx, cy = arc_xy(7.72, sign * 45.5)

    b_gld.add_cyl((cx, cy, SKIRT_Z), (cx, cy, z_balcony + 0.72), 0.105, 0.095, sides=8, cap0=False, cap1=False)
    b_gld.add_lathe([(0.16, 0.0), (0.14, 0.10), (0.11, 0.18)], (cx, cy, FLOOR_Z + 0.02), segments=8)
    b_gld.add_sphere((cx, cy, z_balcony + 0.84), 0.125, segs=8, rings=5)

    n_steps = 11
    r_inner = 0.12
    r_outer = 1.12
    outer_str_pts = []
    outer_rail_pts = []
    outer_mid_pts = []

    for si in range(n_steps):
        u = si / (n_steps - 1)
        z_st = 0.06 + u * (z_balcony - 0.08)
        ang = math.radians(-75.0 - u * 140.0) if sign > 0 else math.radians(-105.0 + u * 140.0)
        ca, sa = math.cos(ang), math.sin(ang)
        rm = 0.5 * (r_inner + r_outer)
        tx, ty = cx + ca * rm, cy + sa * rm
        b_wal.add_box((tx, ty, z_st), (r_outer - r_inner, 0.38, 0.068), (0.0, 0.0, ang))
        b_gld.add_box((tx, ty, z_st - 0.036), (r_outer - r_inner + 0.02, 0.39, 0.016), (0.0, 0.0, ang))
        b_crp.add_box((tx, ty, z_st + 0.038), (0.64, 0.35, 0.014), (0.0, 0.0, ang), uv_mode="unit")

        rx, ry = cx + ca * r_outer, cy + sa * r_outer
        outer_str_pts.append((rx, ry, z_st - 0.02))
        outer_mid_pts.append((rx, ry, z_st + 0.38))
        outer_rail_pts.append((rx, ry, z_st + 0.78))

        b_gld.add_cyl((rx, ry, z_st - 0.02), (rx, ry, z_st + 0.78), 0.016, 0.014, sides=4, cap0=False, cap1=False)
        if si > 0 and si % 2 == 1:
            prev_s = Vector(outer_str_pts[si - 1])
            curr_r = Vector(outer_rail_pts[si])
            mid_c = (prev_s + curr_r) * 0.5 + Vector((0, 0, 0.04))
            b_gld.add_sweep_tube([prev_s + Vector((0, 0, 0.10)), mid_c, curr_r - Vector((0, 0, 0.10))],
                                 0.012, 0.012, sides=3, smooth=True)

    b_gld.add_sweep_tube(outer_str_pts, 0.058, 0.095, sides=4, smooth=True)
    b_gld.add_sweep_tube(outer_rail_pts, 0.034, 0.028, sides=5, smooth=True)
    b_gld.add_sweep_tube(outer_mid_pts, 0.014, 0.014, sides=3, smooth=True)

    bx0, by0, bz0 = outer_str_pts[0]
    b_gld.add_cyl((bx0, by0, SKIRT_Z), (bx0, by0, bz0 + 0.92), 0.068, 0.055, sides=7, cap0=False, cap1=False)
    b_gld.add_sphere((bx0, by0, bz0 + 0.99), 0.085, segs=7, rings=5)

    bx1, by1, bz1 = outer_str_pts[-1]
    b_gld.add_cyl((bx1, by1, z_balcony - 0.12), (bx1, by1, z_balcony + 0.76), 0.064, 0.054, sides=7, cap0=False, cap1=False)
    b_gld.add_sphere((bx1, by1, z_balcony + 0.83), 0.082, segs=7, rings=5)


# ============================================================
# MAIN SCENE BUILDER
# ============================================================
def clear_scene():
    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)
    for col in (bpy.data.meshes, bpy.data.materials, bpy.data.lights, bpy.data.cameras, bpy.data.worlds):
        for item in list(col):
            if item.users == 0:
                col.remove(item)
    for img in list(bpy.data.images):
        if img.users == 0 and img.name not in ("Render Result", "Viewer Node"):
            bpy.data.images.remove(img)


def build_baroque_library_scene():
    clear_scene()
    imgs = generate_baroque_textures()

    # 10 Curated Museum-Grade Materials (= 10 Draw Calls!)
    m_walnut = make_pbr_mat(
        "Mat_BaroqueWalnut", (0.24, 0.13, 0.07), metallic=0.04, roughness=0.33,
        coat=0.32, coat_rough=0.14, tex_img=imgs["walnut"],
        orm_img=imgs["walnut_orm"], normal_img=imgs["walnut_nrm"], normal_strength=0.36,
    )
    m_panel = make_pbr_mat(
        "Mat_WalnutCarvedPanel", (0.20, 0.11, 0.06), metallic=0.06, roughness=0.34,
        coat=0.28, coat_rough=0.16, tex_img=imgs["panel"],
        orm_img=imgs["walnut_orm"], normal_img=imgs["walnut_nrm"], normal_strength=0.30,
    )
    m_gold = make_pbr_mat(
        "Mat_BaroqueGildedGold", (0.90, 0.70, 0.28), metallic=0.90, roughness=0.22,
    )
    m_books = make_pbr_mat(
        "Mat_AntiqueBookSpines", (0.48, 0.28, 0.18), metallic=0.08, roughness=0.52,
        coat=0.12, coat_rough=0.30, tex_img=imgs["books"],
    )
    m_carpet = make_pbr_mat(
        "Mat_CrimsonRunner", (0.46, 0.06, 0.08), metallic=0.02, roughness=0.80,
        tex_img=imgs["carpet"],
    )
    m_marble = make_pbr_mat(
        "Mat_ClassicalMarble", (0.88, 0.84, 0.76), metallic=0.02, roughness=0.28,
        coat=0.22, coat_rough=0.14, tex_img=imgs["marble"],
    )
    m_score = make_pbr_mat(
        "Mat_IlluminatedScore", (0.94, 0.88, 0.75), metallic=0.0, roughness=0.56,
        tex_img=imgs["score"], emission=(0.90, 0.74, 0.44), emission_strength=0.18,
    )
    m_wax = make_pbr_mat(
        "Mat_IvoryWaxTaper", (0.96, 0.90, 0.76), metallic=0.0, roughness=0.36,
        emission=(1.0, 0.70, 0.30), emission_strength=0.30,
    )
    m_win = make_pbr_mat(
        "Mat_ClerestorySunGlass", (1.0, 0.86, 0.52), metallic=0.02, roughness=0.14,
        tex_img=imgs["window"], emission_img=imgs["window"], emission_strength=1.23,
    )
    m_flame = make_pbr_mat(
        "Mat_CandleFlameGlow", (1.0, 0.92, 0.65), metallic=0.0, roughness=0.12,
        emission=(1.0, 0.68, 0.22), emission_strength=3.80,
    )

    # 10 Mesh Buckets (preserving exact animated node names: ClerestoryWindows & LibrarySconces!)
    b_wal = RichMeshBucket("LibraryWalnutArch", m_walnut, default_uv_scale=0.55)
    b_pan = RichMeshBucket("LibraryDarkPanels", m_panel, default_uv_scale=0.50)
    b_gld = RichMeshBucket("LibraryGildedBronze", m_gold, default_uv_scale=1.0)
    b_bks = RichMeshBucket("LibraryAntiqueBooks", m_books, default_uv_scale=1.0)
    b_crp = RichMeshBucket("LibraryCrimsonCarpet", m_carpet, default_uv_scale=1.0)
    b_mrb = RichMeshBucket("LibraryMarbleBusts", m_marble, default_uv_scale=1.0)
    b_prc = RichMeshBucket("LibraryOpenScores", m_score, default_uv_scale=1.0)
    b_wax = RichMeshBucket("LibraryWaxTapers", m_wax, default_uv_scale=1.0)
    # Exact animated nodes required by js/stage/stage-venues.js
    b_win = RichMeshBucket("ClerestoryWindows", m_win, origin=(0.0, 8.68, 5.35), default_uv_scale=1.0)
    b_scn = RichMeshBucket("LibrarySconces", m_flame, origin=(0.0, 7.60, 2.55), default_uv_scale=1.0)

    # Key architectural elevations (calibrated to player camera frustum + ref_07!)
    Z_PLINTH = 0.18
    Z_BAL_SOFFIT = 2.24
    Z_BAL_DECK = 2.42
    Z_RAIL_TOP = 2.98
    Z_UPPER_ENT = 4.08
    Z_CLER_BOT = 4.24
    Z_DOME_SPRING = 6.68

    # ========================================================
    # 1. STEPPED ROTUNDA PLINTH, REAR CARVED WALL & ENTABLATURES
    # ========================================================
    b_wal.add_arc_band(7.10, 9.20, SKIRT_Z, 0.06, -99.0, 99.0, segs=18)
    b_wal.add_arc_band(7.42, 9.20, 0.06, Z_PLINTH, -99.0, 99.0, segs=18)
    b_gld.add_arc_band(7.07, 7.14, 0.03, 0.075, -99.0, 99.0, segs=18)
    b_gld.add_arc_band(7.39, 7.46, 0.145, 0.195, -99.0, 99.0, segs=18)

    b_pan.add_arc_band(8.80, 9.18, Z_PLINTH, Z_UPPER_ENT, -99.0, 99.0, segs=18, panel_repeat_u=18)
    b_wal.add_arc_band(8.78, 9.20, Z_UPPER_ENT, Z_CLER_BOT + 0.06, -99.0, 99.0, segs=18)
    b_wal.add_arc_band(8.56, 9.16, Z_DOME_SPRING, 7.10, -99.0, 99.0, segs=18)

    mezz_prof = [
        (7.72, 2.14), (7.50, 2.24), (7.36, 2.38), (7.38, Z_BAL_DECK), (8.82, Z_BAL_DECK), (8.82, 2.18),
    ]
    b_wal.add_arc_profile_sweep(mezz_prof, -99.0, 99.0, segs=18, smooth=False)
    b_gld.add_arc_band(7.33, 7.43, 2.34, 2.43, -99.0, 99.0, segs=18)
    b_gld.add_arc_band(7.52, 7.62, 2.19, 2.25, -99.0, 99.0, segs=18)
    b_crp.add_arc_band(7.62, 8.20, Z_BAL_DECK, Z_BAL_DECK + 0.018, -98.0, 98.0, segs=18, panel_repeat_u=16)

    ent_prof = [
        (8.05, 3.98), (7.74, 4.14), (7.68, 4.24), (8.84, 4.24), (8.84, 4.00),
    ]
    b_wal.add_arc_profile_sweep(ent_prof, -99.0, 99.0, segs=18, smooth=False)
    b_gld.add_arc_band(7.66, 7.78, 4.17, 4.26, -99.0, 99.0, segs=18)
    b_gld.add_arc_band(7.90, 8.00, 4.02, 4.08, -99.0, 99.0, segs=18)

    # ========================================================
    # 2. TEN GRAND FLUTED WALNUT PILASTERS + CORINTHIAN CAPITALS + SCONCES
    # ========================================================
    # 9 bays: Center tripartite bay (-15.5..+15.5), flanking marble bust niches (-34..-15.5, +15.5..+34),
    # stair-flank & wing bays out to +-98 deg!
    r_pil = 7.90
    pil_thetas = [-98.0, -76.0, -54.0, -34.0, -15.5, 15.5, 34.0, 54.0, 76.0, 98.0]

    for th in pil_thetas:
        x, y = arc_xy(r_pil, th)
        rz = arc_tangent_rot_z(th)
        rot = Euler((0, 0, rz), "XYZ").to_matrix()

        # 1st Floor: Paneled walnut plinth pedestal + gilded Attic base collar
        b_wal.add_box((x, y, 0.36), (0.58, 0.62, 0.36), (0, 0, rz))
        b_pan.add_box(Vector((x, y, 0.37)) + rot @ Vector((0, -0.30, 0)), (0.44, 0.04, 0.26), (0, 0, rz), uv_mode="unit")
        b_gld.add_box((x, y, 0.56), (0.64, 0.66, 0.055), (0, 0, rz))
        b_gld.add_lathe([(0.24, 0.0), (0.25, 0.04), (0.21, 0.09)], (x, y, 0.58), segments=8, cap_ends=False)
        # Fluted walnut 1st-floor column backed by pilaster pier
        b_wal.add_box(Vector((x, y, 1.38)) + rot @ Vector((0, 0.20, 0)), (0.52, 0.38, 1.62), (0, 0, rz))
        b_wal.add_cyl((x, y, 0.64), (x, y, 1.90), 0.195, 0.185, sides=6, cap0=False, cap1=False)
        build_corinthian_capital(b_gld, x, y, 1.84, rz, scale=0.80)

        b_wal.add_box((x, y, 2.58), (0.54, 0.58, 0.32), (0, 0, rz))
        b_gld.add_box((x, y, 2.76), (0.60, 0.62, 0.05), (0, 0, rz))
        b_wal.add_box(Vector((x, y, 3.40)) + rot @ Vector((0, 0.20, 0)), (0.50, 0.38, 1.32), (0, 0, rz))
        b_wal.add_cyl((x, y, 2.78), (x, y, 3.68), 0.185, 0.175, sides=6, cap0=False, cap1=False)
        build_corinthian_capital(b_gld, x, y, 3.62, rz, scale=0.86)

        xc_p, yc_p = arc_xy(8.38, th)
        b_wal.add_box((xc_p, yc_p, 5.42), (0.58, 0.68, 2.36), (0, 0, rz))
        b_wal.add_cyl((xc_p - math.sin(math.radians(th)) * 0.24, yc_p - math.cos(math.radians(th)) * 0.24, 4.26),
                      (xc_p - math.sin(math.radians(th)) * 0.24, yc_p - math.cos(math.radians(th)) * 0.24, 6.32),
                      0.17, 0.16, sides=6, cap0=False, cap1=False)
        build_corinthian_capital(b_gld, xc_p - math.sin(math.radians(th)) * 0.24,
                                 yc_p - math.cos(math.radians(th)) * 0.24, 6.26, rz, scale=0.92)

        # Ornate 3-Branch Gilded Bronze Candle Wall Sconces on BOTH floors (all visible pilasters!)
        if abs(th) < 90.0:
            xs, ys = arc_xy(r_pil - 0.22, th)
            build_wall_sconce(b_gld, b_wax, b_scn, xs, ys, 1.56, rz, scale=1.02)
            build_wall_sconce(b_gld, b_wax, b_scn, xs, ys, 3.42, rz, scale=0.96)

    # ========================================================
    # 3. NINE CURVED 2-STORY BOOKCASE BAYS, BUST NICHES & PROPS
    # ========================================================
    rng_shelf = np.random.default_rng(2026)

    def populate_bookshelf_bay(t_start, t_end, z_levels, shelf_h, seed_tag):
        for li, z_sh in enumerate(z_levels):
            b_wal.add_arc_band(8.20, 8.82, z_sh - 0.036, z_sh, t_start, t_end, segs=1)
            n_grp = 2 if (t_end - t_start) > 13.0 else 1
            for gi in range(n_grp):
                ga = t_start + (t_end - t_start) * (gi + 0.02) / n_grp
                gb = t_start + (t_end - t_start) * (gi + 0.98) / n_grp
                h_fac = 0.78 + 0.16 * float(rng_shelf.random())
                bh = shelf_h * h_fac
                r_protrude = 8.23 + float(rng_shelf.uniform(-0.045, 0.050))
                u_off = float(rng_shelf.uniform(0.0, 0.42))
                u_sp = 0.48 + 0.18 * float(rng_shelf.random())
                b_bks.add_book_group(
                    r_protrude, 8.74, z_sh, bh, ga, gb,
                    u_start=u_off, u_span=u_sp, row_idx=(seed_tag + li + gi) % 2,
                    tilt_deg=[-3.5, 0, 0, 3][(li+seed_tag) % 4],
                )

    for bi in range(len(pil_thetas) - 1):
        t1 = pil_thetas[bi] + 2.3
        t2 = pil_thetas[bi + 1] - 2.3
        tm = 0.5 * (t1 + t2)
        is_niche = bi in (3, 5)   # Left (-24.75 deg) & Right (+24.75 deg) Arched Marble Bust Niches!
        is_center = (bi == 4)     # Grand Central Tripartite Bookcase Bay (-15.5..+15.5 deg)!

        # Base wainscot cabinet beneath 1st-floor bookcases (Z = 0.18..0.58m)
        if not is_niche:
            b_wal.add_arc_band(8.12, 8.82, Z_PLINTH, 0.56, t1, t2, segs=3)
            b_pan.add_arc_band(8.09, 8.14, 0.24, 0.51, t1 + 0.6, t2 - 0.6, segs=3, panel_repeat_u=3 if is_center else 2)
            b_gld.add_arc_band(8.08, 8.18, 0.54, 0.58, t1, t2, segs=3)

        # 1st Floor Bookcases vs Arched Marble Bust Niches
        if is_center:
            # Tripartite Serlian subdivision behind the grand piano (slim fluted dividers at +-5.2 deg)
            sub_spans = [(t1, -5.8), (-4.6, 4.6), (5.8, t2)]
            for s_div in (-5.2, 5.2):
                xd, yd = arc_xy(8.16, s_div)
                b_wal.add_box((xd, yd, 1.38), (0.18, 0.52, 1.66), (0, 0, arc_tangent_rot_z(s_div)))
                b_gld.add_cyl((xd - math.sin(math.radians(s_div)) * 0.22, yd - math.cos(math.radians(s_div)) * 0.22, 0.58),
                              (xd - math.sin(math.radians(s_div)) * 0.22, yd - math.cos(math.radians(s_div)) * 0.22, 2.08),
                              0.042, 0.042, sides=8)
            for si, (sa, sb) in enumerate(sub_spans):
                populate_bookshelf_bay(sa, sb, [0.60, 0.98, 1.36, 1.74], 0.35, 100 + si * 7)
                b_gld.add_semicircle_arch(8.14, sa, sb, 1.88, 0.26, thickness_r=0.065, thickness_z=0.065, steps=6, sides=3)
            build_baroque_cartouche(b_gld, 7.64, 0.0, 2.26, scale=1.05)
        elif not is_niche:
            populate_bookshelf_bay(t1, t2, [0.60, 0.98, 1.36, 1.74], 0.35, 200 + bi * 11)
            b_gld.add_semicircle_arch(8.14, t1, t2, 1.78, 0.34, thickness_r=0.075, thickness_z=0.075, steps=6, sides=3)
            build_baroque_cartouche(b_gld, 7.64, tm, 2.26, scale=0.88)
            if bi in (2, 6):
                xo, yo = arc_xy(8.14, tm)
                rz = arc_tangent_rot_z(tm)
                rot_f = (0.42, 0.0, rz)
                b_wal.add_box((xo, yo, 1.04), (0.58, 0.32, 0.06), rot_f)
                b_prc.add_open_book_pages((xo, yo, 1.08), 0.50, 0.28, rot_f, arch_h=0.020)
        else:
            xn, yn = arc_xy(8.26, tm)
            rz = arc_tangent_rot_z(tm)
            rot = Euler((0, 0, rz), "XYZ").to_matrix()
            b_wal.add_semicircle_arch(8.12, t1, t2, 1.56, 0.58, thickness_r=0.22, thickness_z=0.16, steps=8, sides=5)
            b_gld.add_semicircle_arch(8.02, t1 + 0.4, t2 - 0.4, 1.54, 0.55, thickness_r=0.075, thickness_z=0.075, steps=7, sides=4)
            build_baroque_cartouche(b_gld, 7.64, tm, 2.24, scale=0.98)
            # Paneled classical bust pedestal + Carrara ivory marble sculpted composer bust!
            b_wal.add_box((xn, yn, 0.24), (0.68, 0.62, 0.14), (0, 0, rz))
            b_pan.add_box((xn, yn, 0.68), (0.56, 0.52, 0.76), (0, 0, rz), uv_mode="unit")
            b_wal.add_box((xn, yn, 1.09), (0.66, 0.60, 0.08), (0, 0, rz))
            b_gld.add_box((xn, yn, 1.14), (0.70, 0.64, 0.04), (0, 0, rz))
            build_classical_marble_bust(b_mrb, (xn, yn, 1.16), rz, scale=1.06)

            if bi == 3:
                # Left Niche Companion: Sculpted varnished antique cello leaning beside pedestal (ref_07!)
                xc_c, yc_c = arc_xy(7.78, tm - 4.8)
                build_antique_cello(b_wal, b_gld, xc_c, yc_c, Z_PLINTH, arc_tangent_rot_z(tm - 4.8))
            elif bi == 5:
                # Right Niche Companion: Gleaming multi-ring engraved brass armillary sphere (ref_07!)
                xa, ya = arc_xy(7.74, tm - 5.2)
                build_armillary_sphere(b_wal, b_pan, b_gld, xa, ya, Z_PLINTH, arc_tangent_rot_z(tm - 5.2))

        # 2nd Floor Bookcase Bays (ALL 9 bays packed with 4 shelves of antique volumes + upper cartouches!)
        if is_center:
            for si, (sa, sb) in enumerate([(t1, -5.8), (-4.6, 4.6), (5.8, t2)]):
                populate_bookshelf_bay(sa, sb, [2.62, 2.95, 3.28, 3.61], 0.30, 300 + si * 5)
            for s_div in (-5.2, 5.2):
                xd, yd = arc_xy(8.18, s_div)
                b_wal.add_box((xd, yd, 3.24), (0.16, 0.48, 1.54), (0, 0, arc_tangent_rot_z(s_div)))
            build_baroque_cartouche(b_gld, 7.98, 0.0, 3.96, scale=0.95)
        else:
            populate_bookshelf_bay(t1, t2, [2.62, 2.95, 3.28, 3.61], 0.30, 400 + bi * 9)
            build_baroque_cartouche(b_gld, 7.98, tm, 3.96, scale=0.82)
            # Open antique folio book displayed along 2nd-floor reading ledges (bays 2, 3, 5, 6)
            if bi in (2, 3, 5, 6):
                xo, yo = arc_xy(8.14, tm)
                rot_f = (0.45, 0.0, arc_tangent_rot_z(tm))
                b_prc.add_open_book_pages((xo, yo, 2.68), 0.44, 0.24, rot_f, arch_h=0.018)

    # Carved Walnut Baroque Reading Lectern with Open Illuminated Score (vivid in player view!)
    xl, yl = arc_xy(6.88, -13.5)
    build_carved_reading_lectern(b_wal, b_gld, b_prc, xl, yl, FLOOR_Z, arc_tangent_rot_z(-13.5) + 0.14)

    # ========================================================
    # 4. SECOND-FLOOR BAROQUE GILDED WROUGHT-IRON BALUSTRADE
    # ========================================================
    r_rail = 7.42
    # Continuous bottom shoe rail & gleaming sculpted top brass handrail
    b_gld.add_arc_band(r_rail - 0.04, r_rail + 0.04, Z_BAL_DECK, Z_BAL_DECK + 0.055, -98.5, 98.5, segs=24)
    b_gld.add_arc_band(r_rail - 0.055, r_rail + 0.055, Z_RAIL_TOP - 0.05, Z_RAIL_TOP + 0.025, -98.5, 98.5, segs=24)
    rail_posts = [-98.0, -76.0, -54.0, -37.0, -15.5, 0.0, 15.5, 37.0, 54.0, 76.0, 98.0]
    for th_p in rail_posts:
        xp, yp = arc_xy(r_rail, th_p)
        b_gld.add_cyl((xp, yp, Z_BAL_DECK), (xp, yp, Z_RAIL_TOP + 0.06), 0.048, 0.042, sides=6, cap0=False, cap1=False)
        b_gld.add_sphere((xp, yp, Z_RAIL_TOP + 0.115), 0.062, segs=6, rings=4)

    for i in range(len(rail_posts) - 1):
        ta, tb = rail_posts[i], rail_posts[i + 1]
        # Leave small entry gateway openings right where the left & right spiral stairs land onto balcony!
        if (abs(ta - (-54.0)) < 1.0 and abs(tb - (-37.0)) < 1.0):
            build_scrolled_balustrade_bay(b_gld, r_rail, -54.0, -45.5, Z_BAL_DECK + 0.04, Z_RAIL_TOP - 0.04)
            continue
        if (abs(ta - 37.0) < 1.0 and abs(tb - 54.0) < 1.0):
            build_scrolled_balustrade_bay(b_gld, r_rail, 45.5, 54.0, Z_BAL_DECK + 0.04, Z_RAIL_TOP - 0.04)
            continue
        build_scrolled_balustrade_bay(b_gld, r_rail, ta + 1.0, tb - 1.0, Z_BAL_DECK + 0.04, Z_RAIL_TOP - 0.04)

    # ========================================================
    # Two wheeled walnut library ladders leaning against the lower shelves.
    for angle in (-33, 32):
        def ladder_pt(dx, z):
            return (*arc_xy(6.85 + z*.45, angle + dx), z)
        for dx in (-2.15, 2.15):
            b_wal.add_cyl(ladder_pt(dx, .18), ladder_pt(dx, 2.48), .046, .04, sides=5)
            b_gld.add_sphere(ladder_pt(dx, 2.49), .069, segs=6, rings=3)
        for k in range(7):
            z = .39 + k*.285
            b_wal.add_cyl(ladder_pt(-2.15, z), ladder_pt(2.15, z), .029, sides=4, cap0=False, cap1=False)

    # 5. TWIN SYMMETRICAL SWEEPING CURVED GILDED SPIRAL STAIRCASES
    # ========================================================
    build_spiral_staircase(b_wal, b_gld, b_crp, sign=-1, z_balcony=Z_BAL_DECK)
    build_spiral_staircase(b_wal, b_gld, b_crp, sign=+1, z_balcony=Z_BAL_DECK)

    # ========================================================
    # 6. SEVEN GRAND ARCHED MULLIONED CLERESTORY WINDOWS (`ClerestoryWindows`)
    # ========================================================
    win_specs = [
        (-86.0, 0.72, 5.38, 6.24),
        (-64.5, 0.78, 5.42, 6.32),
        (-44.0, 0.80, 5.44, 6.36),
        (-24.75, 0.82, 5.48, 6.42),
        (0.0,   1.08, 5.58, 6.64),  # Hero Central Clerestory Window!
        (24.75, 0.82, 5.48, 6.42),
        (44.0,  0.80, 5.44, 6.36),
        (64.5,  0.78, 5.42, 6.32),
        (86.0,  0.72, 5.38, 6.24),
    ]
    for th_w, hw, z_sp, z_top in win_specs:
        r_w = 8.70
        xw, yw = arc_xy(r_w, th_w)
        rz = arc_tangent_rot_z(th_w)
        rot_w = Euler((0.0, 0.0, rz), "XYZ").to_matrix()

        # Backlit golden-hour arched window pane (ClerestoryWindows animated node!)
        b_win.add_arched_window_pane(r_w, th_w, hw, Z_CLER_BOT, z_sp, z_top, depth=0.06)

        # Deeply recessed walnut jambs & gilded sill
        for sx in (-hw - 0.06, hw + 0.06):
            p_j = Vector((xw, yw, 0.5 * (Z_CLER_BOT + z_sp))) + rot_w @ Vector((sx, -0.10, 0.0))
            b_wal.add_box(p_j, (0.14, 0.30, z_sp - Z_CLER_BOT), (0, 0, rz))
        b_gld.add_box(Vector((xw, yw, Z_CLER_BOT - 0.02)) + rot_w @ Vector((0, -0.14, 0)),
                      (hw * 2.25, 0.32, 0.09), (0, 0, rz))

        half_deg = math.degrees(hw / r_w) + 0.4
        b_wal.add_semicircle_arch(r_w - 0.12, th_w - half_deg, th_w + half_deg, z_sp, z_top - z_sp + 0.08,
                                  thickness_r=0.22, thickness_z=0.18, steps=6, sides=4)
        b_gld.add_semicircle_arch(r_w - 0.22, th_w - half_deg, th_w + half_deg, z_sp, z_top - z_sp + 0.04,
                                  thickness_r=0.09, thickness_z=0.09, steps=6, sides=3)
        build_baroque_cartouche(b_gld, r_w - 0.26, th_w, z_top + 0.14, scale=0.88 if th_w == 0 else 0.72)

        # Crisp 3D center mullion + transom + 3 radial fanlight spokes (fine leaded panes already baked in glass texture!)
        pb = Vector((xw, yw, Z_CLER_BOT)) + rot_w @ Vector((0.0, -0.055, 0.0))
        pt = Vector((xw, yw, z_top)) + rot_w @ Vector((0.0, -0.055, 0.0))
        b_wal.add_cyl(pb, pt, 0.028, 0.028, sides=3, cap0=False, cap1=False)
        for hz in (Z_CLER_BOT + 0.65, z_sp):
            pl = Vector((xw, yw, hz)) + rot_w @ Vector((-hw, -0.055, 0.0))
            pr = Vector((xw, yw, hz)) + rot_w @ Vector((+hw, -0.055, 0.0))
            b_wal.add_cyl(pl, pr, 0.028, 0.028, sides=3, cap0=False, cap1=False)
        for fk in (1, 3):
            fa = math.pi * fk / 4.0
            p0 = Vector((xw, yw, z_sp)) + rot_w @ Vector((0, -0.055, 0))
            p1 = Vector((xw, yw, z_sp + (z_top - z_sp) * math.sin(fa))) + rot_w @ Vector((hw * math.cos(fa), -0.055, 0))
            b_wal.add_cyl(p0, p1, 0.022, 0.022, sides=3, cap0=False, cap1=False)

    # ========================================================
    # 7. RIBBED COFFERED BAROQUE DOME VAULT (Y >= 4.50m, r >= 4.95m!)
    # ========================================================
    b_gld.add_arc_band(8.38, 8.58, Z_DOME_SPRING - 0.06, Z_DOME_SPRING + 0.12, -99.0, 99.0, segs=22)
    dome_steps = 5
    dome_rings_r = [8.62, 7.98, 7.12, 6.12, 5.05]
    dome_rings_z = [6.72, 7.18, 7.56, 7.82, 7.94]
    for di in range(dome_steps - 1):
        r0, r1 = dome_rings_r[di], dome_rings_r[di + 1]
        z0, z1 = dome_rings_z[di], dome_rings_z[di + 1]
        prof_d = [(r0, z0), (r1, z1), (r1 + 0.16, z1 + 0.14), (r0 + 0.16, z0 + 0.14)]
        b_pan.add_arc_profile_sweep(prof_d, -98.0, 98.0, segs=10, smooth=False)
        b_gld.add_arc_band(r1 - 0.05, r1 + 0.06, z1 - 0.05, z1 + 0.05, -98.0, 98.0, segs=10)

    for th in pil_thetas:
        rib_pts = [
            Vector((*arc_xy(8.38, th), Z_DOME_SPRING - 0.04)),
            Vector((*arc_xy(7.82, th), 7.14)),
            Vector((*arc_xy(6.98, th), 7.52)),
            Vector((*arc_xy(6.02, th), 7.77)),
            Vector((*arc_xy(5.02, th), 7.90)),
        ]
        b_wal.add_sweep_tube(rib_pts, 0.15, 0.17, sides=4, smooth=True)
        gld_pts = [p + Vector((0, 0, -0.10)) for p in rib_pts]
        b_gld.add_sweep_tube(gld_pts, 0.058, 0.052, sides=4, smooth=True)

    b_gld.add_arc_band(4.94, 5.18, 7.82, 8.02, -98.0, 98.0, segs=20)

    buckets = (b_wal, b_pan, b_gld, b_bks, b_crp, b_mrb, b_prc, b_wax, b_win, b_scn)
    no_uv = {b_gld, b_wax, b_scn}
    objs = []
    for b in buckets:
        objs.append(b.finalize(sharp_deg=None, keep_uv=(b not in no_uv)))
    return objs


# ============================================================
# STRICT CLEARANCE AUDIT + DRACO/WEBP EXPORT
# ============================================================
def audit_and_export(out_path, max_kb=155, min_r_limit=4.80, min_ang_limit=68.0,
                     max_z_limit=2.30, min_over_y_limit=4.30):
    bpy.context.view_layer.update()
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    mesh_names = {o.name for o in meshes}
    for req in ("ClerestoryWindows", "LibrarySconces"):
        assert req in mesh_names, f"Missing required animated node '{req}'!"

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
            elif r_horiz < 5.20:
                min_overhead_y = min(min_overhead_y, yg)

    assert nan_count == 0, f"Found {nan_count} NaN/Inf vertices!"
    assert min_low_r >= min_r_limit, f"Stage intrusion! min_low_r={min_low_r:.2f}m < {min_r_limit}m ({min_low_r_info})"
    assert min_front_ang_deg >= min_ang_limit, (
        f"Front corridor intrusion! min_ang={min_front_ang_deg:.1f} deg < {min_ang_limit} deg ({min_front_ang_info})"
    )
    assert max_low_z_gl <= max_z_limit, f"Extends too far forward! max_low_z={max_low_z_gl:.2f}m > {max_z_limit}m"
    if min_overhead_y < 1e8:
        assert min_overhead_y >= min_over_y_limit, f"Overhead too low! min_y={min_overhead_y:.2f}m < {min_over_y_limit}m"

    draw_calls = sum(max(1, len(o.data.materials)) for o in meshes)
    assert 8 <= draw_calls <= 12, f"Draw calls ({draw_calls}) outside 8..12 budget!"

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

    kb = os.path.getsize(out_path) / 1024.0
    print(
        f"[OK] Baroque Library (书韵殿) -> {out_path} | {kb:.1f} KB | "
        f"meshes={len(meshes)} draw_calls={draw_calls} tris={total_tris}"
    )
    print(
        f"     bbox_glTF: X[{min_gl[0]:.2f}, {max_gl[0]:.2f}] "
        f"Y[{min_gl[1]:.2f}, {max_gl[1]:.2f}] Z[{min_gl[2]:.2f}, {max_gl[2]:.2f}]"
    )
    print(
        f"     clearance: min_low_r={min_low_r:.2f}m (>={min_r_limit}) | "
        f"min_front_ang={min_front_ang_deg:.1f}deg (>={min_ang_limit}) | "
        f"max_low_z={max_low_z_gl:.2f}m (<={max_z_limit}) | "
        f"min_overhead_y={min_overhead_y if min_overhead_y < 1e8 else 99.0:.2f}m (>={min_over_y_limit})"
    )
    if kb > max_kb:
        print(f"[WARN] Size {kb:.1f} KB exceeds {max_kb} KB target!")
    return kb, draw_calls, total_tris


# ============================================================
# BLENDER VISUAL QA INSPECTION RENDERER (Multi-Angle, Matching Three.js!)
# ============================================================
def render_inspection_previews(preview_dir):
    """Renders 4 diagnostic views matching Three.js player/stage/closeup cameras with temporary stage floor."""
    os.makedirs(preview_dir, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 800
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.exposure = 0.25

    # Warm candlelit library world ambient
    world = bpy.data.worlds.new("PreviewWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.045, 0.025, 0.012, 1.0)
        bg.inputs["Strength"].default_value = 0.75

    # Temporary concert dais & glossy floor (matches stage-3d.js so we judge true visual harmony)
    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=12.0, depth=0.04, location=(0, 0, FLOOR_Z - 0.02))
    fl = bpy.context.active_object
    fl_mat = make_pbr_mat("_PreviewFloor", (0.12, 0.068, 0.036), metallic=0.18, roughness=0.34, coat=0.4)
    fl.data.materials.append(fl_mat)

    bpy.ops.mesh.primitive_cylinder_add(vertices=64, radius=2.55, depth=0.11, location=(0, 0, FLOOR_Z + 0.055))
    dais = bpy.context.active_object
    dais_mat = make_pbr_mat("_PreviewDais", (0.16, 0.09, 0.048), metallic=0.22, roughness=0.30, coat=0.45)
    dais.data.materials.append(dais_mat)

    # Lighting rig mirroring stage-3d.js + stage-venues.js baroque_library lights
    def add_light(ltype, name, loc, energy, color, rot=(0, 0, 0), radius=1.2):
        ld = bpy.data.lights.new(name=name, type=ltype)
        ld.energy = energy
        ld.color = color
        if ltype == "POINT":
            ld.shadow_soft_size = radius
        lo = bpy.data.objects.new(name, ld)
        lo.location = loc
        lo.rotation_euler = rot
        scene.collection.objects.link(lo)
        return lo

    add_light("SUN", "Key", (3.5, -4.4, 6.0), 2.4, (1.0, 0.89, 0.70), (math.radians(52), 0, math.radians(32)))
    add_light("POINT", "WarmLeft", (-5.8, 3.8, 2.8), 1800, (1.0, 0.65, 0.22), radius=1.5)
    add_light("POINT", "WarmRight", (5.8, 3.8, 2.8), 1800, (1.0, 0.65, 0.22), radius=1.5)
    add_light("POINT", "ClerestorySun", (0.0, 6.4, 5.4), 3200, (1.0, 0.82, 0.47), radius=2.5)
    add_light("POINT", "FrontWarmFill", (0.0, -3.0, 2.4), 1200, (1.0, 0.78, 0.48), radius=2.0)

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.lens_unit = "FOV"
    cam_data.sensor_fit = "VERTICAL"
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    def aim_and_render(fname, bl_pos, bl_target, vfov_deg=39.0):
        cam_data.angle = math.radians(vfov_deg)
        cam_obj.location = Vector(bl_pos)
        direction = Vector(bl_target) - Vector(bl_pos)
        cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(preview_dir, fname)
        bpy.ops.render.render(write_still=True)

    # Note STAGE_Y = -0.58: Three.js (x, y, z) -> Blender (x, -z, y + 0.58)
    # 1. Exact Three.js `player` camera (HUD collapsed): pos (0, 1.76, 5.12) -> target (0, 0.36, -0.06)
    aim_and_render("01_player_view.png", (0.0, -5.12, 2.34), (0.0, 0.06, 0.94), vfov_deg=39.0)
    # 2. Wide architectural elevation showing BOTH floors + Clerestory Windows + Coffered Dome!
    aim_and_render("02_wide_grand_hall.png", (0.0, -6.20, 2.40), (0.0, 4.50, 3.10), vfov_deg=54.0)
    # 3. Three.js `stage` camera angle: pos (3.10, 1.58, 3.85) -> target (0, 0.36, -0.20)
    aim_and_render("03_stage_angle.png", (3.10, -3.85, 2.16), (0.0, 0.20, 0.94), vfov_deg=42.0)
    # 4. Close-up of Right Bust Niche, Armillary Sphere, Sconces, Spiral Stair & Balustrade!
    aim_and_render("04_closeup_niche_stair.png", (1.20, 1.50, 1.75), (4.20, 6.40, 1.60), vfov_deg=42.0)
    # 5. Close-up of Left Bust Niche, Lectern Illuminated Score, Antique Books & Cello!
    aim_and_render("05_closeup_lectern_books.png", (-0.80, 2.20, 1.65), (-2.60, 7.60, 1.35), vfov_deg=40.0)


def main():
    argv = sys.argv
    preview_dir = None
    if "--preview-dir" in argv:
        idx = argv.index("--preview-dir")
        if idx + 1 < len(argv):
            preview_dir = argv[idx + 1]

    build_baroque_library_scene()
    out_path = os.path.join(OUT_DIR, "baroque_library.glb")
    art.finish_set()
    kb, calls, tris = audit_and_export(out_path, max_kb=180, min_r_limit=4.80, min_ang_limit=68.0,
                                      max_z_limit=2.30, min_over_y_limit=4.30)

    if preview_dir:
        render_inspection_previews(preview_dir)
    return {"kb": kb, "draw_calls": calls, "tris": tris}


if __name__ == "__main__":
    main()
