'use strict';
import type { IncomingMessage } from 'node:http';
import type { Connect, Snapshot } from './v2Types.cts';
import type { Bank, Contents, Summary } from './v2Bank.cts';

export type PaymentRequest={
  req:IncomingMessage;path:string;post:boolean;ip?:string|undefined;
  send(status:number,body?:string,mime?:string):void;redirect(url:string):void;
  form(req:IncomingMessage,limit:number):Promise<Record<string,string>|null>;
  catalog?():Snapshot;
};

const {frame,rub,reactScreen}=require('./view.cts').helpers;
const {products,balance}:import('./v2Receipts.cts').Module=require('./v2Receipts.cts');

function page(title:string,props:Record<string,unknown>):string{
  return frame(title,reactScreen('paymentPage',{title,...props}),null,false,undefined,undefined,'payment');
}
function itemsPage(path:string,result:Contents,catalog:PaymentRequest['catalog']){
  const error=({400:'Введите ровно 4 цифры.',403:'Цифры не совпали. Проверьте телефон покупателя.',
    429:'Слишком много попыток. Попробуйте позже или свяжитесь с менеджером.'} as Partial<Record<Contents['status'],string>>)[result.status];
  const order=result.status===200?{
    products:products(result.items,false,{snapshot:catalog?.(),publicPage:true}),
    delivery:result.delivery>0?rub(result.delivery):undefined,total:rub(result.total)
  }:undefined;
  return page(result.status===200?'Заказ '+result.number:'Оплата заказа',{view:'items',path,order,error});
}
function summary(path:string,result:Summary,changed:boolean){
  const messages={pending:'Оплата заказа',paid:'Заказ оплачен',expired:'Срок оплаты истёк',
    review:'Сумма уточняется',checking:'Проверяем оплату'};
  const pending=result.state==='pending'&&result.ticket?{ticket:result.ticket,changed,balance:balance(result)}:undefined;
  const detail=result.detail==='declined'?'Платёж отклонён банком':result.detail==='reversed'?'Платёж отменён банком':
    result.detail==='updating'?'Обновляем заказ':undefined;
  return page(detail||(result.overpaid?'Переплата '+rub(result.overpaid):messages[result.state]||messages.checking),{
    view:'summary',path,number:result.number,total:rub(result.total),state:result.state,pending});
}

// A callback only wakes up the existing worker. Query parameters from the
// bank never confirm a payment, and order numbers alone grant no access.
async function paymentPage({req,path,post,send,redirect,form,catalog,ip}:PaymentRequest,connect:Connect,bank:Bank){
  const hook=path.match(/^\/v2\/sber\/([A-Za-z0-9_-]{43})(?:\?[^#]{0,512})?$/);
  if(hook&&post){
    let length=0;
    for await(const chunk of req){length+=chunk.length;if(length>32768)return send(413)}
    const ok=await connect(db=>bank.callback(db,hook[1]!));
    return send(ok?200:404,ok?'OK':'','text/plain');
  }
  const match=path.match(/^\/v2\/pay\/([A-Za-z0-9_-]{43})(?:\/(items|confirm)|\?[^#]{0,512})?$/);
  if(!match||post!==!!match[2])return send(404);
  const [,key,action]=match,base='/v2/pay/'+key;
  const b=post?await form(req,256):null;
  if(post&&(!b||Object.keys(b).length!==1))return send(400);
  if(action==='items'){
    const result=await connect(db=>bank.contents(db,key!,b!.digits,ip??req.socket.remoteAddress));
    return send(result.status,itemsPage(base,result,catalog));
  }
  if(post&&!/^[A-Za-z0-9_-]{43}$/.test(b!.ticket||''))return send(400);
  // The gateway validates the bank's exact form URL against the stored bank
  // ID again on confirmation. Never accept a redirect destination from HTTP.
  const navigation=!post&&req.method==='GET'&&
    !/prefetch|prerender/i.test(String(req.headers['sec-purpose']||req.headers.purpose||''))&&
    (!req.headers['sec-fetch-dest']||req.headers['sec-fetch-dest']==='document');
  const result=await connect(db=>bank.open(db,key!,b?.ticket,navigation));
  if(!result)return send(404,page('Заказ недоступен',{view:'missing'}));
  if(post&&result.state==='pending'&&result.formUrl)return redirect(result.formUrl);
  const changed=post&&result.state==='pending';
  return send(changed?409:200,summary(base,result,changed));
}
const api={paymentPage};
export type Module=typeof api;
module.exports=api;
