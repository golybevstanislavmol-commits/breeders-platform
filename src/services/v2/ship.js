'use strict';
const {normPhone,phoneSearch}=require('../../input');
const {validDay,moscowDay}=require('../../delivery/runs');
const engine=require('../../delivery/engine');
const zones=require('../../delivery/config');
const {cents}=require('../../money');
const {onReceipt}=require('../../paymentMethods');

const contactsList={call:'Позвонить',telegram:'Telegram',whatsapp:'WhatsApp',chat:'Написать в чат',email:'Написать на почту'};
const clean=v=>typeof v==='string'?v.trim().replace(/\s+/g,' '):'';
const text=(s,max)=>!!s && s.length<=max && !s.includes('\0');
const phone=s=>phoneSearch(s)&&normPhone(s);
const select=(rows,id,key='id')=>rows.find(r=>String(r[key])===String(id));
const cityKey=s=>clean(s).toLowerCase().replaceAll('ё','е');
const one=async(db,query,args)=>(await db.query(query,args)).rows[0];
const list=async(db,query,args)=>(await db.query(query,args)).rows;
const addressLabel=a=>[a.city,a.street,a.flat&&'кв. '+a.flat,a.entrance&&'под. '+a.entrance,
  a.floor&&'эт. '+a.floor,a.intercom&&'домофон '+a.intercom].filter(Boolean).join(', ');
const addressFields={city:120,street:300,flat:40,entrance:40,floor:20,intercom:40};

function contacts(ctx,{other,addressChanged}){
  return {rewritePast:false,notify:other?'deliveryOnly':'buyer',saveNewAddress:!!addressChanged};
}
function runs(ctx,{available,requested,shortage,unknown}){
  const complete=!shortage&&!unknown&&Number.isSafeInteger(available)&&Number.isSafeInteger(requested)&&available>=requested;
  return {complete,dateConfirmed:false};
}
function pickup(ctx,{pointOpen,complete,availableForRelease,allPrepared}){
  return {ready:!!(pointOpen&&complete&&availableForRelease&&allPrepared)};
}
function payChoice(ctx,{group,type,forOther}){
  const option=ctx.payments?.find(p=>p.key===type&&p[group]);
  const collect=option?option.receipt:!ctx.payments&&onReceipt(type);
  return {collect,warn:!!(forOther&&collect)};
}
const addressStamp=a=>require('../../phones').hash(JSON.stringify([a.id,a.user_id,a.label,a.note,...Object.keys(addressFields).map(k=>a[k])]));
function suggestions(config,addresses){
  const names=new Set(addresses.map(a=>a.city).filter(Boolean));
  for(const zone of config.zones)if(zone.active)for(const entry of zone.include||[]){
    if(typeof entry!=='string'||/фиас|fias|[a-f0-9]{8}-[a-f0-9]{4}/i.test(entry))continue;
    const name=entry.split('/').map(clean).join(', ');
    if(name.length>1&&name.length<=120)names.add(name);
  }
  return [...names].sort((x,y)=>x.localeCompare(y,'ru')).slice(0,500);
}
async function book(db,id,kind){
  const prefs=await one(db,'SELECT * FROM ship_preferences WHERE user_id=$1 AND kind=$2',[id,kind]);
  const addresses=await list(db,'SELECT * FROM user_addresses WHERE user_id=$1 ORDER BY id',[id]);
  const kennels=kind==='breeder'?await list(db,`SELECT k.id,k.title,l.address_id FROM kennel_sites k
      LEFT JOIN ship_kennels l ON l.kennel_id=k.id WHERE k.user_id=$1 ORDER BY k.id`,[id]):[];
  const recipients=await list(db,'SELECT id,name,phone FROM ship_recipients WHERE user_id=$1 ORDER BY id',[id]);
  return {prefs:prefs||{},addresses,kennels,recipients};
}
async function settings(db,lock=false){
  const {revision}=await one(db,'SELECT revision FROM ship_rules WHERE id'+(lock?' FOR SHARE':''));
  const payments=await list(db,"SELECT * FROM ship_payments ORDER BY (key='qr_cash') DESC,(key='online') DESC,key");
  const points=await list(db,'SELECT * FROM ship_effective_points ORDER BY point');
  const calendar=await list(db,`SELECT zone,to_char(day,'YYYY-MM-DD') AS date,slot,is_full AS "full" FROM ship_runs
    WHERE day>=$1 ORDER BY day`,[moscowDay()]);
  const {config}=await zones.load(db,lock);
  return {revision,payments,points,calendar,config};
}

