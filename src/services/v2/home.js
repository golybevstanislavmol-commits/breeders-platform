'use strict';
const {positiveInt}=require('./iamShop');
const {one,list,clean,text}=require('./ship');
const {validDay,moscowDay}=require('../../delivery/runs');
const {quote}=require('./level');
const {html,rub}=require('../../html');
const {randomBytes}=require('node:crypto');
const {hash}=require('../../phones');
const {normPhone,phoneSearch}=require('../../input');

function check(ok,message='Проверьте данные.',status=422){
  if(!ok) throw Object.assign(Error(message),{homeStatus:status});
}
function found(row){
  check(row,'Запись недоступна.',404);
  return row;
}
function home(ctx,{group,visits,start,due,bought}){
  const first=group==='breeder'?!bought:!bought&&!visits;
  return {showAction:!!due,target:first||group==='breeder'&&start==='shop'?'/app/shop':
    group==='breeder'&&start==='nursery'?'/app/home/kennels':'/app/home'};
}
function pets(ctx,{actor,field}){
  return {allowed:actor==='owner'||actor==='manager'&&['pet','weight','diet','food','breed','age'].includes(field)};
}
function publicProfile(ctx,{published,phoneConsent}){
  return {showPhone:!!published&&phoneConsent===true};
}
function familyView(ctx,{actor,field}){
  return {allowed:actor==='breeder'&&['pet','state','first','reward'].includes(field)};
}
function reviews(ctx,{owner,purchased,approved,amount=0}){
  return {points:approved&&(!owner||purchased)?amount:0};
}
function hide(ctx,{awarded,approvedAgain,amount=0}){
  return {extraPoints:awarded||!approvedAgain?0:amount};
}
function exit(ctx,{closeRequested,verified}){
  return {deleteHistory:false,close:!!closeRequested&&!!verified};
}

const blocks={repeat:'Повтор заказа',points:'Баллы и уровень',kennels:'Питомники',calendar:'Календарь',families:'Приглашения',
  favorites:'Избранное',promo:'Акции',reviews:'Отзывы',contact:'Связь с менеджером'};
