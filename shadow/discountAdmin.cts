'use strict';
import type { Row, Session, Store, Snapshot, Send, Handler } from './serverTypes.cts';

const {createHash,randomUUID}: typeof import('node:crypto')=require('node:crypto');
const {reactScreen,frame,discountAdmin}=require('./view.cts').helpers;
const {productCount}=require('./catalogView.mts');
const {SORTS}=require('../src/catalog');
const {flagLabels,flagOf,isFlag}=require('./discountRules.mts');
const lookup=require('./deskLookup.cts');
const {ready}=require('./catalog.cts');
const path='/admin/discounts';
// Browsers cache this script for a day. Invalidate it when the picker
// or the embedded server price formula changes, including on redeploy.
const client=Buffer.from(require('./uiAssets.mts').read('discounts'));
const clientVersion=createHash('sha256').update(client).digest().readUIntBE(0,6);
const key='catalog/discounts/v1';
const roles={owner:'Владелец',breeder:'Заводчик'};
const channels={shop:'Самостоятельная покупка',desk:'Заказ через менеджера'};
const allowed=(s: Row)=>s?.role==='admin'||s?.role==='lead';
const selected=(options: Row,input: Row)=>Object.keys(options).filter(k=>input[k]==='1');
const labels=(options: Row,keys: string[])=>keys.map((k: string)=>options[k]).join(', ');
const digits=(n: number)=>String(n).padStart(2,'0');
const local=(ms: number)=>new Date(ms+3*3600000).toISOString().slice(0,16);
const date=(ms: number)=>{
  const d=new Date(ms+3*3600000);
  return digits(d.getUTCDate())+'.'+digits(d.getUTCMonth()+1)+'.'+d.getUTCFullYear()+', '+local(ms).slice(11);
};
function timestamp(value: unknown){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value))return NaN;
  const ms=Date.parse(value+':00+03:00');
  return Number.isFinite(ms)&&local(ms)===value?ms:NaN;
}
function read(store: Store){
  return store?.profiles?.get(key)??{revision:0,campaigns:[] as Row[]};
}

