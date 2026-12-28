'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');
const level=require('../src/services/v2/level');
const led=require('../src/services/v2/led');

const entries=rows=>rows.map(r=>[r.reason,r.amount]);
async function fixture(t){
  const {db,close}=await startLocal({iam:true,onBlocked(){assert.fail('Внешний вызов');}});
  t.after(close);
  let n=0;
  async function join(kind){
    n++;
    const {rows:[{id}]}=await db.query(`INSERT INTO users(phone,name,password_hash,referral_code)
      VALUES ($1,'Участник','!',$2) RETURNING id`,['+7900999980'+n,'HISTORY-'+n]);
    await db.query("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,$2,'approved','application')",[id,kind]);
    return {userId:id,kind};
  }
  const owner=await join('owner');
  async function tx(fn){
    await db.query('BEGIN');
    try{const result=await fn();await db.query('COMMIT');return result;}
    catch(err){await db.query('ROLLBACK');throw err;}
  }
  async function spend(goods,requested,qty=1,user=owner){
    const quote=await level.quote(db,{...user,goods,requested});
    const {rows:[{id}]}=await db.query(`INSERT INTO orders(user_id,total,items,address)
      VALUES ($1,$2,'[]','Тест') RETURNING id`,[user.userId,quote.turnover/100]);
    const lines=[{id:1,qty,cash:quote.turnover,redeemed:quote.redeem*100}];
    await tx(()=>level.spend(db,{...user,orderId:id,quote,lines}));
    return id;
  }
  const read=(args={})=>require('../src/services/v2/walletHistory').history(db,{...owner,now:new Date(Date.now()+1000),...args});
  async function reconcile(user=owner,now=new Date(Date.now()+1000)){
    const {rows}=await read({...user,now});
    assert.equal(rows.reduce((sum,r)=>sum+r.amount,0),(await level.quote(db,{...user,now})).balance);
    return rows;
  }
  return {db,owner,join,tx,spend,read,reconcile};
}

test('Списание, возврат и корректировка сохраняют отрицательный баланс и ссылку на свой заказ',async t=>{
  const {db,owner,tx,spend,read,reconcile}=await fixture(t);
  await spend(100000,0); // refund.id and order_id must differ
  const orderId=await spend(1854000,450,10);
  const h={orderId,ref:'UT-private',at:new Date(),paid:1809000,buyerVerified:true,shipped:true,utPaid:true,revision:1};
  assert.equal((await tx(()=>led.qualify({db},h))).earned,723);
  const second=await spend(900000,773);
  const refund=()=>tx(()=>led.refund(db,{orderId,lines:[{id:1,qty:1}],ref:'return-private',cash:180900,confirmed:true,matched:true}));
  await refund();
  await refund();
  const rows=await reconcile();
  assert.deepEqual(entries(rows),[['refund',-72],['restore',45],['spend',-773],['sale',723],['spend',-450],['welcome',500]]);
  assert.deepEqual(rows.map(r=>r.orderId),[orderId,orderId,second,orderId,orderId,undefined]);
  assert.ok(rows[1].expiresAt instanceof Date);
  assert.equal((await level.quote(db,owner)).balance,-27);
  assert.deepEqual((await read({filter:'returns'})).rows,rows.slice(0,2));
  assert.deepEqual(entries((await read({filter:'debit'})).rows),[['refund',-72],['spend',-773],['spend',-450]]);
  assert.deepEqual(entries((await read({filter:'credit'})).rows),[['restore',45],['sale',723],['welcome',500]]);
});

test('Изменение заказа видно одной разницей, отмена восстанавливает баллы, сгорает лишь неиспользованный остаток',async t=>{
  const {db,owner,tx,spend,read,reconcile}=await fixture(t);
  const orderId=await spend(206000,206);
  const {expiresAt}=await level.quote(db,owner);
  assert.deepEqual(entries(await reconcile(owner,expiresAt)),[['expiry',-294],['spend',-206],['welcome',500]]);
  for(const [revision,requested] of [[2,100],[3,100],[4,120]]){
    const key={...owner,orderId,goods:206000,requested};
    const quote=await level.reprice(db,key);
    const lines=[{id:1,qty:1,cash:quote.turnover,redeemed:requested*100}];
    await tx(()=>led.amend(db,{...key,revision,quote,lines}));
  }
  assert.deepEqual(entries(await reconcile()),[['edit',-20],['edit',106],['spend',-206],['welcome',500]]);
  await tx(()=>led.cancel(db,{orderId}));
  const rows=await reconcile();
  assert.equal(rows[0].orderId,orderId);
  assert.deepEqual(entries((await read({filter:'returns'})).rows),[['cancel',120]]);
  const now=rows[0].expiresAt;
  const expired=await reconcile(owner,now);
  const expiry=(await read({filter:'expiry',now})).rows;
  assert.equal(expired.length,rows.length+expiry.length);
  assert.ok(expiry.every(r=>r.amount<0 && +r.at===+now));
  assert.equal(expiry.reduce((sum,r)=>sum+r.amount,0),-500);
});

