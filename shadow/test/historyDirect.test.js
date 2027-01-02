'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const https=require('node:https');
const {randomUUID}=require('node:crypto');
const {Readable}=require('node:stream');
const {EventEmitter}=require('node:events');
const {create}=require('../historyDirect.cts');

const env={SHADOW_MODE:'mirror',SHADOW_ONEC_URL:'https://example.invalid/ut/odata/$metadata',
  SHADOW_ONEC_USER:'fixture',SHADOW_ONEC_PASSWORD:'fixture-password'};
const now=Date.parse('2026-01-01T23:00:00Z');
// Fixed references keep apartment/intercom digits out of both GUIDs and
// derived numeric order IDs. The privacy assertions inspect the entire row.
const [partner,party,manager,item,pack,store,currency,legacy,fresh,outside]=Array.from(
  {length:10},(_,i)=>'12345678-aaaa-4bbb-8ccc-00000000000'+i);
const customer='+79000000010',courier='+79000000011';
const base={Ref_Key:fresh,DataVersion:'a',Date:'2026-01-02T01:01:30',Number:'УТ-0001',
  Партнер_Key:partner,Контрагент_Key:party,Менеджер_Key:manager,Валюта_Key:currency,Склад_Key:store,
  DeletionMark:false,Posted:true,НомерПоДаннымКлиента:'',Статус:'КОбеспечению',СуммаДокумента:'195.00',
  Комментарий:'Иванова Анна Алексеевна, +7 (900) 000-00-10. Питомник «Тест». Внутренний комментарий',
  АдресДоставки:'Москва, ул. Тестовая, д. 2, кв. 958',ДополнительнаяИнформация:'домофон 9801',
  Товары:[{Номенклатура_Key:item,Упаковка_Key:pack,Количество:'6',КоличествоУпаковок:2,Цена:100,
    Сумма:195,СуммаСНДС:'195.000',СуммаРучнойСкидки:5,Отменено:false}]};
