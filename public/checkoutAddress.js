// В форме показываем сам населённый пункт, а для расчёта и заказа сохраняем
// исходные область, округ и написание дома. В старых адресах улицы может не быть.
(function () {
  'use strict';
  const house = /^(?:(?:дом|д)\.?\s*|№\s*)?(\d+[а-яёa-z]?(?:[/-]\d+[а-яёa-z]?)?(?:,?\s*(?:к(?:орп(?:ус)?)?|стр(?:оение)?|лит(?:ера)?)\.?\s*(?:\d+[а-яёa-z]?|[а-яёa-z])){0,3})$/i;
  const administrative = /(?:^|[\s,])(?:обл(?:асть)?|край|респ(?:ублика)?|район|р-н|округ|г\.?\s?о|м\.?\s?о|ао)\.?(?:[\s,]|$)/i;
  const locality = /^(?:город|г|деревня|дер|д|пос[её]лок|пгт|пос|п|село|с|станица|ст-ца|хутор|х)\.?\s+[а-яё]/i;
  function display(city, street) {
    let place = city, context = '';
    const comma = city.lastIndexOf(',');
    if (comma > 0) {
      const prefix = city.slice(0, comma).trim(), leaf = city.slice(comma + 1).trim();
      if (leaf && (locality.test(leaf) || administrative.test(prefix))) {
        place = leaf;
        context = prefix.replace(/(^|,\s*)г\s+(?!о\.?\s)/gi, '$1г. ');
      }
    }
    place = place.replace(/^(?:г|город)\.?\s+(?!о\.?\s)(?=[а-яё])/i, '')
      .replace(/^(?:д|дер)\.?\s+(?=[а-яё])/i, 'деревня ')
      .replace(/^с\.?\s+(?=[а-яё])/i, 'село ')
      .replace(/^(?:п|пос)\.?\s+(?=[а-яё])/i, 'посёлок ');
    const number = house.exec(street)?.[1];
    return { place, context, line: number || street, houseOnly: !!number };
  }

  function checkoutAddress(form) {
    const city = form.elements.namedItem('city'), street = form.elements.namedItem('street');
    const title = form.querySelector('[data-street-title]');
    if (!city || !street || !title || !('onformdata' in form)) return;
    const normal = title.textContent;
    const hint = form.ownerDocument.createElement('small');
    hint.className = 'dc-locality';
    hint.id = 'dc-locality';
    city.after(hint);
    city.setAttribute('aria-describedby', hint.id);
    let originalCity, originalStreet, shown;
    function render() {
      hint.textContent = shown.context;
      hint.hidden = !shown.context;
      title.textContent = house.test(street.value.trim()) ? (normal.endsWith('*') ? 'Дом*' : 'Дом') : normal;
    }
    function load(fullCity = city.value, fullStreet = street.value) {
      originalCity = fullCity.trim();
      originalStreet = fullStreet.trim();
      shown = display(originalCity, originalStreet);
      city.value = shown.place;
      street.value = shown.line;
      render();
    }
    function read() {
      // Не добавляем старый округ к вручную изменённому или автозаполненному городу.
      return {
        city: (city.value === shown.place ? originalCity : city.value).trim(),
        street: (street.value === shown.line ? originalStreet : street.value).trim(),
      };
    }
    function changed() {
      if (city.value !== shown.place) {
        originalCity = shown.place = city.value;
        shown.context = '';
      }
      if (street.value !== shown.line) originalStreet = shown.line = street.value;
      render();
    }
    for (const field of [city, street]) {
      field.addEventListener('input', changed);
      field.addEventListener('change', changed);
    }
    // Срабатывает при обычной отправке из магазина и new FormData в форме менеджера.
    form.addEventListener('formdata', ({ formData }) => {
      const values = read();
      for (const key of ['city', 'street']) if (formData.has(key)) formData.set(key, values[key]);
    });
    load();
    return { read, load, display };
  }
  if (typeof module !== 'undefined') module.exports = { display, checkoutAddress };
  else window.checkoutAddress = checkoutAddress;
})();
