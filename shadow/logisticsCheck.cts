'use strict';
import type { Row } from './serverTypes.cts';
import type { Db, Connect } from './v2Types.cts';
import type { State, Zone } from './logistics.cts';
// Only via Railway's private verifier, fixed public landmarks, no order
// submission. Use counts only, never return an order, address or credential.
const {quoteZone}=require('../src/delivery/engine');
const runs: import('./logisticsRuns.cts').Module=require('./logisticsRuns.cts');

async function inspect({desk,connect,settings,geo,page}: { desk: Row; connect: Connect; settings: (db:Db)=>Promise<State>; geo: Row; page: (path: string, token: string, nonce: string) => Row }){
  const trace: Row={};
  try{
    trace.stage='settings';
    const state=await connect(settings);
    const zones=state.zones,active=zones.zones.filter((z: Zone)=>z.active);
    Object.assign(trace,{enabled:zones.enabled,zones:zones.zones.length,active:active.length,
      areas:active.reduce((n:number,z:Zone)=>n+(z.districts?.length||0),0),
      polygons:active.filter((z:Zone)=>z.polygon?.length).length,
      priced:active.filter((z:Zone)=>z.price>0).length,providers:geo.status});
    trace.stage='forms';
    const pseudo={token:'preview',nonce:'preview'};
    const mapPage=page('/admin/delivery',pseudo.token,pseudo.nonce);
    const pickupPage=page('/admin/checkout',pseudo.token,pseudo.nonce);
    const admin=mapPage.frame(require('./logisticsMap.cts').render({...pseudo,
      config:zones,revision:state.zoneRevision,status:geo.status},mapPage.layout));
    const pickup=pickupPage.frame(require('./logisticsPickup.cts').render({...state,...pseudo},pickupPage.layout));
    trace.map=admin.includes('id="delivery-admin"')&&admin.includes('logisticsMapLocal.js');
    trace.pickupForm=pickup.includes('name="courier_price"')&&pickup.includes('name="pickup_address_0"');
    trace.stage='runs';
    await connect(async (db: Db)=>{
      const stats=await runs.summary({db});
      const day=stats.latestDay||stats.historicalDay||'pending';
      const one=await runs.summary({db,day});
      const report=page('/admin/delivery/runs',pseudo.token,pseudo.nonce);
      const screen=report.frame(await runs.render({db,day},report.layout));
      trace.runs={active:stats.activeOrders,day,orders:one.orders,groups:one.runs,
        historical:one.historicalOrders,rendered:screen.includes('Заказы по рейсам'),
        filters:screen.includes('name="warehouse"')&&screen.includes('name="route"')};
      const {rows:[counts]}=await db.query(`SELECT
        count(*) FILTER(WHERE details->>'method' IN ('delivery','courier'))::int AS courier,
        count(*) FILTER(WHERE details->>'method'='pickup')::int AS pickup,
        count(*) FILTER(WHERE coalesce(details->>'zoneId',details#>>'{delivery,zoneId}','')<>'')::int AS zoned
        FROM public.orders`);
      trace.history=counts;
      // Replay totals using the saved route, never submit a customer's address
      // to a provider. A changed current rate does not rewrite the old order.
      const {rows}=await db.query<{zone:string;details:{version:string|number|null;feeCents:number|null;delivery_price:number|null}}>(`SELECT total,points_used,
        coalesce(details->>'zoneId',details#>>'{delivery,zoneId}') AS zone,
        jsonb_build_object('version',details->'version','gross',details->'gross','discount',details->'discount',
          'feeCents',details->'feeCents','delivery_price',details->'delivery_price') AS details
        FROM public.orders WHERE details->>'method' IN ('delivery','courier')
        AND coalesce(details->>'zoneId',details#>>'{delivery,zoneId}','')<>''`);
      const replay={compared:0,same:0,paid:0};
      const {goods}=require('../src/delivery/runs');
      for(const order of rows){
        const zone=active.find((z:Zone)=>z.id===order.zone),d=order.details;
        const fee=String(d.version)==='2'?d.feeCents:d.delivery_price==null?null:Math.round(d.delivery_price*100);
        if(!zone||fee===null||!Number.isSafeInteger(fee)||!Number.isSafeInteger(goods(order)))continue;
        replay.compared++;
        if(fee>0)replay.paid++;
        if(Math.round(quoteZone(zone,goods(order)/100).price*100)===fee)replay.same++;
      }
      trace.replay=replay;
    });
    trace.stage='tariffs';
    trace.tariffs=active.every((z:Zone)=>{
      const check=(goods:number)=>{
        const q=quoteZone(z,goods);
        return q.price===(z.freeFrom!=null&&goods>=z.freeFrom?0:z.price??0)&&q.belowMinimum===(goods<z.min);
      };
      return [0,z.min,z.freeFrom].filter(v=>v!=null).every(v=>check(v)&&(!v||check(Math.round(v*100-1)/100)));
    });
    const {pickup:points}=await desk.options();
    const payment=state.settings.payments[0];
    trace.points=points.length;
    const entry={settings:state.settings,pickup:points,customer:true};
    const collection=await desk.terms.validate({method:'pickup',payment,expected_delivery:'0'},8017,entry);
    trace.pickupZero=collection.fee===0;
    trace.stage='coordinates';
    trace.pointsCheck=[];
    for(const query of ['55.75,37.61','55.75,37.29']){
      const {quote:q}=await geo.check(query,zones,8017);
      trace.pointsCheck.push(q.matched?[q.zoneId,q.price,q.dates.length]:null);
    }
    trace.stage='address';
    const input={city:'Москва',street:'ул. Тверская, д. 13'};
    const {address,quote}=await geo.estimate(zones,input,8017);
    trace.house={source:address.source,exact:address.exact,matched:quote.matched,zone:quote.zoneId,price:quote.price,dates:quote.dates.length};
    trace.stage='checkout';
    const zone=active.find((z:Zone)=>z.id===quote.zoneId);
    trace.cases=[];
    for(const goods of [...new Set([8017,zone?.min||1,zone?.freeFrom].filter((n):n is number=>n!=null&&n>0))]){
      const {quote:q}=await desk.terms.quote({...input,goods:String(goods)});
      const check=await desk.terms.validate({...input,method:'courier',payment,date:q.dates[0]||'',
        orderWarehouse:'Варшавка',expected_delivery:String(q.price??'')},goods,entry);
      trace.cases.push({goods,price:q.price,matched:q.matched,minimum:q.belowMinimum,
        verified:q.belowMinimum?!!check.error:!check.error&&check.fee===q.price&&q.zoneId===quote.zoneId});
    }
    // There are no paid live routes in the initial snapshot. Exercise
    // unsaved tariffs on the same real polygon, without writing a setting.
    if(zone&&zone.id==='mk-mkad'&&address.exact){
      trace.stage='draft';
      const {terms}=require('./deskTerms.mts');
      const clone=structuredClone(zones);
      const route=clone.zones.find((z:Zone)=>z.id===zone.id)!;
      Object.assign(route,{min:1000,price:250.75,freeFrom:9000});
      const draft=require('../src/delivery/config').normalize(clone);
      const body={...input,method:'courier',orderWarehouse:'Варшавка',payment,date:quote.dates[0],
        expected_delivery:'250.75'};
      const check=(goods:number,change: Row={},customer=true)=>terms({settings:state.settings,zones:draft},
        {...body,...change},goods,{...entry,customer},address);
      const adminFee=(await geo.check('Москва, ул. Тверская, д. 13',draft,8017)).quote.price;
      const [lon,lat]=route.polygon[0]!;
      const boundary=await geo.check(lat+', '+lon,zones,8017);
      const outside=await geo.check('64.73,177.51',zones,8017);
      const excluded=structuredClone(draft);
      excluded.zones.find((z:Zone)=>z.id===zone.id).exclude=['Москва'];
      trace.draft={admin:adminFee,manager:check(8017,{},false).fee,buyer:check(8017).fee,
        minimum:!!check(999.99).error,atMinimum:check(1000).fee,belowFree:check(8999.99).fee,
        threshold:check(9000,{expected_delivery:'0'}).fee,
        mismatch:!!check(8017,{orderWarehouse:'СПБ'}).error,
        boundary:boundary.quote?.price===null,outside:outside.quote?.price===null,
        excluded:require('./logisticsGeo.cts').assess(excluded,address,8017).price===null,
        unchanged:(await connect(settings)).revision===state.revision};
    }
    trace.stage='complete';
  }catch{/* Do not copy database or provider errors into diagnostics. */}
  return trace;
}
const api={inspect};
export type Module=typeof api;
module.exports=api;
