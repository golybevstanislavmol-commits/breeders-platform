'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {existsSync,readFileSync}=require('node:fs');
const {read}=require('../uiAssets.mts');
const {kennelViews,kennelContent,kennelStyles,layout}=require('../dist/server.cjs');

test('Питомник · общая форма, подтверждение, анкета и отдельные галереи',async t=>{
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined)
  });
  t.after(()=>browser.close());
  const origin='https://example.test',nonce='kennel-local';
  const {kidName,rubles}=require('../../src/breedingViews');
  const {siteViews}=kennelViews({date:require('../../src/html').date,photos:require('../../src/photos'),
    data:require('../../src/kennelData'),helpers:require('../../src/siteViews').helpers,kidName,rubles},origin,()=>nonce);
  const site={id:9,species:'cat',title:'Ирис <тест>',base:'/k/iris',slug:'iris',domain:'example.test',
    published:true,apply_open:true,color:'#1F78B8',url:origin+'/k/iris'};
  const body=siteViews.cabinetShell({site,kennels:[site,{id:10,title:'Другой'}],path:'/app/site/animals',
    body:siteViews.animalForm({a:{id:1,species:'cat',name:'Астра',sex:'m',is_public:true},photos:[{key:'a'}]})});
  const editor=layout({title:site.title,active:'account',pageClass:'ll-page ll-kennel',mainClass:'wrap page',
    head:{content:kennelStyles()+'<script src="/uiRuntime.js" defer></script><script src="/kennel.js" defer></script>'},
    header:{content:''},footer:{content:''},content:{content:kennelContent({origin,body,
      access:{token:'local-token',siteId:9,preview:false}})}});
  const application=siteViews.publicApply({s:site,base:origin,values:{name:'Покупатель',want_sex:'Девочка'},
    consent:{version:'version',proof:'proof'},litters:[]});
  const litter=siteViews.publicLitter({s:site,base:origin,l:{id:7,status:'born',available:2},
    photos:[{key:'adult'}],kids:['iris','mars'].map((name,i)=>({name,id:i+1,status:'available',sex:'f',photos:[name,name+'-next']}))});
  const styles={'/v2Base.css':readFileSync(__dirname+'/../../public/style.css'),'/style.css':require('../styles.cts').css,
    '/kennel.css':readFileSync(__dirname+'/../../public/kennel.css'),'/kennel-cabinet.css':readFileSync(__dirname+'/../kennel.css'),
    '/shadow-shell.css':readFileSync(__dirname+'/../shell.css')};
  const scripts={'/uiRuntime.js':read('runtime'),'/kennel.js':read('kennel'),'/deskPhone.js':read('phone')};
  for(const width of [390,1440])await t.test(width+' px',async t=>{
    const mobile=width===390,errors=[],posted=[];
    const page=await browser.newPage({baseURL:origin,viewport:{width,height:844},isMobile:mobile,hasTouch:mobile});
    t.after(()=>page.close());
    page.setDefaultTimeout(6000);
    page.on('pageerror',err=>errors.push(err.message));
    await page.route('**/*',route=>{
      const request=route.request(),path=new URL(request.url()).pathname;
      if(request.method()==='POST')posted.push(path);
      if(styles[path])return route.fulfill({contentType:'text/css',body:styles[path]});
      if(scripts[path])return route.fulfill({contentType:'text/javascript',body:scripts[path]});
      if(request.resourceType()==='image')return route.fulfill({contentType:'image/svg+xml',
        body:'<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"/>'});
      if(request.resourceType()!=='document')return route.abort();
      return route.fulfill({contentType:'text/html; charset=utf-8',
        body:path.endsWith('/apply')?application:path.endsWith('/l/7')?litter:editor});
    });
    const press=selector=>mobile?page.tap(selector):page.click(selector);
    const visit=async path=>{
      await page.goto(path);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),path);
    };
    await visit('/app/site/animals/1');
    assert.equal(await page.inputValue('#animalForm [name=species]'),'cat');
    assert.equal(await page.inputValue('#animalForm [name=sex]'),'m');
    assert.ok(await page.isChecked('#animalForm [name=is_public]'));
    assert.ok(await page.evaluate(()=>[...document.forms].every(form=>{
      const data=new FormData(form);
      return data.get('token')==='local-token'&&data.get('kennelContext')==='9';
    })));
    const prompts=[];
    page.on('dialog',async d=>{prompts.push(d.message());await d.dismiss()});
    await press('#animalForm [name=delete]');
    await press('.ph-acts [value=delete]');
    assert.deepEqual(prompts,['Удалить животное и все его фото?','Удалить фото?']);
    await visit('/k/iris/l/7');
    await press('.k-kid:first-child [data-lb]:not([hidden])');
    await press('.k-lb-n');
    await page.locator('dialog img[src*="iris-next"]').waitFor();
    await press('.k-lb-n');
    await page.locator('dialog img[src*="iris.webp"]').waitFor();
    await press('.k-lb-x');
    await page.locator('.k-kid:first-child [data-lb]:focus').waitFor();
    await visit('/k/iris/apply');
    assert.equal(await page.inputValue('[name=name]'),'Покупатель');
    assert.equal(await page.inputValue('[name=want_sex]:checked'),'Девочка');
    assert.equal(await page.locator('[name=token], [name=kennelContext]').count(),0);
    assert.equal(await page.isChecked('[name=consent]'),false);
    assert.deepEqual(posted,[]);
    assert.deepEqual(errors,[]);
  });
});
