'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {read}=require('../uiAssets.mts');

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
        <label>Строка<input id="df-full-address"></label>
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

test('Присоединение React сохраняет начатый ввод адреса, выделение и статус подсказок',async t=>{
  const {shopScreen}=require('../dist/server.cjs');
  const {config}=require('../deskTerms.mts');
  const settings={...config({days:2}),addresses:[],addressVersion:'test'};
  const html=shopScreen({screen:'checkout',kind:'owner',orderKey:'key',token:'token',items:[],
    email:{text:'',limit:160},sections:{settings,points:[],rules:require('../checkoutTerms.mts'),values:{method:'delivery',addr:'new'}}});
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||
    (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined)});
  t.after(()=>browser.close());
  for(const width of [390,1440])await t.test(width+' px',async t=>{
    const mobile=width===390,errors=[];
    const page=await browser.newPage({viewport:{width,height:840},isMobile:mobile,hasTouch:mobile});
    t.after(()=>page.close());
    page.setDefaultTimeout(4000);
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>route.abort());
    const {createHints}=require('../addressHints.mts');
    const requests=[];
    const hints=createHints({
      env:{SHADOW_YANDEX_SUGGEST_KEY:'mock',RAILWAY_PUBLIC_DOMAIN:'ll-shadow-test.up.railway.app'},
      request:async url=>{
        requests.push(new URL(url).searchParams.get('text'));
        const parts=requests.at(-1).includes('Проспект мира')?
          [['COUNTRY','Россия'],['LOCALITY','Москва'],['STREET','проспект Мира']]:
          requests.at(-1).includes('Варшавское')?
          [['COUNTRY','Россия'],['LOCALITY','Москва'],['STREET','Варшавское шоссе'],['HOUSE','94']]:
          [['COUNTRY','Россия'],['PROVINCE','Московская область'],['LOCALITY','Домодедово'],
            ['LOCALITY','деревня Ляхово'],['HOUSE','22']];
        return Response.json({results:[{tags:[parts.at(-1)[0].toLowerCase()],
          address:{component:parts.map(([type,name])=>({kind:[type],name}))}}]});
      }
    });
    await page.exposeFunction('localHints',parts=>hints(parts,{session:{},interactive:true}));
    await page.setContent('<meta name="viewport" content="width=device-width, initial-scale=1">'+html);
    const initial='Москва, ул. Мира, 12, кв. 5, домофон 123';
    const input=page.locator('#df-full-address');
    assert.ok(await input.isHidden());
    await page.getByRole('button',{name:'Добавить адрес',exact:true}).click();
    await input.fill(initial);
    await input.evaluate(el=>{window.original=el;el.setSelectionRange(3,6)});
    for(const entry of ['runtime','address','delivery'])await page.addScriptTag({content:read(entry)});
    const state=await page.evaluate(()=>{
      const form=document.querySelector('form[data-shop]'), city=form.elements.city, street=form.elements.street;
      const fields=window.checkoutAddress(form),line=window.deskAddress(form,fields,()=>{});
      const el=line.input;
      window.closeSuggestions=window.deliveryAddress.suggestions(city,street,()=>{},fields,line,{
        saved:()=>[{city:'Москва',street:'ул. Мира, 12',hasHouse:true,intercom:'NOT_FOR_HINTS'}],
        offline:line.offline,
        async search(_input,_signal,parts){
          window.sent=parts;
          if(parts.street==='ляхово 22'||parts.street.includes('Варшавское')||parts.street.includes('Проспект мира')){
            const {choices,offline}=await window.localHints(parts);
            return {suggestions:choices,offline};
          }
          throw Error('offline');
        }
      });
      return [el===window.original,el===document.activeElement,el.value,el.selectionStart,el.selectionEnd,el.validity.valid];
    });
    assert.deepEqual(state,[true,true,initial,3,6,false]);
    await input.fill('Москва, Мира, 12, кв. 5, домофон 123');
    const option=page.locator('#dc-address-suggestions [role=option]');
    await option.waitFor();
    assert.deepEqual(await page.evaluate(()=>window.sent),{city:'',street:'Москва, Мира, 12'});
    assert.doesNotMatch(await option.textContent(),/123|NOT_FOR_HINTS/);
    const offline=page.getByText('Яндекс временно недоступен',{exact:false});
    assert.ok(await offline.isVisible());
    if(mobile)await option.tap();else await option.click();
    await offline.waitFor({state:'detached'});
    assert.equal(await input.inputValue(),'');
    assert.equal(await page.locator('[name=intercom]').inputValue(),'123');
    assert.equal(await page.locator('[name=flat]').inputValue(),'5');
    assert.equal(await page.locator('#df-parse-address').count(),0);
    await input.fill('ляхово 22, кв. 7, домофон 456');
    const village=option.filter({hasText:'деревня Ляхово, дом 22'});
    await village.waitFor();
    assert.deepEqual(requests,['Ляхово, 22']);
    assert.match(await village.innerText(),/Московская область, Домодедово/);
    if(mobile)await village.tap();else await village.click();
    assert.equal(await input.inputValue(),'');
    assert.equal(await page.locator('[name=city]').inputValue(),'деревня Ляхово');
    assert.equal(await page.locator('[name=street]').inputValue(),'22');
    assert.equal(await page.locator('[name=intercom]').inputValue(),'456');
    assert.equal(await page.locator('[name=flat]').inputValue(),'7');
    assert.equal(await page.locator('form[data-shop]').evaluate(form=>new FormData(form).get('city')),
      'Московская область, Домодедово, деревня Ляхово');
    const street=page.locator('[name=street]');
    await page.locator('[name=city]').fill('Москва');
    await street.fill('проспект Мира, 188Бк3');
    const pasted='г. Москва, Варшавское шоссе д. 94';
    const house=option.filter({hasText:'Варшавское шоссе, 94'});
    await input.focus();
    await input.evaluate((el,value)=>{
      el.value=value;
      el.dispatchEvent(new InputEvent('input',{inputType:'insertFromPaste',bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
    },pasted);
    await house.waitFor();
    assert.equal(await input.evaluate(el=>el.validity.customError),true);
    assert.equal(await street.inputValue(),'проспект Мира, 188Бк3');
    await input.blur();
    assert.equal(await house.isVisible(),false);
    await input.focus();
    await house.waitFor();
    assert.deepEqual(requests.slice(1),Array(2).fill('Москва, Варшавское шоссе д. 94'));
    if(mobile)await house.tap();else await house.click();
    assert.equal(await input.inputValue(),'');
    assert.equal(await street.inputValue(),'Варшавское шоссе, 94');
    const data=await page.locator('form[data-shop]').evaluate(form=>Object.fromEntries(new FormData(form)));
    assert.equal(data.city,'Москва');
    assert.equal(data.street,'Варшавское шоссе, 94');
    assert.equal(data.flat,'');
    assert.equal(data.intercom,'');
    await input.focus();
    await input.evaluate((el,value)=>{
      el.value=value;
      el.dispatchEvent(new Event('change',{bubbles:true}));
    },pasted);
    assert.equal(await input.evaluate(el=>el.validity.customError),true);
    await house.waitFor();
    await street.fill('Варшавское шоссе, 94к2');
    assert.equal(await input.inputValue(),'');
    assert.equal(await input.evaluate(el=>el.validity.valid),true);
    assert.equal(await street.inputValue(),'Варшавское шоссе, 94к2');
    // Android may leave the current word in composition while the buyer
    // waits for results. A paste followed by change must also trigger one search.
    await input.focus();
    const count=requests.length;
    await input.evaluate((el,ime)=>{
      el.value='Проспект мира ';
      el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:ime,
        inputType:ime?'insertCompositionText':'insertFromPaste'}));
      if(!ime)el.dispatchEvent(new Event('change',{bubbles:true}));
    },mobile);
    const avenue=option.filter({hasText:'Москва, проспект Мира'});
    await avenue.waitFor();
    assert.equal(await option.count(),1);
    assert.deepEqual(requests.slice(count),['Москва, Проспект мира']);
    assert.equal(await input.evaluate(el=>el===document.activeElement),true);
    if(mobile)await input.dispatchEvent('compositionend');
    if(mobile)await avenue.tap();else await avenue.click();
    assert.equal(await input.inputValue(),'Москва, проспект Мира, ');
    assert.equal(await input.evaluate(el=>el.validity.customError),true);
    await input.fill('Санкт-Петербург, Невский проспект 13');
    await page.waitForFunction(()=>window.sent.street==='Санкт-Петербург, Невский проспект 13');
    assert.equal(await page.evaluate(()=>window.sent.city),'');
    assert.deepEqual(errors,[]);
  });
});
