'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {existsSync, readFileSync} = require('node:fs');
const {chromium} = require('playwright');
const {read} = require('../uiAssets.mts');
const {reactScreen} = require('../view.cts').helpers;
const card = require('../orderCard.cts');

const origin = 'https://example.test';
const detail = '/orders/42', action = detail + '/payment', link = origin + '/p/42';
const css = ['style', 'theme', 'shell'].map(k => readFileSync(require.resolve('../' + k + '.css'), 'utf8')).join('\n');
function fixture(expiresAt, recipient) {
  const payment = reactScreen('paymentPanel', {
    staff: true, url: link, nonce: 'test-nonce', expiresAt,
    balance: {due:'7 042 ₽', expires:'13:00'},
    controls: {action, token:'csrf-test', proof:'proof-test', sync:true,
      buyer:'Покупатель · …0001', recipient}
  });
  const body = card.render({number:'42', status:'К отгрузке', payLabel:'Оплата по ссылке', pay:'На проверке',
    total:704200}, {staff:true, payment, fee:0, goods:704200});
  return '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<style>' + css + '</style><script defer src="/uiRuntime.js"></script><body class="ll-page"><main class="wrap">' +
    body.content + '</main></body></html>';
}

// Intercept every request, including native form submissions. No service,
// payment provider, SMS gateway or external page is contacted by this test.
test('Оплата в карточке сотрудника · две независимые формы и истечение ссылки', async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH ||
    (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)});
  t.after(() => browser.close());
  for (const width of [390, 1440]) await t.test(width + ' px', async t => {
    const mobile = width === 390;
    const page = await browser.newPage({viewport:{width, height:844}, isMobile:mobile, hasTouch:mobile});
    t.after(() => page.close());
    const posts = [], errors = [];
    let contact = 'Получатель · …0002';
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.clock.install();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text => {window.copied = text}}});
    });
    await page.route('**/*', route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === origin) {
        if (req.method() === 'POST' && url.pathname === action) {
          posts.push(Object.fromEntries(new URLSearchParams(req.postData())));
          return route.fulfill({contentType:'text/html', body:'<p>OK</p>'});
        }
        if (req.method() === 'GET' && url.pathname === detail)
          return route.fulfill({contentType:'text/html', body:fixture(Date.now() + 120000, contact)});
        if (['/uiRuntime.js', '/paymentClient.js'].includes(url.pathname))
          return route.fulfill({contentType:'text/javascript', body:read(url.pathname === '/uiRuntime.js' ? 'runtime' : 'sharing')});
        if (req.resourceType() === 'font' || url.pathname === '/favicon.ico') return route.abort();
      }
      errors.push(req.method() + ' ' + url.pathname);
      return route.abort();
    });
    const press = locator => mobile ? locator.tap() : locator.click();
    const submit = async (name, data) => {
      const n = posts.length;
      await Promise.all([page.waitForURL(origin + action), press(page.getByRole('button', {name, exact:true}))]);
      assert.deepEqual(posts.slice(n), [{token:'csrf-test', proof:'proof-test', ...data}]);
      await page.goto(origin + detail);
    };
    const sms = page.locator('[data-tbank-link] summary');
    await page.goto(origin + detail);
    const field = page.getByLabel('Ссылка для покупателя');
    assert.equal(await field.inputValue(), link);
    assert.ok(await field.isVisible());
    assert.ok(await sms.isVisible());
    assert.equal(await sms.innerText(), 'Отправить СМС');
    assert.ok(!await page.getByRole('button', {name:'Подтвердить отправку'}).isVisible());
    const copy = page.getByRole('button', {name:'Копировать', exact:true});
    const box = await field.boundingBox();
    for (const action of [copy, sms]) assert.ok((await action.boundingBox()).y >= box.y + box.height);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await press(copy);
    assert.equal(await page.evaluate(() => window.copied), link);
    assert.deepEqual(posts, []);
    await submit('Проверить оплату', {action:'sync'});
    const buyer = page.getByRole('radio', {name:'Покупатель · …0001'});
    const recipient = page.getByRole('radio', {name:contact});
    assert.ok(!await buyer.isVisible() && !await recipient.isVisible());
    await press(sms);
    assert.ok(await buyer.isChecked());
    assert.ok(!await recipient.isChecked());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    assert.equal(posts.length, 1);
    await submit('Подтвердить отправку', {action:'sms', recipient:'buyer'});
    await press(sms);
    await press(recipient);
    assert.ok(!await buyer.isChecked() && await recipient.isChecked());
    assert.equal(posts.length, 2);
    contact = undefined;
    await submit('Подтвердить отправку', {action:'sms', recipient:'recipient'});
    await press(sms);
    assert.ok(await page.getByText('Покупатель · …0001').isVisible());
    assert.equal(await page.locator('input[type="radio"]').count(), 0);
    await submit('Подтвердить отправку', {action:'sms', recipient:'buyer'});
    await press(sms);
    await page.clock.fastForward(121000);
    await page.locator('[data-tbank-link]').waitFor({state:'detached'});
    assert.match(await page.innerText('[data-tbank-feedback]'), /истёк/);
    assert.equal(await page.locator('[value="sms"]').count(), 0);
    assert.ok(await page.getByRole('button', {name:'Проверить оплату'}).isVisible());
    assert.equal(posts.length, 4);
    assert.deepEqual(errors, []);
  });
});
