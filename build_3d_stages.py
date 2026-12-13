"""
Blender 5.2+ Architectural Concert Hall Venue Builder for 穹音 3D 乐器工坊:
  1. assets/stages/phrolova_opera.glb       (绯红歌剧殿 · 弗洛洛交响演奏厅 — Theme: gold)
  2. assets/stages/moonlit_cathedral.glb    (月影星穹殿 — Theme: moonlight)
  3. assets/stages/qinglv_pavilion.glb      (青绿雅乐亭 — Theme: emerald)
  4. assets/stages/sunset_amphitheater.glb  (落日海滨剧场 — Theme: sunset)

Coordinate System:
  - Authored in STAGE_Y-relative coordinates: mount each venue at (0, STAGE_Y, 0) in Three.js.
  - Floor contact at glTF Y = -0.115 (plinth skirts extend to -0.16 to guarantee zero floating gap).
  - Blender +X -> glTF +X (Right)
  - Blender +Y -> glTF -Z (Rear backdrop behind stage)
  - Blender -Y -> glTF +Z (Front camera corridor — strictly unobstructed!)
  - Blender +Z -> glTF +Y (Up)

Clearance Guarantees (audited automatically after every build):
  - Inner central performance zone: r < 4.4m unobstructed for all Y < 4.2m.
  - Front camera viewing corridor (+Z side, angle -65..+65 deg from +Z out to R = 11m):
    100% unobstructed for all Y < 4.2m (all low/mid geometry stays at Z_gl <= +2.45m, |ang_from_+Z| >= 68 deg).
  - Overhead fixtures inside r < 5.2m strictly elevated at Y_gl >= 4.25m.
  - Merged by material into 7-9 draw calls per venue, Draco compressed <= 140 KB each.

Run:
  F:/Apps/Blender/blender.exe --background --python build_3d_stages.py
  F:/Apps/Blender/blender.exe --background --python build_3d_stages.py -- --only phrolova
"""

import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(ROOT_DIR, "assets", "stages")
os.makedirs(OUT_DIR, exist_ok=True)

FLOOR_Z = -0.115       # Matches STAGE_Y - 0.115 in js/stage/stage-3d.js
SKIRT_Z = -0.160       # Slight downward skirt to eliminate any floor gap


