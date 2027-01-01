'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {build,orderable}=require('../catalog.cts');
const {search}=require('../catalogSearch.cts');
const {render}=require('../storefront.mts');
const dashboard=require('../dashboard.cts');
const shop=require('../shop.cts');

function fixture(role,priceState,manual=false){
  const row={id:10,name:'Корм с индейкой',brand:'Тест',pack:'1 кг',sku:'SKU10',linked:true,
    onec_ref:'item',onec_pack:'box',onec_units:1,cents:14999};
  const snap=build({source:'test',expected:1,readOnly:true,rows:[row],excluded:[{
    ...row,id:11,name:'Корм без цены',sku:'SKU11',unpriced:true,cents:0,active:false}]},'test',1);
  const snapshot=orderable(snap);
  snapshot.priceState=priceState;
  const id=manual?11:10,token='csrf';
  const profile={role,token,personal:{entries:[],favorites:[]}};
  const ctx={snapshot,role,token,profile,kind:role,session:profile,current:()=>true,post:true,
    send:code=>code,redirect:()=>303};
  const page=(favoritesPage=false)=>render({...ctx,favoritesPage,query:new URLSearchParams(favoritesPage?{}:{id})}).content;
  const save=favoriteState=>dashboard.show({...ctx,path:'/profile',b:{id:String(id),action:'favorite',favoriteState}});
  const add=()=>shop.handle({...ctx,path:'/cart/add',b:{id:String(id),token,kind:role}});
  return {add,page,save,profile,snapshot,id};
}

test('Смена вида цены на том же снимке не оставляет прежнюю цену в поиске',()=>{
  const {snapshot}=fixture('owner','ready');
  const price=role=>search(snapshot,role,{q:'SKU10'}).list[0].price;
  assert.equal(price('owner'),149.99);
  snapshot.priceState='unassigned';
  assert.equal(price('owner'),null);
  assert.equal(price('breeder'),149.99);
  snapshot.priceState='ready';
  assert.equal(price('owner'),149.99);
});

for(const role of ['owner','breeder'])test('Доступность цены в поиске, карточке, избранном и корзине · '+role,async()=>{
  for(const state of [undefined,'ready','unassigned','waiting','error'])for(const manual of [false,true]){
    const {add,page,save,profile,snapshot,id}=fixture(role,state,manual);
    const visible=!manual&&!(role==='owner'&&state==='unassigned');
    const allowed=!state||state==='ready'||role==='breeder'&&!manual;
    const hit=search(snapshot,role,{}).list.find(p=>p.id===id);
    assert.equal(hit.price,visible?149.99:null);
    assert.equal(page().includes('action="/cart/add"'),allowed);
    assert.equal(save('1'),allowed?303:422);
    assert.equal(page(true).includes('action="/cart/add"'),allowed);
    assert.equal(await add(),allowed?303:409);
    if(!allowed)continue;
    assert.equal(profile.shop.lines.get(id).unit,manual?null:14999);
    // Removing a saved item stays possible after a pack is withdrawn.
    snapshot.stale=true;
    assert.match(page(true),/Убрать из избранного/);
    assert.equal(save('0'),303);
    assert.deepEqual(profile.favorites,[]);
    assert.equal(save('1'),422);
  }
});

const {priceFor,canBuy,manual,orderable:canOrder}=require('../catalogPrice.mts');

test('Цена в копейках должна быть целой и положительной. Ноль сам по себе не даёт права на ручную цену',()=>{
  for(const kind of ['owner','breeder']){
    const price=priceFor(kind,{priceState:'ready'});
    for(const invalid of [0,-1,0.1,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'101',null,undefined]){
      const product={linked:true,[kind]:invalid};
      assert.equal(price(product),null);
      assert.equal(canOrder({},product,kind),false);
      assert.equal(manual({},{...product,manualPrice:true},kind),invalid===null);
    }
    const product={linked:true,[kind]:1};
    assert.equal(price(product),1);
    assert.equal(canBuy({},product,kind),true);
    assert.equal(canBuy({stale:true},product,kind),false);
    assert.equal(canBuy({},{...product,linked:false},kind),false);
    assert.equal(canOrder({},{...product,manualPrice:true},kind),false);
    assert.equal(canOrder({},undefined,kind),false);
  }
});

test('Фасовка вне витрины доступна для ручной цены только при повторе и готовом прайсе',()=>{
  const pack={linked:false,manualPrice:true,repeatOnly:true,owner:null,breeder:null};
  for(const kind of ['owner','breeder']){
    assert.equal(canOrder({},pack,kind),false);
    assert.equal(manual({},pack,kind,true),true);
    assert.equal(manual({},{...pack,repeatOnly:false},kind,true),false);
    assert.equal(manual({},{...pack,manualPrice:false},kind,true),false);
    for(const snapshot of [{stale:true},{priceState:'unassigned'},{priceState:'waiting'},{priceState:'error'}]){
      assert.equal(manual(snapshot,pack,kind,true),false);
    }
  }
});
