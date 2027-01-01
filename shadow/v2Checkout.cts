'use strict';
import type { Address, AddressKey, OrderRecord, Snapshot } from './v2Types.cts';
import type { Markup } from './uiAssets.mts';
import type { StaffRole } from './roles.mts';

type Row={
  id:number|string;removed?:boolean;
  related?:{buyer?:{id:number;stopped?:boolean;unavailable?:boolean;name?:string;phone?:string;city?:string;desk_guest?:boolean}};
  order:{user_id:number;status:string;created_by?:number|null;details?:Address&{
    method:string;kind?:string;for_other?:boolean;recipientOther?:boolean;
    recipientPhone?:string;phone?:string;buyer_phone?:string;addr?:Address;
  }};
};
type Edit={canRepeat?:boolean};
type Index={cards:ReadonlyMap<number,unknown>};

const {normalize}:typeof import('./access.mts')=require('./access.mts');
const base='/manager/v2-orders';
const {rub}=require('../src/html');
const {readFileSync}:typeof import('node:fs')=require('node:fs');

const assets=new Map(['deskLots.css','style.css','club.css','deskForm.css','deliveryCheckout.css'].map(file=>
  [file==='style.css'?'/v2Base.css':'/'+file,{body:readFileSync(__dirname+'/../public/'+file,'utf8'),
    type:'text/css'}]));

const ui:typeof import('./uiAssets.mts') = require('./uiAssets.mts');
assets.set('/uiRuntime.js', {type:'text/javascript', body:ui.read('runtime')});
assets.set('/deskForm.js', {type:'text/javascript', body:ui.read('desk')});
assets.set('/deskDraft.js', {type:'text/javascript', body:ui.read('deskDraft')});
assets.set('/deskFilters.js', {type:'text/javascript', body:ui.read('deskFilters')});
assets.set('/deskNotes.js', {type:'text/javascript', body:ui.read('deskNotes')});
assets.set('/deskAddress.js', {type:'text/javascript', body:ui.read('address')});
assets.set('/deliveryCheckout.js', {type:'text/javascript', body:ui.read('delivery')});

assets.set('/deskLots.js',{type:'text/javascript',body:ui.read('deskSeries')});
assets.set('/deskTheme.css',{body:readFileSync(__dirname+'/deskTheme.css','utf8')+'\n'+
  readFileSync(__dirname+'/actingView.css','utf8'),type:'text/css'});
assets.set('/deskTheme.js',{body:ui.read('deskTheme'),type:'text/javascript'});
assets.set('/deskPhone.js',{body:ui.read('phone'),type:'text/javascript'});

