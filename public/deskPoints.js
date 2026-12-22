'use strict';

window.deskPoints = function ({form, field, el, request, totals, money}) {
  const input = el('points-input');
  const maximum = el('points-max');
  const apply = el('points-apply');
  const clear = el('points-clear');
  const retry = el('points-retry');
  const status = el('points-status');
  const used = el('points-used');
  const earn = el('points-earn');
  const fmt = n => n.toLocaleString('ru-RU');
  const plural = new Intl.PluralRules('ru-RU');
  const points = n => fmt(n) + ' ' + ({one:'балл',few:'балла'}[plural.select(n)] || 'баллов');
  let info, pending, suggested, alternative;

  async function refresh(newBuyer = false) {
    pending?.abort();
    pending = info = null;
    // Только смена покупателя сбрасывает выбор. Новый лимит требует проверки менеджером.
    if (newBuyer) input.value = '';
    const subject = field('subject').value;
    if (!subject) return totals();
    const controller = pending = new AbortController();
    const body = new URLSearchParams({token:field('token').value, subject, first_phone:field('first_phone').value});
    totals();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const data = await request('/clients?info=points', {method:'POST', body, signal:controller.signal});
      if (pending === controller && Number.isSafeInteger(data.balance) &&
          Number.isFinite(data.maxPct) && Number.isFinite(data.earnPct)) info = data;
    } catch {
      // Без подтверждённого баланса можно оформить только без списания.
    } finally {
      clearTimeout(timer);
      if (pending === controller && form.isConnected) {
        pending = null;
        totals();
      }
    }
  }

  function sync(lines, goods) {
    const panel = el('points');
    panel.hidden = !field('subject').value;
    used.hidden = earn.hidden = true;
    if (panel.hidden) return {amount:0, blocked:false};
    const raw = input.value.trim();
    const value = Number(raw);
    const valid = /^\d*$/.test(raw) && Number.isSafeInteger(value);
    const wanted = !valid || value > 0;
    const result = info && window.deskRedemption(lines || [], info, valid ? value : 0);
    const limit = result?.limit || 0;
    suggested = limit ? window.deskRedemption.suggest(lines, goods, limit) : 0;
    alternative = result?.alternative || 0;
    el('points-balance').textContent = info ? 'На балансе · ' + points(info.balance) : 'Баллы покупателя';
    status.textContent = info
      ? [info.tier && 'Уровень «' + info.tier + '»', 'До ' + fmt(info.maxPct) + '% стоимости товаров', '1 балл = 1 ₽'].filter(Boolean).join(' · ')
      : pending ? 'Проверяем баланс…' : 'Баланс недоступен. Можно оформить заказ без списания.';
    retry.hidden = !!(info || pending);
    clear.hidden = !wanted;
    el('points-controls').hidden = !wanted && !limit;
    maximum.hidden = !suggested;
    maximum.textContent = 'Максимум · ' + fmt(suggested);
    if (limit && !suggested) status.textContent += ' · До ' + points(limit) + ' с учётом округления цены за упаковку.';
    let error = '';
    if (!valid) error = 'Введите целое число баллов от нуля.';
    else if (wanted && !info) error = pending ? '' : 'Обновите баланс или отмените списание.';
    else if (wanted && !lines) error = 'Сначала проверьте товары в заказе.';
    else if (value > limit) error = 'Сейчас можно списать до ' + fmt(limit) + '. Измените сумму или отмените списание.';
    else if (wanted && !result.allowed) error = 'Эту сумму нельзя распределить по товарам с точностью до копейки. Выберите другое количество баллов.';
    input.setAttribute('aria-invalid', String(!!error));
    el('points-error').textContent = error;
    el('points-error').hidden = !error;
    apply.hidden = !alternative;
    apply.textContent = alternative ? 'Списать ' + points(alternative) : '';
    if (valid && result?.allowed && lines?.length && info.earnPct > 0) {
      earn.hidden = false;
      earn.textContent = 'Ожидается после получения · +' + points(result.earn) + ' (' +
        fmt(info.earnPct) + '%' + (info.first ? ' за первый заказ' : '') + ')';
    }
    const blocked = !!error || (wanted && !info);
    const amount = blocked ? 0 : value;
    used.hidden = !amount;
    used.querySelector('b').textContent = amount ? '−' + money(amount) : '';
    return {amount, blocked};
  }

  function choose(n) {
    input.value = n ? String(n) : '';
    input.dispatchEvent(new Event('input', {bubbles:true}));
  }
  input.addEventListener('input', totals);
  maximum.addEventListener('click', () => choose(suggested));
  apply.addEventListener('click', () => choose(alternative));
  clear.addEventListener('click', () => choose(0));
  retry.addEventListener('click', () => refresh());
  return {sync, refresh};
};
