'use strict';
const {Worker}=require('node:worker_threads');
const {randomBytes}=require('node:crypto');
const {forCheckout}=require('./catalog');
const {normalize}=require('./access');
const base='/manager/v2-orders';
const {html,raw,rub}=require('../src/html');
const {readFileSync}=require('node:fs');

const assets=new Map(['deskLots.css','deskLots.js','checkoutAddress.js','deskNotes.js','deskBuyerLookup.js','deskForm.js','deskDraft.js',
  'style.css','club.css','deskForm.css','deskAddress.js','deliveryCheckout.js','deliveryCheckout.css','v2Address.js','deskPrice.js','deskFilters.js','v2DeskPicker.js','v2Ord.css','v2Ord.js','v2Ship.js'].map(file=>
  [file==='style.css'?'/v2Base.css':'/'+file,{body:readFileSync(__dirname+'/../public/'+file,'utf8'),
    type:file.endsWith('.css')?'text/css':'text/javascript'}]));

// Use the same integer arithmetic in the manager picker and on the server.
assets.get('/deskPrice.js').body+='\ndeskPrice.reduce = '+require('./discountPrice').reduce.toString()+';\n';

// The browser and server use the exact same pack/lot planner. Load the
// CommonJS branch of the shared file inside a private closure. Only the
// shadow dialog supports explicit partial allocations without a reservation.
const sharedLots=assets.get('/deskLots.js');
sharedLots.body=`(() => {
  const module={exports:{}};
  ${sharedLots.body}
  const {planRows}=module.exports;
  ${readFileSync(__dirname+'/deskSeries.js','utf8')}
})();`;
assets.set('/deskTheme.css',{body:readFileSync(__dirname+'/deskTheme.css','utf8')+'\n'+
  readFileSync(__dirname+'/actingView.css','utf8'),type:'text/css'});
