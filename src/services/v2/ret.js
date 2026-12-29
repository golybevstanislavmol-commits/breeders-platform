'use strict';

const {isLead}=require('../../department');
const {timestamp,stop}=require('./crmCalendar');
const led=require('./led');
const points=require('./retPoints');
const {ref}=require('../../onec/identity');
const {identifier,charges,allocated}=require('./returnPayments');
const {review}=require('./returnGift');
const {html,rub}=require('../../html');
const desk='/manager/v2-returns';
const one=async(db,sql,...args)=>(await db.query(sql,args)).rows[0];
const many=async(db,sql,...args)=>(await db.query(sql,args)).rows;
const valid=(ok,msg='Проверьте данные возврата.',status=422)=>{if(!ok)stop(status,msg);};
const conflict=ok=>valid(ok,'Сведения изменились. Обновите заказ.',409);
const permit=ok=>valid(ok,'Нет доступа к этому возврату.',403);
const int=(v,max=2147483647)=>{
  valid(['number','string'].includes(typeof v)&&/^[1-9]\d{0,9}$/.test(v)&&+v<=max);
  return +v;
};
function text(v){
  valid(typeof v==='string'&&v.trim()&&v.length<=500&&!v.includes('\0'));
  return v.trim();
}
async function request(ctx,{ordered,claimed,extra}){
  return {accepted:extra>0&&claimed>=0&&claimed+extra<=ordered};
}
async function decision(ctx,{role,operation}){
  return {status:['approve','reject'].includes(operation)&&role!=='lead_manager'?403:200};
}
async function receipt(ctx,{kind,verified,approved}){
  return {needsReceipt:!(kind==='shortage'&&verified&&approved)};
}
async function tranche(ctx,{approved,received,paid}){
  return {dueForControl:Math.max(0,Math.min(approved,received)-paid)};
}
async function match(ctx,{manual,onec,unit}){
  return {undisputed:Math.min(manual,onec)*unit};
}
async function remainder(ctx,{approvedUnits,receivedUnits}){
  return {newClaimUnits:Math.max(0,receivedUnits-approvedUnits)};
}
async function evidence(ctx,{operations}){
  return {distinct:new Set(operations.filter(Boolean)).size};
}
async function complete(ctx,{paid,dispute}){
  return {closed:paid===true&&!dispute};
}

// A shortage starts its payment clock at approval even though there was no
// handover. A physical handover remains payable until the evidence is resolved.
function canKeep(claim,unit){
  return claim.status==='approved'&&!unit.voided&&!unit.kept&&!Number(unit.paid)&&!unit.corrected_at&&
    !unit.manual&&!unit.external&&(claim.kind==='shortage'||!unit.accepted_at)&&!unit.issue;
}
async function getOrder(db,id){
  const order=await one(db,`SELECT o.id,o.items,o.user_id,lc.ref,lc.credited_at,d.kind,d.snapshot,
      CASE WHEN c.lease IS NULL THEN c.manager ELSE a.worker END AS worker
    FROM orders o JOIN led_credits lc ON lc.order_id=o.id
    LEFT JOIN crm_clients c ON c.uid=o.user_id LEFT JOIN crm_open_orders a ON a.order_id=o.id
    JOIN led_debits d ON d.order_id=o.id WHERE o.id=$1 ORDER BY d.revision DESC LIMIT 1`,int(id));
  valid(order,'Нет подтверждённой покупки.',404);
  return order;
}
async function lock(db,id){
  const {rows}=await db.query('SELECT FROM led_credits WHERE order_id=$1 FOR UPDATE',[int(id)]);
  valid(rows.length,'Нет подтверждённой покупки.',404);
  return getOrder(db,id);
}
const record=(db,claim,actor,action,info={})=>db.query(
  'INSERT INTO ret_events(claim_id,actor,action,info) VALUES ($1,$2,$3,$4)',[claim,actor,action,info]);
