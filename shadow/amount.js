'use strict';
// Legacy: orders.total is the goods amount before points. V2 already stored
// the amount due, with shipping and redemption included. Compute in kopecks.
function amounts(order){
  const d=order.details||{},v2=Number(d.version)===2;
  const rubles=val=>val!=null&&val!==''&&Number.isFinite(Number(val))?Math.round(Number(val)*100):NaN;
  const base=rubles(order.total);
  const fee=v2?Number(d.feeCents??0):d.method==='pickup'?0:rubles(d.delivery_price??0);
  const goods=v2?base-fee:base-rubles(order.points_used??0);
  const total=goods+fee;
  if(![base,fee,goods,total].every(n=>Number.isSafeInteger(n)&&n>=0))return null;
  return {base,fee,goods,total,v2,provisional:v2?d.feeCents===null:d.method==='courier'&&d.delivery_price==null};
}
module.exports={amounts};