const old={id:12,ref:legacy,num:'М-1',date:'2020-01-20T03:01:00+03:00',managerRef:null,managerId:null,manager:'',lines:[]};
function report(extra={}){
  return {contacts:[{phone:customer}],customers:[],orders:[old],managers:[{id:2,ref:manager,name:'Менеджер'}],
    blockedRefs:new Set(),blockedPhones:new Set(),excludedCount:0,...extra};
}
function fake(t,opts={}){
  const calls=[];
  t.mock.method(https,'get',(url,options,receive)=>{
    const entity=decodeURIComponent(url.pathname).split('/').at(-1);
    const filter=url.searchParams.get('$filter'),fields=url.searchParams.get('$select');
    const top=Number(url.searchParams.get('$top')),skip=Number(url.searchParams.get('$skip'));
    const ids=[...filter.matchAll(/Ref_Key eq guid'([a-f0-9-]+)'/g)].map(m=>m[1]);
    const call={url,options,entity,filter,fields,top,skip,ids};
    calls.push(call);
    const directory=(Ref_Key,Description,extra)=>[{Ref_Key,Description,DeletionMark:false,...extra}];
    function values(){
      switch(entity){
        case 'Catalog_Партнеры':return directory(partner,'Розничный клиент');
        case 'Catalog_Контрагенты':return directory(party,'Розничный покупатель',{Партнер_Key:partner});
        case 'Catalog_Склады':return directory(store,'Варшавка');
        case 'Catalog_Валюты':return directory(currency,'руб.');
        case 'Catalog_Номенклатура':return directory(item,'Тестовый товар',{Артикул:'TEST'});
        case 'Catalog_Пользователи':return directory(manager,'Иванов Пётр');
        case 'Document_ЗаказКлиента':
          if(fields==='Ref_Key,Менеджер_Key')return [{Ref_Key:legacy,Менеджер_Key:manager}];
          return (opts.rows||[base]).filter(r=>!ids.length||ids.includes(r.Ref_Key.toLowerCase()));
        default:throw Error('unexpected entity');
      }
    }
    const {status=200,body}=opts.respond?.(call)||{};
    const res=Readable.from([Buffer.from(JSON.stringify(body??{d:{results:values()}}))]);
    res.statusCode=status;
    res.headers={'content-type':'application/json'};
    queueMicrotask(()=>receive(res));
    return new EventEmitter();
  });
  return calls;
}
test('Читаем только розничные заказы за 48 ч. Из старых документов только ссылки на менеджеров',async t=>{
  const calls=fake(t);
  const source=report(),reader=create(env,{clock:()=>now});
  const [result,other]=await Promise.all([reader.refresh(source),reader.refresh(source)]);
  assert.deepEqual(result.direct,{state:'ok',count:1,managerCount:2,syncedAt:new Date(now).toISOString(),partial:false});
  assert.deepEqual(result,other);
  assert.equal(source.orders.length,1);
  assert.equal(old.managerId,null);
  const [o,h]=result.orders;
  assert.equal(h.managerId,2);
  assert.equal(h.managerRef,manager);
  assert.equal(o.managerRef,manager);
  assert.equal(o.manager,'Менеджер');
  assert.equal(o.payment,null);
  assert.ok(o.id<0&&Number.isSafeInteger(o.id));
  assert.equal(o.date,'2026-01-02T01:01:30+03:00');
  assert.equal(o.total,195);assert.equal(o.currency,'руб.');assert.equal(o.warehouse,'Москва');
  assert.equal(o.primary,customer);assert.equal(o.shared,false);
  assert.equal(o.name,'Иванова Анна Алексеевна');
  assert.equal(o.kennel,'Тест');
  assert.deepEqual(o.kennelLabels,['Тест']);
  assert.equal(o.city,'Москва');assert.equal(o.street,'ул. Тестовая, д. 2');
  assert.deepEqual(o.lines,[{name:'Тестовый товар',sku:'TEST',ref:item,packRef:pack,variantRef:null,qty:6,pack:2,
    price:100,amount:195,vatTotal:195,manual:5,auto:null,cancelled:false}]);
  assert.doesNotMatch(JSON.stringify(o),/Внутренний|958|домофон|9801/);
  assert.equal(calls.length,8);
  for(const c of calls){
    assert.equal(c.options.method,'GET');assert.equal(c.options.rejectUnauthorized,true);
    assert.equal(c.url.origin,'https://example.invalid');
    assert.equal(decodeURIComponent(c.url.pathname),'/ut/odata/'+c.entity);
    assert.doesNotMatch(c.url.href,/fixture|9000000010/);
    if(c.entity==='Document_ЗаказКлиента'){
      assert.ok(c.filter.includes("DeletionMark eq false and Posted eq true and (Партнер_Key eq guid'"+partner+"' or Контрагент_Key eq guid'"+party+"')"));
      if(c.top===1000){assert.equal(c.fields,'Ref_Key,Менеджер_Key');continue}
      assert.ok(c.filter.includes("Date ge datetime'2025-12-31T02:00:00' and Date le datetime'2026-01-02T02:00:00'"));
      if(c.fields.includes('Товары'))assert.deepEqual(c.ids,[fresh]);
    }
  }
});

test('Явный получатель без признака покупателя остаётся в заказе для сверки, включая кэш',async t=>{
  const rows=[
    {Комментарий:'  ПОЛУЧАТЕЛЬ — тел. +7 (900) 000-00-10, private'},
    {ДополнительнаяИнформацияПоДоставке:'Контакт при доставке: 8 900 000 00 10'},
    {АдресДоставки:'Контакт доставки: '+customer},
    {ДополнительнаяИнформация:'Для связи: 900.000.00.10'},
    {Комментарий:'Покупатель: '+customer,ДополнительнаяИнформация:'получатель: 8 (900) 000-00-10'},
    {Комментарий:'Контакт для доставки: '+customer,АдресДоставки:'Заказчик: '+customer}
  ].map(data=>({...base,Комментарий:'',Ref_Key:randomUUID(),...data}));
  fake(t,{rows});
  const reader=create(env,{clock:()=>now});
  for(let i=0;i<2;i++){
    const result=await reader.refresh(report());
    assert.equal(result.direct.count,rows.length);
    for(const [index,row] of rows.entries()){
      const o=result.orders.find(o=>o.ref===row.Ref_Key);
      assert.equal(o.shared,false);
      assert.deepEqual(o.phones,[customer]);
      assert.equal(o.primary,index<4?null:customer);
      if(index<4)assert.deepEqual([o.city,o.street],['','']);
      assert.doesNotMatch(JSON.stringify(o),/получатель|контакт|покупатель|для связи|заказчик|private/iu);
    }
  }
});

