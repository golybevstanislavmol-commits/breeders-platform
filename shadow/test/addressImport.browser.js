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
    const {origin,store,history,buyer,other,login}=await fixture(t,{buyers:{personalAddresses:async()=>[]}});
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
    const page=await browser.newPage({baseURL:origin,viewport:{width,height:844},hasTouch:width===390,
      isMobile:width===390,locale:'ru-RU',serviceWorkers:'block'});
    t.after(()=>page.close());
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const signIn=async phone=>{
      const {cookie}=await login(phone);
      const [name,value]=cookie.split('=');
      await page.context().addCookies([{url:origin,name,value}]);
    };
    await signIn(buyer.phone);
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
    await firstBreeds.focus();
    const suggestions=page.locator('#breed-options');
    await suggestions.getByRole('option').first().waitFor();
    if(width===390){
      await page.setViewportSize({width,height:440});
      await page.waitForFunction(()=>{
        const box=document.querySelector('#breed').getBoundingClientRect();
        return box.top>=0 && box.bottom<=document.querySelector('.ll-nav').getBoundingClientRect().top;
      });
    }
    // Android keyboards can keep the entire word in composition until a
    // suggestion is tapped. fill() would commit it before checking the list.
    const ime=await page.context().newCDPSession(page);
    for(const text of ['А','Ак','Аки'])
      await ime.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
    assert.equal(await firstBreeds.getAttribute('aria-expanded'),'true');
    const akita=suggestions.getByRole('option',{name:/^Акита-ину/});
    await akita.waitFor();
    await suggestions.getByRole('option',{name:/^Американская акита/}).waitFor();
    assert.ok(await suggestions.evaluate(list=>{
      const {top,bottom}=list.getBoundingClientRect();
      const nav=document.querySelector('.ll-nav');
      return top>=0 && bottom<=visualViewport.height &&
        (getComputedStyle(nav).position!=='fixed'||bottom<=nav.getBoundingClientRect().top);
    }), 'Подсказки помещаются над клавиатурой и нижней навигацией');
    await press(akita);
    await ime.detach();
    assert.deepEqual(await savedBreeds(),['Акита-ину',null]);
    if(width===390)await page.setViewportSize({width,height:844});
    await firstBreeds.fill('Сибирская, акита ину');
    await press(button('Добавить название'));
    await second.fill('Морская звезда');
    const size='Лунный свет; Морская звезда'.length;
    assert.equal(await page.locator('.ll-name-actions small').innerText(),`Названия питомников · ${size} из 150 символов`);
    await press(secondBreeds);
    const directory=page.locator('#kennelBreeds1-options');
    await directory.waitFor();
    const total=Object.values(require('../applicationBreeds.cts')).flat().length;
    const options=directory.getByRole('option');
    const initialCount=await options.count();
    assert.ok(initialCount>0 && initialCount<total);
    assert.equal(await options.first().getAttribute('aria-setsize'),String(total));
    await directory.evaluate(el=>el.scrollTop=el.scrollHeight);
    await options.nth(initialCount).waitFor({state:'attached'});
    assert.equal(await options.nth(initialCount).getAttribute('aria-posinset'),String(initialCount+1));
    await secondBreeds.fill('Акита');
    await directory.getByText('Акита-ину',{exact:false}).waitFor();
    assert.equal(await options.count(),3);
    await secondBreeds.fill('');
    await options.first().waitFor();
    const species=directory.locator('li small');
    assert.equal(await species.count(),await directory.getByRole('option').count());
    assert.ok(await species.evaluateAll(labels=>labels.every(label=>{
      const range=document.createRange();
      range.selectNodeContents(label);
      return range.getClientRects().length===1 && label.parentElement.scrollWidth<=label.parentElement.clientWidth;
    })), 'Вид животного помещается в одну строку даже рядом с длинным названием породы');
    await secondBreeds.press('ArrowUp');
    await directory.locator('[aria-selected=true]').waitFor();
    assert.equal(await options.last().getAttribute('aria-posinset'),String(total));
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
    const expected=['Акита-ину, Сибирская','Бигль, Своя порода'];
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

    await firstBreeds.fill('Временная порода');
    await firstBreeds.press('Escape');
    await save();
    await signIn('administrator');
    await page.goto('/account');
    await press(page.getByRole('link',{name:/Новые породы · 2/}));
    const review=name=>page.getByRole('form',{name,exact:true});
    const approve=review('Своя порода');
    await approve.waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await press(review('Временная порода').getByRole('button',{name:'Отклонить'}));
    await review('Временная порода').waitFor({state:'detached'});
    await approve.getByLabel('Вид животного').selectOption('dog');
    await press(approve.getByRole('button',{name:'Добавить в справочник'}));
    await page.getByText('Нет пород на проверке.').waitFor();
    await signIn(other.phone);
    await page.goto('/profile');
    await firstBreeds.fill('Временная порода');
    await suggestions.getByText('Добавить «Временная порода»').waitFor();
    await firstBreeds.fill('Своя порода');
    await press(suggestions.getByRole('option',{name:'Своя порода Собаки'}));
    assert.deepEqual(await savedBreeds(),['Своя порода',null]);
    await signIn(buyer.phone);
    await page.goto('/profile');
    assert.deepEqual(await savedBreeds(),[expected[1]+', Временная порода',null]);
  });
});