const part=(n,i,qty)=>Number(BigInt(n)*BigInt(i)/BigInt(qty)-BigInt(n)*BigInt(i-1)/BigInt(qty));
function products(order){
  return order.snapshot.lines.map(line=>{
    const item=order.items.find(p=>Number(p.id??p.product_id)===line.id)||{};
    // The discount for a free unit belongs to that unit alone. Older snapshots
    // only carry the quantities, so use the original order, never today's price.
    const unit=line.unit??item.unit;
    const grossDiscount=line.discount??item.discount;
    const discount=Number.isSafeInteger(grossDiscount)?grossDiscount:0;
    const chargedDiscount=line.gift?(Number.isSafeInteger(unit)?Math.max(0,discount-unit*line.gift):0):discount;
    return {...line,title:[item.name||item.sku||'Товар № '+line.id,item.pack].filter(Boolean).join(' · '),
      discount:chargedDiscount,units:line.qty-line.gift};
  });
}
async function reserve(db,order,counts,except=0){
  const lines=products(order),units=[];
  for(const [key,n] of Object.entries(counts)){
    const product=int(key);
    const line=lines.find(l=>l.id===product);
    valid(line);
    const used=await many(db,`SELECT ordinal FROM ret_units WHERE order_id=$1 AND product=$2 AND claim_id<>$3
      AND NOT voided AND kept IS NULL`,order.id,product,except);
    const taken=new Set(used.map(r=>r.ordinal));
    conflict((await request({},{ordered:line.units,claimed:taken.size,extra:int(n,10000)})).accepted);
    for(let i=1,left=+n;left&&i<=line.units;i++){
      if(taken.has(i))continue;
      units.push({product,ordinal:i,title:line.title,cash:part(line.cash,i,line.units),
        points:part(line.redeemed,i,line.units),discount:part(line.discount,i,line.units)});
      left--;
    }
  }
  valid(units.length>0&&units.length<=10000);
  return units;
}
async function writeUnits(db,order,claim,units){
  await db.query(`INSERT INTO ret_units(order_id,claim_id,product,ordinal,title,cash,points_share,discount)
    SELECT $1,$2,product,ordinal,title,cash,points,discount
    FROM jsonb_to_recordset($3) AS line(product int,ordinal int,title text,cash bigint,points bigint,discount bigint)`,
    [order.id,claim,JSON.stringify(units)]);
}
async function create(db,order,actor,b,parent=null){
  const shortage=b.kind==='shortage';
  valid(shortage||b.kind==='physical');
  if(shortage)valid(b.verified==='1','Подтвердите недостачу.');
  else valid(['courier','warehouse'].includes(b.method));
  const point=!shortage&&b.method==='warehouse'&&!parent?
    await points.select(db,b.returnPoint,b.accepting||'0'):null;
  const counts={};
  for(const [key,n] of Object.entries(b))if(key.startsWith('qty')&&n&&n!=='0')counts[int(key.slice(3))]=int(n,10000);
  const units=await reserve(db,order,counts);
  const total=units.reduce((s,l)=>s+l.cash,0);
  const {id}=await one(db,`INSERT INTO ret_claims(order_id,actor,kind,reason,total,method,place,hours,planned,parent,return_point)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,order.id,actor,b.kind,text(b.reason),total,
    shortage?null:b.method,shortage?null:point?.place||text(b.place),!shortage&&b.method==='warehouse'?point?.hours||text(b.hours):null,
    !shortage&&b.method==='courier'?timestamp(b.when):null,parent,point?.id);
  await writeUnits(db,order,id,units);
  await record(db,id,actor,'request',{counts,total,parent});
  return id;
}
async function release(db,ids){
  if(!ids.length)return;
  await db.query(`UPDATE ret_units SET accepted_at=now(),due_at=now()+make_interval(hours=>p.hours)
    FROM ret_policy p WHERE id=ANY($1::int[]) AND accepted_at IS NULL AND NOT voided AND kept IS NULL`,[ids]);
}
async function alerts(db){
  await db.query(`INSERT INTO ret_alerts(unit_id) SELECT id FROM ret_control
    WHERE due_at<=now() AND due>0 AND issue IS NULL ON CONFLICT DO NOTHING`);
  await db.query(`UPDATE ret_alerts SET cleared_at=now() WHERE cleared_at IS NULL AND unit_id IN (
    SELECT id FROM ret_control WHERE due=0)`);
}
const awaitingPoints=`accepted_at IS NOT NULL AND issue IS NULL AND
  (paid=cash OR (paid>cash AND EXISTS(SELECT FROM ret_events e WHERE e.claim_id=ret_control.claim_id
    AND e.action='resolveExcess' AND e.info->>'unit'=ret_control.id::text AND e.info->>'paid'=ret_control.paid::text)))
  AND kept IS NULL AND corrected_at IS NULL AND NOT voided`;
async function settle(db,order,claim,retryUnit=null){
  const pending=await many(db,`SELECT id FROM ret_control WHERE order_id=$1 AND ${awaitingPoints}
    AND ($2::int IS NULL OR (id=$2 AND claim_id=$3 AND paid>0))`,order.id,retryUnit,claim);
  if(retryUnit)conflict(pending.length===1);
  if(pending.length){
    const rows=await many(db,`SELECT product AS id,count(*)::int AS qty,sum(cash)::bigint AS cash,
        array_agg(ordinal ORDER BY ordinal) AS ordinals
      FROM ret_units WHERE order_id=$1 AND (corrected_at IS NOT NULL OR id=ANY($2::int[])) GROUP BY product`,
      order.id,pending.map(u=>u.id));
    const cumulative=rows.reduce((s,r)=>s+Number(r.cash),0);
    const result=await led.refund(db,{orderId:order.id,ref:'RET-'+rows.reduce((n,r)=>n+r.qty,0),
      confirmed:true,matched:true,lines:rows,cash:cumulative});
    if(retryUnit)conflict(result.matched);
    if(result.matched)await db.query('UPDATE ret_units SET corrected_at=now() WHERE id=ANY($1::int[])',[pending.map(u=>u.id)]);
  }
  await db.query(`UPDATE ret_claims c SET status='closed',closed_at=now()
    WHERE c.order_id=$1 AND ($2::int IS NULL OR c.id=$2) AND c.status='approved' AND NOT EXISTS (
      SELECT FROM ret_units u WHERE u.claim_id=c.id AND NOT u.voided
        AND (u.issue IS NOT NULL OR (u.kept IS NULL AND u.corrected_at IS NULL)))`,[order.id,retryUnit?claim:null]);
  if(!retryUnit)await alerts(db);
}
async function manual(db,actor,c,b){
  valid(b.checked==='1','Сначала проверьте приём в 1С.');
  const qty=int(b.qty,10000),product=int(b.product);
  const free=await many(db,`SELECT id FROM ret_units WHERE claim_id=$1 AND product=$2 AND accepted_at IS NULL
    AND NOT voided AND kept IS NULL AND external IS NULL AND manual IS NULL ORDER BY ordinal LIMIT $3`,c.id,product,qty);
  conflict(qty===free.length);
  const proof={actor,receiver:text(b.receiver),place:text(b.place),at:timestamp(b.when)};
  valid(+proof.at<=Date.now());
  // One handover can cover several units. Retrying the same evidence must
  // not consume the next unit, even after another employee refreshes the form.
  const repeated=await one(db,`SELECT FROM ret_units WHERE claim_id=$1 AND product=$2
    AND (manual @> $3::jsonb OR ($4 AND (accepted_at IS NOT NULL OR kept IS NOT NULL)))`,
    c.id,product,{receiver:proof.receiver,place:proof.place,at:proof.at},b.returnVersion==null);
  valid(!repeated,'Этот приём уже записан. Проверьте историю и оставшееся количество.',409);
  const ids=free.map(u=>u.id);
  await db.query('UPDATE ret_units SET manual=$1 WHERE id=ANY($2::int[])',[proof,ids]);
  await release(db,ids);
  await record(db,c.id,actor,'receipt',{ids,proof});
}
async function handle(db,u,id,b){
  const o=await lock(db,id);
  permit(isLead(u)||u.is_admin||o.worker===u.id);
  const operation=b.operation;
  // The order lock also serializes warehouse receipts and payouts. A form
  // displayed before one of those changes cannot allocate a different unit.
  if(b.returnVersion!=null){
    const {version}=await one(db,`SELECT coalesce(max(e.id),0)::text AS version FROM ret_events e
      JOIN ret_claims c ON c.id=e.claim_id WHERE c.order_id=$1`,o.id);
    conflict(b.returnVersion===version);
  }else if(operation==='request'){
    conflict(!await one(db,"SELECT FROM ret_claims WHERE order_id=$1 AND status='pending'",o.id));
  }
  if(operation==='request')return create(db,o,u.id,b);
  const c=await one(db,'SELECT * FROM ret_claims WHERE id=$1 AND order_id=$2',int(b.claim),o.id);
  valid(c,'Заявка не найдена.',404);
  if(operation==='changePoint'){
    conflict(b.returnVersion!=null&&points.needsPoint(c)&&['approved','pending'].includes(c.status));
    conflict(await one(db,'SELECT FROM ret_units WHERE claim_id=$1 AND accepted_at IS NULL AND kept IS NULL AND NOT voided',c.id));
    const p=await points.select(db,b.returnPoint,b.accepting||'0');
    conflict(p.id!==c.return_point);
    await db.query('UPDATE ret_claims SET return_point=$2,place=$3,hours=$4 WHERE id=$1',[c.id,p.id,p.place,p.hours]);
    return record(db,c.id,u.id,operation,{reason:text(b.reason),point:p.id,previous:c.return_point,place:c.place,hours:c.hours});
  }
  if(points.needsPoint(c)&&['approve','receipt'].includes(operation)){
    conflict(c.return_point&&b.returnVersion!=null);
    await points.select(db,String(c.return_point));
  }
  if(operation==='gift'){
    conflict(c.status==='pending');
    const gift=await reviewClaim(db,o,c.id);
    conflict(gift);
    valid(['kept','returned'].includes(b.decision),'Укажите решение по подарку.');
    return record(db,c.id,u.id,'gift',{scope:gift.scope,decision:b.decision,reason:text(b.reason)});
  }
  if(operation==='retryPoints'){
    permit(isLead(u)||u.is_admin);
    conflict(c.status==='approved');
    const unit=int(b.unit);
    await settle(db,o,c.id,unit);
    return record(db,c.id,u.id,operation,{unit});
  }
  if(operation==='approve'||operation==='reject'){
    permit(isLead(u));
    conflict(c.status==='pending');
    if(operation==='reject'){
      await record(db,c.id,u.id,operation,{reason:text(b.reason)});
      await db.query("UPDATE ret_claims SET status='denied' WHERE id=$1",[c.id]);
      await db.query('UPDATE ret_units SET voided=true WHERE claim_id=$1',[c.id]);
      return;
    }
    conflict(!await one(db,'SELECT FROM ret_units WHERE claim_id=$1 AND issue IS NOT NULL',c.id));
    const gift=await reviewClaim(db,o,c.id);
    valid(!gift||(gift.event&&String(gift.event.id)===b.giftEvent),
      'Проверьте согласование по подарку и обновите заявку.',409);
    if((await one(db,"SELECT to_regclass('ops_goods') AS table_name")).table_name){
      const rows=await many(db,'SELECT DISTINCT product FROM ret_units WHERE claim_id=$1 AND NOT voided',c.id);
      const keys=rows.map(({product})=>o.items.find(i=>i.id===product)?.lineId||'sku-'+product);
      const sent=await one(db,`SELECT 1 FROM ops_goods WHERE order_id=$1 AND line_id=ANY($2::text[])
        AND dispatched AND choice<>'refund'`,o.id,keys);
      valid(!sent,'По этому товару уже отправлена замена или довоз.',409);
    }
    await db.query("UPDATE ret_claims SET status='approved',approved_at=now(),approved_by=$1 WHERE id=$2",[u.id,c.id]);
    const prepared=await many(db,`SELECT id FROM ret_units WHERE claim_id=$1 AND (external IS NOT NULL OR $2)`,
      c.id,c.kind==='shortage');
    await release(db,prepared.map(u=>u.id));
    await record(db,c.id,u.id,operation,{total:c.total,...(gift&&{giftEvent:gift.event.id})});
  }else if(operation==='resubmit'){
    conflict(c.status==='denied');
    const old=await many(db,'SELECT product,count(*)::int AS qty FROM ret_units WHERE claim_id=$1 GROUP BY product',c.id);
    const units=await reserve(db,o,Object.fromEntries(old.map(l=>[l.product,l.qty])),c.id);
    const total=units.reduce((n,v)=>n+v.cash,0);
    conflict(total===Number(c.total));
    await db.query(`UPDATE ret_units SET voided=false WHERE claim_id=$1 AND NOT EXISTS(
      SELECT FROM ret_units a JOIN ret_units b USING(order_id,product,ordinal)
      WHERE a.claim_id=$1 AND b.claim_id<>$1 AND b.kept IS NULL AND NOT b.voided)`,[c.id]);
    conflict(!(await one(db,'SELECT id FROM ret_units WHERE claim_id=$1 AND voided',c.id)));
    await record(db,c.id,u.id,operation,{reason:text(b.reason)});
    await db.query("UPDATE ret_claims SET status='pending' WHERE id=$1",[c.id]);
  }else{
    conflict(c.status==='approved'||c.status==='closed'&&operation==='dispute');
    if(operation==='receipt')await manual(db,u.id,c,b);
    else{
      const item=await one(db,'SELECT * FROM ret_control WHERE claim_id=$1 AND id=$2 AND NOT voided',c.id,int(b.unit));
      valid(item);
      const reason=text(b.reason);
      if(operation==='resolveExcess'){
        permit(isLead(u));
        valid(b.checked==='1','Проверьте сумму и связь с другими возвратами.');
        conflict(b.returnVersion!=null&&item.issue&&item.accepted_at&&Number(item.paid)>Number(item.cash));
        // The payout stays intact. Only the agreed item cost counts towards
        // points, no part of the overage pays for another return.
        await db.query('UPDATE ret_units SET issue=NULL WHERE id=$1',[item.id]);
        await record(db,c.id,u.id,operation,{unit:item.id,reason,paid:Number(item.paid),excess:Number(item.paid)-Number(item.cash)});
      }else if(operation==='keep'){
        valid(canKeep(c,item),'По этой позиции уже есть приёмка, выплата или спор. Проверьте историю возврата.',409);
        await db.query('UPDATE ret_units SET kept=$1,issue=NULL WHERE id=$2',[reason,item.id]);
      }else if(operation==='dispute'){
        conflict(b.returnVersion!=null&&!item.issue&&!item.kept&&item.accepted_at);
        await db.query("UPDATE ret_units SET issue='dispute' WHERE id=$1",[item.id]);
        await db.query("UPDATE ret_claims SET status='approved',closed_at=NULL WHERE id=$1",[c.id]);
      }else if(operation==='resolve'){
        permit(isLead(u));
        conflict(b.returnVersion!=null&&item.issue&&Number(item.paid)<=Number(item.cash));
        await db.query('UPDATE ret_units SET issue=NULL WHERE id=$1',[item.id]);
      }else valid(false);
      if(operation!=='resolveExcess')await record(db,c.id,u.id,operation,{unit:item.id,reason});
    }
  }
  await settle(db,o,c.id);
}

// Trusted read adapters and the private simulator supply payment evidence.
// Raw HTTP form data must never be passed as an external document.
async function source(db,o,h,unit=null,aliases=[]){
  const prior=await one(db,`INSERT INTO ret_sources(source,event,order_id,unit_id,data)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING event`,h.source,text(h.event),o.id,unit,h);
  if(prior)return 'new';
  const old=await one(db,'SELECT * FROM ret_sources WHERE source=$1 AND event=$2',h.source,text(h.event));
  if(old.order_id!==o.id||old.unit_id!==unit)return 'conflict';
  const same=unit?old.data.amount===h.amount&&
    (identifier(old.data.origin)===identifier(h.origin)||aliases.includes(identifier(old.data.origin)))&&
    identifier(old.data.operation)===identifier(h.operation):
    +old.data.claimId===+h.claimId&&+old.data.product===+h.product&&+old.data.qty===+h.qty;
  return same?'duplicate':'conflict';
}
async function warehouse(db,h){
  const o=await lock(db,h.orderId);
  if(h.confirmed!==true||o.ref!==h.orderRef)return {accepted:false};
  const c=await one(db,`SELECT * FROM ret_claims WHERE order_id=$1 AND id=$2 AND kind='physical'
    AND status IN ('approved','closed')`,o.id,int(h.claimId));
  valid(c);
  const product=int(h.product),qty=int(h.qty,10000);
  const units=await many(db,`SELECT * FROM ret_control WHERE claim_id=$1 AND product=$2
    AND NOT voided AND kept IS NULL ORDER BY ordinal`,c.id,product);
  valid(units.length&&Number.isFinite(+new Date(h.at)));
  const proof={event:text(h.event),at:new Date(h.at),place:text(h.place)};
  const state=await source(db,o,{...h,source:'warehouse'});
  if(state==='duplicate')return {duplicate:true};
  conflict(state==='new');
  // Each warehouse reading is cumulative for this claim and product.
  // A delayed older snapshot must not reverse a later receipt.
  const latest=await one(db,`SELECT info FROM ret_events WHERE claim_id=$1 AND action='warehouse'
     AND info->>'product'=$2 ORDER BY id DESC LIMIT 1`,c.id,String(product));
  if(latest&&+new Date(latest.info.proof.at)>+proof.at)return {accepted:false,stale:true};
  const confirmed=units.slice(0,qty).map(u=>u.id);
  const disputed=units.slice(qty).filter(u=>u.accepted_at).map(u=>u.id);
  await db.query(`UPDATE ret_units SET external=coalesce(external,$1),
    issue=CASE WHEN issue='shortfall' THEN NULL ELSE issue END WHERE id=ANY($2::int[])`,[proof,confirmed]);
  await db.query("UPDATE ret_units SET issue='shortfall' WHERE id=ANY($1::int[]) AND issue IS NULL",[disputed]);
  await release(db,confirmed);
  if(disputed.length)await db.query("UPDATE ret_claims SET status='approved',closed_at=NULL WHERE id=$1",[c.id]);
  // A rejected claim still represents part of the cumulative report.
  // Retain its position across corrections and a possible resubmission.
  const children=await many(db,`SELECT u.id,u.voided FROM ret_units u JOIN ret_claims c ON c.id=u.claim_id
    WHERE c.parent=$1 AND u.product=$2 AND u.kept IS NULL
    ORDER BY c.id,u.ordinal`,c.id,product);
  if(children.length){
    const included=Math.max(0,qty-units.length);
    const restored=children.slice(0,included).map(r=>r.id);
    const remainder=children.slice(included);
    const missing=remainder.filter(r=>!r.voided).map(r=>r.id);
    await db.query(`UPDATE ret_units SET external=coalesce(external,$2),
      issue=CASE WHEN issue='shortfall' THEN NULL ELSE issue END WHERE id=ANY($1::int[])`,[restored,proof]);
    await db.query(`UPDATE ret_units SET external=CASE WHEN accepted_at IS NOT NULL THEN external END,issue=coalesce(issue,'shortfall')
      WHERE id=ANY($1::int[])`,[remainder.map(r=>r.id)]);
    await db.query(`UPDATE ret_claims SET status='approved',closed_at=NULL WHERE parent=$1 AND status='closed'
      AND id IN (SELECT claim_id FROM ret_units WHERE id=ANY($2::int[]))`,[c.id,missing]);
    disputed.push(...missing);
  }
  const extra=qty-units.length-children.length;
  let child=null;
  if(extra>0){
    child=await create(db,o,null,{kind:'physical',method:'warehouse',hours:'Принято в 1С',
      reason:'Принято сверх согласованного количества',place:proof.place,['qty'+product]:extra},c.id);
    await db.query('UPDATE ret_units SET external=$1 WHERE claim_id=$2',[proof,child]);
  }
  await record(db,c.id,null,'warehouse',{product,qty,proof,disputed,child});
  await settle(db,o,c.id);
  return {confirmed,disputed,child};
}

async function payment(db,h){
  const o=await lock(db,h.orderId);
  if(h.confirmed!==true||o.ref!==h.orderRef)return {accepted:false};
  valid(['sber','onec'].includes(h.source)&&Number.isSafeInteger(h.amount)&&h.amount>0&&
    !!h.at&&Number.isFinite(+new Date(h.at)));
  const unit=await one(db,'SELECT * FROM ret_control WHERE order_id=$1 AND id=$2',o.id,int(h.unitId));
  valid(unit&&!unit.voided&&!unit.kept&&unit.accepted_at);
  // Read the verified payments for this order and revision. The credit lock
  // serializes refunds, including partial payments against other units.
  const verified=await one(db,`SELECT s.movements,s.paid FROM ut_state s JOIN orders o ON o.id=s.order_id
    WHERE s.order_id=$1 AND s.ref=$2 AND s.revision=o.edit_revision AND s.posted AND s.shipped
      AND s.issue IS NULL AND s.paid>=round(o.total*100)`,o.id,o.ref);
  const book=verified&&charges(verified.movements,verified.paid);
  // No reliable snapshot yet. Leave the provider event key available so the
  // same delivery can be retried after the next complete reconciliation.
  if(!book||!await allocated(db,o.id,book))return {accepted:false,retry:true};
  const charge=book.find(h.origin);
  const matched=charge&&(h.source==='onec'||charge.bankId===identifier(h.origin));
  const state=await source(db,o,matched?{...h,origin:charge.origin}:h,unit.id,matched?charge.aliases:[]);
  if(state==='duplicate')return {duplicate:true};
  const issue=async reason=>{
    const info={event:text(h.event),source:h.source,unit:unit.id};
    if(await one(db,'SELECT FROM ret_events WHERE claim_id=$1 AND action=$2 AND info=$3::jsonb',
      unit.claim_id,reason,info))return {duplicate:true};
    await db.query('UPDATE ret_units SET issue=$2 WHERE id=$1',[unit.id,reason]);
    await db.query("UPDATE ret_claims SET status='approved',closed_at=NULL WHERE id=$1",[unit.claim_id]);
    await record(db,unit.claim_id,null,reason,info);
    return {accepted:false,issue:reason};
  };
  if(state==='conflict')return issue('conflict');
  const operation=identifier(h.operation);
  if(!matched||!operation)return issue('unmatched');
  const {origin,aliases}=charge;
  // New writes use canonical UUIDs. Look up older, case-preserving imports
  // before insert; opaque terminal references remain case-sensitive.
  const existing=()=>many(db,`SELECT unit_id,amount FROM ret_payouts
     WHERE (origin=ANY($1::text[]) OR lower(origin)=ANY($2::text[]))
       AND ${ref(operation)?'lower(operation)':'operation'}=$3 LIMIT 2`,aliases,aliases.filter(ref),operation);
  const duplicate=rows=>rows.length===1&&rows[0].unit_id===unit.id&&Number(rows[0].amount)===h.amount?
    {duplicate:true}:issue('conflict');
  const rows=await existing();
  if(rows.length)return duplicate(rows);
  // Only a split requires allocation across original charges. On a single
  // fully verified payment an excess stays in dispute on the affected unit
  // and must not reduce what is owed for another unit.
  if(book.list.length>1&&h.amount>charge.available)return issue('conflict');
  const payout=await one(db,`INSERT INTO ret_payouts(unit_id,origin,operation,amount,paid_at)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id`,
    unit.id,origin,operation,h.amount,new Date(h.at));
  if(!payout)return duplicate(await existing());
  await record(db,unit.claim_id,null,'refund',{unit:unit.id,amount:h.amount,payout:payout.id,at:h.at});
  await require('./ut').event(db,o.id,'refund',payout.id,{amount:h.amount,at:h.at});
  if(h.amount>Number(unit.due))await issue('excess');
  await settle(db,o,unit.claim_id);
  return {accepted:true,id:payout.id};
}

async function signal(db,orderId){
  const r=await one(db,`SELECT EXISTS(SELECT FROM ret_claims WHERE order_id=$1 AND status='approved') AS active,
    EXISTS(SELECT FROM ret_units WHERE order_id=$1 AND issue IS NOT NULL AND NOT voided AND kept IS NULL) AS disputed,
    coalesce(sum(p.amount),0) AS returned FROM ret_units u JOIN ret_payouts p ON p.unit_id=u.id WHERE u.order_id=$1`,
    int(orderId));
  return {...r,returned:Number(r.returned),blocked:r.active||r.disputed||Number(r.returned)>0};
}
async function history(db,{userId,kind,orderId}){
  const order=await one(db,`SELECT greatest(round(o.total*100)::bigint,ut.paid) AS paid,
    o.details->>'payment' AS payment,ut.movements FROM orders o
    JOIN level_spending s ON s.order_id=o.id JOIN iam_memberships m ON m.user_id=o.user_id AND m.kind=s.kind
    JOIN led_credits lc ON lc.order_id=o.id
    LEFT JOIN ut_state ut ON ut.order_id=o.id AND ut.ref=lc.ref AND ut.revision=o.edit_revision
      AND ut.posted AND ut.issue IS NULL
    WHERE o.id=$1 AND o.user_id=$2 AND s.kind=$3 AND m.status='approved'`,int(orderId),userId,kind);
  permit(order);
  let paid=Number(order.paid);
  if(order.payment==='online'&&order.movements){
    // A late payment may be confirmed by the bank before UT records it.
    // Read only verified attempts. De-duplicate the same deposit by bank key.
    const bank=await many(db,`SELECT s.bank_id AS "bankId",a.amount FROM pay_attempts a
      JOIN pay_sandbox s ON s.attempt_id=a.id WHERE a.order_id=$1 AND a.status='paid'
        AND s.status='paid' AND a.amount=s.amount AND a.merchant_number=s.merchant_number`,orderId);
    const charges=require('./pay').combine(order.movements,bank.map(r=>({...r,amount:Number(r.amount)})));
    if(!charges.manual)paid=Math.max(paid,charges.paid);
  }
  const items=await many(db,`SELECT p.amount,p.paid_at AS at FROM ret_units u JOIN ret_payouts p ON p.unit_id=u.id
    WHERE u.order_id=$1 ORDER BY p.paid_at,p.id`,orderId);
  const operations=items.map(r=>({at:r.at,amount:Number(r.amount)}));
  const returned=operations.reduce((n,v)=>n+v.amount,0);
  return {paid,returned,remaining:Math.max(0,paid-returned),operations};
}

async function panel(db,req,order,{staff=false}={}){
  const id=int(order.id??order.order_id);
  if(!await one(db,'SELECT FROM led_credits WHERE order_id=$1',id))return html``;
  if(staff){
    const u=await require('./crm').actor(db,req.user);
    const o=await getOrder(db,id);
    if(!u.is_admin&&!isLead(u)&&o.worker!==u.id)return html``;
    return html`<a href="${desk}/${id}" class="btn">Возвраты</a>`;
  }
  const h=await history(db,{userId:req.user.id,kind:req.iam?.kind,orderId:id});
  return h.operations.length?html`<a href="/app/profile/orders/${id}/returns">Возвращено · ${rub(h.returned/100)}</a>`:html``;
}
async function list(db,u){
  await alerts(db);
  return many(db,`SELECT o.id,count(DISTINCT r.id) FILTER(WHERE r.status='pending') AS pending,
    coalesce(sum(x.due) FILTER(WHERE x.due_at<=now() AND x.issue IS NULL),0) AS overdue,
    count(x.issue) FILTER(WHERE NOT x.voided AND x.kept IS NULL) AS issues
    FROM led_credits lc JOIN orders o ON lc.order_id=o.id LEFT JOIN crm_clients c ON c.uid=o.user_id
    LEFT JOIN crm_open_orders a ON a.order_id=o.id LEFT JOIN ret_claims r ON r.order_id=o.id
    LEFT JOIN ret_control x ON x.claim_id=r.id
    WHERE $1 OR (CASE WHEN c.lease IS NULL THEN c.manager ELSE a.worker END)=$2
    GROUP BY o.id ORDER BY issues DESC,overdue DESC,pending DESC,o.id DESC`,u.is_admin||isLead(u),u.id);
}
async function card(db,u,id){
  const order=await getOrder(db,id);
  permit(isLead(u)||u.is_admin||order.worker===u.id);
  const data=await details(db,order);
  const reserved=new Map();
  for(const item of data.items)if(!item.voided&&!item.kept)reserved.set(item.product,(reserved.get(item.product)||0)+1);
  for(const p of data.products)p.available=p.units-(reserved.get(p.id)||0);
  for(const claim of data.claims)if(claim.status==='pending'){
    claim.gift=review(data.products,claim.id,data.claims,data.items,data.actions);
  }
  const accepting=(await points.list(db)).filter(p=>p.accepting);
  for(const c of data.claims)c.pointHeld=points.needsPoint(c)&&!accepting.some(p=>p.version===c.return_point);
  return {...data,accepting,version:data.actions[0]?.id||0,canRetry:isLead(u)||u.is_admin};
}
async function reviewClaim(db,order,id){
  if(!order.snapshot.lines.some(p=>p.gift))return null;
  const data=await details(db,order);
  return review(data.products,id,data.claims,data.items,data.actions);
}
async function details(db,order){
  // Read the form version first. A concurrent receipt can make the rendered
  // form stale, but it can never stamp old quantities with a newer version.
  const actions=await many(db,`SELECT e.*,u.name FROM ret_events e JOIN ret_claims c ON c.id=e.claim_id
    LEFT JOIN users u ON u.id=e.actor WHERE c.order_id=$1 ORDER BY e.id DESC`,order.id);
  const claims=await many(db,'SELECT * FROM ret_claims WHERE order_id=$1 ORDER BY id DESC',order.id);
  const items=await many(db,`SELECT *,(${awaitingPoints} AND paid>0) AS awaiting_points
    FROM ret_control WHERE order_id=$1 ORDER BY id`,order.id);
  const lines=products(order);
  const gifts=new Map(lines.filter(p=>p.gift).map(p=>[p.id,p]));
  for(const u of items){
    const p=gifts.get(u.product);
    if(p&&p.units)u.discount=part(p.discount,u.ordinal,p.units);
  }
  return {id:order.id,products:lines,claims,items,actions};
}
module.exports={request,decision,receipt,tranche,match,remainder,evidence,complete,canKeep,
  handle,list,card,payment,warehouse,history,panel,signal,desk,alerts};
