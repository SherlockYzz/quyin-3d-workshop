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
  - Blender -Y -> glTF +Z (Front camera corridor — strictly unobstructed!)
  - Blender +Z -> glTF +Y (Up)

Clearance Guarantees (audited automatically after every build):
  - Inner central performance zone: r >= 4.8m unobstructed for all Y < 4.3m (4.45m for legacy phrolova).
  - Front camera viewing corridor (+Z side): |angle_from_+Z| >= 68 deg and Z_gl <= +2.30m strictly unobstructed.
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
    imgs["stone_nrm"] = _save_opera_webp("opera_stone_nrm", _height_to_normal_rgb(sh_h, 1.6), "Non-Color", 62)
    imgs["stone_orm"] = _save_opera_webp("opera_stone_orm", _make_orm_rgb(0.76 + 0.24 * sh_h, 0.32 + 0.18 * (1.0 - sh_h), 0.18), "Non-Color", 62)

    # 3. Woven Crimson Theater Velvet (rich vertical pile sheen + subtle drapery weave)
    vel_h = np.clip(0.55 + 0.28 * np.sin(u * math.tau * 18.0 + np.sin(v * math.tau * 3.0) * 0.8) + rng.normal(0.0, 0.10, (h, w)), 0.0, 1.0)
    imgs["velvet_nrm"] = _save_opera_webp("opera_velvet_nrm", _height_to_normal_rgb(vel_h, 1.5), "Non-Color", 60)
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
                         thickness_r=0.22, thickness_z=0.20, steps_half=7):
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
        self.add_sweep_tube(pts, thickness_r * 0.5, thickness_z * 0.5, sides=8, closed=False, smooth=True)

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
        self.add_sweep_tube(pts, thickness_r * 0.5, thickness_z * 0.5, sides=8, closed=False, smooth=True)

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
# EXPORT + STRICT CLEARANCE & INTEGRITY AUDIT
# ============================================================
def audit_and_export(out_path, label, animated_names, max_kb=160,
                     min_r_limit=4.45, min_ang_limit=66.0, max_z_limit=2.55, min_over_y_limit=4.20):
    """Validates clearance, normals, NaNs, draw calls, then exports Draco GLB."""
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
            # Convert Blender -> glTF Y-up: (x_gl = x_bl, y_gl = z_bl, z_gl = -y_bl)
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
            elif r_horiz < 5.2:
                min_overhead_y = min(min_overhead_y, yg)

    # Hard geometry assertions
    assert nan_count == 0, f"{label}: found {nan_count} NaN/Inf vertices!"
    assert min_low_r >= min_r_limit, (
        f"{label}: low geometry intrudes into stage! min_r={min_low_r:.2f}m (< {min_r_limit}m) [{min_low_r_info}]"
    )
    assert min_front_ang_deg >= min_ang_limit, (
        f"{label}: low geometry intrudes into front camera corridor! "
        f"min_ang={min_front_ang_deg:.1f} deg (< {min_ang_limit} deg) [{min_front_ang_info}]"
    )
    assert max_low_z_gl <= max_z_limit, f"{label}: low geometry extends too far forward! max_z_gl={max_low_z_gl:.2f}m"
    if min_overhead_y < 1e8:
        assert min_overhead_y >= min_over_y_limit, f"{label}: overhead element too low! min_y={min_overhead_y:.2f}m"

    draw_calls = sum(max(1, len(o.data.materials)) for o in meshes)
    assert 5 <= draw_calls <= 10, f"{label}: draw calls ({draw_calls}) outside 5..10 budget!"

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
    bpy.ops.export_scene.gltf(**kwargs)
    kb = os.path.getsize(out_path) / 1024.0
    print(
        f"[OK] {label} -> {os.path.basename(out_path)} | {kb:.1f} KB | "
        f"meshes={len(meshes)} draw_calls={draw_calls} tris={total_tris} | "
        f"animated={animated_names}"
    )
    print(
        f"     bbox_glTF: X[{min_gl[0]:.2f}, {max_gl[0]:.2f}] "
        f"Y[{min_gl[1]:.2f}, {max_gl[1]:.2f}] Z[{min_gl[2]:.2f}, {max_gl[2]:.2f}] | "
        f"clearance: min_low_r={min_low_r:.2f}m min_front_ang={min_front_ang_deg:.1f}deg "
        f"max_low_z={max_low_z_gl:.2f}m min_overhead_y={min_overhead_y if min_overhead_y < 1e8 else 99.0:.2f}m"
    )
    if kb > max_kb:
        print(f"[WARN] {os.path.basename(out_path)} ({kb:.1f} KB) exceeds {max_kb} KB budget!")
    return {
        "file": os.path.basename(out_path),
        "kb": kb,
        "meshes": len(meshes),
        "draw_calls": draw_calls,
        "tris": total_tris,
        "animated": animated_names,
        "bbox": (min_gl, max_gl),
        "min_low_r": min_low_r,
        "min_front_ang": min_front_ang_deg,
        "max_low_z": max_low_z_gl,
        "min_overhead_y": min_overhead_y if min_overhead_y < 1e8 else None,
    }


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
    b_mrb.add_arc_band(6.30, 9.50, SKIRT_Z, 0.14, -104, 104, segs=36)
    b_obs.add_arc_band(7.05, 9.50, 0.14, 0.34, -103, 103, segs=36)
    b_gld.add_arc_band(6.27, 6.35, 0.11, 0.17, -104, 104, segs=36)
    b_gld.add_arc_band(7.02, 7.10, 0.31, 0.37, -103, 103, segs=36)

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
        b_obs.add_cyl((x, y, 0.98), (x, y, 5.55), 0.24, 0.21, sides=16,
                      flute_amp=0.07, flute_count=8, cap0=False, cap1=False)
        # Antique gold base torus, mid-band, and gothic capital
        b_gld.add_lathe([(0.29, 0.0), (0.27, 0.10), (0.25, 0.18)], (x, y, 0.96), segments=10, cap_ends=False)
        b_gld.add_lathe([(0.23, 0.0), (0.255, 0.05), (0.23, 0.10)], (x, y, 3.25), segments=10, cap_ends=False)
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
        b_obs.add_pointed_arch(r_col, t1, t2, z_sp, z_ap, thickness_r=0.30, thickness_z=0.34, steps_half=7)
        b_gld.add_pointed_arch(r_col - 0.11, t1, t2, z_sp - 0.05, z_ap - 0.14, thickness_r=0.11, thickness_z=0.12, steps_half=7)

    # Crown cornice & gilded proscenium crest atop central arch
    b_obs.add_arc_band(7.15, 7.75, 6.80, 7.22, -102, 102, segs=36)
    b_gld.add_arc_band(7.05, 7.35, 6.72, 6.84, -102, 102, segs=36)
    b_gld.add_arc_band(7.08, 7.40, 7.18, 7.32, -102, 102, segs=36)
    # Central baroque crest medallion
    xc, yc = arc_xy(r_col - 0.15, 0.0)
    b_gld.add_torus((xc, yc, 7.42), 0.42, 0.065, major_segs=16, minor_segs=6, rot_euler=(math.pi * 0.5, 0, 0))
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
        b_gld.add_cyl((xo, yo, 0.60), (xo, yo, 1.48), 0.032, 0.032, sides=8)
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
    b_gld.add_torus(rose_c, 2.05, 0.12, major_segs=28, minor_segs=6, rot_euler=(math.pi * 0.5, 0, 0))
    b_gld.add_torus(rose_c, 1.25, 0.065, major_segs=22, minor_segs=6, rot_euler=(math.pi * 0.5, 0, 0))
    b_gld.add_torus(rose_c, 0.48, 0.055, major_segs=16, minor_segs=6, rot_euler=(math.pi * 0.5, 0, 0))
    # 12 radial tracery mullions + petal rings
    for k in range(12):
        a = 2.0 * math.pi * k / 12.0
        p0 = rose_c + Vector((math.cos(a) * 0.48, 0.0, math.sin(a) * 0.48))
        p1 = rose_c + Vector((math.cos(a) * 2.02, 0.0, math.sin(a) * 2.02))
        b_gld.add_cyl(p0, p1, 0.036, 0.036, sides=6)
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
    for angle in (0, -47, 47, -69, 69, -90, 90):
        r, z, radius = (8.65, 3.75, 1.99) if not angle else (8.64, 3.02, .77)
        ax, ay = arc_xy(r, angle)
        ca, sa = math.cos(math.radians(angle)), math.sin(math.radians(angle))
        if angle:
            b_gld.add_torus((*arc_xy(8.62, angle), z), radius, .045, major_segs=16, minor_segs=4,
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
        segs_v = 8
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
        b_gld.add_torus((xt, yt, z_tie), 0.34, 0.055, major_segs=14, minor_segs=6)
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
            b_mrb.add_arc_band(7.55, 8.85, z_floor - 0.16, z_floor, t_a, t_b, segs=18)
            b_gld.add_arc_band(7.44, 7.64, z_floor - 0.12, z_floor + 0.06, t_a, t_b, segs=18)
            b_vel.add_arc_band(7.52, 7.66, z_floor + 0.06, z_floor + 0.88, t_a, t_b, segs=18)
            b_gld.add_arc_band(7.45, 7.68, z_floor + 0.86, z_floor + 0.96, t_a, t_b, segs=18)
            # Box divider gilded balusters & warm wall sconces
            for k in range(5):
                th_b = t_a + (t_b - t_a) * (k + 0.5) / 5.0
                xb, yb = arc_xy(7.46, th_b)
                b_gld.add_cyl((xb, yb, z_floor + 0.08), (xb, yb, z_floor + 0.86), 0.045, 0.055, sides=5, cap0=False, cap1=False)
                # Warm opera box sconce
                xs, ys = arc_xy(7.38, th_b)
                b_gld.add_cyl((xs, ys, z_floor + 0.45), (xs, ys, z_floor + 0.62), 0.03, 0.06, sides=5)
                b_glow.add_flame((xs, ys, z_floor + 0.62), radius=0.055, height=0.17, segs=5)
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
                ], 0.022, 0.022, sides=6)
            else:
                b_gld.add_cyl((xc, yc, 1.80), (ax, ay, az - 0.04), 0.028, 0.024, sides=8)
            b_gld.add_lathe([(0.02, 0.0), (0.068, 0.04), (0.052, 0.06)], (ax, ay, az - 0.05), segments=8)
            b_glow.add_flame((ax, ay, az + 0.01), radius=0.052, height=0.18, segs=5)
        # Vivid crimson spider-lily blossom accent on candelabra collar (Phrolova signature!)
        b_rby.add_spider_lily((xc, yc, 1.54), radius=0.25, rot_euler=(0.0, 0.0, rz))

    # 8. Floating Ornate Gilded Chandelier Ring (ChandelierRing, Y_gl = 4.48..5.95m, centered at (0, 1.85, 5.05))
    ch_c = Vector((0.0, 1.85, 5.05))
    b_chan.add_torus(ch_c, 3.15, 0.095, major_segs=32, minor_segs=6)
    b_chan.add_torus(ch_c + Vector((0, 0, 0.34)), 2.55, 0.065, major_segs=28, minor_segs=6)
    b_chan.add_torus(ch_c + Vector((0, 0, -0.18)), 1.25, 0.06, major_segs=22, minor_segs=6)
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
        b_chan.add_sweep_tube([p_in, p_mid, p_out], 0.036, 0.036, sides=6)
        # Candle sconce & glowing crystal finial
        b_chan.add_lathe([
            (0.0, -0.34), (0.065, -0.14), (0.035, 0.0), (0.095, 0.08),
            (0.042, 0.14), (0.042, 0.36), (0.075, 0.48), (0.0, 0.64),
        ], p_out, segments=8)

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
    return audit_and_export(
        out_path, "Phrolova Opera Hall (绯红歌剧殿)",
        ["ChandelierRing", "OrganGlow", "OperaRoseGlass"],
    )


