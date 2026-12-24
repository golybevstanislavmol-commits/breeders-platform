const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { checkoutAddress } = require('../public/checkoutAddress');
const { bind } = require('../public/deskAddress');

const source = readFileSync(require.resolve('../public/deliveryCheckout'), 'utf8');
const city = 'Тестовая область, г Примерск';

class Element extends EventTarget {
  value = '';
  textContent = '';
  dataset = {};
  children = [];
  classList = { remove() {} };
  setAttribute() {}
  removeAttribute() {}
  setCustomValidity() {}
  setSelectionRange() {}
  focus() {}
  closest() { return this; }
  after(node) { this.replaceChildren(node); }
  append(node) { this.children.push(node); }
  replaceChildren(...nodes) { this.children = nodes; }
  get childElementCount() { return this.children.length; }
  querySelector() { return new Element(); }
}

// Подменяем только окружение браузера и ответ подсказок. Выбор проходит
// через обработчики input и click той же формы, что и при создании заказа.
function fixture(street, { staff = true, formdata = true } = {}) {
  const inputs = Object.fromEntries(['city','street','flat','entrance','floor','intercom','addr_note']
    .map(name => [name, new Element()]));
  inputs.street.value = street;
  const document = Object.assign(new EventTarget(), { createElement: () => new Element() });
  const form = Object.assign(new Element(), {
    ownerDocument: document, elements: { namedItem: k => inputs[k] },
  });
  if (formdata) form.onformdata = null;
  const fields = checkoutAddress(form);
  const oneLine = staff ? bind(form, fields, () => {}) : undefined;
  let timer, item;
  const window = {};
  runInNewContext(source, {
    document, window, AbortController,
    setTimeout(fn) { timer = fn; return fn; }, clearTimeout() {},
    fetch: async () => ({ ok: true, json: async () => ({ suggestions: [item] }) }),
  });
  window.deliveryCheckout(form, () => {}, fields, oneLine);
  async function choose(input, value, suggestion) {
    item = { city, label: city, ...suggestion };
    document.activeElement = input;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await timer();
    const list = input.children.at(-1);
    assert.equal(list.childElementCount, 1);
    list.children[0].dispatchEvent(new Event('click'));
  }
  return { ...inputs, full: oneLine?.input, fields, choose };
}

test('В заказе менеджера выбор города без улицы сохраняет введённые улицу и дом', async () => {
  const street = 'Условная улица, 42';
  const f = fixture(street);
  await f.choose(f.city, 'Приме', { street: '' });
  assert.equal(f.city.value, 'Примерск');
  assert.equal(f.street.value, street);
  assert.deepEqual(f.fields.read(), { city, street });
});

test('Подсказка города сохраняет исходное написание дома даже при сокращённом отображении', async () => {
  const f = fixture('д. 42Б');
  assert.equal(f.street.value, '42Б');
  await f.choose(f.city, 'Приме', {});
  assert.deepEqual(f.fields.read(), { city, street: 'д. 42Б' });
});

test('Без поддержки formdata в браузере менеджера сохраняется видимый текст улицы', async () => {
  const f = fixture('Условная улица, 42', { formdata: false });
  await f.choose(f.city, 'Приме', {});
  assert.equal(f.street.value, 'Условная улица, 42');
  assert.equal(f.city.value, city);
});

test('У покупателя прежняя улица при выборе другого города очищается как раньше', async () => {
  const f = fixture('Тверская улица, 5', { staff: false });
  await f.choose(f.city, 'Приме', {});
  assert.deepEqual(f.fields.read(), { city, street: '' });
});

test('Полная подсказка в поле города заменяет прежнюю улицу вместе с домом', async () => {
  const f = fixture('Условная улица, 42');
  const street = 'Московская улица, 4';
  await f.choose(f.city, 'Примерск, Московская 4', { street, hasHouse: true });
  assert.deepEqual(f.fields.read(), { city, street });
});

test('Адрес одной строкой сначала дополняет город, затем переносит новый адрес и квартиру', async () => {
  const f = fixture('Условная улица, 42');
  await f.choose(f.full, 'Приме', { hasHouse: false });
  assert.equal(f.full.value, city + ', ');
  assert.equal(f.street.value, 'Условная улица, 42');
  const street = 'Московская улица, 4';
  await f.choose(f.full, 'Примерск, Московская 4, кв. 8', { street, hasHouse: true });
  assert.equal(f.full.value, '');
  assert.equal(f.flat.value, '8');
  assert.deepEqual(f.fields.read(), { city, street });
});
