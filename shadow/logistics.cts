'use strict';
import type { Fields, Session, Handler } from './serverTypes.cts';
import type { Db, Connect } from './v2Types.cts';
import type { Service } from './logisticsGeo.cts';
type Context=Omit<Handler,'b'>&{
  path:string;nonce:string;suggest:typeof import('./addressHints.mts').suggest;
  secure:boolean;current():boolean;b:Fields|{query?:string;goods?:string|number;config?:unknown;compare?:boolean};
};
export type Zone={
  id:string;active:boolean;min:number;freeFrom:number|null;price:number;districts?:string[];polygon:[number,number][];
};
export type State=Required<Awaited<ReturnType<typeof import('./deskTerms.mts').read>>>&{
  revision:string;zones:{enabled:boolean;zones:Zone[]};
};
export type Layout=ReturnType<typeof page>['layout'];
const {createHash}: typeof import('node:crypto')=require('node:crypto');
const {readFileSync}: typeof import('node:fs')=require('node:fs');
const {normalize}=require('../src/delivery/config');
const {validDay}=require('../src/delivery/runs');
const {read}=require('./deskTerms.mts');
const database:import('./v2Database.cts').Module=require('./v2Database.cts');
const map:import('./logisticsMap.cts').Module=require('./logisticsMap.cts');
const pickup:import('./logisticsPickup.cts').Module=require('./logisticsPickup.cts');
const runs:import('./logisticsRuns.cts').Module=require('./logisticsRuns.cts');
const main='/admin/delivery',checkoutPath='/admin/checkout',runPath=main+'/runs';
const tabs:[string,string][]=[[main,'Зоны и тарифы'],[runPath,'Рейсы'],[checkoutPath,'Курьер и самовывоз']];
const assets=new Map([...map.assets,...pickup.assets,
  ['/logisticsForms.js',{type:'text/javascript',body:require('./uiAssets.mts').read('logisticsForms')}],
  ['/logistics.css',{type:'text/css',body:readFileSync(require.resolve('./logistics.css'))}]]);
const conflict='Настройки уже изменились. Проверьте новую версию перед сохранением.';
function matches(path: string,post=false){
  if(typeof path!=='string')return false;
  if(path===main||path===checkoutPath)return true;
  if(post)return path===main+'/suggest'||path===main+'/check';
  if(path===runPath)return true;
  if(!path.startsWith(runPath+'?')||path.length>160)return false;
  const params=new URLSearchParams(path.slice(runPath.length+1));
  for(const [key,value] of params){
    if(params.getAll(key).length!==1)return false;
    if(key==='day'){
      if(value&&value!=='pending'&&!validDay(value))return false;
    }else if(!['warehouse','route'].includes(key)||!/^(?:none|[a-f0-9]{16})?$/.test(value))return false;
  }
  return params.size>0;
}

function page(path: string,token: string,nonce: string){
  const [active,label]=tabs.find(([p])=>path.split('?')[0]===p)!;
  const scope=createHash('sha256').update(token).digest('hex').slice(0,24);
  return {
    layout:{scope,active,tabs,main:active===main,nonce},
    frame:(content:string):string=>require('./view.cts').logisticsFrame(label,content,token)
  };
}
async function settings(db: Db){
  const state:State=await read(db);
  if(!state.zoneRevision)throw Error('V2_SETTINGS');
  state.revision=createHash('sha256').update(state.zoneRevision).update(JSON.stringify(state.checkout)).digest('hex');
  return state;
}

// The imported settings table has neither a unique index nor defaults. All
// writes use the V2-only connection and the same transaction lock as checkout.
async function save(db: Db,path: string,b: Fields,current: () => boolean){
  let committed=false;
  await db.query('BEGIN');
  try{
    await db.query('SELECT pg_advisory_xact_lock(915345, 1)');
    const state=await settings(db);
    const zones=path===main;
    if(b.revision!==(zones?state.zoneRevision:state.revision))return {status:409,error:conflict,state};
    let value;
    try{value=zones?normalize(b.config):pickup.update(state.checkout,b)}
    catch(cause){const e=cause as Error;return {status:422,error:e.message,state}}
    if(!current())return {status:403};
    const key=zones?'delivery_zones':'checkout';
    const values=[key,JSON.stringify(value)];
    const result=await db.query('UPDATE public.settings SET value=$2,updated_at=clock_timestamp() WHERE key=$1',values);
    if(!result.rowCount)await db.query('INSERT INTO public.settings(key,value,updated_at) VALUES($1,$2,clock_timestamp())',values);
    else if(result.rowCount!==1)throw Error('V2_AMBIGUOUS');
    const next=await settings(db);
    if(!current())return {status:403};
    await db.query('COMMIT');
    committed=true;
    return {status:200,state:next};
  }finally{
    if(!committed)await db.query('ROLLBACK');
  }
}

