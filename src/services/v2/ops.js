'use strict';
const {html,rub}=require('../../html');
const {normPhone,phoneSearch}=require('../../input');
const {validDay,moscowDay}=require('../../delivery/runs');
const {stop}=require('./crmCalendar');
const {get}=require('./ord');
const crm=require('./crm');
const {state,load,event,one}=require('./ut');
const text=(s,n=500)=>typeof s==='string'&&s.length<=n&&!s.includes('\0')?s.trim():'';
const phone=p=>phoneSearch(text(p))?normPhone(p):'';
const day=d=>Math.floor((+new Date(d)+10800000)/86400000);
const currency=s=>typeof s==='string'&&/^\d{1,7}([.,]\d\d?)?$/.test(s)?Math.round(Number(s.replace(',','.'))*100):null;
const pickupClock=(_,{readyDay,planDay,channels})=>{
  const base=Math.max(readyDay,planDay||readyDay);
  return {taskDay:base+(channels?3:1),remindDay:channels?base+1:null};
};
const incident=(_,{attempt,reports})=>({openCases:Number(!!attempt&&reports>0)});
const archiveOrder=(_,{paid,shipped,nextDay,failed})=>({active:!(paid&&shipped&&nextDay&&!failed)});
const secondRide=(_,{debt,rideAllowed})=>({stillDue:debt,allowed:!!rideAllowed||debt===0});
// Before dispatch only. Receiving an actual shipment fact must stay independent
// of the payment status, as do preparation and creation of the top-up link.
async function redeliveryGate(db,o,simulation){
 const d=o.details;
 if(d.method!=='delivery'||!Object.hasOwn(d,'allowBeforePayment'))return {ok:true};
 // Previously agreed trips have the surcharge in their immutable audit event.
 const charge=d.redeliveryCents??(await one(db,`SELECT details FROM crm_events
   WHERE order_id=$1 AND action='ops_ride' ORDER BY id DESC LIMIT 1`,[o.id]))?.details.rate;
 const review={ok:false,issue:'redelivery_review'};
 if(!Number.isSafeInteger(charge)||charge<0||charge>d.feeCents)return review;
 const fresh=await require('./ut').reconcile(db,o.id,simulation);
 if(!fresh.ok||!fresh.current?.posted||fresh.current.revision!==o.edit_revision)return review;
 if(charge===0)return {ok:true};
 if((await require('./ret').signal(db,o.id)).blocked)return review;
 const pay=require('./pay');
 const money=d.payment==='online'?await pay.sync(db,o.id,{register:false}):
   pay.balance({},{total:Math.round(Number(o.total)*100),paid:Number(fresh.current.paid)});
 if(!money||money.state==='review'||money.state==='refunded')return review;
 const choice=secondRide({},{debt:money.due,rideAllowed:d.allowBeforePayment===true});
 return choice.allowed?{ok:true}:{ok:false,issue:'redelivery_due'};
}
// A later revision can replace every package without undoing the first trip.
async function hasDeparted(db,id,s){
 return s.shipped||!!await one(db,"SELECT FROM v2_events WHERE order_id=$1 AND kind IN ('shipment_seen','shipped') LIMIT 1",[id]);
}
function switchPoint(_,{departed,shipmentStore,pickupStore,fee}){
 return {allowed:!!shipmentStore&&shipmentStore===pickupStore,deliveryFee:departed?fee:0};
}
const receiver=(_,{changed,previousNotified})=>({withdrawOld:!!(changed&&previousNotified)});
const contacts=require('./opsContacts');
const {issue,saveContacts}=contacts;
const solution=(_,{ordered,kept,refundChosen})=>({redeliver:!refundChosen&&ordered>kept});
async function task(db,o,title,actor){
 const row=await one(db,`INSERT INTO crm_tasks(subject,order_id,creator,title,due_at)
   SELECT subject,order_id,$2,$3,now() FROM crm_open_orders WHERE order_id=$1 RETURNING id`,
 [o.id,actor||o.approved_by||o.user_id,title]);
 if(!row)stop(409,'Нет открытого дела по этому заказу.');
 return row.id;
}
async function log(db,o,u,b,data={}){
 const key=await one(db,`INSERT INTO crm_events(subject,order_id,actor,action,category,note,reason,details)
   SELECT subject,order_id,$2,$3,'orders',$4,$5,$6 FROM crm_open_orders WHERE order_id=$1 RETURNING id`,
   [o.id,u.id,'ops_'+b.action,data.label,text(b.reason),data]);
 return key?.id;
}
async function clearPickup(db,o){
 await db.query(`UPDATE crm_tasks SET done_at=coalesce(done_at,now()) WHERE id IN
   (SELECT task_id FROM ops_pickup WHERE order_id=$1 AND ended_at IS NULL)`,[o.id]);
 await db.query('UPDATE ops_pickup SET ended_at=now() WHERE order_id=$1 AND ended_at IS NULL',[o.id]);
 await db.query(`UPDATE msg_outbox SET status='cancelled' WHERE order_id=$1 AND kind IN ('ready','pickup_reminder') AND status='queued'`,[o.id]);
}
async function remind(db,id,at=new Date()){
 const o=await load(db,id);
 if(!o)return;
 const s=await state(db,id);
 if(o.status==='cancelled'||o.details.method!=='pickup'||s?.shipped)return clearPickup(db,o);
 if(await require('./pointHold').held(db,o.details)){
   await clearPickup(db,o);
   if(o.status==='confirmed'&&await one(db,`SELECT FROM msg_outbox WHERE order_id=$1 AND kind='ready'
      AND attrs->>'revision'=$2 AND status IN ('sent','review')`,[id,String(o.edit_revision)])){
     await event(db,id,'pickup_paused',o.edit_revision,{revision:o.edit_revision});
   }
   return;
 }
 if(o.status!=='confirmed'||!s?.ready||s.revision!==o.edit_revision||s.issue||!s.posted)return;
 const eventKey=o.id+':ready:'+s.revision;
 const ready=await one(db,"SELECT created_at FROM v2_events WHERE order_id=$1 AND event_key=$2",[o.id,eventKey]);
 if(!ready)return;
 const p=await one(db,`INSERT INTO ops_pickup(order_id,revision) VALUES($1,$2)
    ON CONFLICT(order_id,revision) DO UPDATE SET revision=EXCLUDED.revision RETURNING *`,[id,s.revision]);
 if(p.ended_at||p.task_id)return;
 const msg=require('./msg');
 const channel=Object.keys(msg.destinations(await msg.channels(db,o.user_id),'order')).length>0;
 const {taskDay,remindDay}=pickupClock({},{readyDay:day(ready.created_at),planDay:day(o.details.date||o.details.desiredDate||0),channels:channel});
 if(day(at)>=taskDay){
   const idTask=await task(db,o,'Уточнить день самовывоза');
   await db.query('UPDATE ops_pickup SET task_id=$3 WHERE order_id=$1 AND revision=$2',[id,s.revision,idTask]);
 }else if(remindDay&&day(at)>=remindDay&&!p.reminder_at){
   await event(db,id,'pickup_reminder',s.revision,{revision:s.revision});
   await db.query('UPDATE ops_pickup SET reminder_at=$3 WHERE order_id=$1 AND revision=$2',[id,s.revision,at]);
 }
}
async function goods(db,o,u,b){
 const line=o.items.find(i=>i.lineId===b.line);
 const qty=Number(b.qty);
 if(!line||!Number.isInteger(qty)||qty<1||qty>line.qty)stop(422,'Сверьте позицию и количество.');
 const old=await one(db,'SELECT * FROM ops_goods WHERE order_id=$1 AND line_id=$2',[o.id,b.line]);
 if(old?.dispatched)stop(409,'Довоз уже передан. Сначала согласуйте его остановку.');
 if(await one(db,'SELECT FROM ret_units WHERE order_id=$1 AND product=$2 AND NOT voided AND kept IS NULL',[o.id,line.id]))
   stop(409,'По этой позиции уже оформляют возврат.');
 if(b.action==='dispatched'){
   if(!old||old.choice==='refund')stop(409,'Довоз не согласован.');
   await db.query('UPDATE ops_goods SET dispatched=true WHERE order_id=$1 AND line_id=$2',[o.id,b.line]);
   return log(db,o,u,b,{label:'Довоз передан',line:b.line});
 }
 if(!['shortage','damage','mix'].includes(b.type)||!['redeliver','refund','replace'].includes(b.choice))
   stop(422,'Уточните вопрос и решение.');
 const redeliver=solution({},{ordered:line.qty,kept:line.qty-qty,refundChosen:b.choice==='refund'}).redeliver;
 const cash=Number(BigInt(line.cash)*BigInt(qty)/BigInt(line.qty));
 const points=Number(BigInt(line.redeemed)*BigInt(qty)/BigInt(line.qty));
 const info={label:redeliver?'Согласован довоз':'Выбран возврат',cash,points,line:b.line,qty};
 if(b.choice==='replace'){
   const replacement=text(b.replacement,150),price=currency(b.price);
   if(!replacement||price===null||b.priceAccepted!=='1')stop(422,'Согласуйте артикул замены и цену.');
   Object.assign(info,{replacement,price,difference:price-cash,label:'Согласована замена'});
 }
 const title=(redeliver?'Сверить довоз':'Проверить возврат')+' · '+line.sku+' · '+qty+' шт.';
 const taskId=old?.task_id||await task(db,o,title,u.id);
 if(old)await db.query('UPDATE crm_tasks SET title=$1,revision=revision+1 WHERE id=$2',[title,taskId]);
 await db.query(`INSERT INTO ops_goods(order_id,line_id,qty,kind,choice,task_id,details) VALUES($1,$2,$3,$4,$5,$6,$7)
   ON CONFLICT(order_id,line_id) DO UPDATE SET qty=$3,kind=$4,choice=$5,details=$7`,[o.id,line.lineId,qty,b.type,b.choice,taskId,info]);
 await log(db,o,u,b,info);
}
function chooseReceiver(ctx,b){
 if(!['me','other'].includes(b.recipient))stop(422,'Уточните получателя у покупателя.');
 const other=b.recipient==='other';
 const name=other?text(b.name,120):ctx.user.name;
 const tel=phone(other?b.phone:ctx.user.phone);
 if(!name||!tel)stop(422,'Проверьте имя и номер получателя.');
 return {recipientOther:other,recipientName:name,recipientPhone:tel,recipientScope:other?'deliveryOnly':'buyer'};
}
async function revise(db,o,u,b,d,audit={label:'Согласованы новые условия получения'}){
 const old=o.details,rate=d.feeCents-old.feeCents;
 const fresh=await one(db,`UPDATE orders SET details=$2,total=total+$3::bigint*0.01,address=$4,
    delivery_status=NULL,warehouse_status=NULL,edit_revision=edit_revision+1,updated_at=now()
    WHERE id=$1 AND edit_revision=$5 AND status='confirmed' RETURNING *`,[o.id,d,rate,d.address,o.edit_revision]);
 if(!fresh)stop(409,'Заказ изменился.');
 const snap={items:fresh.items,address:fresh.address,details:d,points_used:fresh.points_used,total:fresh.total,status:fresh.status};
 const accepted=await db.query(`UPDATE ord_approval SET revision=$2,name=$3,actor=$4,created=now(),agreed=true,snapshot=$5
   WHERE order_id=$1 AND revision=$6`,[o.id,fresh.edit_revision,u.name,u.id,snap,o.edit_revision]);
 if(!accepted.rowCount)stop(409,'Нет подтверждения исходной версии.');
 await clearPickup(db,o);
 const sent=await one(db,`SELECT FROM msg_outbox WHERE order_id=$1 AND recipient='other' AND status='sent' AND kind IN ('ready','shipped')`,[o.id]);
 const changed=old.recipientPhone!==d.recipientPhone;
 if(receiver({},{changed,previousNotified:!!sent}).withdrawOld||sent&&old.method!==d.method){
   await event(db,o.id,'withdraw_recipient',o.edit_revision,{beforeRevision:o.edit_revision});
 }
 // A failed withdrawal for an earlier recipient still needs its retry,
 // unless that recipient has just been invited back.
 await db.query(`UPDATE msg_outbox SET status='cancelled' WHERE order_id=$1 AND status='queued'
   AND ((recipient='other' AND (kind<>'withdraw_recipient' OR attrs->>'phone'=$2))
     OR kind IN ('payment_reminder','payment_ready','shipped'))`,[o.id,normPhone(d.recipientPhone)]);
 await event(db,o.id,'ops_revision',fresh.edit_revision,{previous:o.edit_revision,actor:u.id});
 await log(db,o,u,b,{...audit,rate,revision:fresh.edit_revision});
}
async function action(db,req){
 const {ctx,order:o}=await get(db,req,req.params.id,true);
 const b=req.body,u=ctx.actor,d={...o.details};
 if(o.status!=='confirmed'||b.revision!==String(o.edit_revision))stop(409,'Проверьте текущую версию заказа.');
 const s=await state(db,o.id);
 const open=await one(db,'SELECT * FROM ops_cases WHERE order_id=$1 AND closed_at IS NULL ORDER BY revision DESC LIMIT 1',[o.id]);
 if(!text(b.reason))stop(422,'Укажите причину или результат.');
 if(b.action==='deliveryPoint'){
   if(s?.issue!=='delivery_point'||s.revision!==o.edit_revision)stop(409,'Проверьте текущее состояние заказа перед повторной отправкой.');
   return require('./opsPoint').choose(db,o,u,b,log);
 }
 if(!s?.posted||s.issue||s.revision!==o.edit_revision)stop(409,'Сначала нужна сверка текущего заказа с 1С.');
 if(b.action==='fail'){
   const place=text(b.location);
   if(!s.shipped||d.method!=='delivery'||!place||!['buyer','company','unknown'].includes(b.fault))stop(422,'Уточните выезд, местонахождение и причину.');
   if(await one(db,'SELECT FROM ops_cases WHERE order_id=$1 AND revision=$2',[o.id,o.edit_revision]))return;
   const taskId=open?.task_id||await task(db,o,'Связаться с клиентом по невручению',u.id);
   await db.query('INSERT INTO ops_cases(order_id,revision,task_id,fault,place) VALUES($1,$2,$3,$4,$5)',[o.id,o.edit_revision,taskId,b.fault,place]);
   await db.query("UPDATE orders SET delivery_status='failed' WHERE id=$1",[o.id]);
   await event(db,o.id,'delivery_failed',o.edit_revision);
   await log(db,o,u,b,{label:'Не вручили',place,fault:b.fault});
   return;
 }
 if(b.agreed!=='1')stop(422,'Сначала согласуйте с покупателем.');
 if(b.action==='payment')return require('./opsPayment').change(db,o,s,u,b,revise);
 if(b.action==='close'&&open){
   await db.query('UPDATE ops_cases SET closed_at=now(),closed_by=$2 WHERE order_id=$1 AND closed_at IS NULL',[o.id,u.id]);
   await db.query('UPDATE crm_tasks SET done_at=now(),done_by=$2 WHERE id=$1',[open.task_id,u.id]);
   await db.query('UPDATE orders SET delivery_status=NULL WHERE id=$1',[o.id]);
   return log(db,o,u,b,{label:'Проблема закрыта'});
 }
 if(b.action==='goods'||b.action==='dispatched'){
   if(!s.shipped)stop(409,'Проверьте отгрузку.');
   return goods(db,o,u,b);
 }
 if(s.shipped&&d.method==='pickup')stop(409,'Заказ уже выдан.');
 const date=validDay(b.date)&&b.date>=moscowDay()?b.date:null;
 if(b.action==='ride'){
   const charge=currency(b.fee);
   if(!open||!s.shipped||open.fault==='unknown'||!date||charge===null||open.fault==='company'&&charge)
     stop(422,'Согласуйте дату и стоимость. При ошибке компании поездка бесплатна.');
   Object.assign(d,{date,interval:null,feeCents:d.feeCents+charge,redeliveryCents:charge,allowBeforePayment:b.allow==='1'});
 }else if(b.action==='pickup'){
   const point=await require('./pointHold').locked(db,text(b.point));
   const departed=await hasDeparted(db,o.id,s);
   const change=switchPoint({},{departed,shipmentStore:d.warehouse,pickupStore:point?.effective_warehouse,fee:currency(b.fee)});
   if(b.date&&!date)stop(422,'Проверьте желаемую дату самовывоза.');
   if(!point||!change.allowed||change.deliveryFee===null||change.deliveryFee>d.feeCents||d.method!=='delivery')
     stop(422,'Проверьте пункт выдачи на складе отправки и плату.');
   for(const k of ['street','flat','entrance','floor','intercom','zoneId','redeliveryCents','allowBeforePayment'])delete d[k];
   const receiver=b.recipient==='previous'&&d.recipientOther?
     {recipient:'other',name:d.recipientName,phone:d.recipientPhone}:b;
   Object.assign(d,chooseReceiver(ctx,receiver),{pickupTripCents:departed?change.deliveryFee:null,method:'pickup',point:point.point,pointGeneration:point.generation,city:point.city,address:point.city+', '+point.address,
     date:null,interval:null,desiredDate:date,feeCents:change.deliveryFee,route:null,comment:'',wish:''});
 }else if(b.action==='receiver'){
   Object.assign(d,chooseReceiver(ctx,b));
 }
 else if(b.action==='reschedule'&&d.method==='pickup'&&date){
   if(!await require('./pointHold').reopen(db,d))stop(409,'Проверьте доступность пункта на складе заказа.');
   d.date=date;
 }
 else stop(422,'Проверьте выбор и дату.');
 return revise(db,o,u,b,d);
}
module.exports={pickupClock,incident,archiveOrder,secondRide,redeliveryGate,switchPoint,receiver,issue,solution,remind,action,saveContacts,log};
async function panel(db,req,o,{staff,settlement}){
 const id=o.id,d=o.details;
 const open=await one(db,'SELECT * FROM ops_cases WHERE order_id=$1 AND closed_at IS NULL ORDER BY revision DESC LIMIT 1',[id]);
 if(open&&o.delivery_status==='failed')o.v2Stage='Не удалось вручить заказ';
 if(!staff){
   const contact=await contacts.panel(db,o.user_id,id);
   if(contact)o.hasContact=true;
   return contact;
 }
 if(o.status!=='confirmed')return '';
 const s=settlement?.state||await state(db,id);
 if(s?.issue==='delivery_point'&&s.revision===o.edit_revision)return require('./opsPoint').panel(db,o,req.user);
 if(!s?.posted||s.issue||s.revision!==o.edit_revision)return html`<p>Изменение получения будет доступно после сверки с 1С.</p>`;
 const form=(act,label,fields)=>html`<details><summary>${label}</summary><form method="post" class="form" action="/manager/v2-orders/${id}/ops">
   <input type="hidden" name="revision" value="${o.edit_revision}">${fields}
   <label>Причина или результат<textarea name="reason" maxlength="500" required></textarea></label>
   ${act!=='fail'&&html`<label><input type="checkbox" name="agreed" value="1" required> Согласовано с покупателем</label>`}
   <button class="btn" name="action" value="${act}">${label}</button></form></details>`;
 const date=html`<label>Новая дата<input type="date" name="date"></label>`;
 const recipient=keep=>html`<label>Получатель<select name="recipient" required><option value="">Уточнить у покупателя</option>
    <option value="me">Покупатель</option>${keep&&d.recipientOther&&html`<option value="previous">Прежний получатель · ${d.recipientName}</option>`}<option value="other">Другой человек</option></select></label>
    <label>Имя получателя<input name="name"></label><label>Телефон получателя<input name="phone"></label>`;
 const points=(await db.query('SELECT * FROM ship_effective_points WHERE effective_warehouse=$1 AND enabled ORDER BY point',[d.warehouse||null])).rows;
 const replacements=(await db.query('SELECT * FROM ops_goods WHERE order_id=$1',[id])).rows;
 const line=html`<label>Позиция<select name="line">${o.items.map(i=>html`<option value="${i.lineId}">${i.sku} · ${i.name} ${i.pack} · ${i.qty} шт. · ${rub(i.cash/100)}</option>`)}</select></label>
   <label>Количество<input type="number" min="1" name="qty" required></label>`;
 return html`<section class="panel"><h2>Получение и помощь</h2>
  ${await require('./opsPayment').panel(db,o,s,req.user,form,settlement?.proof)}
  ${open&&html`<p>Невручение · ${open.place}</p>${form('close','Закрыть проблему')}`}
  ${d.method==='delivery'&&s.shipped&&form('fail','Не вручили',html`<label>Где товар<input name="location" required></label>
    <label>Причина на стороне<select name="fault"><option value="unknown">Уточняется</option><option value="buyer">Покупателя</option><option value="company">Компании</option></select></label>`)}
  ${open&&s.shipped&&d.method==='delivery'&&form('ride','Повторная доставка',html`${date}
    <label>За новый выезд, ₽<input name="fee" inputmode="decimal" required></label>
    <label><input type="checkbox" name="allow" value="1"> Разрешаю выезд до доплаты</label>`)}
  ${d.method==='delivery'&&(points.length?form('pickup','Заменить доставку на самовывоз',html`
    <label>Пункт<select name="point">${points.map(p=>html`<option value="${p.point}">${p.address} · ${p.hours}</option>`)}</select></label>
    ${date}${recipient(true)}${await hasDeparted(db,id,s)?html`<label>Оставить за прежний выезд, ₽<input name="fee" required></label>`:'Плата за доставку будет снята.'}`):
    html`<p>На складе отправки нет доступного пункта выдачи.</p>`)}
  ${d.method==='pickup'&&!s.shipped&&form('reschedule','Перенести дату самовывоза',date)}
  ${(!s.shipped||d.method==='delivery')&&form('receiver','Сменить получателя',recipient(false))}
  ${s.shipped&&form('goods','Проблема с товаром',html`${line}<p>Сверьте артикул, количество, сборку и отгрузку. При пересорте согласуйте разницу в цене. Фото повреждения попросите по возможности. При сомнениях в безопасности порекомендуйте не использовать корм.</p>
    <label>Что случилось<select name="type">
    <option value="shortage">Недостача</option><option value="mix">Пересорт</option><option value="damage">Повреждение</option></select></label>
    <label>Решение<select name="choice"><option value="redeliver">Довоз за счёт компании</option>
    <option value="replace">Замена</option><option value="refund">Возврат вне сайта</option></select></label>
    <label>Артикул замены<input name="replacement"></label><label>Цена партии замены, ₽<input name="price" inputmode="decimal"></label>
    <label><input type="checkbox" name="priceAccepted" value="1"> Замена и цена согласованы</label>`)}
  ${replacements.map(r=>html`<p>${r.line_id} · ${r.qty} шт. · ${r.dispatched?'Довоз передан':r.details.label}
     ${r.details.difference!=null&&' · Разница '+rub(r.details.difference/100)}</p>`)}
  ${replacements.some(r=>!r.dispatched&&r.choice!=='refund')&&form('dispatched','Отметить передачу довоза',line)}
 </section>`;
}
module.exports.panel=panel;
