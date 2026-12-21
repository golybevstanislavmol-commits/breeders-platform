const {read,condition}=require('./audit');
const {group}=require('./availability');
const {CatalogError}=require('../catalogImportGuard');

const priceName='Оптовый прайс';
const warehouses=require('../cities').stores;
const {ref,variant,zero,guid}=require('./identity');
const key='Номенклатура_Key',wh='Склад_Key';
const sets=[
 ['ТоварыНаСкладах',wh,'ВНаличииBalance'],
 ['ТоварыКОтгрузке',wh,'КОтгрузкеBalance','ВРезервеBalance'],
 ['ЗапасыИПотребности','Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','Назначение_Key','ПоступитBalance']
];
function ensure(ok,message='Неполный ответ 1С'){if(!ok)throw new CatalogError(message)}
const numeric=v=>(typeof v==='number'||typeof v==='string'&&v.trim()!=='')&&Number.isFinite(+v);
function latest(rows,type,at){
 const prices=new Map();
 for(const r of rows){
  ensure(r.ВидЦены_Key,'1С не вернула вид цены');
  if(r.ВидЦены_Key!==type)continue;
  ensure(numeric(r.Цена),'1С вернула некорректную оптовую цену');
  const time=Date.parse(r.Period+(/Z$|[+-]\d\d:\d\d$/.test(r.Period)?'':'+03:00'));
  ensure(Number.isFinite(time));
  if(time>at)continue;
  const old=prices.get(r[key]),value=Number(r.Цена);
  const price=Number.isFinite(value)&&value>0&&Math.abs(value*100-Math.round(value*100))<1e-6?value:0;
  if(!old||time>old.time)prices.set(r[key],{price,time});
  else if(old.time===time&&old.price!==price)old.price=0;
 }
 return prices;
}
// Цена в базовых единицах пересчитывается только при известном коэффициенте.
// Цена конкретной упаковки имеет приоритет. Записи соседних фасовок не смешиваем.
function packagePrice(p,rows,type,at){
 const exact=[],base=[];
 for(const r of rows){
  ensure(r.ВидЦены_Key,'1С не вернула вид цены');
  if(r.ВидЦены_Key!==type)continue;
  ensure(variant(r.ХарактеристикаЦО_Key)&&variant(r.УпаковкаЦО_Key)&&variant(r.Упаковка_Key),'Проверьте GUID цены 1С');
  if(variant(r.ХарактеристикаЦО_Key)!==variant(p.onec_variant))continue;
  const pack=variant(r.УпаковкаЦО_Key);
  if(pack===p.onec_pack)exact.push(r);
  else if(pack===zero||pack===p.baseUnit)base.push(r);
 }
 const convert=r=>{
  const unit=variant(r.Упаковка_Key);
  if(!numeric(r.Цена))throw new CatalogError('1С вернула некорректную оптовую цену');
  const factor=unit===p.onec_pack?1:unit===zero||unit===p.baseUnit?p.onec_units:0;
  const cents=Number(r.Цена)*100*factor;
  const price=Math.abs(cents-Math.round(cents))<1e-6?Math.round(cents)/100:0;
  return {...r,Цена:price};
 };
 const price=list=>latest(list.map(convert),type,at).get(p.onec_ref)?.price;
 return price(exact)??price(base)??0;
}
async function wholesale(items,query=read,at=Date.now(),coverage){
 const dict=async(name,label)=>{
  const rows=await query('Catalog_'+name,['Ref_Key','Description'],'DeletionMark eq false',2000);
  const hits=rows.filter(r=>r.Description?.trim()===label);
  ensure(rows.length<2000&&hits.length===1&&hits[0].Ref_Key,'1С не подтвердила справочник «'+label+'»');
  return hits[0].Ref_Key;
 };
 const type=await dict('ВидыЦен',priceName);
 const stores=new Map();
 for(const name of warehouses)stores.set(await dict('Склады',name),name);
 const ids=[...new Set(items.map(p=>p.onec_ref))];
 ensure(ids.every(guid)&&items.every(p=>guid(p.onec_pack)&&p.onec_units>0&&variant(p.onec_variant)), 'Нет подтверждённой привязки 1С');
 const byId=new Map(ids.map(id=>[id,[]]));
 for(const p of items)byId.get(p.onec_ref).push(p);
 const stats={source:priceName,matched:items.length,priced:0,byStore:Object.fromEntries(warehouses.map(n=>[n,0]))};
 async function batch(keys,index){
  const filter=condition(keys);
  const get=async(path,cols)=>{
   const rows=await query(path,[key,...cols],filter,4000);
   for(const r of rows)r[key]=ref(r[key]);
   ensure(rows.length<4000&&rows.every(r=>keys.includes(r[key])));
   return rows;
  };
  const prices=await get('InformationRegister_ЦеныНоменклатуры25_RecordType',
   ['ВидЦены_Key','Цена','Period','УпаковкаЦО_Key','Упаковка_Key','ХарактеристикаЦО_Key']);
  const parts=[];
  for(const [name,field,...fields] of sets){
   const rows=await get('AccumulationRegister_'+name+'/Balance',[field,'Характеристика_Key',...fields]);
   for(const r of rows){
    r[wh]=String(r[field]).match(/[a-f0-9-]{36}/i)?.[0];
    ensure(variant(r.Характеристика_Key)&&r[wh]&&fields.filter(f=>f.endsWith('Balance')).every(f=>numeric(r[f])),'1С вернула некорректные остатки в регистре «'+name+'»');
   }
   parts.push(rows);
  }
  const split=rows=>{
   const index=new Map();
   for(const r of rows){
    const id=r[key];
    if(!index.has(id))index.set(id,[]);
    index.get(id).push(r);
   }
   return index;
  };
  const amounts=split(prices),balances=parts.map(split);
  for(const id of keys)for(const p of byId.get(id)){
   p.price=packagePrice(p,amounts.get(id)||[],type,at);
   p.stock=0;
   p.store_stock={};
   const report={batch:index,stores:new Set()};
   coverage?.set(p,report);
   const rows=balances.map(m=>(m.get(id)||[]).filter(r=>variant(r.Характеристика_Key)===variant(p.onec_variant)));
   for(const r of group(...rows)){
    const name=stores.get(r[wh]);
    if(!name||r.mismatch||!p.price)continue;
    report.stores.add(name);
    const free=Math.floor(r.values[3]/p.onec_units);
    if(free>0){p.store_stock[name]=free;p.stock+=free;stats.byStore[name]++}
   }
   p.in_stock=p.price>0&&p.stock>0;
   if(p.price>0)stats.priced++;
  }
 }
 let cursor=0,failed=false;
 async function worker(){
  while(!failed&&cursor<ids.length){
   const keys=ids.slice(cursor,cursor+24);cursor+=24;
   try{await batch(keys,cursor/24)}catch(e){failed=true;throw e}
  }
 }
 // Дождаться остальных запросов до освобождения общей блокировки импорта.
 const workers=await Promise.allSettled([worker(),worker(),worker()]);
 const error=workers.find(r=>r.status==='rejected');
 if(error)throw error.reason;
 ensure(stats.priced>0,'1С не вернула ни одной подходящей оптовой цены');
 const amounts=items.filter(p=>p.price>0).map(p=>p.price);
 stats.fractional=amounts.filter(v=>!Number.isInteger(v)).length;
 stats.min=Math.min(...amounts);stats.max=Math.max(...amounts);
 return stats;
}
module.exports={wholesale,latest,packagePrice};
