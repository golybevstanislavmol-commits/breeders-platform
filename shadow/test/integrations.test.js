'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const checks=require('../replay/integrations.cts');
const {delivery,stock}=require('../replay/fieldReads.cts');
const guid=n=>'12345678-0000-4000-9000-'+String(n).padStart(12,'0');
const zero='00000000-0000-0000-0000-000000000000';
const ref=guid(9),version='test',address='Private, 86';
const row={id:'32717',version,ref};
const doc={Ref_Key:ref,DataVersion:version,Posted:true,DeletionMark:false,Партнер_Key:guid(2),ТочкаДоставки_Key:guid(3),
 Склад_Key:guid(4),ЗонаДоставки_Key:guid(5),АдресДоставки:address,
 ДополнительнаяИнформацияПоДоставке:'К получению: 36 222 ₽\nДля курьера: Private\nК получению: 9 ₽'};
const place={Owner:guid(2),Owner_Type:'StandardODATA.Catalog_Партнеры',Ref_Key:guid(3),ЗонаДоставки_Key:guid(5),
  Адрес:address,НеИспользуется:false,DeletionMark:false};
const fixture=async(entity,fields,filter,limit)=>{
 assert.equal(limit,1);
 if(entity==='Document_ЗаказКлиента'){assert.ok(filter.includes(ref));return [doc]}
 assert.equal(entity,'Catalog_ТочкиДоставки');assert.ok(filter.includes(guid(3)));return [place];
};
test('Из адресов и текста передаются только проверенные признаки. Чужая, устаревшая или неоднозначная точка исключается.',async()=>{
 const [r]=await delivery(fixture,[row]);assert.equal(r.bound,true);assert.equal(r.printed,3622200);
 assert.doesNotMatch(JSON.stringify(r),/Private|12345678/);
 for(const change of [{НеИспользуется:true},{Owner:guid(10)},{ЗонаДоставки_Key:guid(8)},{Адрес:'other'}]){
  const result=await delivery(async entity=>entity.startsWith('Document')?[doc]:[{...place,...change}],[row]);
  assert.equal(result[0].bound,false);
 }
 assert.equal((await delivery(fixture,[{...row,version:'new'}]))[0].stale,true);
 await assert.rejects(delivery(async()=>[doc,doc],[row]));
 await assert.rejects(delivery(fixture,[{...row,ref:"' or 1"}]));
});
test('Заказ, счёт, просроченный платёж, сообщение и курьер проверены отдельно. Агрегат не раскрывает карточку.',async()=>{
 const r=checks.begin(),input={control:{at:Date.now()},fields:{mini:new Map([[row.id,{linked:true,eligible:false}]]),inventory:[],products:new Map()}};
 const record={id:row.id,order:{user_id:51,total:32701,status:'confirmed',details:{method:'courier',delivery_price:0,payment:'online'}},
  related:{ut:{ref,version},payments:[{bank_id:guid(4),bank_state:'refunded',total_kopecks:3270100,credit_kopecks:0,
   amount_kopecks:3270100,refunded_kopecks:3270100,expires_at:'2025-12-10T00:00:00Z',paid_at:'2025-12-12T00:00:00Z'}]},
  ut:{ref,version,totalCents:3270100,posted:true,invoices:[{posted:true,totalCents:3622200}]}};
 checks.observe(r,record,input);
 const result=checks.end(r,input);
 const [job]=checks.schedule(result,{delivery:args=>delivery(fixture,args)},new Map(),()=>12345);
 await job();
 const publicView=checks.aggregate(result);
 const c=publicView.cards;
 assert.equal(Object.keys(c).length,9);
 assert.equal(c.C14.linked,1);assert.ok(!c.C14.eligible);
 assert.equal(c.E01.invoiceIssues,1);assert.equal(c.E04.afterClosure,1);assert.equal(c.E05.blocked,1);
 assert.equal(c.E06.different,1);assert.equal(c.E06.review,1);assert.equal(c.E07.refunded,1);assert.equal(c.E08.confirmed,1);
 assert.doesNotMatch(JSON.stringify(publicView),/Private|32717|12345678|3622200|3270100|alerts|ids/);
 const failed=checks.end(r,input);
 await assert.rejects(checks.schedule(failed,{delivery:async()=>{throw Error('secret')}},new Map(),Date.now)[0]());
 assert.equal(failed.errors,1);assert.equal(failed.cards.E08.readError,1);
});
test('Три остатка · свободное количество, расхождение и отсутствие строки различаются',async()=>{
 const item=guid(1),warehouse=guid(4);
 const common={Номенклатура_Key:item,Характеристика_Key:zero,Назначение_Key:zero,Склад_Key:warehouse};
 const rows=[{...common,ВНаличииBalance:8,КОтгрузкеBalance:2},{...common,КОтгрузкеBalance:2,ВРезервеBalance:1},
  {...common,Склад:warehouse,ВНаличииBalance:6,РезервироватьНаСкладеBalance:1,ЗаблокированоВНаличииBalance:0,ПоступитBalance:0}];
 const inventory=[{item,variant:zero,warehouse,available:'5'},{item,variant:zero,warehouse:guid(22),available:'0'}];
 async function read(){
   let i=0;
   const data=await stock(async(name,fields,filter)=>{
     assert.match(name,/^AccumulationRegister_.*\/Balance$/);assert.ok(filter.includes(item));return [rows[i++]];
   },inventory);
   assert.equal(i,3);return data;
 }
 assert.deepEqual(await read(),{registers:3,products:1,pairs:2,matched:1,different:0,unknown:1});
 inventory[0].available='4';assert.equal((await read()).different,1);
 rows[2].ВНаличииBalance=16;assert.equal((await read()).unknown,2);
 delete rows[0].КОтгрузкеBalance;await assert.rejects(read());
});

