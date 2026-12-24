const payment = require('./utPaymentView');
const {cents} = require('./money');
const {onReceipt} = require('./paymentMethods');
const {ref} = require('./onec/identity');
const audit = require('./orderAudit');

// Ссылка может существовать до получения первого ответа банка.
const bankFields = `EXISTS(SELECT FROM order_payment_links l
    WHERE l.order_id=o.id AND l.closed_at IS NULL) AS open_link,
  (SELECT jsonb_build_object('state',p.state,'checkedAt',p.checked_at,
      'revision',p.edit_revision,'amount',p.amount_kopecks)
    FROM order_payment_checks p WHERE p.order_id=o.id) AS payment_check`;

function bankReason(o) {
  if (o.details?.payment_review) return 'Менялся способ оплаты.';
  if (o.open_link) return 'Есть незакрытая платёжная ссылка.';
  const p=o.payment_check;
  if (p && !(p.state==='expired' && o.details?.payment==='online' &&
      p.revision===o.edit_revision && p.amount===payment.dueKopecks(o)))
    return 'Нужно сверить платёж с банком.';
  return '';
}

// Снимок нужен для выбора действия в форме. Разрешение на запись в УТ
// даёт только повторное чтение расчётов в момент обработки отмены.
function reason(o,adminList=false) {
  if (o.cancel_request_id) return 'Уже есть запрос на отмену.';
  const bank=bankReason(o);
  if (bank) return bank;
  if (!o.exchange) {
    if (o.points_used) return 'Возврат баллов требует проверки без привязки к 1С.';
    // Старые заказы без способа оплаты может закрыть администратор.
    if (adminList && !o.details?.payment) return '';
    return onReceipt(o.details?.payment) ? '' : 'Нет подтверждения об отсутствии оплаты в 1С.';
  }
  const p=payment.status(o);
  if (!p || p.reason || o.ut_payment.closed) return 'Нет актуального подтверждения об отсутствии оплаты в 1С.';
  return p.paid===0 ? '' : 'В 1С есть оплата по заказу.';
}

// Вызывается повторно после блокировки заказа. Данные из формы не используются.
async function currentReason(db,o,adminList=false) {
  const {rows:[row]}=await db.query(`SELECT ut.state AS exchange,${payment.shopField},${bankFields}
    FROM orders o LEFT JOIN ut_orders ut ON ut.order_id=o.id WHERE o.id=$1`,[o.id]);
  return reason({...o,...row},adminList);
}

async function verify(db,o,job,read=require('./onec/paymentRead').readPayments) {
  const id=ref(job.ref), expected=payment.dueKopecks(o);
  if (id && Number.isSafeInteger(expected) && expected>0 && !payment.unknownFee(o) &&
      expected===cents(job.doc.СуммаДокумента)) {
    const p=(await read([id])).get(id);
    if (p?.state==='unpaid' && p.closed===false && !p.reason && p.paid===0 &&
        p.total===expected && p.due===expected) {
      const {rows:[bank]}=await db.query(`SELECT ${bankFields} FROM orders o WHERE o.id=$1`,[o.id]);
      return !!bank && !bankReason({...o,...bank});
    }
  }
  return false;
}

async function request(db,o,actor,note) {
  const event=await audit.record(db,o,actor,{action:'request_cancel',note:'Запрос на отмену · '+note});
  await db.query('UPDATE orders SET cancel_request_id=$2 WHERE id=$1',[o.id,event.id]);
}

module.exports={bankFields,reason,currentReason,verify,request};
