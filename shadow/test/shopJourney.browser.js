'use strict';

// node --test test/shopJourney.browser.js
// The real HTTP handlers, cart store and trial checkout run on loopback.
// All accounts, stock, pickup points and product identifiers are synthetic.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {openStore}=require('../store');
const {build}=require('../catalog');
const {web}=require('../http');
const {create}=require('../accounts');
const {title}=require('../roles');

async function shop(t){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const rows=[1,2,3,4].map(id=>({
    id,sku:'FOOD-'+id,brand:'Тест',name:id===4?'Шампунь':id===3?'Корм для кошек':'Корм для собак',
    pack:id===1?'1 кг':'10 кг',variant_group:id<=2?11:null,cents:10000*id,linked:true,
    onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1
  }));
  const snapshot=build({source:'test',readOnly:true,rows,expected:rows.length},'test',Date.now());
  const stocks=new Map(rows.map(p=>[p.id,{Варшавка:p.id===3?0:20,СПБ:9}]));
  const desk={warehouses:[{id:'Варшавка',name:'Москва'},{id:'СПБ',name:'Санкт-Петербург'}],availability:()=>({stocks,at:snapshot.at}),
    options:async()=>({pickup:[{point:'Варшавка',city:'Москва',address:'Тестовая, 5'}]})};
  const owner={role:'admin',id:'1',epoch:'1'};
  const adminPassword=randomUUID();
  const access={
    login:async(phone,pw)=>phone.replace(/\D/g,'')==='79990000001'&&pw===adminPassword?owner:null,
    current:async identity=>identity.id===owner.id&&identity.epoch===owner.epoch
  };
  let server;
  async function restart(){
    const port=server?.address().port||0;
    if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    server=web({store,catalog:()=>snapshot,status:()=>({}),access,desk});
    await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
  }
  await restart();
  const origin='http://127.0.0.1:'+server.address().port;
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  t.after(()=>browser.close());
  const api=create({profiles:store.profiles,access,expire(){}});
  async function login(t,role,mobile,viaAdmin=false,start='/catalog?kind='+role){
    const session={identity:owner,role:'admin',token:randomUUID()};
    const b={role,action:'issue',version:store.profiles.get(role)?.version||'none'};
    const html=api.manage({session,b,post:true,send:(code,body)=>{assert.equal(code,200);return body}});
    const password=html.match(/<label>Пароль<input value="([\w-]{43})"/)[1];
    const context=await browser.newContext({viewport:{width:mobile?390:1440,height:844},isMobile:mobile,hasTouch:mobile});
    t.after(()=>context.close());
    context.setDefaultTimeout(6000);
    const page=await context.newPage(),errors=[];
    context.on('weberror',event=>errors.push(event.error().message));
    const press=el=>mobile?el.tap():el.click({noWaitAfter:true});
    await page.goto(origin+(viaAdmin?'/preview':start));
    await page.locator('.login input[name=phone]').fill(viaAdmin?'+79990000001':'shadow.'+role);
    await page.locator('.login input[name=password]').fill(viaAdmin?adminPassword:password);
    await press(page.locator('.login button'));
    if(viaAdmin){
      await press(page.locator('.ll-preview-roles button[value="'+role+'"]'));
      await press(page.locator('[data-home="'+role+'"] .ll-welcome a'));
      await page.locator('.ll-preview-bar').waitFor();
    }
    await page.locator(start==='/favorites'?'.dc-saved':'.dc-grid').waitFor();
    return {page,press,errors};
  }
  return {login,origin,restart};
}

const money=async el=>(await el.innerText()).replace(/\s+/gu,'');
async function totals(page,qty,total){
  await page.locator('.ll-cart-count').getByText(String(qty),{exact:true}).waitFor({state:'attached'});
  assert.equal(await money(page.locator('.shop-bar strong')),total+'₽');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Нет горизонтальной прокрутки');
}

