'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {build}=require('../catalog.cts');
const {handle,size}=require('../shop.cts');

async function setup(role){
  const product={id:40,sku:'40',name:'Корм',pack:'1 кг',cents:20000,linked:true,
    onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};
  const snapshot=build({source:'test',expected:1,rows:[product],readOnly:true},'test',Date.now());
  const point={point:'Варшавка',city:'Москва',address:'Мира, 4'};
  const desk={options:async()=>({pickup:[{...point}]})};
  const session={role,token:randomUUID(),orderWarehouse:'Варшавка',personal:{addresses:[],addressVersion:randomUUID()}};
  const sent=[];
  const context={role,kind:role,snapshot,session,desk,current:()=>true,sid:randomUUID(),
    orderAccess:{identity:{customerId:1}},orders:{submit:async input=>{sent.push(input);return {path:'/receipt'}}},
    checkout:{place:async({fields,expectedCents})=>({order:{total:expectedCents/100,
      items:[{...product,unit:product.cents,qty:+fields.qty_40}],details:{version:2,kind:role,
        recipientOther:fields.recipient==='other',recipientPhone:fields.recipientPhone}}})},
    send:(status,body)=>({status,body}),redirect:location=>({status:303,location})};
  function visit(path,body){return handle({...context,path,post:!!body,b:body&&{...body,kind:role,token:session.token}})}
  const add=()=>visit('/cart/add',{id:'40'});
  const checkout=body=>visit('/checkout',body);
  const open=async()=>{
    const page=await checkout();
    assert.equal(page.status,200);
    return page.body.match(/name="key" value="([^"]+)"/)[1];
  };
  await add();
  return {open,checkout,add,session,sent,point,desk,context};
}

test('Вторая вкладка с той же корзиной не аннулирует подтверждение, заказ создаётся один раз',async()=>{
  for(const role of ['owner','breeder']){
    const {open,checkout,session,sent}=await setup(role);
    const first=await open(),second=await open();
    assert.equal(second,first);
    const body={method:'delivery',payment:'qr_cash',city:'Москва',street:'Лесная, 2',flat:'7',intercom:'11',
      addr_note:'Со двора',comment:'После обеда',who:'other',r_name:'Тестовый получатель',r_phone:'+79001234567'};
    const [a,b]=await Promise.all([checkout({...body,key:first}),checkout({...body,key:second})]);
    assert.equal(a.location,'/receipt');
    assert.equal(b.status,409);
    assert.equal((await checkout({...body,key:first})).status,409);
    assert.equal(sent.length,1);
    const {details}=sent[0].record;
    assert.deepEqual([details.recipientName,details.recipientPhone,details.street,details.intercom,details.addr_note,details.orderNote],
      [body.r_name,body.r_phone,body.street,body.intercom,body.addr_note,body.comment]);
    assert.equal(size(session),0);
  }
});

test('Старая вкладка не может подтвердить изменённый заказ, адресную книгу или пункт выдачи',async()=>{
  const {open,checkout,add,session,sent,point,context}=await setup('owner');
  const stale=async change=>{
    const key=await open();
    await change();
    assert.notEqual(await open(),key);
    assert.equal((await checkout({method:'pickup',point:'0',payment:'qr_cash',key})).status,409);
    assert.equal(sent.length,0);
  };
  await stale(add);
  await stale(()=>{point.address='Другой дом, 5'});
  await stale(()=>{session.personal.addressVersion=randomUUID()});
  await stale(()=>{context.notification={revision:()=>2,get:()=>''}});
  await stale(()=>{session.orderWarehouse='СПБ'});
});

test('Запоздалый ответ второй вкладки не подменяет обновлённые условия самовывоза',async()=>{
  const {open,checkout,point,desk,sent}=await setup('owner');
  const key=await open();
  const ready=Promise.withResolvers();
  const getPoints=desk.options;
  desk.options=()=>ready.promise;
  const older=checkout();
  desk.options=getPoints;
  const oldPoint={...point};
  point.address='Пункт после обновления, 6';
  const latest=await open();
  assert.notEqual(latest,key);
  ready.resolve({pickup:[oldPoint]});
  assert.equal((await older).location,'/cart');
  assert.equal((await checkout({key:latest,method:'pickup',point:'0',payment:'qr_cash'})).location,'/receipt');
  assert.equal(sent.length,1);
  assert.equal(sent[0].record.details.pickup_location.address,point.address);
});
