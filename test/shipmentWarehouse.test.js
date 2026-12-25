const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {shipment,isShipmentReason}=require('../src/onec/warehouse');

const order=id(),entity='Document_РасходныйОрдерНаТовары';
const lines=entity+'_ТоварыПоРаспоряжениям';
const line=doc=>({Ref_Key:doc.Ref_Key,Распоряжение:order,Распоряжение_Type:'StandardODATA.Document_ЗаказКлиента'});
const doc=(n,status='Подготовлен')=>({Ref_Key:id(),Number:'УТ-'+n,Статус:status,Posted:true,DeletionMark:false,DataVersion:'v1'});
const unknown={state:'unknown',orders:[]};
const {stage}=require('../src/onec/orderShipment');

test('При разных этапах учитывается весь заказ, неизвестные и противоречивые данные требуют сверки',()=>{
  const wh=(...statuses)=>({state:'locked',orders:statuses.map(status=>({posted:true,deleted:false,status}))});
  assert.equal(stage(wh('Подготовлен','КОтгрузке')),'to_ship');
  assert.equal(stage(wh('КОтгрузке','КОтбору')),'warehouse');
  assert.equal(stage(wh('ВОтборе')),'warehouse');
  assert.equal(stage({...wh('Отгружен','Отгружен'),coverage:'full'}),'shipped');
  assert.equal(stage({...wh('Отгружен','КОтгрузке'),coverage:'partial'}),'partial');
  assert.equal(stage({...wh('Отгружен','КОтгрузке'),coverage:'full'}),undefined);
  assert.equal(stage(wh('Отгружен')),undefined);
  assert.equal(stage(wh('НеизвестныйСтатус')),undefined);
  assert.equal(stage(unknown),undefined);
  assert.equal(stage({state:'clear',orders:[]}),null);
});
const zero=require('../src/onec/identity').zero;
const item=(qty,product=id(),variant=zero)=>({
  Номенклатура_Key:product,Характеристика_Key:variant,Количество:qty,Отменено:false
});
const sent=(doc,n,t,qty)=>({...line(doc),LineNumber:n,Номенклатура_Key:t.Номенклатура_Key,
  Характеристика_Key:t.Характеристика_Key,Количество:qty});

test('Перед оплатой учитываются только целые проведённые ордера по всем товарам и характеристикам',async()=>{
  const a=doc(1),b=doc(2,'КОтбору'),c={...doc(3),DeletionMark:true};
  const x=item(4),y=item(2,x.Номенклатура_Key,id());
  const rows=[sent(a,1,x,1),sent(b,1,x,3),sent(b,2,y,2),sent(c,1,x,4)];
  const query=async path=>path===entity?[a,b,c]:rows;
  const run=async()=>shipment(order,query,[x,y],true);
  assert.equal((await shipment(order,query,[x,y])).paymentCoverage,undefined);
  assert.equal((await run()).paymentCoverage,'full');
  assert.equal((await run()).coverage,undefined);
  rows[2].Количество=1;
  assert.equal((await run()).paymentCoverage,'partial');
  rows[2].Количество=2;
  rows[2].Характеристика_Key=zero;
  assert.equal((await run()).paymentCoverage,'unknown');
  rows[2].Характеристика_Key=y.Характеристика_Key;
  rows[2].LineNumber=1;
  assert.equal((await run()).paymentCoverage,'unknown');
  rows[2].LineNumber=2;
  b.Posted=false;
  assert.notEqual((await run()).paymentCoverage,'full');
  b.Posted=true;
  a.Статус='Отгружен';
  assert.equal((await run()).coverage,'partial');
  assert.notEqual((await run()).paymentCoverage,'full');
  b.Статус='Отгружен';
  assert.equal((await run()).paymentCoverage,'full');
  let reads=0;
  const changed=await shipment(order,async path=>{
    if(path===entity&&++reads===2)return [a,{...b,DataVersion:'changed'},c];
    return query(path);
  },[x,y],true);
  assert.equal(changed.paymentCoverage,'unknown');
  assert.equal(changed.reason,'version_changed');
});

test('Отгрузка сверяет единицы по номенклатуре и характеристике по всем сериям и ордерам',async()=>{
  const a=doc(1,'Отгружен'),b=doc(2,'Отгружен');
  const x=item(12),y=item(3,x.Номенклатура_Key,id());
  const items=[{...x,КоличествоУпаковок:2,Серия_Key:id()},{...x,Количество:6,Серия_Key:id()},
    {...y,ВариантОбеспечения:'КОбеспечению'},{...item(2),Отменено:true}];
  const rows=[sent(a,1,x,6),sent(a,2,x,6),sent(b,'1',x,6),sent(b,2,y,2)];
  const calls=[];
  const query=async(...args)=>{
    calls.push(args);
    if(args[0]===entity)return [b,a];
    return args[1].includes('Количество')?rows:rows.map(line);
  };
  assert.equal((await shipment(order,query,items)).coverage,'partial');
  assert.equal(calls.length,4);
  assert.ok(calls[1][1].includes('DataVersion'));
  assert.equal(calls[3][0],entity);
  assert.deepEqual(calls[3][1],calls[1][1]);
  assert.deepEqual(calls[2],[lines,['Ref_Key','Распоряжение','Распоряжение_Type',
    'LineNumber','Номенклатура_Key','Характеристика_Key','Количество'],calls[0][2],2001,'',0,true]);
  rows[3].Количество=3;
  assert.equal((await shipment(order,query,items)).coverage,'full');
  // Общая сумма единиц та же, но один вариант отгружен сверх заказа.
  rows[3].Количество=4;
  rows[1].Количество=5;
  const excess=await shipment(order,query,items);
  assert.equal(excess.coverage,'unknown');
  assert.equal(excess.reason,'quantity_excess');
  assert.equal(calls.length,11); // При явном противоречии в количестве не перечитываем шапки.
});

