const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Pool } = require('pg');
const { startLocal } = require('../scripts/local-test');
const { importFeed, parseFeed, getSetting, onChange } = require('../src/feed');
const { lossLimit, planImport } = require('../src/catalogImportGuard');
const api = require('../src/onec/wholesale');

const xml = offers => '<yml_catalog><shop><offers>' + offers + '</offers></shop></yml_catalog>';
const offer = id => `<offer id="${id}"><name>Товар ${id}</name><vendorCode>A${id}</vendorCode></offer>`;
const range = n => Array.from({length:n}, (_, i) => i + 1);

test('XML проверяется полностью, даже если последний offer закрыт', () => {
  const valid = xml(offer(1));
  assert.equal(parseFeed(valid)[0].sku, 'A1');
  assert.throws(() => parseFeed(valid.split('</offers>')[0]), /Повреждён XML/);
  assert.throws(() => parseFeed(xml(offer(1) + offer(1))), /Повторяются ID/);
  assert.throws(() => parseFeed(xml(offer(1) + '<offer id="2"/>')), /без ID или названия/);
  assert.throws(() => parseFeed(xml('')), /нет предложений/);
  assert.throws(() => parseFeed('<!DOCTYPE x [<!ENTITY x "x">]>' + valid), /Повреждён XML/);
});

test('Новые товары не скрывают массовые пропуски старых, смена ID сохраняет уже привязанные карточки', () => {
  const previous = range(30).map(id => ({ id, external_id:String(id), sku:'A'+id, price:50, in_stock:true }));
  const items = previous.map(p => ({...p, external_id:'new-'+p.id}));
  const plan = (rows, limit=20) => planImport(previous, rows, {}, new Map(), limit);
  assert.deepEqual(plan(items), range(30));
  const substituted = items.map((p,i) => i < 10 ? {...p, id:null} : p);
  assert.throws(() => plan(substituted), /пропало 10 из 30/);
  assert.equal(plan(substituted, 35).length, 30);
  assert.equal(lossLimit(''), 20);
  assert.equal(lossLimit('35'), 35);
  assert.throws(() => lossLimit('-1'), /CATALOG_MAX_LOSS_PERCENT/);
  assert.throws(() => lossLimit('101'), /CATALOG_MAX_LOSS_PERCENT/);
});

test('Пустой ответ на один пакет 1С проверяется и при малой доле пропусков в каталоге', () => {
  const previous = range(30).map(id => ({id, external_id:String(id), price:50, in_stock:true}));
  const items = previous.map(p => ({...p, in_stock:p.id <= 24}));
  const reports = new Map(items.map(p => [p, {batch:p.id <= 24 ? 1 : 2, stores:new Set()}]));
  assert.throws(() => planImport(previous, items, {}, reports, 20), /остатки, пакет 2/);
  for (const p of items) if (!p.in_stock) reports.get(p).stores.add('СПБ');
  assert.deepEqual(planImport(previous, items, {}, reports, 20), range(30));
});

// Настоящие расчёты оптовой цены и остатка, локальные ответы вместо HTTP-запросов к УТ.
function fixture() {
  const type = randomUUID(), warehouses = ['Варшавка','Краснодар','СПБ'].map(Description => ({Description,Ref_Key:randomUUID()}));
  const products = range(10).map(i => ({Артикул:'A'+i,Ref_Key:randomUUID(),Description:'Товар '+i,ТипНоменклатуры:'Товар',ИспользованиеХарактеристик:'НеИспользовать'}));
  const packs = products.map((p,i)=>({Ref_Key:randomUUID(),ВА_ИдентификаторСайта:String(i+1),
    Owner:p.Ref_Key,Owner_Type:'StandardODATA.Catalog_Номенклатура',Числитель:1,Знаменатель:1}));
  const state = { products,packs,fail:'', calls:0 };
  state.query = async (path, fields, filter, top, order, skip) => {
    state.calls++;
    if (path === 'Catalog_Склады') return warehouses;
    if (path === 'Catalog_ВидыЦен') return [{Description:'Оптовый прайс', Ref_Key:type}];
    if (path === 'Catalog_УпаковкиЕдиницыИзмерения') return skip ? [] : packs;
    if (path === 'Catalog_Номенклатура') return skip ? [] : products;
    const batch = products.filter(p => filter.includes(p.Ref_Key));
    if (path.startsWith('InformationRegister')) {
      return (state.fail === 'price' ? batch.slice(4) : batch).map(p => ({
        Номенклатура_Key:p.Ref_Key, ВидЦены_Key:type, Period:'2022-01-01T00:00:00', Цена:10.01,
      }));
    }
    if (path.includes('ТоварыКОтгрузке')) return [];
    return batch.flatMap(p => warehouses.filter(w => state.fail !== 'store' || w.Description !== 'СПБ').map(w => ({
      Номенклатура_Key:p.Ref_Key, Склад_Key:w.Ref_Key, Склад:w.Ref_Key,
      ВНаличииBalance:state.fail === 'blank' ? '' : state.fail === 'sold' ? 0 : 7,
      РезервироватьНаСкладеBalance:0, ЗаблокированоВНаличииBalance:0, ПоступитBalance:0,
    })));
  };
  return state;
}

