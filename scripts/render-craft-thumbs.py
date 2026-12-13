# Renders the ride picker's thumbnails (public/models/player/thumbs/*.png) from
# the craft models, transparent, in Blender's Workbench:
#   /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/render-craft-thumbs.py -- public/models/player public/models/player/thumbs skylark pelican biplane swift saucer roc unicorn dragon
import bpy, math, os, sys, mathutils
names = sys.argv[sys.argv.index('--') + 1:]
src, out = names[0], names[1]
for n in names[2:]:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.join(src, n + '.glb'))
    objs = [o for o in bpy.data.objects if o.type == 'MESH']
    # Show painted colour (per vertex) times the material colour named in the material.
    for o in objs:
        me = o.data
        fresh = not len(me.color_attributes)
        ca = me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT') if fresh else me.color_attributes[0]
        me.color_attributes.active_color = ca
        tint = {}
        for p in me.polygons:
            h = me.materials[p.material_index].name.split('.')[0].split('_')[-1]
            col = (int(h[0:2], 16) / 255, int(h[2:4], 16) / 255, int(h[4:6], 16) / 255) if len(h) == 6 else (1, 1, 1)
            col = tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in col)
            for li in p.loop_indices:
                tint[me.loops[li].vertex_index if ca.domain == 'POINT' else li] = col
        for i, col in tint.items():
            c = (1, 1, 1) if fresh else ca.data[i].color
            ca.data[i].color = (c[0] * col[0], c[1] * col[1], c[2] * col[2], 1)
    pts = [o.matrix_world @ mathutils.Vector(c) for o in objs for c in o.bound_box]
    lo = mathutils.Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = mathutils.Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    c = (lo + hi) / 2; r = (hi - lo).length / 2
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    bpy.context.collection.objects.link(cam)
    d = mathutils.Vector((1.0, 1.25, 0.6)).normalized() * r * 2.3
    cam.location = c + d
    cam.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
    sc = bpy.context.scene
    sc.camera = cam
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.display.shading.color_type = 'VERTEX'
    sc.display.shading.light = 'STUDIO'
    sc.display.shading.show_shadows = True
    sc.render.resolution_x = 240; sc.render.resolution_y = 180; sc.render.film_transparent = True; sc.render.image_settings.color_mode = 'RGBA'
    sc.render.filepath = os.path.join(out, n + '.png')
    bpy.ops.render.render(write_still=True)
