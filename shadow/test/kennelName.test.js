const { test } = require('node:test');
const assert = require('node:assert/strict');
const { kennelName, commentKennels, enteredNames, historicalNames, titleKey, reviewTitles } = require('../kennelName.mts');

test('Одно название для профиля проходит правила анкеты, без технической подписи и кавычек', () => {
  assert.equal(kennelName('  Питомник  «Белый   Лотос»  '), 'Белый Лотос');
  assert.equal(kennelName("O'Neil's Star"), "O'Neil's Star");
  assert.equal(kennelName('North-Wind'), 'North-Wind');
  assert.equal(kennelName('Я'.repeat(80)), 'Я'.repeat(80));
  for (const value of ['Я'.repeat(81), 'Я', '«Север"', 'Нет', 'питомник', 'без названия', 'Кошки',
    'Лотос; Север', 'Питомник не зарегистрирован', 'Лотос\nКлиент', '\u200bЛотос', undefined, null, true, 23, ['Лотос']]) {
    assert.equal(kennelName(value), '', String(value));
  }
});

test('В комментарии берём только подписанную строку или явно отделённое кавычками название', () => {
  const text = 'Клиент +7 900 000 00 00\r\nПитомник Вива Стич\r\nОльга\r\n' +
    'Для питомника «Горная Заря», доставить после обеда\nKennel: “River Sun”\n' +
    'Cattery = "Snow Peak"\nпитомник: «вива  стич»\nKENNEL „Northern Light“';
  assert.deepEqual(commentKennels(text), ['Вива Стич', 'Горная Заря', 'River Sun', 'Snow Peak', 'Northern Light']);
  assert.deepEqual(commentKennels('Питомник Лотос\nОльга\n8 (900) 000-00-00'), ['Лотос']);
  assert.deepEqual(commentKennels('питомник «Лотос» и kennel "Moon"'), ['Лотос', 'Moon']);
  assert.deepEqual(commentKennels('Клиент Иванова Анна, питомник «Лотос», тел. +7 900 000 00 00'), ['Лотос']);
  assert.deepEqual(commentKennels('Питомник: ' + 'Я'.repeat(70)), ['Я'.repeat(70)]);
  assert.deepEqual(commentKennels('Питомник: ' + 'Я'.repeat(71)), []);
});

test('Неразмеченный текст, незакрытые кавычки и чужие реквизиты не становятся названием', () => {
  for (const note of ['Север', '«Север»', 'Привезти в питомник на окраине', 'микропитомник «Лотос»',
    'Питомник: «Лотос', 'Питомник «Лотос"', 'Питомник\nАнна', 'Питомник: Лотос, Анна',
    'Курьер: питомник «Чужой»', 'Получатель: питомник «Чужой»', 'Адрес питомника «Чужой»',
    'Питомник на окраине', 'Питомник закрыт', 'Питомник без вывески', 'Питомник собак', 'Питомник кошек и собак', 'Питомник кошек породы Мейн Кун', 'Питомник без названия', 'Питомник не указан',
    'Питомник «Север\nТелефон»', 'питомник: <script>', null, {}, 3]) {
    assert.deepEqual(commentKennels(note), [], String(note));
  }
});

test('ФИО в обоих порядках, ссылки, номера, адреса и инструкции отбрасываются', () => {
  for (const name of ['Петрова Анна', 'АННА ПЕТРОВА', 'семёнова алёна юрьевна', 'ФИО клиента',
    'Иван Петров', 'Иванов И.И.', 'Лотос +7 900 000 00 00', 'Лотос тел. Анны', 'Лотос@mail.ru',
    'север.рф', 'example.com', 'Лотос t.me', 'www.site.ru', 'ул. Лесная', 'Москва улица Лесная',
    'после обеда', 'звоните заранее', 'внести предоплату', 'Код домофона', 'Склад Москва', 'Оставить у двери']) {
    assert.equal(kennelName(name), '', name);
    assert.deepEqual(commentKennels('питомник «' + name + '»'), [], name);
  }
});

