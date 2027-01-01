'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const https=require('node:https');
const {randomUUID}=require('node:crypto');
const {Readable}=require('node:stream');
const {EventEmitter}=require('node:events');
const {createInventory}=require('../deskLive.cts');
const {zero}=require('../../src/onec/identity');
const {forProduct}=require('../../src/deskSeries');

const m=randomUUID(),sp=randomUUID(),k=randomUUID(),id=randomUUID(),lot=randomUUID(),other=randomUUID();
const env={SHADOW_MODE:'mirror',SHADOW_ONEC_URL:'https://example.invalid/ut/odata/$metadata',
 SHADOW_ONEC_USER:'user',SHADOW_ONEC_PASSWORD:'secret',SHADOW_PICKUP_WAREHOUSES:JSON.stringify({Варшавка:m,СПБ:sp,Краснодар:k})};
const pack=Object.freeze({id:1,sku:'X',onec_ref:id,onec_variant:null,onec_units:2,onec_pack:randomUUID()});
const packs=[pack,{...pack,id:2,onec_units:4,onec_pack:randomUUID()},
  {...pack,id:3,onec_ref:randomUUID(),onec_pack:randomUUID()}];
const common={Номенклатура_Key:id,Характеристика_Key:zero,Назначение_Key:zero};
const base={...common,Склад_Key:m,Серия_Key:lot};
const physical={...base,ВНаличииBalance:12,КОтгрузкеBalance:2};
const assigned={...base,КОтгрузкеBalance:2,ВРезервеBalance:2};
const supply={...common,Склад:m,ВНаличииBalance:10,РезервироватьНаСкладеBalance:2,ЗаблокированоВНаличииBalance:0,ПоступитBalance:0};
const directory={Ref_Key:lot,Номер:'A1',ГоденДо:'2099-01-01T00:00:00',DeletionMark:false};
const known=new Map([[lot,{id:lot,label:'A1',expiry:'2099-01-01'}]]);
const names=['ТоварыНаСкладах','ТоварыКОтгрузке','ЗапасыИПотребности'];
function data({name,warehouse,ids}){
  const present=warehouse===m||!warehouse&&ids.includes(id);
  switch(name){
    case 'ТоварыНаСкладах':return present?[physical]:[];
    case 'ТоварыКОтгрузке':return present?[assigned]:[];
    case 'ЗапасыИПотребности':
      if(present)return [supply];
      if(warehouse===sp)return [{...supply,Склад:sp}]; // contradictory: no physical balance
      return warehouse?[{...supply,Склад:warehouse,Номенклатура_Key:other}]:[];
    case 'Catalog_СерииНоменклатуры':return [directory];
    default:throw Error('Unexpected request');
  }
}
function fake(t,respond=call=>({value:data(call)})){
  const calls=[];
  t.mock.method(https,'get',(url,options,receive)=>{
    const path=decodeURIComponent(url.pathname).split('/')[3];
    const filter=url.searchParams.get('$filter'),top=Number(url.searchParams.get('$top'));
    const ids=[...filter.matchAll(/guid'([a-f0-9-]+)'/g)].map(m=>m[1]);
    const call={name:path.replace('AccumulationRegister_',''),warehouse:top===8000?ids[0]:null,ids,url,filter,top,options};
    calls.push(call);
    const {status=200,...body}=respond(call);
    const res=Readable.from([Buffer.from(JSON.stringify(body))]);
    res.statusCode=status;
    res.headers={'content-type':'application/json'};
    queueMicrotask(()=>receive(res));
    return new EventEmitter();
  });
  return calls;
}

test('Девять ограниченных GET по складам, общие фасовки, ноль и неизвестность разделены',async t=>{
  const calls=fake(t),reader=createInventory(env);
  const all=await reader.load(packs,known);
  assert.equal(all.size,3);
  const a=all.get(1).get('Варшавка'),b=all.get(2).get('Варшавка');
  assert.deepEqual(a.store_stock,{Варшавка:4,Краснодар:0});
  assert.deepEqual(b.store_stock,{Варшавка:2,Краснодар:0});
  assert.equal(a.available,8);
  assert.equal(all.get(1).get('СПБ').available,null);
  assert.equal(all.get(1).get('СПБ').tracked,null);
  assert.equal(all.get(1).get('Краснодар').available,0);
  assert.equal(all.get(1).get('Краснодар').tracked,false);
  assert.deepEqual(all.get(3).get('СПБ').store_stock,{Варшавка:0,СПБ:0,Краснодар:0});
  assert.deepEqual(a.lots,[{id:lot,label:'A1',expiry:'2099-01-01',free:8}]);
  const display=forProduct({...pack,...a},'Варшавка','2027-01-01');
  assert.equal(display.series[0].packs,4);
  assert.doesNotMatch(JSON.stringify(display),new RegExp(id+'|'+lot));
  assert.equal(calls.length,9);
  for(const {name,warehouse,url,options,top,filter} of calls){
    assert.ok(names.includes(name));
    assert.equal(options.method,'GET');assert.equal(options.rejectUnauthorized,true);
    assert.equal(url.origin,'https://example.invalid');
    assert.equal(decodeURIComponent(url.pathname),'/ut/odata/AccumulationRegister_'+name+'/Balance');
    assert.ok([m,k,sp].includes(warehouse));
    assert.equal(filter,name===names[2]?"Склад eq cast(guid'"+warehouse+"', 'Catalog_Склады')":"Склад_Key eq guid'"+warehouse+"'");
    assert.doesNotMatch(url.searchParams.get('$select'),/Документ/);
    assert.equal(top,8000);
  }
  assert.equal(reader.health().last,'ok');
  assert.equal(reader.health().requests,9);
  assert.equal(reader.health().series,1);
  assert.equal(reader.health().products,3);
  assert.equal(pack.next,undefined);
});

