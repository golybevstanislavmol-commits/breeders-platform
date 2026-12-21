const {configuration}=require('./metadata');
const {read,condition}=require('./audit');
const {prepareOrder}=require('./orderFields');
const {load}=require('./simulator');
const {createHash}=require('node:crypto');

const entity='Document_ЗаказКлиента';
const warehouse=require('./warehouse');
class Stop extends Error {}
function check(ok,message){if(!ok)throw new Stop(message)}
function checkWarehouse(state,key){
 if(state!=='clear')throw Object.assign(new Stop(warehouse.reason(state)||warehouse.reason('unknown')),
  {warehouse:state==='locked'?'locked':'unknown',ref:key});
}
const {guid}=require('./identity');
function fingerprint(o){
 return createHash('sha256').update(JSON.stringify([o.user_id,o.items,o.total,o.points_used,o.details,o.comment])).digest('hex');
}
async function request(path,method='GET',data){
 const {url,authorization}=configuration(process.env);
 const r=await fetch(new URL(path,url),{method,redirect:'error',signal:AbortSignal.timeout(25000),
  headers:{Authorization:authorization,Accept:'application/json','Content-Type':'application/json;charset=utf-8'},
  body:data?JSON.stringify(data):undefined});
 if(!r.ok){await r.body?.cancel();throw new Stop('1С вернула HTTP '+r.status+' при '+method)}
 if(method==='GET')return r.json();
 await r.body?.cancel();
}
async function lookup(external){
 check(/^KM-\d+$/.test(external),'Неверный номер');
 const filter=encodeURIComponent("НомерПоДаннымКлиента eq '"+external+"'");
 const {value}=await request(entity+'?$format=json&$top=2&$filter='+filter);
 check(Array.isArray(value)&&value.length<=1,'В 1С несколько заказов с этим номером');
 return value[0];
}
const api={lookup,warehouse:warehouse.inspect,stock:require('./orderStock').stock,create:d=>request(entity+'?$format=json','POST',d),
 patch:(id,d)=>request(entity+"(guid'"+id+"')?$format=json",'PATCH',d),
 post:id=>request(entity+"(guid'"+id+"')/Post()",'POST')};
