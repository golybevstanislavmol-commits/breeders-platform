const shop=require('./iamShop');
const changes=require('./cartChanges');
const calc=require('./calc');
const {cents}=require('../../money');
const {packSize}=require('../../catalog');
const {createHash}=require('node:crypto');
const {positiveInt}=shop;
const key=req=>[req.user.id,req.iam.kind];
const unit=p=>({...p,unit:cents(p.price)});
// The feed stores kg per SKU. If absent, use the entire pack, including every can or pouch.
function weight(p){
 if(p.weight>0)return Number(p.weight);
 const grams=packSize(p.pack);
 return Number.isFinite(grams)?grams/1000:null;
}
const available=(p,iam)=>p.active && (iam.status!=='approved'||p.price>0);

// Use the same warehouse as checkout, including a saved pickup point.
// The simple catalog case only needs the profile city or application city.
async function customerLocation(db,req,delivery){
 if(req.iam.status!=='approved')return;
 if(!delivery&&!req.user.address){
  const saved=await db.query(`SELECT FROM ship_preferences WHERE user_id=$1 AND kind=$2
    UNION ALL SELECT FROM user_addresses WHERE user_id=$1 LIMIT 1`,key(req));
  if(!saved.rowCount)return {city:req.user.city||null};
 }
 const d=delivery||await require('./ship').prepare(db,req);
 const city=d.method==='pickup'?d.point?.city:d.location.city;
 return {...d.location,city:city||null};
}

