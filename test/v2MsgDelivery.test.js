'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');
const ut=require('../src/services/v2/ut');
const pay=require('../src/services/v2/pay');

test('MSG · проверка содержимого перед отправкой в имитатор',async t=>{
 const {a,b,db,one,create}=await fixture(t);
 const start=new Date('2027-01-21T10:00:00Z'),retry=new Date(+start+310000);
 const tick=async(at=start,send)=>{
   await db.query('BEGIN');
   try{await msg.processQueue(db,{at,send});await db.query('COMMIT');}
   catch(e){await db.query('ROLLBACK');throw e;}
 };
 const sent=async(id,kind)=>(await db.query("SELECT * FROM msg_outbox WHERE order_id=$1 AND kind=$2 AND status='sent' ORDER BY channel",[id,kind])).rows;
 const stage=async(id,kind='ready')=>{
   await one('UPDATE ut_state SET ready=$2,shipped=$3 WHERE order_id=$1',id,kind==='ready',kind==='shipped');
   await ut.event(db,id,kind,1);
 };
 await one("INSERT INTO msg_contacts(user_id,email,email_verified_at,sandbox_tg,repeat_email,care_email) VALUES($1,'a@demo.invalid',now(),true,true,true)",a.id);
 const delayEmail=async r=>r.channel==='email'?'temporary':'sent';

 await t.test('MSG-03 AC-10-01 AC-11-02 · одно подтверждение, подробное письмо и короткий Telegram',async()=>{
   const id=await create('delivery',{date:'2027-03-12',interval:'12–16',comment:'Внутренние данные'});
   await ut.event(db,id,'accepted','ref'+id);
   await ut.event(db,id,'accepted','second');
   await tick();
   const rows=await sent(id,'accepted');
   assert.equal(rows.length,2);
   const [email,tg]=rows;
   for(const text of ['Банка','300 г','6 × 150 ₽','900 ₽','Скидка 50 ₽','Списано баллов 50','Доставка 50 ₽','Итого 850 ₽','12 марта','12–16','Ссылка']){
     assert.ok(email.body.includes(text),text);
   }
   assert.match(tg.body,/12 марта/);
   assert.doesNotMatch(tg.body,/Банка|Списано|300 г/);
   assert.doesNotMatch(email.body+tg.body,/Внутренн|ref\d|Друг/);
 });

 await t.test('MSG-05 MSG-06 AC-11-07 AC-10-06 · повторное письмо о выдаче после оплаты уже без платёжной ссылки',async()=>{
   const id=await create('pickup');
   await pay.sync(db,id,{at:start});
   await stage(id);
   await tick(start,delayEmail);
   const before=(await sent(id,'ready')).find(r=>r.channel==='telegram');
   assert.ok(before.body.includes('/p/'+id));
   await one("UPDATE pay_sandbox SET status='paid' WHERE attempt_id IN(SELECT id FROM pay_attempts WHERE order_id=$1)",id);
   await pay.sync(db,id,{at:retry});await tick(retry);
   const email=(await sent(id,'ready')).find(r=>r.channel==='email');
   assert.match(email.body,/Оплачено/);
   assert.doesNotMatch(email.body,/К оплате|https|на месте/);
   assert.equal((await sent(id,'payment_ready')).filter(r=>r.channel==='email').length,0);
 });

 await t.test('MSG-05 AC-10-04 · повтор уведомления о зачислении запрещён при сомнительном результате',async()=>{
   const id=await create();
   await pay.sync(db,id,{at:start});
   const update=status=>one('UPDATE pay_sandbox SET status=$2 WHERE attempt_id IN(SELECT id FROM pay_attempts WHERE order_id=$1)',id,status);
   await update('paid');
   await pay.sync(db,id,{at:start});
   await tick(start,delayEmail);
   assert.equal((await sent(id,'received')).length,1);
   await update('unknown');
   await tick(retry);
   assert.equal((await sent(id,'received')).length,1);
 });

 await t.test('MSG-04 AC-11-04 AC-47-04 · невручение обоим один раз, подробности и деньги скрыты',async()=>{
   const id=await create();
   await stage(id,'shipped');
   await one("UPDATE orders SET delivery_status='failed' WHERE id=$1",id);
   await ut.event(db,id,'delivery_failed',1,{fault:'buyer',place:'Внутренние данные'});
   await tick();await tick();
   const list=await sent(id,'delivery_failed');
   assert.deepEqual(list.map(r=>r.channel),['email','sms','telegram']);
   const sms=list[1];
   assert.equal(sms.destination,b.phone);
   assert.ok(sms.body.length<=70);
   assert.doesNotMatch(sms.body,/₽|https|Внутрен|Банка|плат|buyer/i);
   assert.match(sms.body,/не удалось/i);
   assert.equal((await sent(id,'shipped')).length,0);
 });

 await t.test('MSG-04 AC-11-05 AC-47-04 · чужой номер нормализован, длинный адрес и служебный код не попадают в СМС',async()=>{
   const id=await create('pickup',{recipientPhone:'8 (900) 006-60-04',address:'Москва, очень длинный адрес '.repeat(4)});
   await stage(id);
   await tick();
   const sms=(await sent(id,'ready')).find(r=>r.channel==='sms');
   assert.equal(sms?.destination,b.phone);
   assert.match(sms.body,/Москва/);
   assert.ok(sms.body.length<=70);
   assert.doesNotMatch(sms.body,/TEST-MSK|₽|https|плат/i);
 });

 await t.test('MSG-03 AC-11-06 · повторный выезд после сверки, разница и актуальный остаток без служебного текста',async()=>{
   const id=await create('delivery',{date:'2027-03-12',redeliveryCents:5000});
   const items=[{id:1,lineId:'sku-1',qty:6,cash:80000,sku:'TEST'}];
   const before={items,total:80000,method:'delivery',date:'2027-03-10'};
   const after={items:[...items,{service:'secret',cash:5000}],total:85000,method:'delivery',date:'2027-03-12',revision:1};
   await one('UPDATE ut_state SET movements=$2,paid=80000 WHERE order_id=$1',id,JSON.stringify([{paid:80000}]));
   await pay.sync(db,id,{at:start});
   await ut.event(db,id,'changed',2,{before,after,actor:123456});
   await tick();
   const messages=(await sent(id,'changed')).filter(r=>r.recipient==='buyer');
   assert.equal(messages.length,2);
   assert.match(messages[0].body,/выезд.*50 ₽/i);
   assert.match(messages[0].body,/Доплатить 50 ₽/);
   assert.ok(messages[0].body.includes('/p/'+id));
   assert.doesNotMatch(messages[0].body,/secret|123456/);
 });

 await t.test('MSG-03 MSG-04 AC-11-06 · получатель видит новую дату доставки, без цены, адреса и деталей заказа',async()=>{
   const id=await create('delivery',{date:'2027-03-12',interval:'12–16',address:'Личный адрес'});
   const before={method:'delivery',date:'2027-03-11',revision:0,total:80000,items:[]};
   const after={method:'delivery',date:'2027-03-12',revision:1,total:85000,items:[]};
   await ut.event(db,id,'changed',2,{before,after});
   await tick();
   const other=(await sent(id,'changed')).filter(r=>r.recipient==='other');
   assert.equal(other.length,1);
   assert.equal(other[0].channel,'sms');
   assert.match(other[0].body,/12 марта/);
   assert.ok(other[0].body.length<=70);
   assert.doesNotMatch(other[0].body,/₽|https|Банка|Личный адрес|плат|балл/i);
   const onlyCost=await create('delivery',{date:'2027-03-12'});
   await ut.event(db,onlyCost,'changed',2,{before:{...before,date:after.date},after});
   await tick();
   assert.equal((await sent(onlyCost,'changed')).filter(r=>r.recipient==='other').length,0);
 });

 await t.test('MSG-02 AC-47-04 · очередное СМС уходит только на проверенный номер другого получателя',async()=>{
   const id=await create('pickup');
   await stage(id);
   await tick(start,async r=>r.channel==='sms'?'temporary':'sent');
   await one("UPDATE msg_outbox SET destination=$1 WHERE order_id=$2 AND channel='sms'",a.phone,id);
   await tick(retry);
   assert.ok((await sent(id,'ready')).every(r=>r.recipient==='buyer'));
 });

 await t.test('MSG-03 AC-11-02 · в письме нет подставленных ссылок и разметки из данных заказа',async()=>{
   const id=await create('delivery',{payment:'cash',address:'Пункт 4\nhttps://mock.invalid/notify'});
   await one(`UPDATE orders SET items=jsonb_set(items,'{0,name}',to_jsonb('<b>Банка</b>'::text)) WHERE id=$1`,id);
   await ut.event(db,id,'accepted','ref'+id);
   await tick();
   const [email]=await sent(id,'accepted');
   assert.match(email.body,/Банка/);
   assert.doesNotMatch(email.body,/<b>|mock\.invalid/);
 });

 await t.test('MSG-02 AC-47-02 · исключение почтового канала не отменяет отправку Telegram и не даёт повторного письма',async()=>{
   const id=await create('delivery',{payment:'cash'});
   await ut.event(db,id,'accepted','ref');
   const outcomes=[];
   await tick(start,async r=>{
     if(r.order_id!==id)return 'sent';
     outcomes.push(r.channel);
     if(r.channel==='email')throw new Error('Ответ провайдера потерян');
     return 'sent';
   });
   await tick(retry,async r=>{if(r.order_id===id)outcomes.push(r.channel);return 'sent';});
   assert.deepEqual(outcomes.sort(),['email','telegram']);
   assert.equal((await one("SELECT status FROM msg_outbox WHERE order_id=$1 AND channel='email'",id)).status,'review');
 });

 await t.test('MSG-01 REP-04 AC-47-05 AC-62-02 · правка напоминания и отозванное членство прекращают доставку',async()=>{
   const {id:pid}=await one("INSERT INTO products(name,brand,sku,pack,price) VALUES('Тест','Клуб','ABC','1 кг',120) RETURNING id");
   const rep=await one("INSERT INTO rep_reminders(user_id,kind,pid,revision,day,channels) VALUES($1,'owner',$2,2,'2027-01-21','{email}') RETURNING id",a.id,pid);
   const {id:pet}=await one('INSERT INTO iam_pets(owner_id) VALUES($1) RETURNING id',a.id);
   const care=await one("INSERT INTO home_events(pet_id,title,day,lead_days,channels) VALUES($1,'Уход','2027-01-21',0,'{email}') RETURNING id",pet);
   const enqueue=(kind,key,attrs)=>msg.enqueue(db,{uid:a.id,kind,channel:'email',destination:'a@demo.invalid',key,attrs,at:start,body:'Проверка'});
   for(const n of [1,2])await enqueue('repeat','repeat:'+rep.id+':'+n,{reminder:rep.id,pid,reminderDay:'2027-01-21'});
   await enqueue('care','care:'+care.id+':1',{pet,event:care.id});
   await one("UPDATE home_events SET done=true WHERE id=$1",care.id);
   await tick();
   const status=async key=>(await one('SELECT status FROM msg_outbox WHERE event_key=$1',key)).status;
   assert.equal(await status('repeat:'+rep.id+':1'),'cancelled');
   assert.equal(await status('repeat:'+rep.id+':2'),'sent');
   assert.equal(await status('care:'+care.id+':1'),'cancelled');
   await one('UPDATE rep_reminders SET revision=3 WHERE id=$1',rep.id);
   await enqueue('repeat','repeat:'+rep.id+':3',{reminder:rep.id,pid,reminderDay:'2027-01-21'});
   await one("UPDATE iam_memberships SET status='denied' WHERE user_id=$1",a.id);
   await tick();
   assert.equal(await status('repeat:'+rep.id+':3'),'cancelled');
 });
});
