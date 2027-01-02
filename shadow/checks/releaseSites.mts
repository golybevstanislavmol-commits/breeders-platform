// Probe only existing published domains. No visitor data, form submissions,
// cookies, site names, image URLs or response bodies in deployment logs.
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const target:import('../v2Database.cts').Module=require('../v2Database.cts');
const source:import('../source.cts').Module=require('../source.cts');
export async function checkSites(){
  const {RAILWAY_SERVICE_NAME,CUTOVER_RUN,V1_COMPARE_URL:from,V2_COMPARE_URL:to,V2_COMPARE_CA:ca}=process.env;
  if(RAILWAY_SERVICE_NAME!=='ll-cutover-check'||CUTOVER_RUN!=='links'||!from||!to||
    target.mode({SHADOW_MODE:'mirror',SHADOW_IMPORT:'once',SHADOW_SOURCE_URL:from,SHADOW_LIVE_URL:to})!=='copy')throw Error();
  const sites=await source.readOnly(to,ca,async db=>{
    const m=await target.manifest(db);
    if(m.destination!==source.sourceId(to)||m.origin!==source.sourceId(from))throw Error();
    return (await db.query<{slug:string}>('SELECT slug FROM ll_sites.kennel_sites WHERE published ORDER BY id')).rows;
  });
  const results={published:sites.length,home:0,gallery:0,css:0,photos:0,imagesChecked:0};
  for(const {slug} of sites){
    if(!/^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/.test(slug)||slug==='www')continue;
    const origin='https://'+slug+'.ligalap.ru';
    const get=(path:string)=>fetch(origin+path,{redirect:'error',signal:AbortSignal.timeout(10000)});
    const [home,gallery,css]=await Promise.all([get('/'),get('/gallery'),get('/kennel.css')]);
    const [index,album,style]=await Promise.all([home.text(),gallery.text(),css.text()]);
    if(home.ok&&index.includes('kennel.css'))results.home++;
    if(gallery.ok&&album.includes('kennel.css'))results.gallery++;
    if(css.ok&&style.length>0&&css.headers.get('content-type')?.includes('text/css'))results.css++;
    const photo=(index+album).match(/\/p\/[a-zA-Z0-9_-]+\.webp/)?.[0];
    if(photo){
      results.imagesChecked++;
      const img=await get(photo);
      if(img.ok&&img.headers.get('content-type')==='image/webp'&&(await img.arrayBuffer()).byteLength>0)results.photos++;
    }
  }
  console.log('Cutover published '+JSON.stringify(results));
}