const one=(rows,msg)=>{check(rows.length===1,msg);return rows[0]};
async function draft(db,id,m,env=process.env,query=read,revision=null,resolveClient=null){
 const s=await load(db,id,query,revision);
 check(s&&s.o.status==='confirmed'&&!s.live.limited&&s.live.template,'Проверьте подтверждение, доступ к 1С и типовое соглашение');
 check(s.d.method==='pickup'&&['cash','card'].includes(s.d.payment),'Поддерживается самовывоз с оплатой при получении');
 check(s.fields.СкидкиРассчитаны&&s.goods>0,'Проверьте артикулы, цены и распределение скидок');
 const a=s.live.template;
 check([m.warehouse,a.Ref_Key,a.Организация_Key,a.Валюта_Key].every(guid)&&a.ЦенаВключаетНДС,'Проверьте ссылки и соглашение с НДС');
 const catalog=async(name,key,fields)=>one(await query('Catalog_'+name,['Ref_Key',...fields],
  'DeletionMark eq false and '+condition([key],'Ref_Key'),2),'Не найден объект 1С · '+name);
 const wh=await catalog('Склады',m.warehouse,['Description']);
 const now=new Date(Date.now()+10800000).toISOString().slice(0,19);
 check(new Set(s.fields.Товары.map(t=>t.Номенклатура_Key)).size===s.lines.length,'Объедините повторяющиеся позиции');
 const rates=JSON.parse(env.ONEC_VAT_RATES||'{}');
 const lines=s.fields.Товары.map((t,i)=>{
  const unit=s.lines[i].match.ЕдиницаИзмерения_Key,rate=rates[t.СтавкаНДС_Key];
  check([unit,t.Номенклатура_Key,t.СтавкаНДС_Key].every(guid)&&[0,5,7,10,20,22].includes(rate),
   'Проверьте упаковку и настройку ставки НДС · '+s.lines[i].sku+' · '+t.СтавкаНДС_Key);
  return {...t,Склад_Key:m.warehouse,Упаковка_Key:unit,ДатаОтгрузки:now,
   СуммаНДС:Math.round(t.Сумма*100*rate/(100+rate))/100};
 });
 if(resolveClient){
  check(s.live.duplicate===false&&s.verified,'Проверьте номер заказа и подтверждение телефона');
  Object.assign(m,await resolveClient(s.o));
 }
 check(guid(m.partner)&&guid(m.party),'Проверьте ссылки на клиента');
 const partner=await catalog('Партнеры',m.partner,['Description','КонтактнаяИнформация']);
 const party=await catalog('Контрагенты',m.party,['Description','Партнер_Key']);
 const digits=v=>String(v||'').replace(/\D/g,'').slice(-10);
 check(party.Партнер_Key===m.partner&&s.verified&&digits(s.phone).length===10&&
  partner.КонтактнаяИнформация.some(c=>digits(c.НомерТелефона)===digits(s.phone)),
  'Проверьте связь плательщика с партнёром и подтверждённый телефон покупателя');
 const doc=prepareOrder({...s.fields,Date:now,ДатаОтгрузки:now,Партнер_Key:m.partner,Контрагент_Key:m.party,
  Склад_Key:m.warehouse,Соглашение_Key:a.Ref_Key,Организация_Key:a.Организация_Key,Валюта_Key:a.Валюта_Key,
  ЦенаВключаетНДС:true,НалогообложениеНДС:'ПродажаОблагаетсяНДС',ХозяйственнаяОперация:'РеализацияКлиенту',
  ФормаОплаты:s.d.payment==='cash'?'Наличная':'Безналичная',СпособДоставки:'Самовывоз',ТребуетсяДоставка:false,
  Комментарий:[s.external,s.d.point,s.o.comment].filter(Boolean).join(' · '),Товары:lines,
  ЭтапыГрафикаОплаты:[{LineNumber:1,ВариантОплаты:'КредитСдвиг',ВариантОтсчета:'ОтДатыОтгрузки',
   ДатаОтгрузки:now,ДатаПлатежа:now,СуммаПлатежа:s.goods,ПроцентПлатежа:100}]},s.fields);
 return {doc,hash:fingerprint(s.o),labels:[partner.Description,party.Description,wh.Description],duplicate:s.live.duplicate};
}
const clean=t=>Object.fromEntries(Object.entries(t).filter(([k])=>k!=='Ref_Key'&&!k.includes('@')&&!k.includes('odata.')));
function same(x,d){
 return ['НомерПоДаннымКлиента','Партнер_Key','Контрагент_Key','Склад_Key','Соглашение_Key','Организация_Key','Валюта_Key','СуммаДокумента'].every(k=>x[k]===d[k])&&
  x.Товары.length===d.Товары.length&&x.Товары.every((t,i)=>['ИдентификаторСтроки','Номенклатура_Key','Склад_Key','Количество','КоличествоУпаковок','Цена','СуммаСНДС','СуммаНДС','Отменено'].every(k=>t[k]===d.Товары[i][k]))&&
  x.ЭтапыГрафикаОплаты.length===1&&x.ЭтапыГрафикаОплаты[0].СуммаПлатежа===d.СуммаДокумента;
}
const cancelled=x=>x.Статус==='Закрыт'&&x.СуммаДокумента===0&&x.Товары.length>0&&x.Товары.every(t=>t.Отменено);
async function exchange(job,save,io=api){
 const {doc,action}=job,external=doc.НомерПоДаннымКлиента;
 let x=await io.lookup(external);
 const available=async key=>{
  const balances=await io.stock(doc,key);
  check(balances.length===doc.Товары.length&&balances.every((b,i)=>!b.shipping&&b.free+b.reserved>=doc.Товары[i].Количество),
   'Недостаточно свободного товара или уже началась отгрузка');
 };
 if(!x){
  check(action==='create'&&!job.attempted&&!job.ref,'Заказ не найден после попытки отправки. Проверьте номер в 1С перед повтором');
  await available(null);
  await save({attempted:true});
  await io.create(doc);
  x=await io.lookup(external);
 }else check(job.ref||job.attempted,'Номер уже занят в 1С');
 const identity=y=>y&&guid(y.Ref_Key)&&(!job.ref||job.ref===y.Ref_Key)&&y.DataVersion&&!y.DeletionMark&&
  ['НомерПоДаннымКлиента','Партнер_Key','Контрагент_Key','Склад_Key'].every(k=>y[k]===doc[k]);
 check(identity(x),'Документ отсутствует или изменена привязка');
 const key=x.Ref_Key;
 // An order's DataVersion does not track separate warehouse documents.
 const inspect=async()=>{
  try{
   const state=await io.warehouse(key);
   return state==='locked'||state==='clear'?state:'unknown';
  }catch{return 'unknown'}
 };
 const guard=async()=>checkWarehouse(await inspect(),key);
 const reload=async()=>{
  const y=await io.lookup(external);
  check(identity(y)&&y.Ref_Key===key,'Документ изменён во время обмена');
  return y;
 };
 const unchanged=async()=>check((await reload()).DataVersion===x.DataVersion,'Параллельное изменение в 1С');
 if(action==='create')check(same(x,doc),'Номер занят или состав созданного документа отличается');
 if((action==='cancel'&&!cancelled(x))||(action==='edit'&&!same(x,doc))){
  await guard();
  if(action==='cancel'||job.prior)check(same(x,job.prior||doc),'Заказ изменён в 1С. Сверьте его вручную');
  check(job.version===x.DataVersion&&x.Статус==='КОбеспечению'&&x.Posted,'Заказ изменён в 1С. Сверьте его вручную');
  if(action==='edit')await available(key);
  const old=await io.stock(x,key);
  check(old.length===x.Товары.length&&old.every(b=>b.shipping===0),'Есть товар к отгрузке или неполные данные. Нужна ручная проверка');
  await unchanged();
  const patch=action==='cancel'?{Статус:'Закрыт',СуммаДокумента:0,Товары:x.Товары.map(t=>({...clean(t),Отменено:true})),ЭтапыГрафикаОплаты:[]}:
   {Товары:doc.Товары,СуммаДокумента:doc.СуммаДокумента,ЭтапыГрафикаОплаты:doc.ЭтапыГрафикаОплаты,СкидкиРассчитаны:true};
  if(action==='edit'){
   patch.Товары=doc.Товары.map(t=>{
    const prior=x.Товары.find(r=>r.ИдентификаторСтроки===t.ИдентификаторСтроки);
    return prior?{...clean(prior),...t}:t;
   });
  }
  await guard();
  await io.patch(key,patch);
  x=await reload();
 }
 if(action!=='poll'){
  const valid=y=>action==='cancel'?cancelled(y):same(y,doc)&&y.СкидкиРассчитаны&&y.Статус==='КОбеспечению';
  check(valid(x),'Состав, статус или расчёт цен в 1С не совпадает');
  if(action!=='create'||!x.Posted){
   await unchanged();
   await guard();
   await io.post(key);
   x=await reload();
  }
  check(x.Posted&&valid(x)&&(action==='cancel'||x.Согласован),'Проведение не подтверждено');
 }
 const closed=cancelled(x)&&x.Posted;
 const warehouseState=await inspect();
 if(closed)checkWarehouse(warehouseState,key);
 check(closed||x.Posted&&same(x,doc),'Состав или сумма изменены в 1С');
 if(action==='edit'&&job.prior){
  const removed=job.prior.Товары.filter(t=>!doc.Товары.some(next=>next.Номенклатура_Key===t.Номенклатура_Key));
  if(removed.length){
   const released=await io.stock({...doc,Товары:removed},key);
   check(released.every(b=>b.reserved===0&&b.shipping===0),'Резерв удалённых строк не снят');
  }
 }
 const balances=await io.stock(doc,key);
 if(closed||action!=='poll')check(balances.length===doc.Товары.length&&balances.every((b,i)=>
   b.reserved===(closed?0:doc.Товары[i].Количество)&&b.shipping===0),'Резерв не соответствует заказу. Проверьте движения в 1С');
 return {balances,ref:key,version:x.DataVersion,number:x.Number,remote:x.Статус,posted:x.Posted,closed,warehouse:warehouseState};
}
module.exports={draft,exchange,fingerprint,guid,Stop,check,checkWarehouse,same};
