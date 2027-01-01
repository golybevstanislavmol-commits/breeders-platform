'use strict';

// Optional, fully intercepted UI test: node --test test/catalogSwipe.browser.js
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {catalog}=require('../view.cts');
const {build}=require('../catalog.cts');
const {handle}=require('../storefront.mts');

async function galleryPage(t,deviceScaleFactor=1,role='manager',mobile=true){
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  const page=await browser.newPage({hasTouch:mobile,isMobile:mobile,deviceScaleFactor,
    viewport:mobile?{width:390,height:760}:{width:1440,height:900}});
  page.setDefaultTimeout(4000);
  const cdp=await page.context().newCDPSession(page);
  const image=n=>'https://cdn.kotmatros.ru/wa-data/public/shop/products/1/2/images/'+n+'/'+n+'.970.jpg';
  const rows=[1,2,3,4,5].map(id=>({id,sku:'SKU-'+id,name:'Корм '+id,pack:id+' кг',cents:10000,
    variant_group:id<3?1:null,image:image(id*10),images:id===5?[]:[image(id*10+1),image(id*10+2)]}));
  const snapshot=build({source:'test',readOnly:true,expected:rows.length,rows},'test',Date.now());
  const style=require('../styles.cts').css;
  const origin='https://shadow.invalid',errors=[],opened=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const request=route.request(),url=new URL(request.url());
    if(request.resourceType()==='image')
      return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'});
    if(url.origin!==origin)return route.abort();
    if(['/brand/latin.woff2','/brand/cyrillic.woff2'].includes(url.pathname))
      return route.fulfill({contentType:'font/woff2',body:readFileSync(__dirname+'/../../public/brand/montserrat/'+url.pathname.split('/').pop())});
    if(url.pathname==='/catalog'){
      if(url.searchParams.has('id'))opened.push(url.searchParams.get('id'));
      const profile={role,orderWarehouse:'msk',warehouses:[{id:'msk',name:'Москва'},{id:'spb',name:'Санкт-Петербург'}]};
      const options={snapshot,role,profile,token:'local',query:url.searchParams};
      const mode=request.headers()['x-ll-catalog'];
      const body=mode?handle({...options,mode,send:(_,html)=>html}):catalog({...options,catalogNonce:'local'});
      return route.fulfill({contentType:'text/html; charset=utf-8',body});
    }
    if(['/uiRuntime.js','/catalogClient.js'].includes(url.pathname))
      return route.fulfill({contentType:'text/javascript',body:require('../uiAssets.mts').read(url.pathname==='/uiRuntime.js'?'runtime':'catalog')});
    if(url.pathname==='/style.css')return route.fulfill({contentType:'text/css',body:style});
    return route.fulfill({status:204});
  });
  return {page,cdp,origin,opened,errors};
}

