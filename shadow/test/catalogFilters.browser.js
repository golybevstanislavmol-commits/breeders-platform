'use strict';

// Local, fully intercepted browser regression. Run using
// node --test test/catalogFilters.browser.js
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {catalog}=require('../view.cts');
const {build,orderable}=require('../catalog.cts');
const {handle}=require('../storefront.mts');
const {configure,featureKey,settings}=require('../catalogSearch.cts');
const {stores}=require('../../src/cities');

const origin='https://shadow.invalid',style=require('../styles.cts').css;
const photoUrl=id=>'https://cdn.kotmatros.ru/wa-data/public/shop/products/1/2/images/'+id+'/'+id+'.970.jpg';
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
      if(url.pathname.startsWith('/brand-logos/')){
        const image=require('../catalogBrandLogos.cts').asset(url.pathname);
        return image?route.fulfill({contentType:image.type,body:image.body}):route.fulfill({status:404});
      }
      if(url.pathname.startsWith('/catalog-photo/'))
        return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'});
      if(['/brand/latin.woff2','/brand/cyrillic.woff2'].includes(url.pathname))
        return route.fulfill({contentType:'font/woff2',body:readFileSync(__dirname+'/../../public/brand/montserrat/'+url.pathname.split('/').pop())});
      if(url.pathname==='/catalog'){
        const options={snapshot,role,profile,token:'local',query:url.searchParams};
        const mode=request.headers()['x-ll-catalog'];
        const body=mode?handle({...options,mode,send:(_,html)=>html}):catalog({...options,catalogNonce:'local'});
        if(mode==='filters')assert.doesNotMatch(body,/dc-card|data-product|dc-photo/);
        return route.fulfill({contentType:'text/html; charset=utf-8',body});
      }
      if(['/uiRuntime.js','/catalogClient.js'].includes(url.pathname))
        return route.fulfill({contentType:'text/javascript',body:require('../uiAssets.mts').read(url.pathname==='/uiRuntime.js'?'runtime':'catalog')});
      if(url.pathname==='/style.css')return route.fulfill({contentType:'text/css',body:style});
      return route.fulfill({status:204});
    });
    await page.goto(origin+'/catalog');
    return page;
  };
}

test('Догрузка продолжает выбранную выдачу без шапки и повторной панели. Фильтр по ручной цене остаётся рабочим',async t=>{
  const open=await fixture(t);
  const product=(id,vendor)=>({id,sku:'TEST-'+id,name:'Товар '+id,brand:vendor,cents:12345,pack:'30 г',
    linked:true,onec_ref:'ref',onec_pack:'pack',onec_units:1,
    xmlCatalog:{path:['Корма'],vendor,features:[['Тара',vendor==='Бета'?'Банка':'Пакет']]}});
  const rows=Array.from({length:72},(_,i)=>product(i+1,'Альфа'));
  const excluded=[{...product(73,'Бета'),cents:0,active:false,unpriced:true}];
  const s=orderable(build({rows,excluded,source:'test',readOnly:true,expected:72},'test',1));
  for(const [role,width] of [['owner',390],['breeder',1440],['manager',1440]]){
    const page=await open(s,role,width);
    const cards=page.locator('.dc-grid .dc-card');
    assert.equal(await cards.count(),36);
    for(const [number,total] of [[2,72],[3,73]]){
      const response=page.waitForResponse(r=>r.request().headers()['x-ll-catalog']==='more');
      await page.locator('.dc-more').scrollIntoViewIfNeeded();
      const body=await (await response).text();
      assert.match(body,/data-dc-fragment="more"/);
      assert.doesNotMatch(body,/dc-filter-body|dc-toolbar|dc-search|dc-sheet|<header/);
      if(role!=='manager')assert.match(body,/data-cart-count="0"/);
      await page.locator('.dc-grid[data-page="'+number+'"]').waitFor();
      assert.equal(await cards.count(),total);
    }
    assert.equal(await page.locator('.dc-more').count(),0);
    assert.equal(await page.locator('.dc-filter-toggle').count(),1);
    assert.equal(new Set(await cards.evaluateAll(els=>els.map(e=>e.dataset.product))).size,73);
    await page.locator('.dc-filter-toggle').click();
    await page.locator('[data-brand] label.dc-check').filter({hasText:'Бета'}).click();
    await page.locator(ready(1)).click();
    await page.locator('.dc-grid[data-page="1"] [data-product="73"]').waitFor();
    assert.equal(await cards.count(),1);
    assert.match(await page.locator('.dc-chips a').textContent(),/Бета/);
    await cards.locator('h2 a').click();
    await page.locator('.dc-detail h1').waitFor();
    assert.match(await page.locator('.dc-detail').textContent(),/Банка/);
    await page.close();
  }
});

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
    assert.equal((await apply.innerText()).trim(),'Показать 12 товаров');
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert.equal(await dialog.evaluate(el=>getComputedStyle(document.documentElement).overflow),'hidden');
    await option.click();
    await dialog.locator(ready(4)).waitFor();
    assert.equal((await apply.innerText()).trim(),'Показать 4 товара');
    assert.equal(await cards.count(),12);
    assert.equal(page.url(),origin+'/catalog');
    await page.keyboard.press('Escape');
    await button.click();
    assert.equal(await option.locator('input').isChecked(),false);
    assert.equal((await apply.innerText()).trim(),'Показать 12 товаров');
    await dialog.locator('.dc-find-facet').fill('несуществующий параметр');
    assert.equal(await dialog.locator('.dc-find-empty').isVisible(),true);
    await dialog.locator('.dc-find-facet').fill('бренд');
    assert.equal(await dialog.locator('.dc-find-empty').isVisible(),false);
    await dialog.locator('[data-key="brand"]>summary').click();
    await dialog.locator('input[placeholder="Поиск по брендам"]').fill('марка 11');
    await dialog.locator(ready(12)).waitFor();
    assert.equal(await dialog.locator('.dc-check:visible').count(),1);
    await dialog.locator('.dc-check:visible').click();
    await dialog.locator(ready(1)).waitFor();
    assert.equal((await apply.innerText()).trim(),'Показать 1 товар');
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
    assert.equal((await apply.innerText()).trim(),'Показать 12 товаров');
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

