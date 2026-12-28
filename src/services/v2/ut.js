'use strict';
const {ref,zero}=require('../../onec/identity');
const {isDeepStrictEqual:same}=require('node:util');
const {createHash}=require('node:crypto');
const difference=require('./orderDifference');
const cents=n=>Number.isSafeInteger(n)&&n>=0;
const suffix=number=>String(number||'').match(/(?:^|-)(\d+)$/)?.[1].replace(/^0+(?=\d)/,'');
const gate=async(ctx,o)=>({jobs:Number(o.status==='confirmed'&&o.approval>0&&o.approval===o.edit_revision)});
function deliveryItem(ctx,{goods,delivery,serviceMapped}){
 return {send:cents(goods)&&cents(delivery)&&(!delivery||!!serviceMapped)&&cents(goods+delivery),total:goods+delivery};
}
function payload(order,cfg){
 const {items,details:d,id,edit_revision:revision}=order;
 if(!items?.length || !cfg.company || !d.warehouse || !Number.isSafeInteger(revision) ||
  items.some(x=>!x.sku||!Number.isSafeInteger(x.qty)||x.qty<1||!cents(x.cash)||!x.id))return {send:false};
 const goods=items.reduce((s,x)=>s+x.cash,0);
 const service=cfg.verified===true && ref(cfg.service);
 const {send,total}=deliveryItem({}, {goods,delivery:d.feeCents,serviceMapped:service});
 if(!send||total!==Math.round(Number(order.total)*100))return {send:false};
 const lines=items.map(x=>({id:x.id,sku:x.sku,qty:x.qty,cash:x.cash,lineId:x.lineId||String(x.id)}));
 if(d.feeCents)lines.push({service,qty:1,cash:d.feeCents});
 return {send:true,company:cfg.company,key:'LL-'+id,revision,items:lines,total,warehouse:d.warehouse,
  date:d.date||null,method:d.method||null,payment:d.paymentForm??null};
}
function send(ctx,{remote,retries}){
 return {additionalCreates:Number(remote==='not_sent'&&!retries)};
}
function recover(doc,matches,bills){
 const [r]=matches,[b]=bills;
 if(!doc.send||matches.length!==1||bills.length!==1||!r?.ref||r.posted!==true||!b?.ref||b.posted!==true||
  !suffix(r.number)||b.orderRef!==r.ref||!same(r.items,doc.items)||
  ['key','company','revision','total','warehouse','method','payment','date'].some(k=>r[k]!==doc[k])||
  ['company','revision','total'].some(k=>b[k]!==doc[k]))return {ok:false};
 return {ok:true,ref:r.ref,bill:b.ref,code:b.code,number:r.number};
}
function accepted(ctx,{site,number,posted}){
 const n=posted&&suffix(number);
 return {label:'Заказ № '+site+(n?' — '+n:'')};
}
function changes(ctx,{initial,changes}){
 if(!changes.length)return {showDiff:false};
 const last=changes.at(-1);
 if(typeof initial==='number')return {showDiff:initial!==last};
 return difference.compare(initial,last);
}
function coverage(ctx,{required,posted}){
 return {publishReady:Number.isSafeInteger(required)&&required>0&&posted===required};
}
function stock(order,rows){
 const blocked={ready:false,shipped:false,covered:false};
 const required=new Map(),actual=new Map(),seen=new Set();
 for(const x of order.items)required.set(x.id,(required.get(x.id)||0)+x.qty);
 for(const x of rows){
  const key=JSON.stringify([x.id,x.series]);
  if(x.posted!==true||!x.series||x.warehouse!==order.details.warehouse||x.revision!==order.edit_revision||
     seen.has(key)||!Number.isSafeInteger(x.qty)||x.qty<=0||!required.has(x.id)||
     !['assembling','ready','shipped'].includes(x.stage))return blocked;
  seen.add(key);actual.set(x.id,(actual.get(x.id)||0)+x.qty);
 }
 if(!rows.length||!same(required,actual))return blocked;
 return {covered:true,ready:rows.every(x=>x.stage==='ready'),shipped:rows.every(x=>x.stage==='shipped')};
}
function settlement(ctx,{onlyAmount,codeMatch,purposeMatch}){
 return {manual:!!onlyAmount||!codeMatch||!purposeMatch};
}
const validId=value=>typeof value==='string'&&value!==''&&value===value.trim()&&value!==zero;
function money(doc,rows){
 const records=new Map(),bankIds=new Set();
 let paid=0,manual=false;
 for(const raw of rows){
  if(raw?.posted===false)continue;
  if(raw?.posted!==true){manual=true;continue;}
  const row={...raw,ref:ref(raw.ref)||raw.ref,bankId:ref(raw.bankId)||raw.bankId};
  if(records.has(row.ref)){if(!same(records.get(row.ref),row))manual=true;continue;}
  const numbers=[...String(row.purpose).matchAll(/(?:^|[^А-ЯA-Z\d])(?:00)?УТ-0*(\d+)(?!\d)/giu)].map(m=>m[1]);
  const transfer=row.method==='transfer' && settlement({},{
   codeMatch:doc.code&&row.code===doc.code,purposeMatch:numbers.length===1&&numbers[0]===suffix(doc.number)}).manual;
  if(!validId(row.ref)||!row.orderRef||row.orderRef!==doc.ref||!cents(row.paid)||!row.paid||transfer||
     !['transfer','card','cash'].includes(row.method) || row.method==='transfer'&&row.bill!==doc.bill ||
     row.method!=='card'&&row.bankId ||
     row.method==='card'&&(!validId(row.bankId)||bankIds.has(row.bankId))){
    manual=true;continue;
  }
  records.set(row.ref,row);
  if(row.method==='card')bankIds.add(row.bankId);
  paid+=row.paid;
 }
 if(!cents(paid))throw Error('UT_AMOUNT_RANGE');
 return {manual,paid,records:[...records.values()].map(({ref,bankId,method,paid})=>({ref,bankId,method,paid}))};
}
function paymentKeys(r){
 return r.bankId?['ref:'+r.ref,'bank:'+r.bankId]:['ref:'+r.ref];
}
// Reserve in a consistent order across transactions. A concurrent INSERT may
// have had to wait for another order, so read ownership in a fresh statement.
async function claimPayments(db,id,records){
 if(!records.length)return records;
 const keys=records.flatMap(paymentKeys);
 const {rows:added}=await db.query(`INSERT INTO ut_payment_keys(payment_key,order_id)
   SELECT k,$1 FROM unnest($2::text[]) k ORDER BY k
   ON CONFLICT DO NOTHING RETURNING payment_key`,[id,keys]);
 const {rows}=await db.query(`SELECT payment_key FROM ut_payment_keys
   WHERE order_id=$1 AND payment_key=ANY($2::text[])`,[id,keys]);
 const owned=new Set(rows.map(r=>r.payment_key));
 const accepted=records.filter(r=>paymentKeys(r).every(k=>owned.has(k)));
 if(accepted.length!==records.length){
   // A rejected pair must not reserve the other, otherwise free identifier.
   const used=new Set(accepted.flatMap(paymentKeys));
   const unused=added.map(r=>r.payment_key).filter(k=>!used.has(k));
   if(unused.length)await db.query('DELETE FROM ut_payment_keys WHERE order_id=$1 AND payment_key=ANY($2::text[])',[id,unused]);
 }
 return accepted;
}
async function verifiedMoney(db,order,link,payments){
 const result=money(link,payments);
 if(!result.records.length)return result;
 const ids=result.records.map(r=>ref(r.bankId)).filter(Boolean);
 const {rows}=ids.length?await db.query(`SELECT a.order_id,a.amount,a.merchant_number,s.bank_id,s.status,
    s.amount AS actual,s.merchant_number AS registered
    FROM pay_sandbox s JOIN pay_attempts a ON a.id=s.attempt_id WHERE s.bank_id=ANY($1::uuid[])`,[ids]):{rows:[]};
 const byId=new Map(rows.map(row=>[row.bank_id,row]));
 const verified=result.records.filter(movement=>{
  if(movement.method!=='card')return true;
  const bank=byId.get(movement.bankId);
  if(!bank)return order.details.payment!=='online'&&
    (order.details.payment==='qr_cash'||order.details.collectMoney===true);
  return bank.order_id===order.id&&bank.amount===bank.actual&&Number(bank.amount)===movement.paid&&
    bank.registered===bank.merchant_number&&bank.status==='paid';
 });
 const records=await claimPayments(db,order.id,verified);
 return {manual:result.manual||records.length!==result.records.length,
   paid:records.reduce((sum,r)=>sum+r.paid,0),records};
}
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
async function event(db,id,kind,key,info={}){
 await db.query(`INSERT INTO v2_events(order_id,kind,event_key,info) VALUES($1,$2,$3,$4)
   ON CONFLICT(event_key) DO NOTHING`,[id,kind,[id,kind,key].join(':'),info]);
}
async function one(db,sql,args){return (await db.query(sql,args)).rows[0];}
async function load(db,id){
 return one(db,`SELECT o.*,a.revision approval,a.actor approved_by,a.snapshot accepted_data FROM orders o LEFT JOIN ord_approval a
  ON a.order_id=o.id AND a.revision=o.edit_revision WHERE o.id=$1 FOR UPDATE OF o`,[id]);
}
async function state(db,id){return one(db,'SELECT * FROM ut_state WHERE order_id=$1',[id]);}
async function block(db,o,issue){
 await db.query(`INSERT INTO ut_state(order_id,revision,issue) VALUES($1,$2,$3)
  ON CONFLICT(order_id) DO UPDATE SET issue=$3,covered=false,ready=false,shipped=false,updated_at=now()`,
 [o.id,o.edit_revision,issue]);
 await event(db,o.id,'ut_issue',o.edit_revision+':'+issue,{issue});
 return {ok:false,issue};
}
// In preview the only transport is the transactional simulator in this database.
// A failed lookup can never schedule a second create for the same order.
async function verifiedDocument(db,order,cfg){
 const approved=order.accepted_data;
 if(!approved || !same(approved.items,order.items)||!same(approved.details,order.details)||
    approved.address!==order.address||Number(approved.total)!==Number(order.total)||approved.points_used!==order.points_used)
    return {send:false};
 const doc=payload(order,cfg);
 if(!doc.send)return doc;
 const kits=await require('./kit').prepare(db,order.id);
 if(!kits.ok)return {send:false};
 doc.items.push(...kits.lines.map(line=>({...line,cash:0})));
 return doc;
}
async function dispatch(db,id,config,{timeout=false}={}){
 const order=await load(db,id);
 if(!order||!(await gate({},order)).jobs)return {ok:false,issue:'not_approved'};
 const doc=await verifiedDocument(db,order,config);
 if(!doc.send)return block(db,order,'terms');
 const old=await one(db,'SELECT * FROM ut_sandbox WHERE order_id=$1',[id]);
 if(old){
  if(old.revision!==doc.revision){
    const prior=await state(db,id);
    const linked=prior?.last_snapshot&&recover(prior.last_snapshot,old.documents,old.bills);
    if(!linked?.ok||prior.ref!==linked.ref||prior.bill!==linked.bill||old.revision>=doc.revision)
      return block(db,order,'revision');
    const updated={...old.documents[0],...doc};
    const invoice={...old.bills[0],revision:doc.revision,total:doc.total};
    await db.query(`UPDATE ut_sandbox SET revision=$2,documents=$3,bills=$4,packages='[]'
      WHERE order_id=$1`,[id,doc.revision,JSON.stringify([updated]),JSON.stringify([invoice])]);
    if(timeout)return block(db,order,'unknown');
  }
  return {ok:true,created:false};
 }
 const first=await db.query('UPDATE ut_queue SET dispatched=true WHERE order_id=$1 AND NOT dispatched',[id]);
 if(!first.rowCount)return block(db,order,'missing');
 const r={...doc,posted:true,ref:'TEST-UT-'+id,number:'00УТ-'+String(id).padStart(6,'0')};
 const bill={company:r.company,revision:r.revision,posted:true,ref:'TEST-BILL-'+id,orderRef:r.ref,code:'TEST-'+id,total:r.total};
 await db.query(`INSERT INTO ut_sandbox(order_id,revision,documents,bills) VALUES ($1,$2,$3,$4)`,
  [id,r.revision,JSON.stringify([r]),JSON.stringify([bill])]);
 if(timeout)return block(db,order,'unknown');
 return {ok:true,created:true};
}
module.exports={gate,deliveryItem,send,recover,accepted,changes,coverage,settlement,money,stock,payload,
 state,event,one,dispatch,digest,block,load};
