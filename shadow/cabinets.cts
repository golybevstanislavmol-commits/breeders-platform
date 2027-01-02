'use strict';
import type { Row, Session, Store, HistoryIndex, Send, Handler } from './serverTypes.cts';

const {html,frame,time,rub,statusNames,phoneMask,accessScreen,reactScreen}=require('./view.cts').helpers;
const {randomUUID}: typeof import('node:crypto')=require('node:crypto');
const {amounts}=require('./amount.mts');
const staff=require('./staffList.cts');
const {paymentText}=require('./staffView.cts');
const notificationEmail=require('./notificationEmail.mts');
const choices=require('./applicationChoices.cts');
const privacy=require('./privacy.cts');
const labels: Record<string, string>={new:'Новые',confirmed:'Подтверждены',shipped:'В пути',delivered:'Доставлены',cancelled:'Отменены',other:'Другой статус'};
const tags={...statusNames,other:'Другой статус',closed:'Закрыт',draft:'Черновик'};
labels.draft='Черновики';
labels.closed='Закрыты';
Object.assign(labels,{warehouse:'Переданы на склад',to_ship:'К отгрузке',prepared:'Подготовлены',partial:'Отгружены частично',shipped:'Отгружены'});
const roles=require('./roles.mts');
const summaries=new WeakMap();
const amountOf=(o: Row)=>o.pendingPrice?(o.total?'от '+rub(o.total):'Уточняется'):o.provisional?'Уточняется':rub(o.total);

// Fallback for installations without the history service. Normalise legacy
// rows before passing them through the same projection as the main list.
function feed(store: Store,index: HistoryIndex,records: Row[],role: string){
  const source=index||{visible:Array.from(store.currentOrders(true),row=>({row}))};
  const {rows}=staff.queue(source,records,role),result=[];
  for(let e of rows){
    if(!e.origin){
      const row=e.row,o=row?.order;
      if(!o||row.removed||!/^[1-9]\d{0,14}$/.test(row.id))continue;
      e={origin:'site',ref:String(row.id),row,number:String(row.id),date:o.created_at,
        lines:o.items||[],total:amounts(o)?.total??null};
    }
    result.push(staff.project(e,source,role));
  }
  return result.sort(staff.newest);
}

// Only public order fields may be shared. A draft list is role-specific
// and can change independently of an immutable history index.
function summary(store: Store,index: HistoryIndex,records: Row[],role: string,rows?: Row[]){
  const revision=store.orderRevision;
  const cacheable=Number.isSafeInteger(revision)&&!records?.length;
  const cached=cacheable&&summaries.get(index||store);
  if(cached&&cached.revision===revision)return cached;
  const counts=Object.fromEntries(Object.keys(labels).map(key=>[key,0]));
  const recent=[],issues=[];
  let active=0,livePayment=false;
  const stages=new Map(Object.entries(tags).map(([key,label])=>[label,key]));
  rows??=feed(store,index,records,role);
  for(const r of rows){
    const stage=r.entry.pricing?r.tone:stages.get(r.status)||'other';
    counts[stage]!++;
    if(r.active)active++;
    const amount=amountOf(r);
    if(recent.length<6){
      livePayment||=staff.livePayment(r.entry);
      recent.push({number:r.number,path:r.path,label:[r.status,paymentText(r)].filter(Boolean).join(' · '),at:r.date,amount});
    }
    const row=r.entry.row;
    if(!row||row.pending||row.failed)continue;
    const invoice=require('./replay/evidence.cts').invoiceReason(row)==='amount';
    if(invoice||row.ut?.deleted||row.ut?.totalCents===0&&r.total>0)
      issues.push({number:r.number,path:r.path,invoice,amount,cancelled:row.order?.status==='cancelled',
        label:invoice?'Сверить счёт':row.ut?.deleted?'Пометка на удаление':'Нулевая сумма в 1С'});
  }
  const result={revision,counts,recent,total:rows.length,active,issues};
  if(cacheable&&!livePayment)summaries.set(index||store,result);
  return result;
}
function trials(records: Row[],viewer: string){
  const rows=records.filter((row: Row)=>!row.shopPricing&&roles.visible(row,viewer));
  const groups=new Map();
  for(const row of rows){
    const key=roles.title(row.reviewRole)||'Роль не указана';
    if(!groups.has(key))groups.set(key,{orders:0,drafts:0});
    groups.get(key)[row.draft?'drafts':'orders']++;
  }
  return {total:rows.length,groups:Array.from(groups,([role,g])=>({role,...g}))};
}
function team({store,status,session,send,index,partial,trials:records}: { store: Store; status: Row; session: Session; send: Send; index: HistoryIndex; partial: boolean; trials: Row[] }){
  const {role,token}=session;
  if(!roles.allowed(role,'/team',false))return send(403);
  const {counts,recent,total,active,issues}=summary(store,index,records,role);
  return send(200,frame('Заказы отдела',reactScreen('teamScreen',{
    title:roles.title(role),syncedAt:status.syncedAt&&time(status.syncedAt),error:status.source==='error',
    partial,total,active,delivered:counts.delivered,lead:role==='lead',
    issues:role==='admin'?issues:[],recent:recent.map((r: Row[])=>({...r,at:time(r.at)})),
    counts:Object.keys(counts).filter(k=>k!=='other'||counts[k]).map(k=>({label:labels[k],count:counts[k]})),
    trials:trials(records||store.trials(),role)
  }),token,false,role));
}

