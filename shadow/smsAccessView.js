'use strict';
const {accessScreen,html,frame,phoneMask,time}=require('./view').helpers;

function entry({token,nonce,phone,error}){
  const screen=accessScreen({view:'entry',token,phone,error});
  return frame('Вход по СМС',html`${screen}${phoneMask(nonce)}`);
}
function review({token,requested,error}){
  return frame('Помощь со входом',accessScreen({view:'review',token,requested,error}));
}
function reviews({token,rows}){
  const screen=accessScreen({view:'reviews',token,rows:rows.map(({id,phone,requested_at,candidate})=>({
    id,phone,requested:time(requested_at),
    candidate:candidate&&{name:candidate.name,orders:candidate.orders}
  }))});
  return frame('Помощь со входом',screen,token,false,'admin');
}
function password({session,recent,error}){
  const screen=accessScreen({view:'password',token:session.token,recent,error});
  return frame('Пароль для входа',screen,session.token,false,session.role);
}
module.exports={entry,review,reviews,password};
