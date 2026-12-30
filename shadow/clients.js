'use strict';
const roles=require('./roles');
const {html,frame,tokenField,icon,time}=require('./view').helpers;
const {phoneSet}=require('./history');

const pageSize=25;
const byName=new Intl.Collator('ru',{sensitivity:'base',numeric:true});
// Each refresh or admin decision produces a new immutable history index.
const directories=new WeakMap();
function directory(index,q){
  if(!directories.has(index))directories.set(index,build(index));
  const people=directories.get(index);
  return q?index.matchPeople(q,people):people;
}
function build(index){
  const customers=[...index.cards.values()];
  // The same person can be represented by a guest and a contact. Only an
  // explicit contact ID is a link. Never infer a profile from a phone number.
  const used=new Set(customers.flatMap(phoneSet));
  const linked=new Set(customers.map(u=>u.contactId).filter(Boolean));
  const people=customers.map(u=>({...u,subject:'u'+u.id,orders:index.forUser(u.id)}));
  // A contact without an account has a staff-only history. A shared,
  // unreviewed, reassigned or separately handled number grants no access.
  const standalone=new Map();
  for(const e of index.visible){
    const phone=e.order?.primary;
    if(!phone||e.uid||e.choice||e.decided||used.has(phone))continue;
    if(!standalone.has(phone))standalone.set(phone,[]);
    standalone.get(phone).push(e);
  }
  for(const c of index.contacts.values()){
    if(c.suspect||!['pending','customer'].includes(c.disposition)||linked.has(c.id)||used.has(c.phone))continue;
    people.push({name:c.name,phone:c.phone,kennel:c.kennel,city:c.city,subject:'c'+c.id,
      guest:true,orders:standalone.get(c.phone)||[]});
  }
  return people.sort((a,b)=>(Date.parse(b.orders[0]?.date)||0)-(Date.parse(a.orders[0]?.date)||0)||
    byName.compare(a.name||a.kennel||a.phone,b.name||b.kennel||b.phone)||byName.compare(a.subject,b.subject));
}
function available(u,buyer){
  if(!buyer||buyer.stopped||buyer.phone!==u.phone)return false;
  return u.id?!buyer.pending&&(buyer.profileSubject||buyer.subject)==='u'+u.id :
    !buyer.profileSubject&&buyer.subject===u.subject;
}
function row(u,buyer){
  const name=u.name||u.kennel||'Без имени',last=u.orders[0];
  const info=[u.kennel&&u.kennel!==name&&u.kennel,u.city].filter(Boolean).join(' · ');
  const person=html`<span><b>${name}</b>${info&&html`<small>${info}</small>`}</span>`;
  const stats=html`<span>Заказов · ${u.orders.length}${last&&html`<small>№ ${last.number} · ${time(last.date).split(',')[0]}</small>`}</span>`;
  return html`<li>
    <a class="ll-client-main" href="/history/${u.subject}">${person}<span>${u.phone}</span>${stats}${icon('chevron-right',17)}</a>
    ${available(u,buyer)&&html`<a class="ll-client-order" href="/manager/v2-orders/new?subject=${u.subject}" aria-label="${buyer.pending?'Создать заявку':'Создать заказ'} · ${name}">${icon('circle-plus',18)}${buyer.pending?'Заявка':'Заказ'}</a>`}
  </li>`;
}
async function handle({index,clientFor,orderCards,current,session,post,b,send,phoneNonce}){
  if(!roles.staff(session.role))return send(403);
  const q=post?b.q?.trim()||'':'',page=Number(post?b.page??1:1);
  if(q.length>120||q.includes('\0')||!Number.isInteger(page)||page<1||page>1000000)return send(422);
  const {token,role}=session;
  const results=index?directory(index,q):[],pages=Math.ceil(results.length/pageSize);
  const part=results.slice((page-1)*pageSize,page*pageSize);
  const buyers=new Map();
  if(clientFor&&part.length){
    try{
      const cards=orderCards?await orderCards(part.map(u=>u.subject)):await Promise.all(part.map(u=>clientFor(u.subject)));
      for(const card of cards)if(card)buyers.set(card.profileSubject||card.subject,card);
    }catch{/* Leave history available if creating orders is temporarily unavailable. */}
    if(!current())return send(403);
  }
  const link=(n,label)=>html`<button class="quiet" name="page" value="${n}">${label}</button>`;
  const body=html`<section class="ll-clients">
    <div class="heading"><h1>Клиенты</h1>${index&&html`<span>${q?'Найдено':'Всего'} · ${results.length}</span>`}</div>
    <form class="ll-client-find" role="search" method="post" action="/clients" autocomplete="off">
      ${tokenField(token)}
      <input type="search" name="q" value="${q}" data-phone="search" maxlength="120"
        aria-label="Имя, телефон, питомник, город или номер заказа" placeholder="Имя, телефон, питомник, город или № заказа">
      <button aria-label="Найти">${icon('search',19)}<span>Найти</span></button>
    </form>
    ${q&&html`<a href="/clients">Все клиенты</a>`}
    ${!index?html`<p role="status">Обновляем данные. Попробуйте снова через минуту.</p>`:
      part.length?html`<ul>${part.map(u=>row(u,buyers.get(u.subject)))}</ul>`:html`<p role="status">Клиенты не найдены.</p>`}
    ${pages>1&&html`<form class="pager" method="post" action="/clients">
      ${tokenField(token)}<input type="hidden" name="q" value="${q}">
      ${page>1&&link(page-1,'Назад')}<span>${page} из ${pages}</span>${page<pages&&link(page+1,'Далее')}
    </form>`}
    ${phoneNonce&&html`<script src="/deskPhone.js" nonce="${phoneNonce}" defer></script>`}
  </section>`;
  return send(index?200:503,frame('Клиенты',body,token,false,role));
}
module.exports={handle,directory,available};
