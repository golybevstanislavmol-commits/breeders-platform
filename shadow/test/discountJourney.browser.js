'use strict';

// node --test test/discountJourney.browser.js
// Only loopback, one disposable profile database. No external order system.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');
const {build}=require('../catalog.cts');
const {path,read}=require('../discountAdmin.cts');
const terms=require('../deskTerms.mts');

async function site(t){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const rows=[11,12].map(id=>({
    id,sku:'FOOD-'+id,brand:'Тест',name:id===11?'Корм для собак':'Корм для кошек',
    pack:'1 кг',cents:11297,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1
  }));
  const snapshot=build({source:'test',readOnly:true,rows,expected:rows.length},'test',Date.now());
  const stocks=new Map(rows.map(p=>[p.id,{Варшавка:20,СПБ:9}]));
  const settings=terms.config({courier_price:0,slots:['10:00–14:00']},{});
  const desk={warehouses:[{id:'Варшавка',name:'Москва'},{id:'СПБ',name:'Санкт-Петербург'}],
    availability:()=>({stocks,at:snapshot.at}),
    terms:{settings:async()=>settings,validate:(body,goods,entry)=>terms.terms({settings},body,goods,entry),
      quote:async body=>({quote:require('../../src/delivery/engine').quote(undefined,body,Number(body.goods)),ticket:'preview'})},
    options:async()=>({pickup:[{point:'Варшавка',city:'Москва',address:'Тестовая, 5'}]})};
  const admin={role:'admin',id:'1',epoch:'1'},password=randomUUID();
  const access={
    login:async(phone,pw)=>phone.replace(/\D/g,'')==='79990000001'&&pw===password?admin:null,
    current:async identity=>identity.id===admin.id&&identity.epoch===admin.epoch
  };
  const server=web({store,catalog:()=>snapshot,status:()=>({}),access,desk,suggest:async()=>({choices:[]})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();store.close()});
  return {origin:'http://127.0.0.1:'+server.address().port,store,password};
}

const money=async el=>(await el.innerText()).replace(/\s+/gu,'');
// 112.97 × 83% = 93.7651. Rounding each pack separately gives 187.54,
// whereas discounting the combined price would incorrectly give 187.53.
const base='112,97₽',unit='93,77₽',pair='187,54₽';