function resolveAddress(b,user,profile,errors){
  const {addresses,kennels,prefs}=profile;
  const kennel=select(kennels,b.kennelId);
  if (b.kennelId&&!kennel) errors.push('Выберите питомник из своего списка.');
  const changed=b.kennelBase!=null&&b.kennelBase!==(b.kennelId||'');
  const primary=select(addresses,prefs.primary_id)||addresses[0];
  const saved=kennel?select(addresses,kennel.address_id):primary;
  const choice=changed?null:b.addressId;
  const a=choice?(choice==='new'?null:select(addresses,choice)):saved;
  if(choice&&choice!=='new'&&!a) errors.push('Адрес недоступен. Выберите другой адрес.');
  const addressId=String(a?.id||'new');
  const switchAddress=changed||(b.addressBase!=null&&addressId!==b.addressBase);
  const address={};
  for(const [field,limit] of Object.entries(addressFields)){
    const base=field==='city'?user.city:field==='street'&&!choice&&!kennel?user.address:'';
    const v=clean(!switchAddress&&b[field]!=null?b[field]:a?.[field]??base);
    if(v&&!text(v,limit)) errors.push('Проверьте длину полей адреса.');
    address[field]=v;
  }
  const comment=clean(!switchAddress&&b.comment!=null?b.comment:a?.note);
  const addressLabel=addressId==='new'&&!switchAddress?clean(b.addressLabel):'';
  if(addressLabel&&!text(addressLabel,80))errors.push('Сократите название адреса до 80 символов.');
  return {kennelId:kennel?.id||null,addressId,address,comment,addressLabel};
}
async function prepare(db,{iam,user},body={}){
  const profile=await book(db,user.id,iam.kind);
  const {cities}=await one(db,'SELECT cities FROM sku_config WHERE id FOR SHARE');
  const cfg=await settings(db,true);
  return resolve({iam,user},body,{profile,cities,cfg});
}

