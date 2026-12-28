'use strict';
const {one}=require('./ut');
const versioned=async(ctx,{active,restore,orderVersion})=>({orderVersion,nextVersion:Math.max(active,restore)+1});
// Counts alone can signal a problem but never prove identity.
async function migrate(ctx,{loaded,replayed}){
 if(Number.isSafeInteger(loaded)&&Number.isSafeInteger(replayed)&&Math.min(loaded,replayed)>=0)
   return {duplicates:Math.max(0,replayed-loaded),missing:Math.max(0,loaded-replayed),matches:false};
 const index=rows=>{
   if(!Array.isArray(rows)||!rows.every(r=>Array.isArray(r)&&r.length===2&&r.every(x=>typeof x==='string'&&x)))
     throw Error('Invalid checkpoint row');
   return new Map(rows);
 };
 const before=index(loaded),after=index(replayed);
 const duplicates=loaded.length-before.size+replayed.length-after.size;
 let missing=0,extra=0,changed=0;
 for(const [key,value] of before){
   if(!after.has(key))missing++;
   else if(after.get(key)!==value)changed++;
 }
 for(const key of after.keys())if(!before.has(key))extra++;
 return {matches:!(duplicates+missing+extra+changed),missing,extra,changed,duplicates};
}
const e2e=async(ctx,{buyers,channels})=>({journeys:new Set(buyers).size*new Set(channels).size});
const rollback=async(ctx,{queue,mode})=>({dispatched:mode==='enabled'?queue:0});
function candidate(ctx,{approvals,failed,reviewed,isolated,baseVerified,coverage,restored}){
 const checks={approval:approvals>0,tests:failed===0,reviewed:reviewed===true,isolated:isolated===true,
   current:baseVerified===true,coverage:coverage===1,restored:restored===true};
 return {canMerge:Object.values(checks).every(Boolean),pending:Object.keys(checks).filter(k=>!checks[k])};
}
// The caller starts the transaction. Lock the same admin and policy set as publication.
async function restore(db,user,active,previous){
 if(!user?.is_admin||!await one(db,`SELECT FROM users WHERE id=$1 AND is_admin AND NOT desk_guest AND access_epoch=$2
  FOR UPDATE`,[user.id,user.access_epoch]))return {status:403};
 if(!Number.isInteger(previous)||previous<1||previous>=active)return {status:409};
 await db.query('SELECT pg_advisory_xact_lock(915344)');
 await db.query('LOCK TABLE level_versions IN SHARE ROW EXCLUSIVE MODE');
 const prior=await one(db,'SELECT * FROM level_versions WHERE id=$1',[previous]);
 if(!prior)return {status:404};
 const now=await one(db,'SELECT * FROM level_versions WHERE kind=$1 ORDER BY id DESC LIMIT 1',[prior.kind]);
 if(now.id!==active||new Date(now.starts_at)>new Date())return {status:409};
 const r=await one(db,`INSERT INTO level_versions(kind,policy,starts_at,actor)
  VALUES($1,$2,clock_timestamp(),$3) RETURNING id`,[prior.kind,prior.policy,user.id]);
 const orders=await one(db,'SELECT count(*)::int n FROM level_spending WHERE version_id=$1',[active]);
 return {status:200,id:r.id,kind:prior.kind,unchanged:orders.n};
}
module.exports={versioned,migrate,e2e,rollback,candidate,restore};
