'use strict';
const {pool}=require('../db');
const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page}=require('../http/pages');
const {html,rub}=require('../html');
const {hash}=require('../phones');
const {normPhone}=require('../input');
const {one,event}=require('../services/v2/ut');
const sandbox=require('../services/v2/sandbox');
const pay=require('../services/v2/pay');
const {verify}=require('../payments/orderContents');
const idOf=n=>typeof n==='string'&&/^[1-9]\d{0,9}$/.test(n)&&+n<=2147483647?+n:null;
const code=n=>String(n).padStart(22,'0');
const check=(id,opts)=>inTx(db=>pay.sync(db,id,{register:false,...opts}));
async function contents(n,digits,ip){
 if(!/^\d{4}$/.test(digits)||typeof digits!=='string')return {status:400};
 return inTx(async db=>{
  const o=await one(db,"SELECT * FROM orders WHERE id=$1 AND details->>'payment'='online' AND details ? 'kind' FOR SHARE",[idOf(n)]);
  if(!o)return {status:404};
  const status=await verify(db,o.id,hash('payment:'+ip),normPhone(o.details.buyer_phone||''),digits);
  if(status!==200)return {status};
  const items=o.items.map(x=>({name:x.name,sku:x.sku,qty:x.qty,total:x.cash+(x.redeemed||0),gifts:x.gift||0}));
  const delivery=o.details.feeCents,points=o.points_used*100,total=Math.round(o.total*100);
  if(items.reduce((n,x)=>n+x.total,0)+delivery-points!==total)return {status:409};
  return {status,items,total,points,delivery};
 });
}
async function confirm(key,ticket){
 const id=Number(key);
 const r=await check(id);
 if(r?.state==='paid')return {paid:true};
 if(!r?.canPay||r.ticket!==ticket)return {};
 return {redirect:'/p/'+id+'/sandbox/'+ticket};
}
function installPublic(app){
 const router=require('express').Router();
 require('../payments/orderLinkView').publicRoutes(router,{
   preview:n=>check(idOf(n)),resolveNumber:code,summary:key=>check(Number(key)),confirm,contents,
   async returnNumber(bankId){
    const row=await one(pool,`SELECT a.order_id FROM pay_attempts a JOIN pay_sandbox s ON a.id=s.attempt_id WHERE bank_id=$1`,[bankId]);
    return row&&String(row.order_id);
   }
 });
 // Keep legacy URLs and codes on their original handler. The new router has no bank client.
 app.use(wrap(async(req,res,next)=>{
   if(req.kennelSub)return next();
   const match=req.path.match(/^\/p\/([1-9]\d{0,9})(?:\/items)?\/?$/);
   const n=idOf(match?.[1] || (/^\/pay\/(confirm|open)$/.test(req.path)&&req.body?.number));
   if(!n)return next();
   const row=await one(pool,"SELECT id FROM orders WHERE id=$1 AND details ? 'kind' AND details->>'payment'='online'",[n]);
   if(!row)return next();
   router(req,res,next);
 }));
 app.post('/p/:id/extend',wrap(async(req,res)=>{
   const id=idOf(req.params.id);
   if(!id||req.kennelSub)return res.sendStatus(404);
   const result=await check(id,{extend:true,register:true});
   if(!result)return res.sendStatus(404);
   res.redirect(303,'/p/'+id);
 }));
 app.get('/p/:id/sandbox/:ticket',wrap(async(req,res)=>{
   const id=idOf(req.params.id);
   if(!id||req.kennelSub)return res.sendStatus(404);
   const r=await check(id);
   if(!r?.canPay||r.ticket!==req.params.ticket)return res.redirect(303,'/p/'+id);
   res.set('Referrer-Policy','no-referrer');
   page(req,res,'Проверка оплаты',html`<section class="panel"><h1>Тестовый банк</h1>
    <p>Заказ № ${id} · ${rub(r.due/100)}</p><p>Деньги не списываются. Тестовое поступление отмечает администратор стенда.</p>
    <a href="/p/${id}">Вернуться к заказу</a></section>`);
 }));
}

