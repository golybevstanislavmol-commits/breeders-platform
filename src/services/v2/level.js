'use strict';

// All amounts are integer kopecks except point counts. A rate of 325 means 3.25%.
const DAY=86400000;
const validKind=k=>k==='owner'||k==='breeder';
const criteria=['turnover','orders','families','colleagues','litters','reviews'];
const fields=['breed','proof','name','city','site'];
const cap=Number.MAX_SAFE_INTEGER;
function check(ok,message='Проверьте условия программы.',status=422) {
  if(!ok) throw Object.assign(new Error(message),{levelStatus:status});
}
function int(n,min=0,max=cap){
  check(Number.isSafeInteger(n) && n>=min && n<=max);
  return n;
}
function ms(value){
  check(value!=null && Number.isFinite(+new Date(value)));
  return +new Date(value);
}
function reward(kopecks,bps){
  return Number(BigInt(int(kopecks))*BigInt(int(bps,0,10000))/1000000n);
}
function anniversary(value,months){
  // Month boundaries follow Moscow civil time, including leap-day purchases.
  const d=new Date(value+3*3600000);
  const day=d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth()+months+1,0);
  d.setUTCDate(Math.min(day,d.getUTCDate()));
  return +d-3*3600000;
}
function model(kind) {
  check(validKind(kind));
  const owner=kind==='owner';
  return {kind,months:12,metric:'turnover',welcome:owner?500:0,welcomeDays:owner?90:0,
    firstBps:owner?0:500,reviewText:150,reviewVideo:200,
    tiers:['Старт','Серебро','Золото'].map((name,i)=>({
      name,rateBps:300+i*100,limitBps:1000+i*500,offers:[],referralBps:owner?0:100+i*25,kits:'',
      all:owner?{turnover:i*1000000,orders:i*5}:i===2?{orders:3}:{turnover:i*5000000},
      any:!owner&&i===2?[{turnover:10000000,colleagues:2,families:4}]:[],
      required:!owner&&i===2?['breed','proof']:[]
    }))};
}

function validate(policy){
  const p=policy;
  check(validKind(p?.kind)&&['turnover','orders'].includes(p.metric));
  const owner=p.kind==='owner';
  int(p.colleagueWelcome??0,0,owner?0:1000000);
  int(p.months,0,120); int(p.firstBps,0,owner?0:10000);
  int(p.welcome,0,owner?1000000:0); int(p.welcomeDays,0,3650);
  int(p.reviewText,0,1000000);int(p.reviewVideo,0,1000000);
  check(owner||p.reviewText===150&&p.reviewVideo===200);
  check(Array.isArray(p.tiers) && p.tiers.length && p.tiers.length<=30);
  const names=new Set();
  for(const [i,t] of p.tiers.entries()){
    check(typeof t?.name==='string' && t.name.trim() && t.name.length<=60 && !names.has(t.name.trim()));
    names.add(t.name.trim());
    int(t.rateBps,0,10000); int(t.limitBps,0,10000); int(t.referralBps,0,owner?0:10000);
    for(const r of [t.family,t.colleague])if(r){
      check(!owner);
      int(r.first,0,1000000);int(r.from,1,2);int(r.months,0,120);int(r.rateBps,0,10000);
    }
    check(Array.isArray(t.offers)&&t.offers.every(x=>typeof x==='string'&&x.length<=100)&&t.offers.length<=100);
    check(typeof t.kits==='string'&&t.kits.length<=500);
    check(Array.isArray(t.required)&&t.required.every(x=>fields.includes(x))&&Array.isArray(t.any)&&t.any.length<=12);
    check(i || !(t.required.length||t.any.length));
    for(const group of [t.all,...t.any]){
      check(group && typeof group==='object'&&!Array.isArray(group) && (group===t.all || Object.keys(group).length));
      for(const [key,n] of Object.entries(group)){
        check(criteria.includes(key)); int(n,group===t.all?0:1,i?cap:0);
      }
    }
    if(owner){
      check(!t.required.length && !t.any.length && Object.keys(t.all).length===2);
      for(const key of ['turnover','orders']) int(t.all[key],i?p.tiers[i-1].all[key]+1:0);
    }
  }
  return p;
}