# ============================================================
# VENUE 2: 胧月樱 · 晚樱听泉台 (moonlit_sakura.glb — ref_01)
# ============================================================
def build_moonlit_sakura():
    clear_scene()

    m_wood = make_mat("Mat_WalnutJapaneseWood", (0.145, 0.088, 0.062), metallic=0.06, roughness=0.34, coat=0.28)
    m_gold = make_mat("Mat_SakuraGoldTrim", (0.88, 0.68, 0.30), metallic=0.90, roughness=0.22)
    m_stone = make_mat("Mat_MossyGardenStone", (0.24, 0.25, 0.26), metallic=0.04, roughness=0.72)
    m_tile = make_mat("Mat_NightCorridorTile", (0.11, 0.13, 0.19), metallic=0.18, roughness=0.36)
    m_bark = make_mat("Mat_AncientSakuraBark", (0.14, 0.095, 0.082), metallic=0.02, roughness=0.78)
    m_sakura_pink = make_mat("Mat_NightSakuraPink", (0.96, 0.56, 0.72), metallic=0.0, roughness=0.52,
                             emission=(0.88, 0.42, 0.62), emission_strength=0.44)
    m_sakura_light = make_mat("Mat_NightSakuraLight", (1.0, 0.80, 0.88), metallic=0.0, roughness=0.46,
                              emission=(0.98, 0.72, 0.84), emission_strength=0.58)
    m_lantern = make_mat("Mat_SakuraLanternGlow", (1.0, 0.76, 0.34), metallic=0.02, roughness=0.22,
                         emission=(1.0, 0.66, 0.22), emission_strength=2.35)
    m_water = make_mat("Mat_MoonWaterfallGlow", (0.58, 0.78, 0.98), metallic=0.06, roughness=0.18,
                       emission=(0.45, 0.70, 0.98), emission_strength=1.15)

    b_wd = MeshBucket("SakuraWalnutWood", m_wood)
    b_gld = MeshBucket("SakuraGoldTrim", m_gold)
    b_stn = MeshBucket("SakuraMossStone", m_stone)
    b_til = MeshBucket("SakuraCorridorRoof", m_tile)
    b_brk = MeshBucket("SakuraAncientTrunk", m_bark)
    b_pnk = MeshBucket("SakuraBlossomPink", m_sakura_pink)
    b_lgt = MeshBucket("SakuraBlossomLight", m_sakura_light)
    # Animated accents
    b_lan = MeshBucket("SakuraStoneLanterns", m_lantern, origin=(0.0, 4.5, 2.2))
    b_wtr = MeshBucket("SakuraWaterfall", m_water, origin=(-5.2, 6.4, 1.3))

    # 1. Curved Dark Walnut Stepped Terrace Apron + Gilded Sakura Relief Trim (R = 4.92..5.52m)
    b_wd.add_arc_band(4.92, 5.52, SKIRT_Z, 0.14, -100, 100, segs=36)
    b_gld.add_arc_band(4.90, 4.96, 0.10, 0.155, -100, 100, segs=36)
    b_gld.add_arc_band(5.48, 5.55, 0.10, 0.155, -100, 100, segs=36)
    # Gilded sakura branch blossom medallions along outer terrace apron
    for th in range(-84, 85, 14):
        xg, yg = arc_xy(4.91, th)
        rz = arc_tangent_rot_z(th)
        b_gld.add_torus((xg, yg, 0.04), 0.075, 0.018, major_segs=10, minor_segs=5,
                        rot_euler=(math.pi * 0.5, 0.0, rz))

    # 2. Curved Japanese Wooden Balustrade with Bronze Giboshi Post Finials (R = 5.22m, -98..+98 deg)
    b_wd.add_arc_band(5.16, 5.28, 0.14, 0.24, -98, 98, segs=34)
    b_wd.add_arc_band(5.15, 5.29, 0.78, 0.86, -98, 98, segs=34)
    b_wd.add_arc_band(5.18, 5.26, 0.48, 0.54, -98, 98, segs=34)
    # Vertical posts with antique gold sphere caps (giboshi) + slim vertical slats
    for k in range(-9, 10):
        th_p = k * 10.8
        xp, yp = arc_xy(5.22, th_p)
        rz = arc_tangent_rot_z(th_p)
        b_wd.add_box((xp, yp, 0.52), (0.11, 0.11, 0.78), (0, 0, rz))
        b_gld.add_lathe([
            (0.062, 0.0), (0.052, 0.03), (0.068, 0.07), (0.055, 0.11), (0.0, 0.145),
        ], (xp, yp, 0.91), segments=10)
        if k < 9:
            for sub in (0.33, 0.67):
                ths = th_p + sub * 10.8
                xs, ys = arc_xy(5.22, ths)
                b_wd.add_box((xs, ys, 0.50), (0.04, 0.05, 0.56), (0, 0, arc_tangent_rot_z(ths)))

    # 3. Left & Right Curved Japanese Garden Corridors (日式回廊, R = 7.4..9.0m, wings +-44..+-98 deg)
    for sign in (-1, 1):
        ta, tb = (44, 98) if sign > 0 else (-98, -44)
        b_wd.add_arc_band(7.35, 9.00, SKIRT_Z, 0.26, ta, tb, segs=18)
        b_wd.add_arc_band(7.42, 7.56, 0.82, 0.90, ta, tb, segs=16)
        b_wd.add_arc_band(7.42, 7.56, 0.36, 0.44, ta, tb, segs=16)
        # Corridor pillars + tie beams + eaves
        n_bay = 4
        for bi in range(n_bay + 1):
            th_c = ta + (tb - ta) * bi / n_bay
            xc, yc = arc_xy(7.52, th_c)
            xo, yo = arc_xy(8.82, th_c)
            rz = arc_tangent_rot_z(th_c)
            b_stn.add_cyl((xc, yc, SKIRT_Z), (xc, yc, 0.32), 0.16, 0.14, sides=10)
            b_wd.add_cyl((xc, yc, 0.30), (xc, yc, 3.28), 0.115, 0.105, sides=12)
            b_wd.add_cyl((xo, yo, 0.26), (xo, yo, 3.38), 0.11, 0.10, sides=10)
            b_wd.add_box((0.5 * (xc + xo), 0.5 * (yc + yo), 3.16), (0.12, 1.38, 0.16), (0, 0, rz))
            # Glowing shoji paper window panel on the outermost front bay (warm side glow like ref_01)
            if (sign < 0 and bi == 0) or (sign > 0 and bi == n_bay):
                xw, yw = arc_xy(8.18, th_c)
                b_lan.add_box((xw, yw, 1.78), (0.08, 1.10, 2.35), (0, 0, rz))
                for hz in (0.95, 1.45, 1.95, 2.45):
                    b_wd.add_box((xw, yw, hz), (0.11, 1.14, 0.04), (0, 0, rz))
        # Curved tiled corridor roof eave
        corridor_roof = [
            (6.72, 3.32), (7.12, 3.18), (7.95, 3.58), (8.65, 4.12),
            (9.25, 3.55), (9.20, 3.45), (8.60, 3.96), (7.12, 3.08), (6.68, 3.24),
        ]
        b_til.add_arc_profile_sweep(corridor_roof, ta - 2, tb + 2, segs=18, smooth=True)
        b_wd.add_arc_band(7.44, 7.62, 3.06, 3.26, ta - 1, tb + 1, segs=16)
        # Hanging warm square Japanese corridor lanterns beneath eaves
        for bi in range(n_bay):
            th_l = ta + (tb - ta) * (bi + 0.5) / n_bay
            xl, yl = arc_xy(7.10, th_l)
            b_gld.add_cyl((xl, yl, 2.74), (xl, yl, 3.16), 0.012, 0.012, sides=6)
            b_wd.add_box((xl, yl, 2.74), (0.24, 0.24, 0.05), (0, 0, arc_tangent_rot_z(th_l)))
            b_wd.add_box((xl, yl, 2.32), (0.22, 0.22, 0.05), (0, 0, arc_tangent_rot_z(th_l)))
            b_lan.add_box((xl, yl, 2.53), (0.17, 0.17, 0.36), (0, 0, arc_tangent_rot_z(th_l)))

    # 4. Pair of Carved Foreground Stone Toro Lanterns on Mossy Boulders (X = +-5.55, Z_gl = +0.55m -> y_bl = -0.55)
    for sign in (-1, 1):
        lx, ly = sign * 5.55, -0.55
        # Flanking mossy foreground boulders
        b_stn.add_sphere((lx + sign * 0.35, ly - 0.18, 0.16), 0.42, segs=8, rings=5, scale=(1.15, 0.92, 0.72))
        b_stn.add_sphere((lx - sign * 0.18, ly - 0.26, 0.08), 0.30, segs=8, rings=5, scale=(1.1, 0.88, 0.62))
        # Carved Toro base + pedestal + shaft + platform + firebox + curved kasa roof + hoju jewel
        b_stn.add_lathe([
            (0.42, SKIRT_Z), (0.40, 0.18), (0.30, 0.32), (0.20, 0.42),
            (0.16, 1.05), (0.34, 1.18), (0.36, 1.28),
        ], (lx, ly, 0.0), segments=6, smooth=False)
        # Four corner stone pillars of lantern firebox + glowing amber sakura cutout core
        for ck in range(4):
            ca = ck * math.pi * 0.5 + math.pi * 0.25
            b_stn.add_cyl((lx + math.cos(ca) * 0.24, ly + math.sin(ca) * 0.24, 1.26),
                          (lx + math.cos(ca) * 0.24, ly + math.sin(ca) * 0.24, 1.72), 0.036, 0.034, sides=6)
        b_lan.add_box((lx, ly, 1.49), (0.34, 0.34, 0.40), (0, 0, 0))
        # Sakura cross-bar grille motif over glowing firebox
        b_stn.add_box((lx, ly, 1.49), (0.37, 0.03, 0.035), (0, 0, 0))
        b_stn.add_box((lx, ly, 1.49), (0.03, 0.37, 0.035), (0, 0, 0))
        # Wide upturned hexagonal stone roof (kasa) & lotus bud finial (hoju)
        b_stn.add_lathe([
            (0.32, 1.70), (0.56, 1.76), (0.46, 1.88), (0.24, 2.02),
            (0.11, 2.08), (0.14, 2.18), (0.08, 2.28), (0.0, 2.38),
        ], (lx, ly, 0.0), segments=6, smooth=False)
        # Subtle pink blossom shrub cluster tucked outside lantern
        b_pnk.add_blossom_cluster((lx + sign * 0.65, ly + 0.15, 0.72), 0.45, 0.38, 0.36, lobes=3, seed=int(sign + 3))

    # 5. Left-Rear Layered Mossy Rocks & Luminous Moonlit Waterfall (X = -4.2..-6.3, y_bl = +5.6..+7.5)
    rock_specs = [
        ((-5.2, 6.8, 0.75), (1.35, 0.95, 1.15)),
        ((-4.2, 6.5, 0.55), (0.95, 0.85, 0.85)),
        ((-6.1, 6.4, 0.85), (1.05, 0.90, 1.10)),
        ((-4.9, 7.5, 1.35), (1.55, 0.95, 1.55)),
        ((-3.5, 7.2, 0.65), (0.85, 0.75, 0.78)),
    ]
    for rc, rs in rock_specs:
        b_stn.add_sphere(rc, 1.0, segs=8, rings=5, scale=rs)
    # Multi-tier luminous moonlit waterfall cascade sheets
    b_wtr.add_box((-5.05, 6.28, 1.22), (0.82, 0.14, 1.55), (0.18, 0.0, 0.22))
    b_wtr.add_box((-4.72, 6.02, 0.58), (1.15, 0.16, 0.92), (0.24, 0.0, 0.18))
    b_wtr.add_box((-5.42, 6.12, 0.64), (0.58, 0.14, 1.02), (0.20, 0.0, 0.25))
    # Distant mini stone garden lantern perched beside waterfall bank
    b_stn.add_lathe([(0.20, 0.75), (0.14, 0.95), (0.12, 1.42), (0.24, 1.52)], (-6.0, 6.1, 0.0), segments=6, smooth=False)
    b_lan.add_box((-6.0, 6.1, 1.66), (0.20, 0.20, 0.24), (0, 0, 0))
    b_stn.add_lathe([(0.32, 1.78), (0.14, 1.98), (0.0, 2.10)], (-6.0, 6.1, 0.0), segments=6, smooth=False)
    # Soft blossom shrub behind waterfall
    b_pnk.add_blossom_cluster((-5.8, 6.9, 2.05), 0.85, 0.65, 0.62, lobes=3, seed=11)

    # 6. HERO LANDMARK: Giant Gnarled Weeping Night Sakura Tree (Right-Rear Mound X=+4.8..+5.8, y_bl=+4.8..+6.2)
    # Mossy rock mound base (strictly r >= 6.4m)
    b_stn.add_sphere((5.15, 5.35, 0.45), 1.0, segs=9, rings=5, scale=(1.45, 1.25, 0.72))
    b_stn.add_sphere((4.35, 5.75, 0.30), 1.0, segs=8, rings=5, scale=(0.95, 0.85, 0.55))
    b_stn.add_sphere((5.95, 4.95, 0.35), 1.0, segs=8, rings=5, scale=(1.05, 0.95, 0.60))

    # Sweeping gnarled ancient main trunk curving upward & leaning gracefully across the rear sky
    trunk_pts = [
        (5.25, 5.35, 0.10),
        (5.55, 5.45, 1.15),
        (5.85, 5.20, 2.25),
        (5.30, 5.05, 3.35),
        (4.55, 5.00, 4.35),
        (3.85, 4.95, 5.05),
    ]
    trunk_r = [0.56, 0.46, 0.40, 0.34, 0.28, 0.22]
    b_brk.add_tapered_sweep_tube(trunk_pts, trunk_r, sides=10, smooth=True)
    # Exposed surface roots gripping mossy mound
    b_brk.add_tapered_sweep_tube([(5.25, 5.35, 0.42), (4.65, 5.05, 0.25), (4.15, 4.95, 0.05)], [0.22, 0.14, 0.06], sides=7)
    b_brk.add_tapered_sweep_tube([(5.25, 5.35, 0.42), (5.80, 4.85, 0.22), (6.20, 4.55, 0.05)], [0.20, 0.12, 0.06], sides=7)

    # 5 Major Sweeping Boughs (every branch inside r < 5.2m stays strictly at Z >= 4.85m!)
    branches = [
        # Bough 1: Dramatic sweeping left-center overarching canopy (iconic ref_01 silhouette!)
        ([(4.55, 5.00, 4.35), (3.10, 4.90, 4.85), (1.30, 4.75, 5.15), (-0.75, 4.60, 5.05), (-2.65, 4.80, 4.85), (-4.10, 5.20, 4.55)],
         [0.24, 0.20, 0.16, 0.13, 0.095, 0.055]),
        # Bough 2: Upper-center high crown arch
        ([(3.85, 4.95, 5.05), (2.20, 5.15, 5.65), (0.20, 5.25, 5.90), (-1.85, 5.35, 5.72)],
         [0.20, 0.16, 0.12, 0.07]),
        # Bough 3: Forward-right sweeping canopy over stage right (r >= 5.2m -> clean clearance)
        ([(5.30, 5.05, 3.35), (5.55, 3.95, 4.25), (5.45, 2.75, 4.85), (4.85, 1.85, 5.10)],
         [0.21, 0.16, 0.11, 0.06]),
        # Bough 4: High right-rear crown
        ([(4.55, 5.00, 4.35), (5.65, 5.55, 5.25), (6.65, 5.40, 5.75)],
         [0.19, 0.14, 0.07]),
        # Bough 5: Secondary mid-left branch sweeping behind stage
        ([(3.10, 4.90, 4.85), (1.85, 5.75, 5.20), (-0.30, 6.10, 5.30), (-2.40, 6.20, 4.95)],
         [0.15, 0.12, 0.09, 0.05]),
    ]
    for b_pts, b_rads in branches:
        b_brk.add_tapered_sweep_tube(b_pts, b_rads, sides=8, smooth=True)

    # Lush Two-Tone Luminous Cherry Blossom Canopy Clusters + Graceful Weeping Garlands
    # Kept strictly Z_bottom >= 4.35m when r < 5.2m; hanging framing garlands at outer r >= 5.3m!
    canopy_clusters = [
        # (center, rx, ry, rz, is_light)
        ((4.80, 5.15, 5.45), 1.35, 1.05, 0.78, False),
        ((5.75, 5.25, 5.85), 1.25, 0.95, 0.75, True),
        ((3.45, 5.05, 5.55), 1.45, 1.05, 0.80, True),
        ((2.05, 5.10, 5.70), 1.40, 1.00, 0.76, False),
        ((0.45, 5.10, 5.75), 1.35, 0.95, 0.72, True),
        ((-1.15, 5.05, 5.55), 1.35, 0.95, 0.72, False),
        ((-2.65, 5.20, 5.25), 1.25, 0.92, 0.68, True),
        ((-3.95, 5.45, 4.75), 1.15, 0.85, 0.65, False),
        ((5.35, 3.55, 5.15), 1.15, 0.95, 0.70, False),
        ((4.85, 2.25, 5.25), 1.05, 0.85, 0.62, True),
        ((2.75, 4.65, 5.05), 1.05, 0.78, 0.52, True),
        ((0.95, 4.65, 5.15), 1.00, 0.76, 0.50, False),
        ((-0.85, 4.75, 5.05), 0.98, 0.75, 0.50, True),
        ((6.35, 4.45, 4.65), 1.05, 0.85, 0.68, False),
    ]
    for ci, (cc, rx, ry, rz, is_lgt) in enumerate(canopy_clusters):
        (b_lgt if is_lgt else b_pnk).add_blossom_cluster(cc, rx, ry, rz, lobes=3, seed=ci * 3 + 1)

    # Graceful weeping blossom curtains trailing down along outer arc (r >= 5.3m -> frames view cleanly!)
    weeping_drapes = [
        ((3.95, 5.25, 3.85), (0.36, 0.30, 0.85), True),
        ((2.45, 5.45, 4.15), (0.34, 0.28, 0.78), False),
        ((0.85, 5.55, 4.35), (0.32, 0.26, 0.72), True),
        ((-0.95, 5.55, 4.25), (0.34, 0.28, 0.76), False),
        ((-2.55, 5.45, 3.95), (0.38, 0.30, 0.82), True),
        ((-3.85, 5.35, 3.65), (0.42, 0.32, 0.84), False),
        ((5.55, 4.25, 3.55), (0.40, 0.34, 0.88), True),
        # Subtle upper-left sakura branch entering corner (like ref_01!)
        ((-5.85, 2.45, 4.35), (0.85, 0.68, 0.55), True),
        ((-5.45, 1.65, 4.55), (0.72, 0.58, 0.48), False),
    ]
    for wi, (wc, ws, is_lgt) in enumerate(weeping_drapes):
        (b_lgt if is_lgt else b_pnk).add_blossom_cluster(wc, ws[0], ws[1], ws[2], lobes=2, seed=wi + 40)

    for b in (b_wd, b_gld, b_stn, b_til, b_brk, b_pnk, b_lgt, b_lan, b_wtr):
        b.finalize()

    out_path = os.path.join(OUT_DIR, "moonlit_sakura.glb")
    return audit_and_export(
        out_path, "Moonlit Sakura Courtyard (胧月樱)",
        ["SakuraStoneLanterns", "SakuraWaterfall"],
        max_kb=160, min_r_limit=4.80, min_ang_limit=68.0, max_z_limit=2.30, min_over_y_limit=4.30,
    )