test('Фото листаются в обе стороны в плитке, списке и карточке. Тап открывает выбранную фасовку и фото',async t=>{
  const {page,cdp,origin,opened,errors}=await galleryPage(t);
  await page.goto(origin+'/catalog');
  await page.evaluate(()=>document.fonts.ready);
  const card=page.locator('.dc-card:has([data-item="1"])');
  const photo=card.locator('.dc-pane:not([hidden]) .dc-photo');
  const dots=card.locator('.dc-pane:not([hidden]) [data-image]');
  const img=photo.locator('img');
  // Observe actual image coordinates before touchEnd. A gallery that only
  // changes on release would still pass the active-dot and src checks.
  const swipe=async(dx,dy=0)=>{
    const {x,y,width,height}=await photo.boundingBox();
    const start=dx?await img.evaluate(el=>({x:el.getBoundingClientRect().x,src:el.src})):null;
    const touch=(type,at)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:at===undefined?[]:
      [{x:x+width*(.5+dx*at),y:y+height*(.5+dy*at)}]});
    await touch('touchStart',-.3);
    try{
      for(const at of [0,.3]){
        await touch('touchMove',at);
        if(!start)continue;
        const distance=width*dx*(at+.3);
        if(Math.abs(distance)<16)continue; // Chromium's initial touch slop.
        await img.evaluate(async()=>{
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
        });
        const shift=(await img.boundingBox()).x-start.x;
        assert.ok(Math.abs(shift-distance)<4,'Палец сместился на '+distance+' px, фото на '+shift+' px');
        assert.equal(await img.evaluate(el=>el.src),start.src);
      }
    }finally{await touch('touchEnd')}
    if(!start)return;
    if(await page.evaluate(()=>matchMedia('(prefers-reduced-motion: reduce)').matches)){
      assert.equal(await photo.evaluate(el=>el.getAnimations({subtree:true}).length),0);
    }
    await page.waitForFunction(({el,x})=>Math.abs(el.getBoundingClientRect().x-x)<1,
      {el:await img.elementHandle(),x:start.x});
  };
  const check=async i=>{
    // TouchEnd can complete before Chromium delivers the compatibility click.
    await dots.nth(i).and(page.locator('[aria-pressed="true"]')).waitFor();
    assert.equal(await dots.nth(i).getAttribute('aria-pressed'),'true');
    assert.equal(await img.getAttribute('src'),await dots.nth(i).getAttribute('data-image'));
    assert.equal(await img.getAttribute('srcset'),await dots.nth(i).getAttribute('data-srcset'));
    const original=await dots.nth(i).getAttribute('data-original');
    if(original)assert.equal(await img.getAttribute('data-original'),original);
  };
  await card.locator('[data-pack="1"]').click();
  await photo.scrollIntoViewIfNeeded();
  // A deliberate drag shorter than the swipe threshold snaps back in place,
  // without opening the product or changing its selected image or pack.
  const short=async sign=>swipe(sign*20/(.6*(await photo.boundingBox()).width));
  await short(-1);await check(0);
  assert.equal(page.url(),origin+'/catalog');
  assert.equal(await card.getAttribute('data-product'),'1');
  assert.deepEqual(opened,[]);
  await swipe(-1);await check(1);
  await page.emulateMedia({reducedMotion:'reduce'});
  await short(1);await check(1);
  await swipe(1);await check(0);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await dots.nth(2).tap();await check(2);
  const title=card.locator('.dc-pane:not([hidden]) h2 a');
  const list=page.locator('.dc-view-toggle[data-view="list"]');
  const grid=page.locator('.dc-view-toggle[data-view="grid"]');
  assert.deepEqual(opened,[]);
  await photo.tap();
  await page.locator('.dc-detail').waitFor();
  assert.deepEqual(opened,['1']);
  await check(2);
  assert.equal(new URL(page.url()).searchParams.get('pic'),'3');
  await page.locator('.dc-back').tap();
  await page.locator('.dc-grid').waitFor();
  assert.equal(page.url(),origin+'/catalog');
  await list.tap();
  assert.equal(await list.getAttribute('aria-pressed'),'true');
  assert.equal(await grid.getAttribute('aria-pressed'),'false');
  await list.tap();
  await page.locator('.dc-grid.is-list').waitFor();
  await card.locator('[data-pack="2"]').tap();
  await card.locator('[data-item="2"]:not([hidden])').waitFor();
  await photo.scrollIntoViewIfNeeded();
  await swipe(1);await check(2);
  assert.equal(page.url(),origin+'/catalog');
  assert.deepEqual(opened,['1']);
  await title.tap();
  await page.locator('.dc-detail').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('id'),'2');
  assert.equal(new URL(page.url()).searchParams.get('pic'),'3');
  assert.deepEqual(opened,['1','2']);
  await check(2);
  const gallery=card.locator('.dc-pane:not([hidden]) .dc-gallery');
  const checkControls=async()=>{
    assert.equal(await gallery.locator('img').count(),1);
    await gallery.locator('.dc-photo-next').tap();await check(0);
    await gallery.locator('.dc-photo-prev').tap();await check(2);
    await dots.nth(1).tap();await check(1);
    await gallery.locator('.dc-photo-next').tap();await check(2);
  };
  await checkControls();
  await photo.scrollIntoViewIfNeeded();
  const detailUrl=page.url();
  await short(-1);await check(2);
  assert.equal(page.url(),detailUrl);
  assert.equal(await page.locator('.dc-lightbox[open]').count(),0);
  await swipe(-1);await check(0);
  await swipe(1);await check(2);
  assert.equal(await page.locator('.dc-lightbox[open]').count(),0);
  await photo.tap();
  await page.locator('.dc-lightbox[open]').waitFor();
  assert.equal(await page.locator('.dc-pane:not([hidden]) .dc-gallery').count(),1);
  await checkControls();
  await page.keyboard.press('ArrowRight');await check(0);
  await page.keyboard.press('Escape');
  await page.locator('.dc-lightbox').waitFor({state:'detached'});
  await check(0);
  assert.equal(new URL(page.url()).searchParams.has('pic'),false);
  await photo.tap();
  await page.locator('.dc-lightbox[open]').waitFor();
  await page.getByRole('button',{name:'Закрыть фото'}).tap();
  await page.locator('.dc-lightbox').waitFor({state:'detached'});
  await page.goto(origin+'/catalog');
  await page.locator('.dc-grid.is-list').waitFor();
  await grid.tap();
  assert.equal(await grid.getAttribute('aria-pressed'),'true');
  assert.equal(await list.getAttribute('aria-pressed'),'false');
  await dots.nth(1).tap();
  await check(1);
  await swipe(0,-1);
  await page.waitForFunction(()=>window.scrollY>0);
  await check(1);
  assert.equal(page.url(),origin+'/catalog');
  await photo.scrollIntoViewIfNeeded();
  await photo.tap();
  await page.locator('.dc-detail').waitFor();
  assert.deepEqual(opened,['1','2','1']);
  await check(1);
  // Changing packs in place must update the deep link without losing the
  // previous pack's photo. Keyboard selection follows the active dot.
  await card.locator('[data-pack="2"]').tap();
  await card.locator('[data-item="2"]:not([hidden])').waitFor();
  await check(0);
  assert.equal(new URL(page.url()).searchParams.get('id'),'2');
  assert.equal(new URL(page.url()).searchParams.has('pic'),false);
  await dots.first().focus();
  await page.keyboard.press('ArrowLeft');
  await check(2);
  assert.ok(await dots.nth(2).evaluate(dot=>dot===document.activeElement));
  assert.equal(new URL(page.url()).searchParams.get('pic'),'3');
  await card.locator('[data-pack="1"]').tap();
  await card.locator('[data-item="1"]:not([hidden])').waitFor();
  await check(1);
  assert.equal(new URL(page.url()).searchParams.get('id'),'1');
  assert.equal(new URL(page.url()).searchParams.get('pic'),'2');
  assert.deepEqual(opened,['1','2','1']);
  // A missing resized photo falls back to its original only for this slide.
  await img.evaluate(el=>el.dispatchEvent(new Event('error')));
  assert.equal(await img.getAttribute('src'),await dots.nth(1).getAttribute('data-original'));
  assert.equal(await img.getAttribute('srcset'),null);
  await gallery.locator('.dc-photo-next').tap();await check(2);
  assert.deepEqual(errors,[]);
});

