'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {Client}=require('pg');
const {install,create}=require('../siteDatabase.cts');

test('Нет запуска редактора на старой базе или при неподтверждённом назначении',()=>{
  const db='postgres://test:test@postgres.railway.internal/railway';
  assert.throws(()=>create({SHADOW_SOURCE_URL:db},{}),/sites_destination/);
});

if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL)test('Сайты переносятся один раз с адресом, владельцем, статусом и обеими версиями фото',async t=>{
  const url=new URL(process.env.TEST_DATABASE_URL);
  assert.ok(url.hostname==='127.0.0.1'&&url.pathname==='/postgres'&&url.protocol==='postgres:'&&!url.search&&!url.hash);
  const local=new Client({connectionString:url.href});
  await local.connect();
  const names=[],clients=[];
  t.after(async()=>{
    for(const c of clients)await c.end();
    for(const name of names)await local.query('DROP DATABASE '+name);
    await local.end();
  });
  async function fixture(){
    const name='ll_sites_test_'+randomBytes(12).toString('hex');
    await local.query('CREATE DATABASE '+name);
    names.push(name);
    url.pathname='/'+name;
    const db=new Client({connectionString:url.href});
    await db.connect();
    clients.push(db);
    await db.query(`CREATE TABLE users(id integer PRIMARY KEY,phone text,name text,kennel text,city text,desk_guest boolean DEFAULT false,home_closed_at timestamptz);
      INSERT INTO users(id,phone) VALUES (10,'test'),(20,'test2')`);
    return db;
  }
  const src=await fixture(),dst=await fixture();
  for(const name of ['kennels','offspring-and-calendar','multiple-kennels'])
    await src.query(readFileSync(__dirname+'/../../src/db/'+name+'.sql','utf8'));
  await src.query(`INSERT INTO kennel_sites(id,user_id,title,slug,published,cover_key)
      VALUES(4,10,'Ирис','iris',true,'test-1234567'),(6,20,'Черновик','draft',false,NULL);
    INSERT INTO animals(user_id,kennel_id,name,is_public) VALUES(10,4,'Кот',false);
    INSERT INTO site_litters(user_id,kennel_id) VALUES(10,4);
    INSERT INTO inquiries(user_id,name,kennel_id) VALUES(10,'buyer',4);
    INSERT INTO offspring(user_id,kennel_id,litter_id,inquiry_id,note) VALUES(10,4,1,1,'private');
    INSERT INTO photos(user_id,kennel_id,key,album,data,thumb) VALUES
      (10,4,'test-1234567','_cover',decode('ff00aa','hex'),decode('f011ee','hex'))`);
  const read=async fn=>{
    await src.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try{return await fn(src)}finally{await src.query('ROLLBACK')}
  };
  await assert.rejects(install(dst,null),/sites_source_required/);
  await assert.rejects(install(dst,fn=>fn(src)),/source_mode/);
  await dst.query("UPDATE users SET phone='changed' WHERE id=10");
  await assert.rejects(install(dst,read),/sites_owner_changed/);
  await dst.query("UPDATE users SET phone='test' WHERE id=10");
  assert.deepEqual((await dst.query("SELECT to_regclass('ll_sites.kennel_sites') AS t")).rows,[{t:null}]);
  const counts=await install(dst,read);
  assert.deepEqual(counts,{kennel_sites:2,animals:1,site_litters:1,offspring:1,photos:1,published:1});
  assert.deepEqual((await dst.query('SELECT slug,user_id,published FROM ll_sites.kennel_sites ORDER BY id')).rows,
    [{slug:'iris',user_id:10,published:true},{slug:'draft',user_id:20,published:false}]);
  assert.equal((await dst.query('SELECT is_public FROM ll_sites.animals')).rows[0].is_public,false);
  assert.equal((await dst.query('SELECT * FROM ll_sites.inquiries')).rows.length,0);
  assert.deepEqual((await dst.query('SELECT note,inquiry_id FROM ll_sites.offspring')).rows,[{note:null,inquiry_id:null}]);
  assert.deepEqual((await dst.query('SELECT data,thumb FROM ll_sites.photos')).rows,
    [{data:Buffer.from('ff00aa','hex'),thumb:Buffer.from('f011ee','hex')}]);
  assert.equal((await dst.query("INSERT INTO ll_sites.kennel_sites(user_id,title,slug) VALUES(20,'Ещё','another') RETURNING id")).rows[0].id,7);
  await dst.query("UPDATE ll_sites.kennel_sites SET title='Изменено' WHERE id=4");
  assert.deepEqual(await install(dst,()=>assert.fail('Обращение к прежнему источнику')),counts);
  assert.equal((await dst.query('SELECT title FROM ll_sites.kennel_sites WHERE id=4')).rows[0].title,'Изменено');
  assert.equal((await src.query('SELECT title FROM kennel_sites WHERE id=4')).rows[0].title,'Ирис');
});
