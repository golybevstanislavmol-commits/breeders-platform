'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');
const {zero}=require('../../src/onec/identity');
const {forEditor}=require('../../src/deskSeries');
const ledger=require('../v2Ledger.cts'),onec=require('../v2Onec.cts');
const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
const [partner,party,org,vat,store,currency,division,manager,agreement,account,other,item,pack,lot]=Array.from({length:14},()=>id());
const env={SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_MODE:'mirror',V2_ONEC_ENABLED:'1',
  V2_ONEC_USER:'synthetic',V2_ONEC_PASSWORD:'dummy',V2_ONEC_ODATA_URL:'https://one.invalid/odata',
  V2_ONEC_VAT_RATES:JSON.stringify({[vat]:22}),V2_ONEC_PICKUP_WAREHOUSES:JSON.stringify({Варшавка:store})};
const doc='Document_ЗаказКлиента',bill='Document_СчетНаОплатуКлиенту',wh='Document_РасходныйОрдерНаТовары';
const row=(key,data)=>({Ref_Key:key,DeletionMark:false,...data});
const cat={
  Партнеры:row(partner,{Description:'Розничный покупатель'}),
  Контрагенты:row(party,{Description:'Розничный покупатель',Партнер_Key:partner}),
  СоглашенияСКлиентами:row(agreement,{Партнер_Key:partner,Контрагент_Key:party,Статус:'Действует',
    ЦенаВключаетНДС:true,Организация_Key:org,Валюта_Key:currency}),
  Валюты:row(currency,{Code:'643'}),
  Склады:row(store,{Подразделение_Key:division}),
  СтруктураПредприятия:row(division,{Description:'Москва'}),
  БанковскиеСчетаОрганизаций:row(account,{Закрыт:false,ВалютаДенежныхСредств_Key:currency,Owner_Key:org}),
  БанковскиеСчетаКонтрагентов:row(other,{Закрыт:false,ВалютаДенежныхСредств_Key:currency,
    Owner_Type:'StandardODATA.Catalog_Контрагенты',Owner:party}),
  Номенклатура:row(item,{СтавкаНДС_Key:vat,ТипНоменклатуры:'Товар',ИспользованиеХарактеристик:'НеИспользовать'}),
  УпаковкиЕдиницыИзмерения:row(pack,{Owner:item,Owner_Type:'StandardODATA.Catalog_Номенклатура',Числитель:2,Знаменатель:1}),
  Пользователи:row(manager,{Description:'Менеджер',Недействителен:false}),
  СерииНоменклатуры:row(lot,{ГоденДо:'2099-01-01'})
};
function fake(factor=2){
  const x={posts:[],free:8,warehouse:false,paid:0,need:0};
  const links={Соглашение_Key:agreement,Организация_Key:org,Партнер_Key:partner,Контрагент_Key:party,Валюта_Key:currency,
    БанковскийСчет_Key:account,БанковскийСчетКонтрагента_Key:other};
  const object=id(),ship=id(),point=id(),warehousePoint=id(),zone=id();
  const address='Москва, Тест 1';
  const courier={Склад_Key:store,СкладыСведенияДоставки:[{Склад_Key:store,ТочкаСклада_Key:warehousePoint,ЗонаСклада_Key:zone}],
    ВидПланированияДоставки:'ТекущимДокументом',СпособУказанияДоставки:'НаВесьДокумент'};
  const destination=row(point,{Owner:partner,Owner_Type:'StandardODATA.Catalog_Партнеры',НеИспользуется:false,
    ЗонаДоставки_Key:zone,Адрес:address,АдресЗначение:JSON.stringify({version:5,value:address,type:'Адрес'}),
    АдресЗначенияПолей:'<КонтактнаяИнформация Представление="'+address+'"/>'});
  const stock={Номенклатура_Key:item,Характеристика_Key:zero,Склад_Key:store,Серия_Key:lot,Назначение_Key:zero};
  function get(entity,filter){
    const o=x.order,price=o?.СуммаДокумента;
    const own=o?.Posted;
    const units=mode=>own?o.Товары.filter(t=>t.ВариантОбеспечения===mode).reduce((n,t)=>n+t.Количество,0):0;
    const out=units('Отгрузить'),need=units('КОбеспечению');
    const payment={ОбъектРасчетов_Key:object,Валюта_Key:currency};
    if(entity==='Catalog_УпаковкиЕдиницыИзмерения')return [{...cat.УпаковкиЕдиницыИзмерения,Числитель:factor}];
    if(entity.startsWith('Catalog_')&&cat[entity.slice(8)])return [cat[entity.slice(8)]];
    switch(entity){
      case doc:
        if(filter.includes("НомерПоДаннымКлиента eq ''"))return [links,links];
        if(filter.includes('ТребуетсяДоставка eq true'))return [courier,courier];
        if(filter.includes('Posted eq true'))return [{Соглашение_Key:agreement}];
        if(x.duplicate)return [{НомерПоДаннымКлиента:x.duplicate}];
        return o?[o]:[];
      case bill:return x.bill?[x.bill]:[];
      case 'Catalog_ЗоныДоставки':return [row(zone,{Description:'Москва',IsFolder:false})];
      case 'Catalog_ТочкиДоставки':
        if(filter.includes(warehousePoint))return [row(warehousePoint,{Owner:store,
          Owner_Type:'StandardODATA.Catalog_Склады',НеИспользуется:false})];
        return x.ambiguous?[destination,{...destination,Ref_Key:id()}]:[destination];
      case wh+'_ТоварыПоРаспоряжениям':return x.warehouse?[row(ship,{...stock,Распоряжение:o.Ref_Key,
        Распоряжение_Type:'StandardODATA.'+doc,LineNumber:1,Количество:x.warehouse})]:[];
      case wh:return [row(ship,{DataVersion:'1',Number:'R1',Posted:true,Статус:x.stage||'КОтгрузке'})];
      case 'AccumulationRegister_ТоварыНаСкладах/Balance':
        return [{...stock,ВНаличииBalance:x.free,КОтгрузкеBalance:out}];
      case 'AccumulationRegister_ЗапасыИПотребности/Balance':
        return [{...stock,Склад:store,ВНаличииBalance:x.free,РезервироватьНаСкладеBalance:0,ЗаблокированоВНаличииBalance:0,
          Заказ:o?.Ref_Key,Заказ_Type:'StandardODATA.'+doc,КОбеспечениюBalance:need}];
      case 'AccumulationRegister_ТоварыКОтгрузке/Balance':
        return out?[{...stock,ДокументОтгрузки:o.Ref_Key,ВРезервеBalance:0,КОтгрузкеBalance:out,КОформлениюBalance:out-(x.missing||0),
          КСборкеBalance:0,СобираетсяBalance:0,СобраноBalance:0}]:[];
      case 'Catalog_ОбъектыРасчетов':return [row(object,{...links,Объект:o.Ref_Key,Объект_Type:'StandardODATA.'+doc})];
      case 'AccumulationRegister_РасчетыСКлиентами_RecordType':{
        const line={...payment,LineNumber:1,Active:true,Сторно:false};
        return [{...line,RecordType:'Receipt',Recorder_Type:doc,Recorder:o.Ref_Key,Сумма:0,КОплате:price},
          ...(x.paid?[{...line,RecordType:'Expense',Recorder_Type:'Document_ПриходныйКассовыйОрдер',
            Recorder:id(),Сумма:x.paid,КОплате:x.paid}]:[])];
      }
      case 'AccumulationRegister_РасчетыСКлиентами/Balance':return [{...payment,СуммаBalance:-x.paid,
        КОплатеBalance:Number((price-x.paid).toFixed(2)),ОплачиваетсяBalance:x.pending||0}];
      default:throw Error('Unexpected GET '+entity);
    }
  }
  const fetch=async(url,options)=>{
    assert.equal(url.origin,'https://one.invalid');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers.Authorization,'Basic '+Buffer.from('synthetic:dummy').toString('base64'));
    const entity=decodeURIComponent(url.pathname.slice('/odata/'.length));
    if(options.method==='GET'){
      const value=get(entity,url.searchParams.get('$filter')||'');
      return Response.json({value,...(x.page?{'odata.nextLink':'bad'}:{})});
    }
    assert.equal(options.method,'POST');
    x.posts.push(entity);
    if(entity===doc||entity===bill){
      const key=entity===doc?'order':'bill';
      assert.equal(x[key],undefined);
      x[key]=row(id(),{...JSON.parse(options.body),Number:'ТЕСТ-1',DataVersion:id(),Posted:false,ОбъектРасчетов_Key:object});
    }else{
      const r=entity.startsWith(doc)?x.order:x.bill;
      assert.equal(entity,(r===x.order?doc:bill)+"(guid'"+r.Ref_Key+"')/Post()");
      Object.assign(r,{DataVersion:id(),Posted:true,Согласован:true});
    }
    if(x.breakAfter===x.posts.length)throw Error('секретная строка');
    if(x.after)await x.after(x.posts.length);
    return new Response(null,{status:204});
  };
  x.fetch=fetch;
  x.api=onec.create(env,{fetch});
  return x;
}

