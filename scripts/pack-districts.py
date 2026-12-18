"""Pack adjacent OSM districts. python scripts/pack-districts.py SOURCE_DIR (Shapely >= 2.1).
Inputs: RU-XXX.geojson FeatureCollection per region, centres.json mapping relation IDs to names.
Data © OpenStreetMap contributors, ODbL 1.0. Coordinates always longitude, latitude.
"""
import json
import sys
from pathlib import Path
import shapely as sh
from shapely.geometry import shape, mapping, MultiPolygon

src = Path(sys.argv[1])
target = Path(__file__).resolve().parents[1] / 'public' / 'districts'
target.mkdir(exist_ok=True)
centres = json.loads((src / 'centres.json').read_text())
regions = {
    'MOS': 'Московская область', 'MOW': 'Москва', 'SPE': 'Санкт-Петербург',
    'LEN': 'Ленинградская область', 'KDA': 'Краснодарский край', 'BRY': 'Брянская область',
    'VLA': 'Владимирская область', 'IVA': 'Ивановская область', 'KLU': 'Калужская область',
    'KOS': 'Костромская область', 'KRS': 'Курская область', 'NIZ': 'Нижегородская область',
    'ORL': 'Орловская область', 'RYA': 'Рязанская область', 'SMO': 'Смоленская область',
    'TVE': 'Тверская область', 'TUL': 'Тульская область', 'YAR': 'Ярославская область',
    'BEL': 'Белгородская область', 'VOR': 'Воронежская область', 'LIP': 'Липецкая область',
    'TAM': 'Тамбовская область', 'ARK': 'Архангельская область', 'VLG': 'Вологодская область',
    'KGD': 'Калининградская область', 'KR': 'Республика Карелия', 'KO': 'Республика Коми',
    'MUR': 'Мурманская область', 'NEN': 'Ненецкий автономный округ',
    'NGR': 'Новгородская область', 'PSK': 'Псковская область', 'AD': 'Республика Адыгея',
    'AST': 'Астраханская область', 'VGG': 'Волгоградская область', 'KL': 'Республика Калмыкия',
    'ROS': 'Ростовская область', 'CRM': 'Крым', 'SEV': 'Севастополь',
}

# A warehouse is the default for planning, never an active route or shipping promise.
groups = {
    'ЦФО': dict(warehouse='Москва', codes='MOW MOS BEL BRY VLA VOR IVA KLU KOS KRS LIP ORL RYA SMO TAM TVE TUL YAR'.split()),
    'СЗФО': dict(warehouse='Санкт-Петербург', codes='SPE LEN ARK VLG KGD KR KO MUR NEN NGR PSK'.split()),
    'ЮФО': dict(warehouse='Краснодар', codes='KDA AD AST VGG KL CRM ROS SEV'.split()),
    'ПФО': dict(warehouse='Москва', codes=['NIZ']),
}
assert sorted(code for group in groups.values() for code in group['codes']) == sorted(regions)

def encode(ring):
    chunks = []
    prev = [0, 0]
    for point in ring[:-1]:
        for axis, value in enumerate(point):
            n = round(value * 100000)
            d = n - prev[axis]
            prev[axis] = n
            bits = (d << 1) ^ (d >> 31)
            while bits >= 32:
                chunks.append(chr(95 + (bits & 31)))
                bits >>= 5
            chunks.append(chr(63 + bits))
    return ''.join(chunks)

def write(code, obj):
    (target / (code+'.json')).write_text(json.dumps(obj, ensure_ascii=False, separators=(',', ':'))+'\n')

features, shapes, batches, ids = [], [], {}, set()
for code, region in regions.items():
    path = src / ('RU-'+code+'.geojson')
    rows = json.loads(path.read_text())['features']
    batches[code] = []
    for row in rows:
        meta = row['properties']
        key = str(meta['id'])
        assert key.isdigit() and key not in ids, key
        ids.add(key)
        batches[code].append(len(features))
        entry = dict(id=key, name=meta['name'])
        if centres.get(key):
            entry['places'] = centres[key]
        if meta.get('fias:code'):
            entry['fias'] = meta['fias:code']
        features.append(entry)
        geometry = shape(row['geometry'])
        assert geometry.is_valid and not geometry.is_empty, key
        shapes.append(geometry)
assert sh.coverage_is_valid(shapes), 'Overlapping district boundaries'
# Preserve shared edges even at the boundary between two regions.
simplified = sh.coverage_simplify(shapes, 0.00038)
rounded = sh.set_precision(simplified, 0.00001)
assert all(sh.is_valid(rounded)) and sh.coverage_is_valid(rounded)
for feature, original, geo in zip(features, shapes, rounded):
    if geo.geom_type == 'Polygon':
        geo = MultiPolygon([geo])
    assert not geo.is_empty and geo.geom_type == 'MultiPolygon'
    # Keep a conservative uncertainty band for geocoded houses close to a simplified edge.
    error = sh.hausdorff_distance(original.boundary, geo.boundary, densify=0.25)
    feature['margin'] = int(error * 100000) + 2
    feature['rings'] = [[encode(ring) for ring in polygon] for polygon in mapping(geo)['coordinates']]
for code, indices in batches.items():
    write(code, [features[i] for i in indices])
    print(code, len(indices), sum(sh.get_num_coordinates(rounded[i]) for i in indices))
write('index', dict(source='© OpenStreetMap contributors · ODbL 1.0', regions=regions, groups=groups))
