'use strict';

const {isDeepStrictEqual}=require('node:util');
const level=require('./level');
const DAY=86400000;
function check(ok,message='Проверьте данные начисления.',status=422){
  if(!ok)throw Object.assign(new Error(message),{levelStatus:status});
}
function conflict(ok){check(ok,'Данные заказа изменились. Проверьте расчёт.',409);}
function int(n,min=0,max=Number.MAX_SAFE_INTEGER){
  check(Number.isSafeInteger(n)&&n>=min&&n<=max);
  return n;
}
function split(total,count,units){
  int(units,1);int(count,0,units);int(total);
  return Number(BigInt(total)*BigInt(count)/BigInt(units));
}

async function referral(ctx,{first,eligible,months,rate,end}){
  const reward=eligible.reduce((sum,cash,i)=>sum+(!end||months[i]<end?
    level.reward(cash,Math.round(rate*100)):0),0);
  return {reward:int(first)+reward};
}
async function restore(ctx,{spent,units,returned}){
  return {restore:split(spent,returned,units)};
}
async function adjust(ctx,{earnedKept,previouslyEarned,alreadyReversed}){
  return {extraReversal:Math.max(0,int(previouslyEarned)-int(earnedKept)-int(alreadyReversed))};
}
async function firstAgain(ctx,{qualified,fullyReturned}){
  const excluded=new Set(fullyReturned);
  return {first:qualified.find(id=>!excluded.has(id))??null};
}

function lineSnapshot(q,lines){
  const ids=new Set();
  let cash=0,redeemed=0;
  const safe=lines.map(l=>{
    const id=int(l.id,1),qty=int(l.qty,1);
    check(!ids.has(id));
    ids.add(id);
    cash+=int(l.cash);
    redeemed+=int(l.redeemed);
    const gift=int(l.gift??0,0,qty);
    check(gift<qty||!l.cash&&!l.redeemed);
    const line={id,qty,cash:l.cash,redeemed:l.redeemed,gift};
    if(l.unit!=null)line.unit=int(l.unit,1);
    if(l.discount!=null)line.discount=int(l.discount);
    if(gift&&l.giftBasis){
      const {ids,required,minimum,prices,groups}=l.giftBasis;
      check(Array.isArray(ids)&&Array.isArray(prices));
      if(l.giftBasis.separate===true){
        check(ids.length>0&&!ids.includes(id)&&ids.every(k=>lines.some(p=>p.id===k&&!p.gift)));
      }else check(ids.includes(id));
      line.giftBasis={ids:ids.map(i=>int(i,1)),required:int(required,1),minimum:int(minimum),
        prices:prices.map(p=>({id:int(p.id,1),unit:int(p.unit,1)}))};
      if(l.giftBasis.separate===true)line.giftBasis.separate=true;
      if(groups)line.giftBasis.groups={buy:int(groups.buy,1),free:int(groups.free,1),repeat:int(groups.repeat,1)};
    }
    return line;
  });
  if(lines.length)conflict(q.turnover===cash&&q.redeem*100===redeemed);
  return safe;
}

// Every writer runs inside its caller's transaction. The buyer lock serializes
// spending, reversals and referrals for multiple orders from the same account.
async function lock(db,orderId){
  const {rows:[s]}=await db.query('SELECT user_id FROM level_spending WHERE order_id=$1',[int(orderId,1)]);
  if(!s)return null;
  await db.query('SELECT FROM users WHERE id=$1 FOR UPDATE',[s.user_id]);
  return current(db,orderId);
}
async function current(db,id){
  const {rows:[s]}=await db.query(`SELECT d.*,c.ref AS credited,c.rate_bps,c.earned AS credited_earned,x.order_id AS cancelled
    FROM led_debits d LEFT JOIN led_credits c USING(order_id) LEFT JOIN led_cancellations x USING(order_id)
    WHERE d.order_id=$1 ORDER BY d.revision DESC LIMIT 1`,[id]);
  return s;
}
async function post(db,{userId,kind,amount,source,expiresAt=null,version=null}){
  if(!amount)return;
  await db.query(`INSERT INTO level_lots(user_id,kind,amount,source,expires_at,version_id)
    VALUES ($1,$2,$3,$4,$5,$6)`,[userId,kind,amount,source,expiresAt,version]);
}

