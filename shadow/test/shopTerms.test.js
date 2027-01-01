'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {checkout}=require('../v2Checkout.cts');
const {build}=require('../catalog.cts');
const {create}=require('../deskTerms.mts');
const {handle,size}=require('../shop.cts');
const {moscowDay}=require('../../src/delivery/runs');

const prepaid='custom_p_0000000000000001',disabled='custom_r_0000000000000002';
const offer={paymentOptionsVersion:3,payments:['qr_cash',prepaid],
  customPayments:[{key:prepaid,label:'Счёт',hint:'После проверки'},{key:disabled,label:'Скрытый метод'}],
  onecPaymentForms:{[prepaid]:'Безналичная'},slots:['10–15'],courier_price:250,free_from:3000};
const route={active:true,id:'kzn',name:'Служебный маршрут',warehouse:'Москва',include:['Казань'],
  min:1000,price:249.75,freeFrom:3000,days:[1,4]};
const delivery={method:'delivery',city:'Казань',street:'Мира, 1',payment:'qr_cash',who:'me',expected_delivery:'250'};
const other={who:'other',r_name:'Другой получатель',r_phone:'8 (900) 222-22-22'};

async function fixture({role='owner',zone,settings=offer,worker,trial=false,cents=150000}={}){
  const raw={...settings};
  const point={point:'Варшавка',city:'Москва',address:'Пример, 7',hours:'10–18'};
  const db={query:async sql=>{
    assert.match(sql,/^SELECT /);
    if(sql.includes('to_regclass'))return {rows:[{present:true}]};
    if(sql.endsWith("key='checkout'"))return {rows:[{value:JSON.stringify(raw)}]};
    assert.ok(sql.endsWith("key='delivery_zones'"));
    return {rows:zone?[{version:'1',value:JSON.stringify({enabled:true,zones:[zone]})}]:[]};
  }};
  const desk={options:async()=>({pickup:[point]}),terms:create(read=>read(db),{})};
  const item={id:11,sku:'SKU-11',brand:'Лига',name:'Корм',pack:'5 кг',cents,
    linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};
  const snapshot=build({rows:[item],expected:1,source:'local',readOnly:true},'local',0);
  const session={role,token:randomUUID(),orderWarehouse:'Варшавка'};
  const requests=[],submissions=[];
  const ctx={snapshot,session,desk,role,kind:role,current:()=>true,sid:randomUUID(),
    send:(status,body)=>({status,body}),redirect:location=>({status:303,location}),
    checkout:{async place(input){
      requests.push(input);
      if(worker)return worker.place(input);
      return {order:{total:input.expectedCents/100,items:[{id:item.id,sku:item.sku,pack:item.pack,unit:cents,qty:1}],
        details:{version:2,kind:role,recipientOther:input.fields.recipient==='other',recipientPhone:input.fields.recipientPhone,
          onecNotes:{order:'Внутреннее'},managerName:'Сотрудник',routingNotice:'Не показывать',buyer_phone:'+70000000002'}}};
    }}};
  if(!trial)Object.assign(ctx,{orderAccess:{identity:{customerId:18}},orders:{submit:async input=>{
    submissions.push(input);
    return {path:'/receipt'};
  }}});
  const go=(path,b)=>handle({...ctx,path,post:!!b,b:b&&{...b,kind:role,token:session.token}});
  await go('/cart/add',{id:'11'});
  const form=await go('/checkout');
  assert.equal(form.status,200);
  const {key}=session.shop.quote;
  return {go,form,session,desk,raw,submissions,requests,submit:fields=>go('/checkout',{key,...fields})};
}

test('Заводчик и владелец проходят расчёт V2 с другим получателем и согласованным тарифом',async t=>{
  const worker=checkout();
  t.after(()=>worker.close());
  for(const role of ['breeder','owner']){
    const {session,submit,requests,submissions,form}=await fixture({role,worker});
    assert.deepEqual(session.shop.quote.settings.payments,['qr_cash',prepaid]);
    assert.doesNotMatch(JSON.stringify(session.shop.quote.settings)+form.body,/Скрытый метод|Безналичная|onecPaymentForms/);
    const date=moscowDay(2);
    const result=await submit({...delivery,...other,date,slot:'10–15',payment:prepaid});
    assert.equal(result.location,'/receipt',result.body?.match(/role="alert">([^<]+)/)?.[1]);
    assert.equal(requests[0].expectedCents,150000);
    assert.equal(requests[0].fields.payment,'online');
    const {record,buyer}=submissions[0],d=record.details;
    assert.deepEqual(buyer,{id:18,kind:role});
    assert.deepEqual([d.payment,d.feeCents,record.total,d.date,d.interval],[prepaid,25000,1750,date,'10–15']);
    assert.deepEqual([d.recipientOther,d.recipientName,d.recipientPhone],[true,other.r_name,'+79002222222']);
    assert.doesNotMatch(JSON.stringify(d),/Проверка|7000000000[23]|onecNotes|managerName|routingNotice/);
    assert.equal(size(session),0);
  }
});

test('Проверка тарифа, доступных оплат, времени и получателя до отправки в V2',async()=>{
  const {submit,requests,raw,session}=await fixture();
  for(const extra of [{expected_delivery:'0'},{expected_delivery:undefined},{payment:'online'},{payment:disabled},
    {slot:'Ночью'},{date:moscowDay(-1)},{date:'2030-02-30'},{who:'admin'},{...other,r_phone:'+790022222222'},{...other,r_name:''}]){
    assert.equal((await submit({...delivery,...extra})).status,422,JSON.stringify(extra));
  }
  for(const extra of [{onec_comment:'Личное'},{feeCents:'0'},{managerName:'Тест'},{recipientPhone:other.r_phone}])
    assert.equal((await submit({...delivery,...extra})).status,400);
  raw.courier_price=100;
  assert.equal((await submit({...delivery,expected_delivery:'100'})).status,422);
  assert.equal(size(session),1);
  assert.equal(requests.length,0);
});

