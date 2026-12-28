"""Model a C9 Christmas light bulb in Blender and render the sprites the Lights scene uses.

Run with Blender's Python module (pip install bpy) or Blender itself:
    python christmas/blender/bulbs.py            # writes christmas/bulbs/<color>-on.png / -off.png
    blender -b -P christmas/blender/bulbs.py

Each bulb hangs tip-down from its socket. The top centre of every image is where the
socket clips onto the wire, so the page anchors the sprite there.
"""
import math
import os
import sys

import bpy
import bmesh
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.normpath(os.path.join(HERE, '..', 'bulbs'))

# Classic C9 multicolor set, as linear-ish RGB for the shaders.
COLORS = {
    'red': (1.0, 0.05, 0.03),
    'orange': (1.0, 0.28, 0.02),
    'gold': (1.0, 0.62, 0.05),
    'green': (0.03, 0.75, 0.12),
    'blue': (0.04, 0.22, 1.0),
}

RES_X, RES_Y = 120, 264          # sprite size in pixels
WIRE_Z = 1.75                    # z of the wire (top of the clip) = top edge of the image
ORTHO = 5.2                      # vertical span the camera covers, in model units (cm)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def revolve(name, profile, segments=48):
    """Spin a list of (radius, z) points around the Z axis into a closed, smooth mesh."""
    bm = bmesh.new()
    rings = []
    for r, z in profile:
        ring = []
        for s in range(segments):
            a = 2 * math.pi * s / segments
            ring.append(bm.verts.new((r * math.cos(a), r * math.sin(a), z)))
        rings.append(ring)
    for i in range(len(rings) - 1):
        for s in range(segments):
            t = (s + 1) % segments
            bm.faces.new((rings[i][s], rings[i][t], rings[i + 1][t], rings[i + 1][s]))
    # cap both ends
    for ring, flip in ((rings[0], False), (rings[-1], True)):
        f = bm.faces.new(list(reversed(ring)) if flip else ring)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def material(name, build):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(build(nt), out.inputs['Surface'])
    return m


def principled(nt, color, rough, transmission=0.0, coat=0.0):
    p = nt.nodes.new('ShaderNodeBsdfPrincipled')
    p.inputs['Base Color'].default_value = (*color, 1)
    p.inputs['Roughness'].default_value = rough
    p.inputs['Transmission Weight'].default_value = transmission
    p.inputs['IOR'].default_value = 1.5
    p.inputs['Coat Weight'].default_value = coat
    return p


def glass_lit(color):
    """Lit bulb: glowing coloured glass, hot and pale in the middle, deeper at the edges,
    with a clear glossy coat on top for reflections."""
    def build(nt):
        lw = nt.nodes.new('ShaderNodeLayerWeight')
        lw.inputs['Blend'].default_value = 0.45
        ramp = nt.nodes.new('ShaderNodeValToRGB')
        hot = [min(1.0, c + 0.06) for c in color]
        ramp.color_ramp.elements[0].color = (*hot, 1)
        ramp.color_ramp.elements[1].color = (*[c * 0.5 for c in color], 1)
        nt.links.new(lw.outputs['Facing'], ramp.inputs['Fac'])
        em = nt.nodes.new('ShaderNodeEmission')
        em.inputs['Strength'].default_value = 1.35
        nt.links.new(ramp.outputs['Color'], em.inputs['Color'])
        gloss = nt.nodes.new('ShaderNodeBsdfGlossy')
        gloss.inputs['Roughness'].default_value = 0.06
        fres = nt.nodes.new('ShaderNodeFresnel')
        fres.inputs['IOR'].default_value = 1.5
        mix = nt.nodes.new('ShaderNodeMixShader')
        nt.links.new(fres.outputs['Fac'], mix.inputs['Fac'])
        nt.links.new(em.outputs['Emission'], mix.inputs[1])
        nt.links.new(gloss.outputs['BSDF'], mix.inputs[2])
        return mix.outputs['Shader']
    return build


def glass_off(color):
    """Unlit bulb: tinted, slightly translucent glass, mostly reflections and a dim body."""
    def build(nt):
        p = principled(nt, [c * 0.5 for c in color], 0.12, transmission=0.0, coat=1.0)
        p.inputs['Coat Roughness'].default_value = 0.04
        p.inputs['Subsurface Weight'].default_value = 0.0
        em = nt.nodes.new('ShaderNodeEmission')
        em.inputs['Color'].default_value = (*color, 1)
        em.inputs['Strength'].default_value = 0.08
        add = nt.nodes.new('ShaderNodeAddShader')
        nt.links.new(p.outputs['BSDF'], add.inputs[0])
        nt.links.new(em.outputs['Emission'], add.inputs[1])
        return add.outputs['Shader']
    return build


