'use strict';
const {cents}=require('../../money');

// Keep only the customer's previous unit price, discount and public stock
// band. No warehouse counts, SKU descriptions or personal data.
function snapshot(iam,cart,version){
  if(iam.status!=='approved'||!cart.rows.length)return null;
  const priced=new Map(cart.q.lines.map(l=>[l.id,l]));
  return {version,revision:iam.revision,rows:cart.rows.map(p=>{
    const line=priced.get(p.id);
    return {id:p.id,qty:p.qty,unit:p.active&&p.price?cents(p.price):null,
      band:p.active?p.stockLabel:null,gift:line?.autoGift?0:line?.gift,total:line&&line.gross-line.discount};
  })};
}

function compare(iam,state,cart){
  const prev=state.seen;
  if(iam.status!=='approved'||!prev||prev.revision!==iam.revision||prev.version!==state.version)return null;
  const previous=new Map(prev.rows.map(r=>[r.id,r]));
  const changes=new Map();
  for(const row of snapshot(iam,cart,state.version)?.rows||[]){
    const old=previous.get(row.id);
    if(!old||!row.band)continue;
    const item={};
    if(row.unit && old.unit && row.unit!==old.unit)item.unit=old.unit;
    if(row.band!==old.band)item.stock=true;
    if(row.qty===old.qty && old.total!=null && row.total!=null){
      if(row.total!==old.total && row.total-row.unit*row.qty!==old.total-old.unit*old.qty){
        item.oldTotal=old.total;
        item.total=row.total;
      }
      if(old.gift>row.gift)item.lost=old.gift-row.gift;
    }
    if(Object.keys(item).length)changes.set(row.id,item);
  }
  return changes;
}

async function open(db,req,state,cart){
  const {iam,user}=req;
  if(iam.status!=='approved'||!cart.rows.length)return;
  const changes=compare(iam,state,cart);
  if(changes){
    cart.changes=changes;
    return;
  }
  // First approved view after a pending application, old cart import or
  // order. Serialize with revocation and never overwrite another device.
  await db.query(`INSERT INTO v2_baskets AS b(user_id,kind,version,seen)
    SELECT m.user_id,m.kind,$3,$4 FROM iam_memberships m
    JOIN iam_active a USING(user_id,kind) JOIN users u ON u.id=m.user_id
    WHERE m.user_id=$1 AND m.kind=$2 AND m.status='approved' AND m.revision=$5 AND a.epoch=$6
      AND u.access_epoch=$7 AND u.home_closed_at IS NULL
    FOR SHARE OF u,m,a
    ON CONFLICT(user_id,kind) DO UPDATE SET seen=EXCLUDED.seen
      WHERE b.version=EXCLUDED.version AND b.seen IS NOT DISTINCT FROM $8::jsonb`,
  [user.id,iam.kind,state.version,snapshot(iam,cart,state.version),iam.revision,iam.epoch,user.access_epoch,state.seen]);
}
module.exports={snapshot,compare,open};
