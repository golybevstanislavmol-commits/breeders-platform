'use strict';
import type {Identity} from './sessions.mts';
import type {Role,ShopperRole} from './roles.mts';
type CartAttach = ReturnType<typeof import('./savedCart.mts').create>;
type CartProfile = Parameters<CartAttach>[0]['profile'] & {
  role: Role; token: string; personal: {entries: unknown[]; favorites: number[]}; favorites: number[];
};
type CheckoutProfile = Omit<CartProfile,'shop'> & {
  orderWarehouse?: string;
  shop?: {quote?: {settings?: {payments: string[]}; points?: unknown[]; configured?: boolean}};
};

import type { Row, Fields, Store, Snapshot, HistoryIndex } from './serverTypes.cts';
const {issuedPassword}=require('./probeFields.cts');
// Read-only private deployment check. Render locally, never mint a session
// or return the generated HTML, identities, order numbers or product data.
const {randomUUID,randomBytes}: typeof import('node:crypto')=require('node:crypto');
const {names,allowed,shopper,staff,loginName,valid}: typeof import('./roles.mts')=require('./roles.mts');
const views=require('./view.cts');
const cabinets=require('./cabinets.cts');

const dashboard=require('./dashboard.cts');
const acting=require('./acting.cts');

// Inspect fixed interface wording only. Do not return HTML or customer data.
function releaseCopy(page: string | undefined){
  if(!page)return false;
  const text=page.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
  return !/тенев(?:ой|ая|ую) (?:верс|режим)|тестов(?:ый|ого|ом) (?:стенд|вход|кабинет)|пробн(?:ая заявк|ые изменени|ый заказ|ые заказ)|в Shadow|вымышленными данными/i.test(text);
}

