'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {randomBytes}=require('node:crypto');
const {web}=require('../http');
const {discrepancy}=require('../replay/discrepancy');
const {begin,observe,finish,aggregate,keys}=require('../replay/research');
const {detail}=require('../view');
const stamp='2026-12-29T01:00:00.000Z';
function order(){
  return {id:'72',revision:3,order:{id:72,status:'delivered',total:1800,items:[{sku:'L1',qty:1,price:1800}]},
    related:{buyer:{name:'SECRET'},ut:{ref:'secret-guid',shipment:{warning:{kind:'mismatch',order:1800,invoice:2400,collect:1800}}}},
    events:[{created:stamp,status:'shipped',note:'SECRET',source:'onec',changes:[
      {label:'Сумма товаров',from:'2 400 ₽',to:'1 800 ₽'},
      {label:'SECRET',from:'1 шт. × 600 ₽',to:'',item:{sku:'K1',fromQty:1,toQty:0}},
      {label:'Доставка',personal:true,from:'SECRET',to:'SECRET'}]}],
    ut:{ref:'secret-guid',number:'00УТ-000011',totalCents:180000,posted:true,version:'b',
      items:[{amountCents:180000,cancelled:false},{amountCents:60000,cancelled:true,line:2,packs:1}],
      invoices:[{ref:'B',posted:true,totalCents:240000,version:'c',number:'00УТ-000012'}]}};
}
test('Disputed invoice compares the same document, records signed changes and withholds customer fields',()=>{
  const row=order(),d=discrepancy(row,[]);
  assert.equal(d.delta,60000);
  assert.deepEqual(d.notice,[180000,240000,180000]);
  assert.equal(d.reason,'edit');
  assert.deepEqual(d.changed.items,[[1,0,60000,0,'K1']]);
  assert.doesNotMatch(JSON.stringify(d),/secret/i);
  assert.match(detail({row}),/Счёт на 600 ₽ больше заказа/);
  const prior=order();
  prior.revision=2;prior.ut.version='a';prior.ut.totalCents=240000;
  assert.equal(discrepancy(row,[prior]).reason,'changed');
  prior.ut.invoices[0].ref='C';
  row.events=[];
  assert.equal(discrepancy(row,[prior]).reason,'unresolved');
  row.pending=true;assert.equal(discrepancy(row,[]),null);
});
test('The eleven archive trials do not create facts on the website or in the archive',async()=>{
  const r=begin(),row=order();
  await observe(r,row,[],{});
  const before=keys.map(id=>r.tasks[id].facts);
  await finish(r,{available:true,sample:[{totalCents:180000,qty:3,priceCents:40000,amountCents:120000,paidCents:200000}]});
  assert.equal(r.errors,0);
  assert.deepEqual(keys.map(id=>r.tasks[id].facts),before);
  assert.ok(aggregate(r).counts.every(x=>x[7]===1&&x[5]===0));
  assert.doesNotMatch(JSON.stringify(aggregate(r)),/УТ-|secret/i);
});
test('Evidence is limited to one private request with an unexpired service token, bound to the current revision',async t=>{
  const r=begin(),row=order();
  await observe(r,row,[],{});
  let now=Date.now(),syncedAt=stamp;
  const key=(now+90000)+'.'+randomBytes(32).toString('base64url');
  const srv=web({reportAccess:key,clock:()=>now,access:{login(){},current(){}},publicHost:'shadow.invalid',
    store:{get:()=>row,history:()=>[]},audit:()=>({stamp,research:r}),status:()=>({owner:true,readOnly:true,matched:true,syncedAt})});
  await new Promise(done=>srv.listen(0,'127.0.0.1',done));
  t.after(()=>{srv.close();srv.closeAllConnections()});
  async function call(expected,access=key,headers={}){
    return new Promise((resolve,reject)=>http.get({port:srv.address().port,hostname:'127.0.0.1',
      headers:{host:'ll-shadow.railway.internal:8080',authorization:'Bearer '+access,...headers},path:'/cjm-evidence'},res=>{
      let body='';
      res.on('data',c=>{body+=c}).on('end',()=>resolve({body,code:res.statusCode}));
    }).on('error',reject)).then(({body,code})=>{
      assert.equal(code,expected);
      if(code!==200)assert.equal(body,'');
      return body;
    });
  }
  await call(403,'');
  await call(403,key,{'x-forwarded-host':'shadow.invalid'});
  await call(403,key,{host:'shadow.invalid','x-forwarded-proto':'https'});
  now+=90000;await call(403);now-=90000;
  syncedAt='stale';await call(503);syncedAt=stamp;
  row.revision++;await call(503);row.revision--;
  const result=await call(200);
  assert.doesNotMatch(result,/secret|Bearer|authorization/i);
  assert.equal(JSON.parse(result).disputes[0].delta,60000);
  await call(403);
});
test('Unchanged quantity in the legacy journal is a price change, only exact sums explain a difference',()=>{
  const row=order();
  row.order.items[0].name='Товар';
  const c=row.events[0].changes;
  c[1]={label:'Товар · L1',from:'1 шт. × 2 400 ₽',to:'1 шт. × 1 800 ₽'};
  const d=discrepancy(row,[]);
  assert.equal(d.traced,true);
  assert.deepEqual(d.changed.items,[[1,1,240000,180000,'L1']]);
  assert.match(detail({row}),/Артикул L1/);
  c[1].from='1 шт. × 2 399 ₽';
  assert.equal(discrepancy(row,[]).traced,false);
  c[1].personal=true;
  assert.equal(discrepancy(row,[]).changed.items,undefined);
});
test('Review groups never expose references and do not mix amounts from different orders',async()=>{
  const {prepare,run,stats,receipts}=require('../replay/archiveReview');
  const {inspectPrices}=require('../replay/priceHistory');
  const ref='70000000-0000-0000-0000-000000000001',number='00УТ-00022';
  const item={Номенклатура_Key:ref,Упаковка_Key:ref,ВидЦены_Key:ref,Цена:60,Сумма:120,Отменено:false};
  const doc={Ref_Key:ref,Number:number,СуммаДокумента:120,Posted:true,DeletionMark:false,Товары:[item]};
  const reader={prices:orders=>inspectPrices(async(name,fields,filter)=>{
    assert.ok(filter.includes(ref));assert.doesNotMatch(fields,/Description|Комментарий/);
    return name.startsWith('Document')?[doc]:[{Ref_Key:ref,DeletionMark:false,IsFolder:false}];
  },orders),movements:async orders=>orders.map(()=>({reason:null,state:'partial',
    operations:[{kind:'card',amountCents:4500}],paidCents:4500,dueCents:7500,totalCents:12000}))};
  const a={positions:{idsadjustment:[],idspartial:[1],idsextra:[],partial:1,extra:0,adjustment:0},
    refs:new Map([[1,ref]]),sample:[{id:1,number,totalCents:12000}],hints:{'SKU-01':{ids:[1]},'PAY-04':{ids:[1]}}};
  const pending=prepare(a,reader);
  assert.equal(pending.length,2);
  for(const job of pending)await run(job,reader,Date.now);
  assert.equal(stats(a).done,2);
  assert.deepEqual(stats(a).prices,[[1,1,1]]);
  assert.equal(stats(a).part,1);
  assert.doesNotMatch(JSON.stringify([stats(a),receipts(a)]),/70000000/);
  assert.doesNotMatch(JSON.stringify(stats(a)),/УТ|12000/);
  doc.СуммаДокумента=119;
  assert.equal((await reader.prices([{ref,number,totalCents:12000}]))[0].confirmed,0);
  await assert.rejects(reader.prices([{ref:"'or 1=1"}]),/price_id/);
  await assert.rejects(run(pending[0],{prices:async()=>{throw Error('onec_pause')}},Date.now),/onec_pause/);
  assert.equal(stats(a).failed,1);
});
test('Role preview contains only whole orders and local aliases, never a contact or a rejected item',()=>{
  const rows=Array.from({length:10},(_,i)=>{
    const row=order();
    Object.assign(row,{id:String(i+1)});
    Object.assign(row.order,{user_id:i%2?999001:999002,created_at:stamp,details:{phone:'SECRET'},address:'SECRET'});
    row.order.items[0].name=i?'Упаковка':'8 999 999 99 99';
    return {row};
  });
  const result=require('../replay/preview').preview({pin:()=>()=>rows},{research:{disputes:[]},scanned:10,stamp});
  assert.equal(result.orders.length,7);
  assert.equal(result.orders[0].account,1);
  assert.doesNotMatch(JSON.stringify(result),/99900|SECRET|999 999|phone|address|secret-guid/);
  assert.ok(!result.orders.some(x=>x.id===1));
});
