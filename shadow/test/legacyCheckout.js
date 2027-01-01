'use strict';
// Reference adapter for parity tests and the standalone legacy-form fixture.
// Neither this file nor the PGlite worker is included in the release image.
const {readFileSync}=require('node:fs');
const {Worker}=require('node:worker_threads');
const {randomBytes}=require('node:crypto');
const {html,raw}=require('../../src/html');
const {forCheckout}=require('../catalog.cts');
const {layout,base}=require('../v2Checkout.cts');
const frame=content=>layout({content:String(content)});

function checkout(){
  let worker,stamp,timer,seq=0;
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
      const w=worker=new Worker(__dirname+'/legacyCheckoutWorker.js',{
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
  async function create({snapshot,buyer,sessionID,token,body,attempt}){
    const result=await request(snapshot,{buyer,sessionID,token,body,attempt});
    if(result.order)return result;
    return {status:result.status,body:frame(result.problem?
      html`<p role="alert">${result.problem}</p><a href="${base}">Вернуться к выбору клиента</a>`:
      html`<script src="/uiRuntime.js" defer></script><script src="/deskPhone.js" defer></script>${raw(result.form)}`)};
  }
  function place({snapshot,buyer,sessionID,token,fields,expectedCents,pickup,overrides,customer=false}){
    // Customer forms can never supply a price. Apply only the adjustments in
    // the current, server-priced catalogue, inside the rollback-only worker.
    if(customer)overrides=snapshot.products.filter(p=>p.discount&&fields['qty_'+p.id]).map(p=>
      ({id:p.id,from:p.discount.before,to:p[buyer.kind]}));
    return request(snapshot,{buyer,sessionID,token,customer,desk:{fields,expectedCents,pickup,overrides}});
  }
  // Only this parity fixture renders the legacy order and shipping controls.
  const assets=new Map(['v2Address.js','v2DeskPicker.js','v2Ord.js','v2Ship.js','v2Ord.css','deskPrice.js'].map(file=>
    ['/'+file,{type:file.endsWith('.css')?'text/css':'text/javascript',body:readFileSync(__dirname+'/../../public/'+file,'utf8')}]));
  return {create,place,close,assets};
}
module.exports={checkout};
