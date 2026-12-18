const districts = require('./districts');
const overlap = require('../../public/deliveryOverlap');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// Один и тот же файл для новой настройки, восстановления в редакторе и выгрузки.
const ckadFile = 'ckad-a113-v381.geojson';
const ckad = JSON.parse(readFileSync(join(__dirname, '../../public', ckadFile), 'utf8'));

const mkadFile = 'mkad.geojson';
const mkad = JSON.parse(readFileSync(join(__dirname, '../../public', mkadFile), 'utf8'));

const warehouses = ['Москва', 'Санкт-Петербург', 'Краснодар'];
const mo = 'Московская';
const weekdays = { 2: 'Вторник', 3: 'Среда', 4: 'Четверг' };

// День, номер рейса и остановки [область, город, район?, прежнее название города?].
// Район указываем отдельно, так как его название не всегда выводится из названия города.
const routes = [
  [2, 1, ['Нижегородская', 'Нижний Новгород'], ['Нижегородская', 'Дзержинск'],
    ['Владимирская', 'Владимир'], [mo, 'Павловский Посад', 'Павлово-Посадский']],
  [2, 2, [mo, 'Михнево'], [mo, 'Ступино', 'Ступинский'], [mo, 'Кашира', 'Каширский'],
    ['Тульская', 'Венёв', 'Венёвский'], ['Тульская', 'Новомосковск', 'Новомосковский'],
    ['Тульская', 'Кимовск', 'Кимовский']],
  [2, 3, [mo, 'Коломна', 'Коломенский'], [mo, 'Воскресенск', 'Воскресенский'],
    [mo, 'Луховицы', 'Луховицкий'], ['Рязанская', 'Рязань', 'Рязанский']],
  [3, 1, ['Калужская', 'Обнинск'], ['Калужская', 'Калуга'], ['Калужская', 'Людиново', 'Людиновский'],
    ['Брянская', 'Брянск', 'Брянский'], [mo, 'Наро-Фоминск', 'Наро-Фоминский']],
  [3, 2, [mo, 'Истра', 'Истринский'], [mo, 'Волоколамск', 'Волоколамский'],
    [mo, 'Шаховская', 'Шаховской'], ['Тверская', 'Ржев', 'Ржевский']],
  [3, 3, [mo, 'Яхрома'], [mo, 'Дмитров', 'Дмитровский'], [mo, 'Дубна'],
    ['Тверская', 'Кимры', 'Кимрский'], [mo, 'Талдом', 'Талдомский']],
  [4, 1, [mo, 'Чехов', 'Чеховский'], [mo, 'Серпухов', 'Серпуховский'], ['Тульская', 'Тула'],
    ['Орловская', 'Орёл', 'Орловский'], ['Курская', 'Курск', 'Курский']],
  [4, 2, [mo, 'Можайск', 'Можайский'], ['Смоленская', 'Гагарин', 'Гагаринский'],
    ['Смоленская', 'Вязьма', 'Вяземский'], ['Смоленская', 'Смоленск', 'Смоленский']],
  [4, 3, [mo, 'Солнечногорск', 'Солнечногорский'], [mo, 'Клин', 'Клинский'],
    ['Тверская', 'Тверь'], ['Тверская', 'Торжок', 'Торжокский']],
  [4, 4, [mo, 'Сергиев Посад', 'Сергиево-Посадский'],
    ['Ярославская', 'Переславль-Залесский', 'Переславский'], ['Ярославская', 'Ростов Великий', 'Ростовский', 'Ростов'],
    ['Ярославская', 'Ярославль', 'Ярославский'], ['Костромская', 'Кострома', 'Костромской'],
    ['Ивановская', 'Иваново', 'Ивановский']],
];

// Исходный график служит и для начального заполнения, и для сверки черновика.
function regionalPlan() {
  return routes.map(([day, number, ...stops]) => ({
    id: `mk-${day}-${number}`, day,
    name: `${weekdays[day]} · маршрут №${number} · ${stops[0][1]} — ${stops.at(-1)[1]}`,
    cities: stops.map(([region, name, district, alias]) => {
      const area = `${region} область / `;
      return { name, rule: area + name, districtRule: district ? area + district + ' район' : '',
        aliasRule: alias ? area + alias : '' };
    }),
  }));
}

