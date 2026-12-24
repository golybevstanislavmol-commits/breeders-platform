const test = require('node:test');
const assert = require('node:assert/strict');
const { dashboard, tgCard } = require('../src/views');

const tier = { id: 1, name: 'Старт', order_pct: 1, max_redeem_pct: 5 };
const linked = { tg_chat_id: '12345678901', tg_freq: 'weekly', tg_wday: 4, tg_hour: 16 };

function render(user) {
  const page = String(dashboard({
    user: { name: 'Тест', tg_link_code: 'private-code', ...user },
    balance: 0, orders: 0, litters: 0, reviews: 0, invited: 0, recent: [],
    link: '/invite', qr: '', loy: { tier, tiers: [tier], progress: [] },
  }));
  assert.doesNotMatch(page, /12345678901|private-code|fake-bot-token/);
  return page;
}

function beforeBalance(page) {
  const shop = page.indexOf('href="/app/shop"');
  const stats = page.indexOf('class="stat-row"');
  assert.ok(shop >= 0 && stats > shop);
  assert.doesNotMatch(page.slice(stats), /\/app\/telegram\//);
  return page.slice(shop, stats);
}

test('Уведомления Telegram на главной кабинета', async t => {
  const saved = process.env.TELEGRAM_BOT_TOKEN;
  t.after(() => {
    if (saved === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = saved;
  });
  delete process.env.TELEGRAM_BOT_TOKEN;
  for (const user of [{}, linked]) assert.doesNotMatch(render(user), /\/app\/telegram\/|Уведомления (?:в )?Telegram/);

  process.env.TELEGRAM_BOT_TOKEN = 'fake-bot-token';

  await t.test('У покупателя и администратора есть одна ссылка подключения перед балансом', () => {
    for (const is_admin of [false, true]) {
      const page = render({ is_admin });
      const card = beforeBalance(page);
      assert.match(card, /Уведомления (?:в )?Telegram/);
      assert.match(card, /href="\/app\/telegram\/link"/);
      assert.equal(page.match(/\/app\/telegram\//g).length, 1);
    }
  });

  await t.test('Настройки подключённого бота отражают сохранённые день и час', () => {
    const page = render(linked);
    const card = beforeBalance(page);
    assert.doesNotMatch(page, /\/app\/telegram\/link/);
    for (const action of ['settings', 'unlink']) {
      const target = 'action="/app/telegram/' + action + '"';
      assert.ok(card.includes(target));
      assert.equal(page.split(target).length, 2);
    }
    for (const value of ['weekly', '4', '16']) assert.ok(card.includes('value="' + value + '" selected'));
  });

  await t.test('При отключённой сводке бот остаётся подключённым', () => {
    const card = beforeBalance(render({ ...linked, tg_freq: 'off' }));
    assert.match(card, /value="off" selected/);
    assert.match(card, /class="tg-hr" hidden/);
    assert.match(card, /class="tg-wd" hidden/);
    assert.doesNotMatch(card, /\/app\/telegram\/link/);
  });

  await t.test('Администратор видит расписание заказов отдельно от настроек календаря', () => {
    for (const prefs of [{}, { ...linked, tg_freq: 'off' }]) {
      const admin = { ...prefs, is_admin: true };
      for (const card of [beforeBalance(render(admin)), String(tgCard(admin))]) {
        assert.match(card, /Новые заказы с сайта и от менеджеров, изменения в заказах/);
        assert.match(card, /Итоги дня в 21:00 МСК/);
        if (prefs.tg_chat_id) {
          assert.match(card, /Настройки календаря не влияют/);
          assert.match(card, /Сводка календаря<select name="freq"/);
        }
      }
      assert.doesNotMatch(beforeBalance(render(prefs)), /Итоги дня/);
      assert.doesNotMatch(String(tgCard({ ...prefs, role: 'manager' }, { orders: true })), /Итоги дня/);
    }
  });

  await t.test('Другие страницы сохраняют полную и компактную версии блока', () => {
    assert.equal(String(tgCard(linked, { compact: true })), '');
    assert.match(String(tgCard({}, { compact: true })), /\/app\/telegram\/link/);
    assert.match(String(tgCard(linked)), /\/app\/telegram\/settings/);
    assert.match(String(tgCard(linked)), /\/app\/telegram\/unlink/);
  });
});