// Nothing from this fixture is used for HTTP access. A private, disposable
// profile store checks issuance, authentication, the inbox and revocation.
// Do not accept a store, session, password or source lookup from the caller.
async function isolatedAccess(options: Row,snapshot: Snapshot){
  const sandbox=require('./store.cts').openStore(':memory:',randomBytes(32).toString('base64url'));
  try{
    const admin: Identity={role:'admin',id:randomUUID(),epoch:'1'};
    const session={role:'admin',token:randomUUID(),identity:admin};
    const access={login:async()=>null,current:async (user: Row)=>user.id===admin.id&&user.epoch===admin.epoch};
    const api=require('./accounts.mts').create({access,profiles:sandbox.profiles,expire(){}});
    const local=names.filter(loginName);
    const identities=new Map<string,Identity>([['admin',admin]]);
    const issued=new Map<Role,string>();
    let singleRole=names.length===6&&!valid('both');
    for(const role of local){
      const b={action:'issue',role,version:'none',token:session.token};
      const html=api.manage({session,post:true,b,send:(code: number,body: string)=>code===200?body:''});
      const password=issuedPassword(html);
      if(!password)throw Error('grant');
      const identity=await api.login(loginName(role),password);
      if(identity?.role!==role||!await api.current(identity))throw Error('identity');
      identities.set(role,identity);
      issued.set(role,password);
      singleRole=singleRole&&!allowed(role,'/roles',true)&&!allowed(role,'/roles',false);
    }
    singleRole=singleRole&&new Set([...identities.values()].map(a=>a.id)).size===6&&
      !await api.login(loginName('manager'),issued.get('lead'));
    const attach=require('./savedCart.mts').create(sandbox.profiles),carts: Record<string,boolean>={};
    for(const role of names.filter(shopper))carts[role+'Cart']=await cartCheck(snapshot,identities.get(role)!,attach);
    const applicationBox=api.applicationBox(identities.get('applicant'));
    const applicant={token:randomUUID(),role:'applicant'};
    const reviewer={token:randomUUID(),role:'manager'};
    let submitted=false,reviewed=false,applicationReview=false;
    cabinets.application({session:applicant,applicationBox,post:true,
      b:{action:'submit',kind:'owner',pet:'dog',city:'Москва',breeds:'Корги'},
      send:()=>{},redirect:(path: string)=>{submitted=path==='/application'}});
    cabinets.reviewApplication({session:reviewer,applicationBox:api.applicationBox(identities.get('manager')),
      post:true,b:{token:reviewer.token,action:'approve',id:applicationBox.get()?.id},
      send:()=>{},redirect:(path: string)=>{reviewed=path==='/applications'}});
    cabinets.application({session:applicant,applicationBox,post:false,send:(code: number,body: string)=>{
      applicationReview=submitted&&reviewed&&code===200&&body.includes('Одобрена')&&body.includes('Менеджер');
    }});
    // Use the current read-only directory with disposable identities. Check
    // both freshly opened order forms and the profile after signing in again.
    const defaults=require('./deskDefaults.mts');
    const orderDefaults: Record<string,boolean>={};
    for(const role of ['manager','lead'] as const){
      const first=options.managers[0],warehouse=options.warehouses[0];
      const other=options.managers.at(-1),alternate=options.warehouses.at(-1);
      if(!first||!warehouse){orderDefaults[role+'Defaults']=false;continue}
      const ctx={store:sandbox,session:{role,identity:identities.get(role),profile:{},token:randomUUID()},options};
      const remember=(m: Row,w: Row,action='remember')=>defaults.handle({...ctx,post:true,
        b:{action,token:ctx.session.token,order_manager:m.value,orderWarehouse:w.id},
        send:(code: number,body: string)=>code===200&&JSON.parse(body).saved,redirect:(path: string)=>path==='/account'});
      const selected=(body: string,m: Row,w: Row)=>body.includes('value="'+m.value+'" selected')&&
        body.includes('value="'+w.id+'" selected');
      const checkPair=(m: Row,w: Row)=>{
        const prefs=defaults.resolve(sandbox,ctx.session,options);
        const page=require('./desk.cts').page({...options,defaults:prefs},ctx.session);
        return selected(page,m,w)&&defaults.handle({...ctx,post:false,send:(code: number,body: string)=>code===200&&selected(body,m,w)});
      };
      const autosaved=remember(first,warehouse);
      ctx.session={role,identity:await api.login(loginName(role),issued.get(role)),profile:{},token:randomUUID()};
      orderDefaults[role+'Defaults']=autosaved&&checkPair(first,warehouse)&&
        remember(other,alternate,'save')&&!remember(first,warehouse)&&checkPair(other,alternate);
    }
    const manager=identities.get('manager')!;
    const b={action:'revoke',role:'manager',version:manager.version,token:session.token};
    const revoked=api.manage({session,post:true,b,send:()=>false,redirect:(to: string)=>to==='/roles'});
    const revocation=revoked&&!await api.current(manager)&&!await api.login(manager.id,issued.get('manager'))&&
      await api.current(identities.get('lead'));
    return {singleRole,applicationReview,revocation,...orderDefaults,...carts};
  }finally{sandbox.close()}
}

