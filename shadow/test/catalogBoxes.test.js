'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {size}=require('../catalogBoxes.mts');
const rows=require('../catalogBoxData.cts');
const {create}=require('../catalogXml.cts');

const single={external_id:'6541',sku:'231251',brand:'KLATZ!',pack:'75 г',linked:true,onec_units:1};

test('Размер группы соответствует конкретной фасовке во всех 178 предложениях XML',()=>{
  assert.equal(rows.length,178);
  const entries=rows.map(([external_id,sku,brand,grams])=>({
    external_id,sku,brand,pack:grams+' г',linked:true,onec_units:1
  }));
  const items=create().enrich({rows:entries}).rows;
  for(const [i,p] of items.entries()){
    const [id,sku,,,units,group]=rows[i];
    assert.ok(p.xmlCatalog?.vendor,sku);
    assert.equal(size(p),units,id);
    assert.equal(size({...p,external_id:group}),null,sku);
    assert.equal(size({...p,onec_units:units}),null,sku);
  }
});

test('Нельзя умножить комплект, чужую фасовку, неподтверждённую или отключённую позицию',()=>{
  assert.equal(size(single),28);
  assert.equal(size({...single,active:true,in_stock:false}),28);
  assert.equal(size(null),null);
  for(const change of [
    {sku:'231268'},{brand:'Fint'},{xmlCatalog:null},{xmlCatalog:{vendor:'Fint'}},
    {external_id:null,id:6541},{external_id:'06541'},{external_id:'6541 '},{external_id:'120174'},
    {linked:false},{linked:undefined},{active:false},{onec_units:0},{onec_units:undefined},{onec_units:2},
    {pack:'85 г'},{pack:'75 мл'},{pack:'75 г х 28 шт'},{pack:'28 × 75 г'},{pack:'75 г + 1 шт'},{pack:null}
  ])assert.equal(size({...single,...change}),null,JSON.stringify(change));
});

test('Один артикул у коробки и у штуки. Совпадения бренда и массы недостаточно',()=>{
  const twins=['3195','3198','3275','4242','4245','4251','4254'];
  for(const id of twins){
    const [,sku,brand,grams,units]=rows.find(r=>r[0]===id);
    const row={...single,external_id:id,sku,brand,pack:grams+' г'};
    assert.equal(size(row),units);
    assert.equal(size({...row,external_id:String(Number(id)-1)}),null);
  }
});

test('Регистр и пробелы в бренде и артикуле, килограммы с запятой и числовой ID',()=>{
  const fint={...single,external_id:5802,sku:' 230018 ',brand:' FINT ',pack:'0,1 кг',onec_units:'1'};
  assert.equal(size(fint),15);
  assert.equal(size({...single,external_id:'3275',sku:'6-100-01-BEEF',brand:'petextra',pack:'100 г'}),16);
});
