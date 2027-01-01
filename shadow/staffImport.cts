'use strict';
import type { Row, Db, Snapshot, Connect } from './serverTypes.cts';
// A single, bounded reconciliation of the V1 staff directory. No route accepts
// a source URL or triggers an import. The destination marker survives redeploys.
const source=require('./source.cts');
const target=require('./v2Database.cts');
const records=require('./staffRecords.cts');
const {transaction}=require('./v2Ledger.cts');
const {ref}=require('../src/onec/identity');

async function readStaff(src: Db){
  const mode=await records.one(src,`SELECT current_setting('transaction_read_only') AS ro,
    current_setting('transaction_isolation') AS isolation`);
  if(mode.ro!=='on'||mode.isolation!=='repeatable read')throw Error('source_mode');
  return (await src.query(`SELECT u.id,u.name,u.role,u.staff_login,u.phone,u.password_hash,
    m.manager_ref,m.label FROM public.users u LEFT JOIN public.ut_managers m ON m.uid=u.id
    WHERE NOT u.is_admin AND NOT u.desk_guest AND to_jsonb(u)->>'home_closed_at' IS NULL AND u.role IN ('manager','lead_manager','staff_disabled')
    ORDER BY u.id`)).rows;
}
// Transfers of portfolios need an administrator's choice. Keep existing
// assignments visible until that choice is made, but never keep a revoked
// credential alive simply because the user dropped out of the V1 staff list.
async function freeze(db: Db,u: Row){
  await records.save(db,u,{...u,role:'staff_disabled'});
  await records.setLink(db,u.id,null);
  await db.query(`UPDATE v2.staff_absences SET ended_at=now()
    WHERE ended_at IS NULL AND until_at>now() AND $1 IN (manager,substitute)`,[u.id]);
  await records.audit(db,u.id,null,'Вход приостановлен при сверке со старым сайтом. Проверьте права и ответственного за клиентов.');
}
async function reconcile(db: Db,read: Connect){
  return transaction(db,async()=>{
    await records.serialize(db);
    const done=await records.one(db,'SELECT counts FROM v2.staff_import WHERE singleton');
    if(done)return {...done.counts,previous:true};
    const old=await read(readStaff);
    const counts: Row={total:old.length,matched:0,created:0,updated:0,logins:0,phones:0,passwords:0,linked:0,disabled:0,conflicts:0};
    const roster=new Map(old.map((r: Row)=>[r.id,r]));
    if(!old.length||roster.size!==old.length)throw Error('staff_duplicate');
    for(const u of await records.list(db)){
      if(!records.active(u.role)||u.version!=='0')continue;
      const entry=roster.get(u.id);
      if(!entry||entry.role==='staff_disabled'){
        await freeze(db,u);
        if(!entry)counts.disabled++;
        else roster.delete(u.id);
      }
    }
    for(const row of old){
      if(!roster.has(row.id)){counts.disabled++;counts.updated++;continue}
      await db.query('SAVEPOINT staff_row');
      try{
        const before=await records.employee(db,row.id);
        const active=records.active(row.role);
        const valid=records.hashPattern.test(row.password_hash);
        const linked=active&&ref(row.manager_ref);
        const conflict=()=>records.check(false,'Требуется сверка сотрудника.',409);
        if(!before&&(!active||!valid)) {
          if(!active){counts.disabled++;continue}
          conflict();
        }
        // Never overwrite edits performed in V2, a customer or an unrelated
        // identity that happens to use the same integer ID or name.
        if(before&&(before.version!=='0'||before.staff_login!==row.staff_login||before.phone!==row.phone||
          !active&&before.role!==row.role||active!==records.active(before.role)))conflict();
        if(!before&&await records.one(db,`SELECT 1 FROM public.users WHERE id=$1 UNION ALL
          SELECT 1 FROM v2.desk_clients WHERE id=$1 UNION ALL SELECT 1 FROM v2.client_accounts WHERE id=$1`,[row.id]))conflict();
        if(row.manager_ref&&active&&(!linked||!row.label?.trim()))conflict();
        let action='matched';
        if(!before){
          await records.add(db,row,row.id);
          action='created';
        }else if(active){
          const current=await records.one(db,'SELECT password_hash=$2 AS equal FROM public.users WHERE id=$1',[row.id,row.password_hash]);
          if(!valid&&before.has_password)conflict();
          if(before.role!==row.role||before.name!==row.name||valid&&!current.equal){
            await records.save(db,before,{...row,password_hash:valid&&!current.equal?row.password_hash:null});
            action='updated';
          }
        }
        if(active&&(linked!==(before?.manager_ref||null)||linked&&row.label!==before?.label)){
          await records.setLink(db,row.id,linked?{ref:linked,label:row.label}:null);
          if(action==='matched'&&linked!==before.manager_ref)action='updated';
        }
        const saved=await records.employee(db,row.id);
        if(!saved||saved.phone!==row.phone||saved.staff_login!==row.staff_login||saved.role!==row.role||
          active&&((saved.manager_ref||null)!==linked||valid&&!(await records.one(db,
            'SELECT password_hash=$2 AS equal FROM public.users WHERE id=$1',[row.id,row.password_hash])).equal))conflict();
        await records.audit(db,row.id,null,'Перенос из ЛигаЛап · '+records.roles[row.role]+(linked?' · '+row.label:''));
        counts[action]++;
        if(!active)counts.disabled++;
        else{
          counts[row.staff_login?'logins':'phones']++;
          if(valid)counts.passwords++;
          if(linked)counts.linked++;
        }
      }catch(cause){const e=cause as Error & Row;
        await db.query('ROLLBACK TO SAVEPOINT staff_row');
        if(!e.iamStatus&&e.code!=='23505')throw e;
        counts.conflicts++;
        const prior=await records.employee(db,row.id);
        if(prior&&prior.version==='0'&&records.active(prior.role))await freeze(db,prior);
        const note=prior?.version!=='0'&&prior?'Есть изменения в V2. Они сохранены.':
          e.iamStatus?e.message:'Проверьте занятый логин или привязку 1С.';
        await db.query('INSERT INTO v2.staff_import_issues(employee,note) VALUES($1,$2)',[row.id,note]);
        if(prior)await records.audit(db,row.id,null,'Перенос пропущен. '+note);
      }finally{await db.query('RELEASE SAVEPOINT staff_row')}
    }
    await db.query('INSERT INTO v2.staff_import(singleton,counts) VALUES(true,$1)',[counts]);
    return counts;
  });
}
// Compare the public identifiers used in the login form with the resulting
// identities, without a password attempt or a session. Emit counters only.
async function verify(db: Db){
  const {lookup}=require('./liveAccess.cts');
  const rows=await records.list(db);
  const result={managers:0,leads:0,enabled:0,loginReady:0,refs:[] as string[]};
  for(const row of rows){
    if(!records.active(row.role))continue;
    result[row.role==='manager'?'managers':'leads']++;
    if(row.has_password)result.enabled++;
    const found=await lookup(db,row.staff_login?{login:row.staff_login}:{phone:row.phone});
    if(found?.identity.id===String(row.id)&&found.identity.role===(row.role==='manager'?'manager':'lead'))result.loginReady++;
    if(row.manager_ref)result.refs.push(row.manager_ref);
  }
  return result;
}
async function checkLinks(env: NodeJS.ProcessEnv,employees: Row){
  const {refs,...counts}=await target.connect(env,verify);
  let confirmed=null;
  try{
    const active=new Set((await employees.directory.list()).map((e: Row)=>e.ref));
    confirmed=refs.filter((id: string)=>active.has(id)).length;
  }catch(cause){const error=cause as Error & Row;
    // A directory outage never changes a link or prevents login.
    return {...counts,linked:refs.length,confirmed,directory:error.httpStatus?'HTTP'+error.httpStatus:'unavailable'};
  }
  return {...counts,linked:refs.length,confirmed};
}
async function run(env: NodeJS.ProcessEnv,snapshot: Snapshot){
  const url=env.V2_STAFF_IMPORT_URL;
  if(!url||url==='off')return;
  if(target.mode(env)!=='v2'||env.RAILWAY_SERVICE_NAME!=='ll-shadow'||
    source.connection(url).host!=='postgres.railway.internal'||source.sourceId(url)!==snapshot.origin||
    snapshot.destination!==source.sourceId(env.SHADOW_LIVE_URL)||snapshot.destination===snapshot.origin)
    throw Error('staff_source');
  return target.connect(env,(db: Db)=>reconcile(db,(fn)=>source.readOnly(url,undefined,fn)));
}
module.exports={run,reconcile,readStaff,checkLinks,verify};
