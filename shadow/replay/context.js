'use strict';
const {amounts}=require('../amount.mts');
const {lineCents}=require('./rules');
function context(row,history=[]){
  const original=row.order, d=original.details||{}, money=amounts(original);
  if(!money||!Array.isArray(original.items)||!original.items.length)return null;
  const {base,fee,goods,total,v2}=money;
  const items=[];
  let gross=0,grossRub=0,allocated=0;
  for(const [i,x] of original.items.entries()){
    if(!x||!Number.isSafeInteger(x.qty)||x.qty<=0)return null;
    const amount=v2&&x.cash!=null?x.cash:lineCents(x);
    if(!Number.isSafeInteger(amount)||amount<0)return null;
    gross+=amount;
    // Match the cumulative line distribution used by deskRedemption.fits.
    grossRub+=amount/100;
    const through=v2?gross:base?Math.round((goods/100)*100*(grossRub/(base/100))):0;
    const cash=through-allocated;
    if(!Number.isSafeInteger(cash)||cash<0)return null;
    allocated=through;
    items.push({id:i+1,lineId:String(i+1),sku:'line-'+(i+1),qty:x.qty,cash,name:'Товар '+(i+1),pack:'уп.'});
  }
  if(gross!==(v2?goods:base)||allocated!==goods)return null;
  const revision=Math.max(1,Number(original.edit_revision)||1);
  const order={id:Number(row.id),status:original.status,items,total:total/100,edit_revision:revision,
    details:{method:d.method==='courier'?'delivery':d.method,feeCents:fee,warehouse:'local',date:d.date||null}};
  return {order,goods,fee,total,revision,history};
}
// Current product mappings are hints for legacy rows. They must never create
// a new order revision, replace a historical GUID or invalidate a draft.
function enrich(row,catalog){
  for(const i of Array.isArray(row.order.items)?row.order.items:[]){
    const p=catalog?.get(Number(i?.product_id));
    if(!p||i.ref&&i.ref!==p.onec_ref||i.packRef&&i.packRef!==p.onec_pack||i.variantRef&&i.variantRef!==p.onec_variant)continue;
    if(!i.ref||!i.packRef||i.variantRef==null&&p.onec_variant)i.catalogMapping=true;
    i.ref??=p.onec_ref;i.packRef??=p.onec_pack;i.variantRef??=p.onec_variant;
    i.sku??=p.sku;i.units??=p.onec_units;
  }
}
module.exports={context,enrich};
