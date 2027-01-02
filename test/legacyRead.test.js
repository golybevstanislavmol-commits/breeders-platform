'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {reader,handle}=require('../src/payments/legacyRead.cts');
const {randomUUID,createHmac}=require('node:crypto');
const {fingerprint}=require('../src/onec/exchange');
const {balance,usable,stateFor}=require('../src/payments/orderBalance');
const env={SESSION_SECRET:'test',SBER_ORDER_LINKS:'1',PUBLIC_URL:'https://www.ligalap.ru'};
function sample(id,price){
 const o={id,status:'new',user_id:4,edit_revision:0,total:price,points_used:0,items:[{price,qty:1}],exchange:'error',
  details:{method:'courier',delivery_price:0,payment:'online',sberLink:true,sberNumberLink:true}};
 o.job={action:'poll',number:'UT-'+id,ref:randomUUID(),posted:true,hash:fingerprint(o),version:'a',doc:{СуммаДокумента:price}};
 const bank_id=randomUUID(),total=Math.round(price*100);
 const l={managed:true,state:'pending',ut_ref:o.job.ref,page_ref:o.job.ref,bank_id,bank_number:'test',by_number:true,
  form_url:'https://epay.sberbank.ru/pp/pay_ru?orderId='+bank_id,edit_revision:0,order_id:id,public_code:'test',
  expires_at:new Date(Date.now()+500000),order_hash:fingerprint(o),amount_kopecks:total,credit_kopecks:0,total_kopecks:total};
 const db={query:async sql=>{assert.match(sql,/^SELECT/);return {rows:[sql.includes('FROM orders o JOIN')?o:l]}}};
 let paid=0,registered=true,inspections=0,closed=false;
 const r=reader({db,env,readState:async()=>({registered,state:'pending',id:bank_id}),
  readPayments:async()=>new Map([[o.job.ref,{paid,total,due:total-paid,state:paid===0?'unpaid':paid===total?'paid':paid>total?'extra':'partial',closed}]]),
  inspect:async()=>{inspections++;return {...o.job,shipment:{paymentReady:true}}}});
 return {o,r,l,total,inspect:()=>inspections,pay:p=>paid=p,hold:()=>registered=false,close:()=>closed=true};
}
test('112. Ссылка доступна только после сверки. При изменении суммы и холде доступ снимается',async()=>{
 const {o,r,l,total,pay,hold,inspect}=sample(112,6283.2);
 const can=()=>usable(r.project(o),l,balance(r.project(o),[l]),env);
 assert.ok(!can());
 const [a,b]=await Promise.all([r.check(112),r.check(112)]);
 assert.equal(inspect(),1);assert.equal(a.url,env.PUBLIC_URL+'/p/112');assert.deepEqual(a,b);
 assert.ok(!JSON.stringify(a).includes(l.bank_id));assert.ok(can());assert.equal(o.exchange,'error');
 o.pending_edit=true;assert.ok(!can());o.pending_edit=undefined;
 pay(100);assert.ok(!(await r.check(112,true)).url);assert.ok(!can());
 pay(0);hold();assert.ok(!(await r.check(112,true)).url);assert.ok(!can());
 pay(total+100);assert.equal((await r.check(112,true)).state,'extra');assert.ok(!can());
});
test('70. Полная оплата 1С блокирует ранее зарегистрированный счёт без регистрации и изменений',async()=>{
 const {o,r,l,total,pay,inspect}=sample(70,6247.5);pay(total);
 const a=await r.check(70);assert.equal(a.due,0);assert.equal(a.url,undefined);assert.equal(inspect(),0);
 const x=r.project(o);assert.equal(stateFor(x,l,balance(x,[l]),env),'paid');
});
test('Закрытый документ с полным поступлением погашает долг. Закрытие само по себе не подтверждает оплату',async()=>{
 const {o,r,l,total,pay,close}=sample(70,6247.5);
 close();l.ut_ambiguous=true;
 for(const [paid,expected] of [[0,'review'],[total-1,'review'],[total,'paid'],[total+1,'overpaid']]){
  pay(paid);
  assert.equal((await r.check(70,true)).url,undefined);
  const x=r.project(o),b=balance(x,[l]);
  assert.equal(stateFor(x,l,b,env),expected);assert.ok(!usable(x,l,b,env));
 }
});
test('Служебная проверка требует внутренний адрес, свежую подпись и не выдаёт банковские реквизиты',async()=>{
 const url='/internal/settlement/112/check/'+Date.now(),key='x'.repeat(48);
 const headers={host:'web.railway.internal:8080',authorization:'Bearer '+createHmac('sha256',key).update(url).digest('hex')};
 let n=0;
 const get=(h)=>new Promise(resolve=>{
   let status;
   handle({url,method:'GET',headers:h},{writeHead:c=>status=c,end:()=>resolve(status)},async()=>{n++;return {state:'paid'}},key);
 });
 assert.equal(await get({...headers,host:'www.ligalap.ru'}),404);
 assert.equal(await get({...headers,authorization:'none'}),404);
 assert.equal(await get({...headers,'x-real-ip':'100.0.0.1'}),404);
 assert.equal(await get(headers),200);assert.equal(n,1);
});