// A cumulative refund restores the prefix of the original lots, in the same
// expiry order in which they were spent. Previously restored dates never move.
async function release(db,s,from,to,event){
  const q=s.snapshot;
  int(to,from,q.redeem);
  const ids=q.allocations.map(a=>a.lotId);
  const {rows}=await db.query(`SELECT id,expires_at,greatest(expires_at,now()+interval '720 hours') AS extended
    FROM level_lots WHERE user_id=$1 AND kind=$2 AND id=ANY($3::int[])`,[s.user_id,s.kind,ids]);
  const byId=new Map(rows.map(r=>[r.id,r]));
  let offset=0;
  const released=[];
  for(const a of q.allocations){
    const lot=byId.get(a.lotId);
    conflict(lot||a.lotId===0);
    const end=offset+a.amount;
    const amount=Math.max(0,Math.min(to,end)-Math.max(from,offset));
    offset=end;
    if(!amount)continue;
    const expiresAt=lot?.expires_at?lot.extended:null;
    if(event)await post(db,{userId:s.user_id,kind:s.kind,amount,expiresAt,version:q.version,
      source:`restore:${s.order_id}:${event}:${a.lotId}`});
    released.push({id:-1-a.lotId,amount,expiresAt});
  }
  conflict(offset===q.redeem);
  return released;
}
function editable(s,x){
  check(s&&x.userId===s.user_id&&x.kind===s.kind,'Нет доступа к заказу.',403);
  conflict(!s.cancelled&&!s.credited);
}
async function reprice(db,x){
  const s=await current(db,x.orderId);
  editable(s,x);
  const extraLots=await release(db,s,0,s.snapshot.redeem);
  return level.quote(db,{userId:x.userId,kind:x.kind,goods:x.goods,requested:x.requested,extraLots});
}
async function amend(db,x){
  const s=await lock(db,x.orderId);
  editable(s,x);
  const {revision,quote:q}=x;
  int(revision,2);
  check(q.userId===s.user_id&&q.kind===s.kind);
  const lines=lineSnapshot(q,x.lines);
  const same=a=>['version','goods','rateBps','limitBps','redeem','earned','balance'].every(k=>q[k]===a[k])&&a.tier.name===q.tier.name;
  if(s.revision===revision){
    // Replaying a pre-upgrade revision must not invent missing prices or terms.
    for(const [i,line] of lines.entries())for(const field of ['unit','discount','giftBasis']){
      if(!Object.hasOwn(s.snapshot.lines[i]||{},field))delete line[field];
    }
    conflict(same(s.snapshot)&&isDeepStrictEqual(s.snapshot.lines,lines));
    return s.snapshot;
  }
  conflict(revision>s.revision);
  await release(db,s,0,s.snapshot.redeem,'edit.'+revision);
  const actual=await level.quote(db,{userId:s.user_id,kind:s.kind,goods:q.goods,requested:q.redeem});
  conflict(same(actual));
  actual.lines=lines;
  await db.query('INSERT INTO led_amendments(order_id,revision,snapshot) VALUES ($1,$2,$3)',[x.orderId,revision,actual]);
  return actual;
}
async function cancel(db,{orderId}){
  const s=await lock(db,orderId);
  if(!s||s.cancelled)return {restored:0};
  conflict(!s.credited);
  await db.query('INSERT INTO led_cancellations(order_id) VALUES ($1)',[orderId]);
  await release(db,s,0,s.snapshot.redeem,'cancel');
  return {restored:s.snapshot.redeem};
}

