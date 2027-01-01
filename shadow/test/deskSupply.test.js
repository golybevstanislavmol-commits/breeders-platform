'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Client}=require('pg');
const {createDesk}=require('../deskData');
const {build}=require('../catalog');
const {zero}=require('../../src/onec/identity');
const {moscowDay}=require('../../src/delivery/runs');
const {planRows}=require('../../public/deskLots');

test('Один контроллер на форме, расчёт совпадает с сервером для разных остатков и фасовок',()=>{
  const {browser}=require('../deskPlan');
  const body=require('../v2Checkout').assets.get('/deskLots.js').body;
  assert.ok(body.includes(browser));
  assert.equal(body.match(/window\.deskLots\s*=/g)?.length,1);
  assert.doesNotMatch(body,/module\.exports/);
  const preview=require('node:vm').runInNewContext(browser+'\nplanRows');
  const cart=new Map([[1,{p:{},qty:6,offerQty:7}],[2,{p:{},qty:1,seriesChoice:[{key:'a',packs:1}]}]]);
  for(const availableUnits of [0,2.5,20]){
    const stock=new Map([1,2].map(id=>[id,{group:'same',units:id===1?0.5:2,availableUnits,
      tracked:true,supply:true,series:[{key:'a',freeUnits:2},{key:'b',freeUnits:1}]}]));
    for(const reset of [null,cart.get(2)]){
      const actual=structuredClone(preview(cart,stock,reset));
      assert.deepEqual(actual,planRows(cart,stock,reset));
      if(!availableUnits)assert.equal(actual.get(1).shortage,7);
    }
  }
});

const store='Варшавка',warehouse=randomUUID(),product=randomUUID(),lot=randomUUID();
const row=(id,params={})=>({
  id,sku:String(id),price_cents:'43751',onec_ref:product,onec_pack:randomUUID(),onec_units:1,
  tracked:false,available:'0',stale:false,stock_fresh:true,store_stock:{},...params
});
const line=(id,qty=1)=>({id,sku:String(id),qty,price:437.51});
function fixture(t,rows){
  t.mock.method(Client.prototype,'connect',async()=>{});
  t.mock.method(Client.prototype,'end',async()=>{});
  t.mock.method(Client.prototype,'query',async(sql,params)=>{
    if(sql.startsWith('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')||sql==='ROLLBACK')return {};
    if(sql.startsWith('SELECT current_setting'))return {rows:[{ro:'on',isolation:'repeatable read'}]};
    if(sql.startsWith('SELECT u.id::int'))return {rows:[]};
    assert.match(sql,/^SELECT p\.id::int/);
    assert.match(sql,/price_cents/);
    assert.equal(params[1],warehouse);
    return {rows:structuredClone(rows.filter(p=>params[0].includes(p.id)))};
  });
  const desk=createDesk({SHADOW_SOURCE_URL:'postgres://reader:example@127.0.0.1/test',
    SHADOW_PICKUP_WAREHOUSES:JSON.stringify({[store]:warehouse})});
  return {
    read:async(ids,date='')=>(await desk.inventory({ids,store,date})).items,
    save:(items,date='',snapshot,priceEdit=false)=>desk.validate({items,orderWarehouse:store,date,snapshot,priceEdit})
  };
}

test('Под обеспечение при нуле, неполной упаковке и нехватке без серий. Количество приходит из снимка',async t=>{
  const f=fixture(t,[row(1),row(2,{available:'1',onec_units:2}),row(3,{available:'8',onec_units:3})]);
  for(const id of [1,2]){
    const [display]=await f.read([id]);
    assert.equal(display.stockOnly,true);
    assert.equal(display.store_stock[store],0);
    assert.equal(display.limit,0);
    assert.equal(display.stockUnknown,undefined);
    const {items}=await f.save([{...line(id,2),shortage:0}]);
    assert.deepEqual(items,[{id,sku:String(id),qty:2,shortage:2}]);
    assert.match((await f.save([{...line(id),seriesChoice:[{key:'1'.repeat(32),packs:1}]}])).error,/сериям/);
  }
  assert.equal((await f.save([line(3,5)])).items[0].shortage,3);
  assert.equal((await f.save([{...line(3),shortage:5}])).items[0].shortage,undefined);
});