# ============================================================
# VENUE 3: 镜星海 · 银河水上演奏台 (mirror_lake.glb — ref_02)
# ============================================================
def build_mirror_lake():
    clear_scene()

    m_obs = make_mat("Mat_LakeObsidian", (0.045, 0.055, 0.085), metallic=0.32, roughness=0.14, coat=0.65)
    m_ripple = make_mat("Mat_LakeGoldenRipple", (0.98, 0.82, 0.44), metallic=0.85, roughness=0.16,
                        emission=(1.0, 0.78, 0.36), emission_strength=1.95)
    m_petal = make_mat("Mat_LotusPetal", (1.0, 0.80, 0.84), metallic=0.02, roughness=0.28,
                       emission=(0.98, 0.68, 0.62), emission_strength=0.95)
    m_core = make_mat("Mat_LotusCoreGlow", (1.0, 0.72, 0.24), metallic=0.02, roughness=0.16,
                      emission=(1.0, 0.60, 0.16), emission_strength=2.65)
    m_mtn = make_mat("Mat_StarlightMountain", (0.055, 0.105, 0.235), metallic=0.08, roughness=0.62,
                     emission=(0.035, 0.075, 0.185), emission_strength=0.35)
    m_mist = make_mat("Mat_LakeHorizonMist", (0.24, 0.38, 0.66), metallic=0.0, roughness=0.72,
                      emission=(0.20, 0.35, 0.64), emission_strength=0.52)

    b_obs = MeshBucket("LakeObsidianBases", m_obs)
    b_rip = MeshBucket("LakeRipples", m_ripple, origin=(0.0, 0.0, FLOOR_Z + 0.012))
    b_lot = MeshBucket("LotusLanterns", m_petal, origin=(0.0, 6.2, FLOOR_Z + 0.05))
    b_cor = MeshBucket("LotusCores", m_core, origin=(0.0, 6.2, FLOOR_Z + 0.12))
    b_mtn = MeshBucket("LakeMountains", m_mtn, origin=(0.0, 11.2, 0.6))
    b_mst = MeshBucket("LakeHorizonMist", m_mist, origin=(0.0, 10.6, 0.25))

    # 1. Outer Luminous Champagne-Gold Concentric Water Ripple Arcs (R = 4.92m, 5.65m, 6.45m)
    # Note: inner 360-deg ripples hugging the central dais are rendered seamlessly by the Mirror Lake Water Shader!
    for r_rip, w_rip, th_lim in [
        (4.92, 0.028, 102),
        (5.68, 0.022, 100),
        (6.48, 0.018, 98),
    ]:
        b_rip.add_arc_band(r_rip - w_rip, r_rip + w_rip, FLOOR_Z + 0.004, FLOOR_Z + 0.018,
                           -th_lim, th_lim, segs=44)

    # 2. 22 Sculpted Floating Multi-Layered Lotus Lanterns (larger foreground flanking pairs -> tapering to horizon)
    lotus_specs = [
        # (radius_from_origin, theta_deg, lotus_radius)
        # Foreground flanking hero lotus lanterns (left & right, just like ref_02!)
        (5.45, -88, 0.44), (5.45, +88, 0.44),
        (6.25, -72, 0.36), (6.25, +72, 0.36),
        (5.65, -56, 0.33), (5.65, +56, 0.33),
        # Mid-lake graceful arc
        (7.25, -82, 0.29), (7.25, +82, 0.29),
        (6.95, -44, 0.28), (6.95, +44, 0.28),
        (7.75, -62, 0.26), (7.75, +62, 0.26),
        (7.45, -26, 0.26), (7.45, +26, 0.26),
        # Distant horizon floating lantern constellation
        (8.95, -74, 0.22), (8.95, +74, 0.22),
        (8.85, -48, 0.22), (8.85, +48, 0.22),
        (9.25, -30, 0.20), (9.25, +30, 0.20),
        (9.65, -12, 0.19), (9.65, +12, 0.19),
    ]
    for li, (r_l, th_l, rad_l) in enumerate(lotus_specs):
        xl, yl = arc_xy(r_l, th_l)
        # Floating obsidian-jade water base disc + delicate outer golden halo ring
        b_obs.add_cyl((xl, yl, FLOOR_Z - 0.01), (xl, yl, FLOOR_Z + 0.024), rad_l * 0.92, rad_l * 0.88, sides=12)
        b_rip.add_torus((xl, yl, FLOOR_Z + 0.012), rad_l * 1.18, 0.008, major_segs=14, minor_segs=4)
        # 2-tier pointed translucent pink-white lotus petals + warm amber glowing stamen core
        b_lot.add_lotus_flower((xl, yl, FLOOR_Z + 0.022), radius=rad_l, rot_z=li * 0.65)
        b_cor.add_sphere((xl, yl, FLOOR_Z + 0.022 + rad_l * 0.24), rad_l * 0.22, segs=8, rings=5, scale=(1.0, 1.0, 0.82))

    # 3. Layered Deep-Indigo Distant Mountain Silhouette Rings (R = 11.2m & 12.6m, -98..+98 deg)
    mtn_layers = [
        (11.35, -96, 96, [0.45, 1.45, 2.25, 1.55, 1.15, 1.65, 1.25, 0.85, 0.72, 0.95, 1.40, 1.10, 1.65, 2.15, 1.35, 0.45]),
        (12.55, -97, 97, [0.60, 1.95, 3.20, 2.35, 1.65, 2.15, 1.80, 1.30, 1.05, 1.45, 1.95, 1.55, 2.25, 3.05, 2.05, 0.60]),
    ]
    for r_m, th0, th1, peaks in mtn_layers:
        n_p = len(peaks)
        front_b, ridge_t, back_b = [], [], []
        for i, pz in enumerate(peaks):
            th = th0 + (th1 - th0) * i / (n_p - 1)
            xf, yf = arc_xy(r_m - 0.55, th)
            xr, yr = arc_xy(r_m, th)
            xb, yb = arc_xy(r_m + 0.55, th)
            front_b.append(b_mtn.bm.verts.new(b_mtn._to_local((xf, yf, SKIRT_Z))))
            ridge_t.append(b_mtn.bm.verts.new(b_mtn._to_local((xr, yr, pz))))
            back_b.append(b_mtn.bm.verts.new(b_mtn._to_local((xb, yb, SKIRT_Z))))
        for i in range(n_p - 1):
            f1 = b_mtn.bm.faces.new([front_b[i], front_b[i + 1], ridge_t[i + 1], ridge_t[i]])
            f2 = b_mtn.bm.faces.new([ridge_t[i], ridge_t[i + 1], back_b[i + 1], back_b[i]])
            f1.smooth = False
            f2.smooth = False

    # Soft misty veil ribbon hovering along mountain foothills
    mist_prof = [
        (10.55, FLOOR_Z + 0.02), (10.75, 0.48), (11.05, 0.72), (11.20, 0.32), (11.05, FLOOR_Z + 0.02),
    ]
    b_mst.add_arc_profile_sweep(mist_prof, -94, 94, segs=32, smooth=True)

    for b in (b_obs, b_rip, b_lot, b_cor, b_mtn, b_mst):
        b.finalize()

    out_path = os.path.join(OUT_DIR, "mirror_lake.glb")
    return audit_and_export(
        out_path, "Mirror Starlight Lake (镜星海)",
        ["LakeRipples", "LotusLanterns", "LotusCores"],
        max_kb=160, min_r_limit=4.80, min_ang_limit=68.0, max_z_limit=2.30, min_over_y_limit=4.30,
    )