const kinds: Row={breeder:'Заводчик',owner:'Владелец'};
const pets: Row={cat:'Кошки',dog:'Собаки',both:'Кошки и собаки'};
const {enteredNames,enteredKennels,savedBreeds,extraTitle,extraBreeds}=require('./kennelName.mts');
const fields=['city','kennel','breeds'];
const clarifications: Row={general:'Проверьте данные анкеты.',city:'Уточните город.',breeds:'Уточните породы питомцев.',pet:'Проверьте вид питомца.',kennel:'Уточните название питомника.'};
// Textareas post CRLF while the directory stores single-line notes.
const note=(v: string | undefined)=>typeof v==='string'?v.replace(/[\r\n\t]+/g,' ').trim():'';
const invalidNote=(v: string)=>v.length>500||/[\p{Cc}\p{Cf}]/u.test(v);
// Keep the staff and applicant projections explicit. Neither the applicant's
// notification email nor any credentials belong in a review or role preview.
function profileData(row: Row,live: boolean){
  const {id,status,kind,city,kennel,breeds,reviewer}=row;
  return {id,status,kind,city,kennel,breeds,...kind==='breeder'&&savedBreeds(kennel,breeds,row.kennelBreeds),
    kindTitle:kinds[kind],petTitle:pets[row.pet],
    reviewer:reviewer&&roles.title(reviewer),verified:!!row.verified_at,
    comment:row.comment||clarifications[row.reason]||clarifications.general,
    ...live&&{name:row.name,phone:row.phone,question:row.question}};
}
function requestData(row: Row){
  const {match,managers=[]}=row;
  return {...profileData(row,true),created:row.created_at&&time(row.created_at),due:row.due_at&&time(row.due_at),
    late:Date.parse(row.due_at)<Date.now(),manager:row.manager,
    managers:managers.map(({id,name,self}: { id: string; name: string; self: Row })=>({id,name,self})),
    match:match&&{ambiguous:match.ambiguous,manager:match.manager,fixed:match.manager&&match.managerId,
      subject:/^[uc][1-9]\d{0,9}$/.test(match.subject)?match.subject:undefined,name:match.name,orders:match.orders}};
}

function reviewLive({session,post,b,send,redirect,intake,current,page=1}: Handler & { intake: Row; current: () => boolean; page?: number }){
  if(!['admin','lead'].includes(session.role))return send(403);
  if(post){
    if(!require('../src/onec/identity').guid(b.id)||!['approve','clarify','reject'].includes(b.action!))return send(422);
    const approve=b.action==='approve';
    const allowed=approve?['manager','confirmMatch']:['comment'];
    if(Object.keys(b).some(k=>!['token','id','action',...allowed].includes(k)))return send(422);
    if(approve&&(!/^[1-9]\d{0,9}$/.test(b.manager!)||
      b.confirmMatch!==undefined&&b.confirmMatch!=='yes'))return send(422);
    const comment=note(b.comment);
    if(!approve&&(!comment||invalidNote(comment)))return send(422,'Укажите вопрос или причину отказа до 500 символов.','text/plain');
    const decision=approve?{manager:Number(b.manager),confirmMatch:b.confirmMatch==='yes'}:{comment};
    return intake.decide(session,{id:b.id,action:b.action,...decision}).then((result: Row)=>{
      if(!current())return send(403);
      if(approve&&!/^[uc][1-9]\d{0,9}$/.test(result?.subject))return send(409);
      return redirect(approve?'/tasks':'/applications');
    }).catch((e: Row)=>current()?send(e.public?409:503,frame('Проверка заявки',reactScreen('applicationError',{
      error:e.public?e.message:'Не удалось проверить заявку. Повторите попытку.'
    }),session.token,true,session.role)):send(403));
  }
  return intake.list(session,page).then(({rows,total,pages}: { rows: Row[]; total: number; pages: number })=>{
    if(!current())return send(403);
    if(page>1&&!rows.length)return redirect('/applications');
    return send(200,frame('Заявки на вступление',reactScreen('applicationQueue',{
      rows:rows.map(requestData),token:session.token,total,page,pages
    }),session.token,true,session.role));
  })
    .catch(()=>send(503,'Не удалось загрузить заявки. Обновите страницу.','text/plain'));
}

