'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {movements}=require('../movements.cts');
const order='Document_ЗаказКлиента',link='Catalog_ОбъектыРасчетов',key='ОбъектРасчетов_Key';
const ledger='AccumulationRegister_РасчетыСКлиентами_RecordType',rest='AccumulationRegister_РасчетыСКлиентами/Balance';
const bank='Document_ПоступлениеБезналичныхДенежныхСредств',card='Document_ОперацияПоПлатежнойКарте';
const sale='Document_РеализацияТоваровУслуг',cash='Document_ПриходныйКассовыйОрдер';

function fixture(){
  const ref=randomUUID(),object=randomUUID(),currency=randomUUID();
  const common={Валюта_Key:currency,Организация_Key:randomUUID(),Партнер_Key:randomUUID(),DeletionMark:false};
  const header={...common,Ref_Key:ref,[key]:object,СуммаДокумента:'157.310',Статус:'Закрыт',Posted:true,Комментарий:'private'};
  const catalog={...common,Ref_Key:object,Объект:ref,Объект_Type:'StandardODATA.'+order,ВалютаВзаиморасчетов_Key:currency};
  const fields={Валюта_Key:currency,[key]:object};
  const lines=[],balances=[];
  function entry(name,sign,amount,change,recorder=randomUUID(),line=1){
    const row={...fields,RecordType:sign,Recorder_Type:'StandardODATA.'+name,Recorder:recorder,
      LineNumber:line,Active:true,Сумма:amount,КОплате:change,Сторно:false};
    lines.push(row);
    return row;
  }
  function balance(net,due,pending=0){
    balances.push({...fields,СуммаBalance:net,КОплатеBalance:due,ОплачиваетсяBalance:pending});
  }
  const charge=entry(order,'Receipt',0,157.31,ref);
  return {input:{ref,totalCents:15731,currency},object,header,catalog,charge,entry,balance,
    [order]:[header],[link]:[catalog],[ledger]:lines,[rest]:balances};
}
async function one(f){
  const [report]=await movements(async entity=>f[entity],[f.input]);
  return report;
}

test('12 заказов за четыре ограниченных чтения, разбивка одного документа не даёт вторую оплату',async()=>{
  const fixtures=Array.from({length:12},fixture),calls=[];
  for(const f of fixtures){
    const id=randomUUID();
    f.entry(sale,'Receipt',157.31,0);
    f.entry(bank,'Expense',55.31,55.31,id);
    f.entry(bank,'Expense',102,102,id.toUpperCase(),2);
  }
  const r=await movements(async(entity,fields,filter,limit)=>{
    calls.push(entity);
    const rows=fixtures.flatMap(f=>f[entity]);
    assert.ok(limit>=rows.length&&limit<=480);
    assert.doesNotMatch(fields,/\*|Комментарий|НазначениеПлатежа|Телефон|Адрес/);
    for(const k of fields.split(','))assert.ok(rows.every(x=>Object.hasOwn(x,k)),k);
    for(const f of fixtures)assert.ok(filter.includes(entity===order?f.input.ref:f.object));
    if(entity===ledger)assert.ok(filter.endsWith(' and Active eq true and (Сумма ne 0 or КОплате ne 0)'));
    return rows.reverse();
  },fixtures.map(f=>f.input));
  assert.deepEqual(calls,[order,link,ledger,rest]);
  assert.equal(r.length,12);
  for(const x of r){
    assert.equal(x.state,'paid');assert.equal(x.paidCents,15731);assert.equal(x.dueCents,0);
    assert.deepEqual(x.operations,[{kind:'bank',amountCents:15731}]);assert.equal(x.multiple,false);
    assert.deepEqual(x.types,['bank','order','sale']);
  }
  assert.doesNotMatch(JSON.stringify(r),/private|[\da-f]{8}-[\da-f]{4}|StandardODATA|Ref_Key/);
});

test('Связанные документы, предоплата и переплата. Реализация сама по себе не означает оплату',async()=>{
  const a=fixture(),b=fixture(),c=fixture();
  a.entry(sale,'Receipt',157.31,0);a.balance(157.31,157.31);
  b.entry(card,'Expense',40,40);b.balance(-40,117.31);
  c.entry(cash,'Expense',100,100);c.entry(bank,'Expense',60,60);c.balance(-160,-2.69);
  const r=await movements(async name=>[...b[name],...c[name],...a[name]],
    [a,b,c].map(({input})=>({ref:input.ref,totalCents:input.totalCents})));
  assert.deepEqual(r.map(x=>[x.state,x.paidCents,x.dueCents,x.multiple]),
    [['unpaid',0,15731,false],['partial',4000,11731,false],['extra',16000,-269,true]]);
  assert.deepEqual(r[2].operations,[{kind:'bank',amountCents:6000},{kind:'cash',amountCents:10000}]);
});

