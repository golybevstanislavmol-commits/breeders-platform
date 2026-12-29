'use strict';

const {stop}=require('./crmCalendar');
const level=require('./level');
const {stockJoin,stockSql}=require('./skuStock');
const litterActions=require('./kitLitter');
const {packSize}=require('../../catalog');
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
  const version=await one(db,'SELECT max(id) AS id FROM kit_programs WHERE species=$1 AND tier=$2',b.species,b.tier);
  if(b.expected!=null)conflict(num(b.expected,0)===(version.id||0));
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
    WHERE m.user_id=$1 AND m.kind='breeder' AND a.epoch=$2 AND m.status='approved' AND m.revision=$3
      AND EXISTS(SELECT FROM users WHERE id=m.user_id AND access_epoch=$4 AND home_closed_at IS NULL
        AND role='breeder' AND NOT is_admin AND NOT desk_guest) FOR SHARE`,
    req.user.id,req.iam.epoch,req.iam.revision,req.user.access_epoch));
  return req.user.id;
}
async function get(db,id){
  const l=await one(db,`SELECT l.*,l.birth_date::text AS birth,k.title,k.species,
    x.verified_at,x.requested,x.requested_at,x.legacy_id,k.slug,
    EXISTS(SELECT FROM litters prior WHERE prior.user_id=l.user_id AND prior.birth_date=l.birth_date
      AND lower(btrim(prior.breed))=lower(btrim(l.breed)) AND prior.status IN ('pending','confirmed')
      AND NOT EXISTS(SELECT FROM kit_litters linked WHERE linked.legacy_id=prior.id)
      AND NOT EXISTS(SELECT FROM kit_legacy_records h WHERE h.litter_id=prior.id AND h.site_litter_id IS NOT NULL)) AS prior_request,
    EXISTS(SELECT FROM home_pages hp WHERE hp.kennel_id=k.id AND hp.published IS NOT NULL) AS published,
    EXISTS(SELECT FROM level_kennel_proofs z WHERE z.kennel_id=k.id AND z.checked_at<=now()) AS proof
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
    await litterActions.addSlots(db,{user_id:uid,kennel_id:kennel,id},total);
    return id;
  }
  permit(await one(db,'SELECT FROM site_litters WHERE id=$1 AND user_id=$2 FOR UPDATE',num(b.id),uid));
  const l=await get(db,b.id);
  permit(l.user_id===uid);
  if(['publish','hide'].includes(b.action)){
    await litterActions.publish(db,l,b.action==='publish');
  }else if(b.action==='resize'){
    await litterActions.resize(db,l,num(b.total,1,100),num(b.previous,1,100));
  }else{
    need(b.action==='request'&&l.birth&&l.total>0&&l.breed,'Заполните породу, дату рождения и число малышей.');
    need(!l.prior_request||b.different==='1',
      'В прежних заявках есть такая порода и дата рождения. Подтвердите, что это другой помёт.',409);
    await db.query(`INSERT INTO kit_litters(litter_id,requested,requested_at) VALUES ($1,$2,now())
      ON CONFLICT(litter_id) DO UPDATE SET requested=excluded.requested,requested_at=now()
      WHERE kit_litters.requested<>excluded.requested`,[l.id,num(b.count,1,5000)]);
    await litterActions.reviewCount(db,l.id);
  }
  return l.id;
}

