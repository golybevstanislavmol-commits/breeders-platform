const {configuration}=require('./metadata');
const {read,condition}=require('./audit');
const {prepareOrder}=require('./orderFields');
const {onReceipt,PAYMENTS,validOnecForm,hasSavedCustomPayment,isCustomPayment}=require('../paymentMethods');
const {load}=require('./simulator');
const intake=require('./intake');
const {createHash}=require('node:crypto');

const entity='Document_ЗаказКлиента';
const warehouse=require('./warehouse');
class Stop extends Error {}
function check(ok,message,flags){if(!ok)throw Object.assign(new Stop(message),flags)}
function checkWarehouse(state,key){
 if(state!=='clear')throw Object.assign(new Stop(warehouse.reason(state)||warehouse.reason('unknown')),
  {warehouse:state==='locked'?'locked':'unknown',ref:key});
}
const {guid,lineKey,stockKey,zero}=require('./identity');
const supply=require('./orderSupply');
const series=require('./orderSeries');
const lineStatus=require('./lineStatus');
function fingerprint(o){
 const values=[o.user_id,o.items,o.total,o.points_used,o.details,o.comment];
 // У ранее созданных заказов сохраняем исходный отпечаток очереди.
 if(o.onec_manager_id)values.push(o.onec_manager_id,o.onec_manager_ref);
 return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
async function request(path,method='GET',data,etag){
 if(require('../config').isPreview(process.env))throw new Stop('Обмен 1С на тестовом стенде отключён.');
 const {url,authorization}=configuration(process.env);
 const r=await fetch(new URL(path,url),{method,redirect:'error',signal:AbortSignal.timeout(25000),
  headers:{...(etag?{'If-Match':etag}:{}),Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},
  body:data?JSON.stringify(data):undefined});
 if(!r.ok){await r.body?.cancel();throw new Stop('1С вернула HTTP '+r.status+' при '+method)}
 if(method==='GET')return r.json();
 await r.body?.cancel();
}
async function lookup(external){
 check(/^KM-\d+$/.test(external),'Неверный номер');
 const filter=encodeURIComponent("НомерПоДаннымКлиента eq '"+external+"'");
 const response=await request(entity+'?$format=json&$top=2&$filter='+filter);
 const {value}=response;
 check(Array.isArray(value)&&value.length<=1&&!response['odata.nextLink']&&!response['@odata.nextLink'],
  'В 1С найдено несколько заказов или получен неполный ответ');
 return value[0];
}
const invoice=require('./orderInvoice');
const api={read,invoice:invoice.gateway(request),lookup,createPoint:d=>request('Catalog_ТочкиДоставки?$format=json','POST',d),warehouse:warehouse.inspect,stock:require('./orderStock').stock,create:d=>request(entity+'?$format=json','POST',d),
 patch:(id,d,etag)=>request(entity+"(guid'"+id+"')?$format=json",'PATCH',d,etag),
 post:id=>request(entity+"(guid'"+id+"')/Post()",'POST')};
const one=(rows,msg)=>{check(rows.length===1,msg);return rows[0]};
// Для «Любая» сайт опускает поле, а УТ возвращает пустую строку.
function checkPaymentForm(doc,remote){
 check((doc.ФормаОплаты??'')===(remote.ФормаОплаты??''),'Проверьте форму оплаты заказа в 1С.',{editPayment:true});
}
// Отдельный аргумент есть только у исполнителя очереди, никогда у предпросмотра.
function pointWriter(job,io=api,verifyEdit){
 return {
  async beforeInsert(){
   check(typeof io.createPoint==='function','Нет подключения для создания точки');
   if(job.action==='prepareEdit'){
    const x=await io.lookup(job.doc.НомерПоДаннымКлиента);
    check(x?.Ref_Key===job.ref&&x.Posted&&!x.DeletionMark&&x.DataVersion===job.version&&
     x.Статус==='КОбеспечению'&&same(x,job.doc),'Заказ изменён в 1С. Сверьте его вручную');
    if(verifyEdit){
     checkPaymentForm(job.doc,x);
     await verifyEdit(x.СуммаДокумента);
    }
    checkWarehouse(await io.warehouse(job.ref),job.ref);
   }
  },
  insert:body=>io.createPoint(body)
 };
}
async function draft(db,id,m,env=process.env,query=read,revision=null,resolveClient=null,worker=null){
 const s=await load(db,id,query,revision);
 const retail=m.retail===true;
 if(retail){
  const allowed=s&&intake.retailMap(s.d,env);
  check(!resolveClient&&intake.retail(env)&&s?.o.onec_auto&&allowed&&
   ['partner','party','warehouse'].every(k=>allowed[k]===m[k]),'Изменились настройки розничной продажи');
 }
 check(s&&(s.o.status==='confirmed'||retail&&s.o.status==='new')&&!s.live.limited&&s.live.template,'Проверьте подтверждение, доступ к 1С и соглашение');
 check(retail||s.d.method==='pickup'&&onReceipt(s.d.payment),'Поддерживается самовывоз с оплатой при получении');
 check(s.fields.СкидкиРассчитаны&&s.goods>0,'Проверьте привязки 1С, цены и распределение скидок');
 const a=s.live.template;
 if(retail)check(a.Партнер_Key===m.partner&&a.Контрагент_Key===m.party,'Проверьте соглашение розничного покупателя');
 check([m.warehouse,a.Ref_Key,a.Организация_Key,a.Валюта_Key].every(guid)&&a.ЦенаВключаетНДС,'Проверьте ссылки и соглашение с НДС');
 const catalog=async(name,key,fields)=>one(await query('Catalog_'+name,['Ref_Key',...fields],
  'DeletionMark eq false and '+condition([key],'Ref_Key'),2),'Не найден объект 1С · '+name);
 if(s.d.orderWarehouse)check(intake.warehouseFor(s.d.orderWarehouse,env)===m.warehouse,'Склад заказа изменился. Проверьте привязку к 1С.');
 const wh=await catalog('Склады',m.warehouse,['Description']);
 const now=new Date(Date.now()+10800000).toISOString().slice(0,19);
 check(new Set(s.fields.Товары.map(lineKey)).size===s.lines.length,'Объедините повторяющиеся позиции');
 const rates=JSON.parse(env.ONEC_VAT_RATES||'{}');
 const courier=retail&&s.d.method==='courier';
 if(courier)check(/^\d{4}-\d{2}-\d{2}$/.test(s.d.date)&&s.d.date>=now.slice(0,10),'Сверьте дату доставки');
 let delivery={СпособДоставки:'Самовывоз',ТребуетсяДоставка:false};
 const details={};
 let pickupDivision;
 if(retail&&!revision&&!s.live.duplicate&&require('./orderRouting').moscowPickup(s.d)){
  // У заказов с витрины нет выбранного подразделения. Проверяем также
  // старые черновики и планы до первой попытки записи документа.
  const message='Не удалось однозначно определить подразделение «Москва» в 1С.';
  const unit=one(await query('Catalog_СтруктураПредприятия',['Ref_Key','Description'],
   "DeletionMark eq false and Description eq 'Москва'",2,'',0,true),message);
  check(guid(unit.Ref_Key)&&unit.Description?.trim()==='Москва',message);
  const id=unit.Ref_Key.toLowerCase();
  details.Подразделение_Key=id;
  if(s.d.division?.id!==id)pickupDivision={id,name:'Москва'};
 }else if(s.d.division){
  const id=s.d.division.id;
  check(guid(id),'Выберите подразделение 1С');
  const unit=await catalog('СтруктураПредприятия',id,['Description']);
  check(unit.Ref_Key?.toLowerCase()===id,'Подразделение заказа недоступно в 1С');
  details.Подразделение_Key=id;
 }
 if(!revision&&(retail||s.o.onec_manager_id)){
  const manager=await require('./managerLinks').resolve(db,s.o,query);
  check(manager,'Проверьте привязку менеджера к действующему пользователю 1С в карточке сотрудника');
  Object.assign(details,manager);
 }
 if(retail&&!revision){
  const accounts=await require('./retailBanks').resolve(query,a);
  check(accounts,'Проверьте банковские счета организации и розничного контрагента в 1С');
  Object.assign(details,accounts);
 }
 if(retail&&!courier&&(!revision||revision.details)){
   const point=s.d.pickup_location;
   check(point?.point===s.d.point&&point.address?.trim(),'Проверьте адрес выбранного пункта выдачи');
   delivery.АдресДоставки=[point.city,point.address].filter(Boolean).join(', ');
 }
 // Для правки проведённого документа очередь сохраняет форму исходного заказа.
 if(retail){
  if(isCustomPayment(s.d.payment))check(hasSavedCustomPayment(s.d),'Проверьте название способа оплаты.');
  if(s.d.onecPaymentForm){
   check(validOnecForm(s.d.onecPaymentForm),'Проверьте форму оплаты 1С.');
   details.ФормаОплаты=s.d.onecPaymentForm;
  }
 }else{
  details.ФормаОплаты=s.d.payment==='cash'?'Наличная':'Безналичная';
 }
 const ship=courier?s.d.date+'T00:00:00':now;
 const lines=s.fields.Товары.map((t,i)=>{
  const unit=t.Упаковка_Key,rate=rates[t.СтавкаНДС_Key];
  check([unit,t.Номенклатура_Key,t.СтавкаНДС_Key].every(guid)&&[0,5,7,10,20,22].includes(rate),
   'Проверьте упаковку и настройку ставки НДС · '+s.lines[i].sku+' · '+t.СтавкаНДС_Key);
  return {...t,Склад_Key:m.warehouse,Упаковка_Key:unit,ДатаОтгрузки:ship,
   СуммаНДС:Math.round(t.Сумма*100*rate/(100+rate))/100};
 });
 if(resolveClient){
  check(s.live.duplicate===false&&s.verified,'Проверьте номер заказа и подтверждение телефона');
  Object.assign(m,await resolveClient(s.o));
 }
 check(guid(m.partner)&&guid(m.party),'Проверьте ссылки на клиента');
 const partner=await catalog('Партнеры',m.partner,retail?['Description']:['Description','КонтактнаяИнформация']);
 const party=await catalog('Контрагенты',m.party,['Description','Партнер_Key']);
 const digits=v=>String(v||'').replace(/\D/g,'').slice(-10);
 if(retail){
  check(party.Партнер_Key===m.partner&&[partner,party].every(r=>require('./retailAccount').accountName(r.Description)),
   'Проверьте розничного покупателя и его контрагента');
  const issue=intake.retailContactIssue(s.o);
  check(!issue,issue);
 }else check(party.Партнер_Key===m.partner&&s.verified&&digits(s.phone).length===10&&
  partner.КонтактнаяИнформация.some(c=>digits(c.НомерТелефона)===digits(s.phone)),
  'Проверьте связь плательщика с партнёром и подтверждённый телефон покупателя');
 if(courier){
  if(worker)check(s.live.duplicate===!!revision&&worker.job.hash===fingerprint(revision?worker.original:s.o),
   'Изменены данные или номер заказа в 1С');
  check(Object.hasOwn(PAYMENTS,s.d.payment)||hasSavedCustomPayment(s.d),'Проверьте способ оплаты заказа с доставкой');
  delivery=await require('./retailDelivery').resolve(db,s.d,m,query,worker&&pointWriter(worker.job,worker.io,worker.verifyEdit),
   {createdBy:s.o.created_by});
  check(delivery,'Проверьте точку, зону и склад доставки в 1С');
 }
 const comment=retail?[require('../checkout').detailsText(s.o,{forOnec:true}),
  s.o.points_used?'Списано баллов: '+s.o.points_used:null,
  s.o.comment?'Комментарий: '+s.o.comment:null,
  'Заказ сайта № '+s.external].filter(Boolean).join('\n'):
  [s.external,s.d.point,s.d.payment==='qr'&&PAYMENTS.qr[0],s.o.comment].filter(Boolean).join(' · ');
 const doc=prepareOrder({...s.fields,Date:now,ДатаОтгрузки:ship,Партнер_Key:m.partner,Контрагент_Key:m.party,
  Склад_Key:m.warehouse,Соглашение_Key:a.Ref_Key,Организация_Key:a.Организация_Key,Валюта_Key:a.Валюта_Key,
  ЦенаВключаетНДС:true,НалогообложениеНДС:'ПродажаОблагаетсяНДС',ХозяйственнаяОперация:'РеализацияКлиенту',
  ...details,...delivery,
  Комментарий:comment,Товары:lines,
  ЭтапыГрафикаОплаты:[{LineNumber:1,ВариантОплаты:retail?'КредитПослеОтгрузки':'КредитСдвиг',ВариантОтсчета:retail?'ОтДатыЗаказа':'ОтДатыОтгрузки',
   ДатаОтгрузки:ship,ДатаПлатежа:ship,СуммаПлатежа:s.goods,ПроцентПлатежа:100}]},s.fields);
 const manualNotes=require('./incomingNotes').applyNotes(s.o,doc);
 const offerRounding=Object.fromEntries(lines.flatMap((t,i)=>s.lines[i].offerRemainder?
  [[lineKey(t),{extra:s.lines[i].offerRemainder,rate:rates[t.СтавкаНДС_Key]}]]:[]));
 const gift=lines.find((_,i)=>s.lines[i].offerGiftQty>0);
 return {doc,...(pickupDivision&&{pickupDivision}),...(gift&&{offerGift:lineKey(gift)}),...(Object.keys(offerRounding).length&&{offerRounding}),...(manualNotes&&{manualNotes}),seriesChoices:series.choices(doc,s.o.items),hash:fingerprint(s.o),
  labels:[partner.Description,party.Description,wh.Description],duplicate:s.live.duplicate};
}
const clean=t=>Object.fromEntries(Object.entries(t).filter(([k])=>k!=='Ref_Key'&&!k.includes('@')&&!k.includes('odata.')));
function sameTerms(x,d){
 if(d.ТребуетсяДоставка){
  if(['ТребуетсяДоставка','ТочкаДоставки_Key','ЗонаДоставки_Key','АдресДоставки','СпособДоставки25',
    'СпособУказанияДоставки','ВидПланированияДоставки','ДатаОтгрузки'].some(k=>x[k]!==d[k]))return false;
  const row=x.СкладыСведенияДоставки?.[0],expected=d.СкладыСведенияДоставки?.[0];
  if(x.СкладыСведенияДоставки?.length!==1||!expected||
    ['Склад_Key','ТочкаСклада_Key','ЗонаСклада_Key'].some(k=>row[k]!==expected[k]))return false;
  if(!require('./deliveryPoints').validFields(x.АдресДоставки,x.АдресДоставкиЗначение,x.АдресДоставкиЗначенияПолей))return false;
 }
 return ['НомерПоДаннымКлиента','Партнер_Key','Контрагент_Key','Склад_Key','Соглашение_Key','Организация_Key','Валюта_Key','СуммаДокумента'].every(k=>x[k]===d[k])&&
  x.ЭтапыГрафикаОплаты?.length===1&&x.ЭтапыГрафикаОплаты[0]?.СуммаПлатежа===d.СуммаДокумента;
}
function same(x,d){
 return sameTerms(x,d)&&x.Товары.length===d.Товары.length&&x.Товары.every((t,i)=>lineKey(t)===lineKey(d.Товары[i])&&['ИдентификаторСтроки','Номенклатура_Key','Склад_Key','Количество','КоличествоУпаковок','Цена','СуммаСНДС','СуммаНДС','Отменено'].every(k=>t[k]===d.Товары[i][k]));
}
const noteText=v=>String(v||'').replace(/\r\n/g,'\n');
const normalize=v=>noteText(v).trim();
// Редактор меняет только эти поля шапки, в том числе при неизменном составе.
const deliveryInfo='ДополнительнаяИнформацияПоДоставке';
const header=['Подразделение_Key','Комментарий','АдресДоставки',deliveryInfo,'ДатаОтгрузки',
 'ТочкаДоставки_Key','ЗонаДоставки_Key','АдресДоставкиЗначение','АдресДоставкиЗначенияПолей'];
function sameHeader(x,d,text){
 if(x.ТребуетсяДоставка!==d.ТребуетсяДоставка)return false;
 if(d.ТребуетсяДоставка&&x.ДатаОтгрузки!==d.ДатаОтгрузки)return false;
 if((d.ТребуетсяДоставка||Object.hasOwn(d,deliveryInfo))&&text(x[deliveryInfo])!==text(d[deliveryInfo]))return false;
 if(Object.hasOwn(d,'Комментарий')&&text(x.Комментарий)!==text(d.Комментарий))return false;
 return !Object.hasOwn(d,'АдресДоставки')||normalize(x.АдресДоставки)===normalize(d.АдресДоставки);
}
const cancelled=x=>x.Статус==='Закрыт'&&x.СуммаДокумента===0&&x.Товары.length>0&&x.Товары.every(t=>t.Отменено);
async function exchange(job,save,io=api,onPoll,readOrder,verifyCancel,verifyEdit){
 const {action}=job,external=job.doc.НомерПоДаннымКлиента;
 let doc=job.doc,names=job.names;
 let x=readOrder??await io.lookup(external);
 // Запоминаем наблюдение даже при последующем отказе сверки состава или счёта.
 if(action==='poll')await onPoll?.(x);
 const retail=job.map?.retail===true;
 // Только новые задания розничной очереди. Старые документы остаются на резерве.
 const dispatch=retail&&job.dispatch===true;
 const withSeries=dispatch&&!!job.seriesStatus;
 const choices=job.seriesChoices;
 const verifySeries=(actual,expected)=>{
  if(withSeries)check(series.matches(actual,expected),'Серии товаров в 1С не совпадают с подобранными. Проверьте заказ.');
  if(choices)check(expected.Товары.every((t,i)=>['Сумма','СтавкаНДС_Key'].every(k=>actual.Товары[i]?.[k]===t[k])),
   'Сумма или ставка НДС в строках с сериями отличается от заказа.');
 };
 const checkpoint=dispatch&&job.orderCheckpoint;
 const available=async key=>{
  check(!choices||withSeries,'В этом заказе нет отгрузки с сериями. Выберите автоподбор.',{manualSeries:true});
  let balances=await io.stock(doc,key);
  check(balances.length===doc.Товары.length&&balances.every(b=>[b.free,b.reserved,b.shipping].every(Number.isFinite)&&b.reserved>=0),
   'Неполные данные об остатках в 1С');
  if(dispatch){
   const prior=job.prior,totals=prior?supply.totals(prior):[];
   const own=new Map(prior?.Товары.map((t,i)=>[stockKey(t),totals[i]])||[]);
   const editingOwn=action==='edit'&&key&&key===job.ref&&prior?.Склад_Key===doc.Склад_Key&&
    prior.Товары.every(t=>t.Склад_Key===doc.Склад_Key&&
     (t.Отменено===true||['СоСклада','Отгрузить','КОбеспечению'].includes(t.ВариантОбеспечения)));
   check(balances.every((b,i)=>{
    const before=own.get(stockKey(doc.Товары[i]));
    return b.shipping===(before?.shipping||0)&&b.paperwork===b.shipping&&b.picking===false&&
     b.reserved===(before?.reserved||0)&&b.need===(before?.need||0)&&(!b.reserved||editingOwn);
   }),'Изменились движения заказа 1С. Сверьте отгрузку перед изменением');
   // В остатке уже вычтены все резервы. Возвращаем только подтверждённый
   // резерв этого заказа до округления отрицательного остатка до нуля.
   balances=balances.map(b=>b.reserved?{...b,free:b.free+b.reserved}:b);
  }else check(balances.every(b=>b.shipping===0),'По заказу уже началась отгрузка');
  const prices=!job.editAttempted&&job.offerRounding&&require('./offerRounding')(doc,job.offerRounding,check);
  if(prices)doc=prices.basis;
  if(retail&&!job.editAttempted){
   ({doc,names}=supply.allocate(doc,balances,job.prior,names,check,dispatch,choices));
  }else{
   const totals=supply.totals(doc);
   check(balances.every((b,i)=>dispatch?supply.capacity(b,dispatch)>=(totals[i].shipping||0):b.free+b.reserved>=totals[i].reserved),'Недостаточно свободного товара для резерва');
  }
  if(withSeries&&(choices||doc.Товары.some(t=>!t.Отменено&&t.ВариантОбеспечения==='Отгрузить'))){
   check(job.seriesStatus===14,'Проверьте настройку статуса серий в 1С.');
   let inventory;
   try{inventory=await require('./seriesStock').inventory(doc,key,check,io.read)}
   catch(e){
    if(e instanceof Stop)throw e;
    throw new Stop('Не удалось получить серии из 1С. Проверьте доступ к остаткам и срокам годности.');
   }
   if(job.editAttempted)series.recheck(doc,names,inventory,check);
   else try{
    ({doc,names}=series.allocate(doc,names,inventory,check,job.seriesStatus,undefined,choices));
   }catch(e){
    // Индексы балансов соответствуют исходным строкам, до разбиения на части.
    if(e.manualSeries&&e.seriesKey){
     const balance=balances[job.doc.Товары.findIndex(t=>lineKey(t)===e.seriesKey)];
     if(balance)e.available=supply.capacity(balance,dispatch);
    }
    throw e;
   }
  }
  if(prices)({doc,names}=prices.finish(doc,names));
  if(job.offerGift)check(!doc.Товары.some(t=>!t.Отменено&&lineKey(t)===job.offerGift&&
   t.ВариантОбеспечения==='КОбеспечению'),'На складе недостаточно подарков по акции. Проверьте остатки.');
 };
 if(!x){
  check(action==='create'&&!job.attempted&&!job.ref,'Заказ не найден после попытки отправки. Проверьте номер в 1С перед повтором');
  await available(null);
  await save({attempted:true,doc,names});
  await io.create(doc);
  x=await io.lookup(external);
 }else check(job.ref||job.attempted,'Номер уже занят в 1С');
 const identity=y=>y&&guid(y.Ref_Key)&&(!job.ref||job.ref===y.Ref_Key)&&y.DataVersion&&!y.DeletionMark&&
  ['НомерПоДаннымКлиента','Партнер_Key','Контрагент_Key','Склад_Key'].every(k=>y[k]===doc[k]);
 check(identity(x),'Документ отсутствует или изменена привязка');
 const key=x.Ref_Key;
 if(checkpoint)check(checkpoint.ref===key&&checkpoint.version===x.DataVersion&&x.Posted,
  'Заказ изменился в 1С во время выставления счёта');
 // An order's DataVersion does not track separate warehouse documents.
 const inspect=async()=>{
  try{
   const state=await io.warehouse(key);
   return state==='locked'||state==='clear'?state:'unknown';
  }catch{return 'unknown'}
 };
 const guard=async()=>checkWarehouse(await inspect(),key);
 const verifyInvoice=()=>invoice.verify(io.invoice,x,job.invoice,(ok,msg)=>check(ok,msg,{invoiceChanged:true}));
 const reload=async()=>{
  const y=await io.lookup(external);
  check(identity(y)&&y.Ref_Key===key,'Документ изменён во время обмена');
  return y;
 };
 const unchanged=async()=>check((await reload()).DataVersion===x.DataVersion,'Параллельное изменение в 1С');
 const text=job.manualNotes?noteText:normalize;
 let division=action==='create'?job.pickupDivision:null;
 async function checkDetails(y,afterPost=false){
  if(action!=='create')return;
  if(doc.Менеджер_Key)check(y.Менеджер_Key===doc.Менеджер_Key,'Проверьте поле в созданном заказе 1С · Менеджер');
  if(!job.map?.retail)return;
  if(!afterPost||job.manualNotes)
   check(text(y.Комментарий)===text(doc.Комментарий),'Комментарий в 1С отличается. Проверьте реквизиты заказа');
  if(doc.ТребуетсяДоставка&&Object.hasOwn(doc,deliveryInfo))
   check(text(y[deliveryInfo])===text(doc[deliveryInfo]),'Проверьте дополнительную информацию по доставке в 1С');
  // УТ может уточнить подразделение при создании или проведении.
  // Не посылаем исправляющий PATCH. Новую ссылку проверяем по справочнику.
  if(dispatch){
   const unit=await require('./incomingDivision').resolve(doc,y,io.read);
   if(unit){
    division=unit;
    doc={...doc,Подразделение_Key:unit.id};
   }
  }
  for(const k of ['БанковскийСчет_Key','БанковскийСчетКонтрагента_Key','АдресДоставки'])
   if(doc[k])check(y[k]===doc[k],'Проверьте поле в созданном заказе 1С · '+k.replace('_Key',''));
 }
 await checkDetails(x);
 const modes=(y,d)=>!retail||action==='poll'||y.Товары.every((t,i)=>t.ВариантОбеспечения===d.Товары[i].ВариантОбеспечения);
 if(action==='create')check(same(x,doc)&&modes(x,doc),'Номер занят или состав созданного документа отличается');
 // При правке количества сохраняем ручную инструкцию для курьера.
 // Остальные поля шапки меняются только при правке данных заказа.
 const editing=action==='edit'&&job.revision;
 const editFields=editing?.details?header:editing&&retail&&doc.ТребуетсяДоставка?[deliveryInfo]:[];
 const matches=(y,d)=>same(y,d)&&(!d.Подразделение_Key||y.Подразделение_Key?.toLowerCase()===d.Подразделение_Key.toLowerCase())&&modes(y,d)&&(!editFields.length||sameHeader(y,d,text));
 if(editFields.length&&!checkpoint){
  check(job.prior&&x.Статус==='КОбеспечению'&&(job.editAttempted||
   x.Posted&&job.version===x.DataVersion&&matches(x,job.prior)),'Заказ изменён в 1С. Сверьте его вручную');
 }
 // У смены серии могут совпасть цена, количество и вся шапка документа.
 // После потери ответа сравниваем уже подобранные GUID, не повторяя принятый PATCH.
 const editNeeded=action==='edit'&&(!matches(x,doc)||choices&&!job.editAttempted||withSeries&&!series.matches(x,doc));
 if(editing?.details?.payment==='online')check(verifyEdit,'Проверьте оплату перед изменением заказа.');
 if(verifyEdit){
  check(dispatch&&editing&&job.prior,'Проверьте реквизиты изменения заказа в 1С.');
  checkPaymentForm(job.prior,doc);
  checkPaymentForm(doc,x);
  // Потеря ответа не разрешает заново отправить PATCH. При восстановлении
  // проверяем расчёты уже по фактической сумме документа.
  check(!job.editAttempted||!editNeeded,'Проверьте результат изменения заказа в 1С.');
  if(!editNeeded||checkpoint)await verifyEdit(x.СуммаДокумента);
 }
 let noChanges=false;
 if(action==='cancel'&&job.cancelCheck){
  // Не проводить чужую отмену и не повторять PATCH после потери ответа.
  if(job.cancelAttempted)check(cancelled(x),'Проверьте результат отмены в 1С.');
  else check(!cancelled(x)&&!checkpoint,'Заказ уже закрыт в 1С.',{cancelReview:true});
 }
 if(!checkpoint&&((action==='cancel'&&!cancelled(x))||editNeeded)){
  await guard();
  if(action==='edit'&&job.prior)verifySeries(x,job.prior);
  if(action==='cancel'||job.prior)check(matches(x,job.prior||doc),'Заказ изменён в 1С. Сверьте его вручную');
  check(job.version===x.DataVersion&&x.Статус==='КОбеспечению'&&x.Posted,'Заказ изменён в 1С. Сверьте его вручную');
  if(dispatch)await verifyInvoice();
  if(action==='edit')await available(key);
  const old=await io.stock(x,key);
  if(withSeries&&action==='edit')check(old.every(b=>b.seriesMatch!==false),'Изменились серии к отгрузке. Проверьте заказ в 1С.');
  check(dispatch?supply.matches(x,old):old.length===x.Товары.length&&old.every(b=>b.shipping===0),'Есть товар к отгрузке или неполные данные. Нужна ручная проверка');
  const onlyHeader=!!editFields.length&&same(x,doc)&&modes(x,doc)&&doc.ДатаОтгрузки===job.prior.ДатаОтгрузки&&
   (!withSeries||series.matches(x,doc));
  const patch=onlyHeader?{}:action==='cancel'?{Статус:'Закрыт',СуммаДокумента:0,Товары:x.Товары.map(t=>({...clean(t),Отменено:true})),ЭтапыГрафикаОплаты:[]}:
   {Товары:doc.Товары,СуммаДокумента:doc.СуммаДокумента,ЭтапыГрафикаОплаты:doc.ЭтапыГрафикаОплаты,СкидкиРассчитаны:true};
  if(action==='edit'&&!onlyHeader){
   patch.Товары=doc.Товары.map(t=>{
    const prior=x.Товары.find(r=>r.ИдентификаторСтроки===t.ИдентификаторСтроки);
    if(withSeries&&guid(prior?.Серия_Key)&&!guid(t.Серия_Key)){
     return {...clean(prior),...t,Серия_Key:zero,СтатусУказанияСерий:0};
    }
    return prior?{...clean(prior),...t}:t;
   });
  }
  for(const k of editFields)if(Object.hasOwn(doc,k)&&doc[k]!==job.prior[k])patch[k]=doc[k];
  // Смена режима на ручной может оставить прежнюю серию. Не отправляем пустой PATCH.
  noChanges=onlyHeader&&!Object.keys(patch).length;
  if(action==='cancel'&&job.cancelCheck){
   let unpaid=false;
   try{unpaid=await verifyCancel()}catch{}
   check(unpaid===true,'Проверьте оплату перед отменой.',{cancelReview:true});
  }
  if(verifyEdit)await verifyEdit(x.СуммаДокумента);
  await unchanged();
  await guard();
  if(action==='cancel'&&job.cancelCheck)await save({cancelAttempted:true});
  if(action==='edit'&&(editFields.length||retail))await save({editAttempted:!noChanges,doc,names});
  if(!noChanges){
   await io.patch(key,patch);
   x=await reload();
   if(verifyEdit)checkPaymentForm(doc,x);
  }
 }
 if(action!=='poll'){
  if(action!=='cancel')verifySeries(x,doc);
  const valid=y=>action==='cancel'?cancelled(y):matches(y,doc)&&y.СкидкиРассчитаны&&y.Статус==='КОбеспечению';
  check(valid(x),'Состав, статус или расчёт цен в 1С не совпадает');
  // После потери ответа Post проверяем уже проведённую отмену по
  // движениям и счёту. Одного Posted после PATCH для этого недостаточно.
  const postedCancel=action==='cancel'&&job.cancelCheck&&job.cancelPostAttempted&&x.Posted;
  // У правки по ссылке не повторяем проведение при потере ответа.
  // Одного Posted недостаточно — после PATCH старое значение может сохраниться.
  const postedEdit=verifyEdit&&job.editPostVersion;
  if(postedEdit)check(x.Posted&&x.DataVersion!==postedEdit,'Сверьте результат проведения правки в 1С.');
  if(!checkpoint&&!noChanges&&!postedCancel&&!postedEdit&&(action!=='create'||!x.Posted)){
   // После PATCH фактическая сумма могла измениться. Старое состояние
   // взаиморасчётов больше не разрешает проведение заказа.
   if(verifyEdit)await verifyEdit(x.СуммаДокумента);
   await unchanged();
   await guard();
   if(action==='cancel'&&job.cancelCheck)await save({cancelPostAttempted:true});
   if(verifyEdit)await save({editPostVersion:x.DataVersion});
   await io.post(key);
   x=await reload();
   if(verifyEdit)checkPaymentForm(doc,x);
  }
  await checkDetails(x,true);
  if(action!=='cancel')verifySeries(x,doc);
  check(x.Posted&&valid(x)&&(action==='cancel'||x.Согласован),'Проведение не подтверждено');
 }
 const closed=cancelled(x)&&x.Posted;
 const warehouseState=await inspect();
 if(action==='poll'&&!closed&&warehouseState==='clear')verifySeries(x,doc);
 if(closed)checkWarehouse(warehouseState,key);
 check(closed||x.Posted&&matches(x,doc),'Состав или сумма изменены в 1С');
 if(action==='edit'&&job.prior){
  const removed=job.prior.Товары.filter(t=>!doc.Товары.some(next=>stockKey(next)===stockKey(t)));
  if(removed.length){
   const released=await io.stock({...doc,Товары:removed},key);
   check(dispatch?supply.matches({Товары:removed},released,true):released.length===removed.length&&released.every(b=>b.reserved===0&&b.shipping===0&&(b.need??0)===0),'По удалённым строкам остался резерв или потребность');
  }
 }
 const balances=await io.stock(doc,key);
 const totals=supply.totals(doc);
 if(dispatch&&(action!=='poll'||closed||warehouseState==='clear')){
  if(withSeries&&!closed)check(balances.every(b=>b.seriesMatch!==false),'Движения по сериям не совпадают с заказом 1С.');
  check(supply.matches(doc,balances,closed),'Движения к отгрузке, оформлению или обеспечению не совпадают с заказом 1С');
 }else if(closed||action!=='poll')check(balances.length===doc.Товары.length&&balances.every((b,i)=>
   b.reserved===(closed?0:totals[i].reserved)&&(b.need??0)===(closed?0:totals[i].need)&&b.shipping===0),
   'Резерв или потребность не соответствуют заказу. Проверьте движения в 1С');
 let bill=job.invoice;
 if(dispatch){
  if(action==='poll'){
   if(!closed&&warehouseState==='clear'){
    const warning=job.shipment?.warning;
    if(job.received&&warning?.kind==='mismatch'){
     // Проводки заказа и счёта могут обновиться в разное время. При
     // чтении сверяем неизменность единственного действующего счёта,
     // перед записью по-прежнему требуем точного совпадения сумм.
     invoice.amounts(x,check);
     const checked=await require('./shipmentBill').readBill(x,io.invoice);
     check(require('node:util').isDeepStrictEqual(checked,{invoice:bill,warning}),
      'Во время сверки изменился счёт 1С.');
    }else await verifyInvoice();
   }
   if(closed)check(bill?.annulled,'Проверьте счёт по закрытому в 1С заказу');
  }else{
   // Сбой работы со счётом не должен повторно проводить уже проверенный заказ.
   if(!checkpoint)await save({orderCheckpoint:{ref:key,version:x.DataVersion},ref:key,number:x.Number});
   // Поступление денег не меняет DataVersion заказа. Счёт проверяет
   // допуск отдельно перед каждой записью, в том числе после своего PATCH.
   bill=await invoice.sync(job,x,io.invoice,save,check,async()=>{
    if(verifyEdit)await verifyEdit(x.СуммаДокумента);
    await unchanged();
   });
   await unchanged();
  }
 }
 return {...(division?{division,doc}:{}),...(bill?{invoice:bill}:{}),balances,lineStatuses:lineStatus.snapshot(x.Товары,balances),
  pendingSupply:supply.pending(doc,balances,names),ref:key,version:x.DataVersion,number:x.Number,remote:x.Статус,posted:x.Posted,closed,warehouse:warehouseState};
}
// Только чтение для предпросмотра в рабочем месте.
const inspection={lookup,stock:api.stock,warehouse:api.warehouse,shipment:warehouse.shipment,read,
 invoice:{find:api.invoice.find,findActive:api.invoice.findActive,byId:api.invoice.byId}};
const paymentApi={lookup,patch:api.patch,invoice:{...inspection.invoice,patch:api.invoice.patch}};
module.exports={paymentApi,draft,exchange,fingerprint,guid,Stop,check,checkWarehouse,same,sameTerms,inspection};
