'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {inspectInvoice}=require('../invoice.cts');
const orderId='40000000-0000-0000-0000-000000000001';
const billId='40000000-0000-0000-0000-000000000002';
const product='40000000-0000-0000-0000-000000000003';
const key='40000000-0000-0000-0000-000000000004';
function create(){
  const base={number:'00УТ-123',date:'2026-01-02T00:00:00',version:'v1',posted:true,deleted:false};
  const order={...base,ref:orderId,totalCents:12345,items:[
    {line:1,packs:2,product,amountCents:12345,cancelled:false},
    {line:2,packs:1,product,amountCents:523,cancelled:true}
  ]};
  const bill={...base,number:'00УТ-199',ref:billId,totalCents:12868,annulled:false};
  const raw=(x)=>({
    Ref_Key:x.ref,DataVersion:x.version,Date:x.date,Number:x.number,Posted:true,DeletionMark:false,
    СуммаДокумента:x.totalCents/100,Валюта_Key:key,Организация_Key:key,Партнер_Key:key,
    Контрагент_Key:key,БанковскийСчет_Key:key,Комментарий:'private',
    ЭтапыГрафикаОплаты:[{LineNumber:1,СуммаПлатежа:x.totalCents/100,ПроцентПлатежа:100}]
  });
  const doc={...raw(order),ЦенаВключаетНДС:true,Товары:order.items.map(t=>({
    LineNumber:t.line,Отменено:t.cancelled,Сумма:t.amountCents/100,КоличествоУпаковок:t.packs,
    Номенклатура_Key:t.product,СуммаНДС:'2.050',СуммаРучнойСкидки:0,СуммаАвтоматическойСкидки:'0'
  }))};
  const invoice={...raw(bill),Аннулирован:false,ЧастичнаяОплата:false,
    ДокументОснование:orderId,ДокументОснование_Type:'StandardODATA.Document_ЗаказКлиента'};
  const calls=[];
  const get=async(...args)=>{
    calls.push(args);
    if(calls.length>2)throw Error('Unexpected request');
    return calls.length===1?[doc]:[invoice];
  };
  return {order,bill,doc,invoice,calls,get,run:()=>inspectInvoice(get,order,[bill])};
}
test('Диагностика не читает согласованные, неоднозначные и недействующие пары',async()=>{
  const {get,calls,order,bill}=create();
  for(const bills of [[],[bill,bill],[{...bill,deleted:true}],[{...bill,annulled:true}],
    [{...bill,posted:false}],[{...bill,totalCents:order.totalCents}],[null]]) {
    assert.equal(await inspectInvoice(get,order,bills),null);
  }
  for(const ref of [orderId+"'",orderId+'\n',orderId+'/Post()', {id:orderId},
    '00000000-0000-0000-0000-000000000000',orderId+"' or Posted eq true"]) {
    assert.equal(await inspectInvoice(get,{...order,ref},[bill]),null);
    assert.equal(await inspectInvoice(get,order,[{...bill,ref}]),null);
  }
  assert.equal(await inspectInvoice(get,{...order,posted:false},[bill]),null);
  assert.deepEqual(calls,[]);
});
test('Диагностика обращается только к найденной паре, учитывает отмену, не выдаёт ПД и не дублирует налог',async()=>{
  const {run,calls}=create();
  const r=await run();
  assert.equal(r.state,'verified');
  assert.equal(r.orderStages,1);assert.equal(r.invoiceStages,1);
  assert.equal(r.orderScheduleCents,12345);assert.equal(r.invoiceScheduleCents,12868);
  assert.equal(r.deltaCents,523);assert.equal(r.activeCents,12345);assert.equal(r.cancelledCents,523);
  assert.equal(r.taxIncluded,true);assert.equal(r.vatCents,205);assert.equal(r.discountCents,0);
  assert.deepEqual(r.cancelled,[{line:2,packs:1,amountCents:523}]);
  assert.deepEqual(r.matches,['cancelled']);
  assert.doesNotMatch(JSON.stringify(r),/40000000|private|https|УТ-|Партнер|Дата|Комментарий/);
  assert.deepEqual(calls.map(([name,,filter,limit])=>[name,filter,limit]),[
    ['Document_ЗаказКлиента',"Ref_Key eq guid'"+orderId+"'",1],
    ['Document_СчетНаОплатуКлиенту',"Ref_Key eq guid'"+billId+"' and ДокументОснование eq cast(guid'"+orderId+"', 'Document_ЗаказКлиента')",1]
  ]);
  for(const [,fields] of calls)assert.doesNotMatch(fields,/Комментарий|КонтактнаяИнформация|Адрес|НазначениеПлатежа/);
});
test('Изменение документа, неполный состав или другой заказ исключают выводы о причинах',async()=>{
  for(const patch of [{Ref_Key:key},{Posted:false},{DataVersion:'v2'},{СуммаДокумента:0},{'Товары@odata.nextLink':'https://private'}]){
    const {doc,run,calls}=create();Object.assign(doc,patch);
    const r=await run();
    assert.equal(r.state,'changed');assert.equal(calls.length,1);
    assert.deepEqual(r.matches,[]);
  }
  for(const patch of [{ДокументОснование:key},{ДокументОснование_Type:'StandardODATA.Другой'},
    {Ref_Key:key},{Number:'FF'},{Аннулирован:true},{DeletionMark:true},{Date:'2026-01-01T00:00:00'}]){
    const {invoice,run}=create();Object.assign(invoice,patch);
    const r=await run();
    assert.equal(r.state,'changed');assert.equal(r.invoiceScheduleCents,null);
    assert.deepEqual(r.matches,[]);
  }
});
test('Не учитываем различающиеся реквизиты, оборванный график и неподтверждённые копейки',async()=>{
  for(const patch of [{Валюта_Key:billId},{Контрагент_Key:product},{Организация_Key:product}]){
    const {invoice,run}=create();Object.assign(invoice,patch);
    const r=await run();
    assert.equal(r.state,'different-terms');assert.deepEqual(r.matches,[]);
  }
  for(const patch of [{'ЭтапыГрафикаОплаты@odata.nextLink':'private'},{ЧастичнаяОплата:null},
    {ЭтапыГрафикаОплаты:[]},{ЭтапыГрафикаОплаты:[{СуммаПлатежа:'1.005'}]},
    {ЭтапыГрафикаОплаты:[{LineNumber:1,СуммаПлатежа:1},{LineNumber:1,СуммаПлатежа:1}]}]){
    const {invoice,run}=create();Object.assign(invoice,patch);
    const r=await run();
    assert.equal(r.state,'incomplete');assert.deepEqual(r.matches,[]);
    assert.doesNotMatch(JSON.stringify(r),/private/);
  }
});
test('При нескольких совпадениях арифметики сохраняются все варианты, неполная скидка не равна нулю',async()=>{
  const {doc,invoice,run}=create();
  doc.Товары[0].СуммаАвтоматическойСкидки='5.23';
  doc.ЭтапыГрафикаОплаты[0].СуммаПлатежа='128.68';
  invoice.ЭтапыГрафикаОплаты[0].СуммаПлатежа='123.45';
  const r=await run();
  assert.deepEqual(r.matches,['order-schedule','invoice-schedule','cancelled','discount']);
  const second=create();
  delete second.doc.Товары[0].СуммаАвтоматическойСкидки;
  assert.equal((await second.run()).discountCents,null);
});
test('Пауза 1С распространяется на диагностику. Сетевой сбой не удаляет уже известные факты',async()=>{
  const {order,bill,doc}=create();
  let calls=0;
  const r=await inspectInvoice(async()=>{
    if(++calls===1)return [doc];
    throw Error('private');
  },order,[bill]);
  assert.equal(calls,2);assert.equal(r.state,'unavailable');
  assert.equal(r.orderScheduleCents,12345);assert.equal(r.invoiceScheduleCents,null);
  assert.deepEqual(r.matches,[]);assert.doesNotMatch(JSON.stringify(r),/private/);
  await assert.rejects(inspectInvoice(async()=>{throw Error('onec_pause')},order,[bill]),{message:'onec_pause'});
});