test('Различия в регистре, пробелах, ё и кавычках не создают второго питомника', () => {
  const names = Object.freeze(['БелыйЛотос', 'Белый  Лотос', '«БЕЛЫЙ ЛОТОС»', '']);
  assert.deepEqual(historicalNames(names), ['Белый Лотос']);
  assert.deepEqual(historicalNames(['Елка', 'Ёлка']), ['Ёлка']);
  assert.deepEqual(historicalNames(['Лотос', 'Белый Лотос']), ['Лотос', 'Белый Лотос']);
  assert.deepEqual(historicalNames(['Лотос', 'Горная Заря', 'Белый Лотос']), ['Лотос', 'Горная Заря', 'Белый Лотос']);
  assert.deepEqual(historicalNames(['Лотос; Север', 'Север']), ['Лотос', 'Север']);
  assert.deepEqual(historicalNames(['Лотос\nСевер']), []);
  assert.deepEqual(historicalNames(['', 'нет']), []);
  assert.deepEqual(historicalNames([]), []);
});

test('Несколько названий из формы, включая старую запись через разделитель', () => {
  const parse = data => enteredNames(data, 'kennel');
  assert.equal(parse({kennel:'Лотос; Гора', kennelExtra2:'Ночь', kennelExtra1:'Рыжий Кот',
    kennelExtra3:'Рыжийкот', kennelExtra4:''}), 'Лотос; Гора; Рыжий Кот; Ночь');
  assert.equal(parse({kennel:'Мой питомник', kennelExtra1:'Гора'}), 'Мой питомник; Гора');
  assert.equal(parse({kennel:'Лотос', kennelExtra38:'Гора'}), '');
  assert.equal(parse({kennel:'Лотос', kennelExtra1:'+7 900 000 00 00'}), '');
  assert.equal(parse({kennel:'Л'.repeat(80), kennelExtra1:'Г'.repeat(69)}), '');
  assert.equal(parse({kennel:'Л'.repeat(80), kennelExtra1:'Г'.repeat(68)}).length, 150);
  assert.equal(enteredNames({name:'Мой питомник',kennelExtra1:'<script>'},'name'), '');
});

test('Для проверки названия сравниваются без подписей, кавычек, диакритики, пробелов и дефисов', () => {
  const same = values => assert.equal(new Set(values.map(titleKey)).size, 1);
  same(['Название питомника: «Вьюжный ёж»', 'вьюжный-ЕЖ', 'ВьюжныйЕж', '«Вьюжный Еж» (питомник)']);
  same(['cattery “Rosé’s Star”', "rose's star", 'Rose\u0301s–Star Kennel', 'ROSES STAR']);
  same(['Питомник кошек «Белая Ночь»', 'Белая Ночь', 'кошек «Белая Ночь']);
  assert.deepEqual(reviewTitles('Питомник Белая Ночь +вн.потреб'), ['Белая Ночь']);
  assert.deepEqual(reviewTitles('Питомник Белая Ночь +вн'), ['Белая Ночь']);
  assert.notEqual(titleKey('Май'), titleKey('Маи'));
  assert.notEqual(titleKey('Лотос'), titleKey('Белый Лотос'));
});

test('На ручную проверку попадают подписанные названия, включая несколько в одной строке', () => {
  const sample = 'Название питомника: невская жемчужина\nКлиент, питомник Лунный свет, тел. +7 900 000 00 00\n' +
    'Питомники кошек «Белая Ночь», «Белая-ночь» и «Север»\n' +
    "Cattery: 'O'Neil's Star' and ‘River Moon’\nПитомник: Вега; Паллада\nПитомник «Лунный Свет».";
  assert.deepEqual(reviewTitles(sample), ['невская жемчужина', 'Лунный свет', 'Белая Ночь', 'Север',
    "O'Neil's Star", 'River Moon', 'Вега', 'Паллада']);
  assert.deepEqual(reviewTitles('питомник ласковый зверь; телефон: 89000000000'), ['ласковый зверь']);
  assert.deepEqual(reviewTitles('Питомник кошек породы Мейн-кун «Венский Вальс»'), ['Венский Вальс']);
  assert.deepEqual(reviewTitles('Питомник: Лотос, г. Москва'), ['Лотос']);
  assert.deepEqual(reviewTitles('Питомник: Лилу.'), ['Лилу']);
  assert.deepEqual(reviewTitles('Клиент, Питомник «Русский Стиль». Получатель другой.'), ['Русский Стиль']);
  assert.deepEqual(commentKennels('Питомник «Русский Стиль»'), []);
  assert.deepEqual(commentKennels('Название питомника: Лотос'), []);
});

