const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {composeAddress}=require('../src/checkout');
const {resolve,pointChoices,pointAddress}=require('../src/onec/retailDelivery');
const {eligible,isPointIssue}=require('../src/onec/deliveryPoints');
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
 const query=async(k,f,filter,top,order,skip)=>{
  if(k==='Catalog_ЗоныДоставки')return zones;
  if(k==='Document_ЗаказКлиента'){
   assert.ok([m.partner,m.party,m.warehouse].every(key=>filter.includes(key)));
   return filter.includes('ТочкаДоставки_Key')?historic:sales;
  }
  assert.equal(k,'Catalog_ТочкиДоставки');
  if(filter.includes(wh.Ref_Key))return [wh];
  if(filter.includes('cast(')){
   assert.ok(filter.includes(m.partner));
   return directory.slice(skip,skip+top);
  }
  return directory.filter(p=>filter.includes(p.Ref_Key));
 };
 const marks=new Map();
 const db={async query(sql,[partner,hash,point,expected]){
  assert.equal(partner,m.partner);
  assert.match(hash,/^[a-f0-9]{64}$/);
  if(sql.startsWith('SELECT'))return {rows:marks.has(hash)?[{point:marks.get(hash)}]:[]};
  if(sql.startsWith('UPDATE')&&marks.get(hash)!==expected)return {rowCount:0};
  marks.set(hash,point||null);
  return {rowCount:1};
 }};
 const writer={beforeInsert:async()=>{},insert:async body=>directory.push({...body,DeletionMark:false,Ref_Key:id()})};
 const run=(w=writer)=>resolve(db,d,m,query,w,{});
 const choices=(read=query)=>pointChoices(db,{details:d},m,read);
 return {run,wh,sales,zones,zone,d,directory,historic,writer,marks,choices,m,query};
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
test('Одна активная точка среди отключённых в любом порядке. Только отключённые не допускают создания',async()=>{
 const {run,directory,marks,choices}=setup();
 const first=await run();
 directory.push({...directory[1],Ref_Key:id(),НеИспользуется:true});
 for(let n=0;n<2;n++){
  directory.reverse();
  assert.equal((await run()).ТочкаДоставки_Key,first.ТочкаДоставки_Key);
 }
 directory[1].НеИспользуется=true;
 await assert.rejects(run(),e=>isPointIssue(e.message)&&/отключена/.test(e.message));
 await assert.rejects(choices(),/отключена/);
 assert.equal(directory.length,3);
 directory[2].НеИспользуется=false;
 assert.equal((await run(null)).ТочкаДоставки_Key,directory[2].Ref_Key);
 assert.deepEqual([...marks.values()],[first.ТочкаДоставки_Key]);
 assert.equal((await run()).ТочкаДоставки_Key,directory[2].Ref_Key);
 assert.deepEqual([...marks.values()],[directory[2].Ref_Key]);
 directory[2].Ref_Key=id();
 await assert.rejects(run(),/точку доставки/);
});
test('Только явный выбор различимых действующих точек, повторная проверка в очереди и защита привязки',async()=>{
 const {run,directory,choices,marks,m,zones}=setup();
 await run();
 marks.clear();
 const other={...directory[1],Ref_Key:id(),ОсновнаяТочка:true,Description:'Чужой контакт',ЗонаДоставки_Key:zones[3].Ref_Key};
 directory.push(other,{...other,Ref_Key:id(),НеИспользуется:true});
 assert.equal(isPointIssue('В 1С несколько точек по адресу или точка отключена. Проверьте справочник'),true);
 assert.equal(isPointIssue('Другая ошибка'),false);
 await assert.rejects(run(),e=>isPointIssue(e.message)&&/несколько точек/.test(e.message));
 const options=await choices();
 assert.equal(options.length,2);
 assert.equal(marks.size,0);
 assert.notEqual(options[0].label,options[1].label);
 assert.doesNotMatch(JSON.stringify(options),/Чужой контакт|Получатель|0012/);
 const choice=options.find(o=>o.label.includes('Тверь')).value;
 assert.match(choice,/^[a-f0-9]{64}$/);
 m.pointChoice='0'.repeat(64);
 await assert.rejects(run(),e=>isPointIssue(e.message));
 m.pointChoice=choice;
 other.ЗонаДоставки_Key=zones[0].Ref_Key;
 await assert.rejects(run(),e=>isPointIssue(e.message));
 other.ЗонаДоставки_Key=zones[3].Ref_Key;
 other.НеИспользуется=true;
 await assert.rejects(run(),e=>isPointIssue(e.message));
 other.НеИспользуется=false;
 assert.equal(marks.size,0);
 directory.reverse();
 assert.equal((await run()).ТочкаДоставки_Key,other.Ref_Key);
 assert.deepEqual([...marks.values()],[other.Ref_Key]);
 m.pointChoice=options.find(o=>o.value!==choice).value;
 await assert.rejects(run(),e=>isPointIssue(e.message));
 assert.deepEqual([...marks.values()],[other.Ref_Key]);
 assert.equal(directory.length,4);
});
test('Выбор не разрешает создавать исчезнувшую точку или искать её по другому адресу',async()=>{
 const {run,directory,choices,marks,m,d}=setup();
 await run();
 marks.clear();
 m.pointChoice=(await choices())[0].value;
 d.addr.flat='30';
 d.address=composeAddress(d.addr);
 await assert.rejects(run(),e=>isPointIssue(e.message));
 d.addr.flat='7';
 d.address=composeAddress(d.addr);
 directory.pop();
 await assert.rejects(run(),e=>isPointIssue(e.message));
 assert.equal(directory.length,1);
 assert.equal(marks.size,0);
});
test('Совпадения на разных страницах с одинаковым началом GUID и общей зоной различимы',async()=>{
 const {run,directory,marks,choices}=setup();
 await run();
 marks.clear();
 const point=directory[1];
 while(directory.length<2000)directory.push({...directory[0],Ref_Key:id()});
 const second={...point,Ref_Key:point.Ref_Key.slice(0,-1)+(point.Ref_Key.endsWith('1')?'2':'1')};
 directory.push(second);
 await assert.rejects(run(),/несколько точек/);
 const options=await choices();
 assert.equal(new Set(options.map(o=>o.label)).size,2);
 second.НеИспользуется=true;
 assert.equal((await run()).ТочкаДоставки_Key,point.Ref_Key);
});
test('Вариант с повреждённым адресом исключён. Сбой чтения не считается ошибкой полей',async()=>{
 const {run,directory,marks,m,choices,query}=setup();
 const first=await run();
 marks.clear();
 const invalid={...directory[1],Ref_Key:id(),АдресЗначение:'{}'};
 directory.unshift(invalid);
 await assert.rejects(run(),/несколько точек/);
 const list=await choices();
 assert.equal(list.length,1);
 assert.match(list[0].label,new RegExp(first.ТочкаДоставки_Key.slice(0,8)));
 invalid.АдресЗначение=directory[2].АдресЗначение;
 invalid.АдресЗначенияПолей={};
 assert.deepEqual(await choices(),list);
 await assert.rejects(choices(async(k,f,filter,...rest)=>{
  if(filter.includes(invalid.Ref_Key))throw Error('network');
  return query(k,f,filter,...rest);
 }),/network/);
 assert.equal(marks.size,0);
 m.pointChoice=list[0].value;
 assert.equal((await run()).ТочкаДоставки_Key,first.ТочкаДоставки_Key);
});
test('Привязка точки относится к городу, дому и квартире независимо от подъезда или домофона',()=>{
 const {d}=setup();
 const original=pointAddress(d);
 assert.match(original,/^[a-f0-9]{64}$/);
 assert.equal(pointAddress({...d,addr:{...d.addr,city:'ТЕСТ',entrance:'6',intercom:''}}),original);
 assert.notEqual(pointAddress({...d,addr:{...d.addr,flat:'30'}}),original);
 assert.notEqual(pointAddress({...d,addr:{...d.addr,city:'Другой'}}),original);
});
