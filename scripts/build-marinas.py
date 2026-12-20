# Builds public/boats/: where moored boats go (src/sim/boats/placement.ts),
# baked offline from a Geofabrik OpenStreetMap extract (never Overpass).
#   docks:  man_made=pier (lines and areas) in or near a marina or harbour,
#           or tagged floating=yes; with whether they float (floating=*).
#   areas:  leisure=marina, mooring fields (seamark:type=mooring|anchorage,
#           mooring=* areas), and channels to keep clear (seamark:type=fairway,
#           harbour basins are not needed: the water mask decides wet/dry).
#   points: single moorings (seamark:type=mooring, mooring=buoy|yes as nodes).
# Bucketed by z10 tile (public/boats/<x>-<y>.json, ~40 km) with an index of
# the buckets that exist (public/boats/index.json), so the browser fetches
# only buckets that have something.
# Run (pyosmium: uv pip install osmium):
#   curl -LO https://download.geofabrik.de/north-america/us/california-latest.osm.pbf
#   python3 scripts/build-marinas.py california-latest.osm.pbf [more.osm.pbf ...]
import json, math, os, sys
import osmium, osmium.filter, osmium.index

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'boats')
Z = 10
NEAR_M = 400  # a pier this near a marina (or harbour point) is a dock
R = 6  # decimal places kept (~0.1 m)

def tile(lon, lat):
    n = 2 ** Z
    x = int((lon + 180) / 360 * n)
    y = int((1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n)
    return x, y

def mooring_area(t):
    st = t.get('seamark:type')
    if st in ('mooring', 'anchorage', 'anchor_berth', 'berth'):
        return 'anchorage' if st == 'anchorage' else 'mooring'
    if 'mooring' in t and t.get('mooring') not in ('no',):
        return 'mooring'
    return None

class H:
    def __init__(self):
        self.piers, self.areas, self.points, self.marinas_pt = [], [], [], []

    def node(self, n):
        t = n.tags
        st = t.get('seamark:type')
        if t.get('leisure') == 'marina' or t.get('harbour') in ('marina', 'yes') or st == 'harbour':
            self.marinas_pt.append((n.location.lon, n.location.lat))
        if st == 'mooring' or t.get('mooring') in ('buoy', 'yes', 'ball'):
            self.points.append(['buoy', round(n.location.lon, R), round(n.location.lat, R)])

    def way(self, w):
        t = w.tags
        if t.get('man_made') != 'pier':
            return
        try:
            pts = [(nd.lon, nd.lat) for nd in w.nodes]
        except osmium.InvalidLocationError:
            return
        if len(pts) < 2:
            return
        fl = t.get('floating')
        self.piers.append({
            'f': 1 if fl == 'yes' else 0 if fl == 'no' else -1,
            'a': 1 if w.is_closed() and t.get('area') != 'no' and len(pts) > 3 else 0,
            'p': [c for p in pts for c in (round(p[0], R), round(p[1], R))],
        })

    def area(self, a):
        t = a.tags
        kind = None
        if t.get('leisure') == 'marina':
            kind = 'marina'
        elif t.get('seamark:type') == 'fairway':
            kind = 'fairway'
        else:
            kind = mooring_area(t)
            if kind and t.get('man_made') == 'pier':
                kind = None
        if not kind:
            return
        try:
            for outer in a.outer_rings():
                ring = [(nd.lon, nd.lat) for nd in outer]
                if len(ring) >= 4:
                    self.areas.append({'k': kind, 'p': [c for p in ring for c in (round(p[0], R), round(p[1], R))]})
        except osmium.InvalidLocationError:
            return

def bbox(flat):
    xs, ys = flat[0::2], flat[1::2]
    return min(xs), min(ys), max(xs), max(ys)

def near(b, pt_boxes, m):
    # b: lon0, lat0, lon1, lat1; is any box within m metres
    dl = m / 111000
    for q in pt_boxes:
        k = dl / max(0.2, math.cos(math.radians(q[1])))
        if q[0] - k <= b[2] and q[2] + k >= b[0] and q[1] - dl <= b[3] and q[3] + dl >= b[1]:
            return True
    return False

def main(paths):
    h = H()
    for p in paths:
        print('reading', p, file=sys.stderr)
        # Filtered in C++: Python sees only what's tagged as a pier, marina or mooring.
        fp = (osmium.FileProcessor(p).with_locations(osmium.index.create_map('flex_mem')).with_areas()
              .with_filter(osmium.filter.KeyFilter('man_made', 'leisure', 'mooring', 'seamark:type', 'harbour')))
        for o in fp:
            if o.is_area():
                h.area(o)
            elif o.is_node():
                h.node(o)
            elif o.is_way():
                h.way(o)
    marinas = [bbox(a['p']) for a in h.areas if a['k'] == 'marina'] + [(x, y, x, y) for x, y in h.marinas_pt]
    # A coarse grid over the marinas for the near test.
    grid = {}
    for b in marinas:
        for gx in range(int(b[0] * 50) - 1, int(b[2] * 50) + 2):
            for gy in range(int(b[1] * 50) - 1, int(b[3] * 50) + 2):
                grid.setdefault((gx, gy), []).append(b)
    docks = []
    for d in h.piers:
        b = bbox(d['p'])
        cand = grid.get((int((b[0] + b[2]) / 2 * 50), int((b[1] + b[3]) / 2 * 50)), [])
        if d['f'] == 1 or near(b, cand, NEAR_M):
            docks.append(d)
    buckets = {}
    def put(kind, item, b):
        x0, y1 = tile(b[0], b[1])
        x1, y0 = tile(b[2], b[3])
        for x in range(x0, x1 + 1):
            for y in range(y0, y1 + 1):
                buckets.setdefault((x, y), {'docks': [], 'areas': [], 'points': []})[kind].append(item)
    for d in docks:
        put('docks', d, bbox(d['p']))
    for a in h.areas:
        put('areas', a, bbox(a['p']))
    for p in h.points:
        put('points', p, (p[1], p[2], p[1], p[2]))
    # Only buckets with something to moor at.
    os.makedirs(OUT, exist_ok=True)
    for f in os.listdir(OUT):
        if f.endswith('.json'):
            os.remove(os.path.join(OUT, f))
    index = []
    for (x, y), v in sorted(buckets.items()):
        if not v['docks'] and not v['points'] and not any(a['k'] != 'fairway' for a in v['areas']):
            continue
        index.append([x, y])
        with open(os.path.join(OUT, f'{x}-{y}.json'), 'w') as f:
            json.dump({'v': 1, 'z': Z, **v}, f, separators=(',', ':'))
    with open(os.path.join(OUT, 'index.json'), 'w') as f:
        json.dump({'v': 1, 'z': Z, 'tiles': index}, f, separators=(',', ':'))
    print(f'{len(docks)} docks of {len(h.piers)} piers, {len(h.areas)} areas, {len(h.points)} moorings, {len(index)} buckets', file=sys.stderr)

if __name__ == '__main__':
    main(sys.argv[1:])
