const engine=require('../public/productOffers');
const {loyalty}=require('./points');
const {stores}=require('./cities');

function project(obj,keys) {
  return Object.fromEntries(keys.filter(k=>Object.hasOwn(obj,k)).map(k=>[k,obj[k]]));
}
function publicRule(rule) {
  const safe=project(rule,['id','version','title','start','end','mode','ids','brands','exclude',
    'pct','min','scope','fixed','group','repeat','buy','bonus','gift']);
  if(rule.giftProduct)safe.giftProduct=project(rule.giftProduct,
    ['id','sku','name','pack','brand','price','image','stockLimit']);
  return safe;
}

// Берём только действующие предложения. При подтверждении заказа блокируем
// выбранные правила и актуальные подарочные позиции до завершения записи.
async function active(db,{channel,userId,warehouse,tierId,lock=false}){
  if(!['shop','desk'].includes(channel))return [];
  const {rows}=await db.query(`SELECT id,title,starts_on::text AS start,ends_on::text AS "end",version,rule
    FROM product_offers WHERE enabled
    AND (statement_timestamp() AT TIME ZONE 'Europe/Moscow')::date BETWEEN starts_on AND ends_on
    AND rule->>'channel' IN ('all',$1)
    AND (rule->>'warehouse' IS NULL OR rule->>'warehouse'=$2)
    ORDER BY id ${lock?'FOR SHARE':''}`,[channel,channel==='desk'&&stores.includes(warehouse)?warehouse:null]);
  if(!rows.length)return [];
  const rules=rows.map(({rule,...header})=>({...rule,...header}));
  let first=true;
  if(userId&&rules.some(r=>r.first)){
    first=!(await db.query("SELECT FROM orders WHERE user_id=$1 AND status<>'cancelled' LIMIT 1",[userId])).rowCount;
  }
  if(tierId==null&&rules.some(r=>r.tier!=null)){
    tierId=(await loyalty(db,userId?Number(userId):{id:null})).tier.id;
  }
  const eligible=rules.filter(r=>(!r.first||first)&&(r.tier==null||r.tier===tierId));
  const ids=[...new Set(eligible.filter(r=>r.mode==='gift').map(r=>r.gift))];
  if(!ids.length)return eligible;
  const gifts=await db.query(`SELECT id,sku,brand,name,pack,price,image,stock,store_stock
    FROM products WHERE id=ANY($1::int[]) AND active AND in_stock AND price>0
    ORDER BY id ${lock?'FOR SHARE':''}`,[ids]);
  const byId=new Map(gifts.rows.map(({stock,store_stock,...p})=>{
    p.stockLimit=store_stock&&stores.includes(warehouse)?Number(store_stock[warehouse]||0):stock;
    return [p.id,p];
  }));
  return eligible.filter(r=>{
    if(r.mode!=='gift')return true;
    const gift=byId.get(r.gift);
    if(!gift||gift.stockLimit!=null&&gift.stockLimit<r.bonus)return false;
    r.giftProduct=gift;
    return true;
  });
}

function orderItems(rows){
  return rows.map(p=>{
    const item=p.product_id?{...p}:{
      product_id:p.id,sku:p.sku,name:p.brand+' — '+p.name+(p.pack?' ('+p.pack+')':''),
      qty:p.qty,price:p.price,...project(p,['offerPrice','offerTotal','offerGift','offerGiftQty'])
    };
    delete item.manual;
    delete item.brand;
    return item;
  });
}

module.exports={...engine,active,publicRule,orderItems};
