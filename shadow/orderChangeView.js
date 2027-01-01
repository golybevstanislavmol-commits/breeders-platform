'use strict';
const {html,rub,time,reactScreen}=require('./view').helpers;
const {base}=require('./v2Checkout');
const {identifier,proof}=require('./orderChanges');
function reasonFor(s,admin){
  if(!s.reason||admin)return s.reason;
  if(s.block==='bank')return 'Платёж уже обрабатывается.';
  if(s.block==='extra')return 'Заказ оплачен с переплатой.';
  if(s.block&&['closed','cancelled','delivered','warehouse','status','paid'].includes(s.block))return s.reason;
  if(s.paid>0&&s.canPay)return 'Можно изменить способ оплаты остатка.';
  if(s.canEdit)return 'Способ оплаты пока изменить нельзя.';
  return 'Изменение заказа пока недоступно.';
}
function controls(s,token,admin=false){
  if(!s||!token)return null;
  const editable=s.canEdit||s.canPay;
  const reason=reasonFor(s,admin);
  if(!editable&&!reason)return null;
  const trial=s.source==='trial'&&!s.record?.shopPricing,key=identifier(s);
  const due=s.due??Math.round(s.record?.total*100)-(s.paid||0);
  return {
    edit:s.canEdit?{href:base+'/new?edit='+key,label:require('./priceOrders').pending(s.record)?'Назначить цены':trial?'Изменить черновик':'Изменить заказ'}:undefined,
    payment:s.canPay?{path:base+'/payment-method',token,order:key,proof:proof(s),due:rub(due),
      paid:s.paid>0?rub(s.paid):undefined,options:s.options.map(({key,label})=>({key,label}))}:undefined,
    local:!!(admin&&s.source==='site'&&(editable||s.local)),reason
  };
}
function changes(state,prior){
  const history=state?.history||[];
  if(!history.length&&!prior)return null;
  return {history:history.map(h=>({at:time(h.at),actor:h.actor,label:h.label})),prior:prior?html`${prior}`:null};
}
function actions(s,token,admin){
  const data=controls(s,token,admin);
  return data?reactScreen('orderControls',data):'';
}
function timeline(state,prior){
  const data=changes(state,prior);
  return data?reactScreen('orderTimeline',data):'';
}
module.exports={controls,changes,actions,timeline};
