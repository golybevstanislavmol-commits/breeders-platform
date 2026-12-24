const { createHmac } = require('node:crypto');
const { pool } = require('../db');
const { inTx } = require('../db/transaction');
const D = require('../deskData');
const { current } = require('../orderEditLocks');
const { record } = require('../orderAudit');
const { sendMessage } = require('../phones');
const { guid } = require('../onec/identity');
const { createOrderGateway, inspectStatus, liveForm } = require('./gateway');
const { check, PaymentError, contacts, amount, eligible, matches, origin, publicLink, message } = require('./orderBill');

const terminal=['paid','refunded','reversed','partial','expired'];
const unavailable='Ссылка недоступна. Проверьте статус заказа и оплату.';
// Сбер обслуживает только ранее выданные ссылки и незавершённые попытки.
// Для проверки статуса нужны данные шлюза, без реквизитов продавца для новых чеков.
function ready(env) {
  return !!(env.SBER_PROD_USERNAME?.trim() && env.SBER_PROD_PASSWORD?.trim());
}
const linkQuery=`SELECT l.*, p.bank_id,p.state,p.checked_at,
  (SELECT max(requested_at) FROM order_payment_sms WHERE code=l.code AND accepted) AS sms_at
  FROM order_payment_links l LEFT JOIN order_payment_checks p ON p.order_id=l.order_id AND p.bank_number=l.bank_number
  WHERE l.closed_at IS NULL AND `;
async function linkFor(db,id) {
  return (await db.query(linkQuery+'l.order_id=$1',[id])).rows[0];
}
const active=(o,l)=>matches(o,l) && l.state==='pending' && l.expires_at>Date.now() && liveForm(l.form_url,l.bank_id);

async function panel(db,o,env=process.env) {
  if (!ready(env)||!eligible(o)||o.lock_id||o.readOnly||o.stopped) return null;
  const link=await linkFor(db,o.id);
  if (!link||!matches(o,link)||terminal.includes(link.state)) return null;
  if (!origin(env)||!active(o,link)) return {sync:true,expired:link.expires_at<=Date.now()};
  return {sync:true,url:publicLink(env,link),expires:link.expires_at,smsAt:link.sms_at,
    contacts:contacts(o),message:message(env,link),code:link.code};
}

