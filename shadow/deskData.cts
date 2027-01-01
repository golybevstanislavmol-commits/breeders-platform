'use strict';
import type { Row, Db, Snapshot, HistoryService } from './serverTypes.cts';
const {readOnly}=require('./source.cts');
const {stores}=require('../src/cities');
const pickup=require('../src/pickup');
const warehouseLabel=require('../src/warehouseLabel');
const {warehouseFor}=require('../src/onec/orderRouting');
const {zero,ref,variant}=require('../src/onec/identity');
const {forCheckout}=require('./catalog.cts');
const {forProduct,validChoice,seriesGroup}=require('../src/deskSeries');
const {planRows}=require('./deskPlan.mts');
const {moscowDay,validDay}=require('../src/delivery/runs');

// Use the original desk's package identity, with the same exception for verified
// no-price packages as in V2. The private source connection has search_path=pg_catalog.
const archived='[Аа][Рр][Хх][Ии][Вв]|^[[:space:]]*del[-[:space:]]';
const allowed=`p.onec_issue IS NULL AND p.onec_ref::text <> '${zero}' AND p.onec_pack::text <> '${zero}'
  AND p.onec_units BETWEEN 1 AND 1000000
  AND ((p.active AND p.price>0) OR (p.price=0 AND btrim(p.sku)<>''
       AND p.sku !~* '${archived}' AND p.name !~* '${archived}'))`;
const sameGroup=`s.item::text=p.onec_ref::text AND s.variant::text=coalesce(p.onec_variant::text,'${zero}')`;
const fresh="s.checked_at::timestamptz >= now()-interval '10 minutes'";

// Same list as managerLinks.orderManagers. Its submit path takes a FOR SHARE
// lock and fetches the 1C reference. Re-read the public version pair instead.
async function managers(db: Db){
  const {rows}=await db.query(`SELECT u.id::int,u.name,m.revision::int
    FROM public.users u JOIN public.ut_managers m ON m.uid=u.id
    WHERE u.role IN ('manager','lead_manager') AND NOT u.is_admin AND NOT u.desk_guest
      AND m.manager_ref IS NOT NULL AND m.manager_ref::text <> '${zero}'
    ORDER BY u.name,u.id`);
  return rows.map((m: Row)=>({...m,value:m.id+':'+m.revision}));
}
const pickupKeys=['point','city','address','hours','note'];
const containsGuid=/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i;
async function pickupRows(db: Db){
  try{return pickupOf(await require('./deskTerms.mts').readCheckout(db))}
  catch(error){if(error instanceof SyntaxError)return [];throw error}
}
function pickupOf(saved: Row){
  if(!saved||typeof saved!=='object')return [];
  // The same order and legacy text parser as checkout.config. Never return
  // the rest of checkout settings, hidden locations, or 1C references.
  const cfg={pickup:saved.pickup===true,
    pickup_points:Array.isArray(saved.pickup_points)?saved.pickup_points.map((s: unknown)=>String(s).trim()).filter(Boolean):[],
    pickup_locations:Array.isArray(saved.pickup_locations)?saved.pickup_locations.filter((r: Row)=>r?.enabled===true):undefined};
  pickup.configure(cfg);
  return pickup.locations(cfg).filter((r: Row)=>typeof r.point==='string'&&r.point.trim()&&
      pickupKeys.every(k=>r[k]==null||typeof r[k]==='string'&&!containsGuid.test(r[k])))
    .map((r: Row)=>Object.fromEntries(pickupKeys.map(k=>[k,r[k]??''])));
}
function amounts(data: unknown,explicit=false){
  if(!data||typeof data!=='object'||Array.isArray(data))return null;
  const result: Record<string, number>={};
  for(const store of stores){
    const n=(data as Record<string, unknown>)[store];
    if(n==null)continue;
    if(typeof n!=='number'||!Number.isSafeInteger(n))return null;
    if(n>0||explicit&&n===0)result[store]=n;
  }
  return result;
}

