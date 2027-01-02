'use strict';
const {issuedPassword}=require('../probeFields.cts');

// node --test test/shopJourney.browser.js
// The real HTTP handlers, cart store and trial checkout run on loopback.
// All accounts, stock, pickup points and product identifiers are synthetic.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {openStore}=require('../store.cts');
const {build}=require('../catalog.cts');
const {web}=require('../http.cts');
const {create}=require('../accounts.mts');
const {title,shopper}=require('../roles.mts');

async function shop(t,zones,expiryDates,excluded=[],extraRows=[]){
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const rows=[1,2,3,4].map(id=>({
    id,sku:'FOOD-'+id,brand:'Тест',name:id===4?'Шампунь':id===3?'Корм для кошек':'Корм для собак',
    pack:id===1?'1 кг':'10 кг',variant_group:id<=2?11:null,cents:10000*id,linked:true,
    onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1
  }));
  rows.push(...extraRows);
  const snapshot=build({source:'test',readOnly:true,rows,excluded,expected:rows.length},'test',Date.now());
  const stocks=new Map(rows.map(p=>[p.id,{Варшавка:p.id===3?0:20,СПБ:9}]));
  const terms=require('../deskTerms.mts'),settings=terms.config({courier_price:0,slots:['10:00–14:00']},{config:zones});
  const desk={warehouses:[{id:'Варшавка',name:'Москва'},{id:'СПБ',name:'Санкт-Петербург'}],availability:()=>({stocks,at:snapshot.at,expiryDates}),
    terms:{settings:async()=>settings,validate:(body,goods,entry)=>terms.terms({settings,zones},body,goods,entry),
      quote:async body=>({quote:require('../../src/delivery/engine').quote(zones,body,Number(body.goods)),ticket:'preview'})},
    options:async()=>({warehouses:desk.warehouses,managers:[{name:'Менеджер',id:7,revision:1,value:'7:1'}],
      pickup:[{point:'Варшавка',city:'Москва',address:'Тестовая, 5'}]})};
  const owner={role:'admin',id:'1',epoch:'1'};
  const adminPassword=randomUUID();
  const access={
    login:async(phone,pw)=>phone.replace(/\D/g,'')==='79990000001'&&pw===adminPassword?owner:null,
    current:async identity=>identity.id===owner.id&&identity.epoch===owner.epoch
  };
  const hints=new Map();
  let server;
  async function restart(){
    const port=server?.address().port||0;
    if(server)await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()});
    server=web({store,catalog:()=>snapshot,status:()=>({}),access,desk,suggest:async({street})=>({choices:hints.get(street)||[]})});
    await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
  }
  await restart();
  const origin='http://127.0.0.1:'+server.address().port;
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  t.after(()=>browser.close());
  const api=create({profiles:store.profiles,access,expire(){}});
  async function login(t,role,mobile,viaAdmin=false,start='/catalog?kind='+role){
    const admin=role==='admin';
    let password=adminPassword;
    if(!admin){
      const session={identity:owner,role:'admin',token:randomUUID()};
      const b={role,action:'issue',version:store.profiles.get(role)?.version||'none'};
      const html=api.manage({session,b,post:true,send:(code,body)=>{assert.equal(code,200);return body}});
      password=issuedPassword(html);
    }
    const context=await browser.newContext({viewport:{width:mobile?390:1440,height:844},isMobile:mobile,hasTouch:mobile});
    t.after(()=>context.close());
    context.setDefaultTimeout(6000);
    const page=await context.newPage(),errors=[];
    context.on('weberror',event=>errors.push(event.error().message));
    const press=el=>mobile?el.tap():el.click({noWaitAfter:true});
    await page.goto(origin+(viaAdmin?'/preview':admin?'/login':start));
    await page.locator('.login input[name=phone]').fill(viaAdmin||admin?'+79990000001':'shadow.'+role);
    await page.locator('.login input[name=password]').fill(viaAdmin?adminPassword:password);
    await press(page.locator('.login button'));
    if(admin){
      await page.waitForURL(url=>url.pathname!=='/login');
      if(new URL(page.url()).pathname!=='/account')await page.goto(origin+'/account');
    }
    if(viaAdmin){
      await press(page.locator('.ll-preview-roles button[value="'+role+'"]'));
      await page.waitForURL(origin+'/catalog');
      await page.locator('.ll-preview-bar').waitFor();
    }
    await page.locator(admin?'[data-home=admin]':start==='/favorites'?'.dc-saved':'.dc-grid').waitFor();
    return {page,press,errors};
  }
  return {login,origin,restart,store,hints};
}

test('Один интерфейс и переходы в кабинетах всех шести ролей',async t=>{
  const {login}=await shop(t);
  for(const mobile of [true,false])await t.test(mobile?'Телефон':'ПК',async t=>{
    const {page,press,errors}=await login(t,'admin',mobile);
    async function screen(role){
      await page.locator('[data-home="'+role+'"]').waitFor();
      await page.locator('#ll-workspace').waitFor({state:'attached'});
      assert.equal(await page.locator('script[src^="/uiRuntime.js"]').count(),1,role);
      assert.equal(await page.locator('script[src^="/workspace.js"]').count(),1,role);
      assert.equal(await page.locator('nav.ll-nav').count(),1,role);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),role);
      const animation=()=>page.locator('main').evaluate(el=>getComputedStyle(el).animationName);
      assert.equal(await animation(),'ll-arrive',role);
      await page.emulateMedia({reducedMotion:'reduce'});
      assert.equal(await animation(),'none',role);
      await page.emulateMedia({reducedMotion:'no-preference'});
    }
    await screen('admin');
    for(const role of ['manager','lead','owner','breeder','applicant']){
      await press(page.locator('.ll-preview-roles button[value="'+role+'"]'));
      if(shopper(role)){
        await page.waitForURL('**/catalog');
        await press(page.locator('.ll-nav a[href="/account"]'));
      }
      await screen(role);
      const link=page.locator('.ll-welcome a');
      const path=await link.getAttribute('href');
      const applicant=role==='applicant',staff=['manager','lead'].includes(role);
      assert.equal(path,applicant?'/application':staff?'/manager/v2-orders':'/catalog');
      if(applicant)assert.equal(await page.locator('a[href="/catalog"]').count(),0);
      await press(mobile&&!applicant?page.locator('.ll-nav a[href="'+path+'"]'):link);
      await page.waitForURL(url=>url.pathname===path);
      await page.locator(applicant?'main':staff?'#desk-check':'.dc-grid').waitFor({state:'attached'});
      await press(page.locator('.ll-preview-bar button[value=exit]'));
      await page.locator('[data-home=admin]').waitFor();
      assert.equal(await page.locator('.ll-preview-bar').count(),0);
    }
    assert.deepEqual(errors,[]);
  });
});

const money=async el=>(await el.innerText()).replace(/\s+/gu,'');
async function totals(page,qty,total){
  await page.locator('.ll-cart-count').getByText(String(qty),{exact:true}).waitFor({state:'attached'});
  assert.equal(await money(page.locator('.shop-bar strong,form[data-shop] #df-amount')),total+'₽');
  assert.equal(await money(page.locator('.ll-nav .ll-cart-total')),total+'₽');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Нет горизонтальной прокрутки');
}

// Hold the first write while the user performs additional actions. This
// exposes dropped clicks, full-page redirects and premature checkout reads.
async function held(page,url,first,during){
  const gate=Promise.withResolvers();
  await page.route(url,async route=>{
    await gate.promise;
    await route.continue();
  },{times:1});
  try{
    const [request]=await Promise.all([
      page.waitForRequest(r=>r.url()===url&&r.method()==='POST'),
      first()
    ]);
    assert.equal(request.headers()['x-ll-cart'],'update');
    await during();
  }finally{gate.resolve()}
}

const savedLink='.ll-nav a[data-section=favorites][href="/favorites"]';
async function checkShopHeader(page,saved=0){
  const width=page.viewportSize().width,mobile=width<1024;
  const path=new URL(page.url()).pathname;
  const header=page.locator('.ll-head');
  assert.equal(await page.locator('header').count(),1);
  assert.equal(await page.locator('.ll-brand').count(),1);
  assert.equal(await header.locator('.ll-brand').getAttribute('href'),'/catalog');
  const logo=header.locator('.ll-brand img');
  assert.equal(await logo.getAttribute('src'),'/brand/ligalap.svg?v=2');
  assert.equal(await logo.getAttribute('width'),'626');
  assert.equal(await logo.getAttribute('height'),'117');
  await logo.evaluate(img=>Promise.all([img.decode(),document.fonts.ready]).then(()=>true));
  assert.equal(await page.locator('a[href="/favorites"]').count(),1);
  assert.equal(await page.locator(savedLink).isVisible(),true);
  const counter=page.locator(savedLink+' sup.ll-favorites-count');
  assert.equal(await counter.textContent(),saved?String(saved):'');
  assert.equal(await counter.isVisible(),saved>0);
  assert.equal(await page.locator(savedLink+'[aria-current=page]').count(),Number(path==='/favorites'));
  assert.equal(await page.locator('.dc-cart-total,.dc-links a[href="/favorites"]').count(),0);
  const nav=header.locator('.ll-nav a:visible');
  assert.deepEqual(await nav.evaluateAll(links=>links.map(a=>a.dataset.section)),
    mobile?['catalog','favorites','account','purchases','cart']:['favorites','account','purchases','cart']);
  // Flex items can fit while a long text node overhangs its actual tap target.
  // Measure the rendered letters too, after the final font and logo have loaded.
  const issues=await header.evaluate(head=>{
    const errors=[];
    const links=[...head.querySelectorAll('.ll-nav a')].filter(a=>a.getClientRects().length);
    const logo=head.querySelector('.ll-brand img').getBoundingClientRect();
    if(!logo.width||!logo.height||logo.left<0||logo.right>innerWidth)errors.push('Логотип');
    if(head.querySelector('.ll-who,.ll-exit,[action="/logout"]'))errors.push('Роль или выход в шапке');
    if(document.documentElement.scrollWidth>innerWidth)errors.push('Прокрутка по горизонтали');
    const occupied=[logo];
    for(const el of [...links,...head.querySelectorAll('.shop-city,.dc-search')]){
      const box=el.getBoundingClientRect();
      if(!box.width||!box.height)continue;
      if(occupied.some(other=>box.left<other.right-0.5&&box.right>other.left+0.5&&
        box.top<other.bottom-0.5&&box.bottom>other.top+0.5))errors.push('Перекрытие '+el.className+' '+el.dataset.section);
      occupied.push(box);
    }
    for(const link of links){
      const box=link.getBoundingClientRect();
      if(box.left<0||box.right>innerWidth+0.5)errors.push(link.dataset.section+' за краем экрана');
      const walker=document.createTreeWalker(link,NodeFilter.SHOW_TEXT);
      for(let text=walker.nextNode();text;text=walker.nextNode()){
        if(!text.textContent.trim()||text.parentElement.closest('sup,svg')||!text.parentElement.getClientRects().length)continue;
        const range=document.createRange();
        range.selectNodeContents(text);
        const label=range.getBoundingClientRect();
        if(!label.width||label.left<box.left-1||label.right>box.right+1||label.top<box.top-1||label.bottom>box.bottom+1)
          errors.push('Подпись выходит за границы '+link.dataset.section);
      }
    }
    return errors;
  });
  assert.deepEqual(issues,[],path+' · '+width+'px · '+issues.join(', '));
  for(const selector of ['.dc-search','.shop-city']){
    assert.equal(await page.locator(selector).count(),1,path+' · '+selector);
    assert.ok(await header.locator(selector).isVisible(),path+' · '+selector);
  }
  assert.ok(await header.getByRole('combobox',{name:'Город заказа'}).isVisible());
  assert.ok(await header.getByRole('combobox',{name:'Поиск по каталогу'}).isVisible());
  if(mobile){
    const logo=await header.locator('.ll-brand').boundingBox();
    const city=await header.locator('.shop-city').boundingBox();
    assert.ok(Math.abs(logo.y+logo.height/2-city.y-city.height/2)<2,'Город рядом с логотипом');
    return;
  }
  const items=header.locator('.ll-brand,.shop-city,.dc-search,.ll-nav a:visible');
  const boxes=await items.evaluateAll(items=>items.map(el=>el.getBoundingClientRect().toJSON()));
  assert.equal(boxes.length,7);
  for(const box of boxes){
    assert.ok(box.width>0&&box.height>0);
    assert.ok(Math.abs(box.y+box.height/2-(boxes[0].y+boxes[0].height/2))<2);
  }
  assert.equal(await nav.locator('svg:visible').count(),4);
  assert.equal(await header.locator('.ll-who:visible,.ll-exit:visible,.dc-repeat:visible').count(),0);
}

