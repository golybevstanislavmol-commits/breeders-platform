// Общая геометрия для карты и проверки адреса. Районы уже обрезаны по кольцевым зонам.
(function () {
  'use strict';
  const node = typeof module !== 'undefined';
  const clipping = node ? require('./vendor/polygon-clipping.umd.min') : window.polygonClipping;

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

  function contour(polygon) {
    if (!Array.isArray(polygon) || polygon.length < 3 || !polygon.every(point =>
      Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))) {
      throw Error('Для разделения территории укажите хотя бы три точки контура.');
    }
    return [[...polygon, polygon[0]]];
  }

  function cut(row, mask) {
    try {
      const inside = clipping.intersection(row.polygons, mask);
      return { inside, outside:inside.length ? clipping.difference(row.polygons, mask) : row.polygons };
    } catch {
      throw Error('Не удалось разделить территорию. Проверьте границы контура.');
    }
  }

  function divide(row, polygon) {
    const { inside, outside } = cut(row, contour(polygon));
    if (!inside.length) throw Error('Внутри контура нет площади выбранной территории.');
    if (!outside.length) throw Error('Контур охватывает всю территорию. Оставьте часть снаружи.');
    const baseId = row.baseId ?? row.id;
    return [outside, inside].map(polygons => ({ ...row, baseId, polygons, box: bounds(polygons) }));
  }

  function deliveryParts(rows, splits = []) {
    if (!Array.isArray(splits)) throw Error('Проверьте список разделений районов.');
    if (!splits.length) return rows.slice();
    const parts = new Map(rows.map(row => [row.id, row]));
    if (parts.size !== rows.length) throw Error('Повторяются коды исходных территорий.');
    for (const split of splits) {
      const { id, parent, name, polygon } = split || {};
      if (typeof id !== 'string' || !id.trim() || parts.has(id)) {
        throw Error('Укажите уникальный код новой части территории.');
      }
      if (typeof name !== 'string' || !name.trim()) throw Error('Укажите название новой части территории.');
      if (!parts.has(parent)) throw Error('Не найдена территория для разделения. Проверьте границы и порядок разделений.');
      // Следующий контур применяется к остатку или ранее выделенной части.
      // Выход за границу родителя никогда не захватывает соседние районы.
      const [remainder, part] = divide(parts.get(parent), polygon);
      parts.set(parent, remainder);
      parts.set(id, { ...part, id, name });
    }
    return [...parts.values()];
  }

  deliveryParts.preview = function (rows, polygon) {
    const mask = contour(polygon), [west, south, east, north] = bounds([mask]);
    const whole = [], partial = [];
    for (const row of rows) {
      const [x0, y0, x1, y1] = row.box || bounds(row.polygons);
      if (x1 <= west || y1 <= south || x0 >= east || y0 >= north) continue;
      const { inside, outside } = cut(row, mask);
      if (!inside.length) continue;
      if (outside.length) partial.push({ row, polygons:inside });
      else whole.push(row);
    }
    return { whole, partial };
  };

  if (node) module.exports = deliveryParts;
  else window.deliveryParts = deliveryParts;
})();
