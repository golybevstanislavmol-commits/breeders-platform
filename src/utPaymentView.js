const { html, rub } = require('./html');
const { cents } = require('./money');

// Only project a snapshot for a document already visible to the staff member.
// The subquery uses the primary key and has no effect on row counts or locks.
const shopRef = `CASE WHEN ut.job->>'ref' ~* '^[a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12}$'
  THEN (ut.job->>'ref')::uuid END`;
// Если ночной обмен перестал работать, не показываем старые оплаты как актуальные.
const staleSql = p => `(${p}.stale OR now()>${p}.next_check+interval '15 minutes' OR
  (${p}.next_check='infinity' AND now()>greatest(${p}.checked_at,
    (SELECT last_scan FROM ut_payment_sync WHERE singleton))+interval '36 hours'))`;
const snapshotField = ref => `(SELECT jsonb_build_object(
    'state',p.state,'total',p.total::text,'paid',p.paid::text,'due',p.due::text,
    'checked_at',p.checked_at,'stale',${staleSql('p')},'closed',p.closed)
  FROM ut_payment_snapshots p WHERE p.ref=${ref}) AS ut_payment`;
const shopField = snapshotField(shopRef);

const dueKopecks = o => cents(o.total) - o.points_used*100 + cents(o.details?.delivery_price||0);
const unknownFee = o => o.details?.method==='courier' && o.details.delivery_price==null;
const labels = {
  paid:['Оплачен','paid'], unpaid:['Не оплачен','neutral'],
  partial:['Оплачен частично','pending'], extra:['Переплата','pending'],
  review:['Требуется сверка','pending'],
};
const fmt = new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',
  month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
const kopecks = n => (typeof n==='number' || typeof n==='string' && /^-?\d+$/.test(n))
  && Number.isSafeInteger(Number(n)) ? Number(n) : NaN;

function status(o,{archive=false}={}) {
  const p=o.ut_payment;
  if (!p) return null;
  const total=kopecks(p.total), paid=kopecks(p.paid), due=kopecks(p.due);
  const date=p.checked_at && new Date(p.checked_at);
  const stamp=date && Number.isFinite(date.getTime()) ? fmt.format(date)+' МСК' : '';
  // The mixed client history projects method and fee as separate columns.
  const order=o.details ? o : {...o,details:{method:o.method,delivery_price:o.fee}};
  const expected=archive ? cents(o.total) : dueKopecks(order);
  const fee=order.details.delivery_price;
  const uncertain=archive
    ? !o.posted || /отмен|отказ|аннулир/i.test(o.status) || !/^(?:rub|руб\.?|(?:российский )?рубль|₽)$/i.test(o.currency?.trim())
    : unknownFee(order) || fee!=null && !/^\d{1,12}(?:\.\d{1,2})?$/.test(fee);
  const state=paid===0?'unpaid':due===0?'paid':due<0?'extra':'partial';
  const link=o.checkoutLink;
  const managed=o.details?.sberLink===true && !o.details.payment_review && o.details.payment==='online';
  // После доплаты последняя банковская операция покрывает только часть заказа.
  const aggregate=managed && link?.total===expected && Number.isSafeInteger(link.bankPaid) && link.bankPaid>=0;
  let reason='', awaiting=false;
  if (p.stale!==false || !stamp) reason='Данные устарели';
  else if (uncertain || !(total>0)) reason='Сумма заказа не подтверждена';
  else if (total!==expected) reason='Сумма заказа отличается от суммы в 1С';
  else if (!(paid>=0) || total-paid!==due || p.state!==state) reason='Платёж не подтверждён';
  else if (!archive && due>0 && aggregate && link.bankPaid>paid) {
    awaiting=true;
    reason=link.bankPaid>=expected ? 'Банк подтвердил оплату. Ждём отражения в 1С. Повторно деньги не принимайте.'
      :'Банк подтвердил '+rub(link.bankPaid/100)+'. Ждём отражения в 1С. Не принимайте эту сумму повторно.';
  } else if (!archive && due>0 && !aggregate && o.payment_check?.state==='paid') {
    // Разводим статусы банка и 1С на экране. Для отмены расхождение остаётся блокирующим.
    awaiting=managed && o.payment_check.revision===o.edit_revision && o.payment_check.amount===expected;
    reason=awaiting?'Банк подтвердил оплату. Ждём отражения в 1С. Повторно деньги не принимайте.'
      :'Банк подтвердил оплату. Проверьте расхождение с 1С до получения денег.';
  }
  const [label,tone]=labels[reason && !awaiting?'review':state];
  return {label,tone,stamp,reason,paid,due,awaiting};
}

function badge(o) {
  const p=status(o);
  return p && html`<span class="ds-state ds-payment-${p.tone}">1С · ${p.label}</span>`;
}

function render(o,{archive=false,detail=false}={}) {
  const p=status(o,{archive});
  if (!p) return '';
  if (!detail && p.awaiting && kopecks(o.sber_paid)===p.paid+p.due) {
    return html`<small><strong class="ds-payment-paid">Сбер · Оплачено</strong><br>Ждём отражения в 1С</small>`;
  }
  const label=html`<strong class="ds-payment-${p.tone}">1С · ${p.label}</strong>`;
  const time=p.stamp || 'Время сверки неизвестно';
  if (!detail) return html`<small>${label}${p.reason && html`<br>${time}`}</small>`;
  return html`<div>${label}
    <small>${p.reason || 'Оплачено '+rub(p.paid/100)+' · '+(p.due<0?'Переплата ':'Остаток ')+rub(Math.abs(p.due)/100)}</small>
    <small>${p.stamp?'Сверка с 1С · ':''}${time}</small></div>`;
}

module.exports={shopRef,staleSql,snapshotField,shopField,dueKopecks,unknownFee,status,badge,render};
