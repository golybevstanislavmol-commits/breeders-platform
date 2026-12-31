'use strict';

const {readFileSync}=require('node:fs');
const {html}=require('../src/html');
const checkoutForm=require('../src/checkout');
const pickup=require('../src/pickup');
const pickupView=require('../src/pickupView');

const assets=new Map([
  ['/pickup.css',{type:'text/css',body:readFileSync(require.resolve('../public/pickup.css'))}],
  ['/logisticsPickup.css',{type:'text/css',body:readFileSync(require.resolve('./logisticsPickup.css'))}]
]);

// Keep existing positions (including legacy points) stable in the form. Some
// imported settings contain only the active locations, or an empty list.
function settings(checkout){
  const cfg=checkoutForm.config(JSON.stringify(checkout));
  if(Array.isArray(checkout?.pickup_locations)){
    for(const blank of checkoutForm.config().pickup_locations){
      if(!cfg.pickup_locations.some(row=>row.point===blank.point||row.city===blank.city))
        cfg.pickup_locations.push(blank);
    }
  }
  return cfg;
}

const courierFields=['courier_price','free_from','courier_note','slots','days'];
const invalid='Форма изменилась. Обновите страницу и проверьте настройки.';

function update(checkout,b){
  const cfg=settings(checkout);
  // The HTTP handler checks the token and compares revision inside its write
  // transaction. Never accept product, payment or warehouse keys from the form.
  const allowed=new Set(['token','revision','courier',...courierFields]);
  cfg.pickup_locations.forEach((_,i)=>{
    for(const key of ['enabled',...Object.keys(pickup.limits)])allowed.add('pickup_'+key+'_'+i);
  });
  if(!b||Object.entries(b).some(([key,value])=>!allowed.has(key)||typeof value!=='string'||
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(value)||
    (key==='courier'||key.startsWith('pickup_enabled_'))&&value!=='1'))throw Error(invalid);
  for(const key of courierFields)if(!Object.hasOwn(b,key))throw Error(invalid);
  for(const key of ['courier_price','free_from']){
    if(!/^\d{0,10}$/.test(b[key]))throw Error('Укажите суммы в целых рублях от 0 до 9 999 999 999 или оставьте поля пустыми.');
  }
  if(!/^\d{1,2}$/.test(b.days)||Number(b.days)>14)throw Error('Укажите число дней от 0 до 14.');
  if(b.courier_note.length>300)throw Error('Сократите подсказку под адресом до 300 символов.');
  const lines=b.slots.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if(lines.length>30||lines.some(s=>s.length>40))throw Error('Укажите до 30 интервалов, по одному в строке до 40 символов.');
  const {errors,values}=pickup.fromForm(cfg,b);
  if(errors.length)throw Error(errors.join(' '));
  // configFromForm also returns payment defaults. Use only its courier fields.
  const {courier,courier_price,free_from,courier_note,days,slots}=checkoutForm.configFromForm(b);
  return {...checkout,...values,courier,courier_price,free_from,courier_note,days,slots};
}

function render({token,checkout,zones,revision,error,values}){
  const cfg=settings(checkout);
  const courier=values?values.courier==='1':cfg.courier;
  const field=key=>values?.[key]??(key==='slots'?cfg.slots.join('\n'):cfg[key]);
  if(values)cfg.pickup_locations.forEach((row,i)=>{
    row.enabled=values['pickup_enabled_'+i]==='1';
    for(const key of Object.keys(pickup.limits))row[key]=values['pickup_'+key+'_'+i]??row[key];
  });
  const routed=zones?.enabled;
  return String(html`<link rel="stylesheet" href="/logisticsPickup.css?v=1">
    <section class="ll-pickup">
      <h1>Курьер и самовывоз</h1>
      ${error&&html`<p role="alert">${error}</p>`}
      <form class="co-admin" action="/admin/checkout" method="post">
        <input type="hidden" name="token" value="${token}">
        <input type="hidden" name="revision" value="${revision}">
        <section class="panel ll-courier" aria-labelledby="courier-title">
          <div class="pickup-heading">
            <h2 id="courier-title">Доставка курьером</h2>
            <label class="pickup-toggle"><input type="checkbox" name="courier" value="1" aria-label="Доставка курьером" ${courier&&'checked'}>
              <span class="co-tgl" aria-hidden="true"></span>
              <span class="pickup-on">Включена</span><span class="pickup-off">Выключена</span>
            </label>
          </div>
          <label>Подсказка под адресом<input name="courier_note" maxlength="300" value="${field('courier_note')}" placeholder="Что важно знать покупателю"></label>
          ${routed&&html`<p>Стоимость и даты определяются по маршруту. Общие условия начнут действовать, если отключить расчёт по зонам.</p>`}
          <details ${(!routed||error)&&'open'}>
            <summary>Общие условия доставки</summary>
            <div class="co-grid">
              <label>Стоимость, ₽<input type="number" inputmode="numeric" name="courier_price" min="0" max="9999999999" value="${field('courier_price')}">
                <small>Оставьте пустым или укажите 0 для бесплатной доставки.</small></label>
              <label>Бесплатно от суммы, ₽<input type="number" inputmode="numeric" name="free_from" min="0" max="9999999999" value="${field('free_from')}">
                <small>Без порога оставьте поле пустым.</small></label>
              <label>Интервалы доставки<textarea name="slots" rows="4">${field('slots')}</textarea>
                <small>По одному в строке. До 30 интервалов по 40 символов.</small></label>
              <label>На сколько дней вперёд можно выбрать дату
                <input name="days" type="number" inputmode="numeric" min="0" max="14" required value="${field('days')}">
                <small>От 1 до 14 дней с завтрашнего дня по Москве. Укажите 0, чтобы скрыть выбор даты у покупателя.</small></label>
            </div>
          </details>
        </section>
        ${pickupView.settings(cfg)}
      </form>
    </section>`);
}

module.exports={render,update,assets};
