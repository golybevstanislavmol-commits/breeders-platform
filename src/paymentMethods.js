// В старых заказах и фильтрах доступны все сохранённые способы оплаты.
const PAYMENTS = {
  qr_cash: ['QR или наличные при получении', 'Оплатите курьеру или в пункте выдачи'],
  online: ['Оплата по ссылке', 'Менеджер пришлёт ссылку на оплату после подтверждения'],
  card: ['Картой при получении', 'Курьеру или в пункте выдачи'],
  cash: ['Наличными при получении', 'Подготовьте сумму без сдачи, если можно'],
  qr: ['QR при получении', 'Отсканируйте QR-код у курьера или в пункте выдачи'],
  invoice: ['По счёту для ИП / юрлица', 'Пришлём счёт с реквизитами'],
};

const checkoutPayments = ['qr_cash', 'online'];
const onReceipt = method => ['qr_cash', 'card', 'cash', 'qr'].includes(method);
const paymentNote = key => key === 'online' ? 'По ссылке' : PAYMENTS[key]?.[0] || key;

// Имена перечисления ФормыОплаты в УТ. На статус взаиморасчётов не влияют.
const onecForms = {
  '': 'Не заполнять',
  Наличная: 'Наличная',
  Безналичная: 'Безналичная',
  СистемаБыстрыхПлатежей: 'СБП',
  ПлатежнаяКарта: 'Платёжная карта',
  БонусныеБаллы: 'Бонусные баллы',
  Взаимозачет: 'Взаимозачёт',
  ПодарочныйСертификат: 'Подарочный сертификат',
};
const validOnecForm = value => typeof value === 'string' && Object.hasOwn(onecForms, value);

function paymentForms(stored, body, errors) {
  return Object.fromEntries(checkoutPayments.map(key => {
    const current = validOnecForm(stored?.[key]) ? stored[key] : '';
    const value = body?.['onec_form_' + key];
    if (value === undefined) return [key, current];
    if (validOnecForm(value)) return [key, value];
    errors.push(`Выберите форму оплаты в 1С для способа «${PAYMENTS[key][0]}».`);
    return [key, current];
  }));
}

module.exports = { PAYMENTS, checkoutPayments, onReceipt, paymentNote, onecForms, paymentForms, validOnecForm };
