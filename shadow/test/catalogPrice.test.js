'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {build,orderable}=require('../catalog');
const {search}=require('../catalogSearch');
const {render}=require('../storefront');
const dashboard=require('../dashboard');
const shop=require('../shop');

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
