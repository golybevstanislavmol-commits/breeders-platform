'use strict';
// Run from the project root. Only scripts/local-test creates the test server.
// Session data is sent to the isolated browser on stdin and never saved.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {join}=require('node:path');
const {startLocal}=require('../../../../../scripts/local-test');
const {build}=require('../../../../../test/v2SkuQualificationFixture');

test('CJM 39 · контроль перехода и предварительная сверка цен в Chromium',async t=>{
  const {db,base,adminPhone,password,close}=await startLocal({
    iam:true,onBlocked(){assert.fail('Unexpected network request');}
  });
  t.after(close);
  const {item,productRows,packet,settings}=build();
  await db.query(`WITH buyer AS (
    INSERT INTO users(phone,name,role,password_hash,referral_code)
    VALUES('+79000030701','Тест','breeder','!','cut-review') RETURNING id
  ) INSERT INTO orders(user_id,items,address,total,points_used,status)
    SELECT id,'[]','Тест',10.15,0,'new' FROM buyer`);
  await db.query('UPDATE v2_controls SET enabled=false,revision=revision+1');
  await db.query('UPDATE products SET active=false');
  for(const [sku,pack,ref,qty,variant] of productRows){
    await db.query(`INSERT INTO products(name,brand,sku,pack,price,onec_ref,onec_pack,onec_units,onec_variant)
      VALUES ('Консервы','Пример',$1,$2,777.11,$3,$4,$5,$6)`,[sku,pack,item,ref,qty,variant]);
  }
  const post=(path,data,cookie='')=>fetch(base+path,{
    method:'POST',headers:{origin:base,cookie},body:new URLSearchParams(data),redirect:'manual'
  });
  const login=await post('/login',{phone:adminPhone,password});
  await login.text();
  assert.equal(login.status,302);
  const session=login.headers.get('set-cookie').split(';')[0];
  const cfg=await post('/admin/sku/settings',settings,session);
  await cfg.text();
  assert.equal(cfg.status,303);
  const child=spawn('python3',['-B',join(__dirname,'mobile.py')],{stdio:['pipe','inherit','inherit']});
  const done=once(child,'exit');
  child.stdin.end(JSON.stringify({base,packet,session}));
  const [code]=await done;
  assert.equal(code,0);
  const state=(await db.query('SELECT price_version,stock_version FROM sku_config')).rows;
  assert.deepEqual(state,[{price_version:0,stock_version:0}]);
});
