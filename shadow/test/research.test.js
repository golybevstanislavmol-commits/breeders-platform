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