test('Указание курьеру проверяется по типу оплаты. Право входа не определяется наличием заказа.',async()=>{
 const r=checks.begin();
 const profiles={directory:99,subscriptions:20,bindings:3,permitted:1};
 const out=checks.end(r,{fields:{profiles}});
 const args=[['online',15000,0],['qr_cash',0,9000],['cash',5000,4000],['invoice',1000,2000],['card',null,1200]];
 out.jobs=[{type:'delivery',args:args.map(([method,expected],i)=>({id:String(i),method,expected,total:15000}))}];
 const [run]=checks.schedule(out,{delivery:async()=>args.map((x,i)=>({id:String(i),point:true,bound:true,printed:x[2]}))},new Map(),Date.now);
 await run();
 const {C14,E06}=checks.aggregate(out).cards;
 assert.equal(C14.directory,99);assert.equal(C14.permitted,1);
 assert.equal(E06.different,3);assert.equal(E06.nonCash,1);assert.equal(E06.settled,1);
 assert.equal(E06.changedBalance,1);assert.equal(E06.unverified,1);
});

test('Доставки сверяются порциями, кэш сохраняет каждую версию. В сводке нет сумм и номеров заказов.',async()=>{
 const r=checks.begin(),cache=new Map();
 r.queue=Array.from({length:38},(_,i)=>({ref:guid(i+1),version:'a',id:String(i+42711),method:'cash',total:250000,site:255151,bill:255151}));
 let calls=0;
 const reader={delivery:async a=>{calls++;assert.ok(a.length<=16);return a.map(x=>({id:x.id,printed:255151,point:true,bound:true}))}};
 for(let i=0;i<2;i++){
   const rep=checks.end(r,{});
   for(const job of checks.schedule(rep,reader,cache,Date.now))await job();
   assert.equal(calls,3);
   const agg=checks.aggregate(rep);
   assert.equal(rep.diffs.length,38);
   assert.equal(agg.cards.E06.matchesBill,38);
   assert.equal(agg.cards.E06.matchesSite,38);
   assert.equal(agg.cards.E08.checked,38);
   assert.doesNotMatch(JSON.stringify(agg),/42711|255151/);
   r.cards=checks.begin().cards;
 }
});

