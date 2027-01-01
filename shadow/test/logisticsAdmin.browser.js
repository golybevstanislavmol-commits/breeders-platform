'use strict';

// node --test test/logisticsAdmin.browser.js
// Isolated PostgreSQL, HTTP server and browser. No external map provider.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {openStore}=require('../store.cts');
const {openMemory}=require('../v2Memory.cts');
const {web}=require('../http.cts');
const {create}=require('../logistics.cts');

async function fixture(t){
  const db=await openMemory();
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const phone='+79990000001',password=randomUUID();
  const access={
    login:async(name,value)=>name.replace(/\D/g,'')===phone.slice(1)&&value===password?{id:'5',epoch:'1'}:null,
    current:async identity=>identity.id==='5'&&identity.epoch==='1'
  };
  const logistics=create({},{connect:work=>work(db)});
  const server=web({logistics,store,access,status:()=>store.status()});
  t.after(async()=>{
    server.close();server.closeAllConnections();
    store.close();
    await db.close();
  });
  await db.query('CREATE SCHEMA v2');
  await require('../v2Ledger.cts').install(db);
  await db.query("INSERT INTO settings(key,value) VALUES('checkout',$1)",[JSON.stringify({
    courier:true,courier_price:200,payments:['online'],paymentOptionsVersion:3,days:4
  })]);
  store.publish({count:0,readOnly:true,source:'local'},new Date().toISOString());
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  t.after(()=>browser.close());
  return {browser,origin,phone,password,db};
}

async function fits(page,label){
  await page.evaluate(()=>document.fonts.ready);
  const sizes=await page.evaluate(()=>{
    const width=innerWidth;
    const over=[...document.querySelectorAll('.ll-logistics :is(a,button,input,textarea,canvas)')].filter(el=>{
      const r=el.getBoundingClientRect();
      return r.width&&(r.left< -1||r.right>width+1);
    }).slice(0,5).map(el=>el.name||el.id||el.textContent.trim().slice(0,45));
    return {width,scroll:document.documentElement.scrollWidth,over};
  });
  assert.ok(sizes.scroll<=sizes.width+1,label+' '+JSON.stringify(sizes));
  assert.deepEqual(sizes.over,[],label);
}

