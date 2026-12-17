# Builds the flyable craft (public/models/player/*.glb) in Blender, from code:
# original low-poly designs, real size in metres, nose toward +Y in Blender
# (-Z in glTF / three.js), up +Z (+Y), right +X.
# Material names carry what the viewer needs: <kind>_<rrggbb>, kind one of
#   c      plain colour          glass  glazing (glossy)
#   spinp  spins about the nose axis (propellers)
#   spinu  spins about the vertical axis (the saucer's light ring)
#   flapL / flapR  flaps about the fore-aft axis at the body (wings)
#   glow   lit from inside (lights)
#   tail   sways side to side behind its front (tails)
#   rotor<X>  spins about the vertical through its own centre (one material per rotor: A, B, ...)
#   trotor spins about the side axis through its centre (a tail rotor)
# Painted parts also carry a per-vertex colour ("Col"), multiplied by the material's.
# The viewer spins or flaps each kind about the centre / root of its parts.
#   /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/build-player-craft.py [-- name ...]
import bpy, bmesh, math, os, sys, mathutils

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'models', 'player')
os.makedirs(OUT, exist_ok=True)

MATS = {}
def mat(name):
    if name not in MATS:
        m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
        h = name.split('_')[-1]
        if len(h) == 6:
            m.diffuse_color = (int(h[0:2], 16) / 255, int(h[2:4], 16) / 255, int(h[4:6], 16) / 255, 1)
        MATS[name] = m
    return MATS[name]

def obj_from(bm, name, material, smooth):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = smooth
    me.materials.append(mat(material))
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    return o

def loft(name, sections, material, ring=18, smooth=True, cap=True):
    """sections: (y, rx, rz, zc[, xc]) ellipses across Y, front to back."""
    bm = bmesh.new()
    rings = []
    for s in sections:
        y, rx, rz, zc = s[:4]
        xc = s[4] if len(s) > 4 else 0.0
        rings.append([bm.verts.new((xc + rx * math.cos(2 * math.pi * k / ring), y, zc + rz * math.sin(2 * math.pi * k / ring))) for k in range(ring)])
    for a, b in zip(rings, rings[1:]):
        for k in range(ring):
            bm.faces.new((a[k], a[(k + 1) % ring], b[(k + 1) % ring], b[k]))
    if cap:
        for r, rev in ((rings[0], True), (rings[-1], False)):
            c = sum((v.co for v in r), r[0].co * 0) / ring
            cv = bm.verts.new(c)
            for k in range(ring):
                f = (r[k], r[(k + 1) % ring], cv)
                bm.faces.new(f[::-1] if rev else f)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return obj_from(bm, name, material, smooth)

def lathe(name, profile, material, ring=32, smooth=True, at=(0, 0, 0)):
    """profile: (z, r) from bottom to top; a solid of revolution about the vertical axis."""
    bm = bmesh.new()
    rings = []
    for z, r in profile:
        if r < 1e-4:
            rings.append([bm.verts.new((at[0], at[1], at[2] + z))])
        else:
            rings.append([bm.verts.new((at[0] + r * math.cos(2 * math.pi * k / ring), at[1] + r * math.sin(2 * math.pi * k / ring), at[2] + z)) for k in range(ring)])
    for a, b in zip(rings, rings[1:]):
        if len(a) == 1 and len(b) == 1:
            continue
        if len(a) == 1:
            for k in range(ring): bm.faces.new((a[0], b[k], b[(k + 1) % ring]))
        elif len(b) == 1:
            for k in range(ring): bm.faces.new((a[k], a[(k + 1) % ring], b[0]))
        else:
            for k in range(ring): bm.faces.new((a[k], a[(k + 1) % ring], b[(k + 1) % ring], b[k]))
    for r, rev in ((rings[0], True), (rings[-1], False)):
        if len(r) > 1:
            bm.faces.new(r[::-1] if rev else r)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return obj_from(bm, name, material, smooth)

FOIL = [(0, 0), (0.03, 0.45), (0.12, 0.8), (0.3, 1.0), (0.6, 0.75), (1.0, 0.0), (0.6, -0.3), (0.3, -0.45), (0.1, -0.4), (0.02, -0.25)]

def panel(name, material, sections, vertical=False, sign=1, smooth=False):
    """A wing, tail or fin through several stations, each (s, leading-edge y, chord, z, thickness ratio):
    s across (x for wings, mirrored by sign; up for fins)."""
    bm = bmesh.new()
    rings = []
    for (s, le, chord, z, t) in sections:
        ring = []
        for (u, v) in FOIL:
            y = le - u * chord
            if vertical:
                ring.append(bm.verts.new((v * t * chord * 0.5, y, z + s)))
            else:
                ring.append(bm.verts.new((sign * s, y, z + v * t * chord * 0.5)))
        rings.append(ring)
    n = len(FOIL)
    for a, b in zip(rings, rings[1:]):
        for k in range(n):
            bm.faces.new((a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]))
    bm.faces.new(rings[0][::-1]); bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return obj_from(bm, name, material, smooth)

def wings(material, y_le, root_chord, tip_chord, half_span, sweep, dihedral, z, x0=0.0, t=0.12, tip_t=None, left=None):
    """Both wings (left may take another material: flapping ones are one per side)."""
    dy = half_span * math.tan(math.radians(sweep))
    dz = half_span * math.tan(math.radians(dihedral))
    secs = [(x0, y_le, root_chord, z, t), (x0 + half_span, y_le - dy, tip_chord, z + dz, tip_t or t)]
    return [panel('wing', material, secs, sign=1), panel('wing', left or material, secs, sign=-1)]

def fin(material, y_le, root_chord, tip_chord, height, sweep, z, t=0.1):
    dy = height * math.tan(math.radians(sweep))
    return [panel('fin', material, [(0, y_le, root_chord, z, t), (height, y_le - dy, tip_chord, z, t)], vertical=True)]

def box(material, size, at, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=at, rotation=rot)
    o = bpy.context.active_object
    o.scale = size
    o.data.materials.append(mat(material))
    return o

def rod(material, p0, p1, r, verts=8):
    a, b = mathutils.Vector(p0), mathutils.Vector(p1)
    d = b - a
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=d.length, location=(a + b) / 2, rotation=d.to_track_quat('Z', 'Y').to_euler())
    o = bpy.context.active_object
    o.data.materials.append(mat(material))
    return o

def cone(material, base, tip, r, verts=10):
    a, b = mathutils.Vector(base), mathutils.Vector(tip)
    d = b - a
    bpy.ops.mesh.primitive_cone_add(vertices=verts, radius1=r, radius2=0, depth=d.length, location=(a + b) / 2, rotation=d.to_track_quat('Z', 'Y').to_euler())
    o = bpy.context.active_object
    o.data.materials.append(mat(material))
    return o

