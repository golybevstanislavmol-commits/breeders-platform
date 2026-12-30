'use strict';

const {createHash}=require('node:crypto');
const search=require('./catalogSearch');
const {features}=require('./catalogView');
const path='/admin/catalog-filters';
const key='catalog/filters/v1';

// Store just display preferences. Neither the product feed nor the settings
// copied from the first site are changed when an administrator saves.
function restore(snapshot,profiles){
  const saved=profiles?.get(key);
  if(saved)search.configure(snapshot,saved);
}
function revision(rows){
  // A stock refresh must not invalidate an open form. A different set of
  // characteristics or another editor's saved choices must invalidate it.
  const shape=rows.map(r=>[r.key,r.enabled,r.detail,r.highlight,r.canFilter,r.canDetail]);
  return createHash('sha256').update(JSON.stringify(shape)).digest('base64url');
}
function validate(rows,input){
  let data;
  try{data=JSON.parse(input)}catch{return null}
  if(!Array.isArray(data)||data.length!==rows.length)return null;
  const remaining=new Map(rows.map(row=>[row.key,row]));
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
function handle({session,snapshot,profiles,post,b,nonce,send,redirect}){
  if(session.role!=='admin'||session.admin)return send(403);
  if(!profiles||!snapshot?.readOnly||snapshot.stale||!snapshot.products.length)
    return send(503,'Каталог обновляется. Откройте настройки чуть позже.','text/plain');
  const rows=search.settings(snapshot),current=revision(rows);
  function page(code,error){
    const saved=!!session.filtersSaved&&!post;
    delete session.filtersSaved;
    return send(code,require('./filterAdmin').page({token:session.token,rows,revision:current,nonce,saved,error}));
  }
  if(!post)return page(200);
  if(Object.keys(b).some(k=>!['action','revision','token','rows'].includes(k))||
      !['save','reset'].includes(b.action))return send(400);
  if(b.revision!==current)return page(409,'Настройки изменились. Показываем актуальную версию. Проверьте её перед сохранением.');
  const next=b.action==='save'?validate(rows,b.rows):[];
  if(!next)return page(422,'Проверьте порядок и видимость характеристик. Изменения не сохранены.');
  // Keep the visibility of temporarily missing features on their return.
  const active=new Set(rows.map(row=>row.key));
  const missing=(profiles.get(key)||[]).filter(row=>!active.has(row.key));
  profiles.set(key,b.action==='reset'?null:next.concat(missing));
  search.configure(snapshot,next);
  session.filtersSaved=true;
  return redirect(path);
}

function detailRows(snapshot,product){
  const rows=search.settings(snapshot);
  const order=new Map(rows.map((r,i)=>[r.key,{...r,index:i}]));
  const result=[];
  for(const [label,value] of features(product)){
    const pref=order.get(search.featureKey(label));
    if(!label.trim()||!value.trim()||pref&&!pref.detail)continue;
    result.push({label,value,highlight:!!pref?.highlight,index:pref?.index??rows.length});
  }
  return result.sort((a,b)=>a.index-b.index);
}

module.exports={path,restore,handle,detailRows};