test('Исключения перепроверяются и на кэше. При штатном импорте остаётся одна запись с реальным ID',async t=>{
  const calls=fake(t),reader=create(env,{clock:()=>now});
  const initial=await reader.refresh(report()),first=initial.orders[0];
  for(const extra of [{blockedRefs:new Set([fresh])},{blockedPhones:new Set([customer])},{contacts:[],excludedCount:1}]){
    const blocked=await reader.refresh(report(extra));
    assert.equal(blocked.direct.count,0);
    assert.equal(blocked.orders.length,1);
  }
  const loaded=await reader.refresh(report({orders:[{...first,id:45,name:'Уже в архиве'}]}));
  assert.equal(loaded.direct.count,0);
  assert.equal(loaded.orders.length,1);
  assert.equal(loaded.orders[0].name,'Уже в архиве');
  assert.equal(loaded.orders[0].id,45);
  assert.equal(calls.length,8);
});

test('Заказы сайта, чужой контрагент, снятие с проведения, пометка удаления, отозванные ссылки не запрашиваются',async t=>{
  const blocked=randomUUID(),other=randomUUID();
  const bad=[{НомерПоДаннымКлиента:' KM-123 '},{Posted:false},{DeletionMark:true},{Партнер_Key:outside,Контрагент_Key:outside}];
  const calls=fake(t,{rows:[...bad.map(d=>({...base,...d,Ref_Key:randomUUID()})),
    {...base,Ref_Key:blocked},{...base,Ref_Key:legacy},{...base,Контрагент_Key:outside},
    {...base,Ref_Key:other,Партнер_Key:outside,ДополнительнаяИнформацияПоДоставке:'курьер: '+courier}]});
  const result=await create(env,{clock:()=>now}).refresh(report({blockedRefs:new Set([blocked])}));
  assert.equal(result.direct.count,2);
  assert.deepEqual(calls.find(c=>c.fields.includes('Товары')).ids,[fresh,other]);
  const shared=result.orders.find(o=>o.ref===other);
  assert.equal(shared.shared,true);assert.equal(shared.primary,null);
  assert.deepEqual(shared.phones,[customer]);
  assert.deepEqual([shared.city,shared.street],['','']);
  assert.doesNotMatch(JSON.stringify(shared),/79000000011/);
});

test('Изменения DataVersion обновляют суммы, исчезнувший документ не остаётся в кэше',async t=>{
  let current=now;
  const opts={rows:[base]},calls=fake(t,opts),reader=create(env,{clock:()=>current});
  const one=await reader.refresh(report());
  current+=301000;
  const two=await reader.refresh(report());
  assert.equal(one.orders[0].id,two.orders[0].id);
  assert.equal(calls.filter(c=>c.fields.includes('Товары')).length,1);
  assert.equal(calls.filter(c=>c.top===1000).length,1);
  current+=301000;
  opts.rows=[{...base,СуммаДокумента:169,DataVersion:'b',Товары:{results:base.Товары}}];
  const changed=await reader.refresh(report());
  assert.equal(changed.orders[0].total,169);
  assert.equal(changed.orders[0].id,one.orders[0].id);
  current+=301000;
  opts.rows=[];
  const gone=await reader.refresh(report());
  assert.equal(gone.direct.count,0);assert.equal(gone.orders.length,1);
});

test('Неоднозначный партнёр, чужая пара ссылок и пагинация не ослабляют фильтр',async t=>{
  for(const body of [{value:[base,base]},{value:[{Description:'Розничный клиент',Ref_Key:party,DeletionMark:false,Партнер_Key:outside}]},
    {value:[],'@odata.nextLink':'https://example.invalid/unsafe'}]){
    const calls=fake(t,{respond:c=>c.entity==='Catalog_Контрагенты'?{body}:null});
    const result=await create(env,{clock:()=>now}).refresh(report());
    assert.equal(result.direct.state,'unavailable');
    assert.deepEqual(result.orders,[old]);assert.equal(calls.length,2);
    t.mock.restoreAll();
  }
});

