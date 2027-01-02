const {createHmac}=require('node:crypto');
const {ref}=require('../onec/identity');
const {fingerprint}=require('../onec/exchange');
const {cents}=require('../money');
const {shopField}=require('../utPaymentView');
const {liveForm}=require('./gateway');
const {amount,eligible,origin,check}=require('./orderBill');

const enabled=env=>env.SBER_ORDER_LINKS==='1' && !!(origin(env) && env.SESSION_SECRET?.trim());
const error='Обновите заказ и проверьте сумму и статус оплаты.';
const closed=['paid','refunded','reversed','partial','expired'];
const validCode=code=>typeof code==='string' && /^[a-zA-Z0-9_-]{22}$/.test(code);

async function snapshot(db,id,lock=false) {
  if (lock) await db.query('SELECT id FROM orders WHERE id=$1 FOR UPDATE',[id]);
  const {rows:[o]}=await db.query(`SELECT o.*,ut.state AS exchange,ut.job,ut.observed_version,${shopField},
      (ut.error IS NULL AND ut.updated_at BETWEEN statement_timestamp()-interval '2 minutes'
        AND statement_timestamp()) AS exchange_recent,
      (SELECT email FROM users WHERE id=o.user_id) AS buyer_email
    FROM orders o JOIN ut_orders ut ON ut.order_id=o.id WHERE o.id=$1${lock?' FOR UPDATE OF ut':''}`,[id]);
  return o;
}
async function ledger(db,id) {
  const {rows}=await db.query(`SELECT l.*,l.bank_state AS state,l.bank_checked_at AS checked_at,
    p.code AS public_code,p.by_number,p.ut_ref AS page_ref,p.ut_paid,p.ut_total,p.ut_checked_at,p.ut_ambiguous,
    (SELECT max(requested_at) FROM order_payment_sms WHERE code=l.code AND accepted) AS sms_at
    FROM order_payment_links l LEFT JOIN order_payment_pages p ON p.order_id=l.order_id
    WHERE l.order_id=$1 ORDER BY l.created_at,l.code`,[id]);
  return rows;
}
const last=async(db,id)=>(await ledger(db,id)).at(-1);