test('Отсутствие явной конфигурации V2 и неподходящая база исключают сетевой запрос',async()=>{
  for(const change of [{V2_ONEC_ENABLED:''},{V2_ONEC_PASSWORD:null,ONEC_PASSWORD:'legacy'},
    {SHADOW_LIVE_URL:'postgresql://test:dummy@postgres.railway.internal:5432/railway'},
    {V2_ONEC_ODATA_URL:'http://one.invalid'},{V2_ONEC_VAT_RATES:'{}'}]){
    let called=false;
    const api=onec.create({...env,...change},{fetch:()=>{called=true}});
    assert.equal(api.ready,false);
    assert.deepEqual(await api.runOnce(null),{state:'disabled'});
    assert.equal(called,false);
  }
});

test('Диагностика выключенного обмена читает привязки и возвращает только числа',async()=>{
  const x=fake();
  const probe={...env,SHADOW_SOURCE_URL:undefined,SHADOW_LIVE_URL:undefined,V2_ONEC_ENABLED:'0',
    V2_ONEC_VAT_RATES:JSON.stringify({[vat]:0,[id()]:22})};
  assert.deepEqual(await onec.inspect(probe,{fetch:x.fetch}),{configured:true,retail:true,warehouses:1,vat:1});
  assert.deepEqual(await onec.inspect({...probe,V2_ONEC_USER:undefined},{fetch:x.fetch}),
    {configured:false,retail:false,warehouses:0,vat:0});
  x.page=true;
  assert.deepEqual(await onec.inspect(probe,{fetch:x.fetch}),{configured:true,retail:false,warehouses:0,vat:0});
  assert.deepEqual(x.posts,[]);
});

