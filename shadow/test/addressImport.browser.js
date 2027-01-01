'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {fixture}=require('./liveAccessFixture');
const {backfill}=require('../addressImport.mts');

test('Мои адреса · объединение истории и редактирование на телефоне и ПК',async t=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(()=>browser.close());
  for(const width of [390,1440])await t.test(width+' px',async t=>{
    const {origin,store,history,buyer,login}=await fixture(t,{buyers:{personalAddresses:async()=>[]}});
    const item={uid:buyer.id,source:'site',at:'2026-12-23',city:'Майкоп',street:'Тульская улица, 66'};
    store.withProfile=async(work,apply)=>{
      const result=await work({query:async()=>({rows:[
        {...item,flat:'23',entrance:'2'},{...item,street:'ул. Тульская, д. 66',floor:'6'}
      ]})});
      apply(result);
      return result;
    };
    await backfill(store,history);
    delete store.withProfile;
    history.kennelsChanged([{target:'user',id:buyer.id,phone:buyer.phone,epoch:buyer.epoch,kennel:'Лунный свет'}]);
    const {cookie}=await login(buyer.phone);
    const page=await browser.newPage({baseURL:origin,viewport:{width,height:844},hasTouch:width===390,
      isMobile:width===390,locale:'ru-RU',serviceWorkers:'block'});
    t.after(()=>page.close());
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const [name,value]=cookie.split('=');
    await page.context().addCookies([{url:origin,name,value}]);
    page.setDefaultTimeout(8000);
    const act=async value=>{
      const el=page.locator('#street button[value="'+value+'"]');
      if(width===390)await el.tap();else await el.click();
    };
    await page.goto('/profile');
    const title=page.locator('input[name=name]');
    assert.equal(await title.inputValue(),'Лунный свет');
    const list=page.locator('#street .ll-address');
    await list.waitFor();
    assert.equal(await list.count(),1);
    assert.match(await list.innerText(),/Майкоп/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await act('address-edit');
    const editor=page.locator('#street .ll-address-edit').filter({has:page.locator('button[value=address-save]')});
    await editor.waitFor();
    for(const [key,expected] of Object.entries({flat:'23',entrance:'2',floor:'6'}))
      assert.equal(await editor.locator('[name="'+key+'"]').inputValue(),expected);
    await editor.locator('[name=flat]').fill('24');
    await act('address-save');
    await list.waitFor();
    assert.match(await list.innerText(),/24/);
    await act('address-confirm');
    await act('address-delete');
    await page.locator('#street').getByText(/Добавьте первый адрес/).waitFor();
    await page.reload();
    await page.locator('#street').getByText(/Добавьте первый адрес/).waitFor();
    assert.equal(await list.count(),0);
    const button=name=>page.getByRole('button',{name,exact:true});
    const press=locator=>width===390?locator.tap():locator.click();
    const save=async()=>{
      await press(page.locator('button[value=save]'));
      await page.waitForURL('**/account');
      await page.goto('/profile');
    };
    const second=page.locator('input[name=kennelExtra1]');
    await press(button('Добавить название'));
    await second.fill('Морская звезда');
    await press(button('Добавить название'));
    await page.locator('input[name=kennelExtra2]').fill('лунныйсвет');
    await save();
    assert.equal(await second.inputValue(),'Морская звезда');
    assert.equal(await title.inputValue(),'Лунный свет');
    assert.equal(await page.locator('input[name=kennelExtra2]').count(),0);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await press(button('Удалить название 2'));
    await save();
    assert.equal(await second.count(),0);
    assert.equal(await title.inputValue(),'Лунный свет');
  });
});