function create(env:NodeJS.ProcessEnv,{connect:provided,geo=require('./logisticsGeo.cts').service(env)}: {connect?:Connect;geo?:Service}={}){
  if(!provided&&database.mode(env)!=='v2')throw Error('V2_TARGET');
  const connect:Connect=provided||(work=>database.connect(env,work));
  const limits=new WeakMap<Session,number[]>();
  function allowed(session: Session){
    const now=Date.now(),times=(limits.get(session)||[]).filter((t: number)=>t>now-60000);
    if(times.length>=80)return false;
    times.push(now);
    limits.set(session,times);
    return true;
  }
  async function handle({path,post,b,nonce,session,send,redirect,suggest,secure,current}:Context){
    const token=session.token;
    const json=(code: number,data: unknown)=>send(code,JSON.stringify(data),'application/json');
    if(post&&path!==main&&path!==checkoutPath){
      if(!allowed(session))return json(429,{error:'Слишком много запросов. Повторите через минуту.'});
      const query=typeof b.query==='string'?b.query.trim():'';
      if(!query||query.length>300)return json(422,{error:'Проверьте адрес.'});
      if(path===main+'/suggest'){
        const response=await suggest({street:query},{interactive:secure,session});
        const suggestions=(response.choices||[]).map(({city,street,hasHouse})=>
          ({label:[city,street].filter(Boolean).join(', '),city,street,hasHouse}));
        return current()?json(200,{suggestions}):send(403);
      }
      const goods=b.goods??0;
      if(!['string','number'].includes(typeof goods)||!/^\d{1,12}(?:[.,]\d{1,2})?$/.test(String(goods)))
        return json(422,{error:'Проверьте сумму товаров.'});
      let zones;
      if(b.config===undefined)zones=(await connect(settings)).zones;
      else try{zones=normalize(b.config)}catch(cause){const e=cause as Error;return json(422,{error:e.message})}
      const result=await geo.check(query,zones,Number(String(goods).replace(',','.')),b.compare===true);
      return current()?json('error' in result&&result.error?422:200,result):send(403);
    }
    const {layout,frame}=page(path,token,nonce);
    const screen=(content:string,code=200)=>current()?send(code,frame(content)):send(403);
    if(path.startsWith(runPath)){
      const params=new URLSearchParams(path.split('?')[1]);
      const day=params.has('day')?params.get('day')||'pending':undefined;
      const warehouse=params.get('warehouse')||undefined,route=params.get('route')||undefined;
      return screen(await connect((db: Db)=>runs.render({db,day,warehouse,route,viewerId:session.identity.id},layout)));
    }
    const {state,status,error}=post?await connect((db: Db)=>save(db,path,b as Fields,current)):{state:await connect(settings),status:200};
    if(status===403||!current())return send(403);
    if(path===checkoutPath){
      if(post&&!error)return redirect(checkoutPath);
      return screen(pickup.render({...state!,token,error,values:status===422?b as Fields:undefined},layout),status);
    }
    const data={config:state!.zones,revision:state!.zoneRevision};
    if(post)return json(status,error?{error}:{ok:true,...data});
    return screen(map.render({...data,token,status:geo.status,nonce},layout));
  }
  let last:{until:number;value:Promise<unknown>}|undefined;
  function probe(desk:object){
    if(!last||last.until<Date.now())last={until:Date.now()+45000,
      value:require('./logisticsCheck.cts').inspect({desk,connect,settings,geo,page})};
    return last.value;
  }
  return {assets,matches,handle,probe,allowed};
}
const api={create,matches};
export type Module=typeof api;
module.exports=api;
