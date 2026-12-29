'use strict';
const {Worker}=require('node:worker_threads');
const {randomBytes}=require('node:crypto');
const {forCheckout}=require('./catalog');
const {normalize}=require('./access');
const base='/manager/v2-orders';
const {html,raw,rub}=require('../src/html');
const {readFileSync}=require('node:fs');

const assets=new Map(['style.css','club.css','v2Ord.css','v2Ord.js','v2Ship.js'].map(file=>
  [file==='style.css'?'/v2Base.css':'/'+file,{body:readFileSync(__dirname+'/../public/'+file,'utf8'),
    type:file.endsWith('.css')?'text/css':'text/javascript'}]));

function buyerOf(row){
  const u=row?.related?.buyer,o=row?.order;
  if(!u||row.removed||u.desk_guest||!Number.isSafeInteger(u.id)||u.id<1||
     u.id!==o?.user_id||!normalize(u.phone)||!u.name)return null;
  return {id:u.id,name:u.name,phone:normalize(u.phone),city:u.city,kind:o.details?.kind==='owner'?'owner':'breeder'};
}
function pathFor(row){
  const buyer=buyerOf(row);
  return buyer?base+'/create/'+buyer.id+'?from='+row.id:null;
}
function frame(content){
  return String(html`<!doctype html><html lang="ru"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Заказ менеджера · ЛигаЛап V2</title>
    <link rel="stylesheet" href="/v2Base.css"><link rel="stylesheet" href="/club.css">
    <link rel="stylesheet" href="/v2Ord.css"></head>
    <body class="iam"><main class="iam-page wrap">
    <nav class="iam-actions"><a href="${base}">← Заказы</a><a href="/catalog">Каталог</a></nav>
    <p class="panel">Теневая версия. Заказ сохранится только здесь. Доставка и оплата учебные.
      Резерва, отправки сообщений и записи в 1С нет.</p>
    ${content}</main></body></html>`);
}
function receipt(order){
  const {lines,summary}=require('../src/v2OrdViews');
  return frame(html`<section class="panel"><h1 class="h1">Заказ сохранён в теневой версии</h1>
    <p>${order.buyer} · ${order.status==='confirmed'?'Подтверждён':'Создан'}</p>
    ${lines(order.items,false,{manager:true})}
    ${summary(order.details,Math.round(order.total*100),order.points_used)}
    <h2>Итого · ${rub(order.total)}</h2></section>`);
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
      html`<p role="alert">${result.problem}</p><a href="${base}">Вернуться к выбору клиента</a>`:raw(result.form))};
  }
  return {create,close,verify};
}
module.exports={checkout,assets,receipt,buyerOf,pathFor,base};
