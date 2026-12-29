'use strict';
const {ref}=require('../../onec/identity');
const {event,load,state,one,currentSnapshot}=require('./ut');
const reviewPayment=require('./payCases');
const cents=n=>Number.isSafeInteger(n)&&n>=0;
const number=(base,n)=>n?base+'/'+n:base;
function expiry(at){
 const date=new Date(+new Date(at)+10800000);
 return new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth(),date.getUTCDate()+8)-10800000-1);
}
function balance(ctx,{total,paid}){
 if(!cents(total)||!cents(paid))throw Error('PAY_AMOUNT_RANGE');
 return {total,paid,due:Math.max(0,total-paid),over:Math.max(0,paid-total)};
}
function eligibility(ctx,x){
 const b=balance(ctx,x);
 return {...b,canPay:!!(b.due&&x.goodsCovered&&x.posted&&!x.cancelled&&!x.manual&&x.invoice===b.total&&
  x.revision>0&&x.invoiceRevision===x.revision)};
}
function launch(ctx,{verifiedOwner,covered,canPay}){return {redirect:!!(verifiedOwner&&covered&&canPay)};}
function renew(ctx,{expired,verifiedUnpaid,used,cancelled}){
 return {renewals:Number(!!expired&&!!verifiedUnpaid&&!used&&!cancelled)};
}
function anomaly(ctx,{cancelled,bankIds}){return {cases:cancelled?new Set(bankIds).size:0};}
function poll(ctx,{bank,matched}){
 const state=bank==='paid'?'paid':bank==='pending'&&matched?'pending':'review';
 return {state,canPay:state==='pending'};
}
function combine(movements,bank){
 let manual=false,paid=0;
 const confirmed=new Map();
 for(const x of [...movements,...bank]){
  const n=x.paid??x.amount;
  if(!cents(n)){manual=true;continue;}
  if(x.bankId){
    const key=ref(x.bankId)||x.bankId;
    if(confirmed.has(key)){if(confirmed.get(key)!==n)manual=true;continue;}
    confirmed.set(key,n);
  }
  paid+=n;
 }
 return {paid,manual};
}
async function allowed(db,name){
 const row=await one(db,'SELECT enabled FROM v2_controls WHERE name=$1 FOR SHARE',[name]);
 return row?.enabled===true;
}
async function inspect(db,o,at){
 const {rows}=await db.query(`SELECT a.*,s.bank_id,s.status fact,s.amount actual,s.merchant_number registered
  FROM pay_attempts a JOIN pay_sandbox s ON a.id=s.attempt_id WHERE order_id=$1 ORDER BY a.id FOR UPDATE`,[o.id]);
 const bank=[];
 const size=await one(db,'SELECT count(*)::int n FROM pay_attempts WHERE order_id=$1',[o.id]);
 let conflict=size.n!==rows.length;
 for(const r of rows){
   const valid=r.registered===r.merchant_number&&r.actual===r.amount;
   const status=!valid||r.fact==='unknown'||r.status==='paid'&&r.fact!=='paid'?'review':
    r.fact==='pending'&&at>=r.until_at?'expired':r.fact;
   if(status==='review')conflict=true;
   if(status==='paid'||r.status==='paid'){
     bank.push({bankId:r.bank_id,amount:Number(r.amount)});
     await event(db,o.id,'bank_paid',r.bank_id,{paid:Number(r.amount)});
     if(o.status==='cancelled'&&r.status!=='paid')await event(db,o.id,'late_payment',r.bank_id,{paid:Number(r.amount)});
   }
   if(status==='expired'&&r.fact==='pending')await db.query("UPDATE pay_sandbox SET status='expired' WHERE attempt_id=$1",[r.id]);
   if(r.status!=='paid')r.status=status;
   await db.query('UPDATE pay_attempts SET status=$2,checked_at=$3 WHERE id=$1',[r.id,r.status,at]);
 }
 // Only acknowledge the rows locked above. A concurrent correction will
 // requeue its attempt after this transaction completes.
 if(rows.length)await db.query('UPDATE pay_sandbox SET bank_dirty=false WHERE bank_dirty AND attempt_id=ANY($1::int[])',
   [rows.map(r=>r.id)]);
 return {rows,bank,conflict};
}
async function sync(db,id,{at=new Date(),extend=false,register=true,requireSnapshot=false}={}){
 const o=await load(db,id);
 if(!o||o.details.payment!=='online'||!o.details.kind)return null;
 const ut=await state(db,id);
 const {rows,bank,conflict}=await inspect(db,o,at);
 const {paid,manual}=combine(ut?.movements||[],bank);
 const total=Math.round(Number(o.total)*100);
 const cancelled=o.status==='cancelled';
 const refunds=await require('./ret').signal(db,id);
 const stale=!cancelled&&ut?.posted&&!ut.issue&&ut.revision===o.edit_revision&&
   (requireSnapshot||ut.last_snapshot)&&!await currentSnapshot(db,o,ut);
 const review=!!(manual||conflict||ut?.issue||refunds.disputed||stale);
 const b=eligibility({}, {total,paid,cancelled,manual:review||refunds.blocked,invoice:Number(ut?.bill_total),
  posted:o.status==='confirmed'&&o.approval===o.edit_revision&&ut?.posted,goodsCovered:ut?.covered,
  revision:o.edit_revision,invoiceRevision:ut?.revision});
 // A merchandise refund does not settle a duplicate bank charge. Keep both
 // amounts visible, and never use a refund to reopen a payment link.
 const refundState=refunds.returned>=paid?'refunded':'partial';
 const result={...b,review,returned:refunds.returned,bankPaid:bank.length>0,canPay:false,overpaid:b.over,siteNumber:String(id),registered:false,
  utNumber:ut?.posted?ut.number?.split('-').at(-1).replace(/^0+(?=\d)/,''):null,
  state:cancelled?'cancelled':review?'review':b.over?'overpaid':refunds.returned?refundState:!b.due?'paid':'waiting'};
 if(!stale&&b.over)await event(db,id,'overpaid',paid+':'+total,{over:b.over});
 await reviewPayment(db,o,result,bank);
 if(stale)return {...result,sourceChanged:true};
 if(review)await event(db,id,'payment_review',o.edit_revision,{});
 const pending=rows.find(r=>r.status==='pending');
 // In the simulator closing the previous form before reissue is atomic.
 // An ambiguous response must never become permission to create a new form.
 if(pending&&!review&&(!b.canPay||Number(pending.amount)!==b.due||pending.revision!==o.edit_revision)){
   await db.query("UPDATE pay_sandbox SET status='closed' WHERE attempt_id=$1 AND status='pending'",[pending.id]);
   await db.query("UPDATE pay_attempts SET status='closed' WHERE id=$1",[pending.id]);
   pending.status='closed';
 }
 if(!b.canPay)return result;
 const last=rows.at(-1);
 let current=pending?.status==='pending'?pending:null;
 const expired=last?.status==='expired';
 const renewable=renew({},{expired,verifiedUnpaid:!review,used:rows.some(r=>r.renewed),cancelled}).renewals===1;
 if(expired&&!(renewable&&extend))return {...result,state:'expired',renewable};
 if(!current){
   if(extend&&!expired)return result;
   if(!register||!await allowed(db,'payment_registration'))return result;
   const merchant=number(ut.number,rows.length);
   current=await one(db,`INSERT INTO pay_attempts(order_id,revision,merchant_number,status,amount,until_at,renewed,created_at)
     VALUES ($1,$2,$3,'pending',$4,$5,$6,$7) RETURNING *`,
     [id,o.edit_revision,merchant,b.due,expiry(at),!!expired,at]);
   await db.query('INSERT INTO pay_sandbox(attempt_id,amount,merchant_number) VALUES($1,$2,$3)',[current.id,b.due,merchant]);
   await event(db,id,'payment_ready',current.id,{due:b.due,expires:current.until_at});
   if(expired)result.extended=true;
 }
 return {...result,registered:true,canPay:true,state:'pending',ticket:current.ticket,expires:current.until_at};
}
module.exports={number,expiry,balance,eligibility,launch,renew,anomaly,poll,combine,sync,allowed};
