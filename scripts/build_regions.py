"""ゲーム用地域ポリゴンの生成。
入力: work/admin1_s.geojson, work/admin0_s.geojson, raw/ne/places.geojson（Natural Earth, public domain）
出力: work/regions.geojson（地域ID・名称・所属勢力・推定人口/GDP配分ウェイト）, work/factions_geo.json
方針:
 - Natural Earth の第1級行政区画を基本単位にする。
 - 行政区画が細かすぎる国（英国・スロベニア等）は隣接区画を統合し、国土に見合う数へ減らす。
 - 広大な区画（シベリア・カナダ北部等）はボロノイ分割でゲーム用小地域に分ける（名称に方角を付す）。
 - 人口・GDP の地域配分は都市人口（Natural Earth Populated Places）と面積から推定する（推定値として扱う）。
"""
import json, math, heapq, sys
import numpy as np
from shapely.geometry import shape, mapping, Point, MultiPoint
from shapely.ops import unary_union
from shapely import voronoi_polygons, STRtree, make_valid

a0 = json.load(open('work/admin0_s.geojson'))['features']
a1 = json.load(open('work/admin1_s.geojson'))['features']
places = json.load(open('raw/ne/places.geojson'))['features']

def km2(g):
    # 緯度補正した近似面積(km²)
    if g.is_empty: return 0.0
    lat = g.centroid.y
    return g.area * (111.32 ** 2) * max(0.05, math.cos(math.radians(lat)))

def fix(g):
    if not g.is_valid: g = make_valid(g)
    if g.geom_type == 'GeometryCollection':
        g = unary_union([p for p in g.geoms if p.geom_type in ('Polygon', 'MultiPolygon')])
    return g

# ---- 勢力（プレイ可能な国家・地域）を決める ----
units = {f['properties']['ADM0_A3']: f['properties'] for f in a0}
by_sov_name = {}
for k, p in units.items():
    if p['TYPE'] in ('Sovereign country', 'Country') and p['NAME'] == p['SOVEREIGNT'] or p['SOVEREIGNT'] == p.get('NAME_LONG'):
        by_sov_name.setdefault(p['SOVEREIGNT'], k)
MANUAL_SOV = {'Denmark': 'DNK', 'France': 'FRA', 'United Kingdom': 'GBR', 'Netherlands': 'NLD', 'New Zealand': 'NZL',
              'United States of America': 'USA', 'Australia': 'AUS', 'China': 'CHN', 'Finland': 'FIN', 'Norway': 'NOR',
              'Kazakhstan': 'KAZ', 'Cyprus': 'CYP', 'Israel': 'ISR'}
by_sov_name.update(MANUAL_SOV)

faction_of = {}   # ADM0_A3 -> faction id or None(無主地)
dropped = {'ATA'}
for k, p in units.items():
    if k in dropped: continue
    pop = p['POP_EST'] or 0
    if p['TYPE'] in ('Sovereign country', 'Country', 'Disputed') and pop > 0 or pop >= 1000 and p['TYPE'] != 'Indeterminate' or (p['TYPE'] == 'Indeterminate' and pop >= 100000):
        faction_of[k] = k
    elif p['TYPE'] in ('Dependency', 'Lease', 'Country') and by_sov_name.get(p['SOVEREIGNT']) in units:
        faction_of[k] = by_sov_name[p['SOVEREIGNT']]
    else:
        faction_of[k] = None  # 係争・無人の地域: どの勢力にも属さない中立地帯
# 軍事基地・租借地は宗主国の一部として扱う（独立した勢力にしない）
for k in ('ESB', 'WSB', 'USG', 'KAB', 'IOA', 'IOT'):
    if k in units and by_sov_name.get(units[k]['SOVEREIGNT']) in units: faction_of[k] = by_sov_name[units[k]['SOVEREIGNT']]
# 宗主国が自身で勢力になっていない場合の保険
for k, v in list(faction_of.items()):
    if v and v not in faction_of: faction_of[k] = k

# ---- 区画を国別に集める ----
groups = {}
for f in a1:
    p = f['properties']; k = p['adm0_a3']
    if k in dropped or k not in faction_of: continue
    g = fix(shape(f['geometry']))
    if g.is_empty: continue
    nm = p.get('name_ja') or p.get('name') or p.get('name_en') or k
    groups.setdefault(k, []).append({'geom': g, 'name': nm, 'name_en': p.get('name_en') or p.get('name') or '', 'region': p.get('region') or '', 'code': p['adm1_code']})
for f in a0:
    k = f['properties']['ADM0_A3']
    if k in faction_of and k not in groups:
        g = fix(shape(f['geometry']))
        groups[k] = [{'geom': g, 'name': f['properties'].get('NAME_JA') or f['properties']['NAME'], 'name_en': f['properties']['NAME'], 'region': '', 'code': k}]

def target_count(area, pop):
    # 面積と人口の両方で地域数を決める（無人の広大な地域は粗く、人口の多い国は細かく）
    m = math.sqrt(max(pop, 0) / 1e6)
    return int(max(1, min(90, round(min(math.sqrt(area) / 30, 8 + 3 * m) + m))))

def adjacency(items):
    geoms = [it['geom'].buffer(0.02) for it in items]
    tree = STRtree(geoms)
    adj = [set() for _ in items]
    for i, g in enumerate(geoms):
        for j in tree.query(g):
            j = int(j)
            if j != i and g.intersects(geoms[j]): adj[i].add(j); adj[j].add(i)
    return adj

