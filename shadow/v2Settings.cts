'use strict';
import type { Connect, Env } from './v2Types.cts';
type Credentials=Record<string,string>;


// A local deployment reads the verified snapshot only. Railway's original
// SHADOW_* variables are left untouched for rollback. Keep the key separate.
const {cipher}=require('./store.cts');
const {normalize}=require('./access.mts');
const {mode,connect}:import('./v2Database.cts').Module=require('./v2Database.cts');
const keys=['SHADOW_PHONE','SHADOW_ONEC_URL','SHADOW_ONEC_USER','SHADOW_ONEC_PASSWORD',
  'SHADOW_PICKUP_WAREHOUSES','SHADOW_YANDEX_SUGGEST_KEY','SHADOW_VAT_RATES'];
function validate(values:Credentials){
  if(!normalize(values.SHADOW_PHONE)||!values.SHADOW_ONEC_USER||!values.SHADOW_ONEC_PASSWORD||
    !/^https:\/\//.test(values.SHADOW_ONEC_URL!)||!Object.keys(JSON.parse(values.SHADOW_PICKUP_WAREHOUSES!)).length)
    throw Error('V2_SETTINGS');
}
async function resolve(env:Env,snapshot:{destination:string}|null,run:Connect=work=>connect(env,work)){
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
    const {rows:[record]}=await db.query<{body:Buffer}>('SELECT body FROM v2.integration_settings WHERE singleton');
    if(!record)throw Error('V2_SETTINGS');
    const stored:Credentials=open(label,record.body);
    validate(stored);
    if(op==='capture'&&keys.some(k=>(env[k]||'')!==stored[k]))throw Error('V2_SETTINGS_CHANGED');
    const result=Object.fromEntries(keys.map(k=>[k,stored[k]!]));
    // Capture only the delivery providers, independently of the original
    // snapshot. A later startup does not require a running V1 or its database.
    if(env.V2_DELIVERY_ACCESS==='local'){
      const deliveryLabel='v2/delivery/1/'+snapshot.destination;
      const names=['V2_DADATA_TOKEN','V2_YANDEX_GEOCODER_ENABLED','V2_YANDEX_GEOCODER_KEY'];
      await db.query(`CREATE TABLE IF NOT EXISTS v2.delivery_credentials (
        singleton boolean PRIMARY KEY CHECK(singleton), body bytea NOT NULL)`);
      const values=Object.fromEntries(names.map(k=>[k,env[k]||'']));
      if(names.some(k=>values[k]!.includes('${{')))throw Error('V2_DELIVERY_REFERENCE');
      if(values.V2_DADATA_TOKEN||values.V2_YANDEX_GEOCODER_KEY){
        await db.query(`INSERT INTO v2.delivery_credentials(singleton,body) VALUES(true,$1)
          ON CONFLICT DO NOTHING`,[seal(deliveryLabel,values)]);
      }
      const {rows:[row]}=await db.query<{body:Buffer}>('SELECT body FROM v2.delivery_credentials WHERE singleton');
      if(row){
        const credentials=open(deliveryLabel,row.body);
        for(const name of names)result[name]=credentials[name];
      }
    }
    return result;
  });
  validate(values);
  return {...env,...values};
}
const api={resolve};
export type Module=typeof api;
module.exports=api;
