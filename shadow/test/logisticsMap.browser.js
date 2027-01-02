'use strict';

// Run with node --test test/logisticsMap.browser.js. No network or external data.
const test=require('node:test');
const assert=require('node:assert/strict');
const {existsSync,readFileSync}=require('node:fs');
const {chromium}=require('playwright');
const {create}=require('../logistics.cts');
const {css}=require('../styles.cts');
const rules=require('../../src/delivery/config');


test('Логистика на ПК и телефоне работает с локальной картой без внешних скриптов',async t=>{
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  t.after(()=>browser.close());
  const origin='https://shadow.invalid';
  const nonce='abc123',token='local-only',session={token,role:'admin'};
  const {config}=await rules.load({query:async()=>({rows:[]})});
  const settings={value:JSON.stringify(config),version:1};
  const db={async query(sql,args) {
    if(sql.includes('to_regclass'))return {rows:[{present:true}]};
    if(sql.includes("key='checkout'"))return {rows:[]};
    if(sql.includes("key='delivery_zones'"))return {rows:[settings]};
    if(sql.startsWith('UPDATE public.settings')){
      assert.equal(args[0],'delivery_zones');
      settings.value=args[1];settings.version++;
      return {rowCount:1};
    }
    if(/^(BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory_xact_lock)/.test(sql))return {};
    throw Error('Unexpected database operation');
  }};
  const geo=require('../logisticsGeo.cts').create({},{request(){throw Error('External request')}});
  geo.status={...geo.status,suggestYandex:true,private:'never-render'};
  const {assets,handle}=create({},{connect:work=>work(db),geo});
  const invoke=(path,b)=>handle({path,post:!!b,session,b,nonce,secure:true,current:()=>true,
    suggest:async()=>({choices:[{city:'Рязань',street:'Ленина, 5',hasHouse:true}]}),
    send:(status,body)=>({status,body})});
  const page=await invoke('/admin/delivery');
  const body=require('../uiAssets.mts').workspace(page.body,nonce);
  assert.doesNotMatch(body,/delivery(?:Admin|Coverage|SplitEditor|Atlas)\.js/);
  for (const suffix of ['Admin','Coverage','SplitEditor','Atlas'])
    assert.equal(assets.has('/delivery'+suffix+'.js'),false);
  assert.equal(body.split('id="dc-root"').length,2);
  assert.equal(body.split('src="/logisticsMapLocal.js"').length,2);
  assert.doesNotMatch(body,/never-render|delivery-yandex-map|<script[^>]+https?:/);
  assert.equal((body.match(/href="\/admin\/delivery\/runs"/g)||[]).length,1);
  const headers={'content-security-policy':"default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; script-src 'nonce-"+nonce+"'; base-uri 'none'; form-action 'self'"};
  const p=await browser.newPage({viewport:{width:1370,height:900},hasTouch:true});
  p.setDefaultTimeout(6000);
  const errors=[],saved=[],lookups=[];
  p.on('pageerror',e=>errors.push(e.message));
  p.on('console',m=>{if(m.type()==='error')errors.push(m.text())});
  p.on('dialog',d=>d.accept());
  await p.route('**/*',async r=>{
    const request=r.request();
    const url=new URL(request.url()),path=url.pathname;
    if(url.origin!==origin) {errors.push('External request');return r.abort()}
    if(request.method()==='POST'){
      const data=request.postDataJSON();
      if(data.token!==token) return r.fulfill({status:403,json:{error:'token'}});
      const result=await invoke(path,data);
      const json=JSON.parse(result.body);
      if(result.status!==200)errors.push(json.error);
      if(path==='/admin/delivery')saved.push({data,json});
      if(path==='/admin/delivery/check')lookups.push(json.quote.zoneId);
      return r.fulfill({status:result.status,json});
    }
    if(path==='/admin/delivery')return r.fulfill({body,headers,contentType:'text/html; charset=utf-8'});
    if(path==='/uiRuntime.js'||path==='/workspace.js')
      return r.fulfill({body:require('../uiAssets.mts').read(path==='/uiRuntime.js'?'runtime':'workspace'),contentType:'text/javascript'});
    if(path==='/style.css')return r.fulfill({body:css,contentType:'text/css'});
    const assetPath=(path+url.search).replace(/\?v=\d+$/,'');
    if(assets.has(assetPath)){
      const {body,type}=assets.get(assetPath);
      return r.fulfill({body,contentType:type});
    }
    if(['/brand/ligalap.svg','/brand/cyrillic.woff2','/brand/latin.woff2'].includes(path))
      return r.fulfill({body:readFileSync(__dirname+(path.endsWith('.svg')?'/..'+path:'/../../public/brand/montserrat/'+path.split('/').at(-1))),contentType:path.endsWith('.svg')?'image/svg+xml':'font/woff2'});
    if(path==='/favicon.ico')return r.fulfill({status:204});
    errors.push(path);
    return r.abort();
  });
  const snap=name=>process.env.LOGISTICS_SCREEN_DIR?p.screenshot({path:process.env.LOGISTICS_SCREEN_DIR+'/'+name+'.png'}):null;
  const checkWidth=async()=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  const tab=name=>p.click('[aria-controls="da-'+name+'"]');
  const save=async()=>{
    await p.click('#da-save');
    await p.waitForFunction(()=>document.querySelector('#da-save-status').textContent.startsWith('Сохранено'));
  };
  await p.goto(origin+'/admin/delivery');
  // Initialize the offline atlas and >900 districts once, sharing CPU with
  // other Chromium workers. Keep the normal interaction timeout afterwards.
  await p.waitForSelector('#dc-map canvas',{timeout:18000});
  assert.equal(errors.length,0,errors.join('\n'));
  assert.ok(await p.locator('#dc-result, .dc-result').count()>900);
  await checkWidth();
  await snap('desktop');
  await p.selectOption('#dc-region','Московская область');
  assert.ok(await p.locator('#dc-list .dc-result').count()>1);
  await p.click('#dc-day [data-day="2"]');
  await p.click('#dc-bulk');
  assert.equal(await p.locator('#dc-chosen button').count(),await p.locator('#dc-list .dc-result').count());
  await p.click('#dc-clear');
  await p.click('#dc-day [data-day="0"]');
  await p.click('[data-ring=mk-mkad]');
  await p.click('#dc-clear');
  await p.locator('#dc-map canvas').click();
  assert.equal(await p.getAttribute('[data-ring=mk-mkad]','aria-pressed'),'true');
  await snap('ring');
  await p.click('#dc-clear');
  await p.fill('#dc-search','Судогодский');
  await p.waitForFunction(()=>document.querySelectorAll('.dc-result').length===1);
  await p.locator('#dc-list .dc-result').filter({hasText:'Судогодский'}).click();
  await p.click('#dc-links .dc-split');
  await p.waitForSelector('#dc-split-map canvas');
  const split=p.locator('#dc-split-map canvas');
  const {width,height}=await split.boundingBox();
  for (const [x,y] of [[.2,.1],[.52,.1],[.52,.88],[.2,.88]])
    await split.click({position:{x:x*width,y:y*height}});
  await snap('split');
  assert.ok(await p.isEnabled('#dc-split-apply'),await p.textContent('#dc-split-info'));
  await p.click('#dc-split-apply');
  await p.selectOption('#dc-route','+');
  await p.fill('#dc-name','Рейс после разделения');
  await p.check('#dc-new input[value="3"]');
  await p.click('#dc-assign');
  await save();
  assert.equal(saved[0].json.config.zones[0].name,'Рейс после разделения');
  assert.equal(saved[0].json.config.zones[0].districts.length,1);
  assert.deepEqual(saved[0].json.config.zones[0].days,[3]);
  assert.equal(saved[0].json.config.splits.length,1);
  assert.notEqual(saved[0].data.revision,saved[0].json.revision);
  await tab('check');
  await p.fill('#da-lookup [name=goods]','5000');
  await p.fill('#da-lookup [name=query]','Рязань');
  await p.click('#da-suggestions button');
  assert.equal(await p.inputValue('#da-lookup [name=query]'),'Рязань, Ленина, 5');
  const query=p.locator('#da-lookup [name=query]');
  await query.focus();
  await query.evaluate(el=>{
    el.value='г. Рязань, ул. Ленина д. 5';
    el.dispatchEvent(new Event('change',{bubbles:true}));
  });
  await p.waitForSelector('#da-suggestions button');
  await query.blur();
  await p.waitForSelector('#da-suggestions',{state:'hidden'});
  await query.focus();
  await p.click('#da-suggestions button');
  assert.equal(await query.inputValue(),'Рязань, Ленина, 5');
  for(const point of ['55.75, 37.61','55.75, 37.29']){
    await p.fill('#da-lookup [name=query]',point);
    await p.click('#da-lookup button[type=submit]');
    await p.click('#da-preview');
    await p.waitForSelector('#da-preview-map canvas');
    await p.click('#da-preview');
  }
  assert.deepEqual(lookups,['mk-mkad','mk-ckad']);
  await tab('summary');
  await p.waitForSelector('#da-warehouses button');
  await p.setViewportSize({width:375,height:812});
  await checkWidth();
  await tab('coverage');
  await p.fill('#dc-search','');
  await p.waitForFunction(()=>document.querySelectorAll('.dc-result').length>900);
  await p.evaluate(()=>scrollTo(0,0));
  await snap('mobile');
  await checkWidth();
  // Select a saved split, edit the route and rejoin it on mobile. Resetting the
  // draft has to restore both the geometry and price with no write.
  const part=saved[0].json.config.splits[0].id;
  const partButton=p.locator('.dc-result[data-id="'+part+'"]');
  await partButton.tap();
  const quick=p.locator('.dc-quick').filter({has:p.locator('input[name=days][value="3"]:checked')}).first();
  await quick.locator('summary').tap();
  await quick.locator('[name=price]').fill('190.50');
  await quick.locator('[name=active]').check();
  await quick.locator('button[type=submit]').tap();
  await p.waitForFunction(()=>document.querySelector('#dc-links').textContent.includes('190,5'));
  await checkWidth();
  await p.getByRole('button',{name:'Объединить с остатком'}).tap();
  await partButton.waitFor({state:'detached'});
  await p.tap('#da-reset');
  await partButton.tap();
  assert.doesNotMatch(await p.locator('#dc-links').innerText(),/190,5/);
  assert.equal(saved.length,1);
  await p.tap('#dc-clear');
  await tab('zones');
  await p.click('#da-new');
  await p.fill('#da-zone .da-editor:not([hidden]) [name=name]','Новый маршрут');
  await p.fill('#da-zone .da-editor:not([hidden]) [name=price]','350');
  await p.fill('#da-zone .da-editor:not([hidden]) [name=min]','1000');
  const current=p.locator('#da-zone .da-editor:not([hidden])');
  const calendar=current.locator('[data-calendar=extra]');
  await calendar.locator('input').fill('2029-05-19');
  await calendar.locator('button').first().tap();
  await tab('summary');
  await tab('zones');
  assert.equal(await current.locator('[name=price]').inputValue(),'350');
  assert.equal(await calendar.locator('.da-chips button').innerText(),'19.05.2029 ×');
  await p.click('#da-zone .da-editor:not([hidden]) [data-map-toggle]');
  const canvas=p.locator('#da-zone canvas');
  await canvas.scrollIntoViewIfNeeded();
  for(const [x,y] of [[40,80],[170,130],[100,190]]) await canvas.tap({position:{x,y}});
  await p.waitForSelector('#da-zone .dm-vertex[data-index="2"]');
  assert.equal(await p.locator('#da-zone .dm-vertex').count(),3);
  const first=p.locator('#da-zone .dm-vertex[data-index="0"]');
  const from=await first.boundingBox();
  await p.mouse.move(from.x+12,from.y+12);
  await p.mouse.down();
  await p.mouse.move(from.x+34,from.y+14,{steps:3});
  await p.mouse.up();
  await p.waitForFunction(left=>document.querySelector('#da-zone .dm-vertex[data-index="0"]').getBoundingClientRect().x>left+18,from.x);
  await snap('mobile-editor');
  await checkWidth();
  await first.click();
  await p.click('#da-zone .da-editor:not([hidden]) [data-action=delete]');
  await p.waitForSelector('#da-zone .dm-vertex[data-index="2"]',{state:'detached'});
  assert.equal(await p.locator('#da-zone .dm-vertex').count(),2);
  await p.click('#da-zone .da-editor:not([hidden]) [data-action=undo]');
  await save();
  assert.equal(saved[1].data.revision,saved[0].json.revision);
  assert.equal(saved[1].json.config.zones[0].polygon.length,3);
  assert.equal(saved[1].json.config.zones[0].price,350);
  assert.equal(saved[1].json.config.zones[0].min,1000);
  assert.deepEqual(saved[1].json.config.zones[0].extra,['2029-05-19']);
  assert.deepEqual(errors,[]);
});