async function allowed(db,u,uid,orderId){
  if(lead(u))return 'all';
  const assigned=await one(db,`SELECT manager FROM crm_clients WHERE uid=$1 AND lease IS NULL`,uid);
  if(assigned?.manager===u.id)return 'all';
  permit(orderId&&await one(db,`SELECT order_id FROM crm_open_orders WHERE order_id=$1 AND worker=$2 AND uid=$3`,orderId,u.id,uid));
  return 'order';
}
async function verify(db,u,id,orderId){
  await db.query('SELECT FROM site_litters WHERE id=$1 FOR UPDATE',[num(id)]);
  const l=await get(db,id);
  if(orderId)permit((await order(db,orderId)).user_id===l.user_id);
  await allowed(db,u,l.user_id,orderId);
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
    WHERE s.user_id=$1 AND s.kind='breeder' AND o.user_id=$1 AND o.details->>'kind'='breeder'
      AND o.status<>'cancelled' AND NOT EXISTS(SELECT FROM led_cancellations WHERE order_id=o.id) AND c.credited_at<=now() ORDER BY c.credited_at,s.order_id`,l.user_id);
  if(p.current&&o&&['new','confirmed'].includes(o.status)&&!facts.some(x=>x.id===o.id))facts.push({...o,returned:{},draft:true});
  const credits=[],excluded=[];
  const requestedAt=l.requested_at?+l.requested_at:Date.now();
  for(const f of facts){
    if(!f.items.some(item=>p.skus.includes(item.sku))){
      excluded.push({order:f.id,reason:'нет товаров из программы'});
      continue;
    }
    if(!f.draft&&+f.credited_at<requestedAt-p.days*day){
      excluded.push({order:f.id,reason:'вне срока программы'});
      continue;
    }
    if(!f.draft&&+f.credited_at>requestedAt&&!p.current){
      excluded.push({order:f.id,reason:'покупка после заявки'});
      continue;
    }
    for(const item of f.items){
      if(!p.skus.includes(item.sku))continue;
      const count=item.qty-(item.gift||0);
      const returned=f.returned[item.id]||0;
      const kept=count-returned;
      if(returned>0&&kept>0)excluded.push({order:f.id,reason:'учтён частичный возврат'});
      const grams=packSize(item.pack||'');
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
async function stock(db,parts,o,exclude){
  const warehouse=o.details.warehouse;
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
  // A component can share its base item and stock with an ordinary sale
  // in this order, even if their pack sizes and product ids differ.
  const sold=await rows(db,`SELECT stock.item,stock.variant,sum(stock.units::bigint*x.qty) AS amount
    FROM jsonb_to_recordset($1::jsonb) x(id int,qty int) JOIN sku_inventory stock ON stock.product_id=x.id
    WHERE stock.warehouse=$2 GROUP BY stock.item,stock.variant`,JSON.stringify(o.items),warehouse);
  for(const line of sold){
    const group=quantities.get(line.item+'/'+line.variant);
    if(group)group.available-=Number(line.amount);
  }
  let result=Infinity;
  for(const {item,required,available} of quantities.values()){
    const used=await one(db,`SELECT coalesce(sum(stock.units::bigint*(a->>'qty')::int*(b.approved-b.shipped)),0) AS amount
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
  if(!await one(db,`SELECT FROM iam_memberships m JOIN users u ON u.id=m.user_id
      WHERE m.user_id=$1 AND m.kind='breeder' AND m.status='approved' AND u.home_closed_at IS NULL
        AND u.role='breeder' AND NOT u.is_admin AND NOT u.desk_guest`,l.user_id))
    return none('Нет действующего профиля заводчика.');
  const q=await level.quote(db,{userId:l.user_id,kind:'breeder'});
  const plan=await one(db,'SELECT * FROM kit_programs WHERE species=$1 AND tier=$2 ORDER BY id DESC LIMIT 1',l.species,q.current.name);
  const p=plan?.policy;
  if(!p?.enabled)return none('Для этого уровня программа пока не включена.');
  const blocked=reason=>({...none(reason),policy:p,tier:plan.tier});
  if(p.proof&&!l.proof)return blocked('Не подтверждён документ этого питомника.');
  if(!l.total||!l.birth||!l.breed)return blocked('Заполните породу, дату рождения и число малышей.');
  if(p.age&&new Date(localDate())-new Date(l.birth)>p.age*day)return blocked('Возраст малышей превышает срок программы.');
  const others=await rows(db,`SELECT b.* FROM kit_bookings b JOIN site_litters l ON l.id=b.litter_id
    WHERE l.user_id=$1 AND b.released_at IS NULL AND b.id<>$2`,l.user_id,exclude);
  const issued=others.filter(b=>b.litter_id===l.id).reduce((n,b)=>n+b.approved,0);
  const limit=Math.min(p.limit,l.total*p.perBaby);
  const remaining=Math.max(0,limit-issued);
  const cap=Math.max(0,Math.min(l.requested||limit,limit)-issued);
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
  const inventory=o?await stock(db,p.parts,o,exclude):Infinity;
  const byVolume=Math.floor(total/p.target);
  const projected=Math.min(cap,byVolume,inventory);
  const available=l.verified_at?projected:0;
  const reason=!cap?(remaining?'Чтобы получить ещё, увеличьте количество в заявке.':'Лимит помёта исчерпан.'):!byVolume?'Пока не хватает подходящих покупок.':
    !inventory?'На складе нет полного комплекта.':'';
  return {available,projected,remaining,issued,limit,cap,total,credits,excluded,reason,program:plan.id,policy:p,tier:plan.tier,
    deficit:Math.max(0,cap*p.target-total),stockLimited:inventory<Math.min(cap,byVolume)};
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
  conflict(o.status===(b.action==='refuse'?'confirmed':'new')&&o.edit_revision>0);
  await db.query('SELECT FROM site_litters WHERE id=$1 FOR UPDATE',[num(b.id)]);
  const l=await get(db,b.id);
  permit(l.user_id===o.user_id);
  if(o.details.kennelId)permit(Number(o.details.kennelId)===l.kennel_id);
  // One allocation lock covers shared purchase capacity and SKU warehouse
  // capacity across breeder accounts. CRM already serializes staff changes.
  await db.query('SELECT pg_advisory_xact_lock(609171)');
  const old=await one(db,`SELECT * FROM kit_bookings WHERE order_id=$1 AND litter_id=$2 AND released_at IS NULL`,o.id,l.id);
  if(b.action==='refuse'){
    conflict(old&&b.agreed==='1'&&old.id===num(b.booking)&&o.edit_revision===num(b.revision));
    return require('./kitRelease').refuse(db,u,o.id,old,o.edit_revision,text(b.reason));
  }
  if(b.action==='release'){
    conflict(old&&!old.shipped&&!old.last_revision&&(!b.booking||num(b.booking)===old.id));
    await db.query('UPDATE kit_bookings SET released_at=now(),release_actor=$2 WHERE id=$1',[old.id,u.id]);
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
  // Same lock order as count corrections, even for multiple litters.
  await db.query(`SELECT FROM site_litters l WHERE l.id IN (
    SELECT litter_id FROM kit_bookings WHERE order_id=$1 AND released_at IS NULL)
    ORDER BY l.id FOR SHARE`,[id]);
  const bookings=await bindings(db,id);
  const lines=[];
  if(bookings.length){
    const o=await order(db,id);
    // Once UT has posted these exact zero-price lines, stock and promotions
    // may change. Future reconciliations must use the original allocation.
    const sent=await one(db,'SELECT documents,revision FROM ut_sandbox WHERE order_id=$1',o.id);
    const posted=sent?.documents?.length===1&&sent.documents[0].posted===true?sent.documents[0].items:null;
    for(const b of bookings){
      const expected=b.parts.map(p=>({kitId:b.id,sku:p.sku,qty:p.qty*b.approved}));
      const previous=Array.isArray(posted)?posted.filter(x=>x.kitId===b.id):[];
      if(previous.length||sent&&sent.revision===o.edit_revision){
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
      if(l.user_id!==o.user_id||o.details.kennelId&&Number(o.details.kennelId)!==l.kennel_id||b.revision!==o.edit_revision||o.status==='cancelled'||
        info.program!==b.program_id||!supplied||info.available<b.approved||b.warehouse!==o.details.warehouse){
        await db.query("UPDATE kit_bookings SET issue='recheck' WHERE id=$1",[b.id]);
        return {ok:false,issue:'kit_recheck',lines:[]};
      }
      if(b.issue==='recheck')await db.query("UPDATE kit_bookings SET issue=NULL WHERE id=$1",[b.id]);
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
      // The simulator may replay a posted line. Its identity is local
      // to the booking and SKU. A conflicting series needs a review.
      const series=new Map();
      let ambiguous=false;
      for(const line of lines.filter(l=>l.kitId===b.id)){
        const key=JSON.stringify([line.sku,line.series??null]);
        if(series.has(key)&&series.get(key).qty!==line.qty)ambiguous=true;
        else series.set(key,line);
      }
      const received=[...series.values()];
      const quantities=b.parts.map(p=>Math.floor(received.filter(l=>l.sku===p.sku).reduce((n,l)=>n+l.qty,0)/p.qty));
      const current=Math.min(b.approved,...quantities);
      if(!ambiguous)count=Math.max(count,current);
      const issue=ambiguous?'ambiguous':current<b.shipped?'quantity_decreased':quantities.some(n=>n>b.approved)?'excess':
        current<b.approved?'incomplete':null;
      if(ambiguous||received.some(l=>l.qty>0)){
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
    const kids=await rows(db,`SELECT o.id,o.name,o.status,i.id AS invited,i.accepted_at
      FROM offspring o LEFT JOIN iam_invitations i ON i.offspring_id=o.id AND i.breeder_id=o.user_id
         AND i.revoked_at IS NULL AND (i.accepted_at IS NOT NULL OR i.expires_at>now())
      WHERE o.user_id=$1 AND o.litter_id=$2 AND o.kennel_id=$3 ORDER BY o.sort,o.id`,userId,l.id,l.kennel_id);
    // Each revision is cumulative. A cached counter without a corresponding
    // shipment document is insufficient to establish the quantity shipped.
    const bookings=await rows(db,`SELECT b.*,s.complete FROM kit_bookings b
      JOIN orders o ON o.id=b.order_id AND o.user_id=$2 AND o.details->>'kind'='breeder'
      LEFT JOIN kit_shipments s ON s.kit_id=b.id AND s.revision=b.last_revision
      WHERE b.litter_id=$1 ORDER BY b.id`,l.id,userId);
    // A preview considers one eligible open order at a time. Never add
    // several unconfirmed baskets together or count a booked order twice.
    let info=await inspect(db,l);
    if(info.cap>0&&info.policy.current){
      const preview=await one(db,`SELECT id,user_id,items,details,status FROM orders o
        WHERE user_id=$1 AND status='new' AND details->>'kind'='breeder'
          AND (details->>'kennelId' IS NULL OR details->>'kennelId'=$2)
          AND EXISTS(SELECT FROM jsonb_array_elements(o.items) x WHERE x->>'sku'=ANY($3::text[]))
          AND NOT EXISTS(SELECT FROM kit_bookings WHERE order_id=o.id AND litter_id=$4 AND released_at IS NULL)
          AND NOT EXISTS(SELECT FROM led_credits WHERE order_id=o.id)
        ORDER BY id DESC LIMIT 1`,userId,String(l.kennel_id),info.policy.skus,l.id);
      if(preview)info={...await inspect(db,l,preview),preview:preview.id};
    }
    litters.push({l,kids,bookings,info});
  }
  return {kennels,litters};
}
async function staffPage(db,u,id){
  const orderInfo=id?await order(db,id):null;
  const temporary=orderInfo&&await allowed(db,u,orderInfo.user_id,orderInfo.id)==='order';
  const candidates=await rows(db,`SELECT k.litter_id FROM kit_litters k JOIN site_litters l ON l.id=k.litter_id
    JOIN crm_clients c ON c.uid=l.user_id WHERE ($1::int IS NULL OR c.uid=$1)
    AND ($1::int IS NOT NULL OR $2 OR (c.manager=$3 AND c.lease IS NULL)) ORDER BY k.requested_at`,
    orderInfo?.user_id,lead(u),u.id);
  const list=[];
  for(const x of candidates){
    const l=await get(db,x.litter_id);
    if(orderInfo?.details.kennelId&&Number(orderInfo.details.kennelId)!==l.kennel_id)continue;
    const info=await inspect(db,l,orderInfo);
    if(temporary){
      info.credits=info.credits.filter(x=>x.order===orderInfo.id);
      info.excluded=info.excluded.filter(x=>x.order===orderInfo.id);
    }
    const bookings=await rows(db,`SELECT b.*,s.lines,s.complete FROM kit_bookings b
       JOIN orders o ON o.id=b.order_id AND o.user_id=$3 AND o.details->>'kind'='breeder'
       LEFT JOIN kit_shipments s ON s.kit_id=b.id AND s.revision=b.last_revision
       WHERE b.litter_id=$1 AND b.released_at IS NULL AND ($2::int IS NULL OR b.order_id=$2)
       ORDER BY b.id`,l.id,temporary?orderInfo.id:null,l.user_id);
    const orders=orderInfo?[]:await rows(db,`SELECT id FROM orders WHERE user_id=$1 AND details->>'kind'='breeder'
      AND status='new' AND (details->>'kennelId' IS NULL OR details->>'kennelId'=$2) ORDER BY id DESC`,l.user_id,String(l.kennel_id));
    list.push({l,info,bookings,orders});
  }
  return {orderInfo,list};
}

module.exports={litter,eligibility,reserve,shipKit,releaseKit,program,save,edit,mine,verify,book,
  prepare,ship,inspect,memberPage,staffPage};
