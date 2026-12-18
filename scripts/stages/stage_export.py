"""Shared venue validation, Draco export and foliage cutouts for Blender."""
import json
import math
import struct
from pathlib import Path

import bpy
from mathutils.bvhtree import BVHTree


def audit_orbit(meshes, required, min_radius, overhead):
    """Check the shared camera cylinder and ray-test the horizon in every direction."""
    names = {o.name for o in bpy.context.scene.objects}
    assert set(required) <= names, f"Missing nodes: {set(required)-names}"
    verts, faces = [], []
    low_radius = math.inf
    for obj in meshes:
        offset = len(verts)
        for vertex in obj.data.vertices:
            p = obj.matrix_world @ vertex.co
            assert all(map(math.isfinite, p)), f"Invalid position in {obj.name}"
            if p.z < overhead:
                low_radius = min(low_radius, math.hypot(p.x, p.y))
            verts.append(p)
        faces.extend(tuple(offset+i for i in f.vertices) for f in obj.data.polygons)
    assert low_radius >= min_radius, f"Stage intrusion at {low_radius:.3f} m"
    tree = BVHTree.FromPolygons(verts, faces)
    for degree in range(360):
        a = math.radians(degree)
        hit = tree.ray_cast((0, 0, .20), (math.sin(a), math.cos(a), 0))
        assert hit[0] is not None, f"Open horizon at {degree} degrees"
    print(f"Orbit clearance {low_radius:.2f} m, 360/360 horizon rays")
    return sum(len(f)-2 for f in faces)


def patch_glb_alpha_mask(glb_path, target_mat_names, cutoff=0.38):
    """Guarantees alphaMode='MASK', alphaCutoff, and doubleSided=True in GLB JSON chunk."""
    raw = Path(glb_path).read_bytes()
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


def export_venue(out_path, label, required_nodes, *, alpha_mask_mats=(),
                 min_radius=4.80, overhead=4.30, calls=(6, 12)):
    bpy.context.view_layer.update()
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    triangles = audit_orbit(meshes, required_nodes, min_radius, overhead)
    draws = sum(max(1, len(o.data.materials)) for o in meshes)
    assert calls[0] <= draws <= calls[1], f"{label}: {draws} draws outside {calls}"
    # Discard redundant UV seams on solid-colour parts before Draco encoding.
    for obj in meshes:
        mat = obj.active_material
        if mat and not any(n.type == 'TEX_IMAGE' for n in mat.node_tree.nodes):
            for uv in list(obj.data.uv_layers):
                obj.data.uv_layers.remove(uv)

    bpy.ops.export_scene.gltf(
        filepath=out_path, export_format="GLB", export_apply=True, export_yup=True,
        export_image_format="AUTO", export_vertex_color="ACTIVE", export_all_vertex_colors=False,
        export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=10,
        export_draco_position_quantization=12, export_draco_normal_quantization=8,
        export_draco_texcoord_quantization=10,
    )
    if alpha_mask_mats:
        patch_glb_alpha_mask(out_path, alpha_mask_mats)
    kb = Path(out_path).stat().st_size / 1024
    assert kb <= 180, f"{label}: {kb:.1f} KiB exceeds 180 KiB budget"
    print(f"[OK] {label}: {kb:.1f} KiB, {draws} draws, {triangles} triangles")
    return dict(kb=kb, meshes=len(meshes), draw_calls=draws, tris=triangles)
