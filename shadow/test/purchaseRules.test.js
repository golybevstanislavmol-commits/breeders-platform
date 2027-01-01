'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {validQty, pieceOptions, deskPrice} = require('../purchaseRules.mts');
const {rub} = require('../view.cts').helpers;
const notes = require('../noteRules.mts');

test('Шоубокс · шаг, скидка и копейки меняют только следующую операцию', () => {
  const options = qty => pieceOptions(28, qty, 2197, rub(2197), 2300, rub);
  const [single,group] = options(undefined);
  assert.equal(single.amount,rub(2197));
  assert.equal(group.amount,rub(61516));
  assert.equal(group.before,rub(64400));
  assert.equal(group.calculation,'28 шт. × '+rub(2197));
  const [small,large] = options(57);
  assert.equal(small.amount,large.amount);
  assert.equal(large.amount,rub(125229));
  assert.equal(large.before,rub(131100));
  assert.equal(large.label,'2 × 28');
  assert.equal(large.remainder,'+ 1 шт.');
  assert.equal(options(28)[1].lessDisabled,false);
  assert.equal(options(27)[1].lessDisabled,true);
  assert.equal(options(971)[1].moreDisabled,false);
  assert.equal(options(972)[1].moreDisabled,true);
  assert.equal(options(999)[0].moreDisabled,true);
  assert.equal(validQty(1000),false);
  for(const n of [0,1,-1,2.5,undefined,NaN,1000])assert.equal(pieceOptions(n,0,100,rub(100),undefined,rub),undefined);
});

test('Шоубокс без цены не заменяет пометку о ручной цене нулём', () => {
  const hint = 'Цену назначит менеджер';
  const [,box] = pieceOptions(12, undefined, null, hint, undefined, rub);
  assert.equal(box.amount,hint);
  assert.equal(box.addLabel,'В корзину · 12 шт.');
  assert.equal(box.calculation,'12 шт.');
  assert.equal(box.before,null);
});

test('Ручная цена · совпадение с прежней формой, включая незавершённый ввод', () => {
  const legacy = require('../../public/deskPrice');
  for (const value of [undefined,null,0,true,{},'','0','0,','0.01','12,48','14.4','0002',' 2','1e2','-9','2.123','123456789012.99','1000000000000']) {
    assert.equal(deskPrice(value),legacy(value));
  }
  assert.equal(deskPrice('1,25'),1.25);
  assert.equal(deskPrice(''),null);
});

test('Шаблоны заказа и доставки · ручные строки, удаление и повторная смена условий', () => {
  const old = require('../../public/deskNotes');
  const initial = {city:'Москва',street:'Лесная, 1',name:'Тест',payment:'Онлайн',date:'2027-02-01',points:0};
  for(const pickup of [true,false])for(const other of [true,false])for(const review of [true,false]){
    const next = {...initial,pickup,other,review,recipient:'Получатель',date:'2027-02-02',
      slot:'10–14',points:25,payment:'При получении',onReceipt:true,place:'Пункт выдачи'};
    assert.deepEqual(notes.templates(next),old.templates(next));
    for(const key of ['order','delivery']){
      const before = notes.templates(initial)[key];
      const after = notes.templates(next)[key];
      const value = notes.print(before).replace(before.place,'Оставить у двери').replace(before.payment+'\n','');
      const manual = new Set(), previous = new Set();
      const merged = notes.merge(before,after,value,manual);
      assert.equal(merged,old.merge(before,after,value,previous));
      assert.match(merged,/Оставить у двери/);
      assert.equal(notes.merge(after,before,merged,manual),old.merge(after,before,merged,previous));
    }
  }
});
