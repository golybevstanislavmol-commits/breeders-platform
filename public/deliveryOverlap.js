// Проекция карты в координатах [долгота, широта]. Ожидаются простые кольца
// GeoJSON, первое кольцо каждого полигона района — внешнее, остальные — отверстия.
(function () {
  'use strict';
  const INSIDE = 1, OUTSIDE = 2;
  const routes = new WeakMap();

  function bounds(ring) {
    if (!Array.isArray(ring) || ring.length < 3) return null;
    let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity, area = 0;
    const origin = ring[0];
    let a = origin;
    for (const b of ring) {
      if (!Array.isArray(b) || !Number.isFinite(b[0]) || !Number.isFinite(b[1])) return null;
      left = Math.min(left, b[0]);
      right = Math.max(right, b[0]);
      bottom = Math.min(bottom, b[1]);
      top = Math.max(top, b[1]);
      area += (a[0] - origin[0]) * (b[1] - origin[1]) - (a[1] - origin[1]) * (b[0] - origin[0]);
      a = b;
    }
    return area ? { left, bottom, right, top } : null;
  }

  function geometry(rings, box, includeHorizontal = false) {
    const edges = [];
    for (const ring of rings) {
      if (!Array.isArray(ring) || ring.length < 3) return null;
      let a = ring[ring.length - 1];
      for (const b of ring) {
        if (!Array.isArray(b) || !Number.isFinite(b[0]) || !Number.isFinite(b[1]) || !a) return null;
        if (includeHorizontal || a[1] !== b[1]) {
          const low = a[1] < b[1] ? a : b;
          const high = low === a ? b : a;
          edges.push({ x0: low[0], y0: low[1], x1: high[0], y1: high[1] });
        }
        a = b;
      }
    }
    edges.sort((a, b) => a.y0 - b.y0);
    return { edges, ...box };
  }

  // Один маршрут сверяется с сотнями районов. Редактор может менять координаты
  // на месте, поэтому перед повторным использованием сверяем снимок кольца.
  function prepare(ring) {
    const cached = routes.get(ring);
    if (cached && cached.xy.length === ring.length * 2) {
      let i = 0;
      while (i < ring.length && ring[i] && ring[i][0] === cached.xy[i * 2] && ring[i][1] === cached.xy[i * 2 + 1]) i++;
      if (i === ring.length) return cached;
    }
    const box = bounds(ring);
    const route = box && geometry([ring], box, true);
    if (route) {
      route.xy = new Float64Array(ring.length * 2);
      ring.forEach((p, i) => { route.xy[i * 2] = p[0]; route.xy[i * 2 + 1] = p[1]; });
      routes.set(ring, route);
    }
    return route;
  }

  function x(edge, y) {
    if (y === edge.y0) return edge.x0;
    if (y === edge.y1) return edge.x1;
    return edge.x0 + (edge.x1 - edge.x0) * ((y - edge.y0) / (edge.y1 - edge.y0));
  }

  // Между соседними уровнями вершин порядок сторон одного полигона неизменен.
  // Соседние пары пересечений дают его внутренние интервалы с учётом отверстий.
  function sweep(edges) {
    const active = [];
    let i = 0, next = -Infinity;
    function advance(y) {
      if (y < next) return next;
      next = Infinity;
      let n = 0;
      for (const e of active) {
        if (e.y1 > y) {
          active[n++] = e;
          next = Math.min(next, e.y1);
        }
      }
      active.length = n;
      while (i < edges.length && edges[i].y0 <= y) {
        const e = edges[i++];
        if (e.y1 > y) {
          active.push(e);
          next = Math.min(next, e.y1);
        }
      }
      if (i < edges.length) next = Math.min(next, edges[i].y0);
      if (active.length > 1) {
        const middle = (y + next) / 2;
        active.sort((a, b) => x(a, middle) - x(b, middle));
      }
      return next;
    }
    return { active, advance };
  }

  // Если ни одна сторона маршрута не заходит внутрь рамки района, достаточно
  // одного луча вправо, даже для сложного района с отверстиями. В сомнительных
  // случаях возвращаем 0 и переходим к сравнению самих полигонов.
  function classifyBox(box, route) {
    if (box.right <= route.left || box.left >= route.right ||
        box.top <= route.bottom || box.bottom >= route.top) return OUTSIDE;
    const y = (box.bottom + box.top) / 2;
    let inside = false;
    for (const edge of route.edges) {
      if (edge.y0 >= box.top) break;
      if (edge.y1 <= box.bottom || Math.max(edge.x0, edge.x1) <= box.left) continue;
      if (Math.min(edge.x0, edge.x1) < box.right) return 0;
      if (edge.y0 <= y && edge.y1 > y) inside = !inside;
    }
    return inside ? INSIDE : OUTSIDE;
  }

  function classify(district, route) {
    const a = sweep(district.edges), b = sweep(route.edges);
    const eps = 8 * Number.EPSILON * Math.max(1, Math.abs(route.left), Math.abs(route.right),
      Math.abs(district.left), Math.abs(district.right));
    let flags = 0, y = district.bottom;
    while (y < district.top && flags !== (INSIDE | OUTSIDE)) {
      const end = Math.min(a.advance(y), b.advance(y), district.top);
      for (let i = 0; i + 1 < a.active.length; i += 2) {
        const l0 = x(a.active[i], y), l1 = x(a.active[i], end);
        const r0 = x(a.active[i + 1], y), r1 = x(a.active[i + 1], end);
        if (r0 <= l0 + eps && r1 <= l1 + eps) continue;
        let covered = false;
        for (let j = 0; j + 1 < b.active.length; j += 2) {
          const u0 = x(b.active[j], y), u1 = x(b.active[j], end);
          const v0 = x(b.active[j + 1], y), v1 = x(b.active[j + 1], end);
          if (v0 <= u0 + eps && v1 <= u1 + eps) continue;
          // Границы интервалов линейны. Нет общей площади только если один
          // интервал остаётся слева от другого на ОБОИХ концах полосы.
          // Так обнаруживается даже узкое пересечение крест-накрест.
          if ((r0 <= u0 + eps && r1 <= u1 + eps) || (v0 <= l0 + eps && v1 <= l1 + eps)) continue;
          flags |= INSIDE;
          if (u0 <= l0 + eps && u1 <= l1 + eps && v0 >= r0 - eps && v1 >= r1 - eps) {
            covered = true;
            break;
          }
        }
        if (!covered) flags |= OUTSIDE;
      }
      y = end;
    }
    return flags;
  }

  function deliveryOverlap(multiPolygon, ring) {
    if (!Array.isArray(multiPolygon) || !Array.isArray(ring) || ring.length < 3) return 'none';
    const route = prepare(ring);
    if (!route) return 'none';
    let flags = 0;
    for (const polygon of multiPolygon) {
      const box = Array.isArray(polygon) && bounds(polygon[0]);
      if (!box) continue;
      const fast = classifyBox(box, route);
      if (fast) flags |= fast;
      else {
        const district = geometry(polygon, box);
        if (district) flags |= classify(district, route);
      }
      if (flags === (INSIDE | OUTSIDE)) return 'partial';
    }
    return flags === INSIDE ? 'full' : 'none';
  }

  if (typeof window !== 'undefined') window.deliveryOverlap = deliveryOverlap;
  if (typeof module !== 'undefined') module.exports = deliveryOverlap;
})();
