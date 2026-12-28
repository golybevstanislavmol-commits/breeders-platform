'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {randomUUID}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {startLocal}=require('../scripts/local-test');
const shop=require('../src/services/v2/iamShop');
const {zero}=require('../src/onec/identity');
const demo=require('../data/test-catalog.json');
const warehouse='00000000-0000-4000-b000-000000000101';
const url='/admin/sku/demo-stock';
const install={revision:'1',confirm:'yes'};

async function setup(t){
 const {base,db,close,adminPhone,password}=await startLocal({iam:true,onBlocked(){assert.fail('network')}});
 t.after(close);
 const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
 const session=async phone=>{
   let cookie='';
   async function visit(path,b){
     const r=await fetch(base+path,{headers:{origin:base,cookie},redirect:'manual',
       ...(b&&{method:'POST',body:new URLSearchParams(b)})});
     cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie;
     return {status:r.status,body:await r.text()};
   }
   if(phone)assert.equal((await visit('/login',{phone,password})).status,302);
   return visit;
 };
 const hash=await bcrypt.hash(password,4);
 const person=async (phone,role)=>one(`INSERT INTO users(phone,password_hash,name,role,city,referral_code)
   VALUES($1,$2,'Тестовый участник',$3,'Москва',$4) RETURNING id,phone`,[phone,hash,role,phone.slice(-3)]);
 const user=await person('+79009765321','breeder'),staff=await person('+79009765322','lead_manager');
 await db.query(`INSERT INTO iam_memberships(user_id,kind,status,basis)
  VALUES($1,'owner','approved','invite'),($1,'breeder','approved','application')`,[user.id]);
 await db.query("INSERT INTO iam_active(user_id,kind) VALUES($1,'owner')",[user.id]);
 const owner={kind:'owner',status:'approved',user_id:user.id};
 const catalog=(change={},location)=>shop.catalog(db,{...owner,...change},location);
 const admin=await session(adminPhone);
 return {one,owner,catalog,db,admin,guest:await session(),staff:await session(staff.phone),client:await session(user.phone),admin2:await session(adminPhone)};
}
test('SKU-03 AC-05-02 AC-33-06 · кнопка только администратора, полные остатки остаются у сотрудников',async t=>{
 const {one,db,admin,admin2,guest,staff,client,catalog,owner}=await setup(t);
 const before=await catalog();
 assert.equal(before.length,24);
 assert.ok(before.every(p=>p.stockLabel==='Уточняем'));
 assert.match((await admin('/admin/sku')).body,/Тестовые остатки/);
 for(const visit of [guest,staff,client])assert.equal((await visit(url,install)).status,403);
 assert.equal((await admin(url,{revision:'1'})).status,422);
 assert.equal((await admin(url,{...install,revision:'0'})).status,409);
 assert.equal((await one('SELECT count(*)::int n FROM sku_demo_stock')).n,0);
 const both=await Promise.all([admin(url,install),admin2(url,install)]);
 assert.deepEqual(both.map(x=>x.status),[303,303]);
 assert.equal((await one("SELECT count(*)::int n FROM sku_history WHERE action='demo-stock'")).n,1);
 assert.equal((await one('SELECT count(*)::int n FROM sku_demo_stock')).n,24);
 assert.equal((await one('SELECT count(*)::int n FROM products WHERE onec_ref IS NOT NULL')).n,0);
 assert.equal((await one('SELECT count(*)::int n FROM sku_stock')).n,0);
 assert.equal((await one('SELECT count(*)::int n FROM sku_prices')).n,0);
 await db.query(require('node:fs').readFileSync(require.resolve('../src/db/v2-sku.sql'),'utf8'));
 const a=await catalog(),b=await catalog({kind:'breeder'}),pending=await catalog({status:'pending'});
 for(const [i,example] of demo.entries()){
   const p=a.find(p=>p.sku===example.sku);
   assert.equal(p.stockLabel,['Много','В наличии','Мало','Под заказ'][i%4]);
   assert.equal(p.price,3100+i*25);
   assert.equal(b.find(q=>q.id===p.id).price,example.price);
   assert.equal(pending.find(q=>q.id===p.id).price,undefined);
   assert.ok(!Object.hasOwn(p,'available')&&!Object.hasOwn(p,'availability'));
 }
 const item=a.find(p=>p.sku===demo[0].sku);
 const user=await one('SELECT id,name,phone FROM users WHERE id=$1',[owner.user_id]);
 const pickup=await require('../src/services/v2/ship').prepare(db,{user,iam:owner},{method:'pickup',point:'TEST-MSK'});
 assert.equal(pickup.location.pickupWarehouse,warehouse);
 const basket=async qty=>(await shop.basket(db,owner.user_id,owner,pickup.location,[{id:item.id,qty}])).selected[0];
 assert.equal((await basket(12)).shortage,false);
 assert.equal((await basket(13)).shortage,true);
 assert.ok((await catalog({},{city:'Тула'})).every(p=>p.stockLabel==='Уточняем'));
 assert.ok((await catalog({},{routeWarehouse:randomUUID()})).every(p=>p.stockLabel==='Уточняем'));
 assert.match((await client('/app/shop')).body,/Много/);
 assert.match((await staff('/manager/sku')).body,/12 шт/);
 assert.doesNotMatch((await admin('/admin/sku')).body,/action="\/admin\/sku\/demo-stock"/);
 await db.query('DELETE FROM sku_demo_stock WHERE product_id=$1',[item.id]);
 assert.equal((await admin(url,{confirm:'yes',revision:'2'})).status,303);
 assert.equal((await one('SELECT count(*)::int n FROM sku_demo_stock')).n,23);
 assert.equal((await catalog()).find(p=>p.id===item.id).stockLabel,'Уточняем');
});

