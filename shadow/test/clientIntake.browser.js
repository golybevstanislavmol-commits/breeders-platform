'use strict';

// Optional regression: node --test test/clientIntake.browser.js
// The real HTTP server, logs, database, queue and checkout are local. No
// transport is started; a network guard also keeps Chromium on loopback.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {openMemory}=require('../v2Memory');
const {openStore}=require('../store');
const {web}=require('../http');
const {base}=require('../v2Checkout');

const phone=n=>'+7900000'+String(n).padStart(4,'0');
const warehouse='Варшавка';
const product={id:32,sku:'22111111',cents:30015,name:'Корм',brand:'BOWL WOW',pack:'17 кг',
  active:true,linked:true,priced:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1};

async function fixture(t){
  const db=await openMemory();
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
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
    V2_ORDER_MODE:'prepared',SHADOW_PICKUP_WAREHOUSES:JSON.stringify({[warehouse]:randomUUID()})};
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
  await require('../v2Ledger').install(db);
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
  const p=product;
  await db.query(`INSERT INTO products(id,sku,name,brand,pack,active,price,onec_ref,onec_pack,onec_units)
    VALUES($1,$2,$3,$4,$5,true,$6,$7,$8,1)`,[p.id,p.sku,p.name,p.brand,p.pack,p.cents/100,p.onec_ref,p.onec_pack]);
  const snapshot=require('../catalog').build({source:'local',readOnly:true,expected:1,rows:[p],excluded:[]},'local',Date.now());
  const history=require('../historySync').create(store,env,{read,direct:{refresh:async report=>report}});
  const orders=await require('../v2Runtime').create(env,{connect,archiveService:history,store});
  await history.refresh();
  assert.equal(history.state(),'ready');
  assert.equal(orders.health().enabled,false);
  const liveAccess=require('../liveAccess').create(env,{read});
  const stock=new Map([[p.id,{[warehouse]:3}]]);
  // Only warehouse availability is synthetic. Customer lookup, current
  // prices, phone conflict checks and shipping use the normal form handlers.
  const desk={
    buyers:require('../deskBuyers').create(read,history,true),
    terms:require('../deskTerms').create(read,env),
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
  return {page,password,history,store,errors,one:async(sql,args)=>connect(async db=>(await db.query(sql,args)).rows[0])};
}

async function fits(page){
  await page.evaluate(()=>document.fonts.ready);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),
    'Страница шире экрана '+new URL(page.url()).pathname+' '+page.viewportSize().width);
}
async function navigate(page,selector){
  const control=typeof selector==='string'?page.locator(selector):selector;
  const [response]=await Promise.all([page.waitForNavigation(),control.click()]);
  assert.equal(response.status(),200,'Переход '+new URL(response.url()).pathname);
}
async function login(page,number,password){
  await page.goto('/login');
  await page.locator('form[action="/login"] [name=phone]').fill(number);
  await page.locator('form[action="/login"] [name=password]').fill(password);
  await navigate(page,'form[action="/login"] button');
  assert.equal(new URL(page.url()).pathname,'/account');
}

