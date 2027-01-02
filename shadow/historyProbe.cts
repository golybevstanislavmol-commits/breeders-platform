'use strict';
import type {ShopperRole} from './roles.mts';

type Prior = {
  automatic: number; review: number; reviewGroups: number; siteProfiles: number; matched: number; orders: number;
  earlierProfiles: number; earlier: number; registeredEarlier: number; guestEarlier: number; private: boolean;
  consistent: boolean; byNumber?: boolean; staff?: boolean; shopper?: boolean;
};
type ProbeReport = {
  ok: boolean; state: unknown; managers?: ReturnType<typeof managerCheck>; reportAccess?: Record<string,number>;
  clients?: {count:number; unique:boolean; byNumber:boolean; matched100:boolean; prior: Prior; manager?:boolean; lead?:boolean};
  archive?: number; registered?: number; amountKnown?: number;
  [field: string]: unknown;
};
type CardOptions = {store: Store; catalog: ()=>Snapshot | null; cache?: {get(snapshot:Snapshot | null,id:string,size:number): Promise<{bytes?:Buffer} | null>}};
type CardReport = {
  cards:number; unique:number; documentReview:number; repeat:number; editable:number; paymentChanges:number; customers:number;
  buyerCards:number; breeder:number; owner:number; lines:number; photos:number; buyerPhotos:number; diagnostics:number;
  mismatch:number; errors:number; noImage:number; unmatched:number; links:number; buyerLinks:number; buyerStats:number;
  withNotes:number; withDeliveryNotes:number; named:number;
  delivery:{checked:number; paid:number; provisional:number; postedWithSameTotal:number};
  checkAssignment?: Record<string,boolean>; adminOnly?: boolean; managerScope?:boolean; leadScope?:boolean;
  samples?:number; loaded?:number;
};

import type { Row, Fields, Store, Snapshot, Client, HistoryEntry, HistoryIndex, HistoryService } from './serverTypes.cts';
// Private release test. Never creates a session, writes a real decision, calls
// the checkout or returns order/customer identifiers, purchase amounts or HTML.
const {compile,purchases,stats,key}=require('./history.cts');
const views=require('./historyView.cts');
const repeat=require('./deskRepeat.cts');
const shop=require('./shop.cts');
const {randomUUID,createHash}: typeof import('node:crypto')=require('node:crypto');
const {summary}=require('./historyReport.cts');
const roles: typeof import('./roles.mts')=require('./roles.mts');

// Exercise both the HTTP permission and the handler with the same live
// archive. Only pass/fail flags and status codes leave the private probe.
function reportAccess(history: HistoryService){
  const path='/history/report',out: Record<string,number>={};
  for(const role of roles.names){
    const expected=role==='admin'||role==='lead';
    const session={role,identity:{role},token:randomUUID()};
    const status=views.handle({history,path,post:false,session,send:(code: number,body: string)=>
      code===200&&body.includes('Оборот за всё время')?200:code===403&&!body?403:0});
    const link=roles.staff(role)&&views.controls({},role).content.includes('href="'+path+'"');
    out[role]=roles.allowed(role,path,false)===expected&&!roles.allowed(role,path,true)&&
      link===expected&&status===(expected?200:403)?status:0;
  }
  return out;
}

