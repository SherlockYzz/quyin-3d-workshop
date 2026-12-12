"""
Blender 5.2+ Museum-Grade 3D Builder for 4 Concert Instruments:
  1. toolkit/assets/grand_piano.glb  (88-key Steinway-class Concert Grand Piano, overstrung harp, hinged lid + exact prop stick, pedal lyre)
  2. toolkit/assets/harp_lyre.glb    (28-string Lyon & Healy Concert Pedal Harp, fluted gilded pillar, faceted mahogany/spruce soundbox, 7 pedals)
  3. toolkit/assets/guzheng.glb      (21-string Masterwork Chinese Guzheng, arched paulownia deck, rosewood carved ends, 21 S-curve ivory bridges, trestle stand)
  4. toolkit/assets/french_horn.glb  (Symphonic Double French Horn on Concert Stand, continuous coil-to-bell, smooth U-slides, rotary linkage, leather guard)

Run:
  F:/Apps/Blender/blender.exe --background --python toolkit/build_3d_instruments.py
"""

import math
import os
import sys
import bpy
import bmesh
import numpy as np
from mathutils import Vector, Matrix, Euler

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(ROOT_DIR, "assets")
TEX_DIR = os.path.join(OUT_DIR, "textures")
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(TEX_DIR, exist_ok=True)


# ============================================================
# PROCEDURAL PBR TEXTURES (Deterministic NumPy -> File PNG -> Reload as FILE)
# ============================================================
def _save_png(name, arr_uint8, colorspace="sRGB"):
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

    # 4. Printed Sheet Music (1024x1024, crisp ivory score page)
    sh, sw = 1024, 1024
    page = np.full((sh, sw, 3), (242, 236, 222), dtype=np.uint8)
    vy, vx = np.mgrid[0:sh, 0:sw]
    dist = np.sqrt(((vx / sw) - 0.5) ** 2 + ((vy / sh) - 0.5) ** 2)
    vign = np.clip(1.0 - dist * 0.14, 0.86, 1.0)[:, :, None]
    page = (page * vign).astype(np.uint8)
    ink = np.array([34, 34, 40], dtype=np.uint8)
    gold_ink = np.array([150, 112, 46], dtype=np.uint8)
    page[72:80, 180:844] = gold_ink
    page[96:106, 300:724] = ink
    rng_s = np.random.default_rng(7)
    for sys_i in range(6):
        top_y = 165 + sys_i * 138
        for staff_off in (0, 52):
            for ln in range(5):
                y0 = top_y + staff_off + ln * 7
                page[y0:y0 + 2, 110:914] = ink
        for bx in (110, 310, 510, 710, 912):
            page[top_y:top_y + 82, bx:bx + 3] = ink
        for bx_start in range(135, 890, 28):
            if abs(bx_start - 310) < 10 or abs(bx_start - 510) < 10 or abs(bx_start - 710) < 10:
                continue
            for staff_off in (0, 52):
                ny = top_y + staff_off + int(rng_s.integers(-4, 32))
                yy_n, xx_n = np.ogrid[ny - 5:ny + 5, bx_start - 6:bx_start + 6]
                mask = ((xx_n - bx_start) / 5.5) ** 2 + ((yy_n - ny) / 4.2) ** 2 <= 1.0
                page[ny - 5:ny + 5, bx_start - 6:bx_start + 6][mask] = ink
                page[max(0, ny - 26):ny, bx_start + 4:bx_start + 6] = ink
    imgs["sheet"] = _save_png("tex_sheet_music.png", page, "sRGB")

    # 5. Subtle Micro-Roughness Variation Map (256x256, Non-Color)
    rh, rw = 256, 256
    noise = rng.normal(0.5, 0.08, (rh, rw))
    yy2, xx2 = np.mgrid[0:rh, 0:rw]
    smudge = 0.5 + 0.18 * np.sin(xx2 * 0.05) * np.cos(yy2 * 0.04)
    r_val = np.clip((0.55 * smudge + 0.45 * noise) * 255, 25, 235).astype(np.uint8)
    imgs["rough_var"] = _save_png("tex_rough_var.png", np.stack([r_val, r_val, r_val], axis=-1), "Non-Color")

    # 6. Stitched Leather (256x256)
    lh, lw = 256, 256
    cell = np.sin(np.mgrid[0:lh, 0:lw][0] * 0.6) * np.sin(np.mgrid[0:lh, 0:lw][1] * 0.6)
    pebble = np.clip(0.5 + 0.25 * cell + rng.normal(0, 0.08, (lh, lw)), 0, 1)
    lr = np.clip(64 + pebble * 30, 0, 255).astype(np.uint8)
    lg = np.clip(28 + pebble * 16, 0, 255).astype(np.uint8)
    lb = np.clip(18 + pebble * 12, 0, 255).astype(np.uint8)
    l_rgb = np.stack([lr, lg, lb], axis=-1)
    for sx in range(8, lw - 8, 16):
        l_rgb[14:18, sx:sx + 7] = [215, 175, 92]
        l_rgb[lh - 18:lh - 14, sx:sx + 7] = [215, 175, 92]
    imgs["leather"] = _save_png("tex_leather.png", l_rgb, "sRGB")

    # 7. Cremona Curly Flamed Maple Varnish (512x512, Violin back/ribs/neck/scroll)
    flame = np.sin(yy * 0.24 + np.sin(xx * 0.06) * 2.2) * 0.5 + 0.5
    grain_m = np.sin(xx * 0.95 + rng.normal(0, 0.16, (h, w))) * 0.5 + 0.5
    amber = 0.62 * flame + 0.38 * grain_m
    mr = np.clip(118 + amber * 92, 0, 255).astype(np.uint8)
    mg = np.clip(38 + amber * 48, 0, 255).astype(np.uint8)
    mb = np.clip(10 + amber * 22, 0, 255).astype(np.uint8)
    imgs["flamed_maple"] = _save_png("tex_flamed_maple.png", np.stack([mr, mg, mb], axis=-1), "sRGB")

    # 8. Sunburst Cremona Spruce Belly (512x512, tight quartersawn bookmatched grain!)
    sp_g = np.sin(xx * 2.15 + np.sin(yy * 0.03) * 0.7) * 0.5 + 0.5
    sp_f = np.sin(xx * 4.8 + rng.normal(0, 0.22, (h, w))) * 0.5 + 0.5
    radial = np.sqrt(((xx / w) - 0.5) ** 2 + ((yy / h) - 0.5) ** 2)
    burst = np.clip(1.06 - radial * 0.44, 0.68, 1.0)
    sp_mix = (0.62 * sp_g + 0.38 * sp_f) * burst
    sr_c = np.clip((172 + sp_mix * 64) * burst, 0, 255).astype(np.uint8)
    sg_c = np.clip((92 + sp_mix * 58) * burst, 0, 255).astype(np.uint8)
    sb_c = np.clip((24 + sp_mix * 34) * burst, 0, 255).astype(np.uint8)
    imgs["amber_spruce"] = _save_png("tex_amber_spruce.png", np.stack([sr_c, sg_c, sb_c], axis=-1), "sRGB")

    # 9. Aged Golden Bamboo (512x512, fine horizontal bamboo fibers along X!)
    b_fib = np.sin(yy * 3.4 + rng.normal(0, 0.24, (h, w))) * 0.5 + 0.5
    b_speck = np.power(np.clip(np.sin(xx * 0.25) * np.cos(yy * 0.17) + 0.42, 0, 1), 3.0) * 0.14
    b_mix = 0.78 * b_fib - b_speck
    br_c = np.clip(190 + b_mix * 48, 0, 255).astype(np.uint8)
    bg_c = np.clip(148 + b_mix * 44, 0, 255).astype(np.uint8)
    bb_c = np.clip(66 + b_mix * 30, 0, 255).astype(np.uint8)
    imgs["bamboo"] = _save_png("tex_bamboo.png", np.stack([br_c, bg_c, bb_c], axis=-1), "sRGB")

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


