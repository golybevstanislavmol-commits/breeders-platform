'use strict';
import type {Contact,Manager,SourceReport} from './historySource.cts';
export type Generation = SourceReport & {
  at?:number;
  siteManagers?:Map<string,{managerRef:string | null; managerId:number | null; manager:string}>;
  direct?:{state:string; count:number; managerCount:number; syncedAt:string | null; partial:boolean; stage?:string};
};
type Person = {id?:number; phone:string; name:string; city?:string; kennel?:string; verified?:string[]; orders?:HistoryEntry[]; subject?:string};
type OrderEntry = {
  ref:string; date:string; number:string; uid:number | null; lines:Row[]; total:number | null;
  managerRef:string | null; manager:string; sale:boolean; duplicate?:string;
};
type ArchiveEntry = OrderEntry & {
  origin:'archive'; id:string; group:string; order:Row; archiveDestination:boolean; row?:never; statusLabel:string; single:boolean;
  override:boolean; choice:unknown; automatic:boolean; needsReview:boolean; decided:boolean;
};
type HistoryEntry = ArchiveEntry | (OrderEntry & {origin:'site'; row:Row; order?:never; managerPending:boolean});
type DocumentPair = {pair:string; entry:ArchiveEntry; site:HistoryEntry; decision:Row | undefined; proof:string};
type Matcher = ((lines: Row[], stocks: null, legacy: boolean)=>Row[]) & {product?(line:Row,legacy:boolean):{id:number} | undefined};

import type { Row, Fields, Store, Snapshot, Client, HistoryIndex } from './serverTypes.cts';
// Derive unambiguous ownership on each snapshot. Manual decisions take
// precedence, including separations and decisions awaiting revalidation.
const {createHash}: typeof import('node:crypto')=require('node:crypto');
const {buyerOf}=require('./v2Checkout.cts');
const {purchase}=require('./actingCustomer.cts');
const {isCancelledStatus}=require('../src/services/archiveStatus');
const {ref:managerKey}=require('../src/onec/identity');
const {normalize,phoneSearch}: typeof import('./phoneRules.mts')=require('./phoneRules.mts');

