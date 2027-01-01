'use strict';
const {DatabaseSync}=require('node:sqlite');
const crypto=require('node:crypto');
const {amounts}=require('./amount.mts');
const {normalize:phone}=require('./phoneRules.mts');

// Only order IDs and the technical indexes are kept in clear text. Each payload
// has its own nonce, and is authenticated against its purpose, order and revision.
function cipher(secret) {
  const key=Buffer.from(secret,'base64url');
  if(key.length!==32||key.toString('base64url')!==secret)throw Error('SHADOW_KEY');
  function seal(label,value){
    const iv=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,iv);
    c.setAAD(Buffer.from(label));
    const body=Buffer.concat([c.update(JSON.stringify(value),'utf8'),c.final()]);
    return Buffer.concat([iv,c.getAuthTag(),body]);
  }
  function open(label,raw){
    const b=Buffer.from(raw),d=crypto.createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
    d.setAAD(Buffer.from(label));
    d.setAuthTag(b.subarray(12,28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString());
  }
  const idKey=crypto.createHmac('sha256',key).update('ll-shadow/index/v1').digest();
  const hash=data=>crypto.createHmac('sha256',idKey).update(JSON.stringify(data)).digest('hex');
  return {seal,open,hash};
}
const refOf=r=>String(r.related?.ut?.ref||'').toLowerCase();
function mismatch(row,ut){
  if(!ut)return false;
  const total=amounts(row.order)?.total;
  return !!(ut.deleted||!ut.posted||!Number.isSafeInteger(total)||total!==ut.totalCents);
}
function cleanText(x){return String(x??'').trim().toLocaleLowerCase('ru-RU').replaceAll('ё','е')}

