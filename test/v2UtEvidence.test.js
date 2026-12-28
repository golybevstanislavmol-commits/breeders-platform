'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const ut=require('../src/services/v2/ut');
const {zero}=require('../src/onec/identity');
const order={id:7,edit_revision:1,total:50,items:[{id:2,sku:'A',qty:2,cash:5000}],details:{warehouse:'W',feeCents:0}};
const doc=ut.payload(order,{company:'test'});
const base={posted:true,company:'test',revision:1,total:5000};
const sale={...doc,...base,ref:'R',number:'00УТ-001117'};
const bill={...base,ref:'B',orderRef:sale.ref,code:'CODE'};
const link=ut.recover(doc,[sale],[bill]);
const line={id:2,series:'aabbccdd-0001-0002-0003-000000000007',qty:2,stage:'shipped',warehouse:'W',posted:true,revision:1};
const row={method:'transfer',posted:true,ref:'P',orderRef:'R',paid:5000,bill:'B',code:'CODE',purpose:'Оплата по заказу клиента №УТ-1117 от 01.01.2027'};
test('UT-03 UT-06 UT-07 · удалённые документы, сторно и пустые ключи не подтверждают операции',()=>{
  assert.ok(link.ok);
  for(const flags of [{DeletionMark:true},{deleted:true},{reversed:true},{Сторно:true},{DeletionMark:'false'},{posted:true,Posted:false}]){
    assert.equal(ut.recover(doc,[{...sale,...flags}],[bill]).ok,false);
    assert.equal(ut.recover(doc,[sale],[{...bill,...flags}]).ok,false);
    assert.equal(ut.stock(order,[{...line,...flags}]).covered,false);
    const payment=ut.money(link,[{...row,...flags}]);
    assert.equal(payment.manual,true);
    assert.equal(payment.paid,0);
  }
  for(const ref of [zero,' ',123]){
    assert.equal(ut.recover(doc,[{...sale,ref}],[{...bill,orderRef:ref}]).ok,false);
    assert.equal(ut.recover(doc,[sale],[{...bill,ref}]).ok,false);
    assert.equal(ut.stock(order,[{...line,series:ref}]).covered,false);
  }
});
test('UT-06 · одна серия GUID в разном регистре не закрывает недостачу товара',()=>{
  const a={...line,qty:1};
  assert.equal(ut.stock(order,[a,{...a,series:a.series.toUpperCase()}]).shipped,false);
  assert.equal(ut.stock(order,[a,{...a,series:a.series.slice(0,-1)+'8'}]).shipped,true);
});
test('UT-07 · однозначный номер заказа и код счёта для перевода, без совпадения по части номера',()=>{
  for(const purpose of ['Оплата по №00УТ-001117.','ут-1117','УТ-1117, сумма 50 рублей'])assert.equal(ut.money(link,[{...row,purpose}]).paid,5000);
  for(const purpose of [['УТ-1117'],'УТ-1117/1','УТ-1117А','УТ-1117-02','ёУТ-1117','УТ-1117 и УТ-11172','УТ-1117, УТ-1117/2']){
    assert.equal(ut.money(link,[{...row,purpose}]).paid,0,String(purpose));
  }
  assert.equal(ut.money({...link,code:' '},[{...row,code:' '}]).paid,0);
  assert.equal(ut.money(link,[{...row,ПроведеноБанком:false}]).paid,0);
  assert.equal(ut.money(link,[row,{...row,posted:false}]).manual,true);
});