// Hold the first write while the user performs additional actions. This
// exposes dropped clicks, full-page redirects and premature checkout reads.
async function held(page,url,first,during){
  const gate=Promise.withResolvers();
  await page.route(url,async route=>{
    await gate.promise;
    await route.continue();
  },{times:1});
  try{
    const [request]=await Promise.all([
      page.waitForRequest(r=>r.url()===url&&r.method()==='POST'),
      first()
    ]);
    assert.equal(request.headers()['x-ll-cart'],'update');
    await during();
  }finally{gate.resolve()}
}

async function checkCatalogHeader(page,mobile){
  const header=page.locator('#ll-catalog .ll-head');
  assert.equal(await page.locator('header').count(),1);
  assert.equal(await page.locator('.dc-search').count(),1);
  assert.equal(await page.locator('.ll-preview-bar a[href="/preview"]').isVisible(),true);
  assert.equal(await page.locator('.ll-preview-bar button[value="exit"]').isVisible(),true);
  const nav=header.locator('.ll-nav a:visible');
  assert.deepEqual(await nav.evaluateAll(links=>links.map(a=>a.dataset.section)),
    mobile?['catalog','account','purchases','cart']:['account','purchases','cart']);
  if(mobile)return;
  const items=header.locator('.ll-brand,.shop-city,.dc-search,a[href="/favorites"],.ll-nav a:visible');
  const boxes=await items.evaluateAll(items=>items.map(el=>el.getBoundingClientRect().toJSON()));
  assert.equal(boxes.length,7);
  for(const [index,box] of boxes.entries()){
    assert.ok(box.width>0&&box.height>0);
    assert.ok(!index||box.left>=boxes[index-1].right);
    assert.ok(Math.abs(box.y+box.height/2-(boxes[0].y+boxes[0].height/2))<2);
  }
  assert.equal(await header.locator('a[href="/favorites"] svg:visible,.ll-nav a:visible svg:visible').count(),4);
  assert.equal(await header.locator('.ll-who:visible,.ll-exit:visible,.dc-cart-total:visible,.dc-links form:visible').count(),0);
}

