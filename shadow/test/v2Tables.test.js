'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {Client}=require('pg');
const {tables}=require('../v2Tables.cts');
const {copyOnce}=require('../v2Import.cts');
const {openMemory}=require('../v2Memory.cts');
const {readHistory}=require('../historySource.cts');
const {validateBuyer}=require('../liveAccess.cts');
const source=require('../source.cts');

test('Переносятся только явно разрешённые поля. Нет сессий, очередей, кодов входа и платёжных ссылок',()=>{
  for(const name of ['session','sessions','login_attempts','phone_challenges','iam_sms_outbox','ord_attempts',
    'ord_approval','tg_admin_orders','msg_outbox','order_payment_sms','ut_clients','pay_sandbox','cart_items'])
    assert.equal(tables[name],undefined,name);
  for(const [name,spec] of Object.entries(tables)){
    assert.match(name,/^[a-z][a-z0-9_]*$/);
    assert.equal(new Set(spec.columns).size,spec.columns.length);
    for(const c of spec.columns){
      assert.match(c,/^[a-z][a-z0-9_]*$/);
      assert.doesNotMatch(c,/^(?:code|.*_code|url|form_url|token|ticket|event_key|tg_.*|due_at|api_key|secret|otp|digest|checkout_key)$/);
    }
    for(const c of [...spec.required,...Object.keys(spec.select||{}),...spec.indexes.flat()])
      assert.ok(spec.columns.includes(c),name+'.'+c);
  }
  assert.ok(tables.users.columns.includes('password_hash'));
  assert.equal(tables.iam_memberships.optional,true);
  assert.equal(tables.iam_active.optional,true);
  assert.equal(tables.order_payment_links.required.includes('method_changed'),false);
  assert.ok(!tables.users.required.includes('home_closed_at'));
  assert.ok(tables.ut_orders.select.job);
  assert.ok(!tables.ut_orders.columns.includes('due'));
});

const secret='must_stay_in_v1';
const hash='$2b$10$'+'a'.repeat(53);
const photo='https://cdn.kotmatros.ru/wa-data/public/shop/products/10/11/images/12/13.400.jpg';
const href='https://private.invalid/'+secret;
const uuid=n=>'12121212-3434-4545-6767-'+String(n).padStart(12,'0');
const phone='+79000000001';
const checkout={courier:true,pickup_locations:[{point:'Варшавка',city:'Москва',address:'Улица, 1',enabled:true}],
  paymentOptionsVersion:3,payments:['qr_cash','online'],onecPaymentForms:{online:'Безналичная'}};
const filters=[{key:'brand',view:'list',manual:['A','B'],order:'auto',enabled:true,hideEmpty:false,limit:2}];
const zones={enabled:true,zones:[{id:'z',name:'Москва',days:[1,2],polygon:[[1,2],[3,4],[5,6]],
  active:true,warehouse:'Москва',price:0,freeFrom:null,min:100}]};
const details={kind:'owner',method:'courier',phone,addr:{city:'Москва',street:'Улица, 1'}};
const item={product_id:1,qty:2,price:11.25,seriesChoice:[{id:uuid(7),packs:1}]};
async function seed(db){
  await db.exec(`
    INSERT INTO users(id,name,phone,password_hash,referral_code,tg_link_code)
      VALUES(1,'Мария','${phone}','${hash}','id1','${secret}'),(2,'Москва','+79000000002','${secret}','id2',null);
    INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES(1,'owner','approved','${secret}');
    INSERT INTO iam_active(user_id,kind) VALUES(1,'owner');
    INSERT INTO iam_identity_cases(phone,reason,evidence,decision) VALUES
      ('${phone}','sms','${secret}','release'),('+79000000002','sms','${secret}',NULL);
    INSERT INTO verified_phones(phone,uid,main) VALUES('${phone}',1,true);
    INSERT INTO user_addresses(user_id,city,street,note) VALUES(1,'Москва','Улица, 1','${secret}');
    INSERT INTO products(id,brand,name,price,sku,onec_ref,onec_pack,onec_units,images,image,url,
      variant_group,features,search_doc,external_id,barcode,stock_snapshot_at,store_stock) VALUES
      (1,'Тест','Корм',11.25,'123','${uuid(1)}','${uuid(2)}',1,
        '["${href}","${photo}"]','${photo}','${href}',10,'[["Цвет","Белый"]]','test:1','76543','001',now(),'{"СПБ":0}');
    INSERT INTO settings(key,value) VALUES('feed_url','${href}'),('api_key','${secret}'),
      ('shop_filters','${JSON.stringify(filters)}'),('search_synonyms','кот кошка'),
      ('checkout','${JSON.stringify({...checkout,secret})}'),('delivery_zones','${JSON.stringify(zones)}');
    INSERT INTO orders(id,user_id,items,address,total,status,details,onec_auto,comment,checkout_key)
      VALUES(100,1,'${JSON.stringify([{...item,secret}])}','Москва',22.50,'new',
        '${JSON.stringify({...details,addr:{...details.addr,secret},paymentLink:href})}',true,'${href}','${uuid(40)}');
    INSERT INTO order_events(order_id,actor,status,changes)
      VALUES(100,1,'new','[{"item":{"sku":"123","secret":"${secret}"}}]');
    INSERT INTO ut_orders(order_id,state,job,error) VALUES(100,'queued',
      '{"ref":"${uuid(3)}","number":"000100","map":{"secret":"${secret}"},"secret":"${secret}",
        "invoice":{"posted":true,"token":"${secret}"},"shipment":{"orders":[{"posted":true,"secret":"${secret}"}]}}','${secret}');
    INSERT INTO order_payment_links(actor,order_id,code,bank_number,edit_revision,amount_kopecks,form_url,expires_at,ut_ref)
      VALUES(1,100,'${secret}','000100',2,2250,'${href}',now(),'${uuid(4)}');
    INSERT INTO order_payment_pages(order_id,code,ut_ref) VALUES(100,'${secret}','${uuid(5)}');
    INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES(1,'${phone}','Мария','customer');
    INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES(1,'${uuid(6)}','00УТ-000042','2024-01-08 09:00:00',true,'Закрыт',22.5,'RUB',ARRAY['${phone}'],
        '{"address":"Москва","service":[],"secret":"${secret}","lines":[{"sku":"123","qty":2,"pack":2,
         "amount":22.50,"price":11.25,"cancelled":false,"code":"${secret}"}]}'),
        (2,'${uuid(8)}','00УТ-000043','2024-01-09 09:00:00',false,'',0,'',ARRAY[]::text[],'{"redacted":true}');
    INSERT INTO archive_contact_addresses(contact_id,source_order_id,source_hash,city,street)
      SELECT 1,id,md5(jsonb_build_array(data->>'address',data->>'note',data->>'delivery',data->>'extra')::text),
        'Москва','Улица, 1' FROM archive_orders WHERE id=1;
    INSERT INTO archive_exclusions(digest) VALUES('${secret}');
  `);
}
function reader(db){
  return async work=>{
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try{
      await db.query('SET LOCAL search_path=pg_catalog');
      return await work(db);
    }finally{await db.query('ROLLBACK')}
  };
}