for(const mobile of [true,false]){
  test('Края фото в карточке листают по кругу, центр и лупа увеличивают · '+(mobile?'телефон':'ПК'),async t=>{
    const {page,origin,errors}=await galleryPage(t,mobile?3:1,'owner',mobile);
    const pane=page.locator('.dc-ready .dc-detail .dc-pane:not([hidden])');
    const photo=pane.locator('button.dc-photo');
    const dots=pane.locator('[data-image]');
    const dialog=page.locator('.dc-lightbox');
    const press=async element=>mobile?element.tap():element.click();
    const hit=async(u,v)=>{
      await photo.scrollIntoViewIfNeeded();
      const {x,y,width,height}=await photo.boundingBox();
      if(mobile)await page.touchscreen.tap(x+width*u,y+height*v);
      else await page.mouse.click(x+width*u,y+height*v);
    };
    const checkSlide=async i=>{
      // Either the photo changes, or a mistaken zoom opens the dialog.
      await dots.nth(i).and(page.locator('[aria-pressed="true"]')).or(dialog).first().waitFor();
      assert.equal(await dialog.count(),0,'Тап по краю не должен открывать фото');
      assert.equal(await photo.locator('img').getAttribute('src'),await dots.nth(i).getAttribute('data-image'));
      assert.equal(new URL(page.url()).searchParams.get('pic'),i?String(i+1):null);
    };
    await page.goto(origin+'/catalog?kind=owner&id=1');
    await page.evaluate(()=>document.fonts.ready);
    await photo.waitFor();
    assert.equal(await dots.count(),3);
    await hit(.1,.2);await checkSlide(2);
    await hit(.9,.8);await checkSlide(0);
    const image=await photo.locator('img').elementHandle();
    const sizes=await image.getAttribute('sizes');
    await hit(.5,.5);
    await dialog.waitFor();
    assert.ok(await image.evaluate(img=>!!img.closest('dialog[open]')));
    assert.notEqual(await image.getAttribute('sizes'),sizes);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    assert.ok(await image.evaluate(img=>img.isConnected&&!!img.closest('.dc-pane > .dc-gallery')));
    assert.equal(await image.getAttribute('sizes'),sizes);
    await press(photo.locator('.dc-enlarge'));
    await dialog.waitFor();
    await press(dialog.locator('.dc-enlarge'));
    await dialog.waitFor({state:'detached'});
    if(!mobile){
      // Keyboard activation has no pointer coordinates and still means zoom.
      await photo.press('Enter');
      await dialog.waitFor();
      // The desktop backdrop is outside the dialog's maximum width.
      await page.mouse.click(8,8);
      await dialog.waitFor({state:'detached'});
      assert.ok(await photo.evaluate(button=>button===document.activeElement));
    }
    await checkSlide(0);

    await page.goto(origin+'/catalog?kind=owner&id=5');
    await photo.waitFor();
    assert.equal(await dots.count(),0);
    for(const [u,v] of [[.1,.2],[.9,.8]]){
      await hit(u,v);
      await dialog.waitFor();
      await press(dialog.locator('.dc-enlarge'));
      await dialog.waitFor({state:'detached'});
    }
    assert.deepEqual(errors,[]);
  });
}

