const { randomBytes } = require('node:crypto');
const { current } = require('../orderEditLocks');
const { orderStatus } = require('../orderStatus');
const { fingerprint } = require('../onec/exchange');
const { ref } = require('../onec/identity');
const { cents } = require('../money');
const { rub } = require('../html');
const { shopField } = require('../utPaymentView');
const alerts = require('../adminOrderAlerts');
const { liveForm } = require('./gateway');
const { check, amount, eligible, origin, publicLink, message, contacts } = require('./orderBill');
const { expiry, registration, verifyCallback } = require('./sberRegistration');

const enabled = env => env.SBER_ORDER_LINKS==='1' && !!(origin(env) && env.SESSION_SECRET?.trim());
const error = 'Проверьте состояние заказа, расходные ордера и оплату. Повторная оплата недоступна.';
const states = {paid:'Оплата подтверждена',expired:'Срок ссылки истёк',refunded:'Оплата возвращена',
  reversed:'Платёж отменён',partial:'Частичный возврат',review:'Требуется сверка с банком',pending:'Ссылка на оплату готова'};

async function snapshot(db,id,lock=false) {
  if (lock) await db.query('SELECT id FROM orders WHERE id=$1 FOR UPDATE',[id]);
  const {rows:[o]}=await db.query(`SELECT o.*,ut.state AS exchange,ut.job,ut.observed_version,${shopField},
      (SELECT email FROM users WHERE id=o.user_id) AS buyer_email
    FROM orders o JOIN ut_orders ut ON ut.order_id=o.id WHERE o.id=$1${lock?' FOR UPDATE OF ut':''}`,[id]);
  return o;
}
async function last(db,id) {
  return (await db.query(`SELECT l.*,p.bank_id,p.state,p.checked_at,
      (SELECT max(requested_at) FROM order_payment_sms WHERE code=l.code AND accepted) AS sms_at
    FROM order_payment_links l LEFT JOIN order_payment_checks p ON p.order_id=l.order_id AND p.bank_number=l.bank_number
    WHERE l.order_id=$1 ORDER BY l.created_at DESC,l.code LIMIT 1`,[id])).rows[0];
}
function unchanged(o,l) {
  return !!o && o.details?.sberLink===true && o.details.payment==='online' && !o.details.payment_review &&
    ['new','confirmed','shipped','delivered'].includes(o.status) && !o.cancel_request_id &&
    o.edit_revision===l.edit_revision && amount(o)===Number(l.amount_kopecks) &&
    ref(o.job?.ref)===l.ut_ref && fingerprint(o)===l.order_hash;
}
function blocked(o) {
  const p=o.ut_payment;
  return p && !p.stale && (p.closed || p.state!=='unpaid' || Number(p.total)!==amount(o) ||
    Number(p.paid)!==0 || Number(p.due)!==amount(o));
}
function ready(o) {
  const j=o?.job;
  return o?.details?.sberLink===true && eligible(o) && !blocked(o) && !o.observed_version &&
    j?.action==='poll' && j.posted && !j.closed && j.version && j.number && ref(j.ref) && j.hash===fingerprint(o) &&
    j.shipment?.paymentReady===true && !j.shipment.paymentConflict && !j.shipment.warning && !j.shipment.uncertain &&
    cents(j.doc?.СуммаДокумента)===amount(o);
}
function usable(o,l,env) {
  return enabled(env) && ready(o) && unchanged(o,l) && !l.invalidated_at && !l.failed_at;
}
async function history(db,o,note,alert=false) {
  await db.query(`INSERT INTO order_events(order_id,actor_name,from_status,status,note,source)
    VALUES ($1,'Сбер',$2,$2,$3,'sber')`,[o.id,orderStatus(o),note]);
  if (alert) await alerts.enqueue(db,o.id,{kind:'change',source:'Сбер',parts:[note]});
}
async function notifyManagers(o) {
  const telegram=require('../telegram');
  if (!telegram.enabled()) return;
  const chats=await require('../deskData').orderChats(require('../db').pool,o.id);
  const text='Сбер · заказ № '+o.id+' оплачен · '+rub(amount(o)/100);
  await Promise.all(chats.map(chat=>telegram.send(chat,text,telegram.ordersKb(o.id))));
}

