# Builds the boat models (public/models/boats/boats.glb) in Blender, from code:
# one GLB holding every type at four levels of detail, Draco-compressed.
#   /Applications/Blender.app/Contents/MacOS/Blender --background --python scripts/build-boats.py
#
# Each model is 1 unit long (the viewer scales it by the boat's length), bow
# toward +Y in Blender (-Z in glTF / three.js), waterline at z = 0, centred
# on the hull's midpoint. Objects are named <type>_lod<n>: lod0 close up,
# lod1 and lod2 farther, lod3 the far silhouette (a few dozen triangles).
# Masts are kept at every level: they are what a marina looks like from afar.
# Parts carry material names the viewer reads as colours (src/sim/boats/models.ts):
#   hull (the instance's hull colour), accent (its second colour: sail
#   cover, stripe, funnel band), deck, white, teak, glass, dark, metal,
#   mast (metal; the viewer keeps masts at least a pixel wide), rig, red,
#   rust, cont0..cont4 (container colours).
import bpy, bmesh, math, os, sys

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'models', 'boats')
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

def smoothstep(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)

class Hull:
    """A hull from a few numbers, all as shares of the length (1).
    beam: widest; free: freeboard amidships; draft: hull depth below the
    waterline; rise: extra sheer at the bow; transom: stern width as a share
    of the beam; boxy: section shape (0.5 slab-sided ship .. 1 round);
    widest: station of the widest point (0 stern .. 1 bow); fine: bow
    sharpness (higher: a longer, finer entry)."""
    def __init__(self, beam, free, draft, rise=0.04, transom=0.85, boxy=0.8, widest=0.4, fine=1.0, stem=0.6):
        self.beam, self.free, self.draft, self.rise = beam, free, draft, rise
        self.transom, self.boxy, self.widest, self.fine, self.stem = transom, boxy, widest, fine, stem
    def half(self, f):
        if f <= self.widest:
            return self.beam / 2 * (self.transom + (1 - self.transom) * smoothstep(f / self.widest + 0.35 * (f / self.widest) * (1 - f / self.widest)))
        u = (f - self.widest) / (1 - self.widest)
        return max(0.004, self.beam / 2 * (1 - u ** (1.6 * self.fine)) ** 0.75)
    def sheer(self, f):
        return self.free + self.rise * f * f
    def keel(self, f):
        # Flat run aft, rising to the stem at the bow.
        return -self.draft * (1 - f ** 5) + (f ** 8) * self.sheer(f) * self.stem
    def y(self, f):
        return -0.5 + f
    def deck_at(self, f):
        return self.sheer(f)

