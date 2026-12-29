'use strict';
// This is the entire "worker" for the isolated recovery exercise. It has
// no credentials, network client, production SQLite handle or customer fields.
const {DatabaseSync}=require('node:sqlite');
const {isMainThread,workerData,Worker,parentPort}=require('node:worker_threads');
const assert=require('node:assert/strict');
const {randomBytes,createHmac}=require('node:crypto');
const {mkdtempSync,rmSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {cut}=require('./rules');
if(!isMainThread&&workerData?.exercise){
  const db=new DatabaseSync(workerData.file);
  db.exec('BEGIN IMMEDIATE; INSERT INTO receipts SELECT k,v FROM pending WHERE k NOT IN (SELECT k FROM receipts)');
  parentPort.postMessage(db.prepare('SELECT count(*) n FROM receipts').get().n);
  // Exit only the disposable worker, intentionally without COMMIT.
  process.exit(73);
}

function ledger(){
  const key=randomBytes(32),entries=[];
  const mac=x=>createHmac('sha256',key).update(JSON.stringify(x)).digest('hex');
  const add=(type,id,value)=>entries.push([mac([type,id]),mac(value)]);
  function capture(r){
    add('order',r.id,[r.order,r.related.ut,r.ut,r.related.ut_payment,r.related.payment,r.related.page]);
    for(const e of r.events)add('event',[r.id,e.id],e);
    for(const p of r.related.payments||[])add('payment',[r.id,p.bank_number??p.id],p);
    for(const p of r.related.points||[])add('points',[r.id,p.id],p);
  }
  return {capture,entries};
}
function interrupt(file){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(__filename,{workerData:{file,exercise:true},env:{},stdout:true,stderr:true});
    let processed;
    worker.once('message',n=>{processed=n});
    worker.once('error',reject);
    worker.once('exit',code=>code===73&&processed?resolve(processed):reject(Error('INTERRUPTION')));
  });
}
async function rehearse(entries){
  if(!entries.length)throw Error('EMPTY');
  const folder=mkdtempSync(join(tmpdir(),'ll-cjm-'));
  const file=join(folder,'checkpoint.sqlite');
  let db;
  const read=table=>db.prepare('SELECT k,v FROM '+table).all().map(r=>[r.k,r.v]);
  const compare=(a,b)=>cut.migrate({},{loaded:a,replayed:b});
  try{
    // Every on-disk key and value is a per-run HMAC. No identifiers or amounts.
    db=new DatabaseSync(file);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE pending(k TEXT PRIMARY KEY,v TEXT); CREATE TABLE receipts(k TEXT PRIMARY KEY,v TEXT); BEGIN');
    const insert=db.prepare('INSERT INTO pending VALUES (?,?)');
    for(const pair of entries)insert.run(...pair);
    db.exec('COMMIT');
    const count=Math.floor(entries.length/2);
    db.prepare('INSERT INTO receipts SELECT k,v FROM pending ORDER BY rowid LIMIT ?').run(count);
    assert.ok((await compare(entries,read('pending'))).matches);
    db.close();db=null;
    assert.equal(await interrupt(file),entries.length);
    db=new DatabaseSync(file);
    const prior=read('receipts');
    assert.equal(prior.length,count);
    assert.ok((await compare(entries.slice(0,count),prior)).matches);
    assert.ok((await compare(entries,read('pending'))).matches);
    const resume=db.prepare('INSERT OR IGNORE INTO receipts SELECT k,v FROM pending');
    assert.equal(resume.run().changes,entries.length-count);
    assert.equal(resume.run().changes,0);
    const after=read('receipts');
    assert.ok((await compare(entries,after)).matches);
    assert.equal((await compare(entries,[...after,after[0]])).duplicates,1);
    assert.equal((await compare(entries,after.slice(1))).missing,1);
    assert.equal((await compare(entries,[[after[0][0],'changed'],...after.slice(1)])).changed,1);
    assert.equal((await cut.rollback({}, {queue:entries.length,mode:'paused'})).dispatched,0);
    return {keys:entries.length,recovered:true,duplicates:0};
  }finally{
    db?.close();
    rmSync(folder,{recursive:true,force:true});
  }
}
module.exports={ledger,rehearse};
