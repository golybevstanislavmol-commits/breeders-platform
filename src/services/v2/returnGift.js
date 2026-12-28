'use strict';

const {isDeepStrictEqual}=require('node:util');
const {groupedGifts}=require('./calc');

// Only a previous approval can affect another claim. The order lock serializes
// decisions, so two pending claims cannot both spend the same spare quantity.
function review(products,claimId,claims,items,events){
  if(!products.some(p=>p.gift))return null;
  const active=new Set(claims.filter(c=>c.status==='approved'||c.status==='closed').map(c=>c.id));
  const removed=items.filter(u=>!u.voided&&u.kept==null&&(u.claim_id===claimId||active.has(u.claim_id)));
  const affected=new Set(),qty=new Map(products.map(p=>[p.id,p.qty]));
  const paid=new Map(products.map(p=>[p.id,p.qty-p.gift]));
  for(const u of removed){
    if(u.claim_id===claimId)affected.add(u.product);
    qty.set(u.product,qty.get(u.product)-1);
    paid.set(u.product,paid.get(u.product)-1);
  }
  if(!affected.size)return null;
  let legacy=false;
  const involved=new Set(),pools=new Map();
  const gifts=products.filter(p=>{
    if(!p.gift)return false;
    const b=p.giftBasis;
    if(!b){
      // A pre-upgrade order cannot be evaluated against today's campaign.
      legacy=true;
      return true;
    }
    const countLost=b.ids.some(id=>affected.has(id))&&b.ids.reduce((n,id)=>n+paid.get(id),0)<b.required;
    const minimumLost=b.minimum>0&&b.prices.some(line=>affected.has(line.id))&&
      b.prices.reduce((n,line)=>n+qty.get(line.id)*line.unit,0)<b.minimum;
    if(!countLost&&!minimumLost){
      if(!b.groups||!b.ids.some(id=>affected.has(id)))return false;
      const pool=b.ids[0];
      if(!pools.has(pool))pools.set(pool,groupedGifts(b,qty));
      if((pools.get(pool).get(p.id)?.gift||0)>=p.gift)return false;
    }
    for(const id of b.ids)involved.add(id);
    if(b.minimum)for(const line of b.prices)involved.add(line.id);
    return true;
  });
  if(!gifts.length)return null;
  const scope={gifts:gifts.map(p=>p.id),units:removed.filter(u=>legacy||involved.has(u.product)).map(u=>u.id).sort((a,b)=>a-b)};
  const last=events.find(e=>e.claim_id===claimId&&['gift','resubmit'].includes(e.action));
  const event=last?.action==='gift'&&isDeepStrictEqual(scope,last.info.scope)?last:null;
  return {gifts,legacy,scope,event};
}

module.exports={review};
