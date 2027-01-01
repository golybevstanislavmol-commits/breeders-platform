'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {refresher}=require('../deskRefresh.cts');
const {build}=require('../catalog.cts');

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
  const {stocks,hasStock}=feed.availability(snapshot);
  assert.equal(hasStock(1,'СПБ'),true);
  const unlinked=feed.availability(report({...p,linked:false},z));
  assert.deepEqual(unlinked.stocks.get(1),{Варшавка:0,СПБ:0});
  assert.equal(unlinked.hasStock(1,'СПБ'),false);
  assert.deepEqual(stocks.get(1),{Варшавка:1,СПБ:0});
  assert.deepEqual(stocks.get(2),{Варшавка:3,СПБ:0});
  assert.equal(feed.availability(report(p,{...z,onec_units:2})).stocks.get(2).Варшавка,0);
  const row={...z},changed={...p,onec_pack:randomUUID()};
  feed.overlay([row,changed],'Варшавка');
  assert.equal(row.available,3);
  assert.equal(changed.available,0);
  assert.ok(!JSON.stringify(h).includes(p.onec_ref));
});
test('Выпадение склада, неполный набор и отказ 1С не затирают последний снимок, даже через 10 минут',async()=>{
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
  assert.deepEqual(feed.availability(),first);
  assert.equal(feed.health().fresh,false);
  assert.ok(!JSON.stringify(feed.health()).includes('sensitive'));
});
test('Сроки годности только из доступных серий своей фасовки и свежего остатка в выбранном городе',async()=>{
  const {feed,p,z,registers,advance}=setup();
  const {moscowDay}=require('../../src/delivery/runs');
  p.onec_units=4;
  const lot=(offset,free)=>({id:randomUUID(),label:'Служебная серия до 01.01.99',expiry:moscowDay(offset),free});
  const lots=[lot(20,8),lot(10,4),lot(10,8),lot(1,3),lot(0,4),lot(-1,4)];
  const group=batch(p,8),map=group[1];
  Object.assign(map.get(stores[0]),{tracked:true,lots,available:32});
  Object.assign(map.get(stores[1]),{tracked:true,lots:[lot(30,4)],available:0});
  let requests=0;
  registers.load=async()=>{requests++;return new Map([group,batch(z,1)])};
  await feed.update();
  const snapshot=report(p,z),fresh=feed.availability(snapshot);
  const expected=[[1,[moscowDay(10),moscowDay(20)]]];
  assert.deepEqual([...fresh.expiryDates([1,2],stores[0])],expected);
  assert.equal(fresh.expiryDates([1],stores[1]).size,0);
  assert.equal(fresh.expiryDates([1],'другой').size,0);
  assert.equal(fresh.expiryDates([2],stores[0]).size,0);
  const changed=feed.availability(report({...p,onec_units:1},z));
  assert.equal(changed.expiryDates([1],stores[0]).size,0);
  assert.doesNotMatch(JSON.stringify([...fresh.expiryDates([1],stores[0])]),/Служебная|ключ|[a-f0-9]{8}-/);
  assert.equal(requests,1);
  advance(600000);
  assert.deepEqual([...fresh.expiryDates([1],stores[0])],expected);
  assert.deepEqual([...feed.availability(snapshot).expiryDates([1],stores[0])],expected);
});

test('Зашифрованный снимок переживает перезапуск. Новый склад и новая фасовка не получают чужих серий',async t=>{
  const store=require('../store.cts').openStore(':memory:',require('node:crypto').randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  const p=pack(1,false),z=pack(2,true),snapshot=report(p,z);
  const expires=require('../../src/delivery/runs').moscowDay(12);
  const fixture=()=>new Map([batch(p,3),batch(z,4)]);
  const opts={stores,cache:store.profiles,read:async()=>({products:[p,z]}),clock:()=>1000,
    registers:{health:()=>({}),load:async()=>{
      const stock=fixture();
      Object.assign(stock.get(2).get(stores[0]),{tracked:true,lots:[{id:randomUUID(),label:'М',free:4,expiry:expires}]});
      return stock;
    }}};
  const first=refresher(opts);
  await first.update();
  assert.equal(first.health().source,'registers');
  const options={...opts,clock:()=>900000,registers:{health:()=>({}),load:async()=>{throw Error('HTTP403')}}};
  const restored=refresher(options);
  await restored.update();
  assert.equal(restored.health().fresh,false);
  assert.equal(restored.health().source,'cache');
  const current=restored.availability(snapshot);
  assert.equal(current.at,first.availability().at);
  assert.equal(current.stocks.get(2).Варшавка,4);
  assert.deepEqual(current.expiryDates([2],stores[0]).get(2),[expires]);
  const row={...z};
  restored.overlay([row],stores[0]);
  assert.equal(row.available,4);
  assert.equal(row.lots[0].expiry,expires);
  for(const changed of [{...options,warehouseKeys:[['Варшавка',randomUUID()]]},{...options,cache:null}]){
    const empty=refresher(changed);
    await empty.update();
    const view=empty.availability(snapshot);
    assert.deepEqual(view.stocks.get(2),{Варшавка:0,СПБ:0});
    assert.equal(view.expiryDates([2],stores[0]).size,0);
    const line={...z};
    empty.overlay([line],stores[0]);
    assert.equal(line.available,0);
    assert.deepEqual(line.lots,[]);
  }
});

test('Восстановление повторяется в фоне после отказа базы, пропуски отличаются от подтверждённого нуля',async()=>{
  const {p,z}=setup(),products=[p,z],snapshot=report(p,z);
  const balances=new Map([batch(p,14),batch(z,8)]);
  balances.get(z.id).delete('СПБ');
  let calls=0;
  const feed=refresher({stores,read:async()=>({products}),fallback:async()=>{
    if(++calls===1)throw Error('offline');
    return {products,balances,time:1000};
  },registers:{load:async()=>{throw Error('HTTP403')}}});
  await feed.update();
  const waiting=feed.availability(snapshot);
  assert.equal(waiting.stocks.get(p.id).Варшавка,0);
  assert.equal(waiting.hasStock(p.id,'Варшавка'),false);
  assert.equal(calls,1);
  await feed.update();
  const restored=feed.availability(snapshot);
  assert.equal(restored.stocks.get(p.id).Варшавка,14);
  assert.equal(restored.hasStock(p.id,'СПБ'),true);
  assert.equal(restored.stocks.get(z.id).СПБ,0);
  assert.equal(restored.hasStock(z.id,'СПБ'),false);
  await feed.update();
  assert.equal(calls,2);
});
