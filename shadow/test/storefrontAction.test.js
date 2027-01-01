'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {build}=require('../catalog.cts');
const {action,render}=require('../storefront.mts');
const {show}=require('../dashboard.cts');
const shop=require('../shop.cts');

function fixture(role='owner'){
  const rows=[1,2,3].map(id=>({id,sku:'Test-'+id,brand:'KLATZ!',name:'Сухой корм для кошек',
    category:'dry',pet:'cat',variant_group:12,pack:id+' кг',cents:id*10000,linked:true,
    onec_ref:'private-ref',onec_pack:'private-pack-'+id,onec_units:1}));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  snapshot.products[1].owner=25000;
  const token='local',favorites=[];
  const profile={role,token,personal:{entries:[],favorites},favorites,
    orderWarehouse:'Варшавка',warehouses:[{id:'Варшавка',name:'Москва'}]};
  const ctx={snapshot,profile,role,token};
  const callbacks={send:(code,body)=>({code,body}),redirect:to=>({to})};
  const settings=b=>show({...ctx,...callbacks,path:'/profile',post:!!b,b});
  const favorite=(favoriteState,id='2')=>settings({id,action:'favorite',favoriteState});
  const add=id=>shop.handle({...ctx,...callbacks,session:profile,kind:role,current:()=>true,
    path:'/cart/add',post:true,b:{token,kind:role,id}});
  const grid=query=>render({...ctx,query:new URLSearchParams(query)}).content;
  const fragment=(id='2')=>action({...ctx,id}).content;
  const saved=()=>render({...ctx,favoritesPage:true}).content;
  return {snapshot,profile,settings,favorite,add,grid,fragment,saved};
}

for(const role of ['owner','breeder']){
  test(role+' · Повторное сохранение или удаление избранного сохраняет заданное состояние',()=>{
    const {snapshot,profile,settings,favorite,fragment,saved}=fixture(role);
    assert.match(fragment(),/name="favoriteState" value="1"[^<]*<button [^>]*value="favorite" aria-pressed="false"/);
    for(let i=0;i<2;i++)assert.equal(favorite('1').to,'/favorites');
    assert.deepEqual(profile.favorites,[2]);
    assert.match(fragment(),/name="favoriteState" value="0"[^<]*<button [^>]*value="favorite" aria-pressed="true"/);
    assert.doesNotMatch(settings().body,/name="favoriteState"/);
    assert.match(saved(),/<h1>Избранное<\/h1>/);
    assert.match(saved(),/name="returnTo" value="\/favorites"/);
    assert.deepEqual(saved().match(/data-actions="\d+"/g),['data-actions="2"']);
    assert.match(saved(),/name="favoriteState" value="0"[^<]*<button [^>]*value="favorite" aria-pressed="true"/);
    for(const state of ['','yes','01',' 0',null,['1']])assert.equal(favorite(state).code,422);
    assert.deepEqual(profile.favorites,[2]);
    snapshot.products.splice(1,1);
    assert.match(saved(),/Товар недоступен[\s\S]+value="favorite" name="action">Убрать из избранного/);
    assert.doesNotMatch(saved(),/data-actions="/);
    for(let i=0;i<2;i++)assert.equal(favorite('0').to,'/favorites');
    assert.equal(favorite('1').code,422);
    assert.deepEqual(profile.favorites,[]);
    assert.match(saved(),/В избранном пока пусто/);
    assert.doesNotMatch(saved(),/Товар недоступен/);
    assert.match(fragment(),/data-favorites-count="0"/);
    assert.doesNotMatch(fragment(),/dc-actions/);
  });

  test(role+' · В ответе одна фасовка и итоги всей корзины по цене своей роли',async()=>{
    const {snapshot,add,favorite,grid,fragment}=fixture(role);
    await add('1');await add('2');await add('2');
    favorite('1');
    const updated=fragment();
    assert.match(updated,/^<div data-dc-fragment="action" data-warehouse="Варшавка"/);
    assert.deepEqual(updated.match(/data-actions="\d+"/g),['data-actions="2"']);
    assert.match(updated,/name="qty" value="2"/);
    assert.match(updated,/data-cart-count="3"/);
    assert.match(updated,/data-favorites-count="1"/);
    assert.match(updated,role==='owner'?/data-cart-total="600 ₽"/:/data-cart-total="500 ₽"/);
    assert.match(grid(),role==='owner'?/class="ll-cart-total">600 ₽/:/class="ll-cart-total">500 ₽/);
    assert.match(grid(),/class="ll-favorites-count">1</);
    assert.doesNotMatch(grid(),/dc-links|dc-cart-total/);
    assert.doesNotMatch(updated,/<img|dc-card|dc-pane|dc-packs|dc-grid|private-|Test-[13]/);
    snapshot.products[1][role]+=100;
    assert.match(fragment(),/data-cart-total=""/);
    assert.match(fragment(),/Проверить корзину/);
  });
}

test('Фасовка из корзины важнее избранного только в свободной выдаче покупателя',async()=>{
  const {grid,add,favorite}=fixture();
  assert.match(grid(),/data-group="12" data-product="1"/);
  favorite('1','3');
  assert.match(grid(),/data-group="12" data-product="3"/);
  await add('2');
  assert.match(grid(),/data-group="12" data-product="2"/);
  assert.match(grid(),/data-pack="2" aria-pressed="true"/);
  assert.match(grid(),/data-item="2"\s*>/);
  for(const q of ['id=1','q=Test-1','qs=Test-1&q=Test-1','brand=KLATZ%21','sort=cheap']){
    assert.match(grid(q),/data-group="12" data-product="1"/,q);
  }
  assert.match(grid('sort=expensive'),/data-group="12" data-product="3"/);
  const manager=fixture('manager');
  manager.profile.favorites.push(2);
  assert.match(manager.grid(),/data-group="12" data-product="1"/);
  assert.equal(manager.fragment(),'');
});
