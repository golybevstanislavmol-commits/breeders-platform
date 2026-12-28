'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');
const led=require('../src/services/v2/led');
const level=require('../src/services/v2/level');
const ut=require('../src/services/v2/ut');
const ret=require('../src/services/v2/ret');

async function rewards(t){
  const {db,one,manager,lead,admin,browser,run}=await purchase(t);
  const owner=await browser('owner'),breeder=await browser('breeder');
  await one(`WITH pet AS (INSERT INTO iam_pets(owner_id,breeder_id) VALUES ($1,$2) RETURNING *)
    INSERT INTO iam_attribution SELECT owner_id,id,breeder_id FROM pet`,owner.uid,breeder.uid);
  const {id:product}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
    VALUES ('Марка','Корм','REWARD-1','1 кг',900,true,100) RETURNING id`);
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES ($1,2060)',product);

  let time=Date.now()-86400000;
  const nextTime=()=>new Date(time+=60000);
  async function read(id){
    const result=await run(tx=>ut.processJob(tx,id,ut.simulation,{at:nextTime()}));
    assert.equal(result.issue,null);
    return result.current;
  }
  async function buy(qty,redeem){
    const path='/manager/v2-orders/create/'+owner.uid;
    const start=await manager.visit(path);
    const fields={...start.hidden,method:'pickup',point:'TEST-MSK',payment:'qr_cash',redeem,['qty_'+product]:qty};
    const preview=await manager.visit(path,{...fields,action:'recalc'},200);
    const created=await manager.visit(path,{...fields,...preview.hidden,action:'confirm'});
    const id=Number(created.to.split('/').at(-1));
    const {ref,bill_total,last_snapshot}=await read(id);
    assert.equal(Number(bill_total),qty*206000-redeem*100);
    return {id,ref,qty,warehouse:last_snapshot.warehouse};
  }
  async function pay(order,paid){
    const payments=[{ref:'payment-'+order.id,orderRef:order.ref,method:'cash',paid,posted:true}];
    await one('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',order.id,JSON.stringify(payments));
    return read(order.id);
  }
  async function ship(order,qty=order.qty){
    const packages=[{id:product,series:'A',qty,warehouse:order.warehouse,revision:1,stage:'shipped',posted:true}];
    await one('UPDATE ut_sandbox SET packages=$2 WHERE order_id=$1',order.id,JSON.stringify(packages));
    return read(order.id);
  }
  async function check(buyer,inviter,orders,turnover){
    const a=await level.quote(db,{userId:owner.uid,kind:'owner'});
    const b=await level.quote(db,{userId:breeder.uid,kind:'breeder'});
    assert.deepEqual([a.balance,b.balance,a.stats.orders,a.stats.turnover,b.stats.families],
      [buyer,inviter,orders,turnover,Number(orders>0)]);
  }
  async function receive(order){
    const path='/manager/v2-returns/'+order.id;
    await manager.visit(path,{operation:'request',kind:'physical',reason:'Повреждение',method:'courier',
      when:'2034-11-04T15:00',place:'Пункт', ['qty'+product]:order.qty});
    const {id:claim}=await one('SELECT id FROM ret_claims WHERE order_id=$1',order.id);
    await lead.visit(path,{operation:'approve',claim});
    const doc={orderId:order.id,orderRef:order.ref,claimId:claim,product,qty:order.qty,
      event:'received-'+claim,at:nextTime(),place:'Склад',confirmed:true};
    const {confirmed}=await run(tx=>ret.warehouse(tx,doc));
    assert.equal(confirmed.length,order.qty);
    return confirmed;
  }
  async function refund(order,unitId,amount){
    const event='return-'+unitId;
    const proof={source:'onec',orderId:order.id,orderRef:order.ref,confirmed:true,
      origin:'payment-'+order.id,operation:event,event,unitId,amount,at:nextTime()};
    assert.equal((await run(tx=>ret.payment(tx,proof))).accepted,true);
    assert.equal((await run(tx=>ret.payment(tx,proof))).duplicate,true);
    assert.ok((await one('SELECT corrected_at FROM ret_units WHERE id=$1',unitId)).corrected_at);
  }

  return {db,one,manager,lead,admin,owner,breeder,run,product,buy,pay,ship,check,receive,refund,read};
}

test('LED-01 LED-05 AC-09-03 AC-13-06 AC-15-02 AC-54-05 · три покупки семьи, выплата по одной упаковке и перенос бонуса',async t=>{
  const {db,run,product,buy,pay,ship,check,receive,refund,read,breeder}=await rewards(t);
  await check(500,0,0,0);
  const a=await buy(2,120),b=await buy(3,100);
  await check(280,0,0,0);
  // B qualifies first, despite being created later. Neither partial fact earns points.
  await ship(a);
  await pay(a,399999);
  await pay(b,620000);
  await ship(b,2);
  await check(280,0,0,0);
  await ship(b);
  await check(462,500,1,608000);
  await pay(a,415000);
  await check(582,540,2,1008000);
  const c=await buy(1,60);
  await pay(c,200000);
  await ship(c);
  await check(602,560,3,1208000);

  // 608000 kopecks split into 202666, 202667 and 202667. Pay in reverse order.
  const units=await receive(b);
  // A forged ordinal, duplicate unit, changed amount or false flag cannot authorize a refund.
  const attempt={orderId:b.id,ref:'invalid',confirmed:true,matched:true,cash:202666};
  for(const override of [
    {ordinals:[4]},{ordinals:[1,1],qty:2,cash:405333},{ordinals:[3]},
    {ordinals:[1],confirmed:'false'},{ordinals:[1],matched:'false'}
  ]){
    const {ordinals,qty=1,cash=attempt.cash,...flags}=override;
    const lines=[{id:product,qty,cash,ordinals}];
    const result=await run(tx=>led.refund(tx,{...attempt,...flags,cash,lines}));
    assert.equal(result.matched,false);
  }
  await check(602,560,3,1208000);
  await refund(b,units[2],202667);
  await check(574,560,3,1005333);
  // Reuse the reference and count, but substitute the cheaper first unit.
  const changed={...attempt,ref:'RET-1',lines:[{id:product,qty:1,cash:202666,ordinals:[1]}]};
  assert.equal((await run(tx=>led.refund(tx,changed))).matched,false);
  // A site upgraded after the first correction retains the order of
  // returns via RET units, not the default prefix of the order line.
  await db.query('UPDATE led_refunds SET ordinals=NULL WHERE order_id=$1',[b.id]);
  await refund(b,units[1],202667);
  await check(546,560,3,802666);
  await refund(b,units[0],202666);
  await check(520,520,2,600000);

  const pair=await receive(a);
  await refund(a,pair[0],200000);
  await check(520,520,2,400000);
  await refund(a,pair[1],200000);
  await check(520,500,1,200000);
  const [last]=await receive(c);
  await refund(c,last,200000);
  await check(500,0,0,0);

  const lots=async()=> (await db.query('SELECT source,amount,expires_at FROM level_lots ORDER BY id')).rows;
  const before=await lots();
  for(const order of [a,b,c])await read(order.id);
  assert.deepEqual(await lots(),before);
  await check(500,0,0,0);
  assert.equal((await db.query("SELECT FROM ret_claims WHERE status='closed'")).rowCount,3);
  assert.equal((await db.query('SELECT FROM led_credits')).rowCount,3);
  const adjustments=await db.query('SELECT restored,reversed FROM led_refunds ORDER BY id');
  assert.deepEqual(adjustments.rows.map(r=>[r.restored,r.reversed]),
    [[33,61],[66,122],[100,182],[60,60],[120,120],[60,80]]);
  const referrals=await db.query(`SELECT split_part(source,':',2)::int AS id,amount FROM level_lots l
    WHERE user_id=$1 AND source LIKE 'referral:%' ORDER BY l.id`,[breeder.uid]);
  assert.deepEqual(referrals.rows.map(r=>[r.id,r.amount]),[
    [b.id,500],[a.id,40],[c.id,20],[b.id,-500],[a.id,460],[a.id,-500],[c.id,480],[c.id,-500]
  ]);
  assert.equal((await db.query("SELECT FROM level_lots WHERE source='welcome'")).rowCount,1);
});

test('LED-03 RET-08 · повторная сверка ранее выплаченной упаковки без новой выплаты',async t=>{
  const {db,one,manager,lead,admin,owner,buy,pay,ship,receive,check}=await rewards(t);
  const order=await buy(3,100);
  await pay(order,608000);
  await ship(order);
  const [first,second,third]=await receive(order);
  const path='/manager/v2-returns/'+order.id;
  const {claim_id:claim}=await one('SELECT claim_id FROM ret_units WHERE id=$1',third);
  // Snapshot from before the rounding fix. The third payout was confirmed but uncorrected.
  await one(`INSERT INTO ret_payouts(unit_id,origin,operation,amount,paid_at) VALUES
    ($1,'charge','partial',100,now()),($2,'charge','exact',202667,now())`,second,third);
  const body={operation:'retryPoints',unit:third,claim};
  const button=/Повторить сверку баллов/;
  const facts=async()=>one(`SELECT
    (SELECT count(*)::int FROM ret_payouts) AS payouts,
    (SELECT count(*)::int FROM ret_events WHERE action='retryPoints') AS retries,
    (SELECT count(*)::int FROM ret_units WHERE corrected_at IS NOT NULL) AS corrected,
    (SELECT count(*)::int FROM led_refunds) AS adjustments`);
  const staff=(await manager.visit(path)).html;
  assert.match(staff,/Выплата подтверждена. Баллы ждут сверки/);
  assert.doesNotMatch(staff,button);
  for(const u of [lead,admin])assert.match((await u.visit(path)).html,button);
  for(const u of [manager,owner])await u.visit(path,body,403);
  for(const unit of [first,second])await lead.visit(path,{...body,unit,paid:202667},409);
  await one("UPDATE ret_units SET issue='dispute' WHERE id=$1",third);
  assert.doesNotMatch((await lead.visit(path)).html,button);
  await lead.visit(path,body,409);
  // Simulate a stored line that disagrees with the immutable order allocation.
  await one('UPDATE ret_units SET issue=NULL,ordinal=4 WHERE id=$1',third);
  await admin.visit(path,body,409);
  await one('UPDATE ret_units SET ordinal=3 WHERE id=$1',third);
  assert.deepEqual(await facts(),{payouts:2,retries:0,corrected:0,adjustments:0});
  await check(582,500,1,608000);
  const attempts=await Promise.all([lead,admin].map(u=>u.visit(path,body,[303,409])));
  assert.deepEqual(attempts.map(r=>r.status).sort(),[303,409]);
  await admin.visit(path,body,409);
  assert.deepEqual(await facts(),{payouts:2,retries:1,corrected:1,adjustments:1});
  await check(554,500,1,405333);
  assert.doesNotMatch((await lead.visit(path)).html,button);
  assert.equal((await one("SELECT info FROM ret_events WHERE action='retryPoints'")).info.unit,third);
});
