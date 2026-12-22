const {ref,zero}=require('./onec/identity');
const {validDay,moscowDay}=require('./delivery/runs');
const {warehouseFor,warehouse}=require('./onec/orderRouting');
const {stores}=require('./cities');

const date=day=>day.split('-').reverse().join('.');
function caption({label,expiry}){
  const full=date(expiry);
  const hasDate=label.includes(full)||label.includes('до '+date(expiry.slice(2)));
  return ['Серия',label,hasDate?'':'до '+full].filter(Boolean).join(' ');
}
function pickerCaption(lot){
  const code=caption(lot).split(/\s+(?:до\s+)?\d{2}\.\d{2}\.(?:\d{4}|\d{2})(?!\d)/iu,1)[0];
  return code+' до '+date(lot.expiry.slice(2));
}

// Для истории важна серия документа, в том числе после продажи последней упаковки.
async function assigned(rows,db){
  const ids=[...new Set(rows.flatMap(r=>r.series?.map(l=>ref(l.id))||[]).filter(Boolean))];
  if(!ids.length)return;
  const data=await db.query('SELECT id,label,expiry::text FROM onec_series WHERE id=ANY($1::uuid[])',[ids]);
  const labels=new Map(data.rows.map(r=>[r.id,caption(r)]));
  for(const r of rows){
    if(r.series)r.series=r.series.map(({id,packs})=>({packs,label:labels.get(ref(id))}));
  }
}

const {createHash}=require('node:crypto');
const token=id=>createHash('sha256').update(id).digest('hex').slice(0,32);
const forEditor=choice=>choice?.map(({id,packs,label})=>({key:token(id),packs,label}));
function validChoice(choice){
  return Array.isArray(choice)&&choice.length>0&&choice.length<=100&&
    choice.every(l=>typeof l?.key==='string'&&/^[0-9a-f]{32}$/.test(l.key)&&
      Number.isInteger(l.packs)&&l.packs>0&&l.packs<=999)&&
    new Set(choice.map(l=>l.key)).size===choice.length;
}

function availableUnits(p,store){
  const free=p.available==null?(p.store_stock?.[store]||0)*p.onec_units:Number(p.available);
  return free+Object.values(p.own||{}).reduce((n,v)=>n+v,0);
}

function forProduct(p,store,day,disabled){
  const result={id:p.id,sku:p.sku,series:[]};
  if(p.tracked===false)return result;
  if(!p.tracked)return {...result,unknown:true};
  const units=p.onec_units,group=token(p.onec_ref+'/'+(p.onec_variant||zero));
  const available=availableUnits(p,store);
  const limit=Math.max(0,Math.floor(available/units));
  Object.assign(result,{tracked:true,units,group,limit,availableUnits:available});
  if(p.stale)result.stale=true;
  if(disabled)result.disabled=true;
  if(!p.lots?.length)return {...result,unknown:true};
  for(const lot of p.lots){
    const free=lot.free+(p.own?.[lot.id]||0);
    if(free<units)continue;
    if(!lot.expiry||!ref(lot.id))return {...result,series:[],unknown:true};
    if(lot.expiry<=day)continue;
    // Каждая серия — отдельный вариант выбора. Общий лимит применяется к корзине.
    const packs=Math.min(limit,Math.floor(free/units));
    if(packs)result.series.push({key:token(lot.id),label:pickerCaption(lot),packs,freeUnits:free});
  }
  if(!result.series.length)result.noneAvailable=true;
  // Одинаковая дата и маркировка ещё не означают одну и ту же партию.
  const labels=new Map();
  for(const l of result.series)labels.set(l.label,(labels.get(l.label)||0)+1);
  if(labels.size<result.series.length){
    const full=new Map(p.lots.filter(l=>l.expiry&&ref(l.id)).map(l=>[token(l.id),caption(l)]));
    for(const l of result.series)if(labels.get(l.label)>1)l.label=full.get(l.key);
    const repeated=new Set(result.series.filter((l,i,all)=>all.findIndex(x=>x.label===l.label)!==i).map(l=>l.label));
    for(const l of result.series)if(repeated.has(l.label))l.label+=' · код сайта '+l.key.slice(-6);
  }
  return result;
}

function supports(order){
  return !order?.exchange || (order.exchange==='synced'&&order.series_enabled&&
    order.warehouse_state==='clear'&&['new','confirmed'].includes(order.status));
}