async function reconcile(db,id,cfg,{at=new Date()}={}){
 const order=await load(db,id);
 if(!order||!(await gate({},order)).jobs)return {ok:false,issue:'not_approved'};
 const prior=await state(db,id);
 const remote=await one(db,'SELECT * FROM ut_sandbox WHERE order_id=$1 FOR UPDATE',[id]);
 if(!remote)return block(db,order,'missing');
 const doc=await verifiedDocument(db,order,cfg);
 const history=require('./utHistory');
 if(await one(db,'SELECT 1 FROM ut_demo_incident WHERE order_id=$1 AND revision=$2 AND active',[id,order.edit_revision])){
   const example=remote.documents[0];
   if(example?.items?.[0]){example.total+=100;example.items[0].cash+=100;}
 }
 const link=recover(doc,remote.documents,remote.bills);
 if(!link.ok||prior?.ref&&prior.ref!==link.ref||prior?.bill&&prior.bill!==link.bill||
    prior?.number&&prior.number!==link.number){
   await history.record(db,id,history.details(doc,remote,prior));
   return block(db,order,'mismatch');
 }
 if(prior?.issue)await history.record(db,id,null);
 const {paid,manual,records}=await verifiedMoney(db,order,link,remote.payments);
 const {covered,ready,shipped}=stock(order,remote.packages.filter(x=>!x.kitId));
 const kits=remote.packages.filter(x=>x.kitId&&x.posted===true&&x.stage==='shipped'&&
   x.revision===doc.revision&&x.warehouse===doc.warehouse);
 const issue=manual?'settlement':null;
 const hash=digest([doc,covered,ready,shipped,records,issue,kits]);
 const different=hash!==prior?.last_digest||prior?.issue!==issue;
 const sequence=(prior?.sequence||0)+Number(different);
 // On upgrade the first document may predate customer-facing snapshots.
 // Recover the original terms only from the matching approval, never a later edit.
 const view=difference.capture(order,doc);
 let first=prior?.first_terms;
 if(!first&&prior?.first_snapshot&&!same(prior.first_snapshot,doc)){
   const old=await one(db,`SELECT snapshot FROM ord_events
     WHERE order_id=$1 AND revision=$2 AND event='approved'`,[id,prior.first_snapshot.revision]);
   if(old?.snapshot?.details&&old.snapshot.items&&prior.first_snapshot.items)
     first=difference.capture(old.snapshot,prior.first_snapshot);
 }else if(!first)first=view;
 const args=[id,doc.revision,link.ref,link.number,doc,covered,ready,shipped,paid,at,issue,link.bill,doc.total,
   JSON.stringify(records),sequence,hash,view,first];
 const current=await one(db,`INSERT INTO ut_state AS s
  (order_id,revision,ref,number,first_snapshot,last_snapshot,posted,covered,ready,shipped,paid,accepted_at,
    updated_at,issue,bill,bill_total,movements,sequence,last_digest,shipped_at,paid_at,first_terms,last_terms) VALUES
  ($1,$2,$3,$4,$5,$5,true,$6,$7,$8,$9,$10,$10,$11,$12,$13,$14,$15,$16,
    CASE WHEN $8 THEN $10::timestamptz END, CASE WHEN $9::bigint>=$13::bigint AND $11::text IS NULL THEN $10::timestamptz END,$18,$17)
  ON CONFLICT(order_id) DO UPDATE SET revision=$2,ref=$3,number=$4,
   first_terms=coalesce(s.first_terms,$18),
   last_terms=$17,first_snapshot=coalesce(s.first_snapshot,$5),last_snapshot=$5,posted=true,covered=$6,ready=$7,
   shipped=$8,paid=$9,accepted_at=coalesce(s.accepted_at,$10),updated_at=$10,issue=$11,bill=$12,
   bill_total=$13,movements=$14,sequence=$15,last_digest=$16,
   shipped_at=CASE WHEN $8 THEN coalesce(s.shipped_at,$10) END,
   paid_at=CASE WHEN $9::bigint>=$13::bigint AND $11::text IS NULL THEN coalesce(s.paid_at,$10) END
  RETURNING *`,args);
 if(!prior?.posted)await event(db,id,'accepted',link.ref,{number:link.number,total:doc.total});
 else if(!same(prior.last_snapshot,doc))await event(db,id,'changed',sequence,{
    source:'site',actor:order.approved_by,confirmedBy:'ut',before:prior.last_snapshot,after:doc,
    // A new trip can void a previously agreed time on the same day. Intervals
    // are local terms and must never change either transport snapshot.
    intervalChanged:prior.last_terms!=null&&prior.last_terms.interval!==view.interval});
 // Keep the first posted movement, even if later revisions replace every package.
 if(remote.packages.some(x=>x.posted===true&&x.stage==='shipped'))
   await event(db,id,'shipment_seen','first',{revision:doc.revision});
 if(ready&&order.details.method==='pickup')await event(db,id,'ready',doc.revision,{});
 if(shipped&&order.details.method==='delivery')await event(db,id,'shipped',doc.revision,{});
 if(issue)await event(db,id,'ut_issue',sequence,{issue});
 if(paid&&!issue&&paid>=doc.total)await event(db,id,'settled',doc.revision,{paid});
 await db.query("UPDATE ut_queue SET state='accepted' WHERE order_id=$1 AND revision=$2",[id,doc.revision]);
 if((shipped||kits.length>0)&&doc.items.some(x=>x.kitId)){
   await require('./kit').ship(db,id,{revision:sequence,lines:kits});
 }
 if(!issue&&shipped&&paid>=doc.total){
   await require('./led').qualify({db},{orderId:id,ref:link.ref,revision:sequence,shipped,utPaid:true,paid,
     buyerVerified:true,at:new Date(Math.max(+new Date(current.paid_at),+new Date(current.shipped_at)))});
 }
 return {ok:!issue,current,issue};
}
async function processJob(db,id,cfg,opts={}){
 const order=await load(db,id);
 const job=await one(db,'SELECT * FROM ut_queue WHERE order_id=$1 FOR UPDATE',[id]);
 if(!order||!job||job.revision!==order.edit_revision||!(await gate({},order)).jobs){
   if(job)await db.query("UPDATE ut_queue SET state='isolated' WHERE order_id=$1",[id]);
   return {ok:false,issue:'not_approved'};
 }
 if(job.state==='queued'){
  const result=await dispatch(db,id,cfg,opts);
  await db.query("UPDATE ut_queue SET state=$2 WHERE order_id=$1",[id,result.issue==='terms'?'queued':'lookup']);
  if(!result.ok)return result;
 }
 return reconcile(db,id,cfg,opts);
}
const simulation={company:'LL-TEST'}; // A real UT service was never verified. Paid shipping is blocked by default.
Object.assign(module.exports,{reconcile,processJob,simulation});
