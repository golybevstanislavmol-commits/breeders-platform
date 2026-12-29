'use strict';
const {one,list,check,found,positiveInt,clean,text,exit}=require('./home');
const {html,date}=require('../../html');
const {normPhone,phoneSearch}=require('../../input');
const {phoneBlocked}=require('./identity');
const usable=`r.action='copy' AND r.status='verified' AND r.verified_at>now()-interval '24 hours'
    AND NOT EXISTS(SELECT FROM home_requests x WHERE x.user_id=r.user_id AND x.action='close' AND x.verified_at>=r.verified_at)`;

async function form(db,req,active,q){
  const rows=await list(db,`SELECT r.*,(${usable}) AS usable FROM home_requests r WHERE r.user_id=$1 ORDER BY r.id DESC`,[req.user.id]);
  const returns=await list(db,`SELECT o.id,c.id claim,c.status FROM orders o JOIN ret_claims c ON c.order_id=o.id
    WHERE o.user_id=$1 AND o.details->>'kind'=$2 AND c.status IN ('pending','approved')
    ORDER BY o.id DESC,c.id DESC`,[req.user.id,req.iam.kind]);
  const other=await one(db,`SELECT kind FROM iam_memberships
    WHERE user_id=$1 AND kind<>$2 AND status='approved' LIMIT 1`,[req.user.id,req.iam.kind]);
  const kinds={copy:'Копия данных',close:'Выход из клуба',correct:'Исправление данных'};
  const states={pending:'Ожидает проверки личности',verified:'Проверено',restored:'Доступ восстановлен',cancelled:'Закрыто при выходе из клуба'};
  return html`<link rel="stylesheet" href="/v2HomeClub.css"><div class="home-club"><h1>Мои данные</h1><section class="panel">
    <p>${req.user.name} · ${req.user.phone}</p>
    <a href="/app/checkout/addresses">Адреса и получатели</a> · <a href="/app/change-phone">Сменить телефон</a>
    <p><a href="/app/orders/notifications">Почта и уведомления</a></p>
    <p>Для копии, исправлений или выхода сотрудник подтвердит вашу личность. Скачать копию можно в течение 24 часов после проверки.</p>
    <form method="post" class="form">
      <button name="action" value="copy" class="btn">Запросить копию</button>
      <label>Что нужно исправить<textarea name="note" maxlength="500"></textarea></label>
      <button name="action" value="correct" class="btn">Сообщить об ошибке</button>
    </form></section>
    ${rows.map(r=>html`<p>№ ${r.id} · ${kinds[r.action]} · ${date(r.created_at)} · ${states[r.status]}
      ${r.note&&html`<br>${r.note}`}
      ${r.action==='copy'&&r.status==='verified'&&(r.usable?html`<a href="/app/home/privacy/${r.id}">Скачать копию</a>`:'Копия больше недоступна.')}</p>`)}
    <section class="panel"><h2>Выйти из клуба</h2>
    ${other&&html`<p role="status">Ниже показан только текущий профиль. Выход закроет оба профиля.
      Перед подтверждением <a href="/app/profile">переключитесь на «${other.kind==='owner'?'Для себя':'Для питомника'}»</a>
      и проверьте его заказы, возвраты и баллы.</p>`}
    <p>Баланс · ${q.balance} баллов. Открытых заказов · ${active.length}</p>
    ${active.map(o=>html`<p><a href="/app/orders/${o.id}">Заказ № ${o.id}</a></p>`)}
    <p>Возвратов в работе · ${returns.length}</p>
    ${returns.map(o=>html`<p><a href="/app/orders/${o.id}">Возврат по заказу № ${o.id}</a> · заявка № ${o.claim} · ${o.status==='pending'?'на рассмотрении':'одобрена'}</p>`)}
    <a href="/app/orders">Заказы и возвраты</a> · <a href="/help">Связаться с отделом</a>
    <p>После проверки мы закроем доступ и снимем публикации. Заказы и возвраты останутся у менеджера.
      Выход касается всех ваших профилей. Чтобы вернуться, обратитесь в отдел и подтвердите телефон. Уведомления останутся выключенными.</p>
    <form class="form" method="post"><label class="check"><input type="checkbox" name="confirm" value="1" required> Подтверждаю выход</label>
      <button class="btn" name="action" value="close">Подать заявку на выход</button></form></section></div>`;
}
async function request(db,{user,body:b}){
  const note=clean(b.note);
  check(b.action==='close'&&b.confirm==='1'||b.action==='copy'||b.action==='correct'&&text(note,500));
  const pending=await one(db,"SELECT id FROM home_requests WHERE user_id=$1 AND action=$2 AND status='pending'",[user.id,b.action]);
  check(!pending,'Обращение № '+pending?.id+' уже на проверке.',409);
  await db.query('INSERT INTO home_requests(user_id,action,note) VALUES ($1,$2,$3)',[user.id,b.action,b.action==='correct'?note:null]);
}
async function verify(db,actor,b){
  check(b.verified==='1','Подтвердите личность по проверенному каналу.');
  const r=found(await one(db,'SELECT * FROM home_requests WHERE id=$1 FOR UPDATE',[positiveInt(b.id)]));
  const uid=r.user_id;
  const user=found(await one(db,'SELECT id,phone,home_closed_at FROM users WHERE id=$1 FOR UPDATE',[uid]));
  if(b.action==='restore'){
    check(r.action==='close'&&r.status==='verified'&&user.home_closed_at,'Участие уже восстановлено.',409);
    const phone=clean(b.restorePhone);
    check(phoneSearch(phone)&&normPhone(phone)===user.phone&&
      await one(db,'SELECT FROM verified_phones WHERE uid=$1 AND phone=$2 FOR SHARE',[uid,user.phone])&&
      !await phoneBlocked(db,user.phone),'Сверьте текущий телефон участника и подтверждение номера.',409);
    await db.query('UPDATE users SET home_closed_at=NULL, access_epoch=access_epoch+1 WHERE id=$1',[uid]);
    await db.query("UPDATE home_requests SET status='restored',restored_at=now() WHERE id=$1",[r.id]);
  }else{
    check(r.status==='pending'&&!user.home_closed_at,'Заявка уже обработана.',409);
    if(exit({}, {closeRequested:r.action==='close',verified:true}).close){
      await require('./noticeCenter').change(db,uid,'stopContact');
      await db.query(`UPDATE users SET home_closed_at=now(),access_epoch=access_epoch+1,tg_auto=false,tg_chat_id=NULL,
        tg_user_id=NULL,tg_login_epoch=NULL,tg_link_code=NULL,tg_link_until=NULL WHERE id=$1`,[uid]);
      await db.query(`INSERT INTO msg_contacts(user_id,telegram,orders_email,telegram_disconnected)
        VALUES($1,false,false,true) ON CONFLICT(user_id) DO UPDATE SET telegram=false,orders_email=false,
        sandbox_tg=false,telegram_disconnected=true,challenge=NULL,expires_at=NULL,care_tg=false,care_email=false,
        repeat_tg=false,repeat_email=false,marketing_tg=false,marketing_email=false`,[uid]);
      await db.query("UPDATE home_requests SET status='cancelled' WHERE user_id=$1 AND status='pending' AND id<>$2",[uid,r.id]);
      await db.query('DELETE FROM home_transfers t USING iam_pets p WHERE p.owner_id=$1 AND t.pet_id=p.id',[uid]);
      await db.query("UPDATE msg_outbox SET status='cancelled' WHERE user_id=$1 AND status='queued'",[uid]);
      await db.query("UPDATE home_events e SET channels='{}',revision=e.revision+1 FROM iam_pets p WHERE p.owner_id=$1 AND e.pet_id=p.id",[uid]);
      await db.query('UPDATE kennel_sites SET published=false WHERE user_id=$1',[uid]);
      await db.query(`UPDATE home_pages p SET published=NULL,published_image=NULL FROM kennel_sites k
        WHERE k.user_id=$1 AND p.kennel_id=k.id`,[uid]);
      await db.query("UPDATE home_reviews SET status='hidden',revision=revision+1 WHERE user_id=$1",[uid]);
      await db.query('UPDATE iam_invitations SET revoked_at=now() WHERE breeder_id=$1 AND accepted_at IS NULL AND revoked_at IS NULL',[uid]);
    }
    await db.query("UPDATE home_requests SET status='verified',actor=$2,verified_at=now() WHERE id=$1",[r.id,actor.id]);
  }
  await db.query('INSERT INTO home_history(user_id,actor,action,entity) VALUES($1,$2,$3,$4)',[uid,actor.id,b.action,r.id]);
}
async function download(db,id,user){
  const uid=user.id;
  found(await one(db,`SELECT r.id FROM home_requests r JOIN users u ON u.id=r.user_id
    WHERE r.user_id=$1 AND r.id=$2 AND u.access_epoch=$3 AND u.home_closed_at IS NULL AND ${usable}
    FOR SHARE OF u`,[uid,id,user.access_epoch]));
  return {
    profile:await one(db,'SELECT name,city,phone,email FROM users WHERE id=$1',[uid]),
    addresses:await list(db,'SELECT city,street,flat,entrance,floor FROM user_addresses WHERE user_id=$1',[uid]),
    pets:await list(db,'SELECT pet,breed,born,weight_grams,diet FROM iam_pets WHERE owner_id=$1',[uid]),
    calendar:await list(db,'SELECT p.pet,e.title,e.day,e.done FROM iam_pets p JOIN home_events e ON p.id=e.pet_id WHERE p.owner_id=$1',[uid]),
    orders:await list(db,'SELECT id,status,created_at,total FROM orders WHERE user_id=$1',[uid]),
    reviews:await list(db,'SELECT rating,body,status FROM home_reviews WHERE user_id=$1',[uid]),
    points:await list(db,'SELECT kind,amount,issued_at FROM level_lots WHERE user_id=$1',[uid])
  };
}
module.exports={form,request,verify,download};
