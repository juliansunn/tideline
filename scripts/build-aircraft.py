# Builds the live-traffic aircraft models (public/models/aircraft/*.glb) in
# Blender, from code: one model per family, 1 unit long, nose toward +Y in
# Blender (-Z in glTF / three.js). Parts carry material names the viewer
# reads as colours: body, belly, paint (the airline colour), dark, glass, metal.
# Spinning parts get their own material per hub: spinp<n> (propeller, turns
# about the nose axis), spinr (main rotor, vertical axis), spint (tail rotor,
# sideways axis); the viewer spins each about its bounding-box centre.
#   /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/build-aircraft.py
import bpy, bmesh, math, os, sys

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'models', 'aircraft')
os.makedirs(OUT, exist_ok=True)

MATS = {}
def mat(name):
    if name not in MATS:
        m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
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
    """sections: (y, rx, rz, zc[, xc]) ellipses along Y, front to back."""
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

# An airfoil-ish section, chord 1 from the leading edge (0) to the trailing edge (1).
FOIL = [(0, 0), (0.03, 0.45), (0.12, 0.8), (0.3, 1.0), (0.6, 0.75), (1.0, 0.0), (0.6, -0.3), (0.3, -0.45), (0.1, -0.4), (0.02, -0.25)]

def surface(name, material, root, tip, mirror=True, vertical=False):
    """A wing, stabiliser or fin from a root and a tip section.
    Each section: (x or z station, leading-edge y, chord, z, thickness ratio)."""
    def build(sign):
        bm = bmesh.new()
        rings = []
        for (s, le, chord, z, t) in (root, tip):
            ring = []
            for (u, v) in FOIL:
                y = le - u * chord
                if vertical:
                    ring.append(bm.verts.new((v * t * chord * 0.5, y, z + s)))
                else:
                    ring.append(bm.verts.new((sign * s, y, z + v * t * chord * 0.5)))
            rings.append(ring)
        n = len(FOIL)
        a, b = rings
        for k in range(n):
            bm.faces.new((a[k], a[(k + 1) % n], b[(k + 1) % n], b[k]))
        bm.faces.new(a[::-1]); bm.faces.new(b)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        return obj_from(bm, name, material, False)
    out = [build(1)]
    if mirror and not vertical:
        out.append(build(-1))
    return out

def wing(material, y_le, root_chord, tip_chord, half_span, sweep, dihedral, z, x0=0.0, t=0.12, tip_t=None):
    dy = half_span * math.tan(math.radians(sweep))
    dz = half_span * math.tan(math.radians(dihedral))
    return surface('wing', material, (x0, y_le, root_chord, z, t), (x0 + half_span, y_le - dy, tip_chord, z + dz, tip_t or t))

def fin(material, y_le, root_chord, tip_chord, height, sweep, z, t=0.1):
    dy = height * math.tan(math.radians(sweep))
    return surface('fin', material, (0, y_le, root_chord, z, t), (height, y_le - dy, tip_chord, z, t), vertical=True)

def box(name, material, size, at, rot=(0, 0, 0)):
    bpy.ops.mesh.primitive_cube_add(size=1, location=at, rotation=rot)
    o = bpy.context.active_object
    o.name = name
    o.scale = size
    o.data.materials.append(mat(material))
    return o

def rod(material, p0, p1, r):
    import mathutils
    a, b = mathutils.Vector(p0), mathutils.Vector(p1)
    d = b - a
    bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=r, depth=d.length, location=(a + b) / 2, rotation=d.to_track_quat('Z', 'Y').to_euler())
    o = bpy.context.active_object
    o.data.materials.append(mat(material))
    return o

def wheel(material, at, r, w):
    bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=r, depth=w, location=at, rotation=(0, math.pi / 2, 0))
    o = bpy.context.active_object
    o.data.materials.append(mat(material))
    return o

