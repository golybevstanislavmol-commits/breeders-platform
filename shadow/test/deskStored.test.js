'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Client}=require('pg');
const {zero}=require('../../src/onec/identity');
const {moscowDay}=require('../../src/delivery/runs');
const {openMemory}=require('../v2Memory.cts');
const {createDesk}=require('../deskData.cts');

test('Из последней копии V2 восстанавливаются единицы, упаковки и серии только своего склада',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const moscow=randomUUID(),spb=randomUUID(),other=randomUUID(),item=randomUUID(),variant=randomUUID();
  const store='Варшавка',cache={};
  const {refresher}=require('../deskRefresh.cts');
  let init,active;
  t.mock.method(require('../deskRefresh.cts'),'refresher',args=>{init=args;return active||{}});
  // Use a real in-memory schema and the same repeatable read-only transaction.
  t.mock.method(Client.prototype,'connect',async()=>{});
  t.mock.method(Client.prototype,'end',async()=>{});
  const queries=[];
  t.mock.method(Client.prototype,'query',(sql,args)=>{queries.push(sql);return db.query(sql,args)});
  const config={SHADOW_SOURCE_URL:'postgres://local:local@127.0.0.1/test',
    SHADOW_PICKUP_WAREHOUSES:JSON.stringify({[store]:moscow,СПБ:spb,Краснодар:zero})};
  createDesk(config,null,false,cache);
  assert.equal(init.cache,cache);
  assert.deepEqual(Object.fromEntries(init.warehouseKeys),{[store]:moscow,СПБ:spb});
  assert.equal(await init.fallback(),null);
  const old=Date.now()-5*86400000,newer=old+86400000;
  const insert=async(sku,units,price,packs,at,v=null)=>{
    const {rows:[{id}]}=await db.query(`INSERT INTO products(sku,name,brand,price,active,onec_ref,onec_variant,
        onec_pack,onec_units,store_stock,stock_snapshot_at)
      VALUES($1,'Товар','Марка',$2,true,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [sku,price,item,v,randomUUID(),units,packs,at&&new Date(at)]);
    return id;
  };
  const pair=await insert('A',2,300,{[store]:500},old);
  const manual=await insert('Z',4,0,{[store]:999},newer);
  const pack=await insert('B',5,400,{[store]:2,СПБ:0},newer);
  const separate=await insert('C',1,400,{СПБ:18},old,variant);
  const sparse=await insert('D',1,400,{},newer);
  await insert('DEL-99',3,0,{[store]:111},old);
  const first=randomUUID(),second=randomUUID(),expired=randomUUID(),bad=randomUUID();
  for(const [id,day,name] of [[first,1,'А'],[second,4,'Б'],[expired,0,'Сегодня'],[bad,9,randomUUID()]])
    await db.query('INSERT INTO onec_series(id,label,expiry) VALUES ($1,$2,$3)',[id,name,moscowDay(day)]);
  const lots={[second]:8,[first]:5,[expired]:2,[bad]:2,[randomUUID()]:1};
  for(const [wh,available,at] of [[moscow,13,old+1],[spb,null,old-2],[other,99,old-3]])
    await db.query(`INSERT INTO onec_series_stock(item,variant,warehouse,tracked,lots,available,checked_at)
      VALUES($1,$2,$3,true,$4,$5,$6)`,[item,zero,wh,lots,available,new Date(at)]);
  const data=await init.fallback();
  assert.equal(data.time,old);
  assert.equal(data.products.length,5);
  const read=(id,city=store)=>data.balances.get(id).get(city);
  assert.equal(read(pair).available,13);
  assert.equal(read(pair).store_stock[store],6);
  assert.equal(read(manual).store_stock[store],3);
  assert.deepEqual(read(manual).lots.map(l=>[l.id,l.free]),[[first,5],[second,8]]);
  assert.equal(read(manual,'СПБ').available,null);
  assert.equal(read(manual).store_stock.СПБ,undefined);
  assert.equal(read(sparse).available,null);
  assert.equal(read(separate).available,null);
  assert.equal(read(separate,'СПБ').available,18);
  assert.equal(read(pack).available,10);
  assert.equal(read(pack,'СПБ').available,0);
  assert.deepEqual(read(pack).lots,[]);
  const product=data.products.find(p=>p.id===manual);
  const choices=require('../../src/deskSeries').forProduct({...product,...read(manual)},store,moscowDay(2),false);
  assert.deepEqual(choices.series.map(s=>s.packs),[2]);
  const feed=refresher({...init,cache:null,registers:{health:()=>({}),load:async()=>{throw Error('offline')}}});
  await feed.update();
  assert.equal(feed.health().source,'database');
  assert.equal(feed.health().at,new Date(old).toISOString());
  assert.deepEqual(feed.availability().stocks.get(manual),{[store]:3,СПБ:0});
  const row={...product},changed={...product,onec_pack:randomUUID()};
  feed.overlay([row,changed],store);
  assert.equal(row.available,13);
  assert.equal(row.lots.length,2);
  assert.equal(changed.available,0);
  assert.deepEqual(changed.lots,[]);
  active=feed;
  const desk=createDesk(config);
  queries.length=0;
  const result=await desk.inventory({ids:[manual],store});
  assert.equal(result.items[0].store_stock[store],3);
  assert.deepEqual(result.items[0].series.map(s=>s.packs),[1,2]);
  assert.equal(queries.filter(sql=>sql.includes('public.products')).length,1);
  assert.ok(queries.every(sql=>!sql.includes('onec_series')));
  createDesk({...config,SHADOW_PICKUP_WAREHOUSES:JSON.stringify({[store]:moscow,СПБ:moscow})});
  assert.equal(await init.fallback(),null);
});
