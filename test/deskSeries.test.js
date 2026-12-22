const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const desk=require('../src/deskSeries');
const {snapshot}=require('../src/onec/lineStatus');
const {snapshot:stockSnapshot}=require('../src/onec/stockSnapshot');
const {zero}=require('../src/onec/identity');
const {forItem}=require('../src/orderLineView');
const {orderAvailability}=require('../src/deskData');

const warehouse=id(),other=id(),a=id(),b=id(),expired=id();
const product=n=>({id:n,sku:'A'+n,onec_ref:id(),onec_pack:id(),onec_variant:null,onec_units:2,
  store_stock:{Варшавка:5,СПБ:3}});
const p=product(1),plain=product(2),missing=product(3);
const row=(product,lot,count)=>({Склад_Key:warehouse,Номенклатура_Key:product.onec_ref,
  Характеристика_Key:zero,Назначение_Key:zero,Серия_Key:lot,ВНаличииBalance:count,КОтгрузкеBalance:0});
const metadata=[
  {id:a,label:'A<1>',expiry:'2090-05-04'},
  {id:b,label:'[М] до 15.06.91 ООО "БИОТЕХ"',expiry:'2091-06-15'},
  {id:expired,label:'X',expiry:'2020-01-01'}
];
const args={ids:'1,2,3',store:'Варшавка',date:'2090-01-01'};

test('Пустой снимок и потеря одного пакета из шести блокируют обновление склада',()=>{
  const stores=new Map([[warehouse,'Варшавка']]);
  const products=Array.from({length:144},(_,i)=>product(i+1));
  assert.throws(()=>stockSnapshot([{...p,store_stock:null}],stores,[[],[],[]]),/empty warehouse/);
  const physical=products.slice(24).map(x=>row(x,zero,10));
  const supply=physical.map(r=>({...r,ЗаблокированоВНаличииBalance:0,РезервироватьНаСкладеBalance:0,ПоступитBalance:0}));
  assert.throws(()=>stockSnapshot(products,stores,[physical,[],supply]),/пропало 24 из 24/);
});

test('Снимок серий учитывает отгрузки, сборку и резерв отдельно для каждого склада и характеристики',()=>{
  const physical=[row(p,b,30),row(p,expired,8),row(p,a,9),row(plain,zero,9),
    {...row(p,a,999),Характеристика_Key:id()},{...row(p,a,11),Склад_Key:other}];
  physical[2].КОтгрузкеBalance=2;
  const shipping=[{...row(p,a,0),КОтгрузкеBalance:3,ВРезервеBalance:1}];
  const supply=(product,n,r=0)=>({...row(product,zero,n),РезервироватьНаСкладеBalance:r,
    ЗаблокированоВНаличииBalance:0,ПоступитBalance:0});
  const stores=new Map([[warehouse,'Варшавка'],[other,'СПБ']]);
  const requirements=[supply(p,44,1),supply(plain,9),{...supply(p,11),Склад_Key:other}];
  const data=stockSnapshot([p,plain],stores,[physical,shipping,requirements]);
  assert.equal(data.stock[0].tracked,true);
  assert.deepEqual(data.stock[0].lots,{[a]:5,[b]:30,[expired]:8});
  assert.deepEqual(data.stock[1].lots,{[a]:11});
  assert.equal(data.stock[2].tracked,false);
  assert.equal(data.stock[3].observed,false);
  assert.deepEqual(p.next,{Варшавка:21,СПБ:5});
  assert.equal(stockSnapshot([p,plain],stores,[[...physical,row(p,zero,0)],shipping,requirements]).stock[0].tracked,null);
});

test('Подбор учитывает срок, фасовку и общий остаток. Товар без серий не мешает соседям',async()=>{
  const lots=[{...metadata[2],free:8},{...metadata[0],free:5},{...metadata[1],free:30}];
  const db={query:async(sql,params)=>({rows:[
    {...p,tracked:params[1]===warehouse,lots},{...plain,tracked:false},{...missing,tracked:null}
  ]})};
  const search=patch=>desk.search(db,{...args,...patch},name=>name==='СПБ'?other:warehouse);
  const {items}=await search();
  const visible=item=>item.series.map(({label,packs})=>({label,packs}));
  assert.equal(items[0].limit,5);
  assert.deepEqual(visible(items[0]),[{label:'Серия A<1> до 04.05.90',packs:2},{label:'Серия [М] до 15.06.91',packs:5}]);
  assert.deepEqual(items[1],{id:2,sku:'A2',series:[]});
  assert.equal(items[2].unknown,true);
  assert.ok(!JSON.stringify(items).includes(a));
  const next=await search({date:'2090-05-04'});
  assert.deepEqual(visible(next.items[0]),[{label:'Серия [М] до 15.06.91',packs:5}]);
  assert.ok((await search({date:'2091-06-15'})).items[0].noneAvailable);
  assert.deepEqual((await search({store:'СПБ'})).items[0].series,[]);
});