def fuselage(R, nose=0.5, tail=-0.5, upsweep=0.55, bulge=None, ring=20):
    L = nose - tail
    P = lambda f: nose - f * L
    secs = [
        (P(0.000), 0.03 * R, 0.03 * R, -0.12 * R),
        (P(0.008), 0.38 * R, 0.34 * R, -0.12 * R),
        (P(0.025), 0.66 * R, 0.62 * R, -0.08 * R),
        (P(0.055), 0.87 * R, 0.85 * R, -0.04 * R),
        (P(0.10), 0.98 * R, 0.98 * R, 0.0),
        (P(0.16), R, R, 0.0),
        (P(0.72), R, R, 0.0),
        (P(0.80), 0.86 * R, 0.84 * R, 0.12 * R * upsweep / 0.55),
        (P(0.88), 0.6 * R, 0.6 * R, 0.32 * R * upsweep / 0.55),
        (P(0.95), 0.32 * R, 0.34 * R, 0.5 * R * upsweep / 0.55),
        (P(1.00), 0.08 * R, 0.12 * R, 0.6 * R * upsweep / 0.55),
    ]
    out = [loft('fuselage', secs, 'body', ring=ring)]
    # Belly: a slightly fuller, grey lower half reads as the two-tone of most liveries.
    belly = [(y, rx * 1.004, rz * 0.65, zc - rz * 0.36) for (y, rx, rz, zc) in secs[3:7]]
    out.append(loft('belly', belly, 'belly', ring=ring))
    # Cockpit windscreen and the cabin window line.
    out.append(loft('windscreen', [(P(0.035), 0.5 * R, 0.25 * R, 0.42 * R), (P(0.065), 0.72 * R, 0.3 * R, 0.55 * R), (P(0.075), 0.7 * R, 0.22 * R, 0.62 * R)], 'glass', ring=12))
    for side in (1, -1):
        out.append(box('windows', 'glass', (0.004, L * 0.56, 0.11 * R), (side * R * 1.0, P(0.42), 0.28 * R)))
    if bulge:  # 747-style upper deck
        f0, f1, h = bulge
        out.append(loft('upper', [(P(f0), 0.3 * R, 0.25 * R, 0.1 * R), (P(f0 + 0.03), 0.62 * R, 0.6 * R, 0.4 * R), (P(f0 + 0.08), 0.74 * R, 0.62 * R * h, 0.55 * R), (P(f1 - 0.08), 0.76 * R, 0.6 * R * h, 0.55 * R), (P(f1 - 0.02), 0.6 * R, 0.4 * R, 0.6 * R), (P(f1), 0.2 * R, 0.1 * R, 0.62 * R)], 'body'))
    return out

def nacelle(x, y, z, r, length, paint=False):
    out = [loft('nacelle', [(y, 0.86 * r, 0.86 * r, z, x), (y - 0.02 * length, r, r, z, x), (y - 0.55 * length, r * 0.97, r * 0.97, z, x), (y - length, 0.62 * r, 0.62 * r, z, x)], 'paint' if paint else 'metal', ring=16)]
    out.append(loft('inlet', [(y + 0.001, 0.8 * r, 0.8 * r, z, x), (y - 0.02 * length, 0.8 * r, 0.8 * r, z, x)], 'dark', ring=16))
    out.append(loft('exhaust', [(y - length + 0.002, 0.5 * r, 0.5 * r, z, x), (y - length - 0.03 * length, 0.3 * r, 0.3 * r, z, x)], 'metal', ring=12))
    return out

def pylon(x, y, z0, z1, chord):
    return [box('pylon', 'body', (0.006, chord, abs(z1 - z0)), (x, y, (z0 + z1) / 2))]

PROPS = [0]
def prop(x, y, z, r, blades=4, material=None):
    material = material or 'spinp%d' % PROPS[0]
    PROPS[0] += 1
    out = [loft('spinner', [(y + 0.25 * r, 0.02 * r, 0.02 * r, z, x), (y, 0.22 * r, 0.22 * r, z, x), (y - 0.05 * r, 0.24 * r, 0.24 * r, z, x)], 'paint', ring=12)]
    for k in range(blades):
        a = math.pi * 2 * k / blades + 0.3
        out.append(box('blade', material, (0.08 * r, 0.012, r), (x + math.sin(a) * r * 0.5, y - 0.01, z + math.cos(a) * r * 0.5), (0, a, 0)))
    return out