const labels={accept:'Сверить с 1С',partial:'Часть собрана',ready:'Готов к выдаче',shipped:'Отгружен',bank:'Платёж в банке',settle:'Отразить в 1С',refresh:'Проверить'};
const root='/admin/exchange';
const only=(req,res,next)=>req.user?.is_admin?next():res.sendStatus(403);
module.exports=function(app){
 installPublic(app);
 app.get(root,only,wrap(async(req,res)=>{
   const {rows}=await pool.query(`SELECT o.id,o.total,o.status,o.edit_revision,q.state,u.number,u.issue,u.ready,u.covered,u.shipped,u.paid,
    (SELECT status FROM pay_attempts WHERE order_id=o.id ORDER BY id DESC LIMIT 1) payment
    FROM orders o LEFT JOIN ut_queue q ON q.order_id=o.id LEFT JOIN ut_state u ON u.order_id=o.id
    WHERE o.details ? 'kind' ORDER BY o.id DESC LIMIT 100`);
   const toggles=(await pool.query('SELECT * FROM v2_controls ORDER BY name')).rows;
   const delivery=await sandbox.deliverySetting(pool);
   const names={ut_dispatch:'Передача в 1С',payment_registration:'Новые ссылки',notifications:'Уведомления'};
   page(req,res,'Тестовый обмен',html`<h1>Тестовый обмен</h1>
    <section class="panel"><p>Все действия выполняются внутри тестовой базы. Деньги не списываются, сообщения клиентам не отправляются.</p>
    ${toggles.map(t=>html`<form action="${root}" method="post">
      <input type="hidden" name="feature" value="${t.name}"><input type="hidden" name="previous" value="${Number(t.enabled)}">
      ${names[t.name]} · ${t.enabled?'работает':'пауза'} <button class="link" name="action" value="switch">${t.enabled?'Приостановить':'Возобновить'}</button></form>`)}
    </section>
    <section class="panel">
      <h2>Платная доставка · ${delivery.enabled?'включена':'выключена'}</h2>
      <p>Тестовая услуга добавляет стоимость доставки отдельной строкой в заказ и счёт имитатора 1С.
      ${delivery.enabled?'При отключении принятые счета останутся доступны для сверки.':
        'Платные доставки ждут в очереди. После включения их обработает ближайшая сверка, если передача работает.'}</p>
      <form method="post" action="${root}">
        <input type="hidden" name="configRev" value="${delivery.revision}">
        <input type="hidden" name="enable" value="${delivery.enabled?'0':'1'}">
        <button class="btn small" name="action" value="demoDelivery">${delivery.enabled?'Отключить':'Включить'} тестовую услугу</button>
      </form>
    </section>
    ${!rows.length&&html`<p>Пока нет тестовых заказов.</p>`}
    ${rows.map(r=>html`<section class="panel"><h2><a href="/manager/v2-orders/${r.id}">Заказ № ${r.id}</a> · ${rub(r.total)}</h2>
      <p>${r.number||'Ждём подтверждение'} · ${r.state||'Без отправки'} · ${r.shipped?'Отгружен':r.ready?'Готов к выдаче':'Сборка'} · ${r.payment||'Без платежа'} · в 1С ${rub(Number(r.paid)/100)}</p>
      ${r.issue&&html`<p role="alert">${r.issue==='terms'?'Проверьте склад, итог заказа и привязку услуги доставки.':'Требуется сверка · '+r.issue}</p>`}
      <form class="iam-actions" method="post"><input type="hidden" name="id" value="${r.id}">
       <input type="hidden" name="revision" value="${r.edit_revision}">
       ${Object.entries(labels).map(([k,title])=>html`<button class="btn small" name="action" value="${k}">${title}</button>`)}</form></section>`)}`);
 }));
 app.post(root,only,wrap(async(req,res)=>{
   const b=req.body;
   const result=await inTx(async db=>{
    const user=await one(db,'SELECT id FROM users WHERE id=$1 AND is_admin AND access_epoch=$2 AND NOT desk_guest FOR SHARE',[req.user.id,req.user.access_epoch]);
    if(!user)return {status:403};
    if(b.action==='demoDelivery')return sandbox.changeDelivery(db,user.id,b);
    if(b.action==='switch'){
      if(!['ut_dispatch','payment_registration','notifications'].includes(b.feature)||!['0','1'].includes(b.previous))return {status:422};
      const {rowCount}=await db.query('UPDATE v2_controls SET enabled=NOT enabled WHERE name=$1 AND enabled=$2',[b.feature,b.previous==='1']);
      return {ok:!!rowCount};
    }
    const id=idOf(b.id);
    if(!id||!Object.hasOwn(labels,b.action))return {status:422};
    const r=await sandbox.advance(db,id,b.action,idOf(b.revision));
    if(r.ok) await event(db,id,'simulation',require('node:crypto').randomUUID(),{actor:user.id,action:b.action});
    return r;
   });
   if(!result.ok){
     const reasons={
       redelivery_due:'Повторный выезд ждёт доплаты. Сборка и оплата доступны.',
       redelivery_review:'Проверьте оплату перед повторным выездом.',
       terms:'Проверьте склад, итог заказа и привязку услуги доставки.'
     };
     const message=b.action==='demoDelivery'?'Обновите страницу и проверьте настройку доставки.':
       reasons[result.issue]||'Состояние не позволяет выполнить действие. Проверьте подтверждение, документы и сумму.';
     return res.status(result.status||409).send(message);
   }
   res.redirect(303,root);
 }));
};
