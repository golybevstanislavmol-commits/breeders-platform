const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const { pool } = require('../src/db');
const { inTx } = require('../src/db/transaction');
const { fingerprint } = require('../src/onec/exchange');

test('Принятие сверки 1С требует главного менеджера и актуального просмотра, повтор исключён', async t => {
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
  const request = (user,version)=>({user,params:{id:String(order.id)},body:{version},
    session:{staffEpoch:user.staff_epoch,accessEpoch:user.access_epoch}});
  const read = ()=>one(`SELECT o.*,ut.job,ut.state,ut.error FROM orders o
    JOIN ut_orders ut ON ut.order_id=o.id WHERE o.id=$1`,[order.id]);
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
