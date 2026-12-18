"""Shared Blender fabrication for the six concert sets. Distances in metres, Z up."""
import math
import os
import tempfile

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from PIL import Image, ImageDraw


def packed_image(name, image, quality=62):
    with tempfile.TemporaryDirectory() as directory:
        path = os.path.join(directory, name + ".webp")
        image.save(path, quality=quality, method=6)
        tex = bpy.data.images.load(path)
        tex.pack()
        return tex


def leaded_glass(rose=False):
    """Paint the lead, opalescent glass, gilded leaf and jewel borders before export."""
    size = 512
    img = Image.new("RGB", (size, size), "#29152b" if rose else "#734337")
    d = ImageDraw.Draw(img)
    cx, cy = 256, 256 if rose else 166
    ink = "#340f26" if rose else "#60383d"
    gold = "#ecae64"

    def point(a, r):
        return cx + math.cos(a)*r, cy + math.sin(a)*r

    if not rose:
        for x in range(-50, 570, 64):
            for y in range(-52, 566, 76):
                xx = x + (y // 76 % 2) * 32
                col = ["#d2834e", "#f5b76b", "#ffdc93", "#ffc87e"][int(abs(xx - cx) / 75) % 4]
                d.polygon([(xx-32, y), (xx, y-38), (xx+32, y), (xx, y+38)], col, ink, 3)
                d.ellipse((xx-6, y-6, xx+6, y+6), "#395461", outline=gold, width=2)
        for x in (22, 490):
            d.rectangle((x-18, 0, x+18, 512), "#224254", gold, 4)
            for y in range(0, 512, 32):
                d.polygon([(x-10, y), (x, y-13), (x+10, y), (x, y+13)], gold)
    radius = 250 if rose else 139
    for k, r in enumerate((1, .977, .925, .86, .835, .47, .41, .22, .19, .10)):
        a = r * radius
        d.ellipse((cx-a, cy-a, cx+a, cy+a), [gold, ink, "#862444", ink, "#5d1735" if rose else "#274254",
                                            gold, ink, gold, "#ef6733", "#ffdb85"][k])
    for i in range(24):
        a = math.tau*i/24
        d.ellipse((*[v-6 for v in point(a, radius*.891)], *[v+6 for v in point(a, radius*.891)]), gold)
        for r0, r1, w, c in [(.235, .425, .106, "#ea7050"), (.46, .82, .113, "#dc2e53" if rose else "#f9b465")]:
            pts = [point(a+math.sin(t)*w, radius*(r0+(r1-r0)*(.5+.5*math.cos(t)))) for t in np.arange(0, math.tau, .35)]
            d.polygon(pts, c if i % 2 else "#ff9867", ink, 3)
            d.line([point(a, radius*r0), point(a, radius*(r1-.05))], "#ffcd83", 3)
    return img.resize((176, 176) if rose else (128, 192), Image.Resampling.LANCZOS)


def _ridge_paint(rng, palette, alpine, grove, gilded):
    """Bake fractured rock faces, contour highlights and individual ink pines.

    Wrap a short section of cliff around the set. Each ridge offsets the rock
    strata, while its silhouette and valley line are unique along the whole arc.
    """
    width, height = 560, 112
    y, x = np.mgrid[0:height, 0:width]
    t = y / height
    tau = math.tau
    u = x + t*(40*np.sin(x*tau/140)+23*np.cos(x*tau/280)) + 2*np.sin(t*12 + x*tau/56)
    u += 1.45*np.sin(t*42 + x*tau/28)
    def noise(n):
        return np.interp(u, np.arange(n)*width/n, rng.normal(0, 1, n), period=width)
    ridge = noise(23)*.56 + noise(88)*.32 + noise(224)*.19 + noise(480)*.10
    slope = np.gradient(ridge, axis=1)
    light = np.clip(.43 + ridge*.24 + .28*np.tanh(6*slope) - t*.28, 0, 1)
    shade, crest, haze = [np.array(c) for c in palette]
    col = shade + (crest-shade) * light[..., None]
    if alpine:
        # Intersect oblique scree fans. Snow catches on the lit facets, with
        # dark fissures breaking up the outline at the edge of the snow line.
        a = np.sin((x+.82*y+ridge*4)*tau/56) + .32*np.sin((x+.61*y)*tau/14)
        b = np.sin((x-1.15*y+ridge*3)*tau/80) + .25*np.sin((x-1.24*y)*tau/20)
        slope_light = np.clip(.5 + .28*(a-b) + .18*slope, 0, 1)
        snow = np.clip((.16 + ridge*.11 + .14*np.minimum(a, b) + slope*.18 - t)*30, 0, 1)
        col *= (.56 + slope_light*.76)[..., None]
        col += (np.array([166, 199, 237])-col) * (snow*(.24+.72*slope_light))[..., None]
    if gilded:
        col[:2] = col[:2]*.33 + np.array([220, 182, 108])*.67
    if grove:
        # Backlight between the branches of successively darker forest stands.
        img = Image.fromarray(np.clip(col, 0, 255).astype(np.uint8))
        draw = ImageDraw.Draw(img)
        for band in range(3):
            for px in range(0, width, 3):
                py = 28 + band*16 + 8*math.sin(px*tau/140+band) + 5*math.sin(px*tau/56)
                h = rng.uniform(4, 14) * (1+.25*band)
                c = tuple((shade + (crest-shade)*rng.uniform(.02, .44-.12*band)).astype(int))
                for k in range(4):
                    w = h*(.07+.039*k)
                    yy = py + h*(.19*k)
                    draw.polygon([(px, yy-h), (px-w, yy-h*.53), (px+w, yy-h*.53)], c)
                draw.line((px,py,px,py+3), c)
        col = np.asarray(img, dtype=float)
    fog = np.clip((t-.37)*1.75 + .10*np.sin(x*tau/140+t*7) + .045*noise(22), 0, 1)
    return np.clip(col + (haze-col)*fog[..., None], 0, 255).astype(np.uint8)


def landscape(name, style, ridges):
    """Offset overlapping sculpted terrain strips; share one baked material and draw."""
    palettes = {
        "lake": [(8, 16, 42), (61, 88, 151), (65, 99, 167)],
        "jade": [(12, 56, 68), (70, 157, 146), (209, 215, 169)],
        "spring": [(85, 56, 95), (179, 110, 143), (255, 193, 153)],
        "night": [(13, 14, 46), (55, 60, 117), (98, 101, 167)],
    }
    rng = np.random.default_rng(836)
    verts, uvs, faces, tiles = [], [], [], []
    n = 232
    for layer, (radius, height) in enumerate(ridges):
        depth = layer / (len(ridges)-1)
        colors = np.array(palettes[style], dtype=float)
        colors[:2] += (colors[2]-colors[:2])*depth*.43
        tile = _ridge_paint(rng, colors, style == "lake" and layer > 0, layer == 0, style == 'jade')
        tiles.append(np.pad(tile, ((4, 4), (0, 0), (0, 0)), mode="edge"))
        start = len(verts)
        angles = np.linspace(-180, 180, n+1)
        # Preserve the original vista. Continue the ridge around the back
        # with a different sequence of peaks and a winding pass.
        a = np.radians(angles)
        rear = np.sin(a*2 + .22*np.sin(a*5+layer)) * 78
        blend = np.clip((abs(angles)-80)/28, 0, 1)
        h = np.array([height(d)*(1-b) + height(r)*b
                      for d, r, b in zip(angles.clip(-95, 95), rear, blend)])
        h *= {"jade": .80, "spring": 1.38, "lake": .92, "night": 1.0}[style]
        h *= 1 + .12*np.sin(angles*.49+layer) + .09*np.cos(angles*.8) + rng.normal(0, .052, n+1)
        h += .058*np.cos(angles*2.61+layer)
        for i, deg in enumerate(angles):
            theta = math.radians(deg)
            spur = .45*math.sin(theta*19+layer) + rng.uniform(-.12, .12)
            for row, f in enumerate((0, 1)):
                r = radius - .82*(1-f) + spur*(1-.55*f)
                z = -.24 + (max(.26, h[i])+.24)*f
                verts.append((r*math.sin(theta), r*math.cos(theta), z))
                uvs.append(((8+layer)*i/n + .33*layer, 1-(layer+(4.5+111*(1-f))/120)/len(ridges)))
                if not row and i < n:
                    j = start + i*2
                    faces.append((j, j+2, j+3, j+1))
        # Identical positions at the UV seam, including the random offsets.
        verts[-2:] = verts[start:start+2]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.polygons.foreach_set('use_smooth', np.ones(len(faces), dtype=bool))
    uv = mesh.uv_layers.new()
    for loop in mesh.loops:
        uv.data[loop.index].uv = uvs[loop.vertex_index]
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    mat = bpy.data.materials.new(name+"MineralWash")
    mat.use_backface_culling = True
    tree = mat.node_tree
    tex = tree.nodes.new("ShaderNodeTexImage")
    tex.image = packed_image(name, Image.fromarray(np.vstack(tiles)), 44)
    # Direct image -> output exports KHR_materials_unlit. No real-time specular
    # lobes on distant terrain, and no dependency on the piano's key light.
    out = next(node for node in tree.nodes if node.type == 'OUTPUT_MATERIAL')
    tree.links.new(tex.outputs['Color'], out.inputs['Surface'])
    mesh.materials.append(mat)


def pagoda(roof, frame, glow, x, y, scale=1, levels=4):
    """Receding storeys and lifted eaves, batched with the garden's own materials."""
    for i in range(levels):
        r = scale*(1-.105*i)
        z = .08 + i*.57*scale
        frame.add_box((x, y, z+.25*scale), (1.06*r, .86*r, .55*scale))
        for k in (-1, 0, 1):
            glow.add_box((x+k*r*.29, y-math.copysign(r*.435, y), z+.30*scale), (.17*r, .02, .18*scale))
        roof.add_lathe([(r, .55*scale), (r*.78, .51*scale), (r*.42, .63*scale),
                        (r*.16, .82*scale)], (x, y, z), segments=6, smooth=False)
    frame.add_cyl((x, y, z+.70*scale), (x, y, z+1.44*scale), .055*scale, .009*scale, sides=5)


def finish_set():
    """Cull sealed interior faces, bake small-scale occlusion into static joinery."""
    bpy.context.view_layer.update()
    objects = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    solids = [o for o in objects if o.active_material.use_backface_culling and
              not any(s in o.name for s in ('Foliage', 'Mountains', 'Hills', 'Lantern', 'Chandelier'))]
    # Only test within the same rigid assembly. A swaying lantern should never
    # make a hole in the beam behind it.
    occlusion = ('AntiqueBooks', 'Drapes', 'CarvedStone')
    rays = [Vector((math.cos(i*2.4), math.sin(i*2.4), (i%3-1)*.73)).normalized() for i in range(9)]
    for ob in solids:
        mesh = ob.data
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bm.normal_update()
        tree = BVHTree.FromBMesh(bm)
        normal_matrix = ob.matrix_world.to_3x3().inverted().transposed()
        hidden = []
        for face in bm.faces:
            # Remove buried caps and underside strips below the fixed stage.
            center = face.calc_center_median()
            # Camera fitting keeps the eye within this cylinder in local
            # coordinates. Cull a planar face only if its entire front half
            # space is outside the cylinder, even from an overhead view.
            n = normal_matrix @ face.normal
            reach = 4.4*math.hypot(n.x, n.y) + (4.2 if n.z > 0 else -1)*n.z
            if (ob.matrix_world @ center).dot(n) > reach and all(
                    (ob.matrix_world @ v.co).dot(n) > reach for v in face.verts):
                hidden.append(face)
                continue
            if (ob.matrix_world @ center).z < -.117 and face.normal.z < -.98:
                hidden.append(face)
                continue
            if face.normal.z > -.99 and face.normal.z < .99:
                continue
            def buried(p):
                hit = tree.ray_cast(p + face.normal*.001, face.normal, .22)
                return hit[1] is not None and hit[1].dot(face.normal) > .95
            if buried(center) and all(buried(v.co.lerp(center, .035)) for v in face.verts):
                hidden.append(face)
        if hidden:
            bmesh.ops.delete(bm, geom=hidden, context='FACES')
            bm.to_mesh(mesh)
            mesh.update()
        if any(s in ob.name for s in occlusion):
            attr = mesh.color_attributes.new(name="Cavity", type='BYTE_COLOR', domain='POINT')
            for v in mesh.vertices:
                n = v.normal
                point = v.co + n*.012
                blocked = sum(tree.ray_cast(point, d+n, .43)[0] is not None for d in rays)
                value = (.9 - .064*blocked) ** 1.6
                attr.data[v.index].color = (value, value, value, 1)
        bm.free()


def polar(radius, degrees, z):
    a = math.radians(degrees)
    return (radius*math.sin(a), radius*math.cos(a), z)


def balustrade(frame, trim, radius, start, bays, base, height):
    """Low open gallery with a continuous handrail and capped posts."""
    end = 360-start
    for z in (base, base+height):
        frame.add_arc_band(radius-.065, radius+.065, z, z+.075, start, end, segs=bays*2)
    for i in range(bays+1):
        angle = start+(end-start)*i/bays
        rot = (0, 0, -math.radians(angle))
        frame.add_box(polar(radius, angle, base+height*.5), (.13, .14, height+.23), rot)
        trim.add_box(polar(radius, angle, base+height+.13), (.17, .18, .06), rot)


def orchard(trunk, blossom, trees):
    """Leaning, forked trunks with the venue's native blossom atlas."""
    for angle, radius, h, lean in trees:
        def point(offset, z):
            return polar(radius+.23*math.sin(z*5), angle+lean*z+offset, h*z)
        trunk.add_gnarled_branch([point(0, -.05), point(-2, .35), point(1, .64), point(0, .94)],
                                 [.27, .18, .12, .045], sides=6)
        for offset, level in ((-12, .76), (1, 1), (13, .84)):
            tip = point(offset, level)
            if abs(offset) > 2:
                trunk.add_gnarled_branch([point(1, .64), point(offset*.55, level-.07), tip],
                                         [.115, .072, .025], sides=5)
            blossom(tip, 1.62, 1.2, .94, n_cards=9)