async function panel(db,order,env,customer=false) {
  const o=await snapshot(db,order.id);
  const l=await last(db,order.id);
  if (!o && l) return {state:'review',amount:amount(order)};
  if (!l) {
    if (!enabled(env) || !['new','confirmed','shipped'].includes(order.status) || order.cancel_request_id) return null;
    const waitingReview=order.onec_review || o && (blocked(o)||o.exchange==='error'||o.job?.shipment?.paymentConflict ||
      ready(o) && o.sber_next_try>Date.now());
    return {state:waitingReview?'review':ready(o)?'registering':'waiting',amount:amount(order)};
  }
  if (!l.managed) return null;
  const ok=usable(o,l,env);
  let state=l.state || (l.failed_at || Date.now()-l.created_at>60000?'review':'registering');
  const url=ok && state==='pending' && !l.closed_at && l.expires_at>Date.now() &&
    liveForm(l.form_url,l.bank_id) && publicLink(env,l);
  if (state==='pending' && !url && l.expires_at>Date.now() || l.invalidated_at && !['refunded','reversed','partial'].includes(state) ||
      state==='paid' && !unchanged(o,l)) state='review';
  const data={state,expires:l.expires_at,amount:Number(l.amount_kopecks),paidAt:l.paid_at,checkedAt:l.checked_at};
  if (url) data.url=url;
  if (!customer) {
    data.sync=state!=='registering' && !l.refused;
    data.code=l.code;
    data.renew=ok && state==='expired' && l.expires_at<=Date.now() && !!l.closed_at;
    if (url) Object.assign(data,{smsAt:l.sms_at,contacts:contacts(order),message:message(env,l)});
  }
  return data;
}

async function invalidate(c,o,l) {
  if (l.invalidated_at) return;
  await c.query(`UPDATE order_payment_links SET invalidated_at=now(),form_url=NULL WHERE code=$1`,[l.code]);
  await history(c,o,'Ссылка заблокирована. Проверьте заказ и оплату в банке.',true);
}

