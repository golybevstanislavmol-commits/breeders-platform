const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readPayments,validSettlement}=require('../src/onec/paymentRead');
const {zero}=require('../src/onec/identity');

const order='Document_ЗаказКлиента',catalog='Catalog_ОбъектыРасчетов',key='ОбъектРасчетов_Key';
const ledger='AccumulationRegister_РасчетыСКлиентами_RecordType',rest='AccumulationRegister_РасчетыСКлиентами/Balance';
const sale='Document_РеализацияТоваровУслуг',cash='Document_ПриходныйКассовыйОрдер';
const bank='Document_ПоступлениеБезналичныхДенежныхСредств',card='Document_ОперацияПоПлатежнойКарте';
const currency=randomUUID(),organization=randomUUID(),partner=randomUUID();

function fixture(){
  const id=randomUUID(),object=randomUUID();
  const common={Валюта_Key:currency,Организация_Key:organization,Партнер_Key:partner,DeletionMark:false};
  const doc={...common,Ref_Key:id,[key]:object,СуммаДокумента:157.31,Статус:'КОбеспечению',Posted:true};
  const link={...common,Ref_Key:object,Объект:id,Объект_Type:'StandardODATA.'+order,ВалютаВзаиморасчетов_Key:currency};
  const fields={Валюта_Key:currency,[key]:object};
  const lines=[],balances=[];
  function entry(name,sign,amount,due,recorder=randomUUID()){
    const row={...fields,RecordType:sign,Recorder_Type:'StandardODATA.'+name,Recorder:recorder,
      LineNumber:1,Active:true,Сумма:amount,КОплате:due,Сторно:false,АналитикаУчетаПоПартнерам_Key:zero};
    lines.push(row);
    return row;
  }
  function balance(net,due,pending=0){
    balances.push({...fields,СуммаBalance:net,КОплатеBalance:due,ОплачиваетсяBalance:pending});
  }
  const charge=entry(order,'Receipt',0,'157.3100',id);
  return {id,object,doc,link,lines,balances,charge,entry,balance,
    [order]:[doc],[catalog]:[link],[ledger]:lines,[rest]:balances};
}

async function one(x){
  return (await readPayments([x.id],async name=>x[name])).get(x.id);
}
const expected=(x,state,paid,due)=>({state,object:x.object,total:15731,paid,due,analytics:[],
  closed:x.doc.Статус==='Закрыт',reason:null});

test('Для сверки текущей суммы нужны точный остаток, статус и целые копейки',()=>{
  const x=fixture(),partial=expected(x,'partial',15730,1);
  for(const row of [partial,expected(x,'paid',15731,0),expected(x,'unpaid',0,15731),
      expected(x,'extra',15732,-1),{...partial,closed:true}])assert.equal(validSettlement(row),true);
  for(const changes of [{state:'paid'},{state:'unpaid'},{state:'extra'},{state:'review'},
      {reason:'pending'},{closed:undefined},{total:0},{paid:-1,due:15732},
      {due:2},{paid:15730.5,due:0.5},{due:'1'},{total:Number.MAX_SAFE_INTEGER+1}]){
    assert.equal(validSettlement({...partial,...changes}),false);
  }
  assert.equal(validSettlement(null),false);
});

test('Один пакет из 40 заказов читается четырьмя запросами с проверкой полноты',async()=>{
  const orders=Array.from({length:40},fixture),ids=orders.map(x=>x.id);
  for(const x of orders){
    x.doc.Статус='Закрыт';
    x.entry(sale,'Receipt',157.31,0);
    x.entry(cash,'Expense',57.31,57.31);
    x.entry(bank,'Expense',100,100);
    // У полностью оплаченной реализации нет записей в остатках.
  }
  const calls=[];
  const result=await readPayments(ids,async(name,fields,filter,top,sort,skip,complete)=>{
    calls.push(name);
    assert.equal(complete,true);
    assert.equal(skip,0);
    assert.equal(sort,'');
    assert.ok(fields.length>0);
    const rows=orders.flatMap(x=>x[name]);
    assert.ok(top>rows.length);
    assert.ok(fields.every(f=>rows.every(r=>Object.hasOwn(r,f))));
    for(const x of orders)assert.ok(filter.includes(name===order?x.id:x.object));
    if(name===ledger)assert.match(filter,/and Active eq true and \(Сумма ne 0 or КОплате ne 0\)$/);
    return rows.reverse();
  });
  assert.deepEqual(calls,[order,catalog,ledger,rest]);
  assert.deepEqual([...result.keys()],ids);
  for(const x of orders)assert.deepEqual(result.get(x.id),expected(x,'paid',15731,0));
});

