'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {openMemory}=require('../v2Memory.cts');
const {checkout}=require('../v2Checkout.cts');
const {build,forCheckout}=require('../catalog.cts');
const pricing=require('../discountPrice.mts');
const access=require('../liveAccess.cts');
const ledger=require('../v2Orders.cts');
const shop=require('../shop.cts');

// Local PGlite as a ledger fixture. The stateless quote and the transaction
// that accepts it check the campaign independently.
test('Скидка покупателя проходит через расчёт V2 и проверяется повторно при записи заказа',async t=>{
  const db=await openMemory(),engine=checkout();
  t.after(async()=>{await engine.close();await db.close()});
  const read=fn=>fn(db);
  const one=async sql=>(await db.query(sql)).rows[0];
  const phone='+79000000005',pass=randomUUID();
  const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
  const env={SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_MODE:'mirror',SHADOW_PHONE:'+79000000001',
    SHADOW_PICKUP_WAREHOUSES:JSON.stringify({Варшавка:randomUUID()})};
  const point={point:'Варшавка',city:'Москва',address:'Пример, 1',hours:'9–18',note:''};
  const warehouses=[{id:point.point,name:point.city}];
  await db.exec('CREATE SCHEMA v2');
  await ledger.install(db);
  await require('../v2Onec.cts').install(db);
  await db.query(`INSERT INTO users(id,phone,name,role,password_hash,referral_code)
    VALUES(5,$1,'Участник','breeder',$2,'ref5')`,[phone,bcrypt.hashSync(pass,4)]);
  await db.exec(`INSERT INTO orders(id,user_id,items,address,total,details)
    VALUES(100,5,'[]','',100,'{"kind":"owner"}')`);
  await db.query("INSERT INTO settings(key,value) VALUES('checkout',$1)",[JSON.stringify({
    pickup:true,pickup_locations:[{...point,enabled:true}]})]);
  const item={id:32,sku:'22111111',pack:'17 кг'};
  const p={...item,cents:10705,name:'Корм',brand:'BOWL WOW',active:true,linked:true,
    onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};
  await db.query(`INSERT INTO products(id,sku,name,brand,pack,active,price,onec_ref,onec_pack,onec_units)
    VALUES($1,$2,$3,$4,$5,true,$6,$7,$8,1)`,[p.id,p.sku,p.name,p.brand,p.pack,p.cents/100,p.onec_ref,p.onec_pack]);
  const raw=build({source:'local',readOnly:true,expected:1,rows:[p],excluded:[]},'local',Date.now());
  const campaign={id:randomUUID(),name:'Скидка',percent:10,start:10,end:20,roles:['owner'],channels:['shop'],items:[item]};
  const store={profiles:new Map([['catalog/discounts/v1',{campaigns:[campaign]}]])};
  let now=9,expireAtCommit=false;
  const active=()=>pricing.active(store,now);
  const identity=await access.create(env,{read}).login(phone,pass);
  const role=identity.role,sid=randomUUID();
  assert.equal(role,'owner');
  const session={token:randomUUID(),role,identity,personal:{orderWarehouse:point.point}};
  const orderAccess=access.orderScope(session,{id:5,epoch:0,phone,name:'Участник',role});
  require('../shopCity.mts').prepare(session,warehouses);
  const desk={terms:require('../deskTerms.mts').create(read,env),options:async()=>({warehouses,pickup:[point]})};
  const attempts=[];
  const orders={async submit(ctx){
    const packages=forCheckout(ctx.snapshot);
    attempts.push({line:ctx.record.items[0],pack:packages[0]});
    const saved=await ledger.submit(db,{...ctx,packages,activeDiscounts:()=>{
      if(expireAtCommit)now=campaign.end;
      return active();
    }},env);
    return {...saved,path:'/v2/orders/'+ctx.key};
  }};
  const go=(path,form)=>shop.handle({session,role,kind:role,orderAccess,orders,desk,
    snapshot:pricing.project(raw,active(),role),checkout:engine,sid,current:()=>true,path,
    post:!!form,b:form&&{...form,kind:role,token:session.token},
    send:(status,body)=>({status,body}),redirect:location=>({status:303,location})});
  const add=async()=>assert.equal((await go('/cart/add',{id:String(p.id)})).location,'/cart');
  const accept=async prices=>{
    assert.equal((await go('/checkout')).status,409);
    const cart=await go('/cart');
    assert.match(cart.body,/Принять новые цены/);
    assert.match(cart.body,prices);
    const review=cart.body.match(/name="review" value="([^"]+)"/)?.[1];
    assert.ok(review);
    assert.equal((await go('/cart',{action:'accept',review})).location,'/cart');
  };
  const submit=async()=>{
    const page=await go('/checkout');
    assert.equal(page.status,200);
    const key=page.body.match(/name="key" value="([^"]+)"/)?.[1];
    assert.ok(key);
    const result=await go('/checkout',{key,method:'pickup',point:'0',payment:'qr_cash',who:'me',expected_delivery:'0'});
    return {...result,key};
  };
  await ledger.heartbeat(db,'onec',true);
  await ledger.heartbeat(db,'bank',true);
  await ledger.activate(db,{confirmedStopped:true,finalNumber:'KM-000100'});

  // 107.05 × 90% = 96.345 → 96.35 per item, then multiply by three.
  await add();await add();await add();
  now=campaign.start;
  await accept(/<del>107,05 ₽<\/del> 96,35 ₽ × 3/);
  const success=await submit();
  assert.equal(success.location,'/v2/orders/'+success.key,success.body?.match(/role="alert">([^<]+)/)?.[1]);
  assert.equal(attempts[0].pack.cents,10705);
  assert.equal(attempts[0].line.unit,9635);
  const first=await one('SELECT items,total_cents FROM v2.orders WHERE id=101');
  assert.equal(Number(first.total_cents),28905);
  assert.equal(first.items[0].unit,9635);
  assert.equal(first.items[0].base_price,107.05);
  assert.equal(first.items[0].discountPercent,10);
  assert.equal(first.items[0].campaignId,campaign.id);
  assert.equal(first.items[0].priceSource,'campaign');
  assert.equal(first.items[0].sum,28905);
  const lines=[{...first.items[0],qty:4}];
  for(const key of ['priceSource','campaignId','base_price','discountPercent','sum'])delete lines[0][key];
  await ledger.catalog(db,lines,forCheckout(raw),{previous:first.items});
  assert.equal(lines[0].sum,38540);
  assert.equal(lines[0].campaignId,campaign.id);
  assert.equal(lines[0].base_price,107.05);
  assert.equal(lines[0].discountPercent,10);
  await assert.rejects(ledger.catalog(db,[{...lines[0],unit:1}],forCheckout(raw),{previous:first.items}),{public:true});
  assert.equal(first.items[0].manual,false);
  assert.equal(shop.size(session),0);
  const receipt=await require('../v2Receipts.cts').receipt(db,orderAccess,success.key,env,session.token);
  assert.match(receipt.rendered,/289,05 ₽/);

  // The price changes after quoting, but before the ledger check.
  await add();
  expireAtCommit=true;
  const failed=await submit();
  assert.equal(attempts[1].line.unit,9635);
  assert.equal(now,campaign.end);
  assert.equal(failed.status,409);
  assert.match(failed.body,/Изменилась фасовка, цена или количество/);
  assert.equal(shop.size(session),1);
  assert.equal(Number((await one('SELECT count(*) n FROM v2.orders')).n),1);
  assert.equal(Number((await one('SELECT count(*) n FROM v2.queue')).n),1);

  // Same catalogue. The temporary discounted price must be gone.
  expireAtCommit=false;
  await accept(/Ранее в корзине · 96,35 ₽<\/small>\s*<small>107,05 ₽ × 1/);
  const retry=await submit();
  assert.equal(retry.location,'/v2/orders/'+retry.key);
  const second=await one('SELECT items,total_cents FROM v2.orders WHERE id=102');
  assert.equal(Number(second.total_cents),10705);
  assert.equal(second.items[0].unit,10705);
  assert.equal(second.items[0].discountPercent,undefined);
});