test('Страница товара открывается по фото и названию. Оба способа возврата сохраняют раздел, параметры и вид выдачи',async t=>{
  const open=await fixture(t);
  const rows=[
    {path:['Наполнители','Комкующиеся'],features:[['Материал','Бентонит']]},
    {path:['Наполнители','Древесные'],features:[['Материал','Дерево']]},
    {path:['Ветаптека'],features:[['Назначение','От клещей'],['Животное','Для собак']]},
    {path:['Ветаптека'],features:[['Назначение','От блох'],['Животное','Для кошек']]},
    {path:['Корма'],features:[['Тип корма','Сухой']]}
  ].map((xmlCatalog,i)=>({
    id:i+1,sku:'TEST-'+i,brand:'Лига',name:'Товар '+i,cents:10000+i*1000,image:photoUrl(i+1),xmlCatalog,linked:true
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
    const results=page.url();
    const filters=[...new URL(results).searchParams].filter(([key])=>key.startsWith('fx_'));
    assert.equal(filters.length,2);
    const card=page.locator('.dc-grid .dc-card:only-child[data-product="3"]');
    const activate=el=>width<600?el.tap():el.click();
    async function verifyResults(mode){
      await card.waitFor();
      assert.equal(page.url(),results);
      assert.equal(await page.locator('.dc-grid').count(),1);
      assert.equal(await page.locator('[data-view="'+mode+'"]').getAttribute('aria-pressed'),'true');
      assert.equal(await page.locator('.dc-grid.is-list').count(),mode==='list'?1:0);
      const chips=await page.locator('.dc-chips').textContent();
      assert.match(chips,/Ветаптека/);
      assert.match(chips,/От клещей/);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    async function openItem(link){
      const href=new URL(await link.getAttribute('href'),results);
      assert.equal(href.pathname,'/catalog');
      assert.equal(href.searchParams.get('kind'),role);
      assert.equal(href.searchParams.get('id'),'3');
      for(const [key,value] of filters)assert.equal(href.searchParams.get(key),value);
      await activate(link);
      const heading=page.locator('.dc-detail[data-product="3"] h1');
      await heading.waitFor();
      assert.match(await heading.textContent(),/Товар 2/);
      assert.match(await page.locator('.dc-detail .dc-description').textContent(),/От клещей/);
      assert.equal(page.url(),href.href);
      assert.equal(await page.locator('.dc-grid').count(),0);
      assert.equal(await page.locator('dialog[open]').count(),0);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await verifyResults('grid');
    await openItem(card.locator('a.dc-photo[data-dc-link]'));
    await page.reload();
    await page.locator('.dc-detail[data-product="3"] h1').waitFor();
    await activate(page.locator('.dc-back'));
    await verifyResults('grid');
    await activate(page.locator('[data-view=list]'));
    await verifyResults('list');
    const name=card.locator('h2 a[data-dc-link]');
    await name.scrollIntoViewIfNeeded();
    assert.ok(await name.evaluate(a=>{
      const box=a.parentElement.getBoundingClientRect();
      return a.contains(document.elementFromPoint(box.left+box.width/2,box.top+box.height/2));
    }));
    await openItem(name);
    await page.goBack();
    await verifyResults('list');
    await page.reload();
    await verifyResults('list');
    await activate(page.locator('[data-view=grid]'));
    await verifyResults('grid');
    await page.close();
  }
});

test('Возврат с товара не прокручивает описание до загрузки каталога',async t=>{
  const open=await fixture(t);
  const rows=Array.from({length:36},(_,i)=>({
    id:i+1,sku:'LONG-'+i,name:'Товар '+i,cents:10000,image:photoUrl(i+1),linked:true,
    description:'Длинное описание товара. '.repeat(100)
  }));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  for(const width of [390,1440])for(const link of [false,true])await t.test(
    width+' · '+(link?'ссылка':'кнопка браузера'),async t=>{
      const page=await open(snapshot,width<600?'owner':'breeder',width);
      t.after(()=>page.close());
      const card=page.locator('.dc-grid .dc-card').nth(23);
      const name=card.locator('h2 a');
      await name.evaluate(el=>el.scrollIntoView({block:'center'}));
      const top=await card.evaluate(el=>el.getBoundingClientRect().top);
      assert.ok(await page.evaluate(()=>scrollY>innerHeight));
      const press=el=>width<600?el.tap():el.click();
      await press(name);
      await page.locator('.dc-detail h1').waitFor();
      assert.ok(await page.evaluate(()=>scrollY===0&&document.documentElement.scrollHeight>innerHeight+150));

      // Hold the list while Chromium tries to restore the previous entry's
      // scroll position. The eventual position alone cannot detect the flash.
      const gate=Promise.withResolvers();
      await page.route('**/catalog*',async route=>{
        if(route.request().headers()['x-ll-catalog']==='list')await gate.promise;
        await route.fallback();
      });
      const frames=await page.locator('.dc-detail').evaluateHandle(el=>{
        const offsets=new Set();
        function sample(){
          if(!el.isConnected)return;
          offsets.add(scrollY);
          requestAnimationFrame(sample);
        }
        sample();
        return offsets;
      });
      try{
        const pending=page.waitForRequest(req=>req.headers()['x-ll-catalog']==='list');
        await Promise.all([pending,link?press(page.locator('.dc-back')):page.goBack()]);
        await page.evaluate(async()=>{
          for(let i=0;i<5;i++)await new Promise(requestAnimationFrame);
        });
      }finally{gate.resolve()}
      await name.waitFor();
      assert.deepEqual(await frames.evaluate(offsets=>[...offsets]),[0]);
      assert.ok(Math.abs(await card.evaluate(el=>el.getBoundingClientRect().top)-top)<2);
      assert.ok(await name.evaluate(el=>el===document.activeElement));
    });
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

test('Стрелки с ширины 1024 пикселей листают галерею по кругу без перехода со страницы каталога',async t=>{
  const open=await fixture(t);
  const rows=[
    {id:1,name:'Галерея',image:photoUrl(1),images:[photoUrl(2),photoUrl(3)],cents:10000},
    {id:2,name:'Один снимок',image:photoUrl(4),cents:15000},
    {id:3,name:'Фото отсутствует',cents:17500}
  ];
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  for(const role of ['breeder','owner']){
    const page=await open(snapshot,role,1440);
    const path=page.url(),opened=[];
    page.on('request',request=>{
      const url=new URL(request.url());
      if(url.pathname==='/catalog'&&url.searchParams.has('id'))opened.push(url.href);
    });
    const gallery=page.locator('.dc-card[data-product="1"] .dc-gallery');
    const previous=gallery.locator('button.dc-photo-prev[data-slide="-1"]');
    const next=gallery.locator('button.dc-photo-next[data-slide="1"]');
    const dots=gallery.locator('[data-image]');
    const photo=gallery.locator('.dc-photo img');
    assert.equal(await dots.count(),3);
    assert.equal(await page.locator('.dc-card:not([data-product="1"]) [data-slide]').count(),0);
    async function check(i){
      await dots.nth(i).and(page.locator('[aria-pressed="true"]')).waitFor();
      assert.ok(await page.locator('.dc-grid .dc-photo').evaluateAll(photos=>photos.length>0&&photos.every(el=>{
        const style=getComputedStyle(el),img=el.querySelector('img');
        return style.backgroundColor==='rgb(255, 255, 255)'&&style.backgroundImage==='none'&&
          (!img||getComputedStyle(img).mixBlendMode==='normal');
      })));
      assert.equal(await gallery.locator('[data-image][aria-pressed="true"]').count(),1);
      assert.equal(await photo.getAttribute('src'),await dots.nth(i).getAttribute('data-image'));
      assert.equal(await photo.getAttribute('srcset'),await dots.nth(i).getAttribute('data-srcset'));
      assert.equal(page.url(),path);
      assert.deepEqual(opened,[]);
    }
    await check(0);
    for(const width of [390,1023,1024,1440]){
      await page.setViewportSize({width,height:760});
      await gallery.hover();
      assert.equal(await previous.isVisible(),width>=1024);
      assert.equal(await next.isVisible(),width>=1024);
      if(width<1024){await check(0);continue;}
      for(const mode of ['grid','list']){
        await page.locator('[data-view="'+mode+'"]').click();
        await gallery.hover();
        await previous.click();await check(2);
        await next.click();await check(0);
        await next.click();await check(1);
        await previous.click();await check(0);
      }
    }
    await page.close();
  }
});

test('Карточка с большим фото, стрелками по краям и точками под снимком на телефоне и ПК',async t=>{
  const open=await fixture(t);
  const rows=[{id:1,sku:'TEST',name:'Сухая молочная смесь для щенков',linked:true,cents:150000,
    image:photoUrl(1),images:[2,3,4,5,6,7,8,9,10].map(photoUrl),xmlCatalog:{path:['Корма'],vendor:'Fint',features:[]}}];
  const snapshot=build({source:'test',readOnly:true,expected:1,rows},'test',Date.now());
  for(const role of ['breeder','owner']){
    const page=await open(snapshot,role,390);
    await page.goto(origin+'/catalog?q=TEST&id=1');
    const photo=page.locator('.dc-detail .dc-photo img');
    await photo.evaluate(img=>img.decode());
    const gallery=page.locator('.dc-detail .dc-gallery');
    const dots=gallery.locator('[data-image]');
    assert.equal(await gallery.locator('img').count(),1);
    assert.equal(await dots.count(),10);
    for(const [width,height] of [[320,568],[390,760],[549,1000],[640,360],[768,1024],[1440,900]]){
      await page.setViewportSize({width,height});
      const box=await photo.boundingBox();
      assert.equal(await photo.evaluate(img=>getComputedStyle(img).objectFit),'contain');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const left=await gallery.locator('.dc-photo-prev').boundingBox();
      const right=await gallery.locator('.dc-photo-next').boundingBox();
      assert.ok(left.x>=0&&left.x<box.x+box.width*.1&&right.x+right.width<=width&&right.x>box.x+box.width*.75);
      for(const arrow of [left,right])assert.ok(Math.abs(arrow.y+arrow.height/2-box.y-box.height/2)<1);
      const strip=await gallery.locator('.dc-dots').boundingBox();
      assert.ok(strip.y>=box.y+box.height&&strip.height<=36);
      if(width>700)continue;
      if(height>width)assert.ok(Math.min(box.width,box.height)>=width*.85,JSON.stringify(box));
      else assert.ok(box.height<height);
      for(const button of ['.dc-enlarge','.dc-favorite button']){
        const icon=await page.locator('.dc-detail '+button).boundingBox();
        assert.ok(icon.y+icon.height<=box.y&&icon.x>=0&&icon.x+icon.width<=width);
      }
    }
    await gallery.locator('.dc-photo-prev').click();
    assert.equal(await dots.last().getAttribute('aria-pressed'),'true');
    await dots.first().click();
    assert.equal(await dots.first().getAttribute('aria-pressed'),'true');
    await page.setViewportSize({width:390,height:760});
    await page.locator('.dc-enlarge').tap();
    await page.getByRole('button',{name:'Закрыть фото'}).tap();
    await page.locator('.dc-lightbox').waitFor({state:'detached'});
    await page.close();
  }
});

test('Каждая хлебная крошка и единственная ссылка бренда открывают нужные товары из XML',async t=>{
  const open=await fixture(t);
  const rows=[
    ['Корма','Сухие','Для кошек'],
    ['Корма','Сухие','Для собак'],
    ['Корма','Влажные','Для кошек'],
    ['Лакомства','Сухие','Для кошек']
  ].map((path,i)=>({
    id:i+1,sku:'TEST-'+i,name:'Товар '+(i+1),brand:'Старая марка',image:photoUrl(i+1),cents:12300,linked:true,
    xmlCatalog:{path,vendor:i===0||i===3?'KLATZ!':'Неизвестная марка',features:[]}
  }));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  const vendor=settings(snapshot).find(group=>group.kind==='vendor');
  for(const role of ['breeder','owner'])for(const width of [390,1440]){
    const hidden=width===390;
    configure(snapshot,[{key:vendor.key,enabled:!hidden}]);
    const page=await open(snapshot,role,width);
    const activate=el=>width<600?el.tap():el.click();
    const heading=page.locator('.dc-detail[data-product="1"] h1');
    await activate(page.locator('.dc-grid [data-product="1"] h2 a'));
    await heading.waitFor();
    const detailUrl=page.url();
    const crumbs=page.locator('.dc-crumbs a[data-category]');
    assert.deepEqual((await crumbs.allTextContents()).map(s=>s.trim()),rows[0].xmlCatalog.path);
    const brand=page.locator('a.dc-brand');
    assert.equal(await brand.count(),1);
    assert.match(await brand.textContent(),/Все товары KLATZ!/);
    assert.equal(await brand.locator('img').count(),1);
    await brand.locator('img').evaluate(img=>img.decode());
    const brandUrl=await brand.getAttribute('href');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    async function follow(link,ids,labels){
      await activate(link);
      await page.locator('.dc-grid').waitFor();
      const url=new URL(page.url());
      assert.equal(url.pathname,'/catalog');
      assert.equal(url.searchParams.get('kind'),role);
      assert.equal(url.searchParams.has('id'),false);
      assert.deepEqual(await page.locator('.dc-grid .dc-card').evaluateAll(cards=>cards.map(el=>+el.dataset.product)),ids);
      const chips=await page.locator('.dc-chips a').allTextContents();
      assert.deepEqual(chips.map(label=>label.replace(/ ×$/,'').trim()),labels);
      assert.equal(await page.locator('#catalog-filters [data-kind=vendor] :checked').count(),
        !hidden&&labels.includes('KLATZ!')?1:0);
      await page.goBack();
      await heading.waitFor();
      assert.equal(page.url(),detailUrl);
      assert.equal(await brand.getAttribute('href'),brandUrl);
    }
    await follow(crumbs.nth(0),[1,2,3],['Корма']);
    await follow(crumbs.nth(1),[1,2],['Корма','Сухие']);
    await follow(crumbs.nth(2),[1],['Корма','Сухие','Для кошек']);
    await follow(brand.locator('img'),[1,4],['KLATZ!']);
    await activate(page.locator('.dc-back'));
    await activate(page.locator('.dc-grid [data-product="2"] h2 a'));
    await page.locator('.dc-detail[data-product="2"] h1').waitFor();
    assert.match(await brand.textContent(),/Все товары Неизвестная марка/);
    assert.equal(await brand.locator('img').count(),0);
    await activate(brand);
    await page.locator('.dc-grid').waitFor();
    assert.deepEqual(await page.locator('.dc-grid .dc-card').evaluateAll(cards=>cards.map(el=>+el.dataset.product)),[2,3]);
    await page.close();
  }
});

test('XML · иконки категорий, списки животных и брендов, исправление раскладки и опечаток без автовыбора',async t=>{
  const open=await fixture(t);
  // Use actual paths, vendor names and repeated param values from the bundled
  // feed. Prices are synthetic and are not read from the XML.
  const rows=['230339','230353','34100028','BS-422251','АВ1521','202336','514080',
    'P10220','UC-005252','75250','121002','578908'].map((sku,i)=>({
    id:i+1,sku,brand:'Старое название',name:'Товар №'+(i+1),cents:12000+i,linked:true
  }));
  const source=require('../catalogXml.cts').create().enrich({source:'test',readOnly:true,expected:rows.length,rows});
  const brands=[...new Set(source.rows.map(row=>row.xmlCatalog.vendor))];
  const [byVendor,byParam]=['vendor','param'].map(kind=>{
    // An explicit XML param named «Бренд» takes priority over vendor.
    const data=structuredClone(source);
    if(kind==='param')for(const row of data.rows){
      const entry=row.xmlCatalog;
      entry.features.push(['Бренд',entry.vendor]);
      entry.vendor='Второй производитель';
    }
    return build(data,'test',Date.now());
  });
  for(const [role,width,snapshot] of [['owner',390,byVendor],['owner',1440,byParam],
    ['breeder',390,byParam],['breeder',1440,byVendor]]){
    const key=name=>settings(snapshot).find(field=>field.label===name).key;
    const page=await open(snapshot,role,width);
    const activate=el=>width===390?el.tap():el.click();
    const dialog=page.locator('#catalog-filters');
    const toggle=page.locator('.dc-filter-toggle');
    const byName=name=>dialog.locator('.dc-facet[data-key="'+key(name)+'"]');
    const brand=byName('Бренд'),animal=byName('Животное');
    const search=brand.locator('input[placeholder="Поиск по брендам"]');
    const labels=group=>group.locator('label.dc-check:visible');
    const names=group=>labels(group).locator('span').allTextContents();
    async function expand(group){
      if(!await group.locator('.dc-options').isVisible())await activate(group.locator('summary').first());
      await group.locator('.dc-options').waitFor();
    }
    async function list(group,expected){
      await expand(group);
      assert.equal(await group.evaluate(g=>g.hasAttribute('data-list')),true);
      assert.equal(await group.locator('.dc-more-values,.dc-value-pages').count(),0);
      assert.deepEqual((await names(group)).sort(),expected.slice().sort());
      const checks=labels(group).locator('[type=checkbox]');
      assert.equal(await checks.count(),expected.length);
      assert.ok(await checks.evaluateAll(nodes=>nodes.every(node=>getComputedStyle(node).opacity==='1')));
      const boxes=await labels(group).evaluateAll(all=>all.map(el=>el.getBoundingClientRect().toJSON()));
      for(let i=1;i<boxes.length;i++){
        assert.ok(boxes[i].top>=boxes[i-1].bottom);
        assert.ok(Math.abs(boxes[i].left-boxes[0].left)<1);
      }
    }
    async function icons(level,expected){
      const group=dialog.locator('[data-level="'+level+'"]');
      await expand(group);
      assert.deepEqual((await names(group)).sort(),expected.slice().sort());
      assert.equal(await labels(group).locator('svg:visible').count(),expected.length);
    }
    async function find(q,total){
      await search.fill(q);
      await dialog.locator(ready(total)).waitFor();
      assert.deepEqual(await names(brand),['KLATZ!']);
      assert.equal(await search.inputValue(),q);
      assert.equal(await brand.locator(':checked').count(),0);
      assert.equal(page.url(),origin+'/catalog');
      assert.equal(await page.locator('.dc-grid .dc-card').count(),rows.length);
    }
    await activate(toggle);
    await icons(0,['Корма','Наполнители','Ветаптека','Туалеты и принадлежности']);
    await list(animal,['Для кошек','Для собак']);
    assert.equal(await animal.locator('[type=search]').count(),0);
    await list(brand,brands);
    await find('лдфея',rows.length);
    await activate(labels(brand));
    await dialog.locator(ready(2)).waitFor();
    await search.fill('zzzzzzz');
    await dialog.locator(ready(2)).waitFor();
    await brand.getByText('Бренд не найден').waitFor();
    await search.press('Enter');
    assert.equal(page.url(),origin+'/catalog');
    await search.fill('');
    await dialog.locator(ready(2)).waitFor();
    assert.equal(await brand.locator(':checked').count(),1);
    await activate(dialog.locator('.dc-close'));
    await dialog.waitFor({state:'hidden'});
    assert.equal(page.url(),origin+'/catalog');
    await activate(toggle);
    assert.equal(await brand.locator(':checked').count(),0);
    assert.equal(await search.inputValue(),'');
    await activate(labels(byName('Категория')).filter({hasText:'Корма'}));
    await dialog.locator(ready(8)).waitFor();
    await icons(1,['Сухие','Влажные']);
    await expand(brand);
    await find('klazt',8);
    await activate(labels(brand));
    await dialog.locator(ready(2)).waitFor();
    await expand(animal);
    await activate(labels(animal).filter({hasText:'Для собак'}));
    await dialog.locator(ready(1)).waitFor();
    assert.equal(await brand.locator(':checked').count(),1);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await activate(dialog.locator('.dc-apply'));
    await page.locator('.dc-grid .dc-card:only-child[data-product="2"]').waitFor();
    const query=new URL(page.url()).searchParams;
    for(const name of ['Категория','Животное','Бренд'])assert.equal(query.getAll(key(name)).length,1);
    assert.equal([...query.keys()].some(k=>k.startsWith('find_')||k.startsWith('part_')),false);
    assert.equal(query.has('q'),false);
    assert.match(await page.locator('.dc-grid .dc-sku').textContent(),/230353/);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.close();
  }
});

test('Бренд из умного поиска соответствует одной галочке XML, её снятие очищает условие',async t=>{
  const open=await fixture(t);
  const rows=['Fint','Другой бренд'].map((brand,i)=>({
    id:i+1,name:'Корм для кошек',category:'wet',brand,sku:'F-'+i,pet:'cat',pack:'100 г',cents:13500,linked:true,
    onec_ref:'ref',onec_pack:'pack',onec_units:1,xmlCatalog:{path:['Корма'],vendor:brand,features:[]}
  }));
  const snapshot=build({rows,source:'test',readOnly:true,expected:rows.length},'test',1);
  for(const width of [390,1440]){
    const page=await open(snapshot,width===390?'owner':'breeder',width);
    await page.goto(origin+'/catalog?q='+encodeURIComponent('аште'));
    assert.equal(await page.locator('.dc-card').count(),1);
    assert.equal(await page.locator('.dc-chips a').count(),1);
    await page.locator('.dc-filter-toggle').click();
    const check=page.locator('[data-brand] label.dc-check').filter({hasText:'Fint'}).locator('input');
    assert.equal(await check.isChecked(),true);
    assert.equal(await page.locator('#dc-filters input[name=brand]').count(),0);
    await check.uncheck();
    await page.locator(ready(2)).click();
    await page.locator('.dc-card').nth(1).waitFor();
    assert.equal(await page.locator('.dc-chips a').count(),0);
    assert.equal(await page.locator('.dc-search [name=q]').inputValue(),'');
    await page.close();
  }
});

test('Выдача без характеристик XML объясняет пустой фильтр и позволяет вернуться ко всем товарам',async t=>{
  const open=await fixture(t);
  const rows=[{id:1,sku:'231374',brand:'KLATZ!',name:'Корм для кошек',cents:197600,
    xmlCatalog:{path:['Корма'],vendor:'KLATZ!',features:[['Тип корма','Сухой']]}}];
  const excluded=['00-00000299','00-00000593'].map((sku,i)=>({
    id:i+2,sku,brand:'Без бренда',name:'Товар '+i,unpriced:true,linked:true,xmlCatalog:null,
    onec_ref:'ref'+i,onec_pack:'pack'+i,onec_units:1
  }));
  const snapshot=orderable(build({rows,excluded,source:'test',readOnly:true,expected:1},'test',1));
  for(const [role,width] of [['owner',390],['breeder',1440]]){
    const page=await open(snapshot,role,width);
    const activate=el=>width<600?el.tap():el.click();
    const toggle=page.locator('.dc-ready .dc-filter-toggle'),dialog=page.locator('#catalog-filters');
    const cards=page.locator('.dc-grid .dc-card'),empty=dialog.locator('.dc-filter-empty');
    for(const [key,value,total] of [['brand','Без бренда',2],['q',excluded[0].sku,1]]){
      await page.goto(origin+'/catalog?'+new URLSearchParams({[key]:value}));
      const original=page.url();
      assert.equal(await cards.count(),total);
      async function previewReset(){
        await activate(toggle);
        await empty.waitFor();
        if(key==='brand')assert.match(await empty.innerText(),/Без бренда/);
        assert.ok(await dialog.locator(ready(total)).isVisible());
        assert.equal(await dialog.locator('.dc-facet').count(),0);
        await activate(dialog.locator('.dc-reset'));
        await dialog.locator(ready(3)).waitFor();
        assert.equal(await empty.count(),0);
        assert.ok(await dialog.locator('[data-kind=dept]').isVisible());
        assert.ok(await dialog.locator('[data-brand]').isVisible());
        assert.equal(await cards.count(),total);
        assert.equal(page.url(),original);
      }
      await previewReset();
      await activate(dialog.locator('.dc-close'));
      await dialog.waitFor({state:'hidden'});
      await previewReset();
      await activate(dialog.locator(ready(3)));
      await cards.nth(2).waitFor();
      assert.equal(await cards.count(),3);
      assert.equal(await page.locator('.dc-chips a').count(),0);
      assert.equal(await page.locator('.dc-search [name=q]').inputValue(),'');
      const params=new URL(page.url()).searchParams;
      for(const field of ['brand','q','qs'])assert.equal(params.has(field),false);
    }
    await page.close();
  }
});

test('Пересчёт фильтров. Ошибка допускает повтор, закрытие отменяет запрос и восстанавливает черновик',async t=>{
  const open=await fixture(t);
  const rows=['Fint','KLATZ!'].map((brand,i)=>({
    id:i+1,sku:'F-'+i,name:'Корм',pack:'100 г',brand,cents:13500,linked:true,
    xmlCatalog:{path:['Корма'],vendor:brand,features:[]}
  }));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',1);
  for(const [role,width] of [['owner',390],['breeder',1440]]){
    const page=await open(snapshot,role,width);
    const toggle=page.locator('.dc-filter-toggle'),dialog=page.locator('#catalog-filters');
    const search=dialog.locator('[data-brand] input[type=search]');
    const note=dialog.locator('.dc-filter-bottom small');
    const isPreview=req=>req.headers()['x-ll-catalog']==='filters';
    const openBrand=async()=>{
      await toggle.click();
      if(!await search.isVisible())await dialog.locator('[data-brand]>summary').click();
    };
    let calls=0;
    const pending=Promise.withResolvers();
    await page.route('**/catalog?**',async route=>{
      if(!isPreview(route.request()))return route.fallback();
      calls++;
      if(calls===1)return route.fulfill({status:503,body:'offline'});
      if(calls===3)await pending.promise;
      return route.fallback();
    });
    await openBrand();
    await search.fill('fin');
    await note.waitFor();
    assert.match(await note.textContent(),/временно недоступен/);
    assert.equal(await search.inputValue(),'fin');
    await search.fill('fint');
    await dialog.locator(ready(2)).waitFor();
    assert.equal(await note.isVisible(),false);
    assert.ok(await search.evaluate(el=>el===document.activeElement&&el.selectionStart===4));
    assert.equal(await dialog.locator('[data-brand] .dc-check:visible').count(),1);
    const request=page.waitForRequest(isPreview);
    await search.fill('klatz');
    await request;
    const cancelled=page.waitForEvent('requestfailed',isPreview);
    await dialog.locator('.dc-close').click();
    try { await cancelled; } finally { pending.resolve(); }
    await openBrand();
    assert.equal(await search.inputValue(),'');
    assert.equal(await dialog.locator('[data-brand] .dc-check:visible').count(),2);
    assert.equal(await dialog.locator(ready(2)).count(),1);
    assert.equal(page.url(),origin+'/catalog');
    await page.close();
  }
});

test('Изменение веса и цены. Фокус остаётся на ползунке, ошибочную цену нельзя применить, сброс очищает диапазоны',async t=>{
  const open=await fixture(t);
  const rows=['400 г','1 кг','10 кг'].map((pack,i)=>({
    id:i+1,sku:'W-'+i,name:'Корм для кошек',brand:'KLATZ!',pack,pet:'cat',category:'dry',cents:10000*(i+1),linked:true
  }));
  const snapshot=build({source:'test',expected:rows.length,readOnly:true,rows},'test',1);
  for(const [role,width] of [['breeder',390],['owner',1440]]){
    const page=await open(snapshot,role,width);
    const dialog=page.locator('#catalog-filters');
    await page.locator('.dc-filter-toggle').click();
    const lower=dialog.locator('[aria-label="Вес от"]');
    if(!await lower.isVisible())await dialog.locator('[data-key=pack]>summary').click();
    await lower.press('ArrowRight');
    await dialog.locator(ready(2)).waitFor();
    assert.equal(await lower.getAttribute('aria-valuetext'),'1 кг');
    assert.ok(await lower.evaluate(el=>el===document.activeElement));
    const min=dialog.locator('[name=pmin]'),max=dialog.locator('[name=pmax]');
    if(!await min.isVisible())await dialog.locator('.dc-extra>summary').click();
    await min.fill('250');
    await max.fill('100');
    await dialog.locator('.dc-apply:disabled').waitFor();
    assert.match(await dialog.locator('.dc-filter-bottom small').textContent(),/Цена «От»/);
    await max.fill('350');
    await dialog.locator(ready(1)).waitFor();
    await dialog.locator('.dc-reset').click();
    await dialog.locator(ready(3)).waitFor();
    for(const key of ['pmin','pmax','wmin','wmax'])assert.equal(await dialog.locator('[name='+key+']').inputValue(),'');
    assert.equal(await lower.getAttribute('aria-valuetext'),'400 г');
    assert.equal(page.url(),origin+'/catalog');
    await page.close();
  }
});

test('В выдаче предзагружается только следующее фото видимого товара, в карточке оба соседних по кругу',async t=>{
  const open=await fixture(t);
  const rows=Array.from({length:24},(_,i)=>({
    id:i+1,sku:'PHOTO-'+i,name:'Товар '+i,linked:true,cents:12345,
    image:photoUrl(10*i+1),images:[2,3,4].map(n=>photoUrl(10*i+n))
  }));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  for(const [role,width] of [['owner',390],['breeder',1440]]){
    const page=await open(snapshot,role,width);
    // Match the photo key, regardless of which responsive WebP size Chromium picks.
    const requested=new Set();
    const photo=req=>req.url().match(/\/catalog-photo\/([a-f0-9]+)\/\d+\.webp$/)?.[1];
    const record=req=>{const key=photo(req);if(key)requested.add(key)};
    page.on('request',record);
    for(const req of await page.requests())record(req);
    const expectPhoto=key=>requested.has(key)?undefined:page.waitForRequest(req=>photo(req)===key);
    const cards=page.locator('.dc-grid .dc-card');
    const keys=card=>card.locator('[data-image]').evaluateAll(dots=>dots.map(dot=>dot.dataset.image.split('/')[2]));
    const first=await keys(cards.first()),last=await keys(cards.last());
    assert.equal(first.length,4);
    await expectPhoto(first[1]);
    assert.ok(!requested.has(first[2])&&!requested.has(first[3]));
    assert.ok(!requested.has(last[1]),'Следующее фото за пределами экрана не запрашиваем');

    await page.locator('[data-view=list]').click();
    await page.locator('.dc-grid.is-list').waitFor();
    await cards.last().scrollIntoViewIfNeeded();
    await expectPhoto(last[1]);
    assert.ok(!requested.has(last[2])&&!requested.has(last[3]));

    // Open a different, offscreen product so its second photo is not already cached.
    const middle=cards.nth(11),detail=await keys(middle);
    assert.ok(!requested.has(detail[1])&&!requested.has(detail[3]));
    await page.goto(new URL(await middle.locator('h2 a').getAttribute('href'),origin).href);
    await page.locator('.dc-detail h1').waitFor();
    await Promise.all([expectPhoto(detail[1]),expectPhoto(detail[3])]);
    assert.ok(!requested.has(detail[2]),'Всю галерею заранее не скачиваем');
    await page.close();
  }
});

test('Точки под фото и отдельная строка цены за килограмм только у сухого корма',async t=>{
  const open=await fixture(t);
  const rows=[
    {sku:'231374',brand:'KLATZ!',name:'Сухой полнорационный корм для взрослых кошек с лососем',
      pack:'10 кг',feedType:'Сухой',cents:208000},
    {sku:'34100009',brand:'BOWL WOW',name:'Сухой корм для кошек с чувствительным пищеварением, с индейкой и тыквой',
      pack:'400 г',feedType:'Сухой',cents:41798},
    {sku:'231282',brand:'KLATZ!',name:'Влажный корм для взрослых собак всех пород с говядиной и сердцем, в консервах',
      pack:'850 г',feedType:'Влажный',cents:14700}
  ].map(({feedType,...product},i)=>({...product,id:i+1,linked:true,
    xmlCatalog:{path:['Корма'],vendor:product.brand,features:[['Тип корма',feedType]]},
    image:photoUrl(10*i+1),images:[2,3,4,5,6].map(n=>photoUrl(10*i+n))
  }));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  const {id,sku,pack}=rows[0];
  const sale={id:'test',name:'Скидка',percent:5,start:100,end:200,
    items:[{id,sku,pack}],roles:['owner','breeder'],channels:['shop','desk']};
  const prices={'231374':['1976₽','197,6₽/кг','2080₽'],'34100009':['417,98₽','1044,95₽/кг',null],'231282':['147₽',null,null]};
  for(const role of ['owner','breeder','manager','lead','admin'])for(const width of [390,1440]){
    const yellow=role==='owner'||role==='lead';
    const offer={...sale,flag:yellow?'yellow':'red'};
    const page=await open(require('../discountPrice.mts').project(snapshot,[offer],role),role,width);
    if(!yellow)await page.goto(origin+'/catalog?flag=yellow');
    async function check(row,mode){
      const label=[role,width,mode,row.sku].join(' · ');
      const pane=page.locator('.dc-pane[data-item="'+row.id+'"]');
      await pane.waitFor();
      const layout=await pane.evaluate(async el=>{
        await document.fonts.ready;
        const box=selector=>el.querySelector(selector).getBoundingClientRect();
        const cost=el.querySelector('.dc-cost'),unit=cost.querySelector('.dc-per-kg'),before=cost.querySelector('del');
        const compact=e=>e.innerText.replace(/\s+/gu,'');
        const flag=el.querySelector('.dc-saving');
        const heart=el.querySelector('.dc-favorite button')?.getBoundingClientRect();
        const rect=flag?.getBoundingClientRect();
        return {
          flag:flag&&[compact(flag),getComputedStyle(flag).backgroundColor],
          clear:!flag||(!cost.contains(flag)&&rect.height>0&&rect.bottom<=box('.dc-photo').top&&
            (!heart||rect.right<=heart.left||rect.bottom<=heart.top||rect.top>=heart.bottom)),
          prices:[compact(cost.querySelector('strong')),unit&&compact(unit),before&&compact(before)],
          perKg:(compact(cost).match(/₽\/кг/g)||[]).length,
          below:!unit||[...cost.querySelectorAll('strong,del,.dc-saving')].every(price=>
            unit.getBoundingClientRect().top>=price.getBoundingClientRect().bottom),
          dots:box('.dc-dots').height>0&&box('.dc-photo img').height>0&&box('.dc-dots').top>=box('.dc-photo img').bottom,
          overflow:document.documentElement.scrollWidth>innerWidth
        };
      });
      assert.deepEqual(layout.prices,prices[row.sku],label);
      assert.deepEqual(layout.flag,row.id===1&&mode!=='карточка'?
        ['−5%',yellow?'rgb(255, 207, 51)':'rgb(206, 36, 62)']:null,label);
      assert.ok(layout.clear,'Флажок отдельно от цены, фотографии и избранного · '+label);
      assert.equal(layout.perKg,prices[row.sku][1]?1:0,label);
      assert.ok(layout.below,'Цена за кг ниже цены упаковки · '+label);
      assert.ok(layout.dots,'Точки не накладываются на фото · '+label);
      assert.ok(!layout.overflow,'Нет горизонтальной прокрутки · '+label);
    }
    for(const row of rows)await check(row,'плитка');
    await page.locator('[data-view=list]').click();
    await page.locator('.dc-grid.is-list').waitFor();
    for(const row of rows)await check(row,'список');
    for(const row of rows){
      await page.goto(origin+'/catalog?id='+row.id);
      await page.locator('.dc-detail h1').waitFor();
      await check(row,'карточка');
    }
    await page.close();
  }
});