async function checkCatalogHeader(page,mobile){
  assert.equal(await page.locator('.ll-preview-bar').count(),1);
  assert.ok(await page.locator('body > .ll-preview-bar').evaluate(el=>{
    const header=document.querySelector('.ll-head');
    return getComputedStyle(el).position==='static'&&el.getBoundingClientRect().bottom<=header.getBoundingClientRect().top+1;
  }));
  assert.equal(await page.locator('.ll-preview-bar a[href="/preview"]').isVisible(),true);
  assert.equal(await page.locator('.ll-preview-bar button[value="exit"]').isVisible(),true);
  const size=page.viewportSize();
  for(const width of (mobile?[320,360,size.width]:[1024,size.width])){
    await page.setViewportSize({...size,width});
    await checkShopHeader(page);
  }
}

async function completeCheckout({page,origin,mobile,press}){
  const checkout=origin+'/checkout',posts=[];
  page.on('request',request=>{
    if(request.url()===checkout&&request.method()==='POST')posts.push(new URLSearchParams(request.postData()));
  });
  const form=page.locator('form.df[data-shop]');
  await form.waitFor();
  assert.equal(await page.locator('form[action="/checkout"]').count(),1);
  assert.equal(await form.locator('#df-client,#df-picker-open,#df-lots,#df-notes,#df-delivery-note,#df-points,'+
    '[name=order_manager],[name=orderWarehouse],[name=onec_comment],[name=onec_delivery],[data-refresh-note]').count(),0);
  assert.doesNotMatch(await form.innerText(),/Менеджер 1С|В 1С уйдёт|шаблон поля|Покупатель не выбран|Адреса клиента/);
  const submit=form.getByRole('button',{name:'Сохранить черновик',exact:true});
  assert.equal(await submit.count(),1);
  assert.match(await form.innerText(),/Заказ не передаётся в обработку\. Оплаты и резерва не будет\./);
  const field=name=>form.locator('[name="'+name+'"]');
  const values=()=>form.evaluate(f=>Array.from(new FormData(f).keys()));
  const method=async mode=>{
    const pickup=mode==='pickup';
    const choice=form.locator('[name=method][value='+mode+']');
    if(!await choice.isChecked())await press(form.locator('label:has([name=method][value='+mode+'])'));
    assert.ok(await choice.isChecked());
    assert.equal(await form.locator('#df-pickup').isVisible(),pickup);
    assert.equal(await form.locator('#df-courier').isVisible(),!pickup);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  };
  await method('pickup');
  assert.ok(await form.locator('#df-add-address').isHidden());
  assert.match(await form.locator('#df-pickup').innerText(),/Тестовая, 5/);
  assert.ok(await form.locator('[name=point][value="0"]').isChecked());
  await method('delivery');
  assert.ok(!(await values()).includes('point'));
  const address=form.locator('#df-full-address');
  assert.ok(await address.isHidden());
  await press(form.getByRole('button',{name:'Добавить адрес',exact:true}));
  assert.ok(await form.locator('#df-add-address').isHidden());
  assert.ok(await field('addr_label').evaluate(el=>el===document.activeElement));
  await address.fill('Москва, ул. Тестовая');
  await address.press('Enter');
  assert.match(await form.locator('#df-address-result').innerText(),/Проверьте/);
  assert.equal(await field('street').inputValue(),'');
  await address.fill('Москва, ул. Тестовая, д. 7, кв. 12, подъезд 2, этаж 3, домофон 007');
  await address.press('Enter');
  const parts={city:'Москва',street:'ул. Тестовая, д. 7',flat:'12',entrance:'2',floor:'3',intercom:'007'};
  for(const [name,expected] of Object.entries(parts))assert.equal(await field(name).inputValue(),expected);
  assert.equal(await address.inputValue(),'');
  const day=require('../../src/delivery/runs').moscowDay(1);
  await field('date').fill(day);
  await field('slot').selectOption('10:00–14:00');
  await form.locator('select[name=payment]').selectOption('qr_cash');
  await method('pickup');
  const keys=await values();
  for(const name of [...Object.keys(parts),'date','slot'])assert.ok(!keys.includes(name),name);
  await method('delivery');
  assert.equal(await field('street').inputValue(),parts.street);
  assert.equal(await field('date').inputValue(),day);
  assert.equal(await field('slot').inputValue(),'10:00–14:00');
  const who=form.locator('label:has([name=who][value=other])');
  assert.equal(await field('r_phone').isVisible(),false);
  await press(who);
  await field('r_name').waitFor();
  assert.ok(await field('r_name').evaluate(el=>el.validity.valueMissing));
  assert.ok(await field('r_phone').evaluate(el=>el.validity.valueMissing));
  await field('r_name').fill('Тестовый получатель');
  await field('r_phone').fill('890012');
  assert.ok(await field('r_phone').evaluate(el=>!el.validity.valid));
  await press(who);
  const own=await values();
  for(const name of ['who','r_name','r_phone'])assert.ok(!own.includes(name),name);
  await press(who);
  await field('r_name').fill('Тестовый получатель');
  await field('r_phone').fill('89000000002');
  assert.equal(await field('r_phone').inputValue(),'+7 (900) 000-00-02');
  // Changing the city replaces the order review without losing the buyer's draft.
  const city=page.locator('.shop-city select');
  for(const [id,label] of [['СПБ','Санкт-Петербург'],['Варшавка','Москва']]){
    const key=await field('key').inputValue();
    await city.selectOption(id);
    await page.getByRole('status').filter({hasText:label+' · Остатки обновлены'}).waitFor();
    assert.notEqual(await field('key').inputValue(),key);
    assert.equal(await form.locator('[name=method][value=delivery]').isChecked(),true);
    assert.equal(await form.locator('[name=method][value=pickup]').count(),id==='СПБ'?0:1);
    for(const [name,value] of Object.entries({...parts,date:day,slot:'10:00–14:00',r_name:'Тестовый получатель',r_phone:'+7 (900) 000-00-02'}))
      assert.equal(await field(name).inputValue(),value,name);
  }
  if(!mobile)await method('pickup');
  assert.ok(await form.evaluate(f=>f.checkValidity()));
  assert.equal(posts.length,0);
  const [response]=await Promise.all([page.waitForResponse(r=>r.url()===checkout&&r.request().method()==='POST',{timeout:20000}),press(submit)]);
  assert.equal(response.status(),303);
  await page.waitForURL(origin+'/purchases',{timeout:20000});
  assert.equal(posts.length,1);
  const sent=posts[0];
  const receiving=mobile?{...parts,method:'delivery',date:day,slot:'10:00–14:00'}:{method:'pickup',point:'0'};
  for(const [name,value] of Object.entries({...receiving,who:'other',r_name:'Тестовый получатель',payment:'qr_cash'}))
    assert.equal(sent.get(name),value,name);
  assert.equal(sent.get('r_phone').replace(/\D/g,''),'79000000002');
  if(mobile)assert.equal(sent.has('point'),false);
  else for(const name of [...Object.keys(parts),'date','slot'])assert.equal(sent.has(name),false);
}

test('Единая шапка магазина · кабинет, профиль, поиск, заказы и корзина',async t=>{
  const {origin,login}=await shop(t);
  for(const role of ['owner','breeder'])for(const mobile of [true,false]){
    await t.test(role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
      const {page,press,errors}=await login(t,role,mobile);
      const header=page.locator('.ll-head');
      const positions=()=>header.locator('.ll-brand,.shop-city,.dc-search,.ll-nav a:visible').evaluateAll(nodes=>
        nodes.map(el=>{const {x,y,width,height}=el.getBoundingClientRect();return [x,y,width,height].map(Math.round)}));
      let original;
      const navigate=async path=>{
        await press(header.locator('.ll-nav a[href="'+path+'"]'));
        await page.waitForURL(origin+path);
        await checkShopHeader(page);
        if(!mobile)assert.deepEqual(await positions(),original,path);
      };
      await checkShopHeader(page);
      original=await positions();
      await navigate('/account');
      const profile=page.locator('a[href="/profile"]:visible');
      assert.equal(await profile.count(),1);
      assert.equal(await page.locator('form[action="/logout"]').count(),1);
      const logout=page.getByRole('button',{name:'Выйти',exact:true});
      assert.equal(await logout.count(),1);
      assert.equal(await logout.evaluate(el=>el.form.getAttribute('action')),'/logout');
      await press(profile);
      await page.waitForURL(origin+'/profile');
      await checkShopHeader(page);
      await navigate('/account');
      const q='Шампунь';
      const search=header.getByRole('combobox',{name:'Поиск по каталогу'});
      await search.fill(q);
      await header.getByRole('listbox',{name:'Подсказки'}).waitFor({timeout:5000});
      await press(header.getByRole('button',{name:'Очистить поиск'}));
      assert.equal(await search.inputValue(),'');
      await search.fill(q);
      await press(header.getByRole('button',{name:'Найти',exact:true}));
      await page.waitForURL(url=>url.pathname==='/catalog'&&url.searchParams.get('q')===q);
      await page.locator('.dc-grid [data-item="4"]').waitFor();
      assert.equal(await page.locator('.dc-grid .dc-card').count(),1);
      await checkShopHeader(page);
      await navigate('/purchases');
      const historyCSS=async()=>page.evaluate(()=>{
        const links=document.querySelectorAll('link[rel="stylesheet"][href^="/purchases.css?v="]');
        const file=performance.getEntriesByName(links[0]?.href)[0];
        return [links.length,document.querySelectorAll('style').length,file?.transferSize,file?.decodedBodySize];
      });
      const [links,inline,first,bytes]=await historyCSS();
      assert.deepEqual([links,inline],[1,0]);
      assert.ok(first>0&&bytes===Buffer.byteLength(require('../styles.cts').purchases));
      await navigate('/cart');
      await navigate('/purchases');
      assert.deepEqual(await historyCSS(),[1,0,0,bytes],'Повторный переход не скачивает стили заново');
      assert.deepEqual(errors,[]);
    });
  }
});

