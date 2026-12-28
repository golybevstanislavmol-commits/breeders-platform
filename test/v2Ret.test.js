const {test}=require('node:test');
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');
const calc=require('../src/services/v2/calc');
const level=require('../src/services/v2/level');
const led=require('../src/services/v2/led');
const api=()=>require('../src/services/v2/ret');
const desk='/manager/v2-returns';

test('RET-01..08 · контрольные примеры утверждённого плана',async()=>{
  const {request,decision,receipt,tranche,match,remainder,evidence,complete}=api();
  assert.equal((await request({}, {ordered:2,claimed:2,extra:1})).accepted,false);
  assert.equal((await decision({}, {role:'manager',operation:'approve'})).status,403);
  assert.equal((await receipt({}, {kind:'shortage',verified:true,approved:true})).needsReceipt,false);
  assert.equal((await tranche({}, {approved:910000,received:455000,paid:400000})).dueForControl,55000);
  assert.equal((await match({}, {manual:2,onec:1,unit:455000})).undisputed,455000);
  assert.equal((await remainder({}, {approvedUnits:2,receivedUnits:3})).newClaimUnits,1);
  assert.equal((await evidence({}, {operations:['a','b','a'],sameAmount:true})).distinct,2);
  assert.equal((await complete({}, {paid:true,dispute:true})).closed,false);
});

async function fixture(t,{bundleQty}={}){
  const {db,base,password,close}=await startLocal({iam:true,onBlocked(){assert.fail('Внешний запрос');}});
  t.after(close);
  const one=async(q,...args)=>(await db.query(q,args)).rows[0];
  let i=0;
  const hash=await require('bcryptjs').hash(password,4);
  async function actor(role){
    const phone='+7900000550'+(++i);
    const {id}=await one(`INSERT INTO users(phone,role,name,password_hash,referral_code)
      VALUES ($1,$2,'Человек',$3,$4) RETURNING id`,phone,role,hash,'RET-'+i);
    if(role==='breeder')await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,'owner','approved','invite')",id);
    let cookie='';
    const visit=async(path,b,status=200)=>{
      const r=await fetch(base+path,{redirect:'manual',headers:{origin:base,cookie},...(b&&{method:'POST',body:new URLSearchParams(b)})});
      cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie;
      const text=await r.text();
      if(status===null)return r.status;
    assert.equal(r.status,status,path+' '+text.slice(-160));
      return text;
    };
    await visit('/login',{phone,password},302);
    return {id,visit};
  }
  const manager=await actor('manager'),other=await actor('manager'),chief=await actor('lead_manager');
  const buyer=await actor('breeder'),stranger=await actor('breeder');
  const user={userId:buyer.id,kind:'owner'};
  await one("UPDATE users SET tg_chat_id=123456,email='buyer@example.invalid' WHERE id=$1",buyer.id);
  await one("INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,$2,'assigned','')",'u'+buyer.id,manager.id);
  async function tx(fn){
    await db.query('BEGIN');
    try{const result=await fn(db);await db.query('COMMIT');return result;}
    catch(e){await db.query('ROLLBACK');throw e;}
  }
  const item={id:45,sku:'AA',name:'Учебный',pack:'15 кг',qty:bundleQty||3,unit:bundleQty?15000:460000};
  const offer={id:1,title:'2+1',mode:'bundle',buy:2,free:1,repeat:5,mix:true,skus:['AA']};
  const q=calc.quote([item],bundleQty?[offer]:[]);
  const quote=await level.quote(db,{...user,goods:q.total,requested:bundleQty?0:150});
  const {lines,gross,discount,applied}=calc.points(q,quote.redeem,quote.earned);
  const {id}=await one(`INSERT INTO orders(user_id,items,total,address,details,points_used)
    VALUES ($1,$2,$3,'Скрыто',$4,$5) RETURNING id`,buyer.id,JSON.stringify(lines),quote.turnover/100,
    {gross,discount,applied},quote.redeem);
  await tx(db=>level.spend(db,{...user,quote,lines,orderId:id}));
  await tx(db=>led.qualify({db},{orderId:id,shipped:true,utPaid:true,paid:quote.turnover,ref:'UT-1',buyerVerified:true,revision:1,at:new Date()}));
  await one(`INSERT INTO ut_state(order_id,revision,ref,posted,shipped,paid,movements)
    SELECT id,edit_revision,'UT-1',true,true,$2,$3 FROM orders WHERE id=$1`,
    id,quote.turnover,JSON.stringify([{ref:'payment-1',bankId:'charge-001',method:'card',paid:quote.turnover}]));
  const pay=(unit,event,amount,extra={})=>tx(db=>api().payment(db,{source:'sber',orderId:id,orderRef:'UT-1',
    confirmed:true,origin:'charge-001',operation:event,event,unitId:unit,amount,at:new Date(),...extra}));
  const warehouse=(claim,qty,event)=>tx(db=>api().warehouse(db,{orderId:id,orderRef:'UT-1',claimId:claim,product:45,
    qty,event,at:new Date(),place:'Место',confirmed:true}));
  const path=desk+'/'+id,publicPath='/app/profile/orders/'+id+'/returns';
  const post=(u,b,status=303)=>u.visit(path,b,status);
  const ask=(qty,kind='physical')=>({operation:'request',qty45:qty,kind,reason:'Упаковка повреждена',
    method:'courier',place:'Пункт выдачи',when:'2026-11-04T15:00',verified:'1'});
  const manual=(claim,qty)=>({operation:'receipt',claim,qty,product:45,place:'Склад',receiver:'Работник склада',when:'2026-11-05T15:00',checked:'1'});
  return {db,one,manager,chief,other,buyer,stranger,user,id,path,publicPath,post,pay,ask,manual,warehouse};
}

