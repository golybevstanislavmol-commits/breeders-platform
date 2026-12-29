'use strict';
// A group read uses the same registers and availability calculation as V1.
// No shop connection, import, background job or write-enabled 1C client.
const https=require('node:https');
const {stores}=require('../src/cities');
const {warehouseFor}=require('../src/onec/orderRouting');
const {ref,variant,zero}=require('../src/onec/identity');
const {registers}=require('../src/onec/stockRegisters');
const {snapshot}=require('../src/onec/stockSnapshot');
const {CatalogError}=require('../src/catalogImportGuard');
const {validDay}=require('../src/delivery/runs');

const paths=new Set(['ТоварыНаСкладах','ТоварыКОтгрузке','ЗапасыИПотребности']
  .map(name=>'AccumulationRegister_'+name+'/Balance'));
const series='Catalog_СерииНоменклатуры';
const check=(ok,reason='invalid')=>{if(!ok)throw Error(reason)};
const maxBytes=6000000;
function configure(env){
  const {SHADOW_ONEC_URL:url,SHADOW_ONEC_USER:user,SHADOW_ONEC_PASSWORD:password}=env;
  check(env.SHADOW_MODE==='mirror'&&[url,user,password].every(s=>typeof s==='string'&&s.trim()&&!/[\x00-\x1f]/.test(s)));
  check(!user.includes(':')&&!/[?#\\]/.test(url));
  const root=new URL(url);
  check(root.protocol==='https:'&&root.hostname&&!root.username&&!root.password);
  root.pathname=root.pathname.replace(/\/+$/,'').replace(/\/\$metadata$/i,'')+'/';
  const warehouses=new Map(),cfg={ONEC_PICKUP_WAREHOUSES:env.SHADOW_PICKUP_WAREHOUSES};
  for(const store of stores){
    const id=ref(warehouseFor(store,cfg));
    if(id){check(!warehouses.has(id));warehouses.set(id,store)}
  }
  check(warehouses.size);
  return {root,warehouses,authorization:'Basic '+Buffer.from(user+':'+password).toString('base64')};
}

// The three register readers only pass internal filters built from the
// configured stores or groups of at most 24 verified catalog identities.
async function get(ctx,entity,fields,filter,top){
  check(!ctx.stop&&ctx.stats.requests<128&&!ctx.deadline.aborted,'limit');
  const url=new URL(entity,ctx.cfg.root);
  url.search='?$format=json&$top='+top+'&$select='+fields.join(',')+'&$filter='+encodeURIComponent(filter);
  const signal=AbortSignal.any([ctx.deadline,AbortSignal.timeout(18000)]);
  ctx.stats.requests++;
  if(entity===series)ctx.stats.directoryReads++;
  else if(top===4000)ctx.stats.batches++;
  else ctx.stats.warehouseReads++;
  const res=await new Promise((resolve,reject)=>https.get(url,{
    method:'GET',signal,rejectUnauthorized:true,
    headers:{Authorization:ctx.cfg.authorization,Accept:'application/json','Accept-Encoding':'identity'}
  },resolve).once('error',reject));
  try{
    if([401,403,429].includes(res.statusCode))ctx.stop='HTTP'+res.statusCode;
    if(res.statusCode!==200)throw Error('HTTP'+res.statusCode);
    check(/^application\/json(?:\s*;|$)/i.test(res.headers['content-type']));
    check(!res.headers['content-length']||Number(res.headers['content-length'])<=maxBytes,'size');
    const chunks=[];
    let bytes=0;
    for await(const data of res){
      bytes+=data.length;ctx.bytes+=data.length;
      check(ctx.bytes<=96000000,'limit');
      check(bytes<=maxBytes,'size');
      chunks.push(data);
    }
    const page=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)));
    const rows=page.value??page.d?.results,count=page['odata.count']??page['@odata.count']??page.d?.__count;
    // stockRegisters understands 'format' as a signal to discard that
    // register's partial warehouse result and re-read it in item batches.
    check(Array.isArray(rows)&&rows.length<=top&&!page['odata.nextLink']&&!page['@odata.nextLink']&&!page.d?.__next&&
      (count==null||String(count)===String(rows.length)),'format');
    return rows;
  }finally{res.destroy()}
}