test('Рабочие GET нельзя выполнить в training или без сведений об исключениях. После 429 выдерживаем час',async t=>{
  const calls=fake(t,{respond:()=>({status:429,body:{error:'Внутренний комментарий'}})});
  let current=now;
  const reader=create(env,{clock:()=>current});
  const training=await create({...env,SHADOW_MODE:'training'}).refresh(report());
  assert.equal(training.direct.state,'disabled');
  await create({...env,SHADOW_ONEC_URL:'http://example.invalid'}).refresh(report());
  await reader.refresh(report({excludedCount:null}));
  assert.equal(calls.length,0);
  const result=await reader.refresh(report());
  assert.equal(result.direct.state,'unavailable');assert.deepEqual(result.orders,[old]);
  assert.doesNotMatch(JSON.stringify(result),/Внутренний|fixture/);
  current+=59*60000;
  await reader.refresh(report());
  assert.equal(calls.length,1);
  current+=61000;
  await reader.refresh(report());
  assert.equal(calls.length,2);
});

test('Архивные менеджеры дочитываются постранично в пределах лимита. Название без однозначной связки не назначает пользователя сайта',async t=>{
  let current=now;
  const unrelated=randomUUID(),first=Array.from({length:1000},()=>({Ref_Key:unrelated,Менеджер_Key:manager}));
  const calls=fake(t,{rows:[],respond:c=>c.top===1000?
    {body:{value:c.skip?[{Ref_Key:legacy,Менеджер_Key:manager}]:first}}:null});
  const reader=create(env,{clock:()=>current}),source=report({managers:[]});
  const one=await reader.refresh(source);
  assert.equal(one.direct.managerCount,1);
  assert.equal(one.orders.length,1);
  assert.equal(calls.some(c=>c.entity==='Catalog_Пользователи'),true);
  current+=301000;
  const two=await reader.refresh(source);
  assert.equal(two.direct.managerCount,1);
  assert.equal(two.orders[0].manager,'Иванов Пётр');
  assert.equal(two.orders[0].managerId,null);
  assert.equal(two.orders[0].managerRef,manager);
  current+=301000;
  const kept=await reader.refresh(source);
  assert.equal(kept.orders[0].manager,'Иванов Пётр');
  const pages=calls.filter(c=>c.top===1000);
  assert.deepEqual(pages.map(c=>c.skip),[0,1000]);
  assert.equal(pages[0].filter,pages[1].filter);
  assert.equal(calls.filter(c=>c.entity==='Catalog_Пользователи').length,1);
});

test('При наличии исключений новые номера ждут штатного импорта, даже если второй номер уже найден',async t=>{
  fake(t,{rows:[{...base,ДополнительнаяИнформация:'Другой номер '+courier}]});
  const reader=create(env,{clock:()=>now});
  const result=await reader.refresh(report({excludedCount:1}));
  assert.equal(result.direct.state,'ok');
  assert.equal(result.direct.count,0);assert.deepEqual(result.orders.map(o=>o.ref),[legacy]);
});

test('Вложенное продолжение и изменённая между чтениями версия не публикуют неполный заказ',async t=>{
  for(const update of [{'Товары@odata.nextLink':'https://example.invalid/no'}, {DataVersion:'other'}, {Date:'2026-01-02T01:00:01'}, {DeletionMark:true}]){
    const calls=fake(t,{respond:c=>c.fields.includes('Товары')?{body:{value:[{...base,...update}]}}:null});
    const result=await create(env,{clock:()=>now}).refresh(report());
    assert.equal(result.direct.count,0);
    assert.deepEqual(result.orders.map(o=>o.ref),[legacy]);
    assert.ok(calls.every(c=>!c.url.pathname.endsWith('/no')));
    t.mock.restoreAll();
  }
});