// Persist only an exact pack identity. The picker and saving both check the
// allow-list used by the order desk. No price or pack details from the browser.
const eligible=(p: Row)=>p.price>0&&!!p.sku?.trim();
const item=(p: Row)=>({id:p.id,sku:p.sku,pack:p.pack||''});
const stamp=(p: Row)=>createHash('sha256').update(JSON.stringify(item(p))).digest('base64url').slice(0,22);
function choice(p: Row){
  return {...item(p),name:p.name,brand:p.brand,price:p.price,image:require('./catalogPhotos.mts').variant(p.image)?.thumb||p.image,stamp:stamp(p)};
}
function products({session,snapshot,params,send}: { session: Session; snapshot: Snapshot; params: Row; send: Send }){
  if(!allowed(session))return send(403);
  if(!ready(snapshot))return send(503);
  const result=lookup.products(snapshot,params,null,{allow:eligible,allMatches:params.get('all')==='1'});
  if(result.items)result.items=result.items.map(choice);
  return send(200,JSON.stringify(result),'application/json');
}
function parseItems(input: string | undefined,index: Row){
  let pairs;
  try{pairs=JSON.parse(input||'')}catch{return null}
  if(!Array.isArray(pairs)||pairs.length>index.size)return null;
  const items=new Map();
  for(const pair of pairs){
    if(!Array.isArray(pair)||pair.length!==2)return null;
    const p=index.get(pair[0]);
    if(!p||items.has(p.id)||pair[1]!==stamp(p))return null;
    items.set(p.id,item(p));
  }
  return [...items.values()];
}
function changes(previous: Row,c: Row){
  const edits: string[]=[];
  const add=(title: string,current: string,old: string)=>{if(current!==old)edits.push(title+' · '+(old?old+' → ':'')+current)};
  const values: [string, (x: Row) => string][]=[
    ['Название',(x: Row)=>x.name],['Скидка',(x: Row)=>x.percent+'%'],['Начало',(x: Row)=>date(x.start)],['Окончание',(x: Row)=>date(x.end)],
    ['Кому',(x: Row)=>labels(roles,x.roles)],['Где',(x: Row)=>labels(channels,x.channels)],
    ['Ярлык в каталоге',(x: Row)=>flagLabels[flagOf(x.flag)]],
    ['Состояние',(x: Row)=>x.stoppedAt==null?'Включена':'Выключена']
  ];
  for(const [name,format] of values)add(name,format(c),previous&&format(previous));
  function diff(title: string,from: Row[],to: Row[]){
    const known=new Set(to.map(stamp));
    const packs=from.filter((p: Row)=>!known.has(stamp(p))).map((p: Row)=>[p.sku,p.pack].filter(Boolean).join(' · '));
    if(packs.length)edits.push(title+' ('+packs.length+') · '+packs.join(', '));
  }
  const old=previous?.items||[];
  diff('Добавлены',c.items,old);
  diff('Убраны',old,c.items);
  return edits;
}
function editor(c: Row,index: Map<number, Row>){
  const choices=c.items.map((p: Row)=>{
    const current=index.get(p.id);
    return current&&stamp(current)===stamp(p)?choice(current):{...item(p),stamp:stamp(p),missing:true};
  });
  const {id,name,percent,start,end,enabled}=c;
  return {sorts:SORTS,roles,channels,draft:{id,name,percent,start,end,enabled,flag:flagOf(c.flag),
    roles:c.roles,channels:c.channels,choices:JSON.stringify(choices)}};
}
function groups(campaigns: Row[],now: number){
  const active={title:'Действующие',status:'Действует',campaigns:[] as Row[]};
  const planned={title:'Запланированные',status:'Запланирована',campaigns:[] as Row[]};
  const disabled={title:'Выключенные',status:'Выключена',campaigns:[] as Row[]};
  const finished={title:'Завершённые',status:'Завершена',campaigns:[] as Row[]};
  for(const c of campaigns){
    const stopped=c.stoppedAt!=null,ended=c.end<=now;
    const group=ended?finished:stopped?disabled:now<c.start?planned:active;
    group.campaigns.push({
      id:c.id,name:c.name,percent:c.percent,flag:flagOf(c.flag),status:group.status,
      tone:group===active?'ready':stopped?'warn':'syncing',
      action:ended?null:stopped?'enable':'stop',
      period:date(c.start)+' — '+date(c.end)+' МСК',count:productCount(c.items.length),
      scope:labels(roles,c.roles)+' · '+labels(channels,c.channels),
      history:c.history.map(({event,author,at,changes}: { event: string; author: string; at: number; changes: string[] })=>({event,author,at:date(at),changes}))
    });
  }
  return [active,planned,disabled,finished].filter(group=>group.campaigns.length);
}
function handle({post,session,store,b,send,redirect,snapshot,nonce,authorName,now=Date.now()}: Handler & { store: Store; snapshot: Snapshot; nonce: string; authorName: string; now?: number }){
  if(!allowed(session))return send(403);
  if(!store?.profiles)return send(503);
  const {revision,campaigns}=read(store);
  const available=ready(snapshot);
  const index=()=>new Map<number,Row>(lookup.catalog(snapshot).filter(eligible).map((p: Row)=>[p.id,p]));
  const title='Скидки на товары';
  function page(status: number,error?: string | null,edit: Row | null=null,items?: Map<number,Row>){
    const saved=!post&&session.discountSaved;
    delete session.discountSaved;
    const token=session.token;
    const content=discountAdmin({title,path,token,revision,available,error,saved,
      ...(edit?editor(edit,items!):{groups:groups(campaigns,now)})});
    return send(status,frame(title,content,token,false,session.role,0,'account',edit&&reactScreen('discountHead',{nonce,version:clientVersion})));
  }
  if(!post)return page(200);
  const fields=['token','action','revision','id'];
  if(b.action==='save')fields.push('items','name','percent','start','end','enabled','flag',...Object.keys(roles),...Object.keys(channels));
  if(!['new','edit','save','enable','stop'].includes(b.action!)||Object.keys(b).some(k=>!fields.includes(k)))return send(400);
  if(b.revision!==String(revision))return page(409,'Скидки уже изменились. Проверьте актуальные условия и повторите действие.');
  const old=campaigns.find((c: Row)=>c.id===b.id);
  if(!old&&(b.id||!['save','new'].includes(b.action!)))return send(404);
  if(!available&&b.action!=='stop')return page(503,'Сейчас нельзя проверить фасовки. Обновите страницу позже.');
  if(b.action==='new')return page(200,null,{id:'',name:'',start:local(now),end:'',percent:'',enabled:true,
    items:[],roles:Object.keys(roles),channels:Object.keys(channels)},index());
  if(b.action==='edit')return page(200,null,{...old,start:local(old.start),end:local(old.end),enabled:old.stoppedAt==null},index());
  let next,event;
  if(b.action==='save'){
    const products=index(),items=parseItems(b.items,products);
    if(!items)return page(409,'Список товаров или фасовка изменились. Откройте подбор заново.');
    const input={name:typeof b.name==='string'?b.name.trim():'',id:old?.id||'',start:b.start,end:b.end,percent:b.percent,
      flag:b.flag===undefined?flagOf(old?.flag):b.flag,enabled:b.enabled==='1',items,roles:selected(roles,b),channels:selected(channels,b)};
    const reject=(msg: string)=>page(422,msg,input,products);
    const start=timestamp(b.start),end=timestamp(b.end);
    if(!isFlag(input.flag))return reject('Выберите цвет ярлыка или «Без ярлыка».');
    if(!input.name||input.name.length>100||/[\p{Cc}\p{Cf}]/u.test(input.name))return reject('Укажите название до 100 символов.');
    if(!/^[1-9]\d?$/.test(b.percent||""))return reject('Укажите целый процент от 1 до 99.');
    if(!Number.isFinite(start)||!Number.isFinite(end)||end<=start||end<=now)
      return reject('Проверьте даты и время. Окончание должно быть позже начала и текущего времени.');
    if(!input.roles.length||!input.channels.length)return reject('Укажите, кому и где доступна скидка.');
    if(!items.length)return reject('Выберите хотя бы один товар.');
    next={id:old?.id||randomUUID(),name:input.name,start,end,percent:Number(b.percent),flag:input.flag,roles:input.roles,
      channels:input.channels,items,stoppedAt:input.enabled?null:old?.stoppedAt??now};
    event=old?'Условия изменены':'Скидка создана';
  }else{
    const enable=b.action==='enable';
    if(old.end<=now||enable!==(old.stoppedAt!=null))return page(409,'Состояние скидки изменилось. Проверьте срок и настройки.');
    if(enable){
      const products=index();
      if(old.items.some((p: Row)=>!products.has(p.id)||stamp(products.get(p.id)!)!==stamp(p)))
        return page(409,'Есть недоступные фасовки. Измените список товаров перед включением.');
    }
    next={...old,stoppedAt:enable?null:now};
    event=enable?'Скидка включена':'Скидка остановлена';
  }
  const edits=changes(old,next);
  if(edits.length){
    const actor=session.admin||session.identity;
    const role=require('./roles.mts').title(actor?.role||session.role);
    const author=[role,authorName||actor?.name||actor?.id&&'№ '+actor.id].filter(Boolean).join(' · ');
    next.history=[{at:now,event,author,changes:edits},...old?.history||[]];
    // An edit to the label alone must not reorder equal-priority offers.
    const updated=old?campaigns.map((c: Row)=>c===old?next:c):[next,...campaigns];
    store.profiles.set(key,{revision:revision+1,campaigns:updated});
  }
  session.discountSaved=edits.length?event:'Условия не изменились';
  return redirect(path);
}

module.exports={path,read,handle,products,client};
