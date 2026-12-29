'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {refresher}=require('../deskRefresh');
const {build}=require('../catalog');

const stores=['Варшавка','СПБ'];
const pack=(id,unpriced)=>({id,sku:String(id),active:!unpriced,linked:true,unpriced,
  onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,cents:unpriced?0:12300});
const report=(p,z)=>build({readOnly:true,source:'test',expected:1,rows:[p],excluded:[z]},'test',0);
function batch(p,n){
  const store_stock={Варшавка:n,СПБ:0};
  return [p.id,new Map(stores.map(s=>[s,{tracked:false,store_stock,available:store_stock[s],lots:[],stale:false}]))];
}
function setup(){
  let now=0,calls=0;
  const p=pack(1,false),z=pack(2,true),products=[p,z];
  const registers={health:()=>({calls}),async load(rows){
    calls++;
    assert.deepEqual(rows,products);
    return new Map([batch(p,1),batch(z,3)]);
  }};
  const feed=refresher({read:async()=>({products,known:new Map()}),clock:()=>now,stores,registers});
  return {feed,p,z,registers,advance:ms=>{now+=ms}};
}

test('Один полный снимок для двух форм и обеих групп цен, без смешивания сменившихся фасовок',async()=>{
  const {feed,p,z}=setup();
  assert.equal(feed.availability(),null);
  await Promise.all([feed.update(),feed.update()]);
  const h=feed.health();
  assert.equal(h.calls,1);
  assert.equal(h.coverage.products,2);
  assert.equal(h.coverage.unpricedWithStock,1);
  const snapshot=report(p,z);
  const {stocks}=feed.availability(snapshot);
  assert.deepEqual(stocks.get(1),{Варшавка:1,СПБ:0});
  assert.deepEqual(stocks.get(2),{Варшавка:3,СПБ:0});
  assert.equal(feed.availability(report(p,{...z,onec_units:2})).stocks.has(2),false);
  const row={...z},changed={...p,onec_pack:randomUUID()};
  feed.overlay([row,changed],'Варшавка');
  assert.equal(row.available,3);
  assert.equal(changed.available,undefined);
  assert.ok(!JSON.stringify(h).includes(p.onec_ref));
});
test('Выпадение склада, неполный набор и отказ 1С не затирают свежие данные, через 10 минут они устаревают',async()=>{
  const {feed,p,z,registers,advance}=setup();
  await feed.update();
  const first=feed.availability();
  advance(300000);
  registers.load=async()=>new Map([batch(p,2)]);
  await feed.update();
  assert.equal(feed.health().stage,'verify-error');
  assert.deepEqual(feed.availability(),first);
  registers.load=async()=>{
    const res=new Map([batch(p,2),batch(z,2)]);
    res.get(1).delete('СПБ');
    return res;
  };
  await feed.update();
  assert.deepEqual(feed.availability(),first);
  registers.load=async()=>{throw Error('sensitive')};
  await feed.update();
  assert.equal(feed.health().stage,'registers-error');
  assert.deepEqual(feed.availability(),first);
  advance(300000);
  assert.equal(feed.availability(),null);
  assert.equal(feed.health().fresh,false);
  assert.ok(!JSON.stringify(feed.health()).includes('sensitive'));
});