test('Скидка от настройки администратором до оформления и остановки через «Войти как»',async t=>{
  const {origin,store,password}=await site(t);
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  t.after(()=>browser.close());
  for(const width of [390,1440])await t.test(width+' px',async t=>{
    const mobile=width===390,name='Скидка на корм '+width;
    const page=await browser.newPage({baseURL:origin,viewport:{width,height:844},locale:'ru-RU',
      isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
    t.after(()=>page.close());
    page.setDefaultTimeout(6000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+new URL(r.url()).pathname)});
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin===origin)return route.continue();
      errors.push(url.host);
      return route.abort();
    });
    const by=s=>page.locator(s),press=target=>mobile?target.tap():target.click();
    const click=s=>press(by(s));
    const navigate=async selector=>{
      const [response]=await Promise.all([page.waitForNavigation(),click(selector)]);
      assert.equal(response.status(),200,selector);
    };
    const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),page.url());
    const card=by('.da-card').filter({hasText:name});
    const campaign=()=>read(store).campaigns.find(c=>c.name===name);
    await page.goto(path);
    await by('.login input[name=phone]').fill('+79990000001');
    await by('.login input[name=password]').fill(password);
    await navigate('.login button');
    await navigate('[name=action][value=new]');
    assert.ok(await by('[name=flag][value=none]').isChecked());
    await click('[name=flag][value=yellow]');
    await by('[name=name]').fill(name);
    await by('[name=percent]').fill('17');
    await by('[name=start]').fill('2020-03-03T12:34');
    await by('[name=end]').fill('2099-09-09T16:30');
    await click('#df-picker-open');
    await by('#df-product').fill('FOOD-11');
    const selected=by('#df-products .da-product').filter({hasText:'FOOD-11'});
    await press(selected.locator('.df-add'));
    await click('#df-picker-done');
    await by('#da-items .da-product').waitFor();
    assert.equal(await money(by('#da-items .da-price s')),base);
    assert.equal(await money(by('#da-items .da-price b')),unit);
    await fits();
    await navigate('[name=action][value=save]');
    assert.equal(await card.locator('.tag').innerText(),'Действует');
    assert.deepEqual(campaign().items.map(item=>item.sku),['FOOD-11']);
    assert.deepEqual([...campaign().roles].sort(),['breeder','owner']);
    assert.deepEqual([...campaign().channels].sort(),['desk','shop']);

    async function switchRole(role){
      if(await by('.ll-preview-bar').count())await navigate('.ll-preview-bar a[href="/preview"]');
      else await page.goto('/preview');
      await navigate('.ll-preview-roles button[value='+role+']');
      if(['breeder','owner'].includes(role))assert.equal(new URL(page.url()).pathname,'/catalog');
      else await by('[data-home="'+role+'"]').waitFor();
      await by('.ll-preview-bar').waitFor();
    }
    async function prices(area,reduced,role){
      const cost=area.locator('.dc-cost');
      assert.equal(await money(cost.locator('strong')),reduced?unit:base,role+' · '+page.url());
      if(reduced){
        assert.equal(await money(cost.locator('del')),base);
        assert.equal(await cost.locator('.dc-saving').count(),0);
        if(await area.locator('h1').count())assert.equal(await area.locator('.dc-saving').count(),0);
        else assert.equal(await money(area.locator('.dc-saving')),'−17%');
      }else assert.equal(await area.locator('del,.dc-saving').count(),0);
    }
    async function catalog(role,reduced){
      if(new URL(page.url()).pathname!=='/catalog')await page.goto('/catalog');
      const tile=by('.dc-grid [data-item="11"]');
      await tile.waitFor();
      await prices(tile,reduced,role);
      await prices(by('.dc-grid [data-item="12"]'),false,role);
      await fits();
      await press(tile.locator('h2 a[data-dc-link]'));
      const detail=by('.dc-detail [data-item="11"]');
      await detail.waitFor();
      await prices(detail,reduced,role);
      if(reduced){
        const info=await detail.locator('.dc-promotion').innerText();
        assert.ok(info.includes('Скидка 17% · '+name),info);
        assert.match(info,/03.03.2020, 12:34 до 09.09.2099, 16:30 МСК/);
      }else assert.equal(await detail.locator('.dc-promotion').count(),0);
      await fits();
      return detail;
    }
    async function buyer(detail){
      await press(detail.locator('.dc-add button'));
      await detail.locator('.dc-step').waitFor();
      await press(detail.locator('.dc-step [value=more]'));
      await detail.locator('.dc-step b').getByText('2',{exact:true}).waitFor();
      await click('.ll-nav a[data-section=cart]');
      await by('.shop-buy').waitFor();
      assert.equal(await money(by('#line-11 del')),base);
      assert.equal(await money(by('.shop-bar strong')),pair);
      assert.equal(await money(by('.ll-nav .ll-cart-total')),pair);
      await fits();
      await click('.shop-buy');
      const form=by('form.df[data-shop]');
      await form.waitFor();
      if(!await by('[name=method][value=pickup]').isChecked())await click('label:has([name=method][value=pickup])');
      await by('select[name=payment]').selectOption('qr_cash');
      await click('.shop-composition summary');
      assert.ok((await money(by('.shop-summary li'))).includes('FOOD-11·2×'+unit));
      assert.equal(await money(by('.shop-summary li strong')),pair);
      assert.equal(await money(by('#df-amount')),pair);
      assert.equal(await money(by('.ll-nav .ll-cart-total')),pair);
      await fits();
      const submit=form.getByRole('button',{name:'Сохранить черновик',exact:true});
      const [saved]=await Promise.all([
        page.waitForResponse(r=>r.url()===origin+'/checkout'&&r.request().method()==='POST',{timeout:20000}),
        press(submit)
      ]);
      assert.equal(saved.status(),303);
      await page.waitForURL(origin+'/purchases',{timeout:20000});
      assert.ok((await money(by('body'))).includes(pair));
    }
    for(const reduced of [true,false]){
      if(!reduced){
        await page.goto(path);
        await navigate('[name=action][value=stop]');
        assert.equal(await card.locator('.tag').innerText(),'Выключена');
        assert.ok(campaign().stoppedAt);
      }
      for(const role of ['admin','manager','lead','breeder','owner']){
        if(role!=='admin')await switchRole(role);
        const detail=await catalog(role,reduced);
        if(['admin','manager','lead'].includes(role))assert.equal(await detail.locator('.dc-add').count(),0);
        else if(reduced)await buyer(detail);
      }
      await navigate('.ll-preview-bar button[value=exit]');
      await by('[data-home=admin]').waitFor();
    }
    assert.deepEqual(errors,[]);
  });
});