function packages(source){
  check(Array.isArray(source)&&source.length>0&&source.length<=50000,'catalog');
  const ids=new Set();
  return source.map(p=>{
    check(Number.isSafeInteger(p?.id)&&p.id>0&&!ids.has(p.id)&&p.onec_issue==null&&
      ref(p.onec_ref)&&ref(p.onec_pack)&&variant(p.onec_variant)&&
      Number.isInteger(p.onec_units)&&p.onec_units>0&&p.onec_units<=1000000,'catalog');
    ids.add(p.id);
    // stockSnapshot writes .next into each product. Never mutate the caller's catalog.
    return {id:p.id,onec_ref:ref(p.onec_ref),onec_variant:variant(p.onec_variant),onec_units:p.onec_units,
      store_stock:{...p.store_stock}};
  });
}
const filterFor=(ids,key)=>ids.map(id=>key+" eq guid'"+id+"'").join(' or ');
async function readRegisters(ctx,products){
  const ids=[...new Set(products.map(p=>p.onec_ref))],stores=[...ctx.cfg.warehouses.keys()];
  const filters=new Set();
  for(const id of stores){
    filters.add(filterFor([id],'Склад_Key'));
    filters.add("Склад eq cast(guid'"+id+"', 'Catalog_Склады')");
  }
  for(let i=0;i<ids.length;i+=24)filters.add(filterFor(ids.slice(i,i+24),'Номенклатура_Key'));
  // The old desk needs document references for its own existing reservations.
  // The shadow only creates trial orders and never consumes those references.
  return registers(ids,stores,(path,fields,filter,top)=>{
    check(paths.has(path)&&filters.has(filter)&&(top===8000||top===4000));
    return get(ctx,path,fields.filter(f=>f!=='ДокументОтгрузки'),filter,top);
  });
}
const validLabel=s=>typeof s==='string'&&s.length<=256&&!/[\x00-\x1f]/.test(s)&&!ref(s)&&s!==zero;
async function directory(ctx,stock,known){
  const needed=new Set(),labels=new Map();
  for(const row of stock){
    if(row.available>0&&row.tracked)for(const [id,free] of Object.entries(row.lots)){
      if(free>0)needed.add(id);
    }
  }
  const keys=[];
  for(const id of needed){
    check(ref(id),'directory');
    const row=known.get(id);
    if(ref(row?.id)===id&&validDay(row.expiry)&&row.expiry>'0001-01-01'&&validLabel(row.label))
      labels.set(id,{id,expiry:row.expiry,label:row.label});
    else keys.push(id);
  }
  for(let i=0;i<keys.length;i+=20){
    const batch=keys.slice(i,i+20);
    const rows=await get(ctx,series,['Ref_Key','Номер','Description','ГоденДо','DeletionMark'],
      filterFor(batch,'Ref_Key'),batch.length+1);
    check(rows.length===batch.length,'directory');
    for(const r of rows){
      const id=ref(r.Ref_Key),expiry=r.ГоденДо?.slice(0,10);
      check(batch.includes(id)&&!labels.has(id)&&r.DeletionMark===false&&validDay(expiry)&&expiry>'0001-01-01','directory');
      const label=[r.Номер,r.Description].map(v=>String(v??'').trim()).find(v=>v&&validLabel(v))||'';
      labels.set(id,{id,label,expiry});
    }
  }
  return labels;
}
function group(p){return p.onec_ref+'/'+p.onec_variant}
async function build(ctx,source,known){
  check(known instanceof Map,'directory');
  const products=packages(source);
  ctx.stats.products=products.length;ctx.stats.phase='registers';
  const parts=await readRegisters(ctx,products);
  ctx.stats.phase='snapshot';
  const {stock}=snapshot(products,ctx.cfg.warehouses,parts);
  // An absent key is a confirmed zero only after all three registers have
  // returned complete results and V1's warehouse coverage checks have passed.
  const seen=new Set();
  for(const part of parts)for(const row of part)
    seen.add(row.Номенклатура_Key+'/'+row.Характеристика_Key+'/'+row.Склад_Key);
  ctx.stats.phase='directory';
  const labels=await directory(ctx,stock,known),groups=new Map();
  ctx.stats.phase='assemble';
  for(const row of stock){
    const key=row.item+'/'+row.variant;
    if(!groups.has(key))groups.set(key,new Map());
    const empty=!seen.has(key+'/'+row.warehouse);
    const available=empty?0:Number.isSafeInteger(row.available)?Math.max(0,row.available):null;
    if(available==null)ctx.stats.unknown++;
    if(available===0)ctx.stats.zeros++;
    const lots=available>0?Object.entries(row.lots).filter(([,free])=>free>0)
      .map(([id,free])=>({...labels.get(id),free}))
      .sort((a,b)=>a.expiry.localeCompare(b.expiry)||a.id.localeCompare(b.id)):[];
    groups.get(key).set(ctx.cfg.warehouses.get(row.warehouse),{
      tracked:empty?false:available==null?null:row.tracked,available,lots,stale:false
    });
  }
  const result=new Map();
  for(const p of products){
    const entries=groups.get(group(p)),balances={},byStore=new Map();
    for(const [name,row] of entries){
      if(row.available!=null)balances[name]=Math.floor(row.available/p.onec_units);
      byStore.set(name,{...row,store_stock:balances});
    }
    result.set(p.id,byStore);
  }
  check(result.size===products.length&&!ctx.deadline.aborted,'incomplete');
  ctx.stats.products=result.size;ctx.stats.series=labels.size;
  return result;
}

function createInventory(env){
  let cfg,pause=0,active=false;
  const counters={requests:0,products:0,series:0,warehouseReads:0,batches:0,directoryReads:0,zeros:0,unknown:0};
  const stats={attempts:0,success:0,last:'idle',phase:'idle',...counters};
  try{cfg=configure(env)}catch{stats.last='disabled'}
  async function load(products,known=new Map()){
    if(!cfg||active||Date.now()<pause)throw Error('inventory_read');
    active=true;stats.attempts++;Object.assign(stats,counters,{phase:'catalog'});
    const ctx={cfg,stats,deadline:AbortSignal.timeout(120000),bytes:0};
    try{
      const data=await build(ctx,products,known);
      stats.success++;stats.last='ok';stats.phase='ready';
      return data;
    }catch(error){
      const code=ctx.stop||error?.message;
      stats.last=/^HTTP[1-5]\d\d$/.test(code)?code:['size','format','catalog','directory','limit','incomplete'].includes(code)?code:'failed';
      if(error instanceof CatalogError)stats.last='coverage';
      if(code==='empty warehouse')stats.last='empty';
      if(ctx.stop)pause=Date.now()+900000;
      throw Error('inventory_read');
    }finally{active=false}
  }
  return {load,health:()=>({...stats})};
}
module.exports={createInventory};
