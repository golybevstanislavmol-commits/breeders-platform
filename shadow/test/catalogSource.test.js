'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const {Client} = require('pg');
const {readCatalog,sourceId} = require('../source.cts');

test('Каталог прерывает чтение при небезопасном режиме или неполном снимке', async t => {
  const url = 'postgres://reader:example@127.0.0.1/test';
  const calls = [];
  let mode;
  t.mock.method(Client.prototype,'connect',async () => {});
  t.mock.method(Client.prototype,'end',async () => {});
  t.mock.method(Client.prototype,'query',async sql => {
    calls.push(sql);
    if (sql.includes('current_setting')) return {rows:[mode]};
    if (sql.includes('AS expected')) return {rows:[{expected:2,illustrated:1}]};
    return {rows:[{id:1}]};
  });
  for (mode of [{ro:'off',isolation:'repeatable read'},{ro:'on',isolation:'read committed'}]) {
    calls.length = 0;
    await assert.rejects(readCatalog(url),{message:'source_mode'});
    assert.equal(calls.length,2);
    assert.match(calls[0],/^BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY$/);
    assert.match(calls[1],/transaction_read_only/);
  }
  mode = {ro:'on',isolation:'repeatable read'};
  await assert.rejects(readCatalog(url),{message:'source_schema'});
});