test('Войти как · поиск, перезапуск с корзиной, сохранение черновика и повтор при медленной загрузке',async t=>{
  const {origin,login,restart}=await shop(t);
  for(const role of ['owner','breeder'])for(const mobile of [true,false]){
    await t.test(role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
      const {page,press,errors}=await login(t,role,mobile,true);
      const pane=id=>page.locator('[data-item="'+id+'"]:not([hidden])');
      await page.locator('.dc-search [name=q]').fill('Корм');
      await press(page.locator('.dc-search [type=submit]'));
      await page.locator('[data-item="4"]').waitFor({state:'detached'});
      await press(page.locator('[data-pack="2"]'));
      for(const id of [2,3]){
        await press(pane(id).locator('.dc-add button'));
        await pane(id).locator('.dc-step').waitFor();
      }
      assert.equal(await page.locator('.ll-nav .ll-cart-count').textContent(),'2');
      await checkCatalogHeader(page,mobile);
      await press(page.locator('.ll-nav [data-section=cart]'));
      const cart=origin+'/cart';
      await page.waitForURL(cart);
      await totals(page,2,500);
      await checkShopHeader(page);
      const line=id=>page.locator('#line-'+id);
      const qty=id=>line(id).locator('[name=qty]');
      const more=id=>press(line(id).locator('[value=more]'));
      assert.match(await line(2).innerText(),/10 кг · Арт. FOOD-2/);
      assert.match(await line(3).innerText(),/Под обеспечение/);
      const posts=[],navigation=[],auth=[];
      page.on('request',r=>{
        if(r.isNavigationRequest())navigation.push(r.url());
        if(new URL(r.url()).pathname==='/login')auth.push(r.method());
      });
      page.on('response',r=>{
        if(r.url()===cart&&r.request().method()==='POST')posts.push([r.status(),r.request().headers()['x-ll-cart']]);
      });
      await held(page,cart,()=>more(2),async()=>{
        await more(2);
        await more(3);
        await more(2);
      });
      async function updatedCart(){
        await totals(page,6,1400);
        assert.equal(await qty(2).inputValue(),'4');
        assert.equal(await qty(3).inputValue(),'2');
        assert.equal(await money(line(2).locator('strong')),'800₽');
        assert.equal(await money(line(3).locator('strong')),'600₽');
      }
      await updatedCart();
      assert.deepEqual(navigation,[]);
      assert.equal(await page.locator('.shop-save:visible').count(),0);

      // Replace the entire HTTP server, keeping only the store and origin.
      // Chromium must restore the same role and both lines using its own cookie.
      await restart();
      assert.equal((await page.reload()).status(),200);
      assert.deepEqual(navigation,[cart]);
      assert.equal(await page.locator('.ll-preview-bar span').innerText(),title(role));
      await updatedCart();

      // No separate "Обновить" click. A blur caused by checkout must flush
      // the manual quantity before the browser opens the review form.
      await qty(3).fill('3');
      await press(page.locator('.shop-buy'));
      await page.waitForURL(origin+'/checkout');
      await totals(page,7,1700);
      await checkShopHeader(page);
      assert.ok(posts.length>=3&&posts.every(([code,mode])=>code===200&&mode==='update'));
      assert.deepEqual(navigation,[cart,origin+'/checkout']);
      await press(page.locator('.shop-composition summary'));
      async function composition(){
        const items=page.locator('.shop-summary li');
        assert.equal(await items.count(),2);
        assert.match(await items.nth(0).innerText(),/FOOD-2 · 4 × 200 ₽/);
        assert.match(await items.nth(1).innerText(),/FOOD-3 · 3 × 300 ₽/);
        assert.equal(await money(page.locator('.shop-total strong:last-child')),'1700₽');
      }
      await composition();
      await completeCheckout({page,origin,mobile,press});
      await checkShopHeader(page);
      const row=page.locator('li.sl-orders');
      assert.equal(await row.count(),1);
      assert.equal(await row.locator('.sl-target').innerText(),'Черновик заказа № 1');
      assert.equal(await row.locator('.sl-status').innerText(),'Не отправлен');
      await press(row.locator('.sl-target'));
      await page.waitForURL(origin+'/purchases?order=t1');
      await checkShopHeader(page);
      const detail=page.locator('.order-card');
      assert.equal(await detail.count(),1);
      assert.equal(await detail.locator('h1').innerText(),'Черновик заказа № 1');
      assert.equal(await detail.locator('.tag').innerText(),'Не отправлен');
      assert.match(await detail.innerText(),mobile?/Курьером · Москва/:/Самовывоз · Москва/);
      const items=detail.locator('.products li');
      assert.equal(await items.count(),2);
      assert.match(await items.nth(0).innerText(),/FOOD-2[\s\S]*4 × 200 ₽/);
      assert.match(await items.nth(1).innerText(),/FOOD-3[\s\S]*3 × 300 ₽/);
      assert.equal(await money(detail.locator('.oc-total strong')),'Итого·1700₽');
      assert.equal(await detail.getByRole('button',{name:'Повторить заказ'}).count(),1);
      await press(page.locator('.ll-nav [data-section=cart]'));
      await page.getByText('Корзина пуста',{exact:true}).waitFor();
      assert.equal(await page.locator('.ll-cart-count').textContent(),'');

      // Cold history navigation. Lock both CSS and fonts until the first
      // hit target has appeared. Late font delivery must not move the tap.
      const gate=Promise.withResolvers();
      const assets=/\/(?:style\.css|brand\/\w+\.woff2)(?:\?.*)?$/;
      await page.route(assets,async route=>{await gate.promise;await route.continue()});
      const repeat=page.getByRole('link',{name:'Повторить заказ № 1'});
      await page.goto(origin+'/purchases',{waitUntil:'commit'});
      let before;
      try{
        await page.locator('.ll-preview-bar').waitFor({state:'attached'});
        await repeat.waitFor({state:'attached'});
        before=await repeat.boundingBox();
        assert.ok(before?.height>=44,'Кнопка повтора доступна сразу в окончательном размере');
        // Wait through the short block period of font-display: optional.
        await page.waitForFunction(()=>document.fonts.status==='loading');
        await page.evaluate(()=>new Promise(resolve=>setTimeout(resolve,250)));
      }finally{gate.resolve()}
      await page.evaluate(()=>document.fonts.ready.then(()=>true));
      assert.deepEqual(await repeat.boundingBox(),before,'Кнопка не уезжает после загрузки шрифта');
      await page.unroute(assets);
      const posted=posts.length;
      await press(repeat);
      await page.waitForURL(origin+'/purchases?order=t1#repeat');
      assert.equal(posts.length,posted);
      const repeatText=await page.locator('form.shop-repeat').innerText();
      assert.doesNotMatch(repeatText,/Доступно для повтора|Товары в корзине после повтора|Доставку рассчитаем при оформлении/);
      assert.match(repeatText,/по текущим ценам/);
      await press(page.getByRole('button',{name:'Повторить заказ'}));
      await page.waitForURL(cart);
      await totals(page,7,1700);
      assert.equal(posts.length,posted+1);
      assert.equal(await qty(2).inputValue(),'4');
      assert.equal(await qty(3).inputValue(),'3');
      assert.match(await page.locator('.shop-notice').innerText(),/2 из 2/);
      await more(3);
      await totals(page,8,2000);
      assert.equal(await page.locator('.shop-notice').count(),0);
      await press(line(3).locator('.shop-remove'));
      await totals(page,4,800);
      await press(line(2).locator('.shop-remove'));
      await page.getByText('Корзина пуста',{exact:true}).waitFor();
      assert.equal(await page.locator('.shop-notice').count(),0);
      assert.deepEqual(auth,[]);
      assert.deepEqual(errors,[]);
    });
  }
});

