'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {inspectSales}=require('../sales.cts');

const id='a0000000-0000-0000-0000-000000000001';
const currency='b0000000-0000-0000-0000-000000000002';
const other='a0000000-0000-0000-0000-000000000003';
const type='StandardODATA.Document_ЗаказКлиента';
const order={ref:id,posted:true,deleted:false,currency,taxIncluded:true};
const sale=(n=1)=>({
  Ref_Key:'c0000000-0000-0000-0000-'+String(n).padStart(12,'0'),
  Posted:true,DeletionMark:false,Date:'2026-02-01T11:12:13',Number:'00УТ-000'+n,
  ЗаказКлиента:id,ЗаказКлиента_Type:type,Валюта_Key:currency,ЦенаВключаетНДС:true,
  СуммаДокумента:'12.200',Комментарий:'private',Товары:[
    {LineNumber:'1',ЗаказКлиента:id.toUpperCase(),ЗаказКлиента_Type:type,
      Сумма:'12.20',СуммаНДС:2.2,СуммаСНДС:12.2,Адрес:'private'}
  ]
});
const result=(doc,lines=1,mixed=false)=>({number:doc.Number,date:doc.Date,amountCents:1220,lines,mixed});
const run=(rows,patch)=>inspectSales(async()=>rows,{...order,...patch});
const empty=state=>({state,totalCents:null,documents:[]});

test('Один GET по заголовку заказа. В общей реализации учитываются только строки этого заказа',async()=>{
  const a=sale(),b=sale(2),calls=[];
  a.Товары.push({LineNumber:2,ЗаказКлиента:other,ЗаказКлиента_Type:type,Сумма:'900.01'});
  a.СуммаДокумента=912.21;
  b.Товары=[{LineNumber:2,ЗаказКлиента:id,Сумма:'12.1900'},{LineNumber:1,ЗаказКлиента:id,Сумма:0.01}];
  const r=await inspectSales(async(...args)=>{calls.push(args);return [a,b];},{...order,ref:id.toUpperCase()});
  assert.deepEqual(r,{state:'verified',totalCents:2440,documents:[result(a,1,true),result(b,2)]});
  assert.doesNotMatch(JSON.stringify(r),/00000000-|private|90001|91221|Адрес/);
  assert.equal(calls.length,1);
  const [entity,fields,filter,limit]=calls[0];
  assert.equal(entity,'Document_РеализацияТоваровУслуг');
  assert.equal(filter,"Posted eq true and DeletionMark eq false and (ЗаказКлиента eq cast(guid'"+id+"', 'Document_ЗаказКлиента'))");
  assert.equal(limit,12);
  assert.deepEqual(fields.split(',').sort(),Object.keys(a).filter(k=>k!=='Комментарий').sort());
});

test('Невалидные реквизиты заказа и подстановка в фильтр не приводят к чтению',async()=>{
  let calls=0;
  for(const patch of [{ref:id+'\n'},{ref:id+"' or true"},{ref:'00000000-0000-0000-0000-000000000000'},
    {ref:[id]},{posted:false},{deleted:true},{currency:null},{taxIncluded:null}]){
    const r=await inspectSales(async()=>{calls++;return [];},{...order,...patch});
    assert.deepEqual(r,empty('incomplete'));
  }
  assert.equal(calls,0);
});

test('Нет совпадений по заголовку, оборванная выдача и повторы не означают нулевую реализацию',async()=>{
  assert.deepEqual(await run([]),empty('none'));
  const batch=Array.from({length:13},(_,i)=>sale(i+1));
  assert.equal((await run(batch.slice(0,12))).totalCents,12*1220);
  for(const rows of [null,{},[null],batch,[sale(),sale()],[sale(),{...sale(2),Ref_Key:null}]]){
    assert.deepEqual(await run(rows),empty('incomplete'));
  }
});

test('Чужой документ, чужие строки, подменённые номер или дата и неполные строки не выводятся',async()=>{
  const a=sale(),b=sale(2),line=b.Товары[0];
  for(const patch of [{ЗаказКлиента:other},{ЗаказКлиента_Type:'StandardODATA.Другой'},
    {Posted:false},{DeletionMark:true},{Number:'<a>1'},{Number:'номер 123'},{Date:'2026-02-31T10:00:00'},
    {Date:'2026-01-02T10:00:00 private'},{СуммаДокумента:12.21},{Товары:[]},{Товары:[null]},
    {'Товары@odata.nextLink':'https://private'},{'Товары@odata.nextLinkUrl':'private'},{'Товары@odata.count':2},
    {Товары:[line,line],СуммаДокумента:24.4},
    ...[{ЗаказКлиента:other},{ЗаказКлиента:null},{ЗаказКлиента_Type:'StandardODATA.Другой'},
      {LineNumber:2},{Сумма:'12.201'},{СуммаНДС:-1},{СуммаСНДС:12.19},{СуммаНДС:'12.21'}]
      .map(x=>({Товары:[{...line,...x}]}))]){
    assert.deepEqual(await run([a,{...b,...patch}]),{state:'incomplete',totalCents:null,documents:[result(a)]});
  }
});

test('Валюта и НДС проверяются отдельно. При цене без НДС налог учитывается ровно один раз',async()=>{
  const a=sale();
  for(const patch of [{currency:other},{taxIncluded:false}]){
    assert.deepEqual(await run([a],patch),empty('different-terms'));
  }
  for(const patch of [{Валюта_Key:null},{ЦенаВключаетНДС:undefined}]){
    assert.deepEqual(await run([{...a,...patch}]),empty('incomplete'));
  }
  a.ЦенаВключаетНДС=false;
  a.Товары[0].Сумма=10;
  assert.deepEqual(await run([a],{taxIncluded:false}),{state:'verified',totalCents:1220,documents:[result(a)]});
  delete a.Товары[0].СуммаНДС;
  assert.deepEqual(await run([a],{taxIncluded:false}),empty('incomplete'));
});

test('Сетевые сбои скрывают детали, пауза 1С передаётся общему обработчику без повторного чтения',async()=>{
  let calls=0;
  const fail=message=>inspectSales(async()=>{calls++;throw Error(message);},order);
  assert.deepEqual(await fail('private'),empty('unavailable'));
  await assert.rejects(fail('onec_pause'),/^Error: onec_pause$/);
  assert.equal(calls,2);
});
