'use strict';
const {createHash}=require('node:crypto');
const {hash}=require('../../phones');
const {one,list,check,found,positiveInt}=require('./home');
const {moscowDay,validDay}=require('../../delivery/runs');
const shop=require('./iamShop');
const level=require('./level');
const cart=require('./cart');
const crm=require('./crm');
const msg=require('./msg');
const digest=o=>createHash('sha256').update(JSON.stringify(o)).digest('hex');
const dayOf=d=>new Date(+new Date(d)+10800000).toISOString().slice(0,10);
const dayCount=(a,b)=>Math.round((Date.parse(b)-Date.parse(a))/86400000);
const key=req=>[req.user.id,req.iam.kind];
function profile(ctx,{kg90,returnsKg=0}){
 return {monthly:Math.round(Math.max(0,kg90-returnsKg)*100/3)/100};
}
function terms(ctx,{dueToExpire,regular=0}){
 return {expiring:dueToExpire,balance:dueToExpire+regular};
}
function repeat(ctx,{units,returned=0,gift=0,existing=0,choice}){
 const kept=Math.max(0,units-returned-gift);
 return {qty:choice==='add'?existing+kept:Math.max(existing,kept)};
}
function forecast(ctx,{intervals,last,consent=false,stopped=false,amounts=[]}){
 const list=intervals.slice(-4).sort((a,b)=>a-b);
 const i=Math.floor(list.length/2);
 const days=list.length<2?null:Math.round((list[i]+list[(list.length-1)>>1])/2);
 const day=days&&last?new Date(Date.parse(last)+days*86400000).toISOString().slice(0,10):null;
 const approximate=amounts.length>1&&Math.max(...amounts)>=2*Math.min(...amounts);
 return {day,days,approximate,notify:!!(day&&consent&&!stopped)};
}
function supersede(ctx,{match}){
 return {close:!!match,restartReminder:false};
}
function results(ctx,{owner,actor,paid,shipped}){
 return {salesOwner:paid&&shipped?owner:null,worker:actor};
}
const isFood=(category,name)=>(/^(dry|wet)$/i.test(category)||/корм|консерв|food/i.test([category,name].join(' ')))
  &&!/наполнител|лакомств/i.test(category);
function predictions(lines,today=moscowDay()){
 const groups=new Map();
 for(const l of lines){
   if(!l.food)continue;
   if(!groups.has(l.id))groups.set(l.id,new Map());
   const dates=groups.get(l.id),d=dayOf(l.ordered_at);
   dates.set(d,(dates.get(d)||0)+l.qty);
 }
 return [...groups].map(([id,dates])=>{
   const sorted=[...dates.keys()].sort().slice(-5);
   const intervals=sorted.slice(1).map((d,i)=>dayCount(sorted[i],d));
   const f=forecast({},{intervals,last:sorted.at(-1),amounts:sorted.map(d=>dates.get(d))});
   const left=f.day&&dayCount(today,f.day);
   const stage=!f.day?'manual':left<0?'late':left<=7?'soon':'later';
   return {id,...f,stage,left,count:sorted.length,dates:sorted};
 });
}
async function history(db,req){
 const lines=await list(db,`SELECT l.ref,l.order_id,l.ordered_at,l.credited_at,l.pid AS id,l.qty,
    p.name,p.pack,p.weight,p.category,p.sku,lp.cash-lp.returned AS net_cash
    FROM rep_lines l JOIN products p ON p.id=l.pid JOIN level_purchases lp ON lp.ref=l.ref AND lp.user_id=l.uid AND lp.kind=l.kind
    WHERE l.uid=$1 AND l.kind=$2 ORDER BY l.credited_at DESC,l.order_id DESC,l.ref,l.pid`,key(req));
 const orders=new Map(),popular=new Map();
 let kg90=0;
 for(const l of lines){
   l.food=isFood(l.category,l.name);
   if(!orders.has(l.ref))orders.set(l.ref,{id:l.order_id,token:l.order_id?String(l.order_id):'a'+digest(l.ref),
     time:l.credited_at,paid:Number(l.net_cash),lines:[]});
   const order=orders.get(l.ref);
   if(order.lines.some(x=>x.id===l.id))continue;
   order.lines.push(l);
   if(!l.food||dayCount(dayOf(l.ordered_at),moscowDay())>=90)continue;
   kg90+=(cart.weight(l)||0)*l.qty;
   if(!popular.has(l.id))popular.set(l.id,{...l,count:0});
   popular.get(l.id).count++;
 }
 const sorted=[...orders.values()];
 return {orders:sorted,last:sorted[0],familiar:[...popular.values()].sort((a,b)=>b.count-a.count||b.ordered_at-a.ordered_at),
   forecasts:predictions(lines),...profile({},{kg90})};
}
const pendingOrders=`SELECT o.id,o.user_id,o.details->>'kind' AS kind,o.items FROM orders o
  WHERE o.status IN ('new','confirmed') AND NOT EXISTS(SELECT FROM led_credits c WHERE c.order_id=o.id)
  AND NOT EXISTS(SELECT FROM led_cancellations c WHERE c.order_id=o.id)`;
