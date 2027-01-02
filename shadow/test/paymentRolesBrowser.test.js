'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {existsSync,mkdirSync}=require('node:fs');
const {chromium}=require('playwright');
const {web}=require('../http.cts');
const {openStore}=require('../store.cts');
const receipts=require('../v2Receipts.cts');
const roles=require('../roles.mts');
const {productionHost,railwayHost,releaseBranch}=require('../publicHost.mts');
const phone=id=>'+7900000'+String(id).padStart(4,'0');
const ids={owner:5,breeder:4,applicant:7,manager:3,lead:2,admin:1};
const screenshots=process.env.LL_PAYMENT_SCREENSHOTS==='1'&&'/tmp/ll-real-payment';

// Real application routes, access checks and receipts, but only synthetic
// accounts and a private, in-memory PostgreSQL instance. The dummy URL is
// validated by liveAccess, which receives the local reader explicitly.
async function fixture(t){
  const db=await require('../v2Memory.cts').openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2');
  await require('../v2Ledger.cts').install(db);
  const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
  const env={SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_MODE:'mirror',SHADOW_PHONE:phone(1),
    V2_PUBLIC_HOST:productionHost,RAILWAY_PUBLIC_DOMAIN:railwayHost,SHADOW_PUBLIC_HOST:railwayHost,
    RAILWAY_SERVICE_NAME:'ll-shadow',RAILWAY_PROJECT_NAME:'breeders-platform',RAILWAY_ENVIRONMENT_NAME:'production',
    RAILWAY_GIT_BRANCH:releaseBranch,V2_SETTINGS:'local',SHADOW_IMPORT:'off',
    SHADOW_KEY:randomBytes(32).toString('base64url'),V2_SMSC_LOGIN:'fixture',V2_SMSC_PASSWORD:'fixture'};
  const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4);
  const customers=[4,5].map(id=>({id,role:id===5?'owner':'breeder',name:'Покупатель '+id,phone:phone(id),epoch:0}));
  for(const [id,role] of [[1,'breeder'],[2,'lead_manager'],[3,'manager'],[4,'breeder'],[5,'breeder'],[6,'manager']]){
    await db.query(`INSERT INTO users(id,name,password_hash,phone,referral_code,is_admin,role)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,'Тест '+id,hash,phone(id),'user'+id,id===1,role]);
  }
  await db.exec(`INSERT INTO orders(id,user_id,items,total,address,details) VALUES(10,5,'[]',10,'','{"kind":"owner"}');
    INSERT INTO verified_phones(uid,phone,main) SELECT id,phone,true FROM users WHERE id IN (4,5);
    ALTER TABLE v2.queue ADD COLUMN IF NOT EXISTS payment_snapshot jsonb,
      ADD COLUMN IF NOT EXISTS onec_snapshot jsonb, ADD COLUMN IF NOT EXISTS bank_observation jsonb`);
  const samples=new Map(),offers=new Map();
  const total=628320;
  const item={id:11,sku:'SKU',name:'Корм для собак',brand:'Тест',pack:'10 кг',qty:2,unit:total/2};
  for(const [id,uid,paid] of [[109,4,600000],[110,4,total+18000],[112,4,0],[113,4,total],[114,5,0],[115,5,total],[116,4,0],[117,5,0]]){
    const buyer=customers.find(u=>u.id===uid),key=randomUUID(),settled=paid>=total;
    const details={kind:buyer.role,buyer_phone:buyer.phone,recipientOther:true,recipientName:'Получатель',
      recipientPhone:phone(9),payment:'online',paymentLabel:'Оплата по ссылке',method:'delivery',
      city:'Москва',street:'Примерная, д. 1',orderWarehouse:'Варшавка',onec_manager_id:6,managerName:'Коллега',
      ...(id>=116&&{warehouseRef:randomUUID(),date:'2030-03-12'})};
    await db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,
      acting,user_id,kind,items,details,goods_cents,fee_cents,total_cents)
      VALUES($1,$2,$3,repeat('a',64),'desk',6,'manager',false,$4,$5,$6,$7,$8,0,$8)`,
      [id,'KM-'+String(id).padStart(6,'0'),key,buyer.id,buyer.role,JSON.stringify([item]),details,total]);
    // The advisory accounting snapshot deliberately disagrees with the bank.
    const checkedAt=new Date();
    const observed=require('../paymentObservation.mts').observation({orderStatus:settled?2:0},
      {state:settled?'paid':'pending',refunded:0});
    await db.query(`INSERT INTO v2.queue(order_id,target,state,job_key,reason,payment_snapshot,onec_snapshot,bank_observation)
      VALUES($1,'bank','done',$2,$3,$4,$5,$6),($1,'onec','queued',$7,NULL,NULL,NULL,NULL)`,
      [id,'bank/'+id,settled?'bank_paid':'bank_pending',{source:'bank',total,paid,due:total-paid,checkedAt},
        {total,paid:settled?0:total,due:settled?total:0,checkedAt},observed,'onec/'+id]);
    const path='/v2/orders/'+key;
    samples.set(id,path);
    if(id>=116){
      await db.query("UPDATE v2.orders SET channel='shop',actor_id=user_id,actor_role=kind WHERE id=$1",[id]);
      await db.query("UPDATE v2.queue SET state='held',reason='manager_confirmation' WHERE order_id=$1 AND target='onec'",[id]);
    }
    if(!settled)offers.set(id,{url:'https://'+productionHost+'/v2/pay/'+randomBytes(32).toString('base64url'),
      amount:total-paid,total,paid,expiresAt:Date.now()+3600000});
  }
  await require('../staffPaymentSms.cts').install(db);
  const flow={sent:[],checks:0,opens:0,now:null};
  const bank={ready:true,
    staffCheck:async(_,id)=>{flow.checks++;return offers.has(id)?'pending':'paid'},
    open:async(_,token)=>{
      flow.opens++;
      const [id,offer]=[...offers].find(([,o])=>o.url.endsWith('/'+token));
      return {...offer,state:'pending',ticket:true,number:'KM-'+String(id).padStart(6,'0')};
    },
    offer:async(client,id)=>{assert.equal(client,db);return offers.get(id)||null},
    staffState:async(_,id)=>({state:offers.has(id)?'pending':'paid',checked:new Date()})};
  const orders={
    buyerHistory:(scope,index)=>receipts.buyerHistory(db,scope,index,env),
    staffHistory:(scope,index)=>receipts.staffHistory(db,scope,index,env),
    receipt:(scope,key,token,nonce,ctx)=>receipts.receipt(db,scope,key,env,token,bank,nonce,false,ctx),
    staffPayment:input=>require('../staffPayments.cts').act(db,env,bank,input,async(_,options)=>{
      flow.sent.push(options.body.get('phones'));
      return {ok:true,json:async()=>({cnt:1,id:37})};
    })
  };
  const store=openStore(':memory:',env.SHADOW_KEY);
  const history=require('../historySync.cts').create(store,{},{
    load:async()=>({customers,orders:[],contacts:[],managers:[{id:6,name:'Коллега'}]}),direct:{refresh:async x=>x}});
  await history.refresh();
  const snapshot=require('../catalog.cts').build({readOnly:true,source:'test',expected:1,rows:[
    {...item,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,cents:item.unit}
  ]},'test',Date.now());
  const auth=require('../liveAccess.cts').create(env,{read:fn=>fn(db)});
  const applicant=require('../liveAccess.cts').applicantIdentity(ids.applicant,0);
  const liveAccess={...auth,login:async(name,pass)=>name===phone(ids.applicant)&&pass===password?applicant:auth.login(name,pass),
    current:async user=>user.id===applicant.id?user.version===applicant.version:auth.current(user)};
  const access={login:async(name,pass)=>name===phone(1)&&pass===password?{id:'1',epoch:'0'}:null,
    current:async user=>user.id==='1'&&user.epoch==='0'};
  const server=web({store,history,orders,liveAccess,access,catalog:()=>snapshot,clock:()=>flow.now??Date.now(),
    status:()=>({...store.status(),owner:true,readOnly:true,matched:true,training:false})});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.close();server.closeAllConnections();store.close()});
  return {db,origin:'http://127.0.0.1:'+server.address().port,password,samples,offers,flow};
}

