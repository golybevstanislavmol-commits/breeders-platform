'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {existsSync} = require('node:fs');
const {chromium} = require('playwright');
const {assets} = require('../v2Checkout.cts');

test('Смена запроса и покупателя отменяет поиск и загрузку истории, сохраняя фокус и права', async t => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined),
    args: ['--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 375, height: 812}});
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.abort());
  await page.setContent('<form><input type="search" id="df-client"><div id="df-clients"></div>' +
    '<div id="df-selected"><div class="df-info"></div></div></form>');
  for (const src of ['/uiRuntime.js', '/deskForm.js'])
    await page.addScriptTag({content: String(assets.get(src).body)});
  await page.evaluate(() => {
    window.calls = [];
    const pending = signal => new Promise(resolve => signal.addEventListener('abort', () => {
      calls.push('aborted');
      resolve({items: [{subject: 'u0', name: 'Устаревший результат'}]});
    }));
    window.buyers = window.LigaDesk.createBuyers({
      form: document.forms[0], canRepeat: true,
      describe: buyer => ({name: buyer.name, summary: 'Москва'}),
      selectClient: buyer => buyers.select(buyer),
      findClients(value, signal) {
        calls.push(value);
        return value === '111' ? pending(signal) : {items: [{subject: 'u1', name: 'Покупатель'}]};
      },
      history(subject, signal) {
        calls.push('history-' + subject);
        return pending(signal);
      }
    });
  });
  const input = page.locator('#df-client');
  await input.fill('1');
  assert.match(await page.locator('#df-clients').innerText(), /два символа/);
  await input.fill('111');
  await page.waitForFunction(() => calls.includes('111'));
  await input.fill('222');
  const match = page.locator('#df-clients .df-match');
  await match.waitFor();
  assert.equal(await input.evaluate(el => document.activeElement === el), true);
  await match.click();
  assert.equal(await input.inputValue(), '');
  assert.equal(await page.locator('#df-selected b').innerText(), 'Покупатель');
  assert.deepEqual(await page.evaluate(() => calls), ['111', 'aborted', '222']);
  await page.getByText('Выбрать прошлый заказ').click();
  await page.waitForFunction(() => calls.includes('history-u1'));
  await page.evaluate(() => buyers.select(null));
  await page.setViewportSize({width: 1440, height: 960});
  for (const buyer of [{subject: 'new'}, {subject: 'c2', stopped: true}, {subject: 'c3', pending: true}]) {
    await page.evaluate(data => buyers.select({...data, name: 'Другой'}), buyer);
    assert.equal(await page.locator('#df-selected button,#df-selected a').count(), 0);
  }
  assert.deepEqual(await page.evaluate(() => calls), ['111', 'aborted', '222', 'history-u1', 'aborted']);
  assert.deepEqual(errors, []);
});