const starts={home:'Кабинет',shop:'Каталог',nursery:'Мой питомник'};
async function start(db,{user,iam}){
  if(iam?.status!=='approved')return '/app/shop';
  const row=await one(db,`INSERT INTO home_preferences(user_id,kind,visits) VALUES($1,$2,1)
    ON CONFLICT(user_id,kind) DO UPDATE SET visits=home_preferences.visits+1 RETURNING start_page,visits`,[user.id,iam.kind]);
  const bought=!!await one(db,`SELECT FROM level_purchases WHERE user_id=$1 AND kind=$2 AND cash>returned LIMIT 1`,[user.id,iam.kind]);
  const initial=home({}, {group:iam.kind,start:row.start_page,visits:row.visits-1,bought});
  if(iam.kind==='owner'&&initial.target==='/app/shop'){
    const item=await one(db,`SELECT i.product_id FROM iam_invitations i JOIN iam_pets p ON i.id=p.invitation_id
      WHERE p.owner_id=$1 AND p.archived IS NULL AND i.accepted_by=$1 AND i.breeder_id=p.breeder_id AND i.product_id IS NOT NULL
      AND NOT EXISTS(SELECT FROM iam_attribution_cases c WHERE c.pet_id=p.id AND c.resolved_at IS NULL)
      ORDER BY i.accepted_at DESC LIMIT 1`,[user.id]);
    if(item) return initial.target+'?recommended='+item.product_id;
  }
  return initial.target;
}
async function activeOrders(db,req){
  // One consistent read. Never pass the order snapshot or the bank row to
  // the dashboard renderer, and never invoke the exchange from the header.
  const rows=await list(db,`SELECT o.id,o.status,o.total,o.details->>'method' AS method,
    CASE WHEN u.last_snapshot IS NOT NULL AND (p.id IS NOT NULL OR u.ready) THEN
      jsonb_build_object('order',jsonb_build_object('items',o.items,'address',o.address,'details',o.details,
        'edit_revision',o.edit_revision,'points_used',o.points_used,'total',o.total,'accepted_data',a.snapshot),
        'state',to_jsonb(u),'remote',to_jsonb(r)) END AS evidence,
    (u.ready AND u.covered AND u.posted AND NOT u.shipped AND u.issue IS NULL AND o.details->>'method'='pickup' AND NOT ship_on_hold(o.details)) AS ready,
    CASE WHEN bank.status='pending' AND bank.amount=p.amount AND bank.merchant_number=p.merchant_number
      AND NOT EXISTS (SELECT FROM pay_attempts x LEFT JOIN pay_sandbox y ON y.attempt_id=x.id
        WHERE x.order_id=o.id AND (x.status='review' OR x.status IS DISTINCT FROM y.status
          OR x.amount IS DISTINCT FROM y.amount OR x.merchant_number IS DISTINCT FROM y.merchant_number))
      THEN p.amount END AS due
    FROM orders o LEFT JOIN ut_state u ON u.order_id=o.id AND u.revision=o.edit_revision
    LEFT JOIN pay_attempts p ON p.order_id=o.id AND p.status='pending' AND p.until_at>now() AND p.revision=o.edit_revision
      AND u.covered AND u.posted AND u.issue IS NULL AND o.details->>'payment'='online'
    LEFT JOIN pay_sandbox bank ON bank.attempt_id=p.id
    LEFT JOIN ord_approval a ON a.order_id=o.id AND o.edit_revision=a.revision
    LEFT JOIN ut_sandbox r ON r.order_id=o.id AND r.revision=o.edit_revision AND NOT EXISTS
      (SELECT FROM ut_demo_incident d WHERE d.order_id=o.id AND d.revision=r.revision AND d.active)
    WHERE o.status IN ('new','confirmed','shipped') AND o.user_id=$1 AND o.details->>'kind'=$2 AND o.details->>'version'='2'
      AND (u.shipped IS DISTINCT FROM true OR u.paid<o.total*100 OR
        (greatest(u.paid_at,u.shipped_at) AT TIME ZONE 'Europe/Moscow')::date>=(now() AT TIME ZONE 'Europe/Moscow')::date)
    ORDER BY o.created_at DESC`,[req.user.id,req.iam.kind]);
  const {snapshotMatches}=require('./ut');
  return rows.map(({evidence,...row})=>{
    if(evidence&&!snapshotMatches(evidence.order,evidence.state,evidence.remote))return {...row,ready:false,due:null};
    return row;
  });
}
function orderLine(rows,onlyAction){
  return rows.filter(r=>!onlyAction||r.ready||r.due).map(r=>html`<p class="iam-status">Заказ № ${r.id}
    ${r.due&&html` · К оплате ${rub(Number(r.due)/100)} <a href="/p/${r.id}">Оплатить</a>`}
    ${r.ready?' · Можно забирать':''}
    <a href="/app/orders/${r.id}">${r.ready?'Адрес и время':'Открыть заказ'}</a></p>`);
}
async function preference(db,{user,iam}){
  const p=await one(db,'SELECT * FROM home_preferences WHERE user_id=$1 AND kind=$2',[user.id,iam.kind]);
  return {blocks:p?.blocks||Object.keys(blocks),start:p?.start_page||'home'};
}
async function settings(db,{user,iam,body}){
  const start=iam.kind==='breeder'?body.start:'home';
  check(typeof start==='string'&&Object.hasOwn(starts,start));
  await db.query(`INSERT INTO home_preferences(user_id,kind,start_page,blocks) VALUES ($1,$2,$3,$4)
    ON CONFLICT(user_id,kind) DO UPDATE SET start_page=$3,blocks=$4`,
    [user.id,iam.kind,start,Object.keys(blocks).filter(k=>body[k]==='1')]);
}
async function loyalty(db,{user,iam}){
  return quote(db,{userId:user.id,kind:iam.kind});
}
async function families(db,id){
  // Номера заказов, суммы, контакты и идентификаторы семьи остаются внутри запроса.
  return list(db,`SELECT i.pet, CASE WHEN i.revoked_at IS NOT NULL THEN 'Отозвано'
    WHEN c.id IS NOT NULL OR p.breeder_id IS DISTINCT FROM i.breeder_id AND i.accepted_at IS NOT NULL THEN 'Проверяется'
    WHEN i.accepted_at IS NOT NULL THEN 'Принято' WHEN i.expires_at<=now() THEN 'Истекло' ELSE 'Отправлено' END AS state,
    coalesce(s.first_buy,false) AS first_buy,s.points
    FROM iam_invitations i LEFT JOIN iam_pets p ON p.invitation_id=i.id
    LEFT JOIN iam_attribution_cases c ON c.pet_id=p.id AND c.resolved_at IS NULL
    LEFT JOIN iam_attribution a ON a.pet_id=p.id AND a.owner_id=i.accepted_by AND a.breeder_id=i.breeder_id AND c.id IS NULL
    LEFT JOIN LATERAL (
      SELECT count(*)>0 AS first_buy,coalesce(sum((
        SELECT sum(l.amount) FROM level_lots l WHERE l.user_id=$1 AND l.kind='breeder'
        AND l.source LIKE ('referral:'||lc.order_id||':%'))),0) AS points
      FROM level_purchases b LEFT JOIN led_credits lc ON lc.ref=b.ref AND lc.inviter=$1
      WHERE b.user_id=a.owner_id AND b.kind='owner' AND b.cash>b.returned AND b.credited_at>=i.accepted_at
    ) s ON true WHERE i.breeder_id=$1 ORDER BY i.id DESC`,[id]);
}