test('SKU demo · ручные изменения, настоящие связи, отдельные склады и повторные импорты',async t=>{
 const {db,one,admin,catalog}=await setup(t);
 const ids=[];
 for(const p of demo.slice(0,7))ids.push((await one('SELECT id FROM products WHERE sku=$1',[p.sku])).id);
 const [hidden,inactive,changed,linked,absent,partial,eligible]=ids;
 await db.query("INSERT INTO sku_content(product_id,latest,hidden) VALUES($1,'{}',true)",[hidden]);
 await db.query('UPDATE products SET active=false WHERE id=$1',[inactive]);
 await db.query('UPDATE products SET price=123 WHERE id=$1',[changed]);
 await db.query('DELETE FROM products WHERE id=$1',[absent]);
 await db.query('UPDATE products SET onec_pack=$2 WHERE id=$1',[partial,randomUUID()]);
 const bind=async pid=>{
   const item=randomUUID();
   await db.query('UPDATE products SET onec_ref=$2,onec_pack=$3,onec_units=1 WHERE id=$1',[pid,item,randomUUID()]);
   await db.query("INSERT INTO sku_stock(item,variant,warehouse,version,available,lots) VALUES($1,$2,$3,1,0,'[]')",[item,zero,warehouse]);
 };
 await bind(linked);
 const snapshot=async()=>JSON.stringify((await db.query('SELECT * FROM products ORDER BY id')).rows);
 const old=await snapshot();
 assert.equal((await admin(url,install)).status,303);
 assert.equal(await snapshot(),old);
 assert.equal((await one('SELECT count(*)::int n FROM sku_demo_stock WHERE product_id=ANY($1)',[ids])).n,1);
 assert.equal((await catalog()).find(p=>p.id===linked).stockLabel,'Под заказ');
 assert.equal((await catalog()).find(p=>p.id===changed).stockLabel,'Уточняем');
 await bind(eligible);
 assert.equal((await catalog()).find(p=>p.id===eligible).stockLabel,'Под заказ');
 await db.query('UPDATE sku_config SET stock_version=1');
 assert.ok((await catalog()).every(p=>['Уточняем','Под заказ'].includes(p.stockLabel)));
});

test('SKU demo · нельзя вернуть склад, переключить виды цен или заменить загруженный снимок',async t=>{
 const {db,one,admin}=await setup(t);
 const cfg=await one('SELECT * FROM sku_config');
 for(const patch of ["cities='{}'","owner=gen_random_uuid()","breeder=gen_random_uuid()",
   'price_version=1','stock_version=1','xml_version=1']){
   await db.query('UPDATE sku_config SET '+patch);
   assert.doesNotMatch((await admin('/admin/sku')).body,/action="\/admin\/sku\/demo-stock"/);
   assert.equal((await admin(url,install)).status,409);
   assert.equal((await one('SELECT count(*)::int n FROM sku_demo_stock')).n,0);
   await db.query('UPDATE sku_config SET cities=$1,owner=$2,breeder=$3,price_version=0,stock_version=0,xml_version=0',
     [cfg.cities,cfg.owner,cfg.breeder]);
 }
 await db.query('UPDATE sku_config SET revision=15,low=4,high=20');
 assert.equal((await admin(url,{confirm:'yes',revision:'15'})).status,303);
 assert.equal((await one('SELECT count(*)::int n FROM sku_inventory WHERE demo')).n,24);
 assert.deepEqual(await one('SELECT low,high,revision FROM sku_config'),{low:4,high:20,revision:16});
 for(const column of ['price_version','stock_version','xml_version']){
   await db.query(`UPDATE sku_config SET ${column}=1`);
   assert.equal((await one('SELECT count(*)::int n FROM sku_inventory WHERE demo')).n,0);
   await db.query(`UPDATE sku_config SET ${column}=0`);
 }
});