def airliner(R, span, wing_le, root_chord, tip_chord, sweep, engines, eng_r, eng_len, hstab, fin_h, bulge=None, wing_z=-0.5):
    parts = fuselage(R, bulge=bulge)
    parts += wing('body', wing_le, root_chord, tip_chord, span / 2, sweep, 6, wing_z * R, t=0.13, tip_t=0.09)
    for f in engines:  # spanwise fraction of the half span
        x = f * span / 2
        le = wing_le - x * math.tan(math.radians(sweep))
        wz = wing_z * R + x * math.tan(math.radians(6))
        for s in (1, -1):
            ez = wz - eng_r * 1.25
            parts += nacelle(s * x, le + eng_len * 0.45, ez, eng_r, eng_len)
            parts += pylon(s * x, le + eng_len * 0.05, ez + eng_r * 0.7, wz, eng_len * 0.55)
    hs_span, hs_chord, hs_sweep = hstab
    parts += wing('body', -0.36, hs_chord, hs_chord * 0.4, hs_span / 2, hs_sweep, 6, 0.25 * R, t=0.1)
    parts += fin('paint', -0.28, fin_h * 0.85, fin_h * 0.35, fin_h, 38, 0.4 * R)
    return parts

def rear_jet(R, span, wing_le, root_chord, tip_chord, sweep, eng_r, eng_len, fin_h, ttail_span):
    parts = fuselage(R, upsweep=0.35)
    parts += wing('body', wing_le, root_chord, tip_chord, span / 2, sweep, 4, -0.55 * R, t=0.12, tip_t=0.09)
    for s in (1, -1):
        parts += nacelle(s * (R + eng_r * 1.3), -0.2, 0.35 * R, eng_r, eng_len)
        parts += [box('pylon', 'body', (eng_r * 1.2, eng_len * 0.5, eng_r * 0.5), (s * (R + eng_r * 0.4), -0.2 - eng_len * 0.45, 0.35 * R))]
    parts += fin('paint', -0.24, fin_h * 1.0, fin_h * 0.6, fin_h, 40, 0.5 * R)
    top_le = -0.24 - fin_h * math.tan(math.radians(40))
    parts += wing('body', top_le + 0.01, fin_h * 0.6, fin_h * 0.3, ttail_span / 2, 25, 0, 0.5 * R + fin_h, t=0.1)
    return parts

def turboprop(R, span, fin_h):
    parts = fuselage(R, upsweep=0.7)
    wz = 0.85 * R
    parts += wing('body', 0.12, 0.11, 0.06, span / 2, 2, 1, wz, t=0.15)
    for s in (1, -1):
        x = span * 0.17
        parts += [loft('nacelle', [(0.2, 0.014, 0.017, wz - 0.022, s * x), (0.18, 0.02, 0.026, wz - 0.022, s * x), (0.04, 0.019, 0.025, wz - 0.012, s * x), (-0.06, 0.008, 0.01, wz, s * x)], 'body', ring=14)]
        parts += prop(s * x, 0.205, wz - 0.022, 0.07, blades=6)
    parts += fin('paint', -0.24, fin_h * 1.0, fin_h * 0.55, fin_h, 35, 0.4 * R)
    top_le = -0.24 - fin_h * math.tan(math.radians(35))
    parts += wing('body', top_le, fin_h * 0.5, fin_h * 0.3, 0.13, 10, 0, 0.4 * R + fin_h, t=0.1)
    return parts

def light_single():
    R = 0.075
    secs = [(0.5, 0.03, 0.03, 0.0), (0.47, 0.06, 0.065, 0.0), (0.36, 0.07, 0.08, 0.01), (0.22, 0.075, 0.1, 0.03), (0.05, 0.07, 0.095, 0.02), (-0.2, 0.04, 0.05, 0.03), (-0.5, 0.012, 0.025, 0.04)]
    parts = [loft('fuselage', secs, 'body', ring=12)]
    parts.append(loft('windscreen', [(0.33, 0.06, 0.03, 0.07), (0.2, 0.072, 0.05, 0.1), (0.1, 0.07, 0.05, 0.11)], 'glass', ring=10))
    parts += wing('body', 0.24, 0.16, 0.13, 0.66, 0, 1.5, 0.13, t=0.12)
    for s in (1, -1):
        parts += [rod('body', (s * 0.06, 0.16, -0.05), (s * 0.36, 0.18, 0.125), 0.007)]
        parts += [rod('dark', (s * 0.05, 0.12, -0.07), (s * 0.13, 0.12, -0.16), 0.006)]
        parts += [wheel('dark', (s * 0.14, 0.12, -0.17), 0.035, 0.02)]
    parts += [rod('dark', (0, 0.42, -0.05), (0, 0.43, -0.16), 0.006), wheel('dark', (0, 0.43, -0.175), 0.028, 0.016)]
    parts += prop(0, 0.51, 0.0, 0.11, blades=2)
    parts += wing('paint', -0.33, 0.13, 0.09, 0.22, 3, 0, 0.04, t=0.1)
    parts += fin('paint', -0.27, 0.2, 0.09, 0.17, 35, 0.05)
    return parts