// Compare the release against an independent, read-only census. Never
// return a per-order digest, document key, manager name or monetary value.
function managerCheck(data: Row,live: HistoryIndex,docs: HistoryEntry[],store: Store){
  const digest=(rows: string[])=>createHash('sha256').update(rows.sort().join('\n')).digest('hex');
  const exact=docs.filter((e: HistoryEntry)=>data.exactManagers?.has(e.order.ref));
  const sales=docs.filter((e: Row)=>e.sale);
  const report=summary(live);
  const {html,rub}=require('./view.cts').helpers;
  const page=views.report(live).content;
  const metrics=page.replace(/<a class="ll-h-missing" [^>]*>([^<]*)<\/a>/g,'$1');
  const metric=(label: string,value: number)=>metrics.includes(html`<dt>${label}</dt><dd>${value.toLocaleString('ru-RU')}</dd>`.content);
  const allSales=live.visible.filter((e: Row)=>e.sale);
  const assigned=live.visible.filter((e: Row)=>e.manager?.trim()&&(e.origin==='site'||e.managerRef)).length;
  const rendered=metric('С менеджером 1С',assigned)&&metric('Без менеджера',live.visible.length-assigned)&&
    metric('В продажах',allSales.length)&&metric('Вне продаж',live.visible.length-allSales.length)&&
    page.includes(html`<h2>Оборот за всё время</h2><strong>${rub(allSales.reduce((n: number,e: Row)=>n+e.total,0))}</strong>`.content);
  const session={role:'manager',token:randomUUID()};
  const exactShown=exact.filter((e: Row)=>e.manager&&views.row(e).content.includes(html`<small>${e.manager}</small>`.content)&&
    views.archive(e,live,session,'').content.includes(html`<dt>Менеджер 1С</dt><dd>${e.manager}</dd>`.content)).length;
  const sum=(field: string)=>report.rows.reduce((n: number,r: Row)=>n+r[field],0);
  const prior=compile({...data,orders:data.orders.map((o: Row)=>data.exactManagers?.has(o.ref)?
    {...o,managerRef:null,managerId:null,manager:''}:o)},store);
  const changed=live.visible.filter((e: HistoryEntry)=>{
    const prev=prior.byId.get(e.ref);
    return !prev||['origin','uid','sale','statusLabel','total','date','duplicate'].some(f=>prev[f]!==e[f]);
  }).length;
  return {
    assigned:report.assigned,missing:report.missing,distinct:new Set(docs.map((e: Row)=>e.managerRef).filter(Boolean)).size,
    exact:exact.length,exactAssigned:exact.filter((e: Row)=>e.managerRef&&e.manager).length,exactSales:exact.filter((e: Row)=>e.sale).length,
    rendered,exactShown,archiveSales:sales.length,outsideSales:docs.length-sales.length,
    fingerprint:digest(docs.map((e: HistoryEntry)=>e.order.ref+':'+e.managerRef)),
    salesFingerprint:digest(sales.map((e: HistoryEntry)=>e.order.ref+':'+e.total)),
    preserved:!changed&&live.visible.length===prior.visible.length&&prior.duplicates===live.duplicates,
    balanced:sum('orders')===live.visible.length&&sum('documents')===docs.length&&sum('archive')===sales.length&&
      sum('site')===live.visible.filter((e: HistoryEntry)=>e.origin==='site'&&e.sale).length&&
      sum('total')===live.visible.reduce((n: number,e: Row)=>n+(e.sale?e.total:0),0)
  };
}
// Inspect the published index before simulating any admin action. Return
// only aggregate counts. A guest preview is never a personal login.
async function previousOrders(live: HistoryIndex,directory: (Client & {orders:HistoryEntry[]})[],docs: HistoryEntry[],snapshot: Snapshot){
  const automatic=docs.filter((e: Row)=>e.automatic),pending=docs.filter((e: Row)=>e.needsReview);
  const out: Prior={automatic:automatic.length,review:pending.length,reviewGroups:new Set(pending.map((e: Row)=>e.group)).size,
    siteProfiles:0,matched:0,orders:0,earlierProfiles:0,earlier:0,registeredEarlier:0,guestEarlier:0,
    private:true,consistent:true};
  out.consistent=automatic.every((e: HistoryEntry)=>e.uid&&!e.choice&&!e.order.shared&&e.order.phones.length===1&&
    e.order.phones[0]===e.order.primary&&live.candidates(e).length===1&&live.forUser(e.uid).includes(e))&&
    pending.every((e: HistoryEntry)=>!e.uid&&!e.decided);
  let sample;
  for(const u of directory){
    if(!u.id)continue;
    const site=u.orders.filter((e: HistoryEntry)=>e.origin==='site');
    const preview=purchases(live,u.id,null,true),own=purchases(live,u.id,null);
    out.private&&=preview.length===u.orders.length&&preview.every((e: HistoryEntry,i: number)=>e.ref===u.orders[i]!.ref&&
      live.byId.get(e.ref).uid===u.id&&!live.byId.get(e.ref).needsReview)&&
      (u.guest?!own.length:own.length===preview.length&&own.every((e: HistoryEntry,i: number)=>e.ref===preview[i].ref));
    if(!site.length)continue;
    out.siteProfiles++;
    const old=u.orders.filter((e: Row)=>e.automatic);
    if(!old.length)continue;
    out.matched++;
    out.orders+=old.length;
    const first=Math.min(...site.map((e: HistoryEntry)=>Date.parse(e.date)));
    const before=old.filter((e: HistoryEntry)=>Date.parse(e.date)<first);
    if(!before.length)continue;
    out.earlierProfiles++;
    out.earlier+=before.length;
    if(u.guest)out.guestEarlier++;
    else out.registeredEarlier++;
    if(!sample||sample.u.guest&&!u.guest)sample={u,e:before[0]!};
  }
  if(sample){
    const {u,e}=sample,role='manager',token=randomUUID(),kind=u.role||'breeder';
    out.byNumber=require('./clients.cts').directory(live,'№ '+e.number).some((c: Row)=>c.id===u.id);
    out.staff=await views.handle({history:{current:()=>live},path:'/history/u'+u.id,post:false,
      session:{role,identity:{role},token},send:(code: number,body: string)=>code===200&&body.includes('href="/history/'+e.ref+'"')&&
        body.includes('Заказы · '+u.orders.length+'<')});
    const session={role:kind,token,purchases:purchases(live,u.id,snapshot,!!u.guest)};
    const {html}=require('./view.cts').helpers,number=require('./staffOrder.mts').number(e);
    const args={session,token,kind,role:kind,path:'/purchases',snapshot,current:()=>true};
    out.shopper=await shop.handle({...args,
      send:(code: number,body: string)=>code===200&&body.includes(html`href="/purchases?order=${e.ref}">Заказ № ${number}</a>`.content)})&&
      await shop.handle({...args,purchaseRef:e.ref,
        send:(code: number,body: string)=>code===200&&body.includes('class="order-card"')&&body.includes(html`Заказ № ${number}</h1>`.content)});
  }
  return out;
}
async function check({history,store,snapshot,desk}: { history: HistoryService; store: Store; snapshot: Snapshot; desk: Row }){
  const data=history.probe(),live=history.current(),out: ProbeReport={ok:false,state:history.state()};
  if(!data||!live)return out;
  const docs=live.visible.filter((e: HistoryEntry)=>e.origin==='archive'),sites=live.visible.length-docs.length;
  out.managers=managerCheck(data,live,docs,store);
  out.reportAccess=reportAccess(history);
  const clients=require('./clients.cts');
  const target=live.visible.find((e: HistoryEntry)=>e.uid&&e.number==='100')||live.visible.find((e: HistoryEntry)=>e.uid);
  const found=target&&clients.directory(live,'№ '+target.number).some((u: Client)=>u.id===target.uid);
  const directory=clients.directory(live);
  out.clients={count:directory.length,unique:new Set(directory.map((u: Row)=>u.subject)).size===directory.length,
    byNumber:!!found,matched100:target?.number==='100'&&!!found,
    prior:await previousOrders(live,directory,docs,snapshot)};
  for(const role of ['manager','lead'] as const){
    const who={role,token:randomUUID()};
    out.clients[role]=await clients.handle({index:live,session:who,post:true,b:{q:'№ '+target?.number},
      clientFor:desk?.buyers?.client,orderCards:desk?.buyers?.orderCards,current:()=>true,
      send:(code: number,html: string)=>code===200&&html.includes('data-section="clients"')&&
        html.includes('href="/history/u'+target?.uid+'"')&&html.includes('new?subject=u'+target?.uid+'"')});
  }
  const multi=[...live.groups.values()].filter(g=>g.length>1);
  Object.assign(out,{archive:docs.length,sites,groups:live.groups.size,matchedGroups:multi.filter(g=>live.candidates(g[0]).length).length,
    registered:live.users.size,staffOnly:live.cards.size-live.users.size,managerKnown:docs.filter((e: Row)=>e.manager).length,
    amountKnown:docs.filter((e: Row)=>e.total!==null).length,cancelled:docs.filter((e: Row)=>e.statusLabel==='Отменён').length,
    partialPayments:docs.filter((e: HistoryEntry)=>e.order.payment?.state==='partial').length,direct:data.direct.state,
    fresh:data.direct.count,partial:data.direct.partial,stage:data.direct.stage||'',duplicates:live.duplicates});
  const next=repeat.matcher(snapshot);
  const products=new Set(snapshot.products.filter((p: Row)=>p.linked&&p.owner>0&&p.breeder>0).map((p: Row)=>p.id));
  // V1 creates guest cards for orders entered by phone. Prove that such
  // cards can be reconciled by staff but cannot become personal accounts.
  // Separately exercise the administrator's explicit profile search, even
  // when no registered account has the same old phone. No persisted grants.
  const eligible=(e: Row)=>e.sale&&next(e.lines,null,true).some((l: Row)=>l.p&&products.has(l.p.id)&&l.qty<=999);
  const groups=multi.filter(g=>g.length<=100);
  const usable=groups.map(g=>g.find(eligible)).filter(Boolean);
  out.repeatGroups=usable.length;
  const entry=usable.find(e=>live.candidates(e).some((u: Row)=>u.guest))||usable[0];
  if(!entry)return out;
  const hits=live.candidates(entry);
  const registered=hits.find((u: Row)=>!u.guest);
  const user=registered||[...live.users.values()].find(u=>live.forUser(u.id).length)||live.users.values().next().value;
  if(!user)return out;
  out.manualSelection=!registered;
  const actor={id:randomUUID(),role:'admin'},token=randomUUID(),profiles=new Map();
  const before=store.profiles.get(key)?.revision??0;
  const source={...data,orders:live.groups.get(entry.group).map((e: HistoryEntry)=>e.order),customers:[user]};
  const index=()=>compile(source,store,profiles);
  const first=index(),e=first.byId.get(entry.ref);
  const command=(idx: Row,scope: string,link: boolean,person=user)=>({scope,action:link?'link':'separate',ref:e.ref,
    ...(link?{uid:String(person.id)}:{}),proof:idx.proof(idx.byId.get(e.ref),scope,link?person:undefined)});
  const guest=hits.find((u: Row)=>u.guest);
  if(guest){
    const sandbox=new Map();
    const staff=()=>compile({...source,customers:[guest,user]},store,sandbox);
    const start=staff();
    const attached=start.decide(command(start,'group',true,guest),actor);
    const saved=staff();
    out.guestProtected=attached&&saved.forUser(guest.id).some((x: Row)=>x.ref===e.ref)&&!saved.users.has(guest.id)&&
      !purchases(saved,guest.id,snapshot).length&&!saved.forUser(user.id).some((x: Row)=>x.ref===e.ref);
  }
  const query='u'+user.id;
  out.details=first.search(query).some((u: Client)=>u.id===user.id)&&views.compare(e,first,token,query).content.includes('/history/confirm')&&
    views.archive(e,first,{role:'manager',token},'').content.includes('Повторить заказ')&&
    views.report(live).content.includes('Продажи по менеджерам');
  // A second profile sharing the order's phone must prevent disclosure
  // until an administrator selects the customer.
  const conflict=compile({...source,customers:[-1,-2].map(id=>({...user,id,phone:e.order.primary,verified:[]}))},store,new Map());
  out.closed=[-1,-2].every(id=>conflict.forUser(id).every((r: Row)=>r.origin==='site'));
  const body=command(first,'group',true);
  out.managerDenied=!first.decide(body,{...actor,role:'manager'});
  out.linked=first.decide(body,actor)&&!first.decide(body,actor);
  const linked=index(),list=linked.forUser(user.id);
  out.linked&&=list.filter((e: HistoryEntry)=>e.origin==='archive').length>1;
  out.chronology=list.every((e: HistoryEntry,i: number)=>!i||Date.parse(e.date)<=Date.parse(list[i-1].date));
  out.sums=stats(list).count>0&&stats(list).total>0;
  out.byNumber=linked.list('№ '+e.number,1,'archive').rows.some((r: Row)=>r.ref===e.ref);
  const rows=purchases(linked,user.id,snapshot);
  for(const kind of ['breeder','owner']){
    const session={role:kind,token,purchases:rows};
    const args={session,token,kind,role:kind,path:'/purchases',snapshot,current:()=>true};
    const visible=await shop.handle({...args,send:(code: number,html: string)=>code===200&&html.includes('href="/purchases?order='+e.ref+'#repeat"')})&&
      await shop.handle({...args,purchaseRef:e.ref,send:(code: number,html: string)=>code===200&&html.includes('name="ref" value="'+e.ref+'"')});
    const copied=await shop.handle({...args,path:'/cart',post:true,b:{token,kind,action:'repeatPurchase',ref:e.ref},
      send:()=>false,redirect:(to: string)=>to==='/cart'});
    out[kind]=!!(visible&&copied&&shop.size(session)>0);
  }
  try{
    const data=await repeat.load({store,desk,snapshot,session:{role:'manager'},id:e.ref,key:'u'+user.id,
      archiveService:{current:()=>linked}});
    out.managerRepeat=!!data?.repeat?.lines.some((l: Row)=>l.p?.id&&products.has(l.p.id));
  }catch{out.managerRepeat=false}
  out.separated=linked.decide(command(linked,'order',false),actor);
  const after=index();
  out.separated&&=after.forUser(user.id).length===list.length-1&&!after.forUser(user.id).some((r: Row)=>r.ref===e.ref);
  out.unchanged=before===(store.profiles.get(key)?.revision??0);
  out.ok=out.guestProtected!==false&&sites>0&&out.archive!>0&&out.registered!>0&&out.amountKnown!>0&&
    ['details','closed','managerDenied','linked','chronology','sums','byNumber','breeder','owner','managerRepeat',
      'separated','unchanged'].every(k=>out[k]===true);
  return out;
}

