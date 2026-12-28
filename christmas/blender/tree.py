"""Model a Christmas tree in Blender and render the layers the Tree scene animates.

    pip install bpy && python christmas/blender/tree.py      (or: blender -b -P christmas/blender/tree.py)

Writes to christmas/tree/:
  layer-0.png ... layer-N.png   one tier of branches each, bottom to top, cropped
  trunk.png, star.png           the trunk and a faceted gold star
  bauble-<color>.png            glass baubles
  tree.json                     where every piece, bauble and mini light sits in the full frame

Each tier is rendered on its own (the other tiers are hidden from the camera but still cast
shadows), so the page can widen and narrow each tier with the music and stack them back up.
"""
import json
import math
import os
import random

import bpy  # first: it makes bmesh and mathutils importable
import bmesh
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, '..', 'tree'))
RES_X, RES_Y = 800, 1000
ORTHO = 11.6            # vertical span of the frame, in model units
CENTRE_Z = 5.4
TILT = math.radians(9)  # camera looks a little down on the tree
TIERS = 8
SAMPLES = 64

rnd = random.Random(7)


# ---------------------------------------------------------------- helpers
def node_mat(name, build):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(build(nt), out.inputs['Surface'])
    return m


def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


def mesh_object(name, bm, smooth=True):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = smooth
    return link(bpy.data.objects.new(name, me))


def needles_material():
    """Dark fir green with lighter tips, and frost where the needles face up."""
    def build(nt):
        geo = nt.nodes.new('ShaderNodeNewGeometry')
        noise = nt.nodes.new('ShaderNodeTexNoise')
        noise.inputs['Scale'].default_value = 9.0
        noise.inputs['Detail'].default_value = 6.0
        greens = nt.nodes.new('ShaderNodeValToRGB')
        greens.color_ramp.elements[0].color = (0.002, 0.022, 0.008, 1)
        greens.color_ramp.elements[1].color = (0.012, 0.085, 0.03, 1)
        nt.links.new(noise.outputs['Fac'], greens.inputs['Fac'])
        # frost mask: upward-facing normals, broken up by noise
        sep = nt.nodes.new('ShaderNodeSeparateXYZ')
        nt.links.new(geo.outputs['Normal'], sep.inputs['Vector'])
        up = nt.nodes.new('ShaderNodeMapRange')
        up.inputs['From Min'].default_value = 0.7
        up.inputs['From Max'].default_value = 0.95
        nt.links.new(sep.outputs['Z'], up.inputs['Value'])
        speck = nt.nodes.new('ShaderNodeTexNoise')
        speck.inputs['Scale'].default_value = 22.0
        sp = nt.nodes.new('ShaderNodeMapRange')
        sp.inputs['From Min'].default_value = 0.45
        sp.inputs['From Max'].default_value = 0.65
        nt.links.new(speck.outputs['Fac'], sp.inputs['Value'])
        mul = nt.nodes.new('ShaderNodeMath')
        mul.operation = 'MULTIPLY'
        nt.links.new(up.outputs['Result'], mul.inputs[0])
        nt.links.new(sp.outputs['Result'], mul.inputs[1])
        mix = nt.nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        nt.links.new(mul.outputs['Value'], mix.inputs['Factor'])
        nt.links.new(greens.outputs['Color'], mix.inputs['A'])
        mix.inputs['B'].default_value = (0.75, 0.82, 0.92, 1)
        p = nt.nodes.new('ShaderNodeBsdfPrincipled')
        nt.links.new(mix.outputs['Result'], p.inputs['Base Color'])
        p.inputs['Roughness'].default_value = 0.65
        p.inputs['Sheen Weight'].default_value = 0.3
        bump = nt.nodes.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value = 0.6
        nt.links.new(noise.outputs['Fac'], bump.inputs['Height'])
        nt.links.new(bump.outputs['Normal'], p.inputs['Normal'])
        return p.outputs['BSDF']
    return node_mat('Needles', build)


def principled_mat(name, color, metallic=0.0, rough=0.5, emit=None, strength=0.0):
    def build(nt):
        p = nt.nodes.new('ShaderNodeBsdfPrincipled')
        p.inputs['Base Color'].default_value = (*color, 1)
        p.inputs['Metallic'].default_value = metallic
        p.inputs['Roughness'].default_value = rough
        if emit:
            p.inputs['Emission Color'].default_value = (*emit, 1)
            p.inputs['Emission Strength'].default_value = strength
        return p.outputs['BSDF']
    return node_mat(name, build)


