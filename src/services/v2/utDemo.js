'use strict';
const ut=require('./ut');
const pay=require('./pay');
async function change(db,{id,revision,incidentRev,action,actor}){
 if(typeof incidentRev!=='string'||!/^(0|[1-9]\d{0,8})$/.test(incidentRev))return {status:422};
 const order=await ut.load(db,id);
 const start=action==='simulatePrice';
 if(!order?.details.kind||order.status!=='confirmed'||order.edit_revision!==revision||
   !await pay.allowed(db,'ut_dispatch'))return {status:409};
 const prior=await ut.state(db,id);
 const old=await ut.one(db,'SELECT * FROM ut_demo_incident WHERE order_id=$1 FOR UPDATE',[id]);
 if(!prior?.posted||prior.revision!==revision||(old?.generation||0)!==Number(incidentRev)||
    start&&(prior.issue||prior.shipped||Number(prior.paid)||old?.active)||
    !start&&(!old?.active||old.revision!==revision))return {status:409};
 if(start&&await ut.one(db,`SELECT 1 FROM pay_attempts a JOIN pay_sandbox s ON s.attempt_id=a.id
    WHERE a.order_id=$1 AND (a.status IN ('paid','review') OR s.status IN ('paid','unknown'))`,[id]))return {status:409};
 const generation=Number(incidentRev)+1;
 await db.query(`INSERT INTO ut_demo_incident(order_id,revision,generation,active,actor)
   VALUES ($1,$2,$3,$4,$5) ON CONFLICT(order_id) DO UPDATE SET
   revision=$2,generation=$3,active=$4,actor=$5`,[id,revision,generation,start,actor]);
 const cfg=order.details.feeCents?await require('./sandbox').configuration(db,id,revision):ut.simulation;
 const result=await ut.reconcile(db,id,cfg);
 await ut.event(db,id,'simulation','price-'+generation,{actor,action});
 await pay.sync(db,id,{register:false});
 return {ok:start?result.issue==='mismatch':result.ok,issue:result.issue};
}
async function receipt(db,o,state,transfer){
 const id=o.id,revision=o.edit_revision;
 if(transfer?o.details.payment!=='qr_cash':o.details.payment!=='qr_cash'&&o.details.collectMoney!==true)
   return {ok:false,issue:'action'};
 const remote=await ut.one(db,`SELECT * FROM ut_sandbox WHERE order_id=$1 AND revision=$2 FOR UPDATE`,[id,revision]);
 if(!remote||!state.posted||!Array.isArray(remote.payments))return {ok:false,issue:'settlement'};
 const ref=(transfer?'QR-':'C-')+id+(revision===1?'':'-'+revision);
 const paid=Math.round(o.total*100)-Number(state.paid);
 if(!Number.isSafeInteger(paid)||paid<=0||remote.payments.some(r=>r.ref===ref)||
   await ut.one(db,'SELECT 1 FROM ut_payment_keys WHERE payment_key=$1',['ref:'+ref]))return {ok:false,issue:'settlement'};
 const row={ref,paid,posted:true,orderRef:state.ref,method:transfer?'transfer':'cash'};
 if(transfer){
   Object.assign(row,{bill:state.bill,code:remote.bills[0].code,purpose:'Оплата по заказу клиента №'+state.number});
   if(ut.money({...state,code:row.code},[row]).manual)return {ok:false,issue:'settlement'};
 }
 await db.query('UPDATE ut_sandbox SET payments=payments||$2::jsonb WHERE order_id=$1',[id,JSON.stringify([row])]);
 return {ok:true};
}
// The demo models one incoming transfer against an existing bill. No bank
// attempt or link is created. Replays are serialized under the order lock.
async function partialPayment(db,{id,revision,paymentSeq,amount,actor}){
 if(!require('../../config').iamEnabled())return {status:403};
 const invalid={status:422,issue:'partial_amount'};
 const denied={status:409,issue:'partial_unavailable'};
 const match=typeof amount==='string'&&/^(0|[1-9]\d{0,9})(?:[.,](\d{1,2}))?$/.exec(amount);
 if(!match)return invalid;
 const paid=Number(match[1])*100+Number((match[2]||'').padEnd(2,'0'));
 if(!Number.isSafeInteger(paid)||paid<=0)return invalid;
 const o=await ut.load(db,id),s=await ut.state(db,id);
 if(!o||o.edit_revision!==revision||!s||s.sequence!==paymentSeq||
    !await ut.one(db,"SELECT FROM ut_queue WHERE order_id=$1 AND revision=$2 AND state='accepted' FOR UPDATE",[id,revision]))return denied;
 const proof=await require('./opsPayment').beforePayment(db,o,s);
 if(proof.reason||proof.paid!==0||await require('./pointHold').held(db,o.details))return denied;
 if(paid>=proof.due)return invalid;
 const remote=await ut.one(db,'SELECT bills FROM ut_sandbox WHERE order_id=$1 AND revision=$2 FOR UPDATE',[id,revision]);
 const ref='TEST-PARTIAL-'+id,code=remote?.bills?.[0]?.code;
 const row={ref,posted:true,method:'transfer',paid,orderRef:s.ref,bill:s.bill,code,
   purpose:'Оплата по заказу клиента №'+s.number};
 if(ut.money({...s,code},[row]).manual||await ut.one(db,'SELECT FROM ut_payment_keys WHERE payment_key=$1',['ref:'+ref]))return denied;
 const cfg=o.details.feeCents?await require('./sandbox').configuration(db,id,revision):ut.simulation;
 await db.query('SAVEPOINT partial_payment');
 const {rowCount}=await db.query(`UPDATE ut_sandbox SET payments=$3 WHERE order_id=$1 AND revision=$2
   AND payments='[]' AND packages='[]'`,[id,revision,JSON.stringify([row])]);
 const updated=rowCount&&await ut.reconcile(db,id,cfg);
 const after=updated?.ok&&await require('./opsPayment').beforePayment(db,o,updated.current);
 if(!after||after.reason||after.paid!==paid||after.total!==proof.total||updated.current.bill!==s.bill||
    updated.current.ref!==s.ref||after.due!==proof.due-paid){
   await db.query('ROLLBACK TO SAVEPOINT partial_payment');
   await db.query('RELEASE SAVEPOINT partial_payment');
   return denied;
 }
 await ut.event(db,id,'simulation','partialPayment',{actor,action:'partialPayment',paid,due:after.due});
 await db.query('RELEASE SAVEPOINT partial_payment');
 return {ok:true};
}
module.exports={change,receipt,partialPayment};