test('Распроведение, смена статуса или версии во время чтения не подтверждают полную и частичную отгрузку',async()=>{
  const x=item(2);
  for(const qty of [1,2]){
    for(const change of [{Posted:false},{Статус:'Подготовлен'},{DeletionMark:true},{DataVersion:'v2'},
      {DataVersion:undefined},null,new Error('timeout')]){
      const a=doc(1,'Отгружен');
      let reads=0;
      const result=await shipment(order,async(path,fields)=>{
        if(path===entity){
          if(++reads===2&&change instanceof Error)throw change;
          if(reads===2&&!change)return [];
          return [a];
        }
        if(!fields.includes('Количество'))return [line(a)];
        Object.assign(a,change);
        return [sent(a,1,x,qty)];
      },[x]);
      assert.equal(reads,2);
      assert.equal(result.coverage,'unknown');
      assert.equal(result.reason,change instanceof Error?'recheck_timeout':!change?'recheck_invalid':
        Object.hasOwn(change,'DataVersion')?(change.DataVersion?'version_changed':'version_missing'):'header_changed');
      assert.equal(result.state,'locked');
      assert.equal(stage(result),undefined);
    }
  }
});

test('Пропавшая версия, изменение второго ордера и порядок строк при повторном чтении',async()=>{
  const a=doc(1,'Отгружен'),b=doc(2,'КОтгрузке'),x=item(2);
  const run=async(change)=>{
    let reads=0;
    return shipment(order,async(path,fields)=>{
      if(path===entity)return ++reads===1?[a,b]:[{...b,...change},a];
      return fields.includes('Количество')?[sent(a,1,x,1),sent(b,1,x,1)]:[line(a),line(b)];
    },[x]);
  };
  assert.equal((await run({})).coverage,'partial');
  assert.equal((await run({DataVersion:'v2'})).coverage,'unknown');
  delete a.DataVersion;
  assert.equal((await run({})).reason,'version_missing');
});

test('Учитываются только проведённые активные отгрузки именно этого заказа',async()=>{
  const a=doc(1,'Отгружен'),b=doc(2,'КОтгрузке'),c={...doc(3,'Отгружен'),Posted:false},
    d={...doc(4,'Отгружен'),DeletionMark:true};
  const x=item(4),rows=[a,b,c,d].map(h=>sent(h,1,x,1));
  let detailCalls=0;
  const query=async(path,fields)=>{
    if(path===entity)return [a,b,c,d];
    if(fields.includes('Количество'))detailCalls++;
    return rows;
  };
  const result=await shipment(order,query,[x]);
  assert.equal(result.coverage,'partial');
  assert.equal(result.orders.length,4);
  assert.equal(detailCalls,1);
  a.Posted=false;
  assert.equal((await shipment(order,query,[x])).coverage,undefined);
  assert.equal(detailCalls,1);
});

test('Непроверенные количества не означают отгрузку и не снимают блокировку',async()=>{
  const a=doc(1,'Отгружен'),b=doc(2,'Отгружен'),x=item(2);
  const first=sent(a,1,x,1),second=sent(b,1,x,1);
  let rows;
  const query=async(path,fields)=>{
    if(path===entity)return [a,b];
    if(!fields.includes('Количество'))return [line(a),line(b)];
    if(rows instanceof Error)throw rows;
    return rows;
  };
  const retained=await shipment(order,query);
  assert.equal(retained.state,'locked');
  for(rows of [new Error('timeout'),[],[first],[first,first],[first,{...second,Распоряжение:id()}],
    [first,{...second,Ref_Key:id()}],[first,{...second,Номенклатура_Key:id()}],
    [first,{...second,Количество:0}],[first,{...second,Количество:-1}],
    [first,{...second,Количество:1.5}],[first,{...second,Количество:'1'}],
    [first,{...second,LineNumber:0}],[first,{...second,Характеристика_Key:'invalid'}],
    [first,{...line(b),LineNumber:1,Количество:1,Номенклатура_Key:x.Номенклатура_Key}]]){
    const {reason,...result}=await shipment(order,query,[x]);
    assert.deepEqual(result,{...retained,coverage:'unknown'});
    assert.ok(isShipmentReason(reason));
  }
  rows=[first,second];
  for(const items of [[],null,[null],[{...x,Количество:1}],[{...x,Отменено:true}],[{...x,Количество:0}]]){
    assert.equal((await shipment(order,query,items)).coverage,'unknown');
  }
  // Дубли в самом ответе УТ не суммируем даже при совпадении числа строк.
  const duplicate=await shipment(order,async path=>path===entity?[a]:[first,first],[x]);
  assert.equal(duplicate.coverage,'unknown');
  assert.equal(duplicate.reason,'line_duplicate');
});