// Separately issued review logins use an isolated inbox.
function reviewApplication({session,post,b,send,redirect,applicationBox,intake,current,page}: Handler & { applicationBox: Row; intake: Row; current: () => boolean; page: number }){
  if(!roles.staff(session.role))return send(403);
  if(intake)return reviewLive({session,post,b,send,redirect,intake,current,page});
  const submitted=applicationBox.get();
  if(post){
    if(!['approve','reject'].includes(b?.action!)||typeof b.id!=='string'||
      Object.keys(b).some(k=>!['action','token','id','reason'].includes(k))||
      b.reason!==undefined&&(typeof b.reason!=='string'||!Object.hasOwn(clarifications,b.reason)))return send(422);
    if(!submitted||submitted.id!==b.id||submitted.status!=='pending')
      return send(409,'Заявка изменилась. Обновите страницу.','text/plain');
    applicationBox.set({...submitted,status:b.action==='approve'?'approved':'rejected',reviewer:session.role,
      ...(b.action==='reject'?{reason:b.reason||'general'}:{})});
    return redirect('/applications');
  }
  return send(200,frame('Заявки на вступление',reactScreen('applicationReview',{
    row:submitted&&profileData(submitted,false),token:session.token,clarifications
  }),session.token,true,session.role));
}

const smsTime=new Intl.DateTimeFormat('ru-RU',{timeStyle:'medium',timeZone:'Europe/Moscow'});
function smsChallenge({challenge,token,error,status=200,send,session,signin=false}: { challenge: Row; token: string; error: Row; status?: number; send: Send; session: Session; signin?: boolean }){
  const {id,phone,expiresAt,resendAt}=challenge;
  const screen=accessScreen({
    view:'challenge',token,challenge:id,error,signin,signedIn:!!session,
    ending:phone.slice(-4),expires:smsTime.format(expiresAt),resend:smsTime.format(resendAt)
  });
  return send(status,frame('Подтверждение телефона',screen,session?.token,false,session?.role,{},'apply'));
}