function managed({db,tx,env,bank,readState,save,verify,readPayments,notify=notifyManagers}) {
  // Внешние запросы выполняются без блокировки базы. Перед записью заново проверяем версию.
  async function inspect(o) {
    check(ready(o),error);
    if (!await verify(o,o.job)) return false;
    const id=ref(o.job.ref);
    const p=(await readPayments([id])).get(id);
    // Неполный ответ на время закрывает переход. Отзывать ссылку можно
    // только при подтверждённом изменении заказа или поступлении денег.
    check(p && !p.reason && ['unpaid','paid','partial','extra'].includes(p.state) &&
      [p.total,p.due,p.paid].every(Number.isSafeInteger) && p.total===p.paid+p.due,error);
    check(typeof p.closed==='boolean' && p.total>0 && p.paid>=0,error);
    return p.state==='unpaid' && !p.closed && p.paid===0 && p.total===amount(o);
  }
  async function issue(id,previous,actor) {
    const before=await snapshot(db,id);
    check(enabled(env) && await inspect(before),error);
    const {link,data}=await tx(async c=>{
      const o=await snapshot(c,id,true);
      check(ready(o) && o.job.version===before.job.version && o.job.ref===before.job.ref &&
        o.job.hash===before.job.hash && o.job.number===before.job.number && !await current(c,id),error);
      const old=await last(c,id);
      if (previous) {
        check(old?.code===previous && old.managed && old.closed_at && old.state==='expired' && old.expires_at<=Date.now() && usable(o,old,env),error);
      } else {
        check(!old && !(await c.query('SELECT FROM order_payment_checks WHERE order_id=$1',[id])).rowCount,error);
      }
      const code=randomBytes(16).toString('base64url');
      const number=previous ? o.job.number+'-'+randomBytes(5).toString('hex') : o.job.number;
      const {rows:[link]}=await c.query(`INSERT INTO order_payment_links
        (code,order_id,bank_number,edit_revision,amount_kopecks,actor,expires_at,managed,order_hash,ut_ref,next_check,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,true,$8,$9,now()+interval '1 minute',clock_timestamp()) RETURNING *`,
        [code,id,number,o.edit_revision,amount(o),actor,expiry(),o.job.hash,o.job.ref]);
      return {link,data:registration({...link,buyer_email:o.buyer_email},env)};
    });
    let answer;
    try {
      answer=await bank.call('register',data);
      check(liveForm(answer?.formUrl,answer?.orderId));
    } catch (err) {
      // После явного отказа номер уже может принадлежать другой операции.
      // По номеру восстанавливаем только попытки с неизвестным исходом.
      const refused=/^[1-9]\d{0,3}$/.test(err?.code);
      await tx(async c=>{
        const o=await snapshot(c,id,true);
        await c.query(`UPDATE order_payment_links SET failed_at=now(),refused=$2,
          next_check=CASE WHEN $2 THEN NULL ELSE next_check END WHERE code=$1`,[link.code,refused]);
        await history(c,o,'Сбер не подтвердил выдачу ссылки. Проверьте статус платежа.',true);
      });
      console.warn('sber orders register unresolved',id,/^\d{1,4}$/.test(err?.code)?err.code:'unknown');
      return false;
    }
    return tx(async c=>{
      const o=await snapshot(c,id,true);
      const l=await last(c,id);
      check(l?.code===link.code && !l.state,error);
      await save(c,l,answer.orderId,'pending');
      await c.query(`UPDATE order_payment_links SET form_url=$2,next_check=now()+interval '5 minutes'
        WHERE code=$1`,[l.code,answer.formUrl]);
      if (!unchanged(o,l) || o.job?.shipment?.paymentConflict) {
        await invalidate(c,o,l);
        return false;
      }
      await history(c,o,states.pending+' · '+rub(amount(o)/100));
      return true;
    });
  }
  async function sync(link,{opening=false,allowDecline=true}={}) {
    check(link?.managed && !link.refused,error);
    const {state,id,registered}=await readState(link);
    const before=await snapshot(db,link.order_id);
    const preflight=opening && !link.closed_at && registered && usable(before,link,env) && link.expires_at>Date.now();
    let valid=false;
    if (preflight) valid=await inspect(before);
    const result=await tx(async c=>{
      const o=await snapshot(c,link.order_id,true);
      const l=await last(c,link.order_id);
      check(o && l?.code===link.code && l.bank_id===link.bank_id &&
        l.checked_at?.getTime()===link.checked_at?.getTime(),error);
      // Просроченный ответ не должен отменить подтверждённое зачисление.
      if (l.state==='paid') check(['paid','refunded','partial','reversed'].includes(state),error);
      if (l.state==='partial') check(['partial','refunded','reversed'].includes(state),error);
      if (['refunded','reversed'].includes(l.state)) check(state===l.state,error);
      if (l.state==='expired') check(state!=='pending' && state!=='review',error);
      const changed=!unchanged(o,l);
      const mismatch=changed || !l.closed_at && state==='pending' && (preflight && !valid ||
        o.job?.shipment?.paymentConflict===true ||
        o.ut_payment && !o.ut_payment.stale && (o.ut_payment.closed || Number(o.ut_payment.paid)>0));
      if (mismatch) await invalidate(c,o,l);
      const final=state==='pending' && (mismatch || !registered || l.invalidated_at || l.failed_at || !l.form_url)?'review':state;
      await save(c,l,id,final);
      const paid=final==='paid' && l.state!=='paid';
      await c.query(`UPDATE order_payment_links SET paid_at=CASE WHEN $2 THEN coalesce(paid_at,now()) ELSE paid_at END,
        next_check=CASE WHEN closed_at IS NULL THEN now()+interval '5 minutes' ELSE NULL END WHERE code=$1`,[l.code,paid]);
      if (l.state!==final) await history(c,o,states[final]+' · '+rub(Number(l.amount_kopecks)/100));
      const decline=allowDecline && enabled(env) && (mismatch || l.invalidated_at) && registered &&
        l.bank_id && !l.failed_at && !l.decline_attempted_at && !l.closed_at;
      if (decline) await c.query('UPDATE order_payment_links SET decline_attempted_at=now() WHERE code=$1',[l.code]);
      return {o,decline,paid:paid && !changed && !l.invalidated_at,
        url:valid && final==='pending' && usable(o,l,env) && before.job.version===o.job.version &&
          l.expires_at>Date.now() && liveForm(l.form_url,id) && !await current(c,o.id) && l.form_url};
    });
    if (result.paid) {
      try { await notify(result.o); } catch { console.warn('sber orders notification unavailable',link.order_id); }
    }
    if (result.decline) {
      try { await bank.call('decline',{orderId:id}); } catch { /* Только повторное чтение статуса. */ }
      await sync(await last(db,link.order_id),{allowDecline:false});
    }
    return result;
  }
  async function tick() {
    const due=await db.query(`UPDATE order_payment_links SET next_check=now()+interval '5 minutes'
      WHERE code IN (SELECT code FROM order_payment_links WHERE managed AND next_check<=now()
         ORDER BY next_check LIMIT 10 FOR UPDATE SKIP LOCKED) RETURNING order_id,code`);
    for (const row of due.rows) {
      try {
        const l=await last(db,row.order_id);
        if (l?.code===row.code) await sync(l);
      } catch { console.warn('sber orders pending status',row.order_id); }
    }
    if (!enabled(env)) return;
    const {rows:[row]}=await db.query(`UPDATE orders SET sber_next_try=now()+interval '5 minutes' WHERE id=(
      SELECT o.id FROM orders o JOIN ut_orders u ON u.order_id=o.id
      WHERE o.status IN ('new','confirmed','shipped') AND o.details->>'payment'='online'
        AND o.details->'sberLink'='true'::jsonb AND o.cancel_request_id IS NULL AND u.state='synced'
        AND u.observed_version IS NULL AND u.job->'shipment'->'paymentReady'='true'::jsonb
        AND u.job->'shipment'->'paymentConflict' IS DISTINCT FROM 'true'::jsonb
        AND (o.sber_next_try IS NULL OR o.sber_next_try<=now())
        AND NOT EXISTS(SELECT FROM order_payment_links l WHERE l.order_id=o.id)
        AND NOT EXISTS(SELECT FROM order_payment_checks p WHERE p.order_id=o.id)
      ORDER BY o.sber_next_try NULLS FIRST,o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED) RETURNING id`);
    if (row) {
      try { await issue(row.id); }
      catch { console.warn('sber orders awaiting verification',row.id); }
    }
  }
  return {sync,issue,tick};
}

async function callback(token,db,env=process.env) {
  const number=verifyCallback(token,env);
  if (!number) return false;
  // Даже подписанное уведомление лишь ускоряет очередной запрос к банку.
  await db.query(`UPDATE order_payment_links SET next_check=now() WHERE bank_number=$1 AND managed AND NOT refused
    AND (form_url IS NOT NULL OR created_at<now()-interval '30 seconds')
    AND NOT EXISTS (SELECT 1 FROM order_payment_links newer WHERE newer.order_id=order_payment_links.order_id
      AND newer.created_at>order_payment_links.created_at)`,[number]);
  return true;
}
module.exports={managed,panel,last,callback,enabled,usable,snapshot};