test('Войти как · поиск, перезапуск с корзиной, пробная покупка и повтор при медленной загрузке',async t=>{
  const {origin,login,restart}=await shop(t);
  for(const role of ['owner','breeder'])for(const mobile of [true,false]){
    await t.test(role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
      const {page,press,errors}=await login(t,role,mobile,true);
      const pane=id=>page.locator('[data-item="'+id+'"]:not([hidden])');
      await page.locator('.dc-search [name=q]').fill('Корм');
      await press(page.locator('.dc-search [type=submit]'));
      await page.locator('[data-item="4"]').waitFor({state:'detached'});
      await checkCatalogHeader(page,mobile);
      await press(page.locator('[data-pack="2"]'));
      for(const id of [2,3]){
        await press(pane(id).locator('.dc-add button'));
        await pane(id).locator('.dc-step').waitFor();
      }
      assert.equal(await page.locator('.ll-nav .ll-cart-count').textContent(),'2');
      await press(page.locator('.ll-nav [data-section=cart]'));
      const cart=origin+'/cart';
      await page.waitForURL(cart);
      await totals(page,2,500);
      const line=id=>page.locator('#line-'+id);
      const qty=id=>line(id).locator('[name=qty]');
      const more=id=>press(line(id).locator('[value=more]'));
      assert.match(await line(2).innerText(),/10 кг · Арт. FOOD-2/);
      assert.match(await line(3).innerText(),/Под обеспечение/);
      const posts=[],navigation=[],auth=[];
      page.on('request',r=>{
        if(r.isNavigationRequest())navigation.push(r.url());
        if(new URL(r.url()).pathname==='/login')auth.push(r.method());
      });
      page.on('response',r=>{
        if(r.url()===cart&&r.request().method()==='POST')posts.push([r.status(),r.request().headers()['x-ll-cart']]);
      });
      await held(page,cart,()=>more(2),async()=>{
        await more(2);
        await more(3);
        await more(2);
      });
      async function updatedCart(){
        await totals(page,6,1400);
        assert.equal(await qty(2).inputValue(),'4');
        assert.equal(await qty(3).inputValue(),'2');
        assert.equal(await money(line(2).locator('strong')),'800₽');
        assert.equal(await money(line(3).locator('strong')),'600₽');
      }
      await updatedCart();
      assert.deepEqual(navigation,[]);
      assert.equal(await page.locator('.shop-save:visible').count(),0);

      // Replace the entire HTTP server, keeping only the store and origin.
      // Chromium must restore the same role and both lines using its own cookie.
      await restart();
      assert.equal((await page.reload()).status(),200);
      assert.deepEqual(navigation,[cart]);
      assert.equal(await page.locator('.ll-preview-bar span').innerText(),title(role));
      await updatedCart();

      // No separate "Обновить" click. A blur caused by checkout must flush
      // the manual quantity before the browser opens the review form.
      await qty(3).fill('3');
      await press(page.locator('.shop-buy'));
      await page.waitForURL(origin+'/checkout');
      await totals(page,7,1700);
      assert.ok(posts.length>=3&&posts.every(([code,mode])=>code===200&&mode==='update'));
      assert.deepEqual(navigation,[cart,origin+'/checkout']);
      await press(page.locator('.shop-composition summary'));
      async function composition(){
        const items=page.locator('.shop-summary li');
        assert.equal(await items.count(),2);
        assert.match(await items.nth(0).innerText(),/FOOD-2 · 4 × 200 ₽/);
        assert.match(await items.nth(1).innerText(),/FOOD-3 · 3 × 300 ₽/);
        assert.equal(await money(page.locator('.shop-total strong:last-child')),'1700₽');
      }
      await composition();
      if(mobile){
        await press(page.locator('.shop-choices label:has([value=delivery])'));
        await page.locator('.shop-address [name=street]').fill('Тестовая, 9');
      }else assert.equal(await page.locator('[value=pickup]').isChecked(),true);
      await press(page.getByRole('button',{name:'Подтвердить пробный заказ'}));
      await page.waitForURL(origin+'/purchases',{timeout:20000});
      assert.equal(await page.locator('.shop-history').count(),1);
      assert.match(await page.locator('.shop-history').innerText(),mobile?/Курьером · Москва/:/Самовывоз · Москва/);
      await composition();
      await press(page.locator('.ll-nav [data-section=cart]'));
      await page.getByText('Корзина пуста',{exact:true}).waitFor();
      assert.equal(await page.locator('.ll-cart-count').textContent(),'');

      // Cold history navigation. Lock both CSS and fonts until the first
      // hit target has appeared. Late font delivery must not move the tap.
      const gate=Promise.withResolvers();
      const assets=/\/(?:style\.css|brand\/\w+\.woff2)(?:\?.*)?$/;
      await page.route(assets,async route=>{await gate.promise;await route.continue()});
      const repeat=page.getByRole('button',{name:'Повторить заказ'});
      await page.goto(origin+'/purchases',{waitUntil:'commit'});
      let before;
      try{
        await page.locator('.ll-preview-bar').waitFor({state:'attached'});
        await repeat.waitFor({state:'attached'});
        before=await repeat.boundingBox();
        assert.ok(before?.height>=44,'Кнопка повтора доступна сразу в окончательном размере');
        // Wait through the short block period of font-display: optional.
        await page.waitForFunction(()=>document.fonts.status==='loading');
        await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,250)));
      }finally{gate.resolve()}
      await page.evaluate(()=>document.fonts.ready.then(()=>true));
      assert.deepEqual(await repeat.boundingBox(),before,'Кнопка не уезжает после загрузки шрифта');
      await page.unroute(assets);
      const posted=posts.length;
      await press(repeat);
      await page.waitForURL(cart);
      await totals(page,7,1700);
      assert.equal(posts.length,posted+1);
      assert.equal(await qty(2).inputValue(),'4');
      assert.equal(await qty(3).inputValue(),'3');
      assert.match(await page.locator('.shop-notice').innerText(),/2 из 2/);
      await more(3);
      await totals(page,8,2000);
      assert.equal(await page.locator('.shop-notice').count(),0);
      await press(line(3).locator('.shop-remove'));
      await totals(page,4,800);
      await press(line(2).locator('.shop-remove'));
      await page.getByText('Корзина пуста',{exact:true}).waitFor();
      assert.equal(await page.locator('.shop-notice').count(),0);
      assert.deepEqual(auth,[]);
      assert.deepEqual(errors,[]);
    });
  }
});

