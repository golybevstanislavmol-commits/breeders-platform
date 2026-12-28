const {createHmac}=require('node:crypto');
const {normPhone}=require('../input');
const {cents,lineCents}=require('../money');
const {amount}=require('./orderBill');
const images=require('../catalogImages');

// Лимиты общие для всех экземпляров сайта и не затрагивают вход или оплату.
async function verify(c,id,network,phone,digits) {
  await c.query('SELECT pg_advisory_xact_lock(915360)');
  await c.query("DELETE FROM order_item_attempts WHERE created<=now()-interval '1 day'");
  const {rows:[limits]}=await c.query(`SELECT
    count(*) FILTER(WHERE order_id=$1) AS daily,
    count(*) FILTER(WHERE order_id=$1 AND created>now()-interval '15 minutes') AS recent,
    count(*) FILTER(WHERE network=$2 AND created>now()-interval '15 minutes') AS shared
    FROM order_item_attempts WHERE order_id=$1 OR network=$2`,[id,network]);
  if (+limits.daily>=20 || +limits.recent>=5 || +limits.shared>=30) return 429;
  if (phone && phone.slice(-4)===digits) return 200;
  await c.query('INSERT INTO order_item_attempts(order_id,network) VALUES($1,$2)',[id,network]);
  return 403;
}

async function readContents({db,tx,env},o,digits,ip) {
  const network=createHmac('sha256',env.SESSION_SECRET).update('order-items:'+ip).digest('hex');
  const phone=normPhone(o.buyer_phone);
  const status=await tx(c=>verify(c,o.id,network,phone,digits));
  if (status!==200) return {status};
  if (!Array.isArray(o.items) || !o.items.length) return {status:404};

  // Фото из текущего каталога только для того же артикула. Цены и фасовка из самого заказа.
  const ids=o.items.map(i=>i.product_id).filter(Number.isSafeInteger);
  const pictures=new Map();
  if (ids.length) {
    const {rows}=await db.query('SELECT id,sku,image FROM products WHERE id=ANY($1::int[])', [ids]);
    for (const p of rows) {
      const src=images.url(p.image,160);
      if (/^\/catalog-img\/[a-f0-9]{64}\/160\.webp(?:\?v=\d+)?$/.test(src)) pictures.set(p.id,{sku:p.sku,src});
    }
  }
  const items=o.items.map(i=>{
    const picture=pictures.get(i.product_id);
    return {name:i.name,sku:i.sku,qty:i.qty,total:lineCents(i),offer:i.offerTotal!=null,
      gifts:i.offerGiftQty || (i.offerGift ? i.qty : 0),
      image:picture && picture.sku===i.sku ? picture.src : null};
  });
  if (items.some(i=>!Number.isSafeInteger(i.qty) || i.qty<=0 || !Number.isSafeInteger(i.total) || i.total<0) ||
      items.reduce((sum,i)=>sum+i.total,0)!==cents(o.total)) return {status:409};
  return {status,items,delivery:cents(o.details.delivery_price||0),points:cents(o.points_used),total:amount(o)};
}

module.exports={readContents,verify};
