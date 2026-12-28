"""Model ice-crystal pieces in Blender and render the sprites the Snowflake scene is built from.

    pip install bpy && python christmas/blender/snowflake.py   (or: blender -b -P christmas/blender/snowflake.py)

Writes to christmas/flake/:
  rod.png    a hexagonal ice prism with a pointed tip, lying along x (flat end left, tip right).
             The page stretches its middle to any length, so arms and branches can grow.
  plate.png  the stepped hexagonal ice plate at the centre.
"""
import math
import os

import bpy  # first: it makes bmesh and mathutils importable
import bmesh
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, '..', 'flake'))


def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


def ice_material():
    """See-through ice: mostly clear, glossy where light glances off, and glowing brighter at
    facets that turn away from the camera, so every face of the crystal reads differently."""
    m = bpy.data.materials.new('Ice')
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    lw = nt.nodes.new('ShaderNodeLayerWeight')
    lw.inputs['Blend'].default_value = 0.4
    clear = nt.nodes.new('ShaderNodeBsdfTransparent')
    clear.inputs['Color'].default_value = (0.8, 0.92, 1.0, 1)
    gloss = nt.nodes.new('ShaderNodeBsdfGlossy')
    gloss.inputs['Roughness'].default_value = 0.04
    mix = nt.nodes.new('ShaderNodeMixShader')
    nt.links.new(lw.outputs['Fresnel'], mix.inputs['Fac'])
    nt.links.new(clear.outputs['BSDF'], mix.inputs[1])
    nt.links.new(gloss.outputs['BSDF'], mix.inputs[2])
    edge = nt.nodes.new('ShaderNodeMath')
    edge.operation = 'MULTIPLY_ADD'
    nt.links.new(lw.outputs['Facing'], edge.inputs[0])
    edge.inputs[1].default_value = 1.6
    edge.inputs[2].default_value = 0.12
    em = nt.nodes.new('ShaderNodeEmission')
    em.inputs['Color'].default_value = (0.62, 0.85, 1.0, 1)
    nt.links.new(edge.outputs['Value'], em.inputs['Strength'])
    add = nt.nodes.new('ShaderNodeAddShader')
    nt.links.new(mix.outputs['Shader'], add.inputs[0])
    nt.links.new(em.outputs['Emission'], add.inputs[1])
    nt.links.new(add.outputs['Shader'], out.inputs['Surface'])
    m.blend_method = 'BLEND' if hasattr(m, 'blend_method') else None
    return m


def stage(res_x, res_y, ortho, cam_loc, cam_rot):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    cd = bpy.data.cameras.new('Cam')
    cd.type = 'ORTHO'
    cd.ortho_scale = ortho
    cam = link(bpy.data.objects.new('Cam', cd))
    cam.location, cam.rotation_euler = cam_loc, cam_rot
    sc.camera = cam
    for name, loc, e, col in (('Key', (-3, -6, 5), 700, (1, 1, 1)),
                              ('Rim', (4, 5, 3), 900, (0.55, 0.75, 1.0)),
                              ('Under', (2, -4, -4), 200, (0.7, 0.8, 1.0))):
        d = bpy.data.lights.new(name, 'AREA')
        d.energy, d.size, d.color = e, 4, col
        o = link(bpy.data.objects.new(name, d))
        o.location = loc
        o.rotation_euler = (Vector((0, 0, 0)) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
    world = bpy.data.worlds.new('Night')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.03, 0.06, 0.16, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 1.2
    sc.world = world
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = 128
    sc.cycles.use_denoising = True
    sc.render.film_transparent = True
    sc.cycles.film_transparent_glass = True
    sc.render.resolution_x, sc.render.resolution_y = res_x, res_y
    sc.render.image_settings.color_mode = 'RGBA'
    sc.view_settings.view_transform = 'Standard'
    return sc


def flat(ob):
    for p in ob.data.polygons:
        p.use_smooth = False


def render_rod():
    """Hexagonal prism along +x: flat end at x=0, a six-sided point at x=8."""
    length, r, tip = 8.0, 0.3, 0.9
    sc = stage(512, 64, 8.2, (4.0, -20, 0), (math.radians(90), 0, 0))
    bm = bmesh.new()
    profile = [(0.0, 0.001), (0.0, r), (length - tip, r), (length, 0.001)]
    rings = []
    for x, rad in profile:
        ring = []
        for s in range(6):
            a = math.radians(15) + s * math.pi / 3     # turned so two facets face the camera
            ring.append(bm.verts.new((x, rad * math.cos(a), rad * math.sin(a))))
        rings.append(ring)
    for i in range(len(rings) - 1):
        for s in range(6):
            t = (s + 1) % 6
            bm.faces.new((rings[i][s], rings[i][t], rings[i + 1][t], rings[i + 1][s]))
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.002)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new('Rod')
    bm.to_mesh(me)
    rod = link(bpy.data.objects.new('Rod', me))
    flat(rod)
    bev = rod.modifiers.new('Bevel', 'BEVEL')
    bev.width, bev.segments = 0.03, 2
    rod.data.materials.append(ice_material())
    sc.render.filepath = os.path.join(OUT, 'rod.png')
    bpy.ops.render.render(write_still=True)


def render_plate():
    """Stepped hexagonal plate facing the camera, like the centre of a real snow crystal."""
    sc = stage(256, 256, 2.25, (0, -20, 0), (math.radians(90), 0, 0))
    ice = ice_material()
    for radius, depth in ((1.0, 0.16), (0.62, 0.26), (0.3, 0.36)):
        bpy.ops.mesh.primitive_cylinder_add(vertices=6, radius=radius, depth=depth,
                                            rotation=(math.radians(90), math.radians(30), 0))
        ob = bpy.context.active_object
        ob.rotation_euler.rotate_axis('X', math.radians(12))   # a slight tilt shows the steps
        flat(ob)
        bev = ob.modifiers.new('Bevel', 'BEVEL')
        bev.width, bev.segments = 0.035, 2
        ob.data.materials.append(ice)
    sc.render.filepath = os.path.join(OUT, 'plate.png')
    bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    render_rod()
    render_plate()
