'use strict';

// Optional UI regression: node --test test/deskResponsive.browser.js
// Uses a locally installed Playwright and Chromium. Every request is intercepted.
const test=require('node:test');
const assert=require('node:assert/strict');
const {existsSync,readFileSync}=require('node:fs');
const {chromium}=require('playwright');
const {page:deskPage}=require('../desk.cts');
const {base,assets}=require('../v2Checkout.cts');
const defaults=require('../deskDefaults.mts');
const acting=require('../acting.cts');

for(const alias of [null,'manager','lead','admin'])test(
  alias==='admin'?'Администратор без смены роли · выбор и название адреса':
    'Одна форма сохраняет покупателя, цену и серии при смене ширины экрана · '+(alias?'администратор в роли '+alias:'менеджер'),
  async t=>{
  const warehouse='Варшавка',origin='https://shadow.invalid';
  const client={subject:'u27',name:'Тестовый клиент',city:'Москва',phone:'+70000000001',hasAddresses:false};
  const guest={subject:'c411',name:'Клиент без кабинета',phone:'+70000000002',city:'Москва',guest:true};
  const pending={...guest,subject:'c412',phone:'+70000000003',name:'Новый покупатель',pending:true};
  const sku={id:2,sku:'34100028',name:'Корм для кошек',pack:'17 кг',price:0,
    manualPrice:true,store_stock:{[warehouse]:2},partial:true};
  const priced={...sku,id:3,sku:'01210',price:3428,manualPrice:false};
  const lot={key:'1'.repeat(32),label:'Серия А',packs:2,freeUnits:2};
  const direct=alias==='admin',role=alias||'manager';
  const session={role,token:'local',profile:{},identity:{role,id:'shadow.'+role,version:'test'},
    ...(alias&&!direct&&{admin:{id:99,role:'admin'}})};
  const store={profiles:new Map()};
  const options={
    managers:[{name:'Менеджер',id:7,revision:1,value:'7:1'}],
    warehouses:[{name:'Москва',id:warehouse},{name:'Санкт-Петербург',id:'СПБ'}],
    pickup:[{point:warehouse,city:'Москва',address:'Первая, 1'},{point:'СПБ',city:'СПб',address:'Вторая, 2'}],
    settings:{courier_price:300,free_from:20000}
  };
  const decorate=html=>alias&&!direct?acting.decorate(String(html),session):String(html);
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:850},serviceWorkers:'block',hasTouch:direct});
  page.setDefaultTimeout(5000);
  const unexpected=[],posted=[],quotes=[],queries=[];
  page.on('pageerror',error=>unexpected.push(error.message));
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(url.origin===origin){
      const document=body=>route.fulfill({contentType:'text/html; charset=utf-8',body:decorate(body)});
      if(path===base+'/new'&&req.method()==='GET'&&['a45388','a701'].includes(url.searchParams.get('repeat'))){
        const id=url.searchParams.get('repeat'),returning=id==='a45388';
        const lines=[{p:priced,qty:3,price:null}];
        if(!returning)lines.unshift({p:sku,qty:2,price:null});
        const repeat={id,label:returning?'№ 19467':'№ 701',href:'/history/'+id,details:{},lines};
        return document(deskPage({...options,working:true},session,returning?guest:pending,repeat));
      }
      if(path===base){
        const routed=url.searchParams.has('routed');
        const fresh=url.searchParams.has('fresh');
        const settings=routed?{...options.settings,delivery:{enabled:true}}:options.settings;
        return document(deskPage({...options,working:routed||fresh,settings,defaults:defaults.resolve(store,session,options)},session,fresh?null:client));
      }
      if(path===base+'/clients'&&url.searchParams.get('info')==='phone'){
        const phone=new URLSearchParams(req.postData()).get('phone');
        const conflict=require('../phoneRules.mts').normalize(phone)===client.phone;
        return route.fulfill({json:{items:conflict?[client]:[],conflict}});
      }
      if(path===base+'/history')return route.fulfill({json:{items:Array.from({length:41},(_,i)=>({
        ref:'a'+(i+1),day:i===40?'31.12.2026':'01.01.2027',label:'№ '+(i+1)
      }))}});
      if(path===base+'/addresses/suggest')return route.fulfill({json:{choices:[]}});
      if(path===base+'/quote'){
        const body=new URLSearchParams(req.postData());
        quotes.push(body.get('goods'));
        const zone={active:true,id:'msk',name:'Север',warehouse:'Москва',price:125.25,freeFrom:9000,days:[1,4]};
        const quote=require('../../src/delivery/engine').quoteZone(zone,Number(body.get('goods')));
        return route.fulfill({json:{quote,ticket:'preview'}});
      }
      if(path==='/profile'){
        const post=req.method()==='POST',b=Object.fromEntries(new URLSearchParams(req.postData()||''));
        if(post&&b.token!==session.token)return route.fulfill({status:403});
        return defaults.handle({session,store,options,post,b,
          send:(status,body,type)=>type==='application/json'?route.fulfill({status,body,contentType:type}):document(body),
          redirect:()=>route.fulfill({body:'OK'})});
      }
      if(path==='/style.css')return route.fulfill({contentType:'text/css',body:''});
      if(path==='/shadow-shell.css')return route.fulfill({contentType:'text/css',body:readFileSync(__dirname+'/../shell.css')});
      if(path.startsWith('/brand/')||path==='/favicon.ico')return route.fulfill({status:204});
      const asset=assets.get(path);
      if(asset)return route.fulfill({contentType:asset.type+'; charset=utf-8',body:asset.body});
      if(path===base+'/addresses')return route.fulfill({json:{items:[]}});
      if(path===base+'/products'){
        const q=url.searchParams.get('q');
        if(url.searchParams.has('facets'))return route.fulfill({json:{
          groups:[
            {key:'brand',label:'Бренд',values:[{value:'bowl',label:'BOWL WOW',count:1},{value:'fint',label:'Fint',count:3}]},
            {key:'pack',label:'Фасовка',view:'slider',values:[]}
          ],total:url.searchParams.has('brand')?1:4,stops:[500,17000]
        }});
        queries.push(url.searchParams);
        if(q==='pages')return route.fulfill({json:url.searchParams.has('offset')?
          {items:[priced],total:2,next:null}:{items:[sku],total:2,next:1}});
        if(q==='changed')return route.fulfill({json:{items:[{...priced,sku:'changed'}],total:1}});
        return route.fulfill({json:{items:[q===priced.sku?priced:sku],total:1}});
      }
      if(path===base+'/product-series')return route.fulfill({json:{items:[{...sku,series:[lot],stock:2,
        supply:true,tracked:true,limit:2,units:1,availableUnits:2},{...priced,stockOnly:true,stock:5,limit:5,units:1}]}});
      if(path===base+'/new'&&req.method()==='POST'){
        posted.push(new URLSearchParams(req.postData()));
        return route.fulfill({json:{url:'/saved'}});
      }
      if(path==='/saved')return route.fulfill({body:'OK'});
    }
    unexpected.push(path);
    return route.abort();
  });
  const by=selector=>page.locator(selector);
  const resize=async width=>{
    await page.setViewportSize({width,height:800});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Ширина '+width);
  };
  await page.goto(origin+base);
  if(direct){
    assert.equal(await by('.ll-preview-bar').count(),0);
    for(const width of [390,1440]){
      await resize(width);
      await t.test('Администратор · '+width,()=>checkAdminAddress(page,width===390));
    }
    assert.deepEqual(unexpected,[]);
    return;
  }
  assert.equal(await by('.ll-preview-bar').count(),alias?1:0);
  assert.equal(await by('.ll-head .ll-who,[action="/logout"]').count(),0);
  if(alias)assert.ok(await by('body > .ll-preview-bar').evaluate(el=>
    getComputedStyle(el).position==='static'&&el.getBoundingClientRect().bottom<=document.querySelector('header').getBoundingClientRect().top+1));
  const form=await by('form[data-shadow]').elementHandle();
  assert.equal(await by('#df-amount').innerText().then(s=>s.replace(/\D/g,'')),'0');
  await by('[name=order_manager]').selectOption('7:1');
  await by('[name=orderWarehouse]').selectOption(warehouse);
  await by('.desk-defaults').getByText(/Первый выбор сохранён/).waitFor();
  assert.equal(defaults.resolve(store,session,options).warehouse.id,warehouse);
  await by('[name=method][value=pickup] + span').click();
  await by('.desk-places summary').click();
  await by('[name=point][value="0"]').check();
  assert.equal(await by('#df-picker-open').isVisible(),true);
  assert.equal(await by('#df-add-products').count(),0);
  assert.equal(await by('button[aria-controls="df-picker"]').count(),1);
  await by('#df-picker-open').click();
  await by('#df-product').fill(sku.sku);
  await by('#df-products .dd-series').getByText(/Серия А/).waitFor();
  await by('#df-products .df-add').click();
  await by('#df-products .dd-input').fill('8017');
  const card=await by('#df-products .df-item').elementHandle();
  const checkSeriesPreview=async()=>{
    const series=by('#df-products .dd-series');
    assert.equal(await series.isVisible(),true);
    assert.match(await series.innerText(),/Серия А · 2 шт/);
    assert.equal(await by('#df-picker [aria-controls="df-lots"],#df-products .dd-series :is(button,a,input,select)').count(),0);
  };
  await checkSeriesPreview();
  await resize(360);
  assert.ok(await card.evaluate(n=>n.isConnected));
  assert.equal(await by('#df-products .dd-input').inputValue(),'8017');
  for(let n=1;n<5;n++)await by('#df-products .dd-plus').click();
  await checkSeriesPreview();
  await by('#df-picker-done').click();
  await by('#df-cart .df-lot-edit').click();
  await by('#df-lot-manual').click();
  await by('#df-lots .df-lot-all').click();
  await resize(1280);
  await by('#df-lot-apply').click();
  await by('#df-picker-open').click();
  await by('#df-product').fill(sku.sku);
  await by('#df-products .dd-series').getByText(/Серия А/).waitFor();
  await checkSeriesPreview();
  await by('#df-picker-done').click();
  for(const width of [320,380,768,1024,1440,390]){
    await resize(width);
    assert.ok(await form.evaluate(n=>n.isConnected));
    assert.equal(await by('#df-cart .df-item').count(),1);
    assert.equal(await by('#df-amount').innerText().then(s=>s.replace(/\D/g,'')),'40085');
    assert.match(await by('#df-lot-2').innerText(),/Вручную/);
    assert.match(await by('#df-lot-2').innerText(),/Под обеспечение · 3/);
  }
  assert.equal(await by('.df-submit').evaluate(n=>n.inert||n.disabled),false);
  await by('.df-submit').click();
  await page.waitForURL(origin+'/saved');
  assert.deepEqual(unexpected,[]);
  assert.equal(posted.length,1);
  const [body]=posted;
  for(const [k,v] of Object.entries({subject:client.subject,orderWarehouse:warehouse,order_manager:'7:1',point:'0',remainder_2:'3'})){
    assert.deepEqual(body.getAll(k),[v],k);
  }
  const [line]=JSON.parse(body.get('lines'));
  assert.equal(line.sku,sku.sku);
  assert.equal(line.customPrice,'8017');
  assert.equal(line.qty,5);
  assert.deepEqual(line.seriesChoice,[{key:lot.key,packs:2}]);
  await page.goto(origin+'/profile');
  const profile=by('form[action="/profile"]');
  assert.equal(await profile.locator('[name=orderWarehouse]').inputValue(),warehouse);
  await profile.locator('[name=orderWarehouse]').selectOption('СПБ');
  await Promise.all([page.waitForNavigation(),profile.locator('button[value=save]').click()]);
  await page.goto(origin+base);
  assert.equal(await by('[name=orderWarehouse]').inputValue(),'СПБ');
  assert.equal(await by('[name=order_manager]').inputValue(),'7:1');
  if(!alias)await t.test('Фильтры · несохранённый выбор, поиск бренда, веса и цены в одной форме',async()=>{
    await resize(390);
    await by('#df-picker-open').click();
    await by('#df-filters-open').click();
    const selected=by('#df-filters label').filter({hasText:'BOWL WOW'});
    await selected.click();
    await by('#df-filters .df-close').click();
    await by('#df-filters-open').click();
    await selected.waitFor();
    assert.equal(await selected.locator('input').isChecked(),false);
    await by('#df-filters .brand-search').fill('bowl');
    assert.equal(await by('#df-filters .df-options label:visible').count(),1);
    await selected.click();
    await resize(1440);
    await by('#df-filters [name=wmin]').selectOption('17000');
    await by('#df-filters [name=wmax]').selectOption('500');
    assert.equal(await by('#df-filters form').evaluate(f=>f.checkValidity()),false);
    await by('#df-filters [name=wmax]').selectOption('');
    await by('#df-filters [name=pmin]').fill('100');
    await by('#df-filters-apply').filter({hasText:/Показать · 1/}).waitFor();
    await by('#df-filters-apply').click();
    await by('#df-products .df-item').waitFor();
    assert.equal(await by('#df-filters-count').textContent(),'3');
    assert.equal(queries.at(-1).get('brand'),'bowl');
    assert.equal(queries.at(-1).get('pmin'),'100');
    assert.equal(queries.at(-1).get('wmin'),'17000');
    await by('#df-chips .chip-x').filter({hasText:'BOWL WOW'}).click();
    await by('#df-products .df-item').waitFor();
    assert.equal(queries.at(-1).has('brand'),false);
    await by('#df-chips .df-clear').click();
    await by('#df-products .df-item').waitFor();
    assert.equal(queries.at(-1).has('wmin'),false);
    assert.equal(await by('#df-filters-count').isHidden(),true);
    await by('#df-picker-done').click();
  });
  if(!alias)await t.test('У менеджера тариф и итог соответствуют складу и сумме товаров',async()=>{
    await page.goto(origin+base+'?routed=1');
    assert.equal(await by('[name=orderWarehouse]').inputValue(),'СПБ');
    await by('#df-picker-open').click();
    await by('#df-product').fill(sku.sku);
    await by('#df-products .df-add').click();
    await by('#df-products .dd-input').fill('8017,15');
    await by('#df-picker-done').click();
    assert.ok(await by('[name=street]').isHidden());
    await resize(390);
    await page.evaluate(()=>window.scrollTo(0,0));
    await by('.desk-review button').click();
    assert.ok(await by('#df-add-address').evaluate(el=>el===document.activeElement));
    await by('#df-add-address').click();
    await by('[name=city]').fill('Москва');
    await by('[name=street]').fill('Мира, 12');
    await by('.dc-status').filter({hasText:/выберите склад Москва/i}).waitFor();
    const money=async selector=>(await by(selector).textContent()).replace(/\s+/gu,'');
    assert.equal(await money('#df-amount'),'8017,15₽');
    assert.equal(await by('.df-submit').isDisabled(),true);
    assert.match(await by('.desk-review small').textContent(),/без доставки/i);
    await by('form.df [name=orderWarehouse]').selectOption(warehouse);
    assert.match(await by('.dc-status').textContent(),/Север/);
    assert.equal(await money('#df-cost'),'8017,15₽');
    assert.equal(await money('#df-fee'),'125,25₽');
    assert.equal(await money('#df-amount'),'8142,40₽');
    assert.equal(await money('.desk-review strong'),'8142,40₽');
    assert.doesNotMatch(await by('.df-total').textContent(),/null/);
    await resize(1280);
    await by('form.df [name=orderWarehouse]').selectOption('СПБ');
    assert.equal(await money('#df-amount'),'8017,15₽');
    assert.equal(await by('.df-submit').isDisabled(),true);
    await by('form.df [name=orderWarehouse]').selectOption(warehouse);
    assert.deepEqual(quotes,['8017.15']);
    await by('#df-cart .df-controls input').fill('2');
    await by('#df-fee').filter({hasText:'Бесплатно'}).waitFor();
    assert.equal(await money('#df-amount'),'16034,30₽');
    assert.deepEqual(quotes,['8017.15','16034.3']);
    await by('#df-cart .df-controls input').fill('1');
    await by('.dc-status').filter({hasText:/125,25/}).waitFor();
    assert.equal(await money('#df-amount'),'8142,40₽');
    await by('.df-submit').click();
    await page.waitForURL(origin+'/saved');
    assert.equal(posted.at(-1).get('expected_delivery'),'125.25');
    await page.goto(origin+base);
  });
  if(!alias)await t.test('Дата прошлого заказа и догрузка после 40 позиций без повторного поиска',async()=>{
    await page.goto(origin+base);
    await page.getByText('Выбрать прошлый заказ',{exact:true}).click();
    await by('#df-selected .df-results a').first().waitFor();
    assert.equal(await by('#df-selected .df-results a').count(),20);
    for(let i=0;i<2;i++)await page.getByText(/Показать ещё ·/).click();
    assert.equal(await by('#df-selected .df-results a').count(),41);
    const selector=by('#df-selected select');
    for(const width of [390,1440]){
      await resize(width);
      await selector.selectOption('31.12.2026');
      assert.equal(await by('#df-selected .df-results a').count(),1);
      assert.match(await by('#df-selected .df-results a').getAttribute('href'),/repeat=a41&subject=u27/);
      await selector.selectOption('');
    }
  });
  if(!alias)await t.test('Клиент с покупками без кабинета сразу получает заказ с ценами и доставкой',async()=>{
    await page.goto(origin+base+'/new?repeat=a45388&subject='+guest.subject);
    await by('[name=order_manager]').selectOption('7:1');
    await by('[name=orderWarehouse]').selectOption(warehouse);
    await by('#df-add-address').click();
    await by('[name=city]').fill('Москва');
    await by('[name=street]').fill('Мира, 12');
    const money=async selector=>(await by(selector).innerText()).replace(/\s+/gu,'');
    for(const width of [390,1440]){
      await resize(width);
      assert.equal(await by('[name=subject]').inputValue(),guest.subject);
      const selected=await by('#df-selected').innerText();
      assert.ok(selected.includes(guest.name)&&selected.includes(guest.phone));
      assert.equal(await by('#df-pending:visible, #df-find:visible, #df-change:visible').count(),0);
      assert.doesNotMatch(await by('form.df').innerText(),/заявк|одобрени/iu);
      assert.equal(await by('.df-submit').innerText(),'Создать заказ');
      assert.equal(await by('[name=orderWarehouse]').inputValue(),warehouse);
      assert.ok(await by('[name=payment]').isVisible());
      assert.equal(await by('#df-cart .df-pricing input').inputValue(),'3428');
      assert.equal(await money('#df-cost'),'10284₽');
      assert.equal(await money('#df-fee'),'300₽');
      assert.equal(await money('#df-amount'),'10584₽');
    }
    await by('.df-submit').click();
    await page.waitForURL(origin+'/saved');
    const order=posted.at(-1);
    for(const [k,v] of Object.entries({subject:guest.subject,repeat_id:'a45388',method:'courier',
      orderWarehouse:warehouse,order_manager:'7:1',street:'Мира, 12',expected_delivery:'300'}))
      assert.equal(order.get(k),v,k);
    assert.ok(order.get('payment'));
    assert.deepEqual(JSON.parse(order.get('lines')),[{id:priced.id,sku:priced.sku,qty:3,price:priced.price,seriesChoice:null}]);
  });
  if(!alias)await t.test('Проверка номера игнорирует запоздалый ответ, выбор клиента сохраняет имя и доставку',async()=>{
    await page.goto(origin+base+'?fresh=1');
    assert.equal(await by('script[src^="/deskBuyerLookup.js"]').count(),0);
    await by('#df-create').click();
    await by('#df-new [name=name]').fill('Мария');
    await by('#df-add-address').click();
    await by('[name=street]').fill('Мира, 12');
    const phone=by('#df-new [name=phone]');
    const panel=by('#df-buyer-lookup');
    // The first request can deliver a late response even after cancellation.
    await page.evaluate(client=>{
      const original=window.fetch;
      window.fetch=(url,options)=>{
        if(!String(url).endsWith('/clients?info=phone'))return original(url,options);
        window.fetch=original;
        return new Promise(resolve=>{
          window.releaseLookup=()=>{
            resolve(Response.json({conflict:true,items:[client]}));
            return options.signal.aborted;
          };
        });
      };
    },client);
    await phone.fill(client.phone);
    await page.waitForFunction(()=>!!window.releaseLookup);
    const route=origin+base+'/clients?info=phone';
    await page.route(route,req=>req.fulfill({json:{conflict:true,items:[]}}),{times:1});
    await phone.fill(pending.phone);
    await panel.getByText(/доступной карточки/).waitFor();
    assert.equal(await page.evaluate(()=>window.releaseLookup()),true);
    assert.equal(await panel.locator('button').count(),0);
    await page.route(route,req=>req.fulfill({json:{conflict:true,items:[{...guest,name:''}]}}),{times:1});
    await phone.fill(guest.phone);
    await panel.locator('.df-match').waitFor();
    assert.equal(await by('[name=subject]').inputValue(),'new');
    await panel.locator('.df-match').click();
    assert.equal(await by('[name=subject]').inputValue(),guest.subject);
    assert.equal(await by('[name=buyer_name]').inputValue(),'Мария');
    assert.equal(await by('[name=street]').inputValue(),'Мира, 12');
    assert.equal(await panel.isVisible(),false);
  });
  if(!alias)await t.test('Нового клиента менеджер добавляет в обычном заказе с ценами, доставкой и проверкой телефона',async()=>{
    const phone='+7 (900) 000-00-04',name='Новый клиент',kennel='Созвездие';
    const money=async selector=>(await by(selector).innerText()).replace(/\s+/gu,'');
    await page.goto(origin+base+'?fresh=1');
    await resize(390);
    await by('#df-client').fill('89000000004');
    await by('#df-create').click();
    assert.equal(await by('#df-new [name=phone]').inputValue(),phone);
    await by('#df-new [name=kind]').selectOption('breeder');
    await by('#df-new [name=name]').fill(name);
    await by('.desk-kennel summary').click();
    await by('[name=kennel_names]').fill(kennel);
    await by('[name=orderWarehouse]').selectOption(warehouse);
    await by('#df-add-address').click();
    await by('[name=addr_label]').fill('Питомник');
    await by('[name=city]').fill('Москва');
    await by('[name=street]').fill('Мира, 12');
    await by('[name=payment]').selectOption('online');
    await by('#df-picker-open').click();
    await by('#df-product').fill(priced.sku);
    await by('#df-products .df-item').filter({hasText:priced.sku}).locator('.df-add').click();
    await by('#df-picker-done').click();
    await by('.df-submit:enabled').waitFor();
    for(const width of [390,1440]){
      await resize(width);
      assert.equal(await by('[name=subject]').inputValue(),'new');
      assert.doesNotMatch(await by('form.df').innerText(),/заявк|одобрени|Выбрать прошлый заказ/iu);
      assert.equal(await by('.df-submit').innerText(),'Создать заказ');
      assert.ok(await by('[name=payment]').isVisible());
      assert.equal(await money('#df-cost'),'3428₽');
      assert.equal(await money('#df-fee'),'300₽');
      assert.equal(await money('#df-amount'),'3728₽');
    }
    await by('#df-new [name=phone]').fill(client.phone);
    await by('#df-buyer-lookup .df-match').waitFor();
    assert.equal(await by('.df-submit').isVisible(),false);
    assert.equal(await by('#df-phone-conflict').isVisible(),true);
    await by('#df-new [name=phone]').fill(phone);
    await by('.df-submit').click();
    await page.waitForURL(origin+'/saved');
    const order=posted.at(-1);
    for(const [k,v] of Object.entries({subject:'new',kind:'breeder',name,phone,kennel_names:kennel,order_manager:'7:1',
      orderWarehouse:warehouse,method:'courier',city:'Москва',street:'Мира, 12',addr_label:'Питомник',payment:'online',expected_delivery:'300'}))
      assert.deepEqual(order.getAll(k),[v],k);
    assert.deepEqual(JSON.parse(order.get('lines')),[{id:priced.id,sku:priced.sku,qty:1,price:priced.price,seriesChoice:null}]);
  });
  if(!alias||alias==='lead'){
    if(page.url()!==origin+base)await page.goto(origin+base);
    const width=alias?1440:390;
    await resize(width);
    await t.test('Адрес после смены клиента и адреса из заказов Shadow · '+width,()=>checkAddresses(page,client));
  }
  if(!alias)await t.test('При повторе для архивного контакта на проверке доступна только заявка',async()=>{
    await page.goto(origin+base+'/new?repeat=a701&subject='+pending.subject);
    for(const width of [390,1440]){
      await resize(width);
      assert.equal(await by('[name=subject]').inputValue(),pending.subject);
      assert.ok((await by('#df-selected').innerText()).includes(pending.name));
      assert.equal(await by('#df-find:visible, #df-change:visible, [data-approved-only]:visible').count(),0);
      assert.equal(await by('#df-cart .df-item').count(),2);
      assert.equal(await by('.df-submit').innerText(),'Сохранить заявку');
      assert.match(await by('#df-pending').innerText(),/без цен/);
      assert.match(await by('.df-main > .df-repeat').innerText(),/Повтор заказа № 701/);
      assert.doesNotMatch(await by('form.df').innerText(),/Цены обновлены|Сумма заказа|₽|Подарок/);
    }
    await by('.df-submit').click();
    await page.waitForURL(origin+'/saved');
    const body=posted.at(-1);
    assert.equal(body.get('subject'),pending.subject);
    assert.equal(body.get('name'),pending.name);
    assert.equal(body.get('phone'),'');
    assert.deepEqual(JSON.parse(body.get('lines')),[{id:2,sku:sku.sku,qty:2},{id:3,sku:'01210',qty:3}]);
    for(const field of ['payment','street','r_phone','orderWarehouse','order_manager'])assert.ok(!body.has(field));
  });
  if(!alias)await t.test('Подбор с клавиатуры. Догрузка переводит фокус, смена артикула не меняет исходную позицию',async()=>{
    await resize(1280);
    await page.goto(origin+base);
    await by('#df-picker-open').click();
    await by('#df-product').fill('pages');
    await by('.df-more').waitFor();
    await by('#df-product').press('ArrowDown');
    assert.ok(await by('#df-products .df-add').evaluate(button=>button===document.activeElement));
    await by('.df-more').press('Enter');
    const next=by('#df-products .df-item').nth(1);
    await next.waitFor();
    assert.ok(await next.evaluate(row=>row.contains(document.activeElement)));
    await next.locator('.df-add').click();
    await next.locator('.dd-plus').click();
    await by('#df-product').fill('changed');
    await by('#df-products .df-info small').filter({hasText:'changed'}).waitFor();
    assert.equal(await by('#df-products .dd-plus:visible').count(),0);
    await by('#df-products .df-add').click();
    assert.equal(await by('#df-cart .df-controls input').inputValue(),'2');
    assert.match(await by('#df-cart .df-info').textContent(),/01210/);
  });
  assert.deepEqual(unexpected,[]);
});

