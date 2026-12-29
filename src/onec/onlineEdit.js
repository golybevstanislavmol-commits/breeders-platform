const payment=require('../utPaymentView');
const {cents}=require('../money');
const {ref}=require('./identity');
const {readPayments,validSettlement}=require('./paymentRead');

// Закрытая попытка (в том числе отказ банка) тоже требует сверки. Страница
// /p/номер доступна раньше регистрации в банке и сама по себе не блокирует правку.
const history=`(EXISTS(SELECT FROM order_payment_links l WHERE l.order_id=o.id)
  OR EXISTS(SELECT FROM order_payment_checks c WHERE c.order_id=o.id)) AS bank_history`;
const fields=`${payment.shopField},${history},
  CASE WHEN o.details->>'payment'='online' AND ut.observed_version IS NULL
    AND ut.job->>'dispatch'='true' AND ut.job->>'closed' IS DISTINCT FROM 'true'
    AND ut.job->>'forceRead' IS NULL THEN jsonb_build_object(
      'invoice',ut.job->'invoice','total',coalesce(ut.job->'prior'->'СуммаДокумента',ut.job->'doc'->'СуммаДокумента'))
    END AS online_document`;
const unclear='Изменение заказа доступно после сверки оплаты с 1С.';
const bank='Банковская операция уже зарегистрирована или требует проверки. Обратитесь к администратору.';

function reason(o){
 const d=o.details,s=o.remote_shipment;
 if(d?.payment!=='online'||d.sberLink!==true||d.payment_review||d.delivery_price!==0)
  return 'Сначала согласуйте изменение оплаты с администратором.';
 if(o.bank_history!==false||o.open_link||o.payment_check)return bank;
 if(o.warehouse_status||o.delivery_status||s&&(s.uncertain||s.warning||s.orders?.length||s.stage||s.paymentReady||s.paymentConflict))
  return 'Изменение заказа приостановлено до сверки отгрузки и счёта 1С.';
 const p=payment.status(o),doc=o.online_document,bill=doc?.invoice;
 if(!bill?.posted||bill.annulled||!ref(bill.ref)||payment.dueKopecks(o)!==cents(doc.total)||
    !p||p.reason||o.ut_payment.closed!==false)return unclear;
 return p.paid===0?'':'В 1С уже есть оплата. Изменение заказа недоступно.';
}

// В рабочем месте уже заблокированы заказ и задание обмена. При выдаче
// ссылок Сбер блокирует их в том же порядке и требует synced + poll.
async function currentReason(db,o,job,revision){
 const before=o.details,after=revision.details||before;
 if(!['payment','sberLink','sberNumberLink','onecPaymentForm'].every(key=>before[key]===after[key])||
    after.payment_review||after.delivery_price!==0)return 'В заказе с оплатой по ссылке нельзя менять условия оплаты.';
 if(!job.map?.retail||job.warehouse!=='clear'||o.cancel_request_id||!o.onec_auto)return unclear;
 const {rows:[row]}=await db.query(`SELECT ${fields} FROM orders o JOIN ut_orders ut ON ut.order_id=o.id
  WHERE o.id=$1 AND ut.job->>'ref'=$2 AND ut.job->>'version'=$3`,[o.id,job.ref,job.version]);
 return row?reason({...o,...row,remote_shipment:job.shipment}):unclear;
}

// Перед записью заново читаем взаиморасчёты УТ. Снимок из карточки
// для этого недостаточен. После сетевого запроса повторно проверяем банк.
async function verify(db,o,job,expected,read=readPayments){
 const key=ref(job.ref);
 if(!key)return false;
 const p=(await read([key])).get(key);
 if(!validSettlement(p)||p.closed||p.paid!==0||p.total!==cents(expected))return false;
 const {rows:[row]}=await db.query(`SELECT ${fields} FROM orders o JOIN ut_orders ut ON ut.order_id=o.id
  WHERE o.id=$1 AND ut.state='working' AND ut.job->>'ref'=$2 AND ut.observed_version IS NULL
   AND o.edit_revision=$3 AND o.cancel_request_id IS NULL AND o.status IN ('new','confirmed')
   AND o.warehouse_status IS NULL AND o.delivery_status IS NULL`,[o.id,job.ref,o.edit_revision]);
 if(row?.bank_history!==false)return false;
 // После принятого PATCH прежний снимок может относиться к старой сумме.
 // Для завершения счёта в этом случае нужна свежая сверка по новой сумме.
 return !!(job.editAttempted||job.orderCheckpoint)||!reason({...o,...row,remote_shipment:job.shipment});
}

module.exports={history,fields,reason,currentReason,verify};
