'use strict';
const {ref}=require('../../onec/identity');
const ut=require('./ut');

// Called under the order lock. Append only missing confirmations, never
// replace existing cash, transfers or withdrawn movements in the simulator.
module.exports=async function reflectPayment(db,o,state){
 const conflict={ok:false,issue:'settlement'};
 if(o.details.payment!=='online'||o.status!=='confirmed'||!state?.posted||state.issue||
    state.order_id!==o.id||state.revision!==o.edit_revision||!state.ref)return conflict;
 const remote=await ut.one(db,`SELECT payments,bills FROM ut_sandbox
   WHERE order_id=$1 AND revision=$2 FOR UPDATE`,[o.id,state.revision]);
 if(!Array.isArray(remote?.payments))return conflict;
 const {rows}=await db.query(`SELECT a.amount,a.merchant_number,a.status,s.bank_id,s.status fact,
   s.amount actual,s.merchant_number registered FROM pay_attempts a
   LEFT JOIN pay_sandbox s ON s.attempt_id=a.id WHERE a.order_id=$1 ORDER BY a.id`,[o.id]);
 const confirmed=new Map();
 for(const r of rows){
   if(!ref(r.bank_id)||r.amount!==r.actual||r.merchant_number!==r.registered||
      r.fact==='unknown'||r.status==='paid'&&r.fact!=='paid')return conflict;
   if(r.fact==='paid')confirmed.set(r.bank_id,Number(r.amount));
 }
 if(!confirmed.size)return {ok:false,issue:'no_payment'};
 const payments=remote.payments;
 const doc={...state,code:remote.bills[0]?.code};
 const existing=ut.money(doc,payments);
 if(existing.manual||existing.records.some(r=>r.method==='card'&&confirmed.get(r.bankId)!==r.paid))return conflict;
 const additions=[];
 for(const [bankId,paid] of confirmed){
   const key='B-'+bankId;
   const matches=payments.filter(r=>r.ref===key||ref(r.bankId)===bankId);
   if(matches.some(r=>r.posted!==true||r.method!=='card'||ref(r.bankId)!==bankId||r.paid!==paid||
      r.orderRef!==state.ref))return conflict;
   if(!matches.length)additions.push({ref:key,bankId,paid,orderRef:state.ref,method:'card',posted:true});
 }
 if(!additions.length)return {ok:true};
 const {rowCount}=await db.query(`UPDATE ut_sandbox SET payments=payments||$3::jsonb
   WHERE order_id=$1 AND revision=$2 AND payments=$4::jsonb`,
   [o.id,state.revision,JSON.stringify(additions),JSON.stringify(payments)]);
 return rowCount?{ok:true}:conflict;
};
