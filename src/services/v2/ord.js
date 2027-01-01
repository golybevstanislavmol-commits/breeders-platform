'use strict';
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual:same}=require('node:util');
const {hash}=require('../../phones');
const {ref}=require('../../onec/identity');
const {stop}=require('./crmCalendar');
const crm=require('./crm');
const shop=require('./iamShop');
const calc=require('./calc');
const cart=require('./cart');
const level=require('./level');
const ship=require('./ship');
const stopOrder=require('./stopOrder');
const inventory=require('./ordStock');
const manual=require('./ordManual');
const amendments=require('./ordProposals');
const one=async(db,q,args)=>(await db.query(q,args)).rows[0];
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);
const positive=v=>shop.positiveInt(v)||stop(404,'Запись не найдена.');
const text=(s,n=500)=>typeof s==='string'&&s.length<=n&&!s.includes('\0')?s.trim():'';
const snapshot=o=>({items:o.items,address:o.address,details:o.details,points_used:o.points_used,total:o.total,status:o.status});
async function review(ctx,{balanceWas,balanceNow,expected,current}){
  return {writeOrder:balanceWas===balanceNow&&same(expected,current)};
}
async function submit(ctx,{sameKey,requests}){return {debits:sameKey&&requests?1:requests};}
async function draft(ctx,{revision,now,claimed}){return {save:!claimed&&revision===now};}
async function cancel(ctx,{confirmed,spent}){return {restored:confirmed?0:spent};}
async function contact(ctx,{group,previous,questions,changed}){
  return {contactRequired:group!=='breeder'||!previous||!!questions||!!changed};
}
async function approve(ctx,{action,agreed,required=true}){
  return {confirmed:['approve','confirm'].includes(action)&&(!required||agreed===true)};
}
async function event(db,order,actor,name,data=snapshot(order)){
  return db.query(`INSERT INTO ord_events(order_id,actor,revision,event,snapshot)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[order.id,actor.id,order.edit_revision,name,data]);
}
async function buyer(db,req,staff=false,id,kind){
  if(!req.user)stop(403,'Войдите в клуб.');
  await crm.lock(db);
  const actor=staff?await crm.actor(db,req.user):req.user;
  // Serialize account edits but allow the notification worker, which may
  // already hold the order, to check msg_outbox's buyer foreign key.
  const user=await one(db,`SELECT * FROM users WHERE id=$1 AND NOT is_admin AND NOT desk_guest AND role='breeder'
    AND staff_login IS NULL FOR NO KEY UPDATE`,[staff?id:actor.id]);
  if(!user||!staff&&user.access_epoch!==actor.access_epoch)stop(403,'Нет доступа к заказу.');
  const iam=await one(db,`SELECT m.*,a.epoch FROM iam_memberships m LEFT JOIN iam_active a USING(user_id,kind)
    WHERE m.user_id=$1 AND m.status='approved' AND
    (CASE WHEN $2::text IS NULL THEN a.epoch IS NOT NULL ELSE m.kind=$2 END) FOR UPDATE OF m`,[user.id,staff?kind:null]);
  if(!iam||!staff&&(iam.epoch!==req.iam?.epoch||iam.kind!==req.iam.kind||iam.revision!==req.iam.revision))
    stop(403,'Проверьте выбранные условия клуба.');
  const scope=hash(['checkout',req.sessionID,actor.id,actor.access_epoch,user.id,user.access_epoch,iam.kind,iam.revision,iam.epoch,staff].join('|'));
  return {user,actor,iam,scope,manager:staff};
}
async function customer(db,req,id,kind){
  const c=await buyer(db,req,true,positive(id),kind);
  if(c.user.home_closed_at)stop(403,'Нельзя оформить заказ на закрытый профиль.');
  const client=await one(db,'SELECT * FROM crm_clients WHERE uid=$1',[c.user.id]);
  if(!client||!crm.elevated(c.actor)&&(client.manager?client.manager!==c.actor.id:client.archive||client.needs_lead))
    stop(403,'Сначала назначьте ответственного.');
  const agreement=client.manager?(await one(db,"SELECT note FROM crm_events WHERE subject=$1 AND action='agreement' ORDER BY id DESC LIMIT 1",[client.subject]))?.note:null;
  return {...c,client,agreement};
}
async function get(db,req,key,staff,{view=false}={}){
  if(!req.user)stop(403,'Войдите в клуб.');
  const id=positive(key);
  await crm.lock(db);
  const hint=await one(db,"SELECT user_id,details->>'kind' AS kind FROM orders WHERE id=$1 AND details->>'version'='2'",[id]);
  if(!hint)stop(404,'Заказ не найден.');
  const ctx=await buyer(db,req,staff,hint.user_id,hint.kind);
  if(ctx.user.id!==hint.user_id||hint.kind!==ctx.iam.kind)stop(403,'Нет доступа к заказу.');
  const order=await one(db,`SELECT o.*,w.taken_at FROM orders o JOIN crm_order_work w ON w.order_id=o.id
    WHERE o.id=$1 AND o.user_id=$2 AND o.details->>'kind'=$3 FOR UPDATE OF o,w`,[id,ctx.user.id,hint.kind]);
  if(!order) stop(404,'Заказ недоступен.');
  if(!view&&order.status==='new'&&(order.warehouse_status||order.delivery_status==='courier'))
    stop(409,'Склад уже обрабатывает заказ. Сначала сверьте отгрузку.');
  // A cancelled order is no longer in crm_open_orders. A recorded charge
  // permits its owner or lead to review the card, never to reopen the work.
  if(staff&&view&&order.status==='cancelled'&&order.details.payment==='online'){
    const client=await one(db,`SELECT subject FROM crm_clients WHERE uid=$1 AND EXISTS
      (SELECT FROM pay_attempts WHERE order_id=$2 AND status='paid')`,[order.user_id,id]);
    if(!client)stop(404,'Заказ недоступен.');
    ctx.work=await crm.read(db,ctx.actor,'clients',client.subject);
    if(!ctx.work.isOwner&&!ctx.work.lead)stop(403,'Нет доступа к заказу.');
  }else if(staff)ctx.work=await crm.read(db,ctx.actor,'orders',id);
  return {ctx,order};
}
async function attempt(db,ctx,key,order){
  if(!uuid(key))stop(403,'Откройте оформление заново.');
  const a=await one(db,`SELECT * FROM ord_attempts WHERE token=$1 AND actor=$2 AND buyer=$3 AND kind=$4 AND scope=$5
    AND base_id IS NOT DISTINCT FROM $6 FOR UPDATE`,[key,ctx.actor.id,ctx.user.id,ctx.iam.kind,ctx.scope,order?.id]);
  if(!a)stop(403,'Откройте оформление заново.');
  if(!a.result&&Date.now()-a.created_at.getTime()>86400000)stop(409,'Откройте оформление заново, расчёт устарел.');
  return a;
}
function selected(b,original){
  const input=Object.keys(b).filter(k=>k.startsWith('qty_'));
  if(input.length>200)stop(422,'За один раз можно оформить до 200 позиций.');
  const lines=input.length?input.map(k=>{
    if(typeof b[k]!=='string'||!/^\d{1,3}$/.test(b[k]))stop(422,'Укажите от 0 до 999 упаковок.');
    return {id:positive(k.slice(4)),qty:+b[k]};
  }):calc.intentRows(original||[]).map(({id,qty})=>({id,qty}));
  const added=shop.positiveInt(b.addProduct);
  if(b.addProduct!=null&&b.addProduct!==''&&!added)stop(422,'Проверьте выбранную фасовку.');
  if(added){
    const found=lines.find(l=>l.id===added);
    if(found)found.qty++;else lines.push({id:added,qty:1});
  }
  if(lines.some(l=>l.qty>999))stop(422,'Слишком много упаковок.');
  const result=lines.filter(x=>x.qty);
  if(result.length>200)stop(422,'За один раз можно оформить до 200 позиций.');
  return result;
}
function values(o){
  if(!o)return {};
  const d=o.details;
  return {method:d.method,city:d.city,street:d.street||'',flat:d.flat||'',entrance:d.entrance||'',floor:d.floor||'',intercom:d.intercom||'',kennelId:d.kennelId?String(d.kennelId):'',contact:d.contact,recipient:d.recipientOther?'other':'me',
    recipientName:d.recipientName,recipientPhone:d.recipientPhone,payment:d.payment,comment:d.comment,orderNote:d.orderNote,wish:d.wish,
    date:d.date||'manager',desiredDate:d.desiredDate||'',point:d.point,interval:d.interval,redeem:String(o.points_used)};
}
async function price(db,ctx,b,order,preview){
  const custom=ctx.manager||!!order;
  const selection=custom?selected(b,order?.items):null;
  // A later change to the customer's profile must not replace the recipient of an existing order.
  const fixed=ctx.manager&&order?.details;
  const deliveryContext=fixed&&!fixed.recipientOther
    ? {...ctx,user:{...ctx.user,name:fixed.recipientName,phone:fixed.recipientPhone}}:ctx;
  const d=await ship.prepare(db,deliveryContext,b);
  const key=[ctx.user.id,ctx.iam.kind];
  let state={intent:'0',version:0,held:{}};
  if(!custom){
    await db.query('INSERT INTO v2_baskets(user_id,kind) VALUES($1,$2) ON CONFLICT DO NOTHING',key);
    state=await one(db,'SELECT * FROM v2_baskets WHERE user_id=$1 AND kind=$2 FOR UPDATE',key);
  }
  const deskPrices=order?manual.saved(order.items):ctx.manager?manual.input(b):null;
  const inv=await shop.basket(db,ctx.user.id,ctx.iam,d.location,selection||preview,deskPrices);
  const unpriced=inv.rows.filter(p=>p.manualPrice&&!p.price);
  if(selection&&selection.length!==inv.selected.length+unpriced.length)stop(422,'Проверьте доступность выбранных товаров.');
  const args={userId:ctx.user.id,kind:ctx.iam.kind};
  const tier=await level.quote(db,args);
  const channel=(order?order.created_by:ctx.manager)?'desk':'shop';
  const declined=ctx.declined??order?.details.declinedGifts??state.declined_gifts??[];
  const offered=await calc.rules(db,{...args,tier:tier.tier?.name,channel,warehouse:d.warehouse,orderId:order?.id,
    location:d.location,declined,lock:true});
  const {q}=await calc.priced(db,{...ctx,deskPrices,location:d.location},inv.selected.map(cart.unit),offered,state.preferred);
  const requested=b.redeem??state.intent;
  if(requested!=='max'&&!/^\d{1,9}$/.test(requested))stop(422,'Укажите количество баллов.');
  const points={...args,goods:q.total,requested:requested==='max'?'max':+requested};
  const loyalty=order?await level.reprice(db,{...points,orderId:order.id}):await level.quote(db,points);
  const packKeys=await inventory.packaging(db,q.lines);
  return finishQuote({ctx,b,order,inv,loyalty,d,q,state,declined,requested,unpriced,packKeys});
}

// Finalize an already resolved basket. No database access or side effects.
// Both the transactional ORD flow and V2's independently verified snapshot
// calculate delivery, per-line amounts and quote validity here.
function finishQuote({ctx,b,order,inv,loyalty,d,q,state,declined,requested,unpriced,packKeys}){
  const fixed=ctx.manager&&order?.details;
  calc.points(q,loyalty.redeem,loyalty.earned);
  const quote=ship.quote(d,{goodsCents:q.total,rows:q.lines});
  const fee=quote.feeCents;
  if(fee!==null&&(!Number.isSafeInteger(fee)||fee<0))stop(422,'Проверьте стоимость доставки.');
  const total=q.total-loyalty.redeem*100+(fee||0);
  if(!Number.isSafeInteger(total)||total<0||total>=1e14)stop(422,'Проверьте итоговую сумму.');
  const items=q.lines.map(l=>({id:l.id,packKey:packKeys.get(l.id)||null,sku:l.sku,name:l.name,pack:l.pack,qty:l.qty,price:l.unit/100,
    unit:l.unit,...(l.manualPrice&&{manualPrice:true,manual:true,base_price:l.base_price}),
    gross:l.gross,discount:l.discount,gift:l.gift,...(l.autoGift&&{autoGift:l.autoGift}),cash:l.cash,redeemed:l.redeemed,
    earned:l.earned,shortage:!!l.shortage,stockLabel:l.stockLabel,lineId:order?.items.find(x=>x.id===l.id)?.lineId||'sku-'+l.id}));
  const details={...quote.snapshot,...(declined.length&&{declinedGifts:declined}),buyer_phone:order?.details.buyer_phone||ctx.user.phone,kind:ctx.iam.kind,version:2,feeCents:fee,needsApproval:!!quote.needsApproval,
    gross:q.gross,discount:q.discount,applied:q.applied,earned:loyalty.earned};
  // Persist the comparison values and an opaque fingerprint for the form.
  // Editable text is sent to the server only with an order or private draft.
  const shown=JSON.parse(JSON.stringify({items,total,balance:loyalty.balance,redeem:loyalty.redeem,earned:loyalty.earned,
    policy:loyalty.version,applied:q.applied,...(q.applied.length&&{campaigns:q.versions}),...(declined.length&&{declinedGifts:declined}),fee,method:details.method,warehouse:details.warehouse,payment:details.payment,
    shippingRevision:details.revision,paymentForm:details.paymentForm,collectMoney:details.collectMoney,
    desiredDate:details.desiredDate,date:details.date,point:details.point,needsApproval:details.needsApproval,interval:details.interval,version:state.version}));
  const errors=[...(quote.errors||[])];
  if(unpriced.length){
    shown.unpriced=unpriced.map(({id,qty})=>({id,qty}));
    errors.push('Укажите цену каждой фасовки в рублях, больше нуля, не более двух знаков после запятой.');
  }else if(!items.length)errors.push('Добавьте товары к заказу.');
  if(!fixed&&requested!=='max'&&+requested!==loyalty.redeem)errors.push('Доступно списание до '+loyalty.maxRedeem+' баллов. Проверьте расчёт.');
  return {ctx,b,items,unpriced,total,details,inv,loyalty,d,quote,q,state,shown,order,errors,
    valid:!!items.length&&quote.canSubmit&&!errors.length};
}
async function clean(db,model){
  const {ctx,state,items}=model;
  const keys=[ctx.user.id,ctx.iam.kind];
  const held={...state.held};
  for(const l of calc.intentRows(items)){
    const count=held[l.id]||0;
    const result=count?await db.query(`UPDATE iam_cart_items SET qty=$4,selected=false
      WHERE user_id=$1 AND kind=$2 AND product_id=$3 AND selected`,[...keys,l.id,count]):
      await db.query('DELETE FROM iam_cart_items WHERE user_id=$1 AND kind=$2 AND product_id=$3 AND selected',[...keys,l.id]);
    if(!result.rowCount)stop(409,'Корзина изменилась.');
    delete held[l.id];
  }
  await db.query(`UPDATE v2_baskets SET version=version+1,held=$3,intent='0',preferred=NULL,declined_gifts='{}',undo=NULL,notice=NULL,changed=now()
    WHERE user_id=$1 AND kind=$2`,[...keys,held]);
}
const needsWarehouse=d=>d.method==='delivery'&&!d.warehouse;

// Only the current city-to-warehouse configuration authorises dispatch.
// Stock rows outlive that configuration. Pickup points do not authorise
// courier dispatch either. Check all packs together against their base SKU.
async function deliveryStock(db,ctx,order,warehouse){
  const cfg=await one(db,'SELECT cities,revision FROM sku_config WHERE id FOR SHARE');
  const names=new Map();
  for(const [city,key] of Object.entries(cfg.cities)){
    const id=ref(key);
    if(!id||!city.trim())continue;
    const list=names.get(id)||[];
    list.push(city[0].toUpperCase()+city.slice(1));
    names.set(id,list);
  }
  const choices=[...names].map(([id,cities])=>({id,label:cities.sort().join(', ')}));
  if(warehouse==null)return {choices};
  if(!names.has(warehouse))stop(422,'Выберите действующий склад доставки.');
  const result=await inventory.inspect(db,ctx,order,warehouse);
  return {choices,warehouse,...result};
}
async function agreement(db,order,stock){
  const d=order.details;
  const {validDay,moscowDay}=require('../../delivery/runs');
  const needsDate=d.method==='delivery'&&(stock?.needsDate||!d.warehouse||!validDay(d.date)||d.date<moscowDay());
  const previous=await one(db,`SELECT count(*)::int AS n FROM level_purchases WHERE user_id=$1 AND kind=$2 AND cash>returned AND credited_at<=now()`,[order.user_id,d.kind]);
  const declined=order.status==='new'&&await one(db,"SELECT FROM ord_attempts WHERE base_id=$1 AND decision='declined' LIMIT 1",[order.id]);
  const questions=declined||stock?.blocked||stock?.changes?.length||needsDate||d.needsApproval||d.feeCents===null||!!d.wish||order.items.some(i=>i.shortage);
  const {contactRequired}=await contact({},{group:d.kind,previous:previous.n,questions,changed:order.edit_revision>1});
  return {previous:previous.n,contactRequired,needsDate};
}
// An unavailable pickup may be replaced only before the first handoff, on the same warehouse.
async function pickupOptions(db,ctx,order){
  const d=order.details;
  if(!await require('./pointHold').held(db,d))return null;
  const points=(await db.query(`SELECT point,city,address,hours,generation FROM ship_effective_points
    WHERE effective_warehouse=$1 AND enabled ORDER BY point FOR SHARE`,[d.warehouse||null])).rows;
  const check=hash(JSON.stringify(['pickup',ctx.scope,order.id,order.edit_revision,d.point,d.warehouse,points]));
  return {points,check};
}
async function confirm(db,ctx,order,b){
  if(!ctx.manager||order.status!=='new'||String(order.edit_revision)!==b.revision)stop(409,'Заказ изменился. Проверьте его снова.');
  const item=await crm.read(db,ctx.actor,'orders',order.id);
  if(!item.worker||item.worker!==ctx.actor.id&&!item.lead)stop(403,'Назначьте ответственного.');
  await amendments.ensureReviewed(db,order.id);
  const current=needsWarehouse(order.details)?null:await inventory.inspect(db,ctx,order,order.details.warehouse);
  if(current)inventory.verify(current,b);
  const {contactRequired,needsDate}=await agreement(db,order,current);
  const agreed=b.agreed==='1'||b.action==='confirm';
  if(!(await approve({},{action:b.action,agreed,required:contactRequired})).confirmed)
    stop(422,'Подтвердите согласование с клиентом.');
  const details={...order.details};
  const pickup=await pickupOptions(db,ctx,order);
  if(pickup){
    const point=pickup.points.find(p=>p.point===b.pickupPoint);
    if(!point||pickup.check!==b.pickupCheck||b.action!=='approve'||await hasHandoff(db,order.id))
      stop(409,'Пункт выдачи изменился. Согласуйте самовывоз заново.');
    const {validDay,moscowDay}=require('../../delivery/runs');
    if(!agreed||!validDay(b.pickupDate)||b.pickupDate<moscowDay())
      stop(422,'Согласуйте с покупателем пункт и дату самовывоза.');
    Object.assign(details,{point:point.point,pointGeneration:point.generation,city:point.city,
      address:point.city+', '+point.address,date:b.pickupDate});
  }else if(details.method==='pickup'&&current.needsDate){
    const {validDay,moscowDay}=require('../../delivery/runs');
    if(b.pickupCheck!=null||b.pickupPoint!=null)stop(409,'Проверьте действующий пункт выдачи.');
    if(!agreed||!validDay(b.pickupDate)||b.pickupDate<moscowDay())
      stop(422,'Согласуйте дату самовывоза всей партии.');
    details.date=b.pickupDate;
  }else if(b.pickupCheck!=null||b.pickupPoint!=null||b.pickupDate!=null){
    stop(409,'Проверьте условия самовывоза заново.');
  }
  let items=current?.items||order.items;
  let changes=current?.changes;
  if(needsWarehouse(details)){
    if(!b.warehouse)stop(422,'Проверьте склад доставки.');
    const stock=await deliveryStock(db,ctx,order,b.warehouse);
    if(stock.blocked)stop(409,stock.blocked);
    if(stock.check!==b.warehouseCheck)stop(409,'Проверьте наличие всей партии на выбранном складе заново.');
    details.warehouse=stock.warehouse;
    details.warehouseReview=stock.result;
    items=stock.items;
    changes=stock.changes;
  }else if(b.warehouse!=null||b.warehouseCheck!=null){
    stop(422,'Склад уже определён условиями получения.');
  }
  const review=details.feeCents===null;
  if(review){
    if(typeof b.fee!=='string'||!/^\d{1,7}([.,]\d{1,2})?$/.test(b.fee))stop(422,'Укажите согласованную стоимость доставки.');
    details.feeCents=Math.round(Number(b.fee.replace(',','.'))*100);
  }
  if(needsDate){
    const {validDay,moscowDay}=require('../../delivery/runs');
    if(!validDay(b.date)||b.date<moscowDay())stop(422,'Согласуйте дату доставки.');
    if(current?.lostSlot||details.date!==b.date)details.interval=null;
    details.date=b.date;
  }
  details.needsApproval=false;
  const accepted=await one(db,`UPDATE orders SET status='confirmed',details=$2,items=$5,address=$6,total=total+$3::bigint*0.01,
    updated_at=now() WHERE id=$1 AND status='new' AND edit_revision=$4 RETURNING *`,
    [order.id,details,review?details.feeCents:0,order.edit_revision,JSON.stringify(items),pickup?details.address:order.address]);
  if(!accepted)stop(409,'Заказ уже изменился.');
  await db.query(`UPDATE crm_order_work SET taken_at=coalesce(taken_at,now()),taken_by=coalesce(taken_by,$2),
    response_at=coalesce(response_at,now()),revision=revision+1 WHERE order_id=$1`,[order.id,ctx.actor.id]);
  await db.query(`INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot) VALUES($1,$2,$3,$4,$5,$6)`,
    [accepted.id,accepted.edit_revision,ctx.actor.id,ctx.actor.name,agreed,snapshot(accepted)]);
  await event(db,accepted,ctx.actor,'approved',{...snapshot(accepted),...(changes?.length&&{reviewedChanges:changes})});
  return accepted;
}
async function save(db,m,a){
  const {ctx,items,total,details,d,quote,q,loyalty}=m;
  const args=[JSON.stringify(items),details.address,details,total,loyalty.redeem];
  const order=m.order?
    await one(db,`UPDATE orders SET items=$1,address=$2,details=$3,total=$4::bigint*0.01,points_used=$5,
      edit_revision=edit_revision+1,updated_at=now() WHERE id=$6 AND edit_revision=$7 AND status='new' RETURNING *`,
      [...args,m.order.id,a.base_revision]):
    await one(db,`INSERT INTO orders(items,address,details,total,points_used,user_id,checkout_key,created_by,edit_revision)
      VALUES($1,$2,$3,$4::bigint*0.01,$5,$6,$7,$8,1) RETURNING *`,
      [...args,ctx.user.id,a.token,ctx.manager?ctx.actor.id:null]);
  if(!order)stop(409,'Откройте актуальную версию заказа.');
  const debit={userId:ctx.user.id,kind:ctx.iam.kind,orderId:order.id,quote:loyalty,lines:q.lines,revision:order.edit_revision};
  if(m.order)await level.amend(db,debit);
  else await level.spend(db,debit);
  if(!ctx.manager&&!m.order)await clean(db,m);
  // Like the old desk, employee-entered delivery details belong to this
  // order only. They must not replace the buyer's saved preferences.
  if(!ctx.manager)await ship.remember(db,ctx,d,quote);
  await event(db,order,ctx.actor,m.order?'edited':'created');
  await require('./rep').matchOrder(db,{userId:order.user_id,kind:order.details.kind,items:order.items,
    previousItems:m.order?.items,orderId:order.id});
  await db.query('UPDATE ord_attempts SET result=$1 WHERE token=$2',[order.id,a.token]);
  if(ctx.manager&&m.b.action==='confirm')await confirm(db,ctx,order,{...m.b,revision:String(order.edit_revision)});
  return {result:order.id};
}
// A live preview may change the delivery method and point redemption. It
// must not silently accept a new price list, promotion or gift allocation.
function purchaseTerms(q){
  return {
    lines:q.items.map(({id,packKey,sku,pack,qty,unit,gift,autoGift,discount})=>
      ({id,packKey,sku,pack,qty,unit,gift,autoGift,discount})),
    applied:q.applied,campaigns:q.campaigns,balance:q.balance,policy:q.policy,
    shippingRevision:q.shippingRevision
  };
}
async function checkout(db,req,{staff=false,edit=false}={}){
  const post=req.method==='POST';
  const b=post?req.body:{};
  const recalculating=post&&!staff&&!edit&&b.action==='recalc';
  const {ctx,order}=edit?await get(db,req,req.params.id,staff):
    {ctx:staff?await customer(db,req,req.params.id,req.query.kind):await buyer(db,req)};
  if(staff&&!edit)ctx.firstDraft=await require('./callDraft').load(db,req,ctx);
  const key=post?b.attempt:req.query.attempt;
  const a=(post||key)&&await attempt(db,ctx,key,order);
  if(a?.result)return {result:a.result};
  if((!staff||edit)&&manual.hasInput(b))stop(422,'Назначить цену можно только при оформлении нового заказа менеджером.');
  if(post||a){
    // The server-side attempt carries the gift decision for staff and edits.
    // For a buyer checkout the basket is authoritative across devices.
    if(staff||edit)ctx.declined=a.quote.declinedGifts||[];
    if(post&&typeof b.action==='string'&&(b.action.startsWith('skip-gift-')||b.action==='restore-gifts')){
      const restore=b.action==='restore-gifts';
      const id=restore?null:positive(b.action.slice('skip-gift-'.length));
      if(!restore&&!a.quote.items.some(i=>i.id===id&&i.autoGift))stop(409,'Проверьте состав заказа.');
      const declined=restore?[]:[...new Set([...(a.quote.declinedGifts||[]),id])];
      if(staff||edit)ctx.declined=declined;
      else if(!(await db.query(`UPDATE v2_baskets SET declined_gifts=$3,version=version+1,changed=now()
        WHERE user_id=$1 AND kind=$2 AND version=$4`,[ctx.user.id,ctx.iam.kind,declined,a.quote.version])).rowCount)
          stop(409,'Корзина изменилась. Проверьте её ещё раз.');
      b.action='recalc';
    }
  }
  if(post&&a.sent_at)stop(409,'Изменения уже переданы.');
  if(!staff&&b.action==='confirm')stop(403,'Подтверждает сотрудник.');
  if(staff&&edit){
    if(!handling(ctx))stop(403,'Сначала возьмите заказ в работу.');
    if(order.status==='confirmed'){
      ctx.linkedEdit=await require('./linkedEdit').inspect(db,ctx,order);
      if(!ctx.linkedEdit)stop(409,'Правка недоступна. Сверьте заказ, счёт, банк и склад.');
    }
    if((post&&a.base_revision!==order.edit_revision)||!ctx.linkedEdit&&(order.status!=='new'||await hasHandoff(db,order.id)))
      stop(409,'Проверьте актуальную редакцию и передачу заказа.');
    if(post&&!['recalc','submit'].includes(b.action))stop(422,'Доступна только правка состава.');
    await amendments.ensureReviewed(db,order.id);
  }
  if(edit&&b.action==='forward')return amendments.forward(db,ctx,order,a);
  if(edit&&!ctx.linkedEdit&&(order.status!=='new'||!staff&&!post&&order.taken_at))stop(409,'Изменения согласует менеджер.');
  // The employee can edit quantities only. Reconstruct all other conditions from the order.
  const fields=staff&&edit?{...values(order),...Object.fromEntries(Object.entries(b)
    .filter(([k])=>k.startsWith('qty_')||k==='addProduct'||k==='action'))}:post?b:ctx.firstDraft?ctx.firstDraft.fields:staff&&!edit&&req.query.repeat?
    await require('./rep').prefill(db,ctx,req.query):values(order);
  let m=await price(db,ctx,fields,order);
  if(staff&&edit){
    if(ctx.linkedEdit&&m.details.method==='pickup'&&order.details.date)
      m.shown.date=m.details.date=order.details.date;
    const locked=['recipientName','recipientPhone','recipientOther','contact','address','kennelId',
      'payment','paymentForm','collectMoney','method','point','pointGeneration','warehouse','zoneId','date','interval','desiredDate'];
    if(locked.some(k=>(order.details[k]??null)!==(m.details[k]??null)))
      stop(409,'Изменились условия получения или оплаты. Сверьте заказ перед переоформлением.');
    m.warnings=[];
    for(const line of m.items){
      const old=order.items.find(i=>i.id===line.id);
      if(!old)continue;
      if(old.sku!==line.sku||old.pack!==line.pack||Object.hasOwn(old,'packKey')&&old.packKey!==line.packKey)
        stop(409,'Изменилась фасовка товара. Проверьте артикул и переоформите заказ.');
      if(old.unit!==line.unit)m.warnings.push(line.name+' · изменилась цена упаковки.');
      if(old.gift>line.gift)m.warnings.push(line.name+' · меньше подарочных упаковок. Проверьте оплачиваемое количество.');
    }
    if(m.loyalty.redeem!==order.points_used)m.warnings.push('Уменьшено списание баллов до '+m.loyalty.redeem+'.');
    if(order.details.feeCents!==m.details.feeCents)m.warnings.push('Изменилась стоимость доставки.');
  }
  if(typeof b.action==='string'&&b.action.startsWith('gift-')){
    const id=positive(b.action.slice(5)),loss=a.quote.lost;
    const {lost,...before}=a.quote;
    if(edit||staff||!loss||loss.id!==id||!same(before,m.shown))stop(409,'Проверьте изменения в корзине.');
    const qty=loss.qty-loss.gift;
    const key=[ctx.user.id,ctx.iam.kind,id];
    const postponed=m.state.held[id]||0;
    const where=' WHERE user_id=$1 AND kind=$2 AND product_id=$3 AND selected';
    if(!qty&&!postponed)await db.query('DELETE FROM iam_cart_items'+where,key);
    else await db.query('UPDATE iam_cart_items SET qty=$4,selected=$5'+where,[...key,qty||postponed,qty>0]);
    if(!qty)delete m.state.held[id];
    await db.query('UPDATE v2_baskets SET version=version+1,undo=NULL,held=$3 WHERE user_id=$1 AND kind=$2',
      [ctx.user.id,ctx.iam.kind,m.state.held]);
    m=await price(db,ctx,fields,order);
  }else if(post&&!staff&&!edit){
    m=await require('./cartConflict').resolve(db,m,a.quote,rows=>price(db,ctx,fields,order,rows));
  }
  const sending=['submit','confirm'].includes(b.action);
  if(edit&&!staff&&post&&!(await draft({},{revision:a.base_revision,now:order.edit_revision,claimed:!!order.taken_at})).save){
    if(!a.sent_at)await db.query('UPDATE ord_attempts SET proposed=$2 WHERE token=$1 AND sent_at IS NULL',
      [a.token,{items:m.items,details:m.details,total:m.total,points:m.loyalty.redeem}]);
    return {...m,token:a.token,conflict:true,status:409};
  }
  const {lost,...was}=a?.quote||{};
  const termsChanged=recalculating&&!same(purchaseTerms(was),purchaseTerms(m.shown));
  const changed=!!m.choices||termsChanged||sending&&!(await review({},{expected:was,current:m.shown})).writeOrder;
  if(changed&&!edit&&!staff&&!m.choices){
    const before=was.items.find(l=>l.gift>0&&!l.autoGift&&m.items.some(x=>x.id===l.id&&x.qty===l.qty&&x.gift<l.gift));
    if(before)m.shown.lost={id:before.id,qty:before.qty,gift:before.gift-m.items.find(x=>x.id===before.id).gift};
  }
  if(sending&&m.valid&&!changed){
    const saved=ctx.linkedEdit?await require('./linkedEdit').save(db,m,a):await save(db,m,a);
    if(staff&&edit)await db.query(`INSERT INTO crm_events(subject,actor,order_id,action,category,note,details)
      VALUES($1,$2,$3,'edited','orders','Менеджер изменил состав заказа',$4)`,
      [ctx.work.subject,ctx.actor.id,order.id,{previous:order.edit_revision,from:order.total,to:m.total/100}]);
    if(ctx.firstDraft)await require('./callDraft').consume(db,ctx,saved.result);
    return saved;
  }
  const token=randomUUID();
  await db.query(`INSERT INTO ord_attempts(token,actor,buyer,kind,scope,base_id,base_revision,quote)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[token,ctx.actor.id,ctx.user.id,ctx.iam.kind,ctx.scope,order?.id,order?.edit_revision,m.shown]);
  const catalog=staff||edit?await shop.catalog(db,ctx.iam,m.d.location,{desk:staff&&!edit}):[];
  return {...m,token,catalog,changed,prior:a?.quote,status:post&&m.unpriced.length?422:changed?409:sending?422:200};
}
async function withdraw(db,req){
  const {ctx,order}=await get(db,req,req.params.id,false);
  const reason=[text(req.body.reason),text(req.body.other)].filter(Boolean).join(' · ');
  if(order.status==='cancelled')return;
  if(req.body.revision!==String(order.edit_revision))stop(409,'Заказ изменился. Проверьте его перед отменой.');
  if(order.status!=='new'){
    const e=await event(db,order,ctx.actor,'cancel_requested',{reason});
    if(e.rowCount)await db.query(`WITH task AS (INSERT INTO crm_tasks(subject,order_id,creator,title,due_at)
      SELECT subject,order_id,$2,'Проверить возможность отмены',now() FROM crm_open_orders WHERE order_id=$1 RETURNING id)
       UPDATE ord_events SET snapshot=snapshot||jsonb_build_object('taskId',task.id) FROM task
       WHERE order_id=$1 AND event='cancel_requested' AND revision=$3`,[order.id,ctx.actor.id,order.edit_revision]);
    return;
  }
  return cancelPending(db,ctx,order,reason);
}
// A previously claimed order can pass to a substitute and back. Use the
// current assignee, not the author or the employee who first claimed it.
function handling(ctx){
  return ctx.manager&&ctx.work.worker===ctx.actor.id&&!!ctx.work.taken_at;
}
async function cancelByManager(db,req){
  const {ctx,order}=await get(db,req,req.params.id,true);
  const b=req.body;
  if(!handling(ctx))stop(403,'Отменить заказ может только его исполнитель после взятия в работу.');
  const confirmed=b.action==='stopConfirmed';
  if(!confirmed&&b.action!=='cancel')stop(422,'Проверьте действие.');
  if(order.status!==(confirmed?'confirmed':'new')||String(order.edit_revision)!==b.revision||ctx.work.version!==b.workVersion)
    stop(409,'Заказ или дело изменились. Откройте заказ заново.');
  const reason=text(b.reason);
  if(!reason)stop(422,'Укажите причину отмены до 500 символов.');
  if(confirmed){
    await stopOrder.stopConfirmed(db,order,ctx,b);
    await finishCancellation(db,ctx,order,reason);
    await require('./ops').remind(db,order.id);
    await require('./pay').sync(db,order.id,{register:false});
  }else await cancelPending(db,ctx,order,reason);
  return order.id;
}
async function hasHandoff(db,id){
  return !!await one(db,`SELECT 1 FROM ord_approval WHERE order_id=$1
    UNION ALL SELECT 1 FROM ut_queue WHERE order_id=$1
    UNION ALL SELECT 1 FROM ut_state WHERE order_id=$1
    UNION ALL SELECT 1 FROM pay_attempts WHERE order_id=$1 LIMIT 1`,[id]);
}
// Both callers hold the same CRM and order locks as approve. The workflow
// for stopping an order already handed off to 1C must remain separate.
async function cancelPending(db,ctx,order,reason){
  if(await hasHandoff(db,order.id))stop(409,'Перед отменой нужно проверить передачу заказа и оплату.');
  return finishCancellation(db,ctx,order,reason);
}
async function finishCancellation(db,ctx,order,reason){
  for(const proposal of await amendments.list(db,ctx,order)){
    if(!proposal.decision)await amendments.resolve(db,order,ctx.actor,proposal,'cancelled',null);
  }
  const {restored:returned}=await require('./led').cancel(db,{orderId:order.id});
  if(order.points_used!==returned)stop(409,'Проверьте возврат баллов с менеджером.');
  const update=await db.query(`UPDATE orders SET status='cancelled',updated_at=now()
    WHERE id=$1 AND status=$3 AND edit_revision=$2`,[order.id,order.edit_revision,order.status]);
  if(!update.rowCount)stop(409,'Заказ изменился. Проверьте его снова.');
  if(ctx.manager){
    await db.query(`INSERT INTO crm_events(subject,order_id,actor,action,category,note,reason,details)
      VALUES($1,$2,$3,'cancelled','orders',$4,$5,$6)`,
      [ctx.work.subject,order.id,ctx.actor.id,'Заказ № '+order.id+' отменён',reason,
        {revision:order.edit_revision,temporary:ctx.work.temporary,returned}]);
  }
  // Internal notes stay in the staff timeline. The status trigger emits a
  // single cancellation event without any notes for the buyer's channels.
  await event(db,order,ctx.actor,'cancelled',ctx.manager?{returned}:{reason,returned});
}
async function show(db,req,staff){
  const {ctx,order:o}=await get(db,req,req.params.id,staff,{view:true});
  const approved=await one(db,'SELECT name,created,snapshot FROM ord_approval WHERE order_id=$1',[o.id]);
  const request=o.status==='confirmed'&&await stopOrder.request(db,o);
  const stopRequest=staff&&request&&handling(ctx)?{id:request.id,reason:request.snapshot.reason,blocked:await stopOrder.guidance(db,o)}:null;
  const proposals=await amendments.list(db,ctx,o);
  const manualStock=needsWarehouse(o.details);
  const stock=staff&&o.status==='new'&&manualStock?await deliveryStock(db,ctx,o,req.query.warehouse):null;
  const current=o.status==='new'&&!manualStock?await inventory.inspect(db,ctx,o,o.details.warehouse):null;
  const agreementNote=staff&&!ctx.work.temporary&&ctx.work.subject?(await one(db,
    "SELECT note FROM crm_events WHERE subject=$1 AND action='agreement' ORDER BY id DESC LIMIT 1",[ctx.work.subject]))?.note:null;
  const canCancel=o.status==='new'&&!o.warehouse_status&&handling(ctx)&&!await hasHandoff(db,o.id);
  const canEdit=canCancel||o.status==='confirmed'&&handling(ctx)&&await require('./linkedEdit').inspect(db,ctx,o);
  const pickup=staff&&o.status==='new'?await pickupOptions(db,ctx,o):null;
  return {ctx,order:o,...await agreement(db,o,current),approved,proposals,stock,current:staff?current:null,agreementNote,pickup,canCancel,canEdit,requested:!!request,stopRequest};
}
async function list(db,req,staff){
  if(staff){
    const actor=await crm.actor(db,req.user);
    const search=require('./crmOrderSearch').build(req.query,3);
    if(req.query?.history==='1')return require('./priorOrders').archive(db,actor,search);
    const {rows}=await db.query(`SELECT o.*,ship_on_hold(o.details) pickup_hold,s.number ut_number,s.issue ut_issue,s.covered,s.ready,s.shipped,
      s.movements ut_movements,s.paid ut_paid,
      EXISTS(SELECT FROM ret_units r WHERE r.order_id=o.id AND NOT r.voided AND r.kept IS NULL) returning_goods
      FROM crm_open_orders c JOIN orders o ON c.order_id=o.id
      LEFT JOIN ut_state s ON s.order_id=o.id AND s.revision=o.edit_revision
      WHERE (c.worker=$1 OR $2) AND o.details->>'version'='2' ${search.where}
      ORDER BY (s.issue IS NOT NULL) DESC,o.id DESC ${search.limit}`,[actor.id,crm.elevated(actor),...search.args]);
    search.attach(rows);
    await require('./utHistory').badges(db,rows);
    return rows;
  }
  const ctx=await buyer(db,req);
  const page=/^[1-9]\d{0,6}$/.test(req.query?.page)?Number(req.query.page):1;
  const {rows}=await db.query(`SELECT o.*,CASE WHEN o.details->>'version'='2' THEN a.active ELSE o.status NOT IN ('delivered','cancelled') END AS active,ship_on_hold(o.details) pickup_hold,s.ready,s.shipped FROM orders o JOIN ops_activity a ON a.order_id=o.id
    LEFT JOIN ut_state s ON s.order_id=o.id AND s.revision=o.edit_revision AND s.issue IS NULL
    WHERE o.user_id=$1 AND ${require('./priorOrders').visible}
    ORDER BY active DESC,o.id DESC LIMIT 101 OFFSET $3`,[ctx.user.id,ctx.iam.kind,100*(page-1)]);
  const more=rows.length>100;
  if(more)rows.pop();
  rows.paging={page,more};
  return rows;
}
async function decide(db,req){
  const {ctx,order}=await get(db,req,req.params.id,true);
  if(['acceptChanges','declineChanges'].includes(req.body.action))
    return amendments.review(db,ctx,order,req.body,{price,values,save});
  if(req.body.action!=='approve')stop(422,'Проверьте действие.');
  return confirm(db,ctx,order,req.body);
}
module.exports={selected,finishQuote,customer,buyer,review,submit,draft,cancel,contact,approve,get,checkout,withdraw,cancelByManager,show,list,decide,agreement,values};