test('Удаление со старым количеством в другой вкладке обновляет корзину и допускает повтор',async t=>{
  const {origin,login}=await shop(t);
  const {page,press,errors}=await login(t,'owner',true);
  const cart=origin+'/cart';
  await press(page.locator('[data-item="3"] .dc-add button'));
  await page.locator('[data-item="3"] .dc-step').waitFor();
  await press(page.locator('.ll-nav [data-section=cart]'));
  await page.waitForURL(cart);
  const stale=await page.context().newPage();
  await stale.goto(cart);
  await totals(stale,1,300);
  await press(page.locator('.shop-step [value=more]'));
  await totals(page,2,600);
  const remove=async status=>{
    const [response]=await Promise.all([
      stale.waitForResponse(r=>r.url()===cart&&r.request().method()==='POST'),
      press(stale.locator('.shop-remove'))
    ]);
    assert.equal(response.status(),status);
    assert.equal(response.request().headers()['x-ll-cart'],'update');
  };
  await remove(409);
  await totals(stale,2,600);
  assert.equal(await stale.locator('.shop-step input').inputValue(),'2');
  assert.equal(await stale.locator('.shop-lines form').evaluate(form=>form.inert),false);
  assert.equal(await stale.locator('[role=alert]:visible').count(),1);
  assert.match(await stale.locator('[role=alert]:visible').innerText(),/Корзина уже изменилась/);
  await remove(200);
  await stale.getByText('Корзина пуста',{exact:true}).waitFor();
  assert.equal(await stale.locator('.ll-cart-count').textContent(),'');
  assert.equal(await stale.locator('.shop-buy,[role=alert]:visible').count(),0);
  await page.reload();
  await page.getByText('Корзина пуста',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
});

test('Уведомление о повторе исчезает при удалении единственной позиции',async t=>{
  const {origin,login}=await shop(t);
  for(const role of ['owner','breeder'])for(const mobile of [true,false]){
    await t.test(role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
      const {page,press,errors}=await login(t,role,mobile);
      await press(page.locator('[data-item="3"] .dc-add button'));
      await page.locator('[data-item="3"] .dc-step').waitFor();
      await press(page.locator('.ll-nav [data-section=cart]'));
      await press(page.locator('.shop-buy'));
      await press(page.getByRole('button',{name:'Подтвердить пробный заказ'}));
      await page.waitForURL(origin+'/purchases');
      await press(page.getByRole('button',{name:'Повторить заказ'}));
      await page.waitForURL(origin+'/cart');
      const notice=page.getByText(/Перенесено позиций из заказа/);
      assert.match(await notice.innerText(),/1 из 1/);
      await totals(page,1,300);
      await press(page.locator('.shop-remove'));
      await page.getByText('Корзина пуста',{exact:true}).waitFor();
      assert.equal(await notice.count(),0);
      assert.deepEqual(errors,[]);
    });
  }
});


