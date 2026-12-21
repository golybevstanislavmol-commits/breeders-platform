const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {inspect,reason,forDisplay}=require('../src/onec/warehouse');
const {editBlock,nextStatuses}=require('../src/orderFlow');
const {plan}=require('../src/onec/queue');

test('Расходный ордер · типизированное распоряжение по GUID, достаточно одной строки даже без проведения',async()=>{
 const key=id(),order=id();
 const state=await inspect(key.toUpperCase(),async(path,fields,filter,top)=>{
  assert.equal(path,'Document_РасходныйОрдерНаТовары_ТоварыПоРаспоряжениям');
  assert.deepEqual(fields,['Ref_Key','Распоряжение','Распоряжение_Type']);
  assert.equal(filter,"Распоряжение eq cast(guid'"+key+"', 'Document_ЗаказКлиента')");
  assert.equal(top,1);
  return [{Ref_Key:order,Распоряжение:key,Распоряжение_Type:'StandardODATA.Document_ЗаказКлиента'}];
 });
 assert.equal(state,'locked');
 assert.equal(await inspect(key,async()=>[]),'clear');
});

test('Расходный ордер · неполные или чужие данные, ошибка доступа и неверный ключ не разрешают запись',async()=>{
 const key=id();
 const row={Ref_Key:id(),Распоряжение:key,Распоряжение_Type:'StandardODATA.Document_ЗаказКлиента'};
 for(const response of [null,{},[null],[{}],[{...row,Распоряжение:id()}],[{...row,Распоряжение_Type:'Other'}]]){
  assert.equal(await inspect(key,async()=>response),'unknown');
 }
 assert.equal(await inspect(key,async()=>{throw Error('HTTP403')}),'unknown');
 let reads=0;
 assert.equal(await inspect('invalid',async()=>{reads++;return []}),'unknown');
 assert.equal(reads,0);
});

test('Карточка проверяет последнюю открытую сверку, пустая страница с продолжением не снимает запрет',async t=>{
 const env={ONEC_ODATA_URL:'https://example.invalid/standard.odata',ONEC_USER:'test',ONEC_PASSWORD:'test',ONEC_ORDER_EXCHANGE:'1'};
 for(const [k,v] of Object.entries(env)){
  const old=process.env[k];
  process.env[k]=v;
  t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old});
 }
 const key=id(),line={Ref_Key:id(),Распоряжение:key,Распоряжение_Type:'StandardODATA.Document_ЗаказКлиента'};
 let response={value:[line]};
 const fetch=t.mock.method(global,'fetch',async()=>Response.json(response));
 const show=state=>forDisplay('confirmed','synced',key,state);
 assert.equal(await show('clear'),'locked');
 const [url,options]=fetch.mock.calls[0].arguments;
 assert.equal(options.method||'GET','GET');
 assert.equal(url.searchParams.get('$filter'),"Распоряжение eq cast(guid'"+key+"', 'Document_ЗаказКлиента')");
 response={value:[],'odata.nextLink':'more'};
 assert.equal(await show('clear'),'unknown');
 response={value:[]};
 assert.equal(await show('clear'),'clear');
 assert.equal(await show('locked'),'locked');
 assert.equal(await show(undefined),'unknown');
 assert.equal(fetch.mock.callCount(),3);
 delete process.env.ONEC_ORDER_EXCHANGE;
 response={value:[line]};
 assert.equal(await show(undefined),'locked');
 assert.equal(fetch.mock.callCount(),4);
 assert.equal(fetch.mock.calls[3].arguments[1].method||'GET','GET');
 assert.equal(await forDisplay('confirmed',null,null,undefined),undefined);
 assert.equal(fetch.mock.callCount(),4);
});

test('Отбор не мешает отгрузке. Отмену и прямую подготовку правки нельзя использовать в обход запрета',async t=>{
 const old=process.env.ONEC_ORDER_EXCHANGE;
 process.env.ONEC_ORDER_EXCHANGE='1';
 t.after(()=>{if(old===undefined)delete process.env.ONEC_ORDER_EXCHANGE;else process.env.ONEC_ORDER_EXCHANGE=old});
 const linked={status:'confirmed',exchange:'synced'};
 assert.deepEqual(nextStatuses({...linked,warehouse_state:'clear'}),['shipped','cancelled']);
 for(const state of ['locked','unknown']){
  const o={...linked,warehouse_state:state};
  assert.equal(editBlock(o),reason(state));
  assert.deepEqual(nextStatuses(o),['shipped']);
  const db={query:async sql=>({rows:[sql.includes('FROM orders')?o:
    {state:'synced',job:{posted:true,remote:'КОбеспечению',warehouse:state,ref:id()}}]})};
  await assert.rejects(plan(db,1,{}),e=>e.warehouse===state);
 }
});
