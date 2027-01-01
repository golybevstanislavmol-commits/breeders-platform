'use strict';
const roles=require('./roles.mts');
const {frame,reactScreen}=require('./view').helpers;
const icons={manager:'user-round',lead:'users',breeder:'house',owner:'paw-print',applicant:'file-text'};
const choices=Object.entries(icons).map(([role,icon])=>({role,icon,title:roles.title(role)}));

function shortcut(token){
  return reactScreen('actingShortcut',{token,choices});
}

function masked(phone){
  const digits=String(phone||'').replace(/\D/g,'');
  return digits.length===11?'+'+digits[0]+' '+digits.slice(1,4)+' •••-••-'+digits.slice(-2):'';
}

function customer({subject,name,phone,city,role,count,guest}){
  const info=[guest&&'Гостевая карточка',masked(phone),city,'Заказов · '+count].filter(Boolean).join(' · ');
  return {subject,name,info,...roles.shopper(role)&&{role,title:roles.title(role)}};
}

function page({token,q='',results,error,role='admin'}){
  return frame('Войти как',reactScreen('actingPage',{token,q,error,choices,results:results?.map(customer)}),token,false,role);
}

function banner({token,role,name}){
  const label=[name,roles.title(role)].filter(Boolean).join(' · ');
  return reactScreen('actingBanner',{token,label});
}

module.exports={page,banner,shortcut};
