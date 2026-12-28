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
module.exports={change,receipt};
