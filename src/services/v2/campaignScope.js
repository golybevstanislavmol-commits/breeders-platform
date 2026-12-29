'use strict';
const {createHash}=require('node:crypto');
const {loyalty}=require('../../points');
const {ref}=require('../../onec/identity');
const {sale}=require('./iamShop');
const label=require('../../warehouseLabel');

// The same SKU can be assigned to another package during an import. Persist a
// signature of the original database row and its exact trading unit, never a
// replacement found by SKU. Stock and price changes do not change identity.
const stamp=values=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
async function bindings(db,ids=[],skus=[],lock=false){
 if(!ids.length&&!skus.length)return [];
 const {rows}=await db.query(`SELECT p.id,p.sku,p.external_id,p.brand,p.name,p.pack,p.onec_ref,p.onec_variant,p.onec_pack,p.onec_units,
    (${sale}) AS active FROM products p LEFT JOIN sku_content meta ON meta.product_id=p.id
    WHERE p.id=ANY($1::int[]) OR p.sku=ANY($2::text[]) ORDER BY p.id ${lock?'FOR SHARE OF p':''}`,[ids,skus]);
 return rows.map(({active,...p})=>({id:p.id,sku:p.sku,name:p.name,pack:p.pack,active,key:stamp(p)}));
}
const same=(a,b)=>a.id===b.id&&a.sku===b.sku&&a.key===b.key;
function intact(saved,now){
 const current=new Map(now.map(p=>[p.id,p]));
 return saved.every(p=>current.has(p.id)&&same(p,current.get(p.id)));
}
const verified=(r,products)=>!(r.sourceOffer&&!r.bindings)&&
 !(r.mode==='gift'&&r.giftSku&&!r.giftId)&&intact(r.bindings||[],products);
const key=s=>s.toLowerCase().replaceAll('ё','е').trim();
async function warehouses(db,lock=false){
 const {rows:[{cities}]}=await db.query('SELECT cities FROM sku_config WHERE id'+(lock?' FOR SHARE':''));
 const {rows}=await db.query('SELECT city,effective_warehouse AS wh FROM ship_effective_points WHERE enabled ORDER BY city,effective_warehouse');
 const lookup=new Map();
 const add=(name,id)=>{
   if(!name||!ref(id))return;
   if(!lookup.has(id))lookup.set(id,new Set());
   lookup.get(id).add(key(name));
 };
 for(const [name,id] of Object.entries(cities))add(name,id);
 for(const r of rows)add(r.city,r.wh);
 const options=Object.fromEntries([...lookup].map(([id,names])=>[id,[...names].join(', ')+' · '+id]));
 return {options,match(name){
   if(!name)return '';
   const aliases=[key(label(name)),key(name)];
   const ids=[...lookup].filter(([,names])=>aliases.some(k=>names.has(k)));
   return ids.length===1?ids[0][0]:'';
 }};
}
function eligible(r,c){
 return (!r.kind||r.kind==='all'||r.kind===c.kind)&&(!r.tier||r.tier===c.tier)&&
  (!r.channel||r.channel==='all'||r.channel===c.channel)&&(!r.warehouse||r.warehouse===c.warehouse)&&
  (!r.first||c.first===true)&&(!r.legacyTier||r.legacyTier===c.legacyTier);
}
async function available(db,ctx,rules){
 if(!rules.length)return [];
 const c={...ctx,channel:ctx.channel||'shop'};
 if(c.userId&&rules.some(r=>r.first)){
   // An edit of the very first order retains its original place in history.
   const {rowCount}=await db.query(`SELECT FROM orders WHERE user_id=$1 AND status<>'cancelled'
     AND ($2::integer IS NULL OR id<$2) LIMIT 1`,[c.userId,c.orderId||null]);
   c.first=!rowCount;
 }
 if(c.userId&&rules.some(r=>r.legacyTier)){
   // The old and current tiers can share a name but have unrelated thresholds.
   c.legacyTier=(await loyalty(db,c.userId,{exceptOrder:c.orderId||0})).tier.id;
 }
 const picked=rules.filter(r=>eligible(r,c));
 const ids=[...new Set(picked.flatMap(r=>(r.bindings||[]).map(p=>p.id)))];
 const products=await bindings(db,ids,[],!!c.lock);
 const live=picked.filter(r=>verified(r,products));
 const gifts=live.filter(r=>r.mode==='gift'&&(r.giftSku||r.giftId));
 if(!gifts.length)return live;
 const requested=[...new Set(gifts.map(r=>r.giftId).filter(id=>id&&!ctx.declined?.includes(id)))];
 const candidates=requested.length&&c.userId?(await require('./iamShop').basket(db,c.userId,{kind:c.kind,status:'approved'},
   c.location,requested.map(id=>({id,qty:1})))).selected:[];
 return live.filter(r=>{
   if(!gifts.includes(r))return true;
   const product=candidates.find(p=>p.id===r.giftId&&p.sku&&p.sku===r.giftSku&&p.in_stock);
   if(!product)return false;
   r.award={...product,unit:Math.round(product.price*100)};
   return true;
 });
}
module.exports={stamp,bindings,intact,verified,warehouses,eligible,available};
