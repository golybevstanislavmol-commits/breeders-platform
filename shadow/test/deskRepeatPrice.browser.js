'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {existsSync,readFileSync}=require('node:fs');
const {chromium}=require('playwright');
const {base,assets}=require('../v2Checkout.cts');
const {fixture,manager}=require('./changeFixture');
const {page:deskPage}=require('../desk.cts');
const {linesOf}=require('../deskRepeat.cts');

test('Повтор берёт действующую скидку, подтверждает смену цены и сохраняет ручную цену при повторной отправке',async t=>{
  const origin='https://shadow.invalid';
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  for(const [width,role] of [[390,'manager'],[1440,'lead']])await t.test(width+' · '+role,async()=>{
    const page=await browser.newPage({viewport:{width,height:850},isMobile:width<600,hasTouch:width<600,serviceWorkers:'block'});
    page.setDefaultTimeout(7000);
    const {record,session,options,desk,snapshot}=await fixture();
    session.role=role;
    session.identity.role=role;
    const buyer=await desk.buyers.client();
    // Original manual price was 310 ₽. Repeat must use the 365 ₽ catalogue
    // price and the current 20% breeder promotion, never the owner rate.
    const repeat={id:record.id,details:{},label:'№ 1',lines:linesOf(snapshot,record.items)};
    const item={id:1,sku:'ABC',pack:'400 г'};
    const discounts=[['owner',25],['breeder',10],['breeder',20]].map(([kind,percent])=>({
      roles:[kind],channels:['desk'],items:[item],percent,name:'Скидка',
      start:Date.now()-60000,end:Date.now()+60000
    }));
    const body=String(deskPage({...options,working:true},session,buyer,repeat,discounts));
    const posts=[],errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname;
      if(url.origin!==origin)return route.abort();
      const asset=assets.get(path);
      if(asset)return route.fulfill({contentType:asset.type+'; charset=utf-8',body:asset.body});
      if(path==='/shadow-shell.css')return route.fulfill({contentType:'text/css',body:readFileSync(__dirname+'/../shell.css')});
      if(path===base+'/new'&&req.method()==='GET')return route.fulfill({contentType:'text/html; charset=utf-8',body});
      if(path===base+'/addresses'||path===base+'/addresses/suggest')return route.fulfill({json:{items:[],choices:[]}});
      if(path===base+'/product-series')return route.fulfill({json:{items:[{...item,stockOnly:true,stock:9,limit:9,units:1}]}});
      if(path===base+'/new'&&req.method()==='POST'){
        posts.push(req.postData());
        if(posts.length===1)return route.fulfill({status:409,json:{
          error:'Цена изменилась.',productChange:{id:1,price:365,discountRates:{owner:25,breeder:10}}
        }});
        if(posts.length===2)return route.abort('failed');
        return route.fulfill({json:{url:'/saved'}});
      }
      if(path==='/saved')return route.fulfill({body:'OK'});
      return route.fulfill({status:204});
    });
    const by=s=>page.locator(s);
    const amount=async()=> (await by('#df-cost').innerText()).replace(/\s/g,'');
    const sent=i=>JSON.parse(new URLSearchParams(posts[i]).get('lines'))[0];
    await page.goto(origin+base+'/new?repeat='+record.id);
    if(role==='lead')await by('[name=order_manager]').selectOption(manager.value);
    await by('[name=orderWarehouse]').selectOption('Варшавка');
    await by('#df-add-address').click();
    await by('[name=street]').fill('Пример, 42');
    assert.equal(await amount(),'584₽');
    assert.match(await by('.df-discount').innerText(),/20%/);
    await by('.df-submit').click();
    await by('.df-check-price button').waitFor();
    assert.equal(sent(0).discountPercent,20);
    assert.equal(sent(0).customPrice,undefined);
    assert.equal(sent(0).seriesChoice,null);
    assert.equal(await amount(),'657₽');
    assert.ok(await by('.df-submit').isDisabled());
    assert.match(await by('.df-check-price').innerText(),/292.*328,50/);
    await by('.df-check-price button').click();
    await by('#df-cart .dd-pencil').click();
    await by('#df-cart .df-pricing input').fill('333,04');
    await by('#df-cart .dd-finish').click();
    assert.equal(await amount(),'666,08₽');
    assert.ok(await by('#df-cart .df-discount').isHidden());
    await by('.df-submit').click();
    await by('#df-verify').waitFor();
    assert.equal(posts.length,2);
    assert.equal(sent(1).price,365);
    assert.equal(sent(1).customPrice,'333,04');
    assert.equal(sent(1).discountPercent,undefined);
    assert.equal(await by('.df-main').evaluate(node=>node.inert),true);
    await by('.df-submit').click();
    await page.waitForURL(origin+'/saved');
    assert.equal(posts.length,3);
    assert.equal(posts[2],posts[1]);
    assert.deepEqual(errors,[]);
    await page.close();
  });
});
