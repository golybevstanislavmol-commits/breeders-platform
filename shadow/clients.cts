'use strict';
import type { Row, Client, HistoryEntry, HistoryIndex } from './serverTypes.cts';

const {phoneSet}=require('./history.cts');


const byName=new Intl.Collator('ru',{sensitivity:'base',numeric:true});
// Each refresh or admin decision produces a new immutable history index.
const directories=new WeakMap();
function directory(index: HistoryIndex,q?: string){
  if(!directories.has(index))directories.set(index,build(index));
  const people=directories.get(index);
  return q?index.matchPeople(q,people):people;
}
function build(index: HistoryIndex){
  const customers=[...index.cards.values()];
  // Ownership is resolved in the shared history index. Do not list a
  // second contact for a number already represented by a profile.
  const used=new Set(customers.flatMap(phoneSet));
  const linked=new Set(customers.map(u=>u.contactId).filter(Boolean));
  const people: (Partial<Client> & {subject: string; orders: HistoryEntry[]; kennel?: string})[]=customers.map(u=>({...u,subject:'u'+u.id,orders:index.forUser(u.id)}));
  // A contact without an account has a staff-only history. A shared,
  // unreviewed, reassigned or separately handled number grants no access.
  const standalone=new Map();
  for(const e of index.visible){
    const phone=e.origin==='v2'?e.contact?.phone:e.order?.primary;
    if(!phone||e.decided||e.needsReview||used.has(phone))continue;
    if(!standalone.has(phone))standalone.set(phone,[]);
    standalone.get(phone).push(e);
  }
  for(const c of index.contacts.values()){
    if(c.suspect||!['pending','customer'].includes(c.disposition)||linked.has(c.id)||used.has(c.phone))continue;
    people.push({name:c.name,phone:c.phone,kennel:c.kennel,city:c.city,subject:'c'+c.id,
      guest:true,contactId:c.id,orders:standalone.get(c.phone)||[]});
  }
  return people.sort((a,b)=>(Date.parse(b.orders[0]?.date||"")||0)-(Date.parse(a.orders[0]?.date||"")||0)||
    byName.compare(a.name||a.kennel||a.phone||'',b.name||b.kennel||b.phone||'')||byName.compare(a.subject,b.subject));
}
// Use the same staff-only history as the client card. No extra link is
// inferred from the recipient, a name or an unreviewed phone number.
const bySubject=new WeakMap();
function contact(index: HistoryIndex,subject: string,phone: string){
  if(!index?.contacts?.size||!/^c[1-9]\d*$/.test(subject))return;
  if(!bySubject.has(index))bySubject.set(index,new Map(directory(index).filter((u: Client)=>!u.id).map((u: Row)=>[u.subject,u])));
  const card=bySubject.get(index).get(subject);
  return card?.phone===phone?card:undefined;
}
function returning(index: HistoryIndex,subject: string,phone: string){
  const card=contact(index,subject,phone);
  return card?.orders.some((e: Row)=>e.sale&&!e.duplicate)?card:undefined;
}
function available(u: Client,buyer: Row){
  if(!buyer||buyer.stopped||buyer.phone!==u.phone)return false;
  return u.id?!buyer.pending&&(buyer.profileSubject||buyer.subject)==='u'+u.id :
    !buyer.profileSubject&&buyer.subject===u.subject;
}
function handle(options: Row){
  return require('./staffList.cts').handle({...options,kind:'clients'});
}
module.exports={handle,directory,available,contact,returning};
