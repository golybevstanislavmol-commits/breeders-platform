'use strict';
// Optional Chromium test. Only loopback is permitted, 1C uses fixture data.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {chromium}=require('playwright');
const {web}=require('../http.cts');
const {openMemory}=require('../v2Memory.cts');
const {openStore}=require('../store.cts');
const {tables}=require('../v2Tables.cts');
const records=require('../staffRecords.cts');

test('Сотрудники на телефоне и ПК — от создания до отключения и восстановления',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  for(const name of ['users','ut_managers'])await db.exec(`
    ALTER TABLE public.${name} RENAME TO original_${name};
    CREATE TABLE public.${name} AS SELECT ${tables[name].columns.join(',')} FROM public.original_${name}`);
  await db.exec('CREATE SCHEMA v2; SET search_path=pg_catalog');
  await require('../v2Ledger.cts').install(db);
  await records.install(db);
  const url='postgres://local:fixture@postgres-gegq.railway.internal/ligalap_v2';
  const phone='+79000000001',password=randomUUID(),hash=require('bcryptjs').hashSync(password,4);
  const env={SHADOW_MODE:'mirror',SHADOW_LIVE_URL:url,SHADOW_SOURCE_URL:url,SHADOW_PHONE:phone};
  await db.query(`INSERT INTO public.users(id,name,phone,role,is_admin,password_hash,desk_guest,staff_epoch,access_epoch)
    VALUES(1,'Администратор',$1,'breeder',true,$2,false,0,0),
    (2,'Второй менеджер','+79000000002','manager',false,$2,false,0,0)`,[phone,hash]);
  const connect=fn=>fn(db);
  const access=require('../access.mts').ownerAccess(env,async()=>({id:'1',epoch:'0',hash}));
  const liveAccess=require('../liveAccess.cts').create(env,{read:connect});
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  const person={label:'Новый сотрудник 1С',ref:randomUUID()};
  const directory={byId:async id=>id===person.ref?person:null,search:async q=>q==='сотрудник'?[person]:[]};
  const employees=require('../staffAdmin.cts').create({env,store,connect,directory});
  const desk={warehouses:[{id:'Варшавка',name:'Москва'}]};
  const server=web({access,liveAccess,store,desk,orders:{employees},status:store.status});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true});
  t.after(()=>browser.close());
  for(const width of [375,1440])await t.test(String(width),async()=>{
    const page=await browser.newPage({viewport:{width,height:880},isMobile:width<700,hasTouch:width<700,baseURL:origin});
    page.setDefaultTimeout(5000);
    await page.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const fits=async()=>{
      await page.evaluate(()=>document.fonts.ready);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Ширина · '+page.url());
    };
    const click=async(selector,expected=200)=>{
      const [response]=await Promise.all([page.waitForNavigation(),page.locator(selector).click()]);
      assert.equal(response.status(),expected,'При переходе '+selector+' '+(await page.locator('[role=alert]').allTextContents()).join());
      await fits();
    };
    await page.goto('/admin/staff');
    await page.fill('[name=phone]',phone);
    await page.fill('[name=password]',password);
    await click('form[action="/login"] button');
    assert.equal(new URL(page.url()).pathname,'/admin/staff');
    const shot=async name=>{
      if(process.env.LL_STAFF_SCREENSHOTS)
        await page.screenshot({path:process.env.LL_STAFF_SCREENSHOTS+'/'+name+width+'.png',fullPage:true});
    };
    await shot('list');
    await click('.sa-add');
    const login='manager.'+width,secret=randomUUID();
    await page.fill('[name=name]','Иванова Александра Сергеевна');
    await page.fill('[name=credential]',login);
    await page.fill('[name=password]',secret);
    await page.fill('[name=repeat]',secret);
    await click('.sa-new button');
    const key=Number(new URL(page.url()).pathname.split('/').at(-1));
    assert.ok(key>2);
    const identity=await liveAccess.login(login,secret);
    assert.equal(identity.role,'manager');
    await page.fill('[name=q]','сотрудник');
    await click('.sa-search button');
    await click('#onec .sa-match button');
    assert.equal((await records.employee(db,key)).manager_ref,person.ref);
    await page.selectOption('[name=warehouse]','Варшавка');
    const submit=action=>'form:has([name=action][value='+action+']) button';
    await click(submit('warehouse'));
    assert.equal(require('../deskDefaults.mts').read(store,{role:identity.role,identity}).warehouse,'Варшавка');
    await shot('staff');
    await page.selectOption('[name=role]','lead_manager');
    await click(submit('update'));
    assert.equal(await liveAccess.current(identity),false);
    const lead=await liveAccess.login(login,secret);
    assert.equal(lead.role,'lead');
    assert.equal(require('../deskDefaults.mts').read(store,{role:lead.role,identity:lead}).warehouse,'Варшавка');
    await page.locator('summary').filter({hasText:'Сменить пароль'}).click();
    await page.fill('[name=password]',password);
    await page.fill('[name=repeat]',password);
    await click(submit('password'));
    assert.equal(await liveAccess.login(login,secret),null);
    assert.equal((await liveAccess.login(login,password)).role,'lead');
    await db.query("INSERT INTO v2.client_assignments(subject,manager,actor) VALUES($1,$2,1)",['c'+key,key]);
    await page.reload();
    await page.locator('summary').filter({hasText:'Отключить доступ'}).click();
    await page.selectOption('[name=to]','2');
    await page.check('[name=confirm]');
    await click(submit('disable'));
    assert.equal(await liveAccess.login(login,password),null);
    assert.equal((await records.one(db,'SELECT manager FROM v2.client_assignments WHERE subject=$1',['c'+key])).manager,2);
    assert.equal((await records.employee(db,key)).manager_ref,null);
    await page.fill('[name=password]',secret);
    await page.fill('[name=repeat]',secret);
    await click(submit('restore'));
    assert.equal((await liveAccess.login(login,secret)).role,'manager');
    assert.ok(!(await page.content()).includes(secret));
    await page.close();
  });
});