test('RET-01 RET-02 RET-03 AC-12-07 AC-13-01 AC-13-08 AC-13-09 AC-13-12 AC-13-13 AC-13-16 AC-53-01 · доступ, конкуренция, пересмотр и недостача',async t=>{
  const {db,one,manager,other,chief,buyer,path,ask,post}=await fixture(t);
  await other.visit(path,null,403);
  await buyer.visit(path,null,403);
  await post(manager,{...ask(1),method:'warehouse',hours:''},422);
  await post(manager,{...ask(1),method:'warehouse',hours:'9–18'},422);
  await post(manager,{...ask(1,'shortage'),verified:''},422);
  await post(manager,ask(4),409);
  const b=ask(2,'shortage');
  assert.deepEqual((await Promise.all([post(manager,b,null),post(manager,b,null)])).sort(),[303,409]);
  assert.equal((await db.query('select from ret_claims')).rowCount,1);
  assert.equal((await api().signal(db,1)).blocked,false);
  const claim=1;
  await post(manager,{operation:'approve',claim},403);
  await post(chief,{operation:'reject',claim},422);
  await post(chief,{operation:'reject',claim,reason:'Уточните'});
  await post(manager,{operation:'resubmit',claim,reason:'Есть подтверждение'});
  await db.query("CREATE TEMP TABLE ops_goods(order_id int,line_id text,choice text,dispatched bool)");
  await db.query("INSERT INTO ops_goods VALUES(1,'sku-45','replace',true)");
  await assert.rejects(api().handle(db,{id:chief.id,role:'lead_manager'},1,{operation:'approve',claim}),{iamStatus:409});
  await post(chief,{operation:'approve',claim});
  await post(chief,{operation:'approve',claim},409);
  assert.equal((await db.query('select from ret_units where accepted_at is not null')).rowCount,2);
  assert.equal((await api().signal(db,1)).active,true);
  assert.equal((await one('select count(*)::int as n from ret_events where claim_id=1')).n,4);
  assert.equal((await db.query('select from led_refunds')).rowCount,0);
  assert.equal((await db.query('select from ret_payouts')).rowCount,0);
});

