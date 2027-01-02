'use strict';
import type { Row, Session, Client, HistoryIndex, HistoryEntry } from './serverTypes.cts';
// Only staff-visible entries can participate in counts, search or pagination.
const orders=require('./staffOrder.mts');
const assignment=require('./staffAssignment.mts');
const roles=require('./roles.mts');
const {draftEntry}=require('./staffHistory.cts');
const {stats}=require('./history.cts');
const collator=new Intl.Collator('ru',{sensitivity:'base',numeric:true});
const cmp=(a: string,b: string)=>collator.compare(a||'',b||'');
const ms=(d: Date | string)=>Date.parse(d as string)||0;
const dateKey=(d: Date | string)=>ms(d)?new Date(ms(d)+10800000).toISOString().slice(0,10):'';
const isoDay=(v: unknown)=>typeof v==='string'&&/^\d{4}-\d\d-\d\d$/.test(v)&&dateKey(v)===v;
const unknown='Не указан';
const models=new WeakMap();
const clientStats=new WeakMap();
// Each published history generation owns one stable ordering. Never cache
// staff queries, choices from local drafts, or a user's selected scope.
const recentOrders=new WeakMap();
const noManager='Без ответственного';
const definitions: Row={
 orders:{
  sorts:{recent:'Сначала новые',old:'Сначала старые',due:'По дате получения',high:'Сначала дороже',low:'Сначала дешевле'},
  tabs:{all:'Все',active:'В работе',alert:'Требуют внимания'},
  facets:{status:'Статус',payMethod:'Способ оплаты',pay:'Статус оплаты',method:'Получение',warehouse:'Склад',owner:'Менеджер заказа'}
 },
 clients:{
  sorts:{recent:'Последний заказ',name:'По имени А–Я',idle:'Давно не покупали',count:'Больше покупок',high:'Сумма покупок ↓'},
  tabs:{all:'Все',idle:'Без покупок 30+ дней',empty:'Без заказов'},
  facets:{role:'Тип клиента',city:'Город',owner:'Ответственный за клиента'}
 }
};
function read(body: Row,kind: string,defaultScope='all'){
 const config=definitions[kind];
 const {sort='recent',tab='all',scope=defaultScope,q='',filters='{}'}=body||{},page=Number(body?.page??1);
 if(!Object.hasOwn(config.sorts,sort)||!Object.hasOwn(config.tabs,tab)||!['all','mine'].includes(scope)||
    typeof q!=='string'||q.length>120||q.includes('\0')||!Number.isSafeInteger(page)||page<1||page>1000000||filters.length>6500)return null;
 let f;
 try{f=JSON.parse(filters)}catch{return null}
 if(!f||Array.isArray(f)||typeof f!=='object')return null;
 for(const [key,arr] of Object.entries(f)){
   if(Object.hasOwn(config.facets,key)){
     if(!Array.isArray(arr)||arr.length>60||arr.some(v=>typeof v!=='string'||!v||v.length>300||v.includes('\0')))return null;
   }else if(kind!=='orders'||!['due','from','to'].includes(key)||!isoDay(arr))return null;
 }
 if(f.from&&f.to&&f.from>f.to)return null;
 if(scope==='mine')delete f.owner;
 return {sort,tab,scope,q:q.trim(),page,f};
}
// A bank reading can arrive or expire independently of the published history.
const livePayment=(e: Row)=>(e.origin==='site'||e.origin==='v2')&&e.row?.order?.details?.payment==='online';
function project(e: Row,index: HistoryIndex,role: string){
 let p=models.get(e);
 if(!p){
  p=orders.project(e,index);
  Object.assign(p,{owner:p.owner||noManager,day:dateKey(p.date),created:ms(p.date)});
  if(!livePayment(e))models.set(e,p);
 }
 return role==='admin'?p:orders.operationalView(p);
}
function person(u: Client,index: HistoryIndex){
 if(!clientStats.has(u)){
   const who=assignment.client(index,u),sales=stats(u.orders);
   const role=u.role==='breeder'?'Заводчик':u.role==='owner'?'Владелец питомца':u.guest?'Контакт':unknown;
   clientStats.set(u,{...u,role,owner:who?.key||noManager,manager:who?.name||'',sales,
     created:ms(u.orders[0]?.date),lastBuy:ms(sales.last),name:u.name||u.kennel||'Без имени'});
 }
 return clientStats.get(u);
}
const sortBy: Row={
 orders:{
  recent:(a: Row,b: Row)=>b.created-a.created,old:(a: Row,b: Row)=>a.created-b.created,
  due:(a: Row,b: Row)=>Number(b.active)-Number(a.active)||cmp(a.due||'9999',b.due||'9999'),
  low:(a: Row,b: Row)=>(a.total??Infinity)-(b.total??Infinity),high:(a: Row,b: Row)=>(b.total??-1)-(a.total??-1)
 },
 clients:{
  recent:(a: Row,b: Row)=>b.created-a.created,name:(a: Row,b: Row)=>cmp(a.name,b.name),
  idle:(a: Row,b: Row)=>(a.lastBuy||Infinity)-(b.lastBuy||Infinity),
  count:(a: Row,b: Row)=>b.sales.count-a.sales.count,high:(a: Row,b: Row)=>b.sales.total-a.sales.total
 }
};
const newest=(a: Row,b: Row)=>b.created-a.created||cmp(b.number,a.number)||cmp(a.path,b.path);
function queue(index: HistoryIndex,trials: Row[],role: string){
 const applications=[],drafts=[],seen=new Set();
 for(const r of trials||[]){
  if(!roles.visible(r,role)||!r.id||seen.has(r.id))continue;
  seen.add(r.id);
  // The storage flag "draft" is reserved for applications without prices.
  if(r.draft)applications.push(r);
  else if(!index.byId?.has('d-'+r.id))drafts.push(draftEntry(index,r));
 }
 return {rows:drafts.length?index.visible.concat(drafts):index.visible,applications};
}
function select({kind,index,people,session,state,trials,now=Date.now(),mine=assignment.current(index,session)}: { kind: string; index: HistoryIndex; people: Client[]; session: Session; state: Row; trials: Row[]; now?: number; mine?: Row }){
 const clients=kind==='clients',config=definitions[kind];
 const {q,f,scope,sort,tab}=state;
 const today=dateKey(new Date(now)),tomorrow=dateKey(new Date(now+86400000));
 const cut=Date.parse(today)-30*86400000;
 const tabs: Record<string, (r: Row) => boolean>=clients?{all:()=>true,idle:(r: Row)=>!!r.lastBuy&&Date.parse(dateKey(r.sales.last))<=cut,empty:(r: Row)=>!r.orders.length}:
   {all:()=>true,active:(r: Row)=>r.active,alert:(r: Row)=>!!r.action||!!r.pendingPrice};
 const choices=Object.fromEntries(Object.keys(config.facets).map(key=>[key,new Map()]));
 const keys=Object.keys(choices),tabKeys=Object.keys(tabs),counts=Object.fromEntries(tabKeys.map(k=>[k,0]));
 const filters=keys.filter(k=>f[k]?.length);
 let hits=[];
 const {rows,applications}=clients?{rows:people}:queue(index,trials,session.role);
 const recent=!clients&&sort==='recent'&&!q;
 const all=recent&&scope==='all'&&tab==='all'&&!Object.keys(f).length;
 function describe(r: Row){
  for(const k of keys){
   const v=String(r[k]||unknown);
   if(!choices[k]!.has(v))choices[k]!.set(v,k==='owner'?(r.manager||(v===noManager?noManager:'Менеджер без имени')):v);
  }
 }
 function count(r: Row){
  for(const key of tabKeys)if(tabs[key]!(r))counts[key]!++;
 }
 let initial=0;
 if(all){
  let byRole=recentOrders.get(index);
  if(!byRole)recentOrders.set(index,byRole=new Map());
  const saved=byRole.get(session.role);
  initial=index.visible.length;
  // Payment updates affect facets and alerts, but never the sort key.
  // Reuse the ordering and the counts of unchanged entries only.
  let refresh:number[];
  if(saved&&saved.source===index.visible&&saved.hits.length===initial){
   refresh=saved.refresh;
   hits=refresh.length?saved.hits.slice():saved.hits;
   for(const i of refresh)hits[i]=project(hits[i].entry,index,session.role);
   for(const k of keys)choices[k]=new Map(saved.choices[k]);
   Object.assign(counts,saved.counts);
  }else{
   refresh=[];
   for(const e of index.visible)hits.push(project(e,index,session.role));
   hits.sort(newest);
   for(const [i,r] of hits.entries()){
    if(livePayment(r.entry))refresh.push(i);
    else {describe(r);count(r)}
   }
   byRole.set(session.role,{source:index.visible,hits,refresh,counts:{...counts},
     choices:Object.fromEntries(keys.map(k=>[k,new Map(choices[k])]))});
  }
  for(const i of refresh){describe(hits[i]);count(hits[i])}
  if(rows.length>initial)hits=hits.slice();
 }
 const query=q&&/\d|[a-f]{8}/i.test(q)?orders.numberQuery(q):null;
 const exact=query?new Set((clients?index.visible:rows).filter((e: Row)=>orders.byNumber(e,query))):null;
 const onlyNumber=exact?.size||/^(?:заказ\s*[№#]|[№#]|(?:00)?ут-)/iu.test(q);
 const found=clients&&q&&!onlyNumber?new Set(index.matchPeople(q,people)):null;
 for(let i=initial;i<rows.length;i++){
  const row=rows[i]!;
  let r=clients?person(row as Client,index):project(row,index,session.role);
  describe(r);
  if(scope==='mine'&&(!mine||mine.key!==r.owner))continue;
  if(q){
   if(onlyNumber){
    if(clients){
      // A site number and a 1C number can match different orders of the
      // same customer. Keep every visible match, never mutate clientStats.
      const matchedOrders=row.orders.filter((e: HistoryEntry)=>exact?.has(e));
      if(!matchedOrders.length)continue;
      r={...r,matchedOrders};
    }else if(!exact?.has(row))continue;
   }else if(clients?!found!.has(row):!orders.matches(r,q))continue;
  }
  if(filters.some(k=>!f[k].includes(String(r[k]||unknown))))continue;
  if(f.from&&r.day<f.from||f.to&&(!r.day||r.day>f.to)||f.due&&r.due!==f.due)continue;
  count(r);
  if(tabs[tab]!(r))hits.push(r);
 }
 const compare=sortBy[kind][sort];
 if(!all||rows.length>initial)hits.sort((a: Row,b: Row)=>compare(a,b)||(clients?cmp(a.name,b.name)||cmp(a.subject,b.subject):
   newest(a,b)));
 const size=clients?25:30,pages=Math.ceil(hits.length/size),page=Math.min(state.page,pages||1);
 return {config,kind,state:{...state,page},counts,choices,today,tomorrow,mine,clients,pages,size,total:hits.length,applications,
  rows:hits.slice((page-1)*size,page*size)};
}


async function handle(opts: Row){
 const {kind,index,session,post,b,send,current,clientFor,orderCards}=opts;
 if(!roles.staff(session.role))return send(403);
 const mine=kind==='orders'?assignment.orderViewer(index,session,opts.store):assignment.current(index,session);
 const personal=kind==='orders'&&roles.manager(session.role)&&!opts.teamOrders;
 const {employee}=opts;
 if(employee!=null&&(kind!=='clients'||post||session.role!=='admin'||session.admin))return send(403);
 const criteria=employee==null?null:{filters:JSON.stringify({owner:['u'+employee]})};
 const state=read(post?{...b,tab:b.pick??b.tab}:criteria,kind,personal?'mine':'all');
 if(!state)return send(422);
 if(!index){
  const {reactScreen,frame}=require('./view.cts').helpers;
  const title=kind==='orders'?'Заказы':'Клиенты';
  return send(503,frame(title,reactScreen('staffNotice',{screen:'loading',title,
    message:'Обновляем данные. Попробуйте снова через минуту.'}),session.token,false,session.role));
 }
 const people=kind==='clients'&&require('./clients.cts').directory(index);
 const model=select({kind,index,people,session,state,trials:opts.trials,mine});
 if(employee!=null&&!model.choices.owner!.has('u'+employee)){
   const manager=index.managers?.get(Number(employee));
   model.choices.owner!.set('u'+employee,manager?.name||'Сотрудник № '+employee);
 }
 if(post&&b.preview==='count')return send(200,JSON.stringify({total:model.total}),'application/json');
 const buyers=new Map();
 if(people&&clientFor&&model.rows.length){
  try{
   const subjects=model.rows.map((u: Row)=>u.subject);
   const cards=orderCards?await orderCards(subjects):await Promise.all(subjects.map((key: string)=>clientFor(key)));
   for(const card of cards)if(card)buyers.set(card.profileSubject||card.subject,card);
  }catch{/* Keep history readable, with creation unavailable until verified. */}
  if(current&&!current())return send(409);
 }
 return send(200,require('./staffView.cts').list(model,{...opts,buyers,direct:index.direct}));
}
module.exports={select,read,project,dateKey,handle,queue,newest,livePayment};