function initialConfig() {
  const zones = regionalPlan().map(({ id, name, day, cities }) => ({
    id, name,
    warehouse: 'Москва', active: true, days: [day],
    include: cities.flatMap(c => [c.rule, c.districtRule, c.aliasRule].filter(Boolean)),
  }));
  const daily = { warehouse: 'Москва', days: [1, 2, 3, 4, 5, 6, 7], active: true, cutoff: '14:00' };
  zones.unshift(
    { ...daily, id: 'mk-mkad', name: 'В пределах МКАД', priority: 200, polygon: mkad.geometry.coordinates[0] },
    { ...daily, id: 'mk-ckad', name: 'От МКАД до ЦКАД', priority: 100, polygon: ckad.geometry.coordinates[0] },
  );
  zones.push(
    { id: 'spb', name: 'Санкт-Петербург', warehouse: 'Санкт-Петербург', active: false, include: ['Санкт-Петербург'] },
    { id: 'krd', name: 'Краснодар', warehouse: 'Краснодар', active: false, include: ['Краснодарский край / Краснодар'] },
  );
  return normalize({ enabled: false, zones });
}

function check(condition, message) {
  if (!condition) throw Error(message);
}

function list(value = [], limit, label) {
  check(Array.isArray(value) && value.length <= limit, `${label} должны быть списком до ${limit} элементов.`);
  return value;
}

function cleanText(value, limit, label) {
  check(typeof value === 'string' && !/[\u0000-\u001f\u007f]/.test(value), `Проверьте поле «${label}».`);
  const text = value.trim().replace(/\s+/g, ' ');
  check(text && text.length <= limit, `Поле «${label}» должно содержать от 1 до ${limit} символов.`);
  return text;
}

function rules(value) {
  const result = list(value, 500, 'Адреса').map(item => {
    const parts = cleanText(item, 200, 'Адрес').split('/').map(s => s.trim());
    check(parts.length <= 2 && parts.every(Boolean), 'Укажите населённый пункт, район, код ФИАС или «Область / Город».');
    return cleanText(parts.join(' / '), 200, 'Адрес');
  });
  return [...new Set(result)];
}

function amount(value, label, nullable = true) {
  if (nullable && value == null) return null;
  check(Number.isFinite(value) && value >= 0 && value <= 9999999.99 &&
    Math.round(value * 100) / 100 === value,
    `Поле «${label}» должно содержать сумму от 0 до 9 999 999,99 ₽ с точностью до копейки.`);
  return value;
}

function dates(value) {
  const result = new Set();
  for (const date of list(value, 366, 'Даты')) {
    check(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith('0000') &&
      Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date,
      'Укажите существующие даты в формате ГГГГ-ММ-ДД.');
    result.add(date);
  }
  return [...result].sort();
}

function side(a, b, point) {
  const cross = (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]);
  return Math.abs(cross) < 1e-12 ? 0 : Math.sign(cross);
}

function overlaps(a, b, c, d) {
  return Math.max(a, b) >= Math.min(c, d) && Math.max(c, d) >= Math.min(a, b);
}

function intersects(a, b, c, d) {
  return overlaps(a[0], b[0], c[0], d[0]) && overlaps(a[1], b[1], c[1], d[1]) &&
    side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0;
}

function boundary(value) {
  const points = list(value, 2501, 'Точки границы').map(point => {
    check(Array.isArray(point) && point.length === 2 && point.every(Number.isFinite) &&
      Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 90, 'Укажите долготу и широту каждой точки границы.');
    return [...point];
  });
  if (!points.length) return points;
  if (points.length > 1 && String(points.at(-1)) === String(points[0])) points.pop();
  const n = points.length;
  check(n <= 2500, 'В контуре может быть до 2500 точек.');
  check(n >= 3 && new Set(points.map(String)).size === n, 'Нужно минимум три точки границы без повторов.');
  const edges = [];
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n], c = points[(i + 2) % n];
    // Соседние стороны соединяются в вершине, но не должны идти обратно по той же прямой.
    check(side(a, b, c) || (a[0] - b[0]) * (c[0] - b[0]) + (a[1] - b[1]) * (c[1] - b[1]) < 0,
      'Соседние стороны границы накладываются друг на друга.');
    edges.push({ i, a, b, left: Math.min(a[0], b[0]), right: Math.max(a[0], b[0]) });
  }
  // Для длинных контуров проверяем только рёбра с пересечением по долготе.
  edges.sort((a, b) => a.left - b.left);
  for (let i = 0; i < n; i++) {
    const edge = edges[i];
    for (let j = i + 1; j < n && edges[j].left <= edge.right; j++) {
      const other = edges[j], gap = Math.abs(edge.i - other.i);
      if (gap === 1 || gap === n - 1) continue;
      check(!intersects(edge.a, edge.b, other.a, other.b), 'Граница зоны пересекает саму себя.');
    }
  }
  return points;
}

