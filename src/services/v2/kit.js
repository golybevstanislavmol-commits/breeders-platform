'use strict';

const {stop}=require('./crmCalendar');
const level=require('./level');
const {stockJoin,stockSql}=require('./skuStock');
const {unitSize}=require('../../catalog');
const {isLead}=require('../../department');
const {ref}=require('../../onec/identity');
const one=async(db,q,...args)=>(await db.query(q,args)).rows[0];
const rows=async(db,q,...args)=>(await db.query(q,args)).rows;
const need=(ok,msg='Проверьте данные программы.',status=422)=>{if(!ok)stop(status,msg);};
const permit=ok=>need(ok,'Нет доступа к помёту.',403);
const conflict=ok=>need(ok,'Условия изменились. Проверьте количество и заказ.',409);
const num=(v,min=1,max=2147483647)=>{
  need(['string','number'].includes(typeof v)&&/^\d{1,10}$/.test(v)&&+v>=min&&+v<=max);
  return +v;
};
function text(s){
  need(typeof s==='string'&&s.trim()&&s.length<=100&&!s.includes('\0'));
  return s.trim();
}
const lead=u=>isLead(u)||u.is_admin;
const day=86400000;
const localDate=()=>new Date(Date.now()+3*3600000).toISOString().slice(0,10);
async function litter(ctx,{publish}){return {published:publish===true};}
async function eligibility(ctx,{kg,perKit,babies}){return {available:Math.min(babies,Math.floor(kg/perKit))};}
async function reserve(ctx,{capacity,requested}){return {reserved:Math.min(capacity,requested.reduce((s,n)=>s+n,0))};}
async function shipKit(ctx,{feed,accessory,approved}){return {complete:Math.min(approved,feed,accessory)};}
async function releaseKit(ctx,{reserved,shipped,cancelled}){return {released:cancelled&&!shipped?reserved:0};}

function program(b){
  need(['cat','dog'].includes(b.species)&&['weight','amount','quantity'].includes(b.metric));
  need(['kit','items'].includes(b.mode)&&typeof b.parts==='string'&&typeof b.skus==='string');
  const parts=b.parts.trim().split(/\r?\n/).map(s=>{
    const [sku,qty,extra]=s.trim().split(/\s+/);
    need(!extra);
    return {sku:text(sku),qty:num(qty,1,1000)};
  });
  need(parts.length<=30&&new Set(parts.map(p=>p.sku)).size===parts.length);
  need(b.mode!=='kit'||parts.length===1&&parts[0].qty===1,'Для готового набора укажите один артикул и количество 1.');
  const skus=[...new Set(b.skus.split(',').map(s=>text(s)))];
  need(skus.length<=200);
  const scale={weight:1000,amount:100,quantity:1}[b.metric];
  const raw=text(b.target).replace(',','.');
  need(/^\d{1,7}(?:\.\d{1,3})?$/.test(raw)&&(!raw.includes('.')||raw.split('.')[1].length<=Math.log10(scale)));
  const target=num(Math.round(Number(raw)*scale));
  return {age:num(b.age,0,3650),days:num(b.days,1,3650),limit:num(b.limit,1,5000),perBaby:num(b.perBaby,1,100),
    target,metric:b.metric,enabled:b.enabled==='1',reuse:b.reuse==='1',current:b.current==='1',proof:b.proof==='1',
    skus,parts,mode:b.mode};
}
async function save(db,u,b){
  permit(u.is_admin);
  const p=program(b);
  const {policy}=await level.terms(db,'breeder');
  need(policy.tiers.some(t=>t.name===b.tier),'Выберите действующий уровень.');
  for(const part of p.parts){
    const products=await rows(db,`SELECT p.id FROM products p WHERE p.sku=$1 AND p.active AND
      (p.onec_ref IS NOT NULL OR EXISTS (SELECT FROM sku_inventory s WHERE s.product_id=p.id AND s.demo))`,part.sku);
    need(products.length===1,'Для каждого артикула нужен один товар с привязкой 1С или тестовым остатком.');
  }
  await db.query('INSERT INTO kit_programs(species,tier,actor,policy) VALUES ($1,$2,$3,$4)',[b.species,b.tier,u.id,p]);
}
async function mine(db,req){
  permit(req.iam?.kind==='breeder'&&req.iam.status==='approved');
  permit(await one(db,`SELECT m.user_id FROM iam_memberships m JOIN iam_active a USING(user_id,kind)
    WHERE m.user_id=$1 AND m.kind='breeder' AND a.epoch=$2 AND m.status='approved' FOR SHARE`,
    req.user.id,req.iam.epoch));
  return req.user.id;
}
async function get(db,id){
  const l=await one(db,`SELECT l.*,l.birth_date::text AS birth,k.title,k.species,
    x.verified_at,x.requested,x.requested_at,x.legacy_id,
    EXISTS(SELECT FROM level_kennel_proofs z WHERE z.kennel_id=k.id) AS proof
    FROM site_litters l JOIN kennel_sites k ON k.user_id=l.user_id AND k.id=l.kennel_id
    LEFT JOIN kit_litters x ON x.litter_id=l.id WHERE l.id=$1`,num(id));
  need(l,'Помёт не найден.',404);
  return l;
}
async function edit(db,uid,b){
  if(b.action==='create'){
    const kennel=num(b.kennel),total=num(b.total,1,100),birth=text(b.birth);
    need(/^\d{4}-\d\d-\d\d$/.test(birth)&&Number.isFinite(+new Date(birth))&&
      new Date(birth).toISOString().slice(0,10)===birth&&birth<=localDate());
    permit(await one(db,'SELECT id FROM kennel_sites WHERE user_id=$1 AND id=$2 FOR SHARE',uid,kennel));
    const {id}=await one(db,`INSERT INTO site_litters(user_id,kennel_id,breed,birth_date,total,available,is_public)
      VALUES ($1,$2,$3,$4,$5,$5,false) RETURNING id`,uid,kennel,text(b.breed),birth,total);
    await db.query(`INSERT INTO offspring(user_id,kennel_id,litter_id,name,sort,is_public)
      SELECT $1,$2,$3,'Малыш '||n,n,false FROM generate_series(1,$4::int) n`,[uid,kennel,id,total]);
    return id;
  }
  const l=await get(db,b.id);
  permit(l.user_id===uid);
  if(['publish','hide'].includes(b.action)){
    const visible=b.action==='publish';
    await db.query('UPDATE site_litters SET is_public=$1 WHERE id=$2 AND user_id=$3',[visible,l.id,uid]);
    await db.query("UPDATE offspring SET is_public=$1 WHERE litter_id=$2 AND user_id=$3 AND status='available'",[visible,l.id,uid]);
  }else{
    need(b.action==='request'&&l.birth&&l.total>0&&l.breed,'Заполните породу, дату рождения и число малышей.');
    await db.query(`INSERT INTO kit_litters(litter_id,requested,requested_at) VALUES ($1,$2,now())
      ON CONFLICT(litter_id) DO UPDATE SET requested=excluded.requested,requested_at=now()`,[l.id,num(b.count,1,5000)]);
  }
  return l.id;
}

