'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {weight}=require('./cart');
const {intentRows}=require('./calc');

function kilograms(model){
 let grams=0;
 for(const row of model.inv.selected){
   const kg=weight(row);
   if(!kg)return null;
   grams+=Math.round(kg*1000)*row.qty;
 }
 return grams/1000;
}

// Keep newer additions in the basket, but outside the restored order. The
// caller has already locked the buyer and the basket in the checkout tx.
async function restore(db,m,items){
 const key=[m.ctx.user.id,m.ctx.iam.kind];
 const wanted=new Set(items.map(i=>i.id));
 const held={...m.state.held};
 const other=m.inv.selected.filter(p=>!wanted.has(p.id));
 if(other.some(p=>p.qty+(held[p.id]||0)>999))return false;
 for(const row of other){
   await db.query(`UPDATE iam_cart_items SET selected=false,qty=$4
     WHERE user_id=$1 AND kind=$2 AND product_id=$3`,[...key,row.id,row.qty+(held[row.id]||0)]);
   delete held[row.id];
 }
 for(const row of items){
   await db.query(`INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected) VALUES($1,$2,$3,$4,true)
     ON CONFLICT(user_id,kind,product_id) DO UPDATE SET qty=EXCLUDED.qty,selected=true`,[...key,row.id,row.qty]);
 }
 await db.query(`UPDATE v2_baskets SET version=version+1,changed=now(),held=$3,notice=NULL,undo=NULL,seen=NULL
   WHERE user_id=$1 AND kind=$2`,[...key,held]);
 return true;
}

// The previous lines come exclusively from the session-bound attempt. Never
// take a quantity, price or product ID from a resolution button.
async function resolve(db,m,prior,reprice){
 const {cartChoice,lost,...was}=prior;
 const original=cartChoice?.original||intentRows(was.items);
 const current=intentRows(m.items);
 if(!original.length||!cartChoice&&original.length===current.length&&
   original.every(i=>current.some(p=>p.id===i.id&&p.qty===i.qty)))return m;
 const old=await reprice(original);
 const available=original.every(i=>old.items.some(p=>p.id===i.id&&p.sku===i.sku&&p.pack===i.pack&&
    (!Object.hasOwn(i,'packKey')||p.packKey===i.packKey)));
 const action=m.b.action;
 const choosing=action==='cart-original'||action==='cart-current';
 const stable=cartChoice&&same(was,m.shown)&&same(cartChoice.quote,old.shown);
 let blocked=false;
 if(choosing&&stable){
   if(action==='cart-current'&&current.length)return m;
   if(action==='cart-original'&&available){
     if(await restore(db,m,original))return reprice();
     blocked=true;
   }
 }
 // Do not nest old attempts. Keep only the initial lines and the last fresh
 // calculation, even if the other device keeps editing.
 m.shown.cartChoice={original,quote:old.shown};
 m.choices={original,old,available,oldKg:kilograms(old),kg:kilograms(m),changed:choosing&&!stable,blocked};
 return m;
}
module.exports={resolve};