function program(t,kind){
  const owner=kind==='owner';
  return {first:500,from:2,months:owner?12:3,rateBps:t.referralBps,...t[owner?'family':'colleague']};
}
async function inviter(db,s,at){
  const sql=s.kind==='owner'?
    `SELECT a.breeder_id AS id,c.id AS pending FROM iam_attribution a
      LEFT JOIN iam_attribution_cases c ON c.pet_id=a.pet_id AND c.resolved_at IS NULL
      WHERE a.owner_id=$1`:
    'SELECT referred_by AS id FROM users WHERE id=$1';
  const {rows:[row]}=await db.query(sql,[s.user_id]);
  if(row?.pending)return {pending:row.pending};
  const id=row?.id;
  if(!id||id===s.user_id)return null;
  const approved=await db.query("SELECT FROM iam_memberships WHERE user_id=$1 AND kind='breeder' AND status='approved'",[id]);
  if(!approved.rowCount)return null;
  return {id,rules:await referralTerms(db,id,s.kind,at)};
}
async function referralTerms(db,id,kind,at){
  const q=await level.quote(db,{userId:id,kind:'breeder',now:at});
  return {version:q.version,tier:q.tier.name,...program(q.tier,kind)};
}

// Called in the lead's decision transaction, with the owner already locked.
// Only the adjudicated primary pet can release this case's purchases. A
// fallback pet after unlinking is never entitled to these historical rewards.
async function reconcileAttribution(db,caseId){
  const {rows}=await db.query(`SELECT c.order_id,c.credited_at,a.owner_id,a.breeder_id
    FROM led_credits c JOIN level_purchases p ON p.ref=c.ref
    JOIN iam_attribution_cases d ON d.id=c.attribution_case
    JOIN iam_attribution a ON a.pet_id=d.pet_id AND a.breeder_id=d.new_breeder AND a.owner_id=p.user_id
    WHERE c.attribution_case=$1 AND d.resolved_at IS NOT NULL AND c.inviter IS NULL
      AND p.kind='owner' AND p.cash>p.returned
    ORDER BY c.credited_at,c.order_id FOR UPDATE OF c`,[caseId]);
  if(!rows.length)return;
  for(const r of rows){
    const rules=await referralTerms(db,r.breeder_id,'owner',r.credited_at);
    await db.query('UPDATE led_credits SET inviter=$2,rules=$3 WHERE order_id=$1 AND inviter IS NULL',
      [r.order_id,r.breeder_id,rules]);
  }
  await syncReferrals(db,{user_id:rows[0].owner_id,kind:'owner'},'case.'+caseId);
}

