(function () {
  'use strict';
  const node = typeof module !== 'undefined';
  const { place, regionKey, words } = node ? require('./deliveryNames') : window.deliveryNames;
  const overlap = node ? require('./deliveryOverlap') : window.deliveryOverlap;
  const split = node ? require('./deliveryRings') : window.deliveryRings;
  const partition = node ? require('./deliveryParts') : window.deliveryParts;
  const ringNames = new Map([['mk-mkad','В пределах МКАД'], ['mk-ckad','От МКАД до ЦКАД']]);
  const isRing = id => ringNames.has(id);
  const districtType = /(?:^| )(?:городской округ|муниципальный (?:округ|район)|район|р-н|г о|м о)(?: |$)/;

  function indexDistricts(rows, plan) {
    const byName = new Map(), byId = new Map(), unqualified = new Map();
    function index(d, label, scope) {
      const key = place(label);
      if (!key) return;
      for (const [dict, term] of [[byName, regionKey(d.region)+'/'+key], [unqualified, key]]) {
        if (!dict.has(term)) dict.set(term, new Map());
        const values = dict.get(term);
        if (!values.has(d.id) || scope === 'district') values.set(d.id, scope);
      }
    }
    for (const d of rows) {
      byId.set(d.id, d);
      index(d, d.name, 'district');
      if (d.fias) index(d, d.fias, 'district');
      for (const s of d.places || []) index(d, s, 'city');
      if (['Москва', 'Санкт-Петербург', 'Севастополь'].includes(d.region)) index(d, d.region, 'city');
    }
    function lookup(rule) {
      const parts = rule.split('/');
      const key = place(parts.at(-1).replace(/^\s*(?:фиас|fias):\s*/i, ''));
      const items = parts.length === 2 ? byName.get(regionKey(parts[0])+'/'+key) : unqualified.get(key);
      if (!items) return [];
      return [...items].map(([id, scope]) => {
        const d = byId.get(id);
        const entire = scope === 'district' && (districtType.test(words(parts.at(-1))) ||
          (d.fias && key === words(d.fias)) || (/ский$/.test(key) && !(d.places || []).some(p => place(p) === key)));
        return { id, entire };
      });
    }
    // В исходном графике есть прежние названия районов. Используем связь с городом
    // только при отсутствии отдельного одноимённого района в том же регионе.
    for (const stop of plan.flatMap(z => z.cities)) {
      const items = lookup(stop.rule);
      if (items.length !== 1) continue;
      const d = byId.get(items[0].id);
      if (stop.districtRule && !lookup(stop.districtRule).length) index(d, stop.districtRule.split('/')[1], 'district');
      if (stop.aliasRule) index(d, stop.aliasRule.split('/')[1], 'city');
    }
    return { byId, lookup };
  }

  function build(catalog, zones, trial = false, splits = []) {
    const { byId, lookup } = catalog;
    const cut = split([...byId.values()], zones);
    const rows = partition(cut.outside, splits);
    const entries = new Map(rows.map(d => [d.id, { ...d, hits: [], omitted: [] }]));
    const children = new Map();
    for (const row of rows) {
      if (!row.baseId || row.id === row.baseId) continue;
      if (!children.has(row.baseId)) children.set(row.baseId, []);
      children.get(row.baseId).push(row.id);
    }
    // Текстовое правило продолжает действовать на обеих сторонах разреза.
    // Для нарисованного контура проверяем пересечение каждой части отдельно.
    const lookupParts = rule => lookup(rule).flatMap(hit => [hit,
      ...(children.get(hit.id) || []).map(id => ({ ...hit,id }))]);
    const rings = [];
    const unknown = [];
    for (const z of zones) {
      const simulated = trial && z.id === 'mk-ckad' && !z.active;
      const live = (z.active || simulated) && !!z.days.length;
      if (isRing(z.id)) {
        const part = cut.rings.find(row => row.id === z.id);
        if (part) rings.push({ ...part, ring:true, name:ringNames.get(z.id), region:'Москва и область',
          hits:[{ zone:z, live, simulated, full:true, reason:'ring', exception:!!z.exclude.length }] });
        continue;
      }
      const links = new Map(), exceptions = new Set(), excluded = new Set(), implicit = new Set();
      const rank = { city: 1, partial: 2, district: 3, polygon: 4, explicit: 5 };
      function add(id, reason, label) {
        if (reason !== 'explicit') implicit.add(id);
        const prev = links.get(id);
        if (!prev || rank[prev.reason] < rank[reason]) links.set(id, { reason, label });
      }
      let uncertain = false;
      for (const rule of z.exclude) {
        const matches = lookupParts(rule);
        if (!matches.length) uncertain = true;
        for (const { id, entire } of matches) (entire ? excluded : exceptions).add(id);
      }
      for (const rule of z.include) {
        const matches = lookupParts(rule);
        if (!matches.length) unknown.push({ zone:z, rule });
        for (const { id, entire } of matches) {
          add(id, entire ? 'district' : 'city', rule.split('/').at(-1).trim());
        }
      }
      for (const id of z.districts || []) add(id, 'explicit');
      if (z.polygon?.length >= 3) {
        for (const d of entries.values()) {
          const type = overlap(d.polygons, z.polygon);
          if (type !== 'none') add(d.id, type === 'full' ? 'polygon' : 'partial');
        }
      }
      const omitted = new Set(z.omitDistricts || []);
      for (const id of omitted) entries.get(id)?.omitted.push(z);
      for (const [id, link] of links) {
        const row = entries.get(id);
        if (!row || excluded.has(id) || omitted.has(id)) continue;
        const exception = uncertain || exceptions.has(id);
        const full = !exception && rank[link.reason] >= rank.district;
        row.hits.push({ zone:z, ...link, implicit:implicit.has(id) || !!z.include.length, exception, full, live, simulated });
      }
    }
    return { rows:[...entries.values()], unknown, rings };
  }

  function view(row, warehouse, day) {
    const hits = row.hits.filter(h => !warehouse || h.zone.warehouse === warehouse);
    const live = hits.filter(h => h.live);
    const routes = live.filter(h => !day || h.zone.days.includes(day));
    const days = [...new Set(live.flatMap(h => h.zone.days))].sort();
    const status = routes.some(h => h.full) ? 'full' : routes.length ? 'partial'
      : live.length ? 'other' : hits.length ? 'off' : 'empty';
    const omitted = (row.omitted || []).filter(z => !warehouse || z.warehouse === warehouse);
    return { ...row, hits, omitted, routes, days, status };
  }
  // Сохраняем видимость рейсов, назначенных логистом на соседний склад.
  function inScope(row, area, warehouse) {
    if (area && row.group !== area && row.region !== area) return false;
    return !warehouse || row.warehouse === warehouse || row.hits.some(h => h.zone.warehouse === warehouse) ||
      row.omitted?.some(z => z.warehouse === warehouse) || false;
  }
  const model = { indexDistricts, build, view, isRing, inScope };
  if (node) module.exports = model;
  else window.deliveryCoverageModel = model;
})();