// V1 stockSync only updates products with a price. A no-price package can
// share an item/variant with a priced one. Use the same group's free units.
async function stockRows(db: Db,warehouses: Map<string, string>){
  const {rows}=await db.query(`WITH balances AS (
      SELECT s.item,s.variant,s.available,w.store FROM public.onec_series_stock s
      JOIN unnest($1::text[], $2::text[]) AS w(id,store) ON w.id=s.warehouse::text
      WHERE ${fresh} AND s.available IS NOT NULL
    )
    SELECT p.id::int, CASE WHEN p.stock_snapshot_at >= now()-interval '10 minutes'
      THEN p.store_stock::jsonb END AS amounts,false AS unpriced FROM public.products p
      WHERE p.price>0 AND ${allowed}
    UNION ALL
    SELECT p.id::int, jsonb_object_agg(s.store,floor(s.available::numeric/p.onec_units))
        FILTER (WHERE s.store IS NOT NULL),true
      FROM public.products p LEFT JOIN balances s ON ${sameGroup}
      WHERE p.price=0 AND ${allowed} GROUP BY p.id`,
    [[...warehouses.values()],[...warehouses.keys()]]);
  return new Map(rows.map((p: Row)=>[p.id,amounts(p.amounts,p.unpriced)]));
}

async function inventoryRows(db: Db,ids: number[],store: string,warehouse: string,feed: Row){
  const fields=`p.id::int,p.sku,p.onec_ref,p.onec_variant,p.onec_units::int,p.onec_pack,p.price=0 AS unpriced,
      (p.price*100)::bigint::text AS price_cents`;
  // Revalidate prices and identities. The running feed supplies both counts
  // and series, so there is no need to fetch a second copy of the lots.
  if(feed.availability()){
    const {rows}=await db.query(`SELECT ${fields} FROM public.products p
      WHERE p.id=ANY($1::int[]) AND ${allowed} ORDER BY p.id`,[ids]);
    return rows;
  }
  const {rows}=await db.query(`SELECT ${fields},
      p.stock_snapshot_at >= now()-interval '10 minutes' AS stock_fresh,
      CASE WHEN p.price>0 AND p.stock_snapshot_at >= now()-interval '10 minutes' THEN p.store_stock::jsonb
           WHEN s.available IS NOT NULL AND ${fresh}
           THEN jsonb_build_object($3::text,floor(s.available::numeric/p.onec_units)) END AS store_stock,
      CASE WHEN p.price>0 THEN p.stock::int END AS stock,
      CASE WHEN p.price>0 THEN p.stock_snapshot_at ELSE s.checked_at END AS stock_snapshot_at,
      s.tracked,s.available,NOT (${fresh}) AS stale,
      (SELECT jsonb_agg(jsonb_build_object('id',lot.key,'label',d.label,'expiry',d.expiry::date,'free',lot.value)
        ORDER BY d.expiry,lot.key)
       FROM jsonb_each(s.lots::jsonb) lot LEFT JOIN public.onec_series d ON d.id::text=lot.key) AS lots
    FROM public.products p LEFT JOIN public.onec_series_stock s ON ${sameGroup} AND s.warehouse::text=$2
    WHERE p.id=ANY($1::int[]) AND ${allowed} ORDER BY p.id`,[ids,warehouse,store]);
  return rows;
}

// A sparse, fresh V1 stock map omits zeros. In a live register snapshot
// omitted values instead mean a conflict or incomplete data for this store.
function balance(p: Row,store: string){
  if(!p.stale&&p.available!=null){
    const n=Number(p.available);
    return Number.isSafeInteger(n)?Math.max(0,n):null;
  }
  if(p.explicit||p.unpriced||!p.stock_fresh||!p.store_stock)return null;
  if(p.stale==null || p.stale && p.store_stock[store]>0){
    const n=(p.store_stock[store]||0)*p.onec_units;
    if(Number.isSafeInteger(n))return n;
  }
  return null;
}

