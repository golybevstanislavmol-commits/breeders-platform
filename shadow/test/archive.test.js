'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {archive,names}=require('../replay/archive.cts');
function schema(){
  const fields={
    archive_orders:'id ref ordered posted status total num phones group_id data imported_at',
    archive_groups:'id phones roles reviewed_at',
    archive_contacts:'phone disposition suspect',
    ut_orders:'job',
    ut_payment_snapshots:'ref state source_version stale reason total paid due',
    order_payment_links:'ut_ref',
    order_payment_pages:'ut_ref'
  };
  return new Map(Object.entries(fields).map(([name,cols])=>[name,new Set(cols.split(' '))]));
}
test('Нет отдельного архива или привязок сайта — источник не читается, покрытие не заявлено',async()=>{
  assert.deepEqual([...names].sort(),[...schema().keys()].sort());
  for(const table of ['archive_orders','ut_orders']){
    const s=schema();s.delete(table);
    const result=await archive({query:assert.fail},s);
    assert.equal(result.available,false);assert.equal(result.scanned,0);
    assert.deepEqual(result.sample,[]);
  }
});
test('Сводка отделяет разобранные роли от косвенных совпадений и ограничивает выборку',async()=>{
  let calls=0;
  const db={async query(sql,args){
    assert.match(sql,/^SELECT /);assert.doesNotMatch(sql,/\b(?:INSERT|DELETE|UPDATE|GRANT|ALTER|DROP|COPY|CALL|LOCK)\b/i);
    if(++calls===1){
      assert.match(sql,/public\.ut_orders/);assert.match(sql,/public\.order_payment_pages/);
      assert.match(sql,/public\.order_payment_links/);assert.match(sql,/p\.source_version=/);
      assert.match(sql,/g\.reviewed_at IS NOT NULL/);
      assert.match(sql,/AND NOT c\.suspect/);
      return {rows:[{tag:'scanned',n:15},{tag:'posted',n:14},{tag:'settlements',n:8},
        {tag:'PAY-04',n:6,ids:[5,7,8,10],nums:['00УТ-022','private','УТ-45','УТ-66']},
        {tag:'roles',n:1,ids:[5],nums:['00УТ-022']},
        {tag:'MSG-04',n:1,ids:[7],nums:['private']}]};
    }
    assert.match(sql,/ANY\(\$1::int\[\]\)/);
    assert.deepEqual(args,[[5,7,8]]);
    return {rows:[{id:5,total:'10100',qty:2,price:'5550',amount:'10100',paid:'5000',due:'5100',extra:'private'},
      {id:7,total:'123',qty:0,paid:'144',due:'0'},{id:8,total:'133',paid:'155',due:'-22'}]};
  }};
  const r=await archive(db,schema());
  assert.equal(calls,2);
  assert.equal(r.scanned,15);assert.equal(r.settlements,8);
  assert.deepEqual(r.matched,{'MSG-04':1});
  assert.deepEqual(r.examples['MSG-04'],[5]);assert.deepEqual(r.hints['MSG-04'].ids,[7]);
  assert.equal(r.hints['PAY-04'].count,6);assert.equal(r.hints['PAY-04'].ids.length,3);
  assert.deepEqual(r.sample[0],{id:5,number:'00УТ-022',flags:['MSG-04','PAY-04'],
    totalCents:10100,qty:2,priceCents:5550,amountCents:10100,paidCents:5000,dueCents:5100});
  assert.equal(r.sample[1].number,null);assert.equal(r.sample[1].paidCents,null);
  assert.equal(r.sample[2].dueCents,-22);
  assert.doesNotMatch(JSON.stringify(r),/private/);
});
test('Старый архив без ролей и расчётов не подставляет получателя или платёж',async()=>{
  const s=schema();s.delete('archive_groups');s.delete('ut_payment_snapshots');
  const result=await archive({query:async sql=>{
    assert.doesNotMatch(sql,/public\.(archive_groups|ut_payment_snapshots)/);
    return {rows:[]};
  }},s);
  assert.equal(result.available,true);assert.equal(result.posted,0);
  assert.equal(result.settlements,0);assert.equal(result.matched['MSG-04'],0);
  assert.equal(Object.keys(result.hints).length,11);
});
test('Неполная выборка или чужой id архивного заказа отвергаются',async()=>{
  for(const rows of [[],[{id:7}]]){
    const db={async query(sql,args){
      return {rows:args?rows:[{tag:'scanned',n:1},{tag:'posted',n:1},{tag:'ordinary',n:1,ids:[9]}]};
    }};
    await assert.rejects(archive(db,schema()),/archive_(unexpected|incomplete)/);
  }
});