async function welcome(ctx,{applications,welcome,alreadyGranted}){
  return {granted:int(applications)>0&&!alreadyGranted?int(welcome):0};
}

function allocate(lots,requested,now){
  const time=ms(now);
  const live=lots.filter(lot=>lot.expiresAt==null||ms(lot.expiresAt)>time);
  const byExpiry=lot=>lot.expiresAt==null?Infinity:ms(lot.expiresAt);
  live.sort((a,b)=>byExpiry(a)-byExpiry(b)||a.id-b.id);
  const balance=int(live.reduce((sum,l)=>sum+int(l.amount,-cap),0),-cap);
  const first=live.find(l=>l.amount>0&&l.expiresAt!=null);
  const expiring=first?live.filter(l=>l.amount>0&&byExpiry(l)===byExpiry(first)).reduce((n,l)=>n+l.amount,0):0;
  let left=Math.min(int(requested),Math.max(balance,0));
  const allocations=[];
  for(const l of live) {
    if(left<=0) break;
    if(l.amount<=0) continue;
    const amount=Math.min(left,l.amount);
    allocations.push({lotId:l.id,amount});
    left-=amount;
  }
  return {balance,allocations,expiresAt:first?.expiresAt??null,expiring};
}

function net({goods,redeem=0,paid,returned=0}){
  const due=int(goods)-int(redeem)*100;
  const base=paid==null?due:Math.min(due,int(paid));
  return int(base-int(returned));
}
async function tier(ctx,input){return {turnover:net(input)};}

function protectedAmount(total,gap,bps,balance,requested){
  const limit=reward(total,bps);
  const room=Math.floor(Math.max(int(total)-int(gap),0)/100);
  const maxRedeem=Math.min(limit,room,Math.max(0,int(balance,-cap)));
  const redeem=requested==='max'?maxRedeem:Math.min(int(requested),maxRedeem);
  return {redeem,maxRedeem,protectedThreshold:room<Math.min(limit,balance)};
}
async function protect(ctx,{total,gap,limitPct,requested}){
  return protectedAmount(total,gap,Math.round(limitPct*100),cap,requested);
}

function matches(fieldsByKennel,required){
  return !required.length||fieldsByKennel.some(values=>required.every(field=>values.includes(field)));
}
async function breeder(ctx,{kennels,required}){return {qualified:matches(kennels,required)};}
function withinGrace(days){return days>=0&&days<30;}
async function grace(ctx,{cause,days}){
  return {protected:cause==='window'&&withinGrace(int(days))};
}

function purchases(history,now,months){
  const rows=[],seen=new Set();
  for(const h of history){
    if(h.buyerVerified!==true || h.fullyPaid!==true || h.fullyShipped!==true || h.disputed ||
        !h.ref || h.paid==null || ms(h.at)>now || seen.has(h.ref)) continue;
    if(int(h.paid)<net({...h,paid:null,returned:0})) continue;
    seen.add(h.ref);
    const at=ms(h.at);
    rows.push({at,cash:net(h),end:months?anniversary(at,months):Infinity});
  }
  return rows;
}

function inspect(p,t,stats,kennels) {
  const all=p.kind==='owner'?{[p.metric]:t.all[p.metric]}:t.all;
  const criterion=([key,need])=>({key,need,have:stats[key],missing:Math.max(0,need-stats[key])});
  const required=Object.entries(all).map(criterion);
  const choices=t.any.map(group=>Object.entries(group).map(criterion));
  const qualified=matches(kennels,t.required) && required.every(x=>!x.missing) &&
    choices.every(group=>group.some(x=>!x.missing));
  // Of the options not already fulfilled, only turnover can change when a
  // redemption is edited. The order itself still counts exactly once.
  const gap=Math.max(0,...required.filter(x=>x.key==='turnover').map(x=>x.missing),
    ...choices.filter(group=>group.every(x=>x.missing)).flat().filter(x=>x.key==='turnover').map(x=>x.missing));
  return {qualified,gap,required,choices,fields:t.required,kennelMet:matches(kennels,t.required)};
}