function available(rows: Row[],store: string,date: string,feed: Row){
  feed.overlay(rows,store);
  const day=moscowDay();
  const items=rows.map((p: Row)=>{
    p.store_stock=amounts(p.store_stock,p.unpriced||p.explicit);
    const total=balance(p,store),units=p.onec_units;
    if(total==null||p.lots?.some((l: Row)=>!Number.isSafeInteger(l.free)))p.tracked=null;
    if(total!=null)p.available=total;
    // forProduct resolves FEFO, shared packaging limits, expiry and duplicate
    // series labels. Its public tokens never contain item, lot or warehouse GUIDs.
    const item=forProduct(p,store,date>day?date:day,false);
    const stock=p.store_stock||total!=null?{...p.store_stock}:null;
    if(total==null){
      if(stock)delete stock[store];
      item.stockUnknown=true;
    }else{
      stock[store]=Math.floor(total/units);
      // No lots are needed for plain goods or confirmed zero stock.
      // A fresh aggregate can be used automatically but never as a manual lot.
      if(!item.tracked||item.unknown||item.stale||!total){
        Object.assign(item,{stockOnly:true,group:seriesGroup(p),units,limit:Math.floor(total/units),
          availableUnits:total,series:[]});
        if(!total)delete item.unknown;
      }else item.supply=true;
    }
    return {...item,partial:!!(p.unpriced||p.explicit||item.stockUnknown||!p.stock_fresh),stock:p.stock,store_stock:stock,
      stock_snapshot_at:p.stock_snapshot_at};
  });
  return {items,stale:rows.some((p: Row)=>p.stale),inventoryAt:feed.availability()?.at||null};
}
const validId=(n: number)=>Number.isInteger(n)&&n>0&&n<=2147483647;
// Display-only preview for the current picker page. Reuse the same package
// check, stock overlay and expiry rules as inventory, without a source read.
// Missing or expired rows stay on the regular asynchronous inventory path.
function preview(feed: Row,snapshot: Snapshot,ids: Row,store: string,date=''){
  if(!snapshot||snapshot.stale||!stores.includes(store)||(date!==''&&!validDay(date))||
     !Array.isArray(ids)||!ids.length||ids.length>25||!ids.every(validId))return null;
  const wanted=new Set(ids);
  const rows=forCheckout(snapshot).filter((p: Row)=>wanted.has(p.id)).map((p: Row)=>({
    id:p.id,sku:p.sku,onec_ref:p.item,onec_variant:p.variant,onec_pack:p.unit,onec_units:p.factor,
    unpriced:p.cents===0
  }));
  const data=available(rows,store,date,feed);
  if(!data.inventoryAt)return null;
  const items=data.items.filter((_: Row,i: number)=>rows[i].explicit).map(({id,sku,unknown,noneAvailable,series}: { id: number; sku: string; unknown: Row; noneAvailable: Row; series: Row[] })=>({
    id,sku,unknown,noneAvailable,series:series.map(({label,packs}: Row)=>({label,packs}))
  }));
  return items.length?{store,date,inventoryAt:data.inventoryAt,items}:null;
}
function samePackage(pack: Row,row: Row){
  return !!pack && ref(pack.item) && ref(pack.unit) && variant(pack.variant) &&
    ref(pack.item)===ref(row.onec_ref) && ref(pack.unit)===ref(row.onec_pack) &&
    variant(pack.variant)===variant(row.onec_variant) && Number(pack.factor)===row.onec_units;
}
function linesOf(data: Row){
  let lines=data.items;
  if(lines==null&&typeof data.lines==='string'){
    try{lines=JSON.parse(data.lines)}catch{return null}
  }
  if(!Array.isArray(lines)||!lines.length||lines.length>100||
     !lines.every(l=>validId(l?.id)&&Number.isInteger(l.qty)&&l.qty>0&&l.qty<=999)||
     new Set(lines.map(l=>l.id)).size!==lines.length)return null;
  return lines;
}