test('Синтетическая копия V1 в отдельную память читается через обычные API Shadow',async t=>{
  // Two independent in-process PostgreSQL engines. No network or credentials.
  const src=await openMemory();
  t.after(()=>src.close());
  const dst=await PGlite.create('memory://');
  t.after(()=>dst.close());
  await seed(src);
  await dst.query('SET search_path=pg_catalog');
  const summary=await copyOnce(dst,{origin:'1'.repeat(64),destination:'2'.repeat(64),
    read:reader(src),tables,install:async()=>{}});
  assert.equal(summary.counts.users,2);
  assert.equal(summary.counts.orders,1);
  assert.equal(summary.counts.settings,4);
  assert.equal(summary.counts.iam_identity_cases,1);
  for(const name of Object.keys(tables)){
    const {rows}=await dst.query('SELECT * FROM public.'+name);
    assert.equal(JSON.stringify(rows).includes(secret),false,name);
  }
  const [{password_hash},disabled]=(await dst.query('SELECT * FROM public.users ORDER BY id')).rows;
  assert.equal(password_hash,hash);
  assert.equal(disabled.password_hash,'!');
  assert.equal((await validateBuyer(dst,1,'owner')).id,1);
  assert.equal(await validateBuyer(dst,1,'breeder'),null);
  assert.equal(await validateBuyer(dst,2,'breeder'),null);
  const settings=new Map((await dst.query('SELECT key,value FROM public.settings')).rows.map(x=>[x.key,x.value]));
  assert.deepEqual(JSON.parse(settings.get('checkout')),checkout);
  assert.deepEqual(JSON.parse(settings.get('delivery_zones')),zones);
  const h=await readHistory(reader(dst));
  assert.equal(h.excludedCount,1);
  assert.deepEqual(h.orders.map(o=>o.id),[1]);
  assert.equal(h.orders[0].street,'Улица, 1');
  assert.equal(h.orders[0].lines[0].price,11.25);
  for(const n of [3,4,5,8])assert.ok(h.blockedRefs.has(uuid(n)));
  const desk=require('../deskBuyers.cts').create(reader(dst));
  assert.equal((await desk.clients({q:'100',query:require('../staffOrder.mts').numberQuery('100'),ids:[]})).items[0].subject,'u1');
  assert.equal((await desk.addresses('u1')).items[0].city,'Москва');
  assert.equal((await desk.archive('a1','u1')).items[0].qty,2);

  // Exercise production read paths against the already open in-memory target.
  t.mock.method(Client.prototype,'connect',async()=>{});
  t.mock.method(Client.prototype,'end',async()=>{});
  t.mock.method(Client.prototype,'query',(sql,params)=>dst.query(sql,params));
  const url='postgresql://example:none@example.invalid/copy';
  const catalog=await source.readCatalog(url,{search:true});
  assert.equal(catalog.rows[0].image,photo);
  assert.deepEqual(catalog.rows[0].images,[photo]);
  assert.equal(catalog.rows[0].variant_group,10);
  assert.deepEqual(catalog.rows[0].features,[['Цвет','Белый']]);
  assert.equal(catalog.rows[0].external_id,'76543');
  assert.ok(catalog.rows[0].search_doc);
  assert.deepEqual(JSON.parse(catalog.search.filters),filters);
  assert.equal(catalog.search.synonyms,'кот кошка');
  const orders=[];
  const audit={};
  await source.scan(url,page=>orders.push(...page),{audit});
  assert.equal(orders.length,1);
  assert.deepEqual(orders[0].order.details,details);
  assert.deepEqual(orders[0].order.items,[item]);
  assert.equal(orders[0].order.onec_auto,true);
  assert.equal(orders[0].related.ut.state,'queued');
  assert.equal(orders[0].related.ut.number,'000100');
  assert.equal(orders[0].related.ut.invoice_posted,true);
  assert.equal(orders[0].related.payments[0].amount_kopecks,2250);
  assert.equal(orders[0].events[0].changes[0].item.sku,'123');
});