test('RET-03 RET-04 RET-05 RET-06 AC-13-14 AC-13-15 AC-13-17 AC-13-18 AC-13-19 AC-13-20 AC-13-21 AC-13-22 · ручной приём, сверка 1С и спор по части',async t=>{
  const {db,one,manager,chief,ask,manual,post,pay,warehouse}=await fixture(t);
  await post(manager,ask(2));
  await post(manager,manual(1,2),409);
  await post(chief,{operation:'approve',claim:1});
  await post(manager,manual(1,2));
  const keep={operation:'keep',claim:1,unit:2,reason:'Покупатель оставил товар'};
  await post(manager,keep,409);
  const first=await one('select * from ret_units where id=1');
  await warehouse(1,1,'r1');
  assert.equal((await one('select issue from ret_units where id=2')).issue,'shortfall');
  assert.equal(+(await one('select due_at from ret_units where id=1')).due_at,+first.due_at);
  await warehouse(1,2,'r2');
  await warehouse(1,2,'r2');
  assert.equal((await one('select issue from ret_units where id=2')).issue,null);
  await pay(1,'o1',455000);
  await db.query("update ret_units set due_at=now()-interval '1 day'");
  assert.match(await manager.visit(desk),/4.550/);
  await chief.visit(desk);
  await manager.visit(desk);
  assert.equal((await db.query('select from ret_alerts')).rowCount,1);
  await post(manager,keep,409);
  assert.equal((await one('SELECT due::int FROM ret_control WHERE id=2')).due,455000);
  assert.equal((await one('select status from ret_claims where id=1')).status,'approved');
  assert.equal((await db.query('select from ret_alerts where cleared_at is null')).rowCount,1);
  await pay(2,'o2',455000);
  assert.equal((await one('select status from ret_claims where id=1')).status,'closed');
  assert.equal((await db.query('select from ret_alerts where cleared_at is null')).rowCount,0);
});

test('RET-03 RET-06 AC-13-18 AC-13-22 · менеджер закрывает только непереданный остаток с причиной',async t=>{
  const {one,manager,chief,ask,post,pay,warehouse,path}=await fixture(t);
  await post(manager,ask(2));
  await post(chief,{operation:'approve',claim:1});
  await warehouse(1,1,'received');
  await pay(1,'payout',455000);
  const keep={operation:'keep',claim:1,unit:2,reason:'Покупатель оставил второй мешок'};
  assert.match(await manager.visit(path),/Покупатель оставил товар/);
  await post(manager,{...keep,reason:'  '},422);
  await post(manager,keep);
  await post(manager,keep,409);
  assert.equal((await one('SELECT status FROM ret_claims')).status,'closed');
  assert.equal((await one('SELECT kept FROM ret_units WHERE id=2')).kept,keep.reason);
  assert.deepEqual(await one('SELECT count(*)::int AS n,sum(amount)::int AS amount FROM ret_payouts'),{n:1,amount:455000});
});

test('RET-03 RET-05 AC-13-23 · сверх согласованной позиции нужна отдельная заявка',async t=>{
  const {one,manager,chief,ask,post,warehouse,path}=await fixture(t);
  await post(manager,ask(1));
  await post(chief,{operation:'approve',claim:1});
  await warehouse(1,2,'extra');
  assert.equal((await one('select status from ret_claims where parent=1')).status,'pending');
  assert.match(await chief.visit(path),/Учебный/);
});

test('RET-07 RET-08 AC-13-02 AC-13-03 AC-13-10 AC-13-11 AC-53-02 AC-53-03 AC-53-04 AC-53-05 · подтверждения источников, частичная выплата, баллы и закрытие',async t=>{
  const {db,one,manager,chief,buyer,stranger,user,publicPath,ask,post,pay}=await fixture(t);
  await post(manager,ask(3,'shortage'));
  await post(chief,{operation:'approve',claim:1});
  await pay(1,'a',400000);
  await pay(1,'a',400000,{source:'onec',event:'ut1'});
  await pay(1,'a',400000);
  assert.equal(Number((await one('select due from ret_control where id=1')).due),55000);
  assert.equal((await db.query('select from led_refunds')).rowCount,0);
  await pay(1,'b',55000);
  assert.equal((await db.query('select from led_refunds')).rowCount,1);
  await pay(2,'c',400000);
  await pay(2,'d',55000);
  assert.equal((await one('select restored from led_refunds order by id desc limit 1')).restored,100);
  await pay(3,'e',500000,{operation:null});
  assert.equal((await one('select issue from ret_units where id=3')).issue,'unmatched');
  await pay(3,'f',500000);
  assert.equal((await one('select issue from ret_units where id=3')).issue,'excess');
  assert.equal((await one('select status from ret_claims where id=1')).status,'approved');
  assert.equal((await db.query('select from ret_payouts')).rowCount,5);
  assert.equal((await db.query("select from v2_events where kind='refund'")).rowCount,5);
  assert.equal((await level.quote(db,user)).stats.turnover,455000);
  await stranger.visit(publicPath,null,403);
  const signal=await api().signal(db,1);
  assert.deepEqual([signal.blocked,signal.returned,signal.disputed],[true,1410000,true]);
  const text=await buyer.visit(publicPath);
  assert.match(text,/14.100/);
  assert.doesNotMatch(text,/Упаковка повреждена|Скрыто|charge-001/);
});