test('Для ночной сверки собирается уникальная аналитика всех движений, включая спорные',async()=>{
  const x=fixture(),a=randomUUID(),b=randomUUID();
  x.charge.АналитикаУчетаПоПартнерам_Key=a;
  x.entry(bank,'Expense',50,50).АналитикаУчетаПоПартнерам_Key=a.toUpperCase();
  x.entry(cash,'Expense',107.31,107.31).АналитикаУчетаПоПартнерам_Key=b;
  x.entry(sale,'Receipt',157.31,0);
  const analytics=[a,b].sort();
  assert.deepEqual(await one(x),{...expected(x,'paid',15731,0),analytics});
  x.charge.Сторно=true;
  assert.deepEqual(await one(x),{...expected(x,'review',null,null),analytics,reason:'reversed'});
});

function paymentDoc(id,amount,fields={}){
  return {Ref_Key:id,Posted:true,DeletionMark:false,Валюта_Key:currency,Организация_Key:organization,
    СуммаДокумента:amount,...fields};
}

test('Сверка с банком читает по одному документу на безналичный платёж, объединяет строки одного регистратора',async()=>{
  const x=fixture(),a=randomUUID(),b=randomUUID(),first=randomUUID(),second=randomUUID();
  x.entry(bank,'Expense',50,50,a);
  x.entry(bank,'Expense',50,50,a).LineNumber=2;
  x.entry(card,'Expense',50,50,b);
  x.entry(cash,'Expense',7.31,7.31);
  x.entry(sale,'Receipt',157.31,0);
  x[bank]=[paymentDoc(a,'100.00',{[key]:x.object,
    НазначениеПлатежа:'mdOrder='+first.toUpperCase()+' ('+first+')',ПроведеноБанком:true})];
  x[card]=[paymentDoc(b,50,{ИдентификаторПлатежа:second,Комментарий:'Посторонний текст '+first})];
  const calls=[];
  const result=await readPayments([x.id],async(...args)=>{
    calls.push(args);
    return x[args[0]];
  },{breakdown:true,bankIds:[first,second.toUpperCase()]});
  assert.deepEqual(calls.slice(4),[
    [bank,['*'],"Ref_Key eq guid'"+a+"'",1,'',0,true],
    [card,['*'],"Ref_Key eq guid'"+b+"'",1,'',0,true]
  ]);
  assert.deepEqual(result.get(x.id),{...expected(x,'paid',15731,0),credits:[
    {amount:10000,cash:false,bankId:first},{amount:5000,cash:false,bankId:second},
    {amount:731,cash:true,bankId:null}
  ]});
});