# ---------------------------------------------------------------- tree
def tier_shape(k):
    zb = 1.0 + k * 1.05
    h = 2.15 - k * 0.08
    r0 = 3.7 * (1 - k / (TIERS + 0.6))
    return zb, h, r0


def surface_point(zb, h, r0, t, th):
    r = r0 * (1 - t) ** 0.95 + 0.02
    return Vector((r * math.cos(th), r * math.sin(th), zb + t * h))


def make_tier(k, mat):
    zb, h, r0 = tier_shape(k)
    bm = bmesh.new()
    seg, rings = 84, 12
    verts = []
    for m in range(rings + 1):
        t = m / rings
        row = []
        for s in range(seg):
            th = 2 * math.pi * s / seg
            wave = 0.5 + 0.5 * math.sin(th * 14)
            p = surface_point(zb, h, r0, t, th)
            p.x *= 1 + 0.07 * (wave - 0.5) * (1 - t) ** 3
            p.y *= 1 + 0.07 * (wave - 0.5) * (1 - t) ** 3
            p.z -= 0.18 * wave * (1 - t) ** 4    # drooping scalloped hem
            row.append(bm.verts.new(p))
        verts.append(row)
    for m in range(rings):
        for s in range(seg):
            n = (s + 1) % seg
            bm.faces.new((verts[m][s], verts[m][n], verts[m + 1][n], verts[m + 1][s]))
    apex = bm.verts.new((0, 0, zb + h + 0.05))
    for s in range(seg):
        bm.faces.new((verts[rings][s], verts[rings][(s + 1) % seg], apex))

    # Needle tufts: small spiky cones pointing out and down all over the surface.
    tufts = int(330 * r0 ** 1.35) + 160
    size = 0.55 + 0.45 * r0 / 3.7
    for _ in range(tufts):
        t = 1 - math.sqrt(rnd.random()) * 0.98
        th = rnd.random() * 2 * math.pi
        p = surface_point(zb, h, r0, t, th)
        out = Vector((math.cos(th), math.sin(th), 0))
        d = (out + Vector((rnd.uniform(-0.25, 0.25), rnd.uniform(-0.25, 0.25), -0.45 + rnd.uniform(-0.2, 0.25)))).normalized()
        length = (0.28 + 0.3 * rnd.random()) * size
        mtx = Matrix.Translation(p + d * length * 0.45) @ d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
        bmesh.ops.create_cone(bm, cap_ends=False, cap_tris=False, segments=5,
                              radius1=0.075 * size, radius2=0.0, depth=length, matrix=mtx)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = mesh_object(f'Tier{k}', bm)
    ob.data.materials.append(mat)
    return ob


def make_trunk():
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=24, radius1=0.42, radius2=0.3,
                          depth=2.2, matrix=Matrix.Translation((0, 0, 1.1)))
    ob = mesh_object('Trunk', bm)
    ob.data.materials.append(principled_mat('Bark', (0.07, 0.035, 0.018), rough=0.85))
    return ob


def make_star(z):
    """A faceted five-point star: a ring of points with a peak in front and behind."""
    bm = bmesh.new()
    ring = []
    for i in range(10):
        a = math.pi / 2 + i * math.pi / 5
        r = 0.72 if i % 2 == 0 else 0.3
        ring.append(bm.verts.new((r * math.cos(a), 0, r * math.sin(a))))
    front = bm.verts.new((0, -0.24, 0))
    back = bm.verts.new((0, 0.24, 0))
    for i in range(10):
        a, b = ring[i], ring[(i + 1) % 10]
        bm.faces.new((a, b, front))
        bm.faces.new((b, a, back))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ob = mesh_object('Star', bm, smooth=False)
    ob.location = (0, 0, z)
    ob.rotation_euler = (0, 0, math.radians(-12))   # turn it a little so the facets catch light
    ob.data.materials.append(principled_mat('Gold', (1.0, 0.62, 0.1), metallic=1.0, rough=0.14,
                                            emit=(1.0, 0.66, 0.15), strength=0.6))
    return ob