def heli():
    secs = [(0.5, 0.02, 0.02, 0.0), (0.46, 0.08, 0.085, 0.0), (0.35, 0.11, 0.12, 0.02), (0.15, 0.115, 0.13, 0.03), (0.02, 0.09, 0.11, 0.05), (-0.08, 0.03, 0.04, 0.07), (-0.45, 0.015, 0.02, 0.08)]
    parts = [loft('fuselage', secs, 'paint', ring=14)]
    parts.append(loft('windscreen', [(0.475, 0.04, 0.04, 0.03), (0.43, 0.085, 0.085, 0.045), (0.36, 0.105, 0.1, 0.06), (0.3, 0.09, 0.08, 0.07)], 'glass', ring=14))
    parts.append(loft('mast', [(0.2, 0.012, 0.012, 0.15), (0.17, 0.012, 0.012, 0.15)], 'dark', ring=8))
    parts += [box('mastpost', 'dark', (0.02, 0.02, 0.07), (0, 0.18, 0.16))]
    for k in range(4):
        a = math.pi / 2 * k + 0.4
        parts += [box('rotor', 'spinr', (0.48, 0.035, 0.006), (math.cos(a) * 0.24, 0.18 + math.sin(a) * 0.24, 0.2), (0, 0, a))]
    parts += fin('paint', -0.38, 0.1, 0.06, 0.12, 30, 0.08)
    parts += [box('tailrotor', 'spint', (0.004, 0.012, 0.14), (0.022, -0.43, 0.15), (0, 0, 0)), box('tailrotor', 'spint', (0.004, 0.012, 0.14), (0.022, -0.43, 0.15), (math.pi / 2, 0, 0))]
    for s in (1, -1):
        parts += [box('skid', 'dark', (0.012, 0.42, 0.012), (s * 0.11, 0.2, -0.17))]
        parts += [box('strut', 'dark', (0.008, 0.008, 0.08), (s * 0.1, 0.3, -0.13)), box('strut', 'dark', (0.008, 0.008, 0.08), (s * 0.1, 0.08, -0.13))]
    return parts

FAMILIES = {
    # name: builder          (proportions from a typical member, length 1)
    'narrow':  lambda: airliner(0.053, 0.95, 0.12, 0.2, 0.05, 25, [0.33], 0.03, 0.12, (0.34, 0.09, 30), 0.16),
    'wide':    lambda: airliner(0.05, 1.0, 0.16, 0.22, 0.05, 31, [0.32], 0.042, 0.13, (0.33, 0.09, 32), 0.15),
    'quad':    lambda: airliner(0.05, 0.92, 0.16, 0.22, 0.05, 37, [0.24, 0.42], 0.028, 0.1, (0.31, 0.09, 34), 0.15, bulge=(0.02, 0.3, 1.0)),
    'regional': lambda: airliner(0.045, 0.82, 0.1, 0.19, 0.06, 26, [0.3], 0.03, 0.1, (0.32, 0.1, 30), 0.18),
    'rearjet': lambda: rear_jet(0.045, 0.85, 0.06, 0.18, 0.06, 28, 0.032, 0.13, 0.13, 0.28),
    'turboprop': lambda: turboprop(0.042, 0.88, 0.17),
    'light':   light_single,
    'heli':    heli,
}

only = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else list(FAMILIES)
for name in only:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    MATS.clear()
    PROPS[0] = 0
    parts = FAMILIES[name]()
    bpy.ops.object.select_all(action='DESELECT')
    for o in parts:
        o.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.join()
    o = bpy.context.active_object
    o.name = name
    path = os.path.join(OUT, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True, export_apply=True, export_normals=True, export_texcoords=False, export_materials='EXPORT', export_animations=False)
    print('WROTE', path, len(o.data.polygons), 'faces')