def export_compressed_glb(out_path, label, max_kb=350):
    """Export GLB with automatic Draco mesh compression + WebP textures and size guardrail."""
    kwargs = dict(
        filepath=out_path,
        export_format="GLB",
        export_apply=True,
        export_yup=True,
        export_image_format="WEBP",
        export_image_quality=80,
        export_draco_mesh_compression_enable=True,
        export_draco_mesh_compression_level=6,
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
             rough_min=None, rough_max=None):
    mat = bpy.data.materials.new(name=name)
    mat.diffuse_color = (*base_color, 1.0)
    nt = mat.node_tree
    bsdf = next(n for n in nt.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = roughness

    if tex_img is not None:
        tex_node = nt.nodes.new("ShaderNodeTexImage")
        tex_node.image = tex_img
        nt.links.new(tex_node.outputs["Color"], bsdf.inputs["Base Color"])

    if rough_img is not None and rough_min is not None and rough_max is not None:
        r_node = nt.nodes.new("ShaderNodeTexImage")
        r_node.image = rough_img
        mr = nt.nodes.new("ShaderNodeMapRange")
        mr.inputs["From Min"].default_value = 0.0
        mr.inputs["From Max"].default_value = 1.0
        mr.inputs["To Min"].default_value = rough_min
        mr.inputs["To Max"].default_value = rough_max
        nt.links.new(r_node.outputs["Color"], mr.inputs["Value"])
        nt.links.new(mr.outputs["Result"], bsdf.inputs["Roughness"])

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
# 1. CONCERT GRAND PIANO (88-KEY STEINWAY MODEL D)
# ============================================================
def build_grand_piano():
    clear_scene()
    imgs = generate_textures()

    mat_lacquer = make_mat("PianoEbonyLacquer", (0.022, 0.025, 0.032), metallic=0.0, roughness=0.14,
                           coat=1.0, coat_rough=0.03, rough_img=imgs["rough_var"], rough_min=0.08, rough_max=0.18)
    mat_inner_wood = make_mat("PianoInnerMahogany", (0.28, 0.10, 0.06), metallic=0.0, roughness=0.28,
                              coat=0.5, tex_img=imgs["rosewood"])
    mat_gold = make_mat("PianoCastIronGold", (0.88, 0.70, 0.30), metallic=0.92, roughness=0.22, coat=0.25)
    mat_brass = make_mat("PianoPolishedBrass", (0.91, 0.778, 0.423), metallic=0.95, roughness=0.16, coat=0.3)
    mat_steel = make_mat("PianoSteelString", (0.78, 0.80, 0.84), metallic=0.95, roughness=0.20)
    mat_copper = make_mat("PianoCopperBass", (0.955, 0.638, 0.538), metallic=0.95, roughness=0.22)
    mat_spruce = make_mat("SpruceSoundboard", (0.80, 0.58, 0.30), metallic=0.0, roughness=0.34, coat=0.35,
                          tex_img=imgs["spruce"])
    mat_felt = make_mat("CrimsonDamperFelt", (0.56, 0.05, 0.08), metallic=0.0, roughness=0.88)
    mat_wool = make_mat("HammerWool", (0.91, 0.89, 0.84), metallic=0.0, roughness=0.85)
    mat_paper = make_mat("SheetMusicPaper", (0.94, 0.91, 0.84), metallic=0.0, roughness=0.72, tex_img=imgs["sheet"])
    mat_white_key = make_mat("PianoIvoryKey", (0.94, 0.92, 0.86), metallic=0.0, roughness=0.15, coat=0.65)
    mat_black_key = make_mat("PianoEbonyKey", (0.032, 0.035, 0.042), metallic=0.0, roughness=0.24, coat=0.35)

    # Case front belly sits at Y = 0.48 so Keybed/Keys/Fallboard sit cleanly in front without coplanar overlap!
    ctrl_outer = [
        (-1.26,  0.48),
        (-1.26, -0.45),
        (-1.22, -1.18),
        (-0.92, -1.66),
        (-0.42, -1.78),
        ( 0.08, -1.62),
        ( 0.38, -1.16),
        ( 0.66, -0.72),
        ( 1.04, -0.42),
        ( 1.26, -0.06),
        ( 1.26,  0.48),
    ]
    outer_2d = catmull_rom_chain(ctrl_outer, subdiv=4, closed=True)
    wall_t = 0.065
    n_pts = len(outer_2d)
    inner_2d = []
    for i in range(n_pts):
        p_prev = Vector((outer_2d[(i - 1) % n_pts].x, outer_2d[(i - 1) % n_pts].y, 0))
        p_curr = Vector((outer_2d[i].x, outer_2d[i].y, 0))
        p_next = Vector((outer_2d[(i + 1) % n_pts].x, outer_2d[(i + 1) % n_pts].y, 0))
        t1 = (p_curr - p_prev).normalized()
        t2 = (p_next - p_curr).normalized()
        n_avg = (Vector((t1.y, -t1.x, 0)) + Vector((t2.y, -t2.x, 0)))
        n_avg = n_avg.normalized() if n_avg.length > 1e-5 else Vector((t1.y, -t1.x, 0))
        inner_2d.append((p_curr.x - n_avg.x * wall_t, p_curr.y - n_avg.y * wall_t))

    bm = bmesh.new()
    z_bot, z_floor_top, z_rim_top = 0.585, 0.645, 1.00
    vo_b = [bm.verts.new((p.x, p.y, z_bot)) for p in outer_2d]
    vo_t = [bm.verts.new((p.x, p.y, z_rim_top)) for p in outer_2d]
    vi_b = [bm.verts.new((ix, iy, z_floor_top)) for ix, iy in inner_2d]
    vi_t = [bm.verts.new((ix, iy, z_rim_top)) for ix, iy in inner_2d]

    bm.faces.new(vo_b[::-1]); bm.faces.new(vi_b)
    for i in range(n_pts):
        j = (i + 1) % n_pts
        bm.faces.new([vo_b[i], vo_b[j], vo_t[j], vo_t[i]])
        bm.faces.new([vi_t[i], vi_t[j], vi_b[j], vi_b[i]])
        bm.faces.new([vo_t[i], vo_t[j], vi_t[j], vi_t[i]])
    make_obj_from_bm("PianoBody", bm, mat_lacquer, sharp_deg=32.0)

    # Outer Gold Trim Rim (clear 8mm radial offset)
    trim_pts = [(p.x * 1.006, p.y * 1.006, 0.982) for p in outer_2d]
    make_swept_tube("PianoGoldRim", trim_pts, [0.007] * len(trim_pts), mat_brass, sides=10, closed=True)

    # Sitka Spruce Soundboard seated cleanly inside inner rim
    bm_sb = bmesh.new()
    sb_b = [bm_sb.verts.new((ix * 0.99 + (p.x - ix) * 0.08, iy * 0.99 + (p.y - iy) * 0.08, 0.836))
            for (ix, iy), p in zip(inner_2d, outer_2d)]
    sb_t = [bm_sb.verts.new((ix * 0.99 + (p.x - ix) * 0.08, iy * 0.99 + (p.y - iy) * 0.08, 0.858))
            for (ix, iy), p in zip(inner_2d, outer_2d)]
    bm_sb.faces.new(sb_b[::-1]); bm_sb.faces.new(sb_t)
    for i in range(n_pts):
        j = (i + 1) % n_pts
        bm_sb.faces.new([sb_b[i], sb_b[j], sb_t[j], sb_t[i]])
    uv_sb = bm_sb.loops.layers.uv.verify()
    for f in bm_sb.faces:
        for l in f.loops:
            l[uv_sb].uv = ((l.vert.co.x + 1.3) / 2.6, (l.vert.co.y + 1.8) / 2.4)
    make_obj_from_bm("PianoSoundboard", bm_sb, mat_spruce, sharp_deg=35.0, box_uv=False)

    # Soundboard Bridges
    make_swept_tube("TrebleBridge", [(-0.45, -1.28, 0.872), (0.12, -0.92, 0.872), (0.58, -0.45, 0.872), (0.98, -0.08, 0.872)],
                    [0.018] * 4, mat_inner_wood, sides=8)
    make_swept_tube("BassBridge", [(-0.96, -1.15, 0.888), (-0.72, -1.42, 0.888), (-0.36, -1.52, 0.888)],
                    [0.020] * 3, mat_inner_wood, sides=8)

    # Cast-Iron Gold Harp Plate
    make_box("PianoPinblock", (0.0, 0.34, 0.884), (2.34, 0.20, 0.038), mat_gold, bevel_w=0.006)
    plate_pts = [(ix * 0.96, iy * 0.96 - 0.02, 0.876) for ix, iy in inner_2d]
    make_swept_tube("PianoPlateRim", plate_pts, [0.025] * len(plate_pts), mat_gold, sides=10, closed=True)
    harp_struts = [
        [(-1.02, 0.27, 0.896), (-0.98, -0.55, 0.896), (-0.86, -1.48, 0.884)],
        [(-0.52, 0.27, 0.896), (-0.54, -0.62, 0.896), (-0.42, -1.62, 0.884)],
        [( 0.04, 0.27, 0.896), (-0.02, -0.52, 0.896), ( 0.06, -1.42, 0.884)],
        [( 0.56, 0.27, 0.896), ( 0.48, -0.35, 0.896), ( 0.42, -0.96, 0.884)],
    ]
    for si, spts in enumerate(harp_struts):
        make_swept_tube(f"HarpStrut_{si}", spts, [0.022, 0.024, 0.020], mat_gold, sides=10)

    # Tuning Pins
    bm_pins = bmesh.new()
    for row in range(3):
        py = 0.30 + row * 0.042
        for k in range(58):
            px = -1.08 + k * 0.038 + (row % 2) * 0.012
            bmesh.ops.create_cone(bm_pins, cap_ends=True, cap_tris=False, segments=8,
                                  radius1=0.0055, radius2=0.0050, depth=0.026, matrix=Matrix.Translation((px, py, 0.908)))
    make_obj_from_bm("TuningPins", bm_pins, mat_steel, sharp_deg=45.0)

    # Overstrung Strings
    bm_tr = bmesh.new()
    for i in range(44):
        t = i / 43.0
        p0 = Vector((-0.78 + t * 1.88, 0.25, 0.894))
        p1 = Vector((-0.62 + t * 1.56, -1.48 + t * 1.18, 0.882))
        vec = p1 - p0
        mat_x = Matrix.Translation((p0 + p1) * 0.5) @ vec.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
        bmesh.ops.create_cone(bm_tr, cap_ends=True, cap_tris=False, segments=6,
                              radius1=0.0024, radius2=0.0024, depth=vec.length, matrix=mat_x)
    make_obj_from_bm("TrebleStrings", bm_tr, mat_steel, sharp_deg=60.0)

    bm_bs = bmesh.new()
    for i in range(18):
        t = i / 17.0
        p0 = Vector((-1.08 + t * 0.42, 0.25, 0.916))
        p1 = Vector((-0.35 - t * 0.52, -1.52 + t * 0.28, 0.904))
        vec = p1 - p0
        mat_x = Matrix.Translation((p0 + p1) * 0.5) @ vec.normalized().to_track_quat("Z", "Y").to_matrix().to_4x4()
        bmesh.ops.create_cone(bm_bs, cap_ends=True, cap_tris=False, segments=8,
                              radius1=0.0038, radius2=0.0038, depth=vec.length, matrix=mat_x)
    make_obj_from_bm("BassStrings", bm_bs, mat_copper, sharp_deg=60.0)

    # Hammers & Damper Felt
    bm_ham = bmesh.new()
    for k in range(72):
        hx = -1.08 + k * 0.030
        bmesh.ops.create_cube(bm_ham, size=1.0, matrix=Matrix.Translation((hx, 0.15, 0.910)) @ Matrix.Diagonal((0.015, 0.036, 0.024, 1.0)))
    make_obj_from_bm("PianoHammers", bm_ham, mat_wool, sharp_deg=45.0)
    make_box("PianoDamperFelt", (0.0, 0.21, 0.918), (2.22, 0.028, 0.020), mat_felt, bevel_w=0.004)

    # Keybed (Z bottom = 0.580, 5mm offset from PianoBody z_bot=0.585 -> zero z-fighting!)
    make_box("Keybed", (0.0, 0.72, 0.650), (2.64, 0.54, 0.140), mat_lacquer, bevel_w=0.008)
    make_box("KeybedGoldStrip", (0.0, 0.994, 0.665), (2.56, 0.008, 0.014), mat_brass, bevel_w=0.002)
    make_box("KeySlip", (0.0, 0.976, 0.742), (2.38, 0.028, 0.044), mat_lacquer, bevel_w=0.004)
    make_box("BalanceFeltRail", (0.0, 0.62, 0.726), (2.36, 0.18, 0.016), mat_felt, bevel_w=0.002)
    make_box("BackcheckFelt", (0.0, 0.514, 0.785), (2.34, 0.022, 0.024), mat_felt, bevel_w=0.003)

    for sgn, nm in [(-1, "CheekLeft"), (1, "CheekRight")]:
        make_box(nm, (sgn * 1.255, 0.72, 0.805), (0.130, 0.54, 0.175), mat_lacquer, bevel_w=0.010)
        make_box(nm + "_Cap", (sgn * 1.255, 0.70, 0.905), (0.132, 0.50, 0.042), mat_lacquer, bevel_w=0.008)

    make_box("Fallboard", (0.0, 0.492, 0.865), (2.38, 0.036, 0.175), mat_lacquer, bevel_w=0.006, rot_euler=(-0.12, 0, 0))
    make_box("FallboardCrest", (0.0, 0.512, 0.875), (0.36, 0.006, 0.018), mat_brass, bevel_w=0.001, rot_euler=(-0.12, 0, 0))

    # Music Desk & Open Sheet Music
    for sx in (-0.52, 0.52):
        make_box(f"MusicRail_{sx}", (sx, 0.34, 1.006), (0.026, 0.24, 0.018), mat_brass, bevel_w=0.003)
    make_box("MusicDeskShelf", (0.0, 0.38, 1.030), (1.28, 0.072, 0.018), mat_lacquer, bevel_w=0.003)
    make_box("MusicDeskBack", (0.0, 0.328, 1.155), (1.26, 0.022, 0.26), mat_lacquer, bevel_w=0.005, rot_euler=(-0.24, 0, 0))
    for sgn, nm in [(-1, "SheetPage_L"), (1, "SheetPage_R")]:
        bm_p = bmesh.new()
        pw, ph, pt = 0.24, 0.30, 0.004
        cols = 6
        verts_f, verts_b = [], []
        for ci in range(cols + 1):
            u = ci / cols
            lx = sgn * (0.008 + u * pw)
            curve_y = 0.008 * math.sin(u * math.pi)
            verts_b.append((bm_p.verts.new((lx, curve_y, 0.0)), bm_p.verts.new((lx, curve_y, ph))))
            verts_f.append((bm_p.verts.new((lx, curve_y + pt, 0.0)), bm_p.verts.new((lx, curve_y + pt, ph))))
        for ci in range(cols):
            bm_p.faces.new([verts_f[ci][0], verts_f[ci+1][0], verts_f[ci+1][1], verts_f[ci][1]])
            bm_p.faces.new([verts_b[ci+1][0], verts_b[ci][0], verts_b[ci][1], verts_b[ci+1][1]])
            bm_p.faces.new([verts_b[ci][1], verts_b[ci+1][1], verts_f[ci+1][1], verts_f[ci][1]])
            bm_p.faces.new([verts_f[ci][0], verts_f[ci+1][0], verts_b[ci+1][0], verts_b[ci][0]])
        bm_p.faces.new([verts_b[0][0], verts_b[0][1], verts_f[0][1], verts_f[0][0]])
        bm_p.faces.new([verts_f[-1][0], verts_f[-1][1], verts_b[-1][1], verts_b[-1][0]])
        uv_p = bm_p.loops.layers.uv.verify()
        for f in bm_p.faces:
            for l in f.loops:
                l[uv_p].uv = (min(1.0, max(0.0, abs(l.vert.co.x) / pw)), min(1.0, max(0.0, l.vert.co.z / ph)))
        bmesh.ops.rotate(bm_p, verts=bm_p.verts[:], matrix=Euler((-0.24, 0, sgn * 0.025), "XYZ").to_matrix())
        bmesh.ops.translate(bm_p, verts=bm_p.verts[:], vec=(0.0, 0.365, 1.036))
        make_obj_from_bm(nm, bm_p, mat_paper, sharp_deg=45.0, box_uv=False)

    # Hinged Propped Open Lid + 3 Brass Hinges + Exact Prop Stick
    hinge_x, hinge_z = -1.242, 1.005
    lid_ang = -0.56
    for hy in (0.18, -0.45, -1.08):
        make_strut_cylinder(f"LidHinge_{hy}", (hinge_x, hy - 0.045, hinge_z), (hinge_x, hy + 0.045, hinge_z),
                            0.015, 0.015, mat_brass, sides=12)

    bm_lid = bmesh.new()
    lid_pts = [(p.x - hinge_x, p.y, 0.0) for p in outer_2d]
    lb = [bm_lid.verts.new((lx, ly, 0.0)) for lx, ly, _ in lid_pts]
    lt = [bm_lid.verts.new((lx, ly, 0.036)) for lx, ly, _ in lid_pts]
    bm_lid.faces.new(lb[::-1]); bm_lid.faces.new(lt)
    for i in range(n_pts):
        j = (i + 1) % n_pts
        bm_lid.faces.new([lb[i], lb[j], lt[j], lt[i]])
    rot_lid = Euler((0.0, lid_ang, 0.0), "XYZ").to_matrix()
    bmesh.ops.rotate(bm_lid, verts=bm_lid.verts[:], matrix=rot_lid)
    bmesh.ops.translate(bm_lid, verts=bm_lid.verts[:], vec=(hinge_x, 0.0, hinge_z))
    lid_obj = make_obj_from_bm("PianoLid", bm_lid, mat_lacquer, sharp_deg=32.0)
    add_bevel_mod(lid_obj, width=0.006, segments=2)
    finalize_mesh(lid_obj, sharp_deg=32.0)

    prop_base = Vector((1.08, -0.26, 0.995))
    prop_tip = Vector((hinge_x, 0.0, hinge_z)) + (rot_lid @ Vector((1.98, -0.26, 0.004)))
    make_strut_cylinder("PropSocketLower", prop_base - Vector((0, 0, 0.015)), prop_base + Vector((0, 0, 0.025)), 0.024, 0.020, mat_brass, sides=14)
    make_strut_cylinder("PropStick", prop_base, prop_tip, 0.014, 0.011, mat_brass, sides=14)
    make_strut_cylinder("PropSocketUpper", prop_tip - Vector((0, 0, 0.015)), prop_tip + Vector((0, 0, 0.012)), 0.022, 0.022, mat_brass, sides=14)

    # 3 Concert Legs + Brass Casters strictly grounded at Z = 0.000!
    for idx, (lx, ly) in enumerate([(-1.08, 0.42), (1.08, 0.42), (-0.42, -1.42)]):
        make_box(f"LegBlock_{idx}", (lx, ly, 0.562), (0.17, 0.17, 0.068), mat_lacquer, bevel_w=0.008)
        make_lathe(f"LegColumn_{idx}", [
            (0.0, 0.080), (0.044, 0.085), (0.046, 0.14), (0.056, 0.34), (0.072, 0.545), (0.0, 0.545)
        ], (lx, ly, 0.0), mat_lacquer, segments=12)
        make_lathe(f"LegFerrule_{idx}", [
            (0.0, 0.048), (0.044, 0.052), (0.045, 0.095), (0.0, 0.095)
        ], (lx, ly, 0.0), mat_brass, segments=16)
        make_strut_cylinder(f"CasterWheel_{idx}", (lx - 0.018, ly, 0.028), (lx + 0.018, ly, 0.028), 0.028, 0.028, mat_brass, sides=24)
        make_strut_cylinder(f"CasterStem_{idx}", (lx, ly, 0.028), (lx, ly, 0.062), 0.014, 0.014, mat_brass, sides=12)

    # Pedal Lyre Assembly
    make_box("LyreUpperBlock", (0.0, 0.24, 0.562), (0.36, 0.12, 0.064), mat_lacquer, bevel_w=0.006)
    make_box("PedalBox", (0.0, 0.24, 0.125), (0.40, 0.13, 0.095), mat_lacquer, bevel_w=0.008)
    for sx in (-0.115, 0.115):
        make_strut_cylinder(f"LyreColumn_{sx}", (sx, 0.24, 0.165), (sx, 0.24, 0.545), 0.022, 0.026, mat_lacquer, sides=14)
        make_strut_cylinder(f"LyreBrace_{sx}", (sx * 1.15, 0.21, 0.14), (sx * 1.45, -0.18, 0.59), 0.009, 0.009, mat_brass, sides=10)
    for px in (-0.10, 0.0, 0.10):
        make_strut_cylinder(f"PedalRod_{px}", (px, 0.23, 0.15), (px, 0.23, 0.55), 0.007, 0.007, mat_brass, sides=10)
    for px, pname in [(-0.10, "Pedal_UnaCorda"), (0.0, "Pedal_Sostenuto"), (0.10, "Pedal_Sustain")]:
        bm_ped = bmesh.new()
        pts_ped = [(0.0, 0.0, 0.0), (0.0, 0.09, -0.006), (0.0, 0.15, -0.012)]
        rads_ped = [0.016, 0.018, 0.022]
        frames_p = _parallel_transport_frames(pts_ped)
        rings_p = []
        for pt, rp, (_, nv, bv) in zip(pts_ped, rads_ped, frames_p):
            ring = []
            for s in range(12):
                a = 2.0 * math.pi * s / 12
                ring.append(bm_ped.verts.new(Vector(pt) + nv * math.cos(a) * rp + bv * math.sin(a) * (rp * 0.42)))
            rings_p.append(ring)
        for i in range(len(rings_p) - 1):
            for s in range(12):
                sn = (s + 1) % 12
                bm_ped.faces.new([rings_p[i][s], rings_p[i][sn], rings_p[i+1][sn], rings_p[i+1][s]])
        bm_ped.faces.new(rings_p[0][::-1]); bm_ped.faces.new(rings_p[-1])
        ped_obj = make_obj_from_bm(pname, bm_ped, mat_brass, sharp_deg=45.0)
        ped_obj.location = (px, 0.25, 0.12)

    # Full 88 Keys (MIDI 21..108), clean clearance from PianoBody (y_back = 0.525 vs PianoBody front 0.48)
    # Share the 5 unique local key geometries (4 white-key notch variants + 1 black key) across all 88 nodes
    # so GLB stays well within mobile size budget while preserving all 88 independent named Key_21..108 nodes.
    step = 0.0446
    white_w = 0.0424
    start_x = -51 * step * 0.5
    black_set = {1, 3, 6, 8, 10}
    pivot_y = 0.535
    w_idx = 0
    white_key_meshes = {}
    black_key_mesh = None
    for midi in range(21, 109):
        semi = midi % 12
        is_black = semi in black_set
        if not is_black:
            kx = start_x + w_idx * step
            has_left_b = ((midi - 1) % 12) in black_set and midi > 21
            has_right_b = ((midi + 1) % 12) in black_set and midi < 108
            shape_key = (has_left_b, has_right_b)
            if shape_key in white_key_meshes:
                k_obj = bpy.data.objects.new(f"Key_{midi}", white_key_meshes[shape_key])
                bpy.context.collection.objects.link(k_obj)
            else:
                hw = white_w * 0.5
                tl = -0.0112 if has_left_b else -hw
                tr = +0.0112 if has_right_b else +hw
                y_back, y_notch, y_front = 0.525, 0.708, 0.954
                zb, zt = 0.728, 0.768
                poly = [
                    (tl, y_back), (tr, y_back),
                    (tr, y_notch), (hw, y_notch),
                    (hw, y_front), (-hw, y_front),
                    (-hw, y_notch), (tl, y_notch),
                ]
                bm_k = bmesh.new()
                vb = [bm_k.verts.new((px, py - pivot_y, zb - 0.768)) for px, py in poly]
                vt = [bm_k.verts.new((px, py - pivot_y, zt - 0.768)) for px, py in poly]
                bm_k.faces.new(vb[::-1]); bm_k.faces.new(vt)
                npk = len(poly)
                for i in range(npk):
                    j = (i + 1) % npk
                    bm_k.faces.new([vb[i], vb[j], vt[j], vt[i]])
                k_obj = make_obj_from_bm(f"Key_{midi}", bm_k, mat_white_key, sharp_deg=32.0, weighted_normal=False)
                add_bevel_mod(k_obj, width=0.0022, segments=1, angle_limit=35.0)
                finalize_mesh(k_obj, sharp_deg=32.0, weighted_normal=True)
                white_key_meshes[shape_key] = k_obj.data
            k_obj.location = (kx, pivot_y, 0.768)
            w_idx += 1
        else:
            kx = start_x + (w_idx - 0.5) * step
            if black_key_mesh is not None:
                k_obj = bpy.data.objects.new(f"Key_{midi}", black_key_mesh)
                bpy.context.collection.objects.link(k_obj)
            else:
                bm_b = bmesh.new()
                bw_bot, bw_top = 0.0195, 0.0160
                y_back, y_front_b, y_front_t = 0.525, 0.700, 0.686
                zb, zt = 0.764, 0.798
                v_bot = [
                    bm_b.verts.new((-bw_bot*0.5, y_back - pivot_y, zb - 0.798)),
                    bm_b.verts.new(( bw_bot*0.5, y_back - pivot_y, zb - 0.798)),
                    bm_b.verts.new(( bw_bot*0.5, y_front_b - pivot_y, zb - 0.798)),
                    bm_b.verts.new((-bw_bot*0.5, y_front_b - pivot_y, zb - 0.798)),
                ]
                v_top = [
                    bm_b.verts.new((-bw_top*0.5, y_back - pivot_y, zt - 0.798)),
                    bm_b.verts.new(( bw_top*0.5, y_back - pivot_y, zt - 0.798)),
                    bm_b.verts.new(( bw_top*0.5, y_front_t - pivot_y, zt - 0.798)),
                    bm_b.verts.new((-bw_top*0.5, y_front_t - pivot_y, zt - 0.798)),
                ]
                bm_b.faces.new(v_bot[::-1]); bm_b.faces.new(v_top)
                for i in range(4):
                    j = (i + 1) % 4
                    bm_b.faces.new([v_bot[i], v_bot[j], v_top[j], v_top[i]])
                k_obj = make_obj_from_bm(f"Key_{midi}", bm_b, mat_black_key, sharp_deg=32.0, weighted_normal=False)
                add_bevel_mod(k_obj, width=0.0020, segments=1, angle_limit=30.0)
                finalize_mesh(k_obj, sharp_deg=32.0, weighted_normal=True)
                black_key_mesh = k_obj.data
            k_obj.location = (kx, pivot_y, 0.798)

    mirror_scene_y()
    out_path = os.path.join(OUT_DIR, "grand_piano.glb")
    export_compressed_glb(out_path, "88-Key Concert Grand Piano")


# ============================================================
# 2. CONCERT PEDAL HARP (28-STRING LYON & HEALY CLASS)
# ============================================================
def build_harp_lyre():
    clear_scene()
    imgs = generate_textures()

    mat_gold = make_mat("HarpGildedGold", (0.98, 0.77, 0.34), metallic=0.92, roughness=0.20, coat=0.35,
                        rough_img=imgs["rough_var"], rough_min=0.14, rough_max=0.26)
    mat_mahogany = make_mat("HarpMahogany", (0.28, 0.09, 0.05), metallic=0.0, roughness=0.24, coat=0.65,
                            tex_img=imgs["rosewood"])
    mat_spruce = make_mat("HarpSpruce", (0.82, 0.62, 0.34), metallic=0.0, roughness=0.32, coat=0.3,
                          tex_img=imgs["spruce"])
    mat_brass = make_mat("HarpBrassAction", (0.91, 0.778, 0.423), metallic=0.95, roughness=0.16)

    # Pedestal Base & Molding with scale baked directly in bmesh (zero unapplied scale!)
    make_lathe("HarpPedestalBase", [
        (0.0, 0.045), (0.36, 0.045), (0.38, 0.085), (0.35, 0.135), (0.29, 0.155), (0.0, 0.155)
    ], (0.0, 0.0, 0.0), mat_mahogany, segments=32, scale_xy=(1.55, 0.78))

    make_lathe("HarpBaseMolding", [
        (0.0, 0.135), (0.34, 0.135), (0.365, 0.152), (0.33, 0.172), (0.0, 0.172)
    ], (0.0, 0.0, 0.0), mat_gold, segments=32, scale_xy=(1.42, 0.72))

    # 4 Carved Scroll Feet resting squarely at Z = 0.000
    for fi, (fx, fy, frot) in enumerate([(-0.44, 0.16, 0.3), (-0.44, -0.16, -0.3), (0.44, 0.16, -0.3), (0.44, -0.16, 0.3)]):
        make_lathe(f"HarpFoot_{fi}", [
            (0.0, 0.000), (0.055, 0.000), (0.068, 0.024), (0.052, 0.052), (0.036, 0.065), (0.0, 0.065)
        ], (fx, fy, 0.0), mat_gold, segments=14, rot_euler=(0, 0, frot))

    # 7 Brass Concert Harp Pedals
    for pi in range(7):
        ang = -0.85 + (pi / 6.0) * 1.70
        p_in = Vector((math.sin(ang) * 0.24, -math.cos(ang) * 0.16, 0.085))
        p_out = Vector((math.sin(ang) * 0.42, -math.cos(ang) * 0.30, 0.062))
        make_strut_cylinder(f"HarpPedal_{pi}", p_in, p_out, 0.011, 0.016, mat_brass, sides=10)

    # Fluted Neoclassical Gilded Column
    px_col = -0.56
    make_lathe("HarpColumnFoot", [
        (0.0, 0.145), (0.105, 0.145), (0.112, 0.19), (0.085, 0.25), (0.072, 0.30), (0.0, 0.30)
    ], (px_col, 0.0, 0.0), mat_gold, segments=24)

    bm_col = bmesh.new()
    segs_z, sides_c = 14, 32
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

    # Split Resonator Soundbox (Mahogany Shell + Spruce Front Board)
    sb_pts = catmull_rom_chain([(0.36, 0.0, 0.14), (0.48, 0.0, 0.62), (0.57, 0.0, 1.12), (0.56, 0.0, 1.54)], subdiv=5)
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

    for i in range(n_sb - 1):
        for k in range(8):
            bm_back.faces.new([back_rings[i][k], back_rings[i][k+1], back_rings[i+1][k+1], back_rings[i+1][k]])
        bm_back.faces.new([back_rings[i][8], back_rings[i][0], back_rings[i+1][0], back_rings[i+1][8]])
    bm_back.faces.new(back_rings[0][::-1]); bm_back.faces.new(back_rings[-1])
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
    neck_ctrl = [(-0.56, 0.0, 2.10), (-0.28, 0.0, 2.14), (0.04, 0.0, 1.84), (0.34, 0.0, 1.62), (0.57, 0.0, 1.52)]
    neck_pts = catmull_rom_chain(neck_ctrl, subdiv=7)
    neck_rads = [0.056 - 0.012 * (i / (len(neck_pts) - 1)) for i in range(len(neck_pts))]
    make_swept_tube("HarpNeck", neck_pts, neck_rads, mat_mahogany, sides=16)

    plate_pts = [Vector(p) + Vector((0.0, 0.036, -0.008)) for p in neck_pts[2:-2]]
    make_swept_tube("HarpActionPlate", plate_pts, [0.020] * len(plate_pts), mat_brass, sides=8)

    # 28 Concert Strings (C2..B5)
    for i in range(28):
        t = i / 27.0
        nu = 0.13 + t * 0.77
        ni = min(len(neck_pts) - 2, int(nu * (len(neck_pts) - 1)))
        nf = nu * (len(neck_pts) - 1) - ni
        p_top = neck_pts[ni].lerp(neck_pts[ni + 1], nf)

        su = 0.04 + t * 0.88
        si = min(len(rib_pts) - 2, int(su * (len(rib_pts) - 1)))
        sf = su * (len(rib_pts) - 1) - si
        p_bot = rib_pts[si].lerp(rib_pts[si + 1], sf)

        r_str = 0.0046 - t * 0.0020
        deg = i % 7
        if deg == 0:
            col, em = (0.86, 0.14, 0.16), (0.95, 0.18, 0.18)
        elif deg == 3:
            col, em = (0.16, 0.42, 0.90), (0.20, 0.50, 0.98)
        else:
            col, em = (0.96, 0.88, 0.66), (0.96, 0.84, 0.48)
        s_mat = make_mat(f"HarpStrMat_{i}", col, metallic=0.65, roughness=0.22, emission=em, emission_strength=0.28)
        st_obj = make_strut_cylinder(f"HarpString_{i}", p_bot, p_top, r_str, r_str, s_mat, sides=8)
        mid = (p_bot + p_top) * 0.5
        st_obj.data.transform(Matrix.Translation(-mid))
        st_obj.location = mid

        make_strut_cylinder(f"HarpPeg_{i}", p_top + Vector((0.0, -0.02, 0.01)), p_top + Vector((0.0, 0.065, 0.01)),
                            0.006, 0.007, mat_brass, sides=8)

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
                             tex_img=imgs["paulownia"])
    mat_rosewood = make_mat("GuzhengRosewood", (0.24, 0.07, 0.05), metallic=0.0, roughness=0.24, coat=0.55,
                            tex_img=imgs["rosewood"])
    mat_ivory = make_mat("GuzhengIvoryBridge", (0.94, 0.90, 0.80), metallic=0.0, roughness=0.22, coat=0.4)
    mat_gold = make_mat("GuzhengGoldInlay", (0.91, 0.778, 0.423), metallic=0.95, roughness=0.16)
    mat_tassel = make_mat("GuzhengSilkTassel", (0.74, 0.09, 0.12), metallic=0.0, roughness=0.68)

    # Soundboard spans X in [-1.24, +1.24] BETWEEN Head and Tail so ZERO coplanar overlap!
    length, width = 2.48, 0.68
    z_bot = 0.545
    segs_x, segs_y = 18, 12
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
    make_box("GuzhengTail", (-1.415, 0.0, 0.626), (0.37, 0.68, 0.178), mat_rosewood, bevel_w=0.016)

    for sgn in (-1, 1):
        # Position side rails outside the tapered paulownia body edge (y = +/- 0.313..0.340) so faces never coplanarly fight!
        pts_side = [(-1.24, sgn * 0.342, 0.595), (0.0, sgn * 0.356, 0.595), (1.24, sgn * 0.370, 0.595)]
        make_swept_tube(f"GuzhengBorder_{sgn}", pts_side, [0.026, 0.026, 0.026], mat_rosewood, sides=8)
        pts_gold = [(-1.23, sgn * 0.372, 0.595), (0.0, sgn * 0.386, 0.595), (1.23, sgn * 0.400, 0.595)]
        make_swept_tube(f"GuzhengGoldInlay_{sgn}", pts_gold, [0.0055] * 3, mat_gold, sides=8)

    make_lathe("HeadMedallion", [(0.0, 0.738), (0.085, 0.738), (0.095, 0.746), (0.065, 0.750), (0.0, 0.750)],
               (1.44, 0.0, 0.0), mat_gold, segments=24)
    make_lathe("TailMedallion", [(0.0, 0.714), (0.078, 0.714), (0.086, 0.722), (0.055, 0.726), (0.0, 0.726)],
               (-1.42, 0.0, 0.0), mat_gold, segments=24)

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

    # 21 Ivory Bridges (雁柱) + 21 Taut 2-Segment Strings
    for i in range(21):
        t = i / 20.0
        y = -0.25 + t * 0.50
        bx = -0.64 + t * 1.18 + math.sin(t * math.pi * 1.15) * 0.14
        w_s = 0.92 + 0.08 * ((bx + length * 0.5) / length)
        deck_z = _gz_deck_top_z(bx, y, length, width * w_s)
        br_h = 0.068
        saddle_z = deck_z + br_h

        make_lathe(f"GuzhengBridge_{i}", [
            (0.0, deck_z - 0.003), (0.017, deck_z - 0.003), (0.018, deck_z + 0.010),
            (0.009, deck_z + 0.032), (0.014, deck_z + 0.056), (0.007, saddle_z), (0.0, saddle_z)
        ], (bx, y, 0.0), mat_ivory, segments=12)
        make_box(f"BridgeSaddle_{i}", (bx, y, saddle_z + 0.001), (0.006, 0.016, 0.006), mat_gold, bevel_w=0.001)

        idx_y = min(11, int(t * 12))
        fy = t * 12 - idx_y
        p_l = ys_l_pts[idx_y].lerp(ys_l_pts[idx_y + 1], fy) + Vector((0.0, 0.0, 0.028))
        p_r = ys_r_pts[idx_y].lerp(ys_r_pts[idx_y + 1], fy) + Vector((0.0, 0.0, 0.028))
        p_mid = Vector((bx, y, saddle_z + 0.003))

        is_green = i in (2, 7, 12, 17)
        col = (0.20, 0.84, 0.48) if is_green else (0.96, 0.91, 0.78)
        em = (0.18, 0.88, 0.52) if is_green else (0.96, 0.82, 0.44)
        s_mat = make_mat(f"GzStrMat_{i}", col, metallic=0.75, roughness=0.18, emission=em, emission_strength=0.25)

        r_s = 0.0045 - t * 0.0018
        st_obj = make_swept_tube(f"GuzhengString_{i}", [p_l, p_mid, p_r], [r_s, r_s, r_s], s_mat, sides=8, sharp_deg=60.0)
        mid_origin = Vector((0.0, y, p_mid.z))
        st_obj.data.transform(Matrix.Translation(-mid_origin))
        st_obj.location = mid_origin

    mirror_scene_y()
    out_path = os.path.join(OUT_DIR, "guzheng.glb")
    export_compressed_glb(out_path, "21-String Masterwork Guzheng")


