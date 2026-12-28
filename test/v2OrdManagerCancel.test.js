'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');
const desk=id=>'/manager/v2-orders/'+id;
const cancel=id=>desk(id)+'/cancel';
const crm=id=>'/manager/crm/orders/'+id;
const card=id=>'/app/orders/'+id;
const hidden=page=>Object.fromEntries([...page.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"/g)].map(m=>m.slice(1)));
const reason='Повторно не отвечает, внутренняя пометка 157';
const approve={action:'approve',revision:1,agreed:1};

test('AC-08-06 · менеджер отменяет взятый заказ до согласования',async t=>{
 const {a,b,m,n,l,db,one}=await fixture(t);
 const {id:pid}=await one("INSERT INTO products(brand,name,pack,price,sku) VALUES('Тест','Корм','1 кг',1000,'C-ORD') RETURNING id");
 await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,1000)',pid);
 await one(`INSERT INTO msg_contacts(user_id,email,email_verified_at,sandbox_tg)
   VALUES($1,'test@example.invalid',now(),true),($2,'other@example.invalid',now(),true)`,a.id,b.id);
 const attempt={action:'contact',channel:'phone',failed:1,note:'Первая попытка',result:'Не отвечает',due:'2098-01-01T12:00'};
 const contact=async(id,actor=m)=>actor.visit(crm(id),{...hidden(await actor.visit(crm(id))),...attempt},302);
 const start=async(id,actor=m)=>actor.visit(crm(id),{...hidden(await actor.visit(crm(id))),action:'start'},302);
 const claim=(id,actor=m)=>actor.visit(crm(id),{action:'claim'},302);
 const absent=flag=>l.visit('/manager/crm/absence',{employee:m.id,until:flag?'2099-01-01T12:00':'',reason:'Отпуск'},302);
 const form=async(id,actor=m)=>{
   const html=await actor.visit(desk(id));
   const find=[...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].find(([f])=>f.includes('action="'+cancel(id)+'"'));
   assert.ok(find,'У исполнителя есть отдельное подтверждение отмены');
   assert.match(find[0],/name="reason"[^>]*required/);
   assert.match(find[0],/name="action" value="cancel"/);
   const fields=hidden(find[0]);
   assert.ok(fields.workVersion);
   assert.equal(fields.revision,'1');
   return {...fields,action:'cancel',reason};
 };
 async function draft(user=a){
   await one("INSERT INTO iam_cart_items(user_id,kind,product_id,qty) VALUES($1,'owner',$2,1)",user.id,pid);
   const checkout='/app/checkout';
   const body={method:'pickup',point:'TEST-MSK',payment:'online',redeem:50,
     recipient:'other',recipientName:'Получатель',recipientPhone:user===a?b.phone:a.phone};
   const preview=await user.visit(checkout,{...hidden(await user.visit(checkout)),...body,action:'recalc'},200);
   await user.visit(checkout,{...hidden(preview),...body,action:'submit'});
   const order=await one('SELECT id,points_used FROM orders WHERE user_id=$1 ORDER BY id DESC LIMIT 1',user.id);
   assert.equal(order.points_used,50);
   return order.id;
 }
 async function verify(id,status,actor){
   const cancelled=status==='cancelled',confirmed=status==='confirmed';
   assert.equal((await one('SELECT status FROM orders WHERE id=$1',id)).status,status);
   for(const table of ['ut_queue','ord_approval'])assert.equal(!!await one('SELECT FROM '+table+' WHERE order_id=$1',id),confirmed,table);
   assert.equal(!!await one('SELECT FROM led_cancellations WHERE order_id=$1',id),cancelled);
   assert.equal((await one("SELECT coalesce(sum(amount),0)::int n FROM level_lots WHERE source LIKE $1",'restore:'+id+':cancel:%')).n,cancelled?50:0);
   const log=await one("SELECT actor,snapshot FROM ord_events WHERE order_id=$1 AND event='cancelled'",id);
   assert.equal(!!log,cancelled);
   if(cancelled){assert.equal(log.actor,actor.id);assert.equal(log.snapshot.returned,50);}
   assert.equal((await one("SELECT count(*)::int n FROM v2_events WHERE order_id=$1 AND kind='cancelled'",id)).n,Number(cancelled));
   const {rows}=await db.query("SELECT * FROM crm_events WHERE order_id=$1 AND action='cancelled'",[id]);
   assert.equal(rows.length,Number(cancelled));
   if(cancelled){
     assert.equal(rows[0].actor,actor.id);
     assert.equal(rows[0].reason,reason);
     assert.equal(rows[0].category,'orders');
   }
 }
 await t.test('Неудачный звонок оставляет заказ открытым. Исполнитель вводит причину после проверки версии',async()=>{
   const id=await draft();
   await claim(id);
   await contact(id);
   assert.ok(await one('SELECT FROM crm_open_tasks WHERE order_id=$1',id));
   await verify(id,'new');
   const data=await form(id);
   await a.visit(cancel(id),data,403);
   await n.visit(cancel(id),data,403);
   await m.visit(cancel(id),{...data,revision:2},409);
   await m.visit(cancel(id),{...data,reason:'   '},422);
   await m.visit(cancel(id),{...data,reason:'я'.repeat(501)},422);
   await m.visit(cancel(id),{...data,action:'approve'},422);
   await contact(id);
   await m.visit(cancel(id),data,409);
   await verify(id,'new');
   const actual=await form(id);
   await m.visit(cancel(id),actual);
   await m.visit(cancel(id),actual,404);
   await a.visit(card(id)+'/cancel',{action:'cancel'});
   await verify(id,'cancelled',m);
   const owner=await a.visit(card(id));
   assert.match(owner,/Заказ отменён/);
   assert.match(owner,/Возвращено баллов · 50/);
   assert.ok(!owner.includes(reason));
   assert.ok((await m.visit('/manager/crm/clients/u'+a.id+'?filter=orders')).includes(reason));
   const event=await one("SELECT info FROM v2_events WHERE order_id=$1 AND kind='cancelled'",id);
   assert.deepEqual(event.info,{});
   await db.query('BEGIN');
   try{await msg.processQueue(db);await msg.processQueue(db);await db.query('COMMIT');}
   catch(e){await db.query('ROLLBACK');throw e;}
   const {rows}=await db.query("SELECT * FROM msg_outbox WHERE order_id=$1 ORDER BY channel",[id]);
   assert.deepEqual(rows.map(r=>r.channel),['email','telegram']);
   assert.ok(rows.every(r=>r.status==='sent'&&r.recipient==='buyer'&&r.user_id===a.id&&r.body==='Заказ № '+id+' отменён.'));
   assert.ok(!JSON.stringify(rows).includes(reason));
 });
await t.test('Одного назначения недостаточно. Замещающий отменяет только взятый заказ в пределах отсутствия',async()=>{
   const id=await draft(),other=await draft();
   assert.ok(!(await m.visit(desk(id))).includes(cancel(id)));
   await m.visit(cancel(id),{action:'cancel',reason,revision:1},403);
   await start(id);
   const mine=await form(id);
   await absent(true);
   await m.visit(cancel(id),mine,403);
   await n.visit(cancel(id),mine,403);
   await claim(id,n);
   const temporary=await form(id,n);
   await n.visit(cancel(other),temporary,403);
   await absent(false);
   await n.visit(cancel(id),temporary,403);
   await verify(id,'new');
   await absent(true);
   await claim(id,n);
   await n.visit(cancel(id),temporary,409);
   await n.visit(cancel(id),await form(id,n));
   await verify(id,'cancelled',n);
   await verify(other,'new');
   await absent(false);
   await start(other);
   await m.visit(cancel(other),await form(other));
   await verify(other,'cancelled',m);
 });
 await t.test('При следах передачи или оплаты у нового заказа отмена отклоняется без движения баллов',async()=>{
   const id=await draft();
   await start(id);
   const data=await form(id);
   for(const [table,fields,extra] of [
     ['ut_queue','',''],['ut_state','',''],
     ['pay_attempts',',merchant_number,status,amount,until_at,created_at',",'T-1','pending',95000,now(),now()"]
   ]){
     await one(`INSERT INTO ${table}(order_id,revision${fields}) VALUES($1,1${extra})`,id);
     assert.ok(!(await m.visit(desk(id))).includes(cancel(id)));
     await m.visit(cancel(id),data,409);
     await one('DELETE FROM '+table+' WHERE order_id=$1',id);
     await verify(id,'new');
   }
   await m.visit(desk(id),approve);
   await m.visit(cancel(id),data,409);
   assert.ok(!(await m.visit(desk(id))).includes(cancel(id)));
   await verify(id,'confirmed');
 });
 await t.test('Два решения одновременно. Либо подтверждение и одна передача, либо отмена и один возврат',async()=>{
   const id=await draft(b);
   await claim(id);
   const data=await form(id);
   const [reject,accept]=await Promise.allSettled([m.visit(cancel(id),data),m.visit(desk(id),approve)]);
   assert.equal([reject,accept].filter(r=>r.status==='fulfilled').length,1);
   const cancelled=reject.status==='fulfilled';
   const failure=(cancelled?accept:reject).reason;
   assert.equal(failure.code,'ERR_ASSERTION');
   assert.equal(failure.expected,303);
   assert.equal(failure.actual,cancelled?404:409);
   await verify(id,cancelled?'cancelled':'confirmed',m);
 });
});
