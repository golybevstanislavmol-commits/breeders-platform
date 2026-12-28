'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {Client}=require('pg');
const {startLocal}=require('../scripts/local-test');
const points=require('../src/services/v2/retPoints');

test('RET-03 · ожидающая проверка видит закрытие пункта в параллельной транзакции',async t=>{
  const {db,close}=await startLocal({iam:true,onBlocked(){assert.fail('network');}});
  t.after(close);
  const url=new URL(process.env.TEST_DATABASE_URL);
  url.pathname='/'+db.database;
  const reader=new Client({connectionString:url.href});
  await reader.connect();
  try{
    const {rows:[user]}=await db.query('SELECT id,is_admin FROM users WHERE is_admin LIMIT 1');
    const location=(await points.list(db)).find(p=>p.point==='TEST-MSK');
    const form={point:location.point,generation:String(location.generation),pointVersion:'0',enabled:'1',returnHours:'10–18'};
    await points.save(db,user,form);
    const old=(await points.list(db)).find(p=>p.point===location.point);
    const version=String(old.version);
    await db.query('BEGIN');
    await points.save(db,user,{...form,enabled:'0',pointVersion:version});
    await reader.query('BEGIN');
    const reading=points.select(reader,version).then(r=>r,e=>({status:e.iamStatus}));
    let blocked=false;
    for(let i=0;i<150&&!blocked;i++){
      const r=await db.query('SELECT pg_backend_pid()=ANY(pg_blocking_pids($1)) AS blocked',[reader.processID]);
      blocked=r.rows[0].blocked;
      if(!blocked)await delay(10);
    }
    await db.query('COMMIT');
    assert.equal(blocked,true);
    assert.deepEqual(await reading,{status:409});
  }finally{
    await db.query('ROLLBACK');
    await reader.end();
  }
});