// Once per Shadow start, exercise the same list projections on the loaded
// snapshot. No extra database or 1C queries and no customer values in logs.
function staffLists(index: HistoryIndex){
  const {select,read,project}=require('./staffList.cts');
  const {directory}=require('./clients.cts');
  const {list}=require('./staffView.cts');
  const session={role:'manager',token:randomUUID()},people=directory(index);
  const run=(kind: string,args: Row={})=>select({kind,index,people,session,state:read(args,kind)});
  const screen=(model: Row)=>list(model,{buyers:new Map(),session});
  const orders=run('orders'),clients=run('clients');
  const rows=index.visible.map((e: Row)=>project(e,index));
  const count=(fn: (r: Row)=>unknown)=>rows.reduce((n: number,r: Row)=>n+Number(!!fn(r)),0);
  // One reason per copied site order. Only fixed codes and aggregate
  // counts are logged, never the underlying invoice, amount or customer.
  const policies=index.visible.filter((e: HistoryEntry)=>e.origin==='site').map((e: HistoryEntry)=>
    require('./siteEligibility.cts').eligibility(e.row));
  const blocked: Record<string,number>={};
  for(const p of policies)if(!p.canPay&&!p.canEdit){
    const code=p.block||'protected';
    blocked[code]=(blocked[code]||0)+1;
  }
  const pair=rows.find((r: Row)=>r.number.includes(' — ')&&r.subject);
  const sample=rows.find((r: Row)=>r.due&&r.payMethod!=='Не указан'&&r.address);
  const found=pair&&run('orders',{q:'№ '+pair.number});
  const filtered=sample&&run('orders',{sort:'due',filters:JSON.stringify({due:sample.due,payMethod:[sample.payMethod]})});
  return {
    editable:policies.filter((p: Row)=>p.canEdit).length,paymentChanges:policies.filter((p: Row)=>p.canPay).length,blocked,
    orders:orders.total,clients:clients.total,paired:count((r: Row)=>r.number.includes(' — ')),
    address:count((r: Row)=>r.address),dated:count((r: Row)=>r.due),kennel:count((r: Row)=>r.kennel),
    method:count((r: Row)=>r.payMethod!=='Не указан'),manager:count((r: Row)=>r.manager),
    orderSearch:!!found?.rows.some((r: Row)=>r.path===pair.path),
    clientSearch:!!pair&&run('clients',{q:pair.number}).rows.some((u: Row)=>u.subject===pair.subject),
    filter:!!filtered?.total&&filtered.rows.every((r: Row)=>r.due===sample.due&&r.payMethod===sample.payMethod),
    render:orders.total===rows.length&&clients.total===people.length&&
      screen(orders).includes('sl-delivery')&&screen(clients).includes('sl-last')
  };
}
// Run on the already loaded snapshot. Yield between batches, retain no
// pages, and expose only aggregate counts.
async function orderCards(base: HistoryIndex,{store,catalog,cache}: CardOptions){
  const changes=require('./orderChanges.cts'),index=changes.project(base,store);
  const view=require('./view.cts'),{html,rub}=view.helpers,customer=require('./customerHistory.cts');
  const {project}=require('./staffOrder.mts'),{order}=require('./staffView.cts');
  const session={role:'manager',token:randomUUID()},paths=new Set<string>();
  const out: CardReport={cards:0,unique:0,documentReview:index.documentPairs?.size||0,repeat:0,editable:0,paymentChanges:0,customers:0,
    buyerCards:0,breeder:0,owner:0,lines:0,photos:0,buyerPhotos:0,diagnostics:0,mismatch:0,errors:0,
    noImage:0,unmatched:0,links:0,buyerLinks:0,buyerStats:0,withNotes:0,withDeliveryNotes:0,named:0,
    delivery:{checked:0,paid:0,provisional:0,postedWithSameTotal:0}};
  const snapshot=catalog?.(),samples=new Set<string>(),owners=new Map<string,number>();
  const match=require('./catalog.cts').ready(snapshot)&&repeat.matcher(snapshot);
  const {cover}=require('./catalogView.mts');
  const productLinks=(page: string,kind: string,ids: number[])=>{
    const links=Array.from(page.matchAll(/<a class="oc-product" href="\/catalog\?kind=(breeder|owner)&amp;id=(\d+)">/g));
    if(links.length!==ids.length||links.some(([,k,id],i)=>k!==kind||Number(id)!==ids[i]))out.mismatch++;
    return links.length;
  };
  out.adminOnly=roles.names.every((role: string)=>['/state','/cjm','/history/review','/history/a1/compare']
    .every(path=>roles.allowed(role,path,false)===(role==='admin')));
  // React may reorder button attributes and renders selected as selected="".
  const repeatAction=/<button\b(?=[^>]*\sname="action")(?=[^>]*\svalue="repeatPurchase")[^>]*>/;
  const mineSelected=/<option\b(?=[^>]*\svalue="mine")(?=[^>]*\sselected(?:="")?(?=[\s>]))[^>]*>Мои заказы<\/option>/;
  const teamSelected=/<option\b(?=[^>]*\svalue="all")(?=[^>]*\sselected(?:="")?(?=[\s>]))[^>]*>Заказы отдела<\/option>/;
  const photos=(page: string)=>page.match(/class="shop-thumb"><img /g)?.length||0;
  const diagnostics=(page: string)=>/id="(?:reconcile|invoice)"|Обмен с 1С|Сверить счёт|Сверить оплату|Сверить сумму|Проверить обмен с 1С|Проверить документ перед обработкой|Сверить отгрузку|Нет сверки|Связанные документы ·|Связан по телефону|Связать или разделить/.test(page);
  const verify=(page: string,p: Row)=>page.split('class="order-card"').length===2&&
    page.includes(html`<h1>Заказ № ${p.number}</h1>`.content)&&page.includes(html`${p.status}</span>`.content)&&
    (p.total==null||page.includes(rub(p.total)))&&(p.paymentView?
      page.includes(html`<strong>${p.paymentView.label}</strong>`.content):
      page.includes(html`<dd>${p.pay==='Оплачен'?'Оплачено':p.pay}</dd>`.content));
  const yieldLoop=()=>new Promise<void>(resolve=>setImmediate(resolve));
  for(const e of index.visible){
    try{
      const p=require('./staffList.cts').project(e,index,session.role),row=order(p).content;
      const original=base.byId.get(e.ref)?.row;
      if(['courier','delivery'].includes(original?.order?.details?.method)){
        const sums=require('./amount.mts').amounts(original.order);
        if(sums){
          out.delivery.checked++;
          if(sums.provisional)out.delivery.provisional++;
          if(sums.fee>0){
            out.delivery.paid++;
            const doc=original.ut;
            if(!original.failed&&!original.pending&&doc?.posted&&!doc.deleted&&doc.ref&&
                doc.ref===original.related?.ut?.ref&&doc.totalCents===sums.total)
              out.delivery.postedWithSameTotal++;
          }
        }
      }
      const state=original?changes.site(store,original):require('./orderActions.mts').archive(e);
      const body=original?view.detail({row:{...e.row,training:false},original,edit:state?.canPay?{...state,options:[]}:state,
        uid:e.uid,staffEntry:p,token:session.token,role:session.role,snapshot}):views.archive(e,index,session,'',snapshot).content;
      const hasName=!!p.manager&&row.includes(html`${p.manager}`.content)&&body.includes(html`<dd>${p.manager}</dd>`.content);
      if(hasName)out.named++;
      if(cache&&/^u\d+$/.test(p.owner)&&index.managers?.get(+p.owner.slice(1)))
        owners.set(p.owner,(owners.get(p.owner)||0)+1);
      if(e.ref==='118'&&e.origin==='site'){
        const personal=order(p,{personal:true,snapshot}).content;
        out.checkAssignment={paired:p.number==='118 — 19828',linked:!!e.row?.related?.ut?.ref,
          resolved:!!e.managerRef&&!!e.manager,waiting:!!e.managerPending,
          consistent:hasName&&personal.includes(html`${p.manager}`.content),
          warning:[row,personal,body].some(s=>s.includes('Назначить менеджера'))};
      }
      if(body.includes('<dt>Комментарий к заказу</dt>'))out.withNotes++;
      if(body.includes('<dt>Для курьера</dt>'))out.withDeliveryNotes++;
      out.lines+=e.lines.length;
      const shown=photos(body);
      out.photos+=shown;
      if(match){
        const ids=[];
        let illustrated=0;
        for(const line of e.lines){
          const product=match.product(line,e.origin==='archive',true);
          if(product?.id)ids.push(product.id);
          if(!product)out.unmatched++;
          else if(!cover(product))out.noImage++;
          else illustrated++;
        }
        if(illustrated!==shown)out.mismatch++;
        out.links+=productLinks(body,e.row?.order?.details?.kind==='owner'?'owner':'breeder',ids);
      }
      if(cache&&samples.size<3){
        const id=body.match(/src="\/catalog-photo\/([a-f0-9]{32})\/160\.webp"/)?.[1];
        if(id)samples.add(id);
      }
      if(diagnostics(body)||diagnostics(row))out.diagnostics++;
      paths.add(p.path);
      out.cards++;
      const edit=body.includes('?edit='),payment=body.includes('class="oc-payment"'),again=body.includes('Повторить заказ');
      if(edit)out.editable++;
      if(payment)out.paymentChanges++;
      if(again)out.repeat++;
      if(!verify(body,p)||!row.includes(html`href="${p.path}"`.content)||edit!==!!state?.canEdit||
         payment!==!!state?.canPay||again!==!!state?.canRepeat)out.mismatch++;
    }catch{out.errors++}
    if((out.cards+out.errors)%30===0)await yieldLoop();
  }
  out.unique=paths.size;
  for(const [uid,user] of index.users){
    if(!index.forUser(uid).length)continue;
    if(user.role&&!roles.shopper(user.role))continue;
    try{
      const records=purchases(index,uid,snapshot);
      // Render only this profile's own records. With no stored role, exercise
      // both storefront layouts in memory, without granting a role or login.
      const kinds: ShopperRole[]=user.role?[user.role]:['breeder','owner'];
      out.customers++;
      for(const role of kinds){
        const own={role,token:session.token,purchases:records};
        const pageOf=(purchaseRef?: string)=>shop.handle({session:own,role,kind:role,path:'/purchases',snapshot,
          current:()=>true,purchaseRef,send:(code: number,body: string)=>code===200?body:''});
        const list=await pageOf();
        if(/Статистика покупок|ll-h-summary|Средний чек/.test(list))out.buyerStats++;
        for(const item of records){
          const e=index.byId.get(item.ref),p=project(e,index);
          const page=await pageOf(item.ref);
          if(!list.includes(html`href="${customer.path(item)}"`.content)||
            e.uid!==uid||!verify(page,p)||page.includes('/manager/')||page.includes('/history/')||
            repeatAction.test(page)!==!!customer.repeatable(own,item))out.mismatch++;
          if(diagnostics(page))out.diagnostics++;
          const links=productLinks(page,role,item.items.map((l: Row)=>l.photoId).filter(Boolean));
          if(role===kinds[0]){
            out.buyerLinks+=links;
            out.buyerCards++;
            out.buyerPhotos+=photos(page);
          }
          out[role]++;
        }
      }
    }catch{out.errors++}
    await yieldLoop();
  }
  if(cache){
    const sample=[...owners].find(([,n])=>n<index.visible.length);
    if(sample){
      const [key,n]=sample;
      for(const role of ['manager','lead'] as const){
        const who={role,token:randomUUID(),identity:{live:true,id:key.slice(1),role}};
        const render=(b?: Fields)=>require('./staffList.cts').handle({kind:'orders',index,session:who,post:!!b,b,
          send:(status: number,page: string)=>status===200?page:''});
        const own=await render();
        await yieldLoop();
        const team=await render({scope:'all'});
        out[`${role}Scope`]=mineSelected.test(own)&&own.includes('Найдено · '+n+'<')&&
          teamSelected.test(team)&&team.includes('Найдено · '+index.visible.length+'<');
        await yieldLoop();
      }
    }
    out.samples=samples.size;
    out.loaded=0;
    for(const id of samples){
      try{if((await cache.get(snapshot,id,160))?.bytes?.length)out.loaded++}catch{out.errors++}
    }
  }
  return out;
}
function onReady(history: HistoryService,status: ()=>Row,checkChanges?: ()=>Promise<Row> | null,options?: CardOptions){
  let attempts=0,listed=false;
  const timer=setInterval(()=>{
    try{
      const s=status(),index=s.readOnly&&s.matched&&history.current();
      attempts++;
      if((!index||options&&!options.catalog()?.readOnly)&&attempts<60)return;
      if(!listed)console.log('Shadow staff lists '+JSON.stringify(index?staffLists(index):{ready:false}));
      if(!listed&&index&&options)orderCards(index,options)
        .then(r=>console.log('Shadow unified cards '+JSON.stringify(r)))
        .catch(()=>console.warn('Shadow unified cards check failed'));
      listed=true;
      const probe=index&&checkChanges?.();
      if(checkChanges&&!probe&&attempts<60)return;
      clearInterval(timer);
      if(probe)probe.then((r: Row)=>console.log('Shadow order edits '+JSON.stringify({
        saved:!!r.edited,payment:!!r.methodChanged,sameSource:!!r.unchanged,
        manual:!!r.manual,seriesAvailable:r.lotAvailable,series:r.lotAvailable?!!r.lot:null,failed:r.failed||r.missing
      }))).catch(()=>console.warn('Shadow order edits check failed'));
    }catch{clearInterval(timer);console.log('Shadow staff lists check failed')}
  },4000);
  timer.unref();
  return ()=>clearInterval(timer);
}
module.exports={check,staffLists,onReady,orderCards};
