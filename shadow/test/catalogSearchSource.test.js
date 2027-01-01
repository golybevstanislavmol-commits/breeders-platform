'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Client}=require('pg');
const {PGlite}=require('@electric-sql/pglite');
const {readCatalog}=require('../source.cts');
const {build}=require('../catalog.cts');
const {search,suggest}=require('../catalogSearch.cts');

test('Вектор, настройки и популярность V1 читаются без журнала, посетителей и запросов с клавиатуры',async t=>{
  const db=await PGlite.create({dataDir:'memory://'});
  t.after(()=>db.close());
  await db.exec(`
    CREATE TABLE products(id int,brand text,name text,pack text,sku text,barcode text,external_id text,
      pet text,category text,description text,features jsonb,image text,images jsonb,variant_group int,
      in_stock boolean,price numeric,onec_ref uuid,onec_variant uuid,onec_pack uuid,onec_units int,
      onec_issue text,active bool,sort int,search_doc tsvector);
    CREATE TABLE settings(key text,value text);
    CREATE TABLE orders(items jsonb,status text);
    INSERT INTO settings VALUES ('shop_filters','[{"key":"brand","view":"chips"}]'),
      ('search_synonyms','помощь, поддержка'),('private-key','private-value');
    INSERT INTO orders VALUES
      ('[{"product_id":2,"qty":4,"comment":"private-order"}]','delivered'),
      ('[{"product_id":1,"qty":33}]','cancelled'),('{"invalid":"private-order"}','new');
    INSERT INTO products(id,name,brand,pack,sku,external_id,price,features,images,active,sort,search_doc)
      VALUES (1,'Кошки','Пример','85 г','A-001','604414',35.15,'[["Вкус","Курица"]]','[]',true,1,
        setweight(to_tsvector('russian','поддержка'),'B')),
      (2,'Собаки','Тест','100 г','B-002','private-link',235.01,'[]','[]',true,2,
        setweight(to_tsvector('russian','иммунитет'),'A'));
    SET search_path=pg_catalog;
  `);
  const queries=[];
  t.mock.method(Client.prototype,'connect',async()=>{});
  t.mock.method(Client.prototype,'end',async()=>{});
  t.mock.method(Client.prototype,'query',async(sql,args=[])=>{
    queries.push(sql.trim());
    return db.query(sql,args);
  });
  const r=await readCatalog('postgres://reader:sample@127.0.0.1/example',{search:true});
  assert.equal(queries[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  assert.equal(queries.at(-1),'ROLLBACK');
  assert.ok(queries.slice(1,-1).every(q=>/^SELECT\b/.test(q)));
  assert.doesNotMatch(queries.join(' '),/search_log|\busers\b|\bUPDATE\b|\bINSERT\b/i);
  assert.doesNotMatch(JSON.stringify(r),/private/);
  assert.match(r.rows[0].search_doc,/поддержк/);
  const s=build(r,r.source,0),calls=queries.length;
  const run=q=>search(s,'owner',new URLSearchParams({q}));
  assert.deepEqual(run('').list.map(p=>p.id),[2,1]);
  assert.equal(run('').groups[0].view,'chips');
  for(const q of ['поддержкой','помощь','6044'])assert.deepEqual(run(q).list.map(p=>p.id),[1]);
  assert.equal(suggest(s,'breeder','иммунитет').total,1);
  assert.doesNotMatch(JSON.stringify(s),/поддержк|иммунитет|604414|sold|private/);
  assert.equal(queries.length,calls);
});