// Keep field validation and recipient handling identical for a stored
// address book and for a prevalidated profile passed in by the V2 desk.
function resolve({iam,user},body,{profile,cities,cfg}){
  const errors=[];
  const fields=['method','date','desiredDate','point','payment','wish','contact','recipient','recipientName','recipientPhone',
    'saveRecipient','orderNote','addressLabel','addressBase','addressId','kennelBase','kennelId','comment',...Object.keys(addressFields)];
  if(fields.some(k=>body[k]!=null&&typeof body[k]!=='string')) errors.push('Обновите форму оформления заказа.');
  const {prefs,recipients}=profile;
  const payments=cfg.payments.filter(p=>p[iam.kind]);
  const points=cfg.points.filter(p=>p.enabled&&p.effective_warehouse);
  const {address,comment,...choice}=resolveAddress(body,user,profile,errors);
  const method=clean(body.method)||prefs.method||'delivery';
  const isPickup=method==='pickup';
  if(!['pickup','delivery'].includes(method)) errors.push('Выберите способ получения.');
  const point=body.point?select(points,body.point,'point'):select(points,prefs.point,'point')||points[0];
  if(isPickup&&!point) errors.push('Выберите действующий пункт выдачи.');
  if(!isPickup&&(!address.city||address.street.length<3)) errors.push('Укажите город, улицу и дом.');
  const matched=!isPickup&&cfg.config.enabled&&address.city&&address.street&&engine.quote(cfg.config,address);
  const route=matched?.matched?cfg.config.zones.find(z=>z.id===matched.zoneId):null;
  const warehouse=isPickup?point?.effective_warehouse:route?cities[cityKey(route.warehouse)]:null;
  // An unlinked route or pickup point must never use another city's stock.
  const location={city:address.city,...(isPickup?{pickupWarehouse:warehouse||''}:route?{routeWarehouse:warehouse||''}:{})};
  const recipient=clean(body.recipient)||'me';
  const other=recipient!=='me';
  const saved=select(recipients,recipient);
  if(other&&recipient!=='other'&&!saved) errors.push('Выберите получателя из своего списка.');
  const recipientName=clean(other?(saved?.name??body.recipientName):user.name);
  const recipientPhone=phone(clean(other?(saved?.phone??body.recipientPhone):user.phone));
  if(!text(recipientName,120)||!recipientPhone) errors.push('Укажите имя и телефон получателя.');
  const contact=clean(body.contact)||prefs.contact||'call';
  if(!Object.hasOwn(contactsList,contact)) errors.push('Выберите способ связи с покупателем.');
  const payment=body.payment?select(payments,body.payment,'key'):select(payments,prefs.payment,'key')||payments[0];
  if(!payment) errors.push('Способ оплаты недоступен. Выберите другой.');
  const orderNote=clean(body.orderNote);
  if(orderNote&&!text(orderNote,500))errors.push('Сократите комментарий к заказу до 500 символов.');
  const wish=clean(body.wish);
  if((comment&&!text(comment,500))||(wish&&!text(wish,300))) errors.push('Сократите комментарий к доставке.');
  return {...profile,...choice,citySuggestions:suggestions(cfg.config,profile.addresses),userId:user.id,kind:iam.kind,method,point,points,location,warehouse:warehouse||null,
    errors,address,comment,orderNote,wish,contact,payments,payment,route,calendar:cfg.calendar,revision:cfg.revision,
    recipient,recipientName,recipientPhone,recipientOther:other,saveRecipient:recipient==='other'&&body.saveRecipient==='1',
    date:clean(body.date),desiredDate:clean(body.desiredDate)};
}

function schedule(zone,calendar){
  const changes=calendar.filter(x=>x.zone===zone.id);
  const closed=[...zone.closed,...changes.filter(x=>x.full).map(x=>x.date)];
  const dates=[];
  const now=new Date();
  for(let i=0;i<4;i++){
    const next=engine.quoteZone({...zone,closed},0,now).dates;
    if(!next.length) break;
    closed.push(...next);
    dates.push(...next.map(date=>({date,interval:changes.find(x=>x.date===date)?.slot||null})));
  }
  return dates;
}

