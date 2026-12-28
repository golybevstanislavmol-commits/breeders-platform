'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');
const {event}=require('../src/services/v2/ut');
const path='/app/orders/notifications';
const tick=async(db,at=new Date())=>{
 await db.query('BEGIN');
 try{await msg.processQueue(db,{at});await db.query('COMMIT');}
 catch(e){await db.query('ROLLBACK');throw e;}
};

test('MSG-01 AC-47-01 AC-18-07 · подключение тестовой почты из кабинета без доступа к базе',async t=>{
 const {db,one,a,b,m,l}=await fixture(t);
 const send=async email=>{
   await a.visit(path,{action:'email',email});
   await tick(db);
   return one("SELECT id,body FROM msg_outbox WHERE user_id=$1 AND kind='verify' ORDER BY id DESC",a.id);
 };
 await m.visit(path,null,403);
 await l.visit(path,null,403);
 await a.visit(path,{action:'email',email:'live@example.org'},422);
 const first=await send('first@example.invalid');
 const confirm={action:'openDemo',envelope:first.id};
 const body=await a.visit(path);
 assert.match(body,/Подтвердить тестовую почту/);
 assert.doesNotMatch(body,/token=|name="token"|https?:\/\/www\.ligalap/);
 assert.doesNotMatch(await b.visit(path+'?user_id='+a.id),/first@example|Подтвердить тестовую/);
 await b.visit(path,confirm,403);
 await a.visit(path,{action:'email',email:'next@example.invalid'});
 await a.visit(path,confirm,403);
 const newer=await one("SELECT id FROM msg_outbox WHERE user_id=$1 AND kind='verify' ORDER BY id DESC",a.id);
 const accept={...confirm,envelope:newer.id};
 await a.visit(path,accept,403);
 await tick(db);
 await a.visit(path,accept);
 await a.visit(path,accept,403);
 assert.match(await a.visit(path),/Почта подтверждена/);
 await a.visit(path,{action:'removeEmail'});
 assert.equal((await one('SELECT email FROM msg_contacts WHERE user_id=$1',a.id)).email,null);
 const expired=await send('expired@example.invalid');
 await one("UPDATE msg_contacts SET expires_at=now()-interval '1 second' WHERE user_id=$1",a.id);
 await a.visit(path,{...confirm,envelope:expired.id},403);
 assert.doesNotMatch(await a.visit(path),/Подтвердить тестовую почту/);
 await a.visit(path,{action:'sandbox'});
 await a.visit(path,{action:'disconnectTg'});
 assert.equal((await one('SELECT sandbox_tg FROM msg_contacts WHERE user_id=$1',a.id)).sandbox_tg,false);
});

test('MSG-02 MSG-03 AC-47-02 AC-11-02 · история своя, без контактов получателя и активных ссылок на рабочий сайт',async t=>{
 const {db,a,b,m,one,create}=await fixture(t);
 await a.visit(path,{action:'sandbox'});
 const order=await create();
 await event(db,order,'accepted','one',{total:85000});
 await tick(db);
 const page=await a.visit(path);
 assert.match(page,/История уведомлений/);
 assert.ok(page.includes('href="/app/orders/'+order+'"'));
 assert.doesNotMatch(page,/https:\/\/www\.ligalap|Внутреннее сообщение|7900006604/);
 assert.doesNotMatch(await b.visit(path+'?order='+order),new RegExp('href="/app/orders/'+order+'"'));
 await m.visit(path,{action:'sandbox'},403);
 await one(`INSERT INTO msg_outbox(user_id,order_id,kind,event_key,channel,body,status) VALUES
  ($1,$2,'accepted','one-manual','telegram','<img src=abc>','failed'),
  ($1,$2,'received','two-manual','telegram','Внутри чужого заказа','sent'),
  ($3,$2,'payment_ready','three-manual','telegram','https://www.ligalap.ru/p/78','sent')`,b.id,order,a.id);
 assert.doesNotMatch(await b.visit(path),/Внутри чужого|<img src=abc>/);
 assert.doesNotMatch(await a.visit(path),/www\.ligalap\.ru/);
 await one("UPDATE msg_outbox SET status='review',body='<img src=abc>' WHERE order_id=$1 AND user_id=$2",order,a.id);
 const uncertain=await a.visit(path);
 assert.match(uncertain,/Доставка не подтверждена/);
 assert.doesNotMatch(uncertain,/<img src=abc>/);
 await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,'breeder','approved','application')",a.id);
 await a.visit('/app/membership',{kind:'breeder',epoch:1},302);
 assert.doesNotMatch(await a.visit(path),new RegExp('href="/app/orders/'+order+'"'));
});