// Reopen the disposable cart on every step. Never pass checkout or orders.
async function cartCheck(snapshot: Snapshot,identity: Identity,attach: CartAttach){
  if(!shopper(identity.role))return false;
  const role: ShopperRole=identity.role,token=randomUUID(),key='personal/'+role;
  const pack=snapshot.products.find(p=>p.linked&&(p[role]??0)>0&&(p[role]??0)<100000000);
  if(!pack)return false;
  const id=String(pack.id),{rub}=views.helpers;
  function open(kind: ShopperRole=role){
    const profile: CartProfile={role:kind,token,personal:{entries:[],favorites:[]},favorites:[]};
    const scopedIdentity={...identity,role:kind};
    const storage=attach({role:kind,identity:scopedIdentity,profile},key);
    return {profile,storage};
  }
  for(const step of [{},{},{action:'more',qty:'2'},{action:'less',qty:'3'}]){
    const {profile,storage}=open();
    const result=await require('./shop.cts').handle({role,kind:role,session:profile,storage,snapshot,
      path:step.action?'/cart':'/cart/add',post:true,b:{token,kind:role,id,...step},
      current:()=>true,send:()=>false,redirect:(to: string)=>to});
    if(result!=='/cart')return false;
  }
  // Same key and version, different role: no saved lines may cross over.
  if(open(role==='owner'?'breeder':'owner').profile.shop!.lines.size)return false;
  const {profile}=open();
  for(const favoriteState of ['1','1','0','0']){
    const result=dashboard.show({path:'/profile',profile,snapshot,post:true,b:{action:'favorite',favoriteState,id,token},
      send:()=>false,redirect:(to: string)=>to});
    if(result!=='/favorites')return false;
    const body=require('./storefront.mts').action({snapshot,role,profile,token,id}).content;
    if(!['data-dc-fragment="action"','data-actions="'+id+'"','data-cart-count="2"','name="qty" value="2"',
      'class="dc-cost"><strong>'+rub(pack[role])+'</strong>','data-cart-total="'+rub(2*pack[role]!)+'"',
      'data-favorites-count="'+favoriteState+'"','name="favoriteState" value="'+(favoriteState==='1'?'0':'1')+'"'
    ].every(value=>body.includes(value)))return false;
  }
  return true;
}

function accountPage(role: Role,store: Store,snapshot: Snapshot,token: string,index: HistoryIndex){
  const profile: CartProfile & {hasArchive:boolean; reviewAccess?:boolean}={role,token,hasArchive:true,personal:{entries:[],favorites:[]},favorites:[]};
  let orderViewer: Row | undefined,expected: Row[] | undefined;
  if(staff(role)){
    profile.reviewAccess=role!=='manager';
    const rows=cabinets.feed(store,index,null,role);
    if(role!=='admin'){
      // Model an assigned employee, without logging in or issuing any credentials.
      // An unassigned employee must see an empty personal list even in a busy team.
      const row=rows.find((r: Row)=>/^u\d+$/.test(r.owner)&&index?.managers?.get(Number(r.owner.slice(1))));
      if(row)orderViewer=require('./staffAssignment.mts').orderViewer(index,
        {role,identity:{live:true,role,id:row.owner.slice(1)}});
      if(row&&!orderViewer)return false;
    }
    expected=(role==='admin'?rows:rows.filter((r: Row)=>r.owner===orderViewer?.key)).slice(0,3);
  }
  function personalOrders(body: string){
    if(!expected)return true;
    const rendered=body.split('class="ll-order-line"').slice(1);
    return rendered.length===expected.length&&expected.every((r: Row,i: number)=>
      rendered[i]!.split('</li>')[0]!.includes('href="'+r.path+'"'));
  }
  const pages={
    admin:['/roles','/team','/cjm','/applications'],
    lead:['/team','/applications','/manager/v2-orders','/profile'],
    manager:['/manager/v2-orders','/profile'],
    applicant:['/application','/club'],
    breeder:['/profile','/favorites','/catalog','/cart','/purchases'],
    owner:['/profile','/favorites','/catalog','/cart','/purchases']
  };
  return dashboard.show({path:'/account',profile,store,index,orderViewer,snapshot,post:false,applicationBox:{get:()=>null},
    send:(code: number,body: string)=>code===200&&releaseCopy(body)&&body.includes('Мой кабинет')&&pages[role].every((p: string)=>body.includes('href="'+p+'"'))&&
      body.split('class="ll-nav"').length===2&&body.includes('data-home="'+role+'"')&&
      (role==='applicant'?pages[role].every((p: string)=>body.split('href="'+p+'"').length===2):body.includes('Быстрый доступ'))&&
      body.includes('class="ll-welcome"')&&
      personalOrders(body)&&(role!=='manager'||!body.includes('href="/applications"'))&&
      body.includes('href="/history/report"')===(role==='lead'||role==='admin')&&
      (role==='admin'||!body.includes('href="/roles"')&&!body.includes('href="/cjm"'))&&
      (staff(role)||!body.includes('/manager/v2-orders')&&!body.includes('href="/orders/'))&&
      (!shopper(role)||body.includes(role==='owner'?'Календарь ухода':'Приглашённые семьи'))});
}