// A change in notification settings can cancel one channel while the event
// revision stays valid for the other. Check the actual delivery state too.
const careAt=(date,lead)=>new Date(Date.parse(date+'T10:00:00+03:00')-lead*86400000);
async function careEvents(db,uid,pet,targets,event=null){
  const rows=await list(db,`SELECT e.id,e.title,to_char(e.day,'YYYY-MM-DD') AS day,e.lead_days,e.channels,e.done,e.revision,
    (SELECT jsonb_object_agg(m.channel,m.status) FROM msg_outbox m
      WHERE m.user_id=$1 AND m.kind='care' AND m.event_key='care:'||e.id||':'||e.revision
        AND m.attrs->>'pet'=e.pet_id::text AND m.attrs->>'event'=e.id::text
        AND m.channel=ANY(e.channels) AND m.destination=($4::jsonb->>m.channel)) AS delivery
    FROM home_events e WHERE e.pet_id=$2 AND ($3::integer IS NULL OR e.id=$3)
    ORDER BY e.done,e.day,e.id ${event?'FOR UPDATE':''}`,[uid,pet,event,JSON.stringify(targets)]);
  return rows.map(e=>{
    const at=careAt(e.day,e.lead_days);
    const past=at<=Date.now();
    const queued=e.channels.filter(c=>e.delivery?.[c]==='queued'&&!e.done);
    const pending=past?[]:queued;
    const sent=e.channels.filter(c=>e.delivery?.[c]==='sent');
    const stamp=hash('home:care:'+JSON.stringify([uid,pet,e.id,e.revision,e.channels,e.delivery,pending,targets]));
    return {...e,stamp,past,pending,queued,sent,noticeDay:at.toISOString().slice(0,10)};
  });
}
async function petList(db,id,requested){
  const pets=await list(db,`SELECT p.id,p.pet,p.breed,p.species,p.weight_grams,p.diet,p.food_id,p.age,
    p.photo IS NOT NULL AS pictured,to_char(p.born,'YYYY-MM-DD') AS born,i.feed,i.product_id,k.slug,
    CASE WHEN h.published->>'phone'=u.phone THEN h.published-'phone' ELSE h.published END AS published
    FROM iam_pets p LEFT JOIN iam_invitations i ON i.id=p.invitation_id AND i.breeder_id=p.breeder_id AND i.accepted_by=p.owner_id
      AND NOT EXISTS (SELECT FROM iam_attribution_cases c WHERE c.pet_id=p.id AND c.resolved_at IS NULL)
    LEFT JOIN kennel_sites k ON i.kennel_id=k.id AND k.user_id=p.breeder_id
    LEFT JOIN users u ON u.id=k.user_id AND u.home_closed_at IS NULL
    LEFT JOIN home_pages h ON h.kennel_id=k.id AND u.id IS NOT NULL AND EXISTS(
       SELECT FROM iam_memberships m WHERE m.user_id=u.id AND m.kind='breeder' AND m.status='approved')
    WHERE p.owner_id=$1 AND p.archived IS NULL ORDER BY p.id`,[id]);
  const current=requested?found(pets.find(p=>String(p.id)===requested)):pets[0];
  const msg=require('./msg');
  const targets=current?msg.destinations(await msg.channels(db,id),'care'):{};
  const events=current?await careEvents(db,id,current.id,targets):[];
  const products=await list(db,`SELECT id,name,pack FROM products WHERE active ORDER BY name,id`);
  return {pets,current,events,products,available:Object.keys(targets)};
}
async function editPet(db,{user,body:b},image){
  if(b.action==='accept'){
    check(typeof b.transfer==='string'&&/^[a-f0-9]{32}$/.test(b.transfer),'Проверьте код передачи.');
    const match=found(await one(db,`DELETE FROM home_transfers t USING iam_pets p,users u
      WHERE t.pet_id=p.id AND p.owner_id<>$1 AND u.id=p.owner_id AND u.home_closed_at IS NULL
      AND p.archived IS NOT NULL AND t.secret=$2 AND t.expires_at>now() RETURNING t.*`,
      [user.id,hash('transfer:'+b.transfer)]));
    await db.query(`INSERT INTO iam_pets(owner_id,pet,species,breed,born,food_id,diet,photo,home_extra)
      SELECT $1,pet,species,breed,born,CASE WHEN $2 THEN food_id END,CASE WHEN $2 THEN diet END,
      CASE WHEN $3 THEN photo END,true FROM iam_pets WHERE id=$4`,[user.id,match.share_food,match.share_photo,match.pet_id]);
    return;
  }
  const id=positiveInt(b.petId);
  if(b.petId) found(await one(db,'SELECT id FROM iam_pets WHERE owner_id=$1 AND id=$2 AND archived IS NULL FOR UPDATE',[user.id,id]));
  if(b.action==='pet'){
    const name=clean(b.pet),breed=clean(b.breed),diet=clean(b.diet);
    const weight=b.weight?Math.round(Number(clean(b.weight).replace(',','.'))*1000):null;
    check(text(name,100)&&['dog','cat'].includes(b.species)&&(!breed||text(breed,140))&&(!diet||text(diet,400)));
    check(!b.born||validDay(b.born)&&b.born<=moscowDay(),'Проверьте дату рождения.');
    check(weight==null||Number.isInteger(weight)&&weight>0&&weight<=1000000,'Проверьте вес питомца.');
    const food=positiveInt(b.food);
    if(b.food) check(await one(db,'SELECT id FROM products WHERE active AND id=$1',[food]));
    const a=[user.id,name,b.species,breed,b.born||null,weight,diet,food,image||null];
    if(id) await db.query(`UPDATE iam_pets SET pet=$2,species=$3,breed=$4,born=$5,weight_grams=$6,diet=$7,food_id=$8,
      photo=coalesce($9,photo),revision=revision+1 WHERE owner_id=$1 AND id=$10`,[...a,id]);
    else await db.query(`INSERT INTO iam_pets(owner_id,pet,species,breed,born,weight_grams,diet,food_id,photo,home_extra)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,true)`,a);
    return;
  }
  check(id);
  if(b.action==='archive'){
    await db.query("UPDATE msg_outbox SET status='cancelled' WHERE user_id=$1 AND kind='care' AND attrs->>'pet'=$2 AND status='queued'",[user.id,String(id)]);
    await db.query('UPDATE iam_pets SET archived=now(),revision=revision+1 WHERE id=$1',[id]);
    if(b.shareBasics==='1'){
      const token=randomBytes(16).toString('hex');
      await db.query('INSERT INTO home_transfers(secret,pet_id,share_food,share_photo) VALUES ($1,$2,$3,$4)',
        [hash('transfer:'+token),id,b.shareFood==='1',b.sharePhoto==='1']);
      await db.query("UPDATE home_events SET channels='{}',revision=revision+1 WHERE pet_id=$1",[id]);
      return token;
    }
    await db.query("UPDATE home_events SET channels='{}',revision=revision+1 WHERE pet_id=$1",[id]);
    return;
  }
  const event=positiveInt(b.id);
  if(b.id||b.stamp)check(event);
  // If the worker is delivering a reminder, read its result before checking
  // the form. A stale edit must not recreate an already sent notification.
  if(event)await db.query(`SELECT id FROM msg_outbox WHERE user_id=$1 AND kind='care'
    AND attrs->>'pet'=$2 AND attrs->>'event'=$3 AND status='queued' FOR UPDATE`,[user.id,String(id),String(event)]);
  const msg=require('./msg');
  const targets=msg.destinations(await msg.channels(db,user.id),'care');
  if(event){
    const previous=found((await careEvents(db,user.id,id,targets,event))[0]);
    check(b.stamp===previous.stamp,'Событие или настройки изменились. Обновите календарь и проверьте дату и каналы.',409);
    check(!previous.done||b.action==='remove','Событие уже выполнено.',409);
    await db.query(`UPDATE msg_outbox SET status='cancelled' WHERE user_id=$1 AND kind='care'
        AND attrs->>'pet'=$2 AND attrs->>'event'=$3 AND status='queued'`,[user.id,String(id),String(event)]);
  }
  if(['remove','done','mute'].includes(b.action)){
    check(event);
    if(b.action==='remove') await db.query('DELETE FROM home_events WHERE id=$1',[event]);
    else await db.query("UPDATE home_events SET done=$2,channels='{}',revision=revision+1 WHERE id=$1",[event,b.action==='done']);
    return;
  }
  const title=clean(b.title),lead=Number(b.lead||0);
  check(b.action==='event'&&text(title,180)&&validDay(b.date)&&Number.isInteger(lead)&&lead>=0&&lead<=365);
  const at=careAt(b.date,lead);
  const channels=['email','telegram'].filter(k=>b[k]==='1'&&at>Date.now());
  check(channels.every(c=>targets[c]),'Сначала подключите выбранные каналы и включите напоминания об уходе.');
  const values=[id,title,b.date,lead,channels];
  const saved=event?await one(db,`UPDATE home_events SET title=$2,day=$3,lead_days=$4,channels=$5,done=false,
    revision=revision+1 WHERE pet_id=$1 AND id=$6 RETURNING id,revision`,[...values,event]):
    await one(db,'INSERT INTO home_events(pet_id,title,day,lead_days,channels) VALUES ($1,$2,$3,$4,$5) RETURNING id,revision',values);
  for(const channel of channels) await msg.enqueue(db,{uid:user.id,channel,destination:targets[channel],kind:'care',
    key:'care:'+saved.id+':'+saved.revision,body:'Напоминание об уходе. Откройте календарь питомца в кабинете.',at,
    attrs:{pet:id,event:saved.id}});
}

