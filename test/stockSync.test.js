const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID: id } = require('node:crypto');
const { Pool } = require('pg');
const { startLocal } = require('../scripts/local-test');
const { stores } = require('../src/cities');
const { zero } = require('../src/onec/identity');
const { sync } = require('../src/onec/stockSync');
const desk = require('../src/deskSeries');

function fixture() {
  const warehouse = new Map(stores.map(name => [name, id()]));
  const source = { doc:id(), tracked:id(), plain:id(), lot:id(), moscow:8, calls:0, fail:false };
  source.resolveWarehouse = name => warehouse.get(name);
  source.query = async (path, fields, filter) => {
    source.calls++;
    if (path === 'Catalog_СерииНоменклатуры') {
      assert.ok(filter.includes(source.lot));
      return [{ Ref_Key:source.lot, Номер:'[М]', Description:'Партия', ГоденДо:'2091-06-15T00:00:00', DeletionMark:false }];
    }
    const [name, key] = [...warehouse].find(([, ref]) => filter.includes(ref));
    if (source.fail && name === 'СПБ' && path.includes('ЗапасыИПотребности')) throw Error('HTTP503');
    const row = (ref, lot, have, shipping) => ({
      Номенклатура_Key:ref, Склад_Key:key, Склад:key, Характеристика_Key:zero, Назначение_Key:zero, Серия_Key:lot,
      ВНаличииBalance:path.includes('ЗапасыИПотребности') ? have-shipping : have,
      КОтгрузкеBalance:shipping, ВРезервеBalance:0, РезервироватьНаСкладеBalance:0,
      ЗаблокированоВНаличииBalance:0, ПоступитBalance:0,
    });
    const amount = { Варшавка:source.moscow, Краснодар:4, СПБ:2 }[name];
    const rows = [row(source.tracked, source.lot, amount, name === 'Варшавка' ? 2 : 0), row(source.plain, zero, 5, 0)];
    if (path.includes('ТоварыКОтгрузке')) {
      assert.ok(fields.includes('ДокументОтгрузки'));
      return rows.filter(r => !source.gone && r.КОтгрузкеBalance).map(r=>({...r, ДокументОтгрузки:source.doc}));
    }
    if (path.includes('ТоварыНаСкладах')) rows[0].КОтгрузкеBalance = 0;
    assert.match(path, /ТоварыНаСкладах|ЗапасыИПотребности/);
    return source.gone && name === 'Варшавка' ? rows.slice(1) : rows;
  };
  return source;
}