function calculate(policy,{now=new Date(),goods=0,requested=0,balance=0,history=[],metrics={},kennels=[],effectiveAt}={}){
  const p=validate(policy),time=ms(now);
  int(goods);
  const rows=purchases(history,time,p.months);
  const statsAt=at=>{
    const stats={orders:0,turnover:0};
    for(const key of criteria.slice(2)) stats[key]=int(metrics[key]??0);
    for(const row of rows) if(row.at<=at&&row.end>at&&row.cash>0){
      stats.orders++;
      stats.turnover=int(stats.turnover+row.cash);
    }
    return stats;
  };
  const best=stats=>p.tiers.findLastIndex(t=>inspect(p,t,stats,kennels).qualified);
  const stats=statsAt(time),base=best(stats);
  let active=base,grace=null;
  // Only an actual window crossing starts grace. Repeated visits cannot
  // shift the deadline. Recalculate using net facts following a return.
  const expiries=[...new Set(rows.map(r=>r.end).filter(end=>end<=time&&withinGrace((time-end)/DAY)&&
    (effectiveAt==null||end>=ms(effectiveAt))))].sort((a,b)=>b-a);
  for(const cutoff of expiries){
    const previous=best(statsAt(cutoff-1));
    if(previous>active&&best(statsAt(cutoff))<previous){
      active=previous;
      const missing=inspect(p,p.tiers[active],stats,kennels);
      grace={...missing,until:new Date(cutoff+30*DAY)};
    }
  }
  const candidate={...stats,orders:stats.orders+(goods>0?1:0)};
  const crossed=best({...candidate,turnover:int(stats.turnover+goods)});
  const t=p.tiers[Math.max(active,crossed)];
  const gap=crossed>base?inspect(p,p.tiers[crossed],candidate,kennels).gap:0;
  const capInfo=protectedAmount(goods,gap,t.limitBps,balance,requested);
  const turnover=net({goods,redeem:capInfo.redeem});
  const rateBps=Math.max(t.rateBps,!rows.length?p.firstBps:0);
  const earned=reward(turnover,rateBps);
  const next=p.tiers[active+1];
  return {...capInfo,tier:t,rateBps,limitBps:t.limitBps,goods,turnover,earned,balance,
    projectedBalance:int(balance-capInfo.redeem+earned,-cap),current:p.tiers[active],stats,grace,
    next:next?{name:next.name,...inspect(p,next,stats,kennels)}:null};
}

function compare(policy,input){
  return Object.fromEntries(['turnover','orders'].map(metric=>[metric,calculate({...policy,metric},input)]));
}
function adjusted(saved,remainingCash){
  int(remainingCash,0,saved.turnover);
  const earned=reward(remainingCash,saved.rateBps);
  return {earned,delta:earned-saved.earned};
}
module.exports={model,validate,calculate,compare,adjusted,allocate,welcome,tier,protect,breeder,grace,criteria,fields};


async function terms(db,kind,at=new Date()){
  check(validKind(kind));
  const {rows:[row]}=await db.query(`SELECT id,policy,starts_at FROM level_versions
    WHERE kind=$1 AND starts_at<=$2 ORDER BY starts_at DESC LIMIT 1`,[kind,new Date(ms(at))]);
  check(row&&row.policy.kind===kind,'Версия условий недоступна.',409);
  return {version:row.id,policy:validate(row.policy),effectiveAt:row.starts_at};
}