def hull_mesh(h, sections, half_pts, lod):
    """The hull shell (open at the deck) and the deck, as two objects."""
    fs = [i / (sections - 1) for i in range(sections)]
    # Bunch stations at the bow, where the shape changes fastest.
    fs = [1 - (1 - f) ** 1.0 if f < h.widest else f for f in fs]
    bm = bmesh.new()
    rings = []
    for f in fs:
        b, s, k, y = h.half(f), h.sheer(f), h.keel(f), h.y(f)
        ring = []
        n = half_pts
        pts = []
        for i in range(n + 1):
            th = (math.pi / 2) * i / n
            c, si = math.cos(th), math.sin(th)
            x = b * (c ** h.boxy if c > 0 else 0)
            z = s + (k - s) * (si ** (1 / h.boxy))
            pts.append((x, z))
        full = [(x, z) for (x, z) in pts] + [(-x, z) for (x, z) in reversed(pts[:-1])]
        ring = [bm.verts.new((x, y, z)) for (x, z) in full]
        rings.append(ring)
    m = len(rings[0])
    for a, c in zip(rings, rings[1:]):
        for k in range(m - 1):
            bm.faces.new((a[k], c[k], c[k + 1], a[k + 1]))
    # Transom: the stern ring, closed.
    bm.faces.new(list(reversed(rings[0])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    shell = obj_from(bm, 'hull', 'hull', lod < 2)
    # Deck: a strip between the sheer lines, a hair above them.
    bm = bmesh.new()
    port, star = [], []
    for f in fs:
        b, s, y = h.half(f), h.sheer(f) + 0.0015, h.y(f)
        star.append(bm.verts.new((b * 0.97, y, s)))
        port.append(bm.verts.new((-b * 0.97, y, s)))
    for i in range(len(fs) - 1):
        bm.faces.new((port[i], star[i], star[i + 1], port[i + 1]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for fc in bm.faces:
        if fc.normal.z < 0:
            fc.normal_flip()
    deck = obj_from(bm, 'deck', 'deck', False)
    return [shell, deck]

def hull_parts(h, lod, deck_mat='deck'):
    secs, half_pts = [(16, 6), (9, 3), (6, 2), (4, 1)][lod]
    parts = hull_mesh(h, secs, half_pts, lod)
    parts[1].data.materials[0] = mat(deck_mat)
    return parts

def box(name, material, size, at, rot=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= size[0]; v.co.y *= size[1]; v.co.z *= size[2]
    import mathutils
    R = mathutils.Euler(rot).to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=R, verts=bm.verts)
    bmesh.ops.translate(bm, vec=at, verts=bm.verts)
    return obj_from(bm, name, material, False)

def wedge(name, material, x0, x1, y0, y1, z0, z1, taper=0.0, slope=0.0):
    """A box narrowing toward +Y (taper: share of width lost at the front)
    and with its top front edge pulled back (slope: share of length): cabins, wheelhouses."""
    bm = bmesh.new()
    def v(x, y, z): return bm.verts.new((x, y, z))
    w0, w1 = (x1 - x0) / 2, (x1 - x0) / 2 * (1 - taper)
    cx = (x0 + x1) / 2
    yt = y1 - slope * (y1 - y0)
    b = [v(cx - w0, y0, z0), v(cx + w0, y0, z0), v(cx + w1, y1, z0), v(cx - w1, y1, z0)]
    t = [v(cx - w0, y0, z1), v(cx + w0, y0, z1), v(cx + w1 * (1 - 0.5 * slope), yt, z1), v(cx - w1 * (1 - 0.5 * slope), yt, z1)]
    bm.faces.new(b[::-1]); bm.faces.new(t)
    for i in range(4):
        j = (i + 1) % 4
        bm.faces.new((b[i], b[j], t[j], t[i]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return obj_from(bm, name, material, False)

def rod(material, p0, p1, r, sides=6):
    import mathutils
    a, b = mathutils.Vector(p0), mathutils.Vector(p1)
    d = b - a
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=sides > 3, segments=sides, radius1=r, radius2=r, depth=d.length)
    M = mathutils.Matrix.Translation((a + b) / 2) @ d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=M, verts=bm.verts)
    return obj_from(bm, 'rod', material, False)

def mast(x, y, z0, z1, r, lod, material='mast'):
    """A mast: a tapered prism, 3 sides far away. Its own material, so the
    viewer can keep it at least a pixel wide."""
    import mathutils
    sides = [8, 5, 3, 3][lod]
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=sides, radius1=r, radius2=r * 0.6, depth=z1 - z0)
    bmesh.ops.translate(bm, vec=(x, y, (z0 + z1) / 2), verts=bm.verts)
    return obj_from(bm, 'mast', material, False)

def windows(material, x, y0, y1, z, h, sides=True):
    out = []
    for s in ((1, -1) if sides else (1,)):
        out.append(box('win', material, (0.003, y1 - y0, h), (s * x, (y0 + y1) / 2, z)))
    return out

# ---- types ---------------------------------------------------------------

def sail(lod):
    h = Hull(beam=0.32, free=0.075, draft=0.05, rise=0.035, transom=0.78, boxy=0.85, widest=0.42, fine=1.1, stem=0.5)
    p = hull_parts(h, lod, 'deck')
    mx, my = 0.0, 0.08
    # Cabin trunk, with a dark window band; the cockpit is the deck aft of it.
    p.append(wedge('cabin', 'white', -0.09, 0.09, -0.12, 0.16, h.sheer(0.4), h.sheer(0.4) + 0.05, taper=0.25, slope=0.25 if lod < 2 else 0))
    if lod < 2:
        p += windows('glass', 0.087, -0.06, 0.08, h.sheer(0.4) + 0.028, 0.014)
    p.append(mast(mx, my, h.sheer(0.55), 1.38, 0.011, lod))
    # Boom with the furled main under its cover (the accent colour).
    bz = h.sheer(0.5) + 0.13
    if lod < 3:
        p.append(rod('metal', (0, my - 0.01, bz), (0, -0.42, bz + 0.02), 0.006, 6 if lod == 0 else 4))
        p.append(box('cover', 'accent', (0.035, 0.36, 0.035), (0, my - 0.2, bz + 0.025)) if lod > 0 else
                 rod('accent', (0, my - 0.03, bz + 0.024), (0, -0.4, bz + 0.03), 0.02, 8))
    else:
        p.append(box('cover', 'accent', (0.03, 0.4, 0.04), (0, my - 0.2, bz + 0.02)))
    if lod == 0:
        # Standing rig: forestay (with the furled jib), backstay, shrouds; pulpit.
        p.append(rod('rig', (0, 0.49, h.sheer(1) + 0.01), (0, my + 0.005, 1.32), 0.0025, 3))
        p.append(rod('accent', (0, 0.46, h.sheer(1) + 0.03), (0, my + 0.03, 1.2), 0.008, 5))
        p.append(rod('rig', (0, -0.49, h.sheer(0) + 0.01), (0, my - 0.005, 1.36), 0.0025, 3))
        for s in (1, -1):
            p.append(rod('rig', (s * 0.14, my - 0.02, h.sheer(0.55)), (s * 0.004, my, 1.1), 0.002, 3))
        p.append(rod('metal', (-0.04, 0.45, h.sheer(0.95) + 0.04), (0.04, 0.45, h.sheer(0.95) + 0.04), 0.003, 4))
        # Keel fin and rudder (seen through clear water and when the tide is out).
        p.append(wedge('keel', 'dark', -0.012, 0.012, -0.05, 0.12, -0.2, -0.04, slope=0.3))
        p.append(box('rudder', 'dark', (0.01, 0.05, 0.12), (0, -0.4, -0.08)))
    elif lod == 1:
        p.append(rod('rig', (0, 0.49, h.sheer(1)), (0, my, 1.3), 0.003, 3))
    return p

def motor(lod):
    h = Hull(beam=0.33, free=0.12, draft=0.06, rise=0.05, transom=0.9, boxy=0.7, widest=0.35, fine=0.9, stem=0.55)
    p = hull_parts(h, lod, 'white')
    s = h.sheer(0.4)
    # Saloon with a raked windscreen, then the flybridge.
    p.append(wedge('saloon', 'white', -0.14, 0.14, -0.3, 0.16, s, s + 0.09, taper=0.2, slope=0.3))
    p.append(wedge('fly', 'white', -0.12, 0.12, -0.22, 0.06, s + 0.09, s + 0.12, slope=0.1))
    if lod < 3:
        p += windows('glass', 0.135, -0.24, 0.06, s + 0.05, 0.035)
        p.append(wedge('screen', 'glass', -0.115, 0.115, 0.1, 0.165, s + 0.045, s + 0.085, taper=0.2, slope=0.85))
    # Hull stripe (accent) along the sheer.
    if lod < 2:
        for sg in (1, -1):
            p.append(box('stripe', 'accent', (0.004, 0.5, 0.018), (sg * h.half(h.widest), -0.13, s - 0.03)))
    if lod == 0:
        p.append(box('bimini', 'accent', (0.22, 0.16, 0.006), (0, -0.12, s + 0.17)))
        for sg in (1, -1):
            p.append(rod('metal', (sg * 0.1, -0.18, s + 0.12), (sg * 0.1, -0.12, s + 0.17), 0.003, 4))
        p.append(rod('metal', (-0.12, 0.38, h.sheer(0.88) + 0.03), (0.12, 0.38, h.sheer(0.88) + 0.03), 0.003, 4))
        p.append(box('platform', 'teak', (0.26, 0.05, 0.01), (0, -0.52, 0.03)))
    # Radar arch / small mast: a short mast still marks it from afar.
    p.append(mast(0, -0.08, s + 0.12, s + 0.22, 0.008, lod))
    return p

def runabout(lod):
    h = Hull(beam=0.36, free=0.085, draft=0.05, rise=0.03, transom=0.88, boxy=0.65, widest=0.38, fine=0.85, stem=0.5)
    p = hull_parts(h, lod, 'white')
    s = h.sheer(0.4)
    p.append(box('console', 'white', (0.12, 0.09, 0.08), (0, 0.0, s + 0.04)))
    if lod < 3:
        p.append(wedge('screen', 'glass', -0.055, 0.055, 0.04, 0.07, s + 0.08, s + 0.12, slope=0.7))
        p.append(box('seat', 'accent', (0.14, 0.07, 0.04), (0, -0.12, s + 0.02)))
        p.append(box('motor', 'dark', (0.07, 0.07, 0.1), (0, -0.53, s + 0.02)))
    if lod < 2:
        p.append(box('ttop', 'accent', (0.2, 0.16, 0.008), (0, -0.02, s + 0.25)))
        for sg in (1, -1):
            for yy in (-0.08, 0.05):
                p.append(rod('metal', (sg * 0.08, yy, s), (sg * 0.08, yy, s + 0.25), 0.004, 4))
    # The T-top's antenna is the far mark.
    p.append(mast(0, 0.0, s + 0.08, s + 0.42, 0.006, lod))
    return p

def dinghy(lod):
    h = Hull(beam=0.45, free=0.1, draft=0.04, rise=0.04, transom=0.85, boxy=0.95, widest=0.35, fine=0.7, stem=0.4)
    p = hull_parts(h, lod, 'deck')
    if lod < 3:
        p.append(box('seat', 'teak', (0.4, 0.07, 0.015), (0, 0.0, 0.07)))
        p.append(box('motor', 'dark', (0.09, 0.09, 0.14), (0, -0.53, 0.08)))
    p.append(mast(0, -0.53, 0.12, 0.2, 0.01, lod, 'dark'))
    return p

def fishing(lod):
    h = Hull(beam=0.33, free=0.1, draft=0.08, rise=0.09, transom=0.8, boxy=0.75, widest=0.4, fine=0.85, stem=0.6)
    p = hull_parts(h, lod, 'deck')
    s = h.sheer(0.6)
    # Wheelhouse forward of amidships, a work deck aft.
    p.append(wedge('house', 'white', -0.12, 0.12, 0.02, 0.26, s, s + 0.14, taper=0.1, slope=0.2))
    if lod < 3:
        p.append(wedge('windows', 'glass', -0.1, 0.1, 0.2, 0.26, s + 0.08, s + 0.125, taper=0.1, slope=0.6))
        p += windows('glass', 0.121, 0.06, 0.2, s + 0.1, 0.03)
        p.append(box('roof', 'accent', (0.25, 0.26, 0.01), (0, 0.14, s + 0.145)))
    # Mast and A-frame / boom aft; outriggers on the big ones.
    p.append(mast(0, 0.1, s + 0.14, s + 0.6, 0.009, lod))
    if lod < 3:
        p.append(rod('accent', (0, -0.0, s + 0.12), (0, -0.4, s + 0.42), 0.006, 4))
    if lod < 2:
        for sg in (1, -1):
            p.append(rod('metal', (sg * 0.1, -0.44, s - 0.02), (0, -0.46, s + 0.26), 0.005, 4))
            p.append(rod('accent', (sg * 0.03, 0.08, s + 0.3), (sg * 0.45, 0.0, s + 0.55), 0.004, 3))
    if lod == 0:
        p.append(box('net', 'red', (0.16, 0.08, 0.04), (0, -0.4, s + 0.02)))
        p.append(box('fish hold', 'white', (0.14, 0.12, 0.03), (0, -0.18, s + 0.015)))
    return p

def ferry(lod):
    h = Hull(beam=0.24, free=0.07, draft=0.045, rise=0.02, transom=0.85, boxy=0.65, widest=0.45, fine=1.0, stem=0.6)
    p = hull_parts(h, lod, 'deck')
    s = h.sheer(0.5)
    # Two passenger decks, a wheelhouse and a funnel (accent band).
    p.append(wedge('deck1', 'white', -0.11, 0.11, -0.4, 0.3, s, s + 0.055, taper=0.2, slope=0.12))
    p.append(wedge('deck2', 'white', -0.1, 0.1, -0.3, 0.2, s + 0.055, s + 0.1, taper=0.2, slope=0.15))
    p.append(wedge('bridge', 'white', -0.07, 0.07, 0.04, 0.16, s + 0.1, s + 0.135, taper=0.1, slope=0.2))
    if lod < 3:
        p += windows('glass', 0.111, -0.36, 0.26, s + 0.03, 0.025)
        p += windows('glass', 0.101, -0.27, 0.17, s + 0.08, 0.022)
        p.append(wedge('bridgeglass', 'glass', -0.068, 0.068, 0.14, 0.162, s + 0.11, s + 0.13, slope=0.5))
        for sg in (1, -1):
            p.append(box('stripe', 'accent', (0.004, 0.6, 0.012), (sg * h.half(h.widest), -0.05, s - 0.012)))
    p.append(box('funnel', 'accent', (0.04, 0.05, 0.06), (0, -0.14, s + 0.13)))
    p.append(mast(0, 0.1, s + 0.135, s + 0.24, 0.005, lod))
    return p

def tug(lod):
    h = Hull(beam=0.38, free=0.08, draft=0.09, rise=0.06, transom=0.82, boxy=0.75, widest=0.38, fine=0.65, stem=0.6)
    p = hull_parts(h, lod, 'rust')
    s = h.sheer(0.5)
    p.append(wedge('house', 'white', -0.13, 0.13, -0.1, 0.24, s, s + 0.1, taper=0.15, slope=0.1))
    p.append(wedge('wheelhouse', 'white', -0.1, 0.1, 0.06, 0.22, s + 0.1, s + 0.19, taper=0.1, slope=0.1))
    if lod < 3:
        p.append(box('wglass', 'glass', (0.2, 0.17, 0.035), (0, 0.14, s + 0.16)))
        p.append(box('stack', 'accent', (0.05, 0.05, 0.12), (0, -0.06, s + 0.15)))
    if lod < 2:
        # Bow fender and the rubbing strake: black rubber.
        p.append(box('fender', 'dark', (0.1, 0.06, 0.07), (0, 0.45, h.sheer(0.95) - 0.04)))
        for sg in (1, -1):
            p.append(box('strake', 'dark', (0.012, 0.6, 0.025), (sg * h.half(h.widest), -0.15, s - 0.02)))
    if lod == 0:
        p.append(box('bitt', 'red', (0.04, 0.04, 0.04), (0, -0.4, s + 0.02)))
    p.append(mast(0, 0.12, s + 0.19, s + 0.42, 0.008, lod))
    return p

def container(lod):
    h = Hull(beam=0.14, free=0.05, draft=0.04, rise=0.015, transom=0.8, boxy=0.5, widest=0.45, fine=1.1, stem=0.55)
    p = hull_parts(h, lod, 'rust')
    s = h.sheer(0.5)
    # Bridge aft (accommodation block), funnel behind it.
    p.append(wedge('house', 'white', -0.06, 0.06, -0.38, -0.3, s, s + 0.11))
    p.append(box('wings', 'white', (0.14, 0.02, 0.012), (0, -0.305, s + 0.105)))
    p.append(box('funnel', 'accent', (0.04, 0.04, 0.05), (0, -0.42, s + 0.08)))
    # Container stacks: bays from the bridge to the bow.
    bays = [12, 6, 3, 1][lod]
    y0, y1 = -0.28, 0.4
    bl = (y1 - y0) / bays
    for i in range(bays):
        y = y0 + (i + 0.5) * bl
        f = y + 0.5
        w = min(0.12, h.half(f) * 1.9 - 0.01)
        tiers = [5, 4, 4, 3, 5, 3, 4, 5, 2, 4, 3, 2][i % 12] if bays > 1 else 4
        if lod >= 2:
            tiers = 4
        hgt = 0.0085 * tiers
        p.append(box('cont', 'cont%d' % ((i * 7 + 3) % 5), (w, bl * 0.94, hgt), (0, y, s + hgt / 2)))
        if lod == 0 and tiers > 2:
            # A second colour block on the upper tiers breaks the bay up.
            p.append(box('cont', 'cont%d' % ((i * 3 + 1) % 5), (w * 0.6, bl * 0.95, 0.0086 * 2), (w * 0.15, y, s + hgt - 0.0085)))
    if lod < 3:
        p += windows('glass', 0.061, -0.37, -0.31, s + 0.09, 0.012)
    p.append(mast(0, -0.33, s + 0.11, s + 0.17, 0.003, lod))
    return p

def tanker(lod):
    h = Hull(beam=0.17, free=0.045, draft=0.05, rise=0.012, transom=0.82, boxy=0.5, widest=0.5, fine=0.9, stem=0.5)
    p = hull_parts(h, lod, 'red')
    s = h.sheer(0.5)
    p.append(wedge('house', 'white', -0.07, 0.07, -0.42, -0.33, s, s + 0.09))
    p.append(box('funnel', 'accent', (0.045, 0.04, 0.05), (0, -0.44, s + 0.08)))
    if lod < 3:
        p += windows('glass', 0.071, -0.41, -0.34, s + 0.075, 0.012)
        # Catwalk and pipe run along the centreline, manifold amidships.
        p.append(box('pipes', 'metal', (0.03, 0.74, 0.008), (0, 0.04, s + 0.006)))
        p.append(box('manifold', 'metal', (0.14, 0.02, 0.012), (0, 0.0, s + 0.008)))
    if lod < 2:
        p.append(box('catwalk', 'white', (0.012, 0.74, 0.004), (0.03, 0.04, s + 0.016)))
        p.append(box('forecastle', 'red', (0.12, 0.05, 0.02), (0, 0.44, h.sheer(0.95) + 0.008)))
    p.append(mast(0, -0.36, s + 0.09, s + 0.15, 0.003, lod))
    p.append(mast(0, 0.43, h.sheer(0.95), h.sheer(0.95) + 0.06, 0.003, lod))
    return p

TYPES = {
    'sail': sail, 'motor': motor, 'runabout': runabout, 'dinghy': dinghy, 'fishing': fishing,
    'ferry': ferry, 'tug': tug, 'container': container, 'tanker': tanker,
}

only = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else list(TYPES)
bpy.ops.wm.read_factory_settings(use_empty=True)
MATS.clear()
made = []
for name in only:
    for lod in range(4):
        parts = TYPES[name](lod)
        bpy.ops.object.select_all(action='DESELECT')
        for o in parts:
            o.select_set(True)
        bpy.context.view_layer.objects.active = parts[0]
        bpy.ops.object.join()
        o = bpy.context.active_object
        o.name = '%s_lod%d' % (name, lod)
        o.data.name = o.name
        tris = sum(len(p.vertices) - 2 for p in o.data.polygons)
        print('BUILT', o.name, tris, 'tris')
        made.append(o)
bpy.ops.object.select_all(action='DESELECT')
for o in made:
    o.select_set(True)
path = os.path.join(OUT, 'boats.glb')
bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', use_selection=True, export_yup=True, export_apply=True,
    export_normals=True, export_texcoords=False, export_materials='EXPORT', export_animations=False,
    export_draco_mesh_compression_enable=True, export_draco_mesh_compression_level=10,
    export_draco_position_quantization=14, export_draco_normal_quantization=8)
print('WROTE', path, os.path.getsize(path), 'bytes')
