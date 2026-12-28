const test=require('node:test');
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');
const bcrypt=require('bcryptjs');
const {moscowDay}=require('../src/delivery/runs');
const rep=()=>require('../src/services/v2/rep');
for(const [id,name,data,key,value] of [
  ['01','profile',{kg90:30,returnsKg:3},'monthly',9],
  ['02','terms',{dueToExpire:100,regular:30},'expiring',100],
  ['03','repeat',{units:10,returned:1,existing:2,choice:'add'},'qty',11],
  ['03','repeat',{units:10,returned:1,existing:2,choice:'target'},'qty',9],
  ['04','forecast',{intervals:[28,28],consent:false,last:'2026-03-12'},'notify',false],
  ['04','forecast',{intervals:[28,28],last:'2026-03-12'},'day','2026-04-09'],
  ['05','supersede',{match:true,cancelledLater:true},'restartReminder',false],
  ['06','results',{owner:'Илья',actor:'Анна',paid:true,shipped:true},'salesOwner','Илья']
]) test('REP-'+id+' · '+name+' · '+key+' '+value,async()=>assert.equal((await rep()[name]({},data))[key],value));
async function setup(t){
  const {base,password,adminPhone,db,close}=await startLocal({iam:true,onBlocked(){assert.fail('external call')}});
  t.after(close);
  const one=async(query,args)=>(await db.query(query,args)).rows[0];
  const session=async(phone)=>{
    let cookie='';
    const visit=async(path,payload)=>{
      const r=await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},
        ...(payload&&{method:'POST',body:payload instanceof FormData?payload:new URLSearchParams(payload)})});
      cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie;
      return {status:r.status,location:r.headers.get('location'),body:await r.text()};
    };
    if(phone) assert.equal((await visit('/login',{phone,password})).status,302);
    return visit;
  };
  const hash=await bcrypt.hash(password,4);
  async function person(phone,kind){
    const user=await one(`INSERT INTO users(phone,password_hash,name,referral_code,city)
      VALUES($1,$2,'Анна Частная',$3,'Тула') RETURNING *`,[phone,hash,phone.slice(-3)]);
    await db.query("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,$2,'approved','application')",[user.id,kind]);
    await db.query("INSERT INTO iam_active(user_id,kind) VALUES($1,$2)",[user.id,kind]);
    return {user,iam:{kind,status:'approved',user_id:user.id},visit:await session(phone)};
  }
  const breeder=await person('+79000004123','breeder'),owner=await person('+79000004124','owner'),other=await person('+79000004125','owner');
  const manager=await one("INSERT INTO users(name,phone,password_hash,referral_code,role) VALUES('Андрей','+79000004126',$1,'m126','manager') RETURNING *",[hash]);
  await db.query('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)',[manager.id,manager.phone]);
  return {db,one,owner,other,breeder,manager,session,admin:await session(adminPhone)};
}
const hidden=body=>Object.fromEntries([...body.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(x=>[x[1],x[2]]));
test('REP-01..06 · карточка, повтор, контакт и работа отдела',async t=>{
 const {db,one,owner,other,admin,breeder,session,manager}=await setup(t);
 const uid=owner.user.id,visit=owner.visit,subject='u'+uid;
 const adminId=(await one('SELECT id FROM users WHERE is_admin ORDER BY id LIMIT 1')).id;
 const [pid,gift,hiddenId,foreign]=(await db.query('SELECT id FROM products ORDER BY id LIMIT 4')).rows.map(x=>x.id);

 await db.query("UPDATE products SET weight=3,category='Сухой корм' WHERE id=$1",[pid]);
 await db.query("UPDATE products SET active=false,category='Лакомства' WHERE id=$1",[hiddenId]);
 const buy=async days=>{
   const id=(await one(`INSERT INTO orders(user_id,total,status,address,details,items,edit_revision,created_at)
     VALUES($1,100,'confirmed','Москва','{"kind":"owner","version":2}','[]',1,now()-$2::int*interval '1 day') RETURNING id`,[uid,days])).id;
   const ref='rep-'+id;
   const lines=[{id:pid,qty:days===1?10:1,gift:0,cash:9000},{id:gift,qty:1,gift:1,cash:0},{id:hiddenId,qty:1,gift:0,cash:1000}];
   await db.query(`INSERT INTO level_spending(order_id,user_id,kind,version_id,snapshot)
     SELECT $1,$2,'owner',id,$3 FROM level_versions WHERE kind='owner' LIMIT 1`,[id,uid,{lines}]);
   await db.query(`INSERT INTO level_purchases(ref,user_id,kind,revision,credited_at,archive,cash,returned)
     VALUES($1,$2,'owner',1,now()-$3::int*interval '1 day',false,10000,0)`,[ref,uid,days]);
   await db.query(`INSERT INTO led_credits(order_id,ref,credited_at,earned) VALUES($1,$2,now(),100)`,[id,ref]);
   return id;
 };
 await buy(57);await buy(29);const id=await buy(1);
 await db.query('INSERT INTO led_refunds(order_id,ref,lines,cash,restored,reversed) VALUES($1,$2,$3,900,0,9)',[id,'test',{[pid]:1}]);
 await db.query("UPDATE level_purchases SET returned=900 WHERE ref=$1",['rep-'+id]);
 const desk='/manager/repeat/'+subject;
 const path='/app/repeat?id='+id;
 await t.test('REP-01 AC-30-01 AC-30-02 AC-30-03 AC-30-04 AC-31-01 AC-31-02 AC-31-07 · частота, общая правка и границы доступа',async()=>{
   const pet=await one(`INSERT INTO iam_pets(owner_id,pet,species) VALUES($1,'Малыш','cat') RETURNING id`,[uid]);
   const otherPet=await one(`INSERT INTO iam_pets(owner_id,pet,species) VALUES($1,'Другой','cat') RETURNING id`,[other.user.id]);
   assert.equal((await other.visit(desk)).status,403);
   const outsider=await session(manager.phone);
   assert.equal((await outsider(desk)).status,403);
   await db.query("INSERT INTO analytics_actions(subject,actor,manager,owner_change,result,note) VALUES($1,$2,$3,true,'owner','Закреплён')",[subject,adminId,manager.id]);
   assert.equal((await outsider(desk)).status,200);
   const d=await admin(desk);
   assert.equal(d.status,200);
   assert.match(d.body,/Малыш/);
   assert.doesNotMatch(d.body,/Другой/);
   assert.match(d.body,/11 кг/);
   const fields={action:'pin',kind:'owner',pid,pet:pet.id,diet:'Без злаков',weight:'4.2'};
   assert.equal((await admin(desk,{...fields,pet:otherPet.id})).status,404);
   assert.equal((await admin(desk,fields)).status,303);
   assert.match((await visit('/app/home/pets')).body,/Без злаков/);
   assert.equal((await one("SELECT actor FROM crm_events WHERE subject=$1 AND action='pin'",[subject])).actor,adminId);
 });
 await t.test('REP-02 AC-32-01 AC-32-02 AC-32-03 AC-32-04 · текущая цена и лимит группы',async()=>{
   const page=await admin(desk);
   assert.match(page.body,/Серебро/);
   assert.match(page.body,/Доступно к списанию/);
 });
 await t.test('REP-03 AC-03-06 AC-07-36 AC-14-01 AC-14-02 AC-14-03 AC-14-04 AC-14-05 AC-30-05 AC-30-06 AC-30-07 AC-39-07 · нет задвоения и переноса подарков',async()=>{
   await db.query("INSERT INTO iam_cart_items(user_id,kind,product_id,qty) VALUES($1,'owner',$2,2),($1,'owner',$3,3)",[uid,pid,foreign]);
   assert.equal((await other.visit(path)).status,404);
   const r=await visit(path);
   assert.equal(r.status,200);
   assert.match(r.body,/Довести до 9/);assert.match(r.body,/Временно недоступен/);
   const fields={...hidden(r.body),action:'merge'};
   assert.equal((await visit(path,fields)).status,422);
   fields['choice_'+pid]='add';
   const saved=await visit(path,fields);
   assert.equal(saved.status,303);assert.equal(saved.location,'/app/cart');
   assert.equal((await visit(path,fields)).status,409);
   const rows=(await db.query("SELECT product_id,qty FROM iam_cart_items WHERE user_id=$1",[uid])).rows;
   assert.deepEqual(Object.fromEntries(rows.map(r=>[r.product_id,r.qty])),{[pid]:11,[hiddenId]:1,[foreign]:3});
   assert.equal((await one('SELECT count(*)::int n FROM orders WHERE user_id=$1',[uid])).n,3);
   const fields2=await rep().prefill(db,owner,{repeat:String(id)});
   assert.equal(fields2['qty_'+pid],'9');assert.ok(!fields2['qty_'+hiddenId]);
 });
 await t.test('REP-04 AC-14-06 AC-14-07 AC-28-01 AC-28-02 AC-28-03 AC-28-04 AC-28-05 AC-42-03 AC-55-01 AC-55-02 AC-55-03 · отдельно на каждом канале по согласию',async()=>{
   await db.query(`INSERT INTO msg_contacts(user_id,email,email_verified_at,repeat_email,sandbox_tg,repeat_tg)
    VALUES($1,'local@example.test',now(),true,true,true)`,[uid]);
   const r=await visit(path);assert.match(r.body,/28 дн/);
   const fields={...hidden(r.body),action:'remind',pid,day:moscowDay(3)};
   assert.equal((await visit(path,fields)).status,422);
   assert.equal((await visit(path,{...fields,email:'1',telegram:'1'})).status,303);
   assert.equal((await one("SELECT count(*)::int n FROM msg_outbox WHERE kind='repeat' AND status='queued'")).n,2);
   assert.equal((await visit(path,{...fields,email:'1',day:moscowDay(4)})).status,303);
   assert.equal((await one("SELECT count(*)::int n FROM msg_outbox WHERE kind='repeat' AND status='queued'")).n,1);
   const processQueue=require('../src/services/v2/msg').processQueue;
   const sent=[];
   await db.query("UPDATE v2_controls SET enabled=true WHERE name='notifications'");
   const send=async r=>{sent.push(r.channel);return 'sent';};
   for(let i=0;i<2;i++)await processQueue(db,{at:new Date(moscowDay(4)+'T11:00:00+03:00'),send});
   assert.deepEqual(sent,['email']);
   assert.equal((await visit(path,{...fields,telegram:'1',day:moscowDay(5)})).status,303);
   await processQueue(db,{at:new Date(moscowDay(6)+'T10:00:00+03:00'),send});
   assert.deepEqual(sent,['email']);
   assert.equal((await visit(path,{...fields,telegram:'1',day:moscowDay(7)})).status,303);
   const contact={action:'task',kind:'owner',pid,due:moscowDay(1)+'T12:00',allowed:'1'};
   assert.equal((await admin(desk,contact)).status,303);
   assert.equal((await admin(desk,contact)).status,303);
   assert.equal((await one('SELECT count(*)::int n FROM crm_tasks WHERE repeat_product=$1',[pid])).n,1);
 });
 await t.test('REP-05 AC-28-06 AC-55-04 AC-55-05 · только совпавшая фасовка закрывает связанное дело',async()=>{
   await db.query("INSERT INTO crm_tasks(subject,title,due_at,creator) VALUES($1,'Другой вопрос',now(),$2)",[subject,adminId]);
   await rep().matchOrder(db,{userId:uid,kind:'owner',items:[{id:gift,qty:1}],orderId:id});
   assert.equal((await one('SELECT count(*)::int n FROM crm_tasks WHERE done_at IS NULL AND subject=$1',[subject])).n,2);
   const newId=(await one("INSERT INTO orders(user_id,total,status,address,items) VALUES($1,100,'new','Москва','[]') RETURNING id",[uid])).id;
   await rep().matchOrder(db,{userId:uid,kind:'owner',items:[{id:pid,qty:1}],orderId:newId});
   await db.query("UPDATE orders SET status='cancelled' WHERE id=$1",[newId]);
   assert.equal((await one("SELECT count(*)::int n FROM crm_tasks WHERE done_at IS NULL AND subject=$1",[subject])).n,1);
   assert.equal((await one("SELECT count(*)::int n FROM msg_outbox WHERE kind='repeat' AND status='queued'")).n,0);
 });
 await t.test('REP-06 AC-28-07 AC-29-01 AC-29-03 AC-29-05 AC-29-06 AC-29-07 · подтверждение и повтор отдельно',async()=>{
   await db.query('UPDATE rep_matches SET manager=$1 WHERE order_id=$2',[adminId,id]);
   await db.query("INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot) VALUES($1,1,$2,'Анна',true,'{}')",[id,adminId]);
   const data=await rep().report(db);
   const staff=data.people.find(p=>p.id===adminId);
   assert.equal(staff.confirmed,1);assert.equal(staff.done,0);
   assert.equal(staff.revenue,9100);assert.equal(staff.repeats,1);
   assert.match((await admin('/manager/repeat')).body,/Повторные покупки/);
   await db.query("UPDATE level_purchases SET returned=cash WHERE ref=$1",['rep-'+id]);
   assert.equal((await rep().report(db)).people.find(p=>p.id===adminId).repeats,0);
 });
 await t.test('REP-01 AC-31-01 AC-31-02 · две карточки, архив и проверка адреса',async()=>{
   const uid=breeder.user.id;
   const row=await one("INSERT INTO kennel_sites(user_id,title,slug) VALUES($1,'Север','north-rep') RETURNING id",[uid]);
   await db.query("INSERT INTO kennel_sites(user_id,title,slug) VALUES($1,'Восток','east-rep')",[uid]);
   const ad=await one("INSERT INTO user_addresses(user_id,city,street) VALUES($1,'Тула','Тестовый проезд') RETURNING id",[uid]);
   const fields={kind:'breeder',action:'pin',kennel:row.id,pid,city:'Тула',breeds:'Пудели',adults:2,babies:4,address:ad.id};
   const url='/manager/repeat/u'+uid;
   assert.equal((await admin(url,fields)).status,303);
   assert.match((await breeder.visit('/app/home/kennels?id='+row.id)).body,/Пудели/);
   const archive={ref:'archived',archive:true,buyerVerified:true,fullyPaid:true,fullyShipped:true,revision:1,
     goods:15000,paid:15000,at:new Date(),kind:'breeder',userId:uid,lines:[{id:pid,qty:8,returned:1,gift:1}]};
   assert.equal(await rep().importArchive(db,{...archive,buyerVerified:false}),false);
   assert.equal(await rep().importArchive(db,archive),true);
   assert.equal(await rep().importArchive(db,archive),false);
   const page=await admin(url);
   assert.match(page.body,/6 кг в месяц/);
   assert.match(page.body,/Выберите питомник/);
   assert.match(page.body,/Пока мало покупок/);
   const token=(await rep().history(db,breeder)).last.token;
   await assert.rejects(rep().prefill(db,breeder,{repeat:token}),/Выберите питомник/);
   assert.equal((await rep().prefill(db,breeder,{repeat:token,kennelId:String(row.id)}))['qty_'+pid],'6');
   await db.query("UPDATE level_purchases SET revision=2 WHERE ref='archived'");
   assert.equal((await rep().history(db,breeder)).last,undefined);
 });
 await t.test('REP-04 AC-55-03 · нет контакта при запрете',async()=>{
   await db.query("INSERT INTO analytics_actions(subject,actor,manager,result,note) VALUES($1,$2,$3,'stop','Не связываться')",[subject,adminId,manager.id]);
   const fields={...hidden((await visit('/app/repeat')).body),pid,action:'remind',day:moscowDay(1),telegram:'1'};
   assert.equal((await visit('/app/repeat',fields)).status,403);
   assert.equal((await admin(desk,{action:'task',kind:'owner',pid,due:moscowDay(1)+'T12:00',allowed:'1'})).status,403);
 });
});