// Only the trusted UT / LED adapter calls this in a transaction. HTTP requests
// cannot publish purchases. Ref must identify the same UT order in every feed.
async function recordPurchase(db,h){
  if(!h.ref || !h.buyerVerified || !h.fullyPaid || !h.fullyShipped || h.disputed || h.paid==null) return false;
  check(typeof h.ref==='string'&&h.ref.trim()&&h.ref.length<=160&&validKind(h.kind));
  const cash=net({...h,paid:null,returned:0});
  if(!cash||int(h.paid)<cash||h.buyerVerified!==true||h.fullyPaid!==true||h.fullyShipped!==true)return false;
  const uid=int(h.userId,1);
  await db.query('SELECT FROM users WHERE id=$1 FOR UPDATE',[uid]);
  const result=await db.query(`INSERT INTO level_purchases(ref,user_id,kind,revision,credited_at,archive,cash,returned)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT(ref) DO UPDATE SET revision=$4,returned=$8
    WHERE level_purchases.user_id=$2 AND level_purchases.kind=$3 AND level_purchases.revision<$4
      AND level_purchases.cash=$7`,
  [h.ref.trim(),uid,h.kind,int(h.revision,1),new Date(ms(h.at)),!!h.archive,cash,int(h.returned??0,0,cash)]);
  return !!result.rowCount;
}

async function wallet(db,userId,kind,now){
  // JavaScript Date and the pg timestamp parser retain milliseconds. Compare
  // against the exclusive next millisecond for both credits and debits, so a
  // just-issued welcome lot is visible even if now() stored extra microseconds.
  const args=[userId,kind,new Date(ms(now))];
  const lots=(await db.query(`SELECT id,amount,expires_at AS "expiresAt" FROM level_lots
    WHERE user_id=$1 AND kind=$2 AND issued_at<$3::timestamptz+interval '1 millisecond' ORDER BY id`,args)).rows;
  // Legacy entries belong only to the breeder. Lot 0 represents this balance.
  if(kind==='breeder')lots.push({id:0,amount:await require('../../points').balance(db,userId)});
  const spent=(await db.query(`SELECT (a->>'lotId')::int AS id,sum((a->>'amount')::int)::int AS used
    FROM led_debits s CROSS JOIN LATERAL jsonb_array_elements(s.snapshot->'allocations') a
    WHERE user_id=$1 AND kind=$2 AND created_at<$3::timestamptz+interval '1 millisecond' GROUP BY 1`,args)).rows;
  const used=new Map(spent.map(x=>[x.id,x.used]));
  return lots.map(l=>({...l,amount:l.amount-(used.get(l.id)||0)}));
}

async function breederProfile(db,uid,now){
  const {rows}=await db.query(`SELECT k.title,k.city,k.breeds,k.website,p.checked_at FROM kennel_sites k
    LEFT JOIN level_kennel_proofs p ON p.kennel_id=k.id WHERE k.user_id=$1 ORDER BY k.id`,[uid]);
  const kennels=rows.map(row=>[row.breeds?.trim()&&'breed',row.checked_at&&+row.checked_at<=now&&'proof',
    row.title?.trim()&&'name',row.city?.trim()&&'city',row.website?.trim()&&'site'].filter(Boolean));
  const {rows:[metrics]}=await db.query(`WITH active AS (
    SELECT DISTINCT user_id,kind FROM level_purchases WHERE credited_at<$2::timestamptz+interval '1 millisecond' AND cash>returned)
    SELECT
      (SELECT count(*)::int FROM iam_attribution a JOIN active x ON x.user_id=a.owner_id AND x.kind='owner'
        WHERE a.breeder_id=$1 AND NOT EXISTS(SELECT FROM iam_attribution_cases c
          WHERE c.pet_id=a.pet_id AND c.resolved_at IS NULL)) AS families,
      (SELECT count(*)::int FROM users u JOIN active x ON x.user_id=u.id AND x.kind='breeder'
        WHERE u.referred_by=$1 AND u.id<>$1) AS colleagues,
      (SELECT count(*)::int FROM litters WHERE user_id=$1 AND status='confirmed') AS litters,
      (SELECT count(*)::int FROM reviews WHERE user_id=$1 AND status='accepted')+
      (SELECT count(*)::int FROM home_reviews WHERE user_id=$1 AND kind='breeder' AND status='approved') AS reviews`,[uid,now]);
  return {kennels,metrics};
}