test('Удаление со старым количеством в другой вкладке обновляет корзину и допускает повтор',async t=>{
  const {origin,login}=await shop(t);
  const {page,press,errors}=await login(t,'owner',true);
  const cart=origin+'/cart';
  await press(page.locator('[data-item="3"] .dc-add button'));
  await page.locator('[data-item="3"] .dc-step').waitFor();
  await press(page.locator('.ll-nav [data-section=cart]'));
  await page.waitForURL(cart);
  const stale=await page.context().newPage();
  await stale.goto(cart);
  await totals(stale,1,300);
  await press(page.locator('.shop-step [value=more]'));
  await totals(page,2,600);
  const remove=async status=>{
    const [response]=await Promise.all([
      stale.waitForResponse(r=>r.url()===cart&&r.request().method()==='POST'),
      press(stale.locator('.shop-remove'))
    ]);
    assert.equal(response.status(),status);
    assert.equal(response.request().headers()['x-ll-cart'],'update');
  };
  await remove(409);
  await totals(stale,2,600);
  assert.equal(await stale.locator('.shop-step input').inputValue(),'2');
  assert.equal(await stale.locator('.shop-lines form').evaluate(form=>form.inert),false);
  assert.equal(await stale.locator('[role=alert]:visible').count(),1);
  assert.match(await stale.locator('[role=alert]:visible').innerText(),/Корзина уже изменилась/);
  await remove(200);
  await stale.getByText('Корзина пуста',{exact:true}).waitFor();
  assert.equal(await stale.locator('.ll-cart-count').textContent(),'');
  assert.equal(await stale.locator('.shop-buy,[role=alert]:visible').count(),0);
  await page.reload();
  await page.getByText('Корзина пуста',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
});

test('Корзина ждёт подтверждения, не повторяет запись при потере ответа и позволяет сверить состав',async t=>{
  const {origin,login}=await shop(t);
  const {page,press,errors}=await login(t,'breeder',true);
  const cart=origin+'/cart';
  await press(page.locator('[data-item="3"] .dc-add button'));
  await page.locator('[data-item="3"] .dc-step').waitFor();
  await page.goto(cart);
  await page.locator('.shop-enhanced').waitFor();
  const qty=page.locator('.shop-step input');
  await qty.fill('1000');
  await press(page.locator('.shop-buy'));
  assert.equal(page.url(),cart);
  assert.equal(await qty.evaluate(el=>el.validity.rangeOverflow),true);
  const sent=[];
  page.on('request',req=>{
    if(req.url()===cart&&req.method()==='POST')sent.push(new URLSearchParams(req.postData()).get('qty'));
  });
  const gate=Promise.withResolvers();
  await page.route(cart,async route=>{
    const result=await route.fetch();
    assert.equal(result.status(),200);
    await gate.promise;
    await route.abort();
  },{times:1});
  try{
    await qty.fill('4');
    await press(page.locator('.shop-buy'));
    await page.locator('.shop-cart[aria-busy=true]').waitFor();
    assert.equal(page.url(),cart);
    await totals(page,1,300);
  }finally{gate.resolve()}
  const notice=page.locator('.shop-cart-status[role=alert]');
  await notice.waitFor();
  assert.match(await notice.innerText(),/Не удалось подтвердить/);
  assert.equal(await qty.inputValue(),'1');
  await totals(page,1,300);
  assert.equal(await page.locator('.shop-buy[href]').count(),0);
  assert.equal(await page.locator('.shop-lines form').evaluate(form=>form.inert),true);
  await press(notice.locator('a'));
  await totals(page,4,1200);
  assert.deepEqual(sent,['4']);
  assert.deepEqual(errors,[]);
});

test('Без скрипта корзины можно изменить количество штатной POST-формой',async t=>{
  const {origin,login}=await shop(t);
  const {page,press,errors}=await login(t,'owner',false);
  await press(page.locator('[data-item="3"] .dc-add button'));
  await page.locator('[data-item="3"] .dc-step').waitFor();
  await page.route('**/cartClient.js*',route=>route.abort());
  await page.goto(origin+'/cart');
  assert.equal(await page.locator('.shop-enhanced').count(),0);
  await page.locator('.shop-step input').fill('3');
  const [sent]=await Promise.all([
    page.waitForRequest(req=>req.url()===origin+'/cart'&&req.method()==='POST'),
    press(page.locator('.shop-save'))
  ]);
  assert.equal(sent.headers()['x-ll-cart'],undefined);
  await totals(page,3,900);
  assert.deepEqual(errors,[]);
});

test('Уведомление о повторе исчезает при удалении единственной позиции',async t=>{
  const {origin,login}=await shop(t);
  for(const role of ['owner','breeder'])for(const mobile of [true,false]){
    await t.test(role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
      const {page,press,errors}=await login(t,role,mobile);
      await press(page.locator('[data-item="3"] .dc-add button'));
      await page.locator('[data-item="3"] .dc-step').waitFor();
      await press(page.locator('.ll-nav [data-section=cart]'));
      await press(page.locator('.shop-buy'));
      const form=page.locator('form.df[data-shop]');
      await press(form.locator('label:has([name=method][value=pickup])'));
      await press(form.getByRole('button',{name:'Сохранить черновик',exact:true}));
      await page.waitForURL(origin+'/purchases');
      await press(page.getByRole('link',{name:'Повторить заказ № 1'}));
      await page.waitForURL(origin+'/purchases?order=t1#repeat');
      await press(page.getByRole('button',{name:'Повторить заказ'}));
      await page.waitForURL(origin+'/cart');
      const notice=page.getByText(/Перенесено позиций из заказа/);
      assert.match(await notice.innerText(),/1 из 1/);
      await totals(page,1,300);
      await press(page.locator('.shop-remove'));
      await page.getByText('Корзина пуста',{exact:true}).waitFor();
      assert.equal(await notice.count(),0);
      assert.deepEqual(errors,[]);
    });
  }
});


test('Прямой вход в избранное, остаток своего города и сохранение черновиков профиля',async t=>{
  const {origin,login}=await shop(t);
  for(const role of ['owner','breeder']){
    await t.test(role,async t=>{
      const {page,press,errors}=await login(t,role,role==='owner',false,'/favorites');
      assert.equal(page.url(),origin+'/favorites');
      assert.equal(await page.locator('.dc-saved .dc-empty').isVisible(),true);
      await checkShopHeader(page);
      await page.goto(origin+'/catalog?id=3');
      await press(page.locator('.dc-favorite button'));
      await page.locator('.dc-favorite [name="favoriteState"][value="0"]').waitFor({state:'attached'});
      await checkShopHeader(page,1);
      await press(page.locator('.ll-nav [data-section=account]'));
      await page.waitForURL(origin+'/account');
      await checkShopHeader(page,1);
      await page.goto(origin+'/profile');
      const city=page.locator('.shop-city select');
      await page.locator('#name').fill('Мурка');
      await page.locator('#records input[name=title]').fill('Запись');
      await city.selectOption('СПБ');
      await page.getByRole('status').filter({hasText:'Город изменён'}).waitFor();
      assert.equal(await page.locator('#name').inputValue(),'Мурка');
      assert.equal(await page.locator('#records input[name=title]').inputValue(),'Запись');
      assert.equal(await page.locator('[name=favoriteState]').count(),0);
      for(const [section,field,draft,warehouse] of [
        ['notifications','#notifications [name=email]','draft@example.invalid','Варшавка'],
        ['addresses','#street [name=street]','ул. Новая, д. 15','СПБ']
      ]){
        const url=origin+'/profile/'+section;
        await page.goto(url);
        if(section==='addresses')await press(page.locator('.ll-address-add summary'));
        await page.locator(field).fill(draft);
        await city.selectOption(warehouse);
        await page.getByRole('status').filter({hasText:'Город изменён'}).waitFor();
        assert.equal(page.url(),url);
        assert.equal(await page.locator(field).inputValue(),draft);
      }
      await checkShopHeader(page,1);
      await press(page.locator(savedLink));
      await page.waitForURL(origin+'/favorites');
      const stock=page.locator('.dc-card .dc-stock');
      assert.match(await stock.innerText(),/Санкт-Петербург[\s\S]*9 шт/);
      await city.selectOption('Варшавка');
      await stock.getByText('Москва').waitFor();
      assert.equal(page.url(),origin+'/favorites');
      await checkShopHeader(page,1);
      assert.match(await stock.innerText(),/Под обеспечение/);
      assert.equal(await page.locator('.dc-card').count(),1);
      await press(page.locator('.dc-favorite button'));
      await page.locator('.dc-saved .dc-empty').waitFor();
      await checkShopHeader(page);
      assert.deepEqual(errors,[]);
    });
  }
});

test('В корзине можно вернуть удалённые фасовки, в том числе последнюю, без перезагрузки',async t=>{
  const {origin,login}=await shop(t);
  for(const role of ['owner','breeder'])for(const mobile of [true,false]){
    await t.test(role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
      const {page,press,errors}=await login(t,role,mobile,true);
      await press(page.locator('[data-pack="2"]'));
      for(const id of [2,3]){
        await press(page.locator('[data-item="'+id+'"] .dc-add button'));
        await page.locator('[data-item="'+id+'"] .dc-step').waitFor();
      }
      await press(page.locator('.ll-nav [data-section=cart]'));
      await page.waitForURL(origin+'/cart');
      const line=id=>page.locator('#line-'+id);
      const undo=id=>page.locator('#removed-'+id+' [value=undo]');
      const navigation=[];
      page.on('request',r=>{if(r.isNavigationRequest())navigation.push(r.url())});
      await press(line(2).locator('[value=more]'));
      await totals(page,3,700);
      await press(line(2).locator('.shop-remove'));
      await totals(page,1,300);
      assert.match(await page.locator('#removed-2').innerText(),/Удалено · 2 упаковки[\s\S]+10 кг · Арт. FOOD-2/);
      await press(line(3).locator('[value=less]'));
      await page.getByText('Корзина пуста',{exact:true}).waitFor();
      assert.equal(await page.locator('.shop-buy,.shop-step').count(),0);
      assert.equal(await page.locator('.shop-removed button:visible').count(),2);
      assert.equal(await page.locator('.ll-cart-count').textContent(),'');
      await press(undo(2));
      await totals(page,2,400);
      assert.equal(await line(2).locator('[name=qty]').inputValue(),'2');
      await press(line(2).locator('[value=more]'));
      await totals(page,3,600);
      await press(undo(3));
      await totals(page,4,900);
      assert.match(await line(3).innerText(),/Под обеспечение/);
      assert.equal(await page.locator('.shop-removed').count(),0);
      await line(2).locator('[name=qty]').fill('0');
      await undo(2).waitFor();
      await press(undo(2));
      await totals(page,4,900);
      assert.equal(await line(2).locator('[name=qty]').inputValue(),'3');
      assert.deepEqual(navigation,[]);
      assert.deepEqual(errors,[]);
    });
  }
});