test('Комментарий покупателя хранится в заказе и черновике отдельно от адреса и не переносится при повторе',async()=>{
  for(const role of ['breeder','owner']){
    const shop=await fixture({role});
    assert.equal(shop.form.body.match(/name="comment"/g)?.length,1);
    assert.match(shop.form.body,/Комментарий к заказу<textarea name="comment"[^>]*maxlength="500"/i);
    const invalid=await shop.submit({...delivery,comment:'я'.repeat(501)});
    assert.equal(invalid.status,422);
    assert.match(invalid.body,/до 500 символов/);
    assert.equal((await shop.submit({...delivery,comment:'abc\0'})).status,422);
    assert.equal((await shop.submit({...delivery,orderNote:'Подмена'})).status,400);
    const retry=await shop.submit({...delivery,comment:'</textarea><script>',payment:disabled});
    assert.equal(retry.status,422);
    assert.match(retry.body,/&lt;\/textarea&gt;&lt;script&gt;<\/textarea>/);
    assert.equal(shop.requests.length,0);
    const comment='я'.repeat(500);
    const pickup={method:'pickup',point:'0',expected_delivery:'0',payment:'qr_cash',addr_note:'Лишнее',comment};
    assert.equal((await shop.submit(pickup)).location,'/receipt');
    const d=shop.submissions[0].record.details;
    assert.equal(d.orderNote,comment);
    assert.equal(d.addr_note,undefined);
    assert.ok(!JSON.stringify(shop.requests[0].fields).includes(comment));
    const trial=await fixture({role,trial:true});
    const form={...delivery,addr_note:'Вторая дверь',comment:'  Для щенка\r\nМожно позвонить  '};
    assert.equal((await trial.submit(form)).location,'/purchases');
    const draft=trial.session.shop.history[0];
    assert.equal(draft.orderNote,'Для щенка\nМожно позвонить');
    assert.equal(draft.addr_note,form.addr_note);
    const card=require('../customerHistory.cts').card(trial.session,draft,role).content;
    assert.match(card,/Для щенка\nМожно позвонить/);
    assert.match(card,/Вторая дверь/);
    assert.equal((await trial.go('/cart',{action:'repeat',id:String(draft.number),key:draft.repeatKey})).location,'/cart');
    assert.doesNotMatch((await trial.go('/checkout')).body,/Для щенка|Вторая дверь/);
  }
});

test('Динамические тарифы. Покупатель может запросить дату вне расписания, стоимость сверяется всегда',async()=>{
  const {desk,submit,submissions}=await fixture({zone:route});
  const {quote}=await desk.terms.quote({...delivery,goods:'1500'});
  const form={...delivery,date:quote.dates[0],expected_delivery:'249.75'};
  for(const extra of [{date:''},{date:moscowDay(-1)},{slot:'10–15'},{expected_delivery:'0'}])
    assert.equal((await submit({...form,...extra})).status,422);
  assert.equal((await submit(form)).location,'/receipt');
  assert.equal(submissions[0].record.total,1749.75);
  assert.equal(submissions[0].record.details.date,quote.dates[0]);
  assert.doesNotMatch(JSON.stringify(submissions[0].record),/Служебный маршрут|Внутреннее|Не показывать|Сотрудник/);
  const small=await fixture({zone:route,cents:90000});
  assert.equal((await small.submit(form)).status,422);
  const outside=await fixture({zone:route});
  const unknown={...form,city:'Хабаровск',date:moscowDay(7),expected_delivery:''};
  assert.equal((await outside.submit({...unknown,expected_delivery:'0'})).status,422);
  assert.equal((await outside.submit(unknown)).location,'/receipt');
  assert.equal(outside.submissions[0].record.details.feeCents,null);
  assert.equal(outside.submissions[0].record.details.date,unknown.date);
});

test('Самовывоз без курьерских данных, бесплатная доставка и пробный чек без внутренних полей',async()=>{
  const closed=await fixture({settings:{...offer,courier:false}});
  assert.equal((await closed.submit(delivery)).status,422);
  const pickup={...delivery,method:'pickup',point:'0',slot:'Мусор',date:'Вчера'};
  assert.equal((await closed.submit(pickup)).status,422);
  assert.equal((await closed.submit({...pickup,expected_delivery:'0'})).location,'/receipt');
  const d=closed.submissions[0].record.details;
  assert.equal(d.feeCents,0);
  assert.equal(d.point,'Варшавка');
  assert.doesNotMatch(JSON.stringify(d),/Казань|Мусор|Вчера|shadow-pickup|Мира/);
  const free=await fixture({cents:300000});
  assert.equal((await free.submit({...delivery,expected_delivery:'0'})).location,'/receipt');
  assert.equal(free.submissions[0].record.details.feeCents,0);
  const trial=await fixture({trial:true});
  assert.equal((await trial.submit({...delivery,...other,payment:prepaid})).location,'/purchases');
  const {body}=await trial.go('/purchases');
  assert.match(body,/Счёт/);
  assert.match(body,/1\s750 ₽/);
  assert.doesNotMatch(body,/Другой получатель|Внутреннее|Безналичная|Сотрудник|Не показывать/);
});
