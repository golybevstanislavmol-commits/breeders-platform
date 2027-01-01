'use strict';
// Chromium, loopback HTTP and two disposable accounts. No real credentials.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {existsSync}=require('node:fs');
const {chromium}=require('playwright');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');

test('После ошибки входа достаточно исправить только пароль',async t=>{
  const password=randomUUID(),phone='+7 (999) 000-00-01',staff='sales.rep';
  const admin={id:'1',epoch:'1'},manager={id:'2',epoch:'1',staffEpoch:'1',version:'v1',live:true,role:'manager'};
  const access={
    login:async(name,pw)=>name===phone&&pw===password?admin:null,
    current:async user=>user.id===admin.id&&user.epoch===admin.epoch
  };
  const liveAccess={
    isOwner:name=>name===phone,
    login:async(name,pw)=>name===staff&&pw===password?manager:null,
    current:async user=>user.id===manager.id&&user.version===manager.version
  };
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  const server=web({store,access,liveAccess,status:store.status});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  });
  t.after(()=>browser.close());
  for(const mobile of [true,false])for(const entry of [
    {path:'/preview',input:'89990000001',shown:phone,target:'/preview',selector:'.ll-preview-roles'},
    {path:'/roles/manager',input:staff,shown:staff,target:'/account',selector:'[data-home="manager"]'}
  ]){
    await t.test((mobile?'390 touch':'1440 desktop')+' · '+entry.path,async t=>{
      const context=await browser.newContext({viewport:{width:mobile?390:1440,height:844},isMobile:mobile,hasTouch:mobile});
      t.after(()=>context.close());
      context.setDefaultTimeout(5000);
      const page=await context.newPage();
      const login=page.locator('.login [name=phone]'),secret=page.locator('.login [name=password]');
      const button=page.locator('.login button');
      const submit=()=>mobile?button.tap():button.click();
      await page.goto(origin+entry.path);
      await login.fill(entry.input);
      assert.equal(await login.inputValue(),entry.shown);
      const wrong=randomUUID();
      await secret.fill(wrong);
      const [failure]=await Promise.all([
        page.waitForResponse(r=>r.url()===origin+'/login'&&r.request().method()==='POST'),
        submit()
      ]);
      assert.equal(failure.status(),401);
      await page.getByRole('alert').waitFor();
      assert.equal(page.url(),origin+'/login');
      assert.equal(await login.inputValue(),entry.shown);
      assert.ok(await login.isEditable());
      assert.equal(await secret.inputValue(),'');
      await page.locator('.login [name=password]:focus').waitFor();
      assert.ok(!(await page.content()).includes(wrong));
      await secret.fill(password);
      await submit();
      await page.locator(entry.selector).waitFor();
      assert.equal(page.url(),origin+entry.target);
    });
  }
});