const {amounts}: typeof import('./amount.mts')=require('./amount.mts');
const key='history/links/v1';
const hash=(parts: unknown)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const norm=(v: unknown)=>String(v??'').toLowerCase().replace(/ё/g,'е').trim().replace(/\s+/g,' ');
const rubles=(v: unknown)=>/^(?:руб(?:\.|ль|ли|лей)?|российский рубль|rub|rur|₽|643)$/i.test(String(v).trim());
const cents=(v: number | string | null | undefined)=>v!=null&&Number.isFinite(+v)?Math.round(+v*100):null;
const day=(t: string)=>Math.floor((Date.parse(t)+10800000)/86400000);
const numeral=(q: string)=>norm(q).replace(/^(?:заказ\s*)?[№#]?\s*/,'');
// Preserve manual history links made before a legacy profile's display role was filled.
const stamp=(u?: Client)=>u&&hash(u.guest?['guest',u.id,u.phone,u.contactId,u.epoch]:[u.id,u.phone,u.legacyFallback?null:u.role,u.epoch]);
const registered=(u: Client)=>u&&!u.guest&&!u.blocked&&u.phone&&(!u.membership||u.membership==='approved');
const phoneSet=(u: Person): string[]=>[u.phone,...u.verified||[]].filter(Boolean);
const names=(u: Person)=>[u.name,u.kennel,u.city].map(norm).join(' ');
const docKey=(o: Row)=>hash(['order',o.ref.toLowerCase()]);
const onePhone=(o: Row)=>!!o.primary&&!o.shared&&o.phones.length===1&&o.phones[0]===o.primary&&normalize(o.primary)===o.primary;
const individual=(o: Row)=>!onePhone(o)||!norm(o.name)&&!norm(o.kennel);
function groupKey(o: Row){
  // No blanket grants on a shared number, an unknown person or a document
  // with several potential owners. Keep even similar names separate.
  if(individual(o))return hash(['single',docKey(o),o.primary,o.phones,norm(o.name),norm(o.kennel)]);
  return hash(['contact',o.primary,norm(o.name),norm(o.kennel)]);
}
function statusOf(o: Row){
  if(o.lines.length&&o.lines.every((l: Row)=>l.cancelled)||isCancelledStatus(o.status||''))return 'Отменён';
  const status=({__proto__:null,Закрыт:'Закрыт',КВыполнению:'К выполнению',НаСогласовании:'На согласовании',
    КОбеспечению:'К обеспечению',КОтгрузке:'К отгрузке'} as Record<string, string | null>)[o.status]||o.status;
  return [status||(!o.posted?'Не проведён':'Проведён'),status&&!o.posted&&'не проведён',
    o.lines.some((l: Row)=>l.cancelled)&&'частичная отмена'].filter(Boolean).join(' · ');
}
const payment: Record<string,string>={paid:'Оплачен',partial:'Частично оплачен',unpaid:'Не оплачен',extra:'Переплата',review:'Оплата на сверке'};
function project(entry: Row){
  if(entry.origin==='site'||entry.origin==='v2')return {...purchase(entry.row.order),
    ref:entry.ref,origin:entry.origin,...(entry.origin==='v2'&&{number:entry.number,path:entry.path})};
  const o=entry.order;
  return {mirrored:true,origin:'archive',ref:entry.ref,number:o.num,date:o.date,status:o.status,statusLabel:entry.statusLabel,
    total:entry.total,receiving:'',payment:payment[o.payment?.state]||'',
    items:o.lines.map((l: Row)=>({name:l.name||l.sku||'Товар',sku:l.sku,qty:l.pack>0?l.pack:l.qty,
      pack:l.pack>0&&l.qty!==l.pack?l.qty+' ед. в заказе':'',unit:entry.total===null?null:cents(l.price),
      sum:entry.total===null?null:cents(l.vatTotal??l.amount),cancelled:l.cancelled}))};
}
function stats(list: Row[]){
  const sales=list.filter((x: Row)=>x.sale),days=[...new Set(sales.map((x: Row)=>day(x.date)).filter(Number.isFinite))].sort((a,b)=>b-a);
  const gaps=days.slice(1).map((v,i)=>days[i]!-v).sort((a,b)=>a-b),i=gaps.length>>1;
  const gap=gaps.length?Math.round((gaps[i]!+gaps[(gaps.length-1)>>1]!)/2):null;
  const total=sales.reduce((n: number,x: Row)=>n+x.total,0),goods=new Map<string,{name:string;qty:number}>();
  for(const e of sales)for(const l of e.lines){
    if(l.cancelled||!l.qty||!l.name&&!l.sku)continue;
    const id=l.sku||l.name,v=goods.get(id)||{name:l.name||l.sku,qty:0};
    v.qty+=Number(e.origin==='archive'&&l.pack>0?l.pack:l.qty);
    goods.set(id,v);
  }
  return {total,count:sales.length,average:sales.length?Math.round(total/sales.length):null,last:sales[0]?.date,
    gap,next:gap?new Date((days[0]!+gap)*86400000).toISOString():null,
    favorites:[...goods.values()].sort((a,b)=>b.qty-a.qty).slice(0,3)};
}
function signature(e: HistoryEntry){
  if(!e.uid||!e.total||!e.sale||!Number.isFinite(day(e.date))||e.row?.related?.ut?.ref||e.row?.ut?.ref)return;
  const lines=new Map<string,number>();
  for(const l of e.lines){
    if(l?.cancelled)continue;
    const qty=Number(e.origin==='archive'&&l?.pack>0?l.pack:l?.qty);
    if(!l?.sku||!Number.isFinite(qty)||qty<=0)return;
    lines.set(l.sku,(lines.get(l.sku)||0)+qty);
  }
  if(lines.size)return JSON.stringify([e.uid,day(e.date),e.total,[...lines].sort()]);
}
function compile(data: Generation,store: Store,profiles=store.profiles){
  const state=profiles.get(key)||{revision:0,groups:{},orders:{},audit:[]};
  const users=new Map<number,Client>(),cards=new Map<number,Client>(),byPhone=new Map<string,Set<Client>>();
  const byId=new Map<string,HistoryEntry>(),groups=new Map<string,ArchiveEntry[]>(),byUser=new Map<number,HistoryEntry[]>();
  const managers=new Map<number,Manager | null>(),byManagerRef=new Map<string,Manager | null>();
  for(const m of data.managers){
    managers.set(m.id,managers.has(m.id)?null:m);
    const id=managerKey(m.ref);
    if(id)byManagerRef.set(id,byManagerRef.has(id)?null:m);
  }
  function inheritManager(site: HistoryEntry | undefined,archive: Row,name=archive.manager){
    if(!site||site.manager||site.managerRef&&site.managerRef!==archive.managerRef)return;
    site.manager=name||'';
    site.managerRef=managerKey(archive.managerRef);
  }
  const contacts=new Map<string,Contact>(data.contacts.map((c: Contact)=>[c.phone,c]));
  const byDoc=new Map<string,HistoryEntry>(),possible=new Map<string,HistoryEntry[]>(),all: HistoryEntry[]=[];
  function add(e: HistoryEntry){
    if(byId.has(e.ref))throw Error('history_id');
    byId.set(e.ref,e);
    all.push(e);
  }
  // Guests are distinct staff records, even if someone registers with
  // the same telephone. They cannot be used for a personal login.
  const rows=[...store.currentOrders(true)],orderedGuests=new Map<number,string>();
  for(const row of rows){
    const buyer=buyerOf(row);
    if(buyer?.guest)orderedGuests.set(buyer.id,buyer.phone);
  }
  const unavailable=new Set<string>();
  for(const u of data.customers){
    if(registered(u))users.set(u.id,u);
    else if(!(u.guest&&u.staffOnly&&u.phone&&(u.deskCreated||orderedGuests.get(u.id)===u.phone))){
      // A competing account still exists even when it cannot sign in.
      for(const p of phoneSet(u))unavailable.add(p);
      continue;
    }
    cards.set(u.id,u);
    for(const p of phoneSet(u)){
      // A newly entered phone does not prove ownership of older documents.
      // Keep such matches available for an explicit administrator decision.
      if(u.applicationApproved&&!u.confirmedMatch||u.deskCreated)unavailable.add(p);
      if(!byPhone.has(p))byPhone.set(p,new Set());
      byPhone.get(p)!.add(u);
    }
  }
  // Only an explicit, verified c… → u… decision can move desk history to a
  // registered profile. Reuse the archive's competing-account checks.
  function contactAccount(phone: string){
    const matches=byPhone.get(phone);
    if(unavailable.has(phone)||matches?.size!==1)return;
    const [user]=matches;
    if(user?.matchedContact&&user.phone===phone&&users.has(user.id)&&
      user.matchedContact==='c'+contacts.get(phone)?.id)return user;
  }
  for(const row of rows){
    const o=row.order,buyer=buyerOf(row),u=cards.get(buyer?.id);
    // The current document may have been assigned in 1C after the site
    // snapshot. Only its explicit order link proves this association.
    const linked=managerKey(row.related?.ut?.ref);
    const live=linked&&data.siteManagers?.get(linked);
    const staff=managers.get(o.onec_manager_id??o.details?.onec_manager_id);
    const managerRef=managerKey(live?.managerRef)||managerKey(o.onec_manager_ref)||
      managerKey(o.details?.managerRef)||managerKey(staff?.ref);
    const assignee=managerRef&&managerRef!==managerKey(staff?.ref)?byManagerRef.get(managerRef):staff;
    const active=!!u&&buyer.phone===u.phone&&(!!buyer.guest===!!u.guest||buyer.guest&&u.convertedGuest);
    const e: HistoryEntry={origin:'site',ref:String(row.id),number:String(row.id),row,uid:active?u.id:null,date:o.created_at,
      lines:Array.isArray(o.items)?o.items.filter(Boolean):[],total:amounts(o)?.total??null,
      sale:['confirmed','delivered','shipped'].includes(o.status)&&Number(o.total)>0,
      managerRef,manager:assignee?.name||live?.manager||'',
      managerPending:!!linked&&!live&&!managerRef&&!staff};
    for(const ref of [row.related?.ut?.ref,row.ut?.ref])if(ref)byDoc.set(ref.toLowerCase(),e);
    const sign=signature(e);
    if(sign)possible.set(sign,[...possible.get(sign)||[],e]);
    add(e);
  }
  let duplicates=0;
  const known=new Set<string>(),paired=new Set<HistoryEntry>(),documentPairs=new Map<string,DocumentPair>();
  for(const o of data.orders){
    const doc=o.ref.toLowerCase(),existing=byDoc.get(doc),who=o.manager||managers.get(o.managerId)?.name||'';
    inheritManager(existing,o,who);
    if(existing||known.has(doc)){if(existing)paired.add(existing);duplicates++;continue}
    known.add(doc);
    const id=docKey(o),group=groupKey(o),single=individual(o);
    const override=state.orders[id];
    const choice=override||state.groups[group];
    const chosen=cards.get(choice?.uid);
    const valid=choice?.group===group&&(!choice.uid||!!chosen&&choice.stamp===stamp(chosen));
    // A shared document stays ambiguous even if filtering out a courier
    // left only one number. Never resolve by name, address or recipient.
    const phone=onePhone(o)&&o.primary;
    const hits: Set<Client> | undefined=phone&&byPhone.get(phone);
    const conflict=unavailable.has(phone)||hits?.size!>1;
    const automatic=!choice&&!conflict&&hits?.size===1;
    const uid=automatic?hits!.values().next().value!.id:valid&&chosen?chosen.id:null;
    const needsReview=!valid&&!automatic&&!!(choice||!phone||conflict);
    // A manual link can establish order visibility without establishing
    // that the recipient's address belongs to the chosen customer.
    const archiveDestination=!!phone&&!conflict&&!needsReview&&(!uid||cards.get(uid)?.phone===phone);
    const statusLabel=statusOf(o),total=rubles(o.currency)?cents(o.total):null;
    const entry: ArchiveEntry={origin:'archive',archiveDestination,ref:o.id<0?'d'+(-o.id):'a'+o.id,number:o.num,order:o,lines:o.lines,date:o.date,
      manager:who,managerRef:managerKey(o.managerRef),total,statusLabel,sale:o.posted&&total!=null&&total>0&&statusLabel!=='Отменён',
      id,group,single,override:!!override,choice,uid,automatic,needsReview,decided:!!valid||automatic};
    // Same basket on the same day is evidence for review, never a document link.
    // Bind decisions to both source documents, their buyer and their contents.
    const sign=signature(entry);
    for(const site of possible.get(sign!)||[]){
      const pair=hash([entry.id,site.ref,site.date,entry.date,sign,stamp(cards.get(uid!))]);
      const decision=state.documents?.[pair];
      documentPairs.set(pair,{pair,entry,site,decision,proof:hash([state.revision,pair])});
    }
    if(!groups.has(group))groups.set(group,[]);
    groups.get(group)!.push(entry);
    add(entry);
  }
  // A site order can account for just one document. An explicit 1C link
  // always takes precedence over earlier manual matching.
  for(const {entry,site,decision} of documentPairs.values()){
    if(decision?.action!=='merge'||paired.has(site)||entry.duplicate)continue;
    paired.add(site);
    inheritManager(site,entry);
    entry.duplicate=site.ref;
    entry.sale=false;
    duplicates++;
  }
  for(const [pair,{entry,site}] of documentPairs){
    if((entry.duplicate||paired.has(site))&&entry.duplicate!==site.ref)documentPairs.delete(pair);
  }
  const recent=(a: Row,b: Row)=>Date.parse(b.date)-Date.parse(a.date)||b.ref.localeCompare(a.ref);
  all.sort(recent);
  for(const rows of groups.values())rows.sort(recent);
  const visible=all.filter(e=>!e.duplicate);
  for(const e of visible)if(e.uid){
    if(!byUser.has(e.uid))byUser.set(e.uid,[]);
    byUser.get(e.uid)!.push(e);
  }
  const forUser=(uid: number)=>byUser.get(uid)||[];
  function candidates(e: ArchiveEntry){
    const hits=new Set<Client>();
    for(const phone of e.order.phones)for(const u of byPhone.get(phone)||[])hits.add(u);
    if(e.uid)hits.add(cards.get(e.uid)!);
    return [...hits];
  }
  function matchPeople<T extends Person>(q: string,people: T[]){
    const word=norm(q),phone=normalize(word),id=numeral(word),ids=new Set<string | number | undefined>();
    if(!word||word.length>120)return [];
    for(const e of visible)if(e.uid&&[e.number,e.row?.ut?.number,e.row?.related?.ut?.number].some(n=>n&&norm(n)===id))ids.add(e.uid);
    for(const u of people)if(!u.id&&u.orders?.some((e: HistoryEntry)=>norm(e.number)===id))ids.add(u.subject);
    const exact=ids.size>0||/^(?:заказ\s*[№#]?|[№#])/.test(word);
    const words=word.split(' '),partial=phoneSearch(word);
    return people.filter(u=>{
      if(exact)return ids.has(u.id||u.subject);
      if(phone)return phoneSet(u).includes(phone);
      if(u.id&&word==='u'+u.id)return true;
      const identity=names(u),phones=phoneSet(u);
      if(phones.some(partial.matches))return true;
      return word.length>=2&&words.every(term=>identity.includes(term)||phones.some(p=>p.includes(term)));
    });
  }
  function search(q: string,eligible?: (user: Client)=>boolean){
    const people=[...cards.values()];
    return matchPeople(q,eligible?people.filter(eligible):people).slice(0,20);
  }
  function proof(e: ArchiveEntry,scope: string | undefined,u?: Client){
    const target=scope==='group'?groups.get(e.group)!:[e];
    return hash([state.revision,e.id,scope,stamp(u),u?.name,u?.city,u?.kennel,u?.verified,
      target.map((x: Row)=>[x.id,x.group,x.uid,x.order.phones,x.order.name,x.order.kennel,x.order.city,x.order.street,x.date,x.total])]);
  }
  function saveDecision(changes: Row,event: Row){
    profiles.set(key,{...state,...changes,revision:state.revision+1,audit:[...state.audit.slice(-999),event]});
    return true;
  }
  function decideDocument(b: Fields,actor: Row){
    const match=documentPairs.get(b.pair!);
    if(!match||match.proof!==b.proof||b.ref!==match.entry.ref||b.uid||
       (profiles.get(key)?.revision??0)!==state.revision||
       !(match.decision?b.action==='undo':['merge','distinct'].includes(b.action!)))return false;
    const documents={...state.documents};
    const event={scope:'document',action:b.action,actor:actor.id,at:new Date().toISOString(),
      target:b.pair,document:match.entry.id,site:match.site.ref,before:match.decision?.action??null};
    if(b.action==='undo')delete documents[b.pair!];
    else documents[b.pair!]=event;
    return saveDecision({documents},event);
  }
  function decide(b: Fields,actor: Row){
    if(!actor?.id||actor.role!=='admin')return false;
    if(b.scope==='document')return decideDocument(b,actor);
    const e=byId.get(b.ref!),group=b.scope==='group',link=b.action==='link';
    if(e?.origin!=='archive'||!['link','separate'].includes(b.action!)||
       !['group','order'].includes(b.scope!)||group&&e.single)return false;
    const user=link&&cards.get(Number(b.uid));
    if(link&&(!user||String(user.id)!==b.uid)||!link&&b.uid)return false;
    if(b.proof!==proof(e,b.scope,user||undefined)||(profiles.get(key)?.revision??0)!==state.revision)return false;
    const record={group:e.group,uid:(user as Client | undefined)?.id||null,stamp:user?stamp(user):null,actor:actor.id,at:new Date().toISOString()};
    const bucket=group?'groups':'orders',target=group?e.group:e.id;
    const event={...record,target,scope:b.scope,before:state[bucket][target]?.uid??null};
    return saveDecision({[bucket]:{...state[bucket],[target]:record}},event);
  }
  function list(q: string,page: number,source: string){
    const word=norm(q),id=numeral(word),phone=normalize(word);
    const exact=/^(?:заказ\s*[№#]?|[№#])/.test(word)||/^\d{1,9}$/.test(id)&&byId.has(id);
    const found=visible.filter(e=>{
      if(source!=='all'&&source!==e.origin)return false;
      if(!word)return true;
      const r=e.row,o=e.order,u=cards.get(e.uid!);
      const numbers=[e.number,r?.ut?.number,r?.related?.ut?.number].filter(Boolean).map(norm);
      if(exact)return numbers.includes(id);
      const b=r?.related?.buyer,d=r?.order?.details;
      const phones=[...o?.phones||[],...u?phoneSet(u):[],...b&&!b.stopped&&!b.unavailable?
        [b.phone,d?.buyer_phone,d?.buyer?.phone,d?.phone,d?.recipientPhone]:[]];
      if(phone)return phones.some(p=>normalize(p)===phone);
      const values=[...numbers,...phones,u&&names(u),o?.name,o?.kennel,o?.status,b?.name,r?.order?.status];
      if(e.origin==='archive'&&e.archiveDestination)values.push(o?.city,o?.street);
      if(b&&!b.stopped&&!b.unavailable)values.push(r!.order.address,d?.name,d?.recipientName);
      return word.split(' ').every(s=>values.some(x=>norm(x).includes(s)));
    });
    return {total:found.length,rows:found.slice((page-1)*30,page*30).map(e=>e.row?store.get(e.ref):e),unified:{
      total:visible.length,source,archive:visible.filter(e=>e.origin==='archive').length,at:data.at,direct:data.direct}};
  }
  return {byId,groups,contacts,contactAccount,users,cards,visible,duplicates,documentPairs,forUser,search,matchPeople,candidates,proof,decide,list,
    direct:data.direct,managers,byManagerRef,owners:data.owners,revision:state.revision};
}
function customerOrder(e: Row,match: Matcher | null,display=require('./staffOrder.mts').project(e)){
  // Only copy public display fields. The full staff projection also holds
  // contacts, internal references, comments and reconciliation data.
  const {number,status,tone,active,due,shipDate,requested,method,address,warehouse,payMethod,payLabel,pay,payDisplay,total,provisional}=display;
  const {paymentView,paymentSummary}=display;
  const d=e.row?.order?.details;
  // A historic telephone match can establish order ownership, not the
  // identity of a recipient. Keep their street out of the customer's view.
  const ownAddress=e.origin==='archive'?
    e.archiveDestination&&e.uid&&!e.needsReview&&!e.duplicate:
    d&&!d.for_other&&!d.recipientOther&&!d.recipientPhone;
  const source=e.origin==='v2'?e.lines.filter((l: Row)=>l.id&&l.packKey):e.lines;
  const order=project(e);
  if(e.origin==='archive'&&require('./staffOrder.mts').archivedLink(e))order.payment=payMethod;
  const buyer=e.row?.related?.buyer;
  if(e.row&&!buyer?.stopped&&!buyer?.unavailable)
    Object.assign(order,require('./actingCustomer.cts').customerNotes(e.row.order));
  // Only the public product ID can cross the customer boundary. An explicit
  // null also prevents a weaker SKU fallback if a historical pack changed.
  if(match?.product)order.items.forEach((item: Row,i: number)=>{
    item.photoId=match.product!(e.lines[i],e.origin==='archive')?.id??null;
  });
  return {...order,displayNumber:number,statusLabel:status,total,provisional,tone,active,due,shipDate,requested,method,
    address:method==='Самовывоз'||ownAddress?address:'',warehouse,payMethod,payLabel,pay,
    ...(payDisplay&&{payDisplay}),
    ...(paymentView&&{paymentView:{label:paymentView.label,tone:paymentView.tone,
      ...(paymentView.advice&&{advice:paymentView.advice}),
      history:paymentView.history.map(([at,text]:[string,string])=>[at,text])}}),
    ...(paymentSummary&&{paymentSummary:{paid:paymentSummary.paid,due:paymentSummary.due,
      ...(paymentSummary.checkedAt&&{checkedAt:paymentSummary.checkedAt}),
      ...(paymentSummary.previous!=null&&{previous:paymentSummary.previous})}}),
    reorder:match?match(source,null,e.origin==='archive'):[]};
}
function purchases(index: HistoryIndex,uid: number,snapshot: Snapshot | null,preview=false){
  if(!index.users.has(uid)&&!preview)return [];
  const records=index.forUser(uid);
  if(!records.length)return [];
  const match=require('./catalog.cts').ready(snapshot)?require('./deskRepeat.cts').matcher(snapshot):null;
  return records.map((e: Row)=>customerOrder(e,match));
}
export type Compile = typeof compile;
module.exports={compile,stats,project,purchases,customerOrder,stamp,phoneSet,key};
