// Владелец общий для всех розничных заказов. Контакты и инструкции остаются в документе.
const {createHash}=require('node:crypto');
const {condition}=require('./audit');
const {guid,zero}=require('./identity');
const {check}=require('./exchange');
const {warehouse,historyFilter,manualCourier}=require('./orderRouting');
const catalog='Catalog_ТочкиДоставки', orders='Document_ЗаказКлиента';
const ownerType='StandardODATA.Catalog_Партнеры';
const zoneNames={Варшавка:'Москва',СПБ:'СПБ',Краснодар:'Краснодар'};
const normal=s=>String(s||'').toLowerCase().replace(/ё/g,'е').trim().replace(/\s+/g,' ').replace(/\s*,\s*/g,',');
const addressHash=addr=>createHash('sha256').update(normal(addr)).digest('hex');
const pointError='Проверьте адрес и точку доставки розничного покупателя в 1С';
const routeError='Проверьте зону и точку склада доставки в 1С';
const ambiguous='В 1С несколько точек доставки по этому адресу. Выберите действующую точку.';
const inactive='Точка доставки по этому адресу отключена. Проверьте справочник в 1С.';
const changed='Выбранная точка доставки изменилась или недоступна. Проверьте список повторно.';
const isPointIssue=s=>[ambiguous,inactive,changed,'В 1С несколько точек по адресу или точка отключена. Проверьте справочник'].includes(s);
function eligible(d,createdBy){
 const routed=d.delivery?.matched===true&&d.delivery.zoneId;
 return !!(d.method==='courier'&&(routed||manualCourier(d,createdBy))&&d.date&&d.delivery_price===0&&
  d.addr?.city?.trim()&&/\d/.test(d.addr.street)&&d.address===require('../checkout').composeAddress(d.addr));
}
function parse(s){try{return JSON.parse(s)}catch{return null}}
function validFields(addr,json,xml){
 if(typeof xml!=='string'||typeof json!=='string')return false;
 const j=parse(json),display=xml.match(/\sПредставление="([^"]*)"/)?.[1];
 if(!display||!normal(addr)||j?.type!=='Адрес'||normal(j.value)!==normal(addr))return false;
 const unescaped=display.replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&gt;/g,'>').replace(/&lt;/g,'<').replace(/&amp;/g,'&');
 return normal(unescaped)===normal(addr);
}
function payload(m,addr,zone,addressType){
 const escaped=addr.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
 return {Owner:m.partner,Owner_Type:ownerType,Description:addr,Адрес:addr,
  АдресЗначение:JSON.stringify({version:5,value:addr,type:'Адрес',addressType}),
  АдресЗначенияПолей:'<КонтактнаяИнформация xmlns="http://www.v8.1c.ru/ssl/contactinfo" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" Представление="'+escaped+'"><Состав xsi:type="Адрес" Страна="РОССИЯ"><Состав xsi:type="АдресРФ"/></Состав></КонтактнаяИнформация>',
  ЗонаДоставки_Key:zone,НеИспользуется:false,ОсновнаяТочка:false,ИдентификаторПереопределен:false};
}
async function profile(d,m,query){
 const [sales,zones]=await Promise.all([
  query(orders,['Склад_Key','СкладыСведенияДоставки','АдресДоставкиЗначение','ВидПланированияДоставки','СпособУказанияДоставки'],
   historyFilter(m),5,'Date desc'),
  query('Catalog_ЗоныДоставки',['Ref_Key','Description','IsFolder'],'DeletionMark eq false',501,'Ref_Key',0,true)
 ]);
 const active=zones.filter(z=>guid(z.Ref_Key)&&z.IsFolder===false);
 const matches=active.filter(z=>z.Description?.trim()===zoneNames[warehouse(d)]);
 check(zones.length<501&&matches.length===1&&sales.length>=2,routeError);
 const zone=matches[0].Ref_Key,store=sales[0].СкладыСведенияДоставки?.[0];
 check(guid(store?.ТочкаСклада_Key)&&sales.every(r=>{
  const a=r.СкладыСведенияДоставки;
  return r.Склад_Key===m.warehouse&&r.ВидПланированияДоставки==='ТекущимДокументом'&&
   r.СпособУказанияДоставки==='НаВесьДокумент'&&a?.length===1&&a[0].Склад_Key===m.warehouse&&
   a[0].ТочкаСклада_Key===store.ТочкаСклада_Key&&a[0].ЗонаСклада_Key===zone;
 }),routeError);
 const w=await query(catalog,['Ref_Key','Owner','Owner_Type','НеИспользуется'],
  'DeletionMark eq false and '+condition([store.ТочкаСклада_Key],'Ref_Key'),2);
 check(w.length===1&&w[0].Ref_Key===store.ТочкаСклада_Key&&w[0].Owner===m.warehouse&&
  w[0].Owner_Type==='StandardODATA.Catalog_Склады'&&w[0].НеИспользуется===false,routeError);
 const formats=sales.map(r=>parse(r.АдресДоставкиЗначение)),type=formats[0]?.addressType;
 return {store,zone,active,type:typeof type==='string'&&type.trim()&&type.length<120&&
  formats.every(j=>j?.type==='Адрес'&&j.version===5&&j.addressType===type)?type:null};
}
const basic=['Ref_Key','Owner','Owner_Type','Адрес','НеИспользуется','DeletionMark'];
const owned=(p,m)=>guid(p.Ref_Key)&&p.Owner===m.partner&&p.Owner_Type===ownerType&&p.DeletionMark===false;
async function find(m,addr,query){
 const filter="DeletionMark eq false and Owner eq cast(guid'"+m.partner+"', 'Catalog_Партнеры')";
 const seen=new Set();
 const active=[],disabled=new Set();
 for(let page=0;page<20;page++){
  const rows=await query(catalog,basic,filter,2000,'Ref_Key',page*2000,true);
  for(const p of rows){
   check(owned(p,m)&&!seen.has(p.Ref_Key),pointError);
   seen.add(p.Ref_Key);
   if(normal(p.Адрес)!==normal(addr))continue;
   check(typeof p.НеИспользуется==='boolean',pointError);
   if(p.НеИспользуется)disabled.add(p.Ref_Key);
   else active.push(p.Ref_Key);
  }
  if(rows.length<2000){
   // Пустая выборка в действующей розничной базе означает необходимость проверки доступа.
   check(seen.size>0,pointError);
   check(active.length||!disabled.size,inactive);
   return {active,disabled};
  }
 }
 check(false,'Справочник точек доставки прочитан не полностью');
}
async function recipientZone(p,m,route,query){
 let zone=p.ЗонаДоставки_Key;
 if(zone===zero||zone===null){
  const past=await query(orders,['ЗонаДоставки_Key'],historyFilter(m)+' and '+condition([p.Ref_Key],'ТочкаДоставки_Key'),20,'Date desc');
  zone=past.length?past[0].ЗонаДоставки_Key:route.zone;
  check(past.every(r=>r.ЗонаДоставки_Key===zone),'В 1С разные зоны у одной точки доставки. Проверьте зону');
 }
 check(route.active.some(z=>z.Ref_Key===zone),'Зона получателя недоступна в 1С');
 return zone;
}
async function context(db,d,m,addr,query,createdBy){
 check(eligible(d,createdBy)&&[m.partner,m.party,m.warehouse].every(guid)&&addr?.length<=300&&!/[\x00-\x1f]/.test(addr),pointError);
 const args=[m.partner,addressHash(addr)];
 const {rows:[saved]}=await db.query('SELECT point FROM ut_delivery_points WHERE partner=$1 AND address_hash=$2',args);
 const route=await profile(d,m,query);
 const {active,disabled}=await find(m,addr,query);
 // Привязку разрешено заменить, только если прежняя точка того же адреса явно отключена.
 const bound=saved?.point&&!disabled.has(saved.point)?saved.point:null;
 check(!bound||active.includes(bound),pointError);
 return {args,saved,route,active,bound,m,addr,query};
}
async function verify({route,m,addr,query},key,skipInvalidAddress=false){
 const rows=await query(catalog,[...basic,'ОсновнаяТочка','Description','ЗонаДоставки_Key','АдресЗначение','АдресЗначенияПолей'],
  'DeletionMark eq false and '+condition([key],'Ref_Key'),2);
 const p=rows[0];
 check(rows.length===1&&owned(p,m)&&p.Ref_Key===key&&p.НеИспользуется===false&&normal(p.Адрес)===normal(addr),pointError);
 if(!validFields(p.Адрес,p.АдресЗначение,p.АдресЗначенияПолей)){
  if(skipInvalidAddress)return null;
  check(false,pointError);
 }
 const zone=await recipientZone(p,m,route,query);
 return {p,zone,store:route.store};
}
async function options(ctx){
 const {active,bound,route,m,args}=ctx;
 const keys=bound?[bound]:active;
 check(keys.length>0&&keys.length<=20,changed);
 const result=[];
 for(const key of keys){
  const delivery=await verify(ctx,key,keys.length>1);
  if(!delivery)continue;
  const {zone,p,store}=delivery;
  const value=createHash('sha256').update(JSON.stringify([args,m.warehouse,store.ТочкаСклада_Key,key,zone,p.ОсновнаяТочка])).digest('hex');
  const name=route.active.find(z=>z.Ref_Key===zone).Description;
  const prefix=key.slice(0,8);
  const code=keys.some(k=>k!==key&&k.startsWith(prefix))?key:prefix;
  const label=['Точка '+code,name,guid(p.ЗонаДоставки_Key)?'Зона указана в 1С':'Зона по истории или складу',
   p.ОсновнаяТочка&&'Основная',bound&&'Уже использовалась'].filter(Boolean).join(' · ');
  result.push({delivery,choice:{value,label}});
 }
 check(result.length,pointError);
 return result;
}
async function choices(db,d,m,addr,query,createdBy){
 const ctx=await context(db,d,m,addr,query,createdBy);
 return (await options(ctx)).map(r=>r.choice);
}
// Только обработчик очереди передаёт writer. Маркер до POST переживает обрыв связи
// или остановку процесса. Неопределённый результат восстанавливаем только чтением.
async function resolve(db,d,m,addr,query,writer,createdBy){
 const ctx=await context(db,d,m,addr,query,createdBy);
 const {args,saved,route,active}=ctx;
 let delivery;
 if(m.pointChoice!=null){
  delivery=(await options(ctx)).find(r=>r.choice.value===m.pointChoice)?.delivery;
  check(delivery,changed);
 }else if(active.length){
  check(active.length===1,ambiguous);
  delivery=await verify(ctx,active[0]);
 }else{
  check(writer,'Новая точка доставки будет создана при отправке заказа');
  check(!saved,'Проверьте результат предыдущего создания точки в 1С. Повторная запись остановлена');
  check(route.type,'Проверьте формат адреса в истории доставок склада');
  const body=payload(m,addr,route.zone,route.type);
  await writer.beforeInsert();
  const claim=await db.query('INSERT INTO ut_delivery_points(partner,address_hash) VALUES($1,$2) ON CONFLICT DO NOTHING',args);
  check(claim.rowCount===1,pointError);
  try{await writer.insert(body)}catch{
   // После таймаута 1С уже могла записать точку.
  }
  const found=await find(m,addr,query);
  check(found.active.length<=1,ambiguous);
  check(found.active.length,'Создание точки доставки не подтверждено в 1С. Проверьте справочник перед повтором');
  delivery=await verify(ctx,found.active[0]);
  const {p}=delivery;
  check(p.ЗонаДоставки_Key===route.zone&&p.ОсновнаяТочка===false&&p.Description===addr,
   'В 1С изменились реквизиты созданной точки. Проверьте зону и адрес');
 }
 const key=delivery.p.Ref_Key;
 if(writer&&saved?.point&&saved.point!==key){
  const link=await db.query('UPDATE ut_delivery_points SET point=$3 WHERE partner=$1 AND address_hash=$2 AND point=$4',[...args,key,saved.point]);
  check(link.rowCount===1,changed);
 }else if(writer&&!saved?.point){
  const link=await db.query('INSERT INTO ut_delivery_points(partner,address_hash,point) VALUES($1,$2,$3) '+
   'ON CONFLICT(partner,address_hash) DO UPDATE SET point=excluded.point WHERE ut_delivery_points.point IS NULL OR ut_delivery_points.point=excluded.point',[...args,key]);
  check(link.rowCount===1,pointError);
 }
 return delivery;
}
module.exports={eligible,resolve,validFields,choices,isPointIssue,addressHash};
