'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {prepare,change,matchesPickup,picker}=require('../shopCity');
const warehouses=[{id:'Варшавка',name:'Москва'},{id:'СПБ',name:'Санкт-Петербург'}];

test('Выбор склада учитывает только доступные города и не изменяет адрес',()=>{
  const profile={role:'owner',personal:{city:'Тверь',street:'Улица, 1'}};
  prepare(profile,warehouses,{city:'г. Санкт Петербург'});
  assert.equal(profile.orderWarehouse,'СПБ');
  const form=picker(profile,'/account').content;
  assert.doesNotMatch(form,/Краснодар|<select|Применить/);
  const buttons=form.match(/<button\b[^>]*>/g);
  assert.equal(buttons.length,warehouses.length);
  for(const {id} of warehouses){
    const button=buttons.find(tag=>tag.includes('value="'+id+'"'));
    assert.match(button,/type="submit"/);
    assert.match(button,/name="orderWarehouse"/);
    const active=id===profile.orderWarehouse;
    assert.ok(button.includes('aria-pressed="'+active+'"'));
    assert.equal(/\bdisabled\b/.test(button),active);
  }
  profile.personal.orderWarehouse='Варшавка';
  prepare(profile,warehouses,{city:'СПб'});
  assert.equal(profile.orderWarehouse,'Варшавка');
  prepare(profile,warehouses.slice(1));
  assert.equal(profile.orderWarehouse,'СПБ');
  assert.equal(profile.personal.city,'Тверь');
  prepare(profile,[]);
  assert.equal(picker(profile,'/account'),'');
  assert.equal(profile.orderWarehouse,undefined);
  assert.equal(matchesPickup('Варшавка',{point:'Варшавка',city:'г.Москва'}),true);
  assert.equal(matchesPickup('СПБ',{point:'Варшавка',city:'Санкт-Петербург'}),false);
  assert.equal(matchesPickup('СПБ',{point:'Пункт 1',city:'Краснодар'}),false);
});

test('Пока оформляется заказ город не меняется. Возврат к прежнему городу не восстанавливает подтверждение',()=>{
  const profile={role:'breeder',personal:{favorites:[11],city:'Краснодар'}};
  prepare(profile,warehouses);
  profile.shop={busy:true,quote:{key:'old'},lines:new Map([[11,{qty:2}]])};
  let saved;
  const post=orderWarehouse=>change({profile,b:{orderWarehouse,returnTo:'/checkout'},
    save:data=>{saved=data},send:code=>code,redirect:path=>path});
  assert.equal(post('СПБ'),409);
  assert.equal(saved,undefined);
  assert.equal(profile.shop.quote.key,'old');
  profile.shop.busy=false;
  assert.equal(post('СПБ'),'/checkout');
  assert.equal(post('Варшавка'),'/checkout');
  assert.deepEqual(saved,{favorites:[11],city:'Краснодар',orderWarehouse:'Варшавка'});
  assert.equal(profile.shop.quote,undefined);
  assert.equal(profile.shop.lines.get(11).qty,2);
});
