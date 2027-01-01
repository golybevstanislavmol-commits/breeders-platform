export type Lines = Record<string, string | false | undefined>;
export type TemplateData = {
  pickup: boolean; dynamic: boolean; points: number; other: boolean;
  name: string | undefined; phone: string | undefined; recipient: string; recipientPhone: string;
  city: string; street: string; flat: string; entrance: string; floor: string; intercom: string;
  place: string | undefined; hours: string | undefined;
  date: string | undefined; slot: string | undefined; number: string | undefined;
  payment: string | undefined; onReceipt: boolean; review: boolean;
};

const days = 'Вс Пн Вт Ср Чт Пт Сб'.split(' ');
const months = 'янв фев мар апр мая июн июл авг сен окт ноя дек'.split(' ');
const join = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(', ');
export const print = (rows: Lines) => Object.values(rows).filter(Boolean).join('\n');

export function templates(d: TemplateData): { order: Lines; delivery: Lines } {
  const date = new Date(d.date + 'T00:00:00Z');
  const day = Number.isFinite(date.getTime())
    ? days[date.getUTCDay()] + ', ' + date.getUTCDate() + ' ' + months[date.getUTCMonth()]
    : d.dynamic ? 'По согласованию' : 'Как можно скорее';
  const when = (label: string) => 'Когда: ' + join(label, d.slot);
  const address = join(d.city, d.street, d.flat && 'кв. ' + d.flat, d.entrance && 'подъезд ' + d.entrance,
    d.floor && 'этаж ' + d.floor, d.intercom && 'домофон ' + d.intercom);
  const place = d.pickup ? ['Самовывоз', d.place, d.hours].filter(Boolean).join(' · ')
    : address && 'Курьером · ' + address;
  const buyer = join(d.name, d.phone);
  const recipient = d.other ? join(d.recipient, d.recipientPhone) : buyer;
  const payment = d.payment && 'Оплата: ' + d.payment;
  const collect = d.onReceipt && !d.review;
  return {
    order: {
      recipient: recipient && 'Получатель: ' + recipient + (d.other ? ' (заказ не себе)' : ''),
      place,
      date: !d.pickup && when(day),
      buyer: d.other && buyer && 'Заказчик: ' + buyer,
      payment,
      points: d.points > 0 && 'Списано баллов: ' + d.points,
      number: 'Заказ сайта № ' + (d.number || '{номер}')
    },
    delivery: {
      place, date: when(day.replace(/^[^,]+(?=,)/, wd => wd.toUpperCase())),
      recipient, payment,
      warning: payment && !collect && 'Перед выдачей проверьте оплату у менеджера. Деньги при доставке не принимайте.'
    }
  };
}

// Сопоставляем только целые строки из предыдущего шаблона.
// Удалённые строки не возвращаем даже после смены способа получения.
export function merge(previous: Lines, next: Lines, value: string, manual: Set<string>) {
  if (value === print(previous) && !manual.size) return print(next);
  if (!value) return '';
  const rows = value.split('\n');
  const keys = Object.keys(next);
  const anchors = new Map<number, string>();
  for (const key of keys) {
    const line = previous[key];
    if (manual.has(key) || !line) continue;
    const i = rows.indexOf(line);
    if (i < 0 || rows.lastIndexOf(line) !== i || anchors.has(i)) manual.add(key);
    else anchors.set(i, key);
  }
  if (!anchors.size) return value;
  const result: string[] = [];
  const additions = keys.filter(key => !previous[key] && next[key] && !manual.has(key));
  const append = (key: string) => {
    const line = next[key];
    if (line) result.push(line);
  };
  for (const [i, line] of rows.entries()) {
    const key = anchors.get(i);
    if (!key) { result.push(line); continue; }
    while (additions.length && keys.indexOf(additions[0]!) < keys.indexOf(key)) append(additions.shift()!);
    append(key);
  }
  additions.forEach(append);
  return result.join('\n');
}
