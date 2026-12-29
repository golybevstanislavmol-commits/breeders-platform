'use strict';
const {normPhone,phoneSearch}=require('../../input');
const {mobile,hash}=require('../../phones');
const {stop}=require('./crmCalendar');
const shop=require('./iamShop');
const manual=require('./ordManual');
const one=async(db,sql,args)=>(await db.query(sql,args)).rows[0];
// An existing account is bound opaquely. No ID or phone is exposed by the draft.
const digest=(token,phone,uid)=>hash(['first-order',token,phone,...(uid?[uid]:[])].join('|'));
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(x);
const conflict=()=>stop(409,'Проверьте номер, подтверждение телефона и одобрение выбранной группы в CRM. Если номер сменил владельца, создайте новую заявку после регистрации покупателя.');
const stale=()=>stop(409,'Товар или фасовка изменились. Сверьте состав с покупателем и создайте новую заявку.');
const phoneOf=s=>typeof s==='string'&&s.length<=40&&phoneSearch(s)&&normPhone(s);

// Identity changes use the exclusive form of this lock. Checkout may already
// hold a user row, so never wait here for a concurrent identity transaction.
async function protectNumber(db){
  const {ok}=await one(db,'SELECT pg_try_advisory_xact_lock_shared(915337) AS ok');
  if(!ok)stop(409,'Идёт проверка номера. Повторите действие.');
}

