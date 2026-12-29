'use strict';
const crm=require('./crm');
const {stop}=require('./crmCalendar');
const {positiveInt}=require('./iamShop');
const {html,rub,date}=require('../../html');
const {ORDER_STATUS,orderStatus,deliveryLabel}=require('../../orderStatus');

// Pre-club orders belong to the breeder account, never to a phone match.
const prior=`coalesce(o.details->>'version','1')='1'`;
const kind=`coalesce(o.details->>'kind','breeder')`;
const visible=`((o.details->>'version'='2' AND o.details->>'kind'=$2) OR (${prior} AND ${kind}=$2))`;
// All active managers may read the archive. Writes use the regular CRM owner checks.
const archived=`(${prior} OR (o.details->>'version'='2' AND (o.status IN ('delivered','cancelled') OR
  EXISTS(SELECT FROM ops_activity x WHERE x.order_id=o.id AND NOT x.active))))`;
const buyerRead=`(${prior} OR (o.details->>'version'='2' AND o.status IN ('delivered','cancelled')
  AND NOT EXISTS(SELECT FROM crm_order_work w WHERE w.order_id=o.id)))`;
const staffScope=`FROM orders o
  LEFT JOIN crm_clients c ON c.uid=o.user_id
  LEFT JOIN ut_orders u ON u.order_id=o.id
  LEFT JOIN ut_state ut ON ut.order_id=o.id AND ut.revision=o.edit_revision
  LEFT JOIN LATERAL (SELECT coalesce(ut.number,u.job->>'number') AS number) s ON true
  WHERE ${archived} AND EXISTS(SELECT FROM crm_staff WHERE id=$1 AND lease IS NULL AND (NOT is_admin OR $2))`;
const fields=`o.id,o.user_id,o.status,o.details,o.total,o.points_used,o.warehouse_status,o.delivery_status,
 o.items,o.address,o.created_at,EXISTS(SELECT FROM ut_state s WHERE s.order_id=o.id
 AND s.revision=o.edit_revision AND s.issue IS NULL AND s.shipped) AS handed`;
async function archive(db,actor,search){
  const {rows}=await db.query(`SELECT ${fields},s.number AS ut_number ${staffScope}
    ${search.where} ORDER BY o.id DESC ${search.limit}`,[actor.id,crm.elevated(actor),...search.args]);
  search.attach(rows);
  rows.archive=rows.search.archive=true;
  return rows;
}
async function card(db,req,staff){
  const id=positiveInt(req.params.id);
  if(!id||!req.user)return null;
  const {rowCount}=await db.query(`SELECT FROM orders o WHERE ${!staff?buyerRead:req.query.history==='1'?archived:prior} AND o.id=$1`,[id]);
  if(!rowCount)return null;
  let o;
  if(staff){
    const actor=await crm.actor(db,req.user);
    [o]=(await db.query(`SELECT ${fields},s.number AS ut_number, c.name AS customer,
       EXISTS(SELECT FROM iam_memberships m JOIN users u ON u.id=m.user_id
          WHERE u.home_closed_at IS NULL AND m.user_id=o.user_id AND m.kind=${kind}
          AND m.status='approved') AND (c.manager=$1 AND c.lease IS NULL OR $2) AS can_repeat
       ${staffScope} AND o.id=$3`,[actor.id,crm.elevated(actor),id])).rows;
    if(!o)stop(403,'Доступно только ответственному за клиента или заказ.');
  }else{
    const {user,iam}=await require('./ord').buyer(db,req);
    [o]=(await db.query(`SELECT ${fields} FROM orders o WHERE o.user_id=$1 AND ${buyerRead}
      AND ${kind}=$2 AND o.id=$3`,[user.id,iam.kind,id])).rows;
    if(!o)stop(404,'Заказ не найден.');
  }
  const d=o.details;
  const legacy=String(d.version)!=='2';
  // An archived card has no after-sales actions. The active view retains its own access checks.
  const repeat=staff?'/manager/v2-orders/create/'+o.user_id+'?'+new URLSearchParams({kind:d.kind||'breeder',repeat:String(id),kennelId:'general'}):
    '/app/repeat?id='+id;
  return html`<section class="panel">
    <p><a href="${staff?'/manager/v2-orders?history=1':'/app/orders'}">← К заказам</a></p>
    <h1 class="h1">Заказ № ${id} · ${rub(o.total)}</h1>
    <p>${legacy?'Прежний заказ':'Архив заказа'} · ${date(o.created_at)}${staff&&o.customer&&' · '+o.customer}</p>
    <h2>${o.handed&&!['delivered','cancelled'].includes(o.status)?'Отгружен':ORDER_STATUS[orderStatus(o)]||'Статус уточняется'}</h2>
    ${o.warehouse_status&&html`<p>На сайте · ${ORDER_STATUS[o.status]} · Склад · ${ORDER_STATUS[o.warehouse_status]}</p>`}
    ${staff&&o.ut_number&&html`<p>Заказ 1С · ${o.ut_number}</p>`}
    <p>${d.method==='pickup'?'Самовывоз':'Доставка'} · ${deliveryLabel(o)} ${d.date} ${d.slot}</p>
    ${o.address&&html`<p>${o.address}</p>`}
    <h2>Состав заказа</h2>
    <ul>${o.items.map(i=>html`<li>${i.name} ${i.sku} ${i.pack} · ${i.qty} шт.
      ${i.offerTotal!=null?html` · ${rub(i.offerTotal)} за строку`:i.price!=null&&html` × ${rub(i.price)}`}</li>`)}</ul>
    ${o.points_used>0&&html`<p>Списано баллов · ${o.points_used}</p>`}
    ${d.paymentLabel&&html`<p>${d.paymentLabel}</p>`}
    <p>Итог заказа · ${rub(o.total)}. Это не сумма к доплате.</p>
    ${!staff&&html`<p><a href="/help">Уточнить оплату или доставку</a></p>`}
    ${legacy&&o.items.length>0&&(!staff||o.can_repeat)&&html`<a class="btn" href="${repeat}">Повторить по текущим ценам</a>`}
  </section>`;
}

