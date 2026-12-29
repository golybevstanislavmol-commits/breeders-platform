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
const check=(id,opts)=>inTx(db=>pay.sync(db,id,{register:false,requireSnapshot:true,...opts}));
async function contents(n,digits,ip){
 if(!/^\d{4}$/.test(digits)||typeof digits!=='string')return {status:400};
 return inTx(async db=>{
  const o=await one(db,"SELECT * FROM orders WHERE id=$1 AND details->>'version'='2' AND details->>'payment'='online' AND details ? 'kind' FOR SHARE",[idOf(n)]);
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
   const row=await one(pool,"SELECT id FROM orders WHERE id=$1 AND details->>'version'='2' AND details ? 'kind' AND details->>'payment'='online'",[n]);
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

const bank=require('../services/v2/bankScenario');
const view=require('../v2ExchangeViews');
const labels={accept:'Сверить с 1С',partial:'Часть собрана',ready:'Готов к выдаче',shipped:'Отгружен',settle:'Отразить в 1С',transfer:'Поступление по QR',refresh:'Проверить'};
const root='/admin/exchange';
const only=(req,res,next)=>req.user?.is_admin?next():res.sendStatus(403);
module.exports=function(app){
 installPublic(app);
 app.get(root,only,wrap(async(req,res)=>{
   const {rows}=await pool.query(`SELECT o.id,o.total,o.status,o.edit_revision,q.state,u.number,u.issue,u.ready,u.covered,u.shipped,u.paid,u.movements,u.revision ut_revision,d.generation,d.active,
    EXISTS(SELECT FROM ret_units t WHERE t.order_id=o.id AND NOT t.voided AND t.kept IS NULL) AS returns,
    o.details->>'payment' AS payment,u.sequence AS payment_seq,
    EXISTS(SELECT FROM v2_events e WHERE e.order_id=o.id AND e.kind='assembly_seen') AS assembly_started,
    o.status='confirmed' AND q.state='accepted' AND u.posted AND u.revision=o.edit_revision
      AND u.issue IS NULL AND u.bill IS NOT NULL AND u.paid=0 AND u.bill_total>1
      AND NOT u.covered AND NOT u.ready AND NOT u.shipped
      AND o.delivery_status IS NULL AND o.warehouse_status IS NULL
      AND NOT EXISTS(SELECT FROM pay_attempts p WHERE p.order_id=o.id)
      AND NOT EXISTS(SELECT FROM ut_payment_keys k WHERE k.order_id=o.id)
      AND NOT EXISTS(SELECT FROM v2_events e WHERE e.order_id=o.id AND e.kind IN ('assembly_seen','shipment_seen','ready','shipped','refund'))
      AND EXISTS(SELECT FROM ut_sandbox s WHERE s.order_id=o.id AND s.revision=o.edit_revision
        AND s.packages='[]' AND s.payments='[]' AND NOT s.payments_dirty) AS can_demo_payment,
    o.status='confirmed' AND o.details->>'method'='delivery' AND coalesce(o.details->>'zoneId','')<>''
      AND coalesce(o.details->>'warehouse','')<>'' AND coalesce(o.details->>'address','')<>''
      AND o.delivery_status IS NULL AND o.warehouse_status IS NULL
      AND q.state='queued' AND NOT q.dispatched AND q.revision=o.edit_revision AND q.delivery_options IS NULL
      AND q.delivery_choice IS NULL AND (u.order_id IS NULL OR u.issue='terms' AND NOT u.posted)
      AND NOT EXISTS(SELECT FROM ut_sandbox s WHERE s.order_id=o.id)
      AND NOT EXISTS(SELECT FROM pay_attempts p WHERE p.order_id=o.id) AS can_demo_points,
    coalesce(o.details->>'feeCents','0')<>'0' AS needs_delivery,
    q.delivery_options->>'demo'='true' AND q.delivery_choice IS NULL AS demo_points,
    o.status='confirmed' AND (SELECT e.kind='shipment_warning' FROM v2_events e
       WHERE e.order_id=o.id AND e.info->>'revision'=o.edit_revision::text
         AND e.kind IN ('shipment_uncertain','shipment_warning','shipment_verified')
       ORDER BY e.id DESC LIMIT 1) IS TRUE AS shipment_warning
    FROM orders o LEFT JOIN ut_queue q ON q.order_id=o.id LEFT JOIN ut_state u ON u.order_id=o.id LEFT JOIN ut_demo_incident d ON d.order_id=o.id
    WHERE o.details->>'version'='2' AND o.details ? 'kind' ORDER BY shipment_warning DESC,o.id DESC LIMIT 100`);
   const attempts=await bank.list(pool,rows.map(r=>r.id));
   const toggles=(await pool.query('SELECT * FROM v2_controls ORDER BY name')).rows;
   const delivery=await sandbox.deliverySetting(pool);
   const pointsDemo=require('../config').iamEnabled();
   const paymentsDemo=pointsDemo&&toggles.some(t=>t.name==='ut_dispatch'&&t.enabled);
   for(const row of rows){
     row.can_demo_points=pointsDemo&&row.can_demo_points&&(!row.needs_delivery||delivery.enabled);
     row.can_demo_payment=paymentsDemo&&row.can_demo_payment;
   }
   const history=(await pool.query(`SELECT c.name,c.revision,c.enabled,c.changed_at,u.name actor
     FROM v2_control_changes c JOIN users u ON c.actor=u.id ORDER BY c.changed_at DESC,c.revision DESC LIMIT 20`)).rows;
   const names={ut_dispatch:'Передача в 1С',payment_registration:'Новые ссылки',notifications:'Уведомления'};
   page(req,res,'Тестовый обмен',html`<link rel="stylesheet" href="/v2Exchange.css">
    <div class="ex-wrap"><h1>Тестовый обмен</h1>
    <a href="/admin/cut">Контроль перехода</a>
    <section class="panel"><p>Все действия выполняются внутри тестовой базы. Деньги не списываются, сообщения клиентам не отправляются.</p>
    ${toggles.map(t=>html`<form action="${root}" method="post">
      <input type="hidden" name="controlRev" value="${t.revision}">
      <input type="hidden" name="feature" value="${t.name}"><input type="hidden" name="previous" value="${Number(t.enabled)}">
      ${names[t.name]} · ${t.enabled?'работает':'пауза'} <button class="link" name="action" value="switch">${t.enabled?'Приостановить':'Возобновить'}</button></form>`)}
    ${history.length>0&&html`<details><summary>История переключений</summary>
      ${history.map(c=>html`<p><b>${names[c.name]} · ${c.enabled?'возобновлено':'пауза'}</b><br>
        ${c.actor} · ${c.changed_at.toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})} МСК</p>`)}
    </details>`}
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
    ${pointsDemo&&html`<section class="panel"><h2>Проверка точки доставки</h2>
      <p>Приостановите передачу в 1С перед подтверждением нового заказа с доставкой по маршруту.
      Для платной доставки включите тестовую услугу. Подтвердите заказ и нажмите «Две тестовые точки по этому адресу» в строке заказа ниже.</p>
      <p>Возобновите передачу в 1С. Исполнитель заказа сможет выбрать точку в карточке заказа до создания документа в имитаторе.</p>
    </section>`}
    ${!rows.length&&html`<p>Пока нет тестовых заказов.</p>`}
    ${rows.map(r=>view.order(r,attempts.get(r.id)||[],labels))}</div>`);
 }));
 app.post(root,only,wrap(async(req,res)=>{
   const b=req.body;
   const result=await inTx(async db=>{
    const user=await one(db,'SELECT id FROM users WHERE id=$1 AND is_admin AND access_epoch=$2 AND NOT desk_guest FOR SHARE',[req.user.id,req.user.access_epoch]);
    if(!user)return {status:403};
    if(b.action==='demoDelivery')return sandbox.changeDelivery(db,user.id,b);
    if(b.action==='switch'){
      if(!['ut_dispatch','payment_registration','notifications'].includes(b.feature)||!['0','1'].includes(b.previous))return {status:422};
      if(typeof b.controlRev!=='string'||!/^(0|[1-9]\d{0,8})$/.test(b.controlRev))return {status:422};
      const {rowCount}=await db.query(`WITH changed AS (
         UPDATE v2_controls SET enabled=NOT enabled,revision=revision+1
          WHERE name=$1 AND enabled=$2 AND revision=$3 RETURNING name,revision,enabled)
         INSERT INTO v2_control_changes(name,revision,enabled,actor)
         SELECT name,revision,enabled,$4 FROM changed`,[b.feature,b.previous==='1',Number(b.controlRev),user.id]);
      return {ok:!!rowCount};
    }
    const id=idOf(b.id);
    if(b.action==='partialPayment'){
      const revision=idOf(b.revision),paymentSeq=idOf(b.paymentSeq);
      if(!id||!revision||!paymentSeq||Object.keys(b).some(k=>!['action','id','revision','paymentSeq','amount'].includes(k)))return {status:422};
      return require('../services/v2/utDemo').partialPayment(db,{id,revision,paymentSeq,amount:b.amount,actor:user.id});
    }
    if(b.action==='demoPoints'){
      const revision=idOf(b.revision);
      if(!id||!revision||Object.keys(b).some(k=>!['action','id','revision'].includes(k)))return {status:422};
      return require('../services/v2/opsPoint').simulate(db,{id,revision,actor:user.id});
    }
    if(id&&['simulatePrice','clearIncident'].includes(b.action)){
      return require('../services/v2/utDemo').change(db,{id,revision:idOf(b.revision),incidentRev:b.incidentRev,
        action:b.action,actor:user.id});
    }
    if(id&&typeof b.action==='string'&&Object.hasOwn(bank.actions,b.action)){
      return bank.apply(db,{id,revision:idOf(b.revision),attempt:idOf(b.attempt),scenarioRev:idOf(b.scenarioRev),
        action:b.action,actor:user.id});
    }
    if(!id||typeof b.action!=='string'||!Object.hasOwn(labels,b.action))return {status:422};
    const r=await sandbox.advance(db,id,b.action,idOf(b.revision));
    if(r.ok) await event(db,id,'simulation',require('node:crypto').randomUUID(),{actor:user.id,action:b.action});
    return r;
   });
   if(!result.ok){
     const reasons={
       attempt_changed:'Платёж изменился. Обновите страницу и проверьте номер и сумму.',
       cancelled:'Заказ отменён. Для поступившего платежа выберите «Позднее зачисление».',
       shipment_unknown:'Не удалось проверить отгрузку. Повторите сверку позже.',
       warehouse_changed:'Склад уже перешёл к следующему этапу. Обновите страницу.',
       partial_unavailable:'Проверьте текущую версию заказа. Частичная оплата доступна один раз до сборки и первой банковской операции.',
       partial_amount:'Введите положительную сумму меньше суммы счёта, не более двух знаков после запятой.',
       points_unavailable:'Нужна подтверждённая доставка по маршруту до первой отправки. Проверьте настройки, версию и документы.',
       delivery_point:'Сначала исполнитель должен выбрать точку в карточке заказа.',
       point_closed:'Выдача приостановлена. Согласуйте новую дату после открытия пункта.',
       redelivery_due:'Повторный выезд ждёт доплаты. Сборка и оплата доступны.',
       redelivery_review:'Проверьте оплату перед повторным выездом.',
       terms:'Проверьте склад, итог заказа и привязку услуги доставки.'
     };
     const message=b.action==='switch'?'Обновите страницу и проверьте последнее переключение.':
       b.action==='demoDelivery'?'Обновите страницу и проверьте настройку доставки.':
       reasons[result.issue]||'Состояние не позволяет выполнить действие. Проверьте подтверждение, документы и сумму.';
     return res.status(result.status||409).send(message);
   }
   res.redirect(303,root);
 }));
};
