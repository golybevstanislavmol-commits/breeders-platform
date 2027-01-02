'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {openMemory}=require('../v2Memory.cts');
const {compile,stats}=require('../history.cts');
const {create,orderScope}=require('../liveAccess.cts');
const ledger=require('../v2Ledger.cts');
const runtime=require('../v2Runtime.cts');

test('Общая история отдела включает доступные KM за пределами последних 20 и не дублирует документы',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const url='postgres://local:fixture@postgres-gegq.railway.internal/ligalap_v2';
  const env={SHADOW_MODE:'mirror',SHADOW_LIVE_URL:url,SHADOW_SOURCE_URL:url,SHADOW_IMPORT:'off'};
  const connect=work=>work(db),password=randomUUID(),hash=bcrypt.hashSync(password,4);
  const phone=id=>'+7900000000'+id;
  await db.query('CREATE SCHEMA v2');
  await ledger.install(db);
  for(const [id,role] of [[1,'manager'],[2,'manager'],[3,'lead_manager'],[4,'breeder'],[5,'breeder']]){
    await db.query(`INSERT INTO users(id,phone,name,role,password_hash,referral_code)
      VALUES($1,$2,$3,$4,$5,$6)`,[id,phone(id),'Имя '+id,role,hash,'ref'+id]);
  }
  const auth=create(env,{read:connect});
  async function scope(id){
    const identity=await auth.login(phone(id),password);
    return orderScope({identity,role:identity.role},{id,phone:phone(id),role:identity.role,epoch:0});
  }
  const manager=await scope(1),stranger=await scope(2),author=await scope(3),buyer=await scope(4);
  const service=await runtime.create(env,{connect});
  const managerRef=randomUUID(),doc=randomUUID(),keys=new Map();
  const details={version:2,kind:'breeder',payment:'online',paymentLabel:'Оплата по ссылке',
    buyerName:'Имя 4',buyer_phone:phone(4),recipientOther:true,recipientPhone:phone(5),
    managerRef,managerName:'Имя 1',onec_manager_id:1,orderWarehouse:'Москва',
    method:'delivery',date:'2030-01-01',street:'Улица',intercom:'private-code',onecNotes:{order:'private-note'}};
  const items=[{qty:1,unit:10035,name:'Корм',sku:'123',pack:'1 кг',packKey:'private-pack'}];
  for(let id=101;id<=121;id++){
    const key=randomUUID();
    keys.set(id,key);
    await db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,
        acting,user_id,kind,items,details,goods_cents,fee_cents,total_cents,status,created_at)
      VALUES($1,$2,$3,repeat('a',64),'desk',3,'lead',false,4,'breeder',$4,$5,10035,0,10035,$6,$7)`,
    [id,ledger.number(id),key,JSON.stringify(items),id===121?{...details,buyer_phone:phone(5)}:details,
      id===101?'confirmed':'new',new Date(Date.UTC(2026,11,id-100))]);
  }
  await db.query(`INSERT INTO v2.onec_documents(order_id,external,request_hash,ref,number,stage)
    VALUES(101,'KM-000101',repeat('a',64),$1,'00УТ-000123','done'),
          (102,'KM-000102',repeat('b',64),$2,'00УТ-000124','review')`,[doc,randomUUID()]);
  await db.query(`INSERT INTO v2.queue(order_id,target,state,job_key,reason) VALUES
    (101,'bank','done','bank/101','bank_paid'),(101,'onec','done','onec/101',NULL)`);
  await db.query('ALTER TABLE v2.queue ADD COLUMN IF NOT EXISTS payment_snapshot jsonb');
  await db.query("UPDATE v2.queue SET payment_snapshot=$1 WHERE order_id=101 AND target='bank'",
    [{source:'bank',total:10035,paid:10035,due:0,checkedAt:new Date()}]);
  const archive={id:7,num:'00УТ-000123',ref:doc,date:'2026-11-30T08:00:00Z',posted:true,status:'Закрыт',
    phones:[phone(4)],primary:phone(4),total:100.35,currency:'руб.',lines:[{qty:1,name:'Корм',sku:'123'}]};
  const index=compile({orders:[archive,{...archive,id:8,ref:randomUUID()}],contacts:[],managers:[],
    customers:[4,5].map(id=>({id,phone:phone(id),role:'breeder',name:'Имя '+id}))},
    {profiles:new Map(),currentOrders:()=>[]});
  const history=await service.staffHistory(manager,index);
  assert.equal(history.visible.length,22);
  assert.equal(history.duplicates,1);
  assert.equal(history.visible[0].number,'KM-000121');
  assert.equal(history.visible.at(-1).ref,'a8');
  const first=history.forUser(4).find(e=>e.number==='KM-000101');
  assert.equal(first.path,'/v2/orders/'+keys.get(101));
  assert.deepEqual(first.row.ut,{ref:doc,number:'00УТ-000123'});
  assert.equal(first.paymentReason,'bank_paid');
  assert.equal(first.items[0].sum,10035);
  assert.equal(first.managerRef,managerRef);
  assert.equal(history.byId.get('v102').row.ut,null);
  assert.equal(history.byId.get('v121').uid,null);
  assert.equal(history.byId.get('v121').row.order.details.street,undefined);
  assert.equal(history.forUser(5).length,0);
  assert.equal(history.forUser(4).length,21);
  assert.equal(stats(history.forUser(4)).total,20070);
  assert.equal(require('../historyReport.cts').summary(history).total,20070);
  assert.doesNotMatch(JSON.stringify(history.visible),/private-note|private-code|private-pack/);
  const {select,read}=require('../staffList.cts');
  const people=require('../clients.cts').directory(history);
  const search=(kind,q)=>select({kind,index:history,people,session:manager,state:read({q},kind)}).rows;
  for(const q of ['KM-000101','00УТ-000123','101 — 123']){
    assert.deepEqual(search('clients',q).map(u=>u.id),[4]);
    assert.ok(search('orders',q).some(o=>o.path===first.path));
  }
  const [result]=search('orders','101 — 123');
  assert.equal(result.number,'101 — 123');
  assert.equal(result.payMethod,'По ссылке');
  assert.equal(result.pay,'Оплачен');
  assert.equal(result.subject,'u4');
  assert.equal(search('orders',phone(4)).some(o=>o.path===first.path),true);
  const card=await service.receipt(manager,keys.get(101),'token');
  assert.match(card.rendered,/<h1[^>]*>Заказ № 101 — 123<\/h1>/);
  assert.equal((await service.receipt(stranger,keys.get(101),'token')).order.id,101);
  assert.equal((await service.staffHistory(stranger,index)).visible.length,22);
  assert.equal((await service.staffHistory(author,index)).visible.length,22);
  for(const unauthorized of [null,buyer,{...manager,role:'admin'}]){
    assert.equal(await service.staffHistory(unauthorized,index),index);
  }
  assert.equal(index.visible.length,2);
  assert.equal(index.forUser(4).length,2);
  assert.ok(!index.byId.has('v101'));
  await db.query('UPDATE users SET staff_epoch=staff_epoch+1 WHERE id=1');
  assert.equal(await service.staffHistory(manager,index),index);
});
