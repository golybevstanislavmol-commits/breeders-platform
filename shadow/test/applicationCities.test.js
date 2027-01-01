'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const cities=require('../applicationCities.cts');

test('Подсказки в анкете содержат крупные и малые города за пределами городов складов',()=>{
  assert.ok(cities.length>1100);
  for(const city of ['Москва','Санкт-Петербург','Краснодар','Казань','Йошкар-Ола','Владивосток',
    'Ростов Великий','Мышкин','Колтуши','Орёл','Зеленоград','Петергоф','Певек']){
    assert.ok(cities.includes(city),city);
  }
});

test('Названия помещаются в поле города и остаются различимыми при поиске без «ё»',()=>{
  const labels=new Set();
  const groups=new Map();
  for(const city of cities){
    assert.match(city,/^[А-ЯЁ][а-яёА-ЯЁ -]+(?:, [А-ЯЁ][а-яёА-ЯЁ -]+)?$/u);
    assert.ok(city.length<=80&&city===city.trim(),city);
    const label=city.toLowerCase().replaceAll('ё','е');
    assert.ok(!labels.has(label),city);
    labels.add(label);
    const name=label.split(',')[0];
    groups.set(name,(groups.get(name)||0)+1);
  }
  for(const [name,count] of groups){
    if(count>1)assert.ok(!labels.has(name),name);
  }
  assert.deepEqual(cities.filter(city=>city.startsWith('Советск,')),[
    'Советск, Калининградская область','Советск, Кировская область','Советск, Тульская область'
  ]);
});

test('Поиск города без ё и дефисов, с приоритетом точного совпадения',()=>{
  const fields=require('../applicationChoices.cts'),index=fields.index(cities);
  assert.deepEqual(fields.suggest(index,''),index.slice(0,8));
  for(const city of cities)assert.equal(fields.shortText(city),city);
  for(const [query,expected] of [['орел','Орёл'],['Санкт Пет','Санкт-Петербург'],['Москва','Москва']]){
    assert.equal(fields.suggest(index,query)[0].name,expected);
  }
  assert.equal(fields.suggest(index,'Советск,').length,3);
});
