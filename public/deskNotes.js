// В форму подставляем готовый текст. Обмен не должен дописывать его заново.
(() => {
  'use strict';
  const days = 'Вс Пн Вт Ср Чт Пт Сб'.split(' ');
  const months = 'янв фев мар апр мая июн июл авг сен окт ноя дек'.split(' ');
  const join = (...parts) => parts.filter(Boolean).join(', ');
  const print = rows => Object.values(rows).filter(Boolean).join('\n');

  function templates(d) {
    const date = new Date(d.date + 'T00:00:00Z');
    const day = Number.isFinite(date.getTime())
      ? days[date.getUTCDay()] + ', ' + date.getUTCDate() + ' ' + months[date.getUTCMonth()]
      : d.dynamic ? 'По согласованию' : 'Как можно скорее';
    const when = label => 'Когда: ' + join(label, d.slot);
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
        route: !d.pickup && d.route && [d.warehouse, d.route].filter(Boolean).join(' · '),
        buyer: d.other && buyer && 'Заказчик: ' + buyer,
        payment,
        points: d.points > 0 && 'Списано баллов: ' + d.points,
        number: 'Заказ сайта № ' + (d.number || '{номер}')
      },
      delivery: {
        place, date: when(day.replace(/^[^,]+(?=,)/, wd => wd.toUpperCase())),
        recipient, payment,
        amount: d.amount != null && (collect ? 'К получению: ' : 'Сумма заказа: ') + d.amount.toLocaleString('ru-RU') + ' ₽',
        warning: payment && !collect && 'Перед выдачей проверьте оплату у менеджера. Деньги при доставке не принимайте.'
      }
    };
  }

  // Сопоставляем только целые строки из предыдущего шаблона.
  // Удалённые строки не возвращаем даже после смены способа получения.
  function merge(previous, next, value, manual) {
    if (value === print(previous) && !manual.size) return print(next);
    if (!value) return '';
    const rows = value.split('\n');
    const keys = Object.keys(next);
    const anchors = new Map();
    for (const key of keys) {
      if (manual.has(key) || !previous[key]) continue;
      const i = rows.indexOf(previous[key]);
      if (i < 0 || rows.lastIndexOf(previous[key]) !== i || anchors.has(i)) manual.add(key);
      else anchors.set(i, key);
    }
    if (!anchors.size) return value;
    const result = [];
    const additions = keys.filter(key => !previous[key] && next[key] && !manual.has(key));
    for (const [i, line] of rows.entries()) {
      if (!anchors.has(i)) { result.push(line); continue; }
      const key = anchors.get(i);
      while (additions.length && keys.indexOf(additions[0]) < keys.indexOf(key)) result.push(next[additions.shift()]);
      if (next[key]) result.push(next[key]);
    }
    return result.concat(additions.map(key => next[key])).join('\n');
  }

  function mount(form, edit) {
    const panel = form.querySelector('#df-notes');
    if (!panel) return;
    const saved = JSON.parse(panel.dataset.saved);
    const field = name => form.elements.namedItem(name);
    const val = name => field(name)?.value?.trim() || '';
    function note(name) {
      const area = field(name);
      if (!area) return;
      const restore = panel.querySelector('[data-refresh-note="' + name + '"]');
      const manual = new Set();
      const existing = edit && (name === 'onec_comment' || saved.method === 'courier');
      let previous;
      function changed() {
        restore.hidden = area.value === print(previous);
        if (restore.hidden) manual.clear();
      }
      area.addEventListener('input', changed);
      restore.addEventListener('click', () => {
        area.value = print(previous);
        area.dispatchEvent(new Event('input', {bubbles:true}));
        area.focus();
      });
      return {
        update(next) {
          const value = previous ? merge(previous, next, area.value, manual)
            : existing || area.value ? area.value : print(next);
          if (value !== area.value) area.value = value;
          previous = next;
          changed();
        },
        reset() {
          previous = undefined;
          area.value = '';
          manual.clear();
        }
      };
    }
    const order = note('onec_comment');
    const delivery = note('onec_delivery');
    return {
      reset() { order.reset(); delivery?.reset(); },
      update({pickup, keep, dynamic, calc, points, amount, address, name, phone}) {
        const point = form.querySelector('input[name=point]:checked')?.dataset;
        const payment = field('payment').selectedOptions[0];
        const route = keep ? saved : calc;
        const data = templates({
          name, phone, other: field('who')?.checked, recipient: val('r_name'), recipientPhone: val('r_phone'),
          pickup, place: point?.place, hours: point?.hours, dynamic,
          city: address?.city ?? val('city'), street: address?.street ?? val('street'),
          flat: val('flat'), entrance: val('entrance'), floor: val('floor'), intercom: val('intercom'),
          date: val('date') || (keep && saved.date), slot: keep ? saved.slot : val('slot'),
          warehouse: route?.warehouse, route: route?.route,
          payment: payment?.value && payment.textContent, onReceipt: payment?.dataset.receipt === '1',
          review: saved.review || (saved.checkPayment && saved.payment !== payment?.value),
          amount, points, number: saved.number
        });
        order.update(data.order);
        if (delivery) {
          const box = form.querySelector('#df-delivery-note');
          box.hidden = box.disabled = pickup;
          if (!pickup) delivery.update(data.delivery);
        }
      }
    };
  }
  if (typeof module !== 'undefined') module.exports = {templates, merge, print};
  else window.deskNotes = mount;
})();
