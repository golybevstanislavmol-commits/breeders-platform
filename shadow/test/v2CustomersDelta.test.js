'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {Client}=require('pg');
const {audit,apply,guestIds}=require('../v2CustomersDelta.cts');
const {tables}=require('../v2Tables.cts');
const {copyOnce}=require('../v2Import.cts');
const {install}=require('../v2Ledger.cts');

if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL)test('V1 customer cutover keeps V2 enrichment and fails closed on collisions',async t=>{
  const u=new URL(process.env.TEST_DATABASE_URL);
  assert.ok(u.protocol==='postgres:'&&u.hostname==='127.0.0.1'&&u.pathname==='/postgres'&&!u.search&&!u.hash);
  const setup=new Client({connectionString:u.href}),clients=[],names=[];
  await setup.connect();
  t.after(async()=>{
    for(const c of clients)await c.end();
    for(const name of names)await setup.query('DROP DATABASE '+name+' WITH (FORCE)');
    await setup.end();
  });
  async function create(){
    const name='ll_customers_'+randomBytes(10).toString('hex');
    await setup.query('CREATE DATABASE '+name);
    names.push(name);
    u.pathname='/'+name;
    const db=new Client({connectionString:u.href});
    await db.connect();
    clients.push(db);
    return db;
  }
  const src=await create(),dst=await create();
  await require('../../src/db').applySchema(src,true);
  const read="BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL TIME ZONE 'UTC'";
  const addresses=`INSERT INTO public.archive_contact_addresses(source_order_id,contact_id,source_hash,city,street)
    SELECT id,1,md5(jsonb_build_array(data->>'address',data->>'note',data->>'delivery',data->>'extra')::text),
       'Москва',data->>'address' FROM public.archive_orders WHERE id=$1`;
  await src.query(`INSERT INTO users(phone,name,password_hash,referral_code) VALUES ('+79000000001','Имя','!','private');
    INSERT INTO products(brand,name,price,sku,onec_units,search_doc) VALUES ('B','C',700,'K-11',6,to_tsvector('simple','sample'));
    INSERT INTO orders(user_id,items,address,total,manager_note,status) VALUES(1,'[]','Новая, 2',100,'','new');
    INSERT INTO archive_contacts(phone) VALUES ('+79000000009');
    INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
      SELECT gen_random_uuid(),n,now(),true,'Отгружен',100,'RUB',ARRAY['+79000000009'],
        jsonb_build_object('address','Улица '||n) FROM generate_series(1,3) n`);
  await src.query(addresses,[1]);
  await src.query(read);
  await copyOnce(dst,{origin:'1'.repeat(64),destination:'2'.repeat(64),tables,install,read:work=>work(src)});
  await src.query('COMMIT');
  await src.query(`INSERT INTO users(phone,name,password_hash,referral_code) VALUES ('+79000000002','Покупатель','private','second');
    UPDATE users SET name='Клиент' WHERE id=1;
    UPDATE archive_contacts SET display_name='Контакт' WHERE id=1;
    INSERT INTO archive_contacts(phone) VALUES ('+79000000005')`);
  await src.query(addresses,[3]);
  await dst.query(`UPDATE public.users SET kennel='Питомник';
    UPDATE public.archive_contacts SET kennel='Питомник';
    UPDATE public.archive_contact_addresses SET entrance='4'`);
  await dst.query(addresses,[2]);
  await assert.rejects(audit(src,dst),/INVALID/);
  await src.query(read);
  await assert.rejects(apply(src,dst));
  await dst.query(read);
  const report=await audit(src,dst);
  assert.equal(report.conflicts,0,JSON.stringify(report));
  assert.equal(report.users.added,1);
  assert.equal(report.archive_contacts.added,1);
  assert.equal(report.archive_contact_addresses.local,1);
  assert.deepEqual(report.users.fields,{name:1,kennel:1});
  assert.doesNotMatch(JSON.stringify(report),/private|Улица|Покупатель|Питомник|7900/);
  await dst.query('ROLLBACK');
  const count=async()=>Number((await dst.query('SELECT count(*) AS n FROM public.users')).rows[0].n);
  for(const sql of [
    "UPDATE public.users SET is_admin=true WHERE id=1",
    "INSERT INTO public.users(id,phone) VALUES(9,'89000000002')",
    "INSERT INTO public.users(id,phone) VALUES(2,'+79000000003')",
    `INSERT INTO v2.client_credentials(user_id,source,phone,epoch,revision,password_hash)
      VALUES(2,'legacy','+79000000003',0,gen_random_uuid(),'private')`,
    "UPDATE public.archive_contacts SET phone='+79000000006'",
    "UPDATE public.archive_contact_addresses SET source_hash='stale' WHERE source_order_id=2",
    "UPDATE public.archive_contact_addresses SET street='Другой дом' WHERE source_order_id=1"
  ]){
    await dst.query('BEGIN');
    await dst.query(sql);
    const before=await count();
    const diff=await audit(src,dst);
    assert.ok(diff.conflicts>0,sql);
    if(sql.includes('client_credentials')){
      assert.deepEqual(diff.users.accounts,{'v2.client_credentials.id':1,'new.breeder.account':1});
      assert.doesNotMatch(JSON.stringify(diff),/7900|private/);
    }
    if(sql.includes('89000000002'))assert.equal(diff.users.accounts['dst.users.phone.other.account'],1);
    await assert.rejects(apply(src,dst),/V2_CUSTOMERS_CONFLICT/);
    assert.equal(await count(),before);
    await dst.query('ROLLBACK');
  }
  await dst.query('BEGIN');
  await dst.query('UPDATE v2.order_cutover SET confirmed_at=now(),imported_through=1,last_id=1');
  await assert.rejects(apply(src,dst),/INVALID/);
  await dst.query('ROLLBACK');
  await dst.query('BEGIN');
  await dst.query('ALTER TABLE public.users ADD CHECK (id=1)');
  await assert.rejects(apply(src,dst),/INVALID/);
  assert.equal((await dst.query('SELECT count(*) AS n FROM public.archive_contacts')).rows[0].n,'1');
  await dst.query('ROLLBACK');
  await dst.query('BEGIN');
  assert.deepEqual(await apply(src,dst),report);
  assert.equal(await count(),2);
  assert.deepEqual((await dst.query('SELECT name,kennel,password_hash FROM public.users ORDER BY id')).rows,
    [{name:'Клиент',kennel:'Питомник',password_hash:'!'},{name:'Покупатель',kennel:null,password_hash:'!'}]);
  assert.equal((await dst.query('SELECT kennel FROM public.archive_contacts WHERE id=1')).rows[0].kennel,'Питомник');
  assert.equal((await dst.query('SELECT count(*) AS n FROM public.archive_contact_addresses')).rows[0].n,'3');
  assert.equal((await dst.query('SELECT entrance FROM public.archive_contact_addresses WHERE source_order_id=1')).rows[0].entrance,'4');
  assert.equal((await apply(src,dst)).users.added,0);
  await dst.query('ROLLBACK');
  assert.equal(await count(),1);
  await src.query('ROLLBACK');
  const stale="UPDATE public.archive_contact_addresses SET source_hash='legacy' WHERE source_order_id=1";
  await src.query(stale);
  await src.query(read);
  await dst.query('BEGIN');
  await dst.query(stale);
  // Neither changing nor enriching an address with invalid provenance is safe.
  assert.equal((await audit(src,dst)).archive_contact_addresses.reasons.source_hash,1);
  await dst.query("UPDATE public.archive_contact_addresses SET entrance='' WHERE source_order_id=1");
  await dst.query("UPDATE public.archive_orders SET posted=false,status='Отменён' WHERE id=1");
  assert.equal((await audit(src,dst)).conflicts,0);
  await dst.query('SAVEPOINT restore_order');
  await dst.query(`UPDATE public.archive_orders SET data=data||'{"note":"Другая улица"}'::jsonb WHERE id=1`);
  await assert.rejects(apply(src,dst),/CONFLICT/);
  await dst.query('ROLLBACK TO SAVEPOINT restore_order');
  await apply(src,dst);
  assert.equal((await dst.query('SELECT source_hash FROM public.archive_contact_addresses WHERE source_order_id=1')).rows[0].source_hash,'legacy');
  await dst.query('ROLLBACK');
  await src.query('ROLLBACK');
  await src.query("DELETE FROM public.archive_contact_addresses WHERE source_order_id=1");
  await src.query(addresses,[1]);
  await src.query("UPDATE public.archive_contact_addresses SET source_hash='legacy' WHERE source_order_id=3");
  await src.query(read);
  await dst.query('BEGIN');
  await assert.rejects(apply(src,dst),/CONFLICT/);
  await dst.query('ROLLBACK');
  await src.query('ROLLBACK');
  await src.query("DELETE FROM public.archive_contact_addresses WHERE source_order_id=3");
  await src.query(addresses,[3]);
  await src.query(`UPDATE users SET phone='79000000005', desk_guest=true, desk_contact_id=2, source='manager',
    password_hash='!' WHERE id=2`);
  await src.query(read);
  await dst.query('BEGIN');
  assert.deepEqual(await apply(src,dst),report);
  assert.deepEqual((await dst.query('SELECT phone,desk_guest,desk_contact_id FROM public.users WHERE id=2')).rows,
    [{phone:'79000000005',desk_guest:true,desk_contact_id:2}]);
  await dst.query('ROLLBACK');
  await src.query('ROLLBACK');
  const legacy=`ALTER TABLE public.iam_retired_phones RENAME TO retired_disabled;
    ALTER TABLE public.iam_identity_cases RENAME TO cases_disabled`;
  await src.query(legacy);
  await src.query(read);
  await dst.query('BEGIN');
  await assert.rejects(audit(src,dst),/INVALID/);
  await assert.rejects(apply(src,dst),/INVALID/);
  await dst.query(legacy);
  assert.deepEqual(await audit(src,dst),report);
  assert.deepEqual(await apply(src,dst),report);
  await dst.query('ROLLBACK');
  await src.query('ROLLBACK');
  await dst.query(legacy);
  await src.query(`INSERT INTO users(phone,name,password_hash,referral_code,desk_guest,source)
      VALUES ('79000000006','Иван','!','third',true,'manager');
    INSERT INTO orders(user_id,items,address,total,manager_note,status)
      VALUES (2,'[]','Новая, 2',100,'','new'),(3,'[]','Новая, 3',200,'','new')`);
  await dst.query(`INSERT INTO v2.client_accounts(id,phone,password_hash,name,city,kennel,kind)
      VALUES (2,'+79000000102','!','X','','','owner'),(3,'+79000000103','!','Y','','','breeder'),
             (10,'+79000000110','!','Z','','','owner');
    INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,phone,name,city,kennel,kind,breeds,pet,email)
      SELECT gen_random_uuid(),id,0,'signup/'||id||'/0',phone,name,'','',kind,'','','' FROM v2.client_accounts;
    INSERT INTO v2.desk_clients(id,phone,name,city,kennel,kind,manager,actor,creation_key)
      VALUES(2,'+79000000102','X','','','owner',7,7,gen_random_uuid())`);
  const opts={mapGuests:true};
  await src.query(read);
  await dst.query(read);
  assert.equal((await audit(src,dst)).users.conflicts,2);
  const guestReport=await audit(src,dst,opts);
  assert.equal(guestReport.conflicts,0,JSON.stringify(guestReport));
  assert.equal(guestReport.users.mapped,2);
  assert.equal(guestReport.users.accounts['v2.client_accounts.id'],2);
  assert.equal(guestReport.users.accounts['v2.client_applications.id'],2);
  assert.equal(guestReport.users.accounts['v2.desk_clients.id'],1);
  assert.equal((await guestIds(dst)).size,0);
  await dst.query('ROLLBACK');
  await dst.query('BEGIN');
  await assert.rejects(apply(src,dst),/CONFLICT/);
  await dst.query("UPDATE v2.client_accounts SET phone='+79000000005' WHERE id=2");
  await assert.rejects(apply(src,dst,opts),/CONFLICT/);
  await dst.query('ROLLBACK');
  await dst.query('BEGIN');
  assert.deepEqual(await apply(src,dst,opts),guestReport);
  assert.deepEqual([...await guestIds(dst)].sort(),[[2,11],[3,12]]);
  const second=await apply(src,dst,opts);
  assert.equal(second.users.mapped,2);
  assert.equal(second.users.added,0);
  assert.equal((await dst.query('SELECT count(*) AS n FROM v2.client_accounts')).rows[0].n,'3');
  await dst.query("UPDATE public.users SET is_admin=true WHERE id=11");
  await assert.rejects(guestIds(dst),/INVALID/);
  await dst.query('ROLLBACK');
  assert.equal((await guestIds(dst)).size,0);
  await src.query('ROLLBACK');
  await src.query(`INSERT INTO order_events(order_id,actor,status) VALUES (1,2,'new');
    UPDATE orders SET created_by=3 WHERE id=1;`);
  await src.query(read);
  await dst.query('BEGIN');
  const blocked=await audit(src,dst,opts);
  assert.equal(blocked.users.reasons['reference.order_events.actor'],1);
  assert.equal(blocked.users.reasons['reference.orders.created_by'],1);
  assert.equal(blocked.users.mapped,0);
  await assert.rejects(apply(src,dst,opts),/CONFLICT/);
  assert.equal((await guestIds(dst)).size,0);
  await dst.query('ROLLBACK');
  await src.query('ROLLBACK');
});