// As on the legacy desk, only explicit choices allocate lots. Automatic
// suggestions may be stale or in shortage; they are not a reservation.
function checkChoices(lines: Row[],rows: Row,priceEdit=false){
  const used=new Map(),items=[];
  for(const {id,sku,qty,seriesChoice:choice,manualRemainder} of lines){
    const row=rows.get(id);
    if(!row||(row.sku||'')!==(sku||''))return {error:'Состав каталога изменился. Подберите товар заново.'};
    const item={id,sku:row.sku,qty} as Row;
    items.push(item);
    if(choice==null){
      if(row.stockUnknown&&priceEdit)item.stockUnknown=true;
      else if(row.stockUnknown)return {error:'Нет свежих данных по складу. Обновите остатки и повторите оформление.'};
      continue;
    }
    if(!validChoice(choice))return {error:'Проверьте выбранные серии.'};
    const assigned=choice.reduce((n: Row,l: Row)=>n+l.packs,0);
    // A partial assignment must be acknowledged by the desk. Always derive
    // the remainder and validate the allocated packs from the live snapshot.
    if(assigned>qty||assigned<qty&&manualRemainder!==String(qty-assigned))
      return {error:'Проверьте распределение по сериям и количество под обеспечение.'};
    if(assigned<qty)item.shortage=qty-assigned;
    const fail=(message: string)=>({error:message,seriesNotice:{message,productId:id,qty,edit:false,
      choice:choice.map(({key,packs}: { key: string; packs: Row[] })=>({key,packs}))}});
    if(!row.tracked||row.unknown||row.stale||row.stockOnly||row.stockUnknown)
      return fail('Нет свежих остатков по сериям. Обновите данные или выберите автоматический подбор.');
    const total=(used.get(row.group)||0)+assigned*row.units;
    if(total>row.availableUnits)return fail('Превышен общий остаток на складе. Проверьте количество и фасовку.');
    used.set(row.group,total);
    item.seriesChoice=[];
    for(const {key,packs} of choice){
      const lot=row.series.find((l: Row)=>l.key===key);
      if(!lot)return fail('Серия недоступна на этом складе или на выбранную дату. Выберите серии заново.');
      const k=row.group+'/'+key;
      const allocated=(used.get(k)||0)+packs*row.units;
      if(packs>lot.packs||allocated>lot.freeUnits)return fail(lot.label+' · недостаточно упаковок. Выберите серии заново.');
      used.set(k,allocated);
      item.seriesChoice.push({key,packs,label:lot.label});
    }
  }
  // Compute automatic shortages only after every explicit assignment was
  // validated. Do not trust a client-supplied shortage, or reserve any stock.
  const cart=new Map(items.filter(line=>!line.stockUnknown).map(line=>[line.id,{...line,p:rows.get(line.id)}]));
  const plan=planRows(cart,rows);
  for(const line of items){
    const n=plan.get(line.id)?.shortage;
    if(n)line.shortage=n;
  }
  return {items};
}

async function readCatalog(db: Db){
  const {rows:products}=await db.query(`SELECT p.id::int,p.onec_ref,p.onec_pack,p.onec_variant,
      p.onec_units::int,p.price=0 AS unpriced,CASE WHEN p.price>0 THEN p.store_stock::jsonb END AS store_stock,
      CASE WHEN p.price>0 THEN p.stock_snapshot_at END AS stock_snapshot_at
    FROM public.products p WHERE ${allowed} ORDER BY p.id`);
  const {rows:lots}=await db.query(`SELECT id::text,label,expiry::text FROM public.onec_series
    WHERE expiry>=current_date AND label IS NOT NULL`);
  return {products,known:new Map(lots.map((r: Row)=>[r.id,r]))};
}