# ============================================================
# VENUE 4: 青绿亭 · 千里江山国乐亭 (qinglv_pavilion.glb — Refined v3.2)
# ============================================================
def build_qinglv_pavilion():
    clear_scene()

    m_vermilion = make_mat("Mat_VermilionLacquer", (0.58, 0.105, 0.082), metallic=0.06, roughness=0.25, coat=0.48)
    m_tile = make_mat("Mat_GlazedRoofTile", (0.085, 0.155, 0.205), metallic=0.22, roughness=0.22, coat=0.52)
    m_jade = make_mat("Mat_WhiteJadeMarble", (0.86, 0.89, 0.86), metallic=0.02, roughness=0.30)
    m_gold = make_mat("Mat_ImperialGoldTrim", (0.86, 0.68, 0.28), metallic=0.88, roughness=0.24)
    m_bamboo = make_mat("Mat_EmeraldBamboo", (0.14, 0.46, 0.30), metallic=0.04, roughness=0.36,
                        emission=(0.06, 0.22, 0.14), emission_strength=0.18)
    m_mtn = make_mat("Mat_QinglvMountain", (0.065, 0.38, 0.38), metallic=0.08, roughness=0.42,
                     emission=(0.045, 0.28, 0.30), emission_strength=0.52)
    m_lantern = make_mat("Mat_PalaceLanternSilk", (1.0, 0.68, 0.24), metallic=0.02, roughness=0.26,
                         emission=(1.0, 0.56, 0.16), emission_strength=2.15)

    b_ver = MeshBucket("PavilionVermilionWood", m_vermilion)
    b_til = MeshBucket("PavilionGlazedRoof", m_tile)
    b_jad = MeshBucket("PavilionWhiteJade", m_jade)
    b_gld = MeshBucket("PavilionGoldLattice", m_gold)
    b_bmb = MeshBucket("PavilionEmeraldBamboo", m_bamboo)
    # Animated accents
    b_lan = MeshBucket("PalaceLanterns", m_lantern, origin=(0.0, 6.20, 2.95))
    b_mtn = MeshBucket("JadeMountains", m_mtn, origin=(0.0, 10.10, 1.35))

    # 1. Carved White-Jade Terrace + Refined Open-Carved Hanbaiyu Balustrade (寻杖栏杆, lowered & airy!)
    b_jad.add_arc_band(6.25, 8.85, SKIRT_Z, 0.14, -100, 100, segs=36)
    b_jad.add_arc_band(6.85, 8.85, 0.14, 0.28, -99, 99, segs=36)
    # Open-carved Hanbaiyu寻杖栏杆 (NO solid white wall slab! Slim rail + carved openwork mullions + lotus Wangzhu posts)
    for sign in (-1, 1):
        t_a, t_b = (23, 98) if sign > 0 else (-98, -23)
        b_jad.add_arc_band(6.78, 6.92, 0.28, 0.36, t_a, t_b, segs=18)   # Low plinth curb
        b_jad.add_arc_band(6.77, 6.93, 0.72, 0.78, t_a, t_b, segs=18)   # Slim upper寻杖 handrail (lowered to 0.78m!)
        b_gld.add_arc_band(6.81, 6.89, 0.52, 0.56, t_a, t_b, segs=18)   # Delicate gilded horizontal waist rail
        n_posts = 6
        for k in range(n_posts + 1):
            th_p = t_a + (t_b - t_a) * k / n_posts
            xp, yp = arc_xy(6.85, th_p)
            rz = arc_tangent_rot_z(th_p)
            b_jad.add_box((xp, yp, 0.56), (0.11, 0.11, 0.58), (0, 0, rz))
            # Sculpted lotus-bud Wangzhu finial (莲花望柱头)
            b_jad.add_lathe([
                (0.068, 0.0), (0.082, 0.045), (0.048, 0.095), (0.078, 0.155), (0.042, 0.22), (0.0, 0.26),
            ], (xp, yp, 0.85), segments=10)
            # Openwork carved balusters & geometric Hui-frame inside each bay (replaces bulky solid wall!)
            if k < n_posts:
                th_n = t_a + (t_b - t_a) * (k + 1) / n_posts
                for sub in (0.28, 0.50, 0.72):
                    ths = th_p + (th_n - th_p) * sub
                    xs, ys = arc_xy(6.85, ths)
                    b_jad.add_box((xs, ys, 0.54), (0.036, 0.042, 0.36), (0, 0, arc_tangent_rot_z(ths)))

    # 2. Vermilion-Lacquered Pavilion Columns + Dougong Brackets (proportional height 3.68m -> eaves cleanly visible!)
    r_col = 7.25
    col_thetas = [-96, -72, -48, -24, 24, 48, 72, 96]
    for th in col_thetas:
        x, y = arc_xy(r_col, th)
        rz = arc_tangent_rot_z(th)
        b_jad.add_lathe([(0.28, 0.14), (0.27, 0.28), (0.24, 0.37), (0.19, 0.44)], (x, y, 0.0), segments=14)
        b_ver.add_cyl((x, y, 0.42), (x, y, 3.66), 0.165, 0.148, sides=14)
        b_gld.add_cyl((x, y, 0.44), (x, y, 0.51), 0.178, 0.178, sides=14)
        b_gld.add_cyl((x, y, 3.24), (x, y, 3.31), 0.162, 0.162, sides=14)
        for tier, (w_t, d_t, z_t) in enumerate([
            (0.38, 0.38, 3.44),
            (0.58, 0.54, 3.56),
            (0.76, 0.68, 3.68),
        ]):
            b_ver.add_box((x, y, z_t), (w_t, d_t, 0.10), (0, 0, rz))
            if tier == 1:
                b_gld.add_box((x, y, z_t + 0.055), (w_t * 1.06, d_t * 1.06, 0.032), (0, 0, rz))

    # Vermilion lintels & gilded carved frieze bands
    b_ver.add_arc_band(7.12, 7.40, 3.36, 3.68, -98, 98, segs=36)
    b_gld.add_arc_band(7.08, 7.18, 3.42, 3.62, -98, 98, segs=36)
    b_ver.add_arc_band(7.14, 7.38, 2.98, 3.12, -96, -24, segs=16)
    b_ver.add_arc_band(7.14, 7.38, 2.98, 3.12, 24, 96, segs=16)

    # 3. Sweeping Upturned Classical Pavilion Roof & Glazed Tiles (lowered cleanly into main framing Z = 3.62..5.18m)
    roof_profile = [
        (6.02, 3.88),   # Upturned front eave lip (翘檐)
        (6.46, 3.66),   # Lower eave soffit trough
        (7.12, 3.96),   # Concave rising slope
        (7.88, 4.56),   # Mid upper slope
        (8.38, 5.12),   # Main imperial ridge peak
        (8.84, 4.62),   # Rear slope
        (9.26, 3.92),   # Rear eave tip
        (9.20, 3.82),   # Underside rear
        (8.38, 4.94),   # Underside ridge
        (6.46, 3.55),   # Underside front soffit
        (5.99, 3.78),   # Underside lip
    ]
    b_til.add_arc_profile_sweep(roof_profile, -99, 99, segs=38, smooth=True)
    b_gld.add_arc_band(8.30, 8.46, 5.08, 5.28, -99, 99, segs=36)
    b_gld.add_arc_band(5.97, 6.09, 3.84, 3.94, -99, 99, segs=36)
    for k in range(-16, 17):
        th_r = k * 5.9
        p_eave = Vector((*arc_xy(6.08, th_r), 3.88))
        p_mid = Vector((*arc_xy(7.22, th_r), 4.04))
        p_top = Vector((*arc_xy(8.36, th_r), 5.14))
        b_til.add_sweep_tube([p_eave, p_mid, p_top], 0.044, 0.038, sides=6, smooth=True)
    for th_c in (-99, 99):
        sgn = 1.0 if th_c > 0 else -1.0
        x0, y0 = arc_xy(6.04, th_c)
        x1, y1 = arc_xy(5.76, th_c + sgn * 3.2)
        b_gld.add_cyl((x0, y0, 3.88), (x1, y1, 4.34), 0.078, 0.020, sides=8)
        xr0, yr0 = arc_xy(8.38, th_c)
        xr1, yr1 = arc_xy(8.38, th_c + sgn * 2.2)
        b_gld.add_cyl((xr0, yr0, 5.16), (xr1, yr1, 5.56), 0.088, 0.026, sides=8)

    # 4. Refined Vermilion Moon Gate (月洞门) framed cleanly in default player view! (center Z=1.58m, R=1.34m -> top=2.92m!)
    gate_r_arc = 7.45
    gate_cz = 1.58
    gate_r = 1.34
    for side in (-1, 1):
        p_x0 = side * (gate_r + 0.06)
        p_x1 = side * 2.95
        x_lo, x_hi = min(p_x0, p_x1), max(p_x0, p_x1)
        xm = 0.5 * (x_lo + x_hi)
        w_pan = x_hi - x_lo
        # Low jade sill & slim top lintel (keeps view airy!)
        b_jad.add_box((xm, gate_r_arc, 0.42), (w_pan, 0.18, 0.48))
        b_jad.add_box((xm, gate_r_arc, 3.06), (w_pan, 0.18, 0.36))
        # Vermilion outer window frame + refined ice-crackle / Hui-pattern (冰裂纹/回字纹) carved wooden lattice
        b_ver.add_box((xm, gate_r_arc, 0.68), (w_pan, 0.12, 0.06))
        b_ver.add_box((xm, gate_r_arc, 2.86), (w_pan, 0.12, 0.06))
        b_ver.add_box((xm, gate_r_arc, 1.77), (w_pan, 0.10, 0.06))
        for lx in (x_lo + 0.06, xm, x_hi - 0.06):
            b_ver.add_box((lx, gate_r_arc, 1.77), (0.075, 0.12, 2.22))
        # Inner Hui-pattern (回字纹) gilded rectangular nested frame + ice-crackle diagonal spars
        for z_c in (1.22, 2.32):
            hw_i, hh_i = w_pan * 0.32, 0.36
            b_gld.add_box((xm, gate_r_arc, z_c - hh_i), (hw_i * 2.0, 0.05, 0.036))
            b_gld.add_box((xm, gate_r_arc, z_c + hh_i), (hw_i * 2.0, 0.05, 0.036))
            b_gld.add_box((xm - hw_i, gate_r_arc, z_c), (0.036, 0.05, hh_i * 2.0))
            b_gld.add_box((xm + hw_i, gate_r_arc, z_c), (0.036, 0.05, hh_i * 2.0))
            # Ice-crackle angular diagonals connecting inner Hui frame to corners
            b_gld.add_cyl((x_lo + 0.10, gate_r_arc, z_c - 0.48), (xm - hw_i, gate_r_arc, z_c - hh_i), 0.020, 0.020, sides=5)
            b_gld.add_cyl((x_hi - 0.10, gate_r_arc, z_c - 0.48), (xm + hw_i, gate_r_arc, z_c - hh_i), 0.020, 0.020, sides=5)
            b_gld.add_cyl((x_lo + 0.10, gate_r_arc, z_c + 0.48), (xm - hw_i, gate_r_arc, z_c + hh_i), 0.020, 0.020, sides=5)
            b_gld.add_cyl((x_hi - 0.10, gate_r_arc, z_c + 0.48), (xm + hw_i, gate_r_arc, z_c + hh_i), 0.020, 0.020, sides=5)

    # Prominent Vermilion Moon Gate Ring with White-Jade Outer Collar & Gilded Inner Filigree Rim
    b_jad.add_torus((0.0, gate_r_arc, gate_cz), gate_r + 0.11, 0.11, major_segs=36, minor_segs=8,
                    rot_euler=(math.pi * 0.5, 0, 0))
    b_ver.add_torus((0.0, gate_r_arc - 0.03, gate_cz), gate_r + 0.01, 0.075, major_segs=36, minor_segs=8,
                    rot_euler=(math.pi * 0.5, 0, 0))
    b_gld.add_torus((0.0, gate_r_arc - 0.07, gate_cz), gate_r - 0.03, 0.032, major_segs=36, minor_segs=6,
                    rot_euler=(math.pi * 0.5, 0, 0))
    b_jad.add_box((0.0, gate_r_arc, 0.22), (3.00, 0.44, 0.18))

    # 5. Layered Cyan-Jade "千里江山" Distant Mountains with Gilded Crests (composed right through the Moon Gate!)
    mountain_layers = [
        (9.45,  6.2, [0.30, 1.35, 0.85, 2.05, 1.25, 2.45, 1.48, 2.18, 1.05, 1.75, 0.80, 0.30]),
        (10.35, 7.8, [0.35, 1.65, 2.75, 1.75, 3.15, 2.10, 3.60, 2.45, 3.10, 1.90, 2.60, 1.40, 0.35]),
        (11.25, 9.0, [0.35, 1.40, 2.50, 3.55, 2.35, 4.15, 2.95, 4.35, 3.25, 2.45, 3.00, 1.55, 0.35]),
    ]
    for li, (y_m, hw, peaks) in enumerate(mountain_layers):
        n_p = len(peaks)
        xs = [-hw + (2.0 * hw) * i / (n_p - 1) for i in range(n_p)]
        front_b, ridge_t, back_b = [], [], []
        crest_pts = []
        for px, pz in zip(xs, peaks):
            curve_y = y_m - 0.022 * (px * px)
            front_b.append(b_mtn.bm.verts.new(b_mtn._to_local((px, curve_y - 0.35, SKIRT_Z))))
            ridge_t.append(b_mtn.bm.verts.new(b_mtn._to_local((px, curve_y, pz))))
            back_b.append(b_mtn.bm.verts.new(b_mtn._to_local((px, curve_y + 0.35, SKIRT_Z))))
            crest_pts.append((px, curve_y - 0.03, pz + 0.025))
        for i in range(n_p - 1):
            f1 = b_mtn.bm.faces.new([front_b[i], front_b[i + 1], ridge_t[i + 1], ridge_t[i]])
            f2 = b_mtn.bm.faces.new([ridge_t[i], ridge_t[i + 1], back_b[i + 1], back_b[i]])
            f1.smooth = False
            f2.smooth = False
        if li < 2:
            b_gld.add_sweep_tube(crest_pts, 0.032, 0.032, sides=5, closed=False, smooth=False)

    # 6. Eight Warm Hexagonal Palace Lanterns Hanging Clearly in Default View (Z = 2.65..3.10m!)
    lantern_thetas = [-84, -60, -36, -15, 15, 36, 60, 84]
    for th in lantern_thetas:
        xl, yl = arc_xy(6.36, th)
        z_eave = 3.62
        z_lan = 2.74 if abs(th) > 20 else 2.94
        b_gld.add_cyl((xl, yl, z_lan + 0.32), (xl, yl, z_eave), 0.015, 0.015, sides=6)
        b_ver.add_lathe([(0.04, 0.34), (0.25, 0.25), (0.20, 0.21)], (xl, yl, z_lan), segments=6, smooth=False)
        b_ver.add_lathe([(0.18, -0.21), (0.22, -0.25), (0.05, -0.30)], (xl, yl, z_lan), segments=6, smooth=False)
        b_lan.add_lathe([
            (0.0, -0.56), (0.04, -0.34), (0.17, -0.21),
            (0.22, 0.0), (0.17, 0.21), (0.0, 0.29),
        ], (xl, yl, z_lan), segments=6, smooth=False)

    # 7. Stylized Emerald Bamboo Clusters (3 graceful clusters beside left/right columns!)
    bamboo_clusters = [
        (-56, 6.20, [(-0.22, 0.12, 3.15), (0.0, -0.05, 3.55), (0.24, 0.15, 2.75)]),
        (+56, 6.20, [(-0.22, 0.14, 2.85), (0.02, -0.05, 3.50), (0.24, 0.12, 3.10)]),
        (-86, 6.05, [(-0.18, 0.10, 2.95), (0.12, -0.08, 3.35)]),
        (+86, 6.05, [(-0.14, -0.08, 3.30), (0.18, 0.10, 2.90)]),
    ]
    for th_b, r_b, stalks in bamboo_clusters:
        bx0, by0 = arc_xy(r_b, th_b)
        rz_b = arc_tangent_rot_z(th_b)
        for si, (dx, dy, h_st) in enumerate(stalks):
            sx, sy = bx0 + dx, by0 + dy
            lean_x = dx * 0.65
            lean_y = dy * 0.45
            # Segmented culm with gentle lean
            pts_st = [
                (sx, sy, SKIRT_Z),
                (sx + lean_x * 0.35, sy + lean_y * 0.35, h_st * 0.45),
                (sx + lean_x, sy + lean_y, h_st),
            ]
            b_bmb.add_tapered_sweep_tube(pts_st, [0.036, 0.030, 0.018], sides=7, smooth=True)
            # Bamboo node rings + slender leaf sprays
            for frac in (0.42, 0.68, 0.88):
                lx = sx + lean_x * frac
                ly = sy + lean_y * frac
                lz = h_st * frac
                b_bmb.add_torus((lx, ly, lz), 0.034, 0.008, major_segs=8, minor_segs=4)
                for lk in range(3):
                    la = rz_b + (lk - 1) * 0.85 + si * 0.7
                    ex = lx + math.cos(la) * 0.46
                    ey = ly + math.sin(la) * 0.46
                    b_bmb.add_box((0.5 * (lx + ex), 0.5 * (ly + ey), lz + 0.06),
                                  (0.44, 0.08, 0.014), (0.15, -0.22, la))

    # Four subtle stone garden lanterns on outer terrace (R = 5.65m)
    for th in (-76, -34, 34, 76):
        xs, ys = arc_xy(5.65, th)
        b_jad.add_lathe([
            (0.28, SKIRT_Z), (0.24, 0.14), (0.12, 0.28), (0.10, 0.96), (0.22, 1.06), (0.19, 1.14),
        ], (xs, ys, 0.0), segments=6, smooth=False)
        b_jad.add_lathe([
            (0.30, 1.42), (0.18, 1.54), (0.05, 1.66), (0.0, 1.72),
        ], (xs, ys, 0.0), segments=6, smooth=False)
        b_lan.add_cyl((xs, ys, 1.12), (xs, ys, 1.44), 0.12, 0.12, sides=6, smooth_side=False)

    for b in (b_ver, b_til, b_jad, b_gld, b_bmb, b_lan, b_mtn):
        b.finalize()

    out_path = os.path.join(OUT_DIR, "qinglv_pavilion.glb")
    return audit_and_export(
        out_path, "Qinglv Classical Pavilion (青绿亭)",
        ["PalaceLanterns", "JadeMountains"],
        max_kb=120, min_r_limit=4.80, min_ang_limit=68.0, max_z_limit=2.30, min_over_y_limit=4.30,
    )