test('Атомарная публикация XML и 1С, диагностика, независимые подключения PostgreSQL', async t => {
  const previousLimit = process.env.CATALOG_MAX_LOSS_PERCENT;
  process.env.CATALOG_MAX_LOSS_PERCENT = '20';
  t.after(() => {
    if (previousLimit === undefined) delete process.env.CATALOG_MAX_LOSS_PERCENT;
    else process.env.CATALOG_MAX_LOSS_PERCENT = previousLimit;
  });
  const {db,close} = await startLocal();
  const target = new URL(process.env.TEST_DATABASE_URL);
  target.pathname = '/' + db.database;
  const pool = new Pool({connectionString:target.href, types:require('../src/money').types});
  t.after(async () => { await pool.end(); await close(); });
  assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, db.database);
  await db.query('DELETE FROM products');
  const source = fixture(), wholesale = api.wholesale;
  let changed = 0, downloads = 0, response = 200, firstRead;
  const url = 'https://catalog.invalid/private-source';
  const full = xml(range(10).map(offer).join(''));
  let content = full;
  t.mock.method(global, 'fetch', async address => {
    assert.equal(address, url);
    downloads++;
    return new Response(content, {status:response});
  });
  t.mock.method(api, 'wholesale', async (items, _, at, coverage) => {
    firstRead = (await db.query('SELECT clock_timestamp() AS t')).rows[0].t;
    return wholesale(items, source.query, at, coverage);
  });
  onChange(() => { changed++; });
  const run = () => importFeed({url,query:source.query},pool);
  const snapshot = async () => (await db.query('SELECT * FROM products ORDER BY id')).rows;

  await db.query('SELECT pg_advisory_lock(7340001)');
  try {
    assert.match((await importFeed({url,save:true},pool)).error, /уже выполняется/);
    assert.equal(downloads, 0);
    assert.equal(await getSetting('feed_url', db), null);
  } finally { await db.query('SELECT pg_advisory_unlock(7340001)'); }
  const [first, busy] = await Promise.all([run(),run()]);
  assert.equal(first.ok,true,first.error);
  assert.match(busy.error, /уже выполняется/);
  assert.equal(first.added,10);
  assert.equal(downloads,1);
  const good = await snapshot(), baseline = await getSetting('feed_baseline',db);
  assert.ok(good.every(p => p.price === 10.01 && p.stock === 21 && p.stock_snapshot_at && p.stock_snapshot_at <= firstRead));
  assert.equal(new Set(good.map(p => +p.stock_snapshot_at)).size,1);

  async function refused(message) {
    const result = await run();
    assert.equal(result.ok,false);
    assert.match(result.error,message);
    assert.doesNotMatch(result.error,/private-source/);
    assert.deepEqual(JSON.parse(await getSetting('feed_last',db)),result);
    assert.equal(result.lastSuccessAt,first.at);
    assert.equal(await getSetting('feed_baseline',db),baseline);
    assert.deepEqual(await snapshot(),good);
    assert.equal(changed,1);
  }
  const calls = source.calls;
  response = 206; await refused(/HTTP 206/); response = 200;
  content = Buffer.from([255,254]); await refused(/UTF-8/);
  content = full.slice(0,-8); await refused(/Повреждён XML/);
  content = xml(range(5).map(offer).join('')); await refused(/пропало 5 из 10/);
  assert.equal(source.calls,calls);
  content = full;
  source.fail = 'price'; await refused(/оптовые цены/);
  source.fail = 'store'; await refused(/складе «СПБ»/);
  source.fail = 'blank'; await refused(/некорректные остатки/);
  source.fail = '';
  content = full.replace('Товар 1','Новый текст').replace('<name>Товар 8','<weight>99999999999</weight><name>Товар 8');
  await refused(/запись каталога/);

  // Товар распродан по согласованным данным УТ. Из XML штатно убраны 2 позиции.
  content = xml(range(8).map(offer).join(''));
  source.fail = 'sold';
  const next = await run();
  assert.equal(next.ok,true,next.error);
  assert.equal(next.hidden,0);
  assert.equal(changed,2);
  const current = await snapshot();
  assert.equal(current.length,10);
  assert.ok(current.slice(0,8).every(p => p.price > 0 && !p.in_stock && !p.stock && p.stock_snapshot_at > good[0].stock_snapshot_at));
  assert.ok(current.slice(8).every(p => p.price && !p.in_stock && p.stock_snapshot_at && p.name));
  assert.ok(current.every((p,i)=>p.onec_ref===source.products[i].Ref_Key && p.onec_pack===source.packs[i].Ref_Key && !p.active));
  assert.equal((await run()).hidden,0);
});