test('Клиент видит цену и рейсы без служебных данных маршрута. Самовывоз сбрасывает стоимость доставки',async t=>{
  const zones={enabled:true,zones:[{active:true,id:'msk',name:'Внутренний маршрут',warehouse:'Москва',
    include:['Казань'],price:125.25,min:100,freeFrom:2000,days:[1,4]}]};
  const {login,origin}=await shop(t,zones);
  const {page,press,errors}=await login(t,'owner',true);
  await press(page.locator('[data-item="3"] .dc-add button'));
  await page.locator('[data-item="3"] .dc-step').waitFor();
  await page.goto(origin+'/checkout');
  const form=page.locator('form[data-shop]');
  const next=page.waitForResponse(r=>r.url()===origin+'/checkout/quote');
  const line=form.locator('#df-full-address[role=combobox]');
  await press(form.locator('#df-add-address'));
  await line.fill('Казань, ул. Мира, 12, кв. 35, домофон 777');
  await line.press('Enter');
  const response=await next;
  const query=new URLSearchParams(response.request().postData());
  assert.deepEqual([...query.keys()].sort(),['city','goods','street','token']);
  assert.doesNotMatch(query.get('street'),/кв|35|домофон|777/);
  const {quote}=await response.json();
  assert.equal(quote.price,125.25);
  assert.doesNotMatch(JSON.stringify(quote),/Внутренний маршрут|warehouse|zoneId/);
  await form.locator('.dc-days [name=suggested_date]:checked').waitFor({state:'attached'});
  assert.equal(await money(form.locator('#df-amount')),'425,25₽');
  const data=()=>form.evaluate(f=>Object.fromEntries(new FormData(f)));
  assert.equal((await data()).date,quote.dates[0]);
  assert.equal((await data()).suggested_date,undefined);
  const requested=require('../../src/delivery/runs').moscowDay(45);
  await form.locator('[name=date]').fill(requested);
  assert.equal((await data()).date,requested);
  assert.equal((await data()).expected_delivery,'125.25');
  assert.equal((await data()).delivery_ticket,undefined);
  await press(form.locator('label:has([name=method][value=pickup])'));
  assert.equal((await data()).expected_delivery,'0');
  assert.equal((await data()).date,undefined);
  assert.equal(await money(form.locator('#df-amount')),'300₽');
  await press(form.locator('label:has([name=method][value=delivery])'));
  await form.locator('#df-fee').filter({hasText:'125,25'}).waitFor();
  await page.locator('.shop-city select').selectOption('СПБ');
  await form.locator('.dc-status').filter({hasText:'выберите город Москва'}).waitFor();
  assert.equal((await data()).expected_delivery,'');
  assert.equal(await money(form.locator('#df-amount')),'300₽');
  assert.equal(await form.locator('.df-submit').isDisabled(),true);
  assert.doesNotMatch(await form.textContent(),/Внутренний маршрут|warehouse|zoneId/);
  await page.locator('.shop-city select').selectOption('Варшавка');
  await form.locator('#df-fee').filter({hasText:'125,25'}).waitFor();
  assert.equal((await data()).expected_delivery,'125.25');
  assert.equal(await money(form.locator('#df-amount')),'425,25₽');
  assert.equal(await form.locator('.df-submit').isDisabled(),false);
  // A warehouse replacement reuses the loaded checkout module, while a trip
  // through the cart must leave only the current page's handlers attached.
  const scripts=async(own,absent)=>{
    assert.equal(await page.locator('script[src^="/uiRuntime.js"]').count(),1);
    assert.equal(await page.locator('script[src^="/'+own+'.js"]').count(),1);
    assert.equal(await page.locator('script[src^="/'+absent+'.js"]').count(),0);
  };
  await scripts('shopCheckout','cartClient');
  await press(form.locator('.shop-back'));
  await page.waitForURL(origin+'/cart');
  await scripts('cartClient','shopCheckout');
  await press(page.locator('.shop-buy'));
  await page.waitForURL(origin+'/checkout');
  await scripts('shopCheckout','cartClient');
  await press(form.locator('label:has([name=method][value=pickup])'));
  assert.equal((await data()).expected_delivery,'0');
  assert.equal(await form.locator('.df-submit').isDisabled(),false);
  assert.deepEqual(errors,[]);
});

test('Адресная книга в оформлении и кабинете · подсказки, комментарий, тариф и сохранение правок после ошибки',async t=>{
  const zones={enabled:true,zones:[{active:true,id:'kzn',name:'Первый',warehouse:'Москва',
    include:['Казань'],price:125.25,min:100,freeFrom:2000,days:[1,4]},
    {active:true,id:'msk',name:'Второй',warehouse:'Москва',include:['Москва'],price:75,min:100,days:[2,5]}]};
  const {login,origin,hints}=await shop(t,zones);
  const first={city:'Казань',street:'ул. Мира, 12',flat:'31',entrance:'1',floor:'3',intercom:'73517'};
  const second={city:'Москва',street:'ул. Новая, 8',flat:'42',entrance:'2',floor:'4',intercom:'66824'};
  const note='Позвонить за 10 минут.\nВойти через арку.';
  for(const house of [6,8])hints.set('Москва, Новая, '+house,[{city:'Москва',street:'ул. Новая, '+house,hasHouse:true}]);
  for(const role of ['owner','breeder'])for(const mobile of [true,false])await t.test(
    role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
    const {page,press,errors}=await login(t,role,mobile);
    const checkout=origin+'/checkout',requests=[];
    page.on('request',r=>{
      if(r.url().startsWith(checkout+'/')&&r.method()==='POST')requests.push(r.postData());
    });
    await press(page.locator('[data-item="3"] .dc-add button'));
    await page.locator('[data-item="3"] .dc-step').waitFor();
    await page.goto(origin+'/account');
    await press(page.locator('a[href="/profile/notifications"]'));
    const contact=page.locator('#notifications [name=email]');
    await contact.fill('Buyer+test@example.invalid');
    await Promise.all([page.waitForNavigation(),press(page.locator('[value=notification-email]'))]);
    assert.equal(await contact.inputValue(),'buyer+test@example.invalid');
    assert.equal(new URL(page.url()).pathname,'/profile/notifications');
    await press(page.locator('.ll-dash a[href="/account"]'));
    await press(page.locator('.ll-links a[href="/profile/addresses"]'));
    const book=page.locator('#street'),rows=book.locator('.ll-address'),edit=book.locator('.ll-address-edit');
    const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const action=async(scope,name)=>{
      await Promise.all([page.waitForNavigation(),press(scope.locator('[value="address-'+name+'"]'))]);
      await book.waitFor();
      assert.equal(new URL(page.url()).pathname,'/profile/addresses');
      await fits();
    };
    const comment=edit.locator('textarea[name=note]'),full=edit.locator('#df-full-address[role=combobox]');
    const checkEditor=async (line,noteField)=>{
      assert.ok(await line.evaluate(el=>!el.form.querySelector('#df-parse-address') &&
        el.offsetWidth>=el.closest('[data-address-line]').clientWidth*.95));
      assert.ok(await noteField.evaluate(el=>el.offsetWidth>=el.closest('.ll-address-edit,#df-address-editor').clientWidth*.83 &&
        el.offsetHeight>el.form.elements.street.offsetHeight*1.5));
    };
    const officeHint=async house=>{
      const query='Москва, Новая, '+house;
      const pending=page.waitForRequest(checkout+'/addresses/suggest');
      await full.fill(query+', кв. 42, подъезд 2, этаж 4, домофон 66824');
      const params=new URLSearchParams((await pending).postData());
      assert.deepEqual([...params.keys()].sort(),['city','street','token']);
      assert.equal(params.get('city'),'');
      assert.equal(params.get('street'),query);
      await press(edit.getByRole('option',{name:'Москва, ул. Новая, '+house}));
      assert.equal(await full.inputValue(),'');
      assert.equal(await comment.inputValue(),note);
      for(const [key,value] of Object.entries({...second,street:'ул. Новая, '+house}))
        assert.equal(await edit.locator('[name='+key+']').inputValue(),value,key);
      await fits();
    };
    await press(book.locator('.ll-address-add summary'));
    await checkEditor(full,comment);
    await edit.locator('[name=label]').fill('Офис');
    await comment.fill(note);
    await officeHint(6);
    await action(edit,'create');
    await press(book.locator('.ll-address-add summary'));
    await edit.locator('[name=label]').fill('Дом');
    await full.fill('Казань, ул. Мира, 12, кв. 31, подъезд 1, этаж 3, домофон 73517');
    await full.press('Enter');
    await action(edit,'create');
    assert.equal(await rows.count(),2);
    await action(rows.first(),'edit');
    assert.equal(await comment.inputValue(),note);
    await officeHint(8);
    await action(edit,'save');
    await action(rows.last(),'primary');
    assert.match(await rows.first().textContent(),/Дом.*Основной/);
    assert.doesNotMatch(await book.innerText(),/73517|66824/);
    const [home,office]=await rows.locator('[name=id]').evaluateAll(ns=>ns.map(n=>n.value));
    await page.goto(checkout);
    const form=page.locator('form.df[data-shop]'),editor=form.locator('#df-address-editor');
    const choices=form.locator('[data-address-book]');
    const choose=id=>press(choices.locator('label:has([name=addr][value="'+id+'"])'));
    const change=id=>press(form.locator('[data-edit-address="'+id+'"]'));
    const field=name=>form.locator('[name="'+name+'"]');
    const check=async(values,id,editing=false)=>{
      const body=await form.evaluate(f=>Object.fromEntries(new FormData(f)));
      for(const [name,value] of Object.entries(values))assert.equal(body[name],value,name);
      assert.equal(body.addr,id);
      assert.equal(body.addr_edit==='1',editing);
      assert.equal(await editor.isVisible(),editing||id==='new');
      await fits();
    };
    const fee=value=>page.waitForFunction(v=>document.querySelector('[name=expected_delivery]').value===v,value);
    assert.equal(await field('email').inputValue(),'buyer+test@example.invalid');
    await field('email').fill('change@example.invalid');
    await fee('125.25');
    await check(first,home);
    assert.ok(await form.locator('#df-add-address').isHidden());
    assert.equal(await form.locator('a[href="/profile#street"],a[href="/profile/addresses"]').count(),0);
    assert.doesNotMatch(await choices.innerText(),/73517|66824/);
    assert.equal(await choices.locator('[name=addr]').count(),3);
    await change(home);
    await check({...first,addr_label:'Дом'},home,true);
    await field('flat').fill('77');
    await press(form.locator('[data-address-cancel]'));
    await check(first,home);
    // A different radio is temporarily active while editing. After cancel,
    // both submitted data and courier fee must belong to the original one.
    await change(office);
    const line=form.locator('#df-full-address[role=combobox]');
    await checkEditor(line,form.locator('textarea[name=addr_note]'));
    await check({...second,addr_note:note},office,true);
    await field('flat').fill('77');
    await fee('75');
    await press(form.locator('[data-address-cancel]'));
    await check({...first,addr_note:''},home);
    await fee('125.25');
    await choose('new');
    await line.fill('Не разобрали, кв. 27, домофон 56239');
    await choose(office);
    await fee('75');
    await check({...second,addr_note:note},office);
    assert.equal(await line.inputValue(),'');
    assert.ok(await line.evaluate(n=>n.validity.valid));
    await choose('new');
    const empty={city:'Москва',street:'',flat:'',entrance:'',floor:'',intercom:'',addr_note:''};
    await check(empty,'new');
    assert.ok(await form.locator('.df-submit').isDisabled());
    await page.locator('.shop-city select').selectOption('СПБ');
    await page.getByRole('status').filter({hasText:'Санкт-Петербург · Остатки обновлены'}).waitFor();
    await check({...empty,city:'Санкт-Петербург'},'new');
    await change(office);
    await field('flat').fill('55');
    await field('intercom').fill('81374');
    await field('addr_label').fill('Офис на Новой');
    const edited={...second,flat:'55',intercom:'81374',addr_label:'Офис на Новой',addr_note:'Вход со двора.\nСправа от ворот.'};
    await field('addr_note').fill(edited.addr_note);
    await page.locator('.shop-city select').selectOption('Варшавка');
    await page.getByRole('status').filter({hasText:'Москва · Остатки обновлены'}).waitFor();
    await fee('75');
    await check(edited,office,true);
    // Submit an expired date to exercise the server's validation path.
    const [response]=await Promise.all([page.waitForNavigation(),form.evaluate(f=>{
      f.elements.namedItem('date').value='2000-01-01';
      f.submit();
    })]);
    assert.equal(response.status(),422);
    await check(edited,office,true);
    assert.equal(await field('email').inputValue(),'change@example.invalid');
    const profile=await page.context().newPage();
    // Links saved before the split still open the correct section.
    await profile.goto(origin+'/profile#notifications');
    await profile.waitForURL(url=>url.pathname==='/profile/notifications');
    assert.equal(await profile.locator('#notifications [name=email]').inputValue(),'buyer+test@example.invalid');
    await profile.goto(origin+'/profile#street');
    await profile.waitForURL(url=>url.pathname==='/profile/addresses');
    assert.doesNotMatch(await profile.locator('#street').innerText(),/Офис на Новой/);
    await profile.close();
    await fee('75');
    await press(form.locator('.df-submit'));
    await page.waitForURL(origin+'/purchases',{timeout:20000});
    await page.goto(origin+'/profile/notifications');
    assert.equal(await contact.inputValue(),'change@example.invalid');
    await page.goto(origin+'/profile/addresses');
    assert.equal(await rows.count(),2);
    assert.equal(await rows.last().locator('[name=id]').inputValue(),office);
    assert.match(await rows.last().innerText(),/Офис на Новой/);
    await page.goto(origin+'/catalog?kind='+role);
    await press(page.locator('[data-item="3"] .dc-add button'));
    await page.locator('[data-item="3"] .dc-step').waitFor();
    await page.goto(checkout);
    await field('email').fill('new@example.invalid');
    await change(office);
    await check(edited,office,true);
    await change(home);
    const key=await field('key').inputValue();
    const remove=form.locator('[data-address-delete]');
    page.once('dialog',d=>d.dismiss());
    await press(remove);
    await check(first,home,true);
    page.once('dialog',d=>d.accept());
    const [deletion]=await Promise.all([
      page.waitForResponse(r=>r.url()===origin+'/profile'&&r.request().method()==='POST'),press(remove)
    ]);
    assert.ok(deletion.ok()&&!deletion.request().isNavigationRequest());
    await choices.locator('[name=addr][value="'+home+'"]').waitFor({state:'detached'});
    assert.equal(page.url(),checkout);
    assert.equal(await field('key').inputValue(),key);
    assert.equal(await field('email').inputValue(),'new@example.invalid');
    await fee('75');
    await check({...second,flat:'55',intercom:'81374'},office);
    await choose('new');
    await line.fill('Казань, ул. Мира, 12, кв. 31, подъезд 1, этаж 3, домофон 73517');
    await line.press('Enter');
    await fee('125.25');
    await check(first,'new');
    assert.doesNotMatch(requests.join(' '),/73517|66824|81374|56239|intercom|flat|entrance|floor|email|example.invalid|addr_note|addr_label/);
    await press(form.locator('.df-submit'));
    await page.waitForURL(origin+'/purchases',{timeout:20000});
    await page.goto(origin+'/profile/notifications');
    assert.equal(await contact.inputValue(),'new@example.invalid');
    await page.goto(origin+'/profile/addresses');
    assert.equal(await rows.count(),2);
    assert.match(await rows.first().textContent(),/Офис на Новой.*Основной/);
    await action(rows.last(),'edit');
    for(const [key,v] of Object.entries(first))assert.equal(await edit.locator('[name='+key+']').inputValue(),v);
    await action(edit,'cancel');
    await action(rows.last(),'confirm');
    await action(book,'delete');
    assert.equal(await rows.count(),1);
    await page.goto(origin+'/catalog?kind='+role);
    await press(page.locator('[data-item="3"] .dc-add button'));
    await page.locator('[data-item="3"] .dc-step').waitFor();
    await page.goto(checkout);
    await change(office);
    page.once('dialog',d=>d.accept());
    await press(remove);
    await form.getByRole('button',{name:'Добавить адрес',exact:true}).waitFor();
    assert.ok(await line.isHidden());
    assert.ok(await form.locator('.df-new-address').isHidden());
    assert.equal(await field('street').inputValue(),'');
    await press(form.locator('#df-add-address'));
    await line.waitFor();
    assert.deepEqual(errors,[]);
  });
});

