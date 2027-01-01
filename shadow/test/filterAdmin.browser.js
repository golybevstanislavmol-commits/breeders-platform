'use strict';

// Run with node --test test/filterAdmin.browser.js. All requests are intercepted.
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {page}=require('../filterAdmin.cts');

test('Настройка фильтров на телефоне и ПК сохраняет полный порядок и не отправляет скрытые служебные поля',async t=>{
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  const p=await browser.newPage();
  p.setDefaultTimeout(3500);
  const errors=[],posted=[];
  p.on('pageerror',e=>errors.push(e.message));
  const labels=['Тип товара','Бренд','Для кого','Возраст','Вкус','Фасовка','Страна производства','Особенности состава','Форма выпуска','Размер питомца','Длинное название характеристики <script>throw 1</script>'];
  const rows=labels.map((label,i)=>({label,key:'key'+i,enabled:i<6,detail:i>1,highlight:i===1,
    count:3820-i,valuesCount:i+5,example:['Влажный корм, сухой корм, лакомства','KLATZ!, BOWL WOW','Кошки, собаки','Для взрослых, для щенков и котят'][i%4],
    canFilter:i!==8,canDetail:i!==0}));
  const html=page({token:'fake',nonce:'abc',revision:'test',rows});
  const url='https://shadow.invalid/admin/catalog-filters';
  const style=['style','shell','theme','layout','filterAdmin'].map(name=>readFileSync(__dirname+'/../'+name+'.css','utf8')).join('\n');
  const client=Promise.withResolvers();
  await p.route('**/*',async route=>{
    const req=route.request();
    if(req.url()===url){
      if(req.method()==='POST')posted.push(new URLSearchParams(req.postData()));
      return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
    }
    const path=new URL(req.url()).pathname;
    if(path==='/uiRuntime.js')return route.fulfill({contentType:'text/javascript',body:require('../uiAssets.mts').read('runtime')});
    if(path==='/filterAdminClient.js'){
      await client.promise;
      return route.fulfill({contentType:'text/javascript',body:require('../uiAssets.mts').read('filters')});
    }
    if(path==='/style.css')return route.fulfill({contentType:'text/css',body:style});
    if(['/brand/latin.woff2','/brand/cyrillic.woff2'].includes(path))
      return route.fulfill({contentType:'font/woff2',body:readFileSync(__dirname+'/../../public/brand/montserrat/'+path.split('/').pop())});
    return route.abort();
  });
  // Hold the deferred bundle to check the real server output, then ensure
  // hydration attaches to that list instead of replacing it on startup.
  await p.goto(url,{waitUntil:'commit'});
  const find=p.locator('#fa-form input[type=search]'),scope=p.locator('.fa-tools select');
  const lastRow=p.locator('.fa-row').last();
  let rendered;
  try{
    await p.locator('.fa-row').nth(rows.length-1).waitFor();
    assert.equal(await find.isDisabled(),true);
    assert.equal(await lastRow.locator('h2').textContent(),labels.at(-1));
    rendered=await lastRow.elementHandle();
  }finally{
    client.resolve();
  }
  await p.waitForLoadState('load');
  await p.locator('#fa-form fieldset:enabled').waitFor();
  assert.equal(await rendered.evaluate(node=>node.isConnected),true);
  await p.evaluate(()=>document.fonts.ready);
  const row=i=>p.locator('[data-key=key'+i+']');
  const toggle=(i,key)=>row(i).locator('[data-field='+key+']');
  const save=p.locator('[value=save]'),reset=p.locator('[value=reset]');
  for(const width of [320,360,390,560,561,760,761,1024,1440]){
    await p.setViewportSize({width,height:820});
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),String(width));
    const box=await save.boundingBox(),nav=await p.locator('.ll-nav').boundingBox();
    assert.ok(box.y+box.height<=(width<1024?nav.y:820),String(width));
  }
  for(const width of [360,1280]){
    await p.setViewportSize({width,height:780});
    assert.equal(await save.isDisabled(),true);
    assert.equal(await scope.locator('[value=all]').textContent(),'Все · 11');
    assert.equal(await row(10).locator('h2').textContent(),labels[10]);
    const last=row(10).locator('[type=number]');
    await last.fill('1');
    assert.equal(await p.locator('.fa-row').last().getAttribute('data-key'),'key10');
    await last.fill('12');
    await last.press('Enter');
    assert.equal(await last.inputValue(),'11');
    assert.equal(await save.isDisabled(),true);
    await find.fill('СТРАНА произ');
    assert.equal(await scope.locator('[value=all]').textContent(),'Все · 1');
    assert.equal(await scope.locator('[value=enabled]').textContent(),'В фильтрах · 0');
    await find.fill('');
    await row(4).locator('[type=number]').fill('2');
    assert.equal(await save.isEnabled(),true);
    await Promise.all([p.waitForEvent('load'),save.click()]);
    assert.equal(JSON.parse(posted.at(-1).get('rows'))[1].key,'key4');
    assert.equal(await save.isDisabled(),true);
    assert.equal(await toggle(0,'detail').isDisabled(),true);
    assert.equal(await toggle(8,'enabled').isDisabled(),true);
    await scope.selectOption('highlight');
    assert.equal(await p.locator('.fa-row:visible').count(),1);
    await find.fill('молоко');
    await p.locator('[data-all]').click();
    await find.fill('стран');
    await find.press('Enter');
    assert.equal(await p.locator('.fa-row:visible').count(),1);
    await toggle(6,'enabled').check();
    await toggle(6,'highlight').check();
    await toggle(6,'detail').uncheck();
    const position=row(6).locator('input[type=number]');
    await position.fill('2');
    await position.press('Enter');
    await row(6).locator('[data-move="-1"]').click();
    assert.equal(await position.inputValue(),'1');
    assert.equal(await row(6).locator('[data-move="-1"]').isDisabled(),true);
    await find.fill('');
    await toggle(1,'enabled').uncheck();
    assert.ok(await toggle(1,'highlight').isDisabled());
    assert.ok(!await toggle(1,'highlight').isChecked());
    await find.fill('стран');
    assert.equal(await p.locator('.fa-row:visible').count(),1);
    const before=posted.length;
    p.once('dialog',dialog=>dialog.dismiss());
    await reset.click();
    assert.equal(posted.length,before);
    await Promise.all([p.waitForEvent('load'),save.click()]);
    const body=posted.at(-1);
    assert.deepEqual([...body.keys()].sort(),['action','revision','rows','token']);
    assert.equal(body.get('action'),'save');assert.equal(body.get('revision'),'test');
    assert.equal(posted.length,before+1);
    const result=JSON.parse(body.get('rows'));
    assert.deepEqual(result.map(r=>r.key),[6,0,1,2,3,4,5,7,8,9,10].map(i=>'key'+i));
    assert.deepEqual(result[0],{key:'key6',enabled:true,detail:false,highlight:true});
    assert.equal(result[2].highlight,false);
    p.once('dialog',dialog=>dialog.accept());
    await Promise.all([p.waitForEvent('load'),reset.click()]);
    assert.equal(posted.at(-1).get('action'),'reset');
  }
  assert.deepEqual(errors,[]);
});
