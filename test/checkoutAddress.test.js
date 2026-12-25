const test = require('node:test');
const assert = require('node:assert/strict');
const { display, checkoutAddress } = require('../public/checkoutAddress');
const { parse, selectedAddress } = require('../public/deskAddress');
const { parseCheckout, config } = require('../src/checkout');
const { issueTicket, applyDelivery } = require('../src/delivery/ticket');

const city = 'Московская область, г Домодедово, деревня Ляхово';
const street = 'д 22';

test('Подсказка одной строкой заполняет адрес до дома и сохраняет детали из ввода', () => {
  const choice = { city: 'Москва', street: 'проспект Мира, 188Бк3', hasHouse: true };
  for (const raw of ['Москва Мира 188к3, кв. 5, под. 4, эт. 2, домофон 5К',
    'Москва Мира 188к3 кв. 5 под. 4 эт. 2 домофон 5К']) {
    assert.deepEqual(selectedAddress(raw, choice), { city: choice.city, street: choice.street,
      flat: '5', entrance: '4', floor: '2', intercom: '5К' });
  }
  assert.deepEqual(selectedAddress('Ляхово 22', { city, street, hasHouse: true }), parse(city + ', ' + street));
  assert.equal(selectedAddress('Москва, кв. 1, кв. 2', choice), null);
});

test('Неполный вариант оставляет место для продолжения ввода перед квартирой', () => {
  assert.deepEqual(selectedAddress('Моск', { city: 'Москва', hasHouse: false }), { prefix: 'Москва, ', tail: '' });
  assert.deepEqual(selectedAddress('Москва, улица 1905, кв. 9',
    { city: 'Москва', street: 'улица 1905 года', hasHouse: false }),
    { prefix: 'Москва, улица 1905 года, ', tail: ', кв. 9' });
});

test('У деревни и номера дома одинаковое сокращение, но разные поля', () => {
  for (const name of ['д Ляхово', 'д. Ляхово', 'деревня Ляхово']) {
    for (const line of ['д 22', 'д. 22', '22', 'дом 22']) {
      assert.deepEqual(display('Московская область, г Домодедово, ' + name, line), {
        place: 'деревня Ляхово', context: 'Московская область, г. Домодедово',
        line: '22', houseOnly: true,
      });
    }
  }
  assert.equal(display('г Москва', 'д. 22А, к 1').line, '22А, к 1');
  assert.equal(display('Московская область, городской округ Домодедово, деревня Ляхово', '22').context,
    'Московская область, городской округ Домодедово');
});

test('Названия улиц с числами, адреса с улицей и старые однострочные адреса остаются целыми', () => {
  for (const line of ['50 лет Октября, 22', '1-я линия, д 5', 'ул. Ленина, д. 2, к. 1', 'деревня Ляхово, д 22']) {
    assert.deepEqual(display('', line), { place: '', context: '', line, houseOnly: false });
  }
  assert.equal(display('Москва', 'Тверская улица, 5').context, '');
  assert.equal(display('Ленинградская область, г Выборг', 'Ленина, 5').place, 'Выборг');
});

function formFixture() {
  const fields = { city: new EventTarget(), street: new EventTarget() };
  const hint = {}, title = { textContent: 'Улица и дом*' };
  const form = Object.assign(new EventTarget(), {
    onformdata: null,
    ownerDocument: { createElement: () => hint },
    elements: { namedItem: k => fields[k] },
    querySelector: () => title,
  });
  Object.assign(fields.city, { value: city, after() {}, setAttribute() {} });
  fields.street.value = street;
  const view = checkoutAddress(form);
  function submit() {
    const formData = new FormData();
    for (const [k,v] of Object.entries(fields)) formData.set(k, v.value);
    form.dispatchEvent(Object.assign(new Event('formdata'), { formData }));
    return Object.fromEntries(formData);
  }
  return { fields, hint, title, view, submit };
}

test('Сокращённый адрес сохраняет исходные поля для расчёта, подписи, заказа и адресной книги', () => {
  const { fields, title, view, submit } = formFixture();
  assert.equal(fields.city.value, 'деревня Ляхово');
  assert.equal(fields.street.value, '22');
  assert.equal(title.textContent, 'Дом*');
  assert.deepEqual(view.read(), { city, street });
  const cfg = { ...config(), delivery: { enabled: true, revision: 'r', zones: [] } };
  const body = { ...submit(), addr: 'new', method: 'courier', payment: 'qr_cash',
    delivery_ticket: issueTicket(100, 'r', view.read(), 300, '') };
  const { details, addrOp, errors } = parseCheckout(body, cfg, { name: 'Тест', phone: '70000000000' }, []);
  assert.deepEqual(errors, []);
  assert.equal(details.address, city + ', ' + street);
  assert.equal(addrOp.a.city, city);
  assert.equal(addrOp.a.street, street);
  assert.equal(applyDelivery(cfg, details, body, 300, 100), undefined);
});

test('Смена дома сохраняет округ, смена населённого пункта и смена записи сбрасывают его', () => {
  const { fields, view, submit, hint, title } = formFixture();
  fields.street.value = '23';
  fields.street.dispatchEvent(new Event('input'));
  assert.deepEqual(submit(), { city, street: '23' });
  fields.city.value = 'Калуга';
  fields.city.dispatchEvent(new Event('input'));
  assert.equal(hint.hidden, true);
  assert.equal(submit().city, 'Калуга');
  fields.city.value = 'деревня Ляхово';
  assert.equal(view.read().city, 'деревня Ляхово');
  view.load('Москва', 'Тверская улица, 5');
  assert.equal(title.textContent, 'Улица и дом*');
  assert.equal(hint.hidden, true);
  assert.deepEqual(submit(), { city: 'Москва', street: 'Тверская улица, 5' });
  view.load('', '');
  assert.deepEqual(submit(), { city: '', street: '' });
});