# ============================================================
# SCENE & MATERIAL HELPERS
# ============================================================
def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, base_color, metallic=0.0, roughness=0.4, coat=0.0,
             coat_rough=0.1, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.diffuse_color = (*base_color, 1.0)
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness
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

    def finalize(self):
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[:])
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
def audit_and_export(out_path, label, animated_names, max_kb=140):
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
            if yg < 4.2:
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
    assert min_low_r >= 4.45, (
        f"{label}: low geometry intrudes into stage! min_r={min_low_r:.2f}m (< 4.45m) [{min_low_r_info}]"
    )
    assert min_front_ang_deg >= 66.0, (
        f"{label}: low geometry intrudes into front camera corridor! "
        f"min_ang={min_front_ang_deg:.1f} deg (< 66 deg) [{min_front_ang_info}]"
    )
    assert max_low_z_gl <= 2.55, f"{label}: low geometry extends too far forward! max_z_gl={max_low_z_gl:.2f}m"
    if min_overhead_y < 1e8:
        assert min_overhead_y >= 4.20, f"{label}: overhead element too low! min_y={min_overhead_y:.2f}m"

    draw_calls = sum(max(1, len(o.data.materials)) for o in meshes)
    assert 5 <= draw_calls <= 10, f"{label}: draw calls ({draw_calls}) outside 5..10 budget!"

    kwargs = dict(
        filepath=out_path,
        export_format="GLB",
        export_apply=True,
        export_yup=True,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
        export_draco_position_quantization=14,
        export_draco_normal_quantization=10,
        export_draco_texcoord_quantization=12,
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

    m_obsidian = make_mat("Mat_ObsidianStone", (0.058, 0.052, 0.078), metallic=0.22, roughness=0.40)
    m_marble = make_mat("Mat_DarkOperaMarble", (0.105, 0.068, 0.095), metallic=0.16, roughness=0.24, coat=0.45)
    m_gold = make_mat("Mat_AntiqueGold", (0.86, 0.65, 0.26), metallic=0.92, roughness=0.22)
    m_velvet = make_mat("Mat_CrimsonVelvet", (0.44, 0.032, 0.058), metallic=0.02, roughness=0.80)
    m_pipes = make_mat("Mat_OrganPipes", (0.82, 0.72, 0.50), metallic=0.95, roughness=0.17)
    m_chan_gold = make_mat("Mat_ChandelierGold", (0.92, 0.74, 0.34), metallic=0.92, roughness=0.18,
                           emission=(0.95, 0.62, 0.22), emission_strength=0.35)
    m_ruby = make_mat("Mat_RubyRoseGlass", (0.62, 0.035, 0.075), metallic=0.06, roughness=0.16,
                      emission=(0.95, 0.10, 0.16), emission_strength=1.55)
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
        b_gld.add_lathe([(0.29, 0.0), (0.27, 0.10), (0.25, 0.18)], (x, y, 0.96), segments=14)
        b_gld.add_lathe([(0.23, 0.0), (0.255, 0.05), (0.23, 0.10)], (x, y, 3.25), segments=14)
        b_gld.add_lathe([
            (0.21, 0.0), (0.26, 0.14), (0.34, 0.34), (0.37, 0.44), (0.32, 0.50)
        ], (x, y, 5.52), segments=14)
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
        b_pip.add_cyl((xp, yp, z_base), (xp, yp, z_base + 0.34), r_pipe * 0.28, r_pipe, sides=10, cap0=False)
        b_pip.add_cyl((xp, yp, z_base + 0.34), (xp, yp, z_base + h_pipe), r_pipe, r_pipe * 0.97, sides=10, cap0=False)
        b_gld.add_cyl((xp, yp, z_base + 0.32), (xp, yp, z_base + 0.39), r_pipe * 1.12, r_pipe * 1.12, sides=10)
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
    b_rby.add_cyl(rose_c + Vector((0, 0.07, 0)), rose_c + Vector((0, 0.14, 0)), 1.98, 1.98, sides=24)

    # 5. Sweeping Sculpted Crimson Velvet Theater Drapes with Golden Tie-Backs
    # Flanking central proscenium (theta = +-21..+-33) and outer wings (theta = +-82..+-94)
    def add_sculpted_drape(th_inner, th_outer, r_drape, z_bot, z_top, z_tie, pinch_side):
        """Creates a pleated volumetric velvet curtain with waist pinch + golden tie-back."""
        segs_u = 14
        segs_v = 12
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
                b_gld.add_cyl((xb, yb, z_floor + 0.08), (xb, yb, z_floor + 0.86), 0.045, 0.055, sides=8)
                # Warm opera box sconce
                xs, ys = arc_xy(7.38, th_b)
                b_gld.add_cyl((xs, ys, z_floor + 0.45), (xs, ys, z_floor + 0.62), 0.03, 0.06, sides=8)
                b_glow.add_flame((xs, ys, z_floor + 0.62), radius=0.055, height=0.17, segs=8)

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
            b_glow.add_flame((ax, ay, az + 0.01), radius=0.052, height=0.18, segs=8)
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

    for b in (b_obs, b_mrb, b_gld, b_vel, b_pip, b_rby, b_chan, b_glow):
        b.finalize()

    out_path = os.path.join(OUT_DIR, "phrolova_opera.glb")
    return audit_and_export(
        out_path, "Phrolova Opera Hall (绯红歌剧殿)",
        ["ChandelierRing", "OrganGlow", "OperaRoseGlass"],
    )


# ============================================================
# VENUE 2: 月影星穹殿 (moonlit_cathedral.glb)
# ============================================================
def build_moonlit_cathedral():
    clear_scene()

    m_ivory = make_mat("Mat_IvoryMarble", (0.76, 0.81, 0.90), metallic=0.06, roughness=0.32)
    m_slate = make_mat("Mat_NightSlate", (0.10, 0.13, 0.24), metallic=0.22, roughness=0.38)
    m_silver = make_mat("Mat_CelestialSilver", (0.85, 0.89, 0.96), metallic=0.94, roughness=0.18)
    m_stargold = make_mat("Mat_StarGold", (0.88, 0.78, 0.52), metallic=0.92, roughness=0.20,
                          emission=(0.45, 0.56, 0.85), emission_strength=0.18)
    m_stained = make_mat("Mat_StainedIndigo", (0.18, 0.34, 0.88), metallic=0.05, roughness=0.14,
                         emission=(0.20, 0.42, 1.0), emission_strength=1.30)
    m_moon = make_mat("Mat_MoonCrystalGlow", (0.82, 0.92, 1.0), metallic=0.05, roughness=0.10,
                      emission=(0.64, 0.86, 1.0), emission_strength=2.20)

    b_ivo = MeshBucket("CathedralMarble", m_ivory)
    b_slt = MeshBucket("CathedralNightSlate", m_slate)
    b_slv = MeshBucket("CathedralSilverTracery", m_silver)
    b_stnd = MeshBucket("CathedralStainedGlass", m_stained)
    # Animated accents
    b_ast_out = MeshBucket("AstrolabeOuter", m_stargold, origin=(0.0, 2.20, 5.25))
    b_ast_in = MeshBucket("AstrolabeInner", m_silver, origin=(0.0, 2.20, 5.25))
    b_moon = MeshBucket("MoonEmblem", m_moon, origin=(0.0, 7.90, 2.60))

    # 1. Stepped Night-Slate & Silver-Inlaid Cathedral Apse Terrace (R = 6.3..9.4m)
    b_slt.add_arc_band(6.30, 9.40, SKIRT_Z, 0.15, -104, 104, segs=36)
    b_ivo.add_arc_band(7.05, 9.40, 0.15, 0.36, -102, 102, segs=36)
    b_slv.add_arc_band(6.27, 6.35, 0.12, 0.18, -104, 104, segs=36)
    b_slv.add_arc_band(7.02, 7.10, 0.33, 0.39, -102, 102, segs=36)

    # Low gothic stone arcade parapet around the apse (Z = 0.36..1.18m)
    b_ivo.add_arc_band(7.55, 7.85, 0.36, 0.56, -100, 100, segs=32)
    b_ivo.add_arc_band(7.52, 7.88, 1.08, 1.20, -100, 100, segs=32)
    for k in range(-22, 23):
        th_p = k * 4.4
        xp, yp = arc_xy(7.70, th_p)
        b_ivo.add_cyl((xp, yp, 0.54), (xp, yp, 1.10), 0.048, 0.048, sides=8)

    # 2. Soaring Gothic Bundled Marble Colonnade (10 clustered piers, height 6.6m)
    r_col = 7.40
    col_thetas = [-100, -78, -56, -34, -15, 15, 34, 56, 78, 100]
    for th in col_thetas:
        x, y = arc_xy(r_col, th)
        rz = arc_tangent_rot_z(th)
        b_slt.add_box((x, y, 0.64), (0.66, 0.66, 0.58), (0, 0, rz))
        b_slv.add_box((x, y, 0.96), (0.72, 0.72, 0.08), (0, 0, rz))
        # Central pier + 4 engaged gothic colonnettes
        b_ivo.add_cyl((x, y, 1.00), (x, y, 5.75), 0.21, 0.19, sides=12)
        for sub_a in (0.0, math.pi * 0.5, math.pi, math.pi * 1.5):
            ox = x + math.cos(sub_a + rz) * 0.18
            oy = y + math.sin(sub_a + rz) * 0.18
            b_ivo.add_cyl((ox, oy, 1.00), (ox, oy, 5.70), 0.085, 0.08, sides=8)
        # Silver banding rings & carved gothic capital
        b_slv.add_torus((x, y, 2.85), 0.26, 0.032, major_segs=14, minor_segs=6)
        b_slv.add_torus((x, y, 4.65), 0.25, 0.032, major_segs=14, minor_segs=6)
        b_ivo.add_lathe([(0.20, 0.0), (0.28, 0.18), (0.38, 0.42), (0.34, 0.50)], (x, y, 5.70), segments=12)
        b_slv.add_box((x, y, 6.22), (0.76, 0.76, 0.10), (0, 0, rz))

    # Pointed Cathedral Arcade Arches & Soaring Overhead Vault Ribs (Y_gl >= 5.5m)
    oculus_center = Vector((0.0, 2.20, 7.65))
    oculus_r = 4.10
    b_ivo.add_torus(oculus_center, oculus_r, 0.18, major_segs=32, minor_segs=8)
    b_slv.add_torus(oculus_center + Vector((0, 0, -0.10)), oculus_r - 0.08, 0.06, major_segs=32, minor_segs=6)

    for i in range(len(col_thetas) - 1):
        t1, t2 = col_thetas[i], col_thetas[i + 1]
        z_ap = 7.35 if (t1 == -15 and t2 == 15) else 6.85
        b_ivo.add_pointed_arch(r_col, t1, t2, 5.55, z_ap, thickness_r=0.28, thickness_z=0.32, steps_half=7)
        b_slv.add_pointed_arch(r_col - 0.10, t1, t2, 5.50, z_ap - 0.12, thickness_r=0.09, thickness_z=0.10, steps_half=7)

    # Sweeping ribbed cathedral vaults arcing from column capitals up to celestial oculus
    for th in col_thetas:
        x0, y0 = arc_xy(r_col, th)
        p0 = Vector((x0, y0, 6.10))
        rad_dir = Vector((x0 - oculus_center.x, y0 - oculus_center.y, 0.0)).normalized()
        p2 = oculus_center + rad_dir * oculus_r
        pts = []
        for s in range(9):
            t = s / 8.0
            p = p0.lerp(p2, t)
            p.z = p0.z + (p2.z - p0.z) * (math.sin(t * math.pi * 0.5) ** 0.75) + 0.35 * math.sin(t * math.pi)
            pts.append(p)
        b_ivo.add_sweep_tube(pts, 0.13, 0.15, sides=6, smooth=True)
        b_slv.add_sweep_tube([p + Vector((0, 0, -0.09)) for p in pts], 0.045, 0.045, sides=6, smooth=True)

    # 3. Tall Central Stained-Glass Lancet Triplet + Circular Moon-Window (R = 8.15m)
    # Center + two flanking tall gothic lancet stained-glass bays (Z = 0.65..5.6m — bright behind piano!)
    lancet_specs = [
        (-10.5, 0.80, 4.35, 0.52),
        (0.0,   0.70, 5.15, 0.72),
        (10.5,  0.80, 4.35, 0.52),
    ]
    for th_l, z0, z1, half_w in lancet_specs:
        xl, yl = arc_xy(8.18, th_l)
        rz = arc_tangent_rot_z(th_l)
        z_spring = z1 - half_w * 1.45
        # Pointed lancet polygon (in local X-Z)
        poly = [
            (-half_w, z0), (half_w, z0),
            (half_w, z_spring), (half_w * 0.65, z_spring + (z1 - z_spring) * 0.58),
            (0.0, z1),
            (-half_w * 0.65, z_spring + (z1 - z_spring) * 0.58), (-half_w, z_spring),
        ]
        b_stnd.add_extruded_slab_local(poly, 0.08, (xl, yl, 0.0), (0, 0, rz))
        # Silver vertical mullions & stone frame
        rot = Euler((0, 0, rz), "XYZ").to_matrix()
        for mx in (-half_w, 0.0, half_w):
            p_b = Vector((xl, yl, z0)) + rot @ Vector((mx, -0.05, 0.0))
            p_t = Vector((xl, yl, z_spring if mx != 0.0 else z1)) + rot @ Vector((mx, -0.05, 0.0))
            b_slv.add_cyl(p_b, p_t, 0.042, 0.042, sides=6)
        for hz in (1.55, 2.55, 3.55):
            if hz < z_spring:
                p_l = Vector((xl, yl, hz)) + rot @ Vector((-half_w, -0.05, 0.0))
                p_r = Vector((xl, yl, hz)) + rot @ Vector((+half_w, -0.05, 0.0))
                b_slv.add_cyl(p_l, p_r, 0.032, 0.032, sides=6)

    # Side aisle stained-glass lancets (theta = +-25, +-45, +-67) — arch frames hug glass flush!
    for th_s in (-67, -45, -25, 25, 45, 67):
        xs, ys = arc_xy(8.35, th_s)
        rz = arc_tangent_rot_z(th_s)
        poly_s = [(-0.46, 1.20), (0.46, 1.20), (0.46, 3.74), (0.26, 4.26), (0.0, 4.62), (-0.26, 4.26), (-0.46, 3.74)]
        b_stnd.add_extruded_slab_local(poly_s, 0.07, (xs, ys, 0.0), (0, 0, rz))
        # Flush stone side jambs & pointed gothic arch frame
        rot_s = Euler((0, 0, rz), "XYZ").to_matrix()
        for mx in (-0.47, 0.47):
            p0 = Vector((xs, ys, 1.18)) + rot_s @ Vector((mx, -0.02, 0.0))
            p1 = Vector((xs, ys, 3.76)) + rot_s @ Vector((mx, -0.02, 0.0))
            b_ivo.add_cyl(p0, p1, 0.068, 0.068, sides=8)
        b_ivo.add_pointed_arch(8.33, th_s - 3.25, th_s + 3.25, 3.72, 4.66, thickness_r=0.13, thickness_z=0.13, steps_half=5)
        b_slv.add_cyl(
            Vector((xs, ys, 1.20)) + rot_s @ Vector((0.0, -0.04, 0.0)),
            Vector((xs, ys, 4.58)) + rot_s @ Vector((0.0, -0.04, 0.0)),
            0.028, 0.028, sides=6,
        )

    # 4. Luminous Circular Moon-Window & Sculpted Smooth Crescent Moon Emblem (MoonEmblem, glTF: (0, 2.60, -7.90))
    moon_c = Vector((0.0, 7.90, 2.60))
    b_slv.add_torus(moon_c, 1.42, 0.09, major_segs=32, minor_segs=8, rot_euler=(math.pi * 0.5, 0, 0))
    b_slv.add_torus(moon_c, 1.16, 0.04, major_segs=28, minor_segs=6, rot_euler=(math.pi * 0.5, 0, 0))
    # Smooth continuous tapered crescent moon loft (zero segmented steps!)
    n_cr = 24
    cr_rings = []
    for k in range(n_cr + 1):
        u = k / n_cr
        a = math.radians(-120.0 + u * 240.0)
        rad_t = 0.014 + 0.175 * (math.sin(u * math.pi) ** 0.82)
        c_pt = b_moon._to_local(moon_c + Vector((math.cos(a) * 0.78 - 0.10, -0.06, math.sin(a) * 0.78)))
        n_rad = Vector((math.cos(a), 0.0, math.sin(a)))
        b_vec = Vector((0.0, 1.0, 0.0))
        ring = []
        for s in range(10):
            phi = 2.0 * math.pi * s / 10.0
            ring.append(b_moon.bm.verts.new(c_pt + n_rad * (math.cos(phi) * rad_t) + b_vec * (math.sin(phi) * rad_t * 0.65)))
        cr_rings.append(ring)
    for k in range(n_cr):
        for s in range(10):
            sn = (s + 1) % 10
            f = b_moon.bm.faces.new([cr_rings[k][s], cr_rings[k][sn], cr_rings[k + 1][sn], cr_rings[k + 1][s]])
            f.smooth = True
    b_moon.bm.faces.new(list(reversed(cr_rings[0]))).smooth = False
    b_moon.bm.faces.new(cr_rings[-1]).smooth = False
    # Glowing full-moon star core & 8 starlight rays
    b_moon.add_sphere(moon_c + Vector((0.36, -0.04, 0.18)), 0.16, segs=12, rings=8)
    for k in range(8):
        a = 2.0 * math.pi * k / 8.0
        p0 = moon_c + Vector((math.cos(a) * 1.18, 0.0, math.sin(a) * 1.18))
        p1 = moon_c + Vector((math.cos(a) * 1.44, 0.0, math.sin(a) * 1.44))
        b_slv.add_cyl(p0, p1, 0.032, 0.022, sides=6)

    # 5. Six Glowing Crystal Floor Lantern Pillars (R = 5.65m, Z = -0.14..2.32m)
    for th in (-86, -55, -25, 25, 55, 86):
        xl, yl = arc_xy(5.65, th)
        rz = arc_tangent_rot_z(th)
        b_slt.add_lathe([
            (0.32, SKIRT_Z), (0.30, 0.18), (0.20, 0.34), (0.14, 1.32), (0.24, 1.46),
        ], (xl, yl, 0.0), segments=8)
        b_ivo.add_lathe([(0.13, 0.36), (0.12, 1.30)], (xl, yl, 0.0), segments=8)
        # Gothic silver lantern cage (4 corner spires + pointed canopy)
        for k in range(4):
            a = rz + k * math.pi * 0.5 + math.pi * 0.25
            px = xl + math.cos(a) * 0.19
            py = yl + math.sin(a) * 0.19
            b_slv.add_cyl((px, py, 1.44), (px, py, 2.04), 0.022, 0.018, sides=6)
        b_slv.add_lathe([(0.24, 2.02), (0.16, 2.16), (0.04, 2.34), (0.0, 2.44)], (xl, yl, 0.0), segments=8)
        # Floating glowing crystal prism core (in MoonEmblem for unified pulse!)
        b_moon.add_lathe([
            (0.0, 1.50), (0.11, 1.72), (0.11, 1.84), (0.0, 2.02),
        ], (xl, yl, 0.0), segments=6, smooth=False)

    # 6. Concentric Celestial Astrolabe Rings Suspended Overhead (Y_gl >= 4.45m, origin (0, 2.20, 5.25))
    ast_c = Vector((0.0, 2.20, 5.25))
    # Outer golden armillary ecliptic ring (tilted gently 12 deg -> lowest Z = 5.25 - 3.1*sin(12) = 4.60m!)
    rot_out = (math.radians(12.0), math.radians(5.0), 0.0)
    b_ast_out.add_torus(ast_c, 3.15, 0.075, major_segs=40, minor_segs=8, rot_euler=rot_out)
    b_ast_out.add_torus(ast_c, 2.88, 0.036, major_segs=36, minor_segs=6, rot_euler=rot_out)
    r_om = Euler(rot_out, "XYZ").to_matrix()
    for k in range(12):
        a = 2.0 * math.pi * k / 12.0
        ca, sa = math.cos(a), math.sin(a)
        p0 = ast_c + r_om @ Vector((ca * 2.88, sa * 2.88, 0.0))
        p1 = ast_c + r_om @ Vector((ca * 3.38, sa * 3.38, 0.0))
        b_ast_out.add_cyl(p0, p1, 0.045, 0.010, sides=6)

    # Inner silver counter-rotating meridian ring (tilted -14 deg -> lowest Z = 5.25 - 2.25*sin(14) = 4.70m!)
    rot_in = (math.radians(-14.0), math.radians(-8.0), 0.0)
    b_ast_in.add_torus(ast_c, 2.25, 0.062, major_segs=32, minor_segs=8, rot_euler=rot_in)
    b_ast_in.add_torus(ast_c, 1.55, 0.038, major_segs=28, minor_segs=6, rot_euler=rot_in)
    r_im = Euler(rot_in, "XYZ").to_matrix()
    for k in range(8):
        a = 2.0 * math.pi * k / 8.0
        ca, sa = math.cos(a), math.sin(a)
        p0 = ast_c + r_im @ Vector((ca * 1.55, sa * 1.55, 0.0))
        p1 = ast_c + r_im @ Vector((ca * 2.25, sa * 2.25, 0.0))
        b_ast_in.add_cyl(p0, p1, 0.024, 0.024, sides=6)
        if k % 2 == 0:
            b_ast_in.add_sphere(ast_c + r_im @ Vector((ca * 1.90, sa * 1.90, 0.0)), 0.11, segs=10, rings=6)

    for b in (b_ivo, b_slt, b_slv, b_stnd, b_ast_out, b_ast_in, b_moon):
        b.finalize()

    out_path = os.path.join(OUT_DIR, "moonlit_cathedral.glb")
    return audit_and_export(
        out_path, "Moonlit Star Cathedral (月影星穹殿)",
        ["AstrolabeOuter", "AstrolabeInner", "MoonEmblem"],
    )


# ============================================================
# VENUE 3: 青绿雅乐亭 (qinglv_pavilion.glb)
# ============================================================
def build_qinglv_pavilion():
    clear_scene()

    m_vermilion = make_mat("Mat_VermilionLacquer", (0.58, 0.105, 0.082), metallic=0.06, roughness=0.25, coat=0.48)
    m_tile = make_mat("Mat_GlazedRoofTile", (0.085, 0.145, 0.195), metallic=0.20, roughness=0.22, coat=0.52)
    m_jade = make_mat("Mat_WhiteJadeMarble", (0.84, 0.87, 0.84), metallic=0.02, roughness=0.30)
    m_gold = make_mat("Mat_ImperialGoldTrim", (0.85, 0.67, 0.28), metallic=0.86, roughness=0.25)
    m_mtn = make_mat("Mat_QinglvMountain", (0.055, 0.34, 0.36), metallic=0.08, roughness=0.44,
                     emission=(0.035, 0.24, 0.28), emission_strength=0.45)
    m_lantern = make_mat("Mat_PalaceLanternSilk", (1.0, 0.64, 0.22), metallic=0.02, roughness=0.30,
                         emission=(1.0, 0.52, 0.14), emission_strength=1.95)

    b_ver = MeshBucket("PavilionVermilionWood", m_vermilion)
    b_til = MeshBucket("PavilionGlazedRoof", m_tile)
    b_jad = MeshBucket("PavilionWhiteJade", m_jade)
    b_gld = MeshBucket("PavilionGoldLattice", m_gold)
    # Animated accents
    b_lan = MeshBucket("PalaceLanterns", m_lantern, origin=(0.0, 6.45, 3.20))
    b_mtn = MeshBucket("JadeMountains", m_mtn, origin=(0.0, 10.20, 1.50))

    # 1. Carved White-Jade Terrace & Lotus Balustrades (R = 6.2..8.9m, -104..+104 deg)
    b_jad.add_arc_band(6.25, 8.95, SKIRT_Z, 0.16, -104, 104, segs=36)
    b_jad.add_arc_band(6.85, 8.95, 0.16, 0.32, -102, 102, segs=36)
    # Carved Hanbaiyu lotus balustrade along wings (leaving Moon Gate center open!)
    for sign in (-1, 1):
        t_a, t_b = (25, 101) if sign > 0 else (-101, -25)
        b_jad.add_arc_band(6.75, 6.95, 0.32, 0.46, t_a, t_b, segs=18)
        b_jad.add_arc_band(6.74, 6.96, 0.88, 0.98, t_a, t_b, segs=18)
        b_jad.add_arc_band(6.78, 6.92, 0.56, 0.78, t_a, t_b, segs=18)
        # Carved Wangzhu (望柱) lotus-bud newel posts
        n_posts = 6
        for k in range(n_posts + 1):
            th_p = t_a + (t_b - t_a) * k / n_posts
            xp, yp = arc_xy(6.85, th_p)
            rz = arc_tangent_rot_z(th_p)
            b_jad.add_box((xp, yp, 0.72), (0.14, 0.14, 0.80), (0, 0, rz))
            b_jad.add_lathe([
                (0.08, 0.0), (0.10, 0.06), (0.06, 0.12), (0.095, 0.19), (0.05, 0.27), (0.0, 0.31),
            ], (xp, yp, 1.11), segments=10)

    # 2. Vermilion-Lacquered Pavilion Columns + Dougong Brackets (斗拱)
    r_col = 7.30
    col_thetas = [-98, -74, -50, -26, 26, 50, 74, 98]
    for th in col_thetas:
        x, y = arc_xy(r_col, th)
        rz = arc_tangent_rot_z(th)
        # Drum-shaped white-jade column base (柱础)
        b_jad.add_lathe([
            (0.32, 0.18), (0.31, 0.34), (0.28, 0.44), (0.23, 0.52),
        ], (x, y, 0.0), segments=14)
        # Vermilion timber column
        b_ver.add_cyl((x, y, 0.50), (x, y, 4.18), 0.185, 0.165, sides=14)
        # Gold accent collars
        b_gld.add_cyl((x, y, 0.52), (x, y, 0.60), 0.198, 0.198, sides=14)
        b_gld.add_cyl((x, y, 3.68), (x, y, 3.76), 0.182, 0.182, sides=14)
        # Multi-tier Dougong bracket cluster (斗拱)
        for tier, (w_t, d_t, z_t) in enumerate([
            (0.42, 0.42, 3.92),
            (0.64, 0.62, 4.06),
            (0.86, 0.78, 4.20),
        ]):
            b_ver.add_box((x, y, z_t), (w_t, d_t, 0.11), (0, 0, rz))
            if tier == 1:
                b_gld.add_box((x, y, z_t + 0.06), (w_t * 1.06, d_t * 1.06, 0.035), (0, 0, rz))

    # Carved vermilion lintels (额枋) & gilded decorative frieze bands between columns
    b_ver.add_arc_band(7.16, 7.46, 3.82, 4.18, -100, 100, segs=36)
    b_gld.add_arc_band(7.12, 7.22, 3.88, 4.10, -100, 100, segs=36)
    b_ver.add_arc_band(7.18, 7.44, 3.38, 3.54, -98, -26, segs=16)
    b_ver.add_arc_band(7.18, 7.44, 3.38, 3.54, 26, 98, segs=16)

    # 3. Sweeping Upturned Classical Pavilion Roof & Glazed Tiles (飞檐, Z = 4.12..5.95m)
    # Concave sweeping Chinese roof profile swept around the pavilion arc
    roof_profile = [
        (6.05, 4.38),   # Upturned front eave lip (翘檐)
        (6.48, 4.16),   # Lower eave soffit trough
        (7.15, 4.46),   # Concave rising slope
        (7.92, 5.12),   # Mid upper slope
        (8.42, 5.72),   # Main imperial ridge peak
        (8.88, 5.18),   # Rear slope
        (9.32, 4.42),   # Rear eave tip
        (9.26, 4.32),   # Underside rear
        (8.42, 5.52),   # Underside ridge
        (6.48, 4.04),   # Underside front soffit
        (6.02, 4.28),   # Underside lip
    ]
    b_til.add_arc_profile_sweep(roof_profile, -102, 102, segs=38, smooth=True)
    # Golden main roof ridge + ceremonial upturned corner finials (翘角吻兽)
    b_gld.add_arc_band(8.34, 8.50, 5.68, 5.90, -102, 102, segs=36)
    b_gld.add_arc_band(6.00, 6.12, 4.34, 4.44, -102, 102, segs=36)
    # Ribbed glazed roof tile ridges radiating across the slope
    for k in range(-17, 18):
        th_r = k * 5.8
        p_eave = Vector((*arc_xy(6.12, th_r), 4.38))
        p_mid = Vector((*arc_xy(7.25, th_r), 4.55))
        p_top = Vector((*arc_xy(8.40, th_r), 5.74))
        b_til.add_sweep_tube([p_eave, p_mid, p_top], 0.048, 0.042, sides=6, smooth=True)
    # Sweeping upturned outer corner flying-eave dragon finials ONLY at roof ends (+-102 deg)
    for th_c in (-102, 102):
        sgn = 1.0 if th_c > 0 else -1.0
        x0, y0 = arc_xy(6.08, th_c)
        x1, y1 = arc_xy(5.78, th_c + sgn * 3.5)
        b_gld.add_cyl((x0, y0, 4.38), (x1, y1, 4.86), 0.085, 0.022, sides=8)
        xr0, yr0 = arc_xy(8.42, th_c)
        xr1, yr1 = arc_xy(8.42, th_c + sgn * 2.5)
        b_gld.add_cyl((xr0, yr0, 5.76), (xr1, yr1, 6.18), 0.095, 0.028, sides=8)

    # 4. Iconic Circular Moon Gate (月洞门) & Geometric Lattice Screen Centerpiece (R = 7.55m)
    # Screen wall spanning theta = -25..+25 deg with circular opening R_gate = 1.62m at Z = 1.92m!
    gate_r_arc = 7.55
    gate_cx, gate_cz = 0.0, 1.92
    gate_r = 1.62
    # Build curved wall panels strictly OUTSIDE the circular Moon Gate opening
    # Outer white-jade pavilion wall frames on left & right of circle, plus upper spandrels
    wall_segs = 28
    # Left & right spandrel wall slabs flanking the circular ring
    for side in (-1, 1):
        # Outer solid jade screen beyond gate (x = side*1.70..side*3.25) with geometric lattice windows!
        # Bottom sill & top lintel
        p_x0 = side * 1.66
        p_x1 = side * 3.22
        x_lo, x_hi = min(p_x0, p_x1), max(p_x0, p_x1)
        b_jad.add_box((0.5 * (x_lo + x_hi), gate_r_arc, 0.56), (x_hi - x_lo, 0.24, 0.72))
        b_jad.add_box((0.5 * (x_lo + x_hi), gate_r_arc, 3.55), (x_hi - x_lo, 0.24, 0.62))
        # Left & right vertical mullions + delicate golden geometric lattice (冰裂/万字格)
        xm = 0.5 * (x_lo + x_hi)
        b_ver.add_box((xm, gate_r_arc, 2.08), (x_hi - x_lo, 0.14, 0.08))
        for lx in (x_lo + 0.08, xm, x_hi - 0.08):
            b_ver.add_box((lx, gate_r_arc, 2.08), (0.09, 0.16, 2.34))
        # Inner golden geometric lattice bars inside the screen window
        for lz in (1.30, 1.69, 2.47, 2.86):
            b_gld.add_box((xm, gate_r_arc, lz), (x_hi - x_lo - 0.16, 0.06, 0.045))
        for lx in (x_lo + 0.44, x_hi - 0.44):
            b_gld.add_box((lx, gate_r_arc, 2.08), (0.045, 0.06, 2.24))
        # Diagonal diamond lattice accents
        b_gld.add_cyl((x_lo + 0.14, gate_r_arc, 1.32), (xm, gate_r_arc, 2.06), 0.025, 0.025, sides=6)
        b_gld.add_cyl((x_hi - 0.14, gate_r_arc, 1.32), (xm, gate_r_arc, 2.06), 0.025, 0.025, sides=6)
        b_gld.add_cyl((x_lo + 0.14, gate_r_arc, 2.84), (xm, gate_r_arc, 2.10), 0.025, 0.025, sides=6)
        b_gld.add_cyl((x_hi - 0.14, gate_r_arc, 2.84), (xm, gate_r_arc, 2.10), 0.025, 0.025, sides=6)

    # Sleek architectural Moon Gate casing (White Jade outer collar + Vermilion inner trim + Gold inlay)
    b_jad.add_torus((0.0, gate_r_arc, gate_cz), gate_r + 0.13, 0.14, major_segs=36, minor_segs=8,
                    rot_euler=(math.pi * 0.5, 0, 0))
    b_ver.add_torus((0.0, gate_r_arc - 0.03, gate_cz), gate_r + 0.02, 0.08, major_segs=36, minor_segs=8,
                    rot_euler=(math.pi * 0.5, 0, 0))
    b_gld.add_torus((0.0, gate_r_arc - 0.07, gate_cz), gate_r - 0.02, 0.036, major_segs=36, minor_segs=6,
                    rot_euler=(math.pi * 0.5, 0, 0))
    # Subtle stepped jade threshold under the Moon Gate
    b_jad.add_box((0.0, gate_r_arc, 0.26), (3.45, 0.52, 0.22))

    # 5. Layered Cyan-Jade "千里江山" Distant Mountain Silhouettes Behind Moon Gate (JadeMountains)
    # 3 dramatic Song-dynasty scroll mountain ranges with steep peaks, valleys & gilded sunlit crests!
    mountain_layers = [
        # (y_dist, half_width, peak_heights_list)
        (9.55,  6.2, [0.35, 1.55, 0.95, 2.35, 1.40, 2.85, 1.65, 2.45, 1.15, 1.95, 0.90, 0.35]),
        (10.35, 7.8, [0.40, 1.80, 3.10, 1.95, 3.65, 2.40, 4.25, 2.80, 3.55, 2.15, 2.95, 1.55, 0.40]),
        (11.15, 9.0, [0.35, 1.45, 2.75, 3.90, 2.55, 4.65, 3.30, 4.95, 3.60, 2.65, 3.35, 1.70, 0.35]),
    ]
    for li, (y_m, hw, peaks) in enumerate(mountain_layers):
        n_p = len(peaks)
        xs = [-hw + (2.0 * hw) * i / (n_p - 1) for i in range(n_p)]
        front_b, ridge_t, back_b = [], [], []
        crest_pts = []
        for px, pz in zip(xs, peaks):
            curve_y = y_m - 0.024 * (px * px)
            front_b.append(b_mtn.bm.verts.new(b_mtn._to_local((px, curve_y - 0.38, SKIRT_Z))))
            ridge_t.append(b_mtn.bm.verts.new(b_mtn._to_local((px, curve_y, pz))))
            back_b.append(b_mtn.bm.verts.new(b_mtn._to_local((px, curve_y + 0.38, SKIRT_Z))))
            crest_pts.append((px, curve_y - 0.03, pz + 0.03))
        for i in range(n_p - 1):
            f1 = b_mtn.bm.faces.new([front_b[i], front_b[i + 1], ridge_t[i + 1], ridge_t[i]])
            f2 = b_mtn.bm.faces.new([ridge_t[i], ridge_t[i + 1], back_b[i + 1], back_b[i]])
            f1.smooth = False
            f2.smooth = False
        # Iconic "金碧山水" gilded sunlit mountain crest rim on the two foremost ranges
        if li < 2:
            b_gld.add_sweep_tube(crest_pts, 0.036, 0.036, sides=5, closed=False, smooth=False)

    # 6. Eight Glowing Hexagonal Palace Silk Lanterns Suspended from Eaves (PalaceLanterns)
    # Positioned at Z = 2.35..3.55m so they glow warmly in EVERY camera view!
    lantern_thetas = [-86, -62, -38, -14, 14, 38, 62, 86]
    for th in lantern_thetas:
        xl, yl = arc_xy(6.48, th)
        z_eave = 4.12
        z_lan = 3.12 if abs(th) > 20 else 3.32
        # Hanging cord + gilded canopy & base + glowing hexagonal silk lantern body + tassel
        b_gld.add_cyl((xl, yl, z_lan + 0.36), (xl, yl, z_eave), 0.016, 0.016, sides=6)
        b_ver.add_lathe([(0.05, 0.38), (0.28, 0.28), (0.22, 0.24)], (xl, yl, z_lan), segments=6, smooth=False)
        b_ver.add_lathe([(0.20, -0.24), (0.24, -0.28), (0.06, -0.34)], (xl, yl, z_lan), segments=6, smooth=False)
        # Glowing silk core + warm golden tassel inside PalaceLanterns
        b_lan.add_lathe([
            (0.0, -0.62), (0.045, -0.38), (0.19, -0.24),
            (0.24, 0.0), (0.19, 0.24), (0.0, 0.32),
        ], (xl, yl, z_lan), segments=6, smooth=False)

    # 7. Four Carved Stone Garden Lanterns (石灯笼) on outer terrace (R = 5.65m, Z = -0.14..1.72m)
    for th in (-80, -40, 40, 80):
        xs, ys = arc_xy(5.65, th)
        b_jad.add_lathe([
            (0.32, SKIRT_Z), (0.28, 0.16), (0.14, 0.30), (0.12, 1.05),
            (0.26, 1.16), (0.22, 1.24),
        ], (xs, ys, 0.0), segments=6, smooth=False)
        b_jad.add_lathe([
            (0.34, 1.54), (0.20, 1.66), (0.06, 1.78), (0.0, 1.86),
        ], (xs, ys, 0.0), segments=6, smooth=False)
        b_lan.add_cyl((xs, ys, 1.22), (xs, ys, 1.56), 0.14, 0.14, sides=6, smooth_side=False)

    for b in (b_ver, b_til, b_jad, b_gld, b_lan, b_mtn):
        b.finalize()

    out_path = os.path.join(OUT_DIR, "qinglv_pavilion.glb")
    return audit_and_export(
        out_path, "Qinglv Classical Pavilion (青绿雅乐亭)",
        ["PalaceLanterns", "JadeMountains"],
    )


# ============================================================
# VENUE 4: 落日海滨剧场 (sunset_amphitheater.glb)
# ============================================================
def build_sunset_amphitheater():
    clear_scene()

    m_trav = make_mat("Mat_WarmTravertine", (0.85, 0.74, 0.59), metallic=0.02, roughness=0.46)
    m_terra = make_mat("Mat_TerracottaStone", (0.64, 0.40, 0.30), metallic=0.04, roughness=0.52)
    m_laurel = make_mat("Mat_LaurelGold", (0.90, 0.68, 0.28), metallic=0.90, roughness=0.22)
    m_bronze = make_mat("Mat_ClassicalBronze", (0.24, 0.16, 0.12), metallic=0.86, roughness=0.32)
    m_sun = make_mat("Mat_SunsetCorona", (1.0, 0.44, 0.10), metallic=0.04, roughness=0.14,
                     emission=(1.0, 0.38, 0.07), emission_strength=2.10)
    m_flame = make_mat("Mat_BrazierAmberFlame", (1.0, 0.38, 0.08), metallic=0.02, roughness=0.14,
                       emission=(1.0, 0.34, 0.06), emission_strength=2.25)

    b_trv = MeshBucket("AmphitheaterTravertine", m_trav)
    b_ter = MeshBucket("AmphitheaterTerracotta", m_terra)
    b_gld = MeshBucket("AmphitheaterLaurelGold", m_laurel)
    b_brz = MeshBucket("AmphitheaterBronzeBraziers", m_bronze)
    # Animated accents
    b_sun = MeshBucket("SunDisc", m_sun, origin=(0.0, 9.85, 2.25))
    b_flm = MeshBucket("BrazierFlames", m_flame, origin=(0.0, 4.20, 1.65))

    # 1. Stepped Classical Amphitheater Terrace & Low Seaside Horizon Balustrade
    b_ter.add_arc_band(6.25, 9.25, SKIRT_Z, 0.12, -104, 104, segs=36)
    b_trv.add_arc_band(6.75, 9.25, 0.12, 0.28, -103, 103, segs=36)
    b_ter.add_arc_band(7.20, 9.25, 0.28, 0.42, -102, 102, segs=36)

    # Panoramic low seaside terrace balustrade spanning the entire rear horizon (-100..+100 deg)
    b_trv.add_arc_band(8.15, 8.55, 0.42, 0.56, -100, 100, segs=36)
    b_trv.add_arc_band(8.10, 8.60, 1.02, 1.14, -100, 100, segs=36)
    for k in range(-24, 25):
        th_b = k * 4.1
        xb, yb = arc_xy(8.35, th_b)
        b_trv.add_lathe([
            (0.065, 0.55), (0.055, 0.62), (0.082, 0.78), (0.050, 0.94), (0.068, 1.03),
        ], (xb, yb, 0.0), segments=8)

    # 2. Semicircular Classical Roman/Mediterranean Colonnade & Arches (leaving central -26..+26 vista open!)
    r_col = 7.48
    left_thetas = [-100, -82, -64, -46, -28]
    right_thetas = [28, 46, 64, 82, 100]

    for wing in (left_thetas, right_thetas):
        for th in wing:
            x, y = arc_xy(r_col, th)
            rz = arc_tangent_rot_z(th)
            # Stepped classical plinth & Attic base
            b_trv.add_box((x, y, 0.58), (0.72, 0.72, 0.34), (0, 0, rz))
            b_trv.add_lathe([
                (0.32, 0.74), (0.29, 0.84), (0.26, 0.94),
            ], (x, y, 0.0), segments=14)
            # Fluted Roman travertine shaft with subtle entasis taper
            b_trv.add_cyl((x, y, 0.94), (x, y, 4.42), 0.25, 0.215, sides=16,
                          flute_amp=0.075, flute_count=8, cap0=False, cap1=False)
            # Golden Ionic/Corinthian necking ring & capital
            b_gld.add_torus((x, y, 4.38), 0.23, 0.035, major_segs=14, minor_segs=6)
            b_trv.add_lathe([
                (0.22, 0.0), (0.29, 0.16), (0.37, 0.34), (0.36, 0.42),
            ], (x, y, 4.40), segments=14)
            b_trv.add_box((x, y, 4.86), (0.76, 0.76, 0.10), (0, 0, rz))

        # Semicircular Roman Arches spanning between adjacent wing columns
        for i in range(len(wing) - 1):
            t1, t2 = wing[i], wing[i + 1]
            b_trv.add_semicircle_arch(r_col, t1, t2, 4.05, 1.15, thickness_r=0.34, thickness_z=0.34, steps=12)
            b_gld.add_semicircle_arch(r_col - 0.14, t1, t2, 4.05, 1.02, thickness_r=0.09, thickness_z=0.09, steps=12)
            # Golden keystone boss at arch crown
            tm = 0.5 * (t1 + t2)
            xk, yk = arc_xy(r_col - 0.16, tm)
            b_gld.add_box((xk, yk, 5.20), (0.22, 0.18, 0.30), (0, 0, arc_tangent_rot_z(tm)))

        # Continuous Classical Entablature, Terracotta Frieze & Golden Laurel Cornice Reliefs
        ta, tb = wing[0], wing[-1]
        b_trv.add_arc_band(7.18, 7.82, 5.18, 5.42, ta - 2, tb + 2, segs=18)
        b_ter.add_arc_band(7.24, 7.76, 5.42, 5.76, ta - 2, tb + 2, segs=18)
        b_trv.add_arc_band(7.08, 7.90, 5.76, 5.98, ta - 3, tb + 3, segs=18)
        b_gld.add_arc_band(7.15, 7.26, 5.44, 5.52, ta - 2, tb + 2, segs=18)
        b_gld.add_arc_band(7.15, 7.26, 5.68, 5.76, ta - 2, tb + 2, segs=18)
        # Golden laurel wreath medallions along the frieze
        for i in range(len(wing) - 1):
            tm = 0.5 * (wing[i] + wing[i + 1])
            xl, yl = arc_xy(7.20, tm)
            rz = arc_tangent_rot_z(tm)
            b_gld.add_torus((xl, yl, 5.59), 0.14, 0.032, major_segs=12, minor_segs=6,
                            rot_euler=(math.pi * 0.5, 0, rz))

    # Flanking golden finials crowning the inner horizon-framing piers at theta = +-28 deg
    for th_f in (-28, 28):
        xf, yf = arc_xy(r_col, th_f)
        rz = arc_tangent_rot_z(th_f)
        b_gld.add_lathe([
            (0.22, 0.0), (0.14, 0.18), (0.26, 0.44), (0.20, 0.68), (0.08, 0.84), (0.0, 0.96),
        ], (xf, yf, 5.96), segments=12)
        b_gld.add_torus((xf, yf, 6.46), 0.28, 0.042, major_segs=16, minor_segs=6,
                        rot_euler=(math.pi * 0.5, 0, rz))

    # 3. Radiant Golden-Amber Setting Sun Disc over the Seaside Horizon (SunDisc)
    # Centered at glTF (0, 2.25, -9.85), cleanly above the balustrade with upper solar horizon fan!
    sun_c = Vector((0.0, 9.85, 2.25))
    b_sun.add_sphere(sun_c, 1.48, segs=28, rings=14, scale=(1.0, 0.24, 1.0))
    # Delicate golden halo corona ring & upper horizon sunbeam rays (zero floor clipping!)
    b_gld.add_torus(sun_c, 1.72, 0.042, major_segs=36, minor_segs=6, rot_euler=(math.pi * 0.5, 0, 0))
    for k in range(9):
        a = math.radians(-18.0 + k * (216.0 / 8.0))
        r_tip = 2.52 if k % 2 == 0 else 2.24
        p0 = sun_c + Vector((math.cos(a) * 1.78, 0.0, math.sin(a) * 1.78))
        p1 = sun_c + Vector((math.cos(a) * r_tip, 0.0, math.sin(a) * r_tip))
        b_sun.add_cyl(p0, p1, 0.048, 0.008, sides=6)

    # 4. Six Sculpted Classical Bronze & Marble Tripod Braziers with Amber Flames (R = 5.65m)
    for th in (-86, -54, -22, 22, 54, 86):
        xb, yb = arc_xy(5.65, th)
        rz = arc_tangent_rot_z(th)
        # Stepped travertine marble base pedestal
        b_trv.add_lathe([
            (0.36, SKIRT_Z), (0.34, 0.14), (0.28, 0.24), (0.26, 0.42),
        ], (xb, yb, 0.0), segments=12)
        # 3 curved bronze tripod legs rising to fire bowl
        for k in range(3):
            a = rz + 2.0 * math.pi * k / 3.0
            ca, sa = math.cos(a), math.sin(a)
            b_brz.add_sweep_tube([
                (xb + ca * 0.22, yb + sa * 0.22, 0.40),
                (xb + ca * 0.15, yb + sa * 0.15, 0.92),
                (xb + ca * 0.24, yb + sa * 0.24, 1.42),
            ], 0.036, 0.036, sides=6)
        # Decorative golden tripod ring & sculpted bronze fire bowl
        b_gld.add_torus((xb, yb, 0.92), 0.17, 0.026, major_segs=14, minor_segs=6)
        b_brz.add_lathe([
            (0.0, 1.24), (0.18, 1.32), (0.34, 1.48), (0.38, 1.56), (0.32, 1.58), (0.24, 1.44), (0.0, 1.42),
        ], (xb, yb, 0.0), segments=14)
        b_gld.add_torus((xb, yb, 1.54), 0.36, 0.026, major_segs=16, minor_segs=6)
        # Sculpted glowing multi-tongue amber flame (BrazierFlames)
        b_flm.add_flame((xb, yb, 1.46), radius=0.13, height=0.46, segs=8)
        for fk in range(3):
            fa = rz + 2.0 * math.pi * fk / 3.0
            b_flm.add_flame(
                (xb + math.cos(fa) * 0.09, yb + math.sin(fa) * 0.09, 1.46),
                radius=0.075, height=0.32, segs=6,
            )

    for b in (b_trv, b_ter, b_gld, b_brz, b_sun, b_flm):
        b.finalize()

    out_path = os.path.join(OUT_DIR, "sunset_amphitheater.glb")
    return audit_and_export(
        out_path, "Sunset Seaside Amphitheater (落日海滨剧场)",
        ["SunDisc", "BrazierFlames"],
    )


# ============================================================
# MAIN ENTRYPOINT
# ============================================================
if __name__ == "__main__":
    only = set(sys.argv[sys.argv.index("--only") + 1:]) if "--only" in sys.argv else None
    builders = {
        "phrolova": build_phrolova_opera,
        "moon": build_moonlit_cathedral,
        "qinglv": build_qinglv_pavilion,
        "sunset": build_sunset_amphitheater,
    }
    results = []
    for k, fn in builders.items():
        if only is None or k in only:
            results.append(fn())
    total_kb = sum(r["kb"] for r in results)
    print(f"\n=== ALL VENUES COMPLETE: {len(results)} GLBs, total {total_kb:.1f} KB ===")
