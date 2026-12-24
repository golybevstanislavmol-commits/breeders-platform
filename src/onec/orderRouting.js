// Склад документа, пункт выдачи и склад маршрута — разные реквизиты.
const {stores}=require('../cities');
const label=require('../warehouseLabel');
const {ref,guid}=require('./identity');
const {read,condition}=require('./audit');
function warehouseFor(point,env=process.env) {
  try {
    const id=JSON.parse(env.ONEC_PICKUP_WAREHOUSES||'{}')?.[point];
    return guid(id)?id:null;
  } catch {return null}
}


function warehouse(d){
  if(d.orderWarehouse)return d.orderWarehouse;
  if(d.method==='pickup')return d.point;
  return stores.find(k=>label(k)===d.delivery?.warehouse);
}

// Автор берётся из orders, а не из полей формы. Для ручной доставки склад
// должен быть выбран в самом заказе, без подстановки из расписания.
function manualCourier(d,createdBy){
  return !!createdBy && d.method==='courier' && !d.delivery?.matched && stores.includes(d.orderWarehouse);
}

function historyFilter({partner,party,warehouse}){
  return "Posted eq true and DeletionMark eq false and ТребуетсяДоставка eq true and СпособДоставки25 eq 'НашимиСилами' and "+
    condition([partner],'Партнер_Key')+' and '+condition([party],'Контрагент_Key')+' and '+condition([warehouse],'Склад_Key');
}
function suggestedUnit(rows,divisions){
  const counts=new Map();
  for(const row of rows){
    const id=ref(row.Подразделение_Key);
    if(id&&divisions.some(d=>d.id===id))counts.set(id,(counts.get(id)||0)+1);
  }
  // Только абсолютное большинство по проведённым доставкам. Одна продажа не задаёт правило.
  return rows.length>=2?[...counts].find(([,n])=>n>rows.length/2)?.[0]:undefined;
}
const entity='Catalog_СтруктураПредприятия';
async function load(query=read,env=process.env){
  const ids=stores.map(k=>warehouseFor(k,env)).filter(Boolean);
  const [units,warehouses]=await Promise.all([
    query(entity,['Ref_Key','Description'],'DeletionMark eq false',501,'Ref_Key'),
    ids.length?query('Catalog_Склады',['Ref_Key','Подразделение_Key'],
      'DeletionMark eq false and ('+condition(ids,'Ref_Key')+')',ids.length):[]
  ]);
  if(units.length>500)throw Error('Слишком много подразделений');
  const divisions=units.map(r=>({id:ref(r.Ref_Key),name:r.Description?.trim()}))
    .filter(d=>d.id&&d.name).sort((a,b)=>a.name.localeCompare(b.name,'ru'));
  const defaults={};
  for(const key of stores){
    const id=ref(warehouseFor(key,env));
    const unit=ref(warehouses.find(r=>id&&ref(r.Ref_Key)===id)?.Подразделение_Key);
    if(divisions.some(d=>d.id===unit))defaults[key]=unit;
  }
  const courierDefaults={};
  const retail=require('./retailAccount').configured(env);
  if(retail&&env.ONEC_ORDER_MODE==='retail'){
    await Promise.all(stores.map(async key=>{
      const warehouse=warehouseFor(key,env);
      if(!warehouse)return;
      try{
        const sales=await query('Document_ЗаказКлиента',['Подразделение_Key'],historyFilter({...retail,warehouse}),100,'Date desc');
        const id=suggestedUnit(sales,divisions);
        if(id)courierDefaults[key]=id;
      }catch{/* Если история недоступна, оставляем подсказку из карточки склада. */}
    }));
  }
  return {divisions,defaults,courierDefaults};
}

let cached,until=0,pending;
async function directory(){
  if(Date.now()<until)return cached;
  if(!process.env.ONEC_ODATA_URL)return {divisions:[],defaults:{}};
  if(!pending)pending=load().then(data=>{
    cached=data;
    until=Date.now()+300000;
    return data;
  }).catch(()=>({divisions:[],defaults:{}})).finally(()=>{pending=null});
  // Медленный справочник не должен мешать открыть заказ.
  let timer;
  try{
    return await Promise.race([pending,new Promise(resolve=>{
      timer=setTimeout(()=>resolve({divisions:[],defaults:{}}),2500);
    })]);
  }finally{clearTimeout(timer)}
}

// В карточке московского склада указано подразделение «Склад».
// Для новой розничной продажи с самовывозом нужен отдел «Москва».
function moscowPickup(details,key=warehouse(details)){
  return details.method==='pickup'&&key==='Варшавка';
}

async function apply(details,body,order={},get=module.exports.directory,env=process.env){
  const prev=order.details||{};
  const selected=body.orderWarehouse;
  if(selected!=null && !stores.includes(selected))return 'Выберите склад заказа.';
  const key=selected||prev.orderWarehouse;
  if(order.exchange && selected && selected!==warehouse(prev))return 'В проведённом заказе нельзя менять склад.';
  if(key){
    if(!stores.includes(key)||!warehouseFor(key,env))return 'Склад заказа не связан с 1С. Проверьте настройки.';
    details.orderWarehouse=key;
  }
  // В ранее открытых формах могло остаться явное значение. Проверяем его по тому же справочнику.
  const requested=ref(body.division);
  if(body.division&&!requested)return 'Обновите форму заказа, чтобы определить подразделение 1С.';
  const sameRoute=key===prev.orderWarehouse && details.method===prev.method;
  const keep=requested ? requested===prev.division?.id : order.exchange || !key || (sameRoute && prev.division);
  if(keep){
    if(prev.division)details.division=prev.division;
    return;
  }
  const {divisions,defaults,courierDefaults}=await get();
  if(!order.exchange&&moscowPickup(details,key)){
    const units=divisions.filter(d=>d.name==='Москва');
    if(units.length!==1)return 'Не удалось однозначно определить подразделение «Москва» в 1С.';
    details.division=units[0];
    return;
  }
  const courier=details.method==='courier' && courierDefaults?.[key];
  const unitId=requested || courier || defaults?.[key];
  const unit=divisions.find(d=>d.id===unitId);
  if(!unit)return 'Не удалось определить подразделение склада в 1С. Обновите страницу и повторите попытку.';
  details.division=unit;
}

module.exports={moscowPickup,historyFilter,load,directory,apply,warehouse,warehouseFor,manualCourier};