test('Прямой вход в избранное, остаток своего города и сохранение черновиков профиля',async t=>{
  const {origin,login}=await shop(t);
  for(const role of ['owner','breeder']){
    await t.test(role,async t=>{
      const {page,press,errors}=await login(t,role,role==='owner',false,'/favorites');
      assert.equal(page.url(),origin+'/favorites');
      assert.equal(await page.locator('.dc-saved .dc-empty').isVisible(),true);
      await page.goto(origin+'/catalog?id=3');
      await press(page.locator('.dc-favorite button'));
      await page.locator('.dc-favorite [name="favoriteState"][value="0"]').waitFor({state:'attached'});
      await page.goto(origin+'/profile');
      const city=page.locator('.shop-city select');
      await page.locator('#name').fill('Мурка');
      await page.locator('#records input[name=title]').fill('Запись');
      await city.selectOption('СПБ');
      await page.getByRole('status').filter({hasText:'Город изменён'}).waitFor();
      assert.equal(await page.locator('#name').inputValue(),'Мурка');
      assert.equal(await page.locator('#records input[name=title]').inputValue(),'Запись');
      assert.equal(await page.locator('[name=favoriteState]').count(),0);
      await press(page.locator('#favorites'));
      await page.waitForURL(origin+'/favorites');
      const stock=page.locator('.dc-card .dc-stock');
      assert.match(await stock.innerText(),/Санкт-Петербург[\s\S]*9 шт/);
      await city.selectOption('Варшавка');
      await stock.getByText('Москва').waitFor();
      assert.equal(page.url(),origin+'/favorites');
      assert.match(await stock.innerText(),/Под обеспечение/);
      assert.equal(await page.locator('.dc-card').count(),1);
      assert.deepEqual(errors,[]);
    });
  }
});

test('В корзине можно вернуть удалённые фасовки, в том числе последнюю, без перезагрузки',async t=>{
  const {origin,login}=await shop(t);
  for(const role of ['owner','breeder'])for(const mobile of [true,false]){
    await t.test(role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
      const {page,press,errors}=await login(t,role,mobile,true);
      await press(page.locator('[data-pack="2"]'));
      for(const id of [2,3]){
        await press(page.locator('[data-item="'+id+'"] .dc-add button'));
        await page.locator('[data-item="'+id+'"] .dc-step').waitFor();
      }
      await press(page.locator('.ll-nav [data-section=cart]'));
      await page.waitForURL(origin+'/cart');
      const line=id=>page.locator('#line-'+id);
      const undo=id=>page.locator('#removed-'+id+' [value=undo]');
      const navigation=[];
      page.on('request',r=>{if(r.isNavigationRequest())navigation.push(r.url())});
      await press(line(2).locator('[value=more]'));
      await totals(page,3,700);
      await press(line(2).locator('.shop-remove'));
      await totals(page,1,300);
      assert.match(await page.locator('#removed-2').innerText(),/Удалено · 2 упаковки[\s\S]+10 кг · Арт. FOOD-2/);
      await press(line(3).locator('[value=less]'));
      await page.getByText('Корзина пуста',{exact:true}).waitFor();
      assert.equal(await page.locator('.shop-buy,.shop-step').count(),0);
      assert.equal(await page.locator('.shop-removed button:visible').count(),2);
      assert.equal(await page.locator('.ll-cart-count').textContent(),'');
      await press(undo(2));
      await totals(page,2,400);
      assert.equal(await line(2).locator('[name=qty]').inputValue(),'2');
      await press(line(2).locator('[value=more]'));
      await totals(page,3,600);
      await press(undo(3));
      await totals(page,4,900);
      assert.match(await line(3).innerText(),/Под обеспечение/);
      assert.equal(await page.locator('.shop-removed').count(),0);
      await line(2).locator('[name=qty]').fill('0');
      await undo(2).waitFor();
      await press(undo(2));
      await totals(page,4,900);
      assert.equal(await line(2).locator('[name=qty]').inputValue(),'3');
      assert.deepEqual(navigation,[]);
      assert.deepEqual(errors,[]);
    });
  }
});
