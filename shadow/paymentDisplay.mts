import type { BankObservation } from './paymentObservation.mts';
import type { Entry, PaymentSummary } from './staffOrder.mts';
import { readClosed } from './legacyBank.mts';
import { rub, time } from './paymentFormat.mts';

type Tone = 'ok' | 'pending' | 'warning' | 'error';
export type PaymentView = {
  label: string; tone: Tone; advice?: string; history: [string, string][];
};
export type Reading = BankObservation | {state:'unavailable';checkedAt:string};
type Settlement = { pay: string; paymentSummary?: PaymentSummary };

// Neither the site's old "paid" flag nor accounting amounts are proof of
// acquiring. The checkout code separately authorizes each actionable link.
export function bankReading(entry: Entry) {
  if (entry.origin === 'site' && entry.row) return readClosed(entry.row, entry.total);
  if (entry.origin !== 'v2') return;
  const obs = entry.bankObservation, reason = entry.paymentReason;
  if (!obs || !Number.isFinite(Date.parse(obs.checkedAt))) return;
  if (obs.state === 'paid') return reason === 'bank_paid' ? obs : undefined;
  if (obs.state === 'declined' || obs.state === 'expired' || obs.state === 'reversed')
    return reason === 'bank_expired' || reason === 'bank_review' ? obs : undefined;
  if (obs.state === 'partial' || obs.state === 'refunded') return reason === 'bank_review' ? obs : undefined;
  if (reason === 'bank_checking' || reason === 'bank_pending') return obs;
}
export function describePayment(e: Entry, settlement: Settlement, provisional: boolean) {
  const { pay, paymentSummary: summary } = settlement;
  const observed = bankReading(e);
  const records = e.origin === 'site' ? e.row?.related?.payments : undefined;
  const attempt = records?.length === 1 ? records[0] : undefined;
  const history: PaymentView['history'] = [];
  const add = (stamp: string | undefined, label: string) => {
    if (stamp && Number.isFinite(+new Date(stamp))) history.push([time(stamp) + ' МСК', label]);
  };
  add(e.date, 'Заказ создан');
  add(attempt?.created_at, 'Создана ссылка на оплату');
  add(attempt?.paid_at, 'Зарегистрировано списание по ссылке');
  add(attempt?.closed_at, attempt?.invalidated_at ? 'Ссылка отозвана и закрыта' : 'Ссылка закрыта');
  const render = (label: string, tone: Tone, advice?: string, display = label) => {
    if (observed) add(observed.checkedAt, observed.state === 'unavailable' ? 'Банк не ответил' : 'Ответ банка · ' + label);
    else if (summary?.checkedAt) add(summary.checkedAt, 'Расчёт по данным банка · ' + label);
    if (!history.length) history.push(['Оплата по ссылке', label]);
    const paymentView: PaymentView = {label, tone, history, ...(advice && {advice})};
    return {payDisplay: display, paymentView};
  };
  const wait = 'Дождитесь подтверждения банка. Повторная оплата не нужна.';
  const check = 'Уточните, прошла ли оплата другим способом. До подтверждения не оплачивайте повторно.';
  if (provisional || e.pendingPrice)
    return render('Сумма уточняется', 'pending', 'Ссылка появится после согласования суммы.');
  if (e.paymentReason === 'bank_repricing')
    return render(summary && summary.paid > 0 && summary.due > 0 ? 'Частично оплачено' : 'Обновляем заказ',
      'pending', 'Проверяем новый состав и сумму. Повторно платить пока не нужно.');
  if (e.paymentReason === 'awaiting_reconciliation') {
    if (['partial','shipped','delivered','cancelled'].includes(e.row?.order?.status ?? ''))
      return render('Ссылка не создана', 'warning');
    if (e.exchangeState === 'held' || e.exchangeState === 'review')
      return render('Ждём согласования заказа', 'pending', 'Ссылка пока недоступна.');
    return render('Готовим ссылку', 'pending', 'После подтверждения заказа и всех товаров на складе здесь появится кнопка оплаты.');
  }
  switch (observed?.state) {
    case 'declined': return render('Платёж по ссылке отклонён', 'error', 'Ссылка закрыта. ' + check);
    case 'reversed': return render('Платёж отменён банком', 'warning', 'Ссылка закрыта.');
    case 'expired': return render(e.origin === 'v2' ? 'Сессия оплаты истекла' : 'Срок ссылки истёк', 'warning');
    case 'held': return render('Деньги зарезервированы', 'pending', wait);
    case 'processing': return render('Банк обрабатывает платёж', 'pending', wait);
    case 'unavailable': return render('Нет ответа от банка', 'warning', 'Сайт повторит проверку. Не оплачивайте повторно.');
    case 'refunded': case 'partial':
      return render('Возвращено ' + rub(observed.refunded), 'warning',
        observed.state === 'partial' ? 'Банк подтвердил частичный возврат.' : 'Банк подтвердил полный возврат.');
  }
  if (summary && !summary.previous) {
    if (summary.due < 0) return render('Переплата', 'warning', 'Повторная оплата не требуется.', 'Переплата ' + rub(-summary.due));
    if (summary.paid > 0 && summary.due > 0)
      return render('Частично оплачено', 'warning', undefined, 'К доплате ' + rub(summary.due));
    if (summary.due === 0) return render('Оплачено', 'ok');
  }
  if (pay === 'Оплачен') return render('Оплачено', 'ok');
  if (pay === 'Срок оплаты истёк') return render(e.origin === 'v2' ? 'Сессия оплаты истекла' : 'Срок ссылки истёк', 'warning');
  if (['Оплата возвращена','Частичный возврат','Платёж отменён'].includes(pay)) return render(pay, 'warning');
  if (e.origin === 'archive') return render('Нет данных банка', 'warning');
  if (attempt?.invalidated_at || attempt?.closed_at || pay === 'Банк не подтвердил оплату по ссылке')
    return render('Ссылка закрыта', 'warning', check);
  if (e.paymentReason === 'bank_checking' || e.paymentReason === 'bank_check')
    return render('Ждём ответа банка', 'pending', wait);
  if (pay === 'Ожидается' || pay === 'Не оплачен') return render('Ожидает оплаты', 'pending');
  if (records && records.length > 1) return render('Несколько попыток оплаты', 'warning', check);
  if (e.origin === 'site' && !records?.length && !e.row?.related?.payment)
    return render('Нет данных о платеже', 'warning');
  return render('Банк не подтвердил оплату', 'warning', check);
}