test('Отмена не становится долгом. Инструкция курьеру о сборе после отмены видна отдельно',async()=>{
 const review=checks.begin(),input={};
 const record={id:row.id,order:{status:'cancelled',total:2016,details:{method:'courier',delivery_price:0,payment:'qr_cash'}},
  related:{ut:{ref,version}},ut:{ref,version,totalCents:0,posted:true,items:[{cancelled:true}],invoices:[{posted:true,totalCents:201600}]}};
 checks.observe(review,record,input);
 const report=checks.end(review,input);
 const delivery=async()=>[{id:row.id,point:true,bound:true,printed:201600}];
 for(const job of checks.schedule(report,{delivery},new Map(),Date.now))await job();
 const {E01,E06}=checks.aggregate(report).cards;
 assert.equal(E01.review,0);
 assert.equal(E01.cancelledIssues,1);
 assert.equal(E06.cancelledInstruction,1);
 assert.equal(E06.review,1);
 assert.deepEqual(report.diffs,[{id:row.id,cancelled:true,site:201600,total:0,bill:201600,printed:201600}]);
});

test('Остатки E12 используют опубликованный снимок подбора. Изменения количества и пропуски учитываются отдельно',()=>{
 const review=checks.begin(),at=Date.parse('2026-11-11T07:00:00Z');
 const input={fields:{mini:new Map(),products:new Map([[7,{valid:true,at,stores:{Варшавка:4}}],[8,{valid:true,at,stores:{}}]])}};
 const record={id:row.id,order:{total:100,items:[{product_id:7},{product_id:8},{product_id:7}]},related:{}};
 checks.observe(review,record,input);
 const report={integrations:checks.end(review,input)};
 const snapshot={products:[{id:7,sku:'SKU-777',pack:'5 кг'}]};
 const warehouses=[{id:'Варшавка'},{id:'Краснодар'}];
 const live={stocks:new Map([[7,{Варшавка:0,Краснодар:0}],[8,null]]),at:'2026-12-25T12:00:00Z'};
 const read=availability=>checks.withAvailability(report,snapshot,availability,warehouses).integrations;
 const current=read(live),card=current.cards.E12;
 assert.equal(card.fresh,1);
 assert.equal(card.sampled,2);
 assert.equal(card.missing,1);
 assert.equal(card.review,0);
 assert.equal(card.latest,live.at);
 assert.equal(card.catalogAt,at);
 assert.deepEqual(current.changes,[{id:7,warehouse:'Варшавка',before:4,after:0,sku:'SKU-777',pack:'5 кг'}]);
 assert.doesNotMatch(JSON.stringify(checks.aggregate(current)),/SKU-777|32717|Варшавка/);
 live.stocks.set(8,{Варшавка:1});
 assert.equal(read(live).cards.E12.partial,1);
 assert.equal(read(null).cards.E12.fresh,0);
 assert.equal(read(null).cards.E12.missing,2);
 // The storefront fills missing pairs with zero. Only a measured zero counts.
 live.stocks.set(8,{Варшавка:0,Краснодар:0});
 const incomplete=read({...live,hasStock:(id,store)=>id===7&&store==='Краснодар'});
 assert.equal(incomplete.cards.E12.fresh,1);
 assert.equal(incomplete.cards.E12.missing,1);
 assert.equal(incomplete.cards.E12.partial,1);
 assert.equal(incomplete.cards.E12.review,1);
 assert.deepEqual(incomplete.changes,[]);
 const zero=read({...live,hasStock:id=>id===7});
 assert.deepEqual(zero.changes,current.changes);
 assert.equal(zero.cards.E12.partial,0);
 assert.equal(zero.cards.E12.checked,1);
 assert.equal(card.review,0);
});