def merge_items(items, n):
    """小さい区画を隣接区画に吸収して n 個まで減らす。"""
    # 行政上の上位区分(region)で数がちょうど良ければそれを使う
    regs = {}
    for it in items: regs.setdefault(it['region'], []).append(it)
    if '' not in regs and n * 0.5 <= len(regs) <= n * 1.6 and len(regs) < len(items):
        out = []
        for r, its in regs.items():
            out.append({'geom': fix(unary_union([i['geom'] for i in its])), 'name': r, 'name_en': r, 'region': r,
                        'code': its[0]['code'], 'members': sum(i.get('members', 1) for i in its)})
        return out
    items = [dict(it, area=km2(it['geom']), members=1) for it in items]
    adj = adjacency(items)
    alive = set(range(len(items)))
    while len(alive) > n:
        i = min(alive, key=lambda x: items[x]['area'])
        nb = [j for j in adj[i] if j in alive]
        if not nb:
            c = items[i]['geom'].centroid
            nb = [min((j for j in alive if j != i), key=lambda j: items[j]['geom'].distance(c))]
        j = min(nb, key=lambda x: items[x]['area'])
        a, b = items[j], items[i]
        big = a if a['area'] >= b['area'] else b
        a['geom'] = fix(unary_union([a['geom'], b['geom']]))
        a['name'] = big['name'] if big['name'].endswith('周辺') else big['name'] + '周辺'
        a['name_en'] = big['name_en']
        a['area'] += b['area']; a['members'] += b['members']
        adj[j] |= adj[i]; adj[j].discard(j); adj[j].discard(i)
        for x in adj[i]: adj[x].discard(i); adj[x].add(j) if x != j else None
        alive.discard(i)
    out = []
    for i in alive:
        it = items[i]
        if it['members'] == 1 and it['name'].endswith('周辺'): it['name'] = it['name'][:-2]
        out.append(it)
    return out

DIRS = ['東', '北東', '北', '北西', '西', '南西', '南', '南東']
def split_item(it, k, rng):
    g = it['geom']
    minx, miny, maxx, maxy = g.bounds
    pts = []
    tries = 0
    while len(pts) < 60 * k and tries < 40:
        xs = rng.uniform(minx, maxx, 400); ys = rng.uniform(miny, maxy, 400)
        for x, y in zip(xs, ys):
            if g.contains(Point(x, y)): pts.append((x, y))
        tries += 1
    if len(pts) < k: return [it]
    P = np.array(pts); P[:, 0] *= max(0.2, math.cos(math.radians((miny + maxy) / 2)))
    C = P[rng.choice(len(P), k, replace=False)]
    for _ in range(25):
        d = ((P[:, None, :] - C[None, :, :]) ** 2).sum(-1); lab = d.argmin(1)
        C = np.array([P[lab == c].mean(0) if (lab == c).any() else C[c] for c in range(k)])
    C[:, 0] /= max(0.2, math.cos(math.radians((miny + maxy) / 2)))
    cells = voronoi_polygons(MultiPoint([tuple(c) for c in C]), extend_to=g.envelope.buffer(1))
    cx, cy = g.centroid.x, g.centroid.y
    parts = []
    for cell in cells.geoms:
        part = fix(g.intersection(cell))
        if part.is_empty or km2(part) < 1: continue
        pc = part.centroid
        ang = math.degrees(math.atan2(pc.y - cy, (pc.x - cx) * math.cos(math.radians(cy))))
        d = DIRS[int(((ang + 22.5) % 360) // 45)]
        parts.append(dict(it, geom=part, name=f"{it['name']}・{d}部", name_en=f"{it['name_en']} ({d})"))
    seen = {}
    for p in parts:
        seen[p['name']] = seen.get(p['name'], 0) + 1
        if seen[p['name']] > 1: p['name'] += str(seen[p['name']])
    return parts or [it]

rng = np.random.default_rng(42)
regions = []
for k, items in sorted(groups.items()):
    total = sum(km2(i['geom']) for i in items)
    n = target_count(total, units[k]['POP_EST'] or 0)
    if len(items) > n * 2: items = merge_items(items, n)
    avg = total / max(n, 1)
    out = []
    for it in items:
        a = km2(it['geom'])
        if a > 2.2 * avg and a > 60000 and len(items) < n * 1.3:
            out += split_item(it, min(12, math.ceil(a / avg)), rng)
        else: out.append(it)
    for i, it in enumerate(out):
        regions.append({'adm0': k, 'faction': faction_of[k], **it})
    print(k, len(groups[k]), '->', len(out), 'target', n, file=sys.stderr)

# ---- 人口・GDP の配分ウェイト（推定）----
geoms = [r['geom'] for r in regions]
tree = STRtree(geoms)
urban = [0.0] * len(regions)
for f in places:
    p = f['properties']; pt = shape(f['geometry'])
    for j in tree.query(pt):
        if geoms[int(j)].contains(pt): urban[int(j)] += float(p.get('POP_MAX') or 0); break
for i, r in enumerate(regions):
    r['area'] = km2(r['geom']); r['urbanPop'] = urban[i]

feats = []
for i, r in enumerate(regions):
    lp = r['geom'].representative_point()
    feats.append({'type': 'Feature', 'geometry': mapping(r['geom']), 'properties': {
        'i': i, 'adm0': r['adm0'], 'fac': r['faction'] or '', 'name': r['name'], 'en': r['name_en'],
        'area': round(r['area'], 1), 'upop': round(r['urbanPop']), 'lx': round(lp.x, 3), 'ly': round(lp.y, 3)}})
json.dump({'type': 'FeatureCollection', 'features': feats}, open('work/regions.geojson', 'w'))
json.dump({k: v for k, v in faction_of.items()}, open('work/faction_of.json', 'w'))
print('regions', len(feats), file=sys.stderr)