test('Только новые активные серии, пакетами по 20 без обращений за известными и пустыми',async t=>{
  const lots=Array.from({length:22},()=>randomUUID());
  const calls=fake(t,call=>{
    if(call.name==='Catalog_СерииНоменклатуры')return {value:call.ids.map(Ref_Key=>({...directory,Ref_Key}))};
    if(call.name===names[0]&&call.warehouse===m)return {value:[physical,...lots.map((n,i)=>
      ({...physical,Серия_Key:n,ВНаличииBalance:i?1:0,КОтгрузкеBalance:0}))]};
    if(call.name===names[2]&&call.warehouse===m)return {value:[{...supply,ВНаличииBalance:31}]};
    return {value:data(call)};
  });
  const reader=createInventory(env);
  const all=await reader.load(packs,known);
  assert.equal(all.get(1).get('Варшавка').lots.length,22);
  const meta=calls.filter(c=>c.name==='Catalog_СерииНоменклатуры');
  assert.deepEqual(meta.map(c=>c.ids.length),[20,1]);
  assert.deepEqual(meta.flatMap(c=>c.ids),lots.slice(1));
  assert.equal(known.size,1);
});

test('Неполный ответ отбрасывается, повторяется только нужный регистр по 24 номенклатуры',async t=>{
  const items=[...packs,...Array.from({length:24},(_,i)=>({...pack,id:i+4,onec_ref:randomUUID()}))];
  const calls=fake(t,c=>c.name===names[0]&&c.warehouse===sp?
    {value:[],'@odata.nextLink':'https://outside.invalid/'}:{value:data(c)});
  const result=await createInventory(env).load(items,known);
  assert.equal(result.get(1).get('Варшавка').available,8);
  const fallback=calls.filter(c=>c.top===4000);
  assert.deepEqual(fallback.map(c=>c.ids.length),[24,2]);
  assert.deepEqual(fallback.flatMap(c=>c.ids),[...new Set(items.map(p=>p.onec_ref))]);
  assert.ok(fallback.every(c=>c.name===names[0]&&c.filter.startsWith('Номенклатура_Key eq guid')));
  assert.ok(calls.every(c=>c.url.hostname==='example.invalid'));
});

test('Не публикуется снимок при пропусках данных, сбое справочника или потере покрытия',async t=>{
  let mode='incomplete';
  fake(t,c=>{
    if(mode==='incomplete'&&c.name===names[1])return {value:[],'odata.nextLink':'https://outside.invalid/'};
    if(mode==='metadata'&&c.name==='Catalog_СерииНоменклатуры')return {value:[]};
    return {value:data(c)};
  });
  const reader=createInventory(env);
  await assert.rejects(reader.load(packs,known),{message:'inventory_read'});
  assert.equal(reader.health().phase,'registers');
  mode='metadata';
  await assert.rejects(reader.load(packs),{message:'inventory_read'});
  assert.equal(reader.health().phase,'directory');
  mode='loss';
  await assert.rejects(reader.load([{...pack,store_stock:{Краснодар:4}}],known),{message:'inventory_read'});
  assert.equal(reader.health().last,'empty');
  assert.equal(reader.health().success,0);
  assert.doesNotMatch(JSON.stringify(reader.health()),new RegExp(id+'|'+lot+'|secret|outside'));
});

test('Нет запросов в учебном режиме, при неподходящем адресе или неверной привязке',async t=>{
  const calls=fake(t);
  for(const patch of [{SHADOW_MODE:'training'},{SHADOW_ONEC_URL:'http://bad.invalid'},{SHADOW_ONEC_URL:'https://x.invalid/?test'}])
    await assert.rejects(createInventory({...env,...patch}).load(packs));
  for(const change of [{onec_ref:id+"' or true"},{onec_pack:zero},{onec_units:0},{onec_issue:'x'}])
    await assert.rejects(createInventory(env).load([{...pack,...change}]));
  assert.equal(calls.length,0);
});
test('После HTTP 429 дальнейшие чтения заблокированы',async t=>{
  const calls=fake(t,()=>({status:429})),reader=createInventory(env);
  await assert.rejects(reader.load(packs),{message:'inventory_read'});
  const count=calls.length;
  assert.ok(count>0&&count<=3);
  await assert.rejects(reader.load(packs),{message:'inventory_read'});
  assert.equal(calls.length,count);
  assert.equal(reader.health().last,'HTTP429');
  assert.equal(reader.health().requests,count);
});
