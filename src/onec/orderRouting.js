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
  return {divisions,defaults};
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
  const id=body.division;
  if(!id||id===prev.division?.id){
    if(prev.division)details.division=prev.division;
    return;
  }
  if(!ref(id))return 'Выберите подразделение из справочника 1С.';
  const unit=(await get()).divisions.find(d=>d.id===ref(id));
  if(!unit)return 'Подразделение недоступно. Обновите заказ и выберите его заново.';
  details.division=unit;
}

module.exports={load,directory,apply,warehouse,warehouseFor};
