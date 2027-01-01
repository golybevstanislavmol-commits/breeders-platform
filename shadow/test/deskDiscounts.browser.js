'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {existsSync,readFileSync}=require('node:fs');
const {chromium}=require('playwright');
const {page:deskPage}=require('../desk.cts');
const {base,assets}=require('../v2Checkout.cts');

test('Заказ менеджера на ПК и телефоне. Смена роли обновляет цену, ручная цена важнее скидки',async t=>{
  const warehouse='Варшавка',origin='https://shadow.invalid';
  const breeder={subject:'u27',name:'Заводчик',city:'Москва',phone:'+79000000027',kind:'breeder'};
  const owner={subject:'u28',name:'Владелец',city:'Москва',phone:'+79000000028',kind:'owner'};
  const p={id:1,sku:'34200059',name:'Корм',pack:'17 кг',price:101.05,discountRates:{owner:10,breeder:20},
    store_stock:{[warehouse]:9},partial:true};
  const options={working:true,settings:{courier_price:0},warehouses:[{name:'Москва',id:warehouse}],
    managers:[{name:'Менеджер',id:7,revision:1,value:'7:1'}],pickup:[{point:warehouse,city:'Москва',address:'Первая, 1'},{point:'СПБ',city:'СПб',address:'Вторая, 2'}]};
  const session={role:'manager',token:'local',identity:{role:'manager',id:'shadow.manager'}};
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND']
  });
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1440,height:850},serviceWorkers:'block'});
  page.setDefaultTimeout(9000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  let submitted,initialBuyer=null;
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    if(url.origin!==origin)return route.abort();
    const asset=assets.get(path);
    if(asset)return route.fulfill({contentType:asset.type+'; charset=utf-8',body:asset.body});
    if(path==='/shadow-shell.css')return route.fulfill({contentType:'text/css',body:readFileSync(__dirname+'/../shell.css')});
    if(path===base)return route.fulfill({contentType:'text/html; charset=utf-8',body:String(deskPage(options,session,initialBuyer))});
    if(path===base+'/addresses')return route.fulfill({json:{items:[]}});
    if(path===base+'/products')return route.fulfill({json:{items:[p],total:1}});
    if(path===base+'/product-series')return route.fulfill({json:{items:[{...p,stockOnly:true,stock:9,limit:9,units:1}]}});
    if(path===base+'/clients')return route.fulfill({json:{items:[owner]}});
    if(path===base+'/new'){
      submitted=new URLSearchParams(req.postData());
      return route.fulfill({json:{url:'/saved'}});
    }
    if(path==='/saved')return route.fulfill({body:'OK'});
    return route.fulfill({status:204});
  });
  const by=s=>page.locator(s);
  const amount=async s=>(await by(s).innerText()).replace(/\s/g,'');
  const badge='#df-products .df-discount';
  const open=async()=>{
    await page.goto(origin+base);
    await by('[name=order_manager]').selectOption('7:1');
    await by('[name=orderWarehouse]').selectOption(warehouse);
    await by('#df-picker-open').click();
    await by(badge).waitFor();
  };
  for(const [role,width] of [['manager',1440],['lead',390],['admin',1440]]){
    session.role=session.identity.role=role;
    p.discountRates={owner:20,breeder:20};
    await page.setViewportSize({width,height:850});
    await open();
    assert.equal(await amount('.dd-product-price b'),'80,84₽');
    assert.equal(await amount(badge+' s'),'101,05₽');
    assert.match(await by(badge).innerText(),/Скидка 20%/);
    await by('#df-products .df-add').click();
    await by('#df-picker-done').click();
    assert.equal(await amount('#df-cost'),'80,84₽');
    assert.equal(await amount('#df-cart .df-discount s'),'101,05₽');
  }
  session.role=session.identity.role='manager';
  p.price=0.10;
  p.discountRates={owner:21,breeder:20};
  await open();
  assert.equal(await amount('.dd-product-price b'),'0,08₽');
  assert.equal(await amount(badge+' s'),'0,10₽');
  assert.match(await amount(badge),/Заводчик−20%.*Владелец−21%/);
  p.price=101.05;
  p.discountRates={owner:0,breeder:20};
  await open();
  assert.equal(await amount('.dd-product-price b'),'101,05₽');
  assert.equal(await by(badge+' s').count(),0);
  assert.match(await amount(badge),/Заводчик−20%\(80,84₽\).*Владелецбезскидки/);
  p.discountRates={owner:10,breeder:20};
  await open();
  assert.match(await amount(badge),/Заводчик−20%\(80,84₽\).*Владелец−10%\(90,95₽\)/);
  assert.equal(await by(badge+' s').count(),0);
  await by('#df-products .df-add').click();
  await by('#df-picker-done').click();
  assert.equal(await amount('#df-cost'),'101,05₽');
  await by('#df-create').click();
  assert.equal(await by('[name=kind]').inputValue(),'');
  await by('[name=kind]').selectOption('breeder');
  assert.equal(await amount('#df-cost'),'80,84₽');
  await by('[name=kind]').selectOption('owner');
  assert.equal(await amount('#df-cost'),'90,95₽');
  assert.ok(await by('#df-kennels').isHidden());
  assert.match(await by('#df-cart .df-discount').innerText(),/Скидка 10%/);
  initialBuyer=breeder;
  await open();
  assert.match(await by(badge).innerText(),/20%/);
  assert.equal(await amount('.dd-product-price b'),'80,84₽');
  await by('#df-products .df-add').click();
  await by('#df-picker-done').click();
  assert.equal(await amount('#df-cost'),'80,84₽');
  await page.setViewportSize({width:390,height:820});
  await by('#df-change').click();
  await by('#df-client').fill('Владелец');
  await by('#df-clients .df-match').click();
  assert.equal(await amount('#df-cost'),'90,95₽');
  assert.match(await by('#df-cart .df-discount').innerText(),/10%/);
  await by('[name=orderWarehouse]').selectOption(warehouse);
  await by('[name=order_manager]').selectOption('7:1');
  await by('#df-picker-open').click();
  await by(badge).waitFor();
  assert.match(await by(badge).innerText(),/10%/);
  await by('#df-products .dd-pencil').click();
  await by('#df-products .dd-input').fill('99,01');
  await by('#df-products .dd-input').press('Enter');
  await by(badge).waitFor({state:'hidden'});
  await by('#df-picker-done').click();
  assert.equal(await amount('#df-cost'),'99,01₽');
  assert.equal(await by('#df-cart .df-pricing input').inputValue(),'99,01');
  assert.ok(await by('#df-cart .df-discount').isHidden());
  await by('#df-cart .dd-pencil').click();
  await by('#df-cart .df-pricing .df-link').click();
  assert.equal(await amount('#df-cost'),'90,95₽');
  await by('#df-cart .df-discount').waitFor();
  await by('[name=method][value=pickup] + span').click();
  await by('.desk-places summary').click();
  await by('[name=point][value="0"]').check();
  await by('.df-submit').click();
  await page.waitForURL(origin+'/saved');
  assert.deepEqual(errors,[]);
  const [line]=JSON.parse(submitted.get('lines'));
  assert.equal(line.price,101.05);
  assert.equal(line.discountPercent,10);
  assert.equal(line.customPrice,undefined);
});