test('Неполные документы, пересечения UUID и произвольный текст не связывают поступление с банком',async()=>{
  const x=fixture(),a=randomUUID(),known=randomUUID(),other=randomUUID();
  x.entry(bank,'Expense',100,100,a);
  x.balance(-100,57.31);
  const doc=paymentDoc(a,100,{НазначениеПлатежа:known});
  for(const rows of [null,[],[doc,doc],()=>{throw Error('HTTP403')},
    ...[{Ref_Key:randomUUID()},{Posted:false},{DeletionMark:true},{ПроведеноБанком:false},
      {СуммаДокумента:100.01},{СуммаДокумента:undefined},{Валюта_Key:randomUUID()},
      {Организация_Key:randomUUID()},{[key]:randomUUID()},{ИдентификаторПлатежа:other},
      {НазначениеПлатежа:randomUUID()},{НазначениеПлатежа:'А'+known},{НазначениеПлатежа:known+'0'},
      {НазначениеПлатежа:known+' '+other},{НазначениеПлатежа:null,Комментарий:known,
        Партнер_Key:known,РасшифровкаПлатежа:[{ИдентификаторПлатежа:known}]}
    ].map(fields=>[{...doc,...fields}])]){
    const result=await readPayments([x.id],async name=>name!==bank?x[name]:
      typeof rows==='function'?rows():rows,{breakdown:true,bankIds:[known,other]});
    assert.deepEqual(result.get(x.id),{...expected(x,'partial',10000,5731),
      credits:[{amount:10000,cash:false,bankId:null}]});
  }
});

test('Общий регистратор заказов и повтор одного банковского идентификатора в разных документах неоднозначны',async()=>{
  const x=fixture(),y=fixture(),a=randomUUID(),b=randomUUID(),known=randomUUID();
  for(const t of [x,y]){
    t.entry(card,'Expense',10,10,a);
    t.balance(-10,147.31);
  }
  let reads=0;
  const query=async(name,fields,filter)=>{
    if(name!==card)return [...x[name],...y[name]];
    reads++;
    return [paymentDoc(filter.includes(a)?a:b,10,{mdOrder:known})];
  };
  for(const shared of [true,false]){
    if(!shared)y.lines[1].Recorder=b;
    const results=await readPayments([x.id,y.id],query,{breakdown:true,bankIds:[known]});
    assert.equal(reads,shared?0:2);
    for(const t of [x,y])assert.deepEqual(results.get(t.id).credits,[{amount:1000,cash:false,bankId:null}]);
  }
});

test('Без UUID, без разбивки и при большом числе документов дополнительных чтений нет',async()=>{
  const known=randomUUID();
  for(const opts of [{breakdown:false,bankIds:[known]},{breakdown:true},{breakdown:true,bankIds:[zero,'bad']},
    {breakdown:true,bankIds:[known]}]){
    const x=fixture(),n=opts.breakdown&&opts.bankIds?.includes(known)?9:1;
    for(let i=0;i<n;i++)x.entry(card,'Expense',1,1);
    x.balance(-n,n===9?148.31:156.31);
    const calls=[];
    const result=await readPayments([x.id],async name=>{calls.push(name);return x[name]},opts);
    assert.deepEqual(calls,[order,catalog,ledger,rest]);
    assert.deepEqual(result.get(x.id).credits,opts.breakdown?
      Array(n).fill({amount:100,cash:false,bankId:null}):undefined);
  }
});

test('Закрытый заказ с реализацией может быть не оплачен. Предоплата возможна до реализации',async()=>{
  const x=fixture();
  x.doc.Статус='Закрыт';
  x.entry(sale,'Receipt',157.31,0);
  x.balance(157.31,157.31);
  assert.deepEqual(await one(x),expected(x,'unpaid',0,15731));
  for(const [state,paid,due] of [['partial',123.45,33.86],['paid',157.31,0],['extra',160,-2.69]]){
    const y=fixture();
    y.entry(card,'Expense',paid,paid);
    y.balance(-paid,due);
    assert.deepEqual(await one(y),expected(y,state,Math.round(paid*100),Math.round(due*100)));
  }
});

