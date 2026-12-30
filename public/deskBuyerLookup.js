'use strict';

window.deskBuyerLookup = function ({form, field, el, request, selectClient, clientInfo, totals}) {
  const phone = field('phone');
  const panel = el('buyer-lookup');
  let pending, timer, conflict;

  function reset() {
    clearTimeout(timer);
    pending?.abort();
    pending = conflict = null;
    panel.hidden = true;
    panel.replaceChildren();
  }
  const active = value => form.isConnected && field('subject').value === 'new' && phone.value.trim() === value;
  const blocked = () => !!conflict && active(conflict);

  async function check() {
    reset();
    const value = phone.value.trim();
    if (!active(value) || !window.deskBuyerLookup.isPhone(value)) return;
    const controller = pending = new AbortController();
    const current = () => pending === controller && active(value);
    const body = new URLSearchParams({phone:value, token:field('token').value});
    try {
      const data = await request('/clients?info=phone', {method:'POST', body, signal:controller.signal});
      if (!current() || !data.conflict) return;
      conflict = value;
      panel.textContent = data.items.length
        ? 'Этот номер уже есть в базе. Выберите покупателя, чтобы продолжить с теми же товарами и доставкой.'
        : window.deskBuyerLookup.unavailable;
      for (const c of data.items) {
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.className = 'df-match';
        const action = document.createElement('span');
        action.textContent = 'Выбрать для заказа';
        choice.append(...clientInfo(c), action);
        choice.addEventListener('click', () => {
          if (current() && !form.inert) selectClient(c, true);
        });
        panel.append(choice);
      }
    } catch {
      if (!current()) return;
      // Сохранение повторяет проверку внутри транзакции.
      panel.textContent = 'Не удалось проверить телефон. Проверим ещё раз при создании заказа.';
    } finally {
      if (current()) {
        panel.hidden = !panel.textContent;
        totals();
      }
    }
  }
  phone.addEventListener('input', () => {
    reset();
    if (field('subject').value === 'new' && window.deskBuyerLookup.isPhone(phone.value))
      timer = setTimeout(check, 300);
  });
  return {reset, check, blocked};
};

window.deskBuyerLookup.isPhone = value => window.deskPhone ? !!window.deskPhone.normalize(value)
  : /^[+\d\s().\p{Pd}\u2212\u00ad\u200b-\u200f\u2060]+$/u.test(value)
  && /^[78]?\d{10}$/.test(value.replace(/\D/g, ''));
window.deskBuyerLookup.unavailable = 'Номер уже есть в базе, но доступной карточки для заказа нет. Проверьте номер или обратитесь к администратору.';
