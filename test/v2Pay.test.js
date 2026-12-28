const test=require('node:test'),assert=require('node:assert/strict');
const p=require('../src/services/v2/pay');
const {startLocal}=require('../scripts/local-test');
const u=require('../src/services/v2/ut');
const at=new Date('2026-12-24T12:31:00Z');
const cfg={...u.simulation,verified:true,service:'00000000-0000-4000-a000-000000000888'};
const remote={total:955000,paid:910000,goodsCovered:true,invoice:955000,posted:true,revision:1,invoiceRevision:1};
test('PAY-01 AC-09-05 AC-09-28 AC-51-02 · допуск точного остатка',async()=>{
 for(const patch of [{invoice:910000},{invoiceRevision:2},{goodsCovered:false},{posted:false},{cancelled:true},{manual:true}])
 assert.equal((await p.eligibility({},{...remote,...patch})).canPay,false);
 assert.equal((await p.eligibility({},remote)).due,45000);
});
test('PAY-02 AC-09-05 AC-09-15 · номер и срок до конца седьмого дня МСК',async()=>{
 assert.equal((await p.launch({},{verifiedOwner:true,covered:false})).redirect,false);
 assert.equal(p.expiry(at).toISOString(),'2026-12-31T20:59:59.999Z');
 assert.equal(p.number('00УТ-019598',0),'00УТ-019598');
 assert.equal(p.number('00УТ-019598',1),'00УТ-019598/1');
});
test('PAY-03 AC-09-06 AC-61-04 · без возврата и без двойного учёта',async()=>{
 assert.equal((await p.poll({},{callback:false,bank:'paid',utPaid:0})).canPay,false);
 assert.equal((await p.poll({},{bank:'pending',shortCheck:true,matched:true})).state,'pending');
 assert.equal(p.combine([{bankId:'a',paid:500}],[{bankId:'a',amount:500}]).paid,500);
 assert.equal(p.combine([{bankId:'a',paid:501}],[{bankId:'a',amount:500}]).manual,true);
});
test('PAY-04 AC-09-07 AC-51-02 · доплата и переплата',async()=>{
 assert.equal((await p.balance({},{paid:910000,total:955000})).due,45000);
 assert.equal((await p.balance({},{paid:955000,total:910000})).over,45000);
});
test('PAY-05 AC-09-17 AC-09-21 AC-51-01 · продление после проверки',async()=>{
 assert.equal((await p.renew({},{expired:true,verifiedUnpaid:true,parallel:2})).renewals,1);
 assert.equal((await p.renew({},{expired:true,verifiedUnpaid:false})).renewals,0);
});
test('PAY-06 AC-51-04 AC-51-05 · отмена не снимается после поздней оплаты',async()=>{
 assert.equal((await p.anomaly({},{cancelled:true,bankIds:['a','a']})).cases,1);
 assert.equal((await p.anomaly({},{cancelled:true,bankIds:['a','b']})).cases,2);
});
test('UT PAY · PostgreSQL, повторное чтение, блокировки и две вкладки',async t=>{
 const {db,base,close,adminPhone,password}=await startLocal({iam:true,onBlocked(){assert.fail('network')}});
 t.after(close);
 const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
 const {id:user}=await one("INSERT INTO users(phone,name,password_hash,referral_code) VALUES('+79000001122','Тест','disabled','pay-test') RETURNING id");
 async function tx(fn){
  const c=new (require('pg').Client)(db.connectionParameters);await c.connect();
  try{await c.query('BEGIN');const v=await fn(c);await c.query('COMMIT');return v;}
  catch(e){await c.query('ROLLBACK');throw e;}finally{await c.end();}
 }
 const {id}=await one(`INSERT INTO orders(user_id,items,address,total,details,edit_revision,status)
  VALUES ($1,$2,'Тест',9550,$3,1,'new') RETURNING id`,[user,JSON.stringify([{id:18,sku:'TEST-1',name:'Закрытый товар',qty:10,cash:910000}]),
    {version:2,feeCents:45000,warehouse:'M',kind:'breeder',method:'delivery',payment:'online',buyer_phone:'+79000001122'}]);
 const url='/admin/exchange';
 const post=(path,cookie,action)=>fetch(base+path,{method:'POST',redirect:'manual',headers:{origin:base,cookie},
     body:new URLSearchParams(action)});
 assert.equal((await post(url,'',{id,action:'accept'})).status,403);
 const login=await post('/login','',{phone:adminPhone,password});
 // Headers can arrive while express-session is still persisting the session.
 await login.text();
 assert.equal(login.status,302);
 assert.equal(login.headers.get('location'),'/admin/iam-sms');
 const cookie=login.headers.get('set-cookie').split(';')[0];
 assert.equal((await fetch(base+url,{headers:{cookie},redirect:'manual'})).status,200);
 assert.equal((await post(url,cookie,{id,action:'accept',revision:'1'})).status,409);
 const run=(opts)=>tx(c=>u.processJob(c,id,cfg,{at,...opts}));
 const check=(date=at,opts)=>tx(c=>p.sync(c,id,{at:date,...opts}));
 const bg=async()=>one('SELECT * FROM pay_attempts WHERE order_id=$1 ORDER BY id DESC LIMIT 1',[id]);
 const cash={orderRef:'TEST-UT-'+id,method:'cash',paid:910000,ref:'cash',posted:true};
 await t.test('UT-01 UT-02 UT-03 UT-04 · очередь, неопределённая запись, один заказ и счёт',async()=>{
   assert.equal((await run()).issue,'not_approved');
   await db.query("UPDATE orders SET status='confirmed' WHERE id=$1",[id]);
   await db.query(`INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot) SELECT $1,1,$2,'Тест',true,to_jsonb(o) FROM orders o WHERE o.id=$1`,[id,user]);
   assert.equal((await tx(c=>u.processJob(c,id,u.simulation))).issue,'terms');
   assert.equal((await run({timeout:true})).issue,'unknown');
   assert.equal((await check()).canPay,false);
   for(const r of await Promise.all([run(),run()]))assert.equal(r.ok,true);
   assert.equal((await one("SELECT count(*)::int n FROM v2_events WHERE order_id=$1 AND kind='accepted'",[id])).n,1);
   assert.equal((await one('SELECT count(*)::int n FROM ut_sandbox WHERE order_id=$1',[id])).n,1);
 });
 await t.test('UT-05 UT-06 UT-07 PAY-01 · нет счёта или не собраны все товары',async()=>{
   const patches=async qty=>db.query('UPDATE ut_sandbox SET packages=$2,payments=$3 WHERE order_id=$1',
      [id,JSON.stringify([{id:18,qty,series:'A',stage:'ready',revision:1,warehouse:'M',posted:true}]),JSON.stringify([cash])]);
   await patches(9);await run();assert.equal((await check()).canPay,false);
   await patches(10);await run();
   assert.equal((await check()).due,45000);
   assert.equal((await check()).canPay,true);
   assert.equal(Number((await bg()).amount),45000);
   await db.query("UPDATE ut_sandbox SET bills=jsonb_set(bills,'{0,total}','910000') WHERE order_id=$1",[id]);
   assert.equal((await run()).ok,false);assert.equal((await check()).canPay,false);
   await db.query("UPDATE ut_sandbox SET bills=jsonb_set(bills,'{0,total}','955000') WHERE order_id=$1",[id]);
   assert.equal((await run()).ok,true);
 });
 await t.test('PAY-02 PAY-05 · публичная страница, один срок при параллельном продлении',async()=>{
   const r=await fetch(base+'/p/'+id);assert.equal(r.status,200);const html=await r.text();
   assert.match(html,/Оплат|оплат/);assert.doesNotMatch(html,/Закрытый товар|TEST-1|demo-12/);
   const items=digits=>fetch(base+'/p/'+id+'/items',{method:'POST',headers:{origin:base},body:new URLSearchParams({digits})});
   assert.equal((await items('9999')).status,403);
   const contents=await items('1122');assert.equal(contents.status,200);
   assert.match(await contents.text(),/Закрытый товар/);
   const expired=new Date('2027-01-02T09:00:00Z');
   assert.equal((await check(expired)).canPay,false);
   const pair=await Promise.all([check(expired,{extend:true}),check(expired,{extend:true})]);
   assert.equal(pair.filter(x=>x.extended).length,1);
   assert.match((await bg()).merchant_number,/\/1$/);
   assert.equal((await check(new Date('2027-01-19T00:00:00Z'),{extend:true})).canPay,false);
 });
 await t.test('UT-05 PAY-04 · изменение согласованной суммы, счёт и сверка новой партии',async()=>{
   await db.query(`UPDATE orders SET edit_revision=2,details=jsonb_set(details,'{feeCents}','0'),total=9100 WHERE id=$1`,[id]);
   await db.query("UPDATE ord_approval SET revision=2,snapshot=(SELECT to_jsonb(o) FROM orders o WHERE id=$1) WHERE order_id=$1",[id]);
   const next=await run();
   assert.equal(next.ok,true);
   assert.equal(next.current.covered,false);
   assert.equal(next.current.first_snapshot.total,955000);
   assert.equal(next.current.last_snapshot.total,910000);
   assert.equal(next.current.sequence>1,true);
   assert.equal((await one('SELECT count(*)::int n FROM ut_sandbox WHERE order_id=$1',[id])).n,1);
   await db.query(`UPDATE orders SET edit_revision=3,details=jsonb_set(details,'{feeCents}','45000'),total=9550 WHERE id=$1`,[id]);
   await db.query("UPDATE ord_approval SET revision=3,snapshot=(SELECT to_jsonb(o) FROM orders o WHERE id=$1) WHERE order_id=$1",[id]);
   assert.equal((await run()).ok,true);
   assert.equal((await one("SELECT count(*)::int n FROM v2_events WHERE order_id=$1 AND kind='accepted'",[id])).n,1);
 });
 await t.test('PAY-03 PAY-04 PAY-06 · поздняя оплата двух разных попыток, повтор опроса',async()=>{
   await db.query("UPDATE orders SET status='cancelled' WHERE id=$1",[id]);
   await db.query("UPDATE pay_sandbox SET status='paid' WHERE attempt_id IN (SELECT id FROM pay_attempts WHERE order_id=$1)",[id]);
   for(let n=0;n<2;n++){
     const r=await check();assert.equal(r.paid,1000000);assert.equal(r.canPay,false);assert.equal(r.over,45000);
   }
   assert.equal((await one("SELECT count(*)::int n FROM v2_events WHERE kind='late_payment' AND order_id=$1",[id])).n,2);
   assert.equal((await one('SELECT status FROM orders WHERE id=$1',[id])).status,'cancelled');
 });
});
