"""
Blender 5.2+ Architectural Concert Hall Venue Builder for 穹音 3D 乐器工坊 (v3.2):
  1. assets/stages/phrolova_opera.glb   (绯红殿 · 弗洛洛交响演奏厅 — Theme: gold)
  2. assets/stages/moonlit_sakura.glb   (胧月樱 · 晚樱听泉台 — Theme: moon_sakura)
  3. assets/stages/mirror_lake.glb      (镜星海 · 银河水上演奏台 — Theme: mirror_lake)
  4. assets/stages/qinglv_pavilion.glb  (青绿亭 · 千里江山国乐亭 — Theme: emerald)
  5. assets/stages/spring_sakura.glb    (落樱阁 · 暖阳樱吹雪 — Theme: spring_sakura)
  6. assets/stages/baroque_library.glb  (书韵殿 · 巴洛克典藏乐厅 — Theme: baroque_library)

Coordinate System:
  - Authored in STAGE_Y-relative coordinates: mount each venue at (0, STAGE_Y, 0) in Three.js.
  - Floor contact at glTF Y = -0.115 (plinth skirts extend to -0.16 to guarantee zero floating gap).
  - Blender +X -> glTF +X (Right)
  - Blender +Y -> glTF -Z (Rear backdrop behind stage)
  - Blender -Y -> glTF +Z (Audience gallery)
  - Blender +Z -> glTF +Y (Up)

Clearance Guarantees (audited automatically after every build):
  - Inner central performance zone: r >= 4.8m unobstructed for all Y < 4.3m (4.45m for legacy phrolova).
  - Continuous horizon in all 360 directions around the performance area.
  - Overhead branches, blossoms, canopies & chandeliers inside r < 5.2m strictly elevated at Y_gl >= 4.30m.
  - Merged by material into 8-11 primitives per venue, Draco level 10, <= 180 KB each.

Run:
  blender --background --python build_3d_stages.py
  blender --background --python build_3d_stages.py -- --only moon_sakura mirror_lake qinglv spring_sakura baroque_library
"""

import math
import os
import sys
import tempfile
import bpy
import bmesh
import numpy as np
from PIL import Image
from mathutils import Vector, Matrix, Euler

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(ROOT_DIR, "assets", "stages")
sys.path.insert(0, os.path.join(ROOT_DIR, "scripts", "stages"))
import scenography as art
from stage_export import export_venue
OPERA_TEX_DIR = os.path.join(tempfile.gettempdir(), "quyin_phrolova_opera_tex")
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(OPERA_TEX_DIR, exist_ok=True)

FLOOR_Z = -0.115       # Matches STAGE_Y - 0.115 in js/stage/stage-3d.js
SKIRT_Z = -0.160       # Slight downward skirt to eliminate any floor gap