async function state(db,req,lock=false){
 const args=key(req);
 if(lock)await db.query('INSERT INTO v2_baskets(user_id,kind) VALUES ($1,$2) ON CONFLICT DO NOTHING',args);
 return (await db.query('SELECT * FROM v2_baskets WHERE user_id=$1 AND kind=$2'+(lock?' FOR UPDATE':''),args))
   .rows[0]||{version:1,held:{},intent:'0'};
}
async function calculate(db,req,s,cart,location={}) {
 const {iam}=req;
 const selected=cart.rows.filter(p=>p.selected&&available(p,iam));
 const ordered=selected.map(unit);
 const kg=selected.every(p=>weight(p)!=null)?Math.round(selected.reduce((n,p)=>n+p.qty*weight(p),0)*1000)/1000:null;
 const result={...cart,selected,version:s.version,held:s.held,notice:s.notice,undo:!!s.undo,
   preferred:s.preferred,intent:s.intent,kg,total:null,rules:[],ordered:[]};
 result.count=cart.count+Object.values(s.held).reduce((n,x)=>n+x,0);
 if(iam.status!=='approved')return {...result,notice:null,fingerprint:createHash('sha256').update(JSON.stringify(
 [key(req),s.version,cart.rows.map(x=>[x.id,x.qty,x.selected])])).digest('hex')};
 const estimate=await require('./level').estimator(db,{userId:req.user.id,kind:iam.kind});
 const before=estimate();
 const offered=await calc.rules(db,{kind:iam.kind,tier:before.tier?.name,userId:req.user.id,location,declined:s.declined_gifts,
   channel:req.manager?'desk':'shop',warehouse:location.pickupWarehouse||location.routeWarehouse});
 const {q,rules}=await calc.priced(db,{user:req.user,iam,location},ordered,offered,s.preferred);
 result.declined=s.declined_gifts||[];
 if(q.lines.some(l=>l.autoGift))result.kg=q.lines.every(l=>weight(l)!=null)?
   Math.round(q.lines.reduce((sum,l)=>sum+l.qty*weight(l),0)*1000)/1000:null;
 const requested=s.intent==='max'?'max':+s.intent;
 const loyalty=estimate(q.total,requested);
 const totals=new Map([[q.total,loyalty.turnover]]);
 const payable=goods=>{
   if(!totals.has(goods))totals.set(goods,estimate(goods,requested).turnover);
   return totals.get(goods);
 };
 for(const option of q.alternatives)option.payable=payable(option.total);
 calc.points(q,loyalty.redeem,loyalty.earned);
 const total=selected.length?(q.total-loyalty.redeem*100)/100:null;
 const fingerprint=createHash('sha256').update(JSON.stringify([key(req),s.version,
   q.lines.map(l=>[l.id,l.sku,l.qty,l.unit,l.gift,l.discount,l.cash,l.earned,l.shortage]),
   q.applied,q.versions,loyalty.version,loyalty.redeem,result.kg])).digest('hex');
 return {...result,ordered,rules,loyalty,q,total,payable,points:loyalty.balance,fingerprint};
}
async function read(db,req,location,lock=false,observe=false){
 const s=await state(db,req,lock);
 const rows=await shop.basket(db,req.user.id,req.iam,location);
 const cart=await calculate(db,req,s,rows,location);
 // Remember manual reductions even if a price changes between visits. Do
 // not overwrite edits made by another device after this read.
 if(s.intent!=='max' && cart.loyalty && +s.intent>cart.loyalty.redeem){
   const message='Списание уменьшено до '+cart.loyalty.redeem+' баллов. Изменился доступный лимит.';
   const shrunk=await db.query(`UPDATE v2_baskets SET intent=$3,notice=$4,version=version+1,
     seen=CASE WHEN seen->>'version'=version::text THEN jsonb_set(seen,'{version}',to_jsonb(version+1)) END
     WHERE user_id=$1 AND kind=$2 AND version=$5`,[...key(req),String(cart.loyalty.redeem),message,s.version]);
   if(shrunk.rowCount)return read(db,req,location,lock,observe);
 }
 if(observe)await changes.open(db,req,s,cart);
 return cart;
}
async function permission(db,req,b) {
 if(!shop.canBrowse(req.iam)||b.kind!==req.iam.kind)return 403;
 if(!req.iam.context||req.iam.context!==b.context)return 409;
 const {rowCount}=await db.query(`SELECT FROM users WHERE id=$1 AND access_epoch=$2 FOR NO KEY UPDATE`,[req.user.id,req.user.access_epoch]);
 if(!rowCount)return 403;
 const {rows:[m]}=await db.query(`SELECT m.*,a.epoch FROM iam_active a JOIN iam_memberships m USING(user_id,kind)
   WHERE user_id=$1 FOR UPDATE OF m,a`,[req.user.id]);
 if(!shop.canBrowse(m)||m.kind!==b.kind)return 403;
 if(m.status!==req.iam.status || m.revision!==req.iam.revision || m.epoch!==req.iam.epoch || m.revision!==positiveInt(b.revision) || m.epoch!==positiveInt(b.epoch))return 409;
 return 200;
}
async function persist(db,req,rows){
 const args=key(req);
 await db.query('DELETE FROM iam_cart_items WHERE user_id=$1 AND kind=$2',args);
 if(rows.length)await db.query(`INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected)
  SELECT $1,$2,id,qty,selected FROM jsonb_to_recordset($3::jsonb) AS r(id int,qty int,selected boolean)`,
  [...args,JSON.stringify(rows.map(({id,qty,selected})=>({id,qty,selected})))]);
}
const fail=status=>({status});
// A replacement acts on either the checkout selection or the postponed
// quantity. Mixing the two would silently order items the buyer set aside.
function replacement(before,s,p,target,n,mode) {
 const other=before.rows.find(x=>x.id===target.id);
 const rows=before.rows.filter(r=>r!==p&&r!==other);
 const held={...s.held};
 if(held[p.id])rows.push({id:p.id,qty:held[p.id],selected:false});
 delete held[p.id];
 const previous=other?.selected&&!p.selected?(held[target.id]||0):(other?.qty||0);
 if(mode==='add'&&!previous)return;
 const qty=n+(mode==='add'?previous:0);
 if(qty>999)return;
 if(other?.selected&&!p.selected){
   rows.push(other);
   held[target.id]=qty;
 }else{
   if(other&&!other.selected&&p.selected&&mode==='set')held[target.id]=other.qty;
   rows.push({id:target.id,qty,selected:p.selected});
 }
 return {rows,held,qty};
}
async function mutate(db,req,type) {
 const b={...req.body},iam=req.iam,ok=await permission(db,req,b);
 if(ok!==200)return fail(ok);
 const s=await state(db,req,true);
 if((b.version!=null||type==='action') && String(s.version)!==b.version)return fail(409);
 const location=await customerLocation(db,req);
 const before=await calculate(db,req,s,await shop.basket(db,req.user.id,iam,location),location);
 const items=before.rows.map(({id,qty,selected})=>({id,qty,selected}));
 let saved={items,held:{...s.held}},notice='',restore=false;
 const id=positiveInt(b.product_id),p=before.rows.find(r=>r.id===id);
 if(b.step!=null){
   const input=positiveInt(b.qty);
   if(type!=='add'||!p||b.set!=='1'||b.version==null||!input||input>999||!['inc','dec'].includes(b.step))return fail(422);
   b.qty=String(input+(b.step==='inc'?1:-1));
 }
 const n=positiveInt(b.qty);
 if(type==='action'){
  let next=items.map(x=>({...x}));
  if(b.action==='undo' && s.undo){
    next=s.undo.items;s.held=s.undo.held;saved=null;
  }else if(b.action==='selectAll'){
    if(!['0','1'].includes(b.on))return fail(422);
    const selectable=new Set(before.rows.filter(x=>available(x,iam)).map(x=>x.id));
    for(const row of next){
      if(!selectable.has(row.id))continue;
      row.selected=b.on==='1';
      if(!row.selected && s.held[row.id]){
        row.qty+=s.held[row.id];
        if(row.qty>999)return fail(422);
        delete s.held[row.id];
      }
    }
    restore=true;
  }else if(b.action==='dropGift'){
    const lost=changes.compare(iam,s,before)?.get(id)?.lost;
    if(!lost||!p?.selected||b.fingerprint!==before.fingerprint)return fail(409);
    const item=next.find(r=>r.id===id);
    item.qty-=lost;
    if(!item.qty){
      if(s.held[id]){
        item.qty=s.held[id];item.selected=false;delete s.held[id];
      }else next=next.filter(r=>r.id!==id);
    }
    restore=true;notice='Дополнительная упаковка убрана.';
  }else if(b.action==='deleteUnavailable'){
    const ids=before.rows.filter(x=>!available(x,iam)).map(x=>x.id);
    if(!ids.length)return fail(409);
    const fingerprint=createHash('sha256').update(JSON.stringify(ids)).digest('hex');
    if(b.confirm!=='1')return {status:200,prompt:'unavailable',before,fingerprint,count:ids.length};
    if(b.fingerprint!==fingerprint)return fail(409);
    const removed=new Set(ids);
    next=next.filter(l=>!removed.has(l.id));
    for(const id of ids)delete s.held[id];
    restore=true;notice='Недоступные товары удалены.';
  }else if(b.action==='deleteSelected'){
    if(b.confirm!=='1')return {status:200,prompt:'delete',before};
    const removed=new Set(before.selected.map(l=>l.id));
    next=next.filter(l=>!removed.has(l.id));
    for(const l of items)if(removed.has(l.id)&&s.held[l.id]){
     next.push({id:l.id,qty:s.held[l.id],selected:false});delete s.held[l.id];
    }
    restore=true;notice='Выбранные товары удалены.';
  }else if(b.action==='held' && s.held[id] && p){
    if(!['0','1'].includes(b.confirm))return fail(422);
    if(b.confirm==='1'){
      if(!available(p,iam)||s.held[id]+p.qty>999)return fail(422);
      next.find(x=>x.id===id).qty+=s.held[id];
    }
    delete s.held[id];restore=true;
  }else if(b.action==='redeem' && before.loyalty){
    b.intent=b.mode==='max'?'max':b.amount;
    if(b.intent!=='max'&&!/^\d{1,9}$/.test(b.intent))return fail(422);
    s.intent=b.intent==='max'?'max':String(+b.intent);
  }else if(b.action==='declineGift'&&before.q){
    if(!before.q.lines.some(l=>l.id===id&&l.autoGift)||b.fingerprint!==before.fingerprint)return fail(409);
    s.declined_gifts=[...new Set([...(s.declined_gifts||[]),id])];
    notice='Подарок убран. Количество оплачиваемых товаров сохранилось.';
  }else if(b.action==='resumeGifts'&&before.q){
    s.declined_gifts=[];
  }else if(b.action==='offer' && before.q){
    const offer=positiveInt(b.offer);
    if(offer&&!before.q.alternatives.some(o=>o.id===offer))return fail(409);
    s.preferred=offer;
  }else if(b.action==='replace' && p){
    const all=await shop.catalog(db,iam,location);
    const original=all.find(x=>x.id===id);
    const choices=all.filter(x=>x.id!==id && available(x,iam));
    const target=choices.find(x=>x.id===positiveInt(b.target));
    if(!b.target)return {status:200,prompt:'options',before,p,choices:choices.sort((x,y)=>
     Number(!!original?.variant_group&&y.variant_group===original.variant_group)-Number(!!original?.variant_group&&x.variant_group===original.variant_group))};
    if(!target||!n||n>999)return fail(422);
    const existing=before.rows.find(x=>x.id===target.id);
    const previews=[];
    // Offer the exact weight only when the new pack divides it evenly.
    // Rebuild just the submitted option on confirmation and verify its quote.
    const units=Math.round(weight(p)*1000)*p.qty/Math.round(weight(target)*1000);
    const amounts=new Set([n]);
    if(!existing&&b.confirm!=='1'){
      amounts.add(p.qty);
      if(Number.isInteger(units)&&units>0&&units<=999)amounts.add(units);
    }
    for(const amount of amounts)for(const mode of existing?['set','add']:['set']){
     const change=replacement(before,s,p,target,amount,mode);
     if(!change)continue;
     const fresh=await shop.basket(db,req.user.id,iam,location,change.rows);
     const item=fresh.rows.find(x=>x.id===target.id);
     if(!item||!available(item,iam))return fail(409);
     const preview=await calculate(db,req,{...s,held:change.held},fresh,location);
     const fingerprint=createHash('sha256').update(JSON.stringify([preview.fingerprint,mode,id,
       target.id,change.qty,change.held,weight(p),weight(item),item.price,item.pack,item.stockLabel,item.shortage])).digest('hex');
     const preserve=existing?null:amount===p.qty?'Сохранить количество':amount===units?'Сохранить вес':'Своё количество';
     previews.push({...change,mode,total:preview.total,kg:preview.kg,fingerprint,preserve,inputQty:amount,
       lineKg:weight(item)>0?Math.round(weight(item)*1000)*change.qty/1000:null,
       gifts:preview.q?.gifts,redeem:preview.loyalty?.redeem,
       stock:item.stockLabel,shortage:item.shortage,ordered:item.selected?item.qty:0,
       deferred:item.selected?change.held[item.id]||0:item.qty});
    }
    if(!previews.length)return fail(422);
    if(b.confirm!=='1')return {status:200,prompt:'replace',p,target,existing,before,previews};
    const chosen=previews.find(x=>x.mode===b.mode);
    if(!chosen|| chosen.fingerprint!==b.fingerprint)return fail(409);
    next=chosen.rows;s.held=chosen.held;restore=true;notice='Товар заменён.';
  }else return fail(422);
  if(!['redeem','offer','declineGift','resumeGifts'].includes(b.action))await persist(db,req,next);
 }else{
  const old=p&&!p.selected?p.qty:0;
  let body=b;
  if(type==='add' && b.set==null && old && n && n<=999){
    if(!['all','new'].includes(b.choice))return {status:200,prompt:'split',p,before};
    if(b.choice==='new'){
      s.held[id]=old;
      await db.query('UPDATE iam_cart_items SET qty=$4,selected=true WHERE user_id=$1 AND kind=$2 AND product_id=$3',[...key(req),id,n]);
      body={...b,set:'1'};
    }
  }
  if(s.held[id] && type==='select' && b.on==='0' && p.qty+s.held[id]>999)return fail(422);
  const result=await shop.changeCart(db,req,body,type==='select');
  if(result.status!==200)throw Object.assign(Error('cart'),{cartStatus:result.status});
  if(p&&b.qty==='0'&&b.set==='1'){notice='Товар удалён.';restore=true;}
  if(s.held[id] && (notice || type==='select'&&b.on==='0')){
    await db.query(`INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected) VALUES($1,$2,$3,$4,false)
     ON CONFLICT(user_id,kind,product_id) DO UPDATE SET qty=iam_cart_items.qty+$4,selected=false`,[...key(req),id,s.held[id]]);
    delete s.held[id];
  }
  if(type==='select'||b.set)restore=true;
 }
 const now=await calculate(db,req,s,await shop.basket(db,req.user.id,iam,location),location);
 if(now.q?.gifts<before.q?.gifts && !['undo','declineGift'].includes(b.action)){notice='Подарок пропал. Верните прежний выбор, чтобы восстановить условия.';restore=true;}
 if(s.intent!=='max'&&now.loyalty&&+s.intent>now.loyalty.redeem){
   s.intent=String(now.loyalty.redeem);
   notice=(notice?notice+' ':'')+'Списание уменьшено до '+s.intent+' баллов. Изменился доступный лимит.';
 }
 const {rows:[r]}=await db.query(`UPDATE v2_baskets SET version=version+1,held=$3,intent=$4,preferred=$5,
    undo=$6,notice=$7,seen=$8,declined_gifts=$9,changed=now() WHERE user_id=$1 AND kind=$2 RETURNING version`,
    [...key(req),s.held,s.intent,s.preferred,restore?saved:null,notice,changes.snapshot(iam,now,s.version+1),s.declined_gifts||[]]);
 return {status:303,version:r.version,count:now.count,qty:now.rows.find(x=>x.id===id)?.qty||0};
}
module.exports={customerLocation,read,permission,mutate,calculate,weight,unit,available,
 pending:async(ctx,{pending,qty,unit})=>({amount:pending?null:unit*qty}),
 selection:async(ctx,{held,added,choice})=>({ordered:added+(choice==='all'?held:0),held:choice==='all'?0:held}),
 replace:async(ctx,input)=>({result:input.replace+(input.mode==='add'?input.old:0)}),
 redeem:async(ctx,{manual,limits})=>({selected:manual==='max'?limits.at(-1):Math.min(manual,...limits)}),
 revision:async(ctx,{expected,actual})=>({conflict:expected!==actual})};
