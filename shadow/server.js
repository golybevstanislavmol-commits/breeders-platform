'use strict';
// Independent entry point. Do not start the shop, migrations or background jobs.
const fs=require('node:fs');
const {openStore}=require('./store');
const {synchronizer}=require('./sync');
const {web}=require('./http');
const {ownerAccess,normalize}=require('./access');

function validate(env){
  const staging=env.RAILWAY_PROJECT_NAME==='ligalap-v2-test'&&env.RAILWAY_ENVIRONMENT_NAME==='staging';
  const adjacent=env.RAILWAY_PROJECT_NAME==='breeders-platform'&&env.RAILWAY_ENVIRONMENT_NAME==='production';
  const mode=env.SHADOW_MODE;
  const domain=env.RAILWAY_PUBLIC_DOMAIN;
  if(domain&&(!/^ll-shadow[-a-z0-9]*\.up\.railway\.app$/.test(domain)||domain!==env.SHADOW_PUBLIC_HOST))
    throw Error('DOMAIN');
  if(env.RAILWAY_SERVICE_NAME!=='ll-shadow'||
    env.RAILWAY_GIT_BRANCH!=='integration/ll-v2'||env.RAILWAY_VOLUME_MOUNT_PATH!=='/data'||
    !((staging&&mode==='training')||(adjacent&&mode==='mirror')))throw Error('CONTOUR');
  if(Object.keys(env).some(k=>/^(DATABASE_URL$|PG[A-Z_]|ADMIN_|ONEC_|SBER_|TBANK_|SMS|TELEGRAM_|MAIL_|EMAIL_|SMTP_|NODE_TLS_REJECT_UNAUTHORIZED$)/.test(k)&&env[k]))
    throw Error('UNEXPECTED_CONFIGURATION');
  if(!/^[-_a-zA-Z0-9]{43}$/.test(env.SHADOW_KEY||'')||!normalize(env.SHADOW_PHONE)||
    !env.SHADOW_SOURCE_URL||env.SHADOW_PASSWORD===env.SHADOW_KEY)throw Error('CREDENTIALS');
  // A test-only login secret may be present in staging for the browser tests.
  // Never allow one in a service that reads real orders.
  if(mode==='mirror'&&(env.SHADOW_PASSWORD||!domain||!adjacent))throw Error('MIRROR');
  const db=env.SHADOW_SOURCE_URL;
  if(mode==='training'&&(env.SHADOW_ONEC_URL||env.SHADOW_ONEC_USER||env.SHADOW_ONEC_PASSWORD||!db))throw Error('TRAINING');
  if(new URL(db).hostname!=='postgres.railway.internal')throw Error('SOURCE');
  return '/data/'+mode+'.sqlite';
}
function start(env){
  process.umask(0o077);
  const file=validate(env);
  if(!fs.statSync('/data').isDirectory())throw Error('VOLUME');
  const store=openStore(file,env.SHADOW_KEY);
  const access=ownerAccess(env);
  const sync=synchronizer(store,env,{access});
  const desk=env.SHADOW_MODE==='mirror'?require('./deskData').createDesk(env):null;
  const history=desk&&require('./historySync').create(store,env);
  const server=web({store,desk,history,
    catalog:sync.catalog,status:sync.status,audit:sync.audit,inspection:sync.inspection,reportAccess:env.SHADOW_REPORT_ACCESS,access,training:env.SHADOW_MODE==='training',publicHost:env.RAILWAY_PUBLIC_DOMAIN});
  let stop;
  server.listen(8080,'::',()=>{
    console.log('Shadow listener ready. External effects disabled.');
    const orders=sync.start(),inventory=desk?.start(),archive=history?.start();
    stop=()=>Promise.all([orders(),inventory?.(),archive?.()]);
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
