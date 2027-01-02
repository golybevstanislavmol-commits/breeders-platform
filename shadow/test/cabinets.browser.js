'use strict';

// One mobile and one desktop browser, each switching through the real
// administrator controls on a loopback-only installation.
const test=require('node:test');
const assert=require('node:assert/strict');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {setup}=require('./actingFixture');
const roles=require('../roles.mts');

async function launch(t){
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  t.after(()=>browser.close());
  return browser;
}

test('Войти как · поиск заводчика по номеру сайта и номеру 1С с открытием кабинета',async t=>{
  const {productionHost}=require('../publicHost.mts');
  const {store,history,access,liveAccess,snapshot,buyer}=await require('./liveAccessFixture').fixture(t);
  const old=store.get(buyer.id);
  store.page([{id:'120',events:[],order:{...old.order,id:120},
    related:{...old.related,ut:{number:'00УТ-0019838'}}}]);
  store.publish({count:1,readOnly:true,source:'test'},new Date().toISOString());
  // The live role picker requires a real account identity. Exercise that
  // route with a synthetic buyer and loopback requests only.
  const server=require('../http.cts').web({store,history,access,liveAccess,desk:{},
    publicHost:productionHost,catalog:()=>snapshot,status:()=>({...store.status(),owner:true,matched:true,readOnly:true})});
  server.prependListener('request',req=>{
    req.headers.host=productionHost;
    req.headers['x-forwarded-proto']='https';
    if(req.headers.origin===origin)req.headers.origin='https://'+productionHost;
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  t.after(()=>{server.close();server.closeAllConnections()});
  const browser=await launch(t);
  for(const width of [390,1440])await t.test(width+' px',async t=>{
    const mobile=width===390;
    const page=await browser.newPage({baseURL:origin,viewport:{width,height:844},locale:'ru-RU',
      isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
    t.after(()=>page.close());
    page.setDefaultTimeout(8000);
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const login=await page.request.post('/login',{headers:{origin},form:{phone:'administrator',password:'test'},maxRedirects:0});
    assert.equal(login.status(),303);
    const press=selector=>mobile?page.locator(selector).tap():page.locator(selector).click();
    await page.goto('/account');
    for(const q of ['120','19838','УТ-19838','120 — 19838']){
      await press('.ll-preview-roles button[value=breeder]');
      await page.locator('#ll-preview-q').fill(q);
      await press('.ll-preview-search button');
      await page.locator('.ll-preview-customer').waitFor();
      assert.equal(await page.locator('.ll-preview-customer input[name=subject]').getAttribute('value'),'u'+buyer.id,q);
      assert.ok(!(await page.locator('.ll-preview-customer').innerText()).includes(buyer.phone));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await press('.ll-preview-customer button[value=breeder]');
      await page.waitForURL('**/catalog');
      assert.ok((await page.locator('.ll-preview-bar span').innerText()).includes(buyer.name));
      await press('.ll-nav a[href="/account"]');
      await page.locator('[data-home=breeder]').waitFor();
      await press('.ll-preview-bar button[value=exit]');
      await page.locator('[data-home=admin]').waitFor();
    }
  });
});

test('Шесть кабинетов через «Войти как» и возврат к администратору',async t=>{
  const {origin,creds}=await setup(t);
  const browser=await launch(t);
  for(const width of [390,1440])await t.test(width+' px',async t=>{
    const mobile=width===390;
    const page=await browser.newPage({baseURL:origin,viewport:{width,height:844},locale:'ru-RU',
      isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',reducedMotion:mobile?'reduce':'no-preference'});
    t.after(()=>page.close());
    page.setDefaultTimeout(12000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+new URL(r.url()).pathname)});
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const by=selector=>page.locator(selector);
    async function fits(){
      await page.evaluate(()=>document.fonts.ready);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),page.url());
      assert.deepEqual(errors,[]);
    }
    async function navigate(selector){
      const target=by(selector);
      const [res]=await Promise.all([page.waitForNavigation(),mobile?target.tap():target.click()]);
      assert.equal(res?.status(),200,selector);
    }
    await page.goto('/login');
    await by('.login [name=phone]').fill(creds.phone);
    await by('.login [name=password]').fill(creds.password);
    await navigate('.login button');
    for(const role of roles.names)await t.test(roles.title(role),async()=>{
      if(role!=='admin')await navigate('.ll-preview-roles [value="'+role+'"]');
      if(roles.shopper(role)){
        assert.equal(new URL(page.url()).pathname,'/catalog');
        await navigate('.ll-nav a[href="/account"]');
      }
      const home=by('[data-home="'+role+'"]');
      await home.waitFor();
      assert.equal(await home.locator('h1').count(),1);
      assert.equal(await home.locator('.ll-account-exit').count(),1);
      assert.equal(await home.locator('.ll-preview-roles').count(),Number(role==='admin'));
      assert.equal(await home.locator('.ll-find-order').count(),Number(roles.staff(role)));
      assert.equal(await by('.ll-preview-bar').count(),Number(role!=='admin'));
      await fits();
      if(!roles.shopper(role)){
        for(const path of ['/profile/addresses','/profile/notifications']){
          assert.equal(await home.locator('a[href="'+path+'"]').count(),0);
          const response=await page.request.get(path,{maxRedirects:0});
          assert.equal(response.status(),403,role+' '+path);
        }
      }
      if(roles.staff(role)){
        await page.goto('/orders/7');
        assert.equal(await by('.order-card .products li').count(),1);
        assert.equal(await by('.order-card .oc-diagnostics').count(),Number(role==='admin'));
        if(role==='admin'){
          await fits();
          await page.goto('/roles');
          assert.equal(await by('form[action="/roles"]').count(),5);
        }
      }else if(roles.shopper(role)){
        await navigate('.ll-brand');
        assert.equal(new URL(page.url()).pathname,'/catalog');
        await navigate('.ll-nav a[href="/account"]');
        for(const [path,title,section] of [
          ['/profile',role==='owner'?'Мой питомец':'Мой питомник','#records'],
          ['/profile/addresses','Мои адреса','#street'],
          ['/profile/notifications','Уведомления','#notifications']
        ]){
          await navigate('.ll-links a[href="'+path+'"]');
          assert.equal(new URL(page.url()).pathname,path);
          assert.equal(await by('main h1').innerText(),title);
          assert.equal(await by('#street,#notifications,#records').count(),1);
          assert.equal(await by(section).count(),1);
          assert.equal(await by('form[action="/profile"] [name=name]').count(),Number(section==='#records'));
          assert.equal(await by('#records [name=day]').count(),Number(role==='owner'&&section==='#records'));
          assert.equal(await by('#notifications [name=email]').count(),Number(section==='#notifications'));
          assert.equal((await by('.ll-dash a[href="/account"]').innerText()).trim(),'В кабинет');
          await fits();
          await navigate('.ll-dash a[href="/account"]');
          await home.waitFor();
        }
        await navigate('.ll-links a[href="/profile#records"]');
        await by('#records [name=title]').waitFor();
      }else{
        assert.equal(await by('a[href="/catalog"]').count(),0);
        await navigate('.ll-welcome a[href="/application"]');
        assert.equal(await by('[data-application-picker]').count(),2);
        assert.equal(await by('[name=pet]').count(),3);
      }
      await fits();
      if(role==='admin')await page.goto('/account');
      else await navigate('.ll-preview-bar button[value=exit]');
      await by('[data-home=admin]').waitFor();
      assert.equal(await by('.ll-preview-bar').count(),0);
      await fits();
    });
  });
});
