'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {existsSync}=require('node:fs');
const {read}=require('../uiAssets.mts');

test('React · приглашения, ссылка на оплату и питомник без внешних запросов',async t=>{
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined)
  });
  t.after(()=>browser.close());
  for(const mobile of [true,false])await t.test(mobile?'Телефон':'ПК',async t=>{
    const page=await browser.newPage({viewport:{width:mobile?390:1440,height:844},isMobile:mobile,hasTouch:mobile});
    t.after(()=>page.close());
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width"><main></main>'}));
    await page.goto('https://example.test/private');
    await page.addScriptTag({content:read('runtime')});
    const mount=async (name,html)=>{
      await page.locator('main').evaluate((main,text)=>main.insertAdjacentHTML('beforeend',text),html);
      await page.addScriptTag({content:read(name)});
    };
    const press=selector=>mobile?page.tap(selector):page.click(selector);
    await page.clock.install();
    await page.evaluate(()=>{
      Object.defineProperty(navigator,'share',{configurable:true,value:data=>{window.shared=data}});
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}});
    });
    const expiry=await page.evaluate(()=>Date.now()+60000);
    await mount('sharing','<section id="records"><form><button data-invite hidden>Поделиться</button>'+
      '<details class="ll-invite"><summary>Текст</summary><p>Приглашаем</p><a href="/application?kind=owner">Анкета</a></details>'+
      '<small class="ll-invite-status"></small></form></section>'+
      '<div data-tbank-link data-expires-at="'+expiry+'"><input data-tbank-url readonly value="https://example.test/pay">'+
      '<button data-tbank-copy>Копировать</button></div><small data-tbank-feedback></small>');
    await press('[data-invite]');
    const url='https://example.test/application?kind=owner';
    assert.deepEqual(await page.evaluate(()=>window.shared),{text:'Приглашаем',url});
    await page.evaluate(()=>{delete navigator.share});
    await press('[data-invite]');
    assert.equal(await page.evaluate(()=>window.copied),'Приглашаем\n'+url);
    await press('[data-tbank-copy]');
    assert.equal(await page.evaluate(()=>window.copied),'https://example.test/pay');
    await page.evaluate(()=>{navigator.clipboard.writeText=async()=>{throw Error('denied')}});
    await press('[data-invite]');
    await page.locator('details[open] textarea:focus').waitFor({timeout:3000});
    assert.ok(await page.locator('textarea').evaluate(el=>el.selectionEnd===el.value.length && el.selectionStart===0));
    await page.clock.fastForward(61000);
    await page.locator('[data-tbank-link]').waitFor({state:'detached',timeout:3000});
    assert.match(await page.innerText('[data-tbank-feedback]'),/истёк/);
    await page.clock.resume();
    await mount('kennel','<div class="k-gal"><a data-lb href="/1">Первая</a> <a data-lb href="/2">Вторая</a></div><div id="lb" hidden></div>');
    await press('a[data-lb][href="/1"]');
    await page.waitForSelector('dialog[open]');
    if(mobile)await press('.k-lb-n');else await page.keyboard.press('ArrowRight');
    await page.locator('dialog img[alt="Фото 2"]').waitFor({state:'attached',timeout:3000});
    await page.keyboard.press('Escape');
    await page.locator('a[href="/1"]:focus').waitFor({timeout:3000});
    await page.reload();
    await page.addScriptTag({content:read('runtime')});
    await mount('kennel','<select id="evType"><option data-repeat="365">Прививка</option><option data-repeat="90">Обработка</option></select>'+
      '<select id="evRepeat"><option>0</option><option>365</option><option>90</option><option value="custom">Свой</option></select>'+
      '<label id="evCustom" hidden><input type="number" name="repeat_custom"></label>');
    assert.equal(await page.inputValue('#evRepeat'),'365');
    await page.selectOption('#evType',{index:1});
    assert.equal(await page.inputValue('#evRepeat'),'90');
    await page.selectOption('#evRepeat','custom');
    await page.fill('[name=repeat_custom]','21');
    await page.selectOption('#evType',{index:0});
    assert.equal(await page.inputValue('input'),'21');
    await page.selectOption('#evRepeat','0');
    await page.selectOption('#evType',{index:1});
    assert.equal(await page.inputValue('#evRepeat'),'0');
    assert.equal(await page.inputValue('input'),'');
    assert.equal(await page.isVisible('#evCustom'),false);
    assert.deepEqual(errors,[]);
  });
});