function openStore(file,secret,{onProjection}={}){
  const {seal,open,hash}=cipher(secret);
  const db=new DatabaseSync(file,{enableDoubleQuotedStringLiterals:false});
  const sql=s=>db.prepare(s);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA busy_timeout=3000;
    PRAGMA trusted_schema=OFF;
    CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS current(
      id INTEGER PRIMARY KEY, version INTEGER NOT NULL, changed TEXT NOT NULL, digest TEXT NOT NULL,
      data BLOB NOT NULL, gone INTEGER NOT NULL, differs INTEGER NOT NULL, linked INTEGER NOT NULL,
      due INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, draft BLOB);
    CREATE INDEX IF NOT EXISTS schedule ON current(linked,gone,due);
    CREATE INDEX IF NOT EXISTS recent ON current(changed DESC,id DESC);
    CREATE TABLE IF NOT EXISTS versions(
      id INTEGER NOT NULL, version INTEGER NOT NULL, changed TEXT NOT NULL, data BLOB NOT NULL,
      gone INTEGER NOT NULL, differs INTEGER NOT NULL, PRIMARY KEY(id,version));
    CREATE TABLE IF NOT EXISTS desk_trials(
      id TEXT PRIMARY KEY, created INTEGER NOT NULL, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS desk_changes(
      id INTEGER PRIMARY KEY, data BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS shadow_profiles(
      name TEXT PRIMARY KEY, data BLOB NOT NULL);
    CREATE TEMP TABLE incoming(id INTEGER PRIMARY KEY,digest TEXT NOT NULL, data BLOB);
  `);
  const get=k=>sql('SELECT v FROM meta WHERE k=?').get(k)?.v;
  const set=(k,v)=>sql('INSERT OR REPLACE INTO meta VALUES (?,?)').run(k,v);
  const check=hash('ll-shadow/v1');
  if(get('check')&&get('check')!==check){db.close();throw Error('KEY_MISMATCH')}
  if(!get('check'))set('check',check);
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const value=fn();db.exec('COMMIT');return value}
    catch(error){db.exec('ROLLBACK');throw error}
  }
  function bind(key,id){
    if(!id||get(key)&&get(key)!==id)throw Error('SOURCE_MISMATCH');
    if(!get(key))set(key,id);
  }
  const byId=sql('SELECT * FROM current WHERE id=?');
  const save=sql(`INSERT OR REPLACE INTO current
    (id,version,changed,digest,data,gone,differs,linked,due,failed)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const archive=sql(`INSERT INTO versions SELECT id,version,changed,data,gone,differs FROM current WHERE id=?`);
  const revisionLabel=r=>'order/'+r.id+'/'+r.version;
  function decode(r){
    if(!r)return null;
    return {...open(revisionLabel(r),r.data),id:String(r.id),revision:r.version,changedAt:r.changed,
      pending:!!r.linked&&r.due===0,different:!!r.differs,failed:!!r.failed,removed:!!r.gone,draft:r.draft?open('draft/'+revisionLabel(r),r.draft):null};
  }
  // A new source row, tombstone or reconciliation invalidates any in-memory
  // customer index. No customer identity is indexed on disk.
  let orderRevision=0;
  function replace(r,record,digest,ut,removed,at,due,failed=0){
    const id=String(record.id),version=(r?.version||0)+1;
    if(r)archive.run(id);
    const data=seal(revisionLabel({id,version}),{...record,ut});
    const linked=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(refOf(record));
    save.run(id,version,at,digest,data,+removed,+mismatch(record,ut),+linked,due,failed);
    orderRevision++;
  }
  const existing=sql('SELECT digest,gone FROM current WHERE id=?');
  const stage=sql('INSERT INTO incoming VALUES(?,?,?)');
  function page(rows){
    transaction(()=>{
      for(const record of rows){
        const {id}=record;
        if(!/^[1-9]\d{0,14}$/.test(id)||String(record.order?.id)!==id||!Array.isArray(record.events))throw Error('INVALID_ORDER');
        const old=existing.get(id),d=hash(record);
        stage.run(id,d,old?.digest===d&&!old.gone?null:seal('incoming/'+id,record));
      }
    });
  }
  // No partial snapshot is visible. Missing rows become explicit tombstones
  // only after a complete, committed read-only scan with a matching count.
  function publish(report,at){
    transaction(()=>{
      if(report.readOnly!==true||report.count!==sql('SELECT COUNT(*) n FROM incoming').get().n)throw Error('INCOMPLETE');
      bind('source',report.source);
      const changed=sql('SELECT * FROM incoming WHERE data IS NOT NULL');
      for(const item of changed.iterate()){
        const r=byId.get(item.id),prev=decode(r),record=open('incoming/'+item.id,item.data);
        const ut=prev&&refOf(prev)===refOf(record)?prev.ut:null;
        replace(r,record,item.digest,ut,false,at,0);
      }
      const missing=sql('SELECT id FROM current WHERE gone=0 AND id NOT IN (SELECT id FROM incoming)').all();
      for(const {id} of missing){
        const r=byId.get(id),{ut,...record}=open(revisionLabel(r),r.data);
        replace(r,record,r.digest,ut,true,at,0);
      }
      set('syncedAt',at);
      db.exec('DELETE FROM incoming');
    });
  }
  function next(now){
    const r=sql('SELECT * FROM current WHERE linked=1 AND gone=0 AND due<=? ORDER BY due,id DESC LIMIT 1').get(now);
    if(!r)return null;
    return {id:String(r.id),ref:refOf(decode(r)),revision:r.version};
  }
  function reconcile(job,ut,now){
    transaction(()=>{
      const r=byId.get(job.id);
      if(!r||r.gone||r.version!==job.revision)return;
      const {ut:prior,...record}=open(revisionLabel(r),r.data);
      if(refOf(record)!==job.ref)return;
      if(!ut||String(ut.ref).toLowerCase()!==job.ref){
        sql('UPDATE current SET failed=1,due=? WHERE id=?').run(now+900000,job.id);
        return;
      }
      const delay=['delivered','cancelled'].includes(record.order.status)?21600000:600000;
      if(hash(prior)===hash(ut))sql('UPDATE current SET failed=0,due=? WHERE id=?').run(now+delay,job.id);
      else replace(r,record,r.digest,ut,false,new Date(now).toISOString(),now+delay);
      set('utAt',new Date(now).toISOString());
    });
  }
  const getRow=id=>decode(byId.get(id));
  function* currentOrders(withState=false){
    for(const row of sql('SELECT id,version,data,linked,due,differs,failed,changed,gone FROM current WHERE gone=0 ORDER BY id DESC').iterate()){
      yield withState?decode(row):open(revisionLabel(row),row.data);
    }
  }
  // A new comparison formula should not create a fake order change, invalidate
  // local experiments, or leave the previous aggregate on disk.
  if(get('amountFormula')!=='2')transaction(()=>{
    const update=sql('UPDATE current SET differs=? WHERE id=?');
    for(const {id} of sql('SELECT id FROM current WHERE linked=1').all()){
      const row=getRow(id);
      update.run(+mismatch(row,row.ut),id);
    }
    set('amountFormula','2');
  });
  // Pin IDs/revisions, not whole customer records. Subsequent 1C polls may
  // archive a row while the read-only replay yields to other requests.
  function pin({includeRemoved=false}={}){
    const ids=sql('SELECT id,version,failed,due,linked FROM current WHERE gone=0 OR ?=1 ORDER BY id').all(+includeRemoved);
    const archived=sql('SELECT * FROM versions WHERE id=? AND version=?');
    const earlier=sql('SELECT * FROM versions WHERE id=? AND version<? ORDER BY version DESC');
    return function*(){
      for(const {id,version,failed,due,linked} of ids){
        const live=byId.get(id);
        const row=decode(live.version===version?live:archived.get(id,version));
        if(!row||row.removed&&!includeRemoved)throw Error('SNAPSHOT');
        row.failed=!!failed;delete row.draft;
        // The website can publish a new revision before the 1C reader polls it.
        // An older document is still useful in history but cannot prove a match.
        if(linked&&due===0)row.ut=null;
        yield {row,history:earlier.all(id,version).map(decode)};
      }
    };
  }
  function draft(id,revision,value){
    const r=byId.get(id);
    if(!r||r.gone||r.version!==revision)return false;
    const payload=value?seal('draft/'+revisionLabel(r),value):null;
    return sql('UPDATE current SET draft=? WHERE id=? AND version=?').run(payload,id,revision).changes===1;
  }
  function list(q='',page=1){
    const needle=cleanText(q),size=30,offset=(page-1)*size;
    if(!needle){
      return {rows:sql('SELECT * FROM current ORDER BY changed DESC,id DESC LIMIT ? OFFSET ?').all(size,offset).map(decode),
        total:sql('SELECT COUNT(*) n FROM current').get().n};
    }
    const explicit=needle.match(/^(?:заказ\s*[№#]?|[№#])\s*(\S+)$/u);
    const exact=explicit?.[1]||(/^\d{1,9}$/.test(needle)&&getRow(needle)?needle:null);
    const fullPhone=!exact&&phone(needle,true);
    const rows=[];let total=0;
    for(const item of sql('SELECT * FROM current ORDER BY changed DESC,id DESC').iterate()){
      const r=decode(item),b=r.related?.buyer;
      const numbers=[r.id,r.ut?.number,r.related?.ut?.number];
      const d=r.order.details||{},blocked=b?.stopped||b?.unavailable;
      const contacts=blocked?[]:[b?.phone,r.order.address,d.name,d.recipientName,d.recipientPhone];
      if(exact){
        if(!numbers.some(v=>cleanText(v)===exact))continue;
      }else if(fullPhone){
        if(blocked||![b?.phone,d.buyer_phone,d.buyer?.phone,d.phone,d.recipientPhone]
          .some(value=>phone(value,true)===fullPhone))continue;
      }else if(![...numbers,b?.name,r.order.status,...contacts].some(v=>cleanText(v).includes(needle)))continue;
      if(total++>=offset&&rows.length<size)rows.push(r);
    }
    return {rows,total};
  }
  function status(){
    return {...sql(`SELECT count(*) count,coalesce(sum(differs),0) different,
      coalesce(sum(failed),0) failed,coalesce(sum(linked),0) linked FROM current WHERE gone=0`).get(),
      changes:sql('SELECT count(*) n FROM versions').get().n,syncedAt:get('syncedAt')||null,utAt:get('utAt')||null};
  }
  // Separate namespace from the order mirror, history and 1C work queue.
  // Index only encrypted trial references in memory, including orders from
  // previous launches. The recent-orders widget is limited to 15 entries.
  let trialBuyers;
  function indexTrial(order){
    if(!trialBuyers||order.draft||!order.buyerSubject)return;
    const ids=trialBuyers.get(order.buyerSubject)||new Set();
    ids.add(order.id);
    trialBuyers.set(order.buyerSubject,ids);
  }
  function customerTrials(subject){
    if(!trialBuyers){
      trialBuyers=new Map();
      for(const r of sql('SELECT id,data FROM desk_trials ORDER BY created,rowid').iterate())
        indexTrial(open('desk-trial/'+r.id,r.data));
    }
    return [...trialBuyers.get(subject)||[]].reverse().map(trial)
      .sort((a,b)=>Date.parse(b.updated||b.created)-Date.parse(a.updated||a.created));
  }
  function saveTrial(order){
    const payload={...order,created:new Date().toISOString()};
    const saved=sql('INSERT OR IGNORE INTO desk_trials(id,created,data) VALUES(?,?,?)')
      .run(order.id,Date.now(),seal('desk-trial/'+order.id,payload)).changes===1;
    if(saved)indexTrial(payload);
    return saved;
  }
  // Compare and swap under the same local
  // transaction, preserving the original role and immutable buyer binding.
  function reviseTrial(record,version){
    return transaction(()=>{
      const prior=trial(record.id);
      if(!prior||prior.draft||record.draft||!prior.buyerSubject||prior.buyerSubject!==record.buyerSubject||
         (prior.version??1)!==version)return false;
      const saved={...record,version:version+1,created:prior.created,reviewRole:prior.reviewRole,
        repeatedFrom:prior.repeatedFrom,updated:new Date().toISOString(),previousTotal:prior.total};
      return sql('UPDATE desk_trials SET data=? WHERE id=?')
        .run(seal('desk-trial/'+prior.id,saved),prior.id).changes===1;
    });
  }
  function readTrials(limit,include){
    const rows=[];
    for(const r of sql('SELECT id,data FROM desk_trials ORDER BY created DESC,rowid DESC LIMIT ?').iterate(limit)){
      const record=open('desk-trial/'+r.id,r.data);
      if(include(record))rows.push(record);
    }
    return rows;
  }
  const trials=()=>readTrials(15,()=>true);
  function staffTrials(role){
    const {staff,visible}=require('./roles.mts');
    return staff(role)?readTrials(-1,r=>visible(r,role)):[];
  }
  function trial(id){
    const r=sql('SELECT data FROM desk_trials WHERE id=?').get(id);
    return r?open('desk-trial/'+id,r.data):null;
  }
  // Staff revisions of imported orders must never enter the mirror tables,
  // the bank/warehouse queues, or the source-to-1C reconciliation.
  const changes={
    get(id){
      const r=sql('SELECT data FROM desk_changes WHERE id=?').get(id);
      return r?open('desk-change/'+id,r.data):null;
    },
    ids(){return sql('SELECT id FROM desk_changes').all().map(r=>String(r.id))},
    save(id,version,sourceRevision,value){
      return transaction(()=>{
        const source=byId.get(id),previous=changes.get(id);
        if(!source||source.gone||source.version!==sourceRevision||
           (previous?.version??1)!==version||previous&&previous.origin!==value.origin)return false;
        sql('INSERT OR REPLACE INTO desk_changes(id,data) VALUES(?,?)')
          .run(id,seal('desk-change/'+id,{...value,version:version+1}));
        return true;
      });
    }
  };
  // Local mirror-only identities and their applicant inbox. Every record
  // authenticates its own key so a row cannot be moved to a different role.
  const profiles={
    get(name){
      const row=sql('SELECT data FROM shadow_profiles WHERE name=?').get(name);
      return row?open('shadow-profile/'+name,row.data):null;
    },
    set(name,value){
      if(value===null)return sql('DELETE FROM shadow_profiles WHERE name=?').run(name);
      return sql('INSERT OR REPLACE INTO shadow_profiles VALUES (?,?)').run(name,seal('shadow-profile/'+name,value));
    }
  };
  const sessions=require('./sessions.mts').vault(db,{seal,open,hash});
  onProjection?.(db);
  return {sessions,profiles,changes,saveTrial,reviseTrial,trials,staffTrials,trial,customerTrials,pin,page,publish,next,reconcile,list,status,draft,bind,get:getRow,currentOrders,
    get orderRevision(){return orderRevision},clear:()=>db.exec('DELETE FROM incoming'),
    history:id=>sql('SELECT * FROM versions WHERE id=? ORDER BY version DESC LIMIT 50').all(id).map(decode),
    close:()=>db.close()};
}
module.exports={openStore,mismatch,cipher};
