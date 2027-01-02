'use strict';
import type { Row } from './serverTypes.cts';
import type { Markup } from './uiAssets.mts';
type Change = { at: string; actor: string; label: string };
type Changes = { history?: Change[] } | undefined;
type Prior = Markup | string | false | undefined;
const {html,rub,time,reactScreen}=require('./view.cts').helpers;
const {base}=require('./v2Checkout.cts');
const {identifier,proof}=require('./orderChanges.cts');
function reasonFor(s: Row,admin: boolean){
  if(!s.reason||admin)return s.reason;
  if(s.block==='bank')return 'Платёж уже обрабатывается.';
  if(s.block==='extra')return 'Заказ оплачен с переплатой.';
  if(s.block&&['closed','cancelled','delivered','warehouse','status','paid','payment_reconciliation'].includes(s.block))return s.reason;
  if(s.paid>0&&s.canPay)return 'Можно изменить способ оплаты остатка.';
  if(s.canEdit)return 'Способ оплаты пока изменить нельзя.';
  return 'Изменение заказа пока недоступно.';
}
function controls(s: Row,token: string,admin=false){
  if(!s||!token)return null;
  const checkWarehouse=s.source==='ledger'&&s.linked&&s.block==='warehouse';
  const editable=s.canEdit||s.canPay||checkWarehouse;
  const reason=checkWarehouse?'Склад должен распровести расходные ордера. После этого проверьте склад ещё раз.':reasonFor(s,admin);
  if(!editable&&!reason)return null;
  const trial=s.source==='trial'&&!s.record?.shopPricing,key=identifier(s);
  const due=s.due??Math.round(s.record?.total*100)-(s.paid||0);
  return {
    edit:s.canEdit||checkWarehouse?{href:base+'/new?edit='+key,label:checkWarehouse?'Проверить склад':require('./priceOrders.cts').pending(s.record)?'Назначить цены':trial?'Изменить черновик':'Изменить заказ'}:undefined,
    payment:s.canPay?{path:base+'/payment-method',token,order:key,proof:proof(s),due:rub(due),
      paid:s.paid>0?rub(s.paid):undefined,options:s.options.map(({key,label}: { key: string; label: string })=>({key,label}))}:undefined,
    local:!!(admin&&s.source==='site'&&(editable||s.local)),reason
  };
}
function changes(state: Changes,prior: Prior){
  const history=state?.history||[];
  if(!history.length&&!prior)return null;
  return {history:history.map(h=>({at:time(h.at),actor:h.actor,label:h.label})),prior:prior?html`${prior}`:null};
}
function actions(s: Row,token: string,admin: boolean){
  const data=controls(s,token,admin);
  return data?reactScreen('orderControls',data):'';
}
function timeline(state: Changes,prior: Prior){
  const data=changes(state,prior);
  return data?reactScreen('orderTimeline',data):'';
}
module.exports={controls,changes,actions,timeline};