// The fixture shadows all public relations with read-only CTEs in a local
// test connection. Not even a temporary table or a schema change is needed.
if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL){
  test('Архив 1С · старый заказ, действующая ревизия, чужая связь, снятие с проведения и исключение',async t=>{
    const {Client}=require('pg'),u=new URL(process.env.TEST_DATABASE_URL);
    assert.ok(u.protocol==='postgres:'&&u.hostname==='127.0.0.1'&&u.pathname==='/postgres'&&!u.search&&!u.hash);
    const client=new Client({host:u.hostname,port:+u.port,user:decodeURIComponent(u.username),
      password:decodeURIComponent(u.password),database:'postgres',ssl:false});
    await client.connect();t.after(()=>client.end());
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const fixture=`WITH archive_orders AS (
      SELECT i AS id,md5(i::text)::uuid AS ref,'УТ-'||i AS num,now() AS ordered,now() AS imported_at,
        i<>4 AS posted,'Закрыт'::text AS status,123.00::numeric AS total,
        CASE WHEN i=2 THEN ARRAY['X','Z'] ELSE ARRAY['X','Y'] END AS phones,
        CASE WHEN i IN (1,2) THEN i*10 END AS group_id,
        CASE WHEN i=3 THEN '{"redacted":true}'::jsonb
         ELSE '{"lines":[{"price":61.50,"amount":123,"pack":2,"cancelled":false}]}'::jsonb ||
           jsonb_build_object('note',CASE WHEN i=1 THEN 'Акт возврата. Спор'
                                    WHEN i=2 THEN 'КОНТАКТ возврат транспорт' END) END AS data
        FROM generate_series(1,8) AS i
      ),archive_groups AS (
        SELECT 10 AS id,ARRAY['X','Y'] AS phones,'{"X":"primary","Y":"delivery"}'::jsonb AS roles,now() AS reviewed_at
        UNION ALL SELECT 20,ARRAY['X','Z'],'{"X":"primary","Z":"delivery"}'::jsonb,now()
      ),archive_contacts AS (
        SELECT k AS phone, 'customer' AS disposition, k='Z' AS suspect FROM unnest(ARRAY['X','Y','Z']) AS k
      ),ut_orders AS (SELECT jsonb_build_object('ref',upper(md5('5')::uuid::text)) AS job),
        order_payment_links AS (SELECT md5('6')::uuid AS ut_ref),
        order_payment_pages AS (SELECT md5('7')::uuid AS ut_ref),
        ut_payment_snapshots AS (
          SELECT ref,concat_ws(':','a',extract(epoch FROM imported_at),status,total) AS source_version,
            id=8 AS stale,NULL::text AS reason,12300 AS total,
            CASE WHEN id=1 THEN 'extra' ELSE 'partial' END AS state,
            CASE WHEN id=1 THEN 12500 ELSE 11900 END AS paid,
            CASE WHEN id=1 THEN -200 ELSE 400 END AS due FROM archive_orders
        ) `;
    const db={query:(sql,args)=>client.query(fixture+sql.replaceAll('public.',''),args)};
    const r=await archive(db,schema());
    assert.equal(r.scanned,4);assert.equal(r.posted,3);assert.equal(r.settlements,2);
    assert.equal(r.hints['SKU-01'].count,3);assert.deepEqual(r.examples['MSG-04'],[1]);
    assert.deepEqual(r.hints['PAY-04'].ids,[2]);assert.deepEqual(r.hints['PAY-06'].ids,[1]);
    assert.deepEqual(r.hints['RET-05'].ids,[1]);assert.deepEqual(r.hints['RET-08'].ids,[1]);
    assert.equal(r.hints['MSG-04'].count,2);
    assert.deepEqual(r.sample.map(s=>s.id),[8,2,1]);
    assert.equal(r.sample[0].dueCents,null);assert.equal(r.sample[1].priceCents,6150);
    assert.equal(r.sample[2].dueCents,-200);
    await client.query('ROLLBACK');
  });
}
