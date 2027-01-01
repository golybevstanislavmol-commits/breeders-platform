'use strict';
import type { Row, Fields, Store, Snapshot, HistoryIndex, Send, Redirect } from './serverTypes.cts';
const {randomUUID}: typeof import('node:crypto')=require('node:crypto');
const {html,frame,reactScreen}=require('./view.cts').helpers;
const roles=require('./roles.mts');
const {profilePages,profileTitle,profileSection,isProfilePath}=require('./profilePages.mts');
const shop=require('./shop.cts');
const addresses=require('./shopAddresses.mts');
const mail=require('./notificationEmail.mts');
const {enteredKennels,savedBreeds}=require('./kennelName.mts');

function club({token,role}: { token: string; role: string },submitted: Row){
  return frame('Клуб ЛигаЛап',reactScreen('clubPage',{token,submitted:!!submitted}),token,false,role);
}
const {orderable}=require('./catalogPrice.mts');
const customerProduct=(snapshot: Snapshot,id: number,role: string)=>snapshot?.products?.some((p: Row)=>p.id===id&&orderable(snapshot,p,role));
function settings(section: string,profile: Row,data: Row,snapshot: Snapshot,cityNonce: string,error: string | null | undefined,addressState: Row | undefined,contact: Row | false){
  const owner=profile.role==='owner';
  const page=section==='addresses'?{
    title:'Мои адреса',addresses:addresses.sectionProps(profile,addressState)
  }:section==='notifications'&&contact?{
    title:'Уведомления',revision:contact.revision,emailError:contact.error,email:mail.fieldProps(contact.email)
  }:{
    title:profileTitle(owner,data.name),
    owner,name:data.name||'',breed:data.breed||'',error,
    ...!owner&&savedBreeds(data.name,data.breed,data.kennelBreeds),
    legacyBreedNote:data.legacyBreedNote,
    entries:data.entries.map(({id,title,day,done}: { id: string; title: string; day: string; done: Row })=>({id,title,done,day:owner?day.split('-').reverse().join('.'):undefined}))
  };
  const body=reactScreen('profileSettings',{...page,section,token:profile.token,acting:!!profile.actingCustomer});
  const assets=require('./uiAssets.mts'),book=page.addresses;
  const script=cityNonce&&(book&&!book.remove&&(book.form||book.canAdd)?assets.addressScripts(cityNonce):
    section==='details'&&!owner&&assets.entry('/invitationClient.js',cityNonce));
  return frame(page.title,html`${body}${script}`,profile.token,false,profile.role,
    shop.navigation(profile,snapshot,profilePages[section],cityNonce),'account');
}
const text=(v: string | undefined)=>typeof v==='string'&&v.trim().length<=80&&!/[<>\x00-\x1f]/.test(v)?v.trim():'';
function update({profile,data,snapshot,b}: { profile: Row; data: Row; snapshot: Snapshot; b: Fields }){
  const owner=profile.role==='owner';
  if(b.action==='save'){
    if(owner){
      const name=text(b.name);
      if(!name)return null;
      data.name=name;
      data.breed=text(b.breed);
    }else{
      const old=savedBreeds(data.name,data.breed,data.kennelBreeds);
      const fields=enteredKennels(b,'name',old.unassignedBreeds);
      if(!fields)return null;
      if(old.unassignedBreeds&&!require('./applicationRules.mts').breeds(old.unassignedBreeds))
        data.legacyBreedNote=old.unassignedBreeds;
      data.name=fields.name;
      data.breed=fields.breed;
      data.kennelBreeds=fields.kennelBreeds;
    }
    return '/account';
  }
  if(b.action==='favorite'&&typeof b.id==='string'&&/^[1-9]\d{0,9}$/.test(b.id)&&Number(b.id)<=2147483647){
    const id=Number(b.id),found=data.favorites.includes(id);
    // Only forms loaded before the rollout still request a toggle.
    const state=b.favoriteState===undefined?(found?'0':'1'):b.favoriteState;
    if(state!=='0'&&state!=='1')return null;
    if(state==='1'&&!found){
      if(data.favorites.length>=100||!customerProduct(snapshot,id,profile.role))return null;
      data.favorites.push(id);
    }
    if(state==='0'&&found)data.favorites=data.favorites.filter((k: number)=>k!==id);
    return '/favorites';
  }
  if(b.action==='add'&&text(b.title)&&data.entries.length<100){
    const day=owner?(b.day||''):'';
    if(owner&&(!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day))return null;
    data.entries.push({id:randomUUID(),title:text(b.title),day,done:false});
    if(owner)data.entries.sort((a: Row,b: Row)=>a.day.localeCompare(b.day));
    return '/profile#records';
  }
  const entry=data.entries.find((e: Row)=>e.id===b.id);
  if(!entry)return null;
  if(b.action==='remove')data.entries=data.entries.filter((e: Row)=>e!==entry);
  else if(b.action==='toggle'&&owner)entry.done=!entry.done;
  else return null;
  return '/profile#records';
}
function show({path,profile,post,b,store,snapshot,applicationBox,send,redirect,index,phoneNonce,cityNonce,notification,partial,trials,orderViewer}: { path: string; profile: Row & {token:string; role:string}; post: boolean; b: Fields; store: Store; snapshot: Snapshot; applicationBox: Row; send: Send; redirect: Redirect; index: HistoryIndex; phoneNonce: string; cityNonce: string; notification: Row; partial: boolean; trials: Row[]; orderViewer: Row }){
  const {role,token}=profile;
  if(!roles.allowed(role,path,post))return send(403);
  if(path==='/club'){
    if(!post)return send(200,club(profile,applicationBox.get()));
    if(!roles.shopper(b.kind))return send(422);
    profile.intended=b.kind;
    return redirect('/application');
  }
  if(isProfilePath(path)){
    const data=profile.personal,section=profileSection(path,post?b.action??'':undefined);
    if(!data||!section||!roles.shopper(role))return send(403);
    if(section==='addresses')addresses.seed(data);
    const contact: false | {email:string;revision:string;error?:string}=section==='notifications'&&{email:notification?.get(),revision:notification?.revision()||'none'};
    const render=(error?: null | string,addressState?: Row)=>settings(section,profile,data,snapshot,cityNonce,error,addressState,contact);
    if(post){
      if(b.action==='notification-email'){
        if(!contact||!notification||typeof b.email!=='string'||!b.revision)return send(400);
        const email=mail.parse(b.email);
        if(email===null){
          contact.error=mail.error;
          contact.email=b.email;
          return send(422,render());
        }
        if(!notification.set(email,b.revision)){
          contact.error='Email изменился в другой вкладке. Проверьте адрес и сохраните ещё раз.';
          return send(409,render());
        }
        return redirect(profilePages.notifications);
      }
      if(b.action?.startsWith('address-')){
        const state=addresses.update(data,b);
        if(state.to)return redirect(state.to);
        return send(state.error?422:200,render(null,state));
      }
      const next=update({profile,data,snapshot,b});
      if(!next){
        if(b.action==='save'&&role==='breeder')
          return send(422,render('Проверьте названия питомников и породы. До 80 символов в названии, до 150 во всём списке питомников и до 1 000 в списке пород.'));
        return send(422,render('Проверьте поля и наличие товара. Можно сохранить до 100 записей.'));
      }
      profile.favorites=data.favorites;
      return redirect(next);
    }
    return send(200,render());
  }
  const content=require('./home.cts').home({profile,store,index,snapshot,applicationBox,phoneNonce,partial,trials,orderViewer});
  return send(200,frame('Мой кабинет',content,token,false,role,{...shop.navigation(profile,snapshot,'/account',cityNonce),home:true}));
}
module.exports={show};
