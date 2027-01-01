'use strict';
const {randomUUID}=require('node:crypto');
const {html,frame,reactScreen}=require('./view').helpers;
const roles=require('./roles.mts');
const shop=require('./shop');
const addresses=require('./shopAddresses.mts');
const mail=require('./notificationEmail.mts');

function club({token,role},submitted){
  return frame('Клуб ЛигаЛап',reactScreen('clubPage',{token,submitted:!!submitted}),token,false,role);
}
const {orderable}=require('./catalogPrice.mts');
const customerProduct=(snapshot,id,role)=>snapshot?.products?.some(p=>p.id===id&&orderable(snapshot,p,role));
function settings(profile,data,snapshot,cityNonce,error,addressState,contact){
  const owner=profile.role==='owner',title=owner?'Мой питомец':data.name?.includes(';')?'Мои питомники':'Мой питомник';
  const body=reactScreen('profileSettings',{
    title,owner,token:profile.token,acting:!!profile.actingCustomer,error,
    name:data.name||'',breed:data.breed||'',addresses:addresses.sectionProps(profile,addressState),
    revision:contact?.revision||'none',emailError:contact?.error,email:mail.fieldProps(contact?.email),
    entries:data.entries.map(({id,title,day,done})=>({id,title,done,day:owner?day.split('-').reverse().join('.'):undefined}))
  });
  const script=!owner&&cityNonce&&require('./uiAssets').entry('/invitationClient.js',cityNonce);
  return frame(title,html`${body}${script}`,profile.token,false,profile.role,shop.navigation(profile,snapshot,'/profile',cityNonce));
}
const text=v=>typeof v==='string'&&v.trim().length<=80&&!/[<>\x00-\x1f]/.test(v)?v.trim():'';
function update({profile,data,snapshot,b}){
  const owner=profile.role==='owner';
  if(b.action==='save'){
    const name=owner?text(b.name):require('./kennelName.mts').enteredNames(b,'name');
    if(!name)return null;
    data.name=name;
    data.breed=text(b.breed);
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
    if(state==='0'&&found)data.favorites=data.favorites.filter(k=>k!==id);
    return '/favorites';
  }
  if(b.action==='add'&&text(b.title)&&data.entries.length<100){
    const day=owner?b.day:'';
    if(owner&&(!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day))return null;
    data.entries.push({id:randomUUID(),title:text(b.title),day,done:false});
    if(owner)data.entries.sort((a,b)=>a.day.localeCompare(b.day));
    return '/profile#records';
  }
  const entry=data.entries.find(e=>e.id===b.id);
  if(!entry)return null;
  if(b.action==='remove')data.entries=data.entries.filter(e=>e!==entry);
  else if(b.action==='toggle'&&owner)entry.done=!entry.done;
  else return null;
  return '/profile#records';
}
function show({path,profile,post,b,store,snapshot,applicationBox,send,redirect,index,phoneNonce,cityNonce,notification,partial,trials,orderViewer}){
  const {role,token}=profile;
  if(!roles.allowed(role,path,post))return send(403);
  if(path==='/club'){
    if(!post)return send(200,club(profile,applicationBox.get()));
    if(!roles.shopper(b.kind))return send(422);
    profile.intended=b.kind;
    return redirect('/application');
  }
  if(path==='/profile'){
    const data=profile.personal;
    if(!data)return send(403);
    if(!post||b.action!=='favorite')addresses.seed(data);
    const contact={email:notification?.get(),revision:notification?.revision()};
    const render=(error,addressState)=>settings(profile,data,snapshot,cityNonce,error,addressState,contact);
    if(post){
      if(b.action==='notification-email'){
        if(!notification||typeof b.email!=='string'||!b.revision)return send(400);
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
        return redirect('/profile#notifications');
      }
      if(b.action?.startsWith('address-')){
        const state=addresses.update(data,b);
        if(state.to)return redirect(state.to);
        return send(state.error?422:200,render(null,state));
      }
      const next=update({profile,data,snapshot,b});
      if(!next){
        addresses.seed(data);
        if(b.action==='save'&&role==='breeder')
          return send(422,render('Укажите названия питомников. До 80 символов в каждом, до 150 в сумме с разделителями.'));
        return send(422,render('Проверьте поля и наличие товара. Можно сохранить до 100 записей.'));
      }
      profile.favorites=data.favorites;
      return redirect(next);
    }
    return send(200,render());
  }
  const content=require('./home').home({profile,store,index,snapshot,applicationBox,phoneNonce,partial,trials,orderViewer});
  return send(200,frame('Мой кабинет',content,token,false,role,{...shop.navigation(profile,snapshot,'/account',cityNonce),home:true}));
}
module.exports={show};
