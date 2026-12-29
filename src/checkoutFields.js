'use strict';
const {html}=require('./html');
const METHODS = { courier: 'Курьером', pickup: 'Самовывоз' };
function deliveryPrice(cfg, method, goods) {
  if (method === 'pickup') return 0;
  if (cfg.free_from != null && goods >= cfg.free_from) return 0;
  return cfg.courier_price ?? 0;
}

const ADDR_FIELDS = [['city', 'Населённый пункт', 80], ['street', 'Улица и дом', 200], ['flat', 'Кв. / офис', 20], ['entrance', 'Подъезд', 10], ['floor', 'Этаж', 10], ['intercom', 'Домофон', 20]];
function deliveryAssets(dynamic) {
  return html`<link rel="stylesheet" href="/deliveryCheckout.css?v=2">
    <script defer src="/checkoutAddress.js?v=1"></script>
    ${dynamic && html`<script defer src="/deliveryCheckout.js?v=10"></script>`}`;
}

function deliveryPanel(date = '') {
  return html`<div class="dc" data-delivery-checkout data-initial-date="${/^\d{4}-\d{2}-\d{2}$/.test(date) ? date : ''}">
    <input type="hidden" name="delivery_ticket" value="">
    <div class="dc-status" role="status" aria-live="polite">Чтобы рассчитать доставку, включите JavaScript и укажите адрес.</div>
    <div class="dc-days" role="group" aria-label="Дата доставки"></div>
    <button class="dc-retry" type="button" hidden>Обновить расчёт</button>
  </div>`;
}

module.exports={ADDR_FIELDS,METHODS,deliveryAssets,deliveryPanel,deliveryPrice};