test('Состав читается пачками до 6 ссылок. Даже при наплыве заказов запросы короче 2 КБ',async t=>{
  const rows=Array.from({length:50},(_,i)=>({...base,Number:'УТ-'+i,Ref_Key:randomUUID()}));
  const calls=fake(t,{rows});
  let current=now;
  const reader=create(env,{clock:()=>current});
  const first=await reader.refresh(report());
  assert.equal(first.direct.count,48);assert.equal(first.direct.partial,true);assert.equal(first.direct.stage,'orders');
  assert.equal(calls.filter(c=>c.fields.includes('Товары')).length,8);
  assert.ok(calls.every(c=>c.url.search.length<=2000));
  current+=301000;
  const again=await reader.refresh(report());
  assert.equal(again.direct.count,50);assert.equal(again.direct.partial,false);
  assert.equal(calls.filter(c=>c.fields.includes('Товары')).length,9);
});

test('Читаем просроченный импорт до недели лишь при повторном подтверждении из 1С',async t=>{
  const opts={rows:[base]},calls=fake(t,opts);
  let current=now;
  const reader=create(env,{clock:()=>current});
  const initial=await reader.refresh(report());
  current+=3*86400000;
  const delayed=await reader.refresh(report());
  assert.equal(delayed.orders[0].id,initial.orders[0].id);
  assert.equal(delayed.direct.count,1);
  assert.ok(calls.filter(c=>c.top===501).at(-1).filter.includes("Date ge datetime'2026-01-02T01:01:30'"));
  opts.rows=[];
  current+=301000;
  const revoked=await reader.refresh(report());
  assert.equal(revoked.direct.count,0);
  assert.deepEqual(revoked.orders.map(o=>o.ref),[legacy]);
});

test('Пропуск необязательного справочника не скрывает заказы и не раскрывает ответ сервера',async t=>{
  const calls=fake(t,{respond:c=>c.entity==='Catalog_Пользователи'?{status:403,body:{secret:'Служебная ошибка'}}:null});
  let current=now;
  const reader=create(env,{clock:()=>current});
  for(let n=0;n<2;n++){
    const data=await reader.refresh(report({managers:[]}));
    assert.equal(data.direct.count,1);
    assert.equal(data.direct.partial,true);assert.equal(data.direct.stage,'managers');
    assert.equal(data.orders[0].manager,'');
    assert.doesNotMatch(JSON.stringify(data.direct),/Служебная|secret|fixture/);
    current+=301000;
  }
  assert.equal(calls.filter(c=>c.entity==='Catalog_Пользователи').length,1);
});

test('Ошибки обязательных запросов не оставляют вчерашних заказов, виден только этап',async t=>{
  let current=now,fail=false;
  fake(t,{respond:c=>fail&&c.top===501?{status:500,body:{error:'Личные сведения'}}:null});
  const reader=create(env,{clock:()=>current});
  assert.equal((await reader.refresh(report())).direct.count,1);
  current+=301000;fail=true;
  const result=await reader.refresh(report());
  assert.equal(result.direct.state,'unavailable');
  assert.equal(result.direct.stage,'headers');
  assert.equal(result.direct.count,0);
  assert.doesNotMatch(JSON.stringify(result.direct),/Личные|fixture/);
});

test('Свободный текст после номера дома не раскрывает пароль, код, ссылку или заметку',async t=>{
  fake(t,{rows:[{...base,АдресДоставки:'Москва, ул. Тестовая, д. 4, вход с торца, код 1212, пароль двери 2188, https://example.invalid'}]});
  const result=await create(env,{clock:()=>now}).refresh(report());
  assert.equal(result.orders[0].street,'ул. Тестовая, д. 4');
  assert.doesNotMatch(JSON.stringify(result.orders),/торца|1212|2188|example\.invalid/);
});

