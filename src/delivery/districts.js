const directory = require('../../public/districts/index.json');
const unpack = require('../../public/deliveryDistricts');
const deliveryRings = require('../../public/deliveryRings');
const deliveryParts = require('../../public/deliveryParts');
let catalog;
function get(id) {
  if (!catalog) {
    catalog = new Map();
    for (const { code, region, group, warehouse } of unpack.territories(directory)) {
      for (const item of require('../../public/districts/' + code + '.json')) {
        catalog.set(item.id, { region, group, warehouse, item });
      }
    }
  }
  return catalog.get(id);
}

function decoded(entry) {
  return entry.decoded ??= unpack(entry.item, entry.region);
}

// Черновик и опубликованные правила используют один справочник, но не должны
// менять границы друг друга. Для вычислений достаточно затронутых районов.
let last;
function forConfig({ zones, splits }) {
  if (!splits?.length) return get;
  const rings = zones.filter(z => z.id === 'mk-ckad' || z.id === 'mk-mkad');
  const key = JSON.stringify([splits, rings.map(z => [z.id, z.polygon])]);
  if (last?.key === key) return last.lookup;
  const parents = new Set(splits.map(s => s.parent));
  const roots = [...parents].map(get).filter(Boolean).map(decoded);
  const { outside } = deliveryRings(roots, rings);
  const parts = new Map();
  for (const row of deliveryParts(outside, splits)) {
    parts.set(row.id, { region: row.region, decoded: row, base: get(row.baseId) });
  }
  const lookup = id => parts.get(id) || get(id);
  last = { key, lookup };
  return lookup;
}

// С каждой стороны упрощённой границы оставляем зону ручной проверки.
// Для района с островами или внутренними вырезами проверяем все кольца.
function position(entry, lon, lat) {
  const d = decoded(entry);
  let eps = d.margin / 1e5;
  const [x0, y0, x1, y1] = d.box;
  if (lon < x0 - eps || lon > x1 + eps || lat < y0 - eps || lat > y1 + eps) return 'outside';
  // Погрешность упрощения относится к исходному контуру OSM. Внутри района
  // для линии логиста используем ту же точность, что у нарисованной зоны.
  if (entry.base && position(entry.base, lon, lat) !== 'boundary') eps = 1e-8;
  let inside = false;
  for (const poly of d.polygons) {
    for (const ring of poly) {
      for (let i = 1; i < ring.length; i++) {
        const [x,y] = ring[i-1], [u,v] = ring[i];
        if ((y > lat) !== (v > lat) && lon < x + (u - x) * (lat - y) / (v - y)) inside = !inside;
        if (lon < Math.min(x,u)-eps || lon > Math.max(x,u)+eps ||
          lat < Math.min(y,v)-eps || lat > Math.max(y,v)+eps) continue;
        const dx = u-x, dy = v-y;
        const t = Math.max(0, Math.min(1, ((lon-x)*dx + (lat-y)*dy) / (dx*dx + dy*dy || 1)));
        if (Math.hypot(lon-x-dx*t, lat-y-dy*t) <= eps) return 'boundary';
      }
    }
  }
  return inside ? 'inside' : 'outside';
}
module.exports = { get, forConfig, position };
