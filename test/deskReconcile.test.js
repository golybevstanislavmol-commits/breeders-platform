const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const { pool } = require('../src/db');
const { inTx } = require('../src/db/transaction');
const { fingerprint } = require('../src/onec/exchange');

async function setup(t) {
  const { db, close } = await startLocal();
  t.after(close);
  // inTx выполняет обычный BEGIN/ROLLBACK/COMMIT на соединении изолированной тестовой базы.
  t.mock.method(pool,'connect',async()=>({query:db.query.bind(db),release(){}}));
  for (const [key,value] of Object.entries({ONEC_ORDER_EXCHANGE:'1',ONEC_ORDER_AUTO:'1',ONEC_ORDER_MODE:'retail'})) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(()=>{ if (old==null) delete process.env[key]; else process.env[key]=old; });
  }
  const one = async (sql,args)=>(await db.query(sql,args)).rows[0];
  const user = (role,phone)=>one(`INSERT INTO users(name,phone,password_hash,role,referral_code)
    SELECT 'Тест',$1,password_hash,$2,$3 FROM users WHERE is_admin LIMIT 1
    RETURNING id,phone,name,is_admin,role,desk_guest,access_epoch,staff_epoch`,[phone,role,randomUUID()]);
  const lead = await user('lead_manager','+79000000071');
  const manager = await user('manager','+79000000072');
  const buyer = await user('breeder','+79000000073');
  await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES($1,$2,'assigned','')",
    ['u'+buyer.id,manager.id]);
  const product = await one(`INSERT INTO products(brand,name,sku,price,stock,onec_ref,onec_pack,onec_units)
    VALUES ('Тест','Корм','T-001',350,12,$1,$2,1) RETURNING *`,[randomUUID(),randomUUID()]);
  const item = {product_id:product.id,name:product.name,sku:product.sku,price:350,qty:1};
  const details = {method:'courier',delivery_price:0,payment:'cash',phone:buyer.phone,name:buyer.name,
    address:'Москва, Тестовая улица, 1',date:'2030-01-15'};
  const order = await one(`INSERT INTO orders(user_id,items,total,address,details,created_by,onec_auto,status)
    VALUES ($1,$2,350,$3,$4,$5,true,'new') RETURNING *`,
    [buyer.id,JSON.stringify([item]),details.address,details,lead.id]);
  const line = {Номенклатура_Key:product.onec_ref,Упаковка_Key:product.onec_pack,Серия_Key:randomUUID(),
    ВариантОбеспечения:'Отгрузить',Количество:1,КоличествоУпаковок:1,Цена:350,Сумма:350};
  const job = {action:'poll',map:{retail:true,warehouse:randomUUID()},dispatch:true,seriesStatus:14,
    ref:randomUUID(),number:'00УТ-000123',posted:true,version:'v1',warehouse:'clear',
    remote:'КОбеспечению',hash:fingerprint(order),names:[item.name],
    doc:{Товары:[line],СуммаДокумента:350,Комментарий:'Тест',АдресДоставки:details.address},
    invoice:{ref:randomUUID(),number:'00УТ-000456',posted:true,version:'i1',annulled:false}};
  const request = (user,version)=>({user,params:{id:String(order.id)},body:{version},
    session:{staffEpoch:user.staff_epoch,accessEpoch:user.access_epoch}});
  const read = ()=>one(`SELECT o.*,ut.job,ut.state,ut.error FROM orders o
    JOIN ut_orders ut ON ut.order_id=o.id WHERE o.id=$1`,[order.id]);
  return {db,one,lead,manager,item,order,line,job,request,read};
}