test('Общий остаток двух фасовок, приоритет ручного выбора и срок годности на дату доставки',async t=>{
  const expiry=moscowDay(4);
  const tracked={tracked:true,available:8,lots:[{id:lot,label:'Серия М',free:8,expiry}]};
  const f=fixture(t,[row(1,{...tracked,onec_units:2}),row(2,{...tracked,onec_units:3})]);
  const [a,b]=await f.read([1,2]);
  const auto=line(1,2),manual={...line(2,2),seriesChoice:[{key:b.series[0].key,packs:2}]};
  const checked=await f.save([auto,manual]);
  assert.equal(checked.items[0].shortage,1);
  assert.equal(checked.items[1].seriesChoice[0].packs,2);
  assert.equal(checked.items[1].shortage,undefined);
  const preview=planRows(new Map([[1,{...auto,p:a}],[2,{...manual,p:b}]]),new Map([[1,a],[2,b]]));
  assert.equal(preview.get(1).shortage,1);
  assert.equal(preview.get(1).choice[0].packs,1);
  const expired=await f.save([auto],expiry);
  assert.equal(expired.items[0].shortage,2);
  assert.ok((await f.save([manual],expiry)).error);
  assert.ok(!JSON.stringify(preview.get(1).choice).includes(lot));
});

test('Фасовки без серий расходуют один запас. Неизвестность и устаревший ноль не означают обеспечение',async t=>{
  const f=fixture(t,[row(1,{available:8,onec_units:2}),row(2,{available:8,onec_units:3}),
    row(3,{available:null,tracked:null,stale:false}),
    row(4,{available:0,stale:true,stock_fresh:false}),
    row(5,{available:null,tracked:null,stale:null,store_stock:null}),
    row(6,{available:null,tracked:null,stale:null,store_stock:{}})]);
  const result=await f.save([line(1,2),line(2,2)]);
  assert.equal(result.items[0].shortage,undefined);
  assert.equal(result.items[1].shortage,1);
  for(const id of [3,4,5]){
    const [display]=await f.read([id]);
    assert.equal(display.stockUnknown,true);
    assert.equal(display.store_stock?.[store],undefined);
    assert.match((await f.save([line(id)])).error,/Нет свежих данных/);
    const pricing=await f.save([line(id)],'',undefined,true);
    assert.equal(pricing.items[0].stockUnknown,true);
    assert.equal(pricing.items[0].shortage,undefined);
    const manual={...line(id),seriesChoice:[{key:'1'.repeat(32),packs:1}]};
    assert.ok((await f.save([manual],'',undefined,true)).error);
  }
  assert.equal((await f.save([line(6)])).items[0].shortage,1);
});

test('Проверяем исходную цену в копейках по текущему каталогу, в том числе при ручной цене',async t=>{
  const f=fixture(t,[row(1),row(2,{unpriced:true,price_cents:'0'})]);
  assert.ok((await f.save([line(1)])).items);
  assert.match((await f.save([{...line(1),price:437.50,customPrice:'400'}])).error,/прайсе/);
  assert.match((await f.save([line(2)])).error,/прайсе/);
  assert.ok((await f.save([{...line(2),price:0,customPrice:'8017'}])).items);
});