if (process.env.NODE_ENV === 'test' && process.env.TEST_DATABASE_URL) {
  test('Снимок каталога V1 включает все видимые фасовки без заказов и сохраняет фотографии и точные цены', async t => {
    const url = new URL(process.env.TEST_DATABASE_URL);
    assert.ok(url.protocol==='postgres:' && url.hostname==='127.0.0.1' && url.pathname==='/postgres' &&
      !url.hash && !url.search && url.username && url.password,'Local PostgreSQL only');
    const database = 'ligalap_shadow_catalog_' + randomBytes(10).toString('hex');
    const config = {host:'127.0.0.1',user:decodeURIComponent(url.username),password:decodeURIComponent(url.password),
      port:Number(url.port || 5432),ssl:false};
    const setup = new Client({...config,database:'postgres'});
    await setup.connect();
    t.after(() => setup.end());
    await setup.query(`CREATE DATABASE ${database}`);
    const db = new Client({...config,database});
    try {
      await db.connect();
      url.pathname = '/' + database;
      for (const name of ['accounts-and-orders','club','storefront']) {
        await db.query(readFileSync(join(__dirname,'../../src/db',name+'.sql'),'utf8'));
      }
      const photo = 'https://cdn.kotmatros.ru/wa-data/public/shop/products/1/2/3/images/4/4.970.jpg';
      const extra = photo.replace('4/4.970','5/5.970');
      const item = '11111111-1111-4111-8111-111111111111';
      const pack = '22222222-2222-4222-8222-222222222222';
      await db.query(`INSERT INTO products(brand,name,pack,sku,variant_group,price,sort,active,in_stock)
        VALUES ('Клуб','Консервы','75 г × 28','K',1,800.09,2,true,false),
               ('Клуб','Консервы','75 г','K',1,32.05,1,true,true),
               ('Клуб','Скрыт','10 кг','H',1,1800,0,false,true),
               ('Клуб','Без цены','1 кг','Z',NULL,0,0,true,true),
               ('Клуб','С ошибкой цены','2 кг','E',NULL,-0.01,0,true,true),
               ('Клуб','Лакомство','30 г','A',NULL,0.01,2,true,true);
        INSERT INTO products(brand,name,price,sort)
          SELECT 'Клуб','Товар ' || n,99.99,3 FROM generate_series(1,205) n`);
      await db.query(`UPDATE products SET image=$1,images=$2,onec_ref=$3,onec_pack=$4,onec_units=28,
        url='private',barcode='00123',features='[["Вкус","Курица"]]',description='Влажный корм'
        WHERE id=1`,[photo,JSON.stringify([photo,extra]),item,pack]);
      await db.query('UPDATE products SET images=$1 WHERE id=2',[JSON.stringify([extra])]);
      await db.query('UPDATE products SET image=$1 WHERE id=6',[extra]);

      const queries = [];
      const query = Client.prototype.query;
      let change = false;
      t.mock.method(Client.prototype,'query',async function (sql,...args) {
        if (this===setup || this===db) return query.call(this,sql,...args);
        queries.push(sql.trim());
        const result = await query.call(this,sql,...args);
        if (change && sql.includes('AS expected')) {
          change = false;
          // Only this independent test writer changes the synthetic database between reads.
          await db.query('UPDATE products SET active=false WHERE id=1');
        }
        return result;
      });
      const contents = async () => (await db.query('SELECT * FROM products ORDER BY id')).rows;
      const before = await contents();
      const snap = await readCatalog(url.href);
      assert.deepEqual(await contents(),before);
      assert.equal(snap.readOnly,true);
      assert.equal(snap.source,sourceId(url.href));
      assert.equal(snap.expected,208);
      assert.equal(snap.illustrated,3);
      assert.deepEqual(snap.excluded.map(p=>[p.sku,p.active,p.priced,p.linked,p.illustrated]),[
        ['E',true,false,false,false],['H',false,true,false,false],['Z',true,false,false,false]]);
      const {build,forCheckout}=require('../catalog.cts');
      const snapshot=build(snap,snap.source,Date.now());
      assert.doesNotMatch(JSON.stringify(snapshot.excluded),/cents|1800|onec_ref|https:/);
      assert.doesNotMatch(JSON.stringify(snapshot),/onec_pack|onec_ref|11111111-1111/);
      assert.deepEqual(forCheckout(snapshot).map(p=>p.id),[1]);
      assert.deepEqual(snap.rows.map(p => p.id),[2,1,6,...Array.from({length:205},(_,i)=>7+i)]);
      const [single,box,treat] = snap.rows;
      assert.deepEqual([single,box,treat].map(p => [p.variant_group,p.pack,p.cents,p.in_stock]),[
        [1,'75 г','3205',true],[1,'75 г × 28','80009',false],[null,'30 г','1',true]
      ]);
      assert.deepEqual([single.sku,box.sku],['K','K']);
      assert.deepEqual([box.onec_ref,box.onec_pack,box.onec_units,box.linked],[item,pack,28,true]);
      assert.equal(box.image,photo);
      assert.deepEqual(box.images,[photo,extra]);
      assert.deepEqual(single.images,[extra]);
      assert.deepEqual(box.features,[['Вкус','Курица']]);
      assert.equal(box.barcode,'00123');
      assert.equal(box.description,'Влажный корм');
      assert.doesNotMatch(JSON.stringify(snap),/private/);

      change = true;
      assert.deepEqual(await readCatalog(url.href),snap);
      assert.equal(change,false);
      const next = await readCatalog(url.href);
      assert.equal(next.expected,207);
      assert.equal(next.illustrated,2);
      assert.ok(!next.rows.some(p => p.id===1));
      assert.ok(next.excluded.some(p=>p.sku==='K'&&!p.active&&p.linked&&p.priced&&p.illustrated));
      assert.deepEqual(queries.map(sql => sql.split(/\s/)[0]),
        Array(3).fill(['BEGIN','SELECT','SELECT','SELECT','SELECT','ROLLBACK']).flat());
      for (const sql of queries) {
        if (sql.startsWith('BEGIN')) assert.equal(sql,'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        assert.doesNotMatch(sql,/\b(?:UPDATE|DELETE|INSERT|CREATE|TRUNCATE|MERGE|ALTER|DROP|LOCK|COPY|EXECUTE|COMMIT|orders|users|settings)\b/i);
      }
    } finally {
      await db.end();
      await setup.query(`DROP DATABASE ${database}`);
    }
  });
}
