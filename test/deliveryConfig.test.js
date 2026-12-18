const test = require('node:test');
const assert = require('node:assert/strict');
const { load, save, normalize, regionalPlan, ckadTemplate } = require('../src/delivery/config');
const { quote } = require('../src/delivery/engine');

const zone = {
  id: 'm-1', name: 'Запад', warehouse: 'Москва', active: true,
  days: [2], include: ['Московская область / Истра'],
};
const config = { enabled: true, zones: [zone] };
const one = overrides => normalize({ zones: [{ ...zone, ...overrides }] }).zones[0];

// Один снимок на SELECT. Два параллельных save получают одну и ту же исходную ревизию.
function settings(initialValue) {
  let version = 0;
  let row = initialValue === undefined ? undefined : { value: initialValue, version: '0' };
  const queries = [];
  return {
    queries,
    async query(sql, params) {
      queries.push(sql);
      if (sql.startsWith('SELECT pg_advisory_xact_lock_shared')) return { rows: [] };
      assert.match(sql, /'delivery_zones'/);
      if (sql.startsWith('SELECT')) return { rows: row ? [row] : [] };
      if (sql.startsWith('INSERT')) {
        assert.match(sql, /ON CONFLICT DO NOTHING/);
        assert.match(sql, /pg_advisory_xact_lock\(/);
        if (row) return { rowCount: 0 };
      } else {
        assert.match(sql, /^UPDATE settings .*WHERE .*value IS NOT DISTINCT FROM \$2.*updated_at.*\$3/s);
        if (row.value !== params[1] || row.version !== params[2]) return { rowCount: 0 };
      }
      row = { version: String(++version), value: params[0] };
      return { rowCount: 1 };
    },
  };
}

test('Черновик выключен. Из Москвы 10 рейсов в 47 городов, с областями и районами', async () => {
  const db = settings();
  const { config: draft, revision } = await load(db);
  assert.match(revision, /^[a-f0-9]{64}$/);
  assert.equal(draft.enabled, false);
  assert.equal(draft.zones.length, 14);
  const routes = draft.zones.filter(z => z.active && z.include.length);
  assert.equal(routes.length, 10);
  assert.deepEqual(routes.map(z => z.days), [[2], [2], [2], [3], [3], [3], [4], [4], [4], [4]]);
  assert.ok(routes.every(z => z.warehouse === 'Москва' && z.cutoff === '14:00' && z.priority === 10));
  assert.ok(routes.every(z => z.price === null && z.min === 0 && z.freeFrom === null));
  const rules = routes.flatMap(z => z.include);
  assert.ok(rules.every(s => s.includes(' область / ')));
  const towns = rules.filter(s => !s.endsWith(' район') && s !== 'Ярославская область / Ростов');
  assert.equal(towns.length, 47);
  assert.equal(new Set(towns).size, 47);
  const west = routes.find(z => z.id === 'mk-3-2');
  assert.ok(west.include.includes('Московская область / Истра'));
  assert.ok(west.include.includes('Московская область / Истринский район'));
  assert.ok(west.include.includes('Тверская область / Ржев'));
  assert.ok(rules.includes('Ярославская область / Ростов Великий'));
  assert.ok(rules.includes('Ярославская область / Ростов'));
  assert.ok(rules.includes('Тульская область / Новомосковск'));
  const inactive = draft.zones.filter(z => !z.active);
  assert.deepEqual(inactive.map(z => z.warehouse), ['Санкт-Петербург', 'Краснодар']);
  const inner = draft.zones.find(z => z.id === 'mk-mkad');
  assert.equal(inner.active,true);
  assert.equal(inner.priority,200);
  assert.deepEqual(inner.days,[1,2,3,4,5,6,7]);
  const ring = draft.zones.find(z => z.id === 'mk-ckad');
  assert.equal(ring.priority, 100);
  assert.equal(ring.polygon.length, 2200);
  assert.deepEqual(ring.days, [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(ring.active,true);
  assert.doesNotThrow(() => normalize(draft));
  ring.polygon = [];
  assert.throws(() => normalize(draft), /ЦКАД/);
  assert.equal((await load(db)).config.zones.find(z => z.id === ring.id).active, true);
  assert.ok(db.queries.every(sql => sql.startsWith('SELECT')));
});

test('Контур ЦКАД доступен в черновике, учитывает обе стороны дороги и не перезаписывает правки', async () => {
  const db = settings();
  const { config: draft, revision } = await load(db);
  const route = draft.zones.find(z => z.id === 'mk-ckad');
  const check = (lon, lat, time = '10:59:59') => quote(draft, {lon, lat, exact:true}, 0, new Date('2026-12-18T' + time + 'Z'));
  assert.deepEqual(route, ckadTemplate());
  assert.equal(check(37.62,55.75).zoneId,'mk-mkad');
  for (const [lon,lat] of [[37.198,55.99], [37.51,55.43], [37.95,55.8]]) {
    const result = check(lon,lat);
    assert.equal(result.zoneId, 'mk-ckad');
    assert.equal(result.dates[0], '2026-12-19');
    assert.equal(check(lon,lat,'11:00:00').dates[0], '2026-12-20');
  }
  for (const point of [[37.556,56.344],[38.77,55.1],[36.86,55.914],[38.678,55.89]]) {
    assert.equal(check(...point).matched, false);
  }
  assert.match(check(...route.polygon[100]).reason, /границе/);
  assert.equal(draft.enabled, false);
  assert.equal(await save(db, draft, revision), true);
  const saved = await load(db);
  assert.deepEqual(saved.config, draft);
  const custom = saved.config.zones.find(z => z.id === 'mk-ckad');
  custom.polygon = [[37,55],[38,55],[38,56]];
  assert.throws(() => normalize(saved.config), /МКАД.*внутри ЦКАД/);
  custom.polygon = [[37,55],[38,55],[38,56],[37,56]];
  assert.equal(await save(db, saved.config, saved.revision), true);
  assert.deepEqual((await load(db)).config, saved.config);
  assert.equal(ckadTemplate().polygon.length, 2200);
  assert.equal((await load(settings())).config.zones[0].active, true);
});

test('Сверка расписания сохраняет все исходные названия, районы и псевдонимы', async () => {
  const {config: draft} = await load(settings());
  const plan = regionalPlan();
  // Сверяем только текстовые правила. Для полноценной проверки дома в
  // Московской области после разделения зон нужны точные координаты.
  draft.zones = draft.zones.filter(z => !z.polygon.length);
  assert.deepEqual([2,3,4].map(d => plan.filter(r => r.day === d).flatMap(r => r.cities).length), [14,14,19]);
  assert.equal(plan.flatMap(r => r.cities).filter(c => c.districtRule).length, 37);
  for (const trip of plan) {
    const zone = draft.zones.find(z => z.id === trip.id);
    assert.deepEqual(zone.days, [trip.day]);
    for (const {rule,districtRule,aliasRule} of trip.cities) {
      for (const address of [rule, districtRule, aliasRule].filter(Boolean)) {
        const [region,city] = address.split(' / ');
        assert.equal(quote(draft, {region,city}).zoneId, zone.id, address);
      }
    }
  }
});

test('Очистка сохраняет коды, обрабатывает исключения и не меняет входные данные', () => {
  const uuid = '66e2d23e-27ef-4f4a-abf4-d586c3a90773';
  const raw = {
    ...zone, name: '  Запад   области ', active: true, price: 99.99, min: 120, freeFrom: 1500,
    days: [7, 5, 1, 5], include: [' Москва ', 'Москва', 'Московская область/Истра', uuid],
    exclude: [' Дедовск '], cutoff: '00:00', closed: ['2028-02-29', '2027-12-24', '2028-02-29'],
    extra: ['2027-12-25'], internal: 42,
  };
  const cleaned = normalize({ zones: [raw], secret: 'не сохраняем' });
  assert.deepEqual(cleaned, { enabled: false, zones: [{
    id: 'm-1', name: 'Запад области', warehouse: 'Москва', active: true, priority: 10,
    days: [1, 5, 7], cutoff: '00:00', price: 99.99, min: 120, freeFrom: 1500,
    include: ['Москва', 'Московская область / Истра', uuid], exclude: ['Дедовск'],
    polygon: [], closed: ['2027-12-24', '2028-02-29'], extra: ['2027-12-25'],
  }] });
  assert.equal(raw.include[0], ' Москва ');
  assert.deepEqual(normalize(cleaned), cleaned);
  assert.equal(one({ price: 0 }).price, 0);
  assert.equal(one({ active: false, days: [], include: [] }).active, false);
});

test('Отклоняет неверные типы, суммы, коды и превышение лимитов без вывода пользовательских данных', () => {
  for (const data of [null, {}, { enabled: 'false', zones: [] }, { zones: [zone, zone] },
    { zones: [null] }, { zones: Array(101).fill(zone) }]) assert.throws(() => normalize(data), /[а-я]/i);
  for (const overrides of [
    { id: 'код' }, { id: '' }, { id: '-first' }, { id: 'x'.repeat(65) }, { name: '   ' },
    { warehouse: 'Варшавка' }, { active: 1 }, { priority: 1.1 }, { priority: -10001 },
    { price: 1.002 }, { price: 1e-9 }, { price: '2' }, { freeFrom: Infinity }, { price: 10000000 }, { min: null }, { min: -1 },
    { include: [] }, { include: ['Москва / '] }, { include: ['x'.repeat(201)] }, { exclude: [false] },
    { include: Array(501).fill('Москва') }, { extra: Array(367).fill('2026-03-03') },
  ]) assert.throws(() => one(overrides), /Зона №1/);
  assert.throws(() => one({ warehouse: 'СЕКРЕТ' }), e => !e.message.includes('СЕКРЕТ'));
});

test('Проверяет дни недели, время отсечки и существование календарных дат', () => {
  for (const overrides of [
    { days: [] }, { days: [0] }, { days: [8] }, { days: ['3'] }, { days: [2.4] },
    { cutoff: '' }, { cutoff: '9:00' }, { cutoff: '24:00' }, { cutoff: '14:60' }, { cutoff: '14:00:00' },
    { closed: ['2027-02-29'] }, { closed: ['2026-00-05'] }, { extra: ['2026-04-31'] },
    { closed: ['10.01.2026'] }, { closed: ['2027-12-01'], extra: ['2027-12-01'] },
  ]) assert.throws(() => one(overrides), /Зона №1/);
});

test('Разрешает вогнутую границу и замкнутое кольцо, отвергает пересечения, касания, наложения и вырожденные точки', () => {
  const triangle = [[37, 55], [37, 56], [38, 56]];
  const concave = [[0, 0], [4, 0], [4, 4], [2, 2], [0, 4]];
  assert.deepEqual(one({ include: [], polygon: [...concave, concave[0]] }).polygon, concave);
  assert.deepEqual(one({ id: 'mk-ckad', include: [], polygon: triangle }).polygon, triangle);
  assert.throws(() => one({ id: 'mk-ckad', include: ['Москва'], polygon: triangle }), /ЦКАД/);
  const circle = Array.from({ length: 2500 }, (_, i) => [Math.cos(i * Math.PI / 1250), Math.sin(i * Math.PI / 1250)]);
  assert.equal(one({ polygon: [...circle,circle[0]] }).polygon.length, 2500);
  for (const polygon of [
    [[0, 0]], [[0, 0], [1, 1]], [[0, 0], [1, 1], [2, 2]], [[0, 0], [1, 1], [1, 1]],
    [[0, 0], [2, 2], [2, 0], [0, 2]], [[0, 0], [4, 0], [4, 2], [2, 0], [0, 2]],
    [[0, 0], [4, 0], [2, 0], [2, 2], [0, 2]], [...triangle, [181, 20]], [...triangle, [0, -91]],
    [...triangle, [NaN, 0]], [...triangle, [0, '55']], [...triangle, [1, 2, 3]], [...circle, [3, 3]],
  ]) assert.throws(() => one({ polygon }), /Зона №1/);
});

test('Два параллельных создания и два обновления не затирают изменения другого оператора', async () => {
  const db = settings();
  const { revision } = await load(db);
  const off = { ...config, enabled: false };
  assert.deepEqual(await Promise.all([save(db, config, revision), save(db, off, revision)]), [true, false]);
  const after = await load(db, true);
  assert.match(db.queries.at(-1), /FOR SHARE$/);
  assert.deepEqual(after.config, normalize(config));
  assert.notEqual(after.revision, revision);
  assert.equal(await save(db, off, revision), false);
  assert.deepEqual(await Promise.all([save(db, off, after.revision), save(db, config, after.revision)]), [true, false]);
  assert.deepEqual((await load(db)).config, normalize(off));
  await assert.rejects(save(db, { zones: [null] }, after.revision), /Зона №1/);
});

test('Повреждённые настройки не заменяются расписанием по умолчанию и не попадают в сообщение ошибки', async () => {
  await assert.rejects(load(settings('СЕКРЕТ')), /Не удалось прочитать сохранённые настройки доставки\.$/);
  await assert.rejects(load(settings('{"zones":"СЕКРЕТ"}')), /список/);
});

test('Кэш учитывает версию и значение, всегда блокирует строку при оформлении и не разделяет массивы', async () => {
  const stored = { zones: [{ ...zone, polygon: [[36, 55], [37, 55], [37, 56]] }] };
  const db = settings(JSON.stringify(stored));
  const first = await load(db);
  first.config.zones[0].polygon[0][0] = 100;
  first.config.zones[0].days.length = 0;
  const cached = await load(db, true);
  assert.match(db.queries.at(-1), /FOR SHARE$/);
  assert.equal(first.revision, cached.revision);
  assert.deepEqual(cached.config, normalize(stored));
  const other = await load(settings(JSON.stringify(config)));
  assert.notEqual(other.revision, cached.revision);
  assert.deepEqual(other.config, normalize(config));
  assert.equal(await save(db, stored, cached.revision), true);
  const saved = await load(db);
  assert.equal(await save(db, stored, saved.revision), true);
  assert.notEqual((await load(db)).revision, saved.revision);
});
