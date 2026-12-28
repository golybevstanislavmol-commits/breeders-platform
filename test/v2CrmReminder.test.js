'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');

test('CRM-07 · имитатор Telegram сотрудника',async t=>{
 const {db,one,a,m,n,l,create}=await fixture(t);
 const root='/manager/crm',channel=root+'/telegram';
 const client=root+'/clients/u'+a.id;
 const job=id=>root+'/tasks/'+id;
 const post=(u,path,data,status=302)=>u.visit(path,data,status);
 async function edit(u,path,data){
   const version=(await u.visit(path)).match(/name="version" value="([^"]+)"/)?.[1];
   assert.ok(version);
   return post(u,path,{version,...data});
 }
 const preference=(u,minutes,status)=>post(u,root+'/preferences',{start:'today',minutes},status);
 const toggle=(u,action,status)=>post(u,channel,{action,manager:n.id},status);
 const date=(day,clock='15:00')=>'2099-03-'+day+'T'+clock;
 const due=(day,clock)=>new Date(date(day,clock)+':00+03:00');
 const schedule=async(day,contact=false)=>{
   const fields=contact?{action:'contact',channel:'phone',result:'Связаться завтра',failed:1,title:'Частная просьба'}:{action:'task'};
   await edit(m,client,{...fields,note:'Внутреннее '+a.phone,due:date(day)});
   return (await one('SELECT id FROM crm_tasks WHERE subject=$1 AND due_at=$2 ORDER BY id DESC LIMIT 1','u'+a.id,due(day))).id;
 };
 const tick=async(day,clock='14:45',outcome='sent')=>{
   const delivered=[];
   await db.query('BEGIN');
   try{
     await msg.processQueue(db,{at:due(day,clock),send:async envelope=>{
       if(envelope.kind!=='task')return 'sent';
       delivered.push(envelope);
       return outcome;
     }});
     await db.query('COMMIT');
   }catch(err){await db.query('ROLLBACK');throw err;}
   return delivered;
 };
 const last=id=>one("SELECT * FROM msg_outbox WHERE kind='task' AND attrs->>'task_id'=$1 ORDER BY id DESC LIMIT 1",String(id));
 const absent=until=>post(l,root+'/absence',{employee:m.id,until,reason:'Отпуск'});
 await create('delivery',{payment:'cash'});

 await t.test('AC-26-06 · настройка доступна сотруднику только для себя, без подмены настоящего чата',async()=>{
   await toggle(a,'sandbox',403);
   await preference(l,'1441',422);
   await preference(l,'0');
   assert.match(await l.visit(root),/Подключить тестовый Telegram/);
   await toggle(l,'sandbox');
   const contact=uid=>one('SELECT sandbox_tg,telegram FROM msg_contacts WHERE user_id=$1',uid);
   assert.equal((await contact(l.id)).sandbox_tg,true);
   assert.equal(await contact(n.id),undefined);
   assert.match(await l.visit(root),/Отключить Telegram/);
   await toggle(l,'stopContact',422);
   await one('UPDATE users SET tg_chat_id=$1 WHERE id=$2',912345,l.id);
   await toggle(l,'disconnectTg');
   assert.equal((await contact(l.id)).telegram,false);
   assert.equal(String((await one('SELECT tg_chat_id FROM users WHERE id=$1',l.id)).tg_chat_id),'912345');
   assert.match(await l.visit(root),/Подключить тестовый Telegram/);
 });

 await one('INSERT INTO msg_contacts(user_id,sandbox_tg) VALUES ($1,true),($2,true)',m.id,n.id);
 await preference(m,'15');
 await preference(n,'10');
 await t.test('AC-26-03 AC-26-04 AC-26-06 · время МСК и тип дела, без заметок и повторов',async()=>{
   const call=await schedule(10,true),jobId=await schedule(10);
   assert.match(await m.visit(root),/Напомним в Telegram[^<]*14:45 МСК/);
   assert.doesNotMatch(await l.visit(root),/Напомним в Telegram[^<]*14:45 МСК/);
   assert.deepEqual(await tick(10,'14:44'),[]);
   const received=await tick(10);
   assert.equal(received.length,2);
   const contact=received.find(r=>r.attrs.task_id===call);
   const task=received.find(r=>r.attrs.task_id===jobId);
   assert.match(contact.body,/контакт/i);
   assert.match(task.body,/задача/i);
   for(const r of received){
     assert.equal(r.user_id,m.id);
     assert.equal(r.recipient,'staff');
     assert.equal(r.channel,'telegram');
     assert.equal(r.destination,'test-'+m.id);
     assert.match(r.body,/15:00 МСК/);
     assert.doesNotMatch(r.body,/Внутреннее|Частная|79000|https/);
   }
   assert.match(await m.visit(root),/В тестовом Telegram/);
   assert.doesNotMatch(await n.visit(root),/В тестовом Telegram/);
   await edit(m,job(jobId),{action:'contact',note:'Очное обсуждение',result:'Задача ещё актуальна',channel:'personal'});
   assert.deepEqual(await tick(10),[]);
 });

 await t.test('AC-26-06 · смена опережения не повторяет уже отправленное напоминание',async()=>{
   await preference(m,'10');
   const alerts=await tick(10,'14:50');
   await preference(m,'15');
   assert.deepEqual(alerts,[]);
 });

 await t.test('AC-26-05 AC-26-06 · перенос и закрытие отзывают повтор после временного сбоя',async()=>{
   const id=await schedule(12);
   assert.equal((await tick(12,'14:45','temporary')).length,1);
   await edit(m,job(id),{action:'reschedule',due:date(13),reason:'Перенёс покупатель'});
   assert.equal((await last(id)).status,'cancelled');
   assert.deepEqual(await tick(12,'14:50'),[]);
   assert.equal((await last(id)).status,'cancelled');
   assert.equal((await tick(13,'14:45','temporary')).length,1);
   await edit(m,job(id),{action:'done',result:'Связались'});
   assert.equal((await last(id)).status,'cancelled');
   assert.deepEqual(await tick(13,'14:50'),[]);
   assert.equal((await last(id)).status,'cancelled');
 });

 await t.test('AC-26-06 AC-46-04 · получатель и минуты временного исполнителя, затем возврат постоянному',async()=>{
   const id=await schedule(15,true);
   await absent(date(25));
   await n.visit(job(id),null,403);
   assert.deepEqual(await tick(15),[]);
   await post(n,job(id),{action:'claim'});
   assert.deepEqual(await tick(15,'14:49'),[]);
   const [substitute]=await tick(15,'14:50','temporary');
   assert.equal(substitute.user_id,n.id);
   await absent('');
   const recipients=await tick(15,'14:55');
   assert.deepEqual(recipients.map(r=>r.user_id),[m.id]);
   assert.equal((await one('SELECT status FROM msg_outbox WHERE id=$1',substitute.id)).status,'cancelled');
   await n.visit(job(id),null,403);
 });

 await t.test('AC-26-06 · нельзя подменить адресата или событие отложенного сообщения',async()=>{
   const id=await schedule(17);
   await tick(17,'14:45','temporary');
   const pending=await last(id);
   await one('UPDATE msg_outbox SET user_id=$1,destination=$2 WHERE id=$3',n.id,'test-'+n.id,pending.id);
   assert.deepEqual(await tick(17,'14:50'),[]);
   assert.equal((await last(id)).status,'cancelled');
 });

 await t.test('AC-26-06 · сбой канала виден только исполнителю, отправка не заявлена',async()=>{
   await schedule(18,true);
   await tick(18,'14:45','failed');
   assert.match(await m.visit(root),/Не удалось отправить напоминание/);
   assert.doesNotMatch(await l.visit(root),/Не удалось отправить напоминание/);
 });

 await t.test('AC-26-06 · отключение в личных настройках сразу отзывает повтор, задача остаётся',async()=>{
   const id=await schedule(19);
   await tick(19,'14:45','temporary');
   await preference(m,'');
   assert.equal((await last(id)).status,'cancelled');
   assert.equal((await one('SELECT done_at FROM crm_tasks WHERE id=$1',id)).done_at,null);
 });

 await t.test('AC-26-06 · отключение, напоминание точно в срок и отмена повтора при отключении канала',async()=>{
   await preference(m,'');
   const id=await schedule(20);
   assert.deepEqual(await tick(20),[]);
   await preference(m,'0');
   assert.deepEqual(await tick(20,'14:59'),[]);
   assert.equal((await tick(20,'15:00','temporary')).length,1);
   await toggle(m,'disconnectTg');
   assert.equal((await last(id)).status,'cancelled');
   assert.deepEqual(await tick(20,'15:05'),[]);
   assert.equal((await one('SELECT done_at FROM crm_tasks WHERE id=$1',id)).done_at,null);
 });

 await t.test('AC-26-06 · при постоянной передаче клиента уведомление получает новый ответственный',async()=>{
   await toggle(m,'sandbox');
   await preference(m,'15');
   const id=await schedule(22,true);
   await tick(22,'14:45','temporary');
   await edit(m,client,{action:'transfer',target:n.id,reason:'Передача клиента'});
   const [notice]=await tick(22,'14:50');
   assert.equal(notice.user_id,n.id);
   assert.equal(notice.attrs.task_id,id);
   assert.equal((await one("SELECT count(*)::int n FROM msg_outbox WHERE kind='task' AND user_id=$1 AND status='sent' AND attrs->>'task_id'=$2",m.id,String(id))).n,0);
 });
});