async function kennels(db,id,requested){
  const options=await list(db,`SELECT k.id,k.title,k.slug,k.species,k.city,k.breeds,r.adults,r.babies,p.name AS food,p.pack,a.street
    FROM kennel_sites k LEFT JOIN rep_kennels r ON r.kennel_id=k.id LEFT JOIN products p ON r.food_id=p.id
    LEFT JOIN ship_kennels s ON s.kennel_id=k.id LEFT JOIN user_addresses a ON a.id=s.address_id AND a.user_id=k.user_id
    WHERE k.user_id=$1 ORDER BY k.id`,[id]);
  const k=requested?found(options.find(p=>String(p.id)===requested)):options[0];
  if(!k)return {options};
  const args=[id,k.id];
  const page=await one(db,'SELECT draft,published FROM home_pages WHERE kennel_id=$1',[k.id]);
  const animals=await list(db,'SELECT name FROM animals WHERE user_id=$1 AND kennel_id=$2',args);
  const litters=await list(db,`SELECT l.id,l.breed,l.birth_date,r.requested,r.verified_at
    FROM site_litters l LEFT JOIN kit_litters r ON r.litter_id=l.id
    WHERE l.user_id=$1 AND l.kennel_id=$2 ORDER BY l.birth_date DESC,l.id DESC`,args);
  const babies=await list(db,`SELECT o.id,o.name,o.status,h.visible FROM offspring o LEFT JOIN home_babies h ON h.baby_id=o.id
    WHERE o.user_id=$1 AND o.kennel_id=$2 ORDER BY o.id`,args);
  const calendar=await list(db,'SELECT title,date FROM events WHERE user_id=$1 AND kennel_id=$2 ORDER BY date',args);
  const inquiries=await list(db,`SELECT h.contact,h.message,h.created_at,o.name FROM home_inquiries h
    LEFT JOIN offspring o ON o.id=h.baby_id AND o.kennel_id=h.kennel_id AND o.user_id=$1
    WHERE h.kennel_id=$2 ORDER BY h.id DESC`,args);
  return {options,k,page,animals,litters,babies,calendar,inquiries};
}
async function editKennel(db,{user,body:b},image){
  if(b.action==='create'){
    const title=clean(b.title);
    const species=b.species??'dog';
    check(text(title,120)&&['cat','dog'].includes(species));
    const row=await one(db,'INSERT INTO kennel_sites(user_id,slug,title,species,published) VALUES ($1,$2,$3,$4,false) RETURNING id',
      [user.id,'club-'+randomBytes(8).toString('hex'),title,species]);
    return row.id;
  }
  const id=positiveInt(b.kennelId);
  const k=found(await one(db,'SELECT id,title FROM kennel_sites WHERE id=$1 AND user_id=$2 FOR UPDATE',[id,user.id]));
  if(b.action==='baby'){
    const baby=positiveInt(b.babyId);
    const row=found(await one(db,`SELECT o.status FROM offspring o JOIN site_litters l ON l.id=o.litter_id
      WHERE o.id=$1 AND o.kennel_id=$2 AND o.user_id=$3 AND l.user_id=$3 AND l.kennel_id=$2 FOR UPDATE`,[baby,id,user.id]));
    if(b.departed==='1')await db.query("UPDATE offspring SET status='sold',is_public=false WHERE id=$1",[baby]);
    await db.query(`INSERT INTO home_babies(baby_id,kennel_id,visible) VALUES($1,$2,$3)
      ON CONFLICT(baby_id) DO UPDATE SET visible=$3,kennel_id=$2`,[baby,id,b.publish==='1'&&b.departed!=='1'&&row.status==='available']);
    return;
  }
  if(b.action==='unpublish'){
    await db.query('UPDATE home_pages SET published=NULL,published_image=NULL WHERE kennel_id=$1',[id]);
    return;
  }
  const submit=b.action==='publish';
  check(b.action==='draft'||submit&&b.confirm==='1','Подтвердите публикацию выбранных полей.');
  const draft={description:clean(b.description),breeds:clean(b.breeds),phone:clean(b.phone),
    shareDescription:b.shareDescription==='1',shareBreeds:b.shareBreeds==='1',sharePhone:b.sharePhone==='1',sharePhoto:b.sharePhoto==='1'};
  check(draft.description.length<=1500&&draft.breeds.length<=250&&draft.phone.length<=40);
  const published=publicFields(k.title,draft,user.phone);
  check(!draft.sharePhone||published.phone,'Укажите публичный контакт, отличный от номера входа.');
  await db.query(`INSERT INTO home_pages(kennel_id,draft,image) VALUES ($1,$2,$3)
    ON CONFLICT(kennel_id) DO UPDATE SET draft=$2,image=coalesce($3,home_pages.image)`,[id,draft,image||null]);
  if(submit) await db.query('UPDATE home_pages SET published=$2,published_image=CASE WHEN $3 THEN image END WHERE kennel_id=$1',[id,published,draft.sharePhoto]);
}

