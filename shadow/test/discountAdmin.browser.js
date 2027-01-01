'use strict';

// Run with node --test test/discountAdmin.browser.js. Only local HTTP and
// a disposable SQLite profile are used. No live orders or external requests.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');
const {build}=require('../catalog.cts');
const {path,read}=require('../discountAdmin.cts');

const now=Date.parse('2030-05-01T09:00:00Z');
const rows=Array.from({length:30},(_,i)=>({
  id:i+1,sku:'SKU'+(i+100),name:'Сухой корм для взрослых собак с курицей '+i,
  brand:i<2?'Fint':'Лапка',pack:i===1?'10 кг':'1 кг',cents:i===1?11299:11201,active:true,
  linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1
}));
const snapshot=build({rows,source:'fixture',readOnly:true,expected:rows.length},'fixture',now);

async function fits(page){
  await page.evaluate(()=>document.fonts.ready);
  const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(
    '.da-admin,.da-card details[open],dialog[open],.df-filter-body,#df-products'
  )].filter(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1).map(el=>el.id||el.tagName));
  assert.deepEqual(overflow,[]);
}

test('Скидки в браузере. Цены с копейками, точные фасовки и история',async t=>{
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  t.after(()=>browser.close());
  for(const [role,width] of [['admin',390],['lead',1440]])await t.test(role+' · '+width,async t=>{
    const mobile=width<500;
    const store=openStore(':memory:',randomBytes(32).toString('base64url'));
    const access={login:async name=>name==='admin'?{id:'1',epoch:'0'}:null,current:async user=>user.id==='1'};
    const liveAccess={isOwner:name=>name==='admin',current:async user=>user.id==='2',
      login:async name=>name==='lead'?{id:'2',live:true,role:'lead',version:'fixture',epoch:'0',staffEpoch:'0'}:null};
    const server=web({access,liveAccess,store,status:store.status,catalog:()=>snapshot,clock:()=>now});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    t.after(()=>{server.closeAllConnections();server.close();store.close()});
    const origin='http://127.0.0.1:'+server.address().port;
    const page=await browser.newPage({baseURL:origin,viewport:{width,height:844},locale:'ru-RU',
      isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
    t.after(()=>page.close());
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+' '+new URL(r.url()).pathname)});
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin===origin)return route.continue();
      errors.push(url.host);
      return route.abort();
    });
    await page.goto(path);
    await page.getByText('Скидки на товары',{exact:true}).waitFor();
    assert.equal(await page.locator('[name=resume]').inputValue(),path);
    assert.equal(await page.locator('.da-admin').count(),0);
    const login=await page.request.post('/login',{form:{phone:role,password:randomUUID(),resume:path},headers:{origin},maxRedirects:0});
    assert.equal(login.status(),303);
    assert.equal(login.headers().location,path);
    const by=s=>page.locator(s),press=target=>mobile?target.tap():target.click();
    const click=s=>press(by(s));
    const submit=async action=>{
      const [res]=await Promise.all([page.waitForNavigation(),click('[name=action][value='+action+']')]);
      assert.equal(res.status(),200);
    };
    const price=async(area,after='90,39 ₽')=>{
      const line=by(area+' .da-product').filter({hasText:'SKU101'});
      assert.equal(await line.locator('.da-price s').innerText(),'112,99 ₽');
      assert.equal(await line.locator('.da-price b').innerText(),after);
    };
    assert.equal((await page.goto(path)).status(),200);
    await submit('new');
    const flag=value=>by('[name=flag][value='+value+']');
    assert.ok(await flag('none').isChecked());
    await press(flag('red'));
    assert.ok(await by('#da-name-hint').isVisible());
    await by('[name=name]').fill('Неделя корма');
    await by('[name=percent]').fill('20');
    await by('[name=end]').fill('2030-05-04T12:20');
    await fits(page);
    await click('#df-picker-open');
    await by('#df-products .da-product').first().waitFor();
    const matches=by('#df-products .da-product');
    assert.equal(await matches.count(),25);
    await press(by('#df-products').getByText('Показать ещё',{exact:true}));
    await matches.nth(29).waitFor();
    assert.equal(await matches.count(),30);
    await press(page.getByText('Выбрать все найденные'));
    await by('#df-picker-count').getByText('Выбрано · 30',{exact:true}).waitFor();
    await click('#df-picker-done');
    assert.equal(await by('#da-count').innerText(),'Товары · 30');
    assert.equal(await by('#da-items .da-product').count(),12);
    await press(page.getByText('Показать ещё · 18',{exact:true}));
    assert.equal(await by('#da-items .da-product').count(),30);
    await press(page.getByText('Убрать все товары'));
    await click('#df-picker-open');
    await by('#df-product').fill('SKU101');
    await price('#df-products');
    await click('#df-products .df-add');
    await by('#df-product').fill('');
    await by('#df-products .da-product').nth(3).waitFor();
    await fits(page);
    await click('#df-filters-open');
    const brand=by('#df-filters .df-options label').filter({hasText:'Fint'});
    await brand.waitFor();
    await fits(page);
    await press(brand);
    await by('#df-filters-apply').getByText('Показать · 2',{exact:true}).waitFor();
    await click('#df-filters-apply');
    await press(page.getByText('Выбрать все найденные'));
    await by('#df-picker-count').getByText('Выбрано · 2').waitFor();
    await click('#df-picker-done');
    await press(page.getByText('Убрать все товары'));
    await press(page.getByText('Вернуть товары · 2'));
    assert.equal(await by('#da-items .da-product').count(),2);
    await price('#da-items');
    await fits(page);
    await submit('save');
    assert.equal(read(store).campaigns[0].items.length,2);
    await submit('stop');
    await submit('enable');
    await submit('edit');
    assert.ok(await flag('red').isChecked());
    await press(flag('yellow'));
    await price('#da-items');
    await by('[name=percent]').fill('12');
    await price('#da-items','99,43 ₽');
    const other=by('#da-items .da-product').filter({hasText:'SKU100'});
    assert.equal(await other.locator('.da-price b').innerText(),'98,57 ₽');
    await submit('save');
    await click('.da-card details summary');
    const history=by('.da-card details[open]');
    assert.ok(await history.isVisible());
    const changes=await history.innerText();
    for(const text of ['Скидка создана','Скидка остановлена','Скидка включена','20% → 12%','Красный → Жёлтый','01.05.2030, 12:00 МСК',
      mobile?'Администратор':'Главный менеджер','SKU101 · 10 кг'])assert.ok(changes.includes(text),text);
    await fits(page);
    await submit('edit');
    assert.ok(await flag('yellow').isChecked());
    await press(flag('none'));
    await submit('save');
    assert.equal(read(store).campaigns[0].flag,'none');
    assert.deepEqual(errors,[]);
  });
});