# ---------------------------------------------------------------- scene
def setup_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    cam_data = bpy.data.cameras.new('Cam')
    cam_data.type = 'ORTHO'
    cam_data.ortho_scale = ORTHO
    cam = link(bpy.data.objects.new('Cam', cam_data))
    cam.location = (0, -40 * math.cos(TILT), CENTRE_Z + 40 * math.sin(TILT))
    cam.rotation_euler = (math.radians(90) - TILT, 0, 0)
    sc.camera = cam

    def area(name, loc, energy, size, color, target=(0, 0, 4)):
        d = bpy.data.lights.new(name, 'AREA')
        d.energy, d.size, d.color = energy, size, color
        o = link(bpy.data.objects.new(name, d))
        o.location = loc
        o.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()

    area('Moon', (-9, -10, 14), 2600, 6, (0.75, 0.85, 1.0))       # cool moonlight from upper left
    area('Warm', (6, -12, 3), 900, 10, (1.0, 0.75, 0.45))         # warm glow, as from the lights
    area('Rim', (6, 10, 10), 2000, 6, (0.6, 0.75, 1.0))            # back rim to lift the edges

    world = bpy.data.worlds.new('Night')
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    bg.inputs['Color'].default_value = (0.02, 0.035, 0.09, 1)
    bg.inputs['Strength'].default_value = 0.8
    sc.world = world

    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = SAMPLES
    sc.cycles.use_denoising = True
    sc.render.film_transparent = True
    sc.render.resolution_x, sc.render.resolution_y = RES_X, RES_Y
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGBA'
    sc.view_settings.view_transform = 'Standard'
    return sc, cam


def project(sc, cam, p):
    v = world_to_camera_view(sc, cam, Vector(p))
    return v.x * RES_X, (1 - v.y) * RES_Y


def crop_rect(sc, cam, ob, pad=6):
    pts = [project(sc, cam, ob.matrix_world @ v.co) for v in ob.data.vertices]
    x0 = max(0, int(min(p[0] for p in pts)) - pad)
    x1 = min(RES_X, int(max(p[0] for p in pts)) + pad)
    y0 = max(0, int(min(p[1] for p in pts)) - pad)
    y1 = min(RES_Y, int(max(p[1] for p in pts)) + pad)
    return x0, y0, x1 - x0, y1 - y0


def render_alone(sc, target, others, rect, path):
    for o in others:
        o.visible_camera = o is target      # hidden ones still cast shadows
    x, y, w, h = rect
    r = sc.render
    r.use_border = True
    r.use_crop_to_border = True
    r.border_min_x, r.border_max_x = x / RES_X, (x + w) / RES_X
    r.border_min_y, r.border_max_y = 1 - (y + h) / RES_Y, 1 - y / RES_Y
    r.filepath = path
    bpy.ops.render.render(write_still=True)


def scatter(sc, cam, count, min_dist, t_range, spread, seed):
    """Points on the front of the tree (facing the camera), spaced apart, in frame pixels."""
    rr = random.Random(seed)
    pts, tries = [], 0
    while len(pts) < count and tries < 20000:
        tries += 1
        k = rr.choices(range(TIERS), weights=[tier_shape(i)[2] ** 1.5 for i in range(TIERS)])[0]
        zb, h, r0 = tier_shape(k)
        t = rr.uniform(*t_range)
        th = -math.pi / 2 + rr.uniform(-spread, spread)
        p = surface_point(zb, h, r0, t, th)
        p += Vector((math.cos(th), math.sin(th), 0)) * 0.12
        if any((p - q[0]).length < min_dist for q in pts):
            continue
        pts.append((p, k))
    out = []
    for p, k in pts:
        x, y = project(sc, cam, p)
        out.append({'x': round(x, 1), 'y': round(y, 1), 'tier': k})
    return out