test('Оплата по ссылке · список и карточка в шести кабинетах',async t=>{
  const {db,origin,password,samples,offers,flow}=await fixture(t);
  if(screenshots)mkdirSync(screenshots,{recursive:true});
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||
    (existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),
    args:['--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  t.after(()=>browser.close());
  const scenarios=[...Object.entries(ids),['owner',ids.owner,true],['breeder',ids.breeder,true]];
  for(const width of [390,1440])for(const [role,id,selected] of scenarios)await t.test((selected?'Войти как · ':'')+role+' '+width,async t=>{
    const mobile=width===390,staff=roles.staff(role);
    const page=await browser.newPage({baseURL:origin,viewport:{width,height:900},isMobile:mobile,
      hasTouch:mobile,locale:'ru-RU',serviceWorkers:'block',reducedMotion:mobile?'reduce':'no-preference'});
    t.after(()=>page.close());
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.context().route('**/*',route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.origin===origin&&(req.method()==='GET'||['/search','/preview'].includes(url.pathname)||
        req.method()==='POST'&&roles.manager(role)&&url.pathname===samples.get(112)+'/payment'))return route.continue();
      errors.push(req.method()+' '+url.pathname);
      return route.abort();
    });
    await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}}));
    const press=loc=>mobile?loc.tap():loc.click();
    const capture=async name=>{
      await page.evaluate(()=>document.fonts.ready);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name);
      assert.deepEqual(errors,[]);
      if(!screenshots)return;
      // A full-page mobile capture would put the fixed navigation over the payment controls.
      if(mobile&&['payment','sms','paid','history','partial','extra'].includes(name)){
        const section=name==='sms'?'[data-tbank-link]':name==='history'?'details.oc-pay-history':'.oc-side .panel';
        await page.locator(section).first().evaluate(el=>{
          const top=window.scrollY+el.getBoundingClientRect().top-32;
          window.scrollTo({top,behavior:'instant'});
        });
      }
      await page.screenshot({fullPage:!mobile,animations:'disabled',path:screenshots+'/'+(selected?'as-':'')+role+'-'+width+'-'+name+'.png'});
    };
    const login=await page.request.post('/login',{form:{phone:phone(selected?ids.admin:id),password},headers:{origin},maxRedirects:0});
    assert.equal(login.status(),303);
    if(selected){
      await page.goto('/account');
      const token=await page.locator('.ll-preview-roles [name=token]').inputValue();
      const result=await page.request.post('/preview',{headers:{origin},maxRedirects:0,
        form:{token,action:'start',subject:'u'+id,role}});
      assert.equal(result.status(),303);
    }
    const order=role==='owner'?114:112,detail=samples.get(order),paid=samples.get(order+1);
    const deny=async(path,status)=>{
      const res=await page.request.get(path,{maxRedirects:0});
      assert.equal(res.status(),status,path);
      assert.doesNotMatch(await res.text(),/data-tbank-|\/v2\/pay\//);
    };
    if(!staff){
      await page.goto('/account');
      const token=await page.locator(selected?'.ll-preview-bar [name=token]':'.ll-account-exit [name=token]').inputValue();
      for(const action of ['sms','sync']){
        const res=await page.request.post(detail+'/payment',{form:{token,action},headers:{origin},maxRedirects:0});
        assert.equal(res.status(),403);
        assert.match(await res.text(),/Раздел недоступен/);
      }
    }
    if(role==='applicant'){
      await page.locator('[data-home="applicant"]').waitFor();
      assert.equal(await page.locator('a[href="/purchases"],[data-tbank-link]').count(),0);
      await deny('/purchases',403);
      await deny(detail,403);
      await capture('account');
      return;
    }
    if(!staff)await deny(samples.get(order===112?114:112),404);
    const list=staff?'/?scope=all':'/purchases';
    const target=path=>page.locator('a.sl-target[href="'+path+'"]');
    const row=path=>page.locator('li.sl-orders').filter({has:target(path)});
    await page.goto(list);
    await target(detail).waitFor();
    assert.equal(await page.locator('li.sl-orders').count(),staff?8:role==='owner'?3:5);
    const held=samples.get(role==='owner'?117:116);
    assert.match(await row(held).innerText(),/Ожидает подтверждения/);
    assert.match(await row(held).locator('.sl-pay').innerText(),/Ссылка после подтверждения/);
    assert.match(await row(detail).locator('.sl-pay').innerText(),/Ожидает оплаты/);
    assert.match(await row(paid).locator('.sl-pay').innerText(),/Оплачено/);
    const partial=samples.get(109),extra=samples.get(110);
    if(role!=='owner'){
      assert.match(await row(partial).locator('.sl-pay').innerText(),/К доплате 283,2 ₽/);
      assert.match(await row(extra).locator('.sl-pay').innerText(),/Переплата 180 ₽/);
    }
    assert.doesNotMatch(await page.content(),/\/v2\/pay\//);
    await capture('list');
    await press(target(held));
    await page.waitForURL(origin+held);
    assert.equal(await page.locator('.oc-title .tag').innerText(),'Ожидает подтверждения');
    assert.equal(await page.locator('[data-tbank-open],#order-payment,[data-payment-watch]').count(),0);
    const approve=page.getByRole('button',{name:'Подтвердить заказ',exact:true});
    assert.equal(await approve.count(),staff?1:0);
    if(staff){
      const form=page.locator('form[action="'+held+'/confirm"]');
      assert.ok(await approve.isVisible());
      assert.equal(await form.getAttribute('method'),'post');
      assert.equal(await form.locator('[name=version]').inputValue(),'a'.repeat(64));
      assert.ok(await form.locator('[name=token]').inputValue());
    }
    await capture('approval');
    await page.goto(list);
    if(!staff)await db.query("UPDATE v2.queue SET reason='awaiting_reconciliation' WHERE target='bank' AND order_id=$1",[order]);
    await press(target(detail));
    await page.waitForURL(origin+detail);
    const side=page.locator('.oc-side'),link=page.locator('[data-tbank-open]');
    const status=side.locator('.oc-pay-state'),history=side.locator('details.oc-pay-history');
    assert.ok(await status.isVisible());
    if(!staff){
      assert.equal(await status.innerText(),'Готовим ссылку');
      assert.equal(await link.count(),0);
      assert.ok(!((await page.content()).includes(offers.get(order).url)));
      await history.locator('summary').focus();
      await db.query("UPDATE v2.queue SET reason='bank_pending' WHERE target='bank' AND order_id=$1",[order]);
      const pending=page.waitForResponse(r=>r.request().headers()['x-ligalap-section']==='payment');
      await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
      const fragment=await pending;
      assert.equal(fragment.status(),200);
      assert.doesNotMatch(await fragment.text(),/Покупатель и доставка|data-tbank-copy|<script|<html/);
      await link.waitFor();
      assert.equal(await history.locator('summary').evaluate(el=>el===document.activeElement),true);
      assert.equal(page.url(),origin+detail);
    }else{
      const forbidden=await page.request.get(detail,{headers:{'X-LigaLap-Section':'payment'}});
      assert.equal(forbidden.status(),404);
    }
    assert.match(await status.innerText(),/Ожидает оплаты/);
    assert.equal(await link.getAttribute('href'),offers.get(order).url);
    assert.ok(await link.isVisible());
    assert.equal((await page.locator('body').textContent()).includes('Зачтено в 1С'),role==='admin');
    await capture('payment');
    const toggle=history.locator('summary');
    assert.ok(await toggle.isVisible());
    await press(toggle);
    assert.ok(await history.evaluate(el=>el.open));
    assert.match(await history.innerText(),/Ответ банка · Ожидает оплаты/);
    assert.equal((await history.innerText()).includes('Статус банка'),role==='admin');
    await capture('history');
    await press(toggle);
    assert.ok(!await history.evaluate(el=>el.open));
    if(staff){
      const field=page.locator('[data-tbank-url]'),sms=page.locator('[data-tbank-link] .oc-payment summary');
      assert.ok(await field.isVisible());
      assert.equal(await field.inputValue(),offers.get(order).url);
      await press(page.locator('[data-tbank-copy]'));
      assert.equal(await page.evaluate(()=>window.copied),offers.get(order).url);
      assert.ok(await side.locator('button[value=sync]').isVisible());
      const send=side.locator('button[value=sms]');
      assert.equal(await send.isVisible(),false);
      await press(sms);
      assert.ok(await send.isVisible());
      const choice=value=>side.locator('input[name=recipient][value='+value+']');
      assert.ok(await choice('buyer').isChecked());
      await press(choice('recipient'));
      assert.ok(await choice('recipient').isChecked());
      assert.ok(!await choice('buyer').isChecked());
      await capture('sms');
      if(roles.manager(role)){
        // Keep the HTTP clock fixed so even slow browser runs exercise both
        // buttons within the same four seconds. PostgreSQL enforces its own limit.
        await db.query("UPDATE v2.staff_payment_sms SET requested_at=now()-interval '2 minutes'");
        flow.now=Date.now();
        const {checks,opens}=flow,before=flow.sent.length;
        const submit=async(button,text)=>{
          const response=page.waitForResponse(r=>r.request().method()==='POST'&&r.url()===origin+detail+'/payment');
          await press(button);
          assert.equal((await response).status(),303);
          await page.locator('#order-payment [role=status]').filter({hasText:text}).waitFor();
          assert.equal(page.url(),origin+detail+'#order-payment');
          assert.equal(await field.inputValue(),offers.get(order).url);
        };
        const sync=side.locator('button[value=sync]');
        await submit(sync,/Банк пока не подтвердил оплату/);
        await press(sms);
        if(mobile)await press(choice('recipient'));
        await submit(send,/СМСЦ принял СМС/);
        assert.equal(String(flow.sent.at(-1)).slice(-4),mobile?'0009':'0004');
        await submit(sync,/Повторите проверку через несколько секунд/);
        await press(sms);
        await submit(send,/Повторная отправка СМС приостановлена/);
        assert.equal(flow.checks,checks+1);
        assert.equal(flow.opens,opens+1);
        flow.now+=4100;
        await press(sms);
        await submit(send,/Подождите минуту/);
        assert.equal(flow.sent.length,before+1);
        assert.deepEqual(errors,[]);
        flow.now=null;
      }
    }else{
      assert.equal(await side.locator('[data-tbank-copy],[data-tbank-url],form[action$="/payment"]').count(),0);
    }
    await page.goto(paid);
    assert.match(await status.innerText(),/Оплачено/);
    assert.equal(await side.locator('[data-tbank-link],[data-tbank-copy],[data-tbank-open],button[value=sms]').count(),0);
    await capture('paid');
    if(role!=='owner'){
      await page.goto(partial);
      assert.equal(await status.innerText(),'Частично оплачено');
      assert.match(await side.innerText(),/Уже оплачено\s+6\s000 ₽/);
      assert.match(await side.innerText(),/К оплате\s+283,2 ₽/);
      assert.equal(await link.getAttribute('href'),offers.get(109).url);
      await capture('partial');
      await page.goto(extra);
      assert.equal(await status.innerText(),'Переплата');
      assert.match(await side.innerText(),/Переплата\s+180 ₽/);
      assert.equal(await side.locator('[data-tbank-link],[data-tbank-open],button[value=sms]').count(),0);
      await capture('extra');
    }
    if(role==='admin'){
      await page.goto('/account');
      await press(page.locator('.ll-preview-roles [value=manager]'));
      await page.locator('[data-home=manager]').waitFor();
      await page.goto(detail);
      assert.ok(await page.locator('.ll-preview-bar').isVisible());
      assert.equal(await side.locator('[data-tbank-url]').inputValue(),offers.get(order).url);
      assert.ok(await side.locator('.oc-payment summary').isVisible());
      assert.ok(await side.locator('button[value=sync]').isVisible());
      assert.doesNotMatch(await page.locator('body').textContent(),/Зачтено в 1С/);
      assert.deepEqual(errors,[]);
    }
  });
});
