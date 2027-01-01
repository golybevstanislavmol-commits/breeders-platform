'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const prices=require('../discountPrice.mts');

const item={id:42,sku:'SKU-42',pack:'400 г'};
const product={...item,cents:10705};
const campaign={id:'one',items:[item],name:'Июль',percent:10,start:100,end:200,roles:['owner'],channels:['shop']};

test('Прайс сохраняет копейки, скидка округляется до ближайшей копейки за единицу',()=>{
  for(const cents of [0,1,99,100,101,10705,30001]){
    assert.deepEqual(prices.quote([],{...product,cents},'owner','shop'),{cents,percent:0});
  }
  assert.equal(prices.reduce(10705,10),9635);
  assert.equal(prices.reduce(100,99),1);
  assert.equal(prices.reduce(0,10),0);
  assert.deepEqual(prices.quote([campaign],{...product,cents:1},'owner','shop'),{cents:1,percent:0});
});

test('Срок, остановка, точная фасовка, профиль, канал и наибольшая скидка',()=>{
  const store={profiles:new Map([['catalog/discounts/v1',{campaigns:[
    campaign,{...campaign,id:'two',percent:15},{...campaign,id:'off',percent:90,stoppedAt:1}]}]])};
  assert.deepEqual(prices.active(store,99),[]);
  assert.deepEqual(prices.active(store,200),[]);
  for(const time of [100,199]){
    const list=prices.active(store,time);
    assert.equal(list.length,2);
    const quote=(p={},r='owner',c='shop')=>prices.quote(list,{...product,...p},r,c);
    assert.deepEqual(quote(),{percent:15,start:100,end:200,cents:9099,name:'Июль'});
    for(const p of [{id:11},{pack:'200 г'},{sku:'SKU-43'}])assert.equal(quote(p).percent,0);
    assert.equal(quote({},'breeder').percent,0);
    assert.equal(quote({},'owner','desk').percent,0);
  }
});

test('Сотрудники видят условия по роли и каналу, цена каждого клиента остаётся отдельной',()=>{
  const snapshot=require('../catalog.cts').build({readOnly:true,source:'test',expected:1,
    rows:[{...product,name:'Корм',linked:true}]},'test',1);
  const rates=[campaign,{...campaign,id:'desk',name:'Отдел',channels:['desk'],percent:20,roles:['owner','breeder']}];
  for(const role of ['manager','lead','admin']){
    const catalog=prices.project(snapshot,rates,role);
    const p=catalog.products[0];
    assert.equal(p.discount.conditional,true);
    assert.deepEqual(p.discount.rates.map(r=>[r.cents,r.shop,r.desk]),[[8564,[],['owner','breeder']],[9635,['owner'],[]]]);
    const html=require('../view.cts').catalog({snapshot:catalog,role,profile:{role},token:'t',query:new URLSearchParams('id=42')});
    assert.match(html,/от 85,64 ₽/);
    assert.match(html,/96,35 ₽ · Владелец · самостоятельно/);
    assert.match(html,/Заводчик и владелец · через менеджера/);
    assert.doesNotMatch(html,/action="\/cart\/add"/);
  }
  assert.equal(prices.project(snapshot,rates,'owner').products[0].owner,9635);
  assert.equal(prices.project(snapshot,rates,'breeder').products[0].discount,undefined);
  const common={...campaign,roles:['owner','breeder'],channels:['desk','shop']};
  const all=prices.project(snapshot,[common],'admin').products[0];
  assert.equal(all.discount.conditional,false);
  assert.equal(all.discount.rates.length,1);
  assert.equal(prices.project(snapshot,[campaign],'lead').products[0].discount.conditional,true);
  assert.equal(snapshot.products[0].owner,10705);
  assert.equal(snapshot.products[0].discount,undefined);
});

test('Формула для браузера работает без типов, импортов и внешних переменных',()=>{
  const browser=require('node:vm').runInNewContext('('+prices.reduce.toString()+')');
  for(const cents of [0,1,2,105,10705,12345678]){
    for(const percent of [0,1,10,50,99,100]){
      assert.equal(browser(cents,percent),prices.reduce(cents,percent));
    }
  }
  assert.equal(browser(10705,10),9635);
  assert.equal(browser(1,99),1);
  assert.equal(browser(105,50),53);
});

test('У фасовки без цены скидка не создаёт цену в магазине и в подборе',()=>{
  const rate=[{...campaign,roles:['owner','breeder'],channels:['shop','desk']}];
  const pack={...product,cents:null};
  for(const kind of ['owner','breeder']){
    for(const channel of ['shop','desk']){
      assert.deepEqual(prices.quote(rate,pack,kind,channel),{cents:null,percent:0});
    }
  }
});