function normalizeSplits(value) {
  const ids = new Set();
  let total = 0;
  const splits = list(value, 100, 'Разделения районов').map((part, i) => {
    try {
      const { id, parent } = part || {};
      check(typeof id === 'string' && /^part-[a-zA-Z0-9-]{1,55}$/.test(id) && !ids.has(id),
        'Укажите уникальный код части района.');
      check(typeof parent === 'string' && (ids.has(parent) || districts.get(parent)),
        'Разделить можно только район или уже созданную часть.');
      const name = cleanText(part.name, 120, 'Название части района');
      const polygon = boundary(list(part.polygon, 501, 'Точки разделения'));
      check(polygon.length >= 3 && polygon.length <= 500, 'Для разделения нужно от 3 до 500 точек.');
      total += polygon.length;
      check(total <= 10000, 'Сократите общее число точек разделения до 10 000.');
      ids.add(id);
      return { id, parent, name, polygon };
    } catch (error) {
      throw Error(`Разделение №${i + 1}. ${error.message}`);
    }
  });
  return { splits, ids };
}

function normalizeZone(zone, partIds) {
  check(zone && typeof zone === 'object' && !Array.isArray(zone), 'Проверьте описание зоны доставки.');
  const { id, warehouse, active = false, priority = 10, cutoff = '14:00', min = 0 } = zone;
  check(typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$/.test(id),
    'Код зоны должен содержать от 1 до 64 латинских букв, цифр или дефисов и начинаться с буквы или цифры.');
  const name = cleanText(zone.name, 120, 'Название маршрута');
  check(warehouses.includes(warehouse), 'Выберите склад зоны доставки.');
  check(typeof active === 'boolean', 'Проверьте признак активности зоны.');
  check(Number.isInteger(priority) && Math.abs(priority) <= 10000, 'Приоритет должен быть целым числом от −10 000 до 10 000.');
  check(typeof cutoff === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(cutoff),
    'Укажите время окончания приёма заказов в формате ЧЧ:ММ.');
  const days = [...new Set(list(zone.days, 7, 'Дни недели'))];
  check(days.every(day => Number.isInteger(day) && day >= 1 && day <= 7), 'Дни недели задаются числами от 1 до 7.');
  days.sort((a, b) => a - b);
  const include = rules(zone.include), exclude = rules(zone.exclude), polygon = boundary(zone.polygon);
  function districtIds(input) {
    const ids = [...new Set(list(input, 1000 + partIds.size, 'Районы'))];
    check(ids.every(key => typeof key === 'string' && (partIds.has(key) || districts.get(key))),
      'Неизвестный район или часть. Обновите карту.');
    return ids;
  }
  const assigned = districtIds(zone.districts);
  const omitted = districtIds(zone.omitDistricts);
  const omitSet = new Set(omitted);
  check(!assigned.some(id => omitSet.has(id)), 'Один район нельзя одновременно добавить в рейс и исключить из него.');
  const ring = id === 'mk-ckad' ? 'ЦКАД' : id === 'mk-mkad' ? 'МКАД' : '';
  if (ring) {
    check(!assigned.length && !omitted.length, 'Для ' + ring + ' используется только контур.');
    check(!include.length, 'Для ' + ring + ' оставьте поле «Куда доставляем» пустым. Зону задаёт граница на карте.');
  }
  if (active) {
    check(days.length, 'Выберите дни доставки.');
    check(!ring || polygon.length, 'Перед включением ' + ring + ' укажите границу зоны на карте.');
    check(include.length || polygon.length || assigned.length, 'Укажите адреса или границу зоны на карте.');
  }
  const closed = dates(zone.closed), extra = dates(zone.extra);
  check(!closed.some(day => extra.includes(day)), 'Дата не может быть одновременно выходным и дополнительным рейсом.');
  return {
    id, name, warehouse, active, priority, days, cutoff,
    price: amount(zone.price, 'Цена доставки'),
    min: amount(min, 'Минимальная сумма заказа', false),
    freeFrom: amount(zone.freeFrom, 'Бесплатно от'),
    include, exclude, polygon, closed, extra,
    ...(assigned.length ? { districts: assigned } : {}),
    ...(omitted.length ? { omitDistricts: omitted } : {}),
  };
}

