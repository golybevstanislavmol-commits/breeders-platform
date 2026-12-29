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
    save:(items,date='',snapshot)=>desk.validate({items,orderWarehouse:store,date,snapshot})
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

test('Форма Shadow показывает количество под обеспечение и позволяет обновить недоступный снимок',async t=>{
  const f=fixture(t,[row(1)]);
  const source=require('node:fs').readFileSync(require.resolve('../../public/deskLots'),'utf8');
  let fetchStock,error,current=[];
  const window={},querySelector=()=>({dataset:{notice:'null'},querySelector});
  const box={replaceChildren(...nodes){current=nodes},append(...nodes){current.push(...nodes)}};
  require('node:vm').runInNewContext(source,{
    window,document:{getElementById:()=>box},AbortController,clearTimeout(){},setTimeout(fn){fetchStock=fn}
  });
  const item={id:1,sku:'1'},cart=new Map([[1,{p:item,qty:3}]]);
  const totals=()=>{error=lots.sync(store,'')};
  let data;
  const lots=window.deskLots({cart,stores:[[store,'Москва']],form:{isConnected:true,hasAttribute:()=>true,querySelector},
    dialog:{querySelector},node:(tag,css,label)=>({label}),button:(label,onclick)=>({label,onclick}),
    stockSeries:async()=>data,totals});
  totals();
  await fetchStock();
  assert.match(error,/Обновите остатки/);
  assert.doesNotMatch(current.map(n=>n.label).join(' '),/Под обеспечение/);
  data={items:await f.read([1])};
  current.find(n=>n.label==='Обновить остатки').onclick();
  await fetchStock();
  assert.equal(error,'');
  assert.equal(box.hidden,false);
  assert.equal(current[0].label,'Под обеспечение · 3 шт.');
  cart.get(1).qty=2;
  totals();
  assert.equal(current[0].label,'Под обеспечение · 2 шт.');
});