async function allowed(db,u,uid,orderId){
  if(lead(u))return;
  const assigned=await one(db,`SELECT manager FROM crm_clients WHERE uid=$1 AND lease IS NULL`,uid);
  if(assigned?.manager===u.id)return;
  permit(orderId&&await one(db,`SELECT order_id FROM crm_open_orders WHERE order_id=$1 AND worker=$2 AND uid=$3`,orderId,u.id,uid));
}
async function verify(db,u,id){
  const l=await get(db,id);
  await allowed(db,u,l.user_id);
  need(l.requested&&l.breed&&l.birth&&l.total>0);
  const claim=await one(db,'SELECT verified_at FROM kit_litters WHERE litter_id=$1 FOR UPDATE',l.id);
  if(claim.verified_at)return;
  // Existing breeder tier logic reads this projection, never a second form.
  const legacy=await one(db,`INSERT INTO litters(user_id,breed,birth_date,puppies,status)
    VALUES ($1,$2,$3,$4,'confirmed') RETURNING id`,l.user_id,l.breed,l.birth,l.total);
  await db.query('UPDATE kit_litters SET verified_at=now(),verified_by=$1,legacy_id=$2 WHERE litter_id=$3',[u.id,legacy.id,l.id]);
}
async function order(db,id,lock=false){
  const o=await one(db,`SELECT id,user_id,status,edit_revision,items,details FROM orders
    WHERE id=$1 AND details->>'kind'='breeder' ${lock?'FOR UPDATE':''}`,num(id));
  need(o,'Заказ заводчика не найден.',404);
  return o;
}
async function purchases(db,l,p,o){
  const facts=await rows(db,`SELECT s.order_id AS id,o.items,c.credited_at,coalesce(r.lines,'{}') AS returned
    FROM level_spending s JOIN led_credits c USING(order_id) JOIN orders o ON o.id=c.order_id
    LEFT JOIN LATERAL (SELECT lines FROM led_refunds WHERE order_id=o.id ORDER BY id DESC LIMIT 1) r ON true
    WHERE s.user_id=$1 AND s.kind='breeder' AND c.credited_at<=now() ORDER BY c.credited_at,s.order_id`,l.user_id);
  if(p.current&&o&&!facts.some(x=>x.id===o.id))facts.push({...o,returned:{},draft:true});
  const credits=[],excluded=[];
  for(const f of facts){
    if(!f.draft&&+f.credited_at<+l.requested_at-p.days*day){
      excluded.push({order:f.id,reason:'вне срока программы'});
      continue;
    }
    if(!f.draft&&+f.credited_at>+l.requested_at&&!p.current)continue;
    for(const item of f.items){
      if(!p.skus.includes(item.sku))continue;
      const count=item.qty-(item.gift||0);
      const returned=f.returned[item.id]||0;
      const kept=count-returned;
      const grams=unitSize(item.pack||'');
      const available=p.metric==='amount'?item.cash-Math.floor(item.cash*returned/count):
        p.metric==='weight'?grams*kept:kept;
      if(kept<=0||!Number.isSafeInteger(available)||available<=0){
        excluded.push({order:f.id,reason:kept<=0?'товар возвращён или подарен':'нет подходящей единицы измерения'});
        continue;
      }
      credits.push({order:f.id,product:item.id,sku:item.sku,available,capacity:count});
    }
  }
  return {credits,excluded};
}
async function stock(db,parts,warehouse,exclude){
  if(!ref(warehouse))return 0;
  const quantities=new Map();
  for(const part of parts){
    const found=await rows(db,`SELECT stock.item AS onec_ref,stock.variant AS onec_variant,stock.units AS onec_units,(${stockSql})::int AS available
      FROM products p LEFT JOIN sku_inventory stock ON ${stockJoin} AND stock.warehouse=$2::uuid
      WHERE p.sku=$1 AND p.active AND p.onec_issue IS NULL`,part.sku,warehouse);
    const item=found[0];
    if(found.length!==1||!item.available||!item.onec_units)return 0;
    const key=item.onec_ref+'/'+item.onec_variant;
    const group=quantities.get(key)??{available:item.available,required:0,item};
    group.required+=item.onec_units*part.qty;
    quantities.set(key,group);
  }
  let result=Infinity;
  for(const {item,required,available} of quantities.values()){
    const used=await one(db,`SELECT coalesce(sum(stock.units*(a->>'qty')::int*(b.approved-b.shipped)),0) AS amount
      FROM kit_bookings b CROSS JOIN LATERAL jsonb_array_elements(b.parts) a JOIN products p ON p.sku=a->>'sku'
      JOIN sku_inventory stock ON ${stockJoin} AND stock.warehouse=b.warehouse
      WHERE b.warehouse=$1 AND b.released_at IS NULL AND b.id<>$2 AND stock.item=$3
        AND stock.variant=$4::uuid`,warehouse,exclude,item.onec_ref,item.onec_variant);
    result=Math.min(result,Math.max(0,Math.floor((available-Number(used.amount))/required)));
  }
  return result;
}
async function inspect(db,l,o=null,exclude=0){
  const none=reason=>({available:0,reason,credits:[],excluded:[]});
  if(!l.verified_at)return none('Ожидаем подтверждения помёта.');
  const q=await level.quote(db,{userId:l.user_id,kind:'breeder'});
  const plan=await one(db,'SELECT * FROM kit_programs WHERE species=$1 AND tier=$2 ORDER BY id DESC LIMIT 1',l.species,q.current.name);
  const p=plan?.policy;
  if(!p?.enabled)return none('Для этого уровня программа пока не включена.');
  if(p.proof&&!l.proof)return none('Не подтверждён документ этого питомника.');
  if(p.age&&new Date(localDate())-new Date(l.birth)>p.age*day)return none('Возраст малышей превышает срок программы.');
  const others=await rows(db,`SELECT b.* FROM kit_bookings b JOIN site_litters l ON l.id=b.litter_id
    WHERE l.user_id=$1 AND b.released_at IS NULL AND b.id<>$2`,l.user_id,exclude);
  const issued=others.filter(b=>b.litter_id===l.id).reduce((n,b)=>n+b.approved,0);
  const cap=Math.max(0,Math.min(l.requested,p.limit,l.total*p.perBaby)-issued);
  const {credits,excluded}=await purchases(db,l,p,o);
  let total=0;
  for(const c of credits){
    let reserved=0;
    for(const b of others){
      if(p.reuse&&b.litter_id!==l.id)continue;
      for(const a of b.allocation){
        if(a.order!==c.order||a.product!==c.product)continue;
        reserved+=a.metric===p.metric?a.value:Math.ceil(c.available*a.value/a.base);
      }
    }
    c.free=Math.max(0,c.available-reserved);
    total+=c.free;
    if(!c.free)excluded.push({order:c.order,reason:'покупка уже зачтена'});
  }
  const inventory=o?await stock(db,p.parts,o.details.warehouse,exclude):Infinity;
  const byVolume=Math.floor(total/p.target);
  const available=Math.min(cap,byVolume,inventory);
  const reason=!cap?'Лимит помёта исчерпан.':!byVolume?'Пока не хватает подходящих покупок.':
    !inventory?'На складе нет полного комплекта.':'';
  return {available,credits,excluded,reason,program:plan.id,policy:p};
}
function allocate(info,count){
  let left=info.policy.target*count;
  const result=[];
  for(const c of info.credits){
    if(!left)break;
    if(!c.free)continue;
    const value=Math.min(c.free,left);
    result.push({order:c.order,product:c.product,metric:info.policy.metric,value,base:c.available});
    left-=value;
  }
  conflict(!left);
  return result;
}

