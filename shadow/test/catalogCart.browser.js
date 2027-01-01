'use strict';
const {issuedPassword}=require('../probeFields.cts');

// node --test test/catalogCart.browser.js
// A real loopback server and a disposable account. Hold one write before
// the server sees it so even a fast machine reproduces the race reliably.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');
const {build}=require('../catalog.cts');

async function fixture(t,role,group=false){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const rows=[1,2,3].map(id=>({
    id,sku:'TEST-'+id,brand:'Лига',name:id===3?'Корм для кошек':'Корм для собак',
    category:'dry',pet:id===3?'cat':'dog',pack:id===1?'1 кг':'10 кг',
    variant_group:id===3?null:11,cents:10000*id,linked:true,
    onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1
  }));
  if(group)Object.assign(rows[2],{external_id:'6541',sku:'231251',brand:'KLATZ!',pack:'75 г',
    cents:2300,name:'Влажный корм для стерилизованных кошек с курицей в соусе'});
  if(group)rows.push({...rows[2],id:4,external_id:'4472',sku:'5657150',brand:'ZILLII',pack:'85 г',
    name:'Корм для котят',onec_ref:randomUUID(),onec_pack:randomUUID()});
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  const warehouses=[{id:'Варшавка',name:'Москва'}];
  const stocks=new Map(rows.map(p=>[p.id,{Варшавка:22}]));
  if(group)stocks.set(4,{Варшавка:1153,СПБ:2399});
  const server=web({store,catalog:()=>snapshot,status:()=>({}),
    desk:{warehouses,availability:()=>({stocks,at:snapshot.at,
      expiryDates:()=>new Map([[4,['2031-04-05']]])})},
    access:{login:async(user,pw)=>user==='admin'&&pw==='local'?{id:'admin',epoch:'1'}:null,
      current:async()=>true}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  async function post(path,body,cookie=''){
    return fetch(origin+path,{method:'POST',headers:{origin,cookie},redirect:'manual',body:new URLSearchParams(body)});
  }
  const admin=await post('/login',{phone:'admin',password:'local',role:'admin'});
  const cookie=admin.headers.get('set-cookie').split(';')[0];
  const account=await fetch(origin+'/account',{headers:{cookie}});
  const token=(await account.text()).match(/name="token" value="([^"]+)"/)[1];
  const issue=await post('/roles',{role,token,action:'issue',version:'none'},cookie);
  const password=issuedPassword(await issue.text());
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  t.after(()=>browser.close());
  const mobile=role==='owner',errors=[];
  async function login(){
    const context=await browser.newContext({viewport:{width:mobile?390:1440,height:820},hasTouch:mobile,isMobile:mobile});
    context.setDefaultTimeout(5000);
    context.on('weberror',event=>errors.push(event.error().message));
    const r=await context.request.post(origin+'/login',{headers:{origin},maxRedirects:0,
      form:{phone:'shadow.'+role,password,role}});
    assert.equal(r.status(),303);
    return context.newPage();
  }
  return {origin,login,errors,stocks,press:button=>mobile?button.tap():button.click()};
}

async function held(page,url,first,during){
  const gate=Promise.withResolvers();
  const write=req=>req.method()==='POST'&&req.url()===url;
  await page.route(url,async route=>{
    await gate.promise;
    await route.continue();
  },{times:1});
  try{
    await Promise.all([page.waitForRequest(write),first()]);
    await during();
  }finally{
    gate.resolve();
  }
}
// Avoid treating an optimistic counter as confirmation. Wait for every
// POST and fail on hidden redirects or a second GET for the same action.
async function writes(page,paths,run){
  const requests=[],statuses=[];
  function collect(r){
    if(['fetch','xhr'].includes(r.resourceType()))
      requests.push([r.method(),new URL(r.url()).pathname,r.headers()['x-ll-catalog']]);
  }
  page.on('request',collect);
  try{
    await Promise.all([
      page.waitForResponse(r=>r.request().method()==='POST'&&statuses.push(r.status())===paths.length),
      run()
    ]);
    await page.locator('.dc-actions [data-pending], .dc-actions [aria-busy=true]').first().waitFor({state:'detached'});
    assert.deepEqual(statuses,paths.map(()=>200));
    assert.deepEqual(requests.sort(),paths.map(path=>['POST',path,'action']).sort());
  }finally{
    page.off('request',collect);
  }
}
async function summary(page,quantity,rubles,favorites){
  const nav=page.locator('.ll-nav');
  await nav.locator('.ll-cart-count').getByText(String(quantity),{exact:true}).waitFor({state:'attached'});
  assert.equal((await nav.locator('.ll-cart-total').textContent()).replace(/\s+/gu,''),rubles+'₽');
  assert.equal((await nav.locator('.ll-favorites-count').textContent()).trim(),String(favorites||''));
  assert.equal(await page.locator('.dc-cart-total,.dc-links').count(),0);
}

for(const role of ['owner','breeder'])test('Корзина и избранное · быстрые действия, фасовки, две вкладки и новый вход · '+role,async t=>{
  const {origin,login,errors,press}=await fixture(t,role);
  const page=await login(),catalog=origin+'/catalog';
  const pane=id=>page.locator('[data-item="'+id+'"]:not([hidden])');
  const favorite=(tab=page)=>tab.locator('[data-item="2"] .dc-favorite button');
  const add=id=>pane(id).locator('.dc-add button');
  const more=()=>press(pane(2).locator('.dc-step [value="more"]'));
  const less=()=>press(pane(2).locator('.dc-step [value="less"]'));
  async function selected(quantity,liked){
    await pane(2).locator('.dc-step b').getByText(String(quantity),{exact:true}).waitFor();
    assert.equal(await favorite().getAttribute('aria-pressed'),String(liked));
    assert.equal(await page.locator('[data-pack="2"]').getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('[data-pack="2"]').getAttribute('data-saved'),'×'+quantity+(liked?' ♥':''));
    assert.equal(await page.locator('[data-pack="1"]').getAttribute('data-saved'),null);
  }
  await page.goto(catalog);
  await press(page.locator('[data-pack="2"]'));
  await writes(page,['/cart/add','/profile','/cart/add'],async()=>{
    await held(page,origin+'/cart/add',()=>press(add(2)),async()=>{
      await press(favorite());
      await press(add(3));
    });
    await summary(page,2,500,1);
    await selected(1,true);
  });
  assert.equal(await pane(3).locator('.dc-step b').innerText(),'1');
  // A quick change of mind means two opposite intents, even though both
  // taps are on the same DOM button before the first response.
  await writes(page,['/profile','/profile'],()=>
    held(page,origin+'/profile',()=>press(favorite()),()=>press(favorite())));
  await selected(1,true);
  await summary(page,2,500,1);
  // 1 → 2 → 1 → 0 → 1. The last + must work after its row is gone.
  await writes(page,['/cart','/cart','/cart','/cart/add'],()=>
    held(page,origin+'/cart',more,async()=>{await less();await less();await more()}));
  await selected(1,true);
  await summary(page,2,500,1);
  await writes(page,['/cart','/cart','/cart'],async()=>{
    await held(page,origin+'/cart',more,async()=>{await more();await more()});
    await summary(page,5,1100,1);
    await selected(4,true);
  });
  await page.reload();
  await selected(4,true);
  await summary(page,5,1100,1);
  await press(page.locator('[data-pack="1"]'));
  await add(1).waitFor();
  assert.equal(await page.locator('[data-pack="2"]').getAttribute('data-saved'),'×4 ♥');
  await press(page.locator('[data-pack="2"]'));
  await selected(4,true);

  // An explicit filter wins over a remembered package, without overwriting it.
  await page.goto(catalog+'?wmin=1000&wmax=1000');
  await add(1).waitFor();
  assert.equal(await pane(1).locator('.dc-favorite button').getAttribute('aria-pressed'),'false');
  await page.goBack();
  await selected(4,true);

  // A view change during a pending save must keep the same package and controls.
  await held(page,origin+'/cart',more,()=>press(page.locator('[data-view=list]')));
  await page.locator('.dc-grid.is-list').waitFor();
  await summary(page,6,1300,1);
  await selected(5,true);
  await press(page.locator('[data-view=grid]'));
  await page.locator('.dc-grid:not(.is-list)').waitFor();
  await selected(5,true);

  // Two tabs independently ask to remove the same favorite.
  const other=await page.context().newPage();
  await other.goto(catalog+'?id=2');
  assert.equal(await favorite(other).getAttribute('aria-pressed'),'true');
  await writes(other,['/profile'],async()=>{
    await held(other,origin+'/profile',()=>press(favorite(other)),async()=>{
      await writes(page,['/profile'],async()=>{
        await press(favorite());
        await pane(2).locator('.dc-favorite [aria-pressed=false]').waitFor();
      });
    });
    await other.locator('.dc-favorite [aria-pressed=false]:visible').waitFor();
  });
  await other.reload();
  assert.equal(await favorite(other).getAttribute('aria-pressed'),'false');
  await page.reload();
  await selected(5,false);
  await summary(page,6,1300,0);

  await writes(page,['/profile'],()=>press(favorite()));
  await selected(5,true);
  await summary(page,6,1300,1);
  await page.context().close();
  const again=await login();
  await again.goto(origin+'/cart');
  assert.equal(await again.locator('.shop-lines li').count(),2);
  assert.equal(await again.locator('#line-2 [name=qty]').inputValue(),'5');
  assert.equal(await again.locator('#line-3 [name=qty]').inputValue(),'1');
  assert.equal((await again.locator('.shop-bar strong').innerText()).replace(/\s+/gu,''),'1300₽');
  await again.goto(catalog);
  await press(again.locator('.ll-nav a[href="/favorites"]'));
  const saved=again.locator('.dc-saved');
  await saved.waitFor();
  assert.equal(again.url(),origin+'/favorites');
  assert.equal(await again.title(),'Избранное · ЛигаЛап');
  assert.deepEqual(await saved.locator('.dc-card').evaluateAll(items=>items.map(el=>el.dataset.product)),['2']);
  assert.equal(await saved.locator('.dc-step b').textContent(),'5');
  await press(saved.locator('h2 a'));
  await again.locator('.dc-detail[data-product="2"]').waitFor();
  const back=again.locator('a[href="/favorites"]');
  assert.equal(await back.count(),1);
  await press(back);
  await saved.waitFor();
  await writes(again,['/profile'],()=>press(favorite(again)));
  await saved.locator('.dc-empty').waitFor();
  assert.equal(await saved.locator('.dc-card').count(),0);
  await again.reload();
  await saved.locator('.dc-empty').waitFor();
  await summary(again,6,1300,0);
  // The saved pack alone must be added, even if the cart contains its sibling.
  await again.goto(catalog+'?id=1');
  await writes(again,['/profile'],()=>press(again.locator('[data-item="1"] .dc-favorite button')));
  await press(again.locator('.ll-nav a[href="/favorites"]'));
  await saved.locator('[data-item="1"]').waitFor();
  await writes(again,['/cart/add'],()=>press(saved.locator('.dc-add button')));
  await summary(again,7,1400,1);
  assert.equal(await saved.locator('.dc-step b').textContent(),'1');
  await writes(again,['/cart'],()=>press(saved.locator('[value="less"]')));
  await saved.locator('.dc-add button').waitFor();
  await summary(again,6,1300,1);

  // The cart link leaves the catalog entirely. Do not let the next
  // document read the previous state while the final decrement is held.
  await again.goto(catalog+'?id=2');
  await held(again,origin+'/cart',()=>press(again.locator('[data-item="2"] .dc-step [value="less"]')),
    ()=>press(again.locator('.ll-nav [data-section=cart]')));
  await again.waitForURL(origin+'/cart');
  assert.equal(await again.locator('#line-2 [name=qty]').inputValue(),'4');
  assert.equal((await again.locator('.shop-bar strong').innerText()).replace(/\s+/gu,''),'1100₽');
  assert.deepEqual(errors,[]);
});

test('Устаревший ответ карточки не затирает корзину, потеря ответа не повторяет запись',async t=>{
  const {origin,login,errors,press}=await fixture(t,'owner');
  const page=await login(),url=origin+'/catalog';
  await page.goto(url);
  const pane=page.locator('[data-item="3"]');
  const gate=Promise.withResolvers(),captured=Promise.withResolvers();
  await page.route(url+'?*',async route=>{
    const response=await route.fetch();
    captured.resolve();
    await gate.promise;
    await route.fulfill({response});
  },{times:1});
  try{
    await page.locator('select[name=sort]').selectOption('cheap');
    await captured.promise;
    await press(pane.locator('.dc-add button'));
    await summary(page,1,300,0);
  }finally{gate.resolve()}
  await page.waitForURL(u=>u.searchParams.get('sort')==='cheap');
  await page.locator('.dc-grid .dc-step b').waitFor();
  assert.equal(await pane.locator('.dc-step b').innerText(),'1');
  await summary(page,1,300,0);
  let calls=0;
  await page.route(origin+'/profile',async route=>{
    calls++;
    await route.fetch(); // saved, but the client cannot know the outcome
    await route.abort();
  });
  await press(pane.locator('.dc-favorite button'));
  await page.locator('.dc-status:visible').waitFor();
  assert.equal(await pane.locator('.dc-favorite button').getAttribute('aria-pressed'),'false');
  await page.reload();
  await summary(page,1,300,1);
  assert.equal(calls,1);
  assert.deepEqual(errors,[]);
});

for(const role of ['owner','breeder'])test('Шоубокс только на странице товара, несколько групп с остатком · '+role,async t=>{
  const {origin,login,errors,press,stocks}=await fixture(t,role,true);
  const page=await login();
  await page.goto(origin+'/catalog?kind='+role+'&id=4');
  const stock=page.locator('.dc-detail .dc-stock dd');
  const quantity=async()=> (await stock.innerText()).replaceAll('\u00a0',' ');
  const unit=n=>page.locator('.dc-detail [data-unit="'+n+'"]');
  const network=[];
  const track=r=>{if(['xhr','fetch'].includes(r.resourceType()))network.push(r.url())};
  page.on('request',track);
  assert.equal(await quantity(),'1 153 шт.');
  await press(unit(24));
  assert.equal(await quantity(),'48 шоубоксов');
  await press(unit(1));
  assert.equal(await quantity(),'1 153 шт.');
  await press(unit(24));
  page.off('request',track);
  assert.deepEqual(network,[]);
  stocks.set(4,{Варшавка:73,СПБ:2399});
  await writes(page,['/profile'],()=>press(page.locator('.dc-detail .dc-favorite button')));
  assert.equal(await quantity(),'3 шоубокса');
  assert.equal(await page.locator('.dc-detail .dc-expiry time').getAttribute('datetime'),'2031-04-05');
  await writes(page,['/profile'],()=>press(page.locator('.dc-detail .dc-favorite button')));
  await page.goto(origin+'/catalog');
  assert.equal(await page.locator('[data-item="4"] .dc-stock dd').innerText(),'73 шт.');
  assert.equal(await page.locator('.dc-units').count(),0);
  await press(page.locator('[data-item="3"] h2 a'));
  const step=action=>page.locator('.dc-detail .dc-step [value="'+action+'"]');
  const change=action=>writes(page,['/cart'],()=>press(step(action)));
  await unit(28).waitFor();
  const original=await unit(28).elementHandle();
  const current=()=>unit(28).evaluate((element,initial)=>element===initial,original);
  await press(unit(28));
  assert.equal(await unit(28).getAttribute('aria-pressed'),'true');
  assert.equal(await page.locator('.dc-detail [name=box]').count(),1);
  assert.equal(await page.locator('.dc-detail [name=box]').inputValue(),'28');
  assert.equal(await page.locator('.dc-detail .dc-favorite [name=box]').count(),0);
  assert.match(await page.locator('.dc-detail .dc-cost strong').textContent(),/644/);
  assert.equal(await quantity(),'0 шоубоксов');
  assert.equal(await stock.getAttribute('class'),'');
  stocks.set(3,{Варшавка:29});
  await writes(page,['/cart/add'],()=>press(page.locator('.dc-detail .dc-add button')));
  await summary(page,28,644);
  assert.equal(await quantity(),'1 шоубокс');
  assert.equal(await stock.getAttribute('class'),'dc-in');
  await change('more');
  await summary(page,56,1288);
  assert.equal(await current(),true);
  assert.equal(await page.locator('.dc-detail .dc-quantity').count(),1);
  assert.match(await page.locator('.dc-detail .dc-quantity').textContent(),/56 шт\. × 23/);
  await writes(page,['/profile'],()=>press(page.locator('.dc-detail .dc-favorite button')));
  assert.equal(await unit(28).getAttribute('aria-pressed'),'true');
  await press(unit(1));
  assert.equal(await quantity(),'29 шт.');
  assert.equal(await page.locator('.dc-detail [name=box]').count(),0);
  assert.equal(await current(),true);
  await change('more');
  await press(unit(28));
  await summary(page,57,1311,1);
  assert.match(await page.locator('.dc-detail .dc-step b').textContent(),/2 × 28\+ 1 шт/);
  for(const width of [320,390,768,1440]){
    await page.setViewportSize({width,height:850});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if(process.env.LL_QA_DIR)await page.screenshot({path:process.env.LL_QA_DIR+'/box-'+role+'-'+width+'.png'});
  }
  await change('less');
  await change('less');
  await summary(page,1,23,1);
  assert.equal(await step('less').isDisabled(),true);
  await page.goto(origin+'/cart');
  assert.equal(await page.locator('input[name=qty]').inputValue(),'1');
  await page.goto(origin+'/catalog');
  await writes(page,['/cart'],()=>press(page.locator('[data-item="3"] .dc-step [value="more"]')));
  await summary(page,2,46,1);
  assert.equal(await page.locator('.dc-units').count(),0);
  assert.deepEqual(errors,[]);
});

test('Потеря ответа при быстрых нажатиях не удваивает корзину и не отменяет избранное',async t=>{
  const {origin,login,errors,press}=await fixture(t,'owner');
  const page=await login();
  await page.goto(origin+'/catalog');
  const gate=Promise.withResolvers();
  const pane=page.locator('[data-item="3"]');
  const add=()=>press(pane.locator('.dc-add button'));
  const statuses=[];
  await page.route(origin+'/cart/add',async route=>{
    statuses.push((await route.fetch()).status());
    await gate.promise;
    await route.abort();
  });
  try{
    await Promise.all([page.waitForRequest(origin+'/cart/add'),add()]);
    await add();
    await add();
    await press(pane.locator('.dc-favorite button'));
  }finally{gate.resolve()}
  await page.locator('.dc-status:visible').waitFor();
  await pane.locator('[data-pending],[aria-busy=true]').first().waitFor({state:'detached'});
  assert.deepEqual(statuses,[200]);
  await page.reload();
  await summary(page,1,300,1);
  assert.deepEqual(errors,[]);
});