assets.set('/deskTheme.js',{body:readFileSync(__dirname+'/deskTheme.js','utf8'),type:'text/javascript'});
assets.set('/deskPhone.js',{body:readFileSync(__dirname+'/deskPhone.js','utf8'),type:'text/javascript'});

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
function layout(content,role,token){
  const {header,favicon}=require('./view').helpers;
  const shell=role&&require('./roles').staff(role);
  return String(html`<!doctype html><html lang="ru"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
    <meta name="robots" content="noindex,nofollow"><meta name="referrer" content="same-origin">
    <title>Заказ менеджера · ЛигаЛап</title>${raw(favicon.content)}
    <link rel="stylesheet" href="/v2Base.css"><link rel="stylesheet" href="/club.css">
    <link rel="stylesheet" href="/v2Ord.css"><link rel="stylesheet" href="/shadow-shell.css?v=4">
    <link rel="stylesheet" href="/deskTheme.css?v=3"></head>
    <body class="iam shadow-desk">
    ${shell?raw(header(role,token,'create').content):html`<a class="desk-back" href="/">К заказам</a>`}
    <main class="iam-page wrap" id="content">
    ${content}</main>${raw(require('./privacy').footer().content)}
    </body></html>`);
}
function frame(content,role,token,working=false){
  return layout(working?content:html`<p class="desk-safety">Заказ сохранится как черновик и не поступит в обработку.</p>${content}`,role,token);
}
function receipt(order,role,token,edit,index,snapshot){
  if(order.draft)return layout(html`<section class="panel"><h1 class="h1">Черновик заявки сохранён</h1>
    <p>Заказ не передан в обработку.</p>
    <p>${order.buyer} · ${order.phone}</p><p>Цены рассчитаются после одобрения клиента.</p>
    ${order.items.map(i=>html`<p>${i.name} · ${i.pack} · арт. ${i.sku} · ${i.qty} шт.</p>`)}
    <a href="${base}/new?repeat=${order.id}">Оформить после одобрения</a> · <a href="${base}">Создать заказ</a></section>`,role,token);
  return draftReceipt(order,role,token,edit,index,snapshot);
}
function draftReceipt(order,role,token,edit,index,snapshot){
  const {html,frame}=require('./view').helpers,card=require('./orderCard');
  const entry=require('./staffHistory').draftEntry(index,order),d=entry.row.order.details;
  const p=require('./staffOrder').project(entry,index),hidden=!!entry.row.related.buyer.unavailable;
  const canRepeat=edit?.canRepeat??require('./orderActions').canRepeat(order.items);
  const actions=html`${!hidden&&order.buyerSubject&&html`${!edit&&html`<a href="${base}/new?edit=${order.id}">Изменить черновик</a>`}
    ${canRepeat&&card.repeat(order.id)}`}<a href="${base}">Создать ещё заказ</a>`;
  const notices=html`<p>Заказ не передан в обработку.</p>
    ${order.version>1&&!order.shopPricing&&html`<p>Версия ${order.version} · Прежняя сумма ${rub(order.previousTotal)}</p>`}
    ${role==='admin'&&d.routingNotice&&html`<p role="status">${d.routingNotice} Подразделение не подтверждено.</p>`}`;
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
  let worker,stamp,timer,seq=0,probe;
  const pending=new Map();
  function close(){
    clearTimeout(timer);
    for(const job of pending.values())job.reject(Error('checkout_unavailable'));
    pending.clear();
    const old=worker;worker=null;stamp=null;
    return old?.terminate();
  }
  function request(snapshot,input){
    if(pending.size>=6)throw Error('busy');
    const data=forCheckout(snapshot);
    if(!worker){
      const w=worker=new Worker(__dirname+'/v2Worker.js',{
        env:{NODE_ENV:'production',SESSION_SECRET:randomBytes(32).toString('base64url')}
      });
      w.on('message',({id,value,error})=>{
        if(worker!==w||!pending.has(id))return;
        const job=pending.get(id);pending.delete(id);
        if(error){stamp=null;job.reject(Error(error))}
        else job.resolve(value);
        if(!pending.size)timer=setTimeout(close,30*60000).unref();
      });
      w.on('error',()=>{if(worker===w)close()});
      w.on('exit',()=>{if(worker===w)close()});
    }
    clearTimeout(timer);
    return new Promise((resolve,reject)=>{
      const id=++seq;
      const rows=stamp===snapshot.at?undefined:data;
      pending.set(id,{resolve,reject});
      worker.postMessage({...input,rows,version:snapshot.at,id});
      stamp=snapshot.at;
    });
  }
  async function verify(snapshot){
    if(probe?.at!==snapshot.at)probe={at:snapshot.at,promise:request(snapshot,{check:true})};
    const {results}=await probe.promise;
    if(!results)throw Error('checkout_verification');
    return results;
  }
  async function create({snapshot,buyer,sessionID,token,body,attempt}){
    const result=await request(snapshot,{buyer,sessionID,token,body,attempt});
    if(result.order)return result;
    return {status:result.status,body:frame(result.problem?
      html`<p role="alert">${result.problem}</p><a href="${base}">Вернуться к выбору клиента</a>`:
      html`<script src="/deskPhone.js" defer></script>${raw(result.form)}`)};
  }
  function place({snapshot,buyer,sessionID,token,fields,expectedCents,pickup,overrides,customer=false}){
    // Customer forms can never supply a price. Apply only the adjustments in
    // the current, server-priced catalogue, inside the rollback-only worker.
    if(customer)overrides=snapshot.products.filter(p=>p.discount&&fields['qty_'+p.id]).map(p=>
      ({id:p.id,from:p.discount.before,to:p[buyer.kind]}));
    return request(snapshot,{buyer,sessionID,token,customer,desk:{fields,expectedCents,pickup,overrides}});
  }
  return {create,place,close,verify};
}
module.exports={frame,checkout,assets,receipt,buyerOf,priorAddresses,pathFor,base};
