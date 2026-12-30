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

const origin='https://shadow.invalid',style=require('../styles').css;
const ready=total=>'.dc-apply[data-total="'+total+'"]:not([aria-busy])';
async function fixture(t){
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  const errors=[];
  t.after(()=>assert.deepEqual(errors,[]));
  return async(snapshot,role,width,script=true)=>{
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
    return page;
  };
}

test('Фильтры поверх каталога. Отмена, пересчёт по характеристикам, возврат, сортировка и простой GET без JS',async t=>{
  const open=await fixture(t);
  const rows=Array.from({length:12},(_,i)=>({
    id:i+1,sku:'SKU-'+i,name:'Корм для кошек',brand:'Марка '+(i+1),cents:19900,pack:i%2?'400 г':'10 кг',
    pet:'cat',category:i%2?'wet':'dry',features:[['Размер породы',i%3?'Мелкие породы':'Крупные породы'],['Вкус','курица']]
  }));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  const key=featureKey('Размер породы');
  configure(snapshot,[{key,enabled:true,highlight:true}]);
  for(const [role,width,script] of [['owner',320,true],['breeder',390,true],['manager',1366,true],['owner',390,false]]){
    const page=await open(snapshot,role,width,script);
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
    await dialog.locator(ready(4)).waitFor();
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
    await dialog.locator(ready(1)).waitFor();
    assert.equal(await dialog.locator('.dc-check:visible').count(),1);
    await dialog.locator('.dc-close').click();
    await button.click();
    await option.click();
    await dialog.locator(ready(4)).waitFor();
    await apply.click();
    await page.waitForURL(url=>url.searchParams.has(key));
    assert.equal(await cards.count(),4);
    assert.ok((await page.locator('.dc-chips').textContent()).includes('Размер породы · Крупные породы'));
    await page.locator('select[name=sort]').selectOption('cheap');
    await page.waitForURL(url=>url.searchParams.get('sort')==='cheap');
    assert.ok(new URL(page.url()).searchParams.has(key));
    await button.click();
    await dialog.locator('.dc-reset').click();
    await dialog.locator(ready(12)).waitFor();
    await page.mouse.click(5,5);
    await dialog.waitFor({state:'hidden'});
    assert.equal(await cards.count(),4);
    await button.click();
    assert.equal(await option.locator('input').isChecked(),true);
    await dialog.locator('.dc-reset').click();
    await dialog.locator(ready(12)).waitFor();
    await apply.click();
    await page.waitForURL(url=>!url.searchParams.has(key));
    assert.equal(await cards.count(),12);
    assert.equal(new URL(page.url()).searchParams.get('sort'),'cheap');
    await page.close();
  }
});

test('Смена категории обновляет фильтры, плитка и список используют одну выдачу без перехода по фото',async t=>{
  const open=await fixture(t);
  const rows=[
    {path:['Наполнители','Комкующиеся'],features:[['Материал','Бентонит']]},
    {path:['Наполнители','Древесные'],features:[['Материал','Дерево']]},
    {path:['Ветаптека'],features:[['Назначение','От клещей'],['Животное','Для собак']]},
    {path:['Ветаптека'],features:[['Назначение','От блох'],['Животное','Для кошек']]},
    {path:['Корма'],features:[['Тип корма','Сухой']]}
  ].map((xmlCatalog,i)=>({
    id:i+1,sku:'TEST-'+i,brand:'Лига',name:'Товар '+i,cents:10000+i*1000,xmlCatalog,linked:true
  }));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  for(const role of ['breeder','owner'])for(const width of [390,1440]){
    const page=await open(snapshot,role,width);
    const dialog=page.locator('#catalog-filters');
    async function pick(kind,text,total){
      const choice=dialog.locator('[data-kind='+kind+'] .dc-check').filter({hasText:text});
      if(width<600)await choice.tap();
      else await choice.click();
      await dialog.locator(ready(total)).waitFor();
    }
    await page.locator('.dc-filter-toggle').click();
    await pick('dept','Наполнители',2);
    await pick('section','Древесные',1);
    assert.equal(await dialog.locator('.dc-extra').count(),0);
    assert.equal(await dialog.getByText('Дерево',{exact:true}).count(),1);
    await dialog.locator('[data-kind=dept]>summary').click();
    await pick('dept','Ветаптека',2);
    assert.equal(await dialog.getByText('Материал',{exact:true}).count(),0);
    const target=dialog.locator('.dc-facet').filter({hasText:'Назначение'});
    if(!await target.locator('.dc-options').isVisible())await target.locator('summary').first().click();
    await pick('param','От клещей',1);
    await dialog.locator('.dc-apply').click();
    await page.locator('.dc-grid .dc-card:only-child[data-product="3"]').waitFor();
    const url=page.url();
    const photo=page.locator('.dc-card .dc-photo');
    await photo.click();
    await page.locator('.dc-card h2').click();
    assert.equal(page.url(),url);
    assert.equal(await page.locator('.dc-detail,.dc-card a').count(),0);
    await page.locator('[data-view=list]').click();
    await page.locator('.dc-grid.is-list').waitFor();
    assert.equal(await page.locator('.dc-grid').count(),1);
    await page.reload();
    await page.locator('.dc-grid.is-list .dc-card:only-child[data-product="3"]').waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.locator('[data-view=grid]').click();
    await page.locator('.dc-grid:not(.is-list)').waitFor();
    await page.close();
  }
});

test('Длинные параметры XML доступны через страницы и поиск без отправки всего списка в браузер',async t=>{
  const open=await fixture(t);
  const rows=Array.from({length:90},(_,i)=>({
    id:i+1,sku:'TEST-'+i,name:'Товар '+i,cents:10000,linked:true,
    xmlCatalog:{path:['Товары'],features:[['Состав','Вариант №'+i+' · '+'слово, '.repeat(50)]]}
  }));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  const page=await open(snapshot,'owner',390);
  await page.locator('.dc-filter-toggle').click();
  const dialog=page.locator('#catalog-filters'),group=dialog.locator('[data-part]');
  if(!await group.locator('.dc-options').isVisible())await group.locator('summary').first().click();
  assert.equal(await group.locator('.dc-check').count(),8);
  await group.getByText('Дальше').click();
  await group.getByText(/Вариант №8 ·/).waitFor();
  await group.locator('[type=search]').fill('№84');
  await group.getByText(/Вариант №84 ·/).waitFor();
  await group.locator('.dc-check').click();
  await dialog.locator(ready(1)).waitFor();
  await dialog.locator('.dc-apply').click();
  await page.locator('.dc-card:only-child[data-product="85"]').waitFor();
  assert.equal(page.url().includes('find_'),false);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.close();
});
