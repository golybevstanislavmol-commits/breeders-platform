'use strict';
// Deployment-only staging fixture. No HTTP endpoint can provision users.
// Every login is new. Existing role assignments and passwords are immutable.
const {randomBytes}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {hint,roles}=require('../src/services/v2/reviewLogin');
const {iamEnabled}=require('../src/config');

async function install(db,batch){
 const {id,passwords}=batch;
 const keys=Object.keys(roles);
 if(!/^[0-9]{6}$/.test(id)||typeof id!=='string'||!Array.isArray(passwords)||
    passwords.length!==keys.length||new Set(passwords).size!==keys.length||
    passwords.some(p=>typeof p!=='string'||!/^[A-Za-z0-9_-]{20,50}$/.test(p)))throw Error('Invalid review batch');
 await db.query('SELECT pg_advisory_xact_lock(915337)');
 await db.query('SELECT pg_advisory_xact_lock(915341)');
 const source='review-'+id;
 if((await db.query('SELECT FROM users WHERE source=$1 LIMIT 1',[source])).rowCount)return false;
 for(const [i,key] of keys.entries()){
   const {login,label}=hint(key+'-'+id);
   const admin=key==='admin',staff=['manager','lead'].includes(key);
   const phone=staff?null:login;
   if(phone&&(await db.query(`SELECT FROM users WHERE phone IN ($1,substr($1,2))
     UNION ALL SELECT FROM verified_phones WHERE phone=$1
     UNION ALL SELECT FROM archive_contacts WHERE phone=$1
     UNION ALL SELECT FROM iam_retired_phones WHERE phone=$1
     UNION ALL SELECT FROM iam_identity_cases WHERE phone=$1 OR old_phone=$1`,[phone])).rowCount)
     throw Error('Existing phone');
   const hash=await bcrypt.hash(passwords[i],10);
   const role=staff?(key==='lead'?'lead_manager':'manager'):admin?'admin':'breeder';
   const name='Тест · '+label;
   const {rows:[user]}=await db.query(`INSERT INTO users(phone,staff_login,password_hash,name,city,role,is_admin,referral_code,source)
     VALUES ($1,$2,$3,$4,'Москва',$5,$6,$7,$8) RETURNING id`,
     [phone,staff?login:null,hash,name,role,admin,randomBytes(4).toString('hex').toUpperCase(),source]);
   if(staff||admin)continue;
   const uid=user.id;
   await db.query('INSERT INTO verified_phones(uid,phone,main) VALUES ($1,$2,true)',[uid,phone]);
   const kinds=key==='both'?['breeder','owner']:[key==='owner'?'owner':'breeder'];
   for(const kind of kinds){
     await db.query(`INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,$2,$3,'application')`,
       [uid,kind,key==='applicant'?'pending':'approved']);
   }
   await db.query('INSERT INTO iam_active(user_id,kind) VALUES($1,$2)',[uid,kinds[0]]);
   if(key==='applicant'){
     const details={name,city:'Москва',breeds:'Шпиц',kennel:'Тестовый питомник '+id};
     const {rows:[app]}=await db.query(`INSERT INTO iam_applications(user_id,kind,details,due_at)
       VALUES($1,'breeder',$2,now()+interval '1 day') RETURNING id`,[uid,details]);
     await db.query(`INSERT INTO iam_application_events(application_id,actor,action,revision) VALUES($1,$2,'submit',1)`,[app.id,uid]);
   }
 }
 return true;
}
async function provision(env){
 if(!env.LL_REVIEW_BATCH)return;
 if(!iamEnabled(env)||env.LL_MODE!=='preview'||env.RAILWAY_PUBLIC_DOMAIN!=='ll-preview-staging.up.railway.app'||
    (env.RAILWAY_GIT_BRANCH&&env.RAILWAY_GIT_BRANCH!=='integration/ll-v2')||env.RAILWAY_SERVICE_ID!=='9ff1185c-2abd-4d12-adb2-4a422f926395'||
    env.RAILWAY_ENVIRONMENT_ID!=='0fd32d27-b694-4e82-8633-e6a1599a1748')throw Error('Review scope');
 const batch=JSON.parse(Buffer.from(env.LL_REVIEW_BATCH,'base64url').toString());
 delete env.LL_REVIEW_BATCH;
 if (!Number.isSafeInteger(batch.until)||batch.until<=Date.now()||batch.until>Date.now()+3600000)return;
 await require('../src/db/transaction').inTx(db=>install(db,batch));
}
module.exports={install,provision};
