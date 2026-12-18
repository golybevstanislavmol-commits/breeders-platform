const { randomUUID, randomBytes } = require('node:crypto');
const { pool } = require('../db');
const { inTx } = require('../db/transaction');
const phones = require('../phones');
const { rub } = require('../html');
const { bundle, receiptStatus } = require('./fiscal');
const { configured, createGateway } = require('./gateway');
const { check, uuid, snapshot, actions, registration, refundRequest, reconcile, email, hookToken } = require('./model');

const columns = new Set(['state','expires_at','order_id','form_url','cancelled','reason','cash','bonus',
  'refunded','restored','operation','approved_by','approved_at','settlement_at','receipt_status','shape',
  'error','next_check','last_check','requested','refund_part']);
const later = seconds => new Date(Date.now() + seconds * 1000);
const deadline = () => later(24 * 3600);
function siteOrigin(env) {
  try {
    const url = new URL(env.PUBLIC_URL);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.origin;
  } catch { /* При отсутствии домена нет запросов к банку. */ }
  return '';
}
function bankError(e) {
  if (e.code === 'tls') return 'Проверьте цепочку TLS Сбера и сертификат НУЦ.';
  if (/^[1-9]\d{0,3}$/.test(e.code)) return 'Код ошибки тестового шлюза Сбера — ' + e.code;
  return 'Результат не подтверждён. Сверьте операцию со Сбером перед повтором.';
}
async function find(db, id, lock = false) {
  check(uuid(id));
  const { rows } = await db.query('SELECT * FROM sber_test_bills WHERE id=$1' + (lock ? ' FOR UPDATE' : ''), [id]);
  check(rows.length === 1, 'Тестовый счёт не найден.');
  return rows[0];
}
async function log(db, bill, actor, action, reason) {
  await db.query('INSERT INTO sber_test_events (bill_id,actor_id,action,state,reason) VALUES ($1,$2,$3,$4,$5)',
    [bill.id,actor,action,bill.state,reason]);
}
async function change(db, b, delta, actor, action, reason) {
  const fields = Object.keys(delta);
  check(fields.every(key => columns.has(key)));
  const values = fields.map(key => Array.isArray(delta[key]) ? JSON.stringify(delta[key]) : delta[key]);
  const sql = fields.map((key,i) => key + '=$' + (i+3));
  const { rows } = await db.query('UPDATE sber_test_bills SET version=version+1,' + sql.join(',') +
    ' WHERE id=$1 AND version=$2 RETURNING *', [b.id,b.version,...values]);
  check(rows.length === 1);
  if (action) await log(db,rows[0],actor,action,reason || delta.error);
  return rows[0];
}