test('Миграция не меняет product.id, ручные карточки, историю и активность. Конфликт попадает в отчёт',async t=>{
  const {db,close}=await startLocal();
  const target=new URL(process.env.TEST_DATABASE_URL);
  target.pathname='/'+db.database;
  const pool=new Pool({connectionString:target.href,types:require('../src/money').types});
  t.after(async()=>{await pool.end();await close()});
  await db.query('DELETE FROM products');
  const {rows:[before,manual,orphan]}=await db.query(`INSERT INTO products
    (external_id,sku,name,brand,price,active,sort,variant_group) VALUES
    ('1','A1','Первый','Старый',44,true,891,33),
    (null,'A1','Ручной','Ручной',22,true,999,null),
    ('999','A1','Проверить','Дубль',11,true,0,null) RETURNING *`);
  const source=fixture();
  const run=()=>importFeed({url:'https://catalog.invalid/feed',query:source.query},pool);
  const row=async p=>(await db.query('SELECT * FROM products WHERE id=$1',[p.id])).rows[0];
  t.mock.method(global,'fetch',async()=>new Response(xml(offer(1)+offer(999))));
  const first=await run();
  assert.equal(first.ok,true,first.error);
  assert.equal(first.matchedXML,1);
  assert.equal(first.added,9);
  assert.equal(first.review,1);
  const bound=await row(before);
  assert.equal(bound.onec_ref,source.products[0].Ref_Key);
  assert.equal(bound.onec_pack,source.packs[0].Ref_Key);
  assert.deepEqual([bound.active,bound.sort,bound.variant_group],[true,891,33]);
  assert.deepEqual(await row(manual),manual);
  const blocked=await row(orphan);
  assert.equal(blocked.price,0);
  assert.equal(blocked.onec_ref,null);
  assert.match(blocked.onec_issue,/Нет упаковки/);
  assert.equal(JSON.parse(await getSetting('feed_review',db))[0].id,orphan.id);
  source.products[0].Артикул='NEW-CODE';
  assert.equal((await run()).ok,true);
  assert.equal((await row(before)).sku,'NEW-CODE');
  source.packs[0].Ref_Key=randomUUID();
  assert.equal((await run()).ok,true);
  const quarantined=await row(before);
  assert.equal(quarantined.onec_pack,bound.onec_pack);
  assert.equal(quarantined.price,0);
  assert.match(quarantined.onec_issue,/другой упаковкой/);
  assert.equal((await db.query('SELECT id FROM products')).rowCount,12);
});
