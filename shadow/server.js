'use strict';
// Independent entry point. No legacy application boot or exchange workers.
const fs=require('node:fs');
const database=require('./v2Database');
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
  // Local settings are authenticated and validated before opening a listener.
  const local=env.V2_SETTINGS==='local'&&mode==='mirror';
  if(!/^[-_a-zA-Z0-9]{43}$/.test(env.SHADOW_KEY||'')||!(local||normalize(env.SHADOW_PHONE))||
    !env.SHADOW_SOURCE_URL||env.SHADOW_PASSWORD===env.SHADOW_KEY)throw Error('CREDENTIALS');
  // A test-only login secret may be present in staging for the browser tests.
  // Never allow one in a service that reads real orders.
  if(mode==='mirror'&&(env.SHADOW_PASSWORD||!domain||!adjacent))throw Error('MIRROR');
  const db=env.SHADOW_SOURCE_URL;
  if(mode==='training'&&(env.SHADOW_ONEC_URL||env.SHADOW_ONEC_USER||env.SHADOW_ONEC_PASSWORD||!db))throw Error('TRAINING');
  if(database.mode(env)!=='v2'&&env.V2_SETTINGS)throw Error('V2_SETTINGS');
  return '/data/'+mode+'.sqlite';
}
async function start(env){
  process.umask(0o077);
  const file=validate(env);
  if(!fs.statSync('/data').isDirectory())throw Error('VOLUME');
  const mode=database.mode(env);
  const snapshot=mode==='v2'?await database.prepare(env):null;
  env=await require('./v2Settings').resolve(env,snapshot);
  const liveAccess=snapshot?require('./liveAccess').create(env):null;
  const sites=snapshot?require('./siteDatabase').create(env,snapshot):null;
  const kennel=sites?require('./kennel').create({connect:sites.connect,base:'https://'+env.RAILWAY_PUBLIC_DOMAIN,domain:'ligalap.ru'}):null;
  const store=openStore(file,env.SHADOW_KEY);
  const history=env.SHADOW_MODE==='mirror'?require('./historySync').create(store,env):null;
  const orders=snapshot?await require('./v2Runtime').create(env,{archiveService:history,store}):null;
  if(snapshot&&env.V2_STAFF_IMPORT_URL&&env.V2_STAFF_IMPORT_URL!=='off'){
    try{
      if(env.V2_STAFF_IMPORT_URL!=='verify'){
        const counts=await require('./staffImport').run(env,snapshot);
        console.log('Staff reconciliation '+JSON.stringify(counts));
      }
      require('./staffImport').checkLinks(env,orders.employees)
        .then(report=>console.log('Staff verification '+JSON.stringify(report)))
        .catch(()=>console.error('Staff verification failed'));
    }catch(e){
      console.error('Staff reconciliation failed',/^[0-9A-Z]{5}$/.test(e.code)?e.code:'check configuration or source');
    }
  }
  const access=ownerAccess(env);
  const photos=require('./catalogImageCache').create({file:'/data/catalog-photos.sqlite'});
  const sync=synchronizer(store,env,{access,snapshot,photos});
  const desk=history?require('./deskData').createDesk(env,history,!!orders?.intake,store.profiles):null;
  const transfer=mode==='copy'?{state:'running'}:null;
  const status=transfer?()=>({...sync.status(),transfer}):sync.status;
  const logistics=snapshot?require('./logistics').create(env):null;
  const server=web({store,desk,logistics,history,liveAccess,orders,sites,kennel,photos,suggest:require('./addressHints').createHints({env}),
    catalog:sync.catalog,status,audit:sync.audit,inspection:sync.inspection,reportAccess:env.SHADOW_REPORT_ACCESS,access,training:env.SHADOW_MODE==='training',publicHost:env.RAILWAY_PUBLIC_DOMAIN});
  let stop;
  server.listen(8080,'::',()=>{
    console.log('LigaLap ready. Source: '+mode);
    if(transfer)require('./v2Import').run(env,transfer)
      .then(ok=>{transfer.state=ok?'verified':'failed'}).catch(()=>{transfer.state='failed'});
    if(sites)sites.start().then(()=>console.log('Kennel sites: '+JSON.stringify(sites.health())));
    const mirror=sync.start(),inventory=desk?.start(({stage,last,phase,requests,success,fresh,source,at,cacheError,coverage})=>{
      console.log('Inventory refresh '+JSON.stringify({stage,last,phase,requests,success,fresh,source,at,cacheError,products:coverage?.products,series:coverage?.series}));
    }),archive=history?.start(),exchange=orders?.start();
    const stopCheck=history&&snapshot&&require('./historyProbe').onReady(history,status,
      env.V2_ORDER_MODE==='prepared'?server.checkChanges:null,
      env.V2_ORDER_MODE==='prepared'?{store,catalog:sync.catalog,cache:photos}:null);
    stop=()=>{stopCheck?.();return Promise.all([mirror(),inventory?.(),archive?.(),exchange?.()])};
  });
  async function shutdown(){
    server.close();
    if(stop)await stop();
    server.closeAllConnections();
    photos.close();
    store.close();
  }
  process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
}
if(require.main===module){
  const stop=()=>{console.error('Shadow startup or execution error. Check isolated service configuration.');process.exit(1)};
  process.on('uncaughtException',stop);process.on('unhandledRejection',stop);
  start(process.env).catch(stop);
}
module.exports={validate};
