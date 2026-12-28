const C=require('../../catalog');
const {matches}=require('./calc');
function rank(list,personal=[],popular=[]){
  const pos=new Map();
  for(const x of [...personal,...popular])if(!pos.has(x))pos.set(x,pos.size);
  return list.slice().sort((a,b)=>(pos.get(a.id)??Infinity)-(pos.get(b.id)??Infinity));
}
function choose(variants){
  return [...variants].sort((a,b)=> Number(a.in_stock===false)-Number(b.in_stock===false) ||
    (a.price||a.cost||Infinity)-(b.price||b.cost||Infinity) || C.byPack(a,b))[0];
}
function similar(p,all){
  const compatible=x=>x.id!==p.id && (!p.variant_group||x.variant_group!==p.variant_group) && (x.pet||x.facets?.pet)===(p.pet||p.facets?.pet);
  const auto=all.filter(x=>compatible(x)&&x.in_stock && p.facets?.category===x.facets?.category &&
    p.facets?.ages?.some(a=>x.facets?.ages?.includes(a)) && purpose(p)===purpose(x));
  const ids=new Set([...(p.similar||[]),...auto.map(x=>x.id)]);
  return [...ids].map(id=>all.find(x=>x.id===id && x.id!==p.id)).filter(Boolean).slice(0,4);
}
const purpose=p=>p.features?.find(([k])=>k==='Назначение')?.[1];
async function sortCards(db,iam,cards,query,recommended,filtered) {
  if(query.q || (query.sort && query.sort!=='popular'))return cards;
  // Use the same paid & shipped, net-of-returns rows as repeat purchase.
  const {rows}=await db.query(`SELECT pid AS id,count(*) FILTER (WHERE uid=$1) AS own,count(*) AS sold
    FROM rep_lines WHERE kind=$2 AND credited_at BETWEEN now()-interval '90 days' AND now()
    GROUP BY pid ORDER BY sold DESC,pid`,[iam.user_id,iam.kind]);
  const personal=rows.filter(r=>+r.own).sort((a,b)=>b.own-a.own).map(r=>r.id);
  const popular=rows.map(r=>r.id);
  const ordered=cards.map(p=>{
    if(!p.variants?.length)return p;
    // Filtering has already selected the matching SKU. Never substitute a
    // sibling that didn't satisfy the customer's criteria.
    if(filtered)return p;
    const pinned=p.variants.find(v=>v.id===recommended?.id);
    const chosen=pinned||choose(p.variants);
    return {...chosen,variants:p.variants};
  });
  // A card can represent several pack sizes. Its rank also uses purchases
  // of siblings without changing the SKU matched by an active filter.
  const group=new Map();
  for(const p of ordered)for(const v of p.variants||[p])group.set(v.id,p.id);
  const cardId=id=>group.get(id)??id;
  return rank(ordered,[...(recommended?[recommended.id]:[]),...personal].map(cardId),popular.map(cardId));
}
async function visit(db,uid,pid){
  await db.query(`INSERT INTO v2_views(user_id,product_id) VALUES ($1,$2)
    ON CONFLICT(user_id,product_id) DO UPDATE SET viewed=now()`,[uid,pid]);
  await db.query(`DELETE FROM v2_views WHERE user_id=$1 AND product_id IN
    (SELECT product_id FROM v2_views WHERE user_id=$1 ORDER BY viewed DESC,product_id OFFSET 24)`,[uid]);
}
async function lists(db,uid){
  const {rows:[row]}=await db.query(`SELECT
    ARRAY(SELECT product_id FROM v2_views WHERE user_id=$1 ORDER BY viewed DESC, product_id) AS recent,
    ARRAY(SELECT product_id FROM v2_favorites WHERE user_id=$1 ORDER BY added DESC,product_id) AS favorites`,[uid]);
  return row;
}
async function update(db,req) {
  const b=req.body,uid=req.user.id;
  if(b.context!==req.iam.context || b.kind!==req.iam.kind || +b.epoch!==req.iam.epoch)return 409;
  if(b.action==='clear')await db.query('DELETE FROM v2_views WHERE user_id=$1',[uid]);
  else {
    const pid=require('./iamShop').positiveInt(b.product_id);
    if(!pid)return 422;
    if(b.action==='favorite')await db.query(`INSERT INTO v2_favorites(user_id,product_id)
      SELECT $1,id FROM products WHERE active AND id=$2 ON CONFLICT DO NOTHING`,[uid,pid]);
    else if(b.action==='remove') await db.query('DELETE FROM v2_favorites WHERE user_id=$1 AND product_id=$2',[uid,pid]);
    else return 422;
  }
  return 303;
}
function decorate(all,rules,ids){
  for(const p of all){
    p.favorite=ids.includes(p.id);
    p.offers=p.price>0?rules.filter(r=>matches(p,r)):[];
  }
  return all;
}
module.exports={rank,choose,similar,sortCards,visit,lists,update,decorate,
 ranking:async(ctx,{recommended,available})=>({first:available.includes(recommended)?recommended:available[0]}),
 variant:async(ctx,{available})=>choose(available),
 filter:async(ctx,{variants,query})=>({matches:variants.filter(v=>query.every(x=>v.includes(x))).length}),
 details:async(ctx,{sku,photos})=>({gallery:photos[sku]||[]}),
 favorites:async(ctx,{favorite,cleared})=>({favorites:[favorite],recent:cleared?[]:[favorite]})};
