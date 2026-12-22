const districts = require('./districts');
const { cents } = require('../money');

const DAY = 86400000;
const MSK = 3 * 3600000;
const iso = time => new Date(time).toISOString().slice(0, 10);

function nextDates(zone, now) {
  const [hours, minutes] = (zone.cutoff || '14:00').split(':').map(Number);
  const local = now.getTime() + MSK;
  const today = Math.floor(local / DAY) * DAY;
  // В сам момент отсечки завтрашний рейс уже закрыт.
  const first = today + (local - today < (hours * 60 + minutes) * 60000 ? DAY : 2 * DAY);
  const closed = new Set(zone.closed);
  const days = new Set(zone.days);
  const choices = new Set();
  // Каждая закрытая дата может убрать не более одного еженедельного рейса.
  for (let i = 0; days.size && choices.size < 3 && i < 7 * (closed.size + 3); i++) {
    const time = first + i * DAY;
    if (days.has(new Date(time).getUTCDay() || 7) && !closed.has(iso(time))) choices.add(iso(time));
  }
  const start = iso(first);
  for (const date of zone.extra || []) if (date >= start && !closed.has(date)) choices.add(date);
  return [...choices].sort().slice(0, 3);
}

const { words, place, region, regionKey, street } = require('../../public/deliveryNames');
const identifier = s => String(s || '').trim().toLowerCase().replace(/^(?:фиас|fias):\s*/, '');
const fiasId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function needsFias(config) {
  return config.zones.some(zone => zone.active && [zone.include, zone.exclude].some(list =>
    list?.some(rule => fiasId.test(identifier(rule.split('/').at(-1))))));
}

function locality(address) {
  // city бывает составным, например «Московская область, Коломенский г.о., с Пески».
  // Поле улицы не участвует в подборе района или города.
  const names = new Set();
  const ids = new Set([address.regionId, address.areaId, address.cityId, address.settlementId].map(identifier).filter(Boolean));
  let subject = regionKey(address.region);
  for (const part of String(address.city || '').split(/[,;/]/)) {
    const name = words(part);
    if (!name || name === 'россия') continue;
    if (street.test(name)) break;
    const label = region(name);
    if (/(?: область| край| автономный округ)$|^республика /.test(label)) {
      if (subject && subject !== regionKey(label)) return null;
      subject = regionKey(label);
    } else {
      names.add(place(name));
    }
  }
  for (const field of [address.area, address.settlement]) {
    if (field && !street.test(words(field))) names.add(place(field));
  }
  names.delete('');
  return { names, ids, subject };
}

function matches(list, location, missing) {
  return (list || []).some(rule => {
    const parts = rule.split('/');
    if (parts.length > 2) return false;
    const name = parts.at(-1).trim();
    const id = identifier(name);
    const byId = location.ids.has(id);
    if (!byId && (fiasId.test(id) || !location.names.has(place(name)))) return false;
    if (parts.length === 1) return true;
    const subject = regionKey(parts[0]);
    if (!location.subject && subject) missing.set(subject, { label: parts[0].trim(), name: byId ? '' : name });
    return !!subject && location.subject === subject;
  });
}

function regionHint(missing) {
  const choices = [...missing.values()];
  if (choices.length > 1) {
    return 'Укажите один из подходящих регионов — ' + choices.map(o => o.label).join(', ') + '.';
  }
  const { label, name } = choices[0];
  return name ? 'Укажите регион, например «' + label + ', ' + name + '».'
    : 'Укажите регион доставки — ' + label + '.';
}

function coordinate(value, limit) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
  return Math.abs(Number(value)) <= limit ? Number(value) : null;
}

// Пересечения горизонтального луча с рёбрами. Вершина учитывается только
// на одном конце ребра. Точка на самом ребре требует согласования.
function position(polygon, lon, lat) {
  const eps = 1e-8;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [x, y] = polygon[j], [u, v] = polygon[i];
    if (lon >= Math.min(x, u) - eps && lon <= Math.max(x, u) + eps &&
        lat >= Math.min(y, v) - eps && lat <= Math.max(y, v) + eps &&
        Math.abs((lon - x) * (v - y) - (lat - y) * (u - x)) <= eps * Math.hypot(u - x, v - y)) {
      return 'boundary';
    }
    if ((y > lat) !== (v > lat) && lon < x + (u - x) * (lat - y) / (v - y)) inside = !inside;
  }
  return inside ? 'inside' : 'outside';
}

function manual(reason) {
  return { matched: false, zoneId: '', warehouse: '', route: '', price: 0,
    min: 0, freeFrom: null, belowMinimum: false, dates: [], reason };
}