def ball(material, at, r, scale=(1, 1, 1), seg=16):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg, ring_count=max(6, seg // 2), radius=r, location=at)
    o = bpy.context.active_object
    o.scale = scale
    for p in o.data.polygons: p.use_smooth = True
    o.data.materials.append(mat(material))
    return o

def wheel(material, at, r, w):
    bpy.ops.mesh.primitive_cylinder_add(vertices=16, radius=r, depth=w, location=at, rotation=(0, math.pi / 2, 0))
    o = bpy.context.active_object
    o.data.materials.append(mat(material))
    return o

def prop(y, z, r, blades, blade='spinp_2a2a2a', spinner='c_d23a2a', x=0.0):
    out = [loft('spinner', [(y + 0.35 * r, 0.02, 0.02, z, x), (y + 0.1 * r, 0.16 * r, 0.16 * r, z, x), (y - 0.05 * r, 0.2 * r, 0.2 * r, z, x)], spinner, ring=14)]
    for k in range(blades):
        a = math.pi * 2 * k / blades + 0.3
        out.append(box(blade, (0.11 * r, 0.03, r), (x + math.sin(a) * r * 0.5, y, z + math.cos(a) * r * 0.5), (0.25, a, 0)))
    return out

def eyes(y, z, half, r=0.07, x0=0.0, white='c_ffffff', pupil='c_141414'):
    out = []
    for s in (1, -1):
        out.append(ball(white, (x0 + s * half, y, z), r, seg=12))
        out.append(ball(pupil, (x0 + s * (half + r * 0.45), y + r * 0.35, z + r * 0.1), r * 0.55, seg=10))
    return out

# ---------------------------------------------------------------- planes

def skylark():
    """Small high-wing four-seater: white over blue, red trim."""
    W, B, R, D = 'c_f4f3ee', 'c_2456a6', 'c_d23a2a', 'c_222428'
    secs = [(4.05, 0.42, 0.45, 0.05), (3.6, 0.6, 0.66, 0.08), (2.6, 0.66, 0.78, 0.16), (1.2, 0.66, 0.8, 0.16), (-0.4, 0.5, 0.62, 0.22), (-2.4, 0.26, 0.36, 0.33), (-3.9, 0.1, 0.2, 0.42)]
    p = [loft('fuselage', secs, W, ring=20)]
    p.append(loft('belly', [(y, rx * 1.01, rz * 0.62, zc - rz * 0.4) for (y, rx, rz, zc) in secs[:6]], B, ring=20))
    p.append(loft('screen', [(2.75, 0.46, 0.2, 0.62), (2.15, 0.62, 0.36, 0.72), (1.55, 0.6, 0.3, 0.78)], 'glass_33475e', ring=14))
    for s in (1, -1):
        p.append(box('glass_33475e', (0.05, 1.3, 0.38), (s * 0.63, 1.1, 0.52)))
    p += wings(W, 2.0, 1.55, 1.25, 5.5, 0, 1.5, 1.02, x0=0.3, t=0.13)
    for s in (1, -1):
        p.append(box(R, (0.5, 1.28, 0.2), (s * 5.65, 1.35, 1.17)))
        p.append(rod(W, (s * 0.55, 1.2, -0.25), (s * 2.6, 1.2, 1.0), 0.05))
        p.append(rod(D, (s * 0.5, 1.3, -0.4), (s * 1.25, 1.3, -1.05), 0.05))
        p.append(wheel(D, (s * 1.3, 1.3, -1.2), 0.3, 0.18))
        p.append(loft('spat', [(1.8, 0.05, 0.05, -1.15, s * 1.3), (1.6, 0.14, 0.3, -1.12, s * 1.3), (1.0, 0.13, 0.28, -1.12, s * 1.3), (0.7, 0.04, 0.08, -1.05, s * 1.3)], R, ring=12))
    p.append(rod(D, (0, 3.3, -0.4), (0, 3.4, -1.05), 0.05))
    p.append(wheel(D, (0, 3.4, -1.18), 0.24, 0.14))
    p += prop(4.15, 0.05, 1.0, 2)
    p += wings(W, -2.85, 1.05, 0.7, 1.75, 6, 0, 0.42, t=0.1)
    p += fin(R, -2.4, 1.6, 0.8, 1.55, 35, 0.5)
    return p

def pelican():
    """Floatplane: yellow, blue belly, white floats."""
    Y, B, W, D = 'c_f2c230', 'c_1d3f73', 'c_f6f6f2', 'c_2b2d31'
    secs = [(4.3, 0.4, 0.44, 0.05), (3.8, 0.62, 0.7, 0.1), (2.6, 0.7, 0.85, 0.18), (1.0, 0.7, 0.85, 0.18), (-0.6, 0.52, 0.64, 0.25), (-2.7, 0.26, 0.36, 0.38), (-4.3, 0.1, 0.2, 0.48)]
    p = [loft('fuselage', secs, Y, ring=20)]
    p.append(loft('belly', [(y, rx * 1.01, rz * 0.6, zc - rz * 0.42) for (y, rx, rz, zc) in secs[:6]], B, ring=20))
    p.append(loft('screen', [(2.9, 0.48, 0.2, 0.66), (2.25, 0.66, 0.38, 0.78), (1.6, 0.64, 0.3, 0.84)], 'glass_33475e', ring=14))
    for s in (1, -1):
        p.append(box('glass_33475e', (0.05, 1.5, 0.4), (s * 0.68, 1.0, 0.56)))
    p += wings(Y, 2.1, 1.7, 1.3, 6.2, 0, 1.0, 1.1, x0=0.3, t=0.13)
    for s in (1, -1):
        p.append(box(B, (0.5, 1.32, 0.2), (s * 6.35, 1.45, 1.22)))
        p.append(rod(D, (s * 0.6, 1.2, -0.3), (s * 2.8, 1.2, 1.05), 0.05))
        x = s * 1.45
        fl = [(3.6, 0.04, 0.04, -1.75, x), (3.3, 0.22, 0.2, -1.72, x), (2.6, 0.34, 0.3, -1.78, x), (0.5, 0.34, 0.32, -1.82, x), (-1.2, 0.26, 0.24, -1.78, x), (-2.2, 0.06, 0.08, -1.7, x)]
        p.append(loft('float', fl, W, ring=14))
        p.append(loft('floatstripe', [(y, rx * 1.03, rz * 0.25, zc + rz * 0.35, xc) for (y, rx, rz, zc, xc) in fl[1:5]], 'c_d23a2a', ring=14))
        p.append(rod(D, (s * 0.45, 2.4, -0.45), (x, 2.4, -1.55), 0.06))
        p.append(rod(D, (s * 0.45, 0.4, -0.45), (x, 0.4, -1.55), 0.06))
    p += prop(4.4, 0.05, 1.1, 3)
    p += wings(Y, -3.1, 1.1, 0.75, 1.9, 6, 0, 0.48, t=0.1)
    p += fin(B, -2.6, 1.7, 0.85, 1.7, 35, 0.58)
    return p

def biplane():
    """Open-cockpit biplane: red, cream wings, wooden prop."""
    R, C, D, Wd = 'c_c8282d', 'c_efe4c8', 'c_26221e', 'c_8a5a2b'
    secs = [(3.0, 0.55, 0.55, 0.1), (2.7, 0.62, 0.66, 0.12), (1.5, 0.6, 0.7, 0.15), (0.0, 0.5, 0.6, 0.2), (-1.6, 0.3, 0.38, 0.3), (-3.0, 0.1, 0.16, 0.38)]
    p = [loft('fuselage', secs, R, ring=18)]
    p.append(loft('cowl', [(3.15, 0.5, 0.5, 0.1), (3.0, 0.62, 0.62, 0.1), (2.75, 0.64, 0.64, 0.11)], D, ring=18))
    p.append(loft('cockpit', [(0.75, 0.34, 0.18, 0.72), (0.4, 0.36, 0.2, 0.74), (0.0, 0.3, 0.16, 0.72)], D, ring=14))
    p.append(loft('screen', [(1.05, 0.25, 0.05, 0.78), (0.9, 0.26, 0.14, 0.86)], 'glass_8fb3c9', ring=10))
    p += wings(C, 2.0, 1.4, 1.4, 4.2, 4, 2, 1.55, t=0.1)
    p += wings(C, 1.6, 1.35, 1.35, 4.0, 4, 3, -0.35, x0=0.45, t=0.1)
    for s in (1, -1):
        for y in (1.9, 0.75):
            p.append(rod(D, (s * 2.9, y, -0.2), (s * 3.0, y - 0.2, 1.68), 0.045))
        p.append(rod(D, (s * 0.4, 1.5, 0.6), (s * 0.5, 1.3, 1.5), 0.04))
        p.append(rod(D, (s * 0.35, 1.8, -0.4), (s * 0.9, 1.9, -1.0), 0.05))
        p.append(wheel(D, (s * 0.95, 1.9, -1.05), 0.36, 0.14))
        p.append(box(R, (0.3, 1.38, 0.13), (s * 4.25, 1.3, 1.72)))
    p.append(rod(D, (-0.95, 1.9, -1.05), (0.95, 1.9, -1.05), 0.04))
    p += prop(3.2, 0.1, 1.15, 2, blade='spinp_8a5a2b', spinner=D)
    p += wings(C, -2.0, 0.95, 0.7, 1.6, 8, 0, 0.38, t=0.09)
    p += fin(R, -1.9, 1.2, 0.7, 1.25, 30, 0.42)
    return p

def swift():
    """Small sporty jet: white, blue spine, red tips, bubble canopy."""
    W, B, R, D, M = 'c_f2f3f5', 'c_2a4f9e', 'c_d43a30', 'c_1c1e22', 'c_8d939b'
    secs = [(6.0, 0.03, 0.03, 0.0), (5.6, 0.25, 0.25, 0.02), (4.4, 0.55, 0.55, 0.08), (2.8, 0.72, 0.72, 0.14), (0.5, 0.82, 0.7, 0.12), (-2.5, 0.78, 0.65, 0.12), (-4.6, 0.55, 0.52, 0.15), (-5.4, 0.48, 0.48, 0.15)]
    p = [loft('fuselage', secs, W, ring=22)]
    p.append(loft('spine', [(y, rx * 0.55, rz * 0.5, zc + rz * 0.62) for (y, rx, rz, zc) in secs[2:7]], B, ring=18))
    p.append(loft('canopy', [(3.9, 0.1, 0.05, 0.52), (3.3, 0.42, 0.42, 0.6), (2.2, 0.46, 0.46, 0.68), (1.2, 0.36, 0.34, 0.66), (0.6, 0.12, 0.1, 0.6)], 'glass_2c3e57', ring=16))
    for s in (1, -1):
        p.append(loft('intake', [(1.8, 0.28, 0.34, -0.05, s * 0.78), (1.5, 0.34, 0.38, -0.05, s * 0.76), (-0.6, 0.3, 0.34, 0.0, s * 0.6)], M, ring=12))
        p.append(loft('inlet', [(1.81, 0.22, 0.28, -0.05, s * 0.78), (1.79, 0.22, 0.28, -0.05, s * 0.78)], D, ring=12))
    p += wings(W, 0.8, 3.2, 0.9, 4.0, 32, -2, -0.15, x0=0.6, t=0.07)
    for s in (1, -1):
        p.append(box(R, (0.35, 0.9, 0.1), (s * 4.55, -2.0, -0.3)))
    p += wings(W, -3.6, 1.6, 0.6, 2.0, 35, 0, 0.15, x0=0.3, t=0.07)
    p += fin(B, -2.4, 2.4, 0.8, 2.1, 45, 0.6, t=0.08)
    p.append(loft('nozzle', [(-5.35, 0.46, 0.46, 0.15), (-5.8, 0.4, 0.4, 0.15)], M, ring=18, cap=False))
    p.append(loft('nozzlein', [(-5.75, 0.34, 0.34, 0.15), (-5.4, 0.3, 0.3, 0.15)], 'glow_ff8a3d', ring=18))
    return p

# ---------------------------------------------------------------- fantasy

def saucer():
    """A flying saucer: silver hull, glass dome with a little pilot, a spinning ring of lights."""
    S, G = 'c_c9ced6', 'c_8b929c'
    p = [lathe('hull', [(-0.75, 0.0), (-0.72, 1.4), (-0.5, 2.6), (-0.2, 4.2), (0.0, 4.6), (0.15, 4.3), (0.45, 3.0), (0.62, 2.0), (0.66, 0.0)], S)]
    p.append(lathe('rim', [(-0.08, 4.55), (0.0, 4.68), (0.08, 4.55)], G))
    p.append(lathe('belly', [(-0.82, 0.0), (-0.8, 1.2), (-0.72, 1.45)], 'glow_7fffd4'))
    p.append(lathe('dome', [(0.6, 1.95), (1.1, 1.75), (1.6, 1.25), (1.9, 0.6), (1.98, 0.0)], 'glass_9fd6e8', ring=28))
    p.append(ball('c_6fd34f', (0, 0, 1.05), 0.5, scale=(1, 0.9, 1.05)))
    p += eyes(0.42, 1.15, 0.2, r=0.13)
    for s in (1, -1):
        p.append(cone('c_6fd34f', (s * 0.25, 0, 1.45), (s * 0.45, 0, 1.85), 0.04))
        p.append(ball('c_ffd23f', (s * 0.45, 0, 1.88), 0.07, seg=10))
    for k in range(12):
        a = 2 * math.pi * k / 12
        col = ['ff5a5a', 'ffd23f', '5ad1ff'][k % 3]
        p.append(ball('spinu_' + col, (math.cos(a) * 4.0, math.sin(a) * 4.0, -0.32), 0.22, seg=10))
    return p

def roc():
    """A giant friendly eagle: brown, white head, golden beak, flapping wings."""
    Br, Dk, Wh, Gd = 'c_6e4a2a', 'c_3e2916', 'c_f3efe6', 'c_f0b429'
    p = [loft('body', [(1.6, 0.35, 0.4, 0.2), (1.1, 0.7, 0.75, 0.1), (0.0, 0.85, 0.85, 0.0), (-1.2, 0.65, 0.6, 0.05), (-2.2, 0.3, 0.3, 0.12)], Br, ring=18)]
    p.append(loft('chest', [(1.3, 0.45, 0.45, -0.1), (0.5, 0.7, 0.62, -0.25), (-0.6, 0.55, 0.45, -0.25)], 'c_8a6236', ring=16))
    p.append(loft('head', [(1.4, 0.34, 0.38, 0.35), (1.9, 0.5, 0.52, 0.55), (2.5, 0.42, 0.44, 0.6), (2.9, 0.18, 0.2, 0.55)], Wh, ring=16))
    p.append(loft('beak', [(2.75, 0.2, 0.2, 0.5), (3.2, 0.13, 0.15, 0.42), (3.5, 0.04, 0.06, 0.28)], Gd, ring=12))
    p += eyes(2.55, 0.75, 0.3, r=0.1, white='c_fff3c4')
    fan = []
    for k in range(-3, 4):
        a = k * 0.18
        fan.append(box(Wh, (0.32, 1.7, 0.06), (math.sin(a) * 0.9, -2.9 - math.cos(a) * 0.3, 0.12), (0, 0, -a)))
    p += fan
    for side, m, mt in ((1, 'flapR_6e4a2a', 'flapR_3e2916'), (-1, 'flapL_6e4a2a', 'flapL_3e2916')):
        p.append(panel('wing', m, [(0.4, 1.1, 2.2, 0.2, 0.18), (2.6, 1.3, 2.0, 0.45, 0.14), (4.6, 0.9, 1.6, 0.55, 0.1)], sign=side))
        for k in range(5):
            y = 0.9 - k * 0.36
            p.append(box(mt, (1.6, 0.34, 0.05), (side * (5.3 - k * 0.12), y - 0.35, 0.55), (0, 0, side * -0.05 * k)))
    for s in (1, -1):
        p.append(rod(Gd, (s * 0.35, -0.6, -0.55), (s * 0.4, -1.3, -0.75), 0.1))
        p.append(box(Gd, (0.3, 0.45, 0.12), (s * 0.4, -1.45, -0.8)))
    return p

# ---------------------------------------------------------------- creatures
# Organic bodies: a skeleton of nodes with radii, skinned (Skin modifier) and
# subdivided, then shaped and painted per vertex (colour attribute "Col",
# linear; the material colour multiplies it, so painted parts use white).

def lin(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c)

def mixc(a, b, t):
    t = max(0.0, min(1.0, t))
    return tuple(x + (y - x) * t for x, y in zip(a, b))

def smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)

