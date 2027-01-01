'use strict';

// A read-only projection of the imported orders and the independent V2 ledger.
// Never recalculate routes using today's rules or read the local draft journal.
const {createHash}=require('node:crypto');
const {rub}=require('../src/html');
const {orderStatus,ORDER_STATUS}=require('../src/orderStatus');
const {packSize}=require('../src/catalog');
const warehouseLabel=require('../src/warehouseLabel');
const {validDay,requestedDay,groupOrders,productId,moscowDay,goods}=require('../src/delivery/runs');
const {ownerSQL}=require('./v2Receipts');

const dateKey="coalesce(o.details->>'date','')";
const legacy=`FROM public.orders o WHERE (o.details->>'method'='courier'
  OR (o.details->>'version'='2' AND o.details->>'method'='delivery'))`;
const current="FROM v2.orders o WHERE o.details->>'method'='delivery'";
const active="o.status IN ('new','confirmed','shipped')";
const processing=`(${active} OR o.status IN ('warehouse','to_ship','prepared','partial'))`;

// The first V2 snapshots contain pack, but no gross weight column. Count only
// unambiguous mass labels. Volumes and piece counts have no inferred mass.
function estimate(pack){
  if(typeof pack!=='string'||!/^\d+(?:[.,]\d+)?\s*(?:кг|гр?)$/iu.test(pack.trim()))return null;
  const grams=Math.round(packSize(pack));
  return Number.isSafeInteger(grams)&&grams>0?grams:null;
}

const legacyWarehouse="coalesce(o.details->>'warehouse',o.details#>>'{delivery,warehouse}',o.details->>'orderWarehouse')";
const legacyRoute="coalesce(o.details->>'route',o.details#>>'{delivery,route}')";
// The URL carries only stable selectors. Both the selectable labels and the
// filtered counts come from stored runs, not the current routing directory.
const code=value=>value?createHash('sha256').update(value).digest('hex').slice(0,16):'none';
function selectors(calendar,options){
  const query=new URLSearchParams(),counts=new Map();
  const fields=['warehouse','route'].map(key=>{
    const choices=new Map();
    for(const row of calendar)if(row.n)choices.set(code(row[key]),row[key]||'Не назначен');
    const selected=options[key];
    if(selected)query.set(key,choices.has(selected)?selected:'unavailable');
    return {name:key,selected:query.get(key)||'',unavailable:query.get(key)==='unavailable',
      choices:[...choices].sort((a,b)=>a[1].localeCompare(b[1],'ru'))};
  });
  const matches=row=>[...query].every(([key,id])=>code(row[key])===id);
  for(const row of calendar){
    if(!row.n||!matches(row))continue;
    const day=validDay(row.day)?row.day:'';
    counts.set(day,(counts.get(day)||0)+row.n);
  }
  const days=[...counts].map(([day,n])=>({day,n})).sort((a,b)=>a.day.localeCompare(b.day));
  return {fields,filterQuery:query.size&&!query.has('warehouse','unavailable')&&!query.has('route','unavailable')?'&'+query.toString():'',matches,days};
}

