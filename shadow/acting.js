'use strict';
const {randomUUID,randomBytes}=require('node:crypto');
const roles=require('./roles');
const customers=require('./actingCustomer');
const view=require('./actingView');

// Owner authentication stays independent of the single role used to render
// pages. Never issue a password, write a profile, or extend the original TTL.
function handle({session,store,history,post,b,send,redirect,replace}){
  const admin=session.admin||session.identity;
  if(admin.role!=='admin')return send(403);
  const {token,role}=session;
  const page=(q,results,error)=>send(200,view.page({token,role,q,results,error}));
  if(!post)return page();
  const fields=(...keys)=>Object.keys(b).every(k=>['token','action',...keys].includes(k));
  function switchTo(identity,scope){
    const next={origin:session.origin,expires:session.expires,token:randomBytes(32).toString('base64url'),
      profile:{},role:identity.role,identity,...scope};
    replace(next);
    return redirect(identity.role==='admin'?'/account':roles.home(identity.role));
  }
  if(b.action==='exit'&&session.admin&&fields())return switchTo(admin);
  if(b.action==='search'&&fields('q')){
    const q=b.q?.trim();
    if(!q||q.length>120)return page('',undefined,'Укажите имя, телефон или номер заказа.');
    const index=history?.current();
    return page(q,history?(index?.search(q)||[]).map(u=>({...u,subject:'u'+u.id,count:index.forUser(u.id).length})):customers.search(store,q));
  }
  if(b.action!=='start'||!fields('role','subject')||!roles.loginName(b.role))return send(400);
  const owner={id:admin.id,epoch:admin.epoch};
  const target={role:b.role,id:roles.loginName(b.role),owner,version:randomUUID()};
  if(b.subject!==undefined){
    if(!roles.shopper(b.role))return send(400);
    const buyer=resolve(store,b.subject,b.role,history);
    if(!buyer)return page('',undefined,'Кабинет недоступен. Найдите клиента заново.');
    return switchTo(target,{admin,customer:{subject:buyer.subject,phone:buyer.phone}});
  }
  const account=store.profiles.get(b.role);
  if(account?.hash&&account.owner?.id===owner.id&&account.owner.epoch===owner.epoch)
    target.version=account.version;
  return switchTo(target,{admin});
}

// Recheck the buyer against the current mirror on each request. The stored
// role profiles and cart of a trial account never belong to this buyer.
function resolve(store,subject,role,history){
  if(!history)return customers.resolve(store,subject,role);
  if(!/^u[1-9]\d{0,9}$/.test(subject)||!roles.shopper(role))return null;
  const u=history.current()?.users.get(Number(subject.slice(1)));
  if(!u||u.role&&u.role!==role)return null;
  const site=customers.resolve(store,subject,role);
  const personal=site?.phone===u.phone?site.personal:{name:role==='breeder'?u.kennel:'',city:u.city,street:'',entries:[],favorites:[]};
  return {name:u.name,phone:u.phone,subject,personal,shop:{kind:role,lines:new Map(),history:[],sequence:0}};
}
function customer(store,session,history){
  const buyer=resolve(store,session.customer.subject,session.role,history);
  if(!buyer||buyer.phone!==session.customer.phone)return null;
  const {personal,shop,name}=buyer;
  Object.assign(session.profile,{personal,shop,customerName:name,favorites:[]});
  return buyer;
}

const reads=new Set(['/search','/club','/manager/v2-orders/clients','/manager/v2-orders/addresses',
  '/manager/v2-orders/addresses/suggest','/manager/v2-orders/history','/manager/v2-orders/quote']);
function allowsPost(path){return reads.has(path)}

// UI affordance only. The handler rejects all writes before dispatch,
// independently of browser controls, including on the JS order form.
function decorate(body,session){
  const banner=view.banner({token:session.token,role:session.role,name:session.profile.customerName}).content;
  return body.replace('</header>',()=>'</header>'+banner)
    .replace(/<form\b[^>]*>[\s\S]*?<\/form>/gi,form=>{
      const action=form.match(/^<form\b[^>]*\baction="([^"#]+)/i)?.[1];
      if(!action||!/^<form\b[^>]*method="post"/i.test(form)||
        allowsPost(action)||action==='/preview'||action==='/logout')return form;
      if(action==='/manager/v2-orders/new')return form;
      return form.replace(/<(button|input|select|textarea)\b/gi,'<$1 disabled');
    });
}
module.exports={handle,customer,allowsPost,decorate};
