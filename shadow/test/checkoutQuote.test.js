'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {checkout}=require('../v2Checkout.cts');
const {build}=require('../catalog.cts');
const pricing=require('../discountPrice.mts');

function fixture(size=2){
  const row=(id,cents)=>({id,cents,sku:cents?'A-'+id:'34100028',pack:'1 кг',name:'Корм '+id,brand:'Лига',
    active:!!cents,linked:true,unpriced:!cents,onec_ref:randomUUID(),onec_pack:randomUUID(),
    onec_variant:id===1?randomUUID():null,onec_units:id});
  const rows=Array.from({length:size},(_,i)=>row(i+1,10005+i));
  return build({source:'test',readOnly:true,expected:rows.length,rows,excluded:[row(size+1,0)]},'test',0);
}
const pickup={city:'Москва',address:'Тестовая, д. 1',hours:'10–20'};
const fields={qty_1:'2',point:'shadow-pickup',payment:'online',method:'pickup',recipient:'me',redeem:'0'};
const deliver={qty_1:'2',payment:'qr_cash',method:'delivery',city:'Казань',street:'3',flat:'7',entrance:'1',floor:'4',
  intercom:'009',recipient:'other',recipientName:'Получатель',recipientPhone:'+375290000003',redeem:'0'};
function input(snapshot,kind='breeder',customer=false){
  const id=customer?(kind==='owner'?2147483645:2147483646):27;
  const buyer={id,name:'Проверка',phone:'+79000000001',kind,city:'Москва'};
  return {snapshot,buyer,fields,expectedCents:20010,pickup,token:randomUUID(),sessionID:randomUUID(),customer};
}
// The legacy order id and simulated pickup warehouse are fresh UUIDs on
// each run. Compare all remaining fields, including internal line metadata.
function comparable(result){
  if(!result.order)return result;
  const {id,details:{warehouse,...details},...order}=result.order;
  assert.match(id,/^[a-f\d-]{36}$/);
  return {...order,details:{...details,warehouse:!!warehouse}};
}

test('Расчёт без PGlite совпадает с изолированным ORD по всем полям заказа',async t=>{
  const previous=require('./legacyCheckout').checkout(),current=checkout();
  t.after(()=>previous.close());
  const snapshot=fixture();
  const discounts=[{id:randomUUID(),start:1,end:3,percent:10,roles:['breeder','owner'],channels:['shop'],
    items:[{id:1,sku:'A-1',pack:'1 кг'}]}];
  for(const kind of ['breeder','owner']){
    const priced=pricing.project(snapshot,discounts,kind);
    const desk=input(snapshot,kind),shop=input(snapshot,kind,true);
    for(const job of [desk,shop,{...shop,fields:deliver,pickup:null},{...desk,fields:deliver,pickup:null},
      {...shop,snapshot:priced,expectedCents:priced.products[0][kind]*2},
      {...desk,fields:{qty_2:'1',...fields},expectedCents:30016},
      {...shop,fields:{qty_2:'1',...fields},expectedCents:30016},
      {...desk,fields:{...fields,qty_3:'1',manual_3:'8017,25'},expectedCents:821735},
      {...desk,overrides:[{id:1,from:10005,to:9123}],expectedCents:18246},
      {...desk,buyer:{...desk.buyer,id:null,fresh:true}},
      {...desk,buyer:{...desk.buyer,id:null,contactId:9}},
      {...desk,expectedCents:99}]){
      const reference=await previous.place(job);
      assert.equal(!!reference.order,job.expectedCents!==99,reference.problem);
      assert.deepEqual(comparable(await current.place(job)),comparable(reference));
    }
  }
});

test('Чистый расчёт изолирует запросы, отклоняет подмены цены и скрытые фасовки',async()=>{
  const current=checkout(),snapshot=fixture();
  const base=input(snapshot),shop=input(snapshot,'owner',true);
  for(const job of [
    {...base,expectedCents:19999},
    {...base,buyer:{...base.buyer,id:null,fresh:'false'}},
    {...base,buyer:{...base.buyer,id:null,contactId:0}},
    {...shop,buyer:{...shop.buyer,kind:'breeder'}},
    {...shop,overrides:[{id:1,from:10005,to:9000}],expectedCents:18000},
    {...shop,fields:{...fields,manual_1:'4'}},
    {...shop,fields:{...fields,qty_2:'0'}},
    {...shop,fields:{...fields,qty_1:'02'}},
    {...base,fields:{...fields,qty_1:'1000'}},
    {...base,fields:{...fields,qty_3:'1'}},
    {...base,fields:{...fields,qty_99:'1'}},
    {...base,fields:{...fields,redeem:'1'}},
    {...base,fields:{...fields,manual_1:'1'}},
    {...base,overrides:[{id:1,from:123,to:123}],expectedCents:246},
    {...base,fields:{...deliver,recipientPhone:'123'}},
    {...base,pickup:null}
  ])assert.equal((await current.place(job)).order,undefined);
  assert.equal((await current.place(shop)).order.total,200.1);
  assert.equal((await current.place(base)).order.total,200.1);
  const empty=fixture(0);
  await assert.rejects(current.place({...base,snapshot:empty,fields:{...fields,manual_1:'100,05'}}),/catalog_unavailable/);
  snapshot.stale=true;
  await assert.rejects(current.place(base),/catalog_unavailable/);
});

test('Двадцать одновременных расчётов с четырьмя тысячами фасовок не делят состояние и не получают busy',async()=>{
  const snapshot=fixture(4000),current=checkout();
  const reports=await Promise.all(Array.from({length:20},(_,i)=>{
    const b=input(snapshot,i%2?'owner':'breeder',i%4>1);
    return current.place({...b,fields:{...fields,qty_1:String(i+1)},expectedCents:10005*(i+1)});
  }));
  assert.equal(new Set(reports.map(r=>r.order.id)).size,20);
  reports.forEach((r,i)=>assert.equal(r.order.items[0].cash,10005*(i+1)));
  const proof=await current.preflight(snapshot);
  assert.equal(proof.mismatches,0);
  assert.equal(proof.priceChanged,true);
  assert.equal(proof.manualChecked,true);
  assert.equal(proof.checked,4);
  assert.equal(proof.batchOk,20);
  assert.ok(Object.values(proof).every(v=>['number','boolean'].includes(typeof v)));
  assert.equal(Object.keys(require.cache).some(file=>file.includes('@electric-sql/pglite')),false);
});

test('До 200 строк по 999 единиц, при превышении лимита весь заказ отклонён',async()=>{
  const snapshot=fixture(201),current=checkout();
  for(const customer of [true,false]){
    const args=input(snapshot,'owner',customer);
    let expectedCents=0;
    const quantities={};
    for(const p of snapshot.products.slice(0,200)){
      quantities['qty_'+p.id]='999';
      expectedCents+=p.owner*999;
    }
    const full={...args,fields:{...fields,...quantities},expectedCents};
    const valid=await current.place(full);
    assert.equal(valid.order.items.length,200);
    assert.equal(Math.round(valid.order.total*100),expectedCents);
    const extra=await current.place({...full,fields:{...full.fields,qty_201:'1'},expectedCents:expectedCents+snapshot.products[200].owner});
    assert.equal(extra.status,422);
    assert.equal(extra.order,undefined);
  }
});
