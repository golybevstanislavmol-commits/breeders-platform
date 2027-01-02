const {orderStatus}=require('../orderStatus');
const {rub}=require('../html');
const alerts=require('../adminOrderAlerts');
const {check}=require('./orderBill');
const {balance,stateFor,ledger,received,error,closed}=require('./orderBalance');

async function history(db,o,note,alert=false) {
  await db.query(`INSERT INTO order_events(order_id,actor_name,from_status,status,note,source)
    VALUES ($1,'Сбер',$2,$2,$3,'sber')`,[o.id,orderStatus(o),note]);
  if (alert) await alerts.enqueue(db,o.id,{kind:'change',source:'Сбер',parts:[note]});
}
async function notifyManagers(o,paid,b) {
  const telegram=require('../telegram');
  if (!telegram.enabled()) return;
  const chats=await require('../deskData').orderChats(require('../db').pool,o.id);
  const text='Сбер · заказ № '+o.id+' · поступило '+rub(paid/100)+
    (b.unsafe?' · требуется сверка':b.overpaid?' · переплата '+rub(b.overpaid/100):
      b.due?' · осталось '+rub(b.due/100):' · оплачен');
  await Promise.all(chats.map(chat=>telegram.send(chat,text,telegram.ordersKb(o.id))));
}

async function invalidate(c,o,l) {
  if (l.invalidated_at || l.closed_at) return;
  await c.query(`UPDATE order_payment_links SET invalidated_at=now(),form_url=NULL WHERE code=$1`,[l.code]);
  await history(c,o,'Прежняя сумма к оплате недоступна. Проверяем операцию в банке.',true);
}

// В карточках и фильтрах остаётся одна сводка на заказ. Источник её сумм —
// индивидуальные попытки, каждая со своим номером, суммой и состоянием банка.
async function project(c,o,env,fresh,existingOnly=false) {
  const rows=await ledger(c,o.id);
  const l=rows.at(-1), key=rows.findLast(r=>r.bank_id);
  const b=balance(o,rows,fresh);
  if (!l || !key) return b;
  // При остановке выдачи существующая операция всё ещё ожидает оплаты в банке.
  const state=stateFor(o,l,b,env,{report:true});
  const summary=['pending','paid','partial','refunded','reversed'].includes(state)?state:
    state==='expired' && !b.paid && l.closed_at?'expired':'review';
  const prior=(await c.query('SELECT state FROM order_payment_checks WHERE order_id=$1',[o.id])).rows[0];
  await c.query(`INSERT INTO order_payment_checks
      (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (order_id) DO UPDATE SET bank_id=excluded.bank_id,bank_number=excluded.bank_number,
        amount_kopecks=excluded.amount_kopecks,edit_revision=excluded.edit_revision,state=excluded.state,
        checked_at=clock_timestamp()`,[o.id,key.bank_id,key.bank_number,o.edit_revision,b.total,summary]);
  if (!existingOnly && prior?.state!==summary && !(summary==='pending' && !prior)) await alerts.payment(c,o.id);
  if (state==='overpaid') {
    const r=await c.query(`UPDATE order_payment_pages SET settled_revision=$2 WHERE order_id=$1
      AND settled_revision IS DISTINCT FROM $2`,[o.id,o.edit_revision]);
    if (r.rowCount) await history(c,o,'Переплата '+rub(b.overpaid/100)+'. Требуется проверка возврата.',!existingOnly);
  } else if (state==='paid') {
    await c.query('UPDATE order_payment_pages SET settled_revision=$2 WHERE order_id=$1',[o.id,o.edit_revision]);
  }
  return b;
}
async function remember(c,o,p,rows) {
  const {ambiguous}=balance(o,rows,p);
  await c.query(`UPDATE order_payment_pages SET ut_paid=$2,ut_total=$3,ut_checked_at=clock_timestamp(),
    ut_ambiguous=$4 WHERE order_id=$1`,[o.id,p.paid,p.total,ambiguous]);
}

const states={paid:'Оплата подтверждена',expired:'Платёж закрыт без списания',refunded:'Оплата возвращена',
  reversed:'Платёж отменён',partial:'Частичный возврат',review:'Требуется сверка с банком',pending:'Ожидается оплата'};

async function saveBank(c,o,l,r,existingOnly=false) {
  const {id,state,registered,refunded}=r;
  check(!l.bank_id || l.bank_id===id,error);
  // Поздний ответ не должен затереть поступление денег.
  if (l.state==='paid') check(['paid','refunded','partial','reversed'].includes(state),error);
  if (l.state==='partial') check(['partial','refunded','reversed'].includes(state) && refunded>=Number(l.refunded_kopecks),error);
  if (['refunded','reversed'].includes(l.state)) check(state===l.state,error);
  if (l.state==='expired') check(closed.includes(state),error);
  const final=state==='pending' && (!registered || l.failed_at || !l.form_url) ? 'review' : state;
  const paid=final==='paid' && l.state!=='paid';
  const terminal=closed.includes(final);
  await c.query(`UPDATE order_payment_links SET bank_id=$2,bank_state=$3,bank_checked_at=clock_timestamp(),
    paid_at=CASE WHEN $4 THEN coalesce(paid_at,now()) ELSE paid_at END,
    refunded_kopecks=$5,closed_at=CASE WHEN $6 THEN coalesce(closed_at,now()) ELSE closed_at END,
    form_url=CASE WHEN $6 THEN NULL ELSE form_url END,
    next_check=CASE WHEN $6 THEN NULL ELSE now()+interval '5 minutes' END WHERE code=$1`,
    [l.code,id,final,paid,refunded||0,terminal]);
  if (final!==l.state) {
    await history(c,o,states[final]+' · '+l.bank_number+' · '+rub(Number(l.amount_kopecks)/100));
    if (terminal && !existingOnly) await c.query('UPDATE orders SET sber_next_try=NULL WHERE id=$1',[o.id]);
  }
  return paid?received({...l,state:final}):0;
}

module.exports={project,remember,history,notifyManagers,invalidate,saveBank};