async function checkAdminAddress(page,touch){
  const saved={city:'Москва',street:'ул. Почтовая, 8',addr_label:'Работа',label:'Из заказа',flat:'21',entrance:'2',floor:'3',intercom:'444'};
  const routes='**'+base+'/addresses';
  const book=route=>route.fulfill({json:{items:[saved]}});
  const requests=[];
  const lookup=route=>{
    const data=Object.fromEntries(new URLSearchParams(route.request().postData()));
    requests.push(data);
    const choices=data.street.includes('Варшавское')?[{city:'Москва',street:'Варшавское шоссе, 94',hasHouse:true}]:
      data.street==='Проспект мира'?[{city:'Москва',street:'проспект Мира',hasHouse:false}]:
      data.city==='Трои'?[{city:'Троицк',street:'',hasHouse:false}]:[];
    return route.fulfill({json:{choices}});
  };
  await page.route(routes,book);
  await page.route(routes+'/suggest',lookup);
  try{
    const by=k=>page.locator('[name='+k+']');
    const title=page.getByLabel('Название адреса',{exact:true});
    const full=page.locator('#df-full-address');
    const pick=async el=>touch?el.tap():el.click();
    const option=s=>page.getByRole('option',{name:s,exact:true});
    const savedRow=page.locator('#df-address-list .df-address');
    // A direct admin can start with the address before finding a buyer.
    const url=new URL(base,page.url()).href;
    await page.goto(url+'?fresh=1');
    await pick(page.locator('#df-add-address'));
    await title.fill('Питомник');
    await full.fill('г. Москва, Варшавское шоссе д. 94');
    await pick(option('Москва, Варшавское шоссе, 94'));
    assert.equal(await by('city').inputValue(),'Москва');
    assert.equal(await by('street').inputValue(),'Варшавское шоссе, 94');
    assert.equal(await title.inputValue(),'Питомник');
    await page.goto(url);
    await pick(savedRow);
    assert.match(await savedRow.innerText(),/Работа/);
    assert.equal(await title.inputValue(),'Работа');
    await title.fill('Офис');
    // The address is already saved. An unavailable provider must not cause a second house prompt.
    await full.fill('Почтовая');
    await pick(option('Москва, ул. Почтовая, 8'));
    assert.equal(await full.inputValue(),'');
    assert.equal(await title.inputValue(),'Офис');
    await pick(savedRow);
    await by('street').fill('Варшавское шоссе, 94');
    await pick(option('Москва, Варшавское шоссе, 94'));
    assert.equal(await by('street').inputValue(),'Варшавское шоссе, 94');
    for(const k of ['flat','entrance','floor','intercom'])assert.equal(await by(k).inputValue(),'',k);
    await pick(savedRow);
    await by('city').fill('Трои');
    await pick(option('Троицк'));
    for(const k of ['street','flat','entrance','floor','intercom'])assert.equal(await by(k).inputValue(),'',k);
    await full.fill('Нет совпадений');
    await page.getByText('Нет подходящих адресов.',{exact:false}).waitFor();
    await full.fill('Проспект мира ');
    await option('Москва, проспект Мира').waitFor();
    assert.deepEqual(requests.at(-1),{city:'Троицк',street:'Проспект мира',token:'local'});
    await pick(option('Москва, проспект Мира'));
    assert.match(await full.inputValue(),/проспект Мира/);
    await full.fill('г. Москва, Варшавское шоссе д. 94');
    await pick(option('Москва, Варшавское шоссе, 94'));
    assert.equal(await by('city').inputValue(),'Москва');
    assert.equal(await by('street').inputValue(),'Варшавское шоссе, 94');
    assert.equal(await title.inputValue(),'Работа');
    assert.ok(requests.every(q=>Object.keys(q).every(k=>['city','street','token'].includes(k))));
  }finally{
    await page.unroute(routes,book);
    await page.unroute(routes+'/suggest',lookup);
  }
}

