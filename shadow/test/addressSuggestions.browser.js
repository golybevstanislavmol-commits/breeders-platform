'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {read}=require('../uiAssets');

// Run the shared V2 popover with the original inputs. The adapter is local
// and intentionally completes one lookup after the user switched fields.
test('Подсказки адреса в заказе не подменяют поиск товаров и игнорируют запоздалый ответ',async t=>{
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  for(const width of [390,1440])await t.test('Выбор, отмена и поиск до дома · '+width,async()=>{
    const mobile=width===390;
    const page=await browser.newPage({viewport:{width,height:840},isMobile:mobile,hasTouch:mobile});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{errors.push('Внешний запрос');return route.abort()});
    await page.setContent(`<meta name="viewport" content="width=device-width, initial-scale=1">
      <div id="dc-suggestions">Товары</div>
      <form><label>Город<input name="city" maxlength="80"></label>
        <label>Улица<input name="street" maxlength="200" value="15"></label>
        <div class="df-address-paste"><label>Строка<input id="df-full-address"></label></div>
      </form>`);
    for(const entry of ['runtime','delivery'])await page.addScriptTag({content:read(entry)});
    await page.evaluate(()=>{
      const {toHouse,suggestions}=window.deliveryAddress;
      const {city,street}=document.forms[0].elements;
      const state=window.lookup={queries:[],refreshes:0};
      state.close=suggestions(city,street,()=>state.refreshes++,{
        display:(place,line)=>({place,line,context:'Регион',houseOnly:false}),
        read:()=>({city:city.value,street:street.value==='15'?'дом 15':street.value}),
        load:(place,line)=>{city.value=place;street.value=line}
      },{input:document.getElementById('df-full-address'),choose:item=>{state.chosen=item.label}},{
        async search(input,signal){
          const text=toHouse(input.value);
          state.queries.push(text);
          if(state.queries.length===1)return new Promise(resolve=>{
            state.late=()=>{
              resolve({suggestions:[{city:'Устаревшее',label:'Устаревшее'}]});
              return signal.aborted;
            };
          });
          const cityOnly={city:'Москва',label:'Москва'};
          const address={city:'Москва',street:'Мира, 8',label:'Москва, Мира, 8'};
          return {suggestions:[cityOnly,cityOnly,address,{city:'а'.repeat(81),label:'Не помещается'}]};
        }
      });
    });
    const city=page.locator('[name=city]'),street=page.locator('[name=street]'),line=page.locator('#df-full-address');
    const list=page.locator('#dc-address-suggestions'),options=list.locator('[role=option]');
    await line.fill('Москва, Мира, 8, кв. 23, подъезд 4');
    await page.waitForFunction(()=>!!window.lookup.late);
    await city.fill('Моск');
    await list.waitFor();
    assert.equal(await page.evaluate(()=>window.lookup.late()),true);
    assert.deepEqual(await page.evaluate(()=>window.lookup.queries),['Москва, Мира, 8','Моск']);
    assert.equal(await options.count(),2);
    assert.equal(await city.getAttribute('aria-controls'),'dc-address-suggestions');
    await city.press('ArrowUp');
    await options.nth(1).and(page.locator('[aria-selected=true]')).waitFor();
    await city.press('ArrowDown');
    await options.first().and(page.locator('[aria-selected=true]')).waitFor();
    await city.press('Enter');
    assert.equal(await city.inputValue(),'Москва');
    assert.equal(await street.inputValue(),'дом 15');
    assert.equal(await page.evaluate(()=>window.lookup.refreshes),1);
    await street.fill('Мир');
    await list.waitFor();
    assert.equal(await options.count(),1);
    await street.press('Escape');
    assert.equal(await list.isVisible(),false);
    assert.equal(await street.getAttribute('aria-expanded'),'false');
    await line.fill('Мира, 8');
    await list.waitFor();
    if(mobile)await options.nth(1).tap();
    else await options.nth(1).click();
    assert.equal(await page.evaluate(()=>window.lookup.chosen),'Москва, Мира, 8');
    assert.equal(await page.locator('#dc-suggestions').textContent(),'Товары');
    await page.evaluate(()=>window.lookup.close.dispose());
    assert.equal(await list.count(),0);
    assert.deepEqual(errors,[]);
    await page.close();
  });
});
