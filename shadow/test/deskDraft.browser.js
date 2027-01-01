'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {existsSync,readFileSync}=require('node:fs');
const {chromium}=require('playwright');
const {base,assets}=require('../v2Checkout.cts');
const {editDraft}=require('../desk.cts');
const {fixture,reopened,key}=require('./changeFixture');

test('Редактирование заказа с телефона и ПК сохраняет правки в текущем сеансе и прекращается при потере доступа',async t=>{
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  for(const width of [390,1440]){
    const page=await browser.newPage({viewport:{width,height:850},isMobile:width<600,hasTouch:width<600,serviceWorkers:'block'});
    page.setDefaultTimeout(6000);
    const ctx=await fixture(),errors=[],writes=[];
    let first=true,hangDiscard=false,offline=false;
    await page.clock.install();
    page.on('pageerror',e=>errors.push(e.message));
    const origin='https://shadow.invalid',edit=base+'/new';
    await page.route('**/*',async route=>{
      const request=route.request(),url=new URL(request.url()),path=url.pathname;
      if(url.origin===origin){
        if(path===edit&&request.method()==='GET'){
          const body=first?ctx.html:await reopened(ctx);
          first=false;
          return route.fulfill({contentType:'text/html; charset=utf-8',body:String(body)});
        }
        if(path===base+'/edit-draft'&&request.method()==='POST'){
          const data=Object.fromEntries(new URLSearchParams(request.postData()));
          writes.push(data);
          if(hangDiscard&&data.op==='discard')return;
          if(offline&&data.op==='draft')return route.fulfill({status:409,json:{error:'Обновляем каталог.'}});
          const result=editDraft(ctx.session,data);
          return route.fulfill({status:result.error?409:200,json:result});
        }
        if(path===base+'/product-series')return route.fulfill({json:{items:[{
          id:1,sku:'ABC',tracked:true,limit:3,units:1,stock:3,availableUnits:3,
          series:[{key,label:'Серия А',packs:3,freeUnits:3}]
        }]}});
        if(path===base+'/addresses'||path===base+'/history')return route.fulfill({json:{items:[]}});
        if(path==='/shadow-shell.css')return route.fulfill({contentType:'text/css',body:readFileSync(__dirname+'/../shell.css')});
        if(path==='/style.css'||path==='/favicon.ico'||path.startsWith('/brand/'))return route.fulfill({status:204});
        const asset=assets.get(path);
        if(asset)return route.fulfill({contentType:asset.type+'; charset=utf-8',body:asset.body});
      }
      errors.push(path);
      return route.abort();
    });
    await page.goto(origin+edit+'?edit='+ctx.record.id);
    const panel=page.locator('#df-draft'),flat=page.locator('[name=flat]');
    const remove=panel.getByRole('button',{name:'Удалить черновик'});
    assert.deepEqual(errors,[]);
    assert.equal(await remove.isVisible(),false);
    await flat.fill('055');
    await panel.getByText(/Черновик сохранён/).waitFor();
    const saved=JSON.parse(writes.at(-1).draft);
    assert.equal(saved.fields.flat,'055');
    assert.equal(saved.fields.intercom,'0021');
    assert.equal(saved.lines[0].customPrice,'310');
    assert.deepEqual(saved.lines[0].seriesChoice,[{key,packs:1}]);
    assert.equal(await flat.evaluate(el=>el===document.activeElement),true);
    // A server-side rejection keeps the last valid draft and never retries
    // this invalid snapshot on the normal timer or an urgent flush.
    await flat.evaluate(el=>{
      el.value='0'.repeat(21);
      el.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await panel.getByText(/Проверьте поля черновика/).waitFor();
    const rejected=writes.length;
    await page.clock.fastForward(8500);
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    assert.equal(ctx.session.forms.get(writes.at(-1).key).draft.fields.flat,'055');
    offline=true;
    await flat.fill('057');
    await panel.getByText(/повторяем попытку/).waitFor();
    assert.equal(writes.length,rejected+1);
    assert.equal(JSON.parse(writes.at(-1).draft).fields.flat,'057');
    // A different 409 (temporarily unavailable catalogue) still retries.
    offline=false;
    await page.clock.fastForward(4100);
    await panel.getByText(/Черновик сохранён/).waitFor();
    assert.equal(writes.length,rejected+2);
    assert.equal(ctx.session.forms.get(writes.at(-1).key).draft.fields.flat,'057');
    // A final request must include an edit made inside the debounce window.
    const response=page.waitForResponse(r=>r.url().endsWith('/edit-draft')&&r.status()===200);
    await page.evaluate(()=>{
      const field=document.querySelector('[name=flat]');
      field.value='061';
      field.dispatchEvent(new Event('input',{bubbles:true}));
      window.dispatchEvent(new Event('beforeunload'));
    });
    await response;
    assert.equal(writes.at(-1).final,'1');
    assert.equal(JSON.parse(writes.at(-1).draft).fields.flat,'061');
    await page.reload();
    await panel.getByText(/Черновик восстановлен/).waitFor();
    assert.equal(await flat.inputValue(),'061');
    assert.equal(await panel.getAttribute('data-snapshot'),null);
    assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
    hangDiscard=true;
    page.once('dialog',dialog=>dialog.accept());
    await Promise.all([page.waitForRequest(r=>r.url().endsWith('/edit-draft')&&
      new URLSearchParams(r.postData()).get('op')==='discard'),remove.click()]);
    assert.equal(await page.locator('form.df').evaluate(form=>form.inert),true);
    await page.clock.fastForward(10100);
    await page.getByText(/Не удалось подтвердить удаление/).waitFor();
    assert.equal(await page.locator('form.df').evaluate(form=>form.inert),false);
    assert.equal(await flat.inputValue(),'061');
    assert.equal(ctx.session.forms.get(writes.at(-1).key).draft.fields.flat,'061');
    hangDiscard=false;
    await flat.fill('062');
    await panel.getByText(/Черновик сохранён/).waitFor();
    assert.equal(ctx.session.forms.get(writes.at(-1).key).draft.fields.flat,'062');
    page.once('dialog',dialog=>dialog.accept());
    await Promise.all([page.waitForEvent('load'),remove.click()]);
    assert.equal(await flat.inputValue(),'17');
    assert.equal(writes.at(-1).op,'discard');
    assert.equal(await remove.isVisible(),false);
    await reopened(ctx); // the same order was reopened in another tab
    await flat.fill('073');
    await panel.getByText(/в другой вкладке/).waitFor();
    assert.equal(await remove.isVisible(),false);
    assert.equal(await flat.inputValue(),'073');
    assert.deepEqual(errors,[]);
    await page.close();
  }
});