async function checkAddresses(page,client){
  const by=selector=>page.locator(selector);
  const saved={city:'Москва',street:'ул. Почтовая, 8',flat:'18',entrance:'1',floor:'4',intercom:'99771'};
  const draft={city:'Московская область, г. Чехов',street:'ул. Новая, 1',flat:'21',entrance:'3',floor:'7',intercom:'88772'};
  const read=()=>by('form.df').evaluate(form=>{
    const data=new FormData(form);
    return Object.fromEntries(Array.from(form.querySelectorAll('.df-addr input'),n=>[n.name,data.get(n.name)]));
  });
  let next,delayed;
  const subjects=[];
  await page.route('**'+base+'/clients',route=>route.fulfill({json:{items:[next]}}));
  await page.route('**'+base+'/addresses',route=>{
    const subject=new URLSearchParams(route.request().postData()).get('subject');
    subjects.push(subject);
    if(subject==='u28'){delayed=route;return}
    if(subject==='u29')return route.fulfill({json:{items:[]}});
    return route.fulfill({json:{items:[saved]}});
  });
  await page.route('**'+base+'/addresses/suggest',route=>route.fulfill({json:{choices:[]}}));
  const change=()=>by('#df-change').click();
  const select=async(c=client)=>{
    next=c;
    await by('#df-client').fill(c.name);
    await by('#df-clients .df-match').click();
  };
  await page.reload();
  const row=by('#df-address-list .df-address');
  await row.waitFor();
  const add=page.getByRole('button',{name:'Добавить адрес',exact:true});
  assert.ok(await add.isHidden());
  assert.deepEqual(subjects,[client.subject]);
  assert.equal((await read()).street,'');
  assert.ok(!(await row.textContent()).includes(saved.intercom));
  await row.click();
  assert.deepEqual(await read(),saved);
  const pasted='г. Москва, Варшавское шоссе д. 94';
  const full=by('#df-full-address');
  const house={city:'Москва',street:'Варшавское шоссе, 94',hasHouse:true};
  const provider=async route=>{
    const data=new URLSearchParams(route.request().postData());
    assert.equal(data.get('city'),'');
    assert.equal(data.get('street'),pasted);
    await route.fulfill({json:{choices:[house]}});
  };
  await page.route('**'+base+'/addresses/suggest',provider);
  await full.focus();
  await full.evaluate((el,text)=>{
    el.value=text;
    el.dispatchEvent(new Event('change',{bubbles:true}));
  },pasted);
  assert.equal(await full.evaluate(el=>el.checkValidity()),false);
  await by('#dc-address-suggestions [role=option]').filter({hasText:house.street}).click();
  assert.equal(await full.evaluate(el=>el.checkValidity()),true);
  assert.equal(await full.inputValue(),'');
  assert.deepEqual(await read(),{city:house.city,street:house.street,flat:'',entrance:'',floor:'',intercom:''});
  await page.unroute('**'+base+'/addresses/suggest',provider);
  const hint=page.waitForRequest(req=>req.url().endsWith('/addresses/suggest'));
  await by('#df-full-address').fill(draft.city+', '+draft.street+', кв. 21, подъезд 3, этаж 7, домофон 88772');
  const query=new URLSearchParams((await hint).postData());
  assert.equal(query.get('street'),draft.city+', '+draft.street);
  assert.deepEqual([...query.keys()].sort(),['city','street','token']);
  await by('#df-full-address').press('Enter');
  assert.deepEqual(await read(),draft);
  await by('[name=addr_label]').fill('Дом');
  await change();
  assert.equal(await by('[name=addr_label]').inputValue(),'');
  assert.ok(Object.values(await read()).every(v=>v===''));
  await select({...client,subject:'u28',city:'Омск'});
  await by('#df-address-list').getByText('Загружаем адреса…').waitFor();
  assert.deepEqual(await read(),{city:'Омск',street:'',flat:'',entrance:'',floor:'',intercom:''});
  await change();
  await select();
  await row.waitFor();
  await delayed.fulfill({json:{items:[{...saved,street:'Другая, 9'}]}});
  assert.deepEqual(await read(),draft);
  assert.equal(await by('[name=addr_label]').inputValue(),'Дом');
  assert.match(await row.textContent(),/Почтовая/);
  await change();
  await select({...client,subject:'u29',city:'Омск'});
  await add.waitFor();
  assert.ok(await by('[name=street]').isHidden());
  await add.click();
  assert.ok(await by('#df-full-address').evaluate(el=>el===document.activeElement));
  assert.equal(await by('[name=city]').inputValue(),'Омск');
  await by('[name=street]').fill('Лесная, 7');
  await change();
  await select({...client,subject:'u29',city:'Омск'});
  assert.ok(await by('[name=street]').isVisible());
  assert.equal((await read()).street,'Лесная, 7');
  await change();
  await add.click();
  await by('[name=street]').fill('Ввели вручную, 8');
  await select();
  assert.equal((await read()).street,'Ввели вручную, 8');
  assert.equal((await read()).intercom,'');
  await row.click();
  await change();
  await select({...client,phone:'+70000000002'});
  assert.equal((await read()).intercom,'');
  await row.click();
  await by('[name=who]').check();
  await change();
  await select({...client,phone:'+70000000002'});
  assert.equal((await read()).street,'');
  await row.click();
  await by('[name=method][value=pickup] + span').click();
  await change();
  await select({...client,phone:'+70000000002'});
  await by('[name=method][value=courier] + span').click();
  assert.equal((await read()).street,'');
  await row.click();
  const count=subjects.length;
  for(const flag of ['pending','stopped']){
    await change();
    await select({...client,phone:'+70000000002',[flag]:true});
    assert.equal((await read()).intercom,'');
    assert.equal(await row.count(),0);
  }
  await change();
  await by('#df-create').click();
  assert.equal((await read()).street,'');
  assert.equal(subjects.length,count);
  assert.ok(await add.isVisible());
  assert.equal(await by('[name=street]').evaluate(el=>el.reportValidity()),false);
  assert.ok(await by('[name=street]').isVisible());
  assert.ok(await add.isHidden());
  await change();
  await select();
  await row.click();
  await change();
  await page.reload();
  await row.waitFor();
  assert.equal((await read()).intercom,'');
  // Keyboard selection keeps local apartment and code fields. A later edit
  // must not silently prepend the district from the previous locality.
  const suggestion={city:draft.city,street:'д. 7',hasHouse:true};
  await page.route('**'+base+'/addresses/suggest',route=>route.fulfill({json:{choices:[suggestion]}}));
  const line=by('#df-full-address');
  await line.fill('Чехов, 7, кв. 21, подъезд 3, этаж 7, домофон 88772');
  await by('.dc-suggestions [role=option]').filter({hasText:'Чехов'}).waitFor();
  await line.press('ArrowDown');
  await line.press('Enter');
  assert.equal(await line.inputValue(),'');
  assert.equal(await by('[name=city]').inputValue(),'Чехов');
  assert.equal(await by('[name=street]').inputValue(),'7');
  assert.match(await by('[data-street-title]').innerText(),/^Дом/);
  assert.match(await by('#dc-locality').innerText(),/Московская область/);
  assert.deepEqual(await read(),{...draft,street:'д. 7'});
  await by('[name=city]').fill('Казань');
  assert.equal(await by('#dc-locality').isHidden(),true);
  assert.deepEqual(await read(),{...draft,city:'Казань',street:'д. 7'});
  await by('[name=street]').fill('ул. Лесная, 15');
  assert.deepEqual(await read(),{...draft,city:'Казань',street:'ул. Лесная, 15'});
  suggestion.street='ул. Новая';
  suggestion.hasHouse=false;
  await line.fill('Чехов, ул. Новая, кв. 21, домофон 88772');
  await by('.dc-suggestions [role=option]').filter({hasText:'Новая'}).click();
  assert.match(await line.inputValue(),/кв\. 21, домофон 88772$/);
  assert.equal(await line.evaluate(el=>el.validity.valid),false);
  await line.pressSequentially('15');
  await line.press('Enter');
  assert.equal(await line.evaluate(el=>el.validity.valid),true);
  assert.deepEqual(await read(),{...draft,street:'ул. Новая, 15',entrance:'',floor:''});
}