test('Администратор открывает карту, настраивает выдачу и курьера, проверяет рейсы',async t=>{
  const {browser,origin,phone,password,db}=await fixture(t);
  for(const width of [375,1366])await t.test(String(width),async t=>{
    const mobile=width===375;
    const context=await browser.newContext({viewport:{width,height:812},isMobile:mobile,hasTouch:mobile});
    t.after(()=>context.close());
    context.setDefaultTimeout(12000);
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',msg=>{if(/Content Security Policy/i.test(msg.text()))errors.push(msg.text())});
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin===origin)return route.continue();
      errors.push(url.origin);
      return route.abort();
    });
    const press=locator=>mobile?locator.tap():locator.click();
    const link=label=>page.getByRole('navigation',{name:'Логистика'}).getByRole('link',{name:label,exact:true});
    const input=name=>page.locator('.ll-pickup [name="'+name+'"]');
    await page.goto(origin+'/login');
    await page.locator('.login [name=phone]').fill(phone);
    await page.locator('.login [name=password]').fill(password);
    await press(page.locator('.login button'));
    await page.waitForURL(origin+'/account');
    for(const w of mobile?[width]:[1024,1180,width]){
      await page.setViewportSize({width:w,height:812});
      assert.equal(await page.locator('.ll-head .ll-who,.ll-head form[action="/logout"]').count(),0);
      assert.equal(await page.locator('main form[action="/logout"] button:visible').count(),1);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await press(page.locator('.ll-links a[href="/admin/delivery"]'));
    await page.waitForURL(origin+'/admin/delivery');
    assert.equal(await link('Зоны и тарифы').getAttribute('aria-current'),'page');
    const map=page.locator('#dc-map canvas');
    await map.waitFor({state:'visible'});
    await page.waitForFunction(()=>{
      const map=document.querySelector('#dc-map canvas');
      if(!map?.width||!map.height)return false;
      const pixels=new Uint32Array(map.getContext('2d').getImageData(0,0,map.width,map.height).data.buffer);
      return pixels.some(pixel=>pixel!==pixels[0]);
    });
    assert.ok(await page.locator('#dc-region option').count()>1);
    assert.ok((await map.boundingBox()).width>200);
    await press(page.locator('#dc-map button').first());
    await fits(page,'Карта');
    await press(link('Курьер и самовывоз'));
    await page.waitForURL(origin+'/admin/checkout');
    assert.equal(await page.locator('script[src^="/logisticsForms.js"]').count(),1);
    await page.evaluate(()=>{window.currentPickupDocument=true});
    assert.equal(await link('Курьер и самовывоз').getAttribute('aria-current'),'page');
    assert.equal(await page.locator('.pickup-store').count(),3);
    assert.equal(await page.locator('.ll-pickup button').count(),1);
    await fits(page,'Курьер и самовывоз');
    const id=mobile?0:2;
    const field=key=>input('pickup_'+key+'_'+id);
    const price=String(width);
    const address='Лесная улица, '+width;
    await input('courier_price').fill(price);
    await input('free_from').fill('2500');
    await input('days').fill('5');
    await input('slots').fill('10–12\n14–18');
    await press(page.locator('.pickup-store .pickup-toggle').nth(id));
    assert.ok(await field('enabled').isChecked());
    const save=async status=>{
      const response=page.waitForResponse(r=>r.url()===origin+'/admin/checkout'&&r.request().method()==='POST');
      await press(page.getByRole('button',{name:'Сохранить настройки',exact:true}));
      assert.equal((await response).status(),status);
    };
    await save(422);
    await page.locator('.ll-pickup [role=alert]').filter({hasText:/укажите адрес склада/}).waitFor();
    assert.equal(await input('courier_price').inputValue(),price);
    await fits(page,'Предупреждение');
    await field('address').fill(address);
    await field('hours').fill('Пн–пт 10–18');
    await field('note').fill('Вторые ворота');
    const revision=await input('revision').inputValue();
    await save(303);
    await page.waitForFunction(previous=>{
      const field=document.querySelector('.ll-pickup [name=revision]');
      return field&&field.value!==previous;
    },revision);
    await page.waitForLoadState('load');
    assert.equal(await page.evaluate(()=>window.currentPickupDocument),true);
    await page.reload();
    assert.ok(await field('enabled').isChecked());
    assert.equal(await field('address').inputValue(),address);
    assert.equal(await field('hours').inputValue(),'Пн–пт 10–18');
    assert.equal(await field('note').inputValue(),'Вторые ворота');
    assert.equal(await input('courier_price').inputValue(),price);
    const {rows:[row]}=await db.query("SELECT value FROM settings WHERE key='checkout'");
    const saved=JSON.parse(row.value);
    assert.equal(saved.days,5);
    assert.deepEqual(saved.slots,['10–12','14–18']);
    assert.equal(saved.pickup_locations[id].address,address);
    assert.deepEqual(saved.payments,['online']);
    await press(link('Рейсы'));
    await page.waitForURL(origin+'/admin/delivery/runs');
    await page.evaluate(()=>{window.currentRunsDocument=true});
    assert.equal(await link('Рейсы').getAttribute('aria-current'),'page');
    await page.getByRole('heading',{name:'Заказы по рейсам'}).waitFor();
    await fits(page,'Заказы по рейсам');
    const selected=page.locator('p.filters a[aria-current="date"]');
    const initialDay=await selected.getAttribute('href');
    await press(page.getByRole('link',{name:/Без даты/}));
    await page.waitForURL(origin+'/admin/delivery/runs?day=pending');
    await fits(page,'Без даты');
    assert.equal(await page.evaluate(()=>window.currentRunsDocument),true);
    await page.goBack();
    await page.waitForURL(origin+'/admin/delivery/runs');
    await page.waitForFunction(day=>document.querySelector('p.filters a[aria-current="date"]')?.getAttribute('href')===day,initialDay);
    assert.equal(await page.evaluate(()=>window.currentRunsDocument),true);
    assert.deepEqual(errors,[]);
  });
});