function publicFields(title,draft,login){
  const fields={title};
  if(draft.shareDescription)fields.description=draft.description;
  if(draft.shareBreeds)fields.breeds=draft.breeds;
  const number=draft.sharePhone&&phoneSearch(draft.phone)&&normPhone(draft.phone);
  if(number&&number!==login)fields.phone=number;
  return fields;
}
async function preview(db,user,kennelId,photo=false){
  const row=found(await one(db,`SELECT k.title,p.kennel_id,p.draft,
      p.image IS NOT NULL AND p.draft->>'sharePhoto'='true' AS pictured
      ${photo?',p.image':''}
    FROM kennel_sites k JOIN home_pages p ON p.kennel_id=k.id WHERE k.id=$1 AND k.user_id=$2`,[kennelId,user.id]));
  if(photo)return found(row.pictured&&row.image);
  return {published:publicFields(row.title,row.draft,user.phone),pictured:row.pictured,
    babies:await publicBabies(db,row.kennel_id)};
}
async function publicBabies(db,kennelId){
  return list(db,`SELECT o.id,o.name FROM home_babies h JOIN offspring o ON o.id=h.baby_id
    JOIN kennel_sites k ON k.id=h.kennel_id JOIN site_litters l ON l.id=o.litter_id
    WHERE h.kennel_id=$1 AND o.kennel_id=k.id AND o.user_id=k.user_id AND l.kennel_id=k.id AND l.user_id=k.user_id
    AND o.status='available' AND h.visible ORDER BY o.id`,[kennelId]);
}
async function nursery(db,slug,write=false){
  const page=found(await one(db,`SELECT p.kennel_id,
    CASE WHEN p.published->>'phone'=u.phone THEN p.published-'phone' ELSE p.published END AS published,
    p.published_image IS NOT NULL AS pictured
    FROM kennel_sites k JOIN home_pages p ON p.kennel_id=k.id JOIN users u ON u.id=k.user_id
    JOIN iam_memberships m ON m.user_id=u.id AND m.kind='breeder' AND m.status='approved'
    WHERE k.slug=$1 AND u.home_closed_at IS NULL AND p.published IS NOT NULL ${write?'FOR UPDATE OF k,p':''}`,[slug]));
  return {...page,babies:await publicBabies(db,page.kennel_id)};
}
module.exports={one,list,check,found,clean,text,positiveInt,home,pets,publicProfile,familyView,reviews,hide,exit,
  start,activeOrders,orderLine,preference,settings,loyalty,families,petList,editPet,kennels,editKennel,preview,nursery,blocks,starts};