test('Регистратор возврата, корректировка и сторно дают только безопасную подсказку',async()=>{
  for(const [name,kind] of [['Document_ВозвратТоваровОтКлиента','return'],
    ['Document_КорректировкаРеализации','correction'],['Document_private','other']]){
    const x=fixture(),line=x.entry(name,'Expense',10,10);
    x.entry(bank,'Expense',50,50);x.balance(-60,97.31);
    const r=await one(x);
    assert.equal(r.reason,'adjustments');assert.equal(r.returnDocument,kind==='return');
    assert.equal(r.adjustment,kind==='correction');
    assert.ok(r.types.includes(kind));assert.equal(r.paidCents,null);assert.deepEqual(r.operations,[]);
    assert.doesNotMatch(JSON.stringify(r),/private|StandardODATA|[\da-f]{8}-[\da-f]{4}/);
    line.Сторно=true;
    const reversal=await one(x);
    assert.ok(reversal.reversed);assert.equal(reversal.returnDocument,false);assert.equal(reversal.adjustment,false);
    line.Сторно=false;
    x[rest][0].КОплатеBalance=97;
    const mismatch=await one(x);
    assert.equal(mismatch.reason,'balanceMismatch');assert.equal(mismatch.returnDocument,false);
  }
});

test('Чужая валюта, сторона, неверная связь или повреждённый регистр не подтверждают деньги',async()=>{
  for(const [reason,alter] of [
    ['absent',x=>x.header.DeletionMark=true],['unposted',x=>x.header.Posted=false],
    ['cancelled',x=>x.header.Статус='Отменён'],['changed',x=>x.header.СуммаДокумента=157.32],
    ['noLink',x=>x.catalog.Объект=randomUUID()],['noLink',x=>x.catalog.Объект_Type='Other.'+order],
    ['otherParty',x=>x.catalog.Партнер_Key=randomUUID()],['otherParty',x=>x.catalog.Организация_Key=randomUUID()],
    ['wrongCurrency',x=>x.input.currency=randomUUID()],['wrongCurrency',x=>x.catalog.ВалютаВзаиморасчетов_Key=randomUUID()],
    ['wrongCurrency',x=>x.charge.Валюта_Key=randomUUID()],['wrongCurrency',x=>x[rest][0].Валюта_Key=randomUUID()],
    ['charge',x=>x.charge.Recorder=randomUUID()],['charge',x=>x.charge.КОплате=157.32],
    ['invalid',x=>x.charge.Сумма=0.001],['invalid',x=>x.charge.Active=false],['invalid',x=>x.charge.LineNumber=[1]],
    ['invalid',x=>x[ledger].push(x.charge)],['invalid',x=>x[ledger][1].Recorder_Type='Bogus.'+card],
    ['pending',x=>x[rest][0].ОплачиваетсяBalance=123],['balanceMismatch',x=>x[rest][0].СуммаBalance=0],
    ['noMovements',x=>x[ledger].length=0]
  ]){
    const x=fixture();x.entry(card,'Expense',10,10);x.balance(-10,147.31);alter(x);
    const r=await one(x);
    assert.equal(r.reason,reason);assert.equal(r.state,'review');assert.equal(r.dueCents,null);
    assert.equal(r.paidCents,null);assert.equal(r.multiple,false);assert.deepEqual(r.operations,[]);
  }
});

test('Общий объект расчётов и чужие ответы не продолжают поиск. Ошибки очищены, пауза сохранена',async()=>{
  const a=fixture(),b=fixture();
  b.header[key]=a.object;
  const r=await movements(async name=>{assert.equal(name,order);return [a.header,b.header]},[a.input,b.input]);
  assert.deepEqual(r.map(x=>x.reason),['ambiguous','ambiguous']);
  for(const orders of [[],Array(1),[a.input,a.input],Array.from({length:13},()=>fixture().input),
    [{...a.input,ref:a.input.ref+"' or true"}],[{...a.input,totalCents:'15731'}]]){
    let calls=0;
    await assert.rejects(movements(async()=>{calls++},orders),{message:'onec_read'});
    assert.equal(calls,0);
  }
  for(const invalid of [[b.header],[a.header,a.header],{},null]){
    await assert.rejects(movements(async()=>invalid,[a.input]),{message:'onec_read'});
  }
  for(const cause of ['private','onec_pause']){
    await assert.rejects(movements(async()=>{throw Error(cause)},[a.input]),
      {message:cause==='onec_pause'?cause:'onec_read'});
  }
});