def paint(o, fn):
    """fn(co, normal) -> linear rgb, per vertex."""
    me = o.data
    attr = me.color_attributes.get('Col') or me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    me.color_attributes.active_color = attr
    for v in me.vertices:
        r, g, b = fn(v.co, v.normal)
        attr.data[v.index].color = (r, g, b, 1.0)
    return o

def select_only(o):
    bpy.ops.object.select_all(action='DESELECT')
    o.select_set(True)
    bpy.context.view_layer.objects.active = o

def skin(name, nodes, edges, material, levels=2, shape=None):
    """nodes: [(x, y, z, r)]; edges: [(i, j)]. shape(co) -> co reshapes the result."""
    me = bpy.data.meshes.new(name)
    me.from_pydata([n[:3] for n in nodes], edges, [])
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    sk = o.modifiers.new('skin', 'SKIN')
    sk.use_smooth_shade = True
    sk.branch_smoothing = 0.6
    for i, n in enumerate(nodes):
        d = me.skin_vertices[0].data[i]
        r = n[3]
        d.radius = (r, r) if not isinstance(r, tuple) else r
        d.use_root = i == 0
    sub = o.modifiers.new('sub', 'SUBSURF')
    sub.levels = levels
    sub.render_levels = levels
    select_only(o)
    bpy.ops.object.convert(target='MESH')
    o = bpy.context.active_object
    if shape:
        for v in o.data.vertices:
            v.co = shape(v.co.copy())
    o.data.update()
    for p in o.data.polygons:
        p.use_smooth = True
    o.data.materials.clear()
    o.data.materials.append(mat(material))
    return o

