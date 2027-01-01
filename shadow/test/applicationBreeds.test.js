'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const breeds=require('../applicationBreeds.cts');

test('Породы для анкеты имеют уникальные названия, подходящие для сохранения через запятую',()=>{
  const labels=new Set();
  const key=value=>value.toLowerCase().replaceAll('ё','е').replace(/[ -]/g,'');
  for(const list of Object.values(breeds)){
    const lookup=new Map();
    for(const entry of list){
      const [name,...aliases]=[entry].flat();
      assert.match(name,/^[А-ЯЁ][А-ЯЁа-яё -]+$/u);
      assert.ok(name.length<=80&&!labels.has(key(name)),name);
      labels.add(key(name));
      for(const value of [name,...aliases]){
        assert.ok(value&&value===value.trim(),name);
        const previous=lookup.get(key(value));
        assert.ok(!previous||previous===name,`${value} → ${previous}, ${name}`);
        lookup.set(key(value),name);
      }
    }
  }
});

test('Подсказки в анкете разделены по видам и включают синонимы, метисов и беспородных питомцев',()=>{
  for(const [pet,examples] of Object.entries({
    cat:{'Мейн-кун':'Maine Coon','Сибирская':'SIB','Шотландская вислоухая':'скоттиш-фолд',
      'Метис кошки':'помесь кошек','Беспородная кошка':'без породы'},
    dog:{'Бигль':'Beagle','Вельш-корги-пемброк':'пемброк','Вельш-корги-кардиган':'кардиган',
      'Австралийская овчарка':'аусси','Русский чёрный терьер':'РЧТ','Метис собаки':'помесь собак',
      'Беспородная собака':'дворняга'}
  })){
    for(const [name,alias] of Object.entries(examples)){
      assert.ok(breeds[pet].some(entry=>Array.isArray(entry)&&entry[0]===name&&entry.includes(alias)),name);
    }
  }
});

test('Подбор учитывает питомца, псевдонимы и уже добавленные породы',()=>{
  const fields=require('../applicationChoices.cts');
  const all=Object.entries(breeds).flatMap(([type,rows])=>fields.index(rows,type));
  const names=(...args)=>fields.suggest(all,...args).map(row=>row.name);
  for(const {name} of all)assert.equal(fields.breeds(name),name);
  assert.equal(names('Maine coon','cat')[0],'Мейн-кун');
  assert.equal(names('МЕЙНКУН','dog').length,0);
  assert.equal(names('мейн кун','both',['Мейн-кун']).length,0);
  assert.equal(names('BEAGLE','both')[0],'Бигль');
  assert.ok(names('корги','dog').includes('Вельш-корги-пемброк'));
});

test('Все породы доступны по алфавиту, а результаты поиска по породам не обрезаются',()=>{
  const fields=require('../applicationChoices.cts');
  const all=Object.entries(breeds).flatMap(([type,rows])=>fields.index(rows,type));
  const names=rows=>rows.map(row=>row.name);
  for(const pet of ['cat','dog','both',undefined]){
    const expected=names(all.filter(row=>!pet||pet==='both'||row.type===pet)).sort((a,b)=>a.localeCompare(b,'ru'));
    assert.deepEqual(names(fields.suggest(all,'',pet)),expected);
  }
  const terriers=fields.suggest(all,'терьер','dog',['Йоркширский терьер']);
  assert.ok(terriers.length>8);
  assert.ok(!names(terriers).includes('Йоркширский терьер'));
  for(const item of all.filter(row=>row.type==='dog'&&row.name!=='Йоркширский терьер'&&row.keys.some(k=>k.includes('терьер'))))
    assert.ok(terriers.includes(item),item.name);
  assert.equal(fields.suggest(all,'пудель','dog')[0].name,'Пудель');
});