test('Не предлагать на проверку чужую доставку, служебный текст, имя, адрес или породу', () => {
  for (const note of ['Лотос', '«Лотос»', 'микропитомник «Лотос»', 'Курьер, питомник «Чужой»',
    'Получатель:\nПитомник «Чужой»', 'Для связи: питомник «Чужой»', 'Адрес питомника «Чужой»',
    'Привезти в питомник «Чужой»', 'Питомник: «Чужой»\nЗаказ не себе', 'Питомник: «Лотос"',
    'Питомник: оплачено', 'Питомник: см выше', 'Питомник: Товар получит Мария', 'Питомник Закрывается',
    'Питомник «АННА СЕРГЕЕВНА»', 'Питомник: Петрова Анна', 'Питомник: Анна Петрова',
    'Питомник: Иван Петрович', 'Питомник: Алина', 'Питомник: г. Москва, ул. Солнечная 2',
    'Питомник: Краснодар', 'Питомник: Невская Маскарадная', 'Питомник кошек породы Мейн-кун',
    'Питомник собак', 'Питомник: Welsh Corgi Pembroke', 'Питомник: Корги', 'Питомник: 8 (900) 000 00 00',
    'Питомник «Лотос, телефон +7 900 000 00 00»', 'Питомник «Наталья; Солнце»',
    'Питомник: <tag>', 'Питомник: secret@example.com', 'Питомник: https://example.org',
    'Питомник: Лотос, Анна', null, {}, 3]) assert.deepEqual(reviewTitles(note), [], String(note));
});

test('Питомники объединяются с породами своих строк. Одинаковые породы в разных питомниках допустимы', () => {
  const {enteredKennels, savedBreeds} = require('../kennelName.mts');
  const input = {name:'Лунный свет', breed:'Мейн-кун, мейн кун', kennelExtra1:'Север',
    kennelBreeds1:'Бигль, Мейн-кун', kennelExtra2:'лунныйсвет', kennelBreeds2:'Сибирская, Мейн-кун'};
  const result = enteredKennels(input, 'name');
  const rows = [{name:'Лунный свет',breeds:'Мейн-кун, Сибирская'}, {name:'Север',breeds:'Бигль, Мейн-кун'}];
  assert.deepEqual(result, {name:'Лунный свет; Север',breed:'Мейн-кун, Сибирская, Бигль',
    kennelBreeds:rows,unassignedBreeds:''});
  assert.deepEqual(savedBreeds('Север; Лунный свет', result.breed, rows).kennelBreeds, [rows[1],rows[0]]);
  for(const bad of [{kennelBreeds1:'<script>'},{kennelBreeds1:[]},{kennelBreeds3:'Бигль'},
    {kennelBreeds38:'Бигль'},{kennelExtra1:' '},{kennelBreeds1:'Т'.repeat(81)}]){
    assert.equal(enteredKennels({...input,...bad}, 'name'), undefined);
  }
});

test('Старый общий список пород у нескольких питомников сохраняется до уточнения', () => {
  const {enteredKennels, savedBreeds} = require('../kennelName.mts');
  const name = 'Лунный свет; Север', breed='Мейн-кун, Пудель';
  assert.deepEqual(savedBreeds('Север',breed).kennelBreeds, [{name:'Север',breeds:breed}]);
  const empty = [{name:'Лунный свет',breeds:''},{name:'Север',breeds:''}];
  assert.deepEqual(savedBreeds(name,breed), {kennelBreeds:empty, unassignedBreeds:breed});
  assert.deepEqual(enteredKennels({name,breed},'name'), {name,breed,kennelBreeds:empty,unassignedBreeds:breed});
  const partial = enteredKennels({name:'Лунный свет',breed:'мейн кун',kennelExtra1:'Север',kennelBreeds1:''},'name',breed);
  assert.equal(partial.unassignedBreeds,'Пудель');
  assert.equal(savedBreeds(partial.name,partial.breed,partial.kennelBreeds).unassignedBreeds,'Пудель');
  const last = enteredKennels({name:'Север',breed:''},'name',partial.unassignedBreeds);
  assert.equal(savedBreeds(last.name,last.breed,last.kennelBreeds).unassignedBreeds,'Пудель');
  assert.equal(enteredKennels({name:'Север',breed:'Пудель'},'name',last.unassignedBreeds).unassignedBreeds,'');
});