test('История изолирует участника и программу, скрывает чужие заказы, источник и комментарии',async t=>{
  const {db,owner,join,spend,read,reconcile}=await fixture(t);
  const other=await join('owner');
  const orderId=await spend(100000,100,1,other);
  const own=await spend(100000,100);
  const breeder={...owner,kind:'breeder'};
  await db.query("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,'breeder','approved','application')",[owner.userId]);
  await db.query(`INSERT INTO points(user_id,amount,reason,comment) VALUES ($1,70,'manual','Секрет'),($1,-10,'manual','Телефон')`,[owner.userId]);
  await db.query(`INSERT INTO level_lots(user_id,kind,source,amount) VALUES
    ($1,'breeder','sale:'||$2,10),($1,'breeder','sale:'||$3,20),($1,'breeder','referral:'||$2||':sale.123',500),
    ($1,'breeder','PII:private',-30),($1,'breeder','review:123',150)`,[owner.userId,orderId,own]);
  const paid=await spend(100000,60,1,breeder);
  await db.query(`INSERT INTO level_lots(user_id,kind,source,amount)
    VALUES ($1,'breeder','referral:'||$2||':refund.50',-20)`,[owner.userId,paid]);
  await db.query('BEGIN READ ONLY');
  const rows=await reconcile(breeder);
  assert.deepEqual(entries(rows),[['referralAdjustment',-20],['spend',-60],['review',150],['other',-30],['referral',500],['sale',20],['sale',10],['legacy',60]]);
  assert.equal(rows[1].orderId,paid);
  for(const row of rows.filter(r=>r.reason!=='spend')){
    assert.deepEqual(Object.keys(row).sort(),['amount','at','reason']);
    assert.ok(row.at instanceof Date);
  }
  assert.deepEqual(entries(await reconcile()),[['spend',-100],['welcome',500]]);
  await db.query('COMMIT');
  await db.query("UPDATE iam_memberships SET status='denied' WHERE user_id=$1 AND kind='breeder'",[owner.userId]);
  await assert.rejects(read(breeder),{levelStatus:403});
});

test('Фильтр применяется до разбивки по 20, одинаковые даты не теряют строки, будущие и нулевые операции скрыты',async t=>{
  const {db,owner,read}=await fixture(t);
  await db.query(`INSERT INTO level_lots(user_id,kind,source,amount,issued_at)
    SELECT $1,'owner','review:'||i,i,now()+CASE WHEN i=22 THEN interval '1 day' ELSE interval '0' END
    FROM generate_series(0,22) i`,[owner.userId]);
  await db.query("INSERT INTO level_lots(user_id,kind,source,amount) VALUES ($1,'owner','adjust',-10)",[owner.userId]);
  const first=await read({filter:'credit'});
  assert.deepEqual([first.page,first.pages,first.total,first.rows.length],[1,2,22,20]);
  assert.deepEqual(first.rows.map(r=>r.amount),Array.from({length:20},(_,i)=>21-i));
  const last=await read({filter:'credit',page:999});
  assert.equal(last.page,2);
  assert.deepEqual(entries(last.rows),[['review',1],['welcome',500]]);
  assert.deepEqual(await read({filter:'expiry'}),{page:1,pages:1,total:0,rows:[]});
});

test('LEVEL-01 LED-01 AC-19-01 AC-19-02 · баланс и проводки видят одну и ту же миллисекунду',async t=>{
  const {db,owner,read,tx}=await fixture(t);
  const now=new Date(Date.now()-2000),at=offset=>new Date(+now+offset);
  await db.query("UPDATE level_lots SET issued_at=$1::timestamptz+interval '999 microseconds' WHERE source='welcome'",[now]);
  const args={...owner,goods:100000,requested:100};
  assert.equal((await level.quote(db,{...args,now:at(-1)})).balance,0);
  const quote=await level.quote(db,{...args,now});
  assert.equal(quote.balance,500);
  assert.deepEqual(entries((await read({now})).rows),[['welcome',500]]);
  const {rows:[{id}]}=await db.query("INSERT INTO orders(user_id,total,items,address) VALUES ($1,900,'[]','Тест') RETURNING id",[owner.userId]);
  await tx(()=>level.spend(db,{...owner,orderId:id,quote,lines:[{id:1,qty:1,cash:90000,redeemed:10000}]}));
  await db.query("UPDATE level_spending SET created_at=$1::timestamptz+interval '1999 microseconds' WHERE order_id=$2",[now,id]);
  assert.equal((await level.quote(db,{...args,now})).balance,500);
  assert.equal((await level.quote(db,{...args,now:at(1)})).balance,400);
  assert.deepEqual(entries((await read({now:at(1)})).rows),[['spend',-100],['welcome',500]]);
});
