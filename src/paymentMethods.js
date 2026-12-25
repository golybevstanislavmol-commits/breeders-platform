// В старых заказах и фильтрах доступны все сохранённые способы оплаты.
const PAYMENTS = {
  qr_cash: ['QR или наличные при получении', 'Оплатите курьеру или в пункте выдачи'],
  online: ['Оплата по ссылке', process.env.SBER_ORDER_LINKS==='1'
    ? 'Ссылка на оплату появится в заказе после согласования'
    : 'Менеджер пришлёт ссылку на оплату после подтверждения'],
  card: ['Картой при получении', 'Курьеру или в пункте выдачи'],
  cash: ['Наличными при получении', 'Подготовьте сумму без сдачи, если можно'],
  qr: ['QR при получении', 'Отсканируйте QR-код у курьера или в пункте выдачи'],
  invoice: ['По счёту для ИП / юрлица', 'Пришлём счёт с реквизитами'],
};

const checkoutPayments = ['qr_cash', 'online'];
// Тип оплаты закреплён в ключе, чтобы отключение или переименование способа
// не повлияло на инструкции курьеру, правку и отмену уже созданных заказов.
const isCustomPayment = key => typeof key === 'string' && /^custom_[rp]_[0-9a-f]{16}$/.test(key);
const onReceipt = key => ['qr_cash', 'card', 'cash', 'qr'].includes(key) ||
  (isCustomPayment(key) && key.startsWith('custom_r_'));
const requiresPaymentReview = key => ['online', 'invoice'].includes(key) ||
  (isCustomPayment(key) && !onReceipt(key));

function paymentOption(cfg, key) {
  if (Object.hasOwn(PAYMENTS, key)) return PAYMENTS[key];
  const custom = cfg.customPayments?.find(p => p.key === key);
  return custom && [custom.label, custom.hint];
}
function paymentLabel(details) {
  const key = details?.payment;
  return isCustomPayment(key) ? details.paymentLabel : PAYMENTS[key]?.[0] || key;
}
const paymentNote = (key, label) => key === 'online' ? 'По ссылке' : paymentLabel({payment:key, paymentLabel:label});

// Имена перечисления ФормыОплаты в УТ. На статус взаиморасчётов не влияют.
const onecForms = {
  Наличная: 'Наличная',
  Безналичная: 'Безналичная',
  ПлатежнаяКарта: 'Платежная карта',
  СистемаБыстрыхПлатежей: 'СБП',
  '': 'Любая',
};
const validOnecForm = value => typeof value === 'string' && Object.hasOwn(onecForms, value);
const hasSavedCustomPayment = d => isCustomPayment(d?.payment) &&
  typeof d.paymentLabel === 'string' && !!d.paymentLabel.trim();
// Публичный адрес по номеру доступен только для новых заказов с оплатой по ссылке.
function markNewPayment(details) {
  if (details.payment==='online' && process.env.SBER_ORDER_LINKS==='1') {
    details.sberLink=true;
    details.sberNumberLink=true;
  }
}
module.exports = { PAYMENTS, checkoutPayments, onReceipt, requiresPaymentReview, isCustomPayment, markNewPayment,
  paymentOption, paymentLabel, paymentNote, onecForms, validOnecForm, hasSavedCustomPayment };
