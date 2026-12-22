const {read,condition}=require('./onec/audit');
const {ref,variant,zero,stockKey}=require('./onec/identity');
const {balances,free}=require('./onec/seriesStock');
const {validDay,moscowDay}=require('./delivery/runs');
const {warehouseFor}=require('./onec/orderRouting');
const {stores}=require('./cities');

const check=ok=>{if(!ok)throw Error('Некорректный остаток серии')};
const date=day=>day.split('-').reverse().join('.');
const line=p=>({Номенклатура_Key:p.onec_ref,Характеристика_Key:p.onec_variant});

// Кэш только для просмотра. Запись заказа сверяет остатки в 1С заново.
function cache(ttl){
  const entries=new Map();
  return {
    get(key){
      const entry=entries.get(key);
      if(entry?.until>Date.now())return entry.value;
    },
    put(key,value){
      if(entries.size>=3000)entries.delete(entries.keys().next().value);
      entries.set(key,{value,until:Date.now()+ttl});
    }
  };
}
async function limited(task,ms,fallback){
  let timer;
  try{
    return await Promise.race([task,new Promise(resolve=>{
      timer=setTimeout(()=>resolve(fallback),ms);
    })]);
  }catch{return fallback}
  finally{clearTimeout(timer)}
}
function caption(row,expiry){
  const label=[row.Номер,row.Description].map(s=>String(s??'').trim()).find(s=>s&&!ref(s)&&s!==zero);
  const suffix='до '+date(expiry);
  const hasDate=label?.includes(date(expiry))||label?.includes('до '+date(expiry).slice(0,6)+expiry.slice(2,4));
  return ['Серия',label,hasDate?'':suffix].filter(Boolean).join(' ');
}

// В подборе показываем обозначение партии и срок из справочника.
// У назначенных серий в карточке заказа остаётся полная подпись 1С.
function pickerCaption({label,expiry}){
  const code=label.split(/\s+(?:до\s+)?\d{2}\.\d{2}\.(?:\d{4}|\d{2})(?!\d)/iu,1)[0];
  return code+' до '+date(expiry.slice(2));
}

function service(query=read,resolveWarehouse=warehouseFor){
  const directory=cache(15*60000),stock=cache(30000);
  async function describe(ids){
    const unique=[...new Set(ids.map(ref).filter(Boolean))];
    const pending=unique.filter(id=>!directory.get(id));
    for(let i=0;i<pending.length;i+=20){
      const batch=pending.slice(i,i+20);
      const rows=await query('Catalog_СерииНоменклатуры',['Ref_Key','Номер','Description','ГоденДо','DeletionMark'],
        condition(batch,'Ref_Key'),batch.length+1,'',0,true);
      for(const r of rows){
        const id=ref(r.Ref_Key),expiry=r.ГоденДо?.slice(0,10);
        if(!batch.includes(id)||r.DeletionMark!==false||!validDay(expiry)||expiry<='0001-01-01')continue;
        directory.put(id,{expiry,label:caption(r,expiry)});
      }
    }
    return new Map(unique.map(id=>[id,directory.get(id)]));
  }

  async function assigned(rows){
    const ids=rows.flatMap(r=>r.series?.map(l=>l.id)||[]);
    if(!ids.length)return;
    const labels=await limited(describe(ids),3000,new Map());
    for(const r of rows){
      if(r.series)r.series=r.series.map(({id,packs})=>({packs,label:labels.get(id)?.label}));
    }
  }

  async function available(products,warehouse,day){
    const key=p=>warehouse+'/'+stockKey(line(p));
    const missing=products.filter(p=>!stock.get(key(p)));
    if(missing.length){
      const groups=await balances({Склад_Key:warehouse,Товары:missing.map(p=>({
        ...line(p),Склад_Key:warehouse,ВариантОбеспечения:'Отгрузить'
      }))},null,check,query);
      for(const [k,g] of groups)stock.put(warehouse+'/'+k,[...g.lots.values()]);
    }
    const lots=p=>stock.get(key(p))||[];
    const labels=await describe(products.flatMap(p=>lots(p).filter(l=>free(l)>0).map(l=>l.id)));
    return products.map(p=>{
      const result={id:p.id,sku:p.sku,series:[]};
      const list=lots(p);
      if(list.length===1&&list[0].id===zero)return result;
      const positive=list.filter(l=>free(l)>=p.onec_units);
      if(!list.length||list.some(l=>l.id===zero)||positive.some(l=>!labels.get(l.id)))return {...result,unknown:true};
      // Как при распределении заказа, сначала используем ближайшие годные
      // партии. Общий доступный остаток уже выражен в упаковках.
      let remaining=p.available;
      for(const lot of positive.filter(l=>labels.get(l.id).expiry>day)
        .sort((a,b)=>labels.get(a.id).expiry.localeCompare(labels.get(b.id).expiry)||a.id.localeCompare(b.id))){
        const packs=Math.min(remaining,Math.floor(free(lot)/p.onec_units));
        if(!packs)break;
        result.series.push({label:pickerCaption(labels.get(lot.id)),packs});
        remaining-=packs;
      }
      if(!result.series.length)result.noneAvailable=true;
      return result;
    });
  }

  async function search(db,{ids,store,date}){
    if(!stores.includes(store)||typeof ids!=='string'||ids.length>274||
       !/^[1-9]\d{0,9}(,[1-9]\d{0,9}){0,24}$/.test(ids)||ids.split(',').some(id=>+id>2147483647)||
       (date&& !validDay(date)))return null;
    const warehouse=ref(resolveWarehouse(store));
    if(!warehouse)return {unavailable:true};
    const {rows}=await db.query(`SELECT id,sku,onec_ref,onec_pack,onec_variant,onec_units,store_stock
      FROM products WHERE id=ANY($1::int[]) AND active AND price>0 AND onec_issue IS NULL`,[ids.split(',')]);
    const products=rows.map(p=>({...p,available:p.store_stock?.[store]})).filter(p=>
      ref(p.onec_ref)&&ref(p.onec_pack)&&variant(p.onec_variant)&&Number.isSafeInteger(p.onec_units)&&p.onec_units>0&&
      Number.isSafeInteger(p.available)&&p.available>0);
    if(!products.length)return {items:[]};
    const today=moscowDay();
    const items=await limited(available(products,warehouse,date>today?date:today),8000,null);
    return items?{items}:{unavailable:true};
  }
  return {search,assigned};
}
module.exports={service,...service()};