# ============================================================
# 4. SYMPHONIC DOUBLE FRENCH HORN (french_horn.glb)
# ============================================================
def build_french_horn():
    clear_scene()
    imgs = generate_textures()

    mat_brass = make_mat("HornPolishedBrass", (0.91, 0.778, 0.423), metallic=0.92, roughness=0.18, coat=0.35,
                         rough_img=imgs["rough_var"], rough_min=0.12, rough_max=0.22)
    mat_silver = make_mat("HornNickelSilver", (0.85, 0.87, 0.90), metallic=0.92, roughness=0.16, coat=0.25)
    mat_leather = make_mat("HornLeatherGuard", (0.20, 0.10, 0.06), metallic=0.0, roughness=0.58,
                           tex_img=imgs["leather"])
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
    n_coil = 64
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

    make_swept_tube("HornMainBody", pts, rads, mat_brass, sides=28, cap_ends=False, sharp_deg=55.0,
                    inner_wall_offset=0.008)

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
    if u < 0.10:
        t = u / 0.10
        return 0.104 * (math.sin(t * math.pi * 0.5) ** 0.65)
    if u < 0.34:
        t = (u - 0.10) / 0.24
        return 0.104 - 0.008 * (1 - math.cos(t * math.pi)) * 0.5 + 0.009 * math.sin(t * math.pi)
    if u < 0.40:
        # Sharp lower C-bout corner notch
        t = (u - 0.34) / 0.06
        return 0.096 * (1 - t) + 0.056 * t + 0.011 * math.sin(t * math.pi)
    if u < 0.60:
        # Narrow C-bout waist
        t = (u - 0.40) / 0.20
        return 0.056 - 0.004 * math.sin(t * math.pi)
    if u < 0.66:
        # Sharp upper C-bout corner
        t = (u - 0.60) / 0.06
        return 0.056 * (1 - t) + 0.084 * t + 0.009 * math.sin(t * math.pi)
    if u < 0.90:
        t = (u - 0.66) / 0.24
        return 0.084 + 0.005 * math.sin(t * math.pi) - 0.006 * t
    t = (u - 0.90) / 0.10
    return max(0.010, 0.078 * (math.cos(t * math.pi * 0.5) ** 0.65))


