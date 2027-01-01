'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {prepare,change,matchesPickup}=require('../shopCity.mts');
const {navigation}=require('../shop.cts');
const warehouses=[{id:'Варшавка',name:'Москва'},{id:'СПБ',name:'Санкт-Петербург'}];

test('Выбор склада учитывает только доступные города и не изменяет адрес',()=>{
  const profile={role:'owner',personal:{city:'Тверь',street:'Улица, 1'}};
  prepare(profile,warehouses,{city:'г. Санкт Петербург'});
  assert.equal(profile.orderWarehouse,'СПБ');
  const header=()=>navigation(profile,null,'/account').tools.content;
  const form=header().match(/<form class="shop-city"[^>]*>[\s\S]*?<\/form>/)[0];
  assert.doesNotMatch(form,/Краснодар|<button|Применить/);
  assert.match(form,/<select name="orderWarehouse" aria-label="Город заказа" required="">/);
  assert.equal(form.match(/<option\b/g)?.length,warehouses.length);
  assert.match(form,/<option value="СПБ" selected="">Санкт-Петербург/);
  assert.match(form,/<option value="Варшавка"\s*>Москва/);
  profile.personal.orderWarehouse='Варшавка';
  prepare(profile,warehouses,{city:'СПб'});
  assert.equal(profile.orderWarehouse,'Варшавка');
  prepare(profile,warehouses.slice(1));
  assert.equal(profile.orderWarehouse,'СПБ');
  assert.equal(profile.personal.city,'Тверь');
  prepare(profile,[]);
  assert.doesNotMatch(header(),/class="shop-city"/);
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

test('Город меняется на странице избранного, состав списка сохраняется',()=>{
  for(const role of ['breeder','owner']){
    const profile={role,personal:{favorites:[3,8]}};
    prepare(profile,warehouses);
    const post=returnTo=>change({profile,b:{orderWarehouse:'СПБ',returnTo},save(){},send:code=>code,redirect:path=>path});
    assert.equal(post('/favorites'),'/favorites');
    assert.deepEqual(profile.personal,{favorites:[3,8],orderWarehouse:'СПБ'});
    assert.equal(post('/favorites?kind=other'),422);
    assert.equal(post('//favorites'),422);
    assert.equal(post(['/catalog']),422);
    assert.equal(post(undefined),422);
    const pricing='/purchases?order=q00000000-0000-4000-8000-000000000001';
    assert.equal(post(pricing),pricing);
    assert.equal(post(pricing+'&other=1'),422);
    assert.equal(post('/app/site'),role==='breeder'?'/app/site':422);
  }
});
