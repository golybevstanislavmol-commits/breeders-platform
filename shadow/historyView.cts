'use strict';
import type { Row, Session, Snapshot, Client, HistoryEntry, HistoryIndex, HistoryService, Handler } from './serverTypes.cts';
const {html,frame,phoneMask,reactScreen,time,rub,historyControls,accountingFields}=require('./view.cts').helpers;
const {stats,project,phoneSet}=require('./history.cts');
const roles: typeof import('./roles.mts')=require('./roles.mts');
const {path,number,archivedLink}=require('./staffOrder.mts');
const label=(e: Row)=>e.automatic?'Связан по телефону':e.uid?'Связан с профилем':e.decided?'Отдельно':
  e.choice?'Данные изменились':e.needsReview?'Ждёт проверки':'Без профиля';
const total=(e: Row)=>e.total==null&&e.order?.currency?e.order.total+' '+e.order.currency:rub(e.total);
const formatDate=new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeZone:'Europe/Moscow'});
const date=(v: string | undefined)=>v&&Number.isFinite(Date.parse(v))?formatDate.format(new Date(v)):'—';
const join=(a: unknown[])=>a.filter(Boolean).join(' · ');
function summary(list: Row[]){
  if(!list.length)return null;
  const s=stats(list);
  return {metrics:[['Покупок',s.count],['На сумму',rub(s.total)],['Средний чек',rub(s.average)],
    ['Последняя покупка',date(s.last)],['Обычно раз в',s.gap?s.gap+' дн.':'—'],
    ['Следующая покупка',date(s.next)]],favorites:s.favorites};
}
function controlsProps({direct}: { direct?: Row },role: string){
  return {report:roles.allowed(role,'/history/report',false),review:role==='admin',
    unavailable:!!direct&&direct.state!=='ok',partial:!!direct?.partial};
}
function controls(options: Row,role: string){
  return historyControls(controlsProps(options,role));
}
function rowProps(e: Row){
  const o=e.order;
  return {
    path:path(e),number:o.num,date:time(o.date),name:o.name||o.kennel||'Без имени',phone:o.primary||o.phones[0],
    status:e.statusLabel,detail:o.warehouse,amount:total(e),badge:{text:label(e)},manager:e.manager||'Не указан'
  };
}
function row(e: Row){
  return reactScreen('registerRow',rowProps(e));
}
function identity(u: Row){
  return {id:u.id,name:u.name||u.kennel||'Без имени',guest:!!u.guest,phone:u.phone,
    details:join([u.kennel,u.city,roles.title(u.role)]),verified:join(u.verified||[])};
}
function evidence(e: Row,u: Row,index: HistoryIndex){
  const o=e.order;
  const same=(a: string,b: string)=>a&&b&&a.trim().toLowerCase()===b.trim().toLowerCase();
  const phone=o.phones.some((p: string)=>phoneSet(u).includes(p));
  const matches=[phone&&(o.phones.some((p: string)=>u.verified?.includes(p))?'подтверждённый телефон':'телефон'),
    same(o.name,u.name)&&'имя',same(o.kennel,u.kennel)&&'питомник',same(o.city,u.city)&&'город'].filter(Boolean);
  const differs=[!phone&&'телефон',o.name&&u.name&&!same(o.name,u.name)&&'имя',
    o.kennel&&u.kennel&&!same(o.kennel,u.kennel)&&'питомник',o.city&&u.city&&!same(o.city,u.city)&&'город'].filter(Boolean);
  const history=index.forUser(u.id);
  return {person:identity(u),matches:join(matches),differs:join(differs),orders:history.length,
    recent:history.slice(0,2).map((r: Row)=>'№ '+r.number+' · '+date(r.date)+' · '+total(r)+' · '+(r.lines[0]?.name||''))};
}
function timeline(list: HistoryEntry[],compare=false,staff=false){
  return list.map((e: HistoryEntry)=>({
    href:path(e)+(compare?'/compare':''),number:staff?number(e):e.number,date:date(e.date),total:total(e),
    status:join([e.origin==='v2'?e.statusLabel:project(e).statusLabel,compare&&label(e),compare&&e.override&&'Отдельное решение']),
    details:join([e.order?.city,e.order?.street,e.lines[0]?.name])
  }));
}
function compare(e: Row,index: HistoryIndex,token: string,q: string,snapshot: Snapshot | null | undefined){
  const group=index.groups.get(e.group),available=group.filter((x: Row)=>!x.override);
  const people=q?index.search(q):index.candidates(e);
  function decide(u: undefined | Row,scope: string){
    const many=scope==='group';
    const title=many?'группу ('+available.length+')':'только № '+e.number;
    if(many&&(e.single||!available.length))return null;
    const old=many?available.find((x: Row)=>x.uid)?.uid:e.uid;
    const act=u?(old&&old!==u.id?'Перенести':'Связать'):old?'Отвязать':'Оставить отдельно';
    return {scope,uid:u?.id,proof:index.proof(e,scope,u),label:act+' '+title};
  }
  const o=e.order,c=index.contacts.get(o.primary);
  return reactScreen('historyCompare',{
    token,q,order:{href:path(e),number:e.number,label:label(e),amount:total(e),date:time(e.date),
      status:e.statusLabel,ref:e.ref,name:o.name||'Имя не указано',phones:join(o.phones)||'Телефон не указан',
      kennel:o.kennel,address:join([o.city,o.street]),contact:c&&(join([c.name,c.kennel,c.city,c.street])||c.phone),
      shared:!!o.shared,override:!!e.override,count:e.lines.length},
    choice:e.choice&&{actor:e.choice.actor,time:time(e.choice.at),
      profile:e.uid&&{href:'/history/u'+e.uid,text:(index.cards.get(e.uid)!.name||'')+' · № '+e.uid}},
    products:require('./orderCard.cts').productRows(project(e).items,true,{snapshot,entry:e}),
    related:e.single?[]:timeline(group,true),choices:[decide(undefined,'order'),decide(undefined,'group')].filter(Boolean),
    candidates:people.map((u: Row)=>({...evidence(e,u,index),choices:[decide(u,'group'),decide(u,'order')].filter(Boolean)}))
  });
}
function archive(e: HistoryEntry,index: HistoryIndex,session: Session,q: string,snapshot: Snapshot | null | undefined){
  const card=require('./orderCard.cts'),o=e.order,group=index.groups.get(e.group);
  const receipt=require('./staffOrder.mts').project(e,index),policy=require('./orderActions.mts').archive(e);
  const {subject}=receipt;
  const admin=session.role==='admin';
  const actions=reactScreen('historyActions',{
    history:subject&&{href:'/history/'+subject,text:receipt.name||receipt.phone},
    compare:admin&&path(e)+'/compare',
    repeat:policy.canRepeat&&subject&&card.repeatUrl(e.ref,subject),
    search:policy.canRepeat&&!subject&&{action:path(e),q,token:session.token,
      matches:q?index.search(q).map((u: Client)=>({person:identity(u),href:card.repeatUrl(e.ref,'u'+u.id)})):[]}
  });
  const extra=(props: Row)=>reactScreen('historyExtra',props);
  const p=admin&&archivedLink(e)&&o.payment;
  const accounting=p&&p.paid!=null&&p.due!=null?accountingFields({total:e.total,
    paid:Math.round(p.paid*100),due:Math.round(p.due*100),checkedAt:p.checkedAt}):[];
  return card.render(receipt,{
    staff:true,snapshot,items:project(e).items,actions,amount:total(e),processing:accounting,
    notices:admin&&e.duplicate&&extra({duplicate:e.duplicate}),
    extra:extra({label:admin&&(subject?.startsWith('c')?'Гостевая карточка':label(e)),shared:!!o.shared}),
    customer:[['Другие телефоны',join(o.phones.filter((p: string)=>p!==receipt.phone))]],
    below:admin&&group.length>1&&extra({related:timeline(group,false,true)})
  });
}