async function quote(db,input){
  const estimate=await estimator(db,input);
  return estimate(input.goods,input.requested);
}

// Reuse one server-side snapshot for a catalog page, including all previews.
// The resulting closure is local to the request and is never a saved quote.
async function estimator(db,{userId,kind,now=new Date(),extraLots=[]}){
  check(validKind(kind)&&int(userId,1));
  const permitted=await db.query("SELECT FROM iam_memberships WHERE user_id=$1 AND kind=$2 AND status='approved'",[userId,kind]);
  check(permitted.rowCount,'Нет доступа к программе.',403);
  const {version,policy,effectiveAt}=await terms(db,kind,now);
  const lots=await wallet(db,userId,kind,now);
  lots.push(...extraLots);
  const {balance}=allocate(lots,0,now);
  const history=(await db.query(`SELECT ref,credited_at AS at,cash,returned FROM level_purchases
    WHERE user_id=$1 AND kind=$2 AND credited_at<$3::timestamptz+interval '1 millisecond'`,[userId,kind,new Date(ms(now))])).rows.map(h=>({
    ref:h.ref,goods:Number(h.cash),paid:Number(h.cash),returned:Number(h.returned),at:h.at,
    buyerVerified:true,fullyShipped:true,fullyPaid:true}));
  const extra=kind==='breeder'?await breederProfile(db,userId,new Date(ms(now))):{};
  return (goods=0,requested=0)=>{
    const result=calculate(policy,{now,goods,requested,balance,history,...extra,effectiveAt});
    return {...result,...allocate(lots,result.redeem,now),version,userId,kind,effectiveAt,metric:policy.metric,
      months:policy.months,reviewText:policy.reviewText,reviewVideo:policy.reviewVideo};
  };
}

// ORD owns the surrounding transaction and validates the post-discount goods
// against actual line totals. Never take a quote supplied by a browser.
async function spend(db,{userId,kind,orderId,quote:shown,lines=[]}){
  const conflict=ok=>check(ok,'Условия изменились. Подтвердите новый расчёт.',409);
  check(shown&&shown.userId===userId&&shown.kind===kind,'Проверьте участника.',403);
  await db.query('SELECT FROM users WHERE id=$1 FOR UPDATE',[userId]);
  const order=await db.query('SELECT FROM orders WHERE id=$1 AND user_id=$2',[orderId,userId]);
  check(order.rowCount,'Заказ не найден.',404);
  const {rows:[old]}=await db.query('SELECT snapshot FROM level_spending WHERE order_id=$1',[orderId]);
  const current=old?.snapshot??await quote(db,{userId,kind,goods:shown.goods,requested:shown.redeem});
  conflict(['kind','userId','version','goods','rateBps','limitBps','redeem','earned','balance'].every(k=>current[k]===shown[k])
    && current.tier.name===shown.tier.name && require('node:util').isDeepStrictEqual(current.allocations,shown.allocations));
  if(old) return old.snapshot;
  current.lines=require("./led").lineSnapshot(current,lines);
  await db.query(`INSERT INTO level_spending(order_id,user_id,kind,version_id,snapshot)
    VALUES($1,$2,$3,$4,$5)`,[orderId,userId,kind,current.version,current]);
  return current;
}
Object.assign(module.exports,{terms,recordPurchase,quote,estimator,spend,reprice:(...args)=>require('./led').reprice(...args),amend:(...args)=>require('./led').amend(...args),anniversary,reward});