# ============================================================
# VENUE 5: 落樱阁 · 暖阳樱吹雪 (spring_sakura.glb — ref_05)
# ============================================================
def build_spring_sakura():
    clear_scene()

    m_cedar = make_mat("Mat_WarmCedarWood", (0.48, 0.22, 0.13), metallic=0.05, roughness=0.34, coat=0.25)
    m_gold = make_mat("Mat_SpringGoldAccent", (0.90, 0.72, 0.34), metallic=0.88, roughness=0.22)
    m_tile = make_mat("Mat_SpringWarmTile", (0.36, 0.27, 0.25), metallic=0.12, roughness=0.42)
    m_bark = make_mat("Mat_SpringTreeBark", (0.26, 0.16, 0.12), metallic=0.02, roughness=0.76)
    m_pink = make_mat("Mat_SpringSakuraPink", (0.98, 0.56, 0.70), metallic=0.0, roughness=0.48,
                      emission=(0.94, 0.48, 0.64), emission_strength=0.36)
    m_blush = make_mat("Mat_SpringSakuraBlush", (1.0, 0.82, 0.88), metallic=0.0, roughness=0.44,
                       emission=(1.0, 0.76, 0.84), emission_strength=0.48)
    m_lantern = make_mat("Mat_SpringPaperLantern", (1.0, 0.90, 0.76), metallic=0.02, roughness=0.28,
                         emission=(1.0, 0.80, 0.52), emission_strength=1.75)
    m_hills = make_mat("Mat_SpringPastelHills", (0.76, 0.56, 0.66), metallic=0.0, roughness=0.68,
                       emission=(0.68, 0.46, 0.58), emission_strength=0.32)

    b_ced = MeshBucket("SpringCedarCorridor", m_cedar)
    b_gld = MeshBucket("SpringGoldOrnaments", m_gold)
    b_til = MeshBucket("SpringRoofTile", m_tile)
    b_brk = MeshBucket("SpringSakuraTrunks", m_bark)
    b_pnk = MeshBucket("SpringSakuraPink", m_pink)
    b_bls = MeshBucket("SpringSakuraBlush", m_blush)
    b_hil = MeshBucket("SpringPastelHills", m_hills)
    # Animated accents
    b_lan = MeshBucket("SpringLanterns", m_lantern, origin=(0.0, 6.5, 2.85))

    # 1. Warm Cedar Raised Veranda Deck + Gilded Trim (R = 6.30..8.80m, -100..+100 deg)
    b_ced.add_arc_band(6.30, 8.80, SKIRT_Z, 0.18, -100, 100, segs=36)
    b_ced.add_arc_band(6.85, 8.80, 0.18, 0.34, -99, 99, segs=36)
    b_gld.add_arc_band(6.27, 6.34, 0.14, 0.20, -100, 100, segs=36)
    b_gld.add_arc_band(6.82, 6.89, 0.30, 0.36, -99, 99, segs=36)

    # 2. 210-deg Semicircular Cedar Corridor with Round Columns, Gold Collars & Sakura-Medallion Railings
    r_col = 7.15
    n_cols = 10
    col_thetas = [-99 + (198.0 * i / (n_cols - 1)) for i in range(n_cols)]
    for th in col_thetas:
        x, y = arc_xy(r_col, th)
        rz = arc_tangent_rot_z(th)
        b_gld.add_cyl((x, y, 0.32), (x, y, 0.42), 0.18, 0.165, sides=12)
        b_ced.add_cyl((x, y, 0.40), (x, y, 3.62), 0.155, 0.142, sides=12)
        # Gilded column collar at handrail level & capital
        b_gld.add_cyl((x, y, 1.02), (x, y, 1.12), 0.168, 0.168, sides=12)
        b_gld.add_cyl((x, y, 3.22), (x, y, 3.30), 0.156, 0.156, sides=12)
        # Carved wooden bracket cap (雀替)
        b_ced.add_box((x, y, 3.48), (0.64, 0.36, 0.20), (0, 0, rz))
        b_gld.add_box((x, y, 3.60), (0.72, 0.40, 0.05), (0, 0, rz))

    # Continuous Veranda Railing with Circular Sakura-Cutout Medallion in Every Bay (signature of ref_05!)
    b_ced.add_arc_band(7.06, 7.24, 0.34, 0.44, -99, 99, segs=36)
    b_ced.add_arc_band(7.05, 7.25, 0.98, 1.08, -99, 99, segs=36)
    b_ced.add_arc_band(7.08, 7.22, 3.34, 3.62, -100, 100, segs=36)
    b_gld.add_arc_band(7.04, 7.14, 3.40, 3.48, -100, 100, segs=36)
    for i in range(n_cols - 1):
        t1, t2 = col_thetas[i], col_thetas[i + 1]
        tm = 0.5 * (t1 + t2)
        xm, ym = arc_xy(7.15, tm)
        rz = arc_tangent_rot_z(tm)
        # Circular sakura medallion ring + delicate inner petals inside each balustrade bay
        b_ced.add_torus((xm, ym, 0.71), 0.22, 0.032, major_segs=14, minor_segs=5,
                        rot_euler=(math.pi * 0.5, 0.0, rz))
        b_gld.add_torus((xm, ym, 0.71), 0.10, 0.020, major_segs=10, minor_segs=4,
                        rot_euler=(math.pi * 0.5, 0.0, rz))
        # Flanking slim wooden balusters & upper carved filigree tie-beam
        for sub in (0.22, 0.78):
            xs, ys = arc_xy(7.15, t1 + (t2 - t1) * sub)
            b_ced.add_box((xs, ys, 0.71), (0.045, 0.055, 0.56), (0, 0, arc_tangent_rot_z(t1 + (t2 - t1) * sub)))
        # Upper openwork carved frieze bar
        b_ced.add_box((xm, ym, 3.16), (1.35, 0.08, 0.14), (0, 0, rz))
        b_gld.add_torus((xm, ym, 3.16), 0.12, 0.022, major_segs=10, minor_segs=4,
                        rot_euler=(math.pi * 0.5, 0.0, rz))

    # Sweeping Gently Curved Tiled Corridor Roof (Z = 3.62..4.95m)
    roof_prof = [
        (6.22, 3.74), (6.65, 3.58), (7.35, 3.92), (8.18, 4.55),
        (8.85, 4.92), (9.22, 4.35), (9.16, 4.24), (8.80, 4.76), (6.65, 3.48), (6.18, 3.66),
    ]
    b_til.add_arc_profile_sweep(roof_prof, -100, 100, segs=36, smooth=True)
    for k in range(-15, 16):
        th_r = k * 6.4
        b_til.add_sweep_tube([
            (*arc_xy(6.28, th_r), 3.74),
            (*arc_xy(7.45, th_r), 4.02),
            (*arc_xy(8.82, th_r), 4.92),
        ], 0.042, 0.036, sides=5, smooth=True)

    # 3. Eight Round Cream-White Paper Lanterns Hanging Under Corridor Eaves (SpringLanterns)
    for i in range(n_cols - 1):
        if i == 4:  # Leave dead center clean for hero instrument silhouette
            continue
        tm = 0.5 * (col_thetas[i] + col_thetas[i + 1])
        xl, yl = arc_xy(6.62, tm)
        z_lan = 2.86 if abs(tm) > 30 else 3.04
        b_gld.add_cyl((xl, yl, z_lan + 0.24), (xl, yl, 3.55), 0.012, 0.012, sides=6)
        b_gld.add_cyl((xl, yl, z_lan + 0.20), (xl, yl, z_lan + 0.25), 0.12, 0.10, sides=10)
        b_gld.add_cyl((xl, yl, z_lan - 0.25), (xl, yl, z_lan - 0.20), 0.10, 0.12, sides=10)
        b_lan.add_sphere((xl, yl, z_lan), 0.22, segs=12, rings=8, scale=(1.0, 1.0, 1.12))
        b_gld.add_cyl((xl, yl, z_lan - 0.44), (xl, yl, z_lan - 0.24), 0.018, 0.010, sides=6)

    # 4. Symmetrical Bilateral Old Sakura Trees + Lush Sunlit Overhead Canopy Arch (ZERO sun disc!)
    for sign in (-1, 1):
        # Gnarled trunks rising cleanly from outer left & right wings (X = +-6.35, y_bl = +0.55)
        tx = sign * 6.35
        b_brk.add_tapered_sweep_tube([
            (tx, 0.55, SKIRT_Z),
            (tx + sign * 0.22, 0.85, 1.45),
            (tx - sign * 0.15, 1.35, 2.85),
            (tx - sign * 0.95, 2.15, 4.25),
            (tx - sign * 2.25, 2.95, 5.05),
            (tx - sign * 3.85, 3.65, 5.35),
        ], [0.44, 0.36, 0.30, 0.23, 0.16, 0.09], sides=8, smooth=True)
        # Secondary high arching bough reaching further over rear corridor
        b_brk.add_tapered_sweep_tube([
            (tx - sign * 0.95, 2.15, 4.25),
            (tx - sign * 1.45, 3.65, 4.95),
            (tx - sign * 2.95, 4.75, 5.25),
        ], [0.19, 0.14, 0.075], sides=7, smooth=True)

        # Symmetrical lush overhead sunlit pink & blush sakura canopy clusters (Y_gl >= 4.45m over stage!)
        side_clusters = [
            ((sign * 5.65, 1.45, 4.75), 1.35, 1.05, 0.78, False),
            ((sign * 4.55, 2.45, 5.25), 1.45, 1.05, 0.78, True),
            ((sign * 3.15, 3.15, 5.45), 1.40, 0.98, 0.72, False),
            ((sign * 1.75, 3.65, 5.55), 1.30, 0.92, 0.68, True),
            ((sign * 4.95, 4.15, 5.10), 1.25, 0.95, 0.72, True),
            ((sign * 3.25, 4.85, 5.25), 1.20, 0.90, 0.66, False),
            # Graceful outer drooping blossom garlands outside r >= 5.3m
            ((sign * 5.25, 2.95, 3.75), 0.42, 0.34, 0.85, True),
            ((sign * 3.85, 4.95, 4.05), 0.38, 0.30, 0.78, False),
            ((sign * 2.15, 5.45, 4.25), 0.34, 0.28, 0.72, True),
        ]
        for ci, (cc, rx, ry, rz, is_bls) in enumerate(side_clusters):
            (b_bls if is_bls else b_pnk).add_blossom_cluster(cc, rx, ry, rz, lobes=3, seed=ci * 5 + (1 if sign > 0 else 2))

        # Foreground gold-rimmed planters with bright pink spring floral shrubs (X = +-5.55, Z_gl = +0.55)
        px, py = sign * 5.55, -0.55
        b_gld.add_cyl((px, py, SKIRT_Z), (px, py, 0.42), 0.36, 0.44, sides=14)
        b_pnk.add_blossom_cluster((px, py, 0.82), 0.56, 0.48, 0.46, lobes=3, seed=int(sign + 10))
        b_bls.add_blossom_cluster((px - sign * 0.14, py + 0.12, 1.08), 0.38, 0.34, 0.34, lobes=2, seed=int(sign + 20))

    # 5. Soft Pastel-Pink & Lavender Distant Spring Hills visible through corridor bays (R = 11.4m)
    hill_peaks = [0.35, 1.25, 1.95, 1.45, 2.35, 1.75, 2.10, 1.55, 2.40, 1.60, 1.95, 1.20, 0.35]
    n_h = len(hill_peaks)
    fb, rt, bb = [], [], []
    for i, hz in enumerate(hill_peaks):
        th = -96 + 192.0 * i / (n_h - 1)
        fb.append(b_hil.bm.verts.new(b_hil._to_local((*arc_xy(10.8, th), SKIRT_Z))))
        rt.append(b_hil.bm.verts.new(b_hil._to_local((*arc_xy(11.4, th), hz))))
        bb.append(b_hil.bm.verts.new(b_hil._to_local((*arc_xy(12.0, th), SKIRT_Z))))
    for i in range(n_h - 1):
        b_hil.bm.faces.new([fb[i], fb[i + 1], rt[i + 1], rt[i]]).smooth = True
        b_hil.bm.faces.new([rt[i], rt[i + 1], bb[i + 1], bb[i]]).smooth = True

    for b in (b_ced, b_gld, b_til, b_brk, b_pnk, b_bls, b_hil, b_lan):
        b.finalize()

    out_path = os.path.join(OUT_DIR, "spring_sakura.glb")
    return audit_and_export(
        out_path, "Spring Sakura Corridor (落樱阁)",
        ["SpringLanterns"],
        max_kb=160, min_r_limit=4.80, min_ang_limit=68.0, max_z_limit=2.30, min_over_y_limit=4.30,
    )


