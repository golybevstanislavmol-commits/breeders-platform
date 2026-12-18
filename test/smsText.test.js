const test = require('node:test');
const assert = require('node:assert/strict');
const { message } = require('../src/smsTemplates');
const { parts, error, format } = require('../public/smsText');

test('Пример совпадает с отправкой, длинные русские сообщения делятся на части', () => {
  const sample = '  Ваш код {code}.\r\nНикому не сообщайте. ';
  assert.equal(error(sample), '');
  assert.equal(format(sample, '123456'), 'Ваш код 123456.\nНикому не сообщайте.');
  assert.ok(error('Ваш код {code}\u0000'));
  assert.equal(parts('А'.repeat(70)), 1);
  assert.equal(parts('А'.repeat(71)), 2);
  assert.equal(parts('А'.repeat(135)), 3);
  assert.equal(parts('A'.repeat(160)), 1);
  assert.equal(parts('A'.repeat(159) + '€'), 2);
});

test('Все сценарии сохраняют старый текст без настроек, изменения видны при следующем запросе', async () => {
  let value;
  const db = { query: async () => ({ rows: value == null ? [] : [{ value }] }) };
  const original = 'Кот Матрос. Код 654321. Никому не сообщайте.';
  for (const purpose of ['register', 'recover', 'archive']) {
    assert.equal(await message(purpose, '654321', db), original);
  }
  value = '{';
  assert.equal(await message('register', '654321', db), original);
  value = JSON.stringify({ register: 'Код {code} для входа в клуб.', recover: 'Пропущен код' });
  assert.equal(await message('register', '654321', db), 'Код 654321 для входа в клуб.');
  assert.equal(await message('recover', '654321', db), original);
  value = JSON.stringify({ register: 'Новый текст {code}.' });
  assert.equal(await message('register', '654321', db), 'Новый текст 654321.');
  await assert.rejects(message('unknown', '654321', db));
});