function ready(o) {
  const j=o?.job;
  return o?.details?.sberLink===true && o.payment_choice==null && eligible(o) && !o.observed_version &&
    j?.action==='poll' && j.posted && !j.closed && j.version && j.number && ref(j.ref) && j.hash===fingerprint(o) &&
    j.shipment?.paymentReady===true && !j.shipment.paymentConflict && !j.shipment.warning && !j.shipment.uncertain &&
    cents(j.doc?.СуммаДокумента)===amount(o);
}
function sameOrder(o,l) {
  return !l.method_changed && o.details?.sberLink===true && o.details.payment==='online' && !o.details.payment_review &&
    ['new','confirmed','shipped','delivered'].includes(o.status) && !o.cancel_request_id &&
    o.edit_revision===l.edit_revision && amount(o)===Number(l.total_kopecks) &&
    ref(o.job?.ref)===l.ut_ref && fingerprint(o)===l.order_hash;
}
function validateUt(p) {
  check(require('../onec/paymentRead').validSettlement(p),error);
  return p;
}
function received(row) {
  if (row.state==='paid') return Number(row.amount_kopecks);
  if (row.state==='partial' && row.refunded_kopecks>0)
    return Number(row.amount_kopecks)-Number(row.refunded_kopecks);
  return 0;
}
// При доплате одного совпадения сумм недостаточно. Платежи из УТ
// сопоставляем по банковскому идентификатору и сумме каждого поступления.
function reflected(credits,rows,utPaid) {
  if (!utPaid) return true;
  if (!Array.isArray(credits) || !credits.length) return false;
  const remaining=new Map(rows.filter(r=>r.state==='paid' && r.bank_id).map(r=>[r.bank_id,received(r)]));
  let sum=0;
  for (const c of credits) {
    const id=ref(c.bankId);
    if (!id || c.cash || !remaining.has(id) || remaining.get(id)!==c.amount) return false;
    remaining.delete(id);
    sum+=c.amount;
  }
  return sum===utPaid;
}
// A read-only bank verification may be newer than the imported capture.
// Apply a reversal only to the exact attempt, never to a replacement link.
function bankReturn(o,l) {
  const reading=o.bankOnly&&o.bankReading;
  return l?.bank_id && reading?.id===l.bank_id && ['pending','paid'].includes(l.state) &&
    ['partial','refunded','reversed'].includes(reading.state) && reading.state;
}
function balance(o,rows,fresh) {
  const l=rows.at(-1);
  const total=amount(o);
  const reading=o.bankOnly&&o.bankReading;
  const bank=rows.map(r=>reading&&r.bank_id===reading.id&&(r.state==='pending'||bankReturn(o,r))?
    received({...r,state:reading.state,refunded_kopecks:reading.refunded||0}):received(r)).filter(Boolean);
  const bankPaid=bank.reduce((sum,n)=>sum+n,0);
  const cache=!o.bankOnly&&o.ut_payment;
  const newer=cache && !cache.stale && (!l?.ut_checked_at || new Date(cache.checked_at)>l.ut_checked_at);
  const ut=o.bankOnly?null:fresh || (newer?cache:null);
  const utPaid=o.bankOnly?0:Number(ut?.paid??l?.ut_paid??0);
  const badUt=ut && (ut.closed || ut.state==='review' || Number(ut.total)!==total ||
      Number(ut.due)!==total-utPaid || !Number.isSafeInteger(utPaid) || utPaid<0);
  const ambiguous=!!(badUt || (!o.bankOnly && !fresh && l?.ut_ambiguous) ||
    bankPaid && utPaid && (fresh ? !reflected(ut.credits,rows,utPaid) :
      utPaid>bankPaid || utPaid!==Number(l?.ut_paid) && utPaid!==bankPaid));
  const paid=bankPaid || utPaid;
  const unsafe=!!(ambiguous || !Number.isSafeInteger(total) || total<=0 ||
    rows.some(r=>bankReturn(o,r) || !r.managed || !r.page_ref || r.ut_ref!==ref(o.job?.ref) || r.page_ref!==r.ut_ref ||
      r.state==='partial' || r.state==='refunded' || r.state==='reversed' && (!r.decline_attempted_at || r.paid_at) ||
      r!==l && !closed.includes(r.state)) ||
    !bankPaid && utPaid>0 && utPaid<total);
  return {total,paid,bankPaid,utPaid,due:Math.max(0,total-paid),overpaid:Math.max(0,paid-total),
    ambiguous,unsafe};
}
function pending(o,l,b) {
  return !o.linkClosed && ready(o) && sameOrder(o,l) && !b.unsafe && !l.invalidated_at && !l.failed_at &&
    b.due===Number(l.amount_kopecks) && b.paid===Number(l.credit_kopecks) && b.due>0 &&
    l.state==='pending' && !l.closed_at && l.expires_at>Date.now() && liveForm(l.form_url,l.bank_id);
}
function usable(o,l,b,env) {
  return enabled(env) && pending(o,l,b);
}
function canRenew(o,l,b,env) {
  return enabled(env) && ready(o) && sameOrder(o,l) && !b.unsafe && !l.invalidated_at &&
    l.state==='expired' && !!l.closed_at && l.expires_at<=Date.now() && b.due>0;
}
function stateFor(o,l,b,env,{report=false}={}) {
  if (o.status==='cancelled' || o.details?.payment!=='online' && !l?.method_changed) return 'cancelled';
  if (b.ambiguous || o.cancel_request_id || o.details.payment_review) return 'review';
  const returned=bankReturn(o,l);
  if (returned) return returned;
  if (l && ['partial','refunded','reversed'].includes(l.state) && b.unsafe) return l.state;
  if (b.unsafe || l?.refused) return 'review';
  if (b.overpaid) return 'overpaid';
  if (!b.due) return 'paid';
  if (o.bankOnly && o.linkClosed) return 'closed';
  if (o.bankOnly && o.bankReading?.id===l?.bank_id && o.bankReading?.state==='expired')
    return o.bankReading.state;
  if (o.payment_choice!=null || o.onec_review || o.exchange==='error' || (l?.method_changed || l?.failed_at) && !l.closed_at) return 'review';
  if (o.observed_version || o.job?.shipment?.paymentConflict) return 'updating';
  // Только для сводки банка. При коротком опросе 1С проверяем, что
  // ожиданию оплаты мешает только флаг working. Выдача ссылки и переход
  // в банк по-прежнему требуют завершённой сверки.
  if (report && o.exchange==='working' && o.exchange_recent && o.job?.action==='poll' &&
      !o.job.forceRead && l?.state==='pending' && pending({...o,exchange:'synced'},l,b)) return 'pending';
  if (!ready(o)) return 'waiting';
  if (!l) return 'registering';
  if ((report || enabled(env)) && pending(o,l,b)) return 'pending';
  if (!l.state) return Date.now()-l.created_at>60000?'review':'registering';
  if (l.state==='review' && !l.invalidated_at) return 'review';
  if (l.invalidated_at && !l.closed_at) return 'review';
  if (!sameOrder(o,l) || l.invalidated_at || l.state==='paid') return 'updating';
  if (l.state==='expired' || l.expires_at<=Date.now()) return 'expired';
  return 'review';
}
// Подтверждение привязано к показанному остатку и конкретной банковской попытке.
// По устаревшей форме нельзя перейти даже на другую попытку с прежней суммой.
function ticket(env,l,b) {
  return createHmac('sha256',env.SESSION_SECRET).update(JSON.stringify([
    'pay-order-v1',l.public_code,l.code,l.bank_id,l.order_hash,l.edit_revision,b.total,b.paid,b.due,
  ])).digest('base64url');
}
module.exports={enabled,error,closed,validCode,snapshot,ledger,last,ready,sameOrder,validateUt,received,
  reflected,balance,usable,canRenew,stateFor,ticket};
