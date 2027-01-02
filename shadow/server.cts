'use strict';
const {publicHost,production,rootHost,releaseBranch}:typeof import('./publicHost.mts')=require('./publicHost.mts');
import type { Row } from './serverTypes.cts';
// Independent entry point. No legacy application boot or exchange workers.
const fs: typeof import('node:fs')=require('node:fs');
const database=require('./v2Database.cts');
const {openStore}=require('./store.cts');
const {synchronizer}=require('./sync.cts');
const {web}=require('./http.cts');
const {ownerAccess,normalize}=require('./access.mts');

function validate(env: NodeJS.ProcessEnv){
  const staging=env.RAILWAY_PROJECT_NAME==='ligalap-v2-test'&&env.RAILWAY_ENVIRONMENT_NAME==='staging';
  const adjacent=env.RAILWAY_PROJECT_NAME==='breeders-platform'&&env.RAILWAY_ENVIRONMENT_NAME==='production';
  const mode=env.SHADOW_MODE;
  const domain=env.RAILWAY_PUBLIC_DOMAIN;
  const released=production(env);
  if(env.V2_PUBLIC_HOST&&!released)throw Error('V2_PUBLIC_HOST');
  if(env.V2_ORDER_MODE==='live'&&!released)throw Error('V2_LIVE_DOMAIN');
  if(domain&&(!/^ll-shadow[-a-z0-9]*\.up\.railway\.app$/.test(domain)||domain!==env.SHADOW_PUBLIC_HOST))
    throw Error('DOMAIN');
  if(env.RAILWAY_SERVICE_NAME!=='ll-shadow'||
    env.RAILWAY_GIT_BRANCH!==(released?releaseBranch:'integration/ll-v2')||env.RAILWAY_VOLUME_MOUNT_PATH!=='/data'||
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
async function start(env: NodeJS.ProcessEnv){
  process.umask(0o077);
  const file=validate(env);
  if(!fs.statSync('/data').isDirectory())throw Error('VOLUME');
  const mode=database.mode(env);
  if(mode!=='v2'&&fs.existsSync(file+'.pg-v1'))throw Error('V2_STATE_RETIRED');
  const snapshot=mode==='v2'?await database.prepare(env):null;
  env=await require('./v2Settings.cts').resolve(env,snapshot);
  const endReaders=snapshot&&require('./source.cts').enableReadPool(env.SHADOW_SOURCE_URL,env.SHADOW_PG_CA);
  const liveAccess=snapshot?require('./liveAccess.cts').create(env):null;
  const sites=snapshot?require('./siteDatabase.cts').create(env,snapshot):null;
  const kennel=sites?require('./kennel.cts').create({connect:sites.connect,base:'https://'+publicHost(env),domain:rootHost}):null;
  const store=snapshot?await require('./statePostgres.cts').create(env,snapshot,file,()=>{
    // A projection without the owning PG session may not serve requests.
    console.error('V2 storage session closed. Restart required.');
    setTimeout(()=>process.exit(1),250).unref();
  }):openStore(file,env.SHADOW_KEY);
  if(store.summary)console.log('V2 storage '+JSON.stringify(store.summary));
  const history=env.SHADOW_MODE==='mirror'?require('./historySync.cts').create(store,env):null;
  const orders=snapshot?await require('./v2Runtime.cts').create(env,{archiveService:history,store}):null;
  if(snapshot&&env.V2_STAFF_IMPORT_URL&&env.V2_STAFF_IMPORT_URL!=='off'){
    try{
      if(env.V2_STAFF_IMPORT_URL!=='verify'){
        const counts=await require('./staffImport.cts').run(env,snapshot);
        console.log('Staff reconciliation '+JSON.stringify(counts));
      }
      require('./staffImport.cts').checkLinks(env,orders.employees)
        .then((report: Row)=>console.log('Staff verification '+JSON.stringify(report)))
        .catch(()=>console.error('Staff verification failed'));
    }catch(cause){const e=cause as Error & Row;
      console.error('Staff reconciliation failed',/^[0-9A-Z]{5}$/.test(e.code)?e.code:'check configuration or source');
    }
  }
  const access=ownerAccess(env);
  if(production(env)){
    const offers=require('./discountAdmin.cts').read(store).campaigns;
    const active=offers.filter((x:Row)=>x.stoppedAt==null&&x.end>Date.now());
    console.log('Release offers '+JSON.stringify({total:offers.length,enabled:active.length,
      trial:active.filter((x:Row)=>/^(пробная скидка|тестовая скидка)$/iu.test(x.name?.trim())).length}));
  }
  const photos=require('./catalogImageCache.mts').create({file:'/data/catalog-photos.sqlite'});
  const sync=synchronizer(store,env,{access,snapshot,photos});
  const desk=history?require('./deskData.cts').createDesk(env,history,!!orders?.intake,store.profiles):null;
  const transfer=mode==='copy'?{state:'running'}:null;
  const status=transfer?()=>({...sync.status(),transfer}):sync.status;
  const logistics=snapshot?require('./logistics.cts').create(env):null;
  const suggest=require('./addressHints.mts').createHints({env});
  const server=web({store,desk,logistics,history,kennelReview:!!snapshot&&!!history,liveAccess,orders,sites,kennel,photos,suggest,
    catalog:sync.catalog,status,audit:sync.audit,inspection:sync.inspection,reportAccess:env.SHADOW_REPORT_ACCESS,access,training:env.SHADOW_MODE==='training',publicHost:publicHost(env),suspended:production(env)&&env.V2_ORDER_MODE!=='live'});
  let stop: (() => Promise<void>) | undefined;
  server.listen(8080,'::',()=>{
    console.log('LigaLap ready. Source: '+mode);
    if(transfer)require('./v2Import.cts').run(env,transfer)
      .then((ok: unknown)=>{transfer.state=ok?'verified':'failed'}).catch(()=>{transfer.state='failed'});
    stop=require('./background.cts').start({env,server,history,desk,store,sync,sites,orders,snapshot,photos,status,access});
    // Short-lived release check using only public examples, with no user session or order data.
    if(production(env))void (async()=>{
      for(const [kind,city,street] of [
        ['avenue','Москва','Проспект мира '],['house','Москва','Проспект мира 16'],
        ['village','','ляхово 22'],['paste','','г. Москва, Варшавское шоссе д. 94']
      ] as const){
        const result=await suggest({city,street},{interactive:true,diagnostics:true,session:{}});
        const rows=result.choices.filter((r:{source:string})=>r.source==='Яндекс Геосаджест');
        const matched=rows.some((r:{street:string;city:string;hasHouse:boolean})=>kind==='village'
          ?r.hasHouse&&/ляхово/iu.test(r.city)&&/22$/u.test(r.street)
          :/москва/iu.test(r.city)&&(kind==='paste'?/варшавское.+94$/iu.test(r.street):
            /мира/iu.test(r.street)&&(kind==='avenue'||(r.hasHouse&&/16$/u.test(r.street)))));
        console.log('Address verification '+JSON.stringify({kind,status:result.providerStatus,
          reason:result.providerReason,count:rows.length,matched}));
      }
    })().catch(()=>console.warn('Address verification unavailable'));
    if(production(env)&&/^\d{13}$/.test(env.LL_VERIFY_UNTIL||'')&&Date.now()<Number(env.LL_VERIFY_UNTIL)){
      for(const kind of ['village','control','paste'] as const){
        require('./desk.cts').geoCheck(suggest,kind)
          .then(({status,reason,count,house}:Row)=>console.log('Address verification '+JSON.stringify({kind,status,reason,count,house})))
          .catch(()=>console.log('Address verification '+JSON.stringify({kind,status:0,reason:'unknown',count:0,house:false})));
      }
    }
  });
  let closing=false;
  async function shutdown(){
    if(closing)return;
    closing=true;
    const idle=new Promise(resolve=>server.close(resolve));
    await Promise.all([idle,stop?.()]);
    photos.close();
    await store.close();
    if(endReaders)await endReaders();
  }
  process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
}
if(require.main===module){
  const stop=()=>{console.error('Shadow startup or execution error. Check isolated service configuration.');process.exit(1)};
  process.on('uncaughtException',stop);process.on('unhandledRejection',stop);
  start(process.env).catch(error=>{
    const message=String(error?.message||'');
    const code=/^V2_[A-Z_]+$/.test(message)?message:/^[0-9A-Z]{5}$/.test(error?.code)?error.code:'configuration';
    console.error('V2 startup failed '+code);stop();
  });
}
module.exports={validate};