async function load(options,show=false){
  const {db,day:requested,viewerId}=options;
  const day=requestedDay(requested===''?'pending':requested);
  const {rows:calendar}=await db.query(`SELECT day,warehouse,route,count(*) FILTER (WHERE active)::int AS n,
      count(*) FILTER (WHERE historical)::int AS historical
    FROM (
      SELECT ${dateKey} AS day,${legacyWarehouse} AS warehouse,${legacyRoute} AS route,
        ${active} AS active,true AS historical ${legacy} AND o.status<>'cancelled'
      UNION ALL
      SELECT ${dateKey},o.details->>'orderWarehouse',o.details->>'route',true,false ${current} AND ${processing}
    ) dates GROUP BY day,warehouse,route ORDER BY day`);
  for(const row of calendar)row.warehouse=warehouseLabel(row.warehouse);
  const {fields,filterQuery,matches,days}=selectors(calendar,options);
  // Keep an invalid saved date available for correction under "Без даты".
  const dates=day?[day]:['',...calendar.filter(r=>r.day&&!validDay(r.day)).map(r=>r.day)];

  // Project only fields used in this report. An admin may open imported order
  // cards. New receipt locators and addresses follow the same scope as receipts.
  const viewer=show&&/^[1-9]\d{0,9}$/.test(String(viewerId))&&Number(viewerId)<=2147483647?Number(viewerId):null;
  const allowed=ownerSQL({staff:true});
  const {rows}=await db.query(`
    SELECT o.id,o.status,to_jsonb(o)->>'warehouse_status' AS warehouse_status,o.total,
      to_jsonb(o)->>'points_used' AS points_used,o.items,
      jsonb_build_object('version',o.details->'version','delivery_price',o.details->'delivery_price',
        'gross',o.details->'gross','discount',o.details->'discount','feeCents',o.details->'feeCents',
        'interval',o.details->>'interval','slot',o.details->>'slot') AS details,
      ${legacyWarehouse} AS warehouse,${legacyRoute} AS route,
      coalesce(o.details->>'zoneId',o.details#>>'{delivery,zoneId}') AS zone,
      CASE WHEN $3 THEN to_jsonb(o)->>'address' END AS address,NULL AS number,NULL AS locator
    ${legacy} AND ${active} AND ${dateKey}=ANY($2::text[])
    UNION ALL
    SELECT o.id,o.status,NULL,NULL,NULL,o.items,
      jsonb_build_object('version',2,'gross',o.goods_cents,'discount',0,'feeCents',o.fee_cents,
        'interval',o.details->>'interval','requestedDate',o.details->'requestedDate'),
      o.details->>'orderWarehouse',o.details->>'route',o.details->>'zoneId',
      CASE WHEN ${allowed} THEN concat_ws(', ',o.details->>'city',o.details->>'street') END,
      o.number,CASE WHEN ${allowed} THEN o.checkout_key::text END
    ${current} AND ${processing} AND ${dateKey}=ANY($2::text[])
    ORDER BY warehouse,route,id`,[viewer,dates,show]);
  const ids=new Set();
  for(const order of rows){
    const d=order.details,route={warehouse:warehouseLabel(order.warehouse),route:order.route,zoneId:order.zone};
    if(String(d.version)==='2')Object.assign(d,route);
    else d.delivery=route;
    order.items=Array.isArray(order.items)?order.items.filter(l=>l&&Number.isInteger(l.qty)&&l.qty>0):[];
    for(const line of order.items){
      const id=productId(order,line);
      if(Number.isInteger(id)&&id>0&&id<=2147483647)ids.add(id);
    }
  }
  const weights=new Map();
  if(ids.size){
    const {rows:products}=await db.query(`SELECT p.id,p.sku,p.pack,to_jsonb(p)->>'weight' AS weight
      FROM public.products p WHERE p.id=ANY($1::integer[])`,[[...ids]]);
    for(const product of products)weights.set(product.id,product);
  }
  return {day,days,groups:groupOrders(rows,weights,estimate).filter(matches),calendar,filters:fields,filterQuery};
}

// Forward only the display fields. Access to the address and receipt link
// is decided by the query above. Totals and statuses use the order helpers.
function orderRow(order){
  const d=order.details,v2=String(d.version)==='2';
  return {
    label:order.number||'№ '+order.id,
    href:!order.number?'/orders/'+order.id:order.locator?'/v2/orders/'+order.locator:undefined,
    status:ORDER_STATUS[orderStatus(order)],amount:rub(goods(order)/100),
    feePending:(v2?d.feeCents:d.delivery_price)==null,datePending:!!d.requestedDate,
    address:order.address,interval:v2?d.interval:d.slot
  };
}

async function render(options,layout){
  const {day,days,groups,filters,filterQuery}=await load(options,true);
  return require('./view').helpers.reactScreen('logisticsScreen',{
    screen:'runs',layout,day,days,today:moscowDay(),tomorrow:moscowDay(1),filters,filterQuery,
    groups:groups.map(({warehouse,route,grams,estimated,missing,total,orders})=>({
      warehouse,route,grams,estimated,missing,total:rub(total/100),orders:orders.map(orderRow)
    }))
  }).content;
}

async function summary({db,day:requested}){
  const {day,days,groups,calendar}=await load({db,day:requested});
  const sum=key=>groups.reduce((n,g)=>n+g[key],0);
  return {day:day||'pending',orders:groups.reduce((n,g)=>n+g.orders.length,0),
    runs:groups.filter(g=>g.route).length,grams:sum('grams'),estimatedGrams:sum('estimated'),
    missingUnits:sum('missing'),totalCents:sum('total'),activeOrders:days.reduce((n,r)=>n+r.n,0),
    latestDay:days.at(-1)?.day||null,
    historicalDay:calendar.findLast(r=>r.historical&&validDay(r.day))?.day||null,
    historicalOrders:calendar.reduce((n,r)=>n+((validDay(r.day)?r.day:'')===day?r.historical:0),0)};
}

module.exports={render,summary};