test('Переход к товару сообщает заголовок без рамки, клавиатурный фокус на ссылках виден',async t=>{
  const {page,origin}=await galleryPage(t);
  for(const width of [390,1440]){
    await page.setViewportSize({width,height:760});
    await page.goto(origin+'/catalog');
    const name=page.locator('.dc-ready .dc-pane:not([hidden]) h2 a').first();
    await name.press('Enter');
    const title=page.locator('.dc-detail .dc-pane:not([hidden]) h1');
    await title.waitFor();
    const focus=el=>({active:el===document.activeElement,ring:getComputedStyle(el).outlineStyle!=='none'});
    assert.deepEqual(await title.evaluate(focus),{active:true,ring:false});
    await page.goBack();
    await name.waitFor();
    assert.deepEqual(await name.evaluate(focus),{active:true,ring:true});
  }
});

test('Возврат в каталог при увеличенном фото не оставляет диалог и не перехватывает фокус',async t=>{
  const {page,origin,errors}=await galleryPage(t,3,'owner');
  await page.goto(origin+'/catalog');
  const link=page.locator('.dc-ready .dc-grid .dc-pane:not([hidden]) h2 a').first();
  const dialog=page.locator('.dc-lightbox');
  const photo=page.locator('.dc-detail .dc-pane:not([hidden]) button.dc-photo');
  await link.tap();
  await photo.tap();
  await dialog.waitFor();
  await page.goBack();
  await link.waitFor();
  assert.equal(await page.locator('.dc-lightbox').count(),0);
  assert.ok(await link.evaluate(el=>el===document.activeElement));
  await page.goForward();
  await photo.waitFor();
  assert.equal(await page.locator('.dc-lightbox').count(),0);
  await photo.tap();
  await dialog.waitFor();
  await dialog.locator('.dc-enlarge').tap();
  await dialog.waitFor({state:'detached'});
  assert.ok(await photo.evaluate(el=>el===document.activeElement));
  assert.deepEqual(errors,[]);
});

