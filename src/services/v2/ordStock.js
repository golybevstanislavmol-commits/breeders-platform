'use strict';
const {hash}=require('../../phones');
const {cents}=require('../../money');
const {stop}=require('./crmCalendar');
const shop=require('./iamShop');
const ship=require('./ship');

async function packaging(db,items){
  if(!items.length)return new Map();
  const {rows}=await db.query(`SELECT id,onec_ref,onec_variant,onec_pack,onec_units FROM products
    WHERE id=ANY($1) ORDER BY id FOR SHARE`,[items.map(x=>x.id)]);
  return new Map(rows.filter(x=>x.onec_ref).map(x=>[x.id,[x.onec_ref,x.onec_variant,x.onec_pack,x.onec_units].join('/')]));
}
const requiresDate=item=>item.shortage||!!item.packKey&&item.stockLabel==='Уточняем';

// SKU imports take the config lock before replacing a generation. Reuse the
// store projection so group pricing and shared stock across packs stay identical.
async function inspect(db,ctx,order,warehouse){
  const {rows:[cfg]}=await db.query('SELECT revision,stock_version,price_version FROM sku_config WHERE id FOR SHARE');
  const d=order.details;
  const route=d.method==='delivery'&&d.zoneId&&await ship.prepare(db,ctx,{...d,addressId:'new',
    recipient:d.recipientOther?'other':'me',kennelId:d.kennelId?String(d.kennelId):''});
  if(route&&(route.route?.id!==d.zoneId||(route.warehouse||d.warehouse)&&route.warehouse!==warehouse))
    return {blocked:'Изменился маршрут или склад доставки. Согласуйте с покупателем новое оформление.'};
  const keys=await packaging(db,order.items);
  const {selected}=await shop.basket(db,ctx.user.id,ctx.iam,{routeWarehouse:warehouse},order.items,
    require('./ordManual').saved(order.items));
  if(!selected.length||selected.length!==order.items.length||selected.some((x,i)=>{
    const was=order.items[i];
    return x.id!==was.id||x.qty!==was.qty||x.sku!==was.sku||x.pack!==was.pack||
      Object.hasOwn(was,'packKey')&&was.packKey!==(keys.get(x.id)||null);
  }))return {blocked:'Фасовка или цена недоступна. Проверьте состав и согласуйте переоформление.'};
  const terms=route&&ship.quote(route,{goodsCents:d.gross-d.discount,rows:selected});
  if(terms&&(terms.feeCents!==d.feeCents||terms.remainingMin))
    return {blocked:'Изменились условия доставки. Согласуйте с покупателем новое оформление.'};
  const changes=[];
  const items=selected.map((p,i)=>{
    const was=order.items[i],unit=cents(p.price);
    if(was.unit!==unit||was.stockLabel!==p.stockLabel||!!was.shortage!==p.shortage){
      changes.push({id:p.id,name:p.name,pack:p.pack,unit,oldUnit:was.unit,
        oldLabel:was.stockLabel,label:p.stockLabel,shortage:p.shortage,wasShort:!!was.shortage});
    }
    // Never raise the agreed total or change a reservation behind the buyer's back.
    return {...was,stockLabel:p.stockLabel,shortage:p.shortage};
  });
  const shortage=items.some(x=>x.shortage);
  const unknown=items.some(x=>x.stockLabel==='Уточняем');
  const lostSlot=!!(terms&&d.date&&!terms.dates.some(t=>t.date===d.date&&t.interval===d.interval));
  const needsDate=lostSlot||
    shortage||items.some((x,i)=>x.stockLabel==='Уточняем'&&
    (keys.has(x.id)||order.items[i].stockLabel!=='Уточняем'));
  const check=hash(JSON.stringify(['stock',ctx.scope,order.id,order.edit_revision,warehouse,cfg,
    selected.map(x=>[x.id,x.qty,x.sku,x.pack,x.price,x.stockLabel,x.shortage])]));
  return {items,changes,lostSlot,needsDate,check,result:shortage?'shortage':unknown?'unknown':'complete'};
}
function verify(current,body){
  if(current.blocked)stop(409,current.blocked);
  if((current.changes.length||body.stockCheck!=null)&&body.stockCheck!==current.check)
    stop(409,'Цена или наличие изменились. Сверьте условия и согласуйте их с покупателем.');
}
module.exports={inspect,verify,packaging,requiresDate};
