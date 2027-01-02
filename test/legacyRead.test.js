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
 let state='pending',registered=true,inspections=0,closed=false,refunded=0;
 const r=reader({db,env,readState:async()=>({registered,state,id:bank_id,refunded}),
  readPayments:assert.fail,
  inspect:async(o,io,stage)=>{inspections++;if(closed){stage('closed');return}return {...o.job,shipment:{paymentReady:true}}}});
 return {o,r,l,total,inspect:()=>inspections,bank:(s,v=0)=>{state=s;refunded=v},hold:()=>registered=false,close:()=>closed=true};
}
test('112. Ссылка доступна только после сверки. При изменении суммы и холде доступ снимается',async()=>{
 const {o,r,l,total,bank,hold,inspect}=sample(112,6283.2);
 o.ut_payment={state:'paid',paid:total,due:0,total,stale:false};
 l.ut_paid=total;l.ut_ambiguous=true;
 const can=()=>usable(r.project(o),l,balance(r.project(o),[l]),env);
 assert.ok(!can());
 const [a,b]=await Promise.all([r.check(112),r.check(112)]);
 assert.equal(inspect(),1);assert.equal(a.url,env.PUBLIC_URL+'/p/112');assert.deepEqual(a,b);
 assert.ok(!JSON.stringify(a).includes(l.bank_id));assert.ok(can());assert.equal(o.exchange,'error');
 o.pending_edit=true;assert.ok(!can());o.pending_edit=undefined;
 l.amount_kopecks--;assert.equal(await r.check(112,true),undefined);assert.ok(!can());l.amount_kopecks++;
 hold();assert.ok(!(await r.check(112,true)).url);assert.ok(!can());
 bank('paid');const data=await r.check(112,true);assert.equal(data.paid,total);assert.equal(data.due,0);
 assert.equal(data.url,undefined);assert.ok(!can());
 const x=r.project(o);assert.equal(stateFor(x,l,balance(x,[l]),env),'paid');
});
test('70. Закрытый заказ недоступен для оплаты. Поступление в 1С не выдаётся за банковское списание',async()=>{
 const {o,r,l,total,close}=sample(70,6247.5);close();
 l.ut_paid=total;o.ut_payment={total,paid:total,closed:true,stale:false,state:'paid',due:0};
 const a=await r.check(70);assert.equal(a.paid,0);assert.equal(a.url,undefined);assert.equal(a.closed,true);
 const x=r.project(o);assert.equal(stateFor(x,l,balance(x,[l]),env),'closed');
 assert.ok(!usable(x,l,balance(x,[l]),env));
});
test('Истёкшая ссылка, возврат, сторно и сверка банка исключают повторную оплату',async()=>{
 const {o,r,l,total,bank}=sample(70,6247.5);
 for(const expected of ['review','expired','reversed','refunded','partial']){
  bank(expected,expected==='partial'?100:0);
  const d=await r.check(70,true);assert.equal(d.url,undefined);
  assert.equal(d.paid,expected==='partial'?total-100:0);
  const x=r.project(o),b=balance(x,[l]);
  assert.equal(stateFor(x,l,b,env),expected);assert.ok(!usable(x,l,b,env));
 }
});
test('После списания возвраты и сторно из эквайринга меняют публичную сводку без новой оплаты',async()=>{
 const {o,l,total}=sample(70,6247.5);
 Object.assign(l,{state:'paid',closed_at:new Date(),paid_at:new Date(),form_url:null});
 o.job.closed=true;
 const db={query:async sql=>{
  assert.match(sql,/^SELECT/);
  if(sql.includes('FROM orders o LEFT JOIN'))return {rows:[{code:l.public_code}]};
  return {rows:[sql.includes('FROM orders o JOIN')?o:l]};
 }};
 let calls=0,reply;
 const service=require('../src/payments/orderLinks').service({
  db,env:{...env,LL_PAYMENT_BRIDGE:'x'.repeat(48)},existingOnly:true,tx:assert.fail,
  readPayments:assert.fail,verify:assert.fail,bank:{call:async(method,{orderId})=>{
   calls++;assert.equal(method,'getOrderStatusExtended');assert.equal(orderId,l.bank_id);
   return {orderNumber:l.bank_number,orderId,amount:total,currency:'643',actionCode:0,errorCode:0,...reply};
  }}
 });
 for(const [state,orderStatus,paymentState,refunded] of [
  ['paid',2,'DEPOSITED',0],['partial',4,'PARTIALLY_REFUNDED',100],
  ['refunded',4,'REFUNDED',total],['reversed',3,'REVERSED',total]
 ]){
  reply={orderStatus,paymentAmountInfo:orderStatus===3?{paymentState}:
   {paymentState,depositedAmount:total,refundedAmount:refunded}};
  const reading=await service.settlement(o.id,true);
  assert.equal(reading.bank,state);
  assert.equal(reading.url,undefined);
  const view=await service.preview(String(o.id));
  assert.equal(view.state,state);
  assert.equal(view.paid,total-refunded);
  assert.equal(view.canPay,false);
  assert.equal(view.ticket,undefined);
 }
 assert.equal(calls,4);
 l.bank_id=randomUUID();
 assert.equal((await service.preview(String(o.id))).state,'paid');
 assert.equal((await service.settlement(o.id,true,{id:randomUUID(),state:'refunded'})),undefined);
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