// Recompute referral entitlements without rewriting the original tier, date
// or service history. Delta lots allow a newly qualifying first purchase even
// when its successor had already been paid before the full return.
async function syncReferrals(db,s,event){
  const {rows}=await db.query(`SELECT c.*,p.cash-p.returned AS remaining,
    (SELECT coalesce(sum(l.amount),0) FROM level_lots l WHERE l.kind='breeder' AND l.user_id=c.inviter
      AND l.source LIKE ('referral:'||c.order_id||':%')) AS previous
    FROM led_credits c JOIN level_purchases p ON p.ref=c.ref
    WHERE p.user_id=$1 AND p.kind=$2 AND c.inviter IS NOT NULL ORDER BY c.credited_at,c.order_id`,
    [s.user_id,s.kind]);
  let index=0,firstAt=null;
  for(const r of rows){
    const p=r.rules,cash=Number(r.remaining);
    let due=0;
    if(cash>0){
      ++index;
      if(index===1){
        firstAt=+r.credited_at;
        due=p.first;
      }
      if(index>=p.from&&(!p.months||+r.credited_at<level.anniversary(firstAt,p.months))){
        due+=level.reward(cash,p.rateBps);
      }
    }
    const amount=due-Number(r.previous);
    if(amount)await post(db,{userId:r.inviter,kind:'breeder',version:p.version,amount,
      source:`referral:${r.order_id}:${event}`});
  }
}
// The original tier and terms stay fixed. Only the single-use first purchase
// floor can lapse between checkout and settlement. The buyer lock in qualify
// serializes this read with other credits, including archived purchases.
async function purchaseRate(db,userId,kind,q){
  if(kind!=='breeder'||!(q.rateBps>q.tier?.rateBps))return q.rateBps;
  const prior=await db.query('SELECT 1 FROM level_purchases WHERE user_id=$1 AND kind=$2 LIMIT 1',[userId,kind]);
  return prior.rowCount?q.tier.rateBps:q.rateBps;
}
async function qualify({db},h){
  const none={earned:0,qualified:false};
  if(h.shipped!==true||h.utPaid!==true||h.buyerVerified!==true||h.disputed||!h.ref)return none;
  const s=await lock(db,h.orderId);
  if(!s||s.cancelled)return none;
  if(typeof h.ref!=='string'||!h.ref.trim())return none;
  const key=h.ref.trim();
  if(s.credited)return {...none,qualified:s.credited===key};
  // The buyer lock serializes orders of this account. Never amend an
  // archived purchase, or reuse another order's receipt as a fresh credit.
  if((await db.query('SELECT FROM level_purchases WHERE ref=$1',[key])).rowCount)return none;
  const q=s.snapshot,at=new Date(h.at);
  if(!q.turnover||!Number.isFinite(+at)||!Number.isSafeInteger(h.paid)||h.paid<q.turnover)return none;
  const {rows:[order]}=await db.query('SELECT round(total*100)::bigint AS due FROM orders WHERE id=$1',[h.orderId]);
  if(!order||Number(order.due)>h.paid||Number(order.due)<q.turnover)return none;
  const rate=await purchaseRate(db,s.user_id,s.kind,q);
  const earned=level.reward(q.turnover,rate);
  const ok=await level.recordPurchase(db,{userId:s.user_id,kind:s.kind,ref:h.ref,revision:h.revision,at,
    paid:h.paid,goods:q.goods,redeem:q.redeem,fullyPaid:true,fullyShipped:true,buyerVerified:true});
  if(!ok)return none;
  const ref=await inviter(db,s,at);
  await db.query(`INSERT INTO led_credits(order_id,ref,credited_at,inviter,rules,earned,attribution_case,rate_bps)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,[h.orderId,h.ref.trim(),at,ref?.id,ref?.rules,earned,ref?.pending,rate]);
  await post(db,{userId:s.user_id,kind:s.kind,amount:earned,source:'sale:'+h.orderId,version:q.version});
  if(ref?.id)await syncReferrals(db,s,'sale.'+h.orderId);
  return {earned,qualified:true};
}

function portions(q,lines){
  const items=new Map(q.lines.map(l=>[l.id,l]));
  let cash=0,redeemed=0;
  const counts={},ordinals={};
  for(const l of lines){
    if(!l)return null;
    const old=items.get(l.id);
    if(!old||!items.delete(l.id)||!Number.isSafeInteger(l.qty)||l.qty<1||l.qty>old.qty)return null;
    counts[l.id]=l.qty;
    const paid=old.qty-old.gift;
    // RET can settle individual units out of order. Rebuild their exact shares
    // from the original line, including any rounding remainder on that unit.
    if(l.ordinals!==undefined){
      if(!Array.isArray(l.ordinals)||l.ordinals.length!==l.qty||new Set(l.ordinals).size!==l.qty)return null;
      let lineCash=0;
      for(const i of l.ordinals){
        if(!Number.isSafeInteger(i)||i<1||i>paid)return null;
        lineCash+=split(old.cash,i,paid)-split(old.cash,i-1,paid);
        redeemed+=split(old.redeemed,i,paid)-split(old.redeemed,i-1,paid);
      }
      if(Number(l.cash)!==lineCash)return null;
      ordinals[l.id]=[...l.ordinals].sort((a,b)=>a-b);
      cash+=lineCash;
      continue;
    }
    // Quantity-only adapters must follow the same paid-unit limit as
    // ordinal-based RET. Gift handling belongs to the separate decision.
    if(l.qty>paid)return null;
    const qty=l.qty;
    cash+=split(old.cash,qty,paid);
    redeemed+=split(old.redeemed,qty,paid);
  }
  return {cash,restore:Math.floor(redeemed/100),counts,ordinals};
}
// A cumulative correction must include every unit already matched. Older
// quantity-only calls mean the prefix [1..count]. RET may pay out of order.
async function covers(db,last,parts){
  let previous=last.ordinals;
  if(previous==null&&last.ref.startsWith('RET-')){
    const {rows}=await db.query(`SELECT product,array_agg(ordinal ORDER BY ordinal) AS paid
      FROM ret_units WHERE order_id=$1 AND corrected_at IS NOT NULL GROUP BY product`,[last.order_id]);
    previous=Object.fromEntries(rows.map(r=>[r.product,r.paid]));
    if(rows.some(r=>r.paid.length!==last.lines[r.product])||rows.length!==Object.keys(last.lines).length)return false;
  }
  return Object.entries(last.lines).every(([id,count])=>{
    if(!(parts.counts[id]>=count))return false;
    const before=previous?.[id],after=parts.ordinals[id];
    if(!after)return !before||before.every(n=>n<=parts.counts[id]);
    if(!before)return after[count-1]===count;
    const next=new Set(after);
    return before.length===count&&before.every(n=>next.has(n));
  });
}

async function refund(db,h){
  const none={restored:0,extraReversal:0,matched:false};
  if(h.confirmed!==true||h.matched!==true||typeof h.ref!=='string'||!h.ref||h.ref!==h.ref.trim()||
     !Array.isArray(h.lines)||!h.lines.length)return none;
  const s=await lock(db,h.orderId);
  if(!s?.credited)return none;
  const q=s.snapshot;
  const parts=portions(q,h.lines);
  if(!parts||parts.cash!==h.cash)return none;
  const {rows:[last]}=await db.query(`SELECT * FROM led_refunds WHERE order_id=$1 ORDER BY id DESC LIMIT 1`,[h.orderId]);
  if(last&&(!await covers(db,last,parts)||parts.cash<Number(last.cash)||parts.restore<last.restored))return none;
  if(last&&isDeepStrictEqual(last.lines,parts.counts)){
    return {...none,matched:last.ref===h.ref&&Number(last.cash)===parts.cash&&last.restored===parts.restore};
  }
  const remaining=q.turnover-parts.cash;
  const credit={...q,rateBps:s.rate_bps??q.rateBps,earned:s.credited_earned};
  const kept=level.adjusted(credit,remaining);
  const reversed=credit.earned-kept.earned;
  const restored=parts.restore-(last?.restored||0);
  const extraReversal=reversed-(last?.reversed||0);
  const result=await db.query(`INSERT INTO led_refunds(order_id,ref,cash,lines,restored,reversed,ordinals)
    VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
  [h.orderId,h.ref,h.cash,parts.counts,parts.restore,reversed,parts.ordinals]);
  if(!result.rowCount)return none;
  const event='refund.'+result.rows[0].id;
  await release(db,s,last?.restored||0,parts.restore,event);
  await post(db,{userId:s.user_id,kind:s.kind,source:event,amount:-extraReversal,version:q.version});
  await db.query('UPDATE level_purchases SET returned=$2 WHERE ref=$1',[s.credited,h.cash]);
  await syncReferrals(db,s,event);
  return {matched:true,remaining,restored,extraReversal};
}

module.exports={lineSnapshot,purchaseRate,program,reconcileAttribution,qualify,referral,restore,adjust,firstAgain,refund,cancel,reprice,amend};
