const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {composeAddress}=require('../src/checkout');
const {resolve}=require('../src/onec/retailDelivery');
const {eligible}=require('../src/onec/deliveryPoints');
const {zero}=require('../src/onec/identity');

function setup(orderWarehouse='Варшавка'){
 const m={partner:id(),party:id(),warehouse:id()};
 const addr={city:'Тест',street:'ул. "А & Б", 8к2',flat:'7',entrance:'5',intercom:'0012'};
 const d={addr,address:composeAddress(addr),orderWarehouse,method:'courier',delivery:{zoneId:'z',matched:true,warehouse:'Москва'},
  delivery_price:0,payment:'qr',date:'2030-01-01',name:'Получатель',phone:'123',addr_note:'Звонить'};
 const zones=['Москва','СПБ','Краснодар','Тверь'].map(Description=>({Ref_Key:id(),Description,IsFolder:false}));
 const zone=zones.find(z=>z.Description===(orderWarehouse==='Варшавка'?'Москва':orderWarehouse)).Ref_Key;
 const wh={Ref_Key:id(),Owner:m.warehouse,Owner_Type:'StandardODATA.Catalog_Склады',НеИспользуется:false};
 const row={Склад_Key:m.warehouse,ВидПланированияДоставки:'ТекущимДокументом',СпособУказанияДоставки:'НаВесьДокумент',
  СкладыСведенияДоставки:[{Склад_Key:m.warehouse,ТочкаСклада_Key:wh.Ref_Key,ЗонаСклада_Key:zone}],
  АдресДоставкиЗначение:JSON.stringify({version:5,type:'Адрес',addressType:'Тип адреса'})};
 const directory=[{Ref_Key:id(),Owner:m.partner,Owner_Type:'StandardODATA.Catalog_Партнеры',НеИспользуется:false,DeletionMark:false,Адрес:'Другой адрес'}];
 const historic=[],sales=[row,structuredClone(row)];
 const query=async(k,f,filter)=>{
  if(k==='Catalog_ЗоныДоставки')return zones;
  if(k==='Document_ЗаказКлиента'){
   assert.ok([m.partner,m.party,m.warehouse].every(key=>filter.includes(key)));
   return filter.includes('ТочкаДоставки_Key')?historic:sales;
  }
  assert.equal(k,'Catalog_ТочкиДоставки');
  if(filter.includes(wh.Ref_Key))return [wh];
  if(filter.includes('cast(')){
   assert.ok(filter.includes(m.partner));
   return directory;
  }
  return directory.filter(p=>filter.includes(p.Ref_Key));
 };
 const marks=new Map();
 const db={async query(sql,[partner,hash,point]){
  assert.equal(partner,m.partner);
  assert.match(hash,/^[a-f0-9]{64}$/);
  if(sql.startsWith('SELECT'))return {rows:marks.has(hash)?[{point:marks.get(hash)}]:[]};
  marks.set(hash,point||null);
  return {rowCount:1};
 }};
 const writer={beforeInsert:async()=>{},insert:async body=>directory.push({...body,DeletionMark:false,Ref_Key:id()})};
 const run=(w=writer)=>resolve(db,d,m,query,w,{});
 return {run,wh,sales,zones,zone,d,directory,historic,writer,marks};
}
for(const key of ['Варшавка','СПБ','Краснодар'])test('Зона по складу заказа · '+key,async()=>{
 const {run,directory,zone,d,wh,marks}=setup(key);
 const doc=await run();
 assert.equal(doc.ЗонаДоставки_Key,zone);
 assert.equal(doc.СкладыСведенияДоставки[0].ТочкаСклада_Key,wh.Ref_Key);
 const point=directory[1];
 assert.equal(point.ЗонаДоставки_Key,zone);
 assert.equal(point.ОсновнаяТочка,false);
 assert.match(point.АдресЗначенияПолей,/&quot;А &amp; Б&quot;/);
 assert.equal(JSON.parse(point.АдресЗначение).value,point.Адрес);
 assert.doesNotMatch(JSON.stringify(point),/Звонить|0012|Получатель|подъезд/);
 d.addr.entrance='1';
 d.addr.city='ТЕСТ';
 d.address=composeAddress(d.addr);
 assert.equal((await run()).ТочкаДоставки_Key,point.Ref_Key);
 d.addr.flat='8';
 d.address=composeAddress(d.addr);
 assert.notEqual((await run()).ТочкаДоставки_Key,point.Ref_Key);
 assert.equal(marks.size,2);
});
test('Вне рейса нужна явная привязка склада и автор заказа из базы',()=>{
 const {d}=setup();
 d.delivery={matched:false,zoneId:''};
 assert.equal(eligible(d),false);
 assert.equal(eligible({...d,created_by:1}),false);
 assert.equal(eligible(d,1),true);
 assert.equal(eligible({...d,orderWarehouse:null},1),false);
 assert.equal(eligible({...d,delivery_price:null},1),false);
 assert.equal(eligible({...d,address:'Другой адрес'},1),false);
});
test('Дополнительная информация относится к заказу и обновляется без дублирования текста',async()=>{
 const {run,d,directory}=setup();
 d.addr={city:'Московская область, ТСН Пример-2',street:'Цветочная улица, 11'};
 Object.assign(d,{address:composeAddress(d.addr),date:'2026-12-23',name:'Тестовая Анна',phone:'+79000000001',
  addr_note:'',for_other:true,buyer:{name:'Заказчик',phone:'+79000000002'}});
 const first=await run();
 assert.equal(first.ДополнительнаяИнформацияПоДоставке,
  'Курьером · Московская область, ТСН Пример-2, Цветочная улица, 11\nКогда: СР, 23 дек\nТестовая Анна, +79000000001\nОплата: QR при получении');
 Object.assign(d,{payment:'cash',date:'2026-12-24',slot:'10:00–14:00',name:'Другой Получатель',phone:'+79000000003',addr_note:'Вход со двора'});
 const edited=await run();
 assert.equal(edited.ТочкаДоставки_Key,first.ТочкаДоставки_Key);
 assert.equal(edited.ДополнительнаяИнформацияПоДоставке,
  'Курьером · '+d.address+'\nКогда: ЧТ, 24 дек, 10:00–14:00\nДругой Получатель, +79000000003\nОплата: Наличными при получении\nДля курьера: Вход со двора');
 assert.equal((await run()).ДополнительнаяИнформацияПоДоставке,edited.ДополнительнаяИнформацияПоДоставке);
 assert.doesNotMatch(JSON.stringify(directory),/Тестовая Анна|Получатель|7900000000|Вход со двора|Когда:|К получению|Оплата:|₽/);
});
test('QR или наличные оставляет курьеру возможность принять оплату даже с привязкой 1С',async()=>{
 const {run,d}=setup();
 Object.assign(d,{payment:'qr_cash',onecPaymentForm:'СистемаБыстрыхПлатежей'});
 const info=(await run()).ДополнительнаяИнформацияПоДоставке;
 assert.match(info,/Оплата: QR или наличные при получении/);
 assert.doesNotMatch(info,/не принимайте|К получению|₽|СистемаБыстрыхПлатежей/);
});
test('Для собственных способов инструкцию курьеру определяет условие выдачи, а не форма 1С',async()=>{
 const {run,d}=setup();
 Object.assign(d,{payment:'custom_r_1234567890abcdef',paymentLabel:'Терминал курьера',onecPaymentForm:'Безналичная'});
 const collect=(await run()).ДополнительнаяИнформацияПоДоставке;
 assert.match(collect,/Оплата: Терминал курьера/);
 assert.doesNotMatch(collect,/не принимайте|custom_r_|Безналичная/);
 Object.assign(d,{payment:'custom_p_1234567890abcdef',paymentLabel:'Перевод заранее'});
 const prepaid=(await run()).ДополнительнаяИнформацияПоДоставке;
 assert.match(prepaid,/Оплата: Перевод заранее\nПеред выдачей проверьте оплату у менеджера/);
 assert.match(prepaid,/Деньги при доставке не принимайте/);
 assert.doesNotMatch(prepaid,/custom_p_|Безналичная/);
});
test('Оплата по ссылке не поручает курьеру получить сумму заказа',async()=>{
 const {run,d,directory}=setup();
 d.payment='online';
 const info=(await run()).ДополнительнаяИнформацияПоДоставке;
 assert.match(info,/Оплата: По ссылке\nПеред выдачей проверьте оплату у менеджера/);
 assert.match(info,/Деньги при доставке не принимайте/);
 assert.doesNotMatch(info,/К получению|Сумма заказа|₽|оплач[её]н/i);
 assert.doesNotMatch(JSON.stringify(directory),/Сумма заказа|Онлайн|₽/);
});
test('Сохраняем действующую зону. При пустой зоне проверяем историю и склад',async()=>{
 const {run,directory,historic,zones,zone}=setup();
 await run();
 const point=directory[1],local=zones[3].Ref_Key;
 point.ЗонаДоставки_Key=local;
 const actual=await run(null);
 assert.equal(actual.ЗонаДоставки_Key,local);
 assert.equal(actual.СкладыСведенияДоставки[0].ЗонаСклада_Key,zone);
 point.ЗонаДоставки_Key=zero;
 assert.equal((await run()).ЗонаДоставки_Key,zone);
 historic.push({ЗонаДоставки_Key:local});
 assert.equal((await run()).ЗонаДоставки_Key,local);
 assert.equal(point.ЗонаДоставки_Key,zero);
 historic.push({ЗонаДоставки_Key:zone});
 await assert.rejects(run(),/разные зоны/);
 assert.equal(directory.length,2);
});
test('Противоречивый справочник или история не приводят к новой записи',async()=>{
 const {run,wh,sales,directory,marks}=setup();
 wh.НеИспользуется=true;
 await assert.rejects(run(),/склада/);
 wh.НеИспользуется=false;
 sales[1].СкладыСведенияДоставки[0].ТочкаСклада_Key=id();
 await assert.rejects(run(),/склада/);
 assert.equal(marks.size,0);
 sales[1]=sales[0];
 await run();
 directory.push({...directory[1],Ref_Key:id()});
 await assert.rejects(run(),/несколько точек/);
 directory.pop();
 directory[1].НеИспользуется=true;
 await assert.rejects(run(),/отключена/);
 directory[1].НеИспользуется=false;
 directory[1].АдресЗначение='{}';
 await assert.rejects(run(),/точку доставки/);
 directory[1].Owner=id();
 await assert.rejects(run(),/точку доставки/);
 assert.equal(directory.length,2);
});
test('Без подтверждения записи повторный POST запрещён даже при новом запуске',async()=>{
 const {run,marks,directory,writer,d}=setup();
 assert.equal(eligible({...d,delivery_price:50}),false);
 assert.equal(eligible({...d,delivery:{matched:true}}),false);
 assert.equal(eligible({...d,address:'не совпадает'}),false);
 await assert.rejects(run({...writer,beforeInsert:async()=>{throw Error('ордер')}}),/ордер/);
 assert.equal(marks.size,0);
 await assert.rejects(run({...writer,insert:async()=>{throw Error('timeout')}}),/не подтверждено/);
 await assert.rejects(run(),/Повторная запись/);
 assert.equal(directory.length,1);
 assert.equal(marks.size,1);
});
