'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');
const level=require('../src/services/v2/level');
const led=require('../src/services/v2/led');

test('AC-22-07 AC-15-01 AC-15-05 AC-22-05 AC-22-06 · решение по привязке семьи, ставка дня покупки и возвраты',async t=>{
  const {db,one,browser,lead,run,manager}=await purchase(t);
  const {uid:owner,visit}=await browser('owner');
  const {uid:first}=await browser('breeder'),{uid:second}=await browser('breeder');
  const {id:pet}=await one('INSERT INTO iam_pets(owner_id,breeder_id) VALUES ($1,$2) RETURNING id',owner,first);
  await one('INSERT INTO iam_attribution(owner_id,pet_id,breeder_id) VALUES ($1,$2,$3)',owner,pet,first);
  const user={userId:owner,kind:'owner'};
  const balance=async uid=>(await level.quote(db,{userId:uid,kind:uid===owner?'owner':'breeder'})).balance;
  async function report(idPet=pet){
    await visit('/app/pets/'+idPet+'/report',{reason:'Нужна проверка связи'});
    const {id}=await one('SELECT id FROM iam_attribution_cases WHERE pet_id=$1 AND resolved_at IS NULL',idPet);
    return '/manager/attribution/'+id;
  }
  async function buy(at=new Date()){
    const quote=await level.quote(db,{...user,goods:400000});
    const {id:orderId}=await one("INSERT INTO orders(user_id,total,items,address) VALUES($1,4000,'[]','Тест') RETURNING id",owner);
    await run(db=>level.spend(db,{...user,orderId,quote,lines:[{id:1,qty:2,cash:400000,redeemed:0,gift:0}]}));
    const sale={orderId,ref:'UT-'+orderId,at,revision:1,paid:400000,buyerVerified:true,shipped:true,utPaid:true};
    assert.equal((await run(db=>led.qualify({db},sale))).qualified,true);
    return sale;
  }
  async function refund(sale,qty){
    const h={orderId:sale.orderId,ref:'return.'+qty,lines:[{id:1,qty}],cash:qty*200000,confirmed:true,matched:true};
    assert.equal((await run(db=>led.refund(db,h))).matched,true);
  }
  const path=await report();
  const start=Date.now()-60000;
  const removed=await buy(new Date(start)),a=await buy(new Date(start+1000));
  // The correct breeder crossed the threshold between these two sales.
  await run(db=>level.recordPurchase(db,{userId:second,kind:'breeder',ref:'ARCHIVE-1',revision:1,archive:true,
    at:new Date(start+2000),goods:5000000,paid:5000000,buyerVerified:true,fullyPaid:true,fullyShipped:true}));
  const b=await buy(new Date(start+3000));
  await refund(removed,2);
  await refund(b,1);
  const buyerBalance=await balance(owner);
  assert.equal(buyerBalance,500+120+80);
  const decision={breeder:second,reason:'Проверено'};
  await manager.visit(path,decision,403);
  assert.equal(await balance(first),0);
  assert.equal(await balance(second),0);

  // The new program applies only to future purchases, even for a delayed decision.
  await one(`INSERT INTO level_versions(kind,starts_at,policy)
    SELECT kind,clock_timestamp(),jsonb_set(policy,'{tiers,1,family}','{"first":700,"from":1,"months":12,"rateBps":500}')
    FROM level_versions WHERE kind='breeder' ORDER BY starts_at DESC LIMIT 1`);
  await lead.visit(path,decision);
  assert.equal(await balance(second),500+25);
  const rates=await db.query(`SELECT rules->>'tier' AS tier,rules->>'rateBps' AS rate FROM led_credits
    WHERE inviter=$1 ORDER BY credited_at,order_id`,[second]);
  assert.deepEqual(rates.rows,[{tier:'Старт',rate:'100'},{tier:'Серебро',rate:'125'}]);
  await lead.visit(path,decision,409);
  await run(db=>led.qualify({db},b));
  assert.equal(await balance(second),525);
  assert.equal(await balance(owner),buyerBalance);
  assert.equal(await balance(first),0);
  await refund(a,2);
  assert.equal(await balance(second),500);
  await buy();
  assert.equal(await balance(second),500+200);

  // Removing this connection must not pay the fallback pet's breeder.
  await one(`WITH invite AS (
    INSERT INTO iam_invitations(token_hash,breeder_id,species,accepted_at,accepted_by)
    VALUES ('fixture',$2,'dog',now(),$1) RETURNING id)
    INSERT INTO iam_pets(owner_id,breeder_id,invitation_id) SELECT $1,$2,id FROM invite`,owner,first);
  const other=await report();
  const held=await buy();
  await lead.visit(other,{...decision,breeder:'none'});
  await run(db=>led.qualify({db},held));
  assert.equal(await balance(first),0);
  assert.equal(await balance(second),700);
  assert.equal((await one('SELECT inviter FROM led_credits WHERE order_id=$1',held.orderId)).inviter,null);
  assert.equal((await one('SELECT breeder_id FROM iam_attribution WHERE owner_id=$1',owner)).breeder_id,first);
  // Reconfirming the current primary link releases only this new case.
  const {pet_id:otherPet}=await one('SELECT pet_id FROM iam_attribution WHERE owner_id=$1',owner);
  const same=await report(otherPet);
  await buy();
  assert.equal(await balance(first),0);
  await lead.visit(same,{...decision,breeder:first});
  assert.equal(await balance(first),40);
  assert.equal(await balance(second),700);
});

test('AC-20-05 AC-20-07 AC-21-05 AC-21-07 · порог в заказе и 30 дней от московской годовщины 29 февраля',()=>{
  const fact=(ref,goods,at)=>({ref,at:new Date(at),goods,paid:goods,buyerVerified:true,fullyPaid:true,fullyShipped:true});
  const cutoff=Date.parse('2025-02-28T00:01:00+03:00');
  const deadline=cutoff+30*86400000;
  for(const kind of ['owner','breeder']){
    const policy=level.model(kind);
    const history=[fact('1',100000,'2024-02-29T00:01:00+03:00'),
      fact('2',policy.tiers[1].all.turnover-100000,'2025-01-01T00:00:00+03:00')];
    const check=now=>level.calculate(policy,{history,now:new Date(now),goods:115000,requested:'max',balance:500});
    assert.equal(check(cutoff-1).grace,null);
    for(const now of [cutoff,deadline-1]){
      const q=check(now);
      assert.deepEqual([+q.grace.until,q.grace.gap,q.current.name],[deadline,100000,'Серебро']);
      assert.deepEqual([q.protectedThreshold,q.redeem,q.earned],[true,150,40]);
    }
    const q=check(deadline);
    assert.deepEqual([q.grace,q.current.name,q.tier.name,q.redeem,q.earned],[null,'Старт','Серебро',150,40]);
  }
});
