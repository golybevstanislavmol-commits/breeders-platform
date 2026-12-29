'use strict';
// Independent entry point. Do not start the shop, migrations or background jobs.
const fs=require('node:fs');
const {openStore}=require('./store');
const {synchronizer}=require('./sync');
const {web}=require('./http');

function validate(env){
  const staging=env.RAILWAY_PROJECT_NAME==='ligalap-v2-test'&&env.RAILWAY_ENVIRONMENT_NAME==='staging';
  const adjacent=env.RAILWAY_PROJECT_NAME==='breeders-platform'&&env.RAILWAY_ENVIRONMENT_NAME==='production';
  const mode=env.SHADOW_MODE;
  if(env.RAILWAY_SERVICE_NAME!=='ll-shadow'||env.RAILWAY_PUBLIC_DOMAIN||
    env.RAILWAY_GIT_BRANCH!=='integration/ll-v2'||env.RAILWAY_VOLUME_MOUNT_PATH!=='/data'||
    !((staging&&mode==='training')||((staging||adjacent)&&mode==='mirror')))throw Error('CONTOUR');
  if(Object.keys(env).some(k=>/^(DATABASE_URL$|PG[A-Z_]|ADMIN_|ONEC_|SBER_|TBANK_|SMS|TELEGRAM_|MAIL_|EMAIL_|SMTP_|NODE_TLS_REJECT_UNAUTHORIZED$)/.test(k)&&env[k]))
    throw Error('UNEXPECTED_CONFIGURATION');
  const secrets=[env.SHADOW_KEY,env.SHADOW_PASSWORD];
  if(secrets.some(s=>!/^[-_a-zA-Z0-9]{43}$/.test(s||''))||secrets[0]===secrets[1])throw Error('CREDENTIALS');
  const db=env.SHADOW_SOURCE_URL;
  if(mode==='training'&&(env.SHADOW_ONEC_URL||env.SHADOW_ONEC_USER||env.SHADOW_ONEC_PASSWORD||!db))throw Error('TRAINING');
  if(db){
    const u=new URL(db);
    const internal=u.hostname.endsWith('.railway.internal');
    if((mode==='training'||adjacent)&&u.hostname!=='postgres.railway.internal')throw Error('SOURCE');
    if(staging&&mode==='mirror'&&internal)throw Error('WRONG_ORIGIN');
    if(['localhost','127.0.0.1','[::1]'].includes(u.hostname))throw Error('LOCAL_SOURCE');
  }
  return '/data/'+mode+'.sqlite';
}
function start(env){
  process.umask(0o077);
  const file=validate(env);
  if(!fs.statSync('/data').isDirectory())throw Error('VOLUME');
  const store=openStore(file,env.SHADOW_KEY);
  const sync=synchronizer(store,env);
  const server=web({store,status:sync.status,password:env.SHADOW_PASSWORD});
  let stop;
  server.listen(8080,'::',()=>{
    console.log('Shadow listener ready. External effects disabled.');
    stop=sync.start();
  });
  async function shutdown(){
    server.close();
    if(stop)await stop();
    server.closeAllConnections();
    store.close();
  }
  process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
}
if(require.main===module){
  const stop=()=>{console.error('Shadow startup or execution error. Check isolated service configuration.');process.exit(1)};
  process.on('uncaughtException',stop);process.on('unhandledRejection',stop);
  try{start(process.env)}catch{stop()}
}
module.exports={validate};
