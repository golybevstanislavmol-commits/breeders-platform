// Геометрия для карты. polygon-clipping@0.15.7 взят из npm без изменений.
// SHA-256 UMD: 7f8619e84a86ce8dd400c9b50430e9c8cf8f26027b19eeb479f109f5c1a9d688
// Лицензии в vendor/polygon-clipping.LICENSE.md и vendor/polygon-clipping.Apache-2.0.txt.
(function () {
  'use strict';
  const node = typeof module !== 'undefined';
  const clipping = node ? require('./vendor/polygon-clipping.umd.min') : window.polygonClipping;
  const overlap = node ? require('./deliveryOverlap') : window.deliveryOverlap;
  let cache;

  function bounds(polygons) {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [outer] of polygons) for (const [x, y] of outer) {
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    }
    return box;
  }
  const separate = (a, b) => a[0] >= b[2] || b[0] >= a[2] || a[1] >= b[3] || b[1] >= a[3];

  function contour(id, points) {
    if (!Array.isArray(points) || points.length < 3) return null;
    const ring = [];
    let area = 0;
    for (const point of points) {
      if (!Array.isArray(point) || !point.every(Number.isFinite) || point.length !== 2) return null;
      const [x, y] = point;
      const last = ring[ring.length - 1];
      if (last) {
        area += (last[0] - ring[0][0]) * (y - ring[0][1]) - (last[1] - ring[0][1]) * (x - ring[0][0]);
      }
      ring.push([x, y]);
    }
    if (!area) return null;
    const [x, y] = ring[ring.length - 1];
    if (x !== ring[0][0] || y !== ring[0][1]) ring.push(ring[0]);
    const polygons = [[ring]];
    return { id, polygons, box: bounds(polygons) };
  }

  function prepare(outer, inner) {
    const rings = [outer, inner].filter(Boolean);
    let cuts = rings.slice();
    if (outer && inner && !separate(outer.box, inner.box)) {
      // Для вложенных колец достаточно один раз вычесть внешнее из районов.
      // Пока администратор рисует, кольца могут пересекаться произвольно.
      if (overlap(inner.polygons, outer.polygons[0][0]) === 'full') cuts = [outer];
      const band = clipping.difference(outer.polygons, inner.polygons);
      if (band.length) rings[0] = { id: outer.id, polygons: band, box: bounds(band) };
      else rings.shift();
    }
    return { cuts, rings, parts: new WeakMap() };
  }

  // Длинную цепочку, целиком лежащую с одной стороны рамки района,
  // можно заменить хордой. Внутри рамки граница и обход сохраняются.
  function localRing(ring, [west, south, east, north]) {
    const result = [];
    let previous = 0, last = 0;
    for (const p of ring) {
      const side = (p[0] < west ? 1 : p[0] > east ? 2 : 0) |
        (p[1] < south ? 4 : p[1] > north ? 8 : 0);
      if (side & last & previous) result[result.length - 1] = p;
      else {
        result.push(p);
        previous = last;
      }
      last = side;
    }
    return result;
  }

  function subtract(row, cuts) {
    const edges = [];
    const box = row.box || bounds(row.polygons);
    for (const cut of cuts) {
      if (separate(box, cut.box)) continue;
      const ring = cut.polygons[0][0];
      const type = overlap(row.polygons, ring);
      if (type === 'full') return null;
      if (type === 'partial') edges.push([localRing(ring, box)]);
    }
    if (!edges.length) return false;
    const polygons = clipping.difference(row.polygons, ...edges);
    return polygons.length ? { clipped: true, polygons, box: bounds(polygons) } : null;
  }

  function deliveryRings(rows, zones) {
    const outer = zones.find(z => z.id === 'mk-ckad')?.polygon;
    const inner = zones.find(z => z.id === 'mk-mkad')?.polygon;
    if (!(outer?.length >= 3 || inner?.length >= 3)) return { outside: rows, rings: [] };
    // build() возвращает свежие свойства рейсов для прежних контуров районов.
    // Кэшируем только геометрию, изменения координат сразу сбрасывают кэш.
    const key = JSON.stringify([outer, inner]);
    if (cache?.key !== key) cache = { key, ...prepare(contour('mk-ckad', outer), contour('mk-mkad', inner)) };
    const { cuts, rings, parts } = cache;
    if (!cuts.length) return { outside: rows, rings };
    const outside = [];
    for (const row of rows) {
      let part = parts.get(row.polygons);
      if (part === undefined) {
        part = subtract(row, cuts);
        parts.set(row.polygons, part);
      }
      if (part !== null) outside.push(part ? { ...row, ...part } : row);
    }
    return { outside, rings };
  }

  if (node) module.exports = deliveryRings;
  else window.deliveryRings = deliveryRings;
})();