test('MSG-01 REP-05 AC-47-05 AC-62-02 · остановить предложения и повторы, оставить заказ и уход',async t=>{
 const {db,a,one,create,m}=await fixture(t);
 const order=await create();
 await a.visit(path,{action:'sandbox'});
 const prefs=async()=>({action:'preferences',telegram:1,repeat_tg:1,marketing_tg:1,care_tg:1,
   noticeVersion:(await a.visit(path)).match(/name="noticeVersion" value="([^"]+)"/)[1]});
 await a.visit(path,await prefs());
 const {id:pid}=await one("INSERT INTO products(brand,name,sku,pack,price) VALUES ('Клуб','Корм','food-1','1 кг',990) RETURNING id");
 await one(`INSERT INTO rep_reminders(user_id,kind,pid,day,channels)
   VALUES($1,'owner',$2,current_date+10,'{telegram}')`,a.id,pid);
 await one(`INSERT INTO crm_tasks(subject,title,due_at,creator,repeat_product,repeat_kind)
   VALUES($1,'Корм',now(),$2,$3,'owner'),($1,'Позвонить о доставке',now(),$2,NULL,NULL)`,'u'+a.id,m.id,pid);
 for(const kind of ['care','repeat','marketing','accepted']){
   await msg.enqueue(db,{uid:a.id,channel:'telegram',kind,key:'check_'+kind,destination:'test-'+a.id,
     body:'Будущее уведомление',at:new Date(Date.now()+86400000)});
 }
 await a.visit(path,{action:'stopContact'});
 const contacts=await one('SELECT * FROM crm_clients WHERE uid=$1',a.id);
 assert.equal(contacts.stopped,true);
 assert.equal(contacts.manager,m.id);
 const task=await one('SELECT done_by,done_at FROM crm_tasks WHERE repeat_product=$1',pid);
 assert.ok(task.done_at);
 assert.equal(task.done_by,null);
 assert.equal((await one("SELECT day FROM rep_reminders WHERE user_id=$1",a.id)).day,null);
 assert.equal((await one("SELECT count(*)::int n FROM crm_tasks WHERE done_at IS NULL")).n,1);
 await a.visit(path,await prefs());
 const c=await msg.channels(db,a.id);
 assert.deepEqual(msg.destinations(c,'repeat'),{});
 assert.deepEqual(msg.destinations(c,'marketing'),{});
 assert.ok(msg.destinations(c,'care').telegram);
 assert.ok(msg.destinations(c,'accepted').telegram);
 const pending=async()=> (await db.query("SELECT kind FROM msg_outbox WHERE status='queued' AND event_key LIKE 'check_%' ORDER BY kind")).rows.map(r=>r.kind);
 assert.deepEqual(await pending(),['accepted','care']);
 await a.visit(path,{action:'allowContact'});
 assert.equal((await one('SELECT stopped FROM crm_clients WHERE uid=$1',a.id)).stopped,false);
 assert.deepEqual(await pending(),['accepted','care']);
 assert.deepEqual(msg.destinations(await msg.channels(db,a.id),'repeat'),{});
 await one("INSERT INTO analytics_actions(subject,manager,result,note) VALUES($1,$2,'stop','Отказ')",'u'+a.id,m.id);
 await a.visit(path,{action:'stopContact'});
 await a.visit(path,{action:'allowContact'});
 assert.equal((await one('SELECT stopped FROM crm_clients WHERE uid=$1',a.id)).stopped,true);
 assert.match(await a.visit(path),/Не связываться/);
 assert.equal((await one('SELECT id FROM orders WHERE id=$1',order)).id,order);
});


test('MSG-01 AC-47-05 · старая вкладка не меняет подписки после смены профиля или правки настроек',async t=>{
 const {a,one}=await fixture(t);
 await a.visit(path,{action:'sandbox'});
 const current=async()=>({action:'preferences',noticeVersion:(await a.visit(path)).match(/name="noticeVersion" value="([^"]+)"/)?.[1]});
 const initial=await current();
 assert.ok(initial.noticeVersion);
 await a.visit(path,{...initial,care_tg:1});
 await a.visit(path,initial,409);
 await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,'breeder','approved','application')",a.id);
 await a.visit('/app/membership',{kind:'breeder',epoch:1},302);
 const breeder=await current();
 await a.visit('/app/membership',{kind:'owner',epoch:2},302);
 await a.visit(path,breeder,409);
 await a.visit(path,{action:'preferences'},409);
 assert.equal((await one('SELECT care_tg FROM msg_contacts WHERE user_id=$1',a.id)).care_tg,true);
});