test('Сроки годности в карточке покупателя меняются вместе с фасовкой и городом, без выбора серии',async t=>{
  const days=['2030-01-12','2030-02-03','2030-05-15','2030-06-17','2030-07-09'];
  const {login,origin}=await shop(t,undefined,(ids,store)=>new Map(
    ids.filter(id=>id===1).map(id=>[id,store==='СПБ'?['2031-11-20']:days])));
  for(const role of ['owner','breeder'])for(const mobile of [true,false])await t.test(
    role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
      const {page,press,errors}=await login(t,role,mobile);
      assert.equal(await page.locator('.dc-expiry').count(),0);
      await page.goto(origin+'/catalog?id=1');
      const info=page.locator('.dc-pane:not([hidden]) .dc-expiry');
      await info.getByRole('heading',{name:'Сроки годности'}).waitFor();
      const note='Даты указаны для справки. Выбрать срок годности при заказе пока нельзя.';
      await info.getByText(note,{exact:true}).waitFor();
      assert.deepEqual(await info.locator('time').allTextContents(),days.map(day=>'до '+day.split('-').reverse().join('.')));
      assert.equal(await info.locator('button, input, select, [role=button], a').count(),0);
      const fits=()=>page.evaluate(()=>{
        const box=document.querySelector('.dc-pane:not([hidden]) .dc-expiry');
        const r=box.getBoundingClientRect();
        return document.documentElement.scrollWidth<=innerWidth&&r.width>0&&r.left>=0&&r.right<=innerWidth+1&&
          [...box.querySelectorAll('time')].every(el=>el.getBoundingClientRect().right<=r.right+1);
      });
      assert.ok(await fits());
      await press(page.locator('[data-pack="2"]'));
      await page.locator('.dc-detail[data-product="2"]').waitFor();
      assert.equal(await info.count(),0);
      assert.equal(await page.getByText(note,{exact:true}).isVisible(),false);
      await press(page.locator('[data-pack="1"]'));
      await page.locator('.dc-detail[data-product="1"]').waitFor();
      await page.locator('.shop-city select').selectOption('СПБ');
      await info.getByText('до 20.11.2031').waitFor();
      assert.ok(await info.getByText(note,{exact:true}).isVisible());
      assert.equal(await info.locator('time').count(),1);
      assert.ok(await fits());
      await press(page.locator('.dc-pane:not([hidden]) .dc-add button'));
      await page.locator('.dc-pane:not([hidden]) .dc-step').waitFor();
      assert.equal(await info.locator('time').count(),1);
      assert.deepEqual(errors,[]);
    });
});

test('Другой получатель, смена города и вторая вкладка не меняют домашний адрес покупателя',async t=>{
  const {login,origin}=await shop(t);
  for(const role of ['owner','breeder'])for(const mobile of [true,false])await t.test(
    role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
    const {page,press,errors}=await login(t,role,mobile);
    await press(page.locator('[data-item="1"] .dc-add button'));
    await page.locator('[data-item="1"] .dc-step').waitFor();
    await page.goto(origin+'/checkout');
    const form=page.locator('form.df[data-shop]'),field=name=>form.locator('[name='+name+']');
    const change=async(id,city)=>{
      await page.locator('.shop-city select').selectOption(id);
      await page.getByRole('status').filter({hasText:city+' · Остатки обновлены'}).waitFor();
    };
    await change('СПБ','Санкт-Петербург');
    assert.equal(await field('city').inputValue(),'Санкт-Петербург');
    await press(form.locator('#df-add-address'));
    await field('city').fill('Пушкин');
    await change('Варшавка','Москва');
    assert.equal(await field('city').inputValue(),'Пушкин');
    assert.match(await form.innerText(),/В адресе указан другой населённый пункт/);
    await field('city').fill('Москва');
    await field('city').blur();
    assert.doesNotMatch(await form.innerText(),/В адресе указан другой населённый пункт/);
    await page.goto(origin+'/profile/addresses');
    const profile=page.locator('#street'),editor=profile.locator('.ll-address-edit');
    await press(profile.locator('.ll-address-add summary'));
    const home={label:'Дом',city:'Москва',street:'ул. Новая, 5',flat:'1',intercom:'005'};
    for(const [k,v] of Object.entries(home))await editor.locator('[name='+k+']').fill(v);
    await Promise.all([page.waitForNavigation(),press(editor.locator('[value=address-create]'))]);
    const id=await profile.locator('.ll-address [name=id]').inputValue();
    await page.goto(origin+'/checkout');
    assert.equal(await form.locator('[name=addr]:checked').inputValue(),id);
    await press(form.locator('label:has([name=who])'));
    await field('r_name').fill('Тестовый получатель');
    await field('r_phone').fill('89000000002');
    await field('email').fill('buyer@example.invalid');
    await field('comment').fill('Позвоните перед выездом');
    const method=m=>press(form.locator('label:has([name=method][value='+m+'])'));
    const values=()=>form.evaluate(f=>Object.fromEntries(new FormData(f)));
    await method('pickup');
    assert.equal((await values()).street,undefined);
    await method('delivery');
    const data=await values();
    for(const [k,v] of Object.entries({addr:id,street:home.street,flat:home.flat,intercom:home.intercom,
      who:'other',r_name:'Тестовый получатель',r_phone:'+7 (900) 000-00-02'}))assert.equal(data[k],v,k);
    await press(form.locator('[data-edit-address]'));
    await field('flat').fill('12');
    await field('addr_note').fill('Только получателю');
    const other=await page.context().newPage();
    await other.goto(origin+'/checkout');
    assert.equal(await other.locator('form.df [name=key]').inputValue(),data.key);
    assert.equal(await other.locator('form.df [name=comment]').inputValue(),'');
    assert.equal(await other.locator('form.df [name=r_name]').inputValue(),'');
    await other.close();
    await page.bringToFront();
    const [order]=await Promise.all([page.waitForResponse(r=>r.url()===origin+'/checkout'&&r.request().method()==='POST',{timeout:20000}),
      press(form.locator('.df-submit'))]);
    assert.equal(order.status(),303);
    const sent=new URLSearchParams(order.request().postData());
    for(const [k,v] of Object.entries({email:data.email,comment:data.comment,r_name:data.r_name,r_phone:data.r_phone,
      street:home.street,flat:'12',intercom:home.intercom,addr_note:'Только получателю'}))assert.equal(sent.get(k),v,k);
    await page.waitForURL(origin+'/purchases');
    await page.goto(origin+'/profile/addresses');
    assert.equal(await profile.locator('.ll-address').count(),1);
    await Promise.all([page.waitForNavigation(),press(profile.locator('[value=address-edit]'))]);
    for(const [k,v] of Object.entries({...home,note:''}))assert.equal(await editor.locator('[name='+k+']').inputValue(),v,k);
    assert.doesNotMatch(await page.locator('body').innerText(),/Тестовый получатель|Только получателю/);
    assert.deepEqual(errors,[]);
  });
});

