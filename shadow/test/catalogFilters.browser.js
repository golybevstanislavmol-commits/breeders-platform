'use strict';

// Local, fully intercepted browser regression. Run using
// node --test test/catalogFilters.browser.js
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {catalog}=require('../view');
const {build}=require('../catalog');
const {handle}=require('../storefront');
const {configure,featureKey}=require('../catalogSearch');
const {stores}=require('../../src/cities');

test('Фильтры поверх каталога. Отмена, пересчёт по характеристикам, возврат, сортировка и простой GET без JS',async t=>{
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  const rows=Array.from({length:12},(_,i)=>({
    id:i+1,sku:'SKU-'+i,name:'Корм для кошек',brand:'Марка '+(i+1),cents:19900,pack:i%2?'400 г':'10 кг',
    pet:'cat',category:i%2?'wet':'dry',features:[['Размер породы',i%3?'Мелкие породы':'Крупные породы'],['Вкус','курица']]
  }));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  const key=featureKey('Размер породы');
  configure(snapshot,[{key,enabled:true,highlight:true}]);
  const origin='https://shadow.invalid',errors=[];
  const style=['style','shop','cabinets','shell','theme','actingView','history','layout','catalog','shopCity']
    .map(n=>readFileSync(__dirname+'/../'+n+'.css','utf8')).join('\n');
  for(const [role,width,script] of [['owner',320,true],['breeder',390,true],['manager',1366,true],['owner',390,false]]){
    const page=await browser.newPage({viewport:{width,height:760},hasTouch:width<600,isMobile:width<600,javaScriptEnabled:script});
    page.setDefaultTimeout(4000);
    page.on('pageerror',e=>errors.push(e.message));
    const profile={role,orderWarehouse:stores[0],warehouses:[{id:stores[0],name:'Москва'}]};
    await page.route('**/*',route=>{
      const request=route.request(),url=new URL(request.url());
      if(url.origin!==origin)return route.abort();
      if(['/brand/latin.woff2','/brand/cyrillic.woff2'].includes(url.pathname))
        return route.fulfill({contentType:'font/woff2',body:readFileSync(__dirname+'/../../public/brand/montserrat/'+url.pathname.split('/').pop())});
      if(url.pathname==='/catalog'){
        const options={snapshot,role,profile,token:'local',query:url.searchParams};
        const mode=request.headers()['x-ll-catalog'];
        const body=mode?handle({...options,mode,send:(_,html)=>html}):catalog({...options,catalogNonce:'local'});
        if(mode==='filters')assert.doesNotMatch(body,/dc-card|data-product|dc-photo/);
        return route.fulfill({contentType:'text/html; charset=utf-8',body});
      }
      if(url.pathname==='/catalogClient.js')
        return route.fulfill({contentType:'text/javascript',body:readFileSync(__dirname+'/../catalogClient.js')});
      if(url.pathname==='/style.css')return route.fulfill({contentType:'text/css',body:style});
      return route.fulfill({status:204});
    });
    await page.goto(origin+'/catalog');
    const button=page.locator('.dc-filter-toggle'),dialog=page.locator('#catalog-filters');
    const apply=dialog.locator('.dc-apply'),option=dialog.locator('[data-highlight] label').filter({hasText:'Крупные'});
    const cards=page.locator('.dc-grid .dc-card');
    if(!script){
      assert.ok(await dialog.isVisible());
      assert.equal(await button.isVisible(),false);
      await option.click();
      await apply.click();
      await page.waitForURL(url=>url.searchParams.has(key));
      assert.equal(await cards.count(),4);
      await page.close();
      continue;
    }
    assert.equal(await dialog.isVisible(),false);
    await button.click();
    await dialog.locator('.dc-close').waitFor();
    assert.ok(await dialog.evaluate(el=>el.matches(':modal')));
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.equal(await dialog.evaluate(el=>getComputedStyle(document.documentElement).overflow),'hidden');
    await option.click();
    await apply.getByText('Показать 4 товара').waitFor();
    assert.equal(await cards.count(),12);
    assert.equal(page.url(),origin+'/catalog');
    await page.keyboard.press('Escape');
    await button.click();
    assert.equal(await option.locator('input').isChecked(),false);
    await dialog.locator('.dc-find-facet').fill('бренд');
    await dialog.locator('[data-key="brand"]>summary').click();
    await dialog.locator('input[placeholder="Поиск по брендам"]').fill('марка 11');
    assert.equal(await dialog.locator('.dc-check:visible').count(),1);
    await dialog.locator('.dc-check:visible').click();
    await apply.getByText('Показать 1 товар',{exact:true}).waitFor();
    assert.equal(await dialog.locator('.dc-check:visible').count(),1);
    await dialog.locator('.dc-close').click();
    await button.click();
    await option.click();
    await apply.getByText('Показать 4 товара').waitFor();
    await apply.click();
    await page.waitForURL(url=>url.searchParams.has(key));
    assert.equal(await cards.count(),4);
    assert.ok((await page.locator('.dc-chips').textContent()).includes('Размер породы · Крупные породы'));
    await page.locator('select[name=sort]').selectOption('cheap');
    await page.waitForURL(url=>url.searchParams.get('sort')==='cheap');
    assert.ok(new URL(page.url()).searchParams.has(key));
    await button.click();
    await dialog.locator('.dc-reset').click();
    await apply.getByText('Показать 12 товаров').waitFor();
    await page.mouse.click(5,5);
    await dialog.waitFor({state:'hidden'});
    assert.equal(await cards.count(),4);
    await button.click();
    assert.equal(await option.locator('input').isChecked(),true);
    await dialog.locator('.dc-reset').click();
    await apply.getByText('Показать 12 товаров').waitFor();
    await apply.click();
    await page.waitForURL(url=>!url.searchParams.has(key));
    assert.equal(await cards.count(),12);
    assert.equal(new URL(page.url()).searchParams.get('sort'),'cheap');
    await page.close();
  }
  assert.deepEqual(errors,[]);
});