test('Крестик полноэкранного фото не активирует город под ним и сохраняет фото и прокрутку',async t=>{
  const {page,origin,errors}=await galleryPage(t,3,'owner');
  await page.goto(origin+'/catalog?kind=owner&id=1&pic=2');
  await page.evaluate(()=>document.fonts.ready);
  const photo=page.locator('.dc-ready .dc-pane:not([hidden]) button.dc-photo');
  const city=page.locator('.shop-city select');
  const dialog=page.locator('.dc-lightbox[open]');
  const close=dialog.locator('.dc-enlarge');
  await city.evaluate(el=>{
    window.cityEvents=[];
    for(const name of ['focus','mousedown','click','change']){
      el.addEventListener(name,ev=>window.cityEvents.push(ev.type));
    }
  });
  // Tap where the real picker and close control overlap. A tap at
  // the centre of the image cannot detect a click through to the city.
  const before=page.url();
  const location=await city.boundingBox();
  await photo.tap();
  const box=await close.boundingBox();
  const x=box.x+box.width/2,y=(Math.max(location.y,box.y)+box.y+box.height)/2;
  assert.ok(x>location.x && x<location.x+location.width && y<location.y+location.height && y<box.y+box.height);
  await page.touchscreen.tap(x,y);
  await dialog.waitFor({state:'detached'});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.deepEqual(await page.evaluate(()=>window.cityEvents),[]);
  assert.equal(await photo.evaluate(el=>el===document.activeElement),true);
  await page.evaluate(()=>scrollTo(0,125));
  const offset=await page.evaluate(()=>scrollY);
  assert.ok(offset>0);
  await photo.tap();
  await close.tap();
  await dialog.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>scrollY),offset);
  assert.equal(await photo.evaluate(el=>el===document.activeElement),true);
  assert.equal(await city.inputValue(),'msk');
  assert.equal(page.url(),before);
  assert.equal(await page.locator('.dc-pane:not([hidden]) [data-image]').nth(1).getAttribute('aria-pressed'),'true');
  assert.deepEqual(errors,[]);
});

test('Соседнее фото в полноэкранном просмотре целиком помещается в кадр во время свайпа при DPR 3',async t=>{
  const {page,cdp,origin,errors}=await galleryPage(t,3);
  // A 970w WebP selected for a 390 CSS px slot has a density-corrected
  // naturalWidth. An SVG or a single colour would hide a cropped bitmap.
  const sharp=require('sharp');
  const colors=[[255,0,0],[0,255,0],[0,0,255],[255,255,0]];
  const images=new Map();
  await page.route('**/catalog-photo/**',async route=>{
    const width=Number(new URL(route.request().url()).pathname.match(/\/(\d+)\.webp$/)[1]);
    if(!images.has(width))images.set(width,sharp(Buffer.from(colors.flat()),{raw:{width:2,height:2,channels:3}})
      .resize(width,Math.round(width*.75),{fit:'fill',kernel:'nearest'}).webp({lossless:true}).toBuffer());
    await route.fulfill({contentType:'image/webp',body:await images.get(width)});
  });
  await page.goto(origin+'/catalog?kind=breeder&id=1');
  await page.locator('.dc-detail .dc-pane:not([hidden]) .dc-photo').tap();
  const frame=page.locator('.dc-lightbox[open] .dc-frame');
  const image=frame.locator('img');
  await image.evaluate(el=>el.decode());
  const {x,y,width,height}=await frame.boundingBox();
  const touch=(type,fraction)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:fraction===undefined?[]:
    [{x:x+width*fraction,y:y+height*.5}]});
  await touch('touchStart',.72);
  try{
    await touch('touchMove',.56);
    await touch('touchMove',.3);
    const layer=frame.locator('canvas');
    await page.waitForFunction(el=>el.width>1,await layer.elementHandle());
    const sample=await layer.evaluate(canvas=>{
      const ctx=canvas.getContext('2d');
      const pixels=[[.25,.25],[.75,.25],[.25,.75],[.75,.75]].map(([u,v])=>
        [...ctx.getImageData(u*canvas.width,v*canvas.height,1,1).data].slice(0,3));
      const img=canvas.parentElement.querySelector('img');
      return {pixels,src:img.currentSrc,natural:img.naturalWidth,ratio:canvas.width/canvas.height,
        photoRatio:img.naturalWidth/img.naturalHeight,fit:getComputedStyle(canvas).objectFit};
    });
    assert.match(sample.src,/\/970\.webp$/);
    assert.ok(sample.natural<970);
    assert.equal(sample.fit,'contain');
    assert.ok(Math.abs(sample.ratio-sample.photoRatio)<.01);
    assert.deepEqual(sample.pixels,colors);
  }finally{await touch('touchEnd')}
  await frame.locator('canvas').waitFor({state:'detached'});
  assert.equal(new URL(page.url()).searchParams.get('pic'),'2');
  assert.deepEqual(errors,[]);
});
