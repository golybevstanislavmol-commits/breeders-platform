'use strict';

// Only the opted-in local runner or the validated v2 preview can create
// synthetic evidence. No external transport, arbitrary amount or source key.
const {iamEnabled}=require('../../config');
const ut=require('./ut');
const ret=require('./ret');
const {charges,allocated}=require('./returnPayments');
const {allowed}=require('./pay');
const {stop}=require('./crmCalendar');
const check=ok=>{if(!ok)stop(409,'Обновите заказ и проверьте тестовый обмен.');};
const enabled=u=>u.is_admin&&iamEnabled();

async function options(db,u,data){
  if(!enabled(u))return null;
  const s=await ut.one(db,`SELECT s.revision,s.sequence,s.ref,s.movements,s.paid FROM ut_state s
    JOIN orders o ON o.id=s.order_id AND o.edit_revision=s.revision
    JOIN led_credits l ON l.order_id=o.id AND l.ref=s.ref
    JOIN ut_sandbox d ON d.order_id=o.id AND d.revision=s.revision
    WHERE o.id=$1 AND o.status='confirmed' AND o.details->>'version'='2'
      AND s.posted AND s.shipped AND s.issue IS NULL AND s.paid>=round(o.total*100)
      AND d.documents->0->>'company'='LL-TEST' AND s.ref='TEST-UT-'||o.id`,[data.id]);
  if(!s)return null;
  const actions=[];
  const active=new Map(data.claims.filter(c=>c.status==='approved').map(c=>[c.id,c]));
  const counts=new Map();
  // Offer each source separately. The amount and identifiers stay server-side.
  const book=charges(s.movements,s.paid);
  const available=await allocated(db,data.id,book);
  const split=book?.list.length>1;
  for(const unit of data.items){
    if(unit.kept||unit.voided)continue;
    const claim=active.get(unit.claim_id);
    if(!claim)continue;
    const key=claim.id+':'+unit.product;
    if(claim.kind==='physical'&&!claim.pointHeld&&!unit.external&&(!unit.issue||unit.issue==='shortfall')&&!counts.has(key)){
      counts.set(key,unit);
    }
    if(!unit.accepted_at||unit.issue||!Number(unit.due)||!available)continue;
    const due=Number(unit.due);
    for(const payment of book.list){
      const amount=split?Math.min(payment.available,due):due;
      if(amount<=0)continue;
      const part={unit,payment};
      if(amount>1&&!Number(unit.paid))actions.push({...part,op:'demoPartial',amount:Math.floor(amount/2)});
      actions.push({...part,op:'demoSettle',amount});
      if(!split||payment.available>=due+100)actions.push({...part,op:'demoExcess',amount:due+100});
    }
  }
  for(const unit of counts.values()){
    const seen=data.items.filter(v=>v.claim_id===unit.claim_id&&v.product===unit.product&&v.external&&!v.kept&&!v.voided).length;
    actions.push({op:'demoReceive',unit,qty:seen+1});
  }
  // Retry the same operation through a second source, with a new event key.
  if(book?.list.some(p=>p.bankId)){
    const {rows}=await db.query(`SELECT p.* FROM ret_payouts p JOIN ret_units t ON t.id=p.unit_id
      WHERE t.order_id=$1 AND p.operation LIKE 'DEMO-RET-%'
        AND NOT EXISTS(SELECT FROM ret_sources s WHERE s.source='onec' AND s.event='UT-'||p.operation)
      ORDER BY p.id DESC`,[data.id]);
    const units=new Map(data.items.map(t=>[t.id,t]));
    for(const prior of rows){
      const payment=book.find(prior.origin);
      if(payment?.bankId&&units.has(prior.unit_id))actions.push({op:'demoMirror',unit:units.get(prior.unit_id),amount:Number(prior.amount),prior,payment});
    }
  }
  return {...s,actions,split,review:!available};
}

async function apply(db,u,id,b){
  if(!enabled(u))stop(403,'Тестовый обмен доступен администратору.');
  if(!/^[1-9]\d{0,9}$/.test(id)||Number(id)>2147483647)stop(404,'Заказ не найден.');
  const fields=['operation','orderRevision','utSequence','returnVersion','unit','claim','movement','payout'];
  if(Object.keys(b).some(k=>!fields.includes(k)))stop(422,'Недопустимые параметры имитации.');
  // Obtain the same locks in the same order as the scheduled reconciliation.
  const order=await ut.load(db,Number(id));
  check(order&&b.orderRevision===String(order.edit_revision)&&await allowed(db,'ut_dispatch'));
  check(await ut.one(db,'SELECT FROM led_credits WHERE order_id=$1 FOR UPDATE',[order.id]));
  const data=await ret.card(db,u,id);
  check(b.returnVersion===String(data.version));
  const plan=await options(db,u,data);
  check(plan&&String(plan.sequence)===b.utSequence);
  const action=plan.actions.find(a=>a.op===b.operation&&String(a.unit.id)===b.unit&&String(a.unit.claim_id)===b.claim&&
    (a.payment?String(a.payment.number):undefined)===b.movement&&
    (a.prior?String(a.prior.id):undefined)===b.payout);
  check(action);
  const cfg=order.details.feeCents?await require('./sandbox').configuration(db,order.id,order.edit_revision):ut.simulation;
  const result=await ut.reconcile(db,order.id,cfg);
  check(result.ok&&result.current.sequence===plan.sequence);
  const {unit,prior,amount,op,qty}=action;
  const key='DEMO-RET-'+data.id+'-'+data.version;
  const h={orderId:data.id,orderRef:plan.ref,confirmed:true,at:new Date()};
  if(op==='demoReceive'){
    const r=await ret.warehouse(db,{...h,claimId:unit.claim_id,product:unit.product,qty,event:key,place:'Тестовый склад'});
    check(r.confirmed?.includes(unit.id));
  }else{
    const payment=action.payment;
    const r=await ret.payment(db,{...h,unitId:unit.id,amount,source:prior||!payment.bankId?'onec':'sber',
      origin:prior?.origin||payment.origin,operation:prior?.operation||key,
      event:prior?'UT-'+prior.operation:key});
    check(prior?r.duplicate:r.accepted);
  }
  await db.query("INSERT INTO ret_events(claim_id,actor,action,info) VALUES ($1,$2,'simulation',$3)",
    [unit.claim_id,u.id,{unit:unit.id,op,qty}]);
}

module.exports={options,apply};
