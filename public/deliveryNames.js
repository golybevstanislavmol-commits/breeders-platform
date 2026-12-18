// Общая нормализация для адресного расчёта и сводки районов.
(function () {
  'use strict';
  function words(value) {
    return String(value || '').normalize('NFKC').toLowerCase().replaceAll('ё', 'е')
      .replace(/[‐‑‒–—−]/g, '-').replace(/[.\s]+/g, ' ').replace(/ *- */g, '-').trim();
  }

  const district = 'городской округ|муниципальный район|муниципальный округ|г о|м о|р-н|р н|район';
  const typePrefix = new RegExp('^(?:' + district + '|город|г|рабочий поселок|рп|поселок городского типа|пгт|поселок|пос|п|село|с|деревня|дер|д|станица|ст-ца|хутор|х) ');
  const districtSuffix = new RegExp(' (?:' + district + ')$');
  const street = /(?:^| )(?:ул|улица|переулок|пер|проспект|пр-кт|бульвар|шоссе|ш|проезд|площадь|набережная|наб|дом)(?: |$)/;

  function alias(s) {
    if (s === 'спб' || s === 'санкт петербург') return 'санкт-петербург';
    return s === 'мск' ? 'москва' : s;
  }

  function place(s) {
    return alias(words(s).replace(typePrefix, '').replace(districtSuffix, ''));
  }

  function region(s) {
    if (words(s) === 'мо') return 'московская область';
    return alias(words(s).replace(/^(?:г|город) /, '').replace(/^обл(?:асть)? (.+)$/, '$1 область')
      .replace(/ обл$/, ' область').replace(/^край (.+)$/, '$1 край').replace(/^респ /, 'республика '));
  }

  // В отдельном поле region название может прийти без типа субъекта.
  const regionKey = s => region(s).replace(/ (?:область|край)$/, '').replace(/^республика /, '');
  const names = { words, place, region, regionKey, street };
  if (typeof module !== 'undefined') module.exports = names;
  else window.deliveryNames = names;
})();