const managerOnly=c=>c.entity==='Document_ЗаказКлиента'&&c.fields==='Ref_Key,Менеджер_Key';
const targeted=c=>managerOnly(c)&&c.ids.length>0;
test('После перезапуска при 403 сохраняются только проверенные пары документа и действующего менеджера',async t=>{
  let denied=false;
  const cache=new Map(),source=report({siteRefs:new Set([fresh]),blockedRefs:new Set([fresh])});
  fake(t,{respond:()=>denied?{status:403}:null});
  const restart=(data=source,at=now,settings=env)=>create(settings,{clock:()=>at,cache}).refresh(data);
  const loaded=await restart();
  assert.equal(loaded.siteManagers.get(fresh).managerId,2);
  assert.equal(cache.size,1);
  assert.doesNotMatch(JSON.stringify([...cache]),/example\.invalid|fixture|Менеджер|Иванова|79000000010/);
  denied=true;
  const saved=await restart();
  assert.equal(saved.direct.state,'unavailable');
  assert.equal(saved.direct.cached,2);
  assert.equal(saved.orders.length,1);
  assert.equal(saved.orders[0].managerId,2);
  assert.equal(saved.siteManagers.get(fresh).managerId,2);
  const removed=await restart({...source,managers:[]});
  assert.equal(removed.siteManagers.size,0);
  assert.equal(removed.orders[0].managerRef,null);
  assert.equal((await restart(report({blockedRefs:new Set([legacy])}))).orders[0].managerRef,null);
  assert.equal((await restart(source,now+3*86400000)).siteManagers.size,0);
  assert.equal((await restart(source,now,{...env,SHADOW_ONEC_USER:'other'})).siteManagers.size,0);
});
test('Снятие назначения в 1С не позволяет восстановить старую привязку из хранилища',async t=>{
  const cache=new Map();
  let pass=0;
  fake(t,{rows:[],respond:c=>pass===2?{status:403}:pass&&managerOnly(c)?
    {body:{value:[{Ref_Key:legacy,Менеджер_Key:null}]}}:null});
  for(const expected of [manager,null,null]){
    const result=await create(env,{clock:()=>now+pass*300000,cache}).refresh(report());
    assert.equal(result.orders[0].managerRef,expected);
    pass++;
  }
});
test('Менеджеры заказов сайта читаются по точной связи без импорта документов и обращений по платёжным ссылкам',async t=>{
  const previous=randomUUID(),extra=randomUUID(),payment=randomUUID();
  const source=report({siteRefs:new Set([fresh,previous,extra]),
    blockedRefs:new Set([fresh,previous,extra,payment])});
  const calls=fake(t,{rows:[{...base,НомерПоДаннымКлиента:'KM-118'}],respond:c=>{
    if(!managerOnly(c))return null;
    const ids=targeted(c)?c.ids:[legacy,previous,payment];
    return {body:{value:ids.map(Ref_Key=>({Ref_Key,Менеджер_Key:manager}))}};
  }});
  const data=await create(env,{clock:()=>now}).refresh(source);
  assert.equal(data.direct.count,0);
  assert.equal(data.direct.managerCount,1);
  assert.equal(data.orders.length,1);
  assert.equal(data.exactManagers.size,0);
  assert.equal(data.siteManagers.size,3);
  for(const id of [fresh,previous,extra])assert.deepEqual(data.siteManagers.get(id),
    {managerRef:manager,managerId:2,manager:'Менеджер'});
  assert.equal(data.siteManagers.has(payment),false);
  assert.equal(calls.filter(c=>c.fields.includes('Товары')).length,0);
  checkTargets(calls,[{ref:extra}]);
});
function archivedRows(n){
  return Array.from({length:n},(_,i)=>({...old,id:i+20,num:'Архив-'+i,ref:randomUUID(),posted:i%3===2}));
}
function checkTargets(calls,expected){
  const batches=calls.filter(targeted);
  const ids=batches.flatMap(c=>c.ids);
  assert.deepEqual(ids.sort(),expected.map(o=>o.ref).sort());
  for(const c of batches){
    assert.equal(c.options.method,'GET');
    assert.equal(c.options.rejectUnauthorized,true);
    assert.equal(c.url.origin,'https://example.invalid');
    assert.ok(c.ids.length<=12&&c.top<=12&&c.top>=c.ids.length);
    assert.ok(c.url.search.length<=2000);
    assert.equal(c.filter.replace(/[()]/g,''),c.ids.map(id=>"Ref_Key eq guid'"+id+"'").join(' or '));
    assert.deepEqual([...c.url.searchParams.keys()].sort(),['$filter','$format','$select','$top']);
  }
  return batches;
}
test('Десять пропусков в архиве — один GET только за ссылками менеджеров, без импорта снятых и чужих документов',async t=>{
  const missing=archivedRows(10),blocked=randomUUID();
  const rows=[...missing.map(o=>o.ref),blocked,outside].map((Ref_Key,i)=>({...base,Ref_Key,...[
    {Posted:false},{DeletionMark:true},{Партнер_Key:outside,Контрагент_Key:outside}
  ][i%3]}));
  const source=report({orders:[old,...missing],blockedRefs:new Set([blocked])});
  const calls=fake(t,{rows,respond:c=>targeted(c)?{body:{value:c.ids.map(Ref_Key=>({
    Ref_Key,Менеджер_Key:manager.toUpperCase(),Комментарий:'Закрытые сведения',АдресДоставки:'Дополнительный адрес',
    СуммаДокумента:9999,Товары:base.Товары,Posted:true
  }))}}:null});
  const data=await create(env,{clock:()=>now}).refresh(source);
  assert.equal(checkTargets(calls,missing).length,1);
  assert.equal(calls.filter(c=>c.fields.includes('Товары')).length,0);
  assert.equal(data.direct.count,0);
  assert.equal(data.direct.managerCount,11);
  assert.deepEqual(data.orders,source.orders.map(o=>({...o,managerRef:manager,managerId:2,manager:'Менеджер'})));
  assert.doesNotMatch(JSON.stringify(data),/Закрытые сведения|Дополнительный адрес|9999\.00|fixture-password/);
  assert.equal(source.orders.every(o=>o.managerRef===null),true);
  const normal=calls.find(c=>managerOnly(c)&&!targeted(c));
  assert.match(normal.filter,/DeletionMark eq false and Posted eq true/);
  assert.match(normal.filter,/Партнер_Key eq guid'.*' or Контрагент_Key eq guid'/);
});

test('Двадцать четыре заказа обогащаются за две пачки и не перечитываются через пять минут',async t=>{
  let current=now;
  const orders=archivedRows(24);
  const calls=fake(t,{rows:[],respond:c=>managerOnly(c)?{body:{value:c.ids.map(Ref_Key=>({Ref_Key,Менеджер_Key:manager}))}}:null});
  const reader=create(env,{clock:()=>current}),source=report({orders});
  const data=await reader.refresh(source);
  assert.equal(data.direct.count,0);assert.equal(data.direct.managerCount,24);
  assert.equal(checkTargets(calls,orders).length,2);
  current+=301000;
  const next=await reader.refresh(source);
  assert.deepEqual(next.orders,data.orders);
  assert.equal(calls.filter(targeted).length,2);
  assert.ok(calls.length<=18);
});

test('Отказ в адресном чтении не отменяет доступную часть архива и новые заказы',async t=>{
  const orders=archivedRows(2);
  const calls=fake(t,{respond:c=>targeted(c)?{status:403,body:{message:'Личный комментарий 1С'}}:null});
  const data=await create(env,{clock:()=>now}).refresh(report({orders:[old,...orders]}));
  assert.equal(checkTargets(calls,orders).length,1);
  assert.equal(data.direct.count,1);
  assert.equal(data.direct.state,'ok');
  assert.equal(data.direct.partial,true);
  assert.equal(data.orders.length,4);
  assert.ok(data.orders.some(o=>o.ref===fresh&&o.managerRef===manager));
  assert.ok(data.orders.some(o=>o.ref===legacy&&o.managerRef===manager));
  for(const row of orders)assert.deepEqual(data.orders.find(o=>o.ref===row.ref),row);
  assert.doesNotMatch(JSON.stringify(data),/Личный комментарий|fixture-password|example\.invalid/);
});

test('Чужая ссылка в ответе по GUID не назначает менеджера и не создаёт заказ',async t=>{
  const orders=archivedRows(1);
  const calls=fake(t,{rows:[],respond:c=>targeted(c)?
    {body:{value:[{Ref_Key:outside,Менеджер_Key:manager,Комментарий:'Внутренняя запись'}]}}:null});
  const result=await create(env,{clock:()=>now}).refresh(report({orders}));
  assert.equal(checkTargets(calls,orders).length,1);
  assert.equal(result.direct.count,0);
  assert.deepEqual(result.orders,orders);
  assert.equal(result.direct.managerCount,0);
  assert.doesNotMatch(JSON.stringify(result),/Внутренняя запись/);
});

test('Суточный обход заново проверяет пропавшую связь, заменяет прежнего менеджера и снимает пустую ссылку',async t=>{
  const nextManager=randomUUID();
  const source=report();
  source.managers.push({id:3,ref:nextManager,name:'Другой менеджер'});
  let current=now;
  const calls=fake(t,{rows:[],respond:c=>{
    if(!managerOnly(c))return null;
    const day=Math.floor((current-now)/86400000);
    if(!targeted(c))return {body:{value:day===0?[{Ref_Key:legacy,Менеджер_Key:manager}]:[]}};
    return {body:{value:[{Ref_Key:legacy,Менеджер_Key:day===1?nextManager:'00000000-0000-0000-0000-000000000000'}]}};
  }});
  const reader=create(env,{clock:()=>current});
  const first=await reader.refresh(source);
  assert.equal(first.orders[0].managerRef,manager);
  assert.equal(calls.filter(targeted).length,0);
  current+=86401000;
  const second=await reader.refresh(source);
  assert.equal(second.orders[0].managerRef,nextManager);
  assert.equal(second.orders[0].managerId,3);
  current+=86401000;
  const third=await reader.refresh(source);
  assert.equal(third.orders[0].managerRef,null);
  assert.equal(third.orders[0].managerId,null);
  assert.equal(third.orders[0].manager,'');
  assert.equal(calls.filter(targeted).length,2);
});

test('Приоритет свежих заказов сохраняется при нехватке резерва на поиск менеджеров',async t=>{
  const orders=archivedRows(24),products=Array.from({length:36},()=>randomUUID());
  const rows=Array.from({length:48},(_,i)=>({...base,Ref_Key:randomUUID(),Number:'Новый-'+i,
    Товары:[{...base.Товары[0],Номенклатура_Key:products[i%products.length]}]}));
  const calls=fake(t,{rows,respond:c=>{
    if(c.entity==='Catalog_Номенклатура')return {body:{value:c.ids.map(Ref_Key=>({Ref_Key,Description:'Корм',Артикул:'Тест'}))}};
    if(managerOnly(c))return {body:{value:c.ids.map(Ref_Key=>({Ref_Key,Менеджер_Key:manager}))}};
  }});
  const source=report({orders});
  let current=now;
  const reader=create(env,{clock:()=>current});
  const first=await reader.refresh(source);
  assert.equal(first.direct.count,48);
  assert.equal(first.orders.length,72);
  assert.ok(first.orders.filter(o=>o.id<0).every(o=>o.lines[0].name==='Корм'&&o.managerRef===manager));
  assert.ok(calls.length<=18);
  assert.ok(calls.filter(targeted).length<=1);
  current+=301000;
  const second=await reader.refresh(source);
  assert.equal(second.direct.count,48);
  assert.equal(second.direct.managerCount,72);
  assert.equal(second.orders.length,72);
  assert.equal(checkTargets(calls,orders).length,2);
});

test('Получение и оплата из заголовка той же версии документа не требуют отдельного чтения',async t=>{
  const fields={СпособДоставки:'',СпособДоставки25:'НашимиСилами',ТребуетсяДоставка:true,ФормаОплаты:'Наличная',ДатаОтгрузки:'2026-01-03T00:00:00'};
  const calls=fake(t,{respond:c=>{
    if(c.entity!=='Document_ЗаказКлиента'||c.fields==='Ref_Key,Менеджер_Key')return;
    return {body:{value:[c.fields.includes('Товары')?base:{...base,...fields}]}};
  }});
  const result=await create(env,{clock:()=>now}).refresh(report());
  const first=result.orders.find(o=>o.ref===fresh);
  assert.deepEqual(first.details,{method:'courier',paymentLabel:'Наличная'});
  assert.equal(first.shipDate,'2026-01-03');
  assert.equal(first.payment,null);
  assert.equal(calls.length,8);
  const headers=calls.filter(c=>c.entity==='Document_ЗаказКлиента'&&c.top===501);
  assert.equal(headers.length,1);
  for(const key of Object.keys(fields))assert.ok(headers[0].fields.split(',').includes(key));
  assert.ok(calls.every(c=>c.url.search.length<=2000));
});
