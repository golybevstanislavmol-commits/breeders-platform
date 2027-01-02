'use strict';
const roles: typeof import('./roles.mts')=require('./roles.mts');
const {frame,reactScreen}=require('./view.cts').helpers;
const icons={manager:'user-round',lead:'users',breeder:'house',owner:'paw-print',applicant:'file-text'};
const choices=Object.entries(icons).map(([role,icon])=>({role,icon,title:roles.title(role)}));

function shortcut(token: string){
  return reactScreen('actingShortcut',{token,choices});
}

function masked(phone: string){
  const digits=String(phone||'').replace(/\D/g,'');
  return digits.length===11?'+'+digits[0]+' '+digits.slice(1,4)+' •••-••-'+digits.slice(-2):'';
}

function customer({subject,name,phone,city,role,count,guest}: { subject: string; name: string; phone: string; city: string; role: string; count: number; guest: boolean }){
  const info=[guest&&'Нужно уточнить привязку',masked(phone),city,'Заказов · '+count].filter(Boolean).join(' · ');
  return {subject,name,info,...roles.shopper(role)&&{role,title:roles.title(role)}};
}

function page({token,q='',results,error,role='admin',selection,employees}: { token: string; q?: string; results?: Parameters<typeof customer>[0][]; error?: string; role?: string; selection?: string; employees?: {id:number;name:string}[] }){
  return frame('Войти как',reactScreen('actingPage',{token,q,error,choices,selection,employees,
    results:results?.map(customer)}),token,false,role);
}

function banner({token,role,name}: { token: string; role: string; name: string }){
  const label=[name,roles.title(role)].filter(Boolean).join(' · ');
  return reactScreen('actingBanner',{token,label});
}

module.exports={page,banner,shortcut};