const openOrders=(db,req)=>list(db,pendingOrders+" AND o.user_id=$1 AND o.details->>'kind'=$2 ORDER BY o.id DESC",key(req));
const purchased=items=>(Array.isArray(items)?items:[]).filter(p=>p?.qty>(p.gift||0)).map(p=>p.id);
const matching=(orders,id)=>orders.filter(o=>purchased(o.items).includes(id)).map(o=>o.id);

// A cancellation is a source for this buyer's explicit request only.
// Never count it as a purchase, a reminder, or a sale for a manager.
async function cancelledOrder(db,req,token){
 const id=shop.positiveInt(token);
 if(!id)return;
 const order=await one(db,`SELECT items,created_at FROM orders
   WHERE id=$3 AND user_id=$1 AND details->>'kind'=$2 AND details->>'version'='2' AND status='cancelled'
   FOR SHARE`,[...key(req),id]);
 if(!order)return;
 const packaging=await require('./ordStock').packaging(db,order.items);
 const lines=new Map();
 for(const item of order.items){
   const paid=item.qty-(item.gift||0);
   if(!Number.isInteger(item.id)||!Number.isInteger(paid)||paid<1||item.kitId)continue;
   if(Object.hasOwn(item,'packKey'))check(item.packKey===(packaging.get(item.id)||null),
     'Фасовка изменилась. Проверьте товары в каталоге.',409);
   const qty=(lines.get(item.id)?.qty||0)+paid;
   lines.set(item.id,{id:item.id,qty,sku:item.sku,pack:item.pack});
 }
 return {id,token,time:order.created_at,cancelled:true,lines:[...lines.values()]};
}
async function prepare(db,req,{lock=false,token,staff=false}={}){
 const h=await history(db,req);
 const cancelled=token&&!staff&&await cancelledOrder(db,req,token);
 const prior=token&&!cancelled&&await require('./priorOrders').repeat(db,req,token);
 const order=token?found(cancelled||prior||h.orders.find(o=>o.token===token)):h.last;
 const location=await cart.customerLocation(db,req);
 const basket=staff?null:await cart.read(db,req,location,lock);
 const inv=await shop.basket(db,req.user.id,req.iam,location,order?.lines||[]);
 if(prior)check(order.lines.every(line=>inv.rows.some(p=>p.id===line.id&&(!line.sku||p.sku===line.sku)&&(!line.pack||p.pack===line.pack))),
   'Артикул или фасовка изменились. Проверьте товары в каталоге.',409);
 if(cancelled)check(order.lines.every(line=>inv.rows.some(p=>p.id===line.id&&p.sku===line.sku&&p.pack===line.pack)),
   'Артикул или фасовка изменились. Проверьте товары в каталоге.',409);
 const q=await cart.calculate(db,req,{version:1,intent:'0',held:{}},inv,location);
 const eligibility=await level.quote(db,{userId:req.user.id,kind:req.iam.kind,goods:q.q.total,requested:'max'});
 const active=await openOrders(db,req);
 const rows=inv.rows.map(p=>{
   const inCart=basket?.rows.find(r=>r.id===p.id);
   const existing=Number(inCart?.qty||0)+Number(basket?.held?.[p.id]||0);
   const duplicates=matching(active,p.id);
   const duplicateQty=Object.fromEntries(duplicates.map(id=>[id,active.find(o=>o.id===id).items
     .reduce((sum,line)=>line?.id===p.id?sum+Math.max(0,line.qty-(line.gift||0)):sum,0)]));
   return {...p,existing,duplicates,duplicateQty,allowed:cart.available(p,req.iam)};
 });
 const hash=digest([key(req),order?.token,order?.cancelled,basket?.fingerprint,q.fingerprint,rows.map(p=>[p.id,p.qty,p.existing,p.allowed,p.stockLabel,p.duplicates,p.duplicateQty])]);
 const schedule=staff||lock?{}:await calendar(db,req,h,active);
 return {...h,order,rows,q,active,eligibility,hash,...schedule,iam:req.iam};
}
async function merge(db,req){
 const b=req.body;
 const m=await prepare(db,req,{lock:true,token:b.token});
 check(m.hash===b.hash,'Заказ или корзина изменились. Проверьте их перед повтором.',409);
 check(m.order&&m.rows.some(p=>p.allowed),'В заказе нет доступных товаров для повтора.');
 for(const p of m.rows){
   const choice=b['choice_'+p.id];
   if(p.existing)check(['target','add'].includes(choice),'Выберите количество для совпавших фасовок.');
   const qty=repeat({},{units:p.qty,existing:p.existing,choice}).qty;
   check(qty<=999,'Слишком много упаковок. Измените количество в корзине.');
   await db.query(`INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,kind,product_id) DO UPDATE SET qty=$4,selected=$5`,
   [...key(req),p.id,qty,!!p.allowed]);
 }
 await db.query(`UPDATE v2_baskets SET version=version+1,held=held-$3::text[],undo=NULL,
   changed=now(),notice='Покупка добавлена. Проверьте количество, цены и акции.' WHERE user_id=$1 AND kind=$2`,
 [...key(req),m.rows.map(p=>String(p.id))]);
}
async function prefill(db,ctx,query){
 const m=await prepare(db,ctx,{token:query.repeat,staff:true}).catch(e=>{
   if(e.homeStatus)e.iamStatus=e.homeStatus;
   throw e;
 });
 const sites=ctx.iam.kind==='breeder'?await list(db,'SELECT id FROM kennel_sites WHERE user_id=$1',[ctx.user.id]):[];
 const kennelId=sites.length===1?String(sites[0].id):query.kennelId;
 const general=sites.length>1&&kennelId==='general';
 if(sites.length&&!general&&!sites.some(k=>String(k.id)===kennelId))
   throw Object.assign(Error('Выберите питомник для повтора.'),{iamStatus:422});
 const fields={redeem:'0',kennelId:general?'':kennelId||''};
 for(const p of m.rows)if(p.allowed)fields['qty_'+p.id]=String(p.qty);
 return fields;
}

