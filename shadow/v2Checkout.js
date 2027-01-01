'use strict';
const {normalize}=require('./access');
const base='/manager/v2-orders';
const {html,rub}=require('../src/html');
const {readFileSync}=require('node:fs');

const assets=new Map(['deskLots.css','style.css','club.css','deskForm.css','deliveryCheckout.css'].map(file=>
  [file==='style.css'?'/v2Base.css':'/'+file,{body:readFileSync(__dirname+'/../public/'+file,'utf8'),
    type:'text/css'}]));

const ui = require('./uiAssets');
assets.set('/uiRuntime.js', {type:'text/javascript', body:ui.read('runtime')});
assets.set('/deskForm.js', {type:'text/javascript', body:ui.read('desk')});
assets.set('/deskDraft.js', {type:'text/javascript', body:ui.read('deskDraft')});
assets.set('/deskFilters.js', {type:'text/javascript', body:ui.read('deskFilters')});
assets.set('/deskNotes.js', {type:'text/javascript', body:ui.read('deskNotes')});
assets.set('/deskAddress.js', {type:'text/javascript', body:ui.read('address')});
assets.set('/deliveryCheckout.js', {type:'text/javascript', body:ui.read('delivery')});

// The shared planner and the sole V2 controller run in a private closure.
assets.set('/deskLots.js',{type:'text/javascript',body:`(() => {
  'use strict';
  ${require('./deskPlan').browser}
  ${ui.read('deskSeries')}
})();`});
assets.set('/deskTheme.css',{body:readFileSync(__dirname+'/deskTheme.css','utf8')+'\n'+
  readFileSync(__dirname+'/actingView.css','utf8'),type:'text/css'});
assets.set('/deskTheme.js',{body:ui.read('deskTheme'),type:'text/javascript'});
assets.set('/deskPhone.js',{body:ui.read('phone'),type:'text/javascript'});

function buyerOf(row){
  const u=row?.related?.buyer,o=row?.order;
  if(!u||row.removed||u.stopped||u.unavailable||!Number.isSafeInteger(u.id)||u.id<1||
     u.id!==o?.user_id||!normalize(u.phone)||(!u.name&&!u.desk_guest))return null;
  return {id:u.id,name:u.name||'',phone:normalize(u.phone),city:u.city,kind:o.details?.kind==='owner'?'owner':'breeder',
    ...(u.desk_guest&&{guest:true})};
}
// Restrict intercom access to the selected buyer's address book. The
// customer directory, previews and generic checkout hints omit it.
function priorAddresses(row,buyer,desk=false){
  const o=row?.order,d=o?.details;
  if(!d||!buyer||buyer.guest||row.related?.buyer?.stopped||o.status!=='delivered'||o.created_by||o.user_id!==buyer.id||
     !['delivery','courier'].includes(d.method)||d.for_other||d.recipientOther)return [];
  if([d.recipientPhone,d.phone,d.buyer_phone].some(p=>p&&normalize(p)!==buyer.phone))return [];
  const a=d.method==='courier'?d.addr:d;
  if(!a?.city||!a.street)return [];
  const address={label:'Из заказа № '+row.id};
  for(const [key,max] of Object.entries({city:120,street:300,flat:40,entrance:40,floor:20})){
    const v=a[key]??'';
    if(typeof v!=='string'||v.length>max||v.includes('\0'))return [];
    address[key]=v.trim();
  }
  if(desk&&typeof a.intercom==='string'&&a.intercom.length<=20&&!/[\x00-\x1f]/.test(a.intercom))
    address.intercom=a.intercom.trim();
  return address.city&&address.street?[address]:[];
}
function pathFor(row){
  const buyer=buyerOf(row);
  return buyer?base+'/create/'+buyer.id+'?from='+row.id:null;
}
const screen=props=>require('./view').helpers.reactScreen('deskScreen',props);
function layout(content,role){
  const {header,favicon,html:fragment}=require('./view').helpers;
  const shell=role&&require('./roles').staff(role);
  return require('./dist/server.cjs').layout({
    title:'Заказ менеджера',active:'create',pageClass:'iam shadow-desk',mainClass:'iam-page wrap',
    head:fragment`${favicon}${screen({screen:'styles'})}`,
    header:shell?header(role,'create'):screen({screen:'back'}),
    content,footer:require('./privacy').footer()
  });
}
function frame(content,role,token,working=false,editor){
  // The shared template also serves the old site. V2 already registers the
  // phone conflict check and price parser with the React buyer picker. The
  // address and single-line entry fields mount from a single React script.
  const form=String(html`${content}`)
    .replace(/<script defer src="\/checkoutAddress\.js\?v=\d+"><\/script>/g,'')
    .replace(/<script src="\/(?:deskBuyerLookup|deskPrice)\.js\?v=\d+" defer><\/script>/g,'');
  return layout(screen({screen:'form',form:{content:form},working,editor}),role);
}
function receipt(order,role,token,edit,index,snapshot){
  if(order.draft)return layout(screen({screen:'pending',buyer:order.buyer,phone:order.phone,items:order.items,
    base,repeat:base+'/new?repeat='+order.id}),role);
  return draftReceipt(order,role,token,edit,index,snapshot);
}
function draftReceipt(order,role,token,edit,index,snapshot){
  const {frame}=require('./view').helpers,card=require('./orderCard');
  const entry=require('./staffHistory').draftEntry(index,order),d=entry.row.order.details;
  const p=require('./staffOrder').project(entry,index),hidden=!!entry.row.related.buyer.unavailable;
  const canRepeat=edit?.canRepeat??require('./orderActions').canRepeat(order.items);
  const available=!hidden&&!!order.buyerSubject;
  const actions=screen({screen:'actions',base,edit:available&&!edit?base+'/new?edit='+order.id:undefined,
    repeat:available&&canRepeat?card.repeatUrl(order.id):undefined});
  const notices=screen({screen:'notices',version:order.version,
    previous:order.version>1&&!order.shopPricing?rub(order.previousTotal):undefined,
    routing:role==='admin'?d.routingNotice:undefined});
  const body=card.render({...p,address:d.address||p.address},{
    title:order.shopPricing?'Заказ № '+require('./priceOrders').number(order):'Черновик заказа сохранён',staff:true,admin:role==='admin',snapshot,actions,notices,edit:!hidden&&edit,token,unavailable:hidden,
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
  const {place,preflight}=require('./checkoutQuote');
  return {place,preflight,verify:preflight,close(){}};
}
module.exports={frame,checkout,assets,receipt,buyerOf,priorAddresses,pathFor,base};
