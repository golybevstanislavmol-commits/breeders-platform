'use strict';

// Railway can resolve a reference to web at the time of a deployment, even
// when web is stopped. Do not require that service (or its variables) to
// exist on future deploys. The encryption key stays on the V2 service.
const {cipher}=require('./store');
const {normalize}=require('./access');
const {mode,connect}=require('./v2Database');
const keys=['SHADOW_PHONE','SHADOW_ONEC_URL','SHADOW_ONEC_USER','SHADOW_ONEC_PASSWORD',
  'SHADOW_PICKUP_WAREHOUSES','SHADOW_YANDEX_SUGGEST_KEY','SHADOW_VAT_RATES'];
const marker='v2-local';
function validate(values){
  if(!normalize(values.SHADOW_PHONE)||!values.SHADOW_ONEC_USER||!values.SHADOW_ONEC_PASSWORD||
    !/^https:\/\//.test(values.SHADOW_ONEC_URL)||!Object.keys(JSON.parse(values.SHADOW_PICKUP_WAREHOUSES)).length)
    throw Error('V2_SETTINGS');
}
async function resolve(env,snapshot,run=work=>connect(env,work)){
  const op=env.V2_SETTINGS;
  if(!op)return env;
  if(!snapshot||mode(env)!=='v2'||!['capture','local'].includes(op))throw Error('V2_SETTINGS');
  const {seal,open}=cipher(env.SHADOW_KEY);
  const label='v2/settings/1/'+snapshot.destination;
  const values=await run(async db=>{
    if(op==='capture'){
      const data=Object.fromEntries(keys.map(k=>[k,env[k]||'']));
      validate(data);
      await db.query(`CREATE TABLE IF NOT EXISTS v2.integration_settings (
        singleton boolean PRIMARY KEY CHECK(singleton), body bytea NOT NULL)`);
      await db.query(`INSERT INTO v2.integration_settings(singleton,body) VALUES(true,$1)
        ON CONFLICT DO NOTHING`,[seal(label,data)]);
    }
    const {rows:[record]}=await db.query('SELECT body FROM v2.integration_settings WHERE singleton');
    if(!record)throw Error('V2_SETTINGS');
    const stored=open(label,record.body);
    validate(stored);
    if(op==='capture'&&keys.some(k=>(env[k]||'')!==stored[k]))throw Error('V2_SETTINGS_CHANGED');
    return Object.fromEntries(keys.map(k=>[k,op==='local'&&env[k]&&env[k]!==marker?env[k]:stored[k]]));
  });
  validate(values);
  return {...env,...values};
}
module.exports={resolve};