// Sign the identity of the exact pack, never include its cost, stock or raw 1C keys.
async function products(db,ids){
  if(ids)await db.query('SELECT id FROM sku_config WHERE id FOR SHARE');
  const {rows}=await db.query(`SELECT p.id,p.sku,p.name,p.brand,p.pack,p.onec_ref,p.onec_variant,p.onec_pack,p.onec_units
    FROM products p CROSS JOIN sku_config cfg LEFT JOIN sku_content meta ON meta.product_id=p.id
    WHERE ((${shop.sale}) OR (${manual.linked} AND (${manual.missing('breeder')} OR ${manual.missing('owner')})))
    ${ids?'AND p.id=ANY($1) ORDER BY p.id FOR SHARE OF p':'ORDER BY p.brand,p.name,p.pack,p.id'}`,ids?[ids]:[]);
  return rows.map(p=>{
    const {id,name,pack,sku,brand}=shop.customerText(p);
    return {id,...(!ids&&{brand,name,pack,sku}),label:[brand,name,pack,sku].filter(Boolean).join(' · '),key:id+'.'+hash('draft-pack|'+JSON.stringify(p))};
  });
}
async function save(db,actor,b){
  if(manual.hasInput(b))stop(422,'Укажите цену при оформлении после одобрения покупателя.');
  const phone=phoneOf(b.phone);
  if(!mobile(phone)||!['owner','breeder'].includes(b.kind)||!uuid(b.token))
    stop(422,'Проверьте мобильный номер и выберите условия клуба.');
  const keys=[].concat(b.product),qty=[].concat(b.qty);
  if(!keys.length||keys.length>200||keys.length!==qty.length)stop(422,'Укажите от 1 до 200 позиций.');
  const ids=keys.map(k=>typeof k==='string'&&shop.positiveInt(k.split('.')[0]));
  if(ids.some(id=>!id)||new Set(ids).size!==ids.length||
    qty.some(n=>typeof n!=='string'||!(/^[1-9]\d{0,2}$/).test(n)))stop(422,'Проверьте товары и количество. Каждую фасовку выбирайте один раз.');
  const byId=new Map((await products(db,ids)).map(p=>[p.id,p]));
  const items=ids.map((id,i)=>{
    const p=byId.get(id);
    if(!p||p.key!==keys[i])stale();
    return {...p,qty:+qty[i]};
  });
  await protectNumber(db);
  const account=await one(db,'SELECT id FROM users WHERE phone=$1 AND NOT desk_guest',[phone]);
  const params=[b.token,actor.id,digest(b.token,phone,account?.id),phone.slice(-4),b.kind,JSON.stringify(items)];
  const r=await db.query(`INSERT INTO ord_call_drafts(token,actor,phone_digest,ending,kind,items)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,params);
  if(!r.rowCount&&!await one(db,`SELECT FROM ord_call_drafts WHERE token=$1 AND actor=$2 AND phone_digest=$3
    AND ending=$4 AND kind=$5 AND items=$6 AND order_id IS NULL`,params))stop(409,'Откройте новую заявку.');
}
async function own(db,actor,token){
  const row=uuid(token)&&await one(db,'SELECT * FROM ord_call_drafts WHERE token=$1 AND actor=$2 FOR UPDATE',[token,actor.id]);
  if(!row)stop(403,'Заявка недоступна.');
  if(row.order_id)stop(409,'По этой заявке уже оформлен заказ № '+row.order_id+'.');
  return row;
}
// A user's login number must also be verified, undisputed and unique across
// account and desk representations. No contact is created, merged or assigned.
async function match(db,row,phone){
  if(!mobile(phone)||row.ending!==phone.slice(-4))conflict();
  await protectNumber(db);
  // A pre-registration draft can follow the first verification, never a
  // recycled credential. A fresh draft for the new account is allowed.
  const unbound=digest(row.token,phone)===row.phone_digest;
  const u=await one(db,`SELECT u.id FROM users u JOIN verified_phones v ON v.uid=u.id AND v.phone=u.phone
    JOIN iam_memberships m ON m.user_id=u.id AND m.kind=$2 AND m.status='approved'
    JOIN ord_call_drafts d ON d.token=$3
    WHERE u.phone=$1 AND NOT u.desk_guest AND NOT u.is_admin AND u.role='breeder'
    AND u.staff_login IS NULL AND u.home_closed_at IS NULL
    AND NOT EXISTS(SELECT FROM users g WHERE g.id<>u.id AND (g.phone IN (substr($1,2),$1)
      OR g.desk_contact_id IN (SELECT id FROM archive_contacts WHERE phone=$1)))
    AND NOT EXISTS(SELECT FROM iam_identity_cases WHERE phone=$1 AND decision IS NULL)
    AND NOT EXISTS(SELECT FROM iam_retired_phones r WHERE r.phone=$1 AND ($4 OR r.retired_at>=d.created_at))
    AND NOT EXISTS(SELECT FROM iam_identity_cases i WHERE i.reviewed_at>=d.created_at
      AND ((i.phone=$1 AND i.decision='release') OR (i.old_phone=$1 AND i.decision='change')))
    FOR SHARE OF v`,[phone,row.kind,row.token,unbound]);
  if(!u||!unbound&&digest(row.token,phone,u.id)!==row.phone_digest)conflict();
  return u.id;
}
async function open(db,req,actor){
  const row=await own(db,actor,req.body.draft);
  const id=await match(db,row,phoneOf(req.body.phone));
  await require('./ord').customer(db,req,String(id),row.kind);
  return '/manager/v2-orders/create/'+id+'?kind='+row.kind+'&draft='+row.token;
}
// Called inside the ordinary checkout transaction, after customer() has
// revalidated the employee, assignment and membership, before reading attempts.
async function load(db,req,ctx){
  const token=req.method==='POST'?req.body.draft:req.query.draft;
  if(token===undefined&&req.query.draft===undefined)return null;
  if(!ctx.manager||req.query.repeat||req.query.draft!==undefined&&req.query.draft!==token)
    stop(403,'Проверьте источник заявки.');
  const row=await own(db,ctx.actor,token);
  if(ctx.iam.kind!==row.kind||ctx.user.id!==await match(db,row,ctx.user.phone))conflict();
  const current=await products(db,row.items.map(i=>i.id));
  const byId=new Map(current.map(p=>[p.id,p.key]));
  if(row.items.some(i=>byId.get(i.id)!==i.key))stale();
  ctx.scope=hash(ctx.scope+'|draft|'+token);
  return {token,fields:Object.fromEntries(row.items.map(i=>['qty_'+i.id,String(i.qty)]))};
}
async function consume(db,ctx,orderId){
  const result=await db.query(`UPDATE ord_call_drafts d SET order_id=$3 WHERE d.token=$1 AND d.actor=$2
    AND d.order_id IS NULL AND EXISTS (SELECT FROM orders o WHERE o.id=$3 AND o.user_id=$4 AND o.created_by=$2
    AND o.details->>'kind'=d.kind)`,[ctx.firstDraft.token,ctx.actor.id,orderId,ctx.user.id]);
  if(result.rowCount!==1)stop(409,'Обновите список заявок.');
}
module.exports={products,save,open,load,consume};
