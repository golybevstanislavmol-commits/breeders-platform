'use strict';
import type { Row, Fields, Session, Store, Snapshot, HistoryIndex, HistoryService, Handler } from './serverTypes.cts';
const {randomUUID,randomBytes}: typeof import('node:crypto')=require('node:crypto');
const roles=require('./roles.mts');
const customers=require('./actingCustomer.cts');
const view=require('./actingView.cts');

// Owner authentication stays independent of the single role used to render
// pages. Each change rotates the CSRF token and drops in-flight forms.
// The HTTP layer owns session renewal. Switching roles never issues a password.
function handle({session,store,history,post,b,send,redirect,replace,trialAccess=true,liveAccess,staffHistory,current=()=>true}: Handler & {
  store: Store; history: HistoryService; replace: (session: Session) => void; trialAccess?: boolean;
  liveAccess?: Row; current?: () => boolean;
  staffHistory?: (scope: Row,index: HistoryIndex) => Promise<HistoryIndex>;
}){
  const admin=session.admin||session.identity;
  if(admin.role!=='admin')return send(403);
  const {token,role}=session;
  const page=(q?: string,results?: Row[],error?: string,selection?: string,employees?: Row[])=>
    send(200,view.page({token,role,q,results,error,selection,employees}));
  if(!post)return page();
  const fields=(...keys: string[])=>Object.keys(b).every(k=>['token','action',...keys].includes(k));
  const workspaces=session.workspaces||new Map();
  function switchTo(identity: Session["identity"],scope?: Row){
    if(!current())return send(403);
    const saved=workspaces.get(identity.role);
    const isolated=scope?.customer||scope?.employee;
    const profile=!isolated&&saved&&saved.version===identity.version?saved.profile:{};
    if(!isolated){
      workspaces.set(identity.role,{version:identity.version,profile});
      if(identity.temporary)workspaces.get(identity.role).temporary=identity.version;
    }
    const {application}=session;
    const next={origin:session.origin,expires:session.expires,token:randomBytes(32).toString('base64url'),
      profile,workspaces,application:application||{},role:identity.role,identity,...scope};
    replace(next);
    return redirect(roles.accountStart(identity.role));
  }
  if(b.action==='exit'&&session.admin&&fields())return switchTo(admin);
  if(b.action==='search'&&fields('q','role')){
    if(b.role!==undefined&&!roles.shopper(b.role))return send(400);
    const q=b.q?.trim();
    if(!q||q.length>120)return page('',undefined,'Укажите имя, телефон или номер заказа.',b.role);
    if(!history)return page(q,customers.search(store,q),undefined,b.role);
    const index=history.current();
    if(!index)return page(q,[],undefined,b.role);
    const eligible=(u: Row)=>index.users.has(u.id)&&(!b.role||u.role===b.role);
    const show=(people: Row[],source=index)=>page(q,people.map(({id,name,phone,city,role,guest})=>
      ({name,phone,city,role,guest,subject:'u'+id,count:source.forUser(id).length})),undefined,b.role);
    const ordinary=()=>show(index.search(q,trialAccess?undefined:eligible));
    if(trialAccess||!/\d/.test(q))return ordinary();
    const {numberQuery,byNumber}=require('./staffOrder.mts');
    const query=numberQuery(q);
    if(!/^\d+$/.test(query.doc||query.site||'')||!query.pair&&require('./phoneRules.mts').normalize(q))return ordinary();
    return (async()=>{
      // The picker belongs to the authenticated administrator, including
      // when opened from another role. Never add orders to the shared index.
      let source=index;
      if(staffHistory){
        const scope=require('./liveAccess.cts').orderScope({role:admin.role,identity:admin});
        if(!scope)return send(403);
        try{source=await staffHistory(scope,index)}
        catch{return send(503,'Источник данных временно недоступен.','text/plain')}
        if(!current())return send(403);
        if(history.current()!==index)return send(409,'Обновляем историю. Обновите страницу.','text/plain');
      }
      // An exact number belonging to a guest or another role must not
      // fall through to an unrelated match by part of a phone number.
      const people=new Map<number,Row>();
      let found=false,otherRole=false;
      for(const e of source.visible){
        if(!byNumber(e,query))continue;
        found=true;
        const u=e.uid&&index.users.get(e.uid);
        if(u&&eligible(u))people.set(u.id,u);
        else if(u)otherRole=true;
        if(people.size===20)break;
      }
      if(found&&!people.size)return page(q,[],otherRole?
        'Заказ найден. Откройте поиск по всем ролям, чтобы выбрать кабинет покупателя.':
        'Заказ найден. Проверьте привязку покупателя к кабинету в истории заказов.',b.role);
      return found||query.pair?show([...people.values()],source):ordinary();
    })();
  }
  if(b.action!=='start'||!fields('role','subject','employee')||!roles.loginName(b.role))return send(400);
  if(b.employee!==undefined&&(trialAccess||!roles.manager(b.role)||!liveAccess?.employees||
    !/^[1-9]\d{0,9}$/.test(b.employee)))return send(400);
  const owner={id:admin.id,epoch:admin.epoch!};
  const roleKey=b.role as import('./roles.mts').Role;
  const target: Session["identity"]={role:roleKey,id:roles.loginName(roleKey),owner,version:randomUUID()};
  if(!trialAccess&&roles.shopper(roleKey)&&b.subject===undefined)return page('',undefined,undefined,roleKey);
  if(b.subject!==undefined){
    if(!roles.shopper(b.role))return send(400);
    const buyer=resolve(store,b.subject,b.role,history);
    if(!buyer||!trialAccess&&!buyer.index?.users.has(Number(b.subject.slice(1))))
      return page('',undefined,'Кабинет недоступен. Найдите клиента заново.',b.role);
    return switchTo(target,{admin,customer:{subject:buyer.subject,phone:buyer.phone,role:b.role,stamp:buyer.stamp}});
  }
  async function chooseEmployee(directory: Row){
    if(!b.employee){
      const employees=await directory.employees(roleKey);
      if(!current())return send(403);
      if(employees.length)return page('',undefined,undefined,roleKey,employees);
      return roleWorkspace();
    }else{
      const employee=await directory.employeeIdentity(b.employee,roleKey);
      if(!employee)return page('',undefined,'Сотрудник недоступен. Выберите сотрудника заново.');
      target.temporary=true;
      target.id='acting.'+roleKey;
      return switchTo(target,{admin,employee});
    }
  }
  function roleWorkspace(){
    const account=trialAccess?store.profiles.get(roleKey):undefined;
    if(account?.hash&&account.owner?.id===owner.id&&account.owner.epoch===owner.epoch)
      target.version=account.version;
    else{
      target.temporary=true;
      target.version=workspaces.get(roleKey)?.temporary||target.version;
      target.id='acting.'+roleKey;
    }
    return switchTo(target,{admin});
  }
  return !trialAccess&&roles.manager(roleKey)&&liveAccess?.employees?chooseEmployee(liveAccess):roleWorkspace();
}