test('Скидки в каталоге, карточке и корзине. Проверка цены при остановке',async t=>{
  const {login,origin,store}=await shop(t);
  const campaign={id:randomUUID(),name:'Весенняя акция',start:Date.parse('2020-03-03T12:34+03:00'),
    end:Date.parse('2099-09-09T16:30+03:00'),roles:['owner'],channels:['shop'],
    percent:17,items:[{id:3,sku:'FOOD-3',pack:'10 кг'}]};
  for(const [role,mobile] of [['owner',true],['breeder',false],['owner',false]])await t.test(
    role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
      store.profiles.set('catalog/discounts/v1',{revision:1,campaigns:[{...campaign,id:randomUUID(),percent:10,flag:'red'},campaign]});
      const {page,press,errors}=await login(t,role,mobile);
      const card=page.locator('[data-item="3"] .dc-cost');
      if(role==='breeder'){
        assert.equal(await page.locator('.dc-saving').count(),0);
        assert.equal(await money(card.locator('strong')),'300₽');
        return;
      }
      assert.equal(await money(card.locator('strong')),'249₽');
      assert.equal(await money(card.locator('del')),'300₽');
      assert.equal(await page.locator('[data-item="3"] .dc-saving').count(),0);
      assert.equal(await card.locator('.dc-saving').count(),0);
      await page.goto(origin+'/catalog?flag=yellow');
      const tile=page.locator('.dc-grid [data-item="3"]');
      const heart=tile.locator('.dc-favorite button');
      if(await heart.getAttribute('aria-pressed')==='false')await press(heart);
      await tile.locator('.dc-favorite [name="favoriteState"][value="0"]').waitFor({state:'attached'});
      assert.equal(await tile.locator('.dc-saving').count(),0);
      assert.equal(await money(tile.locator('del')),'300₽');
      await press(page.locator('.ll-nav [data-section=favorites]'));
      await page.waitForURL(origin+'/favorites');
      await page.locator('.dc-saved [data-item="3"]').waitFor();
      assert.equal(await tile.locator('.dc-saving').count(),0);
      assert.equal(await money(tile.locator('del')),'300₽');
      await press(tile.locator('h2 a'));
      await page.locator('.dc-detail').waitFor();
      const pane=page.locator('.dc-pane:not([hidden])');
      const info=await pane.locator('.dc-promotion').innerText();
      assert.match(info,/Скидка 17% · Весенняя акция/);
      assert.match(info,/03.03.2020, 12:34 до 09.09.2099, 16:30 МСК/);
      assert.equal(await money(pane.locator('.dc-cost del')),'300₽');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await press(pane.locator('.dc-add button'));
      await pane.locator('.dc-step').waitFor();
      await page.goto(origin+'/cart');
      await totals(page,1,249);
      assert.equal(await money(page.locator('del')),'300₽');
      assert.equal(await money(page.locator('.shop-lines .dc-saving')),'−17%');
      await press(page.locator('.shop-buy'));
      await page.locator('form.df[data-shop]').waitFor();
      await totals(page,1,249);
      await press(page.locator('.shop-composition summary'));
      assert.equal(await money(page.locator('.shop-summary del')),'300₽');
      assert.equal(await money(page.locator('.shop-summary .dc-saving')),'−17%');
      store.profiles.set('catalog/discounts/v1',{revision:2,campaigns:[{...campaign,stoppedAt:Date.now()}]});
      await page.goto(origin+'/cart');
      assert.equal(await money(page.locator('.shop-bar strong')),'300₽');
      assert.equal(await page.locator('.shop-buy').count(),0);
      await press(page.getByRole('button',{name:'Принять новые цены'}));
      await page.locator('.shop-buy').waitFor();
      await totals(page,1,300);
      assert.deepEqual(errors,[]);
    });
});

test('Открытая карточка при изменении скидки показывает актуальный процент и требует подтверждения подорожания',async t=>{
  const {login,origin,store}=await shop(t);
  const campaign={id:randomUUID(),name:'Проверка цены',start:Date.parse('2020-01-01'),
    end:Date.parse('2099-01-01'),roles:['owner','breeder'],channels:['shop'],
    items:[{id:3,sku:'FOOD-3',pack:'10 кг'}]};
  let revision=1;
  const sale=percent=>store.profiles.set('catalog/discounts/v1',{revision:revision++,campaigns:percent?[{...campaign,percent}]:[]});
  for(const role of ['owner','breeder'])for(const mobile of [false,true])await t.test(
    role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
      sale(20);
      const {page,press,errors}=await login(t,role,mobile);
      const pane=page.locator('[data-item="3"]');
      await page.goto(origin+'/catalog?kind='+role+'&id=3');
      assert.equal(await money(pane.locator('.dc-cost strong')),'240₽');
      assert.match(await pane.locator('.dc-promotion').innerText(),/Скидка 20%/);
      sale(0);
      await press(pane.locator('.dc-add button'));
      await pane.locator('.dc-changed').waitFor();
      assert.equal(await money(pane.locator('.dc-cost strong')),'300₽');
      assert.equal(await pane.locator('del,.dc-saving,.dc-promotion').count(),0);
      await press(pane.locator('.dc-changed'));
      await page.waitForURL(origin+'/cart');
      assert.equal(await page.locator('.shop-buy').count(),0);
      await press(page.getByRole('button',{name:'Принять новые цены'}));
      await page.locator('.shop-buy').waitFor();
      sale(20);
      await page.reload();
      await press(page.getByRole('button',{name:'Принять новые цены'}));
      await page.locator('.shop-buy').waitFor();
      sale(10);
      await page.reload();
      assert.equal(await money(page.locator('#line-3 del')),'300₽');
      assert.equal(await money(page.locator('#line-3 .dc-saving')),'−10%');
      assert.equal(await money(page.locator('.shop-bar strong')),'270₽');
      assert.match(await page.locator('#line-3').innerText(),/Ранее в корзине · 240 ₽/);
      assert.deepEqual(errors,[]);
    });
});

test('Товар без цены в заказе с доставкой. Все позиции переходят к менеджеру для расчёта',async t=>{
  const zones={enabled:true,zones:[{active:true,id:'msk',name:'Пример',warehouse:'Москва',
    include:['Казань'],price:125.25,min:1000,freeFrom:2000,days:[1,4]}]};
  const item={id:5,sku:'34100028',brand:'BOWL WOW',name:'Корм для кошек',pack:'17 кг',unpriced:true,
    cents:0,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};
  const {login,origin}=await shop(t,zones,null,[item]);
  for(const role of ['owner','breeder'])for(const mobile of [false,true])await t.test(
    role+' · '+(mobile?'390 touch':'1440 desktop'),async t=>{
      const {page,press,errors}=await login(t,role,mobile);
      const mixed=role==='owner'?!mobile:mobile;
      if(mixed){
        await press(page.locator('[data-item="3"] .dc-add button'));
        await page.locator('[data-item="3"] .dc-step').waitFor();
      }
      await page.goto(origin+'/catalog?q=34100028');
      const card=page.locator('[data-item="5"]');
      assert.match(await card.locator('.dc-cost').innerText(),/менеджер/);
      await press(card.locator('h2 a'));
      await card.locator('h1').waitFor();
      await press(card.locator('.dc-add button'));
      await card.locator('.dc-step').waitFor();
      await page.goto(origin+'/cart');
      assert.equal(await page.locator('.shop-lines > li').count(),mixed?2:1);
      assert.doesNotMatch(await page.locator('#line-5').innerText(),/0 ₽/);
      await press(page.locator('.shop-buy'));
      const form=page.locator('form[data-shop]');
      await form.waitFor();
      const next=page.waitForResponse(r=>r.url()===origin+'/checkout/quote');
      const line=form.locator('#df-full-address[role=combobox]');
      await press(form.locator('#df-add-address'));
      await line.fill('Казань, ул. Мира, 12');
      await line.press('Enter');
      const {quote}=await (await next).json();
      assert.equal(quote.belowMinimum,true);
      await form.locator('.dc-days [name=suggested_date]:checked').waitFor({state:'attached'});
      assert.match(await form.locator('#df-fee').innerText(),/После расчёта/);
      assert.equal(await money(form.locator('#df-amount')),mixed?'300₽':'Ценауточняется');
      assert.equal(await form.locator('.df-submit').isDisabled(),false);
      await form.locator('select[name=payment]').selectOption('qr_cash');
      const [saved]=await Promise.all([page.waitForResponse(r=>r.url()===origin+'/checkout'&&r.request().method()==='POST'),
        press(form.locator('.df-submit'))]);
      assert.equal(saved.status(),303);
      await page.waitForURL(origin+'/purchases');
      const amount=page.locator('li.sl-orders .sl-price');
      assert.match(await amount.innerText(),mixed?/Товары с ценой/:/Цена уточняется/);
      await press(page.locator('.sl-target'));
      assert.match(await page.locator('.products').innerText(),/Цену назначит менеджер/);
      assert.match(await page.locator('.oc-total').innerText(),mixed?/Товары с ценой/:/Цена уточняется/);
      assert.deepEqual(errors,[]);
    });
});