test('Диагностика отличает этапы проверки и не выдаёт исходные исключения 1С',async()=>{
  const a=doc(1,'Отгружен'),x=item(2);
  const secret='https://example.invalid/secret?contact=private';
  for(const [step,error,reason] of [
    [1,new Error('HTTP503'),'links_http'],
    [2,new DOMException(secret,'TimeoutError'),'headers_timeout'],
    [3,new Error('HTTP403'),'lines_http'],
    [3,new Error(secret),'lines_read_error'],
    [3,new Error('timeout'),'lines_timeout'],
    [4,new SyntaxError(secret),'recheck_format']
  ]){
    let calls=0;
    const result=await shipment(order,async path=>{
      if(++calls===step)throw error;
      return path===entity?[a]:[sent(a,1,x,2)];
    },[x],true);
    assert.equal(calls,step);
    assert.equal(result.reason,reason);
    assert.ok(isShipmentReason(result.reason));
    assert.ok(!JSON.stringify(result).includes(secret));
    if(step<=2)assert.deepEqual(result,{...unknown,reason});
    else{
      assert.equal(result.state,'locked');
      assert.equal(result.coverage,'unknown');
      assert.equal(result.paymentCoverage,'unknown');
    }
  }
  for(const bad of ['HTTP503',secret,'lines_'+secret,'constructor',null,{},undefined])assert.equal(isShipmentReason(bad),false);
});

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
  assert.deepEqual(await shipment('invalid',empty),{...unknown,reason:'order_reference'});
  assert.deepEqual(await shipment(order,empty),{state:'clear',orders:[]});
  assert.equal(calls,1);
  assert.deepEqual(await shipment(order,async()=>{throw Error('timeout')}),{...unknown,reason:'links_timeout'});
  for(const bad of [null,{},[{}],[null],Array(2001).fill(line(a)),[line(a),{...line(b),Распоряжение:id()}],
    [{...line(b),Распоряжение_Type:'Other'}]]){
    assert.deepEqual(await shipment(order,async()=>bad),{...unknown,reason:'links_invalid'});
  }
  for(const bad of [null,{},[],[a],[a,b,b],[a,a],[a,null],[a,doc(3)],[a,{...b,Posted:1}],
    [a,{...b,Number:''}],[a,{...b,Статус:''}],[a,{...b,DeletionMark:undefined}]]){
    assert.deepEqual(await shipment(order,async path=>path===lines?[line(a),line(b)]:bad),{...unknown,reason:'headers_invalid'});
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
  assert.deepEqual(result,{...unknown,reason:'headers_read_error'});
});

test('Для шапок, связей и количеств используется GET, ответы с продолжением отклоняются',async t=>{
  for(const [k,v] of Object.entries({ONEC_ODATA_URL:'https://example.invalid/standard.odata',ONEC_USER:'test',ONEC_PASSWORD:'test'})){
    const old=process.env[k];
    process.env[k]=v;
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old});
  }
  const a=doc(1);
  const replies=[{value:[line(a)],'odata.nextLink':'more'},{value:[line(a)]},{value:[a],'@odata.nextLink':'more'}];
  const fetch=t.mock.method(global,'fetch',async()=>Response.json(replies.shift()));
  assert.deepEqual(await shipment(order),{...unknown,reason:'links_format'});
  assert.equal(fetch.mock.callCount(),1);
  assert.deepEqual(await shipment(order),{...unknown,reason:'headers_format'});
  assert.equal(fetch.mock.callCount(),3);
  const b=doc(2,'Отгружен'),x=item(2);
  replies.push({value:[line(b)]},{value:[b]},{value:[sent(b,1,x,2)],'odata.nextLink':'more'});
  const incomplete=await shipment(order,undefined,[x]);
  assert.equal(incomplete.state,'locked');
  assert.equal(incomplete.coverage,'unknown');
  assert.equal(incomplete.reason,'lines_format');
  assert.equal(fetch.mock.callCount(),6);
  const {inspection}=require('../src/onec/exchange');
  for(const key of ['odata.nextLink','@odata.nextLink']){
    replies.push({value:[{Ref_Key:order}],[key]:'more'});
    await assert.rejects(inspection.lookup('KM-000123'),/неполный ответ/);
  }
  for(const call of fetch.mock.calls)assert.equal(call.arguments[1].method||'GET','GET');
});
