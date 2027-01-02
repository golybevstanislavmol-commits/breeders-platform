// Run once on the private network with V1_COMPARE_URL and V2_COMPARE_URL.
// Optional TLS roots: V1_COMPARE_CA and V2_COMPARE_CA. No implicit fallbacks
// to the running service's credentials. A match does not authorize cutover.
import {createRequire} from 'node:module';
const {compare}:import('../v2Compare.cts').Module=createRequire(import.meta.url)('../v2Compare.cts');

try{
  if(process.argv.length!==2)throw Error('arguments');
  const result=await compare(process.env);
  if (process.env.RAILWAY_SERVICE_NAME !== 'll-cutover-check') {
    console.log(JSON.stringify(result));
  } else {
    const {tables,...summary}=result;
    console.log('Cutover comparison '+JSON.stringify({...summary,tableCount:Object.keys(tables).length}));
    for(const [name,diff] of Object.entries(tables)){
      if(diff.changed||diff.sourceOnly||diff.targetOnly||diff.schemaChanged)
        console.log('Cutover difference '+JSON.stringify({name,...diff}));
    }
  }
  if(process.env.RAILWAY_SERVICE_NAME==='ll-cutover-check'&&process.env.CHECK_READINESS==='1'){
    // Report-only mode also checks the legacy queue, 1C assignments and KM.
    await import('./releaseStatus.mts');
  }else if(!result.same||!result.numberMatches||result.activated)process.exitCode=2;
}catch{
  console.error('Сверка не завершена. Проверьте подключения V1 и V2, привязку снимка и структуру таблиц.');
  process.exitCode=1;
}
