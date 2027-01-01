'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {fixture}=require('./liveAccessFixture');
const {backfill}=require('../addressImport.mts');

test('Кабинет заводчика · адреса из истории и породы по питомникам на телефоне и ПК',async t=>{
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
    assert.equal(await page.locator('#street,#notifications').count(),0);
    await page.goto('/profile/addresses');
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
    await page.goto('/profile');
    const button=name=>page.getByRole('button',{name,exact:true});
    const press=locator=>width===390?locator.tap():locator.click();
    const save=async()=>{
      await press(page.locator('button[value=save]'));
      await page.waitForURL('**/account');
      await page.goto('/profile');
    };
    const second=page.locator('input[name=kennelExtra1]');
    const firstBreeds=page.locator('input[name=breed][role=combobox]');
    const secondBreeds=page.locator('input[name=kennelBreeds1][role=combobox]');
    const savedBreeds=()=>firstBreeds.evaluate(el=>{
      const fields=new FormData(el.form);
      return [fields.get('breed'),fields.get('kennelBreeds1')];
    });
    await firstBreeds.fill('мейн');
    await press(page.getByRole('option',{name:/^Мейн-кун/}));
    await firstBreeds.fill('Сибирская, мейн кун');
    await press(button('Добавить название'));
    await second.fill('Морская звезда');
    const size='Лунный свет; Морская звезда'.length;
    assert.equal(await page.locator('.ll-name-actions small').innerText(),`Названия питомников · ${size} из 150 символов`);
    await press(secondBreeds);
    const directory=page.locator('#kennelBreeds1-options');
    await directory.waitFor();
    assert.equal(await directory.getByRole('option').count(),Object.values(require('../applicationBreeds')).flat().length);
    await secondBreeds.press('ArrowUp');
    assert.ok(await directory.evaluate(el=>el.scrollTop>0&&el.lastElementChild.ariaSelected==='true'));
    await secondBreeds.fill('Бигль, бигль');
    await press(button('Добавить название'));
    await page.locator('input[name=kennelExtra2]').fill('лунныйсвет');
    await secondBreeds.fill('Своя порода');
    await secondBreeds.press('Escape');
    await save();
    assert.equal(await page.locator('main h1').innerText(),'Мои питомники');
    assert.equal(await second.inputValue(),'Морская звезда');
    assert.equal(await title.inputValue(),'Лунный свет');
    assert.equal(await page.locator('input[name=kennelExtra2]').count(),0);
    const expected=['Мейн-кун, Сибирская','Бигль, Своя порода'];
    assert.deepEqual(await savedBreeds(),expected);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await second.fill('Северная звезда');
    await save();
    assert.equal(await second.inputValue(),'Северная звезда');
    assert.deepEqual(await savedBreeds(),expected);
    await press(button('Удалить название 1'));
    assert.deepEqual(await savedBreeds(),[expected[1],null]);
    await save();
    assert.equal(await second.count(),0);
    assert.equal(await title.inputValue(),'Северная звезда');
    assert.deepEqual(await savedBreeds(),[expected[1],null]);
  });
});
