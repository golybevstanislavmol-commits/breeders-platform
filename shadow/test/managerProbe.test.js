'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {check}=require('../managerProbe.cts');
const {build}=require('../catalog.cts');
const {refresher}=require('../deskRefresh.cts');
const {preview}=require('../deskData.cts');

async function fixture(xml=false){
  const stores=['Варшавка','Краснодар'];
  const products=Array.from({length:27},(_,idx)=>({
    id:idx+1,sku:idx===26?'34100028':String(20000+idx),cents:idx===26?0:10000,
    active:idx!==26,unpriced:idx===26,brand:'Лапа',name:'Private товар',pack:'17 кг',
    ...(xml&&{xmlCatalog:{path:['Корма'],vendor:'Поставщик',features:[['Бренд','Лапа']]}}),
    linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1
  }));
  const snapshot=build({source:'test',readOnly:true,expected:26,rows:products.slice(0,26),
    excluded:products.slice(26)},'test',Date.now());
  const stocks={Варшавка:2,Краснодар:3};
  const feed=refresher({stores,read:async()=>({products}),registers:{
    load:async()=>new Map(products.map(p=>[p.id,new Map(stores.map(store=>[store,{
      store_stock:stocks,available:stocks[store],tracked:true,stale:false,
      lots:[{id:randomUUID(),label:'PRIVATE-A',expiry:'2099-10-10',free:stocks[store]}]
    }]))]))
  }});
  await feed.update();
  const calls=[];
  const desk={
    options:async()=>({pickup:[],warehouses:stores.map(id=>({id,name:id})),managers:[]}),
    preview:(...args)=>preview(feed,...args),availability:feed.availability,
    inventory:async({ids,store})=>{
      calls.push({ids,store});
      const keys=ids.split(',').map(Number);
      return {items:products.filter(p=>keys.includes(p.id)).map(({id,sku})=>({id,sku,store_stock:stocks,series:[]}))};
    }
  };
  const owner={id:'private-id',epoch:'private-epoch'},checks=[];
  const access={
    owner:async()=>owner,
    current:async identity=>{checks.push(identity);return identity.id===owner.id&&identity.epoch===owner.epoch},
    login:async()=>{throw Error('Unexpected admin login')}
  };
  const store={profiles:new Map([['manager',{version:'do not touch',hash:'private'}]])};
  const state={training:false,matched:true,owner:true,readOnly:true};
  return {desk,store,access,status:()=>state,catalog:()=>snapshot,checks,calls,owner,state};
}

test('Временная HTTP-сессия менеджера сверяет доступ на каждом этапе и не трогает кабинеты',async()=>{
  const ctx=await fixture();
  const before=structuredClone(ctx.store);
  const result=await check(ctx);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.total,27);
  assert.equal(result.rows,25);
  assert.equal(result.previews,25);
  assert.equal(result.adaptiveCatalog,true);
  for(const name of ['login','form','firstPage','switchStore','sku','filters','catalog','catalogList','catalogHints','logout']){
    assert.ok(Number.isInteger(result.timings[name])&&result.timings[name]>=0,name);
  }
  assert.deepEqual(ctx.checks,Array(9).fill(ctx.owner));
  assert.equal(ctx.calls.length,1);
  assert.equal(ctx.calls[0].store,'Краснодар');
  assert.equal(ctx.calls[0].ids.split(',').length,25);
  assert.deepEqual(ctx.store,before);
  assert.doesNotMatch(JSON.stringify(result),/private|manager|34100028|cookie|password|token|Варшавка|Краснодар/i);
});

test('Проверка менеджера принимает Бренд из param XML вместо vendor',async()=>{
  const ctx=await fixture(true);
  const result=await check(ctx);
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.filters,true);
});

test('Остановка при неполном зеркале, отзыве доступа, ошибке источника или расхождении остатков',async()=>{
  const ctx=await fixture();
  ctx.state.matched=false;
  assert.deepEqual(await check(ctx),{ok:false,failed:'ready'});
  ctx.state.matched=true;
  const current=ctx.access.current;
  let n=0;
  ctx.access.current=async()=>++n<=2;
  assert.deepEqual(await check(ctx),{ok:false,failed:'firstPage'});
  assert.equal(ctx.calls.length,0);
  ctx.access.current=current;
  ctx.desk.inventory=async()=>({items:[]});
  assert.deepEqual(await check(ctx),{ok:false,failed:'switchStore'});
  ctx.access.owner=async()=>{throw Error('private')};
  assert.deepEqual(await check(ctx),{ok:false,failed:'owner'});
});