async function check({desk,store,snapshot,status,checkout,index}: { desk: Row; store: Store; snapshot: Snapshot; status: () => Row; checkout: Row; index: HistoryIndex }){
  const options=await require('./desk.cts').optionsFor(desk);
  const token=randomUUID(),out: Record<string,boolean | undefined>=await isolatedAccess(options,snapshot);
  out.roleLogin=names.every((review: Role)=>{
    const page=views.login({training:false,working:true,review});
    return releaseCopy(page)&&!page.includes('shadow.')&&page.includes('name="password"');
  });
  for(const role of names)out[role+'Account']=accountPage(role,store,snapshot,token,index);
  const sample=store.get('100')||store.list('',1).rows[0];
  // Exercise the view switch on an isolated in-memory session. Only report
  // equality checks, never the customer's name, identifiers or HTML.
  const admin: Identity={role:'admin',id:randomUUID(),epoch:'1'};
  let session: {identity: Identity; role: Role; profile: Row; token: string; admin?: Identity; customer?: unknown}={identity:admin,role:'admin',profile:{},token};
  const change=(b: Fields)=>acting.handle({store,session,post:true,b:{...b,token:session.token},
    replace:(next: typeof session)=>{session=next},send:()=>false,redirect:()=>true});
  out.previewRoles=names.filter(loginName).every((role: string)=>
    change({action:'start',role})&&session.role===role&&session.admin===admin&&
    !allowed(role,'/roles',true)&&allowed(role,staff(role)?'/manager/v2-orders/new':shopper(role)?'/cart/add':'/application',true)&&
    acting.decorate('<header></header><form method="post" action="/profile"><button>OK</button></form>',session)
      .includes('<button>OK</button>'));
  const client=sample&&require('./actingCustomer.cts').search(store,'№ '+sample.id)[0];
  const selected=client&&change({action:'start',role:client.role||'breeder',subject:client.subject})&&
    acting.customer(store,session);
  out.previewCustomer=!!selected&&selected.shop.history.some((row: Row)=>String(row.number)===sample.id)&&
    selected.shop.history.every((row: Row)=>store.get(String(row.number))!.order.user_id===sample.order.user_id)&&
    dashboard.show({path:'/account',profile:{...session.profile,token:session.token,role:session.role},store,snapshot,
      send:(code: number,body: string)=>code===200&&acting.decorate(body,session).includes('ll-preview-bar')&&body.includes('/purchases')});
  out.previewExit=change({action:'exit'})&&session.identity===admin&&!session.customer&&!session.admin&&session.token!==token;
  // Keep the number inside the mirror. Report only whether archive search
  // finds this buyer using the formatted input.
  const phone=require('./phoneRules.mts');
  const masked=phone.parse(sample?.related?.buyer?.phone);
  out.archivePhone=!!masked?.number&&store.list(masked.display).rows.some((row: Row)=>
    phone.normalize(row.related?.buyer?.phone)===masked.number);
  out.orderDetail=!!sample&&names.filter(staff).every((role: string)=>{
    const page=views.detail({role,token,row:{...sample,training:false},
      history:role==='admin'?store.history(sample.id):[]});
    return releaseCopy(page)&&page.includes('Заказ № '+sample.id)&&page.includes('class="ll-nav"')&&
      (role==='admin'||!page.includes('/draft')&&!page.includes('href="/cjm"'));
  });
  const orderPage=views.list({status,...store.list('',1),token,role:'admin',phoneNonce:randomUUID()});
  out.archivePhone=out.archivePhone&&orderPage.includes('data-phone="search"')&&orderPage.includes('src="/deskPhone.js"');
  out.admin=releaseCopy(orderPage)&&orderPage.includes('href="/cjm"')&&orderPage.includes('href="/orders/');
  cabinets.team({store,status,session:{role:'lead',token},send:(code: number,body: string)=>{
    out.lead=code===200&&releaseCopy(body)&&body.includes('href="/orders/')&&!body.includes('href="/cjm"');
  }});
  cabinets.application({session:{role:'applicant',token},applicationBox:{get:()=>null},post:false,b:null,send:(code: number,body: string)=>{
    out.applicant=code===200&&releaseCopy(body)&&body.includes('Подать заявку')&&body.includes('action="/application"')&&!body.includes('href="/catalog"');
  }});
  const deskPage=require('./desk.cts').page(options,{token,role:'manager'});
  out.manager=releaseCopy(deskPage)&&deskPage.includes('Сохранить черновик')&&['/deskTheme.css','/deskTheme.js','id="df-client"','id="df-picker-open"','name="orderWarehouse"','name="order_manager"',
    'id="df-lots"','id="df-full-address"'].every(key=>deskPage.includes(key))&&
    deskPage.indexOf('name="orderWarehouse"')<deskPage.indexOf('id="df-picker-open"')&&
    options.managers.length>0&&options.warehouses.length>0&&!/deskOffers|deskPoints|df-points|df-offer/.test(deskPage);
  for(const role of names.filter(shopper)){
    const body: string=views.catalog({snapshot,role,profile:{role,favorites:[]},token,query:new URLSearchParams({kind:role})});
    const nav=Array.from(body.matchAll(/data-section="(\w+)"/g),m=>m[1]).slice(0,5);
    out[role]=releaseCopy(body)&&nav.join(',')==='catalog,favorites,account,purchases,cart'&&body.includes('action="/cart/add"')&&body.includes('href="/purchases"')&&
      !body.includes('href="/cjm"')&&!body.includes('class="catalog-roles"');
  }
  out.isolated=[...names.filter(shopper),'applicant'].every((role: string)=>
    ['/orders/1','/manager/v2-orders','/team','/state','/cjm','/applications'].every(path=>!allowed(role,path,false))&&
    ['/manager/v2-orders/clients','/manager/v2-orders/new','/search','/applications'].every(path=>!allowed(role,path,true)));
  const availability=desk.availability?.(snapshot);
  const eligible=(p: Row)=>p.linked&&p.breeder>0&&p.breeder===p.owner&&p.breeder<100000000;
  if(desk.warehouses?.length){
    const cities=desk.warehouses;
    const mixed=availability&&snapshot.products.find((p: Row)=>{
      if(!eligible(p))return false;
      const counts=cities.map((w: Row)=>availability.stocks.get(p.id)?.[w.id]);
      return counts.every(Number.isSafeInteger)&&counts.includes(0)&&counts.some((n: number)=>n>0);
    });
    for(const role of names.filter(shopper))out[role+'Cities']=!!mixed&&
      await cityCheck({snapshot,availability,role,token,pack:mixed,options,cities});
  }
  const empty=availability&&snapshot.products.find((p: Row)=>eligible(p)&&
    require('./catalogView.mts').balanceFor(availability.stocks,p).state==='no');
  const pack=empty||snapshot.products.find(eligible);
  if(!pack)throw Error('sample');
  for(const kind of ['owner','breeder'] as const){
    const session: CheckoutProfile={role:kind,token,personal:{entries:[],favorites:[]},favorites:[]};
    require('./shopCity.mts').prepare(session,desk.warehouses);
    const profile=(b?: Fields)=>dashboard.show({path:'/profile',profile:session,post:!!b,b,snapshot,
      send:(code: number,body: string)=>code===200&&body,redirect:(path: string)=>path});
    out[kind+'Profile']=profile({action:'favorite',id:String(pack.id)})==='/favorites'&&
      profile().includes('href="/favorites"')&&
      views.catalog({snapshot,role:kind,token,profile:session,favoritesPage:true,query:new URLSearchParams()})
        .includes('data-product="'+pack.id+'"')&&
      profile({action:'add',title:'Проверка',day:'2027-04-01'})==='/profile#records'&&
      releaseCopy(profile())&&profile().includes('Проверка')&&profile().includes(kind==='owner'?'Календарь ухода':'Приглашённые семьи');
    const step=async(path: string,b?: Fields | null,purchaseRef?: string)=>{
      let response: {code?: number;body?: string;location?:string}={};
      await require('./shop.cts').handle({session,role:kind,kind,path,post:!!b,b,snapshot,availability,checkout,desk,sid:token,purchaseRef,
        current:()=>true,send:(code: number,body: string)=>{response={code,body}},redirect:(location: string)=>{response={location}}});
      return response;
    };
    const add=await step('/cart/add',{token,kind,id:String(pack.id)});
    const review=await step('/checkout');
    const key=review.body?.match(/name="key" value="([^"]+)"/)?.[1];
    // The HTTP handler prepares the city and the browser submits the quoted
    // fee, even for free pickup. Use only the offered methods on this review.
    const quote=session.shop!.quote;
    const payment=quote?.settings?.payments[0];
    const shipping: Fields=quote?.points?.length?{method:'pickup',point:'0',expected_delivery:'0'}:
      {method:'delivery',city:require('../src/warehouseLabel')(session.orderWarehouse)||'Москва',street:'Тестовая, 1'};
    if(key&&quote?.configured&&shipping.method==='delivery'){
      const {quote:rate}=await desk.terms.quote({...shipping,goods:String(pack[kind]/100)});
      shipping.expected_delivery=String(rate?.price??'');
      if(rate?.dates?.length)shipping.date=rate.dates[0];
    }
    const receipt=key&&payment?await step('/checkout',{token,kind,key,payment,...shipping}):undefined;
    const orders=await step('/purchases');
    const detail=await step('/purchases',null,'t1');
    const repeatKey=detail.body?.match(/name="key" value="([^"]+)"/)?.[1];
    const again=repeatKey?await step('/cart',{token,kind,action:'repeat',id:'1',key:repeatKey}):undefined;
    const cart=await step('/cart');
    if(empty)out[kind+'Supply']=detail.body?.includes('Под обеспечение')&&cart.body?.includes('Под обеспечение');
    out[kind+'Purchase']=add.location==='/cart'&&review.code===200&&receipt?.location==='/purchases'&&
      [review,orders,detail,cart].every(res=>releaseCopy(res.body))&&review.body?.includes('Сохранить черновик')&&
      orders.body?.includes('href="/purchases?order=t1"')&&detail.body?.includes('class="order-card"')&&
      orders.body?.includes('Черновик заказа №')&&orders.body?.includes('Повторить заказ')&&again?.location==='/cart'&&cart.body?.includes(pack.sku);
  }
  return Object.fromEntries(Object.entries(out).map(([key,passed])=>[key,passed===true]));
}
// Follow a single pack through every configured warehouse, comparing
// the displayed quantities with the unmodified feed. No order is submitted.
async function cityCheck({snapshot,availability,role,token,pack,options,cities}: { snapshot: Snapshot; availability: Row; role: string; token: string; pack: Row; options: Row; cities: Row[] }){
  const city=require('./shopCity.mts'),{handle}=require('./shop.cts');
  if(JSON.stringify(cities)!==JSON.stringify(options.warehouses))return false;
  const id=String(pack.id);
  const profile={role,token,personal:{favorites:[pack.id],entries:[]},favorites:[pack.id]};
  city.prepare(profile,cities);
  const step=(path: string,b?: Row)=>handle({path,session:profile,kind:role,role,post:!!b,b,snapshot,availability,
    desk:{options:async()=>options},checkout:{place:()=>{throw Error('read only')}},current:()=>true,
    send:(code: number,body: string)=>code===200?body:'',redirect:(to: string)=>to});
  if(await step('/cart/add',{kind:role,id,token})!=='/cart')return false;
  for(const w of cities){
    let saved: {orderWarehouse?: string} | undefined;
    if(city.change({profile,b:{token,orderWarehouse:w.id,returnTo:'/cart'},save:(data: {orderWarehouse?: string})=>{saved=data},
      redirect:(to: string)=>to,send:()=>false})!=='/cart'||saved?.orderWarehouse!==w.id)return false;
    const n=availability.stocks.get(pack.id)[w.id];
    const filtered=require('./catalogSearch.cts').search(snapshot,role,{stock:'yes'},availability.stocks,w.id);
    // XML-only facets intentionally ignore the old stock query. Check every
    // pack's local availability, including other sizes grouped on one card.
    const packs=filtered.list.flatMap((p: Row)=>p.variants||[p]);
    if(filtered.xml){
      if(!packs.some((p: Row)=>p.id===pack.id)||!packs.every((p: Row)=>{
        const count=availability.stocks.get(p.id)?.[w.id];
        return p.in_stock===(Number.isSafeInteger(count)&&count>=0?count>0:null);
      }))return false;
    }else if(!packs.every((p: Row)=>availability.stocks.get(p.id)?.[w.id]>0))return false;
    const detail=views.catalog({snapshot,role,token,profile,availability,query:new URLSearchParams({kind:role,id})});
    const favorites=views.catalog({snapshot,role,token,profile,availability,favoritesPage:true,query:new URLSearchParams()});
    const cityList=(body: string)=>{
      const group=body.match(/<form class="shop-city"[^>]*>(.*?)<\/form>/s)?.[1];
      return group&&group.includes('<select name="orderWarehouse"')&&!/<button|Применить/.test(group)&&
        cities.every((city: Row)=>group.includes('<option value="'+city.id+'"'+(w.id===city.id?' selected=""':'')+'>'+city.name+'</option>'));
    };
    if(![detail,favorites].every(body=>cityList(body)&&body.includes('<dt>'+w.name+'</dt>')&&
      body.includes('>'+n.toLocaleString('ru-RU')+' шт.</dd>')&&!body.includes('Остатки по складам')))return false;
    for(const path of ['/cart','/checkout']){
      const body=await step(path);
      if(!cityList(body)||!body.includes(w.name+' · '+n+' шт.')||
         (n===0)!==body.includes('Под обеспечение'))return false;
    }
  }
  return true;
}
// Fixed control queries only. The private verifier never gets page content,
// product identifiers from the mirror, or any session/identity material.
// Exercise a different filter configuration without touching the published
// snapshot, accounts or persistent settings. Only return flags and counts.
function filterChecks(snapshot: Snapshot){
  const search=require('./catalogSearch.cts');
  const rows=search.settings(snapshot);
  const available=rows.filter((row: Row)=>row.canFilter);
  const extra=available.filter((row: Row)=>row.key.startsWith('fx_'));
  const sample=extra.filter((row: Row)=>row.valuesCount>1&&row.canDetail).sort((a: Row,b: Row)=>b.count-a.count)[0];
  const admin=require('./filterAdmin.cts').page({rows,token:randomUUID(),revision:'local',nonce:randomUUID()});
  const result={settings:rows.length,available:available.length,extra:extra.length,
    visible:rows.filter((row: Row)=>row.enabled).length,
    editor:rows.length>0&&rows.every((r: Row)=>admin.includes('data-key="'+r.key+'"'))&&
      names.every((role: string)=>allowed(role,'/admin/catalog-filters',true)===(role==='admin')),
    configured:false,detail:false,owner:false,breeder:false};
  if(!sample)return result;
  const {key}=sample;
  const items=snapshot.products.filter((p: Row)=>p.features?.some(([k]: readonly [string,string])=>search.featureKey(k)===key));
  const stride=Math.max(1,Math.floor(items.length/80));
  const isolated={...snapshot,products:items.filter((_: Row,i: number)=>i%stride===0).slice(0,100)};
  const initial=search.settings(isolated);
  const enabled=[{key,enabled:true,highlight:true,detail:true}];
  search.configure(isolated,enabled);
  const listing=search.search(isolated,'owner',{});
  const group=listing.groups[0];
  const option=group?.key===key&&group.values.find((v: Row)=>v.count>0&&v.count<listing.total);
  if(!option)return result;
  const token=randomUUID();
  for(const role of names.filter(shopper)){
    const query=new URLSearchParams({kind:role,[key]:option.value});
    const body=views.catalog({role,profile:{role,favorites:[]},token,snapshot:isolated,query});
    result[role]=body.includes('<dialog id="catalog-filters"')&&body.includes('data-key="'+key+'" data-highlight')&&
      body.includes('data-total="'+option.count+'"')&&body.includes('checked="" value="'+option.value+'"');
  }
  const product=search.search(isolated,'owner',{[key]:option.value}).list[0];
  const details=()=>require('./catalogPreferences.cts').detailRows(isolated,product);
  const highlighted=details().some((r: Row)=>search.featureKey(r.label)===key&&r.highlight);
  search.configure(isolated,[{key,enabled:false,detail:false}]);
  result.detail=highlighted&&!details().some((r: Row)=>search.featureKey(r.label)===key);
  result.configured=initial.some((r: Row)=>r.key===key)&&group.highlight&&
    !search.search(isolated,'owner',{}).groups.some((g: Row)=>g.key===key)&&
    JSON.stringify(rows)===JSON.stringify(search.settings(snapshot));
  return result;
}
function desktop({snapshot,desk}: { snapshot: Snapshot; desk: Row }){
  const availability=desk.availability?.(snapshot);
  const {handle}=require('./storefront.mts');
  const {products}=require('./deskLookup.cts');
  const {search}=require('./catalogSearch.cts');
  const token=randomUUID();
  const view=(role: string,q: string,mode='list',readOnly=false)=>handle({snapshot,query:new URLSearchParams({q}),role,availability,token,mode,
    profile:{role,favorites:[]},readOnly,send:(code: number,body: string)=>code===200?body:''});
  const q='клатц для кошек 10 кг';
  const count=search(snapshot,'breeder',{q}).total;
  const page=view('manager',q);
  const site=names.filter(shopper).every((role: string)=>{
    const grid=view(role,'230339');
    return grid.includes('dc-card')&&grid.includes('230339')&&grid.includes('action="/cart/add"')&&
      !view(role,'230339','list',true).includes('action="/cart/add"')&&view(role,q,'suggest').includes('dc-option-product');
  });
  const offer=products(snapshot,{q:'34100028'},availability?.stocks).items.find((p: Row)=>p.sku==='34100028');
  const filter=products(snapshot,{q:'клатц',facets:'1'},availability?.stocks);
  const galleries=names.filter(shopper).every((role: string)=>{
    const grid=view(role,q);
    return grid.includes('srcset="/catalog-photo/')&&grid.includes('loading="eager"')&&
      grid.includes('data-image="/catalog-photo/')&&grid.includes('data-srcset="/catalog-photo/');
  });
  return {smartCount:count,cities:desk.warehouses?.length||0,manager:page.includes('dc-card')&&page.includes('dc-filters')&&!page.includes('action="/cart/add"'),
    shoppers:site,galleries,filters:filterChecks(snapshot),stock:page.includes('Остатки по складам'),facets:filter.total>0&&filter.groups.length>0,
    manual:offer?.manualPrice===true&&offer.price===0,isolated:view('applicant',q)===''};
}
module.exports={check,desktop,filterChecks};
