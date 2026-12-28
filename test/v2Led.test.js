const test=require('node:test');
const assert=require('node:assert/strict');
const {Client}=require('pg');
const {startLocal}=require('../scripts/local-test');
const level=require('../src/services/v2/level');
const api=()=>require('../src/services/v2/led');
const day=86400000;

test('LED-01 LED-02 LED-03 LED-04 LED-05 · контрольные примеры CJM, ограниченный и бессрочный период',async()=>{
  const {qualify,referral,restore,adjust,firstAgain}=api();
  assert.equal((await qualify({},{shipped:true,bankPaid:true,utPaid:false})).earned,0);
  const model={first:500,eligible:[400000,500000],months:[1,12],rate:1,end:12};
  assert.equal((await referral({},model)).reward,540);
  assert.equal((await referral({},{...model,end:0})).reward,590);
  assert.equal((await restore({},{spent:450,units:10,returned:1})).restore,45);
  assert.equal((await adjust({},{earnedKept:11,previouslyEarned:20,alreadyReversed:9})).extraReversal,0);
  assert.equal((await firstAgain({},{qualified:[1,2,3],fullyReturned:[1]})).first,2);
});

async function fixture(t){
  const {db,close}=await startLocal({iam:true,onBlocked(){assert.fail('Внешний вызов');}});
  // Close the auxiliary session before dropping the test database.
  const second=new Client({...db.connectionParameters,
    types:require('../src/money').types});
  await second.connect();
  t.after(async()=>{await second.end();await close();});
  let n=0;
  async function join(kind,ref=null,basis='application'){
    n++;
    const {rows:[{id}]}=await db.query(`INSERT INTO users(phone,name,password_hash,referral_code,referred_by)
      VALUES ($1,'Участник','!',$2,$3) RETURNING id`,['+7900999990'+n,'LED-'+n,ref]);
    await db.query("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,$2,'approved',$3)",[id,kind,basis]);
    return {userId:id,kind};
  }
  const breeder=await join('breeder'),owner=await join('owner');
  await db.query(`WITH pet AS (INSERT INTO iam_pets(owner_id,breeder_id) VALUES ($1,$2) RETURNING *)
    INSERT INTO iam_attribution SELECT owner_id,id,breeder_id FROM pet`,[owner.userId,breeder.userId]);
  const q=async user=>level.quote(db,user);
  async function tx(fn,conn=db){
    await conn.query('BEGIN');
    try{const result=await fn(conn);await conn.query('COMMIT');return result;}
    catch(e){await conn.query('ROLLBACK');throw e;}
  }
  async function order(user,goods=400000,requested=0,qty=1,at=new Date()){
    const quote=await level.quote(db,{...user,goods,requested});
    const {rows:[row]}=await db.query("INSERT INTO orders(user_id,total,items,address) VALUES ($1,$2,'[]','Тест') RETURNING id",
      [user.userId,quote.turnover/100]);
    const lines=[{id:1,qty,cash:quote.turnover,redeemed:quote.redeem*100,gift:0}];
    await tx(db=>level.spend(db,{...user,quote,lines,orderId:row.id}));
    return {orderId:row.id,ref:'UT-'+row.id,at,paid:quote.turnover,buyerVerified:true,shipped:true,utPaid:true,revision:1};
  }
  const credit=(h,conn)=>tx(db=>api().qualify({db},h),conn);
  const refund=(h,qty,cash,ref='return.1',extra={})=>tx(db=>api().refund(db,
    {orderId:h.orderId,lines:[{id:1,qty}],ref,cash,confirmed:true,matched:true,...extra}));
  return {db,second,tx,join,order,credit,refund,breeder,owner,q};
}

test('LED-01 AC-09-03 AC-15-07 AC-18-06 AC-19-05 AC-56-04 · только полная сверка UT, две сессии, две покупки',async t=>{
  const {db,second,order,credit,owner,q}=await fixture(t);
  const h=await order(owner,206000,206);
  for(const change of [{utPaid:false,bankPaid:true},{shipped:false},{buyerVerified:false},{paid:h.paid-1},{disputed:true}]){
    assert.equal((await credit({...h,...change})).earned,0);
  }
  const other=await order(owner,206000,206);
  assert.equal((await q(owner)).balance,88);
  await Promise.all([credit(h),credit(h,second)]);
  assert.equal((await q(owner)).balance,143);
  assert.equal((await q(owner)).stats.orders,1);
  assert.equal((await credit({...other,paid:999999})).earned,55);
  assert.equal((await q(owner)).balance,198);
  assert.equal((await db.query('select from level_purchases')).rowCount,2);
});

