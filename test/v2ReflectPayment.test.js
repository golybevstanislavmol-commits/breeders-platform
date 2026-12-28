'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');
const ut=require('../src/services/v2/ut');
const pay=require('../src/services/v2/pay');
const reflectPayment=require('../src/services/v2/reflectPayment');
const cfg={...ut.simulation,verified:true,service:'00000000-0000-4000-a000-000000000888'};

test('UT-07 PAY-03 PAY-04 · доплата и прежние поступления',async t=>{
 const {db,close}=await startLocal({iam:true,onBlocked(){assert.fail('Внешний вызов');}});
 t.after(close);
 const one=async(sql,...args)=>(await db.query(sql,args)).rows[0];
 const {id:user}=await one("INSERT INTO users(phone,name,password_hash,referral_code) VALUES('+79002221111','Тест','!','UT-PAY') RETURNING id");
 async function create(){
   const {id}=await one(`INSERT INTO orders(user_id,items,address,total,details,edit_revision,status)
     VALUES ($1,$2,'Тест',9550,$3,1,'confirmed') RETURNING id`,user,
     JSON.stringify([{id:18,sku:'TEST',qty:2,cash:910000}]),
     {version:2,warehouse:'M',feeCents:45000,payment:'online',kind:'owner',method:'delivery'});
   await one(`INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot)
     SELECT $1,1,$2,'Тест',true,to_jsonb(o) FROM orders o WHERE o.id=$1`,id,user);
   assert.ok((await ut.processJob(db,id,cfg)).ok);
   return id;
 }
 await db.query('BEGIN');
 try{
   const id=await create();
   const orderRef='TEST-UT-'+id;
   const cash={ref:'cash',method:'cash',paid:910000,posted:true,orderRef};
   const original=[cash,{...cash,ref:'old',posted:false}];
   const payments=async()=>(await one('SELECT payments FROM ut_sandbox WHERE order_id=$1',id)).payments;
   const set=rows=>one('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',id,JSON.stringify(rows));
   await set(original);
   await one('UPDATE ut_sandbox SET packages=$2 WHERE order_id=$1',id,
     JSON.stringify([{id:18,series:'A',qty:2,warehouse:'M',revision:1,stage:'ready',posted:true}]));
   assert.ok((await ut.reconcile(db,id,cfg)).ok);
   assert.equal((await pay.sync(db,id)).due,45000);
   const {bank_id}=await one("UPDATE pay_sandbox SET status='paid' RETURNING bank_id");
   const check=(title,fn)=>t.test(title,async()=>{
     await db.query('SAVEPOINT scenario');
     try{await fn();}finally{await db.query('ROLLBACK TO SAVEPOINT scenario');}
   });
   const reflect=async()=>reflectPayment(db,await ut.load(db,id),await ut.state(db,id));
   const card={ref:'B-'+bank_id,bankId:bank_id,orderRef,method:'card',posted:true,paid:45000};
   await check('9100 ₽ наличными и 450 ₽ по карте, повтор без новой ссылки',async()=>{
     for(let i=0;i<2;i++){
       assert.ok((await reflect()).ok);
       assert.ok((await ut.reconcile(db,id,cfg)).ok);
       const s=await pay.sync(db,id);
       assert.deepEqual([s.paid,s.due,s.canPay],[955000,0,false]);
       assert.deepEqual(await payments(),[...original,card]);
       assert.equal((await db.query('SELECT FROM pay_attempts WHERE order_id=$1',[id])).rowCount,1);
     }
   });
   await check('Проведённая операция с другим номером и тем же UUID не дублируется',async()=>{
     const rows=[...original,{...card,ref:'other',bankId:bank_id.toUpperCase()}];
     await set(rows);
     assert.ok((await reflect()).ok);
     assert.deepEqual(await payments(),rows);
   });
   await check('Спорное поступление не перезаписывается',async()=>{
     for(const patch of [{posted:false},{paid:45100},{orderRef:'other'},{bankId:'other'}]){
       const rows=[...original,{...card,...patch}];
       await set(rows);
       assert.equal((await reflect()).ok,false);
       assert.deepEqual(await payments(),rows);
     }
   });
   await check('Несовпадение номера или суммы попытки запрещает запись',async()=>{
     await set(original);
     for(const change of ["merchant_number='other'",'amount=46000']){
       await db.query('SAVEPOINT mismatch');
       await db.query('UPDATE pay_sandbox SET '+change);
       assert.equal((await reflect()).ok,false);
       assert.deepEqual(await payments(),original);
       await db.query('ROLLBACK TO SAVEPOINT mismatch');
     }
   });
   await check('Обновление базы исключает общий платёж из обоих заказов, сохраняя наличные',async()=>{
     const orders=[await create(),await create()];
     const bankId='1aab0123-b71d-47da-a2d5-fa32d58fbfac';
     for(const key of orders){
       await one('UPDATE ut_state SET movements=$2,paid=955000,paid_at=now() WHERE order_id=$1',key,
         JSON.stringify([{ref:'cash-'+key,method:'cash',paid:910000},
           {ref:'receipt-'+key,method:'card',paid:45000,bankId:key===orders[0]?bankId:bankId.toUpperCase()}]));
     }
     const ddl=require('node:fs').readFileSync(require.resolve('../src/db/v2-ut.sql'),'utf8');
     await db.query(ddl);
     await db.query(ddl);
     for(const key of orders){
       const state=await ut.state(db,key);
       assert.deepEqual([state.issue,Number(state.paid),state.paid_at],['settlement',910000,null]);
       const s=await pay.sync(db,key);
       assert.deepEqual([s.state,s.paid,s.canPay],['review',910000,false]);
     }
   });
 }finally{await db.query('ROLLBACK');}
});
