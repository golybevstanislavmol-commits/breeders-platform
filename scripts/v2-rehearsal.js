'use strict';
// Manual CUT-04 on a disposable local database. Pass a trusted offline export
// of the previous preview revision as argv[2]. No Railway or service keys.
const assert=require('node:assert/strict');
const {Client}=require('pg');
const {randomBytes}=require('node:crypto');
const {once}=require('node:events');
const {spawn}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const previous=path.resolve(process.argv[2]);
const port=Number(process.env.TEST_PORT);
const url=new URL(process.env.TEST_DATABASE_URL);
assert.equal(process.env.NODE_ENV,'test');
assert.ok(previous!==root&&Number.isSafeInteger(port)&&port>1024&&port<65536);
assert.ok(url.protocol==='postgres:'&&url.hostname==='127.0.0.1'&&url.pathname==='/postgres'&&!url.search&&!url.hash);
const database='ligalap_test_'+randomBytes(8).toString('hex');
const secret=()=>randomBytes(24).toString('hex');
const base='http://127.0.0.1:'+port;
const admin=new Client({connectionString:url.href});
url.pathname='/'+database;
const db=new Client({connectionString:url.href,types:require('../src/money').types});
const env={NODE_ENV:'test',LL_IAM:'1',PORT:String(port),DATABASE_URL:url.href,
  NODE_PATH:path.join(root,'node_modules'),SESSION_SECRET:secret(),ADMIN_PHONE:'70000000000',
  ADMIN_PASSWORD:secret(),PUBLIC_URL:base};
const first=async sql=>(await db.query(sql)).rows[0];
async function boot(cwd,act){
  const child=spawn(process.execPath,['--require',path.join(root,'test/v2Child.js'),'src/server.js'],
    {cwd,env,stdio:['ignore','pipe','inherit','ipc']});
  let ready=false,blocked=0;
  child.on('message',m=>{if(m==='blocked-egress')blocked++;});
  child.stdout.on('data',x=>{if(String(x).includes('Listening on '+port))ready=true;});
  try{
    for(let n=0;n<300&&!ready&&child.exitCode==null;n++)await delay(100);
    assert.ok(ready&&(await fetch(base+'/health',{redirect:'error'})).ok);
    await act();
  }finally{
    if(child.exitCode===null&&child.signalCode===null){
      const exit=once(child,'exit');
      child.kill();
      await exit;
    }
  }
  assert.equal(blocked,0);
}
async function run(){
  const {tick,advance}=require('../src/services/v2/sandbox');
  const {manifest,compare}=require('../src/services/v2/cutAudit');
  const snapshot=async()=>{
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try{return await manifest(db);}
    finally{await db.query('ROLLBACK');}
  };
  const verify=async before=>{
    const diff=await compare(before,await snapshot());
    assert.deepEqual(diff.rows.filter(r=>!r.matches),[]);
  };
  await admin.connect();
  try{
    await admin.query('CREATE DATABASE '+database);
    try{
      await db.connect();
      await boot(root,async()=>{
        await db.query(`WITH created AS (
          INSERT INTO orders(user_id,items,details,total,points_used,address,status,edit_revision)
          SELECT id,'[{"id":1,"sku":"CUT","qty":2,"cash":20000}]',
          '{"version":2,"kind":"owner","feeCents":0,"method":"pickup","payment":"online","warehouse":"TEST"}',
          200,0,'Тест','confirmed',1 FROM users WHERE is_admin LIMIT 1 RETURNING *)
          INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot)
          SELECT id,1,user_id,'Тест',true,to_jsonb(created) FROM created`);
        assert.equal((await first('SELECT state FROM ut_queue')).state,'queued');
        // The worker disconnects before committing the hand-off.
        const worker=new Client({connectionString:url.href,types:require('../src/money').types});
        await worker.connect();
        try{
          await worker.query('BEGIN');
          await tick(worker);
          assert.equal((await worker.query('SELECT state FROM ut_queue')).rows[0].state,'accepted');
        }finally{await worker.end();}
        await db.query('UPDATE v2_controls SET enabled=false');
      });
      async function paused(){
        assert.equal((await first('SELECT count(*)::int n FROM v2_controls WHERE NOT enabled')).n,3);
        assert.equal((await first('SELECT state FROM ut_queue')).state,'queued');
        assert.equal(await first('SELECT FROM ut_sandbox'),undefined);
        assert.equal(await first('SELECT FROM pay_attempts'),undefined);
      }
      // Keep evidence outside the upgraded database. It must survive a rollback.
      const frozen=await snapshot();
      await boot(previous,async()=>{await paused();await verify(frozen);});
      const cycle=async()=>{
        await db.query('BEGIN');
        try{await tick(db);await db.query('COMMIT');}
        catch(err){await db.query('ROLLBACK');throw err;}
      };
      await boot(root,async()=>{
        await cycle();
        await paused();
        await verify(frozen);
        await db.query('UPDATE v2_controls SET enabled=true');
        await cycle();
        const {order_id:id}=await first('SELECT order_id FROM ut_queue');
        await db.query('BEGIN');
        try{
          assert.ok((await advance(db,id,'ready',1)).ok);
          await db.query('COMMIT');
        }catch(err){await db.query('ROLLBACK');throw err;}
        await cycle();
      });
      const keys=()=>first(`SELECT (SELECT array_agg(ref) FROM ut_state) docs,
        (SELECT array_agg(event_key) FROM v2_events WHERE kind='accepted') events,
        (SELECT array_agg(bank_id) FROM pay_sandbox) attempts`);
      const original=await keys();
      for(const ids of Object.values(original))assert.equal(ids.length,1);
      const resumed=await snapshot();
      await boot(root,async()=>{await cycle();assert.deepEqual(await keys(),original);await verify(resumed);});
      console.log('Matched '+Object.keys(frozen.data).length+' sets across rollback, frozen startup and restart.');
      console.log('CUT-04 OK. Interrupted transaction, previous build, resume, restart. One document, event and bank key.');
    }finally{
      await db.end();
      await admin.query('DROP DATABASE '+database);
    }
  }finally{await admin.end();}
}
run().catch(err=>{console.error(err);process.exitCode=1;});
