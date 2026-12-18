const {read,condition}=require('./audit');
const {group}=require('./availability');
const {CatalogError}=require('../catalogImportGuard');

const priceName='Оптовый прайс';
const warehouses=require('../cities').stores;
const sku=x=>String(x||'').trim().toUpperCase();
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
 const codes=new Map(),seen=new Set(),counts=new Map();
 for(const p of items)counts.set(sku(p.sku),(counts.get(sku(p.sku))||0)+1);
 for(;;){
  const page=await query('Catalog_Номенклатура',['Ref_Key','Артикул'],'DeletionMark eq false and IsFolder eq false',1500,'Ref_Key',seen.size);
  if(!page.length)break;
  for(const r of page){
   ensure(r.Ref_Key&&!seen.has(r.Ref_Key)&&seen.size<250000);
   seen.add(r.Ref_Key);
   const k=sku(r.Артикул);
   if(k&&counts.get(k)===1)codes.set(k,codes.has(k)?null:r.Ref_Key);
  }
 }
 const ids=[...codes.values()].filter(Boolean),data=new Map();
 const stats={source:priceName,matched:ids.length,priced:0,ambiguous:items.length-ids.length,byStore:Object.fromEntries(warehouses.map(n=>[n,0]))};
 async function batch(keys,index){
  const filter=condition(keys);
  const get=async(path,cols)=>{
   const rows=await query(path,[key,...cols],filter,4000);
   ensure(rows.length<4000&&rows.every(r=>keys.includes(r[key])));
   return rows;
  };
  const prices=latest(await get('InformationRegister_ЦеныНоменклатуры25_RecordType',['ВидЦены_Key','Цена','Period']),type,at);
  const parts=[];
  for(const [name,field,...fields] of sets){
   const rows=await get('AccumulationRegister_'+name+'/Balance',[field,...fields]);
   for(const r of rows){
    r[wh]=String(r[field]).match(/[a-f0-9-]{36}/i)?.[0];
    ensure(r[wh]&&fields.filter(f=>f.endsWith('Balance')).every(f=>numeric(r[f])),'1С вернула некорректные остатки в регистре «'+name+'»');
   }
   parts.push(rows);
  }
  for(const id of keys)data.set(id,{price:prices.get(id)?.price||0,stock:0,stores:{},report:{batch:index,stores:new Set()}});
  for(const r of group(...parts)){
   const name=stores.get(r[wh]),p=data.get(r[key]);
   if(!name||r.mismatch||!p.price)continue;
   p.report.stores.add(name);
   const free=Math.floor(r.values[3]);
   if(free>0){p.stores[name]=free;p.stock+=free;stats.byStore[name]++}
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
 for(const p of items){
  const match=data.get(codes.get(sku(p.sku)));
  if(match&&coverage)coverage.set(p,match.report);
  p.price=match?.price||0;
  p.store_stock=match?.stores||{};
  p.stock=match?.stock||0;
  p.in_stock=p.price>0&&p.stock>0;
  if(p.price>0)stats.priced++;
 }
 ensure(stats.priced>0,'1С не вернула ни одной подходящей оптовой цены');
 const amounts=items.filter(p=>p.price>0).map(p=>p.price);
 stats.fractional=amounts.filter(v=>!Number.isInteger(v)).length;
 stats.min=Math.min(...amounts);stats.max=Math.max(...amounts);
 return stats;
}
module.exports={wholesale,latest};
