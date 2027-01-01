'use strict';
import type { Row, Profiles, Snapshot, Handler } from './serverTypes.cts';

const {createHash}: typeof import('node:crypto')=require('node:crypto');
const search=require('./catalogSearch.cts');
const path='/admin/catalog-filters';
const key='catalog/filters/v1';

// Store just display preferences. Neither the product feed nor the settings
// copied from the first site are changed when an administrator saves.
function restore(snapshot: Snapshot,profiles: Profiles){
  const saved=profiles?.get(key);
  if(saved)search.configure(snapshot,saved);
}
function revision(rows: Row[]){
  // A stock refresh must not invalidate an open form. A different set of
  // characteristics or another editor's saved choices must invalidate it.
  const shape=rows.map((r: Row)=>[r.key,r.enabled,r.detail,r.highlight,r.canFilter,r.canDetail]);
  return createHash('sha256').update(JSON.stringify(shape)).digest('base64url');
}
function validate(rows: Row[],input: string | undefined){
  let data;
  try{data=JSON.parse(input||'')}catch{return null}
  if(!Array.isArray(data)||data.length!==rows.length)return null;
  const remaining=new Map<string, Row>(rows.map((row: Row)=>[row.key,row]));
  const out=[];
  for(const item of data){
    const row=remaining.get(item?.key);
    if(!row||Object.keys(item).length!==4)return null;
    const {key,enabled,highlight,detail}=item;
    if([enabled,highlight,detail].some(v=>typeof v!=='boolean')||
        !row.canFilter&&enabled||!row.canDetail&&detail||highlight&&!enabled&&!detail)return null;
    remaining.delete(key);
    out.push({key,enabled,highlight,detail});
  }
  return out;
}
function handle({session,snapshot,profiles,post,b,nonce,send,redirect}: Handler & { snapshot: Snapshot; profiles: Profiles; nonce: string }){
  if(session.role!=='admin'||session.admin)return send(403);
  if(!profiles||!snapshot?.readOnly||snapshot.stale||!snapshot.products.length)
    return send(503,'Каталог обновляется. Откройте настройки чуть позже.','text/plain');
  const rows=search.settings(snapshot),current=revision(rows);
  function page(code: number,error?: string){
    const saved=!!session.filtersSaved&&!post;
    delete session.filtersSaved;
    return send(code,require('./filterAdmin.cts').page({token:session.token,rows,revision:current,nonce,saved,error}));
  }
  if(!post)return page(200);
  if(Object.keys(b).some(k=>!['action','revision','token','rows'].includes(k))||
      !['save','reset'].includes(b.action!))return send(400);
  if(b.revision!==current)return page(409,'Настройки изменились. Показываем актуальную версию. Проверьте её перед сохранением.');
  const next=b.action==='save'?validate(rows,b.rows):[];
  if(!next)return page(422,'Проверьте порядок и видимость характеристик. Изменения не сохранены.');
  // Keep the visibility of temporarily missing features on their return.
  const active=new Set(rows.map((row: Row)=>row.key));
  const missing=(profiles.get(key)||[]).filter((row: Row)=>!active.has(row.key));
  profiles.set(key,b.action==='reset'?null:next.concat(missing));
  search.configure(snapshot,next);
  session.filtersSaved=true;
  return redirect(path);
}

function detailRows(snapshot: Snapshot,product: Row){
  const rows=search.settings(snapshot);
  const order=new Map<string, Row>(rows.map((r: Row,i: number)=>[r.key,{...r,index:i}]));
  const result=[];
  for(const [label,value] of search.detailFeatures(snapshot,product)){
    const pref=order.get(search.detailKey(snapshot,label));
    if(!label.trim()||!value.trim()||pref&&!pref.detail)continue;
    result.push({label,value,highlight:!!pref?.highlight,index:pref?.index??rows.length});
  }
  return result.sort((a,b)=>a.index-b.index);
}

module.exports={path,restore,handle,detailRows};