// Restore a snapshot only from the imported, read-only tables. Series stock
// counts units per item/variant. The product map counts packs, never units.
async function storedInventory(db: Db,warehouses: Map<string, string>){
  if(!warehouses.size||new Set(warehouses.values()).size!==warehouses.size)return null;
  const {products,known}=await readCatalog(db);
  const {rows}=await db.query(`SELECT item,variant,warehouse,tracked,available,lots,checked_at
    FROM public.onec_series_stock WHERE warehouse=ANY($1::uuid[])`,[[...warehouses.values()]]);
  const key=(id: number,v: string,warehouse: string)=>[id,v||zero,warehouse].join('/');
  const saved=new Map(rows.map((row: Row)=>[key(row.item,row.variant,row.warehouse),row]));
  const day=moscowDay(),now=Date.now(),balances=new Map();
  const stamp=(value: string)=>{
    const at=value?new Date(value).getTime():0;
    return at>0&&at<=now?at:0;
  };
  let time=Infinity;
  for(const p of products){
    if(!ref(p.onec_ref)||!variant(p.onec_variant)||!ref(p.onec_pack)||!Number.isSafeInteger(p.onec_units)||p.onec_units<1)continue;
    const byStore=new Map(),stock: Row={};
    const recorded=stamp(p.stock_snapshot_at);
    for(const [store,warehouse] of warehouses){
      const r=saved.get(key(p.onec_ref,p.onec_variant,warehouse));
      const units=r?.available==null?null:Number(r.available);
      const checked=r&&units!=null&&Number.isSafeInteger(units)&&units>=0?stamp(r.checked_at):0;
      const packs=p.store_stock?.[store];
      const counted=Number.isSafeInteger(packs)&&packs>=0&&Number.isSafeInteger(packs*p.onec_units)?recorded:0;
      const at=Math.max(checked,counted);
      const state: {tracked:boolean|null;available:number|null;lots:Row[];stale:boolean;store_stock:Row}={tracked:null,available:null,lots:[],stale:false,store_stock:stock};
      byStore.set(store,state);
      // The V1 product map is sparse. An absent key in a newer map must
      // not bring back a balance from a previous synchronization.
      if(!at||recorded>at)continue;
      time=Math.min(time,at);
      // Never join previous series to a newer aggregate. Equal timestamps
      // belong to a single V1 sync, so retain its exact count of free units.
      state.available=checked>=counted?units!:packs*p.onec_units;
      stock[store]=Math.floor(state.available/p.onec_units);
      if(!r||checked<counted)continue;
      state.tracked=r.tracked;
      if(!state.tracked||!units)continue;
      for(const [id,free] of Object.entries<number>(r.lots||{})){
        const lot=known.get(ref(id));
        if(!lot||!validDay(lot.expiry)||lot.expiry<=day||containsGuid.test(lot.label)||
          !Number.isSafeInteger(free)||free<=0)continue;
        state.lots.push({...lot,free});
      }
      state.lots.sort((a,b)=>a.expiry.localeCompare(b.expiry)||a.id.localeCompare(b.id));
    }
    balances.set(p.id,byStore);
  }
  return Number.isFinite(time)?{time,products,known,balances}:null;
}