test('Невалидные параметры не вызывают чтение. Нет остатка, нет привязки и нет снимка различаются',async()=>{
  const db={query:async()=>assert.fail()};
  for(const patch of [{ids:'0'},{ids:'2,'.repeat(25)+'1'},{ids:'2147483648'},{date:'2028-02-30'},{store:'unknown'}])
    assert.equal(await desk.search(db,{...args,...patch},()=>warehouse),null);
  assert.deepEqual(await desk.search(db,args,()=>null),{unavailable:true});
  const search=props=>desk.search({query:async()=>({rows:[{...p,...props}]})},args,()=>warehouse);
  assert.deepEqual(await search({store_stock:null}),{items:[]});
  assert.ok((await search({})).items[0].unknown);
  assert.ok((await search({stale:true})).stale);
});

test('Карточка показывает только назначенные партии. Пустые и отменённые строки без подписей, новая сверка важнее документа',async()=>{
  const line=lot=>({...row(p,lot,0),Упаковка_Key:p.onec_pack,Количество:2,КоличествоУпаковок:1,ВариантОбеспечения:'Отгрузить'});
  const lines=[line(a),line(b),line(a)],items=[{product_id:p.id,qty:3,sku:p.sku}];
  async function render(states,labels=metadata){
    const db={query:async sql=>({rows:sql.includes('FROM onec_series')?labels:[p]})};
    const order={items,exchange:'synced',line_statuses:states,assigned_lines:lines};
    const product=(await orderAvailability(db,order)).get(p.id);
    assert.ok(!JSON.stringify(product).includes(a));
    return String(forItem(order,items[0],product));
  }
  const states=snapshot(lines);
  const page=await render(states);
  assert.match(page,/Отгрузить · 3 уп.*Серия A&lt;1&gt; до 04.05.2090 · 2 уп.*Серия \[М\] до 15.06.91 ООО .*БИОТЕХ.* · 1 уп/s);
  const empty=snapshot([line(zero),line(null),line(undefined)]);
  assert.doesNotMatch(await render(empty),/ds-series/);
  assert.equal(await render({byLine:empty.byLine}),page);
  assert.doesNotMatch(await render(snapshot(lines.map(t=>({...t,Отменено:true})))),/ds-series/);
  assert.match(await render(states,[]),/Отгрузить · 3 уп.*временно недоступны/s);
});

test('Ручной выбор сохраняет серии из снимка, различает замену при неизменной цене и сброс',async()=>{
  const audit=require('../src/orderAudit');
  const c=id();
  const lots=[{...metadata[0],free:4},{...metadata[1],free:8},
    {id:c,label:'С',expiry:'2092-02-02',free:4}];
  const db={query:async()=>({rows:[{...p,tracked:true,lots,available:16}]})};
  const item={product_id:p.id,sku:p.sku,qty:4,price:100,name:'Корм'};
  const details={orderWarehouse:args.store,date:args.date};
  const [first,second,third]=(await desk.search(db,args,()=>warehouse)).items[0].series;
  const rows=[{...third,packs:1},{...first,packs:1,label:'Подмена',id:c},{...second,packs:2}];
  const save=(i,seriesChoice)=>desk.apply(db,[i],JSON.stringify([{seriesChoice}]),details,null,()=>warehouse);
  await save(item,rows);
  assert.deepEqual(item.seriesChoice.map(l=>[l.id,l.packs]),[[a,1],[b,2],[c,1]]);
  assert.equal(item.seriesChoice[0].label,'Серия A<1> до 04.05.2090');
  assert.ok(!JSON.stringify(desk.forEditor(item.seriesChoice)).includes(a));
  await assert.rejects(save({...item},undefined),/заново/);
  const after={...item};
  await save(after,[{...second,packs:4}]);
  const changes=audit.diff({items:[item],total:400},{items:[after],total:400});
  assert.equal(changes.length,1);
  assert.match(changes[0].from,/A<1>.*1 уп.*2 уп.*1 уп/);
  assert.match(changes[0].to,/4 уп/);
  await save(after,null);
  assert.ok(!Object.hasOwn(after,'seriesChoice'));
  assert.equal(audit.seriesChanges(item,after)[0].to,'Автоматически');
});