test('Синтетические KM в изолированной очереди и OData',async t=>{
  const local=await PGlite.create({dataDir:'memory://'});
  t.after(()=>local.close());
  const db={async query(sql,args){
    assert.doesNotMatch(sql,/\bpublic\./i);
    return args?.length?local.query(sql,args):(await local.exec(sql)).at(-1);
  }};
  const one=async(sql,values)=>(await db.query(sql,values)).rows[0];
  await db.query('CREATE SCHEMA v2');
  await ledger.install(db);
  await onec.install(db);
  let current=100;
  async function add({manual=false,state='queued',phone='+79000000000',fee=0,lotId=lot,delivery=false,pieces=0}={}){
    const n=++current,km=ledger.number(n);
    const details={version:2,kind:'breeder',payment:'online',method:'pickup',orderWarehouse:'Варшавка',warehouseRef:store,
      point:'Варшавка',pickup_location:{point:'Варшавка',city:'Москва',address:'Тест 1'},feeCents:fee,
      buyerName:'Тест',buyer_phone:phone,recipientPhone:phone,recipientName:'Тест',
      ...(manual?{managerRef:manager,onec_manager_id:2,onecNotes:{order:'Проверка'}}:{})};
    if(delivery){
      Object.assign(details,{method:'delivery',city:'Москва',street:'Тест 1',date:'2098-01-01'});
      delete details.pickup_location;
      delete details.point;
    }
    const line={id:1,sku:'34100028',name:'Корм',packKey:[item,'',pack,2].join('/'),unit:801700,qty:2,price:8017,manual,
      ...(manual?{manualPrice:true,base_price:0,base:0,seriesChoice:forEditor([{id:lotId,packs:1}]),supply:1}:{base:801700})};
    if(pieces)Object.assign(line,{sku:'231251',name:'Пауч',packKey:[item,'',pack,1].join('/'),unit:2300,qty:pieces,price:23,base:2300});
    await db.query('UPDATE v2.order_cutover SET last_id=$1 WHERE singleton AND confirmed_at IS NOT NULL',[n]);
    const o=await one(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,user_id,
      acting,kind,items,details,goods_cents,fee_cents,total_cents)
      VALUES($1,$2,$3,$4,$5,1,$6,1,false,'breeder',$7,$8,$10::bigint,$9::bigint,$10::bigint+$9::bigint)
      RETURNING *`,[n,km,id(),'a'.repeat(64),manual?'desk':'shop',manual?'manager':'breeder',JSON.stringify([line]),JSON.stringify(details),fee,line.unit*line.qty]);
    await db.query("INSERT INTO v2.queue(order_id,target,job_key,state) VALUES($1,'onec',$2,$3)",[n,'onec/'+km,state]);
    return o;
  }
  const status=o=>one("SELECT * FROM v2.queue WHERE order_id=$1 AND target='onec'",[o.id]);
  await t.test('До подтверждения останова и готовности обоих обработчиков документы не создаются',async()=>{
    const x=fake();
    assert.equal(x.api.ready,true);
    const old=await add();
    assert.equal((await x.api.runOnce(db)).state,'idle');
    await db.query('UPDATE v2.order_cutover SET imported_through=100,last_id=101,confirmed_at=clock_timestamp()');
    await add({state:'held'});
    assert.equal((await x.api.runOnce(db)).state,'idle');
    await ledger.heartbeat(db,'bank',true);
    assert.equal((await x.api.runOnce(db)).state,'idle');
    assert.equal((await status(old)).attempts,0);
    assert.equal(x.posts.length,0);
  });
  await t.test('Заказ, счёт, партии, расходник и взаиморасчёты проверяются независимо',async()=>{
    const x=fake(),o=await add();
    const [a,b]=await Promise.all([x.api.runOnce(db),x.api.runOnce(db)]);
    assert.deepEqual([a.state,b.state],['done','idle']);
    assert.equal(x.posts.length,4);
    assert.equal(x.order.НомерПоДаннымКлиента,o.number);
    assert.equal(x.bill.ДокументОснование,x.order.Ref_Key);
    assert.equal(x.order.Товары[0].Серия_Key,lot);
    assert.equal((await status(o)).state,'done');
    await assert.rejects(x.api.verify(db,o),/ONEC_COVERAGE/);
    x.warehouse=2;
    await assert.rejects(x.api.verify(db,o),/ONEC_COVERAGE/);
    x.warehouse=4;
    x.paid=10;
    const proof=await x.api.verify(db,o);
    assert.equal(proof.external,o.number);
    assert.equal(proof.ref,x.order.Ref_Key);
    assert.equal(proof.invoice.ref,x.bill.Ref_Key);
    assert.equal(proof.total,1603400);
    assert.equal(proof.paid,1000);
    assert.equal(proof.due,1602400);
    assert.ok(proof.checkedAt instanceof Date);
    assert.equal(proof.invoice.version,x.bill.DataVersion);
    assert.deepEqual((await x.api.verify(db,o,[id()])).credits,[{cash:true,amount:1000,bankId:null}]);
    x.paid=16034.01;
    const excess=await x.api.verify(db,o);
    assert.equal(excess.paid,1603401);
    assert.equal(excess.due,-1);
    assert.equal(x.posts.length,4);
    x.paid=10;
    x.pending=1;
    await assert.rejects(x.api.verify(db,o),/ONEC_PAYMENT/);
    x.pending=0;
    await assert.rejects(x.api.verify(db,{...o,user_id:2}),/ONEC_BINDING/);
    x.bill.Аннулирован=true;
    await assert.rejects(x.api.verify(db,o),/ONEC_/);
    x.bill.Аннулирован=false;
    x.order.DataVersion=id();
    await assert.rejects(x.api.verify(db,o),/ONEC_DOCUMENT/);
    assert.equal(x.posts.length,4);
  });
  await t.test('Два шоубокса и три пауча уходят как 59 штук с ценой за штуку',async()=>{
    const x=fake(1);
    x.free=100;
    const order=await add({pieces:2*28+3});
    assert.equal((await x.api.runOnce(db)).state,'done');
    assert.equal((await status(order)).state,'done');
    assert.equal(x.order.Товары.length,1);
    const [line]=x.order.Товары;
    assert.deepEqual([line.Количество,line.КоличествоУпаковок,line.Цена,line.Сумма],[59,59,23,1357]);
    assert.equal(line.Упаковка_Key,pack);
  });
  await t.test('34100028 с ручной ценой и частью под обеспечение, даже при наличии',async()=>{
    const x=fake(),o=await add({manual:true});
    assert.deepEqual(await x.api.runOnce(db),{state:'done',orderId:o.id});
    assert.equal(x.order.Менеджер_Key,manager);
    assert.equal(x.order.Комментарий,'Проверка');
    assert.deepEqual(x.order.Товары.map(t=>[t.ВариантОбеспечения,t.КоличествоУпаковок,t.Цена,t.Серия_Key]),
      [['Отгрузить',1,8017,lot],['КОбеспечению',1,8017,undefined]]);
  });
  await t.test('Правка клиентского заказа применяется только с зарегистрированной версией сотрудника',async()=>{
    for(const approved of [false,true]){
      const x=fake(),o=await add({manual:true});
      await db.query(`UPDATE v2.orders SET channel='shop',actor_role='breeder',
        details=details||'{"deskEditor":2}'::jsonb WHERE id=$1`,[o.id]);
      if(approved)await db.query(`INSERT INTO v2.order_changes
        (order_id,version,before_hash,after_hash,before_cents,after_cents,actor_id,actor_name,actor_role,acting,label)
        SELECT id,2,repeat('0',64),request_hash,total_cents,total_cents,2,'Тест','manager',false,'Серия'
          FROM v2.orders WHERE id=$1`,[o.id]);
      const result=await x.api.runOnce(db);
      if(!approved){assert.equal(result.state,'review');assert.ok(!x.order);continue}
      assert.equal(result.state,'done');
      assert.equal(x.order.Менеджер_Key,manager);
      assert.equal(x.order.Комментарий,'Проверка');
      assert.equal(x.order.Товары[0].Цена,8017);
    }
  });
  await t.test('Курьеру передаётся существующая точка, неоднозначная не создаётся',async()=>{
    for(const ambiguous of [true,false]){
      const x=fake(),o=await add({manual:true,delivery:true});
      x.ambiguous=ambiguous;
      const result=await x.api.runOnce(db);
      if(ambiguous){
        assert.equal(result.reason,'ONEC_DELIVERY_POINT');
        assert.deepEqual(x.posts,[]);
      }else{
        assert.deepEqual(result,{state:'done',orderId:o.id});
        assert.equal(x.order.ТребуетсяДоставка,true);
        assert.equal(x.order.АдресДоставки,'Москва, Тест 1');
        assert.equal(x.posts.length,4);
      }
    }
  });
  await t.test('Нулевой остаток даёт потребность и не открывает оплату',async()=>{
    const x=fake(),o=await add();
    x.free=0;
    assert.deepEqual(await x.api.runOnce(db),{state:'done',orderId:o.id});
    assert.equal(x.order.Товары[0].ВариантОбеспечения,'КОбеспечению');
    await assert.rejects(x.api.verify(db,o),/ONEC_DOCUMENT/);
  });
  await t.test('Склад подтверждает состояния ордерами, старое и повторное событие не меняют продажу',async()=>{
    const x=fake(),o=await add();
    assert.equal((await x.api.runOnce(db)).state,'done');
    const current=async()=>(await one('SELECT status FROM v2.orders WHERE id=$1',[o.id])).status;
    assert.equal(await current(),'confirmed');
    async function poll(stage,count=4){
      x.warehouse=count;
      x.stage=stage;
      await db.query("UPDATE v2.queue SET due_at=now() WHERE order_id=$1 AND target='onec'",[o.id]);
      assert.equal((await x.api.runOnce(db)).state,'idle');
      return current();
    }
    assert.equal(await poll('ВОтборе'),'warehouse');
    assert.equal(await poll('КОтгрузке'),'to_ship');
    assert.equal(await poll('ВОтборе'),'to_ship');
    assert.equal(await poll('КОтгрузке'),'to_ship');
    assert.equal(await poll('Отгружен',2),'to_ship');
    assert.equal(await poll('Подготовлен'),'prepared');
    assert.equal(await poll('Отгружен'),'shipped');
    assert.equal(await poll('Отгружен'),'shipped');
    const history=(await db.query('SELECT event FROM v2.onec_events WHERE order_id=$1 ORDER BY recorded_at',[o.id])).rows;
    assert.deepEqual(history.map(x=>x.event),['confirmed','warehouse','to_ship','ONEC_REGRESSION','ONEC_COVERAGE','prepared','shipped']);
    assert.equal(x.posts.length,4);
  });
  await t.test('Обеспечение после нуля даёт одну ссылку на остаток после сверки сменившейся версии',async()=>{
    const x=fake(),o=await add();
    x.free=0;
    assert.equal((await x.api.runOnce(db)).state,'done');
    const bank=require('../v2Bank.cts');
    await bank.install(db);
    const calls=[],bankId=id();
    const api=bank.create({V2_SBER_ENABLED:'1',V2_SBER_USERNAME:'fake',V2_SBER_PASSWORD:'fake',V2_SBER_SECRET:id()},
      {verify:x.api.verify,transport:async(url,options)=>{
        calls.push(JSON.parse(options.body).amount);
        return {ok:true,status:200,json:async()=>({errorCode:'0',orderId:bankId,formUrl:'https://epay.sberbank.ru/pp/pay_ru?orderId='+bankId})};
      }});
    await db.query(`INSERT INTO v2.queue(order_id,target,job_key,state,reason)
      VALUES($1,'bank',$2,'held','awaiting_reconciliation')`,[o.id,'bank/'+o.number]);
    const before=x.order.DataVersion;
    const version=async()=>(await one('SELECT version FROM v2.onec_documents WHERE order_id=$1',[o.id])).version;
    const checkHeld=async code=>{
      await db.query("UPDATE v2.queue SET due_at=now() WHERE target='bank' AND order_id=$1",[o.id]);
      assert.equal((await api.tick(db)).state,'held');
      assert.equal((await status(o)).reason,code);
      assert.equal(await version(),before);
      assert.deepEqual(calls,[]);
    };
    await checkHeld('ONEC_DOCUMENT');
    x.order.DataVersion=id();
    const line=x.order.Товары[0];
    Object.assign(line,{ВариантОбеспечения:'Отгрузить',Серия_Key:lot,СтатусУказанияСерий:14});
    x.warehouse=2;
    await checkHeld('ONEC_COVERAGE');
    x.warehouse=4;
    x.missing=1;
    await checkHeld('ONEC_MOVEMENTS');
    x.missing=0;
    line.Количество++;
    await checkHeld('ONEC_DOCUMENT');
    line.Количество--;
    x.order.СуммаДокумента++;
    await checkHeld('ONEC_DOCUMENT');
    x.order.СуммаДокумента--;
    const account=x.order.БанковскийСчет_Key;
    x.order.БанковскийСчет_Key=id();
    await checkHeld('ONEC_DOCUMENT');
    x.order.БанковскийСчет_Key=account;
    x.bill.Аннулирован=true;
    await checkHeld('ONEC_INVOICE');
    x.bill.Аннулирован=false;
    x.paid=10;
    x.pending=1;
    await checkHeld('ONEC_PAYMENT');
    x.pending=0;
    await db.query("UPDATE v2.queue SET due_at=now() WHERE target='bank' AND order_id=$1",[o.id]);
    assert.equal((await api.tick(db)).state,'pending');
    assert.equal(await version(),x.order.DataVersion);
    assert.equal((await status(o)).reason,null);
    assert.ok(await api.link(db,o.id));
    assert.equal((await api.tick(db)).state,'idle');
    assert.equal((await x.api.verify(db,o)).due,1602400);
    assert.deepEqual(calls,[1602400]);
    assert.equal(x.posts.length,4);
  });
  await t.test('Неоднозначные данные останавливают только выбранный заказ',async()=>{
    for(const options of [{fee:100},{manual:true,lotId:id()},{duplicate:true}]){
      const x=fake(),o=await add(options);
      if(options.duplicate)x.duplicate=o.number;
      const result=await x.api.runOnce(db);
      assert.equal(result.state,'review');
      assert.equal((await status(o)).state,'review');
      assert.equal(x.posts.length,0);
    }
  });
  await t.test('Потеря любого ответа не повторяет POST и не пишет ответ или секреты',async()=>{
    for(const index of [1,2,3,4]){
      const x=fake(),o=await add();
      x.breakAfter=index;
      assert.deepEqual(await x.api.runOnce(db),{state:'review',orderId:o.id,reason:'ONEC_REVIEW'});
      assert.equal(x.posts.length,index);
      await db.query("UPDATE v2.queue SET state='queued' WHERE order_id=$1",[o.id]);
      assert.equal((await x.api.runOnce(db)).state,'idle');
      assert.equal((await status(o)).state,'review');
      assert.equal(x.posts.length,index);
    }
  });
  await t.test('Изменение KM между созданием и проведением запрещает дальнейшую отправку',async()=>{
    const x=fake(),o=await add();
    x.after=()=>db.query("UPDATE v2.orders SET status='cancelled' WHERE id=$1",[o.id]);
    assert.equal((await x.api.runOnce(db)).reason,'ONEC_CHANGED');
    assert.equal(x.posts.length,1);
  });
  await t.test('Истекшая попытка остаётся на сверке, исходная заявка не отправляется заново',async()=>{
    const x=fake(),o=await add();
    await db.query("UPDATE v2.queue SET state='processing',attempts=1,due_at=now()-interval '1 minute' WHERE order_id=$1",[o.id]);
    await db.query(`INSERT INTO v2.onec_documents(order_id,external,request_hash,stage)
      VALUES($1,$2,$3,'order_create')`,[o.id,o.number,o.request_hash]);
    assert.equal((await x.api.runOnce(db)).state,'idle');
    assert.equal((await status(o)).reason,'ONEC_INTERRUPTED');
    assert.equal(x.posts.length,0);
  });
  await t.test('HTTP 403 останавливает обработчик без отправки и сообщает о паузе',async()=>{
    let denials=0;
    const api=onec.create(env,{fetch:async()=>new Response(null,{status:403}),onDenied:()=>denials++});
    assert.equal((await api.runOnce(db)).state,'unavailable');
    assert.equal(denials,1);
  });
  await t.test('Неполная выдача справочников гасит готовность без отправки',async()=>{
    const x=fake(),o=await add();
    x.page=true;
    assert.equal((await x.api.runOnce(db)).state,'unavailable');
    assert.equal((await one("SELECT ready FROM v2.order_consumers WHERE target='onec'")).ready,false);
    assert.equal((await status(o)).attempts,0);
    assert.equal(x.posts.length,0);
  });
});

test('Сверка KM читает только номера, отклоняет дубли, пропуски и чужой документ',async()=>{
  const reference=id();
  const current=row(reference,{НомерПоДаннымКлиента:'KM-000120'});
  const verify=(value)=>onec.inspectNumbers(env,120,reference,{fetch:async(url,options)=>{
    assert.equal(options.method,'GET');
    assert.equal(options.body,undefined);
    assert.equal(url.searchParams.get('$select'),'НомерПоДаннымКлиента,Ref_Key,DeletionMark');
    return Response.json({value});
  }});
  assert.equal((await verify([current])).confirmed,true);
  for(const rows of [[],[current,current],[{...current,DeletionMark:true}],[{...current,Ref_Key:id()}],
    [current,row(id(),{НомерПоДаннымКлиента:'KM-000121'})]]){
    assert.equal((await verify(rows)).confirmed,false);
  }
  await assert.rejects(verify(new Array(1001).fill(current)));
});
