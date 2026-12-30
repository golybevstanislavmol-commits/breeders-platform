'use strict';
// Private release test. Never creates a session, writes a real decision, calls
// the checkout or returns order/customer identifiers, purchase amounts or HTML.
const {compile,purchases,stats,key}=require('./history');
const views=require('./historyView');
const repeat=require('./deskRepeat');
const shop=require('./shop');
const {randomUUID}=require('node:crypto');
async function check({history,store,snapshot,desk}){
  const data=history.probe(),live=history.current(),out={ok:false,state:history.state()};
  if(!data||!live)return out;
  const docs=live.visible.filter(e=>e.origin==='archive'),sites=live.visible.length-docs.length;
  const multi=[...live.groups.values()].filter(g=>g.length>1);
  Object.assign(out,{archive:docs.length,sites,groups:live.groups.size,matchedGroups:multi.filter(g=>live.candidates(g[0]).length).length,
    registered:live.users.size,managerKnown:docs.filter(e=>e.manager).length,
    amountKnown:docs.filter(e=>e.total!==null).length,cancelled:docs.filter(e=>e.statusLabel==='Отменён').length,
    partialPayments:docs.filter(e=>e.order.payment?.state==='partial').length,direct:data.direct.state,
    fresh:data.direct.count,partial:data.direct.partial,stage:data.direct.stage||'',duplicates:live.duplicates});
  const next=repeat.matcher(snapshot);
  const products=new Set(snapshot.products.filter(p=>p.linked&&p.owner>0&&p.breeder>0).map(p=>p.id));
  let entry,user;
  for(const g of multi){
    const hits=live.candidates(g[0]);
    if(hits.length!==1||g.length>100)continue;
    const found=g.find(e=>e.sale&&next(e.lines,null,true).some(l=>l.p&&products.has(l.p.id)));
    if(found){
      entry=found;user=hits[0];
      if(live.forUser(user.id).some(x=>x.origin==='site'))break;
    }
  }
  if(!entry)return out;
  const actor={id:randomUUID(),role:'admin'},token=randomUUID(),profiles=new Map();
  const before=store.profiles.get(key)?.revision??0;
  const source={...data,orders:live.groups.get(entry.group).map(e=>e.order),customers:[user]};
  const index=()=>compile(source,store,profiles);
  const first=index(),e=first.byId.get(entry.ref);
  const command=(idx,scope,link)=>({scope,action:link?'link':'separate',ref:e.ref,
    ...(link?{uid:String(user.id)}:{}),proof:idx.proof(idx.byId.get(e.ref),scope,link?user:undefined)});
  out.details=views.compare(e,first,token,'').content.includes('/history/confirm')&&
    views.archive(e,first,{role:'manager',token},'').content.includes('Повторить заказ')&&
    views.report(live).content.includes('Продажи по менеджерам');
  out.closed=first.forUser(user.id).every(r=>r.origin==='site');
  const body=command(first,'group',true);
  out.managerDenied=!first.decide(body,{...actor,role:'manager'});
  out.linked=first.decide(body,actor)&&!first.decide(body,actor);
  const linked=index(),list=linked.forUser(user.id);
  out.linked&&=list.filter(e=>e.origin==='archive').length>1;
  out.chronology=list.every((e,i)=>!i||Date.parse(e.date)<=Date.parse(list[i-1].date));
  out.sums=stats(list).count>0&&stats(list).total>0;
  out.byNumber=linked.list('№ '+e.number,1,'archive').rows.some(r=>r.ref===e.ref);
  const rows=purchases(linked,user.id,snapshot);
  for(const kind of ['breeder','owner']){
    const session={role:kind,token,purchases:rows};
    const args={session,token,kind,role:kind,path:'/purchases',historyFilter:'archive',snapshot,current:()=>true};
    const visible=await shop.handle({...args,send:(code,html)=>code===200&&html.includes('name="ref" value="'+e.ref+'"')});
    const copied=await shop.handle({...args,path:'/cart',post:true,b:{token,kind,action:'repeatPurchase',ref:e.ref},
      send:()=>false,redirect:to=>to==='/cart'});
    out[kind]=!!(visible&&copied&&shop.size(session)>0);
  }
  try{
    const data=await repeat.load({store,desk,snapshot,session:{role:'manager'},id:e.ref,key:'u'+user.id,
      archiveService:{current:()=>linked}});
    out.managerRepeat=!!data?.repeat?.lines.some(l=>l.p?.id&&products.has(l.p.id));
  }catch{out.managerRepeat=false}
  out.separated=linked.decide(command(linked,'order',false),actor);
  const after=index();
  out.separated&&=after.forUser(user.id).length===list.length-1&&!after.forUser(user.id).some(r=>r.ref===e.ref);
  out.unchanged=before===(store.profiles.get(key)?.revision??0);
  out.ok=sites>0&&out.archive>0&&out.registered>0&&out.amountKnown>0&&
    ['details','closed','managerDenied','linked','chronology','sums','byNumber','breeder','owner','managerRepeat',
      'separated','unchanged'].every(k=>out[k]===true);
  return out;
}
module.exports={check};
