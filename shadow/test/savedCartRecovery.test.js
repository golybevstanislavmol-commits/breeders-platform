'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {create,reconcile}=require('../savedCart.mts');

test('Перезапуск после фиксации заказа очищает только купленную ревизию своего покупателя',async t=>{
  const db=await require('../v2Memory.cts').openMemory();
  const store=require('../store.cts').openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(async()=>{store.close();await db.close()});
  await db.exec(`CREATE SCHEMA v2;
    CREATE TABLE v2.state_profiles (name text PRIMARY KEY);
    CREATE TABLE v2.orders(checkout_key uuid PRIMARY KEY,channel text,acting boolean,
      user_id integer,actor_id integer,actor_role text,kind text);`);
  let commits=0;
  store.drain=async()=>{commits++};
  const keys=new Map();
  async function cart(id,kind='owner',name='cart/personal/live/'+id+'/'+kind){
    const revision=randomUUID();
    store.profiles.set(name,{revision,kind,version:'v1',lines:[{id:11,qty:1}]});
    await db.query('INSERT INTO v2.state_profiles VALUES ($1)',[name]);
    keys.set(id,name);
    return revision;
  }
  async function order(revision,id,kind='owner',acting=false,channel='shop',actor=id,role=kind){
    await db.query('INSERT INTO v2.orders VALUES($1,$2,$3,$4,$5,$6,$7)',[revision,channel,acting,id,actor,role,kind]);
  }
  await order(await cart(1),1);
  await order(await cart(2),3);
  await order(await cart(3),3,'breeder');
  await order(await cart(4),4,'owner',true);
  await order(await cart(5),5,'owner',false,'desk');
  await order(await cart(6,'owner','cart/personal/acting.owner/6'),6);
  await cart(7);
  await order(await cart(8),8);
  await order(await cart(12),12,'owner',true,'shop',1);
  await order(await cart(13),13,'owner',true,'shop',1,'manager');
  await order(await cart(14),14,'owner',false,'shop',1);
  await order(await cart(15),16,'owner',true,'shop',1);
  for(const id of [9,10,11,16,17]){
    const key=await cart(id,'breeder');
    const actor=id>=16?{id:1,is_admin:true}:{id:id===11?2:id};
    require('../priceOrders.cts').save(store,{key,live:id!==10&&id!==17,customer:{id},actor,
      record:{items:[{unit:null,qty:1}],details:{kind:'breeder'}}});
  }
  // A new revision may already have replaced the purchased one.
  const read=id=>store.profiles.get(keys.get(id));
  const newer={...read(8),revision:randomUUID(),lines:[{id:13,qty:2}]};
  const guarded={query:async(sql,args)=>{
    const result=await db.query(sql,args);
    if(sql.includes('FROM v2.orders'))store.profiles.set(keys.get(8),newer);
    return result;
  }};
  await reconcile(guarded,store);
  assert.deepEqual(read(8),newer);
  for(const id of [2,3,4,5,6,7,10,11,13,14,15,17])assert.deepEqual(read(id).lines,[{id:11,qty:1}]);
  for(const id of [1,9,12,16])assert.deepEqual(read(id).lines,[],String(id));
  await reconcile(db,store);
  assert.equal(commits,1);
  const session={identity:{version:'v1'},role:'owner',profile:{}};
  const saved=create(store.profiles)(session,'personal/live/1/owner');
  session.profile.shop.lines.set(12,{id:12,qty:1});
  saved.save();
  assert.deepEqual(read(1).lines,[{id:12,qty:1}]);
});
