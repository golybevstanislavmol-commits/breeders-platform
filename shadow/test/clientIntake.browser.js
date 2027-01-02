'use strict';

// Optional regression: node --test test/clientIntake.browser.js
// The HTTP server, database, queue and checkout are local. SMSC requests
// go to an in-memory inbox. Chromium only has access to loopback.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {openMemory}=require('../v2Memory.cts');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');
const {base}=require('../v2Checkout.cts');

const phone=n=>'+7900000'+String(n).padStart(4,'0');
const warehouse='Варшавка';
const product={id:32,sku:'22111111',cents:30015,name:'Корм',brand:'BOWL WOW',pack:'17 кг',
  active:true,linked:true,priced:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};

async function fixture(t){
  const db=await openMemory();
  const key=randomBytes(32).toString('base64url'),store=openStore(':memory:',key);
  let browser,server;
  t.after(async()=>{
    await browser?.close();
    server?.closeAllConnections();
    server?.close();
    store.close();
    await db.close();
  });
  // Configuration is validated as for V2; all connections use the injected
  // in-memory DB. PGlite has one client so transactions must be serialized.
  const url='postgresql://test:unused@postgres-gegq.railway.internal:5432/ligalap_v2';
  const env={SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_MODE:'mirror',SHADOW_PHONE:phone(1),
    SHADOW_KEY:key,V2_SMSC_LOGIN:'local',V2_SMSC_PASSWORD:randomUUID(),V2_SMSC_SENDER:'LigaLap',
    V2_ORDER_MODE:'prepared',SHADOW_PICKUP_WAREHOUSES:JSON.stringify({[warehouse]:randomUUID()})};
  const sms=[];
  async function smsRequest(url,{method,body}){
    const fields=new URLSearchParams(body);
    sms.push({url:String(url),method,phone:fields.get('phones'),sender:fields.get('sender'),text:fields.get('mes')});
    return Response.json({cnt:1,id:sms.length});
  }
  let tail=Promise.resolve();
  const connect=fn=>{
    const job=tail.then(()=>fn(db));
    tail=job.catch(()=>{});
    return job;
  };
  const read=fn=>connect(async local=>{
    await local.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog');
    try{return await fn(local)}finally{await local.exec('ROLLBACK')}
  });
  const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4);
  const manager={name:'Сотрудник отдела',id:2,revision:1,value:'2:1'};
  const point={point:warehouse,city:'Москва',address:'Пример, 1',hours:'9–18',note:''};
  await db.exec('CREATE SCHEMA v2');
  await require('../v2Ledger.cts').install(db);
  for(const [id,role,name] of [[2,'manager',manager.name],[3,'lead_manager','Руководитель отдела'],
      [4,'manager','Замещающий сотрудник'],[5,'breeder','Другой покупатель']]){
    await db.query(`INSERT INTO users(id,phone,name,role,password_hash,referral_code)
      VALUES($1,$2,$3,$4,$5,$6)`,[id,phone(id),name,role,hash,'ref'+id]);
    if(id!==5)await db.query('INSERT INTO ut_managers(uid,manager_ref,label) VALUES($1,$2,$3)',[id,randomUUID(),name]);
  }
  await db.exec(`INSERT INTO orders(id,user_id,items,address,total,details) VALUES
    (100,5,'[]','',100,'{"kind":"owner"}')`);
  await db.query("INSERT INTO settings(key,value) VALUES('checkout',$1)",[JSON.stringify({
    courier:true,courier_price:250,pickup:true,pickup_locations:[{...point,enabled:true}]})]);
  await db.query("INSERT INTO settings(key,value) VALUES('sms_templates',$1)",
    [JSON.stringify({register:'ЛигаЛап. Регистрация {code}',recover:'ЛигаЛап. Вход {code}'})]);
  const p=product;
  await db.query(`INSERT INTO products(id,sku,name,brand,pack,active,price,onec_ref,onec_pack,onec_units)
    VALUES($1,$2,$3,$4,$5,true,$6,$7,$8,1)`,[p.id,p.sku,p.name,p.brand,p.pack,p.cents/100,p.onec_ref,p.onec_pack]);
  const snapshot=require('../catalog.cts').build({source:'local',readOnly:true,expected:1,rows:[p],excluded:[]},'local',Date.now());
  const history=require('../historySync.cts').create(store,env,{read,direct:{refresh:async report=>report}});
  const orders=await require('../v2Runtime.cts').create(env,{connect,archiveService:history,store,smsRequest});
  await history.refresh();
  assert.equal(history.state(),'ready');
  assert.equal(orders.health().enabled,false);
  const liveAccess=require('../liveAccess.cts').create(env,{read});
  const stock=new Map([[p.id,{[warehouse]:3}]]);
  // Only warehouse availability is synthetic. Customer lookup, current
  // prices, phone conflict checks and shipping use the normal form handlers.
  const desk={
    buyers:require('../deskBuyers.cts').create(read,history,true),
    terms:require('../deskTerms.mts').create(read,env),
    warehouses:[{id:warehouse,name:'Москва'}],
    async options(){return {warehouses:this.warehouses,managers:[manager],pickup:[point]}},
    stocks:async()=>stock,
    inventory:async()=>({items:[{id:p.id,sku:p.sku,store_stock:stock.get(p.id),stockOnly:true,stock:3,limit:3,units:1,series:[]}]}),
    async validate({orderWarehouse,order_manager,items}){
      assert.equal(order_manager,manager.value);
      assert.equal(orderWarehouse,warehouse);
      assert.equal(items[0].sku,p.sku);
      return {orderWarehouse,manager,items};
    }
  };
  server=web({store,desk,history,orders,liveAccess,catalog:()=>snapshot,status:store.status,
    access:{login:async()=>null,current:async()=>false},suggest:async()=>({choices:[]})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  const errors=[];
  async function page(width){
    const mobile=width<700;
    const active=await browser.newPage({baseURL:origin,viewport:{width,height:mobile?844:900},
      isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
    active.setDefaultTimeout(10000);
    await active.route('**/*',route=>{
      if(new URL(route.request().url()).origin===origin)return route.continue();
      errors.push('Неожиданный внешний запрос');
      return route.abort();
    });
    active.on('pageerror',error=>errors.push(error.message));
    active.on('response',response=>{
      if(response.status()>=500)errors.push(new URL(response.url()).pathname+' '+response.status());
    });
    return active;
  }
  return {page,password,history,store,errors,sms,one:async(sql,args)=>connect(async db=>(await db.query(sql,args)).rows[0])};
}

async function fits(page){
  await page.evaluate(()=>document.fonts.ready);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),
    'Страница шире экрана '+new URL(page.url()).pathname+' '+page.viewportSize().width);
}
async function saveConsultation(page,card){
  const result=card.locator('select[name=result]');
  await result.selectOption('consulted');
  await fits(page);
  const {available,needed,label}=await result.evaluate(select=>{
    // Measure the option with Chromium's native arrow, padding and the loaded font.
    const probe=select.cloneNode(false);
    probe.style.cssText='position:fixed;visibility:hidden;width:max-content;max-width:none';
    const option=select.selectedOptions[0];
    probe.append(option.cloneNode(true));
    select.after(probe);
    const needed=probe.offsetWidth;
    probe.remove();
    return {available:select.offsetWidth,needed,label:option.text};
  });
  assert.ok(needed<=available,`«${label}» требует ${needed} px, доступно ${available} px`);
  await card.locator('[name=note]').fill('Обсудили условия заказа');
  await navigate(page,card.locator('button[value=result]'));
  assert.equal(await card.locator('.st-title .tag').textContent(),label);
  assert.ok((await card.locator('.st-event').last().textContent()).includes(label));
}
async function navigate(page,selector,status=200){
  const control=typeof selector==='string'?page.locator(selector):selector;
  const [response]=await Promise.all([page.waitForNavigation(),control.click()]);
  assert.equal(response.status(),status,'Переход '+new URL(response.url()).pathname);
}
async function login(page,number,password,status=200,destination='/account'){
  await page.goto('/login');
  await page.locator('form[action="/login"] [name=phone]').fill(number);
  await page.locator('form[action="/login"] [name=password]').fill(password);
  await navigate(page,'form[action="/login"] button',status);
  assert.equal(new URL(page.url()).pathname,status===200?destination:'/login');
}

async function openBuyerAccount(page){
  await page.locator('.dc-grid').waitFor();
  await navigate(page,'.ll-nav a[href="/account"]');
  assert.equal(new URL(page.url()).pathname,'/account');
}

// Seed both an imported login and a staff-created profile. Their confirmed
// purchases are real rows in the in-memory ledger, with no dispatch jobs.
async function accessCustomers(one,width,password){
  const existing=width===390?2000:3000,guest=existing+1,pending=existing+2,disputed=existing+3,fresh=existing+4;
  const hash=require('bcryptjs').hashSync(password,4);
  await one(`INSERT INTO public.users(id,phone,name,role,password_hash,referral_code)
    VALUES($1,$2,'Действующий клиент','breeder',$3,$4)`,[existing,phone(existing),hash,'ref'+existing]);
  await one('INSERT INTO public.verified_phones(uid,phone,main) VALUES($1,$2,true)',[existing,phone(existing)]);
  await one(`INSERT INTO v2.desk_clients(id,phone,name,city,kennel,kind,manager,actor,creation_key)
    VALUES($1,$2,'Клиент отдела','Москва','','owner',2,2,gen_random_uuid())`,[guest,phone(guest)]);
  await one(`INSERT INTO public.iam_identity_cases(phone,reason) VALUES($1,'dispute')`,[phone(disputed)]);
  await one(`INSERT INTO v2.client_accounts(id,phone,password_hash,name,city,kennel,kind)
    VALUES($1,$2,'!','Ожидает проверки','Москва','','owner')`,[pending,phone(pending)]);
  await one(`INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,phone,name,city,kennel,
      kind,breeds,pet,email,verified_at,status)
    SELECT gen_random_uuid(),id,epoch,'signup/'||id||'/'||epoch,phone,name,city,kennel,kind,
      'Бигль','dog','',now(),'pending' FROM v2.client_accounts WHERE id=$1`,[pending]);
  const keys=new Map();
  for(const [id,kind] of [[existing,'breeder'],[guest,'owner']]){
    const key=randomUUID();
    keys.set(id,'/v2/orders/'+key);
    await one(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,acting,
        user_id,kind,items,details,goods_cents,fee_cents,total_cents,status)
      VALUES($1,$2,$3,repeat('a',64),'desk',2,'manager',false,$1,$4,$5,$6,30015,0,30015,'confirmed')`,
      [id,require('../v2Ledger.cts').number(id),key,kind,JSON.stringify([{name:product.name,sku:product.sku,qty:1,unit:30015}]),
        {buyerSubject:'u'+id,buyer_phone:phone(id),kind,method:'delivery',street:'Пример, '+id,payment:'qr_cash'}]);
  }
  return {existing,guest,pending,disputed,fresh,keys};
}

async function smsLogin(page,number,sms,destination){
  await page.goto('/login');
  await navigate(page,'a[href="/access"]');
  await page.locator('form[action="/access"] input[name=phone]').fill(number);
  await fits(page);
  const sent=sms.length;
  await navigate(page,'button[value=sendSms]');
  assert.equal(sms.length,sent+1);
  const message=sms[sent];
  assert.equal(message.phone,number.slice(1));
  const code=message.text.match(/^ЛигаЛап\. Вход (\d{6})$/u)?.[1];
  assert.ok(code,'Используется шаблон СМС для восстановления доступа');
  const otp=page.locator('[name=code][autocomplete=one-time-code]');
  for(const wrong of destination==='/catalog'?[true,false]:[false]){
    assert.equal(new URL(page.url()).pathname,'/access');
    const body=await page.locator('body').innerText();
    assert.ok(!body.includes(code));
    assert.doesNotMatch(body,/Действующий клиент|Клиент отдела|Ожидает проверки|Нужно уточнение/u);
    assert.equal((await page.request.get('/purchases')).status(),403);
    await otp.fill(wrong?'000000':code);
    await navigate(page,'button[value=verifySms]',wrong?400:200);
    if(wrong)assert.equal(await page.locator('form [role=alert]').isVisible(),true);
    await fits(page);
  }
  assert.equal(new URL(page.url()).pathname,destination);
  assert.equal(await otp.count(),0);
  assert.equal(sms.length,sent+1);
}

async function ownPurchase(browser,expected,other){
  assert.equal((await browser.goto('/purchases')).status(),200);
  const links=browser.locator('.sl-shopper .sl-target');
  assert.equal(await links.count(),1);
  assert.equal(await links.getAttribute('href'),expected);
  assert.equal((await browser.request.get(other)).status(),404);
  await fits(browser);
  await navigate(browser,links);
  assert.ok((await browser.locator('body').innerText()).includes(product.name));
  await fits(browser);
}

test('Покупатели V2 в браузере',async t=>{
  const {page,password,history,store,errors,one,sms}=await fixture(t);
  for(const width of [390,1440])await t.test('Анкета сохраняет ранний ввод, маску и последнюю породу без Enter · '+width,async()=>{
    const applicant=await page(width);
    const hold=Promise.withResolvers();
    await applicant.route('**/applicationChoices.js*',async route=>{
      await hold.promise;
      return route.continue();
    },{times:1});
    const city=applicant.locator('#application-city'),breeds=applicant.locator('#application-breeds');
    try {
      await applicant.goto('/application',{waitUntil:'commit'});
      await applicant.locator('[name=kind][value=breeder]').check();
      await applicant.locator('[name=kennel]').fill('Северный луч');
      await applicant.locator('[name=pet][value=dog]').check();
      await breeds.fill('бигл');
      await city.fill('моск');
    } finally {hold.resolve()}
    await applicant.locator('#city-options [role=option]').first().waitFor();
    assert.equal(await city.inputValue(),'моск');
    assert.equal(await breeds.inputValue(),'бигл');
    await city.press('ArrowDown');
    await city.press('Enter');
    assert.equal(await city.inputValue(),'Москва');
    await breeds.focus();
    await applicant.locator('#breeds-options [role=option]').filter({hasText:'Бигль'}).first().click();
    await breeds.fill('Мопс, Пудель, мопс');
    await breeds.fill('Моя порода');
    const submitted=()=>breeds.evaluate(el=>new FormData(el.form).getAll('breeds'));
    assert.deepEqual(await submitted(),['Бигль, Мопс, Пудель, Моя порода']);
    await applicant.locator('[aria-label="Удалить породу Мопс"]').click();
    assert.deepEqual(await submitted(),['Бигль, Пудель, Моя порода']);
    assert.equal(await applicant.locator('[name=kennel]').inputValue(),'Северный луч');
    await applicant.getByRole('button',{name:'Добавить название'}).click();
    await applicant.locator('[name=kennelExtra1]').fill('Южный ветер');
    await applicant.locator('[name=kennelBreeds1][role=combobox]').fill('Мопс, Бигль');
    const extra=()=>breeds.evaluate(el=>{
      const data=new FormData(el.form);
      return [data.get('kennelExtra1'),data.get('kennelBreeds1')];
    });
    await applicant.locator('[name=kind][value=owner]').check();
    assert.deepEqual(await extra(),[null,null]);
    await applicant.locator('[name=kind][value=breeder]').check();
    assert.deepEqual(await extra(),['Южный ветер','Мопс, Бигль']);
    assert.deepEqual(await submitted(),['Бигль, Пудель, Моя порода']);
    const tel=applicant.locator('input[name=phone]');
    await tel.fill('89991234567');
    assert.equal(await tel.inputValue(),'+7 (999) 123-45-67');
    await tel.fill('899912345678');
    assert.equal(await tel.inputValue(),'');
    assert.equal(await tel.evaluate(el=>el.validity.valid),false);
    await tel.fill('89991234567');
    await tel.press('9');
    assert.equal(await tel.inputValue(),'+7 (999) 123-45-67');
    await fits(applicant);
    await applicant.close();
    assert.deepEqual(errors,[]);
  });
  for(const width of [390,1440])await t.test('Менеджер оформляет заказ с ценами новому покупателю · '+width,async()=>{
    const manager=await page(width),sent=sms.length;
    await login(manager,phone(2),password);
    await navigate(manager,'a[href="'+base+'"]:visible');
    const customer=phone(width),name=width===390?'Клиент мобильный':'Клиент настольный';
    const by=selector=>manager.locator(selector);
    await by('#df-client').fill(customer);
    await by('#df-create').click();
    assert.equal((await by('#df-new [name=phone]').inputValue()).replace(/\D/g,''),customer.slice(1));
    const kind=width===390?'owner':'breeder';
    await by('#df-new [name=kind]').selectOption(kind);
    await by('#df-new [name=name]').fill(name);
    await by('[name=orderWarehouse]').selectOption(warehouse);
    assert.ok(await by('[name=street]').isHidden());
    await manager.getByRole('button',{name:'Добавить адрес',exact:true}).click();
    assert.ok(await by('#df-full-address').isVisible());
    assert.ok(await by('#df-add-address').isHidden());
    await by('[name=city]').fill('Москва');
    await by('[name=street]').fill('Пример, 1');
    await by('[name=payment]').selectOption('qr_cash');
    await fits(manager);
    await by('#df-picker-open').click();
    await by('#df-product').fill(product.sku);
    await by('#df-products .df-item').filter({hasText:product.sku}).locator('.df-add').click();
    await by('#df-picker-done').click();
    await by('.df-submit:enabled').waitFor();
    assert.doesNotMatch(await by('form.df').innerText(),/заявк|одобрени/iu);
    assert.equal((await by('#df-amount').innerText()).replace(/\s/g,''),'550,15₽');
    // The first order also boots the isolated in-memory checkout worker.
    // Use the real submit timeout, keeping the 10 s limit for UI actions.
    const wait=manager.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===base+'/new',{timeout:30000});
    await by('.df-submit').click();
    const saved=await wait;
    if(!saved.ok())assert.fail((await saved.json()).error);
    await manager.waitForURL(url=>url.pathname.startsWith(base+'/')&&!url.pathname.endsWith('/new'));
    const record=store.trial(new URL(manager.url()).pathname.split('/').at(-1));
    assert.equal(record.phone,customer);
    assert.equal(record.buyer,name);
    assert.equal(+record.total,550.15);
    const card=await one('SELECT * FROM v2.desk_clients WHERE phone=$1',[customer]);
    assert.equal(card.manager,2);
    assert.equal(card.kind,kind);
    assert.equal(record.details.kind,kind);
    assert.equal(record.buyerSubject,'u'+card.id);
    assert.equal(history.current().cards.get(card.id).name,name);
    const account=history.current().users.get(card.id);
    assert.equal(account.role,kind);
    assert.equal(account.phone,customer);
    assert.ok(!account.guest);
    const decision=()=>one('SELECT id,verified_at FROM v2.client_applications WHERE user_id=$1',[card.id]);
    const prepared=await decision();
    assert.equal(prepared.verified_at,null);
    assert.equal(sms.length,sent);
    await manager.goto(base+'/new');
    await by('#df-client').fill(customer);
    await by('#df-create').click();
    await by('#df-buyer-lookup .df-match').waitFor();
    assert.equal(await by('.df-submit').isVisible(),false);
    await manager.close();
    const buyer=await page(width);
    await smsLogin(buyer,customer,sms,'/catalog');
    await openBuyerAccount(buyer);
    assert.equal(await buyer.locator('.ll-home').getAttribute('data-home'),kind);
    const verified=await decision();
    assert.equal(verified.id,prepared.id);
    assert.ok(verified.verified_at);
    await buyer.close();
    assert.deepEqual(errors,[]);
  });
  for(const width of [390,1440])await t.test('Анкета на сайте, СМС, активация и первый звонок · '+width,async()=>{
    const applicant=await page(width),lead=await page(width),manager=await page(width);
    const mobile=width===390,kind=mobile?'owner':'breeder',assigned=mobile?2:3;
    const customer=phone(width+100),name=mobile?'Владелец мобильный':'Заводчик настольный';
    const secret=randomUUID(),email='member'+width+'@example.org';
    await applicant.goto('/login');
    await navigate(applicant,'a[href="/application"]');
    const form=applicant.locator('form[action="/application"]');
    await form.locator('[name=kind][value='+kind+']').check();
    await form.locator('[name=pet][value=dog]').check();
    const input={phone:customer,name,password:secret,email,
      question:'Как подобрать корм для бигля?',...(!mobile&&{kennel:'Мой питомник'})};
    for(const [field,value] of Object.entries(input))await form.locator('[name='+field+']').fill(value);
    const city=form.locator('[name=city][role=combobox]'),breeds=form.locator('[name=breeds][role=combobox]');
    const select=option=>mobile?option.tap():option.click();
    await city.fill('моск');
    await select(form.locator('#city-options [role=option]').filter({hasText:/^Москва/}).first());
    assert.equal(await city.inputValue(),'Москва');
    await breeds.fill('биг');
    const beagle=form.locator('#breeds-options [role=option]').filter({hasText:'Бигль'}).first();
    if(mobile)await beagle.tap();
    else{
      await beagle.waitFor();
      if(!await breeds.getAttribute('aria-activedescendant'))await breeds.press('ArrowDown');
      await breeds.press('Enter');
    }
    const remove=breed=>form.locator('[aria-label="Удалить породу '+breed+'"]');
    await remove('Бигль').waitFor();
    const custom=mobile?'Своя порода':'Редкая порода';
    const proposed=()=>require('../breedReview.mts').pending(store.profiles).filter(row=>row.name===custom);
    const addCustom=async()=>{
      await breeds.fill(custom);
      await select(form.locator('#breeds-options [role=option]').filter({hasText:'Добавить «'+custom+'»'}));
      await remove(custom).waitFor();
    };
    await addCustom();
    await select(remove(custom));
    assert.equal(await remove(custom).count(),0);
    await addCustom();
    assert.equal(await remove('Бигль').count(),1);
    const kennels=[{name:input.kennel,breeds:'Бигль, '+custom},{name:'Северный луч',breeds:'Мопс, Пудель'}];
    if(kind==='breeder'){
      await select(form.getByRole('button',{name:'Добавить название'}));
      await form.locator('[name=kennelExtra1]').fill(kennels[1].name);
      await form.locator('[name=kennelBreeds1][role=combobox]').fill(kennels[1].breeds);
    }
    const agree=form.locator('[name=consent]');
    assert.equal(await agree.isChecked(),false);
    assert.equal(await form.evaluate(f=>f.checkValidity()),false);
    for(const url of ['/consent','/privacy']){
      const [document]=await Promise.all([applicant.waitForEvent('popup'),form.locator('a[href="'+url+'"]').click()]);
      await document.waitForLoadState();
      assert.equal(new URL(document.url()).pathname,url);
      assert.equal(await document.evaluate(()=>window.opener===null),true);
      assert.ok((await document.locator('#operator').textContent()).includes('9705226010'));
      await fits(document);
      await navigate(document,'.ll-legal-tabs a[href="/privacy/rights"]');
      await fits(document);
      await navigate(document,'.ll-legal-tabs a[href="/consent/kennel"]');
      await fits(document);
      await document.close();
      assert.equal(await agree.isChecked(),false);
      assert.equal(await form.locator('[name=name]').inputValue(),name);
    }
    await form.locator('[name=consent]').check();
    await fits(applicant);
    const sent=sms.length;
    await navigate(applicant,form.locator('button[value=submit]'));
    assert.equal(new URL(applicant.url()).pathname,'/application');
    assert.equal(sms.length,sent+1);
    const message=sms[sent];
    assert.equal(message.url,'https://smsc.ru/sys/send.php');
    assert.equal(message.method,'POST');
    assert.equal(message.phone,customer.slice(1));
    assert.equal(message.sender,'LigaLap');
    const code=message.text.match(/^ЛигаЛап\. Регистрация (\d{6})$/u)?.[1];
    assert.ok(code,'Используется шаблон СМС для регистрации');
    const otp=applicant.locator('[name=code][autocomplete=one-time-code]');
    const verify=applicant.locator('button[value=verifySms]');
    const unregistered=async()=>{
      assert.deepEqual(proposed(),[]);
      assert.equal(await otp.isVisible(),true);
      assert.equal(await one('SELECT 1 FROM v2.client_accounts WHERE phone=$1',[customer]),undefined);
      assert.equal(await one('SELECT 1 FROM v2.client_applications WHERE phone=$1',[customer]),undefined);
      assert.ok(!(await applicant.locator('body').innerText()).includes(code));
    };
    await unregistered();
    assert.equal(await applicant.locator('button[value=cancelSms]').isVisible(),true);
    await fits(applicant);
    assert.equal((await applicant.reload()).status(),200);
    await navigate(applicant,'button[value=resendSms]',429);
    await unregistered();
    assert.equal(sms.length,sent+1);
    await otp.fill(code==='000000'?'000001':'000000');
    await navigate(applicant,verify,400);
    await unregistered();
    assert.equal(await applicant.locator('form [role=alert]').isVisible(),true);
    await otp.fill(code);
    await navigate(applicant,verify);
    assert.equal(sms.length,sent+1);
    assert.equal(await otp.count(),0);
    assert.match(await applicant.locator('body').innerText(),/Телефон подтверждён/);
    const pending=await one(`SELECT a.city,a.breeds,a.kennel_breeds FROM v2.client_applications a JOIN v2.client_accounts c
      ON c.id=a.user_id AND c.phone=a.phone WHERE a.phone=$1 AND a.verified_at IS NOT NULL
      AND a.status='pending'`,[customer]);
    assert.equal(pending.city,'Москва');
    assert.equal(pending.breeds,kind==='breeder'?kennels.map(row=>row.breeds).join(', '):kennels[0].breeds);
    if(kind==='breeder')assert.deepEqual(pending.kennel_breeds,kennels);
    assert.deepEqual(proposed().map(row=>row.pet),['dog']);
    await fits(applicant);
    assert.equal((await applicant.goto('/catalog')).status(),403);
    assert.equal((await applicant.goto('/cart')).status(),403);
    assert.equal((await applicant.goto('/application')).status(),200);
    await applicant.locator('.cab-edit summary').click();
    assert.equal(await city.inputValue(),'Москва');
    await remove('Бигль').waitFor();
    await remove(custom).waitFor();
    if(kind==='breeder'){
      assert.equal(await form.locator('[name=kennelExtra1]').inputValue(),kennels[1].name);
      await remove('Мопс').waitFor();
      await remove('Пудель').waitFor();
    }
    await fits(applicant);

    await login(manager,phone(2),password);
    assert.equal(await manager.locator('a[href="/applications"]').count(),0);
    assert.equal((await manager.request.get('/applications')).status(),403);
    await login(lead,phone(3),password);
    await navigate(lead,'.ll-home a[href="/applications"]');
    const request=lead.locator('.cab-request').filter({hasText:name});
    assert.ok((await request.innerText()).includes(input.question));
    if(kind==='breeder'){
      for(const row of kennels){
        const entry=request.getByRole('listitem').filter({hasText:row.name});
        assert.ok((await entry.innerText()).includes(row.breeds));
      }
    }else assert.ok((await request.innerText()).includes(pending.breeds));
    assert.ok(!(await request.innerText()).includes(email));
    assert.equal(await request.locator('[name=phoneCode]').count(),0);
    await request.locator('select[name=manager]').selectOption(String(assigned));
    await fits(lead);
    await navigate(lead,request.locator('button[value=approve]'));
    assert.equal(new URL(lead.url()).pathname,'/tasks');
    const task=page=>page.locator('article[data-task]').filter({hasText:name});
    assert.equal(await task(lead).count(),1);
    await fits(lead);
    const record=await one("SELECT subject,user_id,manager FROM v2.client_applications WHERE phone=$1 AND status='approved'",[customer]);
    assert.equal(record.manager,assigned);
    function checkProfile(){
      const index=history.current(),user=index.users.get(record.user_id);
      assert.equal(user?.role,kind);
      assert.equal(require('../staffAssignment.mts').client(index,user)?.key,'u'+assigned);
    }
    checkProfile();
    // The pending session gains the right to buy on its next request.
    assert.equal((await applicant.goto('/catalog')).status(),200);
    const item=applicant.locator('[data-item="'+product.id+'"]');
    const [added]=await Promise.all([
      applicant.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname==='/cart/add'),
      item.locator('.dc-add button').click()
    ]);
    assert.equal(added.status(),200);
    await item.locator('.dc-step b').getByText('1',{exact:true}).waitFor();
    await applicant.close();

    // The next snapshot must retain the account and the designated owner.
    await history.refresh();
    assert.equal(history.state(),'ready');
    checkProfile();
    const buyer=await page(width);
    await login(buyer,customer,secret,200,'/catalog');
    await openBuyerAccount(buyer);
    const advisor=buyer.locator('.ll-home aside');
    assert.match(await advisor.innerText(),mobile?/Сотрудник отдела/:/Руководитель отдела/);
    await navigate(buyer,'.ll-home a[href="/profile/notifications"]');
    assert.equal(await buyer.locator('#notifications [name=email]').inputValue(),email);
    if(kind==='breeder'){
      assert.equal((await buyer.goto('/profile')).status(),200);
      const saved=await buyer.locator('[name=kennelBreeds1][role=combobox]').evaluate(el=>{
        const fields=new FormData(el.form);
        return [{name:fields.get('name'),breeds:fields.get('breed')},
          {name:fields.get('kennelExtra1'),breeds:fields.get('kennelBreeds1')}];
      });
      assert.deepEqual(saved,kennels);
    }
    await navigate(buyer,'.ll-brand');
    assert.equal(new URL(buyer.url()).pathname,'/catalog');
    assert.ok((await buyer.locator('.dc-sku').first().innerText()).includes(product.sku));
    await fits(buyer);

    await navigate(manager,'.ll-home a[href="/tasks"]');
    assert.equal(await task(manager).count(),mobile?1:0);
    let worker=manager;
    if(!mobile){
      // A lead can keep the customer, then delegate incoming work without
      // changing the customer's permanent manager.
      const cover=lead.locator('details.st-cover');
      await cover.locator('summary').click();
      await cover.locator('select[name=manager]').selectOption('3');
      await cover.locator('select[name=substitute]').selectOption('4');
      const tomorrow=new Date(Date.now()+27*3600000).toISOString().slice(0,16);
      await cover.locator('[name=until]').fill(tomorrow);
      await navigate(lead,cover.locator('button[value=cover]'));
      worker=await page(width);
      await login(worker,phone(4),password);
      await navigate(worker,'.ll-home a[href="/tasks"]');
      await buyer.goto('/account');
      assert.match(await advisor.innerText(),/Замещающий сотрудник/);
    }
    const card=task(worker);
    assert.equal(await card.count(),1);
    await fits(worker);
    await navigate(worker,card.locator('a[href^="'+base+'/new?subject="]'));
    assert.equal(await worker.locator('[name=subject]').inputValue(),record.subject);
    assert.ok((await worker.locator('#df-selected').innerText()).includes(name));
    assert.equal(await worker.locator('#df-pending').isVisible(),false);
    await worker.goto('/tasks');
    await saveConsultation(worker,card);
    const contact=await one(`SELECT a.manager,t.result,e.actor FROM v2.first_contacts t
      JOIN v2.client_assignments a USING(subject)
      JOIN v2.contact_events e USING(application_id,revision)
      WHERE t.subject=$1 AND t.done_at IS NOT NULL`,[record.subject]);
    assert.deepEqual(contact,{manager:assigned,result:'consulted',actor:mobile?2:4});
    if(worker!==manager){
      await worker.close();
      await lead.locator('details.st-cover summary').click();
      await navigate(lead,'details.st-cover button[value=end]');
      await buyer.reload();
      assert.match(await advisor.innerText(),/Руководитель отдела/);
    }
    await buyer.close();
    await lead.close();
    await manager.close();
    assert.deepEqual(errors,[]);
  });
  for(const width of [390,1440]){
    const {existing,guest,pending,disputed,fresh,keys}=await accessCustomers(one,width,password);
    await history.refresh();
    assert.equal(history.state(),'ready');
    const scenario=(name,run)=>t.test(name+' · '+width,async s=>{
      const open=async()=>{
        const browser=await page(width);
        s.after(()=>browser.close());
        return browser;
      };
      const sent=sms.length;
      await run(await open(),open);
      assert.equal(sms.length,sent+1,'Ровно одно СМС на весь сценарий');
      assert.deepEqual(errors,[]);
    });
    for(const id of [existing,guest])await scenario(
      id===existing?'Вход по СМС и смена пароля действующего клиента':'Первый вход по заказам, история и создание пароля',
      async(browser,open)=>{
        const number=phone(id),other=await open();
        if(id===existing){
          await login(other,number,password,200,'/catalog');
          await openBuyerAccount(other);
          await navigate(other,'a[href="/password"]');
          assert.equal(await other.locator('button[value=sendSms]').isVisible(),true);
          assert.equal(await other.locator('input[name=password]').count(),0);
        }
        await smsLogin(browser,number,sms,'/catalog');
        await openBuyerAccount(browser);
        const role=id===existing?'breeder':'owner';
        assert.equal(await browser.locator('.ll-home').getAttribute('data-home'),role);
        if(id===guest){
          assert.deepEqual(await one(`SELECT user_id,manager,status,reviewer FROM v2.client_applications
            WHERE phone=$1`,[number]),{user_id:id,manager:2,status:'approved',reviewer:'returning_sms'});
          assert.equal(await one('SELECT FROM v2.application_consents WHERE user_id=$1',[id]),undefined);
        }
        await ownPurchase(browser,keys.get(id),keys.get(id===existing?guest:existing));
        await browser.goto('/account');
        await navigate(browser,'a[href="/password"]');
        await fits(browser);
        const secret=randomUUID();
        await browser.locator('input[name=password]').fill(secret);
        await navigate(browser,'button[value=save]');
        assert.equal(new URL(browser.url()).pathname,'/account');
        assert.equal(await browser.locator('.ll-home').getAttribute('data-home'),role);
        if(id===existing){
          const stale=await other.request.get('/purchases',{maxRedirects:0});
          assert.ok([302,303,403].includes(stale.status()),'Старая сессия закрыта');
          await login(other,number,password,401);
          assert.equal((await other.request.get('/purchases')).status(),403);
        }
        await login(other,number,secret,200,'/catalog');
        await openBuyerAccount(other);
        assert.equal(await other.locator('.ll-home').getAttribute('data-home'),role);
      });

    await scenario('Спорный номер позволяет только запросить помощь',async browser=>{
      const number=phone(disputed);
      await smsLogin(browser,number,sms,'/access');
      assert.equal(await browser.locator('h1').innerText(),'Нужно уточнение');
      assert.equal((await browser.request.get('/purchases')).status(),403);
      assert.equal(await one('SELECT FROM v2.access_reviews WHERE phone=$1',[number]),undefined);
      await navigate(browser,'button[value=review]');
      assert.equal(await browser.locator('h1').innerText(),'Запрос принят');
      assert.equal((await one('SELECT count(*)::int AS n FROM v2.access_reviews WHERE phone=$1',[number])).n,1);
      assert.equal(await one('SELECT FROM v2.client_accounts WHERE phone=$1',[number]),undefined);
      assert.equal((await browser.request.get('/account')).status(),403);
      await fits(browser);
    });

    async function pendingOnly(browser,number){
      assert.equal(new URL(browser.url()).pathname,'/application');
      assert.match(await browser.locator('body').innerText(),/Телефон подтверждён/);
      const record=await one(`SELECT count(*)::int AS n,min(status) AS status FROM v2.client_applications
        WHERE phone=$1 AND verified_at IS NOT NULL`,[number]);
      assert.deepEqual(record,{n:1,status:'pending'});
      for(const path of ['/catalog','/cart','/purchases','/access/reviews']){
        assert.equal((await browser.request.get(path)).status(),403,path);
      }
      await fits(browser);
    }
    await scenario('Вход по СМС во время рассмотрения анкеты',async browser=>{
      const number=phone(pending);
      await smsLogin(browser,number,sms,'/application');
      await pendingOnly(browser,number);
    });

    await t.test('Главный менеджер видит результат звонка полностью и сохраняет его · '+width,async s=>{
      const lead=await page(width);
      s.after(()=>lead.close());
      await login(lead,phone(3),password);
      await navigate(lead,'.ll-home a[href="/applications"]');
      const request=lead.locator('.cab-request').filter({hasText:phone(pending)});
      await request.locator('select[name=manager]').selectOption('3');
      await navigate(lead,request.locator('button[value=approve]'));
      await saveConsultation(lead,lead.locator('article[data-task]').filter({hasText:phone(pending)}));
      assert.deepEqual(errors,[]);
    });

    await scenario('Новый клиент подаёт анкету без пароля и повторного кода',async browser=>{
      const number=phone(fresh);
      await smsLogin(browser,number,sms,'/application');
      assert.equal(await one('SELECT FROM v2.client_accounts WHERE phone=$1',[number]),undefined);
      const form=browser.locator('form[action="/application"]');
      const tel=form.locator('input[type=tel][readonly]');
      assert.equal((await tel.inputValue()).replace(/\D/g,''),number.slice(1));
      assert.equal(await form.locator('[name=password]').evaluate(input=>input.required),false);
      await form.locator('[name=kind][value=owner]').check();
      await form.locator('[name=name]').fill('Новый покупатель');
      await form.locator('[name=city]').fill('Москва');
      await form.getByRole('option',{name:'Москва',exact:true}).click();
      await form.locator('[name=pet][value=dog]').check();
      await form.locator('[name=breeds][role=combobox]').fill('биг');
      await form.locator('#breeds-options [role=option]').filter({hasText:'Бигль'}).first().click();
      await form.locator('[aria-label="Удалить породу Бигль"]').waitFor();
      assert.equal(await form.locator('[name=consent]').isChecked(),false);
      assert.equal(await form.evaluate(f=>f.checkValidity()),false);
      await form.locator('[name=consent]').check();
      await navigate(browser,form.locator('button[value=submit]'));
      await pendingOnly(browser,number);
      assert.deepEqual(await one(`SELECT c.password_hash,k.event FROM v2.client_accounts c
        JOIN v2.application_consents k ON k.user_id=c.id WHERE c.phone=$1`,[number]),
        {password_hash:'!',event:'submit'});
    });
  }
  assert.equal((await one('SELECT count(*)::int n FROM v2.queue')).n,0);
});