def plastic(color, rough=0.45):
    return lambda nt: principled(nt, color, rough).outputs['BSDF']


def build_scene():
    reset()
    sc = bpy.context.scene

    # Glass: the C9 "strawberry" shape, tip down. z = 0 is where it enters the socket.
    glass_profile = [
        (0.001, 0.05), (0.56, 0.05), (0.60, -0.15), (0.70, -0.40), (0.86, -0.75),
        (0.98, -1.15), (1.00, -1.45), (0.95, -1.80), (0.82, -2.15), (0.62, -2.50),
        (0.40, -2.80), (0.20, -3.02), (0.07, -3.13), (0.001, -3.16),
    ]
    glass = revolve('Glass', glass_profile)
    sub = glass.modifiers.new('Smooth', 'SUBSURF')
    sub.levels = sub.render_levels = 2

    # Socket: tapered dark green plastic with grip ridges.
    socket_profile = [(0.001, -0.05), (0.66, -0.05), (0.70, 0.0)]
    z = 0.0
    for _ in range(5):           # five ridges
        socket_profile += [(0.70, z + 0.04), (0.75, z + 0.10), (0.75, z + 0.16), (0.70, z + 0.22)]
        z += 0.22
    socket_profile += [(0.62, 1.20), (0.50, 1.30), (0.001, 1.32)]
    socket = revolve('Socket', socket_profile, segments=40)

    # Clip that grips the wire (the page draws the wire itself, along its sag).
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 1.5))
    clip = bpy.context.active_object
    clip.scale = (0.62, 0.5, 0.36)
    bev = clip.modifiers.new('Round', 'BEVEL')
    bev.width = 0.12
    bev.segments = 4

    green_plastic = material('Plastic', plastic((0.012, 0.09, 0.03)))
    for ob in (socket, clip):
        ob.data.materials.append(green_plastic)
        if ob.type == 'MESH':
            for p in ob.data.polygons:
                p.use_smooth = True

    # Camera: orthographic, a little above the bulb so the socket shows its top edge.
    cam_data = bpy.data.cameras.new('Cam')
    cam_data.type = 'ORTHO'
    cam_data.ortho_scale = ORTHO
    cam = bpy.data.objects.new('Cam', cam_data)
    sc.collection.objects.link(cam)
    tilt = math.radians(8)
    centre_z = WIRE_Z - ORTHO / 2       # top of frame sits exactly on the wire
    cam.location = (0, -20 * math.cos(tilt), centre_z + 20 * math.sin(tilt))
    cam.rotation_euler = (math.radians(90) - tilt, 0, 0)
    sc.camera = cam

    # Lights: a soft key from the upper left for the shine, a cool rim from behind.
    def area(name, loc, energy, size, color=(1, 1, 1)):
        d = bpy.data.lights.new(name, 'AREA')
        d.energy, d.size, d.color = energy, size, color
        o = bpy.data.objects.new(name, d)
        o.location = loc
        sc.collection.objects.link(o)
        direction = Vector((0, 0, -1.2)) - Vector(loc)
        o.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()

    area('Key', (-4, -6, 4), 260, 3)
    area('Rim', (5, 5, 2), 160, 4, (0.7, 0.8, 1.0))
    area('Fill', (3, -6, -3), 40, 5, (0.6, 0.7, 1.0))

    # Dark night-blue world so reflections read as sky.
    world = bpy.data.worlds.new('Night')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.02, 0.03, 0.08, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 1.0
    sc.world = world

    # Render settings: transparent background, true colours (no filmic wash-out).
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = 96
    sc.cycles.use_denoising = True
    sc.render.film_transparent = True
    sc.render.resolution_x, sc.render.resolution_y = RES_X, RES_Y
    sc.render.resolution_percentage = 100
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGBA'
    sc.view_settings.view_transform = 'Standard'
    sc.view_settings.look = 'None'
    return glass


def main():
    os.makedirs(OUT, exist_ok=True)
    glass = build_scene()
    sc = bpy.context.scene
    for name, rgb in COLORS.items():
        for state, build in (('on', glass_lit), ('off', glass_off)):
            glass.data.materials.clear()
            glass.data.materials.append(material(f'{name}-{state}', build(rgb)))
            sc.render.filepath = os.path.join(OUT, f'{name}-{state}.png')
            bpy.ops.render.render(write_still=True)
            print('wrote', sc.render.filepath, file=sys.stderr)


if __name__ == '__main__':
    main()