function documentPair({pair,entry,site,proof,decision}: { pair: string; entry: HistoryEntry; site: Row; proof: string; decision?: Row }){
  const info=(e: Row)=>time(e.date)+' · '+(e.manager||'Без менеджера');
  return {pair,proof,ref:entry.ref,
    order:{href:path(site),text:site.number},document:{href:path(entry)+'/compare',text:entry.number},
    buyer:entry.order.name||entry.order.kennel||'Покупатель',total:total(entry),siteInfo:info(site),info:info(entry),
    lines:entry.lines.filter((l: Row)=>!l.cancelled).map((l: Row)=>(l.name||'')+' · '+(l.sku||'')+' · '+(l.pack>0?l.pack:l.qty)+' шт.'),
    decision:decision&&{action:decision.action,actor:decision.actor,time:time(decision.at)}};
}
function pager(page: number,pages: number,url: (page: number) => string){
  return {page,pages,previous:page>1?url(page-1):'',next:page<pages?url(page+1):''};
}
function review(index: HistoryIndex,token: string,filter: string,page: number,q: string){
  const conflicts=[...index.users.values()].filter(u=>u.roleConflict);
  const documents=filter==='documents';
  const pairs=[...index.documentPairs.values()];
  const pendingPairs=pairs.filter(p=>!p.decision).length;
  const queue: Record<string,HistoryEntry[]>={many:[],one:[],none:[]},chosen=[];
  const waiting=filter==='matches'||Object.hasOwn(queue,filter);

  for(const rows of index.groups.values()){
    const pending=rows.find((v: Row)=>!v.duplicate&&v.needsReview);
    if(pending){
      const n=index.candidates(pending).length;
      queue[n>1?'many':n?'one':'none']!.push(pending);
    }
    if(!waiting){
      const e=rows.find((v: Row)=>!v.duplicate&&(filter==='all'||(filter==='linked'?v.uid:!v.uid&&v.decided)));
      if(e)chosen.push(e);
    }
  }
  const matches=queue.many!.concat(queue.one!,queue.none!);
  const groups=documents?pairs.sort((a,b)=>Number(!!a.decision)-Number(!!b.decision)):waiting?(filter==='matches'?matches:queue[filter]!):chosen;
  const pages=Math.ceil(groups.length/30);
  const url=(n: number)=>'/history/review?filter='+filter+'&page='+n;
  const tab=(key: string,text: string)=>({href:'/history/review?filter='+key+'&page=1',text,active:key===filter});
  const current=groups.slice((page-1)*30,page*30);
  return reactScreen('historyReview',{
    token,q,conflicts:conflicts.map(u=>({id:u.id,name:u.name||u.phone,role:roles.title(u.role)})),
    results:q?index.search(q).map((u: Client)=>({href:'/history/u'+u.id,text:(u.name||'')+' · '+(u.phone||'')+' · '+
      (u.guest?'Гостевая карточка':'Зарегистрирован')})):[],
    orders:q?timeline(index.list(q,1,'archive').rows,true):[],
    tabs:Object.entries({matches:'На проверке · '+matches.length,documents:'Похожие заказы · '+pendingPairs,
      linked:'Связанные',separate:'Отдельные',all:'Все'}).map(([k,name])=>tab(k,name)),
    filters:waiting?Object.entries({many:'Несколько кандидатов',one:'Один кандидат',none:'Нет профиля'})
      .map(([k,name])=>tab(k,name+' · '+queue[k]!.length)):[],
    total:groups.length,pending:pendingPairs,documents:documents?current.map(documentPair):null,
    rows:documents?[]:current.map((e: HistoryEntry)=>({href:path(e)+'/compare',name:e.order.name||e.order.kennel||e.order.primary||'Без имени',
      note:join([e.order.primary,e.order.city,e.order.kennel]),number:e.number,date:date(e.date),
      count:index.groups.get(e.group).filter((v: Row)=>!v.duplicate).length,label:label(e),candidates:index.candidates(e).length})),
    pager:pager(page,pages,url)
  });
}
function reportUrl({from,to}: { from?: string; to?: string },page?: number){
  const query=new URLSearchParams();
  if(from){query.set('from',from);query.set('to',to!)}
  if(page)query.set('unassigned',String(page));
  return '/history/report'+(query.size?'?'+query:'')+(page?'#without':'');
}
function missingOrders(index: HistoryIndex,entries: Row[],range: Row,role: string){
  const {orderProps}=require('./staffView.cts'),{project}=require('./staffList.cts');
  const pages=Math.ceil(entries.length/30),page=Math.min(range.page,pages);
  return {count:entries.length,hide:reportUrl(range),pager:pager(page,pages,(n: number)=>reportUrl(range,n)),
    rows:entries.slice((page-1)*30,page*30).map((e: Row)=>orderProps(project(e,index,role)))};
}
function report(index: HistoryIndex,range: Row={},role: string,partial: boolean){
  const {summary,presets}=require('./historyReport.cts');
  const missing: Row[]=[];
  const {orders,withManager,sales,total,rows}=summary(index,range,missing);
  const count=new Intl.NumberFormat('ru-RU');
  const metric=(label: string,n: number,href?: string | false)=>({label,count:n,value:count.format(n),href});
  const {from,to}=range;
  const periods=presets(),selected=periods.find((p: Row)=>p.from===from&&p.to===to);
  return reactScreen('historyReport',{
    partial:!!partial,from,to,orders:count.format(orders),total:rub(total),
    periods:periods.map((p: Row)=>({name:p.name,href:reportUrl(p),selected:p===selected})),
    metrics:[metric('С менеджером 1С',withManager),metric('Без менеджера',missing.length,missing.length>0&&reportUrl(range,range.page||1)),
      metric('В продажах',sales),metric('Вне продаж',orders-sales)],
    missing:range.page>0&&missingOrders(index,missing,range,role),
    rows:rows.map((m: Row)=>({name:m.name,orders:count.format(m.orders),sales:count.format(m.archive+m.site),total:rub(m.total)}))
  });
}
function customer(u: Client,index: HistoryIndex,session: Session,members: Row,buyer: Row | false | undefined,trials: Row[],snapshot: Snapshot | null | undefined,partial: boolean){
  const entries=u.id?index.forUser(u.id):u.orders;
  const {queue,project,newest}=require('./staffList.cts'),view=require('./staffView.cts');
  const drafts=queue({...index,visible:[]},trials,session.role).rows
    .filter((e: HistoryEntry)=>u.id?e.uid===u.id:e.contact?.subject===u.subject);
  const rows=entries.concat(drafts).map((e: Row)=>project(e,index,session.role)).sort(newest);
  const hints=u.id&&session.role==='admin'?[...index.groups.values()].map(rows=>
    rows.find((e: Row)=>!e.duplicate&&e.needsReview&&index.candidates(e).includes(u))).filter(Boolean):[];
  return reactScreen('historyProfile',{
    partial:!!partial,person:identity(u),manager:require('./staffAssignment.mts').client(index,u)?.name||'Не назначен',
    create:buyer&&{href:'/manager/v2-orders/new?subject='+(u.id?'u'+u.id:u.subject),pending:!!buyer.pending},
    conflict:u.roleConflict&&session.role==='admin'&&roles.title(u.role),
    admin:!!u.id&&session.role==='admin'&&{token:session.token,subject:'u'+u.id,
      roles:(u.role?[u.role]:['owner','breeder']).map(role=>({role,title:roles.title(role)})),
      access:!u.guest&&members&&members.panel(u,session),hints:timeline(hints,true)},
    stats:summary(entries),rows:rows.map((p: Row)=>view.orderProps(p,{personal:true,snapshot}))
  });
}
const message=(text: string,href: string,label: string,alert=false)=>reactScreen('historyMessage',{text,href,label,alert});
function handle({history,staffIndex,partial,trials,catalog,session,path:route,post,b,send,redirect,members,phoneNonce,clientFor,current}: Handler & { history: HistoryService; staffIndex?: HistoryIndex; partial: boolean; trials: Row[]; catalog: () => Snapshot | null; path: string; members: Row; phoneNonce: string; clientFor?: (key: string)=>Promise<Row | undefined>; current?: ()=>boolean }){
  if(!roles.staff(session.role))return send(403);
  const reportRoute=route==='/history/report'||route.startsWith('/history/report?');
  if(reportRoute&&!roles.allowed(session.role,'/history/report',post))return send(403);
  const admin=!session.admin&&session.role==='admin'&&session.identity.role==='admin';
  const base=history.current(),index=staffIndex||base,token=session.token;
  const page=(title: string,body: Row,code=200,tab='orders')=>{
    const content=html`${body}${phoneMask(phoneNonce)}`;
    return send(code,frame(title,reactScreen('historyPage',{body:content}),token,false,session.role,0,tab));
  };
  if(!index)return page('История заказов',message('Обновляем историю. Попробуйте снова через минуту.','/','К заказам'),503);
  const q=b?.q?.trim()||'';
  if(q.length>120)return send(400);
  if(post&&route==='/history/access')return admin&&members?members.manage({session,b,send,redirect}):send(403);
  if(post&&route==='/history/confirm'){
    if(!admin)return send(403);
    if(!index.decide(b,session.identity))return page('Повторная проверка',message('Данные изменились. Сверьте профиль и заказ ещё раз.','/history/review','Вернуться к проверке'),409);
    history.changed();
    return redirect(b.scope==='document'?'/history/review?filter=documents&page=1':'/history/'+b.ref+'/compare');
  }
  if(reportRoute){
    const range=require('./historyReport.cts').period(route.slice('/history/report'.length));
    if(!range)return page('Период отчёта',message('Укажите обе даты. Начальная дата должна быть не позже конечной.','/history/report','Вернуться к отчёту',true),400);
    return page('Продажи по менеджерам',report(index,range,session.role,partial));
  }
  const reviewRoute=route.match(/^\/history\/review(?:\?filter=(matches|pending|many|one|none|separate|linked|all|documents)&page=([1-9]\d{0,5}))?$/);
  if(reviewRoute)return admin?page('Связать с клиентами',review(index,token,reviewRoute[1]==='pending'?'matches':reviewRoute[1]||'matches',Number(reviewRoute[2]||1),q)):send(403);
  const person=route.match(/^\/history\/([uc][1-9]\d{0,9})$/);
  async function profile(key: string){
    const find=(idx: HistoryIndex)=>key.startsWith('u')?idx.cards.get(Number(key.slice(1))):
      require('./clients.cts').directory(idx).find((c: Row)=>c.subject===key);
    const initial=find(index!);
    if(!initial)return send(404);
    // The directory may have changed since history was built. Resolve the same
    // subject the order form will open, including an explicitly linked guest.
    let buyer;
    if(clientFor){
      try{buyer=await clientFor(key)}catch{/* History remains readable if the lookup fails. */}
      if(current&&!current())return send(403);
    }
    const fresh=history.current(),latest=fresh===base?index:fresh;
    if(!latest)return send(503);
    const u=index===latest?initial:find(latest);
    if(!u)return send(404);
    const canOrder=require('./clients.cts').available(u,buyer);
    return page('История клиента',customer(u,latest,session,members,canOrder&&buyer,trials,catalog?.(),partial),200,'clients');
  }
  if(person&&!post)return profile(person[1]!);
  const detail=route.match(/^\/history\/([ad][1-9]\d{0,15})(\/compare)?$/);
  const e=detail&&index.byId.get(detail[1]);
  if(!e||e.origin!=='archive')return send(404);
  if(detail[2])return admin?page('Проверка покупателя',compare(e,index,token,q,catalog?.())):send(403);
  if(e.duplicate&&!post)return redirect('/orders/'+e.duplicate);
  return page('Карточка заказа',archive(e,index,session,q,catalog?.()));
}
module.exports={handle,controls,controlsProps,row,rowProps,compare,archive,report};