def render_baubles(colors):
    """Mirror-glass baubles with a silver cap, on their own little stage."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    cam_data = bpy.data.cameras.new('Cam')
    cam_data.type = 'ORTHO'
    cam_data.ortho_scale = 2.9
    cam = link(bpy.data.objects.new('Cam', cam_data))
    cam.location = (0, -20, 0.25)
    cam.rotation_euler = (math.radians(90), 0, 0)
    sc.camera = cam

    bpy.ops.mesh.primitive_uv_sphere_add(radius=1.0, segments=64, ring_count=32)
    ball = bpy.context.active_object
    bpy.ops.object.shade_smooth()
    bpy.ops.mesh.primitive_cylinder_add(radius=0.26, depth=0.3, location=(0, 0, 1.05))
    cap = bpy.context.active_object
    bpy.ops.mesh.primitive_torus_add(major_radius=0.14, minor_radius=0.035, location=(0, 0, 1.3),
                                     rotation=(math.radians(90), 0, 0))
    loop = bpy.context.active_object
    silver = principled_mat('Silver', (0.8, 0.8, 0.82), metallic=1.0, rough=0.25)
    cap.data.materials.append(silver)
    loop.data.materials.append(silver)

    # Reflections: a gradient world (dark sky above, warm glow low) plus soft lights.
    world = bpy.data.worlds.new('W')
    world.use_nodes = True
    nt = world.node_tree
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = (0.25, 0.12, 0.05, 1)
    ramp.color_ramp.elements[1].color = (0.03, 0.05, 0.14, 1)
    mid = ramp.color_ramp.elements.new(0.5)
    mid.color = (0.5, 0.42, 0.35, 1)
    nt.links.new(tc.outputs['Generated'], sep.inputs['Vector'])
    nt.links.new(sep.outputs['Z'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], nt.nodes['Background'].inputs['Color'])
    nt.nodes['Background'].inputs['Strength'].default_value = 1.0
    sc.world = world
    for name, loc, e, col in (('Key', (-4, -6, 5), 900, (1, 0.95, 0.9)), ('Rim', (5, 4, 2), 500, (0.6, 0.7, 1))):
        d = bpy.data.lights.new(name, 'AREA')
        d.energy, d.size, d.color = e, 2.5, col
        o = link(bpy.data.objects.new(name, d))
        o.location = loc
        o.rotation_euler = (Vector((0, 0, 0)) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()

    sc.render.engine = 'CYCLES'
    sc.cycles.samples = 96
    sc.cycles.use_denoising = True
    sc.render.film_transparent = True
    sc.render.resolution_x, sc.render.resolution_y = 128, 128
    sc.render.image_settings.color_mode = 'RGBA'
    sc.view_settings.view_transform = 'Standard'
    for name, rgb in colors.items():
        ball.data.materials.clear()
        ball.data.materials.append(principled_mat(name, rgb, metallic=0.9, rough=0.1))
        sc.render.filepath = os.path.join(OUT, f'bauble-{name}.png')
        bpy.ops.render.render(write_still=True)


def main():
    os.makedirs(OUT, exist_ok=True)
    sc, cam = setup_scene()
    needles = needles_material()
    tiers = [make_tier(k, needles) for k in range(TIERS)]
    trunk = make_trunk()
    top = tier_shape(TIERS - 1)
    star = make_star(top[0] + top[1] + 0.55)
    every = tiers + [trunk, star]
    bpy.context.view_layer.update()

    info = {'frame': [RES_X, RES_Y], 'layers': []}
    axis_x, base_y = project(sc, cam, (0, 0, 0))
    info['axisX'], info['baseY'] = round(axis_x, 1), round(base_y, 1)

    rect = crop_rect(sc, cam, trunk)
    render_alone(sc, trunk, every, rect, os.path.join(OUT, 'trunk.png'))
    info['trunk'] = dict(zip('xywh', rect))
    for k, ob in enumerate(tiers):
        rect = crop_rect(sc, cam, ob)
        render_alone(sc, ob, every, rect, os.path.join(OUT, f'layer-{k}.png'))
        info['layers'].append(dict(zip('xywh', rect)))
    rect = crop_rect(sc, cam, star, pad=14)
    star.visible_shadow = False
    render_alone(sc, star, every, rect, os.path.join(OUT, 'star.png'))
    info['star'] = dict(zip('xywh', rect))

    info['baubles'] = scatter(sc, cam, 22, 1.05, (0.12, 0.7), math.radians(62), 3)
    info['lights'] = scatter(sc, cam, 70, 0.5, (0.05, 0.85), math.radians(72), 11)

    colors = {'red': (0.6, 0.02, 0.03), 'gold': (0.8, 0.5, 0.08), 'blue': (0.04, 0.14, 0.6),
              'silver': (0.7, 0.72, 0.78), 'green': (0.03, 0.35, 0.1)}
    info['baubleColors'] = list(colors)
    with open(os.path.join(OUT, 'tree.json'), 'w') as f:
        json.dump(info, f, indent=1)
    render_baubles(colors)


if __name__ == '__main__':
    main()