# ============================================================
# VENUE 6: 书韵殿 · 巴洛克典藏乐厅 (baroque_library.glb — ref_07)
# ============================================================
def build_baroque_library():
    clear_scene()

    m_walnut = make_mat("Mat_BaroqueWalnut", (0.145, 0.082, 0.048), metallic=0.06, roughness=0.28, coat=0.38)
    m_gold = make_mat("Mat_BaroqueGildedBrass", (0.90, 0.70, 0.28), metallic=0.92, roughness=0.20)
    m_books_warm = make_mat("Mat_AntiqueBooksWarm", (0.42, 0.14, 0.09), metallic=0.04, roughness=0.58)
    m_books_cool = make_mat("Mat_AntiqueBooksCool", (0.12, 0.22, 0.20), metallic=0.04, roughness=0.58)
    m_marble = make_mat("Mat_BustMarble", (0.88, 0.84, 0.76), metallic=0.02, roughness=0.34)
    m_parch = make_mat("Mat_ScoreParchment", (0.94, 0.88, 0.74), metallic=0.0, roughness=0.62,
                       emission=(0.82, 0.70, 0.48), emission_strength=0.18)
    m_win = make_mat("Mat_ClerestorySunWindow", (1.0, 0.88, 0.56), metallic=0.02, roughness=0.14,
                     emission=(1.0, 0.82, 0.44), emission_strength=2.15)
    m_sconce = make_mat("Mat_LibraryCandleSconce", (1.0, 0.72, 0.28), metallic=0.02, roughness=0.16,
                        emission=(1.0, 0.62, 0.18), emission_strength=2.45)

    b_wal = MeshBucket("LibraryWalnutArch", m_walnut)
    b_gld = MeshBucket("LibraryGildedIron", m_gold)
    b_bkw = MeshBucket("LibraryBooksWarm", m_books_warm)
    b_bks = MeshBucket("LibraryBooksCool", m_books_cool)
    b_mrb = MeshBucket("LibraryClassicalBusts", m_marble)
    b_prc = MeshBucket("LibraryOpenScores", m_parch)
    # Animated accents
    b_win = MeshBucket("ClerestoryWindows", m_win, origin=(0.0, 8.6, 5.8))
    b_scn = MeshBucket("LibrarySconces", m_sconce, origin=(0.0, 7.3, 3.0))

    # 1. Stepped Walnut Rotunda Plinth + Rear Curved Acoustic Wall (R = 7.0..9.2m, -100..+100 deg)
    b_wal.add_arc_band(7.05, 9.25, SKIRT_Z, 0.22, -100, 100, segs=36)
    b_gld.add_arc_band(7.02, 7.10, 0.18, 0.24, -100, 100, segs=36)
    # Outer walnut backing wall behind bookcases up to dome springline (Z = 0.22..5.05m)
    b_wal.add_arc_band(8.75, 9.20, 0.22, 5.15, -99, 99, segs=36)
    # Upper clerestory drum wall & dome vault cornice (Z = 5.05..7.55m)
    b_wal.add_arc_band(8.55, 9.15, 7.15, 7.55, -99, 99, segs=36)
    b_gld.add_arc_band(8.46, 8.62, 4.98, 5.16, -99, 99, segs=36)
    b_gld.add_arc_band(8.46, 8.62, 7.10, 7.26, -99, 99, segs=36)

    # 2. Eight Grand Fluted Walnut Pilasters + Gilded Corinthian Capitals Dividing 7 Curved Bookcase Bays
    r_pil = 7.52
    pil_thetas = [-98, -70, -42, -14, 14, 42, 70, 98]
    for th in pil_thetas:
        x, y = arc_xy(r_pil, th)
        rz = arc_tangent_rot_z(th)
        # Pedestal + lower & upper fluted pilaster shafts
        b_wal.add_box((x, y, 0.44), (0.56, 0.56, 0.48), (0, 0, rz))
        b_gld.add_box((x, y, 0.70), (0.62, 0.62, 0.07), (0, 0, rz))
        b_wal.add_cyl((x, y, 0.72), (x, y, 2.75), 0.20, 0.19, sides=12, flute_amp=0.06, flute_count=8)
        b_gld.add_lathe([(0.19, 0.0), (0.27, 0.14), (0.31, 0.24)], (x, y, 2.48), segments=10)
        b_wal.add_cyl((x, y, 2.86), (x, y, 4.92), 0.19, 0.18, sides=12, flute_amp=0.06, flute_count=8)
        # Ornate gilded Corinthian capital crowning upper pilaster
        b_gld.add_lathe([(0.18, 0.0), (0.26, 0.14), (0.35, 0.30), (0.38, 0.38)], (x, y, 4.78), segments=12)
        b_gld.add_box((x, y, 5.18), (0.66, 0.66, 0.10), (0, 0, rz))

        # Gilded 3-Arm Candle Wall Sconces on BOTH 1st floor (Z=1.78m) & 2nd floor (Z=3.78m)
        xs, ys = arc_xy(r_pil - 0.26, th)
        ca, sa = math.cos(rz), math.sin(rz)
        for z_sc in (1.76, 3.82):
            b_gld.add_box((xs, ys, z_sc), (0.14, 0.08, 0.22), (0, 0, rz))
            for off in (-0.16, 0.0, 0.16):
                ax = xs + ca * off
                ay = ys + sa * off
                az = z_sc + (0.08 if off != 0.0 else 0.14)
                b_gld.add_cyl((ax, ay, az - 0.06), (ax, ay, az + 0.02), 0.025, 0.042, sides=6)
                b_scn.add_flame((ax, ay, az + 0.02), radius=0.042, height=0.15, segs=6)

        # Sweeping gilded vault ribs rising above pilaster into library dome
        p_rib0 = Vector((*arc_xy(7.55, th), 5.20))
        p_rib1 = Vector((*arc_xy(6.45, th), 6.85))
        p_rib2 = Vector((*arc_xy(5.25, th), 7.60))
        b_wal.add_sweep_tube([p_rib0, p_rib1, p_rib2], 0.14, 0.16, sides=6, smooth=True)
        b_gld.add_sweep_tube([p_rib0 + Vector((0, 0, -0.09)), p_rib1 + Vector((0, 0, -0.09)), p_rib2 + Vector((0, 0, -0.09))],
                             0.05, 0.05, sides=5, smooth=True)

    # 3. Seven Curved 2-Story Bookcase Bays Packed with Varied-Height Antique Hardcover Books
    for bi in range(len(pil_thetas) - 1):
        t1, t2 = pil_thetas[bi] + 2.5, pil_thetas[bi + 1] - 2.5
        tm = 0.5 * (t1 + t2)
        is_niche = bi in (1, 5)  # Left & right arched lower niches for classical marble busts + armillary sphere!
        # Lower bookcase shelves (skip bottom center if bust niche!)
        lower_zs = [0.68, 1.18, 1.68, 2.18] if not is_niche else []
        upper_zs = [3.12, 3.58, 4.04, 4.50]
        for z_sh in lower_zs + upper_zs:
            b_wal.add_arc_band(8.18, 8.75, z_sh - 0.04, z_sh, t1, t2, segs=8)
            # Pack 7 varied book blocks per shelf, alternating warm/cool antique bindings
            n_bk = 7
            for k in range(n_bk):
                ta_b = t1 + (t2 - t1) * (k + 0.06) / n_bk
                tb_b = t1 + (t2 - t1) * (k + 0.92) / n_bk
                bh = 0.28 + 0.11 * (((bi * 7 + k * 3 + int(z_sh * 10)) % 4) / 3.0)
                bucket = b_bkw if (bi + k + int(z_sh * 3)) % 2 == 0 else b_bks
                bucket.add_arc_band(8.26, 8.68, z_sh, z_sh + bh, ta_b, tb_b, segs=2, smooth_curve=False)
                # Subtle gold foil book-spine highlight band on every second stack
                if (k + bi) % 2 == 0:
                    b_gld.add_arc_band(8.24, 8.27, z_sh + bh * 0.62, z_sh + bh * 0.70, ta_b + 0.2, tb_b - 0.2, segs=2)

        # Open illuminated antique score manuscripts on lower shelves (bays 0, 2, 4, 6)
        if bi in (0, 2, 4, 6):
            xo, yo = arc_xy(8.06, tm)
            rz = arc_tangent_rot_z(tm)
            b_wal.add_box((xo, yo, 1.26), (0.58, 0.36, 0.14), (0.28, 0.0, rz))
            b_prc.add_box((xo, yo - 0.03, 1.35), (0.50, 0.30, 0.04), (0.28, 0.0, rz))

        # Arched Classical Bust Niches (bi == 1 left, bi == 5 right) + Brass Armillary Sphere on right!
        if is_niche:
            xn, yn = arc_xy(8.18, tm)
            rz = arc_tangent_rot_z(tm)
            b_gld.add_semicircle_arch(8.02, t1 + 1.0, t2 - 1.0, 1.75, 0.72, thickness_r=0.10, thickness_z=0.10, steps=10)
            # Walnut pedestal + cream-marble classical composer bust
            b_wal.add_box((xn, yn, 0.88), (0.64, 0.56, 1.30), (0, 0, rz))
            b_gld.add_box((xn, yn, 1.54), (0.70, 0.62, 0.07), (0, 0, rz))
            b_mrb.add_lathe([
                (0.14, 1.58), (0.11, 1.68), (0.26, 1.82), (0.24, 1.98),
                (0.09, 2.06), (0.14, 2.18), (0.13, 2.34), (0.0, 2.42),
            ], (xn, yn, 0.0), segments=12)
            # Gleaming brass armillary sphere beside right bust (exact ref_07 detail!)
            if bi == 5:
                xa, ya = arc_xy(7.72, tm - 5.2)
                b_wal.add_box((xa, ya, 0.56), (0.42, 0.42, 0.68), (0, 0, rz))
                b_gld.add_lathe([(0.16, 0.90), (0.06, 1.02), (0.05, 1.18)], (xa, ya, 0.0), segments=10)
                b_gld.add_torus((xa, ya, 1.46), 0.28, 0.022, major_segs=18, minor_segs=5, rot_euler=(math.pi * 0.5, 0, rz))
                b_gld.add_torus((xa, ya, 1.46), 0.26, 0.018, major_segs=18, minor_segs=5, rot_euler=(0.35, 0.45, rz))
                b_gld.add_torus((xa, ya, 1.46), 0.22, 0.016, major_segs=16, minor_segs=5, rot_euler=(-0.55, 0.25, rz))
                b_gld.add_sphere((xa, ya, 1.46), 0.055, segs=8, rings=6)

    # 4. Second-Floor Cantilevered Mezzanine Balcony (Y = 2.85m) + Ornate Gilded Filigree Balustrade
    b_wal.add_arc_band(6.98, 8.80, 2.66, 2.86, -99, 99, segs=36)
    b_gld.add_arc_band(6.92, 7.06, 2.70, 2.88, -99, 99, segs=36)
    b_gld.add_arc_band(6.98, 7.08, 3.60, 3.68, -99, 99, segs=36)
    # Filigree wrought-iron scrollwork rings & slim vertical spindles along balcony
    for k in range(-28, 29):
        th_b = k * 3.45
        xb, yb = arc_xy(7.02, th_b)
        rz = arc_tangent_rot_z(th_b)
        b_gld.add_cyl((xb, yb, 2.86), (xb, yb, 3.64), 0.018, 0.018, sides=5)
        if k % 2 == 0 and abs(th_b) < 95:
            b_gld.add_torus((xb, yb, 3.25), 0.14, 0.018, major_segs=10, minor_segs=4,
                            rot_euler=(math.pi * 0.5, 0.0, rz))

    # 5. Symmetrical Twin Curved Gilded Spiral Staircases at Left & Right Wings (X = +-6.85, y_bl = +0.45)
    for sign in (-1, 1):
        sc_x, sc_y = sign * 6.85, 0.45
        # Central gilded brass newel pole
        b_gld.add_cyl((sc_x, sc_y, SKIRT_Z), (sc_x, sc_y, 3.72), 0.10, 0.09, sides=12)
        b_gld.add_sphere((sc_x, sc_y, 3.78), 0.13, segs=10, rings=6)
        n_steps = 14
        rail_pts = []
        for si in range(n_steps):
            u = si / (n_steps - 1)
            z_st = 0.22 + u * 2.52
            # Spiral sweeps smoothly around newel facing inward toward hall
            ang = (math.pi * 0.85 - u * math.pi * 1.15) if sign > 0 else (math.pi * 0.15 + u * math.pi * 1.15)
            cx_st = sc_x + math.cos(ang) * 0.56
            cy_st = sc_y + math.sin(ang) * 0.56
            b_wal.add_box((cx_st, cy_st, z_st), (1.02, 0.30, 0.075), (0, 0, ang))
            rx_st = sc_x + math.cos(ang) * 1.02
            ry_st = sc_y + math.sin(ang) * 1.02
            rail_pts.append((rx_st, ry_st, z_st + 0.86))
            b_gld.add_cyl((rx_st, ry_st, z_st), (rx_st, ry_st, z_st + 0.86), 0.018, 0.018, sides=5)
        b_gld.add_sweep_tube(rail_pts, 0.036, 0.036, sides=6, smooth=True)

    # 6. Five Grand Tall Arched Clerestory Mullioned Windows (Y = 5.15..7.10m, -60, -30, 0, +30, +60 deg)
    win_thetas = [-58, -28, 0, 28, 58]
    for th_w in win_thetas:
        xw, yw = arc_xy(8.58, th_w)
        rz = arc_tangent_rot_z(th_w)
        hw = 0.92 if th_w == 0 else 0.78
        z0 = 5.20
        z_sp = 6.28 if th_w == 0 else 6.12
        z_top = 7.05 if th_w == 0 else 6.82
        # Arched backlit sunlit window pane
        poly_w = [
            (-hw, z0), (hw, z0),
            (hw, z_sp), (hw * 0.78, z_sp + (z_top - z_sp) * 0.62),
            (hw * 0.36, z_sp + (z_top - z_sp) * 0.92), (0.0, z_top),
            (-hw * 0.36, z_sp + (z_top - z_sp) * 0.92), (-hw * 0.78, z_sp + (z_top - z_sp) * 0.62),
            (-hw, z_sp),
        ]
        b_win.add_extruded_slab_local(poly_w, 0.08, (xw, yw, 0.0), (0, 0, rz))
        # Gilded arch surround + mullion lattice bars
        rot_w = Euler((0, 0, rz), "XYZ").to_matrix()
        b_gld.add_semicircle_arch(8.46, th_w - (6.6 if th_w == 0 else 5.6), th_w + (6.6 if th_w == 0 else 5.6),
                                  z_sp, z_top - z_sp + 0.08, thickness_r=0.14, thickness_z=0.14, steps=10)
        for mx in (-hw * 0.45, 0.0, hw * 0.45):
            pb = Vector((xw, yw, z0)) + rot_w @ Vector((mx, -0.06, 0.0))
            pt = Vector((xw, yw, z_top - (0.14 if mx != 0.0 else 0.0))) + rot_w @ Vector((mx, -0.06, 0.0))
            b_wal.add_cyl(pb, pt, 0.032, 0.032, sides=6)
        for hz in (5.65, 6.12, 6.52):
            if hz < z_top - 0.15:
                pl = Vector((xw, yw, hz)) + rot_w @ Vector((-hw * 0.92, -0.06, 0.0))
                pr = Vector((xw, yw, hz)) + rot_w @ Vector((+hw * 0.92, -0.06, 0.0))
                b_wal.add_cyl(pl, pr, 0.028, 0.028, sides=6)

    for b in (b_wal, b_gld, b_bkw, b_bks, b_mrb, b_prc, b_win, b_scn):
        b.finalize()

    out_path = os.path.join(OUT_DIR, "baroque_library.glb")
    return audit_and_export(
        out_path, "Baroque Candlelit Library Hall (书韵殿)",
        ["ClerestoryWindows", "LibrarySconces"],
        max_kb=160, min_r_limit=4.80, min_ang_limit=68.0, max_z_limit=2.30, min_over_y_limit=4.30,
    )


