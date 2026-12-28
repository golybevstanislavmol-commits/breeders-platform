const D=require('./deskData');
const edit=require('./deskEdit');
const audit=require('./orderAudit');
const {checkoutConfig,checkoutRevision}=require('./services/checkoutConfig');
const {paymentOption,paymentLabel,isCustomPayment,markNewPayment}=require('./paymentMethods');
const {dueKopecks,status,unknownFee}=require('./utPaymentView');
const {Stop}=require('./onec/exchange');
const online=require('./onec/onlineEdit');
const {rub}=require('./html');

const refresh='Обновите карточку и проверьте остаток к оплате.';
function requireOrder(ok,message=refresh,code=409){
  if(!ok)throw new D.DeskError(message,code);
}

// Поступление Сбера может уже входить в сумму 1С. Не складываем их вслепую.
// Это ограничение выбора способа, а не поручение списать рассчитанную сумму.
function remaining(o,bank,proof={}){
  if(proof.unknown_refund||proof.ut_ambiguous||proof.bank_history&&!o.remote_ref||
     proof.page_ref&&proof.page_ref!==o.remote_ref)return 0;
  const total=dueKopecks(o);
  if(o.status==='cancelled'||unknownFee(o)||!Number.isSafeInteger(total)||total<=0||
     !Number.isSafeInteger(bank)||bank<0)return 0;
  let paid=0;
  if(o.remote_ref||o.ut_payment){
    const p=status({...o,payment_check:null,checkoutLink:null});
    if(!p||p.reason||o.ut_payment.closed!==false)return 0;
    paid=p.paid;
    // Фоновая проверка ссылки может опередить общий снимок взаиморасчётов.
    if(proof.ut_checked_at&&new Date(proof.ut_checked_at)>new Date(o.ut_payment.checked_at)){
      if(Number(proof.ut_total)!==total||proof.ut_paid==null)return 0;
      paid=Number(proof.ut_paid);
      if(!Number.isSafeInteger(paid)||paid<0)return 0;
    }
    // Совпадения двух сумм недостаточно. При смешанной оплате используем
    // результат сопоставления банковских операций с 1С из orderLedger.remember.
    if(bank&&paid&&(!proof.ut_checked_at||proof.ut_ambiguous!==false||bank<paid||
        Number(proof.ut_total)!==total||Number(proof.ut_paid)!==paid))return 0;
  }
  return Math.max(0,total-Math.max(paid,bank));
}

async function facts(db,id){
  // Последняя проверка банка может дублировать одну из нескольких доплат.
  const {rows:[row]}=await db.query(`SELECT ${online.history},
    coalesce((SELECT sum(l.amount_kopecks-l.refunded_kopecks) FROM order_payment_links l
      WHERE l.order_id=o.id AND l.bank_state IN ('paid','partial')),0)
    +coalesce((SELECT pc.amount_kopecks FROM order_payment_checks pc
      WHERE pc.order_id=o.id AND pc.state='paid' AND NOT EXISTS (
        SELECT FROM order_payment_links l WHERE l.order_id=o.id AND l.bank_id=pc.bank_id
          AND l.bank_state IN ('paid','partial','refunded','reversed'))),0) AS paid,
    EXISTS(SELECT FROM order_payment_checks c WHERE c.order_id=o.id AND c.state='partial'
      AND NOT EXISTS(SELECT FROM order_payment_links l WHERE l.order_id=o.id AND l.bank_id=c.bank_id
        AND l.bank_state='partial' AND l.refunded_kopecks>0 AND l.refunded_kopecks<l.amount_kopecks)) AS unknown_refund,
    p.ut_ref AS page_ref,p.ut_paid,p.ut_total,p.ut_checked_at,p.ut_ambiguous,
    (SELECT state FROM order_payment_checks WHERE order_id=o.id) AS last_state,
    (SELECT count(*) FROM order_payment_links l WHERE l.order_id=o.id AND l.closed_at IS NULL) AS active,
    (SELECT max(id) FROM order_events e WHERE e.order_id=o.id) AS latest
    FROM orders o LEFT JOIN order_payment_pages p ON p.order_id=o.id WHERE o.id=$1`,[id]);
  return row;
}