// Quoting a repeat neither changes the original order nor credits a purchase.
async function repeat(db,req,token){
  const id=positiveInt(token);
  if(!id)return;
  const {rows:[o]}=await db.query(`SELECT o.created_at,o.items FROM orders o
    WHERE o.user_id=$1 AND ${prior} AND ${kind}=$2 AND o.id=$3 FOR SHARE`,[req.user.id,req.iam.kind,id]);
  if(!o)return;
  // Older snapshots store the pack inside the rendered title. Check the raw
  // catalog before its presentation projection, and never guess a replacement.
  const paid=o.items.filter(i=>!i.kitId&&i.qty>(i.offerGiftQty||(i.offerGift?i.qty:0)));
  const ids=paid.map(i=>i.product_id).filter(Number.isInteger);
  const skus=paid.filter(i=>!i.product_id&&i.sku).map(i=>i.sku);
  const {rows:products}=await db.query(`SELECT id,brand,name,pack,sku FROM products
    WHERE id=ANY($1::int[]) OR sku=ANY($2::text[]) ORDER BY id FOR SHARE`,[ids,skus]);
  const map=new Map();
  for(const i of paid){
    const qty=i.qty-(i.offerGiftQty||0);
    const matches=products.filter(p=>{
      if(i.product_id?p.id!==i.product_id:!i.sku)return false;
      if(i.sku&&p.sku!==i.sku)return false;
      const title=p.brand+' — '+p.name+(p.pack?' ('+p.pack+')':'');
      return i.pack?i.pack===p.pack:i.name===title||!p.pack&&i.name===p.name;
    });
    if(matches.length!==1||!Number.isInteger(qty)||qty<=0)
      stop(409,'Сверьте артикул и фасовку перед повтором.');
    const {id,sku,pack}=matches[0],old=map.get(id);
    const sum=qty+(old?.qty||0);
    if(sum>999)stop(422,'Слишком много упаковок для повтора.');
    map.set(id,{id,qty:sum,sku,pack});
  }
  return {id,token,time:o.created_at,prior:true,lines:[...map.values()]};
}
module.exports={visible,prior,kind,archive,card,repeat};
