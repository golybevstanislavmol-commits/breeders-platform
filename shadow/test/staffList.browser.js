'use strict';
// Optional browser regression: node --test test/staffList.browser.js
// Use the actual HTTP handlers against an in-memory store and no upstream.
const test=require('node:test'),assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');

test('Заказы коллеги из кабинета, списка отдела и поиска клиентов',async t=>{
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const buyer={id:15,role:'breeder',name:'Тест',phone:'+79000000015',verified:[],epoch:4};
  const managers=[{id:10,name:'Ответственный'},{id:11,name:'Коллега'}];
  const rows=Array.from({length:32},(_,n)=>({id:String(60-n),events:[],related:{buyer},
    order:{id:60-n,user_id:buyer.id,onec_manager_id:n?11:10,items:[],total:100,
      details:{kind:'breeder',method:'courier',date:n===1||n>=18?'2027-02-20':'2027-02-21',
        city:'Москва',street:'Тестовая, д. 1',addr_note:'Вход через арку',requestedDate:n===16},
      status:'new',created_at:new Date(Date.UTC(2027,0,30-n)).toISOString()}}));
  store.page(rows);store.publish({count:rows.length,readOnly:true,source:'test'},new Date().toISOString());
  const original=store.get('44');
  const history=require('../historySync.cts').create(store,{},{
    load:async()=>({customers:[buyer],orders:[],contacts:[],managers,owners:new Map([['u15',{id:10}]])}),direct:{refresh:async x=>x}});
  await history.refresh();
  const identity=role=>({live:true,id:'10',epoch:'4',staffEpoch:'2',version:'fixture',role});
  const liveAccess={isOwner:()=>false,current:async user=>user.id==='10',
    login:async (name,password)=>password==='fixture'&&['manager','lead'].includes(name)?identity(name):null};
  const server=web({history,store,access:{login:async()=>null,current:async()=>false},liveAccess,catalog:()=>null,
    status:()=>({...store.status(),owner:true,readOnly:true,matched:true,training:false})});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||
    (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),args:['--disable-background-networking']});
  t.after(()=>browser.close());
  for(const role of ['manager','lead'])for(const width of [390,1440])await t.test(role+' '+width,async t=>{
    const page=await browser.newPage({viewport:{width,height:844},isMobile:width<500,hasTouch:width<500});
    t.after(()=>page.close());
    page.setDefaultTimeout(5000);
    const unexpected=[];
    let searches=0;
    page.on('request',r=>{if(r.url()===origin+'/search')searches++});
    page.on('pageerror',e=>unexpected.push(e.message));
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin!==origin){unexpected.push(url.host);return route.abort()}
      if(req.isNavigationRequest()&&(req.method()!=='GET'||url.search))unexpected.push(req.method()+' '+url.pathname);
      return route.continue();
    });
    const res=await page.request.post(origin+'/login',{form:{phone:role,password:'fixture'},headers:{origin},maxRedirects:0});
    assert.equal(res.status(),303);
    const list=page.locator('li.sl-orders'),scope=page.locator('select[name=scope]');
    const ready=page.locator('.sl[data-hydrated=true]');
    const target=page.locator('li a[href="/orders/44"]');
    // A visible input can be used before the deferred mask has loaded.
    // Block that request until the browser starts navigating away.
    let release;
    const hold=new Promise(resolve=>{release=resolve});
    t.after(release);
    await page.route('**/deskPhone.js',async route=>{await hold;await route.continue()},{times:1});
    await page.goto(origin+'/account',{waitUntil:'commit'});
    await page.fill('.ll-find-order [name=q]','№ 44');
    const navigation=page.waitForRequest(req=>req.isNavigationRequest());
    const enter=page.press('.ll-find-order [name=q]','Enter');
    const next=await navigation;
    release();
    await enter;
    assert.equal(next.method()+' '+next.url(),'GET '+origin+'/');
    await page.waitForURL(origin+'/');await page.waitForSelector('.sl-none');
    assert.equal(await scope.inputValue(),'mine');
    await scope.selectOption('all');await target.click();
    await page.waitForURL(origin+'/orders/44');await page.goBack();await target.waitFor();
    assert.equal(await scope.inputValue(),'all');
    assert.equal(await page.inputValue('.sl input[name=q]'),'№ 44');
    assert.equal(await list.count(),1);
    await page.goto(origin+'/clients');await ready.waitFor();
    await page.fill('.sl input[name=q]','№ 44');
    await page.waitForSelector('.sl-last a[href="/orders/44"]');
    assert.equal(await page.evaluate(()=>document.activeElement.name),'q');
    assert.equal(await page.isVisible('li.sl-clients .sl-manager'),true);
    assert.match(await page.innerText('li.sl-clients .sl-manager'),/Ответственный/);
    await page.click('.sl-name a[href="/history/u15"]');
    await page.waitForURL(origin+'/history/u15');
    assert.match(await page.innerText('body'),/Ответственный за клиента · Ответственный/);
    await page.goBack();
    await page.click('.sl-last a[href="/orders/44"]');
    await page.waitForURL(origin+'/orders/44');
    await page.goto(origin+'/');await ready.waitFor();assert.equal(await scope.inputValue(),'mine');
    await scope.selectOption('all');await target.waitFor();
    await page.click('.sl-pages [name=page][value="2"]');
    await page.waitForSelector('.sl-pages [aria-current=page][value="2"]');
    assert.equal(await list.count(),2);
    assert.equal(await page.evaluate(()=>scrollY),0);
    await page.route(origin+'/search',route=>route.fulfill({status:503}),{times:1});
    await page.fill('.sl input[name=q]','44');
    await page.waitForSelector('.sl [data-error]');
    assert.equal(await list.count(),2);
    await page.press('.sl input[name=q]','Enter');
    await target.waitFor();
    assert.equal(await page.locator('.sl [data-error]').count(),0);
    assert.equal(await page.getAttribute('.sl form','data-page'),'1');
    await page.fill('.sl input[name=q]','44222');
    await page.fill('.sl input[name=q]','44');
    await page.waitForFunction(()=>!document.querySelector('.sl[aria-busy]')&&document.querySelectorAll('li.sl-orders').length===1);
    const shown=searches;
    for(const selector of ['[data-close]','[data-apply]']){
      await page.click('.sl-filters');
      assert.equal(await page.innerText('dialog [data-apply]'),'Показать · 1');
      await page.click(selector);
      await page.waitForFunction(()=>!document.querySelector('dialog[open],.sl[aria-busy]'));
    }
    assert.equal(searches,shown);
    await page.click('[data-empty]');
    await page.waitForFunction(()=>document.querySelectorAll('li.sl-orders').length===30);
    await page.click('.sl-filters');
    await page.locator('dialog').getByText('Коллега',{exact:true}).click();
    await page.fill('input[data-date=due]','2027-02-21');
    await page.getByRole('button',{name:'Показать · 16',exact:true}).click();
    await page.waitForSelector('.sl-chips');
    assert.equal(await list.count(),16);
    await target.scrollIntoViewIfNeeded();
    const offset=await page.evaluate(()=>scrollY);
    assert.ok(offset>0);
    await target.click();
    const card=page.locator('article.order-card');
    await card.waitFor();
    assert.match(await card.innerText(),/Вход через арку/);
    assert.match(await card.innerText(),/Коллега/);
    assert.doesNotMatch(await card.innerText(),/Сверка с 1С/);
    await page.click('a.back[href="/"]');await page.waitForSelector('.sl-chips');
    assert.equal(await scope.inputValue(),'all');
    assert.equal(await list.count(),16);
    assert.match(await page.locator('.sl-chips').innerText(),/Коллега/);
    await page.waitForFunction(y=>Math.abs(scrollY-y)<4,offset);
    assert.equal((await page.request.get(origin+'/history/report')).status(),role==='lead'?200:403);
    assert.equal((await page.request.get(origin+'/cjm')).status(),403);
    assert.deepEqual(store.get('44'),original);
    assert.deepEqual(unexpected,[]);
  });
});