function quote(config, address = {}, goods = 0, now = new Date()) {
  address ||= {};
  const location = locality(address);
  if (!location) return manual('Уточните регион доставки.');
  const lon = coordinate(address.lon, 180), lat = coordinate(address.lat, 90);
  const exact = address.exact === true && lon !== null && lat !== null;
  const zones = config?.zones || [];
  const inner = zones.find(z => z.id === 'mk-mkad');
  const outer = zones.find(z => z.id === 'mk-ckad');
  // Сначала вырезаем две самостоятельные территории. Отключение, исключение
  // или иной тариф внутри кольца не должны отдавать адрес районному рейсу.
  if (inner?.polygon?.length >= 3) {
    if (exact) {
      for (const ring of [inner, outer]) {
        if (!ring?.polygon?.length) continue;
        const hit = position(ring.polygon, lon, lat);
        if (hit === 'boundary') return manual('Адрес на границе зон. Дату доставки согласует менеджер.');
        if (hit !== 'inside') continue;
        const exclusions = new Map();
        if (matches(ring.exclude, location, exclusions)) {
          return manual('Адрес исключён из зоны. Дату доставки согласует менеджер.');
        }
        if (exclusions.size) return manual(regionHint(exclusions));
        return quoteZone(ring, goods, now);
      }
    } else if (location.subject === 'москва' || location.subject === 'московская' ||
        location.names.has('москва')) {
      return manual('Для выбора зоны относительно МКАД и ЦКАД нужны точные координаты дома.');
    }
  }
  const options = [], uncertain = [];
  let borderPriority = -Infinity;
  const missing = new Map();
  const district = districts.forConfig({ zones, splits: config?.splits });
  // Флаг включения проверяет оформление. Администратор может рассчитать черновик.
  for (const zone of zones) {
    if (exact && inner?.polygon?.length >= 3 && (zone === inner || zone === outer)) continue;
    if (!zone.active) continue;
    const exclusions = new Map();
    if (matches(zone.exclude, location, exclusions)) continue;
    // Удаление территории относится только к этому рейсу и имеет приоритет
    // над текстом, контуром и назначением по ID. Проверяем до выбора тарифа.
    let omit = 'outside';
    for (const id of zone.omitDistricts || []) {
      const d = district(id);
      if (!d) return manual('Проверьте границы района.');
      if (!exact) {
        if (!location.subject || regionKey(d.region) === location.subject) {
          omit = 'unknown';
          break;
        }
      } else {
        const hit = districts.position(d, lon, lat);
        if (hit === 'inside') { omit = hit; break; }
        if (hit === 'boundary') omit = hit;
      }
    }
    if (omit === 'inside') continue;
    let inside = false;
    if (zone.polygon?.length >= 3) {
      if (exact) {
        const hit = position(zone.polygon, lon, lat);
        if (hit === 'boundary') return manual('Адрес на границе зон. Дату доставки согласует менеджер.');
        inside = hit === 'inside';
      } else {
        uncertain.push(zone);
      }
    }
    if (!inside && zone.districts?.length) {
      for (const id of zone.districts) {
        const d = district(id);
        if (!d) return manual('Проверьте границы района.');
        if (!exact) {
          if (!location.subject || regionKey(d.region) === location.subject) {
            uncertain.push(zone);
            break;
          }
          continue;
        }
        const hit = districts.position(d, lon, lat);
        if (hit === 'boundary') {
          borderPriority = Math.max(borderPriority, zone.priority || 0);
          continue;
        }
        if (hit === 'inside') {
          inside = true;
          break;
        }
      }
    }
    if (inside || matches(zone.include, location, missing)) {
      if (omit === 'boundary') borderPriority = Math.max(borderPriority, zone.priority || 0);
      else options.push({ zone, inside, priority: zone.priority || 0, exclusions, needsPoint: omit === 'unknown' });
    }
  }
  options.sort((a, b) => Number(b.inside) - Number(a.inside) || b.priority - a.priority);
  const [first, second] = options;
  if (borderPriority !== -Infinity && (!first?.inside || first.priority <= borderPriority)) {
    return manual('Адрес рядом с границей района. Дату доставки согласует менеджер.');
  }
  if (!first && missing.size) return manual(regionHint(missing));
  if (!first) return manual('Маршрут для адреса не определён. Дату доставки согласует менеджер.');
  if (first.exclusions.size) return manual(regionHint(first.exclusions));
  if (first.needsPoint) return manual('Для проверки исключённой территории нужны точные координаты дома.');
  if (second && first.inside === second.inside && first.priority === second.priority) {
    return manual('Для адреса подходят несколько маршрутов. Дату доставки согласует менеджер.');
  }
  const { zone } = first;
  if (uncertain.some(other => {
    if (other === zone) return false;
    // У московского склада есть рейсы в соседние регионы, куда ЦКАД не заходит.
    if ((other.id === 'mk-ckad' || other.id === 'mk-mkad') && location.subject) {
      return location.subject === 'москва' || location.subject === 'московская';
    }
    return other.districts?.length || other.warehouse === zone.warehouse;
  })) return manual('Для выбора маршрута нужны точные координаты. Дату доставки согласует менеджер.');

  return quoteZone(zone, goods, now);
}

function quoteZone(zone, goods, now = new Date()) {
  if (!zone?.active) return manual('Маршрут недоступен. Дату доставки согласует менеджер.');
  const { id, name, warehouse, min = 0, freeFrom = null } = zone;
  const total = cents(goods);
  const price = freeFrom != null && total >= cents(freeFrom) ? 0 : (zone.price ?? 0);
  const dates = nextDates(zone, now);
  return { matched: true, warehouse, zoneId: id, route: name, price, min, freeFrom,
    belowMinimum: total < cents(min), dates, reason: dates.length ? '' : 'Дату доставки согласует менеджер.' };
}

module.exports = { quote, quoteZone, needsFias };