function service({db=pool,tx=inTx,env=process.env,bank=createOrderGateway(env),send=sendMessage}={}) {
  async function staff(c,req) {
    const o=await D.lockedOrder(c,req);
    check(ready(env)&&eligible(o)&&!o.stopped&&!await current(c,o.id)&&
      String(o.edit_revision)===req.body.edit_revision&&String(amount(o))===req.body.kopecks,unavailable);
    return o;
  }
  async function save(c,link,id,state) {
    const r=await c.query(`INSERT INTO order_payment_checks AS p
      (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (order_id) DO UPDATE SET bank_id=excluded.bank_id,bank_number=excluded.bank_number,
        amount_kopecks=excluded.amount_kopecks,edit_revision=excluded.edit_revision,state=excluded.state,checked_at=now()
      WHERE (p.bank_number=excluded.bank_number AND p.bank_id=excluded.bank_id AND p.state IN ('pending','review'))
        OR (p.state='expired' AND p.bank_number<>excluded.bank_number)`,
      [link.order_id,id,link.bank_number,link.edit_revision,link.amount_kopecks,state]);
    check(r.rowCount===1,unavailable);
    if (link.state!==state) await require('../adminOrderAlerts').payment(c,link.order_id);
    if (terminal.includes(state)) await c.query('UPDATE order_payment_links SET closed_at=now(),form_url=NULL WHERE code=$1',[link.code]);
  }

  async function sync(link) {
    const {bank_number:orderNumber,bank_id:orderId}=link;
    const expected={orderNumber,amount:Number(link.amount_kopecks),orderId:orderId||undefined};
    let x;
    try {
      x=await bank.call('getOrderStatusExtended',{...(orderId?{orderId}:{orderNumber}),language:'ru'});
    } catch {
      throw new PaymentError('Сбер не подтвердил статус. Повторите проверку позже.');
    }
    const result=inspectStatus(x,expected);
    const id=orderId||result.orderId;
    check(guid(id),'Требуется сверка с банком. Не создавайте повторный заказ.');
    // После полного сторно Сбер иногда сообщает одновременно списание и возврат.
    const a=x.paymentAmountInfo;
    if (x.orderStatus===3 && x.actionCode===400 && a?.paymentState==='REVERSED' &&
        x.orderNumber===orderNumber && x.amount===expected.amount && String(x.currency)==='643' &&
        a.depositedAmount===x.amount && a.refundedAmount===x.amount && !x.loyaltyOperations?.length &&
        (!x.orderId||x.orderId===id) && (!x.mdOrder||x.mdOrder===id) &&
        (!x.attributes || Array.isArray(x.attributes) && x.attributes.every(t=>t?.name!=='mdOrder'||t.value===id)))
      result.state='reversed';
    await tx(async c=>{
      await c.query('SELECT id FROM orders WHERE id=$1 FOR UPDATE',[link.order_id]);
      const latest=await linkFor(c,link.order_id);
      check(latest?.code===link.code && latest.checked_at?.getTime()===link.checked_at?.getTime(),unavailable);
      await save(c,link,id,result.state);
    });
    return result.state==='pending' && x.orderStatus===0;
  }

  async function sms(req,link) {
    const {recipient}=req.body;
    const attempt=await tx(async c=>{
      const o=await staff(c,req);
      const latest=await linkFor(c,o.id);
      check(latest?.code===link.code&&active(o,latest)&&latest.expires_at>Date.now()+60000,unavailable);
      const to=contacts(o).find(t=>t.key===recipient);
      check(to&&env.SMSC_LOGIN&&env.SMSC_PASSWORD,'Проверьте номер и подключение СМСЦ.');
      const digest=createHmac('sha256',env.SESSION_SECRET).update(to.phone).digest('hex');
      await c.query('SELECT pg_advisory_xact_lock(915347)');
      const {rows:[limits]}=await c.query(`SELECT
        count(*) FILTER(WHERE (phone_hash=$1 OR code=$2) AND requested_at>now()-interval '1 minute') AS recent,
        count(*) FILTER(WHERE phone_hash=$1 OR code=$2) AS personal,
        count(*) FILTER(WHERE actor=$3) AS staff
        FROM order_payment_sms WHERE requested_at>now()-interval '1 day'`,[digest,link.code,req.user.id]);
      check(+limits.recent===0,'Подождите минуту перед повторной отправкой.');
      check(+limits.personal<5 && +limits.staff<200,'Достигнут суточный лимит СМС со ссылками.');
      const {rows:[r]}=await c.query(`INSERT INTO order_payment_sms(code,actor,recipient,phone_hash)
        VALUES($1,$2,$3,$4) RETURNING id`,[link.code,req.user.id,recipient,digest]);
      return {to,id:r.id,o};
    });
    const sent=await send(attempt.to.phone,message(env,link)).catch(()=>false);
    const note=(sent?'СМСЦ принял СМС со ссылкой на оплату':'СМСЦ не подтвердил отправку ссылки')+
      ' · '+attempt.to.label+' · …'+attempt.to.phone.slice(-4);
    await tx(async c=>{
      await c.query('UPDATE order_payment_sms SET accepted=$2 WHERE id=$1',[attempt.id,sent]);
      await record(c,attempt.o,req.user.id,{note});
    });
    check(sent,note);
    return note;
  }

  async function execute(req) {
    const b=req.body;
    check(b.action!=='create','Новые ссылки на оплату через Сбер больше не выдаются.');
    check(['sync','sms'].includes(b.action));
    const link=await tx(async c=>{
      const o=await staff(c,req);
      const existing=await linkFor(c,o.id);
      check(existing&&matches(o,existing)&&!terminal.includes(existing.state),unavailable);
      if (b.action==='sms') check(origin(env)&&existing.code===b.code&&contacts(o).some(t=>t.key===b.recipient));
      return existing;
    });
    const canPay=await sync(link);
    if (b.action==='sms') {
      check(canPay,'Оплата по этой ссылке недоступна. СМС не отправлено.');
      return sms(req,link);
    }
    return 'Статус оплаты обновлён.';
  }

  async function customer(code,back) {
    check(ready(env)&&typeof code==='string'&&/^[a-zA-Z0-9_-]{22}$/.test(code));
    const {rows:[link]}=await db.query(linkQuery+'l.code=$1',[code]);
    check(link);
    const pending=await sync(link);
    const {rows:[o]}=await db.query(`SELECT o.*,ut.state AS exchange,p.state AS payment_state
      FROM orders o JOIN ut_orders ut ON ut.order_id=o.id
      JOIN order_payment_checks p ON p.order_id=o.id AND p.bank_number=$2 WHERE o.id=$1`,
      [link.order_id,link.bank_number]);
    check(o);
    if (o.payment_state==='paid') return {paid:true};
    if (back) return {paid:false};
    check(pending && o.payment_state==='pending' && active(o,link) && link.expires_at>Date.now());
    return {redirect:link.form_url};
  }
  return {execute,customer};
}
module.exports={panel,service};
