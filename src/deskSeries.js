const {ref,zero}=require('./onec/identity');
const {validDay,moscowDay}=require('./delivery/runs');
const {warehouseFor}=require('./onec/orderRouting');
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

function forProduct(p,store,day){
  const result={id:p.id,sku:p.sku,series:[]};
  if(p.tracked===false)return result;
  if(!p.tracked||!p.lots?.length)return {...result,unknown:true};
  let remaining=p.store_stock[store];
  for(const lot of p.lots){
    if(lot.free<p.onec_units)continue;
    if(!lot.expiry)return {...result,series:[],unknown:true};
    if(lot.expiry<=day)continue;
    const packs=Math.min(remaining,Math.floor(lot.free/p.onec_units));
    if(!packs)break;
    result.series.push({label:pickerCaption(lot),packs});
    remaining-=packs;
  }
  if(!result.series.length)result.noneAvailable=true;
  return result;
}

// Подбор всегда читает локальный снимок, включая первый запуск и сбои 1С.
async function search(db,{ids,store,date},resolveWarehouse=warehouseFor){
  if(!stores.includes(store)||typeof ids!=='string'||ids.length>274||
     !/^[1-9]\d{0,9}(,[1-9]\d{0,9}){0,24}$/.test(ids)||ids.split(',').some(id=>+id>2147483647)||
     (date&& !validDay(date)))return null;
  const warehouse=ref(resolveWarehouse(store));
  if(!warehouse)return {unavailable:true};
  const {rows}=await db.query(`SELECT p.id,p.sku,p.store_stock,p.onec_units,s.tracked,
      s.checked_at < now()-interval '10 minutes' AS stale,
      (SELECT jsonb_agg(jsonb_build_object('label',d.label,'expiry',d.expiry,'free',lot.value)
        ORDER BY d.expiry,lot.key)
       FROM jsonb_each(s.lots) lot LEFT JOIN onec_series d ON d.id=lot.key::uuid) AS lots
    FROM products p LEFT JOIN onec_series_stock s ON s.item=p.onec_ref
      AND s.variant=coalesce(p.onec_variant,$3::uuid) AND s.warehouse=$2
    WHERE p.id=ANY($1::int[]) AND p.active AND p.price>0 AND p.onec_issue IS NULL
      AND p.onec_ref IS NOT NULL AND p.onec_pack IS NOT NULL AND p.onec_units>0`,[ids.split(','),warehouse,zero]);
  const today=moscowDay();
  const products=rows.filter(p=>Number.isSafeInteger(p.store_stock?.[store])&&p.store_stock[store]>0);
  const items=products.map(p=>forProduct(p,store,date>today?date:today));
  return products.some(p=>p.stale)?{items,stale:true}:{items};
}
module.exports={search,assigned};
