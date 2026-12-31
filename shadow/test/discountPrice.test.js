'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const prices=require('../discountPrice');

const item={id:42,sku:'SKU-42',pack:'400 г'};
const product={...item,cents:10705};
const campaign={id:'one',items:[item],name:'Июль',percent:10,start:100,end:200,roles:['owner'],channels:['shop']};

test('До умножения округляем цену за единицу вверх с акцией или без неё',()=>{
  for(const [cents,rounded] of [[0,0],[1,100],[99,100],[100,100],[101,200],[10705,10800],[30001,30100]]){
    assert.equal(prices.whole(cents),rounded);
    assert.deepEqual(prices.quote([],{...product,cents},'owner','shop'),{cents:rounded,percent:0});
  }
  assert.equal(prices.reduce(10705,10),9800);
  assert.equal(prices.reduce(100,99),100);
  assert.equal(prices.reduce(0,10),0);
  assert.deepEqual(prices.quote([campaign],{...product,cents:100},'owner','shop'),{cents:100,percent:0});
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
    assert.deepEqual(quote(),{percent:15,start:100,end:200,cents:9200,name:'Июль'});
    for(const p of [{id:11},{pack:'200 г'},{sku:'SKU-43'}])assert.equal(quote(p).percent,0);
    assert.equal(quote({},'breeder').percent,0);
    assert.equal(quote({},'owner','desk').percent,0);
  }
});
