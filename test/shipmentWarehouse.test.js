const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {shipment}=require('../src/onec/warehouse');

const order=id(),entity='Document_РасходныйОрдерНаТовары';
const lines=entity+'_ТоварыПоРаспоряжениям';
const line=doc=>({Ref_Key:doc.Ref_Key,Распоряжение:order,Распоряжение_Type:'StandardODATA.Document_ЗаказКлиента'});
const doc=(n,status='Подготовлен')=>({Ref_Key:id(),Number:'УТ-'+n,Статус:status,Posted:true,DeletionMark:false});
const unknown={state:'unknown',orders:[]};

test('Сверка ордеров повторно читает статусы без изменения заказа, убирает повторы и сохраняет блокировку',async()=>{
  const a=doc(1,'КОтгрузке'),b={...doc(2,''),Posted:false},c={...doc(3),DeletionMark:true};
  const calls=[];
  const query=async(...args)=>{
    calls.push(args);
    return args[0]===lines?[line(a),line({Ref_Key:a.Ref_Key.toUpperCase()}),line(b),line(c)]:
      [c,b,{...a,Комментарий:'Не сохранять'}];
  };
  assert.deepEqual(await shipment(order.toUpperCase(),query),{state:'locked',orders:[
    {number:'УТ-1',status:'КОтгрузке',posted:true,deleted:false},
    {number:'УТ-2',status:'',posted:false,deleted:false},
    {number:'УТ-3',status:'Подготовлен',posted:true,deleted:true}
  ]});
  assert.equal(calls.length,2);
  assert.equal(calls[0][2],"Распоряжение eq cast(guid'"+order+"', 'Document_ЗаказКлиента')");
  assert.equal(calls[0][6],true);
  assert.deepEqual(calls[1],[entity,['Ref_Key','Number','Статус','Posted','DeletionMark'],
    [a,b,c].map(x=>"Ref_Key eq guid'"+x.Ref_Key+"'").join(' or '),4,'',0,true]);
  a.Статус='Отгружен';
  assert.equal((await shipment(order,query)).orders[0].status,'Отгружен');
  for(const x of [b,c]){
    const one=await shipment(order,async path=>path===lines?[line(x)]:[x]);
    assert.equal(one.state,'locked');
  }
});

test('Сверка ордеров подтверждает отсутствие ордера только при полном пустом ответе',async()=>{
  const a=doc(1),b=doc(2);
  let calls=0;
  const empty=async()=>{calls++;return []};
  assert.deepEqual(await shipment('invalid',empty),unknown);
  assert.deepEqual(await shipment(order,empty),{state:'clear',orders:[]});
  assert.equal(calls,1);
  assert.deepEqual(await shipment(order,async()=>{throw Error('timeout')}),unknown);
  for(const bad of [null,{},[{}],[null],Array(2001).fill(line(a)),[line(a),{...line(b),Распоряжение:id()}],
    [{...line(b),Распоряжение_Type:'Other'}]]){
    assert.deepEqual(await shipment(order,async()=>bad),unknown);
  }
  for(const bad of [null,{},[],[a],[a,b,b],[a,a],[a,null],[a,doc(3)],[a,{...b,Posted:1}],
    [a,{...b,Number:''}],[a,{...b,Статус:''}],[a,{...b,DeletionMark:undefined}]]){
    assert.deepEqual(await shipment(order,async path=>path===lines?[line(a),line(b)]:bad),unknown);
  }
});

test('Ошибка чтения второго пакета ордеров не снимает блокировку и не оставляет частичный список',async()=>{
  const all=Array.from({length:21},(_,i)=>doc(i));
  const query=async(path,_,filter)=>path===lines?all.map(line):all.filter(x=>filter.includes(x.Ref_Key));
  assert.equal((await shipment(order,query)).orders.length,21);
  const result=await shipment(order,async(...args)=>{
    if(args[0]===entity&&args[2].includes(all[20].Ref_Key))throw Error('incomplete');
    return query(...args);
  });
  assert.deepEqual(result,unknown);
});

test('Оба запроса к 1С выполняются через GET и не принимают ответ с продолжением',async t=>{
  for(const [k,v] of Object.entries({ONEC_ODATA_URL:'https://example.invalid/standard.odata',ONEC_USER:'test',ONEC_PASSWORD:'test'})){
    const old=process.env[k];
    process.env[k]=v;
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old});
  }
  const a=doc(1);
  const replies=[{value:[line(a)],'odata.nextLink':'more'},{value:[line(a)]},{value:[a],'@odata.nextLink':'more'}];
  const fetch=t.mock.method(global,'fetch',async()=>Response.json(replies.shift()));
  assert.deepEqual(await shipment(order),unknown);
  assert.equal(fetch.mock.callCount(),1);
  assert.deepEqual(await shipment(order),unknown);
  assert.equal(fetch.mock.callCount(),3);
  for(const call of fetch.mock.calls)assert.equal(call.arguments[1].method||'GET','GET');
});
