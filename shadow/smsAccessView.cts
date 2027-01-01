'use strict';
import type { Session } from './serverTypes.cts';
const {accessScreen,html,frame,phoneMask,time}=require('./view.cts').helpers;

function entry({token,nonce,phone,error}: { token: string; nonce: string; phone?: string; error?: string }){
  const screen=accessScreen({view:'entry',token,phone,error});
  return frame('Вход по СМС',html`${screen}${phoneMask(nonce)}`);
}
function review({token,requested,error}: { token: string; requested?: boolean; error?: string }){
  return frame('Помощь со входом',accessScreen({view:'review',token,requested,error}));
}
function reviews({token,rows}: { token: string; rows: { id: string; phone: string; requested_at: Date; candidate?: {name: string; orders: number} }[] }){
  const screen=accessScreen({view:'reviews',token,rows:rows.map(({id,phone,requested_at,candidate})=>({
    id,phone,requested:time(requested_at),
    candidate:candidate&&{name:candidate.name,orders:candidate.orders}
  }))});
  return frame('Помощь со входом',screen,token,false,'admin');
}
function password({session,recent,error}: { session: Session; recent?: boolean; error?: string }){
  const screen=accessScreen({view:'password',token:session.token,recent,error});
  return frame('Пароль для входа',screen,session.token,false,session.role);
}
module.exports={entry,review,reviews,password};