async function contactBlocked(db,uid,lock=false){
 // HTTP writes already hold the CRM lock. Take the customer lock before
 // reading the stop flags and before modifying a reminder or task.
 if(lock)found(await one(db,'SELECT id FROM users WHERE id=$1 FOR UPDATE',[uid]));
 const u=await one(db,`SELECT home_closed_at IS NOT NULL OR home_opt_out OR
   EXISTS(SELECT FROM crm_clients WHERE uid=$1 AND stopped) AS stopped FROM users WHERE id=$1`,[uid]);
 return !u||u.stopped;
}
// A partial opt-out must leave the delivery revision of the other channel
// intact. Bind each form to the saved channels and current destinations too.
function reminderStamp(req,pid,revision,channels,targets,pending){
 return hash('rep:consent:'+JSON.stringify([key(req),pid,revision,channels,targets,pending]));
}
async function calendar(db,req,h,active){
 if(!h)h=await history(db,req);
 if(!active)active=await openOrders(db,req);
 const stopped=await contactBlocked(db,req.user.id);
 const targets=stopped?{}:msg.destinations(await msg.channels(db,req.user.id),'repeat');
 const rows=await list(db,`SELECT r.pid,r.revision,r.channels AS saved,to_char(r.day,'YYYY-MM-DD') AS day,r.closed_by_order,
   p.name,p.pack,o.channel,o.status,o.destination FROM rep_reminders r JOIN products p ON p.id=r.pid
   LEFT JOIN msg_outbox o ON o.user_id=r.user_id AND o.kind='repeat'
     AND o.event_key='repeat:'||r.id||':'||r.revision AND o.channel=ANY(r.channels)
   WHERE r.user_id=$1 AND r.kind=$2 ORDER BY r.pid,o.channel`,key(req));
 const names=new Map(h.orders.flatMap(o=>o.lines.map(p=>[p.id,p])));
 const foods=new Map(h.forecasts.map(f=>[f.id,{id:f.id,name:names.get(f.id).name,pack:names.get(f.id).pack,
   prediction:f,revision:0,channels:[]}]));
 const today=moscowDay();
 for(const r of rows){
   // A later full return may have removed the last purchase of this SKU.
   // Keep its schedule accessible so the buyer can still change or stop it.
   if(!foods.has(r.pid))foods.set(r.pid,{id:r.pid,name:r.name,pack:r.pack,channels:[]});
   const item=foods.get(r.pid);
   item.revision=r.revision;
   item.saved=r.saved;
   item.day=r.day;
   item.matched=!!r.closed_by_order;
   if(r.status==='sent')item.sent=true;
   if(r.status==='queued'&&r.day>=today&&targets[r.channel]&&targets[r.channel]===r.destination)
     item.channels.push(r.channel);
 }
 for(const item of foods.values()){
   item.pending=matching(active,item.id);
   item.stamp=reminderStamp(req,item.id,item.revision,item.saved||[],targets,item.pending);
 }
 const schedule=[...foods.values()].sort((a,b)=>{
   const date=f=>f.channels.length?f.day:'9999-12-31';
   return date(a).localeCompare(date(b));
 });
 return {schedule,stopped,choices:Object.keys(targets),iam:req.iam};
}
async function cancelQueue(db,id){
 await db.query(`UPDATE msg_outbox SET status='cancelled' WHERE kind='repeat' AND status='queued'
   AND attrs->>'reminder'=$1`,[String(id)]);
}
async function remind(db,req){
 const b=req.body;
 const pid=positiveInt(b.pid);
 check(pid);
 const args=[...key(req),pid];
 const blocked=await contactBlocked(db,req.user.id,true);
 if(b.action!=='off')check(!blocked,'Уведомления отключены.',403);
 const previous=await one(db,`SELECT revision,channels FROM rep_reminders WHERE user_id=$1 AND kind=$2 AND pid=$3 FOR UPDATE`,args);
 const available=msg.destinations(await msg.channels(db,req.user.id),'repeat');
 const revision=previous?.revision||0;
 const pending=matching(await openOrders(db,req),pid);
 check(b.reminderRevision===String(revision)&&b.reminderStamp===reminderStamp(req,pid,revision,previous?.channels||[],available,pending),
   'Настройки напоминания изменились. Проверьте актуальную дату и каналы.',409);
 if(b.action==='off'){
   const r=found(await one(db,`UPDATE rep_reminders SET revision=revision+1,day=NULL,channels='{}',updated=now()
     WHERE user_id=$1 AND kind=$2 AND pid=$3 RETURNING id`,args));
   return cancelQueue(db,r.id);
 }
 const h=await history(db,req);
 if(!previous)found(h.forecasts.find(f=>f.id===pid));
 const item=found(await one(db,'SELECT name,pack FROM products WHERE id=$1',[pid]));
 const chosen=['email','telegram'].filter(k=>b[k]==='1');
 check(chosen.length&&chosen.every(k=>available[k]),'Выберите подтверждённый канал.');
 check(validDay(b.day)&&b.day>moscowDay(),'Укажите будущую дату.');
 const row=await one(db,`INSERT INTO rep_reminders(user_id,kind,pid,day,channels) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(user_id,kind,pid) DO UPDATE SET day=$4,channels=$5,revision=rep_reminders.revision+1,
      updated=now(),closed_by_order=NULL RETURNING id,revision`,[...args,b.day,chosen]);
 await cancelQueue(db,row.id);
 for(const channel of chosen)await msg.enqueue(db,{uid:req.user.id,channel,destination:available[channel],kind:'repeat',
   key:'repeat:'+row.id+':'+row.revision,at:new Date(b.day+'T10:00:00+03:00'),attrs:{reminder:row.id,pid,reminderDay:b.day},
   body:'Проверьте запас корма «'+[item.name,item.pack].filter(Boolean).join(' · ')+'». Повторить покупку можно в личном кабинете.'});
}
async function matchOrder(db,{userId,kind,items,orderId,previousItems}){
 // ORD calls this inside the same transaction as creation or revision.
 // Preserve the original manager. Compare paid packs, not gift quantities.
 const inserted=await db.query(`INSERT INTO rep_matches(order_id,manager,matched_revision)
    SELECT o.id,c.manager,o.edit_revision FROM orders o LEFT JOIN crm_clients c ON c.uid=o.user_id
    WHERE o.id=$1 AND o.user_id=$2 AND o.status<>'cancelled' AND coalesce(o.details->>'kind',$3)=$3
    ON CONFLICT(order_id) DO UPDATE SET matched_revision=excluded.matched_revision
      WHERE $4 AND rep_matches.matched_revision<excluded.matched_revision`,[orderId,userId,kind,Array.isArray(previousItems)]);
 if(!inserted.rowCount)return;
 const old=new Set(purchased(previousItems));
 const ids=purchased(items).filter(id=>!old.has(id));
 if(!supersede({},{match:ids.length}).close)return;
 const args=[userId,kind,ids,orderId];
 const matches=await list(db,`UPDATE rep_reminders SET day=NULL,revision=revision+1,
   channels='{}',closed_by_order=$4,updated=now() WHERE user_id=$1 AND kind=$2 AND pid=ANY($3) AND day IS NOT NULL RETURNING id`,args);
 for(const row of matches)await cancelQueue(db,row.id);
 await db.query(`WITH closed AS (
     UPDATE crm_tasks t SET done_at=now(),order_id=$4,revision=t.revision+1 FROM crm_clients c
     WHERE c.subject=t.subject AND c.uid=$1 AND t.repeat_kind=$2 AND t.repeat_product=ANY($3) AND t.done_at IS NULL
     RETURNING t.id)
   UPDATE msg_outbox SET status='cancelled' WHERE kind='task' AND status='queued'
     AND attrs->>'task_id' IN (SELECT id::text FROM closed)`,args);
}
module.exports={profile,terms,repeat,forecast,supersede,results,history,prepare,merge,prefill,calendar,remind,matchOrder,predictions};
async function customer(db,actor,subject,kind){
 const item=await crm.read(db,actor,'clients',subject);
 const user=found(await one(db,'SELECT id,city,home_opt_out FROM users WHERE id=$1 AND home_closed_at IS NULL',[item.uid]));
 item.stopped=item.stopped||user.home_opt_out;
 const memberships=await list(db,`SELECT m.* FROM iam_memberships m LEFT JOIN iam_active a USING(user_id,kind)
   WHERE m.user_id=$1 AND m.status='approved' ORDER BY a.epoch DESC NULLS LAST,m.kind`,[item.uid]);
 const iam=found(kind?memberships.find(x=>x.kind===kind):memberships[0]);
 return {user,iam,item,memberships};
}
function profileStamp(uid,kind,row){
 const snapshot=kind==='owner'?[row.revision,row.weight_grams,row.diet]:
   [row.city,row.breeds,row.adults,row.babies,row.address_id];
 return hash('rep:profile:'+JSON.stringify([uid,kind,row.id,row.food_id,snapshot]));
}
// Called after the CRM case check. Never build this from a directory listing.
async function overview(db,item){
 const iam=await one(db,`SELECT m.kind FROM iam_memberships m JOIN users u ON u.id=m.user_id
   LEFT JOIN iam_active a USING(user_id,kind)
   WHERE m.user_id=$1 AND m.status='approved' AND u.home_closed_at IS NULL
   ORDER BY a.epoch DESC NULLS LAST,m.kind LIMIT 1`,[item.uid]);
 if(!iam)return null;
 const {last,familiar,monthly}=await history(db,{user:{id:item.uid},iam});
 const {current,balance}=await level.quote(db,{userId:item.uid,kind:iam.kind});
 const first=await one(db,`SELECT id,title,due_at FROM crm_tasks WHERE subject=$1 AND done_at IS NULL
   ORDER BY due_at,id LIMIT 1`,[item.subject]);
 return {last,familiar:familiar.slice(0,3),monthly,current,balance,first,kind:iam.kind};
}
async function savedPacks(db,uid,kind,target){
 const column=kind==='owner'?'pet_id':'kennel_id';
 const pins=await list(db,`SELECT p.id,p.name,p.pack FROM rep_pins r JOIN products p ON p.id=r.pid
   WHERE r.${column}=$1 ORDER BY p.id`,[target]);
 const ids=pins.map(p=>p.id);
 return {pins,ids,column,packStamp:hash('rep:packs:'+JSON.stringify([uid,kind,target,ids]))};
}
async function changePacks(db,actor,subject,ctx,b){
 const [uid,kind]=key(ctx),target=positiveInt(b.target);
 found(await one(db,kind==='owner'?
   'SELECT id FROM iam_pets WHERE id=$1 AND owner_id=$2 AND archived IS NULL FOR UPDATE':
   'SELECT id FROM kennel_sites WHERE id=$1 AND user_id=$2 FOR UPDATE',[target,uid]));
 const {ids,column,packStamp}=await savedPacks(db,uid,kind,target);
 check(packStamp===b.packStamp,'Закрепления изменились. Обновите страницу.',409);
 const values=b.packs===undefined?[]:[b.packs].flat();
 const next=values.map(positiveInt);
 check(next.every(Boolean)&&new Set(next).size===next.length);
 const eligible=new Set([...ids,...(await shop.catalog(db,ctx.iam)).map(p=>p.id)]);
 check(next.every(pid=>eligible.has(pid)),'Фасовка недоступна.',409);
 await db.query(`DELETE FROM rep_pins WHERE ${column}=$1`,[target]);
 await db.query(`INSERT INTO rep_pins(${column},pid) SELECT $1,unnest($2::int[])`,[target,next]);
 await db.query(`INSERT INTO crm_events(actor,subject,action,category,note,details)
   VALUES($1,$2,'packs','profile','Изменены закреплённые фасовки',$3)`,
   [actor.id,subject,{kind,target,before:ids,after:next}]);
}
async function panel(db,actor,subject,kind,target){
 const ctx=await customer(db,actor,subject,kind);
 const m=await prepare(db,ctx,{staff:true});
 const args=[ctx.user.id];
 const kennels=ctx.iam.kind!=='breeder'?[]:await list(db,`SELECT k.id,k.title,k.city,k.breeds,r.adults,r.babies,r.food_id,
   a.city AS address_city,a.street,s.address_id,
   (SELECT count(*) FROM site_litters WHERE kennel_id=k.id) litters,
   (SELECT coalesce(sum(b.shipped),0) FROM kit_bookings b JOIN site_litters l ON l.id=b.litter_id
     WHERE l.kennel_id=k.id AND l.user_id=k.user_id) kits,
   (SELECT count(*) FROM iam_invitations WHERE kennel_id=k.id AND accepted_at IS NOT NULL) families
   FROM kennel_sites k LEFT JOIN rep_kennels r ON r.kennel_id=k.id LEFT JOIN ship_kennels s ON s.kennel_id=k.id
   LEFT JOIN user_addresses a ON a.id=s.address_id AND a.user_id=k.user_id WHERE k.user_id=$1 ORDER BY k.id`,args);
 const pets=ctx.iam.kind!=='owner'?[]:await require('./petProfiles').profiles(db,ctx.user.id,{staff:true});
 for(const row of [...pets,...kennels])row.stamp=profileStamp(ctx.user.id,ctx.iam.kind,row);
 const products=await shop.catalog(db,ctx.iam);
 m.forecasts=m.forecasts.filter(f=>!matching(m.active,f.id).length);
 const tasks=await list(db,`SELECT id,title,due_at,repeat_product,repeat_kind FROM crm_tasks WHERE subject=$1 AND done_at IS NULL
  ORDER BY due_at,id`,[subject]);
 const addresses=await list(db,'SELECT id,city,street FROM user_addresses WHERE user_id=$1 ORDER BY id',args);
 const recipients=await list(db,'SELECT name,phone FROM ship_recipients WHERE user_id=$1 ORDER BY id',args);
 const agreement=(await one(db,"SELECT note FROM crm_events WHERE subject=$1 AND action='agreement' ORDER BY id DESC LIMIT 1",[subject]))?.note;
 const subjects=ctx.iam.kind==='owner'?pets:kennels;
 const current=target===undefined?subjects[0]:found(subjects.find(row=>row.id===positiveInt(target)));
 const packs=current?await savedPacks(db,ctx.user.id,ctx.iam.kind,current.id):{};
 return {...m,...ctx,pets,kennels,products,tasks,addresses,recipients,agreement,subjects,current,...packs};
}
async function action(db,actor,subject,b){
 const ctx=await customer(db,actor,subject,b.kind);
 const [uid,kind]=key(ctx);
 const pid=positiveInt(b.pid);
 const {timestamp,number}=require('./crmCalendar');
 const {clean}=require('./home');
 if(b.action==='task'){
   check(!await contactBlocked(db,uid,true)&&b.allowed==='1','Проверьте разрешение на связь.',403);
   const due=timestamp(b.due);
   check(due>new Date(),'Выберите будущее время.');
   const prediction=found((await history(db,ctx)).forecasts.find(f=>f.id===pid));
   check(prediction.day,'Пока мало покупок для прогноза. Запланируйте обычный контакт в карточке клиента.',409);
   check(!matching(await openOrders(db,ctx),pid).length,'Эта фасовка уже в открытом заказе. Проверьте карточку клиента.',409);
   const created=await one(db,`INSERT INTO crm_tasks(subject,title,due_at,creator,repeat_kind,repeat_product)
    SELECT $1,'Повтор покупки · '||name||' '||coalesce(pack,''),$2,$3,$4,id FROM products WHERE id=$5
    ON CONFLICT DO NOTHING RETURNING id`,[subject,due,actor.id,kind,pid]);
   if(created)await db.query(`INSERT INTO crm_events(actor,subject,task_id,action,category,note)
     VALUES($1,$2,$3,'task','tasks','Повтор покупки, разрешение на связь проверено')`,[actor.id,subject,created.id]);
   return;
 }
 check(b.action==='packs'||(b.action==='pin'&&(!b.pid||pid)));
 found(await one(db,`SELECT u.id FROM users u JOIN iam_memberships m ON m.user_id=u.id
   WHERE u.id=$1 AND m.kind=$2 AND m.status='approved' AND u.home_closed_at IS NULL FOR UPDATE OF u`,[uid,kind]));
 if(b.action==='packs')return changePacks(db,actor,subject,ctx,b);
 async function validate(previous){
   check(b.profileStamp===profileStamp(uid,kind,previous),'Данные профиля изменились. Проверьте актуальные сведения и повторите правку.',409);
   // A hidden pack may stay pinned. A new pin still requires a visible pack.
   if(pid&&pid!==previous.food_id)found((await shop.catalog(db,ctx.iam)).find(p=>p.id===pid));
 }
 let before,after;
 if(kind==='owner'){
   const pet=positiveInt(b.pet);
   before=found(await one(db,`SELECT id,revision,weight_grams,diet,food_id FROM iam_pets
    WHERE id=$1 AND owner_id=$2 AND archived IS NULL FOR UPDATE`,[pet,uid]));
   await validate(before);
   const diet=clean(b.diet),weight=clean(b.weight).replace(',','.');
   check(diet.length<=400&&(!weight||(/^\d{1,4}(\.\d{1,3})?$/.test(weight)&&Number(weight)>0&&Number(weight)<=1000)));
   after=await one(db,`UPDATE iam_pets SET food_id=$3,weight_grams=$4,diet=$5,revision=revision+1
    WHERE id=$1 AND owner_id=$2 RETURNING id,weight_grams,diet,food_id`,[pet,uid,pid,weight?Math.round(+weight*1000):null,diet]);
 }else{
   const kennel=positiveInt(b.kennel);
   before=found(await one(db,`SELECT k.id,k.city,k.breeds,r.food_id,r.adults,r.babies,s.address_id
    FROM kennel_sites k LEFT JOIN rep_kennels r ON k.id=r.kennel_id LEFT JOIN ship_kennels s ON k.id=s.kennel_id
    WHERE k.id=$1 AND k.user_id=$2 FOR UPDATE OF k`,[kennel,uid]));
   await validate(before);
   const address=positiveInt(b.address);
   if(b.address)found(await one(db,'SELECT FROM user_addresses WHERE id=$1 AND user_id=$2',[address,uid]));
   const city=clean(b.city),breeds=clean(b.breeds);
   check(city.length<=120&&breeds.length<=500);
   after={id:kennel,city,breeds,food_id:pid,adults:number(b.adults,0,9999),babies:number(b.babies,0,9999),address_id:address};
   await db.query('UPDATE kennel_sites SET city=$2,breeds=$3 WHERE id=$1',[kennel,city,breeds]);
   await db.query(`INSERT INTO rep_kennels(kennel_id,adults,babies,food_id) VALUES($1,$2,$3,$4)
    ON CONFLICT(kennel_id) DO UPDATE SET adults=$2,babies=$3,food_id=$4`,[kennel,after.adults,after.babies,pid]);
   if(address)await db.query(`INSERT INTO ship_kennels(kennel_id,address_id) VALUES($1,$2)
    ON CONFLICT(kennel_id) DO UPDATE SET address_id=$2`,[kennel,address]);
   else await db.query('DELETE FROM ship_kennels WHERE kennel_id=$1',[kennel]);
 }
 await db.query(`INSERT INTO crm_events(actor,subject,action,category,note,details)
   VALUES($1,$2,'pin','profile','Изменены общие данные о питомце или питомнике',$3)`,
 [actor.id,subject,{kind,before,after}]);
}
async function report(db,from='2000-01-01',to=moscowDay()){
 check(validDay(from)&&validDay(to)&&from<=to,'Проверьте отчётный период.');
 const people=await list(db,`WITH eligible AS (
   SELECT m.manager,c.order_id,p.cash-p.returned AS cash FROM rep_matches m JOIN led_credits c USING(order_id)
   JOIN orders o ON o.id=c.order_id JOIN level_purchases p USING(ref)
   WHERE p.cash>p.returned AND o.status<>'cancelled' AND (p.credited_at AT TIME ZONE 'Europe/Moscow')::date BETWEEN $1 AND $2
     AND NOT EXISTS(SELECT FROM led_cancellations l WHERE l.order_id=c.order_id)
     AND EXISTS(SELECT FROM level_purchases h WHERE h.user_id=p.user_id AND h.kind=p.kind
      AND h.credited_at<=o.created_at AND h.ref<>p.ref AND h.cash>h.returned)
 ), acts AS (
    SELECT actor,order_id FROM ord_approval WHERE (created AT TIME ZONE 'Europe/Moscow')::date BETWEEN $1 AND $2
 ), done AS (
    SELECT done_by,id,title,done_at FROM crm_tasks WHERE done_by IS NOT NULL AND (done_at AT TIME ZONE 'Europe/Moscow')::date BETWEEN $1 AND $2
 )
 SELECT s.id,s.name,(SELECT count(*)::int FROM acts WHERE actor=s.id) AS confirmed,
    (SELECT count(*)::int FROM done WHERE done_by=s.id) AS done,
    (SELECT count(*)::int FROM eligible WHERE manager=s.id) AS repeats,
    (SELECT coalesce(sum(cash),0)::text FROM eligible WHERE manager=s.id) AS revenue,
    ARRAY(SELECT order_id FROM eligible WHERE manager=s.id) AS sales,
    ARRAY(SELECT order_id FROM acts WHERE actor=s.id) AS approvals,
    ARRAY(SELECT json_build_object('id',id,'title',title,'at',done_at) FROM done
      WHERE done_by=s.id ORDER BY done_at DESC,id DESC LIMIT 100) AS completed
   FROM users s WHERE s.id IN (SELECT id FROM crm_staff UNION SELECT manager FROM eligible UNION SELECT actor FROM acts UNION SELECT done_by FROM done)
   ORDER BY s.name,s.id`,[from,to]);
 // Current work is independent of the sales interval. Keep one row per
 // case, even when it is both late and unassigned. Staff on leave keep
 // their sales but open work follows the current worker.
 const cases=await list(db,`WITH cases AS (
    SELECT 'order' AS type,order_id AS id,NULL::text AS title,worker,
      CASE WHEN response_at IS NULL THEN deadline END AS due FROM crm_open_orders WHERE status='new'
    UNION ALL
    SELECT 'task',task_id,title,worker,due_at FROM crm_open_tasks
    UNION ALL
    SELECT 'application',a.id,NULL,r.worker,
      CASE WHEN m.status='clarify' THEN a.follow_at ELSE least(a.due_at,a.decision_at) END
    FROM iam_applications a JOIN crm_reviewers r ON r.id=a.id JOIN iam_memberships m USING(user_id,kind)
    WHERE m.status IN ('pending','clarify'))
   SELECT *,worker IS NULL AS unassigned,coalesce(due<now(),false) AS overdue FROM cases
     ORDER BY due NULLS LAST,type,id`);
 const work=cases.filter(c=>c.unassigned||c.overdue);
 const byWorker=new Map();
 for(const c of cases)if(c.worker){
   if(!byWorker.has(c.worker))byWorker.set(c.worker,[]);
   byWorker.get(c.worker).push(c);
 }
 return {from,to,work,people:people.map(p=>({...p,revenue:Number(p.revenue),open:byWorker.get(p.id)||[]}))};
}
async function queue(db,actor,query){
 const lead=crm.elevated(actor);
 if(lead)await require('./crmCalendar').sync(db);
 const lines=await list(db,`SELECT c.subject,c.uid,c.name,l.kind,l.pid AS id,l.qty,l.ordered_at,p.category,p.name AS product,p.pack
    FROM crm_clients c JOIN rep_lines l ON l.uid=c.uid JOIN products p ON p.id=l.pid JOIN users u ON u.id=c.uid
    JOIN iam_memberships m ON m.user_id=c.uid AND m.kind=l.kind AND m.status='approved'
    WHERE NOT c.stopped AND NOT u.home_opt_out AND u.home_closed_at IS NULL AND ($2 OR c.manager=$1 AND c.lease IS NULL)`,[actor.id,lead]);
 const clients=new Map(),pending=new Set();
 const ids=[...new Set(lines.map(l=>l.uid))];
 if(ids.length)for(const order of await list(db,pendingOrders+' AND o.user_id=ANY($1)',[ids])){
   for(const id of purchased(order.items))pending.add([order.user_id,order.kind,id].join(':'));
 }
 for(const r of lines){
   if(pending.has([r.uid,r.kind,r.id].join(':')))continue;
   const k=r.subject+r.kind;
   if(!clients.has(k))clients.set(k,[]);
   clients.get(k).push({...r,food:isFood(r.category,r.product)});
 }
 const rows=[];
 for(const group of clients.values())for(const d of predictions(group)){
   if(['late','soon'].includes(d.stage))rows.push({...group.find(r=>r.id===d.id),...d});
 }
 return {rows:rows.sort((a,b)=>a.left-b.left),report:lead?await report(db,query.from,query.to):null};
}
Object.assign(module.exports,{customer,overview,panel,action,report,queue});
// Called only by a verified archive adapter in the same transaction as LEVEL.
// Missing SKU allocation for a correction deliberately hides the old quantities.
async function importArchive(db,h){
 if(!h.archive||!h.buyerVerified||h.disputed)return false;
 const items=h.lines||[];
 check(Array.isArray(items)&&items.length<=200);
 const ids=new Set();
 const net=[];
 for(const p of items){
   const {id,qty,gift=0,returned=0}=p;
   check([id,qty,gift,returned].every(Number.isSafeInteger)&&id>0&&!ids.has(id)
     &&qty>=1&&qty<=999&&gift>=0&&gift<=qty&&returned>=0&&returned<=qty);
   ids.add(id);
   const kept=repeat({},{units:qty,returned,gift}).qty;
   if(kept>0)net.push({id,qty:kept});
 }
 const at=new Date(h.orderedAt??h.at);
 check(Number.isFinite(+at)&&+at<=+new Date(h.at));
 if(!await level.recordPurchase(db,h))return false;
 const ref=h.ref.trim();
 const row=await one(db,'SELECT archive FROM level_purchases WHERE ref=$1',[ref]);
 check(row?.archive,'Есть совпадающая покупка сайта.',409);
 await db.query('DELETE FROM rep_archive_lines WHERE ref=$1',[ref]);
 if(net.length)await db.query(`INSERT INTO rep_archive_lines(ref,pid,revision,qty,ordered_at)
   SELECT $1,a.id,$2,a.qty,$3 FROM jsonb_to_recordset($4::jsonb) a(id int,qty int)`,[ref,h.revision,at,JSON.stringify(net)]);
 return true;
}
module.exports.importArchive=importArchive;
