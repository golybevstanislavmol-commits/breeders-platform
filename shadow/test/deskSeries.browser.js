'use strict';

// Exercise the React editor in a real dialog from the manager order page.
// The inventory callback is local. No customer data, reservations or writes.
const test=require('node:test');
const assert=require('node:assert/strict');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {page:deskPage}=require('../desk.cts');
const {assets}=require('../v2Checkout.cts');

async function fixture(t){
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  const errors=[];
  t.after(()=>assert.deepEqual(errors,[]));
  const html=String(deskPage({
    settings:{courier_price:0},warehouses:[{id:'Варшавка',name:'Москва'}]
  },{role:'manager',token:'test',identity:{role:'manager',id:'shadow.manager'}}));
  return async function form(width,pricing=false){
    const page=await browser.newPage({viewport:{width,height:850},isMobile:width<600,hasTouch:width<600});
    page.setDefaultTimeout(6000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',async route=>{
      const {pathname}=new URL(route.request().url());
      if(pathname==='/form')return route.fulfill({contentType:'text/html',body:html});
      const asset=assets.get(pathname);
      if(asset&&(asset.type==='text/css'||['/uiRuntime.js','/deskLots.js'].includes(pathname)))
        return route.fulfill({contentType:asset.type+'; charset=utf-8',body:asset.body});
      return route.fulfill({status:204});
    });
    await page.goto('https://shadow.invalid/form');
    await page.evaluate(pricing=>{
      const form=document.querySelector('form.df');
      form.toggleAttribute('data-price-edit',pricing);
      const box=document.createElement('div');
      box.id='df-lot-1';
      box.className='df-lot-block';
      document.querySelector('#df-cart').append(box);
      const line={p:{id:1,sku:'34100028',name:'Тест',pack:'17 кг'},qty:5};
      const state=window.fixture={line,store:'Варшавка',calls:[],response:null};
      const totals=()=>{state.error=state.lots.sync(state.store,'')};
      state.sync=totals;
      state.lots=window.deskLots({
        form,cart:new Map([[1,line]]),dialog:document.querySelector('#df-lots'),
        stores:[['Варшавка','Москва'],['СПБ','Санкт-Петербург']],totals,sizePicker(){},
        stockSeries:async(ids,store)=>{
          state.calls.push(store);
          return state.response;
        }
      });
    },pricing);
    return page;
  };
}

test('Серии · один запрос на склад, повтор чтения и сохранение цены при сбое',async t=>{
  const open=await fixture(t);
  for(const pricing of [false,true]){
    const page=await open(pricing?390:1440,pricing);
    const box=page.locator('#df-lot-1');
    for(const store of ['Варшавка','СПБ']){
      await page.evaluate(store=>{
        window.fixture.store=store;
        window.fixture.sync();
        window.fixture.sync();
      },store);
      await box.locator('.df-warning').waitFor();
      const error=await page.evaluate(()=>window.fixture.error);
      if(pricing){
        assert.equal(error,'');
        assert.match(await box.textContent(),/Цену можно сохранить/);
      }else assert.match(error,/Обновите остатки/);
      assert.doesNotMatch(await box.textContent(),/Под обеспечение/);
    }
    assert.deepEqual(await page.evaluate(()=>window.fixture.calls),['Варшавка','СПБ']);
    await page.evaluate(()=>{window.fixture.response={items:[{
      id:1,sku:'34100028',stockOnly:true,availableUnits:0,units:1
    }]}});
    await box.getByRole('button',{name:'Обновить остатки'}).click();
    await box.locator('.df-lot-supply').waitFor();
    assert.equal(await box.textContent(),'Под обеспечение · 5 шт.');
    assert.equal(await page.evaluate(()=>window.fixture.error),'');
    await page.evaluate(()=>{window.fixture.line.qty=2;window.fixture.sync()});
    assert.equal(await box.textContent(),'Под обеспечение · 2 шт.');
    assert.equal(await page.evaluate(()=>window.fixture.calls.length),3);
    await page.close();
  }
});

test('Всё количество не блокирует применение серии. Остаток идёт под обеспечение, смена склада отменяет выбор',async t=>{
  const open=await fixture(t);
  for(const width of [390,1440]){
    const page=await open(width);
    await page.evaluate(()=>{
      const state=window.fixture;
      state.response={items:[{...state.line.p,units:1,availableUnits:2,tracked:true,supply:true,
        series:[{key:'1'.repeat(32),label:'Серия М',packs:2,freeUnits:2}]}]};
      state.sync();
    });
    const button=page.locator('#df-lot-1 .df-lot-edit');
    const dialog=page.locator('#df-lots');
    const apply=page.locator('#df-lot-apply');
    await button.click();
    await dialog.waitFor();
    await page.locator('#df-lot-manual').click();
    await page.locator('#df-lot-reset').click();
    assert.equal(await apply.isDisabled(),true);
    await page.locator('.df-lot-row input').fill('6');
    assert.equal(await apply.isDisabled(),true);
    await page.locator('.df-lot-all').click();
    assert.equal(await apply.isEnabled(),true);
    assert.match(await page.locator('#df-lot-count').textContent(),/Из серий · 2 шт.\nПод обеспечение · 3 шт./);
    await apply.click();
    await dialog.waitFor({state:'hidden'});
    const line=await page.evaluate(()=>window.fixture.line);
    assert.equal(line.qty,5);
    assert.equal(line.seriesChoice[0].packs,2);
    assert.equal(await page.locator('input[name=remainder_1]').inputValue(),'3');
    await page.evaluate(()=>{window.fixture.line.qty=6;window.fixture.sync()});
    assert.equal(await page.locator('input[name=remainder_1]').inputValue(),'4');
    await button.click();
    await page.evaluate(()=>{window.fixture.store='СПБ';window.fixture.sync()});
    await apply.click();
    assert.equal(await apply.isDisabled(),true);
    assert.match(await page.locator('#df-lot-count').textContent(),/Данные заказа изменились/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    await button.waitFor();
    await button.click();
    await page.locator('#df-lot-auto').click();
    await apply.click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(await page.locator('input[name=remainder_1]').count(),0);
    assert.equal(await page.evaluate(()=>window.fixture.line.seriesChoice),null);
    await page.close();
  }
});