def _violin_arch(u, s):
    """Smooth longitudinal + transverse Cremona arching profile (0 at rim edge, 1 at bridge center)."""
    along = math.sin(u * math.pi) ** 0.85
    across = math.cos(s * math.pi * 0.5) ** 1.15
    return along * across


def build_violin():
    clear_scene()
    imgs = generate_textures()

    mat_maple = make_mat("ViolinFlamedMaple", (0.58, 0.20, 0.06), metallic=0.0, roughness=0.19,
                         coat=0.88, coat_rough=0.04, tex_img=imgs["flamed_maple"])
    mat_spruce = make_mat("ViolinAmberSpruce", (0.76, 0.42, 0.14), metallic=0.0, roughness=0.18,
                          coat=0.88, coat_rough=0.04, tex_img=imgs["amber_spruce"])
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
    nu = 36
    ns = 11

    # 1. Soundbox Ribs (inset slightly past top/back plates without coplanar end caps -> zero z-fighting!)
    bm_ribs = bmesh.new()
    n_half = 32
    perim_right = []
    for k in range(n_half + 1):
        uu = 0.5 - 0.5 * math.cos((k / n_half) * math.pi)
        perim_right.append((_violin_half_width(uu) * S, uu * body_len, uu))
    perim = []
    for xw, zz, uu in perim_right[:-1]:
        perim.append((xw, zz, uu))
    for xw, zz, uu in reversed(perim_right[1:]):
        perim.append((-xw, zz, uu))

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
        u_vals = [0.5 - 0.5 * math.cos((k / nu) * math.pi) for k in range(nu + 1)]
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
        return make_obj_from_bm(name, bm_p, mat_plate, sharp_deg=55.0)

    build_plate("ViolinBackPlate", -1, mat_maple)
    build_plate("ViolinTopPlate", +1, mat_spruce)

    # Sculpted Authentic F-Holes hugging waist contour (tight half-width scale)
    for side in (-1, 1):
        f_pts = []
        f_rads = []
        raw_f = [
            (0.025, 0.132, 0.0038), (0.030, 0.145, 0.0018), (0.032, 0.168, 0.0022),
            (0.028, 0.195, 0.0022), (0.022, 0.220, 0.0019), (0.019, 0.238, 0.0015), (0.024, 0.246, 0.0034),
        ]
        for fx, fz, fr in raw_f:
            uu = fz / 0.356
            hw = _violin_half_width(uu) * S
            sv = max(-0.90, min(0.90, (side * fx * S) / hw))
            surf_y = rib_half + 0.0026 * S + 0.017 * S * _violin_arch(uu, sv)
            f_pts.append(to_world(side * fx * S, surf_y + 0.0022 * S, fz * S))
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

    # 4. Ebony Tailpiece + Chinrest + Endbutton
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

    # Sculpted Ebony Chinrest over left lower bout (proportionally fitted to 0.104m half-width)
    cr_center = to_world(-0.052 * S, rib_half + 0.014 * S, 0.044 * S)
    make_lathe("ViolinChinrest", [
        (0.0, -0.007 * S), (0.038 * S, -0.007 * S), (0.041 * S, 0.004 * S),
        (0.032 * S, 0.009 * S), (0.014 * S, 0.003 * S), (0.0, 0.003 * S)
    ], cr_center, mat_ebony, segments=22, scale_xy=(1.2, 0.85), rot_euler=(tilt, 0.0, 0.28))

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
                          coat=0.72, coat_rough=0.05, tex_img=imgs["bamboo"])
    mat_ivory = make_mat("DiziOxHorn", (0.94, 0.90, 0.80), metallic=0.0, roughness=0.16, coat=0.4)
    mat_silk = make_mat("DiziCrimsonSilk", (0.58, 0.06, 0.08), metallic=0.0, roughness=0.45)
    mat_gold = make_mat("DiziBrassAccent", (0.91, 0.77, 0.40), metallic=0.92, roughness=0.18)
    mat_dimo = make_mat("DiziReedMembrane", (0.96, 0.94, 0.88), metallic=0.08, roughness=0.12, coat=0.6)
    mat_bore = make_mat("DiziBoreHole", (0.02, 0.015, 0.01), metallic=0.0, roughness=0.85)
    mat_rose = make_mat("DiziRosewoodStand", (0.26, 0.08, 0.05), metallic=0.0, roughness=0.24,
                        coat=0.6, tex_img=imgs["rosewood"])

    # Horizontal Bamboo Flute suspended cleanly on two Rosewood Trestle Cradles (ground_z = 0.0)
    flute_z = 0.56
    flute_len = 2.18  # -1.09m (head/embouchure) .. +1.09m (tail/tassel)
    r_outer = 0.052
    r_inner = 0.036

    # 1. Segmented Aged Bamboo Tube (with 6 organic raised bamboo joint nodes + authentic hollow bore)
    bm_tube = bmesh.new()
    segs = 88
    sides = 32
    node_xs = [-0.94, -0.58, -0.22, 0.14, 0.52, 0.88]
    outer_rings, inner_rings = [], []
    for i in range(segs + 1):
        u = i / segs
        x = -flute_len * 0.5 + u * flute_len
        taper = 1.0 - 0.04 * u
        bump = 0.0
        for nx in node_xs:
            d = abs(x - nx)
            if d < 0.026:
                bump = max(bump, 0.0052 * math.exp(-((d / 0.011) ** 2)))
        ro = r_outer * taper + bump
        ri = r_inner * taper
        ro_ring, ri_ring = [], []
        for s in range(sides):
            ang = 2.0 * math.pi * s / sides
            cy = math.cos(ang)
            sz = math.sin(ang)
            ro_ring.append(bm_tube.verts.new((x, cy * ro, flute_z + sz * ro)))
            ri_ring.append(bm_tube.verts.new((x, cy * ri, flute_z + sz * ri)))
        outer_rings.append(ro_ring)
        inner_rings.append(ri_ring)

    for i in range(segs):
        for s in range(sides):
            sn = (s + 1) % sides
            bm_tube.faces.new([outer_rings[i][s], outer_rings[i+1][s], outer_rings[i+1][sn], outer_rings[i][sn]])
            bm_tube.faces.new([inner_rings[i][s], inner_rings[i][sn], inner_rings[i+1][sn], inner_rings[i+1][s]])
    for s in range(sides):
        sn = (s + 1) % sides
        bm_tube.faces.new([outer_rings[0][s], outer_rings[0][sn], inner_rings[0][sn], inner_rings[0][s]])
        bm_tube.faces.new([outer_rings[-1][s], inner_rings[-1][s], inner_rings[-1][sn], outer_rings[-1][sn]])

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

    # 3. 8 Crimson Silk Binding Bands positioned cleanly between every hole/node (zero hole collision!)
    coil_xs = [-0.97, -0.73, -0.60, -0.42, -0.10, 0.275, 0.45, 0.66, 0.92]
    for ci, cx in enumerate(coil_xs):
        taper = 1.0 - 0.04 * ((cx + flute_len * 0.5) / flute_len)
        rc = r_outer * taper + 0.0022
        make_strut_cylinder(f"DiziSilkCoil_{ci}", (cx - 0.015, 0, flute_z), (cx + 0.015, 0, flute_z),
                            rc, rc, mat_silk, sides=24)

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


if __name__ == "__main__":
    only = set(sys.argv[sys.argv.index("--only") + 1:]) if "--only" in sys.argv else None
    builders = {
        "piano": build_grand_piano,
        "harp": build_harp_lyre,
        "guzheng": build_guzheng,
        "horn": build_french_horn,
        "violin": build_violin,
        "dizi": build_dizi,
    }
    for k, fn in builders.items():
        if only is None or k in only:
            fn()