test('AC-54-01 AC-54-02 · в наборе 2+1 возврату подлежат две платные банки без скидки за подарок',async t=>{
  const {db,one,id,manager,chief,path,ask,post,pay}=await fixture(t,{bundleQty:3});
  assert.match(await manager.visit(path),/<input\b(?=[^>]*name="qty45")(?=[^>]*max="2")/);
  await post(manager,ask(3),409);
  await post(manager,ask(2,'shortage'));
  const {rows}=await db.query(`SELECT ordinal,cash::int,discount::int,points_share::int FROM ret_units
    WHERE order_id=$1 ORDER BY ordinal`,[id]);
  assert.deepEqual(rows,[1,2].map(ordinal=>({ordinal,cash:15000,discount:0,points_share:0})));
  await post(manager,{operation:'gift',claim:1,decision:'kept',reason:'Согласовано оставить подарок покупателю'});
  const gift=await one("SELECT id FROM ret_events WHERE claim_id=1 AND action='gift'");
  await post(chief,{operation:'approve',claim:1,giftEvent:gift.id});
  assert.equal((await one('SELECT sum(due)::int AS due FROM ret_control')).due,30000);
  assert.equal((await one('SELECT total FROM orders WHERE id=$1',id)).total,300);
  await assert.rejects(pay(3,'gift',15000),{iamStatus:422});
  for(const table of ['pay_attempts','ret_payouts','led_refunds']){
    assert.equal((await db.query('SELECT FROM '+table)).rowCount,0,table);
  }
});

test('AC-54-02 · согласование подарка до одобрения и новое решение после пересмотра',async t=>{
  const {one,manager,chief,other,ask,post,path}=await fixture(t,{bundleQty:3});
  await post(manager,ask(1));
  const claim=1,approve={operation:'approve',claim};
  const gift={operation:'gift',claim,decision:'kept',reason:'Согласовано оставить подарок'};
  const latest=()=>one("SELECT id,actor,info FROM ret_events WHERE claim_id=$1 AND action='gift' ORDER BY id DESC LIMIT 1",claim);
  await post(chief,approve,409);
  await post(other,gift,403);
  await post(manager,{operation:'gift',claim,reason:gift.reason},422);
  await post(manager,{...gift,decision:'charge'},422);
  await post(manager,{operation:'gift',claim,decision:'kept'},422);
  await post(manager,{...gift,reason:'  '},422);
  assert.equal(await latest(),undefined);
  await post(manager,gift);
  const first=await latest();
  assert.equal(first.actor,manager.id);
  assert.equal(first.info.decision,'kept');
  assert.equal(first.info.reason,gift.reason);
  await post(chief,approve,409);
  await post(chief,{operation:'reject',claim,reason:'Уточнить решение по подарку'});
  await post(manager,{operation:'resubmit',claim,reason:'Покупатель передаст банку курьеру'});
  await post(chief,{...approve,giftEvent:first.id},409);
  await post(chief,{...gift,decision:'returned',reason:'Согласовано вернуть банку'});
  const last=await latest();
  assert.equal(last.actor,chief.id);
  assert.equal(last.info.decision,'returned');
  assert.notEqual(last.id,first.id);
  await post(chief,{...approve,giftEvent:first.id},409);
  assert.match(await chief.visit(path),new RegExp('name="giftEvent" value="'+last.id+'"'));
  await post(chief,{...approve,giftEvent:last.id});
  assert.deepEqual(await one('SELECT status,total::int FROM ret_claims WHERE id=$1',claim),{status:'approved',total:15000});
});

