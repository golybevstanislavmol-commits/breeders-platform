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
  date:d.date||null,method:d.method||null,payment:d.paymentForm??null,
  ...(d.paymentRevision&&{paymentInstruction:{method:d.payment,label:d.paymentLabel,onReceipt:d.collectMoney}})};
}
function send(ctx,{remote,retries}){
 return {additionalCreates:Number(remote==='not_sent'&&!retries)};
}
const validId=value=>typeof value==='string'&&value!==''&&value===value.trim()&&value!==zero;
function posted(row){
 return row?.posted===true&&(!Object.hasOwn(row,'Posted')||row.Posted===true)&&
   ['cancelled','deleted','DeletionMark','reversed','Сторно'].every(k=>!Object.hasOwn(row,k)||row[k]===false);
}
function recover(doc,matches,bills){
 const [r]=matches,[b]=bills;
 if(!doc.send||matches.length!==1||bills.length!==1||!validId(r?.ref)||!posted(r)||!validId(b?.ref)||!posted(b)||
  !suffix(r.number)||b.orderRef!==r.ref||!same(r.items,doc.items)||!same(r.paymentInstruction,doc.paymentInstruction)||r.deliveryPoint!==doc.deliveryPoint||
  ['key','company','revision','total','warehouse','method','payment','date'].some(k=>r[k]!==doc[k])||
  ['company','revision','total'].some(k=>b[k]!==doc[k])||
  // Original sandbox bills did not contain payment terms. For a revised
  // instruction, both the order and its bill must explicitly agree.
  ((doc.paymentInstruction||Object.hasOwn(b,'payment'))&&b.payment!==doc.payment)||
  !same(b.paymentInstruction,doc.paymentInstruction))return {ok:false};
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
  if(!posted(x)||!validId(x.series))return blocked;
  const key=JSON.stringify([x.id,ref(x.series)||x.series]);
  if(x.warehouse!==order.details.warehouse||x.revision!==order.edit_revision||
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
function purposeMatches(text,number){
 if(typeof text!=='string')return false;
 // Count ambiguous references even when the second number has a suffix.
 const matches=[...text.matchAll(/(?:00)?УТ-(\d+)/giu)];
 if(matches.length!==1)return false;
 const [match]=matches;
 const token=/[\p{L}\p{N}_/-]/u;
 return !token.test(text.slice(0,match.index).slice(-1))&&!token.test(text[match.index+match[0].length]||'')
   &&match[1].replace(/^0+(?=\d)/,'')===suffix(number);
}
function money(doc,rows){
 // A malformed journal must put the order and any open refund instruction
 // under review, even after a previous snapshot appeared fully paid.
 if(!Array.isArray(rows))return {manual:true,paid:0,records:[]};
 const records=new Map(),bankIds=new Set();
 const unposted=new Set(rows.filter(r=>r?.posted===false).map(r=>ref(r.ref)||r.ref));
 let paid=0,manual=false;
 for(const raw of rows){
  if(raw?.posted===false)continue;
  if(!posted(raw)||unposted.has(ref(raw.ref)||raw.ref)||
     (Object.hasOwn(raw,'ПроведеноБанком')&&raw.ПроведеноБанком!==true)){manual=true;continue;}
  const row={...raw,ref:ref(raw.ref)||raw.ref,bankId:ref(raw.bankId)||raw.bankId};
  if(records.has(row.ref)){if(!same(records.get(row.ref),row))manual=true;continue;}
  const transfer=row.method==='transfer' && settlement({},{
   codeMatch:validId(doc.code)&&row.code===doc.code,purposeMatch:purposeMatches(row.purpose,doc.number)}).manual;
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
  ON a.order_id=o.id AND a.revision=o.edit_revision WHERE o.id=$1 AND o.details->>'version'='2' FOR UPDATE OF o`,[id]);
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
function matchesApproval(order){
 const approved=order.accepted_data;
 return !!approved&&same(approved.items,order.items)&&same(approved.details,order.details)&&
   approved.address===order.address&&Number(approved.total)===Number(order.total)&&approved.points_used===order.points_used;
}
async function verifiedDocument(db,order,cfg){
 if(!matchesApproval(order))return {send:false};
 const doc=payload(order,cfg);
 if(!doc.send)return doc;
 if(!await require('./opsPoint').bind(db,order,doc))return {send:false,issue:'delivery_point'};
 const kits=await require('./kit').prepare(db,order.id);
 if(!kits.ok)return {send:false};
 doc.items.push(...kits.lines.map(line=>({...line,cash:0})));
 return doc;
}
// A valid empty list means no stock coverage. An unreadable response gives
// us no new facts. Track consecutive failures only in the worker/admin path
// under the order lock, never from a customer refreshing a payment link.
const packageList=rows=>Array.isArray(rows)&&rows.every(x=>
 typeof x?.posted==='boolean'&&Number.isSafeInteger(x.revision)&&validId(x.warehouse)&&
 Number.isSafeInteger(x.qty)&&x.qty>=0&&['assembling','ready','shipped'].includes(x.stage)&&
 (x.kitId?Number.isSafeInteger(x.kitId)&&validId(x.sku):Number.isSafeInteger(x.id)&&validId(x.series)));
// A real partial shipment prevents cancellation. An unrelated, reversed or
// malformed movement must never set a permanent "truck has left" flag.
function packagePart(doc,x){
 if(!posted(x)||x.revision!==doc.revision||x.warehouse!==doc.warehouse||x.qty<=0)return false;
 return doc.items.some(line=>x.kitId?line.kitId===x.kitId&&line.sku===x.sku:
   !line.kitId&&line.id===x.id&&validId(x.series));
}
async function shipmentCheck(db,id,revision,ok){
 const prior=await one(db,`SELECT id,info FROM v2_events WHERE order_id=$1
    AND kind IN ('shipment_uncertain','shipment_warning','shipment_verified')
    AND info->>'revision'=$2 ORDER BY id DESC LIMIT 1`,[id,String(revision)]);
 const previous=prior?.info.count||0;
 if(ok&&!previous||!ok&&previous>=3)return;
 const count=ok?0:previous+1;
 const kind=ok?'shipment_verified':count===3?'shipment_warning':'shipment_uncertain';
 await event(db,id,kind,revision+':'+(prior?.id||0),{revision,count});
}
// Read-only preflight for the local simulator. A public page must never push a
// document, claim a new movement or grant points while waiting for the worker.
async function checkedSource(db,o,s){
 if(!o||!s?.last_snapshot)return null;
 const remote=await one(db,`SELECT * FROM ut_sandbox r WHERE order_id=$1 AND revision=$2
   AND NOT EXISTS(SELECT FROM ut_demo_incident i WHERE i.order_id=r.order_id AND i.revision=r.revision AND i.active)
   FOR SHARE`,[o.id,o.edit_revision]);
 return snapshotMatches(o,s,remote)?remote:null;
}
async function currentSnapshot(db,o,s){
 return !!await checkedSource(db,o,s);
}
// Keep only fingerprints of the receipts that authorized a switch. A later
// deposit can reduce the balance. A reversal must never reopen the full amount.
const receiptDigest=x=>digest([ref(x.ref)||x.ref,x.method,x.paid,x.orderRef,x.bill,x.code,x.purpose]);
// Only accept the receipt formats known to the local simulator. Unknown
// annotations can describe a dispute or reversal and require review.
const receiptFields=new Set(['ref','method','paid','orderRef','bill','code','purpose','bankId',
 'posted','Posted','ПроведеноБанком','cancelled','deleted','DeletionMark','reversed','Сторно']);
const knownReceipt=x=>Object.keys(x).every(k=>receiptFields.has(k));
function retainsReceipts(o,rows,records){
 const previous=o.details?.paymentReceipts;
 if(previous===undefined)return true;
 if(!Array.isArray(previous)||!previous.length||!Array.isArray(rows)||rows.length!==records.length)return false;
 if(!rows.every(knownReceipt))return false;
 const current=new Set(rows.map(receiptDigest));
 return previous.every(key=>current.has(key));
}
// The normal balance de-duplicates identical entries. Changing the payment
// method requires an exact, unambiguous set, including historical ownership.
async function receiptBasis(db,o,s){
 const remote=await checkedSource(db,o,s);
 if(!remote||remote.payments_dirty||remote.payments.length!==s.movements.length||
    remote.payments.some(x=>!knownReceipt(x)||!['cash','transfer'].includes(x.method)||x.bankId!=null||
      x.bill!=null&&x.bill!==s.bill))return null;
 const keys=new Set(s.movements.flatMap(paymentKeys));
 const {rows}=await db.query('SELECT payment_key FROM ut_payment_keys WHERE order_id=$1 FOR SHARE',[o.id]);
 if(rows.length!==keys.size||rows.some(r=>!keys.has(r.payment_key)))return null;
 return {receipts:remote.payments.map(receiptDigest).sort(),packages:remote.packages.length};
}
function snapshotMatches(o,s,remote){
 const doc=s?.last_snapshot;
 if(!o||!doc||doc.revision!==o.edit_revision||s.revision!==o.edit_revision||!s.posted||s.issue||!matchesApproval(o))return false;
 if(!remote||!packageList(remote.packages)||!Array.isArray(remote.payments)||
    !Array.isArray(remote.documents)||!Array.isArray(remote.bills))return false;
 const link=recover(doc,remote.documents,remote.bills);
 if(!link.ok||link.ref!==s.ref||link.bill!==s.bill||link.number!==s.number)return false;
 const stage=stock(o,remote.packages.filter(x=>!x.kitId));
 if(stage.covered!==s.covered||stage.ready!==s.ready||stage.shipped!==s.shipped)return false;
 const {manual,paid,records}=money(link,remote.payments);
 // Optional bank IDs are absent in the JSONB copy of a cash payment.
 return !manual&&retainsReceipts(o,remote.payments,records)&&paid===Number(s.paid)&&same(JSON.parse(JSON.stringify(records)),s.movements);
}
async function dispatch(db,id,config,{timeout=false}={}){
 const order=await load(db,id);
 if(!order||!(await gate({},order)).jobs)return {ok:false,issue:'not_approved'};
 const doc=await verifiedDocument(db,order,config);
 if(!doc.send)return block(db,order,doc.issue||'terms');
 const old=await one(db,'SELECT * FROM ut_sandbox WHERE order_id=$1',[id]);
 if(old){
  if(old.revision!==doc.revision){
    const prior=await state(db,id);
    const linked=prior?.last_snapshot&&recover(prior.last_snapshot,old.documents,old.bills);
    if(!linked?.ok||prior.ref!==linked.ref||prior.bill!==linked.bill||old.revision>=doc.revision)
      return block(db,order,'revision');
    const updated={...old.documents[0],...doc};
    const invoice={...old.bills[0],revision:doc.revision,total:doc.total,
      payment:doc.payment,paymentInstruction:doc.paymentInstruction};
    await db.query(`UPDATE ut_sandbox SET revision=$2,documents=$3,bills=$4,packages='[]'
      WHERE order_id=$1`,[id,doc.revision,JSON.stringify([updated]),JSON.stringify([invoice])]);
    if(timeout)return block(db,order,'unknown');
  }
  return {ok:true,created:false};
 }
 const first=await db.query('UPDATE ut_queue SET dispatched=true WHERE order_id=$1 AND NOT dispatched',[id]);
 if(!first.rowCount)return block(db,order,'missing');
 const r={...doc,posted:true,ref:'TEST-UT-'+id,number:'00УТ-'+String(id).padStart(6,'0')};
 const bill={company:r.company,revision:r.revision,posted:true,ref:'TEST-BILL-'+id,orderRef:r.ref,code:'TEST-'+id,total:r.total,
   payment:r.payment,paymentInstruction:r.paymentInstruction};
 await db.query(`INSERT INTO ut_sandbox(order_id,revision,documents,bills) VALUES ($1,$2,$3,$4)`,
  [id,r.revision,JSON.stringify([r]),JSON.stringify([bill])]);
 if(timeout)return block(db,order,'unknown');
 return {ok:true,created:true};
}
module.exports={gate,deliveryItem,send,recover,accepted,changes,coverage,settlement,money,stock,payload,
 state,event,one,dispatch,digest,block,load,currentSnapshot,snapshotMatches,receiptBasis};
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
 const readable=packageList(remote.packages);
 await shipmentCheck(db,id,doc.revision,readable);
 if(!readable)return {ok:false,issue:'shipment_unknown'};
 if(prior?.issue)await history.record(db,id,null);
 const {paid,manual,records}=await verifiedMoney(db,order,link,remote.payments);
 const {covered,ready,shipped}=stock(order,remote.packages.filter(x=>!x.kitId));
 const kits=remote.packages.filter(x=>x.kitId&&posted(x)&&x.stage==='shipped'&&
   x.revision===doc.revision&&x.warehouse===doc.warehouse);
 const issue=manual||!retainsReceipts(order,remote.payments,records)?'settlement':null;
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
 if(remote.packages.some(x=>x.stage==='shipped'&&packagePart(doc,x)))
   await event(db,id,'shipment_seen','first',{revision:doc.revision});
 if(remote.packages.some(x=>x.stage!=='shipped'&&packagePart(doc,x)))
   await event(db,id,'assembly_seen','first',{revision:doc.revision});
 if(ready&&order.details.method==='pickup')await event(db,id,'ready',doc.revision,{});
 if(shipped&&order.details.method==='delivery')await event(db,id,'shipped',doc.revision,{});
 if(issue)await event(db,id,'ut_issue',sequence,{issue});
 if(paid&&!issue&&paid>=doc.total)await event(db,id,'settled',doc.revision,{paid});
 // Online receipts are reconciled against both providers in pay.sync. For
 // cash and QR the verified UT journal alone determines the excess.
 if(order.details.kind&&order.details.payment!=='online'){
   const total=doc.total,over=Math.max(0,paid-total);
   if(over&&!issue)await event(db,id,'overpaid',paid+':'+total,{over});
   await require('./payCases')(db,order,{paid,total,over,review:!!issue},[]);
 }
 // We hold the snapshot row lock. A concurrent receipt will mark it dirty
 // after commit, while a failed reconciliation rolls this acknowledgement back.
 if(remote.payments_dirty)await db.query('UPDATE ut_sandbox SET payments_dirty=false WHERE order_id=$1',[id]);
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
  await db.query("UPDATE ut_queue SET state=$2 WHERE order_id=$1",[id,['terms','delivery_point'].includes(result.issue)?'queued':'lookup']);
  if(!result.ok)return result;
 }
 return reconcile(db,id,cfg,opts);
}
const simulation={company:'LL-TEST'}; // A real UT service was never verified. Paid shipping is blocked by default.
Object.assign(module.exports,{reconcile,processJob,simulation});