test('Заказ не примет чужую, просроченную, повторную серию или неподтверждённое количество',async()=>{
  const details={orderWarehouse:args.store,date:args.date};
  const lots=[{...metadata[0],free:4},{...metadata[1],free:8}];
  const db={query:async()=>({rows:[{...p,tracked:true,lots}]})};
  const [first,second]=(await desk.search(db,args,()=>warehouse)).items[0].series;
  const apply=(choice,extra={},params={})=>desk.apply(
    {query:async()=>({rows:[{...p,tracked:true,lots,...extra}]})},
    [{product_id:1,sku:p.sku,name:'Корм',qty:3}],JSON.stringify([{seriesChoice:choice}]),
    {...details,...params},null,()=>warehouse);
  const valid=[{key:second.key,packs:3}];
  for(const choice of [[],false,[{key:a,packs:3}],[{...first,packs:1.5},{...second,packs:1.5}],
    [{...first,packs:2},{...first,packs:1}],[{...second,packs:1}],
    [{key:'a'.repeat(32),packs:3}],[{...first,packs:3}]])
    await assert.rejects(apply(choice),{status:409});
  for(const patch of [{sku:'B'},{tracked:false},{stale:true},{lots:[]},{lots:[lots[0]]}])
    await assert.rejects(apply(valid,patch),{status:409});
  await assert.rejects(apply(valid,{}, {date:'2091-06-15'}),/недоступна/);
  await assert.rejects(apply(valid,{}, {orderWarehouse:null}),/склад/);
});

test('Общий остаток двух фасовок учитывается в единицах хранения до округления',async()=>{
  const details={orderWarehouse:args.store};
  const lots=[{...metadata[0],free:7},{...metadata[1],free:7}];
  const available=7;
  const db={query:async()=>({rows:[{...p,tracked:true,lots,available},
    {...p,id:4,sku:'B',onec_units:1,tracked:true,lots,available}]})};
  const [one,two]=(await desk.search(db,args,()=>warehouse)).items;
  assert.equal(one.group,two.group);
  const save=(qty,lot)=>desk.apply(db,[{product_id:4,sku:'B',qty},{product_id:1,sku:p.sku,qty:3}],
    JSON.stringify([{seriesChoice:[{key:one.series[0].key,packs:qty}]},
      {seriesChoice:[{key:one.series[lot].key,packs:3}]}]),details,null,()=>warehouse);
  await save(1,0);
  await assert.rejects(save(2,1),/общий остаток/);
  await assert.rejects(save(2,0),/общий остаток/);
  lots[0].free=6;
  await assert.rejects(save(1,0),/доступно 2/);
});

test('Замена учитывает свежий отказ 1С, дату и склад, затем переходит на новый фоновый снимок',async()=>{
  const at=new Date(),old=new Date(+at-60000),newer=new Date(+at+1000);
  const alert={item:p.onec_ref,variant:zero,warehouse,store:args.store,units:2,productId:1,
    sku:p.sku,at:at.toISOString(),date:args.date,available:12,qty:4,edit:true,
    choice:[{id:a,packs:4,label:'Исходная серия'}],message:'Свободно 1 из 4 уп.',
    lots:[{id:a,expiry:metadata[0].expiry,free:3},{id:b,expiry:metadata[1].expiry,free:10}]};
  const order={status:'new',exchange:'synced',series_alert:alert,series_enabled:true,warehouse_state:'clear',
    details:{orderWarehouse:args.store,date:args.date},remote_ref:id()};
  const stock={...p,tracked:true,available:8,own:{[a]:2},lots:[{...metadata[0],free:8}],checked_at:old};
  const db={query:async sql=>({rows:sql.includes('FROM products')?[{...stock}]:metadata})};
  const get=async (store=args.store,date=args.date)=>(
    await desk.search(db,{ids:'1',store,date},s=>s==='СПБ'?other:warehouse,order)).items[0];
  const live=await get();
  assert.deepEqual(live.series.map(l=>l.packs),[1,5]);
  assert.equal(live.limit,6);
  assert.equal((await get('СПБ')).series.length,1);
  assert.equal((await get(args.store,'2090-06-01')).series.length,1);
  const options=await desk.alternatives(db,order,()=>warehouse);
  assert.deepEqual(options.series.map(l=>l.packs),[1,5]);
  assert.ok(!JSON.stringify([live,options,desk.notice(alert)]).includes(a));
  const items=[{product_id:1,sku:p.sku,qty:4,name:'Корм'}];
  const save=choice=>desk.apply(db,items,JSON.stringify([{seriesChoice:choice}]),order.details,order,()=>warehouse);
  await assert.rejects(save(desk.notice(alert).choice),e=>e.status===409&&
    e.seriesNotice.productId===1&&e.seriesNotice.qty===4&&/доступно 1/.test(e.seriesNotice.message));
  await save(live.series.map(({key},i)=>({key,packs:i?3:1})));
  assert.deepEqual(items[0].seriesChoice.map(l=>[l.id,l.packs]),[[a,1],[b,3]]);
  alert.lots=[];
  assert.equal((await get()).noneAvailable,true);
  alert.lots=null;
  alert.available=4;
  assert.equal((await get()).limit,2);
  stock.checked_at=newer;
  assert.deepEqual((await get()).series.map(l=>l.packs),[5]);
  stock.stale=true;
  assert.equal(await desk.alternatives(db,order,()=>warehouse),undefined);
  order.warehouse_state='locked';
  assert.equal((await get()).disabled,true);
});