test('AC-54-02 · из четырёх банок вернули одну, условие 2+1 сохранилось',async t=>{
  const {one,manager,chief,ask,post}=await fixture(t,{bundleQty:4});
  await post(manager,ask(1));
  await post(chief,{operation:'approve',claim:1});
  assert.equal(await one("SELECT FROM ret_events WHERE action='gift'"),undefined);
  assert.deepEqual(await one('SELECT status,total::int FROM ret_claims WHERE id=1'),{status:'approved',total:15000});
});

test('RET-07 AC-13-03 AC-53-04 · повтор номера подтверждения с другой суммой или упаковкой требует сверки',async t=>{
  const {one,manager,chief,ask,post,pay}=await fixture(t);
  await post(manager,ask(2,'shortage'));
  await post(chief,{operation:'approve',claim:1});
  await pay(1,'a',400000);
  assert.equal((await pay(1,'a',400000)).duplicate,true);
  assert.equal((await pay(1,'a',55000)).issue,'conflict');
  assert.equal((await pay(2,'a',400000)).issue,'conflict');
  assert.equal((await one('SELECT count(*)::int AS n FROM ret_payouts')).n,1);
  assert.equal((await one("SELECT count(*)::int AS n FROM ret_units WHERE issue='conflict'")).n,2);
  assert.equal(await one('SELECT FROM led_refunds'),undefined);
});

test('RET-07 AC-13-03 AC-53-03 · пробелы и регистр UUID двух источников не удваивают выплату',async t=>{
  const {one,manager,chief,ask,post,pay}=await fixture(t);
  await post(manager,ask(1,'shortage'));
  await post(chief,{operation:'approve',claim:1});
  const op='c0e4bcf7-451f-4ad0-87d7-4353e8905e42';
  await pay(1,op,220000);
  assert.equal((await pay(1,'UT1',220000,{source:'onec',operation:' '+op+' '})).duplicate,true);
  assert.equal((await pay(1,'UT2',220000,{source:'onec',operation:op.toUpperCase()})).duplicate,true);
  assert.equal((await one('SELECT count(*)::int AS n FROM ret_payouts')).n,1);
  assert.equal(Number((await one('SELECT due FROM ret_control')).due),235000);
  assert.equal(await one('SELECT FROM led_refunds'),undefined);
});

test('RET-05 AC-13-19 AC-53-05 · уменьшение принятого количества в 1С приостанавливает только спорную часть',async t=>{
  const {db,id,one,manager,chief,ask,post,pay,warehouse}=await fixture(t);
  await post(manager,ask(2));
  await post(chief,{operation:'approve',claim:1});
  await warehouse(1,2,'receipt1');
  const date=(await one('SELECT due_at FROM ret_units WHERE id=2')).due_at;
  assert.deepEqual((await warehouse(1,1,'receipt2')).disputed,[2]);
  assert.equal((await one('SELECT issue FROM ret_units WHERE id=2')).issue,'shortfall');
  await pay(1,'paid',455000);
  assert.equal((await one('SELECT status FROM ret_claims')).status,'approved');
  assert.equal((await one('SELECT restored FROM led_refunds')).restored,50);
  await warehouse(1,2,'receipt3');
  const next=await one('SELECT issue,due_at FROM ret_units WHERE id=2');
  assert.equal(next.issue,null);assert.equal(+next.due_at,+date);
  const late=await api().warehouse(db,{orderId:id,orderRef:'UT-1',claimId:1,product:45,qty:1,
    event:'older',at:new Date(Date.now()-86400000),place:'Место',confirmed:true});
  assert.equal(late.stale,true);
  assert.equal((await one('SELECT issue FROM ret_units WHERE id=2')).issue,null);
});
