const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {readBill}=require('../src/onec/shipmentBill');
const {gateway}=require('../src/onec/orderInvoice');
const {rub}=require('../src/html');

function fixture(total=2050,invoiceSum=total,info='К получению: '+rub(total)){
 const links={Организация_Key:id(),Партнер_Key:id(),Контрагент_Key:id(),Валюта_Key:id(),
  БанковскийСчет_Key:id(),Менеджер_Key:id()};
 const order={...links,Ref_Key:id(),СуммаДокумента:total,ДополнительнаяИнформацияПоДоставке:info};
 const bill={...links,Ref_Key:id(),Number:'00УТ-000711',Posted:true,DeletionMark:false,DataVersion:'v3',
  Аннулирован:false,ЧастичнаяОплата:false,СуммаДокумента:invoiceSum,
  ДокументОснование:order.Ref_Key,ДокументОснование_Type:'StandardODATA.Document_ЗаказКлиента',
  ЭтапыГрафикаОплаты:[{ПроцентПлатежа:100,СуммаПлатежа:invoiceSum,ДатаПлатежа:'2026-12-24T00:00:00',ЭтоЗалогЗаТару:false}]};
 const run=(docs=[bill])=>readBill(order,{find:async ref=>{assert.equal(ref,order.Ref_Key);return docs}});
 const invoice={ref:bill.Ref_Key,number:bill.Number,version:bill.DataVersion,posted:true,annulled:false};
 return {order,bill,invoice,run};
}

test('Счёт 1С · один действующий среди удалённых и аннулированных, независимо от порядка',async()=>{
 const {bill,run,invoice}=fixture();
 const old={...bill,Ref_Key:id(),Number:'00УТ-000712',Posted:false,DeletionMark:true};
 const voided={...bill,Ref_Key:id(),Аннулирован:true};
 for(const docs of [[old,bill],[bill,old],[old,voided,bill]]){
  assert.deepEqual(await run(docs),{invoice,warning:null});
 }
});

test('Счёт 1С · поиск в рабочем шлюзе ограничен действующими документами заказа и только читает',async()=>{
 const {order,bill,invoice}=fixture();
 let calls=0;
 const io=gateway(async(path,method='GET')=>{
  assert.equal(method,'GET');
  const filter=new URL(path,'https://example.test/').searchParams.get('$filter');
  assert.match(filter,/DeletionMark eq false/);
  assert.match(filter,/Аннулирован eq false/);
  assert.ok(filter.includes("ДокументОснование eq cast(guid'"+order.Ref_Key+"', 'Document_ЗаказКлиента')"));
  calls++;
  return {value:[bill]};
 });
 assert.deepEqual(await readBill(order,io),{invoice,warning:null});
 assert.equal(calls,1);
});

test('Счёт 1С · после изменения состава сумма в счёте и в инструкции курьеру осталась прежней',async()=>{
 const {run,invoice}=fixture(13201,14802,'Оплата: Наличными при получении\r\nК получению: 14\u00a0802 ₽\r\nДля курьера: позвонить');
 assert.deepEqual(await run(),{invoice,warning:{order:13201,invoice:14802,collect:14802,kind:'mismatch'}});
});

test('Счёт 1С · копейки, разделители разрядов, ноль и расхождения только в сумме курьера',async()=>{
 for(const label of ['К оплате: 1 056,49 руб.','К получению: 1\u202f056.49 ₽','  К получению : 1056,49']){
  const {run,invoice}=fixture(1056.5,1056.5,label);
  assert.deepEqual(await run(),{invoice,warning:{order:1056.5,invoice:1056.5,collect:1056.49,kind:'mismatch'}});
 }
 assert.equal((await fixture(1056.5).run()).warning,null);
 assert.equal((await fixture(1056.5,1056.5,'К получению: 0 ₽').run()).warning.collect,0);
});

test('Счёт 1С · онлайн и старый шаблон не подразумевают получение денег курьером',async()=>{
 for(const text of ['Сумма заказа: 123 ₽\nПеред выдачей проверьте оплату у менеджера.',
  'Адрес · к получению: 100 ₽','Для курьера: оставить у ворот\nК получению: 100 ₽',
  'К получению: 2 050 ₽\nДля курьера: текст\nК оплате: 10 ₽','']){
  assert.equal((await fixture(2050,2050,text).run()).warning,null);
 }
 assert.deepEqual((await fixture(2050,2051,'Сумма заказа: 2 050 ₽').run()).warning,
  {order:2050,invoice:2051,collect:null,kind:'mismatch'});
});

test('Счёт 1С · дубли и некорректные суммы в тексте доставки не превращаются в ноль',async()=>{
 for(const text of ['К получению: 1 ₽\nК оплате: 2 ₽','К получению: 1 00 ₽','К получению: -1 ₽',
  'К получению: 123,456 ₽','К получению: 10 ₽ плюс доставка','К получению:']){
  const {run,invoice}=fixture(100,100,text);
  assert.deepEqual(await run(),{invoice,warning:{order:100,invoice:100,collect:null,kind:'invalid'}});
 }
});

test('Счёт 1С · не выбираем произвольно из нескольких счетов и не считаем сбой сети отсутствием счёта',async()=>{
 const {run,order,bill}=fixture();
 for(const docs of [[],[{...bill,DeletionMark:true}],[{...bill,Аннулирован:true}]]){
  assert.deepEqual(await run(docs),{invoice:null,warning:{order:2050,invoice:null,collect:2050,kind:'missing'}});
 }
 for(const docs of [null,[bill,{...bill,Ref_Key:id()}],[bill,{...bill,Ref_Key:id(),Posted:false}]]){
  assert.deepEqual(await run(docs),{invoice:null,warning:{order:2050,invoice:null,collect:2050,kind:'ambiguous'}});
 }
 await assert.rejects(readBill(order,{find:async()=>{throw Error('offline')}}),/offline/);
 order.ДополнительнаяИнформацияПоДоставке='К получению: 100 ₽';
 assert.deepEqual((await run([])).warning,{order:2050,invoice:null,collect:100,kind:'missing'});
 assert.equal((await run([bill,bill])).warning.kind,'ambiguous');
 assert.equal((await run([{...bill,Posted:false}])).warning.kind,'invalid');
});

test('Счёт 1С · отклоняем чужие реквизиты, черновик, неверную сумму и неполный график',async()=>{
 const {run,bill}=fixture();
 const [stage]=bill.ЭтапыГрафикаОплаты;
 const badStages=[{СуммаПлатежа:1},{ПроцентПлатежа:50},{ЭтоЗалогЗаТару:true},{ДатаПлатежа:'2026-02-31'}];
 for(const patch of [{Ref_Key:'bad'},{Number:''},{DataVersion:''},{Posted:false},{ЧастичнаяОплата:true},
  {ДокументОснование:id()},{ДокументОснование_Type:'unknown'},{Менеджер_Key:id()},{БанковскийСчет_Key:id()},
  {Организация_Key:id()},{Партнер_Key:id()},{Контрагент_Key:id()},{Валюта_Key:id()},
  {СуммаДокумента:2050.001},{ЭтапыГрафикаОплаты:[]},{ЭтапыГрафикаОплаты:[stage,stage]},
  ...badStages.map(change=>({ЭтапыГрафикаОплаты:[{...stage,...change}]}))]){
  assert.deepEqual(await run([{...bill,...patch}]),
   {invoice:null,warning:{order:2050,invoice:null,collect:2050,kind:'invalid'}},JSON.stringify(patch));
 }
});