def _height_to_normal_rgb(height, strength=1.5):
    h_f = np.asarray(height, dtype=np.float32)
    dx = (np.roll(h_f, -1, axis=1) - np.roll(h_f, 1, axis=1)) * 0.5
    dy = (np.roll(h_f, -1, axis=0) - np.roll(h_f, 1, axis=0)) * 0.5
    nx, ny, nz = -dx * strength, dy * strength, np.ones_like(h_f)
    inv_len = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz + 1e-8)
    return np.stack([
        np.clip((nx * inv_len * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((ny * inv_len * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
        np.clip((nz * inv_len * 0.5 + 0.5) * 255.0, 0, 255).astype(np.uint8),
    ], axis=-1)


def _make_orm_rgb(ao, rough, metal=0.0):
    ao_a = np.clip(np.asarray(ao, dtype=np.float32), 0.0, 1.0)
    rg_a = np.clip(np.asarray(rough, dtype=np.float32), 0.04, 1.0)
    mt_a = np.full_like(rg_a, float(np.clip(metal, 0.0, 1.0))) if np.ndim(metal) == 0 else np.clip(np.asarray(metal, dtype=np.float32), 0.0, 1.0)
    return np.stack([
        (ao_a * 255.0).astype(np.uint8),
        (rg_a * 255.0).astype(np.uint8),
        (mt_a * 255.0).astype(np.uint8),
    ], axis=-1)


def _get_gltf_occlusion_group():
    grp = bpy.data.node_groups.get("glTF Material Output")
    if grp is None:
        grp = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        grp.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return grp


def _save_opera_webp(name, arr_uint8, colorspace="sRGB", quality=68):
    path = os.path.join(OPERA_TEX_DIR, os.path.splitext(name)[0] + ".webp")
    Image.fromarray(arr_uint8, mode="RGB").save(path, format="WEBP", quality=quality, method=6)
    img = bpy.data.images.load(path, check_existing=False)
    img.name = os.path.splitext(name)[0]
    img.colorspace_settings.name = colorspace
    try:
        img.pack()
    except Exception:
        pass
    return img


def generate_opera_textures():
    """Compact procedural WebP PBR + Normal + ORM textures for flagship Phrolova Opera Hall."""
    imgs = {}
    rng = np.random.default_rng(707)
    h, w = 160, 160
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    u, v = xx / w, yy / h

    # 1. Dark Opera Marble (deep plum-obsidian with subtle crimson-gold mineral veins)
    n1 = (
        np.sin(u * math.tau * 2.0 + np.cos(v * math.tau * 2.0) * 1.4) * 0.35
        + np.sin(u * math.tau * 5.0 - v * math.tau * 3.0) * 0.25
        + rng.normal(0.0, 0.06, (h, w))
    )
    vein = np.power(np.clip(1.0 - np.abs(np.sin((u * 2.0 + v * 1.0) * math.tau + n1 * 2.6)), 0.0, 1.0), 14.0)
    vein_g = np.power(np.clip(1.0 - np.abs(np.sin((u * 1.0 - v * 2.0 + 0.4) * math.tau + n1 * 3.1)), 0.0, 1.0), 22.0)
    mr = np.clip(26.0 + n1 * 12.0 + vein * 66.0 + vein_g * 145.0, 0, 255).astype(np.uint8)
    mg = np.clip(16.0 + n1 * 8.0 + vein * 22.0 + vein_g * 98.0, 0, 255).astype(np.uint8)
    mb = np.clip(24.0 + n1 * 12.0 + vein * 36.0 + vein_g * 44.0, 0, 255).astype(np.uint8)
    imgs["marble"] = _save_opera_webp("opera_marble", np.stack([mr, mg, mb], axis=-1), "sRGB", 66)
    mh = np.clip(0.55 + n1 * 0.25 - vein * 0.35, 0.0, 1.0)
    imgs["marble_nrm"] = _save_opera_webp("opera_marble_nrm", _height_to_normal_rgb(mh, 1.3), "Non-Color", 64)
    imgs["marble_orm"] = _save_opera_webp("opera_marble_orm", _make_orm_rgb(0.86 + 0.14 * mh, 0.18 + 0.16 * (1.0 - mh), 0.12), "Non-Color", 64)

    # 2. Carved Obsidian Stone Masonry (subtle chiseled block courses + micro-stone grain)
    stone_n = np.clip(0.5 + 0.22 * np.sin(u * math.tau * 4.0) * np.cos(v * math.tau * 4.0) + rng.normal(0.0, 0.10, (h, w)), 0.0, 1.0)
    course_h = np.exp(-((((v * 6.0) % 1.0) - 0.03) / 0.025) ** 2)
    sh_h = np.clip(stone_n - course_h * 0.42, 0.0, 1.0)
    imgs["stone_nrm"] = _save_opera_webp("opera_stone_nrm", _height_to_normal_rgb(sh_h, 1.35), "Non-Color", 42)
    imgs["stone_orm"] = _save_opera_webp("opera_stone_orm", _make_orm_rgb(0.76 + 0.24 * sh_h, 0.32 + 0.18 * (1.0 - sh_h), 0.18), "Non-Color", 62)

    # 3. Woven Crimson Theater Velvet (rich vertical pile sheen + subtle drapery weave)
    vel_h = np.clip(0.55 + 0.28 * np.sin(u * math.tau * 18.0 + np.sin(v * math.tau * 3.0) * 0.8) + rng.normal(0.0, 0.10, (h, w)), 0.0, 1.0)
    imgs["velvet_nrm"] = _save_opera_webp("opera_velvet_nrm", _height_to_normal_rgb(vel_h, 1.25), "Non-Color", 44)
    imgs["velvet_orm"] = _save_opera_webp("opera_velvet_orm", _make_orm_rgb(0.78 + 0.22 * vel_h, 0.68 + 0.20 * (1.0 - vel_h), 0.02), "Non-Color", 60)

    # 4. Antiqued Gilded Bronze ORM + brushed Normal
    gold_h = np.clip(0.55 + 0.25 * np.sin(v * math.tau * 14.0 + np.cos(u * math.tau * 3.0)) + rng.normal(0.0, 0.06, (h, w)), 0.0, 1.0)
    imgs["gold_nrm"] = _save_opera_webp("opera_gold_nrm", _height_to_normal_rgb(gold_h, 1.0), "Non-Color", 60)
    imgs["gold_orm"] = _save_opera_webp("opera_gold_orm", _make_orm_rgb(0.86 + 0.14 * gold_h, 0.16 + 0.12 * (1.0 - gold_h), 0.92), "Non-Color", 60)
    return imgs


# ============================================================
# SCENE & MATERIAL HELPERS
# ============================================================
def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, base_color, metallic=0.0, roughness=0.4, coat=0.0,
             coat_rough=0.1, emission=None, emission_strength=0.0,
             tex_img=None, normal_img=None, normal_strength=0.42,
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
    if emission is not None and emission_strength > 0.0:
        if "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        if "Emission Strength" in bsdf.inputs:
            bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def arc_xy(radius, theta_deg):
    """Polar helper measured from Blender +Y (back center -> glTF -Z).
    theta = 0 -> (0, +R) [behind stage], theta = +90 -> (+R, 0) [stage right]."""
    rad = math.radians(theta_deg)
    return radius * math.sin(rad), radius * math.cos(rad)


def arc_tangent_rot_z(theta_deg):
    """Z-rotation so local +X follows the tangent of the arc and local -Y faces the stage center."""
    return -math.radians(theta_deg)


# ============================================================
# BMESH ACCUMULATOR (1 MESH = 1 MATERIAL = 1 DRAW CALL)
# ============================================================
class MeshBucket:
    """Accumulates procedural geometry into a single bmesh for minimal draw calls."""

    def __init__(self, name, material, origin=(0.0, 0.0, 0.0)):
        self.name = name
        self.material = material
        self.origin = Vector(origin)
        self.bm = bmesh.new()

    def _to_local(self, pt):
        return Vector(pt) - self.origin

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
        for q in quads:
            f = self.bm.faces.new([vs[i] for i in q])
            f.smooth = False

    def add_cyl(self, p0, p1, r0, r1=None, sides=16, cap0=True, cap1=True,
                smooth_side=True, flute_amp=0.0, flute_count=0):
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
            flute = 1.0
            if flute_amp > 0.0 and flute_count > 0:
                flute = 1.0 - flute_amp * (0.5 - 0.5 * math.cos(flute_count * a))
            ca, sa = math.cos(a) * flute, math.sin(a) * flute
            ring0.append(self.bm.verts.new(v0 + (rot @ Vector((ca * r0, sa * r0, 0.0)))))
            ring1.append(self.bm.verts.new(v0 + (rot @ Vector((ca * r1, sa * r1, length)))))
        for s in range(sides):
            sn = (s + 1) % sides
            f = self.bm.faces.new([ring0[s], ring0[sn], ring1[sn], ring1[s]])
            f.smooth = smooth_side
        if cap0 and r0 > 1e-5:
            f0 = self.bm.faces.new(list(reversed(ring0)))
            f0.smooth = False
        if cap1 and r1 > 1e-5:
            f1 = self.bm.faces.new(ring1)
            f1.smooth = False

    def add_lathe(self, profile_rz, base_pos, segments=18, rot_euler=(0.0, 0.0, 0.0),
                  smooth=True, cap_ends=True):
        """profile_rz: list of (radius, local_z) pairs from bottom to top."""
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._to_local(base_pos)) @ rot
        rings = []
        for r, z in profile_rz:
            if r < 1e-5:
                v = self.bm.verts.new(mat @ Vector((0.0, 0.0, z)))
                rings.append([v])
            else:
                ring = []
                for s in range(segments):
                    a = 2.0 * math.pi * s / segments
                    ring.append(self.bm.verts.new(mat @ Vector((math.cos(a) * r, math.sin(a) * r, z))))
                rings.append(ring)
        for i in range(len(rings) - 1):
            rA, rB = rings[i], rings[i + 1]
            if len(rA) == 1 and len(rB) == 1:
                continue
            elif len(rA) == 1:
                for s in range(segments):
                    sn = (s + 1) % segments
                    f = self.bm.faces.new([rA[0], rB[s], rB[sn]])
                    f.smooth = smooth
            elif len(rB) == 1:
                for s in range(segments):
                    sn = (s + 1) % segments
                    f = self.bm.faces.new([rA[s], rA[sn], rB[0]])
                    f.smooth = smooth
            else:
                for s in range(segments):
                    sn = (s + 1) % segments
                    f = self.bm.faces.new([rA[s], rA[sn], rB[sn], rB[s]])
                    f.smooth = smooth
        if cap_ends:
            if len(rings[0]) > 2:
                f = self.bm.faces.new(list(reversed(rings[0])))
                f.smooth = False
            if len(rings[-1]) > 2:
                f = self.bm.faces.new(rings[-1])
                f.smooth = False

    def add_sphere(self, center, radius, segs=12, rings=8, scale=(1.0, 1.0, 1.0)):
        cx, cy, cz = center
        sx, sy, sz = scale
        c = self._to_local((cx, cy, cz))
        top_v = self.bm.verts.new(c + Vector((0.0, 0.0, radius * sz)))
        bot_v = self.bm.verts.new(c + Vector((0.0, 0.0, -radius * sz)))
        lat_rings = []
        for r_i in range(1, rings):
            phi = math.pi * r_i / rings
            sp, cp = math.sin(phi), math.cos(phi)
            ring = []
            for s in range(segs):
                a = 2.0 * math.pi * s / segs
                ring.append(self.bm.verts.new(c + Vector((
                    math.cos(a) * sp * radius * sx,
                    math.sin(a) * sp * radius * sy,
                    cp * radius * sz,
                ))))
            lat_rings.append(ring)
        for s in range(segs):
            sn = (s + 1) % segs
            f = self.bm.faces.new([top_v, lat_rings[0][s], lat_rings[0][sn]])
            f.smooth = True
        for r_i in range(len(lat_rings) - 1):
            for s in range(segs):
                sn = (s + 1) % segs
                f = self.bm.faces.new([
                    lat_rings[r_i][s], lat_rings[r_i + 1][s],
                    lat_rings[r_i + 1][sn], lat_rings[r_i][sn],
                ])
                f.smooth = True
        for s in range(segs):
            sn = (s + 1) % segs
            f = self.bm.faces.new([bot_v, lat_rings[-1][sn], lat_rings[-1][s]])
            f.smooth = True

    def add_sweep_tube(self, pts, radius_x, radius_y=None, sides=10, closed=False, smooth=True):
        """Sweeps an elliptical/circular cross section along a 3D polyline."""
        if radius_y is None:
            radius_y = radius_x
        n = len(pts)
        if n < 2:
            return
        local_pts = [self._to_local(p) for p in pts]
        rings = []
        prev_n = None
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
                normal = (prev_n - t * prev_n.dot(t))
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
        for i in range(count):
            rA = rings[i]
            rB = rings[(i + 1) % n]
            for s in range(sides):
                sn = (s + 1) % sides
                f = self.bm.faces.new([rA[s], rA[sn], rB[sn], rB[s]])
                f.smooth = smooth
        if not closed:
            f0 = self.bm.faces.new(list(reversed(rings[0])))
            f0.smooth = False
            f1 = self.bm.faces.new(rings[-1])
            f1.smooth = False

    def add_arc_band(self, r_in, r_out, z_bot, z_top, th_start_deg, th_end_deg,
                     segs=28, smooth_curve=True):
        """Curved architectural terrace, cornice, parapet, or roof band along the stage arc."""
        rings = []
        for i in range(segs + 1):
            t = i / segs
            th = th_start_deg + (th_end_deg - th_start_deg) * t
            xi, yi = arc_xy(r_in, th)
            xo, yo = arc_xy(r_out, th)
            rings.append([
                self.bm.verts.new(self._to_local((xi, yi, z_bot))),
                self.bm.verts.new(self._to_local((xo, yo, z_bot))),
                self.bm.verts.new(self._to_local((xo, yo, z_top))),
                self.bm.verts.new(self._to_local((xi, yi, z_top))),
            ])
        for i in range(segs):
            a, b = rings[i], rings[i + 1]
            # Inner curved wall, outer curved wall, bottom, top
            f_in = self.bm.faces.new([a[0], a[3], b[3], b[0]])
            f_out = self.bm.faces.new([a[1], b[1], b[2], a[2]])
            f_bot = self.bm.faces.new([a[0], b[0], b[1], a[1]])
            f_top = self.bm.faces.new([a[3], a[2], b[2], b[3]])
            f_in.smooth = smooth_curve
            f_out.smooth = smooth_curve
            f_bot.smooth = False
            f_top.smooth = False
        # End caps
        fc0 = self.bm.faces.new([rings[0][0], rings[0][1], rings[0][2], rings[0][3]])
        fc1 = self.bm.faces.new([rings[-1][0], rings[-1][3], rings[-1][2], rings[-1][1]])
        fc0.smooth = False
        fc1.smooth = False

    def add_arc_profile_sweep(self, profile_rz, th_start_deg, th_end_deg, segs=28, smooth=True):
        """Sweeps a closed 2D (radius, z) polygon along the stage arc (for ornate cornices, roofs, balconies)."""
        m = len(profile_rz)
        rings = []
        for i in range(segs + 1):
            t = i / segs
            th = th_start_deg + (th_end_deg - th_start_deg) * t
            ring = []
            for r, z in profile_rz:
                x, y = arc_xy(r, th)
                ring.append(self.bm.verts.new(self._to_local((x, y, z))))
            rings.append(ring)
        for i in range(segs):
            rA, rB = rings[i], rings[i + 1]
            for j in range(m):
                jn = (j + 1) % m
                f = self.bm.faces.new([rA[j], rA[jn], rB[jn], rB[j]])
                f.smooth = smooth
        # Cap ends
        f0 = self.bm.faces.new(list(reversed(rings[0])))
        f1 = self.bm.faces.new(rings[-1])
        f0.smooth = False
        f1.smooth = False

    def add_torus(self, center, major_r, minor_r, major_segs=32, minor_segs=10,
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
                pt = Vector((r * cu, r * su, minor_r * sv))
                ring.append(self.bm.verts.new(mat @ pt))
            rings.append(ring)
        count = major_segs
        for i in range(count):
            rA = rings[i]
            rB = rings[(i + 1) % len(rings)]
            for j in range(minor_segs):
                jn = (j + 1) % minor_segs
                f = self.bm.faces.new([rA[j], rB[j], rB[jn], rA[jn]])
                f.smooth = True
        if not closed:
            f0 = self.bm.faces.new(list(reversed(rings[0])))
            f1 = self.bm.faces.new(rings[-1])
            f0.smooth = False
            f1.smooth = False

    def add_pointed_arch(self, r_arc, th1_deg, th2_deg, z_spring, z_apex,
                         thickness_r=0.22, thickness_z=0.20, steps_half=5):
        """Sweeps a pointed Gothic arch along the cylindrical stage arc between th1 and th2."""
        th_mid = 0.5 * (th1_deg + th2_deg)
        pts = []
        # Left rising curve to pointed apex
        for i in range(steps_half + 1):
            t = i / steps_half
            th = th1_deg + (th_mid - th1_deg) * (1.0 - math.cos(t * math.pi * 0.5))
            z = z_spring + (z_apex - z_spring) * math.sin(t * math.pi * 0.5) ** 0.85
            x, y = arc_xy(r_arc, th)
            pts.append((x, y, z))
        # Right descending curve from pointed apex
        for i in range(1, steps_half + 1):
            t = i / steps_half
            th = th_mid + (th2_deg - th_mid) * math.sin(t * math.pi * 0.5)
            z = z_spring + (z_apex - z_spring) * math.cos(t * math.pi * 0.5) ** 0.85
            x, y = arc_xy(r_arc, th)
            pts.append((x, y, z))
        self.add_sweep_tube(pts, thickness_r * 0.5, thickness_z * 0.5, sides=5, closed=False, smooth=True)

    def add_semicircle_arch(self, r_arc, th1_deg, th2_deg, z_spring, arch_h,
                            thickness_r=0.24, thickness_z=0.22, steps=12):
        """Sweeps a classical Roman semicircular arch along the stage arc."""
        th_mid = 0.5 * (th1_deg + th2_deg)
        half_span = 0.5 * (th2_deg - th1_deg)
        pts = []
        for i in range(steps + 1):
            ang = math.pi * (1.0 - i / steps)
            th = th_mid + half_span * math.cos(ang)
            z = z_spring + arch_h * math.sin(ang)
            x, y = arc_xy(r_arc, th)
            pts.append((x, y, z))
        self.add_sweep_tube(pts, thickness_r * 0.5, thickness_z * 0.5, sides=5, closed=False, smooth=True)

    def add_extruded_slab_local(self, pts_2d, depth_y, center, rot_euler=(0.0, 0.0, 0.0)):
        """Extrudes a 2D (x, z) polygon along local Y by [-depth_y/2, +depth_y/2]."""
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        mat = Matrix.Translation(self._to_local(center)) @ rot
        hy = depth_y * 0.5
        v_front = [self.bm.verts.new(mat @ Vector((px, -hy, pz))) for px, pz in pts_2d]
        v_back = [self.bm.verts.new(mat @ Vector((px, +hy, pz))) for px, pz in pts_2d]
        n = len(pts_2d)
        ff = self.bm.faces.new(v_front)
        fb = self.bm.faces.new(list(reversed(v_back)))
        ff.smooth = False
        fb.smooth = False
        for i in range(n):
            inext = (i + 1) % n
            fs = self.bm.faces.new([v_front[i], v_back[i], v_back[inext], v_front[inext]])
            fs.smooth = False

    def add_flame(self, base_pos, radius=0.06, height=0.20, segs=8):
        """Sculpted teardrop candle / brazier flame."""
        prof = [
            (0.0, 0.0),
            (radius * 0.85, height * 0.18),
            (radius * 1.00, height * 0.36),
            (radius * 0.68, height * 0.62),
            (radius * 0.25, height * 0.84),
            (0.0, height),
        ]
        self.add_lathe(prof, base_pos, segments=segs, smooth=True, cap_ends=False)

    def add_spider_lily(self, center, radius=0.22, rot_euler=(0.0, 0.0, 0.0)):
        """Stylized 6-petal curved crimson lycoris / spider-lily blossom (Phrolova motif)."""
        rot = Euler(rot_euler, "XYZ").to_matrix().to_4x4()
        c = Vector(center)
        for k in range(6):
            a = 2.0 * math.pi * k / 6.0
            ca, sa = math.cos(a), math.sin(a)
            pts = []
            for j in range(5):
                t = j / 4.0
                rr = radius * t
                zz = radius * (0.38 * math.sin(t * math.pi * 0.85) - 0.16 * (t ** 2))
                local = rot @ Vector((ca * rr, sa * rr, zz))
                pts.append(c + local)
            self.add_sweep_tube(pts, radius * 0.075, radius * 0.028, sides=5, closed=False, smooth=True)

    def add_tapered_sweep_tube(self, pts, radii, sides=8, closed=False, smooth=True, cap_ends=True):
        """Sweeps a variable-radius circular cross section along a 3D polyline (for organic tree trunks/branches)."""
        n = len(pts)
        if n < 2 or len(radii) != n:
            return
        local_pts = [self._to_local(p) for p in pts]
        rings = []
        prev_n = None
        for i, (p, rad) in enumerate(zip(local_pts, radii)):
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
                normal = (prev_n - t * prev_n.dot(t))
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
                offset = normal * (math.cos(a) * rad) + b * (math.sin(a) * rad)
                ring.append(self.bm.verts.new(p + offset))
            rings.append(ring)
        count = n if closed else n - 1
        for i in range(count):
            rA = rings[i]
            rB = rings[(i + 1) % n]
            for s in range(sides):
                sn = (s + 1) % sides
                f = self.bm.faces.new([rA[s], rA[sn], rB[sn], rB[s]])
                f.smooth = smooth
        if cap_ends and not closed:
            f0 = self.bm.faces.new(list(reversed(rings[0])))
            f0.smooth = False
            f1 = self.bm.faces.new(rings[-1])
            f1.smooth = False

    def add_blossom_cluster(self, center, rx, ry, rz, lobes=3, seed=0):
        """Stylized organic multi-lobe sakura foliage cloud (avoids stiff rigid single spheres)."""
        cx, cy, cz = center
        self.add_sphere((cx, cy, cz), 1.0, segs=8, rings=5, scale=(rx, ry, rz))
        for k in range(lobes):
            ang = seed * 1.618 + k * (2.0 * math.pi / max(1, lobes))
            ox = math.cos(ang) * rx * 0.52
            oy = math.sin(ang) * ry * 0.45
            oz = ((k % 2) * 2 - 1) * rz * 0.28
            sc = 0.68 + 0.16 * ((k + seed) % 2)
            self.add_sphere((cx + ox, cy + oy, cz + oz), 1.0, segs=7, rings=4,
                            scale=(rx * sc, ry * sc, rz * sc * 0.92))

    def add_lotus_flower(self, center, radius=0.34, rot_z=0.0):
        """Sculpted 2-tier pointed-petal floating lotus blossom (for Mirror Lake)."""
        cx, cy, cz = center
        for tier, (n_pet, r_base, r_tip, z_tip, w_pet) in enumerate([
            (8, radius * 0.18, radius * 1.02, radius * 0.24, radius * 0.28),
            (6, radius * 0.14, radius * 0.68, radius * 0.42, radius * 0.20),
        ]):
            phase = rot_z + (math.pi / n_pet if tier == 1 else 0.0)
            for k in range(n_pet):
                a = phase + 2.0 * math.pi * k / n_pet
                ca, sa = math.cos(a), math.sin(a)
                tx, ty = -sa, ca
                p0 = self._to_local((cx + ca * r_base, cy + sa * r_base, cz + 0.01))
                pm = self._to_local((cx + ca * (r_tip * 0.56), cy + sa * (r_tip * 0.56), cz + z_tip * 0.42))
                pl = self._to_local((cx + ca * (r_tip * 0.54) + tx * w_pet, cy + sa * (r_tip * 0.54) + ty * w_pet, cz + z_tip * 0.52))
                pr = self._to_local((cx + ca * (r_tip * 0.54) - tx * w_pet, cy + sa * (r_tip * 0.54) - ty * w_pet, cz + z_tip * 0.52))
                pt = self._to_local((cx + ca * r_tip, cy + sa * r_tip, cz + z_tip))
                v0 = self.bm.verts.new(p0)
                vl = self.bm.verts.new(pl)
                vr = self.bm.verts.new(pr)
                vt = self.bm.verts.new(pt)
                vm = self.bm.verts.new(pm)
                for tri in ([v0, vl, vm], [v0, vm, vr], [vl, vt, vm], [vm, vt, vr]):
                    f = self.bm.faces.new(tri)
                    f.smooth = True

    def finalize(self, add_box_uv=False, uv_scale=0.32):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[:])
        if add_box_uv:
            uv_layer = self.bm.loops.layers.uv.verify()
            for f in self.bm.faces:
                n = f.normal
                ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
                for lp in f.loops:
                    co = lp.vert.co + self.origin
                    if az >= ax and az >= ay:
                        u, v = co.x * uv_scale, co.y * uv_scale
                    elif ax >= ay and ax >= az:
                        u, v = co.y * uv_scale, co.z * uv_scale
                    else:
                        u, v = co.x * uv_scale, co.z * uv_scale
                    lp[uv_layer].uv = (u, v)
        me = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(me)
        self.bm.free()
        me.update()
        obj = bpy.data.objects.new(self.name, me)
        obj.location = self.origin
        bpy.context.collection.objects.link(obj)
        obj.data.materials.append(self.material)
        return obj


# ============================================================
# VENUE 1: 绯红歌剧殿 · 弗洛洛交响演奏厅 (phrolova_opera.glb)
# ============================================================
def build_phrolova_opera():
    clear_scene()
    otex = generate_opera_textures()

    m_obsidian = make_mat("Mat_ObsidianStone", (0.058, 0.052, 0.078), metallic=0.18, roughness=0.40,
                          orm_img=otex["stone_orm"], normal_img=otex["stone_nrm"], normal_strength=0.42)
    m_marble = make_mat("Mat_DarkOperaMarble", (0.105, 0.068, 0.095), metallic=0.12, roughness=0.22, coat=0.45,
                        tex_img=otex["marble"], orm_img=otex["marble_orm"],
                        normal_img=otex["marble_nrm"], normal_strength=0.35)
    m_gold = make_mat("Mat_AntiqueGold", (0.86, 0.65, 0.26), metallic=0.93, roughness=0.20, coat=0.25)
    m_velvet = make_mat("Mat_CrimsonVelvet", (0.22, 0.006, 0.023), metallic=0.02, roughness=0.78,
                        orm_img=otex["velvet_orm"], normal_img=otex["velvet_nrm"], normal_strength=0.48)
    m_pipes = make_mat("Mat_OrganPipes", (0.52, 0.39, 0.23), metallic=0.90, roughness=0.29)
    m_chan_gold = make_mat("Mat_ChandelierGold", (0.92, 0.74, 0.34), metallic=0.92, roughness=0.18,
                           emission=(0.95, 0.62, 0.22), emission_strength=0.35)
    m_ruby = make_mat("Mat_RubyRoseGlass", (0.38, 0.012, 0.04), metallic=0.06, roughness=0.26,
                      emission=(0.75, 0.035, 0.07), emission_strength=.56)
    m_glow = make_mat("Mat_OperaCandleGlow", (1.0, 0.68, 0.24), metallic=0.04, roughness=0.14,
                      emission=(1.0, 0.56, 0.14), emission_strength=2.15)

    b_obs = MeshBucket("OperaObsidianArch", m_obsidian)
    b_mrb = MeshBucket("OperaDarkMarble", m_marble)
    b_gld = MeshBucket("OperaAntiqueGold", m_gold)
    b_vel = MeshBucket("OperaCrimsonDrapes", m_velvet)
    b_pip = MeshBucket("OperaPipeOrgan", m_pipes)
    b_rby = MeshBucket("OperaRoseGlass", m_ruby, origin=(0.0, 8.58, 3.75))
    # Animated accents (clean world origins for rotation / pulse)
    b_chan = MeshBucket("ChandelierRing", m_chan_gold, origin=(0.0, 1.85, 5.05))
    b_glow = MeshBucket("OrganGlow", m_glow, origin=(0.0, 8.20, 2.80))

    # 1. Grand Curved Stepped Opera Terrace Plinth (R = 6.3..9.5m, -104..+104 deg)
    b_mrb.add_arc_band(6.30, 9.50, SKIRT_Z, 0.14, -104, 104, segs=28)
    b_obs.add_arc_band(7.05, 9.50, 0.14, 0.34, -103, 103, segs=28)
    b_gld.add_arc_band(6.27, 6.35, 0.11, 0.17, -104, 104, segs=28)
    b_gld.add_arc_band(7.02, 7.10, 0.31, 0.37, -103, 103, segs=28)

    # Outer curved obsidian acoustic rear wall behind colonnade & balconies
    b_obs.add_arc_band(8.85, 9.35, 0.34, 6.95, -96, 96, segs=34)
    b_gld.add_arc_band(8.78, 8.88, 6.65, 6.98, -96, 96, segs=34)

    # 2. Towering Baroque-Gothic Fluted Colonnade + Pointed Proscenium Arches
    r_col = 7.35
    col_thetas = [-102, -80, -58, -36, -18, 18, 36, 58, 80, 102]
    for th in col_thetas:
        x, y = arc_xy(r_col, th)
        rz = arc_tangent_rot_z(th)
        # Stepped marble pedestal
        b_mrb.add_box((x, y, 0.62), (0.64, 0.64, 0.60), (0, 0, rz))
        b_gld.add_box((x, y, 0.35), (0.72, 0.72, 0.08), (0, 0, rz))
        b_gld.add_box((x, y, 0.94), (0.70, 0.70, 0.08), (0, 0, rz))
        # Fluted obsidian pilaster column
        b_obs.add_cyl((x, y, 0.98), (x, y, 5.55), 0.24, 0.21, sides=12,
                      flute_amp=0.07, flute_count=6, cap0=False, cap1=False)
        # Antique gold base torus, mid-band, and gothic capital
        b_gld.add_lathe([(0.29, 0.0), (0.27, 0.10), (0.25, 0.18)], (x, y, 0.96), segments=7, cap_ends=False)
        b_gld.add_lathe([(0.23, 0.0), (0.255, 0.05), (0.23, 0.10)], (x, y, 3.25), segments=7, cap_ends=False)
        b_gld.add_lathe([
            (0.21, 0.0), (0.26, 0.14), (0.34, 0.34), (0.37, 0.44), (0.32, 0.50)
        ], (x, y, 5.52), segments=9)
        b_gld.add_box((x, y, 6.06), (0.74, 0.74, 0.11), (0, 0, rz))

    # Pointed Gothic Arches between consecutive columns
    for i in range(len(col_thetas) - 1):
        t1, t2 = col_thetas[i], col_thetas[i + 1]
        is_center = (t1 == -18 and t2 == 18)
        z_sp = 5.45 if not is_center else 5.35
        z_ap = 6.72 if not is_center else 7.45
        b_obs.add_pointed_arch(r_col, t1, t2, z_sp, z_ap, thickness_r=0.30, thickness_z=0.34, steps_half=5)
        b_gld.add_pointed_arch(r_col - 0.11, t1, t2, z_sp - 0.05, z_ap - 0.14, thickness_r=0.11, thickness_z=0.12, steps_half=5)

    # Crown cornice & gilded proscenium crest atop central arch
    b_obs.add_arc_band(7.15, 7.75, 6.80, 7.22, -102, 102, segs=28)
    b_gld.add_arc_band(7.05, 7.35, 6.72, 6.84, -102, 102, segs=28)
    b_gld.add_arc_band(7.08, 7.40, 7.18, 7.32, -102, 102, segs=28)
    # Central baroque crest medallion
    xc, yc = arc_xy(r_col - 0.15, 0.0)
    b_gld.add_torus((xc, yc, 7.42), 0.42, 0.065, major_segs=14, minor_segs=3, rot_euler=(math.pi * 0.5, 0, 0))
    b_rby.add_spider_lily((xc, yc - 0.06, 7.42), radius=0.34, rot_euler=(math.pi * 0.5, 0, 0))

    # 3. Monumental Gilded Symphony Pipe Organ (center rear, R = 8.10m, theta -17..+17 deg)
    # Tiered carved organ console & windchest (Z = 0.34..1.65m — hero centerpiece behind piano!)
    b_mrb.add_arc_band(7.72, 8.65, 0.34, 1.52, -17.5, 17.5, segs=16)
    b_gld.add_arc_band(7.65, 7.82, 1.48, 1.66, -18.0, 18.0, segs=16)
    b_gld.add_arc_band(7.66, 7.78, 0.52, 0.62, -17.5, 17.5, segs=16)
    # Ornate gilded gothic blind-arches across the lower organ facade (visible at Y = 0.6..1.5m!)
    for oi in range(-5, 6):
        th_o = oi * 2.9
        xo, yo = arc_xy(7.68, th_o)
        b_gld.add_cyl((xo, yo, 0.60), (xo, yo, 1.48), 0.032, 0.032, sides=5)
    for oi in range(-5, 5):
        b_gld.add_pointed_arch(7.68, oi * 2.9, (oi + 1) * 2.9, 1.24, 1.47, thickness_r=0.045, thickness_z=0.05, steps_half=4)

    # 27 Sculpted Organ Pipes in 3 Dramatic Gothic Towers + Sweeping Flats
    n_pipes = 27
    for pi in range(n_pipes):
        u = (pi / (n_pipes - 1)) * 2.0 - 1.0  # -1..+1
        th_p = u * 16.0
        au = abs(u)
        # Tall center tower (au < 0.25), dip mid-flats, tall outer bass towers (au > 0.72)
        if au < 0.28:
            h_pipe = 3.85 - au * 2.2
            r_pipe = 0.088 - au * 0.04
            r_pos = 7.82
        elif au > 0.70:
            h_pipe = 3.55 - abs(au - 0.86) * 2.6
            r_pipe = 0.084 - abs(au - 0.86) * 0.05
            r_pos = 7.86
        else:
            h_pipe = 1.95 + 0.95 * abs(au - 0.49) / 0.22
            r_pipe = 0.056
            r_pos = 8.02
        xp, yp = arc_xy(r_pos, th_p)
        z_base = 1.60
        # Conical pipe foot + cylindrical resonator body + mitered crown
        b_pip.add_cyl((xp, yp, z_base), (xp, yp, z_base + 0.34), r_pipe * 0.28, r_pipe, sides=8, cap0=False, cap1=False)
        b_pip.add_cyl((xp, yp, z_base + 0.34), (xp, yp, z_base + h_pipe), r_pipe, r_pipe * 0.97, sides=10, cap0=False)
        b_gld.add_cyl((xp, yp, z_base + 0.32), (xp, yp, z_base + 0.39), r_pipe * 1.12, r_pipe * 1.12, sides=8, cap0=False, cap1=False)
        # Recessed mouth and crest collar break up the long polished tubes.
        b_obs.add_box((xp, yp-r_pipe, z_base+.52), (r_pipe*1.18, .016, .094), (0, 0, arc_tangent_rot_z(th_p)))
        b_gld.add_cyl((xp,yp,z_base+h_pipe-.09), (xp,yp,z_base+h_pipe-.045),
                      r_pipe*1.11, r_pipe*1.11, sides=8, cap0=False, cap1=False)
    # Gilded horizontal pipe-rack binder bands
    b_gld.add_arc_band(7.72, 7.84, 2.75, 2.86, -16.8, 16.8, segs=18)
    b_gld.add_arc_band(7.74, 7.86, 3.85, 3.96, -16.8, 16.8, segs=18)

    # 4. Ornate Gothic Rose-Window Halo rising behind Organ (glTF center: (0, 3.75, -8.58), R = 2.05m)
    rose_c = Vector((0.0, 8.58, 3.75))
    b_gld.add_torus(rose_c, 2.05, 0.12, major_segs=28, minor_segs=4, rot_euler=(math.pi * 0.5, 0, 0))
    b_gld.add_torus(rose_c, 1.25, 0.065, major_segs=22, minor_segs=4, rot_euler=(math.pi * 0.5, 0, 0))
    b_gld.add_torus(rose_c, 0.48, 0.055, major_segs=14, minor_segs=3, rot_euler=(math.pi * 0.5, 0, 0))
    # 12 radial tracery mullions + petal rings
    for k in range(12):
        a = 2.0 * math.pi * k / 12.0
        p0 = rose_c + Vector((math.cos(a) * 0.48, 0.0, math.sin(a) * 0.48))
        p1 = rose_c + Vector((math.cos(a) * 2.02, 0.0, math.sin(a) * 2.02))
        b_gld.add_cyl(p0, p1, 0.036, 0.036, sides=5)
        pm = rose_c + Vector((math.cos(a + math.pi / 12.0) * 1.62, 0.0, math.sin(a + math.pi / 12.0) * 1.62))
        b_gld.add_torus(pm, 0.28, 0.032, major_segs=10, minor_segs=5, rot_euler=(math.pi * 0.5, 0, 0))
    # Backlit deep ruby-crimson stained-glass rose disc (OperaRoseGlass)
    glass = art.packed_image("OperaLancets", art.leaded_glass(True))
    m_glass = make_mat("Mat_Rosace", (1, 1, 1), roughness=.5, tex_img=glass,
                       emission=(1, 1, 1), emission_strength=.78)
    nt = m_glass.node_tree
    nt.links.new(next(n for n in nt.nodes if n.type == 'TEX_IMAGE').outputs['Color'],
                 next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Emission Color'])
    # Recessed rosettes with leaded radial glass, inset between the two box tiers.
    pane = bpy.data.meshes.new("RosePanes")
    verts, uv, faces = [], [], []
    for angle in (0, -47, 47, -69, 69, -90, 90, 115, 141, 167, 193, 219, 245):
        r, z, radius = (8.65, 3.75, 1.99) if not angle else (8.64, 3.02, .77)
        ax, ay = arc_xy(r, angle)
        ca, sa = math.cos(math.radians(angle)), math.sin(math.radians(angle))
        if angle:
            b_gld.add_torus((*arc_xy(8.62, angle), z), radius, .045, major_segs=14, minor_segs=3,
                            rot_euler=(math.pi/2, 0, -math.radians(angle)))
        start = len(verts)
        for j in range(32):
            dx, dz = math.cos(j*math.pi/16), math.sin(j*math.pi/16)
            verts.append((ax + dx*ca*radius, ay - dx*sa*radius, z + dz*radius))
            uv.append((.5+.5*dx, .5+.5*dz))
        faces.append(tuple(range(start, start+32)))
    pane.from_pydata(verts, [], faces)
    layer = pane.uv_layers.new()
    for loop in pane.loops:
        layer.data[loop.index].uv = uv[loop.vertex_index]
    pane.materials.append(m_glass)
    bpy.context.collection.objects.link(bpy.data.objects.new("RosePanes", pane))

    # 5. Sweeping Sculpted Crimson Velvet Theater Drapes with Golden Tie-Backs
    # Flanking central proscenium (theta = +-21..+-33) and outer wings (theta = +-82..+-94)
    def add_sculpted_drape(th_inner, th_outer, r_drape, z_bot, z_top, z_tie, pinch_side):
        """Creates a pleated volumetric velvet curtain with waist pinch + golden tie-back."""
        segs_u = 14
        segs_v = 5
        grid_f, grid_b = [], []
        th_c = 0.5 * (th_inner + th_outer)
        half_w = 0.5 * abs(th_outer - th_inner)
        for iv in range(segs_v + 1):
            v = iv / segs_v
            z = z_bot + (z_top - z_bot) * v
            # Smooth Gaussian pinch at waist tie height
            dist_tie = (z - z_tie) / 1.35
            pinch = 1.0 - 0.58 * math.exp(-dist_tie * dist_tie)
            shift = pinch_side * (1.0 - pinch) * half_w * 0.62
            row_f, row_b = [], []
            for iu in range(segs_u + 1):
                u = (iu / segs_u) * 2.0 - 1.0
                th = th_c + shift + u * half_w * pinch
                pleat = 0.14 * math.sin(iu * math.pi * 0.92) * (0.45 + 0.55 * pinch)
                xf, yf = arc_xy(r_drape - 0.07 + pleat, th)
                xb, yb = arc_xy(r_drape + 0.07 + pleat, th)
                row_f.append(b_vel.bm.verts.new(b_vel._to_local((xf, yf, z))))
                row_b.append(b_vel.bm.verts.new(b_vel._to_local((xb, yb, z))))
            grid_f.append(row_f)
            grid_b.append(row_b)
        for iv in range(segs_v):
            for iu in range(segs_u):
                ff = b_vel.bm.faces.new([
                    grid_f[iv][iu], grid_f[iv][iu + 1],
                    grid_f[iv + 1][iu + 1], grid_f[iv + 1][iu],
                ])
                fb = b_vel.bm.faces.new([
                    grid_b[iv][iu + 1], grid_b[iv][iu],
                    grid_b[iv + 1][iu], grid_b[iv + 1][iu + 1],
                ])
                ff.smooth = True
                fb.smooth = True
        # Stitch left/right edges
        for iv in range(segs_v):
            b_vel.bm.faces.new([grid_b[iv][0], grid_f[iv][0], grid_f[iv + 1][0], grid_b[iv + 1][0]])
            b_vel.bm.faces.new([grid_f[iv][-1], grid_b[iv][-1], grid_b[iv + 1][-1], grid_f[iv + 1][-1]])
        # Golden braided tie-back ring + hanging tassel at pinch waist
        th_tie = th_c + pinch_side * 0.58 * half_w * 0.62
        xt, yt = arc_xy(r_drape, th_tie)
        b_gld.add_torus((xt, yt, z_tie), 0.34, 0.055, major_segs=14, minor_segs=4)
        b_gld.add_lathe([(0.0, 0.0), (0.09, 0.14), (0.04, 0.36), (0.0, 0.42)],
                        (xt, yt, z_tie - 0.44), segments=10)

    add_sculpted_drape(-33, -19, 6.95, 0.18, 6.45, 2.05, -1.0)
    add_sculpted_drape(19, 33, 6.95, 0.18, 6.45, 2.05, +1.0)
    add_sculpted_drape(-96, -82, 6.95, 0.18, 6.45, 2.15, -1.0)
    add_sculpted_drape(82, 96, 6.95, 0.18, 6.45, 2.15, +1.0)
    # Top crimson velvet proscenium valance swag
    b_vel.add_arc_band(6.88, 7.18, 6.18, 6.72, -35, 35, segs=24)
    b_gld.add_arc_band(6.85, 7.12, 6.12, 6.22, -35, 35, segs=24)

    # 6. Curved 2-Tier Gilded Opera Balcony Boxes (left & right wings: +-36..+-98 deg)
    for sign in (-1, 1):
        t_a, t_b = (36, 98) if sign > 0 else (-98, -36)
        for z_floor in (1.38, 3.62):
            # Cantilevered marble slab + gilded cornice + crimson velvet parapet
            b_mrb.add_arc_band(7.55, 8.85, z_floor - 0.16, z_floor, t_a, t_b, segs=10)
            b_gld.add_arc_band(7.44, 7.64, z_floor - 0.12, z_floor + 0.06, t_a, t_b, segs=10)
            b_vel.add_arc_band(7.52, 7.66, z_floor + 0.06, z_floor + 0.88, t_a, t_b, segs=10)
            b_gld.add_arc_band(7.45, 7.68, z_floor + 0.86, z_floor + 0.96, t_a, t_b, segs=10)
            # Box divider gilded balusters & warm wall sconces
            for k in range(5):
                th_b = t_a + (t_b - t_a) * (k + 0.5) / 5.0
                xb, yb = arc_xy(7.46, th_b)
                b_gld.add_cyl((xb, yb, z_floor + 0.08), (xb, yb, z_floor + 0.86), 0.045, 0.055, sides=5, cap0=False, cap1=False)
                # Warm opera box sconce
                xs, ys = arc_xy(7.38, th_b)
                b_gld.add_cyl((xs, ys, z_floor + 0.45), (xs, ys, z_floor + 0.62), 0.03, 0.06, sides=5)
                b_glow.add_flame((xs, ys, z_floor + 0.62), radius=0.055, height=0.17, segs=4)
                # Twin scallops of gold passementerie on the velvet box front.
                for side in (-1, 1):
                    b_gld.add_sweep_tube([
                        (*arc_xy(7.405, th_b + side*j*1.55), z_floor+.73-.31*math.sin(j*math.pi/4))
                        for j in range(5)], .018, .018, sides=3)

    # 7. Six Gothic Floor Candelabras with Crimson Spider-Lily Filigree (R = 5.65m, Z = -0.14..2.22m)
    for th in (-84, -56, -28, 28, 56, 84):
        xc, yc = arc_xy(5.65, th)
        rz = arc_tangent_rot_z(th)
        # Stepped obsidian-gold candelabra stand
        b_obs.add_lathe([
            (0.30, SKIRT_Z), (0.28, 0.14), (0.18, 0.28), (0.09, 0.46),
            (0.065, 1.55), (0.12, 1.72), (0.08, 1.82),
        ], (xc, yc, 0.0), segments=12)
        b_gld.add_lathe([(0.31, 0.12), (0.29, 0.18), (0.19, 0.24)], (xc, yc, 0.0), segments=12)
        b_gld.add_lathe([(0.13, 1.68), (0.16, 1.76), (0.11, 1.86)], (xc, yc, 0.0), segments=12)
        # 3-branch gothic candelabra arms + warm crystal flames
        for arm_off in (-0.28, 0.0, 0.28):
            ca, sa = math.cos(rz), math.sin(rz)
            ax = xc + ca * arm_off
            ay = yc + sa * arm_off
            az = 2.02 if arm_off != 0.0 else 2.16
            if arm_off != 0.0:
                b_gld.add_sweep_tube([
                    (xc, yc, 1.76),
                    (xc + ca * arm_off * 0.55, yc + sa * arm_off * 0.55, 1.74),
                    (ax, ay, az - 0.05),
                ], 0.022, 0.022, sides=5)
            else:
                b_gld.add_cyl((xc, yc, 1.80), (ax, ay, az - 0.04), 0.028, 0.024, sides=5)
            b_gld.add_lathe([(0.02, 0.0), (0.068, 0.04), (0.052, 0.06)], (ax, ay, az - 0.05), segments=6)
            b_glow.add_flame((ax, ay, az + 0.01), radius=0.052, height=0.18, segs=4)
        # Vivid crimson spider-lily blossom accent on candelabra collar (Phrolova signature!)
        b_rby.add_spider_lily((xc, yc, 1.54), radius=0.25, rot_euler=(0.0, 0.0, rz))

    # 8. Floating Ornate Gilded Chandelier Ring (ChandelierRing, Y_gl = 4.48..5.95m, centered at (0, 1.85, 5.05))
    ch_c = Vector((0.0, 1.85, 5.05))
    b_chan.add_torus(ch_c, 3.15, 0.095, major_segs=32, minor_segs=4)
    b_chan.add_torus(ch_c + Vector((0, 0, 0.34)), 2.55, 0.065, major_segs=28, minor_segs=4)
    b_chan.add_torus(ch_c + Vector((0, 0, -0.18)), 1.25, 0.06, major_segs=22, minor_segs=4)
    # Central chandelier finial spire & crown
    b_chan.add_lathe([
        (0.0, -0.52), (0.14, -0.34), (0.28, -0.12), (0.16, 0.16),
        (0.32, 0.42), (0.12, 0.72), (0.0, 0.92),
    ], ch_c, segments=12)
    # 12 radial scroll spokes + candelabra sconces + hanging crystal spires
    for k in range(12):
        a = 2.0 * math.pi * k / 12.0
        ca, sa = math.cos(a), math.sin(a)
        p_in = ch_c + Vector((ca * 1.25, sa * 1.25, -0.16))
        p_mid = ch_c + Vector((ca * 2.25, sa * 2.25, 0.24))
        p_out = ch_c + Vector((ca * 3.15, sa * 3.15, 0.0))
        b_chan.add_sweep_tube([p_in, p_mid, p_out], 0.036, 0.036, sides=5)
        # Candle sconce & glowing crystal finial
        b_chan.add_lathe([
            (0.0, -0.34), (0.065, -0.14), (0.035, 0.0), (0.095, 0.08),
            (0.042, 0.14), (0.042, 0.36), (0.075, 0.48), (0.0, 0.64),
        ], p_out, segments=5)

    # Audience boxes face the organ. Reuse the shell, velvet and lancet materials.
    b_mrb.add_arc_band(6.30, 9.50, SKIRT_Z, .14, 104, 256, segs=24)
    b_gld.add_arc_band(6.27, 6.35, .11, .17, 104, 256, segs=24)
    b_obs.add_arc_band(8.85, 9.35, .14, 7.2, 96, 264, segs=24)
    b_obs.add_arc_band(7.15, 7.75, 6.80, 7.22, 102, 258, segs=24)
    for z in (.22, 3.99):
        b_mrb.add_arc_band(7.36, 8.92, z-.10, z+.09, 102, 258, segs=24)
        b_vel.add_arc_band(7.42, 7.64, z+.09, z+.87, 102, 258, segs=24)
        b_gld.add_arc_band(7.36, 7.68, z+.84, z+.95, 102, 258, segs=24)
    for th in range(102, 258, 26):
        if th > 102:
            b_obs.add_cyl(art.polar(7.32, th, .12), art.polar(7.32, th, 6.9), .26, .19, sides=5)
        b_gld.add_pointed_arch(7.18, th, th+26, 5.46, 6.85, thickness_r=.16, thickness_z=.18, steps_half=4)
        for a in (th+6, th+20):
            for z in (1.36, 5.14):
                b_gld.add_cyl(art.polar(7.5, a, z-.25), art.polar(7.5, a, z), .064, .03, sides=4)
                b_glow.add_flame(art.polar(7.5, a, z), radius=.065, height=.21, segs=4)

    for b, use_uv, uvs in [
        (b_obs, True, 0.28),
        (b_mrb, True, 0.26),
        (b_gld, False, 0.45),
        (b_vel, True, 0.55),
        (b_pip, False, 0.35),
        (b_rby, False, 0.35),
        (b_chan, False, 0.35),
        (b_glow, False, 0.35),
    ]:
        b.finalize(add_box_uv=use_uv, uv_scale=uvs)

    art.finish_set()
    out_path = os.path.join(OUT_DIR, "phrolova_opera.glb")
    return export_venue(
        out_path, "Phrolova Opera Hall (绯红歌剧殿)",
        ["ChandelierRing", "OrganGlow", "OperaRoseGlass"],
        min_radius=4.45, overhead=4.20, calls=(5, 10),
    )


# ============================================================
# Each venue has one canonical builder. Never silently export an obsolete half set.
if __name__ == "__main__":
    from build_moonlit_sakura import build_moonlit_sakura
    from build_mirror_lake import build_mirror_lake
    from build_qinglv_pavilion import build_qinglv_pavilion
    from build_spring_sakura import build_spring_sakura
    from build_baroque_library import main as build_baroque_library

    builders = {
        "phrolova": build_phrolova_opera,
        "moon_sakura": build_moonlit_sakura,
        "mirror_lake": build_mirror_lake,
        "qinglv": build_qinglv_pavilion,
        "spring_sakura": build_spring_sakura,
        "baroque_library": build_baroque_library,
    }
    only = sys.argv[sys.argv.index("--only")+1:] if "--only" in sys.argv else builders
    for key in only:
        builders[key]()
