// Один и тот же список полигонов для карты и проверки дома на сервере.
// Источник и формат — scripts/pack-districts.py, © OpenStreetMap contributors, ODbL 1.0.
(function () {
  'use strict';
  function decode(text, box) {
    const points = [], cursor = [0, 0];
    let i = 0;
    while (i < text.length) {
      for (let axis = 0; axis < 2; axis++) {
        let n = 0, shift = 0, next;
        do {
          next = text.charCodeAt(i++) - 63;
          if (!(next >= 0 && next < 64) || shift > 25) throw new Error('district');
          n |= (next & 31) << shift;
          shift += 5;
        } while (next >= 32);
        cursor[axis] += (n >>> 1) ^ -(n & 1);
      }
      const x = cursor[0] / 1e5, y = cursor[1] / 1e5;
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
      points.push([x, y]);
    }
    if (points.length < 3) throw new Error('district');
    points.push(points[0]);
    return points;
  }

  function unpack({ rings, ...row }, region) {
    const box = [180, 90, -180, -90];
    const polygons = rings.map(p => p.map(r => decode(r, box)));
    return { ...row, region, box, polygons };
  }
  // Склад планирования есть и у районов, для которых ещё не создано рейсов.
  unpack.territories = ({ regions, groups }) =>
    Object.entries(groups).flatMap(([group, { warehouse, codes }]) =>
      codes.map(code => ({ code, region:regions[code], group, warehouse })));

  if (typeof module !== 'undefined') module.exports = unpack;
  else window.unpackDistrict = unpack;
})();