async function editor(db,o){
  if(!o.assignable||o.readOnly||o.lock_id||o.cancel_request_id||o.pending_edit||
     o.status==='cancelled'||o.exchange==='working'||o.exchange==='queued'||o.payment_choice&&!o.payment_choice.error)return null;
  if(o.exchange&&(!require('./onec/exchangeAdmin').enabled()||!o.onec_auto||!o.payment_editable||!o.dispatch||!o.remote_ref||!o.remote_version))return null;
  const bank=await facts(db,o.id);
  const due=remaining(o,Number(bank.paid),bank);
  if(!due)return null;
  const cfg=await checkoutConfig(db);
  const retry=o.payment_choice;
  const options=retry?[{key:retry.payment,label:paymentLabel(retry)}]:
    cfg.payments.filter(k=>k!==o.details?.payment).map(key=>({
      key,label:paymentOption(cfg,key)?.[0]
    })).filter(p=>p.label);
  if(!options.length)return null;
  const mode=retry?'retry':o.exchange?'sync':'local';
  // Обычный фоновый опрос с теми же суммами не отменяет выбор.
  const state=[edit.version(o),{...bank,ut_checked_at:undefined},due,mode,options,retry];
  const version=checkoutRevision(cfg,JSON.stringify(['payment',...state]));
  return {mode,version,due,options,cfg};
}

function withMethod(o,choice){
  const d={...o.details};
  for(const key of ['paymentLabel','onecPaymentForm','sberLink','sberNumberLink'])delete d[key];
  Object.assign(d,choice);
  if(d.method==='pickup'&&d.delivery_price==null)d.delivery_price=0;
  markNewPayment(d);
  const original=o.displayNotes||d.onecNotes;
  if(original){
    const {paymentNotes}=require('./onec/paymentNotes');
    d.onecNotes={...original,order:paymentNotes(original.order,o.details,d,false)};
    if(typeof original.delivery==='string')
      d.onecNotes.delivery=paymentNotes(original.delivery,o.details,d,true,dueKopecks(o)/100);
  }
  return d;
}

async function change(db,req){
  const {payment,version}=req.body;
  requireOrder(typeof payment==='string'&&typeof version==='string'&&
    Object.keys(req.body).every(k=>['token','version','payment'].includes(k)),'Проверьте способ оплаты.',400);
  const o=await D.lockedOrder(db,req);
  requireOrder(!await require('./orderEditLocks').current(db,o.id));
  if(o.remote_ref&&o.ut_payment){
    await db.query('SELECT FROM ut_payment_snapshots WHERE ref=$1 FOR SHARE',[o.remote_ref]);
    // После ожидания блокировки ещё раз читаем снимок и его актуальность.
    const {rows:[fresh]}=await db.query(`SELECT ${require('./utPaymentView').shopField}
      FROM ut_orders ut WHERE ut.order_id=$1`,[o.id]);
    o.ut_payment=fresh?.ut_payment;
  }
  const ui=await editor(db,o);
  requireOrder(ui&&ui.version===version);
  const option=ui.options.find(p=>p.key===payment);
  requireOrder(option,'Выберите доступный способ оплаты.',400);
  const actor=req.user.id;
  const choice={payment};
  if(isCustomPayment(payment))choice.paymentLabel=option.label;
  const form=ui.cfg.onecPaymentForms?.[payment];
  if(form)choice.onecPaymentForm=form;
  if(o.exchange){
    try{
      await require('./onec/paymentMethod').enqueue(db,o,actor,choice,ui.due);
    }catch(e){
      if(e instanceof Stop)throw new D.DeskError(e.message,409);
      throw e;
    }
    return 'Меняем способ оплаты.';
  }
  const details=withMethod(o,choice);
  await db.query('UPDATE orders SET details=$2,edit_revision=edit_revision+1,updated_at=now() WHERE id=$1',[o.id,details]);
  await require('./payments/orderLinks').methodChanged(db,o.id);
  const note='Изменён способ оплаты. Остаток '+rub(ui.due/100);
  await audit.record(db,o,actor,{note,changes:[{label:'Оплата',
    from:paymentLabel(o.details)||'Не указана',to:paymentLabel(details)}]});
  return note;
}
module.exports={editor,change,remaining,withMethod,facts};
