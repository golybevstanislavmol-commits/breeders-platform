'use strict';

// A read-only projection of the imported orders and the independent V2 ledger.
// Never recalculate routes using today's rules or read the local draft journal.
const {html}=require('../src/html');
const {packSize}=require('../src/catalog');
const warehouseLabel=require('../src/warehouseLabel');
const {validDay,requestedDay,groupOrders,productId,renderRuns}=require('../src/delivery/runs');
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

async function load({db,day:requested,viewerId},show=false){
  const day=requestedDay(requested);
  const {rows:calendar}=await db.query(`SELECT day,count(*) FILTER (WHERE active)::int AS n,
      count(*) FILTER (WHERE historical)::int AS historical
    FROM (
      SELECT ${dateKey} AS day,${active} AS active,true AS historical ${legacy} AND o.status<>'cancelled'
      UNION ALL
      SELECT ${dateKey},true,false ${current} AND ${processing}
    ) dates GROUP BY day ORDER BY day`);
  // Keep an invalid saved date available for correction under "Без даты".
  const dates=day?[day]:['',...calendar.filter(r=>r.day&&!validDay(r.day)).map(r=>r.day)];
  const days=calendar.filter(r=>r.n&&validDay(r.day));
  days.unshift({day:'',n:calendar.reduce((n,r)=>validDay(r.day)?n:n+r.n,0)});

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
      coalesce(o.details->>'warehouse',o.details#>>'{delivery,warehouse}',o.details->>'orderWarehouse') AS warehouse,
      coalesce(o.details->>'route',o.details#>>'{delivery,route}') AS route,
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
  return {day,days,groups:groupOrders(rows,weights,estimate),calendar};
}

function orderLink(order){
  if(!order.number)return html`<a href="/orders/${order.id}"><b>Заказ № ${order.id}</b></a>`;
  const label=html`<b>Заказ ${order.number}</b>`;
  return order.locator?html`<a href="/v2/orders/${order.locator}">${label}</a>`:label;
}

async function render(options){
  const data=await load(options,true);
  return String(renderRuns(data,{title:html`<h1>Заказы по рейсам</h1>`,orderLink,noInlineStyle:true,
    goodsNote:'Указана стоимость товаров без доставки.',
    weightNote:'Если вес с упаковкой неизвестен, даём оценку по фасовке в граммах или килограммах.'}));
}

async function summary({db,day:requested}){
  const {day,days,groups,calendar}=await load({db,day:requested});
  const sum=key=>groups.reduce((n,g)=>n+g[key],0);
  return {day:day||'pending',orders:groups.reduce((n,g)=>n+g.orders.length,0),
    runs:groups.filter(g=>g.route).length,grams:sum('grams'),estimatedGrams:sum('estimated'),
    missingUnits:sum('missing'),totalCents:sum('total'),activeOrders:days.reduce((n,r)=>n+r.n,0),
    latestDay:days.at(-1).day||null,
    historicalDay:calendar.findLast(r=>r.historical&&validDay(r.day))?.day||null,
    historicalOrders:calendar.reduce((n,r)=>n+((validDay(r.day)?r.day:'')===day?r.historical:0),0)};
}

module.exports={render,summary};