test('По отсутствующему документу или ошибочной привязке нет ни оплаты, ни долга',async()=>{
  for(const [reason,alter] of [
    ['absent',x=>x[order].pop()],['absent',x=>x.doc.DeletionMark=true],
    ['unposted',x=>x.doc.Posted=false],['cancelled',x=>x.doc.Статус='Отменён'],
    ['zero',x=>x.doc.СуммаДокумента=0],['nokey',x=>x.doc[key]=zero],
    ['noLink',x=>x[catalog].pop()],['noLink',x=>x.link.Объект=randomUUID()],
    ['noLink',x=>x.link.Объект_Type='StandardODATA.'+sale],['noLink',x=>x.link.DeletionMark=true],
    ['otherParty',x=>x.link.Организация_Key=randomUUID()],['otherParty',x=>x.link.Партнер_Key=randomUUID()],
    ['wrongCurrency',x=>x.link.ВалютаВзаиморасчетов_Key=randomUUID()]
  ]){
    const x=fixture();
    alter(x);
    const r=await one(x);
    assert.deepEqual(r,{state:'review',reason,paid:null,due:null,object:null,closed:false,analytics:[],
      total:reason==='absent'?null:reason==='zero'?0:15731});
  }
  const a=fixture(),b=fixture();
  b.doc[key]=a.object;
  const both=await readPayments([a.id,b.id],async name=>{
    assert.equal(name,order);
    return [a.doc,b.doc];
  });
  assert.deepEqual([...both.values()].map(x=>x.reason),['ambiguous','ambiguous']);
});

test('Сторно, зачёт, возврат, ошибки регистра или остатков требуют проверки',async()=>{
  for(const [reason,alter] of [
    ['noMovements',x=>x.lines.length=0],['charge',x=>x.charge.Recorder=randomUUID()],
    ['charge',x=>x.charge.Recorder_Type=sale],['invalid',x=>x.charge.Active=false],
    ['invalid',x=>x.charge.RecordType='unknown'],['invalid',x=>x.charge.Валюта_Key=randomUUID()],
    ['invalid',x=>x.charge.Сумма=null],['invalid',x=>x.charge.КОплате=157.315],
    ['invalid',x=>x.lines.push({...x.charge})],['reversed',x=>x.charge.Сторно=true],
    ['reversed',x=>x.entry(cash,'Receipt',40,40)],
    ['adjustments',x=>x.entry('Document_ВзаимозачетЗадолженности','Expense',10,10)],
    ['adjustments',x=>x.entry('Document_ВозвратТоваровОтКлиента','Expense',10,10)],
    ['adjustments',x=>x.entry('Document_РасходныйКассовыйОрдер','Receipt',10,10)],
    ['wrongCurrency',x=>x.balances[0].Валюта_Key=randomUUID()],
    ['invalid',x=>delete x.balances[0].ОплачиваетсяBalance],
    ['pending',x=>x.balances[0].ОплачиваетсяBalance=10],
    ['balanceMismatch',x=>x.balances.length=0],
    ['balanceMismatch',x=>x.balances[0].СуммаBalance=10],
    ['balanceMismatch',x=>x.balances[0].КОплатеBalance=0],
    ['unclear',x=>{x.entry(bank,'Expense',30,0);x.balances[0].СуммаBalance=-30}]
  ]){
    const x=fixture();
    x.balance(0,157.31);
    alter(x);
    assert.deepEqual(await one(x),{...expected(x,'review',null,null),reason});
  }
});

test('Невалидный запрос, чужие строки и неполные пакеты не дают сохранённого статуса',async()=>{
  const x=fixture(),unexpected=()=>assert.fail();
  assert.deepEqual(await readPayments([],unexpected),new Map());
  for(const ids of [[x.id,x.id],[zero],['bad'],Array.from({length:41},()=>randomUUID())]){
    await assert.rejects(readPayments(ids,unexpected),/ids/);
  }
  await assert.rejects(readPayments([x.id],async()=>[x.doc,x.doc]),/duplicate/);
  for(const path of [order,catalog,ledger,rest]){
    const run=fn=>readPayments([x.id],async(name,fields,filter,top)=>name===path?fn(top):x[name]);
    await assert.rejects(run(()=>{throw Error('HTTP503')}),/HTTP503/);
    await assert.rejects(run(()=>[{Ref_Key:randomUUID(),[key]:randomUUID()}]),/unexpected/);
    await assert.rejects(run(n=>Array(n).fill({})),/short/);
  }
});