test('LED-02 LED-05 AC-15-02 AC-15-03 AC-15-04 AC-15-05 AC-15-06 AC-22-01 AC-22-02 AC-22-03 AC-22-04 AC-22-05 AC-22-06 AC-57-03 AC-13-06 AC-54-05 · приглашения и перенос первой покупки',async t=>{
  const {db,order,credit,refund,owner,breeder,join,q}=await fixture(t);
  const one=await order(owner,200000,0,2,new Date(Date.now()-400*day));
  const two=await order(owner,400000,0,1,new Date(Date.now()-360*day));
  const three=await order(owner,500000);
  await credit(one);await credit(two);await credit(three);
  assert.equal((await q(breeder)).balance,540);
  await refund(one,1,100000);
  assert.equal((await q(breeder)).balance,540);
  await refund(one,2,200000,'return.2');
  assert.equal((await q(breeder)).balance,550);
  await refund(one,2,200000,'return.2');
  assert.equal((await q(breeder)).balance,550);
  const colleague=await join('breeder',breeder.userId);
  const past=await join('breeder',breeder.userId,'archive');
  assert.equal((await q(colleague)).balance,500);
  assert.equal((await q(past)).balance,0);
  assert.equal((await q(breeder)).balance,550);
  const h=await order(colleague);
  await credit(h);
  assert.equal((await q(breeder)).balance,1050);
  await db.query("update iam_memberships set status='approved' where user_id=$1",[colleague.userId]);
  assert.equal((await q(colleague)).balance,700);
});

test('LED-03 LED-04 AC-13-04 AC-13-05 AC-13-07 AC-19-06 AC-54-03 AC-54-04 · частичный возврат, отрицательный баланс и повторная сверка',async t=>{
  const {db,order,credit,refund,owner,q}=await fixture(t);
  const h=await order(owner,1854000,450,10);
  await credit(h);
  const before=await q(owner);
  assert.equal(before.balance,50+723);
  await order(owner,900000,773);
  assert.equal((await q(owner)).balance,0);
  for(const bad of [{matched:false},{confirmed:false},{cash:100},{lines:[]}]){
    assert.equal((await refund(h,1,180900,'r0',bad)).restored,0);
  }
  const v=await refund(h,1,180900);
  assert.deepEqual([v.restored,v.extraReversal,v.remaining],[45,72,1628100]);
  assert.equal((await q(owner)).balance,-27);
  assert.equal((await refund(h,1,180900)).restored,0);
  assert.equal((await refund(h,1,180900,'r1a')).extraReversal,0);
  assert.equal((await q(owner)).balance,-27);
  assert.equal((await q(owner)).stats.turnover,1628100);
  const next=await order(owner,100000,0);
  await credit(next);
  assert.equal((await q(owner)).balance,13);
  assert.equal((await db.query('SELECT FROM points')).rowCount,0);
});

test('LED-03 AC-54-03 AC-19-06 · изменение до подтверждения и отмена один раз с продлением срочной партии',async t=>{
  const {db,order,credit,tx,owner,q}=await fixture(t);
  const h=await order(owner,206000,206);
  const key={...owner,orderId:h.orderId};
  const quote=await level.reprice(db,{...key,goods:100000,requested:100});
  const amend={...key,quote,lines:[{id:1,qty:1,cash:90000,redeemed:10000}],revision:2};
  await tx(db=>level.amend(db,amend));
  await tx(db=>level.amend(db,amend));
  assert.equal((await q(owner)).balance,400);
  await db.query(`UPDATE level_lots SET issued_at=now()-interval '10 days',expires_at=now()-interval '1 day'
    WHERE user_id=$1 AND expires_at IS NOT NULL`,[owner.userId]);
  assert.equal((await q(owner)).balance,0);
  await tx(db=>api().cancel(db,key));
  const after=await q(owner);
  assert.equal(after.balance,100);
  assert.ok(+after.expiresAt>Date.now()+30*day-30000);
  await tx(db=>api().cancel(db,key));
  assert.equal(+(await q(owner)).expiresAt,+after.expiresAt);
  assert.equal((await credit(h)).earned,0);
});