// Recheck the buyer against the current mirror on each request. The stored
// role profiles and cart of a trial account never belong to this buyer.
function resolve(store: Store,subject: string,role: string | undefined,history: HistoryService,seed=false){
  if(typeof subject!=='string'||!/^u[1-9]\d{0,9}$/.test(subject)||!roles.shopper(role))return null;
  const id=Number(subject.slice(1)),{stamp}=require('./history.cts');
  if(!history){
    const site=customers.resolve(store,subject,role);
    return site&&{...site,stamp:stamp({id,role,phone:site.phone})};
  }
  const index=history.current(),u=index?.cards.get(id);
  if(!u||u.id!==id||!u.phone||u.role&&u.role!==role)return null;
  // The same generation must supply both the checked card and its orders.
  // Only the initial request needs to derive an address from prior orders.
  const buyer={name:u.name,phone:u.phone,subject,stamp:stamp(u),index} as Row;
  if(seed){
    const site=customers.resolve(store,subject,role);
    buyer.personal=site?.phone===u.phone?site.personal:
      {name:role==='breeder'?u.kennel:'',city:u.city,street:'',entries:[],favorites:[]};
  }
  return buyer;
}
function customer(store: Store,session: Session,history: HistoryService,snapshot: Snapshot,real=false){
  const {customer:choice,role,profile}=session;
  if(!choice||session.admin?.role!=='admin'||choice.role!==role||session.identity.role!==role)return null;
  // The encrypted session stores the stamp (including phone and access
  // epoch), so a restart can restore the binding without storing the phone.
  const matches=(b: Fields)=>!!b&&b.stamp===choice.stamp&&(choice.phone===undefined||choice.phone===b.phone);
  const buyer=resolve(store,choice.subject,role,history,!real&&!profile.personal);
  if(!matches(buyer)){
    delete profile.customerName;
    return null;
  }
  choice.phone=buyer.phone;
  // The regular profile and cart loaders provide live data after verification.
  if(!real){
    profile.personal??=buyer.personal;
    profile.shop??={kind:role,lines:new Map(),history:[],sequence:0};
    profile.favorites=profile.personal.favorites;
    profile.actingCustomer=true;
  }
  profile.customerName=buyer.name;
  if(!history){
    const match=snapshot?.readOnly&&!snapshot.stale?require('./deskRepeat.cts').matcher(snapshot):null;
    profile.purchases=buyer.shop.history.map((order: Row)=>{
      const ref=String(order.number);
      // Match the original lines (including gift and pack information), not
      // the abbreviated items shown on the customer's receipt.
      const lines=match&&store.get(ref)?.order?.items;
      return {...order,ref,origin:'site',reorder:Array.isArray(lines)?match(lines):[]};
    });
  }
  const revision=store.orderRevision;
  buyer.current=()=>session.customer===choice&&session.role===role&&
    (!history&&revision===store.orderRevision||matches(resolve(store,choice.subject,role,history)));
  return buyer;
}

// Navigation back to the administrator is the only addition. All controls,
// endpoints and permissions are the same as for a direct login to the role.
function decorate(body: string,session: Session){
  const banner=view.banner({token:session.token,role:session.role,name:session.employee?.name||session.profile.customerName}).content;
  // Outside the replaceable catalogue, once per complete page.
  return body.replace(/<body(?:\s[^>]*)?>/i,(opening: string)=>opening+banner);
}
module.exports={handle,customer,decorate};
