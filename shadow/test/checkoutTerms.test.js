'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {shopScreen}=require('../dist/server.cjs');
const {config}=require('../deskTerms.mts');
const rules=require('../checkoutTerms.mts');

const points=[
  {point:'Варшавка',city:'Москва',address:'Лесная, 3',hours:'10–19',note:'Въезд <А>'},
  {point:'Филиал',city:'Москва',address:'Петровка, 7',hours:'11–18',note:''}
];
const saved={id:'one',label:'Питомник',city:'Москва',street:'Озерная, 21',intercom:'0098',internal:'Не выдавать'};
const addressVersion='current';
function render(values){
  const settings={...config({days:2,slots:['9–11','11–14']}),addresses:[saved],addressVersion};
  return shopScreen({screen:'checkout',kind:'breeder',orderKey:'key',token:'token',items:[],
    email:{text:'',limit:160},sections:{settings,points,rules,values}});
}
function field(html,name,selected=false){
  const matches=html.match(/<input\b[^>]+>/g).filter(tag=>tag.includes('name="'+name+'"')&&(!selected||/\schecked\b/.test(tag)));
  assert.equal(matches.length,1,name);
  return matches[0];
}

test('Оформление после ошибки сохраняет выбор адреса, получателя и оплаты без внутренних полей',()=>{
  const html=render({method:'delivery',addr:saved.id,intercom:'неподтверждённый код',
    who:'other',r_name:'Получатель <А>',r_phone:'+70000000012',slot:'11–14',payment:'online'});
  assert.match(field(html,'method',true),/value="delivery"/);
  assert.match(field(html,'addr',true),/value="one"/);
  assert.match(field(html,'addressVersion'),/value="current"/);
  assert.match(field(html,'intercom'),/value="0098"/);
  assert.match(field(html,'who',true),/value="other"/);
  assert.match(field(html,'r_name'),/value="Получатель &lt;А&gt;"/);
  assert.match(field(html,'r_phone'),/value="\+70000000012"/);
  for(const item of ['11–14','online'])
    assert.match(html,new RegExp('<option\\b(?=[^>]*selected)[^>]*value="'+item+'"'));
  assert.doesNotMatch(html,/Не выдавать|неподтверждённый|onec_comment|onec_delivery|data-payment-note|data-receipt/);
});

test('При правке адреса сохраняются введённые поля и выбор пункта выдачи',()=>{
  const html=render({method:'pickup',point:'1',addr:saved.id,addr_edit:'1',intercom:'0023',addr_note:'<у ворот>'});
  assert.match(field(html,'addr_edit'),/value="1"/);
  assert.match(field(html,'intercom'),/value="0023"/);
  assert.match(html,/<textarea name="addr_note"[^>]*>&lt;у ворот&gt;<\/textarea>/);
  assert.match(field(html,'method',true),/value="pickup"/);
  const point=field(html,'point',true);
  assert.match(point,/value="1"/);
  assert.match(point,/data-place="Москва, Петровка, 7"/);
  assert.match(html,/Въезд &lt;А&gt;/);
  assert.doesNotMatch(html,/desk-places|data-approved-only/);
});

test('Повтор после переезда склада просит выбрать пункт заново и не копирует получателя и служебный текст',()=>{
  const {page}=require('../desk.cts');
  const options={working:true,settings:config(),pickup:points,warehouses:[],managers:[]};
  const previous={method:'pickup',point:points[1].point,payment:'cash',
    pickup_location:{city:'Москва',address:'Старый дом, 1'},for_other:true,name:'Другой получатель',
    notes:{order:'Старое примечание',delivery:'Старый комментарий'}};
  const html=page(options,{token:'token',role:'admin'},{subject:'u1',name:'Клиент'},
    {id:'42',lines:[],details:previous});
  assert.match(html,/Адрес склада изменился/);
  assert.match(html,/В заказе · Москва, Старый дом, 1/);
  assert.equal(html.match(/<details class="desk-places"/g)?.length,1);
  const inputs=html.match(/<input\b[^>]+>/g).filter(tag=>tag.includes('name="point"'));
  assert.equal(inputs.length,2);
  assert.ok(inputs.every(tag=>/\srequired\b/.test(tag)&&!/\schecked\b/.test(tag)));
  assert.doesNotMatch(html,/Другой получатель|Старое примечание|Старый комментарий/);
  assert.match(html,/<option\b(?=[^>]*selected)[^>]*value="qr_cash"/);
  assert.equal(html.match(/name="onec_comment"/g)?.length,1);
});