test('Покупатели V2 в браузере',async t=>{
  const {page,password,history,store,errors,one}=await fixture(t);
  for(const width of [390,1440])await t.test('Менеджер оформляет заказ с ценами новому покупателю · '+width,async()=>{
    const manager=await page(width);
    await login(manager,phone(2),password);
    await navigate(manager,'.ll-welcome a[href="'+base+'"]');
    const customer=phone(width),name=width===390?'Клиент мобильный':'Клиент настольный';
    const by=selector=>manager.locator(selector);
    await by('#df-client').fill(customer);
    await by('#df-create').click();
    assert.equal((await by('#df-new [name=phone]').inputValue()).replace(/\D/g,''),customer.slice(1));
    await by('#df-new [name=name]').fill(name);
    await by('[name=orderWarehouse]').selectOption(warehouse);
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
    const wait=manager.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===base+'/new');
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
    assert.equal(record.buyerSubject,'u'+card.id);
    assert.equal(history.current().cards.get(card.id).name,name);
    assert.equal(history.current().users.has(card.id),false);
    await manager.goto(base+'/new');
    await by('#df-client').fill(customer);
    await by('#df-create').click();
    await by('#df-buyer-lookup .df-match').waitFor();
    assert.equal(await by('.df-submit').isVisible(),false);
    await manager.close();
    assert.deepEqual(errors,[]);
  });
  for(const width of [390,1440])await t.test('Анкета на сайте, активация и первый звонок · '+width,async()=>{
    const applicant=await page(width),lead=await page(width),manager=await page(width);
    const mobile=width===390,kind=mobile?'owner':'breeder',assigned=mobile?2:3;
    const customer=phone(width+100),name=mobile?'Владелец мобильный':'Заводчик настольный';
    const secret=randomUUID(),email='member'+width+'@example.org';
    await applicant.goto('/login');
    await navigate(applicant,'a[href="/application"]');
    const form=applicant.locator('form[action="/application"]');
    await form.locator('[name=kind][value='+kind+']').check();
    await form.locator('[name=pet][value=dog]').check();
    const input={phone:customer,name,password:secret,email,city:'Москва',breeds:'Бигль',
      question:'Как подобрать корм для бигля?',...(!mobile&&{kennel:'Мой питомник'})};
    for(const [field,value] of Object.entries(input))await form.locator('[name='+field+']').fill(value);
    await form.locator('[name=consent]').check();
    await fits(applicant);
    await navigate(applicant,form.locator('button[value=submit]'));
    const code=(await applicant.locator('.cab-phone-code strong').innerText()).trim();
    assert.match(code,/^[0-9]{6}$/);
    await fits(applicant);
    assert.equal((await applicant.goto('/catalog')).status(),403);
    assert.equal((await applicant.goto('/cart')).status(),403);
    assert.equal((await applicant.goto('/application')).status(),200);

    await login(manager,phone(2),password);
    assert.equal(await manager.locator('a[href="/applications"]').count(),0);
    assert.equal((await manager.request.get('/applications')).status(),403);
    await login(lead,phone(3),password);
    await navigate(lead,'.ll-home a[href="/applications"]');
    const request=lead.locator('.cab-request').filter({hasText:name});
    assert.ok((await request.innerText()).includes(input.question));
    assert.ok(!(await request.innerText()).includes(email));
    assert.equal(await request.locator('[name=phoneCode]').inputValue(),'');
    await request.locator('select[name=manager]').selectOption(String(assigned));
    await request.locator('[name=phoneCode]').fill(code);
    await fits(lead);
    await navigate(lead,request.locator('button[value=approve]'));
    assert.equal(new URL(lead.url()).pathname,'/tasks');
    const task=page=>page.locator('article[data-task]').filter({hasText:name});
    assert.equal(await task(lead).count(),1);
    await fits(lead);
    const record=await one("SELECT subject,user_id,manager,phone_code FROM v2.client_applications WHERE phone=$1 AND status='approved'",[customer]);
    assert.equal(record.phone_code,null);
    assert.equal(record.manager,assigned);
    function checkProfile(){
      const index=history.current(),user=index.users.get(record.user_id);
      assert.equal(user?.role,kind);
      assert.equal(require('../staffAssignment').client(index,user)?.key,'u'+assigned);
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
    await login(buyer,customer,secret);
    const advisor=buyer.locator('.ll-home aside');
    assert.match(await advisor.innerText(),mobile?/Сотрудник отдела/:/Руководитель отдела/);
    await navigate(buyer,'.ll-home a[href="/profile#notifications"]');
    assert.equal(await buyer.locator('#notifications [name=email]').inputValue(),email);
    assert.equal((await buyer.goto('/catalog')).status(),200);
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
    await card.locator('select[name=result]').selectOption('consulted');
    await card.locator('[name=note]').fill('Обсудили условия заказа');
    await navigate(worker,card.locator('button[value=result]'));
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
  assert.equal((await one('SELECT count(*)::int n FROM v2.queue')).n,0);
});