test('Принятие сверки 1С требует главного менеджера и актуального просмотра, повтор исключён', async t => {
  const {db,lead,manager,item,order,line,job,request,read} = await setup(t);
  const error = 'Состав или сумма изменены в 1С';
  await db.query("INSERT INTO ut_orders(order_id,state,actor,job,error) VALUES($1,'error',$2,$3,$4)",
    [order.id,lead.id,job,error]);
  const items = [{...item,price:325,base_price:item.price}];
  const invoice = {...job.invoice,ref:randomUUID(),number:'00УТ-000457',version:'i2'};
  const doc = {...job.doc,СуммаДокумента:325,Товары:[{...line,Цена:325,Сумма:325,Серия_Key:randomUUID()}]};
  const inspect = t.mock.method(require('../src/onec/reconcile'),'inspect',async (o,linked)=>{
    assert.equal(o.id,order.id);
    assert.equal(linked.ref,job.ref);
    return {doc,invoice,items,total:325,
      lines:[{sku:item.sku,name:item.name,priceBefore:350,priceAfter:325,qty:1,series:'До 04.04.28'}],
      version:'v2',commentBefore:'Тест',commentAfter:'Тест',remoteVersion:'v2',
      balances:[{shipping:1,paperwork:1,reserved:0,need:0,picking:false,seriesMatch:true}]};
  });
  const { preview, accept } = require('../src/deskReconcile');
  const before = await read();
  await assert.rejects(preview(db,request(manager)),{status:403});
  assert.equal(inspect.mock.callCount(),0);
  const { version,invoiceBefore,invoiceAfter,totalBefore,totalAfter } = await preview(db,request(lead));
  assert.ok(version);
  assert.equal(invoiceBefore,job.invoice.number);
  assert.equal(invoiceAfter,invoice.number);
  assert.equal(totalBefore,order.total);
  assert.equal(totalAfter,325);
  const save = (user,token=version)=>accept(db,inTx,request(user,token));
  await assert.rejects(save(manager),{status:403});
  await assert.rejects(save(lead,'b'.repeat(64)),{status:409});
  await db.query(`INSERT INTO order_edit_locks(order_id,editor_id,lock_id,lease,expires_at)
    VALUES ($1,$2,$3,$4,now()+interval '1 minute')`,[order.id,manager.id,randomUUID(),randomUUID()]);
  await assert.rejects(save(lead),{status:409});
  await db.query('DELETE FROM order_edit_locks WHERE order_id=$1',[order.id]);
  assert.deepEqual(await read(),before);
  assert.equal(await save(lead),order.id);
  const saved = await read();
  assert.deepEqual(saved.items,items);
  assert.equal(saved.total,325);
  assert.equal(saved.edit_revision,order.edit_revision+1);
  assert.equal(saved.status,'new');
  assert.equal(saved.created_by,lead.id);
  assert.equal(saved.address,order.address);
  assert.deepEqual(saved.details,order.details);
  assert.equal(saved.state,'queued');
  assert.equal(saved.error,null);
  assert.equal(saved.job.action,'poll');
  assert.equal(saved.job.ref,job.ref);
  assert.equal(saved.job.version,'v2');
  assert.equal(saved.job.hash,fingerprint(saved));
  assert.deepEqual(saved.job.invoice,invoice);
  assert.deepEqual(saved.job.doc.Товары,doc.Товары);
  await assert.rejects(save(lead),{status:409});
  assert.deepEqual(await read(),saved);
  const {rows} = await db.query('SELECT actor,changes FROM order_events WHERE order_id=$1',[order.id]);
  assert.equal(rows.length,1);
  assert.equal(rows[0].actor,lead.id);
  assert.ok(rows[0].changes?.length);
});