function quote(d,{goodsCents,rows=[]}){
  const errors=[...(d.errors||[])];
  const isPickup=d.method==='pickup';
  const route=d.route;
  const valid=Number.isSafeInteger(goodsCents)&&goodsCents>=0;
  const subtotal=valid?goodsCents:0;
  if(!valid||!rows.length) errors.push('Выберите товары.');
  const finiteFree=route?.freeFrom!=null;
  const remainingFree=finiteFree?Math.max(0,cents(route.freeFrom)-subtotal):null;
  const remainingMin=route?Math.max(0,cents(route.min)-subtotal):0;
  if(remainingMin) errors.push('Минимальная сумма доставки ещё не набрана.');
  const feeCents=isPickup||remainingFree===0?0:route?.price!=null?cents(route.price):null;
  const complete=rows.length>0&&rows.every(r=>runs({},{
    available:r.qty,requested:r.qty,shortage:r.shortage,unknown:!r.stockLabel||r.stockLabel==='Уточняем'||r.stockLabel==='Под заказ'
  }).complete);
  const dates=complete&&route&&!remainingMin&&feeCents!=null?schedule(route,d.calendar):[];
  const chosen=dates.length&&d.date!=='manager'?(d.date?select(dates,d.date,'date'):dates[0]):null;
  if(dates.length&&d.date&&d.date!=='manager'&&!chosen) errors.push('Выбранный рейс недоступен. Выберите другую дату.');
  if(isPickup&&d.desiredDate&&(!validDay(d.desiredDate)||d.desiredDate<moscowDay())) errors.push('Проверьте желаемый день самовывоза.');
  const needsApproval=isPickup?!complete:!chosen;
  const {collect,warn}=payChoice(d,{type:d.payment?.key,group:d.kind,forOther:d.recipientOther});
  const point=isPickup?d.point:null;
  const snapshot={...(isPickup?{pointGeneration:point?.generation||0}:d.address),method:d.method,point:point?.point||null,city:isPickup?point?.city:d.address?.city,
    address:isPickup?[point?.city,point?.address].join(', '):addressLabel(d.address||{}),
    warehouse:d.warehouse,route:route?.name||null,zoneId:route?.id||null,
    kennelId:d.kennelId,recipientName:d.recipientName,recipientPhone:d.recipientPhone,recipientOther:d.recipientOther,
    recipientScope:contacts({}, {other:d.recipientOther}).notify,comment:isPickup?'':d.comment,contact:d.contact,...(d.orderNote&&{orderNote:d.orderNote}),
    date:chosen?.date||null,interval:chosen?.interval||null,wish:isPickup?'':d.wish,
    desiredDate:isPickup&&d.desiredDate||null,feeCents,needsApproval,contactRequired:needsApproval,
    payment:d.payment?.key,paymentLabel:d.payment?.label,paymentForm:d.payment?.form,collectMoney:collect,
    revision:d.revision};
  return {snapshot,errors,canSubmit:!errors.length,feeCents,shipping:feeCents,needsApproval,dates,complete,
    remainingMin,remainingFree,warn,ready:pickup({}, {pointOpen:!!point,complete}).ready};
}

async function saveAddress(db,userId,kind,a,note,main=false,kennelId=null,label=''){
  const values=[userId,...Object.keys(addressFields).map(k=>a[k]||'')];
  const existing=await one(db,`SELECT id FROM user_addresses WHERE user_id=$1 AND city=$2 AND street=$3
    AND flat=$4 AND entrance=$5 AND floor=$6 AND intercom=$7 ORDER BY id LIMIT 1`,values);
  const {id}=existing||await one(db,`INSERT INTO user_addresses(user_id,city,street,flat,entrance,floor,intercom,note,label)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[...values,note||'',label]);
  if(main) await db.query(`INSERT INTO ship_preferences(user_id,kind,primary_id) VALUES($1,$2,$3)
    ON CONFLICT(user_id,kind) DO UPDATE SET primary_id=EXCLUDED.primary_id`,[userId,kind,id]);
  if(kennelId) await db.query(`INSERT INTO ship_kennels(kennel_id,address_id) VALUES($1,$2)
    ON CONFLICT(kennel_id) DO UPDATE SET address_id=EXCLUDED.address_id`,[kennelId,id]);
  return id;
}
const rememberRecipient=(db,id,name,phone)=>db.query(`INSERT INTO ship_recipients(user_id,name,phone)
  VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[id,name,phone]);
async function remember(db,{user,iam},d,q){
  if(!q.canSubmit||d.userId!==user.id||d.kind!==iam.kind) throw Error('Нельзя сохранить условия получения заказа.');
  const uid=user.id;
  await db.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[uid]);
  if(d.method==='delivery') await saveAddress(db,uid,iam.kind,d.address,d.comment,false,null,d.addressLabel);
  if(d.saveRecipient) await rememberRecipient(db,uid,d.recipientName,d.recipientPhone);
  await db.query(`INSERT INTO ship_preferences(user_id,kind,method,point,payment) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(user_id,kind) DO UPDATE SET method=EXCLUDED.method,point=EXCLUDED.point,payment=EXCLUDED.payment`,
    [uid,iam.kind,d.method,d.point?.point,d.payment.key]);
}
module.exports={prepare,resolve,quote,remember,runs,pickup,payChoice,contacts,book,settings,contactsList,
  suggestions,addressStamp,saveAddress,rememberRecipient,addressLabel,addressFields,clean,text,phone,one,list};