test('Фоновый обмен публикует остатки и серии вместе. Подбор использует только PostgreSQL', async t => {
  const {db, close} = await startLocal();
  const target = new URL(process.env.TEST_DATABASE_URL);
  target.pathname = '/' + db.database;
  const pool = new Pool({ connectionString:target.href, types:require('../src/money').types });
  t.after(async () => { await pool.end(); await close(); });
  const network = t.mock.method(global, 'fetch', async () => assert.fail('В подборе не должно быть HTTP-запросов'));
  const source = fixture();
  const { query, resolveWarehouse } = source;
  const run = (force = true) => sync(pool, {query, resolveWarehouse, force});
  const search = (store = 'Варшавка', date = '2090-02-03') =>
    desk.search(pool, {ids:'1,2', store, date}, resolveWarehouse);
  const products = async () => (await db.query('SELECT * FROM products ORDER BY id')).rows;
  const series = async () => (await db.query(`SELECT item, tracked, lots, checked_at
    FROM onec_series_stock WHERE warehouse=$1 AND item=ANY($2::uuid[]) ORDER BY tracked DESC`,
    [resolveWarehouse('Варшавка'), [source.tracked, source.plain]])).rows;
  await db.query('DELETE FROM products');
  await db.query(`INSERT INTO products
    (id, name, brand, sku, price, active, onec_ref, onec_pack, onec_units, stock, in_stock) VALUES
    (1,'Первый','Корм','A1',10.01,true,$1,$2,2,0,false),
    (2,'Второй','Корм','A2',15,true,$3,$4,1,0,false),
    (3,'Скрытый','Корм','A3',12,false,$5,$6,1,0,false),
    (4,'Ручной','Корм','A4',99,true,NULL,NULL,NULL,8,true)`,
    [source.tracked, id(), source.plain, id(), id(), id()]);
  const manual = (await products())[3];

  await db.query('SELECT pg_advisory_lock(7340001)');
  try {
    const busy = await run();
    assert.equal(busy.ok, false);
    assert.equal(busy.busy, true);
    assert.equal(source.calls, 0);
  } finally { await db.query('SELECT pg_advisory_unlock(7340001)'); }

  const first = await run();
  assert.equal(first.ok, true, first.error);
  const saved = await products(), [tracked, plain] = saved;
  assert.deepEqual([tracked.stock, tracked.store_stock, tracked.in_stock], [6, {Варшавка:3, Краснодар:2, СПБ:1}, true]);
  assert.ok(tracked.stock_snapshot_at instanceof Date);
  assert.equal(+tracked.stock_snapshot_at, +plain.stock_snapshot_at);
  assert.equal(plain.stock, 15);
  assert.deepEqual(saved.map(p => [p.price,p.active]), [[10.01,true],[15,true],[12,false],[99,true]]);
  assert.deepEqual(saved[3], manual);
  const savedSeries = await series();
  assert.deepEqual(savedSeries.map(r => [r.item,r.tracked,r.lots]), [
    [source.tracked, true, {[source.lot]:6}], [source.plain, false, {}],
  ]);
  assert.equal((await db.query('SELECT expiry::text FROM onec_series WHERE id=$1', [source.lot])).rows[0].expiry, '2091-06-15');
  const calls = source.calls;
  const recent = await run(false);
  assert.equal(recent.ok, true);
  assert.equal(recent.recent, true);
  const result = await search();
  const find = (data, key) => data.items.find(row => row.id === key);
  const [lot]=find(result,1).series;
  assert.match(lot.key,/^[a-f0-9]{32}$/);
  assert.deepEqual(lot, {key:lot.key,label:'Серия [М] до 15.06.91', packs:3, freeUnits:6});
  const order={status:'new',exchange:'synced',warehouse_state:'clear',series_enabled:true,
    remote_ref:source.doc,details:{orderWarehouse:'Варшавка'}};
  const selection={ids:'1',store:'Варшавка'};
  const editing=async patch=>find(await desk.search(pool,selection,resolveWarehouse,{...order,...patch}),1);
  assert.equal((await editing()).series[0].packs,4);
  assert.equal((await editing({remote_ref:id()})).series[0].packs,3);
  assert.equal((await editing({details:{orderWarehouse:'СПБ'}})).limit,3);
  assert.equal((await editing({series_enabled:false})).disabled,true);
  const items=[{product_id:1,sku:'A1',qty:4}];
  const json=JSON.stringify([{seriesChoice:[{key:lot.key,packs:4}]}]);
  await desk.apply(pool,items,json,order.details,order,resolveWarehouse);
  assert.deepEqual(items[0].seriesChoice,[{id:source.lot,packs:4,label:'Серия [М] до 15.06.2091'}]);
  await assert.rejects(desk.apply(pool,items,json,order.details,null,resolveWarehouse),/превышен/);
  assert.deepEqual(find(result, 2), {id:2, sku:'A2', series:[]});
  assert.ok(!JSON.stringify(result).includes(source.lot));
  assert.equal(find(await search('Краснодар'), 1).series[0].packs, 2);
  assert.ok(find(await search('Варшавка', '2091-06-15'), 1).noneAvailable);
  assert.equal(source.calls, calls);

  source.moscow = 4;
  source.fail = true;
  assert.equal((await run()).ok, false);
  assert.deepEqual(await products(), saved);
  assert.deepEqual(await series(), savedSeries);
  assert.deepEqual(await search(), result);
  source.fail = false;
  const updated = await run();
  assert.equal(updated.ok, true, updated.error);
  const [next] = await products();
  assert.equal(next.stock, 4);
  assert.equal(next.store_stock.Варшавка, 1);
  assert.ok(next.stock_snapshot_at > tracked.stock_snapshot_at);
  assert.equal(find(await search(), 1).series[0].packs, 1);
  source.gone = true;
  assert.ok((await run()).ok);
  assert.equal((await products())[0].store_stock.Варшавка,undefined);
  assert.deepEqual((await series()).map(r=>[r.tracked,r.lots]),[[true,{}],[false,{}]]);
  assert.equal(find(await search(),1),undefined);
  const statuses = [{series:[{id:source.lot,packs:1}]}];
  await desk.assigned(statuses,pool);
  assert.deepEqual(statuses[0].series,[{packs:1,label:'Серия [М] до 15.06.2091'}]);
  source.gone = false;
  assert.ok((await run()).ok);
  await db.query("UPDATE onec_series_stock SET checked_at=now()-interval '11 minutes'");
  assert.equal((await search()).stale,true);
  const before = await series();
  await db.query("UPDATE products SET stock_snapshot_at=now()+interval '2 hours' WHERE id=1");
  source.moscow = 20;
  assert.equal((await run()).error,'changed');
  assert.deepEqual(await series(),before);
  assert.equal((await products())[0].store_stock.Варшавка,1);
  assert.equal(network.mock.callCount(), 0);
});
