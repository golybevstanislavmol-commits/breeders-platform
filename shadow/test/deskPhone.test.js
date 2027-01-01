'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {parse,normalize}=require('../phoneRules.mts');

test('Для заявки, поиска дублей и доставки действует одна маска',()=>{
  for(const input of ['+79123456789','79123456789','89123456789','9123456789',
    ' (912) 345-67-89','+7\u00a0(912)\u202f345‑67–89','8.912.345.67.89']){
    assert.deepEqual(parse(input),{display:'+7 (912) 345-67-89',number:'+79123456789'});
    assert.equal(normalize(input,true),'+79123456789');
  }
  assert.equal(parse('4951234567').display,'+7 (495) 123-45-67');
  assert.equal(parse('88001234567').display,'+7 (800) 123-45-67');
  assert.equal(normalize('+7 (812) 123-45-67'),'+78121234567');
  assert.equal(normalize('(812) 123-45-67'),'+78121234567');
});

test('Только полностью введённый телефон можно использовать для поиска дублей',()=>{
  for(const input of ['+79123456789','79123456789','89123456789','9123456789']){
    let current='';
    for(const [i,key] of [...input].entries()){
      const result=parse(current+key);
      assert.equal(result.number,i===input.length-1?'+79123456789':null);
      current=result.display;
    }
    assert.equal(parse(current+'1'),null);
  }
});

test('Маска не превращает вставку с лишними цифрами, добавочным или вторым номером в чужой контакт',()=>{
  for(const input of ['+7 912 345-67-8','8912345678','+791234567890','8988888888888888888',
    '89123456789                  0','+7 (912) 345-67-89 доб. 123','++79123456789',
    '8+9123456789','89123456789, 89123456789','№ 100','100',null,undefined,123]){
    assert.equal(normalize(input),null);
    assert.equal(normalize(input,true),null);
  }
});

test('Явный международный код допускается для отдельного получателя и не подменяется на +7',()=>{
  assert.equal(normalize('+375 29 000-00-03',true),'+375290000003');
  assert.equal(normalize('+375 29 000-00-03'),null);
  assert.equal(normalize('+1234567890123456',true),null);
  for(const input of ['+375290000000','+44 79123456789']){
    let current='';
    for(const key of input){
      const parsed=parse(current+key);
      if(parsed)current=parsed.display;
      assert.equal(normalize(current),null);
    }
  }
});