def chain(pts, start=0):
    """Edges joining consecutive node indices start.. start+len-1."""
    return [(start + i, start + i + 1) for i in range(len(pts) - 1)]

def tube(name, path, radii, material, ring=10, cap=True, twist=None):
    """A tapered tube along a polyline (horns, claws, strands); twist(t, ang) -> radius scale."""
    bm = bmesh.new()
    P = [mathutils.Vector(p) for p in path]
    rings = []
    up = mathutils.Vector((0, 0, 1))
    for i, p in enumerate(P):
        d = (P[min(i + 1, len(P) - 1)] - P[max(i - 1, 0)]).normalized()
        a = d.cross(up)
        if a.length < 1e-3: a = d.cross(mathutils.Vector((1, 0, 0)))
        a.normalize(); b = d.cross(a).normalized()
        t = i / (len(P) - 1)
        r = radii(t) if callable(radii) else radii[i]
        if r < 1e-4:
            rings.append([bm.verts.new(p)]); continue
        ring_v = []
        for k in range(ring):
            ang = 2 * math.pi * k / ring
            rr = r * (twist(t, ang) if twist else 1)
            ring_v.append(bm.verts.new(p + (a * math.cos(ang) + b * math.sin(ang)) * rr))
        rings.append(ring_v)
    for A, B in zip(rings, rings[1:]):
        if len(A) == 1 and len(B) == 1: continue
        if len(B) == 1:
            for k in range(ring): bm.faces.new((A[k], A[(k + 1) % ring], B[0]))
        elif len(A) == 1:
            for k in range(ring): bm.faces.new((A[0], B[(k + 1) % ring], B[k]))
        else:
            for k in range(ring): bm.faces.new((A[k], A[(k + 1) % ring], B[(k + 1) % ring], B[k]))
    if cap:
        if len(rings[0]) > 1: bm.faces.new(rings[0][::-1])
        if len(rings[-1]) > 1: bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return obj_from(bm, name, material, True)

def bez(p0, p1, p2, n):
    """Points along a quadratic curve."""
    a, b, c = (mathutils.Vector(p) for p in (p0, p1, p2))
    return [tuple(a * (1 - t) ** 2 + b * 2 * t * (1 - t) + c * t * t) for t in (i / (n - 1) for i in range(n))]

def ribbon(name, path, widths, normal_hint, material, curl=0.0):
    """A flat strip along a polyline (feathers, mane locks, fins): two-sided in the viewer."""
    bm = bmesh.new()
    P = [mathutils.Vector(p) for p in path]
    nh = mathutils.Vector(normal_hint).normalized()
    L, R = [], []
    for i, p in enumerate(P):
        d = (P[min(i + 1, len(P) - 1)] - P[max(i - 1, 0)]).normalized()
        side = d.cross(nh).normalized()
        t = i / (len(P) - 1)
        w = widths(t) if callable(widths) else widths[i]
        drop = nh * (curl * w * w)
        L.append(bm.verts.new(p + side * w * 0.5 - drop))
        R.append(bm.verts.new(p - side * w * 0.5 - drop))
    for i in range(len(P) - 1):
        bm.faces.new((L[i], R[i], R[i + 1], L[i + 1]))
    return obj_from(bm, name, material, True)

def membrane(name, apex, edge, material, nt=8):
    """A fan surface from apex to the polyline edge (a wing's skin between bones)."""
    bm = bmesh.new()
    A = mathutils.Vector(apex)
    E = [mathutils.Vector(e) for e in edge]
    rows = [[bm.verts.new(A)]]
    for j in range(1, nt + 1):
        t = j / nt
        rows.append([bm.verts.new(A.lerp(e, t)) for e in E])
    for k in range(len(E) - 1):
        bm.faces.new((rows[0][0], rows[1][k], rows[1][k + 1]))
    for j in range(1, nt):
        for k in range(len(E) - 1):
            bm.faces.new((rows[j][k], rows[j + 1][k], rows[j + 1][k + 1], rows[j][k + 1]))
    return obj_from(bm, name, material, True)

