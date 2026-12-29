const warehouseLabel = require("../warehouseLabel");
const {paymentLabel}=require('../paymentMethods');
const displayLabels = labels => labels?.map((v,i)=>i===2?warehouseLabel(v):v).join(" · ");
const {html,rub,dateTime}=require('../html');
const {previous,automatic,tick,plan,confirm,cancel,locked,enqueue}=require('./queue');
const {Stop,check,checkWarehouse}=require('./exchange');
const warehouse=require('./warehouse');
const intake=require('./intake');
const base='/admin/onec/orders';
const states={queued:'В очереди',working:'Идёт обмен',synced:'Сверено',done:'Завершено',error:'Требуется проверка'};
const enabled=()=>!require('../config').isPreview(process.env)&&process.env.ONEC_ORDER_EXCHANGE==='1';
const phases={new:'Карточки ещё не созданы',partner_pending:'Проверьте результат создания партнёра в 1С',partner:'Партнёр создан',party_pending:'Проверьте результат создания контрагента в 1С',verify:'Контрагент создан, нужна сверка связи',ready:'Связь партнёра и контрагента подтверждена'};
function panel(o,row,suggestion,client){
 const j=row?.job,m=j?.map||suggestion||{};
 const blocked=warehouse.reason(j?.warehouse)||require('./shipmentBill').writeBlock(j?.shipment);
 const path=base+'/'+o.id;
 const balances=j?.balances&&j.doc?require('./orderSupply').summary(j.prior||j.doc,j.balances,j.priorNames||j.names):[];
 return html`<section class="panel"><h2>Заказ №${o.id} · ${rub(o.total-o.points_used)}</h2>
 <p>${require('../pickup').describe(o.details)||o.address} · ${paymentLabel(o.details)}</p>
 ${o.details?.orderWarehouse&&html`<p>Склад заказа · ${warehouseLabel(o.details.orderWarehouse)}</p>`}
 ${o.details?.division&&html`<p>Подразделение · ${o.details.division.name}</p>`}
 ${client?html`<p>Клиент 1С · ${phases[client.phase]}</p>
 ${client.partner?html`<details><summary>Ссылки на созданные карточки</summary><p>Партнёр · ${client.partner}</p>
 <p>Контрагент · ${client.party||'Нет подтверждённого идентификатора'}</p></details>`:''}`:''}
 ${!row&&o.onec_review&&html`<p class="minus">Нужна ручная проверка. ${o.onec_review}</p>`}
 ${!row&&!o.onec_auto&&html`<p>Этот заказ не включён в автоматическую отправку.</p>`}
 <a href="/admin/onec/simulator?id=${o.id}">Сверить клиента и товары</a>
 ${row?html`<p><b>${states[row.state]}</b> · ${dateTime(row.updated_at)}</p>
 <p>${displayLabels(j.labels)}</p><p>1С · ${j.number||j.doc?.НомерПоДаннымКлиента} · ${j.remote||'Ожидаем ответ'} ${j.posted?' · проведён':''}</p>
 ${j.invoice?.number&&html`<p>Счёт 1С № ${j.invoice.number} · ${j.invoice.annulled?'аннулирован':'проведён'}</p>`}
 ${balances.map(b=>html`<p>${b.name} · резерв ${b.reserved} · к обеспечению ${b.need||0} · к отгрузке ${b.shipping} · свободно ${b.free}</p>`)}
 ${blocked&&html`<p class="minus" role="alert">${blocked}</p>`}
 ${row.error&&row.error!==blocked&&html`<p class="minus">${row.error}</p>`}`:''}
 ${!enabled()?html`<p>Запись отключена. Для запуска нужен ONEC_ORDER_EXCHANGE=1 на сервере.</p>`:''}
 ${enabled()&&row?.state==='error'&&!j.ref&&!j.attempted?html`<form method="post" action="${path}/discard">
 <button class="btn small ghost">Снять с очереди до отправки</button></form>`:''}
 ${enabled()&&j?.action==='prepare'&&require('./deliveryPoints').isPointIssue(row?.error)?html`
 <a class="btn small ghost" href="/admin/desk/${o.id}/delivery-point">Проверить точки доставки</a>`:
 enabled()&&j?.action!=='payment'&&['error','synced'].includes(row?.state)?html`<form method="post" action="${path}/retry">
 <button class="btn small ghost">${j.action==='poll'?'Обновить из 1С':'Повторить с проверкой номера'}</button></form>`:''}
 ${o.status==='confirmed'&&!blocked&&(!row||!o.details?.offer&&enabled()&&row.state==='synced'&&j.remote==='КОбеспечению')?html`
 <form method="post" action="${path}/plan">
 ${row?html`<h3>Изменить состав</h3><p>Ноль убирает позицию. Изменения появятся на сайте после перепроведения.</p>
 ${o.items.map((t,i)=>html`<label>${t.name} · ${rub(t.price)}<input type="number" min="0" max="999" required name="qty${i}" value="${t.qty}"></label>`)}
 <label>Добавить товар по ID сайта<input name="add" type="number" min="1"></label>
 <label>Количество нового товара<input name="count" type="number" min="1" value="1"></label>`:
 html`<p>${suggestion?'Подставлены ссылки из прошлого заказа. Проверьте их.':'Введите ссылки Ref_Key из 1С.'} Сверим телефон и принадлежность контрагента.</p>
 ${[['partner','Партнёр'],['party','Контрагент'],['warehouse','Склад заказа']].map(([k,label])=>html`<label>${label}<input name="${k}" value="${m[k]||''}" required maxlength="36"></label>`)}`}
 <button class="btn">Проверить перед отправкой</button></form>`:!row?html`<p>Для отправки подтвердите заказ в разделе заказов.</p>`:''}
 </section>`;
}
function register({app,pool,admin,wrap,flash,inTx,render}){
 const route=fn=>wrap(async(req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1||id>2147483647)return res.sendStatus(400);
  if(req.method==='POST'){
   let host;
   try{host=new URL(req.get('Origin')||req.get('Referer')).host}catch{}
   if(host!==req.get('host'))return res.sendStatus(403);
  }
  try{return await fn(req,res,id)}
  catch(e){if(req.method==='GET')throw e;flash(req,'error',e instanceof Stop?e.message:'Ошибка обмена. Проверьте подключение и настройки 1С');
   res.redirect(base+'/'+id)}
 });
 app.get(base,admin,wrap(async(req,res)=>{
  const rows=(await pool.query('SELECT order_id,state,job->>\'number\' AS number,error,updated_at FROM ut_orders ORDER BY (state=\'error\') DESC,updated_at DESC LIMIT 100')).rows;
  await render(req,res,html`<section class="panel"><h2>Обмен заказами · ${enabled()?'включён':'отключён'}</h2>
  <p>Новые заказы · ${intake.enabled()?(intake.retail()?'сразу на розничного покупателя с проведением':'автоматически после подтверждения'):'вручную'}. Создание клиентов · ${intake.enabled()&&!intake.retail()&&process.env.ONEC_NEW_CLIENTS==='1'?'включено':'выключено'}.</p>
  <p>Самовывоз и бесплатная доставка в розничном режиме. Склады · ${require('../cities').stores.filter(n=>intake.warehouseFor(n)).map(warehouseLabel).join(', ')||'нет настроенных складов'}.</p>
  <nav class="tabs"><a href="/admin/orders">Выбрать заказ сайта</a><a href="/admin/desk?view=manual">Ручная проверка</a><a href="/admin/desk?view=error">Ошибки обмена</a></nav>
  ${rows.map(r=>html`<p><a href="${base}/${r.order_id}">№${r.order_id} · ${r.number||'без номера 1С'}</a> · ${states[r.state]} · ${dateTime(r.updated_at)} ${r.error}</p>`)}
  </section>`);
 }));
 app.get(base+'/:id',admin,route(async(req,res,id)=>{
  const o=(await pool.query('SELECT * FROM orders WHERE id=$1',[id])).rows[0];
  if(!o||String(o.details?.version)==='2')return res.sendStatus(404);
  const row=(await pool.query('SELECT * FROM ut_orders WHERE order_id=$1',[id])).rows[0];
  if(row)row.job.warehouse=await warehouse.forDisplay(o.status,row.state,row.job.ref,row.job.warehouse);
  const client=(await pool.query('SELECT phase,partner,party FROM ut_clients WHERE uid=$1',[o.user_id])).rows[0];
  await render(req,res,panel(o,row,row?null:await previous(pool,o),client));
 }));
 app.post(base+'/:id/plan',admin,route(async(req,res,id)=>{
  const p=await plan(pool,id,req.body);
  req.session.utPlan={...p,actor:req.user.id};
  await render(req,res,html`<section class="panel"><h2>Проверка заказа №${id}</h2>
  <p>Партнёр, плательщик и склад · ${displayLabels(p.labels)}</p><p>${p.doc.Комментарий}</p>
  ${p.doc.Товары.map((t,i)=>html`<p>${p.names[i]} · ${t.КоличествоУпаковок} уп. × ${rub(t.Цена)} = ${rub(t.Сумма)} · НДС ${rub(t.СуммаНДС)}</p>`)}
  <b>Итого ${rub(p.doc.СуммаДокумента)}</b><p>${p.doc.ТребуетсяДоставка?'Доставка':'Самовывоз'} · ${p.doc.ФормаОплаты||'Оплата при получении по комментарию'}. ${p.dispatch?'Доступный товар пойдёт к отгрузке, недостающий — к обеспечению. Счёт обновится в 1С.':'Проведение резервирует товары.'}</p>
  ${enabled()?html`<form action="${base}/${id}/confirm" method="post"><input type="hidden" name="token" value="${p.token}">
  <button class="btn">${p.action==='edit'?'Изменить и перепровести':'Создать и провести в 1С'}</button></form>`:'Запись отключена'}
  <a href="${base}/${id}">Вернуться</a></section>`);
 }));
 app.post(base+'/:id/confirm',admin,route(async(req,res,id)=>{
  const p=req.session.utPlan;
  check(enabled()&&p&&p.actor===req.user.id&&p.id===id&&p.token===req.body.token,'Проверьте заказ повторно');
  if(p.action==='edit'){
   delete req.session.utPlan;
   checkWarehouse(await warehouse.inspect(p.ref),p.ref);
  }
  await inTx(db=>confirm(db,p,req.user.id));
  delete req.session.utPlan;
  res.redirect(base+'/'+id);
 }));
 app.post(base+'/:id/discard',admin,route(async(req,res,id)=>{
  await inTx(async db=>{
   const {row}=await locked(db,id);
   check(enabled()&&row?.state==='error'&&!row.job.ref&&!row.job.attempted,'Запрос уже отправлялся в 1С');
   await db.query('DELETE FROM ut_orders WHERE order_id=$1',[id]);
   await db.query("UPDATE orders SET onec_auto=false,onec_review='Снято с очереди администратором' WHERE id=$1",[id]);
  });
  res.redirect(base+'/'+id);
 }));
 app.post(base+'/:id/retry',admin,route(async(req,res,id)=>{
  await inTx(async db=>{
   const {row}=await locked(db,id);
   check(enabled()&&['error','synced'].includes(row?.state)&&row.job.action!=='payment','Обмен недоступен');
   check(row.job.action!=='prepare'||!require('./deliveryPoints').isPointIssue(row.error),
    'Откройте карточку заказа и проверьте точку доставки.');
   // Ручной повтор до первого фонового опроса также должен только читать УТ.
   const recover=row.state==='error'&&row.job.action==='create'&&row.error===require('./incoming').divisionError;
   await enqueue(db,id,req.user.id,recover?{...row.job,action:'recoverDivision'}:row.job);
  });
  res.redirect(base+'/'+id);
 }));
}
function start(pool,inTx){
 if(!enabled())return;
 require('./orderWatch').start(pool,inTx);
 if(intake.enabled()&&intake.retail()){
  const account=require('./retailAccount');
  account.refresh();
  require('./orderRouting').directory().then(({divisions,defaults})=>
   console.log('ut-order-routing',JSON.stringify({divisions:divisions.length,linked:Object.keys(defaults).length})));
  require('./managerLinks').setup(pool).then(stats=>console.log('ut-manager links',JSON.stringify(stats)))
   .catch(()=>console.error('ut-manager setup unavailable'));
  setInterval(()=>{if(!account.configured())account.refresh()},60000).unref();
 }
 console.log('ut-orders worker',JSON.stringify({automatic:intake.enabled(),retail:intake.retail(),warehouses:require('../cities').stores.filter(point=>intake.warehouseFor(point)).length}));
 let busy=false;
 setInterval(async()=>{
  if(busy)return;
  busy=true;
  try{await tick(pool,inTx)}catch{console.error('ut-orders worker unavailable')}finally{busy=false}
 },5000).unref();
}
module.exports={automatic,register,start,enabled,cancel};
