'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../addressRules.mts');
const legacy = require('../../public/deskAddress');
const { display } = require('../../public/checkoutAddress');

test('Единый разбор адреса клиента, менеджера и истории сохраняет прежние результаты', () => {
  const city = 'Московская область, г Домодедово, д Ляхово';
  for (const raw of [
    '123456, Россия, Москва, Тверская, д. 5, кв. 301, подъезд 4, этаж -1, домофон 003#',
    'Россия; Краснодарский край; г. Краснодар; ул. Тестовая; 12/1 оф. 7 под. 3 эт. 2',
    'Санкт-Петербург, 1-я линия, 1Б к 2 стр. 3',
    'Казань, СНТ Лесное, 12',
    'Омск, мкр. Центральный, ул. Лесная, дом 15',
    city + ', д. 22', 'Москва, пр-т Мира, 188Бк3кв. 5 под. 4 эт. 2 домофон 5К',
    'Москва, ул. Мира, 8, кв. 1, кв. 2', 'Курск, ул. Мира, кв. 9', 'ул. Мира, д. 5', ''
  ]) {
    assert.deepEqual(rules.parse(raw), legacy.parse(raw), raw);
    for (const choice of [
      {city, street:'д. 22А, к. 1', hasHouse:true},
      {city:'Москва', street:'улица 1905 года', hasHouse:false},
      {city:'Москва', street:'Тверская, 5'}, {city:'Москва'}
    ]) {
      assert.deepEqual(rules.selectedAddress(raw, choice), legacy.selectedAddress(raw, choice), raw);
      assert.deepEqual(rules.display(choice.city, choice.street || ''), display(choice.city, choice.street || ''));
    }
  }
});

test('Уточнение дома сохраняет квартиру и домофон. Дубли не подставляются', () => {
  const typed = 'Ляхово, кв. 1, этаж 3, домофон 007';
  const city = 'Московская область, г Домодедово, д. Ляхово';
  const partial = rules.selectedAddress(typed, {city, hasHouse:false});
  assert.deepEqual(partial, {prefix:city + ', ', tail:', кв. 1, этаж 3, домофон 007'});
  assert.deepEqual(rules.parse(partial.prefix + 'дом 22' + partial.tail), {
    city, street:'дом 22', flat:'1', entrance:'', floor:'3', intercom:'007'
  });
  assert.deepEqual(rules.display(city,'дом 22'), {
    place:'деревня Ляхово', context:'Московская область, г. Домодедово', line:'22', houseOnly:true
  });
  assert.equal(rules.selectedAddress(typed + ', кв. 2', {city, street:'дом 22'}), null);
});