def sag_edge(a, b, toward, sag, n=8, lift=0.0):
    """Points from a to b, bowed toward 'toward' (a scalloped trailing edge)."""
    a, b, c = (mathutils.Vector(p) for p in (a, b, toward))
    out = []
    for i in range(n + 1):
        s = i / n
        p = a.lerp(b, s)
        w = math.sin(math.pi * s)
        p = p + (c - p).normalized() * sag * w + mathutils.Vector((0, 0, lift * w))
        out.append(p)
    return out

def unicorn():
    """A winged unicorn in full gallop: pearl-white coat, rainbow mane and
    tail, a spiralled golden horn and hooves, wide feathered wings."""
    pearl, shade, blush = lin('fbf8f4'), lin('cfc6d8'), lin('f3b9d3')
    p = []
    # Body: tail root, croup, barrel, chest, withers, an arched neck, the head.
    spine = [(0, -1.25, 0.62, 0.2), (0, -1.0, 0.55, 0.38), (0, -0.72, 0.47, 0.5), (0, -0.25, 0.4, 0.55), (0, 0.25, 0.38, 0.55),
             (0, 0.68, 0.45, 0.46), (0, 0.98, 0.7, 0.36), (0, 1.2, 1.02, 0.27), (0, 1.38, 1.3, 0.22), (0, 1.55, 1.52, 0.2),
             (0, 1.72, 1.55, 0.21), (0, 1.95, 1.42, 0.17), (0, 2.18, 1.25, 0.13), (0, 2.36, 1.12, 0.12), (0, 2.46, 1.06, 0.1)]
    nodes = list(spine)
    edges = chain(spine)
    def leg(attach, pts):
        i0 = len(nodes)
        nodes.extend(pts)
        edges.append((attach, i0))
        edges.extend(chain(pts, i0))
    # Front legs tucked like a jumping horse (one more than the other), hind legs reaching back.
    for s, k in ((1, 0.0), (-1, 0.12)):
        leg(4, [(s * 0.24, 0.62, 0.15, 0.2), (s * 0.27, 0.78, -0.28, 0.13), (s * 0.27, 1.08 - k, -0.4 + k, 0.085), (s * 0.27, 0.95 - k, -0.66 + k * 0.5, 0.06), (s * 0.27, 0.86 - k, -0.75 + k * 0.5, 0.075)])
        leg(2, [(s * 0.27, -0.72, 0.18, 0.27), (s * 0.3, -0.52, -0.24, 0.16), (s * 0.3, -1.02 - k, -0.48, 0.09), (s * 0.3, -1.36 - k, -0.6, 0.06), (s * 0.3, -1.46 - k, -0.63, 0.075)])
    def horse(co):
        # A horse's neck and head are narrow and deep; the barrel is round; ears and jaw later.
        x, y, z = co
        if y > 0.85:
            k = smooth((y - 0.85) / 0.4)
            x *= 1 - 0.32 * k
        if y > 1.7:
            # cheek: wider at the jaw behind the eye
            x *= 1 + 0.25 * math.exp(-((y - 1.82) / 0.15) ** 2) * (z < 1.5)
        return mathutils.Vector((x, y, z))
    def coat(co, n):
        under = smooth((-n.z - 0.1) / 0.8) * 0.6 + smooth((0.2 - co.z) / 0.8) * 0.35
        c = mixc(pearl, shade, under)
        if co.y > 2.2: c = mixc(c, blush, smooth((co.y - 2.2) / 0.2))
        return c
    body = skin('body', nodes, edges, 'c_ffffff', levels=2, shape=horse)
    p.append(paint(body, coat))
    # Hooves, gold, and fetlock feathering.
    for s, k in ((1, 0.0), (-1, 0.12)):
        for (y, z, a) in ((0.86 - k, -0.75 + k * 0.5, 1), (-1.46 - k, -0.63, -1)):
            c = mathutils.Vector((s * (0.27 if a > 0 else 0.3), y, z))
            d = mathutils.Vector((0, -0.35 * a, -0.12)).normalized()
            p.append(tube('hoof', [tuple(c - d * 0.05), tuple(c + d * 0.13)], [0.075, 0.095], 'c_f2c14e', ring=12))
    # Ears, eyes, nostrils.
    for s in (1, -1):
        p.append(tube('ear', bez((s * 0.1, 1.6, 1.68), (s * 0.15, 1.58, 1.86), (s * 0.13, 1.5, 2.0), 5), lambda t: 0.06 * (1 - t) ** 0.7 + 0.004, 'c_fbf8f4', ring=8))
        p.append(ball('c_1b1530', (s * 0.155, 1.86, 1.52), 0.05, scale=(0.6, 1.2, 1), seg=12))
        p.append(ball('c_ffffff', (s * 0.172, 1.885, 1.545), 0.014, seg=8))
        p.append(ball('c_9c5a7a', (s * 0.065, 2.45, 1.08), 0.022, seg=8))
    # The horn: a spiralled, tapering cone, pearl at the root to gold at the tip.
    base, tip = mathutils.Vector((0, 1.86, 1.68)), mathutils.Vector((0, 2.32, 2.42))
    horn = tube('horn', [tuple(base.lerp(tip, i / 18)) for i in range(19)], lambda t: 0.075 * (1 - t) + 0.003, 'c_ffffff', ring=14,
                twist=lambda t, a: 1 + 0.16 * math.sin(2 * a - t * 26))
    p.append(paint(horn, lambda co, n: mixc(lin('fff6dc'), lin('f0b93a'), smooth((co.z - 1.68) / 0.7))))
    # Mane: rainbow locks along the crest, streaming back in the wind; a forelock.
    rainbow = [lin(h) for h in ('ff7eb6', 'ffb36b', 'ffe36e', '84e3a0', '6ccaff', 'a88bff', 'e58bff')]
    def lock(root, length, droop, side, ci, w0=0.13):
        r = mathutils.Vector(root)
        mid = r + mathutils.Vector((side * 0.12, -length * 0.5, droop * 0.3))
        end = r + mathutils.Vector((side * 0.22, -length, -droop))
        o = ribbon('mane', bez(r, mid, end, 9), lambda t: w0 * (1 - t) ** 0.6 + 0.01, (1, 0, 0), 'c_ffffff', curl=0.6)
        c0, c1 = rainbow[ci % 7], rainbow[(ci + 1) % 7]
        return paint(o, lambda co, n: mixc(c0, c1, smooth((r.y - co.y) / length)))
    for i in range(14):
        t = i / 13
        y = 1.62 - t * 0.85
        z = 1.62 - t * 0.98 + 0.12 * math.sin(t * 3)
        for side in (1, -1):
            p.append(lock((side * 0.04, y, z + 0.06), 0.55 + 0.25 * math.sin(t * 3.1), 0.25 + 0.1 * t, side, i // 2))
    p.append(lock((0, 1.75, 1.66), 0.35, -0.05, 0, 6, w0=0.1))
    # Tail: long locks flowing back and lifting in the wind (they sway).
    for i in range(9):
        a = (i - 4) / 4
        r = mathutils.Vector((a * 0.05, -1.28, 0.64))
        path = [tuple(mathutils.Vector(q) + mathutils.Vector((0.08 * math.sin(j * 0.9 + i), 0, 0.06 * math.sin(j * 0.7 + i * 0.5)))) for j, q in enumerate(bez(r, r + mathutils.Vector((a * 0.3, -0.8, 0.2)), r + mathutils.Vector((a * 0.55, -2.1, -0.35 - abs(a) * 0.2)), 12))]
        o = ribbon('tail', path, lambda t: 0.26 * (1 - t) ** 0.45 * min(1, 0.4 + t * 3) + 0.02, (0, 0.3, 1), 'tail_ffffff', curl=0.5)
        c0, c1 = rainbow[i % 7], rainbow[(i + 2) % 7]
        p.append(paint(o, lambda co, n, c0=c0, c1=c1: mixc(c0, c1, smooth((-1.28 - co.y) / 2.0))))
    # Wings: an arm (shoulder, elbow, wrist, hand) under rows of feathers.
    for side, kind in ((1, 'flapR'), (-1, 'flapL')):
        S = lambda x, y, z: mathutils.Vector((side * x, y, z))
        sh, el, wr, hd = S(0.3, 0.72, 0.78), S(1.35, 0.5, 1.08), S(2.45, 0.82, 1.28), S(3.45, 0.62, 1.38)
        arm = tube('arm', [tuple(sh), tuple(el), tuple(wr), tuple(hd)], [0.14, 0.11, 0.08, 0.04], kind + '_ffffff', ring=10)
        p.append(paint(arm, lambda co, n: pearl))
        def feather(root, direction, length, width, row, c_tip):
            r = mathutils.Vector(root) + mathutils.Vector((0, 0, 0.025 * row))
            d = mathutils.Vector(direction).normalized()
            end = r + d * length + mathutils.Vector((0, 0, -0.08 * length))
            mid = r.lerp(end, 0.5) + mathutils.Vector((0, 0, 0.05 * length))
            prof = lambda t: width * min(1.0, 0.45 + t * 1.4) * math.sqrt(max(0.0, 1 - max(0.0, (t - 0.72) / 0.28) ** 2)) + 0.008
            o = ribbon('feather', bez(r, mid, end, 9), prof, (0, 0, 1), kind + '_ffffff', curl=0.2)
            return paint(o, lambda co, n: mixc(pearl, c_tip, smooth(((co - r).length / length - 0.35) / 0.65)))
        lav, pink = lin('c9b4ff'), lin('ffb0d6')
        # Primaries fan from the hand, longest at the tip.
        for i in range(10):
            t = i / 9
            root = wr.lerp(hd, t)
            ang = math.radians(-95 + 80 * t)  # from straight back to swept outward
            dirv = (side * math.cos(ang + math.pi / 2) * -1, math.sin(ang), 0)
            dirv = (side * math.sin(math.radians(5 + 75 * t)), -math.cos(math.radians(5 + 75 * t)), 0)
            p.append(feather(root, dirv, 1.3 + 0.5 * t, 0.42, -1 + (i % 2) * 0.5, mixc(lav, pink, t)))
        # Secondaries along the forearm, straight back.
        for i in range(16):
            t = i / 15
            root = sh.lerp(el, 0.35 + t * 0.65) if t < 0.5 else el.lerp(wr, (t - 0.5) * 2)
            p.append(feather(root, (side * (0.05 + 0.25 * t), -1, 0), 1.1 + 0.2 * math.sin(t * 3), 0.42, -0.5 + (i % 2) * 0.5, lav))
        # Coverts: two shorter rows on top.
        for row, (L, W) in enumerate(((0.7, 0.36), (0.42, 0.3)), start=1):
            for i in range(18):
                t = i / 17
                root = (sh.lerp(el, t * 2) if t < 0.5 else el.lerp(hd, (t - 0.5) * 2)) + mathutils.Vector((0, 0.06 * row, 0))
                p.append(feather(root, (side * (0.1 + 0.3 * t), -1, 0), L, W, row, mixc(pearl, lav, 0.25)))
    return p

def dragon():
    """A dragon in flight: dark emerald scales with a gold belly, horns and a
    spined back, glowing amber eyes, and wide bat wings on finger bones."""
    back, flank, belly, horn, spike = lin('1d4a33'), lin('3a8a56'), lin('e2bf6e'), lin('efe3c2'), lin('8c2323')
    p = []
    spine = [(0, 4.95, 1.33, 0.12), (0, 4.65, 1.4, 0.23), (0, 4.2, 1.52, 0.32), (0, 3.78, 1.62, 0.36), (0, 3.3, 1.5, 0.3),
             (0, 2.75, 1.18, 0.36), (0, 2.15, 0.78, 0.5), (0, 1.35, 0.4, 0.82), (0, 0.4, 0.22, 0.95), (0, -0.6, 0.24, 0.82),
             (0, -1.5, 0.32, 0.58), (0, -2.5, 0.42, 0.4), (0, -3.5, 0.5, 0.27), (0, -4.5, 0.56, 0.17), (0, -5.4, 0.6, 0.09), (0, -6.0, 0.62, 0.04)]
    nodes = list(spine)
    edges = chain(spine)
    def leg(attach, pts):
        i0 = len(nodes)
        nodes.extend(pts)
        edges.append((attach, i0))
        edges.extend(chain(pts, i0))
    # Lower jaw, hanging just open.
    leg(3, [(0, 4.05, 1.36, 0.2), (0, 4.5, 1.22, 0.13), (0, 4.82, 1.17, 0.07)])
    for s in (1, -1):
        leg(7, [(s * 0.6, 1.3, 0.05, 0.32), (s * 0.78, 1.0, -0.5, 0.21), (s * 0.8, 1.42, -0.85, 0.14), (s * 0.8, 1.62, -0.93, 0.1)])
        leg(9, [(s * 0.65, -0.6, 0.0, 0.46), (s * 0.84, -0.25, -0.58, 0.3), (s * 0.86, -1.05, -0.85, 0.16), (s * 0.86, -1.5, -0.93, 0.11)])
    def shape(co):
        x, y, z = co
        if -1.2 < y < 2.0: z = 0.25 + (z - 0.25) * 0.9  # a little deeper than wide
        if y > 3.4: x *= 1.12  # a broad head
        return mathutils.Vector((x, y, z))
    def scales(co, n):
        top = smooth((n.z + 0.1) / 0.9)
        c = mixc(flank, back, top)
        # belly plates: gold banded underneath the neck, body and tail
        under = smooth((-n.z + 0.05) / 0.45) * (co.y < 4.0)
        band = 0.85 + 0.15 * math.copysign(1, math.sin(co.y * 14))
        c = mixc(c, tuple(v * band for v in belly), under)
        # a scatter of darker scales
        speck = 0.5 + 0.5 * math.sin(co.x * 23.0 + math.sin(co.y * 17.0) * 3) * math.sin(co.y * 19.0 + co.z * 13.0)
        k = 0.88 + 0.12 * speck
        return tuple(v * k for v in c)
    body = skin('body', nodes, edges, 'c_ffffff', levels=2, shape=shape)
    # The tail sways: its faces get their own material.
    me = body.data
    me.materials.append(mat('tail_ffffff'))
    for f in me.polygons:
        if f.center.y < -1.6: f.material_index = 1
    p.append(paint(body, scales))
    # Horns: two long swept horns, two short ones; ridged and darkening to the tip.
    def horn_at(root, mid, end, r0, n=12):
        o = tube('horn', bez(root, mid, end, n), lambda t: r0 * (1 - t) ** 0.9 + 0.006, 'c_ffffff', ring=10,
                 twist=lambda t, a: 1 + 0.08 * math.sin(t * 40))
        R = mathutils.Vector(root); L = (mathutils.Vector(end) - R).length
        return paint(o, lambda co, n: mixc(horn, lin('4a3a2a'), smooth(((co - R).length / L - 0.55) / 0.45)))
    for s in (1, -1):
        p.append(horn_at((s * 0.2, 3.72, 1.86), (s * 0.4, 3.2, 2.25), (s * 0.5, 2.55, 2.4), 0.11))
        p.append(horn_at((s * 0.3, 3.62, 1.7), (s * 0.55, 3.3, 1.8), (s * 0.68, 2.95, 1.72), 0.06))
        # Cheek frill.
        p.append(ribbon('frill', bez((s * 0.3, 3.55, 1.4), (s * 0.5, 3.25, 1.45), (s * 0.62, 2.95, 1.35), 6), lambda t: 0.28 * (1 - t) + 0.02, (s, 0, 0.3), 'c_8c2323', curl=0.2))
        # Glowing amber eyes with a slit, and a brow ridge.
        p.append(ball('glow_ffb02e', (s * 0.24, 4.18, 1.68), 0.07, scale=(0.7, 1.15, 0.8), seg=12))
        p.append(box('c_120c08', (0.02, 0.016, 0.1), (s * 0.29, 4.19, 1.68)))
        p.append(tube('brow', bez((s * 0.17, 4.4, 1.72), (s * 0.27, 4.18, 1.82), (s * 0.24, 3.9, 1.8), 6), lambda t: 0.05 * math.sin(math.pi * (0.1 + 0.8 * t)), 'c_1d4a33', ring=8))
        p.append(ball('c_0f1a12', (s * 0.08, 4.92, 1.42), 0.03, seg=8))
        # Teeth along the open mouth.
        for i in range(5):
            y = 4.75 - i * 0.16
            p.append(cone('c_f6efdc', (s * (0.09 + i * 0.025), y, 1.29), (s * (0.09 + i * 0.025), y + 0.02, 1.2), 0.022, verts=6))
        # Claws.
        for (y, z, fwd) in ((1.62, -0.93, 1), (-1.5, -0.93, -1)):
            for c in (-0.1, 0.0, 0.1):
                a = mathutils.Vector((s * 0.8 + c, y + 0.05 * fwd, z))
                p.append(tube('claw', bez(tuple(a), tuple(a + mathutils.Vector((0, 0.12 * fwd, -0.04))), tuple(a + mathutils.Vector((0, 0.16 * fwd, -0.16))), 5), lambda t: 0.035 * (1 - t) + 0.003, 'c_efe3c2', ring=6))
    # Spines along the back and tail: curved plates, red tipped.
    for i in range(22):
        t = i / 21
        y = 3.5 - t * 9.2
        # follow the spine's top
        sp = spine
        for a, b in zip(sp, sp[1:]):
            if a[1] >= y >= b[1]:
                k = (a[1] - y) / (a[1] - b[1]); z = a[2] + (b[2] - a[2]) * k; r = a[3] + (b[3] - a[3]) * k
                break
        else:
            z, r = 0.6, 0.05
        h = 0.18 + 0.32 * math.sin(math.pi * min(1, t * 1.6 + 0.1)) * (1 - t * 0.7)
        base = (0, y, z + r * 0.85)
        o = ribbon('spine', [base, (0, y - h * 0.35, z + r * 0.85 + h * 0.6), (0, y - h * 0.8, z + r * 0.85 + h)], lambda q: 0.32 * (1 - q) * (0.5 + h) + 0.01, (1, 0, 0), 'tail_ffffff' if y < -1.6 else 'c_ffffff')
        p.append(paint(o, lambda co, n, z0=z + r * 0.85, hh=h: mixc(lin('2a5a3a'), spike, smooth((co.z - z0) / hh))))
    # Tail spade.
    spade = membrane('spade', (0, -5.75, 0.62), [(0.42, -6.1, 0.62), (0.3, -6.5, 0.62), (0.0, -6.75, 0.62), (-0.3, -6.5, 0.62), (-0.42, -6.1, 0.62)], 'tail_ffffff', nt=3)
    p.append(paint(spade, lambda co, n: spike))
    # Wings: arm and finger bones, the skin stretched between with scalloped edges.
    for side, kind in ((1, 'flapR'), (-1, 'flapL')):
        S = lambda x, y, z: mathutils.Vector((side * x, y, z))
        sh, el, wr = S(0.55, 1.25, 0.9), S(2.3, 0.75, 1.4), S(3.5, 1.35, 1.7)
        tips = [S(6.6, 1.05, 1.85), S(6.2, -0.95, 1.6), S(5.0, -2.45, 1.4), S(3.4, -2.95, 1.2)]
        body_pt = S(0.55, -1.1, 0.55)
        bone_c = lin('24533a')
        for path, r0, r1 in (([sh, el, wr], 0.17, 0.1),):
            p.append(paint(tube('arm', [tuple(v) for v in path], [r0, (r0 + r1) / 2, r1], kind + '_ffffff', ring=10), lambda co, n: bone_c))
        for tp in tips:
            p.append(paint(tube('finger', [tuple(wr), tuple(wr.lerp(tp, 0.5) + mathutils.Vector((0, 0, 0.12))), tuple(tp)], [0.08, 0.05, 0.015], kind + '_ffffff', ring=8), lambda co, n: bone_c))
        p.append(tube('thumb', [tuple(wr), tuple(wr + S(0.05, 0.3, 0.05)), tuple(wr + S(0.0, 0.42, -0.05))], [0.05, 0.03, 0.004], kind + '_efe3c2', ring=6))
        p.append(tube('tipclaw', [tuple(tips[0]), tuple(tips[0] + S(0.25, 0.12, 0.02))], [0.03, 0.003], kind + '_efe3c2', ring=6))
        mem_a, mem_b = lin('5c1418'), lin('d4552a')
        def skin_col(co, n, apex=wr):
            d = (co - apex).length
            vein = 0.9 + 0.1 * math.sin(math.atan2(co.y - apex.y, co.x - apex.x) * 40)
            c = mixc(mem_a, mem_b, smooth(d / 4.0))
            return tuple(v * vein for v in c)
        # Between the fingers, fanned from the wrist.
        for a, b in zip(tips, tips[1:]):
            edge = sag_edge(a, b, wr, 0.45, n=10, lift=0.08)
            p.append(paint(membrane('membrane', tuple(wr), edge, kind + '_ffffff', nt=8), skin_col))
        # The inner wing: from the shoulder to the arm, last finger, and back to the body.
        edge = [el.lerp(wr, i / 4) for i in range(5)] + sag_edge(tips[3], body_pt, sh, 0.5, n=10, lift=0.05)
        p.append(paint(membrane('membrane', tuple(sh), edge, kind + '_ffffff', nt=8), lambda co, n: skin_col(co, n, sh)))
        # The leading edge skin, shoulder to wrist.
        p.append(paint(membrane('membrane', tuple(el), [sh + S(0, 0.25, 0.05), sh.lerp(wr, 0.5) + S(0, 0.45, 0.1), wr], kind + '_ffffff', nt=3), lambda co, n: skin_col(co, n, sh)))
    return p

# ---------------------------------------------------------------- hovering

def chopper():
    """Light helicopter: red, glass bubble, skids. Main rotor (rotorA) and tail rotor (trotor) spin."""
    R, D, W, K = 'c_d8402f', 'c_2b2d31', 'c_f4f3ee', 'rotorA_303236'
    p = [loft('cabin', [(2.05, 0.12, 0.15, 0.25), (1.75, 0.62, 0.6, 0.3), (1.0, 0.82, 0.78, 0.35), (-0.2, 0.84, 0.8, 0.4), (-1.2, 0.6, 0.62, 0.5), (-1.9, 0.3, 0.32, 0.62)], R, ring=20)]
    p.append(loft('bubble', [(2.12, 0.1, 0.1, 0.4), (1.85, 0.6, 0.58, 0.55), (1.3, 0.8, 0.78, 0.62), (0.55, 0.8, 0.74, 0.7), (0.2, 0.55, 0.42, 0.95)], 'glass_3a5470', ring=18))
    p.append(loft('stripe', [(1.0, 0.83, 0.12, 0.05), (-0.2, 0.85, 0.12, 0.08), (-1.2, 0.61, 0.12, 0.2)], W, ring=20))
    p.append(loft('boom', [(-1.7, 0.28, 0.3, 0.62), (-6.3, 0.09, 0.11, 0.8)], R, ring=14))
    p += fin(R, -5.65, 0.95, 0.5, 1.15, 30, 0.75, t=0.12)
    p += wings(W, -5.0, 0.6, 0.42, 0.95, 0, 0, 0.72, t=0.1)
    p.append(rod(D, (0, 0.1, 1.15), (0, 0.1, 1.72), 0.1))
    p.append(ball(K, (0, 0.1, 1.8), 0.18, seg=12))
    for s in (1, -1):
        p.append(box(K, (0.3, 4.6, 0.05), (0, 0.1 + s * 2.42, 1.82)))
    p.append(box('trotor_303236', (0.04, 0.16, 1.5), (0.24, -6.0, 0.85)))
    p.append(box('trotor_303236', (0.04, 1.5, 0.16), (0.24, -6.0, 0.85)))
    for s in (1, -1):
        for y in (0.75, -0.75):
            p.append(rod(D, (s * 0.45, y, -0.1), (s * 0.92, y, -0.74), 0.05))
        p.append(rod(D, (s * 0.92, 1.55, -0.78), (s * 0.92, -1.4, -0.78), 0.065))
        p.append(rod(D, (s * 0.92, 1.55, -0.78), (s * 0.92, 1.9, -0.6), 0.065))
    p.append(ball('glow_ff3b3b', (0, -6.28, 1.0), 0.08, seg=8))
    return p

def airtaxi():
    """Electric air taxi (lift + cruise): white with teal, high wing on two booms, four
    lift rotors (rotorA-D, each its own centre) and a pusher propeller."""
    W, T, D = 'c_f4f5f7', 'c_1fa5a0', 'c_2b2d31'
    secs = [(3.8, 0.05, 0.05, 0.1), (3.4, 0.55, 0.55, 0.15), (2.4, 0.8, 0.78, 0.25), (0.5, 0.85, 0.82, 0.3), (-1.5, 0.7, 0.68, 0.35), (-3.2, 0.35, 0.4, 0.5), (-4.0, 0.16, 0.2, 0.6)]
    p = [loft('fuselage', secs, W, ring=22)]
    p.append(loft('belly', [(y, rx * 1.01, rz * 0.5, zc - rz * 0.5) for (y, rx, rz, zc) in secs[1:6]], T, ring=22))
    p.append(loft('canopy', [(3.45, 0.1, 0.08, 0.45), (3.0, 0.56, 0.42, 0.6), (2.0, 0.72, 0.5, 0.76), (1.0, 0.62, 0.4, 0.86), (0.4, 0.2, 0.1, 0.9)], 'glass_22324a', ring=16))
    p += wings(W, 0.9, 1.3, 0.85, 6.0, 0, 2, 1.05, x0=0.4, t=0.12)
    p.append(rod(W, (0, 0.6, 0.75), (0, 0.6, 1.05), 0.35))
    rotors = ['rotorA_2b2d31', 'rotorB_2b2d32', 'rotorC_2b2d33', 'rotorD_2b2d34']
    k = 0
    for s in (1, -1):
        x = s * 2.8
        p.append(loft('boom', [(2.85, 0.04, 0.04, 0.95, x), (2.45, 0.17, 0.17, 0.95, x), (-3.4, 0.15, 0.15, 1.0, x), (-3.85, 0.04, 0.04, 1.0, x)], W, ring=12))
        for y in (2.3, -3.25):
            z = 1.0
            p.append(rod(D, (x, y, z), (x, y, z + 0.22), 0.07))
            K = rotors[k]; k += 1
            p.append(ball(K, (x, y, z + 0.26), 0.12, seg=10))
            for b in (1, -1):
                p.append(box(K, (0.2, 1.15, 0.04), (x, y + b * 0.62, z + 0.27)))
        p.append(box(T, (0.45, 0.85, 0.06), (s * 6.2, 0.45, 1.27)))
        p.append(ball('glow_' + ('3bff6a' if s > 0 else 'ff3b3b'), (s * 6.45, 0.45, 1.27), 0.08, seg=8))
    p += fin(T, -2.9, 1.2, 0.6, 1.3, 35, 0.65, t=0.1)
    p += wings(W, -3.15, 0.8, 0.5, 1.8, 15, 18, 0.85, t=0.1)
    p += prop(-4.15, 0.6, 0.95, 3, spinner=T)
    for s in (1, -1):
        p.append(rod(D, (s * 0.45, 1.8, -0.4), (s * 0.6, 1.8, -0.75), 0.05))
        p.append(wheel(D, (s * 0.62, 1.8, -0.82), 0.2, 0.12))
        p.append(rod(D, (s * 0.45, -1.1, -0.35), (s * 0.7, -1.1, -0.75), 0.05))
        p.append(wheel(D, (s * 0.72, -1.1, -0.82), 0.2, 0.12))
    return p

CRAFT = {'chopper': chopper, 'airtaxi': airtaxi, 'skylark': skylark, 'pelican': pelican, 'biplane': biplane, 'swift': swift, 'saucer': saucer, 'roc': roc, 'unicorn': unicorn, 'dragon': dragon}

only = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else list(CRAFT)
for name in only:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATS.clear()
    parts = CRAFT[name]()
    # Every part gets the colour attribute (white where unpainted) so it survives the join.
    for o in parts:
        if o.type == 'MESH' and not o.data.color_attributes.get('Col'):
            paint(o, lambda co, n: (1.0, 1.0, 1.0))
    bpy.ops.object.select_all(action='DESELECT')
    for o in parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.join()
    o = bpy.context.active_object
    o.name = name
    path = os.path.join(OUT, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True, export_apply=True, export_normals=True, export_texcoords=False, export_materials='EXPORT', export_animations=False, export_vertex_color='ACTIVE', export_all_vertex_colors=False)
    print('WROTE', path, len(o.data.polygons), 'faces')