async function inventory(db,ids,store,date,resolveWarehouse,order){
  const wh=ref(resolveWarehouse(store));
  if(!wh)return null;
  const disabled=!supports(order);
  const doc=!disabled&&order?.exchange&&warehouse(order.details)===store?ref(order.remote_ref):null;
  const {rows}=await db.query(`SELECT p.id,p.sku,p.store_stock,p.onec_units,p.onec_ref,p.onec_variant,
      s.tracked,s.available,s.allocated -> $4::text AS own,
      s.checked_at < now()-interval '10 minutes' AS stale,
      (SELECT jsonb_agg(jsonb_build_object('id',lot.key,'label',d.label,'expiry',d.expiry,'free',lot.value)
        ORDER BY d.expiry,lot.key)
       FROM jsonb_each(s.lots) lot LEFT JOIN onec_series d ON d.id=lot.key::uuid) AS lots
    FROM products p LEFT JOIN onec_series_stock s ON s.item=p.onec_ref
      AND s.variant=coalesce(p.onec_variant,$3::uuid) AND s.warehouse=$2
    WHERE p.id=ANY($1::int[]) AND p.active AND p.price>0 AND p.onec_issue IS NULL
      AND p.onec_ref IS NOT NULL AND p.onec_pack IS NOT NULL AND p.onec_units>0`,[ids,wh,zero,doc]);
  const today=moscowDay();
  return rows.filter(p=>p.own||p.store_stock?.[store]>0)
    .map(p=>({p,item:forProduct(p,store,date>today?date:today,disabled)}));
}

// Подбор всегда читает локальный снимок, включая первый запуск и сбои 1С.
async function search(db,{ids,store,date},resolveWarehouse=warehouseFor,order){
  if(!stores.includes(store)||typeof ids!=='string'||ids.length>274||
     !/^[1-9]\d{0,9}(,[1-9]\d{0,9}){0,24}$/.test(ids)||ids.split(',').some(id=>+id>2147483647)||
     (date&&!validDay(date)))return null;
  const data=await inventory(db,ids.split(','),store,date,resolveWarehouse,order);
  if(!data)return {unavailable:true};
  const items=data.map(r=>r.item);
  return data.some(r=>r.p.stale)?{items,stale:true}:{items};
}

// Только явно выбранные строки требуют точного распределения. Автоматические
// строки получат остаток после ручных при повторной проверке в рабочей 1С.
async function apply(db,items,json,details,order,resolveWarehouse=warehouseFor){
  const fail=message=>{throw new (require('./deskData').DeskError)(message,409);};
  const pending=[];
  // cart уже проверил уникальность, порядок и количество строк.
  for(const [i,line] of JSON.parse(json).entries()){
    const item=items[i];
    if(line.seriesChoice===undefined&&item.seriesChoice)fail('Откройте заказ заново и проверьте выбранные серии.');
    delete item.seriesChoice;
    if(line.seriesChoice==null)continue;
    if(!validChoice(line.seriesChoice)||line.seriesChoice.reduce((n,l)=>n+l.packs,0)!==item.qty)
      fail(item.name+' · распределите по сериям ровно '+item.qty+' уп.');
    pending.push({item,choice:line.seriesChoice});
  }
  if(!pending.length)return;
  if(!supports(order))fail('Для этого заказа ручной выбор серий недоступен.');
  const store=warehouse(details);
  if(!stores.includes(store))fail('Выберите склад заказа для подбора серий.');
  const rows=await inventory(db,pending.map(x=>x.item.product_id),store,details.date,resolveWarehouse,order);
  const used=new Map();
  for(const {item,choice} of pending){
    const row=rows?.find(r=>r.item.id===item.product_id&&(r.item.sku||'')===(item.sku||''));
    if(!row?.item.tracked||row.item.unknown||row.p.stale)
      fail(item.name+' · нет свежих остатков по сериям. Обновите данные или выберите автоматический подбор.');
    const {group,units,availableUnits:available,series}=row.item;
    const count=(used.get(group)||0)+item.qty*units;
    if(count>available)fail(item.name+' · превышен общий остаток на складе. Проверьте количество и фасовку.');
    used.set(group,count);
    const selected=new Map(choice.map(l=>[l.key,l.packs]));
    item.seriesChoice=[];
    for(const {key,label,packs:max} of series){
      const packs=selected.get(key);
      if(!packs)continue;
      const lot=row.p.lots.find(l=>token(l.id)===key);
      const k=group+'/'+key;
      const free=Math.min(max,Math.floor((lot.free+(row.p.own?.[lot.id]||0)-(used.get(k)||0))/units));
      if(packs>free)fail(item.name+' · '+label+' · доступно '+free+' уп. Выберите серии заново.');
      used.set(k,(used.get(k)||0)+packs*units);
      item.seriesChoice.push({id:lot.id,packs,label:caption(lot)});
    }
    if(item.seriesChoice.length!==choice.length)fail(item.name+' · серия недоступна на этом складе или на выбранную дату. Выберите серии заново.');
  }
}
module.exports={search,assigned,apply,validChoice,forEditor};