function normalize(config) {
  check(config && typeof config === 'object' && !Array.isArray(config), 'Проверьте настройки доставки.');
  const { enabled = false } = config;
  check(typeof enabled === 'boolean', 'Проверьте признак включения доставки.');
  check(Array.isArray(config.zones) && config.zones.length <= 100, 'Укажите список из не более чем 100 зон.');
  const { splits, ids: partIds } = normalizeSplits(config.splits);
  const ids = new Set();
  const zones = config.zones.map((zone, i) => {
    try {
      const result = normalizeZone(zone, partIds);
      check(!ids.has(result.id), 'Коды зон не должны повторяться.');
      ids.add(result.id);
      return result;
    } catch (error) {
      throw Error(`Зона №${i + 1}. ${error.message}`);
    }
  });
  const inner = zones.find(z => z.id === 'mk-mkad')?.polygon;
  const outer = zones.find(z => z.id === 'mk-ckad')?.polygon;
  if (inner?.length && outer?.length) {
    check(overlap([[inner]], outer) === 'full', 'Граница МКАД должна находиться внутри ЦКАД.');
  }
  // В настройках хранятся только контуры разрезов. Проверяем, что после
  // вычитания кольцевых зон каждый из разрезов даёт две реальные части.
  if (splits.length) districts.forConfig({ zones, splits });
  return { enabled, zones, ...(splits.length ? { splits } : {}) };
}

const initial = initialConfig();
const initialRevision = createHash('sha256').update(JSON.stringify(initial)).digest('hex');
async function current(db, lock = false) {
  // При первом оформлении строка может отсутствовать и FOR SHARE ещё нечего блокировать.
  // В транзакции заказа защищаемся также от первого INSERT из админки.
  if (lock) await db.query('SELECT pg_advisory_xact_lock_shared(915345, 1)');
  const { rows: [row] } = await db.query(`SELECT value, extract(epoch FROM updated_at)::text AS version
    FROM settings WHERE key='delivery_zones'${lock ? ' FOR SHARE' : ''}`);
  const revision = row ? createHash('sha256').update(String(row.version)).update('\0').update(row.value).digest('hex')
    : initialRevision;
  return { row, revision };
}

// Строку настроек каждый раз читаем из БД, включая блокировку при оформлении.
// Повторное чтение той же версии не требует попарной проверки всех отрезков границ.
let lastValidated;
async function load(db, lock = false) {
  const { row, revision } = await current(db, lock);
  if (!row) return { config: structuredClone(initial), revision };
  if (lastValidated?.revision !== revision) {
    let saved;
    try { saved = JSON.parse(row.value); }
    catch { throw Error('Не удалось прочитать сохранённые настройки доставки.'); }
    lastValidated = { config: normalize(saved), revision };
  }
  return structuredClone(lastValidated);
}

async function save(db, config, revision) {
  const value = JSON.stringify(normalize(config));
  const before = await current(db);
  if (before.revision !== revision) return false;
  const result = before.row
    ? await db.query(`UPDATE settings SET value=$1, updated_at=now()
        WHERE key='delivery_zones' AND value IS NOT DISTINCT FROM $2
        AND extract(epoch FROM updated_at)::text=$3`, [value, before.row.value, before.row.version])
    : await db.query(`INSERT INTO settings (key, value)
        SELECT 'delivery_zones', $1 FROM pg_advisory_xact_lock(915345, 1)
        ON CONFLICT DO NOTHING`, [value]);
  return result.rowCount === 1;
}

function ckadTemplate() {
  return structuredClone(initial.zones.find(z => z.id === 'mk-ckad'));
}

function mkadTemplate() {
  return structuredClone(initial.zones.find(z => z.id === 'mk-mkad'));
}

module.exports = { load, save, normalize, regionalPlan, ckadFile, ckadTemplate, mkadFile, mkadTemplate };