function application({session,post,b,send,redirect,applicationBox,notification,phoneNonce}: Handler & { applicationBox: Row; notification: Row; phoneNonce: string }){
  b??={};
  const {anonymous,profile,submit,verifiedPhone}=applicationBox||{};
  if(!anonymous&&session.role!=='applicant')return send(403);
  const submitted=applicationBox.get();
  const sessionOnly=applicationBox.sessionOnly;
  const {token}=session;
  // Older applications may have been sent before confirmation by SMS was available.
  if(profile&&submitted&&!submitted.verified_at&&['pending','clarify'].includes(submitted.status)){
    if(post)return send(409,'Сначала подтвердите номер телефона.','text/plain');
    return send(200,frame('Моя заявка',reactScreen('applicationConfirmation',{
      row:profileData(submitted,true),token,consent:privacy.consent
    }),session.token,false,session.role));
  }
  const needsSms=!!submit&&!submitted&&!verifiedPhone;
  // Never display a private notification address in staff review.
  const correcting=!sessionOnly&&(submit?submitted?.status==='clarify':submitted?.status==='rejected');
  const editing=!!profile&&submitted?.status==='pending';
  const editable=correcting||editing;
  const email=post?b.email:submitted&&!editable?'':notification?.get()||profile?.email||session.notificationEmail;
  const fixed=roles.shopper(profile?.intended)?profile.intended:profile&&submitted?.kind;
  const lockedName=profile?.name?.trim();
  const name=lockedName||(!post&&editable?submitted.name||'':b.name||'').trim().replace(/ +/g,' ');
  const phone=profile?.phone||verifiedPhone||b.phone||'';
  let error;
  const input=!post&&editable?submitted:b;
  const question=note(input.question);
  const data: Row={kind:typeof input.kind==='string'&&Object.hasOwn(kinds,input.kind)?input.kind:'',
    pet:typeof input.pet==='string'&&Object.hasOwn(pets,input.pet)?input.pet:''};
  if(!post&&!correcting&&roles.shopper(session.intended))data.kind=session.intended;
  if(!post&&fixed)data.kind=fixed;
  data.city=choices.shortText(input.city);
  data.kennel=data.kind==='owner'?'':enteredNames(input,'kennel');
  data.breeds=choices.breeds(input.breeds);
  if(data.kind==='breeder'){
    const prior=editable?savedBreeds(submitted.kennel,submitted.breeds,submitted.kennelBreeds):null;
    if(post){
      const submittedFields=enteredKennels(input,'kennel',prior?.unassignedBreeds);
      data.breeds=submittedFields?.breed||'';
      if(submittedFields){
        data.kennelBreeds=submittedFields.kennelBreeds;
        data.unassignedBreeds=submittedFields.unassignedBreeds;
      }
    }else if(prior)Object.assign(data,prior);
  }
  if(post){
    if(!submit&&b.action==='reset'&&Object.keys(b).every(k=>['action','token'].includes(k))){
      delete session.intended;
      applicationBox.set(null);
      return redirect('/application');
    }
    const extra=submit?['consent','consentVersion','question',...(!lockedName?['name']:[]),...(anonymous?['phone','password']:[])]:[];
    if(b.action!=='submit'||fixed&&b.kind!==fixed||
      Object.keys(b).some(k=>!extraTitle.test(k)&&!extraBreeds.test(k)&&!['action','token','kind','pet','email','correction',...fields,...extra].includes(k)))return send(422);
    if((editable||Object.hasOwn(b,'correction'))&&(!editable||b.correction!==submitted.id))
      return send(409,'Анкета уже изменилась. Обновите страницу.','text/plain');
    if(submitted&&!editable)return redirect('/application');
    const parsed=notificationEmail.parse(email);
    const number=submit&&require('./phoneRules.mts').normalize(phone);
    if(submit&&(!name||name.length>120||/[<>\p{Cc}\p{Cf}]/u.test(name)))error='Укажите имя и фамилию.';
    else if(submit&&!require('../src/phones').mobile(number))error='Укажите российский мобильный номер в формате +7 (9XX) XXX-XX-XX.';
    else if(anonymous&&(!verifiedPhone||b.password)&&(!b.password||b.password.trim().length<8))
      error='Введите не менее 8 символов без учёта пробелов по краям.';
    else if(anonymous&&Buffer.byteLength(b.password||'')>72)
      error='Пароль слишком длинный. Используйте до 72 латинских или 36 русских букв.';
    else if(submit&&invalidNote(question))error='Комментарий должен содержать не более 500 символов без служебных знаков.';
    else if(!data.kind||!data.pet)error='Выберите роль и вид питомца.';
    else if(!data.city||(!data.kennel&&data.kind==='breeder'))
      error='Укажите город. Для заводчика укажите питомник. В каждом названии от 2 до 80 символов без контактов и ссылок, в списке до 150 символов.';
    else if(!data.breeds)error='Укажите хотя бы одну породу. От 2 до 80 символов в названии, до '+choices.limit+' во всём списке.';
    else if(parsed===null)error=notificationEmail.error;
    else if(submit&&b.consent!=='yes')error='Для подачи заявки нужно согласие на обработку персональных данных.';
    else if(submit&&b.consentVersion!==privacy.versions.club)error='Условия обработки данных обновились. Прочитайте их и подтвердите согласие.';
    else if(submit)return submit({...data,name,phone:number,email:parsed,question,consent:b.consent,consentVersion:b.consentVersion,
      ...(anonymous&&{password:b.password}),...(editable&&{correction:b.correction})},notification);
    else{
      applicationBox.set({...data,id:randomUUID(),status:'pending'});
      if(Object.hasOwn(b,'email')){
        if(notification)notification.set(parsed);
        else session.notificationEmail=parsed;
      }
      return redirect('/application');
    }
  }
  const submitLabel=sessionOnly?'Сохранить черновик':needsSms?'Получить код по СМС':
    correcting?'Отправить повторно':editing?'Сохранить изменения':'Подать заявку';
  const editor=(!submitted||editable)?{
    token,data,kinds,pets,fixed,correction:editable?submitted.id:undefined,editing,error,name,phone,
    lockedName:!!lockedName,verifiedPhone:!!verifiedPhone,anonymous:!!anonymous,
    email:notificationEmail.fieldProps(email),question,consent:submit?privacy.consent:undefined,submitLabel
  }:undefined;
  const screen=reactScreen('applicationPage',{
    token,row:submitted&&profileData(submitted,!!submit),sessionOnly:!!sessionOnly,live:!!submit,correcting,needsSms,editor
  });
  return send(error?422:200,frame('Вступление в клуб',html`${screen}${anonymous&&phoneMask(phoneNonce)}
    ${editor&&phoneNonce&&require('./uiAssets.mts').entry('/applicationChoices.js',phoneNonce)}`,
    anonymous?undefined:session.token,false,anonymous?undefined:'applicant'));
}

module.exports={feed,summary,amountOf,team,application,reviewApplication,smsChallenge};
