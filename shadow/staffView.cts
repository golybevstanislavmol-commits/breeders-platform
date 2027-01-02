'use strict';
import type { Row, Session, Snapshot, HistoryEntry } from './serverTypes.cts';
const {html,frame,rub,time,staffHeaders,staffOrderRow,staffList}=require('./view.cts').helpers;
const {number,path}=require('./staffOrder.mts');
const {productUrl,thumbProps}=require('./catalogView.mts');
const {parse}=require('./phoneRules.mts');
const {createHash}: typeof import('node:crypto')=require('node:crypto');
const join=(a: (string | false | undefined)[])=>a.filter(Boolean).join(' · ');
// Keep the stable pay code for filters. Only the rendered label carries a balance.
const paymentText=(r: Row): string=>r.payDisplay||r.pay||'';
const phone=(p: string)=>parse(String(p||''))?.display||p;
const day=(v: unknown)=>v?String(v).slice(0,10).split('-').reverse().join('.'):'';
function identityProps(r: Row,href: string,main=false){
 const name=r.name||r.kennel||'Без имени',kennel=r.kennel?.trim();
 const hasKennel=kennel&&kennel.toLowerCase()!==name.trim().toLowerCase();
 return {name,href,main,kennel:hasKennel?kennel:'',note:main?(hasKennel?'':r.role):phone(r.phone)};
}
function headers(kind: string,options: Row={}){
 return staffHeaders({kind,...options});
}
function orderProps(r: Row,{shopper=false,personal=false,repeat=null,snapshot}: { shopper?: boolean; personal?: boolean; repeat?: Row | null; snapshot?: Snapshot }={}){
 const receive=join([r.method,r.due?(r.requested?'На согласовании · ':'')+day(r.due):
   r.shipDate?'Отгрузка '+day(r.shipDate):r.active||r.method?'Дата не указана':'']);
 const noMethod=(r.origin==='archive'||r.entry?.origin==='archive')&&r.payMethod==='Не указан';
 const title=r.title||(r.number?'№ '+r.number:'Без номера');
 const amount=r.pendingPrice&&!r.total?'Цена уточняется':rub(r.total);
 const summary=r.paymentSummary;
 const difference=!r.payDisplay&&summary&&!summary.previous&&summary.paid>0&&summary.due?
   (summary.due<0?'Переплата ':'Остаток ')+rub(Math.abs(summary.due)):'';
 const amountNote=r.pendingPrice?(r.total>0?'Товары с ценой':''):r.provisional?'Без доставки':difference;
 // Only project fields that are visible to the current audience.
 const row={title,path:r.path,date:time(r.date),tone:r.tone,status:r.status,
   receive,address:r.address,warehouse:r.warehouse,payLabel:noMethod?'':r.payLabel,payMethod:noMethod?'':r.payMethod,
   pay:paymentText(r),paid:r.paymentView?r.paymentView.tone==='ok':r.pay==='Оплачен',amount,amountNote};
 if(shopper)return {...row,shopper:true,repeat};
 const staff={...row,shopper:false,action:r.action,ownerOnly:r.ownerOnly,manager:r.manager};
 if(!personal)return {...staff,identity:identityProps(r,r.subject&&'/history/'+r.subject)};
 const first=r.entry.lines[0];
 const product=first&&require('./catalog.cts').ready(snapshot)&&require('./deskRepeat.cts').matcher(snapshot)
   .product(first,r.entry.origin==='archive',true);
 return {...staff,item:{
   href:product?productUrl(r.entry.row?.order?.details?.kind,product.id):null,
   thumbnail:product?thumbProps(product,product.original):null,
   name:first?.name||'Состав не сохранён',more:r.entry.lines.length-1
 }};
}
function order(r: Row,options: Row){
 return staffOrderRow({row:orderProps(r,options)});
}
function clientProps(u: Row,buyer: Row | undefined,showDate: boolean){
 const orders=u.matchedOrders||u.orders.slice(0,1),canOrder=require('./clients.cts').available(u,buyer);
 return {
  identity:identityProps(u,'/history/'+u.subject,true),phone:phone(u.phone),city:u.city,
  orders:orders.map((e: HistoryEntry)=>({href:path(e),number:number(e),date:time(e.date).split(',')[0]})),
  orderCount:u.orders.length,manager:u.manager,
  sales:u.sales.count?{count:u.sales.count,total:rub(u.sales.total),date:showDate?time(u.sales.last).split(',')[0]:''}:null,
  create:canOrder?{href:'/manager/v2-orders/new?subject='+u.subject,pending:buyer!.pending,name:u.name}:null
 };
}
function chips({state:{f},choices}: { state: Row; choices: Row }){
 return Object.entries(f).flatMap(([key,v])=>Array.isArray(v)?
   v.map((id,index)=>({key,index,label:choices[key].get(id)||'Недоступно'})):
   [{key,index:0,label:({from:'С ',to:'По ',due:'Получение '})[key]+day(v)}]);
}
const listKey=(token: string)=>createHash('sha256').update(token||'').digest('hex').slice(0,20);
const listScript=(nonce: string)=>nonce&&require('./uiAssets.mts').scripts('/staffClient.js',nonce);
function list(m: Row & {state: Row; choices: Row},{buyers,session,phoneNonce,status,direct,partial}: { buyers: Map<string,Row>; session: Session; phoneNonce: string; status: Row; direct: Row; partial: boolean }){
 const {state,config,kind,clients,counts,rows,applications,pages,size,total,choices,today,tomorrow}=m;
 const {role,token}=session,admin=role==='admin',title=clients?'Клиенты':'Заказы';
 const showDate=state.tab==='idle'||state.sort==='idle';
 const screen=staffList({
  kind,title,token,listKey:listKey(token),state,config,counts,pages,size,total,choices,today,tomorrow,
  showScope:!!m.mine||state.scope==='mine'||!clients&&!admin,
  partial,sourceError:admin&&status?.source==='error',failed:admin?status?.failed:0,
  missingManager:!clients&&state.scope==='mine'&&!m.mine,live:!!(session.employee??session.identity)?.live,
  chips:chips(m),byNumber:!!rows[0]?.matchedOrders,
  rows:clients?rows.map((r: Row)=>clientProps(r,buyers.get(r.subject),showDate)):rows.map((r: Row)=>orderProps(r)),
  extra:clients?null:{
    controls:require('./historyView.cts').controlsProps({direct},role),admin,
    applications:applications?.map((r: Row)=>({id:r.id,buyer:r.buyer,created:time(r.created)}))||[]
  }
 });
 return frame(title,html`${screen}${listScript(phoneNonce)}`,token,false,role);
}
module.exports={list,headers,order,orderProps,listKey,paymentText};
