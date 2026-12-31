'use strict';
// This worker receives neither the source credentials nor a database URL.
// No application bootstrap, scheduled tasks, SMS, payment or 1C clients.
const {parentPort}=require('node:worker_threads');
if(!parentPort||process.env.DATABASE_URL||process.env.SHADOW_SOURCE_URL)throw Error('isolation');
require('../src/services/v2/iso').restrictNetwork({dbHost:'',dbPort:-1});
const {openMemory}=require('./v2Memory');
const ord=require('../src/services/v2/ord');
const views=require('../src/v2OrdViews');
const {randomUUID}=require('node:crypto');
const one=async(db,sql,args)=>(await db.query(sql,args)).rows[0];

let db,version,manager;
async function prepare(){
  db=await openMemory();
  manager=await one(db,`INSERT INTO users(id,name,phone,role,password_hash,referral_code)
    VALUES(-1,'Менеджер','shadow-manager','manager','!','shadow-manager') RETURNING *`);
}

// The old feed supplies the price per pack in full. Never use the cost,
// previous sales, a guessed factor or the buyer's submitted amount as a list price.
async function refresh(rows){
  if(!rows?.some(p=>p.cents>0))throw Error('empty_snapshot');
  await db.query('BEGIN');
  try{
    await db.query('DELETE FROM sku_prices');
    await db.query('UPDATE products SET active=false,onec_issue=\'removed\',onec_ref=NULL,onec_pack=NULL');
    await db.query(`INSERT INTO products(id,brand,name,sku,pack,price,active,onec_ref,onec_variant,onec_pack,onec_units)
      SELECT id,brand,name,sku,pack,cents*0.01,active,item,variant,unit,factor
      FROM jsonb_to_recordset($1::jsonb) AS t(id int,brand text,name text,sku text,pack text,
        cents bigint,active boolean,item uuid,variant uuid,unit uuid,factor int)
      ON CONFLICT(id) DO UPDATE SET brand=excluded.brand,name=excluded.name,sku=excluded.sku,
        pack=excluded.pack,price=excluded.price,active=excluded.active,onec_ref=excluded.onec_ref,
        onec_variant=excluded.onec_variant,onec_pack=excluded.onec_pack,onec_units=excluded.onec_units,onec_issue=NULL`,
      [JSON.stringify(rows)]);
    await db.query('UPDATE sku_config SET price_version=1');
    await db.query(`INSERT INTO sku_prices(product_id,price_type,item,variant,pack,coefficient,cents,version)
      SELECT p.id,kind,p.onec_ref,coalesce(p.onec_variant,'00000000-0000-0000-0000-000000000000'),
        p.onec_pack,p.onec_units,(p.price*100)::bigint,c.price_version
      FROM products p CROSS JOIN sku_config c CROSS JOIN LATERAL unnest(ARRAY[c.breeder,c.owner]) AS kind
      WHERE p.active AND p.price>0 AND p.onec_issue IS NULL`);
    await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');throw e}
}

// Membership and CRM records are temporary projections for this preview only.
// Bind the buyer to the selected source profile, never to POSTed contact data.
async function customer(buyer){
  await db.query(`INSERT INTO users(id,phone,role,name,password_hash,city,referral_code)
    VALUES ($1,$2,'breeder',$3,'!',$4,$5) ON CONFLICT(id) DO UPDATE
    SET name=excluded.name,phone=excluded.phone,city=excluded.city`,
    [buyer.id,buyer.phone,buyer.name,buyer.city,'preview-'+buyer.id]);
  await db.query(`INSERT INTO iam_memberships(user_id,kind,status,basis)
    VALUES($1,$2,'approved','application') ON CONFLICT DO NOTHING`,[buyer.id,buyer.kind]);
  await db.query(`INSERT INTO iam_active(user_id,kind) VALUES($1,$2) ON CONFLICT DO NOTHING`,[buyer.id,buyer.kind]);
}
async function run({buyer,sessionID,body,attempt,token,desk,shopper}){
  const req={user:manager,method:body?'POST':'GET',sessionID,params:{id:String(buyer.id)},
    query:{kind:buyer.kind,attempt},body:body||{}};
  if(shopper)Object.assign(req,shopper);
  // The fallback form can recalculate before the recipient finishes typing.
  // V2 must see an invalid field, never a guessed or truncated phone number.
  const other=!desk&&!shopper&&body?.recipient?.trim()==='other';
  if(other){
    const tel=require('./deskPhone').normalize(body.recipientPhone,true);
    const safe=tel&&require('../src/services/v2/ship').phone(tel)===tel;
    req.body={...body,recipientPhone:safe?tel:''};
  }
  const model=await ord.checkout(db,req,{staff:!shopper});
  if(model.result){
    const row=await one(db,`SELECT checkout_key AS id,items,total,details,points_used,status
      FROM orders WHERE id=$1 AND user_id=$2 AND created_by IS NOT DISTINCT FROM $3`,[model.result,buyer.id,shopper?null:manager.id]);
    if(!row?.id)throw Error('order');
    return {order:{...row,buyer:buyer.name}};
  }
  if(desk)return {model};
  if(other&&!req.body.recipientPhone)model.d.recipientPhone=body.recipientPhone;
  model.d.shadow=true;
  model.d.priorAddresses=buyer.priorAddresses||[];
  model.csrfToken=token;
  return {status:model.status,form:String(views.checkout(model)),model};
}

// Explicit, rollback-only release check. No access to the mirror store. Its
// test price is never read during interactive checkout or catalog import.
async function check(){
  const buyer={id:2147483647,phone:'+70000000001',name:'Проверка',city:'Москва',kind:'breeder'};
  await customer(buyer);
  const args={buyer,sessionID:randomUUID(),token:randomUUID()};
  const first=await run(args);
  const hits=first.model.catalog.filter(x=>x.sku==='34100028');
  const pack=hits.find(x=>x.manualPrice&&!x.price);
  const result={matched:hits.length,manual:!!pack,form:['data-ord-picker','34100028','id="df-picker-open"',
    'id="df-full-address"','/v2Address.js','/v2DeskPicker.js'].every(s=>first.form.includes(s))};
  if(!pack||hits.length!==1)return result;
  const rate={['qty_'+pack.id]:'1',['manual_'+pack.id]:'8017'};
  const address=require('../public/deskAddress').parse('Москва, ул. Тестовая, д. 7, кв. 2, подъезд 3, этаж 4, домофон 009');
  const hints=await require('./addressHints').suggest({city:address.city,street:address.street+', кв. 2, домофон 009'});
  const delivery=await run({...args,body:{...rate,...address,method:'delivery',payment:'qr_cash',redeem:'0',
    action:'recalc',attempt:first.model.token}});
  result.address=hints.complete&&hints.choices[0]?.street===address.street&&address.flat==='2'&&
    Object.entries(address).every(([key,v])=>delivery.model.details[key]===v);
  const fields={method:'pickup',point:'TEST-MSK',payment:'qr_cash',redeem:'0'};
  const recalc=await run({...args,body:{...fields,action:'recalc',attempt:first.model.token,
    ...rate}});
  result.recalculated=recalc.model?.total===801700&&recalc.model.items.length===1;
  const send={...args,body:{...fields,action:'submit',attempt:recalc.model.token,
    ['qty_'+pack.id]:'1',['manual_'+pack.id]:'8017,00'}};
  const {order,status}=await run(send);
  if(!order)return {...result,saved:false,status};
  const l=order.items[0];
  result.saved=order.items.length===1&&order.total===8017&&l.id===pack.id&&l.qty===1&&
    l.unit===801700&&l.cash===801700&&l.manual===true&&l.base_price===0;
  result.idempotent=(await run(send)).order.id===order.id;
  const checked=await place({...args,desk:{fields:{...fields,...rate},expectedCents:801700}});
  result.desk=checked.order?.total===8017&&checked.order.items[0]?.manual===true;
  result.catalogUnchanged=(await one(db,'SELECT price=0 AS ok FROM products WHERE id=$1',[pack.id])).ok;
  return result;
}
// The unified desk already shows the price. Reproduce the normal V2
// review inside the isolated transaction and reject any revised total.
async function place(job){
  const {fields,expectedCents,pickup}=job.desk;
  // V1 allows a village and a short house number without a street.
  if(fields.method==='delivery'&&/^\d{1,2}$/.test(fields.street))fields.street='д. '+fields.street;
  // This is an ephemeral V2 projection of one server-verified V1 pickup
  // point. The synthetic warehouse is never used to report availability.
  if(pickup)await db.query(`INSERT INTO ship_points(point,city,address,hours,warehouse,enabled)
    VALUES ('shadow-pickup',$1,$2,$3,$4,true)
    ON CONFLICT(point) DO UPDATE SET city=excluded.city,address=excluded.address,hours=excluded.hours`,
    [pickup.city,pickup.address||'',pickup.hours||'',randomUUID()]);
  const first=await run(job);
  const {model}=await run({...job,body:{...fields,attempt:first.model.token,action:'recalc'}});
  if(!model.valid||model.total!==expectedCents)
    throw Object.assign(Error(model.errors[0]||'Условия заказа изменились. Проверьте состав и получение.'),{iamStatus:409});
  const result=await run({...job,body:{...fields,attempt:model.token,action:'submit'}});
  if(!result.order)throw Object.assign(Error(result.model?.errors[0]||'Проверьте итог заказа.'),{iamStatus:409});
  return result;
}
// Exercise the customer checkout as the active club member. Both the
// synthetic profile and its order are rolled back before returning a receipt.
async function purchase(job){
  const {buyer,desk}=job;
  if(!['breeder','owner'].includes(buyer.kind)||buyer.id!==(buyer.kind==='owner'?2147483645:2147483646)||
    await one(db,'SELECT 1 FROM users WHERE id=$1',[buyer.id]))throw Error('shop_profile');
  await customer(buyer);
  const key=[buyer.id,buyer.kind];
  const user=await one(db,'SELECT * FROM users WHERE id=$1',[buyer.id]);
  const iam=await one(db,`SELECT m.*,a.epoch FROM iam_memberships m JOIN iam_active a USING(user_id,kind)
    WHERE m.user_id=$1 AND m.kind=$2`,key);
  const lines=Object.entries(desk.fields).filter(([k])=>k.startsWith('qty_'));
  if(!lines.length||lines.length>200)throw Error('shop_cart');
  for(const [k,v] of lines){
    if(!/^qty_[1-9]\d{0,9}$/.test(k)||!/^[1-9]\d{0,2}$/.test(v))throw Error('shop_line');
    await db.query(`INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected)
      VALUES ($1,$2,$3,$4,true)`,[...key,k.slice(4),v]);
  }
  const result=await place({...job,shopper:{user,iam}});
  if(result.order?.items.length!==lines.length||result.order.details.kind!==buyer.kind||
    result.order.items.some(i=>i.manual||!i.unit||String(i.qty)!==desk.fields['qty_'+i.id]))throw Error('shop_items');
  return result;
}
async function handle(job){
  if(!db)await prepare();
  if(version!==job.version){await refresh(job.rows);version=job.version}
  await db.query('BEGIN');
  try{
    if(job.customer){
      const result=await purchase(job);
      await db.query('ROLLBACK');
      return result;
    }
    if(job.check){
      const results=await check();
      await db.query('ROLLBACK');
      results.rolledBack=!(await one(db,'SELECT FROM orders WHERE user_id=2147483647'));
      return {results};
    }
    await db.query("DELETE FROM ord_attempts WHERE created_at<now()-interval '2 hours'");
    // A fresh guest and a verified archive contact have no login. This ID
    // exists only inside the rollback-only checkout calculation.
    if(job.desk&&job.buyer.id===null){
      const fresh=job.buyer.fresh===true;
      const id=fresh?2147483643:2147483644;
      const invalid=fresh?job.buyer.contactId!=null||job.buyer.kind!=='breeder':
        !Number.isSafeInteger(job.buyer.contactId)||job.buyer.contactId<1;
      if(invalid||await one(db,'SELECT 1 FROM users WHERE id=$1',[id]))throw Error('desk_contact');
      job.buyer={...job.buyer,id};
    }
    await customer(job.buyer);
    // A manager can override an existing rate for this order only. Apply it to
    // this isolated transaction so the complete V2 calculation sees that rate.
    for(const {id,from,to} of job.desk?.overrides||[]){
      if(!Number.isSafeInteger(to)||to<=0||!job.desk.fields['qty_'+id])throw Error('rate');
      const r=await db.query('UPDATE sku_prices SET cents=$1 WHERE product_id=$2 AND cents=$3',[to,id,from]);
      if(!r.rowCount)throw Error('rate_changed');
    }
    const {model,...out}=job.desk?await place(job):await run(job);
    await db.query(job.desk?'ROLLBACK':'COMMIT');
    return out;
  }catch(e){
    await db.query('ROLLBACK');
    if(e.iamStatus||e.levelStatus||e.shipStatus)
      return {status:e.iamStatus||e.levelStatus||e.shipStatus,problem:e.message};
    throw e;
  }
}
let queue=Promise.resolve();
parentPort.on('message',job=>{
  queue=queue.then(()=>handle(job)).then(value=>parentPort.postMessage({id:job.id,value}),
    error=>parentPort.postMessage({id:job.id,error:/^[A-Z0-9]{5}$/.test(error.code)?error.code:'failed'}));
});
