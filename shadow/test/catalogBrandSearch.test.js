'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const findBrands=require('../catalogBrandSearch.mts');

const options=(...labels)=>Object.freeze(labels.map((label,i)=>Object.freeze({label,value:'v'+i,count:10+i})));
const values=options('KLATZ!','BOWL WOW','Fresh Comfort','БАРС','Пчелодар','Fint','Блиц');

test('Поиск бренда узнаёт обе раскладки, транслитерацию и часть названия',()=>{
  for(const [i,terms] of [
    [0,['  KLATZ! ','лдфея','лдф','клатц','Клатз','клат','LATZ']],
    [1,['Bowl WOW','bowlwow','боул вау','боулвау','боул','ищцд цщц','wow']],
    [2,['фреш комфорт','fresh com','комф']],
    [3,[',fhc','бар']],
    [4,['gxtkjlfh','пчел']],
    [5,['финт','аште']]
  ])for(const term of terms)assert.equal(findBrands(values,term)[0],values[i],term);
  assert.deepEqual(findBrands(values,'щщщщщщщ'),[]);
  assert.deepEqual(findBrands([], 'KLATZ!'),[]);
});

test('Пропуск, вставка, замена и перестановка букв сохраняют оригинальный XML-ответ',()=>{
  for(const term of ['kltz','klaatz','klotz','klazt','klaat','лдфя','клтаз']){
    assert.equal(findBrands(values,term)[0],values[0],term);
  }
  assert.equal(findBrands(values,'bwl wow')[0],values[1]);
  assert.equal(findBrands(values,'брс')[0],values[3]);
  assert.equal(findBrands(values,'fnt')[0],values[5]);
});

test('Сначала буквальные совпадения. Поиск не подменяет имена, значения и актуальные счётчики',()=>{
  const available=options('KLATZ!','Мой Клатц','Клатц Плюс','Клатц');
  assert.equal(findBrands(available,'  '),available);
  assert.equal(findBrands(available),available);
  assert.deepEqual(findBrands(available,'клатц'),[available[3],available[2],available[1],available[0]]);
  const changed=options('Новый','KLATZ!');
  assert.deepEqual(findBrands(changed,'клАТц'),[changed[1]]);
  assert.deepEqual(findBrands(options('Новый'),'клАТц'),[]);
  assert.equal(require.cache[require.resolve('../../src/db')],undefined);
});

test('При коррекции опечаток и раскладки номер марки остаётся точным',()=>{
  const brands=options(...Array.from({length:12},(_,i)=>'Марка '+(i+1)));
  for(const term of ['Марка 11','марка11','марко 11','мрка 11','vfhrf 11','11']){
    assert.deepEqual(findBrands(brands,term),[brands[10]],term);
  }
  assert.deepEqual(findBrands(brands,'Марка 1'),[brands[0]]);
  assert.deepEqual(findBrands(brands,'Марка 19'),[]);
  assert.deepEqual(findBrands(brands,'Марка'),brands);
});
