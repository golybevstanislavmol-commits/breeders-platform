'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {existsSync,readFileSync}=require('node:fs');
const {chromium}=require('playwright');
const {base,assets,checkout}=require('../v2Checkout.cts');
const {editDraft,submit}=require('../desk.cts');
const {config,terms}=require('../deskTerms.mts');
const {fixture,reopened,key}=require('./changeFixture');

async function editor(t,browser,role,width,linked){
  const page=await browser.newPage({viewport:{width,height:850},isMobile:width<600,hasTouch:width<600,serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  const ctx=await fixture(),errors=[],writes=[],posted=[],saved=[];
  ctx.session.role=role;
  ctx.session.identity={live:true,id:role==='manager'?7:8,role};
  ctx.change.linked=linked;
  ctx.record.details.payment='online';
  ctx.record.details.feeCents=0;
  ctx.record.total=620;
  // The original date and free delivery remain fixed after the tariff changes.
  if(linked)Object.assign(ctx.record.details,{date:'2020-02-28',interval:'11:00–13:00'});
  const settings=ctx.options.settings=linked
    ?config({courier_price:350,free_from:1000},role==='lead'?{config:{enabled:true,zones:[]}}:{})
    :config({courier_price:0});
  ctx.desk.terms.validate=(b,total,entry)=>terms({settings},b,total,entry);
  ctx.html=await reopened(ctx);
  const worker=checkout();
  t.after(()=>worker.close());
  t.after(()=>page.close());
  let first=true;
  const network={hangDiscard:false,offline:false};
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
      if(path===edit&&request.method()==='POST'){
        const b=Object.fromEntries(new URLSearchParams(request.postData()));
        posted.push(b);
        const result=await submit({...ctx,b,checkout:worker,revise:async input=>{
          saved.push(input);
          return {url:ctx.repeat.href};
        }});
        return route.fulfill({status:result.error?409:200,json:result});
      }
      if(path===ctx.repeat.href)return route.fulfill({contentType:'text/html',body:'ok'});
      if(path===base+'/edit-draft'&&request.method()==='POST'){
        const data=Object.fromEntries(new URLSearchParams(request.postData()));
        writes.push(data);
        if(network.hangDiscard&&data.op==='discard')return;
        if(network.offline&&data.op==='draft')return route.fulfill({status:409,json:{error:'Обновляем каталог.'}});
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
  await page.goto(origin+edit+'?edit=v2-'+ctx.record.id);
  return {page,ctx,errors,writes,network,posted,saved,origin};
}

test('Редактирование заказа с телефона и ПК сохраняет правки в текущем сеансе и прекращается при потере доступа',async t=>{
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  for(const width of [390,1440]){
    const {page,ctx,errors,writes,network}=await editor(t,browser,'manager',width,false);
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
    network.offline=true;
    await flat.fill('057');
    await panel.getByText(/повторяем попытку/).waitFor();
    assert.equal(writes.length,rejected+1);
    assert.equal(JSON.parse(writes.at(-1).draft).fields.flat,'057');
    // A different 409 (temporarily unavailable catalogue) still retries.
    network.offline=false;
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
    network.hangDiscard=true;
    page.once('dialog',dialog=>dialog.accept());
    await Promise.all([page.waitForRequest(r=>r.url().endsWith('/edit-draft')&&
      new URLSearchParams(r.postData()).get('op')==='discard'),remove.click()]);
    assert.equal(await page.locator('form.df').evaluate(form=>form.inert),true);
    await page.clock.fastForward(10100);
    await page.getByText(/Не удалось подтвердить удаление/).waitFor();
    assert.equal(await page.locator('form.df').evaluate(form=>form.inert),false);
    assert.equal(await flat.inputValue(),'061');
    assert.equal(ctx.session.forms.get(writes.at(-1).key).draft.fields.flat,'061');
    network.hangDiscard=false;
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

  }
});

test('Сохранение формы до и после проведения в 1С',async t=>{
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  for(const role of ['manager','lead'])for(const width of [390,1440])for(const linked of [false,true]){
    await t.test(role+' · '+width+(linked?' · только товары':' · обычная правка'),async t=>{
      const {page,ctx,errors,writes,posted,saved,origin}=await editor(t,browser,role,width,linked);
      const by=selector=>page.locator(selector);
      const field=name=>by('[name='+name+']');
      const notes=field('onec_comment'),flat=field('flat'),panel=by('#df-draft');
      assert.equal(await by('form[data-items-only]').count(),Number(linked));
      assert.equal(await field('orderWarehouse').isDisabled(),linked);
      assert.equal(await field('payment').isDisabled(),true);
      for(const input of [flat,notes,field('r_phone'),field('date')])
        assert.equal(await input.evaluate(el=>!!el.closest('[inert]')),linked);
      if(linked){
        assert.equal(await by('script[src^="/deskNotes.js"]').count(),0);
        assert.equal(await by('#df-kennels').isVisible(),false);
        assert.equal(await field('date').inputValue(),'2020-02-28');
        assert.equal(await field('slot').inputValue(),'11:00–13:00');
        assert.equal(await by('[data-delivery-checkout]').count(),0);
        assert.equal(await by('form.df').getAttribute('data-delivery'),'0');
      }else{
        await flat.fill('25');
        await notes.fill('Новая заметка');
      }
      const more=by('#df-cart button[aria-label^="Увеличить количество"]');
      // Earlier edits can still display a confirmation while quantity is pending.
      await Promise.all([
        page.waitForResponse(r=>r.url().endsWith('/edit-draft')&&r.status()===200&&
          JSON.parse(new URLSearchParams(r.request().postData()).get('draft')).lines[0].qty===3),
        width===390?more.tap():more.click()
      ]);
      await panel.getByText(/Черновик сохранён/).waitFor();
      const draft=JSON.parse(writes.at(-1).draft);
      assert.equal(draft.lines[0].qty,3);
      if(linked){
        assert.deepEqual(Object.keys(draft.fields),['query']);
        assert.equal(draft.address,undefined);
        // Old snapshots may contain delivery changes. The posted order wins.
        const savedDraft=ctx.session.forms.get(writes.at(-1).key).draft;
        Object.assign(savedDraft.fields,{flat:'99',onec_comment:'Старый текст',who:'me',date:'2035-05-10',slot:''});
        savedDraft.address='Чужой адрес';
      }
      await page.reload();
      await panel.getByText(/Черновик восстановлен/).waitFor();
      assert.equal(await flat.inputValue(),linked?'17':'25');
      assert.equal(await notes.inputValue(),linked?'Сохранить примечание':'Новая заметка');
      assert.ok(await field('who').isChecked());
      const save=page.getByRole('button',{name:'Сохранить изменения',exact:true});
      const [result]=await Promise.all([
        page.waitForResponse(r=>r.url().endsWith(base+'/new')&&r.request().method()==='POST'),
        width===390?save.tap():save.click()
      ]);
      if(!result.ok())assert.fail(await result.text());
      await page.waitForURL(origin+ctx.repeat.href);
      assert.deepEqual(errors,[]);
      assert.equal(posted.length,1);
      assert.equal(saved.length,1);
      const [{change,record}]=saved;
      assert.deepEqual(change,ctx.change);
      assert.equal(record.details.payment,'online');
      assert.equal(record.details.feeCents,0);
      assert.equal(record.details.deskDate,linked?'2020-02-28':'2099-12-31');
      assert.equal(record.details.interval,linked?'11:00–13:00':'');
      assert.equal(record.details.onecNotes.order,linked?'Сохранить примечание':'Новая заметка');
      assert.equal(record.details.onecNotes.delivery,'Позвонить заранее');
      assert.equal(record.details.recipientPhone,'+79000000002');
      assert.equal(record.details.flat,linked?'17':'25');
      assert.equal(record.items[0].qty,3);
      assert.equal(record.total,930);
    });
  }
});