function createDesk(env: NodeJS.ProcessEnv,archiveService: HistoryService,intake=false,cache: Row){
  const source=(work: Row)=>readOnly(env.SHADOW_SOURCE_URL,env.SHADOW_PG_CA,work);
  const terms=require('./deskTerms.mts').create(source,env);
  const buyers=require('./deskBuyers.cts').create(source,archiveService,intake);
  const settings={ONEC_PICKUP_WAREHOUSES:env.SHADOW_PICKUP_WAREHOUSES};
  const map=new Map<string,string>(stores.map((id: string)=>[id,ref(warehouseFor(id,settings))]).filter(([,value]: Row[])=>value));
  const warehouses=[...map.keys()].map(id=>({id,name:warehouseLabel(id)}));
  const options=({form=false,customer=false}: { form?: boolean; customer?: boolean }={})=>source(async (db: Db)=>{
    const staff=customer?{}:{warehouses,managers:await managers(db),inventoryAt:feed.availability()?.at||null};
    if(!form)return {...staff,pickup:await pickupRows(db)};
    const {pickup,settings,validate}=await terms.receiving(db,pickupOf);
    return {...staff,pickup,settings,...(customer&&{validate})};
  });
  const feed=require('./deskRefresh.cts').refresher({
    registers:require('./deskLive.cts').createInventory(env),stores:[...map.keys()],
    cache,warehouseKeys:[...map.entries()],read:()=>source(readCatalog),
    fallback:()=>source((db: Db)=>storedInventory(db,map))
  });
  let cached: Row | null | undefined,until=0;
  function stocks(snapshot: Snapshot){
    const current=feed.availability(snapshot);
    if(current)return Promise.resolve(current.stocks);
    if(!cached||Date.now()>=until){
      until=Date.now()+30000;
      cached=source((db: Db)=>stockRows(db,map)).catch((error: Row)=>{cached=null;throw error});
    }
    return cached;
  }
  async function inventory({ids,store,date=''}: { ids: string | number[]; store: string; date?: string }){
    if(typeof ids==='string'&&/^[1-9]\d{0,9}(,[1-9]\d{0,9}){0,24}$/.test(ids))ids=ids.split(',').map(Number);
    if(!Array.isArray(ids)||!ids.length||ids.length>25||!ids.every(validId)||
       !stores.includes(store)||(date!==''&&!validDay(date)))return null;
    if(!map.has(store))return {unavailable:true};
    const requested=ids;
    const rows=await source((db: Db)=>inventoryRows(db,requested,store,map.get(store)!,feed));
    return available(rows,store,date,feed);
  }
  async function validate(data: Row){
    const {orderWarehouse,order_manager,date=''}=data;
    if(!map.has(orderWarehouse))return {error:'Выберите склад заказа.'};
    if(date!==''&&!validDay(date))return {error:'Проверьте дату доставки.'};
    const lines=linesOf(data);
    if(!lines)return {error:'Проверьте товары и количество.'};
    let catalog: Row | undefined;
    if(data.snapshot){
      try{catalog=new Map(forCheckout(data.snapshot).map((p: Row)=>[p.id,p]))}
      catch{return {error:'Обновите каталог и проверьте состав заказа.'}}
    }
    const checked=await source(async (db: Db)=>{
      const receiving=data.pickup!=null&&data.withTerms?await terms.receiving(db,pickupOf):null;
      if(data.pickup!=null&&!(receiving?.pickup||await pickupRows(db)).some((r: Row)=>pickupKeys.every(k=>data.pickup[k]===r[k])))
        return {error:'Пункт самовывоза изменился. Обновите форму и выберите его заново.'};
      const list=await managers(db);
      const manager=list.find((m: Row)=>m.value===order_manager)||null;
      if(!manager&&(list.length||order_manager))return {error:'Выберите менеджера 1С. Привязка могла измениться.'};
      const rows=await inventoryRows(db,lines.map(l=>l.id),orderWarehouse,map.get(orderWarehouse)!,feed);
      const current=new Map(rows.map((p: Row)=>[p.id,p]));
      for(const line of lines){
        const row=current.get(line.id),pack=catalog?.get(line.id);
        if(!row||catalog&&!samePackage(pack,row))
          return {error:'Фасовка изменилась. Подберите товар заново.',productChange:{id:line.id,price:null}};
        const cents=Number(row.price_cents);
        if(pack&&pack.cents!==cents||line.price!=null&&(!Number.isFinite(line.price)||Math.round(line.price*100)!==cents))
          return {error:'Цена в прайсе изменилась. Обновите каталог и подберите товар заново.'};
      }
      return {rows,manager,receiving};
    });
    if(checked.error)return checked;
    const rows=available(checked.rows,orderWarehouse,date,feed);
    const result=checkChoices(lines,new Map(rows.items.map((p: Row)=>[p.id,p])),data.priceEdit===true);
    return 'error' in result?result:{orderWarehouse,manager:checked.manager,items:result.items,
      ...(checked.receiving&&{validateTerms:checked.receiving.validate})};
  }
  async function diagnostics(){
    return source(async (db: Db)=>{
      const stock=await stockRows(db,map);
      const {rows:[counts]}=await db.query(`SELECT count(*)::int AS "seriesRows",
          count(*) FILTER (WHERE s.tracked)::int AS tracked,
          count(*) FILTER (WHERE ${fresh})::int AS fresh,
          count(*) FILTER (WHERE s.tracked AND ${fresh} AND s.lots::jsonb<>'{}'::jsonb)::int AS "withLots"
        FROM public.onec_series_stock s WHERE s.warehouse::text=ANY($1::text[])`,[[...map.values()]]);
      return {readOnly:true,warehouses:warehouses.length,managers:(await managers(db)).length,
        products:stock.size,withStock:[...stock.values()].filter(s=>s&&Object.values(s).some(n=>Number(n)>0)).length,...counts};
    });
  }
  return {warehouses,terms,buyers,options,stocks,inventory,validate,diagnostics,start:feed.start,availability:feed.availability,
    preview:(snapshot: Snapshot,ids: Row,store: string,date: string)=>map.has(store)?preview(feed,snapshot,ids,store,date):null,health:feed.health};
}
module.exports={createDesk,preview};