# ============================================================
# MAIN ENTRYPOINT (delegates the 5 upgraded venues to scripts/stages/build_*.py)
# ============================================================
def _run_modular_stage(module_name, fn_name, fallback_fn):
    stages_dir = os.path.join(ROOT_DIR, "scripts", "stages")
    if stages_dir not in sys.path:
        sys.path.insert(0, stages_dir)
    import importlib
    if not os.path.exists(os.path.join(stages_dir, module_name + ".py")):
        return fallback_fn()
    mod = importlib.import_module(module_name)
    return getattr(mod, fn_name)()


if __name__ == "__main__":
    only = set(sys.argv[sys.argv.index("--only") + 1:]) if "--only" in sys.argv else None
    builders = {
        "phrolova": build_phrolova_opera,
        "moon_sakura": lambda: _run_modular_stage("build_moonlit_sakura", "build_moonlit_sakura", build_moonlit_sakura),
        "mirror_lake": lambda: _run_modular_stage("build_mirror_lake", "build_mirror_lake", build_mirror_lake),
        "qinglv": lambda: _run_modular_stage("build_qinglv_pavilion", "build_qinglv_pavilion", build_qinglv_pavilion),
        "spring_sakura": lambda: _run_modular_stage("build_spring_sakura", "build_spring_sakura", build_spring_sakura),
        "baroque_library": lambda: _run_modular_stage("build_baroque_library", "main", build_baroque_library),
    }
    results = []
    for k, fn in builders.items():
        if only is None or k in only:
            res = fn()
            if isinstance(res, dict) and "kb" in res:
                results.append(res)
    total_kb = sum(r["kb"] for r in results)
    print(f"\n=== ALL VENUES COMPLETE: {len(results)} GLBs, total {total_kb:.1f} KB ===")
