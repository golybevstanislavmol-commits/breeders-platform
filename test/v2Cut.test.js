'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const bcrypt=require('bcryptjs');
const {startLocal}=require('../scripts/local-test');
const ctx={};
const val=text=>Object.fromEntries([...text.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"/g)].map(m=>m.slice(1)));
test('CUT-01 AC-61-05 CUT-02 CUT-03 CUT-04 CUT-05 · контрольные условия',async()=>{
 const {versioned,migrate,e2e,rollback,candidate}=require('../src/services/v2/cut');
 assert.equal((await versioned(ctx,{active:3,restore:2,orderVersion:3})).orderVersion,3);
 assert.equal((await migrate(ctx,{loaded:12,replayed:12})).duplicates,0);
 assert.equal((await e2e(ctx,{buyers:['owner','breeder'],channels:['site','desk']})).journeys,4);
 assert.equal((await rollback(ctx,{queue:5,mode:'paused'})).dispatched,0);
 assert.equal((await candidate(ctx,{approvals:0,failed:0})).canMerge,false);
});
test('CUT-03 · Четыре маршрута через оплату, отгрузку, доплату, частичный возврат и повтор',async t=>{
 const {db,base,adminPhone,password,close}=await startLocal({iam:true,onBlocked(){assert.fail('network')}});
 t.after(close);
 const one=async(sql,...args)=>(await db.query(sql,args)).rows[0];
 const pass=await bcrypt.hash(password,4);
 let i=0;
 async function browser(kind){
  const phone=kind?'+7900003070'+(++i):adminPhone;
  const staff=['manager','lead_manager'].includes(kind);
  let uid;
  if(kind){
   uid=(await one(`INSERT INTO users(phone,role,name,password_hash,city,referral_code)
     VALUES ($1,$2,'Контрольный участник',$3,'Москва',$4) RETURNING id`,phone,staff?kind:'breeder',pass,'cut-'+i)).id;
   await one('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)',uid,phone);
   if(!staff){
    await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,$2,'approved','application')",uid,kind);
    await one('INSERT INTO iam_active(user_id,kind) VALUES($1,$2)',uid,kind);
   }
  }
  let cookie='';
  async function visit(path,b,expected=b?303:200){
    const r=await fetch(base+path,{headers:{cookie,origin:base},redirect:'manual',...(b&&{method:'POST',body:new URLSearchParams(b)})});
    if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
    const html=await r.text();
    assert.equal(r.status,expected,path+' '+r.status+' '+html.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').slice(-360));
    return {html,to:r.headers.get('location'),hidden:val(html)};
  }
  await visit('/login',{phone,password},302);
  return {visit,uid};
 }
 const admin=await browser(),manager=await browser('manager'),lead=await browser('lead_manager');
 const run=async callback=>{
   await db.query('BEGIN');
   try{const result=await callback(db);await db.query('COMMIT');return result;}
   catch(e){await db.query('ROLLBACK');throw e;}
 };
 const {id:pid}=await one("INSERT INTO products(brand,name,sku,pack,price,in_stock,stock) VALUES ('Марка','Сухой корм','FLOW','1 кг',900,true,100) RETURNING id");
 await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,1100)',pid);
 const x='/admin/exchange';
 for(const group of ['owner','breeder'])for(const via of ['site','desk']){
  await t.test('CUT-03 CART-01 AC-05-07 '+group+' '+via+', частичная сборка, пауза, получение и баллы',async()=>{
   const buyer=await browser(group);
   const site=via==='site';
   if(site){
    const prod=await buyer.visit('/app/product/'+pid);
    const form=val(prod.html.match(/<form class="iam-add"[\s\S]*?<\/form>/)[0]);
    await buyer.visit('/app/cart',{...form,qty:2});
    assert.match((await buyer.visit('/app/cart')).html,/Сухой корм/);
   }
   const actor=site?buyer:manager,checkout=site?'/app/checkout':'/manager/v2-orders/create/'+buyer.uid;
   const initial=await actor.visit(checkout);
   const form={...initial.hidden,method:'pickup',point:'TEST-MSK',payment:'online',redeem:0,...(!site&&{['qty_'+pid]:2})};
   const view=await actor.visit(checkout,{...form,action:'recalc'},200);
   const done=await actor.visit(checkout,{...form,...view.hidden,action:site?'submit':'confirm'});
   const id=+done.to.split('/').at(-1),card='/app/orders/'+id,desk='/manager/v2-orders/'+id;
   const step=async(action,code)=>admin.visit(x,{id,revision:1,action},code);
   if(site){
    await step('accept',409);
    assert.equal(await one('SELECT * FROM ut_queue WHERE order_id=$1',id),undefined);
    await manager.visit('/manager/crm/orders/'+id,{action:'claim'},302);
    await manager.visit(desk,{action:'approve',revision:1},422);
    await manager.visit(desk,{action:'approve',agreed:1,revision:1});
   }
   assert.equal(+(await one('SELECT total FROM orders WHERE id=$1',id)).total,group==='owner'?2200:1800);
   if(site){
     await db.query('BEGIN');
     try {
       await require('../src/services/v2/sandbox').tick(db);
       await db.query('COMMIT');
     } catch(e){await db.query('ROLLBACK');throw e;}
   }else await step('accept');
   assert.equal((await one('SELECT state FROM ut_queue WHERE order_id=$1',id)).state,'accepted');
   await step('partial');
   assert.match((await buyer.visit(card)).html,/Ждём часть товаров/);
   assert.equal(await one('SELECT * FROM pay_attempts WHERE order_id=$1',id),undefined);
   await admin.visit(x,{action:'switch',feature:'payment_registration',previous:1});
   await step('ready');
   assert.equal(await one('SELECT * FROM pay_attempts WHERE order_id=$1',id),undefined);
   await admin.visit(x,{action:'switch',feature:'payment_registration',previous:0});
   await step('refresh');
   const pay=await buyer.visit('/p/'+id);
   assert.ok(pay.hidden.ticket);
   const dest=await buyer.visit('/pay/confirm',{number:id,ticket:pay.hidden.ticket});
   assert.ok(dest.to.startsWith('/p/'+id+'/sandbox/'));
   assert.match((await buyer.visit(dest.to)).html,/Тестовый банк/);
   if(site){
     await db.query("UPDATE pay_sandbox SET status='paid' WHERE attempt_id IN (SELECT id FROM pay_attempts WHERE order_id=$1)",[id]);
     await db.query('BEGIN');
     try{
       await require('../src/services/v2/sandbox').tick(db);
       await db.query('COMMIT');
     }catch(e){await db.query('ROLLBACK');throw e;}
     assert.equal((await one('SELECT status FROM pay_attempts WHERE order_id=$1',id)).status,'paid');
   }else await step('bank');
   assert.match((await buyer.visit(card)).html,/Оплачено/);
   assert.match((await manager.visit(desk)).html,/Ждём отражения в 1С/);
   await step('settle');
   assert.equal(await one('SELECT * FROM led_credits WHERE order_id=$1',id),undefined);
   await step('shipped');await step('shipped');
   assert.equal((await one('SELECT count(*)::int n FROM led_credits WHERE order_id=$1',id)).n,1);
   assert.equal((await one('SELECT count(*)::int n FROM pay_attempts WHERE order_id=$1',id)).n,1);
   assert.equal((await one('SELECT count(*)::int n FROM v2_events WHERE order_id=$1 AND kind=$2',id,'bank_paid')).n,1);
   // Local verified service fixture only. An operational UT service is never configured by these tests.
   const ut=require('../src/services/v2/ut'),payApi=require('../src/services/v2/pay');
   const config={...ut.simulation,verified:true,service:'00000000-0000-4000-a000-000000000888'};
   await db.query(`UPDATE orders SET details=jsonb_set(details,'{feeCents}','45000'),
      total=total+450,edit_revision=2 WHERE id=$1`,[id]);
   await db.query(`UPDATE ord_approval SET revision=2,snapshot=(SELECT to_jsonb(o) FROM orders o WHERE id=$1)
      WHERE order_id=$1`,[id]);
   const revised=await run(c=>ut.processJob(c,id,config));
   assert.ok(revised.ok);
   assert.equal((await run(c=>payApi.sync(c,id))).canPay,false);
   const packages=[{id:pid,qty:2,series:'A',revision:2,posted:true,
      warehouse:revised.current.last_snapshot.warehouse,stage:'shipped'}];
   await db.query('UPDATE ut_sandbox SET packages=$2 WHERE order_id=$1',[id,JSON.stringify(packages)]);
   await run(c=>ut.reconcile(c,id,config));
   const top=await run(c=>payApi.sync(c,id));
   assert.equal(top.due,45000);
   assert.equal(top.canPay,true);
   const next=await buyer.visit('/p/'+id);
   assert.match(next.html,/Доплатить/);
   await buyer.visit('/pay/confirm',{number:id,ticket:pay.hidden.ticket},409);
   const charge=await one("SELECT * FROM pay_attempts WHERE order_id=$1 AND status='pending'",id);
   assert.equal(charge.merchant_number,revised.current.number+'/1');
   await db.query("UPDATE pay_sandbox SET status='paid' WHERE attempt_id=$1",[charge.id]);
   const settled=await run(c=>payApi.sync(c,id));
   assert.equal(settled.due,0);
   const moves=(await db.query(`SELECT a.amount,s.bank_id FROM pay_attempts a
     JOIN pay_sandbox s ON a.id=s.attempt_id WHERE a.order_id=$1`,[id])).rows;
   const orderRef=revised.current.ref;
   const payments=moves.map(x=>({method:'card',ref:'P'+x.bank_id,bankId:x.bank_id,paid:+x.amount,posted:true,orderRef}));
   await db.query('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',[id,JSON.stringify(payments)]);
   assert.ok((await run(c=>ut.reconcile(c,id,config))).ok);
   assert.equal((await run(c=>payApi.sync(c,id))).over,0);
   const path='/manager/v2-returns/'+id;
   await manager.visit(path,{operation:'request',kind:'physical',['qty'+pid]:1,reason:'Эталонный возврат',method:'courier',
     when:'2026-12-29T10:00',place:'Тест'});
   const unit=await one("SELECT * FROM ret_units WHERE order_id=$1",id);
   await manager.visit(path,{operation:'approve',claim:unit.claim_id},403);
   await lead.visit(path,{operation:'approve',claim:unit.claim_id});
   const ret=require('../src/services/v2/ret');
   const receipt={orderId:id,orderRef,claimId:unit.claim_id,product:pid,qty:1,place:'Тест',at:new Date(),
      event:'TEST-R-'+id,confirmed:true};
   await run(c=>ret.warehouse(c,receipt));
   await run(c=>ret.warehouse(c,receipt));
   const payout={orderId:id,orderRef,source:'sber',origin:'TEST-'+id,operation:'TEST-P-'+id,event:'TEST-P-'+id,
    unitId:unit.id,amount:group==='owner'?110000:90000,at:new Date(),confirmed:true};
   await run(c=>ret.payment(c,payout));
   const repeat=await run(c=>ret.payment(c,payout));
   assert.ok(repeat.duplicate);
   assert.equal((await ret.signal(db,id)).returned,payout.amount);
   assert.equal((await run(c=>payApi.sync(c,id))).canPay,false);
   const remaining=(await buyer.visit(card)).html;
   assert.match(remaining,/Возвращено/);
   assert.ok(remaining.includes('/app/repeat?id='+id));
   const page=await buyer.visit('/app/repeat?id='+id);
   assert.match(page.html,/Сухой корм/);
   const viaStaff=await manager.visit('/manager/v2-orders/create/'+buyer.uid+'?kind='+group+'&repeat='+id);
   assert.ok(viaStaff.html.includes('name="qty_'+pid+'"'));
   const merged=await buyer.visit('/app/repeat',{...page.hidden,action:'merge'});
   assert.equal(merged.to,'/app/cart');
   const line=await one('SELECT qty FROM iam_cart_items WHERE user_id=$1 AND product_id=$2 AND selected',buyer.uid,pid);
   assert.equal(line.qty,1,'При повторе исключена возвращённая единица');
   await buyer.visit('/app/repeat',{...page.hidden,action:'merge'},409);
  });
 }
});
test('CUT-02 · два обновления и восстановление старой базы с долгом и открытой ссылкой',async t=>{
 const {upgrade}=require('./v2Upgrade');
 const previous=process.env.LL_IAM;
 process.env.LL_IAM='1';
 t.after(()=>{if(previous==null)delete process.env.LL_IAM;else process.env.LL_IAM=previous;});
 const r=await upgrade({adapters:{testDatabaseUrl:process.env.TEST_DATABASE_URL}},{fixture:'legacy',runs:2,negative:true});
 assert.equal(r.before.balances[0].balance,-50);
 assert.deepEqual(r.first.balances,r.before.balances);
 assert.deepEqual(r.first.orders,r.before.orders);
 assert.equal(r.first.openOrders,2);
 assert.equal(r.first.publicUrl,r.before.publicUrl);
 assert.equal(r.first.pages.length,1);
 assert.deepEqual(r.retry,r.first);
 assert.deepEqual(r.restored,r.before);
});
test('CUT-01 AC-61-05 · восстановление условий создаёт новую версию со старой политикой',async t=>{
 const {db,close}=await startLocal({iam:true,onBlocked(){assert.fail()}});
 t.after(close);
 const {restore}=require('../src/services/v2/cut');
 const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
 const a=await one('SELECT * FROM users WHERE is_admin');
 const original=await one("SELECT * FROM level_versions WHERE kind='owner'");
 const v=await one(`INSERT INTO level_versions(kind,starts_at,policy) SELECT kind,now()-interval '1 day',
   jsonb_set(policy,'{welcome}','100') FROM level_versions WHERE id=$1 RETURNING id`,[original.id]);
 assert.equal((await restore(db,{...a,is_admin:false},v.id,original.id)).status,403);
 assert.equal((await restore(db,a,original.id,v.id)).status,409);
 await db.query('BEGIN');
 const result=await restore(db,a,v.id,original.id);
 await db.query('COMMIT');
 assert.equal(result.status,200);
 assert.ok(result.id>v.id);
 assert.deepEqual((await one('SELECT policy FROM level_versions WHERE id=$1',[result.id])).policy,original.policy);
 assert.equal((await one('SELECT policy FROM level_versions WHERE id=$1',[v.id])).policy.welcome,100);
});
