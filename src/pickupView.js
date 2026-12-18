const { html } = require('./html');
const { locations, describe, limits } = require('./pickup');
const style = html`<link rel="stylesheet" href="/pickup.css?v=1">`;

function settings(cfg) {
  return html`${style}
  <section id="pickup" class="pickup-settings" aria-labelledby="pickup-title">
    <h2 id="pickup-title">Самовывоз со склада</h2>
    <p class="muted small">Укажите адрес и включите выдачу в нужном городе. Скрытый склад можно заполнить заранее. Самовывоз бесплатный.</p>
    ${cfg.pickup_locations.map((p,i)=>html`<fieldset class="pickup-store" aria-label="${p.city}">
      <div class="pickup-heading">
        <b>${p.city}</b>
        <label class="pickup-toggle"><input type="checkbox" name="pickup_enabled_${i}" value="1"
          aria-label="Самовывоз · ${p.city}" ${p.enabled && 'checked'}>
          <span class="co-tgl" aria-hidden="true"></span>
          <span class="pickup-on">Включён</span><span class="pickup-off">Выключен</span>
        </label>
      </div>
      <label>Адрес склада<input name="pickup_address_${i}" maxlength="${limits.address}"
        value="${p.address}" placeholder="Улица, дом, корпус" autocomplete="off"></label>
      <div class="co-grid">
        <label>Часы выдачи<input name="pickup_hours_${i}" maxlength="${limits.hours}"
          value="${p.hours}" placeholder="Дни недели и время"></label>
        <label>Как найти склад<input name="pickup_note_${i}" maxlength="${limits.note}"
          value="${p.note}" placeholder="Въезд, проходная, ориентир"></label>
      </div>
      ${p.enabled && p.legacy && !p.address && html`<small>Пункт из прежних настроек. Проверьте адрес перед изменением.</small>`}
    </fieldset>`)}
    <button class="btn" type="submit">Сохранить настройки</button>
  </section>`;
}

function chooser(cfg,method,point,radio) {
  const active=locations(cfg);
  return html`${style}<div class="co-pickup" ${method!=='pickup' && 'hidden'}>
    <fieldset class="pickup-choice">
      <legend>Склад самовывоза</legend>
      <div class="co-opts">
        ${active.map((p,i)=>radio('point',i,point==null?active.length===1:String(point)===String(i),html`
          <b>${p.city}</b>
          ${p.address && html`<span class="pickup-address">${p.address}</span>`}
          ${p.hours && html`<span class="pickup-hours"><svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="10" cy="10" r="8"/><path d="M10 5v5l3 2"/></svg>${p.hours}</span>`}
          ${p.note && html`<span class="muted">${p.note}</span>`}`))}
      </div>
      <p class="pickup-error" id="coPickupError" role="alert" hidden>Выберите склад самовывоза</p>
      <p class="muted small">Менеджер сообщит, когда заказ можно забрать.</p>
    </fieldset>
  </div>`;
}

function summary(d) {
  const row=d.pickup_location;
  return html`${describe(d)}
    ${row?.note && html`<span class="muted o-note">${row.note}</span>`}
    ${row?.address && html`<a class="o-note small" target="_blank" rel="noopener noreferrer"
      href="https://yandex.ru/maps/?text=${encodeURIComponent(row.city+', '+row.address)}">Открыть в Яндекс Картах ↗</a>`}`;
}
module.exports={settings,chooser,summary};