test('Совпадение артикула и цены не скрывает замену привязки фасовки. Текущий снимок проходит',async t=>{
  const first=row(1,{onec_variant:null}),second=row(2,{price_cents:'0',unpriced:true});
  const f=fixture(t,[first,second]);
  const snapshot=build({expected:1,readOnly:true,source:'fixture',
    rows:[{...first,linked:true,cents:43751}],
    excluded:[{...second,linked:true,cents:0,active:false}]},'fixture',Date.now());
  const testOrder=()=>f.save([line(1),{...line(2),price:0,customPrice:'8017'}],'',snapshot);
  assert.equal((await testOrder()).items.length,2);
  // A change of one kopeck invalidates the supplier quote.
  first.price_cents='43752';
  assert.match((await testOrder()).error,/прайсе/);
  first.price_cents='43751';
  first.onec_variant=zero;
  assert.equal((await testOrder()).items.length,2);
  for(const pack of [first,second]){
    for(const field of ['onec_ref','onec_variant','onec_pack','onec_units']){
      const prior=pack[field];
      pack[field]=field==='onec_units'?2:randomUUID();
      const failure=await testOrder();
      assert.match(failure.error,/Фасовка изменилась/);
      assert.deepEqual(failure.productChange,{id:pack.id,price:null});
      assert.ok(!JSON.stringify(failure).includes(pack.onec_pack));
      pack[field]=prior;
    }
  }
  assert.equal((await testOrder()).items.length,2);
  snapshot.stale=true;
  assert.match((await testOrder()).error,/Обновите каталог/);
});

test('Автоподбор пересчитывает обеспечение при изменении количества без изменения самой строки',async t=>{
  const f=fixture(t,[row(1)]);
  const [item]=await f.read([1]);
  const orderLine={p:item,qty:3},cart=new Map([[1,orderLine]]),stock=new Map([[1,item]]);
  for(const qty of [3,2]){
    orderLine.qty=qty;
    const entry=planRows(cart,stock).get(1);
    assert.equal(entry.shortage,qty);
    assert.equal(entry.line,orderLine);
    assert.equal(entry.line.qty,qty);
    assert.deepEqual(entry.choice,[]);
  }
});

test('Ручное распределение сохраняет только доступные серии, остаток идёт под обеспечение',async t=>{
  const f=fixture(t,[row(1,{tracked:true,available:2,
    lots:[{id:lot,label:'Серия 1',free:2,expiry:moscowDay(4)}]})]);
  const [product]=await f.read([1]);
  const key=product.series[0].key;
  const selected={...line(1,5),seriesChoice:[{key,packs:2}]};
  const saved=await f.save([{...selected,manualRemainder:'3',shortage:999}]);
  assert.equal(saved.items[0].qty,5);
  assert.equal(saved.items[0].seriesChoice[0].packs,2);
  assert.equal(saved.items[0].shortage,3);
  assert.ok((await f.save([selected])).error);
  assert.ok((await f.save([{...selected,manualRemainder:'4'}])).error);
  assert.ok((await f.save([{...selected,seriesChoice:[{key,packs:4}],manualRemainder:'1'}])).error);
  assert.ok((await f.save([{...selected,manualRemainder:'3'}],moscowDay(5))).error);
});

test('Повторное отклонение устаревшего ручного подбора не закрепляет прежнюю раскладку',async t=>{
  const r=row(1,{tracked:true,available:2,lots:[{id:lot,label:'Серия А',free:2,expiry:moscowDay(5)}]});
  const f=fixture(t,[r]);
  const [before]=await f.read([1]);
  const manual={...line(1,5),seriesChoice:[{key:before.series[0].key,packs:2}],manualRemainder:'3'};
  assert.equal((await f.save([manual])).items[0].shortage,3);
  r.available=1;
  r.lots[0].free=1;
  assert.ok((await f.save([manual])).error);
  const [current]=await f.read([1]);
  const edit={p:current,...manual};
  const updated=planRows(new Map([[1,edit]]),new Map([[1,current]]),edit).get(1);
  assert.equal(updated.choice[0].packs,1);
  assert.equal(updated.shortage,4);
  assert.equal(edit.qty,5);
  assert.equal(edit.seriesChoice[0].packs,2);
});