test('Конфликт до записи · главный менеджер получает заказ из 1С без повтора отклонённого удаления', async t => {
  const {db,one,lead,manager,item,order,job,request,read} = await setup(t);
  const extra = await one(`INSERT INTO products(brand,name,sku,price,stock,onec_ref,onec_pack,onec_units)
    VALUES ('Тест','Масло','T-002',295,0,$1,$2,1) RETURNING *`,[randomUUID(),randomUUID()]);
  const items = [item,{product_id:extra.id,name:extra.name,sku:extra.sku,price:295,qty:1}];
  const original = await one('UPDATE orders SET items=$2,total=645 WHERE id=$1 RETURNING *',
    [order.id,JSON.stringify(items)]);
  const oil = {ИдентификаторСтроки:randomUUID(),Номенклатура_Key:extra.onec_ref,Упаковка_Key:extra.onec_pack,
    ВариантОбеспечения:'КОбеспечению',Количество:1,КоличествоУпаковок:1,Цена:295,Сумма:295};
  const prior = {...job.doc,Товары:[...job.doc.Товары,oil],СуммаДокумента:645};
  const edit = {...job,action:'edit',prior,priorNames:items.map(i=>i.name),hash:fingerprint(original),
    editActor:lead.id,editAttempted:false,revision:{items:[item],total:350,
      details:order.details,address:order.address,comment:order.comment}};
  const error = 'Заказ изменён в 1С. Сверьте его вручную';
  await db.query("INSERT INTO ut_orders(order_id,state,actor,job,error) VALUES($1,'error',$2,$3,$4)",
    [order.id,lead.id,edit,error]);
  const doc = {...prior,Товары:[...job.doc.Товары,{...oil,ИдентификаторСтроки:randomUUID()}]};
  const inspect = t.mock.method(require('../src/onec/reconcile'),'inspectUnsent',async (o,linked)=>{
    assert.equal(o.id,order.id);
    assert.equal(linked.action,'edit');
    assert.deepEqual(linked.prior,prior);
    assert.equal(linked.doc.СуммаДокумента,350);
    return {doc,invoice:job.invoice,items,total:645,version:'v2',commentBefore:'Тест',commentAfter:'Тест',
      lines:items.map(i=>({sku:i.sku,name:i.name,priceBefore:i.price,priceAfter:i.price,qty:i.qty,series:null})),
      balances:[{shipping:1,paperwork:1,reserved:0,need:0,picking:false,seriesMatch:true},
        {shipping:0,paperwork:0,reserved:0,need:1,picking:false}]};
  });
  const {preview,accept} = require('../src/deskReconcile');
  const setJob = value=>db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[order.id,value]);
  await assert.rejects(preview(db,request(manager)),{status:403});
  for (const unsafe of [{editAttempted:true},{orderCheckpoint:{ref:job.ref}},{invoiceStep:{kind:'patch'}}]) {
    await setJob({...edit,...unsafe});
    await assert.rejects(preview(db,request(lead)),{status:409});
  }
  assert.equal(inspect.mock.callCount(),0);
  await setJob(edit);
  const {version} = require('../src/deskEdit');
  const currentVersion = async()=>version(await require('../src/deskData').order(db,lead,String(order.id)));
  const draft = user=>one('SELECT * FROM order_edit_drafts WHERE order_id=$1 AND editor_id=$2',[order.id,user.id]);
  const payload = {fields:{comment:'Убрать масло'},lines:[{id:item.product_id,sku:item.sku,qty:1,price:350}]};
  const addDraft = async user=>db.query(`INSERT INTO order_edit_drafts
    (order_id,editor_id,version,revision,writer,seq,payload) VALUES ($1,$2,$3,$4,$5,1,$6)`,
    [order.id,user.id,await currentVersion(),'a'.repeat(43),randomUUID(),payload]);
  await addDraft(lead);
  const own = await draft(lead);
  await addDraft(manager);
  const other = await draft(manager);
  await assert.rejects(preview(db,request(lead)),{status:409});
  assert.deepEqual(await draft(manager),other);
  await db.query('DELETE FROM order_edit_drafts WHERE order_id=$1 AND editor_id=$2',[order.id,manager.id]);
  const before = await read();
  const view = await preview(db,request(lead));
  assert.equal(view.totalBefore,645);
  assert.equal(view.totalAfter,645);
  assert.equal(view.invoiceAfter,job.invoice.number);
  assert.deepEqual(view.lines.map(l=>l.sku),items.map(i=>i.sku));
  const save = user=>accept(db,inTx,request(user,view.version));
  await assert.rejects(save(manager),{status:403});
  await setJob({...edit,editAttempted:true});
  await assert.rejects(save(lead),{status:409});
  await setJob(edit);
  assert.deepEqual(await read(),before);
  assert.deepEqual(await draft(lead),own);
  assert.equal(await save(lead),order.id);
  const saved = await read();
  assert.equal(saved.edit_revision,original.edit_revision);
  assert.deepEqual(saved.items,original.items);
  assert.equal(saved.total,original.total);
  assert.deepEqual(saved.details,original.details);
  assert.equal(saved.state,'queued');
  assert.equal(saved.error,null);
  assert.equal(saved.job.action,'poll');
  assert.equal(saved.job.ref,job.ref);
  assert.equal(saved.job.version,'v2');
  assert.equal(saved.job.hash,fingerprint(saved));
  assert.deepEqual(saved.job.invoice,job.invoice);
  assert.deepEqual(saved.job.doc,doc);
  assert.deepEqual(saved.job.names,edit.priorNames);
  for (const key of ['prior','priorNames','revision','editActor']) assert.ok(saved.job[key]==null,key);
  const restored = await draft(lead);
  assert.notEqual(restored.version,own.version);
  assert.equal(restored.version,await currentVersion());
  assert.deepEqual(restored.payload,own.payload);
  assert.equal(restored.revision,own.revision);
  await assert.rejects(save(lead),{status:409});
  assert.deepEqual(await read(),saved);
  const events = await db.query('SELECT actor,source FROM order_events WHERE order_id=$1',[order.id]);
  assert.deepEqual(events.rows,[{actor:lead.id,source:'onec'}]);
});
