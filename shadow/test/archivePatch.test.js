'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Client}=require('pg');
const {stamp,save,append}=require('../archiveSnapshot.cts');

if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL)test('Архив дополняется только целой проверенной пачкой',async t=>{
  const url=new URL(process.env.TEST_DATABASE_URL);
  assert.ok(url.protocol==='postgres:'&&url.hostname==='127.0.0.1'&&url.pathname==='/postgres'&&!url.search&&!url.hash);
  const setup=new Client({connectionString:url.href});
  await setup.connect();
  const name='ll_archive_patch_'+randomUUID().replaceAll('-','');
  await setup.query('CREATE DATABASE '+name);
  url.pathname='/'+name;
  const db=new Client({connectionString:url.href});
  t.after(async()=>{await db.end();await setup.query('DROP DATABASE '+name);await setup.end()});
  await db.connect();
  await db.query(`CREATE SCHEMA v2;
    CREATE TABLE public.archive_orders(id int,ref uuid,ordered timestamp,num text,total numeric,phones text[],group_id int,data jsonb);
    INSERT INTO public.archive_orders
      SELECT i,gen_random_uuid(),now(),'N'||i,100,CASE i
        WHEN 4 THEN ARRAY['+79000000001','+79000000002']
        WHEN 5 THEN ARRAY[]::text[]
        ELSE ARRAY['+79000000001'] END,
        CASE WHEN i=6 THEN 1 END,
        CASE WHEN i=7 THEN '{"service":["+79000000001"]}' ELSE '{"service":[]}' END::jsonb
      FROM generate_series(1,12) i`);
  const {rows}=await db.query('SELECT id,ref,'+stamp+' AS signature FROM public.archive_orders a ORDER BY id');
  await save(db,rows.map(({id,ref,signature})=>({
    ref,signature,method:id===8?'Самовывоз':'',form:'other',required:null,carrier:'',ship:'2026-06-05',
    city:'',street:'',shipDate:'2026-06-05',details:{date:'2026-06-07',...(id===9&&{method:'pickup'})}
  })));
  const patch=(i,fields={})=>({ref:rows[i-1].ref,signature:rows[i-1].signature,city:'',street:'',receive:null,payment:null,...fields});
  const address={city:'Москва',street:'ул. Тестовая, 7'};
  const read=async()=>(await db.query('SELECT * FROM v2.archive_order_facts ORDER BY ref')).rows;
  const original=await read();
  const changes=[patch(1,address),patch(2,{receive:'pickup',payment:'QR'}),patch(3,{receive:'courier'})];
  assert.equal(await append(db,changes),3);
  assert.equal(await append(db,[patch(1,{receive:'courier',payment:'По ссылке'}),patch(3,address)]),2);
  const expected=original.map(row=>{
    if(row.ref===patch(1).ref)return {...row,...address,receive:'courier',payment:'По ссылке'};
    if(row.ref===patch(2).ref)return {...row,receive:'pickup',payment:'QR'};
    if(row.ref===patch(3).ref)return {...row,...address,receive:'courier'};
    return row;
  });
  assert.deepEqual(await read(),expected);

  await db.query(`UPDATE public.archive_orders SET phones=ARRAY['+79000000002'] WHERE id=10;
    UPDATE public.archive_orders SET data=data||'{"redacted":true}'::jsonb WHERE id=11;
    INSERT INTO public.archive_orders SELECT * FROM public.archive_orders WHERE id=12`);
  const valid=patch(4,{payment:'Картой'});
  await assert.rejects(append(db,[]));
  for(const bad of [
    patch(5),patch(5,{payment:' '}),patch(5,{receive:'invalid'}),
    valid,{...valid,ref:valid.ref.toUpperCase()},patch(1,address),patch(1,{payment:'QR'}),
    patch(1,{receive:'courier'}),patch(2,{receive:'courier'}),patch(2,address),
    ...[4,5,6,7,8,9,10].map(i=>patch(i,address)),patch(11,{payment:'QR'}),patch(12,{payment:'QR'}),
    patch(10,{payment:'QR'}),patch(5,{payment:'QR',signature:'0'.repeat(64)}),
    patch(5,{payment:'QR',ref:randomUUID()})
  ]){
    await assert.rejects(append(db,[valid,bad]));
    assert.deepEqual(await read(),expected);
  }
  await db.query(`UPDATE v2.archive_order_facts SET signature=repeat('0',64) WHERE ref=$1`,[patch(5).ref]);
  await assert.rejects(append(db,[patch(5,{payment:'QR'})]));
  await db.query(`UPDATE v2.archive_order_facts SET receive=NULL WHERE ref=$1`,[patch(3).ref]);
  await assert.rejects(append(db,[patch(3,{receive:'pickup'})]));
  await db.query(`UPDATE v2.archive_order_facts SET city='',street='' WHERE ref=$1`,[patch(3).ref]);
  await assert.rejects(append(db,[patch(3,{...address,receive:'pickup'})]));
  await assert.rejects(append(db,[patch(3,{city:'Москва'})]));
  await assert.rejects(append(db,[patch(3,{...address,street:'ул. Тестовая, 7, +79000000001'})]));
  // A non-address fact has no single-phone requirement.
  assert.equal(await append(db,[valid]),1);
});