function service({ db=pool, tx=inTx, env=process.env, gateway=createGateway(env), send=phones.sendMessage } = {}) {
  const base = siteOrigin(env);
  const ready = !!base && configured(env) && !!env.SESSION_SECRET;
  const url = id => (base || '') + '/admin/payments/' + id + '/pay';
  const smsEnabled = !!(base && env.SMSC_LOGIN && env.SMSC_PASSWORD);
  async function create(actor, body) {
    check(uuid(body.nonce));
    const data = snapshot(body);
    return tx(async client => {
      const { rows } = await client.query(`INSERT INTO sber_test_bills(id,group_id,actor_id,nonce,number,snapshot)
        VALUES($1,$1,$2,$3,$4,$5) ON CONFLICT(actor_id,nonce) DO NOTHING RETURNING *`,
      [randomUUID(),actor,body.nonce,'KMT-' + randomBytes(10).toString('hex'),data]);
      if (!rows.length) return (await client.query('SELECT * FROM sber_test_bills WHERE actor_id=$1 AND nonce=$2',
        [actor,body.nonce])).rows[0];
      await log(client,rows[0],actor,'new');
      return rows[0];
    });
  }
  async function list() {
    return (await db.query('SELECT * FROM sber_test_bills ORDER BY created_at DESC LIMIT 50')).rows;
  }
  async function detail(id) {
    const bill = await find(db,id);
    bill.actions = actions(bill,ready,smsEnabled);
    const events = (await db.query('SELECT * FROM sber_test_events WHERE bill_id=$1 ORDER BY id DESC LIMIT 60',[id])).rows;
    return { ready,bill,events,link:url(id) };
  }

  // Сохранение намерения до обращения в банк. Не держим транзакцию во время HTTP.
  async function prepare(id, user, action, body) {
    return tx(async client => {
      const b = await find(client,id,true);
      check(String(b.version) === body.version && actions(b,ready,smsEnabled).includes(action));
      const actor = user.id;
      const save = (delta,reason) => change(client,b,delta,actor,action,reason);
      switch (action) {
        case 'issue':
          return {bill:await save({state:'issued',expires_at:deadline(),next_check:deadline()})};
        case 'retry': {
          // У старого номера остаётся история, в том числе запоздавшие уведомления.
          const next = (await client.query(`INSERT INTO sber_test_bills(id,actor_id,nonce,number,snapshot,state,expires_at,next_check,group_id)
              VALUES($1,$2,$3,$4,$5,'issued',$6,$6,$7) RETURNING *`,
          [randomUUID(),actor,b.id,'KMT-' + randomBytes(10).toString('hex'),b.snapshot,deadline(),b.group_id])).rows[0];
          await save({cancelled:true,next_check:b.order_id ? later(60) : null},'Создан новый счёт ' + next.number);
          await log(client,next,actor,'retry','Вместо ' + b.number);
          return {bill:next};
        }
        case 'start': {
          const other = await client.query(`SELECT 1 FROM sber_test_bills WHERE group_id=$1 AND id<>$2
            AND (cash+bonus>0 OR state NOT IN ('expired','cancelled','reversed'))`, [b.group_id,b.id]);
          check(!other.rowCount,'Сверьте предыдущую попытку перед оплатой.');
          if (b.state === 'pending') return {bill:b,redirect:b.form_url};
          const data = registration(b,base,env.SESSION_SECRET);
          return {bill:await save({state:'registering',next_check:later(45)}),operation:'register',data};
        }
        case 'cancel': {
          const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
          check(reason && reason.length <= 500, 'Укажите причину отмены (до 500 символов).');
          const state = b.state === 'paid' ? 'refund_review' : b.state === 'review' ? 'review' : 'cancelled';
          const bill = await save({state,cancelled:true,reason,form_url:null,next_check:b.order_id || b.state === 'review' ? later(10) : null},reason);
          // decline допустим только до ввода карты. Никогда не переходим здесь к reverse/refund.
          if (b.state === 'pending') return {bill,operation:'decline',data:{orderId:b.order_id}};
          return {bill};
        }
        case 'approve': {
          // Перепроверяем права в транзакции принятия решения, даже при вызове вне HTTP.
          const access = await client.query(`SELECT 1 FROM users
            WHERE id=$1 AND is_admin AND role NOT IN ('manager','lead_manager') AND NOT desk_guest FOR SHARE`, [actor]);
          check(access.rowCount === 1, 'Подтвердить возврат может только администратор.');
          check(body.checked === '1', 'Сверьте платёж, сумму и баллы перед подтверждением.');
          const part = body.part === undefined ? 'all' : body.part;
          const req = refundRequest(b,body.operation,part);
          const requested = req.data.orderBundle.total;
          const bill = await save({state:'refund_pending',operation:req.operation,approved_by:actor,
            requested,refund_part:part,approved_at:new Date(),error:null,next_check:later(40)},
            req.operation + ' · ' + rub(requested/100) + ' · ' + b.reason);
          return {bill,...req};
        }
        case 'finish': {
          let orderBundle;
          try { orderBundle = bundle(b.snapshot,'settle',b.bonus); }
          catch { check(false,'Для чека нужна подтверждённая разбивка бонусов по позициям.'); }
          const bill = await save({settlement_at:new Date()});
          return {bill,operation:'doReceipt',data:{orderId:b.order_id,email,orderBundle}};
        }
        case 'sms': {
          check(body.checked === '1' && phones.mobile(user.phone),'Подтвердите отправку на свой проверенный номер.');
          await client.query('SELECT pg_advisory_xact_lock(915359)');
          const verified = await client.query('SELECT 1 FROM verified_phones WHERE uid=$1 AND phone=$2',[actor,user.phone]);
          check(verified.rowCount === 1,'Сначала подтвердите свой номер в личном кабинете.');
          const stats = (await client.query(`SELECT count(*)::int AS n,
            count(*) FILTER (WHERE created_at>now()-interval '1 minute')::int AS recent
            FROM sber_test_events WHERE action='sms' AND actor_id=$1 AND created_at>now()-interval '1 day'`,[actor])).rows[0];
          check(!stats.recent && stats.n < 5,'До пяти тестовых СМС в сутки, с интервалом от минуты.');
          const bill = await save({error:null});
          return {bill,operation:'sms'};
        }
        case 'sync':
        case 'receipts':
          return {bill:b,operation:action};
        default: check(false);
      }
    });
  }

  async function sync(b,actor=null) {
    check(ready);
    let delta;
    try {
      const data = b.order_id ? {orderId:b.order_id} : {orderNumber:b.number};
      const status = await gateway.call('getOrderStatusExtended',data);
      delta = reconcile(b,status);
    } catch (e) {
      delta = {error:bankError(e),last_check:new Date(),next_check:later(120)};
      if (b.state === 'registering') delta.state = 'review';
    }
    if (Date.now() - +b.expires_at > 86400000) delta.next_check = null;
    return tx(async client => {
      const current = await find(client,b.id,true);
      if (current.version !== b.version) return current;
      if (!actor && ['state','error','cash','bonus','refunded','order_id','restored'].every(
        k => delta[k] === undefined || delta[k] === current[k])) {
        await client.query('UPDATE sber_test_bills SET last_check=now(),next_check=$2 WHERE id=$1',[b.id,delta.next_check]);
        return current;
      }
      const updated = await change(client,current,delta,actor,'sync');
      if (updated.cancelled && updated.cash + updated.bonus > 0) {
        const stopped = await client.query(`UPDATE sber_test_bills SET cancelled=true,form_url=NULL,
          state=CASE WHEN state='issued' THEN 'cancelled' ELSE 'review' END,
          version=version+1,error='Оплачена прежняя версия. Нужна проверка.',next_check=CASE WHEN state='issued' THEN NULL ELSE now() END
          WHERE group_id=$1 AND id<>$2 AND NOT cancelled AND state IN ('issued','pending','registering','paid')
          RETURNING *`,[updated.group_id,updated.id]);
        for (const other of stopped.rows) await log(client,other,null,'sync',other.error);
      }
      return updated;
    });
  }

  async function execute(id, user, action, body) {
    const job = await prepare(id,user,action,body);
    const { bill:b, operation, data } = job;
    if (!operation) return job;
    if (operation === 'sync') return {bill:await sync(b,user.id)};
    if (operation === 'sms') {
      const message = 'Кот Матрос. ТЕСТ, без списания. ' + rub(b.snapshot.amount / 100) + ' ' + url(id);
      const sent = await send(user.phone,message).catch(() => false);
      return {bill:b,message:sent ? 'СМСЦ принял сообщение.' : 'СМСЦ не подтвердил отправку.',failed:!sent};
    }
    let delta;
    try {
      if (operation === 'receipts') {
        const result = await gateway.call('getReceiptStatus',{orderId:b.order_id});
        check(result.orderId === b.order_id && (!result.orderNumber || result.orderNumber === b.number));
        const receipts = receiptStatus(result);
        check(receipts.length === result.receipts.length);
        delta = {receipt_status:receipts,error:null};
      } else {
        const result = await gateway.call(operation,data);
        if (operation === 'register') {
          delta = {state:'pending',order_id:result.orderId,form_url:result.formUrl,error:null,next_check:later(15)};
        } else if (operation === 'doReceipt') {
          delta = {error:null};
        } else {
          delta = {error:null,next_check:later(5)};
        }
      }
    } catch (e) {
      delta = {error:bankError(e)};
      if (operation === 'register') Object.assign(delta,{state:'review',next_check:later(60)});
      // Неизвестный результат нельзя повторять автоматически. Явный отказ банка
      // допускает новое решение только после повторной сверки списания.
      if (action === 'approve' && ['3','4','8','tls'].includes(e.code)) {
        Object.assign(delta,{state:'review',approved_by:null,approved_at:null,operation:null,requested:null,refund_part:null,next_check:null});
      }
    }
    const updated = await tx(client => change(client,b,delta,user.id,action,delta.error || 'Ответ тестового шлюза'));
    return {bill:updated,redirect:delta.form_url};
  }
  async function notify(token, payload) {
    if (!ready || !payload || !uuid(payload.mdOrder) || typeof payload.orderNumber !== 'string' ||
        !/^KMT-[a-f0-9]{20}$/.test(payload.orderNumber) || hookToken(payload.orderNumber,env.SESSION_SECRET) !== token) return;
    // Уведомление лишь ускоряет сверку. Суммы и состояние из тела не копируем.
    await db.query(`UPDATE sber_test_bills SET next_check=LEAST(next_check,GREATEST(now(),last_check+interval '10 seconds'))
      WHERE number=$1 AND order_id=$2`,
    [payload.orderNumber,payload.mdOrder]);
  }
  async function tick() {
    await db.query("UPDATE sber_test_bills SET state='expired',next_check=NULL,version=version+1 WHERE state='issued' AND expires_at<=now()");
    if (!ready) return;
    const { rows } = await db.query(`UPDATE sber_test_bills SET next_check=now()+interval '2 minutes'
      WHERE id IN (SELECT id FROM sber_test_bills WHERE state<>'issued' AND next_check<=now()
        ORDER BY next_check LIMIT 4 FOR UPDATE SKIP LOCKED) RETURNING *`);
    await Promise.all(rows.map(b => sync(b)));
  }
  return {ready,create,list,detail,execute,notify,tick};
}
module.exports = {service};