function buyerOf(row:Row){
  const u=row?.related?.buyer,o=row?.order;
  if(!u||row.removed||u.stopped||u.unavailable||!Number.isSafeInteger(u.id)||u.id<1||
     u.id!==o?.user_id||!normalize(u.phone)||(!u.name&&!u.desk_guest))return null;
  return {id:u.id,name:u.name||'',phone:normalize(u.phone),city:u.city,kind:o.details?.kind==='owner'?'owner':'breeder',
    ...(u.desk_guest&&{guest:true})};
}
// Restrict intercom access to the selected buyer's address book. The
// customer directory, previews and generic checkout hints omit it.
function priorAddresses(row:Row,buyer:ReturnType<typeof buyerOf>,desk=false){
  const o=row?.order,d=o?.details;
  if(!d||!buyer||buyer.guest||row.related?.buyer?.stopped||o.status!=='delivered'||o.created_by||o.user_id!==buyer.id||
     !['delivery','courier'].includes(d.method)||d.for_other||d.recipientOther)return [];
  if([d.recipientPhone,d.phone,d.buyer_phone].some(p=>p&&normalize(p)!==buyer.phone))return [];
  const a=d.method==='courier'?d.addr:d;
  if(!a?.city||!a.street)return [];
  const address:Address&{label:string}={label:'Из заказа № '+row.id};
  for(const [key,max] of Object.entries({city:120,street:300,flat:40,entrance:40,floor:20}) as [AddressKey,number][]){
    const v=a[key]??'';
    if(typeof v!=='string'||v.length>max||v.includes('\0'))return [];
    address[key]=v.trim();
  }
  if(desk&&typeof a.intercom==='string'&&a.intercom.length<=20&&!/[\x00-\x1f]/.test(a.intercom))
    address.intercom=a.intercom.trim();
  return address.city&&address.street?[address]:[];
}
function pathFor(row:Row){
  const buyer=buyerOf(row);
  return buyer?base+'/create/'+buyer.id+'?from='+row.id:null;
}
const screen=(props:Record<string,unknown>):Markup=>require('./view.cts').helpers.reactScreen('deskScreen',props);
function layout(content:Markup,role?:StaffRole):string{
  const {header,favicon,html:fragment}=require('./view.cts').helpers;
  const shell=role&&require('./roles.mts').staff(role);
  return require('./dist/server.cjs').layout({
    title:'Заказ менеджера',active:'create',pageClass:'iam shadow-desk',mainClass:'iam-page wrap',
    head:fragment`${favicon}${screen({screen:'styles'})}`,
    header:shell?header(role,'create'):screen({screen:'back'}),
    content,footer:require('./privacy.cts').footer()
  });
}
function frame(props:Record<string,unknown>,role?:StaffRole){
  return layout(screen({...props,base,screen:'form'}),role);
}
function receipt(order:OrderRecord,role:StaffRole,token:string,edit?:Edit|null,index?:Index,snapshot?:Snapshot){
  if(order.draft)return layout(screen({screen:'pending',buyer:order.buyer,phone:order.phone,items:order.items,
    base,repeat:base+'/new?repeat='+order.id}),role);
  return draftReceipt(order,role,token,edit,index,snapshot);
}
function draftReceipt(order:OrderRecord,role:StaffRole,token:string,edit?:Edit|null,index?:Index,snapshot?:Snapshot):string{
  const {frame}=require('./view.cts').helpers,card=require('./orderCard.cts');
  const entry=require('./staffHistory.cts').draftEntry(index,order),d=entry.row.order.details;
  const p=require('./staffOrder.mts').project(entry,index),hidden=!!entry.row.related.buyer.unavailable;
  const canRepeat=edit?.canRepeat??require('./orderActions.mts').canRepeat(order.items);
  const available=!hidden&&!!order.buyerSubject;
  const actions=screen({screen:'actions',base,edit:available&&!edit?base+'/new?edit='+order.id:undefined,
    repeat:available&&canRepeat?card.repeatUrl(order.id):undefined});
  const notices=screen({screen:'notices',version:order.version,
    previous:order.version!>1&&!order.shopPricing?rub(order.previousTotal):undefined,
    routing:role==='admin'?d.routingNotice:undefined});
  const body=card.render({...p,address:d.address||p.address},{
    title:order.shopPricing?'Заказ № '+require('./priceOrders.cts').number(order):'Черновик заказа сохранён',staff:true,admin:role==='admin',snapshot,actions,notices,edit:!hidden&&edit,token,unavailable:hidden,
    items:order.items.map(i=>({...i,seriesText:i.stockUnknown?'Остаток не проверен':d.orderWarehouse&&
      (i.seriesChoice?.map(l=>l.label+' × '+l.packs).join(', ')||'Автоподбор серий')})),
    delivery:[['Получатель',d.recipientName],['Телефон получателя',d.recipientPhone],
      ['Связь',require('../src/services/v2/ship').contactsList[d.contact]],['Время',d.interval],
      ['Желаемый день',d.desiredDate]],
    processing:[['Подразделение 1С',d.divisionName],['Маршрут',d.route]],instructions:d.onecNotes,
    goods:d.gross,fee:d.feeCents
  });
  return frame('Карточка заказа',body,token,false,role,0,'orders');
}
function checkout(){
  const {place,preflight}:typeof import('./checkoutQuote.mts')=require('./checkoutQuote.mts');
  return {place,preflight,verify:preflight,close(){}};
}
const api={layout,frame,checkout,assets,receipt,buyerOf,priorAddresses,pathFor,base};
export type Module=typeof api;
module.exports=api;
