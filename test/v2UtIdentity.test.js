'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Client}=require('pg');
const {startLocal}=require('../scripts/local-test');
const level=require('../src/services/v2/level');
const ut=require('../src/services/v2/ut');
const pay=require('../src/services/v2/pay');

async function tx(db,work){
 await db.query('BEGIN');
 try{
   const result=await work(db);
   await db.query('COMMIT');
   return result;
 }catch(e){await db.query('ROLLBACK');throw e;}
}
test('UT-07 PAY-03 · поступления по заказам и начисление баллов',async t=>{
 const {db,close}=await startLocal({iam:true,onBlocked(){assert.fail('Внешний вызов');}});
 const other=new Client({...db.connectionParameters,types:require('../src/money').types});
 await other.connect();
 t.after(async()=>{await other.end();await close();});
 const one=async(sql,...args)=>(await db.query(sql,args)).rows[0];
 let n=0;
 async function create(payment='qr_cash',opts){
   n++;
   const {id:userId}=await one(`INSERT INTO users(phone,name,password_hash,referral_code)
     VALUES($1,'Участник','!',$2) RETURNING id`,'+7900222'+String(n).padStart(4,'0'),'UT-'+n);
   const user={userId,kind:'owner'};
   await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'owner','approved','application')",userId);
   const lines=[{id:18,sku:'TEST',qty:2,cash:910000,redeemed:0}];
   const {id}=await one(`INSERT INTO orders(user_id,items,address,total,details,edit_revision,status)
     VALUES ($1,$2,'Тест',9100,$3,1,'confirmed') RETURNING id`,userId,JSON.stringify(lines),
     {version:2,warehouse:'M',feeCents:0,payment,kind:'owner',method:'delivery'});
   const quote=await level.quote(db,{...user,goods:910000});
   await tx(db,c=>level.spend(c,{...user,quote,lines,orderId:id}));
   await one(`INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot)
     SELECT $1,1,$2,'Тест',true,to_jsonb(o) FROM orders o WHERE o.id=$1`,id,userId);
   const result=await tx(db,c=>ut.processJob(c,id,ut.simulation,opts));
   assert.equal(result.issue,opts?.timeout?'unknown':null);
   await one('UPDATE ut_sandbox SET packages=$2 WHERE order_id=$1',id,
     JSON.stringify([{id:18,series:'A',qty:2,warehouse:'M',revision:1,stage:'shipped',posted:true}]));
   return id;
 }
 const read=(id,conn=db)=>tx(conn,c=>ut.processJob(c,id,ut.simulation));
 const record=(id,ref,bankId)=>one('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',id,
   JSON.stringify([{ref,bankId,method:bankId?'card':'cash',paid:910000,orderRef:'TEST-UT-'+id,posted:true}]));
 const effects=id=>one(`SELECT
   (SELECT count(*)::int FROM v2_events WHERE order_id=$1 AND kind='settled') AS settled,
   (SELECT count(*)::int FROM led_credits WHERE order_id=$1 AND earned>0) AS credited`,id);
 const uuid='01a23bac-aa12-4f69-b0a0-112233445566';
 for(const bankId of [uuid,'terminal-42']){
   await t.test('Нет зарегистрированной попытки для онлайн-оплаты '+bankId,async()=>{
     const id=await create('online');
     await read(id);
     assert.equal((await tx(db,c=>pay.sync(c,id))).canPay,true);
     await record(id,'online-'+id,bankId);
     assert.equal((await read(id)).issue,'settlement');
     const state=await tx(db,c=>pay.sync(c,id));
     assert.deepEqual([state.paid,state.canPay,state.state],[0,false,'review']);
     assert.deepEqual(await effects(id),{settled:0,credited:0});
   });
 }
 for(const bankId of [uuid,'terminal-42',null]){
   await t.test('Два одновременных заказа, одно поступление '+(bankId||'наличными'),async()=>{
     const a=await create(),b=await create();
     await record(a,bankId?'receipt-'+a:uuid,bankId);
     await record(b,bankId?'receipt-'+b:uuid.toUpperCase(),bankId===uuid?uuid.toUpperCase():bankId);
     const pair=await Promise.all([read(a),read(b,other)]);
     assert.equal(pair.filter(r=>r.ok).length,1);
     const [winner,loser]=pair[0].ok?[a,b]:[b,a];
     assert.equal((await read(winner)).ok,true);
     assert.deepEqual(await effects(winner),{settled:1,credited:1});
     await one("UPDATE ut_sandbox SET payments='[]' WHERE order_id=$1",winner);
     assert.equal(Number((await read(winner)).current.paid),0);
     const retry=await read(loser);
     assert.deepEqual([retry.issue,Number(retry.current.paid)],['settlement',0]);
     assert.deepEqual(await effects(loser),{settled:0,credited:0});
     await record(loser,'replacement-'+loser,bankId?'other-'+loser:null);
     assert.equal((await read(loser)).ok,true);
     assert.deepEqual(await effects(loser),{settled:1,credited:1});
   });
 }
 await t.test('Обновление базы сохраняет связь с прежним поступлением',async()=>{
   const prior=await create(),next=await create();
   const bankId='ffaf0169-b71d-47da-a2d5-fa32d58fbfac';
   await one('UPDATE ut_state SET movements=$2,paid=910000 WHERE order_id=$1',prior,
     JSON.stringify([{ref:'legacy',method:'card',paid:910000,bankId:bankId.toUpperCase()}]));
   const ddl=require('node:fs').readFileSync(require.resolve('../src/db/v2-ut.sql'),'utf8');
   await db.query(ddl);
   await db.query(ddl);
   await record(next,'new',bankId);
   assert.equal((await read(next)).issue,'settlement');
   await record(next,'legacy',null);
   assert.equal((await read(next)).issue,'settlement');
   assert.deepEqual(await effects(next),{settled:0,credited:0});
 });
 await t.test('Пустой номер поступления не подтверждает наличный расчёт',async()=>{
   const id=await create();
   await record(id,'  ',null);
   assert.equal((await read(id)).issue,'settlement');
   assert.deepEqual(await effects(id),{settled:0,credited:0});
 });
 await t.test('UT-03 · новая ревизия не создаёт заново исчезнувший заказ после таймаута и приёма',async()=>{
   for(const timeout of [false,true]){
     const id=await create('qr_cash',{timeout});
     await one('DELETE FROM ut_sandbox WHERE order_id=$1',id);
     assert.equal((await read(id)).issue,'missing');
     await one('UPDATE orders SET edit_revision=2 WHERE id=$1',id);
     await one('UPDATE ord_approval SET revision=2,snapshot=(SELECT to_jsonb(o) FROM orders o WHERE id=$1) WHERE order_id=$1',id);
     assert.equal((await read(id)).issue,'missing');
     assert.equal(await one('SELECT FROM ut_sandbox WHERE order_id=$1',id),undefined);
   }
 });
});