test('Подсказки в каталоге и кабинете · товар по названию, бренду и артикулу можно выбрать',async t=>{
  const item={id:5,sku:'231282',brand:'KLATZ!',name:'Корм для собак с говядиной',pack:'850 г',
    cents:14700,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};
  const {login,origin}=await shop(t,undefined,undefined,[],[item]);
  for(const mobile of [true,false])for(const path of ['/catalog','/account'])await t.test(
    (mobile?'Телефон':'ПК')+' · '+path,async t=>{
      const {page,press,errors}=await login(t,mobile?'owner':'breeder',mobile);
      const input=page.locator('.dc-search [name=q]');
      const menu=page.locator('#dc-suggestions');
      const card=menu.locator('[role=option][href*="id=5"]');
      for(const q of ['корм','KLATZ','231282']){
        if(q===item.sku){
          // The SSR input accepts text before its deferred script arrives.
          const gate=Promise.withResolvers();
          await page.route(/\/(catalogClient|shopCityClient)\.js/,async route=>{
            await gate.promise;
            await route.continue();
          },{times:1});
          try{
            await page.goto(origin+path,{waitUntil:'commit'});
            await input.fill(q);
          }finally{gate.resolve()}
        }else{
          await page.goto(origin+path);
          await press(input);
          if(mobile&&path==='/catalog'&&q==='корм'){
            // Android keyboards can keep composing until the next word.
            await input.evaluate((el,value)=>{
              el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
              el.value=value;
              el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,inputType:'insertCompositionText',data:value}));
            },q);
            await page.waitForTimeout(300);
          }else await input.pressSequentially(q,{delay:38});
        }
        await card.waitFor({state:'visible'});
        assert.equal(await input.getAttribute('aria-expanded'),'true',q);
        assert.equal(await input.getAttribute('aria-controls'),'dc-suggestions',q);
        await press(card);
        await page.locator('.dc-detail[data-product="5"]').waitFor();
        assert.match(await page.locator('.dc-detail').innerText(),/231282/);
      }
      assert.deepEqual(errors,[]);
    });

  for(const mobile of [true,false])await t.test('Возврат из карточки во время ввода · '+
    (mobile?'телефон, запрос в пути':'ПК, подсказки уже получены'),async t=>{
    const {page,press,errors}=await login(t,'owner',mobile);
    const input=page.locator('.dc-search [name=q]');
    const menu=page.locator('#dc-suggestions');
    await input.fill('Шампунь');
    await press(menu.locator('[role=option][href*="id=4"]'));
    await page.locator('.dc-detail[data-product="4"]').waitFor();
    const gate=Promise.withResolvers();
    const list=req=>req.headers()['x-ll-catalog']==='list';
    const card=menu.locator('[role=option][href*="id=5"]');
    let selected,requests=0;
    await page.route('**/catalog?**',async route=>{
      const req=route.request();
      if(list(req))await gate.promise;
      if(req.headers()['x-ll-catalog']==='suggest'&&new URL(req.url()).searchParams.get('q')==='KLATZ')requests++;
      await route.continue();
    });
    try{
      // Mobile only shows «К результатам» here. «Каталог» is in its bottom bar.
      const back=page.locator('.dc-crumbs').getByRole('link',{name:mobile?'К результатам':'Каталог',exact:true});
      await Promise.all([page.waitForRequest(list),press(back)]);
      await input.fill('KLATZ');
      if(!mobile){
        await card.waitFor();
        await input.press('ArrowDown');
        selected=await menu.locator('[aria-selected=true]').getAttribute('id');
      }
      await input.evaluate(el=>el.setSelectionRange(2,4));
    }finally{gate.resolve()}
    await page.locator('.dc-grid').waitFor();
    assert.deepEqual(await input.evaluate(el=>[el.value,el===document.activeElement,el.selectionStart,el.selectionEnd]),
      ['KLATZ',true,2,4]);
    if(!mobile){
      assert.ok(await card.isVisible(),'Уже открытые подсказки остаются видны');
      assert.equal(await input.getAttribute('aria-activedescendant'),selected);
    }
    await card.waitFor();
    await press(card);
    await page.locator('.dc-detail[data-product="5"]').waitFor();
    assert.equal(requests,1,'Переход не запускает повторный поиск по тому же запросу');
    assert.deepEqual(errors,[]);
  });
});

test('Подсказки · ожидание, отмена, сбой и очистка в общей строке поиска',async t=>{
  const {login,origin}=await shop(t);
  for(const mobile of [true,false])await t.test(mobile?'Каталог на телефоне':'Кабинет на ПК',async t=>{
    const {page,press,errors}=await login(t,mobile?'owner':'breeder',mobile);
    if(!mobile)await page.goto(origin+'/account');
    const input=page.locator('.dc-search [name=q]');
    const menu=page.locator('#dc-suggestions');
    const gate=Promise.withResolvers(), requests=[];
    await page.route('**/catalog?**',async route=>{
      const req=route.request();
      if(req.headers()['x-ll-catalog']!=='suggest')return route.continue();
      const term=new URL(req.url()).searchParams.get('q');
      requests.push(term);
      if(term==='Ко')await gate.promise;
      if(term==='Ша')return route.fulfill({status:503,body:'unavailable'});
      return route.continue();
    });
    assert.equal(await page.locator('#dc-status').count(),1);
    assert.ok(await page.locator('#dc-status').isHidden());
    await input.fill('К');
    await menu.getByText('Введите ещё один символ',{exact:false}).waitFor();
    try{
      await input.fill('Ко');
      await menu.getByText('Ищем товары…').waitFor();
      await input.press('Escape');
      await menu.waitFor({state:'hidden'});
      assert.equal(await input.inputValue(),'Ко');
      assert.equal(await input.getAttribute('aria-expanded'),'false');
    }finally{gate.resolve()}
    await input.fill('Ша');
    await menu.getByText('Не удалось загрузить подсказки',{exact:false}).waitFor();
    await input.fill('Шампунь');
    await menu.locator('[role=option][href*="id=4"]').waitFor();
    await input.press('ArrowDown');
    assert.ok(await input.getAttribute('aria-activedescendant'));
    await press(page.locator('.dc-clear'));
    await menu.waitFor({state:'hidden'});
    assert.equal(await menu.locator('[role=option]').count(),0);
    assert.equal(await input.getAttribute('aria-activedescendant'),null);
    assert.equal(await input.inputValue(),'');
    assert.ok(await input.evaluate(el=>el===document.activeElement));
    assert.deepEqual(requests,['Ко','Ша','Шампунь']);
    assert.deepEqual(errors,[]);
  });
});

test('Каталог и кабинет · смена страницы, отмена устаревшей подсказки и управление с клавиатуры',async t=>{
  const {login,origin}=await shop(t);
  for(const [role,mobile] of [['owner',true],['breeder',false]]){
    const {page,press,errors}=await login(t,role,mobile);
    const input=page.locator('.dc-search [name=q]');
    await page.emulateMedia({reducedMotion:'no-preference'});
    const searches=[];
    const hold=Promise.withResolvers();
    const pending=page.waitForRequest(req=>req.headers()['x-ll-catalog']==='suggest' &&
      new URL(req.url()).searchParams.get('q')==='Корм');
    await page.route('**/catalog?**',async route=>{
      const req=route.request();
      if(req.headers()['x-ll-catalog']!=='suggest')return route.continue();
      const q=new URL(req.url()).searchParams.get('q');
      searches.push(q);
      if(q==='Корм')await hold.promise;
      await route.continue();
    });
    await input.fill('Корм');
    await pending;
    await input.fill('Шампунь');
    await page.locator('#dc-suggestions a[href*="id=4"]').waitFor();
    hold.resolve();
    await input.press('ArrowUp');
    await input.press('ArrowUp');
    const option=page.locator('#dc-suggestions [aria-selected=true]');
    assert.equal(await input.getAttribute('aria-activedescendant'),await option.getAttribute('id'));
    assert.match(await option.getAttribute('href'),/id=4/);
    await input.press('Enter');
    const detail=page.locator('.dc-detail[data-product="4"]');
    await detail.waitFor();
    assert.deepEqual(searches,['Корм','Шампунь']);
    assert.equal(await detail.evaluate(el=>getComputedStyle(el).animationName),'ll-arrive');
    assert.equal(await page.evaluate(()=>document.activeElement.tagName),'H1');
    await press(page.locator('.dc-back'));
    const list=page.locator('.dc-main');
    await list.waitFor();
    assert.equal(await list.evaluate(el=>getComputedStyle(el).animationName),'ll-arrive');
    const header=page.locator('.ll-head');
    const animation=()=>page.locator('main').evaluate(el=>getComputedStyle(el).animationName);
    await press(header.locator('.ll-nav a[href="/account"]'));
    await page.waitForURL(origin+'/account');
    assert.equal(await animation(),'ll-arrive');
    assert.equal(await page.locator('script[src^="/uiRuntime.js"]').count(),1);
    assert.equal(await page.locator('script[src^="/catalogClient.js"]').count(),0);
    await page.emulateMedia({reducedMotion:'reduce'});
    await press(header.locator('a[href="/cart"]'));
    await page.waitForURL(origin+'/cart');
    assert.equal(await animation(),'none');
    assert.equal(await page.locator('script[src^="/uiRuntime.js"]').count(),1);
    assert.deepEqual(errors,[]);
  }
});

test('Смена города в другой вкладке · предупреждение не перекрывает поиск, разные остатки не смешиваются',async t=>{
  const {login,origin}=await shop(t);
  for(const [role,mobile] of [['owner',true],['breeder',false]]){
    const {page,press,errors}=await login(t,role,mobile);
    const row=page.locator('.dc-buyer-row');
    const before=await row.getAttribute('data-warehouse');
    const other=await page.context().newPage();
    await other.goto(origin+'/catalog');
    const after=before==='СПБ'?'Варшавка':'СПБ';
    let posts=0;
    other.on('request',r=>{if(r.method()==='POST'&&r.url()===origin+'/shop-city')posts++});
    await Promise.all([other.waitForNavigation(),other.locator('.shop-city select').selectOption(after)]);
    assert.equal(await other.locator('.dc-buyer-row').getAttribute('data-warehouse'),after);
    assert.equal(posts,1);
    await other.close();
    await page.bringToFront();
    const search=page.locator('.dc-search [name=q]');
    await search.fill('Корм');
    const notice=page.locator('.dc-status').filter({hasText:'Город заказа изменился'});
    await notice.waitFor();
    assert.equal(await page.locator('#dc-suggestions').isVisible(),false);
    const query=page.waitForResponse(r=>r.request().headers()['x-ll-catalog']==='list');
    await press(page.locator('.dc-search [type=submit]'));
    await query;
    await notice.waitFor();
    assert.equal(await row.getAttribute('data-warehouse'),before);
    assert.equal(await page.locator('.dc-grid [data-item="4"]').count(),1);
    await page.reload();
    assert.equal(await row.getAttribute('data-warehouse'),after);
    await search.fill('Шампунь');
    await page.locator('#dc-suggestions a[href*="id=4"]').waitFor();
    assert.deepEqual(errors,[]);
  }
});