async function book(db,u,id,b){
  const o=await order(db,id,true);
  await allowed(db,u,o.user_id,o.id);
  if(b.action==='review'){
    const booking=num(b.booking);
    const result=await db.query(`UPDATE kit_bookings SET issue=NULL WHERE order_id=$1 AND id=$2
      AND shipped>0 AND issue='review_return'`,[o.id,booking]);
    conflict(result.rowCount);
    await db.query('INSERT INTO kit_review_log(booking,actor,reason) VALUES ($1,$2,$3)',[booking,u.id,text(b.reason)]);
    return;
  }
  conflict(o.status==='new'&&o.edit_revision>0);
  const l=await get(db,b.id);
  permit(l.user_id===o.user_id);
  // One allocation lock covers shared purchase capacity and SKU warehouse
  // capacity across breeder accounts. CRM already serializes staff changes.
  await db.query('SELECT pg_advisory_xact_lock(609171)');
  const old=await one(db,`SELECT * FROM kit_bookings WHERE order_id=$1 AND litter_id=$2 AND released_at IS NULL`,o.id,l.id);
  if(b.action==='release'){
    conflict(old&&!old.shipped&&!old.last_revision);
    await db.query('UPDATE kit_bookings SET released_at=now() WHERE id=$1',[old.id]);
    return;
  }
  need(b.action==='reserve');
  conflict(!old);
  const count=num(b.count,1,5000);
  const info=await inspect(db,l,o);
  conflict(count<=info.available);
  await db.query(`INSERT INTO kit_bookings(litter_id,order_id,program_id,revision,approved,actor,warehouse,allocation,parts)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[l.id,o.id,info.program,o.edit_revision,count,u.id,o.details.warehouse,
    JSON.stringify(allocate(info,count)),JSON.stringify(info.policy.parts)]);
}
async function bindings(db,id){
  return rows(db,`SELECT * FROM kit_bookings WHERE order_id=$1 AND released_at IS NULL ORDER BY id FOR UPDATE`,id);
}
async function prepare(db,id){
  const bookings=await bindings(db,id);
  const lines=[];
  if(bookings.length){
    const o=await order(db,id);
    // Once UT has posted these exact zero-price lines, stock and promotions
    // may change. Future reconciliations must use the original allocation.
    const sent=await one(db,'SELECT documents FROM ut_sandbox WHERE order_id=$1',o.id);
    const posted=sent?.documents?.length===1&&sent.documents[0].posted===true?sent.documents[0].items:null;
    for(const b of bookings){
      const expected=b.parts.map(p=>({kitId:b.id,sku:p.sku,qty:p.qty*b.approved}));
      const previous=Array.isArray(posted)?posted.filter(x=>x.kitId===b.id):[];
      if(previous.length){
        if(previous.length!==expected.length||
          !expected.every(x=>previous.some(p=>p.sku===x.sku&&p.qty===x.qty&&!p.cash))){
          return {ok:false,issue:'kit_document_mismatch',lines:[]};
        }
        lines.push(...expected);
        continue;
      }
      const l=await get(db,b.litter_id);
      const info=await inspect(db,l,o,b.id);
      const supplied=b.allocation.every(a=>info.credits.some(c=>c.order===a.order&&c.product===a.product&&c.free>=a.value));
      if(l.user_id!==o.user_id||b.revision!==o.edit_revision||o.status==='cancelled'||
        info.program!==b.program_id||!supplied||info.available<b.approved||b.warehouse!==o.details.warehouse){
        await db.query("UPDATE kit_bookings SET issue='recheck' WHERE id=$1",[b.id]);
        return {ok:false,issue:'kit_recheck',lines:[]};
      }
      lines.push(...expected);
    }
  }
  return {ok:true,lines};
}
async function ship(db,id,{revision,lines}){
  const bookings=await bindings(db,id);
  if(!bookings.length)return {complete:0,pending:0};
  const o=await order(db,id);
  conflict(o.status==='confirmed'||o.status==='delivered');
  num(revision);
  need(Array.isArray(lines));
  for(const line of lines){
    const match=bookings.find(b=>b.id===line.kitId);
    need(match&&match.parts.some(p=>p.sku===line.sku)&&Number.isSafeInteger(line.qty)&&line.qty>=0);
  }
  let complete=0,pending=0;
  for(const b of bookings){
    let count=b.shipped;
    if(revision>b.last_revision){
      const received=lines.filter(l=>l.kitId===b.id);
      const quantities=b.parts.map(p=>Math.floor(received.filter(l=>l.sku===p.sku).reduce((n,l)=>n+l.qty,0)/p.qty));
      const current=Math.min(b.approved,...quantities);
      count=Math.max(count,current);
      const issue=current<b.shipped?'quantity_decreased':quantities.some(n=>n>b.approved)?'excess':
        current<b.approved?'incomplete':null;
      if(received.some(l=>l.qty>0)){
        await db.query(`INSERT INTO kit_shipments(kit_id,revision,lines,complete) VALUES ($1,$2,$3,$4)`,
          [b.id,revision,JSON.stringify(received),count]);
      }
      await db.query(`UPDATE kit_bookings SET shipped=$2,last_revision=$3,
        issue=CASE WHEN issue='review_return' THEN issue ELSE $4 END WHERE id=$1`,[b.id,count,revision,issue]);
    }
    complete+=count;
    pending+=b.approved-count;
  }
  return {complete,pending};
}
async function memberPage(db,userId,filter){
  const kennels=await rows(db,'SELECT id,title,species FROM kennel_sites WHERE user_id=$1 ORDER BY id',userId);
  const list=await rows(db,`SELECT id FROM site_litters WHERE user_id=$1 AND kennel_id IS NOT NULL
    AND ($2::int IS NULL OR kennel_id=$2) AND ($3::int IS NULL OR id=$3) ORDER BY id DESC`,
    userId,filter.kennel?num(filter.kennel):null,filter.id?num(filter.id):null);
  const litters=[];
  for(const entry of list){
    const l=await get(db,entry.id);
    const kids=await rows(db,`SELECT id,name FROM offspring WHERE user_id=$1 AND litter_id=$2
      AND kennel_id=$3 ORDER BY sort,id`,userId,l.id,l.kennel_id);
    const bookings=await rows(db,'SELECT * FROM kit_bookings WHERE litter_id=$1 ORDER BY id',l.id);
    const info=l.requested?await inspect(db,l):null;
    litters.push({l,kids,bookings,info});
  }
  return {kennels,litters};
}
async function staffPage(db,u,id){
  const orderInfo=id?await order(db,id):null;
  if(orderInfo)await allowed(db,u,orderInfo.user_id,orderInfo.id);
  const candidates=await rows(db,`SELECT k.litter_id FROM kit_litters k JOIN site_litters l ON l.id=k.litter_id
    JOIN crm_clients c ON c.uid=l.user_id WHERE ($1::int IS NULL OR c.uid=$1)
    AND ($1::int IS NOT NULL OR $2 OR (c.manager=$3 AND c.lease IS NULL)) ORDER BY k.requested_at`,
    orderInfo?.user_id,lead(u),u.id);
  const list=[];
  for(const x of candidates){
    const l=await get(db,x.litter_id);
    const info=await inspect(db,l,orderInfo);
    const bookings=await rows(db,'SELECT * FROM kit_bookings WHERE litter_id=$1 AND released_at IS NULL ORDER BY id',l.id);
    const orders=orderInfo?[]:await rows(db,`SELECT id FROM orders WHERE user_id=$1 AND details->>'kind'='breeder'
      AND status='new' ORDER BY id DESC`,l.user_id);
    list.push({l,info,bookings,orders});
  }
  return {orderInfo,list};
}

module.exports={litter,eligibility,reserve,shipKit,releaseKit,program,save,edit,mine,verify,book,
  prepare,ship,inspect,memberPage,staffPage};
